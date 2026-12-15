/**
 * Content search (services/contentIndex.js): who may search and change it, the limits, the queries (words in any
 * script, word beginnings: "invoice" finds "invoices", small spelling mistakes, columns, ranges), several datasets at once (a column applies only to datasets
 * that have it), turning it off and deleting the dataset drop the index. The indexes are filled here directly (the
 * indexing itself runs on Ray: runtime/tests/test_content.py). Needs MongoDB and the search node (IDFP_TEST_SEARCH,
 * default the docker one on 127.0.0.1:9201); the parts that need the node are skipped when it does not answer. Uses
 * its own index names (idfp-test-content-<random>), removed at the end.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
const NODE = (process.env.IDFP_TEST_SEARCH || 'http://127.0.0.1:9201').replace(/\/+$/, '');
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_content_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SEARCH_URL = NODE;
process.env.IDFP_SEARCH_INDEX = `idfp-test-meta-${rand}`;
process.env.IDFP_CONTENT_INDEX_PREFIX = `idfp-test-content-${rand}`;

const icu = await fetch(`${NODE}/_cat/plugins?format=json`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
const noNode = !Array.isArray(icu) ? `no search node at ${NODE}` : !icu.some((p) => p.component === 'analysis-icu') ? 'the search node has no ICU plugin' : false;

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const ci = await import('../src/services/contentIndex.js');
const { es } = await import('../src/services/searchIndex.js');
const { settings } = await import('../src/services/settings.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
const tokens = {};
const NOTES = 'ds:shop-db/notes';
const DOCS = 'st:cold/manuals';
const LOCKED = 'ds:locked-db/salaries';

async function call(who, method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const enc = encodeURIComponent;

/** An index as an indexing run leaves it: created with the dataset's columns, filled, behind its alias, its state stored. */
async function fill(urn, fields, docs) {
  const alias = ci.aliasOf(urn);
  const index = `${alias}-1`;
  await es('PUT', `/${index}`, { ...ci.indexBody(fields), aliases: { [alias]: {} } });
  const lines = docs.flatMap(([id, d]) => [JSON.stringify({ index: { _id: id } }), JSON.stringify(d)]);
  await es('POST', `/${index}/_bulk?refresh=true`, `${lines.join('\n')}\n`, { ndjson: true });
  await col('content_indexes').updateOne({ _id: urn }, { $set: { alias, index, status: 'ready', docs: docs.length, fields } }, { upsert: true });
}

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await User.create({ email: 'owner@idfp.local', username: 'owner-one', name: 'Owner', role: 'engineer', password: await User.hashPassword('owner-pass-1234') });
  await User.create({ email: 'other@idfp.local', username: 'other-one', name: 'Other', role: 'engineer', password: await User.hashPassword('other-pass-1234') });
  await User.create({ email: 'viewer@idfp.local', username: 'viewer-one', name: 'Viewer', role: 'viewer', password: await User.hashPassword('viewer-pass-1234') });
  await col('datasources').insertMany([
    { name: 'shop-db', connector: 'mongodb', settings: { uri: 'mongodb://nowhere:1', database: 'shop' } },
    { name: 'locked-db', connector: 'mongodb', settings: { uri: 'mongodb://nowhere:1', database: 'hr', used_by: 'admins' } },
  ]);
  await col('datasets').insertMany([
    { _id: NOTES, kind: 'table', system: 'shop-db', path: 'notes', name: 'shop-db/notes', owners: ['owner@idfp.local'], tags: [], search: { enabled: true },
      column_notes: [{ name: 'contact_email', tags: ['pii'] }],
      search_estimate: { columns: [{ name: 'note_id', type: 'text' }, { name: 'title', type: 'text' }, { name: 'body', type: 'text', long: true }, { name: 'contact_email', type: 'text' },
        { name: 'amount', type: 'number' }, { name: 'created_at', type: 'date' }, { name: 'api_token', type: 'text' }] } },
    { _id: DOCS, kind: 'folder', system: 'cold', path: 'manuals', name: 'cold/manuals', owners: [], tags: [], search: { enabled: true } },
    { _id: LOCKED, kind: 'table', system: 'locked-db', path: 'salaries', name: 'locked-db/salaries', owners: [], tags: [], search: { enabled: true } },
    { _id: 'ds:shop-db/other', kind: 'table', system: 'shop-db', path: 'other', name: 'shop-db/other', owners: ['owner@idfp.local'], tags: [] },
  ]);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const login = async (email, password) => (await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) }).then((r) => r.json())).token;
  tokens.admin = await login(config.adminEmail, config.adminPassword);
  tokens.owner = await login('owner@idfp.local', 'owner-pass-1234');
  tokens.other = await login('other@idfp.local', 'other-pass-1234');
  tokens.viewer = await login('viewer@idfp.local', 'viewer-pass-1234');
  await settings();
  if (noNode) return;
  const f = (name, type) => ({ name, field: ci.fieldOf(name), type, chosen: true });
  await fill(NOTES, [f('note_id', 'text'), f('title', 'text'), f('amount', 'number'), f('created_at', 'date')], [
    ['r|1', { kind: 'row', row: '1', item: 'p0', c: { note_id: 'n-1', title: 'Refund for a cancelled subscription', amount: 25, created_at: '2026-01-10' }, long: { body: 'The invoices…' } }],
    ['r|2', { kind: 'row', row: '2', item: 'p0', c: { note_id: 'n-2', title: 'Ticket deux : factures en retard', amount: 140, created_at: '2026-03-15' } }],
    ['r|3', { kind: 'row', row: '3', item: 'p0', c: { note_id: 'n-3', title: '季度维护合同', amount: 300, created_at: '2026-06-01' } }],
    ['r|4', { kind: 'row', row: '4', item: 'p0', c: { note_id: 'n-4', title: 'Refund already withdrawn', amount: 10, created_at: '2026-02-01' }, deleted: true }],
    ['p|4|body|1', { kind: 'passage', row: '4', col: 'body', part: 1, item: 'p0', text: 'Withdrawn refund request, kept for the record.', deleted: true }],
    ['p|1|body|1', { kind: 'passage', row: '1', col: 'body', part: 1, item: 'p0', text: 'The invoices for the maintenance contract were sent on time.' }],
    ['p|3|body|1', { kind: 'passage', row: '3', col: 'body', part: 1, item: 'p0', text: '季度维护合同的发票已按时寄出。每张发票都列出了工时。' }],
  ]);
  await fill(DOCS, [], [
    ['f|manual.pdf|2|1', { kind: 'passage', row: null, item: 'manual.pdf', file: 'manual.pdf', uri: 'idfp://cold/manuals/manual.pdf', page: 2, part: 1,
      text: 'Exporting the monthly ledger: each invoice is archived after two years.' }],
  ]);
  await fill(LOCKED, [f('title', 'text')], [['r|1', { kind: 'row', row: '1', item: 'p0', c: { title: 'invoice of a salary' } }]]);
});

after(async () => {
  server?.close();
  if (!noNode) {
    // one by one: the node refuses to delete by a wildcard
    const { data } = await es('GET', `/_cat/indices/${config.contentIndexPrefix}-*?format=json&h=index`).catch(() => ({ data: [] }));
    for (const x of data || []) await es('DELETE', `/${x.index}`, undefined, { okStatus: [404] }).catch(() => {});
  }
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('columns: personal data and secret-looking names are left out unless the owner picks them', async () => {
  const d = await col('datasets').findOne({ _id: NOTES });
  const cols = await ci.columnsOf(d);
  const chosen = (name) => cols.find((c) => c.name === name).chosen;
  assert.equal(chosen('title'), true);
  assert.equal(chosen('contact_email'), false);
  assert.equal(cols.find((c) => c.name === 'contact_email').personal, true);
  assert.equal(chosen('api_token'), false);
  const picked = await ci.columnsOf({ ...d, search: { ...d.search, columns: ['title', 'contact_email'] } });
  assert.deepEqual(picked.filter((c) => c.chosen).map((c) => c.name), ['title', 'contact_email']);
  assert.equal(ci.highest(['2026-01-02', '2026-11-01', null]), '2026-11-01');
  assert.equal(ci.highest([9, 10, 2]), 10);
});

test('who may see, search and change it: owners and admins change it; people not allowed on the data source cannot search', async () => {
  const info = (who, urn) => call(who, 'GET', `/datasets/${enc(urn)}/content`);
  assert.equal((await info('owner', NOTES)).data.may_manage, true);
  assert.equal((await info('other', NOTES)).data.may_manage, false);
  assert.equal((await info('viewer', NOTES)).data.may_search, true);
  assert.equal((await info('other', LOCKED)).data.may_search, false);
  assert.equal((await info('admin', LOCKED)).data.may_search, true);
  assert.match((await call('other', 'PUT', `/datasets/${enc(NOTES)}/content`, { columns: null })).data.error, /only the owners/);
  assert.equal((await call('viewer', 'PUT', `/datasets/${enc(NOTES)}/content`, { columns: null })).status, 403);
  const locked = await call('other', 'GET', `/datasets/${enc(LOCKED)}/content/search?q=invoice`);
  assert.equal(locked.status, 403);
  // not offered in the Contents tab, and left out when asked for by name
  assert.ok(!(await call('other', 'GET', '/search/content/datasets')).data.some((d) => d.urn === LOCKED));
  const asked = await call('other', 'GET', `/search/content?q=invoice&datasets=${enc(LOCKED)}`);
  assert.deepEqual(asked.data.left_out.map((x) => [x.urn, x.reason]), [[LOCKED, 'not_allowed']]);
});

test('the most searchable datasets: one more is refused with a clear message', { skip: noNode }, async () => {
  await call('admin', 'PUT', '/admin/settings', { content_search: { max_datasets: 3 } });
  const r = await call('owner', 'PUT', `/datasets/${enc('ds:shop-db/other')}/content`, { enabled: true });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /3 datasets are searchable already/);
  await call('admin', 'PUT', '/admin/settings', { content_search: { max_datasets: 300 } });
});

test('words in any script: "invoice" finds "invoices", a typo still finds, Chinese finds Chinese, passages link to their row', { skip: noNode }, async () => {
  const s = (q, extra = '') => call('viewer', 'GET', `/datasets/${enc(NOTES)}/content/search?q=${enc(q)}${extra}`);
  const inv = (await s('invoice')).data;
  assert.ok(inv.hits.some((h) => h.kind === 'passage' && h.row === '1' && h.column === 'body' && h.text.includes('\u0002invoices\u0003')), JSON.stringify(inv.hits));
  assert.ok((await s('invo')).data.hits.some((h) => h.row === '1'), 'the beginning of a word');
  assert.ok((await s('invoces')).data.hits.some((h) => h.row === '1'), 'a small spelling mistake ("invoces" finds "invoices")');
  const fr = (await s('facture')).data;
  assert.deepEqual(fr.hits.map((h) => h.row), ['2']);
  assert.equal(fr.hits[0].highlight.columns[0].column, 'title');
  const zh = (await s('发票')).data;
  assert.ok(zh.hits.some((h) => h.row === '3' && h.text.includes('\u0002')));
  assert.equal((await s('维护合同')).data.hits[0].row, '3');
  // a row marked as deleted (and its passages) stays in the index but is never found, nor opened
  assert.ok(!(await s('withdrawn')).data.hits.length, 'a deleted row was found');
  assert.equal((await call('viewer', 'GET', `/datasets/${enc(NOTES)}/content/row?row=4`)).status, 404);
  // a column, ranges on numbers and dates
  assert.deepEqual((await s('refund', '&column=title')).data.hits.map((h) => h.row), ['1']);
  const range = (await s('', `&filters=${enc(JSON.stringify([{ column: 'amount', gte: 100, lte: 200 }]))}`)).data;
  assert.deepEqual(range.hits.filter((h) => h.kind === 'row').map((h) => h.row), ['2']);
  const dates = (await s('', `&filters=${enc(JSON.stringify([{ column: 'created_at', gte: '2026-03-01', lte: '2026-12-31' }]))}`)).data;
  assert.deepEqual(dates.hits.filter((h) => h.kind === 'row').map((h) => h.row).sort(), ['2', '3']);
  assert.equal((await s('anything', '&column=nope')).status, 400);
  // the row a passage belongs to
  const row = await call('viewer', 'GET', `/datasets/${enc(NOTES)}/content/row?row=1`);
  assert.equal(row.data.values.note_id, 'n-1');
  assert.equal(row.data.long.body, 'The invoices…');
});

test('several datasets: counts per dataset, a column applies only where it exists, files show their page', { skip: noNode }, async () => {
  const all = (await call('viewer', 'GET', '/search/content?q=invoice&datasets=*')).data;
  assert.deepEqual(all.counts.map((c) => c.urn).sort(), [NOTES, DOCS]); // not the locked one
  const page = all.hits.find((h) => h.urn === DOCS);
  assert.equal(page.page, 2);
  assert.equal(page.file, 'manual.pdf');
  const col_ = (await call('viewer', 'GET', `/search/content?q=refund&column=title&datasets=${enc(`${NOTES},${DOCS}`)}`)).data;
  assert.deepEqual(col_.counts.map((c) => c.urn), [NOTES]);
  assert.deepEqual(col_.left_out.map((x) => [x.urn, x.reason]), [[DOCS, 'no_column']]);
  const admin = (await call('admin', 'GET', '/admin/search/content')).data;
  assert.equal(admin.datasets.length, 3);
  assert.ok(admin.datasets.every((d) => d.docs > 0 && d.bytes > 0));
});

test('a dataset a scan marked Gone is left out of search, and is found again when it is back', { skip: noNode }, async () => {
  await col('datasets').updateOne({ _id: DOCS }, { $set: { gone_since: new Date(), gone_job: 'test' } });
  const one = (await call('viewer', 'GET', `/datasets/${enc(DOCS)}/content/search?q=invoice`)).data;
  assert.equal(one.gone, true);
  assert.equal(one.total, 0);
  const all = (await call('viewer', 'GET', '/search/content?q=invoice&datasets=*')).data;
  assert.deepEqual(all.counts.map((c) => c.urn), [NOTES]);
  assert.deepEqual(all.left_out.map((x) => [x.urn, x.reason]), [[DOCS, 'gone']]);
  await col('datasets').updateOne({ _id: DOCS }, { $unset: { gone_since: '', gone_job: '' } });
  const back = (await call('viewer', 'GET', '/search/content?q=invoice&datasets=*')).data;
  assert.deepEqual(back.counts.map((c) => c.urn).sort(), [NOTES, DOCS]);
});

test('turning it off, or deleting the dataset, drops its index; an admin can turn one off', { skip: noNode }, async () => {
  const alias = ci.aliasOf(DOCS);
  assert.match((await call('other', 'PUT', `/datasets/${enc(NOTES)}/content`, { enabled: false })).data.error, /only the owners/); // not its owner
  assert.equal((await call('admin', 'DELETE', `/admin/search/content/${enc(DOCS)}`)).status, 200);
  assert.equal((await es('GET', `/_alias/${alias}`, undefined, { okStatus: [404] })).status, 404);
  assert.equal((await col('datasets').findOne({ _id: DOCS })).search.enabled, false);
  assert.equal((await call('admin', 'DELETE', `/admin/search/content/${enc(DOCS)}`)).status, 404);
  const notesAlias = ci.aliasOf(NOTES);
  assert.equal((await call('admin', 'DELETE', `/datasets/${enc(NOTES)}`)).status, 200);
  assert.equal((await es('GET', `/_alias/${notesAlias}`, undefined, { okStatus: [404] })).status, 404);
  assert.equal(await col('content_indexes').countDocuments({ _id: NOTES }), 0);
});

test('a folder by changes: new and changed files only, removed and changed files dropped first', () => {
  const was = { list: [['a.txt', '10|x'], ['b.pdf', '20|y'], ['c.csv', '30|z']] };
  const now = { list: [['a.txt', '10|x'], ['b.pdf', '21|y2'], ['d.md', '5|w']] };
  const ch = ci.fileChanges(was, now);
  assert.deepEqual(ch.only.sort(), ['b.pdf', 'd.md']);
  assert.deepEqual(ch.remove.sort(), ['b.pdf', 'c.csv']);
  assert.equal(ci.fileChanges({ fp: 'files:1:x' }, now), null, 'no file list kept (indexed before): everything again');
  const many = { list: Array.from({ length: 2001 }, (_, i) => [`f${i}`, '1|a']) };
  assert.equal(ci.fileChanges({ list: [] }, many), null, 'too many changes at once: everything again');
  assert.deepEqual(ci.fileChanges(now, now), { only: [], remove: [] });
});

test('numbers are searchable as words; no spelling mistakes in words with digits', async () => {
  const body = ci.indexBody([{ field: 'id', type: 'integer', chosen: true }, { field: 'amount', type: 'number', chosen: true }]);
  assert.equal(body.mappings.properties.c.properties.id.copy_to, 'all');
  assert.equal(body.mappings.properties.c.properties.amount.copy_to, 'all');
  const { fuzzyOk } = await import('../src/services/searchIndex.js');
  assert.equal(fuzzyOk('invoice'), true);
  assert.equal(fuzzyOk('1500'), false);
  assert.equal(fuzzyOk('SKU-77777'), false);
  assert.equal(fuzzyOk('abc'), false);
});

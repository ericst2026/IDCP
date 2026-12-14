// Data source scans and found tables (plans/metadata-and-search.md, stage 2): what a scan stores, the Gone mark,
// Add as dataset and the first edit (who may), column descriptions, exclude patterns, the index documents and the
// MongoDB search over found tables; one real scan of a folder through the Python helper.
// Needs MongoDB (IDFP_TEST_MONGO, default the docker one on 27027) and the runtime venv; no Elasticsearch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_scan_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SEARCH_URL = 'http://127.0.0.1:9'; // set up, but nothing answers there: the MongoDB search answers
process.env.IDFP_SEARCH_TIMEOUT_MS = '1500';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { applyScan, patternMatch, scanTick } = await import('../src/services/scan.js');
const { buildDocs } = await import('../src/services/searchDocs.js');
const { stopHelpers } = await import('../src/services/python.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
let admin;
let eng;
let eng2;
let viewer;
const SHOP = { type: 'datasource', name: 'shop', scan: 'tables', kind: 'table' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idfp-scan-'));

async function call(token, method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const login = async (email, password) => (await call('', 'POST', '/auth/login', { email, password })).data.token;
const enc = encodeURIComponent;

/** What the Python scan would answer for the shop database. */
const shopScan = (extra = []) => ({
  kind: 'tables', default_schema: 'public', truncated: false, errors: [],
  items: [
    { path: 'orders', name: 'orders', schema: 'public', object: 'table', comment: 'Every order placed in the web shop', rows: 1200, bytes: 98304,
      aliases: ['public.orders'], columns: [{ name: 'id', type: 'INTEGER', nullable: false, pk: true }, { name: 'buyer_email', type: 'TEXT', nullable: true, comment: 'Contact address of the buyer' }] },
    { path: 'customers', name: 'customers', schema: 'public', object: 'table', comment: '', aliases: ['public.customers'],
      columns: [{ name: 'id', type: 'INTEGER', pk: true }, { name: 'loyalty_tier', type: 'TEXT', comment: 'Bronze, silver or gold' }] },
    { path: 'tmp_load', name: 'tmp_load', schema: 'public', object: 'table', comment: '', aliases: ['public.tmp_load'], columns: [{ name: 'x', type: 'INTEGER' }] },
    ...extra,
  ],
});

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await User.create({ email: 'eng@idfp.local', username: 'eng-one', name: 'Eng', role: 'engineer', password: await User.hashPassword('eng-pass-1234') });
  await User.create({ email: 'eng2@idfp.local', username: 'eng-two', name: 'Eng2', role: 'engineer', password: await User.hashPassword('eng-pass-1234') });
  await User.create({ email: 'view@idfp.local', username: 'viewer-one', name: 'View', role: 'viewer', password: await User.hashPassword('view-pass-1234') });
  await col('datasources').insertMany([
    { name: 'shop', connector: 'postgresql', settings: { host: 'db', database: 'shop' } },
    { name: 'locked', connector: 'postgresql', settings: { host: 'db', used_by: 'admins' } },
    { name: 'files', connector: 'folder', settings: { path: tmp.replace(/\\/g, '/') } },
    { name: 'graph', connector: 'neo4j', settings: { uri: 'bolt://graph:7687' } },
  ]);
  // datasets on the shop database: one under another name of a found table (schema.table), one whose table is gone
  await col('datasets').insertMany([
    { _id: 'ds:shop/public.orders', kind: 'table', system: 'shop', path: 'public.orders', name: 'shop/public.orders', description: '', owners: [], tags: [] },
    { _id: 'ds:shop/legacy', kind: 'table', system: 'shop', path: 'legacy', name: 'shop/legacy', description: 'Old orders', owners: [], tags: ['keep'] },
    { _id: 'ds:shop/{file}', kind: 'table', system: 'shop', path: '{file}', name: 'shop/{file}', description: '', owners: [], tags: [] },
  ]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login(config.adminEmail, config.adminPassword);
  eng = await login('eng@idfp.local', 'eng-pass-1234');
  eng2 = await login('eng2@idfp.local', 'eng-pass-1234');
  viewer = await login('view@idfp.local', 'view-pass-1234');
});

after(async () => {
  server?.close();
  stopHelpers();
  fs.rmSync(tmp, { recursive: true, force: true });
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('patterns match the full name or its last part, case ignored', () => {
  assert.equal(patternMatch('public.orders', ['public.*'], 'orders'), true);
  assert.equal(patternMatch('public.tmp_x', ['tmp_*'], 'tmp_x'), true);
  assert.equal(patternMatch('sales.orders', ['public.*'], 'orders'), false);
  assert.equal(patternMatch('raw/2024/Logs', ['logs']), true);
  assert.equal(patternMatch('raw/2024', ['raw/**']), true);
  assert.equal(patternMatch('raw', ['r?w']), true);
});

test('a scan stores found tables (not datasets), skips excluded ones and marks a dataset whose table is gone', async () => {
  const r = await applyScan(SHOP, shopScan(), { include: [], exclude: ['tmp_*'], depth: 2 });
  assert.equal(r.counts.found, 2);
  assert.equal(r.counts.skipped, 1);
  assert.equal(r.counts.gone, 1);
  const found = await col('found_tables').find({ source: 'shop' }).sort({ _id: 1 }).toArray();
  assert.deepEqual(found.map((f) => f._id), ['ds:shop/customers', 'ds:shop/orders']);
  assert.deepEqual(found[1].alias_urns, ['ds:shop/public.orders']);
  assert.equal(await col('datasets').countDocuments({ _id: 'ds:shop/customers' }), 0, 'a found table is not a dataset');
  const legacy = await col('datasets').findOne({ _id: 'ds:shop/legacy' });
  assert.ok(legacy.gone_since, 'legacy is gone');
  assert.deepEqual(legacy.tags, ['keep'], 'what people wrote stays');
  assert.equal((await col('datasets').findOne({ _id: 'ds:shop/public.orders' })).gone_since, undefined, 'known under another name: not gone');
  assert.equal((await col('datasets').findOne({ _id: 'ds:shop/{file}' })).gone_since, undefined, 'a template is never gone');

  // the index: orders is a dataset already (as public.orders), so only customers is a found table document
  const tables = await buildDocs('table', ['ds:shop/orders', 'ds:shop/customers']);
  assert.deepEqual([...tables.keys()], ['ds:shop/customers']);
  assert.equal(tables.get('ds:shop/customers').columns.find((c) => c.name === 'loyalty_tier').description, 'Bronze, silver or gold');
  // the dataset carries the scan's columns, and the table comment as its description until people write one
  const d = (await buildDocs('dataset', ['ds:shop/public.orders'])).get('ds:shop/public.orders');
  assert.equal(d.description, 'Every order placed in the web shop');
  assert.deepEqual(d.column_names, ['id', 'buyer_email']);
  assert.match(d.column_text, /Contact address of the buyer/);
  assert.equal((await buildDocs('dataset', ['ds:shop/legacy'])).get('ds:shop/legacy').gone, true);

  // it comes back: the mark goes
  const again = await applyScan(SHOP, shopScan([{ path: 'legacy', name: 'legacy', schema: 'public', object: 'table', aliases: ['public.legacy'], columns: [] }]), { include: [], exclude: ['tmp_*'] });
  assert.equal(again.counts.back, 1);
  assert.equal((await col('datasets').findOne({ _id: 'ds:shop/legacy' })).gone_since, undefined);
  // a capped scan removes nothing and marks nothing
  const capped = await applyScan(SHOP, { ...shopScan(), items: [], truncated: true }, { include: [], exclude: [] });
  assert.equal(capped.counts.removed, 0);
  assert.equal(capped.counts.gone, 0);
});

test('everyone signed in sees the Tables tab; who may add depends on the data source', async () => {
  const t = await call(viewer, 'GET', '/scan/datasource/shop');
  assert.equal(t.status, 200);
  assert.ok(t.data.tables.length >= 2);
  assert.equal(t.data.may_add, false, 'viewers cannot add');
  assert.equal(t.data.tables.find((x) => x._id === 'ds:shop/orders').dataset, 'ds:shop/public.orders');
  assert.ok(t.data.next_at, 'nightly by default');
  assert.equal((await call(eng, 'GET', '/scan/datasource/shop')).data.may_add, true);
  // a data source kept to admins: engineers can neither add its tables nor scan it
  await applyScan({ ...SHOP, name: 'locked' }, shopScan(), { include: [], exclude: [] });
  assert.equal((await call(eng, 'POST', `/found-tables/${enc('ds:locked/customers')}/dataset`, {})).status, 403);
  assert.equal((await call(eng, 'POST', '/scan/datasource/locked/run')).status, 403);
  assert.equal((await call(eng, 'POST', '/datasets', { kind: 'table', system: 'locked', path: 'customers' })).status, 403);
  assert.equal((await call(viewer, 'POST', `/found-tables/${enc('ds:shop/customers')}/dataset`, {})).status, 403);
});

test('Add as dataset and the first edit make a dataset with the person as first owner', async () => {
  const added = await call(eng, 'POST', `/found-tables/${enc('ds:shop/customers')}/dataset`, {});
  assert.equal(added.status, 201);
  assert.equal(added.data.urn, 'ds:shop/customers');
  const d = await col('datasets').findOne({ _id: 'ds:shop/customers' });
  assert.deepEqual(d.owners, ['eng@idfp.local']);
  assert.equal(d.kind, 'table');
  assert.equal((await call(eng2, 'POST', `/found-tables/${enc('ds:shop/customers')}/dataset`, {})).status, 409);
  assert.equal((await buildDocs('table', ['ds:shop/customers'])).size, 0, 'no longer "not registered yet"');

  // the first edit on another found table: a description makes it a dataset, its editor the first owner
  await applyScan(SHOP, shopScan([{ path: 'returns', name: 'returns', schema: 'public', object: 'table', aliases: ['public.returns'], columns: [{ name: 'reason', type: 'TEXT' }] }]), { include: [], exclude: ['tmp_*'] });
  const edited = await call(eng2, 'POST', `/found-tables/${enc('ds:shop/returns')}/dataset`, { description: 'Goods sent back', tags: ['Quality'], columns: [{ name: 'reason', description: 'Why it came back' }] });
  assert.equal(edited.status, 201);
  const r2 = await col('datasets').findOne({ _id: 'ds:shop/returns' });
  assert.equal(r2.description, 'Goods sent back');
  assert.deepEqual(r2.tags, ['quality']);
  assert.deepEqual(r2.owners, ['eng2@idfp.local']);
  assert.equal(r2.column_notes[0].description, 'Why it came back');
});

test('column descriptions: written on the dataset, searchable, never overwritten by a scan', async () => {
  const urn = enc('ds:shop/customers');
  // tags need an owner (eng); the description any engineer
  assert.equal((await call(eng2, 'PUT', `/datasets/${urn}/columns`, { name: 'loyalty_tier', tags: ['pii'] })).status, 403);
  assert.equal((await call(eng2, 'PUT', `/datasets/${urn}/columns`, { name: 'loyalty_tier', description: 'Reward level earned by spending' })).status, 200);
  assert.equal((await call(eng, 'PUT', `/datasets/${urn}/columns`, { name: 'loyalty_tier', tags: ['segment'] })).status, 200);
  assert.equal((await call(viewer, 'PUT', `/datasets/${urn}/columns`, { name: 'loyalty_tier', description: 'x' })).status, 403);
  await applyScan(SHOP, shopScan(), { include: [], exclude: ['tmp_*'] }); // the database comment is still "Bronze, silver or gold"
  const d = await col('datasets').findOne({ _id: 'ds:shop/customers' });
  const note = d.column_notes.find((c) => c.name === 'loyalty_tier');
  assert.equal(note.description, 'Reward level earned by spending');
  assert.deepEqual(note.tags, ['segment']);
  const doc = (await buildDocs('dataset', ['ds:shop/customers'])).get('ds:shop/customers');
  assert.equal(doc.columns.find((c) => c.name === 'loyalty_tier').description, 'Reward level earned by spending', 'people\'s words before the comment');
  assert.equal(doc.columns.find((c) => c.name === 'id').description, '');
  // the MongoDB search finds the dataset by the column's description, and says which column
  const s = await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'reward level', type: 'dataset' })}`);
  assert.equal(s.data.engine, 'mongo');
  const hit = s.data.hits.find((h) => h.id === 'ds:shop/customers');
  assert.ok(hit, 'found by a column description');
  assert.equal(hit.columns[0].name, 'loyalty_tier');
  // GET /datasets/:urn shows what the scan found
  const page = await call(viewer, 'GET', `/datasets/${urn}`);
  assert.equal(page.data.found.columns.find((c) => c.name === 'loyalty_tier').comment, 'Bronze, silver or gold');
});

test('found tables in search (MongoDB), filtered by data source; exclude patterns remove them', async () => {
  const s = await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'shop placed', type: 'table', source: 'shop' })}`);
  assert.deepEqual(s.data.hits.map((h) => h.id), [], 'orders is a dataset: not a found table');
  await applyScan(SHOP, shopScan([{ path: 'billing.invoices', name: 'invoices', schema: 'billing', object: 'table', comment: 'Bills sent to buyers', columns: [{ name: 'buyer_email', type: 'TEXT' }] }]), { include: [], exclude: ['tmp_*'] });
  const byComment = await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'bills', type: 'table', source: 'shop' })}`);
  assert.deepEqual(byComment.data.hits.map((h) => h.id), ['ds:shop/billing.invoices']);
  assert.match(byComment.data.hits[0].to, /^\/datasources\?open=shop&tab=tables/);
  assert.ok(byComment.data.facets.source.some((f) => f.value === 'shop'), 'the data source filter counts found tables');
  const byColumn = await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'buyer_email', type: 'table' })}`);
  assert.equal(byColumn.data.hits[0].columns[0].name, 'buyer_email');
  assert.equal((await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'bills', type: 'table', source: 'other' })}`)).data.total, 0);
  const top = await call(viewer, 'GET', `/search?${new URLSearchParams({ q: 'invoices' })}`);
  assert.ok(top.data.groups.find((g) => g.kind === 'Found tables')?.items.some((x) => x.title === 'invoices'));

  // an admin keeps billing out: gone from the list and the search at once
  assert.equal((await call(eng, 'PUT', '/scan/datasource/shop/settings', { exclude: ['billing.*'] })).status, 403);
  const set = await call(admin, 'PUT', '/scan/datasource/shop/settings', { exclude: ['tmp_*', 'billing.*'], cron: '0 4 * * *' });
  assert.equal(set.status, 200);
  assert.equal(set.data.removed, 1);
  assert.equal(await col('found_tables').countDocuments({ _id: 'ds:shop/billing.invoices' }), 0);
  assert.equal((await call(viewer, 'GET', `/search/meta?${new URLSearchParams({ q: 'bills', type: 'table' })}`)).data.total, 0);
  assert.equal((await call(admin, 'PUT', '/scan/datasource/shop/settings', { cron: 'nope' })).status, 400);
});

test('the schedule registers the next scan of every scannable source', async () => {
  await scanTick();
  const st = await col('scan_sources').findOne({ _id: 'datasource:files' });
  assert.ok(st.next_at && new Date(st.next_at) > new Date());
  assert.equal((await col('scan_sources').findOne({ _id: 'datasource:shop' })).settings.cron, '0 4 * * *');
});

test('Scan now reads a folder data source in the background (Python helper)', async () => {
  fs.mkdirSync(path.join(tmp, 'sales', 'day=1'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'sales', 'day=1', 'part.csv'), 'order_id,amount\n1,2.5\n2,4\n');
  fs.mkdirSync(path.join(tmp, '.hidden'));
  fs.writeFileSync(path.join(tmp, '.hidden', 'x.csv'), 'a\n1\n');
  const job = await call(eng, 'POST', '/scan/datasource/files/run');
  assert.equal(job.status, 202);
  assert.equal((await call(eng, 'POST', '/scan/datasource/files/run')).status, 409, 'one at a time');
  let last;
  for (let i = 0; i < 120; i++) {
    last = (await call(viewer, 'GET', '/scan/datasource/files/jobs')).data[0];
    if (last.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(last.status, 'done', last.error);
  const t = (await call(viewer, 'GET', '/scan/datasource/files')).data;
  assert.deepEqual(t.tables.map((x) => x._id), ['dsf:files/sales']);
  assert.deepEqual(t.tables[0].column_names, ['order_id', 'amount']);
  assert.equal(t.last.counts.folders, 1);
  const one = await call(viewer, 'GET', `/found-tables/${enc('dsf:files/sales')}`);
  assert.equal(one.data.columns[1].type, 'number');
  assert.equal(one.data.files.count, 1);
});

test('a graph scan counts node labels and relationship types; an exclude pattern on a relationship name removes it on save', async () => {
  const GRAPH = { type: 'datasource', name: 'graph', scan: 'collections', kind: 'table' };
  const r = await applyScan(GRAPH, {
    kind: 'collections', truncated: false, errors: [],
    items: [
      { path: 'Customer', name: 'Customer', schema: '', object: 'node', columns: [{ name: 'id', type: 'string', pk: true, nullable: false }] },
      { path: 'Order', name: 'Order', schema: '', object: 'node', columns: [{ name: 'id', type: 'string', unique: true }] },
      { path: '[:PLACED]', name: 'PLACED', schema: '', object: 'relationship', columns: [{ name: 'at', type: 'date' }] },
    ],
  }, { include: [], exclude: [] });
  assert.equal(r.counts.found, 3);
  assert.equal(r.counts.nodes, 2);
  assert.equal(r.counts.relationships, 1);
  const set = await call(admin, 'PUT', '/scan/datasource/graph/settings', { exclude: ['PLACED'] });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(set.data.removed, 1);
  const left = await col('found_tables').find({ source: 'graph' }).toArray();
  assert.deepEqual(left.map((t) => t.name).sort(), ['Customer', 'Order']);
});

// Search without a reachable search node: what the index documents hold (and never hold), the outbox that keeps the
// index current, and the MongoDB search the routes fall back to (engine: mongo), drafts hidden from non-admins.
// Needs MongoDB (IDFP_TEST_MONGO, default the docker one on 27027); no Python, Ray or Elasticsearch.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_search_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SEARCH_URL = 'http://127.0.0.1:9'; // set up, but nothing answers there
process.env.IDFP_SEARCH_TIMEOUT_MS = '1500';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { buildAll, buildDocs, checkRuleDoc, datasetDoc, docPageDoc, flowDoc, operatorDoc, plainText, qualityState } = await import('../src/services/searchDocs.js');
const { queueSearch } = await import('../src/services/searchOutbox.js');
const { drainOutbox, SearchDown } = await import('../src/services/searchIndex.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
let admin;
let engineer;
const SECRET = 'very-secret-pw-42';

async function call(token, method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const login = async (email, password) => (await call('', 'POST', '/auth/login', { email, password })).data.token;
const search = (token, params) => call(token, 'GET', `/search/meta?${new URLSearchParams(params)}`);

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await User.create({ email: 'eng@idfp.local', username: 'eng-one', name: 'Eng', role: 'engineer', password: await User.hashPassword('eng-pass-1234') });
  // things search must never show: a data source's password, an audit entry, a run and its log
  await col('datasources').insertOne({ name: 'shop-db', connector: 'postgres', settings: { host: 'db', password: SECRET } });
  await col('audit').insertOne({ ts: new Date(), user: config.adminEmail, action: 'x', target: SECRET });
  await col('runs').insertOne({ _id: 'r00001-aaaa', flow_name: 'load-orders', status: 'succeeded', created_at: new Date(), params: { token: SECRET } });
  await col('run_logs').insertOne({ run_id: 'r00001-aaaa', ts: new Date(), msg: SECRET });
  // a dataset with two schemas (only the current one's columns count), uses by a flow, a failed check
  await col('flows').insertOne({ _id: 'f-1', name: 'load-orders', description: 'Copies the orders every night', owner: config.adminEmail, latest_version: 1 });
  await col('flow_versions').insertOne({ _id: 'fv-1', flow_id: 'f-1', version: 1, spec: { steps: { read: { operator: 'datasource_read', params: { datasource: 'shop-db', password: SECRET } }, clean: { operator: 'dedupe_records@1.0.0', params: {} } } } });
  await col('datasets').insertOne({ _id: 'ds:shop-db/tb_orders_clean', kind: 'table', system: 'shop-db', path: 'tb_orders_clean', name: 'shop-db/tb_orders_clean',
    description: 'Clean orders', owners: ['eng@idfp.local'], tags: ['sales'], schema_hash: 'new', checks: [{ check: 'min_rows', args: { min: 1 }, severity: 'error' }],
    late_since: new Date(), settings: { password: SECRET } });
  await col('dataset_schemas').insertMany([
    { _id: 'ds:shop-db/tb_orders_clean|new', urn: 'ds:shop-db/tb_orders_clean', fields: { order_id: { type: 'string' }, customer_email: { type: 'string' } } },
    { _id: 'ds:shop-db/tb_orders_clean|old', urn: 'ds:shop-db/tb_orders_clean', fields: { legacy_col: { type: 'string' } } },
  ]);
  await col('dataset_uses').insertOne({ _id: 'u1', urn: 'ds:shop-db/tb_orders_clean', flow_id: 'f-1', flow_name: 'load-orders', step_id: 'read', role: 'write', current: true });
  await col('dataset_checks').insertOne({ urn: 'ds:shop-db/tb_orders_clean', at: new Date(), check: 'min_rows', args: { min: 1 }, severity: 'error', status: 'fail' });
  await col('docs').insertMany([
    { slug: 'public-page', title: 'Orders guide', body: '# Orders\nHow **orders** flow.', section: 'more', draft: false, deleted: false },
    { slug: 'secret-plan', title: 'Orders roadmap draft', body: 'Not ready.', section: 'more', draft: true, deleted: false },
    { slug: 'gone-page', title: 'Orders old', body: 'x', deleted: true },
  ]);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login(config.adminEmail, config.adminPassword);
  engineer = await login('eng@idfp.local', 'eng-pass-1234');
});

after(async () => {
  server?.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('the document builders keep what is searched and nothing else', () => {
  const d = datasetDoc({ _id: 'ds:x/y', name: 'x/y', path: 'y', kind: 'table', system: 'x', owners: ['a@idfp.local'], tags: ['t'], settings: { password: SECRET } },
    { columns: [{ name: 'email', type: 'string' }], names: new Map([['a@idfp.local', 'alice']]), health: { quality: 'fail' } });
  assert.equal(d.type, 'dataset');
  assert.deepEqual(d.column_names, ['email']);
  assert.deepEqual(d.owner_names, ['alice']);
  assert.equal(d.quality, 'fail');
  assert.ok(!JSON.stringify(d).includes(SECRET));
  const f = flowDoc({ _id: 'f-1', name: 'n', owner: 'a@idfp.local' }, { steps: { s1: { operator: 'op_a@1.2.0', params: { password: SECRET } } } });
  assert.deepEqual(f.steps, ['s1']);
  assert.deepEqual(f.operators, ['op_a']);
  assert.ok(!JSON.stringify(f).includes(SECRET));
  const o = operatorDoc({ name: 'op_a', category: 'transform', official: true }, { params: { api_key: { default: SECRET } } });
  assert.deepEqual(o.params, ['api_key']); // names only, never values
  assert.ok(!JSON.stringify(o).includes(SECRET));
  assert.equal(checkRuleDoc({ _id: 'r1', name: 'r1', kind: 'row' }).type, 'check_rule');
  assert.equal(docPageDoc({ slug: 'p', title: 'T', body: 'x', draft: true }).draft, true);
  assert.equal(plainText('# Title\nSee [the page](http://x.example/a) ![img](i.png) `code`'), 'Title See the page code');
});

test('the quality state of a dataset from its checks\' latest results', () => {
  assert.equal(qualityState([]), 'none');
  assert.equal(qualityState([{ status: 'pass' }]), 'pass');
  assert.equal(qualityState([{ status: 'pass' }, { status: 'fail', severity: 'warn' }]), 'warn');
  assert.equal(qualityState([{ status: 'error' }]), 'warn');
  assert.equal(qualityState([{ status: 'fail', severity: 'warn' }, { status: 'fail' }]), 'fail');
});

test('everything indexed comes from MongoDB, never accounts, audit, runs, logs or secrets', async () => {
  const docs = await buildAll();
  assert.deepEqual([...new Set(docs.map((d) => d.type))].sort(), ['dataset', 'doc', 'flow']);
  assert.ok(!JSON.stringify(docs).includes(SECRET));
  assert.ok(!docs.some((d) => d.id === 'r00001-aaaa'));
  const ds = docs.find((d) => d.id === 'ds:shop-db/tb_orders_clean');
  assert.deepEqual(ds.column_names, ['order_id', 'customer_email']); // the current schema only
  assert.deepEqual(ds.writers, [{ id: 'f-1', name: 'load-orders' }]);
  assert.deepEqual(ds.owner_names, ['eng-one']);
  assert.equal(ds.quality, 'fail');
  assert.equal(ds.late, true);
  const flow = docs.find((d) => d.id === 'f-1');
  assert.deepEqual(flow.operators, ['datasource_read', 'dedupe_records']);
  // drafts are indexed with their flag (searches hide them from non-admins); deleted pages are not indexed
  assert.equal(docs.find((d) => d.id === 'secret-plan').draft, true);
  assert.ok(!docs.some((d) => d.id === 'gone-page'));
  // a gone object has no document: the indexer deletes it
  assert.equal((await buildDocs('doc', ['gone-page', 'public-page'])).size, 1);
});

test('changes are noted in the outbox, one note per object, and wait while the search node is down', async () => {
  await col('search_outbox').deleteMany({});
  const urn = 'ds:shop-db/tb_orders_clean';
  assert.equal((await call(admin, 'PATCH', `/datasets/${encodeURIComponent(urn)}`, { description: 'first' })).status, 200);
  assert.equal((await call(admin, 'PATCH', `/datasets/${encodeURIComponent(urn)}`, { description: 'second' })).status, 200);
  const notes = await col('search_outbox').find({ type: 'dataset' }).toArray();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].id, urn);
  assert.equal(notes[0].seq, 2);
  assert.equal((await call(admin, 'POST', '/docs', { title: 'New page', body: 'hello' })).status, 200);
  assert.ok(await col('search_outbox').findOne({ _id: 'doc:new-page' }));
  await queueSearch('all');
  assert.ok(await col('search_outbox').findOne({ _id: 'all' }));
  // the node does not answer: nothing is removed from the outbox
  const before = await col('search_outbox').countDocuments();
  await assert.rejects(drainOutbox(), SearchDown);
  assert.equal(await col('search_outbox').countDocuments(), before);
});

test('without the search node, search runs on MongoDB and says so', async () => {
  const r = await search(admin, { q: 'orders' });
  assert.equal(r.status, 200);
  assert.equal(r.data.engine, 'mongo');
  assert.ok(r.data.note);
  assert.ok(r.data.hits.some((h) => h.id === 'ds:shop-db/tb_orders_clean'));
  assert.ok(r.data.types.dataset >= 1 && r.data.types.flow >= 1);
  // a column name finds its dataset, and the hit says which column matched
  const c = await search(admin, { q: 'email', type: 'dataset' });
  assert.deepEqual(c.data.hits.map((h) => h.id), ['ds:shop-db/tb_orders_clean']);
  assert.equal(c.data.hits[0].columns[0].name, 'customer_email');
  // filters and their counts; the owner by User ID
  const f = await search(admin, { q: '', type: 'dataset', quality: 'late' });
  assert.equal(f.data.total, 1);
  assert.ok(f.data.facets.owner.some((x) => x.value === 'eng@idfp.local'));
  assert.equal((await search(admin, { q: 'eng-one', type: 'dataset' })).data.total, 1);
  assert.equal((await search(admin, { q: 'orders', type: 'dataset', kind: 'folder' })).data.total, 0);
  // the top bar, too
  const top = await call(admin, 'GET', '/search?q=orders');
  assert.equal(top.data.engine, 'mongo');
  assert.ok(top.data.groups.some((g) => g.kind === 'Datasets'));
});

test('draft docs pages are found by admins only', async () => {
  const ids = async (token) => (await search(token, { q: 'orders', type: 'doc' })).data.hits.map((h) => h.id).sort();
  assert.deepEqual(await ids(admin), ['public-page', 'secret-plan']);
  assert.deepEqual(await ids(engineer), ['public-page']);
  const top = await call(engineer, 'GET', '/search?q=roadmap');
  assert.ok(!top.data.groups.some((g) => g.kind === 'Docs'));
});

test('only admins see the search status and rebuild the index', async () => {
  assert.equal((await call(engineer, 'GET', '/admin/search')).status, 403);
  assert.equal((await call(engineer, 'POST', '/admin/search/rebuild')).status, 403);
  const st = await call(admin, 'GET', '/admin/search');
  assert.equal(st.data.configured, true);
  assert.equal(st.data.reachable, false);
  assert.ok(st.data.outbox.backlog >= 1);
  assert.equal((await call(admin, 'POST', '/admin/search/rebuild')).status, 503); // not reachable
});

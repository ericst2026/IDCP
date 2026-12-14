// Search on a real search node (Elasticsearch with the ICU plugin): word splitting in names, columns, type-ahead,
// filters, drafts, and the outbox applied within one round. Needs MongoDB and the search node (IDFP_TEST_SEARCH, default
// the docker one on 127.0.0.1:9201); skipped when the node does not answer. Uses its own index (idfp-test-<random>),
// removed at the end.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
const NODE = (process.env.IDFP_TEST_SEARCH || 'http://127.0.0.1:9201').replace(/\/+$/, '');
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_searchnode_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SEARCH_URL = NODE;
process.env.IDFP_SEARCH_INDEX = `idfp-test-${rand}`;

const icu = await fetch(`${NODE}/_cat/plugins?format=json`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => null);
const skip = !Array.isArray(icu) ? `no search node at ${NODE}` : !icu.some((p) => p.component === 'analysis-icu') ? 'the search node has no ICU plugin' : false;

let server;
let base;
let admin;
let engineer;
let mongoose;
let col;
let indexNow;

async function call(token, method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
const search = async (token, params) => (await call(token, 'GET', `/search/meta?${new URLSearchParams(params)}`)).data;
const ids = (r) => r.hits.map((h) => h.id);

before(async () => {
  if (skip) return;
  const { config } = await import('../src/config/env.js');
  const db = await import('../src/config/db.js');
  col = db.col;
  const { createApp } = await import('../src/app.js');
  const { syncAllIndexes, User } = await import('../src/models/index.js');
  ({ indexNow } = await import('../src/services/searchIndex.js'));
  mongoose = (await import('mongoose')).default;
  await db.connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await User.create({ email: 'eng@idfp.local', username: 'eng-one', name: 'Eng', role: 'engineer', password: await User.hashPassword('eng-pass-1234') });
  await col('datasets').insertMany([
    { _id: 'ds:shop-db/tb_orders_clean', kind: 'table', system: 'shop-db', path: 'tb_orders_clean', name: 'shop-db/tb_orders_clean', description: 'Orders without duplicates',
      owners: ['eng@idfp.local'], tags: ['sales'], schema_hash: 'h1' },
    { _id: 'ds:shop-db/CustomerAccounts', kind: 'table', system: 'shop-db', path: 'CustomerAccounts', name: 'shop-db/CustomerAccounts', description: '', owners: [], tags: [] },
    { _id: 'st:cold/raw/invoices', kind: 'folder', system: 'cold', path: 'raw/invoices', name: 'cold/raw/invoices', description: 'Scanned invoices', owners: [], tags: ['finance'], late_since: new Date() },
  ]);
  await col('dataset_schemas').insertOne({ _id: 'ds:shop-db/tb_orders_clean|h1', urn: 'ds:shop-db/tb_orders_clean', fields: { order_id: { type: 'string' }, customer_email: { type: 'string' } } });
  await col('flows').insertOne({ _id: 'f-1', name: 'nightly-orders', description: 'Loads the orders', owner: 'eng@idfp.local', latest_version: 0, draft: { spec: { steps: { dedupe: { operator: 'dedupe_records' } } } } });
  await col('docs').insertMany([
    { slug: 'orders-guide', title: 'Orders guide', body: 'How orders move.', section: 'more', draft: false, deleted: false },
    { slug: 'orders-plan', title: 'Orders plan', body: 'Not ready.', section: 'more', draft: true, deleted: false },
  ]);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await call('', 'POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
  engineer = (await call('', 'POST', '/auth/login', { email: 'eng@idfp.local', password: 'eng-pass-1234' })).data.token;
  await indexNow(); // creates the index and fills it
});

after(async () => {
  if (skip) return;
  server?.close();
  // every index this test made (by name: the node refuses deleting by wildcard)
  const made = await fetch(`${NODE}/_cat/indices/idfp-test-${rand}*?format=json&h=index`).then((r) => r.json()).catch(() => []);
  for (const x of made) await fetch(`${NODE}/${x.index}`, { method: 'DELETE' }).catch(() => {});
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('names are split into words: "orders" finds tb_orders_clean, "customer" finds CustomerAccounts', { skip }, async () => {
  const r = await search(admin, { q: 'orders', type: 'dataset' });
  assert.equal(r.engine, 'elasticsearch');
  assert.deepEqual(ids(r), ['ds:shop-db/tb_orders_clean']);
  assert.ok(r.hits[0].highlight.name.includes('\u0002orders\u0003'));
  assert.ok(ids(await search(admin, { q: 'customer', type: 'dataset' })).includes('ds:shop-db/CustomerAccounts'));
  assert.deepEqual(ids(await search(admin, { q: 'TB_ORDERS_CLEAN' })), ['ds:shop-db/tb_orders_clean']);
});

test('a column name finds its dataset, also together with the dataset\'s name, and says which column', { skip }, async () => {
  const r = await search(admin, { q: 'orders email', type: 'dataset' });
  assert.deepEqual(ids(r), ['ds:shop-db/tb_orders_clean']);
  assert.equal(r.hits[0].columns[0].name, 'customer_email');
});

test('the beginning of the last word is enough (as you type)', { skip }, async () => {
  assert.ok(ids(await search(admin, { q: 'invoi' })).includes('st:cold/raw/invoices'));
  const top = await call(admin, 'GET', '/search?q=nightly-ord');
  assert.equal(top.data.engine, 'elasticsearch');
  assert.ok(top.data.groups.find((g) => g.kind === 'Flows')?.items.some((i) => i.title === 'nightly-orders'));
});

test('filters with their counts, and counts per type', { skip }, async () => {
  const all = await search(admin, { q: '' });
  assert.equal(all.types.dataset, 3);
  assert.equal(all.types.flow, 1);
  const late = await search(admin, { type: 'dataset', quality: 'late' });
  assert.deepEqual(ids(late), ['st:cold/raw/invoices']);
  assert.deepEqual(late.facets.kind.map((x) => x.value), ['folder']); // the other filters narrow each filter's counts
  // a filter's own counts leave it out: the other kinds stay visible
  const tables = await search(admin, { type: 'dataset', kind: 'table' });
  assert.equal(tables.total, 2);
  assert.deepEqual(tables.facets.kind.map((x) => `${x.value} ${x.count}`).sort(), ['folder 1', 'table 2']);
  assert.deepEqual(ids(await search(admin, { type: 'dataset', tag: 'sales' })), ['ds:shop-db/tb_orders_clean']);
  assert.deepEqual(ids(await search(admin, { q: 'eng-one', type: 'dataset' })), ['ds:shop-db/tb_orders_clean']); // an owner by User ID
});

test('draft docs pages: admins only', { skip }, async () => {
  assert.deepEqual(ids(await search(admin, { q: 'orders', type: 'doc' })).sort(), ['orders-guide', 'orders-plan']);
  assert.deepEqual(ids(await search(engineer, { q: 'orders', type: 'doc' })), ['orders-guide']);
});

test('a change reaches the index through the outbox; a removed dataset leaves it', { skip }, async () => {
  const urn = encodeURIComponent('ds:shop-db/CustomerAccounts');
  assert.equal((await call(admin, 'PATCH', `/datasets/${urn}`, { description: 'Every account with its zebrafinch status' })).status, 200);
  assert.equal((await search(admin, { q: 'zebrafinch' })).total, 0);
  await indexNow();
  assert.deepEqual(ids(await search(admin, { q: 'zebrafinch' })), ['ds:shop-db/CustomerAccounts']);
  assert.equal(await col('search_outbox').countDocuments(), 0);
  assert.equal((await call(admin, 'DELETE', `/datasets/${urn}`)).status, 200);
  await indexNow();
  assert.equal((await search(admin, { q: 'zebrafinch' })).total, 0);
});

test('Rebuild index fills a new index and switches to it', { skip }, async () => {
  const before = (await call(admin, 'GET', '/admin/search')).data;
  assert.equal(before.reachable, true);
  assert.equal((await call(admin, 'POST', '/admin/search/rebuild')).status, 202);
  let st;
  for (let i = 0; i < 60; i++) {
    st = (await call(admin, 'GET', '/admin/search')).data;
    if (st.rebuild?.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(st.rebuild.status, 'done');
  assert.notEqual(st.index, before.index);
  assert.equal(st.documents, before.documents);
});

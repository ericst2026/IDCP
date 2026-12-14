/**
 * Admin → Settings → Search: the search server, metadata index, scans and content search settings are validated, the
 * search server's password and API key are stored sealed and never sent back, Test connection signs in with the
 * stored secret, the indexing runs get the address and sign-in in their context only, and moving the server starts
 * over (metadata index filled again, searchable datasets queued for indexing). A small fake search server stands in
 * for Elasticsearch. MongoDB as in flows.test.js (a throw-away database on localhost:27027, or IDFP_TEST_MONGO).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_searchset_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SEARCH_URL = '';
process.env.IDFP_SECRET_KEY = 'test-key-for-search-settings-0123456789';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { node, searchOn } = await import('../src/services/searchNode.js');
const { settings } = await import('../src/services/settings.js');
const mongoose = (await import('mongoose')).default;

const PASSWORD = `pw-${rand}-secret`;
const API_KEY = `key-${rand}-secret`;
let server;
let fake;
let fakeUrl;
let base;
let token;
const seen = []; // Authorization headers the fake search server got

async function call(method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, text: await res.clone().text(), data: await res.json().catch(() => null) };
}
const put = (body) => call('PUT', '/admin/settings', body);

before(async () => {
  // answers like Elasticsearch, and only with user "idcp" and PASSWORD (or the API key)
  fake = http.createServer((req, res) => {
    seen.push(req.headers.authorization || '');
    const ok = req.headers.authorization === `Basic ${Buffer.from(`idcp:${PASSWORD}`).toString('base64')}` || req.headers.authorization === `ApiKey ${API_KEY}`;
    res.setHeader('content-type', 'application/json');
    if (!ok) { res.statusCode = 401; res.end(JSON.stringify({ error: { reason: 'missing authentication credentials' } })); return; }
    const body = req.url === '/' ? { cluster_name: 'fake', version: { number: '8.15.3' } }
      : req.url.startsWith('/_cluster/health') ? { status: 'green' }
        : req.url.startsWith('/_cat/plugins') ? [{ component: 'analysis-icu' }]
          : req.url.startsWith('/_alias') || req.url.startsWith('/_cat/indices') ? {} : { acknowledged: true };
    res.end(JSON.stringify(body));
  });
  fake.listen(0);
  await new Promise((r) => fake.once('listening', r));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
});

after(async () => {
  server?.close();
  fake?.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('defaults come from the environment; every search setting is shown with its default', async () => {
  const { data } = await call('GET', '/admin/settings');
  assert.equal(data.settings.search.enabled, false); // IDFP_SEARCH_URL empty
  assert.equal(data.settings.search.reconcile_minutes, config.searchReconcileMinutes);
  assert.equal(data.settings.scan.concurrent, config.scanConcurrent);
  assert.deepEqual(data.defaults.content_search.personal_tags, ['pii', 'personal', 'personal-data']);
  assert.equal(data.defaults.scan.cron, '0 3 * * *');
});

test('validation: address, sign-in, numbers, schedule, passages, tags', async () => {
  assert.match((await put({ search: { enabled: true, url: '' } })).data.error, /give its address/);
  assert.match((await put({ search: { enabled: true, url: 'search:9200' } })).data.error, /must start with http/);
  assert.match((await put({ search: { enabled: false, url: fakeUrl, auth: 'kerberos' } })).data.error, /sign-in must be/);
  assert.match((await put({ search: { enabled: false, url: fakeUrl, auth: 'basic', user: '' } })).data.error, /user name/);
  assert.match((await put({ search: { enabled: false, url: fakeUrl, auth: 'api_key' } })).data.error, /API key/);
  assert.match((await put({ search: { reconcile_minutes: 'often' } })).data.error, /search.reconcile_minutes must be a number/);
  assert.match((await put({ scan: { cron: '0 0 30 2 *' } })).data.error, /scan schedule/);
  assert.match((await put({ scan: { concurrent: 'two' } })).data.error, /scan.concurrent must be a number/);
  assert.match((await put({ content_search: { passage_chars: 400, passage_overlap: 300 } })).data.error, /overlap must be less than half/);
  assert.match((await put({ content_search: { personal_tags: 'pii' } })).data.error, /list of tags/);
  // numbers are brought into their bounds; tags are cleaned; what is left out keeps its value
  const ok = await put({ scan: { max_minutes: 100000, max_tables: 3 }, content_search: { max_datasets: 0, personal_tags: [' PII ', 'gdpr', 'pii', ''] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.scan.max_minutes, 240);
  assert.equal(ok.data.settings.scan.max_tables, 10);
  assert.equal(ok.data.settings.scan.cron, '0 3 * * *');
  assert.equal(ok.data.settings.content_search.max_datasets, 1);
  assert.deepEqual(ok.data.settings.content_search.personal_tags, ['pii', 'gdpr']);
  assert.equal(ok.data.settings.content_search.passage_chars, 1000);
  const audit = await col('audit').find({ action: 'settings.update' }).toArray();
  assert.ok(audit.some((a) => a.details?.keys?.includes('content_search') || a.meta?.keys?.includes('content_search') || JSON.stringify(a).includes('content_search')));
});

test('the password and the API key are sealed and never sent back; Test connection uses the stored one', async () => {
  const saved = await put({ search: { enabled: true, url: `${fakeUrl}/`, auth: 'basic', user: 'idcp', password: PASSWORD } });
  assert.equal(saved.status, 200, saved.text);
  assert.ok(!saved.text.includes(PASSWORD));
  assert.equal(saved.data.settings.search.password, '');
  assert.equal(saved.data.settings.search.password_set, true);
  assert.equal(saved.data.settings.search.url, fakeUrl); // the trailing slash goes
  const got = await call('GET', '/admin/settings');
  assert.ok(!got.text.includes(PASSWORD));
  const stored = await col('settings').findOne({ _id: 'platform' });
  assert.equal(stored.search.password.enc, 'v1'); // sealed in MongoDB
  assert.ok(!JSON.stringify(stored).includes(PASSWORD));
  // saving again without the password keeps it
  assert.equal((await put({ search: { ...got.data.settings.search, timeout_ms: 4000 } })).status, 200);
  await settings();
  assert.equal(node().password, PASSWORD);
  assert.equal(node().timeout_ms, 4000);
  assert.ok(searchOn());
  // Test connection: the form without the password → the stored one; a wrong one is refused by the server
  const tested = await call('POST', '/admin/search/test', { url: fakeUrl, auth: 'basic', user: 'idcp' });
  assert.equal(tested.data.ok, true, tested.text);
  assert.equal(tested.data.version, '8.15.3');
  assert.equal(tested.data.health, 'green');
  assert.equal(tested.data.icu, true);
  assert.ok(!tested.text.includes(PASSWORD));
  const wrong = await call('POST', '/admin/search/test', { url: fakeUrl, auth: 'basic', user: 'idcp', password: 'nope' });
  assert.equal(wrong.data.ok, false);
  assert.match(wrong.data.error, /refused the sign-in/);
  const away = await call('POST', '/admin/search/test', { url: 'http://127.0.0.1:1', auth: 'none' });
  assert.equal(away.data.reachable, false);
  // the status page signs in too, and shows no secret
  const status = await call('GET', '/admin/search');
  assert.equal(status.data.reachable, true, status.text);
  assert.ok(!status.text.includes(PASSWORD));
  // an API key instead: the password goes
  const keyed = await put({ search: { enabled: true, url: fakeUrl, auth: 'api_key', api_key: API_KEY } });
  assert.ok(!keyed.text.includes(API_KEY));
  assert.equal(keyed.data.settings.search.api_key_set, true);
  assert.equal(keyed.data.settings.search.password_set, false);
  assert.equal((await call('POST', '/admin/search/test', { url: fakeUrl, auth: 'api_key' })).data.ok, true);
  assert.ok(seen.includes(`ApiKey ${API_KEY}`));
});

test('indexing runs get the address and sign-in in their context only, never in their parameters', async () => {
  const { runContext } = await import('../src/services/runs.js');
  await col('runs').insertOne({ _id: `r-cs-${rand}`, flow_id: 'f-system-content-index', system: true, content_urn: 'ds:x/y', status: 'queued', run_root: 'idfp://hot/runs/x',
    params: { job: { urn: 'ds:x/y', index: 'i' } }, lock: { steps: {} } });
  await col('runs').insertOne({ _id: `r-plain-${rand}`, flow_id: 'f-other', status: 'queued', run_root: 'idfp://hot/runs/y', params: {}, lock: { steps: {} } });
  await settings();
  const ctx = await runContext(`r-cs-${rand}`);
  assert.equal(ctx.search_node.url, fakeUrl);
  assert.equal(ctx.search_node.headers.authorization, `ApiKey ${API_KEY}`);
  assert.ok(!JSON.stringify(ctx.params).includes(API_KEY));
  assert.equal((await runContext(`r-plain-${rand}`)).search_node, undefined);
  await put({ search: { workers_url: 'http://search-for-workers:9200' } });
  await settings();
  assert.equal((await runContext(`r-cs-${rand}`)).search_node.url, 'http://search-for-workers:9200');
});

test('another address: the metadata index is filled again, searchable datasets are queued; off: database search', async () => {
  await col('datasets').insertOne({ _id: `ds:x/searchable-${rand}`, kind: 'table', name: 'x/searchable', search: { enabled: true } });
  await col('content_indexes').insertOne({ _id: `ds:x/searchable-${rand}`, status: 'ready', index: 'idfp-content-old', watermark: 5 });
  await col('search_state').updateOne({ _id: 'meta' }, { $set: { ready: true, index: 'idfp-meta-old' } }, { upsert: true });
  const moved = await put({ search: { url: `${fakeUrl}/v2`, workers_url: '' } });
  assert.equal(moved.status, 200, moved.text);
  const meta = await col('search_state').findOne({ _id: 'meta' });
  assert.equal(meta.ready, false);
  assert.equal(meta.index, undefined);
  const st = await col('content_indexes').findOne({ _id: `ds:x/searchable-${rand}` });
  assert.equal(st.index, null);
  assert.equal(st.status, 'building');
  const job = await col('content_jobs').findOne({ urn: `ds:x/searchable-${rand}`, status: 'queued' });
  assert.equal(job?.reason, 'server');
  // off: search uses the database, content search says so
  assert.equal((await put({ search: { enabled: false } })).status, 200);
  await settings();
  assert.equal(searchOn(), false);
  const found = await call('GET', '/search/meta?q=searchable');
  assert.equal(found.data.engine, 'mongo');
  const content = await call('GET', '/search/content?q=anything');
  assert.equal(content.data.available, false);
  assert.equal(content.data.note, 'not_configured');
});

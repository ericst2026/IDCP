/**
 * Input that could be saved but never work: schedules that cannot fire, sensors on nothing (or on the flow's own
 * export), run starts with impossible numbers, settings that are not numbers, paths that leave a storage backend,
 * flow specs with unusable parameters or exports, docs addresses. MongoDB as in flows.test.js (a throw-away database
 * on localhost:27027, or IDFP_TEST_MONGO); no Python or Ray.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_valid_${rand}`;
process.env.IDFP_SCHEDULER = '0';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { exportName, normalize, specHash, validate } = await import('../src/services/spec.js');
const { cronProblem } = await import('../src/services/maintenance.js');
const { compareSemver } = await import('../src/utils/util.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
let token;
let tmp;

async function call(method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'idfp-valid-'));
  await fs.mkdir(path.join(tmp, 'store', 'inside'), { recursive: true });
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await col('storage_backends').insertOne({ name: 'v-hot', tier: 'hot', kind: 'posix', posix: { path: path.join(tmp, 'store') } });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
});

after(async () => {
  server?.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

test('cron expressions: five fields, readable, and able to fire', () => {
  assert.equal(cronProblem('0 2 * * *'), null);
  assert.equal(cronProblem('@daily'), null);
  assert.match(cronProblem(''), /empty/);
  assert.match(cronProblem('* * * * * *'), /5 fields/); // seconds: many runs a minute
  assert.match(cronProblem('0 25 * * *'), /cannot read/);
  assert.match(cronProblem('0 0 30 2 *'), /cannot read/); // 30 February never comes
});

test('a pre-release never outranks its release', () => {
  assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareSemver('1.0.0-rc.2', '1.0.0-rc.10') < 0);
  assert.equal(compareSemver('1.2.0', '1.2.0'), 0);
  assert.ok(compareSemver('1.10.0', '1.9.0') > 0);
});

test('flow specs: parameter defaults match their type, names are usable, each dataset exported once with a clean name (exports: dataset or asset)', () => {
  const resolved = new Map([['src', { shape: 'source', params: {} }], ['m', { shape: 'map', params: {} }]]);
  const steps = { a: { operator: 'src' }, b: { operator: 'm', inputs: ['a'] } };
  const msgs = (spec) => validate(spec, { resolved }).errors.map((e) => e.message).join(' | ');
  assert.match(msgs({ steps, params: { n: 'abc' }, param_info: { n: { type: 'number' } } }), /default of "n" must be a number/);
  assert.equal(msgs({ steps, params: { n: 3, ok: true }, param_info: { n: { type: 'number' }, ok: { type: 'boolean' } } }), '');
  assert.match(msgs({ steps, params: { 'my-x': 1 } }), /not a valid parameter name/);
  assert.match(msgs({ steps, exports: [{ step: 'a', asset: 'x' }, { step: 'b', asset: 'x' }] }), /exported twice/);
  assert.match(msgs({ steps, exports: [{ step: 'b', asset: 'a/b' }] }), /dataset name "a\/b"/);
  // `dataset:` is the new name of `asset:` (both read); stored as `asset`, so a spec hashes the same either way
  assert.match(msgs({ steps, exports: [{ step: 'a', dataset: 'x' }, { step: 'b', asset: 'x' }] }), /exported twice/);
  assert.match(msgs({ steps, exports: [{ step: 'b', dataset: 'a/b' }] }), /dataset name "a\/b"/);
  assert.doesNotMatch(msgs({ steps, exports: [{ step: 'a', dataset: 'ok-name' }] }), /exports|dataset/);
  const n = normalize({ steps, exports: [{ step: 'a', dataset: 'x' }] });
  assert.deepEqual(n.exports, [{ step: 'a', asset: 'x' }]);
  assert.equal(specHash(n), specHash(normalize({ steps, exports: [{ step: 'a', asset: 'x' }] })));
  assert.equal(exportName({ step: 'a', dataset: 'd' }), 'd');
  assert.equal(exportName({ step: 'a', asset: 'o' }), 'o');
});

test('schedules and sensors that could never work are refused', async () => {
  const f = (await call('POST', '/flows', { name: 'v-flow' })).data;
  const put = (body) => call('PUT', `/flows/${f._id}`, body);
  assert.equal((await put({ schedule: { enabled: false, cron: '0 25 * * *' } })).status, 400);
  assert.equal((await put({ schedule: { enabled: false, cron: '' } })).status, 200); // off and empty: fine
  const early = await put({ schedule: { enabled: true, cron: '0 2 * * *' } });
  assert.equal(early.status, 400);
  assert.match(early.data.error, /publish a version first/);
  // with a published version (written directly: no operators needed here)
  await col('flow_versions').insertOne({ _id: 'fv-v1', flow_id: f._id, version: 1, spec: { steps: { a: { operator: 'src' } }, exports: [{ step: 'a', asset: 'v-own' }], params: { n: 1 } } });
  await col('flows').updateOne({ _id: f._id }, { $set: { latest_version: 1 } });
  assert.equal((await put({ schedule: { enabled: true, cron: '* * * * * *' } })).status, 400);
  assert.equal((await put({ schedule: { enabled: true, cron: '0 2 * * *' } })).status, 200);
  assert.equal((await put({ sensor: { enabled: true, asset: '' } })).status, 400);
  assert.match((await put({ sensor: { enabled: true, asset: 'nobody-makes-this' } })).data.error, /no flow exports/);
  assert.match((await put({ sensor: { enabled: true, asset: 'v-own' } })).data.error, /exports "v-own" itself/);
  // another flow's asset that has no version yet (only exported by a working copy): fine
  await col('flows').insertOne({ _id: 'f-v-other', name: 'v-other', draft: { spec: { exports: [{ step: 'x', asset: 'v-later' }] } } });
  assert.equal((await put({ sensor: { enabled: true, asset: 'v-later' } })).status, 200);
  // a working copy saved by the editor writes `dataset:`: stored as `asset`, so a sensor finds it
  assert.equal((await put({ draft: { spec: { steps: { a: { operator: 'src' } }, exports: [{ step: 'a', dataset: 'v-draft' }] } } })).status, 200);
  assert.deepEqual((await col('flows').findOne({ _id: f._id })).draft.spec.exports, [{ step: 'a', asset: 'v-draft' }]);
  await col('flows').insertOne({ _id: 'f-v-third', name: 'v-third', draft: { spec: { exports: [{ step: 'x', asset: 'v-third-out' }] } } });
  assert.equal((await put({ sensor: { enabled: true, asset: 'v-third-out' } })).status, 200);
});

test('run starts with impossible numbers or someone else\'s run are refused', async () => {
  const f = await col('flows').findOne({ name: 'v-flow' });
  const start = (body) => call('POST', `/flows/${f._id}/runs`, body);
  assert.match((await start({ sample_limit: -5 })).data.error, /sample_limit/);
  assert.match((await start({ sample_limit: 'abc' })).data.error, /sample_limit/);
  assert.match((await start({ version: 'abc' })).data.error, /whole number/);
  assert.equal((await start({ version: 7 })).status, 404);
  assert.match((await start({ force_steps: ['nope'] })).data.error, /unknown step/);
  await col('runs').insertOne({ _id: 'r-elsewhere', flow_id: 'f-v-other', status: 'running' });
  assert.match((await start({ continue_from: 'r-elsewhere' })).data.error, /not a run of v-flow/);
  assert.equal((await col('runs').findOne({ _id: 'r-elsewhere' })).pause_requested, undefined); // left alone
});

test('settings: numbers must be numbers, the backup folder stays inside its backend, account sources are distinct', async () => {
  const put = (body) => call('PUT', '/admin/settings', body);
  const bad = await put({ max_runs_per_user: 'abc' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /max_runs_per_user must be a number/);
  assert.equal((await put({ password_min_length: '' })).status, 400);
  assert.equal((await put({ max_runs_per_user: 3 })).status, 200);
  assert.match((await put({ backup: { enabled: false, cron: '0 3 * * *', backend: 'v-hot', path: '../outside', keep: 7 } })).data.error, /not allowed in the path/);
  assert.match((await put({ cleanup: { enabled: true, cron: '0 0 30 2 *', older_than_days: 30, keep_last_per_flow: 5 } })).data.error, /cleanup schedule/);
  const twice = await put({ account_sources: [{ type: 'pmis', name: 'hr', url: 'http://a.test' }, { type: 'pmis', name: 'hr', url: 'http://b.test' }] });
  assert.match(twice.data.error, /two account sources/);
});

test('storage paths never leave the backend; a shared folder needs an absolute mount path', async () => {
  assert.equal((await call('GET', '/storage/v-hot/browse?prefix=inside')).status, 200);
  assert.equal((await call('GET', '/storage/v-hot/browse?prefix=../..')).status, 400);
  assert.equal((await call('GET', `/preview?uri=${encodeURIComponent('idfp://v-hot/../../etc/hosts')}`)).status, 400);
  assert.match((await call('POST', '/storage', { name: 'v-rel', tier: 'hot', kind: 'posix', posix: { path: 'data/rel' } })).data.error, /absolute/);
});

test('docs: no "." or ".." as an address, an order is a number', async () => {
  assert.equal((await call('POST', '/docs', { title: 'Dots', slug: '..' })).status, 400);
  assert.equal((await call('POST', '/docs', { title: 'Order', order: 'first' })).status, 400);
  assert.equal((await call('POST', '/docs', { title: 'Order', order: 3 })).status, 200);
});

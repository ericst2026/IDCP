/**
 * Platform rules that need no run: operator versions (yank, un-yank, save in place, Check), storage backends and the
 * settings that name them, docs addresses, and people named by User ID. MongoDB as in flows.test.js (a throw-away
 * database on localhost:27027, or IDFP_TEST_MONGO); the Python helper reads operator code.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_platform_${rand}`;
process.env.IDFP_SCHEDULER = '0';

const { config } = await import('../src/config/env.js');
const { connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { installSeedOperators } = await import('../src/services/registry.js');
const { mkdirShared } = await import('../src/services/storage.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
let admin;
let tmp;

async function call(method, p, body, tok = admin) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (email, password) => (await call('POST', '/auth/login', { email, password }, null)).data.token;

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'idfp-platform-'));
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await installSeedOperators();
  await User.create({ email: config.adminEmail, username: 'admin', name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  admin = await login(config.adminEmail, config.adminPassword);
  for (const [email, username] of [['p-eng1@test.local', 'p-eng1'], ['p-eng2@test.local', 'p-eng2']]) {
    assert.equal((await call('POST', '/users', { email, username, role: 'engineer', password: 'password1' })).status, 200);
  }
});

after(async () => {
  server?.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

const OP = (n) => `from flowsdk import Operator
class Op(Operator):
    def process(self, value, ctx):
        return {"n": ${n}}
`;

test('Check and publish refuse what a run would refuse: no process, an unknown shape or input kind', async () => {
  const eng = await login('p-eng1@test.local', 'password1');
  const inspect = async (code) => call('POST', '/operators/inspect', { code }, eng);
  assert.equal((await inspect(OP(1))).status, 200);
  assert.match((await inspect('from flowsdk import Operator\nclass A(Operator):\n    pass\n')).data.error, /no `process` method/);
  assert.match((await inspect(`${OP(1)}    shape = "bogus"\n`)).data.error, /shape 'bogus' is not one of/);
  const bad = await call('POST', '/operators/create', { name: 'p_noprocess', version: '0.1.0', code: 'from flowsdk import Operator\nclass A(Operator):\n    pass\n' }, eng);
  assert.equal(bad.status, 400);
});

test('yanking the newest version moves "latest" to the newest active one; un-yank restores it; Save never un-yanks', async () => {
  const eng = await login('p-eng1@test.local', 'password1');
  const other = await login('p-eng2@test.local', 'password1');
  for (const v of ['0.1.0', '0.2.0']) assert.equal((await call('POST', '/operators/create', { name: 'p_ver', version: v, code: OP(v.split('.')[1]) }, eng)).status, 200);
  const latest = async () => (await call('GET', '/operators?names=p_ver')).data[0];
  assert.equal((await latest()).latest_version, '0.2.0');

  // someone else may not touch it; the message names the owner by User ID, never by e-mail
  const refused = await call('POST', '/operators/p_ver/versions/0.2.0/yank', {}, other);
  assert.equal(refused.status, 403);
  assert.ok(refused.data.error.includes('p-eng1') && !refused.data.error.includes('@test.local'), refused.data.error);

  assert.equal((await call('POST', '/operators/p_ver/versions/0.2.0/yank', { reason: 'bad' }, eng)).status, 200);
  const after1 = await latest();
  assert.equal(after1.latest_version, '0.1.0');
  assert.equal(after1.latest.version, '0.1.0'); // the palette's declarations come from the version runs use

  // every version yanked: "latest" stays, and saving in place cannot bring the yanked version back
  assert.equal((await call('POST', '/operators/p_ver/versions/0.1.0/yank', {}, eng)).status, 200);
  const save = await call('POST', '/operators/p_ver/update-latest', { code: OP(9) }, eng);
  assert.equal(save.status, 409, JSON.stringify(save.data));
  const op = (await call('GET', '/operators/p_ver')).data;
  assert.deepEqual(op.versions.map((v) => v.status), ['yanked', 'yanked']);

  assert.equal((await call('POST', '/operators/p_ver/versions/0.2.0/unyank', {}, other)).status, 403);
  assert.equal((await call('POST', '/operators/p_ver/versions/0.2.0/unyank', {}, eng)).status, 200);
  assert.equal((await latest()).latest_version, '0.2.0');
  const v2 = (await call('GET', '/operators/p_ver')).data.versions.find((v) => v.version === '0.2.0');
  assert.equal(v2.status, 'active');
  assert.equal(v2.yanked_reason, undefined);
});

test('storage backends: required bucket / mount path, refused deletion while steps use them, settings name only existing ones', async () => {
  assert.equal((await call('POST', '/storage', { name: 'p-nobucket', tier: 'cold', kind: 's3', s3: { endpoint: 'http://x:9000' } })).status, 400);
  assert.equal((await call('POST', '/storage', { name: 'p-nopath', tier: 'hot', kind: 'posix' })).status, 400);
  assert.equal((await call('POST', '/storage', { name: 'p-spare', tier: 'cold', kind: 'posix', posix: { path: path.join(tmp, 'spare') } })).status, 200);
  assert.equal((await call('POST', '/storage', { name: 'p-other', tier: 'cold', kind: 'posix', posix: { path: path.join(tmp, 'other') } })).status, 200);
  const flow = await call('POST', '/flows', { name: 'p-reads-spare', spec: { steps: { files: { operator: 'list_files', params: { backend: 'p-spare', prefix: '' } } } } });
  assert.equal(flow.status, 200, JSON.stringify(flow.data));
  const refused = await call('DELETE', '/storage/p-spare');
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.includes('p-reads-spare'), refused.data.error);
  assert.equal((await call('DELETE', `/flows/${flow.data._id}`)).status, 200);
  assert.equal((await call('DELETE', '/storage/p-spare')).status, 200);

  assert.equal((await call('PUT', '/admin/settings', { default_work_storage: 'p-none' })).status, 400);
  assert.equal((await call('PUT', '/admin/settings', { default_work_storage: 'p-other' })).status, 200);
  assert.equal((await call('PUT', '/admin/settings', { backup: { enabled: false, cron: '0 2 * * *', backend: 'p-none' } })).status, 400);
  assert.equal((await call('PUT', '/admin/settings', { backup: { enabled: false, cron: '0 2 * * *', backend: 'p-other' } })).status, 200);
});

test('folders the API makes in a shared folder get the access of the folder they are made in', { skip: process.platform === 'win32' && 'POSIX permissions' }, async () => {
  const root = path.join(tmp, 'shared');
  await fs.mkdir(root);
  await fs.chmod(root, 0o777);
  await mkdirShared(path.join(root, 'a', 'b'));
  for (const d of ['a', 'a/b']) assert.equal((await fs.stat(path.join(root, d))).mode & 0o777, 0o777, d);
});

test('a page may take the address of a deleted page', async () => {
  assert.equal((await call('POST', '/docs', { title: 'P gone page' })).status, 200);
  assert.equal((await call('DELETE', '/docs/p-gone-page')).status, 200);
  assert.equal((await call('POST', '/docs', { title: 'P live page' })).status, 200);
  const moved = await call('PUT', '/docs/p-live-page', { slug: 'p-gone-page' });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.slug, 'p-gone-page');
});

test('people: deleted operators are not counted; names list disabled accounts as such; an account request names the User ID', async () => {
  const eng = await login('p-eng1@test.local', 'password1');
  assert.equal((await call('POST', '/operators/create', { name: 'p_gone', version: '0.1.0', code: OP(1) }, eng)).status, 200);
  const count = async () => (await call('GET', '/users')).data.find((u) => u.username === 'p-eng1').operators;
  const before = await count();
  assert.equal((await call('DELETE', '/operators/p_gone', undefined, eng)).status, 200);
  assert.equal(await count(), before - 1);

  assert.equal((await call('PATCH', '/users/p-eng2%40test.local', { disabled: true })).status, 200);
  const names = (await call('GET', '/users/names')).data;
  assert.equal(names.find((u) => u.username === 'p-eng2').disabled, true);

  assert.equal((await call('PUT', '/admin/settings', { allow_registration: true })).status, 200);
  assert.equal((await call('POST', '/auth/register', { email: 'p-new@test.local', username: 'p-new', name: 'New', password: 'password1' }, null)).status, 200);
  let bell;
  for (let i = 0; i < 50 && !bell; i += 1) { // notifications are written in the background
    bell = (await call('GET', '/notifications')).data.items.find((n) => n.event === 'user.registered');
    if (!bell) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(bell.text.startsWith('p-new asked') && !bell.text.includes('@'), bell.text);
});

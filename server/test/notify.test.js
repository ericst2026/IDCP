/**
 * Notifications to other systems and account sources (services/integrations.js, notify.js, secrets.js): a throw-away
 * MongoDB database (docker compose `mongo`, localhost:27027; IDFP_TEST_MONGO for another) and a fake fetch for the
 * webhook, Mattermost and PMIS servers. No real system is called; tokens are made-up strings.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_notify_${rand}`;
process.env.IDFP_SCHEDULER = '0';
process.env.IDFP_SECRET_KEY = 'test-master-key-new-0123456789';
process.env.IDFP_SECRET_KEY_OLD = 'test-master-key-old-0123456789';

const { config } = await import('../src/config/env.js');
const { connectDB, col } = await import('../src/config/db.js');
const { User } = await import('../src/models/index.js');
const { updateSettings } = await import('../src/services/settings.js');
const { isSealed, open, sealAll } = await import('../src/services/secrets.js');
const { deliverOutside, externalSignIn, integrationErrors, wants } = await import('../src/services/integrations.js');
const { notify } = await import('../src/services/notify.js');
const mongoose = (await import('mongoose')).default;

// ---------------------------------------------------------------- a fake fetch: answers by URL, records the calls

let calls = [];
let answer = () => ({ status: 404, body: {} });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const call = { url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined };
  calls.push(call);
  const { status = 200, body = {} } = answer(call) || {};
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
};
const sent = (part) => calls.filter((c) => c.url.includes(part));

/** Wait for fire-and-forget work (deliveries are never awaited by their callers). */
async function until(check, ms = 3000) {
  const t0 = Date.now();
  while (!check()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const mmHook = (extra = {}) => ({ id: `mm${rand}`, type: 'mattermost', name: 'chat', url: `http://mm-${rand}.test`, token: 'bot-token', events: ['*'], ...extra });
const user = async (email, extra = {}) => User.create({ email, name: email, role: 'viewer', password: await User.hashPassword('local-password-1'), ...extra });

before(async () => {
  await connectDB(config.mongoUri);
  await User.init();
});

beforeEach(async () => {
  calls = [];
  answer = () => ({ status: 404, body: {} });
  await User.deleteMany({});
  await updateSettings({ notify: { webhooks: [], history_days: 90, sound: 'all' }, account_sources: [], default_language: 'en' }, 'test');
});

after(async () => {
  globalThis.fetch = realFetch;
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

// ---------------------------------------------------------------- 1. key rotation covers integration tokens

test('sealAll encrypts plain integration tokens and re-encrypts those sealed with an old key', async () => {
  // sealed with the old key, the way secrets.js does it (a text key is hashed; kid: first 8 hex of the key's hash)
  const oldKey = crypto.createHash('sha256').update(process.env.IDFP_SECRET_KEY_OLD).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', oldKey, iv);
  const data = Buffer.concat([c.update('old-sealed-token', 'utf8'), c.final()]);
  const oldSealed = { enc: 'v1', kid: crypto.createHash('sha256').update(oldKey).digest('hex').slice(0, 8), iv: iv.toString('base64'), data: data.toString('base64'), tag: c.getAuthTag().toString('base64') };
  await col('settings').updateOne({ _id: 'platform' }, { $set: {
    'notify.webhooks': [mmHook({ token: oldSealed }), { id: 'w1', type: 'webhook', url: 'http://hook.test', token: '', events: ['*'] }],
    account_sources: [{ id: 's1', type: 'pmis', name: 'P', url: 'http://pmis.test', token: 'plain-token', enabled: true }],
  } });
  await sealAll('test');
  const s = await col('settings').findOne({ _id: 'platform' });
  const [mm, hook] = s.notify.webhooks;
  const src = s.account_sources[0];
  assert.ok(isSealed(mm.token) && mm.token.kid !== oldSealed.kid, 'rotated to the current key');
  assert.equal(open(mm.token), 'old-sealed-token');
  assert.ok(isSealed(src.token), 'a plain token is encrypted');
  assert.equal(open(src.token), 'plain-token');
  assert.equal(hook.token, '', 'no token stays empty');
});

// ---------------------------------------------------------------- 2. no events = nothing, for every type

test('a destination with no events gets nothing, whatever its type', async () => {
  assert.equal(wants({ events: [] }, 'run.failed'), false);
  assert.equal(wants({}, 'run.failed'), false);
  assert.equal(wants({ events: ['*'] }, 'run.failed'), true);
  assert.equal(wants({ events: ['run.failed'] }, 'run.failed'), true);
  await user('person@example.com');
  await updateSettings({ notify: { webhooks: [
    mmHook({ events: [] }),
    { id: 'p1', type: 'pmis', url: 'http://pmis.test', token: 'pmis-token', events: [] },
  ] } }, 'test');
  await deliverOutside('run.failed', 'a run failed', null, ['person@example.com']);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(calls, []);
});

// ---------------------------------------------------------------- 3. webhook failures are recorded

test('a failed webhook delivery is recorded like Mattermost and PMIS errors, and cleared by the next success', async () => {
  await updateSettings({ notify: { webhooks: [{ id: 'hook1', type: 'webhook', name: 'channel', url: 'http://hook.test/in', token: '', events: ['run.failed'] }] } }, 'test');
  answer = () => ({ status: 500 });
  await notify('run.failed', 'a run failed');
  await until(() => integrationErrors().hook1);
  assert.match(integrationErrors().hook1.error, /HTTP 500/);
  answer = () => ({ status: 200 });
  await notify('run.failed', 'a run failed');
  await until(() => !integrationErrors().hook1);
});

// ---------------------------------------------------------------- 4. "no Mattermost account" is asked again later

test('a person without a Mattermost account is looked up again after a while', async () => {
  await user('late@example.com');
  await updateSettings({ notify: { webhooks: [mmHook({ url: `http://mm-ttl-${rand}.test` })] } }, 'test');
  let hasAccount = false;
  answer = ({ url }) => {
    if (url.endsWith('/users/me')) return { body: { id: 'bot' } };
    if (url.includes('/users/email/')) return hasAccount ? { body: { id: 'u1' } } : { status: 404, body: {} };
    if (url.endsWith('/channels/direct')) return { body: { id: 'dm1' } };
    return { body: {} };
  };
  const send = () => deliverOutside('run.failed', 'a run failed', null, ['late@example.com']);
  await send();
  await until(() => sent('/users/email/').length === 1);
  hasAccount = true; // makes an account now
  await send();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(sent('/users/email/').length, 1, 'within the 10 minutes: remembered');
  assert.equal(sent('/posts').length, 0);
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  try {
    await send();
    await until(() => sent('/posts').length === 1);
  } finally {
    Date.now = now;
  }
  assert.equal(sent('/users/email/').length, 2, 'looked up again');
});

// ---------------------------------------------------------------- 5. the platform's default language

test('outside messages use the person\'s language, else the platform\'s default language', async () => {
  await user('fr@example.com');
  await user('zh@example.com', { language: 'zh' });
  await updateSettings({ default_language: 'fr', notify: { webhooks: [{ id: 'p2', type: 'pmis', url: 'http://pmis.test', token: 'pmis-token', events: ['*'] }] } }, 'test');
  answer = () => ({ body: { ok: true } });
  await deliverOutside('run.failed', 'this account is disabled', null, ['fr@example.com', 'zh@example.com']);
  await until(() => sent('/api/notifications/external').length === 1);
  const got = Object.fromEntries(sent('/api/notifications/external')[0].body.recipients.map((r) => [r.email, r.message]));
  assert.equal(got['fr@example.com'], 'ce compte est désactivé');
  assert.equal(got['zh@example.com'], '此账号已停用');
});

// ---------------------------------------------------------------- 6. external sign-in only for the source's own accounts

test('an account source signs in only the accounts it made, and new people', async () => {
  await updateSettings({ account_sources: [{ id: 's2', type: 'pmis', name: 'PMIS', url: 'http://pmis.test', token: '', enabled: true }] }, 'test');
  answer = ({ url, body }) => (url.endsWith('/api/auth/login') ? { body: { user: { email: body.login, userId: body.login.split('@')[0], name: 'Someone' } } } : { status: 404 });
  await user('boss@example.com', { role: 'admin' });
  await user('other@example.com', { source: 'mattermost:Chat' });
  await user('mine@example.com', { source: 'pmis:PMIS' });
  await user('gone@example.com', { source: 'pmis:PMIS', disabled: true });

  assert.equal(await externalSignIn('boss@example.com', 'any-password'), null, 'a local admin is not taken over');
  assert.equal((await User.findOne({ email: 'boss@example.com' })).source, undefined, 'nor claimed for the source');
  assert.equal(await externalSignIn('other@example.com', 'any-password'), null, 'another source\'s account');
  assert.equal(await externalSignIn('gone@example.com', 'any-password'), null, 'a disabled account');
  assert.equal((await externalSignIn('mine@example.com', 'any-password'))?.email, 'mine@example.com');
  const fresh = await externalSignIn('new@example.com', 'any-password');
  assert.equal(fresh?.email, 'new@example.com');
  assert.equal(fresh.role, 'viewer');
  assert.equal(fresh.source, 'pmis:PMIS');
});

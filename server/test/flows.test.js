/**
 * End to end: the Node control plane + the Python runtime (driver as a subprocess, no Ray) run real flows
 * against MongoDB (docker compose `mongo`, localhost:27027, a throw-away database) and local folders as
 * the cold/warm/hot tiers. Set IDFP_TEST_MONGO to use another MongoDB.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_${rand}`;
process.env.IDFP_DRIVER_LAUNCHER = 'subprocess';
process.env.IDFP_SCHEDULER = '0';

const { config } = await import('../src/config/env.js');
const { connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { installSeedOperators } = await import('../src/services/registry.js');
const { closeConnectors, mongoDb } = await import('../src/services/connectors.js');
const { FLOWS, OCR_ERRORS, SAMPLE_TREE, seed } = await import('../src/scripts/seedLib.js');
const mongoose = (await import('mongoose')).default;

const N_DOCS = Object.keys(SAMPLE_TREE).length;
let server;
let base;
let token;
let tmp;
const demo = { name: 'demo-mongo', connector: 'mongodb', settings: { uri: MONGO, database: `idfp_test_demo_${rand}` } };

async function call(method, p, body, tok = token) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
const get = async (p) => (await call('GET', p)).data;
const flowId = async (name) => (await get('/flows')).find((f) => f.name === name)._id;

async function waitRun(id, done = ['succeeded', 'failed', 'cancelled'], timeoutMs = 120_000) {
  const t0 = Date.now();
  for (;;) {
    const run = await get(`/runs/${id}`);
    if (done.includes(run.status)) return run;
    if (Date.now() - t0 > timeoutMs) throw new Error(`run ${id} still ${run.status}: ${JSON.stringify(run.summary)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function runFlow(name, body = {}) {
  const { status, data } = await call('POST', `/flows/${await flowId(name)}/runs`, body);
  assert.equal(status, 200, JSON.stringify(data));
  return waitRun(data._id);
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'idfp-test-'));
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await installSeedOperators();
  await User.create({ email: config.adminEmail, name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  const backends = ['cold', 'warm', 'hot'].map((n) => ({ name: n, tier: n, kind: 'posix', posix: { path: path.join(tmp, n) } }));
  await seed({ backends, datasources: [demo], log: () => {} });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  config.apiUrlForWorkers = base; // the Python driver calls back into this server
  token = (await call('POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
});

after(async () => {
  server?.close();
  await (await mongoDb(demo)).dropDatabase().catch(() => {});
  await closeConnectors();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
});

test('pdf flow: nested folders -> text -> chunks -> score -> correct -> merge -> publish', async () => {
  const run = await runFlow('pdf-ocr');
  const c = run.summary.steps;
  assert.equal(run.status, 'succeeded', JSON.stringify(c));
  for (const s of ['list', 'ocr', 'assemble', 'publish']) assert.equal(c[s].done, N_DOCS, s);
  assert.ok(c.correct.done > 0 && c.correct.skipped > 0, JSON.stringify(c.correct)); // the condition split the chunks
  const pub = path.join(tmp, 'hot', 'ocr-corpus', run._id);
  for (const rel of ['2023/invoices/feb/annual-report.md', 'cover-letter.md']) await fs.access(path.join(pub, rel)); // tree mirrored
  // the seed flow corrects only the chunks well below their document's best ones (`lookup.threshold`), so OCR
  // errors may stay in a chunk judged good enough: every corrected chunk is clean, and its text is what was published
  const fixed = (await get(`/runs/${run._id}/items?step=correct&status=done&limit=1000`)).items;
  assert.equal(fixed.length, c.correct.done);
  const local = (uri) => path.join(tmp, ...uri.replace(/^idfp:\/\//, '').split('/'));
  for (const it of fixed) {
    const { text } = JSON.parse(await fs.readFile(local(it.output_uri), 'utf8'));
    for (const [, bad] of OCR_ERRORS) assert.ok(!text.includes(bad), `${it.key} still contains "${bad}"`);
    const doc = await fs.readFile(path.join(pub, `${it.key.replace(/\/\d{4}$/, '')}.md`), 'utf8');
    assert.ok(doc.includes(text.trim()), `${it.key}: the corrected text is not in the published document`);
  }
  assert.equal((await get('/assets/scans-md')).versions.length, 1);
});

test('re-run reuses everything; recompute-from-step redoes that step and what follows', async () => {
  const again = await runFlow('pdf-ocr');
  assert.equal(again.status, 'succeeded');
  for (const s of ['stage', 'ocr', 'chunk', 'score', 'assemble', 'publish']) assert.ok(!again.summary.steps[s].done, `${s} recomputed`);
  assert.equal(again.summary.steps.ocr.reused, N_DOCS);
  const from = await runFlow('pdf-ocr', { start_from: 'correct' });
  assert.equal(from.summary.steps.ocr.reused, N_DOCS);
  assert.ok(from.summary.steps.correct.done > 0);
  assert.equal(from.summary.steps.assemble.done, N_DOCS);
  // lineage walks back through merge and split, without repeats
  for (const [step, key] of [['correct', '2023/contracts/service-agreement/0001'], ['assemble', '2023/contracts/service-agreement']]) {
    const steps = (await get(`/runs/${from._id}/item?step=${step}&key=${encodeURIComponent(key)}`)).lineage.map((x) => x.step_id);
    assert.deepEqual(steps.slice(-4), ['chunk', 'ocr', 'stage', 'list'], steps.join());
    assert.equal(new Set(steps).size, steps.length);
  }
});

test('pause, then resume', async () => {
  const { data } = await call('POST', `/flows/${await flowId('pdf-ocr')}/runs`, { no_cache: true });
  assert.equal((await call('POST', `/runs/${data._id}/pause`)).status, 200);
  const paused = await waitRun(data._id, ['paused', 'succeeded', 'failed']);
  assert.equal(paused.status, 'paused');
  assert.equal((await call('POST', `/runs/${data._id}/resume`)).status, 200);
  assert.equal((await waitRun(data._id)).status, 'succeeded');
});

const PICKY = `from flowsdk import Operator
class Picky(Operator):
    input_kind = "json"
    def process(self, chunk, ctx):
        if chunk["doc"].endswith("nda"):
            raise ValueError("cannot handle this document")
        return chunk
`;

test('a failing item fails only its own chain; the merge reports the failed part', async () => {
  const spec = structuredClone(FLOWS.find((f) => f.name === 'pdf-ocr').spec);
  spec.steps.score = { code: { source: PICKY }, inputs: ['chunk'], max_attempts: 2 };
  delete spec.steps.correct.when;
  spec.exports = [];
  const created = await call('POST', '/flows', { name: 'picky', spec });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const run = await runFlow('picky');
  const c = run.summary.steps;
  assert.equal(run.status, 'failed');
  assert.ok(c.score.failed >= 1);
  assert.equal(c.assemble.upstream_failed, 1);
  assert.equal(c.assemble.done, N_DOCS - 1);
  const failed = (await get(`/runs/${run._id}/items?step=score&status=failed`)).items[0];
  assert.ok(failed.error.includes('cannot handle') && failed.attempts === 2);
});

test('database to database with inline logic and an incremental watermark', async () => {
  const run = await runFlow('orders-enrich');
  assert.equal(run.status, 'succeeded', JSON.stringify(run.summary));
  const db = await mongoDb(demo);
  assert.equal(await db.collection('orders_enriched').countDocuments(), 60);
  const row = await db.collection('orders_enriched').findOne({ order_id: 'o-0000' });
  assert.equal(row.total_with_tax, Math.round(row.amount * 1.1 * 100) / 100);
  await db.collection('orders').insertOne({ order_id: 'o-new', customer: 'globex', amount: 1000, updated_at: '2027-01-01T00:00:00.000Z' });
  const again = await runFlow('orders-enrich');
  assert.equal(again.summary.steps.orders.done, 1); // only the new row's page
  assert.equal((await db.collection('orders_enriched').findOne({ order_id: 'o-new' })).size, 'large');
});

test('a chained flow reads the data asset another flow published', async () => {
  const run = await runFlow('doc-stats');
  assert.equal(run.status, 'succeeded');
  const items = (await get(`/runs/${run._id}/items?step=stats`)).items;
  assert.equal(items.length, N_DOCS);
  assert.ok(items.every((i) => i.fields.words > 20));
});

test('scheduler: flows without an enabled schedule never fire; an asset sensor starts the watching flow', async () => {
  const { tick } = await import('../src/services/scheduler.js');
  const runs = async (trigger) => (await get('/runs')).filter((r) => r.trigger === trigger);
  await tick(); // the sensor's first look records the current asset version
  await tick();
  assert.equal((await runs('schedule')).length, 0);
  const before = (await runs('sensor')).length;
  await runFlow('pdf-ocr'); // publishes a new scans-md version
  await tick();
  const sensorRuns = await runs('sensor');
  assert.equal(sensorRuns.length, before + 1);
  assert.equal(sensorRuns[0].flow_name, 'doc-stats');
  assert.equal((await waitRun(sensorRuns[0]._id)).status, 'succeeded');
});

test('data tables: runs page/search/filter/sort on the server, asset items search, item download links', async () => {
  const all = await get('/runs?page=0&size=2&sort=created&dir=-1');
  assert.ok(all.total >= 3 && all.rows.length === 2);
  assert.ok(new Date(all.rows[0].created_at) >= new Date(all.rows[1].created_at));
  assert.equal(all.facets.flow['doc-stats'] >= 1, true);
  const page2 = await get('/runs?page=1&size=2&sort=created&dir=-1');
  assert.ok(!page2.rows.some((r) => all.rows.some((x) => x._id === r._id)));
  const docs = await get('/runs?page=0&size=50&q=DOC-ST'); // case-insensitive, on the flow name
  assert.ok(docs.total >= 1 && docs.rows.every((r) => r.flow_name === 'doc-stats'));
  const sensor = await get('/runs?page=0&size=50&trigger=sensor&status=succeeded');
  assert.ok(sensor.rows.every((r) => r.trigger === 'sensor' && r.status === 'succeeded'));
  const asc = await get('/runs?page=0&size=50&sort=_id&dir=1');
  assert.deepEqual(asc.rows.map((r) => r._id), [...asc.rows.map((r) => r._id)].sort());
  assert.ok(Array.isArray(await get('/runs'))); // the plain list stays for other callers

  const one = await get('/assets/scans-md/versions/latest/items?limit=100&q=INVOICE');
  assert.ok(one.items.length >= 1 && one.items.length < N_DOCS && one.items.every((i) => /invoice/i.test(i.key)));
  const desc = await get('/assets/scans-md/versions/latest/items?limit=100&dir=-1');
  assert.deepEqual(desc.items.map((i) => i.key), [...desc.items.map((i) => i.key)].sort().reverse());
  const link = await call('POST', '/download-link', { uri: one.items[0].output_uri });
  assert.equal(link.status, 200);
  const file = await fetch(`${base}${link.data.url}`);
  assert.equal(file.status, 200);
  assert.ok((await file.text()).length > 0);
});

const WORDS = `from flowsdk import Operator, param


class WordCount(Operator):
    input_kind, output_ext = "text", ".json"
    params = {"min_len": param(1, description="Ignore shorter words")}

    def process(self, text, ctx):
        return {"words": len([w for w in text.split() if len(w) >= self.p["min_len"]])}
`;

test('operators can be created from source in the browser (no zip), versioned, and used in flows', async () => {
  const check = await call('POST', '/operators/inspect', { code: WORDS });
  assert.equal(check.data.class, 'WordCount');
  assert.equal(check.data.params.min_len.default, 1);
  assert.equal((await call('POST', '/operators/inspect', { code: 'def (' })).status, 400);

  assert.equal((await get('/operators/word_count/next-version')).version, '0.1.0');
  const v1 = await call('POST', '/operators/create', { name: 'word_count', version: '0.1.0', description: 'count words', code: WORDS });
  assert.equal(v1.status, 200, JSON.stringify(v1.data));
  assert.equal((await call('POST', '/operators/create', { name: 'word_count', version: '0.1.0', code: WORDS })).status, 409);
  const v2 = await call('POST', '/operators/create', { name: 'word_count', version: '0.1.1', code: WORDS.replace('>= self.p', '> self.p') });
  assert.equal(v2.status, 200);
  const op = await get('/operators/word_count');
  assert.equal(op.latest_version, '0.1.1');
  assert.equal(op.next_version, '0.1.2');
  assert.ok((await get('/operators/word_count/versions/0.1.0/source')).text.includes('class WordCount'));

  const spec = {
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'scans', include: ['**/*.pdf'] } },
      text: { operator: 'pdf_text', inputs: ['files'] },
      words: { operator: 'word_count@0.1.0', inputs: ['text'], params: { min_len: 4 } },
    },
  };
  assert.equal((await call('POST', '/flows', { name: 'words', spec })).status, 200);
  const run = await runFlow('words');
  assert.equal(run.status, 'succeeded', JSON.stringify(run.summary));
  assert.equal(run.lock.steps.words.operator.version, '0.1.0'); // pinned exactly
  assert.ok((await get(`/runs/${run._id}/items?step=words`)).items.every((i) => i.fields.words > 10));
});

async function login(email, password = 'password-1') {
  return (await call('POST', '/auth/login', { email, password })).data?.token;
}

test('users: admins add users, change roles, reset passwords and disable accounts; the last admin stays', async () => {
  assert.equal((await call('POST', '/users', { email: 'eng1@x.io', name: 'Eng One', role: 'engineer', password: 'password-1' })).status, 200);
  assert.equal((await call('POST', '/users', { email: 'eng2@x.io', role: 'engineer', password: 'password-1' })).status, 200);
  assert.equal((await call('POST', '/users', { email: 'eng1@x.io', role: 'engineer', password: 'password-1' })).status, 409);
  assert.equal((await call('POST', '/users', { email: 'short@x.io', role: 'engineer', password: 'pw' })).status, 400);
  const e1 = await login('eng1@x.io');
  assert.equal((await call('GET', '/users', undefined, e1)).status, 403);
  assert.equal((await call('PATCH', '/users/eng2@x.io', { role: 'admin' }, e1)).status, 403);

  // a role change applies to the next request, without signing in again
  assert.equal((await call('PATCH', '/users/eng1@x.io', { role: 'admin' })).status, 200);
  assert.equal((await call('GET', '/users', undefined, e1)).status, 200);
  assert.equal((await call('PATCH', '/users/eng1@x.io', { role: 'engineer' })).status, 200);
  const users = await get('/users');
  assert.equal(users.find((u) => u.email === 'eng1@x.io').role, 'engineer');
  assert.ok(users.every((u) => !('password' in u)));
  assert.ok(users.find((u) => u.email === config.adminEmail).flows >= 3); // owns the example flows

  // the last admin can neither be demoted nor disabled, and nobody removes their own admin access
  assert.equal((await call('PATCH', `/users/${config.adminEmail}`, { role: 'engineer' })).status, 400);
  assert.equal((await call('PATCH', `/users/${config.adminEmail}`, { disabled: true })).status, 400);

  // a disabled account cannot sign in, and its open session stops working
  await call('POST', '/users', { email: 'gone@x.io', role: 'engineer', password: 'password-1' });
  const gone = await login('gone@x.io');
  assert.equal((await call('PATCH', '/users/gone@x.io', { disabled: true })).status, 200);
  assert.equal((await call('GET', '/flows', undefined, gone)).status, 401);
  assert.equal(await login('gone@x.io'), undefined);
  assert.equal((await call('PATCH', '/users/gone@x.io', { disabled: false, password: 'password-2' })).status, 200);
  assert.ok(await login('gone@x.io', 'password-2'));

  // everyone changes their own password
  const e2 = await login('eng2@x.io');
  assert.equal((await call('POST', '/auth/password', { current: 'wrong', password: 'password-9' }, e2)).status, 400);
  assert.equal((await call('POST', '/auth/password', { current: 'password-1', password: 'password-9' }, e2)).status, 200);
  assert.equal((await call('POST', '/auth/password', { current: 'password-9', password: 'password-1' }, e2)).status, 200);
});

test('ownership: engineers change and run only their own flows and operators; official operators are admin-published', async () => {
  const e1 = await login('eng1@x.io');
  const e2 = await login('eng2@x.io');

  // the standard library: ordinary package versions, published by the admin, official
  const stage = await get('/operators/stage');
  assert.equal(stage.official, true);
  assert.equal(stage.source, 'package');
  assert.equal(stage.owner, config.adminEmail);
  assert.ok(stage.versions[0].sha256 && stage.versions[0].published_by === config.adminEmail);
  assert.ok((await get(`/operators/stage/versions/${stage.latest_version}/source`)).text.includes('class Stage'));
  const again = await installSeedOperators(); // a restart does not republish unchanged code
  assert.equal(again.installed, 0);

  // what anyone publishes is custom (and theirs); an admin marks operators official
  const mine = await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.0', code: WORDS }, e1);
  assert.equal(mine.status, 200, JSON.stringify(mine.data));
  let op = await get('/operators/eng_words');
  assert.equal(op.official, false);
  assert.equal(op.owner, 'eng1@x.io');
  assert.equal((await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.1', code: WORDS }, e2)).status, 403);
  assert.equal((await call('POST', '/operators/eng_words/versions/0.1.0/yank', {}, e2)).status, 403);
  assert.equal((await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.1', code: WORDS }, e1)).status, 200);
  assert.equal((await call('POST', '/operators/create', { name: 'stage', version: '9.0.0', code: WORDS }, e1)).status, 403);
  // every new operator is custom, also an admin's (asking for official changes nothing); admins mark it official later
  assert.equal((await call('POST', '/operators/create', { name: 'admin_words', version: '0.1.0', code: WORDS, official: true })).status, 200);
  assert.equal((await get('/operators/admin_words')).official, false);
  assert.equal((await call('POST', '/operators/admin_words/official', { official: true })).status, 200);
  assert.equal((await get('/operators/admin_words')).official, true);
  assert.equal((await call('POST', '/operators/create', { name: 'eng_official', version: '0.1.0', code: WORDS, official: true }, e1)).status, 200);
  assert.equal((await get('/operators/eng_official')).official, false);

  // admins mark any operator official (then only admins publish its versions) and can take the mark away
  assert.equal((await call('POST', '/operators/eng_words/official', { official: true }, e1)).status, 403);
  assert.equal((await call('POST', '/operators/eng_words/official', { official: true })).status, 200);
  op = await get('/operators/eng_words');
  assert.equal(op.official, true);
  assert.equal(op.official_by, config.adminEmail);
  assert.equal((await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.2', code: WORDS }, e1)).status, 403);
  assert.equal((await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.2', code: WORDS })).status, 200); // admin edits it
  assert.equal((await get('/operators/eng_words')).official, true);
  assert.equal((await call('POST', '/operators/eng_words/official', { official: false })).status, 200);
  assert.equal((await call('POST', '/operators/create', { name: 'eng_words', version: '0.1.3', code: WORDS }, e1)).status, 200);
  // an admin can also re-publish a standard operator (a new version of an official one)
  assert.equal((await call('POST', '/operators/create', { name: 'clean_text', version: '1.0.1', code: (await get('/operators/clean_text/versions/1.0.0/source')).text, class: 'CleanText' })).status, 200);
  assert.equal((await get('/operators/clean_text')).latest_version, '1.0.1');

  // flows
  const spec = { steps: { files: { operator: 'list_files', params: { backend: 'cold', prefix: 'scans' } } } };
  const f = await call('POST', '/flows', { name: 'eng1-flow', spec }, e1);
  assert.equal(f.status, 200);
  assert.equal(f.data.owner, 'eng1@x.io');
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'mine' }, e1)).status, 200);
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'not yours' }, e2)).status, 403);
  assert.equal((await call('POST', `/flows/${f.data._id}/versions`, { spec }, e2)).status, 403);
  assert.equal((await call('DELETE', `/flows/${f.data._id}`, undefined, e2)).status, 403);
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'admin edit' })).status, 200);
  // admins hand a flow over
  assert.equal((await call('POST', `/flows/${f.data._id}/owner`, { owner: 'eng2@x.io' }, e1)).status, 403);
  assert.equal((await call('POST', `/flows/${f.data._id}/owner`, { owner: 'nobody@x.io' })).status, 400);
  assert.equal((await call('POST', `/flows/${f.data._id}/owner`, { owner: 'eng2@x.io' })).status, 200);
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'now mine' }, e2)).status, 200);
  // the previous owner stays on as a co-editor (docs: Building flows → Owner and co-editors) until the new owner removes them
  assert.deepEqual((await get(`/flows/${f.data._id}`)).editors, ['eng1@x.io']);
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'still a co-editor' }, e1)).status, 200);
  assert.equal((await call('PUT', `/flows/${f.data._id}/editors`, { editors: [] }, e2)).status, 200);
  assert.equal((await call('PUT', `/flows/${f.data._id}`, { description: 'no longer mine' }, e1)).status, 403);
  // running is owner-only too (admins run everything); so is controlling its runs
  assert.equal((await call('POST', `/flows/${f.data._id}/runs`, {}, e1)).status, 403);
  const run = await call('POST', `/flows/${f.data._id}/runs`, {}, e2);
  assert.equal(run.status, 200, JSON.stringify(run.data));
  assert.equal((await waitRun(run.data._id)).status, 'succeeded');
  assert.equal((await call('POST', `/runs/${run.data._id}/retry-failed`, {}, e1)).status, 403);
  assert.equal((await call('POST', `/runs/${run.data._id}/cancel`, {}, e1)).status, 403);
  assert.equal((await get(`/runs/${run.data._id}`)).flow_owner, 'eng2@x.io');
  assert.equal((await call('POST', `/flows/${await flowId('doc-stats')}/runs`, {}, e2)).status, 403); // the admin's flow
});

test('aggregate steps: split by a field, group with group_by, totals over everything; cached on re-run', async () => {
  const dir = path.join(tmp, 'cold', 'sales');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'jan.csv'), 'id,category,amount\n1,books,10\n2,toys,20\n3,books,5\n');
  await fs.writeFile(path.join(dir, 'feb.csv'), 'id,category,amount\n4,toys,7\n5,books,1\n6,music,100\n7,books,-3\n');
  const spec = {
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'sales', include: ['*.csv'] } },
      valid: { operator: 'filter_records', inputs: ['files'], params: { where: 'amount > 0' } },
      parts: { operator: 'split_records', inputs: ['valid'], params: { by: 'category' } },
      by_category: { operator: 'aggregate_records', inputs: ['parts'], group_by: 'category', params: { metrics: { orders: 'count', total: 'sum:amount' } } },
      everything: { operator: 'combine_records', inputs: ['valid'], params: { sort_by: ['id'], format: 'csv' } },
    },
  };
  const bad = await call('POST', '/flows/validate', { spec: { steps: { ...spec.steps, x: { operator: 'combine_records', inputs: ['files', 'valid'] } } } });
  assert.ok(bad.data.errors.some((e) => e.step === 'x'), JSON.stringify(bad.data));
  assert.equal((await call('POST', '/flows', { name: 'sales', spec })).status, 200);
  const run = await runFlow('sales');
  const failed = run.status === 'succeeded' ? [] : (await get(`/runs/${run._id}/items?status=failed`)).items;
  assert.equal(run.status, 'succeeded', JSON.stringify(failed.map((i) => [i.step_id, i.key, i.error])));
  const read = async (uri) => fs.readFile(path.join(tmp, ...uri.replace(/^idfp:\/\//, '').split('/')), 'utf8');
  const groups = (await get(`/runs/${run._id}/items?step=by_category`)).items;
  assert.deepEqual(groups.map((g) => g.key).sort(), ['books', 'music', 'toys']);
  const books = JSON.parse((await read(groups.find((g) => g.key === 'books').output_uri)).trim());
  assert.deepEqual(books, { orders: 3, total: 16 });
  const all = (await get(`/runs/${run._id}/items?step=everything`)).items;
  assert.equal(all.length, 1);
  assert.equal(all[0].key, 'all');
  assert.equal(all[0].fields.rows, 6);
  assert.equal((await read(all[0].output_uri)).split('\n')[1], '1,books,10');

  const again = await runFlow('sales');
  assert.equal(again.status, 'succeeded');
  assert.equal(again.summary.steps.by_category.reused, 3);
  assert.equal(again.summary.steps.everything.reused, 1);

  // one more file: only the groups it touches are computed again
  await fs.writeFile(path.join(dir, 'mar.csv'), 'id,category,amount\n8,toys,2\n');
  const third = await runFlow('sales');
  assert.equal(third.status, 'succeeded', JSON.stringify(third.summary));
  assert.equal(third.summary.steps.by_category.done, 1);
  assert.equal(third.summary.steps.by_category.reused, 2);
});

test('parallel aggregates: slices on many workers, then one combine; a new member recomputes only its slice', async () => {
  const dir = path.join(tmp, 'cold', 'many');
  await fs.mkdir(dir, { recursive: true });
  for (let i = 0; i < 30; i += 1) await fs.writeFile(path.join(dir, `f${String(i).padStart(3, '0')}.csv`), `id,amount\n${i},${i}\n`);
  const spec = {
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'many', include: ['*.csv'] } },
      total: { operator: 'aggregate_records', inputs: ['files'], part_size: 4, params: { metrics: { n: 'count', sum: 'sum:amount' } } },
      next: { operator: 'summarize_items', inputs: ['total'] }, // reads the group results, never the slices
    },
  };
  assert.ok((await call('POST', '/flows/validate', { spec: { steps: { ...spec.steps, total: { ...spec.steps.total, part_size: -1 } } } })).data.errors.length);
  assert.equal((await call('POST', '/flows', { name: 'many', spec })).status, 200);
  const run = await runFlow('many');
  assert.equal(run.status, 'succeeded', JSON.stringify(run.summary));
  const its = (await get(`/runs/${run._id}/items?step=total&limit=200`)).items;
  const parts = its.filter((i) => i.meta.phase === 'partial');
  const all = its.find((i) => i.key === 'all');
  assert.ok(parts.length >= 4, `expected several slices, got ${parts.length}`);
  assert.equal(parts.reduce((n, p) => n + p.meta.count, 0), 30);
  assert.equal(all.meta.phase, 'combine');
  const read = async (uri) => fs.readFile(path.join(tmp, ...uri.replace(/^idfp:\/\//, '').split('/')), 'utf8');
  assert.deepEqual(JSON.parse((await read(all.output_uri)).trim()), { n: 30, sum: 435 });
  const nxt = (await get(`/runs/${run._id}/items?step=next`)).items;
  assert.equal(JSON.parse(await read(nxt[0].output_uri)).items, 1);

  const again = await runFlow('many');
  assert.equal(again.summary.steps.total.reused, parts.length + 1);

  await fs.writeFile(path.join(dir, 'f010b.csv'), 'id,amount\n99,1000\n');
  const third = await runFlow('many');
  assert.equal(third.status, 'succeeded', JSON.stringify(third.summary));
  assert.ok(third.summary.steps.total.done <= 3, JSON.stringify(third.summary.steps.total)); // its slice (or two) + the combine
  const last = (await get(`/runs/${third._id}/items?step=total&limit=200`)).items.find((i) => i.key === 'all');
  assert.deepEqual(JSON.parse((await read(last.output_uri)).trim()), { n: 31, sum: 1435 });
});

const ROWS = `from flowsdk import Operator
class Rows(Operator):
    input_kind, output_ext = "records", ".json"
    def process(self, rows, ctx):
        return {"rows": len(rows)}
`;

test('names may be in any language; only empty, duplicate and path-breaking names are refused', async () => {
  // flows
  assert.equal((await call('POST', '/flows', { name: '   ' })).status, 400);
  // a storage backend and a data source named in Ukrainian
  const dir = path.join(tmp, 'архів');
  await fs.mkdir(path.join(dir, 'звіти 2024'), { recursive: true });
  await fs.writeFile(path.join(dir, 'звіти 2024', 'річний звіт.txt'), 'Перший рядок звіту про роботу компанії за рік. '.repeat(5));
  const store = { name: 'Архів документів', tier: 'cold', kind: 'posix', posix: { path: dir } };
  assert.equal((await call('POST', '/storage', store)).status, 200);
  assert.equal((await call('POST', '/storage', store)).status, 409);
  assert.equal((await call('POST', '/storage', { ...store, name: 'a/b' })).status, 400);
  assert.equal((await call('POST', '/datasources', { name: 'Демо база', connector: 'mongodb', settings: demo.settings })).status, 200);
  // an operator
  assert.equal((await call('POST', '/operators/create', { name: 'Підрахунок слів', version: '0.1.0', code: WORDS })).status, 200);
  assert.equal((await call('POST', '/operators/create', { name: 'a@b', version: '0.1.0', code: WORDS })).status, 400);
  // a flow with Ukrainian step ids, reading files and database rows, exporting an asset
  const spec = {
    steps: {
      'файли': { operator: 'list_files', params: { backend: 'Архів документів', prefix: '', include: ['**/*.txt'] } },
      'підрахунок': { operator: 'Підрахунок слів', inputs: ['файли'] },
      'замовлення': { operator: 'datasource_read', params: { datasource: 'Демо база', target: 'orders', page_size: 100 } },
      'рядки': { code: { source: ROWS }, inputs: ['замовлення'] },
    },
    exports: [{ step: 'підрахунок', asset: 'Кількість слів' }],
  };
  const created = await call('POST', '/flows', { name: 'Обробка документів', description: 'Опис\nу кілька рядків', spec });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal((await call('POST', '/flows', { name: 'Обробка документів' })).status, 409);
  const run = await runFlow('Обробка документів');
  assert.equal(run.status, 'succeeded', JSON.stringify(run.summary));
  const words = (await get(`/runs/${run._id}/items?step=${encodeURIComponent('підрахунок')}`)).items[0];
  assert.equal(words.key, 'звіти 2024/річний звіт');
  assert.ok(words.fields.words > 20);
  assert.ok((await get(`/runs/${run._id}/items?step=${encodeURIComponent('рядки')}`)).items[0].fields.rows > 0);
  assert.equal((await get(`/assets/${encodeURIComponent('Кількість слів')}`)).versions.length, 1);
  // a step id that would break storage paths / database fields is refused
  const bad = await call('POST', '/flows/validate', { spec: { steps: { 'крок.1': spec.steps['файли'] } } });
  assert.ok(bad.data.errors.some((e) => e.message.includes('"."')));
});

test('versions are immutable, history keeps what ran, and roles are enforced', async () => {
  const id = await flowId('doc-stats');
  const before = await get(`/flows/${id}`);
  const spec = structuredClone(before.latest.spec);
  spec.steps.stats.strategy = 'ray_tasks';
  const v2 = await call('POST', `/flows/${id}/versions`, { spec, message: 'use ray' });
  assert.equal(v2.data.version, before.latest_version + 1);
  const runs = await get(`/runs?flow_id=${id}`);
  assert.ok(runs.every((r) => r.flow_version <= before.latest_version));
  const bad = await call('POST', '/flows/validate', { spec: { steps: { x: { operator: 'nope' } } } });
  assert.ok(bad.data.errors.length);
  await User.create({ email: 'v@x', name: 'V', role: 'viewer', password: await User.hashPassword('password-1') });
  const vt = await login('v@x');
  assert.equal((await call('POST', '/flows', { name: 'nope' }, vt)).status, 403);
  assert.equal((await call('GET', '/flows', undefined, 'garbage')).status, 401);
});

test('data sources: catalog, per-connector validation, secrets masked, admin-only reveal, any connector in a flow', async () => {
  const { mergeWatermarks } = await import('../src/services/runs.js');
  // the catalog comes from the runtime: many connectors, each with its own fields
  const cat = (await call('GET', '/connectors')).data;
  assert.ok(cat.length >= 45);
  // connectors not yet tested against a real service are hidden and cannot be registered (runtime connectors.UNTESTED)
  assert.ok(!cat.find((c) => c.kind === 'snowflake'));
  assert.ok(!cat.find((c) => c.kind === 'huggingface').capabilities.includes('upload'));
  assert.equal((await call('POST', '/datasources', { name: 'sf', connector: 'snowflake', settings: { account: 'a' } })).status, 400);
  for (const k of ['postgresql', 'mongodb', 'elasticsearch', 'opensearch', 'kafka', 'datahub', 's3', 'huggingface']) assert.ok(cat.find((c) => c.kind === k), k);
  assert.ok(cat.find((c) => c.kind === 'postgresql').secret_keys.includes('password'));

  // required fields are checked per connector; a connection string replaces the individual fields
  assert.equal((await call('POST', '/datasources', { name: 'pg-bad', connector: 'postgresql', settings: { _mode: 'fields' } })).status, 400);
  assert.equal((await call('POST', '/datasources', { name: 'pg-url', connector: 'postgresql', settings: { url: 'postgresql://u:secret-pw@db:5432/x' } })).status, 200);
  assert.equal((await call('POST', '/datasources', { name: 'x', connector: 'no-such' })).status, 400);

  // SQLite files: source and target of a flow
  const src = path.join(tmp, 'src.db');
  const dst = path.join(tmp, 'dst.db');
  const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
  if (!DatabaseSync) return; // Node without node:sqlite
  const db = new DatabaseSync(src);
  db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT, amount REAL, updated_at TEXT)');
  const ins = db.prepare('INSERT INTO orders VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 30; i++) ins.run(i, `клієнт-${i % 4}`, i * 10, `2026-11-${String(1 + (i % 28)).padStart(2, '0')}`);
  assert.equal((await call('POST', '/datasources', { name: 'Джерело', connector: 'sqlite', settings: { path: src } })).status, 200);
  assert.equal((await call('POST', '/datasources', { name: 'Ціль', connector: 'sqlite', settings: { path: dst } })).status, 200);

  // test, browse and preview, saved and unsaved (draft) settings
  assert.equal((await call('POST', `/datasources/${encodeURIComponent('Джерело')}/test`)).data.state, 'up');
  assert.equal((await call('POST', '/datasources-draft/test', { connector: 'sqlite', settings: { path: src } })).data.state, 'up');
  assert.equal((await call('POST', '/datasources-draft/test', { connector: 'postgresql', settings: { host: '127.0.0.1', port: 1, database: 'x', connect_timeout: 3, _mode: 'fields' } })).data.state, 'down');
  const tables = (await get(`/datasources/${encodeURIComponent('Джерело')}/browse`)).entries;
  assert.deepEqual(tables.map((t) => t.name), ['orders']);
  const prev = (await call('POST', `/datasources/${encodeURIComponent('Джерело')}/preview`, { target: 'orders', limit: 3 })).data;
  assert.equal(prev.rows.length, 3);

  // secrets: masked for everyone, kept when the form sends the mask back, revealed only to admins (audited)
  const list = await get('/datasources');
  assert.equal(list.find((d) => d.name === 'pg-url').settings.url, '••••');
  assert.equal((await call('PUT', '/datasources/pg-url', { connector: 'postgresql', label: 'renamed', settings: { url: '••••' } })).status, 200);
  assert.equal((await call('GET', '/datasources/pg-url/reveal')).data.settings.url, 'postgresql://u:secret-pw@db:5432/x');
  await User.create({ email: 'eng-ds@x', name: 'E', role: 'engineer', password: await User.hashPassword('pw') });
  const et = (await call('POST', '/auth/login', { email: 'eng-ds@x', password: 'pw' })).data.token;
  assert.equal((await call('GET', '/datasources/pg-url/reveal', undefined, et)).status, 403);
  assert.ok((await get('/audit')).some((a) => a.action === 'datasource.reveal' && a.target === 'pg-url'));

  // a flow: generic read (watermark) -> inline -> generic write (upsert); the next run reads only new rows
  const spec = {
    steps: {
      read: { operator: 'datasource_read', params: { datasource: 'Джерело', target: 'orders', page_size: 8, watermark_field: 'updated_at' } },
      tax: { inputs: ['read'], code: { source: 'from flowsdk import Operator\nclass Tax(Operator):\n    input_kind, output_ext = "records", ".json"\n    def process(self, rows, ctx):\n        return [{**r, "gross": round(r["amount"] * 1.2, 2)} for r in rows]\n' } },
      write: { inputs: ['tax'], operator: 'datasource_write', params: { datasource: 'Ціль', target: 'orders_gross', key: ['id'] } },
    },
  };
  assert.equal((await call('POST', '/flows', { name: 'sql-to-sql', spec })).status, 200);
  const run = await runFlow('sql-to-sql');
  assert.equal(run.status, 'succeeded', JSON.stringify(run.summary));
  const out = new DatabaseSync(dst);
  assert.deepEqual({ ...out.prepare('SELECT COUNT(*) AS n, SUM(gross) AS g FROM orders_gross').get() }, { n: 30, g: 5220 });
  ins.run(100, 'новий', 5, '2026-12-31');
  const again = await runFlow('sql-to-sql');
  assert.equal(again.summary.steps.read.done, 1);
  assert.equal(out.prepare('SELECT COUNT(*) AS n FROM orders_gross').get().n, 31);
  // preview of an item behind ds:// (the run page)
  const item = (await get(`/runs/${again._id}/items?step=read`)).items?.[0];
  if (item?.output_uri || item?.uri) {
    const p = await get(`/preview?uri=${encodeURIComponent(item.output_uri || item.uri)}`);
    assert.equal(p.kind, 'records', JSON.stringify({ p, item }).slice(0, 800));
  }
  db.close();
  out.close();

  // watermarks: plain values and per-partition offsets (Kafka)
  assert.equal(mergeWatermarks('2026-01-01', ['2026-02-01', '2026-01-15']), '2026-02-01');
  assert.deepEqual(mergeWatermarks({ 0: 10, 1: 4 }, [{ 0: 12 }, { 2: 3 }]), { 0: 12, 1: 4, 2: 3 });
});

// ---------------------------------------------------------------- fixes: cache and run parameters, aggregates and tolerance, watermarks, storage

test('a changed run parameter read through ctx.params recomputes; flows without run parameters keep their signatures', async () => {
  const { canonicalJson, sha256 } = await import('../src/utils/util.js');
  const dir = path.join(tmp, 'cold', 'pcache');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.csv'), 'id,amount\n1,5\n2,50\n3,500\n');
  const spec = {
    params: { min: 10 },
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'pcache', include: ['*.csv'] } },
      big: { operator: 'filter_records', inputs: ['files'], params: { where: 'amount > params.min' } },
    },
  };
  assert.equal((await call('POST', '/flows', { name: 'pcache', spec })).status, 200);
  const dropped = async (run) => (await get(`/runs/${run._id}/items?step=big`)).items[0].fields.dropped;
  const first = await runFlow('pcache');
  assert.equal(first.status, 'succeeded', JSON.stringify(first.summary));
  assert.equal(await dropped(first), 1);
  const higher = await runFlow('pcache', { params: { min: 100 } });
  assert.equal(higher.summary.steps.big.done, 1, JSON.stringify(higher.summary.steps.big)); // not the cached result for min 10
  assert.equal(await dropped(higher), 2);
  assert.equal((await runFlow('pcache', { params: { min: 100 } })).summary.steps.big.reused, 1); // same parameters: cached

  // no run parameters: the signature is exactly what it was before run parameters counted (existing caches stay valid)
  assert.equal((await call('POST', '/flows', { name: 'pcache-plain', spec: { steps: { files: spec.steps.files } } })).status, 200);
  const plain = await runFlow('pcache-plain');
  const st = (await get(`/runs/${plain._id}`)).lock.steps.files;
  const op = st.operator;
  assert.equal(st.signature, sha256(canonicalJson({
    op: { source: op.source, name: op.name, version: op.version, sha256: op.sha256 ?? null },
    params: st.params, shape: st.shape, input_kind: st.input_kind, output_ext: st.output_ext, join: st.join ?? null, context: st.context ?? null, group_of: st.group_of ?? null,
  })));
});

const NO_NEGATIVE = `from flowsdk import Operator
class Picky(Operator):
    input_kind, output_ext = "records", ".json"
    def process(self, rows, ctx):
        if any(float(r["amount"]) < 0 for r in rows):
            raise ValueError("negative amount")
        return rows
`;

test('an aggregate after failed items: within the tolerance it totals the items that succeeded, without it the groups fail', async () => {
  const dir = path.join(tmp, 'cold', 'tolerate');
  await fs.mkdir(dir, { recursive: true });
  for (const [n, amount] of [['a', 1], ['b', 2], ['c', 3], ['d', -4]]) await fs.writeFile(path.join(dir, `${n}.csv`), `id,amount\n${n},${amount}\n`);
  const spec = (ratio) => ({
    execution: { max_failed_ratio: ratio },
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'tolerate', include: ['*.csv'] } },
      check: { inputs: ['files'], code: { source: NO_NEGATIVE }, max_attempts: 1 },
      total: { operator: 'aggregate_records', inputs: ['check'], params: { metrics: { n: 'count', sum: 'sum:amount' } } },
    },
  });
  assert.equal((await call('POST', '/flows', { name: 'tolerate', spec: spec(0.3) })).status, 200);
  const ok = await runFlow('tolerate');
  assert.equal(ok.status, 'succeeded', JSON.stringify(ok.summary));
  assert.ok(ok.warning?.text, 'tolerated failures are reported');
  const all = (await get(`/runs/${ok._id}/items?step=total`)).items[0];
  assert.equal(all.status, 'done');
  const read = async (uri) => fs.readFile(path.join(tmp, ...uri.replace(/^idfp:\/\//, '').split('/')), 'utf8');
  assert.deepEqual(JSON.parse((await read(all.output_uri)).trim()), { n: 3, sum: 6 });

  // no tolerance: the aggregate's group is upstream_failed and the run fails
  assert.equal((await call('POST', `/flows/${await flowId('tolerate')}/versions`, { spec: spec(0) })).status, 200);
  const strict = await runFlow('tolerate');
  assert.equal(strict.status, 'failed');
  assert.equal(strict.summary.steps.total.upstream_failed, 1, JSON.stringify(strict.summary.steps.total));
  assert.ok(strict.error.includes('step total: 1 of 1 item(s)'), strict.error); // the message names the step that decided
  assert.ok(strict.error.includes('failed in step check: 1 of 4 item(s)'), strict.error); // and the step whose items failed

  // over the tolerance: the message names the step over it and the tolerance
  assert.equal((await call('POST', `/flows/${await flowId('tolerate')}/versions`, { spec: spec(0.1) })).status, 200);
  const over = await runFlow('tolerate');
  assert.equal(over.status, 'failed');
  assert.ok(over.error.includes('tolerated: 10.0 %') && over.error.includes('(step '), over.error);
});

test('only real runs move watermarks and publish assets: not a test run of the working copy, not a run on a sample; finishing is idempotent', async () => {
  const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
  if (!DatabaseSync) return; // Node without node:sqlite
  const src = path.join(tmp, 'wm.db');
  const db = new DatabaseSync(src);
  db.exec('CREATE TABLE rows (id INTEGER PRIMARY KEY, updated_at TEXT)');
  for (let i = 0; i < 12; i++) db.prepare('INSERT INTO rows VALUES (?, ?)').run(i, `2026-11-${String(1 + i).padStart(2, '0')}`);
  db.close();
  assert.equal((await call('POST', '/datasources', { name: 'wm-src', connector: 'sqlite', settings: { path: src } })).status, 200);
  const spec = { steps: { read: { operator: 'datasource_read', params: { datasource: 'wm-src', target: 'rows', page_size: 4, watermark_field: 'updated_at' } } },
    exports: [{ step: 'read', asset: 'wm-rows' }] };
  assert.equal((await call('POST', '/flows', { name: 'wm', spec })).status, 200);
  const id = await flowId('wm');
  const mark = async () => (await get(`/flows/${id}`)).watermarks?.read ?? null;
  const versions = async () => (await get('/assets/wm-rows'))?.versions?.length ?? 0;
  assert.equal((await runFlow('wm', { sample_limit: 1 })).status, 'succeeded');
  assert.equal(await mark(), null, 'a sample run moved the watermark');
  assert.equal(await versions(), 0, 'a sample run published a (partial) asset version');
  assert.equal((await call('PUT', `/flows/${id}`, { draft: { spec } })).status, 200);
  assert.equal((await runFlow('wm', { draft: true })).status, 'succeeded');
  assert.equal(await mark(), null, 'a test run of the working copy moved the watermark');
  // right after Publish version there is no separate working copy: a test run still stays a test run
  await mongoose.connection.collection('flows').updateOne({ _id: id }, { $set: { draft: null } });
  const test = await runFlow('wm', { draft: true });
  assert.equal(test.draft, true);
  assert.equal(test.flow_version, null);
  assert.equal(await mark(), null, 'a test run after publishing moved the watermark');
  assert.equal(await versions(), 0, 'a test run published an asset version');
  const real = await runFlow('wm');
  assert.equal(real.summary.steps.read.done, 3); // all rows: nothing was skipped
  assert.equal(await mark(), '2026-11-12');
  assert.equal(await versions(), 1);

  // a driver calling /finish again (it timed out waiting for the checks) gets the same outcome: nothing is published twice
  const internal = (p, body) => fetch(`${base}/internal${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-IDFP-Token': config.workerToken }, body: JSON.stringify(body) })
    .then((r) => r.json());
  const again = await Promise.all([internal(`/runs/${real._id}/finish`, { worker: 'w1' }), internal(`/runs/${real._id}/finish`, { worker: 'w1' })]);
  assert.deepEqual(again.map((x) => x.status), ['succeeded', 'succeeded']);
  assert.equal(await versions(), 1, 'a repeated finish published again');
  // a run failed because its driver looked lost, then finished by that (only slow) driver: succeeded, no stale error
  await internal(`/runs/${real._id}/status`, { status: 'failed', error: 'could not start driver: fetch failed' });
  assert.equal((await internal(`/runs/${real._id}/finish`, { worker: 'w2' })).status, 'succeeded');
  const healed = await get(`/runs/${real._id}`);
  assert.equal(healed.status, 'succeeded');
  assert.equal(healed.error, null);
});

test('a sensor watching another asset arms on its current version; storage backends in use cannot be deleted', async () => {
  await mongoose.connection.collection('assets').insertMany([{ name: 'sensor-a', latest_version: 2 }, { name: 'sensor-b', latest_version: 7 }]);
  assert.equal((await call('POST', '/flows', { name: 'watcher', spec: { steps: { files: { operator: 'list_files', params: { backend: 'cold', prefix: 'none' } } } } })).status, 200);
  const id = await flowId('watcher');
  await mongoose.connection.collection('flows').updateOne({ _id: id }, { $set: { sensor: { enabled: true, asset: 'sensor-a', seen_version: 2 } } });
  const put = async (sensor) => (await call('PUT', `/flows/${id}`, { sensor })).data.sensor;
  assert.equal((await put({ enabled: true, asset: 'sensor-a', seen_version: 0 })).seen_version, 2); // same asset: kept (the server's)
  assert.equal((await put({ enabled: true, asset: 'sensor-b', seen_version: 2 })).seen_version, 7); // another asset: its latest
  // an asset no flow exports is a typo: refused; one a flow exports but has not published yet is armed when it first appears
  assert.equal((await call('PUT', `/flows/${id}`, { sensor: { enabled: true, asset: 'not-yet' } })).status, 400);
  await mongoose.connection.collection('flows').insertOne({ _id: 'f-maker', name: 'maker', draft: { spec: { exports: [{ step: 's', asset: 'not-yet' }] } } });
  assert.equal((await put({ enabled: true, asset: 'not-yet' })).seen_version, null);

  // storage: the default work storage, the backup destination, a flow's work storage and the last backend stay
  assert.equal((await call('DELETE', '/storage/no-such')).status, 404);
  assert.equal((await call('DELETE', `/storage/${config.runRootBackend}`)).status, 409);
  assert.equal((await call('POST', '/storage', { name: 'spare', tier: 'cold', kind: 'posix', posix: { path: path.join(tmp, 'spare') } })).status, 200);
  assert.equal((await call('POST', '/flows', { name: 'on-spare', spec: { execution: { storage: 'spare' }, steps: { files: { operator: 'list_files', params: { backend: 'cold', prefix: 'none' } } } } })).status, 200);
  const refused = await call('DELETE', '/storage/spare');
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.includes('on-spare'), refused.data.error);
  assert.equal((await call('DELETE', `/flows/${await flowId('on-spare')}`)).status, 200);
  assert.equal((await call('DELETE', '/storage/spare')).status, 200);
});

const SAME = `from flowsdk import Operator
class Same(Operator):
    def process(self, item, ctx):
        return {"n": 1}
`;

test('a changed run parameter recomputes only the steps that use it; unknown parameters and data sources are refused', async () => {
  const dir = path.join(tmp, 'cold', 'pscope');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.csv'), 'id,amount\n1,5\n2,50\n');
  const spec = {
    params: { min: 1, other: 'x', ds: 'demo-mongo' },
    steps: {
      files: { operator: 'list_files', params: { backend: 'cold', prefix: 'pscope', include: ['*.csv'] } },
      same: { inputs: ['files'], code: { source: SAME } }, // reads no run parameter
      gate: { inputs: ['files'], code: { source: SAME }, when: 'size > params.min' }, // its condition reads min
      big: { operator: 'filter_records', inputs: ['files'], params: { where: 'amount > params.min' } }, // reads ctx.params
    },
  };
  assert.equal((await call('POST', '/flows', { name: 'pscope', spec })).status, 200);
  assert.equal((await runFlow('pscope')).status, 'succeeded');
  const other = (await runFlow('pscope', { params: { other: 'y' } })).summary.steps;
  assert.deepEqual([other.same.reused, other.gate.reused, other.big.done], [1, 1, 1], JSON.stringify(other)); // a source always lists
  const min = (await runFlow('pscope', { params: { min: 2 } })).summary.steps;
  assert.deepEqual([min.same.reused, min.gate.done, min.big.done], [1, 1, 1], JSON.stringify(min));

  // a typo in a parameter name is refused; a re-run carrying another version's parameters may drop them
  const id = await flowId('pscope');
  const typo = await call('POST', `/flows/${id}/runs`, { params: { mni: 3 } });
  assert.equal(typo.status, 400);
  assert.ok(typo.data.error.includes('mni'), typo.data.error);
  const carried = await call('POST', `/flows/${id}/runs`, { params: { mni: 3 }, ignore_unknown_params: true });
  assert.equal(carried.status, 200);
  assert.equal('mni' in carried.data.params, false);
  await waitRun(carried.data._id);

  // a data source named through ${params.x}: checked at run start, and counted as used with the default
  const viaParam = { ...spec, steps: { ...spec.steps, read: { operator: 'datasource_read', params: { datasource: '${params.ds}', target: 'orders' } } } };
  assert.equal((await call('POST', `/flows/${id}/versions`, { spec: viaParam })).status, 200);
  const nope = await call('POST', `/flows/${id}/runs`, { params: { ds: 'no-such-source' } });
  assert.equal(nope.status, 422);
  assert.ok(nope.data.error.includes('no-such-source'), nope.data.error);
  assert.ok((await get('/usage?datasource=demo-mongo')).some((u) => u.flow_name === 'pscope'));
});

test('files of a run that the latest asset version reused cannot be deleted', async () => {
  const dir = path.join(tmp, 'cold', 'reuse');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.txt'), 'a');
  const spec = {
    steps: { files: { operator: 'list_files', params: { backend: 'cold', prefix: 'reuse' } }, up: { inputs: ['files'], code: { source: SAME } } },
    exports: [{ step: 'up', asset: 'reuse-asset' }],
  };
  assert.equal((await call('POST', '/flows', { name: 'reuse', spec })).status, 200);
  assert.equal((await call('PUT', `/flows/${await flowId('reuse')}`, { draft: { spec } })).status, 200);
  const test = await runFlow('reuse', { draft: true }); // a test run computes `up`
  const real = await runFlow('reuse'); // the published run reuses it and publishes the asset
  assert.equal(real.summary.steps.up.reused, 1, JSON.stringify(real.summary.steps.up));
  const refused = await call('POST', `/runs/${test._id}/files/delete`);
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.includes('reuse-asset'), refused.data.error);
  assert.equal((await call('POST', `/runs/${real._id}/files/delete`)).status, 409);
});

test('recompute from an incremental source step reads everything again (a full refresh)', async () => {
  const { DatabaseSync } = await import('node:sqlite').catch(() => ({}));
  if (!DatabaseSync) return;
  const src = path.join(tmp, 'full.db');
  const db = new DatabaseSync(src);
  db.exec('CREATE TABLE rows (id INTEGER PRIMARY KEY, updated_at TEXT)');
  for (let i = 0; i < 8; i++) db.prepare('INSERT INTO rows VALUES (?, ?)').run(i, `2026-11-${String(1 + i).padStart(2, '0')}`);
  db.close();
  assert.equal((await call('POST', '/datasources', { name: 'full-src', connector: 'sqlite', settings: { path: src } })).status, 200);
  const spec = { steps: { read: { operator: 'datasource_read', params: { datasource: 'full-src', target: 'rows', page_size: 4, watermark_field: 'updated_at' } } } };
  assert.equal((await call('POST', '/flows', { name: 'full', spec })).status, 200);
  assert.equal((await runFlow('full')).summary.steps.read.done, 2);
  const again = await runFlow('full'); // only what is new: nothing
  assert.equal(again.lock.steps.read.params._since, '2026-11-08');
  const refresh = await runFlow('full', { start_from: 'read' });
  assert.equal(refresh.lock.steps.read.params._since, null);
  assert.equal(refresh.summary.steps.read.done, 2, JSON.stringify(refresh.summary.steps.read));
});

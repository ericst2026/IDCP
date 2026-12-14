// Check rules and dataset checks: warning limits and their relations, the rules' CRUD / permissions / versions,
// expression validation (never run as code), Check now and scheduled checks over a whole table, inside PostgreSQL.
// Needs MongoDB (IDFP_TEST_MONGO, default the docker one on 27027) and the runtime's Python (expressions, checks);
// the PostgreSQL part needs IDFP_TEST_PG (default the test database on 127.0.0.1:55301) and is skipped without it.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_rules_${rand}`;
process.env.IDFP_SCHEDULER = '0';
const run = promisify(execFile);
const PG = { host: '127.0.0.1', port: 55301, database: 'tcdb', username: 'tc', password: 'tcpass123', ...JSON.parse(process.env.IDFP_TEST_PG || '{}') };

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { checkErrors, checkProblems } = await import('../src/services/spec.js');
const { datasetCheckTick } = await import('../src/services/catalog.js');
const { stopHelpers } = await import('../src/services/python.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
const tokens = {};

async function call(method, p, body, who = 'admin') {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, data: ct.includes('json') ? await res.json() : null };
}

const pgUp = () => new Promise((resolve) => {
  const s = net.connect(PG.port, PG.host, () => { s.end(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(2000, () => { s.destroy(); resolve(false); });
});

/** Run SQL in the test database through the runtime's own connector (the server has no database driver). */
async function pgExec(sql, tries = 4) {
  const cfg = { name: 'x', connector: 'postgresql', settings: { ...PG, _mode: 'fields', connect_timeout: 8 } };
  try {
    await run(config.python, ['-c', 'import json,sys; from idfp import connectors; c = connectors.build(json.loads(sys.argv[1])); c.execute(sys.argv[2]); c.close()', JSON.stringify(cfg), sql],
      { cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir } });
  } catch (e) {
    if (tries <= 1 || !/timeout/i.test(String(e.stderr))) throw e;
    await pgExec(sql, tries - 1); // the test database's port forwarding sometimes misses a first connection
  }
}

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  for (const [who, role] of [['eng1', 'engineer'], ['eng2', 'engineer'], ['view1', 'viewer']]) {
    await User.create({ email: `${who}@test.local`, username: `cr-${who}`, name: who, role, password: await User.hashPassword('password1') });
  }
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = (await call('POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
  for (const who of ['eng1', 'eng2', 'view1']) tokens[who] = (await call('POST', '/auth/login', { email: `${who}@test.local`, password: 'password1' })).data.token;
});

after(async () => {
  server?.close();
  stopHelpers();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

const C = (check, args, extra = {}) => ({ check, args, ...extra });

test('a warning and an error limit in one check: the warning must come first', () => {
  assert.deepEqual(checkErrors([C('min_rows', { min: 1 }, { warn: { min: 1000 } })]), []);
  assert.deepEqual(checkErrors([C('max_empty', { field: 't', ratio: 0.1 }, { warn: { ratio: 0.05 } })]), []);
  assert.deepEqual(checkErrors([C('range', { field: 'n', min: 0, max: 1000 }, { warn: { max: 500 } })]), []);
  const before = /warning limit must be reached before the error limit/;
  assert.match(checkErrors([C('min_rows', { min: 1000 }, { warn: { min: 1 } })]).join(), before); // looser warning: never alone
  assert.match(checkErrors([C('min_rows', { min: 5 }, { warn: { min: 5 } })]).join(), before); // the same limit
  assert.match(checkErrors([C('max_pii', { ratio: 0.01 }, { warn: { ratio: 0.2 } })]).join(), before);
  assert.match(checkErrors([C('range', { field: 'n', max: 100 }, { warn: { max: 500 } })]).join(), before);
  assert.match(checkErrors([C('min_rows', { min: 1 }, { warn: { min: 10 }, severity: 'warn' })]).join(), /has severity error/);
  assert.match(checkErrors([C('in_set', { field: 's', values: ['a'] }, { warn: { values: ['a', 'b'] } })]).join(), /unknown warning limit/);
  assert.match(checkErrors([C('chat_format', { field: 'm' }, { warn: { min: 1 } })]).join(), /unknown warning limit/);
  assert.match(checkErrors([C('min_rows', { min: 1 }, { warn: { min: 2.5 } })]).join(), /whole number/);
  assert.match(checkErrors([C('min_rows', { min: 1 }, { scope: 'table' })]).join(), /scope must be run or dataset/);
});

test('relations: a two-level check is two checks; scopes are different data', () => {
  const p = (list) => checkProblems(list).map((x) => [x.index, x.level, x.message]);
  // the separate pair is allowed, with the hint to make it one check; the two-level check needs no hint
  assert.match(p([C('min_rows', { min: 1 }), C('min_rows', { min: 1000 }, { severity: 'warn' })])[0][2], /can be one check: error at 1, warning at 1000/);
  assert.deepEqual(p([C('min_rows', { min: 1 }, { warn: { min: 1000 } })]), []);
  // its warning level repeats a separate warning; its error level adds nothing next to a stricter error
  assert.match(p([C('min_rows', { min: 1 }, { warn: { min: 1000 } }), C('min_rows', { min: 1000 }, { severity: 'warn' })])[0][2], /repeats check 1/);
  assert.match(p([C('min_rows', { min: 1 }, { warn: { min: 1000 } }), C('min_rows', { min: 50 })])[0][2], /check 1 \(min_rows, error limit\) adds nothing/);
  // the same rule on this run's rows and on the whole dataset: not a repeat
  assert.deepEqual(p([C('unique', { field: 'id' }), C('unique', { field: 'id' }, { scope: 'dataset' })]), []);
  assert.equal(p([C('unique', { field: 'id' }, { scope: 'dataset' }), C('unique', { field: 'id' }, { scope: 'dataset' })])[0][1], 'error');
});

test('check rules: create, validate expressions, permissions, versions, official, delete with "used by"', async () => {
  // viewers use rules but do not make them; names and kinds are checked
  assert.equal((await call('POST', '/check-rules', { name: 'v-rule', kind: 'preset', base: { check: 'min_rows', args: { min: 1 } } }, 'view1')).status, 403);
  assert.equal((await call('POST', '/check-rules', { name: 'min_rows', kind: 'preset', base: { check: 'min_rows', args: { min: 1 } } }, 'eng1')).status, 400);
  assert.equal((await call('POST', '/check-rules', { name: 'x y', kind: 'row', expression: 'a > 1' }, 'eng1')).status, 400);
  assert.match((await call('POST', '/check-rules', { name: 'bad-preset', kind: 'preset', base: { check: 'min_rows', args: { min: -1 } } }, 'eng1')).data.error, /min must not be negative/);
  // expressions are parsed by the helper, never run: clear messages with the position
  const bad = await call('POST', '/check-rules', { name: 'evil', kind: 'dataset', expression: "__import__('os').system('id') > 0" }, 'eng1');
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /^expression: .*position \d+/);
  const typo = await call('POST', '/check-rules/validate', { kind: 'row', expression: "amount > 0 and status = 'paid'" }, 'eng1');
  assert.equal(typo.data.pos, 15);
  assert.deepEqual((await call('POST', '/check-rules/validate', { kind: 'dataset', expression: 'count_distinct(id) == count()' }, 'eng1')).data, { ok: true });

  const made = await call('POST', '/check-rules', { name: 'orders-min', kind: 'preset', description: 'At least one order', base: { check: 'min_rows', args: { min: 1 }, warn: { min: 100 } } }, 'eng1');
  assert.equal(made.status, 201);
  assert.equal(made.data.latest_version, 1);
  assert.equal(made.data.owner, 'eng1@test.local');
  assert.equal((await call('POST', '/check-rules', { name: 'amount-ok', kind: 'row', expression: 'amount >= 0' }, 'eng1')).status, 201);
  // others may not change it until they are co-editors
  assert.equal((await call('PUT', '/check-rules/orders-min', { description: 'x' }, 'eng2')).status, 403);
  assert.equal((await call('PUT', '/check-rules/orders-min/editors', { editors: ['eng2@test.local'] }, 'eng1')).status, 200);
  const desc = await call('PUT', '/check-rules/orders-min', { description: 'At least one order, warn below 100' }, 'eng2');
  assert.equal(desc.data.new_version, null); // the description changes in place
  const v2 = await call('PUT', '/check-rules/orders-min', { base: { check: 'min_rows', args: { min: 1 }, warn: { min: 500 } } }, 'eng2');
  assert.equal(v2.data.new_version, 2);
  assert.equal((await call('PUT', '/check-rules/orders-min', { base: { check: 'min_rows', args: { min: 1 }, warn: { min: 500 } } }, 'eng2')).data.new_version, null);
  const got = (await call('GET', '/check-rules/orders-min', undefined, 'view1')).data;
  assert.deepEqual(got.versions.map((v) => [v.version, v.base.warn.min]), [[2, 500], [1, 100]]);
  // official: only admins mark it, and then only admins change it
  assert.equal((await call('POST', '/check-rules/orders-min/official', { official: true }, 'eng1')).status, 403);
  assert.equal((await call('POST', '/check-rules/orders-min/official', { official: true })).status, 200);
  assert.equal((await call('PUT', '/check-rules/orders-min', { description: 'y' }, 'eng1')).status, 403);

  // a check names the rule and the version it was saved with; validation resolves it (a preset as its built-in rule)
  const urn = 'ds:pg-test/orders';
  await col('datasets').insertOne({ _id: urn, kind: 'table', system: 'pg-test', path: 'orders', name: 'pg-test/orders', owners: ['eng1@test.local'], tags: [] });
  const rep = await call('POST', '/checks/validate', { urn, checks: [{ rule: 'orders-min', version: 1 }, C('min_rows', { min: 1 }, { warn: { min: 100 } })] });
  assert.match(rep.data.problems.map((x) => x.message).join(), /repeats check 1/);
  assert.match((await call('POST', '/checks/validate', { urn, checks: [{ rule: 'orders-min', version: 9 }] })).data.problems[0].message, /has no version 9/);
  assert.match((await call('POST', '/checks/validate', { urn, checks: [{ rule: 'orders-min', version: 1, args: { min: 3 } }] })).data.problems[0].message, /preset brings its own limits/);
  const twice = await call('POST', '/checks/validate', { urn, checks: [{ rule: 'amount-ok', version: 1 }, { rule: 'amount-ok', version: 1 }] });
  assert.match(twice.data.problems[0].message, /repeats check 1/); // expression rules: exact duplicates only
  assert.equal((await call('PUT', `/datasets/${encodeURIComponent(urn)}/checks`, { checks: [{ rule: 'orders-min', version: 2, scope: 'dataset' }] }, 'eng1')).status, 200);
  // used: not deleted
  const del = await call('DELETE', '/check-rules/orders-min');
  assert.equal(del.status, 409);
  assert.match(del.data.error, /is used by dataset pg-test\/orders/);
  assert.equal((await call('DELETE', '/check-rules/amount-ok', undefined, 'eng2')).status, 403); // a co-editor of another rule, not its owner
  assert.equal((await call('DELETE', '/check-rules/amount-ok', undefined, 'eng1')).status, 200);
  const actions = (await col('audit').find({ target: { $in: ['orders-min', 'amount-ok'] } }).toArray()).map((a) => a.action);
  for (const a of ['check_rule.create', 'check_rule.update', 'check_rule.official', 'check_rule.delete']) assert.ok(actions.includes(a), a);
  await col('datasets').deleteOne({ _id: urn });
});

test('check rules travel in a transfer file', async () => {
  await call('POST', '/check-rules', { name: 'share-paid', kind: 'dataset', expression: "share(status == 'paid') >= 0.5" }, 'eng1');
  const res = await fetch(`${base}/api/v1/transfer/export`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens.admin}` }, body: JSON.stringify({ check_rules: ['share-paid'] }) });
  const zip = Buffer.from(await res.arrayBuffer());
  const imp = async (dry) => {
    const form = new FormData();
    form.append('file', new Blob([zip]), 'x.zip');
    return (await fetch(`${base}/api/v1/transfer/import${dry ? '?dry_run=1' : ''}`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}` }, body: form })).json();
  };
  assert.equal((await imp(true)).items.find((x) => x.kind === 'check rule').action, 'same');
  await col('check_rules').deleteOne({ _id: 'share-paid' });
  await col('check_rule_versions').deleteMany({ name: 'share-paid' });
  const done = await imp(false);
  assert.match(done.results.find((x) => x.kind === 'check rule').result, /created with v1/);
  assert.equal((await col('check_rules').findOne({ _id: 'share-paid' })).expression, "share(status == 'paid') >= 0.5");
});

test('Check now and scheduled checks: the whole table, inside PostgreSQL; history, permissions, notifications', async (t) => {
  if (!(await pgUp())) return t.skip(`no PostgreSQL at ${PG.host}:${PG.port}`);
  const table = `tmp_rules_${rand}`;
  await pgExec(`create table ${table} (id integer, status text, amount numeric)`);
  try {
    await pgExec(`insert into ${table} values (1, 'paid', 10), (2, 'paid', -5), (3, 'open', 30), (3, 'paid', 40)`);
    await col('datasources').insertOne({ name: 'pg-test', connector: 'postgresql', settings: { ...PG, _mode: 'fields' } });
    const urn = `ds:pg-test/${table}`;
    await col('datasets').insertOne({ _id: urn, kind: 'table', system: 'pg-test', path: table, name: `pg-test/${table}`, owners: ['eng1@test.local'], tags: [] });
    await call('POST', '/check-rules', { name: 'no-negative', kind: 'row', expression: 'amount >= 0' }, 'eng1');
    await call('POST', '/check-rules', { name: 'ids-unique', kind: 'dataset', expression: 'count_distinct(id) == count()' }, 'eng1');
    const checks = [C('min_rows', { min: 1 }, { warn: { min: 10 } }), C('unique', { field: 'id' }), C('in_set', { field: 'status', values: ['paid', 'open'] }),
      { rule: 'no-negative', version: 1, args: { ratio: 0.5 }, warn: { ratio: 0.1 } }, { rule: 'ids-unique', version: 1, severity: 'warn' }];
    const enc = encodeURIComponent(urn);
    assert.equal((await call('PUT', `/datasets/${enc}/checks`, { checks }, 'eng1')).status, 200);
    // only the owners (or an admin) run them
    assert.equal((await call('POST', `/datasets/${enc}/check-now`, {}, 'eng2')).status, 403);
    const job = await call('POST', `/datasets/${enc}/check-now`, {}, 'eng1');
    assert.equal(job.status, 202);
    assert.equal((await call('POST', `/datasets/${enc}/check-now`, {}, 'eng1')).status, 409); // one at a time
    let jobs;
    for (let i = 0; i < 120; i++) {
      jobs = (await call('GET', `/datasets/${enc}/check-jobs`)).data;
      if (jobs[0].status !== 'running') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(jobs[0].status, 'done', JSON.stringify(jobs[0]));
    const hist = (await call('GET', `/datasets/${enc}/checks`)).data;
    const by = (k) => hist.find((x) => (x.rule || x.check) === k);
    assert.ok(hist.every((x) => x.trigger === 'manual' && x.scope === 'dataset' && x.in_database === true), JSON.stringify(hist));
    assert.deepEqual([by('min_rows').status, by('min_rows').severity, by('min_rows').level], ['fail', 'warn', 'warn']);
    assert.equal(by('unique').bad, 1);
    assert.equal(by('in_set').status, 'pass');
    assert.deepEqual([by('no-negative').status, by('no-negative').severity], ['fail', 'warn']); // 25 %: above the warning share, below the error share
    assert.match(by('ids-unique').detail, /count_distinct\(id\) = 3, count\(\) = 4: false/);

    // a schedule: validated like a flow's, fires on the scheduler tick, failures go to the owners
    assert.equal((await call('PUT', `/datasets/${enc}/check-schedule`, { enabled: true, cron: '* * *' }, 'eng1')).status, 400);
    assert.equal((await call('PUT', `/datasets/${enc}/check-schedule`, { enabled: true, cron: '*/5 * * * *' }, 'eng1')).status, 200);
    await datasetCheckTick(); // first sight: starts the clock
    await col('datasets').updateOne({ _id: urn }, { $set: { 'check_schedule.last_at': new Date(Date.now() - 3_600_000) } });
    await datasetCheckTick();
    for (let i = 0; i < 120; i++) {
      jobs = (await call('GET', `/datasets/${enc}/check-jobs`)).data;
      if (jobs[0].trigger === 'schedule' && jobs[0].status !== 'running') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.deepEqual([jobs[0].trigger, jobs[0].status, jobs[0].by], ['schedule', 'done', 'eng1@test.local']);
    await new Promise((r) => setTimeout(r, 300));
    const notes = await col('notifications').find({ event: 'check.failed' }).toArray();
    const note = notes.find((n) => n.path === `/datasets/${urn}`);
    assert.ok(note?.to.includes('eng1@test.local'), JSON.stringify(notes));

    // a data source only admins may use: its owners who are not admins cannot check it
    await col('datasources').updateOne({ name: 'pg-test' }, { $set: { 'settings.used_by': 'admins' } });
    assert.equal((await call('POST', `/datasets/${enc}/check-now`, {}, 'eng1')).status, 403);
    assert.equal((await call('PUT', `/datasets/${enc}/check-schedule`, { enabled: true, cron: '0 * * * *' }, 'eng1')).status, 403);
  } finally {
    await pgExec(`drop table if exists ${table}`);
  }
});

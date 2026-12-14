// The data catalog: what may be added, check limits, schema changes, freshness rules, #tag search, datasets in transfer files,
// the Checks list, exported datasets (formerly data assets) and their owners; the catalog is always on.
// Needs MongoDB (IDFP_TEST_MONGO, default the docker one on 27027); no Python or Ray.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_cat_${rand}`;
process.env.IDFP_SCHEDULER = '0';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { createApp } = await import('../src/app.js');
const { syncAllIndexes, User } = await import('../src/models/index.js');
const { checkErrors, checkProblems } = await import('../src/services/spec.js');
const { diffSchemas } = await import('../src/services/catalog.js');
const mongoose = (await import('mongoose')).default;

let server;
let base;
let token;

async function call(method, p, body) {
  const res = await fetch(`${base}/api/v1${p}`, {
    method,
    headers: { ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, data: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
  await User.create({ email: config.adminEmail, name: 'Admin', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  await col('datasources').insertOne({ name: 'shop-db', connector: 'sqlite', settings: { path: '/tmp/none.db' } });
  await col('storage_backends').insertOne({ name: 'cold', tier: 'cold', kind: 'posix', posix: { path: '/tmp/cold' } });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('POST', '/auth/login', { email: config.adminEmail, password: config.adminPassword })).data.token;
});

after(async () => {
  server?.close();
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

test('check limits that can never be met are refused', () => {
  assert.ok(checkErrors([{ check: 'text_length', args: { field: 't', min: 50, max: 10 } }]).some((e) => e.includes('min must not be greater than max')));
  assert.ok(checkErrors([{ check: 'range', args: { field: 'n', min: 5, max: 1 } }]).length);
  assert.ok(checkErrors([{ check: 'min_rows', args: { min: -5 } }]).some((e) => e.includes('min must not be negative')));
  assert.deepEqual(checkErrors([{ check: 'range', args: { field: 'n', min: -10, max: 10 } }, { check: 'min_rows', args: { min: 0 } }]), []);
});

test('a type that only got narrower is a change but not breaking', () => {
  const f = (type) => ({ m: { type, present: 1 } });
  const narrow = diffSchemas(f('array|string'), f('array'));
  assert.equal(narrow.changed.length, 1);
  assert.equal(narrow.breaking, false);
  assert.equal(diffSchemas(f('number'), f('integer')).breaking, false);
  assert.equal(diffSchemas(f('array'), f('array|string')).breaking, true);
  assert.equal(diffSchemas(f('string'), f('integer')).breaking, true);
});

test('only existing things can be added to the catalog', async () => {
  const add = (body) => call('POST', '/datasets', body);
  assert.equal((await add({ kind: 'table', system: 'no-such-source', path: 'x' })).status, 400);
  assert.equal((await add({ kind: 'table', system: 'shop-db', path: '' })).status, 400);
  assert.equal((await add({ kind: 'folder', system: 'shop-db', path: 'x' })).status, 400); // a data source is not a backend
  assert.equal((await add({ kind: 'folder', system: 'no-backend', path: 'x' })).status, 400);
  assert.equal((await add({ kind: 'asset', path: 'nobody-exports-this' })).status, 400);
  assert.equal((await add({ kind: 'table', system: 'shop-db', path: 'orders' })).status, 201);
  assert.equal((await add({ kind: 'folder', system: 'cold', path: '' })).status, 201);
});

test('freshness: whole hours, and only on data a flow writes', async () => {
  const urn = 'ds:shop-db/orders';
  const put = (hours) => call('PUT', `/datasets/${encodeURIComponent(urn)}/freshness`, { hours });
  assert.equal((await put(24)).status, 400); // nobody writes it
  await col('dataset_uses').insertOne({ _id: `${urn}|f-1|save|write`, urn, flow_id: 'f-1', step_id: 'save', role: 'write', flow_version: 1, current: true });
  assert.equal((await put(0.01)).status, 400);
  assert.equal((await put(24)).status, 200);
  assert.equal((await put(0)).status, 200);
  // a use only an older flow version had does not count as a writer in the list
  await col('dataset_uses').updateOne({ _id: `${urn}|f-1|save|write` }, { $set: { current: false } });
  assert.equal((await call('GET', '/datasets')).data.find((d) => d.urn === urn).writers, 0);
  assert.equal((await put(24)).status, 400);
});

test('the search box finds a dataset by #tag', async () => {
  await call('PATCH', `/datasets/${encodeURIComponent('ds:shop-db/orders')}`, { tags: ['sales'] });
  const groups = (await call('GET', '/search?q=%23sales')).data.groups;
  assert.ok(groups.find((g) => g.kind === 'Datasets')?.items.some((i) => i.title === 'shop-db/orders'), JSON.stringify(groups));
});

test('dataset settings travel in a transfer file; an existing dataset only gets what it lacks', async () => {
  const urn = 'ds:shop-db/orders';
  const checks = [{ check: 'min_rows', args: { min: 100 }, severity: 'error' }];
  assert.equal((await call('PUT', `/datasets/${encodeURIComponent(urn)}/checks`, { checks })).status, 200);
  await call('PATCH', `/datasets/${encodeURIComponent(urn)}`, { description: 'orders of the shop' });
  const exp = await call('POST', '/transfer/export', { datasets: [urn] });
  assert.equal(exp.status, 200);
  const upload = async (dry) => {
    const fd = new FormData();
    fd.append('file', new Blob([exp.data]), 'export.zip');
    return call('POST', `/transfer/import${dry ? '?dry_run=1' : ''}`, fd);
  };
  // same server, nothing missing: kept
  assert.equal((await upload(true)).data.items.find((i) => i.kind === 'dataset')?.action, 'keep');
  // the dataset is gone here: it comes back with its checks, description and tags
  await col('datasets').deleteOne({ _id: urn });
  assert.equal((await upload(true)).data.items.find((i) => i.kind === 'dataset')?.action, 'add');
  const res = (await upload(false)).data.results.find((i) => i.kind === 'dataset');
  assert.equal(res.result, 'added');
  const d = await col('datasets').findOne({ _id: urn });
  assert.deepEqual(d.checks, checks);
  assert.equal(d.description, 'orders of the shop');
  assert.deepEqual(d.tags, ['sales']);
  // here without checks: they are filled in, the description written here stays
  await col('datasets').updateOne({ _id: urn }, { $set: { checks: [], description: 'written here' } });
  const fill = (await upload(false)).data.results.find((i) => i.kind === 'dataset');
  assert.match(fill.result, /filled in: checks/);
  const again = await col('datasets').findOne({ _id: urn });
  assert.deepEqual(again.checks, checks);
  assert.equal(again.description, 'written here');
});

test('checks are judged against each other: repeats, checks that add nothing, contradictions', () => {
  const C = (check, args, severity) => ({ check, args, ...(severity && { severity }) });
  const errs = (list, others) => checkProblems(list, others).filter((p) => p.level === 'error');
  const warns = (list, others) => checkProblems(list, others).filter((p) => p.level === 'warn');
  // the same rule twice (the reported case), also with another severity, also in another form (max_empty 0 %)
  assert.match(errs([C('min_rows', { min: 1 }, 'error'), C('min_rows', { min: 1 }, 'error')])[0].message, /check 2 \(min_rows\) repeats check 1/);
  assert.match(errs([C('unique', { field: 'id' }), C('unique', { field: 'id' }, 'warn')])[0].message, /another severity/);
  assert.equal(errs([C('not_null', { field: 'id' }), C('max_empty', { field: 'id', ratio: 0 })]).length, 1);
  // a looser check with the same or a lower severity adds nothing; with a higher one it is a fair early warning
  const sub = errs([C('min_rows', { min: 1 }), C('min_rows', { min: 100 })]);
  assert.equal(sub[0].index, 0);
  assert.match(sub[0].message, /adds nothing: check 2/);
  assert.equal(errs([C('min_rows', { min: 1 }, 'warn'), C('min_rows', { min: 100 })]).length, 1);
  // ...allowed, with a hint: one check with a warning limit says the same
  assert.deepEqual(checkProblems([C('min_rows', { min: 1 }), C('min_rows', { min: 1000 }, 'warn')]).map((p) => [p.index, p.level]), [[1, 'warn']]);
  assert.match(warns([C('min_rows', { min: 1 }), C('min_rows', { min: 1000 }, 'warn')])[0].message, /can be one check: error at 1, warning at 1000/);
  assert.equal(errs([C('not_null', { field: 'id' }), C('max_empty', { field: 'id', ratio: 0.1 }, 'warn')])[0].index, 1);
  assert.equal(errs([C('chat_format', { field: 'm' }), C('not_null', { field: 'm' })])[0].index, 1);
  assert.equal(errs([C('range', { field: 'n', min: 0, max: 100 }), C('range', { field: 'n', min: 0 })])[0].index, 1);
  assert.equal(errs([C('in_set', { field: 's', values: ['a'] }), C('in_set', { field: 's', values: ['a', 'b'] })])[0].index, 1);
  // other fields, a tolerated share, or unrelated rules: fine
  assert.deepEqual(checkProblems([C('not_null', { field: 'id' }), C('unique', { field: 'id' }), C('not_null', { field: 'text' }),
    C('text_length', { field: 'text', min: 200, max: 200000 }), C('max_pii', { field: 'text', ratio: 0.08 }, 'warn'), C('max_pii', { ratio: 0 }, 'warn')]), []);
  // contradictions
  const why = (list) => errs(list).map((e) => e.message).join(' | ');
  assert.match(why([C('in_set', { field: 's', values: ['a', 'b'] }), C('in_set', { field: 's', values: ['c'] })]), /no value is allowed by both/);
  assert.match(why([C('text_length', { field: 't', min: 50 }), C('text_length', { field: 't', max: 10 })]), /do not overlap/);
  assert.match(why([C('range', { field: 'n', min: 10 }), C('range', { field: 'n', max: 5 })]), /do not overlap/);
  assert.match(why([C('in_set', { field: 'n', values: ['500', '900'] }), C('range', { field: 'n', max: 100 })]), /inside the range/);
  assert.match(why([C('unique', { field: 's' }), C('in_set', { field: 's', values: ['x'] })]), /only one value/);
  assert.match(why([C('unique', { field: 'n' }), C('range', { field: 'n', min: 3, max: 3 })]), /only one value/);
  assert.match(why([C('chat_format', { field: 'm' }), C('text_length', { field: 'm', min: 1 })]), /length 0/);
  assert.match(why([C('min_rows', { min: 5 }), C('not_null', { field: 's' }), C('unique', { field: 's' }), C('in_set', { field: 's', values: ['a', 'b'] })]), /only 2 are allowed/);
  // with a tolerated share some rows may fail: no contradiction
  assert.deepEqual(errs([C('in_set', { field: 's', values: ['a'] }), C('in_set', { field: 's', values: ['c'], ratio: 0.5 })]), []);
  // possible but surely not meant: a warning
  assert.match(warns([C('in_set', { field: 'n', values: ['1', '500'] }), C('range', { field: 'n', max: 100 })])[0].message, /500 can never pass/);
  // single checks: arguments the rule does not read (there is no "at most N rows"), empty value lists, fractions
  assert.match(checkErrors([C('min_rows', { min: 100, max: 50 })]).join(), /unknown argument\(s\) max/);
  assert.match(checkErrors([C('in_set', { field: 's', values: [] })]).join(), /at least one allowed value/);
  assert.match(checkErrors([C('min_rows', { min: 1.5 })]).join(), /whole number/);
  // against the checks they run with (another owner's): contradictions refused, repeats only a warning
  const others = [{ where: 'the dataset ds:x/y', checks: [C('in_set', { field: 's', values: ['b'] }), C('min_rows', { min: 1 })] }];
  const cross = checkProblems([C('in_set', { field: 's', values: ['a'] }), C('min_rows', { min: 1 })], others);
  assert.deepEqual(cross.map((p) => [p.index, p.level]), [[0, 'error'], [1, 'warn']]);
  assert.match(cross[0].message, /check 1 of the dataset ds:x\/y/);
  assert.deepEqual(checkProblems([C('min_rows', { min: 1 })], [{ where: 'w', checks: [C('min_rows', { min: 1 }), C('min_rows', { min: 1 })] }]).filter((p) => p.level === 'error'), []); // the others' own repeats are not ours
});

test('a dataset\'s checks are checked against each other and against the writing step\'s before they are saved', async () => {
  const urn = 'ds:shop-db/orders_clean';
  await col('datasets').insertOne({ _id: urn, kind: 'table', system: 'shop-db', path: 'orders_clean', name: 'shop-db/orders_clean', owners: [], tags: [] });
  const put = (checks, lang) => fetch(`${base}/api/v1/datasets/${encodeURIComponent(urn)}/checks`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(lang && { 'Accept-Language': lang }) }, body: JSON.stringify({ checks }),
  }).then(async (r) => ({ status: r.status, data: await r.json() }));
  const twice = [{ check: 'min_rows', args: { min: 1 }, severity: 'error' }, { check: 'min_rows', args: { min: 1 }, severity: 'error' }];
  const res = await put(twice);
  assert.equal(res.status, 400);
  assert.match(res.data.error, /repeats check 1/);
  assert.match((await put(twice, 'fr')).data.error, /répète le contrôle 1/); // in the reader's language
  // the flow step that writes it has its own checks: evaluated together
  const spec = { steps: { save: { operator: 'datasource_write', inputs: ['clean'], params: { datasource: 'shop-db', target: 'orders_clean' },
    checks: [{ check: 'in_set', args: { field: 'status', values: ['paid'] } }, { check: 'min_rows', args: { min: 10 } }] } } };
  await col('flows').insertOne({ _id: 'f-chk', name: 'chk-flow', latest_version: 1, owner: config.adminEmail });
  await col('flow_versions').insertOne({ _id: 'fv-chk-1', flow_id: 'f-chk', version: 1, spec });
  await col('dataset_uses').insertOne({ _id: `${urn}|f-chk|save|write`, urn, flow_id: 'f-chk', step_id: 'save', role: 'write', flow_version: 1, current: true });
  const clash = await put([{ check: 'in_set', args: { field: 'status', values: ['lost'] } }]);
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /contradicts check 1 of step "save" in flow "chk-flow"/);
  const ok = await put([{ check: 'min_rows', args: { min: 1 }, severity: 'warn' }, { check: 'unique', args: { field: 'id' } }]);
  assert.equal(ok.status, 200);
  assert.match(ok.data.warnings.join(), /overlaps check 2 of step "save"/);
  // the editor asks as you type: for a dataset (urn) and for a flow step (spec + step: the datasets it writes)
  const v = await call('POST', '/checks/validate', { urn, checks: [{ check: 'in_set', args: { field: 'status', values: ['lost'] } }] });
  assert.deepEqual(v.data.problems.map((p) => [p.index, p.level]), [[0, 'error']]);
  const s = await call('POST', '/checks/validate', { spec, step: 'save', checks: [{ check: 'unique', args: { field: 'id' } }, { check: 'in_set', args: { field: 'id', values: ['1'] } }] });
  assert.deepEqual(s.data.problems.map((p) => [p.index, p.level]), [[1, 'error'], [0, 'warn']]); // the dataset has unique id too
  const st = await call('POST', '/checks/validate', { spec: { ...spec, steps: { save: { ...spec.steps.save, checks: [{ check: 'unique', args: { field: 'id' } }] } } }, step: 'save', checks: [{ check: 'unique', args: { field: 'id' } }] });
  assert.match(st.data.problems[0]?.message || '', /repeats check 2 of the dataset ds:shop-db\/orders_clean/);
});

test('the data catalog is always on: the old switch is ignored, everyone sees datasets', async () => {
  // an older client (or an old settings document) switching it off changes nothing
  assert.equal((await call('PUT', '/admin/settings', { catalog_enabled: false })).status, 200);
  await col('settings').updateOne({ _id: 'platform' }, { $set: { catalog_enabled: false } }, { upsert: true }); // a value saved before
  const me = (await call('GET', '/auth/me')).data;
  assert.equal('catalog_enabled' in me, false);
  assert.equal('show_catalog' in me, false);
  assert.equal('catalog_enabled' in (await call('GET', '/admin/settings')).data.settings, false);
  assert.equal((await call('PATCH', '/auth/me', { show_catalog: false })).status, 200);
  assert.equal((await col('users').findOne({ email: config.adminEmail })).show_catalog, undefined);
  assert.equal((await call('GET', '/datasets')).status, 200);
  // the top bar's search finds datasets for everyone
  await call('PATCH', `/datasets/${encodeURIComponent('ds:shop-db/orders')}`, { tags: ['sales'] });
  const groups = (await call('GET', '/search?q=%23sales')).data.groups;
  assert.ok(groups.find((g) => g.kind === 'Datasets')?.items.length, JSON.stringify(groups));
});

test('exported datasets: in the catalog with their producer and latest version; owners from the producing flow', async () => {
  const eng = 'eng-exp@example.com';
  await User.create({ email: eng, name: 'Eng', role: 'engineer', password: await User.hashPassword('secret123') });
  await col('flows').insertOne({ _id: 'f-exp', name: 'exp-flow', latest_version: 1, owner: eng, editors: [] });
  await col('assets').insertOne({ name: 'exp-out', flow: 'exp-flow', step: 'make', latest_version: 2, created_at: new Date() });
  await col('asset_versions').insertMany([1, 2].map((v) => ({ asset: 'exp-out', version: v, run_id: `r-exp-${v}`, step_id: 'make', flow: 'exp-flow', flow_version: 1, count: 3, created_at: new Date() })));
  // published before the catalog collected it: listed anyway, owned by the flow's owner
  const row = (await call('GET', '/datasets?kind=asset')).data.find((d) => d.urn === 'asset:exp-out');
  assert.equal(row.latest_version, 2);
  assert.deepEqual(row.producer, { flow: 'exp-flow', step: 'make' });
  assert.deepEqual(row.owners, [eng]);
  const page = (await call('GET', `/datasets/${encodeURIComponent('asset:exp-out')}`)).data;
  assert.equal(page.exported.flow_id, 'f-exp');
  assert.equal(page.exported.latest.run_id, 'r-exp-2');
  assert.equal(page.may_manage, true); // an admin
  // the producing flow's owner may manage it even after its owners changed; another engineer may not
  await col('datasets').updateOne({ _id: 'asset:exp-out' }, { $set: { owners: [config.adminEmail], owners_set: true } });
  const other = 'eng-other@example.com';
  await User.create({ email: other, name: 'Other', role: 'engineer', password: await User.hashPassword('secret123') });
  const as = async (email) => (await call('POST', '/auth/login', { email, password: 'secret123' })).data.token;
  const saved = token;
  try {
    token = await as(eng);
    assert.equal((await call('GET', `/datasets/${encodeURIComponent('asset:exp-out')}`)).data.may_manage, true);
    assert.equal((await call('PATCH', `/datasets/${encodeURIComponent('asset:exp-out')}`, { tags: ['ml'] })).status, 200);
    token = await as(other);
    assert.equal((await call('GET', `/datasets/${encodeURIComponent('asset:exp-out')}`)).data.may_manage, false);
    const refused = await call('PATCH', `/datasets/${encodeURIComponent('asset:exp-out')}`, { tags: ['x'] });
    assert.equal(refused.status, 403);
    assert.match(refused.data.error, /the owner of flow exp-flow/);
    assert.equal((await call('DELETE', `/datasets/${encodeURIComponent('asset:exp-out')}`)).status, 403);
  } finally {
    token = saved;
  }
  // deleting an exported dataset hides it with its versions and takes it out of the catalog
  assert.equal((await call('DELETE', `/datasets/${encodeURIComponent('asset:exp-out')}`)).status, 200);
  assert.equal(await col('datasets').findOne({ _id: 'asset:exp-out' }), null);
  assert.equal(await col('assets').findOne({ name: 'exp-out' }), null);
  assert.equal(await col('asset_versions').countDocuments({ asset: 'exp-out' }), 0);
});

test('Data quality → Checks: every check in use with its latest result', async () => {
  const urn = 'ds:shop-db/quality_list';
  const min = { check: 'min_rows', args: { min: 5 }, severity: 'error' };
  const uniq = { check: 'unique', args: { field: 'id' }, severity: 'warn' };
  await col('datasets').insertOne({ _id: urn, kind: 'table', system: 'shop-db', path: 'quality_list', name: 'shop-db/quality_list', owners: [], tags: [],
    checks: [min, uniq], freshness: { hours: 24 }, late_since: new Date(Date.now() - 3600_000) });
  const t0 = new Date(Date.now() - 60_000);
  await col('dataset_checks').insertMany([
    { urn, at: t0, trigger: 'run', run_id: 'r-old', ...min, status: 'fail', detail: 'old', on: urn, scope: 'run' },
    { urn, at: new Date(), trigger: 'manual', by: config.adminEmail, ...min, status: 'pass', detail: '9 rows (at least 5)', scope: 'dataset' },
    { urn, at: new Date(), trigger: 'run', run_id: 'r-x', check: 'not_null', args: { field: 'id' }, status: 'fail', on: 'step', scope: 'run' }, // a step's check: not this dataset's
  ]);
  await col('flows').insertOne({ _id: 'f-ql', name: 'ql-flow', latest_version: 2, owner: config.adminEmail });
  await col('flow_versions').insertOne({ _id: 'fv-ql-2', flow_id: 'f-ql', version: 2, spec: { steps: { clean: { operator: 'x', checks: [{ check: 'not_null', args: { field: 'id' } }, { rule: 'my-rule', version: 1 }] } } } });
  await col('runs').insertMany([
    { _id: 'r-ql-1', flow_id: 'f-ql', flow_name: 'ql-flow', flow_version: 2, draft: false, trigger: 'schedule', created_at: new Date(), finished_at: new Date(),
      checks: [{ check: 'not_null', args: { field: 'id' }, severity: 'error', status: 'fail', detail: '2 of 10 rows empty', step: 'clean', on: 'step' }] },
    { _id: 'r-ql-test', flow_id: 'f-ql', flow_name: 'ql-flow', flow_version: 0, draft: true, created_at: new Date(Date.now() + 1000),
      checks: [{ check: 'not_null', args: { field: 'id' }, severity: 'error', status: 'pass', step: 'clean', on: 'step' }] }, // a test run: not counted
  ]);
  const rows = (await call('GET', '/checks')).data;
  const mine = rows.filter((x) => x.urn === urn || x.flow_id === 'f-ql');
  const byId = Object.fromEntries(mine.map((x) => [x.id, x]));
  assert.equal(byId[`${urn}#0`].result.status, 'pass'); // the latest of the two results (Check now)
  assert.equal(byId[`${urn}#0`].result.trigger, 'manual');
  assert.equal(byId[`${urn}#0`].may_check, true);
  assert.equal(byId[`${urn}#1`].result, null); // not run yet
  assert.equal(byId[`${urn}#1`].check.severity, 'warn');
  assert.equal(byId[`${urn}#freshness`].result.status, 'late');
  assert.equal(byId['f-ql/clean#0'].result.status, 'fail');
  assert.equal(byId['f-ql/clean#0'].result.run_id, 'r-ql-1');
  assert.equal(byId['f-ql/clean#0'].result.run_trigger, 'schedule');
  assert.equal(byId['f-ql/clean#1'].check.rule, 'my-rule');
  assert.equal(byId['f-ql/clean#1'].result, null);
  assert.equal(mine.length, 5);
});

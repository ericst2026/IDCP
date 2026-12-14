/**
 * Lookups in the ledger, driven directly (no driver, no workers): match group (the short form `lookup: <step>`, whose
 * cache keys must not change), match field, match all (one digest of the whole lookup side in every item's key, the
 * size limit). MongoDB as in flows.test.js (a throw-away database on localhost:27027, or IDFP_TEST_MONGO).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const rand = Math.random().toString(36).slice(2, 8);
const MONGO = process.env.IDFP_TEST_MONGO || 'mongodb://127.0.0.1:27027';
process.env.NODE_ENV = 'test';
process.env.IDFP_MONGO_URI = `${MONGO}/idfp_test_lookup_${rand}`;
process.env.IDFP_SCHEDULER = '0';

const { config } = await import('../src/config/env.js');
const { col, connectDB } = await import('../src/config/db.js');
const { syncAllIndexes } = await import('../src/models/index.js');
const ledger = await import('../src/services/ledger.js');
const { sha256 } = await import('../src/utils/util.js');
const mongoose = (await import('mongoose')).default;

before(async () => {
  await connectDB(config.mongoUri);
  await syncAllIndexes();
});

after(async () => {
  await mongoose.connection.dropDatabase().catch(() => {});
  await mongoose.disconnect();
});

let n = 0;
/** A run with this lock (steps as the run lock holds them). */
async function newRun(steps) {
  const _id = `r-${rand}-${(n += 1)}`;
  await col('runs').insertOne({ _id, status: 'running', params: {}, lock: { steps } });
  return _id;
}
const src = { shape: 'source', inputs: [], signature: 'sig-src' };
const itemsOf = async (run, step) => col('work_items').find({ run_id: run, step_id: step }).sort({ key: 1 }).toArray();
const byKey = (list) => Object.fromEntries(list.map((d) => [d.key, d]));

/** List the sources (customers first unless told otherwise), then one heartbeat: the lookup step opens. */
async function feed(run, { customers, orders }) {
  await ledger.addSourceItems(run, 'customers', customers);
  await ledger.markListed(run, 'customers');
  await ledger.addSourceItems(run, 'orders', orders);
  await ledger.markListed(run, 'orders');
  await ledger.heartbeat(run, 'w');
}

const CUSTOMERS = [
  { key: 'c1', uri: 'idfp://warm/c1.json', fingerprint: 'f-c1', fields: { segment: 'enterprise', discount: 0.1, code: 'A-1' } },
  { key: 'c2', uri: 'idfp://warm/c2.json', fingerprint: 'f-c2', fields: { segment: 'smb', discount: 0, code: 'B-2' } },
  { key: '17', uri: 'idfp://warm/17.json', fingerprint: 'f-17', fields: { segment: 'enterprise', discount: 0.2, code: 'C-3' } },
];
const ORDERS = [
  { key: 'o1', fingerprint: 'f-o1', fields: { customer_id: 'c1', code: 'B-2' } },
  { key: 'o2', fingerprint: 'f-o2', fields: { customer_id: 'c2' } },
  { key: 'o3', fingerprint: 'f-o3', fields: { customer_id: 'c9' } }, // no such customer
  { key: 'o4', fingerprint: 'f-o4', fields: {} }, // no customer_id at all
  { key: 'o5', fingerprint: 'f-o5', fields: { customer_id: 17 } }, // a number finds the key "17"
];

test('match field: each item gets the fields of the lookup item whose key is its `on` value; no match skips', async () => {
  const run = await newRun({
    customers: src, orders: src,
    enrich: { shape: 'map', inputs: ['orders'], signature: 'sig-enrich', when: 'lookup.discount > 0',
      lookup: { step: 'customers', match: 'field', on: 'customer_id' } },
  });
  await ledger.addSourceItems(run, 'orders', ORDERS);
  await ledger.markListed(run, 'orders');
  await ledger.heartbeat(run, 'w');
  assert.equal((await itemsOf(run, 'enrich')).length, 0, 'waits for its lookup step');
  await ledger.addSourceItems(run, 'customers', CUSTOMERS);
  await ledger.markListed(run, 'customers');
  await ledger.heartbeat(run, 'w');
  const it = byKey(await itemsOf(run, 'enrich'));
  assert.equal(it.o1.status, 'pending');
  assert.deepEqual(it.o1.lookup, CUSTOMERS[0].fields);
  assert.equal(it.o5.status, 'pending');
  assert.equal(it.o5.lookup.discount, 0.2);
  for (const k of ['o2', 'o3', 'o4']) assert.equal(it[k].status, 'skipped', k); // discount 0, no match, no value
  // the lookup result is part of the cache key, and the worker gets it with the claim (ctx.lookup)
  assert.equal(it.o1.cache_key, ledger.cacheKey('sig-enrich', 'o1', `f-o1|lookup:${JSON.stringify(CUSTOMERS[0].fields)}`));
  const claimed = byKey(await ledger.claim(run, 'enrich', 10, 'w'));
  assert.deepEqual(claimed.o1.lookup, CUSTOMERS[0].fields);
});

test('match field with key_field matches a field of the lookup items instead of their key', async () => {
  const run = await newRun({
    customers: src, orders: src,
    enrich: { shape: 'map', inputs: ['orders'], signature: 'sig-kf', lookup: { step: 'customers', match: 'field', on: 'code', key_field: 'code' } },
  });
  await feed(run, { customers: CUSTOMERS, orders: ORDERS });
  const it = byKey(await itemsOf(run, 'enrich'));
  assert.equal(it.o1.lookup.segment, 'smb'); // o1's code B-2 is c2's code
  assert.deepEqual(it.o2.lookup, {}); // no code: an empty lookup (no condition here, so it still runs)
  assert.equal(it.o2.status, 'pending');
});

test('match all: one digest of the lookup side in every key; a change there computes every item again', async () => {
  const lock = {
    customers: src, orders: src,
    join: { shape: 'map', inputs: ['orders'], signature: 'sig-join', lookup: { step: 'customers', match: 'all' } },
  };
  const digest = (list) => sha256(list.map((c) => `${c.key}|${c.fingerprint}\n`).sort().join(''));
  const first = await newRun(lock);
  await feed(first, { customers: CUSTOMERS, orders: ORDERS });
  const it = byKey(await itemsOf(first, 'join'));
  assert.equal(Object.keys(it).length, ORDERS.length);
  const d1 = digest(CUSTOMERS);
  assert.equal(it.o1.lookup_digest, d1);
  assert.equal(it.o1.cache_key, ledger.cacheKey('sig-join', 'o1', `f-o1|lookup-all:${d1}`));
  assert.equal(it.o1.fields.lookup, undefined); // no per-item fields for conditions
  // the worker reads the lookup side a page at a time
  const side = await ledger.lookupItems(first, 'join', null, 2);
  assert.deepEqual(side.map((d) => d.key), ['17', 'c1']);
  assert.deepEqual((await ledger.lookupItems(first, 'join', 'c1', 2)).map((d) => d.key), ['c2']);
  // finish the run's items: the next run with the same customers reuses them all
  const claimed = await ledger.claim(first, 'join', 10, 'w');
  assert.equal(claimed[0].lookup_digest, d1);
  await ledger.report(first, 'join', 'w', claimed.map((c) => ({ key: c.key, status: 'done', output_uri: `idfp://warm/${c.key}.jsonl`, output_sha: `s-${c.key}` })));
  const same = await newRun(lock);
  await feed(same, { customers: CUSTOMERS, orders: ORDERS });
  assert.ok((await itemsOf(same, 'join')).every((d) => d.status === 'reused'));
  // one customer changed: every order is computed again, not only the ones of that customer
  const changed = CUSTOMERS.map((c) => (c.key === 'c2' ? { ...c, fingerprint: 'f-c2-new' } : c));
  const again = await newRun(lock);
  await feed(again, { customers: changed, orders: ORDERS });
  const items = await itemsOf(again, 'join');
  assert.ok(items.every((d) => d.status === 'pending' && d.lookup_digest === digest(changed)), JSON.stringify(items.map((d) => d.status)));
});

test('match all: a lookup side over the limit fails the step with the reason instead of loading it', async () => {
  const run = await newRun({
    customers: src, orders: src,
    join: { shape: 'map', inputs: ['orders'], signature: 'sig-big', lookup: { step: 'customers', match: 'all' } },
    after: { shape: 'map', inputs: ['join'], signature: 'sig-after' },
  });
  const big = [{ key: 'all', uri: 'idfp://warm/all.parquet', fingerprint: 'f', fields: { rows: ledger.LOOKUP_ALL_MAX_ROWS + 1 } }];
  await feed(run, { customers: big, orders: ORDERS.slice(0, 2) });
  const it = await itemsOf(run, 'join');
  assert.ok(it.every((d) => d.status === 'failed' && /too large for match all: 500001 rows \(at most 500000\)/.test(d.error)), JSON.stringify(it));
  assert.ok((await itemsOf(run, 'after')).every((d) => d.status === 'upstream_failed'));
  assert.match(ledger.lookupTooLarge('x', { rows: 1, bytes: ledger.LOOKUP_ALL_MAX_BYTES + 1 }), /201 MB \(at most 200 MB\)/);
  assert.equal(ledger.lookupTooLarge('x', { rows: 10, bytes: 10 }), null);
});

test('match group: the short form and {step, match: group} give the same items and the same cache keys as before', async () => {
  const keys = {};
  for (const form of ['threshold', { step: 'threshold', match: 'group' }]) {
    const run = await newRun({
      chunks: src,
      threshold: { shape: 'aggregate', inputs: ['chunks'], group_by: 'doc', signature: 'sig-th' },
      correct: { shape: 'map', inputs: ['chunks'], signature: 'sig-fix', when: 'score < lookup.threshold', lookup: form },
    });
    await ledger.addSourceItems(run, 'chunks', [
      { key: 'd1/0', fingerprint: 'f1', fields: { doc: 'd1', score: 0.3 } },
      { key: 'd1/1', fingerprint: 'f2', fields: { doc: 'd1', score: 0.9 } },
      { key: 'd2/0', fingerprint: 'f3', fields: { doc: 'd2', score: 0.3 } },
    ]);
    await ledger.markListed(run, 'chunks');
    await ledger.heartbeat(run, 'w'); // seals the aggregate: one item per doc
    const groups = await ledger.claim(run, 'threshold', 10, 'w');
    await ledger.report(run, 'threshold', 'w', groups.map((g) => ({ key: g.key, status: 'done', output_sha: `s-${g.key}`,
      fields: { doc: g.key, threshold: g.key === 'd1' ? 0.5 : 0.1 } })));
    await ledger.heartbeat(run, 'w'); // opens `correct`
    const it = byKey(await itemsOf(run, 'correct'));
    assert.equal(it['d1/0'].status, 'pending');
    assert.equal(it['d1/1'].status, 'skipped');
    assert.equal(it['d2/0'].status, 'skipped'); // its own document's threshold is lower
    // the key formula of flows saved before the match modes: unchanged, so their caches stay valid
    assert.equal(it['d1/0'].cache_key, ledger.cacheKey('sig-fix', 'd1/0', `f1|lookup:${JSON.stringify({ doc: 'd1', threshold: 0.5 })}`));
    keys[typeof form] = it['d1/0'].cache_key;
  }
  assert.equal(keys.string, keys.object);
});

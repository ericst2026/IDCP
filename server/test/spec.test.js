import assert from 'node:assert/strict';
import { test } from 'node:test';
import { descendants, evalCondition, parseCondition, substitute, topoOrder, validate } from '../src/services/spec.js';
import { canonicalJson } from '../src/utils/util.js';

test('conditions parse safely and evaluate against fields, meta and params', () => {
  const c = parseCondition('score < params.threshold and pages >= 2');
  assert.equal(evalCondition(c, { score: 0.5 }, { pages: 3 }, { threshold: 0.7 }), true);
  assert.equal(evalCondition(c, { score: 0.9 }, { pages: 3 }, { threshold: 0.7 }), false);
  assert.equal(evalCondition(c, {}, {}, { threshold: 0.7 }), false); // missing field -> false
  assert.equal(evalCondition(parseCondition('kind == "pdf"'), { kind: 'pdf' }), true);
  assert.throws(() => parseCondition("__import__('os')"));
});

test('substitute keeps the type of whole-string references', () => {
  assert.deepEqual(substitute({ a: '${params.x}', b: 'v${params.x}' }, { x: 3 }), { a: 3, b: 'v3' });
});

test('canonical JSON ignores key order', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } }), canonicalJson({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
});

test('validate catches cycles, bad merges and dynamic pools', () => {
  const resolved = new Map([
    ['list_files', { shape: 'source', params: {} }],
    ['m', { shape: 'map', params: {} }],
    ['merge_text', { shape: 'merge', params: {} }],
  ]);
  const cyc = { steps: { a: { operator: 'm', inputs: ['b'] }, b: { operator: 'm', inputs: ['a'] } } };
  assert.ok(validate(cyc, { resolved }).errors.some((e) => e.message.includes('cycle')));
  const badMerge = { steps: { src: { operator: 'list_files' }, x: { operator: 'm', inputs: ['src'] }, mg: { operator: 'merge_text', inputs: ['x'], group_of: 'x' } } };
  assert.ok(validate(badMerge, { resolved }).errors.some((e) => e.message.includes('split')));
  const pools = { execution: { pool: 'gpu' }, steps: { src: { operator: 'list_files' } } };
  assert.ok(validate(pools, { resolved }).errors.some((e) => e.message.includes('dynamic pools')));
});

test('graph helpers', () => {
  const steps = { a: {}, b: { inputs: ['a'] }, c: { inputs: ['b'] }, d: { inputs: ['a'] } };
  assert.deepEqual(topoOrder(steps), ['a', 'b', 'c', 'd']);
  assert.deepEqual([...descendants(steps, 'a')].sort(), ['b', 'c', 'd']);
});

test('validate refuses ${params.x} for a run parameter the flow does not have', () => {
  const resolved = new Map([['list_files', { shape: 'source', params: { prefix: {}, backend: {} } }]]);
  const spec = (params) => ({ params, steps: { src: { operator: 'list_files', params: { prefix: 'scans/${params.folder}/', backend: { nested: ['${params.tier}'] } } } } });
  const errs = validate(spec({ folder: 'in' }), { resolved }).errors.map((e) => e.message);
  assert.ok(errs.some((m) => m.includes('${params.tier}') && m.includes('not a flow parameter')), JSON.stringify(errs));
  assert.ok(!errs.some((m) => m.includes('${params.folder}')));
  assert.deepEqual(validate(spec({ folder: 'in', tier: 'cold' }), { resolved }).errors, []);
});

test('validate checks execution resources before they reach Ray', () => {
  const resolved = new Map([['list_files', { shape: 'source', params: {} }]]);
  const errs = (resources) => validate({ steps: { src: { operator: 'list_files', resources } } }, { resolved }).errors.map((e) => e.message);
  assert.deepEqual(errs({ num_cpus: 0.5, num_gpus: 0, memory: 2 * 1024 ** 3 }), []);
  assert.deepEqual(errs({ num_cpus: null, memory: '' }), []); // unset
  assert.ok(errs({ num_cpus: -1 }).some((m) => m.includes('resources.num_cpus')));
  assert.ok(errs({ num_gpus: 'two' }).some((m) => m.includes('resources.num_gpus')));
  assert.ok(errs({ memory: 1.5 }).some((m) => m.includes('resources.memory')));
  assert.deepEqual(errs({ num_gpus: 1, gpu_memory_gb: 20 }), []);
  assert.ok(errs({ gpu_memory_gb: -2 }).some((m) => m.includes('resources.gpu_memory_gb')));
  assert.ok(errs({ gpu_memory_gb: '20G' }).some((m) => m.includes('resources.gpu_memory_gb')));
  assert.ok(errs({ memory: 0 }).some((m) => m.includes('resources.memory')));
  assert.ok(errs({ memory: '1G' }).some((m) => m.includes('resources.memory')));
  assert.ok(errs([1]).some((m) => m.includes('resources must be a mapping')));
});

test('validate flags conditions that can never be true', () => {
  const resolved = new Map([['list_files', { shape: 'source', params: {} }], ['m', { shape: 'map', params: {} }]]);
  const check = (when) => validate({ steps: { src: { operator: 'list_files' }, x: { operator: 'm', inputs: ['src'], when } } }, { resolved });
  assert.ok(check('lookup.threshold > 0').errors.some((e) => e.message.includes('choose the lookup step')));
  const text = check('text == "x"');
  assert.deepEqual(text.errors, []);
  assert.ok(text.warnings.some((w) => w.step === 'x' && w.message.includes('`text`')));
  assert.deepEqual(check('rows > 0'), { errors: [], warnings: [], shapes: check('rows > 0').shapes });
});

test('lookup forms: a step id (match group) or {step, match, on}, each checked against the flow', () => {
  const resolved = new Map([['src', { shape: 'source', params: {} }], ['m', { shape: 'map', params: {} }],
    ['agg', { shape: 'aggregate', params: {} }], ['split', { shape: 'split', params: {} }]]);
  const errs = (lookup, when, more = {}) => validate({ steps: {
    orders: { operator: 'src' }, customers: { operator: 'src' }, totals: { operator: 'agg', inputs: ['orders'], group_by: 'customer_id' },
    parts: { operator: 'split', inputs: ['customers'] },
    x: { operator: 'm', inputs: ['orders'], lookup, when }, y: { operator: 'm', inputs: ['x'] }, ...more,
  } }, { resolved }).errors.map((e) => e.message);
  // valid forms
  assert.deepEqual(errs('totals', 'amount < lookup.total'), []); // the short form (match group)
  assert.deepEqual(errs({ step: 'totals' }, 'amount < lookup.total'), []);
  assert.deepEqual(errs({ step: 'customers', match: 'field', on: 'customer_id' }, 'lookup.discount > 0'), []);
  assert.deepEqual(errs({ step: 'customers', match: 'field', on: 'code', key_field: 'code' }), []);
  assert.deepEqual(errs({ step: 'customers', match: 'all' }), []);
  // what is refused
  const has = (list, text) => assert.ok(list.some((m) => m.includes(text)), `${text}: ${JSON.stringify(list)}`);
  has(errs('customers'), 'must be an aggregate step'); // group needs an aggregate
  has(errs({ step: 'customers', match: 'field' }), 'needs `on`');
  has(errs({ step: 'customers', match: 'all', on: 'customer_id' }), 'only for lookup match field');
  has(errs({ step: 'customers', match: 'nearest' }), 'lookup match must be one of group, field, all');
  has(errs({ step: 'customers', match: 'all' }, 'lookup.discount > 0'), 'match all gives conditions no lookup');
  has(errs({ step: 'customers', match: 'all' }, 'amount < lookup.limit'), 'match all gives conditions no lookup');
  has(errs({ step: 'y', match: 'all' }), 'depends on this step'); // downstream: a cycle
  has(errs({ step: 'nope', match: 'all' }), 'is not a step of this flow');
  has(errs({ match: 'all' }), 'needs `step`');
  has(errs({ step: 'customers', match: 'all', by: 'x' }), 'unknown key(s) by');
  has(errs(['customers']), 'must be a step id');
  has(errs({ step: 'parts', match: 'all' }), 'is a split step');
  has(errs({ step: 'customers', match: 'field', on: 'id', key_field: '' }), 'key_field must be a field name');
  has(errs(undefined, 'lookup.discount > 0'), 'choose the lookup step');
});

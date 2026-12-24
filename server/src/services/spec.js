/**
 * Flow spec: validation, normalisation, conditions and graph helpers.
 *
 *   params:    {threshold: 0.7}                     run parameters with defaults; use as ${params.threshold}
 *   execution: {cluster: default, pool: shared}     v1: fixed values (no dynamic Ray pools yet)
 *              storage: warm-3fs                     optional: the backend runs of this flow write step outputs to
 *   steps:
 *     list:     {operator: list_files, params: {backend: cold, prefix: scans/, include: ["**\/*.pdf"]}}
 *     ocr:      {operator: pdf_text, inputs: [list], strategy: ray_actors, replicas: 2, batch_size: 2}
 *     chunk:    {code: {source: "...", class: MdChunker}, inputs: [ocr]}      inline step logic
 *     correct:  {operator: fix_ocr, inputs: [score], when: "score < params.threshold", context: {from: chunk, window: 1}}
 *     assemble: {operator: merge_text, inputs: [correct], group_of: chunk}
 *     totals:   {operator: aggregate_records, inputs: [read], group_by: category}  one output per category, after `read` is complete
 *   exports:   [{step: ocr, dataset: ocr-md}]          exported datasets (`asset:` is the older key: both are read;
 *                                                     stored specs keep `asset`, so hashes and older files stay valid)
 *
 * Names (step ids, exported datasets) may be in any language; only characters that would break storage paths or
 * database fields are refused.
 */
import { canonicalJson, sha256 } from '../utils/util.js';

const STRATEGIES = new Set(['local', 'ray_tasks', 'ray_actors']);
const JOINS = new Set(['zip', 'union']);
const SHAPES = new Set(['source', 'map', 'split', 'merge', 'aggregate', 'sink']);
const STEP_ID_FORBID = ['/', '.', '$'];

/** Step ids become output folder names and database field names: no "/", "." or "$", no outer spaces. */
export function stepIdProblem(id) {
  const s = String(id ?? '');
  if (!s.trim()) return 'step id is required';
  if (s !== s.trim()) return 'step id cannot start or end with spaces';
  if (s.length > 100) return 'step id is too long (at most 100 characters)';
  const bad = STEP_ID_FORBID.filter((c) => s.includes(c));
  return bad.length ? `step id cannot contain ${bad.map((c) => `"${c}"`).join(' or ')}` : null;
}

export const specHash = (spec) => sha256(canonicalJson(spec));

// ---------------------------------------------------------------- params substitution
const PARAM_RE = /\$\{params\.([A-Za-z_][A-Za-z0-9_]*)\}/g;
const PARAM_FULL = /^\$\{params\.([A-Za-z_][A-Za-z0-9_]*)\}$/;

/** Replace ${params.x}; a whole-string reference keeps the parameter's type. */
export function substitute(value, params) {
  if (typeof value === 'string') {
    const m = PARAM_FULL.exec(value);
    if (m) return params[m[1]];
    return value.replace(PARAM_RE, (_, k) => String(params[k] ?? ''));
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, params));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, params)]));
  return value;
}

/** The run parameters a value refers to as ${params.x} (anywhere inside it). */
export function paramRefs(value, out = new Set()) {
  if (typeof value === 'string') for (const m of value.matchAll(PARAM_RE)) out.add(m[1]);
  else if (Array.isArray(value)) value.forEach((v) => paramRefs(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => paramRefs(v, out));
  return out;
}

/** What is wrong with a step's execution resources (they go to Ray as they are): num_cpus and num_gpus are numbers
 *  of 0 or more, memory a positive whole number of bytes, gpu_memory_gb (free GPU memory checked on the worker
 *  before setup; not a Ray resource) a number of 0 or more. Unset (empty) values are fine. */
export function resourceErrors(res) {
  if (res === undefined || res === null) return [];
  if (typeof res !== 'object' || Array.isArray(res)) return ['resources must be a mapping (num_cpus, num_gpus, memory, gpu_memory_gb)'];
  const out = [];
  const set = (k) => res[k] !== undefined && res[k] !== null && res[k] !== '';
  for (const k of ['num_cpus', 'num_gpus', 'gpu_memory_gb']) {
    if (set(k) && (typeof res[k] !== 'number' || !Number.isFinite(res[k]) || res[k] < 0)) out.push(`resources.${k} must be a number of 0 or more`);
  }
  if (set('memory') && (!Number.isInteger(res.memory) || res.memory <= 0)) out.push('resources.memory must be a positive whole number of bytes');
  return out;
}

// ---------------------------------------------------------------- conditions (no eval)
const OPS = {
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '==': (a, b) => a === b,
  '!=': (a, b) => a !== b,
};
const CLAUSE_RE = /^\s*([A-Za-z_][\w.]*)\s*(<=|>=|==|!=|<|>)\s*(.+?)\s*$/;

function parseValue(raw) {
  const r = raw.trim();
  if (r.startsWith('params.')) return { $param: r.slice(7) };
  if (r.startsWith('lookup.')) return { $lookup: r.slice(7) }; // the lookup step's result for this item
  if ((r.startsWith('"') && r.endsWith('"')) || (r.startsWith("'") && r.endsWith("'"))) return r.slice(1, -1);
  const low = r.toLowerCase();
  if (low === 'true' || low === 'false') return low === 'true';
  if (low === 'null' || low === 'none') return null;
  if (/^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(r)) return Number(r);
  throw new Error(`cannot parse condition value "${r}"`);
}

/** "score < 0.7 and pages >= 2" -> [[field, op, value]]. Throws on bad syntax. */
export function parseCondition(text) {
  if (text === undefined || text === null || String(text).trim() === '') return null;
  return String(text)
    .trim()
    .split(/\s+and\s+/i)
    .map((part) => {
      const m = CLAUSE_RE.exec(part);
      if (!m) throw new Error(`cannot parse condition clause "${part}" (expected: field < value)`);
      return [m[1], m[2], parseValue(m[3])];
    });
}

function lookup(path, fields, meta) {
  for (const src of [fields, meta]) {
    let cur = src;
    let ok = true;
    for (const part of path.split('.')) {
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else {
        ok = false;
        break;
      }
    }
    if (ok) return cur;
  }
  return undefined;
}

export function evalCondition(clauses, fields = {}, meta = {}, params = {}) {
  if (!clauses) return true;
  for (const [field, op, raw] of clauses) {
    const value = raw && typeof raw === 'object' && '$param' in raw ? params[raw.$param]
      : raw && typeof raw === 'object' && '$lookup' in raw ? lookup(raw.$lookup, (fields || {}).lookup || {}, {}) : raw;
    if (value === undefined) return false; // the lookup has no such value for this item
    const actual = lookup(field, fields || {}, meta || {});
    if (actual === undefined || actual === null) return false;
    if (typeof actual !== typeof value && !(typeof actual === 'number' && typeof value === 'number')) return false;
    if (!OPS[op](actual, value)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- graph helpers
export const inputsOf = (step) => {
  const ins = step?.inputs;
  if (!ins) return [];
  if (typeof ins === 'string') return [ins];
  if (Array.isArray(ins)) return ins;
  return Object.values(ins);
};

export const downstream = (steps, id) => Object.keys(steps).filter((sid) => inputsOf(steps[sid]).includes(id));

export const LOOKUP_MATCHES = ['group', 'field', 'all'];
const LOOKUP_KEYS = new Set(['step', 'match', 'on', 'key_field']);
/**
 * A step's lookup as {step, match, on, key_field} (null: none). `lookup: threshold` is the short form of
 * `{step: threshold, match: group}`: flows saved before the match modes keep working (and keep their cache keys).
 */
export function lookupOf(step) {
  const lk = step?.lookup;
  if (lk === undefined || lk === null || lk === '') return null;
  if (typeof lk === 'string') return { step: lk, match: 'group', on: null, key_field: null };
  if (typeof lk !== 'object' || Array.isArray(lk)) return { step: null, match: null, on: null, key_field: null, bad: true };
  return { step: lk.step ?? null, match: lk.match ?? 'group', on: lk.on ?? null, key_field: lk.key_field ?? null };
}

export function topoOrder(steps) {
  const order = [];
  const state = {};
  const visit = (sid, path) => {
    if (state[sid] === 'done') return;
    if (state[sid] === 'visiting') throw new Error(`cycle detected: ${[...path, sid].join(' -> ')}`);
    state[sid] = 'visiting';
    for (const u of inputsOf(steps[sid])) if (steps[u]) visit(u, [...path, sid]);
    state[sid] = 'done';
    order.push(sid);
  };
  Object.keys(steps).forEach((sid) => visit(sid, []));
  return order;
}

export function ancestors(steps, id) {
  const seen = new Set();
  const stack = [...inputsOf(steps[id])];
  while (stack.length) {
    const s = stack.pop();
    if (seen.has(s) || !steps[s]) continue;
    seen.add(s);
    stack.push(...inputsOf(steps[s]));
  }
  return seen;
}

export function descendants(steps, id) {
  const seen = new Set();
  const stack = downstream(steps, id);
  while (stack.length) {
    const s = stack.pop();
    if (seen.has(s)) continue;
    seen.add(s);
    stack.push(...downstream(steps, s));
  }
  return seen;
}

// ---------------------------------------------------------------- normalise & validate

/** The name an export gives its dataset: `dataset:` (written by the editor since exported datasets replaced data
 *  assets) or the older `asset:`. */
export const exportName = (e) => String(e?.dataset ?? e?.asset ?? '');

/** Exports as stored: {step, asset} (the older key, kept so spec hashes, queries and older transfer files stay
 *  valid); `dataset:` is accepted as its new name. Changes the spec in place and returns it. */
export function canonicalExports(spec) {
  if (spec && Array.isArray(spec.exports)) {
    spec.exports = spec.exports.map((e) => {
      if (!e || typeof e !== 'object' || !('dataset' in e)) return e;
      const { dataset, ...rest } = e;
      return { ...rest, asset: dataset ?? rest.asset };
    });
  }
  return spec;
}

export function normalize(spec) {
  const s = structuredClone(spec || {});
  s.params ??= {};
  s.execution ??= {};
  s.execution.cluster ??= 'default';
  s.execution.pool ??= 'shared';
  s.steps ??= {};
  s.exports ??= [];
  canonicalExports(s);
  for (const [sid, step] of Object.entries(s.steps)) {
    if (!step || typeof step !== 'object') {
      s.steps[sid] = {};
      continue;
    }
    if (typeof step.inputs === 'string') step.inputs = [step.inputs];
    step.inputs ??= [];
    step.params ??= {};
  }
  return s;
}

/**
 * @param resolved  Map ref -> operator meta ({shape, params}) or {error}
 * @param inlineMeta Map step id -> inline class meta or {error}
 */
export function validate(spec, { resolved = new Map(), inlineMeta = new Map(), datasources = null, backends = null, rules = null } = {}) {
  const errors = [];
  const warnings = [];
  const err = (step, message) => errors.push({ step, message });
  const steps = spec?.steps || {};
  if (!Object.keys(steps).length) {
    err(null, 'the flow has no steps');
    return { errors, warnings };
  }
  if (spec.params && (typeof spec.params !== 'object' || Array.isArray(spec.params))) err(null, 'params must be a mapping');

  const shapes = {};
  for (const [sid, s] of Object.entries(steps)) {
    const idProblem = stepIdProblem(sid);
    if (idProblem) err(sid, idProblem);
    if (!s || typeof s !== 'object') {
      err(sid, 'step must be a mapping');
      continue;
    }
    const hasOp = Boolean(s.operator);
    const hasCode = Boolean(s.code);
    if (hasOp === hasCode) err(sid, 'set exactly one of `operator` (registered) or `code` (inline step logic)');
    let shape = s.shape;
    let meta = {};
    if (hasOp) {
      const r = resolved.get(s.operator);
      if (r?.error) err(sid, r.error);
      else if (r) {
        meta = r;
        shape ||= r.shape;
      }
    }
    if (hasCode) {
      if (typeof s.code !== 'object' || !String(s.code.source || '').trim()) err(sid, 'inline code needs `code.source`');
      const m = inlineMeta.get(sid);
      if (m?.error) err(sid, `inline code: ${m.error}`);
      else if (m) {
        meta = m;
        shape ||= m.shape;
      }
    }
    shape ||= 'map';
    if (!SHAPES.has(shape)) err(sid, `unknown shape "${shape}"`);
    shapes[sid] = shape;

    const ins = inputsOf(s);
    for (const u of ins) if (!steps[u]) err(sid, `input "${u}" is not a step of this flow`);
    if (shape === 'source' && ins.length) err(sid, 'a source step takes no inputs');
    if (shape !== 'source' && !ins.length) err(sid, 'this step needs at least one input');
    if (ins.length > 1 && !JOINS.has(s.join || 'zip')) err(sid, `join must be one of ${[...JOINS].join(', ')}`);
    const lk = lookupOf(s);
    if (lk) { // the step also gets another step's finished result: a step not downstream of this one
      const upstream = (id, seen = new Set()) => (seen.has(id) ? false : (seen.add(id), inputsOf(steps[id]).some((u) => u === sid || upstream(u, seen))));
      const extra = !lk.bad && typeof s.lookup === 'object' ? Object.keys(s.lookup).filter((k) => !LOOKUP_KEYS.has(k)) : [];
      if (lk.bad) err(sid, 'lookup must be a step id, or {step, match, on}');
      else if (extra.length) err(sid, `lookup: unknown key(s) ${extra.join(', ')} (use step, match, on, key_field)`);
      if (!lk.bad && (typeof lk.step !== 'string' || !lk.step)) err(sid, 'lookup needs `step`: the step whose result this step reads');
      else if (!lk.bad && !steps[lk.step]) err(sid, `lookup "${lk.step}" is not a step of this flow`);
      else if (!lk.bad && (lk.step === sid || upstream(lk.step))) err(sid, `lookup "${lk.step}" depends on this step`);
      if (!lk.bad && !LOOKUP_MATCHES.includes(lk.match)) err(sid, `lookup match must be one of ${LOOKUP_MATCHES.join(', ')}`);
      if (lk.match === 'field' && (typeof lk.on !== 'string' || !lk.on.trim())) err(sid, 'lookup match field needs `on`: the field of this step\'s items that holds the key to look up');
      if (lk.match !== 'field' && (lk.on || lk.key_field)) err(sid, '`on` and `key_field` are only for lookup match field');
      if (lk.key_field !== null && (typeof lk.key_field !== 'string' || !lk.key_field.trim())) err(sid, 'lookup key_field must be a field name (empty: the item\'s key)');
      if (ins.length !== 1) err(sid, 'a step with a lookup takes exactly one input');
      if (shape === 'source' || shape === 'aggregate') err(sid, 'a lookup is for steps that handle items one by one (not sources or aggregates)');
    }
    if (s.strategy && !STRATEGIES.has(s.strategy)) err(sid, `strategy must be one of ${[...STRATEGIES].join(', ')}`);
    for (const p of checkProblems(s.checks, [], rules)) (p.level === 'error' ? errors : warnings).push({ step: sid, message: p.message });
    // a step checks its own data; the whole dataset is checked by the dataset's own checks (its Quality tab)
    if (Array.isArray(s.checks) && s.checks.some((c) => c?.scope === 'dataset')) err(sid, 'checks: scope dataset is for a dataset\'s own checks (its Quality tab); a step checks the rows it produces');
    for (const k of ['replicas', 'batch_size', 'max_in_flight', 'max_attempts']) {
      if (k in s && (!Number.isInteger(s[k]) || s[k] < 1)) err(sid, `${k} must be a positive integer`);
    }
    try {
      for (const [field, , value] of parseCondition(s.when) || []) {
        // conditions that can never be true: every item would be skipped without a word
        if (/^lookup(\.|$)/.test(field) && !lk) err(sid, `condition uses ${field}: choose the lookup step on the Inputs tab`);
        // match all hands the whole lookup side to the step's code (ctx.lookup): there is no one value per item
        const usesLookup = /^lookup(\.|$)/.test(field) || (value && typeof value === 'object' && '$lookup' in value);
        if (usesLookup && lk?.match === 'all') err(sid, 'lookup match all gives conditions no lookup.<field> (the step\'s code reads every item as ctx.lookup): use match group or field');
        if (field === 'text') warnings.push({ step: sid, message: 'condition uses `text`: an item\'s text is not a field (conditions see the small values the previous step returns), so it is missing and the item skipped' });
        if (value && typeof value === 'object' && '$lookup' in value && !lk) {
          err(sid, `condition uses lookup.${value.$lookup}: choose the lookup step on the Inputs tab`);
        } else if (value && typeof value === 'object' && '$param' in value && !(value.$param in (spec.params || {}))) {
          err(sid, `condition uses params.${value.$param}, which is not a flow parameter`);
        }
      }
    } catch (e) {
      err(sid, e.message);
    }
    if (hasOp && meta.params && s.params && typeof s.params === 'object') {
      const unknown = Object.keys(s.params).filter((k) => !(k in meta.params));
      if (unknown.length) err(sid, `unknown parameter(s) ${unknown.join(', ')}`);
    }
    // ${params.x} in a step parameter must name a flow parameter, like conditions (else it silently becomes empty)
    for (const name of paramRefs(s.params)) {
      if (!(name in (spec.params || {}))) err(sid, `\${params.${name}} is not a flow parameter`);
    }
    for (const e of resourceErrors(s.resources)) err(sid, e);
    if (s.datasource && datasources && !datasources.has(s.datasource)) err(sid, `data source "${s.datasource}" is not registered`);
    const pds = s.params?.datasource;
    if (pds && datasources && typeof pds === 'string' && !pds.startsWith('${') && !datasources.has(pds)) err(sid, `data source "${pds}" is not registered`);
    for (const u of Array.isArray(s.uses) ? s.uses : []) if (datasources && !datasources.has(u)) err(sid, `data source "${u}" (in uses) is not registered`);
    const be = s.params?.backend;
    if (be && backends && typeof be === 'string' && !be.startsWith('${') && !backends.has(be)) err(sid, `storage backend "${be}" is not registered`);
    if (s.output != null) {
      // output folder: the step writes to <backend>:<path>/<run id>/ (kept by the run cleanup) instead of the run's work area
      const out = s.output;
      if (!out || typeof out !== 'object' || Array.isArray(out)) err(sid, '`output` must be a mapping {backend, path}');
      else {
        const ob = out.backend;
        const op = String(out.path ?? '').replace(/^\/+|\/+$/g, '');
        if (typeof ob !== 'string' || !ob) err(sid, 'output: choose a storage backend');
        else if (backends && !ob.startsWith('${') && !backends.has(ob)) err(sid, `output: storage backend "${ob}" is not registered`);
        if (!op) err(sid, 'output: choose a folder (not the top of the storage)');
        else if (op.split('/').some((p) => p === '..' || p === '.')) err(sid, 'output: the folder may not contain . or ..');
        else if (op === 'runs' || op.startsWith('runs/')) err(sid, 'output: runs/ is the runs\' work area (cleaned up): choose another folder');
        if (shape === 'source') err(sid, 'output: a source step only lists items, it writes no files');
        if (shape === 'sink') err(sid, 'output: a sink writes where its own parameters say (for publish_files: backend and path); set the output folder on the step that makes the files');
        for (const name of paramRefs(out)) {
          if (!(name in (spec.params || {}))) err(sid, `output: \${params.${name}} is not a flow parameter`);
        }
      }
    }
  }

  try {
    topoOrder(steps);
  } catch (e) {
    err(null, e.message);
    return { errors, warnings };
  }

  for (const [sid, s] of Object.entries(steps)) {
    const lk = lookupOf(s);
    if (!lk?.step || !steps[lk.step]) continue;
    if (lk.match === 'group' && shapes[lk.step] !== 'aggregate') err(sid, `lookup "${lk.step}" must be an aggregate step (one result per group); for another step use match field or all`);
    // a split step's own items are the parents (its children become items of the next steps): nothing to match
    if (lk.match !== 'group' && shapes[lk.step] === 'split') err(sid, `lookup "${lk.step}" is a split step: its children are not its items; look up a step after it`);
  }
  for (const [sid, s] of Object.entries(steps)) {
    if (!s || typeof s !== 'object') continue;
    if (shapes[sid] === 'merge') {
      const g = s.group_of;
      if (!g) err(sid, 'a merge step needs `group_of`: the split step whose children it collects');
      else if (!steps[g] || shapes[g] !== 'split') err(sid, `group_of "${g}" must name a split step`);
      else if (!ancestors(steps, sid).has(g)) err(sid, `group_of "${g}" must be upstream of this step`);
    }
    if (shapes[sid] === 'aggregate') {
      if (inputsOf(s).length !== 1) err(sid, 'an aggregate step takes exactly one input');
      if (s.group_by !== undefined && s.group_by !== null && (typeof s.group_by !== 'string' || !s.group_by.trim())) err(sid, '`group_by` must be a field name');
      if (s.part_size !== undefined && s.part_size !== null && (!Number.isInteger(s.part_size) || s.part_size < 0 || s.part_size > 1000000)) {
        err(sid, '`part_size` must be a whole number from 0 (no slices) to 1000000');
      }
    } else {
      if (s.group_by) err(sid, '`group_by` is only for aggregate steps');
      if (s.part_size !== undefined && s.part_size !== null) err(sid, '`part_size` is only for aggregate steps');
    }
    if (s.context) {
      const c = s.context;
      if (typeof c !== 'object' || !steps[c.from]) err(sid, 'context.from must name a step');
      else if (!ancestors(steps, sid).has(c.from)) err(sid, 'context.from must be upstream of this step');
      const w = c?.window ?? 1;
      if (!Number.isInteger(w) || w < 1 || w > 5) err(sid, 'context.window must be 1..5');
    }
  }
  // run parameter declarations: a type (and description) per parameter of `params`
  for (const [name, info] of Object.entries(spec.param_info || {})) {
    if (!(name in (spec.params || {}))) err(null, `param_info: "${name}" is not a parameter of the flow`);
    else if (info?.type && !['text', 'number', 'boolean', 'folder', 'json'].includes(info.type)) err(null, `param_info: "${name}" has an unknown type "${info.type}"`);
    else {
      // every run (schedules too) starts from the default: one of the wrong type would fail them all at start
      const want = { text: 'string', folder: 'string', number: 'number', boolean: 'boolean' }[info?.type];
      const v = spec.params[name];
      if (want && v !== null && v !== undefined && (typeof v !== want || (want === 'number' && !Number.isFinite(v)))) {
        err(null, `params: the default of "${name}" must be ${info.type === 'boolean' ? 'true or false' : `a ${info.type}`}`);
      }
    }
  }
  // ${params.x} only reads names of letters, digits and _: another name could never be used in a step
  for (const name of Object.keys(spec.params && typeof spec.params === 'object' ? spec.params : {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) err(null, `params: "${name}" is not a valid parameter name (letters, digits and _, not starting with a digit)`);
  }
  const exported = new Set();
  (spec.exports || []).forEach((e, i) => {
    if (!e || !steps[e.step] || !exportName(e).trim()) return err(null, `exports[${i}] needs \`step\` (a step of this flow) and \`dataset\` (a name)`);
    // the name is a page address (/datasets/asset:<name>) and a catalog id: no "/", no outer spaces
    const a = exportName(e);
    if (a !== a.trim() || /[/\\?#]/.test(a) || a.length > 200) err(e.step, `dataset name "${a}": no "/", "\\", "?" or "#", no spaces at the ends, at most 200 characters`);
    // each run publishes one version per export: twice the same dataset would publish two versions of it per run
    else if (exported.has(a)) err(e.step, `dataset "${a}" is exported twice: each dataset by one step only`);
    exported.add(a);
  });
  const ex = spec.execution || {};
  if ((ex.cluster ?? 'default') !== 'default' || (ex.pool ?? 'shared') !== 'shared') {
    err(null, 'v1 runs every flow on the default cluster and shared pool (dynamic pools are not available yet)');
  }
  // tolerated failures: the share of items that may fail without failing the run (0: none, the default)
  if (ex.max_failed_ratio !== undefined && ex.max_failed_ratio !== null && ex.max_failed_ratio !== '') {
    const r = Number(ex.max_failed_ratio);
    if (!Number.isFinite(r) || r < 0 || r > 0.5) err(null, '`execution.max_failed_ratio` must be a number from 0 to 0.5 (0 % to 50 %)');
  }
  // work storage: where runs of this flow write their step outputs (empty: the platform's default)
  if (ex.storage !== undefined && ex.storage !== null && ex.storage !== '') {
    if (typeof ex.storage !== 'string') err(null, '`execution.storage` must be a storage backend name');
    else if (backends && !backends.has(ex.storage)) err(null, `execution.storage: storage backend "${ex.storage}" is not registered`);
  }
  return { errors, warnings, shapes };
}

// ---------------------------------------------------------------- quality checks (data catalog)

/** Built-in quality checks: name → the args each needs. */
export const CHECKS = {
  min_rows: ['min'],
  not_null: ['field'],
  unique: ['field'],
  in_set: ['field', 'values'],
  range: ['field'], // min and/or max
  max_empty: ['field', 'ratio'],
  max_drop_ratio: ['ratio'],
  text_length: ['field'], // min and/or max
  chat_format: ['field'],
  max_pii: ['ratio'], // field optional: all text fields
};

/** The args each check reads (anything else would be silently ignored, e.g. a `max` on min_rows). A `ratio` on a
 *  strict check makes it tolerant (YAML only, see the docs). */
const CHECK_ALLOWED = {
  min_rows: ['min'],
  max_drop_ratio: ['ratio'],
  not_null: ['field', 'ratio'],
  unique: ['field', 'ratio'],
  in_set: ['field', 'values', 'ratio'],
  range: ['field', 'min', 'max', 'ratio'],
  max_empty: ['field', 'ratio'],
  text_length: ['field', 'min', 'max', 'ratio'],
  chat_format: ['field', 'ratio'],
  max_pii: ['field', 'ratio'],
  expr_row: ['expression', 'ratio'], // an expression rule (Check rules page), resolved from {rule, version}
  expr_agg: ['expression'],
};

/** The limits a warning level may set (`warn: {...}`): a measured value, a row count or a share of rows. */
export const WARN_ALLOWED = {
  min_rows: ['min'],
  max_drop_ratio: ['ratio'],
  max_empty: ['ratio'],
  max_pii: ['ratio'],
  range: ['min', 'max', 'ratio'],
  text_length: ['min', 'max', 'ratio'],
  not_null: ['ratio'],
  unique: ['ratio'],
  in_set: ['ratio'],
  chat_format: ['ratio'],
  expr_row: ['ratio'],
};

export const SCOPES = ['run', 'dataset'];
/** A check rule's name: letters, digits, _ and -, not one of the built-in rules. */
export const RULE_NAME = /^[A-Za-z][\w-]{1,63}$/;
const RULE_KEYS = ['rule', 'version', 'args', 'warn', 'severity', 'scope'];

const given = (v) => v !== undefined && v !== null && v !== '';
const isRuleCheck = (c) => c && typeof c === 'object' && !Array.isArray(c) && c.rule !== undefined && c.check === undefined;

/**
 * A check as it is evaluated: a built-in rule as written; {rule, version} (Check rules page) as the rule's saved
 * definition — a preset is its built-in rule with saved args, an expression rule becomes expr_row / expr_agg.
 * `rules`: Map "name@version" → {name, version, kind: preset|row|dataset, base, expression}. Null when the rule (or
 * that version) is unknown.
 */
export function resolveCheck(c, rules) {
  if (!isRuleCheck(c)) return c;
  const def = rules?.get?.(`${c.rule}@${c.version}`);
  if (!def) return null;
  const common = { severity: c.severity || 'error', rule: c.rule, version: c.version };
  if (def.kind === 'preset') {
    const b = def.base || {};
    return { check: b.check, args: { ...(b.args || {}) }, ...(b.warn && Object.keys(b.warn).length && { warn: { ...b.warn } }), ...common,
      scope: c.scope || b.scope || 'run' };
  }
  const args = { expression: def.expression };
  if (def.kind === 'row' && given(c.args?.ratio)) args.ratio = c.args.ratio;
  return { check: def.kind === 'row' ? 'expr_row' : 'expr_agg', args, ...(def.kind === 'row' && c.warn && { warn: c.warn }), ...common, scope: c.scope || 'run' };
}

/** A check as stored: only the keys a check has (built-in or a rule's), nothing else from the request. */
export function cleanCheck(c) {
  if (isRuleCheck(c)) {
    const out = { rule: String(c.rule), version: Number(c.version), severity: c.severity || 'error' };
    if (c.args && Object.keys(c.args).length) out.args = c.args;
    if (c.warn && Object.keys(c.warn).length) out.warn = c.warn;
    if (c.scope && c.scope !== 'run') out.scope = c.scope;
    return out;
  }
  const out = { check: c.check, args: c.args || {}, severity: c.severity || 'error' };
  if (c.warn && Object.keys(c.warn).length) out.warn = c.warn;
  if (c.scope && c.scope !== 'run') out.scope = c.scope;
  return out;
}

/** The rule references in lists of checks: [{rule, version}] (to load their definitions). */
export function ruleRefs(...lists) {
  const out = new Map();
  for (const list of lists) for (const c of Array.isArray(list) ? list : []) if (isRuleCheck(c)) out.set(`${c.rule}@${c.version}`, { rule: String(c.rule), version: Number(c.version) });
  return [...out.values()];
}

/** What is wrong with one check on its own (messages), `at` = "check 3". */
function oneCheckErrors(c, at, rules) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return [`${at} must be {check, args, severity}`];
  if (c.scope !== undefined && !SCOPES.includes(c.scope)) return [`${at}: scope must be run or dataset`];
  if (isRuleCheck(c)) {
    const unknown = Object.keys(c).filter((k) => !RULE_KEYS.includes(k));
    if (unknown.length) return [`${at} (${c.rule}): unknown key(s) ${unknown.join(', ')}`];
    if (typeof c.rule !== 'string' || !c.rule.trim()) return [`${at}: rule must be the name of a check rule`];
    if (!Number.isInteger(Number(c.version)) || Number(c.version) < 1) return [`${at} (${c.rule}): version must be a version of the rule (1, 2, ...)`];
    if (!rules) return []; // only the form: the rule is looked up where the checks are saved and run
    if (!rules.has(`${c.rule}@${c.version}`)) {
      return [rules.known?.has(c.rule) ? `${at}: check rule "${c.rule}" has no version ${c.version}` : `${at}: unknown check rule "${c.rule}"`];
    }
    const def = rules.get(`${c.rule}@${c.version}`);
    if (def.kind === 'preset' && (c.args !== undefined || c.warn !== undefined)) return [`${at} (${c.rule}): a preset brings its own limits (edit the rule to change them)`];
    if (def.kind === 'dataset' && (c.args !== undefined || c.warn !== undefined)) return [`${at} (${c.rule}): a dataset expression has no limits: it is true or false`];
    return builtinErrors(resolveCheck(c, rules), at);
  }
  return builtinErrors(c, at);
}

function builtinErrors(c, at) {
  if (!CHECKS[c.check] && !(c.rule && CHECK_ALLOWED[c.check])) return [`${at}: unknown check "${c.check}" (one of ${Object.keys(CHECKS).join(', ')})`];
  const a = c.args || {};
  if (typeof a !== 'object' || Array.isArray(a)) return [`${at} (${c.check}): args must be an object`];
  const out = [];
  const unknown = Object.keys(a).filter((k) => !CHECK_ALLOWED[c.check].includes(k));
  if (unknown.length) out.push(`${at} (${c.check}): unknown argument(s) ${unknown.join(', ')} (it takes ${CHECK_ALLOWED[c.check].join(', ')})`);
  for (const k of CHECKS[c.check] || []) if (a[k] === undefined || a[k] === null || a[k] === '') out.push(`${at} (${c.check}): needs ${k}`);
  if (a.field !== undefined && a.field !== null && a.field !== '' && (typeof a.field !== 'string' || !a.field.trim())) out.push(`${at} (${c.check}): field must be a field name`);
  if ((c.check === 'range' || c.check === 'text_length') && a.min === undefined && a.max === undefined) out.push(`${at} (${c.check}): needs min or max`);
  if (c.check === 'in_set' && a.values !== undefined && a.values !== null && a.values !== '') {
    if (!Array.isArray(a.values)) out.push(`${at} (in_set): values must be a list`);
    // an empty list allows nothing: every non-empty value would fail
    else if (!a.values.some((v) => String(v ?? '').trim())) out.push(`${at} (in_set): needs at least one allowed value`);
  }
  out.push(...limitErrors(c.check, a, at));
  if (c.severity !== undefined && !['warn', 'error'].includes(c.severity)) out.push(`${at}: severity must be warn or error`);
  if (c.warn !== undefined && c.warn !== null) out.push(...warnErrors(c, at));
  return out;
}

/** Numbers that can be limits: a share from 0 to 1, a count or a length whole and not negative, min ≤ max. */
function limitErrors(check, a, at) {
  const out = [];
  for (const k of ['min', 'max', 'ratio']) if (a[k] !== undefined && a[k] !== '' && !Number.isFinite(Number(a[k]))) out.push(`${at} (${check}): ${k} must be a number`);
  if (a.ratio !== undefined && (Number(a.ratio) < 0 || Number(a.ratio) > 1)) out.push(`${at} (${check}): ratio must be from 0 to 1`);
  // limits that can never be met (or never fail): a count or a length is a whole number, not negative; a range needs min ≤ max
  const has = (k) => a[k] !== undefined && a[k] !== '' && Number.isFinite(Number(a[k]));
  if (check === 'min_rows' || check === 'text_length') {
    for (const k of ['min', 'max']) {
      if (has(k) && Number(a[k]) < 0) out.push(`${at} (${check}): ${k} must not be negative`);
      else if (has(k) && !Number.isInteger(Number(a[k]))) out.push(`${at} (${check}): ${k} must be a whole number`);
    }
  }
  if (has('min') && has('max') && CHECK_ALLOWED[check].includes('max') && Number(a.min) > Number(a.max)) out.push(`${at} (${check}): min must not be greater than max`);
  return out;
}

/** A warning level: limits the rule can measure, and reached before the error limit (else it never shows alone). */
function warnErrors(c, at) {
  const w = c.warn;
  const keys = WARN_ALLOWED[c.check];
  if (!keys) return [`${at} (${c.check}): this rule has no measured value: use one severity`];
  if (typeof w !== 'object' || Array.isArray(w) || !Object.keys(w).length) return [`${at} (${c.check}): warn must give the warning limit (${keys.join(' or ')})`];
  const unknown = Object.keys(w).filter((k) => !keys.includes(k));
  if (unknown.length) return [`${at} (${c.check}): unknown warning limit(s) ${unknown.join(', ')} (it takes ${keys.join(', ')})`];
  if (c.severity === 'warn') return [`${at} (${c.check}): a check with a warning limit has severity error (the warning limit gives the warnings)`];
  const merged = { ...(c.args || {}), ...w };
  const bad = limitErrors(c.check, merged, `${at} warning limit`);
  if (bad.length) return bad;
  const e = factOf({ ...c, warn: undefined });
  const f = factOf({ ...c, args: merged, warn: undefined });
  // an expression rule's only limit is the share of failing rows; built-in rules compare as checks do
  const early = c.check === 'expr_row' ? Number(merged.ratio ?? 0) < Number(c.args?.ratio ?? 0) : !e || !f || (implies(f, e) && !implies(e, f));
  if (!early) {
    return [`${at} (${c.check}): the warning limit must be reached before the error limit (for example: warning below 1000 rows, error below 1)`];
  }
  return [];
}

// ---- how checks relate: a check is judged against the others it runs with (the same step, or a step and the
// datasets it writes, which are evaluated in one pass). Contradictions and repeats are refused; see checkRelations.

const SEV = { warn: 1, error: 2 };
const numOr = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/** A check reduced to what it asks of the data: {kind, family, field, ratio, lo, hi, values, scope}; null when malformed.
 *  An expression rule is only its identity (rule, version, limits): it can only repeat itself. */
function factOf(c, rules) {
  const x = resolveCheck(c, rules);
  if (!x || typeof x !== 'object' || !CHECK_ALLOWED[x.check] || builtinErrors({ ...x, warn: undefined }, 'check').length) return null;
  const a = x.args || {};
  const scope = x.scope || 'run';
  if (x.check === 'expr_row' || x.check === 'expr_agg') {
    const key = canonicalJson({ rule: x.rule, version: x.version, args: a, warn: x.warn || null });
    return { kind: x.check, family: `expr:${key}`, expr: key, field: '', ratio: 0, sev: SEV[x.severity || 'error'] || 2, scope };
  }
  return {
    kind: x.check,
    family: x.check === 'max_empty' ? 'not_null' : x.check, // "Few empty values" at 0 % is "Never empty"
    field: typeof a.field === 'string' ? a.field.trim() : '',
    ratio: numOr(a.ratio) ?? 0,
    lo: numOr(a.min),
    hi: numOr(a.max),
    values: Array.isArray(a.values) ? new Set(a.values.map((v) => String(v)).filter((v) => v.trim())) : null, // compared as written, like the runtime
    sev: SEV[x.severity || 'error'] || 2,
    scope,
  };
}

/** The levels of a check as facts: [error] or, with a warning limit, [error, warning] (the warning as a check of its own). */
function factsOf(c, rules) {
  const x = resolveCheck(c, rules);
  const base = factOf(x ? { ...x, warn: undefined } : c, rules);
  if (!base) return [];
  if (!x?.warn || typeof x.warn !== 'object' || !Object.keys(x.warn).length) return [{ f: base, level: '' }];
  const w = factOf({ ...x, args: { ...(x.args || {}), ...x.warn }, warn: undefined, severity: 'warn' }, rules);
  return w ? [{ f: base, level: 'error' }, { f: w, level: 'warn' }] : [{ f: base, level: '' }];
}

const label = (c, level = '') => {
  const name = isRuleCheck(c) ? c.rule : c.check;
  return `${name}${c.args?.field ? ` ${String(c.args.field).trim()}` : ''}${level === 'warn' ? ', warning limit' : level === 'error' ? ', error limit' : ''}`;
};
const within = (x, lo, hi) => (lo === undefined || x >= lo) && (hi === undefined || x <= hi);
/** Interval [a.lo, a.hi] inside [b.lo, b.hi] (open ends: no limit). */
const inside = (a, b) => (b.lo === undefined || (a.lo !== undefined && a.lo >= b.lo)) && (b.hi === undefined || (a.hi !== undefined && a.hi <= b.hi));

/** Whether every data that passes check A also passes check B (A is at least as strict). */
function implies(A, B) {
  if (A.expr || B.expr) return A.expr === B.expr; // expression rules: only the very same rule and limits
  if (A.field !== B.field) return false;
  if (A.family === B.family) {
    if (A.ratio > B.ratio) return false;
    switch (A.kind === 'max_empty' ? 'not_null' : A.kind) {
      case 'min_rows': return A.lo >= B.lo;
      case 'in_set': return [...A.values].every((v) => B.values.has(v));
      case 'range': case 'text_length': return inside(A, B);
      default: return true; // not_null/max_empty, unique, chat_format, max_pii, max_drop_ratio: only the ratio counts
    }
  }
  // a conversation is a non-empty list: Chat format already fails every empty value
  return A.kind === 'chat_format' && B.family === 'not_null' && A.ratio <= B.ratio;
}

/** Why two checks on the same field can never both pass (each row with a value fails one of them), or ''. Only
 *  strict checks (no tolerated share) are compared: with a ratio, some failing rows are allowed. */
function contradiction(A, B) {
  if (A.field !== B.field || !A.field || A.ratio || B.ratio) return '';
  const pair = (k1, k2) => (A.kind === k1 && B.kind === k2 ? [A, B] : B.kind === k1 && A.kind === k2 ? [B, A] : null);
  let p;
  if (A.kind === 'in_set' && B.kind === 'in_set' && ![...A.values].some((v) => B.values.has(v))) return 'no value is allowed by both';
  if (A.kind === B.kind && (A.kind === 'range' || A.kind === 'text_length')
    && ((A.lo !== undefined && B.hi !== undefined && A.lo > B.hi) || (B.lo !== undefined && A.hi !== undefined && B.lo > A.hi))) return 'the limits do not overlap';
  if ((p = pair('in_set', 'range'))) {
    const nums = [...p[0].values].map(Number);
    if (nums.every((x) => Number.isFinite(x) && !within(x, p[1].lo, p[1].hi))) return 'no allowed value is inside the range';
  }
  if ((p = pair('in_set', 'text_length')) && [...p[0].values].every((v) => !within(v.length, p[1].lo, p[1].hi))) return 'no allowed value has a length inside the limits';
  if ((p = pair('chat_format', 'text_length')) && p[1].lo >= 1) return 'a conversation is a list, which text_length counts as length 0';
  if (pair('chat_format', 'in_set')) return 'a conversation is a list, never one of the allowed values';
  if ((p = pair('unique', 'in_set')) && p[1].values.size === 1) return 'only one value is allowed, so no two rows could have one';
  if ((p = pair('unique', 'range')) && p[1].lo !== undefined && p[1].lo === p[1].hi) return 'only one value is allowed, so no two rows could have one';
  return '';
}

/** A combination that is possible but cannot be what was meant (reported as a warning), or ''. */
function oddity(A, B) {
  if (A.field !== B.field || !A.field || A.ratio || B.ratio) return null;
  const pair = (k1, k2) => (A.kind === k1 && B.kind === k2 ? [A, B] : B.kind === k1 && A.kind === k2 ? [B, A] : null);
  let p;
  if ((p = pair('in_set', 'range'))) {
    const out = [...p[0].values].filter((v) => Number.isFinite(Number(v)) && !within(Number(v), p[1].lo, p[1].hi));
    if (out.length) return { on: p[0], text: `allowed value(s) ${out.slice(0, 5).join(', ')} can never pass` };
  }
  if ((p = pair('in_set', 'text_length'))) {
    const out = [...p[0].values].filter((v) => !within(v.length, p[1].lo, p[1].hi));
    if (out.length) return { on: p[0], text: `allowed value(s) ${out.slice(0, 5).join(', ')} can never pass` };
  }
  if ((p = pair('range', 'chat_format'))) return { on: p[0], text: 'it can never fail: a conversation is a list, and range skips values that are not numbers' };
  return null;
}

/** The limit of a fact as a short phrase, for "can be one check" ("at 1", "at 1000"). */
const limitText = (f) => (f.kind === 'min_rows' ? `${f.lo}` : f.lo !== undefined || f.hi !== undefined
  ? `${f.lo ?? ''}–${f.hi ?? ''}${f.ratio ? ` (${Math.round(f.ratio * 1000) / 10} %)` : ''}` : `${Math.round(f.ratio * 1000) / 10} %`);

/**
 * How the checks of one list relate to each other, and to `others` they are evaluated with ([{where, checks}]:
 * "the dataset ds:x/y", "step clean in flow f"). Returns {errors, warnings}: [{index, message}], index = position in
 * `checks`. Within one list a repeat (same rule twice, also not_null next to max_empty 0 %), a check that adds nothing
 * (a stricter one of the same or a higher severity is there: it can never fail alone) and a contradiction are
 * errors. A looser check of a HIGHER severity is allowed, with a hint to make it one check with a warning limit
 * (warn at 1,000 rows, fail at 1). A check with a warning limit counts as two: its error level and its warning level.
 * Only checks of the same scope (this run's rows, the whole dataset) are compared. Against `others`, written by other
 * people and changed separately, repeats are warnings; contradictions stay errors (every run would fail).
 * `rules`: the check rules the checks name (see resolveCheck); a preset is judged as its built-in rule.
 */
export function checkRelations(checks, others = [], rules = null) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(checks)) return { errors, warnings };
  const own = checks.flatMap((c, i) => factsOf(c, rules).map(({ f, level }) => ({ c, f, level, ref: String(i + 1), index: i })));
  const ext = (others || []).flatMap((o) => (Array.isArray(o.checks) ? o.checks : []).flatMap((c, k) => factsOf(c, rules).map(({ f, level }) => ({ c, f, level, ref: `${k + 1} of ${o.where}`, key: `${o.where}|${k}` }))));
  const flagged = new Set(); // one relation message per check is enough
  let cross = false; // the pair at hand mixes our checks and `others`
  const add = (list, x, message) => {
    if (flagged.has(x.index)) return;
    flagged.add(x.index);
    list.push({ index: x.index, message, ...(cross && { cross: true }) });
  };
  const all = [...own, ...ext].filter((x) => x.f);
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (a.index === undefined && b.index === undefined) continue; // two of the others: not ours to judge
      if (a.index !== undefined && a.index === b.index) continue; // the two levels of one check
      if (a.key !== undefined && a.key === b.key) continue;
      if (a.f.scope !== b.f.scope) continue; // this run's rows and the whole dataset are different data
      cross = a.index === undefined || b.index === undefined;
      const mine = b.index !== undefined ? b : a; // the later own check carries the message
      const other = mine === b ? a : b;
      const why = contradiction(a.f, b.f);
      if (why) {
        add(errors, mine, `check ${mine.ref} (${label(mine.c, mine.level)}) contradicts check ${other.ref} (${label(other.c, other.level)}): ${why}`);
        continue;
      }
      const ab = implies(a.f, b.f);
      const ba = implies(b.f, a.f);
      if (ab && ba) {
        const text = a.f.sev === b.f.sev ? `check ${mine.ref} (${label(mine.c, mine.level)}) repeats check ${other.ref}`
          : `check ${mine.ref} (${label(mine.c, mine.level)}) repeats check ${other.ref} with another severity: keep one`;
        add(cross ? warnings : errors, mine, text);
      } else if ((ab && a.f.sev >= b.f.sev) || (ba && b.f.sev >= a.f.sev)) {
        // the looser one never fails unless the stricter one fails too, which already says as much (or more)
        const [strict, loose] = ab ? [a, b] : [b, a];
        if (!cross) add(errors, loose, `check ${loose.ref} (${label(loose.c, loose.level)}) adds nothing: check ${strict.ref} (${label(strict.c, strict.level)}) is stricter and at least as severe`);
        else add(warnings, mine, `check ${mine.ref} (${label(mine.c, mine.level)}) overlaps check ${other.ref} (${label(other.c, other.level)}): one of them never fails alone`);
      } else if (!cross && (ab || ba) && !a.level && !b.level && a.f.kind === b.f.kind && WARN_ALLOWED[a.f.kind] && !a.f.expr
        && (a.f.kind !== 'in_set' || (a.f.values.size === b.f.values.size && [...a.f.values].every((v) => b.f.values.has(v))))) {
        // a stricter warning next to a looser error on the same thing: one check with a warning limit says it
        const [strict, loose] = ab ? [a, b] : [b, a];
        add(warnings, mine, `check ${mine.ref} (${label(mine.c)}) and check ${other.ref} can be one check: error at ${limitText(loose.f)}, warning at ${limitText(strict.f)} (a warning limit)`);
      } else {
        const odd = oddity(a.f, b.f);
        if (odd) {
          const x = odd.on === a.f ? a : b;
          const y = x === a ? b : a;
          if (x.index !== undefined) add(warnings, x, `check ${x.ref} (${label(x.c, x.level)}) next to check ${y.ref} (${label(y.c, y.level)}): ${odd.text}`);
        }
      }
    }
  }
  // at least N rows, each with a different non-empty value, from fewer allowed values: cannot pass
  const strict = (x, kind) => all.filter((y) => y.f.kind === kind && !y.f.ratio && y.f.field === x.f.field && y.f.scope === x.f.scope);
  for (const u of all.filter((x) => x.f.kind === 'unique' && !x.f.ratio && x.f.field)) {
    if (!all.some((y) => y.f.family === 'not_null' && !y.f.ratio && y.f.field === u.f.field && y.f.scope === u.f.scope)) continue;
    // a warning limit of At least N rows only warns: the rows it asks for are not required
    const rows = Math.max(0, ...all.filter((x) => x.f.kind === 'min_rows' && x.f.scope === u.f.scope && x.level !== 'warn').map((x) => x.f.lo));
    for (const s of strict(u, 'in_set')) {
      if (rows > s.f.values.size && (u.index !== undefined || s.index !== undefined)) {
        const mine = u.index !== undefined ? u : s;
        cross = u.index === undefined || s.index === undefined;
        add(errors, mine, `check ${mine.ref} (${label(mine.c)}) cannot pass: at least ${rows} rows need ${rows} different values of ${u.f.field}, but only ${s.f.values.size} are allowed`);
      }
    }
  }
  return { errors, warnings };
}

/** Every problem of a list of checks: [{index, level: 'error'|'warn', message}] (index null: the list itself). */
export function checkProblems(checks, others = [], rules = null) {
  if (checks === undefined || checks === null) return [];
  if (!Array.isArray(checks)) return [{ index: null, level: 'error', message: 'checks must be a list' }];
  const out = [];
  checks.forEach((c, i) => { for (const message of oneCheckErrors(c, `check ${i + 1}`, rules)) out.push({ index: i, level: 'error', message }); });
  const rel = checkRelations(checks, others, rules);
  for (const e of rel.errors) out.push({ ...e, level: 'error' });
  for (const w of rel.warnings) out.push({ ...w, level: 'warn' });
  return out;
}

/** What is wrong with a list of checks [{check, args, severity}] (empty: nothing), relations included. */
export function checkErrors(checks, others = [], rules = null) {
  return checkProblems(checks, others, rules).filter((p) => p.level === 'error').map((p) => p.message);
}

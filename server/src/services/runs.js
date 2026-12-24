/** Flow versions, runs (run lock, context for drivers, finishing), data assets and run controls. */
import { collectFromRun, datasetChecks, profileRun, runChecks, specStepWrites } from './catalog.js';
import { loadRules } from './checkRules.js';
import { col, nextSeq } from '../config/db.js';
import { config } from '../config/env.js';
import { audit, DataSource, Flow, FlowVersion, Operator, Run, StorageBackend, User } from '../models/index.js';
import { canonicalJson, escapeRegex, HttpError, newId, sha256 } from '../utils/util.js';
import { assertMayUseDatasources, datasourceMap, datasourcesOfSteps } from './connectors.js';
import { FINISHED, summary } from './ledger.js';
import { clusterStatus } from './launcher.js';
import { inspectSources } from './python.js';
import { inspectCode, packageBytes, readZip, resolveOperator } from './registry.js';
import { checkRelations, descendants, exportName, inputsOf, normalize, specHash, substitute, validate } from './spec.js';
import { makeUri, Storage, storageMap } from './storage.js';
import { notify } from './notify.js';
import { settings } from './settings.js';
import { queueSearch } from './searchOutbox.js';

export const RUNTIME_VERSION = '0.1.0';
export const SDK_VERSION = '0.1.0';

// ---------------------------------------------------------------- validation & versions

/** Resolve operators and inspect inline code, then validate. */
export async function flowValidate(rawSpec) {
  const spec = normalize(rawSpec);
  const steps = spec.steps || {};
  const resolved = new Map();
  for (const s of Object.values(steps)) {
    if (s?.operator && !resolved.has(s.operator)) {
      try {
        resolved.set(s.operator, String(s.operator).endsWith('@draft') ? await draftMeta(s.operator.slice(0, -6)) : await resolveOperator(s.operator));
      } catch (e) {
        resolved.set(s.operator, { error: e.message });
      }
    }
  }
  const inline = Object.entries(steps)
    .filter(([, s]) => s?.code && typeof s.code === 'object' && String(s.code.source || '').trim())
    .map(([sid, s]) => ({ id: sid, code: s.code.source, class: s.code.class }));
  const inlineMeta = inline.length ? await inspectSources(inline) : new Map();
  const datasources = new Set((await DataSource.find({}, { name: 1 }).lean()).map((d) => d.name));
  const backends = new Set((await StorageBackend.find({}, { name: 1 }).lean()).map((b) => b.name));
  // the check rules the steps' checks name (Check rules page), at the versions they were saved with
  const rules = await loadRules(...Object.values(steps).map((s) => s?.checks));
  const { errors, warnings } = validate(spec, { resolved, inlineMeta, datasources, backends, rules });
  // a step's checks run in one pass with the checks of the datasets it writes: judge them together
  for (const [sid, s] of Object.entries(steps)) {
    if (!Array.isArray(s?.checks) || !s.checks.length) continue;
    const others = await datasetChecks(specStepWrites(spec, sid));
    if (!others.length) continue;
    const rel = checkRelations(s.checks, others, await loadRules(s.checks, ...others.map((o) => o.checks)));
    for (const e of rel.errors.filter((x) => x.cross)) errors.push({ step: sid, message: e.message });
    for (const w of rel.warnings.filter((x) => x.cross)) warnings.push({ step: sid, message: w.message });
  }
  return { errors, warnings };
}

/** Steps using an operator's saved working copy (operator: name@draft): {stepId: {name, code, class, requirements}}. */
async function draftsOf(spec) {
  const out = {};
  for (const [sid, s] of Object.entries(spec.steps || {})) {
    if (!String(s?.operator || '').endsWith('@draft')) continue;
    const name = s.operator.slice(0, -6);
    const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
    if (!op?.draft?.code) throw new HttpError(422, `${sid}: operator "${name}" has no saved working copy`);
    out[sid] = { name, ...op.draft };
  }
  return out;
}

/** What validation needs of a working copy (its declarations), like a published version gives. */
async function draftMeta(name) {
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op?.draft?.code) return { error: `operator "${name}" has no saved working copy` };
  const meta = await inspectCode(op.draft.code, op.draft.class).catch((e) => ({ error: e.message }));
  return meta.error ? { error: `working copy of "${name}": ${meta.error}` } : { ...meta, name, source: 'draft' };
}

export async function saveFlowVersion(flowId, rawSpec, layout, message, user, yamlText) {
  const flow = await Flow.findById(flowId).lean();
  if (!flow) throw new HttpError(404, 'flow not found');
  const spec = normalize(rawSpec);
  const v = await flowValidate(spec);
  if (v.errors.length) throw new HttpError(422, 'the flow has errors', v);
  // an exported dataset belongs to one flow: two publishing it in turn would mix their versions (and take it from its owner)
  const names = (spec.exports || []).map((e) => exportName(e).trim()).filter(Boolean);
  if (names.length) {
    for (const other of await FlowVersion.find({ flow_id: { $ne: flowId }, 'spec.exports.asset': { $in: names } }, { flow_id: 1, version: 1, 'spec.exports': 1 }).lean()) {
      const of = await Flow.findOne({ _id: other.flow_id, deleted: { $ne: true }, latest_version: other.version }, { name: 1 }).lean();
      const taken = of && (other.spec.exports || []).find((e) => names.includes(exportName(e).trim()));
      if (taken) throw new HttpError(422, `dataset "${exportName(taken).trim()}" is already exported by flow ${of.name}: choose another name, or stop exporting it there first`);
    }
  }
  // published flow versions only use published operators (a working copy can change under them)
  const usingDrafts = Object.entries(spec.steps || {}).filter(([, s]) => String(s?.operator || '').endsWith('@draft')).map(([sid]) => sid);
  if (usingDrafts.length) throw new HttpError(422, `step(s) ${usingDrafts.join(', ')} use an operator's working copy (@draft): publish that operator, then use its version`);
  const hash = specHash(spec);
  const latest = await FlowVersion.findOne({ flow_id: flowId }).sort({ version: -1 }).lean();
  if (latest && latest.spec_hash === hash) {
    if (layout && canonicalJson(layout) !== canonicalJson(latest.layout || {})) await FlowVersion.collection.updateOne({ _id: latest._id }, { $set: { layout } });
    return { ...latest, unchanged: true };
  }
  const version = await nextSeq(`flow:${flowId}`);
  const doc = { _id: newId('fv-'), flow_id: flowId, version, spec, spec_hash: hash, layout: layout || {}, yaml: yamlText ?? null, message: message || '', created_by: user, created_at: new Date() };
  await FlowVersion.collection.insertOne(doc);
  await Flow.collection.updateOne({ _id: flowId }, { $set: { latest_version: version, updated_at: new Date(), draft: null } });
  await queueSearch('flow', flowId); // its steps and operators
  await audit(user, 'flow.save', flow.name, { version });
  return doc;
}

// ---------------------------------------------------------------- run lock

const signature = (op, step, params, runParams = null) =>
  sha256(canonicalJson({
    op: { source: op.source, name: op.name, version: op.version, sha256: op.sha256 ?? null },
    params, shape: step.shape, input_kind: step.input_kind, output_ext: step.output_ext,
    join: step.join ?? null, context: step.context ?? null, group_of: step.group_of ?? null,
    ...(step.group_by ? { group_by: step.group_by } : {}), // only when set: existing signatures (and caches) stay valid
    ...(step.parallel ? { part_size: step.part_size } : {}), // slices change with it (and float totals may, slightly)
    ...(step.output ? { output: step.output } : {}), // another output folder: written again there (only when set)
    // the run parameters the step reads besides ${params.x} (see runParamsUsed): a changed one must not reuse old
    // results; only when it reads any, so other signatures (and caches) stay valid
    ...(runParams ? { run_params: runParams } : {}),
  }));

/** A stable hash of a run's resolved parameters (null: the run has none). */
export const runParamsHash = (params) => (params && Object.keys(params).length ? sha256(canonicalJson(params)) : null);

// Python code that may read the run's parameters (ctx.params, getattr(ctx, "params"), ...). A false match only costs
// cache hits; a missed one would reuse stale results, so this errs on the side of matching.
const READS_PARAMS_RE = /\.params\b|["']params["']|run_params/;
const readsParamsMemo = new Map(); // code or package sha256 -> boolean (content-addressed: never stale)

/** Does a step's code read run parameters? Inline code is searched, a package in all its .py files; unknown: yes. */
async function codeReadsParams(op) {
  const key = op.sha256;
  if (!key) return true;
  if (!readsParamsMemo.has(key)) {
    let reads = true;
    try {
      if (op.code != null) reads = READS_PARAMS_RE.test(op.code);
      else {
        const { files, contents } = await readZip(await packageBytes(key));
        reads = files.some((f) => f.endsWith('.py') && READS_PARAMS_RE.test(contents.get(f)?.toString('utf8') || ''));
      }
    } catch {
      reads = true;
    }
    if (readsParamsMemo.size > 5000) readsParamsMemo.clear();
    readsParamsMemo.set(key, reads);
  }
  return readsParamsMemo.get(key);
}

const PARAM_NAME_RE = /\bparams\.([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * The run parameters a step's result may depend on, beyond ${params.x} (already substituted into its params, so in
 * its signature): `params.x` in its condition or in a parameter (filter_records `where: amount > params.min`), and
 * every run parameter when its code reads ctx.params. Steps after it follow through their changed inputs.
 */
async function runParamsUsed(op, step, params) {
  const names = Object.keys(params || {});
  if (!names.length) return [];
  if (await codeReadsParams(op)) return names;
  const used = new Set();
  for (const text of [step.when, JSON.stringify(step.params ?? {})]) for (const m of String(text ?? '').matchAll(PARAM_NAME_RE)) used.add(m[1]);
  return names.filter((n) => used.has(n));
}

export const DEFAULT_PART_SIZE = 1000;

const defaults = (params) => Object.fromEntries(Object.entries(params || {}).map(([k, p]) => [k, p && typeof p === 'object' && 'default' in p ? p.default : p]));

/**
 * Pin everything a run uses: exact operator versions / package hashes, inline code, resolved params.
 * `refresh`: incremental source steps that read everything again (Recompute from that step), not from the watermark.
 */
export async function buildLock(flow, spec, params, { refresh = [] } = {}) {
  // steps using an operator's working copy (name@draft): run its saved code like inline code, for testing
  const drafts = await draftsOf(spec);
  const inline = Object.entries(spec.steps).filter(([sid, s]) => s.code || drafts[sid])
    .map(([sid, s]) => (drafts[sid] ? { id: sid, code: drafts[sid].code, class: drafts[sid].class } : { id: sid, code: s.code.source, class: s.code.class }));
  const inlineMeta = inline.length ? await inspectSources(inline) : new Map();
  const steps = {};
  for (const [sid, s] of Object.entries(spec.steps)) {
    let meta;
    let op;
    if (drafts[sid]) {
      meta = inlineMeta.get(sid);
      if (meta?.error) throw new HttpError(422, `${sid}: the working copy of "${drafts[sid].name}": ${meta.error}`);
      const codeSha = sha256(drafts[sid].code);
      op = { source: 'inline', name: `draft:${drafts[sid].name}`, version: `draft-${codeSha.slice(0, 12)}`, sha256: codeSha, class: meta.class, code: drafts[sid].code,
        requirements: drafts[sid].requirements || [] };
      meta = { ...meta, params: meta.params || {} };
    } else if (s.code) {
      meta = inlineMeta.get(sid);
      if (meta?.error) throw new HttpError(422, `${sid}: ${meta.error}`);
      const codeSha = sha256(s.code.source);
      op = { source: 'inline', name: `inline:${flow.name}:${sid}`, version: codeSha.slice(0, 12), sha256: codeSha, class: meta.class, code: s.code.source, requirements: s.code.requirements || [] };
    } else {
      meta = await resolveOperator(s.operator);
      op = { source: meta.source, name: meta.name, version: meta.version, sha256: meta.sha256 ?? null, module: meta.module, class: meta.class, requirements: meta.requirements || [] };
    }
    const stepParams = substitute({ ...defaults(meta.params), ...(s.params || {}) }, params);
    // incremental sources (operators declaring `_since`): hand them the last run's watermark (none: a full refresh)
    if (meta.params && '_since' in meta.params && (stepParams.watermark_field || stepParams.incremental)) {
      stepParams._since = refresh.includes(sid) ? null : flow.watermarks?.[sid] ?? null;
    }
    if (s.datasource && meta.params && 'datasource' in meta.params) stepParams.datasource ??= s.datasource;
    const shape = s.shape || meta.shape || 'map';
    const ins = inputsOf(s);
    const entry = {
      shape, input_kind: meta.input_kind || 'file', output_ext: meta.output_ext || '.json', inputs: ins,
      join: ins.length > 1 ? s.join || 'zip' : null, when: s.when ?? null, group_of: s.group_of ?? null, group_by: s.group_by ?? null, context: s.context ?? null, lookup: s.lookup ?? null,
      operator: op, params: stepParams, strategy: s.strategy || 'ray_tasks', replicas: s.replicas || 1,
      batch_size: s.batch_size || (shape === 'merge' || shape === 'aggregate' ? 1 : 8), max_in_flight: s.max_in_flight || 16, max_attempts: s.max_attempts || 3,
      resources: { ...(meta.resources || {}), ...(s.resources || {}) }, uses: s.uses || [],
      datasource: s.datasource || stepParams.datasource || null,
      // the step's output folder: its files go to <backend>:<path>/<run id>/ instead of the run's work area
      output: s.output ? substitute({ backend: s.output.backend, path: String(s.output.path ?? '').replace(/^\/+|\/+$/g, '') }, params) : null,
    };
    // an aggregate whose operator has partial() + combine() runs in slices of about part_size members (0: one task)
    entry.parallel = shape === 'aggregate' && Boolean(meta.parallel);
    entry.part_size = entry.parallel ? Number(s.part_size ?? DEFAULT_PART_SIZE) : null;
    entry.cache = 'cache' in s ? Boolean(s.cache) : meta.deterministic !== false;
    const used = await runParamsUsed(op, s, params);
    entry.signature = signature(op, entry, stepParams, used.length ? runParamsHash(Object.fromEntries(used.map((k) => [k, params[k] ?? null]))) : null);
    if (Array.isArray(s.checks) && s.checks.length) entry.checks = s.checks; // quality checks (data catalog): not part of the signature
    steps[sid] = entry;
  }
  return { steps, runtime_version: RUNTIME_VERSION, sdk_version: SDK_VERSION };
}

const PARAM_TYPES = { text: 'string', folder: 'string', number: 'number', boolean: 'boolean' };
/** Run parameters must match the types the flow declares (param_info): a typo fails here, not deep in a step. */
function checkParamTypes(spec, params) {
  for (const [name, info] of Object.entries(spec.param_info || {})) {
    const want = PARAM_TYPES[info?.type];
    if (!want || !(name in params) || params[name] === null) continue;
    if (typeof params[name] !== want || (want === 'number' && !Number.isFinite(params[name]))) {
      throw new HttpError(400, `run parameter "${name}" must be ${info.type === 'boolean' ? 'true or false' : `a ${info.type}`}`);
    }
  }
}

/** Data sources and storage backends a run names, also through ${params.x}, must exist: refused here, not deep in Ray. */
async function checkRunTargets(spec, lock) {
  const datasources = new Set((await DataSource.find({}, { name: 1 }).lean()).map((d) => d.name));
  const backends = new Set((await StorageBackend.find({}, { name: 1 }).lean()).map((b) => b.name));
  for (const [sid, st] of Object.entries(lock.steps)) {
    for (const ds of [st.datasource, ...(st.uses || [])]) {
      if (typeof ds === 'string' && ds && !datasources.has(ds)) throw new HttpError(422, `${sid}: data source "${ds}" is not registered`);
    }
    const be = st.params?.backend; // only when the step sets it (an operator's default backend is not the flow's choice)
    if (spec.steps[sid]?.params && 'backend' in spec.steps[sid].params && typeof be === 'string' && be && !backends.has(be)) {
      throw new HttpError(422, `${sid}: storage backend "${be}" is not registered`);
    }
  }
}

/**
 * A step asking for more than any node of the cluster has (a GPU on a CPU-only cluster) would wait forever in Ray:
 * refused at run start. Only checked when the cluster answers; strategy local runs inside the driver (no request).
 */
async function checkResources(lock) {
  if (config.driverLauncher !== 'ray') return;
  const num = (v, dflt) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
  const asks = Object.entries(lock.steps).map(([sid, st]) => {
    const r = st.resources || {};
    const gpus = num(r.num_gpus, 0);
    return { sid, st, cpus: num(r.num_cpus, 1), gpus, memory: num(r.memory, 0), gpuMem: gpus > 0 ? num(r.gpu_memory_gb, 0) : 0 };
  }).filter((a) => (a.st.shape === 'source' || a.st.strategy !== 'local') && (a.gpus > 0 || a.cpus > 1 || a.memory > 0));
  if (!asks.length) return;
  const { reachable, nodes } = await clusterStatus();
  const alive = (nodes || []).filter((n) => n.state === 'ALIVE');
  if (!reachable || !alive.length) return; // unknown: let Ray place it
  const memOf = (n) => n.memory ?? n.mem_total ?? Infinity;
  const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;
  for (const a of asks) {
    if (alive.some((n) => n.cpus >= a.cpus && n.gpus >= a.gpus && memOf(n) >= a.memory)) continue;
    const want = [`${a.cpus} CPU`, ...(a.gpus ? [`${a.gpus} GPU`] : []), ...(a.memory ? [gb(a.memory)] : [])].join(', ');
    const big = alive.reduce((x, n) => (n.cpus + n.gpus > x.cpus + x.gpus ? n : x));
    const has = [`${big.cpus} CPU`, `${big.gpus} GPU`, ...(a.memory && Number.isFinite(memOf(big)) ? [gb(memOf(big))] : [])].join(', ');
    throw new HttpError(422, `${a.sid}: asks for ${want}, but no node of the cluster has that much (the largest has ${has}): lower the step's resources`);
  }
  // gpu_memory_gb is checked on the worker against the GPU's free memory; refused here only when no GPU of the
  // cluster has that much in total (it could never run). Free memory changes: it is not judged at run start.
  for (const a of asks.filter((x) => x.gpuMem > 0)) {
    const sizes = alive.filter((n) => n.gpus >= a.gpus).flatMap((n) => (n.gpu_list || []).map((g) => g.mem_total)).filter((m) => m != null);
    if (!sizes.length) continue; // GPU memory not reported: the worker still checks
    const most = Math.max(...sizes) / 1024 ** 3;
    if (most + 1e-6 < a.gpuMem) {
      throw new HttpError(422, `${a.sid}: asks for ${a.gpuMem} GB of GPU memory, but the largest GPU of the cluster has ${most.toFixed(1)} GB: lower the step's GPU memory`);
    }
  }
}

/** The role a run starts with: its starter's; a schedule or sensor acts for whoever published the version it runs. */
async function starterRole(user, fv) {
  const who = String(user).includes('@scheduler') ? fv?.created_by : user;
  return who ? (await User.findOne({ email: who }, { role: 1 }).lean())?.role || null : null;
}

export async function createRun(flowId, user, body = {}) {
  const flow = await Flow.findById(flowId).lean();
  if (!flow) throw new HttpError(404, 'flow not found');
  const cfg = await settings();
  // a limit on running or queued runs per person (Admin → Settings; schedules and sensors are not limited)
  if (cfg.max_runs_per_user > 0 && !String(user).includes('@scheduler')) {
    const active = await Run.countDocuments({ created_by: user, status: { $in: ['queued', 'running', 'pausing'] } });
    if (active >= cfg.max_runs_per_user) throw new HttpError(429, `you already have ${active} run(s) going (the limit is ${cfg.max_runs_per_user}): wait for one to finish`);
  }
  // what runs: the working copy (designers' test runs), an earlier run's snapshot ("as it was"), or a published
  // version (default: the latest; schedules and sensors always use published versions)
  let fv = null;
  let spec;
  let layout;
  let draftAt = null;
  if (body.snapshot) {
    const snap = await col('flow_snapshots').findOne({ _id: String(body.snapshot) });
    if (!snap || snap.flow_id !== flowId) throw new HttpError(404, 'snapshot not found');
    ({ spec, layout } = snap);
    if (snap.version) fv = await FlowVersion.findOne({ flow_id: flowId, version: snap.version }).lean();
    else draftAt = snap.created_at;
  } else if (body.draft && flow.draft?.spec) {
    spec = normalize(flow.draft.spec);
    layout = flow.draft.layout || {};
    draftAt = flow.draft.saved_at || new Date();
    const v = await flowValidate(spec);
    if (v.errors.length) throw new HttpError(422, 'the working copy has errors', v);
  } else if (body.draft) {
    // no change since the last publish: the working copy is the latest version, but this stays a test run
    // (no watermark move, no asset version), as asked
    const latest = await FlowVersion.findOne({ flow_id: flowId }).sort({ version: -1 }).lean();
    if (!latest) throw new HttpError(400, 'nothing saved yet');
    ({ spec, layout } = latest);
    draftAt = latest.created_at || new Date();
  } else {
    const q = { flow_id: flowId };
    if (body.version !== undefined && body.version !== null && body.version !== '') {
      if (!Number.isInteger(Number(body.version)) || Number(body.version) < 1) throw new HttpError(400, 'version must be a whole number from 1');
      q.version = Number(body.version);
    }
    fv = await FlowVersion.findOne(q).sort({ version: -1 }).lean();
    if (!fv && q.version && flow.latest_version) throw new HttpError(404, `version ${q.version} of ${flow.name} not found`);
    if (!fv) throw new HttpError(400, body.draft ? 'nothing saved yet' : 'the flow has no published version yet: publish one, or run the working copy');
    ({ spec, layout } = fv);
  }
  // every run keeps the exact flow it ran (content-addressed, so repeated runs of one copy share it)
  const snapshotId = `fs-${sha256(canonicalJson({ flow: flowId, spec, layout: layout || {} })).slice(0, 24)}`;
  await col('flow_snapshots').updateOne({ _id: snapshotId },
    { $setOnInsert: { flow_id: flowId, spec, layout: layout || {}, version: fv && !draftAt ? fv.version : null, created_at: new Date() } }, { upsert: true });
  // a run parameter the flow does not declare is a typo (it would be ignored); a re-run carrying an earlier run's
  // parameters into another version drops the ones that version no longer has (ignore_unknown_params)
  const given = { ...(body.params || {}) };
  const unknown = Object.keys(given).filter((k) => !(k in (spec.params || {})));
  if (unknown.length && !body.ignore_unknown_params) throw new HttpError(400, `unknown run parameter(s) ${unknown.join(', ')}: not declared in the flow's run parameters`);
  unknown.forEach((k) => delete given[k]);
  const params = { ...(spec.params || {}), ...given };
  checkParamTypes(spec, params);
  // a sample is a number of items: 0, negative or text would run nothing (or everything) and still publish
  if (body.sample_limit !== undefined && body.sample_limit !== null && body.sample_limit !== ''
    && (!Number.isInteger(Number(body.sample_limit)) || Number(body.sample_limit) < 1)) throw new HttpError(400, 'sample_limit must be a whole number of items from 1');
  if (body.force_steps !== undefined && body.force_steps !== null && !Array.isArray(body.force_steps)) throw new HttpError(400, 'force_steps must be a list of step ids');
  for (const sid of body.force_steps || []) if (!spec.steps[sid]) throw new HttpError(400, `unknown step "${sid}"`);
  // "continue" a paused run: only one of this flow (it is paused and superseded by the new one)
  if (body.continue_from && !(await Run.exists({ _id: String(body.continue_from), flow_id: flowId }))) throw new HttpError(400, `run ${body.continue_from} is not a run of ${flow.name}`);
  // Recompute from an incremental source step reads everything again (a full refresh), not only what is new
  const lock = await buildLock(flow, spec, params, { refresh: [body.start_from, ...(body.force_steps || [])].filter(Boolean) });
  await checkRunTargets(spec, lock);
  await assertMayUseDatasources(datasourcesOfSteps(lock.steps), await starterRole(user, fv));
  await checkResources(lock);
  const force = new Set(body.force_steps || []);
  if (body.start_from) {
    if (!spec.steps[body.start_from]) throw new HttpError(400, `unknown step "${body.start_from}"`);
    force.add(body.start_from);
    descendants(spec.steps, body.start_from).forEach((s) => force.add(s));
  }
  if (body.no_cache) Object.keys(spec.steps).forEach((s) => force.add(s));
  const runId = `r${String(await nextSeq('run')).padStart(5, '0')}-${newId().slice(0, 4)}`;
  const run = {
    _id: runId, flow_id: flowId, flow_name: flow.name, flow_version: draftAt ? null : fv.version, flow_version_id: draftAt ? null : fv._id,
    draft: Boolean(draftAt), draft_saved_at: draftAt, snapshot_id: snapshotId, status: 'queued',
    params, lock, force_steps: [...force].sort(), sample_limit: body.sample_limit ? Number(body.sample_limit) : null,
    // the flow's work storage (execution.storage), else the platform's default
    max_failed_ratio: Number(spec.execution?.max_failed_ratio) || 0, // tolerated share of failed items
    work_backend: spec.execution?.storage || cfg.default_work_storage || config.runRootBackend,
    run_root: makeUri(spec.execution?.storage || cfg.default_work_storage || config.runRootBackend, `runs/${runId}`), listed_steps: [], trigger: String(user).includes('@scheduler') ? body.trigger || 'manual' : 'manual', // only the scheduler says schedule or sensor
    created_by: user, created_at: new Date(), continue_from: body.continue_from ?? null, start_from: body.start_from ?? null,
    pause_requested: false, cancel_requested: false, driver: {},
  };
  if (body.continue_from) {
    const old = await Run.findById(body.continue_from).lean();
    if (old && ['running', 'queued', 'pausing'].includes(old.status)) await Run.collection.updateOne({ _id: old._id }, { $set: { pause_requested: true } });
    if (old) await Run.collection.updateOne({ _id: old._id }, { $set: { superseded_by: runId } });
  }
  await Run.collection.insertOne(run);
  await Flow.collection.updateOne({ _id: flowId }, { $set: { last_run: { id: runId, status: 'queued', at: new Date() } } });
  await audit(user, 'run.start', runId, { flow: flow.name, version: draftAt ? 'draft' : fv.version });
  return run;
}

/** Everything a driver needs: the lock, storage and data source settings (with secrets — internal only). */
export async function runContext(runId) {
  const run = await Run.findById(runId).lean();
  if (!run) throw new HttpError(404, 'run not found');
  return {
    run_id: runId, run_root: run.run_root, steps: run.lock.steps, params: run.params || {},
    // only the data sources the flow names (code in the workers can read their settings)
    storage: await storageMap(), datasources: await datasourceMap(datasourcesOfSteps(run.lock.steps)), listed_steps: run.listed_steps || [],
    // content search indexing (a system run): the search node's address and sign-in, here only (never in its
    // parameters, logs or the ledger), like the data sources' secrets
    ...(run.system && run.content_urn && { search_node: (await import('./searchNode.js')).forWorkers() }),
  };
}

// ---------------------------------------------------------------- status, finishing, assets

export async function setRunStatus(runId, status, error) {
  const upd = { status, updated_at: new Date() };
  if (status === 'running') upd.started_at = new Date();
  if (['succeeded', 'failed', 'cancelled'].includes(status)) upd.finished_at = new Date();
  if (status === 'paused') upd.paused_at = new Date();
  if (error) upd.error = error;
  // a run that goes on or succeeds after all (its driver was only slow) must not keep an earlier error
  else if (['queued', 'running', 'succeeded'].includes(status)) upd.error = null;
  const run = await Run.collection.findOneAndUpdate({ _id: runId }, { $set: upd });
  if (run) await Flow.collection.updateOne({ _id: run.flow_id }, { $set: { last_run: { id: runId, status, at: new Date() } } });
  // space used: measured once the run stops writing (in the background)
  if (['succeeded', 'failed', 'cancelled', 'paused'].includes(status)) measureRun(runId).catch(() => {});
  // the hidden system flows (content search indexing) tell nobody: their state shows on the dataset's page
  if (run && !run.system && (status === 'failed' || status === 'succeeded') && run.status !== status) {
    notify(`run.${status}`, `run ${runId} of ${run.flow_name} ${status}${error ? `: ${String(error).slice(0, 300)}` : ''}`,
      { run_id: runId, flow: run.flow_name, status, error: error || null, path: `/runs/${runId}`, user: run.created_by && !String(run.created_by).includes('@scheduler') ? run.created_by : null });
  }
}

/** Highest watermark: plain values compare as stored; objects (e.g. Kafka {partition: next offset}) per key. */
export function mergeWatermarks(prev, vals) {
  const all = prev == null ? vals : [prev, ...vals];
  if (all.every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
    const out = {};
    for (const v of all) for (const [k, x] of Object.entries(v)) if (out[k] == null || x > out[k]) out[k] = x;
    return out;
  }
  return vals.reduce((a, b) => (b > a ? b : a));
}

// ---------------------------------------------------------------- space used by runs, deleting run files

/** Measure what a run's folder holds: {bytes, files, steps: {step: bytes}} on run.storage. */
export async function measureRun(runId) {
  const run = await Run.findById(runId).select('run_root files_removed_at').lean();
  if (!run || run.files_removed_at) return null;
  const u = await (await Storage.load()).usage(run.run_root);
  const storage = { bytes: u.bytes, files: u.files, steps: u.parts, measured_at: new Date() };
  await Run.collection.updateOne({ _id: runId }, { $set: { storage } });
  return storage;
}

const backendOf = (run) => String(run.run_root || '').replace(/^idfp:\/\//, '').split('/')[0];

/** Space used by run files, per storage backend and per flow (runs measured so far; files not deleted). */
export async function runUsage() {
  const runs = await Run.find({}).select('flow_id flow_name run_root storage files_removed_at freed status').lean();
  const backends = {};
  const flows = {};
  let unmeasured = 0;
  let freed = 0;
  for (const r of runs) {
    freed += r.freed?.bytes || 0;
    if (r.files_removed_at) continue;
    if (!r.storage) {
      if (['succeeded', 'failed', 'cancelled', 'paused'].includes(r.status)) unmeasured += 1;
      continue;
    }
    const b = (backends[backendOf(r)] ||= { backend: backendOf(r), runs: 0, bytes: 0, files: 0 });
    b.runs += 1; b.bytes += r.storage.bytes; b.files += r.storage.files;
    const f = (flows[r.flow_id] ||= { flow_id: r.flow_id, flow_name: r.flow_name, runs: 0, bytes: 0, largest: null });
    f.runs += 1; f.bytes += r.storage.bytes;
    if (!f.largest || r.storage.bytes > f.largest.bytes) f.largest = { run_id: r._id, bytes: r.storage.bytes };
  }
  return { backends: Object.values(backends).sort((a, b) => b.bytes - a.bytes), flows: Object.values(flows).sort((a, b) => b.bytes - a.bytes), unmeasured, freed };
}

/** Measure finished runs that have no size yet (older runs), a few at a time, in the background. */
export async function measureUnmeasured(limit = 500) {
  const ids = (await Run.find({ storage: { $exists: false }, files_removed_at: { $exists: false }, status: { $in: ['succeeded', 'failed', 'cancelled', 'paused'] } })
    .select('_id').limit(limit).lean()).map((r) => r._id);
  (async () => {
    for (const id of ids) await measureRun(id).catch(() => {});
  })();
  return ids.length;
}

/**
 * Runs whose folders hold files of a data asset's LATEST version, which flows read: run id -> [asset versions]. That
 * is the publishing run and every earlier run an item of the version was reused from (the cache hands out the files
 * of the run that computed them; nothing is copied).
 */
export async function latestAssetHolders() {
  const out = new Map();
  const add = (rid, av) => (out.get(rid) || out.set(rid, []).get(rid)).push(av);
  const runOf = { $arrayElemAt: [{ $split: [{ $arrayElemAt: [{ $split: ['$output_uri', '/runs/'] }, 1] }, '/'] }, 0] }; // idfp://b/runs/<id>/…
  for (const a of await col('assets').find({ deleted: { $ne: true }, latest_version: { $ne: null } }, { projection: { name: 1, latest_version: 1 } }).toArray()) {
    const av = await col('asset_versions').findOne({ asset: a.name, version: a.latest_version });
    if (!av) continue;
    add(av.run_id, av);
    const rows = await col('work_items').aggregate([
      { $match: { run_id: av.run_id, step_id: av.step_id, status: { $in: FINISHED }, output_uri: { $type: 'string' } } },
      { $group: { _id: runOf } },
    ]).toArray();
    for (const r of rows) if (r._id && r._id !== av.run_id) add(r._id, av);
  }
  return out;
}

/**
 * Delete a folder of a storage backend that is not a run's work area (e.g. an output folder, published results) and
 * keep the ledger honest: refused while a run may still write there, and when the latest version of an exported
 * dataset has files there (flows read it). The cache forgets every output inside it (the next run computes it
 * again) and the items that pointed there are marked files_removed.
 */
export async function deleteFolder(backend, rel, user) {
  const folder = String(rel || '').replace(/^\/+|\/+$/g, '');
  if (!folder) throw new HttpError(400, 'give the folder: the top of a storage is not deleted');
  if (folder === 'runs' || folder.startsWith('runs/')) {
    throw new HttpError(409, 'runs/ holds the runs\' work areas: delete a run\'s files on its run page (Delete files), or let the run cleanup do it');
  }
  const prefixUri = `${makeUri(backend, folder)}/`;
  const under = { $regex: `^${escapeRegex(prefixUri)}` };
  // a run still running could be writing into this folder (its output folder, or a step publishing there)
  const active = await Run.find({ status: { $in: ['queued', 'pending', 'running', 'pausing', 'paused'] } }, { _id: 1, lock: 1 }).lean();
  for (const r of active) {
    for (const [sid, s] of Object.entries(r.lock?.steps || {})) {
      const out = s.output ? `${makeUri(s.output.backend, s.output.path)}/` : null;
      const pub = s.params?.backend && typeof s.params?.path === 'string' ? `${makeUri(s.params.backend, String(s.params.path).replace(/^\/+|\/+$/g, ''))}/` : null;
      if ([out, pub].some((u) => u && (u.startsWith(prefixUri) || prefixUri.startsWith(u)))) {
        throw new HttpError(409, `run ${r._id} (step ${sid}) may still write into this folder: wait until it ends, or cancel it`);
      }
    }
  }
  for (const a of await col('assets').find({ deleted: { $ne: true }, latest_version: { $ne: null } }, { projection: { name: 1, latest_version: 1 } }).toArray()) {
    const av = await col('asset_versions').findOne({ asset: a.name, version: a.latest_version });
    if (av && (await col('work_items').findOne({ run_id: av.run_id, step_id: av.step_id, output_uri: under }, { projection: { _id: 1 } }))) {
      throw new HttpError(409, `the latest version of exported dataset "${a.name}" (v${a.latest_version}) has files in this folder, which flows read: publish a newer version first`);
    }
  }
  const freed = await (await Storage.load()).removeTree(prefixUri);
  const cache = await col('item_cache').deleteMany({ $or: [{ output_uri: under }, { 'children.uri': under }] }); // never hand out removed files
  const items = await col('work_items').updateMany({ output_uri: under }, { $set: { files_removed: true } });
  await audit(user, 'storage.folder_delete', `${backend}:${folder}`, { bytes: freed.bytes, files: freed.files });
  return { ...freed, cache_entries: cache.deletedCount, items: items.modifiedCount };
}

/**
 * Delete a run's files and keep its history (items, lineage, logs, summary). Refused for runs that may still write
 * and for a run whose folder holds files of the LATEST version of a data asset (flows read it): the run that
 * published it, or an earlier run that version reused items from. The cache forgets the run's outputs (the next run
 * recomputes them), and items of other runs that reused them are marked files_removed.
 */
export async function deleteRunFiles(runId, user) {
  const run = await Run.findById(runId).lean();
  if (!run) throw new HttpError(404, 'run not found');
  if (run.files_removed_at) throw new HttpError(409, 'the files of this run were already deleted');
  if (!['succeeded', 'failed', 'cancelled'].includes(run.status)) throw new HttpError(409, `the run is ${run.status}: cancel it first (only finished runs)`);
  const held = (await latestAssetHolders()).get(runId) || [];
  const p = held.find((h) => h.run_id === runId);
  if (p) throw new HttpError(409, `this run published the latest version of exported dataset "${p.asset}" (v${p.version}), which flows read: publish a newer version first, or delete the files of an older run`);
  if (held.length) {
    const h = held[0];
    throw new HttpError(409, `the latest version of exported dataset "${h.asset}" (v${h.version}, published by run ${h.run_id}) reuses files of this run, which flows read: publish a version of flow "${h.flow}" that computes them again (Recompute from), or keep this run`);
  }
  const freed = await (await Storage.load()).removeTree(run.run_root);
  const cache = await col('item_cache').deleteMany({ run_id: runId }); // never hand out removed files again
  const prefix = `^${escapeRegex(String(run.run_root).replace(/\/?$/, '/'))}`;
  const others = await col('work_items').updateMany({ run_id: { $ne: runId }, output_uri: { $regex: prefix } }, { $set: { files_removed: true } });
  await col('work_items').updateMany({ run_id: runId }, { $set: { files_removed: true } });
  await col('asset_versions').updateMany({ run_id: runId }, { $set: { files_removed: true } });
  await Run.collection.updateOne({ _id: runId }, { $set: { files_removed_at: new Date(), files_removed_by: user, freed, storage: { bytes: 0, files: 0, steps: {}, measured_at: new Date() } } });
  await audit(user, 'run.files_delete', runId, { bytes: freed.bytes, files: freed.files });
  return { ...freed, cache_entries: cache.deletedCount, other_runs_items: others.modifiedCount };
}

const finishing = new Map(); // run id -> the finish in progress in this API instance

/**
 * Finish a run whose driver found no open step: final status, data asset versions, watermarks, catalog.
 * Idempotent: the quality checks can take minutes, so a driver may time out and call again (or a second driver may
 * finish too); a repeated call waits for the finish in progress or returns its outcome, and never publishes again.
 */
export function finishRun(runId, worker = null) {
  if (!finishing.has(runId)) finishing.set(runId, finishOnce(runId, worker).finally(() => finishing.delete(runId)));
  return finishing.get(runId);
}

const CLAIM_MS = 30 * 60_000; // a finish claim older than this was left by an API instance that stopped

async function finishOnce(runId, worker) {
  const before = await Run.findById(runId, { status: 1, summary: 1, finish: 1 }).lean();
  if (!before) throw new HttpError(404, 'run not found');
  // already finished (a retried call), or ended otherwise (cancelled). A run failed meanwhile because its driver
  // looked lost is finished again: the driver that was only slow did complete it
  if (['succeeded', 'cancelled'].includes(before.status) || (before.status === 'failed' && before.finish && before.finish.worker === worker)) {
    return { status: before.status, summary: before.summary, repeated: true };
  }
  // one API instance finishes it (several may serve the drivers)
  const now = new Date();
  const claim = await Run.collection.updateOne({ _id: runId, $or: [{ finishing_at: null }, { finishing_at: { $lt: new Date(now.getTime() - CLAIM_MS) } }] }, { $set: { finishing_at: now } });
  if (!claim.modifiedCount) return { status: before.status, summary: before.summary, repeated: true };
  try {
    const out = await decideAndPublish(runId);
    await Run.collection.updateOne({ _id: runId }, { $set: { finish: { worker, at: new Date(), status: out.status } } });
    return out;
  } finally {
    await Run.collection.updateOne({ _id: runId }, { $unset: { finishing_at: '' } });
  }
}

async function decideAndPublish(runId) {
  const s = await summary(runId);
  const t = s.total;
  const bad = (t.failed || 0) + (t.upstream_failed || 0);
  const allowed = Number((await Run.findById(runId, { max_failed_ratio: 1 }).lean())?.max_failed_ratio) || 0;
  // the tolerance applies per step: the worst step's share of failed (or input-failed) items counts
  let ratio = 0;
  let worst = null;
  let worstBad = 0;
  let worstN = 0;
  let origin = null; // the step whose own items failed most (later steps only skipped theirs)
  for (const [sid, c] of Object.entries(s.steps || {})) {
    const n = ['done', 'reused', 'skipped', 'failed', 'upstream_failed'].reduce((x, k) => x + (c[k] || 0), 0);
    const r = n ? ((c.failed || 0) + (c.upstream_failed || 0)) / n : 0;
    if (r > ratio) { ratio = r; worst = sid; worstBad = (c.failed || 0) + (c.upstream_failed || 0); worstN = n; }
    if ((c.failed || 0) > (origin?.failed || 0)) origin = { sid, failed: c.failed, n };
  }
  // within the flow's tolerance, failed items do not fail the run: it succeeds with a warning (they stay listed)
  const tolerated = bad > 0 && allowed > 0 && ratio <= allowed;
  let status = bad && !tolerated ? 'failed' : 'succeeded';
  const detail = `${t.failed || 0} item(s) failed, ${t.upstream_failed || 0} skipped because an input failed`;
  // name the step that decided it: totals over all steps can look within the tolerance while one step is not
  const where = allowed > 0
    ? `${detail} (step ${worst}: ${worstBad} of ${worstN} item(s), ${(100 * ratio).toFixed(1)} %; tolerated: ${(100 * allowed).toFixed(1)} %)`
    : !origin || origin.sid === worst ? `${detail} (most in step ${worst}: ${worstBad} of ${worstN} item(s))`
      // the step whose own items failed, and the step that lost the largest share (often a later one that only skipped)
      : `${detail} (failed in step ${origin.sid}: ${origin.failed} of ${origin.n} item(s); most in step ${worst}: ${worstBad} of ${worstN} item(s))`;
  let error = bad && !tolerated ? where : null;
  if (status === 'succeeded') { // quality checks (data catalog): a failed check of severity error fails the run
    try {
      const q = await runChecks(runId);
      if (q?.blocking.length) { status = 'failed'; error = q.text; }
    } catch (e) {
      console.warn(`quality checks of run ${runId}: ${e.message}`);
    }
  }
  await setRunStatus(runId, status, error);
  await Run.collection.updateOne({ _id: runId }, { $set: { summary: s, warning: tolerated
    ? { failed: t.failed || 0, upstream_failed: t.upstream_failed || 0, ratio, step: worst, allowed, text: `${detail} (at most ${(100 * ratio).toFixed(1)} % of a step's items, in step ${worst}; tolerated: ${(100 * allowed).toFixed(1)} %)` }
    : null } });
  const run = await Run.findById(runId).lean();
  // only real runs (a published version, not on a sample) publish data asset versions and move watermarks: a test run
  // of the working copy or a sample (partial data) must not become what consumers read, nor make the next run skip rows
  const real = Boolean(run?.flow_version_id) && !run.draft && !run.sample_limit;
  if (status === 'succeeded' && real) {
    const fv = await FlowVersion.findById(run.flow_version_id).lean();
    for (const e of fv?.spec?.exports || []) await publishAssetVersion(exportName(e), run, e.step);
    // incremental database sources: remember the highest watermark seen
    for (const [sid, st] of Object.entries(run.lock.steps)) {
      if (!('_since' in (st.params || {}))) continue;
      const vals = (await col('work_items').find({ run_id: runId, step_id: sid, 'meta.wm': { $exists: true, $ne: null } }, { projection: { 'meta.wm': 1 } }).toArray()).map((d) => d.meta.wm);
      if (vals.length) {
        const prev = (await Flow.findById(run.flow_id, { watermarks: 1 }).lean())?.watermarks?.[sid];
        await Flow.collection.updateOne({ _id: run.flow_id }, { $set: { [`watermarks.${sid}`]: mergeWatermarks(prev, vals) } });
      }
    }
  }
  if (run) {
    await collectFromRun(runId); // the data catalog; never fails the run
    profileRun(runId); // schemas, in the background
    // content search: searchable datasets this run wrote are indexed again (an indexing run: its job is finished)
    import('./contentIndex.js').then((m) => m.afterRun(runId)).catch(() => {});
  }
  return { status, summary: s };
}

export async function publishAssetVersion(asset, run, stepId) {
  const count = await col('work_items').countDocuments({ run_id: run._id, step_id: stepId, status: { $in: FINISHED }, 'meta.phase': { $ne: 'partial' } });
  const t = new Date();
  await col('assets').updateOne({ name: asset }, { $set: { name: asset, updated_at: t, flow: run.flow_name, step: stepId }, $setOnInsert: { created_at: t } }, { upsert: true });
  const version = await nextSeq(`asset:${asset}`);
  const doc = { asset, version, run_id: run._id, step_id: stepId, flow: run.flow_name, flow_version: run.flow_version, count, created_at: t };
  await col('asset_versions').insertOne(doc);
  await col('assets').updateOne({ name: asset }, { $set: { latest_version: version } });
  return doc;
}

export async function assetItems(name, version, skip = 0, limit = 1000, search = '', dir = 1) {
  const q = { asset: name };
  if (String(version) !== 'latest') q.version = Number(version);
  const av = await col('asset_versions').find(q).sort({ version: -1 }).limit(1).next();
  if (!av) throw new HttpError(404, `dataset "${name}" version ${version} not found`);
  const iq = { run_id: av.run_id, step_id: av.step_id, status: { $in: FINISHED }, 'meta.phase': { $ne: 'partial' } }; // not the slices of an aggregate
  if (search) iq.key = { $regex: escapeRegex(String(search).trim()), $options: 'i' };
  const total = await col('work_items').countDocuments(iq);
  const list = await col('work_items').find(iq).sort({ key: Number(dir) === -1 ? -1 : 1 }).skip(Number(skip)).limit(Number(limit)).toArray();
  return {
    asset: name, version: av.version, total,
    items: list.map((d) => ({ key: d.key, output_uri: d.output_uri, output_sha: d.output_sha, meta: d.meta || {}, fields: d.fields || {} })),
  };
}

// ---------------------------------------------------------------- run controls

export async function pauseRun(runId) {
  const run = await Run.findById(runId).lean();
  if (!run || !['queued', 'running'].includes(run.status)) throw new HttpError(400, `cannot pause a ${run?.status || 'missing'} run`);
  await Run.collection.updateOne({ _id: runId }, { $set: { pause_requested: true, status: 'pausing' } });
}

export async function resumeRun(runId) {
  const run = await Run.findById(runId).lean();
  if (!run || !['paused', 'failed', 'pausing'].includes(run.status)) throw new HttpError(400, `cannot resume a ${run?.status || 'missing'} run`);
  await Run.collection.updateOne({ _id: runId }, { $set: { pause_requested: false, status: 'queued', error: null } });
}

export async function cancelRun(runId) {
  const run = await Run.findById(runId).lean();
  if (!run || ['succeeded', 'failed', 'cancelled'].includes(run.status)) throw new HttpError(400, 'run already finished');
  if (['paused', 'queued'].includes(run.status)) {
    await col('work_items').updateMany({ run_id: runId, status: 'running' }, { $set: { status: 'pending', worker: null } });
    await setRunStatus(runId, 'cancelled');
  } else {
    await Run.collection.updateOne({ _id: runId }, { $set: { cancel_requested: true } });
  }
}

export async function addLogs(runId, entries) {
  const docs = (entries || []).map((e) => ({
    run_id: runId, step_id: e.step ?? null, level: e.level || 'info', msg: String(e.msg).slice(0, 4000),
    ts: e.ts ? new Date(e.ts * 1000) : new Date(),
  }));
  if (docs.length) await col('run_logs').insertMany(docs);
}

// The data catalog (plans/data-catalog.md): the datasets flows read and write, found from published runs or added by hand.
import parser from 'cron-parser';
import { col } from '../config/db.js';
import { DataSource, Flow, FlowVersion, Run, StorageBackend } from '../models/index.js';
import { canonicalJson, HttpError, newId, sha256 } from '../utils/util.js';
import { loadRules } from './checkRules.js';
import { assertMayUseDatasources, datasourceMap } from './connectors.js';
import { notify } from './notify.js';
import { profileJobs } from './python.js';
import { queueFoundTables, queueSearch } from './searchOutbox.js';
import { scheduleTimezone } from './settings.js';
import { exportName, resolveCheck, substitute } from './spec.js';
import { storageMap } from './storage.js';

// kind → [urn prefix, what it is]
export const KINDS = { table: 'ds', folder: 'st', files: 'dsf', asset: 'asset' };

const clean = (p) => String(p ?? '').trim().replace(/^\/+|\/+$/g, '');

/** The urn of a dataset: ds:<datasource>/<target>, st:<backend>/<prefix>, dsf:<datasource>/<path>, asset:<name>. */
export function urnOf(kind, system, path) {
  const pre = KINDS[kind];
  if (!pre) throw new HttpError(400, `kind must be one of ${Object.keys(KINDS).join(', ')}`);
  if (kind === 'asset') {
    if (!clean(system || path)) throw new HttpError(400, 'an exported dataset needs its name');
    return `asset:${clean(system || path)}`;
  }
  if (!clean(system)) throw new HttpError(400, kind === 'folder' ? 'a folder needs its storage backend' : 'a dataset needs its data source');
  return `${pre}:${clean(system)}/${clean(path)}`;
}

/** What a step of a run lock reads and writes: [{role: 'read'|'write', kind, system, path}]. */
export function stepDatasets(st) {
  const p = st?.params || {};
  const op = st?.operator?.source === 'package' ? st.operator.name : null;
  const one = (role, kind, system, path) => (system || kind === 'asset') ? [{ role, kind, system: clean(system), path: clean(path) }] : [];
  switch (op) {
    case 'datasource_read': return p.target ? one('read', 'table', p.datasource, p.target) : [];
    case 'datasource_write': return p.target ? one('write', 'table', p.datasource, p.target) : [];
    case 'list_files': return one('read', 'folder', p.backend, p.prefix);
    case 'publish_files': return one('write', 'folder', p.backend, p.path);
    case 'datasource_files': return one('read', 'files', p.datasource, p.path);
    case 'datasource_upload': return one('write', 'files', p.datasource, p.path);
    case 'asset_items': return p.asset ? [{ role: 'read', kind: 'asset', system: '', path: clean(p.asset) }] : [];
    default: return [];
  }
}

const nameOf = (kind, system, path) => (kind === 'asset' ? path : `${system}/${path}`.replace(/\/$/, ''));

/** Make sure a dataset exists (keeps what people wrote on it). */
async function upsertDataset(d, at, extra = {}) {
  const urn = urnOf(d.kind, d.kind === 'asset' ? d.path : d.system, d.path);
  await col('datasets').updateOne({ _id: urn }, {
    $set: { last_seen: at, ...extra },
    $setOnInsert: { kind: d.kind, system: d.kind === 'asset' ? '' : d.system, path: d.path, name: nameOf(d.kind, d.system, d.path), description: '', owners: [], tags: [], first_seen: at },
  }, { upsert: true });
  return urn;
}

/**
 * At the end of a published-version run: note every dataset it read or wrote, and which flow step used it.
 * Working-copy runs do not count. Never throws: the run's result does not depend on the catalog.
 */
export async function collectFromRun(runId) {
  try {
    const run = await Run.findById(runId).lean();
    if (!run || run.draft || !run.lock?.steps) return 0;
    const at = new Date();
    const found = [];
    for (const [sid, st] of Object.entries(run.lock.steps)) for (const d of stepDatasets(st)) found.push({ ...d, step: sid });
    const fv = await FlowVersion.findById(run.flow_version_id, { 'spec.exports': 1 }).lean();
    for (const e of fv?.spec?.exports || []) if (exportName(e)) found.push({ role: 'write', kind: 'asset', system: '', path: clean(exportName(e)), step: e.step });
    const touched = [];
    const owner = (await Flow.findById(run.flow_id, { owner: 1 }).lean())?.owner;
    for (const d of found) {
      const urn = await upsertDataset(d, at, { last_run_id: run._id, last_flow: run.flow_name });
      const _id = `${urn}|${run.flow_id}|${d.step}|${d.role}`;
      touched.push(_id);
      await col('dataset_uses').updateOne(
        { _id },
        { $set: { urn, flow_id: run.flow_id, flow_name: run.flow_name, step_id: d.step, role: d.role, flow_version: run.flow_version, last_run_id: run._id, last_status: run.status, last_at: at, current: true },
          $inc: { runs: 1 }, $setOnInsert: { first_at: at } },
        { upsert: true },
      );
      // freshness (feature 5): when a published run last wrote it; no longer late. Only a successful run counts:
      // a failed one may have written nothing (or half), so the dataset stays late
      if (d.role === 'write' && run.status === 'succeeded') await col('datasets').updateOne({ _id: urn }, { $set: { last_written: at, last_written_run: run._id }, $unset: { late_since: '' } });
      // owners by default (feature 4): whoever owns the flow that writes it, until someone sets them
      if (d.role === 'write' && owner) await col('datasets').updateOne({ _id: urn, owners: { $size: 0 }, owners_set: { $ne: true } }, { $set: { owners: [owner] } });
    }
    // what an older version of this flow used and this one does not: kept as history, no longer current
    const dropped = await col('dataset_uses').find({ flow_id: run.flow_id, _id: { $nin: touched }, flow_version: { $lte: run.flow_version }, current: { $ne: false } }, { projection: { urn: 1 } }).toArray();
    await col('dataset_uses').updateMany({ flow_id: run.flow_id, _id: { $nin: touched }, flow_version: { $lte: run.flow_version } }, { $set: { current: false } });
    // search: the datasets' writers, readers, last written and owners
    await queueSearch('dataset', [...touched.map((t) => t.split('|')[0]), ...dropped.map((u) => u.urn)]);
    // a found table a flow now uses is a dataset: it leaves the "not registered yet" results
    await queueFoundTables(touched.map((t) => t.split('|')[0]));
    return found.length;
  } catch (e) {
    console.warn(`catalog: could not collect the datasets of run ${runId}: ${e.message}`);
    return 0;
  }
}

// ---------------------------------------------------------------- owners: who may manage a dataset

/** The flow that produces an exported dataset (kind asset): {name, owner, editors}, or null. */
export async function producerOf(d) {
  if (d?.kind !== 'asset') return null;
  const a = await col('assets').findOne({ name: d.path || d.name, deleted: { $ne: true } }, { projection: { flow: 1 } });
  if (!a?.flow) return null;
  return Flow.findOne({ name: a.flow, deleted: { $ne: true } }, { name: 1, owner: 1, editors: 1 }).lean();
}

/**
 * One owner model: a dataset's owners (datasets.owners) are the people shown and asked; an exported dataset's
 * owners start as its producing flow's owner. Who may change its description list, owners, tags, freshness and
 * checks, run Check now, or delete an exported dataset: an admin; one of its owners; any engineer while it has no
 * owner; and for an exported dataset also the producing flow's owner and co-editors (they decide what it holds).
 */
export async function mayManageDataset(user, d, producer) {
  if (!user || !d) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'engineer') return false;
  if (!(d.owners || []).length || d.owners.includes(user.email)) return true;
  const f = producer === undefined ? await producerOf(d) : producer;
  return Boolean(f && (f.owner === user.email || (f.editors || []).includes(user.email)));
}

export async function assertMayManageDataset(user, d) {
  const f = await producerOf(d);
  if (await mayManageDataset(user, d, f)) return;
  if (f) throw new HttpError(403, `only the owners of ${d.name}, the owner of flow ${f.name} or an admin may change this`);
  throw new HttpError(403, `only the owners of ${d.name} (or an admin) may change this`);
}

/**
 * Every exported dataset in the catalog, also those published before the catalog collected them: a dataset of kind
 * asset with the producing flow's owner as owner (until someone sets the owners). Cheap: one pass over `assets`.
 */
export async function ensureExportedDatasets() {
  const have = new Set((await col('datasets').find({ kind: 'asset' }, { projection: { _id: 1 } }).toArray()).map((d) => d._id));
  const missing = (await col('assets').find({ deleted: { $ne: true } }, { projection: { name: 1, flow: 1, created_at: 1, updated_at: 1 } }).toArray())
    .filter((a) => !have.has(`asset:${a.name}`));
  for (const a of missing) {
    const owner = a.flow ? (await Flow.findOne({ name: a.flow, deleted: { $ne: true } }, { owner: 1 }).lean())?.owner : null;
    await col('datasets').updateOne({ _id: `asset:${a.name}` }, {
      $setOnInsert: { kind: 'asset', system: '', path: a.name, name: a.name, description: '', owners: owner ? [owner] : [], tags: [],
        first_seen: a.created_at || new Date(), last_seen: a.updated_at || null },
    }, { upsert: true });
  }
  if (missing.length) await queueSearch('dataset', missing.map((a) => `asset:${a.name}`));
  return missing.length;
}

/** Add a dataset by hand (a folder, table or file folder no flow has touched yet). */
export async function addDataset({ kind, system, path, description }, user, role = 'admin') {
  const d = { kind, system: clean(system), path: clean(path) };
  const urn = urnOf(kind, kind === 'asset' ? d.path || d.system : d.system, d.path);
  if (await col('datasets').findOne({ _id: urn }, { projection: { _id: 1 } })) throw new HttpError(409, `${urn} is already in the catalog`, { code: 'dataset.exists' });
  // only what exists: a registered data source or storage backend (of the right kind), a table by name, a data asset a flow exports
  if (kind === 'table' || kind === 'files') {
    if (!(await DataSource.exists({ name: d.system }))) throw new HttpError(400, `data source "${d.system}" is not registered`);
    if (kind === 'table' && !d.path) throw new HttpError(400, 'a table needs its name');
    // who may add its tables: who may use the data source ("Who may use it in flows"), as for a found table
    await assertMayUseDatasources(new Set([d.system]), role);
  }
  if (kind === 'folder' && !(await StorageBackend.exists({ name: d.system }))) throw new HttpError(400, `unknown storage backend "${d.system}"`);
  if (kind === 'asset') {
    const name = d.path || d.system;
    const known = await col('assets').findOne({ name, deleted: { $ne: true } }, { projection: { _id: 1 } })
      || await FlowVersion.exists({ 'spec.exports.asset': name })
      || await Flow.exists({ 'draft.spec.exports.asset': name, deleted: { $ne: true } });
    if (!known) throw new HttpError(400, `no flow exports a dataset named "${name}"`);
  }
  const at = new Date();
  await col('datasets').insertOne({
    _id: urn, kind, system: kind === 'asset' ? '' : d.system, path: kind === 'asset' ? d.path || d.system : d.path,
    name: kind === 'asset' ? d.path || d.system : nameOf(kind, d.system, d.path),
    description: String(description || '').slice(0, 5000), owners: [], tags: [], first_seen: at, last_seen: null, added_by: user, added_at: at,
  });
  return urn;
}

/**
 * The lineage graph around a dataset (urn) or a flow (flow:<id>): datasets → flows → datasets.
 * up/down: how many flows to follow upstream and downstream. all: also what older flow versions used.
 */
export async function lineage(node, { up = 2, down = 2, all = false } = {}) {
  const nodes = new Map(); // id → {id, type, depth}
  const edges = new Map();
  const live = all ? {} : { current: { $ne: false } };
  const flowOk = new Map(); // deleted flows do not show
  const flowAlive = async (id) => {
    if (!flowOk.has(id)) flowOk.set(id, Boolean(await Flow.exists({ _id: id, deleted: { $ne: true } })));
    return flowOk.get(id);
  };
  const addEdge = (u, from, to) => {
    const id = `${from}>${to}|${u.step_id}`;
    if (!edges.has(id)) edges.set(id, { id, from, to, flow_id: u.flow_id, flow_name: u.flow_name, step_id: u.step_id, role: u.role, flow_version: u.flow_version, last_run_id: u.last_run_id, last_at: u.last_at, runs: u.runs, current: u.current !== false });
  };
  const start = node.startsWith('flow:') ? { id: node, type: 'flow', depth: 0 } : { id: node, type: 'dataset', depth: 0 };
  nodes.set(start.id, start);
  // walk one direction: dir 1 = downstream (dataset → flows reading it → datasets they write), -1 = upstream.
  // levels alternate datasets and flows; `limit` flows are followed, then the datasets they touch are shown
  const walk = async (dir, limit) => {
    const maxLevel = 2 * limit + (start.type === 'flow' ? 1 : 0);
    let frontier = [start];
    for (let level = 1; frontier.length && level <= maxLevel; level++) {
      const next = [];
      for (const n of frontier) {
        const uses = n.type === 'dataset'
          ? await col('dataset_uses').find({ urn: n.id, role: dir > 0 ? 'read' : 'write', ...live }).toArray()
          : await col('dataset_uses').find({ flow_id: n.id.slice(5), role: dir > 0 ? 'write' : 'read', ...live }).toArray();
        for (const u of uses) {
          if (!(await flowAlive(u.flow_id))) continue;
          const other = n.type === 'dataset' ? { id: `flow:${u.flow_id}`, type: 'flow', label: u.flow_name } : { id: u.urn, type: 'dataset' };
          if (dir > 0) addEdge(u, n.id, other.id); else addEdge(u, other.id, n.id);
          if (!nodes.has(other.id)) {
            const m = { ...other, depth: dir * level };
            nodes.set(m.id, m);
            next.push(m);
          }
        }
      }
      frontier = next;
    }
  };
  await walk(1, down);
  await walk(-1, up);
  // what to show on each node
  const urns = [...nodes.values()].filter((n) => n.type === 'dataset').map((n) => n.id);
  const ds = new Map((await col('datasets').find({ _id: { $in: urns } }).toArray()).map((d) => [d._id, d]));
  const flowIds = [...nodes.values()].filter((n) => n.type === 'flow').map((n) => n.id.slice(5));
  const flows = new Map((await Flow.find({ _id: { $in: flowIds } }, { name: 1, owner: 1, latest_version: 1 }).lean()).map((f) => [f._id, f]));
  for (const n of nodes.values()) {
    if (n.type === 'dataset') { const d = ds.get(n.id); Object.assign(n, { label: d?.name || n.id, kind: d?.kind || n.id.split(':')[0] }); }
    else { const f = flows.get(n.id.slice(5)); Object.assign(n, { label: f?.name || n.label || n.id, flow_id: n.id.slice(5), latest_version: f?.latest_version ?? null }); }
  }
  return { node, nodes: [...nodes.values()], edges: [...edges.values()] };
}

// ---------------------------------------------------------------- schemas (feature 2)

// a step's own results, not the partial slices (state or spill files) of a parallel aggregate such as dedupe_records
const FINAL = { 'meta.phase': { $ne: 'partial' } };

/** The rows behind a dataset use in a run: a sink's inputs, a source's partitions, an exported step's outputs. */
async function useItems(runId, stepId, role, kind, max = 0) {
  const field = kind === 'table' && role === 'write' ? 'uri' : 'output_uri';
  const cur = col('work_items').find({ run_id: runId, step_id: stepId, status: 'done', [field]: { $nin: [null, ''] }, ...FINAL }, { projection: { [field]: 1 } }).sort({ key: 1 });
  if (max) cur.limit(max);
  return [...new Set((await cur.toArray()).map((d) => d[field]))];
}

/** {name: {types, empty, seen}} from the profiler → {name: {type, empty, present}}. */
export function schemaOf(fields, rows) {
  const out = {};
  for (const [name, f] of Object.entries(fields || {})) {
    let ts = Object.keys(f.types || {}).filter((t) => t !== 'null');
    if (ts.includes('integer') && ts.includes('number')) ts = ts.filter((t) => t !== 'integer');
    out[name] = { type: ts.sort().join('|') || 'null', empty: f.seen ? Math.round((f.empty / f.seen) * 1e4) / 1e4 : 0, present: rows ? Math.round((f.seen / rows) * 1e4) / 1e4 : 0 };
  }
  return out;
}

const schemaHash = (fields) => sha256(canonicalJson(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.type])))).slice(0, 16);

/** A type that only lost alternatives (array|string → array, number → integer): every value still fits what readers took. */
const narrower = (from, to) => {
  const was = new Set(from.split('|'));
  return to.split('|').every((x) => was.has(x) || (x === 'integer' && was.has('number')));
};

/**
 * What changed between two schemas. A removed field or a changed type is breaking; a field that was seen in
 * fewer than half the sampled rows, or was always empty, is not (a sample may simply have missed it), nor is a
 * type that only got narrower.
 */
export function diffSchemas(before, after) {
  const added = Object.keys(after).filter((k) => !(k in before));
  const removed = Object.keys(before).filter((k) => !(k in after));
  const changed = Object.keys(after).filter((k) => k in before && before[k].type !== after[k].type && before[k].type !== 'null' && after[k].type !== 'null')
    .map((k) => ({ field: k, from: before[k].type, to: after[k].type }));
  const breakingRemoved = removed.filter((k) => (before[k].present ?? 1) >= 0.5 && before[k].type !== 'null');
  const breakingChanged = changed.filter((c) => !narrower(c.from, c.to));
  return { added, removed, changed, breaking: breakingRemoved.length > 0 || breakingChanged.length > 0, breaking_removed: breakingRemoved, breaking_changed: breakingChanged.map((c) => c.field) };
}

/** Store a dataset's schema seen in a run; compare with the one before; tell the owners if it broke. */
export async function recordSchema(urn, result, run) {
  const fields = schemaOf(result.fields, result.profiled ?? result.rows);
  if (!Object.keys(fields).length) return null;
  const hash = schemaHash(fields);
  const at = new Date();
  const ds = await col('datasets').findOne({ _id: urn }, { projection: { schema_hash: 1, owners: 1, name: 1 } });
  await col('dataset_schemas').updateOne({ _id: `${urn}|${hash}` }, {
    $set: { last_seen: at, last_run_id: run._id, fields, rows_sampled: result.profiled ?? result.rows },
    $setOnInsert: { urn, hash, first_seen: at, first_run_id: run._id, flow: run.flow_name },
  }, { upsert: true });
  if (ds?.schema_hash === hash) {
    await col('datasets').updateOne({ _id: urn }, { $set: { schema_at: at } });
    return { hash, changed: false };
  }
  let diff = null;
  if (ds?.schema_hash) {
    const prev = await col('dataset_schemas').findOne({ _id: `${urn}|${ds.schema_hash}` });
    diff = diffSchemas(prev?.fields || {}, fields);
    await col('dataset_schema_changes').insertOne({ urn, at, run_id: run._id, flow: run.flow_name, from: ds.schema_hash, to: hash, ...diff });
    if (diff.breaking) {
      const parts = [...diff.breaking_removed.map((f) => `${f} removed`), ...diff.changed.filter((c) => diff.breaking_changed.includes(c.field)).map((c) => `${c.field} ${c.from} → ${c.to}`)];
      notify('schema.changed', `the schema of ${ds.name || urn} changed in run ${run._id} of ${run.flow_name}: ${parts.join(', ')}`,
        { urn, run_id: run._id, users: ds.owners || [], path: `/datasets/${urn}` });
    }
  }
  await col('datasets').updateOne({ _id: urn }, { $set: { schema_hash: hash, schema_at: at } });
  await queueSearch('dataset', urn); // its columns
  return { hash, changed: Boolean(diff), diff };
}

/**
 * After a published run: profile a sample of every table and data asset it read or wrote (not files and folders),
 * and record their schemas. Runs in the background; never fails the run.
 */
export async function profileRun(runId) {
  try {
    const run = await Run.findById(runId).lean();
    if (!run || run.draft || run.status !== 'succeeded') return null;
    const uses = await col('dataset_uses').find({ last_run_id: runId, urn: { $regex: '^(ds|asset):' } }).toArray();
    const jobs = [];
    const seen = new Set();
    for (const u of uses) {
      if (seen.has(u.urn) || u.urn.includes('{')) continue; // a template target ({file}): one table per input
      seen.add(u.urn);
      const items = await useItems(runId, u.step_id, u.role, u.urn.startsWith('ds:') ? 'table' : 'asset', 20);
      if (items.length) jobs.push({ id: u.urn, items, rows_per_item: 1000, max_items: 20 });
    }
    if (!jobs.length) return {};
    const out = await profileJobs({ storage: await storageMap(), datasources: await datasourceMap(), jobs }, 5 * 60_000);
    for (const [urn, r] of Object.entries(out)) {
      if (r.error) console.warn(`catalog: profiling ${urn} after run ${runId}: ${r.error}`);
      else await recordSchema(urn, r, run);
    }
    return out;
  } catch (e) {
    console.warn(`catalog: could not profile the data of run ${runId}: ${e.message}`);
    return null;
  }
}

// ---------------------------------------------------------------- quality checks (feature 3)

/** The urns a step writes (tables, folders, file folders, the data assets it exports). */
function writtenBy(st, sid, exportsList) {
  const out = stepDatasets(st).filter((d) => d.role === 'write').map((d) => urnOf(d.kind, d.system, d.path));
  for (const e of exportsList || []) if (e.step === sid && exportName(e)) out.push(`asset:${clean(exportName(e))}`);
  return out.filter((u) => !u.includes('{'));
}

/** The urns a step of a flow spec (not yet locked) writes: its operator by name, ${params.x} filled with the defaults. */
export function specStepWrites(spec, sid) {
  const s = spec?.steps?.[sid];
  if (!s || typeof s !== 'object' || !s.operator) return (spec?.exports || []).filter((e) => e?.step === sid && exportName(e)).map((e) => `asset:${clean(exportName(e))}`);
  const st = { operator: { source: 'package', name: String(s.operator).split('@')[0] }, params: substitute(s.params || {}, spec.params || {}) };
  try {
    return writtenBy(st, sid, spec.exports);
  } catch {
    return []; // an incomplete step (no data source yet): it writes nothing known
  }
}

/** The quality checks of these datasets, as `others` for checkRelations: they run together with the writing step's. */
export async function datasetChecks(urns, skip = null) {
  const list = urns.filter((u) => u !== skip);
  if (!list.length) return [];
  const docs = await col('datasets').find({ _id: { $in: list }, 'checks.0': { $exists: true } }, { projection: { checks: 1 } }).toArray();
  return docs.map((d) => ({ where: `the dataset ${d._id}`, checks: d.checks }));
}

/** The checks evaluated together with a dataset's own: those of the steps that write it now (latest published
 *  version of each writing flow), and of the other datasets those steps write. */
export async function writerChecks(urn) {
  const uses = await col('dataset_uses').find({ urn, role: 'write', current: { $ne: false } }, { projection: { flow_id: 1, step_id: 1 } }).toArray();
  const out = [];
  for (const u of uses) {
    const f = await Flow.findOne({ _id: u.flow_id, deleted: { $ne: true } }, { name: 1, latest_version: 1 }).lean();
    if (!f?.latest_version) continue;
    const fv = await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }, { spec: 1 }).lean();
    const step = fv?.spec?.steps?.[u.step_id];
    if (!step) continue;
    if (step.checks?.length) out.push({ where: `step "${u.step_id}" in flow "${f.name}"`, checks: step.checks });
    out.push(...await datasetChecks(specStepWrites(fv.spec, u.step_id), urn));
  }
  return out.filter((o, i) => out.findIndex((x) => x.where === o.where) === i);
}

const brief = (r) => `${r.step}: ${r.rule || r.check}${r.args?.field ? ` ${r.args.field}` : ''} (${r.detail || r.status})`;
const pctOf = (x) => `${(100 * x).toFixed(1)} %`;

/** A check as the runtime evaluates it (rule names resolved), or a result "not checked" when its rule is gone. */
function evaluable(c, rules, extra = {}) {
  const x = resolveCheck(c, rules);
  if (x) return { x: { ...x, ...extra } };
  return { fail: { check: c.check || 'rule', rule: c.rule, version: c.version, args: c.args || {}, severity: c.severity || 'error', status: 'error',
    detail: `not checked: check rule "${c.rule}" version ${c.version} does not exist` } };
}

/** No big drop in rows: this count against the one before (null: nothing to compare with), at both levels. */
function judgeDrop(x, c, rows, before) {
  const levels = [Number(c.args?.ratio ?? 0), ...(c.warn?.ratio !== undefined ? [Number(c.warn.ratio)] : [])];
  if (!before) return { ...x, status: 'pass', observed: 0, detail: `${rows} rows; nothing earlier to compare with` };
  const drop = Math.max(0, (before - rows) / before);
  const failed = levels.map((r) => drop > r);
  const level = failed[0] ? 'error' : failed[1] ? 'warn' : null;
  const limits = `at most ${pctOf(levels[0])}${levels.length > 1 ? `; warning above ${pctOf(levels[1])}` : ''}`;
  return { ...x, status: level ? 'fail' : 'pass', ...(levels.length > 1 && { severity: level === 'warn' ? 'warn' : 'error', ...(level && { level }) }),
    observed: Math.round(drop * 1e4) / 1e4, detail: `${rows} rows, ${before} before: ${pctOf(drop)} fewer (${limits})` };
}

/** The row count of a dataset's last whole-dataset check (Check now, a schedule, or a run's dataset-scope check). */
async function lastWholeRows(urn) {
  return (await col('dataset_checks').findOne({ urn, scope: 'dataset', rows: { $gt: 0 } }, { sort: { at: -1 }, projection: { rows: 1 } }))?.rows;
}

/**
 * What a whole-dataset check reads ({source} or {items}), or {error}: a table (inside its database when it is an SQL
 * one), a storage folder, a file folder of a data source, the latest version of an exported dataset.
 */
export async function datasetSource(d) {
  if (String(d.path || '').includes('{')) return { error: 'a template name ({...}) is one table per input: there is no single dataset to check' };
  if (d.kind === 'table') return { source: { kind: 'table', datasource: d.system, target: d.path } };
  if (d.kind === 'folder') return { source: { kind: 'folder', backend: d.system, prefix: d.path } };
  if (d.kind === 'files') return { source: { kind: 'files', datasource: d.system, path: d.path } };
  if (d.kind === 'asset') {
    const a = await col('assets').findOne({ name: d.path }, { projection: { latest_version: 1 } });
    const v = a?.latest_version ? await col('asset_versions').findOne({ asset: d.path, version: a.latest_version }) : null;
    if (!v) return { error: 'the exported dataset has no version yet' };
    const items = await col('work_items').find({ run_id: v.run_id, step_id: v.step_id, status: { $in: ['done', 'reused'] }, output_uri: { $nin: [null, ''] }, ...FINAL }, { projection: { output_uri: 1 } }).sort({ key: 1 }).toArray();
    return { items: [...new Set(items.map((i) => i.output_uri))], version: v.version };
  }
  return { error: `a ${d.kind} cannot be checked as a whole` };
}

/**
 * Before a run is called successful: evaluate the quality checks of its steps and of the datasets it writes, in one
 * pass over the data (this run's rows); then the datasets' whole-dataset checks (scope dataset), now that the run
 * wrote them. Returns {results, blocking} (blocking: failed checks of severity error), or null without checks.
 */
export async function runChecks(runId) {
  const run = await Run.findById(runId).lean();
  if (!run?.lock?.steps) return null;
  const fv = await FlowVersion.findById(run.flow_version_id, { 'spec.exports': 1 }).lean();
  const exportsList = fv?.spec?.exports || [];
  const written = new Map(); // urn → the dataset, for its whole-dataset checks (once, whichever step wrote it)
  const steps = [];
  for (const [sid, st] of Object.entries(run.lock.steps)) {
    const urns = writtenBy(st, sid, exportsList);
    const checks = (st.checks || []).map((c) => ({ c, on: 'step' }));
    if (urns.length) {
      for (const d of await col('datasets').find({ _id: { $in: urns }, 'checks.0': { $exists: true } }).toArray()) {
        for (const c of d.checks) checks.push({ c, on: d._id });
        if (!written.has(d._id)) written.set(d._id, { d, step: sid, urns: [d._id] });
      }
    }
    if (checks.length) steps.push({ sid, st, urns, checks });
  }
  if (!steps.length) return null;
  const rules = await loadRules(...steps.map((s) => s.checks.map((x) => x.c)));
  const jobs = [];
  const results = [];
  for (const { sid, st, urns, checks } of steps) {
    const mine = [];
    for (const { c, on } of checks) {
      const e = evaluable(c, rules);
      if (e.fail) results.push({ ...e.fail, step: sid, on, scope: 'run', urns });
      else if (e.x.scope === 'dataset' && on !== 'step') {
        const w = written.get(on);
        if (w.step === sid) (w.checks ||= []).push(e.x); // once per dataset, also when several steps write it
      } else mine.push({ ...e.x, scope: 'run', on });
    }
    if (!mine.length) continue;
    const field = st.shape === 'sink' ? 'uri' : 'output_uri'; // a sink's data is what it was given to write
    const items = [...new Set((await col('work_items').find({ run_id: runId, step_id: sid, status: { $in: ['done', 'reused'] }, [field]: { $nin: [null, ''] }, ...FINAL }, { projection: { [field]: 1 } }).sort({ key: 1 }).toArray()).map((d) => d[field]))];
    jobs.push({ id: sid, items, urns, checks: mine.map(({ on, ...c }) => c), on: mine.map((c) => c.on), scope: 'run', rows_per_item: 1000 });
  }
  // whole datasets: inside their database when they can; after every step, so the writing step has written
  for (const [urn, w] of written) {
    if (!w.checks?.length) continue;
    const src = await datasetSource(w.d);
    if (src.error) {
      for (const x of w.checks) results.push({ ...x, status: 'error', detail: `not checked: ${src.error}`, step: w.step, on: urn, scope: 'dataset', urns: [urn] });
      continue;
    }
    jobs.push({ id: `dataset:${urn}`, ...src, urns: [urn], step: w.step, checks: w.checks, on: w.checks.map(() => urn), scope: 'dataset', whole: urn });
  }
  let out = {};
  if (jobs.length) {
    try {
      out = await profileJobs({ storage: await storageMap(), datasources: await datasourceMap(), jobs: jobs.map(({ urns, on, step, scope, whole, version, ...j }) => j) });
    } catch (e) {
      out = Object.fromEntries(jobs.map((j) => [j.id, { error: e.message }]));
    }
  }
  for (const j of jobs) {
    const r = out[j.id] || { error: 'no result' };
    const step = j.step || j.id;
    for (let i = 0; i < j.checks.length; i++) {
      const c = j.checks[i];
      let x = r.error
        ? { check: c.check, args: c.args || {}, severity: c.severity || 'error', status: 'error', detail: `could not be checked: ${String(r.error).slice(0, 300)}` }
        : r.checks[i];
      if (c.rule) Object.assign(x, { rule: c.rule, version: c.version });
      if (x.status === 'baseline') { // max_drop_ratio: this run's rows against the last successful published run's; a whole dataset against its last whole count
        let before;
        if (j.whole) before = await lastWholeRows(j.whole);
        else {
          const prev = await Run.findOne({ flow_id: run.flow_id, _id: { $ne: runId }, draft: { $ne: true }, status: 'succeeded', 'checks.step': j.id }, { checks: 1 }).sort({ created_at: -1 }).lean();
          before = prev?.checks?.find((p) => p.step === j.id && p.rows !== undefined && p.scope !== 'dataset')?.rows;
        }
        x = judgeDrop(x, c, r.rows, before);
      }
      results.push({ ...x, step, on: j.on[i], scope: j.scope, rows: r.rows, urns: j.urns });
    }
  }
  const blocking = results.filter((x) => x.severity === 'error' && (x.status === 'fail' || x.status === 'error'));
  await Run.collection.updateOne({ _id: runId }, { $set: { checks: results.map(({ urns, ...x }) => x) } });
  if (!run.draft) { // test runs do not count in a dataset's quality history
    const at = new Date();
    const hist = results.flatMap(({ urns, ...x }) => (x.on === 'step' ? urns : [x.on]).map((urn) => ({ urn, at, run_id: runId, flow: run.flow_name, flow_id: run.flow_id, trigger: 'run', ...x })));
    if (hist.length) await col('dataset_checks').insertMany(hist);
    await queueSearch('dataset', hist.map((h) => h.urn)); // their quality state
    const failed = results.filter((x) => x.status !== 'pass');
    if (failed.length) {
      const owners = (await col('datasets').find({ _id: { $in: [...new Set(failed.flatMap((x) => x.urns))] } }, { projection: { owners: 1 } }).toArray()).flatMap((d) => d.owners || []);
      const list = failed.slice(0, 3).map(brief).join('; ');
      notify('check.failed', blocking.length ? `${failed.length} quality check(s) failed in run ${runId} of ${run.flow_name} (the run fails): ${list}` : `${failed.length} quality check(s) failed in run ${runId} of ${run.flow_name}: ${list}`,
        { run_id: runId, flow: run.flow_name, user: run.created_by, users: [...new Set(owners)].filter((u) => u !== run.created_by), path: `/runs/${runId}` });
    }
  }
  return { results, blocking, text: blocking.length ? `quality check(s) failed: ${blocking.slice(0, 3).map(brief).join('; ')}` : null };
}

// ---------------------------------------------------------------- Check now and scheduled checks on a dataset

const CHECK_NOW_TIMEOUT = 30 * 60_000; // a whole table read row by row (rules SQL cannot answer) may take a while
const STALE = CHECK_NOW_TIMEOUT + 5 * 60_000; // a job still "running" after this: the API stopped meanwhile

/**
 * Check a dataset as it is now, in the background: every check of the dataset, over the whole dataset (scope
 * dataset), whichever flow wrote it, or none (data written outside IDCP). One at a time per dataset. Returns the job
 * {_id, urn, trigger, status: running}; the results go to the dataset's check history (trigger manual | schedule).
 */
export async function startDatasetCheck(urn, { trigger = 'manual', user = null } = {}) {
  const d = await col('datasets').findOne({ _id: urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  if (!d.checks?.length) throw new HttpError(400, `${d.name} has no checks to run`);
  const at = new Date();
  const job = { _id: newId('dcj-'), urn, name: d.name, trigger, by: user, status: 'running', started_at: at, checks: d.checks.length };
  const claim = await col('datasets').updateOne({ _id: urn, $or: [{ check_running: { $exists: false } }, { 'check_running.at': { $lt: new Date(at.getTime() - STALE) } }] },
    { $set: { check_running: { id: job._id, at, trigger } } });
  if (!claim.modifiedCount) throw new HttpError(409, `the checks of ${d.name} are already running`);
  await col('dataset_check_jobs').insertOne(job);
  runDatasetCheck(job, d).catch((e) => console.warn(`catalog: checking ${urn}: ${e.message}`));
  return job;
}

async function runDatasetCheck(job, d) {
  const urn = d._id;
  const results = [];
  let error = null;
  try {
    const rules = await loadRules(d.checks);
    const todo = [];
    for (const c of d.checks) {
      const e = evaluable(c, rules, { scope: 'dataset' });
      if (e.fail) results.push({ ...e.fail, scope: 'dataset' });
      else todo.push(e.x);
    }
    const src = todo.length ? await datasetSource(d) : {};
    if (src.error) {
      for (const x of todo) results.push({ check: x.check, rule: x.rule, version: x.version, args: x.args || {}, ...(x.warn && { warn: x.warn }), severity: x.severity, status: 'error', detail: `not checked: ${src.error}`, scope: 'dataset' });
    } else if (todo.length) {
      const req = { storage: await storageMap(), datasources: await datasourceMap(), jobs: [{ id: 'dataset', ...src, checks: todo, rows_per_item: 1000 }] };
      delete req.jobs[0].version;
      let r;
      try {
        r = (await profileJobs(req, CHECK_NOW_TIMEOUT)).dataset || { error: 'no result' };
      } catch (e) {
        r = { error: e.message };
      }
      for (let i = 0; i < todo.length; i++) {
        const c = todo[i];
        let x = r.error
          ? { check: c.check, args: c.args || {}, severity: c.severity || 'error', status: 'error', detail: `could not be checked: ${String(r.error).slice(0, 300)}` }
          : r.checks[i];
        if (c.rule) Object.assign(x, { rule: c.rule, version: c.version });
        if (x.status === 'baseline') x = judgeDrop(x, c, r.rows, await lastWholeRows(urn));
        results.push({ ...x, scope: 'dataset', rows: r.rows });
      }
    }
  } catch (e) {
    error = e.message;
  }
  const at = new Date();
  if (results.length) await col('dataset_checks').insertMany(results.map((x) => ({ urn, at, trigger: job.trigger, job_id: job._id, by: job.by, ...x })));
  const count = (s) => results.filter((x) => x.status === s).length;
  const failed = results.filter((x) => x.status !== 'pass');
  await col('dataset_check_jobs').updateOne({ _id: job._id }, { $set: { status: error ? 'failed' : 'done', finished_at: at, error,
    passed: count('pass'), failed: count('fail'), not_checked: count('error'), blocking: failed.filter((x) => x.severity === 'error').length } });
  await col('datasets').updateOne({ _id: urn, 'check_running.id': job._id }, { $unset: { check_running: '' }, $set: { last_check: { at, job_id: job._id, trigger: job.trigger, failed: failed.length } } });
  await queueSearch('dataset', urn);
  if (job.trigger === 'schedule' && (failed.length || error)) {
    const list = failed.slice(0, 3).map((x) => `${x.rule || x.check}${x.args?.field ? ` ${x.args.field}` : ''} (${x.detail || x.status})`).join('; ');
    notify('check.failed', error ? `the scheduled checks of ${d.name} could not run: ${error}` : `${failed.length} quality check(s) failed in the scheduled check of ${d.name}: ${list}`,
      { urn, users: d.owners || [], path: `/datasets/${urn}` });
  }
}

/** Every scheduler tick: start the scheduled checks of datasets that are due (the schedules' time zone, like flows). */
export async function datasetCheckTick() {
  const cut = new Date(Date.now() - STALE);
  await col('dataset_check_jobs').updateMany({ status: 'running', started_at: { $lt: cut } }, { $set: { status: 'failed', error: 'stopped: the API restarted while the checks ran', finished_at: new Date() } });
  for (const d of await col('datasets').find({ 'check_schedule.enabled': true, 'checks.0': { $exists: true } }, { projection: { check_schedule: 1, name: 1 } }).toArray()) {
    const s = d.check_schedule;
    let next;
    try {
      next = parser.parseExpression(s.cron, { currentDate: s.last_at ? new Date(s.last_at) : new Date(), tz: scheduleTimezone() }).next().toDate();
    } catch {
      continue;
    }
    if (!s.last_at) {
      await col('datasets').updateOne({ _id: d._id }, { $set: { 'check_schedule.last_at': new Date(), 'check_schedule.next_at': next } });
      continue;
    }
    if (next > new Date()) continue;
    // fire once: claim this firing first ("still the previous one?"), then start
    const claimed = await col('datasets').updateOne({ _id: d._id, 'check_schedule.last_at': s.last_at }, { $set: { 'check_schedule.last_at': new Date(), 'check_schedule.next_at': nextAfter(s.cron) } });
    if (!claimed.modifiedCount) continue;
    try {
      await assertScheduleAllowed(d._id, s.set_by);
      await startDatasetCheck(d._id, { trigger: 'schedule', user: s.set_by });
    } catch (e) {
      console.warn(`[scheduler] dataset ${d.name}: scheduled checks not started: ${e.message}`);
      if (e.status !== 409) notify('check.failed', `the scheduled checks of ${d.name} could not start: ${e.message}`, { urn: d._id, users: (await col('datasets').findOne({ _id: d._id }, { projection: { owners: 1 } }))?.owners || [], path: `/datasets/${d._id}` });
    }
  }
}

const nextAfter = (cron) => {
  try {
    return parser.parseExpression(cron, { currentDate: new Date(), tz: scheduleTimezone() }).next().toDate();
  } catch {
    return null;
  }
};

/** Who may check a dataset (now or on a schedule): for a table or file folder, its data source's "Who may use it in
 *  flows" applies to the person (for a schedule: who set it, with their role today). */
export async function assertMayCheck(d, user) {
  if (!['table', 'files'].includes(d.kind) || !d.system) return;
  await assertMayUseDatasources(new Set([d.system]), user?.role);
}

async function assertScheduleAllowed(urn, email) {
  const d = await col('datasets').findOne({ _id: urn });
  const u = email ? await col('users').findOne({ email }, { projection: { role: 1, disabled: 1 } }) : null;
  if (!u || u.disabled) throw new HttpError(403, 'whoever set the schedule has no active account: set it again');
  await assertMayCheck(d, u);
}

export { nextAfter as nextCheckAt };

// ---------------------------------------------------------------- freshness (feature 5)

/** When a dataset with a freshness rule is due again: its last write (or when the rule was set) + the hours. */
export const dueAt = (d) => {
  const h = Number(d.freshness?.hours);
  if (!h) return null;
  const from = d.last_written || d.freshness.set_at || d.first_seen;
  return from ? new Date(new Date(from).getTime() + h * 3_600_000) : null;
};

/** The likely reason a dataset is late, when IDFP knows it: its writers' last run failed or is stuck, or they have no schedule. */
async function lateReason(urn) {
  const ids = (await col('dataset_uses').find({ urn, role: 'write', current: { $ne: false } }, { projection: { flow_id: 1 } }).toArray()).map((u) => u.flow_id);
  const reasons = [];
  for (const f of await Flow.find({ _id: { $in: ids }, deleted: { $ne: true } }, { name: 1, schedule: 1, sensor: 1 }).lean()) {
    const last = await Run.findOne({ flow_id: f._id, draft: { $ne: true } }, { status: 1, stuck_since: 1, _id: 1 }).sort({ created_at: -1 }).lean();
    if (last?.status === 'failed') reasons.push(`the last run of ${f.name} (${last._id}) failed`);
    else if (last?.stuck_since) reasons.push(`the run ${last._id} of ${f.name} is stuck`);
    else if (!f.schedule?.enabled && !f.sensor?.enabled) reasons.push(`${f.name} has no schedule or sensor on`);
  }
  return reasons.length ? `; likely: ${reasons.join('; ')}` : '';
}

/** Every few minutes (the scheduler's instance): mark datasets late and tell their owners, once per lateness. */
export async function checkFreshness() {
  const now = new Date();
  for (const d of await col('datasets').find({ 'freshness.hours': { $gt: 0 }, late_since: { $exists: false } }).toArray()) {
    const due = dueAt(d);
    if (!due || due > now) continue;
    const r = await col('datasets').updateOne({ _id: d._id, late_since: { $exists: false } }, { $set: { late_since: due } });
    if (!r.modifiedCount) continue; // another instance just did
    await queueSearch('dataset', d._id);
    const last = d.last_written ? `last written ${new Date(d.last_written).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never written by a published run';
    const since = `${last}${await lateReason(d._id)}`;
    notify('dataset.late', `${d.name} has no new data: expected at least every ${d.freshness.hours} hour(s), ${since}`, { urn: d._id, users: d.owners || [], path: `/datasets/${d._id}` });
  }
}

/**
 * The documents of the metadata index (plans/metadata-and-search.md, section 2): one per dataset, flow, operator,
 * check rule and docs page, built from MongoDB (the source of truth). Each has a `type`. Found tables (type `table`:
 * what a data source scan saw that is not a dataset yet, services/scan.js) have their columns inside like a dataset's;
 * once a found table is a dataset, only the dataset's document stays (with the scan's columns and comments).
 *
 * Never in the index: users and their accounts, the audit log, runs and logs, settings, passwords and keys, row
 * values, a flow's step settings. People appear only as the owners of things (email for filters, User ID for search).
 */
import { col } from '../config/db.js';
import { Flow, FlowVersion, Operator, OperatorVersion } from '../models/index.js';
import { canonicalJson, sha256 } from '../utils/util.js';
import { checkSig } from './qualityChecks.js';

export const TYPES = ['dataset', 'table', 'flow', 'operator', 'check_rule', 'doc'];
const MAX_COLUMNS = 1000;
const MAX_BODY = 50_000;

const iso = (t) => (t ? new Date(t).toISOString() : null);
const clip = (s, n) => String(s ?? '').slice(0, n);
const uniq = (a) => [...new Set(a.filter(Boolean))];

/** The key of a document in the index: "<type>:<id>". */
export const keyOf = (d) => `${d.type}:${d.id}`;
/** What changes when anything indexed changes (the periodic comparison compares these). */
export const hashOf = (d) => sha256(canonicalJson(d)).slice(0, 20);

/** Markdown as plain words (no link targets, images, code fences or markup). */
export function plainText(md) {
  return String(md || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^```.*$/gm, ' ')
    .replace(/[#>*`|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The latest quality state of a dataset from its checks' latest results: fail (a check of severity error failed),
 * warn (a warning, or a check that could not run), pass, or none (no checks, or none has run yet).
 */
export function qualityState(results) {
  if (!results.length) return 'none';
  if (results.some((r) => r.status === 'fail' && (r.severity || 'error') !== 'warn')) return 'fail';
  if (results.some((r) => r.status === 'fail' || r.status === 'error')) return 'warn';
  return 'pass';
}

/** {urn: {quality, checked_at}} for these datasets (their own checks, the latest result of each, as Data quality → Checks). */
export async function healthOf(datasets) {
  const withChecks = datasets.filter((d) => d.checks?.length);
  const out = {};
  if (!withChecks.length) return out;
  const latest = await col('dataset_checks').aggregate([
    { $match: { urn: { $in: withChecks.map((d) => d._id) }, on: { $ne: 'step' } } },
    { $sort: { at: -1 } },
    { $group: { _id: { urn: '$urn', check: '$check', rule: '$rule', version: '$version', args: '$args' }, doc: { $first: '$$ROOT' } } },
  ], { allowDiskUse: true }).toArray();
  const by = new Map();
  for (const { doc } of latest) {
    const m = by.get(doc.urn) || by.set(doc.urn, new Map()).get(doc.urn);
    const k = checkSig(doc);
    if (!m.has(k) || m.get(k).at < doc.at) m.set(k, doc);
  }
  for (const d of withChecks) {
    const results = d.checks.map((c) => by.get(d._id)?.get(checkSig(c))).filter(Boolean);
    out[d._id] = { quality: qualityState(results), checked_at: results.length ? new Date(Math.max(...results.map((r) => new Date(r.at).getTime()))) : null };
  }
  return out;
}

/** The User IDs of these accounts (email → User ID). */
async function userIds(emails) {
  const list = uniq(emails);
  if (!list.length) return new Map();
  return new Map((await col('users').find({ email: { $in: list } }, { projection: { email: 1, username: 1 } }).toArray()).map((u) => [u.email, u.username || '']));
}
const idsOf = (names, emails) => uniq((emails || []).map((e) => names.get(e)));

// ---------------------------------------------------------------- one document per object (pure: tested alone)

/** Everything written about the columns, as one searched text (descriptions, comments, tags, types). */
const columnText = (cols) => clip(uniq(cols.flatMap((c) => [c.description, ...(c.tags || []), c.type])).join(' \n'), MAX_BODY);

/**
 * The columns of a dataset or found table: what was profiled or scanned, with what people wrote on each column
 * (column_notes) or else the database's comment. [{name, type}] + found columns + notes → [{name, type, description, tags}].
 */
export function mergeColumns(profiled = [], found = [], notes = []) {
  const byNote = new Map((notes || []).map((n) => [n.name, n]));
  const byFound = new Map((found || []).map((c) => [c.name, c]));
  const names = uniq([...(profiled || []).map((c) => c.name), ...(found || []).map((c) => c.name)]);
  return names.map((name) => {
    const p = (profiled || []).find((c) => c.name === name);
    const f = byFound.get(name);
    const n = byNote.get(name);
    return { name: String(name), type: p?.type || f?.type || '', description: n?.description || f?.comment || '', tags: n?.tags || [] };
  });
}

/**
 * A dataset. ctx: {columns: [{name, type, description?, tags?}], writers/readers: [{id, name}] (flows),
 * health: {quality, checked_at}, names: Map email → User ID, found: the found table (its comment shows as the
 * description until people write one)}.
 */
export function datasetDoc(d, { columns = [], writers = [], readers = [], health = {}, names = new Map(), found = null } = {}) {
  const cols = columns.slice(0, MAX_COLUMNS).map((c) => ({ name: String(c.name), type: c.type || '', description: clip(c.description, 2000), tags: c.tags || [] }));
  return {
    type: 'dataset', id: d._id, name: d.name || d._id, path: d.path || '', kind: d.kind || '', source: d.system || '',
    description: clip(d.description || found?.comment, 5000), tags: d.tags || [], owners: d.owners || [], owner_names: idsOf(names, d.owners),
    columns: cols, column_names: cols.map((c) => c.name), column_text: columnText(cols), column_count: columns.length,
    writers, readers,
    quality: health.quality || 'none', late: Boolean(d.late_since), gone: Boolean(d.gone_since), last_written: iso(d.last_written), checked_at: iso(health.checked_at),
    updated_at: iso(d.updated_at || d.last_seen || d.first_seen),
  };
}

/** A found table (a scan saw it; not a dataset yet): name, schema, data source, columns, database comments, size. */
export function tableDoc(f) {
  const cols = mergeColumns([], f.columns || []).slice(0, MAX_COLUMNS).map((c) => ({ ...c, description: clip(c.description, 2000) }));
  return {
    type: 'table', id: f._id, name: f.name || f.path, path: f.path || '', kind: f.kind || 'table', object: f.object || 'table', schema: f.schema || '',
    source: f.source || '', source_type: f.source_type || 'datasource', description: clip(f.comment, 5000),
    columns: cols, column_names: cols.map((c) => c.name), column_text: columnText(cols), column_count: f.column_count ?? cols.length,
    rows: f.rows ?? null, bytes: f.bytes ?? null, files: f.files?.count ?? null,
    updated_at: iso(f.scanned_at),
  };
}

/** A flow: its latest published version's steps and the operators they use (the working copy until it is published). */
export function flowDoc(f, spec, names = new Map()) {
  const steps = Object.entries(spec?.steps || {}).filter(([, s]) => s && typeof s === 'object');
  return {
    type: 'flow', id: f._id, name: f.name, description: clip(f.description, 5000),
    steps: uniq(steps.flatMap(([sid, s]) => [sid, s.name, s.label].map((x) => (typeof x === 'string' ? x : null)))),
    operators: uniq(steps.map(([, s]) => String(s.operator || '').split('@')[0])),
    owners: f.owner ? [f.owner] : [], owner_names: idsOf(names, f.owner ? [f.owner] : []),
    kind: f.latest_version ? 'published' : 'draft', version: f.latest_version || 0,
    updated_at: iso(f.updated_at || f.created_at),
  };
}

/** An operator: what it does, its category and its parameters' names (latest version). */
export function operatorDoc(o, version, names = new Map()) {
  return {
    type: 'operator', id: o.name, name: o.name, description: clip(o.description ?? version?.description, 5000),
    category: o.category || '', kind: o.shape || version?.shape || '', params: Object.keys(version?.params || {}),
    official: Boolean(o.official), owners: o.owner ? [o.owner] : [], owner_names: idsOf(names, o.owner ? [o.owner] : []),
    version: o.latest_version || '', updated_at: iso(o.updated_at || o.created_at),
  };
}

export function checkRuleDoc(r, names = new Map()) {
  return {
    type: 'check_rule', id: r._id, name: r.name || r._id, description: clip(r.description, 5000), kind: r.kind || '',
    official: Boolean(r.official), owners: r.owner ? [r.owner] : [], owner_names: idsOf(names, r.owner ? [r.owner] : []),
    version: r.latest_version || 0, updated_at: iso(r.updated_at || r.created_at),
  };
}

/** A docs page. A draft keeps its flag: only admins find it (as GET /docs). */
export function docPageDoc(p) {
  const text = plainText(p.body);
  // the page's translations are found too: their titles and text after the English
  const other = Object.values(p.translations || {}).map((tr) => `${tr.title || ''}\n${plainText(tr.body)}`).join('\n');
  return { type: 'doc', id: p.slug, name: p.title || p.slug, body: clip(other ? `${text}\n${other}` : text, MAX_BODY), summary: clip(text, 240), section: p.section || 'more', draft: Boolean(p.draft),
    updated_at: iso(p.updated_at || p.created_at) };
}

// ---------------------------------------------------------------- loading from MongoDB (a filter, or everything)

async function datasetsWhere(filter) {
  const list = await col('datasets').find(filter, { projection: { name: 1, path: 1, kind: 1, system: 1, description: 1, tags: 1, owners: 1, checks: 1, late_since: 1,
    gone_since: 1, column_notes: 1, last_written: 1, schema_hash: 1, updated_at: 1, last_seen: 1, first_seen: 1 } }).toArray();
  if (!list.length) return [];
  const urns = list.map((d) => d._id);
  const [uses, schemas, health, foundList] = await Promise.all([
    col('dataset_uses').find({ urn: { $in: urns }, current: { $ne: false } }, { projection: { urn: 1, flow_id: 1, flow_name: 1, role: 1 } }).toArray(),
    col('dataset_schemas').find({ _id: { $in: list.filter((d) => d.schema_hash).map((d) => `${d._id}|${d.schema_hash}`) } }, { projection: { urn: 1, fields: 1 } }).toArray(),
    healthOf(list),
    // what the scans found about them (a found table may know the table by another name: schema.table)
    col('found_tables').find({ $or: [{ _id: { $in: urns } }, { alias_urns: { $in: urns } }] }, { projection: { columns: 1, comment: 1, alias_urns: 1 } }).toArray(),
  ]);
  const found = new Map();
  for (const f of foundList) for (const u of [f._id, ...(f.alias_urns || [])]) found.set(u, f);
  // the flows' names today (a use keeps the name the flow had then); deleted flows are left out
  const flows = new Map((await Flow.find({ _id: { $in: uniq(uses.map((u) => u.flow_id)) }, deleted: { $ne: true } }, { name: 1 }).lean()).map((f) => [f._id, f.name]));
  const usesOf = new Map();
  for (const u of uses) {
    if (!flows.has(u.flow_id)) continue;
    const m = usesOf.get(u.urn) || usesOf.set(u.urn, { write: new Map(), read: new Map() }).get(u.urn);
    m[u.role === 'write' ? 'write' : 'read'].set(u.flow_id, { id: u.flow_id, name: flows.get(u.flow_id) });
  }
  const cols = new Map(schemas.map((s) => [s.urn, Object.entries(s.fields || {}).map(([name, f]) => ({ name, type: f?.type || '' }))]));
  const names = await userIds(list.flatMap((d) => d.owners || []));
  return list.map((d) => datasetDoc(d, { columns: mergeColumns(cols.get(d._id) || [], found.get(d._id)?.columns || [], d.column_notes), writers: [...(usesOf.get(d._id)?.write.values() || [])],
    readers: [...(usesOf.get(d._id)?.read.values() || [])], health: health[d._id], names, found: found.get(d._id) }));
}

/** Found tables that are not datasets (yet): a found table that is one (by its id or another name) has no document. */
async function tablesWhere(filter) {
  const list = await col('found_tables').find(filter, { projection: { hash: 0, indexes: 0 } }).toArray();
  if (!list.length) return [];
  const ids = list.flatMap((f) => [f._id, ...(f.alias_urns || [])]);
  const registered = new Set((await col('datasets').find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray()).map((d) => d._id));
  return list.filter((f) => ![f._id, ...(f.alias_urns || [])].some((u) => registered.has(u))).map(tableDoc);
}

async function flowsWhere(filter) {
  const flows = await Flow.find({ ...filter, deleted: { $ne: true }, system: { $ne: true } }, { name: 1, description: 1, owner: 1, latest_version: 1, 'draft.spec.steps': 1, updated_at: 1, created_at: 1 }).lean();
  if (!flows.length) return [];
  const published = flows.filter((f) => f.latest_version);
  const specs = new Map();
  for (let i = 0; i < published.length; i += 500) {
    const part = published.slice(i, i + 500);
    for (const v of await FlowVersion.find({ $or: part.map((f) => ({ flow_id: f._id, version: f.latest_version })) }, { flow_id: 1, 'spec.steps': 1 }).lean()) specs.set(v.flow_id, v.spec);
  }
  const names = await userIds(flows.map((f) => f.owner));
  return flows.map((f) => flowDoc(f, specs.get(f._id) || f.draft?.spec, names));
}

async function operatorsWhere(filter) {
  const ops = await Operator.find({ ...filter, deleted: { $ne: true } }, { name: 1, description: 1, category: 1, shape: 1, official: 1, owner: 1, latest_version: 1, updated_at: 1, created_at: 1 }).lean();
  if (!ops.length) return [];
  const versions = new Map();
  const withVersion = ops.filter((o) => o.latest_version);
  for (let i = 0; i < withVersion.length; i += 500) {
    const part = withVersion.slice(i, i + 500);
    for (const v of await OperatorVersion.find({ $or: part.map((o) => ({ name: o.name, version: o.latest_version })) }, { name: 1, params: 1, description: 1, shape: 1 }).lean()) versions.set(v.name, v);
  }
  const names = await userIds(ops.map((o) => o.owner));
  return ops.map((o) => operatorDoc(o, versions.get(o.name), names));
}

async function checkRulesWhere(filter) {
  const rules = await col('check_rules').find(filter, { projection: { name: 1, description: 1, kind: 1, official: 1, owner: 1, latest_version: 1, updated_at: 1, created_at: 1 } }).toArray();
  const names = await userIds(rules.map((r) => r.owner));
  return rules.map((r) => checkRuleDoc(r, names));
}

async function docsWhere(filter) {
  return (await col('docs').find({ ...filter, deleted: { $ne: true } }, { projection: { slug: 1, title: 1, body: 1, section: 1, draft: 1, updated_at: 1, created_at: 1, translations: 1 } }).toArray()).map(docPageDoc);
}

const LOADERS = {
  dataset: (ids) => datasetsWhere(ids ? { _id: { $in: ids } } : {}),
  table: (ids) => tablesWhere(ids ? { _id: { $in: ids } } : {}),
  flow: (ids) => flowsWhere(ids ? { _id: { $in: ids } } : {}),
  operator: (ids) => operatorsWhere(ids ? { name: { $in: ids } } : {}),
  check_rule: (ids) => checkRulesWhere(ids ? { _id: { $in: ids } } : {}),
  doc: (ids) => docsWhere(ids ? { slug: { $in: ids } } : {}),
};

/** The documents of these objects now: Map id → document (an id missing from the map is gone: delete it). */
export async function buildDocs(type, ids) {
  if (!LOADERS[type]) return new Map();
  return new Map((await LOADERS[type](ids.map(String))).map((d) => [d.id, d]));
}

/** Every document (Rebuild index, and the periodic comparison). */
export async function buildAll() {
  const out = [];
  for (const type of TYPES) out.push(...await LOADERS[type](null));
  return out;
}

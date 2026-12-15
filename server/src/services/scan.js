/**
 * Data source scans and found tables (plans/metadata-and-search.md, stage 2).
 *
 * A scan reads what a data source or storage backend holds, structure only (runtime/idfp/scan.py): SQL tables and
 * views with their columns, keys, comments and estimated rows; MongoDB collections with fields guessed from a sample;
 * folders of files with their counts, sizes and the columns of a sample CSV, JSON Lines or Parquet file.
 *
 * What it finds is a *found table* (collection `found_tables`), never a dataset: a dataset exists because a person
 * decided so. A found table becomes a dataset with Add as dataset, with the first edit on it (description, tags,
 * a column's description), or when a flow reads or writes it (as before). It keeps the id the dataset would have
 * (ds:<data source>/<table>, dsf:<data source>/<folder>, st:<backend>/<folder>), so these all meet on one dataset.
 *
 *   found_tables   {_id: urn, source_type: datasource|storage, source, kind: table|files|folder, object: table|view|
 *                   collection|folder, path, name, schema, comment, columns: [{name, type, nullable, pk, fk, comment,
 *                   share}], column_count, rows, bytes, files, indexes, alias_urns, sample_file, partial, hash,
 *                   first_seen, scanned_at, job_id}
 *   scan_sources   {_id: '<type>:<name>', type, name, settings: {enabled, cron ('' = the platform's schedule, Admin →
 *                   Settings → Search), include, exclude, depth}, last_at,
 *                   next_at, running: {id, at}, last: {job_id, status, at, took_ms, counts, error}}
 *   scan_jobs      {_id: 'scj-…', type, name, trigger: save|manual|schedule|settings, by, status: running|done|failed,
 *                   started_at, finished_at, took_ms, counts, truncated, warnings, error}
 *
 * A dataset whose table a complete scan no longer finds is marked Gone (datasets.gone_since), keeping everything
 * people wrote; the mark goes when the table is back. A scan never changes what people wrote.
 */
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { DataSource, StorageBackend } from '../models/index.js';
import { canonicalJson, HttpError, newId, sha256 } from '../utils/util.js';
import { nextCheckAt, urnOf } from './catalog.js';
import { assertMayUseDatasources, connectorOf, datasourceMap } from './connectors.js';
import { cronProblem } from './maintenance.js';
import { scanSource } from './python.js';
import { queueSearch } from './searchOutbox.js';
import { scheduleTimezone, settings as platformSettings } from './settings.js';
import { storageMap } from './storage.js';
import parser from 'cron-parser';

// cron '': the platform's scan schedule (Admin → Settings → Search, settings.scan.cron); a source may have its own
export const SCAN_DEFAULTS = { enabled: true, cron: '', include: [], exclude: [], depth: 2 };
export const PLATFORM_SCAN_CRON = '0 3 * * *';
/** The platform's scan schedule (one for every data source and storage backend without its own). */
export const platformScanCron = async () => String((await platformSettings()).scan?.cron || '').trim() || PLATFORM_SCAN_CRON;
/** The schedule a source's scans follow: its own, else the platform's. */
const cronOf = async (s) => String(s.cron || '').trim() || platformScanCron();
export const SOURCE_TYPES = ['datasource', 'storage'];
// Admin → Settings → Search: the longest scan, the most tables (collections, folders) one scan lists, scans at the
// same time (per API instance); IDFP_SCAN_MAX_SECONDS and IDFP_SCAN_CONCURRENT give only the first values
async function scanLimits() {
  const s = (await platformSettings()).scan || {};
  const maxSeconds = Math.max(60, Number(s.max_minutes) * 60 || config.scanMaxSeconds);
  concurrent = Math.max(1, Number(s.concurrent) || config.scanConcurrent || 2);
  return { maxSeconds, maxItems: Math.max(10, Number(s.max_tables) || 5000), stale: (maxSeconds + 600) * 1000 }; // stale: "running" after this: the API stopped meanwhile
}
let concurrent = config.scanConcurrent || 2;
const MAX_COLUMNS_LISTED = 200; // column names sent with the Tables list (the rest: on opening the table)

const sid = (type, name) => `${type}:${name}`;
const sources = () => col('scan_sources');
const lower = (s) => String(s ?? '').toLowerCase();

// ---------------------------------------------------------------- patterns (the same as idfp/scan.py)

/** Glob as idfp/storage.py glob_regex: `**` any, `*` any but /, `?` one character; case ignored. */
export function globRegex(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length;) {
    if (pattern.startsWith('**/', i)) { out += '(?:.*/)?'; i += 3; } else if (pattern.startsWith('**', i)) { out += '.*'; i += 2; } else if (pattern[i] === '*') { out += '[^/]*'; i += 1; } else if (pattern[i] === '?') { out += '[^/]'; i += 1; } else { out += pattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&'); i += 1; }
  }
  return new RegExp(`^${out}$`, 'i');
}

export function cleanPatterns(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\n,]/);
  return [...new Set(list.map((p) => String(p).trim()).filter(Boolean))].slice(0, 100);
}

/** Does a pattern match the full name (schema.table, folder/sub) or its last part (table, sub)? */
export function patternMatch(full, patterns, last = String(full).replace(/\/+$/, '').split('/').pop()) {
  return patterns.some((p) => { const re = globRegex(p); return re.test(full) || re.test(last); });
}

export function wanted(full, { include = [], exclude = [] }, last) {
  if (exclude.length && patternMatch(full, exclude, last)) return false;
  return !include.length || patternMatch(full, include, last);
}

/** The names patterns are matched against: schema.table and the table name for SQL tables; the path and the name
 *  otherwise (a graph label or relationship such as path '[:PLACED]', name 'PLACED'; a collection; a folder). */
const patternName = (t) => (t.object === 'table' || t.object === 'view') && t.schema ? [`${t.schema}.${t.name}`, t.name] : [t.path, t.name];
const foundWanted = (t, s) => { const [full, last] = patternName(t); return wanted(full, s, last); };

// ---------------------------------------------------------------- sources

/** What can be scanned: {type, name, scan: tables|collections|folders|null, kind: the datasets' kind, connector}. */
export async function scanSourceOf(type, name) {
  if (type === 'datasource') {
    const d = await DataSource.findOne({ name }, { name: 1, connector: 1 }).lean();
    if (!d) throw new HttpError(404, 'data source not found');
    let scan = null;
    try { scan = (await connectorOf(d.connector)).scan || null; } catch { scan = null; }
    return { type, name, connector: d.connector, scan, kind: scan === 'folders' ? 'files' : 'table' };
  }
  if (type === 'storage') {
    if (!(await StorageBackend.exists({ name }))) throw new HttpError(404, 'storage backend not found');
    return { type, name, connector: null, scan: 'folders', kind: 'folder' };
  }
  throw new HttpError(400, 'scans are of a data source or a storage backend');
}

/** The scan settings of a source (the defaults until an admin changes them). */
export async function scanState(type, name) {
  const st = (await sources().findOne({ _id: sid(type, name) })) || {};
  return { ...st, settings: { ...SCAN_DEFAULTS, ...(st.settings || {}) } };
}

/** Admins: {enabled, cron, include, exclude, depth}. Patterns that now leave tables out remove them at once. */
export async function saveScanSettings(type, name, body, user) {
  const src = await scanSourceOf(type, name);
  const cur = (await scanState(type, name)).settings;
  const s = {
    enabled: body.enabled === undefined ? cur.enabled : body.enabled === true,
    cron: body.cron === undefined ? cur.cron : String(body.cron).trim(),
    include: body.include === undefined ? cur.include : cleanPatterns(body.include),
    exclude: body.exclude === undefined ? cur.exclude : cleanPatterns(body.exclude),
    depth: body.depth === undefined ? cur.depth : Number(body.depth),
  };
  if (s.enabled && s.cron && cronProblem(s.cron)) throw new HttpError(400, `schedule: ${cronProblem(s.cron)}`);
  if (!Number.isInteger(s.depth) || s.depth < 1 || s.depth > 5) throw new HttpError(400, 'the folder depth must be a whole number from 1 to 5');
  await sources().updateOne({ _id: sid(type, name) }, {
    $set: { type, name, settings: { ...s, set_by: user, set_at: new Date() }, next_at: s.enabled ? nextCheckAt(await cronOf(s)) : null, last_at: new Date() },
  }, { upsert: true });
  // tables the patterns now leave out leave the list and the index now; those they let in come with the next scan
  const gone = (await col('found_tables').find({ source_type: type, source: name }, { projection: { path: 1, name: 1, schema: 1, object: 1 } }).toArray())
    .filter((t) => !foundWanted(t, s)).map((t) => t._id);
  if (gone.length) {
    await col('found_tables').deleteMany({ _id: { $in: gone } });
    await queueSearch('table', gone);
  }
  return { settings: s, removed: gone.length, scan: src.scan };
}

/** A data source or backend was deleted: its found tables, settings and scans go too. */
export async function forgetSource(type, name) {
  const ids = (await col('found_tables').find({ source_type: type, source: name }, { projection: { _id: 1 } }).toArray()).map((t) => t._id);
  await col('found_tables').deleteMany({ source_type: type, source: name });
  await sources().deleteOne({ _id: sid(type, name) });
  await col('scan_jobs').deleteMany({ type, name });
  await queueSearch('table', ids);
}

// ---------------------------------------------------------------- scanning

let active = 0;
const waiting = [];
async function slot(fn) {
  if (active >= concurrent) await new Promise((resolve) => waiting.push(resolve));
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

/**
 * Start a scan in the background, one at a time per source → the job {_id, status: running}. trigger: manual (Scan
 * now), save (the data source was saved), schedule, settings. 409 while one runs; 400 for what is not scanned.
 */
export async function startScan(type, name, { trigger = 'manual', user = null } = {}) {
  const src = await scanSourceOf(type, name);
  if (!src.scan) throw new HttpError(400, `${name} is not scanned: its kind of data source has no tables to find`);
  const at = new Date();
  const { stale } = await scanLimits();
  const job = { _id: newId('scj-'), type, name, trigger, by: user, status: 'running', started_at: at };
  await sources().updateOne({ _id: sid(type, name) }, { $setOnInsert: { type, name } }, { upsert: true });
  const claim = await sources().updateOne({ _id: sid(type, name), $or: [{ running: null }, { running: { $exists: false } }, { 'running.at': { $lt: new Date(at.getTime() - stale) } }] },
    { $set: { running: { id: job._id, at, trigger } } });
  if (!claim.modifiedCount) throw new HttpError(409, `a scan of ${name} is already running`);
  await col('scan_jobs').insertOne(job);
  slot(() => runScan(job, src)).catch((e) => console.warn(`[scan] ${type} ${name}: ${e.message}`));
  return job;
}

/** After a data source or backend is saved: scan it (when it is scanned and its scans are on). Never throws. */
export async function scanAfterSave(type, name, user) {
  try {
    const src = await scanSourceOf(type, name);
    if (!src.scan || !(await scanState(type, name)).settings.enabled) return null;
    return await startScan(type, name, { trigger: 'save', user });
  } catch (e) {
    if (e.status !== 409) console.warn(`[scan] ${type} ${name}: not scanned after saving: ${e.message}`);
    return null;
  }
}

async function runScan(job, src) {
  const t0 = Date.now();
  let res;
  let applied = null;
  let error = null;
  try {
    const { settings: s } = await scanState(src.type, src.name);
    const { maxSeconds, maxItems } = await scanLimits();
    const req = { include: s.include, exclude: s.exclude, depth: s.depth, limits: { max_seconds: maxSeconds, max_items: maxItems } };
    if (src.type === 'datasource') {
      const cfg = (await datasourceMap([src.name]))[src.name];
      if (!cfg) throw new Error('the data source was deleted');
      req.datasource = cfg;
    } else {
      // the platform's own folders are never found tables: run work areas, backups
      const backup = (await platformSettings()).backup || {};
      req.backend = src.name;
      req.storage = await storageMap();
      req.skip = ['runs', ...(backup.backend === src.name ? [String(backup.path || 'backups')] : [])];
    }
    res = await scanSource(req, (maxSeconds + 120) * 1000);
    if (res.error) error = res.error;
    else applied = await applyScan(src, res, s, job._id);
  } catch (e) {
    error = e.message;
  }
  const at = new Date();
  const status = error ? 'failed' : 'done';
  const counts = applied?.counts || null;
  const warnings = (res?.errors || []).slice(0, 20).map((x) => `${x.path}: ${x.error}`);
  await col('scan_jobs').updateOne({ _id: job._id }, { $set: { status, finished_at: at, took_ms: Date.now() - t0, counts, truncated: Boolean(res?.truncated), warnings, error } });
  await sources().updateOne({ _id: sid(src.type, src.name), 'running.id': job._id }, {
    $set: { running: null, last: { job_id: job._id, status, at, trigger: job.trigger, took_ms: Date.now() - t0, counts, truncated: Boolean(res?.truncated), error } },
  });
  if (error) console.warn(`[scan] ${src.type} ${src.name}: ${error}`);
}

/** One found table as stored, from what the scan read. */
function foundDoc(src, it, jobId, at) {
  const urn = urnOf(src.kind, src.name, it.path);
  const doc = {
    source_type: src.type, source: src.name, kind: src.kind, object: it.object || 'table', path: String(it.path), name: String(it.name || it.path),
    schema: it.schema || '', comment: it.comment || '', columns: (it.columns || []).slice(0, 1000), column_count: it.column_count ?? (it.columns || []).length,
    rows: it.rows ?? null, bytes: it.bytes ?? null,
    ...(it.files && { files: it.files }), ...(it.indexes?.length && { indexes: it.indexes }),
    ...(it.sample_file && { sample_file: it.sample_file, sample_format: it.sample_format, ...(it.sample_rows != null && { sample_rows: it.sample_rows }) }),
    ...(it.sampled != null && { sampled: it.sampled }), ...(it.partial && { partial: true }),
    alias_urns: (it.aliases || []).map((a) => urnOf(src.kind, src.name, a)).filter((a) => a !== urn),
  };
  // what changed decides what is sent to the index again (row counts move all the time: they do not count)
  const hash = sha256(canonicalJson({ ...doc, rows: null, bytes: null, files: doc.files ? { ...doc.files, bytes: null } : null })).slice(0, 20);
  return { _id: urn, ...doc, hash, scanned_at: at, job_id: jobId };
}

/**
 * Store what a scan found (exported for tests, which give `res` without Python): new and changed found tables
 * are written, those no longer there removed (not after a capped scan, which may simply not have reached them),
 * and the datasets on this source marked Gone or back. → {counts}.
 */
export async function applyScan(src, res, s, jobId = null) {
  const at = new Date();
  // a file data source's top folder has the empty path (its files are at the top): include and exclude patterns name
  // the folders below it
  const items = (res.items || []).filter((it) => it && (it.path ? foundWanted(it, s) : it.object === 'folder' && src.type === 'datasource'));
  const docs = items.map((it) => foundDoc(src, it, jobId, at));
  const old = new Map((await col('found_tables').find({ source_type: src.type, source: src.name }, { projection: { hash: 1 } }).toArray()).map((d) => [d._id, d.hash]));
  const seen = new Set(docs.map((d) => d._id));
  const changed = docs.filter((d) => old.get(d._id) !== d.hash);
  const ops = docs.map((d) => {
    const { _id, ...rest } = d;
    return { updateOne: { filter: { _id }, update: { $set: rest, $setOnInsert: { first_seen: at } }, upsert: true } };
  });
  for (let i = 0; i < ops.length; i += 500) await col('found_tables').bulkWrite(ops.slice(i, i + 500), { ordered: false });
  const removed = res.truncated ? [] : [...old.keys()].filter((id) => !seen.has(id));
  if (removed.length) await col('found_tables').deleteMany({ _id: { $in: removed } });
  await queueSearch('table', [...changed.map((d) => d._id), ...removed]);

  // the datasets on this source: Gone when a complete scan no longer finds their table, back when it does
  let gone = 0;
  let back = 0;
  const datasets = await col('datasets').find({ system: src.name, kind: src.kind }, { projection: { path: 1, gone_since: 1 } }).toArray();
  const present = new Set([...docs.flatMap((d) => [d._id, ...d.alias_urns]), ...(res.folders || []).map((p) => urnOf(src.kind, src.name, p))].map(lower));
  const touched = [];
  for (const d of datasets) {
    const p = String(d.path || '');
    const here = present.has(lower(d._id)) || present.has(lower(urnOf(src.kind, src.name, p)));
    if (here) {
      if (d.gone_since) {
        await col('datasets').updateOne({ _id: d._id }, { $unset: { gone_since: '', gone_job: '' } });
        back += 1;
        touched.push(d._id);
      }
      continue;
    }
    if (d.gone_since || res.truncated || !p || p.includes('{') || !inScope(src, p, s, res)) continue;
    await col('datasets').updateOne({ _id: d._id, gone_since: { $exists: false } }, { $set: { gone_since: at, gone_job: jobId } });
    gone += 1;
    touched.push(d._id);
  }
  // datasets whose found table changed: their columns and database comments are in their index document
  const changedIds = new Set(changed.flatMap((d) => [d._id, ...d.alias_urns]));
  for (const d of datasets) if (changedIds.has(d._id)) touched.push(d._id);
  await queueSearch('dataset', touched);
  const n = (o) => docs.filter((d) => d.object === o).length;
  return { counts: { found: docs.length, tables: n('table'), views: n('view'), collections: n('collection'), folders: n('folder'),
    nodes: n('node'), relationships: n('relationship'),
    columns: docs.reduce((a, d) => a + (d.column_count || 0), 0), added: docs.filter((d) => !old.has(d._id)).length, changed: changed.filter((d) => old.has(d._id)).length,
    removed: removed.length, gone, back, skipped: (res.items || []).length - items.length, errors: (res.errors || []).length } };
}

/** Would a complete scan of this source have found a dataset at this path? (Not when the patterns leave it out, or
 *  a folder deeper than the scanned levels, or a platform folder.) */
function inScope(src, p, s, res) {
  if (src.scan === 'folders') {
    const depth = Number(res.depth || s.depth || SCAN_DEFAULTS.depth);
    if (p.split('/').length > depth || /^runs(\/|$)/i.test(p)) return false;
    return wanted(p, s);
  }
  if (src.scan === 'collections') return wanted(p, s, p);
  const dot = p.indexOf('.');
  return dot > 0 ? wanted(p, s, p.slice(dot + 1)) : wanted(res.default_schema ? `${res.default_schema}.${p}` : p, s, p);
}

// ---------------------------------------------------------------- the schedule (scheduler.js, one instance)

/** Every scheduler tick: start the scans that are due (nightly by default), in the schedules' time zone. */
export async function scanTick() {
  const cut = new Date(Date.now() - (await scanLimits()).stale);
  await col('scan_jobs').updateMany({ status: 'running', started_at: { $lt: cut } }, { $set: { status: 'failed', error: 'stopped: the API restarted while the scan ran', finished_at: new Date() } });
  await sources().updateMany({ 'running.at': { $lt: cut } }, { $set: { running: null } });
  const list = [
    ...(await DataSource.find({}, { name: 1, connector: 1 }).lean()).map((d) => ({ type: 'datasource', name: d.name, connector: d.connector })),
    ...(await StorageBackend.find({}, { name: 1 }).lean()).map((b) => ({ type: 'storage', name: b.name })),
  ];
  const states = new Map((await sources().find({}).toArray()).map((x) => [x._id, x]));
  for (const x of list) {
    if (x.type === 'datasource') {
      let scan = null;
      try { scan = (await connectorOf(x.connector)).scan; } catch { scan = null; }
      if (!scan) continue;
    }
    const st = states.get(sid(x.type, x.name)) || {};
    const s = { ...SCAN_DEFAULTS, ...(st.settings || {}) };
    if (!s.enabled) continue;
    const cron = await cronOf(s);
    let next;
    try {
      next = parser.parseExpression(cron, { currentDate: st.last_at ? new Date(st.last_at) : new Date(), tz: scheduleTimezone() }).next().toDate();
    } catch {
      continue;
    }
    if (!st.last_at) {
      await sources().updateOne({ _id: sid(x.type, x.name) }, { $set: { type: x.type, name: x.name, last_at: new Date(), next_at: next } }, { upsert: true });
      continue;
    }
    if (next > new Date()) {
      if (!st.next_at || +new Date(st.next_at) !== +next) await sources().updateOne({ _id: sid(x.type, x.name) }, { $set: { next_at: next } });
      continue;
    }
    const claimed = await sources().updateOne({ _id: sid(x.type, x.name), last_at: st.last_at }, { $set: { last_at: new Date(), next_at: nextCheckAt(cron) } });
    if (!claimed.modifiedCount) continue;
    try {
      await startScan(x.type, x.name, { trigger: 'schedule' });
    } catch (e) {
      if (e.status !== 409) console.warn(`[scheduler] scan of ${x.type} ${x.name} not started: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------- found tables for the UI

/** Who may add a found table as a dataset (or make the first edit on it): engineers and admins allowed to use its
 *  data source ("Who may use it in flows"). They become its first owner. */
export async function assertMayAddFound(user, f) {
  if (!user || !['engineer', 'admin'].includes(user.role)) throw new HttpError(403, 'requires the engineer role');
  if (f.source_type === 'datasource') await assertMayUseDatasources(new Set([f.source]), user.role);
}
export async function mayAddFound(user, f) {
  try { await assertMayAddFound(user, f); return true; } catch { return false; }
}

/** The datasets these found tables already are (by their id or another name of the same table): Map found id → urn. */
export async function registeredOf(found) {
  const ids = found.flatMap((f) => [f._id, ...(f.alias_urns || [])]);
  if (!ids.length) return new Map();
  const have = new Set((await col('datasets').find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray()).map((d) => d._id));
  return new Map(found.map((f) => [f._id, [f._id, ...(f.alias_urns || [])].find((u) => have.has(u)) || null]).filter(([, u]) => u));
}

/** The found table behind a dataset (by its id, or another name of the same table), or null. */
export const foundOfDataset = (urn) => col('found_tables').findOne({ $or: [{ _id: urn }, { alias_urns: urn }] }, { projection: { hash: 0 } });

/** The Tables tab: settings, schedule, the running and last scans, and every found table (columns: names only). */
export async function tablesOf(type, name, user) {
  const src = await scanSourceOf(type, name);
  const st = await scanState(type, name);
  const list = await col('found_tables').find({ source_type: type, source: name }, { projection: { hash: 0, indexes: 0 } }).sort({ path: 1 }).limit(20000).toArray();
  const reg = await registeredOf(list);
  const [last, running] = await Promise.all([
    col('scan_jobs').find({ type, name, status: { $ne: 'running' } }).sort({ started_at: -1 }).limit(1).next(),
    st.running?.id ? col('scan_jobs').findOne({ _id: st.running.id }) : null,
  ]);
  const s = st.settings;
  const mayUse = type === 'storage' || (await assertMayUseDatasources(new Set([name]), user?.role).then(() => true, () => false));
  return {
    source: { type, name, connector: src.connector, scan: src.scan, kind: src.kind },
    settings: s, platform_cron: await platformScanCron(), next_at: s.enabled ? nextCheckAt(await cronOf(s)) : null,
    running: running || null, last: last || null,
    may_scan: Boolean(src.scan) && ['engineer', 'admin'].includes(user?.role) && mayUse,
    may_add: ['engineer', 'admin'].includes(user?.role) && mayUse,
    may_configure: user?.role === 'admin',
    tables: list.map(({ columns, ...t }) => ({ ...t, column_names: (columns || []).slice(0, MAX_COLUMNS_LISTED).map((c) => c.name),
      comments: (columns || []).filter((c) => c.comment).length, dataset: reg.get(t._id) || null })),
  };
}

/** One found table in full, with the dataset it already is (if any) and whether this person may add it. */
export async function foundTable(id, user) {
  const f = await col('found_tables').findOne({ _id: id }, { projection: { hash: 0 } });
  if (!f) throw new HttpError(404, 'found table not found: the last scan did not find it');
  return { ...f, dataset: (await registeredOf([f])).get(f._id) || null, may_add: await mayAddFound(user, f) };
}

const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-').slice(0, 40)).filter(Boolean))].slice(0, 30);

/** A column's description and tags as people write them: {name, description, tags}. */
export function cleanColumnNote(b) {
  const name = String(b?.name ?? '').trim();
  if (!name) throw new HttpError(400, 'which column? give its name');
  return { name: name.slice(0, 500), description: String(b.description ?? '').slice(0, 2000), tags: cleanTags(b.tags) };
}

/**
 * Add a found table as a dataset (Add as dataset), or make the first edit on it: {description, tags, columns:
 * [{name, description, tags}]}. The person becomes its first owner. 409 when it already is a dataset.
 */
export async function addFoundAsDataset(id, user, body = {}) {
  const f = await col('found_tables').findOne({ _id: id });
  if (!f) throw new HttpError(404, 'found table not found: the last scan did not find it');
  await assertMayAddFound(user, f);
  const existing = (await registeredOf([f])).get(f._id);
  if (existing) throw new HttpError(409, `${existing} is already in the catalog`, { code: 'dataset.exists', urn: existing });
  const at = new Date();
  const notes = (Array.isArray(body.columns) ? body.columns : []).map(cleanColumnNote).filter((c) => c.description || c.tags.length)
    .map((c) => ({ ...c, by: user.email, at }));
  try {
    await col('datasets').insertOne({
      _id: f._id, kind: f.kind, system: f.source, path: f.path, name: `${f.source}/${f.path}`,
      description: String(body.description ?? '').slice(0, 5000), owners: [user.email], owners_set: true, tags: cleanTags(body.tags),
      ...(notes.length && { column_notes: notes }),
      first_seen: f.first_seen || at, last_seen: null, added_by: user.email, added_at: at, added_from: 'scan',
    });
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, `${f._id} is already in the catalog`, { code: 'dataset.exists', urn: f._id });
    throw e;
  }
  await queueSearch('dataset', f._id);
  await queueSearch('table', f._id);
  return f._id;
}

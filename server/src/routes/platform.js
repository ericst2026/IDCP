/** Dashboard, Ray cluster status, storage backends, data sources, previews/downloads, audit log. */
import { pipeline } from 'node:stream/promises';
import { leaseInfo } from '../services/leader.js';
import { settings as platformSettings } from '../services/settings.js';
import { open, openDatasource, sealDatasource, sealStorage } from '../services/secrets.js';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { audit, DataSource, Flow, FlowVersion, Run, StorageBackend } from '../models/index.js';
import { checkName, escapeRegex, HttpError } from '../utils/util.js';
import { catalog, cleanSettings, mergeMasked, ping, redactDatasource, runOnDatasource } from '../services/connectors.js';
import { clusterStatus } from '../services/launcher.js';
import { summary } from '../services/ledger.js';
import { datasourceDownload, datasourceUpload } from '../services/python.js';
import { makeUri, redact, Storage } from '../services/storage.js';
import { paramRefs, substitute } from '../services/spec.js';
import { checkBackend, latencyHistory, measureBackend } from '../services/storageMonitor.js';
import { inUse, usageOf } from './flows.js';
import { forgetSource, scanAfterSave } from '../services/scan.js';
import { deleteFolder } from '../services/runs.js';

const r = Router();

// ---------------------------------------------------------------- dashboard & cluster
r.get('/dashboard', async (req, res) => {
  // the hidden system flows' runs (content search indexing) are not counted here: the datasets' pages show them
  const byStatus = Object.fromEntries((await col('runs').aggregate([{ $match: { system: { $ne: true } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()).map((x) => [x._id, x.n]));
  const recent = await col('runs').find({ system: { $ne: true } }, { projection: { lock: 0 } }).sort({ created_at: -1 }).limit(10).toArray();
  for (const run of recent) run.summary ||= await summary(run._id);
  res.json({
    flows: await col('flows').countDocuments({ deleted: { $ne: true }, system: { $ne: true } }),
    operators: await col('operators').countDocuments({ deleted: { $ne: true } }),
    assets: await col('assets').countDocuments({ deleted: { $ne: true } }),
    datasets: await col('datasets').countDocuments({}),
    runs_by_status: byStatus,
    recent_runs: recent,
    // what the Storage page shows per backend, without keys: where it is, health, space used
    storage: (await StorageBackend.find({}).sort({ name: 1 }).lean()).map((b) => ({
      name: b.name, tier: b.tier, kind: b.kind, label: b.label, health: b.health,
      location: b.kind === 's3' ? `${b.s3?.endpoint || ''} / ${b.s3?.bucket || ''}` : b.posix?.path,
      usage: b.usage && { bytes: b.usage.bytes, files: b.usage.files, approximate: b.usage.approximate, measured_at: b.usage.measured_at, disk: b.usage.disk },
    })),
    scheduler: await leaseInfo(),
  });
});

r.get('/cluster', async (req, res) => res.json({ launcher: config.driverLauncher, ...(await clusterStatus()) }));

// ---------------------------------------------------------------- storage backends
export function storageDoc(body) {
  const name = checkName(body.name, 'Storage backend name', '/'); // used in idfp://<backend>/<path>
  if (!['cold', 'warm', 'hot'].includes(body.tier)) throw new HttpError(400, 'tier must be cold, warm or hot');
  if (!['s3', 'posix'].includes(body.kind)) throw new HttpError(400, 'kind must be s3 or posix');
  const doc = { name, tier: body.tier, kind: body.kind, label: body.label || '', updated_at: new Date() };
  if (body.kind === 's3') {
    const s3 = body.s3 || {};
    doc.s3 = Object.fromEntries(['endpoint', 'bucket', 'access_key', 'secret_key', 'region'].map((k) => [k, String(s3[k] || '').trim()]));
    if (!doc.s3.bucket) throw new HttpError(400, 'an S3 backend needs its bucket');
  } else {
    doc.posix = { path: String(body.posix?.path || '').trim() };
    if (!doc.posix.path) throw new HttpError(400, 'a shared-folder backend needs its mount path');
    // relative, it would point somewhere else in each process (API, Ray workers): the same absolute path everywhere
    if (!doc.posix.path.startsWith('/') && !path.isAbsolute(doc.posix.path)) throw new HttpError(400, 'the mount path of a shared folder must be absolute (start with /)');
  }
  return doc;
}

r.get('/storage', async (req, res) => res.json((await StorageBackend.find({}).sort({ name: 1 }).lean()).map(redact)));

r.post('/storage', requireRole('admin'), async (req, res) => {
  const doc = storageDoc(req.body || {});
  if (await StorageBackend.exists({ name: doc.name })) throw new HttpError(409, `a storage backend named "${doc.name}" already exists`);
  await StorageBackend.collection.insertOne({ ...sealStorage(doc), created_at: new Date() });
  await audit(req.user.email, 'storage.create', doc.name);
  await scanAfterSave('storage', doc.name, req.user.email);
  res.json(redact(doc));
});

r.put('/storage/:name', requireRole('admin'), async (req, res) => {
  const old = await StorageBackend.findOne({ name: req.params.name }).lean();
  if (!old) throw new HttpError(404, 'not found');
  const doc = storageDoc({ ...req.body, name: req.params.name });
  if (doc.s3 && ['', '••••'].includes(doc.s3.secret_key)) doc.s3.secret_key = old.s3?.secret_key || '';
  await StorageBackend.collection.updateOne({ name: req.params.name }, { $set: sealStorage(doc) });
  await audit(req.user.email, 'storage.update', req.params.name);
  await scanAfterSave('storage', req.params.name, req.user.email);
  res.json(redact(await StorageBackend.findOne({ name: req.params.name }).lean()));
});

/** Admins may see a backend's secret key (audited). */
r.get('/storage/:name/reveal', requireRole('admin'), async (req, res) => {
  const b = await StorageBackend.findOne({ name: req.params.name }).lean();
  if (!b) throw new HttpError(404, 'not found');
  await audit(req.user.email, 'storage.reveal', req.params.name);
  res.json({ s3: { secret_key: open(b.s3?.secret_key) || '' } }); // the original text (decrypted for the admin)
});

/** The backend runs write to when their flow names none (Admin → Settings; the environment's until set), as createRun picks it. */
const defaultWorkStorage = async () => (await platformSettings()).default_work_storage || config.runRootBackend;

/** Flows that use this backend in their latest version or working copy: as work storage (execution.storage) or in a
 * step parameter (a `backend` parameter as list_files and publish_files have, or an idfp://<backend>/... address such
 * as a model folder). A value may be a run parameter (${params.x}): it counts when the parameter's default or one of
 * the flow's saved parameter sets names this backend, and the step is shown with that parameter.
 * The details panel lists them; deleting the backend is refused. */
async function backendFlows(name) {
  const workFlows = [];
  const stepFlows = [];
  const prefix = `idfp://${name}/`;
  const isAddress = (v) => typeof v === 'string' && (v === `idfp://${name}` || v.startsWith(prefix));
  // a backend name counts only where a backend is meant (execution.storage, a step's `backend`); elsewhere an address
  const hits = (v, byName) => (Array.isArray(v) ? v.some((x) => hits(x, false))
    : v && typeof v === 'object' ? Object.values(v).some((x) => hits(x, false)) : (byName && v === name) || isAddress(v));
  // does a value (its run parameters filled in from each parameter set) name this backend? null: no; else the run
  // parameters it went through (empty: written directly)
  const via = (value, paramSets, byName = false) => {
    if (value === undefined || value === null) return null;
    const refs = [...paramRefs(value)];
    if (!refs.length) return hits(value, byName) ? [] : null;
    return paramSets.some((ps) => hits(substitute(value, ps), byName)) ? refs : null;
  };
  for (const f of await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }, { name: 1, latest_version: 1, 'draft.spec': 1, param_presets: 1 }).sort({ name: 1 }).lean()) {
    const latest = f.latest_version ? await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }).select('spec').lean() : null;
    const specs = [latest?.spec, f.draft?.spec].filter(Boolean);
    let work = false;
    const steps = new Set();
    const uses = new Map(); // step id -> {step, operator, output, params}: the details panel groups them
    for (const sp of specs) {
      const defaults = sp.params || {};
      const paramSets = [defaults, ...(f.param_presets || []).map((p) => ({ ...defaults, ...(p.params || {}) }))];
      if (via(sp.execution?.storage, paramSets, true)) work = true;
      for (const [sid, st] of Object.entries(sp.steps || {})) {
        const found = Object.entries(st.params || {}).map(([k, v]) => via(v, paramSets, k === 'backend')).filter(Boolean);
        const out = st.output && typeof st.output === 'object' ? via(st.output.backend, paramSets, true) : null; // its output folder
        if (out) found.push(out);
        if (!found.length) continue;
        const refs = [...new Set(found.flat())];
        steps.add(`${sid} (${st.operator || 'inline'}${out ? ', output folder' : ''}${refs.length ? `, run parameter ${refs.join(', ')}` : ''})`);
        uses.set(sid, { step: sid, operator: st.operator || 'inline', output: Boolean(out), params: refs });
      }
    }
    if (work) workFlows.push({ flow_id: f._id, flow_name: f.name });
    if (steps.size) stepFlows.push({ flow_id: f._id, flow_name: f.name, steps: [...steps], uses: [...uses.values()] });
  }
  return { workFlows, stepFlows };
}

r.delete('/storage/:name', requireRole('admin'), async (req, res) => {
  const name = req.params.name;
  if (!(await StorageBackend.exists({ name }))) throw new HttpError(404, 'not found');
  // runs, backups and flows would lose where they write: refuse until nothing depends on the backend
  if ((await StorageBackend.countDocuments({})) <= 1) throw new HttpError(409, 'this is the only storage backend: add another one first');
  if ((await defaultWorkStorage()) === name) throw new HttpError(409, `"${name}" is the default work storage: choose another one in Admin → Settings first`);
  if ((await platformSettings()).backup?.backend === name) throw new HttpError(409, `"${name}" is where backups go: choose another backup destination in Admin → Settings first`);
  const { workFlows, stepFlows } = await backendFlows(name);
  if (workFlows.length) throw new HttpError(409, `flows write their runs to "${name}" (work storage): ${workFlows.map((f) => f.flow_name).join(', ')}. Change their work storage first`);
  if (stepFlows.length) throw new HttpError(409, `steps of flows read or write "${name}": ${stepFlows.map((f) => `${f.flow_name} (${f.steps.join(', ')})`).join('; ')}. Change those steps first`);
  await StorageBackend.deleteOne({ name });
  await forgetSource('storage', name);
  await audit(req.user.email, 'storage.delete', req.params.name);
  res.json({ ok: true });
});

r.post('/storage/:name/check', async (req, res) => {
  res.json(await checkBackend(req.params.name));
});

/**
 * One storage backend in detail: settings (secrets hidden), health, its role (the platform's run work area,
 * flows writing their runs there, flows whose steps read or write it), disk space (posix) and run files on it.
 */
r.get('/storage/:name/details', async (req, res) => {
  const b = await StorageBackend.findOne({ name: req.params.name }).lean();
  if (!b) throw new HttpError(404, `storage backend "${req.params.name}" not found`);
  const name = b.name;
  // flows that use it: as work storage, or in a step parameter (list_files, publish_files, ...)
  const { workFlows, stepFlows } = await backendFlows(name);
  // disk space: posix backends (as the API sees the path)
  let disk = null;
  if (b.kind !== 's3' && b.posix?.path) {
    try {
      const st = await fsp.statfs(b.posix.path);
      disk = { total: st.blocks * st.bsize, free: st.bavail * st.bsize, used: (st.blocks - st.bfree) * st.bsize };
    } catch (e) {
      disk = { error: `not visible to the API (${e.code || e.message})` };
    }
  }
  // run files on it, per flow
  const runs = await Run.find({ run_root: { $regex: `^idfp://${escapeRegex(name)}/` } }).select('flow_id flow_name storage files_removed_at freed').lean();
  const flows = {};
  let bytes = 0; let files = 0; let measured = 0; let removed = 0;
  for (const r2 of runs) {
    if (r2.files_removed_at) { removed += 1; continue; }
    if (!r2.storage) continue;
    measured += 1; bytes += r2.storage.bytes; files += r2.storage.files;
    const f = (flows[r2.flow_id] ||= { flow_id: r2.flow_id, flow_name: r2.flow_name, runs: 0, bytes: 0, largest: null });
    f.runs += 1; f.bytes += r2.storage.bytes;
    if (!f.largest || r2.storage.bytes > f.largest.bytes) f.largest = { run_id: r2._id, bytes: r2.storage.bytes };
  }
  res.json({
    backend: redact(b),
    default_work_storage: await defaultWorkStorage() === name, // the admin setting, as runs use it
    work_flows: workFlows,
    step_flows: stepFlows,
    disk,
    runs: { total: runs.length, measured, files_deleted: removed, bytes, files, flows: Object.values(flows).sort((x, y) => y.bytes - x.bytes) },
  });
});

/** Everything on a backend, measured now (the background measurement does the same every few hours): total size and
 * files, the biggest top-level folders, disk capacity (posix). Can take a while on big backends. */
r.get('/storage/:name/measure', requireRole('admin'), async (req, res) => {
  const u = await measureBackend(req.params.name);
  if (!u) throw new HttpError(404, `storage backend "${req.params.name}" not found`);
  res.json(u);
});

/** Latency history of a backend: its health checks of the last `hours` (default 24, at most a week). */
r.get('/storage/:name/metrics', async (req, res) => {
  res.json(await latencyHistory(req.params.name, Math.min(Math.max(Number(req.query.hours) || 24, 1), 168)));
});

r.get('/storage/:name/browse', async (req, res) => {
  const st = await Storage.load();
  res.json(await st.browse(makeUri(req.params.name, cleanPath(req.query.prefix, 'prefix')), Math.min(Number(req.query.limit || 5000), 20000)));
});

// ---------------------------------------------------------------- uploads and file management (Storage → Browse)
/** A path inside a backend from the browser: no "..", no leading or trailing slashes. */
function cleanPath(p, what = 'path') {
  const s = String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (s.split('/').some((x) => x === '..' || x === '.')) throw new HttpError(400, `invalid ${what}`);
  return s;
}

/**
 * Upload one file: PUT /storage/:name/files?path=folder/file.pdf with the bytes as the body (streamed to the
 * backend, never held in memory). Engineers and admins; at most the admin's size limit; replaces a file with the
 * same name only with ?replace=1.
 */
r.put('/storage/:name/files', requireRole('engineer'), async (req, res) => {
  const rel = cleanPath(req.query.path);
  if (!rel || rel.endsWith('/')) throw new HttpError(400, 'give the file\'s path, e.g. ?path=folder/file.pdf');
  const size = Number(req.get('content-length'));
  if (!Number.isFinite(size)) throw new HttpError(411, 'the upload needs a Content-Length');
  const max = (await platformSettings()).upload_max_mb * 1024 * 1024;
  if (size > max) throw new HttpError(413, `the file is larger than the upload limit (${Math.round(max / 1048576)} MB, Admin → Settings)`);
  const st = await Storage.load();
  const uri = makeUri(req.params.name, rel);
  if (String(req.query.replace) !== '1' && (await st.exists(uri))) throw new HttpError(409, `${rel} already exists`, { code: 'file.exists' });
  await st.writeStream(uri, req, size);
  await audit(req.user.email, 'storage.upload', `${req.params.name}:${rel}`, { bytes: size });
  res.json({ uri, size });
});

/** Delete one file (admins). */
r.delete('/storage/:name/files', requireRole('admin'), async (req, res) => {
  const rel = cleanPath(req.query.path);
  if (!rel) throw new HttpError(400, 'give the file\'s path');
  const st = await Storage.load();
  const uri = makeUri(req.params.name, rel);
  if (!(await st.exists(uri))) throw new HttpError(404, 'file not found');
  await st.remove(uri);
  await audit(req.user.email, 'storage.file_delete', `${req.params.name}:${rel}`);
  res.json({ ok: true });
});

/** Delete a folder and everything in it (admins): not a run's work area, see deleteFolder. */
r.delete('/storage/:name/folders', requireRole('admin'), async (req, res) => {
  const rel = cleanPath(req.query.path, 'folder name');
  if (!(await StorageBackend.exists({ name: req.params.name }))) throw new HttpError(404, 'storage not found');
  res.json(await deleteFolder(req.params.name, rel, req.user.email));
});

/** Create a folder (admins and engineers; on S3 it exists once a file is in it). */
r.post('/storage/:name/folders', requireRole('engineer'), async (req, res) => {
  const rel = cleanPath(req.body?.path, 'folder name');
  if (!rel) throw new HttpError(400, 'give the folder\'s name');
  const st = await Storage.load();
  await st.mkdir(makeUri(req.params.name, rel));
  await audit(req.user.email, 'storage.folder_create', `${req.params.name}:${rel}`);
  res.json({ ok: true, path: rel });
});

/** First bytes of an output for the UI (text as text, binary summarised, database partitions as rows). */
r.get('/preview', async (req, res) => {
  const uri = String(req.query.uri || '');
  if (uri.startsWith('mongo://') || uri.startsWith('ds://')) {
    const r = await runOnDatasource('read-uri', null, { uri, limit: 20, max_bytes: Math.min(Number(req.query.max_bytes || 65536), 1024 * 1024) });
    if (r.error) throw new HttpError(502, r.error);
    return res.json(r);
  }
  const max = Math.min(Number(req.query.max_bytes || 65536), 1024 * 1024);
  const { data, truncated } = await (await Storage.load()).readHead(uri, max);
  const text = data.toString('utf8');
  if (text.includes('�') || data.includes(0)) return res.json({ kind: 'binary', bytes: data.length, truncated });
  res.json({ kind: 'text', text, truncated });
});

/** Download a stored file (streamed: any size). Needs the Authorization header; the UI uses /download-link instead. */
r.get('/download', async (req, res) => {
  await sendFile(res, { uri: String(req.query.uri || '') });
});

/**
 * A short-lived link the browser can open directly (a plain link cannot send the session token), so the file streams
 * to disk instead of through page memory. Body: {uri} (storage) or {datasource, path} (a file data source).
 */
r.post('/download-link', async (req, res) => {
  const { uri, datasource, path: p } = req.body || {};
  let target;
  if (datasource) {
    const ds = await findDs(datasource);
    if (!(await catalog()).find((c) => c.kind === ds.connector)?.capabilities?.includes('files')) throw new HttpError(400, 'this data source has no files');
    target = { ds: datasource, path: String(p || '') };
    await audit(req.user.email, 'datasource.download', datasource, { path: target.path });
  } else {
    if (!String(uri || '').startsWith('idfp://')) throw new HttpError(400, 'uri must be idfp://<backend>/<path>');
    if (!(await (await Storage.load()).exists(uri))) throw new HttpError(404, 'file not found (it may have been cleaned up)');
    target = { uri };
  }
  const t = jwt.sign({ ...target, sub: req.user.email }, config.jwtSecret, { expiresIn: 120, audience: 'idfp-download' });
  res.json({ url: `/api/v1/files/download?t=${encodeURIComponent(t)}` });
});

async function sendFile(res, target) {
  const name = (target.uri || target.path || 'download').split('/').filter(Boolean).pop() || 'download';
  let body;
  let size;
  if (target.ds) {
    body = await datasourceDownload({ cfg: await findDs(target.ds), path: target.path, storage: (await Storage.load()).backends });
  } else {
    ({ body, size } = await (await Storage.load()).stream(target.uri));
  }
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`).type('application/octet-stream');
  if (size != null) res.set('Content-Length', String(size));
  await pipeline(body, res);
}

/** Public: opened by the browser with a link from /download-link (the token is the authorization). */
export const publicFiles = Router();
publicFiles.get('/files/download', async (req, res) => {
  let target;
  try {
    target = jwt.verify(String(req.query.t || ''), config.jwtSecret, { audience: 'idfp-download' });
  } catch {
    throw new HttpError(401, 'the download link has expired: start the download again');
  }
  await sendFile(res, target);
});

// ---------------------------------------------------------------- data sources
// Each connector declares its own fields (sections, secrets, conditions); see runtime/idfp/connectors.
async function dsDoc(body, old = null) {
  const name = checkName(body.name, 'Data source name', '/'); // used in ds://<data source>?p=...
  if (!body.connector) throw new HttpError(400, 'choose a connector');
  const settings = await cleanSettings(body.connector, mergeMasked(body.settings, old?.connector === body.connector ? openDatasource(old).settings : null));
  const max = Number(body.limits?.max_connections ?? 8);
  return {
    name, connector: body.connector, settings, label: body.label || '',
    limits: { max_connections: Number.isFinite(max) && max > 0 ? max : 8 }, projects: body.projects || ['*'], updated_at: new Date(),
  };
}

async function findDs(name) {
  const ds = await DataSource.findOne({ name }).lean();
  if (!ds) throw new HttpError(404, 'data source not found');
  const { _id, health, ...cfg } = ds;
  return openDatasource(cfg);
}

/** Settings being edited in the form (not saved yet): masked secrets come from the saved data source. */
async function draftDs(body) {
  const old = body.original ? await DataSource.findOne({ name: body.original }).lean() : null;
  return {
    name: body.name || old?.name || 'draft', connector: body.connector, label: body.label || '',
    settings: mergeMasked(body.settings, old?.connector === body.connector ? openDatasource(old).settings : null), limits: body.limits || {},
  };
}

r.get('/connectors', async (req, res) => res.json(await catalog()));
r.get('/datasources', async (req, res) => {
  await catalog(); // secret keys per connector
  res.json((await DataSource.find({}).sort({ name: 1 }).lean()).map(redactDatasource));
});

r.post('/datasources', requireRole('admin'), async (req, res) => {
  const doc = await dsDoc(req.body || {});
  if (await DataSource.exists({ name: doc.name })) throw new HttpError(409, `a data source named "${doc.name}" already exists`);
  await DataSource.collection.insertOne({ ...sealDatasource(doc), created_at: new Date() });
  await audit(req.user.email, 'datasource.create', doc.name);
  await scanAfterSave('datasource', doc.name, req.user.email); // in the background: its tables show in a while
  res.json(redactDatasource(doc));
});

r.put('/datasources/:name', requireRole('admin'), async (req, res) => {
  const old = await DataSource.findOne({ name: req.params.name }).lean();
  if (!old) throw new HttpError(404, 'not found');
  const doc = await dsDoc({ ...req.body, name: req.params.name }, old);
  await DataSource.collection.updateOne({ name: req.params.name }, { $set: sealDatasource(doc) });
  await audit(req.user.email, 'datasource.update', req.params.name);
  await scanAfterSave('datasource', req.params.name, req.user.email);
  res.json(redactDatasource(await DataSource.findOne({ name: req.params.name }).lean()));
});

r.delete('/datasources/:name', requireRole('admin'), async (req, res) => {
  const users = await usageOf({ datasource: req.params.name });
  if (users.length) throw inUse(`data source "${req.params.name}"`, users);
  await DataSource.deleteOne({ name: req.params.name });
  await forgetSource('datasource', req.params.name);
  await audit(req.user.email, 'datasource.delete', req.params.name);
  res.json({ ok: true });
});

/** Admins may see the secret settings (connection string, passwords, keys); every look is audited. */
r.get('/datasources/:name/reveal', requireRole('admin'), async (req, res) => {
  const ds = await findDs(req.params.name);
  const c = (await catalog()).find((x) => x.kind === ds.connector);
  const keys = c ? c.secret_keys : Object.keys(ds.settings || {});
  await audit(req.user.email, 'datasource.reveal', req.params.name);
  res.json({ settings: Object.fromEntries(keys.filter((k) => ds.settings?.[k] != null).map((k) => [k, ds.settings[k]])) });
});

r.post('/datasources/:name/test', async (req, res) => {
  const result = await ping(await findDs(req.params.name));
  await DataSource.collection.updateOne({ name: req.params.name }, { $set: { health: { ...result, checked_at: new Date() } } });
  res.json(result);
});

r.get('/datasources/:name/browse', async (req, res) => {
  res.json(await runOnDatasource('browse', await findDs(req.params.name), { path: String(req.query.path || '') }));
});

/** First rows (or files) of a read: {target, query, filter, path, columns, ...} as a flow step would use them. */
/**
 * Upload one file into a file data source (Data sources → Explore): PUT /datasources/:name/files?path=folder/file.csv
 * with the bytes as the body, streamed through the connector. Engineers and admins; the admin's size limit;
 * ?replace=1 to replace a file with the same name.
 */
r.put('/datasources/:name/files', requireRole('engineer'), async (req, res) => {
  const rel = cleanPath(req.query.path);
  if (!rel) throw new HttpError(400, 'give the file path, e.g. ?path=folder/file.csv');
  const size = Number(req.get('content-length'));
  if (!Number.isFinite(size)) throw new HttpError(411, 'the upload needs a Content-Length');
  const max = (await platformSettings()).upload_max_mb * 1024 * 1024;
  if (size > max) throw new HttpError(413, `the file is larger than the upload limit (${Math.round(max / 1048576)} MB, Admin → Settings)`);
  const ds = await findDs(req.params.name);
  if (!(await catalog()).find((c) => c.kind === ds.connector)?.capabilities?.includes('upload')) throw new HttpError(400, 'this data source cannot receive files');
  const out = await datasourceUpload({ cfg: ds, path: rel, replace: String(req.query.replace) === '1', storage: (await Storage.load()).backends }, req);
  await audit(req.user.email, 'datasource.upload', `${req.params.name}:${rel}`, { bytes: out.bytes ?? size });
  res.json({ path: rel, size: out.bytes ?? size });
});

r.post('/datasources/:name/preview', async (req, res) => {
  const { limit = 20, ...spec } = req.body || {};
  res.json(await runOnDatasource('preview', await findDs(req.params.name), { spec, limit: Math.min(Number(limit) || 20, 200) }));
});

// the same, for settings still being edited in the form
r.post('/datasources-draft/test', requireRole('admin'), async (req, res) => {
  const cfg = await draftDs(req.body || {});
  const r2 = await runOnDatasource('test', cfg);
  res.json(r2.error ? { state: 'down', ...r2 } : r2);
});

r.post('/datasources-draft/browse', requireRole('admin'), async (req, res) => {
  res.json(await runOnDatasource('browse', await draftDs(req.body || {}), { path: String(req.body?.path || '') }));
});

r.get('/audit', requireRole('admin'), async (req, res) => {
  res.json(await col('audit').find({}, { projection: { _id: 0 } }).sort({ ts: -1 }).limit(Number(req.query.limit || 200)).toArray());
});

export default r;

import { Router } from 'express';
import { col } from '../config/db.js';
import { assertCanEdit, requireRole } from '../middleware/auth.js';
import { audit, Flow, FlowVersion, Run } from '../models/index.js';
import { escapeRegex, HttpError } from '../utils/util.js';
import { launch } from '../services/launcher.js';
import { retryFailed, summary } from '../services/ledger.js';
import { langOf, translate } from '../utils/i18n.js';
import { assetItems, cancelRun, deleteRunFiles, measureRun, measureUnmeasured, pauseRun, resumeRun, runUsage } from '../services/runs.js';

const r = Router();
const ACTIVE = ['running', 'pausing', 'queued'];

/** Pausing, resuming, cancelling and retrying a run is running its flow: owner or admin only. */
async function controlledRun(req) {
  const run = await Run.findById(req.params.id).lean();
  if (!run) throw new HttpError(404, 'run not found');
  const flow = await Flow.findById(run.flow_id).select('name owner editors').lean();
  assertCanEdit(req.user, flow || {}, `flow "${run.flow_name}"`, 'control runs of');
  return run;
}

/** Delete a run's files (its history stays): the flow's owner or an admin. */
r.post('/runs/:id/files/delete', requireRole('engineer'), async (req, res) => {
  const run = await controlledRun(req);
  res.json(await deleteRunFiles(run._id, req.user.email));
});

/** Space used by run files, per storage backend and per flow; ?measure=1 also measures older runs (background). */
r.get('/storage-usage', async (req, res) => {
  const started = req.query.measure ? await measureUnmeasured() : 0;
  res.json({ ...(await runUsage()), measuring: started });
});

const RUN_SORTS = { _id: '_id', flow: 'flow_name', status: 'status', trigger: 'trigger', created: 'created_at', duration: 'finished_at', size: 'storage.bytes' };

/**
 * Runs, newest first. With `page` the answer is one page for the runs table:
 * {total, rows, facets: {status: {name: n}, flow: {...}, trigger: {...}}}, filtered by q (run id or flow name),
 * status, flow and trigger and sorted by `sort` (see RUN_SORTS) and `dir` (1 | -1). Without `page`: a plain list (limit).
 */
r.get('/runs', async (req, res) => {
  // the hidden system flows' runs (content search indexing) only when asked for (?system=1, or by their flow);
  // a dataset's Search tab lists its own indexing runs
  const q = req.query.system === '1' || req.query.flow_id || req.query.flow ? {} : { system: { $ne: true } };
  if (req.query.flow_id) q.flow_id = String(req.query.flow_id);
  if (req.query.status) q.status = String(req.query.status);
  if (req.query.page === undefined) {
    const runs = await Run.find(q).select('-lock').sort({ created_at: -1 }).limit(Math.min(Number(req.query.limit || 100), 1000)).lean();
    for (const run of runs) if (ACTIVE.includes(run.status) || !run.summary) run.summary = await summary(run._id);
    return res.json(runs);
  }
  if (req.query.flow) q.flow_name = String(req.query.flow);
  if (req.query.trigger) q.trigger = String(req.query.trigger);
  if (req.query.q) {
    const rx = { $regex: escapeRegex(String(req.query.q).trim()), $options: 'i' };
    q.$or = [{ _id: rx }, { flow_name: rx }];
  }
  const size = Math.min(Math.max(Number(req.query.size) || 25, 1), 500);
  const page = Math.max(Number(req.query.page) || 0, 0);
  const field = RUN_SORTS[req.query.sort] || 'created_at';
  const dir = Number(req.query.dir) === 1 ? 1 : -1;
  const [total, rows, ...facets] = await Promise.all([
    Run.countDocuments(q),
    Run.find(q).select('-lock').sort({ [field]: dir, _id: dir }).skip(page * size).limit(size).lean(),
    ...['status', 'flow_name', 'trigger'].map((f) => Run.aggregate([...(q.system ? [{ $match: { system: { $ne: true } } }] : []), { $group: { _id: `$${f}`, n: { $sum: 1 } } }])),
  ]);
  for (const run of rows) if (ACTIVE.includes(run.status) || !run.summary) run.summary = await summary(run._id);
  const asMap = (list) => Object.fromEntries(list.filter((x) => x._id != null && x._id !== '').map((x) => [x._id, x.n]));
  res.json({ total, rows, facets: { status: asMap(facets[0]), flow: asMap(facets[1]), trigger: asMap(facets[2]) } });
});

r.get('/runs/:id', async (req, res) => {
  const run = await Run.findById(req.params.id).lean();
  if (!run) throw new HttpError(404, 'run not found');
  run.summary = await summary(run._id);
  if (run.error) run.error = translate(run.error, langOf(req.get('accept-language'))); // the reader's language
  if (run.warning?.text) run.warning.text = translate(run.warning.text, langOf(req.get('accept-language')));
  // the flow exactly as this run ran it (its snapshot; runs older than snapshots: their version)
  const snap = run.snapshot_id ? await col('flow_snapshots').findOne({ _id: run.snapshot_id }) : null;
  const fv = snap ? null : await FlowVersion.findById(run.flow_version_id).select('spec layout version').lean();
  run.flow_spec = snap?.spec ?? fv?.spec ?? null;
  run.flow_layout = snap?.layout ?? fv?.layout ?? null;
  const flow = await Flow.findById(run.flow_id).select('latest_version owner editors').lean();
  run.current_version = flow?.latest_version ?? null;
  run.flow_owner = flow?.owner ?? null;
  run.flow_editors = flow?.editors || [];
  // older runs have no size yet: measure in the background (shown on the next refresh)
  if (!run.storage && !run.files_removed_at && ['succeeded', 'failed', 'cancelled', 'paused'].includes(run.status)) measureRun(run._id).catch(() => {});
  res.json(run);
});

r.post('/runs/:id/pause', requireRole('engineer'), async (req, res) => {
  await controlledRun(req);
  await pauseRun(req.params.id);
  await audit(req.user.email, 'run.pause', req.params.id);
  res.json({ ok: true });
});

r.post('/runs/:id/resume', requireRole('engineer'), async (req, res) => {
  await controlledRun(req);
  await resumeRun(req.params.id);
  await launch(req.params.id);
  await audit(req.user.email, 'run.resume', req.params.id);
  res.json({ ok: true });
});

r.post('/runs/:id/cancel', requireRole('engineer'), async (req, res) => {
  await controlledRun(req);
  await cancelRun(req.params.id);
  await audit(req.user.email, 'run.cancel', req.params.id);
  res.json({ ok: true });
});

r.post('/runs/:id/retry-failed', requireRole('engineer'), async (req, res) => {
  const run = await controlledRun(req);
  if (ACTIVE.includes(run.status)) throw new HttpError(400, 'retry failed items after the run has stopped');
  const n = await retryFailed(run._id, req.body?.step);
  await Run.collection.updateOne({ _id: run._id }, { $set: { status: 'queued', pause_requested: false, error: null } });
  await launch(run._id);
  await audit(req.user.email, 'run.retry_failed', run._id, n);
  res.json({ retried: n });
});

r.get('/runs/:id/items', async (req, res) => {
  const flt = { run_id: req.params.id };
  if (req.query.step) flt.step_id = String(req.query.step);
  if (req.query.status) flt.status = String(req.query.status);
  if (req.query.q) flt.key = { $regex: escapeRegex(String(req.query.q)), $options: 'i' };
  const limit = Math.min(Number(req.query.limit || 100), 1000);
  const total = await col('work_items').countDocuments(flt);
  const by = { step: 'step_id', key: 'key', status: 'status', tries: 'attempts' }[req.query.sort];
  const dir = Number(req.query.dir) === -1 ? -1 : 1;
  const order = by ? { [by]: dir, step_id: 1, key: 1 } : { step_id: 1, key: 1 };
  const list = await col('work_items').find(flt, { projection: { _id: 0 } }).sort(order).skip(Number(req.query.skip || 0)).limit(limit).toArray();
  res.json({ total, items: list });
});

/** One item plus its lineage: the chain of upstream items that produced it. */
r.get('/runs/:id/item', async (req, res) => {
  const runId = req.params.id;
  const { step, key } = req.query;
  const wi = col('work_items');
  const item = await wi.findOne({ run_id: runId, step_id: step, key }, { projection: { _id: 0 } });
  if (!item) throw new HttpError(404, 'item not found');
  const chain = [];
  const visited = new Set([`${step}|${key}`]);
  let cur = item;
  while (cur?.src && chain.length < 50) {
    const src = cur.src;
    let nxt = null;
    if (Array.isArray(src.step) && src.key) nxt = await wi.findOne({ run_id: runId, step_id: src.step[0], key: src.key }, { projection: { _id: 0 } });
    else if (src.key) nxt = await wi.findOne({ run_id: runId, step_id: src.step, key: src.key }, { projection: { _id: 0 } });
    else if (src.group) nxt = await wi.findOne({ run_id: runId, step_id: src.step, parent: src.group }, { projection: { _id: 0 } });
    if (!nxt || visited.has(`${nxt.step_id}|${nxt.key}`)) break;
    visited.add(`${nxt.step_id}|${nxt.key}`);
    chain.push(nxt);
    cur = nxt;
  }
  res.json({ item, lineage: chain });
});

r.get('/runs/:id/logs', async (req, res) => {
  res.json(await col('run_logs').find({ run_id: req.params.id }, { projection: { _id: 0 } }).sort({ ts: -1 }).limit(Number(req.query.limit || 500)).toArray());
});

// ---------------------------------------------------------------- data assets
r.get('/assets', async (req, res) => res.json(await col('assets').find({ deleted: { $ne: true } }).sort({ name: 1 }).toArray()));

r.get('/assets/:name', async (req, res) => {
  const a = await col('assets').findOne({ name: req.params.name });
  if (!a) throw new HttpError(404, 'not found');
  a.versions = await col('asset_versions').find({ asset: req.params.name }).sort({ version: -1 }).toArray();
  res.json(a);
});

r.get('/assets/:name/versions/:version/items', async (req, res) => {
  res.json(await assetItems(req.params.name, req.params.version, req.query.skip || 0, Math.min(Number(req.query.limit || 100), 1000), req.query.q, req.query.dir));
});

export default r;

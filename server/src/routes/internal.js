/** Internal API for run drivers and workers (Python runtime). Authenticated with X-IDFP-Token. */
import { Router } from 'express';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { Run } from '../models/index.js';
import * as ledger from '../services/ledger.js';
import { packageBytes } from '../services/registry.js';
import { addLogs, assetItems, finishRun, runContext, setRunStatus } from '../services/runs.js';
import { HttpError, sha256 } from '../utils/util.js';

const r = Router();
const lease = () => config.leaseSeconds;

r.get('/runs/:id/context', async (req, res) => {
  // only with the key the launcher gave this launch's driver: code in another run knows the worker token, but must
  // not get this run's data source secrets. The key works for 2 minutes after its first use (a driver whose answer
  // got lost may ask again); a relaunch makes a new one
  const key = req.get('x-idfp-run-key');
  const now = new Date();
  const run = key ? await Run.collection.findOneAndUpdate(
    { _id: req.params.id, context_key: sha256(key), $or: [{ context_key_used_at: null }, { context_key_used_at: { $gt: new Date(now - 120_000) } }] },
    [{ $set: { context_key_used_at: { $ifNull: ['$context_key_used_at', now] } } }]) : null;
  if (!run) throw new HttpError(403, 'the run context was already handed out (or the key is wrong): start the run again');
  res.json(await runContext(req.params.id));
});
/** One call in progress per key: a driver that timed out waiting (and calls again) joins it instead of starting the
 *  same heavy work twice (a heartbeat seals large aggregates; /finish has its own guard in finishRun). */
const inProgress = new Map();
function once(key, fn) {
  if (!inProgress.has(key)) inProgress.set(key, fn().finally(() => inProgress.delete(key)));
  return inProgress.get(key);
}

r.post('/runs/:id/heartbeat', async (req, res) => {
  res.json(await once(`hb|${req.params.id}|${req.body.worker}`, () => ledger.heartbeat(req.params.id, req.body.worker, lease())));
});
r.post('/runs/:id/steps/:step/claim', async (req, res) => {
  res.json(await ledger.claim(req.params.id, req.params.step, Number(req.body.n || 8), req.body.worker, lease()));
});
r.post('/runs/:id/steps/:step/report', async (req, res) => {
  res.json(await ledger.report(req.params.id, req.params.step, req.body.worker, req.body.results || []));
});
r.post('/runs/:id/steps/:step/source-items', async (req, res) => {
  res.json({ added: await ledger.addSourceItems(req.params.id, req.params.step, req.body.items || []) });
});
r.post('/runs/:id/steps/:step/listed', async (req, res) => {
  await ledger.markListed(req.params.id, req.params.step);
  res.json({ ok: true });
});
r.post('/runs/:id/release', async (req, res) => res.json({ released: await ledger.release(req.params.id, req.body.worker) }));
r.post('/runs/:id/status', async (req, res) => {
  await setRunStatus(req.params.id, req.body.status, req.body.error);
  res.json({ ok: true });
});
r.post('/runs/:id/finish', async (req, res) => res.json(await finishRun(req.params.id, req.body?.worker ?? null)));
r.post('/runs/:id/logs', async (req, res) => {
  await addLogs(req.params.id, req.body.entries);
  res.json({ ok: true });
});
r.get('/runs/:id/steps/:step/members', async (req, res) => {
  res.json(await ledger.aggregateMembers(req.params.id, req.params.step, String(req.query.group ?? ''), req.query.after, req.query.limit));
});
// lookup match all: the lookup side of a step, a page at a time (each worker loads it once)
r.get('/runs/:id/steps/:step/lookup', async (req, res) => {
  res.json(await ledger.lookupItems(req.params.id, req.params.step, req.query.after, req.query.limit));
});
r.get('/packages/:sha', async (req, res) => res.type('application/zip').send(await packageBytes(req.params.sha)));
r.get('/assets/:name/versions/:version/items', async (req, res) => {
  const got = await assetItems(req.params.name, req.params.version, req.query.skip || 0, Number(req.query.limit || 1000));
  // lineage: which run (and step) read which asset version ('latest' resolved), once per run
  if (req.query.run) {
    await col('asset_reads').updateOne({ asset: got.asset, version: got.version, run_id: String(req.query.run), step_id: String(req.query.step || '') },
      { $setOnInsert: { at: new Date() } }, { upsert: true });
  }
  res.json(got);
});

export default r;

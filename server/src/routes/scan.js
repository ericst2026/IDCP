/**
 * Data source scans and found tables (plans/metadata-and-search.md, stage 2; services/scan.js).
 *
 *   GET  /scan/:type/:name            the Tables tab of a data source (type datasource) or storage backend (storage):
 *                                     settings, next scheduled scan, the running and last scans, every found table
 *   PUT  /scan/:type/:name/settings   admins: {enabled, cron, include, exclude, depth}
 *   POST /scan/:type/:name/run        Scan now (engineers and admins allowed on the data source) → 202 {job}
 *   GET  /scan/:type/:name/jobs       the latest scans
 *   GET  /found-tables/:id            one found table in full (columns, keys, comments, indexes)
 *   POST /found-tables/:id/dataset    Add as dataset, or the first edit: {description, tags, columns} → 201 {urn}
 *
 * Everyone signed in sees what scans found (metadata); an admin keeps tables out with the exclude patterns.
 */
import { Router } from 'express';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { assertMayUseDatasources } from '../services/connectors.js';
import { addFoundAsDataset, foundTable, saveScanSettings, scanSourceOf, SOURCE_TYPES, startScan, tablesOf } from '../services/scan.js';

const r = Router();

const typeOf = (req) => {
  if (!SOURCE_TYPES.includes(req.params.type)) throw new HttpError(400, 'scans are of a data source or a storage backend');
  return req.params.type;
};

r.get('/scan/:type/:name', async (req, res) => res.json(await tablesOf(typeOf(req), req.params.name, req.user)));

r.put('/scan/:type/:name/settings', requireRole('admin'), async (req, res) => {
  const type = typeOf(req);
  const out = await saveScanSettings(type, req.params.name, req.body || {}, req.user.email);
  await audit(req.user.email, 'scan.settings', `${type}:${req.params.name}`, { enabled: out.settings.enabled, cron: out.settings.cron, include: out.settings.include.length, exclude: out.settings.exclude.length });
  res.json(out);
});

r.post('/scan/:type/:name/run', requireRole('engineer'), async (req, res) => {
  const type = typeOf(req);
  await scanSourceOf(type, req.params.name);
  if (type === 'datasource') await assertMayUseDatasources(new Set([req.params.name]), req.user.role);
  const job = await startScan(type, req.params.name, { trigger: 'manual', user: req.user.email });
  await audit(req.user.email, 'scan.run', `${type}:${req.params.name}`, { job: job._id });
  res.status(202).json(job);
});

r.get('/scan/:type/:name/jobs', async (req, res) => {
  res.json(await col('scan_jobs').find({ type: typeOf(req), name: req.params.name }).sort({ started_at: -1 }).limit(20).toArray());
});

r.get('/found-tables/:id', async (req, res) => res.json(await foundTable(req.params.id, req.user)));

r.post('/found-tables/:id/dataset', requireRole('engineer'), async (req, res) => {
  const b = req.body || {};
  const urn = await addFoundAsDataset(req.params.id, req.user, b);
  await audit(req.user.email, 'dataset.add', urn, { from: 'scan', fields: Object.keys(b) });
  res.status(201).json({ urn });
});

export default r;

/**
 * Content search (plans/metadata-and-search.md, sections 3 to 6): searching the rows and text inside datasets.
 * See services/contentIndex.js for how indexing runs and who may do what.
 *
 *   GET    /datasets/:urn/content            settings, columns, the index's state, recent indexing jobs, may_manage, may_search
 *   POST   /datasets/:urn/content/estimate   before turning it on: rows or files, columns, index size, time of the first run
 *   PUT    /datasets/:urn/content            {enabled, columns: null | [names], updated, deleted}
 *   POST   /datasets/:urn/content/reindex    a full indexing now (queued)
 *   GET    /datasets/:urn/content/search     ?q= &column= &filters=<JSON [{column, gte, lte, value}]> &from= &size=
 *   GET    /datasets/:urn/content/row        ?row=  a row's values (a passage links to its row)
 *   GET    /search/content/datasets          the searchable datasets this person may search (the Contents tab)
 *   GET    /search/content                   ?q= &datasets=urn,urn | * &column= &filters= &from= &size=
 *   GET    /admin/search/content             every searchable dataset with its index's size (Admin → Settings → Search)
 *   DELETE /admin/search/content/:urn        turn one off (its index is dropped)
 *   POST   /admin/search/content/check       the check for changes made outside IDCP, now
 *
 * Searches answer {available: false, note: not_configured | unavailable} when the search node is not set up or not
 * reachable (content search has no fallback; metadata search keeps its MongoDB one).
 */
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { col } from '../config/db.js';
import { adminList, checkNow, contentInfo, contentJobs, dropContent, estimate, reindex, rowOf, searchableFor, searchDataset, searchMany, setContent } from '../services/contentIndex.js';

const r = Router();

const page = (q) => ({ from: Math.max(0, Math.min(Number(q.from) || 0, 10_000)), size: Math.max(1, Math.min(Number(q.size) || 20, 100)) });
function filtersOf(v) {
  if (!v) return [];
  try {
    const list = JSON.parse(String(v));
    if (!Array.isArray(list)) throw new Error();
    return list.filter((f) => f && typeof f === 'object' && f.column).map((f) => ({ column: String(f.column), gte: f.gte, lte: f.lte, value: f.value }));
  } catch {
    throw new HttpError(400, 'filters must be a JSON list of {column, gte, lte, value}');
  }
}

r.get('/datasets/:urn/content', async (req, res) => res.json(await contentInfo(req.params.urn, req.user)));

r.get('/datasets/:urn/content/jobs', async (req, res) => res.json(await contentJobs(req.params.urn, { skip: req.query.skip, limit: req.query.limit })));

r.post('/datasets/:urn/content/estimate', requireRole('engineer'), async (req, res) => res.json(await estimate(req.params.urn, req.user)));

r.put('/datasets/:urn/content', requireRole('engineer'), async (req, res) => res.json(await setContent(req.params.urn, req.user, req.body || {})));

r.post('/datasets/:urn/content/reindex', requireRole('engineer'), async (req, res) => res.status(202).json(await reindex(req.params.urn, req.user)));

r.get('/datasets/:urn/content/search', async (req, res) => {
  const q = String(req.query.q || '').slice(0, 500);
  res.json({ q, ...(await searchDataset(req.params.urn, req.user, { q, column: String(req.query.column || ''), filters: filtersOf(req.query.filters), ...page(req.query) })) });
});

r.get('/datasets/:urn/content/row', async (req, res) => {
  if (!req.query.row) throw new HttpError(400, 'which row? give row=');
  res.json(await rowOf(req.params.urn, req.user, String(req.query.row)));
});

r.get('/search/content/datasets', async (req, res) => res.json(await searchableFor(req.user)));

r.get('/search/content', async (req, res) => {
  const q = String(req.query.q || '').slice(0, 500);
  const datasets = String(req.query.datasets || '*').split(',').map((x) => x.trim()).filter(Boolean);
  res.json({ q, ...(await searchMany(req.user, { q, datasets: datasets.length ? datasets : ['*'], column: String(req.query.column || ''), filters: filtersOf(req.query.filters), ...page(req.query) })) });
});

r.get('/admin/search/content', requireRole('admin'), async (req, res) => res.json(await adminList()));

r.delete('/admin/search/content/:urn', requireRole('admin'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn }, { projection: { search: 1 } });
  if (!d?.search?.enabled) throw new HttpError(404, 'this dataset is not searchable');
  await dropContent(req.params.urn, req.user.email);
  await audit(req.user.email, 'dataset.content_off', req.params.urn, { by: 'admin settings' });
  res.json({ ok: true });
});

r.post('/admin/search/content/check', requireRole('admin'), async (req, res) => {
  const out = await checkNow();
  await audit(req.user.email, 'search.content_check', 'content search', { checked: out.checked, changed: out.changed.length });
  res.json(out);
});

export default r;

/**
 * Search (plans/metadata-and-search.md).
 *
 *   GET /search        the top bar: a few results per kind, as you type. Datasets, found tables (in data sources, not
 *                      registered yet), flows, operators, check rules and docs come from the metadata index on the
 *                      search node; runs (by id), data sources, storage and exported datasets from MongoDB, as before.
 *   GET /search/meta   the Search page: hits with highlights and matched columns, filter counts, counts per type.
 *   GET  /admin/search            the search node's status (Admin → Settings → Search)
 *   POST /admin/search/rebuild    Rebuild index: fill a new index from MongoDB and switch to it
 *
 * Without a search node (not set up, down, or filling its first index), both searches run on MongoDB: every word must
 * appear (any order, any case), as in the data tables. The answer says which: engine 'elasticsearch' | 'mongo', and
 * for mongo a note: not_configured | unavailable | building.
 */
import { Router } from 'express';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { escapeRegex, HttpError } from '../utils/util.js';
import { readable } from './docs.js';
import { engineState, FACETS, HL, linkOf, markDown, metaSearch, SearchDown, searchStatus, startRebuild, topSearch } from '../services/searchIndex.js';
import { mongoMetaSearch } from '../services/searchMongo.js';
import { buildDocs, TYPES } from '../services/searchDocs.js';

const r = Router();

/** Mongo filter: every word appears in one of the fields. */
const allWords = (words, fields) => ({ $and: words.map((w) => ({ $or: fields.map((f) => ({ [f]: { $regex: escapeRegex(w), $options: 'i' } })) })) });

/** A short piece of text around the first word, for doc results. */
function snippet(text, word) {
  const t = String(text || '').replace(/[#*`>|_\[\]()-]+/g, ' ').replace(/\s+/g, ' ');
  const i = t.toLowerCase().indexOf(word.toLowerCase());
  if (i < 0) return t.slice(0, 120);
  return `${i > 40 ? '…' : ''}${t.slice(Math.max(0, i - 40), i + 80)}…`;
}

const unmark = (s) => String(s || '').replaceAll(HL[0], '').replaceAll(HL[1], '');
const firstLine = (s) => String(s || '').split('\n')[0].slice(0, 80);
const datasetDetail = (d) => [d.kind, ...(d.tags || []).map((x) => `#${x}`), firstLine(d.description)].filter(Boolean).join(' · ');
const tableDetail = (f) => [f.source, f.schema, f.object, firstLine(f.description)].filter(Boolean).join(' · ');

/** Run the search node's search; on failure, note it down for a while and give null (the caller uses MongoDB). */
async function onNode(fn) {
  const st = await engineState();
  if (!st.ok) return { note: st.note };
  try {
    return { result: await fn() };
  } catch (e) {
    if (!(e instanceof SearchDown) && !e.status) throw e;
    markDown();
    console.warn(`[search] searching on MongoDB for now: ${e.message}`);
    return { note: 'unavailable' };
  }
}

r.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return res.json({ q, groups: [] });
  const n = Math.min(Number(req.query.limit) || 6, 20);
  const live = { deleted: { $ne: true } };
  const find = (name, fields, extra = {}, projection = {}) =>
    col(name).find({ ...live, ...extra, ...allWords(words, fields) }, { projection }).sort({ name: 1 }).limit(n).toArray();

  // what is not in the metadata index: always from MongoDB
  const [assets, sources, backends, runs] = await Promise.all([
    find('assets', ['name', 'flow', 'step'], {}, { name: 1, flow: 1, step: 1 }),
    find('datasources', ['name', 'label', 'connector'], {}, { name: 1, label: 1, connector: 1 }),
    find('storage_backends', ['name', 'label', 'tier'], {}, { name: 1, label: 1, tier: 1, kind: 1 }),
    // runs by id (r00019, r00019-cd19) or by flow name
    col('runs').find({ system: { $ne: true }, $or: [{ _id: { $regex: `^${escapeRegex(words[0])}`, $options: 'i' } }, allWords(words, ['flow_name'])] },
      { projection: { flow_name: 1, status: 1, created_at: 1 } }).sort({ created_at: -1 }).limit(n).toArray(),
  ]);

  // the indexed kinds: from the search node, else from MongoDB
  const node = await onNode(() => topSearch(q, n, req.user));
  let flows; let operators; let docs; let datasets; let rules; let tables;
  if (node.result) {
    const h = node.result;
    flows = h.flow.map((f) => ({ title: f.name, detail: f.description, to: f.to }));
    operators = h.operator.map((o) => ({ title: o.name, detail: o.description, badge: o.official ? 'official' : 'custom', to: o.to }));
    rules = h.check_rule.map((x) => ({ title: x.name, detail: x.description, badge: x.official ? 'official' : 'custom', to: x.to }));
    docs = h.doc.map((d) => ({ title: d.name, detail: unmark(d.highlight.body) || d.summary, to: d.to }));
    datasets = h.dataset.map((d) => ({ title: d.name, detail: datasetDetail(d), columns: d.columns.map((c) => c.name), badge: d.gone ? 'gone' : undefined, to: d.to }));
    tables = h.table.map((f) => ({ title: f.name, detail: tableDetail(f), columns: f.columns.map((c) => c.name), to: f.to }));
  } else {
    const dsWords = words.map((w) => w.replace(/^#/, '')).filter(Boolean); // #sales: a tag (stored without the #)
    const [f, o, cr, dc, ds, ft] = await Promise.all([
      find('flows', ['name', 'description'], {}, { name: 1, description: 1 }),
      find('operators', ['name', 'description'], {}, { name: 1, description: 1, official: 1, shape: 1 }),
      col('check_rules').find(allWords(words, ['name', 'description']), { projection: { name: 1, description: 1, official: 1 } }).sort({ name: 1 }).limit(n).toArray(),
      col('docs').find({ ...readable(req.user), ...allWords(words, ['title', 'body']) }, { projection: { slug: 1, title: 1, body: 1, order: 1 } }).sort({ order: 1 }).limit(n).toArray(),
      dsWords.length ? col('datasets').find(allWords(dsWords, ['name', 'description', 'tags', '_id']), { projection: { name: 1, kind: 1, tags: 1, description: 1, gone_since: 1 } }).sort({ name: 1 }).limit(n).toArray() : [],
      col('found_tables').find(allWords(words, ['name', 'path', 'schema', 'source', 'comment', 'columns.name', 'columns.comment']), { projection: { _id: 1 } }).sort({ name: 1 }).limit(n * 3).toArray(),
    ]);
    // pages whose title has the words first
    const titleHits = (d) => words.filter((w) => d.title.toLowerCase().includes(w)).length;
    flows = f.map((x) => ({ title: x.name, detail: x.description, to: `/flows/${x._id}` }));
    operators = o.map((x) => ({ title: x.name, detail: x.description, badge: x.official ? 'official' : 'custom', to: `/operators/${encodeURIComponent(x.name)}` }));
    rules = cr.map((x) => ({ title: x.name, detail: x.description, badge: x.official ? 'official' : 'custom', to: `/check-rules/${encodeURIComponent(x._id)}` }));
    docs = dc.sort((x, y) => titleHits(y) - titleHits(x) || x.order - y.order).map((d) => ({ title: d.title, detail: snippet(d.body, words[0]), to: `/docs/${encodeURIComponent(d.slug)}` }));
    datasets = ds.map((d) => ({ title: d.name, detail: datasetDetail(d), badge: d.gone_since ? 'gone' : undefined, to: `/datasets/${d._id}` }));
    // found tables that are not datasets yet
    const fd = ft.length ? [...(await buildDocs('table', ft.map((x) => x._id))).values()].slice(0, n) : [];
    tables = fd.map((x) => ({ title: x.name, detail: tableDetail(x), to: linkOf(x) }));
  }

  const groups = [
    { kind: 'Flows', items: flows },
    { kind: 'Operators', items: operators },
    { kind: 'Exported datasets', items: assets.map((a) => ({ title: a.name, detail: a.flow ? `from ${a.flow} · ${a.step}` : '', to: `/datasets/asset:${a.name}` })) },
    { kind: 'Data sources', items: sources.map((d) => ({ title: d.name, detail: d.label || d.connector, to: '/datasources' })) },
    { kind: 'Storage', items: backends.map((b) => ({ title: b.name, detail: [b.tier, b.label].filter(Boolean).join(' · '), to: '/storage' })) },
    { kind: 'Docs', items: docs },
    { kind: 'Datasets', items: datasets },
    { kind: 'Found tables', items: tables },
    { kind: 'Check rules', items: rules },
    { kind: 'Runs', items: runs.map((x) => ({ title: x._id, detail: `${x.flow_name} · ${x.status}`, to: `/runs/${x._id}` })) },
  ].filter((g) => g.items.length);
  res.json({ q, groups, engine: node.result ? 'elasticsearch' : 'mongo', ...(node.note && { note: node.note }) });
});

/**
 * The Search page. ?q= (empty: everything, by name) &type=dataset | flow,operator,check_rule,doc (empty: all)
 * &kind= &source= &tag= &owner= &quality=pass|warn|fail|none|late|gone (filters for datasets; kind and source also
 * for found tables, type table) &from= &size= (max 100).
 * → {q, engine, note?, total, hits: [{type, id, name, ..., to, highlight: {name, path, description, body},
 *   columns: [{name, type, highlight}]}], facets: {kind|source|tag|owner|quality: [{value, count}]}, types: {dataset: n, ...}}.
 * Highlights mark the matched words with \u0002 … \u0003.
 */
r.get('/search/meta', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 300);
  const types = String(req.query.type || '').split(',').map((x) => x.trim()).filter((x) => TYPES.includes(x));
  const filters = Object.fromEntries(Object.keys(FACETS).map((k) => [k, typeof req.query[k] === 'string' ? req.query[k].trim() : '']).filter(([, v]) => v));
  const from = Math.max(0, Math.min(Number(req.query.from) || 0, 10_000));
  const size = Math.max(1, Math.min(Number(req.query.size) || 20, 100));
  const params = { q, types, filters, from, size };
  const node = await onNode(() => metaSearch(params, req.user));
  const out = node.result || await mongoMetaSearch(params, req.user);
  res.json({ q, engine: node.result ? 'elasticsearch' : 'mongo', ...(node.note && { note: node.note }), ...out });
});

r.get('/admin/search', requireRole('admin'), async (req, res) => res.json(await searchStatus()));

r.post('/admin/search/rebuild', requireRole('admin'), async (req, res) => {
  try {
    const job = await startRebuild(req.user.email);
    await audit(req.user.email, 'search.rebuild', 'metadata index');
    res.status(202).json(job);
  } catch (e) {
    if (e instanceof SearchDown) throw new HttpError(503, e.message);
    throw e;
  }
});

export default r;

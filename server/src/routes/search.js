/**
 * One search over everything (the top bar): flows, operators, data assets, data sources, storage backends, docs and
 * runs (by id). Like the data tables: every word must appear (any order, any case). A few results per kind.
 */
import { Router } from 'express';
import { col } from '../config/db.js';
import { escapeRegex } from '../utils/util.js';
import { readable } from './docs.js';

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

r.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return res.json({ q, groups: [] });
  const n = Math.min(Number(req.query.limit) || 6, 20);
  const live = { deleted: { $ne: true } };
  const find = (name, fields, extra = {}, projection = {}) =>
    col(name).find({ ...live, ...extra, ...allWords(words, fields) }, { projection }).sort({ name: 1 }).limit(n).toArray();

  // the data catalog's datasets (always on)
  const dsWords = words.map((w) => w.replace(/^#/, '')).filter(Boolean); // #sales: a tag (stored without the #)
  const [flows, operators, assets, sources, backends, docs, runs, datasets] = await Promise.all([
    find('flows', ['name', 'description'], {}, { name: 1, description: 1 }),
    find('operators', ['name', 'description'], {}, { name: 1, description: 1, official: 1, shape: 1 }),
    find('assets', ['name', 'flow', 'step'], {}, { name: 1, flow: 1, step: 1 }),
    find('datasources', ['name', 'label', 'connector'], {}, { name: 1, label: 1, connector: 1 }),
    find('storage_backends', ['name', 'label', 'tier'], {}, { name: 1, label: 1, tier: 1, kind: 1 }),
    col('docs').find({ ...readable(req.user), ...allWords(words, ['title', 'body']) }, { projection: { slug: 1, title: 1, body: 1, order: 1 } }).sort({ order: 1 }).limit(n).toArray(),
    // runs by id (r00019, r00019-cd19) or by flow name
    col('runs').find({ $or: [{ _id: { $regex: `^${escapeRegex(words[0])}`, $options: 'i' } }, allWords(words, ['flow_name'])] },
      { projection: { flow_name: 1, status: 1, created_at: 1 } }).sort({ created_at: -1 }).limit(n).toArray(),
    dsWords.length ? col('datasets').find(allWords(dsWords, ['name', 'description', 'tags', '_id']), { projection: { name: 1, kind: 1, tags: 1, description: 1 } }).sort({ name: 1 }).limit(n).toArray() : [],
  ]);

  // pages whose title has the words first
  const titleHits = (d) => words.filter((w) => d.title.toLowerCase().includes(w)).length;
  const groups = [
    { kind: 'Flows', items: flows.map((f) => ({ title: f.name, detail: f.description, to: `/flows/${f._id}` })) },
    { kind: 'Operators', items: operators.map((o) => ({ title: o.name, detail: o.description, badge: o.official ? 'official' : 'custom', to: `/operators/${encodeURIComponent(o.name)}` })) },
    { kind: 'Exported datasets', items: assets.map((a) => ({ title: a.name, detail: a.flow ? `from ${a.flow} · ${a.step}` : '', to: `/datasets/asset:${a.name}` })) },
    { kind: 'Data sources', items: sources.map((d) => ({ title: d.name, detail: d.label || d.connector, to: '/datasources' })) },
    { kind: 'Storage', items: backends.map((b) => ({ title: b.name, detail: [b.tier, b.label].filter(Boolean).join(' · '), to: '/storage' })) },
    { kind: 'Docs', items: docs.sort((x, y) => titleHits(y) - titleHits(x) || x.order - y.order).map((d) => ({ title: d.title, detail: snippet(d.body, words[0]), to: `/docs/${encodeURIComponent(d.slug)}` })) },
    { kind: 'Datasets', items: datasets.map((d) => ({ title: d.name, detail: [d.kind, ...(d.tags || []).map((x) => `#${x}`), d.description?.split(String.fromCharCode(10))[0]?.slice(0, 80)].filter(Boolean).join(' · '), to: `/datasets/${d._id}` })) },
    { kind: 'Runs', items: runs.map((x) => ({ title: x._id, detail: `${x.flow_name} · ${x.status}`, to: `/runs/${x._id}` })) },
  ].filter((g) => g.items.length);
  res.json({ q, groups });
});

export default r;

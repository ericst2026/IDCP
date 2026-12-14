/**
 * The Search page on MongoDB alone (engine: mongo): used when no search node is set up, while it is down, or while it
 * fills its first index. Simpler than the search node (every word must appear somewhere, as in the data tables; no
 * word splitting or ranking by relevance), but the same answer: the same documents (services/searchDocs.js), filters,
 * counts and matched columns.
 */
import { col } from '../config/db.js';
import { Flow, Operator } from '../models/index.js';
import { escapeRegex } from '../utils/util.js';
import { readable } from '../routes/docs.js';
import { buildDocs, TYPES } from './searchDocs.js';
import { FACETS, HL, linkOf, TABLE_FACETS } from './searchIndex.js';

const MAX = 2000; // candidates per type

const rx = (w) => ({ $regex: escapeRegex(w), $options: 'i' });
const anyField = (w, fields) => fields.map((f) => ({ [f]: rx(w) }));

/** Text with every word marked (as the search node's highlights). */
export function markWords(text, ws) {
  const t = String(text ?? '');
  if (!t || !ws.length) return null;
  const re = new RegExp(`(${ws.map(escapeRegex).join('|')})`, 'gi');
  return re.test(t) ? t.replace(re, `${HL[0]}$1${HL[1]}`) : null;
}

/** A piece of text around the first word found (≈180 characters), marked. */
function around(text, ws) {
  const t = String(text ?? '');
  const lower = t.toLowerCase();
  const i = Math.min(...ws.map((w) => lower.indexOf(w.toLowerCase())).filter((x) => x >= 0));
  if (!Number.isFinite(i)) return null;
  const from = Math.max(0, i - 60);
  return markWords(`${from ? '…' : ''}${t.slice(from, from + 180)}${from + 180 < t.length ? '…' : ''}`, ws);
}

/** Emails of the accounts whose User ID contains the word (owners are searched by User ID). */
async function ownersLike(w) {
  return (await col('users').find({ username: rx(w) }, { projection: { email: 1 } }).limit(200).toArray()).map((u) => u.email);
}

/** The datasets whose current columns include one whose name contains the word. */
async function datasetsWithColumn(w) {
  const current = (await col('datasets').find({ schema_hash: { $exists: true } }, { projection: { schema_hash: 1 } }).toArray()).map((d) => `${d._id}|${d.schema_hash}`);
  if (!current.length) return [];
  const r = await col('dataset_schemas').aggregate([
    { $match: { _id: { $in: current } } },
    { $project: { urn: 1, f: { $objectToArray: '$fields' } } },
    { $match: { 'f.k': rx(w) } },
    { $group: { _id: '$urn' } },
  ]).toArray();
  return r.map((x) => x._id);
}

const FOUND_FIELDS = ['name', 'path', 'schema', 'source', 'comment', 'columns.name', 'columns.comment', 'columns.type'];

/** The datasets whose found table (what a scan saw) has the word in a column or comment. */
async function datasetsWithFound(w) {
  const found = await col('found_tables').find({ $or: anyField(w, ['comment', 'columns.name', 'columns.comment']) }, { projection: { _id: 1, alias_urns: 1 } }).limit(MAX).toArray();
  return found.flatMap((f) => [f._id, ...(f.alias_urns || [])]);
}

/** The ids of each type where every word appears. */
async function candidates(type, ws, user) {
  const every = async (fn) => (ws.length ? { $and: await Promise.all(ws.map(fn)) } : {});
  if (type === 'dataset') {
    const q = await every(async (w) => {
      const [cols, owners, found] = await Promise.all([datasetsWithColumn(w), ownersLike(w), datasetsWithFound(w)]);
      return { $or: [...anyField(w.replace(/^#/, '') || w, ['name', 'path', 'system', 'description', 'tags', '_id', 'column_notes.description', 'column_notes.tags', 'column_notes.name']),
        { _id: { $in: [...cols, ...found] } }, { owners: { $in: owners } }] };
    });
    return (await col('datasets').find(q, { projection: { _id: 1 } }).limit(MAX).toArray()).map((d) => d._id);
  }
  if (type === 'table') {
    const q = await every(async (w) => ({ $or: anyField(w, FOUND_FIELDS) }));
    return (await col('found_tables').find(q, { projection: { _id: 1 } }).limit(MAX).toArray()).map((d) => d._id);
  }
  if (type === 'flow') {
    const q = await every(async (w) => ({ $or: [...anyField(w, ['name', 'description']), { owner: { $in: await ownersLike(w) } }] }));
    return (await Flow.find({ ...q, deleted: { $ne: true } }, { _id: 1 }).limit(MAX).lean()).map((f) => f._id);
  }
  if (type === 'operator') {
    const q = await every(async (w) => ({ $or: anyField(w, ['name', 'description', 'category', 'shape']) }));
    return (await Operator.find({ ...q, deleted: { $ne: true } }, { name: 1 }).limit(MAX).lean()).map((o) => o.name);
  }
  if (type === 'check_rule') {
    const q = await every(async (w) => ({ $or: anyField(w, ['name', 'description']) }));
    return (await col('check_rules').find(q, { projection: { _id: 1 } }).limit(MAX).toArray()).map((r) => r._id);
  }
  if (type === 'doc') {
    const q = await every(async (w) => ({ $or: anyField(w, ['title', 'body']) }));
    return (await col('docs').find({ ...readable(user), ...q }, { projection: { slug: 1 } }).limit(MAX).toArray()).map((d) => d.slug);
  }
  return [];
}

/** Names first: the whole name, a name starting with the words, a name with every word; then the rest. Datasets first, then by name. */
function rank(ws) {
  const t = ws.join(' ').toLowerCase();
  const score = (d) => {
    const n = String(d.name || '').toLowerCase();
    if (!t) return 0;
    if (n === t) return 0;
    if (n.startsWith(t)) return 1;
    if (ws.every((w) => n.includes(w.toLowerCase()))) return 2;
    return 3;
  };
  return (a, b) => score(a) - score(b) || TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || String(a.name).localeCompare(String(b.name));
}

const facetOk = (d, k, v) => {
  if (k === 'quality' && v === 'late') return d.late;
  if (k === 'quality' && v === 'gone') return d.gone;
  const x = d[FACETS[k]];
  return Array.isArray(x) ? x.includes(v) : x === v;
};

function hitOf(d, ws) {
  const has = (t) => ws.some((w) => String(t || '').toLowerCase().includes(w.toLowerCase()));
  const cols = ws.length ? (d.columns || []).filter((c) => has(c.name) || has(c.description) || (c.tags || []).some(has)).slice(0, 3)
    .map((c) => ({ name: c.name, type: c.type, highlight: markWords(c.name, ws), description: has(c.description) ? around(c.description, ws) : null })) : [];
  const { columns, column_names, column_text, body, ...rest } = d;
  return { ...rest, to: linkOf(d), score: null, columns: cols,
    highlight: { name: markWords(d.name, ws), path: markWords(d.path, ws), description: around(d.description, ws), body: around(body, ws) } };
}

/** The same request and answer as metaSearch (services/searchIndex.js), on MongoDB. */
export async function mongoMetaSearch({ q = '', types = [], filters = {}, from = 0, size = 20 }, user) {
  const ws = String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  const active = Object.entries(filters).filter(([k, v]) => FACETS[k] && v);
  const docs = {};
  for (const type of TYPES) {
    const ids = await candidates(type, ws, user);
    docs[type] = ids.length ? [...(await buildDocs(type, ids)).values()] : [];
  }
  if (user?.role !== 'admin') docs.doc = docs.doc.filter((d) => !d.draft);
  const counts = Object.fromEntries(TYPES.map((t) => [t, docs[t].length]).filter(([, n]) => n));
  // the filters narrow the datasets and found tables; each filter's counts leave that filter out
  const passes = (d, skip) => active.every(([k, v]) => k === skip || facetOk(d, k, v));
  const facets = {};
  if (!types.length || types.includes('dataset') || types.includes('table')) {
    for (const k of Object.keys(FACETS)) {
      const n = new Map();
      for (const d of [...docs.dataset, ...(TABLE_FACETS.includes(k) ? docs.table : [])].filter((x) => passes(x, k))) {
        const vals = k === 'quality' ? [d.quality, ...(d.late ? ['late'] : []), ...(d.gone ? ['gone'] : [])] : [d[FACETS[k]]].flat();
        for (const v of vals) if (v) n.set(v, (n.get(v) || 0) + 1);
      }
      facets[k] = [...n].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
    }
  }
  const order = rank(ws);
  const list = (types.length ? types : TYPES).flatMap((t) => (t === 'dataset' || t === 'table' ? docs[t].filter((d) => passes(d, null)) : docs[t] || []))
    .sort(order);
  return { total: list.length, hits: list.slice(from, from + size).map((d) => hitOf(d, ws)), facets, types: counts };
}

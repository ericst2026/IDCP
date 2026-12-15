/**
 * The metadata index on the search node (plans/metadata-and-search.md, sections 2 and 7): Elasticsearch with the ICU
 * plugin, reached over HTTP (no client library). MongoDB stays the source of truth; the index is a copy:
 *
 *   - every API instance applies the search outbox (services/searchOutbox.js) every 2 seconds: changes show within
 *     seconds, and wait in MongoDB while the node is down;
 *   - every 10 minutes (Admin → Settings → Search; IDFP_SEARCH_RECONCILE_MINUTES the first value) one instance compares the whole index with MongoDB (a hash per
 *     document) and fixes what differs: the safety net for a change nobody noted;
 *   - Rebuild index (Admin → Settings → Search) fills a new index and switches the alias to it when complete.
 *
 * The index is an alias (IDFP_SEARCH_INDEX, default idfp-meta) over one real index idfp-meta-<time>.
 * Searching: metaSearch (the Search page) and topSearch (the top-bar box). When the node is not set up, not reachable
 * or still filling its first index, the routes use the MongoDB search instead (engine: mongo).
 */
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { node, request, searchOn } from './searchNode.js';
import { HttpError } from '../utils/util.js';
import { buildAll, buildDocs, hashOf, keyOf, TYPES } from './searchDocs.js';
import { OUTBOX } from './searchOutbox.js';

const ALIAS = () => config.searchIndex;
const state = () => col('search_state');
export const HL = ['\u0002', '\u0003']; // highlight marks around matched words (the UI draws them; never HTML)
// The node trims each fragment of characters up to a space, which would drop a mark at either end: it marks with
// private-use characters, and hitOf turns them into HL.
export const ES_HL = { pre_tags: ['\uE000'], post_tags: ['\uE001'] };
export const marks = (s) => (s == null ? null : String(s).replaceAll('\uE000', HL[0]).replaceAll('\uE001', HL[1]));

// ---------------------------------------------------------------- the node's HTTP API

export class SearchDown extends Error {}

/** One request to the search node. Throws SearchDown when it cannot be reached, HttpError-like errors otherwise. */
export async function es(method, path, body, { timeout = node().timeout_ms, ndjson = false, okStatus = [] } = {}) {
  if (!searchOn()) throw new SearchDown('no search node is set up');
  let res;
  try {
    res = await request(node(), method, path, body, { timeout, ndjson });
  } catch (e) {
    throw new SearchDown(`the search node is not reachable: ${e.code === 'TIMEOUT' ? 'no answer in time' : e.code || e.message}`);
  }
  const { text } = res;
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if ((res.status < 200 || res.status >= 300) && !okStatus.includes(res.status)) {
    const reason = data?.error?.root_cause?.[0]?.reason || data?.error?.reason || (typeof data === 'string' ? data : '') || res.statusText;
    if (res.status >= 500 || res.status === 429) throw new SearchDown(`the search node answered ${res.status}: ${String(reason).slice(0, 300)}`);
    if (res.status === 401 || res.status === 403) throw new SearchDown(`the search node refused the sign-in (${res.status}): check Admin → Settings → Search`);
    throw Object.assign(new Error(`search node: ${String(reason).slice(0, 300)}`), { status: res.status });
  }
  return { status: res.status, data };
}

// ---------------------------------------------------------------- the index's settings

// Every text: ICU words (any language, also those written without spaces), case and accents ignored. Names are also
// split at _ - . / and at capital letters and digits, keeping the whole word too: "orders" finds tb_orders_clean.
// `.prefix`: the beginnings of the words, for results as you type.
const TEXT = { type: 'text', analyzer: 'idfp_text', search_analyzer: 'idfp_search' };
const PREFIX = { type: 'text', analyzer: 'idfp_prefix', search_analyzer: 'idfp_search' };
const NAME = { ...TEXT, fields: { keyword: { type: 'keyword', normalizer: 'idfp_lower', ignore_above: 1024 }, prefix: PREFIX } };
const KEYWORD_TEXT = { type: 'keyword', fields: { text: TEXT } };
const SHOWN = { type: 'object', enabled: false }; // kept to show, not searched

export const INDEX_BODY = {
  settings: {
    number_of_shards: 1,
    number_of_replicas: 0,
    analysis: {
      filter: {
        idfp_split: { type: 'word_delimiter_graph', preserve_original: true, split_on_case_change: true, split_on_numerics: true, stem_english_possessive: false },
        idfp_edge: { type: 'edge_ngram', min_gram: 1, max_gram: 24 },
      },
      analyzer: {
        idfp_text: { type: 'custom', tokenizer: 'icu_tokenizer', filter: ['idfp_split', 'icu_folding', 'flatten_graph'] },
        idfp_search: { type: 'custom', tokenizer: 'icu_tokenizer', filter: ['idfp_split', 'icu_folding'] },
        idfp_prefix: { type: 'custom', tokenizer: 'icu_tokenizer', filter: ['idfp_split', 'icu_folding', 'flatten_graph', 'idfp_edge'] },
      },
      normalizer: { idfp_lower: { type: 'custom', filter: ['lowercase'] } },
    },
  },
  mappings: {
    dynamic: false,
    properties: {
      type: { type: 'keyword' }, // dataset, table (found by a scan, not a dataset yet), flow, operator, check_rule, doc
      id: { type: 'keyword' },
      name: NAME,
      path: TEXT,
      kind: { type: 'keyword' },
      source: KEYWORD_TEXT, // the data source or storage backend
      description: TEXT,
      body: TEXT,
      summary: { type: 'keyword', index: false, doc_values: false },
      tags: KEYWORD_TEXT,
      owners: { type: 'keyword' },
      owner_names: TEXT,
      steps: TEXT,
      operators: KEYWORD_TEXT,
      params: TEXT,
      category: KEYWORD_TEXT,
      section: { type: 'keyword' },
      official: { type: 'boolean' },
      draft: { type: 'boolean' },
      version: { type: 'keyword', index: false },
      column_names: { ...TEXT, fields: { prefix: PREFIX } },
      column_text: TEXT, // the columns' descriptions, database comments, tags and types
      column_count: { type: 'integer' },
      // found tables
      object: { type: 'keyword' }, // table, view, collection, folder
      schema: KEYWORD_TEXT,
      source_type: { type: 'keyword' }, // datasource, storage
      rows: { type: 'long' },
      bytes: { type: 'long' },
      files: { type: 'long' },
      // columns inside their table's document: "orders email" matches both, and the hit says which column matched
      columns: { type: 'nested', properties: { name: NAME, type: KEYWORD_TEXT, description: TEXT, tags: KEYWORD_TEXT } },
      writers: SHOWN,
      readers: SHOWN,
      quality: { type: 'keyword' }, // pass, warn, fail, none
      late: { type: 'boolean' },
      gone: { type: 'boolean' }, // a dataset whose table the last scan no longer found
      last_written: { type: 'date' },
      checked_at: { type: 'date' },
      updated_at: { type: 'date' },
      hash: { type: 'keyword', index: false },
    },
  },
};

// ---------------------------------------------------------------- the index and its state

const stamp = () => new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
let ensuredAt = 0;

async function getState() {
  return (await state().findOne({ _id: 'meta' })) || {};
}
async function setState(set, unset) {
  await state().updateOne({ _id: 'meta' }, { $set: set, ...(unset && { $unset: unset }) }, { upsert: true });
}

/** The real indexes behind the alias. */
async function aliasIndexes() {
  const r = await es('GET', `/_alias/${ALIAS()}`, undefined, { okStatus: [404] });
  return r.status === 404 ? [] : Object.keys(r.data || {});
}

/** Fields added to the mapping since an index was made (new fields only: the others cannot change in place). */
let mappingChecked = false;
async function ensureMapping() {
  if (mappingChecked) return;
  await es('PUT', `/${ALIAS()}/_mapping`, { properties: INDEX_BODY.mappings.properties });
  mappingChecked = true;
}

/** Make sure the alias exists (checked again every minute: someone may have deleted it). A new index starts empty: not ready until it is filled. */
async function ensureIndex() {
  if (Date.now() - ensuredAt < 60_000) return;
  if ((await aliasIndexes()).length) {
    await ensureMapping().catch((e) => { mappingChecked = true; console.warn(`[search] the index mapping could not be updated (Rebuild index fixes it): ${e.message}`); });
    ensuredAt = Date.now();
    return;
  }
  const name = `${ALIAS()}-${stamp()}`;
  await es('PUT', `/${name}`, { ...INDEX_BODY, aliases: { [ALIAS()]: {} } });
  await setState({ index: name, ready: false, created_at: new Date() });
  console.log(`[search] created the metadata index ${name} (alias ${ALIAS()}); filling it from MongoDB`);
  ensuredAt = Date.now();
}

/** Send index and delete operations in parts. ops: [{index: doc} | {delete: key}]. → Set of keys that failed. */
async function bulk(ops, index = ALIAS(), onPart) {
  const failed = new Map();
  for (let i = 0; i < ops.length; i += 500) {
    const part = ops.slice(i, i + 500);
    const lines = [];
    for (const op of part) {
      if (op.index) lines.push(JSON.stringify({ index: { _id: keyOf(op.index) } }), JSON.stringify({ ...op.index, hash: hashOf(op.index) }));
      else lines.push(JSON.stringify({ delete: { _id: op.delete } }));
    }
    const { data } = await es('POST', `/${index}/_bulk`, `${lines.join('\n')}\n`, { ndjson: true, timeout: Math.max(node().timeout_ms, 60_000) });
    if (data?.errors) {
      for (const it of data.items || []) {
        const x = it.index || it.delete;
        if (x?.error && !(it.delete && x.status === 404)) failed.set(x._id, x.error?.reason || x.error?.type || 'failed');
      }
    }
    if (onPart) await onPart(Math.min(i + part.length, ops.length));
  }
  return failed;
}

/** Map key → hash of every document in an index. */
async function indexedHashes(index) {
  const out = new Map();
  let r = await es('POST', `/${index}/_search?scroll=2m`, { size: 2000, _source: ['hash'], query: { match_all: {} }, sort: ['_doc'] }, { timeout: 60_000 });
  let id = r.data._scroll_id;
  try {
    while (r.data.hits.hits.length) {
      for (const h of r.data.hits.hits) out.set(h._id, h._source?.hash);
      r = await es('POST', '/_search/scroll', { scroll: '2m', scroll_id: id }, { timeout: 60_000 });
      id = r.data._scroll_id;
    }
  } finally {
    await es('DELETE', '/_search/scroll', { scroll_id: id }, { okStatus: [404] }).catch(() => {});
  }
  return out;
}

/**
 * Compare an index with MongoDB and fix what differs: missing or changed documents are written, documents of things
 * that are gone are deleted. → {total, changed, removed, failed, took_ms}.
 */
export async function reconcile(index = ALIAS(), onProgress) {
  const t0 = Date.now();
  const docs = await buildAll();
  await es('POST', `/${index}/_refresh`).catch(() => {}); // what the outbox just wrote is seen
  const have = await indexedHashes(index);
  const ops = [];
  for (const d of docs) {
    const k = keyOf(d);
    if (have.get(k) !== hashOf(d)) ops.push({ index: d });
    have.delete(k);
  }
  const removed = have.size;
  for (const k of have.keys()) ops.push({ delete: k });
  if (onProgress) await onProgress(0, ops.length);
  const failed = await bulk(ops, index, onProgress && ((n) => onProgress(n, ops.length)));
  if (ops.length) await es('POST', `/${index}/_refresh`).catch(() => {});
  return { total: docs.length, changed: ops.length - removed, removed, failed: failed.size, took_ms: Date.now() - t0, ...(failed.size && { error: [...failed.values()][0] }) };
}

/** Run the comparison when it is due (or forced), one API instance at a time. */
async function maybeReconcile(force = false) {
  const st = await getState();
  if (st.rebuild?.status === 'running') return null;
  const due = force || !st.ready || !st.reconcile?.at || Date.now() - new Date(st.reconcile.at).getTime() > node().reconcile_minutes * 60_000;
  if (!due) return null;
  const now = new Date();
  await state().updateOne({ _id: 'meta' }, { $setOnInsert: { ready: false } }, { upsert: true });
  const claimed = await state().updateOne({ _id: 'meta', $or: [{ 'reconcile.until': { $exists: false } }, { 'reconcile.until': { $lt: now } }] },
    { $set: { 'reconcile.until': new Date(now.getTime() + 15 * 60_000) } });
  if (!claimed.modifiedCount) return null; // another instance is comparing
  try {
    const r = await reconcile();
    await setState({ ready: true, reconcile: { at: new Date(), ...r, until: new Date(0) } });
    if (r.changed || r.removed || !st.ready) console.log(`[search] compared the index with MongoDB: ${r.total} documents, ${r.changed} written, ${r.removed} removed (${r.took_ms} ms)`);
    return r;
  } catch (e) {
    await setState({ 'reconcile.until': new Date(0), 'reconcile.error': e.message, 'reconcile.error_at': new Date() });
    throw e;
  }
}

/**
 * Apply the outbox: build each noted object's document now (or delete it when it is gone) and send them. A note
 * changed meanwhile (a newer seq) stays for the next round. A note naming 'all' runs the comparison.
 */
export async function drainOutbox() {
  let applied = 0;
  for (let round = 0; round < 20; round++) {
    const batch = await col(OUTBOX).find({}).sort({ at: 1 }).limit(500).toArray();
    if (!batch.length) break;
    const byType = new Map();
    for (const e of batch) (byType.get(e.type) || byType.set(e.type, []).get(e.type)).push(e);
    const ops = [];
    for (const [type, entries] of byType) {
      if (type === 'all' || !TYPES.includes(type)) continue;
      const docs = await buildDocs(type, entries.map((e) => e.id));
      for (const e of entries) ops.push(docs.has(e.id) ? { index: docs.get(e.id) } : { delete: `${type}:${e.id}` });
    }
    const failed = ops.length ? await bulk(ops) : new Map();
    if (byType.has('all')) await maybeReconcile(true);
    const done = batch.filter((e) => !failed.has(e._id));
    if (done.length) await col(OUTBOX).deleteMany({ $or: done.map((e) => ({ _id: e._id, seq: e.seq })) });
    for (const [k, reason] of failed) await col(OUTBOX).updateOne({ _id: k }, { $set: { error: reason }, $inc: { tries: 1 } });
    applied += done.length;
    if (failed.size || batch.length < 500) break;
  }
  return applied;
}

// ---------------------------------------------------------------- the background loop

let timer = null;
let busy = false;
let failures = 0;
let pausedUntil = 0;

let nodeSeen = null;
async function indexerTick() {
  // Admin → Settings → Search turned the node off, or moved it: nothing to do, or start over with the new one
  const at = searchOn() ? node().url : '';
  if (at !== nodeSeen) {
    if (nodeSeen !== null) console.log(at ? `[search] search node ${at}, index ${ALIAS()}` : '[search] the search node is off: search uses MongoDB');
    nodeSeen = at;
    ensuredAt = 0;
    failures = 0;
    pausedUntil = 0;
    downUntil = 0;
    readyCache = { at: 0, ready: false };
  }
  if (!at || busy || Date.now() < pausedUntil) return;
  busy = true;
  try {
    await ensureIndex();
    await drainOutbox();
    await maybeReconcile();
    if (failures) console.log('[search] the search node answers again');
    failures = 0;
  } catch (e) {
    failures += 1;
    ensuredAt = 0;
    pausedUntil = Date.now() + Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)); // wait longer each time, at most a minute
    if (failures === 1 || failures % 30 === 0) console.warn(`[search] indexing paused: ${e.message} (search uses MongoDB meanwhile; changes wait in the outbox)`);
  } finally {
    busy = false;
  }
}

/** Bring the index up to date now: create it if missing, apply the outbox, compare with MongoDB (tests, tools). */
export async function indexNow() {
  ensuredAt = 0;
  await ensureIndex();
  await drainOutbox();
  const r = await maybeReconcile(true);
  readyCache = { at: 0, ready: false }; // read the state again at the next search
  return r;
}

/** Start applying the outbox (every API instance; the comparison runs on one at a time). Idle while the node is off. */
export function startSearchIndexer() {
  if (timer) return;
  if (searchOn()) console.log(`[search] search node ${node().url}, index ${ALIAS()}`);
  nodeSeen = searchOn() ? node().url : '';
  timer = setInterval(indexerTick, 2000);
  indexerTick();
}

export function stopSearchIndexer() {
  if (timer) clearInterval(timer);
  timer = null;
}

/**
 * Admin → Settings → Search turned the node on or gave it another address: the metadata index there is filled (or
 * compared) from MongoDB at once, by whichever API instance gets to it first.
 */
export async function nodeChanged({ moved = false } = {}) {
  const unset = moved ? { index: '', rebuild: '' } : {};
  await state().updateOne({ _id: 'meta' }, { $set: { ready: false, 'reconcile.until': new Date(0) }, ...(moved && { $unset: unset }) }, { upsert: true });
  ensuredAt = 0;
  readyCache = { at: 0, ready: false };
}

// ---------------------------------------------------------------- Rebuild index

/** Fill a new index from MongoDB, switch the alias to it, drop the old one. In the background; progress in search_state.rebuild. */
export async function startRebuild(user) {
  if (!searchOn()) throw new HttpError(400, 'no search node is set up (Admin → Settings → Search)');
  await es('GET', '/'); // reachable? (SearchDown otherwise)
  const now = new Date();
  await state().updateOne({ _id: 'meta' }, { $setOnInsert: { ready: false } }, { upsert: true });
  const claimed = await state().findOneAndUpdate(
    { _id: 'meta', $or: [{ 'rebuild.status': { $ne: 'running' } }, { 'rebuild.started_at': { $lt: new Date(now.getTime() - 3600_000) } }] },
    { $set: { rebuild: { status: 'running', started_at: now, by: user, done: 0, total: null } } },
    { returnDocument: 'after' },
  );
  const doc = claimed?.value !== undefined ? claimed.value : claimed; // driver versions differ
  if (!doc) throw new HttpError(409, 'the index is already being rebuilt');
  rebuild(user, now).catch((e) => console.warn(`[search] rebuild failed: ${e.message}`));
  return doc.rebuild;
}

async function rebuild(user, started) {
  const name = `${ALIAS()}-${stamp()}`;
  let created = false;
  try {
    await es('PUT', `/${name}`, INDEX_BODY);
    created = true;
    let last = 0;
    const r = await reconcile(name, async (done, total) => {
      if (done === 0 || done === total || Date.now() - last > 1000) {
        last = Date.now();
        await setState({ 'rebuild.done': done, 'rebuild.total': total });
      }
    });
    if (r.failed) throw new Error(`${r.failed} document(s) could not be written: ${r.error}`);
    const old = await aliasIndexes();
    await es('POST', '/_aliases', { actions: [...old.map((index) => ({ remove: { index, alias: ALIAS() } })), { add: { index: name, alias: ALIAS() } }] });
    for (const index of old) await es('DELETE', `/${index}`, undefined, { okStatus: [404] }).catch(() => {});
    ensuredAt = Date.now();
    await setState({ index: name, ready: true, rebuild: { status: 'done', started_at: started, finished_at: new Date(), by: user, done: r.total, total: r.total, documents: r.total, took_ms: r.took_ms } });
    console.log(`[search] rebuilt the metadata index: ${name}, ${r.total} documents (${r.took_ms} ms)`);
    // what changed while it was filling: compare once more, now on the new index
    await maybeReconcile(true).catch(() => {});
  } catch (e) {
    if (created) await es('DELETE', `/${name}`, undefined, { okStatus: [404] }).catch(() => {});
    await setState({ rebuild: { status: 'failed', started_at: started, finished_at: new Date(), by: user, error: e.message } });
    throw e;
  }
}

// ---------------------------------------------------------------- status (Admin → Settings → Search)

export async function searchStatus() {
  const st = await getState();
  const [backlog, oldest] = await Promise.all([
    col(OUTBOX).countDocuments(),
    col(OUTBOX).find({}, { projection: { at: 1 } }).sort({ at: 1 }).limit(1).toArray(),
  ]);
  const out = {
    configured: searchOn(), enabled: node().enabled, url: node().url || null, alias: ALIAS(), ready: Boolean(st.ready), index: st.index || null,
    outbox: { backlog, oldest_at: oldest[0]?.at || null }, reconcile: st.reconcile ? { ...st.reconcile, until: undefined } : null,
    reconcile_minutes: node().reconcile_minutes, rebuild: st.rebuild || null, reachable: false,
  };
  if (!searchOn()) return out;
  try {
    const [info, health] = await Promise.all([es('GET', '/'), es('GET', '/_cluster/health')]);
    Object.assign(out, { reachable: true, version: info.data?.version?.number, cluster: info.data?.cluster_name, health: health.data?.status });
    const idx = await es('GET', `/_cat/indices/${ALIAS()}?format=json&bytes=b&h=index,docs.count,store.size,health`, undefined, { okStatus: [404] });
    if (idx.status !== 404 && Array.isArray(idx.data) && idx.data.length) {
      const counts = await es('POST', `/${ALIAS()}/_search`, { size: 0, track_total_hits: true, aggs: { types: { terms: { field: 'type', size: 20 } } } });
      out.documents = counts.data.hits.total.value;
      out.by_type = Object.fromEntries(counts.data.aggregations.types.buckets.map((b) => [b.key, b.doc_count]));
      out.size_bytes = idx.data.reduce((a, x) => a + Number(x['store.size'] || 0), 0);
      out.index = idx.data.map((x) => x.index).join(', ');
    }
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

// ---------------------------------------------------------------- searching

let downUntil = 0;
let readyCache = { at: 0, ready: false };

/** Can searches use the node now? {ok} or {ok: false, note: not_configured | unavailable | building}. */
export async function engineState() {
  if (!searchOn()) return { ok: false, note: 'not_configured' };
  // the node did not answer a search lately, or this instance's indexer cannot reach it: MongoDB, without waiting for a timeout
  if (Date.now() < downUntil || (timer && failures)) return { ok: false, note: 'unavailable' };
  if (Date.now() - readyCache.at > 5000) readyCache = { at: Date.now(), ready: Boolean((await getState()).ready) };
  return readyCache.ready ? { ok: true } : { ok: false, note: 'building' };
}
/** A search failed: use MongoDB for a while (15 s) before trying the node again. */
export const markDown = () => { downUntil = Date.now() + 15_000; };

const words = (q) => String(q || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
const SEARCHED = ['name^6', 'path^3', 'column_names^2', 'tags.text^3', 'source.text^2', 'schema.text^1.5', 'owner_names^2', 'description^1.5', 'steps^1.5', 'operators.text^1.5',
  'params', 'category.text', 'column_text', 'body'];
const PREFIXES = ['name.prefix^2', 'column_names.prefix', 'tags.text', 'owner_names'];
// the beginning of a word in any searched text ("lang" finds "language" in a description or a docs page)
const PARTIAL = SEARCHED.map((f) => f.replace(/\^[\d.]+$/, ''));
// a small spelling mistake: one changed letter from 4 letters on, two from 8 on; the first letter must be right
export const FUZZY = { fuzziness: 'AUTO:4,8', prefix_length: 1, max_expansions: 50 };

/**
 * One word of a query: the whole word (best), the beginning of a word (as you type, and "invo" for "invoice"), or the
 * word with a small spelling mistake (lowest). Shared by the metadata and the content search.
 */
export function wordQuery(w, fields, { exact, prefixFields = null, extra = {} } = {}) {
  const any = [exact || { multi_match: { query: w, fields, operator: 'and', ...extra } }];
  if (prefixFields) any.push({ multi_match: { query: w, fields: prefixFields, operator: 'and', boost: 0.8, ...extra } });
  if (partialOk(w)) any.push({ multi_match: { query: w, type: 'bool_prefix', fields, operator: 'and', boost: 0.6, ...extra } });
  if (fuzzyOk(w)) any.push({ multi_match: { query: w, fields, operator: 'and', boost: 0.3, ...FUZZY, ...extra } });
  return { bool: { should: any, minimum_should_match: 1 } };
}
/** A word that may have a small spelling mistake: 4 letters or more, and no digit (1501 is not a typo of 1500, nor
 *  SKU-77778 of SKU-77777: a number or a code must be right). */
export const fuzzyOk = (w) => [...w].length >= 4 && !/\d/.test(w);
/** A word long enough to stand for the beginnings of words: two letters, or one letter of a script written without
 *  spaces (a Chinese or Japanese character is a word in itself). One Latin letter would match almost everything. */
export const partialOk = (w) => [...w].length >= 2 || /[฀-໿က-႟ក-៿぀-ヿ㐀-䶿一-鿿豈-﫿]/.test(w);

/**
 * The query for these words: every word must appear, in any searched field (names, columns, descriptions, ...), whole,
 * as the beginning of a word or with a small spelling mistake (ranked in that order). An exact name scores highest.
 * Drafts of docs pages: admins only.
 */
export function textQuery(q, user, { columns = true } = {}) {
  const ws = words(q);
  const bool = { must: [], should: [], filter: [], must_not: [] };
  ws.forEach((w) => {
    bool.must.push(wordQuery(w, PARTIAL, { exact: { combined_fields: { query: w, fields: SEARCHED } }, prefixFields: PREFIXES }));
  });
  if (ws.length) {
    bool.should.push({ term: { 'name.keyword': { value: ws.join(' ').toLowerCase(), boost: 20 } } });
    bool.should.push({ match_phrase: { name: { query: ws.join(' '), boost: 3 } } });
    // which columns matched (shown on the hit), and a little higher for them
    if (columns) {
      bool.should.push({ nested: { path: 'columns', score_mode: 'max', ignore_unmapped: true,
        query: { bool: { should: ws.map((w) => wordQuery(w, ['columns.name^2', 'columns.description', 'columns.tags.text'], { prefixFields: ['columns.name.prefix'] })), minimum_should_match: 1 } },
        inner_hits: { name: 'columns', size: 3, _source: ['columns.name', 'columns.type', 'columns.description'], highlight: { ...ES_HL,
          fields: { 'columns.name': { number_of_fragments: 0 }, 'columns.description': { fragment_size: 120, number_of_fragments: 1 } } } } } });
    }
  } else bool.must.push({ match_all: {} });
  if (user?.role !== 'admin') bool.must_not.push({ term: { draft: true } });
  // health ranks too: failing or late datasets a little lower, recently written ones a little higher
  return { function_score: { query: { bool }, score_mode: 'multiply', boost_mode: 'multiply', functions: [
    { filter: { term: { type: 'dataset' } }, weight: 1.3 },
    { filter: { term: { quality: 'fail' } }, weight: 0.8 },
    { filter: { term: { late: true } }, weight: 0.9 },
    { filter: { range: { last_written: { gte: 'now-30d' } } }, weight: 1.1 },
    { filter: { term: { draft: true } }, weight: 0.7 },
  ] } };
}

/** Where a hit opens in the UI. */
export function linkOf(s) {
  const enc = encodeURIComponent;
  if (s.type === 'dataset') return `/datasets/${s.id}`;
  if (s.type === 'flow') return `/flows/${s.id}`;
  if (s.type === 'operator') return `/operators/${enc(s.id)}`;
  if (s.type === 'check_rule') return `/check-rules/${enc(s.id)}`;
  if (s.type === 'doc') return `/docs/${enc(s.id)}`;
  if (s.type === 'table') return foundTableLink(s);
  return '/';
}

/** A found table opens in its data source's Tables tab (or its storage backend's), filtered to it. */
export function foundTableLink(s) {
  const q = new URLSearchParams(s.source_type === 'storage' ? { backend: s.source, tab: 'tables', find: s.path } : { open: s.source, tab: 'tables', find: s.path });
  return `${s.source_type === 'storage' ? '/storage' : '/datasources'}?${q}`;
}

// the Search page's filters (datasets, and found tables where they apply: kind and data source): query key → indexed field
export const FACETS = { kind: 'kind', source: 'source', tag: 'tags', owner: 'owners', quality: 'quality' };
export const TABLE_FACETS = ['kind', 'source']; // found tables have no tags, owners or checks
const FILTERED = ['dataset', 'table']; // the types the filters narrow
const facetFilter = (k, v) => (k === 'quality' && v === 'late' ? { term: { late: true } } : k === 'quality' && v === 'gone' ? { term: { gone: true } } : { term: { [FACETS[k]]: v } });
const SOURCE_FIELDS = ['type', 'id', 'name', 'path', 'kind', 'source', 'description', 'summary', 'tags', 'owners', 'quality', 'late', 'gone', 'last_written', 'checked_at',
  'writers', 'readers', 'official', 'category', 'section', 'draft', 'version', 'column_count', 'steps', 'operators', 'updated_at',
  'object', 'schema', 'source_type', 'rows', 'bytes', 'files'];

/** One hit as the UI shows it. */
function hitOf(h) {
  const s = h._source || {};
  const hl = h.highlight || {};
  const cols = (h.inner_hits?.columns?.hits?.hits || []).map((c) => ({ name: c._source?.name, type: c._source?.type, highlight: marks(c.highlight?.['columns.name']?.[0]),
    description: marks(c.highlight?.['columns.description']?.[0]) }));
  return { ...s, to: linkOf(s), score: h._score,
    highlight: { name: marks(hl.name?.[0]), path: marks(hl.path?.[0]), description: marks(hl.description?.[0]), body: marks(hl.body?.[0]) },
    columns: cols };
}

/**
 * The Search page: {q, types: [...], filters: {kind, source, tag, owner, quality}, from, size} →
 * {total, hits, facets: {kind: [{value, count}], ...}, types: {dataset: n, ...}}. The filters apply to datasets and
 * found tables (kind and data source count both; a found table has no tags, owners or quality, so those filters leave
 * it out); every filter's counts leave that filter out (so other choices still show what they would find).
 */
export async function metaSearch({ q = '', types = [], filters = {}, from = 0, size = 20 }, user) {
  const active = Object.entries(filters).filter(([k, v]) => FACETS[k] && v);
  const only = (skip) => active.filter(([k]) => k !== skip).map(([k, v]) => facetFilter(k, v));
  const post = [];
  if (types.length) post.push({ terms: { type: types } });
  // the filters narrow the datasets and found tables; other types are not filtered by them
  if (active.length) post.push({ bool: { should: [{ bool: { must_not: { terms: { type: FILTERED } } } }, { bool: { filter: only(null) } }], minimum_should_match: 1 } });
  const withFacets = !types.length || types.some((x) => FILTERED.includes(x));
  const aggs = { types: { terms: { field: 'type', size: 20 } } };
  if (withFacets) {
    for (const [k, field] of Object.entries(FACETS)) {
      aggs[`f_${k}`] = { filter: { bool: { filter: [{ terms: { type: TABLE_FACETS.includes(k) ? FILTERED : ['dataset'] } }, ...only(k)] } },
        aggs: { v: { terms: { field, size: k === 'quality' ? 10 : 50 } }, ...(k === 'quality' && { late: { filter: { term: { late: true } } }, gone: { filter: { term: { gone: true } } } }) } };
    }
  }
  const ws = words(q);
  const body = {
    query: textQuery(q, user), post_filter: post.length ? { bool: { filter: post } } : undefined, aggs, from, size, track_total_hits: true,
    sort: ws.length ? ['_score', { 'name.keyword': 'asc' }] : [{ 'name.keyword': 'asc' }],
    _source: SOURCE_FIELDS,
    highlight: { ...ES_HL, fields: { name: { number_of_fragments: 0 }, path: { number_of_fragments: 0 },
      description: { fragment_size: 180, number_of_fragments: 1 }, body: { fragment_size: 180, number_of_fragments: 1 } } },
  };
  const { data } = await es('POST', `/${ALIAS()}/_search`, body, { timeout: Math.min(node().timeout_ms, 4000) });
  const facets = {};
  if (withFacets) {
    for (const k of Object.keys(FACETS)) {
      const a = data.aggregations[`f_${k}`];
      facets[k] = a.v.buckets.map((b) => ({ value: b.key, count: b.doc_count }));
      if (k === 'quality' && a.late.doc_count) facets[k].push({ value: 'late', count: a.late.doc_count });
      if (k === 'quality' && a.gone.doc_count) facets[k].push({ value: 'gone', count: a.gone.doc_count });
    }
  }
  return { total: data.hits.total.value, hits: data.hits.hits.map(hitOf), facets,
    types: Object.fromEntries(data.aggregations.types.buckets.map((b) => [b.key, b.doc_count])) };
}

/** The top-bar box: up to n hits of each indexed type, in one request. → {type: [hit]}. */
export async function topSearch(q, n, user) {
  const lines = [];
  for (const type of TYPES) {
    const query = textQuery(q, user, { columns: type === 'dataset' || type === 'table' });
    lines.push(JSON.stringify({ index: ALIAS() }), JSON.stringify({ size: n, query: { bool: { must: [query], filter: [{ term: { type } }] } }, _source: SOURCE_FIELDS,
      highlight: type === 'doc' ? { ...ES_HL, fields: { body: { fragment_size: 120, number_of_fragments: 1 } } } : undefined }));
  }
  const { data } = await es('POST', '/_msearch', `${lines.join('\n')}\n`, { ndjson: true, timeout: Math.min(node().timeout_ms, 3000) });
  const out = {};
  data.responses.forEach((r, i) => {
    if (r.error) throw new SearchDown(`search node: ${r.error.reason || r.error.type}`);
    out[TYPES[i]] = r.hits.hits.map(hitOf);
  });
  return out;
}

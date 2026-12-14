/**
 * Content search (plans/metadata-and-search.md, sections 3 to 5): the rows and text inside a dataset, searchable when
 * its owners turn on "Searchable content" (off by default: indexing needs a lot of machine resources).
 *
 *   - One index per dataset, behind an alias (idfp-content-<hash of the dataset id>). A full re-index fills a new index
 *     <alias>-<time> and switches the alias to it when the run succeeded, so nobody searches half-loaded data; "changes"
 *     (a table with an "updated at" column and a key) writes the changed rows into the live index.
 *   - Indexing runs as a hidden system flow on Ray (FLOW_ID, `system: true`: not in the flow list, the runs list or
 *     search), so it gets retries, large data and a run history. Its two steps run idfp/content.py: `parts` lists the
 *     dataset's parts, `index` reads each part and sends its documents to the search node.
 *   - Jobs (content_jobs) are queued and started by the scheduler's tick, at most `concurrent` at a time (Admin →
 *     Settings → Search), each with a few CPUs at lower priority. A job starts when the flag is turned on, when the
 *     columns or the language change, when a published run of a flow wrote the dataset (at its end), when the hourly
 *     check sees the data changed outside IDCP, or on Re-index now.
 *
 *   datasets.search          {enabled, by, at, columns: null (automatic) | [names], language: auto | <code>, updated}
 *   datasets.search_estimate the last estimate (rows or files, columns, index size, time)
 *   content_indexes          {_id: urn, alias, index (the live real index), status: building | ready | failed, docs,
 *                             bytes, languages, last_indexed_at, last_job, last_run_id, error, watermark, fingerprint,
 *                             fields, checked_at}
 *   content_jobs             {_id: 'cxj-…', urn, mode: full | changes, reason: enabled | settings | run | check | manual,
 *                             status: queued | running | done | failed | cancelled, by, run_id, index, fingerprint,
 *                             created_at, started_at, finished_at, stats, error}
 *
 * Who may search a dataset's content: who may use its data - its owners, admins, and for a table or file folder of a
 * data source, everyone when the data source is open to every flow (as its preview is), only admins and the owners
 * when it is kept to runs started by an admin. Storage folders and exported datasets: everyone who can sign in (as
 * their files' preview). Everyone else still finds the dataset in metadata search.
 */
import crypto from 'node:crypto';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { audit, DataSource, Flow, FlowVersion, Run } from '../models/index.js';
import { HttpError, newId } from '../utils/util.js';
import { mayManageDataset, producerOf } from './catalog.js';
import { datasourceMap } from './connectors.js';
import { launch } from './launcher.js';
import { contentCheck, contentEstimate } from './python.js';
import { es, ES_HL, marks, SearchDown } from './searchIndex.js';
import { node, searchOn } from './searchNode.js';
import { settings } from './settings.js';
import { storageMap } from './storage.js';

export const FLOW_ID = 'f-system-content-index';
export const FLOW_NAME = 'system-content-index';
const PREFIX = () => config.contentIndexPrefix;
const JOBS = () => col('content_jobs');
const STATES = () => col('content_indexes');
const MB = 1024 * 1024;
const SECRET_NAME = /(password|passwd|secret|token|api_?key|private_?key|credential)/i; // the same as idfp/content.py
const UPDATED_NAME = /^(updated|modified|changed|last_?modified|last_?updated|last_?changed|mtime)(_?at|_?on|_?time|_?date|_?ts)?$/i;

// the languages Elasticsearch has rules for (word forms): one `stem_<code>` field each (idfp/content.py LANG_ANALYZERS)
export const LANGS = {
  ar: 'arabic', hy: 'armenian', eu: 'basque', bn: 'bengali', bg: 'bulgarian', ca: 'catalan', cs: 'czech', da: 'danish', nl: 'dutch',
  en: 'english', et: 'estonian', fi: 'finnish', fr: 'french', gl: 'galician', de: 'german', el: 'greek', hi: 'hindi', hu: 'hungarian',
  id: 'indonesian', ga: 'irish', it: 'italian', lv: 'latvian', lt: 'lithuanian', no: 'norwegian', fa: 'persian', pt: 'portuguese',
  ro: 'romanian', ru: 'russian', sr: 'serbian', es: 'spanish', sv: 'swedish', tr: 'turkish', th: 'thai',
};
// languages people may set as a dataset's language (the override): those with rules, and a few the universal layer serves alone
export const LANGUAGE_CHOICES = ['auto', ...Object.keys(LANGS), 'zh', 'ja', 'ko', 'vi'];

export const CONTENT_DEFAULTS = { max_datasets: 300, max_index_mb: 2048, concurrent: 1, cpus: 1, check_minutes: 60, passage_chars: 1000, passage_overlap: 100,
  personal_tags: ['pii', 'personal', 'personal-data'] };
const limits = async () => ({ ...CONTENT_DEFAULTS, ...((await settings()).content_search || {}) });

const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
export const aliasOf = (urn) => `${PREFIX()}-${sha(urn).slice(0, 16)}`;
const stamp = () => new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
/** A column's field under `c.` (the same as idfp/content.py field_name). */
export const fieldOf = (name) => String(name).replace(/[.\s*?"\\,#]/g, '_').trim().slice(0, 200) || '_';

// ---------------------------------------------------------------- the index

const TEXT = { type: 'text', analyzer: 'content_text' };
const KW = { type: 'keyword' };
const C_TEXT = { ...TEXT, copy_to: 'all', fields: { kw: { type: 'keyword', ignore_above: 256, normalizer: 'content_lower' } } };
const C_TYPES = { text: C_TEXT, integer: { type: 'long' }, number: { type: 'double' }, boolean: { type: 'boolean' },
  date: { type: 'date', format: 'strict_date_optional_time||epoch_millis||yyyy-MM-dd HH:mm:ss' } };

/** The settings and mapping of a dataset's index: its known columns with their types, other columns as they come. */
export function indexBody(fields = []) {
  const c = {};
  for (const f of fields) if (f.chosen && C_TYPES[f.type]) c[f.field] = C_TYPES[f.type];
  const properties = {
    kind: KW, row: KW, item: KW, col: KW, lang: KW, page: { type: 'integer' }, part: { type: 'integer' }, at: { type: 'date' },
    file: { type: 'keyword', fields: { text: TEXT } }, uri: { type: 'keyword', index: false, doc_values: false },
    text: TEXT, // a passage
    all: TEXT, // every text column of a row (copied from c.*)
    long: { type: 'object', enabled: false }, // the start of a row's long texts (they are passages), to show
    c: { type: 'object', dynamic: true, properties: c },
  };
  for (const [code, analyzer] of Object.entries(LANGS)) properties[`stem_${code}`] = { type: 'text', analyzer };
  return {
    settings: {
      number_of_shards: 1, number_of_replicas: 0, refresh_interval: '5s',
      'mapping.ignore_malformed': true, 'mapping.total_fields.limit': 2000,
      analysis: {
        analyzer: { content_text: { type: 'custom', tokenizer: 'icu_tokenizer', filter: ['icu_folding'] } },
        normalizer: { content_lower: { type: 'custom', filter: ['lowercase', 'asciifolding'] } },
      },
    },
    mappings: {
      dynamic: false, date_detection: false, numeric_detection: false,
      _source: { excludes: ['stem_*'] }, // a second copy of the text, for searching only
      dynamic_templates: [
        { c_text: { path_match: 'c.*', match_mapping_type: 'string', mapping: C_TEXT } },
        { c_long: { path_match: 'c.*', match_mapping_type: 'long', mapping: { type: 'double' } } }, // a later 1.5 must fit too
        { c_double: { path_match: 'c.*', match_mapping_type: 'double', mapping: { type: 'double' } } },
        { c_bool: { path_match: 'c.*', match_mapping_type: 'boolean', mapping: { type: 'boolean' } } },
      ],
      properties,
    },
  };
}

/** The real indexes behind a dataset's alias. */
async function aliasIndexes(alias) {
  const r = await es('GET', `/_alias/${alias}`, undefined, { okStatus: [404] });
  return r.status === 404 ? [] : Object.keys(r.data || {}).filter((k) => !r.data[k]?.error);
}

/** Every index of a dataset (live and being filled). */
async function allIndexes(alias) {
  const r = await es('GET', `/_cat/indices/${alias}*?format=json&h=index`, undefined, { okStatus: [404] });
  return r.status === 404 || !Array.isArray(r.data) ? [] : r.data.map((x) => x.index).filter((x) => x === alias || x.startsWith(`${alias}-`));
}

async function dropIndexes(alias, keep = null) {
  for (const index of await allIndexes(alias)) if (index !== keep) await es('DELETE', `/${index}`, undefined, { okStatus: [404] }).catch(() => {});
}

// ---------------------------------------------------------------- columns

// the column tags that mean personal data: Admin → Settings → Search (pii, personal, personal-data by default)
const personalOf = (d, name, tags) => (d.column_notes || []).some((n) => n.name === name && (n.tags || []).some((t) => tags.includes(String(t).toLowerCase())));

/** A column type (profiled, scanned or sampled) as the index keeps it: text | integer | number | date | boolean | other. */
export function typeOf(t) {
  const s = String(t || '').toLowerCase();
  if (!s || s === 'null') return 'text';
  if (['text', 'integer', 'number', 'date', 'boolean'].includes(s)) return s;
  if (/^(array|object)$|json|struct|map<|list|bytes|binary|blob|geo/.test(s)) return /json/.test(s) ? 'text' : 'other';
  if (/bool/.test(s)) return 'boolean';
  if (/^(objectid|uuid)/.test(s)) return 'text';
  if (/date|time/.test(s)) return 'date';
  if (/int|serial|long|short/.test(s)) return 'integer';
  if (/float|double|real|numeric|decimal|number|money/.test(s)) return 'number';
  return 'text';
}

/**
 * A dataset's columns as content search sees them: [{name, field, type, long, personal, secret, chosen, from}] from
 * the last estimate (sampled), the schema runs profiled and what a scan found. Chosen: the owner's list, else every
 * column of a known type except those tagged as personal data (pii, personal) and those named like passwords or keys.
 */
export async function columnsOf(d) {
  const out = new Map();
  const add = (name, type, from, extra = {}) => {
    if (!name || out.has(name)) return;
    out.set(name, { name, field: fieldOf(name), type: typeOf(type), from, ...extra });
  };
  for (const c of d.search_estimate?.columns || []) add(c.name, c.type, 'sample', { long: Boolean(c.long) });
  if (d.schema_hash) {
    const s = await col('dataset_schemas').findOne({ _id: `${d._id}|${d.schema_hash}` }, { projection: { fields: 1 } });
    for (const [name, f] of Object.entries(s?.fields || {})) add(name, String(f.type || '').split('|').find((x) => x !== 'null'), 'schema');
  }
  const found = d.kind === 'asset' ? null : await col('found_tables').findOne({ $or: [{ _id: d._id }, { alias_urns: d._id }] }, { projection: { columns: 1 } });
  for (const c of found?.columns || []) add(c.name, c.type, 'scan', { pk: Boolean(c.pk) });
  const picked = Array.isArray(d.search?.columns) ? new Set(d.search.columns) : null;
  const tags = ((await limits()).personal_tags || []).map((t) => String(t).toLowerCase());
  return [...out.values()].map((c) => {
    const personal = personalOf(d, c.name, tags);
    const secret = SECRET_NAME.test(c.name);
    const pk = c.pk || (found?.columns || []).some((x) => x.name === c.name && x.pk);
    return { ...c, pk, personal, secret, chosen: c.type !== 'other' && (picked ? picked.has(c.name) : !personal && !secret) };
  });
}

/** The "updated at" column: the owner's choice ('' none), else a date column named like updated_at. */
const updatedOf = (d, cols) => (typeof d.search?.updated === 'string' ? d.search.updated || null
  : cols.find((c) => UPDATED_NAME.test(c.name) && (c.type === 'date' || c.type === 'text'))?.name || null);

/** The row key: a single primary key column a scan found, or MongoDB's _id. */
const keyOf = (d, cols, connector) => {
  const pks = cols.filter((c) => c.pk);
  if (pks.length === 1) return pks[0].name;
  return connector === 'mongodb' ? '_id' : null;
};

// ---------------------------------------------------------------- who may do what

/** Who may search a dataset's content (see the top of this file). */
export async function mayReadContent(user, d) {
  if (!user || !d) return false;
  if (user.role === 'admin' || (d.owners || []).includes(user.email)) return true;
  if (['table', 'files'].includes(d.kind) && d.system) {
    const ds = await DataSource.findOne({ name: d.system }, { 'settings.used_by': 1 }).lean();
    return Boolean(ds) && ds.settings?.used_by !== 'admins';
  }
  return true;
}

/** Who may turn content search on or off and choose its columns: who may manage the dataset (its owners, admins) and use its data. */
export async function mayManageContent(user, d) {
  return Boolean(user && ['engineer', 'admin'].includes(user.role) && (await mayManageDataset(user, d, await producerOf(d))) && (await mayReadContent(user, d)));
}

async function assertManage(user, d) {
  if (!(await mayManageContent(user, d))) throw new HttpError(403, `only the owners of ${d.name} (or an admin) may change its content search`);
}

async function datasetOr404(urn) {
  const d = await col('datasets').findOne({ _id: urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  return d;
}

// ---------------------------------------------------------------- what a job reads

/** Where a dataset's data is, for the helper and the flow: {kind, datasource, target | backend, prefix | path | asset}. */
async function sourceOf(d) {
  if (String(d.path || '').includes('{')) throw new HttpError(400, 'a template name ({...}) is one table per input: there is no single dataset to search');
  if (d.kind === 'table') return { kind: 'table', datasource: d.system, target: d.path };
  if (d.kind === 'folder') return { kind: 'folder', backend: d.system, prefix: d.path };
  if (d.kind === 'files') return { kind: 'files', datasource: d.system, path: d.path };
  if (d.kind === 'asset') return { kind: 'asset', asset: d.path || d.name };
  throw new HttpError(400, `a ${d.kind} has no content search`);
}

/** The latest version's item files of an exported dataset (the estimate reads their sizes). */
async function assetItemsOf(name) {
  const a = await col('assets').findOne({ name, deleted: { $ne: true } }, { projection: { latest_version: 1 } });
  const v = a?.latest_version ? await col('asset_versions').findOne({ asset: name, version: a.latest_version }) : null;
  if (!v) return { version: null, items: [] };
  const items = await col('work_items').find({ run_id: v.run_id, step_id: v.step_id, status: { $in: ['done', 'reused'] }, output_uri: { $nin: [null, ''] }, 'meta.phase': { $ne: 'partial' } },
    { projection: { output_uri: 1 } }).sort({ key: 1 }).limit(100_000).toArray();
  return { version: a.latest_version, items: [...new Set(items.map((i) => i.output_uri))] };
}

async function helperRequest(src) {
  return { storage: await storageMap(), datasources: src.datasource ? await datasourceMap([src.datasource]) : {} };
}

// ---------------------------------------------------------------- estimate

/** Before turning it on: rows or files, columns, the index's size and the time of the first run. Stored on the dataset. */
export async function estimate(urn, user) {
  const d = await datasetOr404(urn);
  await assertManage(user, d);
  const src = await sourceOf(d);
  const lim = await limits();
  const req = { ...(await helperRequest(src)), source: src, sample: 200, cpus: lim.cpus };
  if (src.kind === 'asset') {
    const a = await assetItemsOf(src.asset);
    if (!a.version) throw new HttpError(400, 'the exported dataset has no version yet: nothing to index');
    req.source = { ...src, items: a.items };
  }
  const r = await contentEstimate(req);
  if (r.error) throw new HttpError(502, `could not read ${d.name}: ${r.error}`);
  const out = { ...r, at: new Date(), max_index_bytes: lim.max_index_mb * MB };
  out.over_limit = r.index_bytes > out.max_index_bytes;
  await col('datasets').updateOne({ _id: d._id }, { $set: { search_estimate: out } });
  const cols = await columnsOf({ ...d, search_estimate: out });
  return { ...out, columns: cols, updated: updatedOf(d, cols) };
}

// ---------------------------------------------------------------- the dataset's content search: state, settings

const stateOf = (urn) => STATES().findOne({ _id: urn });

/** A dataset's content search, for its page: settings, columns, index state, recent jobs, and what this person may do. */
export async function contentInfo(urn, user) {
  const d = await datasetOr404(urn);
  const [cols, st, jobs, mayManage, mayRead, lim] = await Promise.all([columnsOf(d), stateOf(urn), JOBS().find({ urn }).sort({ created_at: -1 }).limit(10).toArray(),
    mayManageContent(user, d), mayReadContent(user, d), limits()]);
  let template = null;
  try { await sourceOf(d); } catch (e) { template = e.message; }
  return {
    urn, name: d.name, kind: d.kind, enabled: Boolean(d.search?.enabled), settings: d.search || null, estimate: d.search_estimate || null,
    columns: cols, updated: updatedOf(d, cols), key: d.kind === 'table' ? keyOf(d, cols, (await DataSource.findOne({ name: d.system }, { connector: 1 }).lean())?.connector) : null,
    state: st ? { ...st, ...(st.index && (await liveSizes(st.index))[st.index]), fingerprint: undefined } : null, jobs, may_manage: mayManage, may_search: mayRead, unsupported: template,
    configured: searchOn(), languages: LANGUAGE_CHOICES, max_index_bytes: lim.max_index_mb * MB,
  };
}

const cleanColumns = (v) => (v === null || v === undefined ? null : [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 500));

/**
 * Turn content search on or off, or change its columns, language or "updated at" column:
 * {enabled, columns: null | [names], language, updated}. On (or changed while on): a full indexing is queued.
 */
export async function setContent(urn, user, body = {}) {
  const d = await datasetOr404(urn);
  await assertManage(user, d);
  const was = d.search || {};
  if (body.enabled === false) {
    await dropContent(urn, user.email);
    await audit(user.email, 'dataset.content_off', urn);
    return { enabled: false };
  }
  await sourceOf(d); // a template table cannot be searched
  const next = { ...was };
  if ('columns' in body) next.columns = cleanColumns(body.columns);
  if ('language' in body) {
    const lang = String(body.language || 'auto');
    if (!LANGUAGE_CHOICES.includes(lang)) throw new HttpError(400, `unknown language "${lang}"`);
    next.language = lang;
  }
  if ('updated' in body) next.updated = body.updated === null ? null : String(body.updated || '');
  const turningOn = body.enabled === true && !was.enabled;
  if (turningOn) {
    if (!searchOn()) throw new HttpError(503, 'content search is unavailable: no search node is set up');
    try { await es('GET', '/'); } catch (e) { if (e instanceof SearchDown) throw new HttpError(503, 'content search is unavailable: the search node is not reachable'); throw e; }
    const lim = await limits();
    const n = await col('datasets').countDocuments({ 'search.enabled': true });
    if (n >= lim.max_datasets) throw new HttpError(409, `${n} datasets are searchable already, the most allowed (Admin → Settings → Search): turn one off first, or ask an admin for a higher limit`);
    Object.assign(next, { enabled: true, by: user.email, at: new Date() });
  }
  if (!next.enabled) {
    // not on yet: the choices are kept for when it is turned on
    await col('datasets').updateOne({ _id: urn }, { $set: { search: { ...next, enabled: false } } });
    return { enabled: false, settings: next };
  }
  next.language ||= 'auto';
  const changed = turningOn || JSON.stringify([was.columns ?? null, was.language || 'auto', was.updated ?? null]) !== JSON.stringify([next.columns ?? null, next.language, next.updated ?? null]);
  await col('datasets').updateOne({ _id: urn }, { $set: { search: next } });
  if (changed) {
    await STATES().updateOne({ _id: urn }, { $setOnInsert: { alias: aliasOf(urn), status: 'building', created_at: new Date() } }, { upsert: true });
    await queueJob(urn, { mode: 'full', reason: turningOn ? 'enabled' : 'settings', by: user.email });
  }
  await audit(user.email, turningOn ? 'dataset.content_on' : 'dataset.content_settings', urn, { columns: next.columns ?? 'auto', language: next.language });
  return { enabled: true, settings: next, queued: changed };
}

/** Re-index now: a full indexing, queued. */
export async function reindex(urn, user) {
  const d = await datasetOr404(urn);
  await assertManage(user, d);
  if (!d.search?.enabled) throw new HttpError(400, `content search is off for ${d.name}: turn it on first`);
  const job = await queueJob(urn, { mode: 'full', reason: 'manual', by: user.email });
  await audit(user.email, 'dataset.content_reindex', urn);
  return job;
}

/**
 * Turn it off: queued jobs are cancelled, a running one stopped, every index of the dataset dropped. Also when the
 * dataset is deleted, or an admin turns it off in Settings. Never throws for a node that is down (its indexes are
 * dropped by the next check of the admin list).
 */
export async function dropContent(urn, by = null) {
  await JOBS().updateMany({ urn, status: 'queued' }, { $set: { status: 'cancelled', finished_at: new Date(), error: 'content search was turned off' } });
  for (const j of await JOBS().find({ urn, status: 'running' }).toArray()) {
    if (j.run_id) {
      const { cancelRun } = await import('./runs.js');
      await cancelRun(j.run_id).catch(() => {});
    }
    await JOBS().updateOne({ _id: j._id }, { $set: { status: 'cancelled', finished_at: new Date(), error: 'content search was turned off' } });
  }
  await col('datasets').updateOne({ _id: urn }, { $set: { 'search.enabled': false, 'search.off_by': by, 'search.off_at': new Date() } });
  const st = await stateOf(urn);
  await STATES().deleteOne({ _id: urn });
  if (searchOn()) {
    try {
      await dropIndexes(st?.alias || aliasOf(urn));
    } catch (e) {
      // the node is down: noted, dropped when it answers again (sweepOrphans)
      await col('search_state').updateOne({ _id: 'content_orphans' }, { $addToSet: { aliases: st?.alias || aliasOf(urn) } }, { upsert: true });
      console.warn(`[content] could not drop the index of ${urn} now: ${e.message}`);
    }
  }
}

/** Indexes of datasets turned off while the node was down: dropped now. */
async function sweepOrphans() {
  const o = await col('search_state').findOne({ _id: 'content_orphans' });
  for (const alias of o?.aliases || []) {
    await dropIndexes(alias);
    await col('search_state').updateOne({ _id: 'content_orphans' }, { $pull: { aliases: alias } });
  }
}

// ---------------------------------------------------------------- jobs

/** Queue an indexing of a dataset (one queued job per dataset: a second request only widens it to a full one). */
export async function queueJob(urn, { mode = 'full', reason = 'manual', by = null } = {}) {
  const queued = await JOBS().findOne({ urn, status: 'queued' });
  if (queued) {
    if (mode === 'full' && queued.mode !== 'full') await JOBS().updateOne({ _id: queued._id }, { $set: { mode: 'full', reason } });
    return { ...queued, mode: mode === 'full' ? 'full' : queued.mode };
  }
  const job = { _id: newId('cxj-'), urn, mode, reason, by, status: 'queued', created_at: new Date() };
  await JOBS().insertOne(job);
  return job;
}

/** A published run ended: datasets it wrote that are searchable are indexed again (only the changes, where possible). */
export async function afterRun(runId) {
  try {
    const run = await Run.findById(runId, { status: 1, draft: 1, sample_limit: 1, flow_version_id: 1, system: 1 }).lean();
    if (!run) return 0;
    if (run.system) return finishJobs().then(() => 0); // an indexing run itself: finish its job now (the tick would, too)
    if (run.status !== 'succeeded' || run.draft || run.sample_limit || !run.flow_version_id) return 0;
    const urns = [...new Set((await col('dataset_uses').find({ last_run_id: runId, role: 'write' }, { projection: { urn: 1 } }).toArray()).map((u) => u.urn))];
    if (!urns.length) return 0;
    const on = await col('datasets').find({ _id: { $in: urns }, 'search.enabled': true }, { projection: { _id: 1 } }).toArray();
    for (const d of on) await queueJob(d._id, { mode: 'auto', reason: 'run', by: `run:${runId}` });
    return on.length;
  } catch (e) {
    console.warn(`[content] after run ${runId}: ${e.message}`);
    return 0;
  }
}

let flowReady = null;
const PARTS_CODE = `"""Content search: the parts of a dataset (idfp/content.py list_parts). A system flow: not edited by people."""
from flowsdk import SourceOperator, param


class ContentParts(SourceOperator):
    input_kind = "none"
    deterministic = False
    params = {"job": param({}, description="what to index (set by the platform)"), "datasource": param("", description="the dataset's data source")}

    def list(self, partition, ctx):
        from idfp import content

        yield from content.list_parts(self.p, ctx)
`;
const INDEX_CODE = `"""Content search: one part of a dataset into its search index (idfp/content.py index_item). A system flow."""
import os

from flowsdk import Operator, param


class ContentIndex(Operator):
    input_kind = "file"
    output_ext = ".json"
    deterministic = False
    params = {"job": param({}, description="what to index (set by the platform)"), "datasource": param("", description="the dataset's data source")}

    def setup(self, ctx):
        try:
            os.nice(10)  # lower priority than normal flows (this run's worker processes only)
        except (AttributeError, OSError):
            pass

    def process(self, item, ctx):
        from idfp import content

        return content.index_item(item, self.p, ctx)
`;
export const FLOW_SPEC = {
  params: { job: {}, datasource: '' },
  steps: {
    parts: { code: { source: PARTS_CODE, class: 'ContentParts' }, params: { job: '${params.job}', datasource: '${params.datasource}' }, inputs: [], cache: false, max_attempts: 3 },
    index: { code: { source: INDEX_CODE, class: 'ContentIndex' }, params: { job: '${params.job}', datasource: '${params.datasource}' }, inputs: ['parts'], cache: false,
      max_attempts: 3, batch_size: 1, max_in_flight: 1 },
  },
};

/** The hidden system flow that indexes (published by the platform; a new version when its code changes). */
export async function ensureFlow() {
  if (flowReady) return flowReady;
  flowReady = (async () => {
    const now = new Date();
    await Flow.collection.updateOne({ _id: FLOW_ID }, {
      $set: { system: true, name: FLOW_NAME, description: 'Content search: indexes the rows and text of searchable datasets (a system flow, managed by the platform)' },
      $setOnInsert: { owner: config.adminEmail, latest_version: 0, schedule: { enabled: false, cron: '' }, sensor: { enabled: false, asset: '' }, watermarks: {}, created_at: now, updated_at: now },
    }, { upsert: true });
    const { saveFlowVersion } = await import('./runs.js');
    await saveFlowVersion(FLOW_ID, FLOW_SPEC, {}, 'content search indexing (platform)', config.adminEmail);
    return true;
  })().catch((e) => { flowReady = null; throw e; });
  return flowReady;
}

/** Start one queued job: create the new index (full) or write into the live one (changes), start the run. */
async function startJob(job) {
  const d = await col('datasets').findOne({ _id: job.urn });
  if (!d?.search?.enabled) {
    await JOBS().updateOne({ _id: job._id }, { $set: { status: 'cancelled', finished_at: new Date(), error: 'content search is off' } });
    return;
  }
  const lim = await limits();
  const alias = aliasOf(d._id);
  let index = null;
  try {
    await ensureFlow();
    const src = await sourceOf(d);
    const cols = await columnsOf(d);
    const st = (await stateOf(d._id)) || {};
    const live = await aliasIndexes(alias);
    const ds = src.datasource ? await DataSource.findOne({ name: src.datasource }, { connector: 1 }).lean() : null;
    const updated = d.kind === 'table' ? updatedOf(d, cols) : null;
    const key = d.kind === 'table' ? keyOf(d, cols, ds?.connector) : null;
    // only the changes: a table with an "updated at" column and a key, indexed before (its watermark known)
    const canChange = d.kind === 'table' && updated && key && st.watermark !== undefined && st.watermark !== null && live.length > 0;
    const mode = job.mode === 'changes' || job.mode === 'auto' ? (canChange ? 'changes' : 'full') : 'full';
    // what the data looks like now (the hourly check compares with it later)
    let fingerprint = null;
    if (d.kind === 'asset') fingerprint = { fp: `version:${(await assetItemsOf(src.asset)).version}` };
    else fingerprint = (await contentCheck({ ...(await helperRequest(src)), datasets: [{ urn: d._id, source: src, updated }] }).catch((e) => ({ [d._id]: { error: e.message } })))[d._id];
    if (mode === 'full') {
      index = `${alias}-${stamp()}`;
      await es('PUT', `/${index}`, indexBody(cols));
    }
    const picked = Array.isArray(d.search.columns);
    const jobParams = {
      // the node's address and sign-in: not here (the run's parameters are shown and kept) but in its context (runs.js runContext)
      urn: d._id, ...src, index: index || alias, mode, passage_chars: lim.passage_chars, overlap: lim.passage_overlap,
      include: picked ? cols.filter((c) => c.chosen).map((c) => c.name) : null,
      exclude: cols.filter((c) => !c.chosen).map((c) => c.name),
      types: Object.fromEntries(cols.filter((c) => c.chosen && c.type !== 'other').map((c) => [c.name, c.type])),
      language: d.search.language || 'auto', updated, key, since: mode === 'changes' ? st.watermark : null, max_bytes: lim.max_index_mb * MB,
    };
    const { createRun } = await import('./runs.js');
    const run = await createRun(FLOW_ID, 'content-index@scheduler', { params: { job: jobParams, datasource: src.datasource || '' }, trigger: 'search' });
    // limited CPUs: each part one CPU, at most `cpus` parts at a time (and lower priority: the step's setup)
    await Run.collection.updateOne({ _id: run._id }, { $set: { system: true, content_urn: d._id, content_job: job._id,
      'lock.steps.index.resources.num_cpus': 1, 'lock.steps.index.max_in_flight': Math.max(1, lim.cpus), 'lock.steps.parts.resources.num_cpus': 1 } });
    await JOBS().updateOne({ _id: job._id }, { $set: { status: 'running', mode, run_id: run._id, index: index || alias, started_at: new Date(), fingerprint, updated, key } });
    await STATES().updateOne({ _id: d._id }, { $set: { alias, running_job: job._id }, $setOnInsert: { status: 'building', created_at: new Date() } }, { upsert: true });
    await launch(run._id);
  } catch (e) {
    if (index) await es('DELETE', `/${index}`, undefined, { okStatus: [404] }).catch(() => {});
    await JOBS().updateOne({ _id: job._id }, { $set: { status: 'failed', finished_at: new Date(), error: e.message } });
    await STATES().updateOne({ _id: d._id }, { $set: { error: e.message, error_at: new Date() }, $unset: { running_job: '' } });
    console.warn(`[content] could not start indexing ${d._id}: ${e.message}`);
  }
}

/** Sums of the index step's results: docs, rows, passages, pages, files, skipped, languages, a few skip reasons. */
async function statsOf(runId) {
  const items = await col('work_items').find({ run_id: runId, step_id: 'index', status: 'done' }, { projection: { fields: 1, key: 1 } }).toArray();
  const out = { docs: 0, rows: 0, passages: 0, pages: 0, files: 0, skipped: 0, failed_docs: 0, parts: items.length, languages: {}, skipped_examples: [] };
  for (const it of items) {
    const f = it.fields || {};
    for (const k of ['docs', 'rows', 'passages', 'pages', 'files', 'skipped', 'failed_docs']) out[k] += Number(f[k] || 0);
    for (const pair of String(f.langs || '').split(',').filter(Boolean)) {
      const [l, n] = pair.split(':');
      out.languages[l] = (out.languages[l] || 0) + Number(n || 0);
    }
    if (f.skipped && out.skipped_examples.length < 5) out.skipped_examples.push({ item: it.key, reason: f.reason || '' });
  }
  return out;
}

// a worker's error is a Python traceback: its last line is the message people need (e.g. the size limit)
const lastLine = (e) => {
  const text = String(e || '');
  if (!text.includes('Traceback')) return text;
  return (text.trim().split('\n').filter((l) => l.trim()).pop() || text).replace(/^[A-Za-z_][\w.]*: /, '');
};
const firstError = async (runId) => lastLine((await col('work_items').findOne({ run_id: runId, status: 'failed', error: { $nin: [null, ''] } }, { projection: { error: 1 } }))?.error);

/** Jobs whose run ended: switch the alias (full, succeeded), record the index's state; or drop the new index (failed). */
export async function finishJobs() {
  for (const job of await JOBS().find({ status: 'running' }).toArray()) {
    const run = job.run_id ? await Run.findById(job.run_id, { status: 1, error: 1 }).lean() : null;
    if (run && !['succeeded', 'failed', 'cancelled'].includes(run.status)) continue;
    // one API instance finishes it
    const claim = await JOBS().updateOne({ _id: job._id, status: 'running' }, { $set: { status: 'finishing', claimed_at: new Date() } });
    if (!claim.modifiedCount) continue;
    try {
      await finishJob(job, run);
    } catch (e) {
      await JOBS().updateOne({ _id: job._id }, { $set: { status: 'failed', finished_at: new Date(), error: e.message } });
      console.warn(`[content] finishing ${job._id} (${job.urn}): ${e.message}`);
    }
  }
}

async function finishJob(job, run) {
  const alias = aliasOf(job.urn);
  const done = { finished_at: new Date() };
  if (run?.status !== 'succeeded') {
    const error = (await (run && firstError(run._id))) || run?.error || 'the indexing run is gone';
    if (job.mode === 'full' && job.index && job.index !== alias) await es('DELETE', `/${job.index}`, undefined, { okStatus: [404] }).catch(() => {});
    const live = await aliasIndexes(alias).catch(() => []);
    await JOBS().updateOne({ _id: job._id }, { $set: { ...done, status: run?.status === 'cancelled' ? 'cancelled' : 'failed', error: String(error).slice(0, 2000) } });
    await STATES().updateOne({ _id: job.urn }, { $set: { status: live.length ? 'ready' : 'failed', error: String(error).slice(0, 2000), error_at: new Date(), last_job: job._id, last_run_id: job.run_id },
      $unset: { running_job: '' } });
    return;
  }
  const stats = await statsOf(run._id);
  // the newest "updated at" value read: the next indexing reads only rows changed after it
  const wms = (await col('work_items').find({ run_id: run._id, step_id: 'parts', 'meta.wm': { $nin: [null, ''] } }, { projection: { 'meta.wm': 1 } }).toArray()).map((x) => x.meta.wm);
  const st = (await stateOf(job.urn)) || {};
  const watermark = job.mode === 'full' ? highest(wms) : highest([st.watermark, ...wms]);
  await es('POST', `/${job.index}/_refresh`).catch(() => {});
  if (job.mode === 'full') {
    // the new index is complete: people search it from now on; the old one goes
    const old = await aliasIndexes(alias);
    await es('POST', '/_aliases', { actions: [...old.map((index) => ({ remove: { index, alias } })), { add: { index: job.index, alias } }] });
    for (const index of old) if (index !== job.index) await es('DELETE', `/${index}`, undefined, { okStatus: [404] }).catch(() => {});
    // an older job's index left over (a failed finish): gone too
    await dropIndexes(alias, job.index);
  }
  const info = await es('GET', `/_cat/indices/${alias}?format=json&bytes=b&h=index,docs.count,store.size`, undefined, { okStatus: [404] });
  const row = Array.isArray(info.data) ? info.data[0] : null;
  const fields = await columnsOf((await col('datasets').findOne({ _id: job.urn })) || {}).catch(() => []);
  const languages = job.mode === 'full' ? stats.languages : mergeCounts(st.languages || {}, stats.languages);
  await STATES().updateOne({ _id: job.urn }, {
    $set: { alias, index: row?.index || job.index, status: 'ready', docs: Number(row?.['docs.count'] || 0), bytes: Number(row?.['store.size'] || 0), languages,
      last_indexed_at: new Date(), last_job: job._id, last_run_id: run._id, fingerprint: job.fingerprint || null, watermark, error: null, key: job.key, updated: job.updated,
      fields: fields.filter((c) => c.chosen).map((c) => ({ name: c.name, field: c.field, type: c.type })), skipped: stats.skipped, skipped_examples: stats.skipped_examples },
    $unset: { running_job: '' },
  }, { upsert: true });
  await JOBS().updateOne({ _id: job._id }, { $set: { ...done, status: 'done', stats } });
}

/** The highest of watermark values: numbers as numbers, other values (ISO times) as text; null when none. */
export function highest(vals) {
  const list = vals.filter((v) => v !== null && v !== undefined && v !== '');
  if (!list.length) return null;
  const num = list.every((v) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)));
  return list.reduce((a, b) => (num ? Number(b) > Number(a) : String(b) > String(a)) ? b : a);
}

const mergeCounts = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] || 0) + v;
  return out;
};

/** Start queued jobs while fewer than `concurrent` run (oldest first). */
export async function startJobs() {
  const lim = await limits();
  let running = await JOBS().countDocuments({ status: { $in: ['running', 'finishing'] } });
  while (running < Math.max(1, lim.concurrent)) {
    const next = await JOBS().findOneAndUpdate(
      { status: 'queued', urn: { $nin: await JOBS().distinct('urn', { status: { $in: ['running', 'finishing'] } }) } },
      { $set: { status: 'starting', claimed_at: new Date() } }, { sort: { created_at: 1 }, returnDocument: 'after' },
    );
    const job = next?.value !== undefined ? next.value : next; // driver versions differ
    if (!job) break;
    await startJob(job);
    running += 1;
  }
}

// ---------------------------------------------------------------- the hourly check (changes made outside IDCP)

let checking = null;

/**
 * Compare each searchable dataset with what was indexed (row count and newest "updated at" of a table, file names,
 * sizes and tags of a folder, the latest version of an exported dataset) and queue an indexing where it changed.
 * → {checked, changed: [urn], errors}.
 */
export function checkNow() {
  checking ||= (async () => {
    const out = { checked: 0, changed: [], errors: {} };
    try {
      const busy = new Set(await JOBS().distinct('urn', { status: { $in: ['queued', 'starting', 'running', 'finishing'] } }));
      const list = await col('datasets').find({ 'search.enabled': true }).toArray();
      const states = new Map((await STATES().find({ _id: { $in: list.map((d) => d._id) } }).toArray()).map((s) => [s._id, s]));
      const todo = [];
      for (const d of list) {
        const st = states.get(d._id);
        if (busy.has(d._id) || !st?.last_indexed_at) continue; // being indexed, or never indexed yet (a job does)
        if (d.kind === 'asset') {
          const v = (await col('assets').findOne({ name: d.path || d.name, deleted: { $ne: true } }, { projection: { latest_version: 1 } }))?.latest_version;
          out.checked += 1;
          if (`version:${v}` !== st.fingerprint?.fp) { out.changed.push(d._id); await queueJob(d._id, { mode: 'full', reason: 'check' }); }
          continue;
        }
        let src;
        try { src = await sourceOf(d); } catch { continue; }
        todo.push({ d, st, src, updated: st.updated ?? null });
      }
      for (let i = 0; i < todo.length; i += 25) {
        const part = todo.slice(i, i + 25);
        const names = [...new Set(part.map((x) => x.src.datasource).filter(Boolean))];
        const res = await contentCheck({ storage: await storageMap(), datasources: await datasourceMap(names), datasets: part.map((x) => ({ urn: x.d._id, source: x.src, updated: x.updated })) });
        for (const x of part) {
          const r = res[x.d._id] || { error: 'no answer' };
          out.checked += 1;
          await STATES().updateOne({ _id: x.d._id }, { $set: { checked_at: new Date(), check_error: r.error || null } });
          if (r.error) { out.errors[x.d._id] = r.error; continue; }
          if (r.fp === x.st.fingerprint?.fp) continue;
          // only the changes when rows were added or changed (not removed: a full one drops removed rows)
          const fewer = r.rows !== null && r.rows !== undefined && x.st.fingerprint?.rows !== undefined && x.st.fingerprint?.rows !== null && r.rows < x.st.fingerprint.rows;
          out.changed.push(x.d._id);
          await queueJob(x.d._id, { mode: fewer ? 'full' : 'auto', reason: 'check' });
        }
      }
      await col('search_state').updateOne({ _id: 'content_check' }, { $set: { at: new Date(), checked: out.checked, changed: out.changed.length, errors: Object.keys(out.errors).length } }, { upsert: true });
      if (out.changed.length) console.log(`[content] the hourly check found ${out.changed.length} changed dataset(s): indexing them again`);
    } finally {
      checking = null;
    }
    return out;
  })();
  return checking;
}

/**
 * Admin → Settings → Search gave the node another address: the content indexes are not there. Every searchable
 * dataset is indexed again on the new node, one after another (the usual limits); until then its search says
 * "being indexed". The indexes on the old node are left there (it may be gone).
 */
export async function nodeMoved(by = null) {
  await JOBS().updateMany({ status: { $in: ['queued', 'starting'] } }, { $set: { status: 'cancelled', finished_at: new Date(), error: 'the search node changed' } });
  await STATES().updateMany({}, { $set: { status: 'building', index: null, watermark: null, moved_at: new Date() }, $unset: { running_job: '' } });
  await col('search_state').deleteOne({ _id: 'content_orphans' });
  const list = await col('datasets').find({ 'search.enabled': true }, { projection: { _id: 1 } }).toArray();
  for (const d of list) await queueJob(d._id, { mode: 'full', reason: 'server', by });
  return list.length;
}

/** The node was turned on again (same address): changes made meanwhile are looked for at the next tick. */
export const nodeBack = () => col('search_state').updateOne({ _id: 'content_check' }, { $set: { at: new Date(0) } }, { upsert: true });

/** Every scheduler tick (the leader): finish ended jobs, start queued ones, the check when due. Never throws. */
export async function contentTick() {
  if (!searchOn()) return;
  try {
    // an API instance stopped while starting or finishing a job: another one does it again
    const stale = new Date(Date.now() - 10 * 60_000);
    await JOBS().updateMany({ status: 'starting', claimed_at: { $lt: stale } }, { $set: { status: 'queued' } });
    await JOBS().updateMany({ status: 'finishing', claimed_at: { $lt: stale } }, { $set: { status: 'running' } });
    await finishJobs();
    await startJobs();
    await sweepOrphans().catch(() => {});
    const lim = await limits();
    const last = (await col('search_state').findOne({ _id: 'content_check' }))?.at;
    const every = lim.check_minutes * 60_000;
    if (!checking && (!last || Date.now() - new Date(last).getTime() >= every)) checkNow().catch((e) => console.warn(`[content] check: ${e.message}`));
  } catch (e) {
    if (!(e instanceof SearchDown)) console.warn(`[content] ${e.message}`);
  }
}

// ---------------------------------------------------------------- searching

const HIT_SOURCE = ['kind', 'row', 'item', 'file', 'uri', 'page', 'part', 'col', 'lang', 'c', 'long', 'text'];
const words = (q) => String(q || '').trim().slice(0, 500);
const analyzeCache = new Map();

/** The word forms of a query in a language (for highlights of the second layer: "invoice" marks "invoices"). */
async function stemsOf(q, langs) {
  const out = new Set();
  for (const l of langs.slice(0, 3)) {
    const k = `${l}|${q}`;
    if (!analyzeCache.has(k)) {
      if (analyzeCache.size > 2000) analyzeCache.clear();
      const r = await es('POST', '/_analyze', { analyzer: LANGS[l], text: q }).catch(() => null);
      analyzeCache.set(k, (r?.data?.tokens || []).map((t) => t.token).filter((t) => t.length >= 3));
    }
    for (const t of analyzeCache.get(k)) out.add(t);
  }
  return [...out].slice(0, 12);
}

const escapeQs = (s) => s.replace(/[+\-=&|><!(){}[\]^"~*?:\\/]/g, '\\$&');

/**
 * The query: both layers (ICU words over every text column and passage; the word forms of the detected languages),
 * every word must appear; a column (by field) narrows it to that column; filters: [{column, field, type, op, value}].
 */
export function contentQuery(q, { field = null, filters = [] } = {}) {
  const must = [];
  const filter = [];
  const text = words(q);
  if (text) {
    const l1 = field ? [`c.${field}`] : ['all', 'text', 'file.text'];
    const layer1 = { multi_match: { query: text, fields: l1, operator: 'and', lenient: true } }; // lenient: a word against a number or date column matches nothing (no error)
    const layer2 = { multi_match: { query: text, fields: ['stem_*'], operator: 'and', lenient: true } };
    const inPassage = field ? { bool: { filter: [{ term: { col: field } }], must: [{ match: { text: { query: text, operator: 'and' } } }] } } : null;
    const stemIn = field ? { bool: { must: [layer2], should: [{ exists: { field: `c.${field}` } }, { term: { col: field } }], minimum_should_match: 1 } } : layer2;
    must.push({ bool: { should: [layer1, stemIn, ...(inPassage ? [inPassage] : []),
      { multi_match: { query: text, type: 'phrase', fields: [field ? `c.${field}` : 'all'], boost: 2, lenient: true } }, ...(field ? [] : [{ match_phrase: { text: { query: text, boost: 2 } } }])], minimum_should_match: 1 } });
  } else must.push({ match_all: {} });
  for (const f of filters) {
    const path = `c.${f.field}`;
    if (f.type === 'number' || f.type === 'integer' || f.type === 'date') {
      const r = {};
      if (f.gte !== undefined && f.gte !== '') r.gte = f.gte;
      if (f.lte !== undefined && f.lte !== '') r.lte = f.lte;
      if (Object.keys(r).length) filter.push({ range: { [path]: r } });
    } else if (f.type === 'boolean') filter.push({ term: { [path]: f.value === true || f.value === 'true' } });
    else if (f.value !== undefined && f.value !== '') filter.push({ match: { [path]: { query: String(f.value), operator: 'and', lenient: true } } });
  }
  return { bool: { must, filter } };
}

async function highlightOf(q, field, langs) {
  const text = words(q);
  if (!text) return undefined;
  const stems = await stemsOf(text, langs);
  const fields = field ? [`c.${field}`, 'text'] : ['c.*', 'text', 'file.text'];
  const should = [{ multi_match: { query: text, fields, lenient: true } }];
  if (stems.length) should.push({ query_string: { query: stems.map((t) => `${escapeQs(t)}*`).join(' OR '), fields, analyze_wildcard: false, lenient: true } });
  return { ...ES_HL, require_field_match: false, highlight_query: { bool: { should } },
    fields: Object.fromEntries(fields.map((f) => [f, f === 'text' ? { fragment_size: 240, number_of_fragments: 2 } : { fragment_size: 160, number_of_fragments: 1 }])) };
}

/** One hit as the UI shows it: the row's values (column names, not fields), or the passage, with the marked words. */
function hitOf(h, ds) {
  const s = h._source || {};
  const byField = new Map((ds.fields || []).map((f) => [f.field, f.name]));
  const name = (f) => byField.get(f) || f;
  const hl = h.highlight || {};
  const columns = Object.entries(hl).filter(([k]) => k.startsWith('c.') && !k.endsWith('.kw')).map(([k, v]) => ({ column: name(k.slice(2)), text: marks(v[0]) }));
  return {
    id: h._id, urn: ds.urn, dataset: ds.name, kind: s.kind, row: s.row, item: s.item, file: s.file || null, uri: s.uri || null, page: s.page ?? null, part: s.part ?? null,
    column: s.col ? name(s.col) : null, lang: s.lang || null, score: h._score,
    values: s.kind === 'row' ? Object.fromEntries(Object.entries(s.c || {}).slice(0, 40).map(([k, v]) => [name(k), v])) : undefined,
    long: s.long ? Object.fromEntries(Object.entries(s.long).map(([k, v]) => [name(k), v])) : undefined,
    text: s.kind === 'passage' ? (hl.text ? hl.text.map(marks).join(' … ') : String(s.text || '').slice(0, 300)) : undefined,
    highlight: { columns, file: marks(hl['file.text']?.[0]) },
  };
}

const unavailable = (note) => ({ available: false, note, total: 0, hits: [] });
const nodeNote = () => (searchOn() ? 'unavailable' : 'not_configured');

/** The filters of a request: [{column, gte, lte, value}] with each column's field and type in this dataset. */
function resolveFilters(list, fields) {
  return (Array.isArray(list) ? list : []).slice(0, 10).map((f) => {
    const c = fields.find((x) => x.name === f.column);
    return c ? { ...f, field: c.field, type: c.type } : null;
  });
}

/** Search in one dataset: {q, column, filters: [{column, gte, lte, value}], from, size}. */
export async function searchDataset(urn, user, { q = '', column = '', filters = [], from = 0, size = 20 } = {}) {
  const d = await datasetOr404(urn);
  if (!(await mayReadContent(user, d))) throw new HttpError(403, `you may not search the content of ${d.name}: only people who may use its data source can`);
  if (!d.search?.enabled) throw new HttpError(400, `content search is off for ${d.name}`);
  if (!searchOn()) return unavailable('not_configured');
  const st = await stateOf(urn);
  if (!st?.index) return { ...unavailable('building'), available: true, building: true };
  const fields = st.fields || [];
  const col_ = column ? fields.find((f) => f.name === column) : null;
  if (column && !col_) throw new HttpError(400, `${d.name} has no searchable column "${column}"`);
  const fl = resolveFilters(filters, fields);
  if (fl.some((x) => !x)) throw new HttpError(400, `${d.name} has no searchable column for one of the filters`);
  const langs = Object.entries(st.languages || {}).filter(([l]) => LANGS[l]).sort((a, b) => b[1] - a[1]).map(([l]) => l);
  try {
    const body = { query: contentQuery(q, { field: col_?.field, filters: fl }), from, size, track_total_hits: true, _source: HIT_SOURCE,
      highlight: await highlightOf(q, col_?.field, langs) };
    const { data } = await es('POST', `/${st.alias}/_search`, body, { timeout: Math.max(node().timeout_ms, 8000) });
    const ds = { urn, name: d.name, fields };
    return { available: true, total: data.hits.total.value, hits: data.hits.hits.map((h) => hitOf(h, ds)), fields };
  } catch (e) {
    if (e instanceof SearchDown) return unavailable('unavailable');
    throw e;
  }
}

/** A row's document (a passage links to its row): its values and how many passages it has. */
export async function rowOf(urn, user, row) {
  const d = await datasetOr404(urn);
  if (!(await mayReadContent(user, d))) throw new HttpError(403, `you may not search the content of ${d.name}: only people who may use its data source can`);
  const st = await stateOf(urn);
  if (!st?.alias) throw new HttpError(404, 'row not found');
  try {
    const { data } = await es('POST', `/${st.alias}/_search`, { size: 1, query: { bool: { filter: [{ term: { row: String(row) } }, { term: { kind: 'row' } }] } }, _source: HIT_SOURCE });
    const h = data.hits.hits[0];
    if (!h) throw new HttpError(404, 'row not found');
    return hitOf(h, { urn, name: d.name, fields: st.fields || [] });
  } catch (e) {
    if (e instanceof SearchDown) throw new HttpError(503, 'content search is unavailable: the search node is not reachable');
    throw e;
  }
}

/** The searchable datasets a person may search (the Contents tab's choice): [{urn, name, kind, docs, status, fields}]. */
export async function searchableFor(user) {
  const list = await col('datasets').find({ 'search.enabled': true }, { projection: { name: 1, kind: 1, system: 1, owners: 1 } }).sort({ name: 1 }).toArray();
  const states = new Map((await STATES().find({ _id: { $in: list.map((d) => d._id) } }, { projection: { status: 1, docs: 1, fields: 1, index: 1 } }).toArray()).map((s) => [s._id, s]));
  const out = [];
  for (const d of list) {
    if (!(await mayReadContent(user, d))) continue;
    const s = states.get(d._id) || {};
    out.push({ urn: d._id, name: d.name, kind: d.kind, docs: s.docs || 0, status: s.index ? 'ready' : s.status || 'building', fields: s.fields || [] });
  }
  return out;
}

/**
 * The Contents tab: search several datasets at once. {q, datasets: [urn] | ['*'] (all the person may search), column,
 * filters, from, size} → {total, hits (each labelled with its dataset), counts: [{urn, name, count}], left_out: [{urn,
 * name, reason: no_column | building | not_allowed}]}. A column (or a filter's column) applies to the datasets that
 * have it; the others are left out, with a note.
 */
export async function searchMany(user, { q = '', datasets = ['*'], column = '', filters = [], from = 0, size = 20 } = {}) {
  if (!searchOn()) return { ...unavailable('not_configured'), counts: [], left_out: [] };
  const mine = await searchableFor(user);
  const all = datasets.includes('*');
  const wanted = all ? mine : mine.filter((d) => datasets.includes(d.urn));
  const leftOut = all ? [] : datasets.filter((u) => !mine.some((d) => d.urn === u)).map((urn) => ({ urn, name: urn, reason: 'not_allowed' }));
  const states = new Map((await STATES().find({ _id: { $in: wanted.map((d) => d.urn) } }).toArray()).map((s) => [s._id, s]));
  const used = [];
  const queries = [];
  for (const d of wanted) {
    const st = states.get(d.urn);
    if (!st?.index) { leftOut.push({ urn: d.urn, name: d.name, reason: 'building' }); continue; }
    const fields = st.fields || [];
    const c = column ? fields.find((f) => f.name === column) : null;
    const fl = resolveFilters(filters, fields);
    if ((column && !c) || fl.some((x) => !x)) { leftOut.push({ urn: d.urn, name: d.name, reason: 'no_column' }); continue; }
    used.push({ ...d, st, fields });
    // each dataset's own query (its column's field, its filters' types), limited to its index
    queries.push({ bool: { filter: [{ term: { _index: st.index } }], must: [contentQuery(q, { field: c?.field, filters: fl })] } });
  }
  if (!used.length) return { available: true, total: 0, hits: [], counts: [], left_out: leftOut };
  try {
    const langs = [...new Set(used.flatMap((d) => Object.entries(d.st.languages || {}).filter(([l]) => LANGS[l]).sort((a, b) => b[1] - a[1]).map(([l]) => l)))];
    const field = column ? used[0].fields.find((f) => f.name === column)?.field : null;
    const body = { query: { bool: { should: queries, minimum_should_match: 1 } }, from, size, track_total_hits: true, _source: HIT_SOURCE,
      highlight: await highlightOf(q, field, langs), aggs: { by: { terms: { field: '_index', size: 1000 } } } };
    const { data } = await es('POST', `/${PREFIX()}-*/_search?ignore_unavailable=true`, body, { timeout: Math.max(node().timeout_ms, 10000) });
    const byIndex = new Map(used.map((d) => [d.st.index, d]));
    const hits = data.hits.hits.map((h) => { const d = byIndex.get(h._index); return d ? hitOf(h, { urn: d.urn, name: d.name, fields: d.fields }) : null; }).filter(Boolean);
    const counts = data.aggregations.by.buckets.map((b) => ({ urn: byIndex.get(b.key)?.urn, name: byIndex.get(b.key)?.name, count: b.doc_count })).filter((x) => x.urn);
    return { available: true, total: data.hits.total.value, hits, counts, left_out: leftOut, searched: used.length };
  } catch (e) {
    if (e instanceof SearchDown) return { ...unavailable('unavailable'), counts: [], left_out: leftOut };
    throw e;
  }
}

// ---------------------------------------------------------------- Admin → Settings → Search

/** Every searchable dataset with its index's size and state, and the limits. */
/** The size and documents of every content index now ({index: {docs, bytes}}); {} when the node does not answer.
 *  Read live: the figures stored at the end of an indexing can be taken before the node counted the new index. */
async function liveSizes(pattern = `${PREFIX()}-*`) {
  if (!searchOn()) return {};
  try {
    const { data } = await es('GET', `/_cat/indices/${pattern}?format=json&bytes=b&h=index,docs.count,store.size`, undefined, { okStatus: [404] });
    return Object.fromEntries((Array.isArray(data) ? data : []).map((x) => [x.index, { docs: Number(x['docs.count'] || 0), bytes: Number(x['store.size'] || 0) }]));
  } catch {
    return {};
  }
}

export async function adminList() {
  const list = await col('datasets').find({ 'search.enabled': true }, { projection: { name: 1, kind: 1, search: 1, owners: 1 } }).sort({ name: 1 }).toArray();
  const states = new Map((await STATES().find({}).toArray()).map((s) => [s._id, s]));
  const running = new Map((await JOBS().find({ status: { $in: ['queued', 'starting', 'running', 'finishing'] } }).toArray()).map((j) => [j.urn, j]));
  const live = await liveSizes();
  const rows = list.map((d) => {
    const st = states.get(d._id) || {};
    const s = { ...st, ...(st.index && live[st.index]) };
    const j = running.get(d._id);
    return { urn: d._id, name: d.name, kind: d.kind, owners: d.owners || [], enabled_by: d.search?.by, enabled_at: d.search?.at, status: j ? j.status === 'queued' ? 'queued' : 'indexing' : s.status || 'building',
      docs: s.docs || 0, bytes: s.bytes || 0, last_indexed_at: s.last_indexed_at || null, error: s.error || null, run_id: j?.run_id || s.last_run_id || null };
  });
  const check = await col('search_state').findOne({ _id: 'content_check' });
  return { datasets: rows, total_bytes: rows.reduce((a, r) => a + r.bytes, 0), limits: await limits(), check: check ? { at: check.at, checked: check.checked, changed: check.changed, errors: check.errors } : null,
    running: await JOBS().countDocuments({ status: { $in: ['running', 'finishing'] } }), queued: await JOBS().countDocuments({ status: 'queued' }) };
}

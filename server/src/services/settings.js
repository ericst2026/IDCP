/**
 * Platform settings an admin changes in the app (Admin → Settings): one document, merged over defaults that come
 * from the environment (so a fresh installation behaves as before). Read often, so cached for a few seconds.
 */
import { col } from '../config/db.js';
import { config } from '../config/env.js';

export const DEFAULTS = () => ({
  timezone: config.timezone, // every schedule (flows' cron, backup, cleanup) runs in this zone
  // dates and times for people who have not chosen (Account → Preferences): dots 2026.12.31. / 2026.12.31 14:05:09,
  // iso 2026-12-31, slash 2026/12/31, dmy 31/12/2026, mdy 12/31/2026 (all with HH:mm:ss)
  date_format: 'dots',
  default_language: 'en', // the UI language of people who have not chosen one (utils/languages.js)
  // the UI languages besides English (Admin → Settings → Translation): [{code, label, name, by, at}]; those with files in
  // the source are put in it the first time (ui_languages_listed), and can be taken out like any other (utils/languages.js)
  ui_languages: [],
  ui_languages_listed: false,
  allow_registration: config.allowRegistration,
  default_work_storage: config.runRootBackend,
  password_min_length: 8,
  search_memory_minutes: 60, // how long tables remember their search, for users who have not chosen
  storage_check_minutes: Math.round(config.storageCheckMs / 60_000),
  storage_measure_hours: Math.round(config.storageMeasureMs / 3_600_000),
  max_runs_per_user: 0, // running or queued runs one user may have at once (0: no limit)
  stuck_minutes: 30, // a running run with no finished item for this long is "stuck"
  upload_max_mb: 2048, // the largest single file people may upload in Storage → Browse
  // logo (a data: URL), names and browser tab title; empty = the built-in ones
  branding: { logo: '', name: '', title: '' },
  // the sign-in page's texts; empty = the built-in text in the reader's language
  login_page: { headline: '', highlight: '', tagline: '', footer_logo: '', footer_left: '', footer_right: '', features: [] }, // features: [{title, text}] x4
  // webhooks: where else notifications go: [{id, type: webhook | mattermost | pmis, name, url, token (sealed), events: [...] | ['*']}]; history_days: how long the bell's notifications are kept;
  // sound: when browsers play the alarm sound (Admin → Settings → Notifications): off | all | problems
  notify: { webhooks: [], history_days: 90, sound: 'all' },
  // other systems whose accounts can sign in (Admin → Settings → Accounts): [{id, type: pmis | mattermost, name, url, token (sealed), enabled}]
  account_sources: [],
  // Admin → Settings → Search. The search server (Elasticsearch with the ICU plugin; services/searchNode.js): on or off
  // (off: search uses MongoDB only, content search is unavailable), address, sign-in (none | basic | api_key; password
  // and key sealed, never sent back), certificate check, the address the indexing runs on Ray use (empty: the same),
  // the longest wait for an answer; minutes between the metadata index's comparisons with MongoDB
  search: { enabled: Boolean(config.searchUrl), url: config.searchUrl, auth: 'none', user: '', password: '', api_key: '', verify_tls: true,
    workers_url: config.searchUrlForWorkers, timeout_ms: config.searchTimeoutMs, reconcile_minutes: config.searchReconcileMinutes },
  // scans of data sources and storage backends for tables: one schedule for all, in the schedules' time zone (a source
  // may have its own: its Tables tab); the longest scan, the most tables (or folders) one scan lists, scans at once
  scan: { cron: '0 3 * * *', max_minutes: Math.max(1, Math.round(config.scanMaxSeconds / 60)), max_tables: 5000, concurrent: config.scanConcurrent },
  // content search: searchable datasets at most, index size per dataset, indexing runs at the same time, CPUs per
  // indexing run, minutes between checks for changes made outside IDCP, passage length and overlap (characters), the
  // column tags that mean personal data (such columns are left out unless the owner picks them)
  content_search: { max_datasets: 300, max_index_mb: 2048, concurrent: 1, cpus: 1, check_minutes: config.contentCheckMinutes || 60,
    passage_chars: 1000, passage_overlap: 100, personal_tags: ['pii', 'personal', 'personal-data'] },
  // Admin → Settings → Translation: the model that suggests UI translations (translate mode, bulk translation):
  // servers [{id, url: an OpenAI-compatible chat API (vLLM: http://host:8000/v1), model, api_key (sealed), enabled}]
  // that share the work, each with its own prompt or none; the shared prompt ('': routes/i18n.js DEFAULT_PROMPT);
  // temperature, requests at once per server, texts per request, the longest wait (seconds), extra request fields (JSON)
  translation: { servers: [], prompt: '', temperature: 0.2, concurrency: 4, batch_size: 40, timeout_s: 300, extra: '' },
  backup: { enabled: false, cron: '0 2 * * *', backend: 'warm', path: 'backups', include_secrets: false, keep: 7 },
  cleanup: { enabled: false, cron: '0 3 * * *', older_than_days: 30, keep_last_per_flow: 5 },
});

const docs = () => col('settings');
let cache = null;
let cachedAt = 0;
let tz = offsetOf(config.timezone) || 'UTC';

/** The schedules' time zone in effect (kept up to date by settings()). */
export const scheduleTimezone = () => tz;

/** Is this a time zone the server takes? "UTC" or a UTC offset such as "+09:00" (what Admin → Settings offers). */
export function validTimezone(name) {
  return name === 'UTC' || /^[+-](0\d|1[0-4]):[0-5]\d$/.test(String(name)); // UTC-14:00 … UTC+14:00
}

/** A zone name kept by older settings or IDFP_TIMEZONE becomes its UTC offset today ("UTC", "+09:00"); else null. */
export function offsetOf(name) {
  if (validTimezone(name)) return name;
  try {
    const part = new Intl.DateTimeFormat('en', { timeZone: String(name), timeZoneName: 'longOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
    const off = String(part || '').replace(/^GMT/, '');
    return off ? (validTimezone(off) ? off : null) : 'UTC';
  } catch {
    return null;
  }
}

/** The settings in effect: stored values over the defaults (nested objects merged one level deep). */
// settings no longer used, still in older documents: read harmlessly (skipped). catalog_enabled: the catalog is always on
const RETIRED = new Set(['catalog_enabled']);

export async function settings() {
  if (cache && Date.now() - cachedAt < 5000) return cache;
  const stored = (await docs().findOne({ _id: 'platform' })) || {};
  const d = DEFAULTS();
  const out = { ...d };
  for (const [k, v] of Object.entries(stored)) {
    if (k === '_id' || k === 'updated_at' || k === 'updated_by' || RETIRED.has(k)) continue;
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && d[k] && typeof d[k] === 'object' ? { ...d[k], ...v } : v;
  }
  out.updated_at = stored.updated_at || null;
  out.updated_by = stored.updated_by || null;
  out.timezone = offsetOf(out.timezone) || 'UTC';
  tz = out.timezone;
  cache = out;
  cachedAt = Date.now();
  for (const fn of listeners) {
    try { fn(out); } catch (e) { console.warn(`[settings] ${e.message}`); }
  }
  return out;
}

/** Call fn with the settings each time they are read from MongoDB (e.g. the search node in effect: searchNode.js). */
const listeners = [];
export function onSettings(fn) {
  listeners.push(fn);
  if (cache) fn(cache);
}

/** Read the settings again at the next use (after a change made without updateSettings, e.g. re-sealed tokens). */
export const forgetSettings = () => { cache = null; };

/** Store some settings (only known keys); returns the settings in effect. */
export async function updateSettings(patch, user) {
  const known = Object.keys(DEFAULTS());
  const set = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => known.includes(k)));
  await docs().updateOne({ _id: 'platform' }, { $set: { ...set, updated_at: new Date(), updated_by: user } }, { upsert: true });
  cache = null;
  return settings();
}

/** Internal state of the maintenance jobs (last backup, last cleanup, ...), kept apart from what admins edit. */
export async function jobState(key, value) {
  if (value === undefined) return (await docs().findOne({ _id: `job:${key}` })) || {};
  await docs().updateOne({ _id: `job:${key}` }, { $set: { ...value, updated_at: new Date() } }, { upsert: true });
  return value;
}

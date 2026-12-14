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
  default_language: 'en', // the UI language of people who have not chosen one (en, zh, fr)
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
  backup: { enabled: false, cron: '0 2 * * *', backend: 'warm', path: 'backups', include_secrets: false, keep: 7 },
  cleanup: { enabled: false, cron: '0 3 * * *', older_than_days: 30, keep_last_per_flow: 5 },
});

const docs = () => col('settings');
let cache = null;
let cachedAt = 0;
let tz = config.timezone;

/** The schedules' time zone in effect (kept up to date by settings()). */
export const scheduleTimezone = () => tz;

/** Is this a time zone the server knows? "UTC", a UTC offset such as "+09:00" (what Admin → Settings offers), or a zone name (older settings). */
export function validTimezone(name) {
  if (/^[+-]\d\d:\d\d$/.test(String(name))) return /^[+-](0\d|1[0-4]):[0-5]\d$/.test(String(name)); // UTC-14:00 … UTC+14:00
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(name) });
    return Boolean(name);
  } catch {
    return false;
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
  if (validTimezone(out.timezone)) tz = out.timezone;
  cache = out;
  cachedAt = Date.now();
  return out;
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

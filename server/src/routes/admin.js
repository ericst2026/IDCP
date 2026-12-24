/**
 * Admin pages' API: audit log, settings (with notifications, backup and cleanup), usage report, backups, cleanup.
 */
import express, { Router } from 'express';
import { importPeople, integrationErrors, sealTokens, SOURCE_TYPES, TARGET_TYPES, testEntry, withoutTokens } from '../services/integrations.js';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit, Run } from '../models/index.js';
import { cleanupCandidates, cronProblem, listBackups, nextCron, runBackup, runCleanup } from '../services/maintenance.js';
import { config } from '../config/env.js';
import { ensureInbox, EVENTS, markNotificationsSeen, myNotifications, notificationHistory } from '../services/notify.js';
import { DEFAULTS, jobState, scheduleTimezone, settings, updateSettings, validTimezone } from '../services/settings.js';
import { seal, secretsStatus } from '../services/secrets.js';
import { AUTH_TYPES, testNode } from '../services/searchNode.js';
import { nodeChanged } from '../services/searchIndex.js';
import { nodeBack, nodeMoved } from '../services/contentIndex.js';
import { escapeRegex, HttpError } from '../utils/util.js';
import { langOf, translate } from '../utils/i18n.js';
import { allLanguages, UI_LANGUAGES } from '../utils/languages.js';
import crypto from 'node:crypto';

const r = Router();
const admin = requireRole('admin');

// ---------------------------------------------------------------- my notifications (everyone)

r.get('/notifications', async (req, res) => {
  const out = await myNotifications(req.user);
  const lang = langOf(req.get('accept-language'));
  if (lang) out.items = out.items.map((n) => ({ ...n, text: translate(n.text, lang) }));
  res.json(out);
});
r.post('/notifications/seen', async (req, res) => { await markNotificationsSeen(req.user); res.json({ ok: true }); });

/** All my notifications (the history page; the bell shows only the latest). */
r.get('/notifications/history', async (req, res) => {
  const out = await notificationHistory(req.user, req.query);
  const lang = langOf(req.get('accept-language'));
  if (lang) out.rows = out.rows.map((n) => ({ ...n, text: translate(n.text, lang) }));
  res.json(out);
});

// ---------------------------------------------------------------- the alarm sound (an MP3 an admin uploads)

const SOUND_MAX = 2 * 1024 * 1024;
/** The alarm sound browsers play for new notifications. */
r.get('/notifications/sound', async (req, res) => {
  const s = await col('settings').findOne({ _id: 'alarm_sound' });
  if (!s?.data) throw new HttpError(404, 'no alarm sound has been uploaded');
  res.set('Content-Type', s.type || 'audio/mpeg').set('Cache-Control', 'private, max-age=86400').send(Buffer.from(s.data.buffer ?? s.data));
});
r.put('/admin/notifications/sound', admin, express.raw({ type: () => true, limit: SOUND_MAX }), async (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  // an MP3 starts with an ID3 tag or an MPEG frame header (11 set bits)
  const mp3 = buf.length > 4 && (buf.subarray(0, 3).toString('latin1') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
  if (!mp3) throw new HttpError(400, 'the alarm sound must be an MP3 file');
  const name = String(req.query.name || 'alarm.mp3').slice(0, 120);
  await col('settings').updateOne({ _id: 'alarm_sound' }, { $set: { data: buf, type: 'audio/mpeg', name, size: buf.length, updated_at: new Date(), updated_by: req.user.email } }, { upsert: true });
  await audit(req.user.email, 'settings.sound', name, { size: buf.length });
  res.json({ name, size: buf.length });
});
r.delete('/admin/notifications/sound', admin, async (req, res) => {
  await col('settings').deleteOne({ _id: 'alarm_sound' });
  await audit(req.user.email, 'settings.sound', 'removed');
  res.json({ ok: true });
});

// ---------------------------------------------------------------- audit log (server-side paging, like Runs)

const AUDIT_SORTS = { ts: 'ts', user: 'user', action: 'action', target: 'target' };
r.get('/admin/audit', admin, async (req, res) => {
  const q = {};
  if (req.query.user) q.user = String(req.query.user);
  if (req.query.action) q.action = String(req.query.action);
  if (req.query.since) q.ts = { $gte: new Date(Date.now() - Number(req.query.since) * 86_400_000) };
  const words = String(req.query.q || '').trim().split(/\s+/).filter(Boolean);
  if (words.length) {
    q.$and = words.map((w) => {
      const rx = { $regex: escapeRegex(w), $options: 'i' };
      return { $or: [{ user: rx }, { action: rx }, { target: rx }] };
    });
  }
  const size = Math.min(Math.max(Number(req.query.size) || 25, 1), 250);
  const page = Math.max(Number(req.query.page) || 0, 0);
  const field = AUDIT_SORTS[req.query.sort] || 'ts';
  const dir = Number(req.query.dir) === 1 ? 1 : -1;
  const [rows, total, users, actions] = await Promise.all([
    col('audit').find(q).sort({ [field]: dir, _id: dir }).skip(page * size).limit(size).toArray(),
    col('audit').countDocuments(q),
    col('audit').distinct('user'),
    col('audit').distinct('action'),
  ]);
  res.json({ rows: rows.map(({ _id, ...x }) => ({ id: String(_id), ...x })), total, facets: { user: users.filter(Boolean).sort(), action: actions.sort() } });
});

// ---------------------------------------------------------------- settings

/** The settings as the browser gets them: tokens, the search node's password and API key never (only whether set). */
const shown = (s) => ({ ...s, notify: { ...s.notify, webhooks: withoutTokens(s.notify.webhooks) }, account_sources: withoutTokens(s.account_sources),
  search: { ...s.search, password: '', api_key: '', password_set: Boolean(s.search?.password), api_key_set: Boolean(s.search?.api_key) },
  translation: { ...s.translation, servers: (s.translation?.servers || []).map(({ api_key: key, ...x }) => ({ ...x, api_key: '', api_key_set: Boolean(key) })) } });

r.get('/admin/settings', admin, async (req, res) => {
  const s = await settings();
  res.json({ settings: shown(s), integration_errors: integrationErrors(), events: EVENTS,
    alarm_sound: await col('settings').findOne({ _id: 'alarm_sound' }, { projection: { _id: 0, data: 0 } }), backup_state: await jobState('backup'), cleanup_state: await jobState('cleanup'), timezone: scheduleTimezone(), secrets: secretsStatus(),
    next_backup: s.backup.enabled ? nextCron(s.backup.cron) : null, next_cleanup: s.cleanup.enabled ? nextCron(s.cleanup.cron) : null, next_scan: nextCron(s.scan.cron),
    // the first values (from the environment), shown next to the Search tab's fields
    defaults: (({ search, scan, content_search }) => ({ search, scan, content_search }))(DEFAULTS()) });
});

r.put('/admin/settings', admin, async (req, res) => {
  const b = req.body || {};
  // a whole number, brought into its bounds; text (or nothing) is refused: NaN would be stored and read as "no limit"
  const num = (v, lo, hi, what = 'the value') => {
    const n = typeof v === 'string' && !v.trim() ? NaN : Number(v);
    if (v === null || typeof v === 'boolean' || !Number.isFinite(n)) throw new HttpError(400, `${what} must be a number`);
    return Math.min(Math.max(Math.round(n), lo), hi);
  };
  const patch = {};
  if ('timezone' in b) {
    if (!validTimezone(b.timezone)) throw new HttpError(400, `unknown time zone "${b.timezone}"`);
    patch.timezone = String(b.timezone);
  }
  if ('default_language' in b) {
    const all = await allLanguages();
    if (!all.includes(b.default_language)) throw new HttpError(400, `default language must be one of ${all.join(', ')}`);
    patch.default_language = b.default_language;
  }
  if ('date_format' in b) {
    if (!['dots', 'iso', 'slash', 'dmy', 'mdy'].includes(b.date_format)) throw new HttpError(400, 'unknown date format');
    patch.date_format = b.date_format;
  }
  // catalog_enabled: gone (the data catalog is always on); an older client sending it is ignored
  if ('allow_registration' in b) patch.allow_registration = b.allow_registration === true;
  if ('password_min_length' in b) patch.password_min_length = num(b.password_min_length, 6, 64, 'password_min_length');
  if ('search_memory_minutes' in b) patch.search_memory_minutes = num(b.search_memory_minutes, 0, 10080, 'search_memory_minutes');
  if ('storage_check_minutes' in b) patch.storage_check_minutes = num(b.storage_check_minutes, 1, 1440, 'storage_check_minutes');
  if ('storage_measure_hours' in b) patch.storage_measure_hours = num(b.storage_measure_hours, 1, 168, 'storage_measure_hours');
  if ('max_runs_per_user' in b) patch.max_runs_per_user = num(b.max_runs_per_user, 0, 1000, 'max_runs_per_user');
  if ('upload_max_mb' in b) patch.upload_max_mb = num(b.upload_max_mb, 1, 5 * 1024 * 1024, 'upload_max_mb');
  if ('stuck_minutes' in b) patch.stuck_minutes = num(b.stuck_minutes, 5, 1440, 'stuck_minutes');
  // texts an admin writes per language ({en, zh, fr, …}: every UI language, those of Settings → Translation too); a
  // plain string (older settings) counts as English
  const txt = (v, max) => String(v ?? '').trim().slice(0, max);
  const textLanguages = [...new Set([...UI_LANGUAGES, ...(await allLanguages())])];
  const langs = (v, max) => Object.fromEntries(textLanguages.map((l) => [l, v && typeof v === 'object' ? txt(v[l], max) : l === 'en' ? txt(v, max) : '']));
  // a picture uploaded in Branding & sign-in: a data: URL of at most 256 KB
  const picture = (v) => {
    const s = String(v || '');
    if (s && !/^data:image\/(png|jpeg|svg\+xml|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) throw new HttpError(400, 'the logo must be a PNG, JPEG, SVG, WebP or GIF picture');
    if (s.length > 360_000) throw new HttpError(400, 'the logo is larger than 256 KB: choose a smaller picture');
    return s;
  };
  if (b.branding) {
    const logo = picture(b.branding.logo);
    patch.branding = { logo, name: langs(b.branding.name, 80), title: langs(b.branding.title, 120) };
  }
  if (b.login_page) {
    const lp = b.login_page;
    patch.login_page = { footer_logo: picture(lp.footer_logo), footer_left: langs(lp.footer_left ?? lp.organization, 120), headline: langs(lp.headline, 120), highlight: langs(lp.highlight, 60), tagline: langs(lp.tagline, 300), footer_right: langs(lp.footer_right ?? lp.footer, 120),
      features: [0, 1, 2, 3].map((i) => {
        const f = lp.features?.[i] || {};
        return { title: langs(f.title, 40), text: langs(f.text, 160), // the icon and its colour are the same in every language
          icon: /^[a-zA-Z]{2,20}$/.test(f.icon || '') ? f.icon : '', color: /^#[0-9a-fA-F]{6}$/.test(f.color || '') ? f.color : '' };
      }) };
  }
  const events = (v) => (Array.isArray(v) ? v.filter((e) => e === '*' || e in EVENTS) : ['*']);
  const address = (v) => {
    const u = String(v || '').trim().replace(/\/+$/, '');
    if (u && !/^https?:\/\//.test(u)) throw new HttpError(400, `the address must start with http:// or https://: ${u}`);
    return u;
  };
  const stored = await settings();
  // every new run would fail to start, every backup fail: only a backend that exists (a value already stored is kept)
  const backend = async (v, old, what) => {
    if (v && v !== old && !(await col('storage_backends').countDocuments({ name: v }))) throw new HttpError(400, `${what}: there is no storage backend "${v}"`);
    return v;
  };
  if ('default_work_storage' in b) patch.default_work_storage = await backend(String(b.default_work_storage || '').trim(), stored.default_work_storage, 'default work storage');
  if (b.notify) {
    // where else notifications go: chat webhooks, Mattermost direct messages, PMIS bells (tokens sealed; an empty one keeps the stored one)
    const list = (b.notify.webhooks || []).map((h) => ({ id: String(h.id || ''), type: TARGET_TYPES.includes(h.type) ? h.type : 'webhook', name: String(h.name || '').trim().slice(0, 80),
      url: address(h.url), token: h.token, events: events(h.events) })).filter((h) => h.url);
    patch.notify = { webhooks: sealTokens(list, stored.notify?.webhooks), history_days: num(b.notify.history_days ?? 90, 7, 3650, 'notify.history_days'), sound: ['off', 'all', 'problems'].includes(b.notify.sound) ? b.notify.sound : 'all' };
  }
  if (b.account_sources) {
    const list = (b.account_sources || []).map((x) => ({ id: String(x.id || ''), type: SOURCE_TYPES.includes(x.type) ? x.type : 'pmis', name: String(x.name || '').trim().slice(0, 80),
      url: address(x.url), token: x.token, enabled: x.enabled === true })).filter((x) => x.url);
    // accounts belong to a source by type and name: two alike would sign in each other's people
    const keys = list.map((x) => `${x.type}:${x.name || x.url}`);
    const twice = keys.find((k, i) => keys.indexOf(k) !== i);
    if (twice) throw new HttpError(400, `two account sources are both ${twice}: give each its own name`);
    patch.account_sources = sealTokens(list, stored.account_sources);
  }
  // Admin → Settings → Search (a value left out keeps the one in effect)
  const d = DEFAULTS();
  if (b.search) {
    const x = b.search;
    const old = stored.search || d.search;
    const url = address(x.url ?? old.url);
    const enabled = x.enabled === undefined ? old.enabled !== false : x.enabled === true;
    if (enabled && !url) throw new HttpError(400, 'search server: give its address, or turn it off');
    const auth = x.auth ?? old.auth ?? 'none';
    if (!AUTH_TYPES.includes(auth)) throw new HttpError(400, 'search server: sign-in must be none, basic or api_key');
    const user = String(x.user ?? old.user ?? '').trim().slice(0, 200);
    if (auth === 'basic' && !user) throw new HttpError(400, 'search server: give the user name');
    // password and API key: sealed; empty keeps the stored one; clear_password / clear_api_key remove it
    const secret = (v, prev, clear) => (clear ? '' : String(v || '').trim() ? seal(String(v).trim()) : prev || '');
    const password = auth === 'basic' ? secret(x.password, old.password, x.clear_password === true) : '';
    const apiKey = auth === 'api_key' ? secret(x.api_key, old.api_key, x.clear_api_key === true) : '';
    if (auth === 'api_key' && !apiKey) throw new HttpError(400, 'search server: give the API key');
    patch.search = { enabled, url, auth, user: auth === 'basic' ? user : '', password, api_key: apiKey, verify_tls: x.verify_tls === undefined ? old.verify_tls !== false : x.verify_tls !== false,
      workers_url: address(x.workers_url ?? old.workers_url), timeout_ms: num(x.timeout_ms ?? old.timeout_ms, 1000, 120_000, 'search.timeout_ms'),
      reconcile_minutes: num(x.reconcile_minutes ?? old.reconcile_minutes, 1, 1440, 'search.reconcile_minutes') };
  }
  if (b.translation) {
    // the translation model (Admin → Settings → Translation): an OpenAI-compatible chat server such as vLLM
    const x = b.translation;
    const old = { ...d.translation, ...(stored.translation || {}) };
    let extra = String(x.extra ?? old.extra ?? '').trim();
    if (extra) {
      try {
        const v = JSON.parse(extra);
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      } catch {
        throw new HttpError(400, 'translation: the extra request fields must be a JSON object');
      }
    }
    // the servers: an API key not sent again is kept (by the server's id); a new server gets an id
    const before = Array.isArray(old.servers) ? old.servers : [];
    const list = Array.isArray(x.servers) ? x.servers : before;
    if (list.length > 20) throw new HttpError(400, 'translation: at most 20 servers');
    const servers = list.map((v) => {
      const prev = before.find((o) => o.id && o.id === v?.id) || {};
      const id = /^[a-z0-9]{4,16}$/.test(String(v?.id || '')) ? v.id : crypto.randomBytes(4).toString('hex');
      const key = v?.clear_api_key === true ? '' : String(v?.api_key || '').trim() ? seal(String(v.api_key).trim()) : prev.api_key || '';
      return { id, url: address(v?.url), model: String(v?.model || '').trim().slice(0, 200), api_key: key, enabled: v?.enabled !== false,
        prompt: String(v?.prompt ?? prev.prompt ?? '').trim().slice(0, 8000) };
    }).filter((v) => v.url || v.model);
    for (const v of servers) if (!v.url || !v.model) throw new HttpError(400, 'translation server: give both the address and the model name');
    patch.translation = { servers,
      temperature: Math.min(2, Math.max(0, Number(x.temperature ?? old.temperature) || 0)), concurrency: num(x.concurrency ?? old.concurrency, 1, 32, 'translation.concurrency'),
      batch_size: num(x.batch_size ?? old.batch_size, 1, 200, 'translation.batch_size'), timeout_s: num(x.timeout_s ?? old.timeout_s, 5, 1800, 'translation.timeout_s'),
      prompt: String(x.prompt ?? old.prompt ?? '').trim().slice(0, 8000), extra: extra.slice(0, 4000) };
  }
  if (b.scan) {
    const x = b.scan;
    const old = { ...d.scan, ...(stored.scan || {}) };
    const cron = String(x.cron ?? old.cron).trim();
    const bad = cronProblem(cron);
    if (bad) throw new HttpError(400, `scan schedule: ${bad}`);
    patch.scan = { cron, max_minutes: num(x.max_minutes ?? old.max_minutes, 1, 240, 'scan.max_minutes'), max_tables: num(x.max_tables ?? old.max_tables, 10, 100_000, 'scan.max_tables'),
      concurrent: num(x.concurrent ?? old.concurrent, 1, 16, 'scan.concurrent') };
  }
  if (b.content_search) {
    const c = b.content_search;
    const old = { ...d.content_search, ...(stored.content_search || {}) };
    const tags = Array.isArray(c.personal_tags ?? old.personal_tags) ? [...new Set((c.personal_tags ?? old.personal_tags).map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 50) : null;
    if (!tags) throw new HttpError(400, 'content_search.personal_tags must be a list of tags');
    const chars = num(c.passage_chars ?? old.passage_chars, 200, 10_000, 'content_search.passage_chars');
    const overlap = num(c.passage_overlap ?? old.passage_overlap, 0, 2000, 'content_search.passage_overlap');
    if (overlap >= chars / 2) throw new HttpError(400, 'the passage overlap must be less than half the passage length');
    patch.content_search = { max_datasets: num(c.max_datasets ?? old.max_datasets, 1, 5000, 'content_search.max_datasets'), max_index_mb: num(c.max_index_mb ?? old.max_index_mb, 10, 1024 * 1024, 'content_search.max_index_mb'),
      concurrent: num(c.concurrent ?? old.concurrent, 1, 4, 'content_search.concurrent'), cpus: num(c.cpus ?? old.cpus, 1, 64, 'content_search.cpus'), check_minutes: num(c.check_minutes ?? old.check_minutes, 5, 1440, 'content_search.check_minutes'),
      passage_chars: chars, passage_overlap: overlap, personal_tags: tags };
  }
  if (b.backup) {
    const bad = cronProblem(b.backup.cron);
    if (bad && (b.backup.enabled === true || String(b.backup.cron ?? '').trim())) throw new HttpError(400, `backup schedule: ${bad}`);
    // the folder inside the backend: ".." would leave it (on a shared folder, outside its mount)
    if (String(b.backup.path || '').split(/[\\/]+/).some((x) => x === '..' || x === '.')) throw new HttpError(400, 'backup folder: "." and ".." are not allowed in the path');
    patch.backup = { enabled: b.backup.enabled === true, cron: String(b.backup.cron).trim(), backend: await backend(String(b.backup.backend || 'warm'), stored.backup?.backend, 'backup destination'),
      path: String(b.backup.path || 'backups').replace(/^\/+|\/+$/g, '') || 'backups', include_secrets: b.backup.include_secrets === true, keep: num(b.backup.keep ?? 7, 1, 365, 'backup.keep') };
  }
  if (b.cleanup) {
    const bad = cronProblem(b.cleanup.cron);
    if (bad && (b.cleanup.enabled === true || String(b.cleanup.cron ?? '').trim())) throw new HttpError(400, `cleanup schedule: ${bad}`);
    patch.cleanup = { enabled: b.cleanup.enabled === true, cron: String(b.cleanup.cron).trim(),
      older_than_days: num(b.cleanup.older_than_days ?? 30, 1, 3650, 'cleanup.older_than_days'), keep_last_per_flow: num(b.cleanup.keep_last_per_flow ?? 5, 0, 1000, 'cleanup.keep_last_per_flow') };
  }
  const s = await updateSettings(patch, req.user.email);
  if (patch.notify) ensureInbox().catch((e) => console.warn('[notify] retention:', e.message)); // the new number of days to keep notifications
  // the search node turned on or moved: fill the metadata index there now; content indexes again on a new node
  const was = stored.search || d.search;
  const node = patch.search ? { on: patch.search.enabled && patch.search.url, moved: patch.search.url !== was.url } : null;
  if (node?.on && (node.moved || !(was.enabled && was.url))) {
    await nodeChanged({ moved: node.moved });
    if (node.moved) await nodeMoved(req.user.email);
    else await nodeBack();
  }
  await audit(req.user.email, 'settings.update', 'platform', { keys: Object.keys(patch), ...(node?.moved && { search_url: patch.search.url }) });
  res.json({ settings: shown(s), timezone: scheduleTimezone(), next_backup: s.backup.enabled ? nextCron(s.backup.cron) : null, next_cleanup: s.cleanup.enabled ? nextCron(s.cleanup.cron) : null, next_scan: nextCron(s.scan.cron) });
});

/** Test buttons: a notification destination (webhook, Mattermost, PMIS) or an account source (PMIS). */
/** Test connection (Admin → Settings → Search): the form's values, before saving (empty password or key: the stored one). */
r.post('/admin/search/test', admin, async (req, res) => res.json(await testNode(req.body || {})));
r.post('/admin/notify/test', admin, async (req, res) => res.json(await testEntry(req.body || {}, 'targets')));
r.post('/admin/accounts/test', admin, async (req, res) => res.json(await testEntry({ ...(req.body || {}), type: SOURCE_TYPES.includes(req.body?.type) ? req.body.type : 'pmis' }, 'sources')));
r.post('/admin/accounts/import', admin, async (req, res) => {
  const out = await importPeople(String(req.body?.id || ''));
  await audit(req.user.email, 'users.import', String(req.body?.id || ''), out);
  res.json(out);
});

// ---------------------------------------------------------------- backups and cleanup

r.get('/admin/backups', admin, async (req, res) => res.json({ backups: await listBackups(), state: await jobState('backup') }));
r.post('/admin/backups', admin, async (req, res) => res.json(await runBackup(req.user.email)));

r.get('/admin/cleanup/preview', admin, async (req, res) => {
  const runs = await cleanupCandidates();
  res.json({ runs, total_bytes: runs.reduce((n, x) => n + (x.bytes || 0), 0), state: await jobState('cleanup') });
});
r.post('/admin/cleanup', admin, async (req, res) => res.json(await runCleanup(req.user.email)));

// ---------------------------------------------------------------- usage report

r.get('/admin/usage', admin, async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
  const since = new Date(Date.now() - days * 86_400_000);
  const runs = await Run.find({ created_at: { $gte: since } }, { flow_id: 1, flow_name: 1, created_by: 1, status: 1, started_at: 1, finished_at: 1, created_at: 1, storage: 1 }).lean();
  const secs = (x) => (x.started_at && x.finished_at ? (new Date(x.finished_at) - new Date(x.started_at)) / 1000 : 0);
  const add = (map, key, x) => {
    const g = (map[key] ||= { runs: 0, failed: 0, succeeded: 0, seconds: 0, bytes: 0 });
    g.runs += 1;
    if (x.status === 'failed') g.failed += 1;
    if (x.status === 'succeeded') g.succeeded += 1;
    g.seconds += secs(x);
    g.bytes += x.storage?.bytes || 0;
  };
  const byFlow = {};
  const byUser = {};
  const byDay = {};
  for (const x of runs) {
    add(byFlow, x.flow_name || x.flow_id, x);
    add(byUser, x.created_by || 'unknown', x);
    add(byDay, new Date(x.created_at).toISOString().slice(0, 10), x);
  }
  // the slowest steps: average and total time per item, per flow and step (items of these runs)
  const runFlow = Object.fromEntries(runs.map((x) => [x._id, x.flow_name]));
  const steps = await col('work_items').aggregate([
    { $match: { run_id: { $in: runs.map((x) => x._id) }, status: 'done', started_at: { $ne: null }, finished_at: { $ne: null } } },
    { $group: { _id: { run: '$run_id', step: '$step_id' }, n: { $sum: 1 }, ms: { $sum: { $subtract: ['$finished_at', '$started_at'] } } } },
  ]).toArray();
  const stepAgg = {};
  for (const s of steps) {
    const key = `${runFlow[s._id.run]}|${s._id.step}`;
    const g = (stepAgg[key] ||= { flow: runFlow[s._id.run], step: s._id.step, items: 0, seconds: 0 });
    g.items += s.n;
    g.seconds += s.ms / 1000;
  }
  const list = (m, name) => Object.entries(m).map(([k, v]) => ({ [name]: k, ...v, failure_rate: v.runs ? v.failed / v.runs : 0 }));
  res.json({
    days, since, runs: runs.length,
    totals: { failed: runs.filter((x) => x.status === 'failed').length, seconds: runs.reduce((n, x) => n + secs(x), 0), bytes: runs.reduce((n, x) => n + (x.storage?.bytes || 0), 0) },
    by_flow: list(byFlow, 'flow'),
    by_user: list(byUser, 'user'),
    by_day: list(byDay, 'day').sort((a, b) => a.day.localeCompare(b.day)),
    steps: Object.values(stepAgg).map((g) => ({ ...g, avg_seconds: g.items ? g.seconds / g.items : 0 })).sort((a, b) => b.seconds - a.seconds).slice(0, 50),
  });
});

export default r;

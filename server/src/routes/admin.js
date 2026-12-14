/**
 * Admin pages' API: audit log, settings (with notifications, backup and cleanup), usage report, backups, cleanup.
 */
import express, { Router } from 'express';
import { secretsStatus } from '../services/secrets.js';
import { importPeople, integrationErrors, sealTokens, SOURCE_TYPES, TARGET_TYPES, testEntry, withoutTokens } from '../services/integrations.js';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit, Run } from '../models/index.js';
import { cleanupCandidates, cronProblem, listBackups, nextCron, runBackup, runCleanup } from '../services/maintenance.js';
import { config } from '../config/env.js';
import { ensureInbox, EVENTS, markNotificationsSeen, myNotifications, notificationHistory } from '../services/notify.js';
import { jobState, scheduleTimezone, settings, updateSettings, validTimezone } from '../services/settings.js';
import { escapeRegex, HttpError } from '../utils/util.js';
import { langOf, translate } from '../utils/i18n.js';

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

r.get('/admin/settings', admin, async (req, res) => {
  const s = await settings();
  res.json({ settings: { ...s, notify: { ...s.notify, webhooks: withoutTokens(s.notify.webhooks) }, account_sources: withoutTokens(s.account_sources) }, integration_errors: integrationErrors(), events: EVENTS,
    alarm_sound: await col('settings').findOne({ _id: 'alarm_sound' }, { projection: { _id: 0, data: 0 } }), backup_state: await jobState('backup'), cleanup_state: await jobState('cleanup'), timezone: scheduleTimezone(), secrets: secretsStatus(),
    next_backup: s.backup.enabled ? nextCron(s.backup.cron) : null, next_cleanup: s.cleanup.enabled ? nextCron(s.cleanup.cron) : null });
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
    if (!['en', 'zh', 'fr'].includes(b.default_language)) throw new HttpError(400, 'default language must be en, zh or fr');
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
  // texts an admin writes per language ({en, zh, fr}); a plain string (older settings) counts as English
  const txt = (v, max) => String(v ?? '').trim().slice(0, max);
  const langs = (v, max) => (v && typeof v === 'object' ? Object.fromEntries(['en', 'zh', 'fr'].map((l) => [l, txt(v[l], max)])) : { en: txt(v, max), zh: '', fr: '' });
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
  await audit(req.user.email, 'settings.update', 'platform', { keys: Object.keys(patch) });
  res.json({ settings: { ...s, notify: { ...s.notify, webhooks: withoutTokens(s.notify.webhooks) }, account_sources: withoutTokens(s.account_sources) }, timezone: scheduleTimezone(), next_backup: s.backup.enabled ? nextCron(s.backup.cron) : null, next_cleanup: s.cleanup.enabled ? nextCron(s.cleanup.cron) : null });
});

/** Test buttons: a notification destination (webhook, Mattermost, PMIS) or an account source (PMIS). */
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

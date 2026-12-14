/**
 * Notifications: platform events sent to webhooks the admin registers (Admin → Settings → Notifications).
 * The body is JSON with a human-readable `text` (Slack, Teams via a workflow, Mattermost, ... show it as is) plus the
 * event's details. Sending never blocks or fails the action that caused it.
 */
import { col } from '../config/db.js';
import { settings } from './settings.js';
import { escapeRegex } from '../utils/util.js';
import { delivered, deliverOutside, deliveryFailed, wants } from './integrations.js';

export const EVENTS = {
  'run.failed': 'a run failed',
  'run.succeeded': 'a run succeeded',
  'run.stuck': 'a run made no progress for a while',
  'storage.down': 'a storage backend is unreachable',
  'storage.up': 'a storage backend is reachable again',
  'user.registered': 'someone asked for an account',
  'backup.done': 'the automatic backup finished',
  'backup.failed': 'the automatic backup failed',
  'cleanup.done': 'the automatic cleanup freed space',
  'scheduler.takeover': 'another API instance took over the scheduler',
  'check.failed': 'a quality check failed (data catalog; to the data\'s owners and who started the run)',
  'dataset.late': 'a dataset got no new data in time (data catalog freshness; to its owners)',
  'impact.notice': 'someone told the people a coming change touches (data catalog impact page)',
  'schema.changed': 'a dataset lost a field or a field changed type (data catalog; to its owners)',
};

const appUrl = () => (process.env.IDFP_PUBLIC_URL || 'http://localhost:5280').replace(/\/$/, '');

const inbox = () => col('notifications');
let keptDays = 0; // the retention the TTL index has now

/** Events that are problems: the alarm sound can be limited to these (Settings → Notifications → Alarm sound). */
export const PROBLEM_EVENTS = ['run.failed', 'run.stuck', 'storage.down', 'backup.failed', 'check.failed', 'dataset.late', 'schema.changed'];

/** Keep notifications for the days set in Settings → Notifications (a TTL index; changed in place when the setting changes). */
export async function ensureInbox() {
  const days = Math.min(Math.max(Number((await settings()).notify?.history_days) || 90, 7), 3650);
  if (days === keptDays) return;
  const ttl = days * 86_400;
  const idx = (await inbox().indexes().catch(() => [])).find((i) => i.key?.at === 1 && i.expireAfterSeconds !== undefined);
  if (!idx) await inbox().createIndex({ at: 1 }, { expireAfterSeconds: ttl });
  else if (idx.expireAfterSeconds !== ttl) await col('notifications').db.command({ collMod: 'notifications', index: { keyPattern: { at: 1 }, expireAfterSeconds: ttl } });
  await inbox().createIndex({ to: 1, at: -1 });
  keptDays = days;
}

/**
 * The built-in channel: every event lands in IDCP's own notifications (the bell at the top), for the admins and,
 * for a run, the person who started it. Kept as long as Settings → Notifications says (90 days at first). Needs no setup.
 */
async function toInbox(event, text, detail) {
  await ensureInbox();
  const to = ['admins', ...(detail.user ? [detail.user] : []), ...(detail.users || [])]; // users: e.g. a dataset's owners
  await inbox().insertOne({ at: new Date(), event, text, path: detail.path || null, to });
  deliverOutside(event, text, detail.path || null, to); // the same people in PMIS and Mattermost (when set up)
}

/** Send one event: to the built-in notifications, and to every webhook that wants it. Never throws. */
export async function notify(event, text, detail = {}) {
  toInbox(event, text, detail).catch((e) => console.warn('[notify] inbox:', e.message));
  let hooks = [];
  try {
    hooks = ((await settings()).notify?.webhooks || []).filter((h) => (h.type || 'webhook') === 'webhook' && h.url && wants(h, event));
  } catch {
    return;
  }
  const body = JSON.stringify({ event, text: `IDCP: ${text}`, ...detail, link: detail.path ? `${appUrl()}${detail.path}` : undefined, at: new Date().toISOString() });
  for (const h of hooks) {
    fetch(h.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(5000) })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); delivered(h); })
      .catch((e) => deliveryFailed(h, e)); // recorded like Mattermost and PMIS: Settings → Notifications shows it
  }
}

const mine = (user) => (user.role === 'admin' ? { $in: ['admins', user.email] } : user.email);
const seenAt = async (user) => (await col('users').findOne({ email: user.email }, { projection: { notifications_seen_at: 1 } }))?.notifications_seen_at || new Date(0);

/** A person's notifications, newest first, how many are new since they last looked, and the alarm sound to play. */
export async function myNotifications(user, limit = 30) {
  const to = mine(user);
  const seen = await seenAt(user);
  const list = await inbox().find({ to }, { projection: { _id: 0, to: 0 } }).sort({ at: -1 }).limit(limit).toArray();
  const s = await settings();
  const sound = await col('settings').findOne({ _id: 'alarm_sound' }, { projection: { updated_at: 1 } });
  return { items: list.map((n) => ({ ...n, new: n.at > seen, problem: PROBLEM_EVENTS.includes(n.event) })), unread: await inbox().countDocuments({ to, at: { $gt: seen } }),
    keep_days: s.notify?.history_days || 90,
    sound: sound && s.notify?.sound !== 'off' ? { when: s.notify?.sound || 'all', version: sound.updated_at?.getTime?.() || 0 } : null };
}

/** All of a person's notifications, for the history page: search, filters (event, last N days), sorting and paging. */
export async function notificationHistory(user, q = {}) {
  const query = { to: mine(user) };
  if (q.event) query.event = String(q.event);
  if (q.since) query.at = { $gte: new Date(Date.now() - Number(q.since) * 86_400_000) };
  const words = String(q.q || '').trim().split(/\s+/).filter(Boolean);
  if (words.length) query.$and = words.map((w) => ({ text: { $regex: escapeRegex(w), $options: 'i' } }));
  const size = Math.min(Math.max(Number(q.size) || 25, 1), 250);
  const page = Math.max(Number(q.page) || 0, 0);
  const field = { at: 'at', event: 'event', text: 'text' }[q.sort] || 'at';
  const dir = Number(q.dir) === 1 ? 1 : -1;
  const seen = await seenAt(user);
  const keep = (await settings()).notify?.history_days || 90;
  const [rows, total, events] = await Promise.all([
    inbox().find(query).sort({ [field]: dir, _id: dir }).skip(page * size).limit(size).toArray(),
    inbox().countDocuments(query),
    inbox().distinct('event', { to: mine(user) }),
  ]);
  return { rows: rows.map(({ _id, to, ...n }) => ({ id: String(_id), ...n, new: n.at > seen, problem: PROBLEM_EVENTS.includes(n.event) })), total, keep_days: keep, facets: { event: events.sort() } };
}

export async function markNotificationsSeen(user) {
  await col('users').updateOne({ email: user.email }, { $set: { notifications_seen_at: new Date() } });
}


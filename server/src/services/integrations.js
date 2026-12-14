/**
 * Other systems, as lists an admin fills in (Admin → Settings):
 *
 * Destinations (Notifications tab → "Send them elsewhere as well", settings.notify.webhooks; each has a type):
 *   webhook     a chat channel (Slack, Mattermost, Teams, …): one JSON post per event (services/notify.js)
 *   mattermost  a Mattermost bot sends each person their own notifications as direct messages (matched by email)
 *   pmis        each person's notifications also appear in their PMIS bell (POST /api/notifications/external)
 * Each person gets what reaches their IDCP bell, in their language (else the platform's default language). Sending
 * never blocks the action that caused it. A destination gets only the events chosen for it (none chosen: nothing).
 *
 * Account sources (Accounts tab, settings.account_sources; type pmis or mattermost): when IDCP cannot check a password
 * itself, it asks each source in turn; the first that accepts signs the person in: an IDCP account that source made
 * (imported or created at a sign-in), or a new one with role viewer. "Import people" makes the accounts beforehand.
 * Accounts made in IDCP (or by another source) sign in with their own password only: whoever controls a listed
 * system must not be able to take over an IDCP account, an admin's above all, just by giving someone its email.
 */
import crypto from 'node:crypto';
import { User } from '../models/index.js';
import { open, seal } from './secrets.js';
import { settings } from './settings.js';
import { translate } from '../utils/i18n.js';
import { HttpError } from '../utils/util.js';

const base = (url) => String(url || '').trim().replace(/\/+$/, '');
const appUrl = () => (process.env.IDFP_PUBLIC_URL || 'http://localhost:5280').replace(/\/$/, '');

/** Call another system's API; returns the JSON reply or throws an Error with a readable message. */
async function call(url, { method = 'GET', token, body, timeout = 10_000 } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let r;
  try {
    r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  } catch (e) {
    throw new Error(`cannot reach ${new URL(url).origin}: ${e.cause?.code || e.message}`);
  }
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) {
    const err = new Error((data && (data.error || data.message)) || `HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return data;
}

// ---------------------------------------------------------------- tokens: stored sealed, never sent back

export const TARGET_TYPES = ['webhook', 'mattermost', 'pmis'];
export const SOURCE_TYPES = ['pmis', 'mattermost'];
const newId = () => crypto.randomBytes(6).toString('hex');

/** The admin's view of a list: everything but the tokens (only whether one is set). */
export const withoutTokens = (list = []) => list.map((x) => ({ ...x, token: '', token_set: Boolean(x.token) }));

/** Seal the tokens of a list the admin saved: an empty token keeps the one stored for the same entry (by id). */
export function sealTokens(list, stored = []) {
  return list.map((x) => {
    const id = x.id || newId();
    const token = String(x.token || '').trim();
    return { ...x, id, token: token ? seal(token) : stored.find((o) => o.id === id)?.token || '' };
  });
}
const opened = (x) => ({ ...x, url: base(x.url), token: x.token ? open(x.token) : '' });

/** A form's entry with its stored token when the form left it empty (for Test). */
async function withStoredToken(x, key) {
  const s = await settings();
  const stored = (key === 'sources' ? s.account_sources : s.notify?.webhooks) || [];
  const token = String(x.token || '').trim() || (stored.find((o) => o.id && o.id === x.id)?.token ? open(stored.find((o) => o.id === x.id).token) : '');
  return { ...x, url: base(x.url), token };
}

// ---------------------------------------------------------------- account sources (PMIS)

/** Sign in with another system's account: the IDCP account for it, or null when no source accepts it. */
export async function externalSignIn(login, password) {
  if (!login || !password) return null;
  const sources = ((await settings()).account_sources || []).filter((x) => x.enabled && x.url);
  for (const src of sources.map(opened)) {
    try {
      const got = await signInAt(src, login, password);
      if (!got?.email) continue;
      const user = await upsertUser(got, src);
      // only an account this source made (or just made): an IDCP account with the same email keeps its own password
      if (user.source === sourceOf(src) && !user.disabled && !user.pending) return user;
    } catch (e) {
      if (!(e.status && e.status < 500)) console.warn(`[accounts] ${src.name || src.url}:`, e.message); // 4xx: not this person
    }
  }
  return null;
}

/** Ask one system whether the User ID (or email) and password are right: its person, or a 4xx error. */
async function signInAt(src, login, password) {
  if (src.type === 'mattermost') return call(`${src.url}/api/v4/users/login`, { method: 'POST', body: { login_id: login, password } });
  return (await call(`${src.url}/api/auth/login`, { method: 'POST', body: { login, password } }))?.user; // PMIS
}

/** A person as the systems describe them: PMIS {email, userId, name}, Mattermost {email, username, first_name, last_name}. */
const personOf = (pu) => ({ email: pu.email, userId: pu.userId || pu.username || '',
  name: pu.name || [pu.first_name, pu.last_name].filter(Boolean).join(' ') || pu.username || '' });

const sourceOf = (src) => `${src.type}:${src.name || src.url}`.slice(0, 80);

/** The IDCP account for a person of a source: by email (left as it is); made with role viewer when there is none. */
async function upsertUser(raw, src) {
  const pu = personOf(raw);
  const email = String(pu.email).toLowerCase().trim();
  const source = sourceOf(src);
  const user = await User.findOne({ email });
  if (user) return user; // left as it is: setting its source would let this source sign it in
  const want = String(pu.userId).toLowerCase();
  const username = /^[a-z0-9][a-z0-9._-]{2,31}$/.test(want) && !(await User.exists({ username: want })) ? want : undefined;
  const password = await User.hashPassword(crypto.randomBytes(24).toString('hex')); // never told to anyone: the source checks the password
  return User.create({ email, username, name: String(pu.name || '').slice(0, 120), role: 'viewer', password, source, created_at: new Date() });
}

/** Import people: an IDCP account for everyone a source lists (up to 500); returns {created, existing}. */
export async function importPeople(id) {
  const raw = ((await settings()).account_sources || []).find((x) => x.id === id);
  if (!raw) throw new HttpError(404, 'save the account source first');
  const src = opened(raw);
  if (!src.url || !src.token) throw new HttpError(400, 'set the address and API token first');
  let list = [];
  try {
    if (src.type === 'mattermost') { // active people, not bots, 200 per page
      for (let page = 0; page < 25; page += 1) {
        const got = await call(`${src.url}/api/v4/users?per_page=200&page=${page}&active=true`, { token: src.token });
        list.push(...got.filter((u) => !u.is_bot && !u.delete_at));
        if (got.length < 200) break;
      }
    } else list = await call(`${src.url}/api/users?limit=500`, { token: src.token });
  } catch (e) {
    throw new HttpError(502, `${src.name || src.type}: ${e.message}`);
  }
  let created = 0;
  let existing = 0;
  for (const pu of Array.isArray(list) ? list : []) {
    if (!pu.email) continue;
    if (await User.exists({ email: String(pu.email).toLowerCase() })) existing += 1;
    else { await upsertUser(pu, src); created += 1; }
  }
  return { created, existing };
}

// ---------------------------------------------------------------- Test buttons

/** Test a destination (webhook, Mattermost, PMIS) or an account source: {ok, note | error}. */
export async function testEntry(form, key) {
  const x = await withStoredToken(form, key);
  if (!x.url) return { ok: false, error: 'enter the address' };
  try {
    if (x.type === 'mattermost') {
      if (!x.token) {
        if (key !== 'sources') return { ok: false, error: 'enter the bot token' };
        await call(`${x.url}/api/v4/system/ping`);
        return { ok: true, note: 'reachable; add a token to import people' };
      }
      const me = await call(`${x.url}/api/v4/users/me`, { token: x.token });
      return { ok: true, note: `signed in as @${me.username}` };
    }
    if (x.type === 'pmis') {
      await call(`${x.url}/api/health`);
      if (!x.token) return { ok: true, note: 'reachable; add an API token to send notifications or import people' };
      await call(`${x.url}/api/users?limit=1`, { token: x.token });
      return { ok: true, note: 'signed in to PMIS' };
    }
    const r = await fetch(x.url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'test', text: 'IDCP: test notification', at: new Date().toISOString() }), signal: AbortSignal.timeout(5000) });
    return r.ok ? { ok: true, note: `sent (HTTP ${r.status})` } : { ok: false, error: `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---------------------------------------------------------------- notifications to people (Mattermost, PMIS)

/** Whether a destination (of any type) wants an event: no events chosen = none, as for webhooks. */
export const wants = (x, event) => (x.events || []).some((e) => e === '*' || e === event);

/** The people a notification is for ('admins' = every active admin), with their language. */
async function people(to) {
  const or = [{ email: { $in: to.filter((x) => x !== 'admins') } }];
  if (to.includes('admins')) or.push({ role: 'admin' });
  return User.find({ $or: or, disabled: { $ne: true } }).select('email username language').lean();
}

const lastErrors = {}; // by destination id (webhooks too): shown as "Last delivery failed" in Settings → Notifications
export const deliveryFailed = (x, e) => {
  if (x.id) lastErrors[x.id] = { at: new Date(), error: e.message };
  console.warn(`[notify] ${x.type || 'webhook'} ${x.name || x.url}:`, e.message);
};
export const delivered = (x) => { delete lastErrors[x.id]; };
export const integrationErrors = () => lastErrors;

/** Send one notification to every Mattermost and PMIS destination that wants it. Never throws. */
export async function deliverOutside(event, text, path, to) {
  let list;
  try {
    list = ((await settings()).notify?.webhooks || []).filter((x) => (x.type === 'mattermost' || x.type === 'pmis') && x.url && x.token && wants(x, event)).map(opened);
  } catch (e) {
    return console.warn('[notify] destinations:', e.message);
  }
  if (!list.length) return;
  const who = await people(to).catch(() => []);
  if (!who.length) return;
  const link = path ? `${appUrl()}${path}` : '';
  const lang = await settings().then((s) => s.default_language || 'en', () => 'en'); // people who have not chosen: the platform's language
  const say = (u) => translate(text, u.language || lang);
  const mmToo = list.some((x) => x.type === 'mattermost'); // then PMIS need not forward to Mattermost again
  for (const x of list) {
    if (x.type === 'pmis') {
      call(`${x.url}/api/notifications/external`, { method: 'POST', token: x.token,
        body: { source: 'IDCP', event, link, mattermost: !mmToo, recipients: who.map((u) => ({ email: u.email, message: say(u) })) } })
        .then(() => delivered(x)).catch((e) => deliveryFailed(x, e));
    } else {
      toMattermost(x, who, say, lang, link).then(() => delivered(x)).catch((e) => deliveryFailed(x, e));
    }
  }
}

const mm = new Map(); // per address and token: the bot's id, people's ids, direct-message channels
const NO_ACCOUNT_MS = 10 * 60_000; // "no Mattermost account" is asked again after this: the person may make one meanwhile
async function toMattermost(x, who, say, lang, link) {
  const api = (path, opts) => call(`${x.url}/api/v4${path}`, { token: x.token, ...opts });
  const key = `${x.url} ${x.token}`;
  if (!mm.has(key)) mm.set(key, { bot: (await api('/users/me')).id, ids: new Map(), dms: new Map() });
  const c = mm.get(key);
  for (const u of who) {
    let id = c.ids.get(u.email);
    if (id === undefined || (id?.none && Date.now() > id.none)) {
      id = await api(`/users/email/${encodeURIComponent(u.email)}`).then((r) => r.id).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      c.ids.set(u.email, id || { none: Date.now() + NO_ACCOUNT_MS });
    }
    if (!id || id.none) continue; // no Mattermost account with this email (for now)
    let channel = c.dms.get(id);
    if (!channel) { channel = (await api('/channels/direct', { method: 'POST', body: [c.bot, id] })).id; c.dms.set(id, channel); }
    const message = link ? `${say(u)}\n[${translate('Open in IDCP', u.language || lang)}](${link})` : say(u);
    await api('/posts', { method: 'POST', body: { channel_id: channel, message, props: { from_idcp: true } } });
  }
}

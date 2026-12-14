/**
 * Secrets at rest: passwords, keys and connection strings of data sources and storage backends, and the API tokens of
 * notification destinations and account sources (Admin → Settings), are stored encrypted
 * (AES-256-GCM, which also detects tampering) with one master key from the environment, IDFP_SECRET_KEY. The key is
 * never in the database: a dump, a copied volume or an export "with secrets" is useless without it.
 *
 * A sealed value: {enc: 'v1', kid, iv, data, tag} (base64). Values are opened only in memory, when they are used
 * (testing a connection, browsing, handing settings to a run) or revealed to an admin.
 *
 * Without a key, values stay as they are (a warning at start-up and in Admin → Settings). Key rotation: set the new key
 * as IDFP_SECRET_KEY and the old one in IDFP_SECRET_KEY_OLD; at the next start everything is re-encrypted with the new
 * key (then the old one can go).
 */
import crypto from 'node:crypto';
import { col } from '../config/db.js';
import { audit, DataSource, StorageBackend } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { isSecret } from './connectors.js';
import { forgetSettings } from './settings.js';

/** A key from its text: 32 bytes as base64 or hex are used as they are; any other text (16+ chars) is hashed. */
function keyFrom(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  let key = null;
  if (/^[0-9a-f]{64}$/i.test(t)) key = Buffer.from(t, 'hex');
  else if (/^[A-Za-z0-9+/]{43}=?$/.test(t)) key = Buffer.from(t, 'base64');
  if (!key || key.length !== 32) {
    if (t.length < 16) throw new Error('IDFP_SECRET_KEY is too short: use 32 random bytes (e.g. `openssl rand -base64 32`)');
    key = crypto.createHash('sha256').update(t).digest();
  }
  return { key, kid: crypto.createHash('sha256').update(key).digest('hex').slice(0, 8) };
}

const current = keyFrom(process.env.IDFP_SECRET_KEY);
const keys = new Map(); // kid → key: the current one and old ones (for rotation)
if (current) keys.set(current.kid, current.key);
for (const t of String(process.env.IDFP_SECRET_KEY_OLD || '').split(',')) {
  const k = keyFrom(t);
  if (k && !keys.has(k.kid)) keys.set(k.kid, k.key);
}

/** What admins see: whether secrets are encrypted and with which key (its id only). */
export const secretsStatus = () => ({ encrypted: Boolean(current), key_id: current?.kid || null, old_keys: keys.size - (current ? 1 : 0) });

export const isSealed = (v) => Boolean(v && typeof v === 'object' && v.enc === 'v1' && v.data && v.iv && v.tag);

/** Encrypt a value (strings only; empty values and already sealed ones stay as they are; no key: unchanged). */
export function seal(v) {
  if (!current || v === undefined || v === null || v === '' || isSealed(v)) return v;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', current.key, iv);
  const data = Buffer.concat([c.update(String(v), 'utf8'), c.final()]);
  return { enc: 'v1', kid: current.kid, iv: iv.toString('base64'), data: data.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

/** Whether this server can open a sealed value (plain values: yes). */
export const canOpen = (v) => !isSealed(v) || keys.has(v.kid);

/** Decrypt a value (plain values are returned as they are). */
export function open(v) {
  if (!isSealed(v)) return v;
  const key = keys.get(v.kid);
  if (!key) {
    throw new HttpError(500, `a secret was encrypted with another master key (key id ${v.kid}); this server's key is ${current?.kid || 'not set'}: set the right IDFP_SECRET_KEY, or enter the secret again`);
  }
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(v.iv, 'base64'));
  d.setAuthTag(Buffer.from(v.tag, 'base64'));
  try {
    return Buffer.concat([d.update(Buffer.from(v.data, 'base64')), d.final()]).toString('utf8');
  } catch {
    throw new HttpError(500, 'a stored secret could not be decrypted (it was changed or damaged): enter it again');
  }
}

// ---------------------------------------------------------------- data sources and storage backends

/** A data source with its secret settings sealed (for saving). */
export function sealDatasource(doc) {
  if (!doc?.settings) return doc;
  return { ...doc, settings: Object.fromEntries(Object.entries(doc.settings).map(([k, v]) => [k, isSecret(doc.connector, k) ? seal(v) : v])) };
}

/** A data source with every sealed setting opened (for use, never for browsers). */
export function openDatasource(doc) {
  if (!doc?.settings) return doc;
  return { ...doc, settings: Object.fromEntries(Object.entries(doc.settings).map(([k, v]) => [k, open(v)])) };
}

export function sealStorage(doc) {
  if (!doc?.s3?.secret_key) return doc;
  return { ...doc, s3: { ...doc.s3, secret_key: seal(doc.s3.secret_key) } };
}

export function openStorage(doc) {
  if (!doc?.s3 || !isSealed(doc.s3.secret_key)) return doc;
  return { ...doc, s3: { ...doc.s3, secret_key: open(doc.s3.secret_key) } };
}

/** Values this server cannot open (another key): the names of the affected settings. */
export function unopenable(doc) {
  const out = [];
  for (const [k, v] of Object.entries(doc?.settings || {})) if (!canOpen(v)) out.push(k);
  if (doc?.s3 && !canOpen(doc.s3.secret_key)) out.push('s3.secret_key');
  return out;
}

/**
 * Encrypt every plain secret (first start with a key, data seeded or imported in plain text), and re-encrypt values
 * sealed with an old key (rotation). Safe to run any time; audited when something changed.
 */
export async function sealAll(actor = 'the platform') {
  if (!current) return { encrypted: 0, rotated: 0 };
  let encrypted = 0;
  let rotated = 0;
  const fix = (v) => {
    if (isSealed(v)) {
      if (v.kid === current.kid || !keys.has(v.kid)) return v;
      rotated += 1;
      return seal(open(v));
    }
    if (v === undefined || v === null || v === '') return v;
    encrypted += 1;
    return seal(v);
  };
  for (const ds of await DataSource.find({}).lean()) {
    const settings = Object.fromEntries(Object.entries(ds.settings || {}).map(([k, v]) => [k, isSecret(ds.connector, k) ? fix(v) : v]));
    if (JSON.stringify(settings) !== JSON.stringify(ds.settings || {})) await DataSource.collection.updateOne({ _id: ds._id }, { $set: { settings } });
  }
  for (const b of await StorageBackend.find({ 's3.secret_key': { $exists: true } }).lean()) {
    const sk = fix(b.s3.secret_key);
    if (sk !== b.s3.secret_key) await StorageBackend.collection.updateOne({ _id: b._id }, { $set: { 's3.secret_key': sk } });
  }
  // tokens of notification destinations and account sources (settings): else they break once the old key is removed
  const platform = await col('settings').findOne({ _id: 'platform' });
  const set = {};
  for (const [path, list] of [['notify.webhooks', platform?.notify?.webhooks], ['account_sources', platform?.account_sources]]) {
    if (!Array.isArray(list)) continue;
    const fixed = list.map((x) => (x?.token ? { ...x, token: fix(x.token) } : x));
    if (JSON.stringify(fixed) !== JSON.stringify(list)) set[path] = fixed;
  }
  if (Object.keys(set).length) {
    await col('settings').updateOne({ _id: 'platform' }, { $set: set });
    forgetSettings();
  }
  if (encrypted || rotated) await audit(actor, 'secrets.encrypt', 'datasources, storage and integration tokens', { encrypted, rotated, key_id: current.kid });
  return { encrypted, rotated };
}

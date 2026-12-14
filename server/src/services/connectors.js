/**
 * Data sources: external systems that flows read and write by name.
 *
 * The connectors themselves live in the Python runtime (runtime/idfp/connectors), because the workers use
 * them. The control plane asks the runtime helper for the catalog (each connector's fields, which of them are
 * secret, its capabilities) and to test, browse and preview a data source for the UI.
 */
import mongoose from 'mongoose';
import { openDatasource } from './secrets.js';
import { DataSource } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { datasourceAction, describeConnectors } from './python.js';

export const MASK = '••••';
const FALLBACK_SECRET = /(password|secret|token|api_key|apikey|credentials|private_key|passphrase|connection_string|^uri$|^url$|account_key|sas_token|headers)/i;

let catalogCache = null;
let catalogPromise = null;

/** [{kind, label, category, description, fields, url_scheme, url_field, capabilities, secret_keys, installed, ...}] */
export async function catalog() {
  if (catalogCache) return catalogCache;
  catalogPromise ||= describeConnectors()
    .then((list) => (catalogCache = list))
    .finally(() => (catalogPromise = null));
  return catalogPromise;
}

export async function connectorOf(kind) {
  const c = (await catalog()).find((x) => x.kind === kind);
  if (!c) throw new HttpError(400, `unknown connector "${kind}"`);
  return c;
}

function secretKeysOf(kind) {
  const c = catalogCache?.find((x) => x.kind === kind);
  return c ? new Set(c.secret_keys) : null;
}

export function isSecret(kind, key) {
  const keys = secretKeysOf(kind);
  return keys ? keys.has(key) : FALLBACK_SECRET.test(key);
}

/** Hide secret settings before a data source goes to a browser. */
export function redactDatasource(doc) {
  const { _id, ...out } = doc;
  if (out.settings) {
    out.settings = Object.fromEntries(Object.entries(out.settings).map(([k, v]) => [k, isSecret(out.connector, k) && v ? MASK : v]));
  }
  return out;
}

/** Keep stored secrets for settings the browser sent back masked. */
export function mergeMasked(settings, old) {
  const out = { ...(settings || {}) };
  for (const [k, v] of Object.entries(out)) if (v === MASK) out[k] = old?.[k] ?? '';
  return out;
}

/** Validate and normalise the settings of a data source against its connector's fields. */
export async function cleanSettings(kind, settings = {}) {
  const c = await connectorOf(kind);
  const urlMode = c.url_scheme && settings._mode !== 'fields' && settings[c.url_field];
  const out = {};
  const problems = [];
  for (const f of c.fields) {
    let v = settings[f.key];
    if (v === undefined || v === null || v === '') v = undefined;
    if (f.type === 'number' && v !== undefined) {
      v = Number(v);
      if (Number.isNaN(v)) problems.push(`${f.label} must be a number`);
    }
    if (f.type === 'boolean' && v !== undefined) v = v === true || v === 'true';
    // a choice must be one of its options: a typo would be stored and read as something else (used_by "Admin" is not "admins")
    if (f.type === 'select' && v !== undefined && Array.isArray(f.options) && f.options.length) {
      const allowed = f.options.map((o) => (o && typeof o === 'object' ? o.value : o));
      if (!allowed.some((o) => String(o) === String(v))) problems.push(`${f.label} must be one of ${allowed.join(', ')}`);
    }
    if (v !== undefined) out[f.key] = v;
    const hidden = (urlMode && f.url_part) || (!urlMode && f.url_only) || (f.show_if && !shown(f.show_if, { ...defaults(c), ...settings }));
    if (f.required && !hidden && v === undefined && f.default === undefined) problems.push(`${f.label} is required`);
  }
  if (c.url_scheme) out._mode = urlMode ? 'url' : 'fields';
  if (problems.length) throw new HttpError(400, problems.join('; '));
  return out;
}

const defaults = (c) => Object.fromEntries(c.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));

export function shown(showIf, values) {
  return Object.entries(showIf).every(([k, want]) => (Array.isArray(want) ? want : [want]).map(String).includes(String(values[k] ?? '')));
}

/** {name: data source} with secrets decrypted (internal only): all of them, or only `names`. */
export async function datasourceMap(names = null) {
  const list = await DataSource.find(names ? { name: { $in: [...names] } } : {}).lean();
  return Object.fromEntries(list.map(({ _id, health, ...d }) => [d.name, openDatasource(d)])); // secrets decrypted: internal only
}

/**
 * The data sources a run's steps name (its lock: `datasource`, also when set through ${params.x}, and `uses`). Only
 * these reach the run's workers: code running there (inline steps, own operators) can read their settings, so a
 * run must never carry the passwords of data sources its flow does not name.
 */
export function datasourcesOfSteps(steps) {
  const names = new Set();
  for (const s of Object.values(steps || {})) {
    for (const n of [s.datasource, s.params?.datasource, ...(Array.isArray(s.uses) ? s.uses : [])]) if (typeof n === 'string' && n) names.add(n);
  }
  return names;
}

/** Data sources whose admin chose "Who may use it in flows: admins only" can only be used by runs an admin starts. */
export async function assertMayUseDatasources(names, role) {
  if (role === 'admin' || !names.size) return;
  const only = await DataSource.find({ name: { $in: [...names] }, 'settings.used_by': 'admins' }, { name: 1 }).lean();
  if (only.length) throw new HttpError(403, `data source "${only[0].name}" may only be used in runs started by an admin`);
}

/** test | browse | preview | read-uri through the runtime helper (the API host must reach the system). */
export async function runOnDatasource(action, cfg, extra = {}) {
  // a read-uri item may name any data source; the other actions need only the one they work on
  const datasources = action === 'read-uri' ? await datasourceMap() : {};
  if (cfg?.name) datasources[cfg.name] = cfg;
  try {
    return await datasourceAction({ action, cfg, datasources, ...extra });
  } catch (e) {
    return { state: 'down', error: e.status === 504 ? `the data source did not answer: ${e.message}` : e.message };
  }
}

export async function ping(ds) {
  const r = await runOnDatasource('test', ds);
  return r.error ? { state: 'down', error: r.error, latency_ms: r.latency_ms } : r;
}

// ---------------------------------------------------------------- MongoDB handle for the seed and tests
const clients = new Map();

/** A MongoDB database handle for a mongodb data source (demo data in the seed; tests). */
export async function mongoDb(ds) {
  if (ds.connector !== 'mongodb') throw new HttpError(400, `unsupported connector "${ds.connector}"`);
  const uri = ds.settings.uri || `mongodb://${ds.settings.host}`;
  if (!clients.has(uri)) clients.set(uri, new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 5000 }).connect());
  return (await clients.get(uri)).db(ds.settings.database);
}

export async function closeConnectors() {
  for (const p of clients.values()) (await p.catch(() => null))?.close();
  clients.clear();
}

/**
 * The search node in effect (Admin → Settings → Search → Search server): on or off, its address, how IDCP signs in
 * (none, user and password, or an API key; sealed like other secrets in the settings), whether its TLS certificate is
 * checked, how long an answer may take. The environment (IDFP_SEARCH_URL, ...) gives only the first values.
 *
 * Everything that talks to the node reads node() (no waiting): it is set again each time the settings are read
 * (settings.js, at most every few seconds; the scheduler reads them every 10 s), so every API instance follows a
 * change within seconds. The indexing runs on Ray get the address and sign-in in their run context (never in the
 * run's parameters, logs or the ledger): forWorkers().
 */
import http from 'node:http';
import https from 'node:https';
import { config } from '../config/env.js';
import { open } from './secrets.js';
import { onSettings } from './settings.js';

export const AUTH_TYPES = ['none', 'basic', 'api_key'];
const clean = (u) => String(u || '').trim().replace(/\/+$/, '');

let current = {
  enabled: Boolean(config.searchUrl), url: config.searchUrl, auth: 'none', user: '', password: '', api_key: '', verify_tls: true,
  workers_url: config.searchUrlForWorkers, timeout_ms: config.searchTimeoutMs, reconcile_minutes: config.searchReconcileMinutes,
};
let seen = '';

/** The node's settings in effect, secrets opened (for this server's use only: never sent to a browser). */
export const node = () => current;
/** Does search use the node? (on, with an address) */
export const searchOn = () => Boolean(current.enabled && current.url);

/** Take the settings in effect (called by settings() whenever it read them). */
function apply(s) {
  const v = s?.search;
  if (!v) return;
  const key = JSON.stringify(v);
  if (key === seen) return;
  let password = '';
  let apiKey = '';
  try { password = v.password ? open(v.password) : ''; } catch (e) { console.warn(`[search] the search node's password: ${e.message}`); }
  try { apiKey = v.api_key ? open(v.api_key) : ''; } catch (e) { console.warn(`[search] the search node's API key: ${e.message}`); }
  seen = key;
  current = {
    enabled: v.enabled !== false, url: clean(v.url), auth: AUTH_TYPES.includes(v.auth) ? v.auth : 'none', user: String(v.user || ''), password, api_key: apiKey,
    verify_tls: v.verify_tls !== false, workers_url: clean(v.workers_url), timeout_ms: Number(v.timeout_ms) || config.searchTimeoutMs,
    reconcile_minutes: Number(v.reconcile_minutes) || config.searchReconcileMinutes,
  };
}
onSettings(apply);

/** The Authorization header for these settings ({} without sign-in). An API key is the "encoded" value Elasticsearch
 *  shows; "id:key" is accepted too. */
export function authHeaders(n = current) {
  if (n.auth === 'basic' && n.user) return { authorization: `Basic ${Buffer.from(`${n.user}:${n.password || ''}`).toString('base64')}` };
  if (n.auth === 'api_key' && n.api_key) {
    const k = n.api_key.includes(':') ? Buffer.from(n.api_key).toString('base64') : n.api_key;
    return { authorization: `ApiKey ${k}` };
  }
  return {};
}

/**
 * One HTTP request to a node → {status, text}. Throws {code: 'TIMEOUT' | a network error code} when there is no answer.
 * node:http rather than fetch: it can skip the certificate check (verify_tls off, a cluster with its own certificate).
 */
export function request(n, method, path, body, { timeout = n.timeout_ms || 5000, ndjson = false } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(`${clean(n.url)}${path}`); } catch { reject(Object.assign(new Error('the address is not a valid URL'), { code: 'BAD_URL' })); return; }
    const data = body === undefined ? null : Buffer.from(ndjson ? body : JSON.stringify(body));
    const headers = { accept: 'application/json', ...authHeaders(n), ...(data && { 'content-type': ndjson ? 'application/x-ndjson' : 'application/json', 'content-length': data.length }) };
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method, headers, ...(url.protocol === 'https:' && { rejectUnauthorized: n.verify_tls !== false }) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, statusText: res.statusMessage, text: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('no answer in time'), { code: 'TIMEOUT' })), timeout);
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    if (data) req.write(data);
    req.end();
  });
}

/** What the indexing runs on Ray use (their run context): the address they reach the node at, and the sign-in. */
export function forWorkers() {
  if (!searchOn()) return null;
  return { url: current.workers_url || current.url, headers: authHeaders(), verify_tls: current.verify_tls };
}

/**
 * Test connection (Admin → Settings → Search): these values (an empty password or key: the stored one) → reachable,
 * version, cluster health, whether the analysis-icu plugin is there. Never throws.
 */
export async function testNode(values = {}) {
  const n = {
    url: clean(values.url ?? current.url), auth: AUTH_TYPES.includes(values.auth) ? values.auth : current.auth, user: String(values.user ?? current.user ?? ''),
    password: String(values.password || '') || current.password, api_key: String(values.api_key || '') || current.api_key,
    verify_tls: values.verify_tls !== undefined ? values.verify_tls !== false : current.verify_tls, timeout_ms: 8000,
  };
  if (!n.url) return { ok: false, reachable: false, error: 'no address' };
  if (!/^https?:\/\//.test(n.url)) return { ok: false, reachable: false, error: 'the address must start with http:// or https://' };
  const get = async (path) => {
    const r = await request(n, 'GET', path);
    let data = null;
    try { data = r.text ? JSON.parse(r.text) : null; } catch { data = r.text; }
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error(`the search node refused the sign-in (${r.status})`), { answered: true });
    if (r.status >= 400) throw Object.assign(new Error(`the search node answered ${r.status}: ${String(data?.error?.reason || r.statusText || '').slice(0, 200)}`), { answered: true });
    return data;
  };
  try {
    const info = await get('/');
    const out = { ok: true, reachable: true, version: info?.version?.number || null, cluster: info?.cluster_name || null };
    if (info?.version?.distribution === 'opensearch' || !info?.version?.number) out.warning = 'not_elasticsearch';
    const health = await get('/_cluster/health').catch(() => null);
    out.health = health?.status || null;
    const plugins = await get('/_cat/plugins?format=json').catch(() => null);
    out.icu = Array.isArray(plugins) ? plugins.some((p) => p.component === 'analysis-icu') : null;
    if (out.icu === false) out.warning = 'no_icu';
    return out;
  } catch (e) {
    if (e.answered) return { ok: false, reachable: true, error: e.message };
    const why = e.code === 'TIMEOUT' ? 'no answer in time' : e.code === 'BAD_URL' ? e.message : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(String(e.code)) ? `its certificate is not trusted (${e.code}): turn off "Check the certificate" only if you trust this server` : e.code || e.message;
    return { ok: false, reachable: false, error: `the search node is not reachable: ${why}` };
  }
}

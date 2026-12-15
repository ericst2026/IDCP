import { currentLanguage } from './i18n.js';
// Thin fetch wrapper for the control-plane API. The session token lives in localStorage ("Remember me")
// or in sessionStorage (forgotten when the browser closes).
const TOKEN_KEY = 'idfp.token';

export const getToken = () => localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
export const setToken = (t, remember = true) => {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  if (t) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, t);
};

export class ApiError extends Error {
  constructor(message, status, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/**
 * Upload one file with progress (fetch cannot report upload progress): PUT the bytes to an API path.
 * onProgress(percent); rejects with an ApiError (its details, e.g. {code: 'file.exists'}).
 */
export function uploadFile(path, file, { query, onProgress } = {}) {
  const url = new URL(`/api/v1${path}`, window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && url.searchParams.set(k, v));
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    const token = getToken();
    if (token) x.setRequestHeader('Authorization', `Bearer ${token}`);
    x.setRequestHeader('Accept-Language', currentLanguage() || 'en'); // the server's messages in the UI's language
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((100 * e.loaded) / e.total)); };
    x.onload = () => {
      let b = {};
      try { b = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status < 300) resolve(b);
      else reject(new ApiError(b.error || `HTTP ${x.status}`, x.status, b.details));
    };
    x.onerror = () => reject(new ApiError('the upload was interrupted (network error)', 0));
    x.send(file);
  });
}

export async function api(path, { method = 'GET', body, form, query } = {}) {
  const url = new URL(`/api/v1${path}`, window.location.origin);
  Object.entries(query || {}).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && url.searchParams.set(k, v));
  const headers = { 'Accept-Language': currentLanguage() || 'en' }; // the server's messages in the UI's language
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers, body: payload });
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    window.dispatchEvent(new Event('idfp:logout'));
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const detail = data && typeof data === 'object' ? data.error ?? data.detail : data;
    throw new ApiError(typeof detail === 'string' ? detail : `${res.status} ${res.statusText}`, res.status, data?.details);
  }
  return data;
}

/**
 * Download a file: {uri} (storage) or {datasource, path} (a file data source). The API gives a short-lived link that the
 * browser opens itself, so large files stream to disk.
 */
export async function downloadFile(target) {
  const { url } = await api('/download-link', { method: 'POST', body: target });
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export const downloadUri = (uri) => downloadFile({ uri });

export const fmtBytes = (n) => {
  if (n == null || Number.isNaN(Number(n))) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n);
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i += 1; }
  return `${i ? v.toFixed(v < 10 ? 1 : 0) : v} ${u[i]}`;
};

// ---------------------------------------------------------------- dates and times
// Each person's format (Account → Preferences), else the admin's default (Settings → General).
// Always with a 24-hour clock (HH:mm:ss).
export const DATE_FORMATS = ['dots', 'iso', 'slash', 'dmy', 'mdy'];
let dateFormat = 'dots';
export const getDateFormat = () => dateFormat;
export const setDateFormat = (f) => { dateFormat = DATE_FORMATS.includes(f) ? f : 'dots'; };
const pad = (n) => String(n).padStart(2, '0');
const DAY = {
  dots: (y, m, d) => `${y}.${m}.${d}.`, // 2026.12.10.
  iso: (y, m, d) => `${y}-${m}-${d}`, // 2026-12-10
  slash: (y, m, d) => `${y}/${m}/${d}`, // 2026/12/10
  dmy: (y, m, d) => `${d}/${m}/${y}`, // 10/12/2026
  mdy: (y, m, d) => `${m}/${d}/${y}`, // 12/10/2026
};
// a plain day ("2026-12-10", e.g. Usage per day) is that calendar day, not midnight UTC
const toDate = (t) => (typeof t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t) ? new Date(`${t}T00:00:00`) : new Date(t));
const day = (d, f) => DAY[f](d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate()));
/** How a day is typed in the person's format: "yyyy.mm.dd.", "dd/mm/yyyy" … */
export const dayPattern = (f = dateFormat) => (DAY[f] || DAY.dots)('yyyy', 'mm', 'dd');
/** "2026-12-10" shown in the person's format ('' when empty). */
export const isoToDay = (iso, f = dateFormat) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? (DAY[f] || DAY.dots)(...iso.split('-')) : '');
/** A day typed in the person's format → "2026-12-10", or null when it is not a real day. */
export function dayToIso(text, f = dateFormat) {
  const n = String(text || '').match(/\d+/g);
  if (!n || n.length !== 3) return null;
  const [y, m, d] = f === 'dmy' ? [n[2], n[1], n[0]] : f === 'mdy' ? [n[2], n[0], n[1]] : n;
  if (y.length !== 4) return null;
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** A date: "2026.12.10." (in the person's format). */
export function fmtDay(t, f = dateFormat) {
  if (!t) return '—';
  const d = toDate(t);
  return day(d, DAY[f] ? f : 'dots');
}
/** A time of day: "14:05:09". */
export function fmtClock(t, f = dateFormat) {
  if (!t) return '—';
  const d = toDate(t);
  return clock(d);
}
/** A date and time: "2026.12.10 14:05:09" (with a time, the date's closing dot is left out). */
export function fmtTime(t, f = dateFormat) {
  if (!t) return '—';
  const d = toDate(t);
  return `${day(d, DAY[f] ? f : 'dots').replace(/\.$/, '')} ${clock(d)}`;
}
export const fmtDur = (a, b) => {
  if (!a) return '—';
  const ms = (b ? new Date(b) : new Date()) - new Date(a);
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 120 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

/** Names may be in any language (and contain spaces): always encode them in URL paths. */
export const enc = encodeURIComponent;

/** Operator kind shown in the UI: built into the platform ("official") or made by flow designers ("custom"; stored as source "package"). */
/** Official = published or approved by an admin; everything else is custom. */
export const operatorKind = (o) => (o?.official ? 'official' : 'custom');

const SAMPLE = new Date(2026, 11, 31, 14, 5, 9); // day 31: day-first and month-first formats are easy to tell apart
/** How a format looks, for the choosers: "2026.12.31.  ·  2026.12.31 14:05:09". */
export const formatSample = (f) => `${fmtDay(SAMPLE, f)}  ·  ${fmtTime(SAMPLE, f)}`;

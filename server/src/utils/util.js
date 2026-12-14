import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const notFound = (what) => new HttpError(404, `${what} not found`);
export const now = () => new Date();
export const newId = (prefix = '') => `${prefix}${crypto.randomBytes(6).toString('hex')}`;
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** JSON with object keys sorted at every level: equal specs always hash the same. */
export function canonicalJson(value) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, norm(v[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

/**
 * Names may be in any language. Only what is technically required is checked: present, not too long, and
 * free of the few characters that would break where the name is used (e.g. "/" in storage addresses).
 */
export function checkName(value, what, forbid = '') {
  const name = String(value ?? '').trim();
  if (!name) throw new HttpError(400, `${what} is required`);
  if (name.length > 200) throw new HttpError(400, `${what} is too long (at most 200 characters)`);
  const bad = [...forbid].filter((c) => name.includes(c));
  if (bad.length) throw new HttpError(400, `${what} cannot contain ${bad.map((c) => `"${c}"`).join(' or ')}`);
  return name;
}

export const escapeRegex =(s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
export const semverKey = (v) => {
  const m = SEMVER_RE.exec(v || '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
};
const prerelease = (v) => /^\d+\.\d+\.\d+-([0-9A-Za-z.-]+)/.exec(v || '')?.[1] ?? null;
/** Semantic version order: 1.0.0-rc.1 comes before 1.0.0 (a pre-release never outranks its release). */
export const compareSemver = (a, b) => {
  const x = semverKey(a);
  const y = semverKey(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  const [pa, pb] = [prerelease(a), prerelease(b)];
  if (pa === pb) return 0;
  if (pa === null) return 1;
  if (pb === null) return -1;
  return pa.localeCompare(pb, 'en', { numeric: true });
};

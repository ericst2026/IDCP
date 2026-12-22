/**
 * Checking an operator's Python requirements before a version is published (idfp/runtime/requirements.py).
 *
 * The check runs where steps run: as a short Ray job on the head (same image as the workers, same package index:
 * PIP_INDEX_URL / pip.conf on the Ray nodes), or with the local Python when runs use the subprocess launcher.
 * It says, per requirement, whether the image already has it, pip will install it, or it is refused
 * (clash with Ray's packages, not in the package index, invalid). When the check cannot run (Ray down), publishing
 * goes on and the version is marked as not checked.
 */
import { execFile } from 'node:child_process';
import { config } from '../config/env.js';
import { HttpError, newId } from '../utils/util.js';

const CACHE_MS = 10 * 60_000;
const JOB_SECONDS = 180;
const cache = new Map(); // sorted requirements -> {at, result}

const dashboard = () => config.rayDashboard.replace(/\/$/, '');

/** Requirements as a clean list (the editor sends lines; operator.yaml a list). */
export function cleanRequirements(reqs) {
  const list = Array.isArray(reqs) ? reqs : String(reqs ?? '').split('\n');
  return list.map((r) => String(r).trim()).filter((r) => r && !r.startsWith('#'));
}

function viaPython(input) {
  return new Promise((resolve, reject) => {
    const child = execFile(config.python, ['-m', 'idfp.runtime.requirements'],
      { cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir, PYTHONIOENCODING: 'utf-8' }, timeout: JOB_SECONDS * 1000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(String(stderr || err.message).trim().split('\n').slice(-3).join('\n')));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`invalid answer: ${stdout.slice(0, 300)}`)); }
      });
    child.stdin.end(JSON.stringify(input));
  });
}

async function viaRay(input) {
  const id = `idfp-reqcheck-${newId().slice(0, 8)}`;
  const b64 = Buffer.from(JSON.stringify(input)).toString('base64');
  const res = await fetch(`${dashboard()}/api/jobs/`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ entrypoint: `python -m idfp.runtime.requirements --b64 ${b64}`, submission_id: id, metadata: { idfp_purpose: 'requirements-check' } }),
  });
  if (!res.ok) throw new Error(`Ray job submission failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  try {
    const end = Date.now() + JOB_SECONDS * 1000;
    let status = 'PENDING';
    while (Date.now() < end) {
      await new Promise((ok) => setTimeout(ok, 1000));
      const s = await fetch(`${dashboard()}/api/jobs/${id}`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).catch(() => null);
      status = s?.status || status;
      if (['SUCCEEDED', 'FAILED', 'STOPPED'].includes(status)) break;
    }
    const logs = await fetch(`${dashboard()}/api/jobs/${id}/logs`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).catch(() => ({}));
    const line = String(logs.logs || '').split('\n').find((l) => l.startsWith('IDFP_REQCHECK '));
    if (line) return JSON.parse(line.slice('IDFP_REQCHECK '.length));
    throw new Error(status === 'SUCCEEDED' || status === 'FAILED' ? `the check failed: ${String(logs.logs || '').trim().split('\n').slice(-2).join(' ')}` : `no answer within ${JOB_SECONDS} s`);
  } finally {
    // the check leaves nothing behind in the Ray dashboard's job list
    fetch(`${dashboard()}/api/jobs/${id}/stop`, { method: 'POST' }).catch(() => {})
      .finally(() => setTimeout(() => fetch(`${dashboard()}/api/jobs/${id}`, { method: 'DELETE' }).catch(() => {}), 3000));
  }
}

/**
 * {ok, image_only, index, items: [{requirement, name, installed, status, message}], install: [{name, version}],
 *  error, checked: bool, checked_at}. checked=false: the check could not run (error says why).
 */
export async function checkRequirements(reqs) {
  const list = cleanRequirements(reqs);
  if (!list.length) return { ok: true, checked: true, image_only: true, items: [], install: [], error: null, checked_at: new Date() };
  const key = [...list].sort().join('\n');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  let result;
  try {
    const answer = config.driverLauncher === 'ray' ? await viaRay({ requirements: list }) : await viaPython({ requirements: list });
    result = { ...answer, checked: true, checked_at: new Date() };
    if (!answer.error) cache.set(key, { at: Date.now(), result }); // the index did not answer: ask again next time
  } catch (e) {
    result = { ok: true, checked: false, image_only: false, items: list.map((r) => ({ requirement: r, status: 'unknown' })), install: [],
      error: `the requirements could not be checked: ${String(e.message).slice(0, 300)}`, checked_at: new Date() };
  }
  return result;
}

/** Refuse a version whose requirements cannot work (one line per problem). */
export function assertRequirements(check) {
  const bad = (check.items || []).filter((r) => ['invalid', 'clash', 'missing', 'conflict'].includes(r.status));
  if (!bad.length) return;
  const err = new HttpError(400, `requirements: ${bad.map((r) => `${r.requirement}: ${r.status} (${r.message})`).join('; ')}`);
  err.details = { requirements_check: check };
  throw err;
}

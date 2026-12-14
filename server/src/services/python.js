/**
 * Calls the Python runtime's helper (`python -m idfp.helper ...`) for the two things only Python can do:
 * reading step-logic class declarations with `ast` (never executing designer code) and describing the
 * built-in operators. Results of `inspect` are cached by source hash.
 */
import { execFile, spawn } from 'node:child_process';
import { config } from '../config/env.js';
import { HttpError, sha256 } from '../utils/util.js';

const cache = new Map();

function runHelper(args, input, timeout = 60_000) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      config.python,
      ['-m', 'idfp.helper', ...args],
      { cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir, PYTHONIOENCODING: 'utf-8' }, maxBuffer: 64 * 1024 * 1024, timeout },
      (err, stdout, stderr) => {
        if (err?.killed) return reject(new HttpError(504, `no answer within ${Math.round(timeout / 1000)} s (the Python helper was stopped)`));
        if (err) return reject(new HttpError(500, `python helper failed: ${lastLines(stderr) || err.message}`.slice(0, 2000)));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new HttpError(500, `python helper returned invalid output: ${stdout.slice(0, 500)}`));
        }
      },
    );
    if (input !== undefined) child.stdin.end(JSON.stringify(input));
  });
}

/** items: [{id, code, class}] -> Map id -> meta | {error} */
export async function inspectSources(items) {
  const out = new Map();
  const todo = [];
  for (const it of items) {
    const k = sha256(`${it.class || ''}|${it.code || ''}`);
    if (cache.has(k)) out.set(it.id, cache.get(k));
    else todo.push({ ...it, k });
  }
  if (todo.length) {
    const res = await runHelper(['inspect'], todo.map(({ id, code, class: cls }) => ({ id, code, class: cls })));
    res.forEach((r, i) => {
      const v = r.error ? { error: r.error } : r.meta;
      cache.set(todo[i].k, v);
      out.set(todo[i].id, v);
    });
  }
  return out;
}


export const describeConnectors = () => runHelper(['describe-connectors']);

/** Profiles and quality checks over items' rows (idfp/profile.py): {storage, datasources, jobs} -> {job id: result}. */
export const profileJobs = (req, timeout = 10 * 60_000) => runHelper(['profile'], req, timeout);

/** Scan a data source or storage backend (idfp/scan.py): structure only. {datasource: cfg} | {backend, storage}, include,
 *  exclude, skip, depth, limits -> {kind, items, errors, truncated, took_ms} | {error}. A fresh process each time. */
export const scanSource = (req, timeout) => runHelper(['scan'], req, timeout);

/** Content search (idfp/content.py): an estimate before turning it on ({source, storage, datasources, sample, cpus} ->
 *  rows or files, columns, index size, time | {error}), and the cheap fingerprints of the hourly check. */
export const contentEstimate = (req) => runHelper(['content-estimate'], req, 5 * 60_000);
export const contentCheck = (req) => runHelper(['content-check'], req, 10 * 60_000);

/** Build the curator_text package from a NeMo Curator source zip: {zip (base64), previous, taken, allow_older} ->
 *  {report, package (base64)} | {error} (idfp/curator/importer.py; reads the code, never runs it). */
export const curatorImport = (req) => runHelper(['curator-import'], req, 3 * 60_000);

const lastLines = (text) => String(text || '').trim().split(/\r?\n/).slice(-3).join('\n');

// ---------------------------------------------------------------- warm helpers for data source actions
// Starting Python and importing the connector stack costs 1-2 s per call (much more on a busy host), so Test, Explore
// and preview reuse a few waiting `idfp.helper serve` processes: one request at a time each, stopped after
// SERVE_IDLE_MS without work or SERVE_MAX_USES requests (so runtime code changes are picked up).
const SERVE_IDLE = 2;
const SERVE_IDLE_MS = 10 * 60_000;
const SERVE_MAX_USES = 200;
const idleHelpers = [];

function startServeHelper() {
  const child = spawn(config.python, ['-m', 'idfp.helper', 'serve'], {
    cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir, PYTHONIOENCODING: 'utf-8' },
  });
  const h = { child, uses: 0, buf: '', err: '', onLine: null, onExit: null, timer: null };
  child.stdout.on('data', (d) => {
    h.buf += d;
    let i;
    while ((i = h.buf.indexOf('\n')) >= 0) {
      const line = h.buf.slice(0, i);
      h.buf = h.buf.slice(i + 1);
      h.onLine?.(line);
    }
  });
  child.stderr.on('data', (d) => { h.err = (h.err + d).slice(-4000); });
  child.stdin.on('error', () => {});
  // waiting helpers must not keep the server (or a test) alive; a call in progress is held by its timer
  child.unref();
  for (const s of [child.stdin, child.stdout, child.stderr]) s.unref?.();
  child.on('exit', () => {
    const i = idleHelpers.indexOf(h);
    if (i >= 0) idleHelpers.splice(i, 1);
    h.onExit?.();
  });
  child.on('error', () => h.onExit?.());
  return h;
}

function parkHelper(h) {
  if (h.uses >= SERVE_MAX_USES || idleHelpers.length >= SERVE_IDLE || h.child.exitCode !== null) return h.child.kill();
  h.timer = setTimeout(() => h.child.kill(), SERVE_IDLE_MS);
  h.timer.unref?.();
  idleHelpers.push(h);
}

function serveCall(input, timeout) {
  const h = idleHelpers.pop() || startServeHelper();
  clearTimeout(h.timer);
  h.uses += 1;
  h.err = '';
  return new Promise((resolve, reject) => {
    const done = (fn) => { clearTimeout(killer); h.onLine = null; h.onExit = null; fn(); };
    const killer = setTimeout(() => done(() => {
      h.child.kill(); // stuck in a connector call: never reused
      reject(new HttpError(504, `no answer within ${Math.round(timeout / 1000)} s`));
    }), timeout);
    h.onLine = (line) => done(() => {
      parkHelper(h);
      try {
        resolve(JSON.parse(line));
      } catch {
        reject(new HttpError(500, `python helper returned invalid output: ${line.slice(0, 500)}`));
      }
    });
    h.onExit = () => done(() => reject(new HttpError(500, `python helper failed: ${lastLines(h.err) || 'it stopped'}`.slice(0, 2000))));
    h.child.stdin.write(`${JSON.stringify(input)}\n`);
  });
}

/** Stop the waiting helpers (server shutdown, tests). */
export function stopHelpers() {
  for (const h of idleHelpers.splice(0)) {
    clearTimeout(h.timer);
    h.child.kill();
  }
}

/** {action: test|browse|preview|read-uri, cfg, datasources, ...} -> result ({error} on failure; never throws for connector errors) */
export const datasourceAction = (req, timeout = 60_000) => serveCall(req, timeout);

/**
 * Write one file into a file data source, streamed from `body` (the request): never fully in memory.
 * {cfg, path, replace, storage} -> {path, bytes}; 409 (code file.exists) when it exists and replace is not set.
 */
export function datasourceUpload(req, body) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.python, ['-m', 'idfp.helper', 'datasource-upload'], {
      cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir, PYTHONIOENCODING: 'utf-8' },
    });
    const timer = setTimeout(() => child.kill(), 60 * 60_000);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.stdin.on('error', () => {}); // the helper stopped early (file exists, connection refused): reported on close
    child.on('close', (code) => {
      clearTimeout(timer);
      body.unpipe?.(child.stdin);
      body.resume?.(); // drain what the browser still sends
      const msg = err.trim().split(/\r?\n/).pop() || `helper exited with ${code}`;
      if (code === 0) resolve(JSON.parse(out || '{}'));
      else if (code === 4) reject(new HttpError(409, msg, { code: 'file.exists' }));
      else reject(new HttpError(502, msg));
    });
    child.on('error', (e) => { clearTimeout(timer); reject(new HttpError(500, e.message)); });
    child.stdin.write(`${JSON.stringify(req)}\n`);
    body.pipe(child.stdin);
  });
}

/**
 * Stream one file of a file data source: resolves with the helper's stdout (raw bytes) once the first bytes arrive,
 * rejects with the connector's error if it fails before that. {cfg, path}
 */
export function datasourceDownload(req) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.python, ['-m', 'idfp.helper', 'datasource-download'], {
      cwd: config.runtimeDir, env: { ...process.env, PYTHONPATH: config.runtimeDir, PYTHONIOENCODING: 'utf-8' },
    });
    const timer = setTimeout(() => child.kill(), 60 * 60_000);
    let err = '';
    let started = false;
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.once('data', (chunk) => {
      started = true;
      child.stdout.pause();
      child.stdout.unshift(chunk);
      resolve(child.stdout);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (started) return;
      if (code === 0) resolve(child.stdout); // an empty file
      else reject(new HttpError(/NotFound|No such file|404/i.test(err) ? 404 : 502, err.trim().split(/\r?\n/).pop() || `helper exited with ${code}`));
    });
    child.on('error', (e) => { clearTimeout(timer); reject(new HttpError(500, e.message)); });
    child.stdin.end(JSON.stringify(req));
  });
}

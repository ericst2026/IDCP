/**
 * Storage monitoring, in the background (called from the scheduler tick):
 *   - health: every backend is checked every few minutes; each check is kept for a week (latency history)
 *   - usage:  every few hours each backend is measured (bytes, files, top folders; posix: disk capacity).
 *             A walk stops after `storageMeasureMaxFiles` files: the result is then marked approximate (a lower bound).
 * The Storage page shows both in its list; a backend's details can measure again on demand.
 */
import fsp from 'node:fs/promises';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { StorageBackend } from '../models/index.js';
import { makeUri, Storage } from './storage.js';
import { notify } from './notify.js';
import { settings } from './settings.js';

const metrics = () => col('storage_metrics');
const WEEK_S = 7 * 24 * 3600;
let indexed = false;
let lastCheck = 0;
let measuring = false;

async function ensureIndexes() {
  if (indexed) return;
  await metrics().createIndex({ backend: 1, at: -1 });
  await metrics().createIndex({ at: 1 }, { expireAfterSeconds: WEEK_S }); // MongoDB drops checks older than a week
  indexed = true;
}

/** Check one backend: store its health and add the check to its latency history. */
export async function checkBackend(name, storage) {
  await ensureIndexes();
  const before = (await StorageBackend.findOne({ name }, { health: 1 }).lean())?.health?.state;
  const health = await (storage || (await Storage.load())).check(name);
  if (before && before !== health.state && ['up', 'down'].includes(health.state)) {
    notify(`storage.${health.state}`, `storage backend ${name} is ${health.state === 'up' ? 'reachable again' : `unreachable: ${health.error || ''}`}`, { backend: name, path: '/storage' });
  }
  const at = new Date();
  await StorageBackend.collection.updateOne({ name }, { $set: { health: { ...health, checked_at: at } } });
  await metrics().insertOne({ backend: name, at, state: health.state, latency_ms: health.latency_ms ?? null });
  return health;
}

/** Disk capacity of a posix backend as the API sees it (null for object storage). */
async function diskOf(b) {
  if (b.kind === 's3' || !b.posix?.path) return null;
  try {
    const st = await fsp.statfs(b.posix.path);
    return { total: st.blocks * st.bsize, free: st.bavail * st.bsize, used: (st.blocks - st.bfree) * st.bsize };
  } catch (e) {
    return { error: `not visible to the API (${e.code || e.message})` };
  }
}

const STOP = Symbol('enough');

/** Measure everything on a backend (up to the file cap) and store it on the backend as `usage`. */
export async function measureBackend(name, storage) {
  const st = storage || (await Storage.load());
  const b = await StorageBackend.findOne({ name }).lean();
  if (!b) return null;
  const max = config.storageMeasureMaxFiles;
  const u = { bytes: 0, files: 0, parts: {} };
  let approximate = false;
  const started = Date.now();
  try {
    await st.walk(makeUri(name, ''), ({ rel, size }) => {
      u.bytes += size;
      u.files += 1;
      const top = rel.includes('/') ? rel.split('/')[0] : '.';
      u.parts[top] = (u.parts[top] || 0) + size;
      if (u.files >= max) throw STOP;
    });
  } catch (e) {
    if (e !== STOP) throw e;
    approximate = true;
  }
  const usage = {
    bytes: u.bytes, files: u.files, approximate,
    folders: Object.entries(u.parts).map(([folder, bytes]) => ({ folder, bytes })).sort((x, y) => y.bytes - x.bytes).slice(0, 25),
    disk: await diskOf(b),
    measured_at: new Date(), took_ms: Date.now() - started,
  };
  await StorageBackend.collection.updateOne({ name }, { $set: { usage } });
  return usage;
}

/** The latency history of a backend: [{at, state, latency_ms}], oldest first. */
export async function latencyHistory(name, hours = 24) {
  await ensureIndexes();
  const since = new Date(Date.now() - hours * 3600_000);
  return metrics().find({ backend: name, at: { $gte: since } }, { projection: { _id: 0, at: 1, state: 1, latency_ms: 1 } }).sort({ at: 1 }).toArray();
}

/** One scheduler tick: health checks when due; usage measurements in the background when due (never blocks the tick). */
export async function storageTick() {
  const now = Date.now();
  const cfg = await settings();
  if (now - lastCheck >= cfg.storage_check_minutes * 60_000) {
    lastCheck = now;
    const st = await Storage.load();
    for (const b of await StorageBackend.find({}).select('name').lean()) {
      try { await checkBackend(b.name, st); } catch (e) { console.warn(`[storage] check ${b.name}: ${e.message}`); }
    }
  }
  if (measuring) return;
  const due = (await StorageBackend.find({}).select('name usage.measured_at').lean())
    .filter((b) => !b.usage?.measured_at || now - new Date(b.usage.measured_at).getTime() >= cfg.storage_measure_hours * 3_600_000);
  if (!due.length) return;
  measuring = true;
  (async () => {
    try {
      const st = await Storage.load();
      for (const b of due) {
        try { await measureBackend(b.name, st); } catch (e) { console.warn(`[storage] measure ${b.name}: ${e.message}`); }
      }
    } finally {
      measuring = false;
    }
  })();
}

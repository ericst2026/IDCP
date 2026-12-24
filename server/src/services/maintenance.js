/**
 * Maintenance jobs, run from the scheduler tick (Admin → Settings switches them on):
 *   - backup:  on its cron schedule (server time zone), an export of everything into <backend>/<path>/<stamp>/idfp-backup.zip,
 *              keeping the newest `keep` backups
 *   - cleanup: on its cron schedule (server time zone), deletes the files of finished runs older than `older_than_days`, except each
 *              flow's newest `keep_last_per_flow` runs and runs holding a data asset's latest version (history stays)
 *   - stuck:   every few minutes, a running run with no finished item for `stuck_minutes` is marked stuck (once)
 */
import parser from 'cron-parser';
import { col } from '../config/db.js';
import { audit, Run } from '../models/index.js';
import { buildExport, everything } from '../routes/transfer.js';
import { notify } from './notify.js';
import { checkFreshness } from './catalog.js';
import { deleteRunFiles, latestAssetHolders } from './runs.js';
import { jobState, scheduleTimezone, settings } from './settings.js';
import { makeUri, Storage } from './storage.js';

const DAY = 24 * 3600_000;
let busy = false;
let lastStuck = 0;

/** The next time a cron expression fires after `from`, in the server's time zone (null when it cannot be read). */
export function nextCron(cron, from = new Date()) {
  try {
    return parser.parseExpression(String(cron || ''), { currentDate: from, tz: scheduleTimezone() }).next().toDate();
  } catch {
    return null;
  }
}

/**
 * What is wrong with a schedule's cron expression, or null. Five fields (minute hour day month weekday) or an alias
 * such as @daily: a sixth (seconds) field would fire many times a minute. It must have a next date: "0 0 30 2 *"
 * (30 February) parses field by field but never fires. An empty expression reads as "every minute": refused too.
 */
export function cronProblem(cron) {
  const c = String(cron ?? '').trim();
  if (!c) return 'the cron expression is empty';
  if (!c.startsWith('@') && c.split(/\s+/).length !== 5) return `cron expression "${c}" must have 5 fields: minute hour day month weekday`;
  try {
    parser.parseExpression(c, { tz: scheduleTimezone() }).next();
  } catch (e) {
    return `cannot read the cron expression "${c}": ${e.message}`;
  }
  return null;
}

/** Due: the schedule fired since the job last ran (or since the schedule was saved, the first time). */
const due = (cron, last, since) => {
  const next = nextCron(cron, new Date(last || since || Date.now()));
  return Boolean(next && next <= new Date());
};

// ---------------------------------------------------------------- backup

/** Make a backup now: returns {uri, bytes, items}. Old backups beyond `keep` are removed. */
export async function runBackup(user = 'the platform') {
  const s = (await settings()).backup;
  const { zip, manifest } = await buildExport({ ...(await everything()), include_dependencies: false, include_secrets: s.include_secrets === true }, user);
  const stamp = new Date().toISOString().slice(0, 23).replace(/[-:]/g, '').replace('T', '-').replace('.', '');
  const folder = `${String(s.path || 'backups').replace(/^\/+|\/+$/g, '')}`;
  const st = await Storage.load();
  const uri = makeUri(s.backend, `${folder}/${stamp}/idfp-backup.zip`);
  await st.write(uri, zip);
  const items = ['operators', 'flows', 'datasources', 'storage', 'docs', 'datasets', 'check_rules'].reduce((n, k) => n + manifest[k].length, 0);
  // keep the newest `keep` backups
  const all = await listBackups();
  for (const old of all.slice(Math.max(1, Number(s.keep) || 7))) await st.removeTree(old.folder_uri).catch(() => {});
  await jobState('backup', { last_at: new Date(), last_uri: uri, last_bytes: zip.length, last_error: null });
  await audit(user, 'backup.done', uri, { bytes: zip.length, items, include_secrets: s.include_secrets === true });
  return { uri, bytes: zip.length, items };
}

/** The stored backups, newest first: [{name, uri, folder_uri, bytes, at}]. */
export async function listBackups() {
  const s = (await settings()).backup;
  const folder = String(s.path || 'backups').replace(/^\/+|\/+$/g, '');
  const st = await Storage.load();
  const found = [];
  try {
    await st.walk(makeUri(s.backend, folder), ({ rel, size }) => {
      if (rel.endsWith('/idfp-backup.zip')) {
        const name = rel.split('/')[0];
        found.push({ name, uri: makeUri(s.backend, `${folder}/${rel}`), folder_uri: makeUri(s.backend, `${folder}/${name}`), bytes: size });
      }
    });
  } catch {
    return [];
  }
  return found.sort((a, b) => b.name.localeCompare(a.name));
}

// ---------------------------------------------------------------- cleanup

/** Runs whose files the cleanup rules would delete: [{run_id, flow_name, created_at, bytes}]. */
export async function cleanupCandidates() {
  const c = (await settings()).cleanup;
  const before = new Date(Date.now() - Math.max(1, Number(c.older_than_days) || 30) * DAY);
  const keepN = Math.max(0, Number(c.keep_last_per_flow) || 0);
  const runs = await Run.find({ status: { $in: ['succeeded', 'failed', 'cancelled'] }, files_removed_at: { $exists: false } },
    { flow_id: 1, flow_name: 1, created_at: 1, storage: 1 }).sort({ created_at: -1 }).lean();
  // runs holding files of a data asset's latest version keep them (other flows read them), also reused ones
  const latest = new Set((await latestAssetHolders()).keys());
  const seen = {};
  const out = [];
  for (const r of runs) {
    seen[r.flow_id] = (seen[r.flow_id] || 0) + 1;
    if (seen[r.flow_id] <= keepN || new Date(r.created_at) >= before || latest.has(r._id)) continue;
    out.push({ run_id: r._id, flow_name: r.flow_name, created_at: r.created_at, bytes: r.storage?.bytes ?? null });
  }
  return out;
}

/** Apply the cleanup rules now: {runs, freed, skipped}. */
export async function runCleanup(user = 'the platform') {
  let runs = 0;
  let freed = 0;
  const skipped = [];
  for (const c of await cleanupCandidates()) {
    try {
      const r = await deleteRunFiles(c.run_id, user);
      runs += 1;
      freed += Number(r?.bytes ?? r?.freed?.bytes ?? c.bytes ?? 0);
    } catch (e) {
      skipped.push({ run_id: c.run_id, reason: e.message });
    }
  }
  await jobState('cleanup', { last_at: new Date(), last_runs: runs, last_freed: freed, last_skipped: skipped.length });
  await audit(user, 'cleanup.done', 'runs', { runs, freed, skipped: skipped.length });
  return { runs, freed, skipped };
}

// ---------------------------------------------------------------- stuck runs

/** Mark running runs with no finished item for `stuck_minutes` (and clear the mark when they move again). */
export async function checkStuck() {
  const minutes = Math.max(5, Number((await settings()).stuck_minutes) || 30);
  const limit = new Date(Date.now() - minutes * 60_000);
  for (const r of await Run.find({ status: 'running' }, { flow_name: 1, started_at: 1, stuck_since: 1 }).lean()) {
    const last = await col('work_items').find({ run_id: r._id, finished_at: { $ne: null } }, { projection: { finished_at: 1 } }).sort({ finished_at: -1 }).limit(1).next();
    const lastMove = last?.finished_at || r.started_at;
    if (lastMove && new Date(lastMove) < limit) {
      if (!r.stuck_since) {
        await Run.collection.updateOne({ _id: r._id }, { $set: { stuck_since: new Date(lastMove) } });
        notify('run.stuck', `run ${r._id} of ${r.flow_name} made no progress for ${minutes} minutes`, { run_id: r._id, flow: r.flow_name, path: `/runs/${r._id}` });
      }
    } else if (r.stuck_since) {
      await Run.collection.updateOne({ _id: r._id }, { $unset: { stuck_since: '' } });
    }
  }
}

// ---------------------------------------------------------------- the tick

/** Fire once: mark a due job as started, only if its last start is still the one this tick saw. */
async function claimJob(key) {
  const prev = (await jobState(key)).last_at ?? null;
  try {
    const r = await col('settings').updateOne({ _id: `job:${key}`, last_at: prev }, { $set: { last_at: new Date(), started_at: new Date() } }, { upsert: true });
    return r.modifiedCount > 0 || r.upsertedCount > 0;
  } catch (e) {
    if (e?.code === 11000) return false; // another instance claimed it at the same moment
    throw e;
  }
}

export async function maintenanceTick() {
  if (busy) return;
  busy = true;
  try {
    const s = await settings();
    if (Date.now() - lastStuck > 2 * 60_000) {
      lastStuck = Date.now();
      await checkStuck().catch((e) => console.warn('[maintenance] stuck check:', e.message));
      await checkFreshness().catch((e) => console.warn('[maintenance] freshness:', e.message));
    }
    if (s.backup.enabled && due(s.backup.cron, (await jobState('backup')).last_at, s.updated_at) && (await claimJob('backup'))) {
      try {
        const b = await runBackup();
        notify('backup.done', `backup made: ${b.items} items, ${Math.round(b.bytes / 1024)} KB`, { uri: b.uri });
      } catch (e) {
        await jobState('backup', { last_at: new Date(), last_error: e.message });
        notify('backup.failed', `the automatic backup failed: ${e.message}`);
      }
    }
    if (s.cleanup.enabled && due(s.cleanup.cron, (await jobState('cleanup')).last_at, s.updated_at) && (await claimJob('cleanup'))) {
      const c = await runCleanup();
      if (c.runs) notify('cleanup.done', `cleanup deleted the files of ${c.runs} run(s), ${Math.round(c.freed / 1048576)} MB freed`, { runs: c.runs, freed: c.freed });
    }
  } catch (e) {
    console.warn('[maintenance]', e.message);
  } finally {
    busy = false;
  }
}

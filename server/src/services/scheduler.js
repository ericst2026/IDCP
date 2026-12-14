/**
 * Background loop, run by one API instance at a time (the holder of the leader lease, see leader.js):
 *   - lease sweep: items whose lease expired go back to pending (lost worker or driver)
 *   - lost drivers: a running run whose driver stopped heart-beating gets a new driver
 *   - cron schedules: flows with an enabled cron start runs when due
 *   - asset sensors: flows that watch a data asset start a run when a new version appears
 *   - scheduled checks: datasets whose checks run on a cron schedule (Quality tab)
 *   - scans: data sources and storage backends are scanned for tables on their schedule (nightly by default)
 *   - content search: indexing jobs finished and started (a few at a time), the hourly check for outside changes
 */
import parser from 'cron-parser';
import { config } from '../config/env.js';
import { Asset, Flow, Run } from '../models/index.js';
import { jobStatus, launch } from './launcher.js';
import { requeueExpired } from './ledger.js';
import { createRun, setRunStatus } from './runs.js';
import { storageTick } from './storageMonitor.js';
import { maintenanceTick } from './maintenance.js';
import { scheduleTimezone, settings } from './settings.js';
import { holdLease, releaseLease } from './leader.js';
import { datasetCheckTick } from './catalog.js';
import { scanTick } from './scan.js';
import { contentTick } from './contentIndex.js';

async function trigger(flow, kind) {
  try {
    const run = await createRun(flow._id, `${kind}@scheduler`, { trigger: kind });
    await launch(run._id);
  } catch (e) {
    console.error(`[scheduler] flow ${flow.name}: ${kind} trigger failed: ${e.message}`);
  }
}

export async function tick() {
  await requeueExpired();
  try { await storageTick(); } catch (e) { console.warn('[storage] monitor:', e.message); }
  maintenanceTick(); // backups, cleanup, stuck runs: in the background, never blocks the tick
  const cutoff = Date.now() - 120_000;
  for (const run of await Run.find({ status: { $in: ['running', 'pausing', 'queued'] } }, { driver: 1, status: 1 }).lean()) {
    const drv = run.driver || {};
    const beat = drv.heartbeat_at || drv.submitted_at;
    if (beat && new Date(beat).getTime() > cutoff) continue;
    if (drv.mode === 'ray' && drv.submission_id) {
      const job = await jobStatus(drv.submission_id);
      if (['PENDING', 'RUNNING'].includes(job)) continue;
      // Ray's dashboard did not answer (a busy cluster): the driver may well be alive, and a new one could not be
      // started anyway. Wait, up to 10 minutes without a heartbeat
      if (job === null && beat && new Date(beat).getTime() > Date.now() - 600_000) continue;
    }
    if (run.status === 'pausing') {
      await setRunStatus(run._id, 'paused');
      continue;
    }
    // fire once: only if nobody relaunched it meanwhile (its driver record is still the one we looked at)
    const claimed = await Run.collection.updateOne({ _id: run._id, status: run.status, 'driver.submitted_at': drv.submitted_at ?? null, 'driver.heartbeat_at': drv.heartbeat_at ?? null },
      { $set: { status: 'queued' } });
    if (!claimed.modifiedCount) continue;
    console.warn(`[scheduler] run ${run._id}: driver lost, starting a new one`);
    try {
      await launch(run._id);
    } catch (e) {
      // the cluster did not take the new driver (often briefly unreachable): try again on a later tick, give up after 3
      const tries = (drv.launch_failures || 0) + 1;
      if (tries < 3) {
        console.warn(`[scheduler] run ${run._id}: could not start a new driver (try ${tries}): ${e.message}`);
        await Run.collection.updateOne({ _id: run._id }, { $set: { 'driver.submitted_at': new Date(), 'driver.heartbeat_at': null, 'driver.launch_failures': tries } });
      } else {
        await setRunStatus(run._id, 'failed', `could not start driver: ${e.message}`);
      }
    }
  }

  await settings(); // the schedules' time zone in effect
  for (const flow of await Flow.find({ 'schedule.enabled': true, deleted: { $ne: true } }).lean()) {
    const sched = flow.schedule || {};
    if (!String(sched.cron || '').trim()) continue; // enabled but no expression: nothing to schedule
    let next;
    try {
      next = parser.parseExpression(sched.cron, { currentDate: sched.last_at ? new Date(sched.last_at) : new Date(), tz: scheduleTimezone() }).next().toDate();
    } catch {
      continue;
    }
    if (!sched.last_at) {
      await Flow.collection.updateOne({ _id: flow._id }, { $set: { 'schedule.last_at': new Date(), 'schedule.next_at': next } });
    } else if (next <= new Date()) {
      // fire once: claim this firing first ("still the previous one?"), then start the run
      const claimed = await Flow.collection.updateOne({ _id: flow._id, 'schedule.last_at': sched.last_at }, { $set: { 'schedule.last_at': new Date() } });
      if (claimed.modifiedCount) await trigger(flow, 'schedule');
    }
  }

  for (const flow of await Flow.find({ 'sensor.enabled': true, deleted: { $ne: true } }).lean()) {
    const sensor = flow.sensor || {};
    const asset = await Asset.findOne({ name: sensor.asset }).lean();
    if (asset && (asset.latest_version || 0) > Number(sensor.seen_version || 0)) {
      const claimed = await Flow.collection.updateOne({ _id: flow._id, 'sensor.seen_version': sensor.seen_version ?? null }, { $set: { 'sensor.seen_version': asset.latest_version } });
      if (claimed.modifiedCount && sensor.seen_version !== undefined && sensor.seen_version !== null) await trigger(flow, 'sensor');
    }
  }

  try { await datasetCheckTick(); } catch (e) { console.warn('[scheduler] dataset checks:', e.message); }
  try { await scanTick(); } catch (e) { console.warn('[scheduler] scans:', e.message); }
  await contentTick(); // never throws
}

let timer = null;
export function startScheduler() {
  if (!config.schedulerEnabled || timer) return;
  let busy = false;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (!(await holdLease())) return; // another instance runs the scheduler
      await tick();
    } catch (e) {
      console.error('[scheduler] tick failed:', e);
    } finally {
      busy = false;
    }
  }, config.schedulerIntervalMs);
}

export async function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  await releaseLease();
}

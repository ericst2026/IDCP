/**
 * One scheduler for many API instances: a leader lease in MongoDB (settings {_id: 'scheduler'}). Every instance tries
 * each tick to take or renew it; only the holder runs the background loop (schedules, sensors, lost drivers, backups,
 * cleanup). If the holder stops, its lease runs out after LEASE_MS and another instance takes over by itself.
 * Everything else in the API is stateless, so any number of instances can serve requests behind a load balancer.
 */
import crypto from 'node:crypto';
import os from 'node:os';
import { col } from '../config/db.js';
import { notify } from './notify.js';

export const LEASE_MS = 30_000;
export const ME = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
const doc = () => col('settings');

let leading = false;

/** Take or renew the lease; true when this instance holds it now. */
export async function holdLease() {
  const now = new Date();
  try {
    const before = await doc().findOneAndUpdate(
      { _id: 'scheduler', $or: [{ until: { $lt: now } }, { holder: ME }, { holder: { $exists: false } }] },
      [{ $set: { since: { $cond: [{ $eq: ['$holder', ME] }, '$since', now] }, holder: ME, until: new Date(now.getTime() + LEASE_MS), renewed_at: now } }],
      { upsert: true, returnDocument: 'before' },
    );
    const prev = before?.value !== undefined ? before.value : before; // driver versions differ
    if (!leading) {
      leading = true;
      // taken over from an instance that stopped without handing over (a released lease has until = 0: no alarm)
      if (prev?.holder && prev.holder !== ME && new Date(prev.until).getTime() > 0) {
        console.warn(`[scheduler] took over from ${prev.holder} (its lease ran out at ${new Date(prev.until).toISOString()})`);
        notify('scheduler.takeover', `the scheduler moved to ${ME}: the previous instance (${prev.holder}) stopped renewing its lease`, { from: prev.holder, to: ME });
      } else console.log(`[scheduler] this instance runs the scheduler (${ME})`);
    }
    return true;
  } catch (e) {
    if (e?.code !== 11000) console.warn('[scheduler] lease:', e.message); // 11000: another instance holds it
    if (leading) console.warn('[scheduler] lost the lease: another instance runs the scheduler now');
    leading = false;
    return false;
  }
}

/** Who runs the scheduler now (for the dashboard). */
export async function leaseInfo() {
  const d = await doc().findOne({ _id: 'scheduler' });
  if (!d) return null;
  return { holder: d.holder, since: d.since, until: d.until, alive: new Date(d.until).getTime() > Date.now(), this_instance: d.holder === ME };
}

/** Give the lease up on shutdown, so another instance takes over at once. */
export async function releaseLease() {
  if (!leading) return;
  leading = false;
  await doc().updateOne({ _id: 'scheduler', holder: ME }, { $set: { until: new Date(0) } }).catch(() => {});
}

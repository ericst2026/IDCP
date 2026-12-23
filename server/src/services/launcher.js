/**
 * Starting run drivers (the driver itself is Python: idfp.runtime.driver).
 *
 *   ray        submit `python -m idfp.runtime.driver --run <id>` as a Ray job through the Jobs REST API
 *              (the driver then lives inside the cluster, next to its workers)
 *   subprocess start the driver next to the API without Ray (every step in-process) — development and tests
 *
 * v1 uses one fixed Ray cluster; a future "cluster per run" implementation plugs in behind launch()/stop().
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { config } from '../config/env.js';
import { Run } from '../models/index.js';
import { newId, sha256 } from '../utils/util.js';

const dashboard = () => config.rayDashboard.replace(/\/$/, '');

export async function launch(runId, mode = config.driverLauncher) {
  const submission = `idfp-${runId}-${newId().slice(0, 6)}`;
  const env = { IDFP_API_URL: config.apiUrlForWorkers, IDFP_WORKER_TOKEN: config.workerToken };
  const info = { mode, submission_id: submission, submitted_at: new Date(), heartbeat_at: null };
  // the driver's key to its run's context (with data source secrets): Ray shows a job's env to any code on the
  // cluster, so the key works only briefly after its first use (internal /runs/:id/context); a relaunch makes a new one
  const contextKey = randomBytes(24).toString('hex');
  env.IDFP_RUN_CONTEXT_KEY = contextKey;
  await Run.collection.updateOne({ _id: runId }, { $set: { context_key: sha256(contextKey), context_key_used_at: null } });
  if (mode === 'ray') {
    // a busy cluster's dashboard may miss a call ("fetch failed", timeout): try a few times before giving up
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(`${dashboard()}/api/jobs/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entrypoint: `python -m idfp.runtime.driver --run ${runId}`, submission_id: submission, runtime_env: { env_vars: env }, metadata: { idfp_run: runId } }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((ok) => setTimeout(ok, 3000 * attempt));
        continue;
      }
      if (res.ok) break;
      const text = (await res.text()).slice(0, 300);
      if (attempt > 1 && /already exists/i.test(text)) break; // an earlier try did reach Ray (its answer was lost)
      throw new Error(`Ray job submission failed: ${res.status} ${text}`);
    }
  } else if (mode === 'subprocess') {
    const child = spawn(config.python, ['-m', 'idfp.runtime.driver', '--run', runId, '--no-ray'], {
      cwd: config.runtimeDir,
      env: { ...process.env, ...env, PYTHONPATH: config.runtimeDir },
      stdio: process.env.IDFP_DRIVER_LOG ? 'inherit' : 'ignore',
      detached: false,
    });
    child.on('error', (e) => console.error(`[launcher] driver for ${runId} failed to start: ${e.message}`));
    info.pid = child.pid;
  } else {
    throw new Error(`unknown launcher "${mode}"`);
  }
  await Run.collection.updateOne({ _id: runId }, { $set: { driver: info } });
  return info;
}

/** Ray job state (PENDING, RUNNING, SUCCEEDED, FAILED, STOPPED) or null if unknown/unreachable. */
export async function jobStatus(submissionId) {
  try {
    const res = await fetch(`${dashboard()}/api/jobs/${submissionId}`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? (await res.json()).status : null;
  } catch {
    return null;
  }
}

/** Nodes and resources of the (single, fixed) Ray cluster, from the dashboard API. */
export async function clusterStatus() {
  try {
    const res = await fetch(`${dashboard()}/nodes?view=summary`, { signal: AbortSignal.timeout(10_000) });
    const data = await res.json();
    const all = (data?.data?.summary || []).map(slimNode);
    // a restarted Ray node comes back with a new id; Ray keeps the old one as DEAD until the head restarts, and
    // after a while forgets its address. Hide a dead node when a live node runs at its address, or when its address
    // is gone (nothing left to show); a machine that is down with a known address stays listed. The count is shown.
    const live = new Set(all.filter((n) => n.state === 'ALIVE').map((n) => n.ip));
    const shown = (n) => n.state === 'ALIVE' || (n.ip && !live.has(n.ip));
    const nodes = all.filter(shown)
      .sort((a, b) => (b.head - a.head) || (a.state === 'ALIVE' ? -1 : 1) - (b.state === 'ALIVE' ? -1 : 1) || a.ip.localeCompare(b.ip));
    return { reachable: true, dashboard: config.rayDashboardPublic, nodes, dead_hidden: all.length - nodes.length };
  } catch (e) {
    return { reachable: false, dashboard: config.rayDashboardPublic, error: String(e.message).slice(0, 300), nodes: [] };
  }
}

/** The parts of a Ray node summary worth showing: role, state, CPU, GPU, memory, object store, processes. */
function slimNode(n) {
  const r = n.raylet || {};
  const total = r.resourcesTotal || {};
  const [memTotal, , memPercent, memUsed] = n.mem || [];
  return {
    id: r.nodeId,
    ip: r.nodeManagerAddress || n.ip || '',
    hostname: n.hostname,
    head: Boolean(r.isHeadNode),
    state: r.state || 'UNKNOWN',
    cpus: total.CPU ?? 0, // CPUs Ray may schedule on (0 on the head: it only coordinates)
    gpus: total.GPU ?? 0,
    // each GPU of the machine as the dashboard agent reads it (needs pynvml in the image): model, use now, memory
    gpu_list: (n.gpus || []).map((g) => ({
      name: String(g.name || '').replace(/^NVIDIA\s+(GeForce\s+)?/, ''),
      percent: g.utilizationGpu ?? null,
      mem_used: g.memoryUsed != null ? g.memoryUsed * 1024 * 1024 : null, // MiB → bytes
      mem_total: g.memoryTotal != null ? g.memoryTotal * 1024 * 1024 : null,
    })),
    memory: total.memory ?? null, // bytes Ray may hand to steps (their resources.memory)
    cpu_percent: n.cpu ?? null, // machine CPU use now
    mem_total: memTotal ?? null,
    mem_used: memUsed ?? null,
    mem_percent: memPercent ?? null,
    store_total: total.objectStoreMemory ?? null,
    store_used: r.objectStoreUsedMemory ?? null,
    processes: r.numWorkers ?? (r.coreWorkersStats || []).length,
    started_at: r.startTimeMs ? new Date(Number(r.startTimeMs)).toISOString() : null,
    ended_at: Number(r.endTimeMs) ? new Date(Number(r.endTimeMs)).toISOString() : null,
  };
}

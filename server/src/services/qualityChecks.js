// Data quality → Checks: every quality check in use, one row each, with its latest result. Built from what exists:
// datasets' checks and freshness rules, the step checks of each flow's latest published version, the dataset check
// history (dataset_checks: runs, Check now, schedules) and the results stored on published runs (runs.checks).
import { col } from '../config/db.js';
import { Flow, FlowVersion, Run } from '../models/index.js';
import { canonicalJson } from '../utils/util.js';
import { dueAt, mayManageDataset, producerOf } from './catalog.js';

/** Which configured check a result belongs to: a check rule by name and version, a built-in check by kind and arguments. */
export const checkSig = (c) => (c?.rule ? `R|${c.rule}|${Number(c.version)}` : `C|${c?.check}|${canonicalJson(c?.args || {})}`);

/** The check as configured (what the Checks page shows as its rule). */
const conf = (c) => ({ check: c.check, rule: c.rule, version: c.version, args: c.args || {}, ...(c.warn && { warn: c.warn }), severity: c.severity || 'error', scope: c.scope || 'run' });

/** A stored result, trimmed to what the list shows. */
const res = (x, extra = {}) => ({ status: x.status, severity: x.severity, level: x.level, detail: x.detail, rows: x.rows, ...extra });

/**
 * [{id, target: 'dataset'|'step', type: 'check'|'freshness', urn, dataset, dataset_kind, flow_id, flow, step, flow_version,
 *   check, result: {status, severity, detail, at, trigger, run_id, by} | null, running, may_check}]
 * `user` decides may_check (Check now on a dataset: its owners, the producing flow's owner, an admin).
 */
export async function checksOverview(user) {
  const rows = [];

  // ---- datasets: their checks and freshness rules
  const datasets = await col('datasets').find({ $or: [{ 'checks.0': { $exists: true } }, { 'freshness.hours': { $gt: 0 } }] },
    { projection: { name: 1, kind: 1, path: 1, owners: 1, checks: 1, freshness: 1, late_since: 1, last_written: 1, last_written_run: 1, check_running: 1, check_schedule: 1 } }).toArray();
  const withChecks = datasets.filter((d) => d.checks?.length);
  // the latest result of each distinct check per dataset (not the results of step checks recorded on the dataset)
  const latest = withChecks.length ? await col('dataset_checks').aggregate([
    { $match: { urn: { $in: withChecks.map((d) => d._id) }, on: { $ne: 'step' } } },
    { $sort: { at: -1 } },
    { $group: { _id: { urn: '$urn', check: '$check', rule: '$rule', version: '$version', args: '$args' }, doc: { $first: '$$ROOT' } } },
  ], { allowDiskUse: true }).toArray() : [];
  const byDataset = new Map();
  for (const { doc } of latest) {
    const m = byDataset.get(doc.urn) || byDataset.set(doc.urn, new Map()).get(doc.urn);
    const k = checkSig(doc);
    if (!m.has(k) || m.get(k).at < doc.at) m.set(k, doc);
  }
  for (const d of datasets) {
    const producer = d.kind === 'asset' ? await producerOf(d) : null;
    const may = await mayManageDataset(user, d, producer);
    const base = { target: 'dataset', urn: d._id, dataset: d.name, dataset_kind: d.kind, owners: d.owners || [], running: Boolean(d.check_running),
      scheduled: Boolean(d.check_schedule?.enabled), may_check: may && Boolean(d.checks?.length) };
    (d.checks || []).forEach((c, i) => {
      const r = byDataset.get(d._id)?.get(checkSig(c));
      rows.push({ ...base, id: `${d._id}#${i}`, type: 'check', check: conf(c),
        result: r ? res(r, { at: r.at, trigger: r.trigger || 'run', run_id: r.run_id || null, flow: r.flow || null, step: r.step || null, by: r.by || null }) : null });
    });
    if (d.freshness?.hours > 0) {
      const late = Boolean(d.late_since);
      rows.push({ ...base, may_check: false, id: `${d._id}#freshness`, type: 'freshness',
        check: { check: 'freshness', args: { hours: d.freshness.hours }, severity: 'warn', scope: 'dataset' },
        result: { status: late ? 'late' : d.last_written ? 'pass' : 'none', severity: 'warn', since: d.late_since || null, due_at: dueAt(d) || null,
          at: d.last_written || null, run_id: d.last_written_run || null, trigger: 'freshness' } });
    }
  }

  // ---- flow steps: the checks of each flow's latest published version, and the latest published run's results
  const flows = await Flow.find({ deleted: { $ne: true }, system: { $ne: true }, latest_version: { $gt: 0 } }, { name: 1, owner: 1, editors: 1, latest_version: 1 }).lean();
  for (const f of flows) {
    const fv = await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }, { 'spec.steps': 1 }).lean();
    const steps = Object.entries(fv?.spec?.steps || {}).filter(([, s]) => Array.isArray(s?.checks) && s.checks.length);
    if (!steps.length) continue;
    // test runs (working copy) do not count, as in a dataset's history
    const run = await Run.findOne({ flow_id: f._id, draft: { $ne: true }, 'checks.0': { $exists: true } }, { checks: 1, trigger: 1, created_by: 1, created_at: 1, finished_at: 1, updated_at: 1, flow_version: 1 })
      .sort({ created_at: -1 }).lean();
    for (const [sid, s] of steps) {
      s.checks.forEach((c, i) => {
        const r = (run?.checks || []).find((x) => x.step === sid && x.on === 'step' && checkSig(x) === checkSig(c));
        rows.push({ target: 'step', type: 'check', id: `${f._id}/${sid}#${i}`, flow_id: f._id, flow: f.name, step: sid, flow_version: f.latest_version,
          owners: [f.owner, ...(f.editors || [])].filter(Boolean), may_check: false, check: conf(c),
          result: r ? res(r, { at: run.finished_at || run.updated_at || run.created_at, trigger: 'run', run_id: run._id, run_trigger: run.trigger || 'manual', flow_version: run.flow_version }) : null });
      });
    }
  }
  return rows;
}

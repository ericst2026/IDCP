// The data catalog: the Datasets list and one page per dataset (plans/data-catalog.md, feature 0).
import { Router } from 'express';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit, Flow, User } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { addDataset, assertMayCheck, assertMayManageDataset, datasetChecks, dueAt, ensureExportedDatasets, KINDS, lineage, mayManageDataset, nextCheckAt, producerOf, specStepWrites, startDatasetCheck, writerChecks } from '../services/catalog.js';
import { loadRules } from '../services/checkRules.js';
import { cronProblem, nextCron } from '../services/maintenance.js';
import { notify } from '../services/notify.js';
import { deleteExported, usageOf } from './flows.js';
import { checkProblems, cleanCheck, normalize } from '../services/spec.js';
import { checksOverview } from '../services/qualityChecks.js';
import { queueFoundTables, queueSearch } from '../services/searchOutbox.js';
import { cleanColumnNote, foundOfDataset } from '../services/scan.js';
import { dropContent } from '../services/contentIndex.js';
import { langOf, translate } from '../utils/i18n.js';

const r = Router();

/** Every dataset, with how many flow steps read and write it; exported ones with their latest version and producer. */
r.get('/datasets', async (req, res) => {
  const q = {};
  if (req.query.kind && KINDS[req.query.kind]) q.kind = req.query.kind;
  await ensureExportedDatasets();
  const [list, uses, assets] = await Promise.all([
    col('datasets').find(q).sort({ name: 1 }).limit(20000).toArray(),
    // what the flows do now: a use only an older flow version had is history (like in lineage)
    col('dataset_uses').aggregate([{ $match: { current: { $ne: false } } }, { $group: { _id: { urn: '$urn', role: '$role' }, flows: { $addToSet: '$flow_id' } } }]).toArray(),
    col('assets').find({ deleted: { $ne: true } }, { projection: { name: 1, flow: 1, step: 1, latest_version: 1, updated_at: 1 } }).toArray(),
  ]);
  const by = {};
  for (const u of uses) (by[u._id.urn] ||= {})[u._id.role] = u.flows.length;
  const exp = new Map(assets.map((a) => [`asset:${a.name}`, a]));
  res.json(list.map((d) => {
    const a = exp.get(d._id);
    return { ...d, urn: d._id, readers: by[d._id]?.read || 0, writers: by[d._id]?.write || 0,
      ...(a && { latest_version: a.latest_version ?? null, producer: { flow: a.flow, step: a.step }, version_at: a.updated_at }) };
  }));
});

/** One dataset: what people wrote on it, and the flow steps that read or write it. */
r.get('/datasets/:urn', async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  const uses = await col('dataset_uses').find({ urn: d._id }).sort({ last_at: -1 }).toArray();
  const schema = d.schema_hash ? await col('dataset_schemas').findOne({ _id: `${d._id}|${d.schema_hash}` }) : null;
  // an exported dataset: the flow and step that produce it, and its latest version (the versions: GET /assets/<name>)
  let exported = null;
  const producer = await producerOf(d);
  if (d.kind === 'asset') {
    const a = await col('assets').findOne({ name: d.path || d.name, deleted: { $ne: true } });
    const latest = a?.latest_version ? await col('asset_versions').findOne({ asset: a.name, version: a.latest_version }) : null;
    exported = { name: d.path || d.name, flow: a?.flow ?? null, flow_id: producer?._id ?? null, step: a?.step ?? null, flow_owner: producer?.owner ?? null,
      latest_version: a?.latest_version ?? null, latest: latest && { run_id: latest.run_id, count: latest.count, created_at: latest.created_at, flow_version: latest.flow_version, files_removed: Boolean(latest.files_removed) } };
  }
  // what the last scan of its data source found (columns, keys, database comments), when it found it
  const found = d.kind === 'asset' ? null : await foundOfDataset(d._id);
  res.json({ ...d, urn: d._id, uses, schema, due_at: dueAt(d), freshness_suggestion: await suggestHours(uses), exported, found,
    may_manage: await mayManageDataset(req.user, d, producer) });
});

/** A dataset's schema history: every distinct schema (newest first) and every change between them. */
r.get('/datasets/:urn/schemas', async (req, res) => {
  const [versions, changes] = await Promise.all([
    col('dataset_schemas').find({ urn: req.params.urn }).sort({ first_seen: -1 }).limit(100).toArray(),
    col('dataset_schema_changes').find({ urn: req.params.urn }).sort({ at: -1 }).limit(200).toArray(),
  ]);
  res.json({ versions, changes });
});

/** Add a dataset by hand: {kind: table|folder|files|asset, system (data source or storage backend), path, description}. */
r.post('/datasets', requireRole('engineer'), async (req, res) => {
  const urn = await addDataset(req.body || {}, req.user.email, req.user.role);
  await queueSearch('dataset', urn);
  await queueFoundTables(urn); // no longer "not registered yet"
  await audit(req.user.email, 'dataset.add', urn);
  res.status(201).json({ urn });
});

/** Change the description (any engineer), the owners and the tags (its owners or an admin; anyone while it has no owner). */
r.patch('/datasets/:urn', requireRole('engineer'), async (req, res) => {
  const b = req.body || {};
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  const set = { updated_at: new Date(), updated_by: req.user.email };
  if ('description' in b) set.description = String(b.description ?? '').slice(0, 5000);
  if ('owners' in b || 'tags' in b) await assertMayManageDataset(req.user, d);
  if ('owners' in b) {
    const list = [...new Set((Array.isArray(b.owners) ? b.owners : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean))].slice(0, 20);
    const known = new Set((await User.find({ email: { $in: list }, disabled: { $ne: true }, pending: { $ne: true } }, { email: 1 }).lean()).map((u) => u.email));
    const unknown = list.filter((x) => !known.has(x));
    if (unknown.length) throw new HttpError(400, `not active accounts: ${unknown.join(', ')}`);
    set.owners = list;
    set.owners_set = true; // chosen by a person: runs no longer fill it in
  }
  if ('tags' in b) set.tags = [...new Set((Array.isArray(b.tags) ? b.tags : []).map((x) => String(x).trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-').slice(0, 40)).filter(Boolean))].slice(0, 30);
  await col('datasets').updateOne({ _id: d._id }, { $set: set });
  await queueSearch('dataset', d._id);
  await audit(req.user.email, 'dataset.update', d._id, { fields: Object.keys(b) });
  res.json({ ok: true, owners: set.owners ?? d.owners, tags: set.tags ?? d.tags });
});

/**
 * A column's description and tags (Schema tab): {name, description, tags}. The description: any engineer (as the
 * dataset's); the tags: its owners or an admin (anyone while it has no owner). Empty both: the note goes. A scan
 * never changes these; until someone writes one, the database's comment on the column shows.
 */
r.put('/datasets/:urn/columns', requireRole('engineer'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  const b = req.body || {};
  const note = cleanColumnNote(b);
  const notes = [...(d.column_notes || [])];
  const i = notes.findIndex((c) => c.name === note.name);
  const before = i >= 0 ? notes[i] : { name: note.name, description: '', tags: [] };
  if ('tags' in b && JSON.stringify(note.tags) !== JSON.stringify(before.tags || [])) await assertMayManageDataset(req.user, d);
  const next = { name: note.name, description: 'description' in b ? note.description : before.description || '', tags: 'tags' in b ? note.tags : before.tags || [], by: req.user.email, at: new Date() };
  if (i >= 0) notes.splice(i, 1);
  if (next.description || next.tags.length) notes.push(next);
  if (notes.length > 2000) throw new HttpError(400, 'too many column notes (2000 at most)');
  await col('datasets').updateOne({ _id: d._id }, { $set: { column_notes: notes, updated_at: new Date(), updated_by: req.user.email } });
  await queueSearch('dataset', d._id);
  await audit(req.user.email, 'dataset.column', d._id, { column: note.name, fields: Object.keys(b).filter((k) => k !== 'name') });
  res.json({ ok: true, column: next });
});

/** Every tag in use, with how many datasets have it. */
r.get('/dataset-tags', async (req, res) => {
  res.json(await col('datasets').aggregate([{ $unwind: '$tags' }, { $group: { _id: '$tags', count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray());
});

/**
 * Remove a dataset from the catalog (not the data; admins). It comes back if a published run uses it again.
 * An exported dataset is deleted instead: hidden with its versions, refused while a flow publishes or reads it
 * (its owners, the producing flow's owner or co-editors, or an admin).
 */
r.delete('/datasets/:urn', requireRole('engineer'), async (req, res) => {
  if (req.params.urn.startsWith('asset:')) {
    await deleteExported(req.params.urn.slice(6), req.user);
    return res.json({ ok: true });
  }
  if (req.user.role !== 'admin') throw new HttpError(403, 'only an admin can remove a dataset from the catalog');
  const x = await col('datasets').deleteOne({ _id: req.params.urn });
  if (!x.deletedCount) throw new HttpError(404, 'dataset not found');
  await col('dataset_uses').deleteMany({ urn: req.params.urn });
  await col('dataset_schemas').deleteMany({ urn: req.params.urn });
  await col('dataset_schema_changes').deleteMany({ urn: req.params.urn });
  await col('dataset_checks').deleteMany({ urn: req.params.urn });
  await dropContent(req.params.urn, req.user.email); // its content search index goes too
  await queueSearch('dataset', req.params.urn);
  await queueFoundTables(req.params.urn); // a table still in its data source is a found table again
  await audit(req.user.email, 'dataset.delete', req.params.urn);
  res.json({ ok: true });
});

/**
 * A freshness rule to suggest: twice the interval of the most frequent schedule among the flows writing it
 * (one missed run is tolerated). Null when no writer runs on a schedule.
 */
async function suggestHours(uses) {
  const writers = [...new Set(uses.filter((u) => u.role === 'write' && u.current !== false).map((u) => u.flow_id))];
  let best = null;
  for (const f of await Flow.find({ _id: { $in: writers }, deleted: { $ne: true }, 'schedule.enabled': true }, { schedule: 1, name: 1 }).lean()) {
    const a = nextCron(f.schedule.cron);
    const b = a && nextCron(f.schedule.cron, new Date(a.getTime() + 1000));
    if (!a || !b) continue;
    const hours = Math.max(1, Math.ceil((2 * (b - a)) / 3_600_000));
    if (!best || hours < best.hours) best = { hours, flow: f.name, cron: f.schedule.cron };
  }
  return best;
}

/** Freshness rule: {hours} (0 or empty: none). Owners or admins (anyone while it has no owner). */
r.put('/datasets/:urn/freshness', requireRole('engineer'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  await assertMayManageDataset(req.user, d);
  const hours = Number(req.body?.hours || 0);
  if (!Number.isInteger(hours) || hours < 0 || hours > 24 * 366) throw new HttpError(400, 'hours must be a whole number from 1 to 8784 (0: no rule)');
  // a table only read (filled by another system) has no "last written": it would be late for ever
  if (hours && !(await col('dataset_uses').findOne({ urn: d._id, role: 'write', current: { $ne: false } }, { projection: { _id: 1 } }))) {
    throw new HttpError(400, `no flow writes ${d.name}: only data that flows write can have a freshness rule`);
  }
  if (hours) await col('datasets').updateOne({ _id: d._id }, { $set: { freshness: { hours, set_at: new Date(), set_by: req.user.email } }, $unset: { late_since: '' } });
  else await col('datasets').updateOne({ _id: d._id }, { $unset: { freshness: '', late_since: '' } });
  await queueSearch('dataset', d._id); // late or not
  await audit(req.user.email, 'dataset.freshness', d._id, { hours });
  res.json({ ok: true });
});

/** The quality checks run whenever a published run writes this dataset: [{check, args, severity}]. */
r.put('/datasets/:urn/checks', requireRole('engineer'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  await assertMayManageDataset(req.user, d);
  const checks = req.body?.checks || [];
  // judged on their own, against each other, and against the checks they run with (the writing steps')
  const others = await writerChecks(d._id);
  const problems = checkProblems(checks, others, await loadRules(checks, ...others.map((o) => o.checks)));
  const errors = problems.filter((p) => p.level === 'error').map((p) => p.message);
  if (errors.length) throw new HttpError(400, errors.join('; '));
  const clean = checks.map(cleanCheck);
  await col('datasets').updateOne({ _id: d._id }, { $set: { checks: clean, updated_at: new Date(), updated_by: req.user.email } });
  await queueSearch('dataset', d._id); // its quality state follows its checks
  await audit(req.user.email, 'dataset.checks', d._id, { checks: clean.length });
  const lang = langOf(req.get('accept-language'));
  res.json({ checks: clean, warnings: problems.map((p) => translate(p.message, lang)) });
});

/**
 * Check a list of quality checks before saving (the checks editor, as you type): {checks, urn} for a dataset's,
 * {checks, spec, step} for a flow step's. → {problems: [{index, level, message}]}, in the reader's language.
 */
r.post('/checks/validate', async (req, res) => {
  const b = req.body || {};
  let others = [];
  if (b.urn) others = await writerChecks(String(b.urn));
  else if (b.spec && typeof b.spec === 'object' && b.step) others = await datasetChecks(specStepWrites(normalize(b.spec), String(b.step)));
  const lang = langOf(req.get('accept-language'));
  const rules = await loadRules(Array.isArray(b.checks) ? b.checks : [], ...others.map((o) => o.checks));
  res.json({ problems: checkProblems(b.checks ?? [], others, rules).map((p) => ({ ...p, message: translate(p.message, lang) })) });
});

/** Quality check results on this dataset, newest first (published runs, Check now and schedules). */
r.get('/datasets/:urn/checks', async (req, res) => {
  res.json(await col('dataset_checks').find({ urn: req.params.urn }).sort({ at: -1 }).limit(500).toArray());
});

/** Who may run a dataset's checks now or set their schedule: its owners or an admin (any engineer while it has no
 *  owner), who may use its data source ("Who may use it in flows"). */
async function assertMayRunChecks(user, d) {
  await assertMayManageDataset(user, d);
  await assertMayCheck(d, user);
}

/** Check now: every check of the dataset over the whole dataset as it is now, in the background → 202 {job}. */
r.post('/datasets/:urn/check-now', requireRole('engineer'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  await assertMayRunChecks(req.user, d);
  const job = await startDatasetCheck(d._id, { trigger: 'manual', user: req.user.email });
  await audit(req.user.email, 'dataset.check_now', d._id, { job: job._id });
  res.status(202).json(job);
});

/** The dataset's latest Check now / scheduled check jobs, newest first: {_id, trigger, status, started_at, finished_at, passed, failed, not_checked}. */
r.get('/datasets/:urn/check-jobs', async (req, res) => {
  res.json(await col('dataset_check_jobs').find({ urn: req.params.urn }).sort({ started_at: -1 }).limit(20).toArray());
});

/** Scheduled checks: {enabled, cron} (5 fields, the schedules' time zone, like a flow's schedule). */
r.put('/datasets/:urn/check-schedule', requireRole('engineer'), async (req, res) => {
  const d = await col('datasets').findOne({ _id: req.params.urn });
  if (!d) throw new HttpError(404, 'dataset not found');
  await assertMayRunChecks(req.user, d);
  const cron = String(req.body?.cron ?? '').trim();
  const enabled = req.body?.enabled === true;
  const bad = cronProblem(cron);
  if (bad && (cron || enabled)) throw new HttpError(400, `schedule: ${bad}`);
  if (enabled && !d.checks?.length) throw new HttpError(400, `${d.name} has no checks to run`);
  const schedule = { enabled, cron, set_by: req.user.email, set_at: new Date(), last_at: null, next_at: enabled ? nextCheckAt(cron) : null };
  await col('datasets').updateOne({ _id: d._id }, { $set: { check_schedule: schedule } });
  await audit(req.user.email, 'dataset.check_schedule', d._id, { enabled, cron });
  res.json({ check_schedule: schedule });
});

/**
 * Data quality → Checks: every quality check in use with its latest result (dataset checks, step checks of the
 * flows' latest published versions, freshness rules). See services/qualityChecks.js.
 */
r.get('/checks', async (req, res) => res.json(await checksOverview(req.user)));

/** The lineage graph around a dataset (node=<urn>) or a flow (node=flow:<id or name>). */
r.get('/lineage', async (req, res) => {
  let node = String(req.query.node || '');
  if (!node) throw new HttpError(400, 'node is required (a dataset id, or flow:<flow>)');
  if (node.startsWith('flow:')) {
    const f = await Flow.findOne({ $or: [{ _id: node.slice(5) }, { name: node.slice(5) }], deleted: { $ne: true } }, { _id: 1 }).lean();
    if (!f) throw new HttpError(404, 'flow not found');
    node = `flow:${f._id}`;
  }
  const lim = (v) => Math.max(0, Math.min(Number(v ?? 2) || 0, 10));
  res.json(await lineage(node, { up: lim(req.query.up), down: lim(req.query.down), all: req.query.all === '1' }));
});

// ---------------------------------------------------------------- impact before changes (feature 6)

/**
 * What a change touches: the flows using an operator, data source, data asset, dataset or flow (published versions
 * or only working copies; flows pinned to another operator version are not affected), the datasets and flows
 * downstream of them (lineage), and everyone to tell (flow owners, co-editors, dataset owners).
 * q: {operator, version, datasource, asset, dataset, flow}
 */
export async function impactOf(q) {
  let flows = [];
  if (q.operator || q.datasource || q.asset) flows = await usageOf({ operator: q.operator, datasource: q.datasource, asset: q.asset });
  if (q.dataset) {
    const uses = await col('dataset_uses').find({ urn: q.dataset, current: { $ne: false } }).toArray();
    const byFlow = new Map();
    for (const u of uses) {
      if (!byFlow.has(u.flow_id)) byFlow.set(u.flow_id, { flow_id: u.flow_id, flow_name: u.flow_name, uses: [] });
      byFlow.get(u.flow_id).uses.push({ step: u.step_id, how: u.role === 'write' ? 'writes it' : 'reads it', in: [`v${u.flow_version}`] });
    }
    flows = [...byFlow.values()];
  }
  if (q.flow) {
    const f = await Flow.findOne({ $or: [{ _id: q.flow }, { name: q.flow }], deleted: { $ne: true } }).lean();
    if (!f) throw new HttpError(404, 'flow not found');
    flows = [{ flow_id: f._id, flow_name: f.name, uses: [{ step: '—', how: 'this flow', in: [`v${f.latest_version || 0}`] }] }];
  }
  const meta = new Map((await Flow.find({ _id: { $in: flows.map((f) => f.flow_id) }, deleted: { $ne: true } }, { owner: 1, editors: 1 }).lean()).map((f) => [f._id, f]));
  flows = flows.filter((f) => meta.has(f.flow_id));
  for (const f of flows) {
    f.owner = meta.get(f.flow_id)?.owner ?? f.owner ?? null;
    f.editors = meta.get(f.flow_id)?.editors || [];
    f.published = f.uses.some((u) => u.in.some((w) => w !== 'working copy'));
    // a new operator version does not reach steps pinned to another version (name@x.y.z)
    f.pinned = Boolean(q.operator) && f.uses.every((u) => String(u.how).includes('@') && (!q.version || !String(u.how).endsWith(`@${q.version}`)));
  }
  const affected = flows.filter((f) => !f.pinned);
  // downstream: what the affected flows (or the dataset itself) feed
  const datasets = new Map();
  const downFlows = new Map();
  // a dataset or data asset: what is downstream of it; an operator, data source or flow: of the flows using it
  const starts = q.dataset || q.asset ? [q.dataset || `asset:${q.asset}`] : affected.map((f) => `flow:${f.flow_id}`);
  for (const node of starts) {
    const g = await lineage(node, { up: 0, down: 3 });
    for (const n of g.nodes) {
      if (n.id === node || n.depth < 0) continue; // the start itself, and the inputs of a starting flow
      if (n.type === 'dataset') datasets.set(n.id, { urn: n.id, name: n.label, kind: n.kind });
      else if (!affected.some((f) => f.flow_id === n.flow_id)) downFlows.set(n.flow_id, { flow_id: n.flow_id, flow_name: n.label });
    }
  }
  const dsDocs = await col('datasets').find({ _id: { $in: [...datasets.keys()] } }, { projection: { owners: 1 } }).toArray();
  for (const d of dsDocs) datasets.get(d._id).owners = d.owners || [];
  const dfMeta = await Flow.find({ _id: { $in: [...downFlows.keys()] } }, { owner: 1, editors: 1 }).lean();
  for (const f of dfMeta) Object.assign(downFlows.get(f._id), { owner: f.owner, editors: f.editors || [] });
  const people = new Set();
  for (const f of [...affected, ...downFlows.values()]) [f.owner, ...(f.editors || [])].filter(Boolean).forEach((p) => people.add(p));
  for (const d of datasets.values()) (d.owners || []).forEach((p) => people.add(p));
  return { query: q, flows, datasets: [...datasets.values()], downstream_flows: [...downFlows.values()], people: [...people].sort() };
}

const impactQuery = (x) => Object.fromEntries(['operator', 'version', 'datasource', 'asset', 'dataset', 'flow'].filter((k) => x?.[k]).map((k) => [k, String(x[k])]));

r.get('/impact', async (req, res) => {
  const q = impactQuery(req.query);
  if (!Object.keys(q).length) throw new HttpError(400, 'give operator, datasource, asset, dataset or flow');
  res.json(await impactOf(q));
});

/** Tell everyone a change touches (in IDFP's notifications and the webhooks that want impact.notice). */
r.post('/impact/notify', requireRole('engineer'), async (req, res) => {
  const q = impactQuery(req.body);
  const message = String(req.body?.message || '').trim().slice(0, 2000);
  if (!Object.keys(q).length || !message) throw new HttpError(400, 'give what changes and a message');
  const im = await impactOf(q);
  const what = Object.entries(q).map(([k, v]) => `${k} ${v}`).join(', ');
  const users = im.people.filter((p) => p !== req.user.email);
  const who = (await User.findOne({ email: req.user.email }, { username: 1 }).lean())?.username || req.user.email;
  notify('impact.notice', `${who} about ${what}: ${message}`, { users, from: req.user.email, path: `/impact?${new URLSearchParams(q)}` });
  await audit(req.user.email, 'impact.notify', what, { people: users.length });
  res.json({ notified: users.length });
});

export default r;

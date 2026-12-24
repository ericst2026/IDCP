import { Router } from 'express';
import { col } from '../config/db.js';
import { assertCanEdit, requireRole } from '../middleware/auth.js';
import { Asset, audit, Flow, FlowVersion, Operator, OperatorVersion, Run, User } from '../models/index.js';
import { checkName, HttpError, newId } from '../utils/util.js';
import { launch } from '../services/launcher.js';
import { createRun, flowValidate, saveFlowVersion, setRunStatus } from '../services/runs.js';
import { cleanEditors } from '../services/editors.js';
import { assertMayManageDataset } from '../services/catalog.js';
import { canonicalExports, exportName, normalize, substitute } from '../services/spec.js';
import { langOf, translate } from '../utils/i18n.js';
import { cronProblem } from '../services/maintenance.js';
import { queueSearch } from '../services/searchOutbox.js';
import { dropContent } from '../services/contentIndex.js';
import { checkDocsLink } from '../services/docsLinks.js';

const r = Router();

async function flowOr404(id) {
  // by id, or by name (asset and lineage pages know only the flow's name)
  const f = await Flow.findOne({ $or: [{ _id: id }, { name: id }], deleted: { $ne: true } }).lean();
  if (!f) throw new HttpError(404, 'flow not found');
  return f;
}

/** A system flow (content search indexing) is run and kept up to date by the platform: it can be viewed, not changed. */
async function changeableFlow(id) {
  const f = await flowOr404(id);
  if (f.system) throw new HttpError(403, 'this is a system flow: the platform runs and updates it, so it cannot be changed, run or deleted here');
  return f;
}

// the platform's hidden system flows (content search indexing: system: true) are not listed
r.get('/flows', async (req, res) => res.json(await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }).sort({ name: 1 }).lean()));

r.post('/flows/validate', async (req, res) => {
  const v = await flowValidate(req.body?.spec || {});
  const lang = langOf(req.get('accept-language')); // the Problems panel in the reader's language
  const tr = (list) => list.map((p) => ({ ...p, message: translate(p.message, lang) }));
  res.json({ ...v, errors: tr(v.errors), warnings: tr(v.warnings) });
});

r.post('/flows', requireRole('engineer'), async (req, res) => {
  const name = checkName(req.body?.name, 'Flow name');
  if (await Flow.exists({ name })) throw new HttpError(409, `a flow named "${name}" already exists`);
  // a first version with errors: refused before the flow exists (else an empty flow would block the name)
  if (req.body?.spec) {
    const v = await flowValidate(normalize(req.body.spec));
    if (v.errors.length) throw new HttpError(422, 'the flow has errors', v);
  }
  const flow = {
    _id: newId('f-'), name, description: req.body?.description || '', docs_link: checkDocsLink(req.body?.docs_link), owner: req.user.email, latest_version: 0,
    schedule: { enabled: false, cron: '' }, sensor: { enabled: false, asset: '' }, watermarks: {}, created_at: new Date(), updated_at: new Date(),
  };
  await Flow.collection.insertOne(flow);
  // a first version refused here (e.g. its export is another flow's dataset) takes the new flow with it: no empty flow left
  if (req.body?.spec) {
    try {
      await saveFlowVersion(flow._id, req.body.spec, req.body.layout, 'initial version', req.user.email);
    } catch (e) {
      await Flow.collection.deleteOne({ _id: flow._id });
      throw e;
    }
  }
  await queueSearch('flow', flow._id);
  await audit(req.user.email, 'flow.create', name);
  res.json(await Flow.findById(flow._id).lean());
});

r.get('/flows/:id', async (req, res) => {
  const flow = await flowOr404(req.params.id);
  flow.versions = await FlowVersion.find({ flow_id: flow._id }).select('-spec -layout -yaml').sort({ version: -1 }).lean();
  flow.latest = await FlowVersion.findOne({ flow_id: flow._id }).sort({ version: -1 }).lean();
  res.json(flow);
});

r.put('/flows/:id', requireRole('engineer'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  assertCanEdit(req.user, f, `flow "${f.name}"`);
  const upd = { updated_at: new Date() };
  for (const k of ['description', 'schedule', 'sensor']) if (k in (req.body || {})) upd[k] = req.body[k];
  if ('description' in upd) upd.description = String(upd.description ?? '').slice(0, 5000);
  if ('docs_link' in (req.body || {})) upd.docs_link = checkDocsLink(req.body.docs_link);
  // a schedule that could never fire (or fire every second) is refused, not saved to be skipped without a word
  if ('schedule' in upd) {
    const sc = upd.schedule && typeof upd.schedule === 'object' ? upd.schedule : {};
    const cron = String(sc.cron ?? '').trim();
    const bad = cronProblem(cron);
    if (bad && (cron || sc.enabled === true)) throw new HttpError(400, `schedule: ${bad}`);
    if (sc.enabled === true && !f.latest_version) throw new HttpError(400, 'schedule: publish a version first (schedules run the latest published version)');
    upd.schedule = { ...sc, cron, enabled: sc.enabled === true };
  }
  // the sensor's last seen version belongs to its exported dataset (the server keeps it): another one arms anew on its
  // current latest version, like a new sensor, so it neither fires at once nor waits to pass the old number
  if ('sensor' in upd) {
    const sn = upd.sensor && typeof upd.sensor === 'object' ? upd.sensor : {};
    const asset = String(sn.asset ?? '').trim();
    if (sn.enabled === true && !asset) throw new HttpError(400, 'sensor: name the exported dataset to watch');
    const known = asset ? await Asset.findOne({ name: asset }, { latest_version: 1, deleted: 1 }).lean() : null;
    if (asset && (sn.enabled === true || asset !== String(f.sensor?.asset || ''))) {
      if (!known && !(await FlowVersion.exists({ 'spec.exports.asset': asset })) && !(await Flow.exists({ 'draft.spec.exports.asset': asset, deleted: { $ne: true } }))) {
        throw new HttpError(400, `sensor: no flow exports a dataset named "${asset}"`);
      }
      // a flow woken by its own export would start itself again after every run
      const own = await FlowVersion.findOne({ flow_id: f._id }, { 'spec.exports': 1 }).sort({ version: -1 }).lean();
      const exportsOf = [...(own?.spec?.exports || []), ...(f.draft?.spec?.exports || [])];
      if (exportsOf.some((e) => String(e?.asset || '').trim() === asset)) throw new HttpError(400, `sensor: this flow exports "${asset}" itself, so each run would start the next one`);
    }
    const seen = asset === String(f.sensor?.asset || '') ? f.sensor?.seen_version ?? null : known?.latest_version ?? null;
    upd.sensor = { ...sn, asset, enabled: sn.enabled === true, seen_version: seen };
  }
  // named sets of run parameters, picked in the run dialog (not part of the flow's versions)
  if ('param_presets' in (req.body || {})) {
    const list = req.body.param_presets;
    if (!Array.isArray(list) || list.length > 50 || list.some((p) => !p || !String(p.name || '').trim() || typeof p.params !== 'object' || Array.isArray(p.params))) {
      throw new HttpError(400, 'param_presets: a list of up to 50 {name, params}');
    }
    upd.param_presets = list.map((p) => ({ name: String(p.name).trim().slice(0, 80), params: p.params }));
  }
  // the working copy: saved freely (no version); Publish creates the next version from it
  if ('draft' in (req.body || {})) {
    await assertNotChangedByOthers(f, req.body, req.user.email);
    const d = req.body.draft;
    if (d !== null && (typeof d !== 'object' || typeof d.spec !== 'object' || !d.spec)) throw new HttpError(400, 'draft needs a spec');
    upd.draft = d && { spec: canonicalExports(d.spec), layout: d.layout || {}, yaml: d.yaml ?? null, saved_at: new Date(), saved_by: req.user.email };
  }
  if ('name' in (req.body || {})) {
    upd.name = checkName(req.body.name, 'Flow name');
    if (await Flow.exists({ name: upd.name, _id: { $ne: req.params.id } })) throw new HttpError(409, `a flow named "${upd.name}" already exists`);
  }
  await Flow.collection.updateOne({ _id: req.params.id }, { $set: upd });
  if (['name', 'description', 'draft'].some((k) => k in upd)) await queueSearch('flow', req.params.id);
  res.json(await Flow.findById(req.params.id).lean());
});

r.delete('/flows/:id', requireRole('engineer'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  assertCanEdit(req.user, f.owner, `flow "${f.name}"`, 'delete');
  await Flow.collection.updateOne({ _id: f._id }, { $set: { deleted: true, name: `${f.name}~deleted~${newId().slice(0, 4)}` } });
  const urns = await col('dataset_uses').distinct('urn', { flow_id: f._id });
  await col('dataset_uses').deleteMany({ flow_id: f._id }); // the data catalog forgets what it read and wrote
  await queueSearch('flow', f._id);
  await queueSearch('dataset', urns); // no longer their writer or reader
  await audit(req.user.email, 'flow.delete', f.name);
  res.json({ ok: true });
});

r.get('/flows/:id/versions/:version', async (req, res) => {
  const v = await FlowVersion.findOne({ flow_id: req.params.id, version: Number(req.params.version) }).lean();
  if (!v) throw new HttpError(404, 'version not found');
  res.json(v);
});

/**
 * Two people editing one flow: the editor sends the working-copy time it started from (base_saved_at). If someone else
 * saved the flow since, refuse with who and when (409, code flow.changed); the editor asks, then sends force: true.
 */
async function assertNotChangedByOthers(flow, body, me) {
  if (!body || body.force === true || !('base_saved_at' in body)) return;
  const d = flow.draft;
  if (!d?.saved_at || !d.saved_by || d.saved_by === me) return;
  const base = body.base_saved_at ? new Date(body.base_saved_at).getTime() : 0;
  if (new Date(d.saved_at).getTime() > base) {
    throw new HttpError(409, `${d.saved_by} saved this flow at ${new Date(d.saved_at).toISOString()}, after you opened it`,
      { code: 'flow.changed', saved_by: d.saved_by, saved_at: d.saved_at });
  }
}

r.post('/flows/:id/versions', requireRole('engineer'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  assertCanEdit(req.user, f, `flow "${f.name}"`);
  const b = req.body || {};
  await assertNotChangedByOthers(f, b, req.user.email);
  res.json(await saveFlowVersion(req.params.id, b.spec || {}, b.layout, b.message || '', req.user.email, b.yaml));
});

r.post('/flows/:id/runs', requireRole('engineer'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  assertCanEdit(req.user, f, `flow "${f.name}"`, 'run');
  const run = await createRun(f._id, req.user.email, req.body || {});
  try {
    await launch(run._id);
  } catch (e) {
    await setRunStatus(run._id, 'failed', `could not start the driver: ${e.message}`);
  }
  res.json(await Run.findById(run._id).select('-lock').lean());
});

/**
 * Which flows use an operator, a data source or an exported dataset (formerly data asset): their latest published version and their working
 * copy (and, for assets, the flows a new version starts). GET /usage?operator=x | ?datasource=x | ?asset=x
 */
r.get('/usage', async (req, res) => {
  const { operator, datasource, asset } = req.query;
  if (!operator && !datasource && !asset) throw new HttpError(400, 'give operator, datasource or asset');
  res.json(await usageOf({ operator, datasource, asset }));
});

export async function usageOf({ operator, datasource, asset }) {
  const out = [];
  for (const f of await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }).sort({ name: 1 }).lean()) {
    const latest = f.latest_version ? await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }).select('spec version').lean() : null;
    const copies = [...(latest ? [[`v${latest.version}`, latest.spec]] : []), ...(f.draft?.spec ? [['working copy', f.draft.spec]] : [])];
    const uses = new Map(); // "step|how" -> {step, how, in: [where]}
    const add = (step, how, where, extra = {}) => {
      const k = `${step}|${how}`;
      if (!uses.has(k)) uses.set(k, { step, how, in: [], ...extra });
      if (!uses.get(k).in.includes(where)) uses.get(k).in.push(where);
    };
    for (const [where, spec] of copies) {
      for (const [sid, raw] of Object.entries(spec?.steps || {})) {
        // a name given as ${params.x} counts with the parameter's default (what scheduled runs use)
        const s = { ...raw, datasource: substitute(raw.datasource, spec.params || {}), params: substitute(raw.params, spec.params || {}) };
        if (operator && String(s.operator || '').split('@')[0] === operator) add(sid, s.operator, where);
        if (datasource && [s.datasource, s.params?.datasource, ...(s.uses || [])].includes(datasource)) add(sid, s.operator || 'inline code', where);
        // which version it reads: 'latest' (the default) or a pinned number
        if (asset && s.params?.asset === asset) add(sid, 'reads it', where, { version: String(s.params?.version ?? 'latest') || 'latest' });
      }
      if (asset) for (const e of spec?.exports || []) if (exportName(e) === asset) add(e.step, 'publishes it', where);
    }
    if (asset && f.sensor?.asset === asset) add('—', f.sensor.enabled ? 'a new version starts this flow' : 'sensor (off)', 'flow settings');
    if (uses.size) out.push({ flow_id: f._id, flow_name: f.name, owner: f.owner, uses: [...uses.values()] });
  }
  return out;
}

/** Runs that used an operator (any version, or one): from each run's lock, newest first. GET /usage/runs?operator=x[&version=v] */
r.get('/usage/runs', async (req, res) => {
  const { operator, version } = req.query;
  if (!operator) throw new HttpError(400, 'give operator');
  const match = { 'step.v.operator.name': String(operator), ...(version ? { 'step.v.operator.version': String(version) } : {}) };
  const rows = await Run.collection.aggregate([
    { $sort: { created_at: -1 } },
    { $limit: 5000 }, // the latest runs
    { $project: { flow_id: 1, flow_name: 1, flow_version: 1, draft: 1, status: 1, created_at: 1, step: { $objectToArray: '$lock.steps' } } },
    { $unwind: '$step' },
    { $match: match },
    { $group: { _id: '$_id', flow_id: { $first: '$flow_id' }, flow_name: { $first: '$flow_name' }, flow_version: { $first: '$flow_version' },
      draft: { $first: '$draft' }, status: { $first: '$status' }, created_at: { $first: '$created_at' },
      steps: { $push: { step: '$step.k', version: '$step.v.operator.version' } } } },
    { $sort: { created_at: -1 } },
    { $limit: 500 },
  ]).toArray();
  // what those runs published (to re-check or recompute after a bad operator version)
  const pubs = await col('asset_versions').find({ run_id: { $in: rows.map((x) => x._id) } }, { projection: { asset: 1, version: 1, run_id: 1 } }).toArray();
  res.json(rows.map((x) => ({ ...x, published: pubs.filter((p) => p.run_id === x._id).map((p) => ({ asset: p.asset, version: p.version })) })));
});

/**
 * How a flow connects to other flows through exported datasets: "fed by" = flows publishing an asset this flow reads or
 * watches; "feeds" = flows reading or watching an asset this flow publishes. Latest published version + working copy.
 */
r.get('/flows/:id/relations', async (req, res) => {
  const f = await flowOr404(req.params.id);
  const latest = f.latest_version ? await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }).select('spec').lean() : null;
  const specs = [latest?.spec, f.draft?.spec].filter(Boolean);
  const reads = new Set([...specs.flatMap((sp) => Object.values(sp.steps || {}).map((s) => s.params?.asset).filter(Boolean)), ...(f.sensor?.asset ? [f.sensor.asset] : [])]);
  const writes = new Set(specs.flatMap((sp) => (sp.exports || []).map(exportName).filter(Boolean)));
  const fedBy = [];
  for (const asset of reads) {
    for (const u of await usageOf({ asset })) {
      if (u.flow_id !== f._id && u.uses.some((x) => x.how === 'publishes it')) fedBy.push({ asset, flow_id: u.flow_id, flow_name: u.flow_name, owner: u.owner });
    }
  }
  const feeds = [];
  for (const asset of writes) {
    for (const u of await usageOf({ asset })) {
      const how = u.uses.filter((x) => x.how !== 'publishes it').map((x) => x.how);
      if (u.flow_id !== f._id && how.length) feeds.push({ asset, flow_id: u.flow_id, flow_name: u.flow_name, owner: u.owner, how: [...new Set(how)] });
    }
  }
  res.json({ reads: [...reads], publishes: [...writes], fed_by: fedBy, feeds });
});

/** Runs that read one version of an exported dataset (recorded when they fetched its items). */
r.get('/assets/:name/versions/:version/readers', async (req, res) => {
  const reads = await col('asset_reads').find({ asset: req.params.name, version: Number(req.params.version) }).sort({ at: -1 }).limit(500).toArray();
  const runs = await Run.find({ _id: { $in: reads.map((x) => x.run_id) } }).select('flow_id flow_name flow_version draft status created_at').lean();
  const byId = Object.fromEntries(runs.map((x) => [x._id, x]));
  res.json(reads.map((x) => ({ run_id: x.run_id, step: x.step_id, at: x.at, ...(byId[x.run_id] || {}) })));
});

/** Names of things deleted: hidden, their name free again; history keeps the old name with this suffix. */
const goneName = (name) => `${name}~deleted~${newId().slice(0, 4)}`;
export const inUse = (what, users) => new HttpError(409,
  `${what} is still used by flow(s) ${users.map((u) => `"${u.flow_name}"`).join(', ')} (published version or working copy): change them first`, { flows: users });

/** Delete an operator: hidden from the palette, its name free again. Refused while a flow uses it. Past runs keep
 *  working (their packages stay). Official ones: admins; custom ones: their owner or an admin. */
r.delete('/operators/:name', requireRole('engineer'), async (req, res) => {
  const { name } = req.params;
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op) throw new HttpError(404, `operator "${name}" not found`);
  if (op.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin can delete an official operator');
  assertCanEdit(req.user, op.owner, `operator "${name}"`, 'delete');
  const users = await usageOf({ operator: name });
  if (users.length) throw inUse(`operator "${name}"`, users);
  const gone = goneName(name);
  // original_name: a deleted seed operator is not installed again at the next start
  await Operator.collection.updateOne({ _id: op._id }, { $set: { name: gone, original_name: name, deleted: true, deleted_at: new Date(), deleted_by: req.user.email } });
  await OperatorVersion.collection.updateMany({ name }, { $set: { name: gone } });
  await queueSearch('operator', name);
  await audit(req.user.email, 'operator.delete', name);
  res.json({ ok: true });
});

/**
 * Delete an exported dataset (formerly "data asset"): hidden with its versions (the files stay in the runs that made
 * them), and out of the data catalog. Refused while a flow publishes or reads it. Who: see mayManageDataset (its
 * owners, the producing flow's owner or co-editors, an admin). The dataset page calls DELETE /datasets/asset:<name>;
 * DELETE /assets/<name> stays for older clients.
 */
export async function deleteExported(name, user) {
  const a = await col('assets').findOne({ name, deleted: { $ne: true } });
  if (!a) throw new HttpError(404, `dataset "${name}" not found`);
  const d = await col('datasets').findOne({ _id: `asset:${name}` });
  await assertMayManageDataset(user, d || { _id: `asset:${name}`, kind: 'asset', path: name, name, owners: [] });
  const users = await usageOf({ asset: name });
  if (users.length) throw inUse(`dataset "${name}"`, users);
  const gone = goneName(name);
  await col('assets').updateOne({ _id: a._id }, { $set: { name: gone, original_name: name, deleted: true, deleted_at: new Date(), deleted_by: user.email } });
  await col('asset_versions').updateMany({ asset: name }, { $set: { asset: gone } });
  const urn = `asset:${name}`;
  await col('datasets').deleteOne({ _id: urn });
  for (const c of ['dataset_uses', 'dataset_schemas', 'dataset_schema_changes', 'dataset_checks', 'dataset_check_jobs']) await col(c).deleteMany({ urn });
  await dropContent(urn, user.email); // its content search index goes too
  await queueSearch('dataset', urn);
  await audit(user.email, 'asset.delete', name);
}

r.delete('/assets/:name', requireRole('engineer'), async (req, res) => {
  await deleteExported(req.params.name, req.user);
  res.json({ ok: true });
});

/** Hand a flow to another engineer or admin (admins only). */
r.post('/flows/:id/owner', requireRole('admin'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  const owner = String(req.body?.owner || '').toLowerCase();
  const u = await User.findOne({ email: owner }).lean();
  if (!u || u.disabled || u.role === 'viewer') throw new HttpError(400, 'the new owner must be an active engineer or admin');
  // the new owner is no longer a co-editor; the previous owner becomes one (they keep editing until removed)
  const editors = [...new Set([...(f.editors || []).filter((e) => e !== owner), ...(f.owner && f.owner !== owner ? [f.owner] : [])])];
  await Flow.collection.updateOne({ _id: f._id }, { $set: { owner, editors, updated_at: new Date() } });
  await queueSearch('flow', f._id);
  await audit(req.user.email, 'flow.owner', f.name, { from: f.owner, to: owner });
  res.json(await Flow.findById(f._id).lean());
});

/** Co-editors: people who may edit, publish and run the flow besides its owner. Set by the owner or an admin. */
r.put('/flows/:id/editors', requireRole('engineer'), async (req, res) => {
  const f = await changeableFlow(req.params.id);
  assertCanEdit(req.user, f.owner, `flow "${f.name}"`, 'choose the co-editors of');
  const editors = await cleanEditors(req.body?.editors, f.owner);
  await Flow.collection.updateOne({ _id: f._id }, { $set: { editors, updated_at: new Date() } });
  await audit(req.user.email, 'flow.editors', f.name, { from: f.editors || [], to: editors });
  res.json({ editors });
});

export default r;

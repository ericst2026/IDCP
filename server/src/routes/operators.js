import { Router } from 'express';
import multer from 'multer';
import { config } from '../config/env.js';
import { assertCanEdit, requireRole } from '../middleware/auth.js';
import { cleanEditors } from '../services/editors.js';
import { audit, Operator, OperatorVersion, User } from '../models/index.js';
import { escapeRegex, HttpError } from '../utils/util.js';
import { importCurator } from '../services/curatorImport.js';
import { createFromSource, inspectCode, installSeedVersion, nextVersion, operatorSource, replaceLatestVersion, setOfficial, setYanked, uploadPackage, versionInUse } from '../services/registry.js';
import { checkRequirements } from '../services/requirements.js';
import { checkDocsLink } from '../services/docsLinks.js';
import { queueSearch } from '../services/searchOutbox.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxPackageMb * 1024 * 1024 } });
const LATEST = ['version', 'shape', 'input_kind', 'output_ext', 'params', 'resources', 'deterministic', 'level', 'description'];

/** The latest version's declarations of each operator (params, shape, ...), for the editor. */
async function withLatest(ops) {
  for (const o of ops) {
    const v = (await OperatorVersion.findOne({ name: o.name, version: o.latest_version }).select('-source_text').lean()) || {};
    o.latest = Object.fromEntries(LATEST.map((k) => [k, v[k] ?? null]));
    if (o.draft) o.draft = { saved_at: o.draft.saved_at, saved_by: o.draft.saved_by, error: o.draft.error }; // lists never carry the code
  }
  return ops;
}

/** All operators, or only some: ?names=a,b (what one flow uses: the editor never loads the whole registry). */
r.get('/operators', async (req, res) => {
  const q = { deleted: { $ne: true } };
  if (req.query.names !== undefined) q.name = { $in: String(req.query.names).split(',').map((x) => x.trim()).filter(Boolean) };
  res.json(await withLatest(await Operator.find(q).sort({ official: -1, name: 1 }).lean()));
});

/**
 * Search for the editor's palette: ?q=text (name, description, shape; every word must appear) &shape= &kind=official|custom|mine
 * &skip= &limit= (max 100). Ranked: exact name, name starts with, name contains, then the rest; official first.
 */
r.get('/operators/search', async (req, res) => {
  const { q = '', shape, kind } = req.query;
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const skip = Math.max(Number(req.query.skip) || 0, 0);
  const filter = { deleted: { $ne: true } };
  if (shape) filter.shape = String(shape);
  if (kind === 'official') filter.official = true;
  else if (kind === 'custom') filter.official = { $ne: true };
  else if (kind === 'mine') filter.$or = [{ owner: req.user.email }, { editors: req.user.email }]; // owned or co-edited
  // like the data tables: every word must appear somewhere (name, description, shape), in any order
  const text = String(q).trim();
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    filter.$and = words.map((w) => {
      const rx = { $regex: escapeRegex(w), $options: 'i' };
      return { $or: [{ name: rx }, { description: rx }, { shape: rx }] };
    });
  }
  const found = await Operator.find(filter).select('name description shape official owner editors latest_version draft').lean();
  const t = text.toLowerCase();
  const rank = (o) => {
    const n = o.name.toLowerCase();
    if (!t) return 0;
    if (n === t) return -100;
    if (n.startsWith(t)) return -50;
    return -words.filter((w) => n.includes(w)).length; // more words in the name first
  };
  found.sort((x, y) => rank(x) - rank(y) || Number(Boolean(y.official)) - Number(Boolean(x.official)) || x.name.localeCompare(y.name));
  res.json({ total: found.length, rows: await withLatest(found.slice(skip, skip + limit)) });
});

/** Read a class's declarations without running it (editor "Check"). */
r.post('/operators/inspect', async (req, res) => {
  res.json(await inspectCode(String(req.body?.code || ''), req.body?.class));
});

/** Check Python requirements without publishing (editor "Check"): in the worker image, to install, or refused. */
r.post('/operators/check-requirements', requireRole('engineer'), async (req, res) => {
  res.json(await checkRequirements(req.body?.requirements || []));
});

/** Create an operator version from source code — no zip (browser editor, "promote inline step"). */
/** Update the latest version in place (same number) while no run has used it; body like /operators/create. */
r.post('/operators/:name/update-latest', requireRole('engineer'), async (req, res) => {
  const updated = await replaceLatestVersion({ ...(req.body || {}), name: req.params.name }, req.user);
  if (req.body?.from_draft) await Operator.collection.updateOne({ name: req.params.name, deleted: { $ne: true } }, { $unset: { draft: '' } });
  res.json({ updated });
});

r.post('/operators/create', requireRole('engineer'), async (req, res) => {
  const link = req.body?.docs_link !== undefined ? checkDocsLink(req.body.docs_link) : undefined;
  const created = await createFromSource(req.body || {}, req.user);
  if (link !== undefined) await Operator.collection.updateOne({ name: req.body.name, deleted: { $ne: true } }, { $set: { docs_link: link } });
  // a published version replaces the working copy it came from
  if (req.body?.from_draft) await Operator.collection.updateOne({ name: req.body.name, deleted: { $ne: true } }, { $unset: { draft: '' } });
  res.json({ created });
});

/**
 * The working copy of an operator: saved any time, no version (like a flow's). Publishing (POST /operators/create
 * with from_draft) turns it into the next version. Steps can test it with `operator: name@draft` in working-copy runs.
 * Body {code, class, description, requirements, changelog}, or {draft: null} to discard it.
 */
/** Edit an operator's description in place (no new version: it is information, not behaviour); search uses it. */
r.patch('/operators/:name/description', requireRole('engineer'), async (req, res) => {
  const { name } = req.params;
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op) throw new HttpError(404, `operator "${name}" not found`);
  if (op.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin edits an official operator');
  assertCanEdit(req.user, op, `operator "${name}"`);
  const description = String(req.body?.description ?? '').trim().slice(0, 2000);
  await Operator.collection.updateOne({ _id: op._id }, { $set: { description, updated_at: new Date() } });
  await queueSearch('operator', name);
  await audit(req.user.email, 'operator.description', name);
  res.json({ description });
});

/** Edit an operator's docs link in place (like its description: information, not behaviour; no new version). */
r.patch('/operators/:name/docs-link', requireRole('engineer'), async (req, res) => {
  const { name } = req.params;
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op) throw new HttpError(404, `operator "${name}" not found`);
  if (op.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin edits an official operator');
  assertCanEdit(req.user, op, `operator "${name}"`);
  const docs_link = checkDocsLink(req.body?.docs_link);
  await Operator.collection.updateOne({ _id: op._id }, { $set: { docs_link, updated_at: new Date() } });
  await audit(req.user.email, 'operator.docs_link', name);
  res.json({ docs_link });
});

r.put('/operators/:name/draft', requireRole('engineer'), async (req, res) => {
  const { name } = req.params;
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op) throw new HttpError(404, `operator "${name}" not found`);
  if (op.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin edits an official operator');
  assertCanEdit(req.user, op, `operator "${name}"`);
  const b = req.body || {};
  if (b.draft === null) {
    await Operator.collection.updateOne({ _id: op._id }, { $unset: { draft: '' } });
    return res.json({ draft: null });
  }
  if (!String(b.code || '').trim()) throw new HttpError(400, 'code is empty');
  const check = await inspectCode(b.code, b.class || undefined).catch((e) => ({ error: e.message }));
  const draft = { code: String(b.code), class: b.class || check.class || null, description: b.description ?? '', changelog: b.changelog ?? '',
    requirements: (Array.isArray(b.requirements) ? b.requirements : String(b.requirements || '').split('\n')).map((x) => String(x).trim()).filter(Boolean),
    error: check.error || null, saved_at: new Date(), saved_by: req.user.email };
  // the description is information, not behaviour: it applies right away (search, the operator page), no version needed
  const desc = b.description !== undefined ? { description: String(b.description).trim().slice(0, 2000) } : {};
  await Operator.collection.updateOne({ _id: op._id }, { $set: { draft, ...desc } });
  if (desc.description !== undefined) await queueSearch('operator', name);
  res.json({ draft });
});

r.get('/operators/:name/next-version', async (req, res) => res.json({ version: await nextVersion(req.params.name) }));

r.get('/operators/:name', async (req, res) => {
  const op = await Operator.findOne({ name: req.params.name }).lean();
  if (!op) throw new HttpError(404, 'not found');
  op.versions = await OperatorVersion.find({ name: req.params.name }).select('-source_text').sort({ created_at: -1 }).lean();
  op.next_version = await nextVersion(req.params.name);
  // the latest version can still be updated in place while no run has used it (and it is not yanked: Save then keeps a working copy)
  const latestYanked = op.versions.some((v) => v.version === op.latest_version && v.status === 'yanked');
  op.latest_in_use = op.latest_version ? latestYanked || await versionInUse(op.name, op.latest_version) : false;
  res.json(op);
});

r.get('/operators/:name/versions/:version/source', async (req, res) => {
  res.json(await operatorSource(req.params.name, req.params.version, req.query.path));
});

r.post('/operators/upload', requireRole('engineer'), upload.single('file'), async (req, res) => {
  if (!req.file) throw new HttpError(400, 'attach a .zip as "file"');
  res.json({ created: await uploadPackage(req.file.buffer, req.user) }); // new operators are custom; admins mark them official
});

/** NeMo Curator import (admins): a Curator source zip -> the next version of curator_text. dry_run=1: only the report. */
const curatorUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });
r.post('/operators/import-curator', requireRole('admin'), curatorUpload.single('file'), async (req, res) => {
  const flag = (v) => v === true || v === 'true' || v === '1';
  res.json(await importCurator(req.file?.buffer, req.user, { dryRun: flag(req.body?.dry_run ?? req.query.dry_run), allowOlder: flag(req.body?.allow_older) }));
});

/** Yank a version (new runs refuse it, so its cached results are never hit again) or un-yank one yanked by mistake. */
for (const action of ['yank', 'unyank']) {
  r.post(`/operators/:name/versions/:version/${action}`, requireRole('engineer'), async (req, res) => {
    const op = await Operator.findOne({ name: req.params.name }).lean();
    if (op?.official && req.user.role !== 'admin') {
      if (action === 'yank') throw new HttpError(403, 'only an admin can yank a version of an official operator');
      throw new HttpError(403, 'only an admin can un-yank a version of an official operator');
    }
    assertCanEdit(req.user, op || {}, `operator "${req.params.name}"`);
    res.json(await setYanked(req.params.name, req.params.version, action === 'yank', req.body?.reason, req.user));
  });
}

/** Official = published or approved by an admin. Admins mark any operator official, or take the mark away. */
r.post('/operators/:name/official', requireRole('admin'), async (req, res) => {
  res.json(await setOfficial(req.params.name, req.body?.official !== false, req.user));
});

/** Install the newer seed version a platform upgrade brought (admins). */
r.post('/operators/:name/install-seed', requireRole('admin'), async (req, res) => {
  res.json({ created: await installSeedVersion(req.params.name, req.user) });
});

/** Hand an operator to another engineer or admin (admins only). */
r.post('/operators/:name/owner', requireRole('admin'), async (req, res) => {
  const op = await Operator.findOne({ name: req.params.name }).lean();
  if (!op) throw new HttpError(404, 'operator not found');
  const owner = String(req.body?.owner || '').toLowerCase();
  const u = await User.findOne({ email: owner }).lean();
  if (!u || u.disabled || u.role === 'viewer') throw new HttpError(400, 'the new owner must be an active engineer or admin');
  const editors = [...new Set([...(op.editors || []).filter((e) => e !== owner), ...(op.owner && op.owner !== owner ? [op.owner] : [])])];
  await Operator.collection.updateOne({ name: op.name }, { $set: { owner, editors } });
  await queueSearch('operator', op.name);
  await audit(req.user.email, 'operator.owner', op.name, { from: op.owner, to: owner });
  res.json({ name: op.name, owner });
});

/** Co-editors of an operator: they may change its working copy and publish versions, like the owner (not delete it). */
r.put('/operators/:name/editors', requireRole('engineer'), async (req, res) => {
  const op = await Operator.findOne({ name: req.params.name, deleted: { $ne: true } }).lean();
  if (!op) throw new HttpError(404, `operator "${req.params.name}" not found`);
  if (op.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin changes an official operator');
  assertCanEdit(req.user, op.owner, `operator "${op.name}"`, 'choose the co-editors of');
  const editors = await cleanEditors(req.body?.editors, op.owner);
  await Operator.collection.updateOne({ _id: op._id }, { $set: { editors, updated_at: new Date() } });
  await audit(req.user.email, 'operator.editors', op.name, { from: op.editors || [], to: editors });
  res.json({ editors });
});

export default r;

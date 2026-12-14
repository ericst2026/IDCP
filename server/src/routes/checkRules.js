// Check rules (Data catalog → Check rules): presets and expression rules that quality checks name. Like operators:
// engineers make custom rules (owner and co-editors change them), admins mark rules official; everyone may use them.
import { Router } from 'express';
import { assertCanEdit, requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { cleanEditors } from '../services/editors.js';
import { assertExpression, createRule, deleteRule, getRule, KINDS, listRules, ruleUsage, ruleVersions, updateRule } from '../services/checkRules.js';
import { HttpError } from '../utils/util.js';
import { col } from '../config/db.js';
import { queueSearch } from '../services/searchOutbox.js';

const r = Router();

async function found(name) {
  const rule = await getRule(name);
  if (!rule) throw new HttpError(404, `check rule "${name}" not found`);
  return rule;
}

/** Official rules: only admins change them; custom ones: their owner, a co-editor or an admin. */
function assertRuleEditor(user, rule) {
  if (rule.official && user.role !== 'admin') throw new HttpError(403, 'only an admin changes an official check rule');
  assertCanEdit(user, rule, `check rule "${rule.name}"`);
}

r.get('/check-rules', async (req, res) => {
  res.json(await listRules());
});

/** Parse an expression as you type (the rule editor): {kind: row|dataset, expression} → {ok} | {error, pos}. */
r.post('/check-rules/validate', async (req, res) => {
  const kind = String(req.body?.kind || '');
  if (!KINDS.includes(kind) || kind === 'preset') throw new HttpError(400, 'kind must be row or dataset');
  try {
    await assertExpression(kind, req.body?.expression);
    res.json({ ok: true });
  } catch (e) {
    if (e.status !== 400) throw e;
    res.json({ error: e.message, pos: e.details?.pos ?? null });
  }
});

r.get('/check-rules/:name', async (req, res) => {
  const rule = await found(req.params.name);
  res.json({ ...rule, versions: await ruleVersions(rule.name), used_by: await ruleUsage(rule.name) });
});

/** A new rule: {name, kind: preset|row|dataset, description, base: {check, args, warn, scope} | expression}. */
r.post('/check-rules', requireRole('engineer'), async (req, res) => {
  const rule = await createRule(req.body || {}, req.user.email);
  await audit(req.user.email, 'check_rule.create', rule.name, { kind: rule.kind });
  res.status(201).json(rule);
});

/** Change the description (in place) and the definition (a new version when it differs). */
r.put('/check-rules/:name', requireRole('engineer'), async (req, res) => {
  const rule = await found(req.params.name);
  assertRuleEditor(req.user, rule);
  const out = await updateRule(rule, req.body || {}, req.user.email);
  await audit(req.user.email, 'check_rule.update', rule.name, { version: out.rule.latest_version, new_version: Boolean(out.new_version) });
  res.json(out);
});

/** Delete a rule nobody uses (its owner or an admin; an official rule: an admin). */
r.delete('/check-rules/:name', requireRole('engineer'), async (req, res) => {
  const rule = await found(req.params.name);
  if (rule.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin deletes an official check rule');
  assertCanEdit(req.user, rule.owner, `check rule "${rule.name}"`, 'delete');
  const used = await ruleUsage(rule.name);
  if (used.length) {
    const where = used.slice(0, 5).map((u) => (u.type === 'dataset' ? `dataset ${u.name}` : `flow ${u.flow_name}`)).join(', ');
    throw new HttpError(409, `check rule "${rule.name}" is used by ${where}: remove those checks first`, { used_by: used });
  }
  await deleteRule(rule.name);
  await audit(req.user.email, 'check_rule.delete', rule.name);
  res.json({ ok: true });
});

/** Admins mark a rule official (reviewed, recommended), or take the mark away. */
r.post('/check-rules/:name/official', requireRole('admin'), async (req, res) => {
  const rule = await found(req.params.name);
  const official = req.body?.official !== false;
  await col('check_rules').updateOne({ _id: rule.name }, official
    ? { $set: { official: true, official_by: req.user.email, official_at: new Date() } }
    : { $set: { official: false }, $unset: { official_by: '', official_at: '' } });
  await queueSearch('check_rule', rule.name);
  await audit(req.user.email, 'check_rule.official', rule.name, { official });
  res.json({ official });
});

/** Co-editors: they change the rule like its owner (not delete it). */
r.put('/check-rules/:name/editors', requireRole('engineer'), async (req, res) => {
  const rule = await found(req.params.name);
  if (rule.official && req.user.role !== 'admin') throw new HttpError(403, 'only an admin changes an official check rule');
  assertCanEdit(req.user, rule.owner, `check rule "${rule.name}"`, 'choose the co-editors of');
  const editors = await cleanEditors(req.body?.editors, rule.owner);
  await col('check_rules').updateOne({ _id: rule.name }, { $set: { editors, updated_at: new Date() } });
  await audit(req.user.email, 'check_rule.update', rule.name, { editors });
  res.json({ editors });
});

export default r;

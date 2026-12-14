/**
 * Check rules (Data catalog → Check rules): reusable quality-check rules that checks name as {rule, version}.
 *
 *   preset   a built-in rule with saved args (and optionally a warning limit and a scope): {base: {check, args, warn, scope}}
 *   row      an expression every row must meet (the records condition language): {expression}
 *   dataset  an expression over aggregates of the whole data: {expression}
 *
 * Every change of the definition is a new version (check_rule_versions, never changed): a check keeps the version it
 * was saved with, so a rule changed later does not silently change checks that use it ("update to latest" in the
 * editor). Expressions are parsed by the Python helper (idfp/checkexpr.py) when saved and when run, never executed.
 */
import { col } from '../config/db.js';
import { Flow, FlowVersion } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { datasourceAction } from './python.js';
import { CHECKS, checkErrors, RULE_NAME, ruleRefs } from './spec.js';
import { queueSearch } from './searchOutbox.js';

export const KINDS = ['preset', 'row', 'dataset'];
const rulesCol = () => col('check_rules');
const versionsCol = () => col('check_rule_versions');

/** The definitions the checks of these lists name: Map "name@version" → definition; `.known`: the rule names that exist. */
export async function loadRules(...lists) {
  const refs = ruleRefs(...lists);
  const map = new Map();
  map.known = new Set();
  if (!refs.length) return map;
  const names = [...new Set(refs.map((r) => r.rule))];
  for (const v of await versionsCol().find({ name: { $in: names } }).toArray()) map.set(`${v.name}@${v.version}`, v);
  for (const r of await rulesCol().find({ _id: { $in: names } }, { projection: { _id: 1 } }).toArray()) map.known.add(r._id);
  return map;
}

/** A rule's name: refused when it is not a name, or one of the built-in rules. */
export function ruleName(raw) {
  const name = String(raw ?? '').trim();
  if (!RULE_NAME.test(name)) throw new HttpError(400, 'a check rule name has 2 to 64 letters, digits, _ or -, and starts with a letter');
  if (CHECKS[name] || ['rule', 'expr_row', 'expr_agg'].includes(name)) throw new HttpError(400, `"${name}" is a built-in rule: choose another name`);
  return name;
}

/** Parse an expression with the helper (the same parser the checks run with). Throws 400 with the position. */
export async function assertExpression(kind, expression) {
  const text = String(expression ?? '');
  if (!text.trim()) throw new HttpError(400, 'the expression is empty');
  let r;
  try {
    r = await datasourceAction({ action: 'check-expr', kind, expression: text }, 30_000);
  } catch (e) {
    throw new HttpError(503, `the expression could not be checked: ${e.message}`);
  }
  if (r?.error) throw new HttpError(400, `expression: ${r.error}`, { pos: r.pos });
  return text;
}

/** The definition of a rule from a request: {kind, base} for a preset, {kind, expression} for an expression rule. */
export async function definitionOf(b, kind) {
  if (!KINDS.includes(kind)) throw new HttpError(400, 'kind must be preset, row or dataset');
  if (kind !== 'preset') return { kind, expression: await assertExpression(kind, b.expression) };
  const base = b.base && typeof b.base === 'object' && !Array.isArray(b.base) ? b.base : {};
  if (!CHECKS[base.check]) throw new HttpError(400, `a preset is based on a built-in rule (one of ${Object.keys(CHECKS).join(', ')})`);
  const clean = { check: base.check, args: base.args && typeof base.args === 'object' ? base.args : {} };
  if (base.warn && typeof base.warn === 'object' && Object.keys(base.warn).length) clean.warn = base.warn;
  if (base.scope === 'dataset') clean.scope = 'dataset';
  const bad = checkErrors([{ ...clean, severity: 'error' }]).map((m) => m.replace(/^check 1/, 'preset'));
  if (bad.length) throw new HttpError(400, bad.join('; '));
  return { kind, base: clean };
}

const sameDefinition = (a, b) => JSON.stringify([a.kind, a.base ?? null, a.expression ?? null]) === JSON.stringify([b.kind, b.base ?? null, b.expression ?? null]);

/** Create a rule and its version 1. */
export async function createRule(b, user) {
  const name = ruleName(b.name);
  if (await rulesCol().findOne({ _id: name }, { projection: { _id: 1 } })) throw new HttpError(409, `check rule "${name}" already exists`);
  const def = await definitionOf(b, String(b.kind || ''));
  const t = new Date();
  const description = String(b.description ?? '').trim().slice(0, 2000);
  await versionsCol().insertOne({ _id: `${name}@1`, name, version: 1, ...def, description, created_at: t, created_by: user });
  await rulesCol().insertOne({ _id: name, name, ...def, description, latest_version: 1, owner: user, editors: [], official: false, created_at: t, created_by: user, updated_at: t, updated_by: user });
  await queueSearch('check_rule', name);
  return getRule(name);
}

/** Change a rule: the description in place; a changed definition becomes the next version. */
export async function updateRule(rule, b, user) {
  const t = new Date();
  const set = { updated_at: t, updated_by: user };
  if ('description' in b) set.description = String(b.description ?? '').trim().slice(0, 2000);
  let version = rule.latest_version;
  if ('base' in b || 'expression' in b) {
    const def = await definitionOf(b, rule.kind); // the kind stays: a check saved with it means the same kind of thing
    if (!sameDefinition(def, rule)) {
      version = rule.latest_version + 1;
      await versionsCol().insertOne({ _id: `${rule.name}@${version}`, name: rule.name, version, ...def, description: set.description ?? rule.description, created_at: t, created_by: user });
      Object.assign(set, def, { latest_version: version });
    }
  }
  await rulesCol().updateOne({ _id: rule.name }, { $set: set });
  await queueSearch('check_rule', rule.name);
  return { rule: await getRule(rule.name), new_version: version !== rule.latest_version ? version : null };
}

export async function getRule(name) {
  return rulesCol().findOne({ _id: String(name) });
}

/** Every rule, newest change first is the UI's choice; here by name. */
export async function listRules() {
  return rulesCol().find({}).sort({ official: -1, name: 1 }).toArray();
}

export async function ruleVersions(name) {
  return versionsCol().find({ name }).sort({ version: -1 }).toArray();
}

export async function deleteRule(name) {
  await versionsCol().deleteMany({ name });
  await rulesCol().deleteOne({ _id: name });
  await queueSearch('check_rule', name);
}

const usesRule = (checks, name) => (Array.isArray(checks) ? checks : []).filter((c) => c && c.rule === name);

/**
 * Where a rule is used: datasets' checks, and the steps of flows (latest published version and working copy, like
 * an operator's "Used by"). [{type: dataset, urn, name, versions}] and [{type: flow, flow_id, flow_name, owner, uses}].
 */
export async function ruleUsage(name) {
  const out = [];
  for (const d of await col('datasets').find({ 'checks.rule': name }, { projection: { name: 1, checks: 1, owners: 1 } }).toArray()) {
    out.push({ type: 'dataset', urn: d._id, name: d.name, owners: d.owners || [], versions: [...new Set(usesRule(d.checks, name).map((c) => c.version))] });
  }
  for (const f of await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }, { name: 1, owner: 1, latest_version: 1, draft: 1 }).sort({ name: 1 }).lean()) {
    const latest = f.latest_version ? await FlowVersion.findOne({ flow_id: f._id, version: f.latest_version }, { spec: 1, version: 1 }).lean() : null;
    const uses = [];
    for (const [where, spec] of [...(latest ? [[`v${latest.version}`, latest.spec]] : []), ...(f.draft?.spec ? [['working copy', f.draft.spec]] : [])]) {
      for (const [sid, s] of Object.entries(spec?.steps || {})) {
        for (const c of usesRule(s?.checks, name)) uses.push({ step: sid, in: where, version: c.version });
      }
    }
    if (uses.length) out.push({ type: 'flow', flow_id: f._id, flow_name: f.name, owner: f.owner, uses });
  }
  return out;
}

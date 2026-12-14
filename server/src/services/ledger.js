/**
 * The ledger: per-item progress of every run, and everything that follows from it.
 *
 * One document per (run, step, key) in `work_items`. Drivers claim `pending` items in batches, workers do
 * the work, drivers report results, and every report immediately creates the downstream items (streaming
 * between steps). The same table gives pause/resume, retries, re-runs and the item cache:
 *
 *   pending -> running -> done | failed (after max attempts) | back to pending (retry, lost lease, release)
 *   created as: skipped (condition false; input passed through), reused (cache hit),
 *               upstream_failed (an input failed for good)
 *
 * Aggregate steps wait for their whole input: once the input step can produce nothing more, the ledger creates
 * one item per group (all members, or one per value of `group_by`); workers page through the members.
 * A parallel aggregate (operator with partial() + combine()) gets, for a group bigger than one slice, one
 * `partial` item per slice of about `part_size` members (run on many workers at once) and, once every slice is
 * done, the group's `combine` item; `agg_parts` counts the slices' arrival like `merge_groups` counts children.
 *
 * No multi-document transactions: every write is idempotent (unique keys, $addToSet), so a repeated report
 * or a crash between two writes never double-counts.
 */
import { createHash } from 'node:crypto';
import { col } from '../config/db.js';
import { HttpError, sha256 } from '../utils/util.js';
import { downstream, evalCondition, inputsOf, lookupOf, parseCondition } from './spec.js';

export const FINISHED = ['done', 'skipped', 'reused'];
/**
 * Lookup match all: every worker of the step loads the whole lookup side into memory, so it must stay small. Counted
 * from what the ledger knows cheaply: the `rows` field record steps report (an item without it counts as 1 row) and
 * the size of listed files (meta.size). Workers check the rows and bytes they really read against the same limits.
 */
export const LOOKUP_ALL_MAX_ROWS = 500_000;
export const LOOKUP_ALL_MAX_BYTES = 200 * 1024 * 1024;
const TERMINAL = [...FINISHED, 'failed', 'upstream_failed'];
const items = () => col('work_items');

export const cacheKey = (signature, key, fp) => sha256(`${signature}|${key}|${fp ?? ''}`);

class RunCtx {
  constructor(run) {
    this.run = run;
    this.id = run._id;
    this.params = run.params || {};
    this.steps = run.lock.steps;
    this.force = new Set(run.force_steps || []);
    this.sampleLimit = run.sample_limit || null;
    this.when = Object.fromEntries(Object.entries(this.steps).map(([sid, s]) => [sid, parseCondition(s.when)]));
  }

  downstream(sid) {
    return downstream(this.steps, sid);
  }

  shape(sid) {
    return this.steps[sid].shape || 'map';
  }

  cacheOn(sid) {
    return this.steps[sid].cache !== false && !this.force.has(sid);
  }

  isZip(sid) {
    const s = this.steps[sid];
    return inputsOf(s).length > 1 && (s.join || 'zip') === 'zip';
  }
}

async function ctxFor(runId) {
  const run = await col('runs').findOne({ _id: runId });
  if (!run) throw new HttpError(404, `run ${runId} not found`);
  return new RunCtx(run);
}

/** Idempotent: inserting the same (run, step, key) twice is a no-op that returns false. */
async function insert(ctx, stepId, unit, status, extra = {}) {
  const { fields, ...rest } = extra;
  const t = new Date();
  const doc = {
    run_id: ctx.id, step_id: stepId, key: unit.key, parent: unit.parent ?? null, uri: unit.uri ?? null,
    meta: unit.meta || {}, fp: unit.fp ?? null, src: unit.src ?? null, status, attempts: 0, fields: fields || {},
    created_at: t, updated_at: t, ...rest,
  };
  if (TERMINAL.includes(status)) doc.finished_at = t;
  try {
    await items().insertOne(doc);
    return true;
  } catch (e) {
    if (e.code === 11000) return false;
    throw e;
  }
}

// ---------------------------------------------------------------- creating work (streaming)

/** A slice of a parallel aggregate group: internal to its step (never passed downstream). */
const isPartial = (unit) => unit?.meta?.phase === 'partial';

/** Create the item of stepId for one upstream unit: skipped, reused (cache hit) or pending. */
async function create(ctx, stepId, unit) {
  // a step with a lookup sees the lookup step's result for this item as `lookup` (conditions: score < lookup.threshold),
  // and that result is part of the item's cache key: a changed threshold decides again. Match all: the whole lookup
  // side (its digest) is part of every item's key, so any change there computes every item again
  let fields = unit.fields || {};
  let fp = unit.fp;
  const lkSpec = lookupOf(ctx.steps[stepId]);
  const withLookup = {}; // stored on a pending item: the worker hands it to the code as ctx.lookup
  if (lkSpec && !isPartial(unit)) {
    if (lkSpec.match === 'all') {
      const { digest } = await lookupSide(ctx, stepId);
      fp = `${unit.fp ?? ''}|lookup-all:${digest}`;
      withLookup.lookup_digest = digest;
    } else {
      const lk = await lookupFields(ctx, stepId, unit);
      fields = { ...fields, lookup: lk };
      fp = `${unit.fp ?? ''}|lookup:${JSON.stringify(lk)}`;
      withLookup.lookup = lk;
    }
  }
  // a slice's group already passed the step's `when` (decided once per group, at sealing)
  if (!isPartial(unit) && !evalCondition(ctx.when[stepId], fields, unit.meta || {}, ctx.params)) {
    if (await insert(ctx, stepId, unit, 'skipped', { output_uri: unit.uri ?? null, output_sha: unit.fp ?? null, fields: unit.fields })) {
      // a skipped split passes its input on unchanged: to an aggregate that is one member
      if (ctx.shape(stepId) === 'split') await recordChildren(ctx, stepId, unit.parent ?? null, [{ ...unit, sha: unit.fp }]);
      await propagate(ctx, stepId, { ...unit, src: { step: stepId, key: unit.key } });
    }
    return;
  }
  const lock = ctx.steps[stepId];
  const ck = cacheKey(lock.signature || '', unit.key, fp);
  if (ctx.cacheOn(stepId)) {
    const hit = await col('item_cache').findOne({ signature: lock.signature, cache_key: ck });
    if (hit) {
      const kids = hit.children ?? null;
      const inserted = await insert(ctx, stepId, unit, 'reused', {
        cache_key: ck, output_uri: hit.output_uri ?? null, output_sha: hit.output_sha ?? null, fields: hit.fields,
        children: kids ? kids.length : null,
      });
      if (inserted) await afterDone(ctx, stepId, unit, hit.output_uri, hit.output_sha, hit.fields || {}, kids);
      return;
    }
  }
  await insert(ctx, stepId, unit, 'pending', { cache_key: ck, ...withLookup });
}

/** A unit finished in stepId -> create work for every downstream step. */
async function propagate(ctx, stepId, produced) {
  const opened = new Set(ctx.run.lookups_open || []);
  for (const d of ctx.downstream(stepId)) {
    if (ctx.shape(d) === 'aggregate') continue; // collected all at once when the input is complete (sealAggregates)
    if (lookupOf(ctx.steps[d]) && !opened.has(d)) continue; // waits for its lookup step: created all at once (openLookups)
    if (ctx.shape(d) === 'merge') {
      if (produced.parent != null) await arrive(ctx, d, produced.parent, produced.key, false);
    } else if (ctx.isZip(d)) {
      await joinArrive(ctx, d, stepId, produced);
    } else {
      // split children point back to the item that produced them (lineage)
      await create(ctx, d, { ...produced, src: { step: stepId, key: produced.origin_key ?? produced.key } });
    }
  }
}

/**
 * Split children are not items of the split step (only the parent is); they become items of the next steps.
 * An aggregate reading a split step needs them as its members, so they are recorded for it.
 */
async function recordChildren(ctx, stepId, parentKey, kids) {
  if (!kids.length || !ctx.downstream(stepId).some((d) => ctx.shape(d) === 'aggregate')) return;
  await col('split_children').bulkWrite(kids.map((ch) => ({
    updateOne: {
      filter: { run_id: ctx.id, step_id: stepId, key: ch.key },
      update: { $set: { parent: parentKey, output_uri: ch.uri ?? null, output_sha: ch.sha ?? ch.fp ?? null, meta: ch.meta || {}, fields: ch.fields || {} } },
      upsert: true,
    },
  })), { ordered: false });
}

async function afterDone(ctx, stepId, unit, outputUri, outputSha, fields, children) {
  if (isPartial(unit)) {
    await partArrive(ctx, stepId, unit.meta.group_key, unit.key, false);
  } else if (ctx.shape(stepId) === 'split') {
    const kids = children || [];
    await recordChildren(ctx, stepId, unit.key, kids);
    await registerGroup(ctx, stepId, unit.key, kids.length);
    for (const ch of kids) {
      await propagate(ctx, stepId, {
        key: ch.key, uri: ch.uri ?? null, parent: unit.key, meta: ch.meta || {}, fp: ch.sha ?? ch.fp ?? null,
        fields: ch.fields || {}, origin_key: unit.key,
      });
    }
  } else {
    await propagate(ctx, stepId, { key: unit.key, uri: outputUri ?? null, parent: unit.parent ?? null, meta: unit.meta || {}, fp: outputSha ?? null, fields: fields || {} });
  }
}

async function failDown(ctx, stepId, unit, reason) {
  for (const d of ctx.downstream(stepId)) {
    if (ctx.shape(d) === 'aggregate') continue; // counted when the aggregate is sealed
    if (ctx.shape(d) === 'merge') {
      if (unit.parent != null) await arrive(ctx, d, unit.parent, unit.key, true);
    } else if (ctx.isZip(d)) {
      const before = await col('join_groups').findOneAndUpdate(
        { run_id: ctx.id, step_id: d, key: unit.key },
        { $set: { failed: true }, $setOnInsert: { parts: {}, completed: false } },
        { upsert: true, returnDocument: 'before' },
      );
      if (!before?.failed && (await insert(ctx, d, unit, 'upstream_failed', { error: reason }))) await failDown(ctx, d, unit, reason);
    } else if (await insert(ctx, d, { ...unit, src: { step: stepId, key: unit.key } }, 'upstream_failed', { error: reason })) {
      await failDown(ctx, d, unit, reason);
    }
  }
}

// ---------------------------------------------------------------- merge groups (children -> parent)

async function registerGroup(ctx, splitStep, groupKey, n) {
  for (const [m, lock] of Object.entries(ctx.steps)) {
    if (lock.shape === 'merge' && lock.group_of === splitStep) {
      const doc = await col('merge_groups').findOneAndUpdate(
        { run_id: ctx.id, step_id: m, group_key: groupKey },
        { $set: { expected: n }, $setOnInsert: { arrived: [], failed: [], completed: false } },
        { upsert: true, returnDocument: 'after' },
      );
      await maybeCompleteGroup(ctx, m, doc);
    }
  }
}

async function arrive(ctx, mergeStep, groupKey, memberKey, failed) {
  const doc = await col('merge_groups').findOneAndUpdate(
    { run_id: ctx.id, step_id: mergeStep, group_key: groupKey },
    { $addToSet: { [failed ? 'failed' : 'arrived']: memberKey }, $setOnInsert: { expected: null, completed: false } },
    { upsert: true, returnDocument: 'after' },
  );
  await maybeCompleteGroup(ctx, mergeStep, doc);
}

async function maybeCompleteGroup(ctx, mergeStep, doc) {
  const exp = doc.expected;
  if (exp === null || exp === undefined || doc.completed) return;
  if ((doc.arrived || []).length + (doc.failed || []).length < exp) return;
  const claimed = await col('merge_groups').findOneAndUpdate({ _id: doc._id, completed: false }, { $set: { completed: true } }, { returnDocument: 'after' });
  if (!claimed) return; // another report completed it
  const groupKey = doc.group_key;
  const lock = ctx.steps[mergeStep];
  const srcStep = inputsOf(lock)[0];
  const members = await items()
    .find({ run_id: ctx.id, step_id: srcStep, parent: groupKey, status: { $in: FINISHED } }, { projection: { key: 1, output_uri: 1, output_sha: 1, meta: 1 } })
    .toArray();
  members.sort((a, b) => (a.meta?.idx ?? 0) - (b.meta?.idx ?? 0) || a.key.localeCompare(b.key));
  const parentDoc = await items().findOne({ run_id: ctx.id, step_id: lock.group_of, key: groupKey }, { projection: { parent: 1, meta: 1 } });
  const unit = {
    key: groupKey,
    uri: null,
    parent: parentDoc?.parent ?? null,
    meta: { ...(parentDoc?.meta || {}), members: members.map((m) => m.output_uri), member_keys: members.map((m) => m.key) },
    fp: sha256(members.map((m) => String(m.output_sha)).join('|')),
    fields: { parts: members.length },
    src: { step: srcStep, group: groupKey },
  };
  if ((claimed.failed || []).length) {
    const reason = `${claimed.failed.length} part(s) failed`;
    if (await insert(ctx, mergeStep, unit, 'upstream_failed', { error: reason })) await failDown(ctx, mergeStep, unit, reason);
  } else {
    await create(ctx, mergeStep, unit);
  }
}

// ---------------------------------------------------------------- aggregates (whole input -> one output per group)

/** The group an input item belongs to: fields.<by>, else meta.<by>, else null. */
const groupValue = (doc, by) => (by ? (doc.fields?.[by] ?? doc.meta?.[by] ?? null) : null);
/** Group values become item keys (and output file names): one path segment, never "." or "..". */
function groupKey(value, by) {
  if (!by) return 'all';
  if (value === null || value === undefined) return '(none)';
  const k = String(value).replace(/[\\/]/g, '_').trim().slice(0, 200);
  return !k || k === '.' || k === '..' ? `_${k}` : k;
}

/** Where an aggregate's members live: the input step's items, or, after a split, the children it produced. */
const memberSource = (ctx, srcStep) => (ctx.shape(srcStep) === 'split' ? col('split_children') : items());

/** Members of one group of an aggregate step's input, in key order (filter for MongoDB). The slices of a parallel
 *  aggregate are not members: only its groups' outputs are. */
function memberFilter(ctx, srcStep, by, value) {
  const shape = ctx.shape(srcStep);
  const q = {
    run_id: ctx.id, step_id: srcStep,
    ...(shape === 'split' ? {} : { status: { $in: FINISHED } }),
    ...(shape === 'aggregate' ? { 'meta.phase': { $ne: 'partial' } } : {}),
  };
  if (!by) return q;
  if (value === null || value === undefined) return { ...q, [`fields.${by}`]: null, [`meta.${by}`]: null };
  return { ...q, $or: [{ [`fields.${by}`]: value }, { [`fields.${by}`]: null, [`meta.${by}`]: value }] };
}

/**
 * Called on every driver heartbeat: an aggregate step whose input step is closed gets its items now, one per
 * group. Idempotent (item inserts are unique; `sealed_steps` is set only after the items exist), so a crash
 * half-way just seals again. Returns true when something was sealed.
 */
async function sealAggregates(ctx, open) {
  let sealed = false;
  const done = new Set(ctx.run.sealed_steps || []);
  for (const [sid, lock] of Object.entries(ctx.steps)) {
    if (lock.shape !== 'aggregate' || done.has(sid)) continue;
    const src = inputsOf(lock)[0];
    if (open.has(src)) continue;
    const by = lock.group_by || null;
    const size = lock.parallel ? Number(lock.part_size) || 0 : 0; // 0: each group in one task
    // one streaming pass: count and fingerprint (hash of member outputs, in key order) per group, and its slices
    const groups = new Map();
    const newGroup = (value) => ({ value, n: 0, h: createHash('sha256'), parts: [], cur: null });
    if (!by) groups.set('all', newGroup(null));
    const cur = memberSource(ctx, src).find(memberFilter(ctx, src, null), { projection: { key: 1, output_sha: 1, fields: 1, meta: 1 } }).sort({ key: 1 });
    for await (const d of cur) {
      const value = groupValue(d, by);
      const k = groupKey(value, by);
      if (!groups.has(k)) groups.set(k, newGroup(value));
      const g = groups.get(k);
      const line = `${d.key}|${d.output_sha ?? ''}\n`;
      g.n += 1;
      g.h.update(line);
      if (size) {
        g.cur ||= { first: d.key, n: 0, h: createHash('sha256') };
        g.cur.n += 1;
        g.cur.last = d.key;
        g.cur.h.update(line);
        if (cutsAfter(d.key, g.cur.n, size)) {
          g.parts.push({ ...g.cur, fp: g.cur.h.digest('hex') });
          g.cur = null;
        }
      }
    }
    const bad = await items().countDocuments({ run_id: ctx.id, step_id: src, status: { $in: ['failed', 'upstream_failed'] }, 'meta.phase': { $ne: 'partial' } });
    // failed input items: within the flow's tolerance (execution.max_failed_ratio, per step like finishRun) the
    // aggregate runs on the items that succeeded; beyond it (or with no tolerance) every group is upstream_failed
    let blocked = bad > 0;
    const allowed = Number(ctx.run.max_failed_ratio) || 0;
    if (blocked && allowed > 0) {
      const n = await items().countDocuments({ run_id: ctx.id, step_id: src, status: { $in: TERMINAL }, 'meta.phase': { $ne: 'partial' } });
      blocked = bad / n > allowed;
    }
    for (const [k, g] of groups) {
      if (g.cur) g.parts.push({ ...g.cur, fp: g.cur.h.digest('hex') });
      const unit = {
        key: k, uri: null, parent: null,
        meta: { group_by: by, group_value: g.value, count: g.n, ...(lock.parallel ? { phase: 'whole' } : {}) },
        fp: g.h.digest('hex'),
        fields: groupFields(by, g.value, g.n),
        src: { step: src, aggregate: k },
      };
      if (blocked) {
        const reason = `${bad} input item(s) of ${src} failed`;
        if (await insert(ctx, sid, unit, 'upstream_failed', { error: reason })) await failDown(ctx, sid, unit, reason);
      } else if (g.parts.length > 1 && evalCondition(ctx.when[sid], unit.fields, unit.meta, ctx.params)) {
        await sealParts(ctx, sid, src, k, g);
      } else {
        await create(ctx, sid, unit); // one slice (or `when` is false: skipped as a whole)
      }
    }
    await col('runs').updateOne({ _id: ctx.id }, { $addToSet: { sealed_steps: sid } });
    sealed = true;
  }
  return sealed;
}

// ---------------------------------------------------------------- lookups (a step's condition reads another step's result)

/** The lookup step's finished results (a parallel aggregate's slices are internal to it). */
const lookupFilter = (ctx, lkStep) => ({ run_id: ctx.id, step_id: lkStep, status: { $in: FINISHED }, 'meta.phase': { $ne: 'partial' } });
/** Keys are text; a field may hold the same value as a number (customer_id: 17 finds the item keyed "17"). */
const asKey = (v) => (v === undefined || v === null || typeof v === 'object' ? null : String(v));

/**
 * The lookup step's result for one unit, by match mode:
 *   group: the group matching the unit's own value of the lookup's group_by (or the only result);
 *   field: the item whose key (or `key_field`) equals the unit's value of `on` (fields first, then meta).
 * No value or no match: {} (a condition on lookup.<field> then skips the unit).
 */
async function lookupFields(ctx, stepId, unit) {
  const lk = lookupOf(ctx.steps[stepId]);
  const q = lookupFilter(ctx, lk.step);
  if (lk.match === 'field') {
    const v = asKey(unit.fields?.[lk.on] ?? unit.meta?.[lk.on]);
    if (v === null) return {};
    if (lk.key_field) return (await keyFieldIndex(ctx, stepId, lk)).get(v) || {};
    const doc = await items().findOne({ ...q, key: v }, { projection: { fields: 1 } });
    return doc?.fields || {};
  }
  const by = ctx.steps[lk.step]?.group_by || null;
  if (by) {
    const v = unit.fields?.[by] ?? unit.meta?.[by];
    if (v === undefined || v === null) return {};
    q['meta.group_value'] = v;
  }
  const doc = await items().findOne(q, { projection: { fields: 1 } });
  return doc?.fields || {};
}

/** Match field with key_field: the lookup side by that field's value (first item in key order wins), built once per
 *  ledger call instead of one unindexed query per unit. */
async function keyFieldIndex(ctx, stepId, lk) {
  ctx.lookupIndex ||= {};
  if (!ctx.lookupIndex[stepId]) {
    const index = new Map();
    const cur = items().find(lookupFilter(ctx, lk.step), { projection: { key: 1, fields: 1, meta: 1 } }).sort({ key: 1 });
    for await (const d of cur) {
      const v = asKey(d.fields?.[lk.key_field] ?? d.meta?.[lk.key_field]);
      if (v !== null && !index.has(v)) index.set(v, d.fields || {});
    }
    ctx.lookupIndex[stepId] = index;
  }
  return ctx.lookupIndex[stepId];
}

/** Match all: the whole lookup side in one digest (keys and output hashes in key order) and its size, once per ledger call. */
async function lookupSide(ctx, stepId) {
  ctx.lookupSides ||= {};
  if (!ctx.lookupSides[stepId]) {
    const lk = lookupOf(ctx.steps[stepId]);
    const h = createHash('sha256');
    const side = { items: 0, rows: 0, bytes: 0 };
    const cur = items().find(lookupFilter(ctx, lk.step), { projection: { key: 1, output_sha: 1, fields: 1, meta: 1 } }).sort({ key: 1 });
    for await (const d of cur) {
      h.update(`${d.key}|${d.output_sha ?? ''}\n`);
      side.items += 1;
      side.rows += Number.isFinite(d.fields?.rows) ? d.fields.rows : 1;
      side.bytes += Number.isFinite(d.meta?.size) ? d.meta.size : 0;
    }
    ctx.lookupSides[stepId] = { ...side, digest: h.digest('hex') };
  }
  return ctx.lookupSides[stepId];
}

/** Why a match-all lookup side is too large to give every worker (null: it fits). */
export function lookupTooLarge(lkStep, side) {
  const mb = (n) => `${Math.ceil(n / 1024 / 1024)} MB`; // up: just over the limit never reads as "200 MB (at most 200 MB)"
  if (side.rows > LOOKUP_ALL_MAX_ROWS) return `lookup "${lkStep}" is too large for match all: ${side.rows} rows (at most ${LOOKUP_ALL_MAX_ROWS}). Use match field, or make the lookup step's result smaller`;
  if (side.bytes > LOOKUP_ALL_MAX_BYTES) return `lookup "${lkStep}" is too large for match all: ${mb(side.bytes)} (at most ${mb(LOOKUP_ALL_MAX_BYTES)}). Use match field, or make the lookup step's result smaller`;
  return null;
}

/**
 * Called on every driver heartbeat, after sealAggregates: a step with a lookup gets its items once its lookup step
 * and its input are both closed (all results known), each decided with its own result. Idempotent like
 * sealing (unique inserts; `lookups_open` is set after the items exist). Returns true when something was opened.
 * A match-all lookup side over the limits fails the step's items with the reason (nothing is computed).
 */
async function openLookups(ctx, open) {
  let opened = false;
  const done = new Set(ctx.run.lookups_open || []);
  for (const [sid, lock] of Object.entries(ctx.steps)) {
    const lk = lookupOf(lock);
    if (!lk || done.has(sid) || open.has(lk.step) || inputsOf(lock).some((i) => open.has(i))) continue;
    const tooLarge = lk.match === 'all' ? lookupTooLarge(lk.step, await lookupSide(ctx, sid)) : null;
    for (const src of inputsOf(lock)) {
      const cur = memberSource(ctx, src).find(memberFilter(ctx, src, null)).sort({ key: 1 });
      for await (const d of cur) {
        const unit = { key: d.key, uri: d.output_uri ?? null, fp: d.output_sha ?? null, fields: d.fields || {}, meta: d.meta || {},
          parent: d.parent ?? null, src: { step: src, key: d.key } };
        if (!tooLarge) await create(ctx, sid, unit);
        else if (await insert(ctx, sid, unit, 'failed', { error: tooLarge })) await failDown(ctx, sid, unit, tooLarge);
      }
    }
    await col('runs').updateOne({ _id: ctx.id }, { $addToSet: { lookups_open: sid } });
    opened = true;
  }
  return opened;
}

/** One page of a step's lookup side (match all: what every worker loads once), in key order after `after`. */
export async function lookupItems(runId, stepId, after = null, limit = 500) {
  const ctx = await ctxFor(runId);
  const lk = lookupOf(ctx.steps[stepId]);
  if (!lk) throw new HttpError(400, `${stepId} has no lookup`);
  const q = lookupFilter(ctx, lk.step);
  if (after !== null && after !== undefined && after !== '') q.key = { $gt: String(after) };
  const list = await items().find(q, { projection: { _id: 0, key: 1, output_uri: 1, meta: 1, fields: 1 } })
    .sort({ key: 1 }).limit(Math.min(Math.max(Number(limit) || 500, 1), 5000)).toArray();
  return list.map((d) => ({ key: d.key, uri: d.output_uri ?? null, meta: d.meta || {}, fields: d.fields || {} }));
}

const groupFields = (by, value, n) => ({ count: n, ...(by && value !== null && typeof value !== 'object' ? { [by]: value } : {}) });

/**
 * Content-defined slice ends: a slice closes after a member whose key hash hits (or at twice the size), so adding
 * or removing a member moves only the slice ends next to it, and the other slices keep their members and their
 * cache. Slices hold about `size` members (between half and twice).
 */
function cutsAfter(key, n, size) {
  if (n >= size * 2) return true;
  const half = Math.max(1, Math.ceil(size / 2));
  return n >= half && parseInt(sha256(String(key)).slice(0, 8), 16) % half === 0;
}

/** Slice items of a group are keyed `<group>/p-<first member key>`: key order is member order. */
const partRange = (gk) => ({ $gte: `${gk}/p-`, $lt: `${gk}/p.` });

async function sealParts(ctx, sid, src, gk, g) {
  const by = ctx.steps[sid].group_by || null;
  await col('agg_parts').updateOne(
    { run_id: ctx.id, step_id: sid, group_key: gk },
    { $set: { expected: g.parts.length, by, value: g.value, count: g.n }, $setOnInsert: { arrived: [], failed: [], completed: false } },
    { upsert: true },
  );
  for (const p of g.parts) {
    await create(ctx, sid, {
      key: `${gk}/p-${p.first}`, uri: null, parent: null,
      meta: { phase: 'partial', group_key: gk, group_by: by, group_value: g.value, first: p.first, last: p.last, count: p.n },
      fp: p.fp, fields: { count: p.n }, src: { step: src, aggregate: gk },
    });
  }
}

/** A slice finished (or failed for good). When all have, the group's combine item is created. */
async function partArrive(ctx, sid, gk, partKey, failed) {
  const doc = await col('agg_parts').findOneAndUpdate(
    { run_id: ctx.id, step_id: sid, group_key: gk },
    { $addToSet: { [failed ? 'failed' : 'arrived']: partKey } },
    { returnDocument: 'after' },
  );
  if (!doc || doc.completed || new Set([...(doc.arrived || []), ...(doc.failed || [])]).size < doc.expected) return;
  const claimed = await col('agg_parts').findOneAndUpdate({ _id: doc._id, completed: false }, { $set: { completed: true } }, { returnDocument: 'after' });
  if (!claimed) return; // another report completed it
  const unit = {
    key: gk, uri: null, parent: null,
    meta: { phase: 'combine', group_by: claimed.by, group_value: claimed.value, count: claimed.count, parts: claimed.expected },
    fields: groupFields(claimed.by, claimed.value, claimed.count),
    src: { step: inputsOf(ctx.steps[sid])[0], aggregate: gk },
  };
  if ((claimed.failed || []).length) {
    const reason = `${claimed.failed.length} slice(s) of group ${gk} failed`;
    if (await insert(ctx, sid, unit, 'upstream_failed', { error: reason })) await failDown(ctx, sid, unit, reason);
    return;
  }
  const parts = await items().find({ run_id: ctx.id, step_id: sid, key: partRange(gk), 'meta.phase': 'partial' }, { projection: { key: 1, output_sha: 1 } })
    .sort({ key: 1 }).toArray();
  unit.fp = sha256(parts.map((p) => `${p.key}|${p.output_sha ?? ''}`).join('\n'));
  await create(ctx, sid, unit);
}

/** One page of an aggregate item's members (key order, after `after`): what the worker streams through.
 *  A slice item gets its key range of the group; a combine item gets the group's finished slices. */
export async function aggregateMembers(runId, stepId, groupKeyValue, after = null, limit = 500) {
  const ctx = await ctxFor(runId);
  const lock = ctx.steps[stepId];
  if (!lock || lock.shape !== 'aggregate') throw new HttpError(400, `${stepId} is not an aggregate step`);
  const item = await items().findOne({ run_id: runId, step_id: stepId, key: groupKeyValue }, { projection: { meta: 1 } });
  if (!item) throw new HttpError(404, `group ${groupKeyValue} not found`);
  const src = inputsOf(lock)[0];
  const phase = item.meta?.phase;
  let source = memberSource(ctx, src);
  let q;
  if (phase === 'combine') {
    source = items();
    q = { run_id: runId, step_id: stepId, key: partRange(groupKeyValue), 'meta.phase': 'partial', status: { $in: FINISHED } };
  } else {
    q = memberFilter(ctx, src, lock.group_by || null, item.meta?.group_value);
    if (phase === 'partial') q.key = { $gte: item.meta.first, $lte: item.meta.last };
  }
  if (after !== null && after !== undefined && after !== '') q.key = { ...(q.key || {}), $gt: String(after) };
  const list = await source.find(q, { projection: { _id: 0, key: 1, output_uri: 1, meta: 1, fields: 1, parent: 1 } })
    .sort({ key: 1 }).limit(Math.min(Math.max(Number(limit) || 500, 1), 5000)).toArray();
  return list.map((d) => ({ key: d.key, uri: d.output_uri ?? null, meta: d.meta || {}, fields: d.fields || {}, parent: d.parent ?? null }));
}

// ---------------------------------------------------------------- zip joins (several inputs by key)

async function joinArrive(ctx, stepId, fromStep, unit) {
  const part = { uri: unit.uri ?? null, fp: unit.fp ?? null, fields: unit.fields || {}, meta: unit.meta || {}, parent: unit.parent ?? null };
  const doc = await col('join_groups').findOneAndUpdate(
    { run_id: ctx.id, step_id: stepId, key: unit.key },
    { $set: { [`parts.${fromStep}`]: part }, $setOnInsert: { completed: false, failed: false } },
    { upsert: true, returnDocument: 'after' },
  );
  const needed = inputsOf(ctx.steps[stepId]);
  if (doc.failed || doc.completed || needed.some((n) => !(n in (doc.parts || {})))) return;
  const claimed = await col('join_groups').findOneAndUpdate({ _id: doc._id, completed: false }, { $set: { completed: true } }, { returnDocument: 'after' });
  if (!claimed) return;
  const parts = claimed.parts;
  const fields = {};
  const meta = {};
  for (const n of needed) {
    Object.assign(fields, parts[n].fields || {});
    Object.assign(meta, parts[n].meta || {});
  }
  meta.inputs = Object.fromEntries(needed.map((n) => [n, parts[n].uri]));
  await create(ctx, stepId, {
    key: unit.key, uri: parts[needed[0]].uri, parent: parts[needed[0]].parent, meta, fields,
    fp: sha256(needed.map((n) => String(parts[n].fp)).join('|')), src: { step: needed, key: unit.key },
  });
}

// ---------------------------------------------------------------- called by drivers

/** Listing results of a source step: stored as done and propagated immediately. */
export async function addSourceItems(runId, stepId, list) {
  const ctx = await ctxFor(runId);
  let added = 0;
  for (const it of list) {
    if (ctx.sampleLimit && (await items().countDocuments({ run_id: runId, step_id: stepId })) >= ctx.sampleLimit) break;
    // fields: a source may hand on known small values (asset_items: the producer's fields, for conditions/group_by)
    const fields = it.fields && typeof it.fields === 'object' && !Array.isArray(it.fields) ? it.fields : {};
    const unit = { key: it.key, uri: it.uri ?? null, parent: null, meta: it.meta || {}, fp: it.fingerprint || it.uri || it.key, fields };
    if (await insert(ctx, stepId, unit, 'done', { output_uri: unit.uri, output_sha: unit.fp, fields })) {
      added += 1;
      await propagate(ctx, stepId, unit);
    }
  }
  return added;
}

export const markListed = (runId, stepId) => col('runs').updateOne({ _id: runId }, { $addToSet: { listed_steps: stepId } });

export async function claim(runId, stepId, n, worker, leaseS = 600) {
  const ids = (
    await items().find({ run_id: runId, step_id: stepId, status: 'pending' }, { projection: { _id: 1 } }).sort({ 'meta.size': -1, key: 1 }).limit(n).toArray()
  ).map((d) => d._id);
  if (!ids.length) return [];
  const t = new Date();
  await items().updateMany(
    { _id: { $in: ids }, status: 'pending' },
    { $set: { status: 'running', worker, lease_until: new Date(t.getTime() + leaseS * 1000), started_at: t, updated_at: t }, $inc: { attempts: 1 } },
  );
  const claimed = await items().find({ _id: { $in: ids }, status: 'running', worker }).toArray();
  // lookup (match group / field): the item's own lookup result, for the step's code as ctx.lookup
  return claimed.map((d) => ({ key: d.key, uri: d.uri, meta: d.meta || {}, parent: d.parent, cache_key: d.cache_key ?? null,
    ...(d.lookup ? { lookup: d.lookup } : {}), ...(d.lookup_digest ? { lookup_digest: d.lookup_digest } : {}) }));
}

export async function report(runId, stepId, worker, results) {
  const ctx = await ctxFor(runId);
  const lock = ctx.steps[stepId];
  const maxAttempts = Number(lock.max_attempts || 3);
  const counts = { done: 0, retry: 0, failed: 0, stale: 0 };
  for (const r of results) {
    const q = { run_id: runId, step_id: stepId, key: r.key, status: 'running', worker };
    const doc = await items().findOne(q);
    if (!doc) {
      counts.stale += 1; // lease expired and the item was handed out again, or already reported
      continue;
    }
    const unit = { key: doc.key, uri: doc.uri, parent: doc.parent, meta: doc.meta || {} };
    const t = new Date();
    if (r.status === 'done') {
      const children = r.children ?? null;
      const upd = await items().updateOne(q, {
        $set: {
          status: 'done', output_uri: r.output_uri ?? null, output_sha: r.output_sha ?? null, fields: r.fields || {},
          children: children ? children.length : null, error: null, lease_until: null, finished_at: t, updated_at: t,
          duration_ms: r.duration_ms ?? null,
        },
      });
      if (!upd.modifiedCount) {
        counts.stale += 1;
        continue;
      }
      counts.done += 1;
      if (doc.cache_key) {
        await col('item_cache').updateOne(
          { signature: lock.signature, cache_key: doc.cache_key },
          { $set: { output_uri: r.output_uri ?? null, output_sha: r.output_sha ?? null, fields: r.fields || {}, children, run_id: runId, step_id: stepId, key: doc.key, created_at: t } },
          { upsert: true },
        );
      }
      await afterDone(ctx, stepId, unit, r.output_uri, r.output_sha, r.fields || {}, children);
    } else if ((doc.attempts || 1) < maxAttempts && !r.permanent) {
      await items().updateOne(q, { $set: { status: 'pending', worker: null, lease_until: null, error: r.error ?? null, updated_at: t } });
      counts.retry += 1;
    } else {
      await items().updateOne(q, { $set: { status: 'failed', lease_until: null, error: r.error ?? null, finished_at: t, updated_at: t } });
      counts.failed += 1;
      if (isPartial(unit)) await partArrive(ctx, stepId, unit.meta.group_key, unit.key, true);
      else await failDown(ctx, stepId, unit, `${stepId} failed: ${String(r.error || '').slice(0, 200)}`);
    }
  }
  return counts;
}

export async function requeueExpired(runId) {
  const q = { status: 'running', lease_until: { $lt: new Date() } };
  if (runId) q.run_id = runId;
  return (await items().updateMany(q, { $set: { status: 'pending', worker: null, lease_until: null } })).modifiedCount;
}

export async function heartbeat(runId, worker, leaseS = 600) {
  await items().updateMany({ run_id: runId, worker, status: 'running' }, { $set: { lease_until: new Date(Date.now() + leaseS * 1000) } });
  await requeueExpired(runId);
  const run = await col('runs').findOneAndUpdate(
    { _id: runId },
    { $set: { 'driver.heartbeat_at': new Date(), 'driver.worker': worker } },
    { returnDocument: 'after', projection: { pause_requested: 1, cancel_requested: 1 } },
  );
  if (!run) throw new HttpError(404, 'run not found');
  // a driver that only looked lost (slow cluster) is still working: the run is running, not queued for a new driver
  // or failed because that new driver could not start
  await col('runs').updateOne({ _id: runId, $or: [{ status: 'queued' }, { status: 'failed', error: { $regex: '^could not start (the )?driver' } }] },
    { $set: { status: 'running', error: null, updated_at: new Date() }, $unset: { finished_at: '' } });
  let open = await openSteps(runId);
  if (await sealAggregates(await ctxFor(runId), open)) open = await openSteps(runId);
  if (await openLookups(await ctxFor(runId), open)) open = await openSteps(runId);
  return { pause: Boolean(run.pause_requested), cancel: Boolean(run.cancel_requested), open_steps: [...open].sort() };
}

/** Immediate pause/cancel: in-flight items go back to pending without using up an attempt. */
export async function release(runId, worker) {
  const res = await items().updateMany(
    { run_id: runId, worker, status: 'running' },
    { $set: { status: 'pending', worker: null, lease_until: null }, $inc: { attempts: -1 } },
  );
  return res.modifiedCount;
}

/** A step is open while it, or anything upstream of it, can still produce work. */
export async function openSteps(runId) {
  const ctx = await ctxFor(runId);
  const listed = new Set(ctx.run.listed_steps || []);
  const sealed = new Set(ctx.run.sealed_steps || []);
  const lookupsOpen = new Set(ctx.run.lookups_open || []);
  const busy = new Set(await items().distinct('step_id', { run_id: runId, status: { $in: ['pending', 'running'] } }));
  const memo = {};
  const isOpen = (sid) => {
    if (!(sid in memo)) {
      memo[sid] = false;
      const s = ctx.steps[sid];
      if (s.shape === 'source') memo[sid] = !listed.has(sid);
      else if (s.shape === 'aggregate') memo[sid] = !sealed.has(sid) || busy.has(sid); // waits for its whole input
      else memo[sid] = busy.has(sid) || inputsOf(s).some(isOpen) || Boolean(s.lookup && !lookupsOpen.has(sid)); // a lookup step waits
    }
    return memo[sid];
  };
  return new Set(Object.keys(ctx.steps).filter(isOpen));
}

// ---------------------------------------------------------------- run-level operations

export async function counts(runId) {
  const out = {};
  const rows = await items().aggregate([{ $match: { run_id: runId } }, { $group: { _id: { step: '$step_id', status: '$status' }, n: { $sum: 1 } } }]).toArray();
  for (const r of rows) (out[r._id.step] ||= {})[r._id.status] = r.n;
  return out;
}

export async function summary(runId) {
  const steps = await counts(runId);
  const total = { pending: 0, running: 0, done: 0, reused: 0, skipped: 0, failed: 0, upstream_failed: 0 };
  for (const per of Object.values(steps)) for (const [k, v] of Object.entries(per)) total[k] = (total[k] || 0) + v;
  return { steps, total };
}

/** Failed items go back to pending; their upstream_failed descendants are cleared so they can propagate again. */
export async function retryFailed(runId, stepId) {
  const q = { run_id: runId, status: 'failed' };
  if (stepId) q.step_id = stepId;
  const res = await items().updateMany(q, { $set: { status: 'pending', attempts: 0, worker: null, error: null } });
  await items().deleteMany({ run_id: runId, status: 'upstream_failed' });
  await col('merge_groups').updateMany({ run_id: runId, 'failed.0': { $exists: true } }, { $set: { failed: [], completed: false } });
  await col('join_groups').updateMany({ run_id: runId, failed: true }, { $set: { failed: false, completed: false } });
  // groups whose slices failed: the retried slices arrive again and then create the combine item
  await col('agg_parts').updateMany({ run_id: runId, 'failed.0': { $exists: true } }, { $set: { failed: [], completed: false } });
  // aggregates that failed because of these items are sealed again once the retried items finish
  // (their upstream_failed groups were just deleted, so those steps have no items left)
  const run = await col('runs').findOne({ _id: runId }, { projection: { sealed_steps: 1 } });
  const reseal = [];
  for (const sid of run?.sealed_steps || []) {
    if (!(await items().countDocuments({ run_id: runId, step_id: sid }))) reseal.push(sid);
  }
  if (reseal.length) await col('runs').updateOne({ _id: runId }, { $pull: { sealed_steps: { $in: reseal } } });
  return res.modifiedCount;
}

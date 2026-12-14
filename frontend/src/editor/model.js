// Flow spec <-> canvas graph helpers. The spec is the single source of truth; the canvas and the YAML view
// are two views of it. Box positions live in `layout`, saved with each flow version.
import i18next from 'i18next';

const t = (key, opts) => i18next.t(key, { ns: 'editor', ...opts });

export const inputsOf = (s) => (Array.isArray(s?.inputs) ? s.inputs : s?.inputs ? [s.inputs] : []);

/** A step's lookup as {step, match, on, key_field} (null: none); `lookup: threshold` is the short form of match group. */
export function lookupOf(s) {
  const lk = s?.lookup;
  if (!lk) return null;
  if (typeof lk === 'string') return { step: lk, match: 'group', on: '', key_field: '' };
  return { step: lk.step || '', match: lk.match || 'group', on: lk.on || '', key_field: lk.key_field || '' };
}

/** What the spec stores: the short form when it says everything (match group), else the mapping; undefined: none. */
export function lookupValue({ step, match, on, key_field: keyField } = {}) {
  if (!step) return undefined;
  if (!match || match === 'group') return step;
  if (match === 'all') return { step, match };
  return { step, match, on: on || '', ...(keyField ? { key_field: keyField } : {}) };
}

export function stepShape(step, opsByName) {
  if (!step) return 'map';
  if (step.shape) return step.shape;
  if (step.code) {
    const src = step.code.source || '';
    if (/\(\s*SourceOperator\s*\)/.test(src)) return 'source';
    const m = src.match(/shape\s*(?:,\s*\w+\s*)*=\s*["'](\w+)["']/) || src.match(/shape\s*,[^=]*=\s*\(?\s*["'](\w+)["']/);
    return m ? m[1] : 'map';
  }
  const name = (step.operator || '').split('@')[0];
  return opsByName?.[name]?.shape || 'map';
}

/** The step's logic in English (the canvas box shows it translated, see StepNode). */
export function stepLabel(step) {
  if (step?.code) return 'inline Python';
  return step?.operator || '(no logic yet)';
}

export function descendants(steps, id) {
  const out = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    for (const [sid, s] of Object.entries(steps)) {
      if (inputsOf(s).includes(cur) && !out.has(sid)) {
        out.add(sid);
        stack.push(sid);
      }
    }
  }
  return out;
}

export function ancestors(steps, id) {
  const out = new Set();
  const stack = [...inputsOf(steps[id])];
  while (stack.length) {
    const cur = stack.pop();
    if (out.has(cur) || !steps[cur]) continue;
    out.add(cur);
    stack.push(...inputsOf(steps[cur]));
  }
  return out;
}

/** Adding edge src -> tgt creates a cycle when src is tgt or downstream of tgt. */
export const wouldCycle = (steps, src, tgt) => src === tgt || descendants(steps, tgt).has(src);

/** Top-to-bottom layout by longest path from the sources; keeps positions already in `layout`. */
export function autoLayout(steps, layout = {}, force = false) {
  const level = {};
  const visit = (id, seen = new Set()) => {
    if (level[id] !== undefined) return level[id];
    if (seen.has(id)) return 0;
    seen.add(id);
    const ins = inputsOf(steps[id]).filter((u) => steps[u]);
    level[id] = ins.length ? Math.max(...ins.map((u) => visit(u, seen))) + 1 : 0;
    return level[id];
  };
  Object.keys(steps).forEach((id) => visit(id));
  const rows = {};
  Object.keys(steps).forEach((id) => (rows[level[id]] ||= []).push(id));
  const out = { ...layout };
  Object.entries(rows).forEach(([lv, ids]) => {
    ids.forEach((id, i) => {
      if (force || !out[id]) out[id] = { x: 80 + i * 300 - ((ids.length - 1) * 300) / 2 + 300, y: 30 + Number(lv) * 140 };
    });
  });
  return out;
}

export function toGraph(spec, layout, { selected, problems = [], counts, opsByName, readOnly } = {}) {
  const steps = spec?.steps || {};
  const pos = autoLayout(steps, layout);
  const probs = {};
  problems.forEach((p) => p.step && (probs[p.step] ||= []).push(p));
  const nodes = Object.entries(steps).map(([id, s]) => ({
    id,
    type: 'step',
    position: pos[id],
    selected: id === selected,
    data: { id, step: s, shape: stepShape(s, opsByName), label: stepLabel(s), problems: probs[id] || [], counts: counts?.[id], readOnly },
  }));
  const edges = [];
  Object.entries(steps).forEach(([id, s]) => {
    const ins = inputsOf(s);
    ins.forEach((u) => {
      if (!steps[u]) return;
      const label = [s.when ? `when ${s.when}` : '', ins.length > 1 ? `join: ${s.join || 'zip'}` : ''].filter(Boolean).join(' · ');
      edges.push({ id: `${u}->${id}`, source: u, target: id, label: label || undefined, type: 'label', data: { kind: 'input' },
        style: { strokeWidth: 1.5 }, labelStyle: { fontSize: 12, fill: 'var(--warn)' }, labelBgStyle: { fill: 'var(--panel)' } });
    });
    if (s.context?.from && steps[s.context.from]) {
      edges.push({ id: `ctx:${s.context.from}->${id}`, source: s.context.from, target: id, label: `context ±${s.context.window || 1}`, type: 'label',
        data: { kind: 'context', labelAt: 0.35 }, style: { strokeDasharray: '5 4', stroke: 'var(--skip)' }, labelStyle: { fontSize: 11, fill: 'var(--muted)' } });
    }
    // a lookup: the step also gets this step's finished result (dashed: not an input; labelled with its match mode)
    const lk = lookupOf(s);
    if (lk && steps[lk.step]) {
      edges.push({ id: `lookup:${lk.step}->${id}`, source: lk.step, target: id, label: lk.match === 'group' ? 'lookup' : `lookup · ${lk.match}`, animated: false, type: 'label',
        data: { kind: 'lookup', labelAt: 0.35 }, style: { strokeDasharray: '6 4', stroke: 'var(--accent)', strokeWidth: 1.5 },
        labelStyle: { fontSize: 11, fill: 'var(--accent)' }, labelBgStyle: { fill: 'var(--panel)' } });
    }
  });
  return { nodes, edges };
}

/** Step ids may be in any language; they only cannot contain "/", "." or "$" (folder and field names). Same
 *  rule as the server. Returns a problem message, or null when the id is fine. */
export function stepIdProblem(id, steps, currentId) {
  const s = String(id ?? '');
  if (!s.trim()) return t('stepId.required');
  if (s !== s.trim()) return t('stepId.spaces');
  if (s.length > 100) return t('stepId.tooLong');
  const bad = ['/', '.', '$'].filter((c) => s.includes(c));
  if (bad.length) return t('stepId.badChars', { chars: bad.map((c) => `"${c}"`).join(t('stepId.charsJoin')) });
  if (steps && s !== currentId && steps[s]) return t('stepId.exists', { name: s });
  return null;
}

export function uniqueId(steps, base) {
  const b = String(base || 'step').replace(/[/.$]/g, '_').trim().slice(0, 60) || 'step';
  if (!steps[b]) return b;
  for (let i = 2; ; i += 1) if (!steps[`${b}_${i}`]) return `${b}_${i}`;
}

export function renameStep(spec, layout, oldId, newId) {
  const steps = {};
  Object.entries(spec.steps).forEach(([id, s]) => {
    const copy = { ...s };
    if (copy.inputs) copy.inputs = inputsOf(copy).map((u) => (u === oldId ? newId : u));
    if (copy.context?.from === oldId) copy.context = { ...copy.context, from: newId };
    if (copy.group_of === oldId) copy.group_of = newId;
    if (lookupOf(copy)?.step === oldId) copy.lookup = lookupValue({ ...lookupOf(copy), step: newId });
    steps[id === oldId ? newId : id] = copy;
  });
  const exports = (spec.exports || []).map((e) => (e.step === oldId ? { ...e, step: newId } : e));
  const lay = { ...layout };
  if (lay[oldId]) {
    lay[newId] = lay[oldId];
    delete lay[oldId];
  }
  return { spec: { ...spec, steps, exports }, layout: lay };
}

export function removeStep(spec, id) {
  const steps = {};
  Object.entries(spec.steps).forEach(([sid, s]) => {
    if (sid === id) return;
    const copy = { ...s, inputs: inputsOf(s).filter((u) => u !== id) };
    if (copy.context?.from === id) delete copy.context;
    if (copy.group_of === id) delete copy.group_of;
    if (lookupOf(copy)?.step === id) delete copy.lookup;
    steps[sid] = copy;
  });
  return { ...spec, steps, exports: (spec.exports || []).filter((e) => e.step !== id) };
}

export const TEMPLATES = {
  map: `from flowsdk import Operator, param


class MyStep(Operator):
    """One item in, one output out. Runs on many workers at once: keep no state between items."""
    input_kind = "json"      # file | text | json | records
    output_ext = ".json"
    params = {"example": param(1, description="An example parameter")}

    def setup(self, ctx):
        pass                 # load models / open clients once per worker

    def process(self, value, ctx):
        return value         # str -> text file, bytes -> as is, dict/list -> JSON
`,
  batch: `from flowsdk import Operator


class MyBatchStep(Operator):
    """A batch of items in, the same number of outputs out (fast with models / vectorised code)."""
    input_kind = "json"
    output_ext = ".json"

    def process_batch(self, values, ctx):
        return [v for v in values]
`,
  split: `from flowsdk import Operator


class MySplit(Operator):
    """One item in, many child items out (e.g. a document into chunks). Each yielded dict becomes a child."""
    shape = "split"
    input_kind = "text"

    def process(self, text, ctx):
        for part in text.split("\\n\\n"):
            if part.strip():
                yield {"text": part}
`,
  merge: `from flowsdk import Operator


class MyMerge(Operator):
    """All children of one parent back into one output (after a split, e.g. chunks -> document).
    The flow step names the split step in \`group_of\`."""
    shape = "merge"
    input_kind = "file"
    output_ext = ".md"

    def process(self, group, ctx):
        members = group.meta.get("members") or []      # the children's outputs, in order
        return "\\n\\n".join(ctx.storage.read_text(uri) for uri in members if uri)
`,
  aggregate: `from flowsdk import Operator


class MyAggregate(Operator):
    """All items of the input step at once, or one group of them when the flow step sets \`group_by\`.
    Runs after the input step has finished; members are streamed, so groups can be large."""
    shape = "aggregate"
    input_kind = "records"   # how each member is read: file | text | json | records
    output_ext = ".json"

    def process(self, group, ctx):
        total = 0.0
        for row in group.records():                     # every row of every member
            total += float(row.get("amount") or 0)
        return {"group": group.value, "items": group.count, "total": total}
`,
  sink: `from flowsdk import Operator


class MySink(Operator):
    """Sends each item somewhere outside the run (an API, a database, a folder) and returns a small receipt.
    Declare the data sources it uses in the step's \`uses:\` and open them with ctx.datasource(name)."""
    shape = "sink"
    input_kind = "json"

    def process(self, value, ctx):
        # e.g. ctx.datasource("my-db").write({"target": "orders", "key": "id"}, [value])
        return {"sent": True}
`,
  source: `from flowsdk import NewItem, SourceOperator


class MySource(SourceOperator):
    """Produces items. partitions() are listed in parallel; every NewItem becomes one work item."""

    def partitions(self, ctx):
        return [None]

    def list(self, partition, ctx):
        for i in range(10):
            yield NewItem(key=f"item-{i:03d}", meta={"n": i})
`,
};

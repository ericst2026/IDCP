import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ancestors, descendants, inputsOf, lookupOf, lookupValue, stepShape } from './model.js';
import { summaryOf } from '../markdown.js';
import { IconButton, MultiPick, SearchSelect } from '../components.jsx';
import { useAuth } from '../auth.jsx';
import { ChecksEditor } from '../Checks.jsx';
import { FolderPicker } from './params.jsx';

// labels: editor properties.tabs.<tab>
const TABS = ['logic', 'inputs', 'params', 'execution', 'output'];
const PARAMS_EXAMPLE = '${params.name}';

function JsonField({ value, onChange, rows = 4 }) {
  const { t } = useTranslation('editor');
  const [text, setText] = useState(JSON.stringify(value ?? null, null, 2));
  const [err, setErr] = useState('');
  useEffect(() => setText(JSON.stringify(value ?? null, null, 2)), [JSON.stringify(value)]);
  return (
    <>
      <textarea rows={rows} value={text} onChange={(e) => {
        setText(e.target.value);
        try { onChange(JSON.parse(e.target.value)); setErr(''); } catch { setErr(t('properties.invalidJson')); }
      }} />
      {err && <span className="error small">{err}</span>}
    </>
  );
}

function ParamInput({ name, schema, value, onChange }) {
  const type = schema?.type || 'string';
  const v = value === undefined ? schema?.default : value;
  if (typeof v === 'string' && v.startsWith('${')) return <input value={v} onChange={(e) => onChange(e.target.value)} />;
  if (type === 'boolean') return <label className="check"><input type="checkbox" checked={!!v} onChange={(e) => onChange(e.target.checked)} /> {name}</label>;
  // a list of allowed values (of any type): pick one; the value keeps the option's own type (e.g. a number)
  if (schema?.enum) {
    return (
      <select value={v == null ? '' : String(v)} onChange={(e) => onChange(e.target.value === '' ? undefined : schema.enum.find((o) => String(o) === e.target.value))}>
        {!schema.enum.some((o) => String(o) === String(v ?? '')) && <option value="">{v == null ? '—' : String(v)}</option>}
        {schema.enum.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
      </select>
    );
  }
  if (type === 'integer' || type === 'number')
    return <input type="text" value={v ?? ''} onChange={(e) => { const x = e.target.value; onChange(x === '' ? undefined : x.startsWith('$') ? x : Number(x)); }} />;
  if (type === 'array' || type === 'object') return <JsonField value={v} onChange={onChange} rows={3} />;
  return <input value={v ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

export default function Properties({ spec, id, opsByName, onChangeOperator, datasources, readOnly, update, rename, remove, openCode }) {
  const { t } = useTranslation('editor');
  const [tab, setTab] = useState('logic');
  const { options } = useAuth();
  const [newId, setNewId] = useState(id);
  const [pickOutput, setPickOutput] = useState(false);
  useEffect(() => setNewId(id), [id]);
  const step = spec.steps[id];
  if (!step) return null;
  const shape = stepShape(step, opsByName);
  const opName = (step.operator || '').split('@')[0];
  const opVersion = (step.operator || '').split('@')[1] || '';
  const meta = opsByName[opName]?.latest;
  // a parallel aggregate: its operator defines partial() and combine()
  const parallel = step.code
    ? /def\s+partial\s*\(/.test(step.code.source || '') && /def\s+combine\s*\(/.test(step.code.source || '')
    : Boolean(opsByName[opName]?.parallel ?? meta?.parallel);
  const set = (patch) => update(id, { ...step, ...patch });
  const out = step.output && typeof step.output === 'object' ? step.output : null;
  const setOutput = (patch) => {
    const next = { backend: out?.backend || spec.execution?.storage || options.default_work_storage || 'warm', path: out?.path || '', ...patch };
    set({ output: next });
  };
  const setParam = (k, v) => {
    const params = { ...(step.params || {}) };
    if (v === undefined) delete params[k];
    else params[k] = v;
    set({ params });
  };
  const upstream = [...ancestors(spec.steps, id)];
  const splitSteps = upstream.filter((s) => stepShape(spec.steps[s], opsByName) === 'split');
  // lookup: any step not downstream of this one (a split's own items are only parents: never one)
  const lk = lookupOf(step);
  const below = descendants(spec.steps, id);
  const lookupSteps = Object.entries(spec.steps || {}).filter(([k, st]) => k !== id && !below.has(k) && stepShape(st, opsByName) !== 'split');
  const lkAggregate = Boolean(lk && stepShape(spec.steps[lk.step], opsByName) === 'aggregate');
  const setLookup = (patch) => {
    const next = { ...(lk || { match: 'group', on: '', key_field: '' }), ...patch };
    // match group needs an aggregate: choosing another step switches to match field
    if (next.step && next.match === 'group' && stepShape(spec.steps[next.step], opsByName) !== 'aggregate') next.match = 'field';
    set({ lookup: lookupValue(next) });
  };
  // the exported dataset of this step: written as `dataset:` (older flows say `asset:`, which still works)
  const exp = (spec.exports || []).find((e) => e.step === id);
  const setExport = (dataset) => {
    const others = (spec.exports || []).filter((e) => e.step !== id);
    update(null, null, { exports: dataset ? [...others, { step: id, dataset }] : others });
  };
  const num = (v) => (v === '' ? undefined : Number(v));
  const res = step.resources || {};
  const strategy = step.strategy || 'ray_tasks';
  // the flow's work storage, else the platform default (when the server tells it)
  const workStorage = spec.execution?.storage || options.default_work_storage || t('properties.output.workStorage');

  return (
    <aside className="props">
      {/* one line however long the step name or shape: the name shrinks, the rest keeps its size */}
      <div className="row props-head">
        <input value={newId} disabled={readOnly} onChange={(e) => setNewId(e.target.value)} onBlur={() => newId !== id && rename(id, newId)} style={{ fontWeight: 600 }} />
        <span className={`shape shape-${shape}`}>{shape}</span>
        <span className="spacer" />
        {!readOnly && <IconButton icon="trash" danger side="left" label={t('properties.deleteStep')} tip={t('properties.deleteStepTip')} onClick={() => remove(id)} />}
      </div>
      <div className="tabs" style={{ marginTop: 10 }}>
        {[...TABS, 'checks'].map((tb) => <button key={tb} className={tb === tab ? 'on' : ''} onClick={() => setTab(tb)}>{t(`properties.tabs.${tb}`)}</button>)}
      </div>
      <fieldset disabled={readOnly} style={{ border: 'none', padding: 0, margin: 0 }}>
        {tab === 'logic' && (
          step.code ? (
            <>
              <p className="small">{t('properties.logic.inlineIntro')}</p>
              <button className="primary" onClick={() => openCode(id)}>{t('properties.logic.editCode')}</button>
              <label className="field" style={{ marginTop: 10 }}>{t('properties.logic.requirements')}
                <textarea rows={3} value={(step.code.requirements || []).join('\n')} onChange={(e) => set({ code: { ...step.code, requirements: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) } })} />
              </label>
            </>
          ) : (
            <>
              <label className="field">{t('properties.logic.operator')}
                <span className="row">
                  <span className="mono">{opName || '—'}</span>
                  {opsByName[opName] && <span className={`badge ${opsByName[opName].official ? 'official' : 'custom'}`}>{opsByName[opName].official ? t('kind.official') : t('kind.custom')}</span>}
                  <span className="spacer" />
                  {!readOnly && <button type="button" className="small" onClick={onChangeOperator}>{t('properties.logic.change')}</button>}
                </span>
              </label>
              <label className="field">{t('properties.logic.version')}
                <input value={opVersion} placeholder={t('properties.logic.versionPlaceholder', { version: opsByName[opName]?.latest_version || '?' })} onChange={(e) => set({ operator: e.target.value ? `${opName}@${e.target.value}` : opName })} />
                <span className="muted">{t('properties.logic.versionHelp')}</span>
              </label>
              <p className="small muted">{summaryOf(opsByName[opName]?.description)}</p>
              <div className="row">
                <button onClick={() => openCode(id)}>{t('properties.logic.viewCode')}</button>
              </div>
            </>
          )
        )}

        {tab === 'inputs' && (
          <>
            {shape === 'source' ? <p className="muted small">{t('properties.inputs.sourceNone')}</p> : (
              <>
                <div className="field">{t('properties.inputs.label')}
                  {inputsOf(step).map((u) => (
                    <div key={u} className="row small"><code>{u}</code><span className="spacer" /><button className="small" onClick={() => set({ inputs: inputsOf(step).filter((x) => x !== u) })}>{t('properties.inputs.remove')}</button></div>
                  ))}
                  {!inputsOf(step).length && <span className="error small">{t('properties.inputs.required')}</span>}
                </div>
                {inputsOf(step).length > 1 && (
                  <label className="field">{t('properties.inputs.joinMode')}
                    <select value={step.join || 'zip'} onChange={(e) => set({ join: e.target.value })}>
                      <option value="zip">{t('properties.inputs.joinZip')}</option>
                      <option value="union">{t('properties.inputs.joinUnion')}</option>
                    </select>
                  </label>
                )}
                <label className="field">{t('properties.inputs.when')}
                  <input value={step.when || ''} placeholder={lk && lk.match !== 'all' ? 'score < lookup.threshold' : 'score < params.threshold'} onChange={(e) => set({ when: e.target.value || undefined })} />
                </label>
                {/* the step also gets another step's finished result: an aggregate's result for the item's group (match
                    group), the item whose key is in one of its fields (field), or every item, for the code (all) */}
                <label className="field"><span><Trans t={t} i18nKey="properties.inputs.lookup" values={{ field: 'lookup.<field>', ctx: 'ctx.lookup' }} components={{ code: <code /> }} /></span>
                  <select value={lk?.step || ''} onChange={(e) => setLookup({ step: e.target.value })}>
                    <option value="">{t('properties.inputs.lookupNone')}</option>
                    {lookupSteps.map(([k, st]) => {
                      const sh = stepShape(st, opsByName);
                      const label = sh !== 'aggregate' ? t('properties.inputs.lookupOptionShape', { step: k, shape: sh })
                        : st.group_by ? t('properties.inputs.lookupOptionPer', { step: k, group: st.group_by }) : t('properties.inputs.lookupOptionOne', { step: k });
                      return <option key={k} value={k}>{label}</option>;
                    })}
                  </select>
                </label>
                {lk && (
                  <label className="field">{t('properties.inputs.lookupMatch')}
                    <select value={lk.match} onChange={(e) => setLookup({ match: e.target.value })}>
                      <option value="group" disabled={!lkAggregate}>{t('properties.inputs.lookupMatchGroup')}</option>
                      <option value="field">{t('properties.inputs.lookupMatchField')}</option>
                      <option value="all">{t('properties.inputs.lookupMatchAll')}</option>
                    </select>
                    <span className="help">
                      {lk.match === 'group' && (
                        <Trans t={t} i18nKey={spec.steps[lk.step]?.group_by ? 'properties.inputs.lookupHelpGroup' : 'properties.inputs.lookupHelp'}
                          values={{ step: lk.step, group: spec.steps[lk.step]?.group_by, example: 'score < lookup.threshold' }} components={{ b: <b />, code: <code /> }} />
                      )}
                      {lk.match === 'field' && (
                        <Trans t={t} i18nKey="properties.inputs.lookupHelpField" values={{ step: lk.step, on: lk.on || '…', example: 'lookup.discount > 0', ctx: 'ctx.lookup' }}
                          components={{ b: <b />, code: <code /> }} />
                      )}
                      {lk.match === 'all' && (
                        <Trans t={t} i18nKey="properties.inputs.lookupHelpAll" values={{ step: lk.step, ctx: 'ctx.lookup', op: 'join_records' }} components={{ b: <b />, code: <code /> }} />
                      )}
                    </span>
                  </label>
                )}
                {lk?.match === 'field' && (
                  <div className="row">
                    <label className="field" style={{ flex: 1 }}>{t('properties.inputs.lookupOn')}
                      <input value={lk.on} placeholder="customer_id" onChange={(e) => setLookup({ on: e.target.value.trim() })} />
                    </label>
                    <label className="field" style={{ flex: 1 }}>{t('properties.inputs.lookupKeyField')}
                      <input value={lk.key_field} placeholder={t('properties.inputs.lookupKeyFieldEmpty')} onChange={(e) => setLookup({ key_field: e.target.value.trim() })} />
                    </label>
                  </div>
                )}
                <label className="field">{t('properties.inputs.context')}
                  <div className="row">
                    <select value={step.context?.from || ''} onChange={(e) => set({ context: e.target.value ? { from: e.target.value, window: step.context?.window || 1 } : undefined })}>
                      <option value="">{t('properties.inputs.contextNone')}</option>
                      {upstream.map((u) => <option key={u}>{u}</option>)}
                    </select>
                    {step.context?.from && <input type="number" min={1} max={5} value={step.context.window || 1} style={{ width: 60 }} onChange={(e) => set({ context: { ...step.context, window: Number(e.target.value) } })} />}
                  </div>
                </label>
                {shape === 'aggregate' && (
                  <label className="field">{t('properties.inputs.groupBy')}
                    <input value={step.group_by || ''} placeholder="category" onChange={(e) => set({ group_by: e.target.value.trim() || undefined })} />
                    <span className="help">{parallel ? t('properties.inputs.groupByHelpParallel') : t('properties.inputs.groupByHelp')}</span>
                  </label>
                )}
                {shape === 'aggregate' && parallel && (
                  <label className="field">{t('properties.inputs.sliceSize')}
                    <input type="number" min={0} value={step.part_size ?? ''} placeholder="1000"
                      onChange={(e) => set({ part_size: e.target.value === '' ? undefined : Math.max(0, Math.round(Number(e.target.value))) })} />
                    <span className="help">{t('properties.inputs.sliceHelp')}</span>
                  </label>
                )}
                {shape === 'merge' && (
                  <label className="field">{t('properties.inputs.mergeOf')}
                    <select value={step.group_of || ''} onChange={(e) => set({ group_of: e.target.value || undefined })}>
                      <option value="">—</option>
                      {splitSteps.map((u) => <option key={u}>{u}</option>)}
                    </select>
                  </label>
                )}
              </>
            )}
            {/* an allow-list: the step's code may open only these with ctx.datasource(name) */}
            <div className="field">
              <span>{t('properties.inputs.uses')} <span className="muted">(ctx.datasource)</span></span>
              <MultiPick value={step.uses || []} options={datasources.map((d) => d.name)} disabled={readOnly}
                placeholder={datasources.length ? t('properties.inputs.usesSearch') : t('properties.inputs.usesNone')} onChange={(uses) => set({ uses })} />
              <span className="help">{t('properties.inputs.usesHelp')}</span>
            </div>
          </>
        )}

        {tab === 'params' && (
          <>
            {meta?.params && Object.keys(meta.params).filter((k) => !k.startsWith('_')).map((k) => (
              <label key={k} className="field">{k}{meta.params[k].description ? ` — ${meta.params[k].description}` : ''}
                {k === 'datasource' && datasources.length ? (
                  <SearchSelect value={step.params?.datasource ?? ''} emptyLabel="—" options={datasources.map((d) => ({ value: d.name, label: d.name, hint: d.type }))} onChange={(v) => setParam('datasource', v)} />
                ) : <ParamInput name={k} schema={meta.params[k]} value={step.params?.[k]} onChange={(v) => setParam(k, v)} />}
              </label>
            ))}
            <label className="field">{t('properties.params.allJson', { example: PARAMS_EXAMPLE })}
              <JsonField value={step.params || {}} onChange={(v) => set({ params: v || {} })} rows={6} />
            </label>
          </>
        )}

        {tab === 'execution' && (
          <>
            {shape === 'source' && <p className="muted small">{t('properties.execution.sourceParallel')}</p>}
            <label className="field">{t('properties.execution.strategy')}
              <select value={strategy} onChange={(e) => set({ strategy: e.target.value })}>
                <option value="ray_tasks">{t('properties.execution.rayTasks')}</option>
                <option value="ray_actors">{t('properties.execution.rayActors')}</option>
                <option value="local">{t('properties.execution.local')}</option>
              </select>
            </label>
            {/* only the fields the strategy uses: replicas for actors, max in flight for tasks and local, no CPUs/GPUs for local */}
            <div className="grid2" style={{ gap: 8 }}>
              {strategy === 'ray_actors' && <label className="field">{t('properties.execution.replicas')}<input type="number" min={1} value={step.replicas ?? ''} placeholder="1" onChange={(e) => set({ replicas: num(e.target.value) })} /></label>}
              <label className="field">{t('properties.execution.batchSize')}<input type="number" min={1} value={step.batch_size ?? ''} placeholder="8" onChange={(e) => set({ batch_size: num(e.target.value) })} /></label>
              {strategy !== 'ray_actors' && <label className="field">{t('properties.execution.maxInFlight')}<input type="number" min={1} value={step.max_in_flight ?? ''} placeholder="16" onChange={(e) => set({ max_in_flight: num(e.target.value) })} /></label>}
              <label className="field">{t('properties.execution.maxAttempts')}<input type="number" min={1} value={step.max_attempts ?? ''} placeholder="3" onChange={(e) => set({ max_attempts: num(e.target.value) })} /></label>
              {strategy !== 'local' && <label className="field">{t('properties.execution.cpus')}<input type="number" step="0.25" value={res.num_cpus ?? ''} placeholder={String(meta?.resources?.num_cpus ?? 1)} onChange={(e) => set({ resources: { ...res, num_cpus: num(e.target.value) } })} /></label>}
              {strategy !== 'local' && <label className="field">{t('properties.execution.gpus')}<input type="number" step="0.25" value={res.num_gpus ?? ''} placeholder={String(meta?.resources?.num_gpus ?? 0)} onChange={(e) => set({ resources: { ...res, num_gpus: num(e.target.value) } })} /></label>}
              {strategy !== 'local' && <label className="field" title={t('properties.execution.gpuMemoryHint')}>{t('properties.execution.gpuMemory')}<input type="number" min="0" step="1" value={res.gpu_memory_gb ?? ''} placeholder={String(meta?.resources?.gpu_memory_gb ?? '')} onChange={(e) => set({ resources: { ...res, gpu_memory_gb: num(e.target.value) } })} /></label>}
            </div>
            {strategy === 'local' && <p className="muted small">{t('properties.execution.localHelp')}</p>}
            <label className="field">{t('properties.execution.cache')}
              <select value={step.cache === undefined ? '' : String(step.cache)} onChange={(e) => set({ cache: e.target.value === '' ? undefined : e.target.value === 'true' })}>
                <option value="">{meta?.deterministic === false ? t('properties.execution.cacheDefaultOff') : t('properties.execution.cacheDefaultOn')}</option>
                <option value="true">{t('properties.execution.on')}</option>
                <option value="false">{t('properties.execution.off')}</option>
              </select>
            </label>
            {strategy !== 'local' && <p className="muted small">{t('properties.execution.clusterNote')}</p>}
          </>
        )}

        {tab === 'checks' && (
          <>
            <p className="small muted">{t('checks.stepHelp')}</p>
            <ChecksEditor value={step.checks || []} readOnly={readOnly} context={{ spec, step: id }} onChange={(list) => set({ checks: list.length ? list : undefined })} />
          </>
        )}
        {tab === 'output' && (
          <>
            {!['source', 'sink'].includes(shape) && (
              <label className="field">
                <span><input type="checkbox" checked={Boolean(out)} disabled={readOnly} onChange={(e) => (e.target.checked ? setOutput({}) : set({ output: undefined }))} /> {t('properties.output.folder')}</span>
                <span className="help">{t('properties.output.folderHelp')}</span>
              </label>
            )}
            {out && !['source', 'sink'].includes(shape) && (
              <div className="row" style={{ gap: 6, marginBottom: 8 }}>
                <input style={{ width: 90 }} value={out.backend || ''} disabled={readOnly} aria-label={t('properties.output.backend')} onChange={(e) => setOutput({ backend: e.target.value.trim() })} />
                <input style={{ flex: 1 }} value={out.path || ''} disabled={readOnly} placeholder={t('properties.output.pathPlaceholder')} aria-label={t('properties.output.path')} onChange={(e) => setOutput({ path: e.target.value.trim() })} />
                {!readOnly && <button type="button" onClick={() => setPickOutput(true)}>{t('properties.output.browse')}</button>}
              </div>
            )}
            {pickOutput && (
              <FolderPicker backend={out?.backend || 'warm'} start={out?.path || ''} onClose={() => setPickOutput(false)}
                onPick={(path, backend) => { setOutput({ path, backend }); setPickOutput(false); }} />
            )}
            {out && !['source', 'sink'].includes(shape)
              ? <p className="small muted"><Trans t={t} i18nKey="properties.output.whereFolder" values={{ path: `${out.backend || '?'}:${(out.path || '?').replace(/^\/+|\/+$/g, '')}/<run>/<key>${meta?.output_ext && meta.output_ext !== 'same' ? meta.output_ext : ''}` }} components={{ code: <code /> }} /></p>
              : <p className="small muted"><Trans t={t} i18nKey="properties.output.where" values={{ path: `${workStorage}/runs/<run>/${id}/<key>${meta?.output_ext && meta.output_ext !== 'same' ? meta.output_ext : ''}` }} components={{ code: <code /> }} /></p>}
            <label className="field">{t('properties.output.export')}
              <input value={exp?.dataset ?? exp?.asset ?? ''} placeholder={t('properties.output.exportPlaceholder')} onChange={(e) => setExport(e.target.value.trim())} />
              <span className="help">{t('properties.output.exportHelp')}{(exp?.dataset ?? exp?.asset) && <> <Link to={`/datasets/asset:${exp.dataset ?? exp.asset}`}>{t('properties.output.openDataset')}</Link></>}</span>
            </label>
          </>
        )}
      </fieldset>
    </aside>
  );
}

import { Fragment, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { dialog, IconButton, Modal } from '../components.jsx';
import { coerce, folderBackend, paramList, ParamInput } from './params.jsx';

/** The parameters a person sets: names starting with "_" are internal. */
const visibleParams = (spec) => paramList(spec).filter((r) => !r.name.startsWith('_'));

/**
 * Run a flow: the working copy (`spec`, the default) or its latest published version; its parameters as a form (one
 * field per parameter, typed and checked), presets (named sets of values saved on the flow), a sample, a step to
 * recompute from.
 */
export default function RunDialog({ spec: draftSpec, flow, opsByName, canEdit, onPresets, onRun, onClose }) {
  const { t } = useTranslation('editor');
  const published = flow?.latest?.spec ? flow.latest_version : 0;
  const [target, setTarget] = useState('draft'); // 'draft' | 'published'
  const spec = target === 'published' ? flow.latest.spec : draftSpec;
  const rows = visibleParams(spec);
  const [values, setValues] = useState(() => Object.fromEntries(rows.map((r) => [r.name, r.value])));
  const [preset, setPreset] = useState('');
  const [sample, setSample] = useState('');
  const [startFrom, setStartFrom] = useState('');
  const [noCache, setNoCache] = useState(false);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const presets = flow?.param_presets || [];

  /** The form's values as typed parameters, or null (with the field errors shown). */
  const collect = () => {
    const out = {};
    const bad = {};
    for (const r of rows) {
      try { out[r.name] = coerce(r.type, values[r.name]); } catch (e) { bad[r.name] = e.message; }
    }
    setErrors(bad);
    return Object.keys(bad).length ? null : out;
  };
  /** Another copy of the flow: its parameters, keeping what was typed for those it shares. */
  const pickTarget = (next) => {
    setTarget(next);
    const nextRows = visibleParams(next === 'published' ? flow.latest.spec : draftSpec);
    setValues((old) => Object.fromEntries(nextRows.map((r) => [r.name, r.name in old ? old[r.name] : r.value])));
    if (startFrom && !((next === 'published' ? flow.latest.spec : draftSpec).steps || {})[startFrom]) setStartFrom('');
    setErrors({});
  };
  const pick = (name) => {
    setPreset(name);
    const p = presets.find((x) => x.name === name);
    setValues(Object.fromEntries(rows.map((r) => [r.name, p && r.name in p.params ? p.params[r.name] : r.value])));
    setErrors({});
  };
  const savePresets = async (list) => {
    const f = await api(`/flows/${flow._id}`, { method: 'PUT', body: { param_presets: list } });
    onPresets?.(f.param_presets || []);
  };
  const savePreset = async () => {
    const params = collect();
    if (!params) return;
    const name = await dialog.prompt({ title: t('runDialog.savePreset.title'), label: t('runDialog.savePreset.label'), value: preset || '', message: t('runDialog.savePreset.message') });
    if (!name?.trim()) return;
    try {
      await savePresets([...presets.filter((p) => p.name !== name.trim()), { name: name.trim(), params }]);
      setPreset(name.trim());
    } catch (e) { setError(e.message); }
  };
  const deletePreset = async () => {
    if (!(await dialog.confirm({ title: t('runDialog.deletePresetDialog.title'), danger: true, confirmLabel: t('runDialog.deletePresetDialog.confirm'), message: t('runDialog.deletePresetDialog.message', { name: preset }) }))) return;
    try {
      await savePresets(presets.filter((p) => p.name !== preset));
      setPreset('');
    } catch (e) { setError(e.message); }
  };
  const go = async () => {
    setError('');
    const params = collect();
    if (!params) return;
    try {
      await onRun({ ...(target === 'published' ? { version: published } : { draft: true }), params, sample_limit: sample ? Number(sample) : undefined, start_from: startFrom || undefined, no_cache: noCache || undefined });
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <Modal medium keepOpen title={target === 'published' ? t('runDialog.title', { version: published }) : t('runDialog.titleWorkingCopy')} onClose={onClose}
      footer={<><button onClick={onClose}>{t('cancel')}</button><button className="primary" onClick={go}>{t('runDialog.run')}</button></>}>
      {/* one grid: labels on the left, every control starting at the same edge on the right */}
      <div className="form-grid">
        {published > 0 && (
          <>
            <div className="form-label"><strong>{t('runDialog.what')}</strong></div>
            <div className="form-control">
              <select value={target} onChange={(e) => pickTarget(e.target.value)} style={{ width: '100%' }}>
                <option value="draft">{t('runDialog.whatWorkingCopy')}</option>
                <option value="published">{t('runDialog.whatPublished', { version: published })}</option>
              </select>
            </div>
            <div className="form-rule" />
          </>
        )}
        {rows.length > 0 && (
          <>
            <div className="form-label"><strong>{t('runDialog.parameters')}</strong></div>
            <div className="form-control preset-line">
              <select className="preset-select" value={preset} disabled={!presets.length} onChange={(e) => pick(e.target.value)}
                title={preset ? t('runDialog.presetTip', { name: preset }) : presets.length ? t('runDialog.presetPickTip') : t('runDialog.noPresetsTip')}>
                <option value="">{presets.length ? t('runDialog.presetDefaults') : t('runDialog.noPresets')}</option>
                {presets.map((p) => <option key={p.name} value={p.name}>{t('runDialog.presetOption', { name: p.name })}</option>)}
              </select>
              {/* the delete slot is always there, so nothing shifts when a preset is picked */}
              {canEdit && (preset
                ? <IconButton icon="trash" danger side="bottom" label={t('runDialog.deletePreset')} tip={t('runDialog.deletePresetTip')} onClick={deletePreset} />
                : <span className="icon-slot" aria-hidden="true" />)}
              {canEdit && flow && <button className="small" onClick={savePreset}>{t('runDialog.saveAsPreset')}</button>}
            </div>
            {rows.map((r) => (
              <Fragment key={r.name}>
                <div className="form-label"><span className="mono">{r.name}</span><span className="muted small">{r.type}</span></div>
                <div className="form-control">
                  <ParamInput row={r} value={values[r.name]} backend={r.type === 'folder' ? folderBackend(spec, r, opsByName).backend : undefined} onChange={(v) => { setValues((x) => ({ ...x, [r.name]: v })); setPreset(''); }} />
                  {r.description && <div className="help">{r.description}</div>}
                  {errors[r.name] && <div className="error small">{errors[r.name]}</div>}
                </div>
              </Fragment>
            ))}
            <div className="form-label" />
            <div className="form-control small muted"><Trans t={t} i18nKey="runDialog.paramsHelp" values={{ example: '${params.name}' }} components={{ code: <code /> }} /></div>
            <div className="form-rule" />
          </>
        )}
        {!rows.length && (
          <>
            <div className="form-label"><strong>{t('runDialog.parameters')}</strong></div>
            <div className="form-control small muted">{t('runDialog.noParams')}</div>
            <div className="form-rule" />
          </>
        )}
        <div className="form-label">{t('runDialog.sample')}</div>
        <div className="form-control row" style={{ flexWrap: 'nowrap' }}>
          <input type="number" min={1} value={sample} placeholder={t('runDialog.samplePlaceholder')} style={{ width: 110 }} onChange={(e) => setSample(e.target.value)} />
          <span className="small muted">{t('runDialog.sampleHelp')}</span>
        </div>
        <div className="form-label">{t('runDialog.recomputeFrom')}</div>
        <div className="form-control">
          <select value={startFrom} onChange={(e) => setStartFrom(e.target.value)} style={{ width: '100%' }}>
            <option value="">{t('runDialog.reuseUnchanged')}</option>
            {Object.keys(spec.steps || {}).map((s) => <option key={s} value={s}>{t('runDialog.fromStep', { step: s })}</option>)}
          </select>
        </div>
        <div className="form-label">{t('runDialog.cache')}</div>
        <div className="form-control">
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={noCache} onChange={(e) => setNoCache(e.target.checked)} /> {t('runDialog.noCache')}</label>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}

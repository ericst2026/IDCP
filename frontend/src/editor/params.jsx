import { useEffect, useState } from 'react';
import i18next from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { api, enc } from '../api.js';
import { Modal } from '../components.jsx';

/**
 * Run parameters. A flow keeps `params` (name -> default value; steps use ${params.name}) and, optionally,
 * `param_info` (name -> {type, description, backend}) so the run dialog can show a form instead of JSON.
 */
export const PARAM_TYPES = ['text', 'number', 'boolean', 'folder', 'json']; // labels: editor params.types.<type>

const PARAMS_EXAMPLE = '${params.name}';
const tr = (key, opts) => i18next.t(key, { ns: 'editor', ...opts });

const inferType = (v) => (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : typeof v === 'string' ? 'text' : 'json');

/** The flow's parameters as rows: [{name, value, type, description, backend}]. */
export function paramList(spec) {
  const info = spec?.param_info || {};
  return Object.entries(spec?.params || {}).map(([name, value]) => ({
    name, value, type: info[name]?.type || inferType(value), description: info[name]?.description || '', backend: info[name]?.backend || 'cold',
  }));
}

/**
 * The storage of a folder parameter is the `backend` parameter of the steps that use it (the value is only a path):
 * the steps whose parameters use ${params.<name>} and have a fixed `backend` (their own or their operator's).
 * Returns {steps, backend}: backend is the first such step's, else the parameter's own (param_info).
 */
export function folderBackend(spec, row, opsByName = {}) {
  const ref = `\${params.${row.name}}`;
  const steps = [];
  let backend = '';
  for (const [sid, s] of Object.entries(spec?.steps || {})) {
    const ps = s.params || {};
    if (!Object.entries(ps).some(([k, v]) => k !== 'backend' && typeof v === 'string' && v.includes(ref))) continue;
    const opParam = opsByName[String(s.operator || '').split('@')[0]]?.latest?.params?.backend;
    if (!('backend' in ps) && !opParam) continue;
    const b = 'backend' in ps ? ps.backend : opParam?.default;
    if (typeof b === 'string' && b.includes('${')) continue; // set from another parameter: leave it alone
    steps.push(sid);
    backend ||= b || '';
  }
  return { steps, backend: backend || row.backend || 'cold' };
}

/** Rows back to {params, param_info} for the flow. */
export function toSpec(rows) {
  const params = {};
  const info = {};
  for (const r of rows) {
    if (!r.name) continue;
    params[r.name] = r.value;
    info[r.name] = { type: r.type, ...(r.description ? { description: r.description } : {}), ...(r.type === 'folder' ? { backend: r.backend || 'cold' } : {}) };
  }
  return { params, param_info: info };
}

/** What a typed field holds -> the parameter's value; throws a message for the person. */
export function coerce(type, raw) {
  if (type === 'number') {
    if (raw === '' || raw === null || raw === undefined) throw new Error(tr('params.errors.enterNumber'));
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(tr('params.errors.notNumber'));
    return n;
  }
  if (type === 'boolean') return Boolean(raw);
  if (type === 'json') {
    if (typeof raw !== 'string') return raw;
    try { return JSON.parse(raw || 'null'); } catch { throw new Error(tr('params.errors.notJson')); }
  }
  return String(raw ?? '');
}

/** The text a field shows for a value. */
export const fieldText = (type, v) => (type === 'json' ? (typeof v === 'string' ? v : JSON.stringify(v ?? null)) : v ?? '');

/**
 * One parameter's input: a field by type; a folder gets a Browse button. A folder browses `backend` (default: the
 * parameter's own); with onBackend(backend, path) the picker may switch storage (else the storage is fixed).
 */
export function ParamInput({ row, value, onChange, disabled, backend = row.backend || 'cold', onBackend }) {
  const { t } = useTranslation('editor');
  const [picking, setPicking] = useState(false);
  if (row.type === 'boolean') {
    return <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {value ? t('params.true') : t('params.false')}</label>;
  }
  return (
    <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
      <input value={fieldText(row.type, value)} disabled={disabled} style={{ flex: 1, minWidth: 0 }} inputMode={row.type === 'number' ? 'decimal' : undefined}
        className={row.type === 'json' ? 'mono' : undefined} onChange={(e) => onChange(e.target.value)}
        placeholder={row.type === 'folder' ? t('params.folderPlaceholder', { backend }) : undefined} />
      {row.type === 'folder' && !disabled && <button type="button" className="small" onClick={() => setPicking(true)}>{t('params.browse')}</button>}
      {picking && <FolderPicker backend={backend} fixed={!onBackend} start={String(value || '')} onClose={() => setPicking(false)}
        onPick={(p, b) => { if (onBackend && b !== backend) onBackend(b, p); else onChange(p); setPicking(false); }} />}
    </span>
  );
}

/**
 * Choose a folder of a storage backend: onPick(path inside the backend, e.g. nemotron/Math, backend). `fixed`: the
 * backend cannot be switched (nothing would use the other one).
 */
export function FolderPicker({ backend: initialBackend, fixed, start = '', onPick, onClose }) {
  const { t } = useTranslation('editor');
  const [backend, setBackend] = useState(initialBackend);
  const [backends, setBackends] = useState([]);
  const [path, setPath] = useState(start.replace(/^\/+|\/+$/g, ''));
  const [listing, setListing] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { if (!fixed) api('/storage').then((b) => setBackends(b.map((x) => x.name))).catch(() => {}); }, [fixed]);
  useEffect(() => {
    setError('');
    setListing(null);
    api(`/storage/${enc(backend)}/browse`, { query: { prefix: path } }).then(setListing).catch((e) => setError(e.message));
  }, [backend, path]);
  const dirs = (listing?.dirs || []).map((u) => u.replace(/^idfp:\/\/[^/]+\/?/, '')).sort();
  const parts = path ? path.split('/') : [];
  return (
    <Modal medium title={t('folderPicker.title')} onClose={onClose}
      footer={<><button onClick={onClose}>{t('cancel')}</button><button className="primary" onClick={() => onPick(path, backend)}>{path ? t('folderPicker.usePath', { path }) : t('folderPicker.useTop')}</button></>}>
      <div className="row" style={{ marginBottom: 8 }}>
        {!fixed && (
          <select value={backend} onChange={(e) => { setBackend(e.target.value); setPath(''); }}>
            {[...new Set([backend, ...backends])].map((b) => <option key={b}>{b}</option>)}
          </select>
        )}
        <span className="small">
          <button type="button" className="link" onClick={() => setPath('')}>{backend}</button>
          {parts.map((p, i) => <span key={i}> / <button type="button" className="link" onClick={() => setPath(parts.slice(0, i + 1).join('/'))}>{p}</button></span>)}
        </span>
      </div>
      {error && <p className="error small">{error}</p>}
      {!listing && !error && <p className="muted small">{t('loading')}</p>}
      {listing && (
        <div className="folder-list">
          {!dirs.length && <p className="muted small">{listing.files?.length ? t('folderPicker.noFoldersFiles', { count: listing.files.length }) : t('folderPicker.noFolders')}</p>}
          {dirs.map((d) => (
            <button type="button" key={d} className="folder-item" onClick={() => setPath(d)}>📁 {d.split('/').pop()}</button>
          ))}
          {listing.files?.length > 0 && dirs.length > 0 && <p className="muted small">{t('folderPicker.files', { count: listing.files.length })}</p>}
        </div>
      )}
    </Modal>
  );
}

/** Flow settings: the run parameters as a table (name, type, default, description); writes params + param_info. */
export function ParamTable({ spec, onSpec, readOnly, opsByName }) {
  const { t } = useTranslation('editor');
  const [rows, setRows] = useState(() => paramList(spec));
  const [bad, setBad] = useState('');
  // the flow changed elsewhere (YAML, another version opened): show its parameters, unless they are what we wrote
  const key = JSON.stringify([spec.params || {}, spec.param_info || {}]);
  useEffect(() => {
    const mine = toSpec(rows.filter((r) => r.name));
    if (JSON.stringify([mine.params, mine.param_info]) !== key) setRows(paramList(spec));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // stepsPatch: {step id: new backend} for the steps that read a folder parameter (its storage was switched)
  const push = (next, stepsPatch) => {
    setRows(next);
    const names = next.map((r) => r.name.trim()).filter(Boolean);
    if (new Set(names).size !== names.length) { setBad(t('params.errors.duplicate')); return; }
    if (next.some((r) => r.name && !/^[A-Za-z_][\w]*$/.test(r.name))) { setBad(t('params.errors.badName', { example: PARAMS_EXAMPLE })); return; }
    const out = [];
    for (const r of next) {
      if (!r.name) continue;
      try { out.push({ ...r, value: coerce(r.type, r.value) }); } catch (e) { setBad(`${r.name}: ${e.message}`); return; }
    }
    setBad('');
    const steps = stepsPatch ? { ...spec.steps } : spec.steps;
    for (const [sid, backend] of Object.entries(stepsPatch || {})) steps[sid] = { ...steps[sid], params: { ...(steps[sid].params || {}), backend } };
    onSpec({ ...spec, steps, ...toSpec(out) });
  };
  const set = (i, patch, stepsPatch) => push(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)), stepsPatch);
  /** A folder parameter's input: browses the storage of the steps using it; switching it sets their `backend` too. */
  const input = (r, i) => {
    if (r.type !== 'folder') return <ParamInput row={r} value={r.value} disabled={readOnly} onChange={(v) => set(i, { value: v })} />;
    const fb = folderBackend(spec, r, opsByName);
    return <ParamInput row={r} value={r.value} disabled={readOnly} backend={fb.backend} onChange={(v) => set(i, { value: v })}
      onBackend={fb.steps.length ? (b, p) => set(i, { value: p, backend: b }, Object.fromEntries(fb.steps.map((sid) => [sid, b]))) : undefined} />;
  };
  return (
    <div className="field">
      <span><Trans t={t} i18nKey="params.table" values={{ example: PARAMS_EXAMPLE }} components={{ code: <code /> }} /></span>
      <table className="param-table"><tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td>
              <input value={r.name} disabled={readOnly} placeholder={t('params.namePlaceholder')} onChange={(e) => set(i, { name: e.target.value.trim() })} />
              <select value={r.type} disabled={readOnly} onChange={(e) => set(i, { type: e.target.value, value: e.target.value === 'boolean' ? false : e.target.value === 'number' ? 0 : '' })}>
                {PARAM_TYPES.map((k) => <option key={k} value={k}>{t(`params.types.${k}`)}</option>)}
              </select>
            </td>
            <td>
              {input(r, i)}
              <input value={r.description} disabled={readOnly} placeholder={t('params.descriptionPlaceholder')} className="small" onChange={(e) => set(i, { description: e.target.value })} />
            </td>
            <td>{!readOnly && <button type="button" className="icon-btn icon-danger" title={t('params.remove')} aria-label={t('params.removeLabel')} onClick={() => push(rows.filter((_, j) => j !== i))}>×</button>}</td>
          </tr>
        ))}
      </tbody></table>
      {!readOnly && <button type="button" className="small" onClick={() => setRows([...rows, { name: '', value: '', type: 'text', description: '', backend: 'cold' }])}>{t('params.add')}</button>}
      {bad && <span className="error small">{bad}</span>}
    </div>
  );
}

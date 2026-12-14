// Content search (plans/metadata-and-search.md, sections 3 to 6): searching the rows and texts inside datasets.
//   ContentTab:   a dataset's Search tab: the Searchable content switch (an estimate first), the Search index panel
//                 (state, last indexed, documents, size, languages, columns, indexing runs) and "Search in this dataset".
//   ContentsTab:  the Search page's Contents tab: one, several or all searchable datasets this person may search.
// Hits are rows (with their values), or passages of long texts (linked to their row) and of files (with the page).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, downloadFile, fmtBytes, fmtTime } from './api.js';
import { useAuth } from './auth.jsx';
import { Badge, dialog, Modal, useAsync, usePoll } from './components.jsx';
import { Marked } from './pages/Search.jsx';

const enc = encodeURIComponent;
const PAGE = 20;
const STATE_BADGE = { ready: 'up', building: 'warn', failed: 'down' };
const JOB_BADGE = { done: 'up', failed: 'down', cancelled: 'gone', queued: 'warn', starting: 'warn', running: 'running', finishing: 'running' };
const RANGE_TYPES = ['number', 'integer', 'date'];

/** A dataset's Search tab. */
export function ContentTab({ x }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const info = useAsync(() => api(`/datasets/${enc(x.urn)}/content`), [x.urn]);
  const [setup, setSetup] = useState(null); // the estimate dialog: {turnOn}
  const [error, setError] = useState('');
  const c = info.data;
  const busy = Boolean(c?.jobs?.some((j) => ['queued', 'starting', 'running', 'finishing'].includes(j.status)));
  usePoll(() => { if (busy) info.reload(); }, 3000, busy, [busy]);
  if (info.error) return <p className="error">{info.error.message}</p>;
  if (!c) return <p className="muted">{t('common:loading')}</p>;
  const off = async () => {
    if (!(await dialog.confirm({ title: t('content.off.title'), message: t('content.off.message', { name: x.name }), confirmLabel: t('content.off.confirm'), danger: true }))) return;
    setError('');
    try { await api(`/datasets/${enc(x.urn)}/content`, { method: 'PUT', body: { enabled: false } }); info.reload(); } catch (e) { setError(e.message); }
  };
  const reindex = async () => {
    setError('');
    try { await api(`/datasets/${enc(x.urn)}/content/reindex`, { method: 'POST' }); info.reload(); } catch (e) { setError(e.message); }
  };
  const st = c.state;
  return (
    <div>
      <div className="card">
        <div className="row section-head">
          <h3 style={{ margin: 0 }}>{t('content.title')}</h3>
          {c.enabled ? <Badge s="up">{t('content.on')}</Badge> : <Badge s="gone">{t('content.offLabel')}</Badge>}
          <span className="spacer" />
          {c.may_manage && !c.unsupported && c.configured && (c.enabled
            ? <>
              <button className="small" onClick={() => setSetup({ turnOn: false })}>{t('content.change')}</button>
              <button className="small" disabled={busy} onClick={reindex}>{t('content.reindex')}</button>
              <button className="small danger" onClick={off}>{t('content.turnOff')}</button>
            </>
            : <button className="primary small" onClick={() => setSetup({ turnOn: true })}>{t('content.turnOn')}</button>)}
        </div>
        <p className="small muted">{t('content.intro')}</p>
        {!c.configured && <p className="inline-result bad small">{t('content.notConfigured')}</p>}
        {c.unsupported && <p className="small muted">{c.unsupported}</p>}
        {!c.enabled && c.configured && !c.unsupported && !c.may_manage && <p className="small muted">{t('content.askOwner')}</p>}
        {error && <p className="error small">{error}</p>}
        {c.enabled && <IndexPanel c={c} st={st} nameOf={nameOf} />}
      </div>
      {c.enabled && (c.may_search ? <DatasetSearch x={x} c={c} /> : <p className="card small muted">{t('content.notAllowed')}</p>)}
      {setup && <SetupDialog x={x} c={c} turnOn={setup.turnOn} onClose={() => setSetup(null)} onDone={() => { setSetup(null); info.reload(); }} />}
    </div>
  );
}

/** The Search index panel: state, last indexed, documents, size, languages, columns, how it is kept current, the runs. */
function IndexPanel({ c, st, nameOf }) {
  const { t } = useTranslation('data');
  const status = c.jobs.find((j) => ['queued', 'starting', 'running', 'finishing'].includes(j.status))?.status;
  const state = status ? (status === 'queued' ? 'queued' : 'indexing') : st?.status || 'building';
  const langs = Object.entries(st?.languages || {}).filter(([l]) => l !== '-').sort((a, b) => b[1] - a[1]);
  const picked = c.columns.filter((col) => col.chosen).map((col) => col.name);
  return (
    <>
      <h4 style={{ marginBottom: 6 }}>{t('content.index.title')}</h4>
      <table className="kv small"><tbody>
        <tr><td>{t('content.index.state')}</td><td>
          <Badge s={STATE_BADGE[state] || 'warn'}>{t(`content.states.${state}`, { defaultValue: state })}</Badge>
          {st?.error && <div className="error">{String(st.error).slice(0, 400)}</div>}
        </td></tr>
        <tr><td>{t('content.index.last')}</td><td>{st?.last_indexed_at ? fmtTime(st.last_indexed_at) : t('content.index.never')}</td></tr>
        <tr><td>{t('content.index.docs')}</td><td>{st?.docs ?? 0} · {fmtBytes(st?.bytes || 0)} <span className="muted">({t('content.index.limit', { size: fmtBytes(c.max_index_bytes) })})</span>
          {st?.skipped > 0 && <div className="muted">{t('content.index.skipped', { count: st.skipped })}{st.skipped_examples?.length ? `: ${st.skipped_examples.slice(0, 3).map((e) => `${e.item} (${e.reason})`).join(' · ')}` : ''}</div>}
        </td></tr>
        <tr><td>{t('content.index.language')}</td><td>
          {c.settings?.language && c.settings.language !== 'auto' ? t('content.index.languageSet', { lang: c.settings.language }) : t('content.index.languageAuto')}
          {langs.length > 0 && <span className="muted"> · {langs.map(([l, n]) => `${l} ${n}`).join(', ')}</span>}
        </td></tr>
        {c.kind !== 'folder' && c.kind !== 'files' && <tr><td>{t('content.index.columns')}</td><td>{picked.length ? picked.join(', ') : '—'}{!c.settings?.columns && <span className="muted"> ({t('content.index.columnsAuto')})</span>}</td></tr>}
        <tr><td>{t('content.index.current')}</td><td>
          {c.kind === 'table' ? (c.updated && c.key ? t('content.index.changesOnly', { column: c.updated }) : t('content.index.everything')) : c.kind === 'asset' ? t('content.index.latestVersion') : t('content.index.files')}
        </td></tr>
        <tr><td>{t('content.index.runs')}</td><td>
          {!c.jobs.length && '—'}
          {c.jobs.slice(0, 5).map((j) => (
            <div key={j._id}>
              <Badge s={JOB_BADGE[j.status] || ''}>{t(`content.jobs.${j.status}`, { defaultValue: j.status })}</Badge>
              {' '}{t(`content.reasons.${j.reason}`, { defaultValue: j.reason })} · {t(`content.modes.${j.mode || 'full'}`, { defaultValue: j.mode })}
              {' '}<span className="muted">{fmtTime(j.created_at)}{j.by && ` · ${nameOf(j.by)}`}</span>
              {j.run_id && <> · <Link to={`/runs/${j.run_id}`}>{j.run_id}</Link></>}
              {j.stats && <span className="muted"> · {t('content.jobs.stats', { docs: j.stats.docs || 0, rows: j.stats.rows || 0, passages: j.stats.passages || 0 })}</span>}
              {j.error && <div className="error">{String(j.error).slice(0, 300)}</div>}
            </div>
          ))}
        </td></tr>
      </tbody></table>
    </>
  );
}

const LANG_NAMES = (t, code) => (code === 'auto' ? t('content.setup.auto') : code);

/** Turning it on (or changing it): the estimate, then the columns, the language and the "updated at" column. */
function SetupDialog({ x, c, turnOn, onClose, onDone }) {
  const { t } = useTranslation('data');
  const [est, setEst] = useState(null);
  const [error, setError] = useState('');
  const [picks, setPicks] = useState(null); // names, or null: the automatic choice
  const [language, setLanguage] = useState(c.settings?.language || 'auto');
  const [updated, setUpdated] = useState(c.updated || '');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api(`/datasets/${enc(x.urn)}/content/estimate`, { method: 'POST' }).then((r) => {
      setEst(r);
      if (Array.isArray(c.settings?.columns)) setPicks(c.settings.columns);
    }).catch((e) => setError(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = est?.columns || [];
  const chosen = (col) => (picks ? picks.includes(col.name) : col.chosen);
  const toggle = (col) => {
    const now = cols.filter((y) => y.type !== 'other' && chosen(y)).map((y) => y.name);
    setPicks(chosen(col) ? now.filter((n) => n !== col.name) : [...now, col.name]);
  };
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await api(`/datasets/${enc(x.urn)}/content`, { method: 'PUT', body: { ...(turnOn && { enabled: true }), columns: picks, language, ...(x.kind === 'table' && { updated: updated || '' }) } });
      onDone();
    } catch (e) { setError(e.message); setSaving(false); }
  };
  const table = x.kind === 'table' || x.kind === 'asset' || (est?.files?.table > 0);
  return (
    <Modal title={turnOn ? t('content.setup.titleOn', { name: x.name }) : t('content.setup.titleChange', { name: x.name })} onClose={onClose} wide
      footer={<>
        <button onClick={onClose}>{t('common:actions.cancel')}</button>
        <button className="primary" disabled={!est || saving} onClick={save}>{turnOn ? t('content.setup.confirmOn') : t('content.setup.confirmChange')}</button>
      </>}>
      {!est && !error && <p className="muted">{t('content.setup.estimating')}</p>}
      {error && <p className="error">{error}</p>}
      {est && (
        <>
          <table className="kv small"><tbody>
            {est.rows != null && <tr><td>{t('content.setup.rows')}</td><td>{Number(est.rows).toLocaleString()}</td></tr>}
            {est.files?.count > 0 && <tr><td>{t('content.setup.files')}</td><td>{t('content.setup.filesLine', { count: est.files.count, size: fmtBytes(est.files.bytes), table: est.files.table || 0, text: est.files.text || 0, pdf: est.files.pdf || 0, other: est.files.other || 0 })}</td></tr>}
            <tr><td>{t('content.setup.size')}</td><td>{t('content.setup.sizeLine', { docs: Number(est.docs || 0).toLocaleString(), size: fmtBytes(est.index_bytes) })}
              {est.over_limit && <div className="error">{t('content.setup.overLimit', { size: fmtBytes(est.max_index_bytes) })}</div>}</td></tr>
            <tr><td>{t('content.setup.time')}</td><td>{t('content.setup.timeLine', { minutes: Math.max(1, Math.round((est.seconds || 0) / 60)) })}</td></tr>
          </tbody></table>
          <p className="small muted">{t('content.setup.estimateHelp')}</p>
          {table && cols.length > 0 && (
            <>
              <h4 style={{ marginBottom: 4 }}>{t('content.setup.columns')}</h4>
              <p className="small muted" style={{ marginTop: 0 }}>{t('content.setup.columnsHelp')}</p>
              <table className="small"><thead><tr><th /><th>{t('content.setup.column')}</th><th>{t('content.setup.type')}</th><th /></tr></thead><tbody>
                {cols.map((col) => (
                  <tr key={col.name}>
                    <td><input type="checkbox" disabled={col.type === 'other'} checked={col.type !== 'other' && chosen(col)} onChange={() => toggle(col)} aria-label={col.name} /></td>
                    <td className="mono">{col.name}</td>
                    <td>{t(`content.types.${col.type}`, { defaultValue: col.type })}{col.long && <span className="muted"> · {t('content.setup.long')}</span>}</td>
                    <td>{col.personal && <Badge s="warn">{t('content.setup.personal')}</Badge>} {col.secret && <Badge s="warn">{t('content.setup.secret')}</Badge>}</td>
                  </tr>
                ))}
              </tbody></table>
              {picks && <button className="small" style={{ marginTop: 6 }} onClick={() => setPicks(null)}>{t('content.setup.automatic')}</button>}
            </>
          )}
          <table className="kv small" style={{ marginTop: 10 }}><tbody>
            <tr><td>{t('content.setup.language')}</td><td>
              <select value={language} onChange={(e) => setLanguage(e.target.value)} style={{ width: 'auto' }}>
                {(c.languages || ['auto']).map((l) => <option key={l} value={l}>{LANG_NAMES(t, l)}</option>)}
              </select>
              <div className="help">{t('content.setup.languageHelp')}</div>
            </td></tr>
            {x.kind === 'table' && (
              <tr><td>{t('content.setup.updated')}</td><td>
                <select value={updated} onChange={(e) => setUpdated(e.target.value)} style={{ width: 'auto' }}>
                  <option value="">{t('content.setup.noUpdated')}</option>
                  {cols.filter((col) => col.type === 'date' || col.type === 'text' || col.type === 'integer' || col.type === 'number').map((col) => <option key={col.name} value={col.name}>{col.name}</option>)}
                </select>
                <div className="help">{t('content.setup.updatedHelp')}</div>
              </td></tr>
            )}
          </tbody></table>
        </>
      )}
    </Modal>
  );
}

/** A filter row per number or date column (from … to …) and the column picker; used on both search screens. */
function SearchControls({ fields, column, onColumn, ranges, onRanges, extra }) {
  const { t } = useTranslation('data');
  const rangeFields = fields.filter((f) => RANGE_TYPES.includes(f.type));
  return (
    <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
      {extra}
      <label className="small">{t('content.search.column')}{' '}
        <select value={column} onChange={(e) => onColumn(e.target.value)} style={{ width: 'auto' }}>
          <option value="">{t('content.search.anyColumn')}</option>
          {fields.filter((f) => f.type === 'text').map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
        </select>
      </label>
      {rangeFields.map((f) => (
        <span key={f.name} className="small">{f.name}{' '}
          <input type={f.type === 'date' ? 'date' : 'number'} value={ranges[f.name]?.gte ?? ''} placeholder={t('content.search.from')} style={{ width: f.type === 'date' ? 140 : 90 }}
            onChange={(e) => onRanges({ ...ranges, [f.name]: { ...ranges[f.name], gte: e.target.value } })} />
          {' – '}
          <input type={f.type === 'date' ? 'date' : 'number'} value={ranges[f.name]?.lte ?? ''} placeholder={t('content.search.to')} style={{ width: f.type === 'date' ? 140 : 90 }}
            onChange={(e) => onRanges({ ...ranges, [f.name]: { ...ranges[f.name], lte: e.target.value } })} />
        </span>
      ))}
    </div>
  );
}

const filtersOf = (ranges) => JSON.stringify(Object.entries(ranges).filter(([, r]) => r && (r.gte || r.lte)).map(([column, r]) => ({ column, ...(r.gte && { gte: r.gte }), ...(r.lte && { lte: r.lte }) })));

/** Search in this dataset: a box, the column and range filters, results with the matched words marked. */
function DatasetSearch({ x, c }) {
  const { t } = useTranslation('data');
  const [q, setQ] = useState('');
  const [column, setColumn] = useState('');
  const [ranges, setRanges] = useState({});
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const [row, setRow] = useState(null);
  const seq = useRef(0);
  const fields = c.state?.fields || [];
  const run = async (from = 0) => {
    const mine = ++seq.current;
    setError('');
    try {
      const r = await api(`/datasets/${enc(x.urn)}/content/search`, { query: { q, column, filters: filtersOf(ranges), from, size: PAGE } });
      if (mine === seq.current) setRes(from ? { ...r, hits: [...(res?.hits || []), ...r.hits] } : r);
    } catch (e) { if (mine === seq.current) setError(e.message); }
  };
  useEffect(() => {
    const timer = setTimeout(() => run(0), 300);
    return () => clearTimeout(timer);
  }, [q, column, JSON.stringify(ranges)]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{t('content.search.title')}</h3>
      <input type="search" className="content-q" value={q} placeholder={t('content.search.placeholder')} onChange={(e) => setQ(e.target.value)} aria-label={t('content.search.title')} />
      <SearchControls fields={fields} column={column} onColumn={setColumn} ranges={ranges} onRanges={setRanges} />
      {error && <p className="error small">{error}</p>}
      {res && <Results res={res} kind={x.kind} system={x.system} onRow={(h) => setRow(h)} onMore={() => run(res.hits.length)} />}
      {row && <RowModal urn={row.urn} row={row.row} name={row.dataset} onClose={() => setRow(null)} />}
    </div>
  );
}

/** A note when content search cannot answer: no search server, not reachable, still indexing. */
function Unavailable({ res }) {
  const { t } = useTranslation('data');
  if (res.building) return <p className="small muted">{t('content.search.building')}</p>;
  if (res.available === false) return <p className="inline-result bad small">{t(`content.search.${res.note === 'not_configured' ? 'notConfigured' : 'unavailable'}`)}</p>;
  return null;
}

function Results({ res, kind, system, onRow, onMore, showDataset = false }) {
  const { t } = useTranslation('data');
  if (res.available === false || res.building) return <Unavailable res={res} />;
  return (
    <div style={{ marginTop: 10 }}>
      <p className="small muted" style={{ marginTop: 0 }}>{t('content.search.found', { count: res.total })}</p>
      {res.hits.map((h) => <Hit key={`${h.urn}|${h.id}`} h={h} kind={kind} system={system} onRow={onRow} showDataset={showDataset} />)}
      {res.hits.length < res.total && <button className="small" onClick={onMore}>{t('content.search.more', { count: res.total - res.hits.length })}</button>}
    </div>
  );
}

/** One hit: a row (its matched columns marked, then its other values) or a passage (its text, its row or file and page). */
function Hit({ h, kind, system, onRow, showDataset }) {
  const { t } = useTranslation('data');
  const matched = new Set(h.highlight?.columns?.map((x) => x.column) || []);
  const download = async () => {
    try { await downloadFile(String(h.uri || '').startsWith('idfp://') ? { uri: h.uri } : { datasource: system, path: h.file }); } catch (e) { await dialog.alert({ title: h.file, message: e.message }); }
  };
  return (
    <div className="content-hit">
      <div className="row" style={{ gap: 6 }}>
        {showDataset && <Link to={`/datasets/${h.urn}?tab=search`}><b>{h.dataset}</b></Link>}
        <Badge s={h.kind === 'row' ? 'c-blue' : 'c-teal'}>{t(`content.hit.${h.kind}`, { defaultValue: h.kind })}</Badge>
        {h.column && <span className="small muted">{t('content.hit.inColumn', { column: h.column, part: h.part })}</span>}
        {h.file && <span className="small"><button className="link small" onClick={download}>{h.file}</button>{h.page != null && <span className="muted"> · {t('content.hit.page', { page: h.page })}</span>}</span>}
        {h.lang && <span className="small muted">{h.lang}</span>}
        <span className="spacer" />
        {h.row && (h.kind === 'passage' || showDataset) && <button className="small" onClick={() => onRow(h)}>{t('content.hit.openRow')}</button>}
      </div>
      {h.kind === 'passage' && <div className="small" style={{ marginTop: 4 }}><Marked text={h.text} /></div>}
      {h.kind === 'row' && (
        <div className="small" style={{ marginTop: 4 }}>
          {h.highlight.columns.map((x) => <div key={x.column}><span className="muted">{x.column}:</span> <Marked text={x.text} /></div>)}
          <div className="muted">{Object.entries(h.values || {}).filter(([k]) => !matched.has(k)).slice(0, 8).map(([k, v]) => `${k}: ${short(v)}`).join(' · ')}</div>
        </div>
      )}
    </div>
  );
}

const short = (v) => { const s = typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 80 ? `${s.slice(0, 80)}…` : s; };

/** A row's values (a passage links to its row). */
function RowModal({ urn, row, name, onClose }) {
  const { t } = useTranslation('data');
  const r = useAsync(() => api(`/datasets/${enc(urn)}/content/row`, { query: { row } }), [urn, row]);
  return (
    <Modal title={t('content.row.title', { name })} onClose={onClose} medium footer={<button onClick={onClose}>{t('common:actions.close')}</button>}>
      {r.error && <p className="error">{r.error.message}</p>}
      {!r.data && !r.error && <p className="muted">{t('common:loading')}</p>}
      {r.data && (
        <table className="kv small"><tbody>
          {Object.entries({ ...(r.data.values || {}), ...(r.data.long || {}) }).map(([k, v]) => <tr key={k}><td className="mono">{k}</td><td style={{ whiteSpace: 'pre-wrap' }}>{typeof v === 'object' ? JSON.stringify(v) : String(v)}{r.data.long?.[k] !== undefined && <span className="muted"> {t('content.row.cut')}</span>}</td></tr>)}
        </tbody></table>
      )}
    </Modal>
  );
}

/** The Search page's Contents tab: pick datasets (one, several, all), one query over them, counts per dataset. */
export function ContentsTab({ q }) {
  const { t } = useTranslation('data');
  const list = useAsync(() => api('/search/content/datasets'));
  const [picked, setPicked] = useState([]); // [] = all
  const [column, setColumn] = useState('');
  const [ranges, setRanges] = useState({});
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const [row, setRow] = useState(null);
  const seq = useRef(0);
  const mine = list.data || [];
  const shown = picked.length ? mine.filter((d) => picked.includes(d.urn)) : mine;
  const fields = Object.values(Object.fromEntries(shown.flatMap((d) => d.fields || []).map((f) => [f.name, f])));
  const run = async (from = 0) => {
    const me = ++seq.current;
    setError('');
    try {
      const r = await api('/search/content', { query: { q, datasets: picked.length ? picked.join(',') : '*', column, filters: filtersOf(ranges), from, size: PAGE } });
      if (me === seq.current) setRes(from ? { ...r, hits: [...(res?.hits || []), ...r.hits] } : r);
    } catch (e) { if (me === seq.current) setError(e.message); }
  };
  useEffect(() => { run(0); }, [q, picked.join(','), column, JSON.stringify(ranges)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (list.error) return <p className="error">{list.error.message}</p>;
  if (!list.data) return <p className="muted">{t('common:loading')}</p>;
  if (!mine.length) return <div className="card"><p style={{ margin: 0 }}>{t('content.contents.none')}</p><p className="small muted" style={{ marginBottom: 0 }}>{t('content.contents.howTo')}</p></div>;
  const toggle = (urn) => setPicked((p) => (p.includes(urn) ? p.filter((u) => u !== urn) : [...p, urn]));
  const counts = new Map((res?.counts || []).map((c) => [c.urn, c.count]));
  return (
    <div className="card">
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="small muted">{t('content.contents.in')}</span>
        <button className={`small ${picked.length ? '' : 'primary'}`} onClick={() => setPicked([])}>{t('content.contents.all', { count: mine.length })}</button>
        {mine.map((d) => (
          <button key={d.urn} className={`small ${picked.includes(d.urn) ? 'primary' : ''}`} onClick={() => toggle(d.urn)} title={d.status !== 'ready' ? t('content.states.building') : ''}>
            {d.name}{counts.has(d.urn) && <span className="tab-count">{counts.get(d.urn)}</span>}
          </button>
        ))}
      </div>
      <SearchControls fields={fields} column={column} onColumn={setColumn} ranges={ranges} onRanges={setRanges} />
      {error && <p className="error small">{error}</p>}
      {res?.left_out?.length > 0 && (
        <p className="small muted">{t('content.contents.leftOut', { names: res.left_out.map((x) => `${x.name} (${t(`content.contents.why.${x.reason}`, { defaultValue: x.reason })})`).join(', ') })}</p>
      )}
      {res && <Results res={res} showDataset onRow={(h) => setRow(h)} onMore={() => run(res.hits.length)} />}
      {row && <RowModal urn={row.urn} row={row.row} name={row.dataset} onClose={() => setRow(null)} />}
    </div>
  );
}

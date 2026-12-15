// Content search (plans/metadata-and-search.md, sections 3 to 6): searching the rows and texts inside datasets.
//   ContentTab:   a dataset's Search tab: the Searchable content switch (an estimate first), the Search index panel
//                 (state, last indexed, documents, size, columns, indexing runs) and "Search in this dataset".
//   ContentsTab:  the Search page's Contents tab: one, several or all searchable datasets this person may search.
// Hits are rows (with their values), or passages of long texts (linked to their row) and of files (with the page).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, downloadFile, fmtBytes, fmtDay, fmtTime } from './api.js';
import { useAuth } from './auth.jsx';
import { Badge, DateInput, dialog, Modal, MultiPick, useAsync, usePoll } from './components.jsx';
import { DataTable, optionsOf } from './DataTable.jsx';
import { Marked } from './pages/Search.jsx';
import { CronField } from './pages/AdminSettings.jsx';
import { offsetLabel } from './tz.js';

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
    <div className="stack">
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
        {c.enabled && <IndexPanel c={c} st={st} nameOf={nameOf} onSaved={info.reload} />}
      </div>
      {c.enabled && (c.may_search ? <DatasetSearch x={x} c={c} /> : <p className="card small muted">{t('content.notAllowed')}</p>)}
      {setup && <SetupDialog x={x} c={c} turnOn={setup.turnOn} onClose={() => setSetup(null)} onDone={() => { setSetup(null); info.reload(); }} />}
    </div>
  );
}

/** The Search index panel: state, last indexed, documents, size, columns, how it is kept current, the runs. */
function IndexPanel({ c, st, nameOf, onSaved }) {
  const { t } = useTranslation('data');
  const [more, setMore] = useState([]); // older runs "Show more" loaded
  const [loading, setLoading] = useState(false);
  const left = Math.max(0, (c.jobs_total || 0) - RUNS_SHOWN - more.length);
  const showMore = async () => {
    setLoading(true);
    try { setMore([...more, ...(await api(`/datasets/${enc(c.urn)}/content/jobs`, { query: { skip: RUNS_SHOWN + more.length, limit: RUNS_PAGE } }))]); } finally { setLoading(false); }
  };
  const status = c.jobs.find((j) => ['queued', 'starting', 'running', 'finishing'].includes(j.status))?.status;
  const state = status ? (status === 'queued' ? 'queued' : 'indexing') : st?.status || 'building';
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
        {c.kind !== 'folder' && c.kind !== 'files' && <tr><td>{t('content.index.columns')}</td><td>{picked.length ? picked.join(', ') : '—'}{!c.settings?.columns && <span className="muted"> ({t('content.index.columnsAuto')})</span>}</td></tr>}
        <tr><td>{t('content.index.current')}</td><td>
          {c.kind === 'table' ? (c.updated && c.key ? t('content.index.changesOnly', { column: c.updated }) : t('content.index.everything')) : c.kind === 'asset' ? t('content.index.latestVersion') : t('content.index.files')}
          {c.kind === 'table' && c.deleted && <div className="small muted">{t('content.index.deletedBy', { column: c.deleted })}</div>}
        </td></tr>
        {c.kind === 'table' && <tr><td>{t('content.schedule.title')}</td><td><IndexSchedule c={c} onSaved={onSaved} /></td></tr>}
        <tr><td>{t('content.index.runs')}</td><td>
          {!c.jobs.length && '—'}
          <div className="stack" style={{ gap: 6 }}>
            {[...c.jobs.slice(0, RUNS_SHOWN), ...more].filter((j, i, all) => all.findIndex((x) => x._id === j._id) === i).map((j) => (
              <div key={j._id}>
                <Badge s={JOB_BADGE[j.status] || ''}>{t(`content.jobs.${j.status}`, { defaultValue: j.status })}</Badge>
                {' '}{t(`content.reasons.${j.reason}`, { defaultValue: j.reason })} · {t(`content.modes.${j.mode || 'full'}`, { defaultValue: j.mode })}
                {' '}<span className="muted">{fmtTime(j.created_at)}{j.by && ` · ${nameOf(j.by)}`}</span>
                {j.run_id && <> · <Link to={`/runs/${j.run_id}`}>{j.run_id}</Link></>}
                {j.stats && <span className="muted"> · {t('content.jobs.stats', { count: j.stats.docs || 0, docs: j.stats.docs || 0, rows: j.stats.rows || 0, passages: j.stats.passages || 0 })}</span>}
                {j.error && <div className="error">{String(j.error).slice(0, 300)}</div>}
              </div>
            ))}
            {left > 0 && <div><button className="small" disabled={loading} onClick={showMore}>{t('content.jobs.more', { count: left })}</button></div>}
          </div>
        </td></tr>
      </tbody></table>
    </>
  );
}

/**
 * The owner's indexing schedule of a table: each time it fires, only the rows changed since the last indexing (by the
 * "updated at" column; removed rows marked by the "deleted" column). Both columns and a key are needed: the rule is
 * shown here, with what is missing.
 */
function IndexSchedule({ c, onSaved }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const s = c.settings?.schedule || {};
  const [edit, setEdit] = useState(null); // {enabled, cron}
  const [error, setError] = useState('');
  const missing = [!c.updated && t('content.schedule.needUpdated'), !c.deleted && t('content.schedule.needDeleted'), !c.key && t('content.schedule.needKey')].filter(Boolean);
  const zone = offsetLabel(localStorage.getItem('idfp.timezone'));
  const save = async (schedule) => {
    setError('');
    try {
      await api(`/datasets/${encodeURIComponent(c.urn)}/content`, { method: 'PUT', body: { schedule } });
      setEdit(null);
      onSaved();
    } catch (e) { setError(e.message); }
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      {edit === null
        ? <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {s.enabled
            ? <span>{t('content.schedule.on', { cron: s.cron, zone })}{s.next_at && <span className="muted"> · {t('content.schedule.next', { time: fmtTime(s.next_at) })}</span>}{s.set_by && <span className="muted"> · {t('content.schedule.setBy', { who: nameOf(s.set_by) })}</span>}</span>
            : <span className="muted">{t('content.schedule.off')}</span>}
          {c.may_manage && !missing.length && <button className="small" onClick={() => setEdit({ enabled: true, cron: s.cron || '0 * * * *' })}>{t('content.schedule.change')}</button>}
          {c.may_manage && s.enabled && <button className="small" onClick={() => save({ enabled: false, cron: s.cron })}>{t('content.schedule.turnOff')}</button>}
        </div>
        : <div>
          <label className="row" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} style={{ width: 'auto' }} />{t('content.schedule.enabled')}</label>
          <CronField value={edit.cron} disabled={!edit.enabled} onChange={(cron) => setEdit({ ...edit, cron })} timezone={localStorage.getItem('idfp.timezone')} next={s.enabled && s.cron === edit.cron ? s.next_at : null} />
          <div className="row" style={{ marginTop: 8 }}><button className="primary small" onClick={() => save(edit)}>{t('common:actions.save')}</button><button className="small" onClick={() => { setEdit(null); setError(''); }}>{t('common:actions.cancel')}</button></div>
        </div>}
      {missing.length > 0 && <div className="inline-result bad small">{t('content.schedule.missing', { list: missing.join(', ') })}</div>}
      {error && <div className="error small">{error}</div>}
      <div className="help">{t('content.schedule.rule')}</div>
    </div>
  );
}

const RUNS_SHOWN = 3; // the latest indexing runs on the panel; "Show more" adds the older ones, 10 at a time
const RUNS_PAGE = 10;

/** Turning it on (or changing it): the estimate, then the columns, the "updated at" and the "deleted" column. */
function SetupDialog({ x, c, turnOn, onClose, onDone }) {
  const { t } = useTranslation('data');
  const [est, setEst] = useState(null);
  const [error, setError] = useState('');
  const [picks, setPicks] = useState(null); // names, or null: the automatic choice
  const [updated, setUpdated] = useState(c.updated || '');
  const [deleted, setDeleted] = useState(c.deleted || '');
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
      await api(`/datasets/${enc(x.urn)}/content`, { method: 'PUT', body: { ...(turnOn && { enabled: true }), columns: picks, ...(x.kind === 'table' && { updated: updated || '', deleted: deleted || '' }) } });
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
              <DataTable id="content-columns" compact rows={cols} rowKey={(col) => col.name} searchPlaceholder={t('content.setup.searchColumns')}
                filters={[
                  { key: 'type', label: t('content.setup.type'), options: optionsOf(cols, (col) => col.type, (v) => t(`content.types.${v}`, { defaultValue: v })), test: (col, v) => col.type === v },
                  { key: 'picked', label: t('content.setup.picked'), options: [{ value: 'yes', label: t('content.setup.pickedYes') }, { value: 'no', label: t('content.setup.pickedNo') }],
                    test: (col, v) => (col.type !== 'other' && chosen(col)) === (v === 'yes') },
                ]}
                columns={[
                  { key: 'pick', label: '', sortable: false, render: (col) => <input type="checkbox" disabled={col.type === 'other'} checked={col.type !== 'other' && chosen(col)} onChange={() => toggle(col)} aria-label={col.name} /> },
                  { key: 'name', label: t('content.setup.column'), className: 'mono' },
                  { key: 'type', label: t('content.setup.type'), render: (col) => <>{t(`content.types.${col.type}`, { defaultValue: col.type })}{col.long && <span className="muted"> · {t('content.setup.long')}</span>}</> },
                  { key: 'flags', label: '', sortable: false, render: (col) => <>{col.personal && <Badge s="warn">{t('content.setup.personal')}</Badge>} {col.secret && <Badge s="warn">{t('content.setup.secret')}</Badge>}</> },
                ]} />
              {picks && <button className="small" style={{ marginTop: 6 }} onClick={() => setPicks(null)}>{t('content.setup.automatic')}</button>}
            </>
          )}
          <table className="kv small" style={{ marginTop: 10 }}><tbody>
            {x.kind === 'table' && (
              <tr><td>{t('content.setup.updated')}</td><td>
                <select value={updated} onChange={(e) => setUpdated(e.target.value)} style={{ width: 'auto' }}>
                  <option value="">{t('content.setup.noUpdated')}</option>
                  {cols.filter((col) => col.type === 'date' || col.type === 'text' || col.type === 'integer' || col.type === 'number').map((col) => <option key={col.name} value={col.name}>{col.name}</option>)}
                </select>
                <div className="help">{t('content.setup.updatedHelp')}</div>
              </td></tr>
            )}
            {x.kind === 'table' && (
              <tr><td>{t('content.setup.deleted')}</td><td>
                <select value={deleted} onChange={(e) => setDeleted(e.target.value)} style={{ width: 'auto' }}>
                  <option value="">{t('content.setup.noDeleted')}</option>
                  {cols.filter((col) => col.type === 'boolean' || col.type === 'integer').map((col) => <option key={col.name} value={col.name}>{col.name}</option>)}
                </select>
                <div className="help">{t('content.setup.deletedHelp')}</div>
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
          {['gte', 'lte'].map((end, i) => {
            const set = (v) => onRanges({ ...ranges, [f.name]: { ...ranges[f.name], [end]: v } });
            return (
              <span key={end}>{i > 0 && ' – '}
                {f.type === 'date'
                  ? <DateInput value={ranges[f.name]?.[end] ?? ''} onChange={set} />
                  : <input type="number" value={ranges[f.name]?.[end] ?? ''} placeholder={t(end === 'gte' ? 'content.search.from' : 'content.search.to')} style={{ width: 90 }} onChange={(e) => set(e.target.value)} />}
              </span>
            );
          })}
        </span>
      ))}
    </div>
  );
}

// one letter alone matches far too much to be useful (one Chinese, Japanese, Korean or Thai character is a word: allowed)
const tooShort = (q) => [...q.trim()].length === 1 && !/[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(q);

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
    if (tooShort(q)) return undefined;
    const timer = setTimeout(() => run(0), 300);
    return () => clearTimeout(timer);
  }, [q, column, JSON.stringify(ranges)]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>{t('content.search.title')}</h3>
      <input type="search" className="content-q" value={q} placeholder={t('content.search.placeholder')} onChange={(e) => setQ(e.target.value)} aria-label={t('content.search.title')} />
      <SearchControls fields={fields} column={column} onColumn={setColumn} ranges={ranges} onRanges={setRanges} />
      {error && <p className="error small">{error}</p>}
      {tooShort(q) && <p className="small muted">{t('content.search.tooShort')}</p>}
      {res && !tooShort(q) && <Results res={res} kind={x.kind} system={x.system} onRow={(h) => setRow(h)} onMore={() => run(res.hits.length)} />}
      {row && <RowModal urn={row.urn} row={row.row} name={row.dataset} onClose={() => setRow(null)} />}
    </div>
  );
}

/** A note when content search cannot answer: no search server, not reachable, still indexing. */
function Unavailable({ res }) {
  const { t } = useTranslation('data');
  if (res.building) return <p className="small muted">{t('content.search.building')}</p>;
  if (res.gone) return <p className="inline-result bad small">{t('content.search.gone')}</p>;
  if (res.available === false) return <p className="inline-result bad small">{t(`content.search.${res.note === 'not_configured' ? 'notConfigured' : 'unavailable'}`)}</p>;
  return null;
}

function Results({ res, kind, system, onRow, onMore, showDataset = false }) {
  const { t } = useTranslation('data');
  if (res.available === false || res.building || res.gone) return <Unavailable res={res} />;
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
      {/* a row: one line (its badge, the matched columns marked, then its other values); a passage: its place, then its text */}
      <div className="row hit-line">
        {showDataset && <Link to={`/datasets/${h.urn}?tab=search`}><b>{h.dataset}</b></Link>}
        <Badge s={h.kind === 'row' ? 'c-blue' : 'c-teal'}>{t(`content.hit.${h.kind}`, { defaultValue: h.kind })}</Badge>
        {h.column && <span className="small muted">{t('content.hit.inColumn', { column: h.column, part: h.part })}</span>}
        {h.file && <span className="small"><button className="link small" onClick={download}>{h.file}</button>{h.page != null && <span className="muted"> · {t('content.hit.page', { page: h.page })}</span>}</span>}
        {h.kind === 'row' && (
          <span className="small hit-values">
            {h.highlight.columns.map((x, i) => <span key={x.column}>{i > 0 && ' · '}<span className="muted">{x.column}:</span> <Marked text={x.text} /></span>)}
            {Object.entries(h.values || {}).filter(([k]) => !matched.has(k)).slice(0, 8).map(([k, v], i) => (
              <span key={k} className="muted">{(i > 0 || matched.size > 0) && ' · '}{k}: {short(v)}</span>
            ))}
          </span>
        )}
        {h.row && (h.kind === 'passage' || showDataset) && <button className="small hit-open" onClick={() => onRow(h)}>{t('content.hit.openRow')}</button>}
      </div>
      {h.kind === 'passage' && <div className="small" style={{ marginTop: 4 }}><Marked text={h.text} /></div>}
    </div>
  );
}

// a value as the hit shows it: dates and times in the person's format (Preferences), long values cut
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v) => (typeof v !== 'string' ? null : ISO_TIME.test(v) ? fmtTime(v) : ISO_DAY.test(v) ? fmtDay(v) : null);
const short = (v) => {
  const day = asDate(v);
  if (day) return day;
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
};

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
          {Object.entries({ ...(r.data.values || {}), ...(r.data.long || {}) }).map(([k, v]) => <tr key={k}><td className="mono">{k}</td><td style={{ whiteSpace: 'pre-wrap' }}>{typeof v === 'object' ? JSON.stringify(v) : asDate(v) ?? String(v)}{r.data.long?.[k] !== undefined && <span className="muted"> {t('content.row.cut')}</span>}</td></tr>)}
        </tbody></table>
      )}
    </Modal>
  );
}

const FOUND_SHOWN = 6; // datasets listed under "Found in" before "+N more"
const LEFT_OUT_SHOWN = 5;

/**
 * The Search page's Contents tab: all datasets or the ones picked (a search box, so hundreds fit), one query over them,
 * the datasets with the most matches ("Found in": click one to search only it), the column and range filters folded away.
 */
export function ContentsTab({ q }) {
  const { t } = useTranslation('data');
  const list = useAsync(() => api('/search/content/datasets'));
  const [picked, setPicked] = useState([]); // [] = all
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [allFound, setAllFound] = useState(false);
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
  useEffect(() => { if (!tooShort(q)) run(0); }, [q, picked.join(','), column, JSON.stringify(ranges)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (list.error) return <p className="error">{list.error.message}</p>;
  if (!list.data) return <p className="muted">{t('common:loading')}</p>;
  if (!mine.length) return <div className="card"><p style={{ margin: 0 }}>{t('content.contents.none')}</p><p className="small muted" style={{ marginBottom: 0 }}>{t('content.contents.howTo')}</p></div>;
  const names = new Map(mine.map((d) => [d.urn, d.name]));
  const found = [...(res?.counts || [])].sort((x, y) => y.count - x.count);
  const set = Object.values(ranges).filter((r) => r && (r.gte || r.lte)).length + (column ? 1 : 0);
  const leftOut = res?.left_out || [];
  return (
    <div className="card">
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
        <span className="small muted" style={{ paddingTop: 6 }}>{t('content.contents.in')}</span>
        <button className={`small ${picked.length ? '' : 'primary'}`} onClick={() => setPicked([])}>{t('content.contents.all', { count: mine.length })}</button>
        <div style={{ flex: '1 1 260px', maxWidth: 520 }}>
          <MultiPick value={picked} options={mine.map((d) => d.urn)} labelOf={(u) => names.get(u) || u} placeholder={t('content.contents.pick')} onChange={setPicked} />
        </div>
        <button className={`small${filtersOpen || set ? ' primary' : ''}`} onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen}>
          {set ? t('content.contents.filtersSet', { count: set }) : t('content.contents.filters')}
        </button>
      </div>
      {filtersOpen && <SearchControls fields={fields} column={column} onColumn={setColumn} ranges={ranges} onRanges={setRanges} />}
      {found.length > 1 && (
        <div className="row small" style={{ flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          <span className="muted">{t('content.contents.foundIn')}</span>
          {(allFound ? found : found.slice(0, FOUND_SHOWN)).map((c) => (
            <button key={c.urn} className="small" title={t('content.contents.only', { name: c.name })} onClick={() => setPicked([c.urn])}>
              {c.name}<span className="tab-count">{c.count}</span>
            </button>
          ))}
          {found.length > FOUND_SHOWN && (
            <button className="link small" onClick={() => setAllFound(!allFound)}>{allFound ? t('content.contents.fewer') : t('content.contents.moreFound', { count: found.length - FOUND_SHOWN })}</button>
          )}
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      {leftOut.length > 0 && (
        <p className="small muted">{t('content.contents.leftOut', { names: leftOut.slice(0, LEFT_OUT_SHOWN).map((x) => `${x.name} (${t(`content.contents.why.${x.reason}`, { defaultValue: x.reason })})`).join(', ') + (leftOut.length > LEFT_OUT_SHOWN ? ` ${t('content.contents.andMore', { count: leftOut.length - LEFT_OUT_SHOWN })}` : '') })}</p>
      )}
      {tooShort(q) && <p className="small muted">{t('content.search.tooShort')}</p>}
      {res && !tooShort(q) && <Results res={res} showDataset onRow={(h) => setRow(h)} onMore={() => run(res.hits.length)} />}
      {row && <RowModal urn={row.urn} row={row.row} name={row.dataset} onClose={() => setRow(null)} />}
    </div>
  );
}

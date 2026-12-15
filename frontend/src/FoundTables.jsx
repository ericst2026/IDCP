/**
 * What a scan found in a data source or storage backend (plans/metadata-and-search.md, stage 2): the Tables tab of a
 * data source (Data sources → Explore) and the Tables section of a storage backend (Storage → details).
 *
 *   - the scan: last scan (when, how long, what it counted, errors), the running one, the next scheduled one, Scan now;
 *   - the scan settings: on/off and schedule, include and exclude patterns, folder levels (admins change them);
 *   - the found tables (or collections, folders): a click opens one (columns, keys, comments, indexes, files);
 *     Add as dataset, or write a description first (the first edit makes it a dataset too).
 * Found tables are metadata: everyone signed in sees them. Who may add one: whoever may use the data source.
 */
import { Fragment, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, enc, fmtBytes, fmtDur, fmtTime } from './api.js';
import { useAuth } from './auth.jsx';
import { Badge, dialog, Modal, useAsync, usePoll } from './components.jsx';
import { DataTable, optionsOf } from './DataTable.jsx';
import { CronField } from './pages/AdminSettings.jsx';

export const datasetLink = (urn) => `/datasets/${urn}`;
const fmtCount = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString());
const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';

/** Add a found table as a dataset (with what was written first, if anything) and open it. */
export async function addFound(id, body, { t, navigate }) {
  try {
    const r = await api(`/found-tables/${enc(id)}/dataset`, { method: 'POST', body: body || {} });
    navigate(datasetLink(r.urn));
    return r.urn;
  } catch (e) {
    if (e.details?.code === 'dataset.exists') {
      if (await dialog.confirm({ title: t('scan.add.title'), message: e.message, confirmLabel: t('datasets.add.open') })) navigate(datasetLink(e.details.urn || id));
    } else await dialog.alert({ title: t('scan.add.title'), message: e.message });
    return null;
  }
}

export default function FoundTables({ type, name, find = '' }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const d = useAsync(() => api(`/scan/${type}/${enc(name)}`), [type, name]);
  const [open, setOpen] = useState(null); // found table id shown in detail
  const [error, setError] = useState('');
  const running = Boolean(d.data?.running);
  const [wasRunning, setWasRunning] = useState(false);
  usePoll(() => d.reload(), 3000, running, [type, name]);
  useEffect(() => {
    if (wasRunning && !running) d.reload();
    setWasRunning(running);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  if (d.error) return <p className="error">{d.error.message || String(d.error)}</p>;
  if (!d.data) return <p className="muted">{t('common:loading')}</p>;
  const x = d.data;
  if (!x.source.scan) return <p className="muted">{t('scan.notScanned')}</p>;
  const scanNow = async () => {
    setError('');
    try { await api(`/scan/${type}/${enc(name)}/run`, { method: 'POST' }); d.reload(); } catch (e) { setError(e.message); }
  };
  const folders = x.source.scan === 'folders';
  const rows = x.tables || [];
  const objectLabel = (o) => t(`scan.objects.${o}`, { defaultValue: o });
  const columns = [
    { key: 'path', label: t(folders ? 'scan.columns.folder' : 'scan.columns.name'), search: (f) => `${f.path} ${f.comment || ''} ${(f.column_names || []).join(' ')}`,
      render: (f) => <>
        <button className="link" onClick={(e) => { e.stopPropagation(); setOpen(f._id); }}>{folders ? f.path : f.name}</button>
        {!folders && f.schema && <span className="small muted"> · {f.schema}</span>}
        {f.comment && <div className="small muted clamp2" title={f.comment}>{firstLine(f.comment)}</div>}
      </> },
    { key: 'object', label: t('common:columns.kind'), render: (f) => <Badge s="">{objectLabel(f.object)}</Badge> },
    { key: 'column_count', label: t('scan.columns.columns'), className: 'num', render: (f) => <>{f.column_count || ''}{f.comments > 0 && <div className="small muted">{t('scan.commentCount', { count: f.comments })}</div>}</> },
    ...(folders
      ? [{ key: 'files', label: t('scan.columns.files'), className: 'num', sort: (f) => f.files?.count ?? null, render: (f) => <>{fmtCount(f.files?.count)}{f.partial ? '+' : ''}<div className="small muted">{Object.keys(f.files?.types || {}).slice(0, 3).join(' ')}</div></> }]
      : [{ key: 'rows', label: t('scan.columns.rows'), className: 'num', sort: (f) => f.rows ?? null, render: (f) => fmtCount(f.rows) }]),
    { key: 'bytes', label: t('scan.columns.size'), className: 'num small', sort: (f) => f.bytes ?? null, render: (f) => (f.bytes != null ? fmtBytes(f.bytes) : '') },
    { key: 'dataset', label: t('scan.columns.dataset'), sort: (f) => (f.dataset ? 1 : 0), render: (f) => (f.dataset
      ? <Link to={datasetLink(f.dataset)} onClick={(e) => e.stopPropagation()}>{t('scan.isDataset')}</Link>
      : x.may_add ? <AddButton id={f._id} small /> : <span className="small muted">{t('scan.notRegistered')}</span>) },
  ];
  const filters = [
    { key: 'object', label: t('common:columns.kind'), options: optionsOf(rows, (f) => f.object, objectLabel), test: (f, v) => f.object === v },
    ...(folders ? [] : [{ key: 'schema', label: t('scan.columns.schema'), options: optionsOf(rows.filter((f) => f.schema), (f) => f.schema), test: (f, v) => f.schema === v }]),
    { key: 'registered', label: t('scan.columns.dataset'), options: [{ value: 'yes', label: t('scan.isDataset') }, { value: 'no', label: t('scan.notRegistered') }], test: (f, v) => Boolean(f.dataset) === (v === 'yes') },
  ];
  return (
    <div className="stack">
      <p className="small muted" style={{ margin: 0 }}>{t(folders ? 'scan.introFolders' : 'scan.intro')}</p>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {x.may_scan && <button onClick={scanNow} disabled={running}>{running ? t('scan.scanning') : t('scan.scanNow')}</button>}
        <ScanStatus x={x} nameOf={nameOf} />
      </div>
      {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
      <ScanSettings x={x} type={type} name={name} onSaved={d.reload} />
      <DataTable id={`found-${type}`} key={`${type}:${name}:${find}`} initialQuery={find || undefined} rows={rows} rowKey={(f) => f._id} columns={columns} filters={filters}
        onRowClick={(f) => setOpen(f._id)} searchPlaceholder={t('scan.search')} empty={x.last ? t('scan.empty') : t('scan.never')} />
      {open && <FoundTableModal id={open} onClose={() => setOpen(null)} onChanged={d.reload} />}
    </div>
  );
}

// what a scan found, by kind: [counts key, scan.kindCount.* key]; a graph database gives node labels and relationship types
const KIND_COUNTS = [['tables', 'table'], ['views', 'view'], ['collections', 'collection'], ['folders', 'folder'], ['nodes', 'node'], ['relationships', 'relationship']];
const kindCounts = (c, t) => {
  const l = KIND_COUNTS.filter(([k]) => c[k]).map(([k, o]) => t(`scan.kindCount.${o}`, { count: c[k] }));
  return l.length ? ` (${l.join(', ')})` : '';
};

// what a column is besides its type: keys of wide-column and key-value stores, lakehouse partitions, vectors, search fields
const COLUMN_BADGES = [['unique', ''], ['partition', 'c-blue'], ['vector', 'c-violet'], ['indexed', ''], ['static', '']];
function ColumnBadges({ c }) {
  const { t } = useTranslation('data');
  return <>
    {c.pk && <> <Badge s="c-blue">{t(c.key ? `scan.detail.keyKind.${c.key}` : 'scan.detail.pk', { defaultValue: c.key })}</Badge></>}
    {!c.pk && c.key && <> <Badge s="c-blue">{t(`scan.detail.keyKind.${c.key}`, { defaultValue: c.key })}</Badge></>}
    {COLUMN_BADGES.filter(([k]) => c[k]).map(([k, s]) => <Fragment key={k}> <Badge s={s}>{t(`scan.detail.${k}`)}</Badge></Fragment>)}
  </>;
}

function ScanStatus({ x, nameOf }) {
  const { t } = useTranslation('data');
  const who = (j) => (j.trigger === 'manual' && j.by ? nameOf(j.by) : t(`scan.trigger.${j.trigger}`, { defaultValue: j.trigger }));
  const r = x.running;
  const last = x.last;
  return (
    <span className="small">
      {r && <><Badge s="running">{t('scan.running')}</Badge> {t('scan.since', { time: fmtTime(r.started_at), who: who(r) })} · </>}
      {last
        ? <>
          <Badge s={last.status === 'failed' ? 'failed' : last.truncated || last.warnings?.length ? 'warn' : 'up'}>{t(last.status === 'failed' ? 'scan.failed' : 'scan.done')}</Badge>{' '}
          {t('scan.lastAt', { time: fmtTime(last.finished_at), took: fmtDur(last.started_at, last.finished_at), who: who(last) })}
          {last.counts && <> · {t('scan.counts', { found: last.counts.found, columns: last.counts.columns, added: last.counts.added, removed: last.counts.removed })}{kindCounts(last.counts, t)}{last.counts.gone ? ` · ${t('scan.goneCount', { count: last.counts.gone })}` : ''}</>}
          {last.truncated && <> · <span className="warn-text">{t('scan.truncated')}</span></>}
          {last.error && <div className="error prewrap">{last.error}</div>}
          {last.warnings?.length > 0 && <details><summary className="small muted">{t('scan.warnings', { count: last.warnings.length })}</summary><pre className="small prewrap">{last.warnings.join('\n')}</pre></details>}
        </>
        : !r && <span className="muted">{t('scan.neverShort')}</span>}
      {x.settings.enabled
        ? x.next_at && <span className="muted"> · {t('scan.next', { time: fmtTime(x.next_at) })}</span>
        : <span className="muted"> · {t('scan.scheduleOff')}</span>}
    </span>
  );
}

/** Scan settings: everyone sees them; admins change them. */
function ScanSettings({ x, type, name, onSaved }) {
  const { t } = useTranslation('data');
  const s = x.settings;
  const [edit, setEdit] = useState(null);
  const [error, setError] = useState('');
  const folders = x.source.scan === 'folders';
  const lines = (v) => (v || []).join('\n');
  const save = async () => {
    setError('');
    try {
      const r = await api(`/scan/${type}/${enc(name)}/settings`, { method: 'PUT', body: { ...edit, depth: Number(edit.depth) } });
      setEdit(null);
      onSaved();
      if (r.removed) await dialog.alert({ title: t('scan.settings.title'), message: t('scan.settings.removed', { count: r.removed }) });
    } catch (e) { setError(e.message); }
  };
  return (
    <details className="section" open={Boolean(edit)}>
      <summary>{t('scan.settings.title')}</summary>
      {!edit
        ? <div className="stack section-body">
          <table className="kv" style={{ margin: 0 }}><tbody>
            <tr><td>{t('scan.settings.schedule')}</td><td>{!s.enabled ? <span className="muted">{t('scan.scheduleOff')}</span>
              : s.cron ? <code>{s.cron}</code> : <span>{t('scan.settings.platform')} <code>{x.platform_cron}</code></span>}</td></tr>
            <tr><td>{t('scan.settings.include')}</td><td>{s.include.length ? s.include.map((p) => <code key={p} style={{ marginRight: 6 }}>{p}</code>) : <span className="muted">{t('scan.settings.everything')}</span>}</td></tr>
            <tr><td>{t('scan.settings.exclude')}</td><td>{s.exclude.length ? s.exclude.map((p) => <code key={p} style={{ marginRight: 6 }}>{p}</code>) : <span className="muted">{t('scan.settings.nothing')}</span>}</td></tr>
            {folders && <tr><td>{t('scan.settings.depth')}</td><td>{s.depth}</td></tr>}
          </tbody></table>
          <div className="help" style={{ margin: 0 }}>{t(folders ? 'scan.settings.helpFolders' : 'scan.settings.help')}</div>
          {x.may_configure && <div><button className="small" onClick={() => setEdit({ enabled: s.enabled, cron: s.cron, include: lines(s.include), exclude: lines(s.exclude), depth: s.depth })}>{t('scan.settings.change')}</button></div>}
        </div>
        : <div className="stack section-body">
          <label className="check"><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} />{t('scan.settings.enabled')}</label>
          {/* empty: the platform's schedule (Admin → Settings → Search); a source may have its own */}
          <label className="check"><input type="checkbox" checked={edit.cron !== ''} disabled={!edit.enabled} onChange={(e) => setEdit({ ...edit, cron: e.target.checked ? x.platform_cron || '0 3 * * *' : '' })} />{t('scan.settings.own')}</label>
          {edit.cron === ''
            ? <div className="help">{t('scan.settings.platform')} <code>{x.platform_cron}</code>{s.enabled && !s.cron && x.next_at ? ` · ${t('scan.next', { time: fmtTime(x.next_at) })}` : ''}</div>
            : <CronField value={edit.cron} disabled={!edit.enabled} onChange={(cron) => setEdit({ ...edit, cron })} timezone={localStorage.getItem('idfp.timezone')} next={s.enabled && s.cron === edit.cron ? x.next_at : null} />}
          <label className="field">{t('scan.settings.include')}<textarea className="mono" rows={3} value={edit.include} placeholder={folders ? 'sales/*' : 'public.*'} onChange={(e) => setEdit({ ...edit, include: e.target.value })} />
            <span className="help">{t('scan.settings.includeHelp')}</span></label>
          <label className="field">{t('scan.settings.exclude')}<textarea className="mono" rows={3} value={edit.exclude} placeholder={folders ? 'tmp*' : 'tmp_*'} onChange={(e) => setEdit({ ...edit, exclude: e.target.value })} />
            <span className="help">{t('scan.settings.excludeHelp')}</span></label>
          {folders && <label className="field">{t('scan.settings.depth')}<input type="number" min={1} max={5} value={edit.depth} onChange={(e) => setEdit({ ...edit, depth: e.target.value })} style={{ width: 80 }} />
            <span className="help">{t('scan.settings.depthHelp')}</span></label>}
          <div className="row"><button className="primary small" onClick={save}>{t('common:actions.save')}</button><button className="small" onClick={() => { setEdit(null); setError(''); }}>{t('common:actions.cancel')}</button></div>
          {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
        </div>}
    </details>
  );
}

function AddButton({ id, small, body }) {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <button className={small ? 'small' : 'primary'} disabled={busy} onClick={async (e) => {
      e.stopPropagation();
      setBusy(true);
      await addFound(id, body, { t, navigate });
      setBusy(false);
    }}>{t('scan.add.button')}</button>
  );
}

/** One found table: what the scan read, and Add as dataset / a first description. */
export function FoundTableModal({ id, onClose }) {
  const { t } = useTranslation('data');
  const f = useAsync(() => api(`/found-tables/${enc(id)}`), [id]);
  return (
    <Modal medium title={f.data ? `${f.data.source} · ${f.data.path}` : t('common:loading')} onClose={onClose}>
      {f.error && <p className="error">{f.error.message}</p>}
      {f.data && <FoundTableDetails f={f.data} />}
    </Modal>
  );
}

export function FoundTableDetails({ f }) {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  const [desc, setDesc] = useState(null);
  const folders = f.object === 'folder';
  const cols = f.columns || [];
  return (
    <div>
      <table className="kv"><tbody>
        <tr><td>{t('scan.detail.id')}</td><td><code>{f._id}</code></td></tr>
        <tr><td>{t('common:columns.kind')}</td><td>{t(`scan.objects.${f.object}`, { defaultValue: f.object })}{f.schema && !folders && <span className="muted"> · {t('scan.detail.schema', { schema: f.schema })}</span>}</td></tr>
        {f.comment && <tr><td>{t('scan.detail.comment')}</td><td className="prewrap">{f.comment}</td></tr>}
        {f.rows != null && <tr><td>{t('scan.columns.rows')}</td><td>{fmtCount(f.rows)} <span className="small muted">{t('scan.detail.estimate')}</span></td></tr>}
        {f.bytes != null && <tr><td>{t('scan.columns.size')}</td><td>{fmtBytes(f.bytes)}</td></tr>}
        {f.files && <tr><td>{t('scan.columns.files')}</td><td>{t('scan.detail.files', { count: f.files.count, folders: f.files.folders })}{f.partial ? ` ${t('scan.detail.partial')}` : ''}
          <div className="small muted">{Object.entries(f.files.types || {}).map(([k, n]) => `${k} ${n}`).join(' · ')}</div></td></tr>}
        {f.sample_file && <tr><td>{t('scan.detail.sample')}</td><td><code>{f.sample_file}</code> <span className="small muted">{t('scan.detail.sampleHelp')}</span></td></tr>}
        {f.sampled != null && <tr><td>{t('scan.detail.sample')}</td><td className="small muted">{t('scan.detail.sampledDocs', { count: f.sampled })}</td></tr>}
        <tr><td>{t('scan.detail.scanned')}</td><td>{fmtTime(f.scanned_at)}<span className="small muted"> · {t('scan.detail.firstSeen', { time: fmtTime(f.first_seen) })}</span></td></tr>
        <tr><td>{t('scan.columns.dataset')}</td><td>{f.dataset
          ? <Link to={datasetLink(f.dataset)}>{f.dataset}</Link>
          : f.may_add
            ? <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><AddButton id={f._id} /><button onClick={() => setDesc('')}>{t('scan.add.describe')}</button></div>
            : <span className="muted">{t('scan.add.notAllowed')}</span>}
          {!f.dataset && <div className="help">{t('scan.add.help')}</div>}</td></tr>
      </tbody></table>
      {desc !== null && (
        <div className="card">
          <label className="field">{t('datasets.page.description')}<textarea className="prose" rows={4} autoFocus value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
          <div className="help">{t('scan.add.describeHelp')}</div>
          <div className="row"><button className="primary" disabled={!desc.trim()} onClick={() => addFound(f._id, { description: desc }, { t, navigate })}>{t('common:actions.save')}</button>
            <button onClick={() => setDesc(null)}>{t('common:actions.cancel')}</button></div>
        </div>
      )}
      <h3>{t('scan.detail.columnsTitle', { count: f.column_count ?? cols.length })}</h3>
      {cols.length === 0 ? <p className="small muted">{t('scan.detail.noColumns')}</p> : (
        <DataTable id="found-columns" compact rows={cols} rowKey={(c) => c.name} searchPlaceholder={t('datasets.schema.searchFields')}
          columns={[
            { key: 'name', label: t('datasets.schema.columns.field'), render: (c) => <><code>{c.name}</code><ColumnBadges c={c} /></> },
            { key: 'type', label: t('datasets.schema.columns.type'), className: 'mono small', render: (c) => <>{c.type}{c.nullable === false && <span className="muted"> {t('scan.detail.notNull')}</span>}</> },
            { key: 'comment', label: t('scan.detail.comment'), className: 'small', render: (c) => <>{c.comment}{c.fk && <div className="muted">{t('scan.detail.fk', { target: c.fk })}</div>}</> },
            ...(cols.some((c) => c.share != null) ? [{ key: 'share', label: t('datasets.schema.columns.present'), className: 'num small', render: (c) => (c.share != null ? `${Math.round(c.share * 100)} %` : '') }] : []),
          ]} />
      )}
      {f.indexes?.length > 0 && <>
        <h3>{t('scan.detail.indexes')}</h3>
        <ul className="small">{f.indexes.map((ix) => <li key={ix.name}><code>{ix.name}</code>: {ix.keys.map(([k, v], i) => <Fragment key={k}>{i > 0 && ', '}{k} {String(v)}</Fragment>)}{ix.unique && <span className="muted"> · {t('scan.detail.unique')}</span>}</li>)}</ul>
      </>}
    </div>
  );
}

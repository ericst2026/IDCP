// The data catalog (plans/data-catalog.md): the Datasets list, one page per dataset, and "Add to datasets".
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, dialog, IconButton, Modal, MultiPick, SearchSelect, useAsync, usePoll } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { LineageButton } from './Lineage.jsx';
import { impactLine } from './Impact.jsx';
import { ExportedUsedBy, ExportedVersions } from './ExportedDataset.jsx';
import { CronField } from './AdminSettings.jsx';
import { offsetLabel } from '../tz.js';
import { ContentTab } from '../ContentSearch.jsx';

import { CheckHistory, ChecksEditor } from '../Checks.jsx';

/** A dataset kind's badge colour. Kind `asset` is an exported dataset (a flow step exports it, with versions). */
export const KIND_BADGE = { table: 'c-blue', folder: 'c-orange', files: 'c-teal', asset: 'c-violet' };

const KINDS = ['table', 'folder', 'files', 'asset'];
// tabs of a dataset page (labels: data datasets.tabs.*); versions and usedBy: exported datasets only, schema: rows only
const DATASET_TABS = ['overview', 'versions', 'usedBy', 'schema', 'quality', 'search'];
// schema: tables and exported datasets, and folders whose files a scan read columns from
const tabShown = (k, x) => (['versions', 'usedBy'].includes(k) ? x.kind === 'asset' : k === 'schema' ? ['table', 'asset'].includes(x.kind) || Boolean(x.found?.columns?.length) : true);
export const datasetLink = (urn) => `/datasets/${urn}`;

const freshOf = (d) => (!d.freshness?.hours ? 'none' : d.late_since ? 'late' : 'ok');

/** Filter options for tags: [{value, label, count}]. */
function tagOptions(rows) {
  const n = new Map();
  for (const d of rows || []) for (const x of d.tags || []) n.set(x, (n.get(x) || 0) + 1);
  return [...n].sort(([a], [b]) => a.localeCompare(b)).map(([value, count]) => ({ value, label: `#${value}`, count }));
}

/** Free-text tags as chips: Enter or comma adds one, × removes. */
function TagInput({ value = [], onChange, disabled }) {
  const { t } = useTranslation('data');
  const [q, setQ] = useState('');
  const add = () => { const v = q.trim().replace(/^#/, ''); if (v && !value.includes(v)) onChange([...value, v]); setQ(''); };
  return (
    <div className="multi-pick">
      {value.length > 0 && <div className="chips">{value.map((v) => (
        <span key={v} className="chip"><span>#{v}</span>{!disabled && <button type="button" aria-label={t('datasets.page.removeTag', { tag: v })} onClick={() => onChange(value.filter((x) => x !== v))}>×</button>}</span>
      ))}</div>}
      {!disabled && <div className="pick-box"><input value={q} placeholder={t('datasets.page.addTag')} onChange={(e) => setQ(e.target.value)} onBlur={() => q.trim() && add()}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} /></div>}
    </div>
  );
}

export default function Datasets() {
  const { t } = useTranslation('data');
  const { can, nameOf } = useAuth();
  const list = useAsync(() => api('/datasets'), []);
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();
  // the kind filter follows the address (/datasets?kind=asset: the exported datasets); the other filters are the table's
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useState(() => (params.get('kind') ? { kind: params.get('kind') } : {}));
  const changeFilters = (next) => {
    setFilters(next);
    const p = new URLSearchParams(params);
    if (next.kind) p.set('kind', next.kind); else p.delete('kind');
    setParams(p, { replace: true });
  };
  const kindCount = (k) => (list.data || []).filter((d) => d.kind === k).length;
  return (
    <div>
      <div className="row">
        <h1>{t('datasets.title')}</h1>
        <span className="spacer" />
        {can('engineer') && <button className="primary" onClick={() => setAdding(true)}>{t('datasets.add.button')}</button>}
      </div>
      <p className="muted">{t('datasets.intro')}</p>
      <DataTable id="datasets" remember rows={list.data} rowKey={(d) => d.urn} searchPlaceholder={t('datasets.search')}
        empty={t('datasets.empty')} onRowClick={(d) => navigate(datasetLink(d.urn))} filterValues={filters} onFiltersChange={changeFilters}
        columns={[
          { key: 'name', label: t('common:columns.name'), search: (d) => `${d.name} ${d.description || ''} ${(d.tags || []).join(' ')}`,
            render: (d) => <><Link to={datasetLink(d.urn)} onClick={(e) => e.stopPropagation()}>{d.name}</Link>{d.late_since && <> <Badge s="warn">{t('datasets.freshness.late')}</Badge></>}{d.gone_since && <> <span title={t('datasets.gone.help')}><Badge s="gone">{t('datasets.gone.label')}</Badge></span></>}{d.description && <div className="small muted">{d.description.split('\n')[0].slice(0, 140)}</div>}</> },
          { key: 'kind', label: t('common:columns.kind'), render: (d) => <Badge s={KIND_BADGE[d.kind]}>{t(`datasets.kinds.${d.kind}`)}</Badge> },
          // exported datasets: their latest version (and the flow step that makes it); other kinds have no versions
          { key: 'latest_version', label: t('datasets.columns.version'), sort: (d) => d.latest_version ?? null, search: (d) => (d.producer ? `${d.producer.flow} ${d.producer.step}` : ''),
            render: (d) => (d.kind === 'asset' ? <>{d.latest_version ? `v${d.latest_version}` : <span className="muted">{t('datasets.noVersion')}</span>}{d.producer?.flow && <div className="small muted">{t('datasets.producedBy', { flow: d.producer.flow, step: d.producer.step })}</div>}</> : <span className="muted">—</span>) },
          { key: 'tags', label: t('datasets.columns.tags'), sort: (d) => (d.tags || []).join(' ') || null, search: (d) => (d.tags || []).map((x) => `#${x}`).join(' '),
            render: (d) => (d.tags || []).map((x) => <span key={x} className="tag">#{x}</span>) },
          { key: 'owners', label: t('datasets.columns.owners'), className: 'small', sort: (d) => nameOf(d.owners?.[0]) || null, search: (d) => (d.owners || []).map((o) => `${o} ${nameOf(o)}`).join(' '),
            render: (d) => (d.owners || []).map(nameOf).join(', ') },
          { key: 'writers', label: t('datasets.columns.writers'), className: 'num' },
          { key: 'readers', label: t('datasets.columns.readers'), className: 'num' },
          { key: 'last_seen', label: t('datasets.columns.lastSeen'), className: 'small', render: (d) => (d.last_seen ? fmtTime(d.last_seen) : <span className="muted">{t('datasets.neverUsed')}</span>) },
          { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', sort: (d) => d.updated_at || d.first_seen || '', render: (d) => fmtTime(d.updated_at || d.first_seen) },
        ]}
        filters={[
          { key: 'kind', label: t('datasets.filters.kind'), options: KINDS.map((k) => ({ value: k, label: t(`datasets.kinds.${k}`), count: kindCount(k) })), test: (d, v) => d.kind === v },
          { key: 'fresh', label: t('datasets.filters.freshness'), options: optionsOf(list.data, freshOf, (v) => t(`datasets.freshness.state.${v}`)), test: (d, v) => freshOf(d) === v },
          { key: 'tag', label: t('datasets.filters.tag'), searchable: true, options: tagOptions(list.data), test: (d, v) => (d.tags || []).includes(v) },
          { key: 'system', label: t('datasets.filters.system'), searchable: true, options: optionsOf((list.data || []).filter((d) => d.system), (d) => d.system), test: (d, v) => d.system === v },
        ]} />
      {adding && <AddDataset onClose={() => setAdding(false)} onAdded={(urn) => navigate(datasetLink(urn))} />}
    </div>
  );
}

/** Add a dataset by hand: a table, folder or file folder no published run has used yet. */
function AddDataset({ onClose, onAdded, initial = {} }) {
  const { t } = useTranslation('data');
  const [d, setD] = useState({ kind: 'table', system: '', path: '', description: '', ...initial });
  const [error, setError] = useState('');
  const sources = useAsync(() => api('/datasources'));
  const backends = useAsync(() => api('/storage'));
  const systems = d.kind === 'folder' ? backends.data : d.kind === 'asset' ? [] : sources.data;
  // what the server requires (it says why otherwise): a data source or backend; a table's or an asset's name
  const missing = (d.kind !== 'asset' && !d.system) || (['table', 'asset'].includes(d.kind) && !d.path.trim());
  const save = async () => {
    setError('');
    try {
      const r = await api('/datasets', { method: 'POST', body: d });
      onAdded(r.urn);
    } catch (e) { setError(e.message); }
  };
  return (
    <Modal narrow title={t('datasets.add.title')} onClose={onClose}
      footer={<><button onClick={onClose}>{t('common:actions.cancel')}</button><button className="primary" onClick={save} disabled={missing}>{t('datasets.add.confirm')}</button></>}>
      <label className="field">{t('datasets.columns.kind')}
        <select value={d.kind} onChange={(e) => setD({ ...d, kind: e.target.value, system: '' })}>
          {KINDS.map((k) => <option key={k} value={k}>{t(`datasets.kinds.${k}`)}</option>)}
        </select>
      </label>
      {d.kind !== 'asset' && (
        <label className="field">{t(d.kind === 'folder' ? 'datasets.add.backend' : 'datasets.add.datasource')}
          <SearchSelect value={d.system} emptyLabel="—" options={(systems || []).map((s) => ({ value: s.name, label: s.name, hint: s.connector || s.kind }))} onChange={(v) => setD({ ...d, system: v })} />
        </label>
      )}
      <label className="field">{t(`datasets.add.path.${d.kind}`)}<input value={d.path} onChange={(e) => setD({ ...d, path: e.target.value })} /></label>
      <label className="field">{t('datasets.page.description')}<textarea className="prose" rows={5} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}

/** "Add to datasets" for a folder or table being browsed (Storage → Browse, Data sources → Explore). */
export function AddToCatalog({ kind, system, path }) {
  const { t } = useTranslation('data');
  const { can } = useAuth();
  const navigate = useNavigate();
  if (!can('engineer')) return null;
  const add = async () => {
    try {
      const r = await api('/datasets', { method: 'POST', body: { kind, system, path } });
      navigate(datasetLink(r.urn));
    } catch (e) {
      if (e.details?.code === 'dataset.exists') {
        if (await dialog.confirm({ title: t('datasets.add.title'), message: e.message, confirmLabel: t('datasets.add.open') })) navigate(datasetLink(`${{ table: 'ds', folder: 'st', files: 'dsf' }[kind]}:${system}/${String(path || '').replace(/^\/+|\/+$/g, '')}`));
      } else await dialog.alert({ title: t('datasets.add.title'), message: e.message });
    }
  };
  return <IconButton icon="datasets" side="bottom" label={t('datasets.add.here')} tip={t('datasets.add.hereTip')} onClick={add} />;
}

/** One dataset: what it is, who uses it, its schema and quality; an exported dataset also its versions and readers. */
export function DatasetPage() {
  const { t } = useTranslation('data');
  const { can, nameOf, names } = useAuth();
  const urn = useParams()['*'];
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const d = useAsync(() => api(`/datasets/${enc(urn)}`), [urn]);
  const [desc, setDesc] = useState(null); // editing the description
  const tab = DATASET_TABS.includes(params.get('tab')) ? params.get('tab') : 'overview'; // ?tab=quality: from the Check results page
  const setTab = (k) => setParams(k === 'overview' ? {} : { tab: k }, { replace: true });
  if (d.error) return <p className="error">{d.error.message || String(d.error)}</p>;
  if (!d.data) return <p className="muted">{t('common:loading')}</p>;
  const x = d.data;
  const saveDesc = async () => {
    await api(`/datasets/${enc(urn)}`, { method: 'PATCH', body: { description: desc } });
    setDesc(null);
    d.reload();
  };
  // the server says who may manage it (its owners; for an exported dataset also the producing flow's owner; admins)
  const mayCurate = Boolean(x.may_manage);
  const patch = async (body) => {
    try {
      await api(`/datasets/${enc(urn)}`, { method: 'PATCH', body });
      d.reload();
    } catch (e) { await dialog.alert({ title: x.name, message: e.message }); }
  };
  const exported = x.kind === 'asset' ? x.exported || {} : null;
  // an exported dataset is deleted (hidden with its versions; refused while flows use it); another kind leaves the catalog
  const remove = async () => {
    const message = exported
      ? <>{t('assets.delete.message', { name: x.name })}{await impactLine({ asset: x.name }, { t })}</>
      : t('datasets.remove.message', { name: x.name });
    if (!(await dialog.confirm({ title: exported ? t('assets.delete.title') : t('datasets.remove.title'), danger: true, confirmLabel: exported ? t('assets.delete.confirm') : t('datasets.remove.confirm'), message }))) return;
    try {
      await api(`/datasets/${enc(urn)}`, { method: 'DELETE' });
      navigate(exported ? '/datasets?kind=asset' : '/datasets');
    } catch (e) { await dialog.alert({ title: t('assets.delete.failedTitle'), message: e.message }); }
  };
  const mayRemove = exported ? mayCurate : can('admin');
  const where = x.kind === 'folder' ? <Link to="/storage">{x.system}</Link> : <Link to="/datasources">{x.system}</Link>;
  return (
    <div>
      <h1>{x.name} <Badge s={KIND_BADGE[x.kind]}>{t(`datasets.kinds.${x.kind}`)}</Badge>{x.gone_since && <> <Badge s="gone">{t('datasets.gone.label')}</Badge></>} <LineageButton node={x.urn} />
        {mayRemove && <span style={{ float: 'right' }}><IconButton icon="trash" danger label={exported ? t('assets.delete.label') : t('datasets.remove.title')} tip={exported ? t('assets.delete.tip') : t('datasets.remove.tip')} onClick={remove} /></span>}
      </h1>
      <div className="tabs">
        {DATASET_TABS.filter((k) => tabShown(k, x)).map((k) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`datasets.tabs.${k}`)}</button>
        ))}
      </div>
      {x.gone_since && <p className="inline-result bad small">{t('datasets.gone.since', { time: fmtTime(x.gone_since) })} {t('datasets.gone.help')}</p>}
      {tab === 'versions' && exported && <ExportedVersions name={exported.name || x.name} />}
      {tab === 'usedBy' && exported && <ExportedUsedBy name={exported.name || x.name} />}
      {tab === 'schema' && <SchemaTab x={x} onSaved={d.reload} />}
      {tab === 'quality' && <QualityTab x={x} onSaved={d.reload} />}
      {tab === 'search' && <ContentTab x={x} />}
      {tab === 'overview' && <>
      <div className="card">
        <table className="kv"><tbody>
          {!exported && <tr><td>{t('datasets.page.id')}</td><td><code>{x.urn}</code></td></tr>}
          {exported
            ? <>
              <tr><td>{t('datasets.page.producedBy')}</td><td>{exported.flow
                ? <>{exported.flow_id ? <Link to={`/flows/${enc(exported.flow_id)}`}>{exported.flow}</Link> : exported.flow} · <code>{exported.step}</code></>
                : <span className="muted">{t('datasets.page.noProducer')}</span>}
                <div className="help">{t('datasets.page.producedByHelp')}</div></td></tr>
              <tr><td>{t('datasets.page.latestVersion')}</td><td>{exported.latest_version
                ? <>v{exported.latest_version}{exported.latest && <span className="small muted"> · {t('datasets.page.latestDetail', { count: exported.latest.count, time: fmtTime(exported.latest.created_at) })} · <Link to={`/runs/${exported.latest.run_id}`}>{exported.latest.run_id}</Link></span>}
                  {' '}<button className="small" onClick={() => setTab('versions')}>{t('datasets.page.allVersions')}</button></>
                : <span className="muted">{t('datasets.noVersion')}</span>}</td></tr>
            </>
            : <tr><td>{t(`datasets.page.where.${x.kind}`)}</td><td>{where}{x.path && <> · <code>{x.path}</code></>}</td></tr>}
          <tr><td>{t('datasets.page.description')}</td><td>
            {desc === null
              ? <>{x.description
                ? <span className="prewrap">{x.description}</span>
                : x.found?.comment
                  ? <><span className="prewrap">{x.found.comment}</span><div className="help">{t('datasets.page.fromDatabase')}</div></>
                  : <span className="muted">{t('datasets.page.noDescription')}</span>}
                {can('engineer') && <> <IconButton icon="edit" label={t('datasets.page.editDescription')} onClick={() => setDesc(x.description || '')} /></>}</>
              : <><textarea rows={4} style={{ width: '100%' }} value={desc} onChange={(e) => setDesc(e.target.value)} />
                <div className="row"><button className="primary" onClick={saveDesc}>{t('common:actions.save')}</button><button onClick={() => setDesc(null)}>{t('common:actions.cancel')}</button></div></>}
          </td></tr>
          <tr><td>{t('datasets.page.owners')}</td><td>
            {mayCurate
              ? <MultiPick value={x.owners || []} options={Object.keys(names || {})} labelOf={nameOf} onChange={(owners) => patch({ owners })} placeholder={t('datasets.page.addOwner')} />
              : <span>{(x.owners || []).map(nameOf).join(', ') || <span className="muted">{t('datasets.page.noOwners')}</span>}</span>}
            <div className="help">{t(exported ? 'datasets.page.ownersHelpExported' : 'datasets.page.ownersHelp')}</div>
          </td></tr>
          <tr><td>{t('datasets.freshness.label')}</td><td><Freshness x={x} mayEdit={mayCurate} onSaved={d.reload} /></td></tr>
          <tr><td>{t('datasets.page.tags')}</td><td><TagInput value={x.tags || []} disabled={!mayCurate} onChange={(tags) => patch({ tags })} /></td></tr>
          <tr><td>{t('datasets.page.firstSeen')}</td><td>{fmtTime(x.first_seen)}{x.added_by && <span className="muted small"> · {t('datasets.page.addedBy', { who: nameOf(x.added_by) })}</span>}</td></tr>
          <tr><td>{t('datasets.columns.lastSeen')}</td><td>{x.last_seen ? fmtTime(x.last_seen) : t('datasets.neverUsed')}</td></tr>
        </tbody></table>
      </div>
      <h3>{t('datasets.page.uses')}</h3>
      <DataTable id="dataset-uses" rows={x.uses} rowKey={(u) => u._id} empty={t('datasets.page.noUses')} searchPlaceholder={t('datasets.page.searchUses')}
        rowClass={(u) => (u.current === false ? 'muted' : '')}
        columns={[
          { key: 'flow_name', label: t('datasets.page.columns.flow'), render: (u) => <Link to={`/flows/${enc(u.flow_id)}`}>{u.flow_name}</Link> },
          { key: 'step_id', label: t('datasets.page.columns.step'), render: (u) => <code>{u.step_id}</code> },
          { key: 'role', label: t('datasets.page.columns.role'), render: (u) => <Badge s={u.role === 'write' ? 'up' : 'c-blue'}>{t(`datasets.page.roles.${u.role}`)}</Badge> },
          { key: 'flow_version', label: t('datasets.page.columns.version'), render: (u) => <>v{u.flow_version}{u.current === false && <div className="small">{t('lineage.edge.old')}</div>}</> },
          { key: 'last_run_id', label: t('datasets.page.columns.lastRun'), render: (u) => <><Link to={`/runs/${u.last_run_id}`}>{u.last_run_id}</Link> <span className="muted small">{fmtTime(u.last_at)}</span></> },
          { key: 'runs', label: t('datasets.page.columns.runs'), className: 'num' },
        ]}
        filters={[{ key: 'role', label: t('datasets.page.columns.role'), options: optionsOf(x.uses, (u) => u.role).map((o) => ({ ...o, label: t(`datasets.page.roles.${o.value}`) })), test: (u, v) => u.role === v }]} />
      </>}
    </div>
  );
}

const pct = (v) => (v === undefined || v === null ? '' : `${(100 * v).toFixed(v > 0 && v < 0.01 ? 2 : 0)} %`);

/** The fields of a schema version, with what changed compared with another (optional). */
function FieldsTable({ fields, compare }) {
  const { t } = useTranslation('data');
  const names = [...new Set([...Object.keys(fields || {}), ...Object.keys(compare || {})])];
  const rows = names.map((name) => {
    const a = compare?.[name];
    const b = fields?.[name];
    const change = !compare ? null : !a ? 'added' : !b ? 'removed' : a.type !== b.type ? 'changed' : null;
    return { name, ...(b || a), was: a?.type, change };
  });
  return (
    <DataTable id="dataset-fields" compact rows={rows} rowKey={(f) => f.name} searchPlaceholder={t('datasets.schema.searchFields')} empty={t('datasets.schema.noFields')}
      rowClass={(f) => (f.change === 'removed' ? 'muted' : '')}
      columns={[
        { key: 'name', label: t('datasets.schema.columns.field'), render: (f) => <code>{f.name}</code> },
        { key: 'type', label: t('datasets.schema.columns.type'), render: (f) => <>{f.change === 'changed' && <><span className="muted"><s>{f.was}</s></span> → </>}{f.type}</> },
        { key: 'empty', label: t('datasets.schema.columns.empty'), className: 'num', render: (f) => pct(f.empty) },
        { key: 'present', label: t('datasets.schema.columns.present'), className: 'num', render: (f) => pct(f.present) },
        ...(compare ? [{ key: 'change', label: t('datasets.schema.columns.change'), render: (f) => f.change && <Badge s={f.change === 'added' ? 'up' : 'warn'}>{t(`datasets.schema.change.${f.change}`)}</Badge> }] : []),
      ]} />
  );
}

/**
 * The columns: what runs profiled (type, empty, present) and what the last scan read (type, keys, the database's
 * comments), with what people wrote on each column (description, tags). A person's description replaces the database
 * comment on display; scans never change it.
 */
function ColumnsTable({ x, onSaved }) {
  const { t } = useTranslation('data');
  const { can } = useAuth();
  const [edit, setEdit] = useState(null); // {name, description, tags}
  const [error, setError] = useState('');
  const fields = x.schema?.fields || {};
  const scanned = x.found?.columns || [];
  const notes = new Map((x.column_notes || []).map((n) => [n.name, n]));
  const names = [...new Set([...Object.keys(fields), ...scanned.map((c) => c.name), ...notes.keys()])];
  const rows = names.map((name) => {
    const p = fields[name];
    const f = scanned.find((c) => c.name === name);
    const n = notes.get(name);
    return { name, type: p?.type || f?.type || '', empty: p?.empty, present: p?.present ?? f?.share, pk: f?.pk, fk: f?.fk, nullable: f?.nullable,
      comment: f?.comment || '', description: n?.description || '', tags: n?.tags || [], by: n?.by, at: n?.at, unknown: !p && !f };
  });
  const save = async () => {
    setError('');
    try {
      const before = notes.get(edit.name);
      const body = { name: edit.name, description: edit.description };
      if (JSON.stringify(edit.tags) !== JSON.stringify(before?.tags || [])) body.tags = edit.tags;
      await api(`/datasets/${enc(x.urn)}/columns`, { method: 'PUT', body });
      setEdit(null);
      onSaved();
    } catch (e) { setError(e.message); }
  };
  const profiled = Object.keys(fields).length > 0;
  return (
    <>
      <DataTable id="dataset-columns" compact rows={rows} rowKey={(c) => c.name} searchPlaceholder={t('datasets.schema.searchFields')} empty={t('datasets.schema.noFields')}
        rowClass={(c) => (c.unknown ? 'muted' : '')}
        columns={[
          { key: 'name', label: t('datasets.schema.columns.field'), render: (c) => <><code>{c.name}</code>{c.pk && <> <Badge s="c-blue">{t('scan.detail.pk')}</Badge></>}</> },
          { key: 'type', label: t('datasets.schema.columns.type'), className: 'small', render: (c) => <>{c.type}{c.nullable === false && <span className="muted"> {t('scan.detail.notNull')}</span>}{c.fk && <div className="muted">{t('scan.detail.fk', { target: c.fk })}</div>}</> },
          { key: 'description', label: t('datasets.schema.columns.description'), search: (c) => `${c.description} ${c.comment} ${c.tags.join(' ')}`, sort: (c) => c.description || c.comment || null,
            render: (c) => <>
              {c.description ? <span className="prewrap">{c.description}</span> : c.comment ? <><span className="prewrap">{c.comment}</span> <span className="small muted">{t('datasets.schema.fromDatabase')}</span></> : null}
              {c.tags.length > 0 && <div>{c.tags.map((g) => <span key={g} className="tag">#{g}</span>)}</div>}
            </> },
          ...(profiled ? [
            { key: 'empty', label: t('datasets.schema.columns.empty'), className: 'num', render: (c) => pct(c.empty) },
            { key: 'present', label: t('datasets.schema.columns.present'), className: 'num', render: (c) => pct(c.present) },
          ] : scanned.some((c) => c.share != null) ? [{ key: 'present', label: t('datasets.schema.columns.present'), className: 'num', render: (c) => pct(c.present) }] : []),
          ...(can('engineer') ? [{ key: 'edit', label: '', sortable: false, className: 'actions', render: (c) => (
            <IconButton icon="edit" label={t('datasets.schema.editColumn', { name: c.name })} onClick={() => setEdit({ name: c.name, description: c.description, tags: c.tags })} />
          ) }] : []),
        ]} />
      {edit && (
        <Modal narrow title={t('datasets.schema.editColumn', { name: edit.name })} onClose={() => setEdit(null)}
          footer={<><button onClick={() => setEdit(null)}>{t('common:actions.cancel')}</button><button className="primary" onClick={save}>{t('common:actions.save')}</button></>}>
          <label className="field">{t('datasets.schema.columns.description')}<textarea className="prose" rows={4} autoFocus value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
          {rows.find((c) => c.name === edit.name)?.comment && <div className="help">{t('datasets.schema.databaseComment', { comment: rows.find((c) => c.name === edit.name).comment })}</div>}
          <label className="field">{t('datasets.page.tags')}<TagInput value={edit.tags} disabled={!x.may_manage} onChange={(tags) => setEdit({ ...edit, tags })} /></label>
          {!x.may_manage && <div className="help">{t('datasets.schema.tagsOwners')}</div>}
          {error && <p className="error">{error}</p>}
        </Modal>
      )}
    </>
  );
}

/** Schema tab: the columns (with descriptions), every distinct schema seen, the changes between them, and a comparison. */
function SchemaTab({ x, onSaved }) {
  const { t } = useTranslation('data');
  const urn = x.urn;
  const current = x.schema;
  const h = useAsync(() => api(`/datasets/${enc(urn)}/schemas`), [urn]);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  if (!current && !x.found?.columns?.length) return <p className="muted">{t('datasets.schema.none')}</p>;
  const versions = h.data?.versions || [];
  const byHash = Object.fromEntries(versions.map((v) => [v.hash, v]));
  const label = (v) => `${fmtTime(v.first_seen)} · ${t('datasets.schema.fieldCount', { count: Object.keys(v.fields || {}).length })}`;
  return (
    <div>
      {current && <p className="small muted">{t('datasets.schema.intro', { rows: current.rows_sampled, time: fmtTime(current.last_seen) })}</p>}
      {x.found?.columns?.length > 0 && <p className="small muted">{t('datasets.schema.scanned', { time: fmtTime(x.found.scanned_at), source: x.system })}</p>}
      <p className="small muted">{t('datasets.schema.describeHelp')}</p>
      <ColumnsTable x={x} onSaved={onSaved} />
      <h3>{t('datasets.schema.changesTitle')}</h3>
      {(h.data?.changes || []).length === 0 ? <p className="small muted">{t('datasets.schema.noChanges')}</p> : (
        <DataTable id="dataset-schema-changes" compact rows={h.data.changes} rowKey={(c) => String(c._id)} defaultSort={{ key: 'at', dir: -1 }}
          columns={[
            { key: 'at', label: t('datasets.schema.columns.when'), className: 'small', render: (c) => fmtTime(c.at) },
            { key: 'run_id', label: t('checks.columns.run', { ns: 'editor' }), render: (c) => <><Link to={`/runs/${c.run_id}`}>{c.run_id}</Link> <span className="muted small">{c.flow}</span></> },
            { key: 'breaking', label: t('datasets.schema.columns.what'), sort: (c) => (c.breaking ? 1 : 0), search: (c) => [...c.added, ...c.removed, ...c.changed.map((x) => x.field)].join(' '),
              render: (c) => <>
                {c.breaking && <Badge s="warn">{t('datasets.schema.breaking')}</Badge>}{' '}
                {c.added.length > 0 && <span className="small">{t('datasets.schema.added', { fields: c.added.join(', ') })} </span>}
                {c.removed.length > 0 && <span className="small">{t('datasets.schema.removed', { fields: c.removed.join(', ') })} </span>}
                {c.changed.length > 0 && <span className="small">{t('datasets.schema.changed', { fields: c.changed.map((x) => `${x.field} (${x.from} → ${x.to})`).join(', ') })}</span>}
              </> },
            { key: 'compare', label: '', sortable: false, render: (c) => byHash[c.from] && byHash[c.to] && <button className="small" onClick={() => { setA(c.from); setB(c.to); }}>{t('datasets.schema.compare')}</button> },
          ]} />
      )}
      {versions.length > 1 && <>
        <h3>{t('datasets.schema.compareTitle')}</h3>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <SearchSelect value={a} emptyLabel="—" style={{ width: 300 }} options={versions.map((v) => ({ value: v.hash, label: label(v) }))} onChange={setA} />
          <span>→</span>
          <SearchSelect value={b} emptyLabel="—" style={{ width: 300 }} options={versions.map((v) => ({ value: v.hash, label: label(v) }))} onChange={setB} />
        </div>
        {byHash[a] && byHash[b] && <FieldsTable fields={byHash[b].fields} compare={byHash[a].fields} />}
      </>}
    </div>
  );
}

/** Quality tab: the checks (run with every run that writes this dataset, or now, or on a schedule) and every result so far. */
function QualityTab({ x, onSaved }) {
  const { t } = useTranslation('data');
  const h = useAsync(() => api(`/datasets/${enc(x.urn)}/checks`), [x.urn]);
  const [jobs, setJobs] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false); // the checks editor shows errors: saving would be refused
  const mayEdit = Boolean(x.may_manage); // its owners (exported: also the producing flow's owner) or an admin
  const running = jobs?.[0]?.status === 'running';
  const [wasRunning, setWasRunning] = useState(false);
  usePoll(() => api(`/datasets/${enc(x.urn)}/check-jobs`).then(setJobs).catch(() => {}), 3000, running, [x.urn]);
  useEffect(() => {
    if (wasRunning && !running) { h.reload(); onSaved(); } // a check just finished: show its results
    setWasRunning(running);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setError('');
    try {
      await api(`/datasets/${enc(x.urn)}/checks`, { method: 'PUT', body: { checks: draft } });
      setDraft(null);
      onSaved();
    } catch (e) { setError(e.message); }
  };
  const checkNow = async () => {
    setError('');
    try {
      const job = await api(`/datasets/${enc(x.urn)}/check-now`, { method: 'POST' });
      setJobs([job, ...(jobs || [])]);
    } catch (e) { setError(e.message); }
  };
  const last = jobs?.[0];
  return (
    <div>
      <p className="small muted">{t('datasets.quality.intro')}</p>
      <h3>{t('datasets.quality.checks')}</h3>
      <ChecksEditor value={draft ?? x.checks ?? []} readOnly={!mayEdit} onChange={setDraft} emptyText={t('datasets.quality.none')} scopes
        context={{ urn: x.urn }} onProblems={(list) => setBlocked(list.some((p) => p.level === 'error'))} />
      {draft && <div className="row" style={{ marginTop: 16 }}><button className="primary" disabled={blocked} onClick={save}>{t('common:actions.save')}</button><button onClick={() => { setDraft(null); setError(''); }}>{t('common:actions.cancel')}</button></div>}
      {error && <p className="error">{error}</p>}
      <h3>{t('datasets.quality.checkNow.title')}</h3>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {mayEdit && <button disabled={running || !!draft || !(x.checks || []).length} onClick={checkNow} title={t('datasets.quality.checkNow.help')}>{t('datasets.quality.checkNow.button')}</button>}
        {last && <JobStatus job={last} />}
      </div>
      <div className="help">{t('datasets.quality.checkNow.help')}</div>
      <CheckSchedule x={x} mayEdit={mayEdit} onSaved={onSaved} />
      <h3>{t('datasets.quality.history')}</h3>
      <CheckHistory rows={h.data || []} />
    </div>
  );
}

/** The latest Check now / scheduled check: running, or its counts. */
function JobStatus({ job }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const who = job.trigger === 'schedule' ? t('datasets.quality.job.schedule') : nameOf(job.by);
  if (job.status === 'running') return <span className="small"><Badge s="running">{t('datasets.quality.job.running')}</Badge> {t('datasets.quality.job.since', { time: fmtTime(job.started_at), who })}</span>;
  return (
    <span className="small">
      {job.status === 'failed'
        ? <Badge s="failed">{t('datasets.quality.job.failed')}</Badge>
        : <Badge s={job.failed ? (job.blocking ? 'failed' : 'warn') : 'up'}>{t('datasets.quality.job.done')}</Badge>}
      {' '}{t('datasets.quality.job.at', { time: fmtTime(job.finished_at), who })}
      {job.status === 'done' && <> · {t('datasets.quality.job.counts', { passed: job.passed || 0, failed: job.failed || 0, notChecked: job.not_checked || 0 })}</>}
      {job.error && <span className="error"> · {job.error}</span>}
    </span>
  );
}

/** Scheduled checks: on/off and a cron in the schedules' time zone, like a flow's schedule. */
function CheckSchedule({ x, mayEdit, onSaved }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const s = x.check_schedule || {};
  const [edit, setEdit] = useState(null); // {enabled, cron}
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    try {
      await api(`/datasets/${enc(x.urn)}/check-schedule`, { method: 'PUT', body: edit });
      setEdit(null);
      onSaved();
    } catch (e) { setError(e.message); }
  };
  return (
    <div>
      <h3>{t('datasets.quality.schedule.title')}</h3>
      {edit === null
        ? <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {s.enabled
            ? <span>{t('datasets.quality.schedule.on', { cron: s.cron, zone: offsetLabel(localStorage.getItem('idfp.timezone')) })}{s.next_at && <span className="small muted"> · {t('datasets.quality.schedule.next', { time: fmtTime(s.next_at) })}</span>}{s.set_by && <span className="small muted"> · {t('datasets.quality.schedule.setBy', { who: nameOf(s.set_by) })}</span>}</span>
            : <span className="muted">{t('datasets.quality.schedule.off')}</span>}
          {mayEdit && <button className="small" onClick={() => setEdit({ enabled: true, cron: s.cron || '0 2 * * *' })}>{t('datasets.quality.schedule.change')}</button>}
          {mayEdit && s.enabled && <button className="small" onClick={async () => { try { await api(`/datasets/${enc(x.urn)}/check-schedule`, { method: 'PUT', body: { enabled: false, cron: s.cron } }); onSaved(); } catch (e) { setError(e.message); } }}>{t('datasets.quality.schedule.turnOff')}</button>}
        </div>
        : <div>
          <label className="row" style={{ gap: 6, alignItems: 'center' }}><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} style={{ width: 'auto' }} />{t('datasets.quality.schedule.enabled')}</label>
          <CronField value={edit.cron} disabled={!edit.enabled} onChange={(cron) => setEdit({ ...edit, cron })} timezone={localStorage.getItem('idfp.timezone')} next={s.enabled && s.cron === edit.cron ? s.next_at : null} />
          <div className="row" style={{ marginTop: 8 }}><button className="primary small" onClick={save}>{t('common:actions.save')}</button><button className="small" onClick={() => { setEdit(null); setError(''); }}>{t('common:actions.cancel')}</button></div>
        </div>}
      {error && <p className="error">{error}</p>}
      <div className="help">{t('datasets.quality.schedule.help')}</div>
    </div>
  );
}

/** Freshness: "new data at least every N hours", whether it is late, and a suggestion from the writers' schedules. */
function Freshness({ x, mayEdit, onSaved }) {
  const { t } = useTranslation('data');
  const [hours, setHours] = useState(null); // editing
  const save = async (h) => {
    try {
      await api(`/datasets/${enc(x.urn)}/freshness`, { method: 'PUT', body: { hours: Number(h) || 0 } });
      setHours(null);
      onSaved();
    } catch (e) { await dialog.alert({ title: x.name, message: e.message }); }
  };
  const sug = x.freshness_suggestion;
  return (
    <div>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {x.freshness?.hours
          ? <span>{t('datasets.freshness.rule', { count: x.freshness.hours })}</span>
          : <span className="muted">{t('datasets.freshness.noRule')}</span>}
        {x.freshness?.hours > 0 && (x.late_since ? <Badge s="warn">{t('datasets.freshness.lateSince', { time: fmtTime(x.late_since) })}</Badge> : x.due_at && <span className="small muted">{t('datasets.freshness.nextDue', { time: fmtTime(x.due_at) })}</span>)}
        {mayEdit && (hours === null
          ? <>
            <button className="small" onClick={() => setHours(x.freshness?.hours || sug?.hours || 24)}>{x.freshness?.hours ? t('datasets.freshness.change') : t('datasets.freshness.set')}</button>
            {x.freshness?.hours > 0 && <button className="small" onClick={() => save(0)}>{t('datasets.freshness.remove')}</button>}
            {sug && sug.hours !== x.freshness?.hours && <button className="small" onClick={() => save(sug.hours)}>{t('datasets.freshness.useSuggestion', { count: sug.hours })}</button>}
          </>
          : <>
            {t('datasets.freshness.every')} <input type="number" min={1} max={8784} step={1} value={hours} onChange={(e) => setHours(e.target.value)} style={{ width: 80 }} /> {t('datasets.freshness.hours')}
            <button className="primary small" onClick={() => save(hours)}>{t('common:actions.save')}</button>
            <button className="small" onClick={() => setHours(null)}>{t('common:actions.cancel')}</button>
          </>)}
      </div>
      {x.last_written && <div className="small muted" style={{ marginTop: 4 }}>{t('datasets.freshness.lastWritten', { time: fmtTime(x.last_written) })} · <Link to={`/runs/${x.last_written_run}`}>{x.last_written_run}</Link></div>}
      {sug && <div className="help">{t('datasets.freshness.suggestion', { count: sug.hours, flow: sug.flow, cron: sug.cron })}</div>}
      <div className="help">{t('datasets.freshness.help')}</div>
    </div>
  );
}

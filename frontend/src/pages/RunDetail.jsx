import { useCallback, useMemo, useRef, useState } from 'react';
import { RunChecks } from '../Checks.jsx';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Background, Controls, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import { api, downloadUri, fmtBytes, fmtDur, fmtTime } from '../api.js';
import { Trans, useTranslation } from 'react-i18next';
import { useAuth } from '../auth.jsx';
import { Badge, CloseButton, countsText, Crumbs, dialog, IconButton, statusLabel, triggerLabel, usePoll } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import StepNode, { edgeTypes } from '../editor/StepNode.jsx';
import { toGraph } from '../editor/model.js';
import { useFlowNodes } from '../editor/useFlowNodes.js';

const nodeTypes = { step: StepNode };
const ACTIVE = ['queued', 'running', 'pausing'];
const ITEM_STATUSES = ['pending', 'running', 'done', 'reused', 'skipped', 'failed', 'upstream_failed'];
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

/** Read-only run graph with live counts (inside a ReactFlowProvider). */
function RunGraph({ graph, onNodeClick }) {
  const [nodes, onNodesChange] = useFlowNodes(graph.nodes);
  return (
    <ReactFlow proOptions={{ hideAttribution: true }} colorMode="system" nodes={nodes} edges={graph.edges} onNodesChange={onNodesChange} nodeTypes={nodeTypes} edgeTypes={edgeTypes} nodesDraggable={false} nodesConnectable={false}
      onNodeClick={(_, n) => onNodeClick(n.id)} minZoom={0.2} onInit={(inst) => setTimeout(() => inst.fitView({ padding: 0.15, minZoom: 0.55, maxZoom: 1 }), 80)}>
      <Background gap={18} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

/** The Storage page's file browser at a file's folder (idfp://<backend>/<folder>/<file>), or null. */
const folderLink = (uri) => {
  const m = /^idfp:\/\/([^/]+)\/(.*)$/.exec(uri || '');
  if (!m) return null;
  const folder = m[2].includes('/') ? m[2].slice(0, m[2].lastIndexOf('/')) : '';
  return `/storage?browse=${encodeURIComponent(m[1])}&prefix=${encodeURIComponent(folder)}`;
};

export default function RunDetail() {
  const { t } = useTranslation('data');
  const { id } = useParams();
  const navigate = useNavigate();
  const { canEdit, nameOf } = useAuth();
  const [run, setRun] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('items');
  const [filters, setFilters] = useState({}); // {step, status}: also set by clicking a step on the graph
  const [query, setQuery] = useState(null);
  const [items, setItems] = useState({ total: 0, items: [] });
  const seq = useRef(0);
  const step = filters.step || '';
  const [logs, setLogs] = useState([]);
  const [open, setOpen] = useState(null);
  const [fromStep, setFromStep] = useState('');
  const active = run && ACTIVE.includes(run.status);

  usePoll(() => api(`/runs/${id}`).then(setRun).catch((e) => setError(e.message)), 2000, active, [id]);
  const loadItems = useCallback(async () => {
    if (!query) return;
    const { q, filters: f, sort, page, size } = query;
    const mine = ++seq.current;
    const got = await api(`/runs/${id}/items`, { query: { ...f, q: q || undefined, sort: sort.key, dir: sort.dir, skip: page * size, limit: size } });
    if (mine === seq.current) setItems(got);
  }, [id, query]);
  usePoll(loadItems, 3000, active, [loadItems]);
  usePoll(() => tab === 'logs' && api(`/runs/${id}/logs`).then(setLogs), 3000, active && tab === 'logs', [id, tab]);

  const graph = useMemo(() => {
    if (!run?.flow_spec) return { nodes: [], edges: [] };
    return toGraph(run.flow_spec, run.flow_layout || {}, { selected: step, counts: run.summary?.steps, readOnly: true,
      opsByName: Object.fromEntries(Object.entries(run.lock.steps).map(([sid, s]) => [s.operator.name, { shape: s.shape }])) });
  }, [run, step]);

  if (error) return <p className="error">{error}</p>;
  if (!run) return <p className="muted">{t('runDetail.loading')}</p>;

  const act = async (path, body) => {
    try {
      await api(`/runs/${id}/${path}`, { method: 'POST', body });
      setRun(await api(`/runs/${id}`));
    } catch (e) {
      setError(e.message);
    }
  };
  // a re-run keeps this run's parameters (the same inputs), whichever version of the flow it uses
  const rerun = async (body) => {
    try {
      const r = await api(`/flows/${run.flow_id}/runs`, { method: 'POST', body: { params: run.params, ignore_unknown_params: true, ...body } }); // another version may lack some
      navigate(`/runs/${r._id}`);
    } catch (e) {
      await dialog.alert({ title: t('runDetail.rerun.title'), message: e.message }); // refused (a limit, a missing data source…): say why
    }
  };
  const openItem = async (it) => {
    const detail = await api(`/runs/${id}/item`, { query: { step: it.step_id, key: it.key } });
    let preview = null;
    if (detail.item.output_uri) preview = await api('/preview', { query: { uri: detail.item.output_uri } }).catch((e) => ({ kind: 'error', text: e.message }));
    setOpen({ ...detail, preview });
  };
  const tot = run.summary?.total || {};
  const stepIds = Object.keys(run.lock.steps);

  return (
    <div>
      <Crumbs items={[{ to: '/runs', label: t('common:nav.runs') }, { label: run._id }]} />
      <div className="row">
        <h1>{t('runDetail.title', { id: run._id })}</h1>
        <Badge s={run.status} />
        {run.stuck_since && run.status === 'running' && <Badge s="warn">{t('runs.stuck')}</Badge>}
        <span className="muted">
          <Link to={`/flows/${run.flow_id}`}>{run.flow_name}</Link> {run.draft ? t('runDetail.header.workingCopy') : `v${run.flow_version}`} · {triggerLabel(run.trigger)}
          {run.start_from ? t('runDetail.header.recomputeFrom', { step: run.start_from }) : ''}{run.sample_limit ? t('runDetail.header.sampleOf', { n: run.sample_limit }) : ''}
          {run.storage && !run.files_removed_at && (
            <span title={Object.entries(run.storage.steps || {}).sort((a, b) => b[1] - a[1]).map(([s, b]) => `${s}: ${fmtBytes(b)}`).join('\n')}>
              {t('runDetail.header.storage', { size: fmtBytes(run.storage.bytes), count: run.storage.files })}
            </span>
          )}
        </span>
        <span className="spacer" />
        {canEdit(run.flow_owner, run.flow_editors) && (
          <div className="row">
            {['queued', 'running'].includes(run.status) && <button onClick={() => act('pause')}>{t('runDetail.actions.pause')}</button>}
            {/* a failed run with work still waiting, or with no failed item and no blocking check, stopped because its driver did
                (crash, lost the control plane, could not start): Resume continues it; tolerated failed items stay as they are */}
            {(run.status === 'paused' || (run.status === 'failed' && ((tot.pending || 0) + (tot.running || 0) > 0
              || (!(tot.failed || 0) && !(tot.upstream_failed || 0) && !(run.checks || []).some((c) => c.severity === 'error' && ['fail', 'error'].includes(c.status)))))) && (
              <button className="primary" onClick={() => act('resume')}>{t('runDetail.actions.resume')}</button>
            )}
            {/* also a run that succeeded with tolerated failed items; not a cancelled one (a retry would carry on its pending work too) */}
            {['succeeded', 'failed'].includes(run.status) && (tot.failed || 0) + (tot.upstream_failed || 0) > 0 && <button onClick={() => act('retry-failed', {})}>{t('runDetail.actions.retryFailed')}</button>}
            {['succeeded', 'failed', 'cancelled'].includes(run.status) && !run.files_removed_at && (
              <IconButton icon="trash" danger side="bottom" label={t('runDetail.deleteFiles.label')} tip={t('runDetail.deleteFiles.tip')} onClick={async () => {
                const size = run.storage ? t('runDetail.deleteFiles.sizeNote', { size: fmtBytes(run.storage.bytes), count: run.storage.files }) : '';
                if (!(await dialog.confirm({ title: t('runDetail.deleteFiles.title'), danger: true, confirmLabel: t('runDetail.deleteFiles.confirm'),
                  message: t('runDetail.deleteFiles.message', { id: run._id, size }) }))) return;
                try {
                  const r = await api(`/runs/${run._id}/files/delete`, { method: 'POST' });
                  await dialog.alert({ title: t('runDetail.deleteFiles.doneTitle'), message: t('runDetail.deleteFiles.done', { size: fmtBytes(r.bytes), count: r.files }) + (r.other_runs_items ? t('runDetail.deleteFiles.doneOtherRuns', { count: r.other_runs_items }) : '') });
                  setRun(await api(`/runs/${id}`));
                } catch (e) {
                  await dialog.alert({ title: t('runDetail.deleteFiles.failedTitle'), message: e.message });
                }
              }} />
            )}
            {!['succeeded', 'failed', 'cancelled'].includes(run.status) && <button className="danger" onClick={async () => (await dialog.confirm({ title: t('runDetail.cancel.title'), message: t('runDetail.cancel.message'), confirmLabel: t('runDetail.cancel.confirm'), danger: true })) && act('cancel')}>{t('runDetail.actions.cancel')}</button>}
          </div>
        )}
      </div>
      {run.draft && <div className="banner">{t('runDetail.banners.draft', { time: fmtTime(run.draft_saved_at) })}</div>}
      {!run.draft && run.current_version && run.current_version !== run.flow_version && (
        <div className="banner">{t('runDetail.banners.oldVersion', { version: run.flow_version, current: run.current_version })}</div>
      )}
      {run.superseded_by && <div className="banner warn"><Trans t={t} i18nKey="runDetail.banners.superseded" values={{ id: run.superseded_by }} components={{ link: <Link to={`/runs/${run.superseded_by}`} /> }} /></div>}
      {run.files_removed_at && (
        <div className="banner">
          {t('runDetail.banners.filesDeleted', { time: fmtTime(run.files_removed_at), user: nameOf(run.files_removed_by), size: fmtBytes(run.freed?.bytes || 0), count: run.freed?.files || 0 })}
        </div>
      )}
      {run.error && <div className="banner bad">{run.error}</div>}
      {run.warning && <div className="banner warn">{t('runDetail.tolerated', { failed: run.warning.failed + run.warning.upstream_failed, pct: (100 * run.warning.ratio).toFixed(1), allowed: (100 * run.warning.allowed).toFixed(1), step: run.warning.step || '—' })}</div>}
      <div className="row small muted" style={{ marginBottom: 8 }}>
        <span>{t('runDetail.meta.created', { time: fmtTime(run.created_at) })}</span>
        {run.created_by && !String(run.created_by).includes('@scheduler') && <span>{t('runDetail.meta.startedBy', { user: nameOf(run.created_by) })}</span>}
        <span>{t('runDetail.meta.duration', { duration: fmtDur(run.started_at || run.created_at, run.finished_at) })}</span>
        <span>· {countsText(tot)}</span>
      </div>
      <RunChecks checks={run.checks} />

      <div className="grid2" style={{ gridTemplateColumns: 'minmax(420px, 1fr) 1.3fr', alignItems: 'start' }}>
        <div className="card" style={{ height: 'calc(100vh - 190px)', minHeight: 520, padding: 0, position: 'sticky', top: 0 }}>
          <ReactFlowProvider>
            <RunGraph graph={graph} onNodeClick={(sid) => setFilters({ ...filters, step: step === sid ? '' : sid })} />
          </ReactFlowProvider>
        </div>
        <div>
          {canEdit(run.flow_owner, run.flow_editors) && ['succeeded', 'failed', 'cancelled', 'paused'].includes(run.status) && (
            <div className="card row" style={{ marginBottom: 10 }}>
              <strong className="small">{t('runDetail.rerun.title')}</strong>
              <button className="small" onClick={() => rerun({})}>{t('runDetail.rerun.latest')}</button>
              <button className="small" onClick={() => rerun({ draft: true })}>{t('runDetail.rerun.workingCopy')}</button>
              <button className="small" onClick={() => rerun(run.snapshot_id ? { snapshot: run.snapshot_id } : { version: run.flow_version })}>{run.draft ? t('runDetail.rerun.asItWas') : t('runDetail.rerun.asItWasVersion', { version: run.flow_version })}</button>
              <select className="small" value={fromStep} onChange={(e) => setFromStep(e.target.value)}>
                <option value="">{t('runDetail.rerun.fromStep')}</option>
                {stepIds.map((s) => <option key={s}>{s}</option>)}
              </select>
              {fromStep && <button className="small primary" onClick={() => rerun({ start_from: fromStep, ...(run.snapshot_id ? { snapshot: run.snapshot_id } : { version: run.flow_version }) })}>{t('runDetail.rerun.runFrom')}</button>}
              {run.status === 'paused' && <button className="small" onClick={() => rerun({ continue_from: run._id })} title={t('runDetail.rerun.continueTip')}>{t('runDetail.rerun.continue')}</button>}
            </div>
          )}
          <div className="tabs">
            {['items', 'logs', 'lock'].map((x) => <button key={x} className={tab === x ? 'on' : ''} onClick={() => setTab(x)}>{t(`runDetail.tabs.${x}`)}</button>)}
          </div>
          {tab === 'items' && (
            <DataTable id="run-items" rows={items.items} total={items.total} onQuery={setQuery} rowKey={(it) => `${it.step_id}/${it.key}`}
              filterValues={filters} onFiltersChange={setFilters} onRowClick={openItem} searchPlaceholder={t('runDetail.items.search')} empty={t('runDetail.items.empty')}
              columns={[
                { key: 'step', label: t('runDetail.items.columns.step'), render: (it) => it.step_id },
                { key: 'key', label: t('runDetail.items.columns.key'), className: 'mono small' },
                { key: 'status', label: t('runDetail.items.columns.status'), render: (it) => <Badge s={it.status} /> },
                { key: 'fields', label: t('runDetail.items.columns.fields'), sortable: false, className: 'small mono', render: (it) => Object.entries(it.fields || {}).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(' ') },
                { key: 'tries', label: t('runDetail.items.columns.tries'), className: 'small', render: (it) => it.attempts || '' },
              ]}
              filters={[
                { key: 'step', label: t('runDetail.items.filters.step'), searchable: true, options: stepIds.map((s) => ({ value: s, label: s, count: sum(run.summary?.steps?.[s]) })) },
                { key: 'status', label: t('runDetail.items.filters.status'), options: ITEM_STATUSES.map((s) => ({ value: s, label: statusLabel(s), count: tot[s] ?? 0 })) },
              ]} />
          )}
          {tab === 'logs' && (
            <DataTable id="run-logs" rows={logs} rowKey={(l) => `${l.ts}|${l.step_id}|${l.msg}`} defaultSort={{ key: 'ts', dir: -1 }}
              searchPlaceholder={t('runDetail.logs.search')} empty={t('runDetail.logs.empty')}
              columns={[
                { key: 'ts', label: t('runDetail.logs.columns.time'), className: 'small muted nowrap', render: (l) => fmtTime(l.ts) },
                { key: 'step_id', label: t('runDetail.logs.columns.step') },
                { key: 'level', label: t('runDetail.logs.columns.level'), render: (l) => <Badge s={l.level === 'error' ? 'failed' : l.level === 'warn' ? 'paused' : l.level === 'info' ? 'c-blue' : ''}>{l.level}</Badge> },
                { key: 'msg', label: t('runDetail.logs.columns.message'), className: 'small prewrap' },
              ]}
              filters={[
                { key: 'level', label: t('runDetail.logs.filters.level'), options: optionsOf(logs, (l) => l.level), test: (l, v) => l.level === v },
                { key: 'step', label: t('runDetail.logs.filters.step'), searchable: true, options: optionsOf(logs, (l) => l.step_id), test: (l, v) => l.step_id === v },
              ]} />
          )}
          {tab === 'lock' && (
            <>
              <p className="small muted">{t('runDetail.lock.intro')}</p>
              <table>
                <thead><tr><th>{t('runDetail.lock.columns.step')}</th><th>{t('runDetail.lock.columns.logic')}</th><th>{t('runDetail.lock.columns.signature')}</th><th>{t('runDetail.lock.columns.execution')}</th></tr></thead>
                <tbody>
                  {Object.entries(run.lock.steps).map(([sid, s]) => (
                    <tr key={sid}>
                      <td>{sid} <span className={`shape shape-${s.shape}`}>{s.shape}</span></td>
                      <td className="small mono">{s.operator.source === 'inline' ? `inline · ${s.operator.sha256.slice(0, 12)}` : `${s.operator.name}@${s.operator.version}`}{s.operator.sha256 && s.operator.source === 'package' ? ` · ${s.operator.sha256.slice(0, 10)}` : ''}</td>
                      <td className="small mono">{s.signature.slice(0, 12)}{run.force_steps?.includes(sid) ? t('runDetail.lock.noCache') : ''}</td>
                      <td className="small">{s.strategy}{s.replicas > 1 ? ` ×${s.replicas}` : ''}{t('runDetail.lock.batch', { n: s.batch_size })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">{t('runDetail.lock.footer', { runtime: run.lock.runtime_version, sdk: run.lock.sdk_version, params: JSON.stringify(run.params) })}</p>
            </>
          )}
        </div>
      </div>

      {open && (
        <div className="drawer">
          <div className="mh">
            <strong className="mono">{open.item.step_id} / {open.item.key}</strong>
            <Badge s={open.item.status} />
            <span className="spacer" />
            <CloseButton onClick={() => setOpen(null)} />
          </div>
          <div className="mb">
            {open.item.error && <><h3>{t('runDetail.item.error')}</h3><pre className="error">{open.item.error}</pre></>}
            <h3>{t('runDetail.item.output')}</h3>
            {open.item.output_uri ? (
              <>
                <div className="small mono muted">{open.item.output_uri}</div>
                {open.preview?.kind === 'text' && <pre>{open.preview.text}{open.preview.truncated ? '\n…' : ''}</pre>}
                {open.preview?.kind === 'binary' && <p className="muted">{t('runDetail.item.binary', { count: open.preview.bytes })}</p>}
                {open.preview?.kind === 'records' && <pre>{JSON.stringify(open.preview.rows, null, 2)}</pre>}
                {open.preview?.kind === 'error' && <p className="error">{open.preview.text}</p>}
                <div className="row" style={{ gap: 6 }}>
                  <button className="small" onClick={() => downloadUri(open.item.output_uri).catch((e) => setError(e.message))}>{t('runDetail.item.download')}</button>
                  {folderLink(open.item.output_uri) && <button className="small" onClick={() => navigate(folderLink(open.item.output_uri))} title={t('runDetail.item.showFolderTip')}>{t('runDetail.item.showFolder')}</button>}
                </div>
              </>
            ) : <p className="muted">{open.item.children != null ? t('runDetail.item.children', { count: open.item.children }) : t('runDetail.item.noOutput')}</p>}
            <h3>{t('runDetail.item.details')}</h3>
            <table className="kv">
              <tbody>
                <tr><td className="muted">{t('runDetail.item.fields')}</td><td className="mono small">{JSON.stringify(open.item.fields)}</td></tr>
                <tr><td className="muted">{t('runDetail.item.meta')}</td><td className="mono small">{JSON.stringify(open.item.meta).slice(0, 400)}</td></tr>
                <tr><td className="muted">{t('runDetail.item.attempts')}</td><td>{open.item.attempts}</td></tr>
                <tr><td className="muted">{t('runDetail.item.input')}</td><td className="mono small">{open.item.uri}</td></tr>
                <tr><td className="muted">{t('runDetail.item.cacheKey')}</td><td className="mono small">{open.item.cache_key?.slice(0, 16)}</td></tr>
                <tr><td className="muted">{t('runDetail.item.finished')}</td><td className="small">{fmtTime(open.item.finished_at)}</td></tr>
              </tbody>
            </table>
            <h3>{t('runDetail.item.lineage')}</h3>
            <div className="lineage">
              {open.lineage.map((l, i) => (
                <div key={i}><Badge s={l.status} /> <b>{l.step_id}</b> <span className="mono small">{l.key}</span><div className="mono small muted">{l.output_uri || l.uri}</div></div>
              ))}
              {!open.lineage.length && <div className="muted">{t('runDetail.item.sourceItem')}</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

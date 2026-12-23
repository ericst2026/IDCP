import { useCallback, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmtBytes, fmtDur, fmtTime } from '../api.js';
import { Badge, countsText, statusLabel, triggerLabel, usePoll } from '../components.jsx';
import { DataTable } from '../DataTable.jsx';
import { useAuth } from '../auth.jsx';
import { useTranslation } from 'react-i18next';

const STATUSES = ['queued', 'running', 'pausing', 'paused', 'succeeded', 'failed', 'cancelled'];
const opts = (facet, order) => {
  const names = order ? [...order, ...Object.keys(facet || {}).filter((k) => !order.includes(k))] : Object.keys(facet || {}).sort();
  return names.map((v) => ({ value: v, label: v, count: facet?.[v] ?? 0 }));
};

/** All runs, paged, searched, filtered and sorted on the server (there can be millions). */
export default function Runs() {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  const [query, setQuery] = useState(null);
  const [data, setData] = useState({ total: 0, rows: [], facets: {} });
  const seq = useRef(0);
  const active = data.rows.some((r) => ['queued', 'running', 'pausing'].includes(r.status));

  const load = useCallback(async () => {
    if (!query) return;
    const { q, filters, sort, page, size } = query;
    const mine = ++seq.current;
    const got = await api('/runs', { query: { page, size, q: q || undefined, sort: sort.key, dir: sort.dir, ...filters } });
    if (mine === seq.current) setData(got); // drop answers to an older search
  }, [query]);
  usePoll(load, 3000, active, [load]);

  // admins: pause or cancel several runs at once (the selection is on this page)
  const { can, nameOf } = useAuth();
  const act = (what) => async (rows) => {
    const ok = rows.filter((r) => (what === 'cancel' ? ['queued', 'running', 'pausing', 'paused'] : ['queued', 'running']).includes(r.status));
    for (const r of ok) await api(`/runs/${r._id}/${what}`, { method: 'POST' }).catch(() => {});
    load();
  };
  const bulk = can('admin') ? [{ label: t('runs.bulk.pause'), run: act('pause') }, { label: t('runs.bulk.cancel'), run: act('cancel'), danger: true }] : [];
  const columns = [
    { key: '_id', label: t('runs.columns.run'), className: 'nowrap', render: (r) => <Link to={`/runs/${r._id}`}>{r._id}</Link> },
    { key: 'flow', label: t('runs.columns.flow'), render: (r) => <>{r.flow_name} <span className="muted">{r.draft ? t('runDetail.header.workingCopy') : `v${r.flow_version}`}</span></> },
    { key: 'status', label: t('common:columns.status'), render: (r) => <><Badge s={r.status} />{r.stuck_since && r.status === 'running' && <> <Badge s="warn">{t('runs.stuck')}</Badge></>}{r.superseded_by && <span className="small muted"> → {r.superseded_by}</span>}</> },
    { key: 'trigger', label: t('runs.columns.trigger'), className: 'small', render: (r) => <>{triggerLabel(r.trigger)}{r.start_from ? t('runs.fromStep', { step: r.start_from }) : ''}{r.sample_limit ? t('runs.sample', { n: r.sample_limit }) : ''}</> },
    { key: 'items', label: t('runs.columns.items'), sortable: false, className: 'small', render: (r) => countsText(r.summary?.total) },
    // who started it (scheduled and sensor runs: the trigger says it)
    { key: 'user', label: t('common:columns.startedBy'), sortable: false, className: 'small', render: (r) => (r.created_by && !String(r.created_by).includes('@scheduler') ? nameOf(r.created_by) : '') },
    { key: 'created', label: t('common:columns.created'), className: 'small', render: (r) => fmtTime(r.created_at) },
    { key: 'duration', label: t('runs.columns.duration'), sortable: false, className: 'small', render: (r) => fmtDur(r.started_at || r.created_at, r.finished_at) },
    { key: 'size', label: t('runs.columns.files'), className: 'small num', render: (r) => (r.files_removed_at ? <span className="muted">{t('runs.filesDeleted')}</span> : r.storage ? fmtBytes(r.storage.bytes) : '') },
  ];
  const filters = [
    { key: 'status', label: t('runs.filters.status'), options: opts(data.facets.status, STATUSES).map((o) => ({ ...o, label: statusLabel(o.value) })) },
    { key: 'flow', label: t('runs.filters.flow'), searchable: true, options: opts(data.facets.flow) },
    { key: 'trigger', label: t('runs.filters.trigger'), options: opts(data.facets.trigger).map((o) => ({ ...o, label: triggerLabel(o.value) })) },
  ];

  return (
    <div>
      <div className="row"><h1>{t('runs.title')}</h1></div>
      <p className="muted">{t('runs.intro')}</p>
      <DataTable id="runs" remember rows={data.rows} total={data.total} onQuery={setQuery} rowKey={(r) => r._id} bulk={bulk}
        columns={columns} filters={filters} defaultSort={{ key: 'created', dir: -1 }}
        searchPlaceholder={t('runs.search')} empty={t('runs.empty')} onRowClick={(r) => navigate(`/runs/${r._id}`)} />
    </div>
  );
}

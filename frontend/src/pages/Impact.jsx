// The data catalog's impact page: what a change to an operator, data source, exported dataset, dataset or flow touches.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, enc } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, dialog, OwnerCell, useAsync } from '../components.jsx';
import { DataTable } from '../DataTable.jsx';
import { datasetLink } from './Datasets.jsx';

const KEYS = ['operator', 'version', 'datasource', 'asset', 'dataset', 'flow'];
export const impactLink = (q) => `/impact?${new URLSearchParams(Object.fromEntries(Object.entries(q).filter(([, v]) => v)))}`;

/**
 * For delete and publish dialogs: one line about what is downstream ("…and 2 downstream datasets"), with a link to
 * the full list. Null when nothing is downstream.
 */
export async function impactLine(q, { t }) {
  const im = await api('/impact', { query: q }).catch(() => null);
  if (!im || (!im.datasets.length && !im.downstream_flows.length)) return null;
  return (
    <span className="small" style={{ display: 'block', marginTop: 8 }}>
      {t('data:impact.line', { datasets: im.datasets.length, flows: im.downstream_flows.length, people: im.people.length })}{' '}
      <Link to={impactLink(q)} onClick={() => dialog.close?.()}>{t('data:impact.seeAll')}</Link>
    </span>
  );
}

export default function Impact() {
  const { t } = useTranslation('data');
  const { can, nameOf } = useAuth();
  const [params] = useSearchParams();
  const q = Object.fromEntries(KEYS.filter((k) => params.get(k)).map((k) => [k, params.get(k)]));
  const im = useAsync(() => (Object.keys(q).length ? api('/impact', { query: q }) : Promise.resolve(null)), [params.toString()]);
  const [sent, setSent] = useState('');
  if (im.error) return <p className="error">{im.error.message}</p>;
  if (!im.data) return <p className="muted">{Object.keys(q).length ? t('common:loading') : t('impact.pick')}</p>;
  const x = im.data;
  const what = Object.entries(q).map(([k, v]) => `${t(`impact.kinds.${k}`)} ${v}`).join(' · ');
  const tell = async () => {
    const message = await dialog.prompt({ title: t('impact.notify.title'), message: t('impact.notify.message', { count: x.people.length }), label: t('impact.notify.label') });
    if (!message) return;
    try {
      const r = await api('/impact/notify', { method: 'POST', body: { ...q, message } });
      setSent(t('impact.notify.sent', { count: r.notified }));
    } catch (e) { await dialog.alert({ title: t('impact.notify.title'), message: e.message }); }
  };
  return (
    <div>
      <h1>{t('impact.title')}</h1>
      <p className="muted">{t('impact.intro', { what })}</p>
      <h3>{t('impact.flows', { count: x.flows.length })}</h3>
      <DataTable id="impact-flows" compact rows={x.flows} rowKey={(f) => f.flow_id} empty={t('impact.noFlows')}
        columns={[
          { key: 'flow_name', label: t('impact.columns.flow'), render: (f) => <Link to={`/flows/${enc(f.flow_id)}`}>{f.flow_name}</Link> },
          { key: 'uses', label: t('impact.columns.how'), sortable: false, search: (f) => f.uses.map((u) => `${u.step} ${u.how}`).join(' '),
            render: (f) => f.uses.map((u, i) => <div key={i} className="small"><code>{u.step}</code> · {u.how}{u.in.length > 0 && <span className="muted"> ({u.in.join(', ')})</span>}</div>) },
          { key: 'state', label: t('impact.columns.affected'), sort: (f) => (f.pinned ? 0 : f.published ? 2 : 1),
            render: (f) => (f.pinned ? <Badge s="up">{t('impact.pinned')}</Badge> : f.published ? <Badge s="warn">{t('impact.published')}</Badge> : <Badge s="c-blue">{t('impact.workingCopy')}</Badge>) },
          { key: 'owner', label: t('common:columns.owner'), sort: (f) => nameOf(f.owner), search: (f) => [f.owner, ...(f.editors || [])].filter(Boolean).map(nameOf).join(' '), render: (f) => <OwnerCell owner={f.owner} editors={f.editors} /> },
        ]} />
      <h3>{t('impact.datasets', { count: x.datasets.length })}</h3>
      <DataTable id="impact-datasets" compact rows={x.datasets} rowKey={(d) => d.urn} empty={t('impact.noDatasets')}
        columns={[
          { key: 'name', label: t('common:columns.name'), render: (d) => <Link to={datasetLink(d.urn)}>{d.name}</Link> },
          { key: 'kind', label: t('common:columns.kind'), render: (d) => t(`datasets.kinds.${d.kind}`, { defaultValue: d.kind }) },
          { key: 'owners', label: t('datasets.columns.owners'), className: 'small', render: (d) => (d.owners || []).map(nameOf).join(', ') },
        ]} />
      {x.downstream_flows.length > 0 && <>
        <h3>{t('impact.downstreamFlows', { count: x.downstream_flows.length })}</h3>
        <p className="small">{x.downstream_flows.map((f, i) => <span key={f.flow_id}>{i > 0 && ', '}<Link to={`/flows/${enc(f.flow_id)}`}>{f.flow_name}</Link></span>)}</p>
      </>}
      <h3>{t('impact.people', { count: x.people.length })}</h3>
      <p className="small">{x.people.map(nameOf).join(', ') || <span className="muted">{t('impact.nobody')}</span>}</p>
      {can('engineer') && x.people.length > 0 && <button onClick={tell}>{t('impact.notify.button')}</button>}
      {sent && <p className="small">{sent}</p>}
    </div>
  );
}

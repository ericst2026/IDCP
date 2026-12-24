import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { impactLine } from './Impact.jsx';
import { Badge, dialog, DocsButton, IconButton, Modal, OwnerCell, statusLabel, useAsync } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { LineageButton } from './Lineage.jsx';

const updatedOf = (f) => [f.updated_at, f.draft?.saved_at].filter(Boolean).map((t) => new Date(t).toISOString()).sort().pop() || null;

// [label, badge colour]: a schedule blue, a data-asset sensor teal
const trig = (f, t) => [f.schedule?.enabled && [t('flows.triggerCron', { cron: f.schedule.cron }), 'c-blue'], f.sensor?.enabled && [t('flows.triggerAsset', { asset: f.sensor.asset }), 'c-teal']].filter(Boolean);

export default function Flows() {
  const { t } = useTranslation('library');
  const flows = useAsync(() => api('/flows'));
  const { can, canEdit, user, nameOf } = useAuth();
  const mine = (f) => (f.owner === user?.email || (f.editors || []).includes(user?.email) ? 'mine' : 'others');
  /** Delete (hide) a flow; warns first when other flows are fed by what it publishes. */
  const removeFlow = async (f) => {
    const rel = await api(`/flows/${f._id}/relations`).catch(() => null);
    const fed = rel?.feeds?.length ? `

${t('flows.delete.warning', { list: rel.feeds.map((x) => t('flows.delete.feedsItem', { flow: x.flow_name, asset: x.asset })).join('; ') })}` : '';
    const line = await impactLine({ flow: f._id }, { t });
    if (!(await dialog.confirm({ title: t('flows.delete.title'), danger: true, confirmLabel: t('shared.delete'), message: <>{`${t('flows.delete.message', { name: f.name })}${fed}`}{line}</> }))) return;
    try {
      await api(`/flows/${f._id}`, { method: 'DELETE' });
      flows.reload();
    } catch (e) {
      await dialog.alert({ title: t('shared.notDeleted'), message: e.message });
    }
  };
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    if (!name.trim()) {
      setError(t('flows.create.nameRequired'));
      return;
    }
    try {
      const f = await api('/flows', { method: 'POST', body: { name: name.trim(), description } });
      navigate(`/flows/${f._id}`);
    } catch (e) {
      setError(e.message);
    }
  };

  const triggerLabels = { cron: t('flows.filters.triggerCron'), asset: t('flows.filters.triggerAsset'), manual: t('flows.filters.triggerManual') };
  return (
    <div>
      <div className="row">
        <h1>{t('flows.title')}</h1>
        <span className="spacer" />
        {can('engineer') && <button className="primary" onClick={() => setCreating(true)}>{t('flows.new')}</button>}
      </div>
      <p className="muted">{t('flows.intro')}</p>
      <DataTable id="flows" remember rows={flows.data} rowKey={(f) => f._id} defaultSort={{ key: 'updated_at', dir: -1 }} searchPlaceholder={t('flows.search')}
        empty={t('flows.empty')} onRowClick={(f) => navigate(`/flows/${f._id}`)}
        columns={[
          { key: 'name', label: t('common:columns.name'), render: (f) => <Link to={`/flows/${f._id}`}>{f.name}</Link> },
          // the latest published version (none yet: only a working copy)
          { key: 'latest_version', label: t('common:columns.version'), render: (f) => (f.latest_version ? `v${f.latest_version}` : <span className="small muted">{t('common:columns.notPublished')}</span>) },
          { key: 'triggers', label: t('flows.columns.triggers'), className: 'small', sort: (f) => trig(f, t).join(' ') || null, search: (f) => trig(f, t).join(' '),
            render: (f) => trig(f, t).map(([x, c]) => <Badge key={x} s={c}>{x}</Badge>) },
          { key: 'last_run', label: t('flows.columns.lastRun'), sort: (f) => f.last_run?.at, search: (f) => (f.last_run ? `${f.last_run.status} ${statusLabel(f.last_run.status)}` : ''),
            render: (f) => (f.last_run ? <><Badge s={f.last_run.status} /> <span className="small muted">{fmtTime(f.last_run.at)}</span></> : <span className="muted">—</span>) },
          { key: 'owner', label: t('common:columns.owner'), search: (f) => [f.owner, ...(f.editors || [])].map((e) => `${e} ${nameOf(e)}`).join(' '), sort: (f) => nameOf(f.owner), render: (f) => <OwnerCell owner={f.owner} editors={f.editors} /> },
          // last change: the flow itself or its working copy, whichever is newer (ISO times sort as text)
          { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', sort: (f) => updatedOf(f), render: (f) => (updatedOf(f) ? fmtTime(updatedOf(f)) : '—') },
          { key: 'description', label: t('common:columns.description'), className: 'small', render: (f) => <div className="clamp2 prewrap" title={f.description}>{f.description}</div> },
          { key: 'actions', label: '', sortable: false, className: 'actions', render: (f) => (<>
            <DocsButton href={f.docs_link} />
            <LineageButton node={`flow:${f._id}`} side="left" />
            {canEdit(f.owner) && <IconButton icon="trash" danger label={t('flows.delete.title')} tip={t('flows.delete.tip')} onClick={(e) => { e.stopPropagation(); removeFlow(f); }} />}
          </>) },
        ]}
        filters={[
          { key: 'mine', label: t('flows.filters.mine'), options: optionsOf(flows.data, mine, (v) => t(`flows.filters.${v}`)), test: (f, v) => mine(f) === v },
          { key: 'last', label: t('flows.filters.lastRun'), options: optionsOf(flows.data, (f) => f.last_run?.status || 'never', (v) => (v === 'never' ? t('flows.filters.never') : statusLabel(v))), test: (f, v) => (f.last_run?.status || 'never') === v },
          { key: 'trigger', label: t('flows.filters.trigger'), options: optionsOf(flows.data, (f) => (f.schedule?.enabled ? 'cron' : f.sensor?.enabled ? 'asset' : 'manual'),
            (v) => triggerLabels[v]),
          test: (f, v) => (f.schedule?.enabled ? 'cron' : f.sensor?.enabled ? 'asset' : 'manual') === v },
        ]} />
      {creating && (
        <Modal narrow title={t('flows.create.title')} onClose={() => setCreating(false)}
          footer={<><button onClick={() => setCreating(false)}>{t('shared.cancel')}</button><button className="primary" onClick={create}>{t('flows.create.submit')}</button></>}>
          <label className="field">{t('flows.create.name')}<input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label className="field">{t('flows.create.description')}<textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          {error && <p className="error">{error}</p>}
        </Modal>
      )}
    </div>
  );
}

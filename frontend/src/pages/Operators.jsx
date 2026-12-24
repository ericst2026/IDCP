import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { api, enc, fmtTime, operatorKind } from '../api.js';
import { useAuth } from '../auth.jsx';
import { impactLine } from './Impact.jsx';
import { Badge, dialog, DocsButton, IconButton, OwnerCell, useAsync } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { summaryOf } from '../markdown.js';
import CuratorImport from './CuratorImport.jsx';

const KIND = operatorKind;

export default function Operators() {
  const { t } = useTranslation('library');
  const navigate = useNavigate();
  const ops = useAsync(() => api('/operators'));
  const { can, canEdit, user, nameOf } = useAuth();
  const mine = (o) => (o.owner === user?.email || (o.editors || []).includes(user?.email) ? 'mine' : 'others');
  // official operators: admins delete them; custom ones: their owner or an admin
  const mayDelete = (o) => (o.official ? can('admin') : canEdit(o.owner));
  const removeOp = async (o) => {
    const line = await impactLine({ operator: o.name }, { t });
    if (!(await dialog.confirm({ title: t('operator.delete.title'), danger: true, confirmLabel: t('shared.delete'),
      message: <>{t('operator.delete.message', { name: o.name })}{line}</> }))) return;
    try {
      await api(`/operators/${enc(o.name)}`, { method: 'DELETE' });
      ops.reload();
    } catch (e) {
      await dialog.alert({ title: t('shared.notDeleted'), message: e.message });
    }
  };
  const fileRef = useRef(null);
  const [msg, setMsg] = useState('');
  const [curator, setCurator] = useState(false);

  const upload = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    try {
      const r = await api('/operators/upload', { method: 'POST', form });
      setMsg(t('operators.uploadDone', { list: r.created.map((c) => `${c.name}@${c.version}`).join(', ') }));
      ops.reload();
    } catch (e) {
      setMsg(t('operators.uploadFailed', { error: e.message }));
    }
    fileRef.current.value = '';
  };

  return (
    <div>
      <div className="row">
        <h1>{t('operators.title')}</h1>
        <span className="spacer" />
        {can('engineer') && (
          <>
            <input ref={fileRef} type="file" accept=".zip" style={{ display: 'none' }} onChange={(e) => upload(e.target.files[0])} />
            <button onClick={() => fileRef.current.click()}>{t('operators.upload')}</button>
            {can('admin') && <button onClick={() => setCurator(true)}>{t('operators.importCurator')}</button>}
            <Link to="/operators/new"><button className="primary">{t('operators.new')}</button></Link>
          </>
        )}
      </div>
      <p className="muted">
        <Trans t={t} i18nKey="operators.intro" components={{ b: <b />, code: <code /> }} />
      </p>
      {msg && <div className="banner">{msg}</div>}
      {curator && <CuratorImport onClose={() => setCurator(false)} onDone={() => ops.reload()} />}
      <DataTable id="operators" remember rows={ops.data} rowKey={(o) => o.name} searchPlaceholder={t('operators.search')}
        empty={t('operators.empty')} onRowClick={(o) => navigate(`/operators/${enc(o.name)}`)}
        columns={[
          { key: 'name', label: t('common:columns.name'), render: (o) => <Link to={`/operators/${enc(o.name)}`}>{o.name}</Link> },
          { key: 'kind', label: t('common:columns.kind'), sort: KIND, search: KIND,
            render: (o) => <><Badge s={KIND(o)}>{t(`shared.kind.${KIND(o)}`)}</Badge> {o.status !== 'active' && <Badge s={o.status} />}</> },
          { key: 'shape', label: t('operators.columns.shape'), render: (o) => <span className={`shape shape-${o.shape}`}>{o.shape}</span> },
          { key: 'latest_version', label: t('common:columns.version') },
          { key: 'owner', label: t('common:columns.owner'), search: (o) => [o.owner, ...(o.editors || [])].map((e) => `${e} ${nameOf(e)}`).join(' '), sort: (o) => nameOf(o.owner), render: (o) => <OwnerCell owner={o.owner} editors={o.editors} /> },
          { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', sort: (o) => o.updated_at || o.created_at || '', render: (o) => fmtTime(o.updated_at || o.created_at) },
          { key: 'description', label: t('common:columns.description'), className: 'small', render: (o) => <div className="clamp2" title={summaryOf(o.description)}>{summaryOf(o.description)}</div> },
          { key: 'actions', label: '', sortable: false, className: 'actions', render: (o) => (<>
            <DocsButton href={o.docs_link} />
            {mayDelete(o) && <IconButton icon="trash" danger label={t('operator.delete.title')} tip={t('operator.delete.tip')} onClick={(e) => { e.stopPropagation(); removeOp(o); }} />}
          </>) },
        ]}
        filters={[
          { key: 'kind', label: t('operators.filters.kind'), options: optionsOf(ops.data, KIND, (v) => t(`shared.kind.${v}`)), test: (o, v) => KIND(o) === v },
          { key: 'shape', label: t('operators.filters.shape'), options: optionsOf(ops.data, (o) => o.shape), test: (o, v) => o.shape === v },
          { key: 'mine', label: t('operators.filters.mine'), options: optionsOf(ops.data, mine, (v) => t(`operators.filters.${v}`)), test: (o, v) => mine(o) === v },
          { key: 'status', label: t('operators.filters.status'), options: optionsOf(ops.data, (o) => o.status), test: (o, v) => o.status === v },
        ]} />
    </div>
  );
}

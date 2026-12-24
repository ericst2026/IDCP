import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { api, enc, fmtTime, operatorKind } from '../api.js';
import { useAuth } from '../auth.jsx';
import { impactLine } from './Impact.jsx';
import UsedBy, { UsedInRuns } from '../UsedBy.jsx';
import { Badge, CoEditors, Crumbs, dialog, DocsButton, IconButton, Modal, SearchSelect, useAsync } from '../components.jsx';
import RequirementsCheck from './RequirementsCheck.jsx';
import { renderMarkdown } from '../markdown.js';
import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { markdown } from '@codemirror/lang-markdown';
import { useScheme } from '../theme.js';

export default function OperatorDetail() {
  const { t } = useTranslation('library');
  const { name } = useParams();
  const op = useAsync(() => api(`/operators/${enc(name)}`), [name]);
  const { can, canEdit, nameOf } = useAuth();
  const [version, setVersion] = useState(null);
  const [source, setSource] = useState(null);
  const [error, setError] = useState('');
  const [handOver, setHandOver] = useState(false);
  const [usage, setUsage] = useState(false); // the "Used by flows" table
  const [runs, setRuns] = useState(false); // the "Used in runs" table
  const navigate = useNavigate();

  const v = op.data?.versions?.find((x) => x.version === version) || op.data?.versions?.[0];
  useEffect(() => {
    if (!v) return;
    api(`/operators/${enc(name)}/versions/${v.version}/source`).then(setSource).catch(() => setSource(null));
  }, [name, v?.version]);

  if (!op.data) return <p className="muted">{op.error?.message || t('shared.loading')}</p>;
  const yank = async () => {
    const reason = await dialog.prompt({ title: t('operatorDetail.yank.title', { ref: `${name}@${v.version}` }), message: t('operatorDetail.yank.message'), label: t('operatorDetail.yank.reason') });
    if (reason === null) return;
    setError('');
    try { await api(`/operators/${enc(name)}/versions/${v.version}/yank`, { method: 'POST', body: { reason } }); } catch (e) { setError(e.message); }
    op.reload();
  };
  // a version yanked by mistake: new runs may use it again
  const unyank = async () => {
    if (!(await dialog.confirm({ title: t('operatorDetail.unyank.title', { ref: `${name}@${v.version}` }), message: t('operatorDetail.unyank.message'), confirmLabel: t('operatorDetail.unyank.button') }))) return;
    setError('');
    try { await api(`/operators/${enc(name)}/versions/${v.version}/unyank`, { method: 'POST' }); } catch (e) { setError(e.message); }
    op.reload();
  };
  const official = !!op.data.official;
  // official operators: only admins change them; custom ones: their owner or an admin
  const mayEdit = official ? can('admin') : canEdit(op.data.owner, op.data.editors);
  const setOfficial = async (on) => {
    setError('');
    try {
      await api(`/operators/${enc(name)}/official`, { method: 'POST', body: { official: on } });
      op.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const openFile = (path) => api(`/operators/${enc(name)}/versions/${v.version}/source`, { query: { path } }).then(setSource);

  return (
    <div>
      <Crumbs items={[{ to: '/operators', label: t('common:nav.operators') }, { label: name }]} />
      <div className="row">
        <h1>{name}</h1>
        <Badge s={operatorKind(op.data)}>{t(`shared.kind.${operatorKind(op.data)}`)}</Badge>
        <span className={`shape shape-${op.data.shape}`}>{op.data.shape}</span>
        <span className="spacer" />
        <div className="icon-row">
        <DocsButton href={op.data.docs_link} side="bottom" />
        <IconButton icon="usedBy" side="bottom" label={t('operatorDetail.usedBy.label')} tip={t('operatorDetail.usedBy.tip')} onClick={() => setUsage(true)} />
        <IconButton icon="runs" side="bottom" label={t('operatorDetail.usedInRuns.label')} tip={t('operatorDetail.usedInRuns.tip')} onClick={() => setRuns(true)} />
        {mayEdit && (
          <IconButton icon="trash" danger side="bottom" label={t('operator.delete.title')} tip={t('operator.delete.tip')} onClick={async () => {
            const line = await impactLine({ operator: name }, { t });
            if (!(await dialog.confirm({ title: t('operator.delete.title'), danger: true, confirmLabel: t('shared.delete'), message: <>{t('operator.delete.message', { name })}{line}</> }))) return;
            setError('');
            try { await api(`/operators/${enc(name)}`, { method: 'DELETE' }); navigate('/operators'); } catch (e) { setError(e.message); }
          }} />
        )}
        </div>
      </div>
      {op.data.description
        ? <Description md={op.data.description} />
        : <p className="muted"><i>{t('operatorDetail.noDescription')}</i></p>}
      {op.data.seed_available && can('admin') && (
        <div className="banner">
          <Trans t={t} i18nKey="operatorDetail.seed.banner" values={{ version: op.data.seed_available }} components={{ b: <b /> }} />{' '}
          <button className="small" onClick={async () => { setError(''); try { await api(`/operators/${enc(name)}/install-seed`, { method: 'POST' }); op.reload(); } catch (e) { setError(e.message); } }}>
            {t('operatorDetail.seed.install', { version: op.data.seed_available })}
          </button>
        </div>
      )}
      <p className="small">
        <Trans t={t} i18nKey="operatorDetail.owner.label" values={{ owner: nameOf(op.data.owner) || '—' }} components={{ b: <b /> }} />
        {' · '}
        {official
          ? (op.data.official_by
            ? t('operatorDetail.owner.officialMarked', { by: nameOf(op.data.official_by), time: fmtTime(op.data.official_at) })
            : t('operatorDetail.owner.officialAdmin'))
          : t('operatorDetail.owner.custom')}
        {can('admin') && (
          <>
            {' '}
            <button className="small" onClick={() => setOfficial(!official)}>{official ? t('operatorDetail.owner.removeOfficial') : t('operatorDetail.owner.markOfficial')}</button>{' '}
            <button className="small" onClick={() => setHandOver(true)}>{t('operatorDetail.owner.change')}</button>
          </>
        )}
      </p>
      {!official && (
        <CoEditors owner={op.data.owner} editors={op.data.editors || []} path={`/operators/${enc(name)}/editors`} mayManage={canEdit(op.data.owner)} onSaved={() => op.reload()} />
      )}
      {error && <p className="error">{error}</p>}
      <div className="row">
        <span>{t('operatorDetail.version')}</span>
        <SearchSelect value={v?.version} style={{ width: 200 }} options={op.data.versions.map((x) => ({ value: x.version, label: x.status === 'yanked' ? t('operatorDetail.versionYanked', { version: x.version }) : x.version }))} onChange={setVersion} />
        {v && <span title={v.status === 'yanked' ? v.yanked_reason || '' : ''}><Badge s={v.status} /></span>}
        {v && mayEdit && v.status === 'active' && <button className="danger small" onClick={yank}>{t('operatorDetail.yank.button')}</button>}
        {v && mayEdit && v.status === 'yanked' && <button className="small" onClick={unyank}>{t('operatorDetail.unyank.button')}</button>}
        <span className="spacer" />
        {op.data.draft && (
          <span className="badge pending" title={t('operatorDetail.draft.tip')}>
            {t('operatorDetail.draft.badge', { time: fmtTime(op.data.draft.saved_at), user: nameOf(op.data.draft.saved_by) })}
          </span>
        )}
        {v && mayEdit && (
          <Link to={`/operators/new?from=${enc(name)}`}><button className="primary">{t('operatorDetail.edit')}</button></Link>
        )}
        {v && can('engineer') && <Link to={`/operators/new?from=${enc(name)}&version=${v.version}&copy=1`}><button>{t('operatorDetail.copy')}</button></Link>}
      </div>
      {v && (
        <div className="grid2 op-layout" style={{ marginTop: 12 }}>
          {/* as tall as the code on the right; its own content scrolls inside it, like the code does */}
          <div className="card op-side"><div className="op-side-scroll">
            <h3>{t('operatorDetail.declarations.title')}</h3>
            <table>
              <tbody>
                <tr><td className="muted">{t('operatorDetail.declarations.input')}</td><td>{v.input_kind}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.output')}</td><td>{v.output_ext}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.level')}</td><td>{v.level === 2 ? t('shared.level.batch') : t('shared.level.item')}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.deterministic')}</td><td>{String(v.deterministic)}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.resources')}</td><td className="mono">{JSON.stringify(v.resources || {})}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.requirements')}</td><td>{v.requirements_check?.items?.length
                  ? <RequirementsCheck check={v.requirements_check} />
                  : <span className="mono">{(v.requirements || []).join(', ') || '—'}</span>}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.package')}</td><td className="mono small">{v.sha256 ? `${v.package || name} · ${v.sha256.slice(0, 12)}` : '—'}</td></tr>
                <tr><td className="muted">{t('operatorDetail.declarations.published')}</td><td className="small">{nameOf(v.published_by) || '—'} · {fmtTime(v.created_at)}{v.seeded ? ` · ${t('operatorDetail.declarations.seeded')}` : ''}</td></tr>
              </tbody>
            </table>
            <h3>{t('operatorDetail.params.title')}</h3>
            <table>
              <tbody>
                {Object.entries(v.params || {}).map(([k, p]) => (
                  <tr key={k}><td className="mono">{k}</td><td className="small">{p.description}<br /><span className="muted">{t('operatorDetail.params.default', { value: JSON.stringify(p.default) })}</span></td></tr>
                ))}
                {!Object.keys(v.params || {}).length && <tr><td className="muted">{t('operatorDetail.params.none')}</td></tr>}
              </tbody>
            </table>
            {v.changelog && <><h3>{t('operatorDetail.changelog')}</h3><p className="small">{v.changelog}</p></>}
          </div></div>
          <div>
            <div className="row small">
              {(source?.files || []).map((f) => (
                <button key={f} className={`small ${f === source.path ? 'primary' : ''}`} onClick={() => openFile(f)} disabled={!v.sha256}>{f}</button>
              ))}
            </div>
            <CodeView path={source?.path} text={source?.text} />
          </div>
        </div>
      )}
      {runs && (
        <Modal medium title={t('operatorDetail.usedInRuns.title', { name })} onClose={() => setRuns(false)}>
          <UsedInRuns operator={name} versions={(op.data.versions || []).map((x) => x.version)} />
        </Modal>
      )}
      {usage && (
        <Modal medium title={t('operatorDetail.usedBy.title', { name })} onClose={() => setUsage(false)}>
          <UsedBy bare query={{ operator: name }} empty={t('operatorDetail.usedBy.empty')} />
        </Modal>
      )}
      {handOver && <OwnerDialog name={name} owner={op.data.owner} onClose={() => setHandOver(false)} onSaved={() => { setHandOver(false); op.reload(); }} />}
    </div>
  );
}

/** Admins hand an operator or a flow to another engineer or admin. */
export function OwnerDialog({ name, owner, path, onClose, onSaved }) {
  const { t } = useTranslation('library');
  const users = useAsync(() => api('/users'));
  const { nameOf } = useAuth();
  const [to, setTo] = useState(owner || '');
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    try {
      await api(path || `/operators/${enc(name)}/owner`, { method: 'POST', body: { owner: to } });
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  const choices = (users.data || []).filter((u) => !u.disabled && u.role !== 'viewer');
  return (
    <Modal title={t('ownerDialog.title', { name })} narrow onClose={onClose}
      footer={<><button onClick={onClose}>{t('shared.cancel')}</button><button className="primary" disabled={!to || to === owner} onClick={save}>{t('ownerDialog.submit')}</button></>}>
      <p className="small muted">{t('ownerDialog.help')}</p>
      <label className="field">
        {t('ownerDialog.newOwner')}
        <SearchSelect value={to} display={(o) => (o ? o.label : nameOf(to) || '—')} onChange={setTo}
          options={choices.map((u) => ({ value: u.email, label: u.username || u.email, hint: `${u.name ? `${u.name} · ` : ''}${u.role}` }))} />
      </label>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}

/** A long description: its first paragraph, then the rest folded (Show more), so the page's versions stay in view. */
function Description({ md }) {
  const { t } = useTranslation('library');
  const [open, setOpen] = useState(false);
  const text = String(md || '').trim();
  const cut = text.search(/\n\s*\n/);
  const rest = cut > 0 ? text.slice(cut).trim() : '';
  return (
    <div className="op-description">
      <div className="doc-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(rest ? text.slice(0, cut) : text) }} />
      {rest && open && <div className="doc-body op-description-more" dangerouslySetInnerHTML={{ __html: renderMarkdown(rest) }} />}
      {rest && <button className="link small" onClick={() => setOpen((o) => !o)}>{open ? t('operatorDetail.description.less') : t('operatorDetail.description.more')}
</button>}
    </div>
  );
}

/** A package file, read-only, highlighted by its type (Python, YAML, Markdown), with line numbers. */
function CodeView({ path, text }) {
  const scheme = useScheme();
  const ext = String(path || '').split('.').pop().toLowerCase();
  const lang = ext === 'py' ? [python()] : ext === 'yaml' || ext === 'yml' ? [yaml()] : ext === 'md' ? [markdown()] : [];
  return (
    <div className="code-view">
      <CodeMirror value={text || ''} theme={scheme} extensions={lang} editable={false} readOnly height="600px"
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: false }} />
    </div>
  );
}

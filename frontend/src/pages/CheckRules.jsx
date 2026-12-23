// Check rules (Data catalog → Check rules): presets (a built-in rule with saved limits) and expression rules that
// quality checks name. Like operators: engineers make them, the owner and co-editors change them, admins mark them official.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, CoEditors, Crumbs, dialog, IconButton, OwnerCell, useAsync } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { checkLabel, ChecksEditor, forgetCheckRules } from '../Checks.jsx';

export const RULE_KINDS = ['preset', 'row', 'dataset'];
const KIND_BADGE = { preset: 'c-blue', row: 'c-teal', dataset: 'c-violet' };
const kindOf = (r) => (r.official ? 'official' : 'custom');

/** The rule's definition in one line: a preset's built-in rule and limits, or the expression. */
function Definition({ r }) {
  const { t } = useTranslation('editor');
  return r.kind === 'preset'
    ? <span className="small">{checkLabel(t, r.base || {})}{r.base?.scope === 'dataset' && <span className="muted"> · {t('checks.scope.dataset')}</span>}</span>
    : <code className="small check-def" title={r.expression}>{r.expression}</code>;
}

export default function CheckRules() {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  const rules = useAsync(() => api('/check-rules'));
  const { can, user } = useAuth();
  const mine = (r) => (r.owner === user?.email || (r.editors || []).includes(user?.email) ? 'mine' : 'others');
  const mayDelete = (r) => (r.official ? can('admin') : can('admin') || (can('engineer') && r.owner === user?.email));
  const remove = async (r) => {
    if (!(await dialog.confirm({ title: t('checkRules.delete.title'), danger: true, confirmLabel: t('common:actions.delete'), message: t('checkRules.delete.message', { name: r.name }) }))) return;
    try {
      await api(`/check-rules/${enc(r.name)}`, { method: 'DELETE' });
      forgetCheckRules();
      rules.reload();
    } catch (e) {
      await dialog.alert({ title: t('checkRules.delete.failed'), message: e.message });
    }
  };
  return (
    <div>
      <div className="row">
        <h1>{t('checkRules.title')}</h1>
        <span className="spacer" />
        {can('engineer') && <Link to="/check-rules/new"><button className="primary">{t('checkRules.new')}</button></Link>}
      </div>
      <p className="muted">{t('checkRules.intro')}</p>
      <DataTable id="check-rules" remember rows={rules.data} rowKey={(r) => r.name} searchPlaceholder={t('checkRules.search')}
        empty={t('checkRules.empty')} onRowClick={(r) => navigate(`/check-rules/${enc(r.name)}`)}
        columns={[
          { key: 'name', label: t('common:columns.name'), render: (r) => <Link to={`/check-rules/${enc(r.name)}`}>{r.name}</Link> },
          { key: 'kind', label: t('common:columns.kind'), search: (r) => `${r.kind} ${kindOf(r)}`,
            render: (r) => <><Badge s={KIND_BADGE[r.kind]}>{t(`checkRules.kinds.${r.kind}`)}</Badge> {r.official && <Badge s="up">{t('checkRules.official')}</Badge>}</> },
          { key: 'definition', label: t('checkRules.columns.definition'), sortable: false, search: (r) => r.expression || r.base?.check || '', render: (r) => <Definition r={r} /> },
          { key: 'latest_version', label: t('common:columns.version') },
          { key: 'owner', label: t('common:columns.owner'), render: (r) => <OwnerCell owner={r.owner} editors={r.editors} /> },
          { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', render: (r) => fmtTime(r.updated_at) },
          { key: 'description', label: t('common:columns.description'), className: 'small', render: (r) => <div className="clamp2" title={r.description}>{r.description}</div> },
          { key: 'actions', label: '', sortable: false, className: 'actions', render: (r) => mayDelete(r) && (
            <IconButton icon="trash" danger label={t('checkRules.delete.title')} onClick={(e) => { e.stopPropagation(); remove(r); }} />
          ) },
        ]}
        filters={[
          { key: 'kind', label: t('checkRules.filters.kind'), options: optionsOf(rules.data, (r) => r.kind, (v) => t(`checkRules.kinds.${v}`)), test: (r, v) => r.kind === v },
          { key: 'official', label: t('checkRules.filters.official'), options: optionsOf(rules.data, kindOf, (v) => t(`checkRules.${v}`)), test: (r, v) => kindOf(r) === v },
          { key: 'mine', label: t('checkRules.filters.whose'), options: optionsOf(rules.data, mine, (v) => t(`checkRules.filters.${v}`)), test: (r, v) => mine(r) === v },
        ]} />
    </div>
  );
}

/** An expression, parsed by the server as you type: where it stops, with a caret under the position. */
function ExpressionInput({ kind, value, onChange, disabled }) {
  const { t } = useTranslation('data');
  const [check, setCheck] = useState(null);
  useEffect(() => {
    if (!value.trim()) { setCheck(null); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      api('/check-rules/validate', { method: 'POST', body: { kind, expression: value } }).then((r) => live && setCheck(r)).catch(() => live && setCheck(null));
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [kind, value]);
  return (
    <div className="field">
      <span>{t(`checkRules.expression.${kind}`)}</span>
      <textarea className="mono" rows={4} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)} placeholder={t(`checkRules.expression.${kind}Example`)} spellCheck={false} />
      {check?.ok && <span className="small" style={{ color: 'var(--ok)' }}>{t('checkRules.expression.ok')}</span>}
      {check?.error && <>
        <span className="error small">{check.error}</span>
        {Number.isInteger(check.pos) && <pre className="small mono" style={{ margin: 0 }}>{value.split('\n').join(' ')}{'\n'}{' '.repeat(Math.min(check.pos, value.length))}^</pre>}
      </>}
      <span className="help">{t(`checkRules.expression.${kind}Help`)}</span>
    </div>
  );
}

/** The form of a rule's definition (and its name and kind when it is new). */
function RuleForm({ initial, isNew, onDone, onCancel }) {
  const { t } = useTranslation('data');
  const [f, setF] = useState(() => ({ name: '', kind: 'preset', description: '', expression: '', base: { check: 'min_rows', args: { min: 1 }, severity: 'error' }, ...initial }));
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  const set = (k, v) => setF({ ...f, [k]: v });
  const save = async () => {
    setError('');
    const def = f.kind === 'preset' ? { base: (({ severity, ...b }) => b)(f.base) } : { expression: f.expression };
    try {
      const r = isNew
        ? await api('/check-rules', { method: 'POST', body: { name: f.name.trim(), kind: f.kind, description: f.description, ...def } })
        : await api(`/check-rules/${enc(f.name)}`, { method: 'PUT', body: { description: f.description, ...def } });
      forgetCheckRules();
      onDone(r);
    } catch (e) { setError(e.message); }
  };
  return (
    <div className="card">
      {isNew && <>
        <label className="field"><span>{t('common:columns.name')}</span><input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="max-empty-notes" /><span className="help">{t('checkRules.nameHelp')}</span></label>
        <label className="field"><span>{t('common:columns.kind')}</span>
          <select value={f.kind} onChange={(e) => set('kind', e.target.value)}>{RULE_KINDS.map((k) => <option key={k} value={k}>{t(`checkRules.kinds.${k}`)}</option>)}</select>
          <span className="help">{t(`checkRules.kindHelp.${f.kind}`)}</span>
        </label>
      </>}
      <label className="field"><span>{t('common:columns.description')}</span><textarea rows={2} value={f.description} onChange={(e) => set('description', e.target.value)} /><span className="help">{t('checkRules.descriptionHelp')}</span></label>
      {f.kind === 'preset'
        ? <div className="field"><span>{t('checkRules.base')}</span>
          <ChecksEditor value={[f.base]} onChange={(list) => set('base', list[0])} builtinOnly single scopes onProblems={(list) => setBlocked(list.some((p) => p.level === 'error'))} />
          <span className="help">{t('checkRules.baseHelp')}</span></div>
        : <ExpressionInput kind={f.kind} value={f.expression} onChange={(v) => set('expression', v)} />}
      {!isNew && <p className="small muted">{t('checkRules.newVersionNote')}</p>}
      <div className="row"><button className="primary" disabled={blocked || (isNew && !f.name.trim())} onClick={save}>{t('common:actions.save')}</button><button onClick={onCancel}>{t('common:actions.cancel')}</button></div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** /check-rules/new: a new rule. */
export function NewCheckRule() {
  const { t } = useTranslation('data');
  const navigate = useNavigate();
  return (
    <div>
      <Crumbs items={[{ to: '/check-rules', label: t('checkRules.title') }, { label: t('checkRules.new') }]} />
      <h1>{t('checkRules.new')}</h1>
      <RuleForm isNew onDone={(r) => navigate(`/check-rules/${enc(r.name)}`)} onCancel={() => navigate('/check-rules')} />
    </div>
  );
}

/** /check-rules/:name: the rule, its versions, where it is used; change it, its co-editors, the official mark. */
export function CheckRuleDetail() {
  const { t } = useTranslation('data');
  const { name } = useParams();
  const navigate = useNavigate();
  const r = useAsync(() => api(`/check-rules/${enc(name)}`), [name]);
  const { can, canEdit, nameOf, user } = useAuth();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  if (!r.data) return <p className="muted">{r.error?.message || t('common:loading', { defaultValue: '…' })}</p>;
  const x = r.data;
  const mayEdit = x.official ? can('admin') : canEdit(x.owner, x.editors);
  const mayManage = x.official ? can('admin') : can('admin') || (can('engineer') && x.owner === user?.email);
  const official = async () => {
    setError('');
    try {
      await api(`/check-rules/${enc(name)}/official`, { method: 'POST', body: { official: !x.official } });
      forgetCheckRules();
      r.reload();
    } catch (e) { setError(e.message); }
  };
  const remove = async () => {
    if (!(await dialog.confirm({ title: t('checkRules.delete.title'), danger: true, confirmLabel: t('common:actions.delete'), message: t('checkRules.delete.message', { name }) }))) return;
    try {
      await api(`/check-rules/${enc(name)}`, { method: 'DELETE' });
      forgetCheckRules();
      navigate('/check-rules');
    } catch (e) { setError(e.message); }
  };
  return (
    <div>
      <Crumbs items={[{ to: '/check-rules', label: t('checkRules.title') }, { label: name }]} />
      <div className="row">
        <h1>{name}</h1>
        <Badge s={KIND_BADGE[x.kind]}>{t(`checkRules.kinds.${x.kind}`)}</Badge>
        {x.official && <Badge s="up">{t('checkRules.official')}</Badge>}
        <span className="small muted">v{x.latest_version}</span>
        <span className="spacer" />
        {mayEdit && !editing && <button onClick={() => setEditing(true)}>{t('checkRules.edit')}</button>}
        {can('admin') && <button onClick={official}>{x.official ? t('checkRules.unmarkOfficial') : t('checkRules.markOfficial')}</button>}
        {mayManage && <IconButton icon="trash" danger label={t('checkRules.delete.title')} onClick={remove} />}
      </div>
      {error && <p className="error">{error}</p>}
      {editing
        ? <RuleForm initial={{ name: x.name, kind: x.kind, description: x.description || '', expression: x.expression || '', ...(x.base && { base: { ...x.base, severity: 'error' } }) }}
          onDone={() => { setEditing(false); r.reload(); }} onCancel={() => setEditing(false)} />
        : <div className="card">
          <table className="kv"><tbody>
            <tr><td>{t('common:columns.description')}</td><td>{x.description || <span className="muted">—</span>}</td></tr>
            <tr><td>{t('checkRules.columns.definition')}</td><td><Definition r={x} /></td></tr>
            <tr><td>{t('common:columns.owner')}</td><td>{nameOf(x.owner)}</td></tr>
            <tr><td>{t('common:columns.updated')}</td><td className="small">{fmtTime(x.updated_at)}{x.updated_by && ` · ${nameOf(x.updated_by)}`}</td></tr>
          </tbody></table>
          <p className="help">{t(`checkRules.kindHelp.${x.kind}`)}</p>
        </div>}
      <CoEditors owner={x.owner} editors={x.editors || []} path={`/check-rules/${enc(name)}/editors`} mayManage={mayManage} onSaved={() => r.reload()} />
      <h3>{t('checkRules.usedBy')}</h3>
      {x.used_by.length === 0
        ? <p className="small muted">{t('checkRules.notUsed')}</p>
        : <ul className="small">
          {x.used_by.map((u) => (u.type === 'dataset'
            ? <li key={u.urn}>{t('checkRules.usedByDataset')} <Link to={`/datasets/${u.urn}`}>{u.name}</Link> <span className="muted">({u.versions.map((v) => `v${v}`).join(', ')})</span></li>
            : <li key={u.flow_id}>{t('checkRules.usedByFlow')} <Link to={`/flows/${u.flow_id}`}>{u.flow_name}</Link> <span className="muted">({u.uses.map((w) => `${w.step} · ${w.in} · v${w.version}`).join('; ')})</span></li>))}
        </ul>}
      <h3>{t('checkRules.versions')}</h3>
      <DataTable id="check-rule-versions" compact rows={x.versions} rowKey={(v) => v._id} defaultSort={{ key: 'version', dir: -1 }}
        columns={[
          { key: 'version', label: t('common:columns.version'), render: (v) => `v${v.version}` },
          { key: 'definition', label: t('checkRules.columns.definition'), sortable: false, render: (v) => <Definition r={{ ...v, kind: x.kind }} /> },
          { key: 'created_by', label: t('checkRules.columns.by'), render: (v) => nameOf(v.created_by) },
          { key: 'created_at', label: t('checkRules.columns.when'), className: 'small muted', render: (v) => fmtTime(v.created_at) },
        ]} />
    </div>
  );
}

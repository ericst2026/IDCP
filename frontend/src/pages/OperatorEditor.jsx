import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { api, enc, fmtClock } from '../api.js';
import { useAuth } from '../auth.jsx';
import { impactLine } from './Impact.jsx';
import { Crumbs, dialog, IconButton } from '../components.jsx';
import { TEMPLATES } from '../editor/model.js';
import { useScheme } from '../theme.js';
import RequirementsCheck from './RequirementsCheck.jsx';

/**
 * Create an operator in the browser — no zip. /operators/new                      a new operator
 *                                            /operators/new?from=x&version=v     a new version of x
 *                                            /operators/new?from=x&copy=1        a new operator copied from x
 * The server builds the package and publishes it like an upload (immutable versions, static checks).
 */
const SHAPES = ['map', 'split', 'merge', 'aggregate', 'sink', 'source']; // labels: operatorEditor.shapes.<shape>

/** Set `shape = "x"` in the operator class: replace the line, or add it after the class line (and docstring).
 * Returns null when shape is assigned together with other names (shape, input_kind = ...). */
export function withShape(code, shape) {
  const line = /^([ \t]+)shape\s*=\s*(['"])\w*\2[ \t]*(#[^\n]*)?$/m;
  if (line.test(code)) return code.replace(line, `$1shape = "${shape}"`);
  if (/^[ \t]+shape\s*,|,\s*shape\s*(,|=)/m.test(code)) return null;
  const cls = /^class\s+\w+\s*\([^)]*\)\s*:[^\n]*\n/m.exec(code);
  if (!cls) return null;
  let at = cls.index + cls[0].length;
  const doc = /^([ \t]+)("""|''')[\s\S]*?\2[^\n]*\n/.exec(code.slice(at));
  if (doc) at += doc[0].length;
  return `${code.slice(0, at)}    shape = "${shape}"\n${code.slice(at)}`;
}

export default function OperatorEditor() {
  const { t } = useTranslation('library');
  const [query] = useSearchParams();
  const from = query.get('from');
  const copy = query.get('copy') === '1';
  const navigate = useNavigate();
  const { can } = useAuth();
  const scheme = useScheme();
  const [name, setName] = useState('');
  const [version, setVersion] = useState('0.1.0');
  const [description, setDescription] = useState('');
  const [docsLink, setDocsLink] = useState(''); // like the description: applies at once, not part of a version
  const [docsSaved, setDocsSaved] = useState('');
  const [requirements, setRequirements] = useState('');
  const [changelog, setChangelog] = useState('');
  const [code, setCode] = useState(TEMPLATES.map);
  const [cls, setCls] = useState('');
  const [check, setCheck] = useState(null);
  const [reqCheck, setReqCheck] = useState(null); // requirements: in the worker image, to install, or refused
  const [reqBusy, setReqBusy] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [detected, setDetected] = useState(null); // declarations read from the code as you type
  const [origOfficial, setOrigOfficial] = useState(false);
  const newVersionOf = from && !copy ? from : null;
  // editing an existing operator: its working copy (saved freely, no version) until Publish makes the next version
  const [draft, setDraft] = useState(null);
  const [latest, setLatest] = useState(null);
  const [latestInUse, setLatestInUse] = useState(true); // false: the latest version can be updated in place
  const [savedAt, setSavedAt] = useState(null);
  const [base, setBase] = useState(null); // the fields as loaded or last saved

  const loadFrom = async (useDraft) => {
    const op = await api(`/operators/${enc(from)}`);
    setLatest(op.latest_version);
    if (!copy) { setDocsLink(op.docs_link || ''); setDocsSaved(op.docs_link || ''); }
    setLatestInUse(op.latest_in_use !== false);
    setDraft(op.draft || null);
    const wanted = query.get('version');
    if (useDraft && !copy && !wanted && op.draft?.code) { // the saved working copy
      const f = [op.draft.code, op.draft.class || '', op.draft.description || '', (op.draft.requirements || []).join('\n'), op.draft.changelog || ''];
      [setCode, setCls, setDescription, setRequirements, setChangelog].forEach((set, i) => set(f[i]));
      setBase(JSON.stringify(f));
    } else {
      const v = op.versions.find((x) => x.version === wanted) || op.versions.find((x) => x.version === op.latest_version) || op.versions[0];
      if (!v) return op; // never published and no working copy: nothing to load
      const src = await api(`/operators/${enc(from)}/versions/${v.version}/source`);
      // the latest version starts from the operator's current description (it can be edited in place)
      const desc = (!wanted || v.version === op.latest_version) && !copy ? (op.description ?? v.description) : v.description;
      const f = [src.copy_text || src.text, src.class || v.class || '', desc || '', (v.requirements || []).join('\n'), ''];
      [setCode, setCls, setDescription, setRequirements, setChangelog].forEach((set, i) => set(f[i]));
      setBase(JSON.stringify(f));
    }
    setOrigOfficial(!!op.official);
    return op;
  };
  const snapshot = JSON.stringify([code, cls, description, requirements, changelog]);
  const dirty = Boolean(newVersionOf) && base !== null && snapshot !== base; // unsaved changes
  // Save: the latest version takes this code, same number, while no run has used it (then: publish the next version)
  const saveInPlace = async () => {
    setError('');
    setBusy(true);
    try {
      await api(`/operators/${enc(newVersionOf)}/update-latest`, {
        method: 'POST',
        body: { name: newVersionOf, description, code, class: cls || undefined, requirements: requirements.split('\n'), changelog, from_draft: true },
      });
      setDraft(null);
      setBase(snapshot);
      setSavedAt(new Date());
    } catch (e) {
      setError(e.message);
      if (e.details?.requirements_check) setReqCheck(e.details.requirements_check);
      if (/used by a run/.test(e.message)) setLatestInUse(true);
    } finally {
      setBusy(false);
    }
  };
  const discardDraft = async () => {
    if (!(await dialog.confirm({ title: t('operatorEditor.discard.title'), danger: true, confirmLabel: t('operatorEditor.discard.confirm'), message: t('operatorEditor.discard.message', { name: newVersionOf, version: latest }) }))) return;
    await api(`/operators/${enc(newVersionOf)}/draft`, { method: 'PUT', body: { draft: null } });
    await loadFrom(false);
  };

  useEffect(() => {
    if (!from) return;
    (async () => {
      const op = await loadFrom(true);
      if (copy) {
        setName(`${from}_copy`);
        setVersion('0.1.0');
      } else {
        setName(from);
        setVersion(op.next_version);
      }
    })().catch((e) => setError(e.message));
  }, [from, copy]);

  // suggest the next free version when typing a name
  useEffect(() => {
    if (newVersionOf || !name.trim()) return undefined;
    const t = setTimeout(() => api(`/operators/${enc(name)}/next-version`).then((r) => setVersion(r.version)).catch(() => {}), 400);
    return () => clearTimeout(t);
  }, [name, newVersionOf]);

  // read the declarations (shape, input, ...) from the code while typing: the server parses it, never runs it
  useEffect(() => {
    const t = setTimeout(() => api('/operators/inspect', { method: 'POST', body: { code, class: cls || undefined } })
      .then(setDetected).catch(() => setDetected(null)), 500);
    return () => clearTimeout(t);
  }, [code, cls]);
  const shape = detected?.shape || 'map';
  const pickShape = async (next) => {
    setError('');
    const untouched = !code.trim() || Object.values(TEMPLATES).includes(code);
    const crossesSource = (next === 'source') !== (shape === 'source');
    if (untouched || (crossesSource && await dialog.confirm({ title: t('operatorEditor.replace.title'), confirmLabel: t('operatorEditor.replace.confirm'),
      message: next === 'source' ? t('operatorEditor.replace.messageSource', { shape: next }) : t('operatorEditor.replace.messageOperator', { shape: next }) }))) {
      setCode(TEMPLATES[next]);
      setCheck(null);
      return;
    }
    if (crossesSource) return;
    const rewritten = withShape(code, next);
    if (rewritten === null) setError(t('operatorEditor.errors.shapeLine'));
    else {
      setCode(rewritten);
      setCheck(null);
    }
  };

  const runCheck = async () => {
    setError('');
    setReqCheck(null);
    const reqs = requirements.split('\n').map((x) => x.trim()).filter(Boolean);
    if (reqs.length) { // asks the Ray head (same packages as the workers) and the package index: a few seconds
      setReqBusy(true);
      api('/operators/check-requirements', { method: 'POST', body: { requirements: reqs } })
        .then(setReqCheck).catch((e) => setError(e.message)).finally(() => setReqBusy(false));
    }
    try {
      setCheck(await api('/operators/inspect', { method: 'POST', body: { code, class: cls || undefined } }));
    } catch (e) {
      setCheck(null);
      setError(e.message);
    }
  };
  const publish = async (inPlace = false) => {
    setError('');
    if (!name.trim()) {
      setError(t('operatorEditor.errors.nameRequired'));
      return;
    }
    if (newVersionOf && !inPlace) { // data catalog: what a new version reaches, before publishing it
      const line = await impactLine({ operator: newVersionOf, version }, { t });
      if (line && !(await dialog.confirm({ title: t('data:impact.publishTitle', { ref: `${newVersionOf}@${version}` }), confirmLabel: t('data:impact.publishConfirm'), message: line }))) return;
    }
    setBusy(true);
    try {
      await api(inPlace ? `/operators/${enc(newVersionOf)}/update-latest` : '/operators/create', {
        method: 'POST',
        body: { name: name.trim(), version, description, code, class: cls || undefined, requirements: requirements.split('\n'), changelog,
          from_draft: Boolean(newVersionOf), ...(newVersionOf ? {} : { docs_link: docsLink.trim() }) },
      });
      navigate(`/operators/${enc(name.trim())}`);
    } catch (e) {
      setError(e.message);
      if (e.details?.requirements_check) setReqCheck(e.details.requirements_check);
    } finally {
      setBusy(false);
    }
  };

  // a new operator is always custom; an admin marks it official on its page when it is ready
  const kind = newVersionOf && origOfficial ? 'official' : 'custom';
  const kindWhy = newVersionOf
    ? (origOfficial ? t('operatorEditor.kindWhy.staysOfficial') : t('operatorEditor.kindWhy.staysCustom'))
    : t('operatorEditor.kindWhy.new');

  if (!can('engineer')) return <p className="muted">{t('operatorEditor.engineerOnly')}</p>;
  return (
    <div>
      <Crumbs items={[{ to: '/operators', label: t('common:nav.operators') },
        ...(newVersionOf ? [{ to: `/operators/${enc(newVersionOf)}`, label: newVersionOf }, { label: t('operatorEditor.crumbEdit') }] : [{ label: t('operatorEditor.titleNew') }])]} />
      <div className="row">
        <h1>{newVersionOf ? <Trans t={t} i18nKey="operatorEditor.titleEdit" values={{ name: newVersionOf }} components={{ link: <Link to={`/operators/${enc(newVersionOf)}`} /> }} /> : t('operatorEditor.titleNew')}</h1>
        {newVersionOf && (dirty
          ? <span className="badge pending">{t('operatorEditor.status.unsaved')}</span>
          : (
            <span className={`badge ${latestInUse ? 'up' : 'c-blue'}`} title={latestInUse ? t('operatorEditor.status.usedTip', { version: latest }) : t('operatorEditor.status.unusedTip', { version: latest })}>
              {savedAt ? t('operatorEditor.status.savedTo', { version: latest, time: fmtClock(savedAt) }) : `v${latest}`}{' · '}{latestInUse ? t('operatorEditor.status.used') : t('operatorEditor.status.unused')}
            </span>
          ))}
        <span className="spacer" />
        <button onClick={runCheck}>{t('operatorEditor.toolbar.check')}</button>
        {newVersionOf && draft && <button onClick={discardDraft} title={t('operatorEditor.toolbar.discardTip')}>{t('operatorEditor.toolbar.discard')}</button>}
        {newVersionOf && (
          <IconButton icon="save" side="bottom" label={t('operatorEditor.toolbar.save')} disabled={busy || !dirty || latestInUse} onClick={saveInPlace}
            tip={latestInUse ? t('operatorEditor.toolbar.saveTipUsed', { version: latest }) : t('operatorEditor.toolbar.saveTip', { version: latest })} />
        )}
        <button className="primary" disabled={busy || !name || !version} onClick={() => publish(false)}>{name ? t('operatorEditor.toolbar.publishRef', { ref: `${name}@${version}` }) : t('operatorEditor.toolbar.publish')}</button>
      </div>
      <p className="muted">
        <Trans t={t} i18nKey="operatorEditor.intro.logic" components={{ code: <code /> }} />
        {' '}{can('admin') ? t('operatorEditor.intro.admin') : t('operatorEditor.intro.engineer')}
        {' '}<Trans t={t} i18nKey="operatorEditor.intro.package" components={{ code: <code /> }} />
        {from && <>{' '}{t('operatorEditor.intro.copyNote')}</>}
      </p>
      {error && <div className="banner bad">{error}</div>}
      <div className="grid2" style={{ gridTemplateColumns: '1fr 340px', alignItems: 'start' }}>
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <CodeMirror value={code} theme={scheme} extensions={[python()]} onChange={(v) => { setCode(v); setCheck(null); }} height="600px" />
        </div>
        <div className="card">
          <label className="field">{t('operatorEditor.fields.name')}
            <input value={name} disabled={Boolean(newVersionOf)} onChange={(e) => setName(e.target.value)} placeholder="word_count" />
          </label>
          <label className="field">{t('operatorEditor.fields.version')}
            <input value={version} onChange={(e) => setVersion(e.target.value.trim())} />
          </label>
          <label className="field">{t('operatorEditor.fields.shape')}
            <select value={shape} onChange={(e) => pickShape(e.target.value)}>
              {SHAPES.map((k) => <option key={k} value={k}>{k} · {t(`operatorEditor.shapes.${k}`)}</option>)}
            </select>
          </label>
          <div className="field">
            {t('operatorEditor.fields.kind')}
            <span className="row">
              <span className={`badge ${kind}`}>{t(`shared.kind.${kind}`)}</span>
              <span className="help" style={{ flex: 1, fontWeight: 'normal' }}>{kindWhy}</span>
            </span>
          </div>
          <label className="field">{t('operatorEditor.fields.class')}
            <input value={cls} onChange={(e) => setCls(e.target.value.trim())} />
          </label>
          <label className="field">{t('operatorEditor.fields.description')}
            <textarea className="prose" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label className="field">{t('common:docsLink.field')}
            <input value={docsLink} placeholder="/docs/<page>#<section>" onChange={(e) => setDocsLink(e.target.value)}
              onBlur={async () => {
                if (!newVersionOf || docsLink.trim() === docsSaved) return; // a new operator: saved with it
                setError('');
                try {
                  const r = await api(`/operators/${enc(newVersionOf)}/docs-link`, { method: 'PATCH', body: { docs_link: docsLink.trim() } });
                  setDocsSaved(r.docs_link);
                } catch (e) { setError(e.message); }
              }} />
            <span className="help" style={{ fontWeight: 'normal' }}>{t('common:docsLink.help')}</span>
          </label>
          <label className="field">{t('operatorEditor.fields.requirements')}
            <textarea rows={3} value={requirements} onChange={(e) => { setRequirements(e.target.value); setReqCheck(null); }} />
            <span className="help" style={{ fontWeight: 'normal' }}>{reqBusy ? t('reqCheck.checking') : t('reqCheck.help')}</span>
          </label>
          <RequirementsCheck check={reqCheck} />
          <label className="field">{t('operatorEditor.fields.changelog')}
            <textarea className="prose" rows={2} value={changelog} onChange={(e) => setChangelog(e.target.value)} />
          </label>
          {check && (
            <>
              <h3>{t('operatorEditor.declarations.title')}</h3>
              <table>
                <tbody>
                  <tr><td className="muted">{t('operatorEditor.declarations.class')}</td><td className="mono">{check.class}</td></tr>
                  <tr><td className="muted">{t('operatorEditor.declarations.shape')}</td><td>{check.shape || 'map'}</td></tr>
                  <tr><td className="muted">{t('operatorEditor.declarations.input')}</td><td>{check.input_kind || 'file'}</td></tr>
                  <tr><td className="muted">{t('operatorEditor.declarations.output')}</td><td>{check.output_ext || '.json'}</td></tr>
                  <tr><td className="muted">{t('operatorEditor.declarations.level')}</td><td>{check.has_batch ? t('shared.level.batch') : t('shared.level.item')}</td></tr>
                  <tr><td className="muted">{t('operatorEditor.declarations.params')}</td>
<td className="mono small">{Object.keys(check.params || {}).join(', ') || '—'}</td></tr>
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

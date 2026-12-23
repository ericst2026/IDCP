/**
 * Data sources: a gallery of connectors, then a form built from the chosen connector's own fields (sections,
 * conditional fields, connection-string mode, file uploads, secrets with an admin-only "Show"), with Test and
 * Browse before saving. Saved data sources open in an explorer (browse + preview + how to use it in a flow) with a
 * Tables tab: what the last scan found (FoundTables.jsx). /datasources?open=<name>&tab=tables&find=<table> opens it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { api, downloadFile, enc, fmtBytes, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { impactLine } from './Impact.jsx';
import { Badge, CloseButton, dialog, IconButton, Modal, useAsync } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import UsedBy from '../UsedBy.jsx';
import { AddToCatalog } from './Datasets.jsx';
import { droppedFiles, uploadList, UploadProgress } from './Storage.jsx';
import FoundTables from '../FoundTables.jsx';

const MASK = '••••';
// capabilities shown on the connector cards (labels: dataSources.caps.<capability>)
const CAPS = ['records', 'stream', 'write', 'files', 'upload', 'incremental', 'browse'];

export const shown = (showIf, values) =>
  !showIf || Object.entries(showIf).every(([k, want]) => (Array.isArray(want) ? want : [want]).map(String).includes(String(values[k] ?? '')));

const defaultsOf = (c) => Object.fromEntries(c.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));
const urlMode = (c, s) => Boolean(c?.url_scheme) && (s._mode ? s._mode === 'url' : Boolean(s[c.url_field]));

/** scheme://user:pass@host:port/path?query  (several hosts allowed, as in MongoDB) */
export function parseConnString(str) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/(?:([^:@/]*)(?::([^@]*))?@)?([^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/i.exec(String(str || '').trim());
  if (!m) return null;
  const [, scheme, user, pass, hostPart, path, query] = m;
  const out = { scheme, username: user ? decodeURIComponent(user) : '', password: pass ? decodeURIComponent(pass) : '', path: path ? decodeURIComponent(path) : '', query: {} };
  if (hostPart.includes(',')) out.host = hostPart;
  else {
    const hp = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(hostPart);
    out.host = hp ? hp[1] : hostPart;
    if (hp?.[2]) out.port = Number(hp[2]);
  }
  for (const pair of (query || '').split('&').filter(Boolean)) {
    const [k, v = ''] = pair.split('=');
    out.query[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

function fieldsFromString(c, str, settings) {
  const p = parseConnString(str);
  if (!p) return null;
  const keys = new Set(c.fields.map((f) => f.key));
  const next = { ...settings };
  const put = (k, v) => keys.has(k) && v !== '' && v !== undefined && (next[k] = v);
  put('host', p.host);
  put('port', p.port);
  put('username', p.username);
  put('password', p.password);
  if (keys.has('database')) put('database', p.path.split('/')[0] || undefined);
  const rest = {};
  for (const [k, v] of Object.entries(p.query)) {
    const snake = k.replace(/[A-Z]/g, (x) => `_${x.toLowerCase()}`);
    if (keys.has(snake) && snake !== 'params') next[snake] = v;
    else rest[k] = v;
  }
  if (keys.has('params') && Object.keys(rest).length) next.params = Object.entries(rest).map(([k, v]) => `${k}=${v}`).join('\n');
  return next;
}

function stringFromFields(c, s) {
  if (!s.host || [s.password, s.username].includes(MASK)) return '';
  const auth = s.username ? `${encodeURIComponent(s.username)}${s.password ? `:${encodeURIComponent(s.password)}` : ''}@` : '';
  const q = (s.params || '').split('\n').map((x) => x.trim()).filter(Boolean).join('&');
  return `${c.url_scheme}://${auth}${s.host}${s.port ? `:${s.port}` : ''}/${s.database || ''}${q ? `?${q}` : ''}`;
}

// ====================================================================== the section on the Storage page

/** The Data sources page. */
export default function DataSourcesPage() {
  const { t } = useTranslation('data');
  return (
    <div>
      <div className="row"><h1>{t('dataSources.title')}</h1></div>
      <p className="muted">{t('dataSources.intro')}</p>
      <DataSourcesSection />
    </div>
  );
}

export function DataSourcesSection() {
  const { t } = useTranslation('data');
  const sources = useAsync(() => api('/datasources'));
  const cat = useAsync(() => api('/connectors'));
  const { can } = useAuth();
  const [picking, setPicking] = useState(false);
  const [form, setForm] = useState(null); // {doc, isNew}
  const [usage, setUsage] = useState(null); // data source name whose flows are shown
  const [explore, setExplore] = useState(null); // {ds, tab: explore | tables, find}
  // a link to a data source's tables (search results): ?open=<name>&tab=tables&find=<table>
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const name = params.get('open');
    const d = name && cat.data && (sources.data || []).find((x) => x.name === name); // the connectors first: they say which tabs it has
    if (d) setExplore({ ds: d, tab: params.get('tab') === 'tables' ? 'tables' : 'explore', find: params.get('find') || '' });
  }, [params, sources.data, cat.data]);
  const closeExplore = () => {
    setExplore(null);
    if (params.get('open')) setParams({}, { replace: true });
  };
  const [health, setHealth] = useState({});
  const checked = useRef(false); // connections are checked once, in the background, after the table is shown
  const byKind = useMemo(() => Object.fromEntries((cat.data || []).map((c) => [c.kind, c])), [cat.data]);

  const test = async (name) => {
    setHealth((h) => ({ ...h, [name]: { state: 'checking' } }));
    const r = await api(`/datasources/${enc(name)}/test`, { method: 'POST' }).catch((e) => ({ state: 'down', error: e.message }));
    setHealth((h) => ({ ...h, [name]: { ...r, checked_at: new Date().toISOString() } }));
  };
  const testMany = async (list) => {   // four at a time
    const queue = [...list];
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) await test(queue.shift().name);
    }));
  };
  useEffect(() => {
    if (checked.current || !sources.data?.length) return;
    checked.current = true;
    testMany(sources.data); // rows show "checking" and update one by one
  }, [sources.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = async (list) => {
    const names = list.map((d) => d.name);
    const line = names.length === 1 ? await impactLine({ datasource: names[0] }, { t }) : null;
    if (!(await dialog.confirm({ title: t('dataSources.delete.title'), danger: true, confirmLabel: t('dataSources.delete.confirm'),
      message: <>{names.length === 1 ? t('dataSources.delete.messageOne', { name: names[0] }) : t('dataSources.delete.messageMany', { count: names.length })}{line}</> }))) return;
    const failed = [];
    for (const n of names) await api(`/datasources/${enc(n)}`, { method: 'DELETE' }).catch((e) => failed.push(e.message));
    sources.reload();
    if (failed.length) await dialog.alert({ title: t('dataSources.delete.failedTitle'), message: failed.join('\n\n') });
  };

  const rows = sources.data || [];
  const stateOf = (d) => (health[d.name] || d.health)?.state || 'untested';
  const STATE_ORDER = { down: 0, checking: 1, untested: 2, up: 3 };
  const columns = [
    { key: 'name', label: t('common:columns.name'), search: (d) => `${d.name} ${d.label || ''}`,
      render: (d) => <>{d.name}<div className="small muted prewrap clamp2">{d.label}</div></> },
    { key: 'connector', label: t('dataSources.columns.connector'), sort: (d) => byKind[d.connector]?.label || d.connector,
      search: (d) => `${byKind[d.connector]?.label || ''} ${d.connector} ${byKind[d.connector]?.category || ''}`,
      render: (d) => <>{byKind[d.connector]?.label || d.connector}<div className="small muted">{byKind[d.connector]?.category}</div></> },
    { key: 'where', label: t('dataSources.columns.where'), className: 'mono small', sort: (d) => summary(byKind[d.connector], d.settings, t),
      search: (d) => summary(byKind[d.connector], d.settings, t), render: (d) => summary(byKind[d.connector], d.settings, t) },
    { key: 'status', label: t('common:columns.status'), sort: (d) => STATE_ORDER[stateOf(d)] ?? 2, render: (d) => {
      const h = health[d.name] || d.health;
      if (!h) return <span className="small muted">{t('dataSources.status.untested')}</span>;
      return (
        <>
          <Badge s={h.state} />{' '}
          {h.latency_ms != null && h.state === 'up' && <span className="small muted">{h.latency_ms} ms</span>}
          {h.error && <div className="small error clamp2" title={h.error}>{h.error}</div>}
          {h.checked_at && <div className="small muted">{fmtTime(h.checked_at)}</div>}
        </>
      );
    } },
    { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', sort: (d) => d.updated_at || '', render: (d) => fmtTime(d.updated_at) },
    { key: 'actions', label: '', sortable: false, className: 'actions', render: (d) => (
      <div className="icon-row">
        <IconButton icon="test" label={t('dataSources.actions.test')} tip={t('dataSources.actions.testTip')} onClick={() => test(d.name)} />
        <IconButton icon="explore" label={t('dataSources.actions.explore')} tip={t('dataSources.actions.exploreTip')} onClick={() => setExplore({ ds: d, tab: 'explore' })} />
        {byKind[d.connector]?.scan && <IconButton icon="tables" label={t('dataSources.actions.tables')} tip={t('dataSources.actions.tablesTip')} onClick={() => setExplore({ ds: d, tab: 'tables' })} />}
        <IconButton icon="usedBy" label={t('dataSources.actions.usedBy')} tip={t('dataSources.actions.usedByTip')} onClick={() => setUsage(d.name)} />
        {can('admin') && <IconButton icon="edit" label={t('dataSources.actions.edit')} tip={t('dataSources.actions.editTip')} onClick={() => setForm({ doc: structuredClone(d), isNew: false })} />}
        {can('admin') && <IconButton icon="trash" danger label={t('dataSources.actions.delete')} tip={t('dataSources.actions.deleteTip')} onClick={() => remove([d])} />}
      </div>
    ) },
  ];
  const filters = [
    { key: 'category', label: t('dataSources.filters.category'), options: optionsOf(rows, (d) => byKind[d.connector]?.category), test: (d, v) => byKind[d.connector]?.category === v },
    { key: 'connector', label: t('dataSources.filters.connector'), options: optionsOf(rows, (d) => d.connector, (k) => byKind[k]?.label || k), test: (d, v) => d.connector === v },
    { key: 'status', label: t('dataSources.filters.status'), options: optionsOf(rows, stateOf, (v) => (['up', 'down', 'untested', 'checking'].includes(v) ? t(`dataSources.status.${v}`) : v)),
      test: (d, v) => stateOf(d) === v },
  ];
  const bulk = [
    { label: t('dataSources.bulk.test'), run: testMany },
    { label: t('dataSources.bulk.delete'), danger: true, run: remove, show: can('admin') },
  ];

  return (
    <>
      <div className="row">
        <h2>{t('dataSources.section.title')}</h2>
        <span className="small muted">{cat.data ? t('dataSources.section.connectorsAvailable', { count: cat.data.length }) : ''}</span>
        <span className="spacer" />
        {can('admin') && <button onClick={() => setPicking(true)}>{t('dataSources.section.add')}</button>}
      </div>
      <DataTable id="datasources" remember rows={rows} rowKey={(d) => d.name} columns={columns} filters={filters} bulk={bulk}
        searchPlaceholder={t('dataSources.section.search')} empty={t('dataSources.section.empty')} />

      {picking && (
        <ConnectorGallery connectors={cat.data || []} onClose={() => setPicking(false)}
          onPick={(c) => { setPicking(false); setForm({ doc: { name: '', label: '', connector: c.kind, settings: { ...defaultsOf(c), ...(c.url_scheme ? { _mode: 'fields' } : {}) }, limits: { max_connections: 8 } }, isNew: true }); }} />
      )}
      {form && byKind[form.doc.connector] && (
        <DataSourceForm connector={byKind[form.doc.connector]} initial={form.doc} isNew={form.isNew}
          onBack={form.isNew ? () => { setForm(null); setPicking(true); } : null}
          onClose={() => setForm(null)} onSaved={() => { setForm(null); sources.reload(); }} />
      )}
      {usage && <Modal medium title={t('dataSources.usedBy.title', { name: usage })} onClose={() => setUsage(null)}><UsedBy bare query={{ datasource: usage }} empty={t('dataSources.usedBy.empty')} /></Modal>}
      {explore && <Explorer ds={explore.ds} tab={explore.tab} find={explore.find} connector={byKind[explore.ds.connector]} onClose={closeExplore} />}
    </>
  );
}

function summary(c, s = {}, t) {
  if (!c) return Object.entries(s).filter(([k]) => !k.startsWith('_')).map(([k, v]) => `${k}=${v}`).join('  ');
  if (urlMode(c, s)) return t('dataSources.connectionStringSummary', { scheme: c.url_scheme });
  const show = c.fields.filter((f) => !f.secret && f.type !== 'textarea' && f.type !== 'file' && f.section !== 'Options' && s[f.key] !== undefined && s[f.key] !== '' && f.type !== 'boolean')
    .slice(0, 4).map((f) => String(s[f.key]));
  return show.join(' · ');
}

// ====================================================================== gallery

function ConnectorGallery({ connectors, onPick, onClose }) {
  const { t } = useTranslation('data');
  const [q, setQ] = useState('');
  const [catSel, setCat] = useState('');
  const cats = [...new Set(connectors.map((c) => c.category))];
  const ql = q.trim().toLowerCase();
  const list = connectors.filter((c) => (!catSel || c.category === catSel) && (!ql || `${c.label} ${c.kind} ${c.description} ${c.category}`.toLowerCase().includes(ql)));
  return (
    <Modal title={t('dataSources.gallery.title')} onClose={onClose}>
      <div className="row gallery-tools">
        <input autoFocus placeholder={t('dataSources.gallery.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" />
        <span className="small muted">{t('dataSources.gallery.shown', { shown: list.length, total: connectors.length })}</span>
      </div>
      <div className="chips">
        <button className={!catSel ? 'on' : ''} onClick={() => setCat('')}>{t('dataSources.gallery.all')}</button>
        {cats.map((c) => <button key={c} className={catSel === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
      </div>
      {cats.filter((c) => list.some((x) => x.category === c)).map((category) => (
        <div key={category}>
          <h3 className="gallery-h">{category}</h3>
          <div className="gallery">
            {list.filter((c) => c.category === category).map((c) => (
              <button key={c.kind} className="conn-card" onClick={() => onPick(c)}>
                <div className="row"><strong>{c.label}</strong><span className="spacer" />{!c.installed && <Badge s="warn">{t('dataSources.gallery.driverMissing')}</Badge>}</div>
                <div className="small muted clamp3" title={c.description}>{c.description}</div>
                <div className="caps">{c.capabilities.filter((x) => CAPS.includes(x) && x !== 'browse').map((x) => <span key={x}>{t(`dataSources.caps.${x}`)}</span>)}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
      {!list.length && <p className="muted">{t('dataSources.gallery.noMatch')}</p>}
    </Modal>
  );
}

// ====================================================================== the per-connector form

function DataSourceForm({ connector: c, initial, isNew, onBack, onClose, onSaved }) {
  const { t } = useTranslation('data');
  const { can } = useAuth();
  const [doc, setDoc] = useState(initial);
  const [visible, setVisible] = useState({}); // secret key -> shown as text
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState('');
  const [testRes, setTestRes] = useState(null);
  const [browse, setBrowse] = useState(null);
  const [busy, setBusy] = useState('');
  const s = doc.settings || {};
  const values = { ...defaultsOf(c), ...s };
  const strMode = urlMode(c, s);
  const setS = (k, v) => setDoc((d) => ({ ...d, settings: { ...d.settings, [k]: v } }));

  const sections = [];
  for (const f of c.fields) {
    if (f.url_only && !strMode) continue;
    if (f.url_part && strMode) continue;
    if (!shown(f.show_if, values)) continue;
    let sec = sections.find((x) => x.name === f.section);
    if (!sec) sections.push((sec = { name: f.section, fields: [] }));
    sec.fields.push(f);
  }
  // connection first, options last
  const order = (n) => (n === 'Connection string' ? 0 : n === 'Connection' ? 1 : n === 'Options' ? 9 : 5);
  sections.sort((a, b) => order(a.name) - order(b.name));

  const draft = () => ({ name: doc.name || initial.name, original: isNew ? undefined : initial.name, connector: c.kind, settings: doc.settings, limits: doc.limits });
  const runTest = async () => {
    setBusy('test');
    setTestRes(null);
    try {
      setTestRes(await api('/datasources-draft/test', { method: 'POST', body: draft() }));
    } catch (e) {
      setTestRes({ state: 'down', error: e.message });
    }
    setBusy('');
  };
  const openBrowse = async (path = '') => {
    setBusy('browse');
    try {
      const r = await api('/datasources-draft/browse', { method: 'POST', body: { ...draft(), path } });
      setBrowse({ path, ...r });
    } catch (e) {
      setBrowse({ path, error: e.message });
    }
    setBusy('');
  };
  const reveal = async () => {
    const r = await api(`/datasources/${enc(initial.name)}/reveal`);
    setDoc((d) => ({ ...d, settings: { ...d.settings, ...r.settings } }));
    setVisible(Object.fromEntries(c.secret_keys.map((k) => [k, true])));
    setRevealed(true);
  };
  const save = async () => {
    setError('');
    try {
      await api(isNew ? '/datasources' : `/datasources/${enc(initial.name)}`, { method: isNew ? 'POST' : 'PUT', body: { ...doc, connector: c.kind } });
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  const switchMode = (mode) => {
    const next = { ...s, _mode: mode };
    if (mode === 'url' && !s[c.url_field]) next[c.url_field] = stringFromFields(c, s);
    setDoc((d) => ({ ...d, settings: next }));
  };
  const fillFromString = () => {
    const next = fieldsFromString(c, s[c.url_field], s);
    if (!next) return setError(t('dataSources.form.badConnectionString'));
    setError('');
    setDoc((d) => ({ ...d, settings: { ...next, _mode: 'fields' } }));
  };
  const masked = c.secret_keys.some((k) => s[k] === MASK);

  return (
    <Modal medium keepOpen title={t(isNew ? 'dataSources.form.titleNew' : 'dataSources.form.titleEdit', { connector: c.label })} onClose={onClose}
      footer={(
        <>
          {!isNew && (
            <IconButton icon="trash" danger side="top" label={t('dataSources.form.delete')} tip={t('dataSources.actions.deleteTip')} onClick={async () => {
              if (!(await dialog.confirm({ title: t('dataSources.delete.title'), danger: true, confirmLabel: t('dataSources.delete.confirm'), message: t('dataSources.form.deleteMessage', { name: initial.name }) }))) return;
              try { await api(`/datasources/${enc(initial.name)}`, { method: 'DELETE' }); onSaved(); } catch (e) { await dialog.alert({ title: t('dataSources.delete.failedTitle'), message: e.message }); }
            }} />
          )}
          <button onClick={runTest} disabled={busy === 'test'}>{busy === 'test' ? t('dataSources.form.testing') : t('dataSources.form.test')}</button>
          {c.capabilities.includes('browse') && <button onClick={() => openBrowse('')} disabled={busy === 'browse'}>{busy === 'browse' ? t('dataSources.form.loading') : t('dataSources.form.browse')}</button>}
          <span className="spacer" />
          <button onClick={onClose}>{t('dataSources.form.cancel')}</button>
          <button className="primary" onClick={save}>{t('dataSources.form.save')}</button>
        </>
      )}>
      <div className="ds-form">
        <div className="ds-head">
          <div>
            <div className="small muted">{c.category}</div>
            <div className="small">{c.description}</div>
            <div className="small muted">{t('dataSources.form.reachable')}</div>
            {!c.installed && <p className="small warn-text">{t('dataSources.form.driverMissing', { requires: c.requires.join(', ') })}</p>}
          </div>
          {onBack && <button className="small" onClick={onBack}>{t('dataSources.form.changeConnector')}</button>}
        </div>

        <fieldset className="section">
          <legend>{t('dataSources.form.general')}</legend>
          <label className="field">{t('dataSources.form.name')}<input value={doc.name} disabled={!isNew} title={t('dataSources.form.nameTip')} onChange={(e) => setDoc({ ...doc, name: e.target.value })} /></label>
          <label className="field">{t('dataSources.form.description')}<textarea rows={2} value={doc.label || ''} onChange={(e) => setDoc({ ...doc, label: e.target.value })} /></label>
        </fieldset>

        {c.url_scheme && c.fields.some((f) => f.url_part) && (
          <div className="seg">
            <button className={!strMode ? 'on' : ''} onClick={() => switchMode('fields')}>{t('dataSources.form.modeFields')}</button>
            <button className={strMode ? 'on' : ''} onClick={() => switchMode('url')}>{t('dataSources.form.modeString')}</button>
          </div>
        )}

        {sections.map((sec) => {
          const body = sec.fields.map((f) => (
            <Field key={f.key} f={f} value={s[f.key]} placeholderValue={f.default} onChange={(v) => setS(f.key, v)}
              visible={visible[f.key]} onToggle={() => setVisible((x) => ({ ...x, [f.key]: !x[f.key] }))}
              canReveal={!isNew && can('admin') && !revealed && s[f.key] === MASK} onReveal={reveal} />
          ));
          if (sec.name === 'Options') {
            return (
              <details key={sec.name} className="section">
                <summary>{t('dataSources.form.options')}</summary>
                {body}
                <label className="field">{t('dataSources.form.maxConnections')}
                  <input type="number" min={1} value={doc.limits?.max_connections ?? 8} onChange={(e) => setDoc({ ...doc, limits: { ...doc.limits, max_connections: Number(e.target.value) } })} />
                  <span className="help">{t('dataSources.form.maxConnectionsHelp')}</span>
                </label>
              </details>
            );
          }
          return (
            <fieldset key={sec.name} className="section">
              <legend>{sec.name}</legend>
              {sec.name === 'Connection string' && <p className="small muted"><Trans t={t} i18nKey="dataSources.form.example" values={{ example: c.url_example }} components={{ code: <code /> }} /></p>}
              {body}
              {sec.name === 'Connection string' && <button className="small" onClick={fillFromString} disabled={!s[c.url_field] || s[c.url_field] === MASK}>{t('dataSources.form.fillFromString')}</button>}
            </fieldset>
          );
        })}
        {!sections.some((x) => x.name === 'Options') && (
          <details className="section">
            <summary>{t('dataSources.form.options')}</summary>
            <label className="field">{t('dataSources.form.maxConnections')}
              <input type="number" min={1} value={doc.limits?.max_connections ?? 8} onChange={(e) => setDoc({ ...doc, limits: { ...doc.limits, max_connections: Number(e.target.value) } })} />
              <span className="help">{t('dataSources.form.maxConnectionsHelp')}</span>
            </label>
          </details>
        )}
        {masked && !can('admin') && <p className="small muted">{t('dataSources.form.secretsHidden')}</p>}
        {masked && can('admin') && !revealed && <p className="small muted"><Trans t={t} i18nKey="dataSources.form.secretsHiddenAdmin" components={{ b: <b /> }} /></p>}

        {testRes && (
          <div className={`inline-result ${testRes.state === 'up' ? 'ok' : 'bad'}`}>
            <Badge s={testRes.state} /> {testRes.state === 'up'
              ? <span>{testRes.latency_ms} ms{Object.entries(testRes).filter(([k]) => !['state', 'latency_ms', 'trace'].includes(k)).map(([k, v]) => ` · ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('')}</span>
              : <span className="prewrap">{testRes.error}</span>}
          </div>
        )}
        {browse && <BrowseList state={browse} onOpen={openBrowse} onClose={() => setBrowse(null)} />}
        {error && <p className="error">{error}</p>}
      </div>
    </Modal>
  );
}

function Field({ f, value, onChange, visible, onToggle, canReveal, onReveal }) {
  const { t } = useTranslation('data');
  const label = <span className="flabel">{f.label}{f.required && <span className="req"> *</span>}</span>;
  const help = f.help && <span className="help">{f.help}</span>;
  if (f.type === 'boolean') {
    return (
      <label className="check">
        <input type="checkbox" checked={value === undefined ? Boolean(f.default) : value === true || value === 'true'} onChange={(e) => onChange(e.target.checked)} />
        {f.label}{help}
      </label>
    );
  }
  if (f.type === 'select') {
    const opts = (f.options || []).map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
    return (
      <label className="field">{label}
        <select value={value ?? f.default ?? ''} onChange={(e) => onChange(e.target.value)}>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>{help}
      </label>
    );
  }
  if (f.type === 'file') {
    const isMasked = value === MASK;
    return (
      <label className="field">{label}
        <div className="row file-row">
          <input type="file" accept={f.accept || undefined} onChange={async (e) => { const file = e.target.files?.[0]; if (file) onChange(await file.text()); }} />
          {value && !isMasked && <span className="small muted">{t('dataSources.field.charsLoaded', { count: String(value).length })}</span>}
          {isMasked && <span className="small muted">{t('dataSources.field.savedHidden')}</span>}
          {isMasked && canReveal && <button className="small" onClick={(e) => { e.preventDefault(); onReveal(); }}>{t('dataSources.field.show')}</button>}
          {value && <button className="small" onClick={(e) => { e.preventDefault(); onChange(''); }}>{t('dataSources.field.clear')}</button>}
        </div>
        {(!f.secret || visible) && value && !isMasked && <textarea className="mono" rows={4} value={value} onChange={(e) => onChange(e.target.value)} />}
        {!value && <textarea className="mono" rows={3} placeholder={t('dataSources.field.pastePlaceholder')} value="" onChange={(e) => onChange(e.target.value)} />}
        {help}
      </label>
    );
  }
  if (f.type === 'textarea') {
    return (
      <label className="field">{label}
        <textarea className="mono" rows={3} placeholder={f.placeholder || ''} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />{help}
      </label>
    );
  }
  const secret = f.type === 'password' || f.secret;
  return (
    <label className="field">{label}
      <div className="row secret-row">
        <input type={secret && !visible ? 'password' : f.type === 'number' ? 'number' : 'text'} value={value ?? ''}
          placeholder={f.placeholder || (f.default !== undefined && f.default !== '' ? String(f.default) : '')}
          onFocus={(e) => value === MASK && e.target.select()}
          onChange={(e) => onChange(f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)} />
        {secret && value === MASK && canReveal && <button className="small" onClick={(e) => { e.preventDefault(); onReveal(); }} title={t('dataSources.field.revealTip')}>{t('dataSources.field.show')}</button>}
        {secret && value && value !== MASK && <button className="small" onClick={(e) => { e.preventDefault(); onToggle(); }}>{visible ? t('dataSources.field.hide') : t('dataSources.field.show')}</button>}
      </div>
      {help}
    </label>
  );
}

function BrowseList({ state, onOpen, onClose, onPick, onDownload }) {
  const { t } = useTranslation('data');
  const parts = (state.path || '').split('/').filter(Boolean);
  const [find, setFind] = useState('');
  useEffect(() => setFind(''), [state.path]);
  const all = state.entries || [];
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const entries = words.length ? all.filter((e) => words.every((w) => `${e.name} ${e.kind} ${e.detail || ''}`.toLowerCase().includes(w))) : all;
  return (
    <div className="browse-box">
      <div className="row small">
        <button className="link" onClick={() => onOpen('')}>{t('dataSources.browse.top')}</button>
        {parts.map((p, i) => <span key={i}>/ <button className="link" onClick={() => onOpen(parts.slice(0, i + 1).join('/'))}>{p}</button></span>)}
        <span className="spacer" />
        {onClose && <CloseButton onClick={onClose} />}
      </div>
      {state.error && <p className="error small prewrap">{state.error}</p>}
      {all.length > 15 && (
        <div className="row small">
          <input className="dt-search" placeholder={t('dataSources.browse.filter', { count: all.length })} value={find} onChange={(e) => setFind(e.target.value)} />
          {find && <span className="muted">{t('dataSources.browse.shown', { shown: entries.length, total: all.length })}</span>}
        </div>
      )}
      <div className="browse-list">
        {entries.map((e) => {
          const drill = !['column', 'field', 'property', 'key', 'info', 'partition', 'file'].includes(e.kind);
          return (
            <div key={`${e.kind}:${e.path}`} className={`browse-entry ${onPick && e.target ? 'pickable' : ''}`}>
              <span className="kind">{e.kind}</span>
              {drill ? <button className="link" onClick={() => onOpen(e.path)}>{e.name}</button> : <span>{e.name}</span>}
              <span className="small muted">{e.detail}</span>
              <span className="spacer" />
              {onPick && e.target && <button className="small" onClick={() => onPick(e)}>{t('dataSources.browse.preview')}</button>}
              {onDownload && e.kind === 'file' && <button className="small" onClick={() => onDownload(e.path)}>{t('dataSources.browse.download')}</button>}
            </div>
          );
        })}
        {state.entries && !all.length && <p className="small muted">{t('dataSources.browse.nothing')}</p>}
        {all.length > 0 && !entries.length && <p className="small muted">{t('dataSources.browse.noMatch')}</p>}
      </div>
    </div>
  );
}

// ====================================================================== explorer for a saved data source

function Explorer({ ds, connector: c, onClose, tab: firstTab = 'explore', find = '' }) {
  const { t } = useTranslation('data');
  const [tab, setTab] = useState(c?.scan ? firstTab : 'explore');
  const [browse, setBrowse] = useState(null);
  const [spec, setSpec] = useState({ target: '', query: '' });
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const files = c?.capabilities.includes('files');
  const records = c?.capabilities.some((x) => x === 'records' || x === 'stream');
  const [dlError, setDlError] = useState('');
  // upload into the folder being browsed (file data sources that can receive files; engineers and admins)
  const { can } = useAuth();
  const canUpload = can('engineer') && c?.capabilities.includes('upload') && browse && !browse.error;
  const [upload, setUpload] = useState(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const folderInput = useRef(null);
  const uploadAll = async (list) => {
    if (!list.length || !browse) return;
    const folder = browse.path || '';
    setDlError(await uploadList(list, { url: `/datasources/${enc(ds.name)}/files`, folder, t, setUpload }));
    await openBrowse(folder);
  };
  const pickFiles = (e) => { uploadAll([...e.target.files].map((f) => ({ file: f, rel: f.webkitRelativePath || f.name }))); e.target.value = ''; };
  const dropFiles = async (e) => {
    e.preventDefault();
    setDragging(false);
    if (canUpload && !upload) uploadAll(await droppedFiles(e.dataTransfer));
  };
  const download = (path) => {
    setDlError('');
    downloadFile({ datasource: ds.name, path }).catch((e) => setDlError(e.message));
  };

  const openBrowse = async (path = '') => {
    try {
      setBrowse({ path, ...(await api(`/datasources/${enc(ds.name)}/browse`, { query: { path } })) });
    } catch (e) {
      setBrowse({ path, error: e.message });
    }
  };
  useEffect(() => {
    if (c?.capabilities.includes('browse')) openBrowse('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds.name]);

  const run = async (over = {}) => {
    const body = { ...spec, ...over };
    setSpec(body);
    setBusy(true);
    try {
      setResult(await api(`/datasources/${enc(ds.name)}/preview`, { method: 'POST', body: { ...body, path: files ? body.target : undefined, limit: PREVIEW_ROWS } }));
    } catch (e) {
      setResult({ error: e.message });
    }
    setBusy(false);
  };

  const snippet = files && !records
    ? `steps:\n  files:\n    operator: datasource_files\n    params:\n      datasource: ${ds.name}\n      path: "${spec.target || ''}"\n      include: ["**/*"]`
    : `steps:\n  read:\n    operator: datasource_read\n    params:\n      datasource: ${ds.name}\n      target: "${spec.target || ''}"${spec.query ? `\n      query: ${JSON.stringify(spec.query)}` : ''}\n      page_size: 1000\n  # ...your steps...\n  write:\n    inputs: [your-last-step]\n    operator: datasource_write\n    params: { datasource: <target data source>, target: <table>, key: [id] }`;

  return (
    <Modal title={`${ds.name} · ${c?.label || ds.connector}`} onClose={onClose}>
      {c?.scan && (
        <div className="tabs">
          {['explore', 'tables'].map((k) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`dataSources.explorer.tabs.${k}`)}</button>)}
        </div>
      )}
      {tab === 'tables' && <FoundTables type="datasource" name={ds.name} find={find} />}
      {tab === 'explore' && <div className="explorer">
        <div className="explorer-left">
          <h3>{t('dataSources.explorer.browse')}</h3>
          {dlError && <p className="error small">{dlError}</p>}
          {canUpload && (
            <>
              <input ref={fileInput} type="file" multiple hidden onChange={pickFiles} />
              <input ref={folderInput} type="file" webkitdirectory="" directory="" hidden onChange={pickFiles} />
              <div className="row">
                <IconButton icon="upload" side="bottom" label={t('storage.upload.files')} tip={t('dataSources.explorer.uploadTip', { folder: browse.path || '/' })} disabled={Boolean(upload)} onClick={() => fileInput.current?.click()} />
                <IconButton icon="publish" side="bottom" label={t('storage.upload.folder')} tip={t('storage.upload.folderTip')} disabled={Boolean(upload)} onClick={() => folderInput.current?.click()} />
                {!upload && <span className="small muted">{t('storage.upload.dropHint')}</span>}
              </div>
              <UploadProgress upload={upload} />
            </>
          )}
          {browse ? <div className={dragging ? 'drop-zone on' : 'drop-zone'} onDragOver={(e) => { if (canUpload) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={dropFiles}><BrowseList state={browse} onOpen={openBrowse} onPick={(e) => run({ target: e.target })} onDownload={files ? download : null} /></div> : <p className="small muted">{t('dataSources.explorer.cannotBrowse', { target: c?.target_label?.toLowerCase() || t('dataSources.explorer.targetLower') })}</p>}
        </div>
        <div className="explorer-right">
          <h3>{t('dataSources.explorer.preview')}</h3>
          <label className="field">{c?.target_label || t('dataSources.explorer.target')}<input value={spec.target} onChange={(e) => setSpec({ ...spec, target: e.target.value })} /></label>
          {c?.query_label && (
            <label className="field">{t('dataSources.explorer.optional', { label: c.query_label })}
              <textarea className="mono" rows={3} value={spec.query} onChange={(e) => setSpec({ ...spec, query: e.target.value })} />
            </label>
          )}
          <div className="row">
            <button onClick={() => run()} disabled={busy}>{busy ? t('dataSources.explorer.loading') : t('dataSources.explorer.previewAction')}</button>
            {spec.target && <AddToCatalog kind={files && !records ? 'files' : 'table'} system={ds.name} path={spec.target} />}
          </div>
          {result?.error && <p className="error prewrap small">{result.error}</p>}
          {result?.note && <p className="small muted">{result.note}</p>}
          {result?.kind === 'records' && <RowsTable rows={result.rows} limit={PREVIEW_ROWS} />}
          {(result?.kind === 'files' || (result?.kind === 'records' && result.files?.length > 0)) && (
            <>
              {result.kind === 'records' && <h4 className="small muted">{t('dataSources.explorer.files.title', { n: result.total })}</h4>}
              <DataTable id="explorer-files" rows={result.files} rowKey={(f) => f.path} searchPlaceholder={t('dataSources.explorer.files.search')} empty={t('dataSources.explorer.files.empty')}
                columns={[
                  { key: 'rel', label: t('dataSources.explorer.files.file'), className: 'mono small', sort: (f) => f.rel || f.path, search: (f) => f.rel || f.path, render: (f) => f.rel || f.path },
                  { key: 'size', label: t('dataSources.explorer.files.size'), className: 'muted num small', render: (f) => fmtBytes(f.size) },
                  { key: 'dl', label: '', sortable: false, className: 'actions', render: (f) => <IconButton icon="download" label={t('dataSources.explorer.files.download')} tip={t('dataSources.explorer.files.downloadTip')} onClick={() => download(f.path)} /> },
                ]}
                filters={[{ key: 'ext', label: t('dataSources.explorer.files.type'), options: optionsOf(result.files, extOf, (v) => (v === NO_EXT ? t('dataSources.explorer.files.noExt') : v)), test: (f, v) => extOf(f) === v }]} />
              {result.total > result.files.length && <p className="small muted">{t('dataSources.explorer.files.truncated', { shown: result.files.length, count: result.total })}</p>}
            </>
          )}
          {result?.kind === 'browse' && <BrowseList state={{ path: '', entries: result.entries }} onOpen={() => {}} />}
          <details className="section">
            <summary>{t('dataSources.explorer.useInFlow')}</summary>
            <pre className="small">{snippet}</pre>
          </details>
        </div>
      </div>}
    </Modal>
  );
}

/** Rows a preview asks for. The connector reads only these (e.g. MongoDB find().limit(50)), never the whole table. */
const PREVIEW_ROWS = 50;
const NO_EXT = '(none)'; // filter value of files without an extension (its label is translated)
const extOf = (f) => (/\.([^./]+)$/.exec(f.rel || f.path || '')?.[1] || '').toLowerCase() || NO_EXT;

export function RowsTable({ rows, limit }) {
  const { t } = useTranslation('data');
  if (!rows?.length) return <p className="small muted">{t('dataSources.rows.empty')}</p>;
  const allCols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cols = allCols.slice(0, 14);
  const cell = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return (
    <>
    {limit && (
      <p className="small muted preview-note">
        {rows.length >= limit
          ? t('dataSources.rows.first', { count: rows.length })
          : t('dataSources.rows.all', { count: rows.length })}
        {allCols.length > cols.length && t('dataSources.rows.columns', { shown: cols.length, count: allCols.length })}
      </p>
    )}
    <div className="rows-table">
      <table className="small">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} title={cell(r[c])}>{cell(r[c]).slice(0, 120)}</td>)}</tr>)}</tbody>
      </table>
    </div>
    </>
  );
}

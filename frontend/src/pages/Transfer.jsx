import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, fmtTime, getToken } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, useAsync } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { useLanguages } from '../i18n.js';

/** Each tab: [key, title, row key, columns, filters(rows)], with the texts of the language `t` gives
 *  (title: admin:transfer.kinds.<key>.title; column and filter labels: admin:transfer.fields.*). */
const kindsOf = (t) => {
  const official = (x) => (x.official ? 'official' : 'custom');
  return [
    ['flows', t('transfer.kinds.flows.title'), (x) => x.id, [
      { key: 'name', label: t('common:columns.name'), className: 'mono small' },
      { key: 'version', label: t('transfer.fields.published'), className: 'small', render: (x) => (x.version ? `v${x.version}` : <span className="muted">{t('transfer.notYet')}</span>) },
      { key: 'working_copy', label: t('transfer.fields.workingCopy'), className: 'small', render: (x) => (x.working_copy ? t('transfer.yes') : '') },
    ], () => []],
    ['operators', t('transfer.kinds.operators.title'), (x) => x.name, [
      { key: 'name', label: t('common:columns.name'), className: 'mono small' },
      { key: 'shape', label: t('transfer.fields.shape'), render: (x) => <span className={`shape shape-${x.shape}`}>{x.shape}</span> },
      { key: 'version', label: t('common:columns.version'), className: 'small' },
      { key: 'package', label: t('transfer.fields.package'), className: 'mono small', render: (x) => (x.package !== x.name ? x.package : '') },
      { key: 'official', label: t('common:columns.kind'), render: (x) => <Badge s={official(x)}>{t(`common:badge.${official(x)}`)}</Badge> },
    ], (rows) => [
      { key: 'kind', label: t('transfer.fields.kind'), options: optionsOf(rows, official, (v) => t(`common:badge.${v}`)), test: (x, v) => official(x) === v },
      { key: 'shape', label: t('transfer.fields.shape'), options: optionsOf(rows, (x) => x.shape), test: (x, v) => x.shape === v },
    ]],
    ['datasources', t('transfer.kinds.datasources.title'), (x) => x.name, [
      { key: 'name', label: t('common:columns.name'), className: 'mono small' },
      { key: 'connector', label: t('transfer.fields.connector'), className: 'small' },
    ], (rows) => [{ key: 'connector', label: t('transfer.fields.connector'), options: optionsOf(rows, (x) => x.connector), test: (x, v) => x.connector === v }]],
    ['storage', t('transfer.kinds.storage.title'), (x) => x.name, [
      { key: 'name', label: t('common:columns.name'), className: 'mono small' },
      { key: 'tier', label: t('transfer.fields.tier'), render: (x) => <Badge s={x.tier} /> },
      { key: 'kind', label: t('common:columns.kind'), className: 'small' },
    ], () => []],
    ['docs', t('transfer.kinds.docs.title'), (x) => x.slug, [
      { key: 'title', label: t('transfer.fields.page') },
      { key: 'slug', label: t('transfer.fields.address'), className: 'mono small' },
      { key: 'languages', label: t('transfer.fields.languages'), className: 'mono small', render: (x) => (x.languages || []).join(', ') },
      { key: 'draft', label: t('transfer.fields.draft'), className: 'small', render: (x) => (x.draft ? t('transfer.draft') : '') },
    ], () => []],
    // what people set on catalog datasets (description, owners, tags, freshness, checks)
    ['datasets', t('transfer.kinds.datasets.title'), (x) => x.urn, [
      { key: 'name', label: t('common:columns.name'), className: 'small', render: (x) => <>{x.name}<div className="mono small muted">{x.urn}</div></> },
      { key: 'kind', label: t('common:columns.kind'), className: 'small', render: (x) => t(`data:datasets.kinds.${x.kind}`, { defaultValue: x.kind }) },
    ], () => []],
    // check rules (Data catalog → Check rules), every version
    ['check_rules', t('transfer.kinds.check_rules.title'), (x) => x.name, [
      { key: 'name', label: t('common:columns.name'), className: 'mono small' },
      { key: 'kind', label: t('common:columns.kind'), className: 'small', render: (x) => t(`data:checkRules.kinds.${x.kind}`, { defaultValue: x.kind }) },
      { key: 'version', label: t('common:columns.version'), className: 'small', render: (x) => `v${x.version}` },
      { key: 'official', label: '', render: (x) => <Badge s={official(x)}>{t(`common:badge.${official(x)}`)}</Badge> },
    ], (rows) => [{ key: 'kind', label: t('transfer.fields.kind'), options: optionsOf(rows, official, (v) => t(`common:badge.${v}`)), test: (x, v) => official(x) === v }]],
  ];
};

/** Admin: export platform content to one file (backup, or to move it to another server) and import such a file. */
export default function Transfer() {
  const { t } = useTranslation('admin');
  return (
    <div>
      <h1>{t('transfer.title')}</h1>
      <p className="muted">{t('transfer.intro')}</p>
      <ExportCard />
      <ImportCard />
    </div>
  );
}

function ExportCard() {
  const { t } = useTranslation(['admin', 'common']);
  const KINDS = useMemo(() => kindsOf(t), [t]);
  const cat = useAsync(() => api('/transfer/catalog'));
  const [tab, setTab] = useState('flows');
  const [picked, setPicked] = useState({ flows: [], operators: [], datasources: [], storage: [], docs: [], datasets: [], check_rules: [] });
  const [deps, setDeps] = useState(true);
  const [secrets, setSecrets] = useState(false);
  const [history, setHistory] = useState('all');
  const [working, setWorking] = useState(true);
  const [skipLangs, setSkipLangs] = useState([]); // docs translations left out of the file
  const languages = useLanguages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [kind, , idOf, columns, filtersOf] = KINDS.find((k) => k[0] === tab);
  const rows = cat.data?.[tab] || [];
  const filters = useMemo(() => filtersOf(rows), [rows, filtersOf]);
  const total = Object.values(picked).reduce((n, a) => n + a.length, 0);
  // the languages the chosen docs pages are translated into
  const docLangs = useMemo(() => {
    const chosen = new Set(picked.docs);
    return [...new Set((cat.data?.docs || []).filter((d) => chosen.has(d.slug)).flatMap((d) => d.languages || []))].sort();
  }, [cat.data, picked.docs]);
  const langName = (code) => languages.find(([c]) => c === code)?.[1] || code;

  const download = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/v1/transfer/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ ...picked, include_dependencies: deps, include_secrets: secrets, history, include_working_copies: working,
          ...(skipLangs.length ? { doc_languages: docLangs.filter((c) => !skipLangs.includes(c)) } : {}) }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status} ${res.statusText}`);
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'idfp-export.zip';
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2 style={{ marginTop: 0 }}>{t('transfer.export.title')}</h2>
      <div className="tabs">
        {KINDS.map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{picked[k].length ? ` (${picked[k].length})` : ''}</button>
        ))}
      </div>
      {cat.error && <p className="error">{cat.error.message}</p>}
      <div style={{ marginTop: 8 }}>
        <DataTable key={kind} id={`transfer-${kind}`} rows={rows} rowKey={idOf} columns={columns} filters={filters}
          searchPlaceholder={t(`transfer.kinds.${kind}.search`)} empty={cat.loading ? t('common:loading') : t('common:table.empty')}
          selectable selection={picked[kind]} onSelectionChange={(keys) => setPicked((p) => ({ ...p, [kind]: keys }))} />
      </div>
      <table className="kv" style={{ marginTop: 10 }}><tbody>
        <tr><td>{t('transfer.export.versions.label')}</td><td>
          <select value={history} onChange={(e) => setHistory(e.target.value)} style={{ width: 'auto' }}>
            <option value="all">{t('transfer.export.versions.all')}</option>
            <option value="latest">{t('transfer.export.versions.latest')}</option>
          </select>
        </td></tr>
        <tr><td>{t('transfer.export.workingCopies.label')}</td><td>
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={working} onChange={(e) => setWorking(e.target.checked)} /> {t('transfer.export.workingCopies.check')}</label>
        </td></tr>
        {docLangs.length > 0 && <tr><td>{t('transfer.export.docLanguages.label')}</td><td>
          <div className="small muted" style={{ marginBottom: 4 }}>{t('transfer.export.docLanguages.help')}</div>
          {docLangs.map((code) => (
            <label key={code} className="check" style={{ margin: '0 14px 0 0', display: 'inline-flex' }}>
              <input type="checkbox" checked={!skipLangs.includes(code)}
                onChange={(e) => setSkipLangs((s) => (e.target.checked ? s.filter((c) => c !== code) : [...s, code]))} /> {langName(code)} <span className="mono small muted">{code}</span>
            </label>
          ))}
        </td></tr>}
        <tr><td>{t('transfer.export.dependencies.label')}</td><td>
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={deps} onChange={(e) => setDeps(e.target.checked)} /> {t('transfer.export.dependencies.check')}</label>
        </td></tr>
        <tr><td>{t('transfer.export.secrets.label')}</td><td>
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} /> {t('transfer.export.secrets.check')}</label>
          {secrets && <div className="banner warn small" style={{ marginTop: 6 }}>{t('transfer.export.secrets.warning')}</div>}
        </td></tr>
      </tbody></table>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="primary" disabled={busy || !total} onClick={download}>{busy ? t('transfer.export.exporting') : t('transfer.export.button', { count: total })}</button>
        {error && <span className="error small">{error}</span>}
      </div>
    </div>
  );
}

const outcome = (x) => (x.result === 'failed' ? 'failed' : x.result.startsWith('kept') || x.result === 'skipped' ? 'kept' : 'done');
const ACTION_EXTRA = { 'new versions': 'running', 'working copy': 'running' };
const ACTION = { add: 'up', replace: 'warn', 'new version': 'running', same: 'reused', keep: 'skipped', conflict: 'failed' };

/** Import a file: uploaded here, or a stored backup (uri). */
export function ImportCard({ uri } = {}) {
  const { t } = useTranslation('admin');
  const { nameOf } = useAuth();
  const kindLabel = (k) => t(`transfer.itemKinds.${String(k).replaceAll(' ', '_')}`, { defaultValue: k });
  const [file, setFile] = useState(null);
  const [pol, setPol] = useState({ flows: 'version', working_copies: 'keep', datasources: 'keep', storage: 'keep', docs: 'keep', datasets: 'keep' });
  const [preview, setPreview] = useState(null);
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async (dry) => {
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      if (uri) form.append('uri', uri);
      else form.append('file', file);
      Object.entries(pol).forEach(([k, v]) => form.append(k, v));
      const r = await api('/transfer/import', { method: 'POST', form, query: dry ? { dry_run: 1 } : {} });
      if (dry) { setPreview(r); setResults(null); } else { setResults(r); setPreview(null); }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const setPolicy = (k, v) => { setPol((p) => ({ ...p, [k]: v })); setPreview(null); };
  const rows = results?.results || preview?.items || [];
  const m = (results || preview)?.manifest;

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2 style={{ marginTop: 0 }}>{t('transfer.import.title')}</h2>
      <table className="kv"><tbody>
        {!uri && (
          <tr><td>{t('transfer.import.file')}</td><td>
            <input type="file" accept=".zip" onChange={(e) => { setFile(e.target.files?.[0] || null); setPreview(null); setResults(null); }} />
          </td></tr>
        )}
        <tr><td>{t('transfer.import.exists.flows')}</td><td>
          <select value={pol.flows} onChange={(e) => setPolicy('flows', e.target.value)} style={{ width: 'auto' }}>
            <option value="version">{t('transfer.import.flowPolicy.version')}</option>
            <option value="skip">{t('transfer.import.flowPolicy.skip')}</option>
          </select>
        </td></tr>
        {['working_copies', 'datasources', 'storage', 'docs', 'datasets'].map((k) => (
          <tr key={k}><td>{t(`transfer.import.exists.${k}`)}</td><td>
            <select value={pol[k]} onChange={(e) => setPolicy(k, e.target.value)} style={{ width: 'auto' }}>
              <option value="keep">{t(k === 'datasets' ? 'transfer.import.datasetPolicy.keep' : 'transfer.import.policy.keep')}</option>
              <option value="replace">{t(k === 'datasets' ? 'transfer.import.datasetPolicy.replace' : 'transfer.import.policy.replace')}</option>
            </select>
          </td></tr>
        ))}
        <tr><td>{t('transfer.import.operators.label')}</td><td className="small muted">{t('transfer.import.operators.help')}</td></tr>
      </tbody></table>
      <div className="row" style={{ marginTop: 10 }}>
        <button disabled={(!file && !uri) || busy} onClick={() => send(true)}>{busy && !preview ? t('transfer.import.reading') : t('transfer.import.preview')}</button>
        <button className="primary" disabled={!preview || busy} onClick={() => send(false)}>{busy && preview ? t('transfer.import.importing') : t('transfer.import.import')}</button>
        {error && <span className="error small">{error}</span>}
      </div>
      {m && <p className="small muted">{t(m.include_secrets ? 'transfer.import.manifestSecrets' : 'transfer.import.manifest', { at: fmtTime(m.exported_at), by: nameOf(m.exported_by) })}</p>}
      {rows.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <DataTable id={results ? 'transfer-import-results' : 'transfer-import-preview'} rows={rows} rowKey={(x) => `${x.kind}/${x.name}`}
            searchPlaceholder={t('transfer.import.search')}
            filters={[
              { key: 'kind', label: t('transfer.fields.kind'), options: optionsOf(rows, (x) => x.kind, kindLabel), test: (x, v) => x.kind === v },
              results
                ? { key: 'result', label: t('transfer.fields.result'), options: optionsOf(rows, (x) => outcome(x), (v) => t(`transfer.import.outcome.${v}`)), test: (x, v) => outcome(x) === v }
                : { key: 'action', label: t('transfer.fields.willBe'), options: optionsOf(rows, (x) => x.action), test: (x, v) => x.action === v },
            ]}
            columns={[
              { key: 'kind', label: t('transfer.fields.kind'), className: 'small', render: (x) => kindLabel(x.kind) },
              { key: 'name', label: t('transfer.fields.name'), className: 'mono small', render: (x) => <>{x.name}{x.title ? <span className="muted"> · {x.title}</span> : ''}</> },
              results
                ? { key: 'result', label: t('transfer.fields.result'), render: (x) => <Badge s={{ failed: 'failed', kept: 'skipped', done: 'done' }[outcome(x)]}>{x.result}</Badge> }
                : { key: 'action', label: t('transfer.fields.willBe'), render: (x) => <Badge s={ACTION[x.action] || ACTION_EXTRA[x.action] || ''}>{x.action}</Badge> },
              { key: 'note', label: t('transfer.fields.note'), className: 'small muted', sortable: false },
            ]} />
        </div>
      )}
    </div>
  );
}

/**
 * Admin → Settings → Translation: the UI's languages (built in, and added here), the model that suggests UI
 * translations (OpenAI-compatible chat servers such as vLLM), and per language: how much is translated, translate all missing texts with the model (saved as drafts),
 * translate on the screens (translate mode), export the locale files with the saved texts.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, getToken } from '../api.js';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { useAuth } from '../auth.jsx';
import { addLanguages, useLanguages } from '../i18n.js';
import { startTranslateMode } from '../TranslateMode.jsx';
import { ImportTexts } from '../TranslationImport.jsx';
import { filesOf, glossary, loadSaved, progress } from '../translations.js';


export function TranslationSettings({ s, setIn }) {
  const { t } = useTranslation('admin');
  const k = (x) => `settings.translation.${x}`;
  const tr = s.translation || {};
  const [test, setTest] = useState(null);
  const servers = tr.servers || [];
  const languages = useLanguages();
  const [defaultPrompt, setDefaultPrompt] = useState('');
  const [open, setOpen] = useState(null); // the server whose own prompt is shown
  useEffect(() => { api('/i18n/default-prompt').then((r) => setDefaultPrompt(r.prompt)).catch(() => {}); }, []);
  const setServer = (n, change) => setIn('translation', 'servers', servers.map((x, i) => (i === n ? { ...x, ...change } : x)));
  const run = async () => {
    setTest({ busy: true });
    try {
      setTest(await api('/i18n/test', { method: 'POST', body: { lang: 'ja' } }));
    } catch (e) {
      setTest({ error: e.message });
    }
  };
  const field = (name, props = {}) => (
    <input value={tr[name] ?? ''} onChange={(e) => setIn('translation', name, props.type === 'number' ? Number(e.target.value) : e.target.value)} {...props} />
  );
  return (
    <>
      <Languages defaultLanguage={s.default_language || 'en'} />
      <div className="sub-panel">
        <h3>{t(k('model.title'))}</h3>
        <p className="small muted">{t(k('model.help'))}</p>
        <table className="kv"><tbody>
          <tr><td>{t(k('model.servers'))}</td><td>
            {servers.length > 0 && (
              <table className="small"><thead><tr>
                <th>{t(k('model.on'))}</th><th>{t(k('model.url'))}</th><th>{t(k('model.name'))}</th><th>{t(k('model.key'))}</th><th />
              </tr></thead><tbody>
                {servers.map((x, n) => (
                  <tr key={x.id || `new${n}`}>
                    <td><input type="checkbox" checked={x.enabled !== false} onChange={(e) => setServer(n, { enabled: e.target.checked })} /></td>
                    <td><input value={x.url || ''} placeholder="http://host:8000/v1" className="mono" style={{ width: 230 }} onChange={(e) => setServer(n, { url: e.target.value })} /></td>
                    <td><input value={x.model || ''} className="mono" style={{ width: 120 }} onChange={(e) => setServer(n, { model: e.target.value })} /></td>
                    <td>
                      <input type="password" autoComplete="new-password" value={x.api_key || ''} placeholder={x.api_key_set ? t(k('model.keySet')) : ''} style={{ width: 110 }} onChange={(e) => setServer(n, { api_key: e.target.value })} />
                      {x.api_key_set && <label className="small" style={{ marginLeft: 6 }}><input type="checkbox" checked={x.clear_api_key === true} onChange={(e) => setServer(n, { clear_api_key: e.target.checked })} /> {t(k('model.clearKey'))}</label>}
                    </td>
                    <td className="nowrap">
                      <button className="small link" onClick={() => setOpen(open === n ? null : n)}>{x.prompt ? t(k('model.ownPrompt')) : t(k('model.promptButton'))}</button>{' '}
                      <button className="small link" onClick={() => { setOpen(null); setIn('translation', 'servers', servers.filter((_, i) => i !== n)); }}>{t(k('model.remove'))}</button>
                    </td>
                  </tr>
                )).flatMap((row, n) => (open === n ? [row, (
                  <tr key={`prompt${n}`}><td /><td colSpan={4}>
                    <PromptField value={servers[n].prompt || ''} fallback={tr.prompt || defaultPrompt} onChange={(v) => setServer(n, { prompt: v })} />
                    <div className="help">{t(k('model.serverPromptHelp'))}</div>
                  </td></tr>
                )] : [row]))}
              </tbody></table>
            )}
            <button className="small" style={{ marginTop: servers.length ? 10 : 0 }} onClick={() => { setIn('translation', 'servers', [...servers, { url: '', model: '', enabled: true }]); setOpen(servers.length); }}>{t(k('model.add'))}</button>
            <div className="help" style={{ marginTop: 8 }}>{t(k('model.serversHelp'))}</div>
          </td></tr>
          <tr><td>{t(k('model.temperature'))}</td><td>{field('temperature', { type: 'number', min: 0, max: 2, step: 0.1, style: { width: 90 } })}</td></tr>
          <tr><td>{t(k('model.concurrency'))}</td><td>{field('concurrency', { type: 'number', min: 1, max: 32, style: { width: 90 } })} <span className="small muted">{t(k('model.concurrencyHelp'))}</span></td></tr>
          <tr><td>{t(k('model.batch'))}</td><td>{field('batch_size', { type: 'number', min: 1, max: 200, style: { width: 90 } })} <span className="small muted">{t(k('model.batchHelp'))}</span></td></tr>
          <tr><td>{t(k('model.timeout'))}</td><td>{field('timeout_s', { type: 'number', min: 5, max: 1800, style: { width: 90 } })} <span className="small muted">{t(k('model.seconds'))}</span></td></tr>
          <tr><td>{t(k('model.prompt'))}</td><td>
            <PromptField value={tr.prompt || ''} fallback={defaultPrompt} onChange={(v) => setIn('translation', 'prompt', v)} />
            <div className="help">{t(k('model.promptHelp'))}</div>
          </td></tr>
          <tr><td>{t(k('model.extra'))}</td><td>
            <textarea rows={2} className="mono" value={tr.extra || ''} placeholder='{"chat_template_kwargs": {"enable_thinking": false}}' onChange={(e) => setIn('translation', 'extra', e.target.value)} style={{ width: '100%' }} />
            <div className="help">{t(k('model.extraHelp'))}</div>
          </td></tr>
          <tr><td /><td>
            <button onClick={run} disabled={test?.busy}>{test?.busy ? t(k('model.testing')) : t(k('model.test'))}</button>
            <span className="small muted" style={{ marginLeft: 8 }}>{t(k('model.testHelp'))}</span>
            {test?.error && <div className="error small">{test.error}</div>}
            {test?.servers?.map((x) => (
              <div key={x.url} className={`small ${x.error ? 'error' : ''}`} style={{ marginTop: 6 }}>
                <span className="mono no-i18n">{x.url}</span>{' '}
                {x.error ? <span className="no-i18n">{x.error}</span>
                  : <>{t(k('model.testOk'), { ms: x.ms })} <span className="no-i18n">{x.results.map((y) => y.text || y.error).join(' · ')}</span></>}
              </div>
            ))}
          </td></tr>
        </tbody></table>
      </div>
      {languages.filter(([code]) => code !== 'en').map(([code, label]) => <LanguagePanel key={code} lang={code} label={label} servers={servers.filter((x) => x.id && x.url && x.model)} />)}
    </>
  );
}

/**
 * A prompt, shown as its real text: its own, else the one it falls back to (the shared prompt, or the default). What
 * is the same as the fallback is saved empty, so it keeps following that one; "Use the default again" goes back to it.
 */
function PromptField({ value, fallback, onChange }) {
  const { t } = useTranslation('admin');
  const k = (x) => `settings.translation.model.${x}`;
  const shown = value || fallback;
  const own = Boolean(value) && value.trim() !== fallback.trim();
  return (
    <>
      <textarea rows={Math.min(16, Math.max(6, shown.split('\n').length + 1))} className="mono small" value={shown}
        onChange={(e) => onChange(e.target.value.trim() === fallback.trim() ? '' : e.target.value)} style={{ width: '100%' }} />
      <div className="row small" style={{ gap: 8 }}>
        <span className="muted">{own ? t(k('promptOwn')) : t(k('promptFallback'))}</span>
        {own && <button className="small" onClick={() => onChange('')}>{t(k('defaultPrompt'))}</button>}
      </div>
    </>
  );
}

/**
 * The UI's languages: English (always), then the menus' list: take any out, add one, or put back one with files in
 * the source.
 */
function Languages({ defaultLanguage }) {
  const { t } = useTranslation('admin');
  const { nameOf } = useAuth();
  const k = (x) => `settings.translation.languages.${x}`;
  const [data, setData] = useState(null); // {languages, source}
  const [form, setForm] = useState({ code: '', label: '', name: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/i18n/languages').then(setData).catch((e) => setError(e.message)); }, []);
  const done = (r) => { setData(r); addLanguages(r.languages); };
  const add = async (body) => {
    setBusy(true); setError('');
    try {
      done(await api('/i18n/languages', { method: 'POST', body }));
      if (body === form) setForm({ code: '', label: '', name: '' });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const remove = async (l) => {
    if (!window.confirm(t(k(l.source ? 'removeSourceConfirm' : 'removeConfirm'), { label: l.label }))) return;
    setError('');
    try { done(await api(`/i18n/languages/${l.code}`, { method: 'DELETE' })); } catch (e) { setError(e.message); }
  };
  const list = data?.languages || [];
  const off = (data?.source || []).filter((x) => !list.some((l) => l.code === x.code));
  const texts = (source) => <td className="small muted">{t(k(source ? 'textsFiles' : 'textsSaved'))}</td>;
  return (
    <div className="sub-panel" style={{ marginTop: 0 }}>
      <h3>{t(k('title'))}</h3>
      <p className="small muted">{t(k('help'))}</p>
      <table className="small" style={{ width: '100%', marginBottom: 6 }}><thead><tr>
        <th style={{ width: 90 }}>{t(k('code'))}</th><th>{t(k('label'))}</th><th>{t(k('name'))}</th><th>{t(k('texts'))}</th><th>{t(k('addedBy'))}</th><th style={{ width: 150 }} />
      </tr></thead><tbody>
        <tr>
          <td className="mono no-i18n">en</td><td className="no-i18n">English</td><td className="no-i18n">English</td>
          <td className="small muted">{t(k('textsCode'))}</td><td /><td className="small muted">{t(k('always'))}</td>
        </tr>
        {list.map((l) => (
          <tr key={l.code}>
            <td className="mono no-i18n">{l.code}</td><td className="no-i18n">{l.label}</td><td className="no-i18n">{l.name}</td>
            {texts(l.source)}
            <td className="small muted">{l.by === 'seed' ? '' : nameOf(l.by)}</td>
            <td>{l.code === defaultLanguage
              ? <span className="small muted" title={t(k('defaultHelp'))}>{t(k('default'))}</span>
              : <button className="small link" onClick={() => remove(l)}>{t(k('remove'))}</button>}</td>
          </tr>
        ))}
        {off.map((x) => (
          <tr key={x.code} className="muted">
            <td className="mono no-i18n">{x.code}</td><td className="no-i18n">{x.label}</td><td className="no-i18n">{x.name}</td>
            {texts(true)}
            <td className="small">{t(k('takenOut'))}</td>
            <td><button className="small link" disabled={busy} onClick={() => add({ code: x.code })}>{t(k('putBack'))}</button></td>
          </tr>
        ))}
        <tr>
          <td><input value={form.code} placeholder="zh" className="mono" style={{ width: 70 }} onChange={(e) => setForm({ ...form, code: e.target.value.trim().toLowerCase() })} /></td>
          <td><input value={form.label} placeholder="中文" style={{ width: '90%' }} onChange={(e) => setForm({ ...form, label: e.target.value })} /></td>
          <td><input value={form.name} placeholder="Chinese" style={{ width: '90%' }} onChange={(e) => setForm({ ...form, name: e.target.value })} /></td>
          <td /><td />
          <td><button disabled={busy || !form.code || !form.label || !form.name} onClick={() => add(form)}>{t(k('add'))}</button></td>
        </tr>
      </tbody></table>
      <div className="help">{t(k('formHelp'))}</div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** One language: how much is translated per area; translate the missing texts with the model; screens; export. */
function LanguagePanel({ lang, label, servers }) {
  const { t } = useTranslation('admin');
  const k = (x) => `settings.translation.lang.${x}`;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [use, setUse] = useState(''); // the server to translate with: '' every one that is on
  const [serverOpen, setServerOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const load = () => Promise.all([api(`/i18n/entries/${lang}`), api(`/i18n/server-texts/${lang}`)])
    .then(([e, st]) => setData({ ...e, server: st.texts })).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const job = data?.bulk;
  // while the model translates: its progress every 2 s, the counts again when it is done
  useEffect(() => {
    if (job?.state !== 'running') return undefined;
    const timer = setInterval(async () => {
      const j = await api(`/i18n/bulk/${lang}`).catch(() => null);
      if (!j || j.state !== 'running') { clearInterval(timer); await load(); loadSaved(lang, true); } else setData((d) => ({ ...d, bulk: j }));
    }, 2000);
    return () => clearInterval(timer);
  }, [job?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="sub-panel"><h3>{label}</h3>{error ? <p className="error small">{error}</p> : <p className="muted small">…</p>}</div>;
  const { areas, missing } = progress(lang, data.entries, data.server);
  const sum = Object.values(areas).reduce((a, x) => ({ total: a.total + x.total, file: a.file + x.file, reviewed: a.reviewed + x.reviewed, draft: a.draft + x.draft, missing: a.missing + x.missing }),
    { total: 0, file: 0, reviewed: 0, draft: 0, missing: 0 });
  const bulk = async () => {
    setError(''); setMsg('');
    try {
      const j = await api(`/i18n/bulk/${lang}`, { method: 'POST', body: { items: missing.map(({ ns, key, english }) => ({ ns, key, english })), glossary: glossary(lang, data.entries), ...(use ? { servers: [use] } : {}) } });
      setData((d) => ({ ...d, bulk: j }));
    } catch (e) { setError(e.message); }
  };
  const stop = async () => setData({ ...data, bulk: await api(`/i18n/bulk/${lang}/stop`, { method: 'POST' }) });
  const exportFiles = async (write) => {
    setError(''); setMsg('');
    try {
      if (write) {
        const r = await api(`/i18n/export/${lang}`, { method: 'POST', body: { ...filesOf(lang), write: true } });
        setMsg(t(k('written'), { count: r.written.length, folder: r.folder }));
        return;
      }
      const res = await fetch(`/api/v1/i18n/export/${lang}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` }, body: JSON.stringify(filesOf(lang)) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = `locales-${lang}.zip`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { setError(e.message); }
  };
  const pct = (n) => (sum.total ? Math.round((100 * n) / sum.total) : 0);
  // which server translates (shared by this panel's two model buttons): every one that is on, or one
  const chooser = servers.length > 1 && (
    <select value={use} onChange={(e) => setUse(e.target.value)} title={t(k('useHelp'))}>
      <option value="">{t(k('useAll'))}</option>
      {servers.map((x) => <option key={x.id} value={x.id} className="no-i18n">{x.model} · {x.url.replace(/^https?:\/\//, '')}{x.enabled === false ? ` (${t(k('off'))})` : ''}</option>)}
    </select>
  );
  return (
    <div className="sub-panel">
      <div className="row">
        <h3 style={{ margin: 0 }}><span className="no-i18n">{label}</span> <span className="small muted mono">{lang}</span></h3>
        <span className="spacer" />
        <button onClick={() => startTranslateMode(lang)}>{t(k('screens'))}</button>
        {job?.state === 'running'
          ? <button onClick={stop}>{t(k('stop'))}</button>
          : <>
            {chooser}
            <button disabled={!missing.length} onClick={bulk}>{t(k('bulk'), { count: missing.length })}</button>
          </>}
        <button onClick={() => exportFiles(false)}>{t(k('export'))}</button>
        <button onClick={() => setImporting(true)} title={t('settings.translation.import.button.help')}>{t('settings.translation.import.button.label')}</button>
        <button className="small link" onClick={() => exportFiles(true)} title={t(k('writeHelp'))}>{t(k('write'))}</button>
      </div>
      <p className="small muted">{t(k('summary'), { total: sum.total, file: pct(sum.file), reviewed: pct(sum.reviewed), draft: pct(sum.draft), missing: pct(sum.missing) })}</p>
      {job && (
        <p className={`small ${job.state === 'failed' ? 'error' : ''}`}>
          {t(k(`job.${job.state}`), { done: job.done, total: job.total, failed: job.failed })}
          {job.errors?.length > 0 && <span className="muted no-i18n"> · {job.errors.slice(0, 3).map((x) => `${x.key ? `${x.ns}:${x.key}: ` : ''}${x.error}`).join(' · ')}</span>}
        </p>
      )}
      {job?.servers?.length > 1 && (
        <p className="small muted">{job.servers.map((x) => (
          <span key={x.url} style={{ marginRight: 12 }}><span className="mono no-i18n">{x.model ? `${x.model} · ` : ''}{x.url}</span> {t(k(x.state === 'stopped' ? 'serverStopped' : 'serverDone'), { done: x.done })}</span>
        ))}</p>
      )}
      {error && <p className="error small">{error}</p>}
      {msg && <p className="small">{msg}</p>}
      <table className="kv small"><tbody>
        <tr><td /><td className="muted">{t(k('cols'))}</td></tr>
        {Object.entries(areas).map(([ns, a]) => (
          <tr key={ns}><td className="mono">{AREA_NAMES[ns] ? t(k(AREA_NAMES[ns])) : `${ns}.json`}</td><td className="no-i18n">
            {a.total} · {t(k('row'), { file: a.file, reviewed: a.reviewed, draft: a.draft, missing: a.missing })}
          </td></tr>
        ))}
      </tbody></table>
      <div className="row" style={{ gap: 8, marginTop: 10, alignItems: 'center' }}>
        <button className="small" onClick={() => setServerOpen(!serverOpen)}>{t(k(serverOpen ? 'serverClose' : 'serverEdit'))}</button>
        <span className="small muted">{t(k('serverHelp'))}</span>
      </div>
      {importing && <ImportTexts lang={lang} entries={data.entries} server={data.server} onClose={() => setImporting(false)}
        onDone={async () => { await load(); await loadSaved(lang, true); }} />}
      {serverOpen && <ServerTexts lang={lang} texts={data.server} entries={data.entries} onSaved={load} job={job} chooser={chooser}
        start={async (items) => {
          setError(''); setMsg('');
          try {
            const j = await api(`/i18n/bulk/${lang}`, { method: 'POST', body: { items, glossary: glossary(lang, data.entries), ...(use ? { servers: [use] } : {}) } });
            setData((d) => ({ ...d, bulk: j }));
          } catch (e) { setError(e.message); }
        }} />}
    </div>
  );
}

const AREA_NAMES = { _dict: 'dict', _server: 'server', _words: 'words' };

/**
 * The server's own texts (errors, notifications; the words put in them) of one language: its file's, or the one
 * saved here. Saved when the field is left; empty: the file's again (English when it has none).
 */
function ServerTexts({ lang, texts, entries, onSaved, job, start, chooser }) {
  const { t } = useTranslation('admin');
  const k = (x) => `settings.translation.lang.${x}`;
  const [edits, setEdits] = useState({});
  const [error, setError] = useState('');
  const saved = new Map((entries || []).map((e) => [`${e.ns}|${e.key}`, e]));
  const rows = (texts || []).map((x) => {
    const id = `${x.ns}|${x.key}`;
    const e = saved.get(id);
    const state = e?.text ? (e.state === 'draft' ? 'draft' : 'reviewed') : x.file ? 'file' : 'missing';
    return { ...x, id, state, shown: e?.text || x.file || '' };
  });
  const save = async (x) => {
    if (!(x.id in edits) || edits[x.id] === x.shown) return;
    setError('');
    try {
      await api(`/i18n/entries/${lang}`, { method: 'PUT', body: { ns: x.ns, key: x.key, english: x.english, text: edits[x.id] === x.file ? '' : edits[x.id], state: 'reviewed' } });
      await onSaved();
      setEdits(({ [x.id]: _, ...rest }) => rest);
    } catch (e) { setError(e.message); }
  };
  const STATES = ['missing', 'draft', 'reviewed', 'file'];
  const missing = rows.filter((x) => x.state === 'missing');
  const stateLabel = (v) => t(k(`serverState.${v}`));
  return (
    <div style={{ marginTop: 8 }}>
      {error && <p className="error small">{error}</p>}
      <DataTable id={`server-texts-${lang}`} compact rows={rows}
        toolbar={<>{chooser}<button className="small" disabled={!missing.length || job?.state === 'running'} title={t(k('serverBulkHelp'))}
          onClick={() => start(missing.map(({ ns, key, english }) => ({ ns, key, english })))}>{t(k('serverBulk'), { count: missing.length })}</button></>} rowKey={(x) => x.id} searchPlaceholder={t(k('serverFind'))}
        defaultSort={{ key: 'state', dir: 1 }}
        filters={[
          { key: 'area', label: t(k('serverArea')), options: optionsOf(rows, (x) => x.ns, (v) => t(k(v === '_words' ? 'words' : 'server'))), test: (x, v) => x.ns === v },
          { key: 'state', label: t(k('serverStateLabel')), options: optionsOf(rows, (x) => x.state, stateLabel), test: (x, v) => x.state === v },
        ]}
        columns={[
          { key: 'english', label: t(k('serverEnglish')), className: 'mono small no-i18n', search: (x) => `${x.english} ${x.shown}`, render: (x) => <span style={{ wordBreak: 'break-word' }}>{x.english}</span> },
          { key: 'ns', label: t(k('serverArea')), className: 'small muted', render: (x) => t(k(x.ns === '_words' ? 'words' : 'server')) },
          { key: 'state', label: t(k('serverStateLabel')), className: 'small', sort: (x) => STATES.indexOf(x.state), render: (x) => <span className={x.state === 'missing' ? 'error' : x.state === 'draft' ? 'warn-text' : 'muted'}>{stateLabel(x.state)}</span> },
          { key: 'text', label: t(k('serverText')), sortable: false, search: () => '', render: (x) => (
            <input className="no-i18n" style={{ width: '100%', minWidth: 260 }} value={x.id in edits ? edits[x.id] : x.shown} placeholder={x.file || ''}
              onClick={(ev) => ev.stopPropagation()} onChange={(ev) => setEdits({ ...edits, [x.id]: ev.target.value })} onBlur={() => save(x)} />
          ) },
        ]} />
      <div className="help">{t(k('serverSaveHelp'))}</div>
    </div>
  );
}

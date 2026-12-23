/**
 * Import texts of one language from locale files: an export of Admin → Settings → Translation (locales-<code>.zip),
 * or its .json files (<code>/<area>.json, <code>.json, server-messages.<code>.json), e.g. from an older IDCP. Each
 * text is compared with what the app shows now; you choose which ones to take, and they are saved like texts made
 * here (POST /i18n/import/:lang).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, getToken } from './api.js';
import { Modal } from './components.jsx';
import { DataTable, optionsOf } from './DataTable.jsx';
import { fileText, NAMESPACES } from './i18n.js';
import { textsFor } from './translations.js';

/** {{name}}, {0}, <b>: what a translation must keep exactly (as the server checks it). */
const marks = (s) => (String(s || '').match(/\{\{[^}]+\}\}|\{\d+(\|w)?\}|<\/?[a-zA-Z0-9]+\s*\/?>/g) || []).sort().join(' ');

function flat(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, key, out);
    else if (typeof v === 'string' && v) out.push({ key, text: v });
  }
  return out;
}

/** The texts in the files, [{lang, ns, key, text}] (lang: of the file's name or folder, '' when it has none). */
function textsOfFiles(files) {
  const out = [];
  for (const [path, json] of Object.entries(files)) {
    if (!json || typeof json !== 'object') continue;
    const parts = path.replace(/\\/g, '/').split('/');
    const base = parts[parts.length - 1].replace(/\.json$/i, '');
    const folder = parts.length > 1 ? parts[parts.length - 2] : '';
    const code = (v) => (/^[a-z]{2,3}$/.test(v) ? v : '');
    const server = /^server-messages\.([a-z]{2,3})$/.exec(base);
    if (server) {
      for (const ns of ['_server', '_words']) for (const [key, text] of Object.entries(json[ns] || {})) if (typeof text === 'string' && text) out.push({ lang: server[1], ns, key, text });
    } else if (NAMESPACES.includes(base)) {
      for (const x of flat(json)) out.push({ lang: code(folder), ns: base, ...x });
    } else if (code(base)) {
      for (const [key, text] of Object.entries(json)) if (typeof text === 'string' && text) out.push({ lang: base, ns: '_dict', key, text });
    }
  }
  return out;
}

const AREAS = { _dict: 'dict', _server: 'server', _words: 'words' };

export function ImportTexts({ lang, entries, server, onClose, onDone }) {
  const { t } = useTranslation('admin');
  const k = (x) => `settings.translation.import.${x}`;
  const [rows, setRows] = useState(null);
  const [counts, setCounts] = useState(null);
  const [note, setNote] = useState('');
  const [selection, setSelection] = useState([]);
  const [reviewed, setReviewed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const read = async (list) => {
    setError(''); setNote(''); setRows(null); setDone(null);
    setBusy(true);
    try {
      const files = {};
      for (const f of list) {
        const name = f.webkitRelativePath || f.name;
        if (/\.zip$/i.test(f.name)) {
          const res = await fetch('/api/v1/i18n/import/read', { method: 'POST', headers: { 'Content-Type': 'application/zip', Authorization: `Bearer ${getToken()}` }, body: f });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
          Object.assign(files, body.files);
        } else if (/\.json$/i.test(f.name)) {
          try { files[name] = JSON.parse((await f.text()).replace(/^﻿/, '')); } catch { throw new Error(t(k('notJson'), { file: f.name })); }
        }
      }
      let found = textsOfFiles(files);
      const langs = [...new Set(found.map((x) => x.lang).filter(Boolean))];
      if (langs.includes(lang)) found = found.filter((x) => x.lang === lang || !x.lang);
      else if (langs.length > 1) { setNote(t(k('otherLanguages'), { langs: langs.join(', ') })); found = []; }
      else if (langs.length === 1) setNote(t(k('oneLanguage'), { from: langs[0], to: lang }));
      // what the app has now
      const known = new Map(textsFor(lang).map((x) => [`${x.ns}|${x.key}`, x.english]));
      const serverTexts = new Map((server || []).map((x) => [`${x.ns}|${x.key}`, x]));
      const saved = new Map((entries || []).map((e) => [`${e.ns}|${e.key}`, e]));
      const c = { files: Object.keys(files).length, texts: found.length, same: 0, gone: 0, unfit: 0 };
      const out = [];
      const seen = new Set();
      for (const x of found) {
        const id = `${x.ns}|${x.key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const sv = serverTexts.get(id);
        const english = sv ? sv.english : known.get(id);
        if (english === undefined) { c.gone += 1; continue; }
        const now = saved.get(id)?.text || (sv ? sv.file : fileText(lang, x.ns, x.key)) || '';
        if (now === x.text) { c.same += 1; continue; }
        if (marks(x.text) !== marks(english)) { c.unfit += 1; continue; }
        out.push({ id, ns: x.ns, key: x.key, english, now, text: x.text, kind: now ? 'changed' : 'new' });
      }
      setCounts(c);
      setRows(out);
      setSelection(out.filter((x) => x.kind === 'new').map((x) => x.id));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true); setError('');
    try {
      const chosen = new Set(selection);
      const r = await api(`/i18n/import/${lang}`, { method: 'POST', body: { state: reviewed ? 'reviewed' : 'draft', entries: rows.filter((x) => chosen.has(x.id)).map(({ ns, key, english, text }) => ({ ns, key, english, text })) } });
      setDone(r);
      await onDone();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const area = (ns) => (AREAS[ns] ? t(`settings.translation.lang.${AREAS[ns]}`) : `${ns}.json`);
  return (
    <Modal wide title={t(k('title'), { lang })} onClose={onClose}
      footer={rows && !done ? <div className="row" style={{ width: '100%' }}>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> {t(k('reviewed'))}</label>
        <span className="spacer" />
        <button onClick={onClose}>{t(k('cancel'))}</button>
        <button className="primary" disabled={busy || !selection.length} onClick={save}>{t(k('take'), { count: selection.length })}</button>
      </div> : <button onClick={onClose}>{t(k('close'))}</button>}>
      <p className="small muted">{t(k('help'))}</p>
      <div className="row" style={{ gap: 8 }}>
        <input type="file" accept=".zip,.json" multiple disabled={busy} onChange={(e) => e.target.files.length && read([...e.target.files])} />
        {busy && <span className="small muted">…</span>}
      </div>
      {error && <p className="error small">{error}</p>}
      {note && <p className="small">{note}</p>}
      {counts && <p className="small">{t(k('summary'), { ...counts, differ: rows.length })}</p>}
      {done && <p className="small">{t(k('saved'), { count: done.saved })}{done.refused?.length ? ` ${t(k('refused'), { count: done.refused.length })}` : ''}</p>}
      {rows && !done && rows.length > 0 && (
        <DataTable id={`import-${lang}`} compact selectable selection={selection} onSelectionChange={setSelection}
          rows={rows} rowKey={(x) => x.id} searchPlaceholder={t(k('find'))} defaultSort={{ key: 'kind', dir: -1 }}
          filters={[
            { key: 'kind', label: t(k('kind')), options: optionsOf(rows, (x) => x.kind, (v) => t(k(`kinds.${v}`))), test: (x, v) => x.kind === v },
            { key: 'area', label: t(k('area')), options: optionsOf(rows, (x) => x.ns, area), test: (x, v) => x.ns === v },
          ]}
          columns={[
            { key: 'kind', label: t(k('kind')), className: 'small', render: (x) => <span className={x.kind === 'new' ? 'up-text' : 'warn-text'}>{t(k(`kinds.${x.kind}`))}</span> },
            { key: 'ns', label: t(k('area')), className: 'small muted mono', render: (x) => area(x.ns) },
            { key: 'english', label: t(k('english')), className: 'small no-i18n', search: (x) => `${x.english} ${x.key} ${x.now} ${x.text}`, render: (x) => <div style={{ wordBreak: 'break-word' }}>{x.english}<div className="muted mono" style={{ fontSize: '0.85em' }}>{x.key === x.english ? '' : x.key}</div></div> },
            { key: 'now', label: t(k('now')), className: 'small no-i18n', render: (x) => (x.now ? <span style={{ wordBreak: 'break-word' }}>{x.now}</span> : <span className="muted">{t(k('none'))}</span>) },
            { key: 'text', label: t(k('fromFile')), className: 'small no-i18n', render: (x) => <span style={{ wordBreak: 'break-word' }}>{x.text}</span> },
          ]} />
      )}
    </Modal>
  );
}

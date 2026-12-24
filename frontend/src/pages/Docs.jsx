import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { dialog, IconButton, Modal, useAsync } from '../components.jsx';
import { currentLanguage, useLanguages } from '../i18n.js';
import { useScheme } from '../theme.js';

// the groups of the list: the main sidebar's, with "Getting started" first and "More" (anything else) last
const DOC_SECTIONS = ['start', 'catalog', 'pipelines', 'quality', 'connections', 'admin', 'more']; // the sidebar's order
const SIDEBAR_GROUP = { pipelines: 'common:nav.pipelinesGroup', catalog: 'common:nav.catalogGroup', quality: 'common:nav.qualityGroup', connections: 'common:nav.connectionsGroup', admin: 'common:nav.adminGroup' };
const sectionLabel = (t, sec) => t(SIDEBAR_GROUP[sec] || `docs.sections.${sec}`);

/** Markdown -> safe HTML (no scripts, whoever wrote the page). */
const render = (md) => DOMPurify.sanitize(marked.parse(md || '', { gfm: true, breaks: false }));

/** A heading's section name in links (/docs/<page>#<section>): its words in lower case, spaces as -, no punctuation. */
export const sectionId = (text) => String(text || '').trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-').replace(/-+/g, '-');

/** The section name of a Markdown heading line ("## The `x` step"), as its rendered text gives it. */
function headingId(line) {
  const div = document.createElement('div');
  div.innerHTML = DOMPurify.sanitize(marked.parseInline(line.replace(/^#+\s*/, '')));
  return sectionId(div.textContent);
}

/** The UI language, as the language menu sets it (renders again when it changes). */
function useUiLanguage() {
  const [lang, setLang] = useState(currentLanguage);
  useEffect(() => {
    const changed = () => setLang(currentLanguage());
    window.addEventListener('idfp:language', changed);
    return () => window.removeEventListener('idfp:language', changed);
  }, []);
  return lang;
}

/** Documentation: pages in Markdown, read by everyone, written by admins. /docs and /docs/:slug */
export default function Docs() {
  const { t } = useTranslation('library');
  const { slug } = useParams();
  const navigate = useNavigate();
  const { can, nameOf } = useAuth();
  const languages = useLanguages();
  const uiLang = useUiLanguage();
  const languageName = (code) => languages.find(([c]) => c === code)?.[1] || code;
  const [showEnglish, setShowEnglish] = useState(false); // the reader asked for the English page
  const lang = showEnglish ? 'en' : uiLang;
  const [translations, setTranslations] = useState(false); // the admins' Translations dialog
  const list = useAsync(() => api(`/docs?lang=${enc(uiLang)}`), [uiLang]);
  const current = slug || list.data?.[0]?.slug;
  const [page, setPage] = useState(null);
  const [edit, setEdit] = useState(null); // {title, slug, order, body, isNew}
  const [error, setError] = useState('');
  const article = useRef(null);
  const { hash } = useLocation();

  // every heading gets its section name as id and a # link to copy; /docs/<page>#<section> scrolls there. The start
  // of a name is enough (#text_embed finds "text_embed: a vector per row"), so links survive a longer heading.
  useEffect(() => {
    const el = article.current;
    if (!el) return;
    const seen = {};
    // a translated page: each heading keeps the English heading's section name (links work in every language)
    const hs = [...el.querySelectorAll('h1, h2, h3, h4')];
    const english = page?.english?.headings?.filter((x) => /^#{1,4}\s/.test(x)).map(headingId);
    const byOrder = english && english.length === hs.length ? english : null;
    for (const [i, h] of hs.entries()) {
      if (h.dataset.section) continue;
      let id = byOrder?.[i] || sectionId(h.textContent);
      if (!id) continue;
      seen[id] = (seen[id] || 0) + 1;
      if (seen[id] > 1) id = `${id}-${seen[id] - 1}`;
      h.id = id;
      h.dataset.section = '1';
      const a = document.createElement('a');
      a.className = 'section-link';
      a.href = `#${id}`;
      a.textContent = '#';
      a.title = t('docs.sectionLink');
      a.setAttribute('aria-label', t('docs.sectionLink'));
      h.appendChild(a);
    }
    const want = decodeURIComponent(hash.slice(1)).toLowerCase();
    if (!want) return;
    const ids = [...el.querySelectorAll('[data-section]')];
    const target = ids.find((x) => x.id === want) || ids.find((x) => x.id.startsWith(`${want}-`));
    target?.scrollIntoView({ block: 'start' });
  }, [page, hash, edit, t]);

  useEffect(() => {
    setEdit(null);
    if (!current) { setPage(null); return; }
    let stale = false; // a newer page or language was asked for meanwhile: this answer is not shown
    api(`/docs/${enc(current)}?lang=${enc(lang)}`).then((p) => { if (!stale) setPage(p); }).catch((e) => { if (!stale) { setPage(null); setError(e.message); } });
    return () => { stale = true; };
  }, [current, lang]);
  const reloadPage = () => api(`/docs/${enc(current)}?lang=${enc(lang)}`).then(setPage).catch((e) => setError(e.message));

  // links between pages (/docs/...) and to other screens stay in the app
  const onLink = (e) => {
    const a = e.target.closest('a');
    const href = a?.getAttribute('href') || '';
    if (href.startsWith('/') && !href.startsWith('//')) { e.preventDefault(); navigate(href); }
    else if (href.startsWith('#')) { e.preventDefault(); navigate({ hash: href }, { replace: true }); }
  };

  const save = async () => {
    setError('');
    if (edit.translation) {
      try {
        await api(`/docs/${enc(page.slug)}/translations/${enc(edit.translation)}`, { method: 'PUT', body: { title: edit.title, body: edit.body } });
        setEdit(null);
        await Promise.all([list.reload(), reloadPage()]);
      } catch (e) {
        setError(e.message);
      }
      return;
    }
    try {
      const body = { title: edit.title, slug: edit.slug || undefined, order: Number(edit.order), section: edit.section || 'more', body: edit.body, draft: Boolean(edit.draft) };
      const saved = edit.isNew ? await api('/docs', { method: 'POST', body }) : await api(`/docs/${enc(page.slug)}`, { method: 'PUT', body });
      await list.reload();
      setEdit(null);
      if (saved.slug === current) setPage(saved); else navigate(`/docs/${enc(saved.slug)}`);
    } catch (e) {
      setError(e.message);
    }
  };
  /** A draft page becomes visible to everyone. */
  const publish = async () => {
    try {
      const saved = await api(`/docs/${enc(page.slug)}`, { method: 'PUT', body: { draft: false } });
      setPage(saved);
      list.reload();
    } catch (e) {
      setError(e.message);
    }
  };
  const remove = async () => {
    if (!(await dialog.confirm({ title: t('docs.delete.title'), danger: true, confirmLabel: t('shared.delete'), message: t('docs.delete.message', { title: page.title }) }))) return;
    try {
      await api(`/docs/${enc(page.slug)}`, { method: 'DELETE' });
      await list.reload();
      navigate('/docs');
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div className="docs">
      <aside className="docs-nav">
        <div className="row"><h1 style={{ margin: 0 }}>{t('docs.title')}</h1><span className="spacer" />
          {can('admin') && <button className="small" onClick={() => setEdit({ title: '', slug: '', order: ((list.data || []).at(-1)?.order || 0) + 10, section: 'more', body: '', draft: true, isNew: true })}>{t('docs.newPage')}</button>}
        </div>
        <nav>
          {DOC_SECTIONS.map((sec) => {
            const pages = (list.data || []).filter((d) => (DOC_SECTIONS.includes(d.section) ? d.section : 'more') === sec);
            if (!pages.length) return null;
            return (
              <div key={sec} className="docs-group">
                <div className="docs-group-title">{sectionLabel(t, sec)}</div>
                {pages.map((d) => (
                  <a key={d.slug} href={`/docs/${d.slug}`} className={`no-i18n${d.slug === current ? ' on' : ''}`} onClick={(e) => { e.preventDefault(); navigate(`/docs/${enc(d.slug)}`); }}>{d.title}{d.draft && <span className="badge pending" style={{ marginLeft: 6 }}>{t('docs.draftBadge')}</span>}</a>
                ))}
              </div>
            );
          })}
          {list.data && !list.data.length && <p className="muted small">{t('docs.noPages')}</p>}
        </nav>
      </aside>
      <section className={`docs-main${edit ? ' editing' : ''}`}>
        {error && <div className="banner bad" onClick={() => setError('')}>{error}</div>}
        {edit ? (
          <DocEditor edit={edit} setEdit={setEdit} onSave={save} onCancel={() => setEdit(null)} />
        ) : page ? (
          <>
            <div className="row docs-head">
              <h1 className="no-i18n" style={{ margin: 0 }}>{page.title}</h1>
              <span className="spacer" />
              <span className="small muted">{t('docs.updated', { time: fmtTime(page.updated_at), user: nameOf(page.updated_by) })}</span>
              {can('admin') && <IconButton icon="translate" side="bottom" label={t('docs.tr.button')} tip={t('docs.tr.buttonTip')} onClick={() => setTranslations(true)} />}
              {can('admin') && <IconButton icon="edit" side="bottom" label={t('docs.edit.label')} tip={page.translation ? t('docs.tr.editTip', { language: languageName(page.lang) }) : t('docs.edit.tip')}
                onClick={() => setEdit(page.translation ? { title: page.title, body: page.body, translation: page.lang, english: page.english, language: languageName(page.lang) } : { ...page, isNew: false })} />}
              {can('admin') && <IconButton icon="trash" danger side="bottom" label={t('docs.delete.title')} tip={t('docs.delete.tip')} onClick={remove} />}
            </div>
            {page.draft && (
              <div className="banner warn row">
                <span><Trans t={t} i18nKey="docs.draftBanner" components={{ b: <b /> }} /></span>
                <span className="spacer" />
                <button className="small primary" onClick={publish}>{t('docs.publishPage')}</button>
              </div>
            )}
            <LanguageBanner page={page} uiLang={uiLang} showEnglish={showEnglish} setShowEnglish={setShowEnglish} languageName={languageName} />
            {/* eslint-disable-next-line react/no-danger -- sanitized above */}
            <article ref={article} className="doc-body" onClick={onLink} dangerouslySetInnerHTML={{ __html: render(page.body) }} />
          </>
        ) : (
          <p className="muted">{list.data?.length === 0 ? t('docs.noDocs') : t('shared.loading')}</p>
        )}
      </section>
      {translations && page && <TranslationsDialog page={page} languages={languages.filter(([c]) => c !== 'en')} onClose={() => setTranslations(false)}
        onEdit={async (code) => { // write or correct a translation by hand: its text, or the English one to start from
          try {
            const tr = await api(`/docs/${enc(page.slug)}/translations/${enc(code)}`);
            setTranslations(false);
            setEdit({ title: tr.title || tr.english.title, body: tr.body || tr.english.body, translation: code, english: { title: tr.english.title }, language: languageName(code) });
          } catch (e) { setError(e.message); }
        }}
        onChanged={() => Promise.all([list.reload(), reloadPage()])} />}
    </div>
  );
}

/** Which language the reader sees: a translation (made by the model, or older than the English page) or English. */
function LanguageBanner({ page, uiLang, showEnglish, setShowEnglish, languageName }) {
  const { t } = useTranslation('library');
  if (uiLang === 'en') return null;
  const language = languageName(uiLang);
  if (showEnglish) {
    if (!page.translations?.[uiLang]) return null;
    return (
      <div className="banner row"><span>{t('docs.tr.shownInEnglish')}</span><span className="spacer" />
        <button className="small" onClick={() => setShowEnglish(false)}>{t('docs.tr.showIn', { language })}</button></div>
    );
  }
  const tr = page.translation;
  if (!tr) return <div className="banner row"><span>{t('docs.tr.notTranslated', { language })}</span></div>;
  const notes = [tr.outdated && t('docs.tr.outdated'), tr.machine && !tr.reviewed && t('docs.tr.machine'), tr.kept_english > 0 && t('docs.tr.keptEnglish', { count: tr.kept_english })].filter(Boolean);
  if (!notes.length) {
    return <div className="row small muted" style={{ marginBottom: 8 }}><span className="spacer" /><button className="small" onClick={() => setShowEnglish(true)}>{t('docs.tr.showEnglish')}</button></div>;
  }
  return (
    <div className={`banner row${tr.outdated ? ' warn' : ''}`}><span>{notes.join(' ')}</span><span className="spacer" />
      <button className="small" onClick={() => setShowEnglish(true)}>{t('docs.tr.showEnglish')}</button></div>
  );
}

/** Admins: this page in the UI's other languages (made by the model, written or checked by a person), and runs that translate every page. */
function TranslationsDialog({ page, languages, onClose, onChanged, onEdit }) {
  const { t } = useTranslation('library');
  const [jobs, setJobs] = useState({});
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const states = page.translations || {};
  const loadJobs = async () => {
    const out = {};
    for (const [code] of languages) out[code] = await api(`/docs/translate/${enc(code)}`).catch(() => null);
    setJobs(out);
    return out;
  };
  const running = Object.values(jobs).some((j) => j?.state === 'running');
  useEffect(() => { loadJobs(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(async () => {
      const now = await loadJobs();
      if (!Object.values(now).some((j) => j?.state === 'running')) onChanged();
    }, 2000);
    return () => clearInterval(id);
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn) => {
    setError('');
    setNote('');
    try { await fn(); } catch (e) { setError(e.message); }
  };
  const translateThis = (code) => act(async () => {
    const s = states[code];
    if (s && !s.machine && !(await dialog.confirm({ title: t('docs.tr.replaceTitle'), danger: true, confirmLabel: t('docs.tr.translate'), message: t('docs.tr.replaceMessage') }))) return;
    await api(`/docs/translate/${enc(code)}`, { method: 'POST', body: { slugs: [page.slug], force: true } });
    await loadJobs();
  });
  const translateAll = (code) => act(async () => {
    await api(`/docs/translate/${enc(code)}`, { method: 'POST', body: { only: 'outdated' } });
    await loadJobs();
  });
  const stop = (code) => act(async () => { await api(`/docs/translate/${enc(code)}/stop`, { method: 'POST' }); await loadJobs(); });
  const reviewed = (code) => act(async () => { await api(`/docs/${enc(page.slug)}/translations/${enc(code)}`, { method: 'PUT', body: { reviewed: true } }); await onChanged(); });
  const remove = (code, name) => act(async () => {
    if (!(await dialog.confirm({ title: t('docs.tr.deleteTitle'), danger: true, confirmLabel: t('shared.delete'), message: t('docs.tr.deleteMessage', { language: name, title: page.english?.title || page.title }) }))) return;
    await api(`/docs/${enc(page.slug)}/translations/${enc(code)}`, { method: 'DELETE' });
    await onChanged();
  });
  const writeFiles = (code) => act(async () => {
    const r = await api(`/docs/translations/${enc(code)}/write-files`, { method: 'POST' });
    setNote(t('docs.tr.written', { count: r.written.length, dir: r.dir }));
  });
  const stateText = (s) => {
    if (!s) return t('docs.tr.state.none');
    const words = [s.machine ? (s.reviewed ? t('docs.tr.state.machineReviewed') : t('docs.tr.state.machine')) : t('docs.tr.state.person')];
    if (s.outdated) words.push(t('docs.tr.state.outdated'));
    return words.join(', ');
  };
  return (
    <Modal title={t('docs.tr.title', { title: page.english?.title || page.title })} wide onClose={onClose}>
      {error && <div className="banner bad">{error}</div>}
      {note && <div className="banner ok">{note}</div>}
      <p className="small muted" style={{ marginTop: 0 }}>{t('docs.tr.help')}</p>
      <table className="list">
        <thead><tr><th>{t('docs.tr.language')}</th><th>{t('docs.tr.thisPage')}</th><th>{t('docs.tr.allPages')}</th><th /></tr></thead>
        <tbody>
          {languages.map(([code, name]) => {
            const s = states[code];
            const j = jobs[code];
            return (
              <tr key={code}>
                <td>{name} <span className="muted small">{code}</span></td>
                <td><span className={s?.outdated ? 'warn-text' : ''}>{stateText(s)}</span></td>
                <td className="small">
                  {j?.state === 'running' ? t('docs.tr.job.running', { done: j.done, total: j.total, page: j.current || '' })
                    : j ? t(`docs.tr.job.${j.state}`, { done: j.done, total: j.total, errors: j.errors.length }) : ''}
                  {j?.errors?.length > 0 && <div className="bad-text" title={j.errors.map((e) => `${e.slug}: ${e.error}`).join('\n')}>{j.errors[0].slug}: {j.errors[0].error}</div>}
                </td>
                <td className="actions">
                  <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
                    <button className="small" disabled={j?.state === 'running'} title={t('docs.tr.translateTip')} onClick={() => translateThis(code)}>{s ? t('docs.tr.translateAgain') : t('docs.tr.translate')}</button>
                    <button className="small" title={t('docs.tr.editByHandTip')} onClick={() => onEdit(code)}>{s ? t('docs.tr.editByHand') : t('docs.tr.writeByHand')}</button>
                    {s && s.machine && !s.reviewed && <button className="small" title={t('docs.tr.reviewedTip')} onClick={() => reviewed(code)}>{t('docs.tr.markReviewed')}</button>}
                    {s && <button className="small danger" onClick={() => remove(code, name)}>{t('shared.delete')}</button>}
                    {j?.state === 'running'
                      ? <button className="small" onClick={() => stop(code)}>{t('docs.tr.stop')}</button>
                      : <button className="small" title={t('docs.tr.allTip')} onClick={() => translateAll(code)}>{t('docs.tr.translateAll')}</button>}
                    <button className="small" title={t('docs.tr.writeTip')} onClick={() => writeFiles(code)}>{t('docs.tr.write')}</button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Modal>
  );
}

function DocEditor({ edit, setEdit, onSave, onCancel }) {
  const { t } = useTranslation('library');
  const scheme = useScheme();
  const html = useMemo(() => render(edit.body), [edit.body]);
  const set = (patch) => setEdit((e) => ({ ...e, ...patch }));
  return (
    <div>
      <div className="row" style={{ alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 2, minWidth: 220 }}>{t('docs.editor.title')}<input value={edit.title} autoFocus onChange={(e) => set({ title: e.target.value })} /></label>
        {!edit.translation && <>
        <label className="field" style={{ flex: 1, minWidth: 160 }}>{t('docs.editor.address')}<input value={edit.slug || ''} placeholder={t('docs.editor.addressPlaceholder')} title={t('docs.editor.addressTip')} onChange={(e) => set({ slug: e.target.value })} /></label>
        <label className="field" style={{ width: 170 }}>{t('docs.editor.section')}
          <select value={edit.section || 'more'} onChange={(e) => set({ section: e.target.value })}>
            {DOC_SECTIONS.map((sec) => <option key={sec} value={sec}>{sectionLabel(t, sec)}</option>)}
          </select>
        </label>
        <label className="field" style={{ width: 110 }}>{t('docs.editor.position')}<input type="number" value={edit.order} onChange={(e) => set({ order: e.target.value })} /></label>
        <label className="check" style={{ marginBottom: 14 }} title={t('docs.editor.draftTip')}>
          <input type="checkbox" checked={Boolean(edit.draft)} onChange={(e) => set({ draft: e.target.checked })} /> {t('docs.editor.draft')}
        </label>
        </>}
        <span className="spacer" />
        <div className="row" style={{ marginBottom: 10 }}>
          <button onClick={onCancel}>{t('shared.cancel')}</button>
          <button className="primary" disabled={!edit.title.trim()} onClick={onSave}>{edit.isNew ? t('docs.editor.create') : t('docs.editor.save')}</button>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        {edit.translation ? t('docs.tr.editorHelp', { title: edit.english?.title || '', language: edit.language || edit.translation }) : t('docs.editor.markdownHelp')}

      </p>
      <div className="docs-edit">
        <CodeMirror value={edit.body} theme={scheme} extensions={[markdown(), EditorView.lineWrapping]} onChange={(v) => set({ body: v })} height="calc(100vh - 290px)" />
        {/* eslint-disable-next-line react/no-danger -- sanitized */}
        <article className="doc-body preview" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
}

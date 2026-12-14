import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { api, enc, fmtTime } from '../api.js';
import { useAuth } from '../auth.jsx';
import { dialog, IconButton, useAsync } from '../components.jsx';
import { useScheme } from '../theme.js';

// the groups of the list: the main sidebar's, with "Getting started" first and "More" (anything else) last
const DOC_SECTIONS = ['start', 'catalog', 'pipelines', 'quality', 'connections', 'admin', 'more']; // the sidebar's order
const SIDEBAR_GROUP = { pipelines: 'common:nav.pipelinesGroup', catalog: 'common:nav.catalogGroup', quality: 'common:nav.qualityGroup', connections: 'common:nav.connectionsGroup', admin: 'common:nav.adminGroup' };
const sectionLabel = (t, sec) => t(SIDEBAR_GROUP[sec] || `docs.sections.${sec}`);

/** Markdown -> safe HTML (no scripts, whoever wrote the page). */
const render = (md) => DOMPurify.sanitize(marked.parse(md || '', { gfm: true, breaks: false }));

/** Documentation: pages in Markdown, read by everyone, written by admins. /docs and /docs/:slug */
export default function Docs() {
  const { t } = useTranslation('library');
  const { slug } = useParams();
  const navigate = useNavigate();
  const { can, nameOf } = useAuth();
  const list = useAsync(() => api('/docs'));
  const current = slug || list.data?.[0]?.slug;
  const [page, setPage] = useState(null);
  const [edit, setEdit] = useState(null); // {title, slug, order, body, isNew}
  const [error, setError] = useState('');

  useEffect(() => {
    setEdit(null);
    if (!current) { setPage(null); return; }
    api(`/docs/${enc(current)}`).then(setPage).catch((e) => { setPage(null); setError(e.message); });
  }, [current]);

  // links between pages (/docs/...) and to other screens stay in the app
  const onLink = (e) => {
    const a = e.target.closest('a');
    const href = a?.getAttribute('href') || '';
    if (href.startsWith('/') && !href.startsWith('//')) { e.preventDefault(); navigate(href); }
  };

  const save = async () => {
    setError('');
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
                  <a key={d.slug} href={`/docs/${d.slug}`} className={d.slug === current ? 'on' : ''} onClick={(e) => { e.preventDefault(); navigate(`/docs/${enc(d.slug)}`); }}>{d.title}{d.draft && <span className="badge pending" style={{ marginLeft: 6 }}>{t('docs.draftBadge')}</span>}</a>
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
              <h1 style={{ margin: 0 }}>{page.title}</h1>
              <span className="spacer" />
              <span className="small muted">{t('docs.updated', { time: fmtTime(page.updated_at), user: nameOf(page.updated_by) })}</span>
              {can('admin') && <IconButton icon="edit" side="bottom" label={t('docs.edit.label')} tip={t('docs.edit.tip')} onClick={() => setEdit({ ...page, isNew: false })} />}
              {can('admin') && <IconButton icon="trash" danger side="bottom" label={t('docs.delete.title')} tip={t('docs.delete.tip')} onClick={remove} />}
            </div>
            {page.draft && (
              <div className="banner warn row">
                <span><Trans t={t} i18nKey="docs.draftBanner" components={{ b: <b /> }} /></span>
                <span className="spacer" />
                <button className="small primary" onClick={publish}>{t('docs.publishPage')}</button>
              </div>
            )}
            {/* eslint-disable-next-line react/no-danger -- sanitized above */}
            <article className="doc-body" onClick={onLink} dangerouslySetInnerHTML={{ __html: render(page.body) }} />
          </>
        ) : (
          <p className="muted">{list.data?.length === 0 ? t('docs.noDocs') : t('shared.loading')}</p>
        )}
      </section>
    </div>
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
        <span className="spacer" />
        <div className="row" style={{ marginBottom: 10 }}>
          <button onClick={onCancel}>{t('shared.cancel')}</button>
          <button className="primary" disabled={!edit.title.trim()} onClick={onSave}>{edit.isNew ? t('docs.editor.create') : t('docs.editor.save')}</button>
        </div>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        {t('docs.editor.markdownHelp')}

      </p>
      <div className="docs-edit">
        <CodeMirror value={edit.body} theme={scheme} extensions={[markdown(), EditorView.lineWrapping]} onChange={(v) => set({ body: v })} height="calc(100vh - 290px)" />
        {/* eslint-disable-next-line react/no-danger -- sanitized */}
        <article className="doc-body preview" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
}

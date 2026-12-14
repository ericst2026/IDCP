import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from './api.js';
import { Icon } from './components.jsx';

// the server's result groups (kind) -> common:nav.* label keys
const KIND_KEYS = { Flows: 'flows', Operators: 'operators', 'Exported datasets': 'assets', 'Data assets': 'assets', 'Data sources': 'datasources', Storage: 'storage', Docs: 'docs', Runs: 'runs', Datasets: 'datasets', 'Check rules': 'checkRules' };

/**
 * The top bar's search over everything (datasets, found tables not registered yet, flows, operators, check rules,
 * exported datasets, data sources, storage, docs, runs). Results grouped by kind; arrow keys + Enter open one (Enter with nothing chosen: the Search
 * page); "See all results" opens the Search page with the query; "/" anywhere focuses the box; Esc closes.
 */
export default function GlobalSearch() {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef(null);
  const input = useRef(null);
  const seq = useRef(0);

  useEffect(() => {
    const text = q.trim();
    if (!text) { setRes(null); return undefined; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      api('/search', { query: { q: text } }).then((r) => { if (mine === seq.current) { setRes(r); setActive(0); } }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  // "/" focuses the search (unless typing somewhere); a click outside closes the results
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !['input', 'textarea', 'select'].includes(tag) && !e.target.isContentEditable) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    const onClick = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onClick); };
  }, []);

  const flat = (res?.groups || []).flatMap((g) => g.items.map((it) => ({ ...it, kind: g.kind })));
  const go = (it) => {
    if (!it) return;
    setOpen(false);
    setQ('');
    input.current?.blur();
    navigate(it.to);
  };
  const all = `/search?q=${encodeURIComponent(q.trim())}`;
  const keys = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, flat.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    if (e.key === 'Enter') { e.preventDefault(); if (q.trim()) go(flat[active] || { to: all }); }
    if (e.key === 'Escape') { setOpen(false); input.current?.blur(); }
  };

  let i = -1;
  return (
    <div className="gsearch" ref={box}>
      <span className="gsearch-icon"><Icon name="search" size={16} /></span>
      <input ref={input} type="search" value={q} placeholder={t('search.placeholder')} aria-label={t('search.label')}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={keys} />
      {open && q.trim() && res && (
        <div className="gsearch-results">
          {!flat.length && <div className="muted small" style={{ padding: '10px 12px' }}>{t('search.nothingFound', { q: q.trim() })}</div>}
          {res.groups.map((g) => (
            <div key={g.kind}>
              <div className="gsearch-kind">{g.kind === 'Found tables' ? t('search.foundTables') : KIND_KEYS[g.kind] ? t(`nav.${KIND_KEYS[g.kind]}`) : g.kind}</div>
              {g.items.map((it) => {
                i += 1;
                const idx = i;
                return (
                  <div key={`${g.kind}-${it.to}-${it.title}`} className={`gsearch-item${idx === active ? ' active' : ''}`}
                    onMouseEnter={() => setActive(idx)} onMouseDown={(e) => { e.preventDefault(); go(it); }}>
                    <span className="gsearch-title">{it.title}</span>
                    {it.badge && <span className={`badge ${it.badge}`}>{t(`badge.${it.badge}`, { defaultValue: it.badge })}</span>}
                    {it.columns?.length > 0 && <span className="gsearch-cols">{t('search.columns', { names: it.columns.join(', ') })}</span>}
                    {it.detail && <span className="gsearch-detail">{it.detail}</span>}
                  </div>
                );
              })}
            </div>
          ))}
          <Link className="gsearch-all" to={all} onMouseDown={(e) => e.preventDefault()} onClick={() => { setOpen(false); setQ(''); input.current?.blur(); }}>{t('search.seeAll')}</Link>
        </div>
      )}
    </div>
  );
}

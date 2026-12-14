import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { summaryOf } from '../markdown.js';

// Favorites (☆) and recently used operators, kept per browser.
const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
export const favorites = () => load('idfp.ops.favorites');
export const recent = () => load('idfp.ops.recent');
export function toggleFavorite(name) {
  const f = favorites();
  localStorage.setItem('idfp.ops.favorites', JSON.stringify(f.includes(name) ? f.filter((x) => x !== name) : [name, ...f]));
}
export function markUsed(name) {
  localStorage.setItem('idfp.ops.recent', JSON.stringify([name, ...recent().filter((x) => x !== name)].slice(0, 10)));
}

const SHAPES = ['source', 'map', 'split', 'merge', 'aggregate', 'sink'];

/**
 * Search the operator registry on the server (never the whole list): a text box, filters (kind, shape),
 * ranked results a page at a time. `onResults` hands found operators to the editor's cache. Arrow keys + Enter or a double-click pick; a single click only highlights.
 * Items are draggable onto the canvas when `draggable`.
 */
export default function OperatorSearch({ onPick, onResults, draggable = false, autoFocus = false, initialShape = '', readOnly = false, empty = null }) {
  const { t } = useTranslation('editor');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [shape, setShape] = useState(initialShape);
  const [res, setRes] = useState({ rows: [], total: 0, categories: [] });
  const [limit, setLimit] = useState(30);
  const [active, setActive] = useState(0);
  const box = useRef(null);
  // keep the highlighted card in view while the arrow keys move it
  useEffect(() => { box.current?.querySelector('.op-item.active')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const [, bump] = useState(0); // re-render after ☆
  const seq = useRef(0);
  const filtering = q.trim() || kind || shape;

  useEffect(() => {
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      api('/operators/search', { query: { q, kind, shape, limit } }).then((r) => {
        if (mine !== seq.current) return; // a newer search is on its way
        setRes(r);
        setActive(0);
        onResults?.(r.rows);
      }).catch(() => {});
    }, q ? 250 : 0);
    return () => clearTimeout(timer);
  }, [q, kind, shape, limit]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (o) => { if (!readOnly && o) { markUsed(o.name); onPick?.(o); } };
  const keys = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, res.rows.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    if (e.key === 'Enter') { e.preventDefault(); pick(res.rows[active]); }
  };
  const drag = (e, o) => {
    markUsed(o.name);
    e.dataTransfer.setData('application/idfp', JSON.stringify({ type: 'operator', name: o.name }));
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div className="opsearch" ref={box}>
      <input type="search" value={q} autoFocus={autoFocus} placeholder={t('search.placeholder')}
        onChange={(e) => { setQ(e.target.value); setLimit(30); }} onKeyDown={keys} />
      <div className="opsearch-filters">
        <select value={kind} onChange={(e) => setKind(e.target.value)} title={t('search.kind')}>
          <option value="">{t('search.kindAll')}</option><option value="official">{t('kind.official')}</option><option value="custom">{t('kind.custom')}</option><option value="mine">{t('kind.mine')}</option>
        </select>
        <select value={shape} onChange={(e) => setShape(e.target.value)} title={t('search.shape')}>
          <option value="">{t('search.shapeAll')}</option>{SHAPES.map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>
      {!filtering && empty}
      {(filtering || !empty) && (
        <>
          <div className="muted small">{res.total > res.rows.length ? t('search.countShowing', { count: res.total, shown: res.rows.length }) : t('search.count', { count: res.total })}</div>
          {res.rows.map((o, i) => (
            <OpItem key={o.name} o={o} active={i === active} draggable={draggable && !readOnly} onDragStart={(e) => drag(e, o)}
              onClick={() => setActive(i)} onDoubleClick={() => pick(o)} onStar={() => bump((n) => n + 1)} />
          ))}
          {res.total > res.rows.length && <button className="small" onClick={() => setLimit((n) => n + 30)}>{t('search.showMore')}</button>}
        </>
      )}
    </div>
  );
}

export function OpItem({ o, active, draggable, onDragStart, onClick, onDoubleClick, onStar }) {
  const { t } = useTranslation('editor');
  const fav = favorites().includes(o.name);
  return (
    <div className={`pitem op-item${active ? ' active' : ''}`} draggable={draggable} onDragStart={onDragStart} onClick={onClick} onDoubleClick={onDoubleClick} title={o.description}>
      <div className="op-head">
        <span className="mono op-name">{o.name}</span>
        <button type="button" className={`icon-btn star${fav ? ' on' : ''}`} data-tip={fav ? t('search.favRemove') : t('search.favAdd')} data-side="left"
          aria-label={t('search.favorite')} onClick={(e) => { e.stopPropagation(); toggleFavorite(o.name); onStar?.(); }}>{fav ? '★' : '☆'}</button>
      </div>
      <div className="op-tags">
        <span className={`badge ${o.official ? 'official' : 'custom'}`}>{o.official ? t('kind.official') : t('kind.custom')}</span>
        <span className={`shape shape-${o.shape}`}>{o.shape}</span>
      </div>
      <span className="muted op-desc">{summaryOf(o.description)}</span>
    </div>
  );
}

/**
 * A data table for long lists: search, filters, sortable columns, paging and row selection with bulk actions.
 * Filtering, sorting and paging run in the browser (fine for a few thousand rows); the page size is remembered.
 * Server mode (unbounded lists such as runs): pass `total` and `onQuery`. `rows` is then the current page, and
 * onQuery({q, filters, sort: {key, dir}, page, size}) is called whenever the user changes any of them.
 * Filters can be controlled from outside (e.g. clicking a step on a graph): pass filterValues and onFiltersChange.
 *
 * columns: [{key, label, render?(row), sort?(row) -> value, search?(row) -> text, className?, sortable? (default true)}]
 * filters: [{key, label, options: [{value, label, count?}], test(row, value) -> bool}]
 * bulk:    [{label, run(rows) -> promise, danger?, show?}]   (shown when rows are selected)
 * selectable + selection + onSelectionChange: a checkbox column whose picks the page keeps (row keys), e.g. to
 *          export the chosen rows; with a search or filter on, "Select all N matching" picks every matching row.
 * compact: for tables inside panels: a narrower search box (search, sorting and paging as usual).
 * initialQuery: start with this search (e.g. a link to one row), instead of the remembered one.
 * remember: keep the search, filters and page for a while (Account → table searches): for the main lists people come
 *          back to (flows, runs, datasets …). Other tables (a folder's files, one run's items, a dataset's columns)
 *          start empty each time; their sort and page size are remembered either way.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchSelect } from './components.jsx';

const SIZES = [10, 25, 50, 100, 250];

/** How long a table keeps its search, filters and page (minutes; the Account page sets it; 0 = not at all). */
export const SEARCH_MEMORY_KEY = 'idfp.table.searchMinutes';
export const searchMemoryMinutes = () => {
  const own = localStorage.getItem(SEARCH_MEMORY_KEY);
  const fallback = Number(localStorage.getItem(`${SEARCH_MEMORY_KEY}.default`) ?? 60);
  const v = Number(own);
  return own !== null && Number.isFinite(v) ? v : Number.isFinite(fallback) ? fallback : 60;
};

export function DataTable({ id, rows, rowKey, columns, filters = [], bulk = [], searchPlaceholder, empty, toolbar,
  onRowClick, rowClass, total, onQuery, defaultSort, filterValues, onFiltersChange, compact = false,
  selectable = false, selection, onSelectionChange, initialQuery, remember = false }) {
  const { t } = useTranslation('common');
  const remote = typeof onQuery === 'function';
  const store = `idfp.table.${id}`;
  const saved = useMemo(() => {
    try {
      const s = JSON.parse(localStorage.getItem(store) || '{}');
      // the search, filters and page expire (sort and page size stay)
      if (!remember || !s.at || Date.now() - s.at > searchMemoryMinutes() * 60_000) { delete s.q; delete s.filters; delete s.page; }
      return s;
    } catch {
      return {};
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  // the search, filters and page are remembered with the sort and size: a reload shows the same rows
  const [q, setQ] = useState(initialQuery ?? saved.q ?? '');
  const [ownActive, setOwnActive] = useState(saved.filters || {}); // filter key -> value
  const active = filterValues || ownActive;
  const setActive = onFiltersChange || setOwnActive;
  const [sort, setSort] = useState(saved.sort || defaultSort || { key: columns[0]?.key, dir: 1 });
  const [dq, setDq] = useState(initialQuery ?? saved.q ?? ''); // search text, debounced for server mode
  // 10 rows a page unless the person picked another size for this table (remembered)
  const [size, setSize] = useState(saved.sizeSet && saved.size ? saved.size : 10);
  const [sizeSet, setSizeSet] = useState(Boolean(saved.sizeSet));
  const [page, setPage] = useState(initialQuery !== undefined ? 0 : saved.page || 0);
  const [ownSelected, setOwnSelected] = useState(new Set());
  // controlled selection (the page keeps it) or the table's own
  const selected = selection ? new Set(selection) : ownSelected;
  const setSelected = (next) => {
    const value = typeof next === 'function' ? next(selected) : next;
    if (selection) onSelectionChange?.([...value]);
    else setOwnSelected(value);
  };
  const [busy, setBusy] = useState('');

  useEffect(() => localStorage.setItem(store, JSON.stringify({ sort, size, sizeSet, q, page, at: Date.now(), ...(filterValues ? {} : { filters: ownActive }) })),
    [store, sort, size, sizeSet, q, page, ownActive, filterValues]);
  // a new search, filter or page size starts at page 1 (not the restore when the table opens)
  const lastQuery = useRef(JSON.stringify([q, active, size]));
  useEffect(() => {
    const now = JSON.stringify([q, active, size]);
    if (now !== lastQuery.current) setPage(0);
    lastQuery.current = now;
  }, [q, active, size]);
  useEffect(() => {
    const t = setTimeout(() => setDq(q), remote ? 300 : 0);
    return () => clearTimeout(t);
  }, [q, remote]);
  useEffect(() => {
    if (remote) onQuery({ q: dq, filters: active, sort, page, size });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, dq, active, sort, page, size]);

  /** A column right after a right-aligned (num) column is right-aligned too, so the two don't touch. */
  const isNum = (c) => /\bnum\b/.test(c?.className || '');
  const cls = (i) => `${columns[i].className || ''}${i > 0 && isNum(columns[i - 1]) && !isNum(columns[i]) ? ' after-num' : ''}`;
  const textOf = (row) => columns.map((c) => (c.search ? c.search(row) : typeof row[c.key] === 'string' ? row[c.key] : '')).join(' ').toLowerCase();
  const filtered = useMemo(() => {
    if (remote) return rows || [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (rows || []).filter((r) => {
      if (words.length) {
        const t = textOf(r);
        if (!words.every((w) => t.includes(w))) return false;
      }
      return filters.every((f) => active[f.key] === undefined || active[f.key] === '' || f.test(r, active[f.key]));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, active, filters, columns, remote]);

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    if (!col || remote) return filtered;
    const val = col.sort || ((r) => r[col.key]);
    return [...filtered].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' })) * sort.dir;
    });
  }, [filtered, sort, columns, remote]);

  const count = remote ? (total || 0) : sorted.length;
  const pages = Math.max(1, Math.ceil(count / size));
  const cur = Math.min(page, pages - 1);
  const shown = remote ? sorted : sorted.slice(cur * size, cur * size + size);
  const keys = new Set((rows || []).map(rowKey));
  const sel = [...selected].filter((k) => keys.has(k));
  const selRows = (rows || []).filter((r) => selected.has(rowKey(r)));
  const allShown = shown.length > 0 && shown.every((r) => selected.has(rowKey(r)));
  const visibleBulk = bulk.filter((b) => b.show !== false);
  const checkboxes = visibleBulk.length > 0 || selectable;
  const allMatching = !remote && sorted.length > 0 && sorted.every((r) => selected.has(rowKey(r)));

  const toggle = (k) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });
  const toggleShown = () => setSelected((s) => {
    const n = new Set(s);
    shown.forEach((r) => (allShown ? n.delete(rowKey(r)) : n.add(rowKey(r))));
    return n;
  });
  const runBulk = async (b) => {
    setBusy(b.label);
    try {
      await b.run(selRows);
    } finally {
      setBusy('');
    }
  };
  const anyFilter = q || Object.values(active).some((v) => v !== undefined && v !== '');

  return (
    <div className={`datatable${compact ? " compact" : ""}`}>
      <div className="dt-toolbar">
        <input className="dt-search" placeholder={searchPlaceholder ?? t('table.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        {filters.map((f) => (f.options.length > 12 || f.searchable
          ? <SearchSelect key={f.key} value={active[f.key] ?? ''} title={f.label} style={{ width: 220 }}
            options={f.options.map((o) => ({ value: o.value, label: o.label, count: o.count }))} emptyLabel={t('table.filterAll', { label: f.label })}
            display={(o) => (o ? t('table.filterOption', { label: f.label, value: o.label }) : t('table.filterAll', { label: f.label }))}
            onChange={(v) => setActive({ ...active, [f.key]: v })} />
          : <select key={f.key} value={active[f.key] ?? ''} onChange={(e) => setActive({ ...active, [f.key]: e.target.value })} title={f.label}>
            <option value="">{t('table.filterAll', { label: f.label })}</option>
            {f.options.map((o) => <option key={o.value} value={o.value}>{t('table.filterOption', { label: f.label, value: o.label })}{o.count != null ? ` (${o.count})` : ''}</option>)}
          </select>
        ))}
        {anyFilter && <button className="small" onClick={() => { setQ(''); setActive({}); }}>{t('table.clear')}</button>}
        <span className="spacer" />
        {toolbar}
      </div>
      {checkboxes && sel.length > 0 && (
        <div className="dt-bulk">
          <strong>{t('table.selected', { count: sel.length })}</strong>
          {selectable && !remote && !allMatching && sorted.length > shown.length && (
            <button className="small link" onClick={() => setSelected((s) => new Set([...s, ...sorted.map(rowKey)]))}>{anyFilter ? t('table.selectAllMatching', { count: sorted.length }) : t('table.selectAll', { count: sorted.length })}</button>
          )}
          {visibleBulk.map((b) => (
            <button key={b.label} className={`small ${b.danger ? 'danger-text' : ''}`} disabled={Boolean(busy)} onClick={() => runBulk(b)}>
              {busy === b.label ? `${b.label}…` : b.label}
            </button>
          ))}
          <button className="small link" onClick={() => setSelected(new Set())}>{t('table.clearSelection')}</button>
        </div>
      )}
      <div className="dt-scroll">
      <table className="dt-table">
        <thead>
          <tr>
            {checkboxes && <th className="dt-check"><input type="checkbox" checked={allShown} onChange={toggleShown} title={t('table.selectPage')} /></th>}
            {columns.map((c, i) => {
              const can = c.sortable !== false && c.label;
              const on = sort.key === c.key;
              return (
                <th key={c.key} className={`${cls(i)} ${can ? 'sortable' : ''}`}
                  onClick={can ? () => setSort({ key: c.key, dir: on ? -sort.dir : 1 }) : undefined}
                  aria-sort={on ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                  {c.label}{can && <span className={`dt-arrow ${on ? 'on' : ''}`}>{on ? (sort.dir > 0 ? '▲' : '▼') : '↕'}</span>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={rowKey(r)} className={`${selected.has(rowKey(r)) ? 'selected' : ''} ${onRowClick ? 'clickable' : ''} ${rowClass ? rowClass(r) : ''}`}
              onClick={onRowClick ? (e) => { if (!e.target.closest('a, button, input, select, label')) onRowClick(r); } : undefined}>
              {checkboxes && <td className="dt-check"><input type="checkbox" checked={selected.has(rowKey(r))} onChange={() => toggle(rowKey(r))} /></td>}
              {columns.map((c, i) => <td key={c.key} className={cls(i)}>{c.render ? c.render(r) : r[c.key]}</td>)}
            </tr>
          ))}
          {!shown.length && (
            <tr><td colSpan={columns.length + (checkboxes ? 1 : 0)} className="muted">{rows?.length || anyFilter ? t('table.noMatch') : (empty ?? t('table.empty'))}</td></tr>
          )}
        </tbody>
      </table>
      </div>
      <div className="dt-footer small muted">
        <span>
          {remote || sorted.length === (rows || []).length
            ? (remote && anyFilter ? t('table.countMatching', { n: count }) : t('table.countTotal', { n: count }))
            : t('table.countOf', { shown: sorted.length, total: (rows || []).length })}
          {count > 0 && ` · ${t('table.showing', { from: cur * size + 1, to: cur * size + shown.length })}`}
        </span>
        <span className="spacer" />
        <label className="dt-size">{t('table.rowsPerPage')}
          <select value={size} onChange={(e) => { setSize(Number(e.target.value)); setSizeSet(true); }}>{SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select>
        </label>
        <button className="small" disabled={cur === 0} onClick={() => setPage(0)} title={t('table.firstPage')}>«</button>
        <button className="small" disabled={cur === 0} onClick={() => setPage(cur - 1)}>{t('table.prev')}</button>
        <span>{t('table.page', { page: cur + 1, pages })}</span>
        <button className="small" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>{t('table.next')}</button>
        <button className="small" disabled={cur >= pages - 1} onClick={() => setPage(pages - 1)} title={t('table.lastPage')}>»</button>
      </div>
    </div>
  );
}

/** Options for a filter select from row values, with counts, sorted by label. */
export function optionsOf(rows, valueOf, labelOf = (v) => v) {
  const counts = new Map();
  for (const r of rows || []) {
    const v = valueOf(r);
    if (v === undefined || v === null || v === '') continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, label: labelOf(value), count })).sort((a, b) => String(a.label).localeCompare(String(b.label)));
}

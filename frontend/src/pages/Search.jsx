// Data catalog → Search (plans/metadata-and-search.md, section 6): one search over everything IDCP knows.
//   Datasets: the datasets (name, kind, data source, description, owners, tags, health, matched columns), with filters
//             (kind, data source, tag, owner, quality) and their counts; then a second group, "In data sources, not
//             registered yet": the tables a scan found that are not datasets (FoundTables.jsx), filtered by kind and
//             data source too, each with Add as dataset and its details.
//   Contents: search inside the searchable datasets this person may search (ContentSearch.jsx).
//   Other:    flows, operators, check rules and docs pages, grouped.
// The query, the tab and the filters live in the address (?q=…&tab=…&kind=…), so a search can be shared or reopened.
// The top bar's box (GlobalSearch.jsx) links here with its query.
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Badge, Icon } from '../components.jsx';
import { fmtBytes } from '../api.js';
import { addFound, FoundTableModal } from '../FoundTables.jsx';
import { KIND_BADGE } from './Datasets.jsx';
import { ContentsTab } from '../ContentSearch.jsx';

const TABS = ['datasets', 'contents', 'other'];
const OTHER = ['flow', 'operator', 'check_rule', 'doc'];
// the filters of the Datasets tab, in this order (labels: data:searchPage.facets.*)
const FACETS = ['kind', 'source', 'tag', 'owner', 'quality'];
const PAGE = 20;
const PER_TYPE = 5; // the Other tab's "All" view: the best few of each type, then "Show all N"
// a dataset's health (data:quality.state.*): its checks' latest results; late: no new data in time
const HEALTH_BADGE = { pass: 'up', warn: 'warn', fail: 'failed', late: 'warn' };
const OTHER_LINK = { flow: '/flows', operator: '/operators', check_rule: '/check-rules', doc: '/docs' };

/** Text with the matched words marked (the server marks them with \u0002 … \u0003; never HTML). */
export function Marked({ text }) {
  if (!text) return null;
  return String(text).split('\u0002').map((part, i) => {
    if (!i) return <Fragment key={i}>{part}</Fragment>;
    const [hit, rest = ''] = part.split('\u0003');
    return <Fragment key={i}><mark>{hit}</mark>{rest}</Fragment>;
  });
}

const firstLine = (s) => String(s || '').split('\n').find((l) => l.trim()) || '';

export default function Search() {
  const { t } = useTranslation('data');
  const [params, setParams] = useSearchParams();
  const q = params.get('q') || '';
  const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'datasets';
  const show = OTHER.includes(params.get('show')) ? params.get('show') : ''; // the Other tab: one type, or all ('')
  const filters = Object.fromEntries(FACETS.map((k) => [k, params.get(k) || '']).filter(([, v]) => v));
  const filterKey = FACETS.map((k) => filters[k] || '').join('|');
  const [text, setText] = useState(q);
  const [res, setRes] = useState(null);
  const [more, setMore] = useState([]); // the next pages ("Show more")
  const [found, setFound] = useState(null); // found tables: {total, hits, more}
  const [openTable, setOpenTable] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);

  // the address changed elsewhere (the top-bar box, Back): the box follows
  useEffect(() => { setText(q); }, [q]);

  const change = (next) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) { if (v) p.set(k, v); else p.delete(k); }
    setParams(p, { replace: true });
  };
  // typing: the address (and the search) follows after a short pause
  useEffect(() => {
    if (text.trim() === q) return undefined;
    const timer = setTimeout(() => change({ q: text.trim() }), 300);
    return () => clearTimeout(timer);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = (from) => ({ q, from, ...(tab === 'datasets' ? { type: 'dataset', size: PAGE, ...filters } : { type: show, size: PAGE }) });
  // the Other tab's "All" view: the best few of each type (one request each), with the counts of every type
  const everyType = async () => {
    const parts = await Promise.all(OTHER.map((type) => api('/search/meta', { query: { q, from: 0, type, size: PER_TYPE } })));
    return { ...parts[0], hits: parts.flatMap((r) => r.hits), total: OTHER.reduce((a, k) => a + (parts[0].types?.[k] || 0), 0) };
  };
  useEffect(() => {
    if (tab === 'contents') {
      // the Contents tab searches by itself; only the numbers on the other two tabs follow the words
      const mine = ++seq.current;
      api('/search/meta', { query: { q, from: 0, type: 'dataset', size: 1 } })
        .then((r) => { if (mine === seq.current) setRes((p) => ({ ...p, types: r.types, engine: r.engine, note: r.note })); })
        .catch(() => {});
      return;
    }
    const mine = ++seq.current;
    setLoading(true);
    setError('');
    (tab === 'other' && !show ? everyType() : api('/search/meta', { query: query(0) }))
      .then((r) => { if (mine === seq.current) { setRes({ ...r, tab, show }); setMore([]); } })
      .catch((e) => { if (mine === seq.current) setError(e.message); })
      .finally(() => { if (mine === seq.current) setLoading(false); });
    // the second group: found tables (the filters that apply to them: kind, data source)
    setFound(null);
    if (tab === 'datasets') {
      api('/search/meta', { query: tableQuery(0) })
        .then((r) => { if (mine === seq.current) setFound({ total: r.total, hits: r.hits }); })
        .catch(() => { if (mine === seq.current) setFound({ total: 0, hits: [] }); });
    }
  }, [q, tab, show, filterKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const tableQuery = (from) => ({ q, from, type: 'table', size: PAGE, ...filters });

  const showMore = async () => {
    const r = await api('/search/meta', { query: query(PAGE * (more.length + 1)) }).catch((e) => { setError(e.message); return null; });
    if (r) setMore((m) => [...m, r.hits]);
  };
  const showMoreTables = async () => {
    const r = await api('/search/meta', { query: tableQuery(found.hits.length) }).catch((e) => { setError(e.message); return null; });
    if (r) setFound((f) => ({ ...f, hits: [...f.hits, ...r.hits] }));
  };

  const counts = res?.types || {}; // per type: the same on every tab (the tab's type and the filters are left out)
  const cur = res?.tab === tab && (tab !== 'other' || res.show === show) ? res : null; // the results of this tab (not those of the tab just left)
  const otherCount = OTHER.reduce((a, k) => a + (counts[k] || 0), 0);
  const tabCount = { datasets: (counts.dataset || 0) + (counts.table || 0), other: otherCount };
  const hits = [...(cur?.hits || []), ...more.flat()];

  return (
    <div>
      <h1>{t('searchPage.title')}</h1>
      <p className="muted">{t('searchPage.intro')}</p>
      <div className="search-box">
        <span className="gsearch-icon"><Icon name="search" size={16} /></span>
        <input type="search" autoFocus value={text} placeholder={t('searchPage.placeholder')} aria-label={t('searchPage.title')}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && change({ q: text.trim() })} />
      </div>
      <div className="tabs">
        {TABS.map((k) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => change({ tab: k === 'datasets' ? '' : k, show: '' })}>
            {t(`searchPage.tabs.${k}`)}{res && k !== 'contents' && <span className="tab-count">{tabCount[k]}</span>}
          </button>
        ))}
      </div>
      {res?.engine === 'mongo' && tab !== 'contents' && <p className="small muted">{t(`searchPage.engine.${res.note || 'unavailable'}`, { defaultValue: t('searchPage.engine.unavailable') })}</p>}
      {error && <p className="error">{error}</p>}

      {tab === 'contents' && <ContentsTab q={q} />}

      {tab === 'datasets' && (
        <div className="search-layout">
          <Facets facets={cur?.facets} filters={filters} onChange={(k, v) => change({ [k]: v })} onClear={() => change(Object.fromEntries(FACETS.map((k) => [k, ''])))} />
          <div className="search-results">
            {cur && <p className="small muted" style={{ marginTop: 0 }}>{loading ? t('common:loading') : q ? t('searchPage.found', { count: cur.total, q }) : t('searchPage.all', { count: cur.total })}</p>}
            {cur && !cur.total && !found?.total && <Empty q={q} filtered={Object.keys(filters).length > 0} onClear={() => change(Object.fromEntries(FACETS.map((k) => [k, ''])))} />}
            {hits.map((h) => <DatasetHit key={h.id} h={h} />)}
            {cur && hits.length < cur.total && <button onClick={showMore}>{t('searchPage.showMore', { count: cur.total - hits.length })}</button>}
            {cur && found?.total > 0 && (
              <section className="search-group">
                <h3>{t('searchPage.notRegistered.title')} <span className="small muted">{found.total}</span></h3>
                <p className="small muted" style={{ marginTop: 0 }}>{t('searchPage.notRegistered.help')}</p>
                {found.hits.map((h) => <TableHit key={h.id} h={h} onOpen={() => setOpenTable(h.id)} />)}
                {found.hits.length < found.total && <button onClick={showMoreTables}>{t('searchPage.showMore', { count: found.total - found.hits.length })}</button>}
              </section>
            )}
          </div>
        </div>
      )}

      {openTable && <FoundTableModal id={openTable} onClose={() => setOpenTable(null)} />}

      {tab === 'other' && res && (
        <div className="search-results">
          <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
            <button className={`small ${show ? '' : 'primary'}`} onClick={() => change({ show: '' })}>{t('searchPage.allTypes')}<span className="tab-count">{otherCount}</span></button>
            {OTHER.map((type) => (
              <button key={type} className={`small ${show === type ? 'primary' : ''}`} disabled={!counts[type] && show !== type} onClick={() => change({ show: type })}>
                {t(`searchPage.types.${type}`)}<span className="tab-count">{counts[type] || 0}</span>
              </button>
            ))}
          </div>
          {!cur && <p className="small muted">{t('common:loading')}</p>}
          {cur && !cur.total && <Empty q={q} />}
          {cur && !show && OTHER.map((type) => {
            const list = hits.filter((h) => h.type === type);
            if (!list.length) return null;
            return (
              <section key={type} className="search-group">
                <h3>{t(`searchPage.types.${type}`)} <span className="small muted">{counts[type] || 0}</span></h3>
                {list.map((h) => <OtherHit key={`${h.type}:${h.id}`} h={h} />)}
                {(counts[type] || 0) > list.length && <button className="small" style={{ alignSelf: 'flex-start' }} onClick={() => change({ show: type })}>{t('searchPage.showAllType', { count: counts[type] })}</button>}
              </section>
            );
          })}
          {cur && show && (
            <section className="search-group">
              {hits.map((h) => <OtherHit key={`${h.type}:${h.id}`} h={h} />)}
              {hits.length < cur.total && <button onClick={showMore}>{t('searchPage.showMore', { count: cur.total - hits.length })}</button>}
              <p className="small muted"><Link to={OTHER_LINK[show]}>{t('searchPage.openList')}</Link></p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function Empty({ q, filtered, onClear }) {
  const { t } = useTranslation('data');
  return (
    <div className="card search-empty">
      <p style={{ marginTop: 0 }}>{q ? t('searchPage.nothing', { q }) : t('searchPage.nothingAtAll')}</p>
      {filtered && <p><button className="small" onClick={onClear}>{t('searchPage.clearFilters')}</button></p>}
      <p className="small muted" style={{ marginBottom: 0 }}>{t('searchPage.tips')}</p>
    </div>
  );
}

/** The filters beside the datasets: each value with how many datasets it has; a click picks it, another click drops it. */
function Facets({ facets, filters, onChange, onClear }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const [open, setOpen] = useState({});
  const label = (k, v) => {
    if (k === 'kind') return t(`datasets.kinds.${v}`, { defaultValue: v });
    if (k === 'tag') return `#${v}`;
    if (k === 'owner') return nameOf(v);
    if (k === 'quality') return v === 'none' ? t('searchPage.noChecks') : v === 'gone' ? t('datasets.gone.label') : t(`quality.state.${v}`, { defaultValue: v });
    return v;
  };
  return (
    <aside className="search-facets">
      {Object.keys(filters).length > 0 && <button className="small link" onClick={onClear}>{t('searchPage.clearFilters')}</button>}
      {FACETS.map((k) => {
        const list = facets?.[k] || [];
        const chosen = filters[k];
        // a chosen value the counts no longer list (nothing left with it) still shows, to take it away
        const shown = chosen && !list.some((x) => x.value === chosen) ? [{ value: chosen, count: 0 }, ...list] : list;
        if (!shown.length) return null;
        const all = open[k] ? shown : shown.slice(0, 6);
        return (
          <div key={k} className="facet">
            <div className="facet-title">{t(`searchPage.facets.${k}`)}</div>
            {all.map((x) => (
              <button key={x.value} className={`facet-value${chosen === x.value ? ' on' : ''}`} aria-pressed={chosen === x.value}
                onClick={() => onChange(k, chosen === x.value ? '' : x.value)}>
                <span className="facet-label">{label(k, x.value)}</span><span className="small muted">{x.count}</span>
              </button>
            ))}
            {shown.length > 6 && <button className="small link" onClick={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}>{open[k] ? t('searchPage.fewer') : t('searchPage.more', { count: shown.length - 6 })}</button>}
          </div>
        );
      })}
    </aside>
  );
}

/** One dataset: name, kind, data source, health, description, owners, tags, matched columns, the flows writing and reading it. */
function DatasetHit({ h }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const desc = h.highlight?.description || firstLine(h.description);
  const flows = (list) => list.map((f, i) => <Fragment key={f.id}>{i > 0 && ', '}<Link to={`/flows/${encodeURIComponent(f.id)}`}>{f.name}</Link></Fragment>);
  return (
    <div className="hit">
      <div className="hit-head">
        <Link to={h.to} className="hit-title"><Marked text={h.highlight?.name || h.name} /></Link>
        <Badge s={KIND_BADGE[h.kind]}>{t(`datasets.kinds.${h.kind}`, { defaultValue: h.kind })}</Badge>
        {h.source && <span className="small muted">{t('searchPage.in', { source: h.source })}</span>}
        {HEALTH_BADGE[h.quality] && <Badge s={HEALTH_BADGE[h.quality]}>{t(`quality.state.${h.quality}`)}</Badge>}
        {h.late && <Badge s="warn">{t('datasets.freshness.late')}</Badge>}
        {h.gone && <span title={t('datasets.gone.help')}><Badge s="gone">{t('datasets.gone.label')}</Badge></span>}
      </div>
      {desc ? <div className="hit-text"><Marked text={desc} /></div> : <div className="hit-text muted small">{t('datasets.page.noDescription')}</div>}
      <MatchedColumns list={h.columns} />
      <div className="small muted hit-meta">
        {(h.owners || []).length > 0 && <span>{t('searchPage.owners', { names: h.owners.map(nameOf).join(', ') })}</span>}
        {(h.tags || []).length > 0 && <span>{h.tags.map((x) => <span key={x} className="tag">#{x}</span>)}</span>}
        {(h.writers || []).length > 0 && <span>{t('searchPage.writtenBy')} {flows(h.writers)}</span>}
        {(h.readers || []).length > 0 && <span>{t('searchPage.readBy')} {flows(h.readers)}</span>}
      </div>
    </div>
  );
}

/** "matched column x": the columns whose name, description or tags have the words. */
function MatchedColumns({ list }) {
  const { t } = useTranslation('data');
  return (list || []).map((c) => (
    <div key={c.name} className="small hit-col">{t('searchPage.matchedColumn')} <code><Marked text={c.highlight || c.name} /></code>{c.type && <span className="muted"> {c.type}</span>}
      {c.description && <span className="muted"> · <Marked text={c.description} /></span>}</div>
  ));
}

/** A table, collection or folder a scan found that is not a dataset yet: Add as dataset, or open its details. */
function TableHit({ h, onOpen }) {
  const { t } = useTranslation('data');
  const { can } = useAuth();
  const navigate = useNavigate();
  const desc = h.highlight?.description || firstLine(h.description);
  const size = [
    h.column_count ? t('searchPage.notRegistered.columns', { count: h.column_count }) : null,
    h.rows != null ? t('searchPage.notRegistered.rows', { count: h.rows, n: Number(h.rows).toLocaleString() }) : null,
    h.files != null ? t('searchPage.notRegistered.files', { count: h.files, n: Number(h.files).toLocaleString() }) : null,
    h.bytes != null ? fmtBytes(h.bytes) : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="hit">
      <div className="hit-head">
        <button className="link hit-title" onClick={onOpen}><Marked text={h.highlight?.name || h.name} /></button>
        <Badge s="">{t(`scan.objects.${h.object}`, { defaultValue: h.object })}</Badge>
        <span className="small muted">{t('searchPage.in', { source: h.source })}{h.schema && ` · ${h.schema}`}</span>
        <span className="spacer" />
        {can('engineer') && <button className="small" onClick={() => addFound(h.id, {}, { t, navigate })}>{t('scan.add.button')}</button>}
        <Link className="small" to={h.to}>{t('searchPage.notRegistered.open')}</Link>
      </div>
      {desc && <div className="hit-text"><Marked text={desc} /></div>}
      <MatchedColumns list={h.columns} />
      {size && <div className="small muted hit-meta"><span>{size}</span></div>}
    </div>
  );
}

/** A flow, operator, check rule or docs page. */
function OtherHit({ h }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const text = h.type === 'doc' ? h.highlight?.body || h.summary : h.highlight?.description || firstLine(h.description);
  return (
    <div className="hit">
      <div className="hit-head">
        <Link to={h.to} className="hit-title"><Marked text={h.highlight?.name || h.name} /></Link>
        {(h.type === 'operator' || h.type === 'check_rule') && <Badge s={h.official ? 'official' : 'custom'}>{t(`common:badge.${h.official ? 'official' : 'custom'}`)}</Badge>}
        {h.type === 'flow' && h.kind === 'draft' && <Badge s="">{t('searchPage.notPublished')}</Badge>}
        {h.type === 'doc' && h.draft && <Badge s="warn">{t('searchPage.draft')}</Badge>}
        {h.type === 'operator' && h.category && <span className="small muted">{h.category}</span>}
      </div>
      {text && <div className="hit-text"><Marked text={text} /></div>}
      {h.type !== 'doc' && (h.owners || []).length > 0 && <div className="small muted hit-meta"><span>{t('searchPage.owners', { names: h.owners.map(nameOf).join(', ') })}</span></div>}
    </div>
  );
}

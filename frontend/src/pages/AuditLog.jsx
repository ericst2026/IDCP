import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, enc, fmtTime } from '../api.js';
import { DataTable } from '../DataTable.jsx';
import { useAuth } from '../auth.jsx';

/** The page of an audit entry's item (not for deletions: it is gone). */
const linkOf = ({ action = '', target }) => {
  const [kind, what] = action.split('.');
  if (!target || what === 'delete') return null;
  if (kind === 'run') return `/runs/${enc(target)}`;
  if (kind === 'flow') return `/flows/${enc(target)}`;
  if (kind === 'operator' || kind === 'package') return `/operators/${enc(target.split('@')[0])}`;
  if (kind === 'dataset') return `/datasets/${target}`;
  if (kind === 'doc') return `/docs/${enc(target)}`;
  return null;
};

// [value, label key (admin:audit.periods.*)]
const PERIODS = [['', 'any'], ['1', 'day'], ['7', 'week'], ['30', 'month'], ['90', 'quarter']];

/** Admin → Audit log: who did what, when (server-side search, filters and paging: the log can be long). */
export default function AuditLog() {
  const { t } = useTranslation('admin');
  const { nameOf } = useAuth();
  const [query, setQuery] = useState(null);
  const [data, setData] = useState({ rows: [], total: 0, facets: { user: [], action: [] } });
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!query) return;
    const { q, filters, sort, page, size } = query;
    const mine = ++seq.current;
    try {
      const got = await api('/admin/audit', { query: { page, size, q: q || undefined, sort: sort.key, dir: sort.dir, ...filters } });
      if (mine === seq.current) setData(got);
    } catch (e) {
      setError(e.message);
    }
  }, [query]);
  useEffect(() => { load(); }, [load]);
  const opts = (list) => list.map((v) => ({ value: v, label: v }));

  return (
    <div>
      <h1>{t('audit.title')}</h1>
      <p className="muted">{t('audit.intro')}</p>
      {error && <p className="error">{error}</p>}
      <DataTable id="audit" remember rows={data.rows} total={data.total} onQuery={setQuery} rowKey={(x) => x.id} defaultSort={{ key: 'ts', dir: -1 }}
        searchPlaceholder={t('audit.search')}
        filters={[
          { key: 'user', label: t('audit.fields.person'), searchable: true, options: data.facets.user.map((v) => ({ value: v, label: nameOf(v) || v })) },
          { key: 'action', label: t('audit.fields.action'), searchable: true, options: opts(data.facets.action) },
          { key: 'since', label: t('audit.fields.when'), options: PERIODS.filter(([v]) => v).map(([value, key]) => ({ value, label: t(`audit.periods.${key}`) })) },
        ]}
        columns={[
          { key: 'ts', label: t('audit.fields.when'), className: 'small', render: (x) => fmtTime(x.ts) },
          { key: 'user', label: t('audit.fields.person'), className: 'small', render: (x) => nameOf(x.user) },
          { key: 'action', label: t('audit.fields.action'), className: 'mono small' },
          { key: 'target', label: t('audit.fields.item'), className: 'mono small', render: (x) => (x.action?.startsWith('user.') ? nameOf(x.target) : linkOf(x) ? <Link to={linkOf(x)}>{x.target}</Link> : x.target) },
          { key: 'detail', label: t('audit.fields.details'), sortable: false, className: 'small muted',
            render: (x) => { // people (owners, co-editors) by User ID
              const d = x.detail && JSON.stringify(x.detail, (k, v) => (typeof v === 'string' ? nameOf(v) : v));
              return d ? <span title={JSON.stringify(JSON.parse(d), null, 2)} className="clamp2">{d}</span> : '';
            } },
        ]} />
    </div>
  );
}

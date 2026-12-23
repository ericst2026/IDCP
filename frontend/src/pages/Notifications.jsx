import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, fmtTime } from '../api.js';
import { DataTable } from '../DataTable.jsx';

// [value, label key (admin:audit.periods.*)]
const PERIODS = [['1', 'day'], ['7', 'week'], ['30', 'month'], ['90', 'quarter']];

// how each event looks: the badge colour (the same classes as run states) — red: a problem, amber: needs attention,
// green: went well, blue: information
const TONE = {
  'run.failed': 'failed', 'storage.down': 'failed', 'backup.failed': 'failed', 'check.failed': 'failed',
  'run.stuck': 'warn', 'user.registered': 'warn', 'dataset.late': 'warn', 'schema.changed': 'warn', 'impact.notice': 'warn',
  'run.succeeded': 'succeeded', 'storage.up': 'succeeded', 'backup.done': 'succeeded', 'cleanup.done': 'succeeded',
};

/** All your notifications (the bell shows only the latest 30): search, filters and paging, like the audit log. */
export default function Notifications() {
  const { t } = useTranslation('admin');
  const [query, setQuery] = useState(null);
  const [data, setData] = useState({ rows: [], total: 0, facets: { event: [] } });
  const [error, setError] = useState('');
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!query) return;
    const { q, filters, sort, page, size } = query;
    const mine = ++seq.current;
    try {
      const got = await api('/notifications/history', { query: { page, size, q: q || undefined, sort: sort.key, dir: sort.dir, ...filters } });
      if (mine === seq.current) setData(got);
    } catch (e) {
      setError(e.message);
    }
  }, [query]);
  useEffect(() => { load(); }, [load]);
  const label = (e) => t(`notifications.events.${e}`, { defaultValue: e });

  return (
    <div>
      <h1>{t('notifications.title')}</h1>
      <p className="muted">{t('notifications.intro', { days: data.keep_days || 90 })}</p>
      {error && <p className="error">{error}</p>}
      <DataTable id="notifications" remember rows={data.rows} total={data.total} onQuery={setQuery} rowKey={(x) => x.id} defaultSort={{ key: 'at', dir: -1 }}
        searchPlaceholder={t('notifications.search')}
        filters={[
          { key: 'event', label: t('notifications.event'), options: data.facets.event.map((v) => ({ value: v, label: label(v) })) },
          { key: 'since', label: t('audit.fields.when'), options: PERIODS.map(([value, key]) => ({ value, label: t(`audit.periods.${key}`) })) },
        ]}
        columns={[
          { key: 'at', label: t('audit.fields.when'), className: 'small nowrap', render: (x) => fmtTime(x.at) },
          { key: 'event', label: t('notifications.event'), className: 'nowrap',
            render: (x) => <span className={`badge ${TONE[x.event] || 'running'}`} title={x.event}>{label(x.event)}</span> },
          { key: 'text', label: t('notifications.message'), render: (x) => {
            const text = x.text.replace(/^ID[FC]P: /, '');
            return <span style={x.new ? { fontWeight: 600 } : undefined}>{x.path ? <Link to={x.path}>{text}</Link> : text}{x.new && <span className="badge" style={{ marginLeft: 6 }}>{t('notifications.new')}</span>}</span>;
          } },
        ]} />
    </div>
  );
}

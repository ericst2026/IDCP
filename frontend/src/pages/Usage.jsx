import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, fmtBytes, fmtDay } from '../api.js';
import { useAsync } from '../components.jsx';
import { useAuth } from '../auth.jsx';
import { DataTable } from '../DataTable.jsx';

const durOf = (t) => (s) => (s >= 3600 ? t('usage.units.hours', { n: (s / 3600).toFixed(1) }) : s >= 60 ? t('usage.units.minutes', { n: (s / 60).toFixed(1) })
  : t('usage.units.seconds', { n: Math.round(s) }));
const pct = (r) => `${Math.round(r * 100)}%`;
const groupCols = (t, dur) => [
  { key: 'runs', label: t('usage.fields.runs'), className: 'num' },
  { key: 'failed', label: t('usage.fields.failed'), className: 'num' },
  { key: 'failure_rate', label: t('usage.fields.failureRate'), className: 'num', render: (x) => pct(x.failure_rate) },
  { key: 'seconds', label: t('usage.fields.runTime'), className: 'num', render: (x) => dur(x.seconds) },
  { key: 'bytes', label: t('usage.fields.spaceUsed'), className: 'num', render: (x) => fmtBytes(x.bytes) },
];

/** Admin → Usage: runs, failures, time and space per flow, person and day; the steps that take longest. */
export default function Usage() {
  const { nameOf } = useAuth();
  const { t } = useTranslation(['admin', 'common']);
  const dur = durOf(t);
  const GROUP_COLS = groupCols(t, dur);
  const [days, setDays] = useState(30);
  const u = useAsync(() => api('/admin/usage', { query: { days } }), [days]);
  const d = u.data;
  return (
    <div>
      <div className="row">
        <h1>{t('usage.title')}</h1>
        <span className="spacer" />
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ width: 'auto' }}>
          {[7, 30, 90, 365].map((n) => <option key={n} value={n}>{t('usage.lastDays', { count: n })}</option>)}
        </select>
      </div>
      {u.error && <p className="error">{u.error.message}</p>}
      {!d ? <p className="muted">{t('common:loading')}</p> : (
        <>
          <div className="kpi-row">
            <div className="kpi"><div className="kpi-value">{d.runs}</div><div className="kpi-label">{t('usage.kpi.runs')}</div></div>
            <div className="kpi"><div className="kpi-value">{d.totals.failed}</div><div className="kpi-label">{t('usage.kpi.failed', { pct: d.runs ? pct(d.totals.failed / d.runs) : '0%' })}</div></div>
            <div className="kpi"><div className="kpi-value">{dur(d.totals.seconds)}</div><div className="kpi-label">{t('usage.kpi.runTime')}</div></div>
            <div className="kpi"><div className="kpi-value">{fmtBytes(d.totals.bytes)}</div><div className="kpi-label">{t('usage.kpi.spaceUsed')}</div></div>
          </div>
          <div className="card" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{t('usage.perFlow')}</h3>
            <DataTable id="usage-flows" compact rows={d.by_flow} rowKey={(x) => x.flow} defaultSort={{ key: 'runs', dir: -1 }}
              columns={[{ key: 'flow', label: t('usage.fields.flow'), className: 'mono small' }, ...GROUP_COLS]} />
          </div>
          <div className="card" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{t('usage.perPerson')}</h3>
            <DataTable id="usage-users" compact rows={d.by_user} rowKey={(x) => x.user} defaultSort={{ key: 'runs', dir: -1 }}
              columns={[{ key: 'user', label: t('usage.fields.startedBy'), className: 'small', render: (x) => <span title={x.user}>{nameOf(x.user)}</span> }, ...GROUP_COLS]} />
          </div>
          <div className="card" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{t('usage.perDay')}</h3>
            <DataTable id="usage-days" compact rows={d.by_day} rowKey={(x) => x.day} defaultSort={{ key: 'day', dir: -1 }}
              columns={[{ key: 'day', label: t('usage.fields.day'), className: 'small nowrap', render: (x) => fmtDay(x.day) }, ...GROUP_COLS]} />
          </div>
          <div className="card" style={{ marginTop: 16 }}>
            <h3 style={{ marginTop: 0 }}>{t('usage.slowSteps.title')}</h3>
            <p className="small muted">{t('usage.slowSteps.help')}</p>
            <DataTable id="usage-steps" compact rows={d.steps} rowKey={(x) => `${x.flow}/${x.step}`} defaultSort={{ key: 'seconds', dir: -1 }}
              columns={[
                { key: 'flow', label: t('usage.fields.flow'), className: 'mono small' },
                { key: 'step', label: t('usage.fields.step'), className: 'mono small' },
                { key: 'items', label: t('usage.fields.items'), className: 'num' },
                { key: 'seconds', label: t('usage.fields.total'), className: 'num', render: (x) => dur(x.seconds) },
                { key: 'avg_seconds', label: t('usage.fields.perItem'), className: 'num', render: (x) => t('usage.units.seconds', { n: x.avg_seconds.toFixed(2) }) },
              ]} />
          </div>
        </>
      )}
    </div>
  );
}

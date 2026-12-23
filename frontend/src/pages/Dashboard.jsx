import { Link } from 'react-router-dom';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api, fmtBytes, fmtDur, fmtTime } from '../api.js';
import { pickLang, useAuth } from '../auth.jsx';
import { FEATURES, LineIcon } from '../Brand.jsx';
import { Badge, countsText, Icon, useAsync } from '../components.jsx';
import { LatencySpark, TIER_ORDER, UsageCell } from './Storage.jsx';
import heroArt from '../assets/dashboard-hero.jpg';

const Arrow = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" /></svg>
);

/** The top of the dashboard: the sign-in page's headline and tagline (Admin → Settings → Sign-in page), a link to the docs, and the art. */
function Hero() {
  const { t, i18n } = useTranslation(['library', 'admin']);
  const { options } = useAuth();
  const page = options?.login_page || {};
  const text = (custom, key) => pickLang(custom, i18n.language) || t(key);
  return (
    <section className="dash-hero">
      <div className="dash-hero-text">
        <div className="dash-eyebrow">{t('dashboard.title')}</div>
        <h1>{text(page.headline, 'admin:login.hero.headline')} <em>{text(page.highlight, 'admin:login.hero.highlight')}</em></h1>
        <p>{text(page.tagline, 'admin:login.hero.tagline')}</p>
        <Link to="/docs/overview" className="dash-cta">{t('dashboard.hero.getStarted')} <Arrow /></Link>
      </div>
      <img className="dash-hero-art" src={heroArt} alt="" />
    </section>
  );
}

/** The platform's four areas (the same tiles as the sign-in page), each opening its page. */
function Areas() {
  const { t, i18n } = useTranslation(['admin', 'library']);
  const { options, can } = useAuth();
  const page = options?.login_page || {};
  const text = (custom, key) => pickLang(custom, i18n.language) || t(key);
  const LINKS = { catalog: '/datasets', pipelines: '/flows', quality: '/checks', connections: '/datasources' };
  return (
    <div className="dash-areas">
      {FEATURES.map(([key, icon, color], i) => {
        const f = page.features?.[i] || {};
        return (
          <Link key={key} to={LINKS[key] || '/docs/overview'} className="dash-area" style={{ '--fc': f.color || color }}>
            <span className="dash-area-icon"><LineIcon name={f.icon || icon} size={26} /></span>
            <span className="dash-area-text">
              <b>{text(f.title, `login.features.${key}.title`)}</b>
              <span>{text(f.text, `login.features.${key}.text`)}</span>
            </span>
            <span className="dash-area-go"><Arrow /></span>
          </Link>
        );
      })}
    </div>
  );
}

/** A key figure of the platform overview: an icon, the number, its name; opens its list. */
function Tile({ to, icon, tone, label, value, bad }) {
  return (
    <Link className={`dash-tile tone-${tone}`} to={to}>
      <span className="dash-tile-icon"><Icon name={icon} size={20} /></span>
      <span className="stat" style={{ color: bad ? 'var(--bad)' : undefined }}>{value}</span>
      <span className="muted small">{label}</span>
    </Link>
  );
}

export default function Dashboard() {
  const { t } = useTranslation('library');
  const dash = useAsync(() => api('/dashboard'));
  const d = dash.data;
  if (dash.error) return <p className="error">{dash.error.message}</p>;
  if (!d) return <p className="muted">{t('shared.loading')}</p>;
  const rs = d.runs_by_status || {};
  return (
    <div className="dash">
      <Hero />
      <Areas />

      <section className="card dash-card">
        <div className="dash-card-head"><Icon name="dashboard" /><h2>{t('dashboard.overview')}</h2></div>
        <div className="dash-tiles">
          <Tile to="/flows" icon="canvas" tone="blue" label={t('dashboard.stats.flows')} value={d.flows} />
          <Tile to="/operators" icon="operators" tone="violet" label={t('dashboard.stats.operators')} value={d.operators} />
          <Tile to="/datasets" icon="datasets" tone="teal" label={t('dashboard.stats.datasets')} value={d.datasets ?? d.assets} />
          <Tile to="/runs" icon="run" tone="green" label={t('dashboard.stats.activeRuns')} value={(rs.running || 0) + (rs.queued || 0) + (rs.pausing || 0)} />
          <Tile to="/runs" icon="disable" tone="red" label={t('dashboard.stats.failedRuns')} value={rs.failed || 0} bad={Boolean(rs.failed)} />
        </div>
      </section>

      <section className="card dash-card flush">
        <div className="dash-card-head"><Icon name="runs" /><h2>{t('dashboard.recentRuns.title')}</h2><span className="spacer" /><Link to="/runs" className="small dash-more">{t('dashboard.recentRuns.viewAll')} <Arrow /></Link></div>
      <table>
        <thead><tr><th>{t('dashboard.recentRuns.run')}</th><th>{t('dashboard.recentRuns.flow')}</th><th>{t('common:columns.status')}</th><th>{t('dashboard.recentRuns.items')}</th><th>{t('common:columns.created')}</th><th>{t('dashboard.recentRuns.duration')}</th></tr></thead>
        <tbody>
          {d.recent_runs.map((r) => (
            <tr key={r._id}>
              <td className="nowrap"><Link to={`/runs/${r._id}`}>{r._id}</Link></td>
              <td>{r.flow_name} <span className="muted">{r.draft || !r.flow_version ? t('data:runDetail.header.workingCopy') : `v${r.flow_version}`}</span></td>
              <td><Badge s={r.status} /></td>
              <td className="small">{countsText(r.summary?.total)}</td>
              <td className="small">{fmtTime(r.created_at)}</td>
              <td className="small">{fmtDur(r.started_at || r.created_at, r.finished_at)}</td>
            </tr>
          ))}
          {!d.recent_runs.length && <tr><td colSpan={6} className="muted">{t('dashboard.recentRuns.empty')}</td></tr>}
        </tbody>
      </table>
      </section>

      <div className="grid2 dash-bottom">
        <section className="card dash-card flush">
          <div className="dash-card-head"><Icon name="storage" /><h2>{t('dashboard.storage')}</h2></div>
          <table>
            <thead><tr><th>{t('common:columns.name')}</th><th>{t('data:storage.backends.columns.health')}</th><th className="num">{t('data:storage.backends.columns.usage')}</th></tr></thead>
            <tbody>
              {[...d.storage].sort((a, b) => ((TIER_ORDER.indexOf(a.tier) + 1) || 99) - ((TIER_ORDER.indexOf(b.tier) + 1) || 99) || a.name.localeCompare(b.name)).map((s) => (
                <tr key={s.name}>
                  <td>
                    <Link to={`/storage?backend=${encodeURIComponent(s.name)}`}>{s.name}</Link> <Badge s={s.tier} />
                    {s.label && <div className="small muted prewrap">{s.label}</div>}
                    <div className="mono small muted">{s.location}</div>
                  </td>
                  <td className="nowrap">
                    <Badge s={s.health?.state || 'unknown'} /> <span className="small muted">{s.health?.latency_ms != null && `${s.health.latency_ms} ms`}</span>
                    {s.health?.error && <div className="small error">{s.health.error}</div>}
                    <div><LatencySpark name={s.name} version={s.health?.checked_at} /></div>
                  </td>
                  <td className="num small"><UsageCell u={s.usage} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.scheduler && (
            <p className="small muted dash-note" title={d.scheduler.holder}>
              {d.scheduler.alive
                ? t('dashboard.scheduler.running', { since: fmtTime(d.scheduler.since) })
                : t('dashboard.scheduler.none', { until: fmtTime(d.scheduler.until) })}
            </p>
          )}
        </section>
        <section className="card dash-card">
          <RayWorkers />
        </section>
      </div>
    </div>
  );
}

/** The Ray cluster's machines: the head (coordinates, runs the drivers) and the workers (run the steps). Refreshes every 10 s. */
function RayWorkers() {
  const { t } = useTranslation('library');
  const cluster = useAsync(() => api('/cluster'));
  useEffect(() => {
    const timer = setInterval(() => cluster.reload(), 10_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const c = cluster.data;
  const nodes = c?.nodes || [];
  const alive = nodes.filter((n) => n.state === 'ALIVE');
  const workers = alive.filter((n) => !n.head);
  const cpus = alive.reduce((sum, n) => sum + (n.cpus || 0), 0);
  const gpus = alive.reduce((sum, n) => sum + (n.gpus || 0), 0);
  const pct = (v) => (v == null ? '—' : `${Math.round(v)}%`);
  return (
    <>
      <div className="dash-card-head"><Icon name="operators" /><h2>{t('dashboard.ray.title')}</h2></div>
      {!c ? <p className="muted">{t('shared.loading')}</p> : (
        <div>
          <div className="row">
            <Badge s={c.reachable ? 'up' : 'down'}>{c.reachable ? t('dashboard.ray.reachable') : t('dashboard.ray.unreachable')}</Badge>
            {c.reachable && <span className="small">{t('dashboard.ray.summary', { count: workers.length, cpus })}{gpus > 0 && ` · ${t('dashboard.ray.summaryGpus', { gpus })}`}</span>}
            <span className="muted small">{t('dashboard.ray.launcher', { launcher: c.launcher })}</span>
            {c.dead_hidden > 0 && <span className="muted small" title={t('dashboard.ray.deadHiddenTip')}>{t('dashboard.ray.deadHidden', { count: c.dead_hidden })}</span>}
            <span className="spacer" />
            {c.dashboard && <a className="small" href={c.dashboard} target="_blank" rel="noreferrer">{t('dashboard.ray.dashboardLink')}</a>}
          </div>
          {nodes.length > 0 && (
            <table style={{ marginTop: 8 }}>
              <thead><tr><th>{t('dashboard.ray.columns.node')}</th><th>{t('dashboard.ray.columns.state')}</th><th className="num">{t('dashboard.ray.columns.cpus')}</th><th className="num">{t('dashboard.ray.columns.cpuUse')}</th><th>{t('dashboard.ray.columns.gpus')}</th><th className="num">{t('dashboard.ray.columns.memory')}</th><th className="num">{t('dashboard.ray.columns.objectStore')}</th><th className="num">{t('dashboard.ray.columns.processes')}</th></tr></thead>
              <tbody>
                {nodes.map((n) => (
                  <tr key={n.id || n.ip} className={n.state === 'ALIVE' ? '' : 'muted'}>
                    <td className="small nowrap">
                      <div className="mono">{n.ip || '—'}</div>
                      <div className="muted small" title={n.started_at ? t('dashboard.ray.startedAt', { time: fmtTime(n.started_at) }) : undefined}>
                        {n.hostname}{n.head && <> <span className="badge c-indigo">{t('dashboard.ray.head')}</span></>}
                      </div>
                    </td>
                    <td>
                      <Badge s={n.state === 'ALIVE' ? 'up' : 'down'}>{n.state.toLowerCase()}</Badge>
                      {n.ended_at && <div className="muted small">{fmtTime(n.ended_at)}</div>}
                    </td>
                    <td className="small num" title={n.head ? t('dashboard.ray.headTip') : undefined}>{n.cpus}</td>
                    <td className="small num">{pct(n.cpu_percent)}</td>
                    <td className="small">
                      {n.gpu_list?.length ? n.gpu_list.map((g, i) => (
                        <div key={i} title={g.mem_total ? t('dashboard.ray.gpuMemoryTip', { used: fmtBytes(g.mem_used), total: fmtBytes(g.mem_total) }) : undefined}>
                          {g.name} <span className="muted nowrap">{pct(g.percent)}{g.mem_total ? ` · ${fmtBytes(g.mem_used)} / ${fmtBytes(g.mem_total)}` : ''}</span>
                        </div>
                      )) : (n.gpus ? `${n.gpus}` : '—')}
                    </td>
                    <td className="small num" title={n.mem_total ? t('dashboard.ray.memoryTip', { used: fmtBytes(n.mem_used), total: fmtBytes(n.mem_total) }) : undefined}>{pct(n.mem_percent)}</td>
                    <td className="small num">{n.store_total ? `${fmtBytes(n.store_used || 0)} / ${fmtBytes(n.store_total)}` : '—'}</td>
                    <td className="small num" title={t('dashboard.ray.processesTip')}>{n.processes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {c.error && <p className="error small">{c.error}</p>}
          {c.reachable && !workers.length && <p className="warn small">{t('dashboard.ray.noWorkers')}</p>}
        </div>
      )}
    </>
  );
}

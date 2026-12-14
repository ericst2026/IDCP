import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, fmtTime } from './api.js';
import { Badge, SearchSelect, useAsync } from './components.jsx';
import { useAuth } from './auth.jsx';

/**
 * "Used by flows" for an operator, a data source or a data asset: each flow, its steps that use it and where
 * (latest published version, working copy, flow settings). query = {operator} | {datasource} | {asset}.
 */
export default function UsedBy({ query, empty, bare = false }) {
  const { nameOf } = useAuth();
  const { t } = useTranslation('library');
  const key = JSON.stringify(query);
  const u = useAsync(() => api('/usage', { query }), [key]);
  return (
    <div className={bare ? '' : 'card'}>
      {!bare && <h3>{u.data ? t('usedBy.titleCount', { n: u.data.length }) : t('usedBy.title')}</h3>}
      {u.error && <div className="error small">{u.error.message}</div>}
      {u.loading && !u.data && <div className="muted small">{t('shared.loading')}</div>}
      {u.data && !u.data.length && <div className="muted small">{empty ?? t('usedBy.empty')}</div>}
      {u.data?.length > 0 && (
        <table>
          <thead><tr><th>{t('usedBy.columns.flow')}</th><th>{t('usedBy.columns.step')}</th><th>{t('usedBy.columns.how')}</th><th>{t('usedBy.columns.in')}</th><th>{t('common:columns.owner')}</th></tr></thead>
          <tbody>
            {u.data.flatMap((f) => f.uses.map((x, i) => (
              <tr key={`${f.flow_id}-${x.step}-${x.how}`}>
                <td>{i === 0 && <Link to={`/flows/${f.flow_id}`}>{f.flow_name}</Link>}</td>
                <td className="mono small">{x.step}</td>
                <td className="small">{x.how}</td>
                <td className="small">{x.in.join(', ')}</td>
                <td className="small muted">{i === 0 && nameOf(f.owner)}</td>
              </tr>
            )))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const when = (time) => (time ? fmtTime(time) : '');
const flowVersion = (x, t) => (x.draft ? t('usedInRuns.workingCopy') : x.flow_version ? `v${x.flow_version}` : '');

/** Runs that used an operator (newest first), with what they published: to find what a bad version affected. */
export function UsedInRuns({ operator, versions = [] }) {
  const { t } = useTranslation('library');
  const [version, setVersion] = useState('');
  const u = useAsync(() => api('/usage/runs', { query: { operator, ...(version ? { version } : {}) } }), [operator, version]);
  return (
    <div>
      <div className="row small" style={{ marginBottom: 8 }}>
        {t('usedInRuns.operatorVersion')}
        <SearchSelect value={version} emptyLabel={t('usedInRuns.allVersions')} style={{ width: 180 }} options={versions.map((v) => ({ value: v, label: v }))} onChange={setVersion} />
        <span className="muted">{u.data ? t('usedInRuns.count', { count: u.data.length }) : ''}</span>
      </div>
      {u.error && <div className="error small">{u.error.message}</div>}
      {u.data && !u.data.length && <div className="muted small">{t('usedInRuns.empty')}</div>}
      {u.data?.length > 0 && (
        <table>
          <thead><tr><th>{t('usedInRuns.columns.run')}</th><th>{t('usedInRuns.columns.flow')}</th><th>{t('usedInRuns.columns.steps')}</th><th>{t('common:columns.status')}</th><th>{t('usedInRuns.columns.published')}</th><th>{t('common:columns.created')}</th></tr></thead>
          <tbody>
            {u.data.map((x) => (
              <tr key={x._id}>
                <td className="mono small"><Link to={`/runs/${x._id}`}>{x._id}</Link></td>
                <td className="small"><Link to={`/flows/${x.flow_id}`}>{x.flow_name}</Link> {flowVersion(x, t)}</td>
                <td className="small">{x.steps.map((s) => `${s.step} (${s.version})`).join(', ')}</td>
                <td className="small"><Badge s={x.status} /></td>
                <td className="small">{x.published.map((p) => `${p.asset} v${p.version}`).join(', ') || '—'}</td>
                <td className="small muted">{when(x.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** How a flow connects to other flows through data assets: who feeds it, whom it feeds. */
export function FlowRelations({ flowId }) {
  const { nameOf } = useAuth();
  const { t } = useTranslation('library');
  const u = useAsync(() => api(`/flows/${flowId}/relations`), [flowId]);
  if (u.error) return <div className="error small">{u.error.message}</div>;
  if (!u.data) return <div className="muted small">{t('shared.loading')}</div>;
  const { fed_by: fedBy, feeds, reads, publishes } = u.data;
  const table = (rows, last) => (
    <table>
      <thead><tr><th>{t('relations.columns.flow')}</th><th>{t('relations.columns.asset')}</th><th>{last}</th><th>{t('common:columns.owner')}</th></tr></thead>
      <tbody>
        {rows.map((x) => (
          <tr key={`${x.flow_id}-${x.asset}`}>
            <td><Link to={`/flows/${x.flow_id}`}>{x.flow_name}</Link></td>
            <td className="mono small">{x.asset}</td>
            <td className="small">{x.how ? x.how.join(', ') : t('relations.publishesIt')}</td>
            <td className="small muted">{nameOf(x.owner)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <div>
      <h3>{t('relations.fedBy.title', { n: fedBy.length })}</h3>
      <p className="small muted">{reads.length ? t('relations.fedBy.help', { assets: reads.join(', ') }) : t('relations.fedBy.helpNone')}</p>
      {fedBy.length > 0 && table(fedBy, t('relations.columns.how'))}
      <h3>{t('relations.feeds.title', { n: feeds.length })}</h3>
      <p className="small muted">{publishes.length ? t('relations.feeds.help', { assets: publishes.join(', ') }) : t('relations.feeds.helpNone')}</p>
      {feeds.length > 0 && table(feeds, t('relations.columns.how'))}
    </div>
  );
}

/** Runs that read one version of a data asset. */
export function AssetReaders({ asset, version }) {
  const { t } = useTranslation('library');
  const u = useAsync(() => api(`/assets/${encodeURIComponent(asset)}/versions/${version}/readers`), [asset, version]);
  if (!u.data) return null;
  return (
    <div className="small" style={{ margin: '6px 0 10px' }}>
      <b>{t('assetReaders.readBy', { count: u.data.length })}</b>
      {u.data.length > 0 && ': '}
      {u.data.map((x, i) => (
        <span key={`${x.run_id}-${x.step}`}>
          {i > 0 && ', '}
          <Link to={`/runs/${x.run_id}`}>{x.run_id}</Link> ({x.flow_name || '?'}{x.step ? ` · ${x.step}` : ''})
        </span>
      ))}
    </div>
  );
}

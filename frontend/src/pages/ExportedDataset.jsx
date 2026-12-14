// An exported dataset (kind asset, formerly "data asset"): the dataset page's Versions and Used by tabs.
// A flow step exports it; each successful run of a published flow version adds a version pointing at that run's items.
import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, downloadUri, enc, fmtTime } from '../api.js';
import { Badge, IconButton, useAsync } from '../components.jsx';
import { useAuth } from '../auth.jsx';
import { DataTable } from '../DataTable.jsx'; // versions and items (long lists)
import { AssetReaders } from '../UsedBy.jsx';

const runOf = (uri) => /\/runs\/([^/]+)\//.exec(uri || '')?.[1];

/** Versions tab: every version (newest first), which run made it, its items and files, and who read it. */
export function ExportedVersions({ name }) {
  const { t } = useTranslation('data');
  const a = useAsync(() => api(`/assets/${enc(name)}`), [name]);
  const [version, setVersion] = useState(null);
  if (a.error) return <p className="muted">{t('exported.noVersions')}</p>;
  if (!a.data) return <p className="muted">{t('common:loading')}</p>;
  const versions = a.data.versions || [];
  const shown = version || versions[0] || null; // latest first
  const latest = versions[0]?.version;
  return (
    <div>
      <p className="small muted">{t('exported.versionsIntro')}</p>
      <PinnedReaders name={name} latest={latest} />
      <h3>{t('exported.versions.title', { n: versions.length })}</h3>
      <DataTable id="asset-versions" rows={versions} rowKey={(v) => v.version} defaultSort={{ key: 'version', dir: -1 }} empty={t('exported.noVersions')}
        searchPlaceholder={t('exported.versions.search')} onRowClick={setVersion} rowClass={(v) => (shown?.version === v.version ? 'selected' : '')}
        columns={[
          { key: 'version', label: t('exported.versions.columns.version'), render: (v) => <>v{v.version}{v.version === latest && <> <Badge s="up">{t('exported.versions.latest')}</Badge></>}</> },
          { key: 'run_id', label: t('exported.versions.columns.run'), render: (v) => <><Link to={`/runs/${v.run_id}`} onClick={(e) => e.stopPropagation()}>{v.run_id}</Link> <span className="muted small">{t('exported.versions.flowVersion', { version: v.flow_version })}</span></> },
          { key: 'count', label: t('exported.versions.columns.items'), className: 'num' },
          { key: 'files_removed', label: t('exported.versions.columns.files'), className: 'small', sort: (v) => (v.files_removed ? 1 : 0),
            render: (v) => (v.files_removed ? <span className="muted">{t('exported.versions.filesRemoved')}</span> : t('exported.versions.filesKept')) },
          { key: 'created_at', label: t('common:columns.created'), className: 'small', render: (v) => fmtTime(v.created_at) },
        ]} />
      {shown && <VersionItems key={`${name}/${shown.version}`} asset={name} version={shown} />}
    </div>
  );
}

/** Which flows read the latest version, and which are pinned to a number (they do not move to new versions). */
function PinnedReaders({ name, latest }) {
  const { t } = useTranslation('data');
  const u = useAsync(() => api('/usage', { query: { asset: name } }), [name]);
  const reads = (u.data || []).flatMap((f) => f.uses.filter((x) => x.how === 'reads it').map((x) => ({ ...x, flow_id: f.flow_id, flow_name: f.flow_name })));
  if (!reads.length) return null;
  const pinned = reads.filter((x) => x.version && x.version !== 'latest');
  const onLatest = reads.filter((x) => !x.version || x.version === 'latest');
  const list = (rows, withVersion) => rows.map((x, i) => (
    <span key={`${x.flow_id}-${x.step}`}>{i > 0 && ', '}<Link to={`/flows/${enc(x.flow_id)}`}>{x.flow_name}</Link> <span className="muted">· {x.step}{withVersion && ` · v${x.version}`}</span></span>
  ));
  return (
    <div className="card small" style={{ marginBottom: 12 }}>
      {onLatest.length > 0 && <div>{t('exported.pinned.latest', { n: latest ?? '—' })} {list(onLatest, false)}</div>}
      {pinned.length > 0 && <div style={{ marginTop: onLatest.length ? 6 : 0 }}>{t('exported.pinned.pinned')} {list(pinned, true)}</div>}
    </div>
  );
}

/** The items of one version: paged and searched on the server (a version can hold millions). */
function VersionItems({ asset, version }) {
  const { t } = useTranslation('data');
  const [data, setData] = useState({ total: 0, items: [] });
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const download = async (uri) => {
    setBusy(uri);
    setError('');
    try {
      await downloadUri(uri);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };
  const load = useCallback(async ({ q, sort, page, size }) => {
    const mine = ++seq.current;
    const got = await api(`/assets/${enc(asset)}/versions/${version.version}/items`,
      { query: { skip: page * size, limit: size, q: q || undefined, dir: sort.dir } });
    if (mine === seq.current) setData(got);
  }, [asset, version.version]);
  return (
    <>
      <h3>{t('assets.items.title', { version: version.version, count: version.count })}</h3>
      <AssetReaders asset={asset} version={version.version} />
      {error && <p className="error small">{error}</p>}
      <DataTable id="asset-items" rows={data.items} total={data.total} onQuery={load} rowKey={(it) => it.key}
        searchPlaceholder={t('assets.items.search')} empty={t('assets.items.empty')}
        columns={[
          { key: 'key', label: t('assets.items.columns.key'), className: 'mono small' },
          { key: 'output_uri', label: t('assets.items.columns.output'), sortable: false, className: 'mono small muted' },
          { key: 'reused', label: t('assets.items.columns.computedIn'), sortable: false, className: 'small',
            render: (it) => {
              const r = runOf(it.output_uri);
              return r && r !== version.run_id
                ? <span className="badge reused" title={t('assets.items.cachedTip')}>{t('assets.items.cachedFrom', { run: r })}</span>
                : <span className="muted">{t('assets.items.thisRun')}</span>;
            } },
          { key: 'dl', label: '', sortable: false, className: 'actions',
            render: (it) => it.output_uri?.startsWith('idfp://') && (
              <IconButton icon="download" label={t('assets.items.download')} tip={busy === it.output_uri ? t('assets.items.downloading') : t('assets.items.downloadTip')} disabled={busy === it.output_uri} onClick={() => download(it.output_uri)} />
            ) },
        ]} />
    </>
  );
}

/** Used by tab: the flow that produces it, the flows that read it (latest or a pinned version) and the flows a new version starts. */
export function ExportedUsedBy({ name }) {
  const { t } = useTranslation('data');
  const { nameOf } = useAuth();
  const u = useAsync(() => api('/usage', { query: { asset: name } }), [name]);
  if (u.error) return <p className="error small">{u.error.message}</p>;
  if (!u.data) return <p className="muted">{t('common:loading')}</p>;
  const rows = (pick) => u.data.flatMap((f) => f.uses.filter(pick).map((x) => ({ ...x, flow_id: f.flow_id, flow_name: f.flow_name, owner: f.owner })));
  const producers = rows((x) => x.how === 'publishes it');
  const readers = rows((x) => x.how === 'reads it');
  const triggers = rows((x) => x.in.includes('flow settings'));
  const where = (x) => x.in.map((w) => (w === 'working copy' ? t('exported.usedBy.workingCopy') : w)).join(', ');
  // small lists: plain tables (like Used by on an operator's page)
  const table = (list, empty, extra) => (list.length === 0 ? <p className="small muted">{empty}</p> : (
    <table>
      <thead><tr><th>{t('exported.usedBy.columns.flow')}</th>{extra.map((c) => <th key={c.key}>{c.label}</th>)}<th>{t('exported.usedBy.columns.in')}</th><th>{t('common:columns.owner')}</th></tr></thead>
      <tbody>
        {list.map((x) => (
          <tr key={`${x.flow_id}|${x.step}|${x.how}`}>
            <td><Link to={`/flows/${enc(x.flow_id)}`}>{x.flow_name}</Link></td>
            {extra.map((c) => <td key={c.key} className="small">{c.render(x)}</td>)}
            <td className="small">{where(x)}</td>
            <td className="small muted">{nameOf(x.owner)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ));
  const step = { key: 'step', label: t('exported.usedBy.columns.step'), render: (x) => <code>{x.step}</code> };
  return (
    <div>
      <h3>{t('exported.usedBy.producer')}</h3>
      {table(producers, t('exported.usedBy.noProducer'), [step])}
      <h3>{t('exported.usedBy.readers', { n: readers.length })}</h3>
      <p className="small muted">{t('exported.usedBy.readersHelp')}</p>
      {table(readers, t('exported.usedBy.noReaders'), [step,
        { key: 'version', label: t('exported.usedBy.columns.version'), render: (x) => (!x.version || x.version === 'latest' ? t('exported.usedBy.latest') : <Badge s="c-blue">{t('exported.usedBy.pinnedTo', { v: x.version })}</Badge>) }])}
      <h3>{t('exported.usedBy.triggers', { n: triggers.length })}</h3>
      <p className="small muted">{t('exported.usedBy.triggersHelp', { name })}</p>
      {table(triggers, t('exported.usedBy.noTriggers'), [
        { key: 'how', label: t('exported.usedBy.columns.sensor'), render: (x) => (x.how === 'sensor (off)' ? <Badge s="">{t('exported.usedBy.sensorOff')}</Badge> : <Badge s="up">{t('exported.usedBy.sensorOn')}</Badge>) }])}
    </div>
  );
}

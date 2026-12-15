import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api, fmtBytes, fmtTime } from '../api.js';
import { Badge, dialog, useAsync, usePoll } from '../components.jsx';
import { DataTable, optionsOf } from '../DataTable.jsx';
import { useAuth } from '../auth.jsx';
import { CronField } from './AdminSettings.jsx';

/**
 * Admin → Settings → Search: the search server (on/off, address, sign-in, certificate check, Test connection), the
 * metadata index (status, Rebuild, how often it is compared with the database), scans for tables (schedule, limits)
 * and content search (limits, passages, personal-data tags, the searchable datasets). Saved with the page's Save.
 */
export function SearchSettings({ s, defaults, setIn, set, next, timezone }) {
  const d = defaults || {};
  return (
    <>
      <SearchServer v={s.search} def={d.search || {}} onChange={(search) => set('search', search)} />
      <MetadataIndex v={s.search} def={d.search || {}} setIn={setIn} />
      <Scans v={s.scan} def={d.scan || {}} setIn={setIn} next={next.scan} timezone={timezone} />
      <ContentSearch v={s.content_search} def={d.content_search || {}} setIn={setIn} />
    </>
  );
}

/** One field: its label, the input, a one-line help and the default. */
function Field({ label, help, def, children }) {
  const { t } = useTranslation('admin');
  return (
    <tr><td>{label}</td><td>
      {children}
      <div className="help">{help}{def !== undefined && def !== null && def !== '' && <> · {t('settings.searchTab.default', { value: def })}</>}</div>
    </td></tr>
  );
}

const numberOf = (e) => (e.target.value === '' ? '' : Number(e.target.value));

function SearchServer({ v, def, onChange }) {
  const { t } = useTranslation(['admin', 'common']);
  const [tested, setTested] = useState(null);
  const [testing, setTesting] = useState(false);
  const k = (key) => `settings.searchTab.server.${key}`;
  const put = (patch) => { onChange({ ...v, ...patch }); setTested(null); };
  const test = async () => {
    setTesting(true);
    setTested(await api('/admin/search/test', { method: 'POST', body: v }).catch((e) => ({ ok: false, error: e.message })));
    setTesting(false);
  };
  const https = /^https:/i.test(v.url || '');
  return (
    <div className="sub-panel" style={{ marginTop: 0 }}>
      <h3>{t(k('title'))}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t(k('intro'))}</p>
      <table className="kv"><tbody>
        <Field label={t(k('on'))} help={t(k('onHelp'))}>
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={v.enabled !== false} onChange={(e) => put({ enabled: e.target.checked })} /> {t('settings.on')}</label>
        </Field>
        <Field label={t(k('url'))} help={t(k('urlHelp'))} def={def.url || t(k('none'))}>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input className="mono" value={v.url || ''} placeholder="http://search:9200" onChange={(e) => put({ url: e.target.value })} />
            <button className="small" disabled={!v.url || testing} onClick={test}>{testing ? t(k('testing')) : t(k('test'))}</button>
          </div>
          {tested && <TestResult r={tested} />}
        </Field>
        <Field label={t(k('auth'))} help={t(k('authHelp'))} def={t(k('authTypes.none'))}>
          <select value={v.auth || 'none'} onChange={(e) => put({ auth: e.target.value })} style={{ width: 220 }}>
            {['none', 'basic', 'api_key'].map((x) => <option key={x} value={x}>{t(k(`authTypes.${x}`))}</option>)}
          </select>
        </Field>
        {v.auth === 'basic' && (
          <>
            <Field label={t(k('user'))} help={t(k('userHelp'))}>
              <input value={v.user || ''} autoComplete="off" onChange={(e) => put({ user: e.target.value })} style={{ width: 220 }} />
            </Field>
            <Field label={t(k('password'))} help={t(k('secretHelp'))}>
              <input type="password" autoComplete="new-password" value={v.password || ''} placeholder={v.password_set ? t('settings.tokenKept') : ''} onChange={(e) => put({ password: e.target.value })} style={{ width: 220 }} />
            </Field>
          </>
        )}
        {v.auth === 'api_key' && (
          <Field label={t(k('apiKey'))} help={t(k('apiKeyHelp'))}>
            <input type="password" autoComplete="new-password" value={v.api_key || ''} placeholder={v.api_key_set ? t('settings.tokenKept') : ''} onChange={(e) => put({ api_key: e.target.value })} />
          </Field>
        )}
        {https && (
          <Field label={t(k('tls'))} help={t(k('tlsHelp'))} def={t('settings.on')}>
            <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={v.verify_tls !== false} onChange={(e) => put({ verify_tls: e.target.checked })} /> {t(k('tlsCheck'))}</label>
          </Field>
        )}
        <Field label={t(k('workers'))} help={t(k('workersHelp'))} def={def.workers_url || t(k('same'))}>
          <input className="mono" value={v.workers_url || ''} placeholder={v.url || ''} onChange={(e) => put({ workers_url: e.target.value })} />
        </Field>
        <Field label={t(k('timeout'))} help={t(k('timeoutHelp'))} def={`${def.timeout_ms} ms`}>
          <input type="number" min={1000} max={120000} step={500} value={v.timeout_ms ?? ''} onChange={(e) => put({ timeout_ms: numberOf(e) })} style={{ width: 100 }} /> ms
        </Field>
      </tbody></table>
      <p className="help">{t(k('moveHelp'))}</p>
    </div>
  );
}

/** What Test connection found: reachable, version, health, the ICU plugin (needed for words in every language). */
function TestResult({ r }) {
  const { t } = useTranslation('admin');
  const k = (key) => `settings.searchTab.server.${key}`;
  if (!r.ok) return <div className="error small" style={{ marginTop: 4 }}>{r.error}</div>;
  return (
    <div className="small" style={{ marginTop: 4 }}>
      <Badge s="up">{t('settings.search.reachable')}</Badge>
      {' '}Elasticsearch {r.version || '?'}{r.cluster && ` · ${r.cluster}`}{r.health && ` · ${t('settings.search.health', { status: r.health })}`}
      {' · '}{r.icu ? t(k('icuOk')) : r.icu === false ? <span className="error">{t(k('icuMissing'))}</span> : t(k('icuUnknown'))}
      {r.warning === 'not_elasticsearch' && <div className="error">{t(k('notElasticsearch'))}</div>}
    </div>
  );
}

/** The metadata index: its state on the node, Rebuild index, and how often it is compared with the database. */
function MetadataIndex({ v, def, setIn }) {
  const { t } = useTranslation(['admin', 'common']);
  const { nameOf } = useAuth();
  const st = useAsync(() => api('/admin/search'));
  const [error, setError] = useState('');
  const s = st.data;
  const running = s?.rebuild?.status === 'running';
  usePoll(() => { if (running) st.reload(); }, 1500, running, [running]);
  const rebuild = async () => {
    if (!(await dialog.confirm({ title: t('settings.search.rebuild'), message: t('settings.search.rebuildConfirm'), confirmLabel: t('settings.search.rebuild') }))) return;
    setError('');
    try { await api('/admin/search/rebuild', { method: 'POST' }); st.reload(); } catch (e) { setError(e.message); }
  };
  const rb = s?.rebuild;
  return (
    <div className="sub-panel">
      <div className="row section-head">
        <h3>{t('settings.searchTab.meta.title')}</h3>
        <span className="spacer" />
        <button className="small" onClick={() => st.reload()}>{t('common:actions.refresh')}</button>
        <button className="small" disabled={!s?.configured || !s?.reachable || running} onClick={rebuild}>{running ? t('settings.search.rebuilding') : t('settings.search.rebuild')}</button>
      </div>
      <p className="small muted">{t('settings.search.intro')}</p>
      {st.error && <p className="error small">{st.error.message}</p>}
      <table className="kv"><tbody>
        {!s ? <tr><td colSpan={2} className="muted">{t('common:loading')}</td></tr> : !s.configured ? <tr><td>{t('settings.search.node')}</td><td>{t('settings.searchTab.meta.off')}</td></tr> : (
          <>
            <tr><td>{t('settings.search.node')}</td><td>
              {s.reachable ? <Badge s="up">{t('settings.search.reachable')}</Badge> : <Badge s="down">{t('settings.search.unreachable')}</Badge>}
              {' '}<span className="mono small">{s.url}</span>
              {s.version && <span className="small muted"> · Elasticsearch {s.version} · {t('settings.search.health', { status: s.health })}</span>}
              {!s.reachable && <div className="help">{t('settings.search.fallback')}</div>}
              {s.error && <div className="error small">{s.error}</div>}
            </td></tr>
            <tr><td>{t('settings.search.documents')}</td><td>
              {s.documents ?? '—'}
              {s.by_type && <span className="small muted"> · {Object.entries(s.by_type).map(([k, n]) => `${t(`settings.search.types.${k}`, { defaultValue: k })} ${n}`).join(' · ')}</span>}
              {s.size_bytes != null && <span className="small muted"> · {fmtBytes(s.size_bytes)}</span>}
              {!s.ready && <> <Badge s="warn">{t('settings.search.filling')}</Badge></>}
              {s.index && <div className="help mono">{s.alias} → {s.index}</div>}
            </td></tr>
            <tr><td>{t('settings.search.outbox')}</td><td>
              {s.outbox.backlog ? t('settings.search.backlog', { count: s.outbox.backlog, time: fmtTime(s.outbox.oldest_at) }) : t('settings.search.noBacklog')}
              <div className="help">{t('settings.search.outboxHelp')}</div>
            </td></tr>
            <tr><td>{t('settings.search.reconcile')}</td><td>
              {s.reconcile?.at ? t('settings.search.reconcileLast', { time: fmtTime(s.reconcile.at), written: s.reconcile.changed, removed: s.reconcile.removed }) : t('settings.search.never')}
              {s.reconcile?.error && <div className="error small">{s.reconcile.error}</div>}
            </td></tr>
            <tr><td>{t('settings.search.rebuildRow')}</td><td>
              {!rb && t('settings.search.never')}
              {rb?.status === 'running' && t('settings.search.progress', { done: rb.done || 0, total: rb.total ?? '…' })}
              {rb?.status === 'done' && t('settings.search.rebuilt', { time: fmtTime(rb.finished_at), count: rb.documents, seconds: Math.max(1, Math.round((rb.took_ms || 0) / 1000)), by: nameOf(rb.by) })}
              {rb?.status === 'failed' && <span className="error">{t('settings.search.rebuildFailed', { time: fmtTime(rb.finished_at), error: rb.error })}</span>}
              <div className="help">{t('settings.search.rebuildHelp')}</div>
            </td></tr>
          </>
        )}
        <Field label={t('settings.searchTab.meta.reconcile')} help={t('settings.search.reconcileHelp', { count: v.reconcile_minutes || def.reconcile_minutes })} def={t('settings.searchTab.minutes', { count: def.reconcile_minutes })}>
          <input type="number" min={1} max={1440} value={v.reconcile_minutes ?? ''} onChange={(e) => setIn('search', 'reconcile_minutes', numberOf(e))} style={{ width: 90 }} /> {t('settings.searchTab.min')}
        </Field>
      </tbody></table>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

function Scans({ v, def, setIn, next, timezone }) {
  const { t } = useTranslation('admin');
  const k = (key) => `settings.searchTab.scan.${key}`;
  return (
    <div className="sub-panel">
      <h3>{t('settings.scan.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('settings.scan.help')}</p>
      <table className="kv"><tbody>
        <Field label={t('settings.cron.label')} def={def.cron}>
          <CronField value={v.cron || ''} onChange={(x) => setIn('scan', 'cron', x)} next={next} timezone={timezone} />
        </Field>
        <Field label={t(k('maxMinutes'))} help={t(k('maxMinutesHelp'))} def={t('settings.searchTab.minutes', { count: def.max_minutes })}>
          <input type="number" min={1} max={240} value={v.max_minutes ?? ''} onChange={(e) => setIn('scan', 'max_minutes', numberOf(e))} style={{ width: 90 }} /> {t('settings.searchTab.min')}
        </Field>
        <Field label={t(k('maxTables'))} help={t(k('maxTablesHelp'))} def={def.max_tables}>
          <input type="number" min={10} max={100000} value={v.max_tables ?? ''} onChange={(e) => setIn('scan', 'max_tables', numberOf(e))} style={{ width: 100 }} />
        </Field>
        <Field label={t(k('concurrent'))} help={t(k('concurrentHelp'))} def={def.concurrent}>
          <input type="number" min={1} max={16} value={v.concurrent ?? ''} onChange={(e) => setIn('scan', 'concurrent', numberOf(e))} style={{ width: 90 }} />
        </Field>
      </tbody></table>
    </div>
  );
}

function ContentSearch({ v, def, setIn }) {
  const { t } = useTranslation('admin');
  const k = (key) => `settings.searchTab.content.${key}`;
  const [tags, setTags] = useState((v.personal_tags || []).join(', '));
  const n = (key, lo, hi, width = 90, unit = null) => (
    <><input type="number" min={lo} max={hi} value={v[key] ?? ''} onChange={(e) => setIn('content_search', key, numberOf(e))} style={{ width }} />{unit && ` ${unit}`}</>
  );
  return (
    <div className="sub-panel">
      <h3>{t(k('title'))}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t(k('intro'))}</p>
      <table className="kv"><tbody>
        <Field label={t(k('maxDatasets'))} help={t(k('maxDatasetsHelp'))} def={def.max_datasets}>{n('max_datasets', 1, 5000)}</Field>
        <Field label={t(k('maxIndex'))} help={t(k('maxIndexHelp'))} def={`${def.max_index_mb} MB`}>{n('max_index_mb', 10, 1048576, 110, 'MB')}</Field>
        <Field label={t(k('concurrent'))} help={t(k('concurrentHelp'))} def={def.concurrent}>{n('concurrent', 1, 4)}</Field>
        <Field label={t(k('cpus'))} help={t(k('cpusHelp'))} def={def.cpus}>{n('cpus', 1, 64)}</Field>
        <Field label={t(k('check'))} help={t(k('checkHelp'))} def={t('settings.searchTab.minutes', { count: def.check_minutes })}>{n('check_minutes', 5, 1440, 90, t('settings.searchTab.min'))}</Field>
        <Field label={t(k('passage'))} help={t(k('passageHelp'))} def={t(k('chars'), { count: def.passage_chars })}>{n('passage_chars', 200, 10000, 100, t(k('charsUnit')))}</Field>
        <Field label={t(k('overlap'))} help={t(k('overlapHelp'))} def={t(k('chars'), { count: def.passage_overlap })}>{n('passage_overlap', 0, 2000, 100, t(k('charsUnit')))}</Field>
        <Field label={t(k('personal'))} help={t(k('personalHelp'))} def={(def.personal_tags || []).join(', ')}>
          <input value={tags} onChange={(e) => { setTags(e.target.value); setIn('content_search', 'personal_tags', e.target.value.split(',').map((x) => x.trim()).filter(Boolean)); }} style={{ width: '100%' }} />
        </Field>
      </tbody></table>
      <SearchableDatasets />
    </div>
  );
}

/** Every searchable dataset with its index size; turn one off (its index is dropped); look for outside changes now. */
function SearchableDatasets() {
  const { t } = useTranslation(['admin', 'common']);
  const { nameOf } = useAuth();
  const list = useAsync(() => api('/admin/search/content'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const k = (key) => `settings.searchTab.content.${key}`;
  const off = async (x) => {
    if (!(await dialog.confirm({ title: t(k('turnOff')), message: t(k('turnOffConfirm'), { name: x.name }), confirmLabel: t(k('turnOff')), danger: true }))) return;
    setError('');
    try { await api(`/admin/search/content/${encodeURIComponent(x.urn)}`, { method: 'DELETE' }); list.reload(); } catch (e) { setError(e.message); }
  };
  const check = async () => {
    setBusy(true);
    setError('');
    try { await api('/admin/search/content/check', { method: 'POST' }); list.reload(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const d = list.data;
  return (
    <>
      <div className="row section-head" style={{ marginTop: 14 }}>
        <h3 style={{ margin: 0 }}>{t(k('list'))}</h3>
        {d && <span className="small muted">{t(k('listSummary'), { count: d.datasets.length, max: d.limits.max_datasets, size: fmtBytes(d.total_bytes), running: d.running, queued: d.queued })}</span>}
        <span className="spacer" />
        <button className="small" onClick={() => list.reload()}>{t('common:actions.refresh')}</button>
        <button className="small" disabled={busy} onClick={check}>{busy ? t(k('checking')) : t(k('checkNow'))}</button>
      </div>
      {d?.check?.at && <p className="help">{t(k('lastCheck'), { time: fmtTime(d.check.at), checked: d.check.checked ?? 0, changed: d.check.changed?.length ?? d.check.changed ?? 0 })}</p>}
      {list.error && <p className="error small">{list.error.message}</p>}
      {error && <p className="error small">{error}</p>}
      {d && !d.datasets.length && <p className="muted small">{t(k('none'))}</p>}
      {d && d.datasets.length > 0 && (
        <DataTable id="admin-searchable" compact rows={d.datasets} rowKey={(x) => x.urn} searchPlaceholder={t(k('searchDatasets'))}
          filters={[
            { key: 'status', label: t(k('status')), options: optionsOf(d.datasets, (x) => x.status, (v) => t(k(`states.${v}`), { defaultValue: v })), test: (x, v) => x.status === v },
            { key: 'owner', label: t(k('owners')), options: optionsOf(d.datasets.flatMap((x) => (x.owners || []).map((o) => ({ o }))), (r) => r.o, nameOf), test: (x, v) => (x.owners || []).includes(v) },
          ]}
          columns={[
            { key: 'name', label: t(k('dataset')), render: (x) => <Link to={`/datasets/${x.urn}`}>{x.name}</Link> },
            { key: 'status', label: t(k('status')), render: (x) => (
              <><Badge s={x.status === 'ready' ? 'up' : x.status === 'failed' ? 'down' : 'warn'}>{t(k(`states.${x.status}`), { defaultValue: x.status })}</Badge>
                {x.run_id && <> <Link className="small" to={`/runs/${x.run_id}`}>{t(k('run'))}</Link></>}
                {x.error && <div className="error small">{String(x.error).slice(0, 200)}</div>}</>
            ) },
            { key: 'docs', label: t(k('docs')), className: 'num' },
            { key: 'bytes', label: t(k('size')), className: 'num', render: (x) => fmtBytes(x.bytes) },
            { key: 'last_indexed_at', label: t(k('lastIndexed')), render: (x) => (x.last_indexed_at ? fmtTime(x.last_indexed_at) : '—') },
            { key: 'owners', label: t(k('owners')), className: 'small', sort: (x) => (x.owners || []).map(nameOf).join(', '), search: (x) => (x.owners || []).map(nameOf).join(' '),
              render: (x) => (x.owners || []).map(nameOf).join(', ') || '—' },
            { key: 'actions', label: '', sortable: false, className: 'actions', render: (x) => <button className="small danger" onClick={() => off(x)}>{t(k('turnOff'))}</button> },
          ]} />
      )}
    </>
  );
}

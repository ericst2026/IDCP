import { useEffect, useRef, useState } from 'react';
import { api, downloadUri, enc, fmtBytes, fmtTime, uploadFile } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Link, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Badge, CloseButton, dialog, IconButton, Modal, useAsync } from '../components.jsx';
import { DataTable } from '../DataTable.jsx';
import { AddToCatalog } from './Datasets.jsx';
import FoundTables from '../FoundTables.jsx';

const MASK = '••••';
// labels and hints: storage.kinds.<kind>.label / .hint in the "data" translations
const KINDS = ['s3', 'posix'];
// descriptions: storage.tiers.<tier>
const TIERS = ['cold', 'warm', 'hot'];
const newBackend = (kind) => ({
  name: '', tier: kind === 's3' ? 'cold' : 'hot', kind, label: '',
  s3: { endpoint: '', bucket: '', access_key: '', secret_key: '', region: '' }, posix: { path: '' },
});

export const TIER_ORDER = ['cold', 'warm', 'hot'];
/** Backends grouped by tier, cold → warm → hot (other labels after them). */
function byTier(list) {
  const groups = {};
  for (const b of list || []) (groups[b.tier || 'other'] ||= []).push(b);
  return Object.entries(groups).sort(([a], [b]) => ((TIER_ORDER.indexOf(a) + 1) || 99) - ((TIER_ORDER.indexOf(b) + 1) || 99));
}

/** Space used, from the background measurement: used (+ when approximate), files, and free of total for a disk. */
export function UsageCell({ u }) {
  const { t } = useTranslation('data');
  if (!u) return <span className="muted">{t('storage.usage.notMeasured')}</span>;
  const plus = u.approximate ? '+' : '';
  const disk = u.disk && !u.disk.error ? u.disk : null;
  return (
    <span title={t(u.approximate ? 'storage.usage.measuredApprox' : 'storage.usage.measured', { time: fmtTime(u.measured_at) })}>
      <Trans t={t} i18nKey="storage.usage.used" values={{ size: `${fmtBytes(u.bytes)}${plus}` }} components={{ b: <b /> }} />
      <div className="muted">{t('storage.usage.files', { count: u.files, files: u.files.toLocaleString(), plus })}</div>
      {disk && <div className="muted">{t('storage.usage.diskFree', { free: fmtBytes(disk.free), total: fmtBytes(disk.total) })}</div>}
    </span>
  );
}

/** The last 24 h of health checks as a sparkline: latency over time, red marks where it was down. */
export function LatencySpark({ name, version }) {
  const { t } = useTranslation('data');
  const m = useAsync(() => api(`/storage/${enc(name)}/metrics`, { query: { hours: 24 } }), [name, version]);
  const pts = m.data || [];
  if (!pts.length) return <span className="small muted">{m.loading ? '' : t('storage.spark.none')}</span>;
  const W = 120, H = 26;
  const t0 = new Date(pts[0].at).getTime(), t1 = Math.max(new Date(pts[pts.length - 1].at).getTime(), t0 + 1);
  const up = pts.filter((p) => p.latency_ms != null);
  const max = Math.max(1, ...up.map((p) => p.latency_ms));
  const x = (p) => ((new Date(p.at).getTime() - t0) / (t1 - t0)) * (W - 4) + 2;
  const y = (p) => H - 2 - (p.latency_ms / max) * (H - 4);
  const sorted = up.map((p) => p.latency_ms).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const downs = pts.filter((p) => p.state !== 'up');
  const tip = t('storage.spark.tip', { details: [
    t('storage.spark.checks', { count: pts.length }),
    median != null && t('storage.spark.latency', { median, max }),
    downs.length > 0 && t('storage.spark.down', { count: downs.length }),
  ].filter(Boolean).join(t('storage.spark.separator')) });
  return (
    <svg width={W} height={H} className="spark" role="img" aria-label={tip}>
      <title>{tip}</title>
      {up.length > 1 && <polyline points={up.map((p) => `${x(p)},${y(p)}`).join(' ')} />}
      {up.length === 1 && <circle cx={x(up[0])} cy={y(up[0])} r="2" />}
      {downs.map((p) => <line key={p.at} className="down" x1={x(p)} x2={x(p)} y1="2" y2={H - 2} />)}
    </svg>
  );
}

/** Files dropped on the browser: [{file, rel}], folders walked (rel keeps the folder names). */
export async function droppedFiles(dt) {
  const out = [];
  const walk = (entry, prefix) => new Promise((done) => {
    if (entry.isFile) entry.file((f) => { out.push({ file: f, rel: prefix + f.name }); done(); }, () => done());
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      const read = () => reader.readEntries(async (batch) => {
        if (batch.length) { all.push(...batch); read(); return; }
        for (const e of all) await walk(e, `${prefix}${entry.name}/`);
        done();
      }, () => done());
      read();
    } else done();
  });
  const entries = [...(dt.items || [])].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...(dt.files || [])].map((f) => ({ file: f, rel: f.name }));
  for (const e of entries) await walk(e, '');
  return out;
}

/**
 * Upload [{file, rel}] into `folder` with PUT `url`?path=..., one file after another; asks before replacing a file.
 * Progress goes to setUpload({done, total, pct, name}); returns an error message, or '' when all went well.
 */
export async function uploadList(list, { url, folder, t, setUpload }) {
  let error = '';
  setUpload({ done: 0, total: list.length, pct: 0, name: '' });
  for (const [i, { file, rel }] of list.entries()) {
    const path = [folder, rel].filter(Boolean).join('/');
    const send = (replace) => uploadFile(url, file, { query: { path, replace: replace ? 1 : undefined },
      onProgress: (pct) => setUpload((u) => ({ ...u, pct, name: rel })) });
    try {
      try {
        await send(false);
      } catch (e) {
        if (e.details?.code !== 'file.exists') throw e;
        const ok = await dialog.confirm({ title: t('storage.upload.existsTitle'), message: t('storage.upload.exists', { name: rel }), confirmLabel: t('storage.upload.replace') });
        if (!ok) continue;
        await send(true);
      }
    } catch (e) {
      error = `${rel}: ${e.message}`;
      break;
    } finally {
      setUpload((u) => (u ? { ...u, done: i + 1, pct: 0 } : u));
    }
  }
  setUpload(null);
  return error;
}

/** The progress banner of an upload in progress. */
export function UploadProgress({ upload }) {
  const { t } = useTranslation('data');
  if (!upload) return null;
  return (
    <div className="banner">
      {t('storage.upload.progress', { done: upload.done, total: upload.total, name: upload.name, pct: upload.pct })}
      <div className="progress"><div style={{ width: `${Math.round(((upload.done + upload.pct / 100) / upload.total) * 100)}%` }} /></div>
    </div>
  );
}

export default function Storage() {
  const { t } = useTranslation('data');
  const backends = useAsync(() => api('/storage'));
  const { can, options } = useAuth();
  const [pickKind, setPickKind] = useState(false);
  const [edit, setEdit] = useState(null); // {doc, isNew}
  const [health, setHealth] = useState({});
  const [browse, setBrowse] = useState(null);
  const [selected, setSelected] = useState(null); // backend shown in the detail panel
  // a link to a backend's found folders (search results): ?backend=<name>&tab=tables&find=<folder>
  const [params] = useSearchParams();
  useEffect(() => { if (params.get('backend')) setSelected(params.get('backend')); }, [params]);
  // a link to a folder (run page: an item's folder): ?browse=<backend>&prefix=<folder>
  useEffect(() => { if (params.get('browse')) openBrowse(params.get('browse'), params.get('prefix') || ''); }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const [downloading, setDownloading] = useState(null);
  const [browseError, setBrowseError] = useState('');
  const [upload, setUpload] = useState(null); // {done, total, pct, name} while uploading
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const folderInput = useRef(null);

  /** Upload [{file, rel}] into the folder being browsed, one file after another (asks before replacing a file). */
  const uploadAll = async (list) => {
    if (!list.length || !browse) return;
    const { name, prefix } = browse;
    setBrowseError('');
    setBrowseError(await uploadList(list, { url: `/storage/${enc(name)}/files`, folder: prefix, t, setUpload }));
    await openBrowse(name, prefix);
  };
  const pickFiles = (e) => { uploadAll([...e.target.files].map((f) => ({ file: f, rel: f.webkitRelativePath || f.name }))); e.target.value = ''; };
  const dropFiles = async (e) => {
    e.preventDefault();
    setDragging(false);
    if (!can('engineer') || upload) return;
    uploadAll(await droppedFiles(e.dataTransfer));
  };
  // the backend leaves IDCP, its files stay; the server refuses while runs, backups or flows depend on it
  const removeBackend = async (name) => {
    if (!(await dialog.confirm({ title: t('storage.backends.actions.deleteTitle'), danger: true, confirmLabel: t('storage.backends.actions.delete'), message: t('storage.backends.actions.deleteMessage', { name }) }))) return;
    try {
      await api(`/storage/${enc(name)}`, { method: 'DELETE' });
      if (selected === name) setSelected(null);
      backends.reload();
    } catch (e) {
      await dialog.alert({ title: t('storage.backends.actions.deleteTitle'), message: e.message });
    }
  };
  const newFolder = async () => {
    const folder = await dialog.prompt({ title: t('storage.upload.newFolderTitle'), message: t('storage.upload.newFolderHelp'), confirmLabel: t('storage.upload.create') });
    if (!folder || !String(folder).trim()) return;
    const path = [browse.prefix, String(folder).trim().replace(/^\/+|\/+$/g, '')].filter(Boolean).join('/');
    try {
      await api(`/storage/${enc(browse.name)}/folders`, { method: 'POST', body: { path } });
      await openBrowse(browse.name, path);
    } catch (e) {
      setBrowseError(e.message);
    }
  };
  const removeFolder = async (d) => {
    const path = d.uri.split('/').slice(3).join('/').replace(/\/+$/, '');
    if (!(await dialog.confirm({ title: t('storage.upload.deleteFolderTitle'), message: t('storage.upload.deleteFolderConfirm', { name: `${path}/` }), danger: true, confirmLabel: t('storage.upload.delete') }))) return;
    try {
      const r = await api(`/storage/${enc(browse.name)}/folders`, { method: 'DELETE', query: { path } });
      await openBrowse(browse.name, browse.prefix);
      await dialog.alert({ message: t('storage.upload.folderDeleted', { name: `${path}/`, files: r.files, size: fmtBytes(r.bytes) }) });
    } catch (e) {
      setBrowseError(e.message);
    }
  };
  const removeFile = async (f) => {
    if (!(await dialog.confirm({ title: t('storage.upload.deleteTitle'), message: t('storage.upload.deleteConfirm', { name: f.rel }), danger: true, confirmLabel: t('storage.upload.delete') }))) return;
    try {
      await api(`/storage/${enc(browse.name)}/files`, { method: 'DELETE', query: { path: f.uri.split('/').slice(3).join('/') } });
      await openBrowse(browse.name, browse.prefix);
    } catch (e) {
      setBrowseError(e.message);
    }
  };

  const check = async (name) => setHealth({ ...health, [name]: await api(`/storage/${enc(name)}/check`, { method: 'POST' }) });
  const openBrowse = async (name, prefix = '') => {
    setBrowseError('');
    try {
      setBrowse({ name, prefix, ...(await api(`/storage/${enc(name)}/browse`, { query: { prefix } })) });
    } catch (e) {
      // inside the open dialog the error shows there; a failed first look has no dialog yet
      if (browse) setBrowseError(e.message);
      else await dialog.alert({ message: e.message });
    }
  };
  const download = async (uri) => {
    setDownloading(uri);
    setBrowseError('');
    try {
      await downloadUri(uri);
    } catch (e) {
      setBrowseError(e.message);
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div>
      <div className="row"><h1>{t('storage.title')}</h1></div>
      <p className="muted">
        <Trans t={t} i18nKey="storage.intro" components={{ b: <b /> }} />
      </p>
      <div className="row"><h2>{t('storage.backends.title')}</h2><span className="spacer" />{can('admin') && <button onClick={() => setPickKind(true)}>{t('storage.backends.add')}</button>}</div>
      <table>
        <thead><tr><th>{t('common:columns.name')}</th><th>{t('common:columns.kind')}</th><th>{t('storage.backends.columns.location')}</th><th>{t('storage.backends.columns.health')}</th><th>{t('storage.backends.columns.latency')}</th><th className="num">{t('storage.backends.columns.usage')}</th><th>{t('common:columns.updated')}</th><th /></tr></thead>
        <tbody>
          {byTier(backends.data).flatMap(([tier, list]) => [
            <tr key={`tier-${tier}`} className="group-row"><td colSpan={8}><Badge s={tier} /> <span className="small muted">{TIERS.includes(tier) ? `${t(`storage.tiers.${tier}`)} · ` : ' · '}{t('storage.backends.count', { count: list.length })}</span></td></tr>,
            ...list.map((b) => {
            const h = health[b.name] || b.health;
            return (
              <tr key={b.name} className={selected === b.name ? 'selected' : ''} style={{ cursor: 'pointer' }} onClick={() => setSelected(b.name)}>
                <td>{b.name}{b.name === options.default_work_storage && <> <span className="badge c-blue" title={t('storage.details.usedFor.defaultWork')}>{t('storage.backends.defaultWork')}</span></>}<div className="small muted prewrap">{b.label}</div></td>
                <td>{KINDS.includes(b.kind) ? t(`storage.kinds.${b.kind}.label`) : b.kind}</td>
                <td className="mono small">{b.kind === 's3' ? `${b.s3?.endpoint} / ${b.s3?.bucket}` : b.posix?.path}</td>
                <td className="nowrap">{h && <Badge s={h.state} />} <span className="small muted">{h?.latency_ms != null && `${h.latency_ms} ms`}</span></td>
                <td><LatencySpark name={b.name} version={h?.checked_at} /></td>
                <td className="num small"><UsageCell u={b.usage} /></td>
                <td className="small muted">{fmtTime(b.updated_at || b.created_at)}</td>
                <td className="actions" onClick={(e) => e.stopPropagation()}><div className="icon-row">
                  <IconButton icon="test" label={t('storage.backends.actions.check')} tip={t('storage.backends.actions.checkTip')} onClick={() => check(b.name)} />
                  <IconButton icon="explore" label={t('storage.backends.actions.browse')} tip={t('storage.backends.actions.browseTip')} onClick={() => openBrowse(b.name)} />
                  {can('admin') && <IconButton icon="edit" label={t('storage.backends.actions.edit')} tip={t('storage.backends.actions.editTip')} onClick={() => setEdit({ doc: structuredClone(b), isNew: false })} />}
                  {can('admin') && <IconButton icon="trash" danger label={t('storage.backends.actions.delete')} tip={t('storage.backends.actions.deleteTip')} onClick={() => removeBackend(b.name)} />}
                </div></td>
              </tr>
            );
          }),
          ])}
        </tbody>
      </table>

      {selected && <BackendDetails key={selected} name={selected} onClose={() => setSelected(null)} onBrowse={openBrowse}
        find={params.get('backend') === selected ? params.get('find') || '' : ''} tablesFirst={params.get('backend') === selected && params.get('tab') === 'tables'} />}

      {pickKind && (
        <Modal narrow title={t('storage.pickKind.title')} onClose={() => setPickKind(false)}>
          <div className="gallery two">
            {KINDS.map((k) => (
              <button key={k} className="conn-card" onClick={() => { setPickKind(false); setEdit({ doc: newBackend(k), isNew: true }); }}>
                <strong>{t(`storage.kinds.${k}.label`)}</strong>
                <div className="small muted">{t(`storage.kinds.${k}.hint`)}</div>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {edit && (
        <BackendForm initial={edit.doc} isNew={edit.isNew} onClose={() => setEdit(null)}
          onBack={edit.isNew ? () => { setEdit(null); setPickKind(true); } : null}
          onSaved={() => { setEdit(null); backends.reload(); }} />
      )}

      {browse && (
        <Modal title={t('storage.browse.title', { name: browse.name, prefix: browse.prefix })} onClose={() => setBrowse(null)}>
          <div className={dragging ? 'drop-zone on' : 'drop-zone'} onDragOver={(e) => { if (can('engineer')) { e.preventDefault(); setDragging(true); } }}
            onDragLeave={() => setDragging(false)} onDrop={dropFiles}>
          <input ref={fileInput} type="file" multiple hidden onChange={pickFiles} />
          <input ref={folderInput} type="file" webkitdirectory="" directory="" hidden onChange={pickFiles} />
          <UploadProgress upload={upload} />
          {can('engineer') && !upload && <p className="small muted">{t('storage.upload.dropHint')}</p>}
          {browseError && <p className="error">{browseError}</p>}
          {browse.truncated && <p className="small muted">{t('storage.browse.truncated', { count: browse.dirs.length + browse.files.length })}</p>}
          <DataTable id="storage-browse" key={`${browse.name}:${browse.prefix}`} rowKey={(e) => e.uri} empty={t('storage.browse.empty')} searchPlaceholder={t('storage.browse.search')}
            toolbar={<>
              {browse.prefix && <IconButton icon="up" side="bottom" label={t('storage.browse.up')} tip={t('storage.browse.up')} onClick={() => openBrowse(browse.name, browse.prefix.split('/').slice(0, -1).join('/'))} />}
              {can('engineer') && <IconButton icon="upload" side="bottom" label={t('storage.upload.files')} tip={t('storage.upload.filesTip')} disabled={Boolean(upload)} onClick={() => fileInput.current?.click()} />}
              {can('engineer') && <IconButton icon="publish" side="bottom" label={t('storage.upload.folder')} tip={t('storage.upload.folderTip')} disabled={Boolean(upload)} onClick={() => folderInput.current?.click()} />}
              {can('engineer') && <IconButton icon="newfolder" side="bottom" label={t('storage.upload.newFolder')} tip={t('storage.upload.newFolderTip')} onClick={newFolder} />}
              <AddToCatalog kind="folder" system={browse.name} path={browse.prefix} />
            </>}
            rows={[
              ...browse.dirs.map((d) => ({ uri: d, dir: true, name: d.split('/').slice(3).join('/').split('/').pop() })),
              ...browse.files.map((f) => ({ ...f, name: f.rel })),
            ]}
            onRowClick={(e) => e.dir && openBrowse(browse.name, e.uri.split('/').slice(3).join('/'))}
            columns={[
              { key: 'name', label: t('storage.browse.columns.name'), className: 'mono small', sort: (e) => `${e.dir ? 0 : 1}${e.name}`, render: (e) => (e.dir ? `📁 ${e.name}/` : e.name) },
              { key: 'size', label: t('storage.browse.columns.size'), className: 'small muted num', render: (e) => (e.dir ? '' : fmtBytes(e.size)) },
              { key: 'modified', label: t('storage.browse.columns.modified'), className: 'small muted', render: (e) => (e.modified ? fmtTime(e.modified) : '') },
              { key: 'dl', label: '', sortable: false, className: 'actions', render: (e) => (e.dir ? (
                can('admin') && <IconButton icon="trash" danger label={t('storage.upload.deleteFolder')} tip={t('storage.upload.deleteFolderTip')} onClick={(ev) => { ev.stopPropagation(); removeFolder(e); }} />
              ) : (
                <>
                  <IconButton icon="download" label={t('storage.browse.download')} tip={downloading === e.uri ? t('storage.browse.downloading') : t('storage.browse.downloadTip')} disabled={downloading === e.uri} onClick={(ev) => { ev.stopPropagation(); download(e.uri); }} />
                  {can('admin') && <IconButton icon="trash" danger label={t('storage.upload.delete')} tip={t('storage.upload.deleteTip')} onClick={(ev) => { ev.stopPropagation(); removeFile(e); }} />}
                </>
              )) },
            ]}
            filters={[{ key: 'type', label: t('storage.browse.filters.type'), options: [{ value: 'dir', label: t('storage.browse.filters.folders') }, { value: 'file', label: t('storage.browse.filters.files') }], test: (e, v) => (v === 'dir') === Boolean(e.dir) }]} />
          </div>
        </Modal>
      )}
    </div>
  );
}

function BackendForm({ initial, isNew, onClose, onBack, onSaved }) {
  const { t } = useTranslation('data');
  const { can } = useAuth();
  const [doc, setDoc] = useState(initial);
  const [error, setError] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [health, setHealth] = useState(null);
  const kindLabel = t(`storage.kinds.${doc.kind}.label`);
  const set = (k, v) => setDoc((d) => ({ ...d, [k]: v }));
  const setS3 = (k, v) => setDoc((d) => ({ ...d, s3: { ...d.s3, [k]: v } }));

  const reveal = async () => {
    const r = await api(`/storage/${enc(initial.name)}/reveal`);
    setS3('secret_key', r.s3.secret_key);
    setShowSecret(true);
  };
  const save = async () => {
    setError('');
    try {
      await api(isNew ? '/storage' : `/storage/${enc(initial.name)}`, { method: isNew ? 'POST' : 'PUT', body: doc });
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  const check = async () => setHealth(await api(`/storage/${enc(initial.name)}/check`, { method: 'POST' }).catch((e) => ({ state: 'down', error: e.message })));

  return (
    <Modal medium keepOpen title={t(isNew ? 'storage.form.titleNew' : 'storage.form.titleEdit', { kind: kindLabel })} onClose={onClose}
      footer={(
        <>
          {!isNew && <button onClick={check}>{t('storage.form.checkSaved')}</button>}
          <span className="spacer" />
          <button onClick={onClose}>{t('storage.form.cancel')}</button>
          <button className="primary" onClick={save}>{t('storage.form.save')}</button>
        </>
      )}>
      <div className="ds-form">
        <div className="ds-head">
          <div className="small muted">{t(`storage.kinds.${doc.kind}.hint`)}</div>
          {onBack && <button className="small" onClick={onBack}>{t('storage.form.changeKind')}</button>}
        </div>
        <fieldset className="section">
          <legend>{t('storage.form.general')}</legend>
          <label className="field">{t('storage.form.name')}<input value={doc.name} disabled={!isNew} title={t('storage.form.nameTip')} onChange={(e) => set('name', e.target.value)} /></label>
          <label className="field">{t('storage.form.description')}<textarea rows={2} value={doc.label || ''} onChange={(e) => set('label', e.target.value)} /></label>
          <div className="field-label small muted">{t('storage.form.tier')}</div>
          <div className="seg">
            {TIERS.map((x) => <button key={x} className={doc.tier === x ? 'on' : ''} onClick={() => set('tier', x)}>{x}</button>)}
          </div>
          <p className="small muted">{TIERS.includes(doc.tier) ? t(`storage.tiers.${doc.tier}`) : ''}</p>
        </fieldset>
        {doc.kind === 's3' ? (
          <>
            <fieldset className="section">
              <legend>{t('storage.form.location')}</legend>
              <label className="field">{t('storage.form.endpoint')}<input placeholder={t('storage.form.endpointPlaceholder')} value={doc.s3?.endpoint || ''} onChange={(e) => setS3('endpoint', e.target.value)} /></label>
              <label className="field"><span className="flabel">{t('storage.form.bucket')}<span className="req"> *</span></span><input value={doc.s3?.bucket || ''} onChange={(e) => setS3('bucket', e.target.value)} /></label>
              <label className="field">{t('storage.form.region')}<input value={doc.s3?.region || ''} onChange={(e) => setS3('region', e.target.value)} /></label>
            </fieldset>
            <fieldset className="section">
              <legend>{t('storage.form.credentials')}</legend>
              <label className="field">{t('storage.form.accessKey')}<input value={doc.s3?.access_key || ''} onChange={(e) => setS3('access_key', e.target.value)} /></label>
              <label className="field">{t('storage.form.secretKey')}
                <div className="row secret-row">
                  <input type={showSecret ? 'text' : 'password'} value={doc.s3?.secret_key || ''} onFocus={(e) => doc.s3?.secret_key === MASK && e.target.select()} onChange={(e) => setS3('secret_key', e.target.value)} />
                  {doc.s3?.secret_key === MASK && !isNew && can('admin') && <button className="small" onClick={(e) => { e.preventDefault(); reveal(); }} title={t('storage.form.revealTip')}>{t('storage.form.show')}</button>}
                  {doc.s3?.secret_key && doc.s3.secret_key !== MASK && <button className="small" onClick={(e) => { e.preventDefault(); setShowSecret(!showSecret); }}>{showSecret ? t('storage.form.hide') : t('storage.form.show')}</button>}
                </div>
                {doc.s3?.secret_key === MASK && <span className="help">{t('storage.form.secretSaved')}</span>}
              </label>
            </fieldset>
          </>
        ) : (
          <fieldset className="section">
            <legend>{t('storage.form.location')}</legend>
            <label className="field"><span className="flabel">{t('storage.form.mountPath')}<span className="req"> *</span></span>
              <input placeholder="/data/hot" value={doc.posix?.path || ''} onChange={(e) => set('posix', { path: e.target.value })} />
              <span className="help">{t('storage.form.mountPathHelp')}</span>
            </label>
          </fieldset>
        )}
        {health && <div className={`inline-result ${health.state === 'up' ? 'ok' : 'bad'}`}><Badge s={health.state} /> {health.state === 'up' ? `${health.latency_ms} ms` : health.error}</div>}
        {error && <p className="error">{error}</p>}
      </div>
    </Modal>
  );
}

const useText = (u) => (typeof u === 'string' ? u : u.text);
const SHOWN_STEPS = 6;

/** A flow's steps that read or write the backend, one line per operator (and how it names the backend): the
 * operator, how many steps, how they name it, then the step names (the first few; all of them in the tooltip). */
function stepUses(t, uses) {
  const groups = new Map();
  for (const u of uses) {
    const key = `${u.operator}|${u.output}|${u.params.join(',')}`;
    if (!groups.has(key)) groups.set(key, { ...u, steps: [] });
    groups.get(key).steps.push(u.step);
  }
  return [...groups.entries()].map(([key, g]) => {
    const how = [g.output && t('storage.details.usedFor.outputFolder'), g.params.length && t('storage.details.usedFor.viaParams', { params: g.params.join(', ') })].filter(Boolean).join(' · ');
    const head = t('storage.details.usedFor.stepGroup', { count: g.steps.length, operator: g.operator });
    const more = g.steps.length - SHOWN_STEPS;
    return {
      key, text: `${head} ${how} ${g.steps.join(' ')}`,
      node: (
        <span title={g.steps.join(', ')}>
          <b>{head}</b>{how && <span className="muted"> · {how}</span>}: {g.steps.slice(0, SHOWN_STEPS).join(', ')}
          {more > 0 && <span className="muted"> {t('storage.details.usedFor.more', { count: more })}</span>}
        </span>
      ),
    };
  });
}

/** The flows on a backend, one row each: what they use it for (from their settings) and the run files they left here. */
const flowColumns = (t) => [
  { key: 'flow', label: t('storage.details.usedFor.flow'), className: 'nowrap', sort: (f) => f.flow_name || '', search: (f) => f.flow_name || t('storage.details.usedFor.platform'),
    render: (f) => (f.flow_id ? <Link to={`/flows/${f.flow_id}`}>{f.flow_name}</Link> : <b>{t('storage.details.usedFor.platform')}</b>) },
  { key: 'use', label: t('storage.details.usedFor.use'), className: 'small', sort: (f) => f.uses.map(useText).join(' '), search: (f) => f.uses.map(useText).join(' '),
    render: (f) => (f.uses.length ? f.uses.map((u) => <div key={u.key || u}>{u.node || u}</div>) : <span className="muted">{t('storage.details.flows.oldRunsOnly')}</span>) },
  { key: 'runs', label: t('storage.details.flows.runs'), className: 'num', sort: (f) => f.runs ?? -1, render: (f) => f.runs ?? '' },
  { key: 'bytes', label: t('storage.details.flows.size'), className: 'num', sort: (f) => f.bytes ?? -1, render: (f) => (f.bytes != null ? fmtBytes(f.bytes) : '') },
  { key: 'largest', label: t('storage.details.flows.largest'), className: 'small nowrap', sort: (f) => f.largest?.bytes || 0, search: (f) => f.largest?.run_id || '',
    render: (f) => f.largest && <><Link to={`/runs/${f.largest.run_id}`}>{f.largest.run_id}</Link> · {fmtBytes(f.largest.bytes)}</> },
];

/** One backend in detail: settings, role, disk space, run files on it, and (on demand) everything stored on it. */
function BackendDetails({ name, onClose, onBrowse, find = '', tablesFirst = false }) {
  const { t } = useTranslation('data');
  const tablesRef = useRef(null);
  useEffect(() => { if (tablesFirst) setTimeout(() => tablesRef.current?.scrollIntoView({ behavior: 'smooth' }), 300); }, [tablesFirst]);
  const { can } = useAuth();
  const d = useAsync(() => api(`/storage/${enc(name)}/details`), [name]);
  const [all, setAll] = useState(null); // whole-backend measurement made here (else the stored background one)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const measure = async () => {
    setBusy(true); setErr('');
    try { setAll(await api(`/storage/${enc(name)}/measure`)); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!d.data) return <div className="card">{d.error ? <span className="error">{d.error.message}</span> : t('storage.details.loading')}</div>;
  const { backend: b, disk, runs, work_flows: workFlows, step_flows: stepFlows } = d.data;
  const usage = all || b.usage;
  const h = b.health;
  // what uses this storage, one row each: the platform default, flows' work storage, steps reading or writing it
  // one row per flow: what its settings use this storage for, and the run files it left here (a flow can have only one of the two)
  const byFlow = new Map();
  const flowRow = (f) => {
    if (!byFlow.has(f.flow_id)) byFlow.set(f.flow_id, { key: f.flow_id, flow_id: f.flow_id, flow_name: f.flow_name, uses: [] });
    return byFlow.get(f.flow_id);
  };
  workFlows.forEach((f) => flowRow(f).uses.push(t('storage.details.usedFor.flowWork')));
  stepFlows.forEach((f) => flowRow(f).uses.push(...(f.uses ? stepUses(t, f.uses) : [t('storage.details.usedFor.steps', { steps: f.steps.join(', ') })])));
  runs.flows.forEach((f) => Object.assign(flowRow(f), { runs: f.runs, bytes: f.bytes, largest: f.largest }));
  const flows = [
    ...(d.data.default_work_storage ? [{ key: 'default', uses: [t('storage.details.usedFor.defaultWork')] }] : []),
    ...byFlow.values(),
  ];
  const pct = disk && !disk.error && disk.total ? Math.round((disk.used / disk.total) * 100) : null;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="row">
        <h2 style={{ margin: 0 }}>{b.name}</h2>
        <Badge s={b.tier} />
        <span className="muted">{b.kind === 's3' ? 'S3 / MinIO' : t('storage.details.posixFolder')}</span>
        <span className="spacer" />
        <IconButton icon="explore" side="bottom" label={t('storage.backends.actions.browse')} tip={t('storage.backends.actions.browseTip')} onClick={() => onBrowse(b.name)} />
        <CloseButton onClick={onClose} />
      </div>
      {b.label && <p className="small muted">{b.label}</p>}
      {/* the two short summaries side by side; the tables below take the whole width, so nothing hangs at another height */}
      <div className="grid2">
        <div>
          <div className="row section-head"><h3>{t('storage.details.settings.title')}</h3></div>
          <table><tbody>
            {b.kind === 's3'
              ? <><tr><td className="muted">{t('storage.details.settings.endpoint')}</td><td className="mono small">{b.s3?.endpoint}</td></tr>
                  <tr><td className="muted">{t('storage.details.settings.bucket')}</td><td className="mono small">{b.s3?.bucket}</td></tr>
                  <tr><td className="muted">{t('storage.details.settings.region')}</td><td className="mono small">{b.s3?.region || '—'}</td></tr></>
              : <tr><td className="muted">{t('storage.details.settings.path')}</td><td className="mono small">{b.posix?.path}</td></tr>}
            <tr><td className="muted">{t('storage.details.settings.health')}</td><td>{h ? <><Badge s={h.state} /> <span className="small muted">{h.latency_ms != null && `${h.latency_ms} ms`}{h.checked_at && ` · ${fmtTime(h.checked_at)}`}</span>{h.error && <div className="small error">{h.error}</div>}</> : <span className="muted small">{t('storage.details.settings.notChecked')}</span>}</td></tr>
          </tbody></table>
        </div>
        <div>
          <div className="row section-head">
            <h3>{t('storage.details.space.title')}</h3>
            <span className="spacer" />
            {can('admin') && <button className="small" disabled={busy} onClick={measure}>{busy ? t('storage.details.all.measuring') : usage ? t('storage.details.all.measureAgain') : t('storage.details.all.measureNow')}</button>}
          </div>
          <table><tbody>
            <tr><td className="muted">{t('storage.details.space.capacity')}</td><td className="small">
              {disk && !disk.error && <>
                <Trans t={t} i18nKey="storage.details.space.disk" values={{ used: fmtBytes(disk.used), total: fmtBytes(disk.total), free: fmtBytes(disk.free) }} components={{ b: <b /> }} />
                <div className="bar"><div style={{ width: `${pct}%`, background: pct > 90 ? 'var(--danger)' : pct > 75 ? 'var(--warn)' : 'var(--accent)' }} /></div>
              </>}
              {disk?.error && <span className="muted">{t('storage.details.space.diskError', { error: disk.error })}</span>}
              {!disk && <span className="muted">{t('storage.details.space.objectStorage')}</span>}
            </td></tr>
            <tr><td className="muted">{t('storage.details.all.title')}</td><td className="small">
              {usage
                ? <><Trans t={t} i18nKey={all ? 'storage.details.all.summary' : 'storage.details.all.summaryBackground'} components={{ b: <b /> }} count={usage.files}
                    values={{ size: `${fmtBytes(usage.bytes)}${usage.approximate ? '+' : ''}`, files: `${usage.files.toLocaleString()}${usage.approximate ? '+' : ''}`, time: fmtTime(usage.measured_at) }} />
                  {usage.approximate ? t('storage.details.all.lowerBound') : ''}</>
                : <span className="muted">{t(can('admin') ? 'storage.details.space.notMeasured' : 'storage.details.all.adminsOnly')}</span>}
              {err && <div className="error">{err}</div>}
            </td></tr>
            <tr><td className="muted">{t('storage.details.space.runFilesLabel')}</td><td className="small">
              <Trans t={t} i18nKey="storage.details.space.runFiles" components={{ b: <b /> }}
                values={{ size: fmtBytes(runs.bytes), files: t('storage.details.space.fileCount', { count: runs.files }), runs: t('storage.details.space.runCount', { count: runs.measured }) }} />
              {runs.files_deleted ? t('storage.details.space.runsDeleted', { count: runs.files_deleted }) : ''}
              {runs.total - runs.measured - runs.files_deleted > 0 ? t('storage.details.space.runsNotMeasured', { count: runs.total - runs.measured - runs.files_deleted }) : ''}
            </td></tr>
          </tbody></table>
        </div>
      </div>

      <h3>{t('storage.details.flows.title')}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>{t('storage.details.flows.help')}</p>
      <DataTable id="storage-flows" compact rowKey={(f) => f.key} rows={flows} defaultSort={{ key: 'bytes', dir: -1 }} columns={flowColumns(t)} empty={t('storage.details.usedFor.empty')} />

      {/* every folder: its measured size (top-level folders) and what the last scan found in it, files and columns (FoundTables.jsx) */}
      <h3 ref={tablesRef}>{t('storage.details.tables.title')}</h3>
      <FoundTables type="storage" name={b.name} find={find} onBrowse={onBrowse} measured={usage} />
    </div>
  );
}

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Modal } from '../components.jsx';

/** Operators → Import NeMo Curator (admins): a Curator source zip → the next version of the curator_text package.
 *  Check first (the server reads the zip and says what would change), then import. */
export default function CuratorImport({ onClose, onDone }) {
  const { t } = useTranslation('library');
  const [file, setFile] = useState(null);
  const [allowOlder, setAllowOlder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [created, setCreated] = useState(null);

  const send = async (dryRun) => {
    const form = new FormData();
    form.append('file', file);
    form.append('dry_run', dryRun ? '1' : '0');
    form.append('allow_older', allowOlder ? 'true' : 'false');
    setBusy(true);
    setError('');
    try {
      const r = await api('/operators/import-curator', { method: 'POST', form });
      setReport(r.report);
      if (!dryRun) {
        setCreated(r.created);
        onDone?.();
      }
    } catch (e) {
      setError(e.message);
      if (dryRun) setReport(null);
    } finally {
      setBusy(false);
    }
  };

  const pick = (f) => {
    setFile(f || null);
    setReport(null);
    setCreated(null);
    setError('');
  };
  const d = report?.diff || {};
  const unavailable = [...(report?.filters || []), ...(report?.modifiers || [])].filter((c) => !c.available);
  const names = (list) => list.map((c) => c.name).join(', ');

  return (
    <Modal medium title={t('curatorImport.title')} onClose={onClose}
      footer={(
        <>
          <button onClick={onClose}>{created ? t('curatorImport.close') : t('curatorImport.cancel')}</button>
          {!created && (
            <>
              <button disabled={!file || busy} onClick={() => send(true)}>{busy && !report ? t('curatorImport.checking') : t('curatorImport.check')}</button>
              <button className="primary" disabled={!report || busy} onClick={() => send(false)}>
                {busy && report ? t('curatorImport.importing') : (report ? t('curatorImport.import', { version: report.version }) : t('curatorImport.importPlain'))}
              </button>
            </>
          )}
        </>
      )}>
      <p className="muted">{t('curatorImport.intro')}</p>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
        <input type="file" accept=".zip" onChange={(e) => pick(e.target.files[0])} disabled={busy || Boolean(created)} />
        <label className="small"><input type="checkbox" checked={allowOlder} onChange={(e) => { setAllowOlder(e.target.checked); setReport(null); }} disabled={busy || Boolean(created)} /> {t('curatorImport.allowOlder')}</label>
      </div>
      {error && <div className="banner bad" style={{ marginTop: 12 }}>{error}</div>}
      {created && (
        <div className="banner" style={{ marginTop: 12 }}>
          {t('curatorImport.done', { list: created.map((c) => `${c.name}@${c.version}`).join(', ') })}{' '}
          <Link to="/operators/curator_text_filter" onClick={onClose}>{t('curatorImport.open')}</Link>
        </div>
      )}
      {report && (
        <div style={{ marginTop: 12 }}>
          <table className="kv">
            <tbody>
              <tr><td>{t('curatorImport.curator')}</td><td><b>{report.curator_version}</b>{report.previous_curator && <span className="muted"> ({t('curatorImport.previousCurator', { version: report.previous_curator })})</span>}</td></tr>
              <tr><td>{t('curatorImport.version')}</td><td><b>curator_text {report.version}</b>{report.previous_version && <span className="muted"> ({t('curatorImport.previousVersion', { version: report.previous_version })})</span>}</td></tr>
              <tr><td>{t('curatorImport.found')}</td><td>{t('curatorImport.counts', { filters: report.filters.length, modifiers: report.modifiers.length })}</td></tr>
              {!d.first && d.added?.length > 0 && <tr><td>{t('curatorImport.added')}</td><td>{names(d.added)}</td></tr>}
              {!d.first && d.removed?.length > 0 && <tr><td>{t('curatorImport.removed')}</td><td>{names(d.removed)}</td></tr>}
              {!d.first && d.args?.length > 0 && (
                <tr><td>{t('curatorImport.args')}</td><td>{d.args.map((a) => <div key={a.name}><code>{a.name}</code>: {a.changes.join(', ')}</div>)}</td></tr>
              )}
              {!d.first && d.code?.length > 0 && <tr><td>{t('curatorImport.code')}</td><td>{names(d.code)}</td></tr>}
              {!d.first && !d.added?.length && !d.removed?.length && !d.args?.length && !d.code?.length && (
                <tr><td>{t('curatorImport.changes')}</td><td>{t('curatorImport.noChanges')}</td></tr>
              )}
              {unavailable.length > 0 && (
                <tr><td>{t('curatorImport.unavailable')}</td><td>{unavailable.map((c) => <div key={c.name}>{c.name} <span className="muted">({t('curatorImport.needs', { list: c.missing.join(', ') })})</span></div>)}</td></tr>
              )}
              {report.excluded?.length > 0 && (
                <tr><td>{t('curatorImport.excluded')}</td><td className="small">{report.excluded.map((e) => <div key={e.file}><code>{e.file}</code>: {e.reason}</div>)}</td></tr>
              )}
              {report.warnings?.length > 0 && <tr><td>{t('curatorImport.warnings')}</td><td className="small">{report.warnings.map((w) => <div key={w}>{w}</div>)}</td></tr>}
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 8 }}>{t('curatorImport.changelog')}: {report.changelog}</p>
        </div>
      )}
    </Modal>
  );
}

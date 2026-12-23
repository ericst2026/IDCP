import { useTranslation } from 'react-i18next';

const BADGE = { image: 'ok', install: 'running', skipped: 'skipped', unknown: 'warn', clash: 'failed', missing: 'failed', invalid: 'failed', conflict: 'failed' };

/** The result of a requirements check (server: services/requirements.js): per package, in the image / installed / refused. */
export default function RequirementsCheck({ check }) {
  const { t } = useTranslation('library');
  if (!check || !(check.items || []).length) return null;
  const extra = (check.install || []).filter((p) => !(check.items || []).some((r) => r.name === p.name));
  return (
    <div className="small" style={{ marginTop: 6 }}>
      {/* one block per package: its name, then the status (and the version in the image) under it, so it fits a narrow column */}
      <ul className="req-check">
        {check.items.map((r) => (
          <li key={r.requirement}>
            <div className="mono">{r.requirement}</div>
            <div>
              <span className={`badge ${BADGE[r.status] || ''}`}>{t(`reqCheck.status.${r.status}`)}</span>
              {r.status === 'image' && r.installed && <span className="muted mono"> {r.installed}</span>}
            </div>
            {r.message && <div className="muted">{r.message}</div>}
          </li>
        ))}
      </ul>
      {extra.length > 0 && <p className="muted">{t('reqCheck.alsoInstalled', { list: extra.map((p) => `${p.name} ${p.version}`).join(', ') })}</p>}
      <p className="muted">
        {check.image_only ? t('reqCheck.imageOnly') : t('reqCheck.fromIndex', { index: check.index || '—' })}
        {check.error && <><br />{check.error}</>}
      </p>
    </div>
  );
}

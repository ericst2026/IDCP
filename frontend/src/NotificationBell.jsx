import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, fmtTime } from './api.js';
import { Icon } from './components.jsx';
import { playAlarm, soundOff } from './sound.js';

// the dot's colour, by the server's notion of a problem (PROBLEM_EVENTS in server/src/services/notify.js, which also
// decides the alarm sound; the server marks them `problem`): red when something failed or is down, amber for the other
// problems, green for good news, grey for the rest (styled inline: the CSS has no .bell-dot.neutral)
const PROBLEM_EVENTS = ['run.failed', 'run.stuck', 'storage.down', 'backup.failed', 'check.failed', 'dataset.late', 'schema.changed'];
const BAD = ['run.failed', 'storage.down', 'backup.failed', 'check.failed'];
const GOOD = ['run.succeeded', 'storage.up', 'backup.done', 'cleanup.done'];
const kindOf = (n) => {
  if (n.problem || PROBLEM_EVENTS.includes(n.event)) return BAD.includes(n.event) ? 'bad' : 'warn';
  if (GOOD.includes(n.event)) return 'ok';
  return n.event === 'user.registered' ? 'warn' : 'neutral'; // an account request waits for an admin
};

/** The bell at the top: IDCP's own notifications (your runs; for admins, the platform's events). Checked every 30 s. */
export default function NotificationBell() {
  const { t } = useTranslation('common');
  const [data, setData] = useState({ items: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const newest = useRef(null); // the newest notification at the last check: anything newer rings the alarm
  const load = () => api('/notifications').then((d) => {
    const fresh = newest.current === null ? [] : d.items.filter((n) => n.at > newest.current);
    newest.current = d.items[0]?.at || newest.current || '';
    if (d.sound && !soundOff() && fresh.some((n) => d.sound.when === 'all' || n.problem)) playAlarm(d.sound.version);
    setData(d);
  }).catch(() => {});
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => { clearInterval(t); window.removeEventListener('mousedown', close); };
  }, []);
  const toggle = async () => {
    setOpen((o) => !o);
    if (!open && data.unread) { // opening the list marks them read
      await api('/notifications/seen', { method: 'POST' }).catch(() => {});
      setData((d) => ({ ...d, unread: 0 }));
    }
  };
  return (
    <div className="bell" ref={box}>
      <button type="button" className="bell-btn" onClick={toggle} aria-label={t('bell.title')} title={t('bell.title')}>
        <Icon name="bell" />
        {data.unread > 0 && <span className="bell-count">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="bell-menu" role="menu">
          <div className="bell-head"><b>{t('bell.title')}</b><span className="small muted">{t('bell.period', { days: data.keep_days || 90 })}</span></div>
          {!data.items.length && <div className="small muted" style={{ padding: 12 }}>{t('bell.empty')}</div>}
          {data.items.map((n, i) => {
            const kind = kindOf(n);
            const body = (
              <>
                <span className={`bell-dot ${kind}`} style={kind === 'neutral' ? { background: 'var(--muted)' } : undefined} />
                <span className="bell-text">{n.text.replace(/^ID[FC]P: /, '')}<span className="small muted">{fmtTime(n.at)}</span></span>
              </>
            );
            return n.path
              ? <Link key={i} to={n.path} className={`bell-item${n.new ? ' new' : ''}`} onClick={() => setOpen(false)}>{body}</Link>
              : <div key={i} className={`bell-item${n.new ? ' new' : ''}`}>{body}</div>;
          })}
          <Link to="/notifications" className="bell-all" onClick={() => setOpen(false)}>{t('bell.all')}</Link>
        </div>
      )}
    </div>
  );
}

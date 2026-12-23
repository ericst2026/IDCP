import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth.jsx';
import { startTranslateMode, stopTranslateMode, translateModeOn } from './TranslateMode.jsx';

/** The signed-in user at the top right: a round initial; its menu holds the account page and Log out. */
export default function AccountMenu({ user, onLogout }) {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);
  const { nameOf, can } = useAuth();
  const name = user.username || nameOf(user.email); // the User ID, as everywhere people are shown
  const initial = (name.trim()[0] || '?').toUpperCase();
  return (
    <div className="account" ref={box}>
      <button type="button" className={`account-btn${user.must_change_password ? ' warn' : ''}`} onClick={() => setOpen((o) => !o)}
        aria-label={t('account.label')} title={user.must_change_password ? t('account.passwordResetTip') : name}>
        <span className="avatar">{initial}</span>
        <span className="account-name">{name}</span>
      </button>
      {open && (
        <div className="account-menu" role="menu">
          <div className="account-head">
            <span className="avatar big">{initial}</span>
            <div style={{ minWidth: 0 }}>
              <div className="account-title ellipsis">{name}</div>
              {user.name && <div className="small muted ellipsis">{user.name}</div>}
              <span className={`badge ${user.role}`}>{t(`roles.${user.role}`, { defaultValue: user.role })}</span>
            </div>
          </div>
          {user.must_change_password && <div className="banner warn small" style={{ margin: '6px 10px' }}>{t('account.passwordResetBanner')}</div>}
          <Link to="/account" className="account-item" onClick={() => setOpen(false)}>{t('account.page')}</Link>
          {can('admin') && ( // admins: translate the UI where it is shown (TranslateMode.jsx)
            <button type="button" className="account-item" onClick={() => { setOpen(false); if (translateModeOn()) stopTranslateMode(); else startTranslateMode(); }}>
              {translateModeOn() ? t('translate.menuOff') : t('translate.menuOn')}
            </button>
          )}
          <button type="button" className="account-item" onClick={() => { setOpen(false); onLogout(); }}>{t('account.logout')}</button>
        </div>
      )}
    </div>
  );
}

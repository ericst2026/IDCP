import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { pickLang, useAuth } from '../auth.jsx';
import { currentLanguage, setLanguage, useLanguages } from '../i18n.js';
import hero from '../assets/login-hero.jpg';
import { BrandLogo, FEATURES, LineIcon as Icon, useBrandNames } from '../Brand.jsx';

/** Sign in; or ask for an account (an admin approves it and chooses its role). Texts on the left: Admin → Settings → Sign-in page. */
export default function Login() {
  const languages = useLanguages();
  const { t, i18n } = useTranslation(['admin', 'common']);
  const { login, options } = useAuth();
  const brand = useBrandNames();
  const navigate = useNavigate();
  const [mode, setMode] = useState('signin'); // signin | register | requested
  const [health, setHealth] = useState(null); // null: not known yet
  const [email, setEmail] = useState(''); // sign in: the User ID or the email; register: the email
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lang, setLang] = useState(currentLanguage());
  useEffect(() => {
    fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => {}); // the version, in the footer
  }, []);
  const canRegister = Boolean(options.register);
  const page = options.login_page || {};
  const text = (custom, key) => pickLang(custom, i18n.language) || t(key); // an admin's text (in this language, else English) wins; otherwise the built-in one

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (mode === 'register' && password !== again) { setError(t('login.passwordsDiffer')); return; }
    setBusy(true);
    try {
      if (mode === 'register') {
        await api('/auth/register', { method: 'POST', body: { username, name, email, password } });
        setMode('requested');
        setPassword('');
        setAgain('');
      } else {
        await login(email, password, remember);
        navigate('/');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const switchTo = (m) => { setMode(m); setError(''); setForgot(false); };
  const field = (icon, props, extra) => (
    <label className="lp-input">
      <Icon name={icon} />
      <input {...props} aria-label={props.placeholder} />
      {extra}
    </label>
  );
  const passwordField = (value, set, placeholder, autoComplete) => field('lock',
    { type: show ? 'text' : 'password', value, onChange: (e) => set(e.target.value), placeholder, autoComplete, required: true },
    <button type="button" className="lp-eye" onClick={() => setShow((v) => !v)} aria-label={show ? t('login.hidePassword') : t('login.showPassword')} title={show ? t('login.hidePassword') : t('login.showPassword')}>
      <Icon name={show ? 'eye' : 'eyeOff'} />
    </button>);

  return (
    <div className="lp">
      <header className="lp-top">
        <div className="lp-brand">
          <BrandLogo />
          <div className="lp-brand-name">{brand.name}</div>
        </div>
        <label className="lp-lang" title={t('login.language')}>
          <Icon name="globe" />
          <select className="no-i18n" value={lang} onChange={(e) => { setLang(e.target.value); setLanguage(e.target.value); }} aria-label={t('login.language')}>
            {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
        </label>
      </header>

      <main className="lp-main">
        <section className="lp-hero">
          <h1>{text(page.headline, 'login.hero.headline')} <em>{text(page.highlight, 'login.hero.highlight')}</em></h1>
          <p className="lp-tagline">{text(page.tagline, 'login.hero.tagline')}</p>
          <div className="lp-features">
            {FEATURES.map(([key, icon, color], i) => (
              <div key={key} className="lp-feature">
                <span style={{ color: page.features?.[i]?.color || color }}><Icon name={page.features?.[i]?.icon || icon} size={30} /></span>
                <b>{text(page.features?.[i]?.title, `login.features.${key}.title`)}</b>
                <span>{text(page.features?.[i]?.text, `login.features.${key}.text`)}</span>
              </div>
            ))}
          </div>
          <img className="lp-art" src={hero} alt="" />
        </section>

        <form className="lp-card" onSubmit={submit}>
          <div className="lp-card-logo"><BrandLogo size={92} /></div>
          {mode === 'requested' ? (
            <>
              <h2>{t('login.requestSent')}</h2>
              <p className="lp-sub"><Trans t={t} i18nKey="login.requested" components={{ b: <b /> }} /></p>
              <button type="button" className="primary lp-submit" onClick={() => switchTo('signin')}>{t('login.backToSignIn')}</button>
            </>
          ) : (
            <>
              <h2>{mode === 'register' ? t('login.createAccount') : t('login.welcome')}</h2>
              <p className="lp-sub">{mode === 'register' ? t('login.registerSub') : t('login.welcomeSub', { name: brand.name })}</p>
              {mode === 'register' ? (
                <>
                  {field('id', { value: username, onChange: (e) => setUsername(e.target.value.toLowerCase().trim()), placeholder: t('login.userId'), autoComplete: 'username', autoFocus: true, required: true })}
                  <span className="lp-help">{t('login.userIdHelp')}</span>
                  {field('user', { value: name, onChange: (e) => setName(e.target.value), placeholder: t('login.name'), autoComplete: 'name', required: true })}
                  {field('mail', { type: 'email', value: email, onChange: (e) => setEmail(e.target.value), placeholder: t('login.email'), autoComplete: 'email', required: true })}
                  {passwordField(password, setPassword, t('login.newPasswordMin', { n: options.password_min_length || 8 }), 'new-password')}
                  {passwordField(again, setAgain, t('login.passwordAgain'), 'new-password')}
                </>
              ) : (
                <>
                  {field('user', { value: email, onChange: (e) => setEmail(e.target.value), placeholder: t('login.userIdOrEmail'), autoComplete: 'username', autoFocus: true, required: true })}
                  {passwordField(password, setPassword, t('login.password'), 'current-password')}
                  <div className="lp-row">
                    <label className="lp-check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> {t('login.remember')}</label>
                    <button type="button" className="link" onClick={() => setForgot((v) => !v)}>{t('login.forgot')}</button>
                  </div>
                  {forgot && <p className="lp-note">{t('login.forgotText')}</p>}
                </>
              )}
              {error && <p className="error lp-error">{error}</p>}
              <button className="primary lp-submit" type="submit" disabled={busy}>
                {mode === 'register' ? t('login.requestAccount') : <><Icon name="signIn" /> {t('login.signIn')}</>}
              </button>
              <p className="lp-bottom">
                {mode === 'register'
                  ? <Trans t={t} i18nKey="login.haveAccount" components={{ action: <button type="button" className="link" onClick={() => switchTo('signin')} /> }} />
                  : canRegister
                    ? <Trans t={t} i18nKey="login.noAccount" components={{ action: <button type="button" className="link" onClick={() => switchTo('register')} /> }} />
                    : t('login.askAdmin')}
              </p>
            </>
          )}
        </form>
      </main>

      <footer className="lp-foot">
        <span className="lp-foot-left">
          {page.footer_logo && <img src={page.footer_logo} alt="" />}
          <span>{pickLang(page.footer_left, i18n.language) || (health?.version ? t('login.version', { version: health.version }) : '')}</span>
        </span>
        <span className="lp-note-right">{pickLang(page.footer_right, i18n.language) || t('login.footer', { year: new Date().getFullYear(), name: brand.name })}</span>
      </footer>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, DATE_FORMATS, fmtBytes, fmtClock, fmtTime, formatSample, uploadFile } from '../api.js';
import { playAlarm } from '../sound.js';
import { dialog, IconButton, MultiPick, useAsync } from '../components.jsx';
import { DataTable } from '../DataTable.jsx';
import { ImportCard } from './Transfer.jsx';
import { SearchSettings } from './AdminSearchSettings.jsx';
import { TranslationSettings } from './AdminTranslation.jsx';
import { BUILT_IN, currentLanguage, i18next, LANGUAGES, useLanguages } from '../i18n.js';
import { useAuth } from '../auth.jsx';
import { hereOffset, offsetLabel, UTC_OFFSETS } from '../tz.js';
import { BrandLogo, FEATURES, LineIcon, TILE_ICONS } from '../Brand.jsx';

const HERE = hereOffset(); // this computer's UTC offset, e.g. "+09:00"

// tab keys; their labels: admin:settings.tabs.*
const TABS = ['general', 'runs', 'notify', 'accounts', 'backup', 'cleanup', 'search', 'signin', 'translation'];

const LOGO_MAX = 256 * 1024;
// texts an admin writes per language: {en, zh, fr} (a plain string, from older settings, is English)
const getL = (v, lang) => (v && typeof v === 'object' ? v[lang] : lang === 'en' ? v : '') || '';
const setL = (v, lang, val) => ({ ...(v && typeof v === 'object' ? v : { en: v || '' }), [lang]: val });
/** What a reader of `lang` sees when the field is empty: the English text an admin wrote, else the built-in text in that language. */
const fallback = (v, lang, builtIn) => (lang !== 'en' && getL(v, 'en')) || builtIn;

/** A picture an admin uploads (kept in the settings as a data: URL): a preview, Upload picture…, and a button to remove it. */
function ImageField({ value, onChange, preview, removeLabel }) {
  const { t } = useTranslation('admin');
  const [error, setError] = useState('');
  const fileRef = useRef(null);
  const pick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setError('');
    if (!file) return;
    if (!/^image\/(png|jpeg|svg\+xml|webp|gif)$/.test(file.type)) { setError(t('settings.branding.badType')); return; }
    if (file.size > LOGO_MAX) { setError(t('settings.branding.tooBig')); return; }
    const reader = new FileReader();
    reader.onload = () => onChange(String(reader.result));
    reader.readAsDataURL(file);
  };
  return (
    <div className="row">
      <span className="brand-preview">{preview}</span>
      <button className="small" onClick={() => fileRef.current?.click()}>{t('settings.branding.upload')}</button>
      <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif" onChange={pick} hidden />
      {value && <button className="small" onClick={() => onChange('')}>{removeLabel}</button>}
      {error && <span className="small error">{error}</span>}
    </div>
  );
}

/** Settings → Branding & sign-in, left panel: the logo, the platform name and the browser tab title (empty = the built-in ones). */
function Branding({ branding, onChange, lang }) {
  const { t } = useTranslation(['admin', 'common']);
  const tl = i18next.getFixedT(lang, ['admin', 'common']); // built-in texts in the language being edited
  const b = branding || {};
  const setK = (k, v) => onChange({ ...b, [k]: v });
  const name = getL(b.name, lang) || fallback(b.name, lang, tl('common:brand.subtitle'));
  return (
    <>
      <h3>{t('settings.branding.title')}</h3>
      <table className="kv"><tbody>
        <tr><td>{t('settings.branding.logo')}</td><td>
          <ImageField value={b.logo} onChange={(v) => setK('logo', v)} preview={<BrandLogo size={48} src={b.logo || ''} />} removeLabel={t('settings.branding.builtIn')} />
          <div className="help">{t('settings.branding.logoHelp')} {t('settings.branding.afterSave')}</div>
        </td></tr>
        <tr><td>{t('settings.branding.name')}</td><td><input className="no-i18n" value={getL(b.name, lang)} maxLength={80} placeholder={fallback(b.name, lang, tl('common:brand.subtitle'))} onChange={(e) => setK('name', setL(b.name, lang, e.target.value))} style={{ width: '100%' }} />
          <div className="help">{t('settings.branding.nameHelp')}</div></td></tr>
        <tr><td>{t('settings.branding.tabTitle')}</td><td><input className="no-i18n" value={getL(b.title, lang)} maxLength={120} placeholder={fallback(b.title, lang, name)} onChange={(e) => setK('title', setL(b.title, lang, e.target.value))} style={{ width: '100%' }} />
          <div className="help">{t('settings.branding.tabTitleHelp')}</div></td></tr>
      </tbody></table>
    </>
  );
}

/** Settings → Branding & sign-in, right panel: the texts on the left of the sign-in page; empty = English text, else the built-in text. */
function SignInTexts({ page, onChange, lang }) {
  const { t } = useTranslation('admin');
  const tl = i18next.getFixedT(lang, 'admin');
  const p = page || {};
  const setK = (k, v) => onChange({ ...p, [k]: setL(p[k], lang, v) });
  const [picking, setPicking] = useState(-1); // the tile whose icon list is open
  const setTile = (i, k, v, perLanguage = true) => onChange({ ...p, features: FEATURES.map((_, j) => {
    const f = { title: '', text: '', ...(p.features?.[j] || {}) };
    return j === i ? { ...f, [k]: perLanguage ? setL(f[k], lang, v) : v } : f;
  }) });
  const resetLook = (i) => onChange({ ...p, features: FEATURES.map((_, j) => ({ title: '', text: '', ...(p.features?.[j] || {}), ...(j === i ? { icon: '', color: '' } : {}) })) });
  const field = (v, builtIn, max, onSet, extra = {}) => <input className="no-i18n" value={getL(v, lang)} maxLength={max} placeholder={fallback(v, lang, builtIn)}
    onChange={(e) => onSet(e.target.value)} style={{ width: '100%' }} {...extra} />;
  const input = (k, max) => field(p[k], tl(`login.hero.${k}`), max, (v) => setK(k, v));
  return (
    <>
      <p className="help" style={{ marginTop: 0 }}>{t('settings.signin.intro')} <a href="/login?preview" target="_blank" rel="noreferrer">{t('settings.signin.open')}</a></p>
      <table className="kv"><tbody>
        <tr><td>{t('settings.signin.headline')}</td><td>{input('headline', 120)}</td></tr>
        <tr><td>{t('settings.signin.highlight')}</td><td>{input('highlight', 60)}</td></tr>
        <tr><td>{t('settings.signin.tagline')}</td><td><textarea className="prose no-i18n" rows={3} maxLength={300} value={getL(p.tagline, lang)} placeholder={fallback(p.tagline, lang, tl('login.hero.tagline'))} onChange={(e) => setK('tagline', e.target.value)} /></td></tr>
        <tr><td>{t('settings.signin.footerImage')}</td><td>
          <ImageField value={p.footer_logo} onChange={(v) => onChange({ ...p, footer_logo: v })} removeLabel={t('settings.signin.footerImageRemove')}
            preview={p.footer_logo ? <img src={p.footer_logo} alt="" style={{ height: 32, maxWidth: 140, objectFit: 'contain' }} /> : <span className="small muted">—</span>} />
          <div className="help">{t('settings.signin.footerImageHelp')}</div>
        </td></tr>
        <tr><td>{t('settings.signin.footerLeft')}</td><td>{field(p.footer_left, tl('login.version', { version: 'x.y.z' }), 120, (v) => setK('footer_left', v))}<div className="help">{t('settings.signin.footerLeftHelp')}</div></td></tr>
        <tr><td>{t('settings.signin.footerRight')}</td><td>{field(p.footer_right, tl('login.footer', { year: new Date().getFullYear(), name: tl('common:brand.subtitle') }), 120, (v) => setK('footer_right', v))}<div className="help">{t('settings.signin.footerRightHelp')}</div></td></tr>
        {FEATURES.map(([key, icon0, color0], i) => {
          const icon = p.features?.[i]?.icon || icon0;
          const color = p.features?.[i]?.color || color0;
          return (
          <tr key={key}><td>{t('settings.signin.tile', { n: i + 1 })}</td><td>
            <div className="tile-fields">
              <div className="row">
                <button type="button" className="tile-icon" style={{ color }} onClick={() => setPicking(picking === i ? -1 : i)} title={t('settings.signin.tileIcon')} aria-label={t('settings.signin.tileIcon')}><LineIcon name={icon} size={24} /></button>
                <input type="color" value={color} onChange={(e) => setTile(i, 'color', e.target.value, false)} title={t('settings.signin.tileColor')} aria-label={t('settings.signin.tileColor')} />
                {(p.features?.[i]?.icon || p.features?.[i]?.color) && <button type="button" className="small" onClick={() => resetLook(i)}>{t('settings.signin.tileIconReset')}</button>}
                <span className="small muted">{t('settings.signin.tileIconHelp')}</span>
              </div>
              {picking === i && (
                <div className="icon-grid">
                  {TILE_ICONS.map((n) => <button type="button" key={n} className={n === icon ? 'on' : ''} style={{ color }} onClick={() => { setTile(i, 'icon', n, false); setPicking(-1); }} title={n}><LineIcon name={n} size={22} /></button>)}
                </div>
              )}
              {field(p.features?.[i]?.title, tl(`login.features.${key}.title`), 40, (v) => setTile(i, 'title', v), { 'aria-label': t('settings.signin.tileTitle') })}
              {field(p.features?.[i]?.text, tl(`login.features.${key}.text`), 160, (v) => setTile(i, 'text', v), { 'aria-label': t('settings.signin.tileText') })}
            </div>
          </td></tr>
          );
        })}
      </tbody></table>
    </>
  );
}
const muted = <span className="muted small" />;

/** Admin → Settings: platform rules, notifications, automatic backups and cleanup. */
export default function AdminSettings() {
  const languages = useLanguages();
  const { t } = useTranslation(['admin', 'common']);
  const { refresh, nameOf, reloadOptions } = useAuth();
  const data = useAsync(() => api('/admin/settings'));
  const storage = useAsync(() => api('/storage'));
  const [tab, setTab] = useState('general');
  const [textLang, setTextLang] = useState(currentLanguage()); // Branding & sign-in: the language whose texts are edited
  const [s, setS] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [next, setNext] = useState({});
  useEffect(() => {
    if (!data.data) return;
    setS(structuredClone(data.data.settings));
    setNext({ backup: data.data.next_backup, cleanup: data.data.next_cleanup, scan: data.data.next_scan });
  }, [data.data]);
  if (!s) return <p className="muted">{data.error?.message || t('common:loading')}</p>;
  const backends = (storage.data || []).map((b) => b.name);
  const set = (k, v) => setS((x) => ({ ...x, [k]: v }));
  const setIn = (group, k, v) => setS((x) => ({ ...x, [group]: { ...x[group], [k]: v } }));
  const save = async () => {
    setError('');
    setMsg('');
    try {
      const r = await api('/admin/settings', { method: 'PUT', body: s });
      setS(structuredClone(r.settings));
      setNext({ backup: r.next_backup, cleanup: r.next_cleanup, scan: r.next_scan });
      setMsg(t('settings.saved', { time: fmtClock(new Date()) }));
      refresh(); // e.g. the data catalog switch shows or hides the sidebar group
      reloadOptions(); // the logo, names and browser tab title
    } catch (e) {
      setError(e.message);
    }
  };
  const num = (k, group) => (e) => (group ? setIn(group, k, Number(e.target.value)) : set(k, Number(e.target.value)));

  return (
    <div>
      <h1>{t('settings.title')}</h1>
      <div className="card">
        <div className="row settings-head">
          <div className="tabs">{TABS.map((k) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`settings.tabs.${k}`)}</button>)}</div>
          <span className="spacer" />
          {msg && <span className="small muted">{msg}</span>}
          {error && <span className="small error">{error}</span>}
          <button className="primary" onClick={save}>{t('settings.save')}</button>
        </div>

        {tab === 'general' && (
          <>
          <div className="sub-panel" style={{ marginTop: 0 }}>
            <h3>{t('settings.groups.display')}</h3>
            <table className="kv"><tbody>
              <tr><td>{t('settings.general.language.label')}</td><td>
              <select value={s.default_language} onChange={(e) => set('default_language', e.target.value)} className="no-i18n" style={{ width: 160 }}>
                {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
              <div className="help">{t('settings.general.language.help')}</div>
            </td></tr>
              <tr><td>{t('settings.general.timezone.label')}</td><td>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <select className="no-i18n" value={s.timezone} onChange={(e) => set('timezone', e.target.value)} style={{ width: 140 }}>
                  {[...new Set([s.timezone, ...UTC_OFFSETS])].map((z) => <option key={z} value={z}>{offsetLabel(z)}</option>)}
                </select>
                {offsetLabel(s.timezone) !== offsetLabel(HERE) && <button className="small" onClick={() => set('timezone', HERE)}>{t('settings.general.timezone.useHere', { zone: offsetLabel(HERE) })}</button>}
              </div>
              <div className="help">{t('settings.general.timezone.help')}</div>
            </td></tr>
              <tr><td>{t('settings.general.dateFormat.label')}</td><td>
              <select value={s.date_format || 'dots'} onChange={(e) => set('date_format', e.target.value)} style={{ width: 'auto' }}>
                {DATE_FORMATS.map((f) => <option key={f} value={f}>{formatSample(f)}</option>)}
              </select>
              <div className="help">{t('settings.general.dateFormat.help')}</div>
            </td></tr>
              <tr><td>{t('settings.general.tableSearches.label')}</td><td><Trans t={t} i18nKey="settings.general.tableSearches.text" components={{ muted,
              value: <input type="number" min={0} value={s.search_memory_minutes} onChange={num('search_memory_minutes')} style={{ width: 90 }} /> }} /></td></tr>
            </tbody></table>
          </div>
          <div className="sub-panel">
            <h3>{t('settings.groups.security')}</h3>
            <table className="kv"><tbody>
              <tr><td>{t('settings.general.secrets.label')}</td><td>
              {data.data.secrets?.encrypted
                ? <span><span className="badge up">{t('settings.general.secrets.on')}</span> <span className="small muted">{t('settings.general.secrets.keyId', { id: data.data.secrets.key_id })}</span></span>
                : <span className="badge warn">{t('settings.general.secrets.off')}</span>}
              <div className="help">{data.data.secrets?.encrypted ? t('settings.general.secrets.helpOn') : t('settings.general.secrets.helpOff')}</div>
            </td></tr>
            </tbody></table>
          </div>
          </>
        )}

        {tab === 'runs' && (
          <>
          <div className="sub-panel" style={{ marginTop: 0 }}>
            <h3>{t('settings.groups.runs')}</h3>
            <table className="kv"><tbody>
              <tr><td>{t('settings.general.workStorage.label')}</td><td>
              <select value={s.default_work_storage} onChange={(e) => set('default_work_storage', e.target.value)}>{backends.map((b) => <option key={b}>{b}</option>)}</select>
              <div className="help">{t('settings.general.workStorage.help')}</div>
            </td></tr>
              <tr><td>{t('settings.general.runsPerPerson.label')}</td><td><Trans t={t} i18nKey="settings.general.runsPerPerson.text" components={{ muted,
              value: <input type="number" min={0} value={s.max_runs_per_user} onChange={num('max_runs_per_user')} style={{ width: 90 }} /> }} /></td></tr>
              <tr><td>{t('settings.general.stuckAfter.label')}</td><td><Trans t={t} i18nKey="settings.general.stuckAfter.text" components={{ muted,
              value: <input type="number" min={5} value={s.stuck_minutes} onChange={num('stuck_minutes')} style={{ width: 90 }} /> }} /></td></tr>
            </tbody></table>
          </div>
          <div className="sub-panel">
            <h3>{t('settings.groups.storage')}</h3>
            <table className="kv"><tbody>
              <tr><td>{t('settings.general.upload.label')}</td><td>
              <input type="number" min={1} value={s.upload_max_mb} onChange={num('upload_max_mb')} style={{ width: 100 }} /> MB
              <div className="help">{t('settings.general.upload.help')}</div>
            </td></tr>
              <tr><td>{t('settings.general.storageChecks.label')}</td><td>
              <Trans t={t} i18nKey="settings.general.storageChecks.text" components={{
                check: <input type="number" min={1} value={s.storage_check_minutes} onChange={num('storage_check_minutes')} style={{ width: 70 }} />,
                measure: <input type="number" min={1} value={s.storage_measure_hours} onChange={num('storage_measure_hours')} style={{ width: 70 }} /> }} />
            </td></tr>
            </tbody></table>
          </div>
          </>
        )}

        {tab === 'notify' && <Webhooks notify={s.notify} sound={data.data.alarm_sound} events={data.data.events} errors={data.data.integration_errors || {}} onChange={(n) => set('notify', n)} />}

        {tab === 'accounts' && (
          <>
          <div className="sub-panel" style={{ marginTop: 0 }}>
            <h3>{t('settings.groups.local')}</h3>
            <table className="kv"><tbody>
              <tr><td>{t('settings.general.registration.label')}</td><td><label className="check" style={{ margin: 0 }}><input type="checkbox" checked={s.allow_registration} onChange={(e) => set('allow_registration', e.target.checked)} /> {t('settings.general.registration.check')}</label></td></tr>
              <tr><td>{t('settings.general.passwordLength.label')}</td><td><Trans t={t} i18nKey="settings.general.passwordLength.text" components={{ muted,
              value: <input type="number" min={6} max={64} value={s.password_min_length} onChange={num('password_min_length')} style={{ width: 90 }} /> }} /></td></tr>
            </tbody></table>
          </div>
            <AccountSources list={s.account_sources || []} onChange={(v) => set('account_sources', v)} />
          </>
        )}

        {tab === 'backup' && (
          <>
            <div className="sub-panel">
              <h3>{t('settings.backup.schedule')}</h3>
              <table className="kv"><tbody>
                <tr><td>{t('settings.backup.automatic')}</td><td><div className="row">
                  <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={s.backup.enabled} onChange={(e) => setIn('backup', 'enabled', e.target.checked)} /> {t('settings.on')}</label>
                  <span className="muted small">{t('settings.backup.what')}</span>
                </div></td></tr>
                <tr><td>{t('settings.cron.label')}</td><td><CronField value={s.backup.cron} disabled={!s.backup.enabled} onChange={(v) => setIn('backup', 'cron', v)}
                  next={next.backup} timezone={s.timezone} /></td></tr>
                <tr><td>{t('settings.backup.where')}</td><td>
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    <select value={s.backup.backend} onChange={(e) => setIn('backup', 'backend', e.target.value)} style={{ width: 140 }}>{backends.map((x) => <option key={x}>{x}</option>)}</select>
                    <span className="muted">/</span>
                    <input value={s.backup.path} onChange={(e) => setIn('backup', 'path', e.target.value)} style={{ width: 220 }} />
                  </div>
                  <div className="help mono">{s.backup.backend}:/{s.backup.path || 'backups'}/&lt;{t('settings.backup.dateTime')}&gt;/idfp-backup.zip</div>
                </td></tr>
                <tr><td>{t('settings.backup.keep.label')}</td><td><div className="row"><Trans t={t} i18nKey="settings.backup.keep.text" components={{ muted,
                  value: <input type="number" min={1} value={s.backup.keep} onChange={num('keep', 'backup')} style={{ width: 80 }} /> }} /></div></td></tr>
                <tr><td>{t('settings.backup.secrets.label')}</td><td>
                  <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={s.backup.include_secrets} onChange={(e) => setIn('backup', 'include_secrets', e.target.checked)} /> {t('settings.backup.secrets.check')}</label>
                  <div className="help">{t('settings.backup.secrets.help')}</div>
                </td></tr>
              </tbody></table>
            </div>
            <Backups state={data.data.backup_state} />
          </>
        )}

        {tab === 'cleanup' && (
          <>
            <div className="sub-panel">
              <h3>{t('settings.cleanup.rules')}</h3>
              <table className="kv"><tbody>
                <tr><td>{t('settings.cleanup.automatic')}</td><td><div className="row">
                  <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={s.cleanup.enabled} onChange={(e) => setIn('cleanup', 'enabled', e.target.checked)} /> {t('settings.on')}</label>
                </div></td></tr>
                <tr><td>{t('settings.cron.label')}</td><td><CronField value={s.cleanup.cron} disabled={!s.cleanup.enabled} onChange={(v) => setIn('cleanup', 'cron', v)}
                  next={next.cleanup} timezone={s.timezone} /></td></tr>
                <tr><td>{t('settings.cleanup.deleteFiles.label')}</td><td><div className="row">
                  <Trans t={t} i18nKey="settings.cleanup.deleteFiles.text" components={{ s: <span />,
                    days: <input type="number" min={1} value={s.cleanup.older_than_days} onChange={num('older_than_days', 'cleanup')} style={{ width: 80 }} />,
                    keep: <input type="number" min={0} value={s.cleanup.keep_last_per_flow} onChange={num('keep_last_per_flow', 'cleanup')} style={{ width: 70 }} /> }} />
                </div>
                <div className="help">{t('settings.cleanup.deleteFiles.help')}</div></td></tr>
              </tbody></table>
            </div>
            <Cleanup state={data.data.cleanup_state} />
          </>
        )}

        {tab === 'translation' && <TranslationSettings s={s} setIn={setIn} />}
        {tab === 'search' && <SearchSettings s={s} defaults={data.data.defaults} set={set} setIn={setIn} next={next} timezone={s.timezone} />}

        {tab === 'signin' && (
          <>
            <div className="row" style={{ marginBottom: 10 }}>
              <span>{t('settings.branding.textLanguage')}</span>
              <div className="seg no-i18n">{LANGUAGES.filter(([code]) => BUILT_IN.includes(code)).map(([code, label]) => <button key={code} className={textLang === code ? 'on' : ''} onClick={() => setTextLang(code)}>{label}</button>)}</div>
              <span className="small muted">{t('settings.branding.textLanguageHelp')}</span>
            </div>
            <div className="settings-panels">
              <section className="settings-panel"><Branding branding={s.branding} lang={textLang} onChange={(branding) => set('branding', branding)} /></section>
              <section className="settings-panel">
                <h3>{t('settings.branding.signinTexts')}</h3>
                <SignInTexts page={s.login_page} lang={textLang} onChange={(login_page) => set('login_page', login_page)} />
              </section>
            </div>
          </>
        )}

        {data.data.settings.updated_by && <p className="small muted" style={{ marginTop: 14 }}>{t('settings.lastChanged', { by: nameOf(data.data.settings.updated_by), time: fmtTime(data.data.settings.updated_at) })}</p>}
      </div>
    </div>
  );
}

/** The bell (how long notifications are kept, the alarm sound) and the webhooks: name, URL, which events; Test sends a sample message. */
function Webhooks({ notify, sound, events, errors, onChange }) {
  const { t } = useTranslation('admin');
  const hooks = notify.webhooks;
  const setHooks = (webhooks) => onChange({ ...notify, webhooks });
  const add = (type) => setHooks([...hooks, { type, name: '', url: '', token: '', events: type === 'webhook' ? ['run.failed', 'storage.down', 'user.registered', 'backup.failed'] : ['*'] }]);
  return (
    <div>
      <div className="sub-panel" style={{ marginTop: 0 }}>
        <h3>{t('settings.notify.bell.title')}</h3>
        <p className="small" style={{ marginTop: 0 }}><Trans t={t} i18nKey="settings.notify.bell.text" components={{ b: <b />, i: <i /> }} /></p>
        <table className="kv"><tbody>
          <tr><td>{t('settings.notify.keep')}</td><td>
            <input type="number" min={7} max={3650} value={notify.history_days ?? 90} style={{ width: 90 }} onChange={(e) => onChange({ ...notify, history_days: Number(e.target.value) })} /> {t('settings.notify.days')}
            <div className="help">{t('settings.notify.keepHelp')}</div>
          </td></tr>
          <tr><td>{t('settings.notify.sound.title')}</td><td><AlarmSound info={sound} when={notify.sound || 'all'} onWhen={(v) => onChange({ ...notify, sound: v })} /></td></tr>
        </tbody></table>
      </div>
      <div className="sub-panel">
        <h3>{t('settings.notify.chat.title')}</h3>
        <p className="small muted" style={{ marginTop: 0 }}>{t('settings.notify.chat.text')}</p>
        {hooks.map((h, i) => (
          <Destination key={h.id || `new-${i}`} h={h} events={events} error={errors[h.id]}
            onChange={(patch) => setHooks(hooks.map((x, j) => (j === i ? { ...x, ...patch } : x)))} onRemove={() => setHooks(hooks.filter((_, j) => j !== i))} />
        ))}
        <div className="row">
          {TARGET_TYPES.map((k) => <button key={k} className="small" onClick={() => add(k)}>{t('settings.notify.targets.add', { what: t(`settings.notify.targets.${k}.title`) })}</button>)}
        </div>
      </div>
    </div>
  );
}

// where else notifications go; the badge colour of each kind
const TARGET_TYPES = ['webhook', 'mattermost', 'pmis'];
const TARGET_BADGE = { webhook: 'c-blue', mattermost: 'c-indigo', pmis: 'c-teal' };
const URL_HINT = { webhook: 'https://chat.example.com/hooks/…', mattermost: 'http://chat.example.com:8065', pmis: 'http://pmis.example.com:5000' };

/** One destination: a chat channel (webhook), Mattermost direct messages or PMIS bells. */
function Destination({ h, events, error, onChange, onRemove }) {
  const { t } = useTranslation('admin');
  const [tested, setTested] = useState(null);
  const type = h.type || 'webhook';
  const k = `settings.notify.targets.${type}`;
  const names = ['*', ...Object.keys(events)];
  const test = async () => setTested(await api('/admin/notify/test', { method: 'POST', body: { id: h.id, type, url: h.url, token: h.token } }).catch((e) => ({ ok: false, error: e.message })));
  return (
    <div className="card dest" style={{ marginBottom: 10 }}>
      <div className="row" style={{ marginBottom: 4 }}>
        <span className={`badge ${TARGET_BADGE[type]}`}>{t(`${k}.title`)}</span>
        <span className="small muted">{t(`${k}.what`)}</span>
        <span className="spacer" />
        <IconButton icon="trash" danger label={t('settings.notify.webhook.remove')} tip={t('settings.notify.webhook.removeTip')} onClick={onRemove} />
      </div>
      <p className="small muted" style={{ margin: '4px 0 8px' }}><Trans t={t} i18nKey={`${k}.setup`} components={{ b: <b />, i: <i /> }} /></p>
      <table className="kv"><tbody>
        <tr><td>{t('settings.notify.webhook.name')}</td><td><input value={h.name} placeholder={t('settings.notify.webhook.namePlaceholder')} onChange={(e) => onChange({ name: e.target.value })} /></td></tr>
        <tr><td>{t(`${k}.url`)}</td><td><div className="row" style={{ flexWrap: 'nowrap' }}>
          <input value={h.url} placeholder={URL_HINT[type]} onChange={(e) => onChange({ url: e.target.value })} />
          {type === 'webhook' && <button className="small" disabled={!h.url} onClick={test}>{t('settings.notify.webhook.test')}</button>}
        </div></td></tr>
        {type !== 'webhook' && (
          <tr><td>{t(`${k}.token`)}</td><td><div className="row" style={{ flexWrap: 'nowrap' }}>
            <input type="password" autoComplete="new-password" value={h.token || ''} placeholder={h.token_set ? t('settings.tokenKept') : type === 'pmis' ? 'pmis_…' : ''} onChange={(e) => onChange({ token: e.target.value })} />
            <button className="small" disabled={!h.url} onClick={test}>{t('settings.notify.webhook.test')}</button>
          </div></td></tr>
        )}
        {(tested || error) && <tr><td></td><td>
          {tested && <div className={`small ${tested.ok ? 'muted' : 'error'}`}>{tested.ok ? `✓ ${tested.note}` : tested.error}</div>}
          {error && <div className="error small">{t('settings.lastError', { time: fmtTime(error.at), error: error.error })}</div>}
        </td></tr>}
        <tr><td>{t('settings.notify.webhook.events')}</td><td>
          <MultiPick value={h.events} options={names} placeholder={t('settings.notify.webhook.eventsPlaceholder')} onChange={(ev) => onChange({ events: ev })} />
          <div className="help">{h.events.map((e) => (e === '*' ? t('settings.notify.webhook.allEvents') : events[e])).filter(Boolean).join(' · ')}</div>
        </td></tr>
      </tbody></table>
    </div>
  );
}

/** Stored backups: make one now, download, or restore (opens the import preview for that file). */
function Backups({ state }) {
  const { t } = useTranslation(['admin', 'common']);
  const list = useAsync(() => api('/admin/backups'));
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState(null);
  const [error, setError] = useState('');
  const now = async () => {
    setBusy(true);
    setError('');
    try { await api('/admin/backups', { method: 'POST' }); list.reload(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const st = list.data?.state || state || {};
  return (
    <div className="sub-panel">
      <div className="row section-head">
        <h3>{t('settings.backups.title')}</h3>
        <span className="small muted">{st.last_at ? t('settings.backups.last', { time: fmtTime(st.last_at) }) : t('settings.backups.noneYet')}{st.last_error ? ` · ${t('settings.backups.lastError', { error: st.last_error })}` : ''}</span>
        <span className="spacer" />
        <button className="small" disabled={busy} onClick={now}>{busy ? t('settings.backups.backingUp') : t('settings.backups.now')}</button>
      </div>
      {error && <p className="error small">{error}</p>}
      {!list.loading && !(list.data?.backups || []).length && <p className="muted small"><Trans t={t} i18nKey="settings.backups.empty" components={{ b: <b /> }} /></p>}
      {(list.data?.backups || []).length > 0 && <DataTable id="admin-backups" compact rows={list.data?.backups || []} rowKey={(b) => b.uri} empty={list.loading ? t('common:loading') : t('settings.backups.emptyTable')}
        defaultSort={{ key: 'name', dir: -1 }}
        columns={[
          // the folder is named after the UTC time it was made: shown like every other time (the person's format and zone)
          { key: 'name', label: t('settings.backups.fields.made'), className: 'small', render: (b) => {
            const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(b.name);
            return m ? fmtTime(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : b.name;
          } },
          { key: 'bytes', label: t('settings.backups.fields.size'), className: 'num', render: (b) => fmtBytes(b.bytes) },
          { key: 'uri', label: t('settings.backups.fields.file'), className: 'mono small muted' },
          { key: 'actions', label: '', sortable: false, className: 'actions', render: (b) => (
            <div className="icon-row">
              <IconButton icon="download" label={t('settings.backups.download')} tip={t('settings.backups.downloadTip')} onClick={() => import('../api.js').then((m) => m.downloadUri(b.uri))} />
              <button className="small" onClick={() => setRestore(b.uri)}>{t('settings.backups.restore')}</button>
            </div>
          ) },
        ]} />}
      {restore && (
        <div style={{ marginTop: 10 }}>
          <div className="banner small"><Trans t={t} i18nKey="settings.backups.restoring" values={{ file: restore }} components={{ b: <b />, file: <span className="mono" /> }} />
            {' '}<button className="small link" onClick={() => setRestore(null)}>{t('settings.backups.closeRestore')}</button></div>
          <ImportCard uri={restore} />
        </div>
      )}
    </div>
  );
}

/** What the cleanup rules would delete now; run them now. */
function Cleanup({ state }) {
  const { t } = useTranslation('admin');
  const prev = useAsync(() => api('/admin/cleanup/preview'));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const st = prev.data?.state || state || {};
  const run = async () => {
    if (!(await dialog.confirm({ title: t('settings.cleanupRun.now'), danger: true, confirmLabel: t('settings.cleanupRun.confirm'),
      message: t('settings.cleanupRun.message', { count: prev.data.runs.length, size: fmtBytes(prev.data.total_bytes) }) }))) return;
    setBusy(true);
    try { setDone(await api('/admin/cleanup', { method: 'POST' })); prev.reload(); } finally { setBusy(false); }
  };
  return (
    <div className="sub-panel">
      <div className="row section-head">
        <h3>{t('settings.cleanupRun.title')}</h3>
        <span className="small muted">{st.last_at ? t('settings.cleanupRun.last', { time: fmtTime(st.last_at), count: st.last_runs || 0, size: fmtBytes(st.last_freed || 0) }) : t('settings.cleanupRun.never')}</span>
        <span className="spacer" />
        <button className="small" onClick={() => prev.reload()}>{t('common:actions.refresh')}</button>
        <button className="small danger" disabled={busy || !prev.data?.runs.length} onClick={run}>{busy ? t('settings.cleanupRun.cleaning') : t('settings.cleanupRun.now')}</button>
      </div>
      {done && <p className="small">{done.skipped.length
        ? t('settings.cleanupRun.doneSkipped', { count: done.runs, size: fmtBytes(done.freed), skipped: done.skipped.length, reason: done.skipped[0].reason })
        : t('settings.cleanupRun.done', { count: done.runs, size: fmtBytes(done.freed) })}</p>}
      <p className="small muted">{prev.data ? t('settings.cleanupRun.preview', { count: prev.data.runs.length, size: fmtBytes(prev.data.total_bytes) }) : t('common:loading')} {t('settings.cleanupRun.previewNote')}</p>
      {(prev.data?.runs || []).length > 0 && <DataTable id="admin-cleanup" compact rows={prev.data?.runs || []} rowKey={(x) => x.run_id} empty={t('settings.cleanupRun.empty')}
        columns={[
          { key: 'run_id', label: t('settings.cleanupRun.fields.run'), className: 'mono small' },
          { key: 'flow_name', label: t('settings.cleanupRun.fields.flow') },
          { key: 'created_at', label: t('common:columns.created'), className: 'small', render: (x) => fmtTime(x.created_at) },
          { key: 'bytes', label: t('settings.cleanupRun.fields.files'), className: 'num', render: (x) => (x.bytes == null ? '—' : fmtBytes(x.bytes)) },
        ]} />}
    </div>
  );
}

// [cron, label key (admin:settings.cron.examples.*)]
const CRON_EXAMPLES = [['0 2 * * *', 'daily'], ['0 3 * * 0', 'sundays'], ['0 */6 * * *', 'sixHours'], ['30 1 1 * *', 'monthly']];

/** A cron schedule like a flow's (minute hour day month weekday), with examples and the next run (after Save). */
export function CronField({ value, onChange, disabled, next, timezone }) {
  const { t } = useTranslation('admin');
  return (
    <div>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <input className="mono" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} style={{ width: 180 }} placeholder="0 2 * * *" />
        <select value="" disabled={disabled} onChange={(e) => e.target.value && onChange(e.target.value)} style={{ width: 'auto' }}>
          <option value="">{t('settings.cron.examplesPick')}</option>
          {CRON_EXAMPLES.map(([c, k]) => <option key={c} value={c}>{t(`settings.cron.examples.${k}`)} ({c})</option>)}
        </select>
      </div>
      <div className="help">{t('settings.cron.help', { timezone: offsetLabel(timezone) })}{next ? ` · ${t('settings.cron.next', { time: fmtTime(next) })}` : disabled ? '' : ` · ${t('settings.cron.saveToSee')}`}</div>
    </div>
  );
}

/** The alarm sound: upload an MP3 (2 MB at most), listen to it, remove it; and for which notifications browsers play it. */
function AlarmSound({ info, when, onWhen }) {
  const { t } = useTranslation('admin');
  const [cur, setCur] = useState(info || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = useRef(null);
  const upload = async (f) => {
    if (!f) return;
    setError('');
    if (f.size > 2 * 1024 * 1024) { setError(t('settings.notify.sound.tooBig')); return; }
    setBusy(true);
    try {
      const r = await uploadFile('/admin/notifications/sound', f, { query: { name: f.name } });
      setCur({ ...r, updated_at: new Date().toISOString() });
    } catch (e) { setError(e.message); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  };
  const remove = async () => {
    await api('/admin/notifications/sound', { method: 'DELETE' }).catch((e) => setError(e.message));
    setCur(null);
  };
  return (
    <div>
      <div className="row">
        {cur ? <span className="small"><b>{cur.name}</b> <span className="muted">({fmtBytes(cur.size)})</span></span> : <span className="small muted">{t('settings.notify.sound.none')}</span>}
        <input ref={file} type="file" accept=".mp3,audio/mpeg" style={{ display: 'none' }} onChange={(e) => upload(e.target.files?.[0])} />
        <button className="small" disabled={busy} onClick={() => file.current?.click()}>{busy ? t('settings.notify.sound.uploading') : cur ? t('settings.notify.sound.replace') : t('settings.notify.sound.upload')}</button>
        {cur && <button className="small" onClick={() => playAlarm(new Date(cur.updated_at).getTime())}>▶ {t('settings.notify.sound.play')}</button>}
        {cur && <IconButton icon="trash" danger label={t('settings.notify.sound.remove')} tip={t('settings.notify.sound.remove')} onClick={remove} />}
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <span className="small">{t('settings.notify.sound.when')}</span>
        <select value={when} onChange={(e) => onWhen(e.target.value)}>
          {['all', 'problems', 'off'].map((k) => <option key={k} value={k}>{t(`settings.notify.sound.${k}`)}</option>)}
        </select>
      </div>
      {error && <div className="error small">{error}</div>}
      <div className="help">{t('settings.notify.sound.help')}</div>
    </div>
  );
}

// systems whose accounts can sign in to IDCP; their badge colour and an address hint
const SOURCE_TYPES = ['pmis', 'mattermost'];
const SOURCE_BADGE = { pmis: 'c-teal', mattermost: 'c-indigo' };
const SOURCE_NAME = { pmis: 'PMIS', mattermost: 'Mattermost' };

/** Accounts of other systems that can sign in to IDCP: several can be listed (any mix of kinds), each tried in turn. */
function AccountSources({ list, onChange }) {
  const { t } = useTranslation('admin');
  const upd = (i, patch) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  // the order sources are asked in; moving keeps each source as it is (its token, and the people it made)
  const move = (from, to) => {
    const next = [...list];
    next.splice(to, 0, next.splice(from, 1)[0]);
    return next;
  };
  return (
    <div>
      <div className="sub-panel">
        <h3>{t('settings.accounts.title')}</h3>
        <p className="small muted" style={{ marginTop: 0 }}><Trans t={t} i18nKey="settings.accounts.intro" components={{ b: <b />, i: <i /> }} /></p>
        {list.map((x, i) => <AccountSource key={x.id || `new-${i}`} x={x} onChange={(p) => upd(i, p)} onRemove={() => onChange(list.filter((_, j) => j !== i))}
          onMove={(d) => onChange(move(i, i + d))} first={i === 0} last={i === list.length - 1} />)}
        <div className="row">
          {SOURCE_TYPES.map((k) => <button key={k} className="small" onClick={() => onChange([...list, { type: k, name: '', url: '', token: '', enabled: true }])}>{t('settings.accounts.add', { system: SOURCE_NAME[k] })}</button>)}
        </div>
        <p className="small muted">{t('settings.accounts.more')}</p>
      </div>
    </div>
  );
}

function AccountSource({ x, onChange, onRemove, onMove, first, last }) {
  const { t } = useTranslation('admin');
  const [tested, setTested] = useState(null);
  const [imported, setImported] = useState(null);
  const type = x.type || 'pmis';
  const k = `settings.accounts.${type}`;
  const test = async () => setTested(await api('/admin/accounts/test', { method: 'POST', body: { id: x.id, type, url: x.url, token: x.token } }).catch((e) => ({ ok: false, error: e.message })));
  const doImport = async () => setImported(await api('/admin/accounts/import', { method: 'POST', body: { id: x.id } }).catch((e) => ({ error: e.message })));
  return (
    <div className="card dest" style={{ marginBottom: 10 }}>
      <div className="row" style={{ marginBottom: 4 }}>
        <span className={`badge ${SOURCE_BADGE[type]}`}>{SOURCE_NAME[type]}</span>
        <span className="spacer" />
        {!(first && last) && <>
          <button className="small" disabled={first} title={t('settings.accounts.moveUp')} aria-label={t('settings.accounts.moveUp')} onClick={() => onMove(-1)}>↑</button>
          <button className="small" disabled={last} title={t('settings.accounts.moveDown')} aria-label={t('settings.accounts.moveDown')} onClick={() => onMove(1)}>↓</button>
        </>}
        <IconButton icon="trash" danger label={t('settings.notify.webhook.remove')} tip={t('settings.accounts.removeTip')} onClick={onRemove} />
      </div>
      <p className="small muted" style={{ margin: '4px 0 8px' }}><Trans t={t} i18nKey={`${k}.setup`} components={{ b: <b />, i: <i /> }} /></p>
      <table className="kv"><tbody>
        <tr><td>{t('settings.notify.webhook.name')}</td><td><input value={x.name} placeholder={SOURCE_NAME[type]} onChange={(e) => onChange({ name: e.target.value })} /></td></tr>
        <tr><td>{t('settings.accounts.url')}</td><td><input value={x.url} placeholder={URL_HINT[type]} onChange={(e) => onChange({ url: e.target.value })} /></td></tr>
        <tr><td>{t(`${k}.token`)}</td><td>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input type="password" autoComplete="new-password" value={x.token || ''} placeholder={x.token_set ? t('settings.tokenKept') : type === 'pmis' ? 'pmis_…' : ''} onChange={(e) => onChange({ token: e.target.value })} />
            <button className="small" disabled={!x.url} onClick={test}>{t('settings.notify.webhook.test')}</button>
          </div>
          {tested && <div className={`small ${tested.ok ? 'muted' : 'error'}`}>{tested.ok ? `✓ ${tested.note}` : tested.error}</div>}
          <div className="help">{t(`${k}.tokenHelp`)}</div>
        </td></tr>
        <tr><td>{t('settings.accounts.signIn')}</td><td>
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={x.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} /> {t('settings.accounts.login', { system: SOURCE_NAME[type] })}</label>
          <div className="help">{t('settings.accounts.loginHelp')}</div>
        </td></tr>
        <tr><td>{t('settings.accounts.import')}</td><td>
          <div className="row">
            <button className="small" disabled={!x.id || !x.token_set} onClick={doImport}>{t('settings.accounts.importNow')}</button>
            {imported && <span className={`small ${imported.error ? 'error' : 'muted'}`}>{imported.error || t('settings.accounts.imported', imported)}</span>}
          </div>
          <div className="help">{t('settings.accounts.importHelp')}</div>
        </td></tr>
      </tbody></table>
    </div>
  );
}

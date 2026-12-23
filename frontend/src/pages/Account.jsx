import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, DATE_FORMATS, enc, fmtTime, formatSample } from '../api.js';
import { SOUND_OFF_KEY, soundOff } from '../sound.js';
import { applyTheme, storedTheme, THEMES } from '../theme.js';
import { useAuth } from '../auth.jsx';
import { Badge, useAsync } from '../components.jsx';
import { DataTable, SEARCH_MEMORY_KEY, searchMemoryMinutes } from '../DataTable.jsx';
import { currentLanguage, setLanguage, useLanguages } from '../i18n.js';
import { summaryOf } from '../markdown.js';

/** Your account: name, password, and what you own. */
export default function Account() {
  const { t } = useTranslation(['admin', 'common']);
  const { user, refresh, options } = useAuth();
  const mine = useAsync(() => api('/auth/me/summary'));
  const navigate = useNavigate();
  const [tab, setTab] = useState('flows');
  const [stab, setStab] = useState(user.must_change_password ? 'password' : 'profile'); // settings tab
  const [name, setName] = useState(user.name || '');
  const [nameMsg, setNameMsg] = useState('');
  const [pw, setPw] = useState({ current: '', password: '', again: '' });
  const [pwMsg, setPwMsg] = useState(null); // {kind, text}

  const saveName = async () => {
    setNameMsg('');
    try {
      await api('/auth/me', { method: 'PATCH', body: { name } });
      await refresh();
      setNameMsg(t('account.profile.saved'));
    } catch (e) {
      setNameMsg(e.message);
    }
  };
  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg(null);
    if (pw.password !== pw.again) { setPwMsg({ kind: 'bad', text: t('account.password.differ') }); return; }
    try {
      await api('/auth/password', { method: 'POST', body: { current: pw.current, password: pw.password } });
      setPw({ current: '', password: '', again: '' });
      setPwMsg({ kind: 'ok', text: t('account.password.changed') });
      await refresh();
    } catch (err) {
      setPwMsg({ kind: 'bad', text: err.message });
    }
  };
  const set = (k) => (e) => setPw((p) => ({ ...p, [k]: e.target.value }));

  return (
    <div>
      <h1>{t('account.title')}</h1>
      {user.must_change_password && <div className="banner warn">{t('account.resetBanner')}</div>}
      <div className="card" style={{ marginTop: 16 }}>
        <div className="tabs">
          {['profile', 'password', 'prefs'].map((k) => (
            <button key={k} className={stab === k ? 'on' : ''} onClick={() => setStab(k)}>{t(`account.tabs.${k}`)}</button>
          ))}
        </div>
        {stab === 'profile' && (
          <>
            <table className="kv"><tbody>
              <tr><td>{t('account.profile.userId')}</td><td className="mono">{user.username}</td></tr>
              <tr><td>{t('account.profile.email')}</td><td>{user.email}</td></tr>
              <tr><td>{t('account.profile.role')}</td><td><span className={`badge ${user.role}`}>{t(`common:roles.${user.role}`, { defaultValue: user.role })}</span> <span className="small muted">{t('account.profile.roleNote')}</span></td></tr>
              {user.created_at && <tr><td>{t('account.profile.memberSince')}</td><td>{fmtTime(user.created_at)}</td></tr>}
              <tr><td>{t('account.profile.name')}</td><td>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('account.profile.namePlaceholder')} />
                  <button className="primary" disabled={name === (user.name || '')} onClick={saveName}>{t('common:actions.save')}</button>
                  {nameMsg && <span className="small muted">{nameMsg}</span>}
                </div>
              </td></tr>
            </tbody></table>
          </>
        )}
        {stab === 'password' && (
          <>
            <form onSubmit={changePassword}>
              <table className="kv"><tbody>
                <tr><td>{t('account.password.current')}</td><td><input type="password" value={pw.current} onChange={set('current')} autoComplete="current-password" /></td></tr>
                <tr><td>{t('account.password.new')}</td><td><input type="password" value={pw.password} onChange={set('password')} autoComplete="new-password" placeholder={t('account.password.newPlaceholder', { n: options.password_min_length || 8 })} /></td></tr>
                <tr><td>{t('account.password.again')}</td><td><input type="password" value={pw.again} onChange={set('again')} autoComplete="new-password" /></td></tr>
                <tr><td /><td>
                  <div className="row">
                    <button className="primary" type="submit" disabled={!pw.current || pw.password.length < 8 || !pw.again}>{t('account.password.change')}</button>
                    {pwMsg && <span className={`small ${pwMsg.kind === 'bad' ? 'error' : 'muted'}`}>{pwMsg.text}</span>}
                  </div>
                </td></tr>
              </tbody></table>
            </form>
          </>
        )}
        {stab === 'prefs' && <Preferences />}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="tabs">
          {[['flows', mine.data?.flows.length], ['operators', mine.data?.operators.length], ['runs', mine.data?.runs.length]].map(([k, n]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`account.mine.${k}.tab`)}{n !== undefined ? ` (${n})` : ''}</button>
          ))}
        </div>
        {tab === 'flows' && (
          <DataTable id="my-flows" remember rows={mine.data?.flows} rowKey={(f) => f._id} searchPlaceholder={t('account.mine.flows.search')} empty={t('account.mine.flows.empty')}
            onRowClick={(f) => navigate(`/flows/${f._id}`)} defaultSort={{ key: 'name', dir: 1 }}
            columns={[
              { key: 'name', label: t('common:columns.name'), render: (f) => <Link to={`/flows/${f._id}`}>{f.name}</Link> },
              { key: 'latest_version', label: t('common:columns.version'), render: (f) => (f.latest_version ? `v${f.latest_version}` : <span className="small muted">{t('common:columns.notPublished')}</span>) },
              { key: 'last', label: t('account.fields.lastRun'), sort: (f) => f.last_run?.at || '', render: (f) => (f.last_run ? <><Badge s={f.last_run.status} /> <span className="small muted">{fmtTime(f.last_run.at)}</span></> : <span className="muted small">{t('account.mine.flows.never')}</span>) },
              { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', render: (f) => fmtTime(f.updated_at) },
              { key: 'description', label: t('common:columns.description'), className: 'small', render: (f) => <div className="clamp2">{f.description}</div> },
            ]} />
        )}
        {tab === 'operators' && (
          <DataTable id="my-operators" remember rows={mine.data?.operators} rowKey={(o) => o.name} searchPlaceholder={t('account.mine.operators.search')} empty={t('account.mine.operators.empty')}
            onRowClick={(o) => navigate(`/operators/${enc(o.name)}`)} defaultSort={{ key: 'name', dir: 1 }}
            columns={[
              { key: 'name', label: t('common:columns.name'), render: (o) => <Link to={`/operators/${enc(o.name)}`}>{o.name}</Link> },
              { key: 'kind', label: t('common:columns.kind'), sort: (o) => (o.official ? 'official' : 'custom'), search: (o) => t(`common:badge.${o.official ? 'official' : 'custom'}`),
                render: (o) => <Badge s={o.official ? 'official' : 'custom'}>{t(`common:badge.${o.official ? 'official' : 'custom'}`)}</Badge> },
              { key: 'shape', label: t('account.fields.shape'), render: (o) => <span className={`shape shape-${o.shape}`}>{o.shape}</span> },
              { key: 'latest_version', label: t('common:columns.version') },
              { key: 'updated_at', label: t('common:columns.updated'), className: 'small muted', render: (o) => fmtTime(o.updated_at) },
              { key: 'description', label: t('common:columns.description'), className: 'small', render: (o) => <div className="clamp2">{summaryOf(o.description)}</div> },
            ]} />
        )}
        {tab === 'runs' && (
          <DataTable id="my-runs" remember rows={mine.data?.runs} rowKey={(r) => r._id} searchPlaceholder={t('account.mine.runs.search')} empty={t('account.mine.runs.empty')}
            onRowClick={(r) => navigate(`/runs/${r._id}`)} defaultSort={{ key: 'created', dir: -1 }}
            columns={[
              { key: '_id', label: t('account.fields.run'), render: (r) => <Link className="mono" to={`/runs/${r._id}`}>{r._id}</Link> },
              { key: 'flow_name', label: t('account.fields.flow'), render: (r) => <>{r.flow_name} <span className="small muted">{r.draft ? t('account.mine.runs.workingCopy') : r.flow_version ? `v${r.flow_version}` : ''}</span></> },
              { key: 'status', label: t('common:columns.status'), render: (r) => <Badge s={r.status} /> },
              { key: 'created', label: t('common:columns.created'), className: 'small', sort: (r) => r.created_at, render: (r) => fmtTime(r.created_at) },
            ]} />
        )}
      </div>
    </div>
  );
}

// [minutes, label key (admin:account.prefs.memory.*)]
const MEMORY_CHOICES = [[0, 'never'], [15, 'm15'], [60, 'h1'], [240, 'h4'], [1440, 'd1'], [10080, 'w1']];

/** Preferences kept in this browser: how long tables remember their search, filters and page. */
function Preferences() {
  const languages = useLanguages();
  const { t } = useTranslation('admin');
  const [minutes, setMinutes] = useState(searchMemoryMinutes());
  const pick = (v) => { setMinutes(v); localStorage.setItem(SEARCH_MEMORY_KEY, String(v)); };
  const [lang, setLang] = useState(currentLanguage());
  const { user, refresh } = useAuth();
  const [mute, setMute] = useState(soundOff());
  const [theme, setTheme] = useState(user?.theme || storedTheme());
  const { options } = useAuth();
  const pickFormat = (v) => api('/auth/me', { method: 'PATCH', body: { date_format: v } }).then(refresh).catch(() => {});
  const pickTheme = (v) => { // this browser at once; the account for other browsers
    setTheme(v);
    applyTheme(v);
    api('/auth/me', { method: 'PATCH', body: { theme: v } }).then(refresh).catch(() => {});
  };
  const pickMute = (off) => { setMute(off); if (off) localStorage.setItem(SOUND_OFF_KEY, '1'); else localStorage.removeItem(SOUND_OFF_KEY); };
  const pickLanguage = (code) => { // this browser at once; the account for other browsers
    setLang(code);
    setLanguage(code);
    api('/auth/me', { method: 'PATCH', body: { language: code } }).catch(() => {});
  };
  return (
    <table className="kv"><tbody>
      <tr><td>{t('account.prefs.language')}</td><td>
        <select value={lang} onChange={(e) => pickLanguage(e.target.value)} className="no-i18n">
          {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        </select>
      </td></tr>
      <tr><td>{t('account.prefs.theme.label')}</td><td>
        <div className="seg">
          {THEMES.map((k) => <button key={k} type="button" className={theme === k ? 'on' : ''} onClick={() => pickTheme(k)}>{t(`account.prefs.theme.${k}`)}</button>)}
        </div>
        <div className="help">{t('account.prefs.theme.help')}</div>
      </td></tr>
      <tr><td>{t('account.prefs.dateFormat.label')}</td><td>
        <select value={DATE_FORMATS.includes(user?.date_format) ? user.date_format : 'default'} onChange={(e) => pickFormat(e.target.value)} style={{ width: 'auto' }}>
          <option value="default">{t('account.prefs.dateFormat.default', { sample: formatSample(options.date_format || 'dots') })}</option>
          {DATE_FORMATS.map((f) => <option key={f} value={f}>{formatSample(f)}</option>)}
        </select>
        <div className="help">{t('account.prefs.dateFormat.help')}</div>
      </td></tr>
      <tr><td>{t('account.prefs.rememberSearches')}</td><td>
        <select value={minutes} onChange={(e) => pick(Number(e.target.value))}>
          {MEMORY_CHOICES.map(([v, key]) => <option key={v} value={v}>{t(`account.prefs.memory.${key}`)}</option>)}
        </select>
        <div className="help">{t('account.prefs.rememberHelp')}</div>
      </td></tr>
      <tr><td>{t('account.prefs.sound.label')}</td><td>
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={!mute} onChange={(e) => pickMute(!e.target.checked)} /> {t('account.prefs.sound.check')}</label>
        <div className="help">{t('account.prefs.sound.help')}</div>
      </td></tr>
    </tbody></table>
  );
}

import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken, setToken } from './api.js';
import { applyTheme } from './theme.js';
import { setDateFormat } from './api.js';
import { addLanguages, currentLanguage, i18next, setLanguage } from './i18n.js';
import { loadSaved } from './translations.js';

const AuthCtx = createContext(null);
const RANK = { viewer: 0, engineer: 1, admin: 2 };
const NAMES_KEY = 'idfp.names';

/** An admin's text in a language: texts are {en, zh, fr} (a plain string: older settings); a missing language falls back to English. */
export const pickLang = (v, lang = currentLanguage()) => (v && typeof v === 'object' ? v[lang] || v.en || '' : v || '');
/** The browser tab's title when an admin has not written one (Admin → Settings → Branding & sign-in): the platform name. */
export const defaultTitle = (b, lang = currentLanguage()) => pickLang(b?.name, lang) || i18next.getFixedT(lang, 'common')('brand.subtitle');

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  // every account (email, User ID, disabled): people are shown by their User ID, not their email. Kept for the tab's
  // session, retried when the request fails and fetched again when a page names someone not in it yet (a new account)
  const [people, setPeople] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(NAMES_KEY)) || []; } catch { return []; }
  });
  const namesLoad = useRef({ at: 0, timer: null, tries: 0 });
  const loadNames = () => {
    const s = namesLoad.current;
    clearTimeout(s.timer);
    s.at = Date.now();
    api('/users/names').then((l) => {
      s.tries = 0;
      setPeople(l);
      sessionStorage.setItem(NAMES_KEY, JSON.stringify(l));
    }).catch(() => { // the API dropped the request: try again a little later (2 s, 4 s, … at most 1 min)
      if (getToken()) s.timer = setTimeout(loadNames, Math.min(60_000, 2000 * 2 ** s.tries++));
    });
  };
  useEffect(() => {
    if (user?.email) loadNames();
    return () => clearTimeout(namesLoad.current.timer);
  }, [user?.email]);
  const allNames = useMemo(() => Object.fromEntries(people.map((u) => [u.email, u.username || u.email])), [people]);
  // the accounts that can be chosen (owners, ...): active ones only
  const names = useMemo(() => Object.fromEntries(people.filter((u) => !u.disabled).map((u) => [u.email, u.username || u.email])), [people]);

  // the language saved on the account wins over this browser's earlier choice
  useEffect(() => {
    if (user?.language && user.language !== currentLanguage()) setLanguage(user.language);
  }, [user?.language]);

  // platform defaults the browser needs (Admin → Settings): how long tables remember searches by default, branding, ...
  const [options, setOptions] = useState({});
  const reloadOptions = () => api('/auth/options').then((o) => {
    setOptions(o || {});
    if (o?.search_memory_minutes !== undefined) localStorage.setItem('idfp.table.searchMinutes.default', String(o.search_memory_minutes));
    if (o?.timezone) localStorage.setItem('idfp.timezone', o.timezone);
    if (o?.default_language) localStorage.setItem('idfp.lang.default', o.default_language);
    addLanguages(o?.languages); // languages added in Admin → Settings → Translation
    loadSaved(currentLanguage()); // their texts (and those saved for built-in ones), also on the sign-in page
  }).catch(() => {});
  useEffect(() => { reloadOptions(); }, []);
  // the browser tab: its title and icon follow the branding (and the language)
  const [lang, setLang] = useState(currentLanguage());
  useEffect(() => {
    const onLang = (l) => setLang(l);
    i18next.on('languageChanged', onLang);
    return () => i18next.off('languageChanged', onLang);
  }, []);
  useEffect(() => {
    const b = options.branding;
    if (!b) return;
    document.title = pickLang(b.title, lang) || defaultTitle(b, lang);
    const icon = document.querySelector('link[rel="icon"]');
    if (icon) {
      if (!icon.dataset.builtIn) icon.dataset.builtIn = icon.href;
      icon.href = b.logo || icon.dataset.builtIn;
    }
  }, [options.branding, lang]);

  useEffect(() => { if (user?.theme) applyTheme(user.theme); }, [user?.theme]); // the account's theme (Account → Preferences)

  useEffect(() => {
    const onLogout = () => setUser(null);
    window.addEventListener('idfp:logout', onLogout);
    if (getToken()) api('/auth/me').then(setUser).catch(() => setUser(null)).finally(() => setReady(true));
    else setReady(true);
    return () => window.removeEventListener('idfp:logout', onLogout);
  }, []);

  const login = async (login, password, remember = true) => { // login = the User ID or the email
    const r = await api('/auth/login', { method: 'POST', body: { login, password } });
    setToken(r.token, remember);
    setUser(await api('/auth/me').catch(() => r.user)); // with the preferences (e.g. theme, date format)
  };
  const logout = () => {
    setToken(null);
    setUser(null);
    setPeople([]);
    sessionStorage.removeItem(NAMES_KEY);
  };
  const refresh = () => api('/auth/me').then(setUser);
  /** How to show a person: their User ID (an email if the account is unknown, e.g. deleted). */
  const nameOf = (email) => {
    if (!email) return email;
    if (allNames[email]) return allNames[email];
    // not known yet (an account made after the list was read): read the list again, at most once a minute
    if (user && /@[^\s@]+\.[a-z]{2,}$/i.test(email) && Date.now() - namesLoad.current.at > 60_000) {
      namesLoad.current.at = Date.now();
      setTimeout(loadNames, 0);
    }
    return email;
  };
  const can = (role) => user && RANK[user.role] >= RANK[role];
  /** The server's ownership rule: admins change everything; engineers only what they own. */
  // owner or co-editor (engineers), or an admin; without `editors`: the owner only (deleting, handing over)
  const canEdit = (owner, editors) => !!user && (user.role === 'admin' || (user.role === 'engineer' && (owner === user.email || (editors || []).includes(user.email))));
  // dates and times: the person's format, else the admin's default (set before anything below is drawn)
  setDateFormat(user?.date_format && user.date_format !== 'default' ? user.date_format : options.date_format);
  return <AuthCtx.Provider value={{ user, ready, login, logout, can, canEdit, refresh, nameOf, names, options, reloadOptions }}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);


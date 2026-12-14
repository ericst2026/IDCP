import { useEffect, useState } from 'react';

// Each person's theme (Account → Preferences): light, indigo (an indigo frame, a light work area), dark or system (match the computer).
// Kept in the account (other browsers) and in this browser (applied before sign-in, no flash).
export const THEMES = ['system', 'light', 'indigo', 'dark'];
const KEY = 'idfp.theme';
const EVENT = 'idfp:theme';

const query = () => window.matchMedia('(prefers-color-scheme: dark)');
const current = () => {
  const t = document.documentElement.dataset.theme;
  if (t === 'dark') return 'dark';
  if (t) return 'light'; // light and indigo (its work area is light)
  return query().matches ? 'dark' : 'light';
};

export const storedTheme = () => (THEMES.includes(localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : 'system');

/** Show a theme now and remember it in this browser. 'system': no data-theme, the CSS follows the computer. */
export function applyTheme(theme) {
  const t = THEMES.includes(theme) ? theme : 'system';
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  localStorage.setItem(KEY, t);
  window.dispatchEvent(new Event(EVENT));
}

/** 'dark' or 'light': what is shown now (indigo counts as light), for widgets that need it in JS (CodeMirror, graphs). */
export function useScheme() {
  const [scheme, setScheme] = useState(current);
  useEffect(() => {
    const mq = query();
    const on = () => setScheme(current());
    mq.addEventListener('change', on);
    window.addEventListener(EVENT, on);
    return () => { mq.removeEventListener('change', on); window.removeEventListener(EVENT, on); };
  }, []);
  return scheme;
}

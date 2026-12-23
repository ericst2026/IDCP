/**
 * The UI's language: English (default), 中文, Français, 日本語.
 *
 * The pages are written in English. A translator watches the page and replaces every English text that has a
 * translation (text, placeholder, title, aria-label, tooltip) with the chosen language, and puts the English back
 * when switching to English. Dictionaries: src/locales/<lang>.json (English text → translation); a text without a
 * translation stays English. List the texts to translate with: node scripts/i18n-extract.mjs src
 *
 * Not translated: what people write (names, descriptions, docs pages, code), marked by .doc-body, .op-description,
 * code/pre, CodeMirror editors, or any element with the class no-i18n.
 */
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { useEffect, useState } from 'react';
import zh from './locales/zh.json';
import fr from './locales/fr.json';
import ja from './locales/ja.json';

// Keyed translations (the proper way): src/locales/<lang>/<area>.json, used with useTranslation('<area>') / t('key')
// and <Trans> for sentences with values or tags. The text dictionaries above stay as a safety net for texts not yet
// converted to keys (and for the server's messages).
const files = import.meta.glob('./locales/*/*.json', { eager: true });
const resources = {};
for (const [path, mod] of Object.entries(files)) {
  const [, lng, ns] = /\.\/locales\/([^/]+)\/([^/.]+)\.json$/.exec(path) || [];
  if (lng) (resources[lng] ||= {})[ns] = mod.default || mod;
}
export const NAMESPACES = ['common', 'editor', 'data', 'library', 'admin'];

// the built-in languages (locale files in the source), then those added in Admin → Settings → Translation (addLanguages)
export const LANGUAGES = [['en', 'English'], ['zh', '中文'], ['fr', 'Français'], ['ja', '日本語']];
export const BUILT_IN = LANGUAGES.map(([code]) => code);
/** LANGUAGES for a component: it renders again when languages are added or taken out. */
export function useLanguages() {
  const [list, setList] = useState(() => [...LANGUAGES]);
  useEffect(() => {
    const changed = () => setList([...LANGUAGES]);
    window.addEventListener('idfp:languages', changed);
    return () => window.removeEventListener('idfp:languages', changed);
  }, []);
  return list;
}
const DICTS = { zh, fr, ja };
// the files as built, before texts saved in the app (translate mode) are laid over them
export const FILES = structuredClone(resources);
export const FILE_DICTS = structuredClone(DICTS);
/** The dictionary's English texts (its keys, in any language's file). */
export const dictionaryTexts = () => [...new Set(Object.values(FILE_DICTS).flatMap((d) => Object.keys(d)))];
const KEY = 'idfp.lang';
const ATTRS = ['placeholder', 'title', 'aria-label', 'data-tip'];
const SKIP = '.doc-body, .op-description, code, pre, .cm-editor, .no-i18n, textarea, script, style';

let lang = 'en';
let observer = null;
const original = new WeakMap(); // text node -> its English text
const originalAttr = new WeakMap(); // element -> {attr: English}

/** The language to use: the person's choice, else the platform's default, else the browser's (if supported), else English. */
export function initialLanguage() {
  const chosen = localStorage.getItem(KEY);
  if (chosen && (chosen === 'en' || DICTS[chosen])) return chosen;
  const platform = localStorage.getItem(`${KEY}.default`);
  if (platform && (platform === 'en' || DICTS[platform])) return platform;
  const browser = (navigator.language || 'en').slice(0, 2);
  return DICTS[browser] ? browser : 'en';
}

/**
 * The languages added in the app ([{code, label}], from /auth/options): offered in the language menus, their texts
 * the ones saved in the app (English where none is). A language taken out leaves the menus; its page shows English.
 */
export function addLanguages(list) {
  const want = (Array.isArray(list) ? list : []).filter((l) => l?.code && !BUILT_IN.includes(l.code));
  let changed = false;
  for (let i = LANGUAGES.length - 1; i >= 0; i -= 1) {
    if (!BUILT_IN.includes(LANGUAGES[i][0]) && !want.some((l) => l.code === LANGUAGES[i][0])) {
      delete DICTS[LANGUAGES[i][0]];
      LANGUAGES.splice(i, 1);
      changed = true;
    }
  }
  for (const { code, label } of want) {
    const at = LANGUAGES.findIndex(([c]) => c === code);
    if (at >= 0) {
      if (LANGUAGES[at][1] !== label) { LANGUAGES[at] = [code, label]; changed = true; }
      continue;
    }
    LANGUAGES.push([code, label]);
    DICTS[code] ||= {};
    for (const ns of NAMESPACES) if (!i18next.hasResourceBundle(code, ns)) i18next.addResourceBundle(code, ns, {});
    changed = true;
  }
  if (!changed) return;
  window.dispatchEvent(new Event('idfp:languages'));
  // the person's language may be one just added (or one taken out)
  const next = initialLanguage();
  if (next !== lang) show(next);
}

export const currentLanguage = () => lang;
export { i18next };

/** Translate one English text (for code that builds texts itself: dialogs, alerts). */
export function tr(text) {
  if (lang === 'en' || !text) return text;
  const d = DICTS[lang];
  const key = String(text).replace(/\s+/g, ' ').trim();
  return d[key] || text;
}

const lookup = (english) => {
  const d = DICTS[lang];
  if (!d) return null;
  const key = english.replace(/\s+/g, ' ').trim();
  if (!key) return null;
  if (d[key]) return d[key];
  const m = /^(.*?)([:…])$/.exec(key); // "Name:" when only "Name" is translated
  return m && d[m[1]] ? d[m[1]] + m[2] : null;
};
const skipped = (el) => !el || (el.closest && el.closest(SKIP));

function translateText(node) {
  if (skipped(node.parentElement)) return;
  const english = original.has(node) ? original.get(node) : node.nodeValue;
  if (!original.has(node)) {
    if (!/[A-Za-z]/.test(english)) return;
    original.set(node, english);
  }
  const t = lang === 'en' ? null : lookup(english);
  const want = t ? english.replace(english.trim(), t) : english;
  if (node.nodeValue !== want) node.nodeValue = want;
}

function translateAttrs(el) {
  if (skipped(el)) return;
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const store = originalAttr.get(el) || {};
    const current = el.getAttribute(a);
    // the page changed the attribute itself since: that is the new English text
    if (!(a in store) || (store[`${a}:shown`] !== undefined && current !== store[`${a}:shown`])) store[a] = current;
    const t = lang === 'en' ? null : lookup(store[a]);
    const want = t || store[a];
    store[`${a}:shown`] = want;
    originalAttr.set(el, store);
    if (current !== want) el.setAttribute(a, want);
  }
}

function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  translateAttrs(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) translateText(n);
    else translateAttrs(n);
  }
}

// ---------------------------------------------------------------- texts saved in the app, translate mode

/** Lay the texts saved in the app ({area: {key: text}}, "_dict" for the dictionary) over the files of `lng`. */
export function applySaved(lng, texts) {
  for (const [ns, keys] of Object.entries(texts || {})) {
    for (const [key, text] of Object.entries(keys)) setText(lng, ns, key, text);
  }
  refresh();
}

/** One text of `lng` as shown from now on (empty: the file's text again). */
export function setText(lng, ns, key, text) {
  if (ns === '_dict') {
    DICTS[lng] ||= {};
    if (text) DICTS[lng][key] = text;
    else if (FILE_DICTS[lng]?.[key]) DICTS[lng][key] = FILE_DICTS[lng][key];
    else delete DICTS[lng][key];
    return;
  }
  const file = fileText(lng, ns, key);
  if (text) i18next.addResource(lng, ns, key, text);
  else if (file !== undefined) i18next.addResource(lng, ns, key, file);
  else { // not in the file: English again (i18next's fallback)
    const parts = key.split('.');
    let o = i18next.store?.data?.[lng]?.[ns];
    for (const p of parts.slice(0, -1)) o = o && typeof o === 'object' ? o[p] : undefined;
    if (o && typeof o === 'object') delete o[parts[parts.length - 1]];
  }
}

/** A text as the built file has it (undefined: not there). */
export function fileText(lng, ns, key) {
  if (ns === '_dict') return FILE_DICTS[lng]?.[key];
  let o = FILES[lng]?.[ns];
  for (const p of key.split('.')) o = o && typeof o === 'object' ? o[p] : undefined;
  return typeof o === 'string' ? o : undefined;
}

/** Redraw every text: keyed ones (React) and the dictionary's (the page). */
export function refresh() {
  i18next.changeLanguage(lang);
  translateTree(document.body);
  window.dispatchEvent(new Event('idfp:language'));
}

/** The English text a dictionary-translated text node showed first (null: not one). */
export const originalText = (node) => (original.has(node) ? original.get(node) : null);

// translate mode: each keyed text gets an invisible mark (zero-width characters) naming its key, so Alt+click finds it
const ZW = ['\u200b', '\u200c', '\u200d', '\u2060'];
const OPEN = '\u2063';
const CLOSE = '\u2064';
export const MARK_RE = /\u2063([\u200b\u200c\u200d\u2060]+)\u2064/g;
const marked = []; // mark number -> {ns, key}
const markOf = new Map(); // "ns:key" -> mark number
let marking = false;

const encode = (n) => {
  let s = '';
  do { s = ZW[n % 4] + s; n = Math.floor(n / 4); } while (n > 0);
  return OPEN + s + CLOSE;
};
const decode = (s) => [...s].reduce((n, c) => n * 4 + ZW.indexOf(c), 0);
/** The keys marked in a text: [{ns, key}]. */
export const marksIn = (text) => [...String(text || '').matchAll(MARK_RE)].map((m) => marked[decode(m[1])]).filter(Boolean);
export const unmark = (text) => String(text || '').replace(MARK_RE, '');

i18next.use({
  type: 'postProcessor',
  name: 'idcpMark',
  process(value, key, options, translator) {
    if (!marking || typeof value !== 'string') return value;
    let k = Array.isArray(key) ? key[0] : key;
    const def = translator?.options?.defaultNS;
    let list = [options?.ns || def || 'common'].flat();
    if (typeof k === 'string' && k.includes(':')) [list, k] = [[k.slice(0, k.indexOf(':'))], k.slice(k.indexOf(':') + 1)];
    // the area that has the key in English (useTranslation(['admin', 'common']) looks in both)
    const has = (n) => ['', '_other', '_one'].some((x) => i18next.getResource('en', n, k + x) !== undefined);
    const ns = list.find(has) || list[0];
    const id = `${ns}:${k}`;
    if (!markOf.has(id)) { markOf.set(id, marked.length); marked.push({ ns, key: k }); }
    return value + encode(markOf.get(id));
  },
});

/** Translate mode on or off: marks on every keyed text, redrawn. */
export function setMarking(on) {
  marking = Boolean(on);
  i18next.options.postProcess = marking ? ['idcpMark'] : [];
  refresh();
}
export const isMarking = () => marking;

/** Switch the language: remembered in this browser, applied to the whole page now and to everything shown later. */
export function setLanguage(next) {
  // a language not known yet (added in the app, its list not loaded yet) is remembered: addLanguages shows it
  if (next) localStorage.setItem(KEY, next);
  show(next);
}
function show(next) {
  lang = next === 'en' || DICTS[next] || resources[next] ? next : 'en';
  i18next.changeLanguage(lang);
  document.documentElement.lang = lang;
  translateTree(document.body);
  window.dispatchEvent(new Event('idfp:language'));
}

/** Start translating (once, at start-up). */
export function startTranslator() {
  lang = initialLanguage();
  i18next.use(initReactI18next).init({
    resources, lng: lang, fallbackLng: 'en', ns: NAMESPACES, defaultNS: 'common',
    interpolation: { escapeValue: false }, returnNull: false,
  });
  document.documentElement.lang = lang;
  translateTree(document.body);
  if (observer) return;
  observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'characterData') {
        // React changed a text: its new value is the English one
        if (original.has(r.target) && r.target.nodeValue !== (lang === 'en' ? original.get(r.target) : lookup(original.get(r.target)))) {
          original.delete(r.target);
        }
        translateText(r.target);
      } else if (r.type === 'attributes') {
        translateAttrs(r.target);
      } else {
        r.addedNodes.forEach(translateTree);
      }
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

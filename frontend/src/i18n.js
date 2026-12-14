/**
 * The UI's language: English (default), 中文, Français.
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
import zh from './locales/zh.json';
import fr from './locales/fr.json';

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

export const LANGUAGES = [['en', 'English'], ['zh', '中文'], ['fr', 'Français']];
const DICTS = { zh, fr };
const LOCALES = { en: 'en-US', zh: 'zh-CN', fr: 'fr-FR' };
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

export const currentLanguage = () => lang;
export { i18next };
export const currentLocale = () => LOCALES[lang] || undefined;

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

/** Switch the language: remembered in this browser, applied to the whole page now and to everything shown later. */
export function setLanguage(next) {
  lang = next === 'en' || DICTS[next] || resources[next] ? next : 'en';
  localStorage.setItem(KEY, lang);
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

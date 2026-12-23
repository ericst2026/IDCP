/**
 * The server's messages (errors, notifications) in the reader's language. The code writes English; this turns a
 * finished English text back into its template (locales/messages.json) and fills the translation with the same
 * values. Values that are themselves known texts (`flow "x"`) are translated too; unknown texts stay English.
 *
 * The file has a column for each language with files in the source (LANGS). Texts saved in the app (Admin →
 * Settings → Translation, routes/i18n.js: areas "_server" for the messages, "_words" for the words) are laid over
 * them, for those languages and for any added one; kept here in memory (loadServerTexts, setServerText).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LANGS = ['zh', 'fr', 'ja']; // column order in messages.json (a missing column: English)
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'locales', 'messages.json');
const { messages = {}, words = {} } = JSON.parse(fs.readFileSync(file, 'utf8'));

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Templates with placeholders, most specific (most fixed text) first. */
const patterns = Object.keys(messages)
  .filter((k) => /\{\d+(\|w)?\}/.test(k) && k.replace(/\{\d+(\|w)?\}/g, '').replace(/[^\p{L}]/gu, '').length >= 4)
  .map((k) => {
    const order = [];
    const re = new RegExp(`^${k.split(/(\{\d+(?:\|w)?\})/).map((part) => {
      const m = part.match(/^\{(\d+)(?:\|w)?\}$/);
      if (!m) return escapeRe(part);
      order.push(Number(m[1]));
      return '([\\s\\S]*?)';
    }).join('')}$`);
    return { key: k, re, order, fixed: k.replace(/\{\d+(\|w)?\}/g, '').length };
  })
  .sort((a, b) => b.fixed - a.fixed);

/** Texts saved in the app: lang -> {_server: {English template: text}, _words: {word: text}}. */
const saved = new Map();
export const SERVER_AREAS = ['_server', '_words'];

/** One saved text from now on (empty: the file's again). */
export function setServerText(lang, ns, key, text) {
  if (!SERVER_AREAS.includes(ns)) return;
  const l = saved.get(lang) || { _server: {}, _words: {} };
  if (text) l[ns][key] = text;
  else delete l[ns][key];
  saved.set(lang, l);
}

/** Read every saved server text (at start-up): `entries` is the ui_translations collection. */
export async function loadServerTexts(entries) {
  saved.clear();
  for (const e of await entries.find({ ns: { $in: SERVER_AREAS }, text: { $ne: '' } }).toArray()) setServerText(e.lang, e.ns, e.key, e.text);
}

/** The server's texts to translate, with what the file has for `lang`: [{ns, key, english, file}]. */
export function serverTexts(lang) {
  const c = LANGS.indexOf(lang);
  const file = (v) => (c >= 0 && v?.[c] ? v[c] : undefined);
  return [
    ...Object.entries(messages).map(([key, v]) => ({ ns: '_server', key, english: key, file: file(v) })),
    ...Object.entries(words).map(([key, v]) => ({ ns: '_words', key, english: key, file: file(v) })),
  ];
}

/** The language code (en, zh, es, …) from a language code or an Accept-Language header; null: English. */
export function langOf(header) {
  const first = String(header || '').split(',')[0].trim().toLowerCase().split(/[-_;]/)[0];
  return /^[a-z]{2,3}$/.test(first) && first !== 'en' ? first : null;
}

const message = (key, lang) => saved.get(lang)?._server[key] ?? messages[key]?.[LANGS.indexOf(lang)];
const word = (key, lang) => saved.get(lang)?._words[key] ?? words[key]?.[LANGS.indexOf(lang)];

function fill(template, values, lang, depth) {
  return template.replace(/\{(\d+)(\|w)?\}/g, (_, n, w) => {
    const v = values[Number(n)] ?? '';
    if (w) return word(v, lang) ?? v;
    return depth < 3 ? tr(v, lang, depth + 1) : v;
  });
}

function tr(text, lang, depth) {
  if (!text) return text;
  const exact = message(text, lang);
  if (exact) return exact;
  // several problems joined by "; ": each on its own, when every part is known
  if (depth < 3 && text.includes('; ')) {
    const parts = text.split('; ');
    const done = parts.map((x) => tr(x, lang, depth + 1));
    if (done.every((x, i) => x !== parts[i])) return done.join(lang === 'zh' || lang === 'ja' ? '；' : lang === 'fr' ? ' ; ' : '; ');
  }
  for (const p of patterns) {
    const m = text.match(p.re);
    if (!m) continue;
    const values = [];
    p.order.forEach((n, i) => { values[n] = m[i + 1]; });
    const target = message(p.key, lang);
    if (target) return fill(target, values, lang, depth);
  }
  return text;
}

/** Translate one English message for `lang` (a language without its texts, or English: unchanged). */
export function translate(text, lang) {
  if (!lang || lang === 'en' || typeof text !== 'string') return text;
  if (LANGS.indexOf(lang) < 0 && !saved.has(lang)) return text;
  try {
    return tr(text, lang, 0);
  } catch {
    return text;
  }
}

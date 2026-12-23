/**
 * The server's messages (errors, notifications) in the reader's language. The code writes English; this turns a
 * finished English text back into its template (locales/messages.json) and fills the translation with the same
 * values. Values that are themselves known texts (`flow "x"`) are translated too; unknown texts stay English.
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

/** 'zh' | 'fr' | 'ja' | null (English) from a language code or an Accept-Language header. */
export function langOf(header) {
  const first = String(header || '').split(',')[0].trim().toLowerCase().slice(0, 2);
  return LANGS.includes(first) ? first : null;
}

function fill(template, values, col, depth) {
  return template.replace(/\{(\d+)(\|w)?\}/g, (_, n, w) => {
    const v = values[Number(n)] ?? '';
    if (w) return words[v]?.[col] ?? v;
    return depth < 3 ? tr(v, col, depth + 1) : v;
  });
}

function tr(text, col, depth) {
  if (!text) return text;
  const exact = messages[text]?.[col];
  if (exact) return exact;
  // several problems joined by "; ": each on its own, when every part is known
  if (depth < 3 && text.includes('; ')) {
    const parts = text.split('; ');
    const done = parts.map((x) => tr(x, col, depth + 1));
    if (done.every((x, i) => x !== parts[i])) return done.join(LANGS[col] === 'fr' ? ' ; ' : '；');
  }
  for (const p of patterns) {
    const m = text.match(p.re);
    if (!m) continue;
    const values = [];
    p.order.forEach((n, i) => { values[n] = m[i + 1]; });
    const target = messages[p.key][col];
    if (target) return fill(target, values, col, depth);
  }
  return text;
}

/** Translate one English message for `lang` ('zh', 'fr', 'ja'; anything else: unchanged). */
export function translate(text, lang) {
  const col = LANGS.indexOf(lang);
  if (col < 0 || typeof text !== 'string') return text;
  try {
    return tr(text, col, 0);
  } catch {
    return text;
  }
}

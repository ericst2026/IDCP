/**
 * Texts saved in the app over the built locale files (server: routes/i18n.js), and what Admin → Settings →
 * Translation and translate mode need: every text with its English, what a language is missing, a glossary.
 */
import { api } from './api.js';
import { applySaved, currentLanguage, dictionaryTexts, FILES, fileText, NAMESPACES } from './i18n.js';

const loaded = new Set();

/** Lay the saved texts of the UI's language over its files (once per language; again with force). */
export async function loadSaved(lang = currentLanguage(), force = false) {
  if (lang === 'en' || (loaded.has(lang) && !force)) return;
  loaded.add(lang);
  try {
    const r = await api(`/i18n/overrides/${lang}`);
    applySaved(lang, r.texts);
  } catch {
    loaded.delete(lang); // try again next time
  }
}

const PLURAL = /_(zero|one|two|few|many|other)$/;

/** The plural forms a language needs (ja: other; en: one, other; ...). */
export const pluralForms = (lang) => new Intl.PluralRules(lang).resolvedOptions().pluralCategories;

/** Every key of an area's English file, flattened: [{key, english}] ("a.b.c"). */
function flat(obj, prefix = '') {
  const out = [];
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') out.push(...flat(v, key));
    else if (typeof v === 'string') out.push({ key, english: v });
  }
  return out;
}

/**
 * The texts `lang` needs, with their English: [{ns, key, english, base, form}]. A plural key gives one text per form
 * the language uses (Japanese: only `_other`), from the English form of the same name, else `_other`.
 */
export function textsFor(lang) {
  const forms = pluralForms(lang);
  const out = [];
  for (const ns of NAMESPACES) {
    const en = flat(FILES.en?.[ns]);
    const plural = new Map();
    for (const e of en) {
      const m = PLURAL.exec(e.key);
      if (m) {
        const base = e.key.slice(0, -m[0].length);
        if (!plural.has(base)) plural.set(base, {});
        plural.get(base)[m[1]] = e.english;
      } else out.push({ ns, key: e.key, english: e.english });
    }
    for (const [base, f] of plural) {
      for (const form of forms) out.push({ ns, key: `${base}_${form}`, english: f[form] || f.other || Object.values(f)[0], base, form });
    }
  }
  for (const english of dictionaryTexts()) out.push({ ns: '_dict', key: english, english });
  return out;
}

/** The text `lang` shows now for a key: the saved one, else the file's (undefined: English is shown). */
export function shownText(lang, ns, key, saved) {
  const s = saved?.get(`${ns}|${key}`);
  if (s?.text) return s.text;
  return fileText(lang, ns, key);
}

/**
 * Per area: how many texts are in the files, saved (reviewed / drafts) and missing; plus the missing ones. `server`:
 * the server's own texts (GET /i18n/server-texts/:lang: [{ns: _server | _words, key, english, file}]), counted too.
 */
export function progress(lang, entries, server = []) {
  const saved = new Map((entries || []).map((e) => [`${e.ns}|${e.key}`, e]));
  const areas = {};
  const missing = [];
  const inFile = (t) => ('file' in t ? t.file !== undefined && t.file !== null : fileText(lang, t.ns, t.key) !== undefined);
  for (const t of [...textsFor(lang), ...server]) {
    const a = (areas[t.ns] ||= { total: 0, file: 0, reviewed: 0, draft: 0, missing: 0 });
    a.total += 1;
    const s = saved.get(`${t.ns}|${t.key}`);
    if (s?.text) a[s.state === 'draft' ? 'draft' : 'reviewed'] += 1;
    else if (inFile(t)) a.file += 1;
    else {
      a.missing += 1;
      missing.push(t);
    }
  }
  return { areas, missing };
}

/**
 * Short texts (a few words) with their translation in `lang`, to keep the platform's words the same everywhere: the
 * reviewed saved ones first, then the files' (common area and the dictionary).
 */
export function glossary(lang, entries, max = 200) {
  const out = {};
  const short = (s) => s && s.length <= 30 && s.split(/\s+/).length <= 3 && !/[{<]/.test(s);
  for (const e of entries || []) {
    if (Object.keys(out).length >= max) break;
    if (e.state === 'reviewed' && short(e.english) && e.text) out[e.english] = e.text;
  }
  for (const t of textsFor(lang)) {
    if (Object.keys(out).length >= max) break;
    if ((t.ns !== 'common' && t.ns !== '_dict') || !short(t.english) || out[t.english]) continue;
    const v = fileText(lang, t.ns, t.key);
    if (v) out[t.english] = v;
  }
  return out;
}

/** The built files of `lang` as the export sends them: {files: {area: {...}}, dict: {English: text}}. */
export function filesOf(lang) {
  const dict = {};
  for (const english of dictionaryTexts()) {
    const v = fileText(lang, '_dict', english);
    if (v !== undefined) dict[english] = v;
  }
  // every area, also those the language has no file for yet (a language added in the app has none)
  return { files: { ...Object.fromEntries(NAMESPACES.map((ns) => [ns, {}])), ...structuredClone(FILES[lang] || {}) }, dict };
}

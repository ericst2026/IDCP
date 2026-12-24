/**
 * Docs pages in other languages. English is the source; a translation is kept on the page itself
 * (docs.translations.<lang> = {title, body, source_sha, at, by, machine, reviewed, kept_english}), under the same
 * address. Readers get their UI language when there is a translation, else English (GET /docs/:slug?lang=).
 *
 * Machine translations use the translation servers of Admin → Settings → Translation (as the UI's texts do). A page
 * is cut into parts (headings and paragraphs; code blocks are never sent), each part is translated as Markdown and
 * checked: the same headings, inline code, link addresses and HTML comments must come back. A part that fails twice
 * stays in English (`kept_english` counts them). Translations a person saved are never replaced by a run for all
 * pages; they show as outdated when the English page changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { col } from '../config/db.js';
import { chat, modelSettings } from '../routes/i18n.js';
import { languageName } from '../utils/languages.js';
import { HttpError, sha256 } from '../utils/util.js';
import { queueSearch } from './searchOutbox.js';

const docs = () => col('docs');
const PART_CHARS = Number(process.env.IDFP_DOCS_PART_CHARS) || 3000;

/** The fingerprint of a page's English text: a translation made from other text is outdated. */
export const sourceSha = (page) => sha256(`${page.title || ''}\n${page.body || ''}`).slice(0, 16);

/** A translation's state for a page: {machine, reviewed, outdated, at, by, kept_english}. */
export function translationState(page, tr) {
  if (!tr) return null;
  return { machine: Boolean(tr.machine), reviewed: Boolean(tr.reviewed), outdated: tr.source_sha !== sourceSha(page), at: tr.at, by: tr.by,
    kept_english: tr.kept_english || 0 };
}

/** The headings of a Markdown text in order (outside code blocks), as written: "## Title". */
export function headingsOf(md) {
  const out = [];
  let fence = false;
  for (const line of String(md || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^#{1,6}\s/.test(line)) out.push(line.trim());
  }
  return out;
}

/** A page cut into parts: code blocks alone (not translated), the rest in pieces of about PART_CHARS, cut at headings
 *  or blank lines. Joining the parts gives the text back exactly. */
export function partsOf(md) {
  const lines = String(md || '').split('\n');
  const parts = [];
  let cur = [];
  let size = 0;
  const flush = () => { if (cur.length) parts.push({ code: false, text: cur.join('\n') }); cur = []; size = 0; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) { // a code block, to its closing fence
      flush();
      const block = [line];
      for (i += 1; i < lines.length; i++) { block.push(lines[i]); if (/^\s*(```|~~~)/.test(lines[i])) break; }
      parts.push({ code: true, text: block.join('\n') });
      continue;
    }
    const heading = /^#{1,6}\s/.test(line);
    const blank = !line.trim();
    if (cur.length && ((heading && size > PART_CHARS / 3) || (blank && size > PART_CHARS))) flush();
    cur.push(line);
    size += line.length + 1;
  }
  flush();
  return parts;
}

/** What must come back unchanged from a translated part: headings' levels, inline code, link addresses, comments. */
export function marksOf(md) {
  const text = String(md || '');
  const levels = headingsOf(text).map((h) => h.match(/^#+/)[0].length).join(',');
  const code = (text.match(/`[^`\n]+`/g) || []).sort().join('\u0001');
  const links = (text.match(/\]\(([^)\s]+)\)/g) || []).sort().join('\u0001');
  const comments = (text.match(/<!--[\s\S]*?-->/g) || []).sort().join('\u0001');
  return `${levels}|${code}|${links}|${comments}`;
}

export const DOCS_PROMPT = [
  'You translate a page of the documentation of IDCP, a data platform (flows of steps that process data on a Ray cluster, runs, operators, datasets, storage, data quality checks), from English into {language}.',
  'The user message is one part of the page, in Markdown. Translate it as a native speaker writes good technical documentation: clear and natural.',
  'Keep the Markdown exactly: the same headings (# signs), lists, tables (| and the --- lines), bold and italics, line breaks and blank lines.',
  'Never change: text inside backticks (`code`), link addresses (the part in parentheses after [text]), HTML comments, file paths, commands, parameter names, and product names (IDCP, Ray, MongoDB, S3, Parquet, vLLM …). Translate the words of a link ([text]) but keep its address.',
  'Use these words for the screens and menus of IDCP, so the page matches what people see: {glossary}',
  'Answer with the translated Markdown only: no other words, no code fences around it.',
].join('\n');

/** English menu words and their translation (the sidebar, as the language has it): the same words in the docs. */
async function glossaryOf(lang) {
  const out = {};
  const dir = process.env.IDFP_LOCALES_DIR;
  try {
    if (dir) {
      const en = JSON.parse(fs.readFileSync(path.join(dir, 'en', 'common.json'), 'utf8')).nav || {};
      const tr = JSON.parse(fs.readFileSync(path.join(dir, lang, 'common.json'), 'utf8')).nav || {};
      for (const [k, v] of Object.entries(en)) if (tr[k]) out[v] = tr[k];
    }
  } catch { /* no files for this language */ }
  for (const e of await col('ui_translations').find({ lang, ns: 'common', key: /^nav\./, text: { $ne: '' } }).toArray()) {
    if (e.english) out[e.english] = e.text;
  }
  return out;
}

/** One part translated (or null when the model's answer failed the checks twice). */
async function translatePart(t, server, system, text) {
  const want = marksOf(text);
  for (let attempt = 0; attempt < 2; attempt++) {
    const extra = attempt ? '\n\nYour last answer changed a heading, `code`, a link address or a comment: keep every one exactly as in the English.' : '';
    let answer = await chat(t, server, [{ role: 'system', content: system + extra }, { role: 'user', content: text }]);
    answer = answer.replace(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/, '$1');
    if (answer.trim() && marksOf(answer) === want) {
      // keep the part's own blank lines at its ends (parts are joined with a line break)
      const lead = text.match(/^\n*/)[0];
      const trail = text.match(/\n*$/)[0];
      return lead + answer.trim() + trail;
    }
  }
  return null;
}

/** A page translated into `lang` by the model: {title, body, kept_english}. `progress(done, total)` after each part. */
export async function translatePage(page, lang, progress = () => {}) {
  const t = await modelSettings();
  const language = await languageName(lang);
  const glossary = await glossaryOf(lang);
  const words = Object.entries(glossary).map(([en, tr]) => `${en} = ${tr}`).join('; ') || '(none given)';
  const system = DOCS_PROMPT.replaceAll('{language}', language).replace('{glossary}', words);
  const parts = partsOf(page.body);
  const todo = parts.map((p, i) => ({ ...p, i })).filter((p) => !p.code && p.text.trim());
  const out = parts.map((p) => p.text);
  let kept = 0;
  let done = 0;
  let next = 0;
  // the servers that are on share the parts
  const worker = async (server) => {
    while (next < todo.length) {
      const p = todo[next++];
      const tr = await translatePart(t, server, system, p.text);
      if (tr === null) kept += 1; else out[p.i] = tr;
      progress(++done, todo.length + 1);
    }
  };
  // each server takes `concurrency` parts at a time (Settings → Translation)
  const each = Math.max(1, Math.min(32, Number(t.concurrency) || 1));
  await Promise.all(t.pool.flatMap((server) => Array.from({ length: each }, () => worker(server))));
  const titleSystem = `${system}\nThis part is the page's title: answer with the translated title only, one line.`;
  const title = (await chat(t, t.pool[0], [{ role: 'system', content: titleSystem }, { role: 'user', content: page.title }])).split('\n')[0].replace(/^#+\s*/, '').trim();
  progress(todo.length + 1, todo.length + 1);
  return { title: title || page.title, body: out.join('\n'), kept_english: kept };
}

/** Save a translation of a page. */
export async function saveTranslation(page, lang, tr, by) {
  const value = { title: String(tr.title || '').trim().slice(0, 200) || page.title, body: String(tr.body ?? ''), source_sha: sourceSha(page), at: new Date(), by,
    machine: Boolean(tr.machine), reviewed: Boolean(tr.reviewed), kept_english: tr.kept_english || 0 };
  await docs().updateOne({ _id: page._id }, { $set: { [`translations.${lang}`]: value } });
  await queueSearch('doc', page.slug);
  return value;
}

// ---------------------------------------------------------------- runs over many pages (one per language at a time)

const jobs = new Map(); // lang -> {state, only, pages, done, current, part, errors, started_at, finished_at, by}

export const translationJob = (lang) => jobs.get(lang) || null;

/**
 * Translate pages into `lang` in the background. only: 'missing' (pages without a translation), 'outdated' (default:
 * also machine translations whose English changed), or 'all' (every page again, except translations a person saved).
 * slugs: only these pages; with force, a person's translation is replaced too.
 */
export async function startTranslation(lang, { only = 'outdated', slugs = null, force = false } = {}, by) {
  if (jobs.get(lang)?.state === 'running') throw new HttpError(409, `pages are being translated into ${lang} already`);
  await modelSettings(); // no server: refused now, not in the background
  const filter = { deleted: { $ne: true }, ...(Array.isArray(slugs) && slugs.length ? { slug: { $in: slugs.map(String) } } : {}) };
  const pages = (await docs().find(filter, { projection: { slug: 1, title: 1, body: 1, [`translations.${lang}`]: 1 } }).sort({ order: 1, title: 1 }).toArray())
    .filter((p) => {
      const tr = p.translations?.[lang];
      if (!tr) return true;
      if (!tr.machine && !force) return false; // a person's translation
      if (force || only === 'all') return true;
      return only === 'outdated' && tr.source_sha !== sourceSha(p);
    }).map((p) => p.slug);
  const job = { state: 'running', only, pages, done: 0, current: null, part: null, errors: [], started_at: new Date(), finished_at: null, by, stop: false };
  jobs.set(lang, job);
  (async () => {
    for (const slug of pages) {
      if (job.stop) break;
      job.current = slug;
      job.part = null;
      try {
        const page = await docs().findOne({ slug, deleted: { $ne: true } });
        if (!page) continue;
        const tr = await translatePage(page, lang, (d, n) => { job.part = { done: d, total: n }; });
        await saveTranslation(page, lang, { ...tr, machine: true, reviewed: false }, by);
      } catch (e) {
        job.errors.push({ slug, error: String(e.message || e).slice(0, 500) });
      }
      job.done += 1;
    }
    job.state = job.stop ? 'stopped' : 'done';
    job.current = null;
    job.part = null;
    job.finished_at = new Date();
  })();
  return job;
}

export function stopTranslation(lang) {
  const job = jobs.get(lang);
  if (job?.state === 'running') job.stop = true;
  return job || null;
}

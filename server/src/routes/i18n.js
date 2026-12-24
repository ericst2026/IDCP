/**
 * UI translations made in the app (translate mode, Admin → Settings → Translation).
 *
 * The web app's texts live in its locale files (frontend/src/locales/<lang>/<area>.json, keyed; <lang>.json, the
 * English-text dictionary), built into the page. What admins save here is kept in MongoDB (ui_translations) and laid
 * over those files for everyone at sign-in, at once; Export writes the files with them merged, to put back in the
 * source. A model (OpenAI-compatible chat servers such as vLLM; several share the work) suggests translations, one
 * text or all missing ones.
 *
 * An entry: {lang, ns (area, or "_dict" for the dictionary), key, text, state: draft | reviewed, english (the English
 * text it was made from), source: person | model, by, at}. The server's own messages (errors, notifications) are the
 * areas "_server" (keyed by their English template, from locales/messages.json) and "_words" (the words it puts in
 * them): the server lays them over the file's column itself (utils/i18n.js), for every language.
 */
import express, { Router } from 'express';
import yauzl from 'yauzl';
import yazl from 'yazl';
import fs from 'node:fs';
import path from 'node:path';
import { col } from '../config/db.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { settings, updateSettings } from '../services/settings.js';
import { open } from '../services/secrets.js';
import { HttpError } from '../utils/util.js';
import { allLanguages, languageName, SOURCE_LANGUAGES, uiLanguages } from '../utils/languages.js';
import { SERVER_AREAS, serverTexts, setServerText } from '../utils/i18n.js';

const r = Router();
/** The routes anyone may call, signed in or not (the sign-in page shows added languages too). */
export const publicI18n = Router();
const admin = requireRole('admin');
const entries = () => col('ui_translations');
const DICT = '_dict'; // the English-text dictionary (src/locales/<lang>.json)
const target = async (lang) => {
  const all = (await allLanguages()).filter((l) => l !== 'en');
  if (!all.includes(lang)) throw new HttpError(400, `not a language to translate into: ${lang} (${all.join(', ')})`);
  return lang;
};
const idOf = (lang, ns, key) => `${lang}|${ns}|${key}`;
const area = (ns) => {
  const v = String(ns || '');
  if (v !== DICT && !SERVER_AREAS.includes(v) && !/^[a-z][a-z0-9_-]{0,40}$/.test(v)) throw new HttpError(400, `not a text area: ${v}`);
  return v;
};

/** {{name}}, {0}, {0|w}, <b>, </1>, <br/>: what a translation must keep exactly. */
export const marks = (s) => (String(s || '').match(/\{\{[^}]+\}\}|\{\d+(\|w)?\}|<\/?[a-zA-Z0-9]+\s*\/?>/g) || []).sort().join(' ');

// ---------------------------------------------------------------- what the page lays over its files

/** Everyone: the saved texts of one language, {area: {key: text}} (the page merges them over its own files). */
publicI18n.get('/i18n/overrides/:lang', async (req, res) => {
  const lang = req.params.lang;
  if (!(await allLanguages()).includes(lang)) throw new HttpError(404, 'unknown language');
  const texts = {};
  for (const e of await entries().find({ lang, text: { $ne: '' }, ns: { $nin: SERVER_AREAS } }, { projection: { ns: 1, key: 1, text: 1 } }).toArray()) (texts[e.ns] ||= {})[e.key] = e.text;
  res.json({ lang, texts });
});

/** Admins: the server's own texts (messages, words) to translate, with what its file has for `lang`. */
r.get('/i18n/server-texts/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  res.json({ lang, texts: serverTexts(lang) });
});

/** Admins: every saved entry of one language, with its state (draft or reviewed), who and when. */
r.get('/i18n/entries/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  const list = await entries().find({ lang }, { projection: { _id: 0 } }).toArray();
  res.json({ lang, entries: list, bulk: jobs.get(lang) || null });
});

/** Admins: save one text (empty: remove the saved one; the file's text shows again). */
r.put('/i18n/entries/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  const b = req.body || {};
  const ns = area(b.ns);
  const key = String(b.key || '').slice(0, 2000);
  if (!key) throw new HttpError(400, 'which text: give its key');
  const text = String(b.text ?? '').slice(0, 20_000);
  const english = String(b.english ?? '').slice(0, 20_000);
  if (text && english && marks(text) !== marks(english)) {
    throw new HttpError(400, `the translation must keep the same values and tags as the English text: ${marks(english) || 'none'} (it has ${marks(text) || 'none'})`);
  }
  if (!text) {
    await entries().deleteOne({ _id: idOf(lang, ns, key) });
  } else {
    await entries().updateOne({ _id: idOf(lang, ns, key) }, { $set: { lang, ns, key, text, english, state: b.state === 'draft' ? 'draft' : 'reviewed', source: 'person', by: req.user.email, at: new Date() } }, { upsert: true });
  }
  setServerText(lang, ns, key, text);
  await audit(req.user.email, 'translation.save', `${lang} ${ns}:${key}`, text ? { state: b.state === 'draft' ? 'draft' : 'reviewed' } : { removed: true });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- the model

/** The translation settings, with `pool`: the servers that are on ({url, model, api_key}). */
export async function modelSettings(all = false) {
  const t = (await settings()).translation || {};
  const servers = Array.isArray(t.servers) ? t.servers.filter((x) => x.url && x.model) : [];
  const pool = all ? servers : servers.filter((x) => x.enabled !== false);
  if (!pool.length) throw new HttpError(400, 'no translation model yet: an admin sets it in Admin → Settings → Translation');
  return { ...t, pool };
}

let turn = 0; // which server answers the next single request (they take turns)

/** One chat request to one server; its answer's text (a model's <think> part removed). */
export async function chat(t, server, messages) {
  let extra = {};
  try { extra = t.extra ? JSON.parse(t.extra) : {}; } catch { extra = {}; }
  const headers = { 'Content-Type': 'application/json' };
  const key = server.api_key ? open(server.api_key) : '';
  if (key) headers.Authorization = `Bearer ${key}`;
  let res;
  try {
    res = await fetch(`${server.url}/chat/completions`, {
      method: 'POST', headers, signal: AbortSignal.timeout((t.timeout_s || 300) * 1000),
      body: JSON.stringify({ model: server.model, messages, temperature: Number(t.temperature) || 0, ...extra }),
    });
  } catch (e) {
    throw new HttpError(502, `the translation model at ${server.url} did not answer: ${e.cause?.message || e.message}`);
  }
  const body = await res.text();
  if (!res.ok) throw new HttpError(502, `the translation model at ${server.url} answered ${res.status}: ${body.slice(0, 500)}`);
  let content = '';
  try { content = JSON.parse(body).choices?.[0]?.message?.content || ''; } catch { /* not JSON */ }
  return String(content).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** The model's answer as a JSON object (also when it wrapped it in ```json fences or added words around it). */
function jsonOf(text) {
  const s = text.replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(s); } catch { /* look inside */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch { /* not JSON */ }
  }
  return null;
}

/**
 * What the model is told (the system message): the server's own prompt, else the shared one (Admin → Settings →
 * Translation), else this one. {language} becomes the language's English name. The texts follow as the user message,
 * JSON: {glossary: {English: translation}, texts: [{id, text, key, screen?, element?, nearby?}]}; the answer must be
 * one JSON object, each text's id as the key and its translation as the value.
 */
export const DEFAULT_PROMPT = [
  'You translate the user interface of IDCP, a data platform (flows of steps that process data on a Ray cluster, runs, operators, datasets, storage, data quality checks), from English into {language}.',
  'You get JSON: "texts", each with its "id", its English "text", and where it is used ("key", and "screen", "element", "nearby" texts when known), and a "glossary" of words already translated.',
  'Each text is one label, button, title, tooltip, message or help text of a screen. Translate it as a native speaker would write that screen: short, natural, consistent.',
  'Keep exactly, unchanged: placeholders such as {{name}} and {0}, tags such as <b>…</b>, <1>…</1> and <br/>, line breaks, and product names (IDCP, Ray, MongoDB, S3, Parquet, vLLM …).',
  'Use the glossary\'s translation of a word wherever it appears.',
  'Answer with ONE JSON object only: each text\'s id as the key, its translation as the value. No other words.',
].join('\n');
const promptOf = (t, server) => String(server?.prompt || '').trim() || String(t.prompt || '').trim() || DEFAULT_PROMPT;

/** Admins: the prompt used when none is set (Admin → Settings → Translation shows it, to start editing from). */
r.get('/i18n/default-prompt', admin, (req, res) => res.json({ prompt: DEFAULT_PROMPT }));

/**
 * Translate some English UI texts into `lang`: items [{id, english, ns, key, where?, element?, nearby?}] ->
 * {id: {text} | {error}}. The glossary ({English: translation}) keeps the platform's words the same everywhere.
 */
async function translateBatch(t, server, lang, items, glossary = {}) {
  const system = promptOf(t, server).replaceAll('{language}', await languageName(lang));
  const user = JSON.stringify({
    glossary,
    texts: items.map((i) => ({ id: i.id, text: i.english, key: `${i.ns === DICT ? 'shared text' : i.ns}: ${i.key}`, ...(i.where ? { screen: i.where } : {}),
      ...(i.element ? { element: i.element } : {}), ...(i.nearby?.length ? { nearby: i.nearby.slice(0, 8) } : {}) })),
  });
  const answer = jsonOf(await chat(t, server, [{ role: 'system', content: system }, { role: 'user', content: user }]));
  const out = {};
  for (const i of items) {
    const v = answer && typeof answer === 'object' ? answer[i.id] : undefined;
    if (typeof v !== 'string' || !v.trim()) out[i.id] = { error: 'the model gave no translation' };
    else if (marks(v) !== marks(i.english)) out[i.id] = { error: `the model changed the values or tags (${marks(i.english) || 'none'} → ${marks(v) || 'none'})`, text: v.trim() };
    else out[i.id] = { text: v.trim() };
  }
  return out;
}

const cleanItems = (list, max) => (Array.isArray(list) ? list : []).slice(0, max).map((i, n) => ({
  id: String(n), ns: area(i.ns), key: String(i.key || '').slice(0, 2000), english: String(i.english || '').slice(0, 8000),
  where: String(i.where || '').slice(0, 200), element: String(i.element || '').slice(0, 40), nearby: (Array.isArray(i.nearby) ? i.nearby : []).map((x) => String(x).slice(0, 200)),
})).filter((i) => i.key && i.english);
const cleanGlossary = (g) => Object.fromEntries(Object.entries(g && typeof g === 'object' ? g : {}).slice(0, 300).map(([k, v]) => [String(k).slice(0, 80), String(v).slice(0, 120)]));

/**
 * Admins: the model's translation of a few texts (translate mode's suggestion). One server answers (they take turns);
 * with {all: true} every server that is on answers: {answers: [{server, model, ms, results | error}]}.
 */
r.post('/i18n/suggest/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  const t = await modelSettings();
  const items = cleanItems(req.body?.items, 20);
  if (!items.length) throw new HttpError(400, 'nothing to translate');
  const glossary = cleanGlossary(req.body?.glossary);
  if (req.body?.all === true) {
    const answers = await Promise.all(t.pool.map(async (server) => {
      const t0 = Date.now();
      try {
        const got = await translateBatch(t, server, lang, items, glossary);
        return { server: server.url, model: server.model, ms: Date.now() - t0, results: items.map((i) => ({ ns: i.ns, key: i.key, ...got[i.id] })) };
      } catch (e) {
        return { server: server.url, model: server.model, error: e.message };
      }
    }));
    res.json({ answers });
    return;
  }
  // the servers take turns; one that does not answer passes the request to the next
  const start = turn++;
  let error;
  for (let n = 0; n < t.pool.length; n += 1) {
    const server = t.pool[(start + n) % t.pool.length];
    const t0 = Date.now();
    try {
      const got = await translateBatch(t, server, lang, items, glossary);
      res.json({ results: items.map((i) => ({ ns: i.ns, key: i.key, ...got[i.id] })), ms: Date.now() - t0, server: server.url });
      return;
    } catch (e) {
      error = e;
    }
  }
  throw error;
});

/** Admins: does each server answer (also those that are off)? (Admin → Settings → Translation: Test) */
r.post('/i18n/test', admin, async (req, res) => {
  const t = await modelSettings(true);
  const lang = (await allLanguages()).includes(req.body?.lang) && req.body.lang !== 'en' ? req.body.lang : 'ja';
  const texts = [{ id: '0', ns: 'common', key: 'actions.run', english: 'Run the flow' }, { id: '1', ns: 'common', key: 'runs.count', english: '{{count}} runs' }];
  const servers = await Promise.all(t.pool.map(async (server) => {
    const t0 = Date.now();
    try {
      const results = Object.values(await translateBatch(t, server, lang, texts));
      return { url: server.url, model: server.model, ms: Date.now() - t0, results };
    } catch (e) {
      return { url: server.url, model: server.model, error: e.message };
    }
  }));
  res.json({ lang, servers });
});

// ---------------------------------------------------------------- all missing texts at once (drafts)

const jobs = new Map(); // lang -> {state, total, done, failed, errors, by, started_at, finished_at, stop}

/**
 * Admins: translate many texts with the model in the background ({items: [{ns, key, english}]}: the page sends the
 * texts its language is missing; servers: the ids of the servers to use, else every one that is on). Each answer is
 * saved as a draft; reviewed texts are never replaced.
 */
r.post('/i18n/bulk/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  if (jobs.get(lang)?.state === 'running') throw new HttpError(409, `the texts of ${lang} are being translated already`);
  const chosen = Array.isArray(req.body?.servers) && req.body.servers.length ? req.body.servers.map(String) : null;
  const t = await modelSettings(Boolean(chosen));
  if (chosen) {
    t.pool = t.pool.filter((x) => chosen.includes(x.id));
    if (!t.pool.length) throw new HttpError(400, 'none of the chosen translation servers is set any more: reload the page');
  }
  const items = cleanItems(req.body?.items, 50_000);
  if (!items.length) throw new HttpError(400, 'nothing to translate: no text is missing');
  const glossary = cleanGlossary(req.body?.glossary);
  const job = { state: 'running', total: items.length, done: 0, failed: 0, errors: [], by: req.user.email, started_at: new Date(), finished_at: null, stop: false,
    servers: t.pool.map((x) => ({ url: x.url, model: x.model, done: 0, state: 'working' })) };
  jobs.set(lang, job);
  await audit(req.user.email, 'translation.bulk', lang, { texts: items.length });
  res.json(view(job));
  // batches of batch_size texts; each server takes `concurrency` at once
  const size = t.batch_size || 40;
  const batches = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size).map((x, n) => ({ ...x, id: String(n) })));
  const reviewed = new Set((await entries().find({ lang, state: 'reviewed' }, { projection: { _id: 1 } }).toArray()).map((e) => e._id));
  const queue = batches.map((batch) => ({ batch, failedOn: new Set() }));
  let busy = 0; // requests on their way
  const nap = () => new Promise((ok) => { setTimeout(ok, 300); });
  // A batch whose request failed (no answer, an error status) goes back for a server it has not failed on; it fails
  // when every working server failed it. A server stops taking batches after 3 failures in a row.
  const worker = async (server, stat) => {
    while (!job.stop && stat.state === 'working') {
      const at = queue.findIndex((q) => !q.failedOn.has(server.url));
      if (at < 0) {
        if (!queue.length && !busy) return; // all done
        await nap(); // others are still working: a batch may come back
        continue;
      }
      const [one] = queue.splice(at, 1);
      const { batch } = one;
      let got;
      busy += 1;
      try {
        got = await translateBatch(t, server, lang, batch, glossary);
        stat.fails = 0;
      } catch (e) {
        stat.fails = (stat.fails || 0) + 1;
        if (stat.fails >= 3) {
          stat.state = 'stopped';
          stat.error = e.message;
          job.errors.push({ error: e.message });
        }
        one.failedOn.add(server.url);
        if (t.pool.some((x, n) => job.servers[n].state === 'working' && !one.failedOn.has(x.url))) {
          queue.push(one);
          busy -= 1;
          continue;
        }
        got = Object.fromEntries(batch.map((i) => [i.id, { error: e.message }]));
      } finally {
        if (got) busy -= 1;
      }
      const writes = [];
      for (const i of batch) {
        const g = got[i.id] || {};
        if (g.error || !g.text) {
          job.failed += 1;
          if (job.errors.length < 50) job.errors.push({ ns: i.ns, key: i.key, error: g.error || 'no answer' });
          continue;
        }
        const _id = idOf(lang, i.ns, i.key);
        if (reviewed.has(_id)) continue;
        writes.push({ updateOne: { filter: { _id }, update: { $set: { lang, ns: i.ns, key: i.key, text: g.text, english: i.english, state: 'draft', source: 'model', by: job.by, at: new Date() } }, upsert: true } });
      }
      if (writes.length) await entries().bulkWrite(writes, { ordered: false });
      for (const w of writes) setServerText(lang, w.updateOne.update.$set.ns, w.updateOne.update.$set.key, w.updateOne.update.$set.text);
      job.done += batch.length;
      stat.done += batch.length;
    }
  };
  const workers = t.pool.flatMap((server, n) => Array.from({ length: t.concurrency || 4 }, () => worker(server, job.servers[n])));
  Promise.all(workers)
    .then(() => {
      if (job.stop) { job.state = 'stopped'; return; }
      // batches left when every server stopped
      for (const { batch } of queue.splice(0)) {
        job.failed += batch.length;
        job.done += batch.length;
      }
      job.state = job.servers.every((x) => x.state === 'stopped') ? 'failed' : 'done';
    })
    .catch((e) => { job.state = 'failed'; job.errors.push({ error: e.message }); })
    .finally(() => { job.finished_at = new Date(); });
});

const view = ({ stop, ...j }) => ({ ...j, servers: (j.servers || []).map(({ fails, ...x }) => x) });
r.get('/i18n/bulk/:lang', admin, async (req, res) => {
  const job = jobs.get(await target(req.params.lang));
  res.json(job ? view(job) : null);
});
r.post('/i18n/bulk/:lang/stop', admin, async (req, res) => {
  const job = jobs.get(await target(req.params.lang));
  if (job?.state === 'running') job.stop = true;
  res.json(job ? view(job) : null);
});

// ---------------------------------------------------------------- the UI's languages

/** {languages: the list besides English, source: the languages with files in the source (on or not)}. */
const languagesView = async () => ({
  languages: await uiLanguages(),
  source: Object.entries(SOURCE_LANGUAGES).map(([code, v]) => ({ code, ...v })),
});

/** Admins: the UI's languages besides English, and those with files in the source. */
r.get('/i18n/languages', admin, async (req, res) => {
  res.json(await languagesView());
});

/**
 * Admins: add a UI language ({code, label, name}), or put back one with files in the source ({code}: its names are
 * known): the language menus offer it at once. Its texts: its files if it has some, with what is saved here over
 * them; English where neither has one. Export gives its locale files for the source.
 */
r.post('/i18n/languages', admin, async (req, res) => {
  const code = String(req.body?.code || '').trim().toLowerCase();
  const known = SOURCE_LANGUAGES[code];
  const label = String(req.body?.label || known?.label || '').trim().slice(0, 40);
  const name = String(req.body?.name || known?.name || '').trim().slice(0, 60);
  if (!/^[a-z]{2,3}$/.test(code)) throw new HttpError(400, 'the language code: 2 or 3 small letters, its ISO 639 code (es, de, ko …)');
  if ((await allLanguages()).includes(code)) throw new HttpError(409, `${code} is a language already`);
  if (!label || !name) throw new HttpError(400, 'give the language\'s name as its menu shows it, and its name in English');
  const list = (await uiLanguages()).map(({ source, ...l }) => l);
  if (list.length >= 30) throw new HttpError(400, 'at most 30 languages');
  await updateSettings({ ui_languages: [...list, { code, label, name, by: req.user.email, at: new Date() }] }, req.user.email);
  await audit(req.user.email, 'translation.language.add', code, { label, name });
  res.json(await languagesView());
});

/**
 * Admins: take a language out of the menus (not English, which every missing text falls back to, nor the default
 * language). People who used it see the default language. Its saved texts, and its files, stay: adding it again
 * brings them back.
 */
r.delete('/i18n/languages/:code', admin, async (req, res) => {
  const { code } = req.params;
  if (code === 'en') throw new HttpError(400, 'English cannot be taken out: it is the text shown wherever a language has none');
  const list = (await uiLanguages()).map(({ source, ...l }) => l);
  if (!list.some((l) => l.code === code)) throw new HttpError(404, `not a language of the menus: ${code}`);
  if ((await settings()).default_language === code) throw new HttpError(400, `${code} is the default language: choose another default first`);
  await updateSettings({ ui_languages: list.filter((l) => l.code !== code) }, req.user.email);
  await audit(req.user.email, 'translation.language.remove', code);
  res.json(await languagesView());
});

// ---------------------------------------------------------------- import: texts from locale files (an older export)

/** The .json files of a zip, {path: parsed JSON} (other files and files that are not JSON are left out). */
function jsonFilesOf(buffer) {
  return new Promise((ok, no) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err) { no(new HttpError(400, `not a zip file: ${err.message}`)); return; }
      const out = {};
      let total = 0;
      zip.on('entry', (entry) => {
        if (/\/$/.test(entry.fileName) || !/\.json$/i.test(entry.fileName)) { zip.readEntry(); return; }
        zip.openReadStream(entry, (e, stream) => {
          if (e) { no(e); return; }
          const parts = [];
          stream.on('data', (c) => {
            total += c.length;
            if (total > 100 * 1024 * 1024) { stream.destroy(); no(new HttpError(400, 'the zip holds more than 100 MB of texts')); return; }
            parts.push(c);
          });
          stream.on('end', () => {
            try { out[entry.fileName] = JSON.parse(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/, '')); } catch { /* not JSON: left out */ }
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => ok(out));
      zip.on('error', (e) => no(new HttpError(400, `the zip cannot be read: ${e.message}`)));
      zip.readEntry();
    });
  });
}

/**
 * Admins: the .json files in a zip (an export of this tab: locales-<code>.zip), {files: {path: JSON}}. The page
 * compares them with what the app shows now and lets you choose which texts to take (POST /i18n/import/:lang).
 */
r.post('/i18n/import/read', admin, express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'send the zip file');
  const files = await jsonFilesOf(req.body);
  if (!Object.keys(files).length) throw new HttpError(400, 'the zip has no .json files');
  res.json({ files });
});

/**
 * Admins: save the texts chosen from imported files ({entries: [{ns, key, english, text}], state: reviewed | draft}).
 * They replace what is saved for those texts; a text whose values or tags do not match the English one is refused.
 */
r.post('/i18n/import/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  const list = Array.isArray(req.body?.entries) ? req.body.entries.slice(0, 50_000) : [];
  if (!list.length) throw new HttpError(400, 'choose the texts to take');
  const state = req.body?.state === 'draft' ? 'draft' : 'reviewed';
  const writes = [];
  const refused = [];
  for (const x of list) {
    const ns = area(x?.ns);
    const key = String(x?.key || '').slice(0, 2000);
    const text = String(x?.text ?? '').slice(0, 20_000);
    const english = String(x?.english ?? '').slice(0, 20_000);
    if (!key || !text) continue;
    if (english && marks(text) !== marks(english)) { refused.push(`${ns}:${key}`); continue; }
    writes.push({ updateOne: { filter: { _id: idOf(lang, ns, key) }, update: { $set: { lang, ns, key, text, english, state, source: 'import', by: req.user.email, at: new Date() } }, upsert: true } });
  }
  for (let i = 0; i < writes.length; i += 1000) await entries().bulkWrite(writes.slice(i, i + 1000), { ordered: false });
  for (const w of writes) { const v = w.updateOne.update.$set; setServerText(lang, v.ns, v.key, v.text); }
  await audit(req.user.email, 'translation.import', lang, { texts: writes.length, refused: refused.length, state });
  res.json({ saved: writes.length, refused });
});

// ---------------------------------------------------------------- export: the locale files with the saved texts

/** Set a dotted key ("a.b.c") in a nested object, as i18next reads it. */
function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (const p of parts.slice(0, -1)) {
    if (!o[p] || typeof o[p] !== 'object') o[p] = {};
    o = o[p];
  }
  o[parts[parts.length - 1]] = value;
}

/**
 * Admins: the locale files of one language with the saved texts merged in. The page sends the files as it has them
 * ({files: {"<area>": {...}}, dict: {...}}); the answer is a zip of <lang>/<area>.json and <lang>.json, laid out as
 * frontend/src/locales. With {write: true} and IDFP_LOCALES_DIR set (the source's locales folder, on a development
 * machine), the files are written there instead.
 */
r.post('/i18n/export/:lang', admin, async (req, res) => {
  const lang = await target(req.params.lang);
  const files = req.body?.files && typeof req.body.files === 'object' ? structuredClone(req.body.files) : {};
  const dict = req.body?.dict && typeof req.body.dict === 'object' ? { ...req.body.dict } : {};
  const saved = await entries().find({ lang, text: { $ne: '' } }).toArray();
  const server = { _about: `The server's messages (_server) and words (_words) in ${lang}, as saved in the app: put them in server/src/locales/messages.json, in the ${lang} column.`, _server: {}, _words: {} };
  for (const e of saved) {
    if (SERVER_AREAS.includes(e.ns)) server[e.ns][e.key] = e.text;
    else if (e.ns === DICT) dict[e.key] = e.text;
    else if (files[e.ns]) setPath(files[e.ns], e.key, e.text); // an area the page has no file for any more: left out
  }
  const out = { ...Object.fromEntries(Object.entries(files).map(([ns, v]) => [`${lang}/${area(ns)}.json`, `${JSON.stringify(v, null, 2)}\n`])),
    [`${lang}.json`]: `${JSON.stringify(Object.fromEntries(Object.entries(dict).sort(([a], [b]) => a.localeCompare(b))), null, 1)}\n` };
  // the server's texts: only in the zip (their file is the server's, not the web app's locales folder)
  const serverCount = Object.keys(server._server).length + Object.keys(server._words).length;
  await audit(req.user.email, 'translation.export', lang, { texts: saved.length, write: req.body?.write === true });
  if (req.body?.write === true) {
    const dir = process.env.IDFP_LOCALES_DIR;
    if (!dir || !fs.existsSync(dir)) throw new HttpError(400, 'writing into the source needs IDFP_LOCALES_DIR: the folder frontend/src/locales, as the API server sees it');
    for (const [rel, text] of Object.entries(out)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    res.json({ written: Object.keys(out), folder: dir, texts: saved.length, server_texts: serverCount });
    return;
  }
  const zip = new yazl.ZipFile();
  if (serverCount) out[`server-messages.${lang}.json`] = `${JSON.stringify(server, null, 1)}\n`;
  for (const [rel, text] of Object.entries(out)) zip.addBuffer(Buffer.from(text, 'utf8'), rel);
  zip.end();
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="locales-${lang}.zip"`);
  zip.outputStream.pipe(res);
});

export default r;

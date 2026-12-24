/**
 * Documentation pages (Markdown), read by everyone signed in, written by admins. Stored in MongoDB (`docs`); the
 * first set ships in runtime/seed/docs (installSeedDocs): new pages are added, pages nobody edited follow the seed; admins' edits are never overwritten.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../models/index.js';
import { HttpError } from '../utils/util.js';
import { queueSearch } from '../services/searchOutbox.js';
import { headingsOf, saveTranslation, sourceSha, startTranslation, stopTranslation, translationJob, translationState, translatePage } from '../services/docsTranslate.js';
import { allLanguages } from '../utils/languages.js';

const r = Router();
const docs = () => col('docs');
const live = { deleted: { $ne: true } };
/** What a person may read: admins see draft pages too; everyone else only published ones. */
export const readable = (user) => (user?.role === 'admin' ? live : { ...live, draft: { $ne: true } });

/** A page address from a title: lower case, words joined by "-" (any language kept). */
export function slugOf(text) {
  // no dots at the ends: "." or ".." as an address would point at the Docs list or above it
  const s = String(text || '').trim().toLowerCase().replace(/[\s/\\?#%]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return s.slice(0, 80);
}

/** The groups of the Docs list, the same as the main sidebar's (start: getting started; more: anything else). */
export const DOC_SECTIONS = ['start', 'pipelines', 'catalog', 'quality', 'connections', 'admin', 'more'];
const sectionOf = (v) => (DOC_SECTIONS.includes(v) ? v : 'more');

function pageBody(b) {
  const title = String(b.title ?? '').trim();
  if (!title) throw new HttpError(400, 'a page needs a title');
  const given = b.order !== undefined && b.order !== null && b.order !== '';
  if (given && !Number.isFinite(Number(b.order))) throw new HttpError(400, 'the order of a page must be a number');
  return { title: title.slice(0, 200), body: String(b.body ?? ''), order: given ? Number(b.order) : 100, draft: Boolean(b.draft), section: sectionOf(b.section) };
}

/** A seed file: "# Title", then optionally "<!-- section: pipelines -->", then the body. */
function seedPage(text, slug) {
  const head = /^#\s+(.+)\n+/.exec(text);
  let body = head ? text.slice(head[0].length) : text;
  const sec = /^<!--\s*section:\s*([a-z]+)\s*-->\n+/.exec(body);
  if (sec) body = body.slice(sec[0].length);
  return { title: head ? head[1].trim() : slug, body, section: sectionOf(sec?.[1]) };
}

/** The language a reader asked for (?lang=): one of the UI's, else English. */
async function langOf(req) {
  const lang = String(req.query.lang || 'en');
  return lang !== 'en' && (await allLanguages()).includes(lang) ? lang : 'en';
}

/** A translation's language from the address, one of the UI's other languages. */
async function targetLang(code) {
  const lang = String(code || '');
  if (lang === 'en' || !(await allLanguages()).includes(lang)) throw new HttpError(400, `not a language to translate the docs into: ${lang}`);
  return lang;
}

/** The list: each page's title in the reader's language when it has a translation (`translated`). */
r.get('/docs', async (req, res) => {
  const lang = await langOf(req);
  const list = await docs().find(readable(req.user), { projection: { _id: 0, slug: 1, title: 1, order: 1, section: 1, draft: 1, updated_at: 1, updated_by: 1, ...(lang !== 'en' ? { [`translations.${lang}.title`]: 1 } : {}) } })
    .sort({ order: 1, title: 1 }).toArray();
  res.json(list.map(({ translations, ...d }) => {
    const tr = translations?.[lang];
    return tr ? { ...d, title: tr.title, english_title: d.title, translated: true } : d;
  }));
});

/**
 * A page, in the reader's language when it has a translation (?lang=): then `translation` says its state and
 * `english` holds the English title and headings (a translated heading keeps the English heading's section name, so
 * links to sections work in every language). `translations`: the state of every translation of the page.
 */
r.get('/docs/:slug', async (req, res) => {
  const d = await docs().findOne({ slug: req.params.slug, ...readable(req.user) }, { projection: { _id: 0 } }); // a draft: admins only
  if (!d) throw new HttpError(404, 'page not found');
  const lang = await langOf(req);
  const { translations = {}, ...page } = d;
  const states = Object.fromEntries(Object.entries(translations).map(([l, tr]) => [l, translationState(d, tr)]));
  const tr = lang !== 'en' ? translations[lang] : null;
  if (!tr) return res.json({ ...page, lang: 'en', translation: null, translations: states });
  res.json({ ...page, title: tr.title, body: tr.body, lang, translation: { lang, ...states[lang] }, english: { title: d.title, headings: headingsOf(d.body) }, translations: states });
});

/** Admins: a page's translation as saved (to edit it), with the English it should match. */
r.get('/docs/:slug/translations/:lang', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const d = await docs().findOne({ slug: req.params.slug, ...live });
  if (!d) throw new HttpError(404, 'page not found');
  const tr = d.translations?.[lang];
  res.json({ slug: d.slug, lang, title: tr?.title ?? '', body: tr?.body ?? '', state: translationState(d, tr), english: { title: d.title, body: d.body } });
});

/** Admins: save a page's translation, written or corrected by a person ({title, body}), or only mark it reviewed ({reviewed: true}). */
r.put('/docs/:slug/translations/:lang', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const d = await docs().findOne({ slug: req.params.slug, ...live });
  if (!d) throw new HttpError(404, 'page not found');
  const b = req.body || {};
  const old = d.translations?.[lang];
  let value;
  if (b.body === undefined && b.title === undefined) {
    if (!old) throw new HttpError(404, 'the page has no translation into this language');
    value = { ...old, reviewed: b.reviewed !== false };
    await docs().updateOne({ _id: d._id }, { $set: { [`translations.${lang}.reviewed`]: value.reviewed } });
  } else {
    if (!String(b.body ?? '').trim()) throw new HttpError(400, 'the translation is empty');
    value = await saveTranslation(d, lang, { title: b.title, body: b.body, machine: false, reviewed: true }, req.user.email);
  }
  await audit(req.user.email, 'doc.translation', `${d.slug} ${lang}`);
  res.json({ lang, state: translationState(d, value) });
});

r.delete('/docs/:slug/translations/:lang', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const d = await docs().findOneAndUpdate({ slug: req.params.slug, ...live }, { $unset: { [`translations.${lang}`]: '' } });
  if (!d) throw new HttpError(404, 'page not found');
  await queueSearch('doc', req.params.slug);
  await audit(req.user.email, 'doc.translation_delete', `${req.params.slug} ${lang}`);
  res.json({ ok: true });
});

/**
 * Admins: translate pages with the translation model, in the background ({only: missing | outdated | all, slugs,
 * force}); GET for its progress, /stop to stop after the page being translated.
 */
r.post('/docs/translate/:lang', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const b = req.body || {};
  const only = ['missing', 'outdated', 'all'].includes(b.only) ? b.only : 'outdated';
  const job = await startTranslation(lang, { only, slugs: Array.isArray(b.slugs) ? b.slugs : null, force: b.force === true }, req.user.email);
  await audit(req.user.email, 'doc.translate', lang, { only, pages: job.pages.length });
  res.json(jobView(job));
});
r.get('/docs/translate/:lang', requireRole('admin'), async (req, res) => res.json(jobView(translationJob(await targetLang(req.params.lang)))));
r.post('/docs/translate/:lang/stop', requireRole('admin'), async (req, res) => res.json(jobView(stopTranslation(await targetLang(req.params.lang)))));
const jobView = (j) => (j ? { state: j.state, only: j.only, total: j.pages.length, done: j.done, current: j.current, part: j.part, errors: j.errors, started_at: j.started_at, finished_at: j.finished_at, by: j.by } : null);

/**
 * Admins on a development server: write the translations of one language into the source, as
 * runtime/seed/docs/<lang>/<order>-<slug>.md (the files that ship), so they can be reviewed and kept with the code.
 */
r.post('/docs/translations/:lang/write-files', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const dir = path.join(config.runtimeDir, 'seed', 'docs', lang);
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.access(dir, fs.constants?.W_OK);
  } catch {
    throw new HttpError(400, `the docs source folder cannot be written here (${dir}): only on a development server`);
  }
  const names = new Map();
  for (const f of await fs.readdir(path.join(config.runtimeDir, 'seed', 'docs'))) {
    const m = /^(\d+)-(.+)\.md$/.exec(f);
    if (m) names.set(slugOf(m[2]), f);
  }
  const written = [];
  for (const d of await docs().find({ ...live, [`translations.${lang}`]: { $exists: true } }).toArray()) {
    const file = names.get(d.slug);
    if (!file) continue; // a page made in the app: not part of the shipped docs
    const tr = d.translations[lang];
    // which English it was made from, and whether a person wrote or checked it: kept when the file is installed
    const note = `<!-- translation: source=${tr.source_sha}${tr.machine ? ' machine' : ''}${tr.machine && tr.reviewed ? ' checked' : ''} -->`;
    await fs.writeFile(path.join(dir, file), `# ${tr.title}\n${note}\n\n${String(tr.body).replace(/^\n+/, '')}`.replace(/\n*$/, '\n'), 'utf8');
    written.push(file);
  }
  await audit(req.user.email, 'doc.translation_files', lang, { files: written.length });
  res.json({ dir, written });
});

// a page translated now, for the editor's preview (nothing saved)
r.post('/docs/:slug/translations/:lang/draft', requireRole('admin'), async (req, res) => {
  const lang = await targetLang(req.params.lang);
  const d = await docs().findOne({ slug: req.params.slug, ...live });
  if (!d) throw new HttpError(404, 'page not found');
  res.json(await translatePage(d, lang));
});

r.post('/docs', requireRole('admin'), async (req, res) => {
  const page = pageBody(req.body || {});
  const slug = slugOf(req.body?.slug || page.title);
  if (!slug) throw new HttpError(400, 'the page needs an address (letters or digits in its title)');
  if (await docs().findOne({ slug, ...live })) throw new HttpError(409, `a page "${slug}" already exists`);
  const t = new Date();
  await docs().updateOne({ slug }, { $set: { slug, ...page, deleted: false, updated_at: t, updated_by: req.user.email }, $setOnInsert: { created_at: t } }, { upsert: true });
  await queueSearch('doc', slug);
  await audit(req.user.email, 'doc.create', slug);
  res.json(await docs().findOne({ slug }, { projection: { _id: 0 } }));
});

r.put('/docs/:slug', requireRole('admin'), async (req, res) => {
  const old = await docs().findOne({ slug: req.params.slug, ...live });
  if (!old) throw new HttpError(404, 'page not found');
  const page = pageBody({ ...old, ...req.body });
  const slug = req.body?.slug !== undefined ? slugOf(req.body.slug) : old.slug;
  if (!slug) throw new HttpError(400, 'the page address cannot be empty');
  if (slug !== old.slug && (await docs().findOne({ slug, ...live }))) throw new HttpError(409, `a page "${slug}" already exists`);
  // a deleted page keeps its address (so its seed is not installed again): this page takes the address over, as a new page would
  if (slug !== old.slug) await docs().deleteOne({ slug, deleted: true });
  await docs().updateOne({ _id: old._id }, { $set: { slug, ...page, updated_at: new Date(), updated_by: req.user.email } });
  await queueSearch('doc', [old.slug, slug]);
  await audit(req.user.email, 'doc.update', slug);
  res.json(await docs().findOne({ _id: old._id }, { projection: { _id: 0 } }));
});

/** Deleted pages are kept as deleted (so a seed page is not installed again at the next start). */
r.delete('/docs/:slug', requireRole('admin'), async (req, res) => {
  const d = await docs().findOneAndUpdate({ slug: req.params.slug, ...live }, { $set: { deleted: true, updated_at: new Date(), updated_by: req.user.email } });
  if (!d) throw new HttpError(404, 'page not found');
  await queueSearch('doc', req.params.slug);
  await audit(req.user.email, 'doc.delete', req.params.slug);
  res.json({ ok: true });
});

/**
 * Seed pages: runtime/seed/docs/<order>-<slug>.md, starting with "# Title". Installed once each: a page that exists,
 * or was deleted, is never touched again.
 */
export async function installSeedDocs(dir = path.join(config.runtimeDir, 'seed', 'docs')) {
  await docs().createIndex({ slug: 1 }, { unique: true });
  let files = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    return { total: 0, installed: 0 };
  }
  let installed = 0;
  for (const f of files) {
    const m = /^(\d+)-(.+)\.md$/.exec(f);
    const order = m ? Number(m[1]) : 100;
    const slug = slugOf(m ? m[2] : f.replace(/\.md$/, ''));
    const text = (await fs.readFile(path.join(dir, f), 'utf8')).replace(/\r\n/g, '\n');
    const { title, body, section } = seedPage(text, slug);
    const t = new Date();
    const have = await docs().findOne({ slug });
    if (have) {
      // a seeded page nobody has edited follows the seed (platform upgrades improve it); edited or deleted: an admin's page now
      if (have.seeded && have.updated_by === 'the platform' && !have.deleted && (have.title !== title || have.body !== body || have.order !== order || have.section !== section)) {
        await docs().updateOne({ _id: have._id }, { $set: { title, body, order, section, updated_at: t } });
        installed += 1;
      } else if (have.seeded && !have.section) {
        await docs().updateOne({ _id: have._id }, { $set: { section } }); // the group only: an admin's text stays as it is
      }
      continue;
    }
    await docs().insertOne({ slug, title, body, order, section, deleted: false,
      seeded: true, created_at: t, updated_at: t, updated_by: 'the platform' });
    installed += 1;
  }
  const translated = await installSeedTranslations(dir, files);
  // a seeded page whose file is gone (merged into another page, or retired) goes too, unless an admin made it theirs
  const slugs = files.map((f) => { const m = /^(\d+)-(.+)\.md$/.exec(f); return slugOf(m ? m[2] : f.replace(/\.md$/, '')); });
  const gone = await docs().updateMany({ seeded: true, updated_by: 'the platform', deleted: { $ne: true }, slug: { $nin: slugs } },
    { $set: { deleted: true, updated_at: new Date() } });
  if (installed || gone.modifiedCount) await queueSearch('doc', [...slugs, ...(await docs().distinct('slug', { seeded: true }))]);
  return { total: files.length, installed, removed: gone.modifiedCount, translated };
}

/**
 * The shipped translations: runtime/seed/docs/<lang>/<order>-<slug>.md, the same file names as the English pages,
 * starting with "# Title". A translation nobody edited in the app follows its file; one a person saved stays theirs.
 * It is made from the English file of the same release: when the page's English is the file's, it is up to date.
 */
async function installSeedTranslations(dir, files) {
  let n = 0;
  const langs = new Set(await allLanguages());
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries.filter((x) => x.isDirectory() && x.name !== 'en' && langs.has(x.name))) {
    const lang = e.name;
    for (const f of (await fs.readdir(path.join(dir, lang))).filter((x) => files.includes(x))) {
      const m = /^(\d+)-(.+)\.md$/.exec(f);
      const slug = slugOf(m ? m[2] : f.replace(/\.md$/, ''));
      const page = await docs().findOne({ slug, deleted: { $ne: true } });
      if (!page) continue;
      const have = page.translations?.[lang];
      if (have && have.by !== 'the platform') continue;
      let text = (await fs.readFile(path.join(dir, lang, f), 'utf8')).replace(/\r\n/g, '\n');
      // "<!-- translation: source=<sha> machine checked -->" after the title (Write files puts it there): the English
      // it was made from, and whether the model made it. Without it: made from this release's English file, by a person.
      const m2 = text.match(/^(#[^\n]*\n)<!-- translation:([^>]*)-->\n/);
      const note = m2 ? m2[2] : '';
      if (m2) text = m2[1] + text.slice(m2[0].length);
      const { title, body } = seedPage(text, slug);
      const english = seedPage((await fs.readFile(path.join(dir, f), 'utf8')).replace(/\r\n/g, '\n'), slug);
      const sha = note.match(/source=([0-9a-f]{16})/)?.[1] || sourceSha(english);
      const machine = /\bmachine\b/.test(note);
      const reviewed = !machine || /\bchecked\b/.test(note);
      if (have && have.title === title && have.body === body && have.source_sha === sha && Boolean(have.machine) === machine && Boolean(have.reviewed) === reviewed) continue;
      await docs().updateOne({ _id: page._id }, { $set: { [`translations.${lang}`]: { title, body, source_sha: sha, at: new Date(), by: 'the platform', machine, reviewed, kept_english: 0 } } });
      await queueSearch('doc', slug);
      n += 1;
    }
  }
  return n;
}

export default r;

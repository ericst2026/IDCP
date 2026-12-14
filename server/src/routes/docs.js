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

r.get('/docs', async (req, res) => {
  res.json(await docs().find(readable(req.user), { projection: { _id: 0, slug: 1, title: 1, order: 1, section: 1, draft: 1, updated_at: 1, updated_by: 1 } }).sort({ order: 1, title: 1 }).toArray());
});

r.get('/docs/:slug', async (req, res) => {
  const d = await docs().findOne({ slug: req.params.slug, ...readable(req.user) }, { projection: { _id: 0 } }); // a draft: admins only
  if (!d) throw new HttpError(404, 'page not found');
  res.json(d);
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
  // a seeded page whose file is gone (merged into another page, or retired) goes too, unless an admin made it theirs
  const slugs = files.map((f) => { const m = /^(\d+)-(.+)\.md$/.exec(f); return slugOf(m ? m[2] : f.replace(/\.md$/, '')); });
  const gone = await docs().updateMany({ seeded: true, updated_by: 'the platform', deleted: { $ne: true }, slug: { $nin: slugs } },
    { $set: { deleted: true, updated_at: new Date() } });
  if (installed || gone.modifiedCount) await queueSearch('doc', [...slugs, ...(await docs().distinct('slug', { seeded: true }))]);
  return { total: files.length, installed, removed: gone.modifiedCount };
}

export default r;

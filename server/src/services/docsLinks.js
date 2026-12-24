/**
 * The docs link of an operator or a flow: where people read about it, shown as a Docs button in the lists and on its
 * page. Information like the description: set on the operator or flow (its page or editor), not in its versions or
 * its package. Either a page of these docs (/docs/<page>#<section>) or a web page (https://...).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { config } from '../config/env.js';
import { Flow, Operator } from '../models/index.js';
import { HttpError } from '../utils/util.js';

/** The link as stored ('' = none), or a 400 for one that is not a docs page or a web address. */
export function checkDocsLink(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if (s.length > 500) throw new HttpError(400, 'docs link: at most 500 characters');
  if (/\s/.test(s) || !(/^\/(?!\/)/.test(s) || /^https?:\/\/[^/]/i.test(s))) {
    throw new HttpError(400, 'docs link: a page of these docs (/docs/<page>#<section>) or a web address (https://...)');
  }
  return s;
}

/**
 * The links of what ships with IDCP (runtime/seed/docs-links.yaml): set where an operator or shipped flow has none yet.
 * A link someone changed or cleared ('' counts as set) is never touched.
 */
export async function installSeedDocsLinks(file = path.join(config.runtimeDir, 'seed', 'docs-links.yaml')) {
  let doc;
  try {
    doc = YAML.parse(await fs.readFile(file, 'utf8')) || {};
  } catch {
    return { set: 0 };
  }
  let set = 0;
  for (const [name, link] of Object.entries(doc.operators || {})) {
    set += (await Operator.collection.updateOne({ name, docs_link: { $exists: false } }, { $set: { docs_link: checkDocsLink(link) } })).modifiedCount;
  }
  for (const [name, link] of Object.entries(doc.flows || {})) {
    // the shipped flows: seeded, or (installed before seeding marked them) the admin's own
    const shipped = { $or: [{ seeded: true }, { owner: config.adminEmail }] };
    set += (await Flow.collection.updateOne({ name, ...shipped, docs_link: { $exists: false } }, { $set: { docs_link: checkDocsLink(link) } })).modifiedCount;
  }
  return { set };
}

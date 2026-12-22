/**
 * Operator registry: every operator is a package version. Official operators are the ones admins publish
 * (including the platform's standard library, seeded at startup); custom ones come from engineers.
 *
 * A package is a zip with operator.yaml at its root:
 *
 *     name: pdf_tools
 *     version: 0.1.0
 *     requirements: [pypdf>=4]
 *     operators:
 *       - {name: pdf_text, entry: "pdf_tools.ops:PdfText"}
 *
 * Versions are immutable. Class declarations are read statically by the Python helper (ast) — the control
 * plane never runs designer code.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { config } from '../config/env.js';
import { audit, Operator, OperatorVersion, PackageBlob } from '../models/index.js';
import { checkName, compareSemver, HttpError, SEMVER_RE, semverKey, sha256 } from '../utils/util.js';
import { inspectSources } from './python.js';
import { assertRequirements, checkRequirements, cleanRequirements } from './requirements.js';
import { queueSearch } from './searchOutbox.js';

const OP_NAME_FORBID = '@/,'; // operator references are written name@version; lists of names are comma-separated (?names=)

/** Safely read a zip held in memory (adapted from UDPT): limits entries and bytes actually decompressed,
 * rejects unsafe or duplicate paths. Returns {files, contents(Map path -> Buffer)}. */
export function readZip(buffer, { maxEntries = 2000, maxTotal = 100 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err) return reject(new HttpError(400, `not a valid zip archive: ${err.message}`));
      const files = [];
      const contents = new Map();
      const seen = new Set();
      let total = 0;
      let done = false;
      const fail = (e) => {
        if (done) return;
        done = true;
        zip.close();
        reject(e);
      };
      zip.on('error', (e) => fail(new HttpError(400, `corrupt zip archive: ${e.message}`)));
      zip.on('end', () => {
        if (!done) {
          done = true;
          resolve({ files, contents });
        }
      });
      zip.on('entry', (entry) => {
        const p = entry.fileName;
        if (seen.size >= maxEntries) return fail(new HttpError(413, `package has more than ${maxEntries} entries`));
        if (p.startsWith('/') || p.split('/').includes('..') || /^[a-zA-Z]:/.test(p) || p.includes('\\')) return fail(new HttpError(400, `unsafe path in package: ${p}`));
        if (seen.has(p)) return fail(new HttpError(400, `duplicate entry in package: ${p}`));
        seen.add(p);
        if (p.endsWith('/')) return zip.readEntry();
        files.push(p);
        zip.openReadStream(entry, (e, stream) => {
          if (e) return fail(new HttpError(400, e.message));
          const chunks = [];
          stream.on('data', (c) => {
            total += c.length;
            if (total > maxTotal) {
              stream.destroy();
              fail(new HttpError(413, 'package expands beyond the size limit'));
            } else chunks.push(c);
          });
          stream.on('end', () => {
            contents.set(p, Buffer.concat(chunks));
            zip.readEntry();
          });
          stream.on('error', (se) => fail(new HttpError(400, se.message)));
        });
      });
      zip.readEntry();
    });
  });
}

// ---------------------------------------------------------------- seed operators

const seedDir = () => path.join(config.runtimeDir, 'seed', 'operators');

/** A seed folder (runtime/seed/operators/<name>/: operator.yaml + its module) as the zip an upload would send. */
async function seedPackage(folder) {
  const entries = {};
  const walk = async (dir, rel) => {
    for (const d of await fs.readdir(dir, { withFileTypes: true })) {
      if (d.name === '__pycache__' || d.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) await walk(path.join(dir, d.name), r);
      else entries[r] = await fs.readFile(path.join(dir, d.name));
    }
  };
  await walk(folder, '');
  if (!entries['operator.yaml']) throw new Error(`${folder}: no operator.yaml`);
  return { zip: await zipEntries(entries), manifest: YAML.parse(entries['operator.yaml'].toString('utf8')) };
}

async function publishSeed(zip, names, version, official = true) { // names: the package's operators
  const created = await uploadPackage(zip, { email: config.adminEmail, role: 'admin' }, { official }); // official unless the seed says otherwise
  await OperatorVersion.collection.updateMany({ name: { $in: [names].flat() }, version }, { $set: { seeded: true, seed_format: 2 } });
  await Operator.collection.updateMany({ name: { $in: [names].flat() } }, { $unset: { seed_available: '' } });
  return created;
}

/**
 * Seed operators are installed ONCE, published by the admin as official. Afterwards MongoDB is the only master copy
 * (edit, version, mark official there): a seed never overwrites what exists. A seed with a higher version than
 * any in MongoDB is not installed but offered (`seed_available`); an admin installs it from the operator's page.
 * Versions written by older platforms from the removed `idfp.standard` package cannot run any more: those are
 * replaced by the same versions from the seed (versions published in IDFP are kept).
 */
export async function installSeedOperators(dir = seedDir()) {
  const names = (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  let installed = 0;
  let offered = 0;
  for (const folder of names) {
    try {
      const { zip, manifest } = await seedPackage(path.join(dir, folder));
      const { name, version } = manifest;
      // a package may hold several operators (e.g. curator_text): the first one stands for the package
      const opNames = operatorsOf(manifest);
      const ref = opNames[0];
      const op = await Operator.findOne({ name: ref }).lean();
      if (!op && (await Operator.exists({ original_name: ref, deleted: true }))) continue; // deleted in IDFP: stays deleted
      const legacy = op ? await OperatorVersion.find({ name: ref, $or: [{ source: 'builtin' }, { seeded: true, seed_format: { $ne: 2 } }] }).lean() : [];
      if (op && !legacy.length) {
        const newer = !(await OperatorVersion.exists({ name: ref, version })) && compareSemver(version, op.latest_version || '0.0.0') > 0;
        if (newer) offered += 1;
        await Operator.collection.updateMany({ name: { $in: opNames } }, newer ? { $set: { seed_available: version } } : { $unset: { seed_available: '' } });
        continue;
      }
      if (legacy.length) await OperatorVersion.collection.deleteMany({ _id: { $in: legacy.map((v) => v._id) } });
      await publishSeed(zip, opNames, version, manifest.official !== false);
      installed += 1;
    } catch (e) {
      console.error(`[registry] seed ${folder}: ${e.message}`); // one bad seed never stops the others
    }
  }
  return { total: names.length, installed, offered };
}

/** The operator names a package manifest lists (the package name when it lists none). */
const operatorsOf = (manifest) => {
  const names = (manifest.operators || []).map((o) => o.name).filter(Boolean);
  return names.length ? names : [manifest.name];
};

/** Has any run used this operator version? (Working-copy test runs record name@draft, not a version: they do not count.) */
export async function versionInUse(name, version) {
  const hit = await OperatorVersion.db.collection('runs').aggregate([
    { $project: { step: { $objectToArray: { $ifNull: ['$lock.steps', {}] } } } },
    { $unwind: '$step' },
    { $match: { 'step.v.operator.name': name, 'step.v.operator.version': String(version) } },
    { $limit: 1 },
  ]).toArray();
  return hit.length > 0;
}

/**
 * Update the latest version of an operator in place (same version number) while no run has used it: nothing ran on
 * it, so no result, cache entry or history depends on its code. Once a run uses it, it is locked like any version.
 * Only single-operator packages (a package with several operators is versioned as a whole).
 */
export async function replaceLatestVersion(input, actor) {
  const name = input.name;
  const op = await Operator.findOne({ name, deleted: { $ne: true } }).lean();
  if (!op?.latest_version) throw new HttpError(404, `operator "${name}" has no published version`);
  const version = op.latest_version;
  if (await versionInUse(name, version)) {
    throw new HttpError(409, `${name}@${version} has been used by a run: publish a new version instead`);
  }
  const old = await OperatorVersion.collection.findOne({ name, version });
  // re-created in place it would come back active: a yanked version stays yanked until someone un-yanks it
  if (old?.status === 'yanked') throw new HttpError(409, `${name}@${version} is yanked: un-yank it first, or publish a new version`);
  if (old?.package && (await OperatorVersion.countDocuments({ package: old.package, version })) > 1) {
    throw new HttpError(409, `${name} is one of several operators in the package "${old.package}": publish a new version of the package instead`);
  }
  const blobs = OperatorVersion.db.collection('package_blobs');
  const blob = old?.sha256 ? await blobs.findOne({ _id: old.sha256 }) : null;
  const shared = old?.sha256 ? await OperatorVersion.countDocuments({ sha256: old.sha256, _id: { $ne: old._id } }) : 0;
  await OperatorVersion.collection.deleteOne({ _id: old._id });
  if (blob && !shared) await blobs.deleteOne({ _id: blob._id });
  try {
    const created = await createFromSource({ ...input, name, version }, actor);
    await audit(actor.email, 'operator.update_in_place', name, { version });
    return created;
  } catch (e) { // put the old version back as it was
    await OperatorVersion.collection.insertOne(old);
    if (blob && !shared) await blobs.insertOne(blob).catch(() => {});
    await Operator.collection.updateOne({ name }, { $set: { latest_version: version } });
    throw e;
  }
}

/** Install the newer seed version an upgrade brought (admins, from the operator's page). */
export async function installSeedVersion(name, actor) {
  // the seed folder holding this operator: named after it, or a package that lists it
  let folder = path.join(seedDir(), name);
  try {
    await fs.access(path.join(folder, 'operator.yaml'));
  } catch {
    for (const d of await fs.readdir(seedDir(), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const m = await seedPackage(path.join(seedDir(), d.name)).then((x) => x.manifest).catch(() => null);
      if (m && operatorsOf(m).includes(name)) { folder = path.join(seedDir(), d.name); break; }
    }
  }
  const { zip, manifest } = await seedPackage(folder).catch(() => {
    throw new HttpError(404, `no seed for "${name}"`);
  });
  const created = await publishSeed(zip, operatorsOf(manifest), manifest.version, manifest.official !== false);
  await audit(actor.email, 'operator.seed_install', name, { version: manifest.version });
  return created;
}

async function latestActive(name) {
  const versions = await OperatorVersion.find({ name, status: 'active' }).select('version').lean();
  return versions.sort((a, b) => compareSemver(b.version, a.version))[0] || null;
}

/**
 * Yank or un-yank a version. The operator's latest version is the newest ACTIVE one (what `name` resolves to in
 * runs), so the list, the operator page and the editor's palette show the declarations runs really use.
 */
export async function setYanked(name, version, yanked, reason, actor) {
  const v = await OperatorVersion.findOne({ name, version }).lean();
  if (!v) throw new HttpError(404, 'operator version not found');
  await OperatorVersion.collection.updateOne({ _id: v._id }, yanked
    ? { $set: { status: 'yanked', yanked_reason: reason || '', yanked_by: actor.email, yanked_at: new Date() } }
    : { $set: { status: 'active' }, $unset: { yanked_reason: '', yanked_by: '', yanked_at: '' } });
  const latest = await latestActive(name);
  if (latest) {
    const lv = await OperatorVersion.findOne({ name, version: latest.version }).lean();
    await Operator.collection.updateOne({ name }, { $set: { latest_version: lv.version, shape: lv.shape, parallel: Boolean(lv.parallel) } });
  } // every version yanked: latest_version stays as it was (runs refuse it)
  await queueSearch('operator', name);
  await audit(actor.email, yanked ? 'operator.yank' : 'operator.unyank', `${name}@${version}`, yanked ? reason : undefined);
  return { ok: true, latest_version: latest?.version ?? null };
}

/** 'name' (latest active), 'name@1.2.0' (exact) or 'name@^1' (latest active with that major). */
export async function resolveOperator(ref) {
  const [name, want = ''] = String(ref || '').split('@');
  const op = await Operator.findOne({ name }).lean();
  if (!op) throw new HttpError(422, `operator "${name}" is not registered`);
  if (op.status === 'disabled') throw new HttpError(422, `operator "${name}" is disabled`);
  if (want && !want.startsWith('^')) {
    const v = await OperatorVersion.findOne({ name, version: want }).lean();
    if (!v) throw new HttpError(422, `operator ${name}@${want} does not exist`);
    if (v.status === 'yanked') throw new HttpError(422, `operator ${name}@${want} is yanked: ${v.yanked_reason || ''}`);
    return v;
  }
  let versions = await OperatorVersion.find({ name, status: 'active' }).lean();
  if (want.startsWith('^')) versions = versions.filter((v) => String(semverKey(v.version)[0]) === want.slice(1).split('.')[0]);
  if (!versions.length) throw new HttpError(422, `no active version of "${ref}"`);
  return versions.sort((a, b) => compareSemver(b.version, a.version))[0];
}

/**
 * Publish a package zip. `actor` = {email, role}. Official operators are the ones admins publish:
 * a new operator published by an admin is official; only admins may publish a version of an official operator.
 */
export async function uploadPackage(data, actor, { official } = {}) {
  const { email: user, role } = typeof actor === 'string' ? { email: actor, role: 'engineer' } : actor;
  const isAdmin = role === 'admin';
  // a new operator is custom; an admin can publish it as official (the ticked box); an engineer's never is
  const markOfficial = isAdmin && (official === true || official === 'true'); // custom unless an admin asks for official
  if (data.length > config.maxPackageMb * 1024 * 1024) throw new HttpError(413, `package too large (max ${config.maxPackageMb} MB)`);
  const { files, contents } = await readZip(data);
  if (!contents.has('operator.yaml')) throw new HttpError(400, 'operator.yaml missing at the root of the zip');
  let manifest;
  try {
    manifest = YAML.parse(contents.get('operator.yaml').toString('utf8')) || {};
  } catch (e) {
    throw new HttpError(400, `operator.yaml: ${e.message}`);
  }
  const version = String(manifest.version || '');
  if (!SEMVER_RE.test(version)) throw new HttpError(400, 'operator.yaml: version must be semver, e.g. 0.1.0');
  const ops = manifest.operators || (manifest.entry ? [{ name: manifest.name, entry: manifest.entry }] : []);
  if (!ops.length) throw new HttpError(400, "operator.yaml: list `operators` (name + entry 'module:Class')");
  const sha = sha256(data);

  // check everything first, then write (all or nothing)
  const planned = [];
  for (const o of ops) {
    const name = checkName(o.name, 'Operator name', OP_NAME_FORBID);
    const [module, cls] = String(o.entry || '').split(':');
    if (!module || !cls) throw new HttpError(400, `${name}: entry must be 'module:Class'`);
    const candidates = [`${module.replaceAll('.', '/')}.py`, `${module.replaceAll('.', '/')}/__init__.py`];
    const srcFile = candidates.find((c) => contents.has(c));
    if (!srcFile) throw new HttpError(400, `${name}: module ${module} not found in the package`);
    if (await OperatorVersion.exists({ name, version })) throw new HttpError(409, `${name}@${version} already exists (versions are immutable: use a new version)`);
    const existing = await Operator.findOne({ name }).lean();
    if (existing?.official && !isAdmin) throw new HttpError(403, `"${name}" is an official operator: only an admin can publish a new version`);
    if (existing && !isAdmin && existing.owner !== user && !(existing.editors || []).includes(user)) {
      throw new HttpError(403, `operator "${name}" belongs to ${existing.owner || 'nobody'}: only its owner, a co-editor or an admin can publish a new version`);
    }
    planned.push({ o, name, module, cls, code: contents.get(srcFile).toString('utf8'), existing });
  }
  const metas = await inspectSources(planned.map((p) => ({ id: p.name, code: p.code, class: p.cls })));
  for (const p of planned) if (metas.get(p.name)?.error) throw new HttpError(400, `${p.name}: ${metas.get(p.name).error}`);
  // requirements: in the worker image, installable from the package index, or refused (before anything is written)
  if (manifest.requirements != null && !Array.isArray(manifest.requirements)) throw new HttpError(400, 'operator.yaml: requirements must be a list, e.g. ["regex==2024.11.6"]');
  const requirements = cleanRequirements(manifest.requirements || []);
  const reqCheck = requirements.length ? await checkRequirements(requirements) : null;
  if (reqCheck) assertRequirements(reqCheck);

  await PackageBlob.collection.updateOne({ _id: sha }, { $setOnInsert: { data, size: data.length, created_at: new Date() } }, { upsert: true });
  const created = [];
  for (const p of planned) {
    const meta = metas.get(p.name);
    const doc = {
      name: p.name, version, source: 'package', status: 'active', sha256: sha, module: p.module, class: p.cls,
      shape: meta.shape || 'map', input_kind: meta.input_kind || 'file', output_ext: meta.output_ext || '.json',
      params: meta.params || {}, resources: meta.resources || {}, deterministic: meta.deterministic ?? true, level: meta.has_batch ? 2 : 1,
      parallel: Boolean(meta.parallel),
      description: p.o.description || meta.description || manifest.description || '', requirements,
      ...(reqCheck ? { requirements_check: slimCheck(reqCheck) } : {}),
      package: manifest.name || null, files, changelog: manifest.changelog || '', published_by: user, created_at: new Date(),
    };
    await OperatorVersion.collection.insertOne(doc);
    const latest = p.existing && compareSemver(p.existing.latest_version || '0.0.0', version) > 0 ? p.existing.latest_version : version;
    const isLatest = latest === version;
    await Operator.collection.updateOne(
      { name: p.name },
      {
        $set: {
          name: p.name, source: 'package', latest_version: latest, updated_at: new Date(),
          ...(isLatest ? { description: doc.description, category: meta.category || p.existing?.category || 'custom', shape: doc.shape, parallel: doc.parallel } : {}),
        },
        $setOnInsert: { status: 'active', owner: user, official: markOfficial, ...(markOfficial ? { official_by: user, official_at: new Date() } : {}), created_at: new Date() },
      },
      { upsert: true },
    );
    created.push({ name: p.name, version });
  }
  await queueSearch('operator', created.map((c) => c.name));
  await audit(user, 'package.publish', manifest.name || '?', created);
  return created;
}

/** What a version keeps of its requirements check (shown on the operator page). */
function slimCheck(c) {
  return {
    checked: c.checked, checked_at: c.checked_at, image_only: Boolean(c.image_only), index: c.index || null, error: c.error || null,
    items: (c.items || []).map((r) => ({ requirement: r.requirement, name: r.name || null, status: r.status, installed: r.installed ?? null, message: r.message || null })),
    install: c.install || [],
  };
}

/** Build a zip in memory from {path: Buffer|string}. */
export async function zipEntries(entries) {
  const zip = new yazl.ZipFile();
  for (const [p, data] of Object.entries(entries)) zip.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), p);
  zip.end();
  const chunks = [];
  for await (const c of zip.outputStream) chunks.push(c);
  return Buffer.concat(chunks);
}

/** The next patch version of an operator ("0.1.0" for a new name). */
export async function nextVersion(name) {
  const versions = await OperatorVersion.find({ name }).select('version').lean();
  if (!versions.length) return '0.1.0';
  const [maj, min, patch] = semverKey(versions.map((v) => v.version).sort(compareSemver).at(-1));
  return `${maj}.${min}.${patch + 1}`;
}

/** Read a class's declarations (shape, input kind, params, ...) without running it. */
export async function inspectCode(code, cls) {
  const meta = (await inspectSources([{ id: 'x', code, class: cls || undefined }])).get('x');
  if (meta?.error) throw new HttpError(400, meta.error);
  return meta;
}

/**
 * Create an operator version from source code (browser editor, "promote inline step"): the server builds the
 * package (operator.yaml + idfp_op_<name>/ops.py) and publishes it through the same path as a zip upload, so
 * every rule (immutable versions, name checks, static inspection) applies unchanged.
 */
/** Build an operator package (operator.yaml + <module>/ops.py) holding one class. */
export async function packageZip({ name, version, description = '', code, className, requirements = [], changelog = '', by }) {
  const module = `idfp_op_${sha256(name).slice(0, 12)}`; // a valid Python module name, whatever the operator name
  const manifest = {
    name, version: String(version), description, requirements, changelog,
    operators: [{ name, entry: `${module}.ops:${className}`, description }],
  };
  const zip = await zipEntries({
    'operator.yaml': `# created in IDFP by ${by}\n${YAML.stringify(manifest)}`,
    [`${module}/__init__.py`]: '',
    [`${module}/ops.py`]: code,
  });
  return { zip, module };
}

export async function createFromSource({ name: rawName, version, description = '', code, class: cls, requirements = [], changelog = '' }, actor) {
  const name = checkName(rawName, 'Operator name', OP_NAME_FORBID);
  if (!SEMVER_RE.test(String(version || ''))) throw new HttpError(400, 'version must be semver, e.g. 0.1.0');
  if (!String(code || '').trim()) throw new HttpError(400, 'code is empty');
  const meta = await inspectCode(code, cls);
  const reqs = (Array.isArray(requirements) ? requirements : String(requirements).split('\n')).map((r) => String(r).trim()).filter(Boolean);
  const { zip } = await packageZip({ name, version, description, code, className: meta.class, requirements: reqs, changelog, by: actor?.email || actor });
  return uploadPackage(zip, actor); // new operators are custom; admins mark them official on their page
}

/** Mark or unmark an operator as official (admins only; audited). */
export async function setOfficial(name, official, actor) {
  const op = await Operator.findOne({ name }).lean();
  if (!op) throw new HttpError(404, 'operator not found');
  await Operator.collection.updateOne({ name }, { $set: { official: !!official, official_by: actor.email, official_at: new Date() } });
  await queueSearch('operator', name);
  await audit(actor.email, official ? 'operator.official' : 'operator.unofficial', name);
  return { name, official: !!official };
}

export async function packageBytes(sha) {
  const doc = await PackageBlob.collection.findOne({ _id: sha });
  if (!doc) throw new HttpError(404, 'package not found');
  return Buffer.from(doc.data.buffer ?? doc.data);
}

/** Files and text of one file inside a package version (or a built-in's source). */
export async function operatorSource(name, version, path) {
  const v = await OperatorVersion.findOne({ name, version }).lean();
  if (!v) throw new HttpError(404, 'operator version not found');
  if (!v.sha256) throw new HttpError(404, 'this version has no package (written by an older platform: restart the API to republish it)');
  const { files, contents } = await readZip(await packageBytes(v.sha256));
  const entryFile = files.find((f) => f.startsWith(v.module.replaceAll('.', '/'))) || files[0];
  const pick = path || entryFile;
  return {
    files, path: pick, text: contents.get(pick)?.toString('utf8') ?? '',
    copy_text: contents.get(entryFile)?.toString('utf8') ?? '', class: v.class, requirements: v.requirements || [],
  };
}

/**
 * Admin: move platform content between IDCP servers (and keep backups). Export writes one zip:
 *
 *   manifest.json                         what is inside (source, date, who, items)
 *   operators/<package>@<version>.zip     operator packages exactly as stored (code, version, hash unchanged)
 *   flows/<name>.yaml                     description, presets, sensor, schedule (off), spec and layout of one version
 *   datasources/<name>.yaml               connector settings (secrets masked unless include_secrets)
 *   storage/<name>.yaml                   storage backends (secret keys masked unless include_secrets)
 *   docs/<slug>.yaml                      title, order, section (Docs list group), draft, body
 *   datasets/<urn>.yaml                   what people set on a catalog dataset: description, owners, tags, freshness, checks
 *   check-rules/<name>.yaml               a check rule (Check rules page) with its versions (checks name rule + version)
 *
 * Import reads such a zip: a dry run reports what would happen to each item; the real import applies it, in the order
 * storage → data sources → operators → check rules → flows → docs → datasets (so flows and datasets find what they
 * use). Nothing is ever deleted.
 */
import { Router } from 'express';
import { knownEditors } from '../services/editors.js';
import { sealDatasource, sealStorage, unopenable } from '../services/secrets.js';
import multer from 'multer';
import YAML from 'yaml';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { col } from '../config/db.js';
import { config } from '../config/env.js';
import { requireRole } from '../middleware/auth.js';
import { audit, DataSource, Flow, FlowVersion, Operator, OperatorVersion, StorageBackend, User } from '../models/index.js';
import { connectorOf, isSecret, MASK } from '../services/connectors.js';
import { uploadPackage } from '../services/registry.js';
import { Storage } from '../services/storage.js';
import { saveFlowVersion } from '../services/runs.js';
import { definitionOf, ruleName } from '../services/checkRules.js';
import { checkName, compareSemver, HttpError, newId, sha256 } from '../utils/util.js';
import { canonicalExports, checkErrors, cleanCheck, normalize, ruleRefs, specHash } from '../services/spec.js';
import { DOC_SECTIONS, slugOf } from './docs.js';
import { storageDoc } from './platform.js';
import { cronProblem } from '../services/maintenance.js';
import { queueSearch } from '../services/searchOutbox.js';
import { checkDocsLink } from '../services/docsLinks.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });
const docs = () => col('docs');
const blobs = () => col('package_blobs');

// ---------------------------------------------------------------- zip helpers

function zipOf(entries) {
  return new Promise((resolve, reject) => {
    const z = new yazl.ZipFile();
    for (const [name, data] of Object.entries(entries)) z.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data), name);
    z.end();
    const chunks = [];
    z.outputStream.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
  });
}

function unzip(buf) {
  return new Promise((resolve, reject) => {
    const files = {};
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(new HttpError(400, `not a zip file: ${err.message}`));
      zip.readEntry();
      zip.on('entry', (e) => {
        if (/\/$/.test(e.fileName)) return zip.readEntry();
        zip.openReadStream(e, (er, s) => {
          if (er) return reject(er);
          const chunks = [];
          s.on('data', (c) => chunks.push(c)).on('end', () => { files[e.fileName] = Buffer.concat(chunks); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(files));
    });
  });
}

const maskSettings = (connector, settings = {}) =>
  Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, isSecret(connector, k) && v ? MASK : v]));
const hasMask = (obj) => JSON.stringify(obj || {}).includes(MASK);
/** Secrets encrypted with another server's master key cannot be used here: say so (they must be entered again). */
const otherKey = (doc) => {
  const bad = unopenable(doc);
  return bad.length ? ` — ${bad.join(', ')} encrypted with another master key: enter again, or use that server's key` : '';
};

// ---------------------------------------------------------------- catalog datasets: only what people set on them
// (the rest, uses, schemas and results, is found again by the runs on the other server)

/** A dataset someone described, owns, tagged, watches or checks (worth carrying to another server). */
const curated = { $or: [{ description: { $nin: [null, ''] } }, { owners_set: true }, { 'tags.0': { $exists: true } }, { 'freshness.hours': { $gt: 0 } }, { 'checks.0': { $exists: true } }] };

const datasetFile = (d) => ({ urn: d._id, kind: d.kind, system: d.system || '', path: d.path || '', name: d.name, description: d.description || '',
  owners: d.owners_set ? d.owners || [] : [], tags: d.tags || [], freshness_hours: d.freshness?.hours || 0, checks: d.checks || [] });

/** What an incoming dataset file would change here: the settings this server does not have yet (or all, with "replace"). */
function datasetChanges(doc, here, replace) {
  const set = {};
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || v === 0;
  const take = (k, v, mine) => { if (!empty(v) && (replace || empty(mine))) set[k] = v; };
  take('description', doc.description, here?.description);
  take('owners', doc.owners, here?.owners_set ? here.owners : []);
  take('tags', doc.tags, here?.tags);
  take('freshness_hours', doc.freshness_hours, here?.freshness?.hours);
  take('checks', doc.checks, here?.checks);
  return set;
}

// ---------------------------------------------------------------- what can be exported

r.get('/transfer/catalog', requireRole('admin'), async (req, res) => {
  const ops = await Operator.find({ deleted: { $ne: true }, latest_version: { $ne: null } }, { name: 1, latest_version: 1, official: 1, description: 1, shape: 1 }).sort({ name: 1 }).lean();
  const pkgOf = {};
  for (const v of await OperatorVersion.find({}, { name: 1, version: 1, package: 1 }).lean()) pkgOf[`${v.name}@${v.version}`] = v.package || v.name;
  res.json({
    operators: ops.map((o) => ({ name: o.name, version: o.latest_version, official: Boolean(o.official), shape: o.shape || 'map', package: pkgOf[`${o.name}@${o.latest_version}`] || o.name })),
    flows: (await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }, { name: 1, latest_version: 1, draft: 1, updated_at: 1 }).sort({ name: 1 }).lean())
      .map((f) => ({ id: f._id, name: f.name, version: f.latest_version, working_copy: Boolean(f.draft) })),
    datasources: (await DataSource.find({}, { name: 1, connector: 1 }).sort({ name: 1 }).lean()).map((d) => ({ name: d.name, connector: d.connector })),
    storage: (await StorageBackend.find({}, { name: 1, tier: 1, kind: 1 }).sort({ name: 1 }).lean()).map((b) => ({ name: b.name, tier: b.tier, kind: b.kind })),
    // each page's translations: only their language codes (not the texts)
    docs: (await docs().aggregate([{ $match: { deleted: { $ne: true } } }, { $sort: { order: 1 } },
      { $project: { slug: 1, title: 1, draft: 1, languages: { $map: { input: { $objectToArray: { $ifNull: ['$translations', {}] } }, in: '$$this.k' } } } }]).toArray())
      .map((d) => ({ slug: d.slug, title: d.title, draft: Boolean(d.draft), languages: (d.languages || []).sort() })),
    datasets: (await col('datasets').find(curated, { projection: { _id: 1, name: 1, kind: 1 } }).sort({ name: 1 }).toArray())
      .map((d) => ({ urn: d._id, name: d.name, kind: d.kind })),
    check_rules: (await col('check_rules').find({}, { projection: { _id: 1, kind: 1, official: 1, latest_version: 1 } }).sort({ _id: 1 }).toArray())
      .map((x) => ({ name: x._id, kind: x.kind, official: Boolean(x.official), version: x.latest_version })),
  });
});

// ---------------------------------------------------------------- export

/** Everything there is: the selection a full backup exports. */
export async function everything() {
  return {
    flows: (await Flow.find({ deleted: { $ne: true }, system: { $ne: true } }, { _id: 1 }).lean()).map((f) => f._id),
    operators: (await Operator.find({ deleted: { $ne: true } }, { name: 1 }).lean()).map((o) => o.name),
    datasources: (await DataSource.find({}, { name: 1 }).lean()).map((d) => d.name),
    storage: (await StorageBackend.find({}, { name: 1 }).lean()).map((b) => b.name),
    docs: (await docs().find({ deleted: { $ne: true } }, { projection: { slug: 1 } }).toArray()).map((d) => d.slug),
    datasets: (await col('datasets').find(curated, { projection: { _id: 1 } }).toArray()).map((d) => d._id),
    check_rules: (await col('check_rules').find({}, { projection: { _id: 1 } }).toArray()).map((x) => x._id),
  };
}

/** Build an export file: {zip, manifest}. b: the selection and options (as POST /transfer/export takes them). */
export async function buildExport(b, user) {
  const want = (k) => new Set(Array.isArray(b[k]) ? b[k].map(String) : []);
  const opNames = want('operators');
  const flowIds = want('flows');
  const dsNames = want('datasources');
  const stNames = want('storage');
  const slugs = want('docs');
  const urns = want('datasets');
  const ruleNames = want('check_rules');
  const secrets = b.include_secrets === true;
  const withDeps = b.include_dependencies !== false;
  // history: every version of each flow and operator (default), or only the latest; working copies too (default)
  const allVersions = b.history !== 'latest';
  const workingCopies = b.include_working_copies !== false;
  // docs pages' translations: the languages listed (an empty list: English only), or all of them (default)
  const docLangs = Array.isArray(b.doc_languages) ? new Set(b.doc_languages.map(String)) : null;
  const translationsTo = (tr) => Object.fromEntries(Object.entries(tr || {}).filter(([lang]) => !docLangs || docLangs.has(lang)));
  const files = {};
  const manifest = { format: 'idfp-transfer/2', exported_at: new Date().toISOString(), exported_by: user, include_secrets: secrets,
    history: allVersions ? 'all' : 'latest', working_copies: workingCopies, doc_languages: docLangs ? [...docLangs].sort() : 'all',
    operators: [], flows: [], datasources: [], storage: [], docs: [], datasets: [], check_rules: [] };

  // flows first: their operators, data sources and storage can come along
  for (const f of await Flow.find({ _id: { $in: [...flowIds] }, deleted: { $ne: true }, system: { $ne: true } }).lean()) {
    const all = await FlowVersion.find({ flow_id: f._id }).sort({ version: 1 }).lean();
    const versions = (allVersions ? all : all.slice(-1)).map((v) => ({ version: v.version, message: v.message || '', created_at: v.created_at || null,
      created_by: v.created_by || null, spec: v.spec, layout: v.layout || {} }));
    const working = workingCopies && f.draft?.spec ? { spec: f.draft.spec, layout: f.draft.layout || {}, saved_at: f.draft.saved_at || null } : null;
    if (!versions.length && !working) continue;
    const latest = versions.at(-1) || working;
    files[`flows/${f.name}.yaml`] = YAML.stringify({ name: f.name, description: f.description || '', docs_link: f.docs_link || '', sensor: f.sensor || { enabled: false, asset: '' },
      schedule: { enabled: false, cron: f.schedule?.cron || '' }, param_presets: f.param_presets || [], editors: f.editors || [],
      spec: latest.spec, layout: latest.layout || {}, // the latest, for readers of the first file format
      versions, working_copy: working }, { lineWidth: 0 });
    manifest.flows.push({ name: f.name, versions: versions.map((v) => v.version), working_copy: Boolean(working) });
    if (withDeps) {
      for (const s of [...versions, ...(working ? [working] : [])].flatMap((v) => Object.values(v.spec.steps || {}))) {
        if (s.operator) opNames.add(String(s.operator).split('@')[0]);
        for (const d of [s.datasource, s.params?.datasource, ...(s.uses || [])]) if (d) dsNames.add(String(d));
        if (s.params?.backend) stNames.add(String(s.params.backend));
      }
      for (const v of [...versions, ...(working ? [working] : [])]) if (v.spec.execution?.storage) stNames.add(v.spec.execution.storage);
      // the check rules its steps' checks name
      for (const ref of ruleRefs(...[...versions, ...(working ? [working] : [])].flatMap((v) => Object.values(v.spec.steps || {}).map((x) => x?.checks)))) ruleNames.add(ref.rule);
      // the catalog settings of what the flow reads and writes: its dataset checks decide whether its runs fail
      for (const u of await col('dataset_uses').find({ flow_id: f._id, current: { $ne: false } }, { projection: { urn: 1 } }).toArray()) urns.add(u.urn);
    }
  }

  // operators: their packages, every version (or the latest); a package with several operators goes once per version.
  // Yanked versions come too (marked), so the history is the same on the other server. Working copies separately.
  const done = new Set();
  for (const o of await Operator.find({ name: { $in: [...opNames] }, deleted: { $ne: true } }).lean()) {
    const own = await OperatorVersion.find({ name: o.name }, { version: 1, package: 1, sha256: 1, status: 1 }).lean();
    own.sort((x, y) => compareSemver(x.version, y.version));
    for (const v of allVersions ? own : own.filter((x) => x.version === o.latest_version)) {
      const pkg = v.package || o.name;
      const key = `${pkg}@${v.version}`;
      if (!v.sha256 || done.has(key)) continue;
      done.add(key);
      const blob = await blobs().findOne({ _id: v.sha256 });
      if (!blob) continue;
      files[`operators/${key}.zip`] = Buffer.from(blob.data.buffer ?? blob.data);
      const members = await OperatorVersion.find({ package: pkg, version: v.version }, { name: 1 }).lean();
      manifest.operators.push({ package: pkg, version: v.version, sha256: v.sha256, official: Boolean(o.official), status: v.status || 'active',
        operators: members.length ? members.map((m) => m.name) : [o.name], editors: o.editors || [] });
    }
    if (workingCopies && o.draft?.code) {
      const { meta: _m, ...draft } = o.draft;
      files[`operators/${o.name}.working.yaml`] = YAML.stringify({ name: o.name, draft }, { lineWidth: 0 });
      manifest.operators.push({ working_copy: o.name });
    }
  }

  for (const d of await DataSource.find({ name: { $in: [...dsNames] } }).lean()) {
    const { _id, health, created_at: _c, updated_at: _u, ...doc } = d;
    if (!secrets) doc.settings = maskSettings(d.connector, d.settings);
    files[`datasources/${d.name}.yaml`] = YAML.stringify(doc, { lineWidth: 0 });
    manifest.datasources.push({ name: d.name, connector: d.connector });
  }
  for (const s of await StorageBackend.find({ name: { $in: [...stNames] } }).lean()) {
    const { _id, health, usage, created_at: _c, updated_at: _u, ...doc } = s;
    if (!secrets && doc.s3?.secret_key) doc.s3 = { ...doc.s3, secret_key: MASK };
    files[`storage/${s.name}.yaml`] = YAML.stringify(doc, { lineWidth: 0 });
    manifest.storage.push({ name: s.name, tier: s.tier, kind: s.kind });
  }
  for (const d of await docs().find({ slug: { $in: [...slugs] }, deleted: { $ne: true } }).toArray()) {
    const tr = translationsTo(d.translations);
    files[`docs/${d.slug}.yaml`] = YAML.stringify({ slug: d.slug, title: d.title, order: d.order ?? 100, section: d.section || 'more', draft: Boolean(d.draft), body: d.body || '', ...(Object.keys(tr).length ? { translations: tr } : {}) }, { lineWidth: 0 });
    manifest.docs.push({ slug: d.slug, title: d.title });
  }

  for (const d of await col('datasets').find({ _id: { $in: [...urns] }, ...curated }).toArray()) {
    files[`datasets/${encodeURIComponent(d._id)}.yaml`] = YAML.stringify(datasetFile(d), { lineWidth: 0 });
    manifest.datasets.push({ urn: d._id, name: d.name });
    if (withDeps) for (const ref of ruleRefs(d.checks)) ruleNames.add(ref.rule);
  }

  // check rules: every version (a check names the version it was saved with)
  for (const x of await col('check_rules').find({ _id: { $in: [...ruleNames] } }).toArray()) {
    const versions = (await col('check_rule_versions').find({ name: x._id }).sort({ version: 1 }).toArray())
      .map(({ _id, name, ...v }) => v);
    files[`check-rules/${encodeURIComponent(x._id)}.yaml`] = YAML.stringify({ name: x._id, kind: x.kind, description: x.description || '',
      official: Boolean(x.official), editors: x.editors || [], versions }, { lineWidth: 0 });
    manifest.check_rules.push({ name: x._id, kind: x.kind, versions: versions.map((v) => v.version) });
  }

  files['manifest.json'] = JSON.stringify(manifest, null, 2);
  return { zip: await zipOf(files), manifest };
}

r.post('/transfer/export', requireRole('admin'), async (req, res) => {
  const { zip, manifest } = await buildExport(req.body || {}, req.user.email);
  await audit(req.user.email, 'transfer.export', 'transfer', {
    operators: manifest.operators.length, flows: manifest.flows.length, datasources: manifest.datasources.length,
    storage: manifest.storage.length, docs: manifest.docs.length, datasets: manifest.datasets.length, check_rules: manifest.check_rules.length, include_secrets: manifest.include_secrets });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="idfp-export-${stamp}.zip"` });
  res.send(zip);
});

// ---------------------------------------------------------------- import

/**
 * The plan for one bundle: an entry per item with what would happen. policies: {flows: version|skip,
 * datasources: keep|replace, storage: keep|replace, docs: keep|replace}.
 */
async function plan(files, policies) {
  const items = [];
  const parse = (name) => YAML.parse(files[name].toString('utf8'));
  const names = Object.keys(files);
  for (const name of names.filter((n) => n.startsWith('storage/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    const exists = await StorageBackend.exists({ name: doc.name });
    const needsSecret = hasMask(doc.s3);
    items.push({ kind: 'storage', name: doc.name, file: name, doc,
      action: !exists ? 'add' : policies.storage === 'replace' ? 'replace' : 'keep',
      note: needsSecret ? 'its secret key is not in the file: enter it under Storage after the import' : '' });
  }
  for (const name of names.filter((n) => n.startsWith('datasources/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    const exists = await DataSource.exists({ name: doc.name });
    items.push({ kind: 'datasource', name: doc.name, file: name, doc,
      action: !exists ? 'add' : policies.datasources === 'replace' ? 'replace' : 'keep',
      note: hasMask(doc.settings) ? 'its passwords / keys are not in the file: enter them under Data sources after the import' : '' });
  }
  // operator versions in version order, so each package's latest is added last
  const opZips = names.filter((n) => n.startsWith('operators/') && n.endsWith('.zip'))
    .sort((x, y) => {
      const [, px, vx] = /^operators\/(.+)@([^@]+)\.zip$/.exec(x) || [];
      const [, py, vy] = /^operators\/(.+)@([^@]+)\.zip$/.exec(y) || [];
      return String(px).localeCompare(String(py)) || compareSemver(vx || '0.0.0', vy || '0.0.0');
    });
  for (const name of opZips) {
    const m = /^operators\/(.+)@([^@]+)\.zip$/.exec(name);
    if (!m) continue;
    const [, pkg, version] = m;
    const sha = sha256(files[name]);
    const existing = await OperatorVersion.findOne({ package: pkg, version }).lean() || await OperatorVersion.findOne({ name: pkg, version }).lean();
    let action = 'add';
    let note = '';
    if (existing) {
      action = existing.sha256 === sha ? 'same' : 'conflict';
      note = action === 'same' ? 'this exact version is already here' : `${version} exists here with different code: not imported (versions never change)`;
    }
    items.push({ kind: 'operator', name: `${pkg}@${version}`, file: name, action, note });
  }
  for (const name of names.filter((n) => n.startsWith('operators/') && n.endsWith('.working.yaml'))) {
    const doc = parse(name);
    const op = await Operator.findOne({ name: doc.name, deleted: { $ne: true } }).lean();
    const has = Boolean(op?.draft?.code);
    items.push({ kind: 'operator working copy', name: doc.name, file: name, doc,
      action: has && policies.working_copies !== 'replace' ? 'keep' : has ? 'replace' : 'add',
      note: has && policies.working_copies !== 'replace' ? 'a working copy exists here' : '' });
  }
  for (const name of names.filter((n) => n.startsWith('check-rules/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    items.push({ kind: 'check rule', name: String(doc.name), file: name, doc, ...(await rulePlan(doc)) });
  }
  for (const name of names.filter((n) => n.startsWith('flows/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    items.push({ kind: 'flow', name: doc.name, file: name, doc, ...(await flowPlan(doc, policies)) });
  }
  for (const name of names.filter((n) => n.startsWith('docs/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    const exists = await docs().findOne({ slug: doc.slug, deleted: { $ne: true } });
    items.push({ kind: 'doc', name: doc.slug, title: doc.title, file: name, doc,
      action: !exists ? 'add' : policies.docs === 'replace' ? 'replace' : 'keep' });
  }
  for (const name of names.filter((n) => n.startsWith('datasets/') && n.endsWith('.yaml'))) {
    const doc = parse(name);
    const here = await col('datasets').findOne({ _id: doc.urn });
    const bad = checkErrors(doc.checks);
    if (bad.length) doc.checks = [];
    const set = datasetChanges(doc, here, policies.datasets === 'replace');
    // a dataset that exists here keeps what was set here; only what it lacks is filled in (all with "replace")
    items.push({ kind: 'dataset', name: doc.urn, title: doc.name, file: name, doc, set,
      action: !here ? 'add' : !Object.keys(set).length ? 'keep' : policies.datasets === 'replace' ? 'replace' : 'fill',
      note: [here && Object.keys(set).length ? `sets ${Object.keys(set).join(', ')}` : '', bad.length ? `checks left out: ${bad.join('; ')}` : ''].filter(Boolean).join('; ') });
  }
  return items;
}

/**
 * What importing a flow does. With its history (versions): on a server without the flow, every version is recreated
 * with its own number; where the flow exists with the same history (same specs for the numbers both have), only the
 * missing later versions are added; where the history differs, the file's latest becomes the next version here
 * (policy "version") or nothing changes ("skip"). Files of the first format have one version: it becomes v1 or the
 * next version. The working copy follows the working-copy policy.
 */
async function flowPlan(doc, policies) {
  const here = await Flow.findOne({ name: doc.name, deleted: { $ne: true } }).lean();
  const incoming = Array.isArray(doc.versions) ? doc.versions : null; // null: first file format
  const wc = doc.working_copy?.spec ? 'with its working copy' : '';
  if (!here) {
    const n = incoming ? incoming.length : 1;
    return { action: 'add', mode: incoming ? 'history' : 'single', note: [incoming && n ? `v${incoming[0].version}–v${incoming.at(-1).version} (${n} version${n === 1 ? '' : 's'})` : '', wc].filter(Boolean).join(', ') };
  }
  const wcAction = !doc.working_copy?.spec ? null : here.draft?.spec && policies.working_copies !== 'replace' ? 'keep' : 'set';
  const wcNote = wcAction === 'set' ? 'working copy set' : wcAction === 'keep' ? 'its working copy here is kept' : '';
  if (incoming) {
    const mine = await FlowVersion.find({ flow_id: here._id }, { version: 1, spec_hash: 1 }).lean();
    const hashOf = new Map(mine.map((v) => [v.version, v.spec_hash]));
    const differs = incoming.filter((v) => hashOf.has(v.version) && hashOf.get(v.version) !== specHash(normalize(v.spec))).map((v) => v.version);
    const top = Math.max(0, ...mine.map((v) => v.version));
    if (!differs.length) {
      const missing = incoming.filter((v) => v.version > top);
      if (!missing.length) return { action: wcAction === 'set' ? 'working copy' : 'same', mode: 'history', append: [], wc: wcAction, note: ['all versions already here', wcNote].filter(Boolean).join('; ') };
      return { action: 'new versions', mode: 'history', append: missing.map((v) => v.version), wc: wcAction,
        note: [`adds v${missing[0].version}–v${missing.at(-1).version}`, wcNote].filter(Boolean).join('; ') };
    }
    if (policies.flows === 'skip') return { action: 'keep', mode: 'history', wc: wcAction, note: `its history differs here (v${differs.join(', v')})` };
    return { action: 'new version', mode: 'latest', wc: wcAction,
      note: [`history differs here (v${differs.join(', v')}): the file's latest becomes v${top + 1}`, wcNote].filter(Boolean).join('; ') };
  }
  if (policies.flows === 'skip') return { action: 'keep', mode: 'single' };
  return { action: 'new version', mode: 'single', note: `becomes v${(here.latest_version || 0) + 1} of the flow here` };
}

const ruleDef = (v) => JSON.stringify([v.kind, v.base ?? null, v.expression ?? null]);

/** What importing a check rule does: versions this server lacks are added with their own numbers; a version that
 *  exists here with another definition is a conflict (versions never change): nothing is imported then. */
async function rulePlan(doc) {
  const incoming = Array.isArray(doc.versions) ? doc.versions.filter((v) => Number.isInteger(Number(v.version))) : [];
  if (!incoming.length) return { action: 'conflict', note: 'no versions in the file' };
  const mine = new Map((await col('check_rule_versions').find({ name: doc.name }).toArray()).map((v) => [v.version, v]));
  if (!mine.size) return { action: 'add', append: incoming.map((v) => Number(v.version)), note: `v${incoming[0].version}–v${incoming.at(-1).version}` };
  const differs = incoming.filter((v) => mine.has(Number(v.version)) && ruleDef(mine.get(Number(v.version))) !== ruleDef(v)).map((v) => v.version);
  if (differs.length) return { action: 'conflict', note: `v${differs.join(', v')} differ here: not imported (versions never change)` };
  const missing = incoming.filter((v) => !mine.has(Number(v.version))).map((v) => Number(v.version));
  return missing.length ? { action: 'new versions', append: missing, note: `adds v${missing.join(', v')}` } : { action: 'same', note: 'all versions already here' };
}

/** Add a check rule's missing versions (a new rule belongs to whoever imports it; co-editors who exist here). */
async function importRule(it, user, t) {
  const d = it.doc;
  const name = ruleName(d.name);
  const add = d.versions.filter((v) => it.append.includes(Number(v.version))).sort((a, b) => a.version - b.version);
  for (const v of add) {
    const def = await definitionOf(v, v.kind); // the same rules as the Check rules page (expressions parsed again)
    await col('check_rule_versions').insertOne({ _id: `${name}@${v.version}`, name, version: Number(v.version), ...def, description: v.description || '',
      created_at: v.created_at ? new Date(v.created_at) : t, created_by: v.created_by || user, imported_at: t, imported_by: user });
  }
  const latest = await col('check_rule_versions').find({ name }).sort({ version: -1 }).limit(1).next();
  const here = await col('check_rules').findOne({ _id: name });
  const set = { kind: latest.kind, base: latest.base ?? null, expression: latest.expression ?? null, latest_version: latest.version, updated_at: t, updated_by: user };
  if (!here) {
    await col('check_rules').insertOne({ _id: name, name, ...set, description: String(d.description || '').slice(0, 2000), owner: user,
      editors: await knownEditors(d.editors, user), official: d.official === true, ...(d.official === true && { official_by: user, official_at: t }), created_at: t, created_by: user });
  } else await col('check_rules').updateOne({ _id: name }, { $set: set });
  await audit(user, 'check_rule.import', name, { versions: add.map((v) => v.version) });
  return `${here ? 'added' : 'created with'} v${add.map((v) => v.version).join(', v')}`;
}

/**
 * A flow from a file, before anything is written: a valid name, and a schedule that can fire (one that cannot is
 * brought in switched off, with a note). False (and a note on the item) when it cannot be imported.
 */
async function importableFlow(it) {
  const d = it.doc;
  try {
    d.name = checkName(d.name, 'Flow name');
  } catch (e) {
    it.note = e.message;
    return false;
  }
  if (d.schedule?.enabled && cronProblem(d.schedule.cron)) {
    it.note = [it.note, `schedule switched off: ${cronProblem(d.schedule.cron)}`].filter(Boolean).join('; ');
    d.schedule = { ...d.schedule, enabled: false };
  }
  return true;
}

const policiesOf = (b) => ({ flows: b.flows === 'skip' ? 'skip' : 'version', datasources: b.datasources === 'replace' ? 'replace' : 'keep',
  working_copies: b.working_copies === 'replace' ? 'replace' : 'keep',
  storage: b.storage === 'replace' ? 'replace' : 'keep', docs: b.docs === 'replace' ? 'replace' : 'keep', datasets: b.datasets === 'replace' ? 'replace' : 'keep' });

/** A flow file's docs link; one that is not a docs page or a web address is left out, not a failed import. */
const linkOf = (d) => { try { return checkDocsLink(d.docs_link); } catch { return ''; } };
/** A docs page's translations from an export file: {<lang>: {title, body, ...}}, only well-formed ones (null: none). */
const translationsOf = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [lang, tr] of Object.entries(v)) {
    if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(lang) || lang === 'en' || !tr || typeof tr.body !== 'string' || !tr.body.trim()) continue;
    out[lang] = { title: String(tr.title || '').slice(0, 200), body: tr.body, source_sha: String(tr.source_sha || ''), at: tr.at ? new Date(tr.at) : new Date(),
      by: String(tr.by || ''), machine: Boolean(tr.machine), reviewed: Boolean(tr.reviewed), kept_english: Number(tr.kept_english) || 0 };
  }
  return Object.keys(out).length ? out : null;
};

/** Recreate a flow's versions with their own numbers (and its working copy): a new flow, or the missing later versions. */
async function importFlowHistory(it, manifest, user, t) {
  const d = it.doc;
  let flow = await Flow.findOne({ name: d.name, deleted: { $ne: true } }).lean();
  if (!flow) {
    flow = { _id: newId('f-'), name: d.name, description: d.description || '', docs_link: linkOf(d), owner: user, editors: await knownEditors(d.editors, user), latest_version: 0,
      schedule: d.schedule || { enabled: false, cron: '' }, sensor: d.sensor || { enabled: false, asset: '' },
      param_presets: d.param_presets || [], watermarks: {}, created_at: t, updated_at: t };
    await Flow.collection.insertOne(flow);
  }
  const add = it.append ? d.versions.filter((v) => it.append.includes(v.version)) : d.versions;
  for (const v of add) {
    const spec = normalize(v.spec);
    // history as it was: the same number, message, author and time (not checked again: it was published there)
    await FlowVersion.collection.insertOne({ _id: newId('fv-'), flow_id: flow._id, version: v.version, spec, spec_hash: specHash(spec), layout: v.layout || {},
      yaml: null, message: v.message || '', created_by: v.created_by || user, created_at: v.created_at ? new Date(v.created_at) : t,
      imported_at: t, imported_by: user });
  }
  const top = Math.max(flow.latest_version || 0, ...add.map((v) => v.version));
  // the next version published here continues after the imported ones
  await col('counters').updateOne({ _id: `flow:${flow._id}` }, { $max: { seq: top } }, { upsert: true });
  const set = { latest_version: top, updated_at: t };
  if (d.working_copy?.spec && it.wc !== 'keep') set.draft = { spec: canonicalExports(d.working_copy.spec), layout: d.working_copy.layout || {}, saved_at: t };
  await Flow.collection.updateOne({ _id: flow._id }, { $set: set });
  await audit(user, 'flow.import', d.name, { versions: add.map((v) => v.version), working_copy: Boolean(set.draft) });
  const parts = [];
  if (add.length) parts.push(`added v${add[0].version}–v${add.at(-1).version}`);
  if (set.draft) parts.push('working copy set');
  return parts.join(', ') || 'kept as it is here';
}

/** Add a dataset's settings (owners: only active accounts here; a freshness rule starts its clock now). */
async function importDataset(it, user, t) {
  const d = it.doc;
  const s = it.set;
  const $set = { updated_at: t, updated_by: user };
  if ('description' in s) $set.description = String(s.description).slice(0, 5000);
  if ('owners' in s) {
    const want = s.owners.map((x) => String(x).toLowerCase());
    $set.owners = (await User.find({ email: { $in: want }, disabled: { $ne: true }, pending: { $ne: true } }, { email: 1 }).lean()).map((u) => u.email);
    if ($set.owners.length) $set.owners_set = true; else delete $set.owners;
  }
  if ('tags' in s) $set.tags = s.tags.map(String).slice(0, 30);
  if ('freshness_hours' in s && (!Number.isInteger(Number(s.freshness_hours)) || Number(s.freshness_hours) < 1 || Number(s.freshness_hours) > 24 * 366)) delete s.freshness_hours; // as the dataset page allows
  if ('freshness_hours' in s) Object.assign($set, { freshness: { hours: Number(s.freshness_hours), set_at: t, set_by: user } });
  if ('checks' in s) $set.checks = s.checks.map(cleanCheck);
  await col('datasets').updateOne({ _id: d.urn }, {
    $set, ...('freshness' in $set ? { $unset: { late_since: '' } } : {}),
    $setOnInsert: { kind: d.kind, system: d.system || '', path: d.path || '', name: d.name || d.urn, first_seen: t, last_seen: null, added_by: user, added_at: t,
      ...(!('owners' in $set) ? { owners: [] } : {}), ...(!('tags' in $set) ? { tags: [] } : {}), ...(!('description' in $set) ? { description: '' } : {}) },
  }, { upsert: true });
  await audit(user, 'dataset.import', d.urn, { fields: Object.keys(s) });
  return it.action === 'add' ? 'added' : it.action === 'replace' ? 'replaced' : `filled in: ${Object.keys(s).join(', ')}`;
}

r.post('/transfer/import', requireRole('admin'), upload.single('file'), async (req, res) => {
  // the file: uploaded, or a stored backup (uri on a storage backend)
  let buf = req.file?.buffer;
  if (!buf && req.body?.uri) buf = await (await Storage.load()).read(String(req.body.uri));
  if (!buf) throw new HttpError(400, 'choose an export file (.zip)');
  req.file ||= { originalname: String(req.body.uri) };
  const files = await unzip(buf);
  if (!files['manifest.json']) throw new HttpError(400, 'this zip is not an IDCP export (no manifest.json)');
  const manifest = JSON.parse(files['manifest.json'].toString('utf8'));
  const policies = policiesOf(req.body || {});
  const items = await plan(files, policies);
  const view = items.map(({ kind, name, title, action, note }) => ({ kind, name, title, action, note: note || '' }));
  if (String(req.query.dry_run) === '1') return res.json({ manifest, items: view });

  const actor = { email: req.user.email, role: 'admin' };
  const results = [];
  const t = new Date();
  for (const it of items) {
    const ok = it.kind !== 'flow' || it.action === 'keep' || await importableFlow(it); // may add a note
    const out = { kind: it.kind, name: it.name, action: it.action, result: 'skipped', note: it.note };
    try {
      if (it.kind === 'storage' && ['add', 'replace'].includes(it.action)) {
        const { _id, created_at: _c, updated_at: _u, ...raw } = it.doc;
        if (raw.s3?.secret_key === MASK) raw.s3.secret_key = '';
        const doc = { ...raw, ...storageDoc(raw) }; // the same rules as the Storage form (bucket or mount path, kind, tier)
        await StorageBackend.collection.updateOne({ name: doc.name }, { $set: { ...sealStorage(doc), updated_at: t }, $setOnInsert: { created_at: t } }, { upsert: true });
        out.result = (it.action === 'add' ? 'added' : 'replaced') + otherKey(doc);
      } else if (it.kind === 'datasource' && ['add', 'replace'].includes(it.action)) {
        const { _id, created_at: _c, updated_at: _u, ...doc } = it.doc;
        doc.settings = Object.fromEntries(Object.entries(doc.settings || {}).map(([k, v]) => [k, v === MASK ? '' : v]));
        // a name and a connector this server has (secrets left out of the file are filled in later, in the form)
        doc.name = checkName(doc.name, 'Data source name', '/');
        await connectorOf(doc.connector);
        await DataSource.collection.updateOne({ name: doc.name }, { $set: { ...sealDatasource(doc), updated_at: t }, $setOnInsert: { created_at: t } }, { upsert: true });
        out.result = (it.action === 'add' ? 'added' : 'replaced') + otherKey(doc);
      } else if (it.kind === 'operator' && it.action === 'add') {
        const pkgManifest = (manifest.operators || []).find((o) => `${o.package}@${o.version}` === it.name);
        await uploadPackage(files[it.file], actor, { official: pkgManifest?.official === true });
        if (pkgManifest?.editors?.length) { // co-editors who exist here, on operators that have none yet
          const editors = await knownEditors(pkgManifest.editors, req.user.email);
          if (editors.length) await Operator.collection.updateMany({ name: { $in: pkgManifest.operators || [] }, $or: [{ editors: { $exists: false } }, { editors: { $size: 0 } }] }, { $set: { editors } });
        }
        if (pkgManifest?.status === 'yanked') { // it was taken out of use there: here too
          await OperatorVersion.collection.updateMany({ version: pkgManifest.version, name: { $in: pkgManifest.operators || [] } }, { $set: { status: 'yanked' } });
        }
        out.result = pkgManifest?.status === 'yanked' ? 'added (yanked, as there)' : 'added';
      } else if (it.kind === 'operator working copy' && it.action !== 'keep') {
        const op = await Operator.findOne({ name: it.doc.name, deleted: { $ne: true } }).lean();
        if (!op) throw new HttpError(404, 'the operator is not here (import its versions first)');
        await Operator.collection.updateOne({ _id: op._id }, { $set: { draft: { ...it.doc.draft, saved_by: req.user.email, saved_at: t } } });
        out.result = it.action === 'add' ? 'working copy added' : 'working copy replaced';
      } else if (!ok) {
        out.result = 'failed';
      } else if (it.kind === 'flow' && it.mode === 'history' && it.action !== 'keep') {
        out.result = await importFlowHistory(it, manifest, req.user.email, t);
      } else if (it.kind === 'flow' && it.action !== 'keep') {
        const d = it.doc;
        let flow = await Flow.findOne({ name: d.name, deleted: { $ne: true } }).lean();
        if (!flow) {
          flow = { _id: newId('f-'), name: d.name, description: d.description || '', docs_link: linkOf(d), owner: req.user.email, editors: await knownEditors(d.editors, req.user.email), latest_version: 0,
            schedule: d.schedule || { enabled: false, cron: '' }, sensor: d.sensor || { enabled: false, asset: '' },
            param_presets: d.param_presets || [], watermarks: {}, created_at: t, updated_at: t };
          await Flow.collection.insertOne(flow);
        }
        try {
          const v = await saveFlowVersion(flow._id, d.spec, d.layout || {}, `Imported from an export of ${manifest.exported_at?.slice(0, 10) || 'another server'}`, req.user.email);
          out.result = `added as v${v.version ?? '?'}`;
        } catch (e) { // e.g. it needs a data source this server does not have: keep it as a working copy to fix in the editor
          await Flow.collection.updateOne({ _id: flow._id }, { $set: { draft: { spec: canonicalExports(d.spec), layout: d.layout || {}, saved_at: t } } });
          const why = (e.details?.errors || []).map((x) => `${x.step ? `${x.step}: ` : ''}${x.message}`).join('; ') || e.message;
          out.result = 'added as a working copy (not published)';
          out.note = why;
        }
      } else if (it.kind === 'doc' && ['add', 'replace'].includes(it.action)) {
        const d = it.doc;
        // the Docs list group: files from older exports have none ('more', as for a new page)
        d.slug = slugOf(d.slug);
        if (!d.slug || d.slug === '.' || d.slug === '..' || !String(d.title ?? '').trim()) throw new HttpError(400, 'a page needs a title and an address');
        // translations one language at a time: languages the file does not hold stay as they are here
        const trs = Object.fromEntries(Object.entries(translationsOf(d.translations) || {}).map(([lang, tr]) => [`translations.${lang}`, tr]));
        await docs().updateOne({ slug: d.slug }, { $set: { slug: d.slug, title: String(d.title).trim().slice(0, 200), order: Number.isFinite(Number(d.order)) ? Number(d.order) : 100, section: DOC_SECTIONS.includes(d.section) ? d.section : 'more', draft: Boolean(d.draft), body: d.body || '',
          deleted: false, updated_at: t, updated_by: req.user.email, ...trs }, $setOnInsert: { created_at: t } }, { upsert: true });
        out.result = it.action === 'add' ? 'added' : 'replaced';
      } else if (it.kind === 'check rule' && ['add', 'new versions'].includes(it.action)) {
        out.result = await importRule(it, req.user.email, t);
      } else if (it.kind === 'dataset' && it.action !== 'keep') {
        out.result = await importDataset(it, req.user.email, t);
      } else if (it.action === 'same' || it.action === 'keep') {
        out.result = 'kept as it is here';
      }
    } catch (e) {
      out.result = 'failed';
      out.note = e.message;
    }
    results.push(out);
  }
  await audit(req.user.email, 'transfer.import', 'transfer', { file: req.file.originalname, items: results.length,
    failed: results.filter((x) => x.result === 'failed').length });
  await queueSearch('all'); // many things may have changed: the search index compares everything soon
  res.json({ manifest, results });
});

export default r;

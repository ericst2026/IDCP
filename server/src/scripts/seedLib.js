/**
 * Development seed data: storage backends, a demo database source, sample PDFs in a nested folder tree
 * (with OCR-style errors), the example operator package, users and three example flows. Idempotent.
 * Used by `npm run seed` and by the end-to-end tests (with local folders instead of MinIO).
 */
import fs from 'node:fs/promises';
import mongoose from 'mongoose';
import { openDatasource, sealAll } from '../services/secrets.js';
import { catalog } from '../services/connectors.js';
import path from 'node:path';
import YAML from 'yaml';
import yazl from 'yazl';
import { config } from '../config/env.js';
import { DataSource, Flow, OperatorVersion, StorageBackend, User } from '../models/index.js';
import { mongoDb } from '../services/connectors.js';
import { uploadPackage } from '../services/registry.js';
import { addDataset } from '../services/catalog.js';
import { seedContent } from '../services/contentIndex.js';
import { saveFlowVersion } from '../services/runs.js';
import { queueSearch } from '../services/searchOutbox.js';
import { canonicalExports } from '../services/spec.js';
import { makeUri, Storage } from '../services/storage.js';
import { newId } from '../utils/util.js';
import { installSeedDocsLinks } from '../services/docsLinks.js';

const E = process.env;

// cold and warm are S3 (MinIO) by default. Without an S3 server (IDCP without Docker on Windows, install/windows.md),
// IDFP_SEED_COLD_PATH and IDFP_SEED_WARM_PATH make them plain folders instead.
const s3OrFolder = (name, label, endpoint, folder) => (folder
  ? { name, tier: name, kind: 'posix', label: `Folder (${label})`, posix: { path: folder } }
  : { name, tier: name, kind: 's3', label: `MinIO (${label})`, s3: { endpoint, bucket: name, access_key: `idfp-${name}`, secret_key: `idfp-${name}-secret`, region: '' } });

export const BACKENDS = [
  s3OrFolder('cold', 'raw archive', E.IDFP_SEED_COLD_ENDPOINT || 'http://minio-cold:9000', E.IDFP_SEED_COLD_PATH),
  s3OrFolder('warm', 'run work area; stands in for Ceph RGW', E.IDFP_SEED_WARM_ENDPOINT || 'http://minio-warm:9000', E.IDFP_SEED_WARM_PATH),
  { name: 'hot', tier: 'hot', kind: 'posix', label: 'Shared folder standing in for BeeGFS / 3FS (published results)', posix: { path: E.IDFP_SEED_HOT_PATH || '/data/hot' } },
];

const DEMO_MONGO = E.IDFP_SEED_DEMO_MONGO || 'mongodb://mongo:27017';
export const DATASOURCES = [
  { name: 'demo-mongo', connector: 'mongodb', label: 'Demo MongoDB (orders)',
    settings: { uri: DEMO_MONGO, database: 'idfp_demo' }, limits: { max_connections: 8 } },
  { name: 'nemotron-mongo', connector: 'mongodb', label: 'Nemotron sample (one collection per parquet file)',
    settings: { uri: DEMO_MONGO, database: 'nemotron' }, limits: { max_connections: 8 } },
  { name: 'crm-mongo', connector: 'mongodb', label: 'CRM: customers (example database)',
    settings: { uri: DEMO_MONGO, database: 'idfp_crm' }, limits: { max_connections: 8 } },
  { name: 'warehouse-mongo', connector: 'mongodb', label: 'Warehouse: joined results (example database)',
    settings: { uri: DEMO_MONGO, database: 'idfp_warehouse' }, limits: { max_connections: 8 } },
];

/** The CRM example database's customers (example-join-databases joins the demo orders with them). */
export const CUSTOMERS = [
  { customer: 'acme', name: 'Acme Corporation', industry: 'manufacturing', segment: 'enterprise', discount: 0.10 },
  { customer: 'globex', name: 'Globex Industries', industry: 'energy', segment: 'mid-market', discount: 0.05 },
  { customer: 'initech', name: 'Initech Software', industry: 'software', segment: 'enterprise', discount: 0.12 },
  { customer: 'umbrella', name: 'Umbrella Group', industry: 'healthcare', segment: 'small', discount: 0.0 },
];

// ---------------------------------------------------------------- example table folders (Parquet, ORC)

// runtime/seed/data/tables/<folder>/*: made by tools/make_example_tables.py. Each folder goes to cold:tables/<folder>/ and
// becomes one dataset with content search on (each row is a search result).
export const SAMPLE_TABLES = [
  { folder: 'products-parquet', description: 'Example: a product catalogue in 3 Parquet files (600 rows). Content search is on: try "titanium" or "waterproof kettle".' },
  { folder: 'tickets-orc', description: 'Example: maintenance tickets in 3 ORC files (600 rows). Content search is on: try "overheating" or "firmware".' },
];

async function seedTables(st, log) {
  const dir = path.join(config.runtimeDir, 'seed', 'data', 'tables');
  for (const t of SAMPLE_TABLES) {
    let files = [];
    try { files = (await fs.readdir(path.join(dir, t.folder))).sort(); } catch { continue; }
    for (const f of files) {
      const uri = makeUri('cold', `tables/${t.folder}/${f}`);
      if (!(await st.exists(uri))) await st.write(uri, await fs.readFile(path.join(dir, t.folder, f)));
    }
    const urn = `st:cold/tables/${t.folder}`;
    if (!(await mongoose.connection.collection('datasets').findOne({ _id: urn }, { projection: { _id: 1 } }))) {
      await addDataset({ kind: 'folder', system: 'cold', path: `tables/${t.folder}`, description: t.description }, config.adminEmail);
      await mongoose.connection.collection('datasets').updateOne({ _id: urn }, { $set: { owners: [config.adminEmail], tags: ['example'] } });
      await seedContent(urn, config.adminEmail);
      await queueSearch('dataset', urn);
      log(`[seed] example dataset ${urn} (content search on)`);
    }
  }
}

// ---------------------------------------------------------------- sample PDFs

const PARAGRAPHS = [
  'This agreement sets out the terms under which the company provides document processing services.',
  'The payment amount is due within thirty days of the statement date. Late payment incurs a fee.',
  'Each party shall keep the documents and any comment received confidential for a period of five years.',
  'A summary of the assessment is attached. The number of pages processed is listed per month.',
  'The service levels apply to all documents received before the cut-off time on a business day.',
  'Either party may end this agreement with ninety days written notice to the other party.',
];
export const OCR_ERRORS = [['payment', 'payrnent'], ['amount', 'arnount'], ['summary', 'surnmary'], ['company', 'c0mpany'],
  ['documents', 'd0cuments'], ['terms', 'terrns'], ['time', 'tirne'], ['number', 'nurnber']];

export const SAMPLE_TREE = {
  'scans/2023/contracts/service-agreement.pdf': [3, 0.6],
  'scans/2023/contracts/nda.pdf': [1, 0.0],
  'scans/2023/invoices/jan/invoice-0001.pdf': [1, 0.4],
  'scans/2023/invoices/feb/annual-report.pdf': [6, 0.5],
  'scans/2024/statement.pdf': [2, 0.2],
  'scans/cover-letter.pdf': [1, 0.0],
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pdfEscape = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** A small valid PDF (Helvetica text), enough for text extraction. */
export function makePdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const lines of pages) {
    const content = `BT /F1 11 Tf 15 TL 72 740 Td ${lines.map((l) => `(${pdfEscape(l)}) Tj T*`).join(' ')} ET`;
    const pageId = objs.length + 1;
    const contentId = objs.length + 2;
    kids.push(`${pageId} 0 R`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function wrap(text, width = 80) {
  const lines = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    if (cur.length + w.length + 1 > width) {
      lines.push(cur);
      cur = w;
    } else cur = `${cur} ${w}`.trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

export function samplePdfs() {
  const rand = rng(42);
  const out = {};
  for (const [p, [nPages, noise]] of Object.entries(SAMPLE_TREE)) {
    const title = path.basename(p, '.pdf').replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const pages = [];
    for (let i = 0; i < nPages; i += 1) {
      const lines = [`${title} - page ${i + 1}`, ''];
      for (let j = 0; j < 3; j += 1) {
        let para = PARAGRAPHS[Math.floor(rand() * PARAGRAPHS.length)];
        for (const [good, bad] of OCR_ERRORS) if (rand() < noise) para = para.replaceAll(good, bad);
        lines.push(...wrap(para), '');
      }
      pages.push(lines);
    }
    out[p] = makePdf(pages);
  }
  return out;
}

// ---------------------------------------------------------------- example operator package & flows

export async function packageZip(dir) {
  const zip = new yazl.ZipFile();
  const walk = async (d) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      if (e.name === '__pycache__' || e.name.endsWith('.pyc')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else zip.addBuffer(await fs.readFile(full), path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  await walk(dir);
  zip.end();
  const chunks = [];
  for await (const c of zip.outputStream) chunks.push(c);
  return Buffer.concat(chunks);
}

export const ENRICH_SRC = `from flowsdk import Operator, param


class EnrichOrders(Operator):
    """Inline step logic: one page of order rows in, enriched rows out."""
    input_kind = "records"
    output_ext = ".json"
    params = {"tax_rate": param(0.1, description="Tax rate added to the amount")}

    def process(self, rows, ctx):
        out = []
        for r in rows:
            total = round(float(r["amount"]) * (1 + float(self.p["tax_rate"])), 2)
            out.append({
                "order_id": r["order_id"],
                "customer": r["customer"],
                "amount": r["amount"],
                "total_with_tax": total,
                "size": "large" if total > 500 else "small",
                "updated_at": r["updated_at"],
            })
        return out
`;

export const STATS_SRC = `from flowsdk import Operator


class DocStats(Operator):
    """Inline step logic: simple statistics for one document."""
    input_kind = "text"
    output_ext = ".json"

    def process(self, text, ctx):
        words = text.split()
        return {"words": len(words), "lines": text.count("\\n") + 1, "chars": len(text)}
`;

export const FLOWS = [
  {
    name: 'pdf-ocr',
    description: 'PDFs in nested folders -> text -> chunks -> quality score -> correct low-score chunks -> rebuild documents -> publish to the hot tier.',
    spec: {
      params: { threshold: 0.8 },
      steps: {
        list: { operator: 'list_files', params: { backend: 'cold', prefix: 'scans', include: ['**/*.pdf'] } },
        stage: { operator: 'stage', inputs: ['list'], strategy: 'ray_tasks', batch_size: 4 },
        ocr: { operator: 'pdf_text', inputs: ['stage'], strategy: 'ray_actors', replicas: 2, batch_size: 2 },
        chunk: { operator: 'md_chunker', inputs: ['ocr'], params: { max_chars: 400 } },
        score: { operator: 'chunk_score', inputs: ['chunk'], batch_size: 64 },
        correct: { operator: 'fix_ocr', inputs: ['score'], when: 'score < params.threshold', context: { from: 'chunk', window: 1 }, strategy: 'ray_actors', replicas: 1, batch_size: 16 },
        assemble: { operator: 'merge_text', inputs: ['correct'], group_of: 'chunk' },
        publish: { operator: 'publish_files', inputs: ['assemble'], params: { backend: 'hot', path: 'ocr-corpus' } },
      },
      exports: [{ step: 'ocr', asset: 'ocr-md' }, { step: 'assemble', asset: 'scans-md' }],
    },
  },
  {
    name: 'orders-enrich',
    description: 'Database to database: read orders incrementally (watermark), enrich with inline step logic, upsert into another collection.',
    spec: {
      params: { tax_rate: 0.1 },
      steps: {
        orders: { operator: 'datasource_read', datasource: 'demo-mongo', params: { datasource: 'demo-mongo', target: 'orders', page_size: 20, watermark_field: 'updated_at' } },
        enrich: { code: { source: ENRICH_SRC }, inputs: ['orders'], params: { tax_rate: '${params.tax_rate}' } },
        save: { operator: 'datasource_write', inputs: ['enrich'], params: { datasource: 'demo-mongo', target: 'orders_enriched', key: ['order_id'] } },
      },
    },
  },
  {
    name: 'doc-stats',
    description: 'Flow chaining: reads the scans-md data asset published by pdf-ocr and computes statistics per document.',
    spec: {
      steps: {
        docs: { operator: 'asset_items', params: { asset: 'scans-md', version: 'latest' } },
        stats: { code: { source: STATS_SRC }, inputs: ['docs'], strategy: 'local' },
      },
    },
    sensor: { enabled: true, asset: 'scans-md' },
  },
];

export async function demoOrders(ds, n = 60) {
  const rand = rng(7);
  const base = Date.UTC(2026, 10, 1);
  return Array.from({ length: n }, (_, i) => ({
    order_id: `o-${String(i).padStart(4, '0')}`,
    customer: ['acme', 'globex', 'initech', 'umbrella'][Math.floor(rand() * 4)],
    amount: Math.round((20 + rand() * 880) * 100) / 100,
    updated_at: new Date(base + i * 7 * 3600 * 1000).toISOString(),
  }));
}

export async function seed({ backends = BACKENDS, datasources = DATASOURCES, samples = true, log = console.log } = {}) {
  for (const b of backends) await StorageBackend.collection.updateOne({ name: b.name }, { $setOnInsert: { ...b, created_at: new Date() } }, { upsert: true });
  for (const d of datasources) await DataSource.collection.updateOne({ name: d.name }, { $setOnInsert: { ...d, projects: ['*'], created_at: new Date() } }, { upsert: true });
  await catalog().catch(() => null); // which settings are secret
  await sealAll('the seed'); // with a master key: stored encrypted at once
  for (const [email, role] of [['engineer@idfp.local', 'engineer'], ['viewer@idfp.local', 'viewer']]) {
    if (!(await User.exists({ email }))) await User.create({ email, name: role[0].toUpperCase() + role.slice(1), role, password: await User.hashPassword(`${role}1234`) });
  }
  if (!(await User.exists({ role: 'admin' }))) {
    await User.create({ email: config.adminEmail, name: 'Administrator', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  }

  // operators (pdf_tools included) come from runtime/seed/operators: installed before this (installSeedOperators)

  if (samples) {
    const st = await Storage.load();
    for (const [p, data] of Object.entries(samplePdfs())) {
      const uri = makeUri('cold', p);
      if (!(await st.exists(uri))) await st.write(uri, data);
    }
    log('[seed] sample PDFs in cold:scans/');
    await seedTables(st, log);
    try {
      const ds = openDatasource(await DataSource.findOne({ name: 'demo-mongo' }).lean());
      const db = await mongoDb(ds);
      if ((await db.collection('orders').countDocuments()) === 0) {
        await db.collection('orders').insertMany(await demoOrders(ds));
        log('[seed] demo orders inserted into idfp_demo.orders');
      }
      const crm = await mongoDb(openDatasource(await DataSource.findOne({ name: 'crm-mongo' }).lean()));
      if ((await crm.collection('customers').countDocuments()) === 0) {
        await crm.collection('customers').insertMany(CUSTOMERS.map((c) => ({ ...c })));
        log('[seed] example customers inserted into idfp_crm.customers');
      }
    } catch (e) {
      log(`[seed] demo database not seeded: ${e.message}`);
    }
  }

  await seedFlows(log);
  await installSeedDocsLinks();
}

/**
 * The flows that ship with IDFP: runtime/seed/flows/<name>.yaml (name, description, sensor, schedule, spec, layout),
 * each published as its first version. Installed once: a flow that exists (or was deleted) is never touched.
 */
export async function seedFlows(log = console.log, dir = path.join(config.runtimeDir, 'seed', 'flows')) {
  let files = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.yaml')).sort();
  } catch {
    return;
  }
  for (const file of files) {
    const f = YAML.parse(await fs.readFile(path.join(dir, file), 'utf8'));
    if (await Flow.exists({ $or: [{ name: f.name }, { original_name: f.name, deleted: true }] })) continue;
    const flow = {
      _id: newId('f-'), name: f.name, description: f.description || '', owner: config.adminEmail, latest_version: 0,
      schedule: f.schedule || { enabled: false, cron: '' }, sensor: f.sensor || { enabled: false, asset: '' },
      param_presets: f.param_presets || [], watermarks: {}, seeded: true, created_at: new Date(), updated_at: new Date(),
    };
    await Flow.collection.insertOne(flow);
    try {
      await saveFlowVersion(flow._id, f.spec, f.layout || {}, 'Initial version (seed)', config.adminEmail);
      log(`[seed] flow ${f.name} v1`);
    } catch (e) { // e.g. an operator it needs is missing: keep the flow as a working copy to fix in the editor
      await Flow.collection.updateOne({ _id: flow._id }, { $set: { draft: { spec: canonicalExports(f.spec), layout: f.layout || {}, saved_at: new Date() } } });
      log(`[seed] flow ${f.name}: not published (${e.message}); kept as a working copy`);
    }
  }
}

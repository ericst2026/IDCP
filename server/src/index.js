import { config } from './config/env.js';
import { sealAll, secretsStatus } from './services/secrets.js';
import { connectDB } from './config/db.js';
import { createApp } from './app.js';
import { Flow, Operator, syncAllIndexes, User } from './models/index.js';
import { catalog } from './services/connectors.js';
import { installSeedDocs } from './routes/docs.js';
import { usernameFrom } from './routes/auth.js';
import { installSeedOperators } from './services/registry.js';
import { installSeedDocsLinks } from './services/docsLinks.js';
import { startScheduler, stopScheduler } from './services/scheduler.js';
import { startSearchIndexer, stopSearchIndexer } from './services/searchIndex.js';
import { settings } from './services/settings.js';
import { col } from './config/db.js';
import { loadServerTexts } from './utils/i18n.js';
import { uiLanguages } from './utils/languages.js';

try {
  await connectDB(config.mongoUri);
} catch (err) {
  console.error(`[db] could not connect to ${config.mongoUri}: ${err.message}`);
  process.exit(1);
}
await syncAllIndexes();
// the server's messages as translated in the app (Admin → Settings → Translation), and the UI's language list
await loadServerTexts(col('ui_translations'));
await uiLanguages();

// Bootstrap the first admin account so a fresh install can sign in.
if (!(await User.exists({ role: 'admin' }))) {
  await User.create({ email: config.adminEmail, name: 'Administrator', role: 'admin', password: await User.hashPassword(config.adminPassword) });
  console.log(`[auth] created initial admin ${config.adminEmail} (change the password!)`);
}

// Things created by the example seed belong to the admin (older seeds wrote the owner 'seed').
for (const Model of [Flow, Operator]) await Model.collection.updateMany({ owner: { $in: ['seed', null] } }, { $set: { owner: config.adminEmail } });

// every account has a User ID (sign in with it or the email): older accounts get one from their email
for (const u of await User.find({ username: { $in: [null, ''] } }).select('email').lean()) {
  await User.collection.updateOne({ _id: u._id }, { $set: { username: await usernameFrom(u.email) } });
}

// describe the connectors now, in the background (a Python helper, a few seconds): the data source list needs it,
// and the first person opening that page should not wait for it
catalog().catch((err) => console.error(`[connectors] could not describe the connectors: ${err.message}`))
  .then(() => sealAll())
  .then((r) => { if (r?.encrypted || r?.rotated) console.log(`[secrets] encrypted ${r.encrypted} stored secret(s), re-encrypted ${r.rotated} with the new key`); })
  .catch((err) => console.error(`[secrets] could not encrypt the stored secrets: ${err.message}`));
if (!secretsStatus().encrypted) {
  console.warn('[secrets] IDFP_SECRET_KEY is not set: passwords and keys of data sources and storage are stored unencrypted. Set it (32 random bytes, e.g. `openssl rand -base64 32`) and restart.');
} else console.log(`[secrets] stored secrets are encrypted (key id ${secretsStatus().key_id})`);

try {
  const std = await installSeedOperators();
  console.log(`[registry] seed operators: ${std.total} (${std.installed} installed now, ${std.offered} newer versions offered)`);
} catch (err) {
  console.error(`[registry] could not install the seed operators (is the Python runtime available at ${config.python}?): ${err.message}`);
}

// the documentation that ships with the platform: installed once (admins edit it in the app)
try {
  const d = await installSeedDocs();
  console.log(`[docs] seed pages: ${d.total} (${d.installed} installed or updated now, ${d.removed} removed)`);
} catch (err) {
  console.error(`[docs] could not install the seed pages: ${err.message}`);
}
// docs links of the operators and flows that ship with IDCP: set once where there is none
try {
  const l = await installSeedDocsLinks();
  if (l.set) console.log(`[docs] docs links set on ${l.set} operator(s) and flow(s)`);
} catch (err) {
  console.error(`[docs] could not set the seed docs links: ${err.message}`);
}

// exported datasets published before the data catalog collected them: in the catalog too (owner: the flow's)
try {
  const { ensureExportedDatasets } = await import('./services/catalog.js');
  const n = await ensureExportedDatasets();
  if (n) console.log(`[catalog] ${n} exported dataset(s) added to the catalog`);
} catch (err) {
  console.error(`[catalog] could not add the exported datasets: ${err.message}`);
}

// content search: the hidden system flow that indexes searchable datasets (a new version when its code changed)
try {
  const { ensureFlow } = await import('./services/contentIndex.js');
  await ensureFlow();
} catch (e) {
  console.error(`[content] could not set up the indexing flow: ${e.message}`);
}
// the search node in effect (Admin → Settings → Search over IDFP_SEARCH_URL): read before the indexer starts
await import('./services/searchNode.js');
await settings().catch(() => {});

startScheduler();
// the search node (Admin → Settings → Search): keep the metadata index current (the outbox; a comparison every few minutes)
startSearchIndexer();
// on shutdown, hand the scheduler over at once (another instance takes the lease without waiting for it to run out)
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => { stopSearchIndexer(); await stopScheduler(); process.exit(0); });
createApp().listen(config.port, () => console.log(`[api] listening on http://localhost:${config.port}`));

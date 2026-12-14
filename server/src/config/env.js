import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..', '..'); // repository root (contains runtime/, examples/)

export const config = {
  port: num(process.env.PORT, 8000),
  mongoUri: process.env.IDFP_MONGO_URI || 'mongodb://127.0.0.1:27027/idfp',
  corsOrigins: (process.env.IDFP_CORS_ORIGINS || 'http://localhost:5280,http://127.0.0.1:5280').split(','),

  // Auth
  jwtSecret: process.env.IDFP_JWT_SECRET || 'dev-only-jwt-secret-change-me-in-production',
  jwtExpiresIn: process.env.IDFP_JWT_EXPIRES_IN || '12h',
  adminEmail: process.env.IDFP_ADMIN_EMAIL || 'admin@idfp.local',
  // people can ask for an account on the sign-in page; an admin approves it (IDFP_ALLOW_REGISTRATION=0: off)
  allowRegistration: process.env.IDFP_ALLOW_REGISTRATION !== '0',
  adminPassword: process.env.IDFP_ADMIN_PASSWORD || 'admin1234',
  // Shared secret for run drivers and workers (X-IDFP-Token)
  workerToken: process.env.IDFP_WORKER_TOKEN || 'dev-worker-token',

  // Drivers: "ray" submits a Ray job; "subprocess" runs `python -m idfp.runtime.driver --no-ray` next to the API
  driverLauncher: process.env.IDFP_DRIVER_LAUNCHER || 'ray',
  rayDashboard: process.env.IDFP_RAY_DASHBOARD || 'http://localhost:8265',
  // the Ray dashboard as a browser reaches it (the server may use an internal address)
  rayDashboardPublic: process.env.IDFP_RAY_DASHBOARD_PUBLIC || 'http://localhost:8266',
  apiUrlForWorkers: process.env.IDFP_API_URL_FOR_WORKERS || 'http://localhost:8000',
  runRootBackend: process.env.IDFP_RUN_ROOT_BACKEND || 'warm',
  leaseSeconds: num(process.env.IDFP_LEASE_SECONDS, 600),
  schedulerEnabled: process.env.IDFP_SCHEDULER !== '0',
  schedulerIntervalMs: num(process.env.IDFP_SCHEDULER_INTERVAL_MS, 10_000),
  // schedules (cron) run in this time zone: the server's own (the first value; admins change it in Settings → General)
  timezone: process.env.IDFP_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  // storage monitoring: health check of every backend (latency history), and usage measured in the background
  storageCheckMs: num(process.env.IDFP_STORAGE_CHECK_MS, 5 * 60_000),
  storageMeasureMs: num(process.env.IDFP_STORAGE_MEASURE_MS, 6 * 3600_000),
  storageMeasureMaxFiles: num(process.env.IDFP_STORAGE_MEASURE_MAX_FILES, 1_000_000), // past this a measurement is approximate

  // The Python runtime (for the helper that reads class declarations, and the subprocess launcher)
  python: process.env.IDFP_PYTHON || (process.platform === 'win32' ? path.join(root, 'runtime', '.venv', 'Scripts', 'python.exe') : 'python3'),
  runtimeDir: process.env.IDFP_RUNTIME_DIR || path.join(root, 'runtime'),
  examplesDir: process.env.IDFP_EXAMPLES_DIR || path.join(root, 'examples'),
  maxPackageMb: num(process.env.IDFP_MAX_PACKAGE_MB, 15),

  // Search (plans/metadata-and-search.md): the search node (Elasticsearch with the ICU plugin), e.g. http://search:9200.
  // Empty: search runs on MongoDB only. The metadata index is an alias (IDFP_SEARCH_INDEX) over one real index, so
  // Rebuild index can fill a new one and switch to it.
  searchUrl: (process.env.IDFP_SEARCH_URL || '').replace(/\/+$/, ''),
  searchIndex: process.env.IDFP_SEARCH_INDEX || 'idfp-meta',
  searchTimeoutMs: num(process.env.IDFP_SEARCH_TIMEOUT_MS, 5000),
  // the safety net: compare the whole index with MongoDB this often (minutes) and fix what differs
  searchReconcileMinutes: num(process.env.IDFP_SEARCH_RECONCILE_MINUTES, 10),
  // content search (one index per searchable dataset, services/contentIndex.js): the indexes' name prefix; the search
  // node as the Ray workers reach it (default: as the API does); the check for changes made outside IDCP every this
  // many minutes (empty: Admin → Settings → Search, 60 by default)
  contentIndexPrefix: process.env.IDFP_CONTENT_INDEX_PREFIX || 'idfp-content',
  searchUrlForWorkers: (process.env.IDFP_SEARCH_URL_FOR_WORKERS || '').replace(/\/+$/, ''),
  contentCheckMinutes: num(process.env.IDFP_CONTENT_CHECK_MINUTES, 0),
  // scans for tables (services/scan.js): the longest scan (seconds) and scans at the same time
  scanMaxSeconds: num(process.env.IDFP_SCAN_MAX_SECONDS, 900),
  scanConcurrent: num(process.env.IDFP_SCAN_CONCURRENT, 2),
  // The search settings above are only the first values: Admin → Settings → Search changes them (services/searchNode.js)
};

if (process.env.NODE_ENV === 'production' && config.jwtSecret.startsWith('dev-only')) {
  throw new Error('IDFP_JWT_SECRET must be set in production');
}

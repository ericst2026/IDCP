// The check list of the install guides, run by the install scripts at their end:
//   1. the API answers and reaches its database    2. the first admin account can sign in
//   3. one run of the example flow "example-db-to-db" ends "succeeded"
//
//   node check.mjs [the API's address]        default: http://localhost:8000
//
// The admin password is the first one (admin1234). If you changed it, give it in the variable IDCP_ADMIN_PASSWORD,
// or the script stops after step 1 (that is not an error).
const base = (process.argv[2] || 'http://localhost:8000').replace(/\/+$/, '');
const password = process.env.IDCP_ADMIN_PASSWORD || 'admin1234';
const flowName = 'example-db-to-db';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (text) => console.log(`  ok: ${text}`);
// the checks end by an error that the last lines of this file report (process.exit in the middle of a request
// makes Node.js on Windows print a confusing internal message)
class Stop extends Error {}
const stop = (text) => { throw new Stop(text); };

async function call(path, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data, text };
}

async function main() {
// 1. health: the API may still be starting, so try for up to 3 minutes
let health = null;
for (let i = 0; i < 90 && !health; i++) {
  try {
    const r = await call('/api/health');
    if (r.status === 200 && r.data && r.data.status === 'ok' && r.data.db === 'connected') health = r.data;
  } catch { /* not up yet */ }
  if (!health) await sleep(2000);
}
if (!health) stop(`the API at ${base} does not answer /api/health with "status":"ok","db":"connected"`);
ok(`the API answers (version ${health.version}), database connected`);

// 2. sign in
const login = await call('/api/v1/auth/login', { method: 'POST', body: { login: 'admin', password } });
if (login.status !== 200 || !login.data || !login.data.token) {
  console.log('  note: could not sign in as "admin" with the first password. If you changed it, that is expected:');
  console.log('        set IDCP_ADMIN_PASSWORD to run the remaining checks. Skipped: the example run.');
  return;
}
const token = login.data.token;
ok('sign-in as admin');

// 3. one run of the example flow (the seed installs it; wait for the seed if it is still running)
let flow = null;
for (let i = 0; i < 60 && !flow; i++) {
  const flows = await call('/api/v1/flows', { token });
  flow = Array.isArray(flows.data) ? flows.data.find((f) => f.name === flowName) : null;
  if (!flow) await sleep(3000);
}
if (!flow) stop(`the flow "${flowName}" is not there: the seed did not run (or did not finish)`);
let started = await call(`/api/v1/flows/${flow._id}/runs`, { method: 'POST', token, body: {} });
// a flow that was never published has only a working copy: run that one
if (started.status === 400) started = await call(`/api/v1/flows/${flow._id}/runs`, { method: 'POST', token, body: { draft: true } });
const runId = started.data && (started.data._id || started.data.id);
if (started.status >= 300 || !runId) stop(`could not start a run of "${flowName}": ${started.status} ${started.text.slice(0, 300)}`);
let status = '';
for (let i = 0; i < 240; i++) {
  const run = await call(`/api/v1/runs/${runId}`, { token });
  status = (run.data && run.data.status) || status;
  if (['succeeded', 'failed', 'cancelled', 'canceled'].includes(status)) break;
  await sleep(2500);
}
if (status !== 'succeeded') stop(`the run ${runId} of "${flowName}" ended "${status}" (open it under Runs in the web app to see why)`);
ok(`a run of "${flowName}" ended succeeded`);
}

try {
  await main();
} catch (e) {
  console.log(`  FAILED: ${e instanceof Stop ? e.message : `${e.message} (${base})`}`);
  process.exitCode = 1;
}

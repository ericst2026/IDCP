# Plan: what IDCP still needs to be better than UDPT for every UDPT user

Status: **in progress** (implementation started 2026-12-10). Built: §1.1 browser upload (Storage → Browse), §1.2 new folder / delete file, §3a encrypted secrets, §3b scheduler failover, §3c co-editors. §2 training-dataset recipe (flow `example-training-dataset`, checks, docs guide), upload into file data sources (Data sources → Explore), server message translations (`server/src/locales/messages.json`, `npm run i18n:check` in server). Not yet: §1.3 ingest agent (only if teams need it). SSO is not needed (user, 2026-12-09).
Companion of [data-catalog.md](data-catalog.md) (the data catalog features). Same principles: simple for flow
designers, nothing required, nothing that slows runs.

## 1. Getting data in (UDPT had ingest agents and browser upload)

**Why.** UDPT users pushed files into storage from their machines (ingest agents) or uploaded them in the browser.
IDCP can only read data that is already in storage or in a registered data source: for those users this is a step back.

**Plan (simple first):**

1. **Upload in the browser** (S) — **built 2026-12-10**, for storage backends and file data sources (`PUT /datasources/:name/files`, streamed through the connector by `idfp.helper datasource-upload`): **Storage → Browse** gets **Upload** (files and whole folders, drag and drop, progress,
   size limit set by the admin) into the folder being browsed; also an **Upload** button in **Data sources → Explore**
   for file data sources. Server: streamed upload to the backend (`Storage.write_stream` / connector `write_bytes`),
   never fully in memory. Audit log entry per upload. Engineers and admins only.
2. **New folder / delete file** in Browse (S) — **built 2026-12-10**, so uploads can be organised (admins; delete asks for confirmation).
3. **A simple ingest agent** (M), only if teams need automatic pushing from other machines:
   - a small command-line program (Python, one file) run on the source machine: watches a folder and uploads new or
     changed files to a storage backend folder through the IDCP API (an API token, see below), resuming after
     interruptions, skipping files already uploaded (hash).
   - Admin → **Agents**: registered agents, last seen, files sent (UDPT's Fleet page did this).
   - Needs **API tokens / service accounts** (personal access tokens with a role), also useful for scripts and CI.
   - A flow then reads the folder as usual (`list_files`), optionally triggered by a sensor-like "new files" trigger.

UDPT reference: `d:\pdh88\UDPT\client\src\pages\StorageForms.jsx` (upload form), `client/src/pages/Fleet.jsx`
(agents page), the UDPT ingest agent.

## 2. Publishing a training dataset (UDPT had typed datasets and output targets)

**Why.** UDPT's **datasets** had a type (pre-training, fine-tuning) and were published to admin-defined **output
targets**. IDCP has every piece (data assets, sinks, `publish_files`, quality checks in the catalog plan) but not this
ready-made path.

**Built 2026-12-10** (items 1–3): `runtime/seed/flows/example-training-dataset.yaml`, guide in Standard operators
→ *Worked example: publish a training dataset*. Differences from the plan: the files are published per **run** folder
(`warm:/training/<kind>/<run id>/`), and a data asset version is the record of which files belong to a version (cached
reruns can point to files of an earlier run). Fixed on the way: package operators whose module is inside a folder
(`curator_text.modify`) are now loaded as real submodules, so their relative imports work.

**Plan (no new concept, a recipe):**

1. **Example flow `example-training-dataset`** (S): raw documents → clean (`curator_text_modify`) → filter
   (`curator_text_filter`) → dedupe (`curator_text_exact_dedup`) → shape into the training format (pre-training: one
   `text` per row; fine-tuning: `messages` chat rows) → **export as a data asset** (versioned) → `publish_files` /
   `datasource_upload` to the training storage as Parquet or JSONL, one folder per version.
2. **Quality checks** for it from the catalog plan (UDPT's `chat_format`, `text_length`, `max_pii`, `max_drop_ratio`),
   blocking the asset version when they fail.
3. **Docs**: a "Publish a training dataset" guide (in Standard operators' worked examples) explaining the recipe,
   the two formats, versions, and how a trainer finds the latest version.
4. Optional later: a **"dataset card"** on the data asset page (type, format, rows, tokens, source flows) — only if
   people ask for it.

## 3. Production gaps (for a real deployment)

| Gap | Today | Plan | Effort |
|---|---|---|---|
| Company login | local passwords only | SSO via OIDC (Azure AD, Okta, Google, Keycloak), local admin kept as fallback | M |
| Secrets at rest | data source / storage secrets in MongoDB in plain text | **decided**: encrypted in the app with one master key, see §3a | S–M |
| Scheduler failover | runs inside one API instance | **decided**: leader lease in MongoDB + "fire once" guards, see §3b | S |
| Translations | model drafts | native speakers review `src/locales/zh/*.json` and `fr/*.json` (`npm run i18n:check` keeps them complete) | — |
| Server messages | English | **built 2026-12-10**: server errors, notifications and run errors in the reader's language (`server/src/locales/messages.json`, matched by template; `npm run i18n:check` in server) | M |

### 3a. Encrypted secrets (decided 2026-12-09, **built 2026-12-10**)

**Problem.** Passwords, keys and connection strings of data sources (`datasources.settings`) and storage backends
(`s3.secret_key`) are plain text in MongoDB: masked in the UI and API, but readable by anyone with the database, a dump,
a copied volume or an export with secrets.

**Solution: encryption in the app with one master key.**
- Master key: 32 random bytes in the API's environment, `IDFP_SECRET_KEY` (e.g. the `.env` file); never in the
  database. A new installation without a key gets a clear warning at start-up (and in Admin → Settings), and keeps
  working unencrypted until one is set.
- On save: every secret field (connectors' secret fields via `isSecret`; `s3.secret_key`) is stored as
  `{enc: "v1", key_id, iv, data, tag}` with **AES-256-GCM** (also detects tampering). One module
  `server/src/services/secrets.js`: `seal(value)`, `open(value)`, `isSealed(value)`.
- On use: decrypted only in memory, at the moment it is needed (testing a connection, browsing, handing connection
  settings to a run's workers).
- **Admins still see the original text in the UI**: **Reveal** (admins only, as today) decrypts and shows the password
  in plain text; every reveal stays in the audit log. Everyone else sees `••••`, as today.
- Migration: at the first start with a key, all plain secrets are encrypted once (audit log entry `secrets.encrypt`).
- Key rotation: `key_id` allows a new key; an admin command re-encrypts everything with it, then the old key can go.
- Export / backup with *Include secrets*: secrets are written **still encrypted** (usable only on a server with the
  same key); the import keeps them as they are. Without the key, a stolen backup gives nothing.
- Losing the key = losing the secrets (re-enter them): the install guide and Administration docs say to keep the key
  safe and **apart from the backups**.
- Recommended with it (docs): MongoDB with its own login and TLS, disk encryption on the server.
- Tests: save → stored sealed; reveal shows the original; connection test works; migration of plain values; export with
  secrets → import on a server with the same key works, with another key fails clearly.

### 3b. Scheduler failover (decided 2026-12-09, **built 2026-12-10**)

**Problem.** The scheduler loop (every 10 s: scheduled flows, sensors, lost drivers and expired items, storage checks,
backups, cleanups, stuck runs) runs in every API process. Two API instances would start scheduled runs twice, make
double backups and race on the same items, so only one instance is supported; if it is down, schedules stop.

**Solution: a leader lease in MongoDB, plus "fire once" guards.**
- Lease document `settings` / `{_id: "scheduler", holder, until}`. Each tick, an instance atomically takes or renews it
  (`findOneAndUpdate` where `until < now` or `holder == me`, setting `until = now + 30 s`). **Only the holder runs the
  loop.** If it dies, the lease expires within 30 s and another instance takes over by itself.
- "Fire once" guards for a handover overlap: a scheduled run starts only if a compare-and-set on the flow's
  `schedule.last_at` succeeds ("set to this firing, only if it is still the previous one"); the same for sensors
  (`sensor.seen_version`), backups and cleanups (job state `last_at`). So nothing can start twice, even in the worst case.
- The rest of the API is already stateless (tokens, data in MongoDB, settings cached a few seconds): several API
  instances can serve requests behind a load balancer; only the leader runs the background loop.
- Visibility: the Dashboard shows the current scheduler leader and since when; a takeover is logged (and notified to
  admins).
- Docs: Administration (running several API instances), install guide (an example with two instances behind a proxy).
- Tests: two instances → each schedule fires once; stop the leader → the other takes over within ~30 s; no double
  backups.

### 3c. Co-editors: several people may edit one flow or operator (decided 2026-12-09, **built 2026-12-10**)

Today a flow or operator has exactly one owner; everyone else opens it read-only (or saves a copy). Teams share work,
and an absent owner blocks everyone. Decision: **keep one owner, add co-editors.**

| Who | May |
|---|---|
| **Owner** (one person) | everything: edit, save, publish, run, delete, change the owner, manage co-editors. The contact person: notifications, run limit, "who to ask" |
| **Co-editors** (a list, empty by default) | what the owner may do except delete, change the owner or manage co-editors |
| **Admins** | everything, as today |

- **Server:** an `editors: [email]` field on flows and operators (missing = empty, so existing data works unchanged).
  The edit check (`assertCanEdit` / `canEdit`, about 20 call sites in 9 files) becomes "owner, co-editor or admin";
  delete, change owner and the co-editor list stay owner/admin only. One route each to set the list
  (`PUT /flows/:id/editors`, `PUT /operators/:name/editors`), audited. Export/import carry the list (unknown users
  are dropped on import, like owners today).
- **UI:** a **Co-editors** field under Owner in Flow settings and on the operator page (the user picker, multi-select;
  owner and admins only). Flows and Operators lists: "mine" also shows what I co-edit; the owner column shows
  "+N" when there are co-editors. Texts in en/zh/fr.
- **Works with** the "someone else saved this flow" warning (QUESTIONS #24): co-editors editing at the same time are
  asked before overwriting each other.
- **Not now:** groups or teams as owners (only if lists of people turn out to be too much to maintain).
- **Docs:** Building flows and Writing operators (owner vs co-editors, who may do what); Administration (admins
  change owners and co-editors).
- **Tests:** engineer as co-editor may edit, save, publish and run; may not delete or change the owner/list; viewer
  refused; export → import keeps the list.
- **Effort:** medium-small (about the size of QUESTIONS #17 and #24 together); nothing in the run engine changes.

## 4. Real use

Run IDCP with a real team on real data for a while; collect what they hit (performance, confusing screens, missing
operators); fix in short rounds. This, more than any single feature, is what makes it better than UDPT in practice.

## Docs

Each item ends with its docs: upload and agents in **Storage and data sources**; the training dataset guide in
**Standard operators**; SSO, secrets and failover in **Administration** and the install guide.

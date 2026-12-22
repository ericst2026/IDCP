# IDCP — Integrated Data Curation Platform

Build data workflows as DAGs (drag-and-drop canvas or YAML), write each step's logic in plain Python for
**one item or one batch**, and run it in parallel on a **Ray** cluster. Every item is tracked, so runs can
pause, resume, retry and re-run from any step without redoing finished work. Results are versioned and can
feed other flows.

```
 UI (canvas + YAML) ──┐
 CLI / API ───────────┼─▶  control plane (Node.js: Express + Mongoose, MongoDB)  ── decides WHAT (per-item ledger)
                      │            │ submits a driver (Ray Jobs API)
                      │            ▼
                      │      run driver (Python, in the cluster) ── decides WHO (claims, batches, sends)
                      │            │
                      │            ▼
                      │      Ray head + workers                ── decides WHERE (CPU/GPU placement)
                      │            │  generic operator host runs your step logic
                      │            ▼
                      └──▶  storage tiers (cold / warm / hot) and data sources (46 connectors)
```

The design is in the *Integrated Data Curation Platform — Design v2* doc. Decisions made during implementation, and
open questions, are in [QUESTIONS.md](QUESTIONS.md).

## Quick start

Requirements: Docker Desktop, Node.js ≥ 20, and Python 3.12 (only for running the tests outside Docker).

The stack is the same as UDPT's: a **Node.js** control plane (Express 5, Mongoose 8, JWT, AWS SDK v3) and a
**React + Vite** UI. The execution side is **Python on Ray**: the run driver, the generic operator host,
the standard operator library and `flowsdk`. Python is required here, because Ray is Python and step logic is Python.

```bash
# 1. infrastructure + API + Ray (2 workers); the seed job fills in storage, demo data, operators and flows
docker compose up -d --scale ray-worker=2
docker compose logs seed          # ends with "seed complete"

# 2. the UI
cd frontend
npm install
npm run dev                       # http://localhost:5280
```

Sign in as `admin@idfp.local` / `admin1234` (also `engineer@idfp.local` / `engineer1234` and
`viewer@idfp.local` / `viewer1234`). Open **Flows → pdf-ocr** and press **Run**.

**Other ways to install** (step by step, each for beginners): [install-guide.md](install-guide.md) —
without internet ([the two offline kits](install/offline-bundle.md), made by `tools/release/make-release.ps1` and
`make-devkit.ps1`; developing offline: [install/offline-development.md](install/offline-development.md)),
on [Windows](install/windows.md) with or without Docker, on [CentOS](install/centos.md) with or without Docker,
on [Kubernetes](install/kubernetes.md) (`deploy/k8s`), and production in Docker (`docker-compose.prod.yml`:
the code inside the images, the web app behind nginx).

| Service | Address |
|---|---|
| UI (Vite dev server) | http://localhost:5280 |
| API | http://localhost:8080 (`/api/health`; routes under `/api/v1`, driver routes under `/internal`) |
| Ray dashboard | http://localhost:8266 |
| MongoDB | localhost:27027 |
| MinIO cold (raw archive) | http://localhost:9300, console http://localhost:9301 (`idfp-cold` / `idfp-cold-secret`) |
| MinIO warm (run work areas) | http://localhost:9310, console http://localhost:9311 (`idfp-warm` / `idfp-warm-secret`) |
| Hot tier (published results) | `./data/hot` (mounted at `/data/hot` in the API and Ray containers) |

Scale workers with `docker compose up -d --scale ray-worker=3`. Stop everything with `docker compose down`
(add `-v` to delete the data volumes too).

## Example flows (created by the seed)

| Flow | Shows |
|---|---|
| **pdf-ocr** | PDFs in nested folders: list → stage (cold → warm) → text extraction (actor pool) → split into chunks → score → correct only low-score chunks (condition + neighbour context) → merge chunks back into documents → publish to the hot tier with the same folder tree. Exports the `ocr-md` and `scans-md` data assets. |
| **orders-enrich** | Database to database: read `idfp_demo.orders` in pages with a watermark (the next run reads only new rows), enrich with **inline** Python, upsert into `orders_enriched`. |
| **doc-stats** | Flow chaining: reads the `scans-md` data asset; its **sensor** starts it automatically whenever pdf-ocr publishes a new version. |

Try a run a second time: every item is `reused` from the cache. Use **Re-run → recompute from step… → correct**
to redo only correction and the steps after it.

## Concepts

| Term | Meaning |
|---|---|
| Flow | A DAG of steps, saved as immutable versions (canvas positions included). Runs always keep the version they used. |
| Step | A source, map, split (1 → many), merge (children → parent) or sink, running a registered **operator** or **inline code**. |
| Item | One unit of work in one step: a file, a page of database rows, a chunk. Keys are relative paths, so every step mirrors the input folder tree. |
| Ledger | One record per item and step (`pending → running → done / failed`, or `skipped`, `reused`, `upstream_failed`). Pause, resume, retries and progress all come from it. |
| Run lock | Everything a run pinned: operator versions and package hashes, inline code hashes, params, runtime version. |
| Item cache | Items whose input, code and params match an earlier result are `reused` instead of recomputed. |
| Data asset | A named, versioned step result that other flows read as a source (`exports:` in the flow). |
| Storage tiers | **cold** = raw archive, **warm** = run work areas (`warm/runs/<run>/<step>/<key>`), **hot** = published results. Addressed as `idfp://<backend>/<path>`. |
| Data source | A registered external system (database, warehouse, search index, vector store, file server, data hub, topic, queue, API), used by name. Its items are addressed as `ds://<data source>?p=<partition>`. |

## Data sources

**Storage → Add data source** opens a gallery of 46 connectors, each tested against a real server or service:

| Group | Connectors |
|---|---|
| Relational databases | PostgreSQL (and Supabase, AlloyDB, Aurora, TimescaleDB, YugabyteDB), MySQL, MariaDB, SQL Server / Azure SQL, Oracle, SQLite, CockroachDB, any SQLAlchemy URL (Db2, SAP HANA, Teradata, ...) |
| Analytics & warehouses | ClickHouse, DuckDB, Trino / Presto |
| NoSQL & key-value | MongoDB (and DocumentDB, Cosmos DB), Redis / Valkey, Cassandra / ScyllaDB, DynamoDB, Neo4j |
| Search | Elasticsearch, OpenSearch, Solr |
| Vector databases | Qdrant, Milvus / Zilliz, Weaviate, Chroma (pgvector: through PostgreSQL) |
| Files & object storage | S3 and S3-compatible (MinIO, Ceph, R2, ...), Google Cloud Storage, Azure Blob / ADLS, mounted folder (NFS, BeeGFS, 3FS), SFTP, FTP/FTPS, SMB shares, WebDAV, HDFS (WebHDFS), HTTP folders |
| Datasets & lakehouse | Hugging Face Hub (e.g. NVIDIA Nemotron datasets), Delta Lake, Apache Iceberg |
| Data hubs & catalogs | DataHub (catalog search results, any GraphQL query, and a catalogued dataset's rows through its platform's data source), CKAN open-data portals, Data Packages (datahub.io) |
| Streams & queues | Kafka (and Redpanda, MSK, Event Hubs), RabbitMQ, Amazon SQS, MQTT |
| APIs & SaaS | REST/JSON APIs (paging, OAuth2), GraphQL, e-mail (IMAP) |

**Hidden until tested:** Snowflake, BigQuery, Databricks SQL, Redshift, Salesforce, Google Sheets, Pinecone, and
uploading to Hugging Face (reading works). Their code and tests are in place, but nobody can register them and
flows cannot use them. To test one, fill `runtime/tests/cloud.env` and run `tests/test_connectors_cloud.py`; once it
passes, remove it from `UNTESTED` / `UNTESTED_CAPABILITIES` in `runtime/idfp/connectors/__init__.py`. Setting
`IDFP_UNTESTED_CONNECTORS=1` on the API and Ray containers shows them all without code changes.

Each connector has **its own form**: sections, fields that appear only when relevant (e.g. *private key* only when
signing in with a key), **Fields / Connection string** modes (with "fill the fields from this string"), file uploads
for keys and certificates, and **Test connection** and **Browse** before saving. Secrets are masked for everyone.
Admins can press **Show**, and each look is written to the audit log. **Explore** on a saved data source browses
it (schemas → tables → columns, buckets → folders, topics → partitions, DataHub datasets, ...), previews rows,
and shows the step YAML to use it in a flow. Previews read only the first 50 rows, however large the table.
Files (storage Browse, file data sources' Explorer, data asset items) can be **downloaded**: the browser gets a
link valid for two minutes and the file is streamed. Long lists (runs, run items and logs, flows, operators, data
assets and their items, data sources, folder listings) are **data tables** with search, filters, sorting and paging;
runs and items are paged on the server (`frontend/src/DataTable.jsx`, `total` + `onQuery`).

In flows, four standard operators work with any connector:

```yaml
steps:
  read:     { operator: datasource_read,  params: { datasource: shop-db, target: orders, page_size: 5000, watermark_field: updated_at } }
  enrich:   { inputs: [read], code: { source: ... } }
  write:    { inputs: [enrich], operator: datasource_write, params: { datasource: lake-s3, target: exports/orders, format: parquet } }
  files:    { operator: datasource_files,  params: { datasource: hf-nemotron, path: data, include: ["**/*.parquet"] } }
  upload:   { inputs: [files], operator: datasource_upload, params: { datasource: partner-sftp, path: outgoing } }
```

`datasource_read` splits the read into items: integer key ranges (SQL), `_id` ranges (MongoDB), sliced scroll
(Elasticsearch/OpenSearch), offset ranges (Kafka), row groups (Parquet), and so on. APIs and queues are stored
as pages in the run's work area first. A queue is acknowledged only after its page is stored. With
`watermark_field` (or `incremental: true` for Kafka and mail), the next run reads only new data. In step logic,
`ctx.datasource(name)` gives the connector itself: `.query(sql)` for SQL, `.db` for MongoDB, `.call()` for
search engines, and so on.

## Writing step logic

Write a class for **one worker handling one item or one batch**: no Ray code, no paths, no batching. The platform
reads inputs, calls your methods on many workers at once, writes outputs and tracks every item.

```python
from flowsdk import Operator, param

class ChunkScore(Operator):
    input_kind, output_ext = "json", ".json"           # file | text | json | records
    params = {"min_words": param(5, description="Ignore shorter chunks")}

    def setup(self, ctx):                              # once per worker: load models, open clients
        self.model = load_scorer()

    def process_batch(self, chunks, ctx):              # or: def process(self, chunk, ctx)
        return [{**c, "score": float(s)} for c, s in zip(chunks, self.model.predict([c["text"] for c in chunks]))]
```

The rules:
- No state shared between items, other than read-only things loaded in `setup`.
- No local files that other steps need.
- Return values instead of writing them yourself.
- Small numbers in a returned dict (like `score`) can be used by step conditions, e.g. `when: score < params.threshold`.

A split step sets `shape = "split"` and `yield`s child dicts. A source subclasses `SourceOperator` and yields
`NewItem(key=..., uri=...)`.

Use `ctx.datasource(name)` (after declaring it in the step's `uses:`), `ctx.secret(name)` and `ctx.storage`
when needed.

Ways to provide step logic:
- **Inline:** drag *Inline step* onto the canvas and double-click it to write the code. It is saved with the
  flow version. When it works, **Promote to operator…** in the code dialog publishes it as a reusable operator
  (and can switch the step to use it).
- **New operator in the browser:** **Operators → New operator**. Write the code, check its declarations, and
  publish. No zip needed: the server builds the package. On an operator's page, **Edit as new version** and
  **Copy as new operator** start from existing code (standard operators included).
- **Package upload:** a zip with `operator.yaml` at its root, for multi-file projects. See
  [examples/operators/pdf_tools](examples/operators/pdf_tools). Upload it in **Operators → Upload package**.

Versions are immutable; steps pin `name`, `name@1.2.0` or `name@^1`.

**Official and custom operators.** There is no separate "built-in" kind: every operator is a package version.
*Official* means published (or approved) by an admin; everything else is *custom*.
- **Seed operators** (`runtime/seed/operators/<name>/`, 34 packages, one operator each) are installed **once**, at
  the first start, as official packages published by the admin account. From then on **MongoDB is the only master
  copy**: edit them like any operator (publish a new version). Restarts and upgrades never overwrite them; a newer
  seed version from an upgrade is only offered ("Install x.y.z" on the operator's page, admins).
  - records: `convert_records`, `filter_records`, `reshape_records`, `derive_fields`, `flatten_records`,
    `validate_records`, `mask_fields`, `sort_records`, `sample_records`, `split_records`, `rows_to_items`
  - aggregate: `combine_records`, `aggregate_records`, `dedupe_records`, `concat_text`, `zip_files`,
    `summarize_items`
  - text, files and web: `clean_text`, `file_info`, `unzip_files`, `http_request`
  - also: the file, merge, MongoDB, data source and asset operators.

  Records operators read JSON, JSON Lines, CSV, Parquet or database partitions, and write the format you choose.
- What an **admin** publishes is official; what an **engineer** publishes is custom and belongs to them.
- Admins can **mark any operator official** (or remove the mark) on its page. Only admins publish versions of
  official operators.

**Aggregate steps** (`shape = "aggregate"`, e.g. `aggregate_records`) wait for their whole input step, then
produce one result for everything, or one per value of the step's `group_by:`. The operator gets a `Group`
(`group.items()`, `group.values()`, `group.records()`, streamed 500 at a time). A re-run recomputes only the
groups whose members changed.

**Users and ownership.**
- Roles:
  - **viewer**: sees everything.
  - **engineer**: creates flows and operators, and changes and runs only their own.
  - **admin**: changes everything, decides what is official, and manages users under **Admin → Users**: add
    users, change roles, reset passwords, disable accounts.
- Schedules and asset sensors still start runs by themselves.
- Someone else's flow opens read-only, with **Save as my copy**. Admins can hand a flow or an operator to
  another owner.

**Huge data.**
- Read a big item a few rows at a time with `item.rows()` (or `group.records()` in an aggregate). Write big
  tables with `flowsdk.TableWriter(fmt)` and return `writer.store(ctx, ctx.output_uri(key, ext))`. Memory then
  stays flat for any file size. Copy files with `ctx.storage.copy` or `write_stream`, never `read_bytes`.
- A parallel aggregate implements `partial(group, ctx)` (one slice, returns a JSON state or a stored file) and
  `combine(parts, ctx)` (`parts.states()` in member order). The step's `part_size` (default 1000, 0 = one
  task) sets the slice size. Slices run on many workers at once, and on an incremental run only the slice
  with new or changed members runs again.
- Keep work items file- or partition-sized, not one per row (see QUESTIONS.md #27).

**Names in any language.** Flows, steps, operators, data assets, storage backends and data sources can be
named in any language. Only empty names, duplicates and the few characters that would break something are
refused:
- no `/` in storage backend and data source names
- no `@` or `/` in operator names
- no `/`, `.` or `$` in step ids

## Project layout

```
server/                       control plane — Node.js (same stack as UDPT)
  src/app.js, index.js        Express app: /api/v1 (UI, CLI) and /internal (drivers, workers)
  src/models/                 Mongoose models (flows, versions, runs, work items, registry, ...)
  src/services/ledger.js      per-item progress, streaming between steps, merges, joins, cache, retries
  src/services/runs.js        flow versions, run creation (run lock), finishing runs, data assets, run controls
  src/services/spec.js        flow spec validation, conditions, graph helpers
  src/services/registry.js    operator registry, package uploads (zip safety from UDPT)
  src/services/storage.js     idfp:// URIs over S3 (AWS SDK v3) and shared folders
  src/services/launcher.js    starts drivers (Ray Jobs REST API / subprocess)
  src/services/scheduler.js   lease sweeps, lost drivers, cron, asset sensors
  src/services/python.js      calls the runtime helper (reads class declarations with ast; never runs designer code)
  src/scripts/seed*.js        development data and example flows
  test/                       unit tests + end-to-end flows (Node API + Python driver)
runtime/                      execution — Python on Ray
  flowsdk/                    the SDK designers import (Operator, SourceOperator, NewItem, param)
  idfp/runtime/               driver.py (dispatch loop), host.py (generic operator host + Ray wrappers), loader.py
  idfp/records.py             read/write tables (JSON, JSONL, CSV, Parquet), conditions, casting
  idfp/storage.py             storage (fsspec): idfp:// URIs, and ds:// files of file data sources
  idfp/connectors/            the data source connectors: base.py (the contract), sql, nosql, search, vector, files,
                              lake, hubs, streams, apis
  seed/operators/<name>/      seed operator packages (operator.yaml + module), installed once into MongoDB
  idfp/helper.py              CLI used by the server: inspect step logic, describe connectors,
                              test / browse / preview data sources
  requirements-connectors*.txt  connector drivers (installed in the API and Ray images)
  tests/                      runtime tests (test_connectors_live.py needs `docker compose --profile connectors up -d`)
frontend/src/                 pages/ (Dashboard, Flows, FlowEditor, Runs, RunDetail, Operators, Assets, Storage), editor/ (canvas parts)
examples/operators/           an example operator package
docker/                       API (Node + minimal Python for the helper) and Ray images
```

## Development

```bash
# Python runtime (needed by the server tests too)
cd runtime
py -3.12 -m venv .venv && .venv/Scripts/pip install -e ".[dev]" -r requirements-connectors.txt
.venv/Scripts/python -m pytest -q          # runtime tests

# Node control plane
cd ../server
npm install
npm test        # unit + end-to-end flows; needs MongoDB on localhost:27027 (docker compose up -d mongo)
npm run dev     # run the API outside Docker (set IDFP_MONGO_URI, IDFP_RAY_DASHBOARD=http://localhost:8266, ...)
```

- The API container runs `node --watch` on `./server/src`. If a change isn't picked up (file events from
  Windows mounts can be unreliable), run `docker compose restart api`.
- Ray workers import the runtime once, so after changing `runtime/` (driver, host, standard operators, `flowsdk`), restart
  them: `docker compose restart ray-head ray-worker`.
- Logs: `docker compose logs -f api`, or the Ray dashboard → Jobs for driver output.
- Re-seed (idempotent): `docker compose run --rm seed`.
- Connector tests against real servers. Tests whose server isn't running are skipped; with 8 GB for Docker, run one
  batch at a time (stop the previous one with `docker stop $(docker ps -q --filter name=idcp-t-)`; `docker compose
  --profile <name> stop` would stop the platform too):

  | Profile | Servers | Tests |
  |---|---|---|
  | `connectors` | PostgreSQL, MariaDB, SQL Server, ClickHouse, Valkey, RabbitMQ, Kafka, Qdrant, SFTP, Elasticsearch, OpenSearch | `tests/test_connectors_live.py` |
  | `c-db` | MySQL, CockroachDB, Trino, Cassandra, DynamoDB Local, Neo4j, Solr | `tests/test_connectors_live_more.py` |
  | `c-misc` | Weaviate, Chroma, Azurite, fake-gcs-server, FTP, Samba, WebDAV, ElasticMQ (SQS), Mosquitto, GreenMail (IMAP), nginx, Hasura (GraphQL, needs t-postgres), Iceberg REST | same |
  | `c-oracle`, `c-milvus`, `c-hdfs` | Oracle Free, Milvus, HDFS (one heavy server at a time) | same |
  | DataHub quickstart (not in compose) | `pip install acryl-datahub`, then with `DATAHUB_MAPPED_GMS_PORT=28080 DATAHUB_MAPPED_FRONTEND_PORT=29002` set: `datahub docker quickstart --mysql-port 23306 --kafka-broker-port 29092 --elastic-port 29200` (GMS would clash with the API on 8080). Stop the Ray workers first if Docker has 8 GB; `datahub docker quickstart --stop` afterwards | `test_datahub_real` (needs t-postgres) |

  Delta, Iceberg (SQL catalog), generic SQLAlchemy and the public services (Hugging Face, CKAN, datahub.io) need no
  container. Cloud services (Snowflake, BigQuery, Databricks, Redshift, Salesforce, Google Sheets, Pinecone): copy
  `runtime/tests/cloud.env.example` to `runtime/tests/cloud.env` (git-ignored), fill in test accounts and run
  `tests/test_connectors_cloud.py`.
- Image builds: if `docker compose build` asks for extra privileges (Buildx bake), build directly:
  `docker build -f docker/api.Dockerfile -t idcp-api:dev .`, and for the two Ray images
  `docker build -f docker/ray.Dockerfile --target idcp-ray-head -t idcp-ray-head:dev .` and
  `docker build -f docker/ray.Dockerfile --target idcp-ray-worker -t idcp-ray-worker:dev .`
  (or all of them: `bash tools/release/build-images.sh`). The Ray images' Python libraries are listed in
  `runtime/requirements-ray.txt`.
- 3FS or BeeGFS: mount it at the same path on the API host and every Ray node and register it as a `posix` storage
  backend (e.g. as the hot tier). MinIO stays the `s3` cold tier; one flow can read from one and write to the other.
- On this machine Node isn't on PATH: prefix commands with
  `PATH="/c/Users/Lecoo/AppData/Local/Programs/node:$PATH"` (bash) or add it to PATH.

# Data sources
<!-- section: connections -->

A **data source** is an outside system that flows read from or write to **by name**: a database, a warehouse, a search
index, a queue, an object store, a file server, an API. You register it once (where it is, how to sign in), give it a
name such as `shop-pg`, and every flow then just says `datasource: shop-pg`. The password stays in IDCP: flows built
from standard steps never show it (code you write into a step can read it: see *Secrets*).

Data sources are **outside** systems. IDCP's own file areas (cold, warm, hot) are [storage backends](/docs/storage)
instead.

## Connectors: what you can connect to

Each kind of system has a **connector**, with its own form. When you add a data source you first pick a connector in a
gallery (search by name: `postgres`, `kafka`, `s3`…, or filter by category):

| Category | Connectors |
|---|---|
| **Relational databases** | PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, Oracle Database, SQLite, CockroachDB, Other SQL database (SQLAlchemy URL) |
| **Analytics & warehouses** | ClickHouse, DuckDB, Trino / Presto |
| **NoSQL & key-value** | MongoDB, Apache Cassandra / ScyllaDB, Amazon DynamoDB, Neo4j, Redis / Valkey |
| **Search** | Elasticsearch, OpenSearch, Apache Solr |
| **Vector databases** | Chroma, Milvus / Zilliz Cloud, Qdrant, Weaviate |
| **Files & object storage** | Amazon S3 / S3-compatible, Google Cloud Storage, Azure Blob Storage / ADLS Gen2, SFTP / SSH, FTP / FTPS, Windows share (SMB / CIFS), WebDAV, HDFS (WebHDFS / HttpFS), Mounted folder, Web folder (HTTP/HTTPS) |
| **Datasets & lakehouse** | Apache Iceberg, Delta Lake, Hugging Face Hub (datasets and models) |
| **Data hubs & catalogs** | CKAN open-data portal, Data Package (datahub.io, Frictionless), DataHub (metadata catalog) |
| **Streams & queues** | Apache Kafka, RabbitMQ, Amazon SQS, MQTT |
| **APIs & SaaS** | REST / JSON API, GraphQL API, E-mail (IMAP) |

Nothing fits? *Other SQL database (SQLAlchemy URL)* and *REST / JSON API* cover most other systems.

A few connectors for cloud services (Snowflake, BigQuery, Databricks, Redshift, Salesforce, Google Sheets, Pinecone)
are hidden until they have been tested against a real account; the server setting `IDFP_UNTESTED_CONNECTORS=1` shows
them. A card marked **driver missing** needs a Python package that is not installed on this server: an admin must add
it to the API and Ray images before it can be used.

**What a connector can do.** The tags on each card say it:

| Tag | Means | Used by |
|---|---|---|
| **rows** | can be read as rows, in pages, in parallel | `datasource_read` |
| **rows (snapshot)** | rows read one page after another and saved in the run first (queues, some APIs and stores) | `datasource_read` |
| **write** | rows can be written | `datasource_write` |
| **files** | holds files that can be listed and read | `datasource_files` |
| **upload** | files can be put into it | `datasource_upload`, and **Upload** in Explore |
| **incremental** | can read only what is new since the last run | `datasource_read` with `watermark_field` or `incremental` |

For example PostgreSQL: rows, write, incremental. S3: rows (its CSV, Parquet, JSON files read as tables), write, files,
upload. Kafka: rows, write, incremental. A web folder (HTTP): rows and files, but no upload.

## Adding a data source

Admins only: **Data sources → Add data source**, pick the connector, fill in the form, **Test connection**, **Save**.

**General** (every connector):

| Field | Meaning |
|---|---|
| **Name** | how flows refer to it (`shop-pg`). Any language, at most 200 characters, no `/`. It cannot be changed later |
| **Description** | what it is and who to ask: shown under the name in the list |

Then the connector's own fields, grouped in sections. Required fields have a `*`; a grey value in an empty field is its
default, used when you leave it empty.

| Section | Typical fields |
|---|---|
| **Connection** | host and port (PostgreSQL: port 5432), database, bucket and folder (S3), base folder (SFTP), base URL (APIs), bootstrap servers (Kafka) |
| **Authentication** | user name and password, an API key or token, a private key or CA certificate file; often a *Sign in with* or *Authentication* choice that shows only the fields it needs |
| **Paging** (APIs) | where the rows are in the response, how pages are requested, the watermark parameter |
| **Options** (folded) | extra connection parameters, timeouts, TLS checks, **Connection pool size (per worker process)** and **Who may use it in flows** |

**Fields or connection string.** Databases offer two ways to fill in the connection: **Fields** (host, port, user…) or
**Connection string** (one line, for example `postgresql://user:password@host:5432/db`, with an example shown). In
connection-string mode the host, port, user and password fields are not used. **Fill the fields from this string**
copies the string's parts into the fields.

**Files in a form.** Private keys and certificates (SFTP, Kafka, Elasticsearch…) can be picked as a file or pasted as
text.

**Connection pool size (per worker process)** (Options; 8 by default): how many connections each worker process may keep open to the
system (SQL databases and MongoDB use it; other connectors ignore it). SQL databases may open up to **2 more** for a
moment while all of them are busy (so a pool size of 1 can mean 3 connections). Several workers run at once, so the
system can see several times this number. Lower it for a small database that runs out of connections.

**Who may use it in flows** (Options; *Everyone who runs flows* by default): choose *Only runs started by an admin*
for a data source whose password engineers must not be able to read (see *Secrets* below). Runs that name it are then
refused when someone else starts them, and so are schedules and sensors of a flow version someone else published.

**Example: a PostgreSQL data source**

| Field | Value |
|---|---|
| Name | `shop-pg` |
| Description | `Shop orders and customers. Read-only user. Ask jsmith.` |
| Host / Port / Database | `db.example.com` / `5432` / `shop` |
| User name / Password | `idcp_reader` / `••••` |
| Options → Extra connection parameters | `sslmode=require` |

**Where it must be reachable.** **Test**, **Browse**, **Explore** and uploads run on the **API host**; runs run on the
**Ray workers**. The system must be reachable from both (network, firewall, DNS).

## Testing the connection

- In the form, **Test connection** tries the settings you typed, before saving, and shows *up* with the time it took
  (and what the connector found, for example a number of entries), or *down* with the error. **Browse** in the form
  lists what the connection can see. A test never changes anything: a SQLite or DuckDB file that does not exist is
  *down* ("database file not found"), not created; a server that does not answer is *down* after the **Connect timeout**
  (Options); a connection string for another kind of database is refused with the form's example.
- On the list, the **Test** icon tests a saved data source (anyone may). When you open the page, all data sources are
  tested in the background, four at a time; the **Status** column shows *up* (with its latency), *down* (with the
  error) or *not tested*, and when it was checked.
- A test that gets no answer within 60 seconds counts as *down*.
- Select several rows to **Test** (or, admins, **Delete**) them together. Filter the list by category, connector or
  status.

## Explore: browse and preview

The **Explore** icon opens a data source in an explorer, without writing anything.

**Browse** (left) lists what the system holds: databases and tables, collections, indexes, topics, folders and files.
Click a name to go inside it, *(top)* or a part of the path to go back. Long lists can be filtered. **Preview** on an
entry previews it; files have a **Download** button (downloads are recorded in the Audit log as
`datasource.download`). Connectors that cannot be browsed (APIs) say so: type the target on the right instead.

**Preview** (right):

1. Type the **target**. Its label says what it means for this connector: *Table*, *Collection*, *Index (or pattern)*,
   *Topic*, *Folder or file*, *Endpoint path*…
2. Optionally a **query**, in the connector's language (SQL `SELECT …`, a MongoDB filter like `{"status": "paid"}`,
   Elasticsearch Query DSL, API query parameters…).
3. **Preview** shows the **first 50 rows** (up to 14 columns). A preview never reads more; a flow reads every row,
   page by page. For a file source it shows the files (up to 2,000, with size, type filter and download), and the
   first rows when the files are tables (CSV, Parquet…).

Queues whose reading **consumes** messages (SQS, RabbitMQ, MQTT) show only counts in a preview, so exploring never takes
messages away from their readers.

**Use it in a flow** (at the bottom) gives a ready-to-copy YAML step for what you previewed.
**Add to datasets** adds the previewed target to the [catalog](/docs/datasets).

Use Explore to find the right `target` before you write a flow: the name exactly as the system spells it.

## Tables: what a scan finds

The **Tables** icon on a row (or the **Tables** tab in the explorer) shows what the last **scan** of the data source
found, with their columns, database comments and estimated size:

- tables and views in a database, and lakehouse tables (Delta, Iceberg);
- collections in MongoDB and in vector databases;
- node labels and relationship types in a graph database (Neo4j);
- folders in a file data source.

Click one to see its columns, keys and indexes. Small labels next to a column say what it is besides its type: **key**,
**partition key**, **clustering key** or **sort key** (the key of the table), **partition column** (lakehouse tables
are split by it), **vector**, **unique**, **indexed** and **static**. A found table is not a dataset yet: **Add as
dataset** makes it one (see *Found tables* in [Datasets](/docs/datasets)).

**What a scan reads.** Only the structure: names, columns, types, keys, comments and the size the database estimates.
For MongoDB it guesses the fields from a sample of 100 documents. For files it lists the folders and reads the columns
of one sample file per folder (Parquet: its footer; CSV and JSON Lines: the first 64 KB). It never reads the rows, and
it never saves passwords or keys. A scan stops after 5,000 tables or 15 minutes (admins can change both in
**Admin → Settings → Search → Scans for tables**); the page then says some may be missing.

**What a scan leaves out.** System tables and schemas (`pg_catalog`, `information_schema`, `system.*` collections…) are
always left out, and so are hidden folders. Connectors without tables (APIs, queues) are not scanned.

**When it runs.**

- right after the data source is added or saved;
- on a schedule: one schedule for all data sources and storage backends, set by admins in **Admin → Settings →
  Search → Scans for tables** (every night at 03:00 by default). A data source can have its own schedule instead (see
  **Scan settings** below);
- when someone presses **Scan now** (engineers and admins allowed to use the data source).

The scan runs in the background: the tab shows *scanning…*, then when it finished, how long it took, what it found and
any problems. It also shows when the next scheduled scan is. If the scan failed, the error shows there.

**Scan settings** (open it above the list; everyone sees them, admins change them with **Change**):

| Setting | Means |
|---|---|
| **Scan on a schedule** | turn scheduled scans of this data source off |
| **Its own schedule** | off (the usual): the platform schedule from **Admin → Settings → Search**, shown next to it. On: this data source's own schedule (a cron line, like the other schedules) |
| **Only these** | patterns of what to scan, one per line, for example `public.*` or `sales_*`. Empty: everything |
| **Leave out** | patterns of what not to scan, for example `tmp_*`. What is left out disappears from the Tables tab and from search at once |
| **Folder levels** | file data sources: how many folder levels become found folders (1 to 5, default 2). Deeper folders count in their parent |

In patterns, `*` matches any characters and `?` one character. A pattern matches the table name or `schema.table`
(a graph relationship: its name, for example `PLACED`).

## Uploading files into a file data source

Engineers and admins can put files from their computer into data sources that can receive files: S3, Google Cloud
Storage, Azure Blob, SFTP, FTP, SMB, WebDAV, HDFS and mounted folders (not web folders, Hugging Face or data hubs).

1. Open **Explore** and go to the folder in the list on the left.
2. **Upload files**, **Upload a folder** (its sub-folders are kept), or drop files or folders on the list.

It works like uploading into storage: a progress bar, a question before a file with the same name is replaced, the same
size limit (**Admin → Settings → Runs & storage → Upload limit**), and an Audit log entry (`datasource.upload`). The files go
straight through to the system, never kept by IDCP. A flow then reads them with `datasource_files`.

## Secrets

Passwords, keys, tokens, private keys and connection strings are **secrets**:

- they are never sent back to the browser: the form shows `••••`. Leave them as they are to keep the saved values, or
  type new ones. **Test connection** with hidden secrets uses the saved values;
- admins can press **Show** to see them; every look is recorded in the Audit log (`datasource.reveal`);
- they are stored encrypted when the server has a master key (`IDFP_SECRET_KEY`); see
  [Settings → Stored secrets](/docs/settings#stored-secrets-the-master-key);
- a run's workers receive the settings, secrets included, only while the run runs, and only of the data sources its
  flow **names**: a step's `datasource` (also when it comes from a run parameter such as `${params.source}`) and each
  step's `uses` list.

**What code in a step can see.** Workers need the password to connect, and your own code (an inline step or your own
operator) runs inside them. So that code **can read the settings of every data source the run received**, passwords
included, also without `ctx.datasource`. Whoever can run a flow with their own code can therefore read the passwords
of the data sources that flow names. To keep a password from engineers, set the data source's **Who may use it in
flows** (Options) to *Only runs started by an admin*: a run naming it is refused when an engineer starts it.

Prefer an account with only the rights the flows need (for example a read-only user for a source you only read).

## Who can use a data source

| Action | Who |
|---|---|
| see the list, **Test**, **Explore**, preview, download files, **Used by** | everyone |
| upload files | engineers and admins |
| see the **Tables** a scan found | everyone |
| **Scan now**, **Add as dataset** | engineers and admins, if they may use it in a run |
| change the **scan settings** | admins |
| add, edit, delete, **Show** secrets | admins |
| use it in a run | everyone who runs flows, or only admins (**Who may use it in flows**, Options) |

There are no per-project or per-team limits: every registered data source can be used by every flow, except those
kept to runs started by an admin.

**Used by** (the icon on each row) lists the flows that use it. A data source still used by a flow (its published
version or its working copy) cannot be deleted: change those flows first. The delete dialog also shows what is
downstream (see *Impact* in [Datasets](/docs/datasets)).

## Using a data source in a flow

Four standard operators work with **every** data source; the connector decides what `target` means. Details and all
parameters: [Standard operators](/docs/standard-operators).

| Step | Does | Main parameters |
|---|---|---|
| `datasource_read` (source) | reads rows, one item per page of `page_size` rows (1000 by default) | `datasource`, `target`, `query`, `filter`, `columns`, `watermark_field` |
| `datasource_write` (sink) | writes the rows of each input item; upsert when `key` is set, else insert | `datasource`, `target`, `key`, `mode` |
| `datasource_files` (source) | one item per file in a folder (any depth) | `datasource`, `path`, `include`, `exclude` |
| `datasource_upload` (sink) | copies each item's file into a folder | `datasource`, `path` (default `published`), `run_folder` |

```yaml
steps:
  read:
    operator: datasource_read
    params: { datasource: shop-pg, target: orders, filter: "status = 'paid'", page_size: 1000 }
  clean:
    inputs: [read]
    operator: filter_records
    params: { ... }
  write:
    inputs: [clean]
    operator: datasource_write
    params: { datasource: warehouse-pg, target: paid_orders, key: [order_id] }
```

**In your own code.** An operator or inline step can open a data source with `ctx.datasource(name)`. The step must
**declare** it in its `uses` list (in the editor: *Inputs → Data sources this step's code opens*); otherwise the call
is refused. A step's own `datasource` parameter counts as declared. A run receives only the data sources its flow
names: a step that reads rows another flow took from a data source (for example through `asset_items`) must list that
data source in its `uses` too, or it fails with *data source … is not available to this run*.

```yaml
  join:
    inputs: [read]
    uses: [crm-mongo]
    code: { source: "..." }   # ctx.datasource("crm-mongo").partitions(...), .read(...), .write(...)
```

See [Writing operators](/docs/writing-operators). Note that data read or written this way does not appear in the
data catalog's datasets and lineage.

## Reading only what is new (watermarks)

A flow that runs every night should not read the whole table every time. Two ways:

- **`watermark_field`** (databases, MongoDB, search indexes, lakehouse tables, APIs): a column that grows when a row is
  added or changed, such as `updated_at`. After a successful run of a published version, IDCP remembers the **highest
  value read**, per flow and per step. The next run reads only rows **above** it.
- **`incremental: true`** (Kafka, mail and other sources without such a column): the next run continues from the last
  offset or message.

**Example:** `target: orders`, `watermark_field: updated_at`. Monday's run reads everything and remembers
`2026-03-02T23:58:10`. Tuesday's run reads only orders with `updated_at` after that.

Good to know:

- The watermark moves only when a run **succeeds**. A failed run (also one failed by a quality check) leaves it where
  it was, so the next run reads the same rows again. Only successful runs of a **published version** move it: test runs of
  the working copy and runs on a sample leave it where it was.
- Databases, MongoDB, search indexes and lakehouse tables compare "strictly greater": a row written later with exactly
  the same `updated_at` as the remembered value is not read. Use a precise timestamp. For a REST API, the value is
  sent in the query parameter named in the data source's **Watermark parameter** (Paging section), and the API
  decides what to return.
- Rows that change must update the watermark column, or the change is never seen. Deleted rows are never seen.
- **Full refresh:** a run with *Recompute from* this step (run dialog, or **Re-run** on a run's page) ignores the watermark and reads everything again from the start. A successful full refresh of a published version keeps the watermark at the highest value read, so the next run is incremental again.
- *No big drop in rows* quality checks do not suit incremental reads: their counts rise and fall by nature.

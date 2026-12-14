# Search: metadata and dataset content (design)

*Agreed design, not built yet. It replaces the earlier draft on orchestration, catalog, lineage and search.*

IDCP has two kinds of search:

| | Metadata search | Content search |
| --- | --- | --- |
| Finds | what exists: datasets, tables, columns, flows, operators, check rules, docs | rows and text inside datasets |
| Elasticsearch | one index for everything | one index per dataset |
| Turned on | always | per dataset, **off by default** |
| Kept current by | the platform | the platform, after each change |

## 1. Datasets and found tables

**A dataset exists because a user decided so.** A table that merely exists in a database is not a dataset, but it is
metadata and can be searched.

A found table (one a scan saw) becomes a dataset in one of three ways:
- someone clicks **Add as dataset**;
- someone makes the first edit on it (a description or tag), and becomes its first owner;
- a flow reads or writes it, as today.

Anyone allowed to use the data source may add its tables.

| | Dataset | Found table |
| --- | --- | --- |
| Shown in | Datasets list, lineage, quality, search | the data source's **Tables** tab, search |
| Has | descriptions, tags, owners, checks, freshness, lineage | name, columns, types, keys, estimated rows, database comments |

## 2. Metadata search

### What is searched

| Target | Searched |
| --- | --- |
| Datasets | name, table or folder path, data source, description, tags, owners |
| Columns | name, type, description, tags |
| Found tables | name, schema, data source, column names and types, database comments |
| Flows | name, description, step names, operators used, owner |
| Operators | name, description, category, parameter names |
| Check rules | name, description |
| Docs pages | title and text |

The flows that write and read a dataset show on its result. Health (latest check result, late, last written) is
used for filters and ranking.

**Not in the index:** runs and logs, users, the audit log, settings, passwords and keys, row values.

**Who sees it:** everyone who can sign in. An admin keeps a table out of search with the data source's exclude
patterns.

### Scan: how found tables and columns are known

| Source | What a scan reads |
| --- | --- |
| SQL databases | tables, columns, types, keys, estimated rows and size, table and column comments |
| MongoDB | collections and indexes; fields guessed from a sample of documents |
| File sources and storage | folders, file counts, sizes and types; columns of CSV, JSON Lines and Parquet files |

- **Runs:** when a data source is saved, nightly, and on **Scan now**.
- **Settings per data source:** schedule, off, include and exclude patterns. System tables are always skipped.
- **A table that disappears:** a found table is removed; a dataset is marked **Gone** and keeps what people wrote.
- **Comments and people's words:** a database comment shows as the description until someone writes one in IDCP. A
  scan never overwrites what people wrote.
- Not scanned in the first rounds: message queues, Redis, search engines.

### The index

- One document per object, with a `type` field (dataset, found table, flow, operator, check rule, docs page).
- Columns sit inside their table's document, so "orders email" matches both at once and the result shows
  "column `email` in orders".
- MongoDB stays the source of truth. A change is queued in MongoDB and applied to the index within seconds, so
  nothing is lost while Elasticsearch is down. **Rebuild index** recreates it.
- Names like `tb_orders_clean` are also split at `_` and at capital letters, so "orders" finds it.

## 3. Content search

### Turning it on

Each dataset has a **Searchable content** flag. It is off by default, because indexing needs a lot of machine
resources. **The dataset's owners** turn it on. Before it starts, the dialog shows an estimate: rows or files,
index size, time of the first run.

### What one hit is

| Data | One hit |
| --- | --- |
| Database table, CSV, JSON Lines, Parquet | a row |
| Long text in a row | a passage of about 1,000 characters, linked to its row |
| Plain text and PDF with real text | a passage, with file and page |

- **Indexed fields:** text columns; numbers and dates as filters. The owner can pick the columns. Columns tagged as
  personal data are left out unless the owner includes them.
- **Later:** scanned PDFs (OCR) and office files.
- Images, audio and video have no content search. Text a flow makes from them is searchable as its own dataset.

### One index per dataset

People usually search within one dataset. Its own index keeps real column types (so "amount over 100" works), can
be rebuilt or dropped alone, and makes permissions simple.

### Keeping it current

Indexing is automatic. It runs as a hidden system flow on Ray, which gives retries, large data and a run history.

| Who changed the data | When it is indexed |
| --- | --- |
| A flow | when the run ends |
| Something outside IDCP | an hourly check notices it |

Only changed rows are indexed again when the table has an "updated at" column, otherwise everything. A full
re-index builds a new index and switches to it when complete, so nobody searches half-loaded data.

### Searching

- **Search in this dataset** on the dataset page.
- **Contents** tab of the Search page: pick one, several or all datasets you may read. Results are labelled by
  dataset, or grouped with a count each.
- A column filter applies to the datasets that have the column. The others are left out, with a note.

### Who may search

The people who may use the dataset's data: its owners, admins, and those allowed on its data source.

## 4. Languages

There is no restriction on language, and nobody has to choose one.

1. **Universal layer, always on:** the ICU plugin splits words in any language, including those written without
   spaces, and ignores case and accents.
2. **Word forms:** each passage's language is detected offline. Where Elasticsearch has rules for it (about 30
   languages), the passage is also indexed with them, so "invoice" finds "invoices".

A search uses both layers. The owner can correct a dataset's language if detection is wrong.

## 5. Protecting the machine

| Guard | Default |
| --- | --- |
| Flag per dataset | off |
| Indexing runs | limited CPUs, lower priority than normal flows |
| Indexing runs at the same time | 1 to 2 |
| Index size per dataset | a limit set by an admin |
| Searchable datasets | about 300 (one server is not comfortable with thousands of indexes) |

The dataset page has a **Search index** panel: status, last indexed, documents, size, indexing runs. Admin settings
list every searchable dataset with its size.

## 6. Screens

- **Top-bar box:** grouped results as you type, with a link to the Search page. It exists today (on MongoDB) and
  keeps jumping to runs by ID, data sources and storage, which are not in the metadata index.
- **Search page** (Data catalog → Search), tabs:
  - **Datasets:** datasets first, then "In data sources, not registered yet"; filters for kind, data source, tag,
    owner and quality state;
  - **Contents:** section 3;
  - **Other:** flows, operators, check rules, docs.
- **Dataset page:** search in this dataset, Searchable content, the Search index panel.
- **Data source page:** Tables tab, scan settings, Scan now.
- **Admin → Settings → Search:** Elasticsearch, limits, searchable datasets, Rebuild index.

## 7. Running Elasticsearch

- One more container in `docker-compose.yml`: a single node, 2 to 4 GB of memory, its own volume.
- If it is down or not set up: metadata search falls back to the MongoDB search, content search shows
  "unavailable".
- It is a copy that can be rebuilt, so it needs no backup.
- **Offline install:** build these before going offline, because nothing can be downloaded afterwards:
  - the Elasticsearch image with the ICU plugin;
  - the worker image with the language detector and the PDF text reader.

## 8. Order of work

| Stage | Builds | Usable result |
| --- | --- | --- |
| 1 | Elasticsearch; the metadata index; Search page and top-bar box | search over everything IDCP already knows |
| 2 | scan, found tables, Add as dataset, column descriptions and tags | every table and column can be found |
| 3 | the flag, indexing, content search screens, permissions, guards | search inside datasets |

**Later:** search by meaning (semantic search), glossary terms, classification levels, scans of message queues.

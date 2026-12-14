# One platform: orchestration, catalog, lineage and search (design)

*Draft: a design for discussion, not built yet.*

IDCP's purpose is one integrated data processing platform. It does what three kinds of tool usually do separately:

- **Orchestration**, as Dagster does: define how data is made, and run it at the right time.
- **A data catalog**, as DataHub does: describe all data, so people can find it, understand it and trust it.
- **Run lineage**, as OpenLineage does: record what each run actually read and wrote.

IDCP doesn't connect to those products. It builds the parts it needs itself, on concepts it already has: flows, steps, operators, runs, data assets, datasets, checks and lineage.

This page explains:
1. **why the three belong together**, and what that means for the design;
2. **which functions IDCP needs**, function by function: what it is, why IDCP needs it, what IDCP has today, and how to build the rest;
3. **what metadata is in IDCP**: every kind, where it comes from, how it is extracted, and how it is stored and kept correct;
4. **search with Elasticsearch**: metadata search and content search, and how flows fill the content indices;
5. **other things to decide** that are easy to miss;
6. **the order of work** and the open questions.

The last section describes how DataHub and OpenLineage handle metadata, as background.

## 1. Why the three belong together

Separate tools must be connected by hand:
- the orchestrator emits lineage events;
- a catalog collects them and also scans the databases;
- people edit descriptions in the catalog;
- the orchestrator never sees those descriptions.

Each tool keeps its own idea of what a "dataset" is, and they drift apart.

In IDCP the three are one loop over the same objects:

```
         define                     run                       record
  flows, steps, operators  ──►  runs on Ray, item by item  ──►  run events: what was read and
  checks, schedules                                            written, schema, counts, checks
         ▲                                                              │
         │                                                              ▼
  people find, understand  ◄──  search (Elasticsearch)  ◄──   catalog: datasets, columns,
  and reuse data in new flows                                 owners, terms, lineage, health
```

This loop is IDCP's main advantage, and it guides the design:

- **One identity.** The dataset a step writes, the dataset the catalog shows and the dataset search finds are the same object, with the same id.
- **Recording needs no extra step.** Every run produces its lineage and run facts by itself. Nobody configures an emitter.
- **The catalog acts.** A check on a dataset runs when a flow writes it. A dataset's update can trigger a flow. A failed check notifies the dataset's owners.
- **One permission model.** Who may run a flow, open a dataset or search its content is decided in one place.

## 2. The functions IDCP needs

Each table rates every function:
- **Need:** *core* (IDCP isn't complete without it), *useful* (build when the core is done), *later* or *skip*.
- **Today:** what IDCP already has.
- **How:** how to build the rest with current concepts.

### 2.1 Orchestration (the Dagster part)

| Function | What it means | Need | Today | How |
| --- | --- | --- | --- | --- |
| Assets and materializations | A named piece of data, rebuilt by a pipeline; each rebuild is recorded | core | data assets; a version per published run | — |
| Jobs and ops | A pipeline made of steps | core | flows, steps and operators, built on the canvas or in YAML | — |
| Schedules | Run at set times | core | cron schedules, now validated | — |
| Sensors and automation | Run when something happens | core | asset sensors | Add **dataset triggers** (2.4) |
| Partitions | Split a dataset by date or key, and rebuild only some parts | useful | items, plus watermarks for incremental reads | Date-range partitions on a source step, where each run covers one range |
| Backfills | Rebuild a range of partitions | useful | "Recompute from" (full refresh) | A **Backfill** action that starts one run per range, limited by concurrency |
| Asset checks | Data quality rules on an asset | core | step checks and dataset checks, now judged together | — |
| Freshness | Warn when data is late | core | freshness rules and notifications | — |
| Resources and IO managers | Shared connections and how data is stored | core | data sources, storage backends, storage tiers | — |
| Run launcher and concurrency | Where and how many runs execute | core | Ray, a run lock, runs per person | A limit per data source, for example at most 2 runs writing to one database |
| Retries | Retry failed work automatically | useful | resume and re-run by hand | A retry policy per step: count and back-off |
| Code locations, code-first assets | Pipelines defined in Python code | skip | — | IDCP builds flows on the canvas or in YAML, and keeps code in operators |

### 2.2 Catalog (the DataHub part)

| Function | What it means | Need | Today | How |
| --- | --- | --- | --- | --- |
| Datasets | Every table, collection, folder and asset, with a page | core | datasets: by hand, and collected from flows | Also collected by data source **scans** (3.4) |
| Schema | Columns, types, nested fields | core | the schema from runs, and schema-change alerts | A schema per version, plus the schema from scans |
| Column metadata | Description, tags and terms per column | core | — | The `business` aspect per column (3.3), and a column table on the Schema tab |
| Ownership | Who is responsible | core | dataset owners | Owner types (technical, business) — useful |
| Tags | Free labels | core | dataset tags | Column tags |
| Glossary | Agreed business terms with definitions, linked to datasets and columns | useful | — | A glossary page; terms on datasets and columns |
| Domains, data products | Group data by business area, or publish a curated bundle | later | — | Use tags at first |
| Browse | Navigate data source → database → schema → table | core | — | Built from the `structure` aspect |
| Lineage and impact | Upstream and downstream, at dataset and column level | core | dataset-level lineage, Impact panel | Column lineage (3.5) |
| Assertions and incidents | Quality rules, results over time, open problems | core | checks and their history | **Incidents**: a failing check or late data opens an incident that an owner acknowledges and closes |
| Profiles | Statistics per column | core | a profile per run | Keep a history, and show trends |
| Usage | Who and what reads the data | useful | "Read by" (flows) | Count runs, previews and searches per day |
| Classification | PII, confidential and other levels | core | PII detection in profiles, the `max_pii` check | A level people can set and confirm, which flows downstream (5.4) |
| Data contracts | A promise about a dataset: schema, checks, freshness, owner | useful | the parts exist separately | A **Contract** panel that shows the parts together, and alerts when one breaks |
| Access policies | Who may see what | core | roles, catalog on or off per person, data source "Who may use it in flows" | Dataset-level read permission (5.2) |
| Ingestion connectors for BI and ML tools | Collect metadata from dashboards, notebooks, ML platforms | skip | — | Out of scope |
| Search | Find anything by words and filters | core | name and description words | Elasticsearch (section 4) |

### 2.3 Run lineage (the OpenLineage part)

| Function | What it means | Need | Today | How |
| --- | --- | --- | --- | --- |
| Run events | START, COMPLETE and FAIL events, naming the job, the run, and the datasets read and written | core | runs, the ledger, step inputs and outputs, but spread over several collections | One **run event** per step at its end (3.4) |
| Facets | Facts attached to the event: schema, row counts, quality metrics, errors, code version | core | profiles, check results, error texts, the operator version | Attach them to the run event as named facets |
| Naming | A dataset's id comes from where it physically lives | core | `ds:`, `dsf:` and `st:` ids | Fixed naming rules, plus aliases (3.2) |
| Parent runs | A run started by another run (sensor chains) | useful | the trigger is recorded on the run | Show the chain on the run page |
| Column lineage | Which input columns made each output column | useful | — | Declared by the standard operators (3.5) |
| Job versions | Know when a step's code or settings changed | core | flow versions, operator versions, the cache signature | Shown in the event |
| The wire protocol, Marquez, export and import | Sending events to other products | skip | — | IDCP records everything itself |

### 2.4 The new trigger: a dataset was updated

Today a flow can start on a schedule, or when a **data asset** gets a new version. Content indexing (section 4) and many other flows need a third trigger: **a dataset was updated**. A dataset can be updated in two ways:

| Who changed the dataset | How IDCP knows | Trigger fires |
| --- | --- | --- |
| An IDCP flow | the run event of the step that wrote it | right after the writing run succeeds |
| Something outside IDCP (another application writes the table) | a **change probe** on a schedule: a row count, the largest `updated_at` value, a file fingerprint, or the table's own change counter where the database has one | when the probe sees a change |

The change probe is a light query, not a full scan. Its settings live on the dataset: which column to watch, and how often. A dataset with no usable signal can only be triggered by schedule.

## 3. Metadata in IDCP

### 3.1 What counts as metadata

Metadata is everything IDCP knows *about* data, as opposed to the data itself. It falls into six kinds:

| Kind | What it answers | Examples | Changes | Who writes it |
| --- | --- | --- | --- | --- |
| **Structure** | What exists, and what does it look like? | data sources, databases, schemas, tables, collections, folders, files; columns with type, nullability, keys, indexes; nested fields | when the source changes | scans |
| **Run facts** | What happened? | per step: datasets read and written, schema written, rows in and out, profile, check results, duration, error, operator version and settings | every run | run events |
| **Definitions** | How is data made? | flows, steps, operators and their versions, settings, schedules, triggers, checks, docs | when saved | the platform |
| **Business** | What does it mean, and who is responsible? | descriptions, tags, glossary terms, owners, domain, classification, deprecated, links, for datasets and for columns | when people edit | people |
| **Usage** | Who and what uses it? | reading flows and runs, previews, searches, downloads | continuously | the platform |
| **Health** | Can I trust it now? | freshness, last updated, latest check status, open incidents, contract status | derived | computed from the others |

**Not metadata:**
- the data values themselves;
- samples of rows.

Profiles keep statistics such as counts, minimum and maximum. Minimum and maximum are left out for columns classified as PII. The data values go into content search (section 4), with its own permission.

### 3.2 Identity: one id per object

Everything else depends on every object having one stable id:

| Object | Id | Example |
| --- | --- | --- |
| Data source | `source:<name>` | `source:tc-pg` |
| Container (database, schema, bucket, folder) | `<source id>/<path>` | `source:tc-pg/shop/public` |
| Table, collection or index | `ds:<data source>/<database.schema.table>` | `ds:tc-pg/shop.public.orders` |
| Files in a data source | `dsf:<data source>/<path>` | `dsf:tc-s3/chat/` |
| Folder in IDCP storage | `st:<backend>/<path>` | `st:hot/reports/` |
| Data asset | `asset:<name>` | `asset:tc-orders-clean` |
| Column | `<dataset id>#<column path>` | `ds:tc-pg/shop.public.orders#customer.email` |
| Flow, step, run | `flow:<id>`, `flow:<id>/step:<name>`, `run:<id>` | `run:r00192-6e6c` |
| Glossary term | `term:<path>` | `term:Customer.Email` |

Rules:
- **Ids come from where the data physically lives.** Two flows writing the same table point at the same dataset, without any extra setup.
- **Renaming or moving keeps the old id as an alias.** Old links, lineage and search hits still lead to the object.
- **Aliases also link two names of the same data.** Example: the data asset `tc-orders-clean` and the table `ds:tc-pg/shop.public.tc_orders_clean` that its flow writes. Search shows one result, and lineage shows one node.
- **A deleted object is never removed at once.** It is marked *gone since <date>*. Its history, lineage and people's descriptions stay readable. An admin can purge it.

### 3.3 How metadata is stored: aspects

Each object is its id plus a set of **aspects**. An aspect is one named group of facts, stored and versioned separately:

| Aspect | Holds | Written by | History kept |
| --- | --- | --- | --- |
| `structure` | container path, columns, types, keys | scans | every change |
| `schema` | the schema per asset version or run | run events | every version |
| `profile` | statistics per run | run events | as a time series, thinned after 90 days |
| `checks` | check results per run | run events | as a time series |
| `lineage` | the steps that read and write it; column lineage | run events | current, plus when each link was last seen |
| `usage` | reads, previews and searches per day | platform | daily counts |
| `health` | freshness, incidents, contract status | computed | current |
| `business` | descriptions, tags, terms, owners, domain, classification, deprecated, links | people | every edit, with who and when |
| `aliases` | other ids for the same data | scans, run events, people | every change |

**Three rules keep this correct:**

1. **Collected and edited facts never overwrite each other.** Scans and runs write only the collected aspects. People write only `business`. The UI shows both merged: for example, a column's type from `structure` next to its description from `business`.
2. **Edits survive structural change.** If a column disappears, its description and tags are kept and shown as *column gone since <date>*. If the column comes back, they are attached again.
3. **A collected fact can be confirmed or overruled.** Example: profiling suggests the column `phone` holds PII. The classification shows *suggested: PII*. An owner confirms it, or marks it *not PII*. A later profile doesn't change a decision a person made.

A small **aspect registry** declares, for every aspect:
- its fields and their types;
- which fields are searchable, and how much each counts in ranking;
- which fields become search filters;
- who may write it.

The search index, the API validation and the UI forms are generated from the registry. A new searchable field means one new registry line, not new code in three places.

### 3.4 How metadata is extracted

**A. Scans: the structure of every data source**

A scan reads a data source's structure without a flow. It runs as a system flow made of one `metadata_scan` operator, so it gets Ray scheduling, retries and a run page for free. It is triggered when a data source is saved, on a schedule per data source (for example nightly), and by **Scan now**.

What it reads depends on the kind of source:

| Source | How the structure is read |
| --- | --- |
| SQL databases (PostgreSQL, MySQL, MariaDB, SQL Server, Oracle, ClickHouse, SQLite, DuckDB) | the database catalog (`information_schema` or its equivalent): schemas, tables, columns, types, keys, indexes, row-count estimates |
| Document stores (MongoDB) | collections and indexes; fields **inferred from a sample** of documents, with the share of documents that have each field and the types seen |
| Search engines (Elasticsearch, OpenSearch) | indices and their mappings |
| Key-value stores (Redis) | key patterns grouped by prefix, and the value type per pattern |
| Message brokers (Kafka, RabbitMQ) | topics or queues; fields inferred from a sample of messages |
| Files (S3, SFTP, folders, HTTP) | folders, file counts, sizes and types; for CSV, JSON Lines and Parquet, columns inferred from the first rows or the file schema |

Scan settings per data source:
- what to include and exclude (for example `shop.public.*`, not `tmp_*`);
- the sample size for inferred schemas;
- whether to compute a light profile (row count only, or full statistics).

A large data source can scan its structure only.

**B. Run events: what every run did**

At the end of each step, the driver writes one run event. This is the same idea as an OpenLineage event, stored in IDCP:

```json
{
  "type": "COMPLETE",
  "time": "2026-12-11T10:00:00Z",
  "run": "run:r00192-6e6c",
  "step": "flow:f-123/step:write",
  "operator": "datasource_write@1.0.1",
  "settings_hash": "…",
  "inputs":  [ { "id": "asset:tc-orders-clean", "facets": { "rows": 200000 } } ],
  "outputs": [ { "id": "ds:tc-pg/shop.public.tc_orders_summary",
                 "facets": { "schema": { … }, "rows": 1392, "profile": { … },
                             "checks": [ … ], "columnLineage": { … } } } ]
}
```

How the driver knows the dataset ids:
- **datasets read from a data source:** the step's data source and target;
- **files:** the storage path;
- **data assets:** the asset name.

Operators that read or write somewhere unusual can report extra datasets through the operator SDK.

An event updates the `schema`, `profile`, `checks`, `lineage` and `usage` aspects of every dataset it names. Failed steps write a FAIL event with the error. Lineage then also shows attempts that failed.

**C. Definitions: what the platform already knows**

Saving a flow, operator, schedule, check or docs page updates its metadata at once. No extraction is needed.

**D. People: what only people know**

Descriptions, tags, terms, owners, classification and links are edited on the dataset page:
- dataset-level fields on the Overview tab;
- column-level fields on the Schema tab.

Every edit is versioned and recorded in the audit log. Edits can also be made in bulk: tag 20 columns at once, or import descriptions from a CSV file.

### 3.5 Column lineage

Column lineage answers "where does this column come from?". It matters for impact ("what breaks if I drop this column?") and for PII ("where did this email address go?").

IDCP can know it without parsing code, for the standard operators:

| Operator | Column lineage |
| --- | --- |
| `filter_records`, `sort_records`, `sample_records`, `dedupe_records` | every column passes through unchanged |
| `derive_fields` | each new field comes from the fields named in its template |
| `mask_fields` | the masked column comes from the same column, transformed |
| `aggregate_records` | each output column comes from its source field and the group fields |
| `reshape_records`, `flatten_records` | declared in the operator's mapping |
| Inline code and custom operators | unknown, unless the code reports it through the SDK |

Each operator declares its column mapping in its metadata. The run event carries the mapping as a `columnLineage` facet.

## 4. Search with Elasticsearch

Elasticsearch searches two different things, filled in two different ways:

| | Metadata search | Content search |
| --- | --- | --- |
| Finds | datasets, columns, flows, steps, operators, assets, glossary terms, docs pages | rows and documents inside datasets |
| Index | one metadata index | one index per dataset |
| Filled by | **the platform**, from aspect changes | **flows** with an `es_index` step |
| When | seconds after any change | when the dataset is updated, or on a schedule |
| Size | small: thousands to hundreds of thousands of documents | large: up to the size of the data |

**Why the two are filled differently:**
- **Metadata must always be correct and complete.** A missing dataset in search is a bug. So the platform keeps the metadata index current, and no user flow can break it.
- **Content indexing is data processing.** Reading, transforming, masking and loading data incrementally, with retries and a run history, is exactly what flows do. Content indexing also needs choices per dataset: which fields, which masking, how to split long text. Flows hold those choices.

### 4.1 Metadata search

**Index design**

There is one document per object. Columns are their own documents, linked to their dataset, so a search for `email` finds the column itself and shows its dataset.

| Field | Content | Searched as | Weight |
| --- | --- | --- | --- |
| `name` | the object's name | words, prefix, exact | highest |
| `id`, `aliases` | ids | exact | high |
| `columns` | column names, on a dataset document | words | high |
| `description` | dataset or column description | words | medium |
| `tags`, `terms`, `owners`, `domain`, `classification` | business aspect | exact (filters), words | medium |
| `source`, `container`, `kind`, `platform` | structure | exact (filters) | — |
| `health`, `updated_at`, `usage_30d` | health and usage | filters and ranking signals | used in ranking |

**Ranking** combines how well the words match, using the weights above, with signals:
- often-used datasets rank higher;
- datasets that are deprecated or gone rank lower;
- datasets with failing checks are marked, not hidden.

**Keeping it current.** Every aspect change writes a note into an **outbox** collection in MongoDB, in the same write. An indexer in the API reads the outbox and updates Elasticsearch. If Elasticsearch is down, notes wait and nothing is lost. **Rebuild index** in Settings recreates the whole index from MongoDB, for upgrades and repairs.

**Query language** in the search box:
- plain words: `orders customer email`;
- filters: `kind:table`, `source:tc-pg`, `tag:pii`, `term:Customer.Email`, `owner:<User ID>`, `domain:sales`, `status:failing`, `updated:<7d`, `col:email`;
- lineage: `downstream:asset:tc-orders-clean tag:pii`, meaning everything downstream of that asset that is tagged pii.

**Screens**
- **Top-bar search:** grouped results as you type, with a "See all" link.
- **Search page:** results on the right; facets on the left (kind, data source, tag, term, owner, domain, health, classification) with counts; column hits shown under their dataset ("matched column `email` · text · PII").
- **Browse:** data source → database → schema → table, with counts per level.
- **Dataset page:** each search hit opens it, with the matched column highlighted on the Schema tab.

### 4.2 Content search

**Three ways to index a dataset's content**

1. **By hand.** An engineer adds an `es_index` step to any flow. Its settings:
   - which fields;
   - the document id field;
   - which fields to mask or drop;
   - how to split long text (for example 1,000 characters with 100 overlapping).
2. **When a dataset is registered.** Ticking **Searchable content** on a dataset creates a **content flow** from a template: read the dataset → mask PII columns → split long text → `es_index`. The flow is a normal flow, owned by the dataset's owners. People can open it, adjust it and see its runs.
3. **When a dataset is updated.** The content flow's trigger is the dataset trigger (2.4). It runs after an IDCP flow writes the dataset, or when the change probe sees an outside change.

**How a content index is kept correct**

- **Mapping from the schema:**
  - text columns are searchable as words, in the language's analyzer;
  - ids and codes are exact values;
  - numbers and dates can be searched as ranges;
  - nested fields are kept as objects.
- **Full reloads use versioned indices behind an alias.** The run writes `idcp-data-<dataset>-v<n>`. The alias `idcp-data-<dataset>` moves to it only when the run succeeds. The old index is then deleted. Searchers never see half-loaded data.
- **Incremental updates** (watermark datasets) update documents in place, keyed by the dataset's primary key. Deleted rows are removed when the source reports deletions, or by a periodic full reload when it can't.
- **Each document records its origin:** dataset id, asset version or run, and the row key. A hit links back to the dataset, with a preview of that row.
- **Removal.** Unticking **Searchable content**, or deleting the dataset, deletes its indices and its content flow.

**Searching content**
- On a dataset page: a **Search content** box.
- Across datasets: the Search page has a **Content** tab. Results are grouped by dataset, with highlighted matches.
- Later: **semantic search**. An embedding step in the content flow stores vectors next to the text. Search then also finds passages by meaning. The flow design doesn't change.

### 4.3 Running Elasticsearch in IDCP

- **Deployment:** one more container in `docker-compose.yml`, single node to start, with a 2–4 GB heap and its own volume. It works offline; the analyzer plugins are installed when the image is built.
- **Languages:** the standard analyzer for English and French, and `smartcn` or ICU for Chinese. Each text field is indexed with the analyzer for its language, or with several when the language is mixed.
- **IDCP storage tiers:** the content indices are not part of them. Elasticsearch is a search copy that can always be rebuilt: the metadata index from MongoDB, content indices by re-running their flows. It needs no backup of its own.
- **Limits:** each content index has a size limit, set per dataset with a default in Settings. The dataset page shows the index size and the document count.

## 5. Other things to decide

### 5.1 Datasets changed outside IDCP

Run events only cover what IDCP writes. Many tables are also written by other applications. For those, IDCP relies on:
- **scans** for structure;
- **change probes** for updates;
- **freshness rules** for lateness.

Their lineage shows *written outside IDCP* instead of a step.

### 5.2 Permissions on data, not only on flows

Today permissions are about roles, flows, operators and data sources. A catalog with content search needs a clear rule for **who may see a dataset and its content**:

| Level | Sees | Suggested default |
| --- | --- | --- |
| Catalog | that the dataset exists, its metadata, lineage and health | everyone with the catalog turned on |
| Preview and content search | its values | the dataset's owners, plus people or groups they add |
| Confidential datasets | only listed people, also in metadata search | set by classification |

Elasticsearch's free licence has no per-document security. So every search goes through the IDCP API, which adds these rules to the query. People never query Elasticsearch directly.

### 5.3 Groups

Permissions, ownership and notifications all get easier with **groups** of people (a team owns a dataset). IDCP has people and roles, but no groups yet. They are worth adding together with dataset permissions.

### 5.4 Classification follows lineage

If a column is PII, the columns made from it are probably PII too. With column lineage (3.5), a classification can be **suggested downstream** automatically, for an owner to confirm. This catches PII that a flow copied into a new table under a new name.

### 5.5 Incidents and following

- A failing error check, late data or a breaking schema change opens an **incident** on the dataset. Owners acknowledge it and close it.
- Anyone can **follow** a dataset to be notified of incidents and schema changes. Today only owners are notified.

### 5.6 Metadata quality

A catalog is only useful when it is filled in. Show a **completeness score** per dataset:
- has an owner;
- has a description;
- most columns described;
- classified;
- has at least one check.

Use it as a search filter, so owners can find what needs attention.

### 5.7 Metadata from operators

Operators know things the platform can't see: a model's version, a language detected, a filter's threshold. The operator SDK gets a small `ctx.facet(name, value)` call. A step can then attach custom facets to its run event, and they appear on the run and dataset pages.

### 5.8 Retention and deletion

- **Time-series aspects** (profiles, check results, usage) grow without end. Keep the full detail for 90 days, then daily summaries.
- **Deletion requests** ("remove this person's data") use lineage to find every dataset and content index that may hold copies.

### 5.9 Scale

Rough sizes to plan for:
- **Metadata index:** small. Even 10,000 datasets with 50 columns each make about 500,000 documents, easily handled by one node.
- **Content indices:** they decide the Elasticsearch disk and memory size.
- **Scans of very large data sources:** they need include and exclude filters.

## 6. Order of work

| Phase | Builds | Needs |
| --- | --- | --- |
| 1. Metadata foundation | ids and aliases; aspects and the registry; moving today's dataset data into aspects | — |
| 2. Collection | run events per step; scans with schema inference; change probes; the dataset trigger | 1 |
| 3. Metadata search | Elasticsearch container; metadata index with outbox and rebuild; Search page, facets, browse, column hits | 1, 2 |
| 4. Business metadata | column descriptions, tags and terms; glossary; classification with suggestions; bulk edit | 1 |
| 5. Content search | dataset permissions; `es_index` operator; Searchable content with generated content flows; content search screens | 2, 3 |
| 6. Trust | incidents, following, contracts panel, completeness score | 2, 4 |
| 7. Depth | column lineage, classification along lineage, partitions and backfill, retries, operator facets, semantic search | 2, 5 |

Phases 3 and 4 can run in parallel.

## 7. Open questions

**Permissions**
1. Is "preview and content search" a separate permission from seeing a dataset in the catalog?
2. Should groups be added now, together with dataset permissions?

**Content search**
3. Is "Searchable content" off by default, or on for some kinds of dataset?
4. Which languages must content search handle well?

**Metadata**
5. Glossary: one flat list or a tree? Does a term need an approver?
6. Classification levels: public, internal, confidential, PII, or others?
7. Domains in the first round, or tags first?
8. Default scan schedule, and may a data source turn scans off?

**Infrastructure**
9. Elasticsearch as an IDCP container, or an existing cluster?

## Background: how DataHub and OpenLineage handle metadata

This summary describes DataHub 1.x and the OpenLineage specification in general terms. For exact details, see each project's own documentation.

### DataHub: entities, aspects and relationships

DataHub is a data catalog. It stores everything as **entities**, each with an id called a URN. For example:
`urn:li:dataset:(urn:li:dataPlatform:postgres,shop.public.orders,PROD)`

| Group | Entities |
| --- | --- |
| Data | dataset (table, topic, file, index), container (database, schema, bucket, folder), schema field (column) |
| Pipelines | data flow (a pipeline), data job (a task in it), process instance (a run) |
| BI and ML | chart, dashboard, ML model, ML feature |
| Organisation | user, group, domain, data product |
| Meaning | tag, glossary term, glossary node (a group of terms) |
| Quality and operations | assertion (a quality check), incident, query |

An entity holds a set of **aspects**. Each aspect is stored and versioned on its own. For a dataset:

| Aspect | Holds | Comes from |
| --- | --- | --- |
| `datasetProperties` | name, description, custom properties, times | collected |
| `schemaMetadata` | columns: path, type, nullability, description, keys | collected |
| `editableDatasetProperties`, `editableSchemaMetadata` | descriptions, column descriptions, tags and terms written in the UI | people |
| `ownership` | owners with a type (technical, business, steward) | either |
| `globalTags`, `glossaryTerms` | tags and business terms | either |
| `domains`, `container`, `browsePaths` | where the dataset belongs | either |
| `upstreamLineage` | table and column lineage | collected |
| `institutionalMemory` | links to documents | people |
| `deprecation`, `status` | deprecated, removed | either |
| `structuredProperties` | custom typed fields defined by an admin | either |
| `datasetProfile` (time series) | row count, column statistics | profiling |
| `datasetUsageStatistics` (time series) | queries, top users | query logs |

**Collected facts and people's edits live in separate aspects.** Collecting again overwrites the collected aspects only. What people wrote stays as it is.

**Relationships** between entities are declared inside aspects: downstream of (lineage), owned by, tagged with, part of (container), consumes and produces (a task's inputs and outputs). Together they form a graph.

How DataHub processes metadata:

1. **Collection.**
   - Pull: scheduled "recipes" read metadata from a source such as a database, a message broker or a transformation tool.
   - Push: pipelines send metadata through a client library, the REST API, or as OpenLineage events.
2. **Storage.** Each change is a proposal for one aspect of one entity. The metadata service checks it and stores the aspect, versioned, in a SQL database.
3. **Indexing.** Every stored change sends an event. Consumers of the event update:
   - the search index (Elasticsearch or OpenSearch);
   - the graph index (Elasticsearch or Neo4j);
   - the time-series index (profiles, usage, check results).
4. **The schemas drive the indexing.** Annotations on each aspect's schema say which fields are searchable, how much each counts in ranking, which fields are filters and which fields are graph edges.
5. **Search** has one index per entity type. A query matches names, descriptions and ids, and also column names, column descriptions, column tags and column terms, each weighted. It offers filters, autocomplete, browsing by path, and search along lineage.

### OpenLineage: run events with facets

OpenLineage is **a standard, not a store**. A pipeline sends **run events** while it runs. Any system that understands the standard can receive them.

```json
{
  "eventType": "COMPLETE",
  "eventTime": "2026-12-11T10:00:00Z",
  "run":     { "runId": "<uuid>", "facets": { } },
  "job":     { "namespace": "<pipeline system>", "name": "<pipeline.task>", "facets": { } },
  "inputs":  [ { "namespace": "postgres://<host>:5432", "name": "shop.public.orders", "facets": { }, "inputFacets": { } } ],
  "outputs": [ { "namespace": "postgres://<host>:5432", "name": "shop.public.orders_clean", "facets": { }, "outputFacets": { } } ]
}
```

- **Event types:** START, RUNNING, COMPLETE, FAIL, ABORT, OTHER.
- **Core objects:** job, run and dataset. Newer versions of the standard also have job and dataset events that are not tied to a run.
- **Naming.** A dataset is named by where it physically lives. The namespace is the system, for example `postgres://host:port` or `s3://bucket`. The name is the dataset inside it, for example `database.schema.table` or a path.
- **Facets** hold all the details. A facet is a small JSON object with a published schema. Anyone can add a custom facet without changing the standard.

| Attached to | Standard facets |
| --- | --- |
| Run | scheduled time, parent run, error message, processing engine |
| Job | job type (batch or streaming), source code and its location, SQL, documentation, ownership, tags |
| Dataset | schema, data source, documentation, ownership, version, storage, aliases ("symlinks"), lifecycle change (created, overwritten, dropped), column lineage |
| Input only | data quality metrics (row count, bytes, column statistics), data quality assertions |
| Output only | output statistics (rows, bytes, files) |

The reference receiver, **Marquez**, keeps the events in PostgreSQL:
- datasets, jobs and runs, plus the facets of each;
- a new **dataset version** for each completed run that writes a dataset;
- a new **job version** when a job's inputs, outputs or code location change;
- a lineage graph built from each run's inputs and outputs.

Its search is only by name.

### What IDCP takes from each

| Idea | From | Where in this design |
| --- | --- | --- |
| Entities made of separately versioned aspects | DataHub | 3.3 |
| Collected facts kept apart from people's edits | DataHub | 3.3 |
| A registry that drives the search index | DataHub | 3.3, 4.1 |
| Column-level metadata, glossary, domains, browse | DataHub | 2.2, 4.1 |
| Incidents, contracts | DataHub | 5.5, 2.2 |
| One run event per step, with facets | OpenLineage | 3.4 B |
| Ids from the physical location, with aliases | OpenLineage | 3.2 |
| A schema version per run | OpenLineage (Marquez) | 3.3 |
| Column lineage | OpenLineage | 3.5 |
| Assets, triggers, partitions, backfills, checks | Dagster | 2.1, 2.4 |

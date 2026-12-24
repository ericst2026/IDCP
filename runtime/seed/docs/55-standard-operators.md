# Standard operators
<!-- section: pipelines -->

The operators that ship with IDCP, installed **official** at the first start. Each is an ordinary package you can open, test and publish new versions of (admins). **Parallel** aggregates run in slices on many workers ([Running on Ray](/docs/running-on-ray)). Open an operator's page for its parameters and code. Two example packages are installed as well, as **custom** operators: `pdf_tools` and `chunk_threshold` (see *Example operators* at the end).

How to read this page:

- **Reading and writing data** and the two **worked examples** show the operators in real flows.
- **At a glance** lists every operator by shape, with its parameters.
- **Every standard operator: parameters** gives each operator's parameters with their exact defaults, an example and what to watch out for.
- **NeMo Curator text operators** covers the six `curator_text_*` operators.
- **GPU model operators** covers `text_embed`, `text_classify` and `semantic_dedup` (package `text_models`), and `topic_tasks` and `topic_classify` (package `topic_classify`): models on GPU workers.
- How each operator works inside, with its Python code explained step by step: [Standard operators: how they work](/docs/operators-explained).

Things most operators share:

- **Table operators** (`*_records`, `curator_text_*`, …) read any table file: JSON Lines, JSON (a list of objects), CSV, Parquet or ORC (ORC is read, not written), and also database pages from `datasource_read`. They stream the rows, so files larger than memory are fine. They write a table again in their `format` parameter (`jsonl` unless said otherwise) and set the item field `rows`.
- **Field names** may point into nested objects with dots: `customer.id` reads `{"customer": {"id": …}}` (a literal key `customer.id` wins). Where an operator only takes top-level fields, its section says so.
- **Every output format keeps every field of every row**, also when rows have different fields (MongoDB documents, `_errors` added to some rows). In CSV and Parquet a row without a field gets an empty value (`null` in Parquet); a Parquet column whose values mix types is stored as text.
- **CSV values are text.** A CSV `amount` of `20` is the text `"20"`. Conditions compare it as a number when the other side is a number; `allowed` lists and `mask_fields` do not. Cast first with `reshape_records` when it matters.
- Any parameter can be a run parameter: `${params.name}`.


## Reading and writing data: sources and sinks

Every flow starts with a **source** (it makes the items) and usually ends with a **sink** or an export (it puts the results somewhere). These are the operators you will use most.

| You want to… | Use | Reads / writes |
|---|---|---|
| process **files** in IDCP storage (cold, warm, hot) | `list_files` | one item per file |
| process **files** in an outside file system (S3, SFTP, SMB, WebDAV, Hugging Face, …) | `datasource_files` | one item per file |
| process **rows** of a database, warehouse, search index, queue, API, lakehouse table or files-as-tables | `datasource_read` | one item per page of rows |
| process what **another flow** published | `asset_items` | the items of one version of an exported dataset |
| write **rows** into a database, index, queue, vector store, table files, … | `datasource_write` | rows of each item |
| put **files** into an outside file system | `datasource_upload` | each item's file |
| put **files** into IDCP storage (usually hot) | `publish_files` | each item's file, one folder per run |
| let **other flows** use a step's results | *no operator*: the step's **Output** tab, *Export as dataset* | versions of the step's items |

The `datasource_*` operators work with every data source registered under **Data sources**, through its **connector** (one per system: PostgreSQL, MongoDB, Kafka, …). One operator covers them all; the parameters below say which apply to which kind of system. Parameters that do not apply to the chosen data source are ignored.

**Example flows** (under **Flows**, ready to open and run; each one's description says what it shows):

| Flow | Shows |
|---|---|
| `example-db-to-db` | `datasource_read` (MongoDB `orders`) → `filter_records` → `datasource_write` (upsert into `big_orders` by `order_id`) |
| `example-incremental-read` | `datasource_read` with `watermark_field: updated_at`: later runs read only new or changed rows → `datasource_write` |
| `example-files-to-hot` | `list_files` (PDFs in cold:/scans) → `file_info` → `publish_files` (hot:/examples/pdf-info) |
| `example-asset-to-hot` | `asset_items` (the `scans-md` exported dataset) → `publish_files` (hot:/examples/scans-md) |
| `example-join-databases` | (explained in detail below) two databases joined: `datasource_read` (orders) → inline join that looks up each order's customer in another database (`ctx.datasource`, declared in the step's `uses`) → inline update of fields → `datasource_write` into a third database **and** `combine_records` (`format: parquet`) → `publish_files`: one Parquet file |
| `example-lookup-join` | the same join without code: `datasource_read` (orders) and `datasource_read` (customers, another database) → `join_records` with a **lookup, match all** on the customers step (each worker loads the customers once) → `combine_records` (`format: csv`) |
| `example-training-dataset` | (explained in detail below) a training-data recipe: `list_files` → `curator_text_modify` → `curator_text_filter` → `curator_text_exact_dedup` → Parquet text rows, and chat messages from conversations → quality checks → exported datasets `training-pretrain` and `training-sft` (with versions) → `publish_files` |
| `example-curator-review` | (explained below, *NeMo Curator text operators*) one `curator_text_modify` with six modifiers, one `curator_text_filter` with 17 filters in **annotate** mode, then the kept and the rejected rows side by side |
| `example-curator-paragraphs` | (explained below) `curator_text_add_id` → `curator_text_split` → `curator_text_modify` → `curator_text_filter` on each paragraph → `curator_text_join` → `curator_text_exact_dedup` |
| `example-gpu-text-models` | (explained below, *GPU model operators*) on GPU workers: `list_files` → `text_classify` (a quality score per row) → `text_embed` (a vector per row) → `semantic_dedup` (near-duplicates out) → `filter_records` (score at least `min_score`) |

### datasource_read: rows from a data source

Lists the data source's rows in **pages** (`page_size` rows each) and makes **one item per page**; each item holds its rows (JSON Lines), so later steps read them as a table (`input_kind = "records"`, `curator_text_*`, `filter_records`, …); file and text operators (`clean_text`, `publish_files`, …) read a page as a `.jsonl` file. Pages are listed and read **in parallel**.

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` | | the registered data source (**always**) |
| `target` | | what to read: table, collection, index, topic, endpoint, folder, … (see below) |
| `query` | | your own query instead of a plain `target` read (see below) |
| `filter` | | a condition added to the `target` read |
| `columns` | all | only these columns / fields |
| `page_size` | 1000 | rows per item |
| `watermark_field` | | read only rows **newer than last run** (a column such as `updated_at`) |
| `incremental` | false | continue where the last run stopped, without a column (queue offsets, mail UIDs) |
| `partition_by` | primary key | numeric column used to split a big table into parallel ranges (SQL) |
| `format`, `include` | auto, all | file sources read as tables: file format and which files |
| `max_items` | 0 = all | queues: stop after this many messages |
| `max_pages` | 0 = all | APIs: stop after this many pages |
| `options` | `{}` | connector-specific extras, as JSON (rarely needed) |

**What `target`, `query` and `filter` mean for each kind of system:**

| Kind of data source | `target` | `query` | `filter` | Also used |
|---|---|---|---|---|
| **SQL databases** (PostgreSQL, MySQL, MariaDB, SQL Server, Oracle, SQLite, DuckDB, Redshift, CockroachDB, Trino, Snowflake, BigQuery, Databricks) | table, e.g. `orders` | a full `SELECT …` (instead of target) | a WHERE condition, e.g. `status = 'paid'` | `columns`, `watermark_field`, `partition_by` |
| **MongoDB** | collection | filter JSON, e.g. `{"status": "paid"}` | the same (extra filter) | `columns` (projection), `watermark_field` |
| **Cassandra / ScyllaDB** | table | CQL WHERE condition | | `columns` |
| **DynamoDB** | table | filter expression | | |
| **Redis** | key pattern, e.g. `orders:*`; one list key (no `*`) is drained like a queue (each message read once) | | | `max_items` (draining a list) |
| **Neo4j** | node label | a Cypher query returning rows | | |
| **Elasticsearch / OpenSearch** | index or pattern | Query DSL JSON, e.g. `{"match": {"status": "paid"}}` | | `columns`, `watermark_field` |
| **Solr** | collection | Solr `q`, e.g. `status:paid` | | |
| **Kafka, RabbitMQ, SQS, MQTT** (queues) | topic / queue | | | `incremental` (continue from the last offset), `max_items` |
| **Files as tables** (S3, GCS, Azure Blob, HDFS, SFTP, FTP, SMB, WebDAV, HTTP, Hugging Face) | folder or file | | | `format`, `include`, `columns` |
| **Lakehouse tables** (Delta, Iceberg) | table path / `namespace.table` | | row filter, e.g. `year = 2024` | `columns`, `watermark_field` |
| **Vector databases** (Qdrant, Milvus, Weaviate, Pinecone, Chroma) | collection / index | | filter (the store's syntax) | `columns` |
| **REST / GraphQL APIs, Sheets, Salesforce, mail** | endpoint path / worksheet / object / mailbox | query parameters JSON / GraphQL query / SOQL / IMAP search | | `max_pages`, `watermark_field`, `incremental` (mail) |

**Data sources → Explore** shows a data source's tables, collections or folders and previews rows: use it to find the right `target`.

**Examples**

| Goal | Parameters |
|---|---|
| a whole MySQL table | `datasource: shop-mysql`, `target: orders` |
| only paid orders | … `filter: status = 'paid'` |
| your own SQL | `datasource: shop-mysql`, `query: SELECT o.id, c.name FROM orders o JOIN customers c ON …` |
| every night, only new or changed rows | `target: orders`, `watermark_field: updated_at` (plus a schedule) |
| MongoDB documents of one type | `datasource: events-mongo`, `target: events`, `query: {"type": "click"}` |
| new Kafka messages since the last run | `datasource: kafka`, `target: clicks`, `incremental: true` |
| Parquet files in a bucket, as rows | `datasource: lake-s3`, `target: exports/2026`, `include: ["**/*.parquet"]` |

**Reading only what is new.** With `watermark_field`, each successful run of a **published version** (not a run on a sample) remembers the highest value it read (per step); the next run reads only rows above it. Rows that change must update that column. Queues and mail have no such column: `incremental: true` continues from the last offset or message instead. A run with **Recompute from** this step is a full refresh: it ignores the watermark and reads everything again from the start.

### datasource_write: rows into a data source

Writes the rows of each input item (any table file: JSONL, CSV, Parquet, JSON) into the data source, in batches.

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` | | the registered data source (**always**) |
| `target` | | table, collection, index, topic, queue, folder; a template like `{file}` gives one target per input item |
| `mode` | upsert when `key` is set, else insert | `insert` adds rows; `upsert` inserts or replaces the row with the same key. Redis: `set`, `hset`, `rpush`, `xadd` |
| `key` | `[]` | the fields that identify a row: the upsert key, the document id, the message key |
| `row_number_field` | | adds each row's position in its input item under this name (e.g. `_row`), from 0 in every item |
| `item_field` | | adds the input item's key under this name (e.g. `_item`): with `row_number_field`, `key: [_item, _row]` identifies rows that have no id |
| `batch` | 1000 | rows per request |
| `create_if_missing` | true | databases: create the table from the first rows (column types guessed: whole numbers, decimals, true/false, and text of any length; key columns hold up to 255 characters) |
| `vector_field` | `vector` | vector databases: the field holding the embedding |
| `format` | jsonl | file data sources: write the rows as jsonl, csv or parquet files |
| `options` | `{}` | connector-specific extras, as JSON |

**By kind of system**

| Kind | `target` | Upsert by `key` uses |
|---|---|---|
| SQL databases | table (created if missing) | `ON CONFLICT` (PostgreSQL, SQLite), `ON DUPLICATE KEY` (MySQL, MariaDB), others: delete-then-insert of the batch's keys in one transaction |
| MongoDB | collection | replace by those fields |
| Elasticsearch / OpenSearch / Solr | index / collection | the document id |
| Kafka, RabbitMQ, SQS, MQTT | topic / queue | the message key |
| Redis | key prefix | `mode` decides: `set`, `hset`, `rpush`, `xadd` |
| Vector databases | collection | the point id; `vector_field` is the embedding |
| Lakehouse tables | table | merge by key |
| File data sources | folder | (none: one file per input item, in `format`) |

**Examples:** upsert customers into PostgreSQL: `datasource: crm-pg`, `target: customers`, `key: ["id"]`. Append events to MongoDB: `target: events` (no key). Send each row to Kafka: `target: orders-out`, `key: ["order_id"]`.

Writing is safe to repeat with a `key` (upsert): a retried or re-run item writes the same rows again without duplicates. Without a key (insert), a re-run adds the rows again.

Some systems cannot be written to (read-only APIs, catalogs): the step then fails with *"… cannot be written to"*. Files go to file systems with `datasource_upload`, not `datasource_write`.

### Files: list_files, datasource_files, datasource_upload, publish_files, stage

| Operator | Parameters | Notes |
|---|---|---|
| `list_files` (source) | `backend` (default cold), `prefix` (folder), `include` (default `**/*`), `exclude`, `strip_ext` | one item per file in **IDCP storage**; the item key is the path without extension (`2023/contracts/nda`), which every later step keeps. Unchanged files are recognised and reused |
| `datasource_files` (source) | `datasource`, `path`, `include`, `exclude`, `strip_ext` | the same for an **outside file system**; files are read lazily by the workers |
| `datasource_upload` (sink) | `datasource`, `path`, `run_folder` (default true), `ext` | copies each item's file to `<path>/<run id>/<key><ext>`; with `run_folder: false` to `<path>/<key><ext>` (the latest run overwrites) |
| `publish_files` (sink) | `backend` (default hot), `path`, `ext`, `layout` | copies each item's file to IDCP storage, into `<backend>/<path>/<run id>/`. `layout: tree` (default) keeps the key's folders: `<key><ext>`. `layout: flat` puts every file in that one folder, the key's `/` written as `-`: the key `part-00000/00003` becomes `part-00000-00003.parquet` |
| `stage` (map) | | copies files from cold storage into the run's warm work area (same relative paths), so later steps read fast local copies |

Include patterns: `**/*.pdf` (every PDF at any depth), `2024/*.csv` (CSV files directly in 2024/), `["**/*.json", "**/*.jsonl"]` (several). Patterns match the path **relative to** `prefix` / `path`.

Item keys: with `strip_ext: true` (the default), `scans/a.pdf` and `scans/a.png` both become the key `scans/a`, and the second one clashes with the first. Set `strip_ext: false` when one folder holds files of the same name with different extensions.

**Which layout.** The run's own folder is a temporary work area: there, the layout does not matter, because later steps read items, not folders. It matters for what you publish. Use `flat` when the files are the parts of **one table**, for example the pieces of `split_parquet` (`<run id>/part-00000-00000.parquet`, `part-00000-00001.parquet`, …): most tools (pyarrow, DuckDB, Spark) and IDCP's folder scan read one folder as one table. Use `tree` when the folders mean something, such as `list_files` keys like `2024/contracts/nda`. With `flat`, two keys that differ only by `/` and `-` (`a/b` and `a-b`) would get the same name, and the later copy would replace the earlier one.

`publish_files` is cached like any step: on a re-run whose input did not change, the item is **reused** and still points to the file the earlier run published (in that run's folder); nothing is copied into the new run's folder. Use **Recompute from** on the step to copy again. `datasource_upload` is never cached: every run uploads again.

### asset_items: read an exported dataset

| Parameter | Default | Meaning |
|---|---|---|
| `asset` | | the exported dataset's name (**always**) |
| `version` | `latest` | a version number to pin one, or `latest` |
| `page_size` | 2000 | items listed per page |

Each item keeps the producer's key, file and fields. The operator and its parameters keep their old names (`asset`), from when exported datasets were called *data assets*. See [Datasets](/docs/datasets), *Exported datasets*.

## Worked example: join two databases, update, write to a third, save as Parquet (incrementally)

The flow **`example-join-databases`** (under **Flows**) shows a complete, realistic data pipeline with sources and sinks. This section explains it step by step, so you can build your own from it.

### The goal

- **Orders** live in one database, **customers** in another.
- Every order should get its customer's details (name, industry, segment, discount), some fields should be calculated (net amount, size band), and the result should go to **a third database** (a warehouse) and also be **saved as a Parquet file**.
- When the flow runs again later, it should handle **only new or changed orders**, not everything again.

### The data

| Data source | Database | Table (collection) | Holds |
|---|---|---|---|
| `demo-mongo` | `idfp_demo` | `orders` | `order_id`, `customer`, `amount`, `updated_at` |
| `crm-mongo` | `idfp_crm` | `customers` | `customer`, `name`, `industry`, `segment`, `discount` |
| `warehouse-mongo` | `idfp_warehouse` | `orders_by_customer` | the joined, updated orders (written by the flow) |

The three data sources are registered under **Data sources**. In the example they are three databases on the same MongoDB server; with real systems (PostgreSQL for the CRM, a warehouse database, …) only the data sources change, not the flow.

### The flow

```
orders        datasource_read   demo-mongo → orders, 25 rows per item, watermark updated_at
   │
join          inline map        adds each order's customer (looked up in crm-mongo → customers)
   │
update        inline map        net_amount, band, updated_by; drops _id
   ├─────────────────────────────┐
to_warehouse                   table          combine_records: all rows into one table, format parquet
datasource_write                  │
warehouse-mongo → orders_by_customer, upsert by order_id
                               parquet        publish_files → hot:/examples/joined-orders/<run id>/all.parquet
```

As YAML (the editor's **YAML** view shows the same):

```yaml
steps:
  orders:
    operator: datasource_read
    params: {datasource: demo-mongo, target: orders, page_size: 25, watermark_field: updated_at}
  join:
    inputs: [orders]
    uses: [crm-mongo]                  # the data source the code opens
    code: {source: "…JoinCustomers…"}  # inline logic, see below
  update:
    inputs: [join]
    code: {source: "…UpdateFields…"}
  to_warehouse:
    operator: datasource_write
    inputs: [update]
    params: {datasource: warehouse-mongo, target: orders_by_customer, key: [order_id]}
  table:
    operator: combine_records
    inputs: [update]
    params: {sort_by: [order_id], format: parquet}
  parquet:
    operator: publish_files
    inputs: [table]
    params: {backend: hot, path: examples/joined-orders}
```

### Step by step

**1. `orders`: read the orders (`datasource_read`).** Reads the `orders` table of `demo-mongo` in pages of 25 rows; each page becomes one item (3 items for 60 orders), and the pages are handled in parallel by the next steps. `watermark_field: updated_at` makes the reading incremental (see *Running it again* below).

**2. `join`: add the customer to each order (inline logic).** The step's code, in short:

```python
class JoinCustomers(Operator):
    input_kind = "records"                       # gets the rows of one page as a list of dicts
    params = {"crm": param("crm-mongo"), "table": param("customers"), "key": param("customer")}

    def setup(self, ctx):                        # once per worker, before any page
        crm = ctx.datasource(self.p["crm"])      # allowed because the step lists crm-mongo in `uses`
        self.customers = {}
        for part in crm.partitions({"target": self.p["table"]}):
            for row in crm.read(part):
                self.customers[row[self.p["key"]]] = row      # index: customer → customer row

    def process(self, orders, ctx):              # once per page of orders
        joined = []
        for o in orders:
            c = self.customers.get(o.get(self.p["key"]), {})  # the customer with the same key
            joined.append({**o, "customer_name": c.get("name"), "industry": c.get("industry"),
                           "segment": c.get("segment"), "discount": c.get("discount", 0.0)})
        return joined
```

- The customers table is read **once per worker** (in `setup`) and kept in memory as a dictionary; each order is then joined by a dictionary lookup. This is a **broadcast join**: right when one side is small (customers) and the other large (orders). Up to a few hundred thousand customers is fine.
- **The join field** is the `key` parameter (Params tab): the field both tables share. For a `customer_id` in both tables, set `key: customer_id`.
- **Unmatched orders are kept**, with empty customer fields (a *left join*). For an *inner join*, skip them: `if not c: continue`.
- **Duplicate keys**: if two customers share a key, the last one read wins.
- **Different field names** (orders `customer_id`, customers `id`): give the code two parameters (`order_key`, `customer_key`) and use one for the index and the other for the lookup.
- The step must list `crm-mongo` in **Inputs → Data sources this step's code opens**: a step's code may only open the data sources it declares.

**3. `update`: update fields (inline logic).** For every joined row:

```python
r["net_amount"] = round(amount * (1 - discount), 2)                         # price after the customer's discount
r["band"] = "large" if amount >= 500 else "medium" if amount >= 100 else "small"
r["updated_by"] = ctx.run_id                                                # which run wrote it
# and MongoDB's internal _id is removed: the warehouse makes its own
```

Put any business rule here; it runs per page, in parallel.

**4. `to_warehouse`: write into the third database (`datasource_write`).** Writes the rows into `orders_by_customer` of `warehouse-mongo`. `key: [order_id]` makes it an **upsert**: a new order is inserted, an order that is already there is **replaced** with the new values. So running again never creates duplicates.

**5. `table` + `parquet`: one Parquet file (`combine_records` + `publish_files`).** `combine_records` is an aggregate: it waits for all pages and puts their rows into **one** table, sorted by `order_id`, written as **Parquet**. `publish_files` copies that file to IDCP storage: `hot:/examples/joined-orders/<run id>/all.parquet`. Each run gets its own folder.

The two branches after `update` run independently: the warehouse is written page by page while the Parquet waits for the last page.

### Running it again: only new or changed orders

`watermark_field: updated_at` on the `orders` step:

1. A successful run remembers the highest `updated_at` it read (for this flow and step).
2. The next run reads only orders whose `updated_at` is **newer**.

What the test showed (two runs of the example):

| | First run | Second run |
|---|---|---|
| orders read | all 60 (3 pages) | **4**: 3 new orders (`o-0060` … `o-0062`) and 1 edited (`o-0000`, amount 854.12 → 999.99) |
| remembered watermark | `2026-11-18T05:00` | `2026-12-09T09:15` |
| warehouse | 60 rows | **63 rows**: 3 added, `o-0000` updated in place (net amount 879.99), the other 59 untouched |
| Parquet of the run | 60 rows | **4 rows**: only that run's orders |

Things to know:

- **The column must change with every change of a row.** An order edited without a new `updated_at` is not read again. If only *new* orders matter, use a creation time (`created_at`) or an increasing id.
- **Each run's Parquet holds that run's rows**, not the whole table. For one complete file, read the warehouse table (always complete) in a small second flow and write its Parquet there.
- **Customer changes do not re-join older orders.** Only orders read in a run get the customer data as it is then. For a full refresh, run with **Recompute from** `orders` (reads everything again from the start).
- **Run it automatically**: Flow settings → Triggers → Schedule, e.g. `0 * * * *` (every hour, UTC). Scheduled runs use the latest **published** version, so publish the flow first.
- A run that **fails** does not move the watermark: the next run reads the same orders again, and the upsert keeps the warehouse free of duplicates.

### Variations

| You want | Change |
|---|---|
| a SQL database instead of MongoDB | register it as a data source; `target` becomes the table name (and `filter` a SQL `WHERE`) |
| only some orders | `filter` on the `orders` step, e.g. `{"status": "paid"}` for MongoDB, `status = 'paid'` for SQL |
| the warehouse to keep every version of an order | `datasource_write` without `key` (insert): each run appends |
| Parquet on an outside system (S3, SFTP, …) | replace `publish_files` with `datasource_upload` to a file data source |
| CSV or JSON Lines instead of Parquet | `combine_records`: `format: csv` or `jsonl` |
| the join without code | `join_records` with a lookup (match all) on a `customers` step that reads the CRM table: see the bundled flow `example-lookup-join` |
| two very large tables (both too big for memory) | not this pattern: the broadcast join needs one side to fit in memory |

## Worked example: publish a training dataset (recipe)

The flow **`example-training-dataset`** (under **Flows**) turns raw text into the two kinds of data a language model is trained on, checks their quality and publishes them as **versioned** data. It uses the samples of NVIDIA's Nemotron datasets in `cold:/nemotron` and the `curator_text_*` operators (see *NeMo Curator text operators* below).

### The two formats

| Kind | Used for | One row | Written as | Exported dataset | Files |
|---|---|---|---|---|---|
| **pre-training** | teaching the model language from plain text | `{"id": …, "text": "…"}` | Parquet | `training-pretrain` | `warm:/training/pretrain/<run id>/all.parquet` |
| **fine-tuning** (SFT) | teaching it to answer like an assistant | `{"id": …, "messages": [{"role": "user", "content": "…"}, {"role": "assistant", "content": "…"}]}` | JSON Lines | `training-sft` | `warm:/training/sft/<run id>/…/*.jsonl` |

### The flow

```
web_text   list_files              CC-High-Quality + CC-MATH Parquet files (one item per file)
   │
clean      curator_text_modify     Unicode and whitespace repair
   │
filter     curator_text_filter     drop rows: fewer than 50 words, many repeated lines, too many URLs
   │
dedupe     curator_text_exact_dedup  drop exact copies, across all files (aggregate)
   │
pretrain   reshape_records         keep id + text, Parquet          ◀ checks · export training-pretrain
   │
publish_pretrain  publish_files    warm:/training/pretrain/<run id>/

sft_text   list_files              SFT-General + SFT-MATH Parquet files
   │
to_chat    inline map (ToChat)     text → messages                 ◀ checks · export training-sft
   │
publish_sft  publish_files         warm:/training/sft/<run id>/
```

The two branches have no link between them and run side by side.

### Step by step

**1. `web_text` / `sft_text`: find the files (`list_files`).** Each matching file in cold storage becomes one item, so the files are handled in parallel by the next steps.

**2. `clean`: repair the text (`curator_text_modify`).** Fixes broken Unicode and odd spacing, so that the same text written in two ways becomes the same text (which helps the dedupe).

**3. `filter`: drop poor rows (`curator_text_filter`).** Three of Curator's filters, all applied to each row: `WordCountFilter` (at least 50 words), `RepeatedLinesFilter` (not mostly repeated lines) and `UrlsFilter` (not mostly links). The item's **Fields** show how many rows each filter dropped.

**4. `dedupe`: drop exact copies (`curator_text_exact_dedup`).** An aggregate: it waits for every file, so a row is also removed when its copy is in **another** file.

**5. `pretrain`: the final rows (`reshape_records`).** Keeps only `id` and `text` and writes Parquet. Its **Checks** tab says what a good result is (see below), and its **Output** tab exports it as the dataset `training-pretrain`.

**6. `to_chat`: text into chat messages (inline logic).** The samples write conversations in two ways, and the step reads both:

```
<extra_id_1>User                        input: What is 2 + 2?  output: 4
What is 2 + 2?
<extra_id_1>Assistant
4
```

Each becomes `messages: [{"role": "user", …}, {"role": "assistant", …}]`. A row without both a user and an assistant message is left out (its count is in the item's `dropped` field). Exported as `training-sft`.

**7. `publish_pretrain` / `publish_sft`: copy the files (`publish_files`).** For people and tools that want plain files in warm storage.

### The quality checks

| Step | Check | Severity | Why |
|---|---|---|---|
| `pretrain` | `min_rows` 500 | error | an almost empty result means something upstream broke |
| `pretrain` | `not_null` text, `unique` text | error | empty rows and copies harm training |
| `pretrain` | `text_length` 200 – 200 000 characters | error | very short rows teach little; very long ones are usually junk |
| `pretrain` | `max_pii` 8 % | warn | emails, phone and card numbers in the text |
| `pretrain` | `max_drop_ratio` 30 % | warn | far fewer rows than the last published run |
| `to_chat` | `min_rows` 100, `chat_format` messages | error | every row must be a valid conversation |
| `to_chat` | `max_pii` 8 % | warn | personal data in the messages |

A failed **error** check fails the run: **no new version** of the exported dataset is made, and trainers keep using the last good one. A failed **warn** check does not stop the run: it shows on the run page and sends a notification (and to the dataset's owners). See *Quality checks* in [Building flows](/docs/building-flows).

### Versions

Every successful run adds **one version** to each exported dataset (`training-pretrain` v1, v2, …). A version lists exactly the files of that run, with their checksums, and never changes afterwards. So:

- a model can always be traced to the exact data it was trained on (write the version number down with the model);
- a new run never changes what an earlier training used;
- unchanged parts are not computed again: on a second run the cached steps are **reused**, and a version can point to files written by an earlier run. Always take the file list from the version, not from a folder.

What the test showed (two runs): 1 739 web rows → 1 540 after the filters (66 too short, 132 with many repeated lines, 1 mostly links) and no exact copies left for the dedupe, all checks passed (3.2 % of rows with personal data: a warning level, not a failure); 2 000 conversations, none dropped. The second run reused every step and made v2 of both exported datasets.

### How a trainer finds the latest version

| From | How |
|---|---|
| another flow | the `asset_items` operator with `asset: training-sft` (`version: latest` is the default, or a fixed number) |
| a script | `GET /api/v1/assets/training-sft/versions/latest/items?limit=1000` (with a sign-in token): the version number and each file's `output_uri` and checksum |
| a person | **Data catalog → Datasets** → `training-sft` (kind *Exported*), **Versions** tab: the versions, the run each came from and its files |
| plain files | `warm:/training/sft/<run id>/` of the run the version came from |

To start training automatically, tick **When this dataset gets a new version** in the training flow's settings (Flow settings → Triggers) with `training-sft`: it runs each time a new version appears.

### Variations

| You want | Change |
|---|---|
| your own text | point `web_text` (`list_files`) at your files, or read rows with `datasource_read` |
| stricter filtering | more filters on `filter` (see `curator_text_filter` below), or higher `min_words` |
| near-copies removed too | not built in: only exact copies are found |
| the files outside IDCP | replace `publish_files` with `datasource_upload` to a file data source |
| a new version only when the data changed | compare the version's checksums with the previous version's before training |

## At a glance: sources

| Operator | What it does | Parameters |
|---|---|---|
| [`asset_items`](/operators/asset_items) | Read an exported dataset - the items of one of its versions (latest by default), exported by another flow. | `asset`, `version`, `page_size` |
| [`datasource_files`](/operators/datasource_files) | List files in a file data source at any depth (one item per file, read lazily by the workers). | `datasource`, `path`, `include`, `exclude`, `strip_ext` |
| [`datasource_read`](/operators/datasource_read) | Read rows from any data source (database, warehouse, search index, topic, API, files as tables). One item per partition. | `datasource`, `target`, `query`, `filter`, `columns`, `page_size`, `watermark_field`, `incremental`, `partition_by`, `format`, `include`, `max_items`, `max_pages`, `options`, `_since` (set by the platform) |
| [`list_files`](/operators/list_files) | List files under a storage prefix at any depth (one item per file; key = relative path). | `backend`, `prefix`, `include`, `exclude`, `strip_ext` |
| [`topic_tasks`](/operators/topic_tasks) | List the tasks of `topic_classify`: each Parquet file in runs of whole row groups of about `target_rows` rows. | `backend`, `prefix`, `include`, `exclude`, `target_rows`, `threads` |

## At a glance: map (one item in, one out)

| Operator | What it does | Parameters |
|---|---|---|
| [`chunk_score`](/operators/chunk_score) | *Example (custom).* Score the OCR quality of each chunk (0..1) from word shapes. | — |
| [`clean_text`](/operators/clean_text) | Normalise text: Unicode form, whitespace, control characters, case. | `unicode_form`, `collapse_spaces`, `max_blank_lines`, `strip_control`, `lowercase`, `ext` |
| [`convert_records`](/operators/convert_records) | Convert a table between CSV, JSON, JSON Lines and Parquet. | `format` |
| [`curator_text_add_id`](/operators/curator_text_add_id) | A stable ID for every row of a table. | `id_field`, `prefix`, `overwrite`, `format` |
| [`curator_text_filter`](/operators/curator_text_filter) | Keep or drop rows with NeMo Curator's text filters (35 in Curator 1.5.0). | `filters`, `text_field`, `mode`, `add_scores`, `format` |
| [`curator_text_join`](/operators/curator_text_join) | Join the parts made by `curator_text_split` back into one row per document. | `document_id_field`, `separator`, `text_field`, `segment_id_field`, `format` |
| [`curator_text_modify`](/operators/curator_text_modify) | Rewrite each row's text with NeMo Curator's modifiers. | `modifiers`, `text_field`, `output_field`, `format` |
| [`text_classify`](/operators/text_classify) | *GPU.* Add a classifier's label and score for a text field to each row (Hugging Face model). | `field`, `model`, `label_field`, `score_field`, `scores_field`, `max_length`, `batch_size`, `device`, `format` |
| [`topic_classify`](/operators/topic_classify) | *GPU.* The topic of every row of a task from `topic_tasks` (top 2 of 24, WebOrganizer/TopicClassifier-NoURL): the topic_classify program on Ray. | `model`, `text_col`, `keep_cols`, `max_len`, `token_budget`, `tok_workers`, … |
| [`text_embed`](/operators/text_embed) | *GPU.* Add an embedding vector of a text field to each row (sentence-transformers model). | `field`, `model`, `output_field`, `normalize`, `batch_size`, `device`, `format` |
| [`curator_text_split`](/operators/curator_text_split) | Cut each row's text into parts (rows), e.g. paragraphs. | `separator`, `text_field`, `segment_id_field`, `format` |
| [`derive_fields`](/operators/derive_fields) | Add fields from templates, e.g. {full_name: '{first} {last}'}. | `fields`, `types`, `format` |
| [`file_info`](/operators/file_info) | Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record. | `records`, `summarize_fields`, `preview_chars`, `record_link` |
| [`filter_records`](/operators/filter_records) | Keep the rows matching a condition, e.g. amount > 100 and status == 'paid'. | `where`, `keep`, `format` |
| [`fix_ocr`](/operators/fix_ocr) | *Example (custom).* Correct common OCR errors in a chunk's text. | `dictionary` |
| [`flatten_records`](/operators/flatten_records) | Flatten nested objects into a.b columns; explode list fields into rows. | `explode`, `separator`, `format` |
| [`http_request`](/operators/http_request) | Call an HTTP API for every item: the item's values in the URL, query and body; retries, a rate limit, requests at once; the answer added to the item. | `url`, `method`, `query`, `headers`, `body`, `body_field`, `body_template`, `response_field`, `output`, `out_field`, `fail_on_status`, `retries`, `backoff_s`, `rate_per_s`, `concurrency`, `timeout_s`, `verify_tls` |
| [`join_records`](/operators/join_records) | Join each row with the matching rows of another step's table (the step's lookup, match all): inner or left join. | `on`, `left_on`, `right_on`, `how`, `columns`, `suffix`, `format` |
| [`mask_fields`](/operators/mask_fields) | Hide personal data: hash, redact or keep the last 4 characters. | `fields`, `method`, `salt`, `format` |
| [`pdf_text`](/operators/pdf_text) | *Example (custom).* Extract the text layer of a PDF as Markdown, one section per page. | `page_marker` |
| [`records_to_files`](/operators/records_to_files) | Write every record of a table as its own file (e.g. Markdown), in a folder named after the table file. | `name_template`, `body_field`, `ext`, `front_matter` |
| [`reshape_records`](/operators/reshape_records) | Select, drop, rename and cast fields; fill defaults. | `select`, `drop`, `rename`, `cast`, `defaults`, `format` |
| [`sample_records`](/operators/sample_records) | Take a repeatable random sample of rows (a count or a fraction). | `rows`, `fraction`, `seed`, `format` |
| [`sort_records`](/operators/sort_records) | Sort rows by one or more fields. | `by`, `descending`, `limit`, `format` |
| [`stage`](/operators/stage) | Copy files from cold storage into the run's warm work area (same relative path). | — |
| [`validate_records`](/operators/validate_records) | Check rows against rules (required, types, ranges, allowed values, patterns). | `required`, `types`, `ranges`, `allowed`, `patterns`, `on_invalid`, `format` |

## At a glance: split (one item into many)

| Operator | What it does | Parameters |
|---|---|---|
| [`expand_list`](/operators/expand_list) | Turn a list file (JSON, JSONL or CSV of paths) into one item per entry. | `backend`, `strip_ext` |
| [`md_chunker`](/operators/md_chunker) | *Example (custom).* Split Markdown into chunks of about `max_chars` characters, on paragraph boundaries. | `max_chars` |
| [`rows_to_items`](/operators/rows_to_items) | Make one item per row (as JSON), e.g. one request per customer. | `key_field` |
| [`split_records`](/operators/split_records) | Split a table into items: chunks of N rows, or one item per value of a field. | `rows_per_item`, `by`, `format` |
| [`split_parquet`](/operators/split_parquet) | Split large Parquet files into smaller Parquet files, so the cluster shares the work. After `parquet_plan`: numbered as one table. | `target_mb`, `rows_per_piece`, `compression`, `keep_small` |
| [`parquet_plan`](/operators/parquet_plan) (source) | List Parquet files with a split plan from their footers, for `split_parquet` to number the pieces as one table. | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `rows_per_piece`, `threads` |
| [`parquet_slices`](/operators/parquet_slices) (source) | Virtual split: one item per run of whole row groups of about `target_mb`. Nothing is copied. | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `threads` |
| [`unzip_files`](/operators/unzip_files) | Unpack .zip archives: one item per file inside. | `include`, `max_mb`, `strip_ext` |

## At a glance: merge (children back into one)

| Operator | What it does | Parameters |
|---|---|---|
| [`merge_json`](/operators/merge_json) | Collect the children of one parent into one JSON list, in order. | — |
| [`merge_text`](/operators/merge_text) | Join the children of one parent into one text file, in order (e.g. chunks -> document). | `field`, `separator`, `ext` |

## At a glance: aggregate (all items, or one group, into one)

| Operator | What it does | Parameters | Parallel |
|---|---|---|---|
| [`aggregate_records`](/operators/aggregate_records) | Group rows by fields and compute totals (count, sum, avg, min, max, distinct). Any size: runs in parallel slices. | `by`, `metrics`, `format` | yes |
| [`chunk_threshold`](/operators/chunk_threshold) | *Example (custom).* A quality threshold: the average of the top N chunk scores, per document or for all. | `field`, `top_n`, `factor` |  |
| [`combine_records`](/operators/combine_records) | Union the rows of all items into one table (optionally sorted). Any size: runs in parallel slices. | `sort_by`, `descending`, `source_field`, `format` | yes |
| [`concat_text`](/operators/concat_text) | Join the text of all items into one file, in key order. Any size: runs in parallel slices. | `separator`, `header`, `field`, `ext` | yes |
| [`curator_text_exact_dedup`](/operators/curator_text_exact_dedup) | Remove rows whose text is exactly the same as another row's, across all items. | `text_field`, `keep`, `add_hash`, `format` | yes |
| [`dedupe_records`](/operators/dedupe_records) | Remove duplicate rows across all items (by key fields or whole rows). Any size: runs in parallel slices. | `by`, `keep`, `keep_empty`, `format` | yes |
| [`semantic_dedup`](/operators/semantic_dedup) | *GPU.* Remove (or mark) near-duplicate rows across all items by the cosine similarity of their vectors. | `field`, `threshold`, `action`, `duplicate_field`, `similarity_field`, `drop_vectors`, `block_rows`, `device`, `format` | slices gather, one task compares |
| [`summarize_items`](/operators/summarize_items) | One summary of the items: count, total size, and the totals of their numeric fields. Runs in parallel slices. | `fields` | yes |
| [`zip_files`](/operators/zip_files) | Bundle all items into one .zip (paths = item keys). Streamed: files of any size. | `max_mb` |  |

## At a glance: sinks (write outside the run)

| Operator | What it does | Parameters |
|---|---|---|
| [`datasource_upload`](/operators/datasource_upload) | Upload each input file to a file data source (S3, SFTP, SMB, WebDAV, Hugging Face, ...). | `datasource`, `path`, `run_folder`, `ext` |
| [`datasource_write`](/operators/datasource_write) | Write rows to any data source: insert or upsert by key (databases, indexes, vector stores), publish (topics, queues), files. | `datasource`, `target`, `mode`, `key`, `row_number_field`, `item_field`, `batch`, `create_if_missing`, `vector_field`, `format`, `options` |
| [`publish_files`](/operators/publish_files) | Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder). | `backend`, `path`, `ext`, `layout` |

## Every standard operator: parameters

All parameters of every standard operator, with their defaults, grouped by shape (the `curator_text_*` operators have their own section below, the example operators theirs at the end). Set them on the step's **Params** tab; anything can also be a run parameter (`${params.name}`). Each entry says what the operator reads and writes, then gives an example and what to watch out for.

### Source operators

#### asset_items

Read an exported dataset - the items of one of its versions (latest by default), exported by another flow. *(source: makes the items)*

| Parameter | Default | Meaning |
|---|---|---|
| `asset` |  | Exported dataset name. |
| `version` | `latest` | Version number or 'latest'. |
| `page_size` | `2000` | Items per listing page. |

Each item keeps the producer's key, file, meta and checksum; the checksum is the fingerprint, so unchanged items are reused on the next run. The pages are listed in parallel.

- **Example:** `asset: training-sft` (always the newest version), or `asset: scans-md`, `version: 3` (fixed).
- **Watch out:** `latest` follows the producer: a new version changes what your flow reads. Pin a number when results must be repeatable. The run is recorded as a reader of that version (see [Lineage](/docs/lineage)).

#### datasource_files

List files in a file data source at any depth (one item per file, read lazily by the workers). *(source)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `path` |  | Folder inside the data source. |
| `include` | `['**/*']` | Glob patterns to include (** = any depth). |
| `exclude` | `[]` | Glob patterns to exclude. |
| `strip_ext` | `true` | Drop the file extension from item keys. |

The key is the path relative to `path`; each item's meta holds `size`, `ext` and `name`. Nothing is downloaded while listing: each worker reads its file when it needs it.

- **Example:** `datasource: lake-s3`, `path: exports/2026`, `include: ["**/*.pdf"]`.
- **Watch out:** the data source must hold files (S3, GCS, Azure Blob, SFTP, SMB, WebDAV, HDFS, Hugging Face, …). For rows of a table, use `datasource_read`.

#### datasource_read

Read rows from any data source (database, warehouse, search index, topic, API, files as tables). One item per partition. *(source)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `target` |  | Table / collection / index / topic / endpoint / folder (depends on the connector). |
| `query` |  | Optional query: SQL, filter JSON, Cypher, SOQL, ... (depends on the connector). |
| `filter` |  | Optional extra condition (SQL WHERE text, filter JSON, ...). |
| `columns` | `[]` | Only these columns/fields (empty: all). |
| `page_size` | `1000` | Rows per item. |
| `watermark_field` |  | Column such as updated_at: the next run reads only newer rows. |
| `incremental` | `false` | Continue from the last run without a watermark column (Kafka offsets, mail UIDs). |
| `partition_by` |  | Numeric column to split ranges on (databases; default: the integer primary key). |
| `format` | `auto` | Files as tables: auto, parquet, csv, tsv, jsonl, json, xlsx. |
| `include` | `[]` | Files as tables: glob patterns of files to read. |
| `max_items` | `0` | Queues: stop after this many messages (0 = until empty). |
| `max_pages` | `0` | APIs: stop after this many pages (0 = all). |
| `options` | `{}` | Connector-specific extras (JSON). |
| `_since` | `null` | Set by the platform: the last run's watermark. Do not set it yourself. |

What each parameter means per kind of system, with examples: *datasource_read: rows from a data source* above. Item keys: `part-000000`, … for database pages; `<file>/rg-0000` for each row group of a Parquet file; `p000/<offset>` for topic partitions; `page-000000` for APIs.

- **Watch out:** a data source that offers neither rows nor pages fails with *… cannot be read as rows; use datasource_files for files*. Empty parameters are not sent to the connector, so `filter: ""` means no filter.

#### list_files

List files under a storage prefix at any depth (one item per file; key = relative path). *(source)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend` | `cold` | Storage backend name. |
| `prefix` |  | Folder inside the backend, e.g. scans/. |
| `include` | `['**/*']` | Glob patterns to include (** = any depth). |
| `exclude` | `[]` | Glob patterns to exclude. |
| `strip_ext` | `true` | Drop the file extension from item keys. |

Each top-level sub-folder is listed in parallel. Each item's meta holds `size`, `ext` and `name`; the fingerprint lets later runs reuse unchanged files.

- **Example:** `backend: cold`, `prefix: scans/`, `include: ["**/*.pdf"]`, `exclude: ["**/draft/**"]`.
- **Watch out:** patterns match the path **below** `prefix` (`2024/a.pdf`, not `scans/2024/a.pdf`). See the note on `strip_ext` under *Files* above.

### Map operators

#### clean_text

Normalise text: Unicode form, whitespace, control characters, case. *(reads `text`, writes `.txt` or `ext`)*

| Parameter | Default | Meaning |
|---|---|---|
| `unicode_form` | `NFKC` | Unicode normalisation (empty: none). One of: `NFKC`, `NFC`, ``. |
| `collapse_spaces` | `true` | Runs of spaces and tabs become one space. |
| `max_blank_lines` | `1` | Keep at most this many blank lines in a row (-1: keep all). |
| `strip_control` | `true` | Remove control characters. |
| `lowercase` | `false` | Lower-case everything. |
| `ext` | `.txt` | Output extension. |

In this order: Unicode normalisation; line endings become `\n`; control characters are removed (tabs and newlines stay); runs of spaces, tabs and non-breaking spaces become one space and each line is trimmed; blank lines are limited; lower case. The result is trimmed and ends with one newline.

- **Example:** `max_blank_lines: 0` removes every blank line; `ext: .md` keeps Markdown files `.md`.
- **Watch out:** one input file is one text (UTF-8). For a text column in a table, use `curator_text_modify`. `NFKC` also rewrites some characters (`²` → `2`, `ﬁ` → `fi`); choose `NFC` to keep them.

#### convert_records

Convert a table between CSV, JSON, JSON Lines and Parquet. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `format` | `parquet` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

- **Example:** CSV files to Parquet: `list_files` (`include: ["**/*.csv"]`) → `convert_records` (default `parquet`).
- **Watch out:** the default is **Parquet**, not JSON Lines. CSV values are text, so a CSV turned into Parquet has text columns; add `reshape_records` with `cast` first for numbers.

#### derive_fields

Add fields from templates, e.g. {full_name: '{first} {last}'}. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `fields` | `{}` | {new_field: template}; {name} inserts a field, plain text is a constant. |
| `types` | `{}` | Optional {new_field: type} to cast the result. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

A template is text with field names in braces. A missing field gives empty text. A nested field `customer.name` is written `{customer_name}` (dots become underscores). A value that is not text (a number, `true`) is stored as it is, the same in every row. The result is text unless `types` casts it (`int`, `float`, `str`, `bool`, `date`, `datetime`, `json`).

- **Example:** `fields: {"label": "{category}-{id}", "source": "crm"}` gives `label: books-1` and `source: crm` on every row.
- **Watch out:** `{customer.name}` fails the item (its error says how to write it): write `{customer_name}`. For literal braces write `{{` and `}}`. Templates only join text: no arithmetic (use an inline step for that).

#### file_info

Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record. *(reads `file`, writes `.json`)*

| Parameter | Default | Meaning |
|---|---|---|
| `records` | `false` | Tables: also list every record with its fields. |
| `summarize_fields` | `['text']` | Long fields stored as {chars, preview} in the record list. |
| `preview_chars` | `200` | Characters kept of a summarised field. |
| `record_link` |  | Optional path per record, e.g. {run_root}/to_md/{key}/{id}.md ({index}, {key}, {run_root}, any field). |

The output holds `key`, `name`, `uri`, `size`, `sha256`, `mime`, `ext`, `is_text`, `lines` (text files) and, for Parquet, `table` (rows, row groups, columns, compression, schema: read from the footer only). The type comes from the first bytes (PDF, PNG, JPEG, GIF, ZIP, Parquet, gzip, TIFF, WebP), else from the extension. The file is read once, streamed. Fields: `size`, `mime`, `is_text`, `lines`, … (with `records: true`: `size` and `records`).

- **Example:** a catalogue of a Parquet table with a link to each record's Markdown file: `records: true`, `record_link: "{run_root}/to_md/{key}/{id}.md"`.
- **Watch out:** `records: true` writes every record into one JSON file: fine for thousands of rows, heavy for millions.

#### filter_records

Keep the rows matching a condition, e.g. amount > 100 and status == 'paid'. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `where` |  | Condition: field < value, joined with and / or; also in [..], contains. |
| `keep` | `true` | Keep matching rows (off: drop them). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

How to write `where`:

| Part | Written | Example |
|---|---|---|
| comparison | `<` `<=` `>` `>=` `==` `!=` | `amount >= 100` |
| list | `in [...]`, `not in [...]` | `status in ['paid', 'sent']` |
| text | `contains` | `title contains 'report'` |
| combine | `and`, `or` (`and` binds first; no brackets) | `a > 1 and b == 2 or c == 3` = (a and b) or c |
| values | numbers, `'text'`, `true`/`false`, `null`, `params.name` (a run parameter) | `amount > params.min` |
| fields | a name, or `a.b` for nested | `customer.tier == 'gold'` |

A missing or null field makes a comparison false (except `==` / `!=`: `email == null`). Text from CSV is compared as a number when the value is a number. Item fields: `rows` (kept) and `dropped`.

- **Example:** `where: amount >= 100 and status == 'paid'`; with `keep: false` the same condition removes those rows.
- **Watch out:** an empty `where` fails the item (*set `where`*). A run parameter read with `params.min` works too: run parameters are part of the cache key, so changing it recomputes the step. `where: amount >= ${params.min}` does the same and shows the value in the step.

#### flatten_records

Flatten nested objects into a.b columns; explode list fields into rows. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `explode` | `[]` | List fields to explode: one row per element. |
| `separator` | `.` | Joins nested names. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

First the `explode` fields, in order, then the flattening. An empty list or a value that is not a list leaves the row as it is.

- **Example:** `{"id": 1, "customer": {"user": "jsmith"}, "lines": [{"sku": "a"}, {"sku": "b"}]}` with `explode: ["lines"]` gives two rows: `{"id": 1, "customer.user": "jsmith", "lines.sku": "a"}` and the same with `"b"`.
- **Watch out:** exploding two list fields gives every combination (3 × 4 elements = 12 rows). Lists you do not explode stay lists. Use `separator: "_"` when a later tool dislikes dots in column names.

#### http_request

Call an HTTP API for every item: the item's values in the URL, query and body; retries, a rate limit, requests at once; the answer added to the item. *(reads `json`, writes `.json`; never cached; version 2.0.1)*

| Parameter | Default | Meaning |
|---|---|---|
| `url` |  | The address; `{field}` inserts an item value (URL-encoded; `a.b` for a nested one), `{idcp_api}` the IDCP API as the workers reach it. |
| `method` | `GET` | HTTP method. One of: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. |
| `query` | `{}` | Query parameters, `{name: value}`; values may hold `{field}`. |
| `headers` | `{}` | Extra headers, `{name: value}`; `{secret:NAME}` inserts a platform secret, `{field}` an item value. |
| `body` | `item` | What POST/PUT/PATCH send: the whole item, one field of it, a template, or nothing. One of: `item`, `field`, `template`, `none`. |
| `body_field` |  | The field sent when `body` = `field`. |
| `body_template` | `{}` | The JSON sent when `body` = `template`; `"{field}"` alone puts the value as it is (a number stays a number), inside a longer text it is inserted as text. |
| `response_field` |  | Keep only this part of a JSON answer (dotted path, e.g. `data.score` or `choices.0.message.content`; empty: all of it). |
| `output` | `merge` | `merge`: the item with the answer added in `out_field`; `response`: only `{status, url, response}`. One of: `merge`, `response`. |
| `out_field` | `response` | The field the answer goes into (`output` = `merge`). |
| `fail_on_status` | `true` | Fail the item on HTTP 4xx/5xx or no answer (after the retries); off: the item keeps `status` and `error`. |
| `retries` | `3` | Tries more on no answer, HTTP 429 and 5xx (waiting `backoff_s`, doubled each time; `Retry-After` is followed). |
| `backoff_s` | `1.0` | Seconds before the first retry. |
| `rate_per_s` | `0.0` | At most this many requests per second from each worker (0: no limit). |
| `concurrency` | `4` | Requests at once in each worker (the items of a batch go in parallel). |
| `timeout_s` | `30` | Seconds before one request gives up. |
| `verify_tls` | `true` | Check the server's HTTPS certificate (off only for a company server with its own certificate). |

Each item is one request; make one item per row first with `rows_to_items`.

**Values from the item.** `{field}` works in `url`, `query`, `headers` and `body_template`. A dotted name reads a nested value (`customer.id`) or a list position (`lines.0.sku`). A missing field gives empty text; an object or a list is inserted as JSON text. In `url` the value is URL-encoded; `query` values are encoded when they are added to the URL (after a `?`, or with `&` when the URL already has one). `{secret:NAME}` inserts a platform secret, `{idcp_api}` the address of the IDCP API as the workers reach it (empty when the workers were not given one). A secret is sent, but never shown: in the step's log, in an item's error and in the `url` of `output: response` it appears as `***`.

**When one item of a batch fails**, the platform asks for each item of the batch again, one by one. The requests that worked are not sent again: their answers are kept from the batch. Only the failed item's request is sent again.

**The body** is sent only by POST, PUT and PATCH (GET and DELETE never send one):

| `body` | Sends |
|---|---|
| `item` | the whole item, as JSON |
| `field` | the value of `body_field` (a dotted name works too) |
| `template` | `body_template` with the item's values filled in. A text that is exactly `"{field}"` becomes the value itself (a number stays a number, a list stays a list, a missing field becomes `null`); a longer text such as `"Summarise: {text}"` gets the value as text |
| `none` | no body |

A body that is text is sent as `text/plain; charset=utf-8`, anything else as JSON (`application/json`), unless `headers` sets `Content-Type`.

**The answer** is read as JSON when the server says so (`Content-Type`) or when it starts with `{` or `[`; otherwise it is kept as text. `response_field` keeps one part of a JSON answer (a path that is not there gives `null`); a text answer is kept whole.

| `output` | The item's output |
|---|---|
| `merge` (default) | the item's own fields, plus `out_field` (the answer) and `status` (the HTTP status). A field of the item with the same name is replaced |
| `response` | `{"status": 200, "url": "…", "response": …}`, as in version 1.0.0 (`url` is the address that was called) |

When a request failed and the item was kept (`fail_on_status: false`), the output also has `error`, e.g. `HTTP 404` or `no answer: timed out`; `status` is `0` when no answer came. `status` becomes an item field, so a later step can use `when: status < 400`.

**Retries.** No answer (no connection, a timeout), HTTP 429 and 5xx are tried again, up to `retries` more times: first after `backoff_s` seconds, then twice as long each time. When the server sends `Retry-After` in seconds, that wait is used instead (at most 300 seconds). Other answers (2xx, 3xx, 4xx except 429) are not retried. Each retry writes a line to the step's log.

**Speed.** The platform hands a worker the step's **batch size** of items at once (8 by default); `concurrency` of them are sent at the same time. `rate_per_s` spaces the requests of one worker; with several workers on the step, the total is up to `rate_per_s` times the number of workers.

- **Example: a lookup.** `url: https://api.example.com/v1/customers/{id}`, `headers: {"Authorization": "Bearer {secret:CRM_TOKEN}"}`, `response_field: data`, `out_field: customer`: every item gets a `customer` field.
- **Example: a model server.** `method: POST`, `url: https://llm.example.com/v1/chat/completions`, `body: template`, `body_template: {"model": "my-model", "messages": [{"role": "user", "content": "{text}"}]}`, `response_field: choices.0.message.content`, `out_field: answer`, `rate_per_s: 5`.
- **Watch out:**
  - **From 1.0.0:** the default output is now `merge`. A flow that read `response` and `status` still finds them; one that needs `url` sets `output: response`.
  - **One failing item repeats the others.** When one item of a batch fails (with `fail_on_status: true`), the platform runs the batch's items again one at a time to find the failing one, so the requests of the other items are sent a second time. For an API where a repeated call does harm (an order, a payment), set the step's **batch size** to 1, or `fail_on_status: false` and filter later.
  - The step is never cached: every run calls the API again.
  - Put tokens in `headers` as `{secret:NAME}`, not in `url`: the URL is written to the log on a retry, into the error message, and into the output with `output: response`.
  - The whole answer is held in memory: this is for API answers, not for downloading big files.

#### join_records

Join each row with the matching rows of another step's table (the step's lookup, match all): inner or left join. *(reads any table, writes the input's format, or `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `on` |  | The field both tables share (or set `left_on` and `right_on`). |
| `left_on` |  | The field of this step's rows (empty: `on`). |
| `right_on` |  | The field of the lookup table's rows (empty: `on`). |
| `how` | `inner` | `inner`: only rows with a match; `left`: every row, empty right fields when none. One of: `inner`, `left`. |
| `columns` | `[]` | The lookup table's fields to add (empty: all but its key). |
| `suffix` | `_right` | Added to a lookup field whose name the row already has. |
| `format` | `same` | Output format (`same`: the input's; database rows: `jsonl`). One of: `same`, `jsonl`, `json`, `csv`, `parquet`. |

The step's **input** is the left table (one item at a time, streamed); the **right** table is the step's lookup: on the **Inputs** tab choose the step that holds it as **Lookup**, with **Match: all**. Every worker reads the right table once and keeps it in memory, indexed by the join field, then joins every item with it (a *broadcast join*). Keys are compared as text, so `17` and `"17"` match. Item fields: `rows` (written), `matched` and `unmatched` (left rows with and without a match).

- **Example** (the bundled flow `example-lookup-join`): orders → `join_records` with `lookup: {step: customers, match: all}`, `on: customer`, `how: left`, `columns: [name, segment, discount, industry]`: every order row gets its customer's name, segment, discount and industry.

  ```yaml
  join:
    operator: join_records
    inputs: [orders]
    lookup: {step: customers, match: all}
    params: {on: customer, how: left, columns: [name, segment, discount, industry]}
  ```
- **Watch out:** a key with several right rows gives one output row per match (as in SQL). The right table must fit in memory: at most 500,000 rows and 200 MB, else the step fails with *too large for match all*. Any change in the right table computes every item again (it is part of every item's cache key). Without a match-all lookup the item fails with *needs the table to join with*.

#### mask_fields

Hide personal data: hash, redact or keep the last 4 characters. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `fields` | `[]` | Fields to mask. |
| `method` | `hash` | hash (sha256, same input = same output), redact, or last4. One of: `hash`, `redact`, `last4`. |
| `salt` |  | Added before hashing. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

| `method` | `ACC-0020931774` becomes |
|---|---|
| `hash` | 64 hexadecimal characters (SHA-256 of salt + value) |
| `redact` | `***` |
| `last4` | `**********1774` (stars, then the last 4 characters) |

Empty and null values stay as they are. Values become text.

- **Example:** `fields: ["email", "phone"]`, `method: hash`, `salt: "${params.salt}"`. The same value always gives the same hash, so tables can still be joined on it.
- **Watch out:** only **top-level** fields, by exact name. Hashing without a salt can be undone by trying likely values (phone numbers, short IDs); the salt is visible to everyone who can open the flow. `last4` keeps the length visible.

#### records_to_files

Write every record of a table as its own file (e.g. Markdown), in a folder named after the table file. *(reads `file`, writes `.json`: an index of the files)*

| Parameter | Default | Meaning |
|---|---|---|
| `name_template` | `{id}` | File name from record fields, e.g. {id} or {category}-{index}. |
| `body_field` | `text` | Field holding the file's content. |
| `ext` | `.md` | Extension of the files. |
| `front_matter` | `true` | Put the record's other fields at the top (--- key: value ---). |

The files go to `<run root>/<step>/<table key>/<name><ext>`. In the name, `{index}` is the record's position; characters other than letters, digits, `.`, `-` and `_` become `_`; an empty name becomes `record-000017`. A record whose `body_field` is not text (e.g. chat `messages`) is written as a JSON block. The step's output lists the files: `{"folder", "files", "bytes", "list"}`.

- **Example:** a Parquet file `docs/part-0001` with columns `id`, `title`, `text` gives `…/docs/part-0001/<id>.md`, each starting with `title: "…"` between `---` lines.
- **Watch out:** two records with the same name overwrite each other: make the name unique (`{id}`, or add `{index}`). Nested fields cannot be used in names. The files are written by the operator, so later steps do not see them as items; `file_info` with `record_link` can point to them.

#### reshape_records

Select, drop, rename and cast fields; fill defaults. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `select` | `[]` | Fields to keep, in order (empty: all). |
| `drop` | `[]` | Fields to remove. |
| `rename` | `{}` | {old: new}. |
| `cast` | `{}` | {field: int / float / str / bool / date / datetime / json}. |
| `defaults` | `{}` | {field: value} for missing or empty fields. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

The steps run in this order: **select → drop → defaults → cast → rename**. So `drop`, `defaults` and `cast` use the **old** names.

| Cast | Gives |
|---|---|
| `int` | a whole number (`"3.7"` → 3: cut, not rounded) |
| `float` | a number |
| `str` | text (lists and objects as JSON text) |
| `bool` | `true` for `1`, `true`, `yes`, `y`, `t` (any case), else `false` |
| `date`, `datetime` | ISO text: `2026-01-31`, `2026-01-31T08:00:00+00:00` |
| `json` | an object or list parsed from JSON text |

Empty values stay empty (null). A value that cannot be cast fails the item (*field 'amount': cannot cast 'abc' to float*).

- **Example:** `select: [id, amount, email]`, `rename: {email: mail}`, `cast: {id: int, amount: float}`, `defaults: {email: unknown}`.
- **Watch out:** `select: ["customer.id"]` takes the nested value into a column named `customer.id`. To keep only some rows, use `filter_records`.

#### sample_records

Take a repeatable random sample of rows (a count or a fraction). *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `rows` | `100` | How many rows (used when fraction is 0). |
| `fraction` | `0.0` | Share of rows, e.g. 0.1. |
| `seed` | `42` | Same seed = same sample. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

The table is read twice (count, then pick), streamed. The rows keep their order. The same seed and the same item give the same sample; each item (file) gets its own sample.

- **Example:** `fraction: 0.1` keeps about 10 % of each file; `rows: 500` keeps 500 rows (all of them when the file has fewer).
- **Watch out:** the sample is **per item**: `rows: 100` on 50 files gives up to 5 000 rows. For one sample of everything, put `combine_records` first.

#### sort_records

Sort rows by one or more fields. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `by` | `[]` | Fields to sort by. |
| `descending` | `false` | Largest first. |
| `limit` | `0` | Keep only the first N rows (0: all). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Numbers, and text that looks like a number, sort as numbers, before other text. Empty values always go last, also with `descending` (since `sort_records` 1.0.1). With `limit`, only N rows are kept in memory; without it, large tables are sorted on the worker's disk.

- **Example:** the ten largest orders: `by: [amount]`, `descending: true`, `limit: 10`.
- **Watch out:** it sorts **within each item** (file). For one sorted table of all items, use `combine_records` with `sort_by`. `descending` applies to every field in `by`.

#### stage

Copy files from cold storage into the run's warm work area (same relative path). *(reads `file`, writes `same`)*

No parameters.

Each file is copied, streamed, to `<run root>/<step>/<key><ext>`. Use it when later steps read the same files several times and the source storage is slow.

- **Watch out:** it uses as much warm space as the files take.

#### validate_records

Check rows against rules (required, types, ranges, allowed values, patterns). *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `required` | `[]` | Fields that must be present and not empty. |
| `types` | `{}` | {field: int / float / str / bool / date / datetime}. |
| `ranges` | `{}` | {field: [min, max]} (null for an open end). |
| `allowed` | `{}` | {field: [allowed values]}. |
| `patterns` | `{}` | {field: regular expression}. |
| `on_invalid` | `fail` | fail the item, drop bad rows, or mark them (_errors field). One of: `fail`, `drop`, `mark`. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Empty values are only checked by `required`. `types` accepts what `reshape_records` can cast; `ranges` compare numbers; `allowed` compares exactly; `patterns` must match the **whole** value. With `fail`, the item fails with the count and the first bad row, e.g. *2 of 4 rows are invalid; first: row 3: amount: not float*. With `mark`, each bad row gets `_errors`, a list of messages, e.g. *amount: -2 is below the minimum 0*. Fields: `valid`, `invalid`.

- **Example:** `required: [id, email]`, `types: {amount: float}`, `ranges: {amount: [0, null]}`, `allowed: {status: [paid, open]}`, `patterns: {id: "[0-9]+"}`, `on_invalid: mark`.
- **Watch out:** CSV values are text: `allowed: {level: [1, 2]}` rejects the text `"1"`; write `["1", "2"]`. `bool` never fails (any text becomes true or false), and `int` accepts `3.7`.

### Split operators

#### expand_list

Turn a list file (JSON, JSONL or CSV of paths) into one item per entry. *(reads `text`, makes one child item per entry)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend` |  | Backend for relative paths in the list (empty: entries are full idfp:// URIs). |
| `strip_ext` | `true` | Drop the extension from derived keys. |

The list may be a JSON array (of paths, or of objects), JSON Lines of objects, or a CSV whose **first column** holds the paths. An object gives `uri` or `path`, optionally its own `key`; its other fields become the item's meta. Without a key, the key is the path without its extension. The files are not copied: each child points to its file.

- **Example:** a file `todo.json` holding `["scans/a.pdf", {"path": "scans/b.pdf", "key": "b", "lang": "en"}]` with `backend: cold`.
- **Watch out:** relative paths need `backend`. A CSV header row (`path`) would become an entry too: write the list without a header, or as JSON.

#### rows_to_items

Make one item per row (as JSON), e.g. one request per customer. *(reads any table, makes one child item per row, each a `.json` file)*

| Parameter | Default | Meaning |
|---|---|---|
| `key_field` |  | Field used as the item key (empty: row number). |

Child keys are `<table key>/<value of key_field>` (`/` in the value becomes `_`), or `<table key>/000017` without `key_field`. Each child is the row as a JSON object, so the next step reads it with `input_kind = "json"` (e.g. `http_request`).

- **Example:** a customer table → `rows_to_items` (`key_field: id`) → `http_request` (`url: …/customers/{id}`).
- **Watch out:** the values of `key_field` must be unique within a table: two rows with the same value get the same key. One item per row is right for thousands of rows; for millions, work on tables (`split_records`, the `*_records` operators).

#### split_records

Split a table into items: chunks of N rows, or one item per value of a field. *(reads any table, makes child items in `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `rows_per_item` | `1000` | Rows per chunk (when `by` is empty). |
| `by` |  | Field: one item per distinct value. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Chunks get the keys `<table key>/0000`, `/0001`, …; with `by`, `<table key>/<value>` (an empty value: `(empty)`). Each child's meta holds `rows`, `parent_key` and, with `by`, the value under the field's name. Streamed: one chunk is written at a time.

- **Example:** a 2-million-row file with `rows_per_item: 100000` gives 20 items that the next steps handle in parallel. `by: category` gives one file per category.
- **Watch out:** `by` splits **within each item**: the same category in two input files gives two items. To group across all items, use an aggregate step with **Group by** instead.

#### split_parquet

Split large Parquet files into smaller Parquet files (about `target_mb` each). *(reads Parquet `file`s, makes one child item per piece)*

| Parameter | Default | Meaning |
|---|---|---|
| `target_mb` | `256` | About how large each piece is, in MB (compressed, like the source file). The first piece is measured and the rest are sized from it, so this holds whatever `compression` you choose. After `parquet_plan`, that step's `target_mb` counts. |
| `rows_per_piece` | `0` | Fixed rows per piece instead of a size (`0`: worked out from `target_mb`). |
| `compression` | `same` | Compression of the pieces. `same`: the source file's (so the sizes match it, and nothing is compressed in another way). Or one of: `zstd`, `snappy`, `gzip`, `none`. |
| `keep_small` | `true` | A file already about the target size is passed on as it is, without a copy. Not after `parquet_plan`: there every piece gets its number. |

**Why:** one file is one item, and one item runs on one CPU. An 8 GB file split into 256 MB pieces becomes about 32
items, which every worker can take at the same time; a failure then redoes 256 MB, not 8 GB. Pieces get the keys
`<file key>/00000`, `/00001`, …; each child's meta holds `rows`, `part` and `parent_key`. The data is copied a batch
at a time with the same columns and types as the source, so the step is fast and needs little memory.

**Two ways to name the pieces**, chosen by the step before it:

| Before `split_parquet` | Piece names | Use it for |
|---|---|---|
| `list_files` | `<file key>/00000.parquet`, `/00001`, … (per file) | pieces only for later steps of the same run |
| `parquet_plan` | `part-000000.parquet`, `part-000001.parquet`, … across **all** files | a resized table you keep: one folder, numbered |

With `parquet_plan`, the numbers are decided **before** anything is split: `parquet_plan` reads only each file's footer
(a few KB) and works out how many pieces each file gives, so file 1 gets `part-000000` to `part-000039`, file 2
`part-000040` to …, and so on. Every file is then split at the same time on the cluster, and each piece is written
once, under its final name: no renaming, no second copy. A file that gives only one piece is copied under its number
(on the same storage: a hard link or a server-side copy, which moves no data).

- **Example:** `example-split-parquet`: `parquet_plan` → `split_parquet` with an **output folder** (step panel,
  **Output** tab): `cold:tables/resized/<run id>/part-000000.parquet`, … kept for later flows.
- **Example:** `list_files` (include `**/*.parquet`) → `split_parquet` → `curator_text_modify` → … Put it right after
  the listing, and only for big files: small files gain nothing.
- **Watch out:** the pieces are a second copy of the data. In the run's work area they are cleaned up with the run; in
  an output folder they are kept. A file written as one giant row group is split too, but reading that row group needs
  memory about its size. If a file changes between `parquet_plan` and the split, the step fails (the numbers would no
  longer fit): run again.
- **Big tables:** 40 TB in 256 MB pieces are about 160,000 items. The work is limited by how fast the storage reads and
  writes (40 TB at 1 GB/s is about 11 hours each way), not by the CPUs: use storage close to the workers.

#### parquet_plan

List Parquet files with a split plan for `split_parquet`. *(source: one item per file)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend`, `prefix` | `cold`, `""` | The folder (and its sub-folders) to list. |
| `include`, `exclude` | `**/*.parquet`, none | Which files, as glob patterns. |
| `target_mb` | `256` | About how large each piece is, in MB (compressed). |
| `rows_per_piece` | `0` | Fixed rows per piece instead of a size. |
| `threads` | `32` | Footers read at once. |

Files are taken in the order of their path, so the numbering is the same on every run. Each item's meta holds `rows`,
`row_groups` and `plan` (`per`: rows per piece, `first`: the number of its first piece, `parts`, `digits`). Its
fields `rows`, `pieces` and `first_piece` show on the run page. When a file is added in front of others, the numbers
after it move, so those files are split again.

#### parquet_slices

Virtual split: one item per run of whole **row groups** of about `target_mb`. *(source: one item per slice)*

Same parameters as `parquet_plan` (without `rows_per_piece`). A Parquet file is stored in **row groups** (blocks of
rows, often 64–512 MB), and a reader can read one row group without the rest. `parquet_slices` reads only the footers
and groups consecutive row groups into slices of about `target_mb`. **Nothing is copied**: each item points at the
original file, and its meta says which row groups (`slice: {uri, row_groups: [first, end]}`). Keys are numbered across
all files: `part-000000`, `part-000001`, …; meta also holds `rows`, `size` and `source_key` (the file).

The table operators (`filter_records`, `convert_records`, `derive_fields`, `text_classify`, `text_embed`, `split_parquet`, …) read **only the item's
row groups**. Their results are new files of their own, so the steps after them read those normally.

- **Example:** `example-parquet-slices`: `parquet_slices` → `filter_records`, every slice on its own, in parallel.
- **When:** use it when you keep only the **results** (scores, filtered rows), not resized files: it saves writing the
  whole table a second time. To keep resized files, use `parquet_plan` → `split_parquet`.
- **Watch out:** a slice is at least one row group. A file written as one giant row group gives one giant slice (the log
  warns about row groups larger than twice `target_mb`): split such files with `split_parquet` instead. File and text
  operators that read the whole file (`publish_files`, `file_info`, `clean_text`) see the whole file, not the slice.

#### unzip_files

Unpack .zip archives: one item per file inside. *(reads `file`, makes one child item per member)*

| Parameter | Default | Meaning |
|---|---|---|
| `include` | `['**/*']` | Glob patterns of members to keep. |
| `max_mb` | `4096` | Fail when the unpacked files add up to more than this. |
| `strip_ext` | `true` | Drop the extension from item keys. |

The members are written to the run's work area; child keys are `<archive key>/<path inside>`. Folders, absolute paths, paths with `..` and `__MACOSX/` entries are skipped.

- **Example:** `include: ["**/*.csv"]` keeps only the CSV files of each archive.
- **Watch out:** `max_mb` counts the **unpacked** size, to stop archives that expand hugely. The archive is downloaded to the worker first (zip needs a seekable file).

### Merge operators

Set the merge step's **Merge the children of** to the split step. The children arrive in their key order; children dropped on the way are simply missing.

#### merge_json

Collect the children of one parent into one JSON list, in order. *(reads `file`, writes `.json`)*

No parameters.

Each child's output is parsed as JSON; a child that is not JSON is added as text.

- **Example:** `md_chunker` → `chunk_score` → `merge_json`: one list of scored chunks per document.

#### merge_text

Join the children of one parent into one text file, in order (e.g. chunks -> document). *(reads `file`, writes `.md` or `ext`)*

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `text` | Field to take from JSON members. |
| `separator` | `\n\n` | Text placed between members. |
| `ext` | `.md` | Output extension. |

A child that is a JSON object gives its `field` (empty when missing); any other child is taken as text.

- **Example:** chunks corrected by `fix_ocr` → `merge_text`: the corrected document as one Markdown file.

### Aggregate operators

An aggregate waits until its input step is complete. With **Group by** set on the step, it runs once per value of that field and makes one output per group; otherwise one output for everything (key `all`).

#### aggregate_records

Group rows by fields and compute totals (count, sum, avg, min, max, distinct). Any size: runs in parallel slices. *(reads tables, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `by` | `[]` | Fields to group rows by (empty: one row of totals). |
| `metrics` | `{'rows': 'count'}` | {output: 'count' / 'sum:f' / 'avg:f' / 'min:f' / 'max:f' / 'distinct:f' / 'first:f' / 'last:f' / 'list:f'}. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

`metrics` maps an output column to a metric and a field (`metric:field`):

| Metric | Gives |
|---|---|
| `count` | the number of rows; `count:f` counts rows where `f` is not empty |
| `sum:f`, `avg:f` | total and average of the numbers in `f` (numeric text counts; other values are skipped) |
| `min:f`, `max:f` | smallest and largest value (numbers, else compared as text) |
| `distinct:f` | how many different values |
| `first:f`, `last:f` | the first and last non-empty value, in item and row order |
| `list:f` | every non-empty value, as a list |

The output has one row per group: the `by` fields, then the metrics. Field: `groups`.

- **Example:** `by: [category]`, `metrics: {"orders": "count", "revenue": "sum:amount", "average": "avg:amount", "customers": "distinct:customer"}`.
- **Watch out:** `list:f` keeps every value in memory: only for small groups. This operator groups **rows**; the step's **Group by** groups **items** (one output per item group). You can use both.

#### combine_records

Union the rows of all items into one table (optionally sorted). Any size: runs in parallel slices. *(reads tables, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `sort_by` | `[]` | Fields to sort by (empty: item order). |
| `descending` | `false` | Largest first. |
| `source_field` |  | Add a field holding each row's item key (empty: no). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Sorting follows the rules of `sort_records`; each slice is sorted on its worker, then the slices are merged. Fields: `rows`, `items`.

- **Example:** `sort_by: [order_id]`, `source_field: source_file`, `format: parquet` gives one Parquet file `all.parquet` of every page read.
- **Good to know:** items with different columns give one table with all the columns; a row without a column gets an empty value. Empty values go last also with `descending` (since `combine_records` 1.0.1).

#### concat_text

Join the text of all items into one file, in key order. Any size: runs in parallel slices. *(reads `file`, writes `.txt` or `ext`)*

| Parameter | Default | Meaning |
|---|---|---|
| `separator` | `\n\n` | Text placed between items. |
| `header` |  | Text before each item; {key} inserts the item key. |
| `field` | `text` | Field to take when an item is JSON. |
| `ext` | `.txt` | Output extension. |

An item that is a JSON object gives its `field`; any other item is taken as text (UTF-8). Streamed: the result may be larger than memory. Field: `items`.

- **Example:** all chapters into one book: `header: "## {key}\n\n"`, `ext: .md`.
- **Watch out:** the order is the item **key** order (text order: `ch10` comes before `ch2`; name files `ch02`, `ch10`).

#### dedupe_records

Remove duplicate rows across all items (by key fields or whole rows). Any size: runs in parallel slices. *(reads tables, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `by` | `[]` | Fields that identify a row (empty: the whole row). |
| `keep` | `first` | Which duplicate to keep (items in key order). One of: `first`, `last`. |
| `keep_empty` | `true` | Keep every row whose `by` fields are all empty (false: they count as one value, only one is kept). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

The kept rows stay in their original order. Field: `duplicates` (rows removed). Rows with **no key at all** (every `by` field empty or missing) are not duplicates of each other, like empty values in SQL: they are all kept. Rows with some key fields filled compare as usual (an empty field matches an empty field).

- **Example:** one row per customer, the latest file winning: `by: [customer_id]`, `keep: last` (with files named so that the newest sorts last).
- **Watch out:** whole-row comparison is exact: `"5"` and `5` differ, and so do rows that differ in any field such as a timestamp. For texts that are the same, see `curator_text_exact_dedup`.

#### summarize_items

One summary of the items: count, total size, and the totals of their numeric fields. Runs in parallel slices. *(reads `file`, writes `.json`)*

| Parameter | Default | Meaning |
|---|---|---|
| `fields` | `[]` | Numeric item fields to total (empty: all). |

It adds up the numbers in each item's meta and fields (not the file contents). Output: `{"group": "all", "items": 120, "total_size": 48213, "total_rows": 9000, …}`: `group` is the group's value when the step has **Group by**; `total_size` appears when the items carry a `size` (e.g. from `list_files`).

- **Example:** after `file_info`, `fields: [size, lines]` gives the total bytes and lines of all files.
- **Watch out:** `true`/`false` values are not counted. Without `fields`, every numeric field is totalled, even ones where a total means little (a year, an ID).

#### zip_files

Bundle all items into one .zip (paths = item keys). Streamed: files of any size. *(reads `file`, writes `.zip`)*

| Parameter | Default | Meaning |
|---|---|---|
| `max_mb` | `2048` | Fail when the members add up to more than this. |

Each item becomes `<key><ext>` in the archive. Fields: `files`, `bytes`.

- **Example:** `list_files` → `zip_files` → `publish_files`: one downloadable archive per run. With **Group by** on the step, one archive per group.
- **Watch out:** `max_mb` counts the files before compression.

### Sink operators

#### datasource_upload

Upload each input file to a file data source (S3, SFTP, SMB, WebDAV, Hugging Face, ...). *(reads `file`, writes `same`; never cached)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `path` | `published` | Folder inside the data source. |
| `run_folder` | `true` | Put each run's files in a folder named after the run. |
| `ext` |  | Extension to use (empty: keep the input's). |

Files go to `<path>/<run id>/<key><ext>`, or `<path>/<key><ext>` with `run_folder: false`. Field: `uploaded`.

- **Example:** the Parquet of a run to a bucket: `datasource: lake-s3`, `path: exports/orders`.
- **Watch out:** each file is read into memory once before it is sent: very large files need a worker with that much memory. With `run_folder: false`, every run overwrites the files of the one before.

#### datasource_write

Write rows to any data source: insert or upsert by key (databases, indexes, vector stores), publish (topics, queues), files. *(reads tables, writes `.json`: a receipt; never cached)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `target` |  | Table / collection / index / topic / queue / folder; a template like {file} gives one per input. |
| `mode` |  | upsert or insert (default: upsert when key is set); Redis: set, hset, rpush, xadd. |
| `key` | `[]` | Fields identifying a row (upsert, document ids, message keys). |
| `row_number_field` |  | Add each row's position in its input item (from 0 in every item) under this name (e.g. _row). |
| `item_field` |  | Add the input item's key under this name (e.g. _item): with row_number_field, a key unique across items. |
| `batch` | `1000` | Rows written per request. |
| `create_if_missing` | `true` | Databases: create the table from the first rows. |
| `vector_field` | `vector` | Vector databases: the embedding field. |
| `format` | `jsonl` | File data sources: jsonl, csv or parquet. |
| `options` | `{}` | Connector-specific extras (JSON). |

`target` templates: `{file}` (the item key with `/` as `__`), `{name}` (the key's last part), `{key}` (the key itself), or any text or number in the item's meta. The receipt is `{"target": …, "written": n}`. More: *datasource_write: rows into a data source* above.

- **Watch out:** `row_number_field` starts again at 0 in every input item: as a key alone it makes the rows of one item overwrite another's; use `key: [_item, _row]` with `item_field: _item`. It makes a stable key only while the input files keep their rows in the same order. A database error names the table and the database's reason, never the rows' values.

#### publish_files

Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder). *(reads `file`, writes `same`)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend` | `hot` | Target storage backend. |
| `path` | `published` | Folder inside the target backend. |
| `ext` |  | Extension to use (empty: keep the input's). |
| `layout` | `tree` | `tree`: keep the folders of the item keys (`a/b` → `a/b.parquet`); `flat`: every file in one folder, the key's `/` written as `-` (`a/b` → `a-b.parquet`), e.g. the pieces of one table from `split_parquet`. One of: `tree`, `flat`. |

The copy is streamed (any size). Field: `published`. Which layout to choose: *Files* above.

- **Example:** `backend: hot`, `path: examples/joined-orders`.
- **Watch out:** cached like any step: see the note under *Files* above.

## NeMo Curator text operators

Six operators named `curator_text_*` bring the text-cleaning tools of **NVIDIA NeMo Curator** (the library used to prepare training data for Nemotron) to IDCP. Filters and modifiers are Curator's own code (Apache 2.0), **imported from a Curator release** by an admin (see *Updating them* below): the operator's version is the Curator release it came from, e.g. `curator_text_filter` 1.5.0. ID, split, join and exact dedup are written for IDCP with Curator's behaviour.

They all work on **tables**: each item is a file of rows (JSONL, JSON, CSV or Parquet) with a text column, usually `text`. Rows are streamed, so files larger than memory are fine. Each writes a table again (`format`: jsonl by default).

A typical cleaning flow:

```
list_files ─▶ curator_text_add_id ─▶ curator_text_modify ─▶ curator_text_filter ─▶ curator_text_exact_dedup
(JSONL files)  (an id per row)        (fix the text)         (drop bad rows)        (drop identical rows)
```

Clean first (modify), then judge (filter): a broken character or a stray URL should not make a good document fail.

### curator_text_filter: keep or drop rows

Runs one or more of Curator's filters on each row's text. Every filter gives a **score** (e.g. the number of words) and a **decision** (keep or drop). Filters run in the order given; a row is dropped by the first one that rejects it.

| Parameter | Default | Meaning |
|---|---|---|
| `filters` | `["WordCountFilter"]` | the filters, in order: a name, or `{"name": ..., "args": {...}}` to change its limits |
| `text_field` | `text` | the column with the text |
| `mode` | `drop` | `drop`: remove rejected rows. `annotate`: keep every row and add each score (`<Filter>_score`), `kept` (true/false) and `rejected_by` (the first filter that rejected it). Use annotate to see what a filter would do before dropping anything |
| `add_scores` | false | in drop mode, also add the scores of the kept rows |
| `format` | `jsonl` | output table format: `jsonl`, `json`, `csv` or `parquet` |

Example `filters`:

```json
[
  {"name": "WordCountFilter", "args": {"min_words": 50, "max_words": 100000}},
  "RepeatingTopNGramsFilter",
  {"name": "UrlsFilter", "args": {"max_url_to_text_ratio": 0.1}}
]
```

Item fields: `rows`, `dropped`, and `dropped_<Filter>` for each filter (how many rows it removed), so the run page shows which filter removes most.

**Heuristic filters** (plain text rules; most from the Gopher and C4 papers). The arguments are the limits, with their defaults:

| Filter | Arguments | Drops a document when |
|---|---|---|
| WordCountFilter | `min_words=50`, `max_words=100000`, `lang='en'` | it has fewer or more words than the range |
| MeanWordLengthFilter | `min_mean_word_length=3`, `max_mean_word_length=10`, `lang` | its average word length is outside the range |
| LongWordFilter | `max_word_length=1000`, `lang` | it has a "word" longer than that (catches minified code) |
| NonAlphaNumericFilter | `max_non_alpha_numeric_to_text_ratio=0.25` | more than 25% of characters are not letters or digits |
| SymbolsToWordsFilter | `max_symbol_to_word_ratio=0.1`, `lang` | too many `#` or `…` per word |
| NumbersFilter | `max_number_to_text_ratio=0.15` | more than 15% is digits |
| UrlsFilter | `max_url_to_text_ratio=0.2`, `url_regex` (your own URL pattern; empty: Curator's) | more than 20% of the text is URLs |
| PornographicUrlsFilter | `url_regex` (as for UrlsFilter) | a URL in it points to pornography |
| BulletsFilter | `max_bullet_lines_ratio=0.9` | more than 90% of lines start with a bullet |
| WhiteSpaceFilter | `max_white_space_ratio=0.25` | more than 25% is white space |
| ParenthesesFilter | `max_parentheses_ratio=0.1` | more than 10% is in parentheses |
| PunctuationFilter | `max_num_sentences_without_endmark_ratio=0.85` | 85% of sentences have no end mark (. ! ?) |
| EllipsisFilter | `max_num_lines_ending_with_ellipsis_ratio=0.3` | 30% of lines end with "…" |
| CommonEnglishWordsFilter | `min_num_common_words=2`, `stop_at_false=True` (stop counting once there are enough, so the score is at most `min_num_common_words`) | it has fewer than 2 common English words (the, and, …) |
| WordsWithoutAlphabetsFilter | `min_words_with_alphabets=0.8`, `lang` | fewer than 80% of words contain a letter |
| BoilerPlateStringFilter | `max_boilerplate_string_ratio=0.4` (it also accepts `remove_if_at_top_or_bottom`, which has no effect here) | 40% of paragraphs are boilerplate ("terms of use", "privacy policy"), or it contains "lorem ipsum" |
| SubstringFilter | `substring`, `position` (`prefix`, `suffix` or `any`) | it does **not** contain the substring there (a keep rule) |
| RepeatedLinesFilter | `max_repeated_line_fraction=0.7` | removing duplicate lines would remove over 30% of lines |
| RepeatedParagraphsFilter | `max_repeated_paragraphs_ratio=0.7` | the same for paragraphs |
| RepeatedLinesByCharFilter | `max_repeated_lines_char_ratio=0.8` | duplicate lines make up over 20% of the characters |
| RepeatedParagraphsByCharFilter | `max_repeated_paragraphs_char_ratio=0.8` | duplicate paragraphs make up over 20% of the characters |
| RepeatingTopNGramsFilter | `n=2`, `max_repeating_ngram_ratio=0.2`, `lang` | the most frequent n-word phrase covers over 20% of the text |
| RepeatingDuplicateNGramsFilter | `n=2`, `max_repeating_duplicate_ngram_ratio=0.2`, `lang` | repeated n-word phrases cover over 20% of the text |
| HistogramFilter | `lang='en'`, `threshold=0.8`, `cache_dir`, `threshold_char=']'` | fewer than 80% of its characters are in the character histogram file for `lang`. It needs Curator's histogram files (`histograms.tar.gz`, unpacked: a folder `histograms/`). On workers without internet, upload that folder to storage and give its parent as `cache_dir`, e.g. `idfp://cold/models/curator-histograms`: each machine copies it once. Without them the step stops with what to do |
| TokenCountFilter | `hf_model_name`, `min_tokens=0`, `max_tokens` | it has fewer or more tokens than the range. `hf_model_name` is a tokenizer folder in IDCP storage (`idfp://cold/models/Qwen3-8B`: each machine copies it once; it is never downloaded from Hugging Face). Needs the `transformers` library, which the GPU image has; on the CPU image the step fails with *cannot run on this worker* |

`lang` changes how words are split: `en` (default) and most languages split on spaces; `zh` and `ja` need extra libraries (jieba, MeCab) that are not installed.

**fastText filters** (a small, fast model; CPU). They need a model file: put it on a storage backend and give its address, e.g. `"model_path": "idfp://cold/models/lid.176.bin"`; each worker copies it once.

| Filter | Arguments | Does |
|---|---|---|
| FastTextLangId | `model_path`, `min_langid_score=0.3`, `lang` | detects the language (fastText's `lid.176.bin`, 176 languages); drops rows whose best guess is below the score, or (with `lang: "en"`) not that language. The score column holds the confidence and the language |
| FastTextQualityFilter | `model_path`, `label='__label__hq'`, `alpha=3`, `seed=42` | scores quality with a fastText classifier you trained (high-quality vs. low-quality text) |

**Code filters** (for source-code files as rows; from StarCoder's data preparation):

| Filter | Arguments | Drops a file when |
|---|---|---|
| PythonCommentToCodeFilter | `min_comment_to_code_ratio=0.01`, `max_comment_to_code_ratio=0.85` | Python with almost no comments, or almost only comments |
| GeneralCommentToCodeFilter | `language` (a MIME type, e.g. `text/x-java-source`), same ratios | the same for other languages |
| NumberOfLinesOfCodeFilter | `min_lines=10`, `max_lines=20000` | too short or too long |
| AlphaFilter | `min_alpha_ratio=0.25` | under 25% letters (data tables or tensors stored as code) |
| XMLHeaderFilter | `char_prefix_search_length=100` | it starts with an XML header (a wrong file extension) |
| HTMLBoilerplateFilter | `min_lang_content_ratio=0.2`, `min_lang_content_num_chars=100` | HTML that is mostly markup, little text |
| TokenizerFertilityFilter | `path_to_tokenizer`, `min_char_to_token_ratio=2.5` | the tokenizer needs too many tokens per character (needs a SentencePiece model file) |
| PerExtensionFilter | `lang`, `extension`, `metadata_file` | it breaks the per-extension rules of a metadata CSV |

### curator_text_modify: rewrite the text

Runs one or more of Curator's modifiers on each row's text, in order; each gets the result of the one before.

| Parameter | Default | Meaning |
|---|---|---|
| `modifiers` | `["UnicodeReformatter", "NewlineNormalizer"]` | the modifiers, in order: a name, or `{"name": ..., "args": {...}}` |
| `text_field` | `text` | the column with the text |
| `output_field` | empty | write the result to another column (empty: replace the text) |
| `format` | `jsonl` | output table format: `jsonl`, `json`, `csv` or `parquet` |

Item fields: `rows` and `changed` (how many rows have a different text after the modifiers).

| Modifier | Arguments | Does |
|---|---|---|
| UnicodeReformatter | ftfy options, e.g. `uncurl_quotes`, `normalization: "NFC"` | fixes broken Unicode ("cafÃ©" → "café"), HTML entities, control characters |
| NewlineNormalizer | | 3 or more newlines in a row become 2 |
| UrlRemover | | removes every URL |
| QuotationRemover | | removes quotation marks wrapping the whole text |
| MarkdownRemover | `markdown_bold_regex`, `markdown_italic_regex`, `markdown_underline_regex`, `markdown_link_regex` (your own patterns; each match is replaced by its first group; empty: Curator's) | removes Markdown formatting: bold, italic, underline, links (keeps the link text) |
| LineRemover | `patterns` (a list of strings) | removes lines that are exactly one of the patterns (e.g. `["Advertisement", "Share this"]`) |
| BoilerPlateStringModifier | `remove_if_at_top_or_bottom=True` | removes boilerplate paragraphs ("privacy policy", "cookies") at the top or bottom |
| FastTextLabelModifier | `label` | puts `label` and a space before the text, writes newlines as spaces and removes `__label__` from the text: the line format for training a fastText classifier |
| Slicer | `left=0`, `right=None` (the end), `include_left=True`, `include_right=True`, `strip=True` | keeps only part of the text: between two positions (numbers), or from the first `left` marker to the last `right` marker (text). A marker that is not found makes the text **empty** |

Example: `["UnicodeReformatter", "UrlRemover", {"name": "LineRemover", "args": {"patterns": ["Advertisement"]}}, "NewlineNormalizer"]`.

### curator_text_add_id: an ID for every row

Writes `<prefix><item key>-<row number>` into `id_field` (default `id`), e.g. `web-2024/part_0001-17`. The same row of the same file always gets the same ID, so IDs survive re-runs and you can trace a row through later steps. `overwrite` (default off) keeps IDs rows already have.

| Parameter | Default | Meaning |
|---|---|---|
| `id_field` | `id` | the column to write the ID to |
| `prefix` | empty | text before every ID, e.g. the dataset name and a dash (`web-`) |
| `overwrite` | false | off: a row that already has a non-empty ID keeps it; on: every row gets a new one |
| `format` | `jsonl` | output table format |

Row numbers count from 0 within each item. If rows are added to or removed from the **middle** of a source file, the rows after it get other IDs: add the IDs once, as early as possible.

### curator_text_split and curator_text_join: work on parts of documents

`curator_text_split` cuts each row's text at `separator` (default a blank line, i.e. paragraphs) into one row per part, with all other columns copied and a `segment_id` (0, 1, 2…). Use it to filter or modify paragraphs instead of whole documents. Add IDs first, so the parts can be put back together.

`curator_text_join` does the reverse: rows with the same `document_id_field` (default `id`) are joined in `segment_id` order, with `separator` between them, into one row per document. Parts dropped in between are simply missing from the result.

| `curator_text_split` parameter | Default | Meaning |
|---|---|---|
| `separator` | `\n\n` (a blank line) | cut the text where this appears |
| `text_field` | `text` | the column with the text |
| `segment_id_field` | `segment_id` | the column numbering the parts (0, 1, 2…) |
| `format` | `jsonl` | output table format |

Item fields: `documents` (rows read) and `segments` (rows written). Every part becomes a row, also an empty one (two separators in a row): drop those with a filter, e.g. `WordCountFilter` with a small `min_words`.

| `curator_text_join` parameter | Default | Meaning |
|---|---|---|
| `document_id_field` | `id` | the column saying which document a part belongs to |
| `separator` | `\n\n` (a blank line) | what to put between the parts |
| `text_field` | `text` | the column with the text |
| `segment_id_field` | `segment_id` | the part order; the column is removed after joining |
| `format` | `jsonl` | output table format |

Item field: `documents`. The other columns are taken from the document's first part. Rows **without** a document ID pass through unchanged, each as its own row. The parts of one item are held in memory while joining.

```
add_id ─▶ split (paragraphs) ─▶ filter (drop bad paragraphs) ─▶ join ─▶ documents without their bad paragraphs
```

Split and join work within one item (one file): keep a document's parts in the same file, which split does.

### curator_text_exact_dedup: remove identical documents

An **aggregate**: it looks at the rows of **all** items together and keeps only the first row of each identical text (by MD5 of `text_field`; `keep: last` keeps the last). It runs in parallel slices and spills to disk, so it works for any size. Item field: `duplicates` (how many rows were removed). `add_hash` keeps the MD5 as a `_hash` column.

| Parameter | Default | Meaning |
|---|---|---|
| `text_field` | `text` | the column with the text |
| `keep` | `first` | `first` or `last` copy (items in key order) |
| `add_hash` | false | keep the MD5 of the text as a `_hash` column |
| `format` | `jsonl` | output table format |

The kept rows stay in their order. With **Group by** set on the step, copies are only looked for within each group.

It removes **exact** copies only. Near-copies (the same article with a different date) need fuzzy deduplication, which needs GPU workers and is not available yet. A space or a case difference makes two texts different: run `curator_text_modify` first.

### Example flows: several functions in one step

One `curator_text_filter` step can hold many filters, and one `curator_text_modify` step can hold many modifiers. You
do **not** need one step per function: list them in the step's **Parameters**, in the order they should run. Each
entry is either a name (`UrlsFilter`), which uses the default limits, or a name with arguments:

```yaml
filters:
  - name: WordCountFilter      # a name with its own limits
    args: {min_words: 50, max_words: 100000}
  - UrlsFilter                 # a name alone: the default limits
  - RepeatedLinesFilter
```

The order matters. Modifiers pass the text along: each one gets the text the one before it produced. Filters stop at
the first that rejects a row, and that filter is the one counted in `dropped_<Filter>` and named in `rejected_by`.
Put the filters that reject most first: they save the work of the rest.

Two flows under **Flows** show this on the Nemotron samples in `cold:/nemotron`. They run in about a minute.

#### example-curator-review: try the limits before dropping anything

```
web_text  list_files            2 Parquet files, one item each
   │
clean     curator_text_modify   6 modifiers → clean_text (text kept)
   │
score     curator_text_filter   17 filters, annotate: none dropped
   ├──────────────┐
kept      filter_records       rejected   filter_records
          kept == true                    kept == false
```

- **`clean`** chains six modifiers:
  1. `UnicodeReformatter`: repairs broken characters.
  2. `MarkdownRemover`
  3. `UrlRemover`
  4. `LineRemover`: removes the lines "Advertisement", "Share this" and "Read more".
  5. `BoilerPlateStringModifier`: removes cookie and privacy paragraphs at the top or bottom.
  6. `NewlineNormalizer`

  With `output_field: clean_text`, the result goes to a **new column**, so every row shows the text before and after. The item's `changed` field counts the rows whose text differs after the modifiers.
- **`score`** runs 17 filters in `mode: annotate`. Every row is **kept**, and each row gets:
  - `<Filter>_score` for every filter;
  - `kept`: true or false;
  - `rejected_by`: the first filter that would drop it.

  The item's `dropped_<Filter>` fields count what each filter *would* remove.
- **`kept` / `rejected`** are two `filter_records` steps reading the same `score` output. Open **rejected** on the run page, then preview a file: you read the actual texts each filter would throw away, next to their scores.

What the test run showed:

| File | Rows | Would be dropped | By |
|---|---|---|---|
| CC-High-Quality | 785 | 283 | mostly `PunctuationFilter` (98), `RepeatingDuplicateNGramsFilter` (97) and `WordCountFilter` (66) |
| CC-MATH | 954 | 791 | mostly `NonAlphaNumericFilter` (596): formulas are full of symbols |

That second line is the point of annotating first. The default limits suit web prose but throw away most of a maths dataset. Before you drop anything:

1. Loosen the limit that rejects too much, for example `max_non_alpha_numeric_to_text_ratio: 0.5` for maths.
2. Run again and check the `rejected` rows.
3. When they look right, switch `mode` to `drop`, or copy the filter list into your own flow.

#### example-curator-paragraphs: clean inside documents

Some documents are good except for a few lines: a menu, a cookie notice, a line of symbols. Dropping the whole
document wastes it. This flow judges **paragraphs** and keeps each document without its bad parts:

```
web_text         list_files
ids              curator_text_add_id       doc_id = cc-<file>-<row>   (join needs it)
paragraphs       curator_text_split        one row per line, numbered segment_id
tidy             curator_text_modify       UnicodeReformatter, UrlRemover, MarkdownRemover
good_paragraphs  curator_text_filter       5 filters, mode: drop, on each paragraph
documents        curator_text_join         paragraphs of the same doc_id back into one text
dedupe           curator_text_exact_dedup  identical documents across all files; add_hash keeps the MD5 in _hash
                                           ◀ checks: min_rows, not_null doc_id, unique doc_id, unique _hash
```

- **The split uses `separator: "\n"`**, because the Nemotron samples put each paragraph on its own line. For text with a blank line between paragraphs, keep the default.
- **Filters on paragraphs need paragraph-sized limits.** `WordCountFilter` with `min_words: 3` drops lone headings and menu entries. The usual 50 would drop almost every paragraph.
- **`curator_text_join`** groups by `doc_id` and orders by `segment_id`. A document whose paragraphs were all dropped disappears.

What the test run showed:

- CC-High-Quality: 785 documents → 21 795 lines. 11 923 lines were dropped, almost all as too short. 770 documents remained.
- CC-MATH: 954 documents → 82 158 lines, 54 864 dropped. Every document kept at least one line.
- After cleaning, 8 documents had become identical, and the dedupe removed them.
- All checks passed.

### Updating them: Import NeMo Curator

The six operators are one package, `curator_text`, versioned and updated together. NVIDIA publishes new Curator releases regularly; an **admin** brings one in without writing code:

1. Download the release's source code zip from NVIDIA's Curator project on GitHub (*Releases* → *Source code (zip)*, e.g. `Curator-1.4.0.zip`).
2. **Operators → Import NeMo Curator**, choose the zip, click **Check**. Nothing is published yet: IDCP shows what the import would do.
3. Read the report, then click **Import as …**. The six operators get a new version, published as official.

**What the check shows**

| Line | Meaning |
|---|---|
| NeMo Curator release | The version in the zip (`nemo_curator/package_info.py`), and the one imported now |
| New version | The package version it will publish. It follows Curator's: Curator 1.4.0 → 1.4.0. Importing the same release again (after an IDCP upgrade) takes the next free number, 1.4.1 |
| Found | How many filters and modifiers it found |
| New / Removed | Filters and modifiers that appeared or disappeared since the current version. **Removed** ones make flows that use them fail: change those flows first |
| Arguments changed | An argument added (`+name`), removed (`-name`) or a default changed (`min_words 50 → 40`) |
| Code changed | Filters and modifiers whose own code changed: their results may differ, so cached results are not reused |
| Cannot run on the workers | Classes that need a library the Ray workers do not have (e.g. `TokenCountFilter` needs `transformers`). They are imported but a step that uses one fails with *cannot run on this worker … It needs: …* |
| Left out | Curator files the import does not take, and why |

**What the import does with Curator's code** (all done by reading the code, never by running it on the server):

- It takes `nemo_curator/stages/text/filters`, `modifiers` and `utils`. It leaves out Curator's own pipeline wrappers (`score_filter.py`, `modifier.py`: `curator_text_filter` and `curator_text_modify` do their job in IDCP), modules that need other parts of Curator (its GPU and pipeline engine), and modules no filter or modifier uses.
- It rewrites Curator's imports so the code runs inside the operator package, and replaces Curator's logging library (loguru) with Python's standard one.
- It checks that filters still work the way the operators expect (`score_document`, `keep_document`, `modify_document`). If NVIDIA changed that, the import is refused with a message: IDCP itself then needs an update.
- It writes the list of filters and modifiers into the operators' descriptions, and a changelog of what changed since the previous import.

**Refused imports:** a zip that is not a Curator source zip; a release **older** than the one imported now (tick **Allow an older release** to add it anyway: it does not become the latest); the same release with the same code as now (*nothing to import*).

**After an import**, flows that use the operators without a pinned version use the new version at their next run, and the steps recompute (the operator version is part of the cache key). To stay on a version, pin it in the step (`curator_text_filter@1.4.0`). To go back, pin the older version or **Yank** the new one on the operator's page.

Only the text filters and modifiers are imported. Curator's other stages (classifiers, fuzzy and semantic deduplication, image, video and audio) need GPU workers and Curator's own pipeline engine, which IDCP does not have yet. The libraries the imported code needs (regex, ftfy, fastText, BeautifulSoup, comment_parser, sentencepiece) are installed in the Ray image.

## GPU model operators: text_embed, text_classify, semantic_dedup

One official package, `text_models` (version 1.0.2), with three operators that run **models on GPU workers**. They read and write tables like the other table operators (any input format; output `parquet` by default, which keeps vectors compact), work on one text field per row, and contain nothing specific to a language or a kind of text: what they do depends on the model you give them.

| Operator | Shape | Adds to each row | Typical use |
|---|---|---|---|
| `text_embed` | map | a vector of the text (`embedding`) | semantic deduplication, search, clustering, a vector store (`datasource_write`) |
| `text_classify` | map | a label and a score (`label`, `score`) | quality scores, topic or safety classes, any Hugging Face classifier |
| `semantic_dedup` | aggregate | (drops rows, or marks them) | near-duplicate removal across all files of a run |

**What they need:**

- **GPU workers with the GPU image** (`idcp-ray-gpu-ocrfix:1.3.1`, one image for the head and the workers, for all GPU flows): it contains PyTorch (CUDA 12.8) and sentence-transformers, so nothing is installed when a run starts. It needs NVIDIA driver 580 or newer on the machine. On the CPU image `idcp-ray`, the package's *Requirements* (`torch`, `sentence-transformers`) would be installed from the package server, which needs one the workers can reach. See [Running on Ray](/docs/running-on-ray), *GPU workers*.
- **The model in IDCP storage.** `model` is a folder in storage, by default `idfp://cold/models/<name>`: the folder as Hugging Face has it (`config.json`, the weights `*.safetensors`, the tokenizer files). Each worker machine copies the folder **once** into its model cache the first time a step there needs it; later steps and runs use the copy until the files in storage change. So the workers need no internet. Upload a model with **Storage → cold → models → Upload a folder**; the release has its models (not in the images, not in the kit) in a `models/` folder next to the kit. A model name such as `sentence-transformers/all-MiniLM-L6-v2` also works where the workers can reach Hugging Face.
- **1 GPU per task** (their default `resources`), and for the two map operators strategy **`ray_actors`**: each actor loads the model once onto its GPU and keeps it for every batch. **Replicas** = how many GPUs should work at once; **batch size** 1 (one file per call; the operator itself sends the file's rows to the GPU in batches of `batch_size`).

**Where the models are.** A model has two places: its folder in IDCP storage (what you upload, and what the `model` parameter names) and a copy on each worker machine (made by the operator; you never manage it).

| Operator | `model` (default) | Model | Size |
|---|---|---|---|
| `text_embed` | `idfp://cold/models/all-MiniLM-L6-v2` | sentence-transformers all-MiniLM-L6-v2: 384-number vectors, texts up to 256 tokens | 92 MB |
| `text_classify` | `idfp://cold/models/fineweb-edu-classifier` | HuggingFaceFW fineweb-edu-classifier: an educational-value score of 0 to 5 per text | 439 MB |
| `semantic_dedup` | *(none: it compares the vectors `text_embed` made)* | | |
| `topic_classify` | `idfp://cold/models/topic-classifier-nourl` | WebOrganizer TopicClassifier-NoURL: one of 24 topics per web text (gte-base backbone) | 550 MB |

- `idfp://cold/models/fineweb-edu-classifier` is an **IDCP storage address**, not a path on the Ray machines: the backend `cold` (Storage page), folder `models/fineweb-edu-classifier`. You see the files in **Storage → cold → Folders → models**.
- The **copy on a worker** is in the Ray container, in `/home/ray/.cache/idfp/models/cold__models__fineweb-edu-classifier-<code>` (`<code>` changes when the files in storage change; older copies are removed). It is made the first time a step on that machine needs the model, and the step's log says so. It goes when the container is recreated, and is copied again by the next run; to keep it, mount a folder there (`-v ~/idcp-models:/home/ray/.cache/idfp/models` on `docker run`), or set another place with the environment variable `IDFP_MODEL_CACHE`. A Ray image may also have the model inside, in `/opt/idcp-models/cold__models__fineweb-edu-classifier/`: that copy is used, and nothing is copied, while it has the same files as the model in storage (another folder: `IDFP_MODELS_BUILT_IN`). The images of a release hold no models.
- **Another model:** upload its folder (for example to `cold:/models/<name>`) and give `idfp://cold/models/<name>` in the step's `model`. A path on the workers (`/data/models/<name>`) is used as it is, so it must exist on every worker machine.

`device` is `auto` everywhere: the GPU Ray gave the step, or the CPU when the step reserved no GPU (slow, but fine for a small test on a CPU cluster: set *GPUs per task* to 0).

### text_embed: a vector per row

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `text` | the text field (a dotted path for nested fields; a non-text value is embedded as its JSON) |
| `model` | `idfp://cold/models/all-MiniLM-L6-v2` | a **sentence-transformers** model folder |
| `output_field` | `embedding` | the field that gets the vector, a list of numbers (384 for all-MiniLM-L6-v2) |
| `normalize` | `true` | vectors of length 1: the cosine similarity of two rows is then their dot product (what vector stores and `semantic_dedup` expect) |
| `batch_size` | `64` | texts per GPU call; lower it when the GPU runs out of memory |
| `device` | `auto` | `auto`, `cuda` (fails without a GPU) or `cpu` |
| `format` | `parquet` | output format |

The item gets the fields `rows`, `dim` (vector length) and `device`. The model cuts long texts to its own limit (256 tokens for all-MiniLM-L6-v2): for long documents, split them first (`curator_text_split`) and embed the parts.

### text_classify: a label and a score per row

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `text` | the text field |
| `model` | `idfp://cold/models/fineweb-edu-classifier` | a Hugging Face **sequence-classification** model folder |
| `label_field` | `label` | gets the most likely class name (the model's `id2label`); for a model with **one output** (a score model, such as fineweb-edu-classifier: 0 to 5), the score rounded to a whole number |
| `score_field` | `score` | gets the probability of that class; for a one-output model, its value |
| `scores_field` | *(empty)* | if set, gets every class's probability, `{label: probability}` (not for one-output models) |
| `max_length` | `512` | longer texts are cut to this many tokens |
| `batch_size` | `32` | texts per GPU call |
| `device` | `auto` | as above; on a GPU the model runs in half precision (float16) |
| `format` | `parquet` | output format |

Use the score in a later step: `filter_records` with `where: score >= 3`, a condition on a step, or a check.

### semantic_dedup: near-duplicates out

Compares the vectors of **all** rows of all items (from `text_embed`) and goes through the rows **in order** (item key order, then row order): a row whose cosine similarity to an **earlier kept** row reaches `threshold` is a duplicate. So of each group of near-duplicates, the first row stays.

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `embedding` | the vector field |
| `threshold` | `0.95` | similarity from which two rows count as duplicates. 0.95–0.99: re-posted or lightly edited copies; 0.85–0.9: also paraphrases (check samples first, with `action: mark`); 1.0: identical vectors only |
| `action` | `drop` | `drop` the duplicates, or `mark`: keep all rows and add the two fields below |
| `duplicate_field` | `duplicate` | `mark`: `true` for a duplicate row |
| `similarity_field` | `similarity` | `mark`: the highest similarity to an earlier kept row (empty: not written) |
| `drop_vectors` | `false` | leave the vector field out of the output (smaller files, when nothing later needs it) |
| `block_rows` | `4096` | rows compared at once; lower it when the GPU runs out of memory |
| `device` | `auto` | as above |
| `format` | `parquet` | output format |

The result is one table with the fields `input_rows`, `rows` (kept), `duplicates` and `without_vector` (rows with no vector: always kept). Rows without a vector are never duplicates.

How it scales: the slices only gather the rows; the comparison is **one task** that holds every vector in memory (1 million rows × 384 numbers = 1.5 GB) and compares each block of rows with all earlier ones on the GPU, in pieces. A million rows take minutes on one GPU, the CPU is much slower. Beyond some millions of rows, deduplicate per group first (`group_by` on the step, e.g. by source or month) or use exact deduplication (`curator_text_exact_dedup`) before.

### topic_tasks and topic_classify: the topic_classify program on Ray

*Package `topic_classify` (version 2.0.0), two official operators.* An introduction for new users, with the example flow, speed and troubleshooting, is the page [Topic classify](/docs/topic-classify). Gives every row of a set of Parquet (or JSON Lines) files its **topic**: the two most likely of 24 (Adult, Art & Design, Software Dev., …, Travel) with their probabilities, from the model WebOrganizer/TopicClassifier-NoURL.

**What the topic_classify program is.** A stand-alone program, made to classify terabytes of web text on many GPUs. It has two parts: `make_tasks.py` cuts the input files into **tasks** (runs of whole row groups, about 100,000 rows each) and puts them in a Redis queue; one **GPU worker** per GPU takes tasks from the queue, reads their text, tokenizes it in several CPU processes, runs the model and writes one Parquet file of results per task.

**How IDCP runs it.** The package **is** that program, as two operators. Its data handling is the program's own code, unchanged: how files are cut into tasks, the tokenizer processes, the batches, the model with xformers, the output files. So a flow gives **the same result files** as the program. Only three things differ:

| | The program | In IDCP |
|---|---|---|
| Where tasks come from | Redis (or a task list file), filled by `make_tasks.py` | the items of `topic_tasks`; each GPU actor gets its items from the run and hands them to its tokenizer processes |
| Where files are | a shared folder (`--data-root`, `--output`) | IDCP storage: the input folder, and the step's output folder |
| Which tasks run again | outputs that exist are skipped | the run's cache (an unchanged task is not classified again); retries and progress are the run's |

```
topic_tasks (source, CPU)            topic_classify (map, one Ray actor per GPU)
 lists the files, reads footers  ─▶   tokenizer processes ─▶ GPU loop ─▶ writer ─▶ one Parquet file per task
 one item per task                    (CPU)                   (model)
```

#### What it reads

- **Parquet files** under `backend`/`prefix` (and every sub-folder), chosen by `include` and `exclude`. JSON Lines files work too (`include: ["**/*.jsonl"]`; also `.json`, which must hold one object per line, and the compressed `.jsonl.gz` and `.json.gz`; `.jsonl.zst` needs the `zstandard` library on the workers): such a file is one task, because it cannot be read from the middle.
- A **text column**, `text_col` (default `text`), that holds text; an empty or null value is classified as empty text.
- Optionally other columns to copy into the result, `keep_cols` (default `id`); a column a file does not have is left out.

Only the text column and the kept columns are read; the other columns of the files are never loaded.

#### topic_tasks: the tasks

| Parameter | Default | Meaning |
|---|---|---|
| `backend` | `cold` | the storage backend |
| `prefix` | *(empty)* | the folder inside the backend; its sub-folders are listed too |
| `include` | `["**/*.parquet"]` | glob patterns of the files, relative to `prefix` (`**` = any depth); for JSON Lines: `**/*.jsonl` |
| `exclude` | `[]` | glob patterns of files to leave out |
| `target_rows` | `100000` | rows per task. A task is made of whole row groups: it ends at the first row group that brings it to `target_rows` or more, so a task may be a little larger, and is never smaller than one row group. The last task of a file holds what is left |
| `threads` | `32` | files whose footers are read at once |

Only each Parquet file's **footer** is read: the row count of every row group. Nothing is copied. Each task becomes one item:

- **key:** the file's path below `prefix` without its extension, then the row groups: `part-00000/rg00000-00002` is row groups 0 and 1 of `part-00000.parquet` (the end number is not included). A JSON Lines file `docs/a.jsonl` gives the key `docs/a`.
- **field `rows`:** the task's rows (`-1` for a JSON Lines file: its rows are not counted when listing).
- **meta `task`:** the file, the row groups and where the task's first row is in the file.
- **fingerprint:** made from the file's fingerprint, the task and `target_rows`. While a file and `target_rows` stay the same, its tasks keep their fingerprints, so a second run reuses their results. A changed `target_rows` makes new tasks, and everything is classified again.

The step's log says how many tasks it made from how many files.

#### topic_classify: the topics

The parameters are the program's command-line options, with its defaults:

| Parameter | Default | Meaning |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | the model folder in IDCP storage (see *The model* below); a folder path on the workers is used as it is |
| `text_col` | `text` | the text column |
| `keep_cols` | `id` | columns copied into the result, as one comma-separated text (`id,url`); a column a file does not have is left out |
| `max_len` | `512` | tokens of each text the model reads (the first ones; the model takes up to 8192). **The biggest speed knob**; with a smaller value a long text is judged by a shorter beginning |
| `chars_per_token` | `10` | before tokenizing, each text is cut to `max_len × chars_per_token` characters (5,120 by default), so text that would be cut anyway is never tokenized |
| `token_budget` | `131072` | tokens per GPU batch, padding included; lower it if the GPU runs out of memory |
| `max_bs` | `4096` | texts per GPU batch at most |
| `pool_size` | `16384` | texts tokenized together and sorted by length, so that each batch holds texts of about the same length and wastes little on padding |
| `tok_workers` | `6` | tokenizer processes per GPU |
| `tok_threads` | `2` | threads of each tokenizer process |
| `prefetch` | `64` | batches that may wait for the GPU at most (memory for tokenized batches) |
| `save_probs` | `false` | also store all 24 probabilities, in the column `probs` |
| `no_mem_eff` | `false` | switch off xformers unpadding even when xformers is there (much slower) |
| `attn_budget` | `1073741824` | only without xformers: batches are also limited to texts × length × length ≤ this |
| `compile` | `false` | `torch.compile` the model (with dynamic shapes) |
| `log_every` | `30` | seconds between throughput lines in the step's log |
| `verbose` | `false` | a log line per task (rows, batches, seconds) |

Inside one actor (one GPU):

1. `tok_workers` **tokenizer processes** each take one whole task at a time: read the text column of its row groups, cut each text to `max_len × chars_per_token` characters, tokenize `pool_size` texts at a time, sort them by length and cut **batches** of at most `token_budget` tokens and `max_bs` texts.
2. The **GPU loop** runs the model in bfloat16 with **xformers unpadding** (padding tokens cost no work) and copies the results back while the next batch runs.
3. A **writer** puts each task's results together, writes one Parquet file and stores it in the step's folder.

#### What it writes

One Parquet file per task (zstd), without the text, exactly as the program writes it:

| Column | Type | |
|---|---|---|
| *the `keep_cols` columns* | as in the source | `id` by default |
| `row_idx` | int64 | the row's number in its **source file** (from 0): join back by (file, `row_idx`) |
| `topic_id`, `topic` | int8, text | the most likely topic: its number and its name |
| `topic_prob` | float32 | its probability |
| `topic2_id`, `topic2_prob` | int8, float32 | the second most likely topic |
| `probs` | 24 × float32 | only with `save_probs` |

The rows are in the task's order: row `n` of the result file is row `row_idx` of the source file. The file is `<file>/rgAAAAA-BBBBB.parquet` (the task's key plus `.parquet`) in the step's folder: with an output folder on the step (**Output** tab), `<backend>:<path>/<run id>/<file>/rg00000-00002.parquet`, kept after the run; without one, in the run's work area. A JSON Lines task gives `<file>.parquet`. Each result item has the field `rows`.

#### The model

`model` names a folder in IDCP storage, by default `idfp://cold/models/topic-classifier-nourl` (backend `cold`, folder `models/topic-classifier-nourl`; you see it under **Storage → cold → Folders → models**). The folder must hold the model as Hugging Face has it: `config.json`, the weights, the tokenizer files (`tokenizer_config.json`, …) and the model's own code (`modeling.py`, `configuration.py`). The release has it in its `models/topic-classifier-nourl` folder; upload it with **Storage → cold → models → Upload a folder**. The model and its code are always loaded from that folder, never from the internet, so the workers need no internet.

Where each GPU machine finds it, in this order:

1. **A copy built into the Ray image**, `/opt/idcp-models/cold__models__topic-classifier-nourl/` (another folder: the environment variable `IDFP_MODELS_BUILT_IN`). It is used, and nothing is copied, when it holds the same files as the folder in storage; also when the folder in storage is empty or missing.
2. **The machine's model cache**, `~/.cache/idfp/models/cold__models__topic-classifier-nourl-<code>` (in the Ray container `/home/ray/.cache/idfp/models/…`; another place: `IDFP_MODEL_CACHE`). The first actor on a machine that needs the model copies the folder there (the log says so); the other actors of that machine wait for it and use the same copy. `<code>` changes when the files in storage change: the next run copies the new files and removes the old copy.

With no files in storage and no built-in copy, the step fails with *model …: no files there*.

#### GPUs, CPUs and batch sizes

- **A GPU is required.** The operator always runs the model on the GPU Ray gave the actor; it has no CPU mode and no `device` parameter.
- **Strategy `ray_actors`**: each actor starts its tokenizer processes and loads the model once, then works on task after task. **Replicas** = how many GPUs work at once (one actor per GPU).
- **Resources** (the operator's defaults): `num_gpus: 1, num_cpus: 16`. The CPUs are for the tokenizer processes: `tok_workers × tok_threads` = 12 threads by default, plus the actor's own threads. If you change `tok_workers` or `tok_threads`, change `num_cpus` with them, so that Ray does not put more work on a machine than it has cores.
- **Batch size** (step, **Execution** tab) = the tasks one actor gets at a time. They go into the actor's queue and are worked on together, so the GPU keeps busy from one task to the next. The actor gets new tasks only when every task of the batch is written. Each tokenizer process works on one task at a time, so with a batch size smaller than `tok_workers`, some tokenizer processes wait: with 4 (as in the example) and 6 processes, two have nothing to do. A batch size at least `tok_workers` keeps all of them busy.
- **Memory of a worker:** each busy tokenizer process holds the text of its task (up to about `target_rows` texts), plus up to `prefetch` tokenized batches waiting for the GPU. If a worker runs out of memory, lower `target_rows`, `tok_workers` or `prefetch`.
- **GPU memory:** a batch is at most `token_budget` tokens; lower it (or `max_bs`) if the GPU runs out of memory.

Every `log_every` seconds (30) the step's log shows the program's throughput line: `docs/s`, `tok/s`, `total_docs`, `tasks`, `pad_eff` (real tokens / tokens with padding), `prefetch` (batches waiting) and `gpu_busy` (near 1 means the tokenizer processes keep up; clearly below 1 means the GPU waits for them: more `tok_workers`, a larger batch size, or a smaller `max_len`).

#### How to size a run

1. **Count the tasks.** About the total rows ÷ `target_rows`, worked out per file: every file with rows gives at least one task, and a task is never smaller than one row group. Example: 40 files of 1,000,000 rows in row groups of 100,000 rows give 400 tasks; the same files written as one row group each give 40 tasks of 1,000,000 rows (smaller tasks need smaller row groups; see `split_parquet`).
2. **Choose the GPUs.** Replicas = the free GPUs of the cluster (fewer start if fewer are free). There should be clearly more tasks than replicas × batch size, so that no GPU waits at the end while another works on a large last batch.
3. **Choose the batch size**: at least `tok_workers` (6), as above.
4. **Try a small run first.** Point `prefix` (or `include`) at one or two files and look at the log's `docs/s` and `gpu_busy`. Total rows ÷ (`docs/s` × GPUs) gives a rough time for the full run.

#### Files without the text column

`topic_tasks` reads only footers and does not look at the columns, so a file without the column `text_col` becomes tasks like any other. When `topic_classify` reads such a task, the tokenizer process stops with *KeyError: text column 'text' not in [...]* (the columns it found), and the item of that task fails; the other tasks go on and are written. A retry fails the same way. A task also fails (with another message) for a JSON Lines file in which no row has the field, for a text column that holds numbers instead of text, and for a file that `include` matches but that is neither Parquet nor JSON Lines (it is read as JSON Lines).

To avoid it:

- **Choose the files** with `include` and `exclude` on `topic_tasks`, so that only files with the text column are listed (for example `include: ["web/**/*.parquet"]`, `exclude: ["**/stats/**"]`).
- **Name the column**: set `text_col` to the column the files really have (`content`, `body`, …).
- **Files with different column names** need different steps: two `topic_tasks` steps with different `include`, each followed by its own `topic_classify` with its own `text_col`.
- **Check first:** `list_files` → `file_info` on the same folder shows each Parquet file's columns in `table.schema` (read from the footer only).

#### Worked example: example-topic-classify

The flow **`example-topic-classify`** (under **Flows**) classifies every Parquet file under `cold:/nemotron` and counts the documents per topic. It needs GPU Ray workers with the GPU image and the model in `cold:/models/topic-classifier-nourl`.

```
tasks       topic_tasks        cold:/nemotron, tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (ray_actors, 4 replicas), 4 tasks per call; output folder cold:tables/topics
   │
per_topic   aggregate_records  documents and average probability per topic
```

```yaml
params:
  backend: cold
  prefix: nemotron
  target_rows: 100000
  out_backend: cold
  out_folder: tables/topics
steps:
  tasks:
    operator: topic_tasks
    params:
      backend: ${params.backend}
      prefix: ${params.prefix}
      target_rows: ${params.target_rows}
      exclude: ["**/Nemotron-Code-Metadata/**"]   # no text column there
  topics:
    operator: topic_classify
    inputs: [tasks]
    strategy: ray_actors
    replicas: 4                       # one actor per GPU
    batch_size: 4                     # tasks per call
    resources: {num_gpus: 1, num_cpus: 16}
    params: {max_len: 512, keep_cols: id}
    output:
      backend: ${params.out_backend}
      path: ${params.out_folder}
  per_topic:
    operator: aggregate_records
    inputs: [topics]
    params:
      by: [topic]
      metrics: {docs: count, avg_prob: "avg:topic_prob"}
```

1. **`tasks`** lists every `*.parquet` file under `cold:/nemotron` and makes one item per task. Its run parameters are the flow's: the preset *benchmark: 12 files in cold:/nemotron-bench* sets `prefix: nemotron-bench` and `out_folder: tables/topics-bench`.
2. **`topics`** starts 4 actors, one per GPU. Each copies the model once per machine (or uses the image's copy), starts 6 tokenizer processes and gets 4 tasks at a time. Each task gives `cold:tables/topics/<run id>/<file>/rgAAAAA-BBBBB.parquet` with `id`, `row_idx`, `topic_id`, `topic`, `topic_prob`, `topic2_id` and `topic2_prob`.
3. **`per_topic`** reads all result files and writes one row per topic: `docs` (how many documents) and `avg_prob` (their average `topic_prob`).

To put the topics next to the texts, join a result file with its source file on `row_idx`: row `row_idx` of the source file (counted from 0). With `keep_cols: id`, joining on `id` works too.

- **transformers 5:** the model's code was written for transformers 4. The program refused transformers 5; the package instead rebuilds the few model tables transformers 5 leaves empty when loading (the rotary position tables and the position numbers), exactly as transformers 4 builds them.
- **What it needs:** the GPU image `idcp-ray-gpu-ocrfix:1.3.1` (it has PyTorch, transformers, tokenizers and xformers: nothing is installed when a run starts). Without xformers the step still runs, much slower; its log then warns *xformers unpadding disabled*.

### Example flow: example-gpu-text-models

```
list_files ─▶ text_classify ─▶ text_embed ─▶ semantic_dedup ─▶ filter_records
 (Nemotron     score: edu_score   embed: 384     dedup: 0.95,       keep: edu_score >=
  Parquet)     ray_actors × 4     ray_actors × 4  drop_vectors       params.min_score
               1 GPU each         1 GPU each      1 GPU
```

```yaml
steps:
  web_text:
    operator: list_files
    params: {backend: cold, prefix: nemotron, include: ["Nemotron-Pretraining-Dataset-sample/Nemotron-CC-*/*.parquet"]}
  score:
    operator: text_classify
    inputs: [web_text]
    strategy: ray_actors
    replicas: 4                 # how many GPUs work at once (fewer start if the cluster has fewer free)
    batch_size: 1               # one Parquet file per call
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/fineweb-edu-classifier", label_field: edu_label, score_field: edu_score}
  embed:
    operator: text_embed
    inputs: [score]
    strategy: ray_actors
    replicas: 4
    batch_size: 1
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/all-MiniLM-L6-v2"}
  dedup:
    operator: semantic_dedup
    inputs: [embed]
    params: {threshold: 0.95, drop_vectors: true}
  keep:
    operator: filter_records
    inputs: [dedup]
    params: {where: "edu_score >= ${params.min_score}"}
```

What to look at after a run: the run page shows on which worker each item of `score` and `embed` ran; the item fields show `device: cuda`; `dedup`'s fields `input_rows` and `duplicates`. The dashboard's *Ray workers* shows each GPU's use while the model steps run.

## Example operators: pdf_tools and chunk_threshold

Two example packages are installed with IDCP as **custom** operators (owned by the admin, not official). They show the shapes at work on scanned PDFs and are used by the example flows `pdf-ocr` and `example-chunk-threshold`. Copy and adapt them, or replace them with real engines.

```
list_files ─▶ pdf_text ─▶ md_chunker ─▶ chunk_score ─┬─▶ chunk_threshold (group_by: doc)
 (PDFs)        (map)        (split)        (map)       └─▶ fix_ocr (when: score < lookup.threshold) ─▶ merge_text ─▶ publish_files
```

### pdf_tools: pdf_text, md_chunker, chunk_score, fix_ocr

One package, version 1.0.1, four operators:

| Operator | Shape | Reads → writes | Parameter | Default | Does |
|---|---|---|---|---|---|
| `pdf_text` | map | `file` → `.md` | `page_marker` | `true` | the PDF's text layer as Markdown, pages separated by a blank line; with `page_marker`, each page starts with `<!-- page N -->`. Reserves 1 CPU |
| `md_chunker` | split | `text` → child items | `max_chars` | `600` | cuts the text at blank lines into chunks of about `max_chars` characters; each chunk is a child item `{"text": …}` |
| `chunk_score` | map | `json` → `.json` | | | adds `score` (0 to 1) to each chunk; written with `process_batch` |
| `fix_ocr` | map | `json` → `.json` | `dictionary` | empty (extra words added to the 12 built-in ones) | corrects typical OCR errors in the chunk's text; adds `corrected: true` and `changes` (words changed) |

What they check and fix:

- **`chunk_score`** counts suspicious words: letters mixed with digits (`c0ntract`), more than 3 letters without a vowel, and `rn` that should be `m` (`payrnent`); also words broken by a hyphen at a line end. Each costs 0.25 plus its share of the chunk: one error already gives less than 0.75; a clean chunk scores 1.
- **`fix_ocr`** joins words broken by a hyphen at a line end, collapses double spaces, turns `0`, `1`, `5` inside words that also hold letters into `o`, `l`, `s`, and `rn` into `m` when that gives a built-in word (`payment`, `amount`, `summary`, `terms`, `time`, `name`, `number`, `statement`, `assessment`, `company`, `documents`, `comment`) or one of the extra words in `dictionary`.

Watch out:

- `pdf_text` reads only the text layer (with pypdf, part of the worker image). A scanned page that is only an image gives empty text: replace `process` with an OCR engine and give the step a GPU and the `ray_actors` strategy (see [Running on Ray](/docs/running-on-ray)).
- `md_chunker` never cuts inside a paragraph: a paragraph longer than `max_chars` becomes one long chunk.
- Each chunk carries its document's key as the field `doc` (and its position as `idx`), which is what `group_by: doc` and `merge_text` use.
- `fix_ocr` is a simple stand-in for an LLM corrector: `0` → `o` also changes codes such as `A10B`. Since version 1.0.1, `dictionary` lists extra words added to the built-in list (empty by default).

### chunk_threshold

A quality threshold from the chunk scores: the average of the top N scores. *(aggregate, reads `json`, writes `.json`)*

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `score` | the field holding each chunk's score |
| `top_n` | `2` | how many of the best scores to average (0: all of them) |
| `factor` | `1.0` | multiply the average by this (e.g. 0.9: a little below the best chunks) |

With the step's **Group by** set to `doc`, it gives one threshold per document; without, one for all chunks. The output is `{"group": …, "threshold": 0.91, "top": [0.95, 0.87], "chunks": 14}` (`threshold` is `null` when no chunk has a score). The score is read from the item's fields, so no file is opened when the score is a field.

- **Example:** in `pdf-ocr`, the step `correct` (`fix_ocr`) runs only for chunks with `when: score < lookup.threshold`, where `lookup` points to this step: each chunk is compared with its own document's threshold.
- **Watch out:** it is a plain `process` aggregate (no slices): fine for thousands of chunks per group.

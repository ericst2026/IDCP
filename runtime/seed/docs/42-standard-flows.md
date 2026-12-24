# Standard flows
<!-- section: pipelines -->

IDCP installs a set of ready-made flows. You find them under **Flows**. They belong to the administrator account that IDCP makes when it is installed. Each one is small and shows one or two ideas: how to read files, how to read only new rows from a database, how to join two tables, how to run a model on a GPU. Study them to learn how to build your own flows.

How to learn from a flow:

1. **Open it** (click its name under **Flows**). The canvas shows the steps as boxes and arrows. Click a box to see its settings on the right: its operator (the code the step runs), its inputs, its parameters, and how it runs. Click an empty spot of the canvas to see the **Flow settings**: run parameters, triggers, and the **Docs** link of the flow.
2. **Read the YAML**. Switch the view to **YAML** (or **split** to see both). It is the same flow as text, and often the fastest way to see all its settings at once. See [Building flows](/docs/building-flows#yaml).
3. **Run it** and open the run page. Click a step on the run's graph to see its items, then click an item to preview its result. See [Runs](/docs/runs#the-run-page).
4. **Copy it** and change the copy. See *Making your own flow from one of these* at the end of this page.

Who may do what: a shipped flow is the admin's flow. If you are not an admin, it opens **read-only**: you can look at every setting, but you cannot change it or run it. **Save as my copy** (in the toolbar; for engineers) makes your own flow from it, with the same steps, run parameters and exports, and you are its owner. Then you can change and run your copy as you like. An admin can run the shipped flows directly. See [Owner and co-editors](/docs/building-flows#owner-and-co-editors).

**The sample data.** Most flows run on data that IDCP installs:

- **Sample PDFs** in cold storage, in the folder `scans/` (in nested folders), written as `cold:scans/`.
- **Demo MongoDB databases**, registered under **Data sources**: `demo-mongo` (a collection `orders`: order rows with `order_id`, `customer`, `amount` and `updated_at`), `crm-mongo` (a collection `customers`: four sample customers, `acme`, `globex`, `initech` and `umbrella`, with name, industry, segment and discount) and `warehouse-mongo` (empty: a place to write joined results).
- **Example tables** in `cold:tables/` (Parquet and ORC files), shown as datasets.

Some flows need more than that. The text flows read the **Nemotron sample** (Parquet files of web text and chat data) in `cold:nemotron/`; an admin copies it there, because it is not part of the install. The GPU flows need GPU Ray workers and model folders in `cold:models/`. The NeMo Curator flows need the `curator_text` operators, which an admin imports under **Operators → Import NeMo Curator**. Each section below says what its flows need.

A good order for a beginner: `example-files-to-hot`, `example-db-to-db`, `inline-pdf-report`, `example-fan-in`, `pdf-ocr` with `doc-stats`, then whatever matches your own work.

## Which flow shows what

| Flow | What it does | What to learn from it |
|---|---|---|
| **Files and PDFs** | | |
| [example-files-to-hot](#example-files-to-hot) | describes each sample PDF and publishes the descriptions | a source, a map step and a sink: the simplest complete flow |
| [example-fan-in](#example-fan-in) | three steps work on the same PDFs, one step combines their results | several inputs joined by item key (join mode **zip**) |
| [inline-pdf-report](#inline-pdf-report) | PDFs → pages → words → per document → one report | every step shape, written as inline Python |
| [example-chunk-threshold](#example-chunk-threshold) | PDFs → chunks → scores → one threshold per document | an aggregate step with **Group by** |
| [pdf-ocr](#pdf-ocr) | PDFs → text → chunks → fix weak chunks → documents again | conditions, lookups, neighbour context, merge, exports |
| **Chaining flows** | | |
| [doc-stats](#doc-stats) | counts words, lines and characters of each document `pdf-ocr` published | reading an exported dataset; starting by itself (sensor) |
| [example-asset-to-hot](#example-asset-to-hot) | copies the documents `pdf-ocr` published to hot storage | `asset_items` + `publish_files` |
| **Databases and incremental reads** | | |
| [example-db-to-db](#example-db-to-db) | reads orders, keeps the big ones, writes them to another collection | reading and writing a database; upsert by key |
| [example-incremental-read](#example-incremental-read) | copies orders, and later only the new or changed ones | `watermark_field`: reading only what is new |
| [orders-enrich](#orders-enrich) | adds a total with tax to new orders | inline Python on database rows; a run parameter |
| **Joins** | | |
| [example-lookup-join](#example-lookup-join) | adds each order's customer details, without code | `join_records` with a lookup (match all) |
| [example-join-databases](#example-join-databases) | joins two databases, updates fields, writes to a third and to Parquet | a join in code; one step feeding two outputs |
| **Web APIs** | | |
| [example-http-request](#example-http-request) | calls two web APIs for each customer, makes one CSV table | `http_request`: URL from item fields, body templates, rate limits |
| **Parquet and big tables** | | |
| [example-parquet-slices](#example-parquet-slices) | cuts big Parquet files into slices without copying, filters each | parallel work on huge files |
| [example-split-parquet](#example-split-parquet) | rewrites a Parquet table as pieces of a chosen size, kept for later | `parquet_plan` + `split_parquet`; an output folder |
| **Quality checks and training datasets** | | |
| [example-training-dataset](#example-training-dataset) | builds two training datasets from web text and chat data | quality checks; exported datasets with versions |
| **NeMo Curator** | | |
| [example-curator-review](#example-curator-review) | scores web text with 17 filters, drops nothing, shows kept and rejected rows | tuning filter limits before you drop data |
| [example-curator-paragraphs](#example-curator-paragraphs) | cleans documents paragraph by paragraph | split, filter and join back; exact dedupe |
| **GPU and models** | | |
| [example-gpu-check](#example-gpu-check) | reports which machine and GPU each worker got | GPU resources; `ray_actors` |
| [example-gpu-text-models](#example-gpu-text-models) | quality score, embedding and near-duplicate removal on web text | model operators on GPUs |
| [example-topic-classify](#example-topic-classify) | gives each row of web text a topic, then counts documents per topic | a large GPU job with an output folder |
| **Test and helper flows** | | |
| [example-make-test-parquet](#example-make-test-parquet) | writes large Parquet test files | makes the test data for the Parquet examples |
| [nemotron-dag-test](#nemotron-dag-test) | Nemotron files → file details, MongoDB and Markdown files | a test of one step feeding three |
| [nemotron-math-test](#nemotron-math-test) | filters and counts the Nemotron maths sample | a short test of filter + aggregate |
| [pdf-ocr-loadtest](#pdf-ocr-loadtest) | `pdf-ocr` on 300 generated PDFs | a load test |

## Files and PDFs

These flows read the sample PDFs in `cold:scans/`. They need nothing else.

### example-files-to-hot: describe files and publish the result

**What it does.** It lists every PDF in `cold:scans/`, describes each one (name, size, hash and more) and copies the descriptions to hot storage.

**Steps:**

- `pdfs` → `list_files` (backend `cold`, prefix `scans`, include `**/*.pdf`): one item per PDF
- `info` → `file_info`: one JSON description per PDF
- `publish` → `publish_files` (backend `hot`, path `examples/pdf-info`)

**Parameters to change:** none at flow level. Try another `prefix` or `include` on `pdfs`.

**What to look at:** the files in `hot:examples/pdf-info/<run id>/`: one JSON per PDF, in the same folder structure as the PDFs. On the run page, the **Key** of each item is the PDF's path without `.pdf`; every later step keeps that key.

**What to learn:** every flow has this pattern. A **source** makes the items, **map** steps work on each item, a **sink** writes the result outside the run. `publish_files` writes into a new folder for each run, so earlier results are never overwritten.

More: [Files: list_files, publish_files, stage](/docs/standard-operators#files-list_files), [file_info](/docs/operators-explained#file_info).

### example-fan-in: three steps on the same items, one result

**What it does.** Three steps work on the same PDFs at the same time: one describes the file, one extracts the text, one counts the pages. A fourth step takes all three results for the same PDF and makes one small record: file, size, hash, pages, words and first line.

**Steps:**

- `pdfs` → `list_files` (PDFs in `cold:scans/`)
- `info` → `file_info`, `text` → `pdf_text`, `pages` → inline code (page count with pypdf): all three read `pdfs`
- `combine` → inline code with inputs `info`, `text` and `pages`, join mode `zip`
- `publish` → `publish_files` (hot, `examples/fan-in`)

**Parameters to change:** none.

**What to look at:** one item of `combine`, and its preview. Open the code of `combine`: it receives a dict `{"info": …, "text": …, "pages": …}`, one entry per input step.

**What to learn:** with **zip**, a step with several inputs gets, for each item key, the results of all its inputs together. It only works when all inputs make the same keys (here they do: all start from `pdfs`). The opposite, one step feeding several, is `nemotron-dag-test`.

More: [Join mode](/docs/building-flows#join-mode).

### inline-pdf-report: every shape, in inline Python

**What it does.** It builds a report on all sample PDFs: pages, words and characters per document, the totals and the longest document. It uses no operators at all: every step is **inline logic**, Python saved inside the flow.

**Steps:**

- `pdfs` → inline **source**: one item per PDF under a folder of cold storage (step parameter `prefix`, default `scans`)
- `pages` → inline **split**: one child item per page, with its text
- `words` → inline **map**: words and characters of one page
- `document` → inline **merge** (merges the children of `pages`): one result per PDF
- `report` → inline **aggregate**: one report for all documents
- `save` → inline **sink**: writes the report to `hot:reports/inline-pdf-report/<run id>.json` (step parameter `folder`)

**Parameters to change:** `prefix` on `pdfs` and `folder` on `save` (step parameters, not run parameters).

**What to look at:** the item counts per step on the run's graph: few PDFs, many pages, then few documents and one report. Then the report file in hot storage.

**What to learn:** the six **shapes** (source, map, split, merge, aggregate, sink) and the small Python class each one needs. Each step's code is short; read it next to the shape table. When an inline step is useful in other flows, turn it into an operator.

More: [The step panel](/docs/building-flows#the-step-panel) (shapes), [Inline logic](/docs/building-flows#inline-logic), [Merge the children of](/docs/building-flows#merge-the-children-of), [Writing operators](/docs/writing-operators).

### example-chunk-threshold: one result per group

**What it does.** It cuts the text of each PDF into chunks, scores the text quality of each chunk, and computes one quality threshold per document: the average of its 2 best chunk scores.

**Steps:** `pdfs` (`list_files`) → `text` (`pdf_text`) → `chunk` (`md_chunker`) → `score` (`chunk_score`) → `threshold` (`chunk_threshold`, **Group by** `doc`, `top_n: 2`).

**Parameters to change:** `top_n` on `threshold`; try `factor` (for example `0.9`) as well, as `pdf-ocr` does.

**What to look at:** the items of `threshold`: one per document, each with `threshold`, the `top` scores and the number of `chunks`.

**What to learn:** an **aggregate** step turns many items into one result. Without **Group by** you get one result for all chunks; with **Group by** `doc` (a field every chunk carries) you get one result per document. This is the step `pdf-ocr` uses as a lookup.

More: [chunk_threshold](/docs/operators-explained#chunk_threshold), [Group by](/docs/building-flows#group-by), [Example operators](/docs/standard-operators#example-operators).

### pdf-ocr: a full document pipeline

**What it does.** It turns the sample PDFs into clean Markdown documents. It extracts the text, cuts it into chunks, scores each chunk, corrects only the weak chunks, and puts each document back together. It exports two datasets that other flows read: `ocr-md` (the raw text) and `scans-md` (the corrected documents).

**Steps:**

- `list` → `list_files` (PDFs in `cold:scans/`)
- `stage` → `stage`: copies each PDF into the run's warm work area, so later steps read a fast copy (`ray_tasks`, batch size 4)
- `ocr` → `pdf_text`: the PDF's text as Markdown (`ray_actors`, 2 replicas). Exported as dataset `ocr-md`
- `chunk` → `md_chunker` (`max_chars: 400`): one child item per chunk
- `score` → `chunk_score`: a score from 0 to 1 per chunk (batch size 64)
- `threshold` → `chunk_threshold` (**Group by** `doc`, `top_n: 2`, `factor: 0.9`): one limit per document
- `correct` → `fix_ocr`, only for chunks with `score < lookup.threshold`; it also gets the chunk before and after (neighbour context from `chunk`, window 1)
- `assemble` → `merge_text` (merges the children of `chunk`): one document again. Exported as dataset `scans-md`
- `publish` → `publish_files` (hot, `ocr-corpus`)

**Parameters to change:** `max_chars` on `chunk`, `top_n` and `factor` on `threshold`. The flow also has a run parameter `threshold` (0.8), but no step reads it: the limit for `correct` comes from the `threshold` step.

**What to look at:**

- On the run page, filter step `correct` by status **skipped**: these chunks were good enough and passed on unchanged. The others have `corrected: true` and `changes`.
- Click an item of `correct` and open **Lineage**: you see the chain back to the PDF.
- The datasets `ocr-md` and `scans-md` under **Datasets**. A new version appears only after a **successful run of a published version** (in the **Run** dialog choose **Run: published version**), not after a test run of the working copy.

**What to learn:** a **condition** (`when`) to compute only some items; a **lookup** to compare each chunk with its own document's limit (match group); **neighbour context**; **split** then **merge**; `ray_actors` for a step that loads something once; exports for other flows.

More: [Example: the bundled chain](/docs/building-flows#example-the-bundled-chain), [Condition](/docs/building-flows#condition), [Using another step's result](/docs/building-flows#using-another-steps-result), [Neighbour context](/docs/building-flows#neighbour-context), [pdf_tools](/docs/operators-explained#pdf_tools), [Running on Ray](/docs/running-on-ray#the-three-strategies).

## Chaining flows

These flows read the dataset `scans-md` that `pdf-ocr` exports. Run `pdf-ocr` first, as its **published version**, so that `scans-md` has a version.

### doc-stats: start when another flow has new data

**What it does.** It reads the latest version of `scans-md` and counts the words, lines and characters of each document.

**Steps:**

- `docs` → `asset_items` (`asset: scans-md`, `version: latest`)
- `stats` → inline code (`DocStats`), strategy `local`

**Trigger:** the sensor **When this dataset gets a new version** is on, for `scans-md`. So each new version of `scans-md` starts `doc-stats` by itself. A sensor does not run for a version that already exists; if `doc-stats` has not started, click **Run** yourself.

**Parameters to change:** `version` on `docs` (a number reads that version).

**What to look at:** the **Fields** of each `stats` item (`words`, `lines`, `chars`), and the trigger `sensor` on the runs it started. **Related flows** in the editor toolbar shows the chain.

**What to learn:** how one flow uses another's results, and how flows are chained without a schedule. Also: `local` runs a tiny step inside the run's driver, with no Ray task to start.

More: [Example: the bundled chain](/docs/building-flows#example-the-bundled-chain), [When this dataset gets a new version](/docs/building-flows#when-this-dataset-gets-a-new-version), [Exported datasets](/docs/datasets#exported-datasets), [asset_items](/docs/operators-explained#asset_items).

### example-asset-to-hot: copy another flow's results

**What it does.** It reads the latest version of `scans-md` and puts the Markdown files on hot storage.

**Steps:** `docs` (`asset_items`, `asset: scans-md`, `version: latest`) → `publish` (`publish_files`, hot, `examples/scans-md`).

**Parameters to change:** `version` on `docs`.

**What to look at:** `hot:examples/scans-md/<run id>/`. The item keys are the keys `pdf-ocr` gave them.

**What to learn:** a dataset exported by one flow is a source for any other flow. Unlike `doc-stats`, this flow has no trigger: it runs only when you start it.

More: [Read one in another flow](/docs/datasets#read-one-in-another-flow).

## Databases and incremental reads

These flows use the demo MongoDB data sources. To see what they wrote, open **Data sources**, then **Explore** on `demo-mongo`.

### example-db-to-db: database to database with a filter

**What it does.** It reads the orders, keeps those with an amount above 500, and writes them to the collection `big_orders`.

**Steps:**

- `orders` → `datasource_read` (`datasource: demo-mongo`, `target: orders`, `page_size: 20`): one item per page of 20 rows
- `big` → `filter_records` (`where: amount > 500`)
- `save` → `datasource_write` (`demo-mongo`, `target: big_orders`, `key: [order_id]`)

**Parameters to change:** `where` on `big` (for example `amount > 300`), `page_size` on `orders`.

**What to look at:** `big_orders` in **Explore**. Run the flow twice: the collection still holds each order once.

**What to learn:** a database is read in **pages** (each page is one item), and `datasource_write` with a `key` **upserts**: a row with the same `order_id` is replaced, not added again. So running again is safe.

More: [Reading and writing data](/docs/standard-operators#reading-and-writing-data), [datasource_read](/docs/operators-explained#datasource_read), [datasource_write](/docs/operators-explained#datasource_write), [filter_records](/docs/operators-explained#filter_records).

### example-incremental-read: read only what is new

**What it does.** It copies the orders to `orders_copy`. The first run reads every order. Later runs read only orders whose `updated_at` is newer than what the last run saw.

**Steps:**

- `changed` → `datasource_read` (`demo-mongo`, `orders`, `watermark_field: updated_at`, `page_size: 25`)
- `copy` → `datasource_write` (`demo-mongo`, `target: orders_copy`, `key: [order_id]`)

**Parameters to change:** `page_size`. The `watermark_field` must be a field that grows when a row is added or changed.

**What to look at:** the number of `changed` items in the first run and in the next one. Note that the highest value read (the **watermark**) is saved only by a **successful run of a published version**; test runs of the working copy read everything each time.

**What to learn:** a flow that runs every night should not read the whole table every time. A watermark field is the simple way.

More: [Reading only what is new](/docs/data-sources#reading-only-what-is-new).

### orders-enrich: change rows with inline Python

**What it does.** It reads new orders (with a watermark), adds a total with tax and a size, and writes the result to `orders_enriched`.

**Steps:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 20`, `watermark_field: updated_at`)
- `enrich` → inline code (`EnrichOrders`): for each row, `total_with_tax` = amount × (1 + `tax_rate`), and `size` is `large` above 500, else `small`
- `save` → `datasource_write` (`demo-mongo`, `target: orders_enriched`, `key: [order_id]`)

**Parameters to change:** the run parameter `tax_rate` (default `0.1`). The step `enrich` reads it as `${params.tax_rate}`.

**What to look at:** `orders_enriched` in **Explore**: `order_id`, `customer`, `amount`, `total_with_tax`, `size`, `updated_at`.

**What to learn:** inline code with `input_kind = "records"` gets the rows of one page and returns new rows. A **run parameter** lets you change a value for one run without editing the flow. Because of the watermark, once a published run has saved it, later runs only read new or changed orders: a new `tax_rate` reaches only those.

More: [Run parameters](/docs/building-flows#run-parameters), [Inline logic](/docs/building-flows#inline-logic).

## Joins

These flows join the orders (`demo-mongo`) with the customers (`crm-mongo`), two different data sources.

### example-lookup-join: a join without code

**What it does.** It adds the customer's name, segment, discount and industry to every order and makes one CSV table.

**Steps:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`)
- `customers` → `datasource_read` (`crm-mongo`, `customers`): a second source
- `join` → `join_records` with input `orders` and a lookup on `customers`, match **all** (`on: customer`, `how: left`, `columns: [name, segment, discount, industry]`, `suffix: _customer`)
- `table` → `combine_records` (`sort_by: [order_id]`, `format: csv`)

**Parameters to change:** `how` (`inner` keeps only orders with a customer), `columns`.

**What to look at:** the preview of the one `table` item; the `matched` and `unmatched` fields of the `join` items.

**What to learn:** the small table (customers) is given to the step as a **lookup, match all**: every worker loads it once and joins every page of orders with it. `combine_records` puts all pages into one table.

More: [join_records](/docs/operators-explained#join_records), [Match all](/docs/building-flows#match-all).

### example-join-databases: join, update, write to two places

**What it does.** It joins each order with its customer from the CRM database, computes a net amount and a size band, writes the rows to a third database (`warehouse-mongo`, collection `orders_by_customer`) and also saves them as one Parquet file. It reads the orders with a watermark, so later runs only handle new or changed orders.

**Steps:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`, `watermark_field: updated_at`)
- `join` → inline code: loads the customers once per worker (`ctx.datasource`; the step lists `crm-mongo` in its `uses`) and adds `customer_name`, `industry`, `segment`, `discount`
- `update` → inline code: `net_amount`, `band` (`large`, `medium`, `small`), `updated_by`; removes MongoDB's `_id`
- `to_warehouse` → `datasource_write` (`warehouse-mongo`, `orders_by_customer`, `key: [order_id]`)
- `table` → `combine_records` (`format: parquet`), then `parquet` → `publish_files` (hot, `examples/joined-orders`)

**Parameters to change:** the step parameters of `join` (`crm`, `table`, `key`).

**What to look at:** `orders_by_customer` in **Explore** on `warehouse-mongo`; the Parquet file in `hot:examples/joined-orders/<run id>/`.

**What to learn:** code that opens a data source itself must declare it in `uses`; one step (`update`) can feed two branches. Compare it with `example-lookup-join`, which does the join without code.

More: [the worked example](/docs/standard-operators#worked-example-join-two-databases) (step by step, with what happens on the second run).

## Web APIs

### example-http-request: call an API for each item

**What it does.** For four sample customers, it calls a credit-check service (GET) and a text service (POST), adds both answers to each customer, and makes one CSV table. Both services are IDCP's own small demo API, so the flow needs no outside service.

**Steps:**

- `customers` → inline source: one start item
- `per_customer` → inline **split**: one item per customer (`customer`, `name`)
- `credit` → `http_request` (`GET`, `url: "{idcp_api}/api/v1/demo/credit/{customer}"`, `out_field: credit`, `concurrency: 4`, `rate_per_s: 20`, `retries: 3`)
- `name_words` → `http_request` (`POST` to `{idcp_api}/api/v1/demo/text-stats`, `body: template`, `body_template: {text: "{name}"}`, `response_field: words`, `out_field: name_words`)
- `table` → `combine_records` (`sort_by: [customer]`, `format: csv`)

**Parameters to change:** `concurrency` (requests at once per worker), `rate_per_s` (requests per second per worker), `retries`. For a real service, change `url`, and put a token in `headers` as `{secret:NAME}`, never as plain text.

**What to look at:** the preview of the `table` item: each customer with its `credit` answer and `name_words`.

**What to learn:** `{field}` in a URL or body template takes the value from the item. `out_field` says where the answer goes, `response_field` keeps only part of it. For your own data, start with `datasource_read` and `rows_to_items` (one item per row) instead of the inline steps.

More: [http_request](/docs/operators-explained#http_request).

## Parquet and big tables

These flows read Parquet files under a folder. By default they read the Nemotron sample in `cold:nemotron/`. The preset **test data (example-make-test-parquet)** reads the large test files that [example-make-test-parquet](#example-make-test-parquet) writes to `warm:test-parquet/` instead (run that flow first). Pick the preset in the **Run** dialog.

### example-parquet-slices: cut big files without copying

**What it does.** It cuts every Parquet file under a folder into **slices** of whole row groups (about `target_mb` each) without copying anything, then filters each slice on its own, in parallel on the cluster.

**Steps:**

- `slices` → `parquet_slices` (`backend`, `prefix`, `target_mb` from the run parameters): one item per slice
- `keep` → `filter_records` (`where: ${params.where}`, `format: parquet`, batch size 1)

**Run parameters:** `backend` (`cold`), `prefix` (`nemotron`), `target_mb` (`256`), `where` (`text != ''`).

**What to look at:** how many `slices` items a few large files give; each `keep` item is the filtered rows of one slice.

**What to learn:** a big file does not have to be split on disk to be processed in parallel. Use slices when you only keep the results; the source files are read in place. The slices are read from the source folder, so put it on storage the workers read fast.

More: [parquet_plan and parquet_slices](/docs/operators-explained#parquet_plan).

### example-split-parquet: resize a table and keep it

**What it does.** It rewrites every Parquet file under a folder as pieces of about `target_mb`, numbered as one table (`part-000000.parquet`, `part-000001.parquet`, …), in an output folder that later flows can use.

**Steps:**

- `plan` → `parquet_plan`: reads only the files' footers and decides the numbers of each file's pieces
- `split` → `split_parquet` (`compression: same`, batch size 1), with an **output folder**: `output: {backend: ${params.out_backend}, path: ${params.out_folder}}`

**Run parameters:** `backend` (`cold`), `prefix` (`nemotron`), `target_mb` (`256`), `out_backend` (`cold`), `out_folder` (`tables/resized`).

**What to look at:** the output folder `<out_backend>:<out_folder>/<run id>/` on the **Storage** page, and the size of the pieces.

**What to learn:** **Write to an output folder** on the step that makes the files: they are written once, where you keep them, and the run cleanup leaves them. No `publish_files` step is needed. Compare with `example-parquet-slices`.

More: [split_parquet](/docs/operators-explained#split_parquet), [Output](/docs/building-flows#output).

## Quality checks and training datasets

### example-training-dataset: publish checked, versioned datasets

**What it does.** From the Nemotron sample it builds two datasets for training a language model: text rows for pre-training, and chat conversations (`messages`) for fine-tuning. Each is checked for quality, exported as a dataset, and published as files. Needs the Nemotron sample and the `curator_text` operators.

**Steps (two branches):**

- Pre-training: `web_text` (`list_files`, CC-High-Quality and CC-MATH files) → `clean` (`curator_text_modify`) → `filter` (`curator_text_filter`) → `dedupe` (`curator_text_exact_dedup`) → `pretrain` (`reshape_records`, keeps `id` and `text`; quality checks) → `publish_pretrain` (`publish_files`, warm, `training/pretrain`)
- Fine-tuning: `sft_text` (`list_files`, the SFT files) → `to_chat` (inline code: text to `messages`; quality checks) → `publish_sft` (`publish_files`, warm, `training/sft`)
- Exports: `pretrain` as dataset `training-pretrain`, `to_chat` as `training-sft`

**Parameters to change:** the filters of `filter`; the limits of the checks.

**What to look at:** the **Quality checks** list on the run page (for example `min_rows`, `unique` on `text`, `text_length`, and `max_pii` as a warning). After a successful run of the published version, the two datasets have a new version under **Datasets**.

**What to learn:** checks with severity *error* fail the run, and then no new dataset version is made; *warning* checks only report. Each successful published run adds one version, which a training job can read.

More: [the worked example](/docs/standard-operators#worked-example-publish-a-training-dataset), [Quality checks](/docs/building-flows#quality-checks), [Data quality](/docs/data-quality).

## NeMo Curator

These two flows use the `curator_text` operators on the Nemotron sample (the CC-High-Quality and CC-MATH files). An admin imports the operators under **Operators → Import NeMo Curator**; until then the flows cannot run. They show that **one** step can run many filters or modifiers, listed in order.

### example-curator-review: try the limits before dropping anything

**What it does.** It cleans the text with six modifiers, then scores every row with 17 filters **without dropping any**, and shows the rows that would be kept and those that would be rejected side by side.

**Steps:** `web_text` (`list_files`) → `clean` (`curator_text_modify`, six modifiers, result in a new column `clean_text`) → `score` (`curator_text_filter`, `mode: annotate`, 17 filters) → `kept` (`filter_records`, `kept == true`) and `rejected` (`filter_records`, `kept == false`).

**Parameters to change:** the filter limits in `score`.

**What to look at:** a file of `rejected`: each row has a score per filter and `rejected_by`, the filter that would drop it. The `dropped_<Filter>` fields of `score` count what each filter would remove.

**What to learn:** annotate first, look at what would be thrown away, adjust the limits, and only then switch to `mode: drop`.

More: [example-curator-review](/docs/standard-operators#example-curator-review) (with the numbers of a test run).

### example-curator-paragraphs: clean inside documents

**What it does.** It splits each document into paragraphs, cleans and filters the paragraphs, joins the good ones back into documents, and removes identical documents.

**Steps:** `web_text` (`list_files`) → `ids` (`curator_text_add_id`, `doc_id`) → `paragraphs` (`curator_text_split`, `separator: "\n"`) → `tidy` (`curator_text_modify`) → `good_paragraphs` (`curator_text_filter`, `mode: drop`, five filters) → `documents` (`curator_text_join` by `doc_id`) → `dedupe` (`curator_text_exact_dedup`, `add_hash: true`; checks `min_rows`, `not_null` and `unique` on `doc_id`, `unique` on `_hash`).

**Parameters to change:** `min_words` of `WordCountFilter` in `good_paragraphs` (it is 3, because a paragraph is short).

**What to look at:** the row counts of `paragraphs` and `good_paragraphs`, and the checks of `dedupe`.

**What to learn:** a document can be kept without its bad parts. Limits must fit the size of what you filter.

More: [example-curator-paragraphs](/docs/standard-operators#example-curator-paragraphs), [NeMo Curator text operators](/docs/standard-operators#nemo-curator-text-operators).

## GPU and models

These flows need **GPU Ray workers** running the GPU image (`idcp-ray-gpu-ocrfix`). The model flows also need the model folders in `cold:models/`. On a cluster without GPUs they cannot start.

### example-gpu-check: is every GPU there?

**What it does.** It makes `count` empty work items and runs a GPU step on them. For each item, it reports the machine, the GPU Ray gave the worker, and what `nvidia-smi` says about it (name, memory, use). Run it after adding a GPU machine or a new Ray image.

**Steps:**

- `tasks` → inline source: `count` items
- `gpu` → inline code, `ray_actors`, **Replicas** 2, batch size 1, 1 GPU and 1 CPU per actor

**Parameters to change:** the run parameter `count` (default `4`); **Replicas** on `gpu` (set it to the number of GPUs).

**What to look at:** the preview of each `gpu` item: `host`, `ray_gpu_ids`, `gpu`, `uuid`, `memory_used_mib`, `util_percent`. Every GPU should appear, once per actor.

**What to learn:** how a step reserves a GPU (`resources: {num_gpus: 1}`), and how `ray_actors` start a fixed number of long-lived workers that run `setup()` once.

More: [CPUs and GPUs per task](/docs/running-on-ray#cpus-and-gpus-per-task), [ray_actors](/docs/running-on-ray#ray_actors).

### example-gpu-text-models: models on web text

**What it does.** On the Nemotron web text, it gives each row a quality score, then a vector (embedding), removes near-duplicates across all files, and keeps rows with a score of at least `min_score`. Needs the models `fineweb-edu-classifier` and `all-MiniLM-L6-v2` in `cold:models/`.

**Steps:** `web_text` (`list_files`) → `score` (`text_classify`, `edu_score`; `ray_actors`, 4 replicas, 1 GPU each) → `embed` (`text_embed`, `embedding`; `ray_actors`, 4 replicas, 1 GPU each) → `dedup` (`semantic_dedup`, `threshold: 0.95`, `drop_vectors: true`; 1 GPU) → `keep` (`filter_records`, `edu_score >= ${params.min_score}`).

**Parameters to change:** the run parameter `min_score` (default `2`); `threshold` on `dedup`; the replicas (how many GPUs work at once).

**What to look at:** on which worker each `score` and `embed` item ran, the field `device: cuda`, and `dedup`'s fields `input_rows` and `duplicates`.

**What to learn:** a model step runs as `ray_actors` so each actor loads the model once onto its GPU. The `model` parameter names a folder in IDCP storage; the workers copy it, so they need no internet.

More: [Example flow: example-gpu-text-models](/docs/standard-operators#example-flow-example-gpu-text-models), [text_classify](/docs/operators-explained#text_classify), [text_embed](/docs/operators-explained#text_embed), [semantic_dedup](/docs/operators-explained#semantic_dedup).

### example-topic-classify: a large GPU job

**What it does.** It gives every row of Parquet web text its topic, with the `topic_classify` program on Ray, then counts the documents per topic. Needs the model `topic-classifier-nourl` in `cold:models/`.

**Steps:**

- `tasks` → `topic_tasks`: cuts each Parquet file into tasks of whole row groups (about `target_rows` rows each); nothing is copied. It leaves out the sample's `Nemotron-Code-Metadata` folder, whose files have no text column
- `topics` → `topic_classify` (`ray_actors`, 4 replicas, batch size 4, 1 GPU and 16 CPUs each; `max_len: 512`, `keep_cols: id`), with an output folder
- `per_topic` → `aggregate_records` (by `topic`: `docs` = count, `avg_prob` = average of `topic_prob`)

**Run parameters:** `backend` (`cold`), `prefix` (`nemotron`), `target_rows` (`100000`), `out_backend` (`cold`), `out_folder` (`tables/topics`). The preset **benchmark** reads `cold:nemotron-bench/` instead.

**What to look at:** the result files in the output folder (one Parquet file per task, with `row_idx`, `topic`, `topic_prob`, …), the throughput lines in the step's log, and the counts of `per_topic`.

**What to learn:** how a big GPU program runs as a flow: tasks from the source, one actor per GPU, results kept in an output folder.

More: [Topic classify](/docs/topic-classify), a page of its own: what you need, running this flow, speed and troubleshooting; and [topic_tasks and topic_classify](/docs/standard-operators#topic_tasks).

## Test and helper flows

These flows test IDCP or make test data. They are not the best place to start learning.

### example-make-test-parquet: make Parquet test data

Writes `count` Parquet files of about `target_gb` GB each into `target` (columns `id`, `file`, `group`, `value`, `created_at` and a `text` column of random filler letters). The default makes 4 files of 0.25 GB in `warm:test-parquet/`; the preset **large: 12 files of 1.1 GB** makes about 13 GB. Steps: an inline source (`files`, one item per file) → an inline step that writes one file per task (`make`, `ray_tasks`, 2 CPUs). The Parquet examples above read these files with their preset **test data**. Make sure the storage has room before you run the large preset.

### nemotron-dag-test: one step feeding three

Lists the Nemotron Parquet files (run parameter `folder`), copies them to warm storage (`stage`), then three steps read the copies: `info` (`file_info` with `records: true`: details per file and per record), `to_mongo` (`datasource_write` into `nemotron-mongo`, one collection per file) and `to_md` (`records_to_files`: one Markdown file per record). It is the reverse of `example-fan-in`. Note that it writes every record of the sample twice: into MongoDB and as Markdown files.

### nemotron-math-test: filter and count

Lists the Nemotron Parquet files, keeps the rows with `metadata.finemath_int_scores >= 4` (`filter_records`) and counts them per score with their average `metadata.finemath_scores` (`aggregate_records`). A short test; it shows that field names can reach inside nested objects with dots.

### pdf-ocr-loadtest: pdf-ocr on many PDFs

The same steps as `pdf-ocr`, on 300 generated PDFs (5,447 pages) in `cold:loadtest/`, published to `hot:loadtest-corpus`. It exports no datasets. The PDFs are not installed: an admin generates them first (see the install guide). Use it to measure how long the pipeline takes on your cluster.

## Making your own flow from one of these

1. **Pick the closest flow** in the table above and open it.
2. **Copy it.** If you are not an admin, click **Save as my copy** and give your copy a name. An admin, who owns the shipped flows, does not see that button: make a **New flow**, open the **YAML** view of the shipped flow, and paste its YAML into the new flow's YAML view.
   - A copy does not take over the triggers: the sensor of `doc-stats` is off in a copy. Turn it on in your copy's **Flow settings**.
   - Only one flow may export a given dataset name. A copy of a flow with exports (`pdf-ocr`, `example-training-dataset`) is refused while the exports keep their names ("dataset … is already exported by flow …"). Paste its YAML into a new flow and give the exports new names, or remove them, before you save.
   - A copy has its own watermarks: its first run reads every row again.
3. **Change your copy**: your folder in `list_files`, your data source in `datasource_read`, your own filters. Values that change from run to run belong in **run parameters**, not in a second copy.
4. **Test it.** **Run** with **Sample** to try the first few items in seconds; fix, save and run again. Unchanged steps are reused from the cache.
5. **Publish version** when it works. Schedules, sensors and exported datasets use only published versions.

More: [Your first flow](/docs/your-first-flow), [Save, run, publish](/docs/building-flows#save-run-publish), [Run parameters](/docs/building-flows#run-parameters).

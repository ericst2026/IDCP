# Concepts
<!-- section: start -->

The words used everywhere in IDCP, each with a short example. Read this page once; the other pages assume it.

| Area | Words on this page |
|---|---|
| Data pipelines | flow, step, item, shapes, run, ledger, cache, working copy and versions, official and custom operators, triggers |
| Data connections | storage tiers, data sources, watermarks |
| Data catalog | datasets, quality checks, freshness, lineage |
| People | roles, owners and co-editors, notifications |

## Flow, step, item

### Flow

A **flow** is a graph of **steps**: data goes in at the top, each step does one thing to it, results come out at the bottom. You draw it in the flow editor (or write it as YAML). A flow has an **owner** (the person who made it), optional co-editors, **run parameters** (values each run can change, such as a folder name), and **triggers** (a schedule, or a new version of an exported dataset).

```
files ──▶ text ──▶ chunks ──▶ score ──▶ documents ──▶ publish
```

### Step

A **step** is one box of the flow. It has:

| Part | What it is | Example |
|---|---|---|
| **id** | its name in this flow; also the folder its outputs go to. Any language; no `/`, `.` or `$`; at most 100 characters | `clean` |
| **logic** | a registered **operator** (`clean_text`) or **inline** Python saved with the flow | `clean_text`, version `1.0.0` |
| **inputs** | the steps it reads from (a source has none) | `[files]` |
| **params** | the operator's settings for this step | `{"lowercase": true}` |
| **condition** (`when`) | optional: which items it works on | `size > 2000` |
| **execution** | how it runs on the cluster (strategy, batch size, CPUs…) | see [Running on Ray](/docs/running-on-ray) |

A step with **several inputs** joins them: **zip** (the default) makes one unit per key that is present in **every** input, so the step sees `{input_a: …, input_b: …}` for the same key; **union** passes every item of every input on its own.

### Item

An **item** is one unit of work: usually one file, one database page or one record batch. A step turns each input item into output. The ledger tracks every item on its own, so one bad file does not stop the other 9,999.

Each item has:

- a **key** that names it, e.g. `invoices/2026/0001`. Keys flow through the steps, so outputs mirror the input folder tree: the output of step `clean` for that item is stored as `runs/<run id>/clean/invoices/2026/0001.json`.
- an **output**: the file the step wrote (JSON, Markdown, Parquet…).
- **fields**: small values taken from the output, used by conditions and summaries. When an operator returns a dict, its numbers, true/false values and short texts (up to 64 characters) become fields: `{"score": 0.62, "lang": "en"}`.
- **meta**: facts the source recorded, e.g. `size`, `ext` and `name` of a listed file. Conditions can use them too.

Keys change only where the shape says so: a **split** gives its children keys under the parent's: `<parent key>/0000`, `<parent key>/0001`… (or `<parent key>/<value>` when it splits by a field); a **merge** gives the parent's key back; an **aggregate** names its result `all`, or by the group's value.

Example: `list_files` on `scans/` makes the item `2023/contracts/nda` (the file `scans/2023/contracts/nda.pdf`). `file_info` makes an item with the same key and fields like `size: 52311`.

## Shapes: how items flow through a step

Every operator has a **shape**: the rule for how many items go in and come out. The editor shows it on each box.

| Shape | In → out | Example |
|---|---|---|
| **source** | nothing → many items | `list_files`, `datasource_read` |
| **map** | 1 item → 1 output | `filter_records`, `clean_text` |
| **split** | 1 item → many child items | `split_records` (a table into chunks), `split_parquet` (big Parquet files into pieces), `unzip_files` |
| **merge** | the children of one parent → 1 output | `merge_text` (chunks back into a document) |
| **aggregate** | all items (or one group) → 1 output | `aggregate_records`, `combine_records` |
| **sink** | 1 item → written outside the run | `datasource_write`, `publish_files` |

Steps start as soon as their input items exist (streaming); an **aggregate** waits until its input step is complete.

More about each:

- **source**: takes no inputs. It lists what is there (files, table partitions, an exported dataset's items) and makes one item per thing found. A source runs fresh in every run, so new files are always found.
- **map**: the most common shape. One output per input item, same key. Example: `clean_text` turns `a.txt` into a cleaned `a.txt`.
- **split**: one item becomes many children. Example: a 10,000-row table split into 10 chunks of 1,000 rows: keys `sales/0000` to `sales/0009`. The steps after it work on each chunk separately, in parallel.
- **merge**: undoes a split. It names the split step it belongs to (**Merge the children of**, `group_of`) and waits, **per parent**, until all children of that parent are finished; then it makes one output with the parent's key. Other parents do not wait for each other.
- **aggregate**: one result for the whole input step, or one per group with **Group by** (`group_by: category` gives one result per value of the `category` field). It starts only when its input step has finished every item. If an input item failed for good, the aggregate does not run (its result would be wrong): it becomes `upstream_failed`. The exception is a flow with **tolerated failed items**: when the failed share of the input step is within the tolerance, the aggregate runs on the items that succeeded.
- **sink**: writes each item somewhere outside the run (a database, a published folder). Its output in the run is a short record of what it wrote (for `datasource_write`: the target and the number of rows).

## Runs and the ledger

A **run** executes a flow. The **ledger** stores one record per (run, step, item): `pending → running → done | failed`, plus `skipped` (a condition was false), `reused` (taken from the cache) and `upstream_failed` (an input failed). This is what makes pause, resume, retry and lineage possible.

| Status | Meaning |
|---|---|
| `pending` | waiting to be handed to a worker |
| `running` | a worker has it now |
| `done` | computed in this run |
| `reused` | not computed: the same result was in the cache |
| `skipped` | the step's condition was false; the input is passed on unchanged to the next step |
| `failed` | failed on every attempt (3 by default); the error is kept |
| `upstream_failed` | not tried, because something it needs failed |

What a run is made of:

- **What runs**: the working copy (the **Run** button in the editor), or a published version (schedules, sensors, **Re-run with latest published version**).
- **Parameters**: the flow's defaults, or other values for this run only.
- **The lock**: at the start, IDCP pins the exact operator versions, code and parameters the run uses. Publishing a new operator version later does not change a running run.
- **Status**: `queued`, `running`, `paused`, `succeeded`, `failed`, `cancelled`. A run succeeds when no item failed, or when no step has more failed items than the flow's **tolerated failed items** allow (and no quality check of severity *error* failed).

Example: a run of a 3-step flow over 1,000 files has 3,000 ledger records. Pause it at 600 done, resume tomorrow: it continues with the 400 that are left. Two items failed? **Retry failed items** runs only those two (and what depends on them).

See [Runs](/docs/runs) for the run page.

## The cache

When an item's **input, operator version and parameters** are the same as in an earlier run, its earlier output is **reused** instead of computed again. Changing one parameter recomputes that step and everything after it, nothing before it. Non-repeatable operators (e.g. LLM calls) declare `deterministic = False` and are not cached.

### What makes the cache key

An item's cache key is made of three parts. If all three are the same as for an item computed before, the old output is used.

| Part | Contains | Changes when |
|---|---|---|
| **the step's signature** | the operator's name and version (or the code's fingerprint for inline steps and working copies), the step's parameters after defaults and run parameters are filled in, the shape, the input and output kinds, and the join, neighbour context, `group_of`, `group_by` and slice size if set | you pick another version, change a parameter, edit inline code |
| **the item key** | e.g. `invoices/2026/0001` | a file is renamed or moved |
| **the input fingerprint** | for a listed file: its storage tag (or size and modification time); for any other item: the SHA-256 of the output it reads; for a step with a lookup, also the looked-up values (match all: the whole lookup step's result, so any change there computes every item again) | the content changes |

Not part of the key: the step id, the flow, the run, the **Execution** settings (strategy, batch size, CPUs), quality checks, and the condition (`when` decides *whether* an item runs, before the cache is asked). So the cache is shared: a second flow with the same step on the same files reuses the first flow's results.

### When an item is reused, and when not

- Run the same flow twice on unchanged files: every item after the source is `reused`. The source itself lists again (shown as `done`), which is quick.
- Change a parameter of step `score`: `score` recomputes every item. The steps after it recompute only items whose input **really changed**: if a new `score` output is byte for byte the same as before, the next step reuses its result.
- One new file in the folder: only that file runs through the flow; the other files are reused.
- An aggregate is reused when its group has the same members with the same outputs; a parallel aggregate recomputes only the **slices** whose members changed.

The cache is **not** used when:

- the operator says `deterministic = False` and the step's **Item cache** is left at *default* (set it to *on* to cache anyway);
- the step's **Item cache** is *off*;
- the run was started with **Recompute from** a step (that step and those after it) or **ignore the cache for every step**;
- the earlier run's files were deleted (deleting a run's files also removes its cache entries).

## Working copy and versions

- **Save** keeps a flow's (or operator's) **working copy**: any time, as often as you like, no version.
- **Publish version** makes the next **immutable** version. Schedules and sensors run only published flow versions; published flows use only published operators.
- Every run keeps a **snapshot** of exactly what it ran, so old runs always show their own graph, even after many edits.

More detail:

| | Working copy | Published version |
|---|---|---|
| made by | **Save** | **Publish version** (with a message) |
| changes | whenever someone saves | never |
| how many | one per flow or operator | v1, v2, v3… |
| run by | the **Run** button in the editor (it saves first) | schedules, sensors, **Re-run with latest published version** |
| adds versions of exported datasets | no | yes, when the run succeeds |

- Publishing a flow that did not change since the last version makes no new version.
- A flow step chooses its **operator version** on the **Logic** tab: empty = the latest active version when the run starts; `1.2.0` = exactly that one; `^1` = the latest 1.x. The run's lock records which version was used.
- To try an operator's working copy before publishing it, a flow's working copy can use `name@draft`. A flow that uses `@draft` cannot be published: publish the operator first.
- A bad operator version can be **yanked**: runs that ask for it exactly are refused, and "latest" skips it.

Example: you publish `invoice-import` v1 and schedule it nightly. Next week you add a step and save: the nightly run still uses v1. You test the working copy with **Run**; when it works, **Publish version** makes v2, and the next nightly run uses v2.

## Official and custom operators

New operators are **custom** (owned by their author). An **admin** marks an operator **official** when it is vetted; then only admins publish its versions. The standard library is installed official.

| | Custom | Official |
|---|---|---|
| who made it | any engineer | an admin published it as official, or marked it official later |
| who publishes new versions | its owner, its co-editors and admins | admins only |
| badge in the editor | *custom* | *official* |
| meant for | your own team's needs, experiments | shared, reviewed building blocks |

Both kinds are used the same way in flows. Example: `jsmith` writes `fix_dates` (custom). After review, an admin marks it official; from then on `jsmith` can still use it, but a change needs an admin to publish it. See [Writing operators](/docs/writing-operators) and [Standard operators](/docs/standard-operators).

## Exported datasets (chaining flows)

A flow can **export** a step's results as a dataset of kind **exported**: each successful run of a published version adds a **version**. Other flows read it (`asset_items`) or start automatically when it gets a new version. This chains flows together. Exported datasets were earlier called *data assets*.

- Export: the step's **Output** tab → **Export as dataset** → a name, e.g. `scans-md`.
- Only runs of a **published version** that **succeed** add a version; working-copy runs never do.
- A version points to the run's results (no copy) and never changes.
- Example: `pdf-ocr` exports `scans-md`; `doc-stats` reads `scans-md` (latest) with `asset_items` and is started each time `scans-md` gets a new version.

See [Datasets](/docs/datasets), *Exported datasets*.

## Triggers

A **trigger** starts a run without anyone pressing **Run**. A flow can have none, one or both kinds:

| Trigger | Starts a run | Example |
|---|---|---|
| **Schedule** | at fixed times, written as a cron expression (five fields) | `0 2 * * *`: every night at 02:00 |
| **New dataset version** (sensor) | when an exported dataset gets a new version (*When this dataset gets a new version*) | `doc-stats` runs each time `pdf-ocr` adds a version of `scans-md` |

- A triggered run always uses the **latest published version** of the flow and the default run parameters. A flow with no published version is never triggered.
- Triggers are switched on and off in **Flow settings**, and saved at once.
- On the **Runs** page, the **Trigger** column shows *manual*, *schedule* or *sensor*.

See [Building flows](/docs/building-flows), *Triggers*.

## Storage tiers

Storage backends are labelled **cold** (raw data), **warm** (run work areas) and **hot** (published results). The labels are for people; you can register as many backends of each kind as you need.

| Tier | Holds | Typical use | In the local setup |
|---|---|---|---|
| **cold** | raw input, kept long, rarely changed | scanned documents, exports from other systems | backend `cold` (object store) |
| **warm** | each run's step outputs | `runs/<run id>/<step>/<key>.json` | backend `warm` (object store) |
| **hot** | finished results others read | a published folder of Markdown files | backend `hot` (shared folder) |

- Steps name the backend they read or write in their **Params** (`backend: cold`).
- Where a run writes its step outputs (its **work storage**): the flow's setting in Flow settings, else the platform default (Admin → Settings), else `warm`.
- A run's files can be deleted later to free space (see [Runs](/docs/runs)); the ledger keeps the record.

See [Storage](/docs/storage).

## Data sources

A **data source** is an outside system that flows read from or write to **by name**: a database, a warehouse, a search index, a queue, an object store, a file server or an API. An admin or engineer registers it once (where it is, how to sign in) and gives it a name. Flows then just say `datasource: shop-pg`.

- **Connectors.** Each kind of system has a **connector** with its own form: PostgreSQL, MySQL, MongoDB, S3, SFTP, Kafka and many more.
- **Passwords stay in IDCP.** Flows built from standard steps never show them.
- **Who may use it.** Each data source has a setting: *everyone who runs flows*, or *only runs started by an admin*. A run only gets the data sources its flow names.
- **Storage is different.** IDCP's own file areas (cold, warm, hot) are **storage backends**, not data sources.

**Watermarks: reading only what is new.** A step that reads a table can remember the highest value it has seen in a column, for example `updated_at`. The next run reads only rows above that value, and the watermark moves only when a run of a published version succeeds. So a failed run reads the same rows again next time.

Example: `orders-sync` reads `shop-pg` table `orders` with the watermark column `updated_at`. Monday's run reads 1,200,000 rows. Tuesday's run reads only the 3,500 rows changed since.

See [Data sources](/docs/data-sources).

## Datasets

A **dataset** is a place where data lives, as the data catalog lists it. There are four kinds:

| Kind | What it is | Identifier |
|---|---|---|
| **Table** | a table, collection or index of a data source | `ds:shop-pg/orders` |
| **Folder** | a folder of a storage backend | `st:hot/reports/daily` |
| **File folder** | a folder of a file data source, such as S3 or SFTP | `dsf:partner-sftp/incoming` |
| **Exported** | a flow step's results that other flows read, with versions (earlier called a *data asset*) | `asset:scans-md` |

- **How they get there.** Datasets are added **automatically** when a run of a published flow reads or writes them. An engineer can also **add one by hand**, for example a table no flow uses yet.
- **What each one has:** **owners** (the people responsible), **tags**, a **schema** (its fields and types, with alerts when it changes), **quality checks**, a **freshness** rule, and the flows that read and write it.
- **Where.** Sidebar → **Data catalog → Datasets**. The catalog is always on for everyone.

See [Datasets](/docs/datasets).

## Quality checks

A run can succeed and still produce bad data: an empty table, missing values, duplicates. A **quality check** is a rule about the data that catches this, for example *at least 1,000 rows*, *`order_id` is unique* or *`status` is one of paid, refunded, pending*.

| | Where it is set | Checks |
|---|---|---|
| **Step check** | the step's **Checks** tab in the flow editor | the data of that step |
| **Dataset check** | the dataset's **Quality** tab | the dataset, whichever flow writes it |

- **When they run.** At the end of a run, before anything is published, IDCP reads the data once and evaluates all checks together.
- **Severity.**
  - A failed **error** check fails the run: its exported datasets get no new version and its watermark doesn't move.
  - A failed **warning** check only reports.
- **Checks are judged together.** A check that repeats, adds nothing to, or contradicts another check on the same data is refused when you save.
- **What counts.** Only runs of published versions count in a dataset's check history and send notifications.
- **Two limits in one check.** A check can warn early and fail later: *warning below 10,000 rows, error below 1,000*.
- **This run or the whole dataset.** A dataset check checks either the rows this run wrote (**scope: run**) or the whole table (**scope: dataset**). For SQL databases the whole-table checks run inside the database.
- **Check now and schedules.** On the dataset's **Quality** tab, **Check now** checks the dataset without running a flow. A schedule (cron) checks it regularly, and a failure notifies the owners.
- **Your own rules.** Besides the built-in rules, the **Check rules** page (Data quality) keeps rules your team writes:
  - **presets**: a built-in rule with fixed settings, under a clear name;
  - **row rules**: a condition each row must meet, such as `amount >= 0 and status != "void"`;
  - **dataset rules**: a condition on totals, such as `count_distinct(order_id) == count()`.

  Rules have versions, owners and co-editors, like operators. A check uses one version until you update it. Details: [Check rules](/docs/check-rules).

Example: dataset `ds:shop-pg/orders_clean` has the error check *`order_id` is unique*. A run that writes a duplicate fails. The owners are notified, and flows reading the data keep using the last good version.

See [Check results](/docs/data-quality) and [Check rules](/docs/check-rules).

## Freshness

A **freshness** rule says how often a dataset must be written, in whole hours, for example *every 24 hours*. If no successful published run writes it in time, the dataset is marked **late** and its owners are notified once. The next write clears it.

Example: `orders_clean` should be refreshed nightly, so its rule is 26 hours: a 2-hour margin over the nightly schedule.

See [Check results → Freshness](/docs/data-quality#freshness).

## Lineage

**Lineage** answers *where does this data come from, and where does it go?* It draws datasets and flows as boxes joined by arrows: a dataset → the flows that read it → the datasets those flows write, and so on, also across flows chained by exported datasets. IDCP records it from the runs themselves; nobody draws it by hand.

Use it to follow a wrong number back to its source, or to see what would break before you change a table. A dataset's **impact** page lists the flows, datasets and owners downstream, and can notify them.

See [Lineage](/docs/lineage).

## Roles, owners and co-editors

Every person has one **role**:

| Role | Can |
|---|---|
| **viewer** | see everything, change nothing |
| **engineer** | create flows and operators; change and run their own, and those they co-edit |
| **admin** | everything |

On top of the role, things have **owners**:

- **Flows and operators** have one **owner** and optional **co-editors**. Co-editors may edit, publish and run, but not delete, hand over or change the co-editor list. Everyone else sees the flow read-only and can **Save as my copy**.
- **Datasets** have **owners** who change its tags, checks and freshness, and get its notifications. By default, that is the owner of the flow that writes it.

People are always shown by their **User ID**, for example `jsmith`.

## Notifications

The **bell** at the top right lists what happened that concerns you:

- your runs failing or succeeding;
- failed checks, schema changes and late data of the datasets you own;
- for admins, every platform event.

Admins can also send notifications to chat tools and webhooks.

See [The bell](/docs/administration#the-bell-notifications-in-idcp) in Administration.

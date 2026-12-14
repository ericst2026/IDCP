# Datasets
<!-- section: catalog -->

The **data catalog** is one place to **find the data the platform knows, understand it and trust it**: like a library
catalog, it does not hold the data, it tells you what exists, what it is and who uses it. It is always on, for
everyone: there is nothing to switch on. In the menu it is the first group, **Data catalog**:

- **Search**: a placeholder for now. Searching inside dataset descriptions, schemas and contents is coming. Until then,
  use the search box at the top of every page, which finds datasets by name, description or tag.
- **Datasets**: the list of datasets, and one page per dataset (this page).
- **Lineage**: where data comes from and where it goes (see [Lineage](/docs/lineage)).

Quality has its own group, **Data quality**: checks, check rules and freshness are explained in
[Data quality](/docs/data-quality).

## What a dataset is

A **dataset** is a place where data lives, or a named result a flow makes for other flows. There are four kinds:

| Kind | What it is | Its identifier | Found from steps using |
|---|---|---|---|
| **Table** | a table, collection or index of a data source | `ds:<data source>/<table>` | `datasource_read`, `datasource_write` |
| **Folder** | a folder of a storage backend | `st:<backend>/<folder>` | `list_files`, `publish_files` |
| **File folder** | a folder of a file data source (for example an S3 or FTP source) | `dsf:<data source>/<folder>` | `datasource_files`, `datasource_upload` |
| **Exported** | a flow step's result that other flows read, with versions (see *Exported datasets* below) | `asset:<name>` | flows' `exports:`, `asset_items` |

Examples: `ds:shop-pg/orders` (the `orders` table of the data source `shop-pg`), `st:hot/reports/daily` (the folder
`reports/daily` on the storage backend `hot`), `dsf:partner-sftp/incoming`, `asset:scans-md`.

Tables, folders and file folders are **external**: the data lives in a database or a storage, and has no versions in
IDCP. An **exported** dataset lives in IDCP itself: each successful run adds a **version**.

### Which tabs each kind shows

A dataset's page has up to five tabs. Not every tab makes sense for every kind:

| Kind | Overview | Versions | Used by | Schema | Quality |
|---|---|---|---|---|---|
| **Table** | yes | not shown | not shown | yes | yes |
| **Exported** | yes | yes | yes | yes | yes, when its items are files with rows |
| **Folder** | yes | not shown | not shown | not shown | yes, when its files have rows |
| **File folder** | yes | not shown | not shown | not shown | yes, when its files have rows |

- **Versions** and **Used by** are only for exported datasets (see *Exported datasets* below).
- **Schema** is shown only for tables and exported datasets. A folder can hold any mix of files (PDFs, images, CSV…), so
  there is no single list of fields to show.
- **Quality** needs **rows**. Rows means tables in a database, or files in a table format: JSON, JSON Lines
  (`.jsonl`, `.ndjson`), CSV, TSV and Parquet. A folder of PDFs or images has no rows: checks on it are **not checked**
  (see *Data without rows* below).
- **Owners**, **tags** and the **freshness** rule work for every kind (they are on the Overview tab).

### How datasets get there

**Automatically.** Each time a run of a **published version** of a flow finishes, the platform notes every dataset its
steps read or wrote. Runs of a working copy (*Run draft*, *Run on sample*) do not count, so trying things out never
changes the catalog.

Only these steps are recognised: `datasource_read` (when it has a `target`), `datasource_write`, `list_files`,
`publish_files`, `datasource_files`, `datasource_upload`, `asset_items`, and a step exported as a dataset. Not
recognised:

- your own operators or inline code that read or write with `ctx.datasource(...)`;
- a `datasource_read` step that has only a `query` and no `target`.

Such data does not appear by itself. Add it by hand if people should find it.

**By hand** (engineers and admins):

- **Datasets → Add dataset**: choose the **Kind**, then the data source or storage backend, then the table, collection,
  index or folder (for an exported dataset: its name), and an optional description. Only what exists can be added: a
  data source or storage backend that is not registered (or of the wrong kind), a table without a name, or an exported
  dataset that no flow exports is refused. You rarely need this for exported datasets: they appear by themselves.
- **Add to datasets** (the datasets icon) in *Storage → Browse* adds the folder you are in as a **Folder**.
- **Add to datasets** in *Data sources → Explore* adds what is typed in the preview box as a **Table**. To add the
  folder of a file data source as a **File folder**, use *Datasets → Add dataset* and choose *File folder*.

Adding by hand is useful for data no flow has touched yet, so people can find it and read its description. If the
dataset is already in the catalog you are offered to open it instead.

### The Datasets page

It lists every dataset with these columns:

| Column | Shows |
|---|---|
| **Dataset** | its name, a *late* badge when it missed its freshness rule, and the first line of its description |
| **Kind** | Table, Folder, File folder or Exported |
| **Version** | for an exported dataset: its latest version and the flow and step that make it (*from pdf-ocr · assemble*); a dash for other kinds, which have no versions |
| **Tags** | its tags |
| **Owners** | its owners, by User ID |
| **Written by (flows)** / **Read by (flows)** | how many flows write and read it in their current version (a use only an older version had does not count) |
| **Last used** | when a published run last used it (*not used by a run yet* for one added by hand) |

Filters: **Kind** (choose *Exported* to see only exported datasets), **Freshness** (no rule, on time, late), **Tag**,
**Data source / storage**. The kind you choose shows in the page address (`/datasets?kind=asset` for Exported), so you
can share the filtered list. The search finds names,
descriptions and tags (`#sales`). The search box at the top of every page finds datasets too, by name, description
or tag.

### A dataset's page

- **Overview**: its identifier and where it is (with a link to the data source or storage backend; for an exported
  dataset: **Produced by**, the flow and step that export it, and its **Latest version**); a
  **description** that any engineer can edit (what the data is, where it comes from, anything a reader should know:
  units, known gaps, who to ask); its **owners**, **freshness** rule and **tags**; when it entered the catalog (and who
  added it by hand); and **Flows that use it**: each flow and step that reads or writes it, the flow version, the last
  run (a link) and how many runs used it. A use that only an older flow version had stays listed, greyed, with
  *an older version; the current one no longer does this*;
- **Versions** and **Used by** (exported datasets): see *Exported datasets* below;
- **Schema** (tables and exported datasets): its fields and how they changed;
- **Quality**: checks on this dataset and every result.
- The **Lineage** button next to the name opens the [lineage](/docs/lineage) graph around it.

Good to know:

- A step whose table or folder contains a placeholder (for example a target `{file}`, one table per input file) appears
  as one dataset with the placeholder in its name. Such a dataset gets no schema, and checks set on its Quality tab do
  not run (put the checks on the writing step instead).
- Removing a table, folder or file folder (admins: the bin icon on its page) only takes it out of the catalog; the data
  is not touched. Its schema history and check results are removed with it. It comes back the next time a published
  run uses it, without its old description.
- The bin icon on an **exported** dataset deletes it (see *Delete an exported dataset* below).

## Exported datasets

An **exported dataset** is a named result that one flow makes and other flows use, for example `scans-md`: "the
Markdown of every scanned PDF". Without it, a second flow would have to know where the first one's files are
(`warm:/runs/r00010-7ab6/assemble/…`), and that changes with every run. With it, the second flow just asks for
**`scans-md`, latest version**. Exported datasets were earlier called *data assets*.

- **One producer.** It is made by one step of one flow (the step you export).
- **Versions.** Every **successful run of a published version** of that flow adds a new version: v1, v2, v3… A version
  never changes afterwards, so a flow reading v3 today reads the same items next year.
- **No copy.** A version points to that run's results of the step: the items (keys, output files, fields) stay where the
  run wrote them. Making a version is instant, whatever the size.

```
pdf-ocr (producer)                         doc-stats (consumer)
  files ─▶ ocr ─▶ assemble ══ exports ══▶ scans-md v1, v2, v3 … ══ asset_items ══▶ docs ─▶ stats
                                                     ╚═ new version starts doc-stats (trigger)
```

**When to use one.** Export a dataset when **another flow on IDCP** needs this flow's results: you split a long
pipeline into flows that different people own, or several flows build on the same cleaned data. If the data must go
**outside** IDCP (a database, a bucket, a search index), use a sink step instead (see *Good to know* below).

### Make one: export a step

1. Open the producing flow, select the step whose results others need (usually the last useful one).
2. **Output** tab → **Export as dataset**: type a name (`scans-md`; lower case and `-` are a good habit). Once it has
   a name, **Open the dataset page** appears under the box.
3. **Save**, then **Publish version**.
4. **Run** the published version. When the run **succeeds**, version 1 appears: on **Datasets** (kind *Exported*) and
   on the dataset's page.

In the flow's YAML the same export is one line under `exports`:

```yaml
exports:
  - { step: assemble, dataset: scans-md }
```

Older flows write `asset:` instead of `dataset:` (`- { step: assemble, asset: scans-md }`): both mean the same and
both keep working, also in older Backup & transfer files. The editor writes `dataset:` when you save.

A flow can export several steps, each under its own name. The name becomes a page address: it cannot contain `/`, `\`,
`?` or `#`, nor start or end with a space.

No version is made when:

- the run used the **working copy** (only published versions publish data: test runs never become something others
  depend on);
- the run was a **Sample** (only the first few items), even of a published version: partial data must not become the
  latest version others read;
- the run **failed** or was cancelled (a half-done result is never published), even if most items succeeded. A run
  that succeeded *with tolerated failures* does publish: its version simply lacks the failed items;
- a **quality check** of severity *error* failed (the run then fails): bad data is never published. Put checks on the
  exported step, or on the dataset's Quality tab, to guard what consumers get (see [Data quality](/docs/data-quality)).

A version's **item count** is the number of items of the exported step that finished in that run.

### Read one in another flow

1. In the consuming flow, add the standard operator **asset_items** ("Read an exported dataset") as the source step.
2. **Params**: `asset` = `scans-md`; `version` = `latest` (default) or a number (`3`) to pin one version.
3. Connect the next steps as usual. Each item keeps the producer's **key** (e.g. `2023/contracts/nda`), its output file
   and its fields, so your step reads it like any input.

| Parameter | Default | Meaning |
|---|---|---|
| `asset` | | the exported dataset's name (**always**) |
| `version` | `latest` | `latest`: the newest version when the run lists the items; a number: always that version |
| `page_size` | 2000 | items listed per page (rarely changed) |

The operator and its parameters keep their names (`asset_items`, `asset`): flows written before the rename work as
they are.

**Latest or pinned?** `latest` is right for most flows: each run picks up the newest data. **Pin** a number when you
need the same input every time, for example to reproduce a report or compare two model trainings on identical data. A
pinned flow does not move to new versions until you change the number.

Items that are the same as in an earlier version (same file content) are **reused** from the cache: when v4 changes
only 10 of 10 000 documents, the consumer computes only those 10.

### Start a flow when it gets a new version

To run the consumer by itself whenever a new version appears, open its **Flow settings** → **Triggers**, tick **When
this dataset gets a new version** and type the exported dataset's name (the box suggests the names that exist). See
**Triggers** in [Building flows](/docs/building-flows).

- Turning it on does not start a run for the version that already exists: the first run comes with the **next** new
  version.
- If several versions appear between two checks, the consumer runs once.
- These runs always use the consumer's **latest published version**, never its working copy.
- A flow cannot be started by a dataset it exports itself (each run would start the next one).

### The page of an exported dataset

Open it from **Datasets** (kind *Exported*), from a link in the flow editor, or from the top-bar search. The old *Data
assets* page is gone: its address `/assets` now opens **Datasets** filtered to *Exported*, and `/assets/<name>` opens
the dataset's page.

| Tab | Shows |
|---|---|
| **Overview** | like every dataset (identifier, description, owners, freshness, tags, flows that use it), plus **Produced by** (the flow, a link, and the step) and **Latest version** (its number, item count, when, the run that made it, and **All versions**) |
| **Versions** | who reads the **latest** version and who is **pinned** to a number; then every version: the run that made it (with the flow version), the number of items, whether its **files** are kept or were deleted, when. Click a version for its **items**: each item's key and output file (download icon), and **Computed in**: this run, or *cached from* an earlier run. **Read by** lists the runs that read this version |
| **Used by** | **Produced by** (the flow and step that export it); **Read by**: each flow step reading it with `asset_items`, the version it reads (*latest* or *v3 (pinned)*), in which flow version or working copy, and the owner; **Starts flows**: the flows whose trigger is a new version of it, on or off |
| **Schema** | its fields and how they changed, as for a table |
| **Quality** | its checks and results; whole-dataset checks look at its latest version |

**Read by** answers "who used the bad data?": if v4 turns out wrong, it lists the runs that read v4, so you know what to
recompute.

### Delete an exported dataset

The bin icon on its page deletes it: its versions disappear and it leaves the catalog; the files stay in their runs.
It is **refused while a flow exports or reads it**, so first remove the export and the `asset_items` steps (published
version and working copy). Its owners, the producing flow's owner or co-editors, or an admin may delete it. The name is
free again; a new export with the same name continues the old version numbers.

### Good to know

- **Where the files are:** in the producing run's folder on its work storage (`runs/<run id>/<step>/…`). That is why a
  run's files cannot be deleted (by hand or by the cleanup in Settings) while it holds the **latest** version of an
  exported dataset, or while that version reuses its files. Deleting the files of a run holding an **older** version is
  allowed; that version's items then have no files (the Versions tab shows *deleted*), so a flow pinned to that version
  finds nothing to read.
- **Rename:** change the name in the producing step's Output tab and publish; readers must change their `asset`
  parameter too. Versions start again at v1 under a name never used before.
- **One producer.** A name exported by two steps of a flow is an error, and **Publish version** is refused when the
  latest published version of another flow already exports that name ("dataset … is already exported by flow …"):
  versions from both would mix under one name. Give each export its own name, or remove the export from the other flow
  and publish it first.
- **Exported datasets vs. sinks:** an exported dataset is for **other flows** on this platform. To deliver data
  **outside** (a database, a bucket, a search index), use a sink step (`datasource_write`, `datasource_upload`,
  `publish_files`); a flow can do both.

**Example.** The flow `pdf-ocr` (owner `jsmith`) exports its step `assemble` as `scans-md`. The flow `doc-stats` (owner
`akim`) starts with `asset_items` (`asset: scans-md`, `version: latest`) and its trigger is *When this dataset gets a new
version* on `scans-md`. Every night `pdf-ocr` runs on its schedule; when it succeeds, `scans-md` gets a new version and
`doc-stats` starts by itself, computing only the documents that changed.

### Who uses what

| Where | Shows |
|---|---|
| Operator page: **Used by flows**, **Used in runs** | the flows using it; the runs that used it and what they published (after a bad version) |
| Data source: **Used by** | flows reading or writing it |
| Exported dataset: **Used by** tab | the flow exporting it, the flows reading it, the flows it starts |
| Flow editor: **Related flows** | flows feeding this one and flows it feeds |

## Owners and tags

**Owners** are the people responsible for the data. They are told when it changes shape, fails a check or is late,
and they (or an admin) change its owners, tags, checks and freshness rule; while a dataset has no owner, any
engineer may. The description is different: any engineer may edit it.

You don't have to set owners: a dataset a flow **writes** gets that flow's owner the first time. Once someone sets the
owners by hand, runs no longer change them.

**Exported datasets** follow the same model, with one addition: their owners start as the producing flow's owner, and
besides their owners and admins, the producing flow's **owner and co-editors** may also manage them (owners, tags,
checks, freshness, Check now, delete), since they decide what the dataset holds. Pick people in the **Owners** box (they are shown by User ID, for example
`jsmith`); only active accounts can be owners, at most 20 per dataset.

Owners of data are not the same as a flow's owner: the flow owner decides who may *edit the flow*; the data's owners
*answer for the data*.

**Tags** are free words to group and find datasets: `sales`, `pii`, `training`, `raw`. Type one and press Enter (or a
comma) on the dataset's page; × removes it. They are stored in lower case, spaces become `-`, a leading `#` is dropped;
at most 30 tags of 40 characters each.

## Schema: fields and their changes

For every **table** and **exported dataset** a published run reads or writes, the platform looks at a sample of the rows
(up to 1,000 rows of up to 20 items) once the run has **succeeded**, in the background, and records:

| Column | Means |
|---|---|
| **Field** | the field (column) name |
| **Type** | `string`, `integer`, `number`, `boolean`, `object`, `array`, a date type…; two types (`integer\|string`) when rows differ; `null` when it was always empty. It is the type of the values in the run's rows, not the database column type: a step hands rows on as JSON, so a `timestamp` or `date` column shows as `string` (only Parquet files keep a date type) |
| **Empty** | the share of rows where it is empty (missing, null, blank) |
| **Present** | the share of rows that have the field at all |

Only data in rows has a schema: tables, JSON, JSON Lines, CSV, TSV and Parquet files. Files (PDFs, images) have none.

Each different schema is kept once, with when it was first and last seen. When a run sees a different one, a
**change** is recorded: fields added, removed, or whose type changed. A **removed** field or a **changed type** is
**breaking** (flows reading it may fail): the owners and admins are notified (`schema.changed`). Added fields are
not breaking. A field that was in fewer than half of the sampled rows and disappears is listed but not called
breaking: the sample may simply have missed it. A type that only got **narrower** is listed but not breaking either:
`array|string` → `array` (every row now has a list) or `number` → `integer`, since every value still fits what
readers already handled.

On the **Schema** tab: the current fields, the list of **changes** (with **Compare** on each), and **Compare two
schemas** to see any two versions side by side.

## Impact: what a change touches

Before you delete or change something, the **impact** answers *what breaks, and whom do I tell?*

- In the **delete** dialogs of flows, operators, exported datasets and data sources, and before **publishing a new
  version** of an operator, one more line appears when something is downstream: *Downstream: 3 dataset(s) and 1
  more flow(s); 2 person(s) to tell*, with **See the impact**.
- The **impact page** lists the flows using it, whether each is affected (a **published** version, only a **working
  copy**, or not at all because it is **pinned** to another operator version, `my_op@1.2.0`), the datasets and flows
  downstream of them (from lineage, up to three flows further), and the people concerned: the flows' owners and
  co-editors and the datasets' owners.
- **Notify them** sends your message (what changes, when, what to do) to all of them in their IDCP notifications
  (and the webhooks that want `impact.notice`). It is recorded in the Audit log.

**Example:** before changing the column `amount` of `ds:shop-pg/orders` from cents to units, open its impact: it shows
the two flows that read it, the report folder they write, and the three people to tell. Write "From next week,
amount is in units, not cents: stop dividing it by 100" and press **Notify them**.


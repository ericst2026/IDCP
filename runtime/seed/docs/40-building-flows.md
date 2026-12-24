# Building flows
<!-- section: pipelines -->

Open **Flows**, then **New flow** (or a flow's name). The editor has three parts: operators on the left, the canvas in the middle, the selected step's settings on the right.

## Adding steps

- **Search** operators on the left (every word must appear in the name or description), filter by kind or shape, then **drag** one onto the canvas or **double-click** it to add it after the selected step (a single click only highlights it).
- **Ctrl+K**, or **double-click** empty canvas: a quick search box; Enter or a **double-click** on an operator adds the step there (a single click only highlights it), already connected to the selected step.
- The left panel also lists operators **in this flow**, your **favorites** (☆) and **recently used**.
- **New inline logic** (the folded box at the top of the left panel; its outline pulses until you open it once) adds one-off Python saved inside the flow: see **Inline logic** below.

Connect steps by dragging from one box's bottom handle to another's top handle. Delete a box or an arrow with the Delete key. A connection that would make a loop (a cycle) is refused.

Every step has an **id**: the name at the top of its panel (`ocr`, `chunk`, `totals`). Click it to rename the step. The id is used in folder names (`runs/<run id>/<step id>/`) and by other steps (inputs, lookup, merge), so it may not contain `/`, `.` or `$`, may not start or end with a space, and is at most 100 characters. Two steps cannot have the same id.

## The step panel

Click a box to open its panel. The top line shows the step id, its **shape** and a trash icon (delete the step). The shape says how the step turns items into results:

| Shape | What it does | Example |
|---|---|---|
| `source` | produces the flow's items; has no inputs | list the files of a folder |
| `map` | one item in, one result out | extract the text of a PDF |
| `split` | one item in, many children out | cut a document into chunks |
| `merge` | the children of one item back into one result | join the corrected chunks into a document |
| `aggregate` | all items (or one group of them) into one result | totals per category |
| `sink` | writes each item to a system outside the run | load rows into a database |

The shape comes from the operator (or from your inline code). The panel has these tabs:

| Tab | Holds |
|---|---|
| **Logic** | the operator (**Change…** to pick another) and its **version**: empty = latest, `1.2.0` = exact, `^1` = latest 1.x, `draft` = the operator's saved working copy (test runs only) |
| **Inputs** | the steps it reads; `when:` conditions (e.g. `rows > 0`); a **lookup**: another step's finished result, for conditions or the step's code; joins for several inputs; `group_by` for aggregates |
| **Params** | the operator's parameters; `${params.name}` uses a run parameter |
| **Execution** | how it runs on Ray: see [Running on Ray](/docs/running-on-ray) |
| **Output** | where the results go; **Export as dataset** so other flows can read them |
| **Checks** | quality checks on the step's data: see *Quality checks* below |

Click empty canvas to see **Flow settings**: name, description, run parameters, **work storage** (where runs of this flow write their files) and triggers (a cron schedule, or *When this dataset gets a new version*). Every setting is explained in **Flow settings** below.

Each tab is explained field by field below.

### Logic

**For a step that uses an operator:**

| Field | What it means |
|---|---|
| **Operator** | the operator's name, with a badge: *official* (published by admins) or *custom*. **Change…** opens the quick search to pick another operator; the step keeps its id, inputs and other settings, and the parameters the new operator also has. IDCP asks before it drops the others, and before it drops a pinned version of the old operator |
| **Version** | which version of the operator runs. See the table below |
| **View code** | opens the operator's code, read-only. From there, **Duplicate as inline step** copies it into this step as inline logic |

The **Version** field:

| You type | The run uses | Use it when |
|---|---|---|
| *(empty)* | the latest **active** version (yanked versions are never used) | you always want the newest fixes |
| `1.2.0` | exactly this version | results must not change until you decide |
| `^1` | the latest active `1.x` version | you want fixes, but not a new major version that may change results |
| `draft` | the operator's saved **working copy** | you are testing a change to the operator itself |

Good to know:

- The version is chosen **when each run starts**. With an empty field, a new operator version changes what your flow runs from the next run on (and its items are computed again, because the code changed).
- `draft` works only for test runs (**Run** in the editor). **Publish version** refuses a flow with a `draft` step: publish the operator first, then put its version here.
- A yanked or missing version stops the run before it starts, with the reason.

**For an inline step** (Python saved in the flow), the tab shows **Edit code** and **Requirements**: pip packages the code needs, one per line (for example `pandas==2.2.2`). Requirements are installed by Ray for the step's workers; a step with the strategy `local` does not get them. See **Inline logic** below.

### Inputs

The **Inputs** tab says what the step reads and which items it works on. A `source` step has no inputs (it produces items), so only **Data sources this step's code opens** is shown for it.

#### Inputs (connect boxes on the canvas)

The steps this step reads, one line each. Add one by drawing an arrow on the canvas; **remove** deletes it. Every step except a source needs at least one input.

#### Join mode (two or more inputs)

When a step has several inputs, the **Join mode** says how their items are combined. There are two modes:

| Mode | Gives the step | Use it when |
|---|---|---|
| **zip** (default) | **one item per key** that is present in **every** input. The step's code receives a dict `{input step id: value}` | two steps computed different things about the same items, and you need both |
| **union** | **every item of every input**, one by one, as if they came from one step | the same kind of item comes from several places |

Example of **zip**: `text` extracts the text of each PDF, `pages` counts its pages. Both are keyed by the same file name. A step `report` with inputs `text` and `pages` (zip) gets, for each file, `{"text": "...", "pages": {"pages": 12}}`.

Example of **union**: two `list_files` sources read two folders; one `convert` step with both as inputs (union) converts every file of both.

Pitfalls:

- **zip** waits for a key to arrive from **all** inputs. A key that exists in only one input never reaches the step, and nothing tells you so. Make sure all inputs produce the same keys (with `list_files`, the key is the file's path inside the folder, without its extension).
- **zip**: the small result fields (used by conditions) of all inputs are merged; when two inputs have a field with the same name, the last input listed wins.
- **union**: if two inputs produce the **same key**, only the first one to arrive is kept. Give the items different keys (for example different folder names) if both must be processed. The same happens inside one folder with `list_files`: `a.pdf` and `a.png` both get the key `a` unless you set `strip_ext` to false.
- If an item failed in one input, the zipped item for that key is marked *upstream failed*.

#### Condition (when)

Only the items that pass the condition are computed. The others are **skipped**: they are passed on **unchanged** to the next steps (the next step receives the input as it was).

A condition compares a **field** of the item with a value:

| Part | Allowed |
|---|---|
| field | a small value the previous step returned (numbers, true/false, short text up to 64 characters; not `text`), or a value the source gave the item (its meta, such as `size`). Dotted names reach inside: `lookup.threshold` |
| operator | `<` `<=` `>` `>=` `==` `!=` |
| value | a number (`0.8`, `-3`, `1e6`), text in quotes (`"pdf"`), `true`, `false`, `null`, a run parameter `params.name`, or `lookup.field` (see **lookup** below) |
| several clauses | joined by `and`: `score < 0.8 and pages >= 2`. There is no `or` |

Examples:

| Condition | Computes the items where |
|---|---|
| `rows > 0` | the previous step returned at least one row |
| `score < params.threshold` | the score is below the run parameter `threshold` |
| `lang == "en"` | the field `lang` is the text `en` |
| `pages >= 2 and pages <= 50` | the document has 2 to 50 pages |

Pitfalls:

- A field that is **missing**, or **null**, makes the condition false: the item is skipped.
- Types must match: `score < "0.8"` (text) never passes for a number, and `lang == en` (no quotes) is refused when you save or run.
- `params.threshold` (no `${}`) is how a condition reads a run parameter; the parameter must exist in **Flow settings → Run parameters**.
- On an aggregate step, the condition is checked once per group, on the group's fields (`count`, and the `group_by` value).

#### Lookup

A **lookup** gives the step the finished result of **another step**: in the condition as `lookup.<field>` (`score < lookup.threshold`) and in the step's code as `ctx.lookup`. Choose:

- **Lookup**: the step to read. The list shows every step that is not downstream of this one, with its shape (an aggregate shows "(one result per *field*)" when it has a **group by**).
- **Match**: which part of it each item gets. **group**: the aggregate's result for the item's own group. **field**: the item whose key equals one of this item's fields; set **On** (that field, e.g. `customer_id`) and, if the lookup items are not keyed by it, **Key field of the lookup item**. **all**: every item of the lookup step, for the code only (e.g. `join_records`).

Full explanation, examples and pitfalls: **Using another step's result (lookup)** below.

#### Neighbour context

**Neighbour context** gives the step read-only access to the items **next to** the current one, as they came out of a **split** step: for a chunk, the text of the previous and the next chunks of the same document. Pick the split step and a **window** (1 to 5 neighbours on each side; default 1).

The step's input (it must be JSON, a dict) then has an extra key:

```python
{"text": "chunk 4 ...", "score": 0.4,
 "context": {"prev": ["chunk 3 ..."], "next": ["chunk 5 ..."]}}
```

Use it when a chunk cannot be fixed alone: an OCR correction that needs the sentence before, a summary that needs the surrounding paragraphs.

Good to know: choose the **split step itself** (the one that created the chunks); the neighbours' `text` field is read from its outputs. The first chunk has an empty `prev`, the last an empty `next`. `context` is removed before the result is written. Changing the context recomputes the step. It also works when the split step's items were reused from an earlier run.

#### Group by (aggregate steps)

Shown for **aggregate** steps. Empty: **one result for everything** (all items of the input). A field name (`category`, `doc`): **one result per value** of that field. The value is read from the item's result fields, else from its meta.

Example: after `score` (one item per chunk, with a field `doc`), an aggregate with **Group by** `doc` gives one result per document.

Good to know:

- An aggregate **starts when its input step has completed** (it needs every member first). It has exactly one input.
- Items without the field go into one group named `(none)`. A value with `/` is written with `_` in the result's key.
- If an item of the input failed, the aggregate does not run and all its groups are marked *upstream failed*, unless the flow has **Tolerated failed items** and the input step's failed share is within it: then it runs on the items that succeeded. Use **Retry failed items** on the run to get the rest in.
- One worker handles each group, except for a parallel aggregate (below).

#### Slice size (parallel aggregates)

Shown when the aggregate's operator can work in parts (it has `partial()` and `combine()`). Each group is cut into **slices** of about this many members; the slices run on many workers at once, then one task combines their results.

| Value | Effect |
|---|---|
| *(empty)* | 1000 members per slice |
| a smaller number | more workers at once (faster on big groups) |
| `0` | no slices: one task per group |

Slices hold between half and twice the size. When you add a few members, only the slices around them are computed again; the others are **reused** from the cache.

#### Merge the children of (merge steps)

Shown for **merge** steps. Pick the **split** step whose children this step puts back together (for example `chunk`). It must be upstream of this step. The merge waits until **all** children of one item have arrived, then gets them **in their original order**.

If one child failed, the merged item is marked *upstream failed* ("1 part(s) failed"): retry the failed child and the merge runs.

#### Data sources this step's code opens (uses)

An allow-list for code that calls `ctx.datasource("name")` itself (a custom or inline operator that reads a database directly). Pick the registered data sources it may open. Without it, the call fails with "must declare data source … in `uses`".

Not needed for `datasource_read`, `datasource_write` and other steps that name their data source in **Params → datasource**: that one is allowed automatically. See [Data sources](/docs/data-sources).

### Params

The **Params** tab has one field per parameter of the operator, with its description. The field matches the parameter's type:

| Type | Field |
|---|---|
| text | a text box |
| number | a text box that takes a number (or a `${params.…}` reference) |
| true / false | a checkbox |
| a fixed list of choices | a drop-down |
| list or object | a small JSON box |
| `datasource` | a searchable list of the registered data sources |

A field left as it is uses the operator's **default** (shown in the field). Below the fields, **All params (JSON)** shows the step's parameters as JSON: handy to copy, or to set several at once. Parameters whose name starts with `_` are internal and hidden.

**Run parameters.** Write `${params.name}` to use a run parameter (see **Run parameters** below):

| You write | The step gets |
|---|---|
| `${params.limit}` (the whole value) | the parameter with its type: a number stays a number |
| `scans/${params.folder}/` (inside text) | text, with the value put in: `scans/batch-07/` |

Pitfalls:

- A parameter name the operator does not have is refused when you save or run ("unknown parameter(s) …"). Check the spelling.
- A data source or storage backend name that is not registered is refused too, also when it comes from a run parameter (checked when the run starts, with the run's values).
- Changing a parameter recomputes this step. The steps after it are computed again only for items whose result actually changed. Steps that do not use the parameter are reused.

### Execution

How the step's work is spread over the cluster. Every field has a default; leave them empty until a step is too slow or uses too much memory. The full explanation, with examples for models and GPUs, is in [Running on Ray](/docs/running-on-ray).

| Field | Default | What it does |
|---|---|---|
| **Strategy** | `ray_tasks` | how the work runs (see below) |
| **Replicas (actors)** | 1 | `ray_actors` only: how many long-lived workers to start |
| **Batch size** | 8 (1 for merge and aggregate steps) | how many items are sent to a worker at once. An operator with `process_batch` gets them together |
| **Max batches in flight** | 16 | `ray_tasks`: at most this many batches of this step run at the same time |
| **Max attempts per item** | 3 | how often an item is tried before it is marked **failed** |
| **CPUs per task** | the operator's value, else 1 | CPUs Ray reserves for each task or actor |
| **GPUs per task** | the operator's value, else 0 | GPUs reserved; `0.5` lets two workers share one GPU |
| **GPU memory per task (GB)** | the operator's value, else none | free GPU memory the step needs: checked before it starts, so a GPU busy with another program stops it with a clear message ([Running on Ray](/docs/running-on-ray)) |
| **Item cache** | on (off for operators marked non-deterministic) | reuse results computed before (see below) |

The three strategies:

| Strategy | What happens | Use it for |
|---|---|---|
| `ray_tasks` | each batch is a separate Ray task, anywhere in the cluster | most steps: stateless work such as parsing, converting, filtering |
| `ray_actors` | **Replicas** workers start once (`setup()` runs once each) and handle batch after batch; they stop when the step is done | steps that load a model or a big resource: load it once, not per batch |
| `local` | runs inside the run's driver process, on a few threads | very small steps, and debugging. No resources are reserved and **Requirements** are not installed |

A source step lists its partitions in parallel Ray tasks; the strategy of a source matters little.

**Retries.** When an item fails, it goes back to the queue and is tried again (by any worker) until **Max attempts** is reached. Then it is marked **failed**, and the items that depend on it are marked **upstream failed**. If a worker crashes (out of memory, lost machine), every item of its batch counts one failed attempt. Pausing or cancelling a run does not use up attempts.

**The item cache.** Before an item is computed, IDCP looks for an earlier result with:

- the same step logic: operator and version (or the same inline code), the same parameters, the same join, context and group settings;
- the same values of the run parameters the step reads: those in its condition or written as `params.x` in its parameters (filter_records `where: amount > params.min`), and **all** run parameters when its code reads `ctx.params`. Other run parameters do not count, so changing one recomputes only the steps that use it;
- the same item key;
- the same input (its content fingerprint).

If one exists, in any earlier run, the item is **reused**: it is not computed again, and it points to the file written then. This is why a second run of an unchanged flow is almost instant, and why only what you changed is computed.

| Cache setting | Effect |
|---|---|
| **default (on)** | reuse whenever possible. For operators marked non-deterministic (for example an LLM call), the default is **off** |
| **on** | reuse even for a non-deterministic operator: you get the same answer as last time |
| **off** | always compute this step |

Changing **Execution** settings (strategy, batch size, resources) does **not** recompute anything: they are not part of the cache key. To recompute once without changing the flow, use **Recompute from** or **Cache: ignore the cache** in the run dialog (see [Runs](/docs/runs)).

In YAML a step can also reserve memory: `resources: {memory: 4000000000}` (bytes). The values are checked when you save or run: `num_cpus`, `num_gpus` and `gpu_memory_gb` must be numbers of 0 or more, `memory` a positive whole number of bytes.

### Output

**Where results go.** Each item's result is written to the run's folder on the flow's **work storage**: `runs/<run id>/<step id>/<item key><extension>` (the panel shows the path). Keys keep the input's folder structure: `list_files` gives the file `scans/a.pdf` the key `scans/a` (without extension), so step `ocr` writes `runs/<run id>/ocr/scans/a.md` (the extension depends on the operator). A split step writes its children as `<item key>/0000.json`, `0001.json`, …

**Write to an output folder.** Tick this to send the step's files to a folder of your choice instead of the run's folder: choose the storage and the folder (**Browse…** shows the folders that exist). Each run writes into its own sub-folder named after the run: `<storage>:<folder>/<run id>/<item key><extension>`. Unlike the run's folder, an output folder is **kept** when runs are cleaned up, so use it for results you keep and use later: resized tables, final exports. Nothing is copied: the step writes there directly, and later steps read the files from there.

| | Run's folder (default) | Output folder |
|---|---|---|
| Path | `<work storage>/runs/<run id>/<step id>/<key>` | `<storage>:<folder>/<run id>/<key>` |
| Removed by the run cleanup | yes | no: delete it yourself on the Storage page when you no longer need it |
| Good for | in-between results | results you keep |

Good to know:
- The folder can use run parameters, for example `tables/${params.name}`.
- The folder may not be the top of the storage or under `runs/` (the run cleanup's area). A source step has no output folder (it only lists items), nor has a sink such as `publish_files` (it writes where its own parameters say): set the output folder on the step that makes the files, for example `split_parquet`. Then no `publish_files` step is needed: the files are written once, in the folder you keep.
- Changing the folder makes the step run again. A re-run whose input did not change **reuses** the files of the earlier run (in that run's sub-folder): nothing new is written. Use **Recompute from** on the step to write them again.
- In YAML: `output: {backend: cold, path: tables/resized}` on the step.

**Export as dataset (other flows can read it).** Type a name (for example `ocr-md`) to share this step's results with other flows. The step's results become a dataset of kind **Exported** in the data catalog. Each **successful run of a published version** then adds a **new version** of it, holding the step's finished items. Other flows read it with an `asset_items` source step and can start by themselves when a new version appears (see **Triggers** below and [Datasets](/docs/datasets), *Exported datasets*). Once it exists, **Open the dataset page** under the field shows its versions and who uses it. Exported datasets were earlier called *data assets*.

| Run | Makes a new version of the exported dataset? |
|---|---|
| a schedule or sensor run, a re-run "with latest published version", or "as it was" of a published run | yes, when it succeeds |
| a test run of the working copy (**Run** in the editor, or a re-run "with working copy"), also right after **Publish version** when the working copy is the same as the published version | **no** |
| a run on a **Sample** (only the first few items: partial data), also of a published version | **no** |
| a failed run, or one where an **error** quality check failed | **no** |

Good to know: give each export a clear name that no other flow uses (two flows exporting the same name would mix their versions in one dataset). Clear the field to stop exporting. The export is saved with the flow, so **Publish version** for it to take effect.

### Checks

Quality checks on the step's data, run once all its items are done: for example "at least 1 row", "`id` never empty". Each check has a **severity**: *error* fails the run (and no new version of its exported datasets is made), *warning* only reports. See *Quality checks* below.

## Using another step's result (lookup)

A step normally sees only its own input. A **lookup** gives it, in addition, the finished result of **another step**: a limit calculated from the data, the customer of an order, a whole small table to join with. The step starts once the lookup step has finished, and each item gets its part of that result:

| Match | Each item gets | The lookup step may be | In the condition | In the code |
|---|---|---|---|---|
| **group** (the default) | the aggregate's result for the item's own group (its value of the aggregate's **group by**) | an aggregate | `lookup.threshold` | `ctx.lookup["threshold"]` |
| **field** | the fields of the lookup item whose key equals the item's value of **On** (e.g. `customer_id`) | any step not downstream of this one (not a split) | `lookup.discount` | `ctx.lookup["discount"]` |
| **all** | every item of the lookup step, read once per worker | any step not downstream of this one (not a split); at most 500,000 rows and 200 MB | — | `ctx.lookup` (a table, see below) |

In YAML, `lookup: threshold` is the short form of match group; the other modes are written as a mapping:

```yaml
lookup: threshold                                              # group: the aggregate's result for the item's group
lookup: {step: customers, match: field, on: customer_id}       # field: the customers item keyed by the item's customer_id
lookup: {step: customers, match: field, on: code, key_field: code}  # field, matching the lookup items' `code` field instead of their key
lookup: {step: customers, match: all}                          # all: every customers item, for the code
```

### Match group: a limit calculated per group

A condition (`when`) normally compares an item's fields with a number or a run parameter: `score < 0.8`, `score < params.threshold`. When the limit must be **calculated from the data**, compute it in an **aggregate** step and let the condition read it with a lookup.

Example (the `pdf-ocr` flow): correct only the chunks that are clearly worse than the best chunks **of the same document**.

```
chunk ─▶ score ─┬────────────────────────────▶ correct   when: score < lookup.threshold
                └─▶ threshold (chunk_threshold,            lookup: threshold
                     group_by: doc)  ── one threshold per document ──┘
```

1. Add the aggregate that calculates the limit: `chunk_threshold` after `score`, with **Inputs → Group by** `doc` (one result per document: the average of its 2 best scores, times `factor`).
2. On the step to filter (`correct`), **Inputs → Lookup**: choose `threshold` (**Match**: group).
3. Its condition: `score < lookup.threshold`.

For each chunk, the platform takes `threshold`'s result **for the chunk's own document** (the lookup step's `group_by` value, here the chunk's `doc` field) and compares. Without `group_by` on the lookup step, every item uses the same single result. Chunks that pass are computed; the others are **skipped** and passed on unchanged, as with any condition.

### Match field: the item with a matching key

Use it when each item names **one** item of another step, like an order naming its customer. Example: one item per order (fields `order_id`, `customer_id`, `amount`) and a step `profiles` with one item per customer, keyed by the customer id (`c1`, `c2`, …), whose result has the fields `credit_limit` and `segment`. Review only the orders above their customer's limit:

```yaml
review:
  operator: http_request          # any step that handles items one by one
  inputs: [orders]
  lookup: {step: profiles, match: field, on: customer_id}
  when: amount > lookup.credit_limit
```

For each order, the platform finds the `profiles` item whose **key** equals the order's `customer_id` (from its fields, else its meta) and hands its fields over as `lookup`. A number finds the same key written as text (`17` finds `"17"`). When the lookup items carry the id in a field rather than in their key (e.g. aggregate groups, whose keys replace `/` with `_`), add `key_field: <that field>`; if two lookup items have the same value, the first in key order wins.

### Match all: a whole small table for the step's code

Use it when the code needs **every** item of another step, typically a small table to join with. The standard operator **`join_records`** does exactly that (see [Standard operators](/docs/standard-operators)): the bundled flow `example-lookup-join` adds each order's customer to the order rows:

```yaml
customers:
  operator: datasource_read
  params: {datasource: crm-mongo, target: customers}
join:
  operator: join_records
  inputs: [orders]                                  # pages of order rows
  lookup: {step: customers, match: all}              # every customers item, loaded once per worker
  params: {on: customer, how: left, columns: [name, segment, discount, industry]}
```

There is no `lookup.<field>` per item with match all, so conditions cannot use it (refused when you save). Your own code reads it as `ctx.lookup` (see [Writing operators](/docs/writing-operators)).

### Good to know

- The step starts when the lookup step **and** its input have finished: it needs the whole result first.
- The lookup is part of each item's **cache key**. Group and field: when an item's lookup result changes, that item is decided and computed again, the others are reused. All: the whole lookup side counts, so **any** change there (one customer more, one changed) computes **every** item again.
- Any field of the lookup result can be used: `lookup.threshold`, `lookup.chunks`, … A lookup is for steps with **one input** that handle items one by one (not sources or aggregates).

### Pitfalls

- **No match skips.** An item without the value (no `doc`, no `customer_id`) or without a matching lookup item gets an empty lookup, so a condition on `lookup.…` is false and the item is **skipped** (passed on unchanged). Without a condition it is computed, with an empty `ctx.lookup`.
- **Size limit of match all.** Every worker holds the whole lookup side in memory, so it may have at most **500,000 rows** and **200 MB** of files. A larger one fails the step's items with *lookup "…" is too large for match all*; use match field (one item each) or make the lookup step's result smaller.
- The lookup step must **not** be downstream of this step, match group needs an **aggregate**, match field needs **On**, and a split step cannot be looked up (its children belong to the next steps): look up the step after it.
- Using `lookup.…` in a condition without choosing a lookup step is refused.

## Save, run, publish

The toolbar: version selector, view switch (canvas / split / YAML), auto-layout, related flows, delete, **Save**, **Publish version**, **Run**. A badge shows whether the flow has problems ("2 problems") or is "valid".

1. **Save** keeps the working copy. Nothing runs automatically from it.
2. **Run** runs what is on screen (saved first) by default. Once the flow has a published version, the run dialog can run that version instead. Use **Sample** in the run dialog to try only the first few items.
3. Fix, save, run again: unchanged steps are **reused** from the cache, so only what you changed is computed.
4. **Publish version** when it is ready: schedules and sensors now run this version. Keep editing the working copy for the next one.

### Working copy and published versions

A flow has one **working copy** and any number of **published versions** (v1, v2, …).

| | Working copy | Published version |
|---|---|---|
| Made by | **Save** | **Publish version** |
| Can change | yes, at every Save | never |
| Run by | **Run** in the editor (a *test run*) | schedules, sensors, **Run: published version v3** in the run dialog, **Re-run → with latest published version** |
| Adds versions of exported datasets | no | yes, when the run succeeds |
| May use an operator's `draft` | yes | no |

The badge next to the version selector says where you are: "saved 14:02 · not published", "saved 14:02 · not yet in v3", "same as v3", or "unsaved changes".

**Publish version** asks *What changed?* (a short message, e.g. "raise the score threshold") and makes what is on screen the next version. If nothing changed since the latest version, no new version is made ("No changes since version 3"). The flow must have no errors.

To look at an older version, pick it in the **version selector**. Opening it changes nothing. **Save** then makes it the working copy, so you continue from it (for example to undo a bad change, then **Publish version** again). After **Publish version**, the working copy is the new version itself.

Old runs always show the flow exactly as they ran it (their graph and code are kept).

### Two people editing the same flow

There is no lock: anyone allowed to edit a flow can open and save it at the same time as someone else. To keep one person from wiping out another's work without noticing, the editor remembers when the working copy was last saved as you opened it.

- If **someone else** saved the flow after you opened it, **Save** and **Publish version** stop and ask: *"(who) saved this flow at (time), after you opened it. Overwrite?"*
  - **Overwrite**: what is on your screen replaces their changes.
  - **Cancel**: nothing is saved. Reload the page to see their version, then make your change again.
- When you open a flow that someone else saved in the last 15 minutes, a notice says so: they may still be working on it, so check with them first.
- Your own saves never trigger the question, even from two browser tabs.

Old runs always show the flow exactly as they ran it. **Related flows** (toolbar) shows the flows that feed this one and the ones it feeds through exported datasets.

## Run parameters: one flow, many inputs

Do not copy a flow (or edit and save it) to run it on another folder: give it a **parameter**.

1. **Flow settings → Run parameters → Add parameter**: a name (`folder`), a type (*Folder* lets you browse storage), a default and a description.
2. In a step, use it as `${params.folder}` (e.g. `list_files` → `prefix`).
3. **Run**: the dialog shows one field per parameter, typed and checked (a number must be a number). Change the values for this run only; the flow keeps its defaults.
4. **Presets**: **Save as preset…** stores a set of values under a name ("High quality folder"); pick it from the **Preset** list next time.

Each run records its parameters; **Re-run** on a run's page uses the same ones. Schedules and sensors use the defaults.

**Names**: letters, digits and `_`, not starting with a digit (`folder`, `min_score`). Two parameters cannot share a name. The same holds in YAML: another name could never be used as `${params.…}`, so the flow shows an error.

The **default** must fit the type (a number for *Number*, `true` or `false` for *True / false*, text for *Text* and *Folder*): schedules and sensors run with the defaults, so a default of the wrong type is an error when you save, not a failed run later.

**Types**:

| Type | Holds | Example default |
|---|---|---|
| **Text** | any text | `invoices` |
| **Number** | a number; the run is refused if it is not one | `0.8` |
| **True / false** | a checkbox | `false` |
| **Folder (storage)** | a folder path inside a storage backend, with **Browse…** | `incoming/batch-07` |
| **JSON** | a list or object | `["*.pdf", "*.png"]` |

Where to use them:

| Where | Write |
|---|---|
| a step's parameter | `${params.folder}` |
| a condition (`when`) | `score < params.threshold` (no `${}`) |
| your operator's code | `ctx.params["folder"]` |

**Presets** in detail: a preset is a named set of values, saved on the flow at once (it is not part of the flow's versions). Picking a preset fills the fields; changing a field afterwards makes it a one-off value again. The bin icon deletes the selected preset. Up to 50 presets per flow; only people who may edit the flow can save or delete them.

Example: a flow converts a folder of scans. Its parameters are `folder` (Folder, default `incoming`) and `dpi` (Number, default `200`). Step `files` uses `list_files` with `prefix: ${params.folder}`, step `ocr` uses `dpi: ${params.dpi}`. To run it on another batch at higher quality, **Run**, set `folder` to `incoming/batch-08` and `dpi` to `300`, and **Save as preset…** "High quality" for next time.

Pitfalls:

- A **Folder** value is only the **path**; which storage it is on is decided by the step's own `backend` parameter. **Browse…** opens the storage of the steps that use the parameter. In **Flow settings** you can switch storage there, which also sets those steps' `backend`; in the run dialog the storage is fixed.
- Removing or renaming a parameter that a step still uses as `${params.x}` is refused when you save or run: "${params.x} is not a flow parameter". A condition using a missing `params.x` is refused too.
- A changed default only counts once you **Save** (and **Publish version** for schedules and sensors).
- A run parameter the flow does not have is refused when you start a run ("unknown run parameter(s) …"): check the spelling. **Re-run** of an earlier run drops the parameters the chosen version no longer has.

## Inline logic: Python inside the flow

Not every piece of logic deserves an operator. **Inline logic** is Python written straight into one step of one flow: no name to choose, no version to publish. Use it for one-off glue (rename a field, fix a format, a quick filter); make an **operator** when other flows could use it too.

| | Inline logic | Operator |
|---|---|---|
| Lives in | this flow (saved with it, versioned with its published versions) | the Operators library |
| Reusable by other flows | no | yes |
| Own versions, yank, Used by | no | yes |
| Code | the same Python: `flowsdk`, `process`, `params`, `input_kind`… | |

### Add an inline step

1. In the editor's left panel, unfold **New inline logic** at the top.
2. Drag one of the seven starting points onto the canvas:

| Starting point | Starts from | For |
|---|---|---|
| **Inline step (per item)** | `process(value, ctx)` | one item in, one result out (a `map`) |
| **Inline step (per batch)** | `process_batch(values, ctx)` | the same, a batch at a time (fast with models or vectorised code) |
| **Inline split (1 → many)** | `shape = "split"`, `yield` children | one item into many (a document into chunks) |
| **Inline merge (many → 1, after a split)** | `shape = "merge"` | the children of one parent back into one result (chunks into a document); set **Inputs → group of** to the split step |
| **Inline aggregate (all or a group → 1)** | `shape = "aggregate"` | one result for all items, or one per group (**Inputs → group by**): totals, reports, a combined table |
| **Inline source** | a source class | produce the flow's items yourself |
| **Inline sink (write somewhere outside)** | `shape = "sink"` | write each item to a system outside the run (an API, a database through `ctx.datasource`) |

3. Connect it like any step (drag from the box above to it).
4. **Double-click** the box (or **Logic → Edit code**) to open the code. Each starting point is a small working example with comments; change it.

The code dialog: the editor on the left; on the right the **Class** to use (empty = the only `Operator` subclass) and a summary of the contract (write for one item, no Ray code, return values, small numbers become fields). **Done** keeps the code in the step; **Save** the flow to keep it.

On the step's **Logic** tab you can also list **Requirements** (pip packages, one per line), as for an operator.

### Example: keep only large files' names

After `info` (from [Your first flow](/docs/your-first-flow)), drag **Inline step (per item)**, connect `info → it`, and write:

```python
from flowsdk import Operator, param

class BigName(Operator):
    input_kind = "json"
    output_ext = ".json"
    params = {"min_kb": param(50, description="Smallest size kept, in KB")}

    def process(self, info, ctx):
        kb = info["size"] / 1024
        return {"name": info.get("name", ""), "kb": round(kb, 1), "big": kb >= self.p["min_kb"]}
```

**Save**, **Run** with **Sample** `3` to try it on three files, look at the items, fix, run again. Its parameter `min_kb` appears on the step's **Params** tab like any operator's.

### From inline to operator, and back

- **Promote to operator…** (in the code dialog): give a name, a version (proposed) and a description, tick **use it in this step**, **Publish**. The code becomes a custom operator in the library, and the step now uses `name@version` instead of the inline code. Other flows can use it from now on.
- **Duplicate as inline step**: double-click a step that uses an operator to read its code; this button copies the code into the step as inline logic, so you can change it for this flow only (the operator itself is untouched).

Good to know: inline code is cached like an operator (changing the code recomputes that step and the ones after it); anyone who can open the flow can read it; a published flow version keeps the inline code it had.

## Flow settings

Click an empty spot on the canvas: the right panel shows **Flow settings**, everything that belongs to the flow as a whole rather than to one step.

| Setting | What it does | Saved |
|---|---|---|
| **Owner** | the person responsible for the flow; others open it read-only (with **Save as my copy**). **Change owner** is for admins | at once |
| **Co-editors** | people who may edit, save, publish and run the flow besides its owner (see **Owner and co-editors** below). Set by the owner or an admin | at once |
| **Name**, **Description** | how the flow is listed and found in search | at once, when you leave the field |
| **Docs link** | where people read about the flow: a docs page (`/docs/<page>#<section>`) or a web address (`https://…`). The **Docs** button in the Flows list and in the editor's toolbar opens it; the flows that ship with IDCP have one | at once, when you leave the field |
| **Run parameters** | named values that steps use as `${params.name}`; each run may change them | with **Save** (part of the flow version) |
| **Work storage** | where this flow's runs write their step outputs (`runs/<run id>/`) | with **Save** (part of the flow version) |
| **Tolerated failed items** | the share of a step's items (0 to 50 %) that may fail without failing the whole run | with **Save** (part of the flow version) |
| **Triggers** | start runs by themselves: on a schedule, or when an exported dataset gets a new version | at once |

Run parameters are explained above, work storage in [Storage](/docs/storage).

"With **Save**" means: the working copy has it after Save, test runs use it at once, and schedules and sensors use it after **Publish version**.

### Work storage

The storage backend where each run of this flow writes its step results, in a folder `runs/<run id>/`. Leave it on **platform default** unless you have a reason; the default is set by an admin (out of the box: `warm`).

Choose another backend when a flow writes a lot (put it on a large, cheap backend) or must be fast (a fast backend close to the cluster). The choice applies to **new** runs; earlier runs keep their files where they are. Results **reused** from the cache are not copied: they stay in the folder of the run that computed them.

To free space, delete the files of old runs: see [Runs](/docs/runs) and [Storage](/docs/storage).

### Owner and co-editors

A flow has **one owner** and, optionally, a list of **co-editors**, so a team can work on the same flow and nobody is blocked when the owner is away.

| Who | May |
|---|---|
| **Owner** | everything: edit, save, publish, run, control its runs, delete it, choose its co-editors. The contact person for the flow |
| **Co-editors** | edit, save, publish, run and control its runs, like the owner. Not: delete the flow, hand it over or change the co-editor list |
| **Admins** | everything |
| **Everyone else** | open it read-only, run nothing; **Save as my copy** makes their own flow from it |

To add co-editors: open the flow, click an empty spot on the canvas, and in **Flow settings → Co-editors** type part of the person's User ID (for example `jsmith`) and pick them (only active engineers and admins can be chosen). It is saved at once; remove someone with **×** next to their name. A flow can have up to 50 co-editors.

- When an admin hands the flow to a new owner, the previous owner stays on as a co-editor (remove them if they should not).
- Two people editing at the same time are protected by the warning described in **Two people editing the same flow**.
- The **Flows** list shows the owner, with "+2" when there are co-editors (hover for their names); the **Mine** filter shows the flows you own or co-edit.

### Tolerated failed items

By default (0 %) **one failed item fails the run**. That is the safe choice, but for big, messy inputs (thousands of scanned files, a few of them broken) it means a run never succeeds, so its exported dataset never gets a new version.

Set **Tolerated failed items** to the share of failures you accept, for example `1` (%):

- It is checked **per step**: a step with 1,000 items may then have up to 10 failed (or skipped because their input failed). The run looks at the worst step.
- **Within the limit**, the run **succeeds** with a yellow warning on its page ("Succeeded with 3 failed items…"), and its exported datasets get a new version as usual. The failed items are simply not in the result.
- **Over the limit** in any step, the run **fails** as before, and nothing is published. The red message names that step, for example "step unz: 1 of 3 item(s), 33.3 %; tolerated: 5.0 %".
- Either way the failed items stay listed on the run's **Items** tab with their errors. On a **failed** run, or one that succeeded with tolerated failed items, **Retry failed items** tries them again; after a retry the run is checked again.

Keep it small (a few %) and only on flows where a missing item is acceptable. The highest allowed value is 50 %. In YAML it is `execution.max_failed_ratio`, a fraction: `0.01` is 1 %.

Good to know: with a tolerance, an **aggregate** step runs on the items that succeeded, as long as the failed share of its input step is within the tolerance. Beyond it, or with no tolerance, **all** its groups are marked *upstream failed*. (A **merge** step only loses the one item whose child failed.)

### Quality checks

A run can succeed and still produce bad data: an empty table, missing values, a sudden drop in rows. **Quality
checks** catch that. They are **optional**: a step without checks works exactly as before. You find them on a step's
**Checks** tab. **Data quality → Check results** lists every check in use with its latest result.

**How they work.**

1. When every item of the run is done, the platform reads the step's data once: its output rows, or for a step that
   writes to a data source (`datasource_write`), the rows it wrote. Data in rows means tables, JSON, JSON Lines, CSV,
   Parquet and ORC; files such as PDFs have no rows to check: a step with such files gives *not checked* for every check. Checks run only when the run would otherwise succeed (a run
   that already failed is not checked).
2. Each check gives **passed**, **failed**, or **not checked** (the data could not be read).
3. A failed check of severity **error** (or one that could not be checked) **fails the run**, with the reason in the
   run's error, and the run's exported datasets get **no new version**. A failed check of severity **warning** only
   reports it: the run succeeds.
4. The results are on the run's page (**Quality checks**). Failures are sent to the person who started the run, the
   owners of the data and admins (notification `check.failed`).

Tables written while the run went cannot be held back: a failed check tells you, it does not undo the write.

To add one: **Checks → Add a check**. It starts as *At least N rows* (Min 1, severity *error*); change the kind, fill in its fields (see the table) and choose the severity. Remove one with its bin icon.

Rules with a number (rows, a share, Min/Max) also have a small optional **warn at** box next to the limit: fill it in to
warn early and fail only past the limit, in one check (for example fail below 1 row, warn below 1000). The kind select
also lists the team's **check rules** (grouped *Official rules* and *Custom rules*): presets and conditions made on
**Data quality → Check rules**. See [Check rules → A warning limit and an error limit in one check](/docs/check-rules#a-warning-limit-and-an-error-limit-in-one-check) and
[Check rules: presets and expression rules](/docs/check-rules#check-rules-presets-and-expression-rules).

**The checks.**

| Check | Passes when | Fill in |
|---|---|---|
| **At least N rows** | the data has at least *Min* rows | Min |
| **Never empty** | every row has a value in the field (not missing, null or blank) | Field |
| **Unique** | no two rows share a value in the field (empty ones ignored) | Field |
| **Allowed values only** | the field only holds the listed values | Field, allowed values (`a, b, c`) |
| **Within a range** | numbers in the field are between Min and Max | Field, Min and/or Max |
| **Few empty values** | at most this share of rows have the field empty | Field, max share (%) |
| **No big drop in rows** | the row count did not fall by more than this share since the last successful run of a published version | Max share (%) |
| **Text length** | the text has between Min and Max characters (no empty or huge training samples) | Field, Min and/or Max |
| **Chat format** | the field is a conversation: a list of messages with a `role` (system, user, assistant, tool) and `content` | Field |
| **Little personal data** | at most this share of rows contain an e-mail address, a phone number or a payment card number | Max share (%); a field, or empty for every text field |

Good to know:

- **No big drop in rows** compares with the last successful run of a *published* version (never with a test run).
  Don't use it on incremental reads (a watermark): those read only the new rows, so their count rises and falls.
- Checks read **all** rows (in one pass for all checks of a step), so on very large data they add time at the end
  of the run.
- Test runs (working copy) run the checks too, so you can try them; only published runs count in the data's quality
  history.

Every rule is explained in detail, with examples and when to use it, in [Check rules](/docs/check-rules).

**Choosing severity.** *Error* stops bad data: the run fails and its exported datasets get no new version. *Warning* only
tells you. A good start: *error* for things the next step cannot survive (empty output, missing ids, broken chat
format), *warning* for "looks unusual" (a drop in rows, more empty values than usual), and change a warning into an
error once you know its normal level.

In YAML a step's checks look like this (a share is a fraction: `0.05` is 5 %; `severity` is `error`, the default, or `warn`; `warn` holds an optional warning limit; a check rule is named with `rule` and `version`):

```yaml
steps:
  clean:
    operator: my_cleaner
    inputs: [read]
    checks:
      - { check: min_rows, args: { min: 1 }, warn: { min: 1000 } }
      - { check: not_null, args: { field: id } }
      - { check: max_empty, args: { field: text, ratio: 0.05 }, severity: warn }
      - { rule: amount-not-negative, version: 1 }
```

The data catalog can also hold checks **on a dataset** (its page → **Quality**): they run whenever a published run
writes that dataset, whichever flow it is. A dataset's checks can also look at the **whole dataset** rather than this
run's rows, and can be run with **Check now** or on a schedule. A step's checks always look at the step's own rows
(`scope: dataset` on a step is refused). See [Datasets](/docs/datasets).

## Triggers

A trigger starts a run without anyone pressing **Run**. There are two kinds; a flow can use one, both or none.

Rules shared by both:

- A triggered run uses the **latest published version** of the flow, never the working copy. A flow with no published version cannot be triggered (nothing starts; the API log says why). So: **Publish version** first.
- It uses the **default values** of the run parameters (presets and one-off values are for runs started by hand).
- Triggers are saved **as soon as you change them**: no Save or Publish needed. Ticking or unticking the box turns the trigger on or off.
- A triggered run is like any other: it shows on **Runs** with *schedule* or *sensor* as how it started, it reuses the cache, and it can be paused, re-run or deleted.
- The platform checks triggers every **10 seconds**, so a run starts up to 10 s after its time.
- A trigger does not wait for an earlier run of the same flow: if a run is still going when the next one is due, both run. Pick a schedule that leaves enough time.
- The per-person limit on runs going at once (**Admin → Settings**) does not apply to triggered runs.

### Schedule (cron)

Runs the flow at fixed times, written as a **cron expression**: five fields, separated by spaces.

```
┌ minute        (0-59)
│ ┌ hour        (0-23)
│ │ ┌ day of month (1-31)
│ │ │ ┌ month   (1-12)
│ │ │ │ ┌ day of week (0-6, 0 = Sunday)
0 2 * * *
```

`*` means "every". `*/15` means "every 15th", `1-5` a range, `9,18` a list. Examples:

| Expression | Runs |
|---|---|
| `0 2 * * *` | every day at 02:00 |
| `*/15 * * * *` | every 15 minutes |
| `0 * * * *` | every hour, on the hour |
| `30 6 * * 1-5` | Monday to Friday at 06:30 |
| `0 0 1 * *` | the first day of every month at midnight |
| `0 9,18 * * *` | every day at 09:00 and 18:00 |

Good to know:

- Times are in the **platform's time zone**, set by an admin in **Admin → Settings → General → Time zone** and shown under the cron field as a UTC offset ("Times in UTC+2 (the platform's time zone)"). A new installation uses the time zone of the server it runs on, unless the installer set another one.
- After you turn the schedule on (or change the expression), the first run is at the **next** matching time, not immediately. To run now as well, press **Run** and choose **Run: published version** in the dialog (or leave the working copy for a test run).
- If the platform was down at a scheduled time, it starts **one** run when it is back, not one for every missed time.
- An expression that cannot fire is refused when you leave the field, with the reason under it: a value out of range (`0 25 * * *`), a date that never comes (`0 0 30 2 *`, 30 February), or six fields (a seconds field would start a run several times a minute). An empty field is fine while the schedule is off.
- The schedule can only be turned on once the flow has a published version: schedules run the latest published version.

#### Example: a nightly import

A flow lists new files in a folder and loads them (`folder` is a run parameter with default `incoming`, used by `list_files` with `backend: cold` and `prefix: ${params.folder}`).

1. Build and test it with **Run**; then **Publish version**.
2. Flow settings → **Schedule (cron)**: tick it and enter `0 1 * * *`.
3. Every night at 01:00 (platform time) it runs on the latest published version. Files it already processed are **reused** from the cache, so only new files are computed.

To change what runs at night, edit the flow and **Publish version** again: the next scheduled run picks up the new version.

### When this dataset gets a new version (sensor)

Starts the flow each time an **exported dataset** gets a new version. This is how flows are **chained**: one flow produces data, the next consumes it as soon as it is there.

1. In the producing flow, select the step whose results you want to share; on its **Output** tab, **Export as dataset** (e.g. `scans-md`), and **Publish version**. Every successful run now adds a version of `scans-md`.
2. In the consuming flow, read the dataset with an `asset_items` source step (its `asset` parameter is `scans-md`; leave the version empty for the latest).
3. Flow settings → tick **When this dataset gets a new version** and enter (or pick from the list) the dataset name `scans-md`. **Publish version** of the consuming flow.

Good to know:

- Turning the sensor on does **not** start a run for the version that already exists: it remembers it and waits for the **next** one. To process the current data too, start one run yourself (**Run** → **Run: published version** in the dialog, so its own exports are published).
- The same is true when the exported dataset does not exist yet: its **first** version only arms the sensor; runs start from the second version on. Produce the first version before you rely on the chain, or start the first consuming run yourself.
- Changing the dataset name works the same way: the sensor arms on the new dataset's current version and waits for its next one.
- The name must be one that a flow exports (published or in a working copy); a misspelt name is refused under the field. A flow cannot watch a dataset it exports itself: each of its runs would start the next one.
- If several new versions appear within one check (10 s), the flow runs **once**, on the latest.
- The sensor only starts the flow; which version the flow reads is set by its source step (empty = latest, which is what you usually want).
- Only **successful runs of published versions** (not on a sample) make new versions, so test runs and sample runs of the producing flow never start the consumer.
- The dataset page's **Used by** tab shows under **Starts flows** that a new version starts this flow; **Related flows** in the editor toolbar shows the chain.

#### Example: the bundled chain

`pdf-ocr` publishes `scans-md`; `doc-stats` reads it (`asset_items`) and starts when `scans-md` gets a new version. Each successful `pdf-ocr` run makes a new `scans-md` version, and within 10 seconds `doc-stats` starts on it by itself.

### Turning a trigger off

Untick its box. Runs already started keep going; no new ones start. The expression or dataset name stays filled in, so you can turn it back on later.

## YAML

Every flow is also YAML (the **YAML** or **split** view): same flow, edited as text. Box positions on the canvas are kept separately.

```yaml
steps:
  files:
    operator: list_files
    params: {backend: cold, prefix: invoices, include: ["**/*.csv"]}
  good:
    operator: filter_records
    inputs: [files]
    params: {where: "amount > 0", format: parquet}
  totals:
    operator: aggregate_records
    inputs: [good]
    params: {by: [category], metrics: {orders: count, total: "sum:amount"}}
exports:
  - {step: totals, dataset: invoice-totals}
```

`exports` makes the step `totals` an exported dataset named `invoice-totals`. Older files that write `asset:` instead of `dataset:` still work.

The keys of a step, and the panel field each one matches:

| Key | Panel field | Example |
|---|---|---|
| `operator` | Logic → Operator, Version | `pdf_text`, `pdf_text@^1`, `pdf_text@draft` |
| `code` | inline logic: `{source, class, requirements}` | |
| `inputs` | Inputs | `[ocr]` |
| `join` | Inputs → Join mode | `zip` (default) or `union` |
| `when` | Inputs → Condition | `"score < params.threshold"` |
| `lookup` | Inputs → Lookup, Match, On, Key field | `threshold` (match group), `{step: customers, match: field, on: customer_id}`, `{step: customers, match: all}` |
| `context` | Inputs → Neighbour context | `{from: chunk, window: 1}` |
| `group_by` | Inputs → Group by | `doc` |
| `part_size` | Inputs → Slice size | `1000` |
| `group_of` | Inputs → Merge the children of | `chunk` |
| `uses` | Inputs → Data sources this step's code opens | `[orders-db]` |
| `params` | Params | `{dpi: "${params.dpi}"}` |
| `strategy`, `replicas`, `batch_size`, `max_in_flight`, `max_attempts` | Execution | `strategy: ray_actors` |
| `resources` | Execution → CPUs, GPUs, GPU memory (and `memory`, in bytes) | `{num_cpus: 2, num_gpus: 1, gpu_memory_gb: 16}` |
| `cache` | Execution → Item cache | `false` |
| `checks` | Checks | see *Quality checks* |

At the top level: `params` (run parameters and their defaults), `param_info` (their types and descriptions), `execution.storage` (work storage), `execution.max_failed_ratio` (tolerated failed items) and `exports` (exported datasets).

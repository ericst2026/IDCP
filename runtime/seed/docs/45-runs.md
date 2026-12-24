# Runs
<!-- section: pipelines -->

A **run** is one execution of a flow: it lists the source items, sends them through every step, and records what happened to each item. Every run keeps the exact flow, operator versions and parameters it used, so its history stays correct after the flow changes.

## A run

**Runs** lists every run; open one for its graph (with per-step counts), its items and its logs.

- **Pause / Resume / Cancel**: pausing stops new work; resuming continues exactly where it stopped. Cancel ends the run; finished items stay.
- **Retry failed items**: failed items go back to the queue; their downstream items are recomputed.
- **Failed or succeeded?** A run fails when any item fails, unless the flow allows a few failures (**Tolerated failed items** in [Flow settings](/docs/building-flows)). Within that limit the run succeeds and shows a yellow warning with the number of failed items; they stay listed on **Items** (filter: failed).
- **Re-run**: with the latest published version, with the working copy, or **as it was** (the same snapshot). **Recompute from step** redoes a step and everything after it, ignoring the cache there.
- **Items**: each item's status, output (preview and download), error, and **lineage** (the chain of items it came from).

A run's header shows its **size** (hover for per step). Runs of a working copy are labelled "working copy"; their graph is the snapshot they ran.

Who may control a run (pause, resume, cancel, retry, re-run, delete its files): the flow's **owner**, its **co-editors** and **admins**. Everyone else can look.

### Starting a run

A run starts in one of these ways:

| How | Runs | Shown as (Trigger) |
|---|---|---|
| **Run** in the flow editor | the **working copy** (a test run), or a published version chosen in the dialog | `manual` |
| **Re-run** on a run's page | see **Re-run** below | `manual` |
| a **schedule** (cron) | the latest published version | `schedule` |
| a **sensor** (an exported dataset got a new version) | the latest published version | `sensor` |

The **Run** dialog in the editor has:

| Field | What it does | Default |
|---|---|---|
| **Run** | what to run: the working copy, or **Run: published version v3** once the flow has one | the working copy |
| **Parameters** | one field per run parameter, typed and checked; a **Preset** fills them all (see [Building flows](/docs/building-flows)) | the flow's defaults |
| **Sample** | only the first N items of each source step. Use it to try a change in seconds | all items |
| **Recompute from** | this step and every step after it ignore the cache; earlier steps are reused | reuse whatever is unchanged |
| **Cache** | *ignore the cache for every step*: compute everything again | off |

An admin can limit how many runs one person may have queued or running at once (**Admin → Settings**). Over the limit, **Run** answers "you already have N run(s) going": wait for one to finish. Scheduled and sensor runs are not limited.

### Run statuses

| Status | Means | You can |
|---|---|---|
| **queued** | waiting for its driver (the program that hands out the work) to start | Pause, Cancel |
| **running** | items are being computed | Pause, Cancel |
| **pausing** | **Pause** was pressed: no new work starts, the batches already running finish | Cancel |
| **paused** | stopped; nothing runs, everything finished is kept | Resume, Cancel, Re-run, continue on latest version |
| **succeeded** | every item finished (or the failures are within the tolerance) and no *error* quality check failed | Re-run, Delete files; Retry failed items when items failed within the tolerance |
| **failed** | items failed beyond the tolerance, an *error* quality check failed, or the driver could not run. The reason is in the red banner | Retry failed items, Resume (when work is still waiting, or no item failed and no *error* check blocked it), Re-run, Delete files |
| **cancelled** | stopped for good by **Cancel** | Re-run, Delete files |

**stuck** is not a status but a warning badge on the **Runs** list and on the run's page: the run is *running* but no item has finished for 30 minutes (an admin can change the time, **Admin → Settings**). Admins get a `run.stuck` notification. The badge goes away by itself as soon as an item finishes. See **When a run is stuck** below.

When a run fails or succeeds, the person who started it and the admins get a notification (the bell at the top).

### Item statuses

Every item of every step has its own status (the **Items** tab, and the counts on the graph):

| Status | Means |
|---|---|
| **pending** | waiting for a worker |
| **running** | being computed now |
| **done** | computed in this run |
| **reused** | taken from the cache: an earlier run computed the same thing (see **Reused items** below) |
| **skipped** | the step's condition (`when`) was false; the input was passed on unchanged |
| **failed** | failed on every attempt (3 by default, **Execution → Max attempts**) |
| **upstream_failed** | not computed because an item it needs failed (an input, a child of a merge, a member of an aggregate) |

### Pause, resume, cancel

- **Pause** (on a queued or running run): no new batch starts; the batches already running finish, then the run is **paused**. Use it to free the cluster for something urgent, or to stop a long run during the day and continue at night.
- **Resume** (on a paused run): the run continues exactly where it stopped. Nothing finished is computed again, and the run keeps its versions and parameters.
- **Resume** on a **failed** run: continues the work that was still waiting. It is offered when the driver stopped before the work was done (it crashed or could not start: "driver error…", "could not start the driver…"), that is when items are still waiting, or when no item failed and no *error* quality check blocked the run. Items that already failed stay failed (within the tolerance the run can still succeed). To try failed items again, use **Retry failed items**.
- **Cancel** (asks first): the run stops for good. A queued or paused run is cancelled at once; a running one within a second or two, and the work in flight is dropped. Finished items stay, so a **Re-run** reuses them from the cache. A cancelled run cannot be resumed.

Pausing or cancelling does not use up an item's attempts.

### Retry failed items

Shown on a **failed** run that has failed items, and on a run that **succeeded** with failed items within the tolerance. It puts the failed items back in the queue (with their attempts counted from zero), clears the *upstream failed* items that depended on them, and restarts the same run. Aggregates and merges that were blocked by these items run once the retried items finish. When the run ends, it is judged again (tolerance, quality checks).

Use it when the failure was **temporary**: a network error, a data source that was briefly down, a worker that ran out of memory on a busy cluster. The retry runs the **same code and parameters** (they are pinned in the run). If the error is in the code or the data, fix the flow or the operator and start a **Re-run** instead.

Example: a run over 2,000 scans fails with 4 items "connection reset". Open the run, **Items → Status: failed** to read the errors, then **Retry failed items**: only those 4 items, and what depends on them, are computed.

### Re-run

The **Re-run** bar (on a finished or paused run) starts a **new** run. Every re-run keeps **this run's parameters**.

| Button | Runs | Use it when |
|---|---|---|
| **with latest published version** | the newest published version of the flow | you published a fix and want to apply it to the same inputs; also how to make a published run by hand (it adds versions of exported datasets when it succeeds) |
| **with working copy** | the flow's working copy as saved now | you are testing a change |
| **as it was** / **as it was (v3)** | exactly the flow this run used (its snapshot), even if the flow changed since | you want the same run again, for example after a source got new files |
| **recompute from step…** + **Run from** | the same flow as this run; the chosen step and every step after it ignore the cache | the step's result was wrong for a reason the cache cannot see (an outside system changed, a model file was replaced) |
| **continue on latest version** (paused runs only) | a new run on the latest published version; this run is marked "Superseded by" the new one | you paused a run to fix the flow; everything this run finished is reused where the steps did not change |

Thanks to the cache, a re-run only computes what is different: a re-run "as it was" of an unchanged source finishes almost at once, with most items **reused**.

### Reused items (the cache)

An item is **reused** when an earlier run (of this flow or another one) already computed the same step logic, with the same parameters, on the same input. Nothing is computed; the item points to the file written by that earlier run. This is why a fixed and re-run flow only computes what changed. The exact rules, and how to turn the cache off for a step, are under **Execution → The item cache** in [Building flows](/docs/building-flows).

Good to know:

- A reused item's file stays in the **earlier run's** folder. So a run with many reused items shows a small **size**: it wrote few files itself.
- If the files of that earlier run are deleted, the cache forgets them; the items that reused them are marked as removed, and the next run computes them again.
- The **Versions used** tab shows "no cache" next to the steps that were told to ignore it (Recompute from, or Cache: ignore).

## The run page

From top to bottom:

- **Header**: the run id, its status (with a **stuck** badge when it is stuck), the flow (link) and the version it ran ("v3" or "working copy"), how it started (`manual`, `schedule`, `sensor`), "recompute from *step*" and "sample of *N*" when used, and the **size** of its files ("1.2 GB in 340 files"; hover for the size per step). On the right, the buttons your status allows.
- **Banners**: the run used the working copy (and when it was saved); the run used an older version than the current one; "Superseded by" a newer run; its files were deleted (when and by whom); the **error** in red (why the run failed); a yellow **warning** when it succeeded with tolerated failed items.
- A line with when it was created, who started it (their User ID; not shown for scheduled and sensor runs), how long it took, and the item counts.
- **Quality checks** (when the flow has checks): one line per check with **Result** (passed, failed, not checked), **Step** (or "check of the dataset *name*" for a check set on a dataset), **Check**, **Severity** and **Detail** (for example "1 of 4 rows empty (25.00 %)"). Filter by result. The checks themselves are explained in [Building flows](/docs/building-flows) and [Check results](/docs/data-quality).
- The **graph**: the flow exactly as this run ran it, with live counts per step. **Click a step** to show only its items; click it again to show all.
- The **Re-run** bar, then three tabs: **Items**, **Logs**, **Versions used**.

The page refreshes by itself while the run is active.

### Items

One line per item of every step: **Step**, **Key** (for files, the path inside the folder), **Status**, **Fields** (the first small values the step returned, such as `pages=12 score=0.91`) and **Tries** (attempts used). Search by key; filter by step and status (each with its count); sort by any column.

Useful filters:

| To see | Filter |
|---|---|
| what went wrong | Status: **failed** (then open one to read its error) |
| what a condition left out | Status: **skipped** |
| what was taken from the cache | Status: **reused** |
| one step's results | Step: *name* (or click it on the graph) |

**Click an item** to open its details:

- **Error**: the full error message (the Python traceback) of the last attempt, when it failed.
- **Output**: where its result is stored, a **preview** (text, the first rows of a table, or the size of a binary file) and **Download**. A split step's item shows "N child items" instead: its children are items of the next step.
- **Details**: its fields, its meta (for example a file's `size` and `ext`), attempts, the input it read, its cache key and when it finished.
- **Lineage (where it came from)**: the chain of items that produced it, step by step back to the source item, each with its status and file. For a chunk of a document: `correct` ← `score` ← `chunk` ← `ocr` ← `files`. A source item shows "source item". For lineage across flows and datasets, see [Lineage](/docs/lineage).

### Logs

The run's own messages, newest first (the last 500): the driver starting, each source listing its partitions ("listing 12 partition(s)", "listing complete"), batches with failed or retried items ("batch: {'done': 6, 'retry': 2, 'failed': 0, 'stale': 0}": 2 items will be tried again), errors of the driver, and how the run ended. Filter by **Level** (info, warn, error) and **Step**; search the messages.

Good to know: an item's own error is on the item (**Items** tab), not here. Messages that operator code writes with `ctx.log` go to the Ray job logs, not to this tab: see [Running on Ray](/docs/running-on-ray).

### Versions used

Everything the run used, pinned so its history stays exact after flows and operators change. One line per step:

| Column | Shows |
|---|---|
| **Step** | the step id and its shape |
| **Step logic** | the operator and exact version (`pdf_text@1.2.0`), or `inline · <code hash>` for inline code |
| **Signature** | a fingerprint of the step logic and parameters (the first part of every cache key); "· no cache" when the step ignored the cache |
| **Execution** | strategy, replicas (×2) and batch size |

The footer shows the runtime and SDK versions and the run parameters (`{"folder": "incoming", "dpi": 300}`). Compare two runs' signatures to see whether a step's logic or parameters changed between them.

### When a run is stuck or its driver stops

A run marked **stuck** is still running but nothing has finished for a while. Common causes:

- one very slow item (a huge file, a slow model);
- the cluster has no room for the step: it asks for GPUs or CPUs that are all in use, or that no machine has;
- an outside system that does not answer.

What to do: look at **Items** (status *running*: which items, since when), the **Logs**, and the cluster in the Ray dashboard ([Running on Ray](/docs/running-on-ray)). If it cannot move, **Pause** or **Cancel** it, fix the cause (for example lower **GPUs per task**), and **Re-run**.

If the run's driver itself stops (its machine restarts), IDCP notices within about 2 minutes and starts a new driver for the same run. Items that were being computed by lost workers go back to the queue (after up to 10 minutes). Nothing finished is lost, and you do not need to do anything.

A short network problem between the cluster and IDCP (the server restarting, a name lookup failing, a very busy machine) does not fail the run either: the driver keeps trying for about 5 minutes. If IDCP is still out of reach after that, the driver stops and the run stays *running*: once IDCP answers again, it starts a new driver as above. When the cluster itself answers slowly, IDCP waits (up to 10 minutes) before it decides the driver is gone, so a busy run is not shown as failed while it is still working.

## The Runs list

**Runs** shows every run, newest first, a page at a time:

| Column | Shows |
|---|---|
| **Run** | the run id (open it) |
| **Flow** | the flow name and version ("working copy" for runs of the working copy) |
| **Status** | the status, a **stuck** badge, and "→ *run id*" when a newer run superseded it |
| **Trigger** | `manual`, `schedule` or `sensor`, plus "from *step*" and "sample *N*" when used |
| **Items** | the item counts by status |
| **Started by** | the User ID of who started it (empty for scheduled and sensor runs: see **Trigger**) |
| **Created**, **Duration** | when it was created, how long it ran (still counting while active) |
| **Files** | the size of its files, or "deleted" |

Search by run id or flow name; filter by **Status**, **Flow** and **Trigger**; sort by clicking a column. Admins can select several runs and **Pause** or **Cancel** them at once.

## Freeing space: delete a run's files

On a finished run's page, the **trash icon** deletes its files and keeps its history (items, lineage, logs). The cache forgets those outputs, so the next run recomputes them. Refused while the run may still write, and when the latest version of an exported dataset uses its files. On **Storage**, click a backend: its details show the run files on it per flow, with each flow's largest run.

In more detail:

- **When**: only on **succeeded**, **failed** or **cancelled** runs. A paused run must be cancelled first.
- **Confirm**: the dialog shows how much will be freed ("2.4 GB, 1,830 files"). It cannot be undone.
- **Kept**: the run's history, item list, lineage, logs and quality check results. **Gone**: its outputs: previews and downloads stop working, and a banner on the run says when and by whom the files were deleted.
- **The cache**: forgets these outputs, so the next run computes those items again. Later runs that had **reused** them are told: their items are marked as removed (the result message says how many).
- **Refused** when this run made the **latest** version of an exported dataset, because other flows read it. Publish a newer version first, or delete the files of an older run.
- **Refused** too when the latest version of an exported dataset **reused** items from this run (the cache points to the files of the run that computed them, often a test run of the working copy). Publish a version that computes them again (**Recompute from**), or keep this run. The automatic cleanup skips such runs.

Which runs to delete: test runs of the working copy, failed runs you have understood, and old runs of flows that run every day. Keep the runs that hold an exported dataset's current version (IDCP refuses to delete them anyway).

An admin can also have old run files deleted automatically, keeping each flow's newest runs: see [Settings → Cleanup](/docs/settings#cleanup) and [Storage](/docs/storage).

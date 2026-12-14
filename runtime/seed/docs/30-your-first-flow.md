# Your first flow
<!-- section: start -->

A 15-minute walk-through: build a flow that lists the sample PDFs, describes each file and totals their size. It uses only standard operators and the sample files every installation has in **cold** storage (`scans/`: six small PDFs in nested folders, such as `scans/2023/contracts/nda.pdf`).

You need the **engineer** or **admin** role (viewers can look, but not create flows).

```
files ──▶ info ──▶ summary
(list)    (per file)  (all together)
```

## 1. Create the flow

1. **Flows → New flow**. Name it `my-first-flow`.
2. The editor opens: operators on the left (the palette), the canvas in the middle, and on the right the panel of the selected step, with its tabs **Logic**, **Inputs**, **Params**, **Execution** and **Output**.

## 2. Add the source: list the files

1. In the left panel's search, type `list files` and drag **list_files** onto the canvas.
2. Click the box. On the right, **Params**:
   - `backend`: `cold`
   - `prefix`: `scans`
   - `include`: `["**/*.pdf"]` (every PDF at any depth)
3. Rename the step to `files` (the name field at the top of the panel).

`list_files` makes **one item per file**. The item key is the file's path below the prefix, without extension (e.g. `2023/contracts/nda`), so every later step keeps the same folder structure. It also records each file's `size`, `ext` and `name`, which later steps and conditions can use.

Leave the **Execution** tab as it is: the defaults are right for small steps like these (see [Running on Ray](/docs/running-on-ray) when your data grows).

## 3. Describe each file

1. With `files` selected, press **Ctrl+K**, type `file info`, Enter. The new step is added below `files` and already connected to it.
2. Rename it `info`. It needs no parameters.

`file_info` reads each file once and returns its size, SHA-256, type (`application/pdf`) and more. Numbers and short texts in its result become the item's **fields**.

## 4. Total the sizes of all files

1. With `info` selected, press **Ctrl+K**, type `summarize items`, Enter. Rename the new step `summary`.
2. On `summary`, **Params**: `fields`: `["size"]` (total only the `size` field).

`summarize_items` is an **aggregate**: it waits until `info` has finished every file, then makes **one** result for all of them: how many files, and the total of their sizes. Its result looks like this (your total will differ):

```json
{"group": "all", "items": 6, "total_size": 48213}
```

## 5. Save and run

1. Click **Save** (the disk icon): this keeps your **working copy**; nothing runs by itself. If the flow has a mistake (a step without input, an unknown parameter), saving still works, but running shows what to fix.
2. Click **Run** (it saves first if needed). The dialog **Run the working copy** opens. You can leave everything as it is:
   - **Parameters**: values for this run only (this flow has none);
   - **Sample**: only the first N source items, to try a change quickly;
   - **Recompute from** and **Cache**: ignore earlier results for some or all steps.
3. Click **Run** in the dialog. The run page opens.
4. Watch the graph: each box shows how many items are pending, running, done, reused, skipped or failed. `summary` waits until `info` is complete (it is an **aggregate**: it needs everything).
5. Open the **Items** tab, click an item of `info`: its output (the JSON), its fields, and its **lineage** (which file it came from).
6. Open `summary`'s single item: the number of files and the total of their sizes.

If the run stays **queued** or nothing moves, look at **Dashboard → Ray workers**: with 0 workers, runs wait until one joins (an admin starts them). If items **failed**, click one: its error says why.

## 6. Change something: only that part runs again

1. Back in the flow, on `summary` set `fields` to `[]` (total every numeric field). **Save**, **Run**.
2. On the new run, `info` shows **reused**: its results came from the cache, because neither its input files nor its settings changed. `files` shows **done**, as always: a source lists the folder again in every run (that is how new files are found), which takes a moment. Only `summary` was computed again.

This is the cache at work: change a parameter, and only that step and the steps after it recompute. Add a seventh PDF to `scans/` and run again: only the new file goes through `info`. See [Concepts](/docs/concepts) for exactly what makes an item reusable.

> **Conditions (`when`)** decide, item by item, whether a step does its work. Try it: on `info`, **Inputs** tab, **Condition (when)**: `size > 2000`. On a map step, `when: size > 2000` computes only files bigger than 2000 bytes; the others are marked **skipped** and passed on **unchanged** to the next step (a condition skips work, it does not remove items: to drop rows of a table, use `filter_records`). On an aggregate the condition is checked once, for the whole group (its fields are `count` and the group-by value).

## 7. Publish

When you are happy, click **Publish version**, write what it does ("first flow: PDF sizes"), and click **Publish**. It becomes **v1**:
- schedules and sensors run published versions only, so this is what you would schedule (Flow settings → Triggers);
- you can keep editing the working copy for v2 without disturbing v1;
- the **Run** button in the editor still runs the working copy by default. To run v1 by hand, click **Run** and in the dialog choose **Run: published version v1**.

## 8. Make the result available to other flows (optional)

Select `summary`, open **Output**, and export it as a dataset named `pdf-sizes` (**Export as dataset**). Publish again (v2). Every successful run **of a published version** now adds a version of `pdf-sizes` (runs of the working copy never do), which other flows can read with `asset_items`, or be started by (*When this dataset gets a new version* in their Flow settings).

To see it: click **Run** and choose **Run: published version v2**; when that run succeeds, **Data catalog → Datasets** (kind *Exported*) shows `pdf-sizes` v1. See [Datasets](/docs/datasets), *Exported datasets*.

## What you used

| Idea | Where |
|---|---|
| items and keys | `list_files` made one item per file |
| fields | `file_info`'s `size`, totalled by `summarize_items` |
| shapes | a source, a map (`file_info`), an aggregate (`summarize_items`) |
| working copy, publish | Save, Publish version |
| the cache | the second run reused `info` |
| run dialog | parameters, sample, recompute, cache |
| exported datasets | `pdf-sizes`, made by runs of a published version |

Next: [Building flows](/docs/building-flows) for everything the editor can do, and [Writing operators](/docs/writing-operators) to write your own step logic.

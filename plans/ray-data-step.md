# Ray Data steps: one step that runs over the whole cluster (design)

*Draft: a design for discussion, not built yet.*

## Why

A normal step works on **items**. Each item runs as one Ray task on one CPU. That is what gives resume, cache,
per-item lineage and checks. But it has two limits for very large data, such as 100 Parquet files of 8 GB each:

- **A big file is one item.** `split_parquet` fixes this, at the cost of one extra copy.
- **Steps that need all rows at once end on one CPU.** Exact dedupe across all files, sort, and group-by all have
  this problem.

**Ray Data** is the part of Ray made for exactly this:
- it reads big Parquet files in blocks;
- it streams them through every CPU as Arrow batches, which is much faster than Python rows;
- it can shuffle rows by a key, which makes cross-file dedupe and group-by parallel.

We already run Ray 2.49.2, so no new cluster is needed.

## The idea

There is a new kind of step: a **Ray Data step**. To the flow it looks like any other step:

- **Inputs:** the files of the input steps' items, as usual.
- **Outputs:** files, as usual. The platform lists the files the step wrote and makes **one output item per file**,
  so the next steps (normal or Ray Data) carry on unchanged.

Inside, it is **one Ray Data job** over the whole cluster, not one task per item.

```
list_files ─► [Ray Data step: read Parquet → clean → filter → exact dedupe → write Parquet] ─► publish / export
   items          one job, the cluster splits and shuffles by itself                         items again
```

## How an operator is written

An operator gets a Ray `Dataset` and returns a `Dataset`. The platform does the reading and the writing.

```python
from flowsdk import RayDataOperator, param

class DropShort(RayDataOperator):
    name = "drop_short_texts"
    params = {"min_words": param(50)}

    def pipeline(self, ds, ctx):
        n = self.p["min_words"]
        return ds.filter(lambda r: len(r["text"].split()) >= n)   # or map_batches(...) for speed
```

- **Reading:** `ray.data.read_parquet` (or json/csv) over the input items' files, with the storage credentials
  filled in. Big files are split into blocks automatically.
- **Writing:** `write_parquet` into the run's work area, in files of about `target_mb`.
- **Standard Ray Data operators**, for no-code use:
  - `rd_filter` (a condition, the same syntax as `filter_records`);
  - `rd_reshape` (select, rename and cast fields);
  - `rd_exact_dedup` (see below);
  - `rd_aggregate` (group by and count, sum, min or max);
  - `rd_sort`.
- **Curator:** the `curator_text_*` modify and filter functions get a batch form, so the same modifiers and filters
  run inside a Ray Data step.

## Exact dedupe across all files

This is the most important reason to build Ray Data steps. Only hashes are shuffled, never the text:

1. **Hash.** `map_batches` adds `_hash` (MD5 of the text) and `_order` (input file order and row number), for a
   fixed, repeatable "first copy".
2. **Find the first copies.** Group by `_hash` and take the minimum `_order`. This shuffle moves about 30 bytes
   per row, so even a billion rows is about 30 GB.
3. **Keep them.** Join the rows with the winners on `_order`, then drop the helper columns.

Two identical texts always have the same hash, so they always meet in the same shuffle partition. The result is
the same as one CPU looking at all rows, only in parallel. Ray 2.49 has hash shuffle for group-by and for `join`;
this needs checking on our cluster with a real test.

## What the platform keeps, and what changes

| | Normal step | Ray Data step |
|---|---|---|
| Unit of work | item (one task each) | the whole step (one job) |
| Resume after a failure | only the failed items | Ray retries failed blocks; if the job dies, the step runs again |
| Cache | per item | per step: same operator, parameters and input fingerprints mean it is skipped |
| Lineage | per item | step level: these input files gave these output files |
| Progress on the run page | items done / total | rows and blocks done (from Ray Data's stats), and the Ray dashboard link |
| Checks | per item and per dataset | on the output files and the dataset, as now |
| Writing code | `process(item, ctx)` | `pipeline(ds, ctx)` |

Other points:
- **Sharing the cluster.** A Ray Data job takes every free CPU by default. The step gets a **max CPUs** setting
  (Ray Data resource limits), so other runs keep a share.
- **Memory.** Ray Data spills to disk by itself when blocks don't fit. The workers' object store and local disk
  sizes matter more than now.
- **Sample runs.** "Run on sample" reads only the first N rows (`ds.limit`), so testing stays quick.
- **Pause and stop.** Stop cancels the job. Pause becomes "stop, and start again from the beginning of this step".

## Order of work

1. **Runtime:**
   - the `RayDataOperator` base class;
   - the driver runs the step as one job (read → pipeline → write);
   - list the outputs as items;
   - the ledger records the step as one unit.
2. **Standard operators:** `rd_filter`, `rd_reshape`, `rd_exact_dedup`.
3. **Real test:**
   - generate 10 × 8 GB of text Parquet with planted duplicates across files;
   - measure time and memory against the item model with `split_parquet`.
4. **Editor and run page:**
   - the step's settings (max CPUs, target file size);
   - progress in rows.
5. **Curator:** batch forms of the modify and filter functions; then `rd_aggregate` and `rd_sort`.
6. **Docs:** "When to use a Ray Data step" in Building flows. The answer: very large data, and anything that needs
   all rows at once.

## Open questions

1. **Who writes these operators?** Engineers in Python only, or should the standard `rd_*` operators cover most
   needs without code?
2. **Can a step mix item and Ray Data operators?** I suggest no: a Ray Data step holds a chain of `rd_*`
   operators only, so one job runs the whole chain without saving between them.
3. **Dedupe's "first copy":** input order (file, then row), as proposed, or a field such as the newest `updated_at`?
4. **Fuzzy dedupe** (near-duplicates, MinHash): later, on the same shuffle pattern. Some of it is GPU work, which we
   agreed to discuss later.

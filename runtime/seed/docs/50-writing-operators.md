# Writing operators
<!-- section: pipelines -->

An operator is a Python class written for **one item** (or one batch). It contains **no Ray code**: the platform reads each item's input for you, calls your method on many workers at once, stores what you return and tracks every item (retries, cache, lineage).

This page has a short tutorial first, then a reference: declarations, parameters, what `ctx` gives you, one example per shape, packages, versions, caching and testing. For the operators that ship with IDCP, see [Standard operators](/docs/standard-operators).

## Tutorial: your first operator

A 20-minute walk-through to start with: write your own step logic in Python, use it in the flow from [Your first flow](/docs/your-first-flow), then improve it safely with a working copy. You need the **engineer** role.

What it does: for each file described by `file_info`, it says whether the file is **small** or **large**, with a size limit you can set per step.

```
files ──▶ info ──▶ size ──▶ summary
                 (your operator)
```

### 1. Write it

1. **Operators → New operator**. The editor opens: code on the left, the operator's details on the right.
2. Replace the code with:

```python
from flowsdk import Operator, param

class SizeClass(Operator):
    """Labels each file small or large by its size."""
    input_kind = "json"          # the step before gives JSON (file_info's result): you get a dict
    output_ext = ".json"         # what you return is stored as JSON
    params = {
        "limit_kb": param(100, description="Files bigger than this many KB are large"),
    }

    def process(self, info, ctx):
        kb = round(info["size"] / 1024, 1)
        return {"size_kb": kb, "size_class": "large" if kb > self.p["limit_kb"] else "small"}
```

3. On the right: **Name** `size_class`, **Version** `0.1.0`, **Shape** `map` (one item in, one result out). Leave **Class** empty (the only class in the code is used). Write a **Description**: it is shown in the palette and on the operator's page, and search uses it. (The docstring is only a comment for readers of the code; the description field, or a class attribute `description = "..."`, is what IDCP shows.) **Docs link** is optional: where people read about the operator, a docs page (`/docs/<page>#<section>`) or a web address (`https://…`). The **Docs** button in the Operators list and on the operator's page opens it. Like the description, it applies at once and is not part of a version; the standard operators have one.
4. Click **Check**: it reads the code without running it and shows what it found (shape, input kind, the `limit_kb` parameter), or what is wrong (a typo, a missing `process`, a `shape` or `input_kind` that does not exist). Publishing refuses the same problems.
5. Click **Publish size_class@0.1.0**. The operator's page opens: it is **custom** (yours) and version 0.1.0 exists.

Line by line:

| Line | Why |
|---|---|
| `input_kind = "json"` | the platform reads the previous step's output for you and parses it: `info` is a dict. Other kinds: `text`, `records`, `file` (see **Declarations** below) |
| `params = {...}` | appears on the step's **Params** tab; read it with `self.p["limit_kb"]` |
| `process(self, info, ctx)` | called once per item, on many workers at once. No loops over files, no Ray code |
| `return {...}` | stored as the item's output. `size_kb` and `size_class` are small values, so they also become the item's **fields** |

### 2. Use it in a flow

1. Open `my-first-flow` (from [Your first flow](/docs/your-first-flow)).
2. Select `info`, press **Ctrl+K**, type `size class`, Enter. The new step is added after `info`. Rename it `size`.
3. The new step sits between `info` and nothing: drag from `size`'s bottom handle to `summary`'s top, and delete the old arrow `info → summary` (click it, Delete key). Now `files → info → size → summary`.
4. Click `size`, open **Params**: `limit_kb` shows `100`. Set it to `50`.
5. **Save**, **Run**. `files` and `info` are **reused** (nothing changed for them); only `size` and `summary` run.
6. On the run page, **Items**, pick an item of `size`: its output `{"size_kb": 74.2, "size_class": "large"}` and its fields.

Fields are useful right away: select `summary`, **Inputs**, and set `group_by` to `size_class`: the summary is now made **per class** (one result for small files, one for large).

### 3. Change it safely: the working copy

You want the label `medium` too. Flows using `size_class` must not break while you try.

1. On the operator's page, **Edit**. Change `process`:

```python
    def process(self, info, ctx):
        kb = round(info["size"] / 1024, 1)
        limit = self.p["limit_kb"]
        label = "small" if kb <= limit / 2 else "medium" if kb <= limit else "large"
        return {"size_kb": kb, "size_class": label}
```

2. Click **Save** (the disk icon). Because a run has already used 0.1.0 (step 2), Save keeps your change as the operator's **working copy**: no version is made, and every flow still uses 0.1.0. (If no run had used the latest version yet, Save would update that version in place: see **Edit, test, publish** below.)
3. Test it: in `my-first-flow`, select `size`, **Logic** tab, set **Version** to `draft`. **Save**, **Run** (in the run dialog, **Sample** `3` runs only three files: fast). Check the items.
4. Wrong? Edit, Save, Run again, as often as you like. Want to give up? **Discard working copy** on the editor.
5. When it works: **Publish size_class@0.1.1** (the editor proposes the next version; write in **What changed** what you did).
6. In the flow, set the step's **Version** back to empty (= latest, now 0.1.1). **Save**.

A flow that uses `draft` can run, but cannot be **published**: published flows use only published operators, so nobody's scheduled run depends on something still being edited.

### 4. If a version is bad

On the operator's page, **Yank** a version: new runs refuse it, and flows on "latest" fall back to the version before (**Un-yank** undoes it). Fix the code and publish the next version. **Used by flows** shows which flows use the operator; **Used in runs** shows the runs that used each version (and what they published), so you know what to recompute.

One-off logic for a single flow can also be written **inline** in the flow: see **Inline logic** in [Building flows](/docs/building-flows), and **Inline logic or an operator?** below.

## Anatomy of an operator

```python
from flowsdk import Operator, param          # the only module you import from the platform

class WordCount(Operator):
    """Counts the words of a text file."""   # a comment for readers of the code
    description = "Counts the words of a text file."   # shown in the palette (or fill the editor's Description)
    input_kind = "text"                      # the platform reads the file and gives you a str
    output_ext = ".json"                     # what you return is stored as JSON
    params = {                               # settings the flow designer fills in (Params tab)
        "min_len": param(1, description="Shortest word counted"),
    }

    def setup(self, ctx):                    # once per worker before any item: load models, open clients
        self.seen = 0                        # (never use this to share results between items)

    def process(self, text, ctx):            # called for each item
        words = [w for w in text.split() if len(w) >= self.p["min_len"]]
        return {"words": len(words), "chars": len(text)}
```

What happens for an item `notes/2026/a` (file `notes/2026/a.txt`):
1. The platform reads the file as text (`input_kind = "text"`) and calls `process(text, ctx)`.
2. You return a dict; it is stored as `…/<step>/notes/2026/a.json`.
3. Small numbers in the dict (`words`, `chars`) become the item's **fields**: a later step can say `when: words > 100`.

The **item key** (`notes/2026/a`) stays the same through every step. Your output is stored under the step's folder with that key and your `output_ext`, so later steps mirror the input folder tree.

## Declarations

Declarations are **class attributes**. All are optional; the defaults are in the second column.

| Attribute | Default | Meaning | Values |
|---|---|---|---|
| `shape` | `map` | how items flow through the step | `map`, `split`, `merge`, `aggregate`, `sink`; sources subclass `SourceOperator` (shape `source`) |
| `input_kind` | `file` (`none` for sources) | what `process` receives | `file`: an `Item` handle (nothing read yet); `text`: a str; `json`: a dict/list; `records`: a list of row dicts (JSON, JSONL, CSV, Parquet, database pages) |
| `output_ext` | `.json` | the stored output's extension | `.json`, `.md`, `.parquet`, … or `"same"` (keep the input's) |
| `params` | `{}` | the step's settings | `{"name": param(default, description=…, enum=[…])}`; read as `self.p["name"]` |
| `resources` | 1 CPU, no GPU | what each task reserves on the cluster | `{"num_cpus": 2}`, `{"num_gpus": 1}`, `{"memory": 4_000_000_000}`, `{"num_gpus": 1, "gpu_memory_gb": 16}` |
| `requirements` | none | pip packages the workers install | `["pypdf==4.3.1"]` (set in the editor's **Requirements** box or in `operator.yaml`, not in the class) |
| `deterministic` | `True` | same input → same output? | `False` for LLMs, web calls and anything random: no cache |
| `description`, `category` | | shown in the registry | the editor's **Description** (or the one in `operator.yaml`) wins over the class attribute; `category` groups the operator |
| `name`, `version` | | informative only | the name and version that count are the editor's fields (or `operator.yaml`) |

### Shape

Pick the shape by how many items go in and come out. A step in a flow can override the shape, but normally the operator's shape is used.

| Shape | In → out | Typical use |
|---|---|---|
| `map` | 1 item → 1 output | convert, clean, score, extract |
| `split` | 1 item → many child items | cut a document into chunks, a table into pieces |
| `merge` | the children of 1 parent → 1 output | put chunks back into one document |
| `aggregate` | all items (or one `group_by` group) → 1 output | totals, one combined table, deduplication |
| `sink` | 1 item → a receipt | write to a database, upload, publish |
| `source` | nothing → many items | list files, read a database in pages |

See **Which methods to write** and **One example per shape** below.

### input_kind: what your method receives

| `input_kind` | You get | Use it for | Watch out |
|---|---|---|---|
| `file` | an `Item` handle: nothing is read until you ask | binary files (PDF, images, zip), huge files, files you only copy | read with `item.open()` or `item.rows()` to stream; `item.read_bytes()` loads the whole file |
| `text` | the file decoded as UTF-8 (`str`) | text and Markdown | the whole file is in memory; a non-UTF-8 file fails the item |
| `json` | the parsed JSON (`dict` or `list`) | results of earlier steps (most of them are JSON) | the whole file is in memory |
| `records` | a `list` of row dicts | small and medium tables (JSON, JSON Lines, CSV, Parquet, ORC, database pages) | the whole table is in memory; CSV values arrive as text. For big tables use `file` + `item.rows()` |

With `records`, the format is taken from the file extension; without one, Parquet and ORC are recognised by their first bytes, then JSON, then JSON Lines, then CSV (the delimiter is guessed: `,` `;` tab `|`).

### output_ext

The extension of what the platform stores for you. `"same"` keeps the input's extension (`.bin` when it has none). You can also choose the extension **per item**: return `Output(data, ext=".csv")`.

Some standard operators set the extension from a parameter: they assign `self.output_ext = self.p["ext"]` in `__init__`. That works at run time; the operator's page still shows the class value.

### Parameters: `param(...)`

```python
from flowsdk import param

params = {
    "limit_kb":  param(100, description="Files bigger than this many KB are large"),
    "mode":      param("drop", description="What to do with bad rows", enum=["drop", "mark", "fail"]),
    "fields":    param([], description="Fields to check (empty: all)"),
    "threshold": param(None, type="number", description="Optional cut-off"),
}
```

`param(default, *, type=None, description="", enum=None)`:

| Argument | Meaning |
|---|---|
| `default` | the value when the step does not set one |
| `type` | the kind of value. Left out, it comes from the default: `True`/`False` → `boolean`, `3` → `integer`, `0.5` → `number`, `[]` → `array`, `{}` → `object`, anything else (text, `None`) → `string`. Give it when the default is `None` |
| `description` | the help text on the **Params** tab |
| `enum` | the allowed values: the Params tab shows a drop-down list (for any type, numbers included) |

How the **Params** tab shows each type: `boolean` a checkbox, `integer`/`number` a number box, `array`/`object` a JSON box, any parameter with `enum` a drop-down list, other text a text box.

Read the values with `self.p["name"]`: the step's value, or the default. Every value can also be a run parameter: `${params.name}` (see *Run parameters* in [Building flows](/docs/building-flows)).

Pitfalls:

- **Use a list default for list parameters.** `param([])`, not `param("")`: otherwise the Params tab offers a text box.
- **Unknown names are refused.** A step that sets a parameter the operator does not declare fails the flow check (*unknown parameter(s) …*). Rename a parameter only in a new version, and update the flows.
- **The default `0` makes an integer.** For a fraction such as `0.5`, write the default as `0.0`.
- **Don't change `self.p` in `process`.** It is shared by every item of the worker.

### Declarations are read without running your code

When you click **Check**, publish a version or save a flow, IDCP reads the declarations **statically**: it parses the file and never runs it (the server never runs operator code). So a declaration must be something that can be read without running Python.

| Allowed | Example |
|---|---|
| plain values: text, numbers (also `-1`, `4_000_000_000`), `True`/`False`/`None`, lists, tuples, dicts | `output_ext = ".md"`, `resources = {"num_gpus": 1}` |
| `param(...)` calls whose arguments are allowed values | `param(100, description="…")` |
| names of **module-level constants** assigned a plain value (a constant may use an earlier constant) | `FORMATS = ["jsonl", "csv"]` then `param("jsonl", enum=FORMATS)` |
| several attributes on one line | `shape, input_kind = "aggregate", "records"` |

| Not allowed (not read) | Example | Write instead |
|---|---|---|
| arithmetic and other computed values | `{"memory": 4 * 1024**3}` | `{"memory": 4_294_967_296}` |
| function calls other than `param` | `param(sorted(WORDS))`, `list(range(5))` | `param(["a", "b"])` |
| names imported from another module | `from .consts import FORMATS` | define the constant in the same file |
| attributes inherited from a base class | `class A(MyBase)` where `MyBase` sets `shape` | repeat the declarations in the class itself |
| f-strings, comprehensions, class attributes of other classes | `param(f"{X}-x")` | a plain value |

**`params` must be readable completely.** One computed value inside it is refused: *params['limit'] (line 12): only plain values, param(...) and module-level constants can be read without running the code*. **Check**, publishing and uploading then fail until you write it as a plain value. **Other attributes that cannot be read are skipped without an error:** a skipped `shape` falls back to `map`, `input_kind` to `file`, `output_ext` to `.json`. So after every change, click **Check** and make sure it lists your shape, input kind and every parameter.

At run time the worker imports your class normally, so computed values outside `params` do work there; only what the platform shows and checks comes from the static reading.

### Resources

`resources` is what one task of the step reserves on the cluster: `num_cpus` (default 1), `num_gpus` (default 0), `memory` (bytes), and `gpu_memory_gb`: the free GPU memory your model needs, checked before `setup()` so a GPU used by another program stops the step with a clear message instead of an out-of-memory error. The step's **Resources** settings override the operator's. Reserve a GPU only when your code uses one: a task waits until a worker with a free GPU exists. See [Running on Ray](/docs/running-on-ray).

### Requirements

*Requirements* are the extra Python packages your operator needs: one per line in the editor's **Requirements** box
(or `requirements:` in `operator.yaml`), written as for `pip install`, e.g.

```
omegaconf==2.4.0
regex==2024.11.6
```

There is **no button to press and nothing to install by hand**: you list the packages, IDCP checks them when you
publish, and Ray installs what is missing on the workers when the step runs.

**1. When you publish (or press Check), IDCP checks each package** on the Ray cluster and shows one of:

| Result | Meaning | What happens |
|---|---|---|
| **in the image** | the workers already have a version that fits (the version is shown) | nothing is installed: the step starts at once |
| **will be installed** | the package server has it | installed on each worker the first time a step needs it (see below) |
| **clashes with Ray** | it would change a package Ray or IDCP itself runs on: `numpy`, `pyarrow`, `pandas`, `pydantic`, `grpcio`, `protobuf`, `ray`… | refused: use the version the image has (shown in the message), or ask an admin to change the image |
| **not in the package index** | the package server has no such package or version | refused: correct the name or version, or ask the people who run the package server to add it |
| **conflict** | the packages need versions of another package that do not fit together | refused: pip's message says which ones |
| **invalid** | not a requirement pip understands, or a link or file (`pkg @ https://…`) | refused: write `name==version` |
| **not for the workers** | its marker does not apply to Linux workers, e.g. `pywin32; sys_platform == "win32"` | ignored |

A refused requirement stops the publish with the reason, and nothing is saved. Packages that your packages need in
turn are checked too; the result lists them as *Also installed*. If the cluster cannot be reached, publishing goes on
and the operator page says the requirements were **not checked**.

**2. When a step runs on Ray**, if every package is *in the image*, nothing is installed. Otherwise each worker, the
first time it runs that step, makes a separate Python environment for it, installs the packages into it from the
**package server** (your company's internal pip server, set by an admin; see [Running on Ray](/docs/running-on-ray)),
and keeps it. The first batch on each worker waits for this (seconds to a few minutes); later batches and runs
start at once. Each operator gets its own environment, so two operators can use different versions of a library
without disturbing each other or Ray.

**The results of the check stay on the operator's page** (Declarations → requirements), for every version.

Inline step logic (code written in a step's **Properties**) has a Requirements box too. It is installed the same way
when the step runs, but not checked beforehand: for anything beyond a quick test, make it an operator.

Good practice:

- **Pin versions** (`==`): a new release of a library must not change your results silently.
- Prefer what the image already has: press **Check**, and when a package shows *in the image* with a version, pin
  that version.
- Import heavy libraries **inside** `setup` or `process`, not at the top of the file, so a missing library gives a clear error for that step only.
- With the step strategy `local` (no Ray), nothing is installed: the libraries must already be on the machine.
- Very large libraries (e.g. `torch`), libraries many operators share, and libraries that need Linux system packages
  or a GPU build belong in the **worker image** instead: ask an admin. Once they are in the image, the check shows
  them as *in the image* and nothing is installed at run time.

### What you can return

| Return | Stored as |
|---|---|
| `str` | a text file |
| `bytes` | the bytes as they are |
| `dict` / `list` | JSON (small values of a dict become item fields, see below) |
| `Output(data, fields={...}, ext=".csv")` | `data` as above, with your own fields and extension |
| `Written(uri, sha, fields)` | nothing: you wrote the file yourself (for huge outputs) |

`Output` comes from `flowsdk` (`from flowsdk import Output`). `Written` is imported with `from idfp.runtime.host import Written`; you rarely need it directly, because `TableWriter.store(...)` returns one for you.

```python
from flowsdk import Operator, Output

class ToCsv(Operator):
    input_kind = "records"

    def process(self, rows, ctx):
        lines = ["id,amount"] + [f'{r["id"]},{r["amount"]}' for r in rows]
        return Output("\n".join(lines) + "\n", fields={"rows": len(rows)}, ext=".csv")
```

### Item fields

Fields are small facts about an item, kept in the run's ledger (not in a file). Flow conditions (`when: score < 0.7`), `group_by`, lookups and quality checks use them, and the run page shows them.

- From a returned **dict**: every value that is a number, `True`/`False`, or text of at most 64 characters becomes a field. A key named `text` never does; lists and nested dicts never do.
- From `Output(..., fields={...})` and `Written(..., fields={...})`: the fields you give (with `Output`, added to those of the data).
- Returning a list, text or bytes gives no fields; use `Output` to add some.

Keep fields small: counts, scores, labels, flags. Long values belong in the output file.

### What `ctx` gives you

`ctx` is the second argument of every method. Everything your code touches outside its input goes through it.

| | |
|---|---|
| `ctx.run_id`, `ctx.step_id` | where you are |
| `ctx.run_root` | the run's work folder, e.g. `idfp://warm/runs/<run id>` |
| `ctx.params` | the **run's** parameters (a dict). Step parameters with `${params.name}` are often clearer: the step shows which value it uses |
| `ctx.output_uri(key, ext)` | where this step stores an item's output: `<run root>/<step>/<key><ext>` |
| `ctx.storage` | read and write platform storage (see below) |
| `ctx.datasource(name)` | a connection to a registered data source |
| `ctx.secret(name)` | a secret value |
| `ctx.log` | a logger (`ctx.log.info("…")`): messages appear in the worker logs |
| `ctx.seed(key)` | a number fixed for this run, step and key: for repeatable randomness (`random.Random(ctx.seed(item.key))`) |
| `ctx.model_cache` | a folder on the worker for downloaded models |
| `ctx.lookup` | the step's **lookup** (Inputs → Lookup), see below; `None` without one |

**`ctx.lookup`** is another step's finished result, chosen on the step's **Inputs** tab (see **Using another step's result (lookup)** in [Building flows](/docs/building-flows)):

- **match group or field**: a dict, this item's lookup result (`ctx.lookup.get("threshold")`), the same values a condition reads as `lookup.threshold`; `{}` when nothing matched. In `process_batch`, `ctx.lookups` is the list for the batch, in the same order as the values.
- **match all**: every item of the lookup step, loaded **once per worker** and kept (also available in `setup`). `ctx.lookup.items()` gives `Item` handles (`key`, `uri`, `fields`; read them like an input), `ctx.lookup.get(key)` one of them, `ctx.lookup.records()` every row of every item (tables), and `ctx.lookup.index("customer_id")` those rows by one field, as text: `{"17": [row, …]}`. At most 500,000 rows and 200 MB.

```python
class AddSegment(Operator):
    input_kind = "records"                     # the rows of one item

    def process(self, rows, ctx):              # the step has lookup: {step: customers, match: all}
        customers = ctx.lookup.index("customer_id")
        return [{**r, "segment": (customers.get(str(r["customer_id"])) or [{}])[0].get("segment")} for r in rows]
```

**`ctx.storage`** works with `idfp://<backend>/<path>` addresses:

| Method | Does |
|---|---|
| `read_bytes(uri)`, `read_text(uri)` | the whole file (small files only) |
| `open(uri, "rb")` / `open(uri, "wb")` | a file object, to stream |
| `exists(uri)`, `info(uri)` | does it exist; size and details |
| `local_copy(uri)` | a real local path, for libraries that need one |
| `write_atomic(uri, data)` | write bytes; readers never see half a file. Returns the SHA-256 |
| `write_file_atomic(uri, local_path)` | upload a local file the same way |
| `write_stream(uri, fileobj)` | copy from an open file object, in chunks |
| `copy(src, dst)` | copy a file, streamed; returns the SHA-256 |

Write only under `ctx.output_uri(...)` (or `ctx.step_dir`, the step's folder: its output folder when the flow sets one, else `<run_root>/<step id>`). Writing elsewhere bypasses lineage and retries; to publish files, use the `publish_files` or `datasource_upload` operators.

**`ctx.datasource(name)`** opens a registered data source. The step must declare the name in its **uses** (Inputs → *Data sources this step's code opens*), unless it is the step's own `datasource` parameter; otherwise the item fails with *must declare data source … in `uses`*. The connection's methods depend on the kind of system (`partitions` + `read` for rows, `write(spec, rows)`, `list_files`, `read_bytes`, `write_bytes`, …). Open it in `setup` when every item needs it.

**`ctx.secret(name)`** returns the secret the administrator gave the workers as the environment variable `IDFP_SECRET_<NAME>` (name in capitals). A missing one raises an error. Never return a secret or write it to the log.

### Reading inputs: `Item` and `Group`

With `input_kind = "file"` you get an `Item`:

| | |
|---|---|
| `item.key`, `item.uri` | the item key and the address of its data |
| `item.meta`, `item.fields` | small facts from earlier steps (size, extension, row count, …) |
| `item.read_bytes()`, `item.read_text()`, `item.read_json()` | the whole content |
| `item.open("rb")` | a file object, to stream bytes |
| `item.rows()` | the rows of a table, streamed (CSV, JSON Lines, Parquet, ORC, JSON, database pages): tables larger than memory are fine |
| `item.local_path()` | a local file path (downloaded to the node when needed) |

Aggregates get a `Group` (`group.key`, `group.count`, `group.by`, `group.value`): `group.items()` gives each member as an `Item`, `group.values()` each member read as your `input_kind`, `group.records()` every row of every member, streamed. In `combine`, `parts.states()` gives each slice's result.

### Writing big tables: `TableWriter`

To write a table larger than memory, stream the rows into a `TableWriter` and store it. Rows go to a local temporary file, then one upload.

```python
from flowsdk import Operator, TableWriter

class OnlyPaid(Operator):
    input_kind = "file"
    output_ext = ".parquet"

    def process(self, item, ctx):
        w = TableWriter("parquet")                      # jsonl, json, csv or parquet
        try:
            for row in item.rows():                     # streamed: a few rows at a time
                if row.get("status") == "paid":
                    w.write(row)
        except BaseException:
            w.discard()                                 # remove the temporary file
            raise
        return w.store(ctx, ctx.output_uri(item.key, ".parquet"), source=item.key)   # a `rows` field is added
```

- Every format keeps every field of every row. In CSV and Parquet the columns are all the fields seen, in the order they first appear; a row without a field gets an empty value (`null` in Parquet). The rows wait in a local temporary file, and the table is written at `store`.
- Parquet works out each column's type from all the rows (whole numbers mixed with decimals become decimals). A column whose values mix other types (numbers and text, for example) is stored as text.
- `store` returns a `Written` with a `rows` field plus the fields you pass.

### Child processes: `spawn_target`

An operator may start its own processes, for example CPU workers that prepare data for a model on the GPU. Start them with multiprocessing **spawn** (safe next to CUDA and Ray's threads) and wrap the function with `spawn_target`:

```python
import multiprocessing as mp
from flowsdk import Operator, spawn_target
from .prepare import prepare_main          # a function in your package

class Model(Operator):
    def setup(self, ctx):
        spawn = mp.get_context("spawn")
        self.jobs = spawn.Queue()
        self.procs = [spawn.Process(target=spawn_target(prepare_main), args=(self.jobs, k), daemon=True)
                      for k in range(4)]
        for p in self.procs:
            p.start()
```

- **Why the wrapper:** IDCP loads your package under a private module name, so a new process could not find `prepare_main` by its name. `spawn_target` remembers where the package is and loads it the same way in the new process.
- The processes live as long as the worker (`setup` runs once per worker). Use `daemon=True`, so they stop with it.
- Example: the `topic_classify` package (its tokenizer processes).

## Which methods to write

The operator's **shape** decides which methods the platform calls. Only an aggregate has a choice.

| Shape | You write | Called with | Called |
|---|---|---|---|
| **map** (default) | `process(value, ctx)` **or** `process_batch(values, ctx)` | one item's input, or a list of them | once per item, or once per batch |
| **split** | `process(value, ctx)` that **yields** children | one item | once per item; each yielded value becomes a child item |
| **merge** | `process(group, ctx)` | the children of one parent | once per parent |
| **aggregate** | `process(group, ctx)` **or** `partial(group, ctx)` + `combine(parts, ctx)` | all items, or one `group_by` group | see below |
| **sink** | `process(value, ctx)` | one item | once per item; return a small receipt |
| **source** | `partitions(ctx)` + `list(partition, ctx)` | nothing: it makes the items | `partitions` once, then `list` once per partition, in parallel |

`setup(self, ctx)` is optional for every shape: it runs once per worker before any item (load a model, open a client).

**map: `process` or `process_batch`?** The platform always sends items to a worker in batches (the step's **batch size**, default 8; 1 for merge and aggregate steps). With `process`, your method is called once per item of the batch; with `process_batch`, once with the whole list. Write `process_batch` only when your code is faster on many items at once, such as a model scoring 64 texts in one call. It must return a list of the **same length and order**. If `process_batch` fails, the platform retries the items one by one, so only the bad item fails. When a class has both, `process_batch` is used.

**aggregate: `process` or `partial` + `combine`?** Choose by size:

- **`process(group)`**: one call sees the whole group; read the members with `group.items()`, `group.values()` or `group.records()` (streamed). Simple, and fine for small and medium data. Example: `chunk_threshold`.
- **`partial(group)` + `combine(parts)`**: for data too big for one worker. The group is cut into slices; `partial` runs on each slice **in parallel** on different workers and returns a partial result; `combine` merges them into the final one (read them with `parts.states()`). Examples: `summarize_items`, `dedupe_records`, `curator_text_exact_dedup`.

```
members ─┬─ slice 1 → partial ─┐
         ├─ slice 2 → partial ─┼─▶ combine → one result
         └─ slice 3 → partial ─┘
```

The platform uses slices by itself when the class has **both** `partial` and `combine`; with only `process`, the group is one call. The slice size is set on the step (**Inputs → Slice size**, members per parallel slice, default 1000; 0: one task per group). A group that fits in one slice runs `partial` and `combine` together in one task.

Rules for `partial` and `combine`:

- `partial` returns a **JSON value** (dict, list, number) or, for big partial results, a file (`Output`, or `Written` from `TableWriter.store`). `parts.states()` gives JSON values back as values and files as `Item` handles.
- `combine` must give the same result however the members were sliced: sums and counts add up, lists are concatenated **in member order** (slices arrive in key order).
- On a later run, only the slices whose members changed are computed again.

**In short:** write `process` by default; `process_batch` for code that is faster in bulk; `partial` + `combine` only for an aggregate over very large data; `partitions` + `list` only for a source. Each shape has a full example below.

## One example per shape

### map: one item in, one output (with a batch version)

```python
from flowsdk import Operator

class Uppercase(Operator):
    input_kind = "json"

    def process(self, doc, ctx):
        return {**doc, "title": doc.get("title", "").upper()}
```

When a whole batch is faster than items one by one (ML models), implement `process_batch` instead: you get a list, you return a list of the same length and order.

```python
class Embed(Operator):
    input_kind = "json"
    resources = {"num_gpus": 1}

    def setup(self, ctx):
        from sentence_transformers import SentenceTransformer
        self.model = SentenceTransformer("all-MiniLM-L6-v2")

    def process_batch(self, docs, ctx):
        vectors = self.model.encode([d["text"] for d in docs])
        return [{**d, "vector": v.tolist()} for d, v in zip(docs, vectors)]
```

### split: one item in, many child items out

Each yielded dict becomes a child item (`<parent key>/0000`, `/0001`, …) that the next steps handle one by one. The platform stores each child as JSON and adds `doc` (the parent key) and `idx` (its position) to it; its small values become the child's fields.

```python
class Paragraphs(Operator):
    shape = "split"
    input_kind = "text"

    def process(self, text, ctx):
        for i, part in enumerate(p for p in text.split("\n\n") if p.strip()):
            yield {"text": part, "n": i}
```

To make children that point at files you wrote yourself (a chunk of a big table, a file from an archive), yield `NewItem(key=..., uri=..., meta=..., fingerprint=...)` instead of a dict: nothing more is written for it. `split_records` and `unzip_files` work this way.

### merge: the children of one parent back into one output

After a split, a merge step collects each parent's children (in order) once all have arrived. In the flow, set the merge step's **Merge the children of** to the split step. Your `process` gets the parent as an `Item`; `group.meta["members"]` lists the children's outputs in order (a dropped child is missing).

```python
class JoinParagraphs(Operator):
    shape = "merge"
    input_kind = "file"
    output_ext = ".md"

    def process(self, group, ctx):
        uris = group.meta.get("members") or []           # the children's outputs, in order
        return "\n\n".join(ctx.storage.read_text(u) for u in uris if u)
```

### aggregate: all items (or one group) into one output

Runs once its input step is complete. With **Group by** set on the step (e.g. `category`), it runs once per value.

```python
class TotalAmount(Operator):
    shape = "aggregate"
    input_kind = "records"

    def process(self, group, ctx):
        total, rows = 0.0, 0
        for row in group.records():                       # every row of every item, streamed
            total += float(row.get("amount") or 0)
            rows += 1
        return {"group": group.value, "items": group.count, "rows": rows, "total": total}
```

For huge inputs, implement `partial` + `combine` instead of `process`: slices of the group run on many workers, then one combine.

```python
    def partial(self, group, ctx):                        # one slice
        return {"total": sum(float(r.get("amount") or 0) for r in group.records())}

    def combine(self, parts, ctx):                        # all slices' results, in order
        return {"total": sum(p["total"] for p in parts.states())}
```

### sink: write each item somewhere outside the run

```python
class SaveOrders(Operator):
    shape = "sink"
    input_kind = "records"
    deterministic = False

    def process(self, rows, ctx):
        n = ctx.datasource("orders-db").write({"target": "orders", "key": ["order_id"]}, rows)
        return {"written": n}                             # a small receipt
```

Declare `orders-db` in the step's **uses**. Writing by key (upsert) makes retries safe. Mark sinks `deterministic = False`: otherwise a re-run with unchanged input reuses the old receipt and writes nothing.

### source: produce the items

```python
from flowsdk import NewItem, SourceOperator, param

class DailyFiles(SourceOperator):
    params = {"days": param(7)}

    def partitions(self, ctx):                            # listed in parallel
        return list(range(self.p["days"]))

    def list(self, day, ctx):
        yield NewItem(key=f"day-{day:02d}", uri=f"idfp://cold/daily/{day:02d}.csv", fingerprint=f"day-{day}")
```

`partitions` returns a list of small JSON values (default: one partition, `None`); `list` is called once per partition and yields `NewItem`s:

| `NewItem` field | Meaning |
|---|---|
| `key` | unique within the step; usually a relative path without extension |
| `uri` | where the item's data is (`idfp://…`), or `None` |
| `meta` | small facts (size, extension, …), passed on to later steps |
| `fingerprint` | anything that changes when the data changes (a checksum, size + change time) |

The **fingerprint** (e.g. a file's size and change time) lets later runs reuse results of unchanged items. Without one, nothing can be reused.

## The contract

1. Work on one item or batch and keep **no state between items**: many copies run at once, in any order, on different machines.
2. Do slow one-time work in `setup()`.
3. **Return** results; let the platform write them. Write files yourself only for huge outputs (`flowsdk.TableWriter`, `ctx.storage`, then return `Written`).
4. Be **idempotent**: the same item run twice (a retry) must give the same result.
5. **Stream** big inputs: `item.rows()` for tables, `item.open()` for bytes; never `read_bytes()` on huge files.
6. Raise an exception for a bad item: that item fails (and is retried, up to the step's **max attempts**, default 3); the others go on. Write a clear message: it is shown on the run page.

## Caching and determinism

IDCP reuses an item's earlier result instead of computing it again when all of these are unchanged:

- the operator version (or, for inline code and working copies, the code itself);
- the step's parameters (after `${params.name}` is filled in), shape, input kind and output extension;
- the run's parameters, if the flow has any;
- the item key and its input (the fingerprint).

`deterministic = False` switches this off: every run computes every item again. Use it for LLMs, web calls, random sampling without a fixed seed, sinks, and anything reading the clock. A step can override it with `cache: true` or `cache: false`.

Pitfalls:

- **Run parameters are part of the cache key.** Change any run parameter and the steps run again (flows without run parameters are not affected). Step parameters (`limit: ${params.limit}`) still make it clearer which value a step uses.
- A new **version** of your operator recomputes every item of the steps that use it.
- Resources and requirements are not part of the key: changing them reuses results.
- Use `ctx.seed(item.key)` or a `seed` parameter for repeatable randomness, so `deterministic` can stay `True`.

## Packages: operator.yaml

Every published operator is a **package version**: a zip file with `operator.yaml` at its root and the Python code next to it. The editor builds this zip for you. You write one yourself to put **several operators in one package** (they share code and are versioned together), or to upload code written outside IDCP (**Operators → Upload package (.zip)**).

```
text_tools/                 (zip root)
├── operator.yaml
└── text_tools/
    ├── __init__.py
    ├── _common.py          shared helpers: from ._common import …
    ├── clean.py
    └── stats.py
```

```yaml
name: text_tools
version: 1.2.0
description: Text cleaning and statistics.
requirements: ["regex==2024.11.6"]
changelog: "1.2.0: word_stats counts sentences too."
operators:
  - name: text_clean
    entry: text_tools.clean:Clean          # module:Class
    description: Normalises whitespace and quotes.
  - name: word_stats
    entry: text_tools.stats:WordStats
    description: Counts words and sentences.
```

| Field | Meaning |
|---|---|
| `name` | the package name |
| `version` | `MAJOR.MINOR.PATCH`, e.g. `1.2.0`. All operators of the package get this version |
| `description` | used when an operator has none |
| `requirements` | pip packages for all operators of the package |
| `changelog` | what changed, shown on the version |
| `operators` | one entry per operator: `name` (lower case, unique in IDCP), `entry` (`module.path:ClassName`, the file must be in the zip), `description` |

Pitfalls:

- Versions are **immutable**: `name@1.2.0 already exists` means: raise the version.
- A package with several operators is published as a whole: its latest version cannot be updated in place from the editor; publish a new version of the package.
- Each class is read statically like any operator: run **Check** on each class first (see *Declarations are read without running your code*).
- The standard `curator_text` package is an example: six operators, one module each, shared code in `_curator/`.

## Versions, official operators and yanking

- **Versions** follow `MAJOR.MINOR.PATCH`. Raise PATCH for fixes, MINOR for new options, MAJOR when results or parameters change in a way flows must adapt to.
- A step chooses the version in **Logic → Version**: empty = the latest active version; `1.2.0` = exactly that one; `^1` = the latest `1.x.y`; `draft` = the working copy (test runs only). A run records the exact versions it used, so it can be repeated.
- **Official** operators are published or approved by an admin; only admins publish their new versions. Anything else is **custom**: its owner, co-editors and admins publish versions. A new operator is always custom; an admin marks it official on its page.
- **Yank** a bad version: new runs refuse it when it is asked for by number, and steps on "latest" use the newest version that is not yanked (the operator's page, the list and the editor's palette then show that version as the latest). Old runs keep their record. Yanking does not delete: a version yanked by mistake is made active again with **Un-yank** on the operator's page (the same people may yank and un-yank). Saving in place never brings a yanked version back.
- **Delete** removes a whole operator once no flow uses it.

## Edit, test, publish

1. **Operators → New operator**: write the code; the right panel holds name, version, shape, description and requirements. **Check** reads your declarations without running anything. **Publish** creates version `0.1.0`.
2. To change it later, **Edit** it on its page. **Save** does one of two things, and the badge next to the title says which (*used by runs* / *not used by any run yet*):
   - while **no run has used** the latest version, Save writes your changes (code, parameters) straight into that version, same number, and every flow using it sees them at once;
   - once any run has used it (or it is yanked), the version is locked: Save keeps a **working copy** (no version). The description applies at once either way.
3. Test the working copy in a flow: on the step's **Logic** tab set **Version** to `draft`, then **Run** the flow (try **Sample** for a few items).
4. When it works: **Publish** the next version (e.g. `0.1.1`). **Discard working copy** goes back to the latest version.

If a published version turns out bad, **Yank** it: flows on "latest" fall back to the previous version; publish a fixed one. **Delete** removes a whole operator once no flow uses it.

**Co-editors.** On an operator's page, its owner (or an admin) can add **co-editors** under the owner line: they may change the working copy, test it and publish new versions, like the owner, but not delete the operator, hand it over or change the list. Official operators are changed by admins only, so they have no co-editors. The **Mine** filter on the Operators page shows the operators you own or co-edit.

Small one-off logic can also live **inline** in a flow (New inline logic); **Promote to operator…** turns it into an operator when it is worth reusing.

## Testing

**1. Check.** Click **Check** after every change: shape, input kind and every parameter must be listed (see *Declarations are read without running your code*).

**2. Plain Python, on your own machine.** An operator is an ordinary class: create it with parameter values and call `process`. Methods that do not use `ctx` need none.

```python
from size_class import SizeClass          # your file

op = SizeClass(limit_kb=50)               # unknown parameter names raise an error, as in a flow
assert op.process({"size": 80_000}, None) == {"size_kb": 78.1, "size_class": "large"}
assert op.process({"size": 10_000}, None)["size_class"] == "small"
```

For a split, wrap the call in `list(...)`. For code that uses `ctx`, pass a small stand-in object with the attributes you use (`log`, `run_id`, …).

**3. A sample run.** Use the working copy (`draft`) in a flow and run with **Sample** set to a few items. Open the items on the run page: output, fields, and the error with its traceback for failed ones.

**4. Edge cases worth one test each:** an empty file, a row without the field you need, text with unusual characters, a very large input (does it stream?), the same item twice (same result?).

## Inline logic or an operator?

| | Inline logic | Operator |
|---|---|---|
| Where | inside one flow's step (**New inline logic**) | **Operators**, usable by every flow |
| Versions | none: the code is part of the flow | numbered, can be yanked |
| Good for | one-off glue: a join, a rename, a rule only this flow needs | logic used in several flows, or by other people |

Inline code follows the same contract and declarations as an operator (one class deriving from `Operator`). When it becomes worth reusing, open the step's code and click **Promote to operator…**: give a name, version and description and publish; with *use it in this step* ticked, the step then uses the new operator instead of its inline code. See *From inline to operator, and back* in [Building flows](/docs/building-flows).

## Common errors

| Message | Cause | Fix |
|---|---|---|
| *expected exactly one Operator subclass* | several classes derive from `Operator` (or none) | fill **Class** with the one to use |
| *unknown parameter(s) …* | the step sets a parameter the operator does not declare | correct the name |
| *params['name'] (line N): only plain values, param(...) and module-level constants can be read without running the code* | a value inside `params` is computed (arithmetic, a function call, an imported name) | write the default as a plain value and **Check** |
| *must declare data source … in `uses`* | the code calls `ctx.datasource(name)` | add the data source on the step's **Inputs** tab |
| *process_batch returned 3 results for 8 inputs* | `process_batch` returned a list of another length | return one result per input, in order |
| *secret … is not available to this step* | the secret is not given to the workers | ask an admin |
| *… already exists (versions are immutable)* | publishing a version number that exists | use the next version |
| *… is yanked* | a step asks for a yanked version by number | use another version, or leave Version empty |
| `ModuleNotFoundError` | a library is not installed on the workers | add it to **Requirements** (or the worker image) |
| *requirements: numpy>=2: clash (the worker image has numpy 1.26.4 …)* | the package would replace one Ray or IDCP runs on | use the version the image has, or ask an admin to change the image |
| *requirements: …: missing (the package index has no version that fits)* | the company package server does not have that package or version | correct the name or version, or have it added to the package server |
| the first batch of a step waits a few minutes | packages are being installed on that worker (once per worker) | normal; put the package in the worker image if it is large |

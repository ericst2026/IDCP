# Standard operators: how they work
<!-- section: pipelines -->

This page opens up every standard operator that ships with IDCP: its Python code, what each part does, where its
data comes from or goes, and what that means when you use it. It is for engineers who want to know exactly what a
step does, or who write their own operators and want working examples. The parameters of each operator, and when
to use which, are in [Standard operators](/docs/standard-operators); how operators are written in general is in
[Writing operators](/docs/writing-operators).

The full code of every operator is also in IDCP: open it under **Operators**; its page shows the code next to the
declarations, with one button per file of the package. The code here is that of the versions that ship with the
platform; an admin may have published newer versions since.

## Before you read: how the platform calls an operator

Every operator is a Python class. The platform never calls it directly from the server: a Ray worker loads the class
and calls its methods, and the step's **shape** decides which methods:

| Shape | The worker calls | Gets | Gives back |
|---|---|---|---|
| **source** | `partitions(ctx)` once, then `list(partition, ctx)` per partition, in parallel | nothing | the run's items (`NewItem`) |
| **map** | `process(value, ctx)` per item, or `process_batch(values, ctx)` per batch | one item's input | one output |
| **split** | `process(value, ctx)`, which yields | one item | one child item per yielded value |
| **merge** | `process(group, ctx)` | the children of one parent | one output |
| **aggregate** | `process(group, ctx)`, or `partial(group, ctx)` per slice + `combine(parts, ctx)` | all items, or one `group_by` group | one output |
| **sink** | `process(value, ctx)` | one item | a small receipt of what was written outside the run |

`setup(ctx)`, when a class has it, runs once per worker before any item. `self.p` holds the step's parameters (the
declared defaults filled in). `ctx` gives access to the run: storage, data sources, the server (`ctx.api`), logging.
The platform writes each output to the run's work storage and keeps its hash (fingerprint): later runs compare it
to decide what can be reused. The details are in [Writing operators](/docs/writing-operators), *Which methods to
write*.

## Sources

### asset_items: read an exported dataset
*Source* · `asset_items/ops.py`

Reads the **items of a dataset another flow exported**, so that one flow continues from another flow's results. It
does not read files from storage: it asks the server for the items of the dataset version.

**The code**
```python
class AssetItems(SourceOperator):
    input_kind = 'none'          # a source: no input step
    params = {
        "asset":     param("", description="Exported dataset name"),
        "version":   param("latest", description="Version number or 'latest'"),
        "page_size": param(2000, description="Items per listing page"),
    }

    def partitions(self, ctx):
        first = ctx.api.asset_items(self.p["asset"], self.p["version"], 0, 1)   # 1 item, just to learn the total
        total, size = int(first.get("total", 0)), int(self.p["page_size"])
        return list(range(0, total, size))     # e.g. total 4500, size 2000 -> [0, 2000, 4000]

    def list(self, skip, ctx):
        page = ctx.api.asset_items(self.p["asset"], self.p["version"], skip, int(self.p["page_size"]))
        for it in page.get("items", []):
            n = NewItem(key=it["key"],                    # the same item key the producing flow used
                        uri=it.get("output_uri"),         # points at the producer's output file (not copied)
                        meta=it.get("meta") or {},
                        fingerprint=it.get("output_sha")) # the file's hash: used by the cache
            n.fields = it.get("fields") or {}             # the producer's fields (for conditions, group_by)
            yield n
```

1. `partitions()` asks for one item only to learn how many there are, and cuts the list into pages: each number is
   where a page starts. The driver can list the pages on several workers at once.
2. `list(skip)` asks for one page and turns every exported item into an item of this run.

**Where the data comes from.** `ctx.api.asset_items(...)` calls the server at
`GET /internal/assets/<name>/versions/<version>/items` (`server/src/services/runs.js`, `assetItems`):

1. it finds the dataset version (`latest` = the highest number). A dataset version records which run and which step
   produced it;
2. it returns that step's finished items from the ledger, sorted by key, a page at a time (`skip`, `limit`),
   without the partial slices of an aggregate step;
3. it records lineage: "this run and step read dataset D, version N" (`latest` is saved as the real number), shown
   on the lineage pages.

**In practice**
- **No copying.** The items point at the producer run's output files; the next step reads them from the producer's
  work storage. Do not delete a run whose dataset is still being read.
- **The cache works across flows.** The fingerprint is the producer's output hash: when the producer's output for a
  key did not change, the steps after `asset_items` reuse their earlier results.
- **`latest` or a number.** `latest` follows the newest export at every run; a fixed number (`version: 3`) gives
  results you can repeat exactly.
- **Fields carry over**: conditions and `group_by` in the reading flow can use fields the producer set.
- Example: flow A exports its step `chunks` as the dataset `doc-chunks`; flow B starts from it (a sensor on
  `doc-chunks` can start flow B each time A exports a new version):
  ```yaml
  steps:
    chunks:
      operator: asset_items
      params: { asset: doc-chunks, version: latest }
    score:
      operator: my_scorer
      inputs: [chunks]
  ```

### list_files: list files in a storage folder
*Source* · `list_files/ops.py`

Walks a folder of a storage backend (cold, warm, hot, ...) at any depth and makes one item per file. Nothing is read: an item only points to the file.

**The code**
```python
class ListFiles(SourceOperator):
    input_kind = 'none'                       # a source has no input

    def _root(self) -> str:
        return make_uri(self.p["backend"], self.p["prefix"].strip("/"))   # e.g. idfp://cold/scans

    def partitions(self, ctx):
        subs = ctx.storage.subdirs(self._root())            # top-level sub-folders
        return [None] + [split_uri(s)[1] for s in subs]     # None = the files at the root itself

    def list(self, partition, ctx):
        root = self._root()
        # ...
        if partition is None:
            found = ctx.storage.files(root)                 # only files directly in the root
        else:
            found = ctx.storage.find(make_uri(self.p["backend"], partition), None)   # everything below one sub-folder
            # ... (rel is prefixed with the sub-folder name)
        found = [f for f in found if glob_match(f["rel"], self.p["include"])
                 and not (self.p["exclude"] and glob_match(f["rel"], self.p["exclude"]))]
        for f in found:
            base, ext = os.path.splitext(f["rel"])
            yield NewItem(key=base if self.p["strip_ext"] else f["rel"],   # key = relative path
                          uri=f["uri"], fingerprint=f["fingerprint"],
                          meta={"size": f["size"], "ext": ext.lower(), "name": os.path.basename(f["rel"])})
```

The platform first calls `partitions()`. It returns one partition for the root folder and one for each top-level sub-folder. Then it calls `list(partition, ctx)` once per partition, so big trees are listed in parallel. For the root partition only the files directly inside it are listed; each sub-folder is walked fully.

`list()` keeps the files that match `include` and do not match `exclude`, and yields one `NewItem` for each. The key is the relative path, so a file `scans/a/b.pdf` becomes key `a/b` and later steps keep the same folder layout. The `uri` points at the file; the `fingerprint` is the file's ETag (or size plus modified time when the backend has no ETag).

**Where the data comes from / goes**
`ctx.storage` is the worker's storage layer (`idfp/storage.py`). `files()` and `find()` ask the backend for a listing (S3, local disk, ...) and never download file content. The driver collects the yielded items and sends them to the server (`POST /internal/runs/:id/steps/:step/source-items`, `addSourceItems` in `server/src/services/ledger.js`). The server stores each as a finished item whose output is the file itself, then passes it to the next step. When every partition is done the driver calls `.../listed`.

**In practice**
- No copying: the next steps read the file where it is. Use [stage](#stage-copy-a-file-into-the-run) if you want a copy in the run's work area.
- The fingerprint is what the cache looks at. A file that is unchanged keeps its fingerprint, so later steps can reuse earlier results; a changed file is processed again.
- A missing folder gives an empty list, not an error.
- `include` and `exclude` are matched against the path relative to `prefix`, with `**` for any depth.
- Item meta has `size`, `ext` and `name`; later steps can use them in conditions.

```yaml
steps:
  files:
    operator: list_files
    params: { backend: cold, prefix: scans/, include: ["**/*.pdf"] }
```

### datasource_files: list files in a file data source
*Source* · `datasource_files/ops.py`

The same idea as `list_files`, but the files live in a registered data source (S3, SFTP, SMB, WebDAV, ...) instead of a storage backend. One item per file, read later by the workers.

**The code**
```python
class DatasourceFiles(SourceOperator):
    input_kind = 'none'

    def list(self, partition, ctx):
        ds = self.p["datasource"]
        conn = ctx.datasource(ds)                              # the connector for this data source
        for f in conn.list_files(self.p["path"], self.p["include"] or None, self.p["exclude"] or None):
            rel = f["rel"]
            base, ext = os.path.splitext(rel)
            yield NewItem(key=base if self.p["strip_ext"] else rel,
                          uri=connectors.part_uri(ds, {"path": f["path"]}),   # a ds:// address, not a path
                          fingerprint=f["fingerprint"],
                          meta={"size": f["size"], "ext": ext.lower(), "name": os.path.basename(rel)})
```

There is no `partitions()`, so the whole listing is one task. `ctx.datasource(name)` returns the connector object; the connector lists the files and says for each one its relative path, size and fingerprint. The operator turns each into an item whose `uri` is a `ds://` address made by `connectors.part_uri`: the data source name plus the file path.

**Where the data comes from / goes**
`ctx.datasource()` (in `idfp/runtime/host.py`) checks that the name is allowed, finds the data source's settings in the run context (loaded once from the server at run start, secrets included) and opens a connector with `connectors.connect()` (`idfp/connectors/`). Connections are cached per process. Allowed means: named in the step's `params.datasource` or listed in `uses`; otherwise a `PermissionError` is raised. When a later step opens such an item, `connectors.read_uri()` reads the bytes from the data source on demand. Items are registered at the server in the same way as for `list_files`.

**In practice**
- The file is not downloaded when it is listed, only when a later step reads it.
- The fingerprint comes from the connector (for example an ETag), so unchanged files are skipped by the cache.
- The credentials never appear in the flow: the flow names the data source, the platform supplies the secrets.
- If the data source is not a file source, the connector's `list_files` fails; use `datasource_read` for tables.

```yaml
steps:
  remote:
    operator: datasource_files
    params: { datasource: partner-sftp, path: incoming/, include: ["**/*.csv"] }
```

### datasource_read: read rows from a data source
*Source* · `datasource_read/ops.py`

Reads tables, collections, indexes, queues or APIs. Each item is one partition of the data (a page of rows, a key range, a Parquet row group, a range of topic offsets). The rows are not copied into the item.

**The code**
```python
def _spec(p, extra=None):
    spec = {k: v for k, v in p.items()
            if not k.startswith("_") and k not in ("datasource", "options") and v not in (None, "", [], {})}
    spec.update(p.get("options") or {})              # connector-specific extras are merged in
    if p.get("_since") is not None:
        spec["since"] = p["_since"]                  # the last run's watermark
    return {**spec, **(extra or {})}

class DatasourceRead(SourceOperator):
    def list(self, partition, ctx):
        conn = ctx.datasource(self.p["datasource"])
        spec = _spec(self.p)
        wf = spec.get("watermark_field")
        incremental = bool(wf or self.p.get("incremental"))
        as_stream = conn.reads_as_stream(spec) if hasattr(conn, "reads_as_stream") else "records" not in conn.capabilities
        if "records" in conn.capabilities and not as_stream:        # databases, files as tables, ...
            until = None
            if wf and hasattr(conn, "max_watermark"):
                until = conn.max_watermark(spec)                    # newest value of the watermark column now
                if until is None:
                    return                                          # nothing new: no items
                spec["until"] = until
            for i, part in enumerate(conn.partitions(spec)):        # the connector splits the work
                # ...
                yield NewItem(key=self._key(part, i), uri=connectors.part_uri(ds, part),
                              meta=meta, fingerprint=sha256(fp)[:24])
            return
        if "stream" in conn.capabilities:                           # queues, APIs: pages are fetched now
            for i, rows in enumerate(conn.pages(spec)):
                uri = join(base, f"page-{i:06d}.jsonl")
                sha = ctx.storage.write_atomic(uri, data)           # one JSON Lines file per page
                yield NewItem(key=f"page-{i:06d}", uri=uri, fingerprint=sha, meta=meta)
            return
        raise ValueError("... cannot be read as rows; use datasource_files for files")
```

There are two ways to read, chosen from the connector's `capabilities`.

1. Record sources (databases, files as tables, ...): the operator asks the connector for `partitions(spec)`. A partition is only a small description of what to read, for example for MongoDB `{"q": {...}, "skip": 5000, "lim": 5000}` (the query and one page of it). It becomes the item's `uri` through `connectors.part_uri`. The rows are read later, by the worker that processes the item (`connectors.read_uri()` calls the connector's `read(part)`).
2. Stream sources (queues, APIs): the rows cannot be fetched again later, so the operator reads each page now, writes it as `page-000000.jsonl` under the run's work folder (`ctx.run_root/<step>/_pages`) and yields an item that points at that file.

The item key comes from `_key`: the file name (plus `/rg-0003` for a Parquet row group), `p000/000000000010` for a topic partition and offset, or `part-000000` otherwise.

**Where the data comes from / goes**
The query runs in the connector (`idfp/connectors/`), against the real system, using the data source's stored settings. For incremental reads `server/src/services/runs.js` puts the last watermark into the step's `_since` parameter (`flow.watermarks[step]`). It is `null` on the first run or when the step is in the run's `refresh` list. Every item carries `meta.wm`. When a real run (not a sample or draft) finishes, the server keeps the highest `wm` as the flow's new watermark. This is why the next run reads only newer rows.

**In practice**
- With `watermark_field` (or `incremental: true` for queues) a run reads only what is new. If nothing is new, the step has no items and the run just continues.
- Fingerprints: for connectors with stable partitions, the fingerprint is the partition description itself, so an unchanged range can be reused by the cache. Otherwise it is `<run id>:<number>`, which means the items are new in every run.
- `page_size` is the number of rows per item. Smaller pages give more parallel work and more items.
- Stream pages are written to storage when listing, so a very large API read is paid for in disk space.
- A file data source gives the error text above; use `datasource_files` or set `format` to read files as tables.

```yaml
steps:
  orders:
    operator: datasource_read
    params: { datasource: orders-db, target: orders, watermark_field: updated_at, page_size: 5000 }
```

## Sinks: writing outside the run

### datasource_write: write rows to a data source
*Sink* · `datasource_write/ops.py`

Takes each input file of rows and writes the rows to a data source: a table, collection, index, vector store, topic or folder. It is a sink, so it adds no new data to the flow; its output is a small receipt.

**The code**
```python
class DatasourceWrite(Operator):
    shape = "sink"
    input_kind = "file"
    output_ext = ".json"
    deterministic = False                      # always runs: a sink must not be skipped by the cache

    def target(self, item) -> str:
        t = str(self.p["target"] or "")
        if "{" not in t:
            return t
        file = re.sub(r"[^\w-]+", "_", item.key.replace("/", "__"))
        values = {**{k: v for k, v in (item.meta or {}).items() if isinstance(v, (str, int, float))},
                  "file": file, "name": ..., "key": item.key}
        return t.format_map(_Blank(values))[:120]      # {file}, {name}, {key} or any meta value

    def process(self, item, ctx):
        conn = ctx.datasource(self.p["datasource"])
        target, num, size = self.target(item), self.p["row_number_field"], max(1, int(self.p["batch"]))
        extra = {self.p["item_field"]: item.key} if self.p.get("item_field") else {}
        spec = _spec({**self.p, "target": target})
        written, batch = 0, []
        for i, r in enumerate(item.rows() if item.uri else []):      # rows are streamed
            batch.append({**r, **extra, num: i} if num else {**r, **extra} if extra else r)
            if len(batch) >= size:
                written += conn.write(spec, batch)                   # one request per batch
                batch = []
        if batch:
            written += conn.write(spec, batch)
        return {"target": target, "written": written}
```

`process` is called once per input item. `item.rows()` streams the rows of the input file (JSON Lines, CSV, Parquet, ...), so a file larger than memory is fine. Rows are collected into batches of `batch` (default 1000) and each batch goes to `conn.write(spec, rows)`. Optionally the operator adds the row's position (`row_number_field`) and the item key (`item_field`) to every row. The returned dict is saved as the item's JSON output: `{"target": ..., "written": N}`.

**Where the data comes from / goes**
`conn.write()` is the connector's own write (`idfp/connectors/`): a bulk upsert or insert for a database, an index request for a search engine, a publish for a topic, a file for a file source. The platform does not copy the rows anywhere else. The receipt JSON is stored in the run's work area and shown in the run's step details.

**In practice**
- When `key` is set, the default mode is upsert, so a retried batch does not make duplicates. Plain insert and queue publishing can write a batch twice after a failure (at-least-once).
- Use a template target such as `"{file}"` to write each input file to its own table or collection.
- `row_number_field` plus `item_field` together give every row a key that is unique across all input files.
- `deterministic = False` means every run writes again, even when the input did not change.
- If a batch fails, the item fails and is retried; batches that were already written stay written. This is why upserts are safer.

```yaml
steps:
  save:
    operator: datasource_write
    params: { datasource: reports-db, target: "{file}", key: [id], batch: 2000 }
```

### datasource_upload: upload files to a file data source
*Sink* · `datasource_upload/ops.py`

Copies each input file to a file data source (S3, SFTP, SMB, WebDAV, ...) as a whole file, not as rows.

**The code**
```python
class DatasourceUpload(Operator):
    shape = "sink"
    input_kind = "file"
    deterministic = False

    def process(self, item, ctx):
        ds = self.p["datasource"]
        ext = self.p["ext"] or uri_ext(item.uri) or (item.meta or {}).get("ext") or ""
        parts = [self.p["path"].strip("/")] + ([ctx.run_id] if self.p["run_folder"] else []) + [f"{item.key}{ext}"]
        dst = "/".join(p for p in parts if p)               # published/<run id>/<key><ext>
        data = item.read_bytes()                            # the whole file is read into memory
        ctx.datasource(ds).write_bytes(dst, data)           # connector call
        return Written(uri=connectors.part_uri(ds, {"path": dst}),
                       sha=hashlib.sha256(data).hexdigest(), fields={"uploaded": True})
```

The target path is `<path>/<run id>/<key><ext>`, or without the run folder if `run_folder` is false. The extension comes from `ext`, else from the input file's address, else from its meta. `Written` tells the platform that the operator stored the output itself: the item's result is the new `ds://` address and the SHA-256 of the bytes.

**Where the data comes from / goes**
`write_bytes` is implemented by the connector (`idfp/connectors/`) and sends the file to the remote system with its protocol. The run's ledger records the `ds://` address as the item's output.

**In practice**
- Unlike `publish_files`, the file is read fully into memory (`read_bytes`). Do not use it for very large files.
- With `run_folder: true` every run creates a new folder, so older results are kept. With `false`, the same key overwrites the earlier file.
- It always runs (`deterministic = False`); an unchanged input is uploaded again.
- The input must be a file; for rows use `datasource_write`.

```yaml
steps:
  send:
    operator: datasource_upload
    params: { datasource: partner-sftp, path: outgoing/, run_folder: false }
    uses: [partner-sftp]
```

### publish_files: publish files into a versioned folder
*Sink* · `publish_files/ops.py`

Copies each input file into `<backend>/<path>/<run id>/` in a storage backend (by default the hot tier): as `<key><ext>` (`layout: tree`, the default) or with the key's `/` written as `-` (`layout: flat`, every file in one folder). Each run gets its own folder.

**The code**
```python
class PublishFiles(Operator):
    shape = "sink"
    input_kind = "file"
    output_ext = "same"

    def process(self, item, ctx):
        ext = self.p["ext"] or uri_ext(item.uri) or (item.meta or {}).get("ext") or ""
        name = item.key.strip("/").replace("/", "-") if self.p["layout"] == "flat" else item.key
        dst = join(make_uri(self.p["backend"], self.p["path"]), ctx.run_id, f"{name}{ext}")
        sha = ctx.storage.copy(item.uri, dst)               # streamed copy, any size
        return Written(uri=dst, sha=sha, fields={"published": True})
```

The target address is built from backend, path, run id and the item's key. With `tree`, the key's folder layout (from `list_files`, or `<file>/<piece>` from `split_parquet`) is kept; with `flat`, the key becomes one file name, so all files land in the run's folder: the parts of one table in one folder. `ctx.storage.copy()` takes the fastest way that works: on folder storage of one disk a **hard link** (a second name for the same data: instant, no extra space; IDCP never changes a file in place, so this is safe), on one S3 server a **server-side copy** (the server copies, no data passes through the worker), else it reads the source in chunks and writes the target with a temporary name or multipart upload, so a reader never sees half a file. It returns the SHA-256, or for a link or server-side copy an id of the source's content (`link:…`, `s3copy:…`). `Written` makes that target the item's output.

**Where the data comes from / goes**
Only the storage layer is involved (`idfp/storage.py`): source and target can be on different backends. There is no server call from the operator. The server notes the output address like for any step, which is how the published files show up as the flow's result.

**In practice**
- The copy is streamed, so file size does not matter.
- Every run makes a new `<run id>` folder, so earlier results stay available; you choose which version a consumer reads.
- `deterministic` is left at its default (`True`), so the cache applies: an input that has not changed reuses the earlier receipt, which points into the earlier run's folder, and nothing is copied again.
- The default backend is `hot`; set `backend` for another one.

```yaml
steps:
  publish:
    operator: publish_files
    params: { backend: hot, path: reports/ }

  publish_table:                                   # the pieces of split_parquet as one table
    operator: publish_files
    inputs: [split]
    params: { backend: hot, path: tables/web-text, layout: flat }
```

## Files and web

### stage: copy a file into the run's work area
*Map* · `stage/ops.py`

Copies each input file from where it is (usually cold storage) into the run's warm work area. The key and extension stay the same.

**The code**
```python
class Stage(Operator):
    input_kind = "file"
    output_ext = "same"

    def process(self, item, ctx):
        uri = ctx.output_uri(item.key, (item.meta or {}).get("ext") or uri_ext(item.uri) or ".bin")
        return Written(uri=uri, sha=ctx.storage.copy(item.uri, uri))
```

`ctx.output_uri(key, ext)` gives `<step folder>/<key><ext>` (`ctx.step_dir`: the step's output folder `<backend>:<path>/<run id>` when the flow sets one, else `<run_root>/<step id>`), for example `idfp://warm/runs/<run id>/stage/a/b.pdf`. The file is streamed there with `ctx.storage.copy()`, and the item's output becomes that new address. If neither the meta nor the file address has an extension, `.bin` is used.

**In practice**
- Use it when a later step needs a fast local copy (warm storage), or when the source may change or disappear during the run.
- Without `stage`, later steps read the original file directly. Most flows do not need it.
- The cost is one full copy of every file. It is streamed, so size is not a problem for memory.
- The output has the same key, so everything downstream still mirrors the input folder tree.

```yaml
steps:
  files:
    operator: list_files
    params: { backend: cold, prefix: scans/ }
  local:
    operator: stage
    inputs: [files]
```

### file_info: describe each file
*Map* · `file_info/ops.py`

For each input file, writes one JSON document with its size, SHA-256, type and line count. Parquet files also get a summary of the table. With `records: true` it lists every record too.

**The code**
```python
def process(self, item, ctx):
    h, size, head, last, newlines, binary = hashlib.sha256(), 0, b"", b"", 0, False
    with item.open("rb") as fh:
        while chunk := fh.read(1 << 20):               # 1 MB at a time: any size
            head = head or chunk[:64]                   # first bytes, to sniff the type
            h.update(chunk); size += len(chunk)
            newlines += chunk.count(b"\n")
            binary = binary or b"\x00" in chunk         # a zero byte means binary
    sniffed = _sniff(head)                              # PDF, PNG, JPEG, ZIP, Parquet, ... by magic bytes
    is_text = not binary and not sniffed
    mime = sniffed or mimetypes.guess_type(name)[0] or ("text/plain" if is_text else "application/octet-stream")
    out = {"key": ..., "name": name, "uri": item.uri, "size": size, "sha256": h.hexdigest(),
           "mime": mime, "ext": ..., "is_text": is_text}
    if is_text:
        out["lines"] = newlines + (1 if size and last != b"\n" else 0)
    if head.startswith(b"PAR1"):
        out["table"] = _parquet(item)                   # footer only: rows, row groups, columns, schema
    if not self.p["records"]:
        return out                                      # saved as <key>.json
    # records: true -> stream every row into a local file, then upload it once
    for r in item.rows():
        entry = {"index": count}
        for k, v in r.items():
            entry[k] = {"chars": len(v), "preview": v[:n]} if k in summarize and isinstance(v, str) else v
        if link:
            entry["link"] = link.format_map(...)        # e.g. {run_root}/to_md/{key}/{id}.md
    # ...
    return Written(uri=uri, sha=sha, fields={"size": size, "records": count})
```

The file is read once, in 1 MB chunks, while the hash, size, newline count and "contains a zero byte" flag are collected. The type comes from the first bytes (magic numbers) first, then from the file name. For Parquet only the footer is read (`pyarrow.parquet.ParquetFile(...).metadata`), so the data itself is not loaded.

Without `records` the returned dict is written by the platform as `<key>.json`. With `records: true` the operator builds the JSON itself in a temporary local file (so a table of any size fits), uploads it with `ctx.storage.write_file_atomic()` and returns `Written`. Long text fields in `summarize_fields` (default `text`) are replaced by `{chars, preview}`.

**In practice**
- Useful as a first look at an input: which files are empty, binary, or of an unexpected type.
- The type check does not trust the extension when the content says otherwise (a PDF named `.txt` is reported as PDF).
- `lines` appears only for text files; `table` only for Parquet.
- `records: true` on a big table gives a big JSON file; use `summarize_fields` to keep it small.
- `record_link` adds a `link` to each record, for example to the file another step made for that record. Unknown names in the template become empty text.

```yaml
steps:
  info:
    operator: file_info
    inputs: [files]
    params: { records: true, summarize_fields: [text], preview_chars: 120 }
```

### unzip_files: unpack zip archives
*Split* · `unzip_files/ops.py`

Takes each `.zip` input and yields one new item for every file inside it. The members are written to the run's work area.

**The code**
```python
class UnzipFiles(Operator):
    shape = "split"
    input_kind = "file"

    def process(self, item, ctx):
        total = 0
        with zipfile.ZipFile(item.local_path()) as zf:         # a zip needs a seekable local file
            for info in zf.infolist():
                path = info.filename.replace("\\", "/")
                if info.is_dir() or path.startswith("/") or ".." in path.split("/") or path.startswith("__MACOSX/"):
                    continue                                    # skip folders, unsafe paths, Mac metadata
                if not glob_match(path, self.p["include"]):
                    continue
                total += info.file_size
                if total > self.p["max_mb"] * 1024 * 1024:
                    raise ValueError(f"archive expands beyond {self.p['max_mb']} MB")
                key = f"{item.key}/{base if self.p['strip_ext'] else path}"
                uri = join(ctx.run_root, ctx.step_id, f"{item.key}/{path}")
                with zf.open(info) as member:
                    sha = ctx.storage.write_stream(uri, member)  # streamed, any member size
                yield NewItem(key=key, uri=uri, fingerprint=sha, meta={"size": ..., "ext": ..., "name": ...})
```

`item.local_path()` downloads the archive to a node-local cache if it is remote, because the zip format needs random access. Each member that passes the checks is streamed to `<run_root>/<step id>/<archive key>/<path>`, and a `NewItem` is yielded for it. Because the step is a `split`, the platform records each `NewItem` as a child of the archive item. It does not write anything more: the file is already in place.

**In practice**
- Keys are `<archive key>/<member path>`, so two archives with the same member names never collide.
- Paths with `..`, absolute paths and `__MACOSX/` are skipped silently. This protects against archives that try to write outside the work folder.
- `max_mb` (default 4096) counts the uncompressed size of the kept members. The step fails when it is exceeded. This guards against zip bombs.
- The fingerprint is the SHA-256 of the member, so the next steps can be cached per file.
- Only `.zip` is supported.

```yaml
steps:
  archives:
    operator: list_files
    params: { backend: cold, prefix: uploads/, include: ["**/*.zip"] }
  members:
    operator: unzip_files
    inputs: [archives]
    params: { include: ["**/*.txt"] }
```

### zip_files: bundle items into one zip
*Aggregate* · `zip_files/ops.py`

Puts all the items of a group into one `.zip` file. The name of each entry is the item's key.

**The code**
```python
class ZipFiles(Operator):
    shape = "aggregate"
    input_kind = "file"
    output_ext = ".zip"

    def process(self, group, ctx):
        limit = self.p["max_mb"] * 1024 * 1024

        def fill(fh):
            total, n = 0, 0
            with zipfile.ZipFile(fh, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                for it in group.items():                           # members, a page at a time
                    if not it.uri:
                        continue
                    ext = (it.meta or {}).get("ext") or uri_ext(it.uri) or ""
                    name = it.key if os.path.splitext(it.key)[1] else f"{it.key}{ext}"
                    with it.open("rb") as src, zf.open(name, "w", force_zip64=True) as dst:
                        while chunk := src.read(8 << 20):          # 8 MB at a time
                            total += len(chunk)
                            if total > limit:
                                raise ValueError(f"members exceed {self.p['max_mb']} MB")
                            dst.write(chunk)
                    n += 1
            return {"files": n, "bytes": total}

        return _store_temp(ctx, ctx.output_uri(group.key, ".zip"), fill, ".zip")
```

An aggregate step receives a `Group` instead of one item. `group.items()` walks the members: the platform fetches them from the server page by page (`GET /internal/runs/:id/steps/:step/members`, handled by `ledger.aggregateMembers`), so a group can be larger than memory. Each member is copied in 8 MB chunks into a temporary local zip, so memory use stays small. Then `_store_temp` uploads the zip to `<run_root>/<step id>/<group key>.zip` with `write_file_atomic` and deletes the temporary file. The result has the fields `files` and `bytes`.

**In practice**
- Without a `group_by` on the step, all inputs go into one zip; with `group_by`, you get one zip per group value (the group key names the zip).
- The entry name is the item key; if the key has no extension, the extension from the item's meta or address is added.
- Items without a file (`uri` empty) are skipped without a message.
- `max_mb` (default 2048) limits the sum of the uncompressed member sizes; the step fails above it and no zip is stored.
- A zip is only complete at the end, so a failed step leaves no half-written file.

```yaml
steps:
  bundle:
    operator: zip_files
    inputs: [reports]
    params: { max_mb: 1024 }
```

### http_request: call a web API for every item
*Map, batch* · `http_request/ops.py` · version 2.0.1

For each JSON item, sends one HTTP request (with the item's values in the URL, query, headers and body), tries again
when the server is busy or does not answer, and adds the answer to the item.

**The code**
```python
PLACE = re.compile(r"\{(secret:\w+|idcp_api|[\w.-]+)\}")       # {secret:NAME}, {idcp_api}, {field} or {a.b}

class HttpRequest(Operator):
    input_kind = "json"
    output_ext = ".json"
    deterministic = False                                     # web answers change: no cache

    def _value(self, name, row, ctx):                         # what one {...} becomes
        if name == "idcp_api":
            return (os.environ.get("IDFP_API_URL") or "").rstrip("/")
        if name.startswith("secret:"):
            return ctx.secret(name[7:])
        v = get_path(row, name, "")                           # a.b and lines.0.sku work; missing: ""
        return v if isinstance(v, str) else json.dumps(v) if isinstance(v, (dict, list)) else str(v)

    def _call(self, value, ctx):
        row = value if isinstance(value, dict) else {"value": value}
        url = self._text(self.p["url"], row, ctx, encode=True)                   # values URL-encoded
        query = {k: self._text(v, row, ctx) for k, v in (self.p["query"] or {}).items()}
        if query:
            url += ("&" if "?" in url else "?") + urlencode(query)
        headers = {k: self._text(v, row, ctx) for k, v in (self.p["headers"] or {}).items()}
        if self.p["method"] not in ("GET", "DELETE") and self.p["body"] != "none":
            payload = ...                                     # item, field, or template (see below)
            data = payload.encode() if isinstance(payload, str) else json.dumps(payload, default=str).encode()
            headers.setdefault("Content-Type", "application/json" if not isinstance(payload, str) else "text/plain; charset=utf-8")
        tries, wait = int(self.p["retries"]) + 1, float(self.p["backoff_s"])
        for attempt in range(tries):
            self._wait_turn()                                 # rate_per_s
            try:
                with urllib.request.urlopen(req, timeout=self.p["timeout_s"], context=self._tls) as resp:
                    status, body, ctype, error = resp.status, resp.read(), ..., None
            except urllib.error.HTTPError as exc:             # 4xx and 5xx
                status, body, error = exc.code, exc.read(), f"HTTP {exc.code}"
                retry_after = exc.headers.get("Retry-After")
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                status, body, error = 0, b"", f"no answer: {...}"
            if (status == 0 or status == 429 or status >= 500) and attempt < tries - 1:
                pause = float(retry_after) if retry_after and str(retry_after).isdigit() else wait
                time.sleep(min(pause, 300))                   # Retry-After wins; at most 5 minutes
                wait *= 2                                     # 1 s, 2 s, 4 s, ...
                continue
            break
        if (status == 0 or status >= 400) and self.p["fail_on_status"]:
            raise RuntimeError(f"{error} from {url}: {body[:300]!r}")
        parsed = ...                                          # JSON when it looks like JSON, else text
        if self.p["response_field"] and isinstance(parsed, (dict, list)):
            parsed = get_path(parsed, self.p["response_field"])
        if self.p["output"] == "response":
            out = {"status": status, "url": url, "response": parsed}
        else:                                                 # merge (default)
            out = {**row, self.p["out_field"] or "response": parsed, "status": status}
        ...                                                   # + "error" when the request failed
        return out

    def process_batch(self, values, ctx):                     # the items of a batch, several at once
        if len(values) == 1 and self._key(values[0]) in self._done:
            return [self._done.pop(self._key(values[0]))]     # answered already, in a batch that failed
        with ThreadPoolExecutor(max_workers=min(n, len(values))) as pool:
            results = list(pool.map(lambda v: self._try(v, ctx), values))   # an answer or the error, per item
        bad = [r for r in results if isinstance(r, BaseException)]
        if bad and len(values) > 1:
            for v, r in zip(values, results):
                if not isinstance(r, BaseException):
                    self._done[self._key(v)] = r              # kept for when each item is asked for alone
        if bad:
            raise bad[0]
        return results
```

**How it works**
1. Because `input_kind = "json"`, the platform has already read each item's file and parsed it, so `value` is a dict.
   The class has `process_batch`, not `process`: the platform hands it the step's **batch size** of items (8 by
   default), and it sends up to `concurrency` (4) requests at the same time in threads. The results come back in
   the items' order.
2. `_text` replaces every `{...}` in a text by `_value`. `{field}` reads the item with `get_path`, so `customer.id`
   reaches into an object and `lines.0.sku` into a list. A missing field becomes `""`; an object or a list becomes
   JSON text. In the URL each value is URL-encoded (except `{idcp_api}`); query values are encoded by `urlencode`.
3. The body: `item` sends the row, `field` the value of `body_field`, `template` the result of `_fill`. `_fill` walks
   `body_template`: a text that is exactly `"{field}"` becomes the value itself (`get_path`, so a number stays a
   number and a missing field becomes `null`); any other text goes through `_text`. A text payload is sent as
   `text/plain`, everything else as JSON, unless `headers` already has `Content-Type`.
4. The retry loop: no answer (status 0), 429 and 5xx are tried again after `wait`, which starts at `backoff_s` and
   doubles; a `Retry-After` header in whole seconds replaces the wait. Each retry prints a line, which shows in the
   step's log. Other statuses end the loop at once.
5. `_wait_turn` keeps `rate_per_s`: a lock shared by the threads of this worker hands out the next allowed moment
   (`1 / rate_per_s` seconds after the last one), and each thread sleeps until its moment.
6. After the loop: with `fail_on_status`, a 4xx, 5xx or no answer raises, and the item fails. Otherwise the answer is
   parsed (JSON when `Content-Type` says JSON or the body starts with `{` or `[`), cut to `response_field`, and
   either added to the item (`merge`) or returned alone (`response`). A failed request that is kept also gets
   `error`. The platform stores the dict as `<key>.json`; its small values, such as `status`, become item fields.
7. **Secrets stay hidden.** `_call` builds the URL twice: once with the secrets, to send, and once with `***` in their
   place (`_text(..., mask=True)`). The retry lines in the log, the error of a failed item and the `url` of
   `output: response` use only the second one.
8. **A failed batch.** When one item of a batch fails, the batch fails, and the platform then asks for each item
   alone. The answers of the items that worked are kept in `_done`, so their requests are not sent a second time;
   only the item that failed is tried again.

**Where the data comes from / goes**
There is no call to the IDCP server, except to the address you build with `{idcp_api}` (the API address the workers
were given, `IDFP_API_URL`). The request goes straight from the worker to the URL, so the worker must be able to reach
it. `ctx.secret(NAME)` reads the environment variable `IDFP_SECRET_<NAME>` of the worker process and raises `KeyError`
if the step has no such secret. With `verify_tls: false`, the server's HTTPS certificate is not checked
(`ssl._create_unverified_context()`).

**In practice**
- With the default `fail_on_status: true`, an HTTP 4xx or 5xx (after the retries) or no answer raises an error and the
  item fails; the message has the first 300 bytes of the answer. Set it to `false` to keep the answer (`status`,
  `error`) and decide in a later step, e.g. `when: status < 400`.
- **A failing item repeats its batch.** If `process_batch` raises for one item, the platform calls it again for each
  item of the batch alone, to find the bad one (`run_batch` in `idfp/runtime/host.py`). So the other items' requests
  are sent twice. For an API where a repeated call does harm, use step **batch size** 1, or `fail_on_status: false`.
- `deterministic = False`: the cache is off, so every run sends every request again. Be careful with APIs that charge
  or have rate limits: `rate_per_s` counts per worker, so the total grows with the number of workers.
- Put tokens in `headers` as `{secret:NAME}`, never in the flow text, and not in `url`: the URL is printed on a retry,
  is part of the error message, and is stored with `output: response`.
- `merge` overwrites a field of the item named like `out_field` or `status`.
- The whole answer is held in memory, so this is for API answers, not for downloading big files.

```yaml
steps:
  lookup:
    operator: http_request
    inputs: [ids]
    params:
      url: "https://api.example.com/items/{id}"
      headers: { Authorization: "Bearer {secret:API_TOKEN}" }
      response_field: data
      out_field: item
      timeout_s: 20
  ask:
    operator: http_request
    inputs: [docs]
    params:
      method: POST
      url: "https://llm.example.com/v1/chat/completions"
      body: template
      body_template: { model: my-model, messages: [{ role: user, content: "Summarise: {text}" }] }
      response_field: choices.0.message.content
      out_field: summary
      rate_per_s: 5
```

## Table operators

Most table operators here share two small helpers (the same code is copied into each `ops.py`):

```python
class _Table(Operator):
    input_kind = "file"                       # the step gets an Item handle, nothing is read yet

    def rows(self, item, ctx):
        return iter_rows(item, ctx)           # streams rows: CSV/JSONL line by line, Parquet in batches

    def emit(self, item, ctx, rows, fields=None, fmt=None):
        fmt = fmt or self.p["format"]
        w = TableWriter(fmt)                  # writes to a local temp file as rows arrive
        try:
            w.write_all(rows)                 # pulls the generator one row at a time
        except BaseException:
            w.discard()                       # on any error: delete the temp file, re-raise
            raise
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **(...))  # upload, report {"rows": n, ...}
```

`iter_rows` picks the reader from the file extension (or sniffs the first bytes). A JSON array file and database partitions are read whole; everything else is streamed. `TableWriter` writes JSON Lines and JSON row by row. CSV and Parquet need every column name before they can write the header, so their rows go to a local spill file first and the final file is built at the end. In every case memory stays small. `store` uploads the file and returns the item's result with a `rows` field.

### clean_text: tidy up text
*Map* · `clean_text/ops.py`

Takes one text file in and gives one cleaned text file out: Unicode form, line endings, control characters, spaces, blank lines and case.

**The code**
```python
class CleanText(Operator):
    input_kind = "text"                       # the platform reads the file and passes a str
    output_ext = ".txt"

    def __init__(self, **values):
        super().__init__(**values)
        self.output_ext = self.p["ext"] or ".txt"   # the `ext` param decides the output extension

    def process(self, text, ctx):
        if self.p["unicode_form"]:
            text = unicodedata.normalize(self.p["unicode_form"], text)   # NFKC by default
        text = text.replace("\r\n", "\n").replace("\r", "\n")            # one kind of line ending
        if self.p["strip_control"]:
            text = "".join(ch for ch in text if ch in "\n\t" or unicodedata.category(ch) != "Cc")
        if self.p["collapse_spaces"]:
            text = "\n".join(re.sub(r"[ \t ]+", " ", line).strip() for line in text.split("\n"))
        keep = int(self.p["max_blank_lines"])
        if keep >= 0:                         # -1 keeps all blank lines
            text = re.sub(r"\n{%d,}" % (keep + 2), "\n" * (keep + 1), text)
        if self.p["lowercase"]:
            text = text.lower()
        return text.strip() + "\n"            # no leading or trailing blanks, one final newline
```
(In the source the character class holds a real no-break space; it is shown as ` ` here.)

**How it works**
1. `__init__` runs once per worker. It copies `ext` into `output_ext`, so the stored file gets the extension you chose.
2. `process` gets the whole text as one string and runs the steps in a fixed order: normalise, fix line endings, drop control characters, collapse spaces, limit blank lines, lower-case, trim.
3. Control characters are those of Unicode category `Cc`. Newline and tab are kept. Because line endings were already unified, a stray `\r` never gets removed by mistake.
4. Blank-line limit: with `max_blank_lines: 1`, the pattern `\n{3,}` (three newlines or more) becomes two newlines, which is exactly one blank line.

**In practice**
- The whole file is held in memory as one string. Fine for documents; not meant for gigabyte text files.
- Collapsing spaces also trims each line at both ends, so indentation is lost. Turn `collapse_spaces` off to keep it.
- The output always ends with exactly one newline, even for an empty input (it becomes `"\n"`).
- The result is deterministic, so the cache can reuse it when the input and params are unchanged.
- `unicode_form: ""` skips normalisation. NFKC also folds look-alike forms (for example full-width digits) into plain ones, which is usually wanted for matching.

```yaml
steps:
  tidy:
    operator: clean_text
    inputs: [pages]
    params: { max_blank_lines: 2, lowercase: false, ext: ".txt" }
```

### convert_records: change a table's file format
*Map* · `convert_records/ops.py`

Reads one table (CSV, JSON, JSON Lines or Parquet) and writes the same rows in another format. It is the smallest example of the shared helpers.

**The code**
```python
class ConvertRecords(_Table):
    params = {"format": param("parquet", enum=["jsonl", "json", "csv", "parquet"])}

    def process(self, item, ctx):
        return self.emit(item, ctx, self.rows(item, ctx))   # every row, unchanged
```

**How it works**
`process` hands the row stream straight to `emit`. Nothing is changed in any row. `emit` creates a `TableWriter` for `format`, pulls the rows through it, and stores the file as `<step>/<item key>.<ext>`. The output extension comes from the `EXT` map (`.jsonl`, `.json`, `.csv`, `.parquet`).

**In practice**
- Memory stays small for any table size, because rows are streamed in and out. The exception is a JSON array file, which `iter_rows` reads whole.
- To CSV: the columns are the fields seen over all rows, in first-seen order. Rows lacking a field get an empty cell. Nested values are written as JSON text.
- From CSV: every value arrives as text, so `"17"` stays text in the output. Use `reshape_records` with `cast` to give columns real types.
- The default is `parquet`, unlike most other record operators, which default to `jsonl`.
- If anything fails mid-way, the partial temp file is deleted and no output is stored.

```yaml
steps:
  to_parquet:
    operator: convert_records
    inputs: [orders_csv]
    params: { format: parquet }
```

### derive_fields: add fields from templates
*Map* · `derive_fields/ops.py`

Adds new fields to every row. Each new field is a text template such as `"{first} {last}"`, or a constant.

**The code**
```python
class _SafeDict(dict):
    def __missing__(self, key):
        return ""                              # an unknown {name} becomes empty text

def derive(r):
    row = dict(r)
    flat = _SafeDict({k.replace(".", "_"): v for k, v in _flatten(r).items()} | {k: v for k, v in r.items()})
    for k, tpl in (self.p["fields"] or {}).items():
        v = _fill(k, tpl, flat) if isinstance(tpl, str) else tpl      # str: fill; other: constant
        row[k] = cast(v, self.p["types"][k]) if k in (self.p["types"] or {}) else v
    return row

return self.emit(item, ctx, (derive(r) for r in self.rows(item, ctx)))
```
`_fill` is `tpl.format_map(flat)` wrapped to turn Python's cryptic errors into a readable one.

**How it works**
1. For each row, `flat` is the lookup table the templates use. It has the row's own top-level fields, plus every nested field under an underscore name: `customer.name` becomes `customer_name`. Top-level names win if both exist.
2. Templates are Python `str.format_map`. `{name}` inserts that field; `{{` and `}}` give literal braces.
3. Fields are processed in the order you wrote them, and each result is stored in `row`, but `flat` is built once per row. So a template cannot use a field derived earlier in the same step.
4. If `types` names the new field, the text result is cast (`int`, `float`, `str`, `bool`, `date`, `datetime`, `json`).

**In practice**
- Dots are not allowed inside braces. Write `{customer_name}` for `customer.name`. The error message says so.
- A missing field gives an empty string, not an error. A row with no `qty` gets `"line-"` from `"line-{qty}"`.
- A template result is always text until you cast it. For arithmetic you need `types`, and even then it only casts the text; it does not calculate.
- A value that is not a string (a number, a list) is copied as is, with no templating.
- Casting an empty result gives `null`. Casting text that is not a number raises an error and the item fails with the field name in the message.
- Output goes to `jsonl` by default; set `format` to change it.

```yaml
steps:
  label:
    operator: derive_fields
    inputs: [orders]
    params:
      fields: { label: "{order_id}-{status}", source: "web" }
      types: { source: str }
```

### filter_records: keep or drop rows by a condition
*Map* · `filter_records/ops.py`

Writes only the rows that match a `where` condition (or, with `keep: false`, only the rows that do not).

**The code**
```python
def process(self, item, ctx):
    if not str(self.p["where"]).strip():
        raise ValueError("filter_records: set `where`")
    test = condition(self.p["where"], ctx.params)        # parse once into a function
    seen = [0]                                            # a list so the generator can change it

    def kept():
        for r in self.rows(item, ctx):
            seen[0] += 1
            if test(r) == bool(self.p["keep"]):           # keep=True: matches stay; False: matches go
                yield r

    return self.emit(item, ctx, kept(), lambda n: {"dropped": seen[0] - n})
```

**How it works**
1. An empty `where` is an error. The step does not pass everything through by accident.
2. `condition(text, params)` (in `idfp/records.py`) parses the text once. `or` splits it into alternatives, `and` splits each alternative into clauses, and each clause is `field op value`. Operators: `< <= > >= == != in, not in, contains`.
3. A value can be a number, quoted text, `true`/`false`, `null`, a list `[1, 2]`, or `params.name` to read a run parameter (`ctx.params`).
4. For each row, `test(r)` runs the clauses. A field path may be nested (`customer.tier`). A missing field fails every clause except `==` and `!=`. If the wanted value is a number and the row value is text (as in CSV), the text is read as a number.
5. `kept()` is a generator, so rows flow one at a time into the writer. `emit` calls the lambda after writing, with the number of rows written, so the result reports `dropped = rows read - rows kept`.

**In practice**
- Memory stays flat: no list of rows is built.
- There are no brackets: `a and b or c` means `(a and b) or c`. You cannot group the other way.
- Text values must be quoted: `status == 'paid'`. An unquoted word is an error with the position of the bad clause.
- A comparison that cannot work (text against a number that is not numeric) counts as no match; it does not fail the step.
- The result has the fields `rows` and `dropped`, which flow conditions can use, for example to stop when nothing is left.

```yaml
steps:
  paid:
    operator: filter_records
    inputs: [orders]
    params: { where: "amount > 100 and status == 'paid'", keep: true }
```

### flatten_records: unnest objects and explode lists
*Map* · `flatten_records/ops.py`

Turns nested objects into flat columns named `a.b`, and can turn a list field into one row per element.

**The code**
```python
def process(self, item, ctx):
    def explode(rows, f):
        for r in rows:
            vals = get_path(r, f)
            if isinstance(vals, list) and vals:
                yield from ({**r, f: v} for v in vals)    # one copy of the row per element
            else:
                yield r                                   # empty or not a list: row unchanged

    rows = self.rows(item, ctx)
    for f in self.p["explode"] or []:
        rows = explode(rows, f)                            # chain one generator per field
    return self.emit(item, ctx, (_flatten(r, sep=self.p["separator"]) for r in rows))

def _flatten(row, prefix="", sep="."):
    out = {}
    for k, v in row.items():
        key = f"{prefix}{sep}{k}" if prefix else str(k)
        if isinstance(v, dict) and v:
            out.update(_flatten(v, key, sep))             # go deeper
        else:
            out[key] = v                                  # leaf (also empty dicts and lists)
    return out
```

**How it works**
1. Rows are streamed in. For each name in `explode`, a generator is wrapped around the previous one. Nothing runs until the writer asks for a row.
2. Exploding replaces the list by each element in turn, keeping every other field. A row with an empty list, or a field that is not a list, passes through once.
3. After all explodes, `_flatten` walks every row. A non-empty dict is opened and its keys are joined with `separator`. Anything else is a leaf.

**In practice**
- Explode happens before flatten, so you can name a list at a nested path (`order.lines`), and the elements, if they are objects, get flattened into columns like `order.lines.sku`.
- Listing two fields in `explode` makes a cross product: 3 items times 2 tags gives 6 rows.
- Lists that you do not explode stay as list values. In CSV they are written as JSON text.
- Two different paths that flatten to the same name overwrite each other (a literal key `a.b` and nested `a: {b: ...}`). The last one wins.
- Rows are written without a fixed schema; for CSV and Parquet the columns are the union over all rows.

```yaml
steps:
  flat:
    operator: flatten_records
    inputs: [orders]
    params: { explode: [lines], separator: "." }
```

### join_records: add columns from another table
*Map with a lookup* · `join_records/ops.py`

For each row of this step's table, finds the matching rows of another step's table (the lookup) and adds their fields. Works as an inner or left join.

**The code**
```python
def process(self, item, ctx):
    if not isinstance(getattr(ctx, "lookup", None), Lookup):
        raise ValueError("join_records needs the table to join with: ...")
    left_on, right_on = self._keys()
    right = ctx.lookup.index(right_on)                    # {"17": [row, ...]}, built once per worker
    columns = list(self.p["columns"] or [])
    if not columns:                                       # all lookup fields except the key
        seen = {}
        for r in ctx.lookup.records():
            for k in r:
                seen.setdefault(k, None)
        columns = [k for k in seen if k != right_on]
    ...
    def joined():
        for row in iter_rows(item, ctx):
            if not names:                                 # decide output names on the first row
                names.update({c: (f"{c}{suffix}" if c in row else c) for c in columns})
            v = get_path(row, left_on)
            matches = right.get(str(v)) if v is not None and v != "" else None
            if matches:
                stats["matched"] += 1
                for m in matches:                         # several matches: one output row each
                    yield {**row, **{names[c]: m.get(c) for c in columns}}
            else:
                stats["unmatched"] += 1
                if how == "left":
                    yield {**row, **{names[c]: None for c in columns}}
    ...
    w = TableWriter(fmt); w.write_all(joined())
    return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **stats)
```

**Where the data comes from / goes**
The right-hand table is `ctx.lookup`. It exists only when the step is declared with a lookup (`lookup: {step: ..., match: all}`; on the Inputs tab, choose the table as Lookup with match all). The platform gives every worker a `Lookup` object that reads all finished items of that step. `records()` reads every row once and keeps them in memory. `index(field)` builds a dictionary from the value of that field, as text, to the list of rows. Limits: 500,000 rows and 200 MB of files; above that the step fails and tells you to use `match field` instead. The output is written like the other table operators.

**How it works**
1. Check the lookup and the keys. You need `on`, or both `left_on` and `right_on`.
2. Build the index once and decide which lookup columns to add.
3. Stream the left rows. The key is turned into text, so `17` and `"17"` match. A row with no key, or an empty one, counts as unmatched.
4. Name clashes: a lookup column that the row already has gets the `suffix` (default `_right`). The names are fixed from the first row, so every output row has the same columns.
5. The result reports `matched` and `unmatched` counts next to `rows`.

**In practice**
- The lookup table must fit in memory on every worker. Small reference tables are ideal; two huge tables are not.
- Several lookup rows with the same key produce several output rows, like SQL. A join can therefore make the table bigger.
- `inner` drops rows with no match; `left` keeps them with `null` in the added fields.
- Because keys are compared as text, `1` and `"1.0"` do not match. Clean keys first (see `reshape_records` with `cast`).
- Default `format: same` keeps the input's format (JSON Lines if the input is a database partition).
- If the lookup is missing, the step fails at once with a message telling you where to set it.

```yaml
steps:
  with_products:
    operator: join_records
    inputs: [order_lines]
    lookup: { step: products, match: all }
    params: { on: product_id, columns: [name, price], how: left }
```

### mask_fields: hide sensitive values
*Map* · `mask_fields/ops.py`

Replaces the values of chosen fields by a hash, a fixed mask, or only their last four characters.

**The code**
```python
def _mask(self, v):
    if v in (None, ""):
        return v                                           # nothing to hide
    s = str(v)
    if self.p["method"] == "redact":
        return "***"
    if self.p["method"] == "last4":
        return "*" * max(0, len(s) - 4) + s[-4:]
    return hashlib.sha256((self.p["salt"] + s).encode()).hexdigest()   # default: hash

def process(self, item, ctx):
    def mask(r):
        r = dict(r)
        for f in self.p["fields"] or []:
            if f in r:                                     # top-level fields only
                r[f] = self._mask(r[f])
        return r
    return self.emit(item, ctx, (mask(r) for r in self.rows(item, ctx)))
```

**How it works**
Each row is copied, and for each name in `fields` that exists in the row the value goes through `_mask`. Empty values stay empty. Numbers are turned into text first, so a masked number becomes a string.

**In practice**
- `hash` is deterministic: the same input and salt always give the same 64-character hex string. That keeps joins and counts possible on masked data. Without a `salt`, anyone can hash guesses and compare, so set one for values that are easy to guess, such as short ids.
- `last4` keeps the last four characters, which is itself information. Values with four characters or fewer are left fully visible.
- Field names are matched exactly at the top level. Nested names such as `customer.email` are not found; flatten first with `flatten_records`.
- A name that is not in a row is skipped silently, so a typo in `fields` hides nothing and raises no error. Check the output once.
- Masking happens in the output only. The source table is not changed, and earlier steps' outputs still hold the real values.

```yaml
steps:
  safe:
    operator: mask_fields
    inputs: [orders_flat]
    params: { fields: [customer_ref, card_number], method: last4 }
```

### records_to_files: one file per record
*Map (writes many files)* · `records_to_files/ops.py`

Writes every row of a table as its own file, such as one Markdown file per record, and returns an index of what it wrote.

**The code**
```python
def process(self, item, ctx):
    files, total = [], 0
    body_field, ext = self.p["body_field"], self.p["ext"] or ".md"
    for i, r in enumerate(item.rows()):                    # streamed, one row at a time
        fields = {k: v for k, v in r.items() if not isinstance(v, (dict, list))}
        name = _safe(self.p["name_template"].format_map(_Blank({**fields, "index": i}))) or f"record-{i:06d}"
        body = r.get(body_field)
        if not isinstance(body, str):                      # no text body: the record as a JSON block
            body = "```json\n" + json.dumps(r, ensure_ascii=False, indent=2, default=str) + "\n```\n"
        top = ""
        if self.p["front_matter"]:
            top = "---\n" + "".join(f"{k}: {json.dumps(v, ...)}\n" for k, v in r.items() if k != body_field) + "---\n\n"
        data = (top + body).encode("utf-8")
        ctx.storage.write_atomic(ctx.output_uri(f"{item.key}/{name}", ext), data)
        files.append({"index": i, "file": name + ext, "bytes": len(data)})
        total += len(data)
    return {"folder": ctx.output_uri(item.key, "/"), "files": len(files), "bytes": total, "list": files}

def _safe(name):
    return re.sub(r"[^\w.-]+", "_", name).strip("._")[:120]
```

**Where the data comes from / goes**
Rows are read with `item.rows()`. Each file is written straight to storage with `ctx.storage.write_atomic`, so a reader never sees a half-written file. The path is `<step>/<table key>/<name><ext>`. The returned dict is stored as JSON and lists each file with its size.

**How it works**
1. The name comes from `name_template`. Only top-level scalar fields and `index` (the row position) are available. A field that is missing gives an empty string.
2. `_safe` replaces anything except letters, digits, `_`, `.` and `-` with `_`, trims dots and underscores at the ends, and cuts to 120 characters. If nothing is left, the name is `record-000012` style.
3. The body is the `body_field` if it is text. Otherwise the whole row is written as a JSON code block.
4. With `front_matter` on, every other field (including nested ones, as JSON) goes at the top between `---` lines.

**In practice**
- Rows are streamed, but the index list grows with the row count and is returned as one JSON value. For millions of rows the index itself becomes large.
- Two rows with the same name write to the same path and the later one wins. Use a unique field, or add `{index}` to the template, for example `{order_id}-{index}`.
- `{index}` always overrides a field called `index`.
- Re-running is safe: the same row gives the same name and content, and files are replaced atomically.
- A bad template (for example `{a.b}`) raises an error and the item fails. Only plain names in braces are supported.

```yaml
steps:
  docs:
    operator: records_to_files
    inputs: [articles]
    params: { name_template: "{id}", body_field: text, ext: ".md", front_matter: true }
```

### reshape_records: select, rename, default and cast fields
*Map* · `reshape_records/ops.py`

Changes the shape of each row: which fields to keep, which to drop, their names, default values and types.

**The code**
```python
@staticmethod
def _one(r, sel, drop, ren, types, dflt):
    row = {k: get_path(r, k) for k in sel} if sel else dict(r)    # 1. select (or copy all)
    for k in drop:
        row.pop(k, None)                                            # 2. drop
    for k, v in dflt.items():
        if row.get(k) in (None, ""):
            row[k] = v                                              # 3. defaults
    for k, t in types.items():
        if k in row:
            try:
                row[k] = cast(row[k], t)                            # 4. cast
            except (TypeError, ValueError) as exc:
                raise ValueError(f"field {k!r}: cannot cast {row[k]!r} to {t}") from exc
    return {ren.get(k, k): v for k, v in row.items()}               # 5. rename, last
```

**How it works**
`process` reads the five params once, then maps `_one` over the streamed rows, so the work is one pass with no list in memory. Inside `_one` the order is fixed: select, drop, defaults, cast, rename. All names in `drop`, `defaults`, `cast` are therefore the old names; only `rename` produces new ones.

**In practice**
- `select` uses `get_path`, so a nested value can be picked with `customer.name`. The output key is the full text `customer.name`; use `rename` to shorten it. A path that is not found gives `null`, so the column still exists in every row.
- Without `select`, all fields are kept. An empty-list `select` means "all".
- `defaults` apply to missing, `null` and empty-string values. They run before `cast`, so a default is cast too.
- `cast` types: `int`, `float`, `str`, `bool`, `date`, `datetime`, `json`. An empty value casts to `null`. `int` on `"12.7"` gives `12` (it goes through float, so it truncates). A value that cannot be converted stops the item with a message naming the field and the value.
- Fields named in `cast` that a row lacks are skipped, not added.
- Typical use: after reading a CSV, where everything is text, cast the numeric columns before a `filter_records` comparison or an aggregate.

```yaml
steps:
  tidy_orders:
    operator: reshape_records
    inputs: [orders_csv]
    params:
      select: [order_id, amount, status]
      cast: { amount: float }
      defaults: { status: "new" }
      rename: { order_id: id }
```

### sample_records: take a repeatable random sample
*Map* · `sample_records/ops.py`

Reads one table and writes a smaller table with a random selection of its rows. One input item gives one output item.

**The code**
```python
class SampleRecords(_Table):               # _Table gives rows() and emit(), shared by the table operators
    def process(self, item, ctx):
        total = sum(1 for _ in self.rows(item, ctx))   # pass 1: count the rows (streamed, nothing kept)
        n = (round(total * self.p["fraction"]) if self.p["fraction"]      # fraction wins when it is not 0
             else min(int(self.p["rows"]), total))                        # else a fixed count, at most total
        keep = set(random.Random(f"{self.p['seed']}:{item.key}")          # own random generator, seeded
                   .sample(range(total), n))                              # n row numbers, no repeats
        return self.emit(item, ctx,                                       # pass 2: write only the kept rows
                         (r for i, r in enumerate(self.rows(item, ctx)) if i in keep))
```

The platform calls `process` once per item. `rows()` is `iter_rows`: it reads CSV and JSON Lines line by line and Parquet one record batch at a time, so the file never has to fit in memory. The operator reads the file twice. The first pass only counts rows. Then it picks `n` row numbers and keeps them in a set (only the numbers are in memory, not the rows).

The second pass walks the rows again and passes on those whose number is in the set. `emit()` feeds them to a `TableWriter`, which writes a temporary local file in the chosen `format` and uploads it as the step output. If anything fails while writing, the temporary file is discarded.

**In practice**
- The sample is repeatable: the random generator is seeded with `"<seed>:<item key>"`. The same seed and the same file give the same rows on every run. Two different items get different samples even with one seed.
- Sampled rows keep their original order. They are not shuffled.
- If `fraction` is not 0, `rows` is ignored. `fraction: 0.1` on 1000 rows keeps 100 rows. If `rows` is larger than the table, you get the whole table.
- Memory use depends on the sample size only through the set of row numbers, so sampling a few thousand rows from a huge file is cheap. Time is two full reads of the file.
- Change the `seed` to get a different sample. If the input file changes, the step runs again and the sample changes with it.

```yaml
steps:
  sample:
    operator: sample_records
    inputs: [orders]
    params:
      fraction: 0.05
      seed: 7
      format: parquet
```

### sort_records: sort rows by one or more fields
*Map* · `sort_records/ops.py`

Reads one table and writes it again with the rows in order. It can also keep only the first N rows.

**The code**
```python
def sort_key(fields, descending=False):
    def key(r):
        out = []
        for f in fields:
            v = get_path(r, f)                         # "a.b" reaches into nested objects
            n = _as_number(v)                          # 12, 12.5 and the text "12" all become numbers
            out.append(((v is None or v == "") != descending,   # empty values go last (flag flips for descending)
                        0 if n is not None else 1,              # numbers before other text
                        n if n is not None else str(v)))        # compare by number, else by text
        return out
    return key

def process(self, item, ctx):
    desc, limit = bool(self.p["descending"]), int(self.p["limit"] or 0)
    key = sort_key(self.p["by"] or [], desc)
    if limit:                                          # top N: only N rows in memory
        rows = (heapq.nlargest if desc else heapq.nsmallest)(limit, self.rows(item, ctx), key=key)
    else:                                              # external merge sort: any size
        rows = sort_rows(self.rows(item, ctx), key=key, reverse=desc)
    return self.emit(item, ctx, rows)
```

First the operator builds one key function from the `by` fields. For each row the key is a list with one entry per field, so the first field decides and later fields break ties. Each entry is a triple: an "is empty" flag, a "number or text" flag, and the value. That is why numbers (also numbers stored as text, as in CSV) sort before other text, and empty values come last in both directions.

Then there are two paths. With `limit`, Python's `heapq` keeps only N rows while it reads the stream. Without `limit`, `sort_rows` sorts chunks of 200,000 rows in memory, writes each sorted chunk to a local temporary file, and merges the files back (an external merge sort). Both paths are stable: rows with equal keys stay in their input order.

**In practice**
- Any size works. With no `limit`, memory is about 200,000 rows plus temporary disk space for the chunks. With `limit`, memory is only N rows.
- Numbers are compared as numbers, so `"9"` comes before `"10"`. Booleans are not numbers here. They are compared as text.
- A row where the field is missing counts as empty and goes last.
- With an empty `by` list every row has the same key, so the order does not change.
- `limit` is the cheap way to get "the 100 largest orders": `descending: true` and `limit: 100`.

```yaml
steps:
  top_orders:
    operator: sort_records
    inputs: [orders]
    params:
      by: [amount, order_id]
      descending: true
      limit: 100
```

### validate_records: check rows against rules
*Map* · `validate_records/ops.py`

Checks every row against the rules you give. Depending on `on_invalid` it fails the item, drops the bad rows, or keeps them with an `_errors` field.

**The code**
```python
def _errors(self, r):                                   # returns a list of messages, empty = row is fine
    errs = []
    for f in self.p["required"] or []:
        if get_path(r, f) in (None, ""):                # missing or empty
            errs.append(f"{f}: required")
    for f, t in (self.p["types"] or {}).items():
        v = get_path(r, f)
        if v not in (None, ""):                         # empty values are only caught by "required"
            try: cast(v, t)                             # can it be turned into int / float / date ...?
            except (TypeError, ValueError): errs.append(f"{f}: not {t}")
    # ranges: float(v) must be inside [lo, hi]; allowed: v in list; patterns: re.fullmatch(rx, str(v))
    ...

def process(self, item, ctx):
    st = {"rows": 0, "bad": 0, "first": None}
    def checked():                                      # a generator: rows flow through one by one
        for i, r in enumerate(self.rows(item, ctx)):
            st["rows"] += 1
            errs = self._errors(r)
            if errs:
                st["bad"] += 1
                st["first"] = st["first"] or f"row {i}: {'; '.join(errs)}"
                if self.p["on_invalid"] == "drop": continue          # leave the row out
                if self.p["on_invalid"] == "mark": r = {**r, "_errors": errs}
            yield r
        if st["bad"] and self.p["on_invalid"] == "fail":             # after the last row
            raise ValueError(f"{st['bad']} of {st['rows']} rows are invalid; first: {st['first']}")
    return self.emit(item, ctx, checked(), lambda n: {"invalid": st["bad"], "valid": st["rows"] - st["bad"]})
```

`_errors` runs five groups of checks on one row: `required`, `types`, `ranges`, `allowed`, `patterns`. Each failed check adds a short message such as `amount: 120 is above the maximum 100`. Empty values skip every check except `required`.

`process` wraps the row stream in the `checked()` generator and hands it to `emit()`, which writes rows as they arrive. Counters (`rows`, `bad`) are updated on the way. When all rows have been read and `on_invalid` is `fail`, the generator raises. The error happens inside the write, so the half-written output file is discarded and the item fails with a message that counts the bad rows and shows the first one. The last argument to `emit` is a small function that adds `valid` and `invalid` counts to the step result.

**In practice**
- `types` only checks. It does not change the values. Use a column-converting operator if you want converted values. The checks are `int`, `float`, `str`, `bool`, `date`, `datetime` (and `json`).
- `patterns` use `re.fullmatch`, so the whole value must match. `"[A-Z]{3}-[0-9]+"` accepts `ABC-12` but not `xABC-12`.
- `allowed` compares exactly. In a CSV every value is text, so `allowed: {qty: [1, 2]}` will not accept `"1"`. Write the list as text there, or use `types`/`ranges`.
- With `fail`, all rows are read before the failure is raised, so the message tells you how many rows are bad, not only the first one.
- `mark` adds `_errors` as a list. For CSV output it is written as plain text. Filter on it in a later step.
- Row numbers in messages start at 0.

```yaml
steps:
  check:
    operator: validate_records
    inputs: [orders]
    params:
      required: [order_id, amount]
      types: {amount: float, ordered_on: date}
      ranges: {amount: [0, 100000]}
      allowed: {status: [open, paid, cancelled]}
      patterns: {order_id: "ORD-[0-9]{6}"}
      on_invalid: mark
```

## Split operators

### expand_list: turn a list file into items
*Split* · `expand_list/ops.py`

Reads a small list file (paths or objects) and creates one new item for each entry. It does not read the files in the list. It only points to them.

**The code**
```python
class ExpandList(Operator):
    shape = "split"                     # the platform expects many children, not one result
    input_kind = "text"                 # the item is passed in as text

    def process(self, text, ctx):
        text = text.strip()
        if text.startswith("["):        # a JSON list
            entries = json.loads(text)
        elif text.startswith("{"):      # JSON Lines: one object per line
            entries = [json.loads(line) for line in text.splitlines() if line.strip()]
        else:                           # CSV: first column of each row
            entries = [row[0] for row in csv.reader(io.StringIO(text)) if row and row[0].strip()]
        for e in entries:
            if isinstance(e, dict):     # {"uri" or "path", "key", ...other fields become meta}
                path, key, meta = e.get("uri") or e.get("path"), e.get("key"), {k: v for k, v in e.items() if k not in ("uri", "path", "key")}
            else:
                path, key, meta = str(e).strip(), None, {}
            uri = path if path.startswith(("idfp://", "mongo://")) else make_uri(self.p["backend"], path)
            if key is None:             # no key given: use the path, without extension if strip_ext
                rel = split_uri(uri)[1] if uri.startswith("idfp://") else path
                key = os.path.splitext(rel)[0] if self.p["strip_ext"] else rel
            yield NewItem(key=key, uri=uri, meta={**meta, "ext": os.path.splitext(path)[1].lower()})
```

The method guesses the format from the first character. Every entry becomes a `NewItem`. That is a reference: a key, a URI and some metadata. Because the operator yields `NewItem` objects, the platform writes nothing for them. It records each child with its key and URI, and the next step reads the file the URI points to. The extension goes into `meta.ext` so later steps know the file type.

An entry that already starts with `idfp://` or `mongo://` is used as it is. Any other path is turned into a URI on the `backend` you name.

**In practice**
- The list is read whole, so keep it to a list of paths. Even a million short lines is fine, but the data files themselves are never loaded here.
- Child keys come from the path (`orders/2026/jan.csv` becomes `orders/2026/jan`). Two entries with the same key would clash, so give each a unique `key` in an object entry if names can repeat.
- Extra fields in an object entry end up in the child's `meta`, which is a place to carry labels forward.
- With an empty `backend`, a relative path becomes `idfp:///path`, which names no storage, so reading it fails in the next step. Set `backend` or write full `idfp://` addresses in the list.
- If one entry is bad (invalid JSON in the list, for example), the whole list item fails and no children are made.

```yaml
steps:
  files:
    operator: expand_list
    inputs: [lists]
    params:
      backend: cold
      strip_ext: true
```

### rows_to_items: make one item per row
*Split* · `rows_to_items/ops.py`

Turns each row of a table into its own small JSON item. Useful when a later step should run once per row, for example one request per order.

**The code**
```python
def process(self, item, ctx):
    from idfp.storage import join
    for i, r in enumerate(self.rows(item, ctx)):                       # rows are streamed
        name = safe_name(get_path(r, self.p["key_field"], "")) if self.p["key_field"] else ""
        key = f"{item.key}/{name or f'{i:06d}'}"                       # parent key / field value, or row number
        uri = join(ctx.run_root, ctx.step_id, f"{key}.json")           # where this child file lives
        data = json.dumps(r, ensure_ascii=False, default=str).encode("utf-8")
        yield NewItem(key=key, uri=uri,
                      fingerprint=ctx.storage.write_atomic(uri, data), # write the file, get its hash
                      meta={"idx": i, "ext": ".json"})
```

This is a generator: it yields one `NewItem` for each row. For each row it builds a key, writes the row as a JSON file in the run folder of this step, and yields a reference to that file together with the file's hash (the fingerprint). The `safe_name` helper replaces `/` and `\` in the value with `_` and rejects `.` and `..`, so a value can never act as a folder path.

**In practice**
- Item keys look like `orders/ORD-000017` with `key_field: order_id`, or `orders/000017` when `key_field` is empty or the value is empty. The number is the row number from 0, padded to six digits.
- Keys must be unique. If two rows have the same `key_field` value, they get the same key and file, and the later row overwrites the earlier one. Use a unique field, or leave `key_field` empty.
- One file is written per row. A table with a million rows makes a million small files and a million items, which is slow. Use [`split_records`](/docs/standard-operators) to make chunks instead when per-row items are not needed.
- The fingerprint is the hash of the row, so caching works per row: if only some rows change on the next run, only those children run again.
- Reading is streamed, so the source table may be larger than memory.

```yaml
steps:
  per_order:
    operator: rows_to_items
    inputs: [orders]
    params:
      key_field: order_id
```

### split_records: cut a table into chunks or groups
*Split* · `split_records/ops.py`

Splits one table into several smaller tables, each one an item. Either chunks of N rows, or one item for each distinct value of a field (for example one per `status`).

**The code**
```python
def process(self, item, ctx):
    fmt, by = self.p["format"], self.p["by"]
    size = max(1, int(self.p["rows_per_item"]))
    if by:    # one item per value: first sort the rows by that value, on local disk
        value = lambda r: str(get_path(r, by, "") if get_path(r, by, "") is not None else "")
        rows = ((safe_name(value(r)) or "(empty)", r) for r in sort_rows(self.rows(item, ctx), key=value))
    else:     # chunks: row number // size gives "0000", "0001", ...
        rows = ((f"{i // size:04d}", r) for i, r in enumerate(self.rows(item, ctx)))
    w, name = None, None

    def close():                                   # finish the current chunk and describe it
        key = f"{item.key}/{name}"
        done = w.store(ctx, join(ctx.run_root, ctx.step_id, f"{key}{EXT[fmt]}"))   # upload the file
        return NewItem(key=key, uri=done.uri, fingerprint=done.sha,
                       meta={"rows": w.rows, "ext": EXT[fmt], "parent_key": item.key, **({by: name} if by else {})})

    for n, r in rows:                              # n is the chunk name of this row
        if n != name:                              # a new chunk starts
            if w is not None:
                yield close()                      # hand the finished chunk on
            w, name = TableWriter(fmt), n
        w.write(r)
    if w is not None:
        yield close()
    # (a finally block discards the unfinished writer if something fails)
```

The code gives every row a chunk name and then writes rows to one `TableWriter` until the name changes. Then it uploads that file and yields a `NewItem` for it. Only one chunk is being written at a time, so the table can be larger than memory.

For chunks, the name is the row number divided by `rows_per_item`, so it is `0000`, `0001` and so on. For `by`, the name is the field value. The rows are first sorted by that value on local disk (a stable sort), so all rows of one value are next to each other and keep their original order inside the group.

**In practice**
- Child keys are `<parent key>/<name>`, for example `orders/0003` or `orders/paid`. Values with `/` get `_` instead, and an empty value becomes `(empty)`.
- With `by`, the value is turned into text before it is compared. `1` and `"1"` fall in the same group.
- Each child carries `meta.rows` (its row count) and `meta.parent_key`. With `by`, it also carries the value under the field name.
- The number of groups equals the number of distinct values. A field with a million distinct values would make a million items. Pick a field with a few values.
- Children are cached by their file hash. If a later run produces the same chunk, the steps after it are not run again for that chunk.
- Chunk sizes are by rows. If you need pieces of a given file size for Parquet, use `split_parquet`.

```yaml
steps:
  by_status:
    operator: split_records
    inputs: [orders]
    params:
      by: status
      format: parquet
```

### split_parquet: split big Parquet files by size
*Split* · `split_parquet/ops.py`

Cuts a large Parquet file into pieces of about `target_mb` each, so that many workers can process them in parallel. It copies column data with pyarrow, without turning rows into Python objects, so it is fast and keeps the schema exactly.

**The code**
```python
def process(self, item, ctx):
    with ctx.storage.open(item.uri, "rb") as fh:
        pf = pq.ParquetFile(fh)                         # reads only the footer at first
        md = pf.metadata
        total = md.num_rows
        size = sum(md.row_group(g).column(c).total_compressed_size      # compressed bytes of every column
                   for g in range(md.num_row_groups) for c in range(md.num_columns))
        target = max(1.0, float(self.p["target_mb"])) * MB
        fixed = max(0, int(self.p["rows_per_piece"] or 0))
        per = fixed or (max(1, int(total * target / size)) if size else max(1, total))   # rows per piece
        if total <= per and (self.p["keep_small"] or total == 0):       # already small: pass it on
            yield NewItem(key=item.key, uri=item.uri, meta={..., "copied": False})
            return
        ...
        for batch in pf.iter_batches(batch_size=min(per, 65_536)):      # read a record batch at a time
            at = 0
            while at < batch.num_rows:
                if state["w"] is None: start()                          # open a new temp ParquetWriter
                take = min(per - state["rows"], batch.num_rows - at)    # rows that still fit in this piece
                state["w"].write_batch(batch.slice(at, take))
                state["rows"] += take; at += take
                if state["rows"] >= per:
                    yield finish()                                      # close, upload, yield a NewItem
        if state["w"] is not None:
            yield finish()                                              # the last, shorter piece
```

The operator reads the file footer to learn the row count and the compressed size. From these it works out how many rows make a piece of about `target_mb`: `rows = total_rows * target_bytes / compressed_bytes`. If you set `rows_per_piece`, that number is used instead.

The pieces can compress differently from the source: the source may use snappy while the pieces use zstd (the default `compression`), or the source may have other row groups. So `finish()` measures the first full piece it writes and sizes the rest from it: `rows = rows * target_bytes / first_piece_bytes`. The first piece may be off; the others come out near `target_mb`. Example: 1.1 GB snappy files, `target_mb: 64`, zstd pieces: without this, every piece was about 35 MB; with it, the median piece is 64 MB.

If the whole file is already no larger than one piece and `keep_small` is on, it yields a single `NewItem` that points at the original file. Nothing is copied. Otherwise it reads the file in record batches and writes each piece to a temporary local file with a `ParquetWriter` that uses the same schema. When a piece has enough rows, `finish()` uploads it and yields a reference. A batch that straddles two pieces is cut with `slice`. Temporary files are removed at the end, also after an error.

**Numbered as one table (after `parquet_plan`).** When the item's meta has a `plan`, the operator does not work out the size itself: it takes `per` (rows per piece) and `first` (the number of its first piece) from the plan and names the pieces `part-{first + i:06d}`. The size correction above is off, because the numbers must match the plan. At the end it checks that it made exactly `parts` pieces; if not, the file changed after the plan was made, and the item fails.

```python
plan = item.meta.get("plan")                    # from parquet_plan: {"per", "first", "parts", "digits"}
if plan:
    per, first, digits = plan["per"], plan["first"], plan["digits"]
...
key = f"part-{first + state['part']:0{digits}d}" if plan else f"{item.key}/{state['part']:05d}"
uri = join(ctx.step_dir, f"{key}.parquet")      # the output folder, or <run_root>/<step_id>
```

`compression: same` (the default) reads the codec of the source's first column chunk (`row_group(0).column(0).compression`) and writes the pieces with it.

**Where the data comes from / goes**
It reads the input through `ctx.storage.open` and writes each piece with `ctx.storage.write_file_atomic` into the step's folder, `ctx.step_dir`: the step's output folder when the flow sets one (`<backend>:<path>/<run id>/`), else the run's step folder (`<run_root>/<step_id>/`).

**In practice**
- Child keys are `<parent key>/00000`, `<parent key>/00001`, and so on. `meta` has `rows`, `part`, `parent_key` and `copied`.
- Piece size is an estimate. It assumes rows are about equally large; the target is in compressed bytes, like the file on disk. After the first piece the size is corrected as above. The first and last pieces can be smaller or larger.
- Memory stays small: one record batch (at most 65,536 rows) is in memory, plus a temporary file on local disk the size of one piece. Make sure the worker has that much disk space.
- A file below the target is not copied (`keep_small: true`), and its key stays unchanged. Set `keep_small: false` to always get `.../00000`.
- Use it as the first step after the source. Later steps then get many items and can run on all workers. Rows are not reordered or changed.
- Only Parquet input works here. For other formats use `split_records`.

```yaml
steps:
  pieces:
    operator: split_parquet
    inputs: [files]
    params:
      target_mb: 128
      compression: zstd
```

### parquet_plan and parquet_slices: list Parquet files from their footers
*Source* · `split_parquet/plan.py`

Both list a folder of Parquet files and read only each file's **footer**: the end of the file that says how many rows it has, its row groups and their sizes. That is a few KB per file, read by up to `threads` files at once, so thousands of big files are listed in seconds.

**The code**
```python
def _footers(self, ctx):
    files = ctx.storage.find(self._root(), self.p["include"], self.p["exclude"] or None)   # sorted by path
    def footer(f):
        with ctx.storage.open(f["uri"], "rb", block_size=256 * 1024) as fh:   # read 256 KB, not 5 MB, from S3
            md = pq.ParquetFile(fh).metadata
        groups = [md.row_group(g) for g in range(md.num_row_groups)]
        return {**f, "rows": md.num_rows, "rg_rows": [g.num_rows for g in groups],
                "rg_bytes": [sum(g.column(c).total_compressed_size for c in range(g.num_columns)) for g in groups]}
    with ThreadPoolExecutor(self.p["threads"]) as pool:
        return list(pool.map(footer, files))
```

**parquet_plan** then numbers the pieces across all files, in path order:

```python
total = 0
for f in facts:
    per = int(f["rows"] * target / sum(f["rg_bytes"]))        # rows per piece of about target_mb
    parts = ceil(f["rows"] / per)
    plans.append((f, per, total, parts))                      # this file's pieces: total .. total + parts - 1
    total += parts
digits = max(6, len(str(total - 1)))                          # part-000000; more digits above a million pieces
```

Each file becomes one item with `meta.plan = {per, first, parts, digits}`. The plan is part of the item's fingerprint, so a file whose numbers moved (another file added before it) is split again, and an unchanged folder is reused from the cache.

**parquet_slices** groups consecutive row groups instead, until the next one would pass `target_mb` (a slice is at least one row group), and makes one item per slice: `key = part-NNNNNN`, `uri` = the original file, `meta.slice = {uri, row_groups: [first, end]}`.

**How the slice is read.** The table readers (`iter_rows`, `load_rows` and the host's records input) call `row_groups_of(item)`: when `meta.slice.uri` is the item's own file, they read only those row groups (`ParquetFile.iter_batches(row_groups=...)`). A later step's item has its own file but still carries the slice's meta (meta travels with the item), so the check on the file address makes it read that file whole.

**In practice**
- Use `parquet_plan` → `split_parquet` (with an output folder) to keep a resized table, `parquet_slices` when only the results matter.
- A slice costs no storage and no copy time, but every later step that reads it opens the original file: put the slices on storage that is fast to read from the workers.

```yaml
steps:
  slices:
    operator: parquet_slices
    params: {backend: cold, prefix: nemotron, target_mb: 256}
  keep:
    operator: filter_records
    inputs: [slices]
    params: {where: "text != ''", format: parquet}
```

## Aggregate and merge operators

**Two ways to write an aggregate.** An aggregate step starts after its input step has finished every item. The platform builds one *group* for the whole input (or one per value of the step's `group_by` field). The operator then gets that group in one of two ways:

- `process(group, ctx)`: one call sees the whole group. Used by `chunk_threshold`.
- `partial(group, ctx)` and `combine(parts, ctx)`: the group is cut into slices of about `part_size` members (default 1000, between half and twice that). `partial` runs on each slice, on many workers at once, and returns a small *state*. When all slices are done, `combine` runs once and reads the states with `parts.states()`, in member order. A group that fits in one slice runs both in one task. Used by `aggregate_records`, `combine_records`, `concat_text`, `dedupe_records` and `summarize_items`.

In both cases `group.items()` hands out the members a page at a time in key order, so the whole group is never loaded at once. A state is a JSON value, or a file (`Written`) when it is big. On an incremental run only the slices whose members changed are computed again.

A **merge** step is different: it collects the children of one split item (for example the chunks of one document) and calls `process` once per parent.

### aggregate_records: group rows and compute totals
*Aggregate (parallel)* · `aggregate_records/ops.py`

Reads the rows of all items, groups them by the fields in `by`, and writes one output row per group with the metrics you ask for (count, sum, avg, min, max, distinct, first, last, list).

**The code**
```python
class _Acc:
    """One running total. Its state is JSON, so slices computed on different workers can be merged."""
    def add(self, v):                           # called once per row for one metric
        m = self.metric
        if m == "count":
            if v is _ALL or v not in (None, ""):
                self.n += 1                     # count: every row, or rows where the field is filled
            return
        if v in (None, ""):
            return                              # empty values are ignored by all other metrics
        if m in ("sum", "avg"):
            x = _num(v)                         # "12" (text from CSV) becomes 12.0; junk becomes None
            if x is not None:
                self.total += x
                self.n += 1
        # ... min, max, distinct, first/last, list work the same way

    def state(self) -> list:                    # what a slice reports: plain JSON
        return [self.n, self.total, self.lo, self.hi, sorted(self.seen), self.first, self.last, self.values]

    def merge(self, s: list) -> None:           # adds a later slice's state
        n, total, lo, hi, seen, first, last, values = s
        self.n += n
        self.total += total                     # sums and counts add up
        self.seen.update(seen)                  # distinct values are united
        if self.first is None:
            self.first = first                  # first stays from the earliest slice
        if last is not None:
            self.last = last                    # last moves on to the latest slice
        self.values.extend(values)              # lists are joined in slice order
        # ... lo and hi take the smaller / larger

class AggregateRecords(Operator):
    shape = "aggregate"

    def partial(self, group, ctx):
        metrics, by = self._metrics(), list(self.p["by"] or [])
        groups: dict = {}
        for r in _rows(group, ctx):             # every row of every member, streamed
            keys = {f: get_path(r, f) for f in by}
            gk = self._gk(keys)                 # the group key: the "by" values as JSON text
            if gk not in groups:
                groups[gk] = (keys, {o: _Acc(m) for o, (m, _) in metrics.items()})
            accs = groups[gk][1]
            for o, (m, f) in metrics.items():
                accs[o].add(_ALL if f is None else get_path(r, f))
        return {"groups": [[keys, {o: a.state() for o, a in accs.items()}] for keys, accs in groups.values()]}

    def combine(self, parts, ctx):
        # ... for each slice state, find or create the group and call _Acc.merge(state)
        out = [{**keys, **{o: a.result() for o, a in accs.items()}} for keys, accs in groups.values()]
        if not self.p["by"] and not out:        # no rows and no "by": still one row of empty totals
            out = [{o: _Acc(m).result() for o, (m, _) in metrics.items()}]
        return _write_table(ctx, parts.key, self.p["format"], out, groups=len(out))
```

1. `partial` walks the rows of its slice. For each row it finds the group (the values of the `by` fields, read with `get_path`, so a path like `meta.kind` works) and feeds every metric's accumulator.
2. It returns, for each group, the accumulators' state: plain lists of numbers and values. Nothing is written to a file.
3. `combine` reads all slice states, creates one accumulator per group and metric, and calls `merge` on it for each slice. Then it turns each accumulator into its result (`avg` is `total / n`, `distinct` is the number of different values) and writes the table.

**In practice**
- Memory: each slice holds one set of totals per group it saw, and `combine` holds one per group in the whole result. Many groups, or the `distinct` and `list` metrics, make this grow. Group by a field with a reasonable number of values.
- The result does not depend on how the members were sliced, except that float sums may differ in the last digits when you change `part_size`.
- `first` and `last` follow member order (item key order). `list` also keeps member order.
- A value that is not a number in a `sum` or `avg` field is skipped instead of failing. Empty values are skipped by every metric (only `count` with no field counts every row).
- Without `by`, you get one row of totals for the whole input.

```yaml
steps:
  per_status:
    operator: aggregate_records
    inputs: [orders]
    params:
      by: [status]
      metrics: {orders: count, revenue: "sum:amount", biggest: "max:amount"}
```

### combine_records: union the rows into one table
*Aggregate (parallel)* · `combine_records/idfp_op_338132ccb245/ops.py`

Puts the rows of all items into one table, in item order or sorted by fields you choose.

**The code**
```python
class CombineRecords(Operator):
    shape = "aggregate"

    def _key(self):                                   # the sort key, or None for "no sorting"
        return sort_key(self.p["sort_by"], bool(self.p["descending"])) if self.p["sort_by"] else None

    def partial(self, group, ctx):
        rows = _rows(group, ctx, self.p["source_field"])     # streamed; adds the item key if source_field is set
        if self._key():
            rows = sort_rows(rows, key=self._key(), reverse=bool(self.p["descending"]))  # external sort: spills to disk
        return RowSpill().write_all(rows).store(ctx, ctx.output_uri(group.key, SPILL_EXT))  # state = a file of rows

    def combine(self, parts, ctx):
        sources = [lambda s=s: read_spill(s) for s in parts.states()]   # each slice's file, opened on demand
        if self._key():                                   # every slice is sorted already: merge them
            rows = merge_sorted(sources, key=self._key(), reverse=bool(self.p["descending"]))
        else:
            rows = (r for open_ in sources for r in open_())   # no sort: one slice after the other
        return _write_table(ctx, parts.key, self.p["format"], rows, items=parts.count)
```

1. `partial` streams the rows of its slice (and sorts them when `sort_by` is set) into a spill file, a temporary file of JSON lines that is uploaded as the slice's state. The rows never sit in memory all at once.
2. `combine` opens the spill files one by one. Without `sort_by` it copies them in order. With `sort_by` it merges the already sorted streams (`merge_sorted`), which is cheap: no new sorting.
3. `_write_table` writes the rows in the output format (`jsonl`, `json`, `csv` or `parquet`) through a `TableWriter`: a local temporary file that is uploaded once.

**In practice**
- Memory stays low: rows are streamed and sorting spills to disk, so the table may be larger than memory.
- The sort is stable and has rules: numbers (also numbers stored as text, as in CSV) come before other text, and empty values go last, also with `descending`.
- Without `sort_by`, the order is the item key order, then the row order inside each item. This is repeatable.
- Items with no file (`uri` empty) are skipped.
- `source_field: chunk` adds a column `chunk` with the key of the item each row came from. Useful to trace a row back.

```yaml
steps:
  all_scores:
    operator: combine_records
    inputs: [score_chunks]
    params:
      sort_by: [score]
      descending: true
      source_field: chunk
      format: csv
```

### concat_text: join the items into one text file
*Aggregate (parallel)* · `concat_text/ops.py`

Joins the text of all items, in key order, with a separator, into one file.

**The code**
```python
def _member_text(raw: bytes, field: str) -> str:
    text = raw.decode("utf-8")
    try:
        value = json.loads(text)
    except ValueError:
        return text                           # not JSON: it is the text itself
    if isinstance(value, dict):
        return str(value.get(field, ""))      # a JSON object: take its "text" field
    return text

class ConcatText(Operator):
    def partial(self, group, ctx):
        sep = self.p["separator"].encode("utf-8")
        def fill(fh):                         # fh = a local temporary file
            n = 0
            for it in group.items():
                if not it.uri:
                    continue
                text = _member_text(it.read_bytes(), self.p["field"])   # one item in memory at a time
                if n:
                    fh.write(sep)
                fh.write(((self.p["header"].replace("{key}", it.key) if self.p["header"] else "") + text).encode("utf-8"))
                n += 1
            return {"pieces": n}              # saved as a field of the state
        return _store_temp(ctx, ctx.output_uri(group.key, ".txt"), fill, ".txt")

    def combine(self, parts, ctx):
        def fill(fh):
            n = 0
            for it in parts.states():         # each slice's text file
                if not (it.fields or {}).get("pieces"):
                    continue                  # skip an empty slice, so no stray separator
                if n:
                    fh.write(sep)
                with it.open("rb") as src:
                    shutil.copyfileobj(src, fh, 8 << 20)   # copied in 8 MB blocks
                n += 1
            return {}
        return _store_temp(ctx, ctx.output_uri(parts.key, self.output_ext), fill, self.output_ext, items=parts.count)
```

1. `partial` creates a temporary file and appends the text of each member of its slice, with the `header` (where `{key}` becomes the item key) before it and the `separator` between members. It uploads the file as the slice's state and records how many `pieces` it holds.
2. `combine` copies the slice files one after the other into the final file, writing the separator between non-empty slices. The result is the same as joining all members in one pass.

**In practice**
- Memory: one member at a time in `partial`, and 8 MB blocks in `combine`. The output may be larger than memory, but one single item must fit in memory.
- A JSON item contributes only its `field` (default `text`); an item that is not JSON is used as it is. A JSON object without that field gives an empty string.
- The order is item key order. To rebuild one document from its chunks in their split order, use `merge_text` instead.
- `ext` changes the extension of the final file only; the slice files are always `.txt`.

```yaml
steps:
  report:
    operator: concat_text
    inputs: [summaries]
    params:
      header: "## {key}\n\n"
      separator: "\n\n---\n\n"
      ext: .md
```

### dedupe_records: remove duplicate rows
*Aggregate (parallel)* · `dedupe_records/ops.py`

Keeps one row for each distinct value of the `by` fields (or of the whole row), across all items.

**The code**
```python
def _keyfn(self):
    by = self.p["by"] or []
    if not by:
        return lambda r: r                    # no "by": the whole row is the key
    if not self.p.get("keep_empty", True):
        return lambda r: [get_path(r, f) for f in by]
    own = itertools.count()
    def key(r):
        k = [get_path(r, f) for f in by]
        # a row with no key value at all is never a duplicate: it gets a key of its own
        return k if any(v not in (None, "") for v in k) else {"no key": next(own)}
    return key

def partial(self, group, ctx):
    stats: dict = {}
    spill = RowSpill().write_all(dedupe_rows(_rows(group, ctx), self._keyfn(), self.p["keep"], stats))
    return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT), duplicates=stats.get("rows", 0) - spill.rows)

def combine(self, parts, ctx):
    states = list(parts.states())
    before = sum(int((s.fields or {}).get("duplicates") or 0) for s in states)
    rows = dedupe_rows((r for s in states for r in read_spill(s)), self._keyfn(), self.p["keep"], stats)  # again, over the survivors
    w = TableWriter(self.p["format"])
    w.write_all(rows)                         # (error handling cut)
    return w.store(ctx, ctx.output_uri(parts.key, EXT[self.p["format"]]), duplicates=before + stats.get("rows", 0) - w.rows)
```

1. `partial` removes duplicates inside its slice first, so less data moves on. `dedupe_rows` does this in two passes with bounded memory. Pass 1 copies the rows to a local file and writes a 128-bit hash of each row's key, with its row number, into one of 32 bucket files. Each bucket then keeps one row number per hash (the first or the last, by `keep`). Pass 2 reads the copy and emits only the kept rows, in their original order.
2. `combine` reads all slice files in order and runs the same de-duplication again over the survivors. Because kept rows keep their positions, the result equals one pass over all items.
3. The count of removed rows is carried along as the `duplicates` field.

**In practice**
- Memory is small: it only holds hashes of the keys (split over 32 buckets), not the rows. Large inputs are fine.
- "First" and "last" refer to item key order, then row order. The output keeps the original order of the kept rows.
- Rows whose `by` fields are all empty are not duplicates of each other by default (like NULL in SQL). Set `keep_empty: false` to treat them as one value.
- Comparison is exact: `"A-1"` and `"a-1"` are different. Normalise the field first if you need a looser match.
- Hash collisions are possible in theory but negligible with 128 bits.

```yaml
steps:
  unique_orders:
    operator: dedupe_records
    inputs: [all_orders]
    params:
      by: [order_id]
      keep: last
```

### summarize_items: count the items and total their numbers
*Aggregate (parallel)* · `summarize_items/ops.py` (class `CountItems`)

Gives one small summary of a group of items: how many there are, and the sum of each numeric item field (such as `size` or `rows`).

**The code**
```python
class CountItems(Operator):
    shape = "aggregate"

    def partial(self, group, ctx):
        n, sums = 0, {}
        for it in group.items():              # only item handles: the files are never opened
            n += 1
            for k, v in {**(it.meta or {}), **(it.fields or {})}.items():
                if isinstance(v, (int, float)) and not isinstance(v, bool) and (not self.p["fields"] or k in self.p["fields"]) and k != "idx":
                    sums[k] = sums.get(k, 0) + v     # numeric fields only; bools and "idx" are not totals
        return {"n": n, "sums": sums}         # the state is a small JSON dict

    def combine(self, parts, ctx):
        n, sums = 0, {}
        for st in parts.states():
            n += st["n"]
            for k, v in st["sums"].items():
                sums[k] = sums.get(k, 0) + v
        return {"group": parts.value if parts.by else "all", "items": n, **{f"total_{k}": v for k, v in sorted(sums.items())}}
```

1. `partial` loops over the members of its slice. For each one it adds 1 to the count and adds every numeric value (from the item's `meta` and `fields`) to a running total.
2. `combine` adds the slice results together and returns a JSON object such as `{"group": "all", "items": 4200, "total_size": 91234567}`. Each total is named `total_<field>`.

**In practice**
- It never reads item files, so it is fast and uses almost no memory, even for millions of items.
- Without `group_by` the `group` value is `"all"`; with `group_by: kind` you get one summary per value, and `group` holds that value.
- `fields` limits which numbers are totalled. Leave it empty to total all of them (except `idx`, the position of a split child).
- Only numbers the platform keeps on the item count (item fields and meta set by earlier steps). A value that exists only inside a file is not seen: use `aggregate_records` for that.

```yaml
steps:
  stats:
    operator: summarize_items
    inputs: [chunks]
    group_by: doc
    params:
      fields: [chars]
```

### merge_json: collect the children into one JSON list
*Merge* · `merge_json/ops.py`

After a split step cut one parent into children and the children have been processed, this puts their results back into one JSON list, in their original order.

**The code**
```python
class MergeJson(Operator):
    shape = "merge"
    input_kind = "file"
    output_ext = ".json"

    def process(self, group, ctx):
        out = []
        for u in (group.meta or {}).get("members") or []:   # URIs of the children's outputs, in order
            if not u:
                continue
            raw = ctx.storage.read_bytes(u)
            try:
                out.append(json.loads(raw))                 # JSON stays JSON
            except ValueError:
                out.append(raw.decode("utf-8", "replace"))  # anything else becomes a string
        return out                                          # a list: stored as a .json file
```

1. The platform counts the children of a parent. When all of them have finished, it creates one work item for the parent. Its `meta["members"]` lists the stored output of each child, sorted by the child's position (`idx`), then by key.
2. `process` reads each file and returns the list. A list is stored as JSON.

**In practice**
- If any child failed for good, the merge does not run: it is marked `upstream_failed`, because a list with holes would be wrong.
- All children are read into memory and held in one list. Fine for the chunks of a document; not for millions of children (use an aggregate with `group_by` then).
- The order is the split order, not the order in which the children finished.
- A child with no file (empty URI) is left out.

```yaml
steps:
  chunks_back:
    operator: merge_json
    inputs: [score]
```

### merge_text: join the children into one text
*Merge* · `merge_text/ops.py`

Like `merge_json`, but joins the children as text, for example chunks into a document.

**The code**
```python
class MergeText(Operator):
    shape = "merge"
    output_ext = ".md"

    def __init__(self, **values):
        super().__init__(**values)
        self.output_ext = self.p["ext"] or ".md"       # the extension can be changed by a parameter

    def process(self, group, ctx):
        parts = [_member_text(ctx.storage.read_bytes(u), self.p["field"])
                 for u in (group.meta or {}).get("members") or [] if u]
        return self.p["separator"].join(parts)          # a string: stored as text
```

1. Same trigger as `merge_json`: once all children of a parent are done, `process` is called once for that parent.
2. Each child is turned into text: a JSON object gives its `field` (default `text`), other content is used as it is (the same `_member_text` helper as `concat_text`). The pieces are joined with `separator`.

**In practice**
- Use it to rebuild a document from its chunks: `md_chunker` (split), some map steps (for example `fix_ocr`), then `merge_text`. The chunks come back in their original order.
- All pieces are held in memory at once, so one parent must fit in memory.
- A failed child makes the merge `upstream_failed`, like `merge_json`.
- Difference with `concat_text`: `merge_text` works per parent and keeps the split order; `concat_text` works over a whole step or group, in key order.

```yaml
steps:
  document:
    operator: merge_text
    inputs: [fix]
    params:
      separator: "\n\n"
      ext: .md
```

### chunk_threshold: a quality limit from the chunk scores
*Aggregate (single call)* · `chunk_threshold/idfp_op_59e076c6e8ff/ops.py`

Looks at the scores of the chunks and gives a threshold: the average of the best few scores, optionally lowered by a factor. A later step can treat chunks well below it as weak.

**The code**
```python
class ChunkThreshold(Operator):
    shape = "aggregate"
    input_kind = "json"
    output_ext = ".json"
    params = {"field": param("score", ...), "top_n": param(2, ...), "factor": param(1.0, ...)}

    def process(self, group, ctx):
        field = self.p["field"]
        scores = []
        for it in group.items():
            value = (it.fields or {}).get(field)          # a small number is an item field: no file to read
            if value is None and it.uri:
                value = json.loads(ctx.storage.read_text(it.uri)).get(field)   # else read the chunk file
            if isinstance(value, (int, float)):
                scores.append(float(value))
        top_n = int(self.p["top_n"])
        top = sorted(scores, reverse=True)[:top_n] if top_n > 0 else scores   # the best N (0: all)
        threshold = round(sum(top) / len(top) * float(self.p["factor"]), 4) if top else None
        return {"group": group.value, "threshold": threshold, "top": top, "chunks": len(scores)}
```

1. It has no `partial` or `combine`, so the platform calls `process` once per group. With `group_by: doc` each document is one group, so each document gets its own threshold.
2. For each chunk it first looks for the score in the item's fields (small numbers returned by an earlier step, like the `score` of `chunk_score`, are kept as item fields). Only if it is not there does it open the chunk's file.
3. It keeps the top `top_n` scores, averages them, multiplies by `factor` and rounds to 4 decimals. The result is a small JSON object.

**In practice**
- The group runs as one task on one worker, not in slices. The scores are only numbers, so even large groups are fine, but it will not spread over many workers.
- Chunks without a numeric score are ignored. If no chunk has one, `threshold` is `null`.
- Why the best chunks: they show what "good" looks like for that document, so a bad document does not get an easy limit. Use `factor: 0.9` to allow a little less.
- Another step can read the result with a lookup: `when: score < lookup.threshold` compares each chunk with the threshold of its own document.

```yaml
steps:
  threshold:
    operator: chunk_threshold
    inputs: [score]
    group_by: doc
    params:
      top_n: 2
      factor: 0.9
```

## NeMo Curator text operators

The six `curator_text_*` operators are one package, `curator_text`. Unlike the other operators on this page they are
not in the platform's seed folder: an admin **imports** them from a NVIDIA NeMo Curator release (**Operators → Import
NeMo Curator**; see *Updating them* in [Standard operators](/docs/standard-operators)), and each import publishes a new
version of the package, numbered like the Curator release (a second import of the same release takes the next patch
number). The code here is that of version 1.5.1 (Curator 1.5.0, imported again with IDCP's updated filter operator).

The package has two kinds of code:

- **Curator's own filters and modifiers**, copied from the release into `curator_text/_curator/` (Apache 2.0, with
  NVIDIA's headers). The import only rewrites their imports and replaces Curator's logging library. Version 1.5.0
  has 35 filters and 9 modifiers; `_curator/catalog.json` lists them with their arguments and the libraries they need.
- **IDCP's operator files**: `filter.py`, `modify.py`, `add_id.py`, `split.py`, `join.py` and `exact_dedup.py`. They
  read and write tables like the table operators above (`iter_rows`, `TableWriter`), and call Curator's classes for
  the text work.

**How a filter or modifier is found by its name** (`_support.py`):
```python
def load_classes(package, modules, base):
    found, missing = {}, {}
    for m in modules:                                     # e.g. "filters.heuristic.string"
        try:
            module = importlib.import_module(f"{package}._curator.{m}")
        except Exception as e:                            # a library this module needs is not installed here
            missing[m] = f"{type(e).__name__}: {e}"
            continue
        for name, cls in vars(module).items():
            if inspect.isclass(cls) and issubclass(cls, base) and cls is not base and not inspect.isabstract(cls) ...:
                found.setdefault(name, cls)               # "WordCountFilter" -> the class
    return found, missing
```

Every module the import listed is imported on the worker, and every finished filter class (a subclass of Curator's
`DocumentFilter`) or modifier class (`DocumentModifier`) is kept under its class name. A module that cannot be
imported is remembered with its error. When a step names a class that is not loaded, `unavailable()` looks it up in
`catalog.json`: a known class whose module failed gives *cannot run on this worker (…). It needs: …*, any other name
*unknown filter "…". Available: …* with the list of names.

### curator_text_filter: keep or drop rows with Curator's filters
*Map* · `curator_text/filter.py`

**The code**
```python
FILTERS, _MISSING = load_classes(__package__, FILTER_MODULES, DocumentFilter)   # once, when the module loads

class CuratorFilter(Operator):
    input_kind = "file"

    def setup(self, ctx):                                 # once per worker
        self.filters = []
        for name, args in _specs(self.p["filters"]):      # "Name" or {"name": ..., "args": {...}}
            f = FILTERS[name](**_local_model(args, ctx))  # an idfp:// model_path is copied to the worker first
            if hasattr(f, "load_model"):
                f.load_model()                            # fastText filters load their model once
            self.filters.append((name, f))

    def process(self, item, ctx):
        annotate = self.p["mode"] == "annotate"
        scores_too = annotate or bool(self.p["add_scores"])
        counts = {"rows": 0, "dropped": 0, **{f"dropped_{name}": 0 for name, _ in self.filters}}

        def rows():
            for r in iter_rows(item, ctx):
                counts["rows"] += 1
                text = "" if r.get(field) is None else str(r.get(field))
                rejected_by = None
                for name, f in self.filters:
                    score = f.score_document(text)        # Curator: a number (or a list)
                    if scores_too:
                        r[f"{name}_score"] = _score(score)
                    if not f.keep_document(score):        # Curator: keep or not
                        rejected_by = rejected_by or name
                        if not annotate:
                            break                         # dropped: the later filters need not run
                if rejected_by:
                    counts["dropped"] += 1
                    counts[f"dropped_{rejected_by}"] += 1
                if annotate:
                    r["kept"] = rejected_by is None
                    r["rejected_by"] = rejected_by or ""
                    yield r
                elif rejected_by is None:
                    yield r

        w = TableWriter(fmt)
        w.write_all(rows())                               # (error handling cut: the temp file is discarded)
        return w.store(ctx, ctx.output_uri(item.key, EXT[fmt]), **counts)
```

**How it works**
1. `setup` turns the `filters` parameter into filter objects, once per worker: a name alone uses Curator's default
   arguments, `{"name": ..., "args": {...}}` passes the arguments to the class. A wrong name fails the step here,
   before any row is read.
2. A `model_path` that starts with `idfp://` (the fastText filters) is copied from IDCP storage to the worker's disk
   once (`$IDFP_CACHE_DIR/models`, by default `/tmp/idfp/models`), and the filter gets the local path.
3. For every row, each filter computes its score with `score_document` and decides with `keep_document`: exactly
   Curator's code. A missing text is scored as empty text; a value that is not text is turned into text first.
4. In `drop` mode the first filter that rejects a row ends its work: the row is left out and the later filters do not
   run. In `annotate` mode every filter runs on every row, every row is kept, and the row gets `<Filter>_score`,
   `kept` and `rejected_by` (the first filter that rejected it, or empty).
5. A score that is not a number (some filters give a list) is written as text, so every table format can hold it.
6. The counts become item fields: `rows`, `dropped` and `dropped_<Filter>` for each filter.

**In practice**
- `rows` here counts the rows **read**, not the rows written (the counts replace the writer's own `rows`). Rows kept
  = `rows` − `dropped`.
- Order the filters so that those that reject most come first: in `drop` mode they save the work of the others.
- `annotate` costs more, because every filter runs on every row; use it on a sample to choose the limits.
- Filter arguments are Curator's (`min_words`, `max_url_to_text_ratio`, …): the tables in Standard operators list
  them with their defaults.
- A filter whose module needs a missing library fails the step with *cannot run on this worker … It needs: …*. Two
  filters need files as well, and `setup` takes them from IDCP storage like the fastText models: a value
  `idfp://…` of `hf_model_name` (`TokenCountFilter`: a tokenizer folder) or `cache_dir` (`HistogramFilter`: a folder
  that holds `histograms/`) is copied once per machine (`local_model`), and the local folder is given to the filter.
  `setup` then loads the tokenizer (`load_tokenizer`, from the local folder only). Without the files the step stops
  at once with what to do, instead of trying to download them.

```yaml
steps:
  filter:
    operator: curator_text_filter
    inputs: [clean]
    params:
      filters:
        - {name: WordCountFilter, args: {min_words: 50}}
        - RepeatedLinesFilter
        - UrlsFilter
      mode: drop
```

### curator_text_modify: rewrite the text with Curator's modifiers
*Map* · `curator_text/modify.py`

**The code**
```python
class CuratorModify(Operator):
    def setup(self, ctx):
        known, missing = load_classes(__package__, MODIFIER_MODULES, DocumentModifier)
        self.modifiers = [(name, known[name](**args)) for name, args in _specs(self.p["modifiers"], known, missing)]

    def process(self, item, ctx):
        field = self.p["text_field"]
        out_field = self.p["output_field"] or field       # empty: replace the text
        counts = {"rows": 0, "changed": 0}

        def rows():
            for r in iter_rows(item, ctx):
                counts["rows"] += 1
                before = r.get(field)
                text = original = "" if before is None else str(before)
                for _, m in self.modifiers:
                    text = m.modify_document(text)        # each gets the result of the one before
                if text != original:
                    counts["changed"] += 1
                r[out_field] = text
                yield r
        ...                                               # written with TableWriter, like curator_text_filter
```

**How it works**
1. `setup` builds the modifier objects once per worker, from names or `{"name": ..., "args": {...}}`.
2. For every row, the text goes through the modifiers in order; each one's `modify_document` is Curator's code.
3. The result goes into `output_field`, or back into `text_field` when `output_field` is empty. Every other column
   stays as it was.
4. `changed` counts the rows whose text differs after all modifiers.

**In practice**
- With `output_field` set (e.g. `clean_text`), each row shows the text before and after: a good way to check what the
  modifiers do.
- A missing or null text becomes empty text in the output; a number in the text column comes out as text (`17` →
  `"17"`), because the result is always text.
- The order matters: each modifier works on the text the one before it produced.
- A `Slicer` whose marker text is not found makes the text empty (Curator's behaviour); check `changed` and the output.
- Memory stays small: rows are streamed, one at a time.

```yaml
steps:
  clean:
    operator: curator_text_modify
    inputs: [files]
    params:
      modifiers: [UnicodeReformatter, UrlRemover, NewlineNormalizer]
      output_field: clean_text
```

### curator_text_add_id: a stable ID for every row
*Map* · `curator_text/add_id.py`

**The code**
```python
class AddId(Operator):
    def process(self, item, ctx):
        f, pre = self.p["id_field"], self.p["prefix"]

        def rows():
            for n, r in enumerate(iter_rows(item, ctx)):  # n: the row's position in this item, from 0
                if self.p["overwrite"] or r.get(f) in (None, ""):
                    r[f] = f"{pre}{item.key}-{n}"         # e.g. web-2024/part_0001-17
                yield r

        return store(ctx, item.key, self.p["format"], rows())
```

**How it works**
Every row gets `<prefix><item key>-<row number>` in `id_field`. Without `overwrite`, a row that already has a
non-empty value there keeps it, and only the others get an ID. Nothing else changes. The item field is `rows`.

**In practice**
- The ID depends only on the item key and the row's position, so the same file read the same way gives the same IDs
  on every run, and the cache can reuse later steps.
- The ID changes when the key changes (another `prefix` on `list_files`, `strip_ext`), or when rows are added or
  removed **before** a row in its file: add IDs as early as possible, on the files as they arrive.
- The ID is text, also when the item key looks like a number.
- `curator_text_join` needs it: put `curator_text_add_id` before `curator_text_split`.

### curator_text_split: one row per part of a text
*Map* · `curator_text/split.py`

**The code**
```python
class Split(Operator):
    def process(self, item, ctx):
        sep, tf, sf = self.p["separator"], self.p["text_field"], self.p["segment_id_field"]
        counts = {"documents": 0, "segments": 0}

        def rows():
            for r in iter_rows(item, ctx):
                counts["documents"] += 1
                for i, part in enumerate(str(r.get(tf) or "").split(sep)):
                    counts["segments"] += 1
                    yield {**r, tf: part, sf: i}          # all other columns copied, the part numbered

        return store(ctx, item.key, self.p["format"], rows(), counts)
```

**How it works**
The text is cut with Python's `str.split` at every place where `separator` appears (plain text, not a pattern). Each
part becomes a row: a copy of the original row with the part as its text and its number (0, 1, 2, …) in
`segment_id_field`. The counts are read after all rows are written, so the item fields `documents` (rows read) and
`segments` (rows written; also `rows`) are complete.

**In practice**
- The default separator `\n\n` (a blank line) makes paragraphs. For text with one paragraph per line, use `"\n"`.
- Two separators in a row, or one at the end, give an empty part, which is still a row: drop such rows with a filter
  (for example `WordCountFilter` with a small `min_words`).
- A row without text gives one row with empty text.
- The output has many more rows than the input, each with all the other columns: large columns are copied into every
  part. Drop them first with `reshape_records` if they are not needed until later.
- Every part keeps the row's other columns, including its ID, which is how `curator_text_join` finds the parts of one
  document.

### curator_text_join: the parts back into one row
*Map* · `curator_text/join.py`

**The code**
```python
class Join(Operator):
    def process(self, item, ctx):
        did, tf, sf = self.p["document_id_field"], self.p["text_field"], self.p["segment_id_field"]
        docs = {}                                         # document id -> [(segment id, row)]
        for r in iter_rows(item, ctx):
            if r.get(did) is None or r.get(did) == "":
                docs[object()] = r                        # no document ID: passes through as its own row
            else:
                docs.setdefault(r.get(did), []).append((int(r.get(sf) or 0), r))

        def rows():
            for parts in docs.values():
                if isinstance(parts, dict):
                    yield parts
                    continue
                parts.sort(key=lambda p: p[0])            # in segment order
                first = {k: v for k, v in parts[0][1].items() if k != sf}
                first[tf] = self.p["separator"].join(str(p[1].get(tf) or "") for p in parts)
                yield first

        return store(ctx, item.key, self.p["format"], rows(), documents=len(docs))
```

**How it works**
1. All rows of the item are read into a dictionary first, grouped by `document_id_field`. This is the one
   `curator_text_*` operator that holds a whole item in memory.
2. For each document the parts are sorted by `segment_id_field`, and their texts are joined with `separator`. The
   other columns come from the part with the lowest number; the segment column is removed.
3. Documents come out in the order their first part appeared. Rows without a document ID come out unchanged, each as
   its own row.
4. The item field `documents` counts the rows written (documents plus rows without an ID).

**In practice**
- Parts dropped by a filter in between are simply missing; a document whose parts were all dropped disappears.
- One item must fit in memory.
- `curator_text_split` puts all parts of a document into the same item, and map steps in between keep it that way
  (one output per item), so their parts meet again here.
- A missing segment number counts as 0; one that cannot be read as a whole number (a text such as `"a"`) fails the
  item.
- IDs are compared exactly: the number `7` and the text `"7"` are two documents.
- Only parts within the same item are joined; parts of one document in two items stay two rows.

### curator_text_exact_dedup: remove identical texts across all items
*Aggregate (parallel)* · `curator_text/exact_dedup.py`

**The code**
```python
class ExactDedup(Operator):
    shape = "aggregate"

    def _rows(self, group, ctx):
        for it in group.items():
            for r in iter_rows(it, ctx):
                r["_hash"] = hashlib.md5(str(r.get(tf) or "").encode("utf-8")).hexdigest()   # the text's MD5
                yield r

    def partial(self, group, ctx):                        # one slice: remove copies inside it
        spill = RowSpill().write_all(dedupe_rows(self._rows(group, ctx), lambda r: r["_hash"], self.p["keep"], stats))
        return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT), duplicates=stats.get("rows", 0) - spill.rows)

    def combine(self, parts, ctx):                        # all slices: remove copies between them
        rows = dedupe_rows((r for s in states for r in read_spill(s)), lambda r: r["_hash"], self.p["keep"], stats)
        w = TableWriter(self.p["format"])
        w.write_all(r if keep_hash else {k: v for k, v in r.items() if k != "_hash"} for r in rows)
        return w.store(ctx, ..., duplicates=before + stats.get("rows", 0) - w.rows)
```

**How it works**
1. Every row gets the MD5 of its text in `_hash`. Two rows are copies when their hashes are equal, which means their
   texts are equal to the character.
2. It works like `dedupe_records` with `_hash` as the only `by` field: `partial` removes the copies inside its slice
   with `dedupe_rows` (bounded memory, spill files on local disk), `combine` runs the same over the survivors of all
   slices, in member order. The result equals one pass over all items.
3. `keep: first` keeps the first copy in item key order, `keep: last` the last. The kept rows stay in their order.
4. `_hash` is removed before writing, unless `add_hash` is on. The item field `duplicates` counts the removed rows.

**In practice**
- Any size works: only hashes are held in memory, and rows go through spill files.
- Rows whose text is missing or empty all have the same hash (that of empty text), so only one of them is kept.
- An input column named `_hash` is replaced by the new hash (and removed without `add_hash`).
- A space or a case difference makes two texts different: run `curator_text_modify` first.
- With **Group by** on the step, copies are only looked for within each group.

```yaml
steps:
  dedupe:
    operator: curator_text_exact_dedup
    inputs: [filter]
    params: {keep: first, add_hash: true, format: parquet}
```

## Documents: the PDF example operators

### pdf_tools: four small operators for a PDF flow
*Package* · `pdf_tools/ops.py`

One package holding four operators for the example OCR flow. They run in this order: `pdf_text` (map), `md_chunker` (split), `chunk_score` (map), `fix_ocr` (map). They are simple examples: each class handles one item (or one batch) and has no platform plumbing in it.

#### pdf_text: PDF to markdown
*Map* · class `PdfText`

**The code**
```python
class PdfText(Operator):
    input_kind = "file"
    output_ext = ".md"
    resources = {"num_cpus": 1}

    def setup(self, ctx):
        from pypdf import PdfReader             # loaded once per worker, not per item
        self.Reader = PdfReader

    def process(self, pdf, ctx):
        reader = self.Reader(io.BytesIO(pdf.read_bytes()))
        parts = []
        for i, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            parts.append((f"<!-- page {i} -->\n" if self.p["page_marker"] else "") + text)
        return "\n\n".join(parts) + "\n"        # a string: stored as a .md file
```

`setup` runs once per worker. `process` gets the PDF as a file handle, reads all its bytes (one PDF in memory), extracts the text of each page and joins the pages with blank lines. With `page_marker` (default true) each page starts with `<!-- page N -->`.

- It reads the text layer only. A scanned page that is just an image gives an empty page. For real OCR, replace `process` with an engine and give the step a GPU.
- It is deterministic: the same PDF gives the same text, so the cache is used on a re-run.
- A damaged PDF raises an error: that item fails (after the step's retries) while other items go on.

#### md_chunker: split markdown into chunks
*Split* · class `MdChunker`

**The code**
```python
class MdChunker(Operator):
    shape = "split"
    input_kind = "text"

    def process(self, md, ctx):
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", md) if p.strip()]   # cut at blank lines
        chunk = ""
        for p in paragraphs:
            if chunk and len(chunk) + len(p) + 2 > self.p["max_chars"]:           # would get too long
                yield {"text": chunk}                                              # emit one child item
                chunk = ""
            chunk = f"{chunk}\n\n{p}" if chunk else p
        if chunk:
            yield {"text": chunk}
```

`process` is a generator: every `yield` makes one child item. It adds paragraphs to the current chunk until the next one would pass `max_chars` (default 600), then starts a new chunk.

- A paragraph is never cut. A paragraph longer than `max_chars` becomes one long chunk.
- The platform gives each child its parent's key (as the field `doc`) and its position (`idx`). These let `group_by: doc` and the `merge_*` operators put the pieces back together.
- Every chunk is a separate small item, so a big document means many items. That is the point: the next steps run in parallel on the chunks.

#### chunk_score: score the OCR quality of a chunk
*Map, batch* · class `ChunkScore`

**The code**
```python
def _score(self, text: str) -> float:
    words = _WORD.findall(text)                  # letters and digits only
    if not words:
        return 0.0
    bad = 0
    for w in words:
        letters, digits = sum(c.isalpha() for c in w), sum(c.isdigit() for c in w)
        if letters and digits:                   # digits inside words: "c0ntract"
            bad += 1
        elif letters > 3 and not re.search(r"[aeiouyAEIOUY]", w):   # long word without a vowel
            bad += 1
        elif "rn" in w and w.lower().replace("rn", "m") in COMMON:  # "payrnent" for "payment"
            bad += 1
    bad += len(re.findall(r"\w-\n\w", text))     # word broken by a hyphen at a line end
    return round(max(0.0, 1.0 - 0.25 * bad - 2.0 * bad / len(words)), 3)

def process_batch(self, chunks, ctx):
    return [{**c, "score": self._score(c.get("text", ""))} for c in chunks]   # same length and order
```

Each suspicious word costs a fixed 0.25 plus its share of the chunk's words, so one error already puts the score below 0.75. A clean chunk scores 1.0 and a chunk without words 0.0. The method is `process_batch`: it gets the whole batch of chunks in one call and returns the same chunks with a `score` added. The platform keeps the small number `score` as an item field, so flows can write `when: score < 0.7`.

- It is a fast rule of thumb, not a language model: it only knows a short built-in word list (`COMMON`) for the `rn` check.
- It does not change the text, so it is cheap and deterministic.
- If one chunk makes the batch fail, the platform retries the chunks one by one, so only the bad one fails.

#### fix_ocr: correct typical OCR errors
*Map* · class `FixOcr`

**The code**
```python
FIXES = [(re.compile(r"(\w)-\n(\w)"), r"\1\2"), (re.compile(r"[ \t]{2,}"), " ")]   # join hyphenated words; squeeze spaces

def setup(self, ctx):
    self.words = COMMON | {str(w).lower() for w in self.p["dictionary"] or []}      # built-in plus your words

def _fix_word(self, w: str) -> str:
    if any(c.isalpha() for c in w) and any(c.isdigit() for c in w):
        w = w.replace("0", "o").replace("1", "l").replace("5", "s")                  # digits inside a word
    if "rn" in w and w.lower().replace("rn", "m") in self.words:
        w = w.replace("rn", "m")                                                     # only if the result is a known word
    return w

def process(self, chunk, ctx):
    text = chunk.get("text", "")
    for rx, rep in FIXES:
        text = rx.sub(rep, text)
    fixed = _WORD.sub(lambda m: self._fix_word(m.group(0)), text)
    changes = sum(1 for a, b in zip(_WORD.findall(chunk.get("text", "")), _WORD.findall(fixed)) if a != b)
    return {**chunk, "text": fixed, "corrected": True, "changes": changes}
```

`process` first applies the two text patterns, then fixes each word, then counts how many words differ from the original. It returns the chunk with the new `text`, `corrected: true` and `changes`.

- It is a stand-in for an LLM corrector. The rules are blunt: `0` to `o` also changes codes such as `A10B`.
- `rn` becomes `m` only when the result is a known word, so `dictionary` (extra words, compared in lower case) widens what it fixes.
- `changes` is only a hint: when the hyphen fix joins two words into one, the two word lists differ in length and the pairing shifts.
- Typical use: run it only on weak chunks, with `when: score < lookup.threshold` on the step. Skipped chunks pass through unchanged.

**A flow using all of them**
```yaml
steps:
  text:
    operator: pdf_text
    inputs: [pdfs]
  chunks:
    operator: md_chunker
    inputs: [text]
    params: {max_chars: 600}
  score:
    operator: chunk_score
    inputs: [chunks]
  threshold:
    operator: chunk_threshold
    inputs: [score]
    group_by: doc
  fix:
    operator: fix_ocr
    inputs: [score]
    lookup: threshold                    # match group: the threshold of the item's own document
    when: score < lookup.threshold
  document:
    operator: merge_text
    inputs: [fix]
```

## Models on GPUs: the text_models and topic_classify operators

One package, `text_models`, with three operators that run models (`text_models/ops.py`). They share two helpers from
IDCP's runtime, `idfp/models.py`, which every worker image has (the package `topic_classify`, at the end of this part,
uses the first):

**Where the model comes from: `local_model(ctx, ref)`**
```python
def local_model(ctx, ref):
    if not ref.startswith("idfp://"):
        return ref                                  # a folder on the workers, or a name the library downloads
    files = ctx.storage.find(ref.rstrip("/"))       # every file of the model folder in IDCP storage
    sig = sha256(sorted((f["rel"], f["fingerprint"]) for f in files))[:12]
    dest = os.path.join(ctx.model_cache, f"{name}-{sig}")
    if os.path.exists(os.path.join(dest, ".complete")):
        return dest                                 # this machine copied it before: no copy
    with open(dest + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)            # one copy per machine, even when 4 actors start at once
        ...copy each file into dest + ".part", write .complete, rename to dest, remove older copies...
    return dest
```

1. The folder's **signature** comes from its files' names and fingerprints (etags). Upload a changed model and the
   signature changes: the next step copies the new files; the old copy is removed.
2. The **lock** makes the actors of one machine wait for each other: the first copies, the others find `.complete`.
3. Files are copied in 8 MB pieces (`ctx.storage.open`), so a model of several GB needs no extra memory.

**Which device: `device(choice)`**: `auto` gives `cuda` when PyTorch sees a GPU, else `cpu`. Ray shows a task or
actor **only the GPUs it reserved** (`CUDA_VISIBLE_DEVICES`), so `cuda` is always *this step's* GPU. `cuda` without a
visible GPU stops with a message that the step needs *GPUs per task* 1.

### text_embed: a vector per row
*Map* · `text_models/ops.py` · 1 GPU

**The code**
```python
def setup(self, ctx):
    from sentence_transformers import SentenceTransformer
    self.device = device(self.p["device"])
    self.model = SentenceTransformer(local_model(ctx, self.p["model"]), device=self.device)
    self.dim = int(self.model.get_sentence_embedding_dimension() or 0)

def process(self, item, ctx):
    bs = max(1, int(self.p["batch_size"]))
    def rows():
        for chunk in self.chunks(item, ctx, bs * 8):           # rows streamed in lists of 8 GPU batches
            vectors = self.model.encode(self.texts(chunk), batch_size=bs,
                                        normalize_embeddings=bool(self.p["normalize"]), convert_to_numpy=True)
            for r, v in zip(chunk, vectors):
                yield {**r, self.p["output_field"]: [float(x) for x in v]}
    return self.emit(item, ctx, rows(), lambda: {"dim": self.dim, "device": self.device})
```

1. `setup` runs once per actor: the model is copied (first time on this machine), loaded and moved to the GPU. With
   strategy `ray_actors` that happens once per GPU for the whole step; with `ray_tasks` it would happen again for
   every batch, so always use actors.
2. `process` streams the item's rows (`iter_rows`: any table format, any size) in lists of `batch_size × 8` rows;
   `encode` sends them to the GPU `batch_size` texts at a time.
3. `texts` takes the `field` of each row: a missing value becomes `""`, a non-text value its JSON.
4. The vector is written as a plain list of numbers, so every format can hold it; Parquet stores it as a list
   column (compact), CSV as JSON text (`semantic_dedup` reads both).

**In practice**
- GPU memory: `batch_size` texts at once. Out of memory: lower it. Long texts are cut by the model (its
  `max_seq_length`), so very long documents lose their end: split them first.
- Speed comes from the GPU staying busy: one Parquet file per call (step **batch size** 1) with thousands of rows is
  better than many tiny files.

### text_classify: a label and a score per row
*Map* · `text_models/ops.py` · 1 GPU

**The code**
```python
def setup(self, ctx):
    path = local_model(ctx, self.p["model"])
    self.device = device(self.p["device"])
    self.tokenizer = AutoTokenizer.from_pretrained(path)
    dtype = torch.float16 if self.device.startswith("cuda") else torch.float32
    self.model = AutoModelForSequenceClassification.from_pretrained(path, torch_dtype=dtype).to(self.device).eval()
    self.labels = {int(k): str(v) for k, v in self.model.config.id2label.items()}
    self.regression = int(self.model.config.num_labels) == 1      # a score model: one output

def predict(self, texts):
    enc = self.tokenizer(texts, padding=True, truncation=True, max_length=self.p["max_length"], return_tensors="pt")
    with torch.inference_mode():
        logits = self.model(**{k: v.to(self.device) for k, v in enc.items()}).logits.float()
    if self.regression:
        return [(round(s), s, None) for s in logits[:, 0].tolist()]   # label = the score rounded
    probs = torch.softmax(logits, dim=-1)
    ...for each row: the best class's name, its probability, and {class: probability} of all classes...
```

1. Any Hugging Face *sequence-classification* model works: the model's own configuration says how many outputs it has
   and what they are called (`id2label`).
2. **Two kinds of model.** A model with one output gives a score (fineweb-edu-classifier: educational value 0 to 5):
   `score_field` gets the value, `label_field` the value rounded. A model with several outputs gives classes:
   `label_field` gets the most likely class, `score_field` its probability (softmax), `scores_field` all of them.
3. On a GPU the model runs in half precision (float16): twice the speed and half the memory, with scores that differ
   from full precision only in the third or fourth decimal.
4. `inference_mode` switches off everything needed only for training.

**In practice**
- Texts longer than `max_length` tokens are cut; the score then judges the beginning of the text.
- Rows are sent `batch_size` at a time and padded to the longest of them: rows of very different lengths waste some
  GPU time, which is fine at these sizes.

### semantic_dedup: remove near-duplicates
*Aggregate* · `text_models/ops.py` · 1 GPU

**The code**
```python
def partial(self, group, ctx):                       # each slice: gather its rows, in item order
    spill = RowSpill()
    for it in group.items():
        spill.write_all(iter_rows(it, ctx))
    return spill.store(ctx, ctx.output_uri(group.key, SPILL_EXT))

def combine(self, parts, ctx):
    states = list(parts.states())
    vecs = [_vector(get_path(r, field)) for s in states for r in read_spill(s)]   # pass 1: vectors only
    matrix = np.zeros((n, dim), np.float32) ...                                      # one row per table row
    dup, best = _near_duplicates(matrix, has, threshold, block_rows, device)
    ...pass 2: read the rows again; skip (drop) or mark the duplicates; write the table...

def _near_duplicates(matrix, has, threshold, block, dev):
    v = normalize(torch.from_numpy(matrix)).to(dev)          # cosine similarity = dot product
    kept = torch.zeros(n, dtype=torch.bool, device=dev)
    for start in range(0, n, block):                         # blocks of rows, in order
        x = v[start:stop]
        top = max over earlier columns c (in pieces of 65,536): (x @ v[c:ce].T) with non-kept columns at -inf
        inner = (x @ x.T)                                    # the block against itself
        for i in range(stop - start):                        # in order: kept depends on the rows before
            sim = max(top[i], inner[i, :i][keep_here[:i]].max())
            if sim >= threshold: dup[start + i] = True
            else:                keep_here[i] = True
        kept[start:stop] = keep_here
```

1. Near-duplicates need **every** row compared with every earlier one, so the slices (`partial`) only collect the
   rows; the comparison happens once, in `combine`.
2. Pass 1 keeps only the vectors in memory, not the rows (a row may be large; a vector is `dim` × 4 bytes). Pass 2
   streams the rows again from the slice files.
3. The comparison is a matrix product on the GPU, block by block (`block_rows`), and in column pieces, so memory stays
   at block × 65,536 similarities however many rows there are.
4. **Greedy and in order**: a row is a duplicate only of a row that was **kept**. In a chain A ≈ B ≈ C where A and C
   are not similar, B is dropped (similar to A) and C stays (it is compared with A and with the kept rows only). So
   each kept row is the first of its group, and two kept rows are never similar beyond the threshold.
5. Similarities are computed in float32, also on the GPU, so `threshold: 1.0` finds identical vectors reliably.

**In practice**
- With `action: mark`, nothing is removed: look at `similarity` on a sample to choose the threshold, then switch to
  `drop`.
- Rows without a vector (missing, wrong type) are always kept and counted in `without_vector`.
- Vectors from different models cannot be compared: the step stops when their lengths differ.

```yaml
steps:
  embed:
    operator: text_embed
    inputs: [docs]
    strategy: ray_actors
    replicas: 4
    batch_size: 1
  dedup:
    operator: semantic_dedup
    inputs: [embed]
    params: {threshold: 0.95, action: mark}
```

### topic_tasks and topic_classify: topics for web text on GPUs
*Source + Map, batch* · `topic_classify/ops.py` (and `data.py`, `producer.py`, `worker.py`, `model.py`) · 1 GPU per actor

One package, `topic_classify`, that **is** the topic_classify program: a stand-alone program made to classify very
large amounts of web text with the model WebOrganizer/TopicClassifier-NoURL (24 topics) on many GPUs. In the program,
`make_tasks.py` cuts the files into tasks and fills a Redis queue, and one GPU worker per GPU takes tasks from it. In
IDCP, `topic_tasks` makes the tasks (one item each), and `topic_classify` runs the program's GPU worker inside a Ray
actor with one GPU. The files `data.py`, `producer.py`, `worker.py`, `model.py` and `metrics.py` are the program's own
code; the places IDCP changed are marked `IDCP:` in them. The parameters, the result columns and how to size a run are
in [Standard operators](/docs/standard-operators), *topic_tasks and topic_classify*; how to use them, in [Topic classify](/docs/topic-classify).

#### topic_tasks: cut the files into tasks

**The code**
```python
def file_tasks(root, path, target_rows, storage=None, uri=None, size=None):   # data.py: one file -> its tasks
    base = strip_ext(rel)
    if detect_format(path) == "parquet":
        with storage.open(uri, "rb", block_size=256 * 1024) as fh:     # the footer only
            md = pq.ParquetFile(fh).metadata
        tasks, start, rows, offset = [], 0, 0, 0
        for i in range(md.num_row_groups):
            rows += md.row_group(i).num_rows
            if rows >= target_rows or i == md.num_row_groups - 1:       # enough rows, or the last row group
                tasks.append(dict(id=f"{rel}:{start}-{i + 1}", path=rel, fmt="parquet", rg=[start, i + 1],
                                  row_offset=offset, rows=rows, out=f"{base}/rg{start:05d}-{i + 1:05d}.parquet", uri=uri))
                offset += rows
                start, rows = i + 1, 0
        return tasks
    return [dict(id=rel, path=rel, fmt="jsonl", rg=None, row_offset=0, rows=-1, out=f"{base}.parquet", uri=uri, ...)]

class TopicTasks(SourceOperator):
    def list(self, partition, ctx):
        files = ctx.storage.find(root, self.p["include"], self.p["exclude"] or None)
        target = max(1, int(self.p["target_rows"]))
        with ThreadPoolExecutor(max(1, int(self.p["threads"]))) as pool:     # footers read in parallel
            listed = list(pool.map(tasks, files))
        for f, ts in listed:
            for t in ts:
                yield NewItem(key=strip_ext(t["out"]), uri=f["uri"], meta={"task": t},
                              fingerprint=_id(f.get("fingerprint"), t["id"], target), fields={"rows": t["rows"]})
```

1. `find` lists the files below `backend`/`prefix` that match `include` and not `exclude`. Up to `threads` files at a
   time, `file_tasks` opens a file and reads only its footer (`ParquetFile(...).metadata`), which says how many rows
   each row group has.
2. It adds row groups to the current task until the task has `target_rows` rows or more, then starts a new task. So a
   task is always whole row groups, and `row_offset` remembers where its first row is in the file.
3. Anything that is not `.parquet` is treated as JSON Lines, one task for the whole file, with `rows: -1` (unknown).
4. Each task becomes a `NewItem`. Its `uri` is the source file itself: nothing is copied. The task description rides
   along in `meta`, and the fingerprint is a hash of the file's fingerprint, the task and `target_rows`.

**In practice**
- Listing is fast: it costs one footer read per file, not the data.
- The fingerprint makes the cache work per task: an unchanged file with the same `target_rows` gives the same tasks
  with the same fingerprints, so `topic_classify` reuses their results.
- The columns are not looked at here. A file without the text column is listed like any other and fails later, in
  `topic_classify` (see below).
- There is no `partitions()`, so the whole listing is one task.

#### topic_classify: one GPU actor runs the program's worker

**The code**
```python
class TopicClassify(Operator):
    input_kind = "file"
    output_ext = ".parquet"
    resources = {"num_gpus": 1, "num_cpus": 16}

    def setup(self, ctx):                                       # once per actor
        args = parse_args(["--queue", "idcp", "--output", "idcp"])   # the program's options, with its defaults
        for k, v in self.p.items():
            setattr(args, k, v)                                 # ... replaced by the step's parameters
        args.model = local_model(ctx, self.p["model"])          # the model folder, copied once per machine
        self._done = {}
        self.engine = GpuWorker(args, ctx.storage.backends, self._upload, log=ctx.log.info)

    def _upload(self, task, path):                              # the writer calls this for each finished file
        rows = pq.ParquetFile(path).metadata.num_rows
        uri = ctx.output_uri(strip_ext(task["out"]), ".parquet")    # <step folder>/<file>/rgAAAAA-BBBBB.parquet
        return Written(uri=uri, sha=ctx.storage.write_file_atomic(uri, path), fields={"rows": rows})

    def process_batch(self, items, ctx):                        # the step's batch size of tasks
        tasks = [it.meta["task"] for it in items]
        todo = [t for t in tasks if t["id"] not in self._done]
        for t, r in zip(todo, self.engine.run(todo)):           # wait until every task is written or failed
            self._done[t["id"]] = r
        results = [self._done[t["id"]] for t in tasks]
        bad = [r for r in results if isinstance(r, BaseException)]
        if bad and len(items) > 1:
            raise bad[0]                                        # the platform asks again item by item
        for t in tasks:
            self._done.pop(t["id"], None)
        if bad:
            raise bad[0]
        return results
```

`GpuWorker` (`worker.py`) is the program's `main()` turned into an object that lives as long as the actor. When it
starts, it:

1. starts `tok_workers` **tokenizer processes** (`producer.tokenizer_main`), each with its own copy of the tokenizer;
2. loads the model onto the actor's GPU (`model.load_model`: bfloat16, xformers unpadding when xformers can be
   imported and `no_mem_eff` is off);
3. starts four threads: one that notes which tokenizer process took which task, a **pin** thread that moves the
   tokenized batches into pinned memory (fast to copy to the GPU), the **GPU loop**, and a **writer**.

`run(tasks)` puts the tasks into the actor's own queue (`taskqueue.LocalTaskQueue`, in place of Redis) and waits
until each one is written or has failed.

**A tokenizer process** (`producer.py`, shortened):
```python
while True:
    task = queue.claim(worker)                                  # the next task from the actor's queue
    tbl = read_task(task, columns, None, storage)               # only text_col + keep_cols, only the task's row groups
    if text_col not in tbl.column_names:
        raise KeyError(f"text column {text_col!r} not in {tbl.column_names}")
    text = tbl.column(text_col)
    for start in range(0, tbl.num_rows, pool):                  # pool_size texts at a time
        texts = [t[:max_chars] if t else "" for t in text.slice(start, pool).to_pylist()]   # max_len * chars_per_token
        encs = backend.encode_batch(texts)                      # Rust tokenizer, tok_threads threads
        lens = np.fromiter((len(e.ids) for e in encs), dtype=np.int32, count=len(encs))
        for idx, lp in make_batches(lens, token_budget, max_bs, attn_budget):
            ...out_q.put(("batch", tid, row numbers, token ids, lengths))
    out_q.put(("end", task, number of batches, the keep_cols columns, number of rows))

def make_batches(lens, token_budget, max_bs, attn_budget, pad_multiple=8):
    order = np.argsort(-lens, kind="stable")                    # longest first
    while i < n:
        lp = _round_up(int(lens[order[i]]), pad_multiple)       # the batch's length: its longest text
        bs = max(1, token_budget // lp)                         # as many texts as fit in token_budget
        if attn_budget:
            bs = min(bs, max(1, attn_budget // (lp * lp)))      # only without xformers
        bs = min(bs, max_bs, n - i)
        yield order[i : i + bs], lp
```

- Each process takes **one whole task** and reads only the text column and the kept columns of the task's row groups.
- Texts are cut to `max_len × chars_per_token` characters before tokenizing (cheap), then the tokenizer cuts them to
  `max_len` tokens.
- Sorting by length means a batch holds texts of about the same length, so little is padding. Long texts give small
  batches and short texts large ones, always about `token_budget` tokens.
- Each batch carries the row numbers of its texts, so the order can be restored later.
- If anything fails (a missing column, a damaged file), the process reports the task as failed and takes the next one.
  A process that dies is started again by the pin thread, and its task fails.

**The GPU loop** (`worker.py`, shortened):
```python
with torch.inference_mode():
    while True:
        msg = tq.get(...)                                       # the next pinned batch
        ids = ids_cpu.to(dev, non_blocking=True).long()
        mask = (arange_cache[:seq][None, :] < lens[:, None]).to(torch.long)
        probs = torch.softmax(model(input_ids=ids, attention_mask=mask).logits.float(), dim=-1)
        out = torch.empty(probs.shape, dtype=torch.float32, pin_memory=True)
        out.copy_(probs, non_blocking=True)                     # copied back while the next batch runs
        if prev is not None:
            finalize(prev)                                      # the batch before: its results into its task
        prev = (tid, rows, out, ev, msg)
```

The loop never waits for a copy: it starts the next batch first and collects the previous batch's results after.
When the last batch of a task is in (`"end"` says how many to expect), the task goes to the **writer**:

```python
def write_output(path, st, labels, save_probs):
    probs = np.zeros((n, c), dtype=np.float32)
    for rows, p in st.parts:
        probs[rows] = p                                         # each batch's results back at their row numbers
    top2 = np.argsort(-probs, axis=1)[:, :2]
    cols = {name: st.meta.column(name) for name in st.meta.column_names}     # the keep_cols columns
    cols["row_idx"] = pa.array(np.arange(n, dtype=np.int64) + int(st.task.get("row_offset", 0)))
    cols["topic_id"], cols["topic"], cols["topic_prob"] = ..., ..., probs[ar, top2[:, 0]]
    cols["topic2_id"], cols["topic2_prob"] = ..., probs[ar, top2[:, 1]]
    pq.write_table(pa.table(cols), tmp, compression="zstd", row_group_size=1 << 20)
```

The writer puts every batch's probabilities back at its rows, takes the two most likely topics per row, adds
`row_idx` (the row's number in the source file: the task's `row_offset` plus its place in the task) and writes one
Parquet file in a temporary folder. `_upload` then stores it in the step's folder with `write_file_atomic` (a reader
never sees half a file) and gives back a `Written` with the field `rows`.

**Where the data comes from / goes**
- The tasks' files are read by the tokenizer processes through IDCP storage (`Storage(cfg["storage"])`, the same
  backends as the step), so any backend works.
- The model folder comes from `idfp.models.local_model`: a copy built into the image (`/opt/idcp-models/<name>`) when
  it matches the files in storage, else one copy per machine in the model cache (`~/.cache/idfp/models`, or
  `IDFP_MODEL_CACHE`), made by the first actor while the others on that machine wait. `model.py` loads it with
  `local_files_only=True` and `trust_remote_code=True`: the model's code is the `modeling.py` in that folder, and
  nothing is downloaded.
- Results go to the step's folder: its output folder when the flow sets one, else the run's work area.

**In practice**
- **A failed task fails only its item.** `run` returns an exception for that task and the written results for the
  others. With more than one item, `process_batch` raises, and the platform calls it again one item at a time: the
  written tasks come from `_done` and are not classified again; the failed task gives its error again, and its item
  fails (and is retried like any failed item).
- **A file without the text column** fails every one of its tasks with *KeyError: text column 'text' not in [...]*.
  Choose the files with `include`/`exclude` on `topic_tasks`, or set `text_col` to the real column name.
- **The batch size matters.** `run` waits for all tasks of a call, and each tokenizer process takes one task, so with
  a batch size below `tok_workers` some processes have nothing to do. The log's `gpu_busy` (every `log_every`
  seconds) shows whether the GPU waits for them.
- **A GPU is needed**: `GpuWorker` always uses `cuda` device 0, the GPU Ray gave the actor.
- **transformers 5**: `model.restore_buffers` rebuilds the rotary position tables and position numbers that
  transformers 5 leaves empty when it loads this model's code, exactly as transformers 4 builds them; under
  transformers 4 it does nothing.

```yaml
steps:
  tasks:
    operator: topic_tasks
    params: {backend: cold, prefix: nemotron, target_rows: 100000}
  topics:
    operator: topic_classify
    inputs: [tasks]
    strategy: ray_actors
    replicas: 4
    batch_size: 6                 # at least tok_workers (6): every tokenizer process gets a task
    resources: {num_gpus: 1, num_cpus: 16}
    params: {max_len: 512, keep_cols: id}
    output: {backend: cold, path: tables/topics}
```

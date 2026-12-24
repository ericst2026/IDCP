# 标准算子：它们如何工作
<!-- translation: source=e12db5f226528808 machine -->

此页面展示了IDCP随附的每个标准算子：其Python代码、每个部分的作用、数据来源或去向，以及在使用时的含义。它适用于希望确切了解某一步骤作用的工程师，或编写自己算子并需要工作示例的开发者。每个算子的参数以及何时使用它们，请参阅[标准算子](/docs/standard-operators)；有关如何编写算子的通用信息，请参阅[编写算子](/docs/writing-operators)。

每个算子的完整代码也包含在IDCP中：在**算子**下打开它；其页面会在声明旁边显示代码，每个包文件对应一个按钮。此处的代码是平台随附版本的代码；管理员可能已发布更新的版本。

## 在阅读前：平台如何调用算子

每个算子都是一个Python类。平台从服务器不会直接调用它：Ray工作节点会加载该类并调用其方法，步骤的**形状**决定了调用哪些方法：

| 形状 | 工作节点调用 | 获取 | 返回 |
|---|---|---|---|
| **source** | `partitions(ctx)`一次，然后每个分区调用`list(partition, ctx)`，并行执行 | 无 | 运行的项（`NewItem`） |
| **map** | 每个项调用`process(value, ctx)`，或每个批次调用`process_batch(values, ctx)` | 一个项的输入 | 一个输出 |
| **split** | `process(value, ctx)`，该方法会生成值 | 一个项 | 每个生成值对应一个子项 |
| **merge** | `process(group, ctx)` | 一个父节点的子项 | 一个输出 |
| **aggregate** | `process(group, ctx)`，或每个切片调用`partial(group, ctx)` + `combine(parts, ctx)` | 所有项，或一个`group_by`组 | 一个输出 |
| **sink** | `process(value, ctx)` | 一个项 | 一个小型的接收确认，表示写入运行外部的数据 |

如果类有`setup(ctx)`方法，它会在任何项处理前为每个工作节点运行一次。`self.p`保存步骤的参数（已填充的声明默认值）。`ctx`提供对运行的访问：存储、数据源、服务器（`ctx.api`）、日志记录。平台将每个输出写入运行的工作存储并保留其哈希（指纹）：后续运行会将其与之比较以决定可以重用什么。更多细节请参阅[编写算子](/docs/writing-operators)，*编写哪些方法*。

## 数据源

### asset_items: 读取一个导出数据集的项
*数据源* · `asset_items/ops.py`

读取**另一个流程导出的数据集的项**，以便一个流程能够继续另一个流程的结果。它不会从存储中读取文件：它会向服务器请求数据集版本的项。

**代码**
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

1. `partitions()` 只请求一个项目以了解总数，并将列表分页：每个数字表示一页的起始位置。驱动程序可以同时在多个工作节点上列出这些页。
2. `list(skip)` 请求一页数据，并将每个导出的项目转换为该运行中的一个项目。

**数据来源**。`ctx.api.asset_items(...)` 会调用服务器的 `GET /internal/assets/<name>/versions/<version>/items` 接口（`server/src/services/runs.js` 中的 `assetItems`）：

1. 它会找到数据集的版本（`latest` 表示最新的版本号）。数据集版本记录了该数据集是由哪个运行和哪个步骤生成的；
2. 它会从账本中返回该步骤完成的项目，按键排序，每次返回一页数据（`skip`, `limit`），不包含聚合步骤的中间切片；
3. 它会记录血缘关系：“该运行和步骤读取了数据集 D，版本 N”（`latest` 会保存为实际的版本号），并在血缘页面中展示。

**实际应用**
- **无复制。** 项目指向生产运行的输出文件；下一步从生产运行的工作存储中读取这些文件。不要删除仍在被读取的运行。
- **缓存跨流程有效。** 指纹是生产者的输出哈希：当生产者为某个键的输出未发生变化时，`asset_items` 之后的步骤会重用之前的结果。
- **`latest` 或一个数字。** `latest` 会跟踪每次运行中的最新导出；一个固定的数字（`version: 3`）可以确保结果完全可重复。
- **字段继承：** 在读取流程中使用的条件和 `group_by` 可以使用生产者设置的字段。
- 示例：流程 A 将其步骤 `chunks` 导出为数据集 `doc-chunks`；流程 B 从该数据集开始（可以在 `doc-chunks` 上设置传感器以每次 A 导出新版本时启动流程 B）：
  ```yaml
  steps:
    chunks:
      operator: asset_items
      params: { asset: doc-chunks, version: latest }
    score:
      operator: my_scorer
      inputs: [chunks]
  ```

### list_files: 列出存储文件夹中的文件
*来源* · `list_files/ops.py`

遍历存储后端（冷、温、热等）中的任意深度文件夹，每个文件生成一个条目。不会读取任何内容：条目仅指向文件。

**代码**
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

### datasource_files: 在文件数据源中列出文件
*来源* · `datasource_files/ops.py`

与 `list_files` 的思路相同，但文件存储在已注册的数据源（如 S3、SFTP、SMB、WebDAV 等）中，而不是存储后端。每个文件一项，由工作节点后续读取。

**代码**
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

没有 `partitions()`，因此整个列表是一个任务。`ctx.datasource(name)` 返回连接器对象；连接器会列出文件，并为每个文件提供相对路径、大小和指纹。算子将每个文件转换为一个项，其 `uri` 是通过 `connectors.part_uri` 构建的 `ds://` 地址：数据源名称加上文件路径。

**数据来源与去向**
`ctx.datasource()`（在 `idfp/runtime/host.py` 中）会检查名称是否被允许，从运行上下文中查找数据源的设置（在运行开始时从服务器加载，包括密钥），并使用 `connectors.connect()`（在 `idfp/connectors/` 中）打开连接器。连接按进程缓存。允许的含义是：名称在步骤的 `params.datasource` 中列出，或在 `uses` 中列出；否则会引发 `PermissionError`。当后续步骤打开此类项时，`connectors.read_uri()` 会按需从数据源读取字节。项的注册方式与 `list_files` 相同。

**实际应用**
- 列出文件时不会下载文件，只有在后续步骤读取时才会下载。
- 指纹来自连接器（例如 ETag），因此未更改的文件会被缓存跳过。
- 凭证永远不会出现在流程中：流程只需命名数据源，平台会提供密钥。
- 如果数据源不是文件源，连接器的 `list_files` 会失败；使用 `datasource_read` 来处理表。

```yaml
steps:
  remote:
    operator: datasource_files
    params: { datasource: partner-sftp, path: incoming/, include: ["**/*.csv"] }
```

### datasource_read: 从数据源读取行
*来源* · `datasource_read/ops.py`

读取表、集合、索引、队列或API。每个项代表数据的一个分区（一行行的页面、一个键范围、一个Parquet行组、一个主题偏移范围）。行不会被复制到该项中。

**代码**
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

有两种方式来读取数据，从连接器的 `capabilities` 中选择。

1. 记录源（数据库、文件作为表等）：算子会向连接器请求 `partitions(spec)`。一个分区只是一个读取的小描述，例如对于 MongoDB 是 `{"q": {...}, "skip": 5000, "lim": 5000}`（查询和一页数据）。它通过 `connectors.part_uri` 成为项的 `uri`。行数据会在处理该项的工作者中读取（`connectors.read_uri()` 调用连接器的 `read(part)`）。
2. 流源（队列、API）：由于无法再次获取行数据，算子会立即读取每一页，将其写入运行的工作文件夹下的 `page-000000.jsonl` 文件（`ctx.run_root/<step>/_pages`），并生成一个指向该文件的项。

项的键来自 `_key`：文件名（加上 `/rg-0003` 表示 Parquet 行组），`p000/000000000010` 表示主题分区和偏移量，否则为 `part-000000`。

**数据来源 / 去向**
查询在连接器中运行（`idfp/connectors/`），针对真实系统，使用数据源存储的设置。对于增量读取，`server/src/services/runs.js` 会将最后的水位线存入步骤的 `_since` 参数（`flow.watermarks[step]`）。首次运行或步骤在运行的 `refresh` 列表中时，该参数为 `null`。每个项都携带 `meta.wm`。当一个真实运行（非示例或草稿）完成时，服务器会将最高的 `wm` 作为流程的新水位线。这就是为什么下一次运行只会读取较新的行。

**实际应用**
- 使用 `watermark_field`（或队列的 `incremental: true`）时，运行只会读取新数据。如果没有新数据，该步骤没有项，运行会直接继续。
- 指纹：对于具有稳定分区的连接器，指纹是分区描述本身，因此未改变的范围可以被缓存重用。否则，指纹是 `<run id>:<number>`，这意味着每次运行的项都是新的。
- `page_size` 是每个项的行数。较小的页面可以提供更多的并行工作和更多的项。
- 流页面在列出时会被写入存储，因此非常大的 API 读取操作会占用磁盘空间。
- 文件数据源会返回上面的错误文本；使用 `datasource_files` 或设置 `format` 来读取文件作为表。

```yaml
steps:
  orders:
    operator: datasource_read
    params: { datasource: orders-db, target: orders, watermark_field: updated_at, page_size: 5000 }
```

## 输出：在运行之外写入

### datasource_write：将行写入数据源
*Sink* · `datasource_write/ops.py`

接收每个输入文件中的行，并将这些行写入数据源：一个表、集合、索引、向量存储、主题或文件夹。它是一个输出节点，因此不会向流程中添加新的数据；其输出是一个小的收据。

**代码**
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

### datasource_upload: 将文件上传到文件数据源
*Sink* · `datasource_upload/ops.py`

将每个输入文件作为整个文件复制到文件数据源（S3、SFTP、SMB、WebDAV 等），而不是按行处理。

**代码**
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

目标路径为 `<path>/<run id>/<key><ext>`，如果 `run_folder` 为 false，则不包含运行文件夹。扩展名来自 `ext`，否则来自输入文件的地址，否则来自其元数据。`Written` 告诉平台该算子自行存储了输出：该条目结果是新的 `ds://` 地址和字节的 SHA-256 值。

**数据来源与去向**
`write_bytes` 由连接器（`idfp/connectors/`）实现，并通过其协议将文件发送到远程系统。运行的账本会将 `ds://` 地址记录为条目的输出。

**实际应用**
- 与 `publish_files` 不同，该文件会被完全读入内存（`read_bytes`）。不要用于非常大的文件。
- 当 `run_folder: true` 时，每次运行都会创建一个新的文件夹，因此旧的结果会被保留。当 `false` 时，相同的键会覆盖之前的文件。
- 它始终运行（`deterministic = False`）；即使输入未发生变化，也会重新上传。
- 输入必须是文件；如需处理行数据，请使用 `datasource_write`。

```yaml
steps:
  send:
    operator: datasource_upload
    params: { datasource: partner-sftp, path: outgoing/, run_folder: false }
    uses: [partner-sftp]
```

### publish_files: 将文件发布到版本化文件夹中
*Sink* · `publish_files/ops.py`

将每个输入文件复制到存储后端（默认为热层）的 `<backend>/<path>/<run id>/` 中：以 `<key><ext>` 的形式（`layout: tree`，默认值）或使用 `/` 替换为 `-` 的形式（`layout: flat`，所有文件存放在一个文件夹中）。每个运行都会获得自己的文件夹。

**代码**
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

目标地址由后端、路径、运行 ID 和项的键构建而成。使用 `tree` 时，保留键的文件夹结构（来自 `list_files`，或 `<file>/<piece>` 来自 `split_parquet`）；使用 `flat` 时，键变为一个文件名，因此所有文件都存放在运行的文件夹中：同一张表的各个部分放在同一个文件夹中。`ctx.storage.copy()` 会采取最快的方式进行复制：在同一个磁盘的文件夹存储中使用 **硬链接**（同一数据的另一个名称：瞬时，不占用额外空间；IDCP 永远不会就地修改文件，因此这是安全的），在同一个 S3 服务器上使用 **服务器端复制**（由服务器进行复制，数据不会经过工作节点），否则它会以块为单位读取源数据，并以临时名称或分段上传的方式写入目标，因此读者永远不会看到文件的一半。它返回 SHA-256 哈希值，或者对于链接或服务器端复制，返回源内容的 ID（`link:…`，`s3copy:…`）。`Written` 会将该目标设为项的输出。

**数据的来源与去向**
仅涉及存储层（`idfp/storage.py`）：源和目标可以位于不同的后端。操作符不会调用服务器。服务器会像处理任何步骤一样记录输出地址，这就是已发布文件如何显示为流程结果的方式。

**实际应用**
- 复制是流式传输的，因此文件大小无关紧要。
- 每个运行都会创建一个新的 `<run id>` 文件夹，因此早期结果仍然可用；您可以选择消费者读取哪个版本。
- `deterministic` 保持默认值（`True`），因此缓存生效：未更改的输入会重用之前的接收记录，该记录指向早期运行的文件夹，不会再次复制。
- 默认后端是 `hot`；如需其他后端，请设置 `backend`。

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

## 文件和网络

### 阶段：将文件复制到运行的工作区
*映射* · `stage/ops.py`

将每个输入文件从其所在位置（通常是冷存储）复制到运行的热工作区。键和扩展名保持不变。

**代码**
```python
class Stage(Operator):
    input_kind = "file"
    output_ext = "same"

    def process(self, item, ctx):
        uri = ctx.output_uri(item.key, (item.meta or {}).get("ext") or uri_ext(item.uri) or ".bin")
        return Written(uri=uri, sha=ctx.storage.copy(item.uri, uri))
```

`ctx.output_uri(key, ext)` 会生成 `<step folder>/<key><ext>`（`ctx.step_dir` 是当流程设置了时的步骤输出文件夹 `<backend>:<path>/<run id>`，否则是 `<run_root>/<step id>`），例如 `idfp://warm/runs/<run id>/stage/a/b.pdf`。该文件通过 `ctx.storage.copy()` 流式传输到该位置，该项的输出地址变为该新地址。如果元数据或文件地址没有扩展名，则使用 `.bin`。

**实际应用**
- 当后续步骤需要快速本地副本（暖存储）时，或当源文件可能在运行过程中发生变化或消失时使用。
- 不使用 `stage` 时，后续步骤会直接读取原始文件。大多数流程不需要使用它。
- 成本是每个文件的一次完整复制。由于是流式传输，内存不会受到文件大小的影响。
- 输出保持相同的键，因此下游的所有内容仍然镜像输入文件夹树。

```yaml
steps:
  files:
    operator: list_files
    params: { backend: cold, prefix: scans/ }
  local:
    operator: stage
    inputs: [files]
```

### 文件信息：描述每个文件
*映射* · `file_info/ops.py`

对于每个输入文件，写入一个包含其大小、SHA-256校验和、类型和行数的JSON文档。Parquet文件还会包含表的摘要信息。当设置 `records: true` 时，还会列出每条记录。

**代码**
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

文件一次性读取，每次读取 1 MB 的块，同时收集哈希值、大小、换行数以及“是否包含零字节”的标志。类型首先由文件的前几个字节（魔数）确定，然后由文件名确定。对于 Parquet 文件，仅读取文件的页脚（`pyarrow.parquet.ParquetFile(...).metadata`），因此数据本身不会被加载。

如果没有 `records`，返回的字典将被平台写入为 `<key>.json`。如果设置 `records: true`，算子会在本地临时文件中构建 JSON（因此可以处理任意大小的表），通过 `ctx.storage.write_file_atomic()` 上传，并返回 `Written`。`summarize_fields` 中的长文本字段（默认为 `text`）将被替换为 `{chars, preview}`。

**实际应用**
- 作为对输入文件的初步查看很有用：哪些文件是空的、二进制的或类型意外。
- 类型检查不信任扩展名，如果内容表明是另一种类型（例如，一个名为 `.txt` 的 PDF 文件将被报告为 PDF）。
- `lines` 仅适用于文本文件；`table` 仅适用于 Parquet。
- 对于大表设置 `records: true` 会生成一个大 JSON 文件；使用 `summarize_fields` 来保持其小巧。
- `record_link` 为每个记录添加一个 `link`，例如指向另一个步骤为该记录生成的文件。模板中的未知名称将变成空文本。

```yaml
steps:
  info:
    operator: file_info
    inputs: [files]
    params: { records: true, summarize_fields: [text], preview_chars: 120 }
```

### unzip_files: 解压 zip 归档文件
*Split* · `unzip_files/ops.py`

对每个 `.zip` 输入项进行处理，生成其内部每个文件的新项。这些成员会被写入运行的工作区。

**代码**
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

`item.local_path()` 会在远程时将归档文件下载到节点本地缓存，因为 zip 格式需要随机访问。每个通过检查的成员都会被流式传输到 `<run_root>/<step id>/<archive key>/<path>`，并为每个成员生成一个 `NewItem`。由于该步骤是一个 `split`，平台会将每个 `NewItem` 作为归档项的子项记录。除此之外不再写入其他内容：文件已经就位。

**实际应用**
- 键为 `<archive key>/<member path>`，因此即使两个归档文件包含相同成员名称，也不会发生冲突。
- 包含 `..`、绝对路径和 `__MACOSX/` 的路径会被静默跳过。这可以防止归档文件尝试写入工作文件夹之外的路径。
- `max_mb`（默认值为 4096）计算保留成员的未压缩大小。当超过此限制时，步骤会失败。这可以防止 zip 炸弹攻击。
- 指纹是成员的 SHA-256 值，因此后续步骤可以按文件进行缓存。
- 仅支持 `.zip` 格式。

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

### zip_files: 将项目捆绑成一个 zip 文件
*聚合* · `zip_files/ops.py`

将一组中的所有项目打包成一个 `.zip` 文件。每个条目的名称是项目的键。

**代码**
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

一个聚合步骤接收的是一个`Group`而不是单个项。`group.items()`遍历成员：平台会从服务器分页获取它们（通过`GET /internal/runs/:id/steps/:step/members`，由`ledger.aggregateMembers`处理），因此一个组可能比内存大。每个成员会被以8MB的块复制到一个临时的本地zip文件中，这样内存使用量保持较小。然后`_store_temp`使用`write_file_atomic`将zip文件上传到`<run_root>/<step id>/<group key>.zip`，并删除临时文件。结果包含`files`和`bytes`两个字段。

**实际应用**
- 如果步骤没有使用`group_by`，所有输入都会被放入一个zip文件中；使用`group_by`后，每个组值会生成一个zip文件（组键命名zip文件）。
- 条目名称是项键；如果键没有扩展名，则会添加来自项元数据或地址的扩展名。
- 没有文件（`uri`为空）的项不会被处理，也不会有任何消息提示。
- `max_mb`（默认值为2048）限制了未压缩成员大小的总和；如果超过该限制，步骤会失败且不会存储zip文件。
- zip文件只有在最后才会完整，因此失败的步骤不会留下半写入的文件。

```yaml
steps:
  bundle:
    operator: zip_files
    inputs: [reports]
    params: { max_mb: 1024 }
```

### http_request: 调用 Web API 对每个项目进行请求
*映射、批量* · `http_request/ops.py` · 版本 2.0.1

对每个 JSON 项目，发送一个 HTTP 请求（将项目的值放在 URL、查询、头部和正文里），当服务器繁忙或没有响应时尝试重试，并将响应结果添加到项目中。

**代码**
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

**实际应用**
- 默认情况下，`fail_on_status: true` 会使得 HTTP 4xx 或 5xx（在重试之后）或无响应引发错误，导致项目失败；消息中包含响应的前 300 字节。将其设置为 `false` 可以保留响应（`status`，`error`），并在后续步骤中决定，例如 `when: status < 400`。
- **失败的项目会重复其批次。** 如果 `process_batch` 对某一项引发错误，平台会单独对批次中的每一项再次调用该函数，以找出错误项（`run_batch` 在 `idfp/runtime/host.py` 中）。因此，其他项的请求会被发送两次。对于重复调用会造成损害的 API，使用 **批次大小** 为 1，或 `fail_on_status: false`。
- `deterministic = False`：缓存关闭，因此每次运行都会重新发送所有请求。对于有收费或速率限制的 API 要特别小心：`rate_per_s` 是按工作节点计算的，因此总速率会随着工作节点数量增加而增加。
- 将令牌放在 `headers` 中，格式为 `{secret:NAME}`，不要放在流程文本中，也不要放在 `url` 中：URL 会在重试时打印，是错误信息的一部分，并且会与 `output: response` 一起存储。
- `merge` 会覆盖名为 `out_field` 或 `status` 的项目字段。
- 整个响应会保留在内存中，因此适用于 API 响应，而不是下载大文件。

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

## 表算子

此处的大多数表算子都共享两个小助手（相同的代码被复制到每个 `ops.py` 中）：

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

`iter_rows` 会根据文件扩展名（或嗅探前几个字节）选择相应的读取器。JSON 数组文件和数据库分区会被整体读取；其他文件则会被流式处理。`TableWriter` 会逐行写入 JSON Lines 和 JSON 文件。CSV 和 Parquet 需要先知道所有列名才能写入表头，因此它们的行会先写入本地临时文件，最后再生成最终文件。在所有情况下，内存占用都保持较小。`store` 会上传文件，并返回带有 `rows` 字段的结果。

### clean_text: 清理文本
*Map* · `clean_text/ops.py`

输入一个文本文件，输出一个清理后的文本文件：Unicode 格式、行尾、控制字符、空格、空白行和大小写。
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

### convert_records: 更改表的文件格式
*Map* · `convert_records/ops.py`

读取一个表（CSV、JSON、JSON Lines 或 Parquet）并将相同的数据行写入另一种格式。这是共享辅助功能的最小示例。

**代码**
```python
class ConvertRecords(_Table):
    params = {"format": param("parquet", enum=["jsonl", "json", "csv", "parquet"])}

    def process(self, item, ctx):
        return self.emit(item, ctx, self.rows(item, ctx))   # every row, unchanged
```

**它是如何工作的**
`process` 将行流直接传递给 `emit`。没有任何一行被修改。`emit` 为 `format` 创建一个 `TableWriter`，将行通过它处理，并将文件存储为 `<step>/<item key>.<ext>`。输出扩展名来自 `EXT` 映射（`.jsonl`、`.json`、`.csv`、`.parquet`）。

**实际应用**
- 无论表的大小如何，内存都保持较小，因为行是流式地输入和输出的。例外情况是 JSON 数组文件，`iter_rows` 会一次性读取整个文件。
- 转换为 CSV：列是所有行中看到的字段，按首次出现的顺序排列。缺少字段的行会得到一个空单元格。嵌套值以 JSON 文本形式写入。
- 从 CSV 转换：每个值都作为文本到达，因此 `"17"` 在输出中仍保持为文本。使用 `reshape_records` 并设置 `cast` 来为列赋予实际类型。
- 默认格式是 `parquet`，这与大多数其他记录算子默认使用 `jsonl` 不同。
- 如果在处理过程中出现任何错误，临时文件会被删除，不会存储任何输出。

```yaml
steps:
  to_parquet:
    operator: convert_records
    inputs: [orders_csv]
    params: { format: parquet }
```

### derive_fields: 从模板中添加字段
*映射* · `derive_fields/ops.py`

为每一行添加新字段。每个新字段都是一个文本模板，例如 `"{first} {last}"`，或者是一个常量。

**代码**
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
`_fill` 是 `tpl.format_map(flat)` 的封装，用于将 Python 的晦涩错误转换为可读的错误信息。

**工作原理**
1. 对于每一行，`flat` 是模板使用的查找表。它包含该行自身的顶层字段，以及每个嵌套字段在下划线命名下的形式：`customer.name` 变为 `customer_name`。如果顶层字段和嵌套字段同名，顶层字段会优先。
2. 模板是 Python 的 `str.format_map`。`{name}` 插入该字段；`{{` 和 `}}` 表示字面大括号。
3. 字段按你书写的顺序进行处理，每个结果都会存储在 `row` 中，但 `flat` 是按行构建的。因此，一个模板不能使用同一步骤中前面生成的字段。
4. 如果 `types` 指定了新字段，文本结果会被转换（`int`、`float`、`str`、`bool`、`date`、`datetime`、`json`）。

**实际应用**
- 大括号内不允许使用点号。要表示 `customer.name`，应写成 `{customer_name}`。错误信息中也会说明这一点。
- 缺失的字段会返回空字符串，而不是报错。没有 `qty` 的行会从 `"line-{qty}"` 得到 `"line-"`。
- 模板结果始终是文本，直到你进行转换。进行算术运算需要 `types`，并且即使如此，它也只会转换文本，而不会进行计算。
- 非字符串值（数字、列表）会原样复制，不会进行模板处理。
- 转换空结果会得到 `null`。转换无法转换为数字的文本会引发错误，并且该项会以字段名失败。
- 默认情况下，输出为 `jsonl`；设置 `format` 可更改输出格式。

```yaml
steps:
  label:
    operator: derive_fields
    inputs: [orders]
    params:
      fields: { label: "{order_id}-{status}", source: "web" }
      types: { source: str }
```

### filter_records: 根据条件保留或丢弃行
*Map* · `filter_records/ops.py`

仅写入满足 `where` 条件的行（或，当 `keep: false` 时，仅写入不满足条件的行）。

**代码**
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

**它是如何工作的**
1. 一个空的 `where` 是一个错误。这一步不会意外地将所有内容传递下去。
2. `condition(text, params)`（在 `idfp/records.py` 中）会解析文本一次。`or` 会将其拆分为多个选项，`and` 会将每个选项拆分为多个子句，每个子句的格式为 `field op value`。操作符包括：`< <= > >= == != in, not in, contains`。
3. 一个值可以是数字、带引号的文本、`true`/`false`、`null`、一个列表 `[1, 2]`，或者 `params.name` 来读取运行参数（`ctx.params`）。
4. 对于每一行，`test(r)` 会运行这些子句。字段路径可以是嵌套的（如 `customer.tier`）。如果字段缺失，则除了 `==` 和 `!=` 以外的所有子句都会失败。如果期望的值是数字，而行值是文本（如 CSV 中的情况），文本会被读作数字。
5. `kept()` 是一个生成器，因此行会逐个流入写入器。`emit` 在写入后调用 lambda 函数，并传入已写入的行数，因此结果会报告 `dropped = rows read - rows kept`。

**实际应用**
- 内存保持平稳：不会构建行的列表。
- 没有括号：`a and b or c` 表示 `(a and b) or c`。你不能以其他方式分组。
- 文本值必须带引号：`status == 'paid'`。未带引号的单词会报错，并指出错误子句的位置。
- 无法进行比较（如文本与非数字的数字进行比较）会被视为无匹配，不会导致步骤失败。
- 结果包含 `rows` 和 `dropped` 字段，这些字段可以用于流条件，例如在没有剩余数据时停止。

```yaml
steps:
  paid:
    operator: filter_records
    inputs: [orders]
    params: { where: "amount > 100 and status == 'paid'", keep: true }
```

### flatten_records: 展平对象并展开列表
*Map* · `flatten_records/ops.py`

将嵌套对象转换为名为 `a.b` 的扁平列，并可以将列表字段转换为每元素一行。

**代码**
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

**它是如何工作的**
1. 行被流式传输进来。对于 `explode` 中的每个名称，一个生成器会被包裹在前一个生成器周围。直到写入器请求一行，才不会执行任何操作。
2. 展开会依次用列表中的每个元素替换列表，同时保留其他字段。包含空列表或非列表字段的行会直接通过一次。
3. 在所有展开操作完成后，`_flatten` 会遍历每一行。非空字典会被展开，其键会用 `separator` 连接。其他内容则被视为叶子节点。

**实际应用**
- 展开发生在扁平化之前，因此您可以为嵌套路径（如 `order.lines`）命名一个列表，如果这些元素是对象，它们会被扁平化为列，如 `order.lines.sku`。
- 在 `explode` 中列出两个字段会产生笛卡尔积：3 个条目乘以 2 个标签会产生 6 行。
- 没有展开的列表会保持为列表值。在 CSV 中，它们会被写成 JSON 文本。
- 两个不同的路径如果扁平化到同一个名称，会相互覆盖（例如字面键 `a.b` 和嵌套 `a: {b: ...}`）。最后一个定义的会覆盖前面的。
- 行在写入时没有固定模式；对于 CSV 和 Parquet，列是所有行的并集。

```yaml
steps:
  flat:
    operator: flatten_records
    inputs: [orders]
    params: { explode: [lines], separator: "." }
```

### join_records: 从另一个表中添加列
*通过查找进行映射* · `join_records/ops.py`

对于此步骤表中的每一行，查找另一个步骤表（查找表）中的匹配行，并添加其字段。可以作为内连接或左连接使用。

**代码**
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

**数据来源与去向**
右侧的表格是 `ctx.lookup`。它仅在步骤声明时使用了查找（`lookup: {step: ..., match: all}`；在输入标签中，选择表格为“查找”并设置匹配为全部）时存在。平台会为每个工作节点提供一个 `Lookup` 对象，用于读取该步骤的所有已完成项。`records()` 会逐行读取所有行并将其保留在内存中。`index(field)` 会根据该字段的值构建一个字典，以文本形式作为键，对应的行列表作为值。限制：最多 500,000 行和 200 MB 的文件；超过这些限制，步骤会失败并提示您改用 `match field`。输出的写入方式与其他表格操作符相同。

**工作原理**
1. 检查查找表和键。您需要 `on`，或者同时使用 `left_on` 和 `right_on`。
2. 构建索引一次，并决定要添加哪些查找列。
3. 流式处理左侧的行。键会被转换为文本，因此 `17` 和 `"17"` 会匹配。没有键或为空的行会被视为未匹配。
4. 名称冲突：如果行中已有查找列，则会添加 `suffix`（默认为 `_right`）。名称从第一行固定，因此每个输出行都有相同的列。
5. 结果会报告 `matched` 和 `unmatched` 的计数，紧邻 `rows`。

**实际应用**
- 查找表必须在每个工作节点上都能放入内存中。小型参考表是理想选择；两个巨大的表则不行。
- 具有相同键的多个查找行会产生多个输出行，如同 SQL。因此，连接操作可能会使表格变大。
- `inner` 会丢弃没有匹配的行；`left` 会保留这些行，并在添加的字段中填充 `null`。
- 因为键是作为文本进行比较的，`1` 和 `"1.0"` 不会匹配。请先清理键（参见 `reshape_records` 中的 `cast`）。
- 默认 `format: same` 会保留输入的格式（如果输入是数据库分区，则为 JSON Lines）。
- 如果查找表缺失，该步骤会立即失败，并提示您在何处设置它。

```yaml
steps:
  with_products:
    operator: join_records
    inputs: [order_lines]
    lookup: { step: products, match: all }
    params: { on: product_id, columns: [name, price], how: left }
```

### mask_fields: 隐藏敏感值
*映射* · `mask_fields/ops.py`

将所选字段的值替换为哈希值、固定掩码或仅保留最后四位字符。

**代码**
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

**它是如何工作的**
每一行都会被复制，对于每一行中存在于 `fields` 中的名称，其值会通过 `_mask` 处理。空值保持为空。数字会先转换为文本，因此被掩码的数字会变成字符串。

**实际应用**
- `hash` 是确定性的：相同的输入和盐值（salt）总是生成相同的 64 位十六进制字符串。这使得在掩码数据上进行连接和计数成为可能。如果没有 `salt`，任何人都可以猜测哈希值并进行比较，因此对于容易猜测的值（如短 ID），应设置一个盐值。
- `last4` 保留最后四位字符，这本身也是信息。长度为四位或更短的值会完全可见。
- 字段名称在顶层进行精确匹配。嵌套名称（如 `customer.email`）不会被找到；应先使用 `flatten_records` 进行展平。
- 如果一个名称不在行中，则会静默跳过，因此 `fields` 中的拼写错误不会隐藏任何内容，也不会引发错误。请检查输出结果。
- 掩码仅在输出时发生。源表不会被更改，且之前步骤的输出仍保留真实值。

```yaml
steps:
  safe:
    operator: mask_fields
    inputs: [orders_flat]
    params: { fields: [customer_ref, card_number], method: last4 }
```

### records_to_files: 每条记录一个文件
*Map（写入多个文件）* · `records_to_files/ops.py`

将表中的每一行写入单独的文件中，例如每条记录一个Markdown文件，并返回它写入的索引。

**代码**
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

### reshape_records: 选择、重命名、设置默认值和字段类型
*Map* · `reshape_records/ops.py`

更改每一行的结构：保留哪些字段、删除哪些字段、字段名称、默认值和类型。

**代码**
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

**它是如何工作的**
`process` 会一次性读取五个参数，然后将 `_one` 映射到流式行上，因此工作过程是一次性遍历，且内存中没有列表。在 `_one` 中，顺序是固定的：选择、删除、默认值、类型转换、重命名。因此，`drop`、`defaults` 和 `cast` 中的所有名称都是旧名称；只有 `rename` 会产生新名称。

**实际应用**
- `select` 使用 `get_path`，因此可以通过 `customer.name` 选择嵌套值。输出键是完整的文本 `customer.name`；使用 `rename` 可以缩短它。找不到的路径会返回 `null`，因此每行中该列仍然存在。
- 如果没有 `select`，则保留所有字段。空列表 `select` 表示“全部”。
- `defaults` 适用于缺失、`null` 和空字符串值。它们在 `cast` 之前运行，因此默认值也会被转换。
- `cast` 类型：`int`、`float`、`str`、`bool`、`date`、`datetime`、`json`。空值转换为 `null`。对 `"12.7"` 使用 `int` 会得到 `12`（它会经过 float 类型，因此会截断）。无法转换的值会停止该项，并显示字段名和值的消息。
- 如果 `cast` 中指定了字段，但某行中没有该字段，则会被跳过，不会被添加。
- 典型用法：在读取 CSV 文件后，所有内容都是文本，可以在 `filter_records` 比较或聚合之前，对数值列进行类型转换。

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

### sample_records: 重复采样的随机样本
*Map* · `sample_records/ops.py`

读取一个表，并写入一个包含其随机选择行的较小表。一个输入项生成一个输出项。

**代码**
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

平台对每个项目调用一次 `process`。`rows()` 是 `iter_rows`：它逐行读取 CSV 和 JSON Lines 文件，逐批读取 Parquet 文件，因此文件不需要全部加载到内存中。算子会读取文件两次。第一次仅统计行数。然后它选择 `n` 个行号并保存在集合中（只有行号保存在内存中，而不是行本身）。

第二次读取行时，算子会再次遍历行，并传递那些行号在集合中的行。`emit()` 将这些行传递给 `TableWriter`，它会以所选的 `format` 格式写入一个临时的本地文件，并将其上传为步骤的输出。如果在写入过程中出现任何错误，临时文件将被丢弃。

**实际应用**
- 样本是可重复的：随机生成器使用 `"<seed>:<item key>"` 进行播种。相同的种子和相同的文件在每次运行时都会得到相同的行。即使使用同一个种子，不同的项目也会得到不同的样本。
- 抽取的行保持原始顺序。它们不会被洗牌。
- 如果 `fraction` 不为 0，则 `rows` 会被忽略。在 1000 行中设置 `fraction: 0.1` 会保留 100 行。如果 `rows` 大于表的行数，将返回整个表。
- 内存使用仅取决于样本大小，通过行号集合来体现，因此从巨大文件中抽取几千行非常高效。时间消耗为文件的两次完整读取。
- 更改 `seed` 可以得到不同的样本。如果输入文件发生变化，步骤将重新运行，样本也会随之变化。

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

### sort_records: 按一个或多个字段对行进行排序
*Map* · `sort_records/ops.py`

读取一个表并以有序的方式重新写入该表。它还可以仅保留前N行。

**代码**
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

首先，算子会从 `by` 字段中构建一个关键函数。对于每一行，键是一个列表，每个字段对应一个条目，因此第一个字段决定排序，后续字段用于打破平局。每个条目是一个三元组：一个“是否为空”的标志、一个“数字或文本”的标志，以及值。这就是为什么数字（包括以文本形式存储的数字，如CSV中的情况）会在其他文本之前排序，而空值在两种排序方向中都排在最后。

然后有两种处理路径。使用 `limit` 时，Python 的 `heapq` 在读取流时只保留 N 行。不使用 `limit` 时，`sort_rows` 会将内存中的 200,000 行分块排序，将每个排序后的块写入本地临时文件，然后将这些文件合并（外部合并排序）。两种路径都是稳定的：键值相等的行会保持输入顺序。

**实际应用**
- 任何规模的数据都可以处理。不使用 `limit` 时，内存占用大约是 200,000 行加上临时磁盘空间用于分块。使用 `limit` 时，内存仅占用 N 行。
- 数字会被作为数字进行比较，因此 `"9"` 会排在 `"10"` 前面。布尔值在这里不被视为数字，而是作为文本进行比较。
- 如果某行的字段缺失，会被视为空值并排在最后。
- 如果 `by` 列表为空，那么每一行的键都相同，因此顺序不会改变。
- 使用 `limit` 是获取“前 100 个最大订单”的高效方式：设置 `descending: true` 和 `limit: 100`。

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

### validate_records: 根据规则校验行
*Map* · `validate_records/ops.py`

根据你提供的规则校验每一行。根据 `on_invalid` 的设置，它会失败该项、丢弃不良行，或保留这些行并添加一个 `_errors` 字段。

**代码**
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

`_errors` 对一行执行五个检查组：`required`、`types`、`ranges`、`allowed`、`patterns`。每个失败的检查都会添加一条简短的信息，例如 `amount: 120 is above the maximum 100`。空值会跳过所有检查，除了 `required`。

`process` 将行流包装在 `checked()` 生成器中，并将其传递给 `emit()`，后者在行到达时写入行。计数器（`rows`、`bad`）在过程中更新。当所有行都读取完毕且 `on_invalid` 是 `fail` 时，生成器会引发错误。错误发生在写入过程中，因此半写入的输出文件会被丢弃，该项会以包含坏行数量并显示第一个坏行的消息失败。`emit` 的最后一个参数是一个小型函数，用于将 `valid` 和 `invalid` 计数添加到步骤结果中。

**实际应用**
- `types` 仅执行检查，不会更改值。如果你想转换值，请使用列转换算子。检查类型包括 `int`、`float`、`str`、`bool`、`date`、`datetime`（以及 `json`）。
- `patterns` 使用 `re.fullmatch`，因此整个值必须匹配。`"[A-Z]{3}-[0-9]+"` 接受 `ABC-12` 但不接受 `xABC-12`。
- `allowed` 进行精确比较。在 CSV 中，每个值都是文本，因此 `allowed: {qty: [1, 2]}` 不会接受 `"1"`。请将列表以文本形式写入，或使用 `types`/`ranges`。
- 使用 `fail` 时，所有行都会被读取，直到错误被引发，因此消息会告诉你有多少行是坏的，而不仅仅是第一个坏行。
- `mark` 会将 `_errors` 添加为一个列表。对于 CSV 输出，它以纯文本形式写入。可以在后续步骤中对其进行过滤。
- 消息中的行号从 0 开始。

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

## 分割算子

### expand_list: 将列表文件转换为条目
*分割* · `expand_list/ops.py`

读取一个小的列表文件（路径或对象），并为每个条目创建一个新的条目。它不会读取列表中的文件，仅指向这些文件。

**代码**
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

该方法从第一个字符猜测格式。每个条目都会变成一个 `NewItem`。这是一个引用：一个键、一个 URI 和一些元数据。因为算子会生成 `NewItem` 对象，平台不会为它们写入任何数据。它会记录每个子项的键和 URI，并在下一步读取 URI 指向的文件。扩展名会存入 `meta.ext`，以便后续步骤知道文件类型。

如果一个条目已经以 `idfp://` 或 `mongo://` 开头，则直接使用它。任何其他路径都会被转换为你在 `backend` 中指定的 URI。

**实际应用**
- 列表会被整体读取，因此请保持为路径列表。即使是一百万条短路径也没问题，但数据文件本身永远不会在这里加载。
- 子项的键来自路径（`orders/2026/jan.csv` 变成 `orders/2026/jan`）。两个键相同的条目会产生冲突，因此如果名称可以重复，应在对象条目中为每个条目指定一个唯一的 `key`。
- 对象条目中的额外字段会出现在子项的 `meta` 中，这是一个用于传递标签的场所。
- 如果 `backend` 为空，相对路径会变成 `idfp:///path`，这表示没有存储，因此在下一步读取时会失败。请设置 `backend` 或在列表中写入完整的 `idfp://` 地址。
- 如果某个条目有问题（例如列表中存在无效的 JSON），整个列表项会失败，不会生成任何子项。

```yaml
steps:
  files:
    operator: expand_list
    inputs: [lists]
    params:
      backend: cold
      strip_ext: true
```

### rows_to_items: 每行生成一个条目
*拆分* · `rows_to_items/ops.py`

将表中的每一行转换为一个独立的 JSON 条目。当后续步骤需要按行处理时非常有用，例如每个订单处理一次请求。

**代码**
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

这是一个生成器：它为每一行生成一个 `NewItem`。对于每一行，它会构建一个键，将该行作为 JSON 文件写入该步骤的运行文件夹中，并生成该文件的引用以及文件的哈希值（指纹）。`safe_name` 辅助函数会将值中的 `/` 和 `\` 替换为 `_`，并拒绝 `.` 和 `..`，因此值永远不会作为文件夹路径使用。

**实际应用**
- 项目键看起来像 `orders/ORD-000017`，其中 `key_field: order_id`，或者当 `key_field` 为空或值为空时，看起来像 `orders/000017`。数字是行号，从 0 开始，填充为六位数字。
- 键必须唯一。如果两行具有相同的 `key_field` 值，它们将获得相同的键和文件，后一行会覆盖前一行。请使用一个唯一字段，或留空 `key_field`。
- 每行生成一个文件。包含一百万行的表格会产生一百万个小型文件和一百万个项目，这会很慢。当不需要每行项目时，使用 [`split_records`](/docs/standard-operators) 来生成块。
- 指纹是行的哈希值，因此缓存按行工作：如果下次运行中只有部分行发生变化，只有这些子项会再次运行。
- 读取是流式处理的，因此源表可能比内存大。

```yaml
steps:
  per_order:
    operator: rows_to_items
    inputs: [orders]
    params:
      key_field: order_id
```

### split_records: 将表切分为块或组
*Split* · `split_records/ops.py`

将一个表拆分为几个较小的表，每个表作为一个独立项。可以按行数分成N行一组，或者按某一字段的唯一值进行分组（例如按`status`字段进行分组）。

**代码**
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

### split_parquet: 按大小分割大的 Parquet 文件
*分割* · `split_parquet/ops.py`

将一个大的 Parquet 文件分割成大约每个 `target_mb` 的片段，以便多个工作节点可以并行处理。它使用 pyarrow 复制列数据，而不会将行转换为 Python 对象，因此速度快且能精确保留模式。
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

`compression: same`（默认值）会读取源数据第一个列块（`row_group(0).column(0).compression`）的编解码器，并使用该编解码器写入数据片段。

**数据来源与去向**
它通过 `ctx.storage.open` 读取输入，并使用 `ctx.storage.write_file_atomic` 将每个数据片段写入步骤的文件夹 `ctx.step_dir`：当流程设置了输出路径时为 `<backend>:<path>/<run id>/`，否则为运行的步骤文件夹 `<run_root>/<step_id>/`。

**实际应用**
- 子键为 `<parent key>/00000`、`<parent key>/00001` 等。`meta` 包含 `rows`、`part`、`parent_key` 和 `copied`。
- 片段大小为估算值。它假设行大小大致相等；目标是以压缩后的字节为单位，类似于磁盘上的文件。在第一个片段之后，大小会根据上述方法进行调整。第一个和最后一个片段可能比目标大小小或大。
- 内存占用保持较小：最多一个记录批次（最多 65,536 行）在内存中，加上一个与一个片段大小相等的临时本地磁盘文件。请确保工作节点有足够的磁盘空间。
- 如果文件大小小于目标大小，则不会复制（`keep_small: true`），且其键保持不变。设置 `keep_small: false` 可以始终获得 `.../00000`。
- 请将它作为源数据之后的第一个步骤使用。后续步骤则可以处理多个项目，并在所有工作节点上运行。行不会被重新排序或更改。
- 仅支持 Parquet 格式的输入。对于其他格式，请使用 `split_records`。

```yaml
steps:
  pieces:
    operator: split_parquet
    inputs: [files]
    params:
      target_mb: 128
      compression: zstd
```

### parquet_plan 和 parquet_slices：从文件尾部列出 Parquet 文件
*来源* · `split_parquet/plan.py`

两者都可以列出一个 Parquet 文件夹中的文件，并仅读取每个文件的**尾部**：文件末尾部分，用于说明该文件有多少行，以及其行组及其大小。每个文件的尾部仅占用几 KB，可以同时读取最多 `threads` 个文件，因此可以几秒钟内列出成千上万个大文件。

**代码**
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

**parquet_plan** 然后按路径顺序对所有文件中的片段进行编号：

```python
total = 0
for f in facts:
    per = int(f["rows"] * target / sum(f["rg_bytes"]))        # rows per piece of about target_mb
    parts = ceil(f["rows"] / per)
    plans.append((f, per, total, parts))                      # this file's pieces: total .. total + parts - 1
    total += parts
digits = max(6, len(str(total - 1)))                          # part-000000; more digits above a million pieces
```

每个文件会变成一个条目，其 `meta.plan = {per, first, parts, digits}`。该计划是条目指纹的一部分，因此如果文件中的数字发生了变化（另一个文件被添加到它前面），该文件会被再次分割，而未发生变化的文件夹则会从缓存中重用。

**parquet_slices** 会将连续的行组分组，直到下一个行组会超过 `target_mb`（一个切片至少包含一个行组），并为每个切片生成一个条目：`key = part-NNNNNN`，`uri` 是原始文件，`meta.slice = {uri, row_groups: [first, end]}`。

**切片的读取方式。** 表读取器（`iter_rows`、`load_rows` 和主机的记录输入）会调用 `row_groups_of(item)`：当 `meta.slice.uri` 是条目自身的文件时，它们只会读取这些行组（`ParquetFile.iter_batches(row_groups=...)`）。后续步骤的条目有自己的文件，但仍携带切片的元数据（元数据会随条目一起传递），因此对文件地址的检查会使其读取整个文件。

**实际应用**
- 使用 `parquet_plan` → `split_parquet`（带输出文件夹）来保留调整大小的表，使用 `parquet_slices` 仅当结果本身重要时。
- 切片不会占用存储空间，也不会花费复制时间，但后续每个读取它的步骤都会打开原始文件：将切片存储在工作节点读取速度快的存储上。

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

### aggregate_records: 按字段分组并计算总计
*聚合（并行）* · `aggregate_records/ops.py`

读取所有项目的行，按 `by` 中的字段进行分组，并为每个分组写入一行输出，包含您要求的指标（计数、求和、平均值、最小值、最大值、唯一值、第一个值、最后一个值、列表）。 

**代码**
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

1. `partial` 遍历其切片中的每一行。对于每一行，它会找到对应的组（通过 `by` 字段的值，使用 `get_path` 读取，因此像 `meta.kind` 这样的路径是有效的），并将每个指标的累加器传递给它。
2. 它返回每个组的累加器状态：纯数字列表和值。不会将任何内容写入文件。
3. `combine` 读取所有切片状态，为每个组和指标创建一个累加器，并对每个切片调用 `merge` 方法。然后，它将每个累加器转换为最终结果（`avg` 是 `total / n`，`distinct` 是不同值的数量），并将结果写入表中。

**实际应用**
- 内存：每个切片保存它看到的每个组的一组总计，而 `combine` 保存整个结果中每个组的一组总计。许多组，或 `distinct` 和 `list` 指标，会使内存使用量增加。按具有合理值数量的字段进行分组。
- 结果不依赖于成员如何被切片，除非你更改 `part_size`，浮点数总和的最后几位数字可能会有所不同。
- `first` 和 `last` 会遵循成员顺序（项键顺序）。`list` 也会保持成员顺序。
- 在 `sum` 或 `avg` 字段中，非数字值会被跳过而不是导致失败。空值会被所有指标跳过（只有 `count` 没有字段时会计算每一行）。
- 如果没有 `by`，你会得到整个输入的一行总计。

```yaml
steps:
  per_status:
    operator: aggregate_records
    inputs: [orders]
    params:
      by: [status]
      metrics: {orders: count, revenue: "sum:amount", biggest: "max:amount"}
```

### combine_records: 将行合并到一张表中
*聚合（并行）* · `combine_records/idfp_op_338132ccb245/ops.py`

将所有项的行合并到一张表中，按项顺序或按您选择的字段排序。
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

1. `partial` 将其切片的行（当设置 `sort_by` 时会进行排序）流式写入到一个 spill 文件，这是一个临时的 JSON 行文件，作为该切片的状态上传。行不会一次性全部保留在内存中。
2. `combine` 逐个打开 spill 文件。如果没有设置 `sort_by`，则按顺序复制它们。如果设置了 `sort_by`，则合并已经排序的流（`merge_sorted`），这非常高效：无需重新排序。
3. `_write_table` 通过 `TableWriter` 将行以输出格式（`jsonl`、`json`、`csv` 或 `parquet`）写入，这是一个本地临时文件，上传一次。

**实际应用**
- 内存保持较低：行被流式处理，排序会溢出到磁盘，因此表可能比内存大。
- 排序是稳定的，并遵循规则：数字（包括以文本形式存储的数字，如 CSV 中的数字）排在其他文本之前，空值最后，即使使用 `descending` 也是如此。
- 如果没有设置 `sort_by`，顺序是项目键的顺序，然后是每个项目内的行顺序。这种顺序是可重复的。
- 没有文件（`uri` 为空）的项目会被跳过。
- `source_field: chunk` 会添加一个名为 `chunk` 的列，记录每行所属的项目键。这有助于追溯行的来源。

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

### concat_text: 将项目合并为一个文本文件
*聚合（并行）* · `concat_text/ops.py`

按照键的顺序，将所有项目的文本用分隔符连接成一个文件。

**代码**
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

### dedupe_records: 移除重复行
*聚合（并行）* · `dedupe_records/ops.py`

在所有项目中，保留每个 `by` 字段（或整行）的唯一值一行。

**代码**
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

1. `partial` 会先在其切片内去除重复项，因此传输的数据更少。`dedupe_rows` 会通过两次遍历并在有限内存中完成去重。第一次遍历将行复制到本地文件，并将每行键的 128 位哈希值及其行号写入 32 个桶文件中的一个。每个桶则为每个哈希值保留一行的行号（由 `keep` 参数决定是保留第一个还是最后一个）。第二次遍历读取复制的文件，并按原始顺序仅输出保留的行。

2. `combine` 会按顺序读取所有切片文件，并再次对幸存的行执行相同的去重操作。由于保留的行保持其位置，最终结果等同于对所有项进行一次遍历。

3. 被移除的行数会作为 `duplicates` 字段传递。

**实际应用**
- 内存占用较小：仅保存键的哈希值（分布在 32 个桶中），而不是行本身。对于大型输入数据没有问题。
- “第一”和“最后”指的是键的顺序，然后是行的顺序。输出保持保留行的原始顺序。
- 如果 `by` 字段的所有值都为空，这些行默认不被视为彼此的重复项（类似于 SQL 中的 NULL）。若要将它们视为一个值，请设置 `keep_empty: false`。
- 比较是精确的：`"A-1"` 和 `"a-1"` 被视为不同的值。如果需要更宽松的匹配，请先对字段进行规范化处理。
- 理论上存在哈希碰撞的可能，但使用 128 位哈希值时这种情况可以忽略不计。

```yaml
steps:
  unique_orders:
    operator: dedupe_records
    inputs: [all_orders]
    params:
      by: [order_id]
      keep: last
```

### summarize_items: 统计项目数量和总和
*聚合（并行）* · `summarize_items/ops.py`（类 `CountItems`）

对一组项目提供一个简要的总结：有多少个项目，以及每个数值型项目字段的总和（如 `size` 或 `rows`）。

**代码**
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

1. `partial` 遍历其切片中的每个成员。对于每个成员，它会将计数加 1，并将每个数值（来自项的 `meta` 和 `fields`）加到一个累计总和中。
2. `combine` 将切片结果合并，并返回一个 JSON 对象，例如 `{"group": "all", "items": 4200, "total_size": 91234567}`。每个总和都以 `total_<field>` 命名。

**实际应用**
- 它不会读取项文件，因此即使对于数百万个项，它也非常快速且几乎不占用内存。
- 如果没有 `group_by`，`group` 的值为 `"all"`；如果使用 `group_by: kind`，则会为每个值生成一个摘要，`group` 会保存该值。
- `fields` 限制了哪些数值会被总计。若留空，则总计所有数值（除了 `idx`，即切片子项的位置）。
- 只有平台在项计数中保留的数值（由前面步骤设置的项字段和元数据）。仅存在于文件内部的值不会被看到：应使用 `aggregate_records` 来处理这种情况。

```yaml
steps:
  stats:
    operator: summarize_items
    inputs: [chunks]
    group_by: doc
    params:
      fields: [chars]
```

### merge_json: 将子项合并为一个 JSON 列表
*合并* · `merge_json/ops.py`

在分割步骤将一个父项拆分为子项，并且子项已经被处理之后，此操作会将它们的结果按原始顺序合并为一个 JSON 列表。

**代码**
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

1. 平台会统计父节点的子节点数量。当所有子节点都完成后，会为父节点创建一个工作项。其 `meta["members"]` 列表按子节点的位置（`idx`）排序，然后按键排序，列出每个子节点的存储输出结果。
2. `process` 会读取每个文件并返回列表。列表以 JSON 格式存储。

**实际应用**
- 如果有任何子节点永久失败，合并操作不会运行：它会被标记为 `upstream_failed`，因为带有空缺的列表是不正确的。
- 所有子节点都会被读入内存并保存在一个列表中。这适用于文档的块，但不适用于数百万个子节点（建议使用带有 `group_by` 的聚合操作）。
- 顺序是分割顺序，而不是子节点完成的顺序。
- 没有文件（空 URI）的子节点会被忽略。

```yaml
steps:
  chunks_back:
    operator: merge_json
    inputs: [score]
```

### merge_text: 将子项合并为一个文本
*合并* · `merge_text/ops.py`

类似于 `merge_json`，但将子项作为文本进行连接，例如将段落合并为文档。

**代码**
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

1. 触发方式与 `merge_json` 相同：当父节点的所有子节点完成时，对该父节点调用一次 `process`。
2. 每个子节点会被转换为文本：JSON 对象会使用其 `field`（默认为 `text`），其他内容则保持原样（与 `concat_text` 使用的 `_member_text` 辅助函数相同）。各个部分会使用 `separator` 进行连接。

**实际应用**
- 用于从其分块中重建文档：使用 `md_chunker`（分割），一些映射步骤（例如 `fix_ocr`），然后使用 `merge_text`。分块会按照原始顺序返回。
- 所有片段会一次性保留在内存中，因此一个父节点必须能够适应内存。
- 子节点失败会导致合并操作标记为 `upstream_failed`，与 `merge_json` 的行为相同。
- 与 `concat_text` 的区别在于：`merge_text` 按照父节点进行处理并保持分块顺序；`concat_text` 则在整个步骤或组内按键顺序进行处理。

```yaml
steps:
  document:
    operator: merge_text
    inputs: [fix]
    params:
      separator: "\n\n"
      ext: .md
```

### chunk_threshold: 从块得分中获取的质量限制
*聚合（单次调用）* · `chunk_threshold/idfp_op_59e076c6e8ff/ops.py`

查看块的得分并给出一个阈值：最佳几个得分的平均值，可选地通过一个因子降低。后续步骤可以将明显低于该阈值的块视为质量较低的块。

**代码**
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

1. 它没有 `partial` 或 `combine`，因此平台会为每个组调用一次 `process`。使用 `group_by: doc` 时，每个文档是一个组，因此每个文档都有自己的阈值。
2. 对于每个块，它首先在项的字段中查找分数（由前面步骤返回的小数值，如 `chunk_score` 的 `score`，会保留为项字段）。只有在找不到时，才会打开块的文件。
3. 它保留前 `top_n` 个分数，取平均值，乘以 `factor`，并四舍五入到四位小数。结果是一个小型的 JSON 对象。

**实际应用**
- 该组作为一个任务在单个工作节点上运行，而不是分片处理。由于分数只是数字，即使大型组也能处理，但它不会跨多个工作节点分配。
- 没有数值分数的块会被忽略。如果没有块具有分数，`threshold` 会是 `null`。
- 为什么选择最佳块：它们展示了该文档“良好”的样子，因此坏文档不会有一个容易达到的限制。使用 `factor: 0.9` 可以允许稍微降低一些。
- 另一个步骤可以通过查找读取结果：`when: score < lookup.threshold` 会将每个块与自身文档的阈值进行比较。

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

## NeMo Curator 文本算子

六个 `curator_text_*` 算子属于一个包 `curator_text`。与其他页面上的算子不同，它们不在平台的种子文件夹中：管理员需要从 NVIDIA NeMo Curator 发布版本中**导入**这些算子（**算子 → 导入 NeMo Curator**；参见 [标准算子](/docs/standard-operators) 中的 *更新它们* 部分），每次导入都会发布该包的新版本，版本号与 Curator 发布版本一致（同一发布版本的第二次导入将使用下一个补丁版本号）。此处的代码对应版本 1.5.1（Curator 1.5.0，使用 IDCP 更新后的过滤算子重新导入）。

该包包含两种类型的代码：

- **Curator 自己的过滤器和修改器**，从发布版本复制到 `curator_text/_curator/`（Apache 2.0，带有 NVIDIA 的头文件）。导入操作仅重写其导入语句并替换 Curator 的日志库。版本 1.5.0 包含 35 个过滤器和 9 个修改器；`_curator/catalog.json` 列出了它们及其参数和所需的库。
- **IDCP 的算子文件**：`filter.py`、`modify.py`、`add_id.py`、`split.py`、`join.py` 和 `exact_dedup.py`。它们像上面的表格算子一样读写表格（`iter_rows`、`TableWriter`），并调用 Curator 的类来执行文本处理工作。

**如何通过名称查找过滤器或修改器**（`_support.py`）：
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

每个被导入的模块都会在工作节点上被导入，每个完成的过滤器类（Curator 的 `DocumentFilter` 子类）或修改器类（`DocumentModifier`）都会以类名为键保存。无法导入的模块会记录其错误信息。当一个步骤引用了一个未加载的类时，`unavailable()` 会在 `catalog.json` 中查找该类：如果是一个已知的类但其模块导入失败，则显示 *无法在该工作节点上运行 (…). 它需要: …*；如果是其他名称，则显示 *未知的过滤器 "…"。可用的名称列表为 …*。 

### curator_text_filter: 使用 Curator 的过滤器保留或删除行
*映射* · `curator_text/filter.py`

**代码**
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

**它是如何工作的**
1. `setup` 将 `filters` 参数转换为每个 worker 的过滤器对象：仅提供名称会使用 Curator 的默认参数，`{"name": ..., "args": {...}}` 会将参数传递给类。名称错误会在此处失败，此时还未读取任何行。
2. 以 `idfp://` 开头的 `model_path`（快速文本过滤器）会被从 IDCP 存储复制到 worker 的磁盘（默认路径为 `$IDFP_CACHE_DIR/models`，即 `/tmp/idfp/models`），过滤器会获得本地路径。
3. 对于每一行，每个过滤器使用 `score_document` 计算其得分，并使用 `keep_document` 决定是否保留该行：这与 Curator 的代码完全一致。缺少文本会被评分为空文本；非文本值会先转换为文本。
4. 在 `drop` 模式下，第一个拒绝某行的过滤器会结束其工作：该行被排除，后续的过滤器不会运行。在 `annotate` 模式下，每个过滤器都会对每一行运行，每一行都会被保留，并且该行会获得 `<Filter>_score`、`kept` 和 `rejected_by`（第一个拒绝该行的过滤器，或为空）。
5. 得分不是数字（某些过滤器返回列表）时，会以文本形式写入，这样每种表格格式都能容纳它。
6. 计数会成为项目字段：`rows`、`dropped` 和 `dropped_<Filter>`（每个过滤器对应一个）。

**实际应用**
- `rows` 这里计数的是**读取的行数**，而不是写入的行数（计数会替换写入器自身的 `rows`）。保留的行数 = `rows` − `dropped`。
- 按照拒绝率高的过滤器优先排序：在 `drop` 模式下，它们可以节省其他过滤器的工作。
- `annotate` 模式成本更高，因为每个过滤器都会对每一行运行；在样本上使用它来选择限制。
- 过滤器参数是 Curator 的（`min_words`、`max_url_to_text_ratio` 等）：标准算子列表中的表格会列出它们及其默认值。
- 一个需要缺失库的过滤器模块会在该步骤中失败，提示 *无法在此 worker 上运行 … 它需要: …*。两个过滤器还需要文件，`setup` 会像快速文本模型一样从 IDCP 存储中获取这些文件：`hf_model_name`（`TokenCountFilter`：一个分词器文件夹）或 `cache_dir`（`HistogramFilter`：一个包含 `histograms/` 的文件夹）的值为 `idfp://…`，每个机器会复制一次（`local_model`），并将本地文件夹提供给过滤器。`setup` 之后会从本地文件夹加载分词器（`load_tokenizer`）。如果没有这些文件，该步骤会立即停止并提示如何处理，而不是尝试下载它们。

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

### curator_text_modify: 使用 Curator 的修饰符重写文本
*映射* · `curator_text/modify.py`

**代码**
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

**它是如何工作的**
1. `setup` 为每个工作节点构建一次修饰器对象，从名称或 `{"name": ..., "args": {...}}` 构建。
2. 对于每一行，文本会按照顺序经过修饰器；每个修饰器的 `modify_document` 是 Curator 的代码。
3. 结果会写入 `output_field`，当 `output_field` 为空时则写入 `text_field`。其他列保持不变。
4. `changed` 统计所有修饰器处理后文本发生变化的行数。

**实际应用**
- 当 `output_field` 设置为某个字段（例如 `clean_text`），每一行会显示处理前后的文本：这是检查修饰器效果的好方法。
- 缺失或为 null 的文本在输出中会变成空文本；文本列中的数字会以文本形式输出（例如 `17` → `"17"`），因为结果始终是文本。
- 顺序很重要：每个修饰器都基于前一个修饰器产生的文本进行处理。
- 如果 `Slicer` 的标记文本未找到，文本会变为空（这是 Curator 的行为）；请检查 `changed` 和输出结果。
- 内存保持较小：行数据是逐行流式处理的。

```yaml
steps:
  clean:
    operator: curator_text_modify
    inputs: [files]
    params:
      modifiers: [UnicodeReformatter, UrlRemover, NewlineNormalizer]
      output_field: clean_text
```

### curator_text_add_id：每行的稳定ID
*映射* · `curator_text/add_id.py`

**代码**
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

**它是如何工作的**
每一行都会在 `id_field` 字段中获得 `<prefix><item key>-<row number>`。如果没有 `overwrite`，已有非空值的行会保留该值，只有其他行会获得 ID。其他内容不会发生变化。项字段是 `rows`。

**实际应用**
- ID 仅依赖于项键和行的位置，因此以相同方式读取的相同文件在每次运行时都会生成相同的 ID，缓存可以重用后续步骤。
- 当键发生变化（例如在 `list_files` 中使用另一个 `prefix` 或 `strip_ext`）或在文件中某一行之前添加或删除行时，ID 会发生变化：尽早为文件添加 ID，以便在文件到达时即可生成。
- ID 是文本形式，即使项键看起来像数字也是如此。
- `curator_text_join` 需要它：在 `curator_text_split` 之前使用 `curator_text_add_id`。

### curator_text_split：每行对应文本的一部分
*Map* · `curator_text/split.py`

**代码**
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

**它是如何工作的**
文本在每次出现 `separator`（纯文本，不是模式）时，都会用 Python 的 `str.split` 进行分割。每一部分都成为一行：一行的文本是原始行的副本，其文本为该部分，`segment_id_field` 中为其编号（0, 1, 2, …）。计数是在所有行写入之后读取的，因此字段 `documents`（读取的行数）和 `segments`（写入的行数；也包括 `rows`）是完整的。

**实际应用**
- 默认分隔符 `\n\n`（一个空行）用于分割段落。对于每行一个段落的文本，使用 `"\n"`。
- 两个分隔符连续出现，或在结尾处出现，会产生一个空部分，这仍然是一行：可以通过过滤器（例如 `WordCountFilter` 并设置较小的 `min_words`）删除此类行。
- 没有文本的行会产生一个空文本的行。
- 输出的行数比输入多得多，每行都包含所有其他列：大列会被复制到每一部分中。如果这些列在之后不需要，可以先使用 `reshape_records` 删除它们。
- 每一部分都保留行的其他列，包括其 ID，这是 `curator_text_join` 如何找到一个文档的部分。

### curator_text_join: 将各部分合并为一行
*Map* · `curator_text/join.py`

**代码**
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

**它是如何工作的**
1. 首先将项目的所有行读入字典中，按 `document_id_field` 进行分组。这是唯一一个 `curator_text_*` 算子，它在内存中保存整个项目。
2. 对于每个文档，其部分按 `segment_id_field` 进行排序，并使用 `separator` 将其文本连接起来。其他列则来自编号最小的部分；段落列会被移除。
3. 文档的输出顺序与其第一个部分出现的顺序一致。没有文档 ID 的行保持不变，每行作为单独的一行输出。
4. 项目字段 `documents` 计数写入的行数（文档加上没有 ID 的行）。

**实际应用**
- 中间过滤器丢弃的部分将直接缺失；如果一个文档的所有部分都被丢弃，该文档将消失。
- 一个项目必须能放入内存中。
- `curator_text_split` 将文档的所有部分放入同一个项目中，中间的映射步骤也保持这种状态（每个项目输出一行），因此它们的部分在这里再次相遇。
- 缺失的段号被视为 0；无法被读取为整数的段号（如文本 `"a"`）会导致项目失败。
- ID 的比较是精确的：数字 `7` 和文本 `"7"` 被视为两个不同的文档。
- 仅在同一项目中的部分会被合并；同一文档在两个项目中的部分将保持为两行。

### curator_text_exact_dedup: 移除所有项中的相同文本
*聚合（并行）* · `curator_text/exact_dedup.py`

**代码**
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

**它是如何工作的**
1. 每一行都会在 `_hash` 字段中存储其文本的 MD5 值。当两个行的哈希值相等时，表示它们的文本在字符层面相等，此时这两个行被视为副本。
2. 它的工作方式类似于 `dedupe_records`，其中 `_hash` 是唯一的 `by` 字段：`partial` 会在其切片内通过 `dedupe_rows` 移除副本（受限内存，溢出文件写入本地磁盘），`combine` 会在所有切片的幸存行上运行相同操作，按成员顺序进行。最终结果等同于对所有项进行一次遍历。
3. `keep: first` 保留按项键顺序的第一个副本，`keep: last` 保留最后一个副本。保留的行会保持其原有顺序。
4. 在写入之前会移除 `_hash` 字段，除非启用了 `add_hash`。项字段 `duplicates` 会统计被移除的行数。

**实际应用**
- 任何规模的数据都适用：仅需在内存中保留哈希值，行数据通过溢出文件处理。
- 文本缺失或为空的行都会具有相同的哈希值（即空文本的哈希值），因此只会保留其中一行。
- 如果输入列名为 `_hash`，则会被新生成的哈希值替换（除非启用了 `add_hash`，否则该列会被移除）。
- 空格或大小写差异会导致两个文本被视为不同：请先运行 `curator_text_modify` 进行处理。
- 在步骤上启用 **分组** 时，副本仅在每个组内进行查找。

```yaml
steps:
  dedupe:
    operator: curator_text_exact_dedup
    inputs: [filter]
    params: {keep: first, add_hash: true, format: parquet}
```

## 文档：PDF 示例算子

### pdf_tools：用于 PDF 流的四个小算子
*包* · `pdf_tools/ops.py`

一个包含四个算子的包，用于示例 OCR 流。它们的运行顺序为：`pdf_text`（映射），`md_chunker`（分割），`chunk_score`（映射），`fix_ocr`（映射）。这些是简单的示例：每个类处理一个项（或一个批次），并且不包含平台相关的底层实现。

#### pdf_text：PDF 转 Markdown
*映射* · 类 `PdfText`

**代码**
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

`setup` 每个 worker 运行一次。`process` 会将 PDF 作为文件句柄获取，读取其所有字节（将整个 PDF 加载到内存中），提取每一页的文本并用空行连接起来。如果启用 `page_marker`（默认为 true），每页开头会带有 `<!-- page N -->`。

- 它仅读取文本层。如果是仅包含图像的扫描页，该页会返回空文本。如需进行真实 OCR，需将 `process` 替换为 OCR 引擎，并为该步骤分配 GPU。
- 它是确定性的：相同的 PDF 会生成相同的文本，因此在重新运行时会使用缓存。
- 如果 PDF 损坏，会引发错误：该条目在步骤重试后失败，而其他条目会继续执行。

#### md_chunker: 将 markdown 分块
*Split* · 类 `MdChunker`

**代码**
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

`process` 是一个生成器：每个 `yield` 生成一个子项。它会将段落添加到当前块中，直到下一个段落会导致超过 `max_chars`（默认值为 600），然后开始一个新的块。

- 一个段落永远不会被截断。一个长度超过 `max_chars` 的段落会成为一个单独的块。
- 平台会为每个子项分配其父项的键（作为字段 `doc`）以及其位置（`idx`）。这些信息允许 `group_by: doc` 和 `merge_*` 算子将这些部分重新组合在一起。
- 每个块都是一个独立的小项，因此一个大文档意味着很多项。这就是目的：后续步骤可以在这些块上并行运行。

#### chunk_score: 评估一个块的 OCR 质量
*Map, batch* · 类 `ChunkScore`

**代码**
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

每个可疑的单词会消耗固定的0.25分，再加上该段落中单词的份额，因此一个错误就已经让得分低于0.75。一个干净的段落得分为1.0，而一个没有单词的段落得分为0.0。该方法是`process_batch`：它在一个调用中获取整个批次的段落，并返回带有`score`字段的相同段落。平台将这个小数值`score`作为项目字段保存，因此流程可以使用`when: score < 0.7`来触发。

- 这是一个快速的经验法则，而不是语言模型：它只了解`rn`检查中内置的短单词列表（`COMMON`）。
- 它不会改变文本，因此成本低廉且确定性高。
- 如果一个段落导致整个批次失败，平台会逐个重试段落，因此只有那个有问题的段落会失败。

#### fix_ocr: 修正典型的OCR错误
*Map* · 类 `FixOcr`

**代码**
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

`process` 首先应用两个文本模式，然后对每个单词进行修正，最后计算有多少单词与原始文本不同。它返回包含新 `text`、`corrected: true` 和 `changes` 的块。

- 它是大型语言模型（LLM）校正器的替代品。规则较为粗略：`0` 到 `o` 的转换也会更改类似 `A10B` 这样的代码。
- `rn` 只有在结果为已知单词时才会变为 `m`，因此 `dictionary`（额外单词，以小写形式进行比较）扩展了它能修正的内容。
- `changes` 仅作为提示：当连字符修正将两个单词合并为一个时，两个单词列表的长度会不同，配对也会发生变化。
- 典型用法：仅在弱块上运行，通过步骤中的 `when: score < lookup.threshold` 进行控制。跳过的块保持不变。

**一个使用所有功能的流程**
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

## GPU上的模型：text_models和topic_classify算子

一个包 `text_models`，包含三个运行模型的算子（`text_models/ops.py`）。它们共享来自IDCP运行时的两个辅助模块 `idfp/models.py`，每个工作节点镜像都包含该模块（本部分末尾的包 `topic_classify` 使用第一个）：

**模型的来源：`local_model(ctx, ref)`**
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

1. 文件夹的 **签名** 来自其文件名和指纹（etags）。上传一个修改过的模型会使签名发生变化：下一步会复制新文件；旧文件会被删除。
2. **锁** 使得同一台机器上的演员（actors）相互等待：第一个进行复制，其余的会查找 `.complete`。
3. 文件以 8 MB 的块进行复制（`ctx.storage.open`），因此几个 GB 的模型不需要额外的内存。

**使用哪个设备: `device(choice)`**: `auto` 在 PyTorch 检测到 GPU 时会使用 `cuda`，否则使用 `cpu`。Ray 仅显示 **它已保留的 GPU**（`CUDA_VISIBLE_DEVICES`），因此 `cuda` 始终指的是 *当前步骤* 的 GPU。如果没有可见的 GPU 而使用 `cuda`，则会提示该步骤需要 *每个任务的 GPU* 1。

### text_embed: 每行一个向量
*Map* · `text_models/ops.py` · 1 GPU

**代码**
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

### text_classify: 每行一个标签和一个分数
*Map* · `text_models/ops.py` · 1 GPU

**代码**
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

1. 任何 Hugging Face *sequence-classification* 模型都可以使用：模型自身的配置会说明它有多少个输出以及它们的名称（`id2label`）。
2. **两种类型的模型。** 一个输出的模型会给出一个分数（例如 fineweb-edu-classifier：教育价值 0 到 5）：
   `score_field` 会获取该值，`label_field` 会获取四舍五入后的值。多个输出的模型会给出类别：
   `label_field` 会获取最可能的类别，`score_field` 会获取其概率（softmax），`scores_field` 会获取所有概率值。
3. 在 GPU 上运行时，模型会以半精度（float16）运行：速度提升一倍，内存占用减半，分数与全精度相比仅在小数点后第三或第四位有所不同。
4. `inference_mode` 会关闭所有仅用于训练的功能。

**实际应用**
- 超过 `max_length` 个 token 的文本会被截断；分数则判断文本的开头部分。
- 行以 `batch_size` 的批次发送，并填充到最长的文本长度：不同长度的行会浪费一些 GPU 时间，但在这种规模下是可以接受的。

### semantic_dedup: 移除近似重复项
*聚合* · `text_models/ops.py` · 1 GPU

**代码**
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

1. 近似重复项需要将**每一行**与**之前的所有行**进行比较，因此切片（`partial`）仅收集行；比较操作在 `combine` 中进行一次。
2. 第一次处理仅保留向量在内存中，而不是行（一行可能很大；一个向量是 `dim` × 4 字节）。第二次处理会从切片文件中再次流式读取行。
3. 比较操作在 GPU 上以块为单位（`block_rows`）按列分块进行矩阵乘法，因此内存保持在块 × 65,536 相似度，无论行数多少。
4. **贪心且按顺序处理**：一行只有在**被保留**的行才是重复项。在链式关系 A ≈ B ≈ C 中，如果 A 和 C 不相似，B 会被丢弃（与 A 相似），而 C 会保留（仅与 A 和被保留的行进行比较）。因此，每个被保留的行都是其组中的第一个，且两个被保留的行之间相似度永远不会超过阈值。
5. 相似度计算使用 float32 类型，并在 GPU 上进行，因此 `threshold: 1.0` 可靠地找到完全相同的向量。

**实际应用**
- 使用 `action: mark` 时，不会删除任何行：查看样本的 `similarity` 来选择阈值，然后切换到 `drop`。
- 缺失向量或类型错误的行始终被保留，并计入 `without_vector`。
- 来自不同模型的向量无法进行比较：当它们的长度不同时，该步骤将停止。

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

### topic_tasks 和 topic_classify：用于GPU上网页文本的主题
*源 + 映射，批量* · `topic_classify/ops.py`（以及 `data.py`，`producer.py`，`worker.py`，`model.py`）· 每个actor使用1个GPU

一个包 `topic_classify`，**就是** topic_classify 程序：一个独立程序，用于在多个GPU上对大量网页文本进行分类，使用模型 WebOrganizer/TopicClassifier-NoURL（24个主题）。在该程序中，`make_tasks.py` 将文件切分为任务并填充 Redis 队列，每个GPU有一个GPU工作者从队列中获取任务。在 IDCP 中，`topic_tasks` 创建任务（每个任务一个条目），`topic_classify` 在 Ray actor 中运行程序的 GPU 工作者，每个 actor 使用一个 GPU。文件 `data.py`，`producer.py`，`worker.py`，`model.py` 和 `metrics.py` 是程序自身的代码；IDCP 进行的修改在这些文件中标记为 `IDCP:`。参数、结果列以及如何调整运行规模在 [标准算子](/docs/standard-operators) 中，*topic_tasks 和 topic_classify*；如何使用它们在 [主题分类](/docs/topic-classify) 中。

#### topic_tasks: 将文件切分为任务

**代码**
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

1. `find` 列出 `backend`/`prefix` 下匹配 `include` 且不匹配 `exclude` 的文件。每次最多处理 `threads` 个文件，`file_tasks` 会打开一个文件并仅读取其页脚（`ParquetFile(...).metadata`），该页脚说明每个行组有多少行。
2. 它会将行组添加到当前任务，直到任务包含 `target_rows` 行或更多，然后开始一个新的任务。因此，任务总是由完整的行组组成，`row_offset` 记录其在文件中的第一行位置。
3. 任何非 `.parquet` 的文件都会被当作 JSON Lines 处理，每个文件对应一个任务，`rows: -1`（未知）。
4. 每个任务会变成一个 `NewItem`。其 `uri` 是源文件本身：没有进行复制。任务描述会通过 `meta` 传递，指纹是文件指纹、任务和 `target_rows` 的哈希值。

**实际应用**
- 列出文件速度快：每个文件只需读取一次页脚，而不是数据本身。
- 指纹使缓存按任务工作：相同 `target_rows` 且未更改的文件会生成相同的任务和指纹，因此 `topic_classify` 可重用其结果。
- 此处不会检查列。没有文本列的文件会像其他文件一样被列出，但在 `topic_classify` 中会失败（见下文）。
- 没有 `partitions()`，因此整个列出过程是一个任务。

#### topic_classify: 一个GPU actor运行程序的worker

**代码**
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

`GpuWorker` (`worker.py`) 是程序的 `main()` 被封装成一个对象，该对象在 actor 的生命周期内一直存在。当它启动时：

1. 启动 `tok_workers` 个 **分词进程** (`producer.tokenizer_main`)，每个进程都有自己的分词器副本；
2. 将模型加载到 actor 的 GPU 上 (`model.load_model`：使用 bfloat16，当可以导入 xformers 且 `no_mem_eff` 关闭时使用 xformers unpadding)；
3. 启动四个线程：一个用于记录哪个分词进程处理了哪个任务，一个 **固定内存** 线程将分词后的批次移动到固定内存（便于快速复制到 GPU），一个 **GPU 循环** 线程，以及一个 **写入器** 线程。

`run(tasks)` 将任务放入 actor 自己的队列中 (`taskqueue.LocalTaskQueue`，替代 Redis)，并等待每个任务被写入或失败。

**一个分词进程** (`producer.py`，简写版）：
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

- 每个流程处理**一个完整的任务**，仅读取任务的行组中文本列和保留的列。
- 文本在分词前会被截断为 `max_len × chars_per_token` 个字符（成本较低），然后分词器再将其截断为 `max_len` 个标记。
- 按长度排序意味着一个批次中的文本长度大致相同，因此填充量较少。长文本会产生小批次，短文本会产生大批次，始终大约为 `token_budget` 个标记。
- 每个批次都会携带其文本的行号，以便之后恢复顺序。
- 如果出现任何错误（如缺少列、文件损坏），流程会将任务标记为失败并处理下一个任务。如果一个流程崩溃，pin 线程会重新启动该流程，并将其任务标记为失败。

**GPU 循环**（`worker.py`，简写版）：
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

循环永远不会等待复制：它首先启动下一个批次，然后在之后收集上一个批次的结果。  
当任务的最后一批次在 (`"end"` 说明预期的数量) 时，任务会进入 **writer**：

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

**数据来源与去向**
- 任务的文件通过 IDCP 存储 (`Storage(cfg["storage"])`, 与步骤相同的后端) 被分词进程读取，因此任何后端都可以工作。
- 模型文件夹来自 `idfp.models.local_model`: 一个在镜像中构建的副本 (`/opt/idcp-models/<name>`)，当它与存储中的文件匹配时，否则每个机器在模型缓存中有一个副本 (`~/.cache/idfp/models`, 或 `IDFP_MODEL_CACHE`)，由第一个 actor 创建，其他在同一台机器上的 actor 等待。`model.py` 使用 `local_files_only=True` 和 `trust_remote_code=True` 加载它：模型的代码是该文件夹中的 `modeling.py`，不会下载任何内容。
- 结果写入步骤的文件夹：当流程设置了一个输出文件夹时，写入该输出文件夹，否则写入运行的工作区。

**实际应用**
- **任务失败只影响其对应项。** `run` 返回该任务的异常和其余已写入的结果。当有多个项时，`process_batch` 会引发异常，平台会一次处理一个项：已写入的任务来自 `_done`，不会再次分类；失败的任务会再次返回其错误，其项会失败（并像其他失败项一样重试）。
- **缺少文本列的文件** 会使其所有任务都失败，错误为 *KeyError: text column 'text' not in [...]*。在 `topic_tasks` 上使用 `include`/`exclude` 选择文件，或设置 `text_col` 为实际的列名。
- **批次大小很重要。** `run` 会等待一次调用的所有任务，每个分词进程处理一个任务，因此当批次大小低于 `tok_workers` 时，一些进程将无事可做。日志中的 `gpu_busy`（每 `log_every` 秒一次）会显示 GPU 是否在等待它们。
- **需要 GPU**：`GpuWorker` 始终使用 `cuda` 设备 0，这是 Ray 分配给 actor 的 GPU。
- **transformers 5**：`model.restore_buffers` 重建 transformers 5 在加载此模型代码时留空的旋转位置表和位置编号，与 transformers 4 构建它们的方式完全相同；在 transformers 4 下它不会做任何事情。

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

# 標準オペレータ: どのように動作するか
<!-- translation: source=e12db5f226528808 machine -->

このページでは、IDCPに標準で含まれるすべてのオペレータについて説明しています。Pythonコード、各部分の役割、データの入力元や出力先、そしてそれらを使用した際の意味をすべて紹介しています。エンジニアがステップが正確に何を行うかを知りたい場合、または独自のオペレータを作成する際の実例を必要とする場合に役立ちます。各オペレータのパラメータや、どのオペレータを使用すべきかについては、[Standard operators](/docs/standard-operators) に記載しています。オペレータの一般的な書き方については、[Writing operators](/docs/writing-operators) を参照してください。

すべてのオペレータの完全なコードもIDCP内で確認できます。**Operators** から開き、そのページではコードと宣言が並べて表示され、パッケージ内の各ファイルごとにボタンが用意されています。ここに掲載されているコードは、プラットフォームに含まれるバージョンのものです。管理者がより新しいバージョンを公開している可能性もあります。

## このページを読む前に：プラットフォームがオペレータを呼び出す仕組み

すべてのオペレータはPythonのクラスです。プラットフォームはサーバーから直接オペレータを呼び出すことはありません。代わりに、Rayワーカーがクラスを読み込み、そのメソッドを呼び出します。ステップの**shape**（形状）によって、どのメソッドが呼び出されるかが決まります。

| Shape | ワーカーが呼び出すメソッド | 入力 | 出力 |
|---|---|---|---|
| **source** | `partitions(ctx)` 1回、その後 `list(partition, ctx)` が各パーティションごとに並列で呼び出される | なし | 実行のアイテム (`NewItem`) |
| **map** | 1アイテムごとに `process(value, ctx)`、またはバッチごとに `process_batch(values, ctx)` | 1アイテムの入力 | 1アイテムの出力 |
| **split** | `process(value, ctx)` が呼び出され、複数の値を返す | 1アイテム | 1つの子アイテムごとに返す |
| **merge** | `process(group, ctx)` | 1つの親の子アイテム | 1つの出力 |
| **aggregate** | `process(group, ctx)`、またはスライスごとに `partial(group, ctx)` と、`combine(parts, ctx)` | 全てのアイテム、または1つの `group_by` グループ | 1つの出力 |
| **sink** | `process(value, ctx)` | 1アイテム | 実行外に書き込まれた内容の小さな確認情報 |

クラスに `setup(ctx)` が存在する場合、各ワーカーに対して1回呼び出されます。`self.p` にはステップのパラメータ（宣言されたデフォルト値が埋め込まれたもの）が格納されています。`ctx` は実行にアクセスするためのインターフェースを提供し、ストレージ、データソース、サーバー（`ctx.api`）、ログの取得が可能です。プラットフォームは各出力を実行のワークストレージに書き込み、そのハッシュ（フィンガープリント）を保持します。後続の実行では、このハッシュを比較して再利用可能な内容を判断します。詳細については、[Writing operators](/docs/writing-operators) の *Which methods to write* を参照してください。

## ソース

### asset_items: エクスポートされたデータセットのアイテムを読み込む
*ソース* · `asset_items/ops.py`

別のフローがエクスポートした**データセットのアイテム**を読み込み、一つのフローが別のフローの結果から継続するようにします。これはストレージからファイルを読み込むのではなく、サーバーにデータセットバージョンのアイテムを尋ねます。

**コード**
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

1. `partitions()` は、アイテムの数を知るために1つのアイテムだけを要求し、リストをページに分割します。各数字はページの開始位置です。ドライバーは複数のワーカーで同時にページ一覧をリストアップできます。
2. `list(skip)` は1つのページを要求し、エクスポートされたアイテムをこの実行のアイテムに変換します。

**データの出所**。`ctx.api.asset_items(...)` は、`GET /internal/assets/<name>/versions/<version>/items` にサーバーを呼び出します（`server/src/services/runs.js`、`assetItems`）：

1. データセットバージョン（`latest` = 最も高い番号）を見つけます。データセットバージョンは、どの実行でどのステップによって生成されたかを記録します；
2. そのステップの完了したアイテムをレジスタから取得し、キーの順序でページ単位で返します（`skip`、`limit`）、集計ステップの部分的なスライスは除きます；
3. 血縁関係を記録します：「この実行とステップはデータセット D、バージョン N を読み込みました」（`latest` は実際の番号として保存されます）これは血縁関係ページに表示されます。

**実際の運用**
- **コピーなし。** アイテムはプロダクター実行の出力ファイルを指しています。次のステップはプロダクターのワークストレージからそれらを読み込みます。データセットがまだ読み込まれている実行を削除しないでください。
- **キャッシュはフロー全体で動作します。** フィンガープリントはプロダクターの出力ハッシュです：プロダクターの出力がキーごとに変化しなければ、`asset_items` の後のステップは以前の結果を再利用します。
- **`latest` または数字。** `latest` は各実行で最新のエクスポートを追跡します。固定の数字（`version: 3`）は、正確に再現可能な結果を提供します。
- **フィールドは継承されます**：読み取りフローでの条件や `group_by` は、プロダクターが設定したフィールドを使用できます。
- 例：フロー A はステップ `chunks` をデータセット `doc-chunks` としてエクスポートします。フロー B はこれを起点にします（`doc-chunks` にセンサーを設置すると、A が新しいバージョンをエクスポートするたびにフロー B を開始できます）。
  ```yaml
  steps:
    chunks:
      operator: asset_items
      params: { asset: doc-chunks, version: latest }
    score:
      operator: my_scorer
      inputs: [chunks]
  ```

### list_files: ストレージフォルダ内のファイル一覧を取得
*ソース* · `list_files/ops.py`

ストレージバックエンド（cold, warm, hot, ...）のフォルダを任意の深さまで探索し、ファイルごとに1つの項目を作成します。何も読み込まれません：項目はファイルへの参照のみを示します。

**コード**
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

プラットフォームは最初に`partitions()`を呼び出します。これはルートフォルダと各トップレベルのサブフォルダそれぞれに対して1つのパーティションを返します。その後、各パーティションに対して`list(partition, ctx)`を呼び出します。これにより、大きなツリー構造も並列でリスト化されます。ルートパーティションの場合、その中に直接含まれるファイルのみがリスト化され、各サブフォルダは完全に巡回されます。

`list()`は`include`に一致し、`exclude`に一致しないファイルのみを保持し、それぞれに対して1つの`NewItem`を生成します。キーは相対パスであり、ファイル`scans/a/b.pdf`はキー`a/b`となり、後のステップでは同じフォルダ構造を保持します。`uri`はファイルへのポインタであり、`fingerprint`はファイルのETag（バックエンドにETagがなければサイズと変更日時）です。

**データの出所と行き先**
`ctx.storage`はワーカーのストレージレイヤー（`idfp/storage.py`）です。`files()`と`find()`はバックエンド（S3、ローカルディスクなど）にリストの取得を依頼し、ファイルの内容をダウンロードしません。ドライバーは生成されたアイテムを収集し、サーバーに送信します（`POST /internal/runs/:id/steps/:step/source-items`、`server/src/services/ledger.js`内の`addSourceItems`）。サーバーはこれを完了アイテムとして保存し、出力としてファイルそのものを保持し、次のステップに渡します。すべてのパーティションが完了した後、ドライバーは`.../listed`を呼び出します。

**実際の動作**
- コピーなし：次のステップはファイルが置かれている場所から読み込みます。ランのワークエリアにコピーしたい場合は、[stage](#stage-copy-a-file-into-the-run)を使用してください。
- フィンガープリントはキャッシュが参照するものです。変更されていないファイルはフィンガープリントを保持し、後のステップで以前の結果を再利用できます。変更されたファイルは再度処理されます。
- 存在しないフォルダは空リストを返し、エラーは出ません。
- `include`と`exclude`は`prefix`に対する相対パスにマッチされ、`**`は任意の深さを表します。
- アイテムメタには`size`、`ext`、`name`があり、後のステップで条件として使用できます。

```yaml
steps:
  files:
    operator: list_files
    params: { backend: cold, prefix: scans/, include: ["**/*.pdf"] }
```

### datasource_files: ファイルデータソース内のファイル一覧
*ソース* · `datasource_files/ops.py`

`list_files`と同じ考え方ですが、ファイルは登録済みデータソース（S3、SFTP、SMB、WebDAVなど）に存在し、ストレージバックエンドではなく、ワーカーによって後で読み込まれる1項目ずつです。

**コード**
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

**データの出所 / 行き先**
`ctx.datasource()` (in `idfp/runtime/host.py`) checks that the name is allowed, finds the data source's settings in the run context (loaded once from the server at run start, secrets included) and opens a connector with `connectors.connect()` (`idfp/connectors/`). Connections are cached per process. Allowed means: named in the step's `params.datasource` or listed in `uses`; otherwise a `PermissionError` is raised. When a later step opens such an item, `connectors.read_uri()` reads the bytes from the data source on demand. Items are registered at the server in the same way as for `list_files`.

**実際の動作**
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

### datasource_read: データソースから行を読み込む
*ソース* · `datasource_read/ops.py`

テーブル、コレクション、インデックス、キュー、またはAPIからデータを読み込みます。各項目はデータの1つのパーティション（行のページ、キー範囲、Parquet行グループ、トピックオフセットの範囲）です。行は項目にコピーされません。

**コード**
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

## サイクス: 実行の外にデータを書き込む

### datasource_write: データソースに行を書き込む
*サイクス* · `datasource_write/ops.py`

入力ファイルの各行をデータソースに書き込みます。データソースはテーブル、コレクション、インデックス、ベクトルストア、トピック、またはフォルダです。これはサイクスであり、フローに新しいデータを追加しません。出力は小さな受領書です。

**コード**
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

`process` は入力項目ごとに1回呼び出されます。`item.rows()` は入力ファイル（JSON Lines、CSV、Parquet など）の行をストリーム処理し、メモリよりも大きなファイルでも問題ありません。行は `batch`（デフォルトは 1000）ごとにバッチに集約され、それぞれ `conn.write(spec, rows)` に送られます。オペレータは任意で、行の位置（`row_number_field`）とアイテムキー（`item_field`）をすべての行に追加できます。返された辞書は、アイテムの JSON 出力として保存され、`{"target": ..., "written": N}` の形式になります。

**データの出所と行き先**
`conn.write()` は、接続子自身の書き込み（`idfp/connectors/`）であり、データベースのバルクアップサートまたは挿入、検索エンジンのインデックスリクエスト、トピックのパブリッシュ、ファイルソースのファイルなどです。プラットフォームは行を他の場所にコピーしません。受領JSONは実行のワークエリアに保存され、実行のステップ詳細に表示されます。

**実際の運用**
- `key` が設定されている場合、デフォルトモードはアップサートであり、再試行されたバッチが重複を生じません。シンプルな挿入やキューのパブリッシュは、失敗後にバッチを2回書き込む可能性があります（少なくとも1回の保証）。
- `"{file}"` などのテンプレートターゲットを使用して、各入力ファイルを個別のテーブルまたはコレクションに書き込むことができます。
- `row_number_field` と `item_field` の組み合わせは、すべての入力ファイル全体で一意のキーを提供します。
- `deterministic = False` は、入力が変化しなくても毎回書き直すことを意味します。
- バッチが失敗した場合、アイテムは失敗し再試行されます。すでに書き込まれたバッチは保持されます。これがアップサートが安全である理由です。

```yaml
steps:
  save:
    operator: datasource_write
    params: { datasource: reports-db, target: "{file}", key: [id], batch: 2000 }
```

### datasource_upload: ファイルデータソースへのファイルアップロード
*Sink* · `datasource_upload/ops.py`

入力ファイルを、S3、SFTP、SMB、WebDAVなど、ファイルデータソース全体としてコピーします。行単位ではなく、ファイル全体として処理します。

**コード**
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

ターゲットパスは `<path>/<run id>/<key><ext>` であり、`run_folder` が false の場合は run フォルダを省略します。拡張子は `ext` から取得します。それ以外は入力ファイルのアドレスから、それもなければメタデータから取得します。`Written` はプラットフォームにオペレータが出力データを自身で保存したことを伝えます。アイテムの結果は新しい `ds://` アドレスとバイト列の SHA-256 になります。

**データの出所 / 行き先**
`write_bytes` はコネクタ（`idfp/connectors/`）によって実装され、ファイルをプロトコルとともにリモートシステムに送信します。ランの台帳は `ds://` アドレスをアイテムの出力として記録します。

**実際の運用**
- `publish_files` とは異なり、ファイルはメモリ全体に読み込まれます（`read_bytes`）。非常に大きなファイルには使用しないでください。
- `run_folder: true` の場合、各ランで新しいフォルダが作成され、古い結果が保持されます。`false` の場合、同じキーで以前のファイルが上書きされます。
- いつも実行されます（`deterministic = False`）；入力が変更されていない場合でも再度アップロードされます。
- 入力はファイルでなければなりません。行データの場合は `datasource_write` を使用してください。

```yaml
steps:
  send:
    operator: datasource_upload
    params: { datasource: partner-sftp, path: outgoing/, run_folder: false }
    uses: [partner-sftp]
```

### publish_files: ファイルをバージョン管理されたフォルダに公開
*Sink* · `publish_files/ops.py`

各入力ファイルを、ストレージバックエンド（デフォルトではホットティア）の `<backend>/<path>/<run id>/` にコピーします。ファイル名は `<key><ext>`（デフォルトの `layout: tree`）またはキーの `/` を `-` に置き換えた形式（`layout: flat`）で、すべてのファイルが1つのフォルダに配置されます。各実行には独自のフォルダが作成されます。

**コード**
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

ターゲットアドレスは、バックエンド、パス、ランID、アイテムのキーから構成されます。`tree`の場合は、`list_files`からのキーのフォルダ構造（または`split_parquet`からの`<file>/<piece>`）が保持されます。`flat`の場合は、キーが1つのファイル名になりますので、すべてのファイルがランのフォルダに配置されます：1つのテーブルの部分が1つのフォルダに配置されます。`ctx.storage.copy()`は、最も効率的な方法を自動的に選択します：1つのディスクのフォルダストレージでは**ハードリンク**（同じデータの別名：瞬時に完了し、追加のスペースは必要ありません；IDCPはファイルを場所に直接変更しないので、これは安全です）、1つのS3サーバーでは**サーバーサイドコピー**（サーバーがコピーを行い、ワーカーを通じてデータが流れない）、それ以外の場合は、ソースをチャンク単位で読み込み、ターゲットに一時的な名前またはマルチパートアップロードで書き込みますので、リーダーは半分のファイルを読み込むことはありません。このメソッドはSHA-256を返します。リンクまたはサーバーサイドコピーの場合は、ソースのコンテンツのID（`link:…`、`s3copy:…`）を返します。`Written`は、このターゲットをアイテムの出力として設定します。

**データの出所と行き先**
関与するのはストレージレイヤーのみ（`idfp/storage.py`）です：ソースとターゲットは異なるバックエンドにいても構いません。オペレータからサーバーへの呼び出しはありません。サーバーはステップと同様に、出力アドレスを記録します。これが、公開されたファイルがフローの結果として表示される仕組みです。

**実際の運用**
- コピーはストリーム処理されるため、ファイルサイズは問題になりません。
- すべてのランは新しい`<run id>`フォルダを作成するため、以前の結果は利用可能です。消費者がどのバージョンを読み込むかを選びます。
- `deterministic`はデフォルト値（`True`）のままにします。これによりキャッシュが有効になり、変更されていない入力は以前の受領を再利用します。これは以前のランのフォルダにポイントし、再度コピーされることはありません。
- デフォルトのバックエンドは`hot`です。別のバックエンドを使用する場合は`backend`を設定してください。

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

## ファイルとウェブ

### ステージ: ファイルを実行の作業エリアにコピー
*マップ* · `stage/ops.py`

各入力ファイルを現在の場所（通常は冷蔵ストレージ）から、実行の温かい作業エリアにコピーします。キーと拡張子は変わりません。

**コード**
```python
class Stage(Operator):
    input_kind = "file"
    output_ext = "same"

    def process(self, item, ctx):
        uri = ctx.output_uri(item.key, (item.meta or {}).get("ext") or uri_ext(item.uri) or ".bin")
        return Written(uri=uri, sha=ctx.storage.copy(item.uri, uri))
```

`ctx.output_uri(key, ext)` は `<step folder>/<key><ext>` を返します（`ctx.step_dir` はフローが設定した場合、`<backend>:<path>/<run id>` で、それ以外は `<run_root>/<step id>`）。例えば `idfp://warm/runs/<run id>/stage/a/b.pdf` です。このファイルは `ctx.storage.copy()` でその場所にストリームされ、アイテムの出力はこの新しいアドレスになります。メタ情報もしくはファイルアドレスに拡張子がなければ `.bin` が使用されます。

**実際の使い方**
- 後続のステップで速いローカルコピー（ウォームストレージ）が必要な場合、またはソースが実行中に変更または消失する可能性がある場合に使用します。
- `stage` を使用しない場合、後続のステップは元のファイルを直接読み込みます。ほとんどのフローでは必要ありません。
- コストはすべてのファイルの完全なコピー1回です。ストリーム処理なので、メモリにサイズの問題はありません。
- 出力は同じキーを持つため、すべてのダウンストリーム処理は入力フォルダツリーを依然として反映します。

```yaml
steps:
  files:
    operator: list_files
    params: { backend: cold, prefix: scans/ }
  local:
    operator: stage
    inputs: [files]
```

### ファイル情報: 各ファイルを記述
*マップ* · `file_info/ops.py`

各入力ファイルに対して、サイズ、SHA-256、タイプ、行数を含む1つのJSONドキュメントを書き込みます。Parquetファイルにはテーブルのサマリーも含まれます。`records: true`を指定すると、すべてのレコードもリストされます。

**コード**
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

ファイルは1MBずつ読み込まれ、ハッシュ値、サイズ、改行数、「ゼロバイトを含むか」のフラグが収集されます。ファイルの種類は最初のバイト（マジックナンバー）から、その後はファイル名から取得されます。Parquetの場合、フッターのみが読み込まれます（`pyarrow.parquet.ParquetFile(...).metadata`）、したがってデータ自体はロードされません。

`records`が指定されていない場合、返された辞書はプラットフォームによって`<key>.json`として書き込まれます。`records: true`が指定されている場合、オペレータは一時的なローカルファイルにJSONを構築し（任意のサイズのテーブルでも対応可能）、`ctx.storage.write_file_atomic()`でアップロードし、`Written`を返します。`summarize_fields`（デフォルトは`text`）に含まれる長いテキストフィールドは、`{chars, preview}`に置き換えられます。

**実際の使い方**
- 入力ファイルの最初の確認に有用です：どのファイルが空、バイナリ、または予期しない形式か。
- 拡張子よりもコンテンツの内容を信頼するタイプチェック（PDFが`.txt`として名付けられてもPDFとして報告される）。
- `lines`はテキストファイルにのみ表示され、`table`はParquetにのみ表示される。
- 大きなテーブルに対して`records: true`を指定すると大きなJSONファイルが生成されるため、`summarize_fields`を使用してサイズを小さくする。
- `record_link`は各レコードに`link`を追加し、例えばそのレコードのために別のステップで作成されたファイルへのリンクを提供します。テンプレートに存在しない名前は空のテキストになります。

```yaml
steps:
  info:
    operator: file_info
    inputs: [files]
    params: { records: true, summarize_fields: [text], preview_chars: 120 }
```

### unzip_files: zipアーカイブを展開
*Split* · `unzip_files/ops.py`

各`.zip`入力に対して、アーカイブ内のすべてのファイルに対して1つの新しいアイテムを生成します。メンバは実行の作業エリアに書き込まれます。

**コード**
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

`item.local_path()` は、アーカイブがリモートの場合、そのアーカイブをノードローカルのキャッシュにダウンロードします。これは zip 形式がランダムアクセスが必要なためです。チェックに通過した各メンバーは `<run_root>/<step id>/<archive key>/<path>` にストリームされ、`NewItem` が生成されます。このステップが `split` であるため、プラットフォームは各 `NewItem` をアーカイブ項目の子として記録します。それ以上の処理は行いません。ファイルはすでに存在しています。

**実際の動作**
- キーは `<archive key>/<member path>` であり、同じメンバー名を持つ2つのアーカイブは衝突することはありません。
- `..` が含まれるパス、絶対パス、`__MACOSX/` は静かにスキップされます。これにより、作業フォルダの外に書き込もうとするアーカイブを防ぎます。
- `max_mb`（デフォルト値 4096）は、保持するメンバーの解凍後のサイズをカウントします。この値を超えるとステップは失敗します。これにより、zip ボムの攻撃を防ぎます。
- フィンガープリントはメンバーの SHA-256 であり、次のステップでファイルごとにキャッシュが可能になります。
- サポートされているのは `.zip` です。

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

### zip_files: グループ内のアイテムを1つのzipファイルにバンドル
*Aggregate* · `zip_files/ops.py`

グループ内のすべてのアイテムを1つの`.zip`ファイルにまとめます。各エントリの名前はアイテムのキーになります。

**コード**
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

アグリゲートステップは、1つのアイテムではなく`Group`を受け取ります。`group.items()`はメンバーを走査し、プラットフォームはサーバーからページ単位で取得します（`GET /internal/runs/:id/steps/:step/members`、`ledger.aggregateMembers`によって処理）、したがってグループはメモリよりも大きい場合があります。各メンバーは8MBずつローカルのテンポラリーファイルとしてzipにコピーされ、メモリ使用量が小さくなります。その後、`_store_temp`は`write_file_atomic`を使用して`<run_root>/<step id>/<group key>.zip`にzipファイルをアップロードし、テンポラリーファイルを削除します。結果には`files`と`bytes`というフィールドがあります。

**実際の運用**
- ステップに`group_by`がなければ、すべての入力が1つのzipファイルにまとめられます。`group_by`があると、グループ値ごとに1つのzipファイルが作成されます（グループキーがzipファイルの名前になります）。
- エントリ名はアイテムキーです。キーに拡張子がない場合、アイテムのメタデータまたはアドレスから拡張子が追加されます。
- ファイルがないアイテム（`uri`が空の場合）はメッセージなしでスキップされます。
- `max_mb`（デフォルトは2048）は展開後のメンバーのサイズ合計を制限します。この値を超えるとステップは失敗し、zipファイルは保存されません。
- zipファイルは最終的に完了するまで完全ではありませんので、失敗したステップは半分にしか書かれていないファイルを残しません。

```yaml
steps:
  bundle:
    operator: zip_files
    inputs: [reports]
    params: { max_mb: 1024 }
```

### http_request: ウェブAPIを各項目に対して呼び出す
*マップ、バッチ* · `http_request/ops.py` · バージョン 2.0.1

各JSON項目に対して1つのHTTPリクエストを送信します（URL、クエリ、ヘッダー、ボディに項目の値を使用）。サーバーがビジー状態または応答がない場合でも再試行し、応答を項目に追加します。

**コード**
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

## テーブルオペレータ

ここで紹介するほとんどのテーブルオペレータは、2つの小さなヘルパ関数を共有しています（同じコードが各 `ops.py` にコピーされています）：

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

`iter_rows` はファイル拡張子（または最初のバイトをスニフして）からリーダーを選択します。JSON 配列ファイルとデータベースのパーティションは全体として読み込まれ、それ以外はストリーム処理されます。`TableWriter` は JSON Lines および JSON を行単位で書き出します。CSV および Parquet はヘッダーを書き出す前にすべてのカラム名が必要なので、行はまずローカルのスプライルファイルに保存され、最終的なファイルは最後に構築されます。どの場合もメモリは小さく保たれます。`store` はファイルをアップロードし、`rows` フィールドを持つアイテムの結果を返します。

### clean_text: テキストの整理
*Map* · `clean_text/ops.py`

1 つのテキストファイルを入力として受け取り、1 つのクリーンなテキストファイルを出力します：ユニコード形式、行末、制御文字、スペース、空白行、ケース（大文字小文字）を整理します。

**コード**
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

### convert_records: テーブルのファイル形式を変換
*Map* · `convert_records/ops.py`

CSV、JSON、JSON Lines、またはParquet形式のテーブルを読み込み、同じ行を別の形式で書き出します。これは共有されたヘルパーの最小限の例です。

**コード**
```python
class ConvertRecords(_Table):
    params = {"format": param("parquet", enum=["jsonl", "json", "csv", "parquet"])}

    def process(self, item, ctx):
        return self.emit(item, ctx, self.rows(item, ctx))   # every row, unchanged
```

**どのように動作するか**  
`process` は行ストリームを直接 `emit` に渡します。どの行も変更されません。`emit` は `format` に応じて `TableWriter` を作成し、行をその中を通じて引き抜き、ファイルとして `<step>/<item key>.<ext>` として保存します。出力拡張子は `EXT` マップから取得されます（`.jsonl`、`.json`、`.csv`、`.parquet`）。

**実際の動作**  
- どのテーブルサイズでもメモリが小さく保たれるのは、行がストリーム形式で入出力されるためです。例外は JSON 配列ファイルで、`iter_rows` は全体を読み込みます。  
- CSV への出力: 列はすべての行で見られるフィールドで、最初に見られた順序で並びます。フィールドが欠如している行には空セルが割り当てられます。ネストされた値は JSON テキストとして書き出されます。  
- CSV からの読み込み: すべての値はテキストとして到着するため、`"17"` も出力ではテキストのままです。列に実際の型を割り当てるには、`reshape_records` と `cast` を使用します。  
- デフォルトは `parquet` であり、他のほとんどのレコードオペレータが `jsonl` をデフォルトとしている点が異なります。  
- 途中で何らかのエラーが発生した場合、部分的なテンポラリーファイルは削除され、出力は保存されません。

```yaml
steps:
  to_parquet:
    operator: convert_records
    inputs: [orders_csv]
    params: { format: parquet }
```

### derive_fields: テンプレートからフィールドを追加
*マップ* · `derive_fields/ops.py`

各行に新しいフィールドを追加します。新しいフィールドは、`"{first} {last}"` のようなテキストテンプレートや定数を使用できます。

**コード**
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

### filter_records: 条件に一致する行を保持または削除
*Map* · `filter_records/ops.py`

`where` 条件に一致する行のみを書き込みます（`keep: false` の場合は、一致しない行のみを書き込みます）。

**コード**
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

### flatten_records: オブジェクトを展開し、リストを1行ずつに変換
*Map* · `flatten_records/ops.py`

ネストされたオブジェクトを `a.b` などのフラットな列に変換し、リストフィールドを要素ごとに1行ずつに変換できます。

**コード**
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

### join_records: 他のテーブルから列を追加
*マップと照合* · `join_records/ops.py`

このステップのテーブルの各行に対して、別のステップのテーブル（照合対象）の一致する行を見つけ出し、そのフィールドを追加します。内部結合（inner join）または左結合（left join）として動作します。

**コード**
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

**データの出所と行き先**
右の表は `ctx.lookup` です。ステップが `lookup: {step: ..., match: all}` で宣言されている場合にのみ存在します（入力タブでテーブルを「Lookup（match all）」として選択）。プラットフォームはすべてのワーカーに `Lookup` オブジェクトを提供し、そのステップのすべての完了したアイテムを読み込みます。`records()` はすべての行を一度読み込み、メモリに保持します。`index(field)` はそのフィールドの値をテキストとして辞書に変換し、行のリストを対応付けます。制限: 50,000 行、200 MB のファイル。それ以上になるとステップが失敗し、`match field` を代わりに使用するように伝えます。出力は他のテーブルオペレータと同様に書かれます。

**動作方法**
1. ルックアップとキーを確認します。`on`、または `left_on` と `right_on` の両方が必要です。
2. インデックスを一度構築し、どのルックアップ列を追加するかを決定します。
3. 左の行をストリーム処理します。キーはテキストに変換されるため、`17` と `"17"` は一致します。キーがない行、または空のキーを持つ行は不一致とみなされます。
4. 名前衝突: 行にすでに存在するルックアップ列には `suffix`（デフォルトは `_right`）が付与されます。名前は最初の行で固定されるため、すべての出力行に同じ列が含まれます。
5. 結果は `rows` の隣に `matched` と `unmatched` のカウントを報告します。

**実際の運用**
- ルックアップテーブルはすべてのワーカーでメモリに収まる必要があります。小さな参照テーブルが理想的ですが、2つの巨大なテーブルは使用できません。
- 同じキーを持つ複数のルックアップ行は、複数の出力行を生成します（SQL と同様）。したがって、JOIN はテーブルをより大きくする可能性があります。
- `inner` はマッチしない行を削除し、`left` は追加されたフィールドに `null` を保持して行を保持します。
- キーはテキストとして比較されるため、`1` と `"1.0"` は一致しません。事前にキーをクリーンアップしてください（`reshape_records` と `cast` を参照）。
- デフォルトの `format: same` は入力のフォーマットを保持します（入力がデータベースパーティションであれば JSON Lines）。
- ルックアップが見つからない場合、ステップは即座にエラーメッセージとともに失敗します。

```yaml
steps:
  with_products:
    operator: join_records
    inputs: [order_lines]
    lookup: { step: products, match: all }
    params: { on: product_id, columns: [name, price], how: left }
```

### mask_fields: 敏感な値を隠す
*マップ* · `mask_fields/ops.py`

選択したフィールドの値をハッシュ、固定のマスク、または最後の4文字に置き換えます。

**コード**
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

### records_to_files: 1つのファイルごとに1つのレコード
*Map (複数のファイルを書き込みます)* · `records_to_files/ops.py`

テーブルの各行を個別にファイルとして書き込みます（例：1つのレコードごとに1つのMarkdownファイル）、そして書き込んだ内容のインデックスを返します。

**コード**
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

**データの出所と行き先**
`item.rows()` で行が読み込まれます。各ファイルは `ctx.storage.write_atomic` でストレージに直接書き込まれるため、読み込み側は半分にしか書かれていないファイルを見ません。パスは `<step>/<table key>/<name><ext>` です。返された辞書は JSON として保存され、各ファイルのサイズをリストアップします。

**動作方法**
1. 名前は `name_template` から取得されます。利用可能なのはトップレベルのスカラー場と `index`（行の位置）です。欠けているフィールドは空文字列になります。
2. `_safe` は、文字、数字、`_`、`.`、`-` 以外のすべての文字を `_` に置き換え、先頭と末尾のドットとアンダースコアをトリムし、120文字に切り詰めます。何も残らなければ、`record-000012` 形式の名前になります。
3. 本文はテキストの場合 `body_field` が使用されます。それ以外の場合は、全体の行が JSON コードブロックとして書き込まれます。
4. `front_matter` が有効な場合、すべてのフィールド（ネストされたフィールドも含む）は `---` 行の間にトップに配置されます。

**実際の運用**
- 行はストリーム処理されますが、インデックスリストは行数とともに増加し、1つの JSON 値として返されます。数百万の行になると、インデックス自体が大きくなります。
- 同じ名前の2つの行は同じパスに書き込まれ、後続の行が上書きされます。ユニークなフィールドを使用するか、テンプレートに `{index}` を追加してください（例: `{order_id}-{index}`）。
- `{index}` は `index` という名前のフィールドを常に上書きします。
- 再実行は安全です：同じ行は同じ名前と内容になり、ファイルは原子的に置き換えられます。
- 不適切なテンプレート（例: `{a.b}`）はエラーを引き起こし、アイテムが失敗します。サポートされているのは括弧内に plain 名前のみです。

```yaml
steps:
  docs:
    operator: records_to_files
    inputs: [articles]
    params: { name_template: "{id}", body_field: text, ext: ".md", front_matter: true }
```

### reshape_records: 選択、リネーム、デフォルト値と型の変換
*Map* · `reshape_records/ops.py`

各行の形状を変更します：どのフィールドを保持するか、削除するか、名前、デフォルト値、型についてです。

**コード**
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

**どのように動作するか**  
`process` は5つのパラメータを一度読み込み、その後ストリームされた行に対して `_one` をマップするため、メモリにリストを保持することなく1回の処理で完了します。`_one` 内では順序が固定されています: select、drop、defaults、cast、rename。したがって、`drop`、`defaults`、`cast` に指定されたすべての名前は古い名前であり、`rename` だけが新しい名前を生成します。

**実際の使い方**  
- `select` は `get_path` を使用するため、`customer.name` のようにネストされた値を取得できます。出力キーはフルテキスト `customer.name` となり、`rename` を使って短縮できます。見つからないパスは `null` となり、すべての行に列が存在します。  
- `select` がない場合、すべてのフィールドが保持されます。空リストの `select` は「すべて」を意味します。  
- `defaults` は欠落、`null`、空文字列の値に適用されます。`cast` よりも前に実行されるため、デフォルト値もキャストされます。  
- `cast` の型: `int`、`float`、`str`、`bool`、`date`、`datetime`、`json`。空値は `null` にキャストされます。`"12.7"` を `int` にキャストすると `12` になります（float を通して処理されるため、切り捨てられます）。変換できない値は、フィールド名と値を指定してアイテムを停止します。  
- `cast` に指定されたフィールド名が行に存在しない場合、スキップされ、追加されません。  
- 一般的な用途: CSV を読み込んだ後、すべてがテキストである場合、`filter_records` の比較や集計の前に数値列をキャストします。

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

### sample_records: 一貫性のあるランダムなサンプルを取得
*Map* · `sample_records/ops.py`

1つのテーブルを読み込み、その行のランダムな選択によって作成されたより小さなテーブルを書き出します。1つの入力項目は1つの出力項目になります。

**コード**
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

プラットフォームは各アイテムに対して`process`を1回呼び出します。`rows()`は`iter_rows`であり、CSVやJSON Linesは行ごとに、Parquetはレコードバッチごとに読み込みます。そのため、ファイル全体がメモリに収まる必要はありません。オペレータはファイルを2回読み込みます。最初の読み込みでは行数をカウントし、次に`n`個の行番号を選び、セットに保存します（番号のみがメモリに保持され、行そのものは保持されません）。

2回目の読み込みでは、再度行を読み込み、セットに含まれる行番号を持つ行を出力します。`emit()`はそれらを`TableWriter`に渡し、選択された`format`で一時的なローカルファイルを書き込み、それをステップの出力としてアップロードします。書き込み中に何らかのエラーが発生した場合、一時ファイルは破棄されます。

**実際の動作**
- サンプルは再現可能で、ランダムジェネレータは`"<seed>:<item key>"`でシードされます。同じシードとファイルであれば、すべての実行で同じ行が選ばれます。2つの異なるアイテムは同じシードでも異なるサンプルを取得します。
- サンプルされた行は元の順序を保持し、シャッフルされません。
- `fraction`が0でない場合、`rows`は無視されます。`fraction: 0.1`で1000行のファイルは100行を保持します。`rows`がテーブルよりも大きい場合、すべての行が取得されます。
- メモリ使用量はサンプルサイズに依存するが、行番号のセットにのみ依存するため、非常に大きなファイルから数千行程度のサンプルを取得するのもコストが低く、時間はファイルの2回の完全な読み込みに相当します。
- サンプルを変更するには`seed`を変更します。入力ファイルが変更されると、ステップが再実行され、サンプルもそれに合わせて変更されます。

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

### sort_records: 1つまたは複数のフィールドで行を並べ替える
*Map* · `sort_records/ops.py`

1つのテーブルを読み込み、行の順序を変えて再度書き出します。また、最初のN行のみを保持することもできます。

**コード**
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

最初に、オペレータは`by`フィールドから1つのキー関数を構築します。各行のキーは、フィールドごとに1つのエントリを持つリストです。最初のフィールドが決定し、後続のフィールドは同順位を解くために使われます。各エントリはトリプルで、"空かどうか"のフラグ、"数値またはテキスト"のフラグ、そして値です。そのため、数値（CSVなどテキストとして保存されている数値も含む）は他のテキストよりも先に並び、空の値はどちらの方向でも最後に来ます。

次に、2つの処理パスがあります。`limit`がある場合、Pythonの`heapq`はストリームを読み込む間にN行だけ保持します。`limit`がない場合、`sort_rows`はメモリ内で200,000行ずつを処理し、それぞれのソート済みチャンクをローカルのテンポラリーファイルに書き出し、その後ファイルを再結合します（外部マージソート）。どちらの処理パスも安定しています：キーが等しい行は入力順序を保持します。

**実際の運用では**
- 任意のサイズで動作します。`limit`がない場合、メモリは約200,000行と、チャンクのための一時ディスクスペースが必要です。`limit`がある場合、メモリはN行だけです。
- 数値は数値として比較されるため、`"9"`は`"10"`よりも前に来ます。ブール値はここでは数値として扱われず、テキストとして比較されます。
- フィールドが欠落している行は空とみなされ、最後に来ます。
- `by`リストが空の場合、すべての行が同じキーを持ち、順序は変わりません。
- `limit`は「トップ100の注文」を取得するためのコスト効率の良い方法です：`descending: true`と`limit: 100`を指定します。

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

### validate_records: ルールに従って行を検証
*Map* · `validate_records/ops.py`

指定されたルールに従って各行を検証します。`on_invalid` に応じて、アイテムの失敗、不良行の削除、または `_errors` フィールドとともに保持する処理を行います。

**コード**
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

## Split オペレータ

### expand_list: リストファイルを項目に変換
*Split* · `expand_list/ops.py`

小さなリストファイル（パスまたはオブジェクト）を読み込み、各エントリに対して1つの新しい項目を作成します。このオペレータはリスト内のファイルを実際に読み込みません。単にそれらを指しています。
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

メソッドは最初の文字から形式を推測します。すべてのエントリは`NewItem`になります。これは参照です：キー、URI、およびメタデータ。オペレータが`NewItem`オブジェクトを生成するため、プラットフォームはそれらに対して何も書き込みません。各子はそのキーとURIとともに記録され、次のステップがURIが指すファイルを読み込みます。拡張子は`meta.ext`に格納されるため、後のステップがファイルの種類を知ることができます。

すでに`idfp://`または`mongo://`で始まっているエントリは、そのまま使用されます。それ以外のパスは、指定した`backend`でURIに変換されます。

**実際の運用**
- リスト全体が読み込まれるため、パスのリストに限ってください。たとえ百万件の短い行でも問題ありませんが、データファイル自体はここにロードされることはありません。
- 子キーはパスから取得されます（`orders/2026/jan.csv`は`orders/2026/jan`になります）。同じキーを持つ2つのエントリは衝突するため、名前が重複する可能性がある場合は、オブジェクトエントリでそれぞれに一意の`key`を指定してください。
- オブジェクトエントリに追加のフィールドがある場合、それらは子の`meta`に格納され、ラベルを次のステップに引き継ぐための場所です。
- 空の`backend`の場合、相対パスは`idfp:///path`となり、ストレージを指定しないため、次のステップで読み込みが失敗します。`backend`を設定するか、リストにフルな`idfp://`アドレスを記述してください。
- 1つのエントリが不正（リスト内の無効なJSONなど）の場合、全体のリスト項目が失敗し、子が作成されません。

```yaml
steps:
  files:
    operator: expand_list
    inputs: [lists]
    params:
      backend: cold
      strip_ext: true
```

### rows_to_items: 1行ごとに1つのアイテムを作成
*Split* · `rows_to_items/ops.py`

テーブルの各行をそれぞれ独立した小さなJSONアイテムに変換します。後続のステップが各行に対して個別に実行される必要がある場合（例：注文ごとに1つのリクエストを実行する場合）に役立ちます。

**コード**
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

これはジェネレータであり、各行に対して1つの`NewItem`を生成します。各行に対してキーを構築し、その行をJSONファイルとしてこのステップの実行フォルダに書き込み、そのファイルへの参照とファイルのハッシュ（フィンガープリント）を返します。`safe_name`という補助関数は、値内の`/`と`\`を`_`に置き換え、`.`と`..`は拒否するため、値がフォルダパスとして動作することはありません。

**実際の運用**
- アイテムキーは`key_field: order_id`の場合`orders/ORD-000017`のように見え、`key_field`が空または値が空の場合`orders/000017`になります。数字は0から始まる行番号で、6桁にパディングされます。
- キーは一意でなければなりません。2行が同じ`key_field`の値を持つ場合、同じキーとファイルが生成され、後続の行が先の行を上書きします。ユニークなフィールドを使用するか、`key_field`を空にすることで回避できます。
- 各行に対して1つのファイルが作成されます。100万行のテーブルは100万の小さなファイルと100万のアイテムを作成し、処理が遅くなります。行単位のアイテムが不要な場合は、[`split_records`](/docs/standard-operators)を使用してチャンクを作成してください。
- フィンガープリントは行のハッシュであり、キャッシュは行単位で動作します。次の実行で一部の行のみが変更された場合、それらの子のみが再実行されます。
- 読み込みはストリーム形式で行われるため、ソーステーブルはメモリよりも大きい場合でも問題ありません。

```yaml
steps:
  per_order:
    operator: rows_to_items
    inputs: [orders]
    params:
      key_field: order_id
```

### split_records: 表をチャンクまたはグループに分割
*Split* · `split_records/ops.py`

1つの表をいくつかの小さな表に分割します。それぞれの表は1つのアイテムになります。N行ごとに分割するか、または特定のフィールドのそれぞれの値（例えば`status`ごと）に対して1つのアイテムを作成します。

**コード**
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

### split_parquet: 大きなParquetファイルをサイズごとに分割
*Split* · `split_parquet/ops.py`

大きなParquetファイルを`target_mb`ごとに分割し、多数のワーカーが並列で処理できるようにします。pyarrowを使用して列データをコピーするため、行をPythonオブジェクトに変換することなく高速に処理でき、スキーマも正確に保持します。

**コード**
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

`compression: same` (デフォルト) は、ソースの最初の列チャンク (`row_group(0).column(0).compression`) のコーデックを読み込み、そのコーデックを使ってピースを書き込みます。

**データの出所と行き先**
`ctx.storage.open` を使って入力データを読み込み、各ピースは `ctx.storage.write_file_atomic` を使ってステップのフォルダ `ctx.step_dir` に書き込まれます。フローがフォルダを指定している場合 (`<backend>:<path>/<run id>/`) はそのフォルダ、そうでない場合はランのステップフォルダ (`<run_root>/<step_id>/`) が使用されます。

**実際の動作**
- 子キーは `<parent key>/00000`、`<parent key>/00001` などです。`meta` には `rows`、`part`、`parent_key` および `copied` が含まれます。
- ピースのサイズは推定値です。行がほぼ均等に大きくなることを前提としており、ターゲットは圧縮後のバイト数（ディスク上のファイルと同じ）です。最初のピースの後は上記のようにサイズが修正されます。最初のピースと最後のピースは小さかったり大きかったりします。
- メモリは小さく保たれます。最大で 65,536 行のレコードバッチのみメモリに保持され、ローカルディスク上の一時ファイルのサイズは一ピース分です。ワーカーがその分のディスク容量を持っていることを確認してください。
- ターゲットより小さいファイルはコピーされません (`keep_small: true`) し、キーは変更されません。常に `.../00000` を取得するには `keep_small: false` を設定してください。
- ソースの後に最初のステップとして使用してください。その後のステップは多数のアイテムを処理でき、すべてのワーカーで実行できます。行は再配置されたり変更されたりしません。
- ここではみつばち形式（Parquet）の入力のみが動作します。他の形式は `split_records` を使用してください。

```yaml
steps:
  pieces:
    operator: split_parquet
    inputs: [files]
    params:
      target_mb: 128
      compression: zstd
```

### parquet_plan と parquet_slices: フォッターからParquetファイルを一覧表示
*ソース* · `split_parquet/plan.py`

どちらもParquetファイルのフォルダを一覧表示し、各ファイルの**フォッター**（ファイルの終わりにあり、行数や行グループ、そのサイズなどの情報を含む部分）を読み込みます。これは各ファイルあたり数KB程度の情報で、一度に`threads`ファイルまで読み込むことができ、数千の大きなファイルを秒単位で一覧表示できます。

**コード**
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

**parquet_plan** は、すべてのファイルのパス順でピースを番号付けします:

```python
total = 0
for f in facts:
    per = int(f["rows"] * target / sum(f["rg_bytes"]))        # rows per piece of about target_mb
    parts = ceil(f["rows"] / per)
    plans.append((f, per, total, parts))                      # this file's pieces: total .. total + parts - 1
    total += parts
digits = max(6, len(str(total - 1)))                          # part-000000; more digits above a million pieces
```

各ファイルは `meta.plan = {per, first, parts, digits}` で1つのアイテムになります。このplanはアイテムのフィンガープリントの一部なので、番号が変わったファイル（別のファイルが前に追加された場合）は再分割され、変更されていないフォルダはキャッシュから再利用されます。

**parquet_slices** は、次の行グループが `target_mb` を超えるまで連続する行グループをグループ化し、1つのスライスごとに1つのアイテムを作成します：`key = part-NNNNNN`、`uri` は元のファイル、`meta.slice = {uri, row_groups: [first, end]}` です。

**スライスの読み込み方法**。テーブルリーダー（`iter_rows`、`load_rows` およびホストのレコード入力）は `row_groups_of(item)` を呼び出します。`meta.slice.uri` がアイテム自身のファイルである場合、それらの行グループのみを読み込みます（`ParquetFile.iter_batches(row_groups=...)`）。後段のステップのアイテムは自身のファイルを持ちつつ、スライスのメタデータ（meta）を引き継ぎます（メタデータはアイテムとともに移動します）。そのため、ファイルアドレスのチェックにより、そのファイル全体が読み込まれます。

**実際の使い方**
- リサイズしたテーブルを保持する場合は `parquet_plan` → `split_parquet`（出力フォルダを指定）を使用し、結果のみが必要な場合は `parquet_slices` を使用します。
- スライスはストレージにコストがかからず、コピー時間もかかりませんが、後続のステップで読み込まれる際には元のファイルを開く必要があります。そのため、ワーカーから高速に読み取れるストレージにスライスを配置してください。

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

### aggregate_records: 行をグループ化して合計を計算
*集約（並列）* · `aggregate_records/ops.py`

すべてのアイテムの行を読み込み、`by` で指定したフィールドでグループ化し、指定されたメトリクス（カウント、合計、平均、最小値、最大値、一意の値、最初の値、最後の値、リスト）に基づいて各グループごとに1行の出力を作成します。

**コード**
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

1. `partial` は、自身のスライスの行を順に処理します。各行に対して、`by` フィールドの値（`get_path` で読み込まれるため、`meta.kind` のようなパスも有効です）でグループを特定し、各メトリックの累積値を更新します。
2. 各グループごとに、累積値の状態（数値や値の plain リスト）を返します。ファイルには何も書き込まれません。
3. `combine` は、すべてのスライスの状態を読み込み、各グループとメトリックごとに1つの累積値を作成し、それを各スライスに対して `merge` します。その後、各累積値を結果に変換します（`avg` は `total / n`、`distinct` は異なる値の数）。そして、その結果をテーブルとして書き出します。

**実際の運用**
- メモリ: 各スライスは、自身が見たグループごとのトータルを1セット保持し、`combine` は結果全体のグループごとに1セット保持します。多くのグループ、または `distinct` と `list` のメトリックがあると、メモリ使用量が増加します。グループ化するフィールドは、値の数が適切な数になるように選ぶのが望ましいです。
- 結果は、メンバーがどのようにスライスされたかに依存しません（ただし、`part_size` を変更すると、浮動小数点の合計値の最後の桁が異なる場合があります）。
- `first` と `last` はメンバーの順序（アイテムキーの順序）に従います。`list` もメンバーの順序を保持します。
- `sum` または `avg` フィールドで数値以外の値が出現した場合、エラーではなくスキップされます。すべてのメトリックは空値をスキップします（ただし、`count` でフィールドを指定しない場合、すべての行をカウントします）。
- `by` を指定しない場合、全体の入力に対して1行のトータルが得られます。

```yaml
steps:
  per_status:
    operator: aggregate_records
    inputs: [orders]
    params:
      by: [status]
      metrics: {orders: count, revenue: "sum:amount", biggest: "max:amount"}
```

### combine_records: 行を1つのテーブルに統合
*集約 (並列)* · `combine_records/idfp_op_338132ccb245/ops.py`

すべてのアイテムの行を、アイテムの順序または指定したフィールドでソートした順序で1つのテーブルに統合します。

**コード**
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

1. `partial` は、`sort_by` が設定されている場合を除き、スライスの行をストリーム形式で処理し、spill ファイル（一時的な JSON ライン形式のファイル）にアップロードします。このspill ファイルは、スライスの状態として保存され、一度にメモリにすべて読み込まれることはありません。

2. `combine` は、spill ファイルを1つずつ開きます。`sort_by` が設定されていない場合、ファイルを順番にコピーします。`sort_by` が設定されている場合、既にソート済みのストリームをマージします（`merge_sorted`）。これは新しいソートを実行せず、コストが低いです。

3. `_write_table` は、出力形式（`jsonl`、`json`、`csv` または `parquet`）で行を `TableWriter` を通じて書き込みます。これはローカルの一時ファイルで、一度にアップロードされます。

**実際の動作**
- メモリ使用量は低く抑えられます：行がストリーム形式で処理され、ソートはディスクにスパイルされるため、テーブルはメモリよりも大きなサイズになることができます。
- ソートは安定しており、ルールに基づいています：数値（テキストとして保存された数値も含む）は、他のテキストよりも前に、空値は最後に表示されます（`descending` でも同様です）。
- `sort_by` が設定されていない場合、順序はアイテムキーの順序、そして各アイテム内の行の順序になります。これは再現可能です。
- `uri` が空のアイテムはスキップされます。
- `source_field: chunk` は、各行がどのアイテムから来たかを示す `chunk` という列を追加します。これにより、行をトレースすることが可能です。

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

### concat_text: すべての項目を1つのテキストファイルに結合します
*集約（並列）* · `concat_text/ops.py`

キーの順序に従って、すべての項目のテキストをセパレータで区切って1つのファイルに結合します。

**コード**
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

### dedupe_records: 重複行を削除
*集約 (並列)* · `dedupe_records/ops.py`

すべてのアイテムに対して、`by` フィールド（または全体の行）のそれぞれの異なる値について1行を保持します。

**コード**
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

1. `partial` はまず自身のスライス内で重複を削除するため、処理するデータ量が少なくなります。`dedupe_rows` はメモリ制限を考慮して2段階の処理を行います。1段階目では、行をローカルファイルにコピーし、各行のキーの128ビットハッシュとその行番号を32つのバケットファイルの1つに書き込みます。その後、各バケットはハッシュごとに1つの行番号を保持します（`keep` によって最初の行か最後の行かを指定）。2段階目では、コピーしたファイルを読み込み、保持された行のみを元の順序で出力します。
2. `combine` はスライスファイルを順番に読み込み、再度デューピケーション処理を行います。保持された行がその位置を保持しているため、結果はすべてのアイテムを1度処理した場合と同じになります。
3. 削除された行の数は `duplicates` フィールドとして保持されます。

**実際の運用**
- メモリは小さく、キーのハッシュのみを保持します（32つのバケットに分割）。大規模な入力でも問題ありません。
- 「最初」や「最後」はアイテムキーの順序、その後に行番号の順序を指します。出力は保持された行の元の順序を保持します。
- `by` フィールドがすべて空の行は、デフォルトでは他の行と重複とはみなされません（SQLにおけるNULLと同様）。これらを1つの値として扱いたい場合は `keep_empty: false` を設定してください。
- 比較は厳密です。`"A-1"` と `"a-1"` は異なるとみなされます。より緩い一致が必要な場合は、事前にフィールドを正規化してください。
- 理論上ハッシュ衝突はありえますが、128ビットのハッシュでは極めて可能性が低いです。

```yaml
steps:
  unique_orders:
    operator: dedupe_records
    inputs: [all_orders]
    params:
      by: [order_id]
      keep: last
```

### summarize_items: 項目の数をカウントし、合計を計算する
*集約（並列）* · `summarize_items/ops.py` (クラス `CountItems`)

複数の項目について、項目の数と各数値項目フィールド（`size` または `rows` など）の合計値を示す小さな要約を提供します。

**コード**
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

1. `partial` は自身のスライスのメンバをループします。それぞれに対してカウントに1を加え、アイテムの `meta` と `fields` からすべての数値を走査し、累積合計に加えます。
2. `combine` はスライス結果を統合し、`{"group": "all", "items": 4200, "total_size": 91234567}` のような JSON オブジェクトを返します。それぞれの合計は `total_<field>` という名前で指定されます。

**実際の運用**
- アイテムファイルを読み込まないため、数百万のアイテムでも高速でメモリ使用量がほぼゼロです。
- `group_by` が指定されていない場合、`group` の値は `"all"` になります。`group_by: kind` と指定すると、各値ごとに1つのサマリーが得られ、`group` にその値が保持されます。
- `fields` は合計に含める数値を制限します。空にするとすべての数値を合計します（`idx` はスライスの子アイテムの位置であり、除外されます）。
- 合計に含めるのは、プラットフォームがアイテムカウントに保持している数値（前のステップで設定されたアイテムのフィールドとメタデータ）です。ファイル内にのみ存在する値は見られません。そのような値を処理するには `aggregate_records` を使用してください。

```yaml
steps:
  stats:
    operator: summarize_items
    inputs: [chunks]
    group_by: doc
    params:
      fields: [chars]
```

### merge_json: 子要素を一つのJSONリストに集約
*マージ* · `merge_json/ops.py`

分割ステップで一つの親を子要素に分割し、子要素が処理された後、このオペレータは結果を元の順序で一つのJSONリストに戻します。

**コード**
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

1. そのプラットフォームは親の子供の数をカウントします。すべての子供が完了した後、親に対して1つの作業項目を作成します。`meta["members"]` には、各子供の出力結果が子供の位置（`idx`）の順序で、それからキーの順序でリストされています。
2. `process` は各ファイルを読み込み、リストを返します。リストはJSONとして保存されます。

**実際の運用**
- どの子供も永久に失敗した場合、マージ処理は実行されません。これは `upstream_failed` としてマークされます。なぜなら、穴があるリストは誤りを生じるからです。
- すべての子供がメモリに読み込まれ、1つのリストに保持されます。ドキュメントのチャンクには問題ありませんが、数百万の子供には不向きです（その代わりに `group_by` を使用したアグリゲートを使用してください）。
- 順序は分割の順序であり、子供が完了した順序ではありません。
- ファイルがない（空のURI）子供は無視されます。

```yaml
steps:
  chunks_back:
    operator: merge_json
    inputs: [score]
```

### merge_text: 子要素を1つのテキストに結合
*Merge* · `merge_text/ops.py`

`merge_json`と同様ですが、子要素をテキストとして結合します。例えば、チャンクをドキュメントに結合するなどします。

**コード**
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

1. `merge_json`と同じトリガーで、親のすべての子が完了した後、その親に対して`process`が一度呼び出されます。
2. 各子はテキストに変換されます：JSONオブジェクトは`field`（デフォルトは`text`）を使用し、他の内容はそのまま使用されます（`concat_text`と同じ`_member_text`ヘルパを使用）。これらのピースは`separator`で結合されます。

**実際の使用例**
- チャンクからドキュメントを再構築するために使用します：`md_chunker`（分割）、いくつかのマップステップ（例：`fix_ocr`）、その後`merge_text`。チャンクは元の順序で戻ってきます。
- すべてのピースがメモリに一時的に保持されるため、1つの親はメモリに収まる必要があります。
- 失敗した子は、`merge_json`と同じようにマージを`upstream_failed`にします。
- `concat_text`との違い：`merge_text`は親ごとに処理し、分割された順序を保持しますが、`concat_text`は全体のステップまたはグループで処理し、キーの順序に基づきます。

```yaml
steps:
  document:
    operator: merge_text
    inputs: [fix]
    params:
      separator: "\n\n"
      ext: .md
```

### chunk_threshold: チャンクスコアからの品質制限
*集約（単一呼び出し）* · `chunk_threshold/idfp_op_59e076c6e8ff/ops.py`

チャンクのスコアを確認し、しきい値を算出します。これは、最高得点のいくつかの平均値であり、オプションでその値を減らす係数を適用することもできます。後続のステップでは、このしきい値を大きく下回るチャンクは弱いと扱います。

**コード**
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

1. `partial` または `combine` がありませんので、プラットフォームはグループごとに `process` を1回呼び出します。`group_by: doc` では各ドキュメントが1つのグループとなり、各ドキュメントごとに独自のしきい値が設定されます。
2. 各チャンクに対して、まずアイテムのフィールド内でスコアを検索します（前のステップで返された小さな数値、例えば `chunk_score` の `score` はアイテムのフィールドとして保持されます）。スコアが見つからない場合のみ、チャンクのファイルを開きます。
3. 最大 `top_n` のスコアを保持し、それらの平均値を `factor` で乗算し、4桁に四捨五入します。結果は小さなJSONオブジェクトになります。

**実際の運用**
- グループは1つのタスクとして1つのワーカー上で実行され、スライスされません。スコアはすべて数値なので、大きなグループでも問題ありませんが、多くのワーカーに分散されることはありません。
- 数値スコアを持たないチャンクは無視されます。どのチャンクにもスコアがない場合、`threshold` は `null` になります。
- 最良のチャンクを選択する理由は、それがそのドキュメントの「良い」例を示すためで、悪いドキュメントが簡単に制限を受けることを防ぐためです。少し緩和したい場合は `factor: 0.9` を使用してください。
- 他のステップは、`when: score < lookup.threshold` で、各チャンクを自身のドキュメントのしきい値と比較することで、この結果を読み込むことができます。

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

## NeMo Curator テキストオペレータ

`curator_text_*` の6つのオペレータは、`curator_text` という1つのパッケージに含まれています。他のこのページにあるオペレータとは異なり、プラットフォームのシードフォルダには含まれていません。管理者は **Operators → NeMo Curator のインポート** から NVIDIA NeMo Curator のリリースからそれらを **インポート** し（[標準オペレータ](/docs/standard-operators) で *Updating them* を参照）、各インポートでパッケージの新しいバージョンが公開されます。バージョン番号は Curator リリースのものと一致しており（同じリリースの2回目のインポートは次のパッチ番号を採用）、ここに掲載されているコードはバージョン 1.5.1（Curator 1.5.0、IDCP の更新されたフィルターオペレータで再度インポート）です。

このパッケージには2種類のコードがあります：

- **Curator 自体のフィルタと変換処理**：リリースから `curator_text/_curator/` にコピーされ（Apache 2.0 と NVIDIA のヘッダーを使用）、インポートはそれらのインポートを再構成し、Curator のログライブラリを置き換えます。バージョン 1.5.0 には 35 個のフィルタと 9 個の変換処理があり、`_curator/catalog.json` にはそれらの引数と必要なライブラリがリストされています。
- **IDCP のオペレータファイル**：`filter.py`、`modify.py`、`add_id.py`、`split.py`、`join.py` および `exact_dedup.py`。これらは、上のテーブルオペレータ（`iter_rows`、`TableWriter`）と同様にテーブルを読み書きし、テキスト処理には Curator のクラスを呼び出します。

**フィルタまたは変換処理が名前でどのように見つかるか**（`_support.py`）：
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

Every module listed in the import is imported on the worker, and every finished filter class (a subclass of Curator's
`DocumentFilter`) or modifier class (`DocumentModifier`) is kept under its class name. A module that cannot be
imported is remembered with its error. When a step names a class that is not loaded, `unavailable()` looks it up in
`catalog.json`: a known class whose module failed gives *cannot run on this worker (…). It needs: …*, any other name
*unknown filter "…". Available: …* with the list of names.

### curator_text_filter: 行をCuratorのフィルタで保持またはドロップする
*マップ* · `curator_text/filter.py`

**コード**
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

**どのように動作するか**
1. `setup` は、`filters` パラメータを各ワーカーごとにフィルターオブジェクトに変換します。名前だけを指定した場合は、Curator のデフォルト引数 `{"name": ..., "args": {...}}` で引数をクラスに渡します。名前が間違っていると、ここでのステップで失敗し、どの行も読み込まれる前に終了します。
2. `model_path` が `idfp://` で始まる（fastText フィルター）場合、IDCP ストレージからワーカーのディスクに一度コピーされます（デフォルトでは `$IDFP_CACHE_DIR/models`、つまり `/tmp/idfp/models`）。フィルターはローカルのパスを受け取ります。
3. 各行に対して、フィルターは `score_document` でスコアを計算し、`keep_document` で決定します。これは Curator のコードと完全に同じです。テキストが欠落している場合は、空のテキストとしてスコア付けされ、値がテキストでない場合はまずテキストに変換されます。
4. `drop` モードでは、最初に行を拒否するフィルターが処理を終了し、その行は除外され、後のフィルターは実行されません。`annotate` モードでは、すべてのフィルターがすべての行に対して実行され、すべての行が保持され、行には `<Filter>_score`、`kept` および `rejected_by`（最初に拒否したフィルター、または空）が追加されます。
5. スコアが数値でない場合（一部のフィルターはリストを返す）、テキストとして記録されます。これにより、すべてのテーブル形式で保持できます。
6. カウントは項目フィールドになります：`rows`、`dropped` および各フィルターごとの `dropped_<Filter>`。

**実際の運用**
- `rows` は読み込まれた行の数をカウントし、書き込まれた行の数ではありません（カウントはライターの独自の `rows` を置き換えます）。保持された行 = `rows` − `dropped`。
- 拒否する割合が高いフィルターを先に配置してください。`drop` モードでは、それらは他のフィルターの処理を節約します。
- `annotate` モードはコストが高いため、すべての行に対してすべてのフィルターが実行されます。限界を選びたい場合は、サンプルデータで使用してください。
- フィルター引数は Curator のもの（`min_words`、`max_url_to_text_ratio` など）です。標準オペレータのテーブルでは、それらのデフォルト値とともにリストしています。
- モジュールが必要なライブラリが欠落しているフィルターは、このステップで *cannot run on this worker … It needs: …* と失敗します。2つのフィルターはファイルも必要であり、`setup` は fastText モデルのように IDCP ストレージからそれらを取ります。`hf_model_name`（`TokenCountFilter`：トークナイザーのフォルダ）または `cache_dir`（`HistogramFilter`：`histograms/` を含むフォルダ）の値 `idfp://…` は、マシンごとに一度コピーされます（`local_model`）。フィルターにはローカルフォルダが渡されます。`setup` はその後、ローカルフォルダのみからトークナイザーをロードします（`load_tokenizer`）。ファイルがなければ、ダウンロードを試みる代わりに、すぐに処理を停止します。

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

### curator_text_modify: テキストをCuratorの修飾子で再構成
*マップ* · `curator_text/modify.py`

**コード**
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

**動作の仕組み**
1. `setup` は、ワーカーごとに名前または `{"name": ..., "args": {...}}` からmodifierオブジェクトを構築します。
2. それぞれの行に対して、テキストはmodifierの順序通りに処理されます。各modifierの `modify_document` はCuratorのコードです。
3. 結果は `output_field` に格納され、`output_field` が空の場合には `text_field` に戻されます。他の列は変更されません。
4. `changed` は、すべてのmodifierを適用した後のテキストが異なる行の数をカウントします。

**実際の運用**
- `output_field` が設定されている場合（例: `clean_text`）、各行は処理前のテキストと処理後のテキストを表示します。これはmodifierの動作を確認するための良い方法です。
- テキストが欠落しているかnullの場合、出力では空のテキストになります。テキスト列に数値がある場合、結果は常にテキストとして出力されます（例: `17` → `"17"`）。
- 順序は重要です：各modifierは前のmodifierによって生成されたテキストを処理します。
- マーカーテキストが見つからない `Slicer` はテキストを空にします（Curatorの動作）。`changed` と出力結果を確認してください。
- メモリは小さく保たれます：行は1行ずつストリーム処理されます。

```yaml
steps:
  clean:
    operator: curator_text_modify
    inputs: [files]
    params:
      modifiers: [UnicodeReformatter, UrlRemover, NewlineNormalizer]
      output_field: clean_text
```

### curator_text_add_id: すべての行に安定したIDを割り当てる
*マップ* · `curator_text/add_id.py`

**コード**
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

**動作の仕組み**
`id_field` には、各行に `<prefix><item key>-<row number>` が割り当てられます。`overwrite` が指定されていない場合、既に非空の値が設定されている行はその値を保持し、それ以外の行だけにIDが割り当てられます。それ以外の処理は行われません。アイテムフィールドは `rows` です。

**実際の動作**
- IDはアイテムキーと行の位置にのみ依存するため、同じファイルを同じ方法で読み込む場合、すべての実行で同じIDが生成され、キャッシュが後続のステップを再利用できます。
- キーが変更されると（例: `list_files` で別の `prefix` を指定、または `strip_ext` を使用）、または行がファイル内のその行の前で追加または削除されると、IDが変更されます。したがって、行が到着するたびにできるだけ早くIDを割り当てることが重要です。
- IDはテキスト形式であり、アイテムキーが数字に見える場合でも同様です。
- `curator_text_join` が必要な場合、`curator_text_split` の前に `curator_text_add_id` を配置してください。

### curator_text_split: テキストの一部ごとに1行ずつ
*Map* · `curator_text/split.py`

**コード**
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

**動作の仕組み**
Pythonの`str.split`は、`separator`が出現するすべての場所でテキストを切り分けます（プレーンテキスト、パターンではありません）。それぞれの部分は、元の行のコピーで、その部分をテキストとし、`segment_id_field`にその番号（0, 1, 2, …）を割り当てます。カウントはすべての行が書き込まれたあとに読み込まれるため、項目フィールド`documents`（読み込まれた行数）と`segments`（書き込まれた行数；また`rows`も同様）は完全です。

**実際の使い方**
- デフォルトのセパレーター`\n\n`（空白行）は段落を区切ります。1行ごとに1段落のテキストがある場合は`"\n"`を使用してください。
- 連続するセパレーターまたは末尾にあるセパレーターは空の部分を生成しますが、それでも行として扱われます：このような行はフィルタ（例えば`WordCountFilter`で`min_words`を小さな値に設定）で削除してください。
- テキストがない行は、空のテキストを持つ1行になります。
- 出力は入力より多くの行を持ち、それぞれの行には他のすべての列が含まれます：大容量の列はすべての部分にコピーされます。後で必要でなければ、`reshape_records`で最初に削除してください。
- すべての部分は行の他の列を保持し、IDも含みます。これにより`curator_text_join`が1つのドキュメントの部分を特定できます。

### curator_text_join: 一部を1行に再結合
*Map* · `curator_text/join.py`

**コード**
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

**どのように動作するか**
1. すべての行が最初に `document_id_field` でグループ化された辞書に読み込まれます。これは、アイテム全体をメモリに保持する `curator_text_*` オペレータです。
2. 各ドキュメントの部分は `segment_id_field` でソートされ、`separator` でテキストが結合されます。他の列は番号が最も小さい部分から取得され、セグメント列は削除されます。
3. ドキュメントは最初の部分が出現した順序で出力されます。ドキュメントIDを持たない行は変更なしにそれぞれの行として出力されます。
4. アイテムフィールド `documents` は出力された行数（ドキュメントとIDを持たない行を含む）をカウントします。

**実際の運用**
- フィルタによってドロップされた部分は単に欠落しています。すべての部分がドロップされたドキュメントは消えてしまいます。
- 1つのアイテムはメモリに収まる必要があります。
- `curator_text_split` はドキュメントのすべての部分を同じアイテムに配置し、その間のマップステップはそれを維持し（1つの出力ごとに1つのアイテム）、ここでの再結合を実現します。
- 欠落したセグメント番号は0とみなされます。文字列（例: `"a"`）として読み込めないセグメント番号はアイテム全体に失敗します。
- IDは厳密に比較されます：数値 `7` とテキスト `"7"` は2つの異なるドキュメントです。
- 同じアイテム内の部分のみが結合されます。2つのアイテムにまたがる1つのドキュメントの部分は2行のままです。

### curator_text_exact_dedup: 全アイテムにおける同一テキストの削除
*集約（並列）* · `curator_text/exact_dedup.py`

**コード**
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

**動作の仕組み**
1. 各行は、そのテキストのMD5ハッシュを`_hash`に格納します。ハッシュが同じである2行はコピーとみなされ、その意味はテキストが文字列として等しいことを意味します。
2. `_hash`を唯一の`by`フィールドとして`dedupe_records`と同様に動作します：`partial`は、`dedupe_rows`でスライス内のコピーを削除します（メモリ制限あり、ローカルディスクにスパイルファイルを生成）、`combine`は、すべてのスライスの生存者に対してメンバー順に同じ処理を行います。結果はすべての項目を1回通過するのと同じです。
3. `keep: first`は項目キー順に最初のコピーを保持し、`keep: last`は最後のコピーを保持します。保持された行は順序を維持します。
4. 書き込み前に`_hash`は削除されますが、`add_hash`が有効な場合は残ります。項目フィールド`duplicates`は削除された行の数をカウントします。

**実際の運用**
- 任意のサイズに対応可能：メモリにハッシュのみが保持され、行はスパイルファイルを通じて処理されます。
- テキストが欠落しているか空欄の行はすべて同じハッシュ（空テキストのハッシュ）を持ち、それらの中から1行のみが保持されます。
- 入力列に`_hash`という名前の列がある場合、新しいハッシュに置き換えられ（`add_hash`がオフの場合には削除されます）。
- 空白や大文字小文字の違いはテキストを異なるものとみなします：`curator_text_modify`を最初に実行してください。
- ステップで**グループ化**が有効な場合、コピーは各グループ内でのみ検出されます。

```yaml
steps:
  dedupe:
    operator: curator_text_exact_dedup
    inputs: [filter]
    params: {keep: first, add_hash: true, format: parquet}
```

## ドキュメント: PDFの例におけるオペレータ

### pdf_tools: PDFフロー用の4つの小さなオペレータ
*パッケージ* · `pdf_tools/ops.py`

例のOCRフロー用の4つのオペレータを含む1つのパッケージです。これらはこの順序で実行されます: `pdf_text` (マップ), `md_chunker` (分割), `chunk_score` (マップ), `fix_ocr` (マップ)。これらは単純な例です: 各クラスは1つのアイテム（または1つのバッチ）を処理し、プラットフォームの plumbing（インフラ）は含まれていません。

#### pdf_text: PDFからマーカップへ
*マップ* · クラス `PdfText`

**コード**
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

`setup` はワーカーごとに1回実行されます。`process` はPDFをファイルハンドルとして受け取り、そのすべてのバイトを読み込み（メモリ内の1つのPDF）、各ページのテキストを抽出し、ページを空白行で結合します。`page_marker`（デフォルトはtrue）が有効な場合、各ページは`<!-- page N -->`で始まります。

- これはテキストレイヤーのみを読み込みます。スキャンされたページが画像のみの場合、空のページが生成されます。実際のOCR処理を行う場合は、`process` をOCRエンジンに置き換え、ステップにGPUを割り当てます。
- これは決定論的です。同じPDFは同じテキストを生成するため、再実行時にキャッシュが使用されます。
- 損傷したPDFはエラーを発生させ、そのアイテムはステップのリトライ後に失敗しますが、他のアイテムは継続して処理されます。

#### md_chunker: マークダウンをチャンクに分割
*Split* · クラス `MdChunker`

**コード**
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

`process` はジェネレータです: それぞれの `yield` は1つの子アイテムを作成します。現在のチャンクに段落を追加し続け、次のチャンクが `max_chars`（デフォルトは600）を超えると、新しいチャンクを開始します。

- 段落は切られません。`max_chars` より長い段落は1つの長いチャンクになります。
- プラットフォームは、各子アイテムに親のキー（`doc` フィールドとして）と位置（`idx`）を提供します。これにより、`group_by: doc` および `merge_*` オペレータが各チャンクを再び組み合わせることができます。
- すべてのチャンクは別個の小さなアイテムです。そのため、大きなドキュメントは多くのアイテムになります。これは目的です: 次のステップはチャンクごとに並列で実行されます。

#### chunk_score: チャンクのOCR品質を評価する
*マップ、バッチ* · クラス `ChunkScore`

**コード**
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

各疑いの単語には固定の0.25に加えて、そのチャンク内の単語の割合が加算されるため、1つのエラーだけでスコアが0.75を下回ります。クリーンなチャンクは1.0のスコアを、単語が含まれないチャンクは0.0のスコアになります。このメソッドは`process_batch`です。これは1回の呼び出しで全体のチャンクバッチを受け取り、`score`が追加された同じチャンクを返します。プラットフォームはこの小さな数値`score`をアイテムフィールドとして保持するため、フローは`when: score < 0.7`のように記述できます。

- これは言語モデルではなく、速いルールオブスイートです。`rn`チェックでは、短い組み込み単語リスト(`COMMON`)のみを知っています。
- テキストを変更しないので、コストが安く決定論的です。
- 1つのチャンクがバッチ全体を失敗させても、プラットフォームはチャンクを1つずつ再試行するため、のみ悪いチャンクが失敗します。

#### fix_ocr: 典型的なOCRエラーを修正
*Map* · クラス `FixOcr`

**コード**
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

`process` はまず2つのテキストパターンを適用し、その後各単語を修正し、元のテキストとどのくらい異なるかをカウントします。修正後のチャンクには新しい `text`、`corrected: true` および `changes` が含まれます。

- これはLLMの校正機能の代替です。ルールは粗く、`0` は `o` に変換され、`A10B` のようなコードも変換されます。
- `rn` が `m` に変換されるのは結果が既知の単語である場合のみです。したがって、`dictionary`（小文字で比較される追加の単語）により修正範囲が広がります。
- `changes` はヒントに過ぎません。ハイフンの修正で2つの単語が1つに結合される場合、2つの単語リストの長さが異なり、ペアリングがずれることになります。
- 一般的な用途: このステップを弱いチャンクのみに適用します。ステップで `when: score < lookup.threshold` を指定して実行します。スキップされたチャンクは変更なしで通過します。

**これらすべてを使用するフロー**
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

## GPU上のモデル: text_modelsおよびtopic_classifyオペレータ

1つのパッケージ `text_models` に3つのオペレータがあり、それらはモデルを実行します (`text_models/ops.py`)。これらはすべてIDCPのランタイムから共有された2つのヘルパー `idfp/models.py` を使用しています。すべてのワーカーイメージにはこのパッケージが含まれています（このセクションの最後にあるパッケージ `topic_classify` は最初のものを使用します）：

**モデルのソース: `local_model(ctx, ref)`**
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

1. フォルダの**サインチャー**は、そのファイル名とフィンガープリント(etags)から生成されます。変更されたモデルをアップロードするとサインチャーが変更され、次のステップでは新しいファイルがコピーされ、古いコピーは削除されます。
2. **ロック**は、1台のマシンのアクターがお互いに待機するようにします：最初のアクターがコピーを行い、他のアクターは`.complete`を見つけます。
3. ファイルは8MB単位でコピーされます(`ctx.storage.open`)ので、複数GBのモデルでも追加のメモリは必要ありません。

**どのデバイス: `device(choice)`**: `auto`はPyTorchがGPUを検出すると`cuda`、それ以外は`cpu`を指定します。Rayはタスクまたはアクターが**予約したGPUのみ**を表示します(`CUDA_VISIBLE_DEVICES`)ので、`cuda`は常にこのステップのGPUです。GPUが表示されていない状態で`cuda`を指定すると、このステップが**タスクあたり1つのGPU**が必要であることを示すメッセージで停止します。

### text_embed: 行ごとのベクトル
*マップ* · `text_models/ops.py` · 1 GPU

**コード**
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

1. `setup` はアクターごとに1回実行され、モデルがコピーされ（このマシンでの最初の実行）、ロードされGPUに移動します。戦略が `ray_actors` の場合、全体のステップに対して1回ずつ行われます。`ray_tasks` の場合、バッチごとに再度行われるため、常にアクターを使用してください。
2. `process` はアイテムの行（`iter_rows`: 任意のテーブル形式、任意のサイズ）を `batch_size × 8` 行のリストとしてストリーム処理します。`encode` は、`batch_size` 文字列ずつGPUに送信します。
3. `texts` は各行の `field` を取ります。欠損値は `""` に、非テキスト値はJSONとして扱います。
4. ベクトルは単なる数値の平らなリストとして書き込まれるため、すべての形式で保持可能です。Parquetはリスト列として保存（コンパクト）、CSVはJSONテキストとして保存（`semantic_dedup` はどちらも読み込み可能です）。

**実際の運用**
- GPUメモリ：一度に `batch_size` 文字列分。メモリ不足の場合は小さくしてください。長いテキストはモデルの `max_seq_length` によって切り捨てられるため、非常に長いドキュメントは末尾を失います。事前に分割してください。
- 速度はGPUが忙しい状態を維持することに依存します。1回の呼び出し（ステップ **バッチサイズ** 1）あたり1つのParquetファイルで数千行を持つ方が、多数の小さなファイルより効率的です。

### text_classify: 行ごとにラベルとスコアを出力
*マップ* · `text_models/ops.py` · 1 GPU

**コード**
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

1. どのHugging Faceの*sequence-classification*モデルでも動作します：モデルの構成情報には、出力の数とそれらの名前（`id2label`）が記述されています。
2. **2種類のモデルがあります。** 1つの出力を持つモデルはスコアを出力します（fineweb-edu-classifier: 教育的価値0〜5）：`score_field`に値を、`label_field`に四捨五入した値を設定します。複数の出力を持つモデルはクラスを出力します：`label_field`には最も可能性の高いクラスを、`score_field`にはその確率（softmax）を、`scores_field`にはすべてのスコアを設定します。
3. GPUではモデルが半精度（float16）で実行されます：速度は2倍になり、メモリ使用量は半分になります。スコアはフル精度と比べて小数点第3位または第4位までしか異なりません。
4. `inference_mode`はトレーニングに必要なすべての機能をオフにします。

**実際の運用**
- `max_length`トークンを超えるテキストは切り捨てられます。その結果、スコアはテキストの開始部分を評価します。
- 行は`batch_size`ごとに送信され、最も長い行に合わせてパディングされます：長さが非常に異なる行はGPUの処理時間に若干の無駄を生じますが、このようなサイズでは問題ありません。

### semantic_dedup: 近い重複を削除
*集約* · `text_models/ops.py` · 1 GPU

**コード**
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

1. 近似重複（Near-duplicates）は**すべての行**を**すべての前の行**と比較する必要があるため、スライス（`partial`）は行のみを収集します。比較は一度だけ`combine`で行われます。
2. パス1ではベクトルのみをメモリに保持し、行は保持しません（行は大きくなる可能性があるため、ベクトルは`dim` × 4バイト）。パス2ではスライスファイルから行を再度ストリーム処理します。
3. 比較はGPU上でブロックごとに（`block_rows`）、列単位で行われるため、メモリはブロック × 65,536の類似度数だけに抑えられ、行数に関係なく維持されます。
4. **貪欲かつ順序に従って**：行は**保持された行**のみが重複とみなされます。A ≈ B ≈ Cという連鎖があり、AとCが類似していない場合、BはAと類似しているため削除され、CはAと保持された行のみと比較されます。したがって、保持された各行はそのグループの最初の行であり、保持された2つの行はしきい値を超える類似度を持つことはありません。
5. 類似度はfloat32でGPU上で計算されるため、`threshold: 1.0`はベクトルが完全に一致していることを信頼性高く検出します。

**実際の運用**
- `action: mark`の場合は何も削除されません：サンプルの`similarity`を見てしきい値を選び、その後`drop`に切り替えることになります。
- ベクトルが不足している行（欠落、型が間違っている）は常に保持され、`without_vector`にカウントされます。
- 異なるモデルからのベクトルは比較できません：ベクトルの長さが異なる時点でステップが停止します。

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

#### topic_tasks: ファイルをタスクに分割する

**コード**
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

#### topic_classify: 1つのGPUアクターがプログラムのワーカーを実行します

**コード**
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

`GpuWorker` (`worker.py`) は、プログラムの `main()` をアクターとしてオブジェクト化したもので、アクターが存在する間は生き続けます。起動時に以下の処理を行います：

1. `tok_workers` **トークナイザープロセス** (`producer.tokenizer_main`) を起動し、それぞれが独自のトークナイザーのコピーを持ちます；
2. モデルをアクターの GPU にロードします (`model.load_model`: bfloat16、xformers がインポート可能で `no_mem_eff` がオフの場合は xformers unpadding);
3. 4つのスレッドを起動します：1つはどのトークナイザープロセスがどのタスクを処理したかを記録するスレッド、**pin** スレッド（トークナイズされたバッチをピンメモリに移動し、GPUへのコピーが速い）、**GPU ループ**、および**writer** スレッド。

`run(tasks)` はタスクをアクターの独自のキュー (`taskqueue.LocalTaskQueue`、Redis ではなく) に投入し、それぞれのタスクが書き込まれるか失敗するまで待機します。

**トークナイザープロセス** (`producer.py`、短縮版):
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

- 各プロセスは**1つのタスク**を処理し、タスクの行グループのテキスト列と保持する列のみを読み込みます。
- テキストはトークナイズ（コストが低い）前に`max_len × chars_per_token`文字に切り詰められ、その後トークナイザーが`max_len`トークンに切り詰めます。
- 長さでソートすることで、バッチ内のテキストはほぼ同じ長さになりますので、パディングが少なくて済みます。長いテキストは小さなバッチ、短いテキストは大きなバッチを生成しますが、常に`token_budget`トークン程度になります。
- 各バッチはそのテキストの行番号を保持するため、後で順序を復元できます。
- 何かが失敗した場合（欠損している列、破損したファイルなど）、プロセスはタスクを失敗として報告し、次のタスクに移ります。プロセスが終了した場合でも、ピンスレッドによって再起動され、そのタスクは失敗として扱われます。

**GPUループ** (`worker.py`、短縮版):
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

ループはコピーを待つことがないため、次のバッチをまず開始し、前のバッチの結果を後から収集します。  
タスクの最後のバッチが (`"end"` で予想される数を指定) にある場合、タスクは **writer** に移ります:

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

**データの出所 / 行き先**
- タスクのファイルは、IDCP ストレージ (`Storage(cfg["storage"])`、ステップと同じバックエンド) を通じてトークナイザープロセスによって読み込まれるため、どのバックエンドでも動作します。
- モデルフォルダは `idfp.models.local_model` から来ます: これはイメージに組み込まれたコピー (`/opt/idcp-models/<name>`) であり、ストレージ内のファイルと一致する場合にのみ使用され、それ以外の場合はモデルキャッシュ (`~/.cache/idfp/models`、または `IDFP_MODEL_CACHE`) に1台のマシンごとに1つのコピーが作成されます。最初のアクターが作成し、そのマシン上の他のアクターは待機します。`model.py` は `local_files_only=True` と `trust_remote_code=True` でそれを読み込み、モデルのコードはそのフォルダ内の `modeling.py` であり、何もダウンロードされません。
- 結果はステップのフォルダに保存されます: フローが出力フォルダを設定した場合、それ以外は実行の作業エリアに保存されます。

**実際の動作**
- **失敗したタスクは、そのアイテムのみが失敗します。** `run` はそのタスクの例外を返し、他のアイテムの書かれた結果を返します。複数のアイテムがある場合、`process_batch` は例外を発生させ、プラットフォームは1アイテムずつ再実行します: 書かれたタスクは `_done` から来ますので、再度分類されません; 失敗したタスクは再度エラーを返し、そのアイテムは失敗し、他の失敗アイテムと同様に再試行されます。
- **テキスト列がないファイル** は、すべてのタスクで *KeyError: text column 'text' not in [...]* で失敗します。
  `topic_tasks` で `include`/`exclude` を使用してファイルを選択するか、`text_col` を実際の列名に設定してください。
- **バッチサイズは重要です。** `run` は呼び出しのすべてのタスクを待機し、各トークナイザープロセスが1つのタスクを処理するため、バッチサイズが `tok_workers` より小さい場合、一部のプロセスは処理するものがありません。ログの `gpu_busy` (毎 `log_every` 秒ごと) は、GPUがそれらを待っているかどうかを示します。
- **GPUが必要です**: `GpuWorker` は常に `cuda` デバイス 0、つまりRayがアクターに割り当てたGPUを使用します。
- **transformers 5**: `model.restore_buffers` は、transformers 5 がこのモデルのコードをロード時に空にしている回転位置テーブルと位置番号を再構築します。これはtransformers 4 がそれらを構築するのと同じ方法です。transformers 4 の下では何もしません。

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

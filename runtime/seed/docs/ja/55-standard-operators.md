# 標準オペレータ
<!-- translation: source=e0e8651fa7a8793f machine -->

IDCPに同梱されているオペレータは、最初の起動時に**公式**でインストールされます。これらは、管理者が開け、テストし、新しいバージョンを公開できる通常のパッケージです。**並列**な集約は、多くのワーカー上でスライスごとに実行されます（[Ray上で実行](/docs/running-on-ray)）。オペレータのページを開けば、そのパラメータとコードを見ることができます。また、2つの例として、`pdf_tools` と `chunk_threshold` の2つのカスタムオペレータがインストールされています（*例のオペレータ*のセクションを参照してください）。

このページの読み方：

- **データの読み書き**と2つの**実例**は、オペレータが実際にフロー内でどのように動作するかを示しています。
- **一目でわかる**では、すべてのオペレータを形状ごとにリストアップし、そのパラメータを示しています。
- **すべての標準オペレータ: パラメータ**では、各オペレータのパラメータとその正確なデフォルト値、例、注意すべき点を示しています。
- **NeMo Curatorテキストオペレータ**では、6つの`curator_text_*`オペレータについて説明しています。
- **GPUモデルオペレータ**では、`text_embed`、`text_classify`、`semantic_dedup`（パッケージ`text_models`）、および`topic_tasks`、`topic_classify`（パッケージ`topic_classify`）について説明しています。これらはGPUワーカー上で動作するモデルです。
- オペレータが内部でどのように動作するか、Pythonコードをステップごとに説明した内容: [標準オペレータ: その動作方法](/docs/operators-explained)。

ほとんどのオペレータが共有する特徴：

- **テーブルオペレータ**（`*_records`、`curator_text_*`など）は、任意のテーブル形式のファイル（JSON Lines、JSON（オブジェクトのリスト）、CSV、ParquetまたはORC（ORCは読み込みのみ））や`datasource_read`から読み取ったデータベースページを読み込みます。これらは行をストリーム処理するため、メモリよりも大きなファイルでも問題ありません。また、`format`パラメータでテーブルを再度書き出し（`jsonl`がデフォルト）、`rows`という項目フィールドに設定します。
- **フィールド名**はドットでネストされたオブジェクトを指すことができます：`customer.id`は`{"customer": {"id": …}}`（文字列のキー`customer.id`が優先されます）。オペレータがトップレベルのフィールドのみを受け入れる場合は、そのセクションで明記しています。
- **すべての出力形式は、すべての行のすべてのフィールドを保持します**（行のフィールドが異なる場合でも、MongoDBドキュメントや一部の行に`_errors`が追加される場合でも）。CSVやParquetでは、フィールドがない行には空値（CSVでは空文字、Parquetでは`null`）が設定されます。Parquetの列の値が複数の型を含む場合、テキストとして保存されます。
- **CSVの値はテキストです**。CSVの`amount`が`20`の場合、テキストとして`"20"`になります。一方の値が数値の場合、条件は数値として比較されますが、`allowed`リストや`mask_fields`はそうしません。必要に応じて`reshape_records`で最初にキャストしてください。
- どのパラメータもランパラメータとして使用できます：`${params.name}`。


## データの読み書き: ソースとシンク

すべてのフローは **ソース**（アイテムを作成）から始まり、通常は **シンク** またはエクスポート（結果をどこかに保存）で終わります。これらは最もよく使用するオペレータです。

| あなたがやりたいこと | 使用するオペレータ | 読み込み / 書き込み |
|---|---|---|
| IDCP ストレージ（クール、ウォーム、ホット）内の **ファイル** を処理 | `list_files` | 1つのファイルごとに1つのアイテム |
| 外部ファイルシステム（S3、SFTP、SMB、WebDAV、Hugging Face など）内の **ファイル** を処理 | `datasource_files` | 1つのファイルごとに1つのアイテム |
| データベース、ウェアハウス、検索インデックス、キュー、API、ラックハウステーブル、またはファイルとしてのテーブルの **行** を処理 | `datasource_read` | 1ページの行ごとに1つのアイテム |
| **他のフロー** が公開したものを処理 | `asset_items` | 1つのエクスポートされたデータセットのバージョンのアイテム |
| **行** をデータベース、インデックス、キュー、ベクトルストア、テーブルファイルなどに書き込む | `datasource_write` | 各アイテムの行 |
| **ファイル** を外部ファイルシステムに配置 | `datasource_upload` | 各アイテムのファイル |
| **ファイル** を IDCP ストレージ（通常はホット）に配置 | `publish_files` | 各アイテムのファイル、1つの実行ごとに1つのフォルダ |
| **他のフロー** がステップの結果を使用できるようにする | オペレータなし: ステップの **出力** タブ、*データセットとしてエクスポート* | ステップのアイテムのバージョン |

`datasource_*` オペレータは、**データソース** で登録されたすべてのデータソースに対して、それぞれのシステム（PostgreSQL、MongoDB、Kafka など）ごとに設定された **コネクター** を通じて動作します。1つのオペレータですべてをカバーし、以下のパラメータはどのシステムに適用されるかを指定します。選択されたデータソースに適用されないパラメータは無視されます。

**例フロー**（**フロー** で見つかり、開いて実行可能；各フローの説明はそれが示す内容を示しています）:

| フロー | 示している内容 |
|---|---|
| `example-db-to-db` | `datasource_read`（MongoDB `orders`）→ `filter_records` → `datasource_write`（`order_id` で `big_orders` にアップサート） |
| `example-incremental-read` | `watermark_field: updated_at` を使用した `datasource_read`: 後続の実行は新しいまたは変更された行のみを読み込む → `datasource_write` |
| `example-files-to-hot` | `list_files`（cold:/scans にある PDF）→ `file_info` → `publish_files`（hot:/examples/pdf-info） |
| `example-asset-to-hot` | `asset_items`（`scans-md` というエクスポートされたデータセット）→ `publish_files`（hot:/examples/scans-md） |
| `example-join-databases` | （以下で詳しく説明）2つのデータベースを結合: `datasource_read`（orders）→ ステップの `uses` で宣言された `ctx.datasource` を使用したインライン結合（各注文の顧客を別のデータベースで検索）→ フィールドのインライン更新 → 3番目のデータベースへの `datasource_write` と `combine_records`（`format: parquet`）→ `publish_files`: 1つの Parquet ファイル |
| `example-lookup-join` | コードを使わない同じ結合: `datasource_read`（orders）と `datasource_read`（customers、別のデータベース）→ 顧客ステップで **検索、すべて一致** する `join_records`（各ワーカーが顧客を一度読み込む）→ `combine_records`（`format: csv`） |
| `example-training-dataset` | （以下で詳しく説明）トレーニングデータのレシピ: `list_files` → `curator_text_modify` → `curator_text_filter` → `curator_text_exact_dedup` → Parquet テキスト行、および会話からのチャットメッセージ → データ品質チェック → エクスポートされたデータセット `training-pretrain` と `training-sft`（バージョン付き）→ `publish_files` |
| `example-curator-review` | （以下で説明）*NeMo Curator テキストオペレータ* 一つの `curator_text_modify` に6つの変更子、一つの `curator_text_filter` に17つのフィルタが **アノテーションモード** で使用され、保持された行と拒否された行が横並びに表示される |
| `example-curator-paragraphs` | （以下で説明）`curator_text_add_id` → `curator_text_split` → `curator_text_modify` → 各段落ごとに `curator_text_filter` → `curator_text_join` → `curator_text_exact_dedup` |
| `example-gpu-text-models` | （以下で説明）*GPU モデルオペレータ* で、GPU ワーカー: `list_files` → `text_classify`（各行の品質スコア）→ `text_embed`（各行のベクトル）→ `semantic_dedup`（近似重複を除外）→ `filter_records`（スコアが `min_score` 以上） |

### datasource_read: rows from a data source

Lists the data source's rows in **pages** (`page_size` rows each) and makes **one item per page**; each item holds its rows (JSON Lines), so later steps read them as a table (`input_kind = "records"`, `curator_text_*`, `filter_records`, …); file and text operators (`clean_text`, `publish_files`, …) read a page as a `.jsonl` file. Pages are listed and read **in parallel**.

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` | | the registered data source (**always**) |
| `target` | | what to read: table, collection, index, topic, endpoint, folder, … (see below) |
| `query` | | your own query instead of a plain `target` read (see below) |
| `filter` | | a condition added to the `target` read |
| `columns` | all | only these columns / fields |
| `page_size` | 1000 | rows per item |
| `watermark_field` | | read only rows **newer than last run** (a column such as `updated_at`) |
| `incremental` | false | continue where the last run stopped, without a column (queue offsets, mail UIDs) |
| `partition_by` | primary key | numeric column used to split a big table into parallel ranges (SQL) |
| `format`, `include` | auto, all | file sources read as tables: file format and which files |
| `max_items` | 0 = all | queues: stop after this many messages |
| `max_pages` | 0 = all | APIs: stop after this many pages |
| `options` | `{}` | connector-specific extras, as JSON (rarely needed) |

**What `target`, `query` and `filter` mean for each kind of system:**

| Kind of data source | `target` | `query` | `filter` | Also used |
|---|---|---|---|---|
| **SQL databases** (PostgreSQL, MySQL, MariaDB, SQL Server, Oracle, SQLite, DuckDB, Redshift, CockroachDB, Trino, Snowflake, BigQuery, Databricks) | table, e.g. `orders` | a full `SELECT …` (instead of target) | a WHERE condition, e.g. `status = 'paid'` | `columns`, `watermark_field`, `partition_by` |
| **MongoDB** | collection | filter JSON, e.g. `{"status": "paid"}` | the same (extra filter) | `columns` (projection), `watermark_field` |
| **Cassandra / ScyllaDB** | table | CQL WHERE condition | | `columns` |
| **DynamoDB** | table | filter expression | | |
| **Redis** | key pattern, e.g. `orders:*`; one list key (no `*`) is drained like a queue (each message read once) | | | `max_items` (draining a list) |
| **Neo4j** | node label | a Cypher query returning rows | | |
| **Elasticsearch / OpenSearch** | index or pattern | Query DSL JSON, e.g. `{"match": {"status": "paid"}}` | | `columns`, `watermark_field` |
| **Solr** | collection | Solr `q`, e.g. `status:paid` | | |
| **Kafka, RabbitMQ, SQS, MQTT** (queues) | topic / queue | | | `incremental` (continue from the last offset), `max_items` |
| **Files as tables** (S3, GCS, Azure Blob, HDFS, SFTP, FTP, SMB, WebDAV, HTTP, Hugging Face) | folder or file | | | `format`, `include`, `columns` |
| **Lakehouse tables** (Delta, Iceberg) | table path / `namespace.table` | | row filter, e.g. `year = 2024` | `columns`, `watermark_field` |
| **Vector databases** (Qdrant, Milvus, Weaviate, Pinecone, Chroma) | collection / index | | filter (the store's syntax) | `columns` |
| **REST / GraphQL APIs, Sheets, Salesforce, mail** | endpoint path / worksheet / object / mailbox | query parameters JSON / GraphQL query / SOQL / IMAP search | | `max_pages`, `watermark_field`, `incremental` (mail) |

**データソース → 探索** は、データソースのテーブル、コレクション、またはフォルダを表示し、行のプレビューを提供します。これを使用して、適切な `target` を見つけてください。

**例**

| 目的 | パラメータ |
|---|---|
| MySQLの全体のテーブル | `datasource: shop-mysql`, `target: orders` |
| だけ支払い済みの注文 | … `filter: status = 'paid'` |
| 自分のSQL | `datasource: shop-mysql`, `query: SELECT o.id, c.name FROM orders o JOIN customers c ON …` |
| 毎夜、新しいか変更された行だけ | `target: orders`, `watermark_field: updated_at`（＋スケジュール） |
| MongoDBの特定のタイプのドキュメント | `datasource: events-mongo`, `target: events`, `query: {"type": "click"}` |
| 最後の実行以降のKafkaメッセージ | `datasource: kafka`, `target: clicks`, `incremental: true` |
| S3バケット内のParquetファイルを行として読み込む | `datasource: lake-s3`, `target: exports/2026`, `include: ["**/*.parquet"]` |

**新たに読み込まれたデータのみを読み込む。** `watermark_field` を使用すると、**公開されたバージョン**（サンプルの実行ではなく）の各成功した実行で、読み取った最大値を記憶します（各ステップごとに）。次の実行では、その値より上の行のみが読み込まれます。行が変更される場合は、その列を更新する必要があります。キューまたはメールはこのような列を持っていないため、`incremental: true` は最後のオフセットまたはメッセージから継続します。**このステップから再計算**を行う実行は、フルリフレッシュとなり、ウォーターマークを無視して最初からすべてを読み直します。

### datasource_write: rows into a data source

Writes the rows of each input item (any table file: JSONL, CSV, Parquet, JSON) into the data source, in batches.

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` | | the registered data source (**always**) |
| `target` | | table, collection, index, topic, queue, folder; a template like `{file}` gives one target per input item |
| `mode` | upsert when `key` is set, else insert | `insert` adds rows; `upsert` inserts or replaces the row with the same key. Redis: `set`, `hset`, `rpush`, `xadd` |
| `key` | `[]` | the fields that identify a row: the upsert key, the document id, the message key |
| `row_number_field` | | adds each row's position in its input item under this name (e.g. `_row`), from 0 in every item |
| `item_field` | | adds the input item's key under this name (e.g. `_item`): with `row_number_field`, `key: [_item, _row]` identifies rows that have no id |
| `batch` | 1000 | rows per request |
| `create_if_missing` | true | databases: create the table from the first rows (column types guessed: whole numbers, decimals, true/false, and text of any length; key columns hold up to 255 characters) |
| `vector_field` | `vector` | vector databases: the field holding the embedding |
| `format` | jsonl | file data sources: write the rows as jsonl, csv or parquet files |
| `options` | `{}` | connector-specific extras, as JSON |

**By kind of system**

| Kind | `target` | Upsert by `key` uses |
|---|---|---|
| SQL databases | table (created if missing) | `ON CONFLICT` (PostgreSQL, SQLite), `ON DUPLICATE KEY` (MySQL, MariaDB), others: delete-then-insert of the batch's keys in one transaction |
| MongoDB | collection | replace by those fields |
| Elasticsearch / OpenSearch / Solr | index / collection | the document id |
| Kafka, RabbitMQ, SQS, MQTT | topic / queue | the message key |
| Redis | key prefix | `mode` decides: `set`, `hset`, `rpush`, `xadd` |
| Vector databases | collection | the point id; `vector_field` is the embedding |
| Lakehouse tables | table | merge by key |
| File data sources | folder | (none: one file per input item, in `format`) |

**Examples:** upsert customers into PostgreSQL: `datasource: crm-pg`, `target: customers`, `key: ["id"]`. Append events to MongoDB: `target: events` (no key). Send each row to Kafka: `target: orders-out`, `key: ["order_id"]`.

Writing is safe to repeat with a `key` (upsert): a retried or re-run item writes the same rows again without duplicates. Without a key (insert), a re-run adds the rows again.

Some systems cannot be written to (read-only APIs, catalogs): the step then fails with *"… cannot be written to"*. Files go to file systems with `datasource_upload`, not `datasource_write`.

### ファイル: list_files, datasource_files, datasource_upload, publish_files, stage

| オペレータ | パラメータ | 備考 |
|---|---|---|
| `list_files` (ソース) | `backend` (デフォルト: cold), `prefix` (フォルダ), `include` (デフォルト: `**/*`), `exclude`, `strip_ext` | IDCP ストレージ内のファイル1つずつを項目として表示; 項目のキーは拡張子を除いたパス (`2023/contracts/nda`) で、後続のステップで保持されます。変更されていないファイルは認識され、再利用されます |
| `datasource_files` (ソース) | `datasource`, `path`, `include`, `exclude`, `strip_ext` | 外部ファイルシステムの同じ処理を行います; ワーカーによって遅延読み込みされます |
| `datasource_upload` (シンク) | `datasource`, `path`, `run_folder` (デフォルト: true), `ext` | 各項目のファイルを `<path>/<run id>/<key><ext>` にコピーします; `run_folder: false` の場合、`<path>/<key><ext>` にコピーします (最新の実行で上書きされます) |
| `publish_files` (シンク) | `backend` (デフォルト: hot), `path`, `ext`, `layout` | 各項目のファイルを IDCP ストレージにコピーし、`<backend>/<path>/<run id>/` に配置します。`layout: tree` (デフォルト) はキーのフォルダを保持します: `<key><ext>`。`layout: flat` はすべてのファイルを1つのフォルダに配置し、キーの `/` を `-` に変換します: キー `part-00000/00003` は `part-00000-00003.parquet` になります |
| `stage` (マップ) | | 冷蔵ストレージ内のファイルを実行の温かい作業エリアにコピーし (同じ相対パス)、後続のステップが高速にローカルコピーを読み取れるようにします |

インクルードパターン: `**/*.pdf` (任意の深さにあるすべてのPDFファイル), `2024/*.csv` (2024/直下のCSVファイル), `["**/*.json", "**/*.jsonl"]` (複数パターン). パターンは `prefix` / `path` に対して相対パスでマッチします.

項目キー: `strip_ext: true` (デフォルト) の場合、`scans/a.pdf` と `scans/a.png` はどちらもキー `scans/a` になり、2つ目のファイルが1つ目のファイルと衝突します。同じフォルダに拡張子の異なる同じ名前のファイルがある場合は `strip_ext: false` を設定してください.

**レイアウトについて**. 実行の独自フォルダは一時的な作業エリアであり、そこでレイアウトは重要ではありません。後続のステップが項目を読み込むためです。公開するファイルについては重要です。`flat` を使用する場合は、ファイルが**1つのテーブルの部分**である場合、例えば `split_parquet` の出力 (`<run id>/part-00000-00000.parquet`, `part-00000-00001.parquet`, …) など、ほとんどのツール (pyarrow, DuckDB, Spark) および IDCP のフォルダスキャンが1つのフォルダを1つのテーブルとして読み込むためです。フォルダが意味を持つ場合は `tree` を使用してください、例えば `list_files` のキーのように `2024/contracts/nda`。`flat` の場合、`a/b` と `a-b` のような `/` と `-` で区別されるキーは同じ名前になり、後続のコピーで前のファイルが上書きされます.

`publish_files` は他のステップと同様にキャッシュされます: 入力が変更されていない再実行では、項目は**再利用**され、前の実行で公開したファイルへのポインタを保持します (その実行のフォルダ内)。新しい実行のフォルダ内にコピーは行われません。ステップで **Recompute from** を使用して再度コピーしてください。`datasource_upload` はキャッシュされません: すべての実行で再度アップロードされます。

### asset_items: エクスポートされたデータセットを読み込む

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `asset` |  | エクスポートされたデータセットの名前（**常に**） |
| `version` | `latest` | 特定のバージョンを指定するか、`latest` を指定して最新バージョンを指定 |
| `page_size` | 2000 | 1ページに表示するアイテム数 |

各アイテムは、プロデューサーのキー、ファイル、およびフィールドを保持しています。オペレータとそのパラメータは、エクスポートされたデータセットが *データアセット* と呼ばれていた頃の古い名前（`asset`）を保持しています。詳しくは、[データセット](/docs/datasets)、*エクスポートされたデータセット* を参照してください。

## 作業例: 2つのデータベースを結合し、更新して、3番目のデータベースに書き込み、Parquet形式で保存（インクリメンタル）

フロー **`example-join-databases`**（**フロー**の下にある）は、ソースとシンクを含む完全で現実的なデータパイプラインを示しています。このセクションでは、このフローをステップごとに説明し、自分自身のフローを構築する手助けをします。

### 目標

- **注文**は1つのデータベースに、**顧客**は別のデータベースに存在します。
- すべての注文には、顧客の詳細（名前、業種、セグメント、割引）が含まれるべきで、一部のフィールドは計算されるべきです（純額、サイズバンド）。その結果は、**3番目のデータベース**（データウェアハウス）に書き込まれ、さらに**Parquetファイルとして保存**する必要があります。
- フローが後に再度実行される場合、**新しいまたは変更された注文のみ**を処理する必要があります。すべてのデータを再処理するのではなく、インクリメンタルに処理する必要があります。

### The data

| Data source | Database | Table (collection) | Holds |
|---|---|---|---|
| `demo-mongo` | `idfp_demo` | `orders` | `order_id`, `customer`, `amount`, `updated_at` |
| `crm-mongo` | `idfp_crm` | `customers` | `customer`, `name`, `industry`, `segment`, `discount` |
| `warehouse-mongo` | `idfp_warehouse` | `orders_by_customer` | the joined, updated orders (written by the flow) |

The three data sources are registered under **Data sources**. In the example they are three databases on the same MongoDB server; with real systems (PostgreSQL for the CRM, a warehouse database, …) only the data sources change, not the flow.

### The flow

```
orders        datasource_read   demo-mongo → orders, 25 rows per item, watermark updated_at
   │
join          inline map        adds each order's customer (looked up in crm-mongo → customers)
   │
update        inline map        net_amount, band, updated_by; drops _id
   ├─────────────────────────────┐
to_warehouse                   table          combine_records: all rows into one table, format parquet
datasource_write                  │
warehouse-mongo → orders_by_customer, upsert by order_id
                               parquet        publish_files → hot:/examples/joined-orders/<run id>/all.parquet
```

YAML（エディタの **YAML** ビューも同じです）：

```yaml
steps:
  orders:
    operator: datasource_read
    params: {datasource: demo-mongo, target: orders, page_size: 25, watermark_field: updated_at}
  join:
    inputs: [orders]
    uses: [crm-mongo]                  # the data source the code opens
    code: {source: "…JoinCustomers…"}  # inline logic, see below
  update:
    inputs: [join]
    code: {source: "…UpdateFields…"}
  to_warehouse:
    operator: datasource_write
    inputs: [update]
    params: {datasource: warehouse-mongo, target: orders_by_customer, key: [order_id]}
  table:
    operator: combine_records
    inputs: [update]
    params: {sort_by: [order_id], format: parquet}
  parquet:
    operator: publish_files
    inputs: [table]
    params: {backend: hot, path: examples/joined-orders}
```

### ステップごと

**1. `orders`: 注文を読み込む (`datasource_read`).** `demo-mongo` の `orders` テーブルを 25 行ずつページ単位で読み込み、各ページが 1 つのアイテム（60 個の注文の場合 3 つのアイテム）になります。次のステップでページが並列で処理されます。`watermark_field: updated_at` により、読み込みがインクリメンタルになります（以下 *再度実行* を参照）。

**2. `join`: 各注文に顧客情報を追加（インラインロジック）。** このステップのコードは以下のように簡潔に表されます：

```python
class JoinCustomers(Operator):
    input_kind = "records"                       # gets the rows of one page as a list of dicts
    params = {"crm": param("crm-mongo"), "table": param("customers"), "key": param("customer")}

    def setup(self, ctx):                        # once per worker, before any page
        crm = ctx.datasource(self.p["crm"])      # allowed because the step lists crm-mongo in `uses`
        self.customers = {}
        for part in crm.partitions({"target": self.p["table"]}):
            for row in crm.read(part):
                self.customers[row[self.p["key"]]] = row      # index: customer → customer row

    def process(self, orders, ctx):              # once per page of orders
        joined = []
        for o in orders:
            c = self.customers.get(o.get(self.p["key"]), {})  # the customer with the same key
            joined.append({**o, "customer_name": c.get("name"), "industry": c.get("industry"),
                           "segment": c.get("segment"), "discount": c.get("discount", 0.0)})
        return joined
```

- 顧客テーブルは**各ワーカーごとに1回**（`setup`で）読み込まれ、メモリ上に辞書として保持されます。その後、各注文は辞書検索によって結合されます。これは**ブロードキャスト結合**です：片方が小さい（顧客）で、もう片方が大きい（注文）場合に有効です。顧客は数百数千件程度まで問題ありません。
- **結合フィールド**は`key`パラメータ（パラメータタブ）です（両テーブルに共通するフィールド）。両テーブルに`customer_id`がある場合、`key: customer_id`と設定します。
- **一致しない注文は保持**され、顧客フィールドが空になります（*左結合*）。*内部結合*の場合は、`if not c: continue`でスキップします。
- **重複するキー**：2つの顧客が同じキーを持つ場合、最後に読み込まれたものが優先されます。
- **異なるフィールド名**（注文が`customer_id`、顧客が`id`）：コードに2つのパラメータ（`order_key`、`customer_key`）を渡し、1つをインデックス用、もう1つを検索用に使用します。
- このステップは、**入力 → このステップのコードが開くデータソース**に`crm-mongo`をリストアップする必要があります：ステップのコードは、宣言したデータソースのみを開くことができます。

**3. `update`: フィールドを更新（インライン論理）。** すべての結合行に対して：

```python
r["net_amount"] = round(amount * (1 - discount), 2)                         # price after the customer's discount
r["band"] = "large" if amount >= 500 else "medium" if amount >= 100 else "small"
r["updated_by"] = ctx.run_id                                                # which run wrote it
# and MongoDB's internal _id is removed: the warehouse makes its own
```

**4. `to_warehouse`: 3番目のデータベース (`datasource_write`) に書き込む。** `orders_by_customer` に `warehouse-mongo` に行を書き込みます。`key: [order_id]` により、**upsert** が行われます: 新しい注文は挿入され、既に存在する注文は**上書き**されます。再度実行しても重複は作られません。

**5. `table` + `parquet`: 1つのParquetファイル (`combine_records` + `publish_files`)。** `combine_records` は集約処理で、すべてのページを待って、その行を**1つの**テーブルにまとめ、`order_id` でソートして**Parquet**形式で書き込みます。`publish_files` はそのファイルをIDCPストレージにコピーします: `hot:/examples/joined-orders/<run id>/all.parquet`。各実行ごとに新しいフォルダが作られます。

`update` の後の2つのブランチは独立して実行されます: 一方ではページごとにデータベースに書き込まれ、もう一方では最後のページを待ってParquetファイルが作成されます。

### 再実行: 新しいまたは変更された注文のみ

`orders` ステップに `watermark_field: updated_at` を設定します:

1. 成功した実行では、そのフローとステップで読み取った最高の `updated_at` を記憶します。
2. 次の実行では、`updated_at` が**新しい**注文のみを読み込みます。

テストで確認された結果（例の2回の実行）:

| | 初回実行 | 2回目実行 |
|---|---|---|
| 読み取った注文 | すべての60件（3ページ） | **4件**: 3件の新しい注文 (`o-0060` … `o-0062`) と1件の編集 (`o-0000`, 金額 854.12 → 999.99) |
| 記憶されたウォーターマーク | `2026-11-18T05:00` | `2026-12-09T09:15` |
| ワーキングストア | 60行 | **63行**: 3行追加、`o-0000` が上書き（総金額 879.99）、他の59行は変更なし |
| 実行のParquetファイル | 60行 | **4行**: その実行の注文のみ |

知っておくべきこと:

- **列は毎回行の変更とともに変更される必要があります。** `updated_at` が更新されないで編集された注文は再度読み込まれません。もし**新しい**注文のみが重要であれば、作成日 (`created_at`) や増加するIDを使用してください。
- **各実行のParquetファイルはその実行の行のみを保持します。** 1つの完全なファイルが必要な場合は、データベーステーブルを読み取ってParquetに書き込む小さな2番目のフローを使用してください。
- **顧客の変更は古い注文を再結合しません。** 1回の実行で読み取った注文のみがその時点の顧客データを取得します。完全な再取得が必要な場合は、`orders` から**再計算**を実行してください。
- **自動で実行する:** フロー設定 → トリガー → スケジュール、例: `0 * * * *`（UTCで毎時間）。スケジュールされた実行では、最新の**公開**バージョンが使用されるため、フローを最初に公開してください。
- **失敗した実行では**ウォーターマークが移動しません: 次の実行では同じ注文を再度読み込み、upsertによりワーキングストアは重複を排除します。

### 変種

| あなたが望むこと | 変更内容 |
|---|---|
| MongoDBではなくSQLデータベース | データソースとして登録し、`target`がテーブル名（`filter`はSQLの`WHERE`句）になります |
| 一部の注文のみ | `orders`ステップで`filter`を適用、例: MongoDBでは`{"status": "paid"}`、SQLでは`status = 'paid'` |
| 注文のすべてのバージョンを保持する倉庫 | `datasource_write`で`key`を指定しない（挿入）: 各実行が追加されます |
| S3やSFTPなどの外部システム上のParquet | `publish_files`を`datasource_upload`に置き換え、ファイルデータソースにアップロード |
| ParquetではなくCSVまたはJSON Lines | `combine_records`で`format: csv`または`jsonl`を指定 |
| コードを使わずに結合 | `join_records`でCRMテーブルを読み込む`customers`ステップと照合（マッチ全件）を使用: 例として`example-lookup-join`のバンドルされたフローを参照 |
| 2つの非常に大きなテーブル（どちらもメモリに収まらない） | このパターンは使わない: ブロードキャスト結合は一方がメモリに収まる必要があります |

## 作業例: トレーニングデータセットを公開する（レシピ）

フロー **`example-training-dataset`**（**Flows**の下）は、素データテキストを言語モデルがトレーニングに使用する2種類のデータに変換し、品質をチェックして、**バージョン付き**のデータとして公開します。これはNVIDIAのNemotronデータセットのサンプルを`cold:/nemotron`に配置し、`curator_text_*`オペレータを使用します（以下で説明する*NeMo Curatorテキストオペレータ*を参照してください）。

### 2つの形式

| 種別 | 使用目的 | 1行 | 書き方 | エクスポートされたデータセット | ファイル |
|---|---|---|---|---|---|
| **pre-training** | モデルに平文テキストから言語を教える | `{"id": …, "text": "…"}` | Parquet | `training-pretrain` | `warm:/training/pretrain/<run id>/all.parquet` |
| **fine-tuning** (SFT) | それをアシスタントのように答えることを教える | `{"id": …, "messages": [{"role": "user", "content": "…"}, {"role": "assistant", "content": "…"}]}` | JSON Lines | `training-sft` | `warm:/training/sft/<run id>/…/*.jsonl` |

### フロー

```
web_text   list_files              CC-High-Quality + CC-MATH Parquet files (one item per file)
   │
clean      curator_text_modify     Unicode and whitespace repair
   │
filter     curator_text_filter     drop rows: fewer than 50 words, many repeated lines, too many URLs
   │
dedupe     curator_text_exact_dedup  drop exact copies, across all files (aggregate)
   │
pretrain   reshape_records         keep id + text, Parquet          ◀ checks · export training-pretrain
   │
publish_pretrain  publish_files    warm:/training/pretrain/<run id>/

sft_text   list_files              SFT-General + SFT-MATH Parquet files
   │
to_chat    inline map (ToChat)     text → messages                 ◀ checks · export training-sft
   │
publish_sft  publish_files         warm:/training/sft/<run id>/
```

二つのブランチは互いに関係がなく、並行して実行されます。

### ステップごとに

**1. `web_text` / `sft_text`: ファイルを検索 (`list_files`).** 冷蔵庫ストレージにある各一致するファイルが1項目になります。そのため、次のステップではファイルが並列で処理されます。

**2. `clean`: テキストを修復 (`curator_text_modify`).** 破損したUnicodeや不自然な空白を修正し、同じテキストが2つの方法で書かれた場合でも同じテキストになるようにします（これは重複削除に役立ちます）。

**3. `filter`: 不良な行を削除 (`curator_text_filter`).** Curatorの3つのフィルターがすべての行に適用されます：`WordCountFilter`（少なくとも50語）、`RepeatedLinesFilter`（ほとんどが繰り返しの行ではない）および`UrlsFilter`（ほとんどがリンクではない）。アイテムの **フィールド** には、各フィルターがどのくらいの行を削除したかが表示されます。

**4. `dedupe`: 完全なコピーを削除 (`curator_text_exact_dedup`).** アグリゲート処理です。すべてのファイルを待つため、コピーが **別の** ファイルにある場合でも、行が削除されます。

**5. `pretrain`: 最終的な行 (`reshape_records`).** みずから`id`と`text`のみを保持し、Parquet形式で出力します。その **チェック** タブには、良い結果の基準が表示され（以下参照）、**出力** タブではデータセット`training-pretrain`としてエクスポートされます。

**6. `to_chat`: テキストをチャットメッセージに変換（インラインロジック）。** サンプルでは2つの方法で会話が書かれ、このステップは両方を読み込みます：

```
<extra_id_1>User                        input: What is 2 + 2?  output: 4
What is 2 + 2?
<extra_id_1>Assistant
4
```

各メッセージは`messages: [{"role": "user", …}, {"role": "assistant", …}]`の形式になります。ユーザーとアシスタントのメッセージのどちらもない行は省略され（そのカウントは項目の`dropped`フィールドに記録されます）、`training-sft`としてエクスポートされます。

**7. `publish_pretrain` / `publish_sft`: ファイルをコピーする（`publish_files`）。** 人々やツールが温存ストレージに plain ファイルを必要とする場合に使用します。

### データ品質チェック

| ステップ | チェック | 重大度 | 理由 |
|---|---|---|---|
| `pretrain` | `min_rows` 500 | エラー | ほぼ空の結果は上流で何かが壊れたことを示します |
| `pretrain` | `not_null` text, `unique` text | エラー | 空行やコピーはトレーニングに悪影響を及ぼします |
| `pretrain` | `text_length` 200 – 200,000 文字 | エラー | 非常に短い行は学習にあまり役立ちません。非常に長い行は通常ゴミです |
| `pretrain` | `max_pii` 8 % | 警告 | テキスト中にメール、電話番号、カード番号が含まれています |
| `pretrain` | `max_drop_ratio` 30 % | 警告 | 最後に公開されたランよりも大幅に少ない行数です |
| `to_chat` | `min_rows` 100, `chat_format` messages | エラー | 各行が有効な会話である必要があります |
| `to_chat` | `max_pii` 8 % | 警告 | メッセージ中に個人データが含まれています |

**エラー**チェックが失敗すると、ランが失敗し、**エクスポートされたデータセットの新しいバージョンが作成されません**。トレーナーは最後に成功したバージョンを引き続き使用します。**警告**チェックが失敗してもランは停止しません。ランページに表示され、通知が送信され（データセットの所有者にも送信されます）。詳しくは、[Building flows](/docs/building-flows)の「Quality checks」セクションをご覧ください。

### バージョン

すべての成功した実行は、エクスポートされたデータセット（`training-pretrain` v1, v2, …）に**1つのバージョン**を追加します。バージョンはその実行で生成されたファイルのリストとそのチェックサムを正確に記録し、その後は変更されません。そのため：

- モデルは常にそのモデルが訓練された正確なデータにトレース可能になります（モデルと一緒にバージョン番号を記録してください）；
- 新しい実行は以前の訓練で使用された内容を変更しません；
- 変更されていない部分は再計算されません：2回目の実行では**キャッシュされたステップが再利用**され、バージョンは以前の実行で生成されたファイルを指すことができます。ファイルリストはバージョンからではなく、フォルダから取得してください。

テストで確認された結果（2つの実行）：1,739行のウェブデータ → フィルタリング後は1,540行（66行は短すぎる、132行は繰り返しの行が多い、1行はリンクのみ）となり、重複削除には使用可能なデータが残っていませんでしたが、すべてのチェックは通過しました（3.2％の行に個人データが含まれる：警告レベル、失敗ではありません）；2,000件の会話、1件も削除されませんでした。2回目の実行ではすべてのステップを再利用し、2つのエクスポートされたデータセットのバージョンv2を生成しました。

### テナントが最新バージョンをどのように見つけるか

| から | 方法 |
|---|---|
| 他のフロー | `asset_items` オペレータで `asset: training-sft`（`version: latest` がデフォルト、または固定番号） |
| スクリプト | `GET /api/v1/assets/training-sft/versions/latest/items?limit=1000`（サインイントークン付き）：バージョン番号と各ファイルの `output_uri` とチェックサム |
| ユーザー | **データカタログ → データセット** → `training-sft`（種類 *エクスポート*）、**バージョン**タブ：バージョン、各バージョンがどの実行から来たか、そのファイル |
| プレーンファイル | バージョンが来た実行の `warm:/training/sft/<run id>/` |

トレーニングを自動的に開始するには、トレーニングフローの設定（フロー設定 → トリガー）で **このデータセットに新しいバージョンが追加されたときに実行する** をチェックし、`training-sft` を指定してください：新しいバージョンが出現するたびに実行されます。

### 変化の種類

| 望むこと | 変更 |
|---|---|
| 自分のテキスト | `web_text` (`list_files`) を自分のファイルにポイントする、または `datasource_read` を使って行を読み込む |
| より厳しいフィルタリング | `filter` により多くのフィルタを追加する（下記の `curator_text_filter` を参照）、または `min_words` を上げる |
| 近似コピーが取り除かれるのが早すぎる | これは組み込まれていない：みつかるのは正確なコピーのみ |
| IDCP の外のファイル | `publish_files` を `datasource_upload` に置き換えて、ファイルデータソースにアップロードする |
| データが変更されたときだけ新しいバージョン | トレーニング前に、バージョンのチェックサムを前のバージョンのチェックサムと比較する |

## 一目でわかる：データソース

| オペレータ | 何をするか | パラメータ |
|---|---|---|
| [`asset_items`](/operators/asset_items) | 他のフローによってエクスポートされたデータセットのアイテムを読み込む - 特定のバージョン（デフォルトでは最新）のアイテム。 | `asset`, `version`, `page_size` |
| [`datasource_files`](/operators/datasource_files) | ファイルデータソース内のファイルを任意の深さで一覧表示（1ファイルごとに1項目、ワーカーによって遅延読み込み）。 | `datasource`, `path`, `include`, `exclude`, `strip_ext` |
| [`datasource_read`](/operators/datasource_read) | 任意のデータソース（データベース、ウェアハウス、検索インデックス、トピック、API、ファイルとしてのテーブル）から行を読み込む。1パーティションごとに1項目。 | `datasource`, `target`, `query`, `filter`, `columns`, `page_size`, `watermark_field`, `incremental`, `partition_by`, `format`, `include`, `max_items`, `max_pages`, `options`, `_since`（プラットフォームによって設定） |
| [`list_files`](/operators/list_files) | ストレージのプレフィックス以下のファイルを任意の深さで一覧表示（1ファイルごとに1項目、キーは相対パス）。 | `backend`, `prefix`, `include`, `exclude`, `strip_ext` |
| [`topic_tasks`](/operators/topic_tasks) | `topic_classify` のタスクの一覧を表示：各 Parquet ファイルは、約 `target_rows` 行の全体の行グループを処理するタスク。 | `backend`, `prefix`, `include`, `exclude`, `target_rows`, `threads` |

## 一目でわかる：マップ（1項目入力、1項目出力）

| オペレータ | 何をするか | パラメータ |
|---|---|---|
| [`chunk_score`](/operators/chunk_score) | *例（カスタム）*：各チャンクのOCR品質（0..1）を単語の形状からスコアを付与 | — |
| [`clean_text`](/operators/clean_text) | テキストを正規化：ユニコード形式、空白、制御文字、ケース | `unicode_form`, `collapse_spaces`, `max_blank_lines`, `strip_control`, `lowercase`, `ext` |
| [`convert_records`](/operators/convert_records) | CSV、JSON、JSON Lines、Parquetのテーブルを変換 | `format` |
| [`curator_text_add_id`](/operators/curator_text_add_id) | テーブルの各行に一意のIDを割り当てる | `id_field`, `prefix`, `overwrite`, `format` |
| [`curator_text_filter`](/operators/curator_text_filter) | NeMo Curatorのテキストフィルタ（Curator 1.5.0で35種類）で行を保持または削除 | `filters`, `text_field`, `mode`, `add_scores`, `format` |
| [`curator_text_join`](/operators/curator_text_join) | `curator_text_split`で作成された部分を1ドキュメントごとに1行に戻す | `document_id_field`, `separator`, `text_field`, `segment_id_field`, `format` |
| [`curator_text_modify`](/operators/curator_text_modify) | NeMo Curatorのモディファイアで各行のテキストを再構成 | `modifiers`, `text_field`, `output_field`, `format` |
| [`text_classify`](/operators/text_classify) | *GPU*：テキストフィールドに分類器のラベルとスコアを追加（Hugging Faceモデル） | `field`, `model`, `label_field`, `score_field`, `scores_field`, `max_length`, `batch_size`, `device`, `format` |
| [`topic_classify`](/operators/topic_classify) | *GPU*：`topic_tasks`のタスクの各行のトピック（24のトピックから上位2つ、WebOrganizer/TopicClassifier-NoURL）を取得 | `model`, `text_col`, `keep_cols`, `max_len`, `token_budget`, `tok_workers`, … |
| [`text_embed`](/operators/text_embed) | *GPU*：テキストフィールドに埋め込みベクトルを追加（sentence-transformersモデル） | `field`, `model`, `output_field`, `normalize`, `batch_size`, `device`, `format` |
| [`curator_text_split`](/operators/curator_text_split) | 各行のテキストを部分（行）に分割（例：段落） | `separator`, `text_field`, `segment_id_field`, `format` |
| [`derive_fields`](/operators/derive_fields) | テンプレートからフィールドを追加（例：{full_name: '{first} {last}'}） | `fields`, `types`, `format` |
| [`file_info`](/operators/file_info) | 各ファイルの情報を記述：サイズ、SHA-256、タイプ、テキスト行数、テーブル詳細（Parquet）、およびオプションですべてのレコード | `records`, `summarize_fields`, `preview_chars`, `record_link` |
| [`filter_records`](/operators/filter_records) | 条件に合致する行を保持（例：amount > 100 かつ status == 'paid'） | `where`, `keep`, `format` |
| [`fix_ocr`](/operators/fix_ocr) | *例（カスタム）*：チャンクのテキスト内の一般的なOCRエラーを修正 | `dictionary` |
| [`flatten_records`](/operators/flatten_records) | ネストされたオブジェクトをa.b列に展開し、リストフィールドを行に展開 | `explode`, `separator`, `format` |
| [`http_request`](/operators/http_request) | すべての項目に対してHTTP APIを呼び出す：URL、クエリ、ボディに項目の値を含め、リトライ、レート制限、一度に送信するリクエスト数、応答を項目に追加 | `url`, `method`, `query`, `headers`, `body`, `body_field`, `body_template`, `response_field`, `output`, `out_field`, `fail_on_status`, `retries`, `backoff_s`, `rate_per_s`, `concurrency`, `timeout_s`, `verify_tls` |
| [`join_records`](/operators/join_records) | 他のステップのテーブルの一致する行と結合（ステップの検索、すべてのマッチ）：内部結合または左結合 | `on`, `left_on`, `right_on`, `how`, `columns`, `suffix`, `format` |
| [`mask_fields`](/operators/mask_fields) | 顧客情報の保護：ハッシュ、抹消、または最後の4文字を保持 | `fields`, `method`, `salt`, `format` |
| [`pdf_text`](/operators/pdf_text) | *例（カスタム）*：PDFのテキストレイヤーをMarkdownとして抽出し、1ページごとにセクションを分割 | `page_marker` |
| [`records_to_files`](/operators/records_to_files) | テーブルのすべてのレコードをそのテーブルファイル名のフォルダに個別ファイルとして書き出す（例：Markdown） | `name_template`, `body_field`, `ext`, `front_matter` |
| [`reshape_records`](/operators/reshape_records) | フィールドを選択、削除、リネーム、キャストし、デフォルト値を埋め込む | `select`, `drop`, `rename`, `cast`, `defaults`, `format` |
| [`sample_records`](/operators/sample_records) | 一貫性のあるランダムなサンプルを取得（行数または割合） | `rows`, `fraction`, `seed`, `format` |
| [`sort_records`](/operators/sort_records) | 1つまたは複数のフィールドで行をソート | `by`, `descending`, `limit`, `format` |
| [`stage`](/operators/stage) | 冷蔵ストレージからランの温かい作業エリアにファイルをコピー（同じ相対パス） | — |
| [`validate_records`](/operators/validate_records) | ルール（必須、型、範囲、許可された値、パターン）に従って行を検証 | `required`, `types`, `ranges`, `allowed`, `patterns`, `on_invalid`, `format` |

## 一目でわかる：分割（1項目を複数に）

| オペレータ | 何をするか | パラメータ |
|---|---|---|
| [`expand_list`](/operators/expand_list) | リストファイル（JSON、JSONLまたはパスのCSV）を、1項目ずつに変換します。 | `backend`, `strip_ext` |
| [`md_chunker`](/operators/md_chunker) | *例（カスタム）*。Markdownを`max_chars`文字程度のチャンクに分割し、段落の境界で区切ります。 | `max_chars` |
| [`rows_to_items`](/operators/rows_to_items) | 行ごとに1項目を作成（JSON形式）、例えば顧客ごとに1件のリクエストを作成します。 | `key_field` |
| [`split_records`](/operators/split_records) | テーブルを項目に分割：N行ずつに分割するか、あるフィールドの値ごとに1項目を作成します。 | `rows_per_item`, `by`, `format` |
| [`split_parquet`](/operators/split_parquet) | 大きなParquetファイルを小さなParquetファイルに分割し、クラスターが作業を共有できるようにします。`parquet_plan`の後、1つのテーブルとして番号付けされます。 | `target_mb`, `rows_per_piece`, `compression`, `keep_small` |
| [`parquet_plan`](/operators/parquet_plan) (ソース) | `split_parquet`が1つのテーブルとしてピースを番号付けするために、Parquetファイルのフッターから分割計画をリストします。 | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `rows_per_piece`, `threads` |
| [`parquet_slices`](/operators/parquet_slices) (ソース) | 虚擬的な分割：`target_mb`程度の行グループごとに1項目を作成します。何もコピーされません。 | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `threads` |
| [`unzip_files`](/operators/unzip_files) | .zipアーカイブを展開：アーカイブ内のファイルごとに1項目を作成します。 | `include`, `max_mb`, `strip_ext` |

## 一目でわかる：merge（子を一つにまとめる）

| オペレータ | 何をするか | パラメータ |
|---|---|---|
| [`merge_json`](/operators/merge_json) | 一つの親の子を順番に一つのJSONリストにまとめます。 | — |
| [`merge_text`](/operators/merge_text) | 一つの親の子を順番に一つのテキストファイルに結合します（例：チャンク→ドキュメント）。 | `field`, `separator`, `ext` |

## 一目でわかる：aggregate（すべての項目、またはグループを一つにまとめる）

| オペレータ | 何をするか | パラメータ | 平行処理 |
|---|---|---|---|
| [`aggregate_records`](/operators/aggregate_records) | 行をフィールドでグループ化し、合計（カウント、合計、平均、最小値、最大値、ユニーク値）を計算します。任意のサイズ：並列スライスで実行されます。 | `by`, `metrics`, `format` | はい |
| [`chunk_threshold`](/operators/chunk_threshold) | *例（カスタム）*。品質閾値：ドキュメントごとまたはすべての平均の上位Nチャンクスコア。 | `field`, `top_n`, `factor` |  |
| [`combine_records`](/operators/combine_records) | すべての項目の行を一つのテーブルに結合します（オプションでソート）。任意のサイズ：並列スライスで実行されます。 | `sort_by`, `descending`, `source_field`, `format` | はい |
| [`concat_text`](/operators/concat_text) | すべての項目のテキストをキーフィールドの順番で一つのファイルに結合します。任意のサイズ：並列スライスで実行されます。 | `separator`, `header`, `field`, `ext` | はい |
| [`curator_text_exact_dedup`](/operators/curator_text_exact_dedup) | すべての項目のテキストが他の行と完全に同じである行を削除します。 | `text_field`, `keep`, `add_hash`, `format` | はい |
| [`dedupe_records`](/operators/dedupe_records) | すべての項目の重複行を削除します（キーのフィールドまたは全体の行で）。任意のサイズ：並列スライスで実行されます。 | `by`, `keep`, `keep_empty`, `format` | はい |
| [`semantic_dedup`](/operators/semantic_dedup) | *GPU*。ベクトルのコサイン類似度に基づいて、すべての項目の近似重複行を削除（またはマーク）します。 | `field`, `threshold`, `action`, `duplicate_field`, `similarity_field`, `drop_vectors`, `block_rows`, `device`, `format` | スライスが集約され、1つのタスクが比較します |
| [`summarize_items`](/operators/summarize_items) | 項目の1つの要約：カウント、総サイズ、およびその数値フィールドの合計。並列スライスで実行されます。 | `fields` | はい |
| [`zip_files`](/operators/zip_files) | すべての項目を1つの.zipファイルにまとめます（パス = 項目のキー）。ストリーム処理：任意のサイズのファイル。 | `max_mb` |  |

## 一目でわかる：シンク（ランの外にデータを書き込む）

| オペレータ | 何をするか | パラメータ |
|---|---|---|
| [`datasource_upload`](/operators/datasource_upload) | 入力ファイルをファイルデータソース（S3、SFTP、SMB、WebDAV、Hugging Face、など）にアップロードします。 | `datasource`, `path`, `run_folder`, `ext` |
| [`datasource_write`](/operators/datasource_write) | データソースに行を書き込みます：キーによる挿入またはアップサート（データベース、インデックス、ベクトルストア）、公開（トピック、キュー）、ファイル。 | `datasource`, `target`, `mode`, `key`, `row_number_field`, `item_field`, `batch`, `create_if_missing`, `vector_field`, `format`, `options` |
| [`publish_files`](/operators/publish_files) | 入力ファイルを <backend>/<path>/<run id>/<key><ext>（バージョン管理された結果フォルダ）に公開します。 | `backend`, `path`, `ext`, `layout` |

## すべての標準オペレータ：パラメータ

すべての標準オペレータのパラメータ、デフォルト値、および形状（`curator_text_*` オペレータは以下のセクションに、例のオペレータは最後にまとめます）でグループ化しています。これらはステップの **パラメータ** タブで設定できます。また、何でもランパラメータ（`${params.name}`）として設定可能です。各項目ではオペレータが読み書きする内容、例、および注意点を示します。

### ソースオペレータ

#### asset_items

エクスポートされたデータセットのアイテムを読み込む - そのバージョン（デフォルトでは最新バージョン）のアイテムを、別のフローによってエクスポートしたものです。*(ソース: アイテムを生成します)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `asset` |  | エクスポートされたデータセット名。 |
| `version` | `latest` | バージョン番号または 'latest'。 |
| `page_size` | `2000` | 1ページあたりのアイテム数。 |

各アイテムは、プロデューサーのキー、ファイル、メタデータ、チェックサムを保持しています。チェックサムはフィンガープリントであり、変更されていないアイテムは次の実行で再利用されます。ページは並列でリストされます。

- **例:** `asset: training-sft`（常に最新バージョン）、または `asset: scans-md`、`version: 3`（固定）。
- **注意点:** `latest` はプロデューサーに従います。新しいバージョンが登場すると、フローが読み込むデータが変わります。結果が再現可能であることが必要であれば、バージョン番号を固定してください。実行はそのバージョンのリーダーとして記録されます（[血縁関係](/docs/lineage)を参照してください）。

#### datasource_files

ファイルデータソース内のファイルを任意の深さで一覧表示（1つのファイルごとに1つのアイテム、ワーカーが必要に応じて遅延読み込み）。*(ソース)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `datasource` |  | レジスタ済みデータソース名。 |
| `path` |  | データソース内のフォルダ。 |
| `include` | `['**/*']` | 含めるグロブパターン（** = 任意の深さ）。 |
| `exclude` | `[]` | 除外するグロブパターン。 |
| `strip_ext` | `true` | アイテムキーからファイル拡張子を削除します。 |

キーは `path` に対して相対パスです。各アイテムのメタデータには `size`、`ext` および `name` が含まれます。一覧表示中にファイルはダウンロードされません。各ワーカーは必要に応じてファイルを読み込みます。

- **例:** `datasource: lake-s3`、`path: exports/2026`、`include: ["**/*.pdf"]`。
- **注意点:** データソースはファイルを保持している必要があります（S3、GCS、Azure Blob、SFTP、SMB、WebDAV、HDFS、Hugging Face など）。テーブルの行を処理する場合は `datasource_read` を使用してください。

#### datasource_read

Read rows from any data source (database, warehouse, search index, topic, API, files as tables). One item per partition. *(source)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `target` |  | Table / collection / index / topic / endpoint / folder (depends on the connector). |
| `query` |  | Optional query: SQL, filter JSON, Cypher, SOQL, ... (depends on the connector). |
| `filter` |  | Optional extra condition (SQL WHERE text, filter JSON, ...). |
| `columns` | `[]` | Only these columns/fields (empty: all). |
| `page_size` | `1000` | Rows per item. |
| `watermark_field` |  | Column such as updated_at: the next run reads only newer rows. |
| `incremental` | `false` | Continue from the last run without a watermark column (Kafka offsets, mail UIDs). |
| `partition_by` |  | Numeric column to split ranges on (databases; default: the integer primary key). |
| `format` | `auto` | Files as tables: auto, parquet, csv, tsv, jsonl, json, xlsx. |
| `include` | `[]` | Files as tables: glob patterns of files to read. |
| `max_items` | `0` | Queues: stop after this many messages (0 = until empty). |
| `max_pages` | `0` | APIs: stop after this many pages (0 = all). |
| `options` | `{}` | Connector-specific extras (JSON). |
| `_since` | `null` | Set by the platform: the last run's watermark. Do not set it yourself. |

What each parameter means per kind of system, with examples: *datasource_read: rows from a data source* above. Item keys: `part-000000`, … for database pages; `<file>/rg-0000` for each row group of a Parquet file; `p000/<offset>` for topic partitions; `page-000000` for APIs.

- **Watch out:** a data source that offers neither rows nor pages fails with *… cannot be read as rows; use datasource_files for files*. Empty parameters are not sent to the connector, so `filter: ""` means no filter.

#### list_files

ストレージのプレフィックス下にあるファイルを任意の深さで一覧表示します（1つのアイテムごとに1つのファイル；キー = 相対パス）。*(ソース)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend` | `cold` | ストレージバックエンドの名前。 |
| `prefix` |  | バックエンド内のフォルダ、例: scans/。 |
| `include` | `['**/*']` | 含めるためのグロブパターン (** = 任意の深さ)。 |
| `exclude` | `[]` | 含めないためのグロブパターン。 |
| `strip_ext` | `true` | アイテムキーからファイル拡張子を削除します。 |

トップレベルのサブフォルダは並列で一覧表示されます。各アイテムのメタデータには `size`、`ext` および `name` が含まれており、フィンガープリントは後の実行で変更されていないファイルを再利用するために使用されます。

- **例:** `backend: cold`、`prefix: scans/`、`include: ["**/*.pdf"]`、`exclude: ["**/draft/**"]`。
- **注意:** パターンは `prefix` の下のパスにマッチします (`2024/a.pdf`、`scans/2024/a.pdf` ではありません)。上記の *Files* の `strip_ext` に関する注意を参照してください。

### マップオペレータ

#### clean_text

テキストを正規化します: Unicode 形式、空白、制御文字、ケース。*(`text` を読み込み、`.txt` または `ext` に書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `unicode_form` | `NFKC` | Unicode 正規化 (空欄: なし)。`NFKC`、`NFC`、`` のいずれか。 |
| `collapse_spaces` | `true` | 空白とタブの連続は1つの空白に置き換えられます。 |
| `max_blank_lines` | `1` | 連続する空白行を最大でこの数だけ保持します (-1: すべて保持)。 |
| `strip_control` | `true` | 制御文字を削除します。 |
| `lowercase` | `false` | すべてを小文字にします。 |
| `ext` | `.txt` | 出力拡張子。 |

処理の順序: Unicode 正規化; 行末は `\n` に変換されます; 制御文字は削除されます (タブと改行は残ります); 空白、タブ、および非破壊的空白の連続は1つの空白に置き換えられ、各行はトリムされます; 空白行は制限されます; 小文字にします。結果はトリムされ、1つの改行で終わります。

- **例:** `max_blank_lines: 0` はすべての空白行を削除します; `ext: .md` は Markdown ファイル `.md` を保持します。
- **注意:** 1つの入力ファイルは1つのテキスト (UTF-8) です。テーブル内のテキスト列を使用する場合は `curator_text_modify` を使用してください。`NFKC` は一部の文字を再構成します (`²` → `2`、`ﬁ` → `fi`)。それらを保持したい場合は `NFC` を選択してください。

#### convert_records

テーブルをCSV、JSON、JSON Lines、Parquetの間で変換します。*(任意のテーブルを読み込み、`format`形式で出力)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `format` | `parquet` | 出力形式。`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

- **例:** CSVファイルをParquetに変換: `list_files` (`include: ["**/*.csv"]`) → `convert_records` (デフォルト`parquet`)
- **注意:** デフォルトは**Parquet**であり、JSON Linesではありません。CSVの値はテキストなので、CSVをParquetに変換するとテキスト列になります。数値にする場合は、まず`reshape_records`と`cast`を使用してください。

#### derive_fields

テンプレートからフィールドを追加します、例えば{full_name: '{first} {last}'}。*(任意のテーブルを読み込み、`format`形式で出力)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `fields` | `{}` | {new_field: template}; {name}はフィールドを挿入し、平文は定数です。 |
| `types` | `{}` | 結果をキャストするための{new_field: type}（オプション）。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

テンプレートは大括弧内にフィールド名を含むテキストです。フィールドが見つからない場合は空のテキストになります。ネストされたフィールド`customer.name`は`{customer_name}`のように書きます（ドットはアンダースコアに置き換えられます）。数値や`true`などのテキスト以外の値は、行ごとに同じ値として保存されます。結果は`types`でキャストしない限りテキストです（`int`、`float`、`str`、`bool`、`date`、`datetime`、`json`）。

- **例:** `fields: {"label": "{category}-{id}", "source": "crm"}` は各行に `label: books-1` と `source: crm` を出力します。
- **注意:** `{customer.name}` は項目にエラーが発生します（エラーの説明にどのように書くかが記載されています）: `{customer_name}` と書く必要があります。文字列の括弧は `{{` と `}}` で表します。テンプレートはテキストのみを結合します（算術はインラインステップを使用してください）。

#### file_info

Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record. *(reads `file`, writes `.json`)*

| Parameter | Default | Meaning |
|---|---|---|
| `records` | `false` | Tables: also list every record with its fields. |
| `summarize_fields` | `['text']` | Long fields stored as {chars, preview} in the record list. |
| `preview_chars` | `200` | Characters kept of a summarised field. |
| `record_link` |  | Optional path per record, e.g. {run_root}/to_md/{key}/{id}.md ({index}, {key}, {run_root}, any field). |

The output holds `key`, `name`, `uri`, `size`, `sha256`, `mime`, `ext`, `is_text`, `lines` (text files) and, for Parquet, `table` (rows, row groups, columns, compression, schema: read from the footer only). The type comes from the first bytes (PDF, PNG, JPEG, GIF, ZIP, Parquet, gzip, TIFF, WebP), else from the extension. The file is read once, streamed. Fields: `size`, `mime`, `is_text`, `lines`, … (with `records: true`: `size` and `records`).

- **Example:** a catalogue of a Parquet table with a link to each record's Markdown file: `records: true`, `record_link: "{run_root}/to_md/{key}/{id}.md"`.
- **Watch out:** `records: true` writes every record into one JSON file: fine for thousands of rows, heavy for millions.

#### filter_records

条件に一致する行を保持します、例えば amount > 100 かつ status == 'paid'。*(任意のテーブルを読み込み、`format`形式で書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `where` |  | 条件: field < 値、and / or で結合; また [..] で含まれる場合も可能です。 |
| `keep` | `true` | 条件に一致する行を保持します（オフ: 削除します）。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet` のいずれかです。 |

`where` の書き方:

| 項目 | 書き方 | 例 |
|---|---|---|
| 比較 | `<` `<=` `>` `>=` `==` `!=` | `amount >= 100` |
| リスト | `in [...]`, `not in [...]` | `status in ['paid', 'sent']` |
| テキスト | `contains` | `title contains 'report'` |
| 結合 | `and`, `or` (`and` が先に結合; 括弧は不要) | `a > 1 and b == 2 or c == 3` = (a and b) or c |
| 値 | 数値、`'text'`、`true`/`false`、`null`、`params.name` (実行パラメータ) | `amount > params.min` |
| フィールド | 名前、または `a.b` でネスト | `customer.tier == 'gold'` |

フィールドが欠落しているか null の場合、比較は偽になります（`==` / `!=` は除く: `email == null`）。CSV から取得したテキストは、値が数値の場合、数値として比較されます。項目フィールド: `rows`（保持された行）と `dropped`（削除された行）。

- **例:** `where: amount >= 100 and status == 'paid'`；`keep: false` に設定すると、同じ条件でこれらの行を削除します。
- **注意点:** 空の `where` は項目を失敗させます（*`where` を設定してください*）。`params.min` で実行パラメータを読み込むことも可能です: 実行パラメータはキャッシュキーの一部なので、変更するとステップが再計算されます。`where: amount >= ${params.min}` は同じ動作をし、ステップに値を表示します。

#### flatten_records

Flatten nested objects into a.b columns; explode list fields into rows. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `explode` | `[]` | List fields to explode: one row per element. |
| `separator` | `.` | Joins nested names. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

First the `explode` fields, in order, then the flattening. An empty list or a value that is not a list leaves the row as it is.

- **Example:** `{"id": 1, "customer": {"user": "jsmith"}, "lines": [{"sku": "a"}, {"sku": "b"}]}` with `explode: ["lines"]` gives two rows: `{"id": 1, "customer.user": "jsmith", "lines.sku": "a"}` and the same with `"b"`.
- **Watch out:** exploding two list fields gives every combination (3 × 4 elements = 12 rows). Lists you do not explode stay lists. Use `separator: "_"` when a later tool dislikes dots in column names.

#### http_request

Call an HTTP API for every item: the item's values in the URL, query and body; retries, a rate limit, requests at once; the answer added to the item. *(reads `json`, writes `.json`; never cached; version 2.0.1)*

| Parameter | Default | Meaning |
|---|---|---|
| `url` |  | The address; `{field}` inserts an item value (URL-encoded; `a.b` for a nested one), `{idcp_api}` the IDCP API as the workers reach it. |
| `method` | `GET` | HTTP method. One of: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. |
| `query` | `{}` | Query parameters, `{name: value}`; values may hold `{field}`. |
| `headers` | `{}` | Extra headers, `{name: value}`; `{secret:NAME}` inserts a platform secret, `{field}` an item value. |
| `body` | `item` | What POST/PUT/PATCH send: the whole item, one field of it, a template, or nothing. One of: `item`, `field`, `template`, `none`. |
| `body_field` |  | The field sent when `body` = `field`. |
| `body_template` | `{}` | The JSON sent when `body` = `template`; `"{field}"` alone puts the value as it is (a number stays a number), inside a longer text it is inserted as text. |
| `response_field` |  | Keep only this part of a JSON answer (dotted path, e.g. `data.score` or `choices.0.message.content`; empty: all of it). |
| `output` | `merge` | `merge`: the item with the answer added in `out_field`; `response`: only `{status, url, response}`. One of: `merge`, `response`. |
| `out_field` | `response` | The field the answer goes into (`output` = `merge`). |
| `fail_on_status` | `true` | Fail the item on HTTP 4xx/5xx or no answer (after the retries); off: the item keeps `status` and `error`. |
| `retries` | `3` | Tries more on no answer, HTTP 429 and 5xx (waiting `backoff_s`, doubled each time; `Retry-After` is followed). |
| `backoff_s` | `1.0` | Seconds before the first retry. |
| `rate_per_s` | `0.0` | At most this many requests per second from each worker (0: no limit). |
| `concurrency` | `4` | Requests at once in each worker (the items of a batch go in parallel). |
| `timeout_s` | `30` | Seconds before one request gives up. |
| `verify_tls` | `true` | Check the server's HTTPS certificate (off only for a company server with its own certificate). |

Each item is one request; make one item per row first with `rows_to_items`.

**Values from the item.** `{field}` works in `url`, `query`, `headers` and `body_template`. A dotted name reads a nested value (`customer.id`) or a list position (`lines.0.sku`). A missing field gives empty text; an object or a list is inserted as JSON text. In `url` the value is URL-encoded; `query` values are encoded when they are added to the URL (after a `?`, or with `&` when the URL already has one). `{secret:NAME}` inserts a platform secret, `{idcp_api}` the address of the IDCP API as the workers reach it (empty when the workers were not given one). A secret is sent, but never shown: in the step's log, in an item's error and in the `url` of `output: response` it appears as `***`.

**When one item of a batch fails**, the platform asks for each item of the batch again, one by one. The requests that worked are not sent again: their answers are kept from the batch. Only the failed item's request is sent again.

**The body** is sent only by POST, PUT and PATCH (GET and DELETE never send one):

| `body` | Sends |
|---|---|
| `item` | the whole item, as JSON |
| `field` | the value of `body_field` (a dotted name works too) |
| `template` | `body_template` with the item's values filled in. A text that is exactly `"{field}"` becomes the value itself (a number stays a number, a list stays a list, a missing field becomes `null`); a longer text such as `"Summarise: {text}"` gets the value as text |
| `none` | no body |

A body that is text is sent as `text/plain; charset=utf-8`, anything else as JSON (`application/json`), unless `headers` sets `Content-Type`.

**The answer** is read as JSON when the server says so (`Content-Type`) or when it starts with `{` or `[`; otherwise it is kept as text. `response_field` keeps one part of a JSON answer (a path that is not there gives `null`); a text answer is kept whole.

| `output` | The item's output |
|---|---|
| `merge` (default) | the item's own fields, plus `out_field` (the answer) and `status` (the HTTP status). A field of the item with the same name is replaced |
| `response` | `{"status": 200, "url": "…", "response": …}`, as in version 1.0.0 (`url` is the address that was called) |

When a request failed and the item was kept (`fail_on_status: false`), the output also has `error`, e.g. `HTTP 404` or `no answer: timed out`; `status` is `0` when no answer came. `status` becomes an item field, so a later step can use `when: status < 400`.

**Retries.** No answer (no connection, a timeout), HTTP 429 and 5xx are tried again, up to `retries` more times: first after `backoff_s` seconds, then twice as long each time. When the server sends `Retry-After` in seconds, that wait is used instead (at most 300 seconds). Other answers (2xx, 3xx, 4xx except 429) are not retried. Each retry writes a line to the step's log.

**Speed.** The platform hands a worker the step's **batch size** of items at once (8 by default); `concurrency` of them are sent at the same time. `rate_per_s` spaces the requests of one worker; with several workers on the step, the total is up to `rate_per_s` times the number of workers.

- **Example: a lookup.** `url: https://api.example.com/v1/customers/{id}`, `headers: {"Authorization": "Bearer {secret:CRM_TOKEN}"}`, `response_field: data`, `out_field: customer`: every item gets a `customer` field.
- **Example: a model server.** `method: POST`, `url: https://llm.example.com/v1/chat/completions`, `body: template`, `body_template: {"model": "my-model", "messages": [{"role": "user", "content": "{text}"}]}`, `response_field: choices.0.message.content`, `out_field: answer`, `rate_per_s: 5`.
- **Watch out:**
  - **From 1.0.0:** the default output is now `merge`. A flow that read `response` and `status` still finds them; one that needs `url` sets `output: response`.
  - **One failing item repeats the others.** When one item of a batch fails (with `fail_on_status: true`), the platform runs the batch's items again one at a time to find the failing one, so the requests of the other items are sent a second time. For an API where a repeated call does harm (an order, a payment), set the step's **batch size** to 1, or `fail_on_status: false` and filter later.
  - The step is never cached: every run calls the API again.
  - Put tokens in `headers` as `{secret:NAME}`, not in `url`: the URL is written to the log on a retry, into the error message, and into the output with `output: response`.
  - The whole answer is held in memory: this is for API answers, not for downloading big files.

#### join_records

各行を、別のステップのテーブル（ステップのlookup、match all）の一致する行と結合します（innerまたはleft join）。*(任意のテーブルを読み込み、入力の形式または`format`で出力)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `on` |  | 両テーブルに共通するフィールド（または`left_on`と`right_on`を設定）。 |
| `left_on` |  | このステップの行のフィールド（空欄: `on`）。 |
| `right_on` |  | ロックアップテーブルの行のフィールド（空欄: `on`）。 |
| `how` | `inner` | `inner`: マッチする行のみ; `left`: すべての行、マッチしない場合は右のフィールドを空欄に。`inner`または`left`のいずれか。 |
| `columns` | `[]` | ロックアップテーブルの追加するフィールド（空欄: そのキーを除くすべて）。 |
| `suffix` | `_right` | 行にすでに存在するフィールド名を持つロックアップフィールドに追加される接尾辞。 |
| `format` | `same` | 出力形式（`same`: 入力の形式; データベース行: `jsonl`）。`same`、`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

このステップの**入力**は左テーブル（1項目ずつストリーム処理）であり、**右**テーブルはこのステップのロックアップテーブルです。**入力**タブで、ロックアップテーブルを保持しているステップを**Lookup**として選択し、**Match: all**を指定します。すべてのワーカーが右テーブルを一度読み込み、結合フィールドでインデックス化してメモリに保持し、その後、すべての項目と結合します（*broadcast join*）。キーはテキストとして比較されるため、`17`と`"17"`は一致します。項目フィールド: `rows`（書き込まれる）、`matched`と`unmatched`（マッチした行とマッチしない行）。

- **例**（バンドルされたフロー`example-lookup-join`）: 注文 → `join_records`で`lookup: {step: customers, match: all}`、`on: customer`、`how: left`、`columns: [name, segment, discount, industry]`。すべての注文行に顧客の名前、セグメント、割引、業界が追加されます。

  ```yaml
  join:
    operator: join_records
    inputs: [orders]
    lookup: {step: customers, match: all}
    params: {on: customer, how: left, columns: [name, segment, discount, industry]}
  ```
- **注意:** キーが複数行の右側のテーブルを持つ場合、マッチするごとに1行の出力が生成されます（SQLと同様）。右側のテーブルはメモリに収まる必要があります：最大50万行、200MB以内でなければ、ステップは *too large for match all* で失敗します。右側のテーブルが変更された場合、すべての項目が再計算されます（これはすべての項目のキャッシュキーの一部です）。マッチ全件検索がなければ、項目は *needs the table to join with* で失敗します。

#### mask_fields

個人データを隠す：ハッシュ化、編集、または最後の4文字を保持します。（任意のテーブルを読み込み、`format` に書き込みます）

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `fields` | `[]` | マスクするフィールド。 |
| `method` | `hash` | hash（sha256、同じ入力＝同じ出力）、redact、またはlast4。`hash`、`redact`、`last4` のいずれか。 |
| `salt` |  | ハッシュ化の前に追加されます。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet` のいずれか。 |

| `method` | `ACC-0020931774` は以下のように変換されます |
|---|---|
| `hash` | 64桁の十六進数（salt + 値のSHA-256） |
| `redact` | `***` |
| `last4` | `**********1774`（星印、その後に最後の4文字） |

空値およびnull値はそのまま保持されます。値はテキストに変換されます。

- **例:** `fields: ["email", "phone"]`、`method: hash`、`salt: "${params.salt}"`。同じ値は常に同じハッシュを生成するため、テーブルはその値で結合可能です。
- **注意:** みなしのフィールドのみ、正確な名前で指定します。salt がなければ、電話番号や短いIDなどの可能性を試すことでハッシュを逆算できます。salt はフローを開くことができる誰でも見ることができます。`last4` は長さを保持します。

#### records_to_files

Write every record of a table as its own file (e.g. Markdown), in a folder named after the table file. *(reads `file`, writes `.json`: an index of the files)*

| Parameter | Default | Meaning |
|---|---|---|
| `name_template` | `{id}` | File name from record fields, e.g. {id} or {category}-{index}. |
| `body_field` | `text` | Field holding the file's content. |
| `ext` | `.md` | Extension of the files. |
| `front_matter` | `true` | Put the record's other fields at the top (--- key: value ---). |

The files go to `<run root>/<step>/<table key>/<name><ext>`. In the name, `{index}` is the record's position; characters other than letters, digits, `.`, `-` and `_` become `_`; an empty name becomes `record-000017`. A record whose `body_field` is not text (e.g. chat `messages`) is written as a JSON block. The step's output lists the files: `{"folder", "files", "bytes", "list"}`.

- **Example:** a Parquet file `docs/part-0001` with columns `id`, `title`, `text` gives `…/docs/part-0001/<id>.md`, each starting with `title: "…"` between `---` lines.
- **Watch out:** two records with the same name overwrite each other: make the name unique (`{id}`, or add `{index}`). Nested fields cannot be used in names. The files are written by the operator, so later steps do not see them as items; `file_info` with `record_link` can point to them.

#### reshape_records

選択、削除、名前変更、型変換を行い、デフォルト値を設定します。(任意のテーブルを読み込み、`format`形式で出力)

| パラメータ | デフォルト値 | 意味 |
|---|---|---|
| `select` | `[]` | 保持するフィールドのリスト（空欄の場合はすべてを保持）。 |
| `drop` | `[]` | 削除するフィールド。 |
| `rename` | `{}` | {古い名前: 新しい名前}。 |
| `cast` | `{}` | {フィールド: int / float / str / bool / date / datetime / json}。 |
| `defaults` | `{}` | ミスまたは空欄のフィールドに設定する値。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

ステップの実行順序は、**select → drop → defaults → cast → rename**です。そのため、`drop`、`defaults`、`cast`は**古い名前**を使用します。

| 型変換 | 結果 |
|---|---|
| `int` | 整数（`"3.7"` → 3: 切断、四捨五入ではない） |
| `float` | 数値 |
| `str` | 文字列（リストやオブジェクトはJSONテキストとして扱う） |
| `bool` | `1`、`true`、`yes`、`y`、`t`（大文字小文字を問わず）は`true`、それ以外は`false` |
| `date`、`datetime` | ISOテキスト: `2026-01-31`、`2026-01-31T08:00:00+00:00` |
| `json` | JSONテキストから解析したオブジェクトまたはリスト |

空値は空のまま（null）です。型変換できない値はアイテムが失敗します（*フィールド 'amount': 'abc' を float に変換できません*）。

- **例:** `select: [id, amount, email]`、`rename: {email: mail}`、`cast: {id: int, amount: float}`、`defaults: {email: unknown}`。
- **注意点:** `select: ["customer.id"]` は、`customer.id` という名前の列にネストされた値を取ります。行を一部だけ保持したい場合は、`filter_records` を使用してください。

#### sample_records

Take a repeatable random sample of rows (a count or a fraction). *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `rows` | `100` | How many rows (used when fraction is 0). |
| `fraction` | `0.0` | Share of rows, e.g. 0.1. |
| `seed` | `42` | Same seed = same sample. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

The table is read twice (count, then pick), streamed. The rows keep their order. The same seed and the same item give the same sample; each item (file) gets its own sample.

- **Example:** `fraction: 0.1` keeps about 10 % of each file; `rows: 500` keeps 500 rows (all of them when the file has fewer).
- **Watch out:** the sample is **per item**: `rows: 100` on 50 files gives up to 5 000 rows. For one sample of everything, put `combine_records` first.

#### sort_records

Sort rows by one or more fields. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `by` | `[]` | Fields to sort by. |
| `descending` | `false` | Largest first. |
| `limit` | `0` | Keep only the first N rows (0: all). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Numbers, and text that looks like a number, sort as numbers, before other text. Empty values always go last, also with `descending` (since `sort_records` 1.0.1). With `limit`, only N rows are kept in memory; without it, large tables are sorted on the worker's disk.

- **Example:** the ten largest orders: `by: [amount]`, `descending: true`, `limit: 10`.
- **Watch out:** it sorts **within each item** (file). For one sorted table of all items, use `combine_records` with `sort_by`. `descending` applies to every field in `by`.

#### stage

冷蔵ストレージから、実行の温かい作業エリアにファイルをコピーします（同じ相対パス）。*(`file`を読み込み、`same`を書き込み)*

パラメータはありません。

各ファイルは `<run root>/<step>/<key><ext>` にコピー、ストリームされます。後続のステップで同じファイルを複数回読み込む場合、ソースストレージが遅いときに使用します。

- **注意:** これにより、ファイルのサイズ分だけ温かい領域が使用されます。

#### validate_records

行をルールと比較します（必須、型、範囲、許可された値、パターン）。*(任意のテーブルを読み込み、`format`を書き込み)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `required` | `[]` | 存在し、空でない必要のあるフィールド。 |
| `types` | `{}` | {field: int / float / str / bool / date / datetime}。 |
| `ranges` | `{}` | {field: [min, max]} (オープンな端には null)。 |
| `allowed` | `{}` | {field: [許可された値]}。 |
| `patterns` | `{}` | {field: 正規表現}。 |
| `on_invalid` | `fail` | 項目を失敗、不良行を削除、またはマークする (_errors フィールド)。`fail`、`drop`、`mark` のいずれか。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet` のいずれか。 |

空の値は `required` でのみチェックされます。`types` は `reshape_records` がキャストできるものを受け入れます。`ranges` は数値を比較します。`allowed` は厳密に比較します。`patterns` は値の**全体**が一致する必要があります。`fail` の場合、項目は無効な行数と最初の不良行で失敗します。例えば、*4 行中 2 行が無効; 最初: 行 3: amount: float ではありません*。`mark` の場合、各不良行には `_errors` というメッセージのリストが含まれます。例えば、*amount: -2 は最小値 0 よりも下です*。フィールド: `valid`、`invalid`。

- **例:** `required: [id, email]`、`types: {amount: float}`、`ranges: {amount: [0, null]}`、`allowed: {status: [paid, open]}`、`patterns: {id: "[0-9]+"}`、`on_invalid: mark`。
- **注意:** CSV の値はテキストです: `allowed: {level: [1, 2]}` はテキストの `"1"` を拒否します。`["1", "2"]` を記述してください。`bool` は決して失敗しません（任意のテキストが true または false になります）し、`int` は `3.7` も受け入れます。

### Split operators

#### expand_list

リストファイル（JSON、JSONLまたはCSVのパス）を1項目ずつに分割します。（`text`を読み込み、各項目に対して1つの子項目を作成します）

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend` |  | リスト内の相対パスのバックエンド（空欄: エントリはフルidfp:// URIです） |
| `strip_ext` | `true` | 派生キーから拡張子を削除します |

リストは、パスの配列（JSON）またはオブジェクトのJSON Lines、または**最初の列**にパスが含まれるCSVのいずれかです。オブジェクトは`uri`または`path`、オプションで`key`を持ち、他のフィールドはアイテムのメタデータになります。キーがない場合、キーは拡張子を除いたパスになります。ファイルはコピーされません：各子項目はそのファイルを指します。

- **例:** `todo.json`に`["scans/a.pdf", {"path": "scans/b.pdf", "key": "b", "lang": "en"}]`が含まれており、`backend: cold`を指定
- **注意:** 相対パスには`backend`が必要です。CSVのヘッダー行（`path`）はエントリとして扱われることになります：ヘッダー行を含まないリストか、JSON形式でリストを作成してください。

#### rows_to_items

行ごとに1つのアイテムを作成します（JSON形式）、例えば顧客ごとの1つのリクエスト。（任意のテーブルを読み込み、各行に対して1つの子アイテムを作成し、それぞれ`.json`ファイルとして保存）

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `key_field` |  | アイテムのキーとして使用するフィールド（空欄: 行番号） |

子キーは`<table key>/<value of key_field>`（値の中の`/`は`_`に置き換え）または`key_field`がない場合は`<table key>/000017`になります。各子項目は行をJSONオブジェクトとして保存するため、次のステップでは`input_kind = "json"`（例：`http_request`）で読み込むことができます。

- **例:** 顧客テーブル → `rows_to_items`（`key_field: id`）→ `http_request`（`url: …/customers/{id}`）
- **注意:** `key_field`の値はテーブル内で一意である必要があります：同じ値を持つ2つの行は同じキーを持つことになります。数万行程度であれば1行ずつアイテムを作成するのが適切ですが、数百万行の場合はテーブルを処理する（`split_records`、`*_records`オペレータ）のが適切です。

#### split_records

テーブルをアイテムに分割します: N行ずつに分割するか、あるフィールドの値ごとに1アイテムを作成します。(任意のテーブルを読み込み、`format`で子アイテムを作成します)

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `rows_per_item` | `1000` | チャンクごとの行数（`by`が空の場合）。 |
| `by` |  | フィールド: 1アイテムごとに異なる値を1つずつ。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

チャンクには `<table key>/0000`、`/0001` などというキーが割り当てられます。`by`を使用した場合、`<table key>/<value>`（空の値は `(empty)` として扱います）が使用されます。各子アイテムのメタデータには `rows`、`parent_key` があり、`by`を使用した場合、フィールド名の下に値が含まれます。ストリーム処理では、1つのチャンクが一度に1つずつ書き込まれます。

- **例:** 200万行のファイルで `rows_per_item: 100000` を指定すると、20アイテムが生成され、次のステップで並列処理されます。`by: category` を指定すると、カテゴリごとに1つのファイルが生成されます。
- **注意点:** `by` は**各アイテム内で**分割されます。入力ファイルの2つの同じカテゴリが存在する場合、2つのアイテムが生成されます。すべてのアイテムをグループ化する場合は、**Group by** を使用した集計ステップを使用してください。

#### split_parquet

大規模なParquetファイルを小さなParquetファイルに分割します（各ファイルは `target_mb` 程度）。*(Parquet `file` を読み込み、1つの子アイテムごとに1つのピースを作成します)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `target_mb` | `256` | 各ピースのサイズ（圧縮済み、ソースファイルと同様）。最初のピースは計測され、それ以降はそのサイズから計算されます。この値は `compression` が選択された場合でも保持されます。`parquet_plan` 以降では、そのステップの `target_mb` が使用されます。 |
| `rows_per_piece` | `0` | 固定の行数ごとにピースを分割（`0` は `target_mb` から計算されます）。 |
| `compression` | `same` | ピースの圧縮形式。`same` はソースファイルの圧縮形式（サイズが一致し、他の圧縮形式は使用されません）。`zstd`、`snappy`、`gzip`、`none` のいずれかを選択できます。 |
| `keep_small` | `true` | 既にターゲットサイズに近いファイルはコピーせずにそのまま処理されます。`parquet_plan` 以降では、すべてのピースに番号が割り当てられます。 |

**理由:** 1つのファイルは1つのアイテムとなり、1つのアイテムは1つのCPUで処理されます。8GBのファイルを256MBのピースに分割すると、約32アイテムになり、すべてのワーカーが同時に処理できます。失敗した場合でも、256MBを再処理するだけで済みます。ピースには `<file key>/00000`、`/00001` などというキーが割り当てられ、各子アイテムのメタデータには `rows`、`part` および `parent_key` が含まれます。データはソースと同じ列と型でバッチ単位でコピーされるため、ステップは高速でメモリを多く必要としません。

**ピースの名前の2つの方法**があり、それ以前のステップによって選択されます:

| `split_parquet` 以前 | ピース名 | 使用目的 |
|---|---|---|
| `list_files` | `<file key>/00000.parquet`、`/00001` など（各ファイルごと） | 同じ実行の後のステップでのみ使用 |
| `parquet_plan` | `part-000000.parquet`、`part-000001.parquet` など（すべてのファイルをまたいで） | 再利用可能なリサイズされたテーブル: 1つのフォルダ、番号付き |

`parquet_plan` を使用すると、**分割前に**番号が決定されます。`parquet_plan` は各ファイルのフッター（数KB）のみを読み込み、各ファイルが何ピースに分割されるかを計算します。ファイル1は `part-000000` から `part-000039`、ファイル2は `part-000040` から…、というように番号が割り当てられます。その後、すべてのファイルがクラスター上で同時に分割され、各ピースは最終的な名前で一度だけ書き込まれます。リネームや2回のコピーは不要です。1つのピースしか生成されないファイルは、その番号の下にコピーされます（同じストレージ: ハードリンクまたはサーバー側のコピー、データの移動は不要）。

- **例:** `example-split-parquet`: `parquet_plan` → `split_parquet` で、**出力フォルダ** (ステップパネル、**出力**タブ): `cold:tables/resized/<run id>/part-000000.parquet`、… は後続のフローのために保持されます。
- **例:** `list_files` (include `**/*.parquet`) → `split_parquet` → `curator_text_modify` → … リストの直後に配置し、大きなファイルだけに適用します。小さなファイルには何も得られません。
- **注意点:** これらのピースはデータの二重コピーです。実行の作業領域では実行ごとにクリーンアップされますが、出力フォルダでは保持されます。1つの巨大な行グループとして書かれたファイルは分割されますが、その行グループを読み込むにはそのサイズに応じたメモリが必要です。`parquet_plan` と分割の間にファイルが変更された場合、ステップは失敗します（数値が合わなくなるため）: 再実行してください。
- **大規模なテーブル:** 40 TB のデータを 256 MB のピースに分割すると約 160,000 個のアイテムになります。作業はストレージの読み書き速度（40 TB が 1 GB/s で約 11 時間）によって制限され、CPU によっては制限されません: ワーカーに近いストレージを使用してください。

#### parquet_plan

`split_parquet` 用の分割計画で Parquet ファイルを一覧表示します。*(ソース: 1 つのアイテムごとに 1 つのファイル)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend`, `prefix` | `cold`, `""` | 一覧表示するフォルダ（およびサブフォルダ） |
| `include`, `exclude` | `**/*.parquet`, none | グロブパターンでどのファイルを含めるか、除外するか |
| `target_mb` | `256` | 各ピースのサイズ（圧縮後）の目安（MB） |
| `rows_per_piece` | `0` | 行数で固定して分割する |
| `threads` | `32` | 一度に読み取るフッターの数 |

ファイルはパスの順序で取り出されるため、実行ごとに番号が同じになります。各アイテムのメタデータには `rows`、`row_groups` と `plan`（`per`: 各ピースの行数、`first`: その最初のピースの番号、`parts`、`digits`）が含まれます。`rows`、`pieces` と `first_piece` は実行ページで表示されます。ファイルが他のファイルの前に追加された場合、その後の番号がずれ、それらのファイルは再分割されます。

#### parquet_slices

仮想分割: 1項目あたりが`target_mb`程度の**行グループ**全体の1回の実行分。(ソース: 1項目あたりがスライス)

`parquet_plan`と同じパラメータ(ただし`rows_per_piece`は除く)を使用します。Parquetファイルは**行グループ**(行のブロック、通常64〜512MB)で保存され、リーダーは他の行グループを読み込まずに1つの行グループを読み込むことができます。`parquet_slices`は足元(メタデータ)のみを読み込み、連続する行グループを`target_mb`程度のスライスにグループ化します。**何もコピーされません**: 各項目は元のファイルを指しており、そのメタデータにはどの行グループ(`slice: {uri, row_groups: [first, end]}`)を含むかが記録されています。キーはすべてのファイルにわたって番号付けされており、`part-000000`、`part-000001`、… です。メタデータには`rows`、`size`および`source_key`(ファイル)も含まれます。

テーブルオペレータ(`filter_records`、`convert_records`、`derive_fields`、`text_classify`、`text_embed`、`split_parquet`、…)は**項目の行グループのみ**を読み込みます。その結果は新しいファイルとして保存されるため、それ以降のステップはそれらを通常通り読み込みます。

- **例:** `example-parquet-slices`: `parquet_slices` → `filter_records`、各スライスが並列で処理されます。
- **使用時:** あなたが**結果**(スコア、フィルタリングされた行)のみを保持し、リサイズされたファイルは保持しない場合に使用します。これにより、テーブル全体を2回書くことなく処理できます。リサイズされたファイルを保持する場合は、`parquet_plan` → `split_parquet`を使用してください。
- **注意点:** スライスは少なくとも1つの行グループを含みます。1つの巨大な行グループとして書かれたファイルは1つの巨大なスライスになります(ログは行グループが`target_mb`の2倍以上であることを警告します): そのようなファイルは`split_parquet`を使用して分割してください。ファイル全体を読み込むファイルおよびテキストオペレータ(`publish_files`、`file_info`、`clean_text`)はスライスではなく、ファイル全体を読み込みます。

#### unzip_files

Unpack .zip archives: one item per file inside. *(reads `file`, makes one child item per member)*

| Parameter | Default | Meaning |
|---|---|---|
| `include` | `['**/*']` | Glob patterns of members to keep. |
| `max_mb` | `4096` | Fail when the unpacked files add up to more than this. |
| `strip_ext` | `true` | Drop the extension from item keys. |

The members are written to the run's work area; child keys are `<archive key>/<path inside>`. Folders, absolute paths, paths with `..` and `__MACOSX/` entries are skipped.

- **Example:** `include: ["**/*.csv"]` keeps only the CSV files of each archive.
- **Watch out:** `max_mb` counts the **unpacked** size, to stop archives that expand hugely. The archive is downloaded to the worker first (zip needs a seekable file).

### Merge operators

Set the merge step's **Merge the children of** to the split step. The children arrive in their key order; children dropped on the way are simply missing.

#### merge_json

Collect the children of one parent into one JSON list, in order. *(reads `file`, writes `.json`)*

No parameters.

Each child's output is parsed as JSON; a child that is not JSON is added as text.

- **Example:** `md_chunker` → `chunk_score` → `merge_json`: one list of scored chunks per document.

#### merge_text

一つの親の子要素を順番に一つのテキストファイルに結合します（例：チャンク -> ドキュメント）。*(`file`を読み込み、`.md`または`ext`を書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `field` | `text` | JSONメンバーから取得するフィールド。 |
| `separator` | `\n\n` | メンバーの間に挿入するテキスト。 |
| `ext` | `.md` | 出力拡張子。 |

JSONオブジェクトの子要素はその`field`（存在しない場合は空）を提供します。それ以外の子要素はテキストとして扱われます。

- **例:** `fix_ocr`で修正されたチャンク → `merge_text`: 修正されたドキュメントを1つのMarkdownファイルとして出力。

### アグリゲートオペレータ

アグリゲートオペレータは、入力ステップが完了するのを待ってから実行します。ステップの**グループ化**が設定されている場合、そのフィールドの値ごとに一度実行し、グループごとに1つの出力を作成します。それ以外の場合は、すべてのデータに対して1つの出力を作成します（キー`all`）。

#### aggregate_records

行をフィールドごとにグループ化し、合計（カウント、合計、平均、最小値、最大値、ユニーク値）を計算します。任意のサイズで動作し、並列スライスで実行されます。*(テーブルを読み込み、`format`を書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `by` | `[]` | 行をグループ化するフィールド（空の場合は合計の1行のみ）。 |
| `metrics` | `{'rows': 'count'}` | {出力: 'count' / 'sum:f' / 'avg:f' / 'min:f' / 'max:f' / 'distinct:f' / 'first:f' / 'last:f' / 'list:f'}. |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet`のいずれか。 |

`metrics`は出力列をメトリクスとフィールド（`metric:field`）にマッピングします：

| メトリクス | 結果 |
|---|---|
| `count` | 行数；`count:f`は`f`が空でない行数をカウント |
| `sum:f`, `avg:f` | `f`内の数値の合計と平均（数値テキストはカウント、それ以外の値は無視） |
| `min:f`, `max:f` | 最小値と最大値（数値、それ以外はテキストとして比較） |
| `distinct:f` | 異なる値の数 |
| `first:f`, `last:f` | 順序と行順で最初と最後の空でない値 |
| `list:f` | すべての空でない値をリストとして保持 |

出力はグループごとに1行あり、`by`フィールドの後にメトリクスがあります。フィールド：`groups`。

- **例:** `by: [category]`, `metrics: {"orders": "count", "revenue": "sum:amount", "average": "avg:amount", "customers": "distinct:customer"}`。
- **注意:** `list:f`はすべての値をメモリに保持するため、小さなグループのみに使用可能です。このオペレータは**行**をグループ化します。ステップの**グループ化**は**アイテム**をグループ化し、1つの出力ごとに1つのアイテムグループを作成します。両方を組み合わせて使用できます。

#### combine_records

Union the rows of all items into one table (optionally sorted). Any size: runs in parallel slices. *(reads tables, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `sort_by` | `[]` | Fields to sort by (empty: item order). |
| `descending` | `false` | Largest first. |
| `source_field` |  | Add a field holding each row's item key (empty: no). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Sorting follows the rules of `sort_records`; each slice is sorted on its worker, then the slices are merged. Fields: `rows`, `items`.

- **Example:** `sort_by: [order_id]`, `source_field: source_file`, `format: parquet` gives one Parquet file `all.parquet` of every page read.
- **Good to know:** items with different columns give one table with all the columns; a row without a column gets an empty value. Empty values go last also with `descending` (since `combine_records` 1.0.1).

#### concat_text

Join the text of all items into one file, in key order. Any size: runs in parallel slices. *(reads `file`, writes `.txt` or `ext`)*

| Parameter | Default | Meaning |
|---|---|---|
| `separator` | `\n\n` | Text placed between items. |
| `header` |  | Text before each item; {key} inserts the item key. |
| `field` | `text` | Field to take when an item is JSON. |
| `ext` | `.txt` | Output extension. |

An item that is a JSON object gives its `field`; any other item is taken as text (UTF-8). Streamed: the result may be larger than memory. Field: `items`.

- **Example:** all chapters into one book: `header: "## {key}\n\n"`, `ext: .md`.
- **Watch out:** the order is the item **key** order (text order: `ch10` comes before `ch2`; name files `ch02`, `ch10`).

#### dedupe_records

すべての項目で重複行を削除します（キー場所または全体の行で）。任意のサイズ: 平行スライスで処理されます。(テーブルを読み込み、`format`形式で書き込みます)

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `by` | `[]` | 行を識別するフィールド（空: 行全体）。 |
| `keep` | `first` | 重複する項目の中でどの項目を保持するか（キーの順序に従います）。`first` または `last` のいずれか。 |
| `keep_empty` | `true` | `by` フィールドがすべて空の行を保持するかどうか（false: これらは1つの値として扱われ、1つだけ保持されます）。 |
| `format` | `jsonl` | 出力形式。`jsonl`、`json`、`csv`、`parquet` のいずれか。 |

保持された行は元の順序を保持します。フィールド: `duplicates`（削除された行）。どの`by`フィールドも空または存在しない場合（つまり、まったくのキーがない場合）の行は、SQLにおける空値のように、互いに重複とは見なされません。これらはすべて保持されます。一部のキー場所が埋められている行は通常の比較が行われます（空のフィールドは空のフィールドと一致します）。

- **例:** 1つの顧客ごとに1行、最新のファイルが勝つ: `by: [customer_id]`, `keep: last`（ファイル名が新しい順に並ぶように設定されている場合）。
- **注意点:** 行全体の比較は厳密です: `"5"` と `5` は異なり、タイムスタンプなどのフィールドが異なる行も異なります。テキストが同じ場合については `curator_text_exact_dedup` を参照してください。

#### summarize_items

アイテムの要約: 数量、総サイズ、およびその数値フィールドの合計。並列スライスで実行されます。*(`file`を読み込み、`.json`を書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `fields` | `[]` | 合計する数値アイテムフィールド（空欄: 全て） |

各アイテムのメタデータとフィールド内の数値を合計します（ファイル内容は含みません）。出力: `{"group": "all", "items": 120, "total_size": 48213, "total_rows": 9000, …}`: `group`はステップが**Group by**を指定している場合のグループの値です；`total_size`はアイテムに`size`が含まれている場合（例: `list_files`からの場合）に表示されます。

- **例:** `file_info`の後、`fields: [size, lines]`はすべてのファイルの総バイト数と行数を提供します。
- **注意点:** `true`/`false`の値はカウントされません。`fields`を指定しない場合、すべての数値フィールドが合計され、それらの合計が意味を持つとは限らないフィールド（年、IDなど）も含まれます。

#### zip_files

すべてのアイテムを1つの.zipファイルにまとめます（パス = アイテムキー）。ストリーム処理: 任意のサイズのファイル。*(`file`を読み込み、`.zip`を書き込みます)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `max_mb` | `2048` | メンバーの合計サイズがこの値を超えると失敗します。 |

各アイテムはアーカイブ内で`<key><ext>`になります。フィールド: `files`, `bytes`。

- **例:** `list_files` → `zip_files` → `publish_files`: 各実行ごとに1つのダウンロード可能なアーカイブ。ステップで**Group by**を指定している場合、各グループごとに1つのアーカイブになります。
- **注意点:** `max_mb`は圧縮前のファイルサイズをカウントします。

### サイクルオペレータ

#### datasource_upload

各入力ファイルをファイルデータソース（S3、SFTP、SMB、WebDAV、Hugging Face、など）にアップロードします。*(`file`を読み込み、`same`を書き込み；キャッシュされません)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `datasource` |  | 登録済みデータソース名。 |
| `path` | `published` | データソース内のフォルダ。 |
| `run_folder` | `true` | 各実行のファイルを「run」名のフォルダに配置します。 |
| `ext` |  | 使用する拡張子（空欄: 入力の保持） |

ファイルは `<path>/<run id>/<key><ext>` または `run_folder: false` の場合 `<path>/<key><ext>` に配置されます。フィールド: `uploaded`。

- **例:** 実行のParquetファイルをバケットにアップロードする: `datasource: lake-s3`, `path: exports/orders`。
- **注意:** 各ファイルは送信前に一度メモリに読み込まれるため、非常に大きなファイルはその分のメモリを持つワーカーが必要です。`run_folder: false` の場合、すべての実行は前の実行のファイルを上書きします。

#### datasource_write

行を任意のデータソースに書き込みます: キーで挿入またはアップサート（データベース、インデックス、ベクトルストア）、公開（トピック、キュー）、ファイル。*(テーブルを読み込み、`.json`を書き込み（受領証明）；キャッシュされません)*

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `datasource` |  | 登録済みデータソース名。 |
| `target` |  | テーブル / コレクション / インデックス / トピック / キュー / フォルダ；{file} などのテンプレートは入力ごとに1つずつ生成されます。 |
| `mode` |  | upsert または insert（デフォルト: key が設定されている場合 upsert）；Redis: set、hset、rpush、xadd。 |
| `key` | `[]` | 行を識別するフィールド（upsert、ドキュメントID、メッセージキー）。 |
| `row_number_field` |  | 各行の入力項目内の位置（項目ごとに0から始まる）をこの名前で追加（例: _row）。 |
| `item_field` |  | 入力項目のキーをこの名前で追加（例: _item）：row_number_field と併用すると、項目全体で一意のキーになります。 |
| `batch` | `1000` | 1回のリクエストで書き込む行数。 |
| `create_if_missing` | `true` | データベース: 最初の行からテーブルを作成します。 |
| `vector_field` | `vector` | ベクトルデータベース: 埋め込みフィールド。 |
| `format` | `jsonl` | ファイルデータソース: jsonl、csv または parquet。 |
| `options` | `{}` | コネクタ固有の追加設定（JSON）。 |

`target` テンプレート: `{file}`（`/` を `__` として扱う）、`{name}`（キーの最後の部分）、`{key}`（キー自体）、またはアイテムのメタデータ内の任意のテキストまたは数字。受領証明は `{"target": …, "written": n}` です。詳しくは *datasource_write: 行をデータソースに* を参照してください。

- **注意:** `row_number_field` は各入力項目ごとに0から再び始まります：単独でキーとして使用すると、1つの項目の行が別の項目の行を上書きします。`item_field: _item` と `key: [_item, _row]` を併用してください。これは入力ファイルが行の順序を維持している間のみ安定したキーになります。データベースエラーはテーブル名とデータベースの理由を示し、行の値とは関係ありません。

#### publish_files

Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder). *(reads `file`, writes `same`)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend` | `hot` | Target storage backend. |
| `path` | `published` | Folder inside the target backend. |
| `ext` |  | Extension to use (empty: keep the input's). |
| `layout` | `tree` | `tree`: keep the folders of the item keys (`a/b` → `a/b.parquet`); `flat`: every file in one folder, the key's `/` written as `-` (`a/b` → `a-b.parquet`), e.g. the pieces of one table from `split_parquet`. One of: `tree`, `flat`. |

The copy is streamed (any size). Field: `published`. Which layout to choose: *Files* above.

- **Example:** `backend: hot`, `path: examples/joined-orders`.
- **Watch out:** cached like any step: see the note under *Files* above.

## NeMo Curator text operators

Six operators named `curator_text_*` bring the text-cleaning tools of **NVIDIA NeMo Curator** (the library used to prepare training data for Nemotron) to IDCP. Filters and modifiers are Curator's own code (Apache 2.0), **imported from a Curator release** by an admin (see *Updating them* below): the operator's version is the Curator release it came from, e.g. `curator_text_filter` 1.5.0. ID, split, join and exact dedup are written for IDCP with Curator's behaviour.

They all work on **tables**: each item is a file of rows (JSONL, JSON, CSV or Parquet) with a text column, usually `text`. Rows are streamed, so files larger than memory are fine. Each writes a table again (`format`: jsonl by default).

A typical cleaning flow:

```
list_files ─▶ curator_text_add_id ─▶ curator_text_modify ─▶ curator_text_filter ─▶ curator_text_exact_dedup
(JSONL files)  (an id per row)        (fix the text)         (drop bad rows)        (drop identical rows)
```

Clean first (modify), then judge (filter): a broken character or a stray URL should not make a good document fail.

### curator_text_filter: keep or drop rows

Runs one or more of Curator's filters on each row's text. Every filter gives a **score** (e.g. the number of words) and a **decision** (keep or drop). Filters run in the order given; a row is dropped by the first one that rejects it.

| Parameter | Default | Meaning |
|---|---|---|
| `filters` | `["WordCountFilter"]` | the filters, in order: a name, or `{"name": ..., "args": {...}}` to change its limits |
| `text_field` | `text` | the column with the text |
| `mode` | `drop` | `drop`: remove rejected rows. `annotate`: keep every row and add each score (`<Filter>_score`), `kept` (true/false) and `rejected_by` (the first filter that rejected it). Use annotate to see what a filter would do before dropping anything |
| `add_scores` | false | in drop mode, also add the scores of the kept rows |
| `format` | `jsonl` | output table format: `jsonl`, `json`, `csv` or `parquet` |

Example `filters`:

```json
[
  {"name": "WordCountFilter", "args": {"min_words": 50, "max_words": 100000}},
  "RepeatingTopNGramsFilter",
  {"name": "UrlsFilter", "args": {"max_url_to_text_ratio": 0.1}}
]
```

Item fields: `rows`, `dropped`, and `dropped_<Filter>` for each filter (how many rows it removed), so the run page shows which filter removes most.

**Heuristic filters** (plain text rules; most from the Gopher and C4 papers). The arguments are the limits, with their defaults:

| Filter | Arguments | Drops a document when |
|---|---|---|
| WordCountFilter | `min_words=50`, `max_words=100000`, `lang='en'` | it has fewer or more words than the range |
| MeanWordLengthFilter | `min_mean_word_length=3`, `max_mean_word_length=10`, `lang` | its average word length is outside the range |
| LongWordFilter | `max_word_length=1000`, `lang` | it has a "word" longer than that (catches minified code) |
| NonAlphaNumericFilter | `max_non_alpha_numeric_to_text_ratio=0.25` | more than 25% of characters are not letters or digits |
| SymbolsToWordsFilter | `max_symbol_to_word_ratio=0.1`, `lang` | too many `#` or `…` per word |
| NumbersFilter | `max_number_to_text_ratio=0.15` | more than 15% is digits |
| UrlsFilter | `max_url_to_text_ratio=0.2`, `url_regex` (your own URL pattern; empty: Curator's) | more than 20% of the text is URLs |
| PornographicUrlsFilter | `url_regex` (as for UrlsFilter) | a URL in it points to pornography |
| BulletsFilter | `max_bullet_lines_ratio=0.9` | more than 90% of lines start with a bullet |
| WhiteSpaceFilter | `max_white_space_ratio=0.25` | more than 25% is white space |
| ParenthesesFilter | `max_parentheses_ratio=0.1` | more than 10% is in parentheses |
| PunctuationFilter | `max_num_sentences_without_endmark_ratio=0.85` | 85% of sentences have no end mark (. ! ?) |
| EllipsisFilter | `max_num_lines_ending_with_ellipsis_ratio=0.3` | 30% of lines end with "…" |
| CommonEnglishWordsFilter | `min_num_common_words=2`, `stop_at_false=True` (stop counting once there are enough, so the score is at most `min_num_common_words`) | it has fewer than 2 common English words (the, and, …) |
| WordsWithoutAlphabetsFilter | `min_words_with_alphabets=0.8`, `lang` | fewer than 80% of words contain a letter |
| BoilerPlateStringFilter | `max_boilerplate_string_ratio=0.4` (it also accepts `remove_if_at_top_or_bottom`, which has no effect here) | 40% of paragraphs are boilerplate ("terms of use", "privacy policy"), or it contains "lorem ipsum" |
| SubstringFilter | `substring`, `position` (`prefix`, `suffix` or `any`) | it does **not** contain the substring there (a keep rule) |
| RepeatedLinesFilter | `max_repeated_line_fraction=0.7` | removing duplicate lines would remove over 30% of lines |
| RepeatedParagraphsFilter | `max_repeated_paragraphs_ratio=0.7` | the same for paragraphs |
| RepeatedLinesByCharFilter | `max_repeated_lines_char_ratio=0.8` | duplicate lines make up over 20% of the characters |
| RepeatedParagraphsByCharFilter | `max_repeated_paragraphs_char_ratio=0.8` | duplicate paragraphs make up over 20% of the characters |
| RepeatingTopNGramsFilter | `n=2`, `max_repeating_ngram_ratio=0.2`, `lang` | the most frequent n-word phrase covers over 20% of the text |
| RepeatingDuplicateNGramsFilter | `n=2`, `max_repeating_duplicate_ngram_ratio=0.2`, `lang` | repeated n-word phrases cover over 20% of the text |
| HistogramFilter | `lang='en'`, `threshold=0.8`, `cache_dir`, `threshold_char=']'` | fewer than 80% of its characters are in the character histogram file for `lang`. It needs Curator's histogram files (`histograms.tar.gz`, unpacked: a folder `histograms/`). On workers without internet, upload that folder to storage and give its parent as `cache_dir`, e.g. `idfp://cold/models/curator-histograms`: each machine copies it once. Without them the step stops with what to do |
| TokenCountFilter | `hf_model_name`, `min_tokens=0`, `max_tokens` | it has fewer or more tokens than the range. `hf_model_name` is a tokenizer folder in IDCP storage (`idfp://cold/models/Qwen3-8B`: each machine copies it once; it is never downloaded from Hugging Face). Needs the `transformers` library, which the GPU image has; on the CPU image the step fails with *cannot run on this worker* |

`lang` は単語をどのように分割するかを決定します: `en` (デフォルト) およびほとんどの言語はスペースで分割します; `zh` および `ja` は jieba や MeCab などの追加ライブラリが必要ですが、これらはインストールされていません。

**fastText フィルター** (小さな高速モデル; CPU)。モデルファイルが必要です: それをストレージバックエンドに配置し、そのアドレスを指定します、例えば `"model_path": "idfp://cold/models/lid.176.bin"`; 各ワーカーが一度コピーします。

| フィルター | 引数 | 行為 |
|---|---|---|
| FastTextLangId | `model_path`, `min_langid_score=0.3`, `lang` | 言語を検出 (fastText の `lid.176.bin`, 176 言語); 最も高い確率がスコア以下である行、または (`lang: "en"`) その言語でない行を削除します。スコア列には信頼度と言語が含まれます |
| FastTextQualityFilter | `model_path`, `label='__label__hq'`, `alpha=3`, `seed=42` | 高品質と低品質のテキストを分類する、自分で訓練した fastText 分類器で品質を評価します |

**コードフィルター** (ソースコードファイルを行として処理; StarCoder のデータ準備から):

| フィルター | 引数 | ファイルが破棄される条件 |
|---|---|---|
| PythonCommentToCodeFilter | `min_comment_to_code_ratio=0.01`, `max_comment_to_code_ratio=0.85` | コメントがほぼない、またはほぼコメントのみの Python |
| GeneralCommentToCodeFilter | `language` (MIME タイプ、例: `text/x-java-source`), 同じ比率 | 他の言語にも同じ条件 |
| NumberOfLinesOfCodeFilter | `min_lines=10`, `max_lines=20000` | あまりにも短いまたは長すぎる |
| AlphaFilter | `min_alpha_ratio=0.25` | 文字が 25% 未満 (データテーブルやテンソルがコードとして保存されている場合) |
| XMLHeaderFilter | `char_prefix_search_length=100` | XML ヘッダーで始まる (誤った拡張子) |
| HTMLBoilerplateFilter | `min_lang_content_ratio=0.2`, `min_lang_content_num_chars=100` | マークアップがほとんどで、テキストが少なすぎる HTML |
| TokenizerFertilityFilter | `path_to_tokenizer`, `min_char_to_token_ratio=2.5` | テキストを文字ごとにトークンに変換するのにトークン数が多すぎる (SentencePiece モデルファイルが必要) |
| PerExtensionFilter | `lang`, `extension`, `metadata_file` | メタデータ CSV の拡張子ごとのルールに違反している |

### curator_text_modify: テキストを再構成

各行のテキストに対して、Curatorのmodifierを1つまたは複数順番に適用します。それぞれのmodifierは、前のmodifierの結果を受け取ります。

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `modifiers` | `["UnicodeReformatter", "NewlineNormalizer"]` | modifierのリスト（順番に適用されます）。名前、または`{"name": ..., "args": {...}}`の形式で指定します |
| `text_field` | `text` | テキストが含まれる列 |
| `output_field` | 空 | 結果を別の列に書き込む（空の場合はテキストを上書き） |
| `format` | `jsonl` | 出力テーブル形式：`jsonl`、`json`、`csv`、または`parquet` |

項目フィールド：`rows` と `changed`（modifier後のテキストが異なる行数）。

| modifier | 引数 | 効果 |
|---|---|---|
| UnicodeReformatter | ftfyのオプション、例えば`uncurl_quotes`、`normalization: "NFC"` | 破損したUnicode（"cafÃ©" → "café"）、HTMLエンティティ、制御文字を修正 |
| NewlineNormalizer | | 連続する3行以上の改行を2行に変換 |
| UrlRemover | | すべてのURLを削除 |
| QuotationRemover | | テキスト全体を囲む引用符を削除 |
| MarkdownRemover | `markdown_bold_regex`、`markdown_italic_regex`、`markdown_underline_regex`、`markdown_link_regex`（自分のパターン；各マッチは最初のグループに置き換え；空の場合はCuratorのデフォルト） | Markdownのフォーマット（太字、イタリック、下線、リンク）を削除（リンクテキストは保持） |
| LineRemover | `patterns`（文字列のリスト） | 指定されたパターンと完全に一致する行を削除（例：`["Advertisement", "Share this"]`） |
| BoilerPlateStringModifier | `remove_if_at_top_or_bottom=True` | テキストの先頭または末尾にあるボイラープレートの段落（"プライバシーポリシー"、"クッキー"など）を削除 |
| FastTextLabelModifier | `label` | テキストの前に`label`とスペースを追加し、改行をスペースに置き換え、テキスト内の`__label__`を削除。fastText分類器のトレーニング用のライン形式 |
| Slicer | `left=0`、`right=None`（終端）、`include_left=True`、`include_right=True`、`strip=True` | テキストの一部のみを保持。2つの位置（数字）の間、または最初の`left`マーカーから最後の`right`マーカーまでのテキスト。マーカーが見つからない場合、テキストは**空**になります |

例：`["UnicodeReformatter", "UrlRemover", {"name": "LineRemover", "args": {"patterns": ["Advertisement"]}}, "NewlineNormalizer"]`。

### curator_text_add_id: すべての行にIDを割り当てる

`<prefix><item key>-<row number>` を `id_field`（デフォルトは `id`）に書き込みます。例えば `web-2024/part_0001-17` のように。同じファイルの同じ行は常に同じIDを取得するため、再実行してもIDは維持され、後続のステップで行を追跡できます。`overwrite`（デフォルトはオフ）は、既にIDを持つ行に対してIDを上書きします。

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `id_field` | `id` | IDを書き込む列 |
| `prefix` | 空文字 | すべてのIDの前に付けるテキスト、例えばデータセット名とハイフン（`web-`） |
| `overwrite` | false | オフ: 既に非空のIDを持つ行はそれを保持; オン: すべての行に新しいIDを割り当てる |
| `format` | `jsonl` | 出力テーブル形式 |

行番号は各アイテム内で0からカウントされます。ソースファイルの**真ん中に**行が追加されたり削除されたりすると、その行の後の行は別のIDを取得します。IDを一度追加するようにし、できるだけ早く行う必要があります。

### curator_text_split と curator_text_join: ドキュメントの一部を処理する

`curator_text_split` は、各行のテキストを `separator`（デフォルトは空白行、つまり段落）で区切り、各部分を1行ずつにし、他の列はコピーされ、`segment_id`（0, 1, 2…）が追加されます。全体のドキュメントではなく段落をフィルタリングしたり変更したりする場合に使用します。分割前にIDを追加するようにし、分割した部分を再び組み合わせることができます。

`curator_text_join` は逆を行います。同じ `document_id_field`（デフォルトは `id`）を持つ行は、`segment_id` の順序で `separator` を挟んで1行ずつに結合され、1つのドキュメントごとに1行になります。途中でドロップされた部分は結果から単純に省略されます。

| `curator_text_split` パラメータ | デフォルト | 意味 |
|---|---|---|
| `separator` | `\n\n`（空白行） | この文字が出現する位置でテキストを切る |
| `text_field` | `text` | テキストが含まれる列 |
| `segment_id_field` | `segment_id` | 部分を数える列（0, 1, 2…） |
| `format` | `jsonl` | 出力テーブル形式 |

アイテムフィールド: `documents`（読み込まれた行）と `segments`（書き込まれた行）。すべての部分が行になります。空の行（連続する2つのセパレータ）も含まれます。フィルタ（例えば `WordCountFilter` で `min_words` を小さな値に設定）でそれらを削除します。

| `curator_text_join` パラメータ | デフォルト | 意味 |
|---|---|---|
| `document_id_field` | `id` | どのドキュメントに部分が属するかを示す列 |
| `separator` | `\n\n`（空白行） | 部分の間に挿入する文字 |
| `text_field` | `text` | テキストが含まれる列 |
| `segment_id_field` | `segment_id` | 部分の順序; 結合後にはこの列は削除される |
| `format` | `jsonl` | 出力テーブル形式 |

アイテムフィールド: `documents`。他の列はドキュメントの最初の部分から取得されます。ドキュメントIDを持たない行は変更なしにそのまま通過し、それぞれが独立した行になります。1つのアイテムの部分は結合中にメモリに保持されます。

```
add_id ─▶ split (paragraphs) ─▶ filter (drop bad paragraphs) ─▶ join ─▶ documents without their bad paragraphs
```

フロー内の1項目（1ファイル）での分割と結合：分割処理で保持されるドキュメントの各部分は、同じファイル内で保持されます。

### curator_text_exact_dedup: 同じドキュメントの削除

**アグリゲート**処理です。すべての項目の行を一度に見て、`text_field`のMD5で同じテキストの行について、最初の行のみを保持します（`keep: last`は最後の行を保持します）。並列スライスで実行され、ディスクにスプイルするため、サイズに関係なく動作します。項目フィールド：`duplicates`（削除された行数）。`add_hash`はテキストのMD5を`_hash`列として保持します。

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `text_field` | `text` | テキストが含まれる列 |
| `keep` | `first` | `first`または`last`（キー順の項目） |
| `add_hash` | false | テキストのMD5を`_hash`列として保持 |
| `format` | `jsonl` | 出力テーブル形式 |

保持された行は順序を維持します。**グループごと**で設定されているステップでは、各グループ内でコピーを検出します。

**完全一致**のコピーのみ削除します。近似コピー（同じ記事で日付が異なるなど）は、GPUワーカーが必要なフジーデッドゥプリケーションが必要ですが、現在は利用できません。スペースや大文字小文字の違いは、2つのテキストを異なるものと見なしますので、`curator_text_modify`をまず実行してください。

### 例: 1つのステップに複数の機能を含める

1つの`curator_text_filter`ステップには複数のフィルターを含めることができ、1つの`curator_text_modify`ステップには複数の変換処理を含めることができます。**1つのステップにつき1つの機能を必要とするわけではありません**。ステップの**パラメータ**に、実行順序に従ってリスト形式で記述してください。各エントリは、デフォルトの制限を使用する`UrlsFilter`などの名前か、引数を含む名前です。

```yaml
filters:
  - name: WordCountFilter      # a name with its own limits
    args: {min_words: 50, max_words: 100000}
  - UrlsFilter                 # a name alone: the default limits
  - RepeatedLinesFilter
```

順序は重要です。modifier はテキストを次のステップに渡していきます。それぞれのmodifierは、前のmodifierが生成したテキストを受け取ります。フィルターは、最初に行を拒否するフィルターで止め、そのフィルターが`dropped_<Filter>`にカウントされ、`rejected_by`に名前が付けられます。最も多くの行を拒否するフィルターを最初に配置してください。それにより、他のフィルターの処理を省略できます。

**Flows**の下にある2つのフローが、`cold:/nemotron`にあるNemotronサンプルでこの動作を示しています。これらは約1分で実行されます。

#### example-curator-review: 何も落とさずに制限を試す

```
web_text  list_files            2 Parquet files, one item each
   │
clean     curator_text_modify   6 modifiers → clean_text (text kept)
   │
score     curator_text_filter   17 filters, annotate: none dropped
   ├──────────────┐
kept      filter_records       rejected   filter_records
          kept == true                    kept == false
```

- **`clean`** は6つのmodifierをチェーンします:
  1. `UnicodeReformatter`: 壊れた文字を修復します。
  2. `MarkdownRemover`
  3. `UrlRemover`
  4. `LineRemover`: 「Advertisement」、「Share this」、「Read more」といった行を削除します。
  5. `BoilerPlateStringModifier`: トップまたはボトムにあるクッキーおよびプライバシーに関する段落を削除します。
  6. `NewlineNormalizer`

  `output_field: clean_text` で結果は**新しい列**に格納され、各行で変換前のテキストと変換後のテキストを表示します。アイテムの `changed` フィールドは、modifier後のテキストが異なる行数をカウントします。
- **`score`** は `mode: annotate` で17つのフィルターを実行します。すべての行は**保持され**、各行には:
  - 各フィルターごとの `<Filter>_score`;
  - `kept`: true または false;
  - `rejected_by`: その行を削除する最初のフィルター。

  アイテムの `dropped_<Filter>` フィールドは、各フィルターが**実際に削除する**行数をカウントします。
- **`kept` / `rejected`** は同じ `score` 出力から読み込む `filter_records` ステップの2つです。ランページで **rejected** を開き、ファイルをプレビューすると、各フィルターが実際に捨てるテキストとそのスコアが隣り合って表示されます。

テストランの結果:

| ファイル | 行数 | 削除される予定 | 原因 |
|---|---|---|---|
| CC-High-Quality | 785 | 283 | ほぼ `PunctuationFilter` (98)、`RepeatingDuplicateNGramsFilter` (97) および `WordCountFilter` (66) |
| CC-MATH | 954 | 791 | ほぼ `NonAlphaNumericFilter` (596): 数式には記号が満載なので |

この2行目の内容が最初にアノテーションを行うポイントです。デフォルトの制限はウェブプロセスには適していますが、数学データセットではほとんどの行を削除します。何も削除する前に:

1. 多くの行を削除してしまう制限を緩和します。例えば、数学データセットには `max_non_alpha_numeric_to_text_ratio: 0.5` を設定します。
2. 再度実行し、`rejected` 行を確認します。
3. それらが適切であることを確認したら、`mode` を `drop` に変更するか、フィルターのリストを自分のフローにコピーします。

#### example-curator-paragraphs: 文書内をクリーンに

いくつかの文書は、メニュー、クッキー通知、シンボルの一行など少数の行を除いて問題ありません。全体の文書を削除してしまうと、それらを無駄にしてしまうためです。このフローは**段落**を判断し、各文書の悪い部分を除いて保持します：

```
web_text         list_files
ids              curator_text_add_id       doc_id = cc-<file>-<row>   (join needs it)
paragraphs       curator_text_split        one row per line, numbered segment_id
tidy             curator_text_modify       UnicodeReformatter, UrlRemover, MarkdownRemover
good_paragraphs  curator_text_filter       5 filters, mode: drop, on each paragraph
documents        curator_text_join         paragraphs of the same doc_id back into one text
dedupe           curator_text_exact_dedup  identical documents across all files; add_hash keeps the MD5 in _hash
                                           ◀ checks: min_rows, not_null doc_id, unique doc_id, unique _hash
```

- **分割は `separator: "\n"` を使用しています**、これはNemotronのサンプルが各段落を1行ずつに配置しているためです。段落の間に空白行があるテキストの場合はデフォルトのままにしておいてください。
- **段落に関するフィルターには段落サイズの制限が必要です**。`WordCountFilter` で `min_words: 3` を設定すると、単独の見出しやメニュー項目が除外されます。通常の50ではほぼすべての段落が除外されてしまいます。
- **`curator_text_join`** は `doc_id` でグループ化し、`segment_id` で順序付けます。すべての段落が除外されたドキュメントは表示されなくなります。

テスト実行の結果：

- CC-High-Quality: 785ドキュメント → 21,795行。11,923行が除外され、ほぼすべてが短すぎるため。770ドキュメントが残りました。
- CC-MATH: 954ドキュメント → 82,158行、54,864行が除外されました。すべてのドキュメントは少なくとも1行を保持しました。
- 清理後、8ドキュメントが同一になり、重複削除によりそれらが削除されました。
- すべてのチェックが通過しました。

### それらを更新する：NeMo Curatorをインポート

6つのオペレータは1つのパッケージ `curator_text` としてバージョン管理され、一緒に更新されます。NVIDIAは定期的に新しいCuratorリリースを公開しており、**管理者**はコードを書かずにそれらをインポートできます：

1. GitHub上のCuratorプロジェクトからリリースのソースコードzipファイルをダウンロードします（*Releases* → *Source code (zip)*、例: `Curator-1.4.0.zip`）。
2. **オペレータ → NeMo Curatorをインポート**、zipファイルを選択し、**チェック**をクリックします。まだ何も公開されていません: IDCPはインポートが行われた場合の動作を表示します。
3. レポートを読み、**インポートとして…** をクリックします。6つのオペレータが新しいバージョンに更新され、公式として公開されます。

**チェックが示す内容**

| 行 | 意味 |
|---|---|
| NeMo Curatorリリース | zipファイル内のバージョン (`nemo_curator/package_info.py`) と現在インポートされるバージョン |
| 新しいバージョン | これから公開されるパッケージのバージョン。Curatorのバージョンに従います: Curator 1.4.0 → 1.4.0。IDCPのアップグレード後に同じリリースを再度インポートすると、次の空き番号1.4.1が使用されます |
| 見つかった | 見つかったフィルターとモディファイアの数 |
| 新しい/削除された | 現在のバージョンと比較して出現または消失したフィルターとモディファイア。**削除された**ものはそれらを使用するフローを失敗させます: それらのフローをまず変更してください |
| 引数が変更された | 追加された引数 (`+name`)、削除された引数 (`-name`)、またはデフォルトが変更された引数 (`min_words 50 → 40`) |
| コードが変更された | 自身のコードが変更されたフィルターとモディファイア。結果が異なる可能性があるため、キャッシュされた結果は再利用されません |
| ワーカーで実行できません | Rayワーカーに必要なライブラリを持っていないクラス（例: `TokenCountFilter` は `transformers` が必要）。それらはインポートされますが、それらを使用するステップは *cannot run on this worker … It needs: …* とエラーになります |
| 省略された | インポートしないCuratorファイルとその理由 |

**Curatorのコードをインポートする際の動作**（すべてコードを読み込むことで行われ、サーバーで実行されることはありません）：

- `nemo_curator/stages/text/filters`、`modifiers` および `utils` を取り込みます。Curatorのパイプラインラッパー（`score_filter.py`、`modifier.py`）はIDCPで `curator_text_filter` と `curator_text_modify` がその役割を果たすため、省略されます。Curatorの他の部分が必要なモジュール（GPUエンジンやパイプラインエンジン）や、フィルターもモディファイアも使用しないモジュールは省略されます。
- Curatorのインポートをオペレータパッケージ内で実行できるようにします。Curatorのロギングライブラリ（loguru）をPythonの標準ライブラリに置き換えます。
- フィルターがオペレータが期待するように動作しているかを確認します（`score_document`、`keep_document`、`modify_document`）。NVIDIAがそれらを変更した場合、インポートは拒否され、メッセージとともにIDCP自体の更新が必要になります。
- フィルターとモディファイアのリストをオペレータの説明に書き込み、前回のインポートからの変更履歴を作成します。

**拒否されたインポート:** Curator ソース ZIP でない ZIP; 現在インポートされているリリースよりも**古い**リリース (古いリリースを追加するには **古いリリースを許可** をチェック: これにより最新のリリースにはなりません); 今と同じコードを持つ同じリリース (*インポートするものがありません*).

**インポート後**, 操作者がバージョンを固定していないフローは、次回の実行時に新しいバージョンを使用し、ステップが再計算されます (オペレータのバージョンはキャッシュキーの一部です). 特定のバージョンを維持するには、ステップでそれを固定してください (`curator_text_filter@1.4.0`). 戻るには、古いバージョンを固定するか、オペレータのページで**ヤンク**します.

テキストフィルタとモディファイアのみがインポートされます. Curator の他のステージ (分類器、ファジィおよびセマンティック重複削除、画像、動画および音声) は GPU ワーカーと Curator の独自パイプラインエンジンが必要ですが、IDCP にはまだありません. インポートされたコードが必要とするライブラリ (regex, ftfy, fastText, BeautifulSoup, comment_parser, sentencepiece) は Ray イメージにインストールされています.

## GPU モデルオペレータ: text_embed, text_classify, semantic_dedup

1つの公式パッケージ `text_models` (バージョン 1.0.2) で、3つのオペレータが**GPUワーカー上でモデルを実行**します. これらは他のテーブルオペレータと同様にテーブルを読み書きし (任意の入力形式; 出力はデフォルトで `parquet` で、ベクトルをコンパクトに保持), 1行あたり1つのテキストフィールドを処理し, どの言語やテキストの種類にも特有ではありません. 何をするかは、使用するモデルによって異なります.

| オペレータ | 形状 | 各行に追加 | 典型的な用途 |
|---|---|---|---|
| `text_embed` | map | テキストのベクトル (`embedding`) | セマンティック重複削除、検索、クラスタリング、ベクトルストア (`datasource_write`) |
| `text_classify` | map | ラベルとスコア (`label`, `score`) | 質量スコア、トピックや安全性のクラス、任意の Hugging Face 分類器 |
| `semantic_dedup` | aggregate | (行を削除するか、マークする) | 実行内のすべてのファイル間での近似重複削除 |

**必要なもの:**

- **GPUワーカーとGPUイメージ** (`idcp-ray-gpu-ocrfix:1.3.1`, ヘッドとワーカーのための1つのイメージ, すべてのGPUフロー用): PyTorch (CUDA 12.8) と sentence-transformers が含まれているため, 実行が開始されるときに何もインストールしません. マシンには NVIDIA ドライバ 580 またはそれ以降が必要です. CPU イメージ `idcp-ray` では, パッケージの *Requirements* (`torch`, `sentence-transformers`) はパッケージサーバーからインストールされますが, そのサーバーにワーカーが接続できる必要があります. 詳細は [Ray 上での実行](/docs/running-on-ray), *GPU ワーカー* を参照してください.
- **IDCP ストレージ内のモデル.** `model` はストレージ内のフォルダで, デフォルトでは `idfp://cold/models/<name>`: Hugging Face が持つフォルダ (`config.json`, 重み `*.safetensors`, テンポラリーファイル). 各ワーカーマシンは, ステップが必要になった最初のときに, そのフォルダをモデルキャッシュに**一度だけ**コピーします. その後のステップや実行は, ストレージ内のファイルが変更されるまで, そのコピーを使用します. よってワーカーはインターネット接続を必要としません. モデルをアップロードするには **ストレージ → cold → models → フォルダのアップロード** を選択してください; リリースには, キットの隣にある `models/` フォルダにモデルが含まれています. モデル名 `sentence-transformers/all-MiniLM-L6-v2` も, ワーカーが Hugging Face にアクセスできる場合に機能します.
- **タスクごとに1つのGPU** (デフォルトの `resources`), そして2つのmapオペレータには戦略 **`ray_actors`**: 各アクターがGPUにモデルを一度ロードし, すべてのバッチで保持します. **レプリカ数** = 一度に動作するGPUの数; **バッチサイズ** 1 (1つのファイルごとに呼び出し; オペレータ自体が `batch_size` のバッチ単位でファイルの行をGPUに送信します).

**モデルがどこにあるか。** モデルは2つの場所に存在します：IDCP ストレージ内のフォルダ（アップロードしたもの、および `model` パラメータで指定したもの）と、ワーカー機器にコピーされたもの（オペレータによって作成され、ユーザーが管理しません）。

| オペレータ | `model`（デフォルト） | モデル | サイズ |
|---|---|---|---|
| `text_embed` | `idfp://cold/models/all-MiniLM-L6-v2` | sentence-transformers all-MiniLM-L6-v2: 384番号のベクトル、テキストは256トークンまで | 92 MB |
| `text_classify` | `idfp://cold/models/fineweb-edu-classifier` | HuggingFaceFW fineweb-edu-classifier: テキストごとに0〜5の教育的価値スコア | 439 MB |
| `semantic_dedup` | *(なし：`text_embed` で作成されたベクトルを比較します)* | | |
| `topic_classify` | `idfp://cold/models/topic-classifier-nourl` | WebOrganizer TopicClassifier-NoURL: ワイプテキストごとに24種類のトピック（gte-base バックボーン） | 550 MB |

- `idfp://cold/models/fineweb-edu-classifier` は **IDCP ストレージのアドレス** であり、Ray マシン上のパスではありません：バックエンド `cold`（ストレージページ）、フォルダ `models/fineweb-edu-classifier`。**ストレージ → cold → フォルダ → models** でファイルを確認できます。
- **ワーカー上のコピー** は Ray コンテナ内にあり、`/home/ray/.cache/idfp/models/cold__models__fineweb-edu-classifier-<code>` にあります（`<code>` はストレージ内のファイルが変更されたときに変化し、古いコピーは削除されます）。このコピーは、そのマシンでステップが必要になった最初のときに作成され、ステップのログにその旨が記録されます。コンテナが再作成されるとこのコピーは削除され、次の実行時に再コピーされます。これを保持するには、`docker run` で `-v ~/idcp-models:/home/ray/.cache/idfp/models` と指定してフォルダをマウントするか、環境変数 `IDFP_MODEL_CACHE` で別の場所を指定してください。また、Ray イメージ内にもモデルが含まれている場合があります（`/opt/idcp-models/cold__models__fineweb-edu-classifier/`）。そのコピーが使用され、ストレージ内のモデルはコピーされません（別のフォルダ：`IDFP_MODELS_BUILT_IN`）。リリースのイメージにはモデルは含まれていません。
- **別のモデル：** フォルダをアップロード（例：`cold:/models/<name>` に）し、ステップの `model` に `idfp://cold/models/<name>` を指定してください。ワーカー上のパス（`/data/models/<name>`）はそのまま使用されるため、すべてのワーカー機器に存在する必要があります。

`device` はどこでも `auto` です：ステップに割り当てられた GPU または、GPU を確保しなかった場合の CPU（CPU クラスターでの小さなテストには遅いですが、問題ありません：*タスクあたりのGPU数* を 0 に設定してください）。

### text_embed: 1行あたりのベクトル

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `field` | `text` | テキストフィールド（ネストされたフィールドの場合はドットパス；非テキスト値はJSONとして埋め込まれる） |
| `model` | `idfp://cold/models/all-MiniLM-L6-v2` | **sentence-transformers** モデルフォルダ |
| `output_field` | `embedding` | ベクトルが格納されるフィールド（all-MiniLM-L6-v2の場合、数値のリストで384） |
| `normalize` | `true` | ベクトルの長さが1：2行のコサイン類似度はそのドット積になる（ベクトルストアと`semantic_dedup`が期待する形式） |
| `batch_size` | `64` | 1回のGPU呼び出しで処理するテキスト数；GPUのメモリが不足した場合は小さくする |
| `device` | `auto` | `auto`、`cuda`（GPUがないと失敗）または`cpu` |
| `format` | `parquet` | 出力形式 |

アイテムには`rows`、`dim`（ベクトル長）および`device`フィールドが含まれます。モデルは長いテキストを自身の制限（all-MiniLM-L6-v2の場合、256トークン）に切り詰めます：長いドキュメントの場合はまず分割してください（`curator_text_split`）し、各部分を埋め込みます。

### text_classify: 1行あたりのラベルとスコア

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `field` | `text` | テキストフィールド |
| `model` | `idfp://cold/models/fineweb-edu-classifier` | Hugging Faceの**シーケンス分類**モデルフォルダ |
| `label_field` | `label` | 最も可能性の高いクラス名（モデルの`id2label`）を取得；**1つの出力**を持つモデル（スコアモデル、例えばfineweb-edu-classifier: 0から5）の場合、スコアを整数に四捨五入した値 |
| `score_field` | `score` | そのクラスの確率を取得；1つの出力を持つモデルの場合、その値 |
| `scores_field` | *(空)* | 設定すると、すべてのクラスの確率を取得（`{label: probability}`）；1つの出力を持つモデルには適用されません |
| `max_length` | `512` | より長いテキストはこのトークン数に切り詰められます |
| `batch_size` | `32` | 1回のGPU呼び出しで処理するテキスト数 |
| `device` | `auto` | 上記と同じ；GPUではモデルが半精度（float16）で実行されます |
| `format` | `parquet` | 出力形式 |

後のステップでスコアを使用してください：`filter_records` で `where: score >= 3`、ステップの条件、またはチェックで使用できます。

### semantic_dedup: 近似複製の外側

**すべてのアイテム（`text_embed`）のすべての行のベクトル**を比較し、**順序通り**に処理します（アイテムキーの順序、次に行の順序）。ある行が**以前に保持された**行とのコサイン類似度が`threshold`に達すると、その行は複製とみなされます。したがって、近似複製のグループごとに最初の行のみが保持されます。

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `field` | `embedding` | ベクトルのフィールド |
| `threshold` | `0.95` | 2行が複製とみなされる類似度のしきい値。0.95–0.99: 再投稿または軽く編集されたコピー; 0.85–0.9: またパラフレーズ（最初に`action: mark`でサンプルを確認してください）; 1.0: 一致するベクトルのみ |
| `action` | `drop` | 複製を`drop`（削除）するか、`mark`（すべての行を保持し、以下の2つのフィールドを追加する） |
| `duplicate_field` | `duplicate` | `mark`の場合は、複製行に`true`を設定 |
| `similarity_field` | `similarity` | `mark`の場合は、以前に保持された行との最高の類似度（空欄: 書き込まれない） |
| `drop_vectors` | `false` | 出力からベクトルフィールドを省略（後続処理に必要がない場合、ファイルサイズを小さくする） |
| `block_rows` | `4096` | 一度に比較する行数; GPUのメモリが不足した場合は下げてください |
| `device` | `auto` | 上記と同じ |
| `format` | `parquet` | 出力形式 |

結果は、`input_rows`、`rows`（保持された行）、`duplicates`、`without_vector`（ベクトルがない行: 常に保持される）というフィールドを持つ1つのテーブルになります。ベクトルがない行は決して複製ではありません。

スケーラビリティについて: スライスは行を収集するだけで、比較は**1つのタスク**で行われ、すべてのベクトルをメモリに保持します（1百万行 × 384数値 = 1.5GB）。GPU上で、ブロックごとに以前の行と比較します。1百万行は1つのGPUで数分かかり、CPUははるかに遅くなります。何百万行を超える場合、まずグループごとに複製を除去する（ステップで`group_by`を使用、例えばソースや月ごとに）、または正確な複製除去（`curator_text_exact_dedup`）を使用してください。

### topic_tasks と topic_classify: Ray 上の topic_classify プログラム

*パッケージ `topic_classify` (バージョン 2.0.0), 2つの公式オペレータ。* 新しいユーザー向けの紹介ページには、例のフロー、処理速度、トラブルシューティングが含まれており、[Topic classify](/docs/topic-classify) にあります。Parquet (または JSON Lines) ファイルの各行に **トピック** を割り当てます。これは、WebOrganizer/TopicClassifier-NoURL モデルを使用して、24のトピック (Adult, Art & Design, Software Dev., …, Travel) のうち最も可能性が高い2つとその確率を提供します。

**topic_classify プログラムとは何か。** これは、多数のGPU上でテラバイト単位のウェブテキストを分類するためのスタンドアロンのプログラムです。このプログラムは2つの部分から構成されています: `make_tasks.py` は入力ファイルを **タスク** (1つの行グループの連続、約10万行ずつ) に分割し、Redis キューに配置します。1つの **GPUワーカー** が1つのGPUに割り当てられ、キューからタスクを取り出し、テキストを読み込み、複数のCPUプロセスでトークナイズし、モデルを実行して、タスクごとに1つのParquetファイルの結果を書き出します。

**IDCP がどのように実行するか。** このパッケージは、2つのオペレータとして **そのプログラム自体** です。データハンドリングは、プログラムの独自のコードを変更することなく使用されます: ファイルがタスクに分割される方法、トークナイザープロセス、バッチ処理、xformers モデル、出力ファイル。したがって、フローは **同じ結果ファイル** を生成します。違いは3つだけです:

| | プログラム | IDCP において |
|---|---|---|
| タスクのソース | Redis (またはタスクリストファイル)、`make_tasks.py` によって埋め込まれる | `topic_tasks` のアイテム; 各GPUアクターは、そのランからアイテムを受け取り、トークナイザープロセスに渡す |
| ファイルの保存場所 | 共有フォルダ (`--data-root`, `--output`) | IDCP ストレージ: 入力フォルダ、およびステップの出力フォルダ |
| どのタスクが再実行されるか | 既存の出力はスキップされる | ランのキャッシュ (変更されていないタスクは再度分類されない); 再試行と進捗はランのもの |

```
topic_tasks (source, CPU)            topic_classify (map, one Ray actor per GPU)
 lists the files, reads footers  ─▶   tokenizer processes ─▶ GPU loop ─▶ writer ─▶ one Parquet file per task
 one item per task                    (CPU)                   (model)
```

#### 何を読み込むか

- `backend`/`prefix`（およびそのすべてのサブフォルダ）以下の**Parquetファイル**（`include`と`exclude`で選択）、JSON Linesファイルもサポートしています（`include: ["**/*.jsonl"]`；`.json`もサポートしていますが、1行に1つのオブジェクトを含む必要があります、圧縮された`.jsonl.gz`と`.json.gz`もサポートしています；`.jsonl.zst`は、ワーカーに`zstandard`ライブラリが必要です）：このようなファイルは1つのタスクになります（途中から読み込むことはできません）。
- **テキスト列** `text_col`（デフォルトは`text`）：テキストを保持する列；空またはnullの値は空テキストとして扱われます。
- オプションで他の列を結果にコピーする`keep_cols`（デフォルトは`id`）；ファイルに存在しない列は除外されます。

読み込まれるのはテキスト列と保持される列のみで、ファイルの他の列は一切読み込まれません。

#### topic_tasks: タスク

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend` | `cold` | ストレージバックエンド |
| `prefix` | 空 | バックエンド内のフォルダ；サブフォルダも含まれます |
| `include` | `["**/*.parquet"]` | `prefix`に対して相対的なファイルのglobパターン（`**` = 任意の深さ）；JSON Linesの場合：`**/*.jsonl` |
| `exclude` | `[]` | 除外するファイルのglobパターン |
| `target_rows` | `100000` | タスクあたりの行数。タスクは行グループの全体で構成され、`target_rows`またはそれ以上になる最初の行グループで終了します。したがって、タスクは1つの行グループよりも大きく、かつ常に1つの行グループ以上になります。ファイルの最後のタスクは残りの行を保持します |
| `threads` | `32` | フットヤーが一度に読み込まれるファイル |

各Parquetファイルの**フットヤー**のみが読み込まれます：すべての行グループの行数。コピーはされません。各タスクは1つのアイテムになります：

- **キー:** `prefix`以下のファイルのパス（拡張子を除く）に続いて行グループ：`part-00000/rg00000-00002`は`part-00000.parquet`の行グループ0と1（終わりの数字は含みません）になります。JSON Linesファイル`docs/a.jsonl`はキー`docs/a`になります。
- **フィールド`rows`:** タスクの行数（JSON Linesファイルの場合、`-1`：リスト時に行数はカウントされません）。
- **メタフィールド`task`:** ファイル、行グループ、タスクの最初の行がファイル内のどこにあるか。
- **フィンガープリント:** ファイルのフィンガープリント、タスク、`target_rows`から作成されます。ファイルと`target_rows`が同じ場合、タスクのフィンガープリントは保持され、2回目の実行で結果を再利用できます。`target_rows`が変更されると新しいタスクが作成され、すべての項目が再分類されます。

ステップのログには、どのファイルからどのくらいのタスクが作成されたかが記録されます。

#### topic_classify: テーマ

パラメータはプログラムのコマンドラインオプションで、デフォルト値も含まれています:

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | IDCP ストレージ内のモデルフォルダ（以下「モデル」を参照）; ワーカー上のフォルダパスはそのまま使用されます |
| `text_col` | `text` | テキスト列 |
| `keep_cols` | `id` | 結果にコピーされる列（1つの文字列として、カンマで区切られた形式で指定されます (`id,url`)）; ファイルに存在しない列は無視されます |
| `max_len` | `512` | モデルが読み込む各テキストのトークン数（最初のもの；モデルは最大8192まで処理します）。**最も大きな速度調整スイッチ**; 値が小さいと長いテキストは短い開始部分で評価されます |
| `chars_per_token` | `10` | トークナイズする前に、各テキストは `max_len × chars_per_token` 文字（デフォルトでは5,120文字）に切り捨てられます。そのため、本来切り捨てられるテキストはトークナイズされることはありません |
| `token_budget` | `131072` | GPUバッチあたりのトークン数（パディングを含む）; GPUのメモリが不足した場合はこれを下げてください |
| `max_bs` | `4096` | GPUバッチあたりのテキストの最大数 |
| `pool_size` | `16384` | トークナイズされるテキストを一緒に処理し、長さでソートして、各バッチがほぼ同じ長さのテキストを保持し、パディングの無駄を最小限に抑えます |
| `tok_workers` | `6` | 各GPUあたりのトークナイザープロセス |
| `tok_threads` | `2` | 各トークナイザープロセスのスレッド数 |
| `prefetch` | `64` | GPUを待つバッチの最大数（トークナイズされたバッチのメモリ） |
| `save_probs` | `false` | すべての24つの確率を`probs`列に保存します |
| `no_mem_eff` | `false` | xformersが存在する場合でもxformersのアンパディングをオフにします（はるかに遅くなります） |
| `attn_budget` | `1073741824` | xformersなしの場合、バッチはテキスト × 長さ × 長さがこの値以下に制限されます |
| `compile` | `false` | モデルを`torch.compile`で動的形状でコンパイルします |
| `log_every` | `30` | ステップのログにおける通過量の表示間隔（秒） |
| `verbose` | `false` | タスクごとにログ行を出力します（行、バッチ、秒） |

1つのアクター（1つのGPU）内で:

1. `tok_workers` **トークナイザープロセス**は、一度に1つのタスクを処理します: 行グループのテキスト列を読み込み、各テキストを `max_len × chars_per_token` 文字（デフォルトでは5,120文字）に切り捨て、`pool_size` テキストを一度にトークナイズし、長さでソートして、最大 `token_budget` トークンと `max_bs` テキストのバッチを切り出します。
2. **GPUループ**は、**xformersのアンパディング**（パディングトークンは処理にコストがかからない）でbf16でモデルを実行し、次のバッチが実行される間、結果をコピーします。
3. **ライター**は、各タスクの結果を統合し、1つのParquetファイルを作成し、そのステップのフォルダに保存します。

#### 何を書いているか

タスクごとに1つのParquetファイル（zstd圧縮）、テキストは含まず、プログラムが書いたのと同じ内容:

| コラム | タイプ | |
|---|---|---|
| *`keep_cols`のコラム* | ソースと同じ | `id` がデフォルト |
| `row_idx` | int64 | ソースファイル内の行番号（0から始まる）: (ファイル, `row_idx`) で結合可能 |
| `topic_id`, `topic` | int8, text | 最も可能性の高いトピック: その番号と名前 |
| `topic_prob` | float32 | その確率 |
| `topic2_id`, `topic2_prob` | int8, float32 | 次に可能性の高いトピック |
| `probs` | 24 × float32 | `save_probs` がある場合のみ |

行はタスクの順序で並んでいます: 結果ファイルの行 `n` はソースファイルの行 `row_idx` に該当します。ファイルはステップのフォルダ内の `<file>/rgAAAAA-BBBBB.parquet`（タスクのキー＋`.parquet`）です: 出力フォルダがステップに設定されている場合、`<backend>:<path>/<run id>/<file>/rg00000-00002.parquet` という形式で、実行後も保持されます。出力フォルダが設定されていない場合は、実行の作業エリアに保存されます。JSON Lines タスクの場合、`<file>.parquet` になります。各結果項目には `rows` フィールドがあります。

#### モデル

`model` は IDCP ストレージ内のフォルダを指定します。デフォルトでは `idfp://cold/models/topic-classifier-nourl`（バックエンド `cold`、フォルダ `models/topic-classifier-nourl`）です（**ストレージ → cold → フォルダ → models** で確認できます）。このフォルダには、Hugging Face が提供する形式でモデルを配置する必要があります：`config.json`、重みファイル、トークナイザーファイル（`tokenizer_config.json` など）、およびモデルのコード（`modeling.py`、`configuration.py`）。リリースには `models/topic-classifier-nourl` フォルダに含まれており、**ストレージ → cold → models → フォルダをアップロード** からアップロードできます。モデルとそのコードは常にこのフォルダから読み込まれ、インターネットからではなく、ワーカーがインターネット接続を必要としません。

各 GPU マシンが見つける順序は以下の通りです：

1. **Ray イメージに組み込まれたコピー**、`/opt/idcp-models/cold__models__topic-classifier-nourl/`（別のフォルダ：環境変数 `IDFP_MODELS_BUILT_IN`）。ストレージ内のフォルダと内容が同じ場合、またはストレージ内のフォルダが空または存在しない場合に使用されます。この場合、コピーは行われません。
2. **マシンのモデルキャッシュ**、`~/.cache/idfp/models/cold__models__topic-classifier-nourl-<code>`（Ray コンテナ内では `/home/ray/.cache/idfp/models/…`；別の場所：`IDFP_MODEL_CACHE`）。マシンで最初にモデルが必要なアクターがこのキャッシュにフォルダをコピーします（ログに記録されます）。そのマシンの他のアクターはこのコピーを待機し、同じコピーを使用します。`<code>` はストレージ内のファイルが変更されたときに変わり、次の実行では新しいファイルをコピーし、古いコピーを削除します。

ストレージ内にファイルが存在せず、組み込まれたコピーもない場合、ステップは *model …: その場所にファイルがありません* というエラーで失敗します。

#### GPU、CPUとバッチサイズ

- **GPUが必要です。** オペレータは常にRayがアクターに割り当てたGPUでモデルを実行します。CPUモードはなく、`device`パラメータもありません。
- **戦略 `ray_actors`**: 各アクターはトークナイザープロセスを開始し、モデルを一度ロードした後、タスクをタスクごとに処理します。**レプリカ** = 一度に動作するGPUの数（1つのアクターあたり1つのGPU）。
- **リソース**（オペレータのデフォルト値）: `num_gpus: 1, num_cpus: 16`。CPUはトークナイザープロセスのために使用され、`tok_workers × tok_threads` = 12スレッドがデフォルトで設定されています。それに加えて、アクター自身のスレッドも含まれます。`tok_workers`または`tok_threads`を変更する場合は、それらと合わせて`num_cpus`も変更してください。これにより、Rayがマシンのコア数を超えて作業を割り当てることを防ぎます。
- **バッチサイズ**（ステップ、**実行**タブ） = 1つのアクターが一度に受け取るタスク。それらはアクターのキューに入れられ、一緒に処理されるため、GPUはタスクからタスクへと忙しいまま維持されます。バッチ内のすべてのタスクが書き込まれるまで、アクターは新しいタスクを受け取りません。各トークナイザープロセスは一度に1つのタスクを処理するため、バッチサイズが`tok_workers`より小さい場合、一部のトークナイザープロセスが待機します。たとえば4つのプロセスと6つのタスクがある場合、2つのプロセスは何も処理しません。バッチサイズが`tok_workers`以上であれば、すべてのトークナイザープロセスが忙しい状態を維持できます。
- **ワーカーのメモリ:** それぞれの忙しいトークナイザープロセスは、タスクのテキスト（最大で`target_rows`のテキスト）を保持し、GPUに待機しているトークナイズされたバッチ（最大`prefetch`）も保持します。ワーカーがメモリ不足になった場合は、`target_rows`、`tok_workers`、または`prefetch`を減らしてください。
- **GPUメモリ:** バッチは最大`token_budget`トークンです。GPUがメモリ不足になった場合は、それを（または`max_bs`）減らしてください。

`log_every`秒ごと（30秒）に、ステップのログにプログラムのスループットが表示されます: `docs/s`、`tok/s`、`total_docs`、`tasks`、`pad_eff`（実際のトークン / パディングを含むトークン）、`prefetch`（待機中のバッチ数）および`gpu_busy`（ほぼ1に近い値はトークナイザープロセスが追いついていることを示し、明確に1未満の場合はGPUがトークナイザープロセスを待っていることを示します: `tok_workers`を多くする、バッチサイズを大きくする、または`max_len`を小さくする）。

#### ランのサイズを決定する方法

1. **タスク数をカウントする。** ファイルごとの総行数 ÷ `target_rows` で計算します。各ファイルが行を持っている場合、少なくとも1つのタスクが生成され、タスクは1つの行グループよりも小さくありません。例: 1,000,000 行の行グループを持つ40ファイルは400タスクを生成します。同じファイルを1つの行グループとして書いた場合は、40タスクが1,000,000 行ずつになります（小さなタスクには小さな行グループが必要です；`split_parquet` を参照してください）。
2. **GPUを選択する。** レプリカ数はクラスターの空いているGPUの数（空いているGPUが少ない場合は少ない数から始める）です。タスク数がレプリカ数 × バッチサイズよりも明らかに多い必要があります。そうしないと、最後の大きなバッチを処理している間にGPUが待機してしまうことがあります。
3. **バッチサイズを選択する**: 上記のように、少なくとも `tok_workers` (6) 以上にする必要があります。
4. **まず小さなランを試す。** `prefix` (または `include`) を1つまたは2つのファイルに指定し、ログの `docs/s` と `gpu_busy` を確認してください。総行数 ÷ (`docs/s` × GPU数) は、フルランの概算時間を示します。

#### テキスト列がないファイル

`topic_tasks` はフッターのみを読み込み、列を確認しません。そのため、`text_col` 列がないファイルは他のファイルと同様にタスクとして扱われます。`topic_classify` がこのようなタスクを読み込むと、トークナイザープロセスが *KeyError: text column 'text' not in [...]*（見つかった列）で停止し、そのタスクのアイテムが失敗します。他のタスクは継続して処理され、書き込まれます。再試行しても同じエラーが発生します。また、JSON Lines ファイルでどの行にもフィールドが存在しない場合、テキスト列が数値を保持している場合、または `include` にマッチするがParquetでもJSON Linesでもないファイル（JSON Linesとして読み込まれる）の場合でもタスクが失敗します（別のメッセージで）。

これを避けるには:

- **ファイルを選択する**: `topic_tasks` の `include` と `exclude` を使って、テキスト列を持つファイルのみをリストアップします（例: `include: ["web/**/*.parquet"]`, `exclude: ["**/stats/**"]`）。
- **列名を指定する**: ファイルが実際に持つ列（`content`, `body` など）を `text_col` に設定します。
- **列名が異なるファイル**には異なるステップが必要です: 2つの `topic_tasks` ステップがあり、それぞれ異なる `include` を使用し、それぞれに独自の `topic_classify` と `text_col` が続きます。
- **事前に確認する**: `list_files` → `file_info` を同じフォルダで実行すると、Parquet ファイルの各列が `table.schema` に表示されます（フッターのみから読み込まれます）。

#### 例: example-topic-classify

フロー **`example-topic-classify`** (**Flows** の下) は、`cold:/nemotron` 以下のすべての Parquet ファイルを分類し、トピックごとのドキュメント数をカウントします。GPU を搭載した Ray ワーカーが必要で、GPU イメージとモデルは `cold:/models/topic-classifier-nourl` にあります。

```
tasks       topic_tasks        cold:/nemotron, tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (ray_actors, 4 replicas), 4 tasks per call; output folder cold:tables/topics
   │
per_topic   aggregate_records  documents and average probability per topic
```

```yaml
params:
  backend: cold
  prefix: nemotron
  target_rows: 100000
  out_backend: cold
  out_folder: tables/topics
steps:
  tasks:
    operator: topic_tasks
    params:
      backend: ${params.backend}
      prefix: ${params.prefix}
      target_rows: ${params.target_rows}
      exclude: ["**/Nemotron-Code-Metadata/**"]   # no text column there
  topics:
    operator: topic_classify
    inputs: [tasks]
    strategy: ray_actors
    replicas: 4                       # one actor per GPU
    batch_size: 4                     # tasks per call
    resources: {num_gpus: 1, num_cpus: 16}
    params: {max_len: 512, keep_cols: id}
    output:
      backend: ${params.out_backend}
      path: ${params.out_folder}
  per_topic:
    operator: aggregate_records
    inputs: [topics]
    params:
      by: [topic]
      metrics: {docs: count, avg_prob: "avg:topic_prob"}
```

1. **`tasks`** は `cold:/nemotron` の下にあるすべての `*.parquet` ファイルをリストアップし、タスクごとに1項目を作成します。実行パラメータはフローのものです。事前設定 *benchmark: 12 files in cold:/nemotron-bench* は `prefix: nemotron-bench` と `out_folder: tables/topics-bench` を設定します。
2. **`topics`** は1つのGPUごとに1つのアクターを起動します。それぞれがモデルを1台のマシンごとにコピー（またはイメージ内のコピーを使用）し、6つのトークナイザープロセスを起動し、一度に4つのタスクを処理します。各タスクは `cold:tables/topics/<run id>/<file>/rgAAAAA-BBBBB.parquet` で、`id`、`row_idx`、`topic_id`、`topic`、`topic_prob`、`topic2_id` および `topic2_prob` を含みます。
3. **`per_topic`** はすべての結果ファイルを読み込み、各トピックに対して1行ずつ `docs`（ドキュメント数）と `avg_prob`（平均 `topic_prob`）を書き込みます。

テキストの隣にトピックを配置するには、結果ファイルとソースファイルを `row_idx` で結合します：ソースファイルの行 `row_idx`（0からカウント）。`keep_cols: id` を指定することで、`id` で結合することも可能です。

- **transformers 5:** モデルのコードは transformers 4 用に書かれています。プログラムは transformers 5 を拒否し、代わりに transformers 5 がロード時に空に残すモデルテーブル（ローティング位置テーブルと位置番号）を再構築します。これは transformers 4 がそれらを構築するのと同じ方法です。
- **必要なもの:** GPUイメージ `idcp-ray-gpu-ocrfix:1.3.1`（実行開始時に何もインストールされません。PyTorch、transformers、tokenizers および xformers が含まれています）。xformers がない場合でもステップは実行されますが、はるかに遅くなります。そのログには *xformers unpadding disabled* と警告が出ます。

### 例のフロー: example-gpu-text-models

```
list_files ─▶ text_classify ─▶ text_embed ─▶ semantic_dedup ─▶ filter_records
 (Nemotron     score: edu_score   embed: 384     dedup: 0.95,       keep: edu_score >=
  Parquet)     ray_actors × 4     ray_actors × 4  drop_vectors       params.min_score
               1 GPU each         1 GPU each      1 GPU
```

```yaml
steps:
  web_text:
    operator: list_files
    params: {backend: cold, prefix: nemotron, include: ["Nemotron-Pretraining-Dataset-sample/Nemotron-CC-*/*.parquet"]}
  score:
    operator: text_classify
    inputs: [web_text]
    strategy: ray_actors
    replicas: 4                 # how many GPUs work at once (fewer start if the cluster has fewer free)
    batch_size: 1               # one Parquet file per call
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/fineweb-edu-classifier", label_field: edu_label, score_field: edu_score}
  embed:
    operator: text_embed
    inputs: [score]
    strategy: ray_actors
    replicas: 4
    batch_size: 1
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/all-MiniLM-L6-v2"}
  dedup:
    operator: semantic_dedup
    inputs: [embed]
    params: {threshold: 0.95, drop_vectors: true}
  keep:
    operator: filter_records
    inputs: [dedup]
    params: {where: "edu_score >= ${params.min_score}"}
```

実行後の確認点: 実行ページでは、`score` と `embed` の各項目がどのワーカーで実行されたかを確認できます。項目フィールドには `device: cuda` が表示され、`dedup` のフィールドには `input_rows` と `duplicates` が表示されます。ダッシュボードの *Ray workers* では、モデルステップが実行されている間の各GPUの使用状況を確認できます。

## 例: pdf_tools と chunk_threshold

IDCP には、**カスタム**オペレータ（管理者が所有し、公式ではない）として **pdf_tools** と **chunk_threshold** という2つの例のパッケージがインストールされています。これらはスキャンされたPDFでの処理の形状を示しており、例のフロー `pdf-ocr` と `example-chunk-threshold` で使用されています。コピーしてアダプトするか、実際のエンジンに置き換えてください。

```
list_files ─▶ pdf_text ─▶ md_chunker ─▶ chunk_score ─┬─▶ chunk_threshold (group_by: doc)
 (PDFs)        (map)        (split)        (map)       └─▶ fix_ocr (when: score < lookup.threshold) ─▶ merge_text ─▶ publish_files
```

### pdf_tools: pdf_text, md_chunker, chunk_score, fix_ocr

One package, version 1.0.1, four operators:

| Operator | Shape | Reads → writes | Parameter | Default | Does |
|---|---|---|---|---|---|
| `pdf_text` | map | `file` → `.md` | `page_marker` | `true` | the PDF's text layer as Markdown, pages separated by a blank line; with `page_marker`, each page starts with `<!-- page N -->`. Reserves 1 CPU |
| `md_chunker` | split | `text` → child items | `max_chars` | `600` | cuts the text at blank lines into chunks of about `max_chars` characters; each chunk is a child item `{"text": …}` |
| `chunk_score` | map | `json` → `.json` | | | adds `score` (0 to 1) to each chunk; written with `process_batch` |
| `fix_ocr` | map | `json` → `.json` | `dictionary` | empty (extra words added to the 12 built-in ones) | corrects typical OCR errors in the chunk's text; adds `corrected: true` and `changes` (words changed) |

What they check and fix:

- **`chunk_score`** counts suspicious words: letters mixed with digits (`c0ntract`), more than 3 letters without a vowel, and `rn` that should be `m` (`payrnent`); also words broken by a hyphen at a line end. Each costs 0.25 plus its share of the chunk: one error already gives less than 0.75; a clean chunk scores 1.
- **`fix_ocr`** joins words broken by a hyphen at a line end, collapses double spaces, turns `0`, `1`, `5` inside words that also hold letters into `o`, `l`, `s`, and `rn` into `m` when that gives a built-in word (`payment`, `amount`, `summary`, `terms`, `time`, `name`, `number`, `statement`, `assessment`, `company`, `documents`, `comment`) or one of the extra words in `dictionary`.

Watch out:

- `pdf_text` reads only the text layer (with pypdf, part of the worker image). A scanned page that is only an image gives empty text: replace `process` with an OCR engine and give the step a GPU and the `ray_actors` strategy (see [Running on Ray](/docs/running-on-ray)).
- `md_chunker` never cuts inside a paragraph: a paragraph longer than `max_chars` becomes one long chunk.
- Each chunk carries its document's key as the field `doc` (and its position as `idx`), which is what `group_by: doc` and `merge_text` use.
- `fix_ocr` is a simple stand-in for an LLM corrector: `0` → `o` also changes codes such as `A10B`. Since version 1.0.1, `dictionary` lists extra words added to the built-in list (empty by default).

### chunk_threshold

チャンクスコアからの品質閾値: 上位Nスコアの平均値。(集約、`json`を読み込み、`.json`を書き込み)

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `field` | `score` | 各チャンクのスコアを保持しているフィールド |
| `top_n` | `2` | 平均する最高スコアの数 (0: すべて) |
| `factor` | `1.0` | 平均値をこの値で乗算 (例: 0.9: 最良のチャンクよりもやや下) |

このステップの **Group by** が `doc` に設定されている場合、ドキュメントごとに1つの閾値が提供され、設定されていない場合はすべてのチャンクに対して1つの閾値が提供されます。出力は `{"group": …, "threshold": 0.91, "top": [0.95, 0.87], "chunks": 14}` であり (`threshold` が `null` の場合はスコアを持つチャンクがありません)、スコアはアイテムのフィールドから読み込まれるため、スコアがフィールドである場合ファイルを開くことはありません。

- **例:** `pdf-ocr` において、ステップ `correct` (`fix_ocr`) は `when: score < lookup.threshold` で、`lookup` がこのステップを指す場合、各チャンクは自身のドキュメントの閾値と比較されます。
- **注意点:** これは単純な `process` 集約 (スライスなし) です: 1つのグループあたり数千のチャンクでも問題ありません。

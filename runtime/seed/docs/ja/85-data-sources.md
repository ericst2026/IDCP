# データソース
<!-- translation: source=b68f1f9dce117a6a machine -->

**データソース**は、**名前**で読み取るか書き込む外部システムです：データベース、データウェアハウス、検索インデックス、キュー、オブジェクトストレージ、ファイルサーバー、APIなどです。一度登録すれば（場所や認証情報）、`shop-pg`のように名前をつけておき、その後のフローでは単に `datasource: shop-pg` と指定するだけで済みます。パスワードはIDCPに保存され、標準のステップから構築されたフローでは表示されません（ステップに記述したコードはパスワードを読み込むことができます：詳しくは *Secrets* を参照してください）。

データソースは**外部**のシステムです。IDCP独自のファイル領域（クール、ウォーム、ホット）は、代わりに[ストレージバックエンド](/docs/storage)として扱われます。

## コネクター：接続可能なシステム

各システムには、それぞれのフォームを持つ**コネクター**があります。データソースを追加する際には、最初にギャラリーからコネクターを選択します（名前で検索：`postgres`、`kafka`、`s3`…、またはカテゴリで絞り込み）：

| カテゴリ | コネクター |
|---|---|
| **リレーショナルデータベース** | PostgreSQL、MySQL、MariaDB、Microsoft SQL Server、Oracle Database、SQLite、CockroachDB、その他のSQLデータベース（SQLAlchemy URL） |
| **分析とデータウェアハウス** | ClickHouse、DuckDB、Trino / Presto |
| **NoSQLとキーバリュー** | MongoDB、Apache Cassandra / ScyllaDB、Amazon DynamoDB、Neo4j、Redis / Valkey |
| **検索** | Elasticsearch、OpenSearch、Apache Solr |
| **ベクターデータベース** | Chroma、Milvus / Zilliz Cloud、Qdrant、Weaviate |
| **ファイルとオブジェクトストレージ** | Amazon S3 / S3互換、Google Cloud Storage、Azure Blob Storage / ADLS Gen2、SFTP / SSH、FTP / FTPS、Windows共有（SMB / CIFS）、WebDAV、HDFS（WebHDFS / HttpFS）、マウントされたフォルダ、Webフォルダ（HTTP/HTTPS） |
| **データセットとラックハウス** | Apache Iceberg、Delta Lake、Hugging Face Hub（データセットとモデル） |
| **データハブとカタログ** | CKANオープンデータポータル、Data Package（datahub.io、Frictionless）、DataHub（メタデータカタログ） |
| **ストリームとキュー** | Apache Kafka、RabbitMQ、Amazon SQS、MQTT |
| **APIとSaaS** | REST / JSON API、GraphQL API、メール（IMAP） |

何かに該当しない？ *その他のSQLデータベース（SQLAlchemy URL）* と *REST / JSON API* は、ほとんどの他のシステムをカバーします。

一部のクラウドサービス（Snowflake、BigQuery、Databricks、Redshift、Salesforce、Google Sheets、Pinecone）のコネクターは、実際のアカウントでテストされるまで表示されません。サーバー設定 `IDFP_UNTESTED_CONNECTORS=1` を有効にすると表示されます。**ドライバが不足している**と表示されたカードは、このサーバーにインストールされていないPythonパッケージが必要です。管理者がAPIとRayイメージにそれを追加するまで使用できません。

**コネクターが行えること**。各カードのタグがそれを示しています：

| タグ | 意味 | 使用されるステップ |
|---|---|---|
| **rows** | 行としてページ単位で並列に読み取れる | `datasource_read` |
| **rows (snapshot)** | 行をページ単位で読み取り、実行中に保存（キュー、一部のAPIやストレージ） | `datasource_read` |
| **write** | 行を書き込める | `datasource_write` |
| **files** | ファイルが保持され、一覧表示および読み取れる | `datasource_files` |
| **upload** | ファイルを挿入できる | `datasource_upload` および Explore での **Upload** |
| **incremental** | 前回の実行以降に追加されたデータのみを読み取れる | `datasource_read` と `watermark_field` または `incremental` を使用 |

For example PostgreSQL: rows, write, incremental. S3: rows (its CSV, Parquet, JSON files read as tables), write, files,
upload. Kafka: rows, write, incremental. A web folder (HTTP): rows and files, but no upload.

## Adding a data source

Admins only: **Data sources → Add data source**, pick the connector, fill in the form, **Test connection**, **Save**.

**General** (every connector):

| Field | Meaning |
|---|---|
| **Name** | how flows refer to it (`shop-pg`). Any language, at most 200 characters, no `/`. It cannot be changed later |
| **Description** | what it is and who to ask: shown under the name in the list |

Then the connector's own fields, grouped in sections. Required fields have a `*`; a grey value in an empty field is its
default, used when you leave it empty.

| Section | Typical fields |
|---|---|
| **Connection** | host and port (PostgreSQL: port 5432), database, bucket and folder (S3), base folder (SFTP), base URL (APIs), bootstrap servers (Kafka) |
| **Authentication** | user name and password, an API key or token, a private key or CA certificate file; often a *Sign in with* or *Authentication* choice that shows only the fields it needs |
| **Paging** (APIs) | where the rows are in the response, how pages are requested, the watermark parameter |
| **Options** (folded) | extra connection parameters, timeouts, TLS checks, **Connection pool size (per worker process)** and **Who may use it in flows** |

**Fields or connection string.** Databases offer two ways to fill in the connection: **Fields** (host, port, user…) or
**Connection string** (one line, for example `postgresql://user:password@host:5432/db`, with an example shown). In
connection-string mode the host, port, user and password fields are not used. **Fill the fields from this string**
copies the string's parts into the fields.

**Files in a form.** Private keys and certificates (SFTP, Kafka, Elasticsearch…) can be picked as a file or pasted as
text.

**Connection pool size (per worker process)** (Options; 8 by default): how many connections each worker process may keep open to the
system (SQL databases and MongoDB use it; other connectors ignore it). SQL databases may open up to **2 more** for a
moment while all of them are busy (so a pool size of 1 can mean 3 connections). Several workers run at once, so the
system can see several times this number. Lower it for a small database that runs out of connections.

**Who may use it in flows** (Options; *Everyone who runs flows* by default): choose *Only runs started by an admin*
for a data source whose password engineers must not be able to read (see *Secrets* below). Runs that name it are then
refused when someone else starts them, and so are schedules and sensors of a flow version someone else published.

**Example: a PostgreSQL data source**

| Field | Value |
|---|---|
| Name | `shop-pg` |
| Description | `Shop orders and customers. Read-only user. Ask jsmith.` |
| Host / Port / Database | `db.example.com` / `5432` / `shop` |
| User name / Password | `idcp_reader` / `••••` |
| Options → Extra connection parameters | `sslmode=require` |

**アクセス可能な場所。** **Test**、**Browse**、**Explore** およびアップロードは **API ホスト** で実行され、**Runs** は **Ray ワーカー** で実行されます。システムは両方からアクセス可能でなければなりません（ネットワーク、ファイアウォール、DNS）。

## 接続テスト

- フォーム内では、**Test connection** は設定を保存する前に、入力した設定を試してみます。接続が成功した場合は *up* と接続にかかった時間（およびコネクタが見つけた情報、例えばエントリの数など）を表示し、失敗した場合は *down* とエラーを表示します。**Browse** はフォーム内で接続が見ることができる内容を一覧表示します。テストは何かを変更しません：存在しない SQLite または DuckDB ファイルは *down*（「データベースファイルが見つからない」）と表示され、作成されません。応答がないサーバーは **Connect timeout**（オプション）の後に *down* と表示されます。他の種類のデータベース用の接続文字列はフォームの例で拒否されます。
- リストでは、**Test** アイコンを使用して保存されたデータソースをテストできます（誰でも可能です）。ページを開くと、すべてのデータソースがバックグラウンドで4つずつテストされ、**Status** カラムには *up*（遅延を含む）、*down*（エラーを含む）または *not tested*（テストされていない）が表示され、テストがいつ行われたかも表示されます。
- 60秒以内に応答がないテストは *down* とみなされます。
- 複数の行を選択して **Test**（または管理者の場合、**Delete**）をまとめて実行できます。リストをカテゴリ、コネクタ、またはステータスでフィルタリングできます。

## 探索: ブラウズとプレビュー

**Explore** アイコンは、データソースをエクスプローラーで開きますが、何も書き込みません。

**ブラウズ**（左）は、システムが保持しているものを一覧表示します：データベースとテーブル、コレクション、インデックス、トピック、フォルダとファイル。
名前をクリックするとその中に移動し、*(上)* またはパスの一部をクリックすると戻ります。長いリストはフィルタリングできます。**プレビュー**は項目をプレビューします。ファイルには**ダウンロード**ボタンがあり（ダウンロードは監査ログに`datasource.download`として記録されます）、ブラウズできないコネクター（APIなど）はその旨を伝えます：代わりに右側にターゲットを入力します。

**プレビュー**（右）:

1. **ターゲット**を入力します。そのラベルはこのコネクターにおける意味を示します：*テーブル*、*コレクション*、*インデックス（またはパターン）*、*トピック*、*フォルダまたはファイル*、*エンドポイントパス*など。
2. オプションで、コネクターの言語（SQL `SELECT …`、MongoDB フィルタのような `{"status": "paid"}`、Elasticsearch Query DSL、API クエリパラメータなど）での**クエリ**を入力します。
3. **プレビュー**は**最初の50行**（最大14列）を表示します。プレビューは常にそれ以上読みません。フローはページ単位で行をすべて読みます。ファイルソースではファイル（最大2,000件、サイズ、タイプフィルタ、ダウンロード）を表示し、ファイルがテーブル（CSV、Parquetなど）である場合は最初の行を表示します。

読み取りがメッセージを**消費**するキュー（SQS、RabbitMQ、MQTTなど）では、プレビューでみせるのは数値のみで、探索によってメッセージは読み取り者から奪われません。

**フローに使用する**（下部）は、プレビューした内容をコピーして使えるYAMLステップを提供します。
**データセットに追加**は、プレビューしたターゲットを[カタログ](/docs/datasets)に追加します。

フローを書く前に、**正しい`target`**を見つけるためにExploreを使用してください：システムが表示する名前と完全に一致する必要があります。

## テーブル: スキャンが見つけるもの

行の**テーブル**アイコン（またはエクスプローラーの**テーブル**タブ）は、データソースの最後の**スキャン**で見つかったもの、その列、データベースコメント、推定サイズを表示します：

- データベース内のテーブルとビュー、およびラックハウステーブル（Delta、Iceberg）；
- MongoDBやベクターデータベース内のコレクション；
- グラフデータベース（Neo4j）内のノードラベルとリレーションシップタイプ；
- ファイルデータソース内のフォルダ。

1つをクリックすると、その列、キー、インデックスを確認できます。列の隣にある小さなラベルは、その列の種類以外にも何であるかを示します：**キー**、**パーティションキー**、**クラスタリングキー**または**ソートキー**（テーブルのキー）、**パーティション列**（ラックハウステーブルはこれを基に分割されます）、**ベクター**、**ユニーク**、**インデックス**、**静的**。スキャンで見つかったテーブルはまだデータセットではありません：**データセットとして追加**することでデータセットになります（[データセット](/docs/datasets)の「見つかったテーブル」を参照）。

**スキャンが読み取る内容。** これは構造のみです：名前、列、型、キー、コメント、データベースが推定するサイズ。MongoDBでは、100ドキュメントのサンプルからフィールドを推測します。ファイルでは、フォルダごとに1つのサンプルファイルの列を読み込みます（Parquet: フッター、CSVおよびJSON Lines: 最初の64 KB）。行は読みませんし、パスワードやキーは保存しません。スキャンは5,000テーブルまたは15分後に停止します（管理者は**管理 → 設定 → 検索 → テーブルのスキャン**でこの2つを変更できます）。そのページでは、いくつかのテーブルが見つからない可能性があると表示されます。

**スキャンが除外する内容。** システムテーブルやスキーマ（`pg_catalog`、`information_schema`、`system.*`コレクションなど）は常に除外され、隠しフォルダも除外されます。テーブルを持たないコネクター（API、キューなど）はスキャンされません。

**スキャンの実行タイミング。**

- データソースが追加または保存された直後；
- スケジュールに基づいて：すべてのデータソースとストレージバックエンドに共通のスケジュールで、管理者が**管理 → 設定 → 検索 → テーブルのスキャン**で設定します（デフォルトでは毎夜03:00）。データソースごとに独自のスケジュールを持つこともできます（以下で説明する**スキャン設定**を参照）；
- 有人が**今すぐスキャン**をクリックしたとき（エンジニアと管理者のみがデータソースを使用できる）。

スキャンはバックグラウンドで実行されます：タブに*スキャン中…*と表示され、完了すると、どれくらい時間がかかったか、見つかった内容、および問題があれば表示されます。また、次のスケジュールスキャンの実行時刻も表示されます。スキャンが失敗した場合、エラーがその場で表示されます。

**スキャン設定**（リストの上に開きます；誰もが見ることができ、管理者は**変更**をクリックして変更できます）：

| 設定 | 意味 |
|---|---|
| **スケジュールでスキャン** | このデータソースのスケジュールスキャンをオフにします |
| **独自のスケジュール** | オフ（通常）：**管理 → 設定 → 検索**から設定されたプラットフォームのスケジュール、その隣に表示されます。オン：このデータソースの独自スケジュール（cron形式、他のスケジュールと同様） |
| **これらのみ** | スキャンする対象のパターン、1行ごとに、たとえば`public.*`や`sales_*`。空欄：すべて |
| **除外する** | スキャンしない対象のパターン、たとえば`tmp_*`。除外されたものは、即座に**テーブル**タブから、検索からも削除されます |
| **フォルダレベル** | ファイルデータソース：何階層のフォルダが見つかったフォルダとして扱われるか（1〜5、デフォルトは2）。深いフォルダは親フォルダにカウントされます |

パターンでは、`*` は任意の文字列を、`?` は1文字を表します。パターンはテーブル名や `schema.table`（グラフの関係性：その名前、例えば `PLACED`）にマッチします。

## ファイルデータソースへのファイルのアップロード

エンジニアと管理者は、コンピュータからファイルをデータソースにアップロードできます。ファイルを受け取ることができるデータソースには、S3、Google Cloud Storage、Azure Blob、SFTP、FTP、SMB、WebDAV、HDFS、マウントされたフォルダ（Webフォルダ、Hugging Face、またはデータハブではない）があります。

1. **Explore** を開き、左側のリストにあるフォルダに移動します。
2. **ファイルのアップロード**、**フォルダのアップロード**（サブフォルダは保持されます）、またはリストにファイルまたはフォルダをドロップします。

これはストレージへのアップロードと同様に動作します：進行状況バー、同じ名前のファイルを上書きする前に表示される確認ダイアログ、同じサイズ制限（**Admin → Settings → Runs & storage → Upload limit**）、および監査ログのエントリ（`datasource.upload`）。ファイルはIDCPによって保持されず、システムに直接送られます。その後、フローが `datasource_files` を使ってそれらを読み込みます。

## セキュリティ情報（Secrets）

パスワード、キー、トークン、プライベートキー、接続文字列は **セキュリティ情報（Secrets）** です：

- これらはブラウザに送信されることはありません：フォームでは `••••` が表示されます。保存された値を保持するにはそのままにしておくか、新しい値を入力してください。**接続テスト** では、隠されたセキュリティ情報は保存された値を使用します；
- 管理者は **Show** を押してこれらを確認できます：すべての確認は監査ログ（`datasource.reveal`）に記録されます；
- サーバーにマスターキー（`IDFP_SECRET_KEY`）がある場合、セキュリティ情報は暗号化して保存されます：[Settings → Stored secrets](/docs/settings#stored-secrets-the-master-key) を参照してください；
- ランのワーカーは、ランが実行されている間のみ、そのランが参照するデータソースの設定（セキュリティ情報も含む）を受け取ります。データソースの名前としてフローで指定されたデータソースの設定のみが送信されます：ステップの `datasource`（また、ランパラメータから来たものも含む、例えば `${params.source}`）と、各ステップの `uses` リスト。

**ステップ内のコードが見ることができる情報。** ワーカーは接続するためにパスワードが必要であり、あなたのコード（インラインステップまたは独自のオペレータ）はワーカー内で実行されます。そのため、そのコードは `ctx.datasource` を使用しなくても、ランが受け取ったすべてのデータソースの設定（パスワードを含む）を読み込むことができます。したがって、フローで名前を指定したデータソースのパスワードを読み込むことができるユーザーは、フローを実行できるユーザーです。エンジニアがパスワードを取得しないようにするには、データソースの **フローで誰が使用できるか**（オプション）を *管理者のみが開始したラン* に設定してください：エンジニアがランを開始したときにそのデータソースを参照するランは拒否されます。

フローが必要とする権限のみを持つアカウントを使用することをお勧めします（たとえば、読み取り専用ユーザーを使用して読み込むだけのソースの場合）。

## データソースを使用できるユーザー

| アクション | 使用できるユーザー |
|---|---|
| リストを確認、**テスト**、**探査**、ファイルのプレビュー、ダウンロード、**使用している** | すべてのユーザー |
| ファイルのアップロード | エンジニアと管理者 |
| **テーブル**の確認（スキャンで見つかった） | すべてのユーザー |
| **スキャンを実行**、**データセットとして追加** | フローで使用する可能性のあるユーザー（エンジニアと管理者） |
| **スキャン設定**の変更 | 管理者 |
| **シークレット**の追加、編集、削除、**表示** | 管理者 |
| フローで使用 | フローを実行するユーザー、または管理者のみ（**フローで使用可能**、オプション） |

プロジェクトやチームごとの制限はありません：すべての登録済みデータソースは、管理者によって開始されたフローを除き、すべてのフローで使用できます。

**使用している**（各行のアイコン）は、そのデータソースを使用しているフローをリストしています。フローによって使用されているデータソース（公開バージョンまたは作業コピー）は削除できません：まずそのフローを変更してください。削除ダイアログには、ダウンストリームの情報も表示されます（[データセット](/docs/datasets)の *影響* を参照）。

## フローでデータソースを使用する

4つの標準オペレータはすべてのデータソースで動作します。コネクターが `target` が何を意味するかを決定します。詳細とすべてのパラメータについては、[標準オペレータ](/docs/standard-operators) を参照してください。

| ステップ | 行う動作 | 主なパラメータ |
|---|---|---|
| `datasource_read`（ソース） | `page_size` 行ごとに1項目ずつ行を読み込み（デフォルトは1000行） | `datasource`、`target`、`query`、`filter`、`columns`、`watermark_field` |
| `datasource_write`（シンク） | 各入力項目の行を書き込み、`key` が設定されている場合はアップサート、それ以外は挿入 | `datasource`、`target`、`key`、`mode` |
| `datasource_files`（ソース） | フォルダー内のすべてのファイル（任意の深さ）ごとに1項目 | `datasource`、`path`、`include`、`exclude` |
| `datasource_upload`（シンク） | 各項目のファイルをフォルダーにコピー | `datasource`、`path`（デフォルトは `published`）、`run_folder` |

```yaml
steps:
  read:
    operator: datasource_read
    params: { datasource: shop-pg, target: orders, filter: "status = 'paid'", page_size: 1000 }
  clean:
    inputs: [read]
    operator: filter_records
    params: { ... }
  write:
    inputs: [clean]
    operator: datasource_write
    params: { datasource: warehouse-pg, target: paid_orders, key: [order_id] }
```

**自身のコード内で。** オペレータまたはインラインステップは、`ctx.datasource(name)` を使ってデータソースを開くことができます。ステップは、エディタで *入力 → このステップのコードが開くデータソース* で宣言しなければなりません（`uses` リストに記載する必要があります）；そうでない場合、呼び出しは拒否されます。ステップの独自の `datasource` パラメータは宣言されたものとみなされます。ランは、フローで名前が付けられたデータソースのみを受け取ります：別のフローがデータソースからデータを読み取った（例えば `asset_items` を通じて）ステップがそのデータソースを読み取る場合、そのステップの `uses` にもそのデータソースを記載しなければなりません。そうでない場合、*データソース … はこのランに利用できません* というエラーが発生します。

```yaml
  join:
    inputs: [read]
    uses: [crm-mongo]
    code: { source: "..." }   # ctx.datasource("crm-mongo").partitions(...), .read(...), .write(...)
```

See [オペレータの作成](/docs/writing-operators). Note that data read or written this way does not appear in the
データカタログのデータセットと血縁関係に表示されます。

## みるだけ新しいデータを読み込む（ウォーターマーク）

毎夜実行されるフローは、毎回テーブル全体を読み込む必要はありません。2つの方法があります：

- **`watermark_field`** (データベース、MongoDB、検索インデックス、ラックハウステーブル、API): 行が追加または変更されるたびに値が増加する列、例えば `updated_at`。公開されたバージョンの成功した実行後、IDCPはフローごとステップごとに**読み取った最大値**を記憶します。次の実行では、その値よりも上の行のみを読み込みます。
- **`incremental: true`** (Kafka、メールやそのような列を持たない他のソース): 次の実行は、最後のオフセットまたはメッセージから続きます。

**例:** `target: orders`, `watermark_field: updated_at`。月曜日の実行ではすべての行を読み込み、`2026-03-02T23:58:10`を記憶します。火曜日の実行では、その日時以降の`updated_at`を持つ注文のみを読み込みます。

知っておくとよいこと：

- ウォーターマークは、**実行が成功したときだけ**移動します。失敗した実行（品質チェックで失敗した場合も含む）は、ウォーターマークの位置を維持し、次の実行では同じ行を再度読み込みます。**公開されたバージョンの成功した実行**のみがウォーターマークを移動させます：ワークコピーのテスト実行やサンプルでの実行はウォーターマークの位置を維持します。
- データベース、MongoDB、検索インデックス、ラックハウステーブルでは、「厳密に大きい」比較を行います。記憶された値と完全に同じ`updated_at`を持つ後で作成された行は読み込まれません。正確なタイムスタンプを使用してください。REST APIの場合、値はデータソースの**ウォーターマークパラメータ**（ページングセクションで指定された）というクエリパラメータに送信され、APIがどのデータを返すかを決定します。
- 変更された行は、ウォーターマーク列を更新しないと変更は見えません。削除された行は決して見えません。
- **フルリフレッシュ:** このステップから再計算する実行（実行ダイアログ、または実行ページの**再実行**）はウォーターマークを無視し、最初からすべての行を再読み込みします。公開されたバージョンの成功したフルリフレッシュはウォーターマークを読み取った最大値に保つため、次の実行は再びインクリメンタルになります。
- *行数の大幅な減少*の品質チェックはインクリメンタル読み込みには適していません：その数値は自然に上下します。

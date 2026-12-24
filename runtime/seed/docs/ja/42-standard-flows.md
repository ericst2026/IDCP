# 標準フロー
<!-- translation: source=a30c6e924ca4e02b machine -->

IDCP は、いくつかの既製のフローをインストールしています。これらは **Flows** の下で見つかります。これらは IDCP のインストール時に作成される管理者アカウントに所属しています。それぞれは小さく、1つまたは2つのアイデアを示しています：ファイルを読み込む方法、データベースから新しい行のみを読み込む方法、2つのテーブルを結合する方法、GPU上でモデルを実行する方法などです。これらを研究することで、自分自身のフローを構築する方法を学ぶことができます。

フローから学ぶ方法：

1. **開く** (Flows の下にある名前をクリック)。キャンバスにはステップがボックスと矢印として表示されます。ボックスをクリックすると、右側にそのステップの設定が表示されます：そのステップが実行するオペレータ（コード）、入力、パラメータ、および実行方法。キャンバスの空いている場所をクリックすると、**フロー設定**が表示されます：実行パラメータ、トリガー、およびフローの **Docs** リンク。
2. **YAML を読む**。ビューを **YAML** に切り替え（または **分割** して両方を表示）します。これはテキストとしての同じフローであり、すべての設定を一度に確認する最も速い方法です。[Building flows](/docs/building-flows#yaml) を参照してください。
3. **実行** し、実行ページを開きます。実行のグラフ上のステップをクリックしてその項目を確認し、項目をクリックして結果をプレビューします。[Runs](/docs/runs#the-run-page) を参照してください。
4. **コピー** して変更します。このページの最後に「これらのフローから自分のフローを作成する方法」を参照してください。

誰が何ができるか：インストール済みのフローは管理者のフローです。あなたが管理者でない場合、**読み取り専用**で開かれます：すべての設定を見ることはできますが、変更したり実行したりすることはできません。**保存して自分のコピーにする**（ツールバーにある；エンジニア向け）ことで、同じステップ、実行パラメータ、エクスポートを含む自分のフローを作成し、所有者になります。その後、自分のコピーを自由に変更および実行できます。管理者はインストール済みのフローを直接実行できます。[Owner and co-editors](/docs/building-flows#owner-and-co-editors) を参照してください。

**サンプルデータ。** 多くのフローは IDCP がインストール時に提供するデータを使用します：

- **サンプル PDF** は冷蔵ストレージに保存され、`scans/` フォルダ（ネストされたフォルダ内）にあり、`cold:scans/` として記述されます。
- **デモ MongoDB データベース** は **データソース** の下で登録されています：`demo-mongo`（コレクション `orders`：`order_id`、`customer`、`amount` および `updated_at` を含む注文行）、`crm-mongo`（コレクション `customers`：4つのサンプル顧客 `acme`、`globex`、`initech` および `umbrella`、名前、業界、セグメント、割引を含む）、`warehouse-mongo`（空の場所で結合結果を書くためのもの）。
- **例のテーブル** は `cold:tables/` にあり（Parquet および ORC ファイル）、データセットとして表示されます。

一部のフローはそれ以上が必要です。テキストフローは `cold:nemotron/` にある **Nemotron サンプル**（ウェブテキストおよびチャットデータの Parquet ファイル）を読み込みますが、これはインストールに含まれていないため、管理者がその場所にコピーします。GPU フローは GPU Ray ワーカーと `cold:models/` にあるモデルフォルダが必要です。NeMo Curator フローは `curator_text` オペレータが必要で、管理者は **Operators → Import NeMo Curator** でインポートします。各セクションの下には、そのフローが何を必要とするかが記述されています。

初心者向けの良い順序：`example-files-to-hot`、`example-db-to-db`、`inline-pdf-report`、`example-fan-in`、`pdf-ocr` と `doc-stats`、そして自分の仕事に合ったものから順に進めます。

## 哪個流程展示什麼

| 流程 | 它做什麼 | 從中可以學習什麼 |
|---|---|---|
| **文件和PDF** | | |
| [example-files-to-hot](#example-files-to-hot) | 描述每個樣本PDF並發布描述 | 來源、映射步驟和接收器：最簡單的完整流程 |
| [example-fan-in](#example-fan-in) | 三個步驟處理相同的PDF，一個步驟結合其結果 | 被項目鍵（join模式 **zip**）連接的多個輸入 |
| [inline-pdf-report](#inline-pdf-report) | PDF → 頁面 → 字 → 每個文件 → 一個報告 | 每個步驟的形狀，以內聯Python寫成 |
| [example-chunk-threshold](#example-chunk-threshold) | PDF → 分塊 → 分數 → 每個文件一個閾值 | 帶有 **Group by** 的聚合步驟 |
| [pdf-ocr](#pdf-ocr) | PDF → 文字 → 分塊 → 修復弱分塊 → 文件再次 | 條件、查找、鄰近上下文、合併、導出 |
| **鏈接流程** | | |
| [doc-stats](#doc-stats) | 計算每個文件的詞、行和字符數 `pdf-ocr` 發布的 | 讀取已導出數據集；自行啟動（感測器） |
| [example-asset-to-hot](#example-asset-to-hot) | 將 `pdf-ocr` 發布的文件複製到熱存儲 | `asset_items` + `publish_files` |
| **資料庫和增量讀取** | | |
| [example-db-to-db](#example-db-to-db) | 讀取訂單，保留大的，寫入另一個集合 | 讀取和寫入資料庫；根據鍵進行 upsert |
| [example-incremental-read](#example-incremental-read) | 複製訂單，之後僅複製新或更改的 | `watermark_field`：僅讀取新內容 |
| [orders-enrich](#orders-enrich) | 為新訂單添加總金額（含稅） | 資料庫行上的內聯Python；一個運行參數 |
| **合併** | | |
| [example-lookup-join](#example-lookup-join) | 添加每個訂單的客戶詳細資訊，而無需編碼 | 使用查找（匹配所有）的 `join_records` |
| [example-join-databases](#example-join-databases) | 合併兩個資料庫，更新欄位，寫入第三個和Parquet | 代碼中的合併；一個步驟輸出兩個結果 |
| **Web API** | | |
| [example-http-request](#example-http-request) | 為每個客戶呼叫兩個Web API，生成一個CSV表格 | `http_request`：URL來自項目欄位，主體模板，速率限制 |
| **Parquet和大表** | | |
| [example-parquet-slices](#example-parquet-slices) | 在不複製的情況下切分大Parquet文件，並過濾每個文件 | 在巨大文件上進行並行工作 |
| [example-split-parquet](#example-split-parquet) | 將Parquet表重寫為選擇大小的片段，供後續使用 | `parquet_plan` + `split_parquet`；一個輸出資料夾 |
| **品質檢查和訓練數據集** | | |
| [example-training-dataset](#example-training-dataset) | 從網頁文本和聊天數據建立兩個訓練數據集 | 品質檢查；帶版本的已導出數據集 |
| **NeMo Curator** | | |
| [example-curator-review](#example-curator-review) | 使用17個過濾器評分網頁文本，不刪除任何內容，顯示保留和拒絕的行 | 在刪除數據前調整過濾器限制 |
| [example-curator-paragraphs](#example-curator-paragraphs) | 按段落清理文件 | 分割、過濾並重新合併；精確去重 |
| **GPU和模型** | | |
| [example-gpu-check](#example-gpu-check) | 報告每個工作節點獲得的機器和GPU | GPU資源；`ray_actors` |
| [example-gpu-text-models](#example-gpu-text-models) | 在網頁文本上進行品質評分、嵌入和近似重複刪除 | 在GPU上使用模型操作 |
| [example-topic-classify](#example-topic-classify) | 為網頁文本的每一行分配一個主題，然後計算每個主題的文件數 | 一個大型GPU任務，帶有輸出資料夾 |
| **測試和輔助流程** | | |
| [example-make-test-parquet](#example-make-test-parquet) | 寫入大型Parquet測試文件 | 為Parquet示例製造測試數據 |
| [nemotron-dag-test](#nemotron-dag-test) | Nemotron文件 → 文件詳情、MongoDB和Markdown文件 | 一個步驟輸出三個的測試 |
| [nemotron-math-test](#nemotron-math-test) | 篩選並計算Nemotron數學樣本 | 一個短小的篩選 + 聚合測試 |
| [pdf-ocr-loadtest](#pdf-ocr-loadtest) | 對300個生成的PDF執行 `pdf-ocr` | 一個負載測試 |

## ファイルとPDF

これらのフローは、`cold:scans/`内のサンプルPDFを読み込みます。それ以外のものが必要ありません。

### example-files-to-hot: ファイルの記述と結果の公開

**何をするか。** `cold:scans/`内のすべてのPDFを一覧表示し、それぞれのPDF（名前、サイズ、ハッシュ値など）を記述し、その記述をホットストレージにコピーします。

**ステップ:**

- `pdfs` → `list_files`（バックエンド `cold`、プレフィックス `scans`、インクルード `**/*.pdf`）：1つのPDFごとに1項目
- `info` → `file_info`：1つのPDFごとに1つのJSON記述
- `publish` → `publish_files`（バックエンド `hot`、パス `examples/pdf-info`）

**変更可能なパラメータ:** フローレベルではありません。`pdfs`の`prefix`や`include`を別のものに変更してみてください。

**確認すべき点:** `hot:examples/pdf-info/<run id>/`内のファイル：1つのPDFごとに1つのJSON、PDFのフォルダ構造と同じ構造で配置されています。実行ページでは、各項目の**Key**は`.pdf`を除いたPDFのパスになります。以降のステップではこのKeyを保持します。

**学ぶべき点:** すべてのフローはこのパターンを持っています。**ソース**は項目を作成し、**マップ**ステップは各項目に対して処理を行い、**シンク**は実行の外に結果を書き込みます。`publish_files`は各実行ごとに新しいフォルダに書き込みますので、以前の結果は上書きされることはありません。

詳しくは、[Files: list_files, publish_files, stage](/docs/standard-operators#files-list_files)、[file_info](/docs/operators-explained#file_info)をご覧ください。

### example-fan-in: three steps on the same items, one result

**What it does.** Three steps work on the same PDFs at the same time: one describes the file, one extracts the text, one counts the pages. A fourth step takes all three results for the same PDF and makes one small record: file, size, hash, pages, words and first line.

**Steps:**

- `pdfs` → `list_files` (PDFs in `cold:scans/`)
- `info` → `file_info`, `text` → `pdf_text`, `pages` → inline code (page count with pypdf): all three read `pdfs`
- `combine` → inline code with inputs `info`, `text` and `pages`, join mode `zip`
- `publish` → `publish_files` (hot, `examples/fan-in`)

**Parameters to change:** none.

**What to look at:** one item of `combine`, and its preview. Open the code of `combine`: it receives a dict `{"info": …, "text": …, "pages": …}`, one entry per input step.

**What to learn:** with **zip**, a step with several inputs gets, for each item key, the results of all its inputs together. It only works when all inputs make the same keys (here they do: all start from `pdfs`). The opposite, one step feeding several, is `nemotron-dag-test`.

More: [Join mode](/docs/building-flows#join-mode).

### inline-pdf-report: すべての形状、インラインPythonで

**何をするか。** すべてのサンプルPDFについてレポートを作成します：ドキュメントごとのページ、単語、文字数、合計、および最も長いドキュメント。オペレータは一切使用しません：すべてのステップは**インラインロジック**で、フロー内にPythonが埋め込まれています。

**ステップ:**

- `pdfs` → インライン**ソース**: 冷蔵ストレージのフォルダ内のPDFごとに1項目（ステップパラメータ`prefix`、デフォルト`scans`）
- `pages` → インライン**スプリット**: 1ページごとに子項目を生成し、そのテキストを含む
- `words` → インライン**マップ**: 1ページの単語と文字
- `document` → インライン**マージ**（`pages`の子項目をマージ）：1ドキュメントごとに1結果
- `report` → インライン**アグリゲート**: すべてのドキュメントに関する1つのレポート
- `save` → インライン**シンク**: レポートを`hot:reports/inline-pdf-report/<run id>.json`に書き込む（ステップパラメータ`folder`）

**変更すべきパラメータ:** `pdfs`の`prefix`と`save`の`folder`（ステップパラメータ、実行パラメータではありません）。

**確認すべき点:** 実行のグラフにおける各ステップのアイテム数：少数のPDF、多数のページ、その後少数のドキュメントと1つのレポート。そしてホットストレージ内のレポートファイル。

**学ぶべき点:** 六つの**形状**（ソース、マップ、スプリット、マージ、アグリゲート、シンク）とそれぞれの小さなPythonクラス。各ステップのコードは短く、形状の表の隣に読みます。インラインステップが他のフローでも役立つ場合は、オペレータに変換してください。

詳しくは: [ステップパネル](/docs/building-flows#the-step-panel)（形状）、[インラインロジック](/docs/building-flows#inline-logic)、[子項目をマージする](/docs/building-flows#merge-the-children-of)、[オペレータの作成](/docs/writing-operators)。

### example-chunk-threshold: 1つの結果ごとにグループ

**何をするか。** このオペレータは、各PDFのテキストをチャンクに分割し、各チャンクのテキスト品質をスコア付け、各ドキュメントごとに1つの品質閾値を計算します。これは、そのドキュメントの2番目に良いチャンクスコアの平均値です。

**ステップ:** `pdfs` (`list_files`) → `text` (`pdf_text`) → `chunk` (`md_chunker`) → `score` (`chunk_score`) → `threshold` (`chunk_threshold`, **Group by** `doc`, `top_n: 2`).

**変更可能なパラメータ:** `threshold` の `top_n`。`pdf-ocr` と同様に、`factor`（例: `0.9`）も試してみてください。

**確認すべき項目:** `threshold` の項目。各ドキュメントごとに1つずつあり、`threshold`、`top` スコア、および `chunks` の数が含まれます。

**学ぶべき点:** **aggregate** ステップは、多くの項目を1つの結果にまとめます。**Group by** を使わなければ、すべてのチャンクに対して1つの結果が得られますが、`doc`（すべてのチャンクが持つフィールド）を **Group by** すると、各ドキュメントごとに1つの結果が得られます。これは `pdf-ocr` が参照するステップです。

詳しくは: [chunk_threshold](/docs/operators-explained#chunk_threshold), [Group by](/docs/building-flows#group-by), [Example operators](/docs/standard-operators#example-operators)

### pdf-ocr: a full document pipeline

**What it does.** It turns the sample PDFs into clean Markdown documents. It extracts the text, cuts it into chunks, scores each chunk, corrects only the weak chunks, and puts each document back together. It exports two datasets that other flows read: `ocr-md` (the raw text) and `scans-md` (the corrected documents).

**Steps:**

- `list` → `list_files` (PDFs in `cold:scans/`)
- `stage` → `stage`: copies each PDF into the run's warm work area, so later steps read a fast copy (`ray_tasks`, batch size 4)
- `ocr` → `pdf_text`: the PDF's text as Markdown (`ray_actors`, 2 replicas). Exported as dataset `ocr-md`
- `chunk` → `md_chunker` (`max_chars: 400`): one child item per chunk
- `score` → `chunk_score`: a score from 0 to 1 per chunk (batch size 64)
- `threshold` → `chunk_threshold` (**Group by** `doc`, `top_n: 2`, `factor: 0.9`): one limit per document
- `correct` → `fix_ocr`, only for chunks with `score < lookup.threshold`; it also gets the chunk before and after (neighbour context from `chunk`, window 1)
- `assemble` → `merge_text` (merges the children of `chunk`): one document again. Exported as dataset `scans-md`
- `publish` → `publish_files` (hot, `ocr-corpus`)

**Parameters to change:** `max_chars` on `chunk`, `top_n` and `factor` on `threshold`. The flow has no run parameters: the limit for `correct` comes from the `threshold` step, one per document.

**What to look at:**

- On the run page, filter step `correct` by status **skipped**: these chunks were good enough and passed on unchanged. The others have `corrected: true` and `changes`.
- Click an item of `correct` and open **Lineage**: you see the chain back to the PDF.
- The datasets `ocr-md` and `scans-md` under **Datasets**. A new version appears only after a **successful run of a published version** (in the **Run** dialog choose **Run: published version**), not after a test run of the working copy.

**What to learn:** a **condition** (`when`) to compute only some items; a **lookup** to compare each chunk with its own document's limit (match group); **neighbour context**; **split** then **merge**; `ray_actors` for a step that loads something once; exports for other flows.

More: [Example: the bundled chain](/docs/building-flows#example-the-bundled-chain), [Condition](/docs/building-flows#condition), [Using another step's result](/docs/building-flows#using-another-steps-result), [Neighbour context](/docs/building-flows#neighbour-context), [pdf_tools](/docs/operators-explained#pdf_tools), [Running on Ray](/docs/running-on-ray#the-three-strategies).

## Chaining flows

These flows read the dataset `scans-md` that `pdf-ocr` exports. Run `pdf-ocr` first, as its **published version**, so that `scans-md` has a version.

### doc-stats: start when another flow has new data

**What it does.** It reads the latest version of `scans-md` and counts the words, lines and characters of each document.

**Steps:**

- `docs` → `asset_items` (`asset: scans-md`, `version: latest`)
- `stats` → inline code (`DocStats`), strategy `local`

**Trigger:** the sensor **When this dataset gets a new version** is on, for `scans-md`. So each new version of `scans-md` starts `doc-stats` by itself. A sensor does not run for a version that already exists; if `doc-stats` has not started, click **Run** yourself.

**Parameters to change:** `version` on `docs` (a number reads that version).

**What to look at:** the **Fields** of each `stats` item (`words`, `lines`, `chars`), and the trigger `sensor` on the runs it started. **Related flows** in the editor toolbar shows the chain.

**What to learn:** how one flow uses another's results, and how flows are chained without a schedule. Also: `local` runs a tiny step inside the run's driver, with no Ray task to start.

More: [Example: the bundled chain](/docs/building-flows#example-the-bundled-chain), [When this dataset gets a new version](/docs/building-flows#when-this-dataset-gets-a-new-version), [Exported datasets](/docs/datasets#exported-datasets), [asset_items](/docs/operators-explained#asset_items).

### example-asset-to-hot: 他のフローの結果をコピーする

**何をするか。** `scans-md` の最新バージョンを読み込み、Markdown ファイルをホットストレージに配置します。

**ステップ:** `docs` (`asset_items`, `asset: scans-md`, `version: latest`) → `publish` (`publish_files`, hot, `examples/scans-md`).

**変更可能なパラメータ:** `docs` の `version`。

**確認する場所:** `hot:examples/scans-md/<run id>/`。アイテムキーは `pdf-ocr` が与えたキーです。

**学ぶべきこと:** 一つのフローによってエクスポートされたデータセットは、他のどのフローのソースにもなり得ます。`doc-stats` とは異なり、このフローにはトリガーがありません。手動で実行する必要があります。

詳しくは、[別のフローで1つを読み込む](/docs/datasets#read-one-in-another-flow) を参照してください。

## データベースとインクリメンタル読み込み

これらのフローはデモ用 MongoDB データソースを使用しています。何を書いたか確認するには、**データソース** を開き、`demo-mongo` に **Explore** をクリックしてください。

### example-db-to-db: フィルタリング付きのデータベースからデータベースへ

**何をするか。** 注文データを読み込み、金額が500以上のみを保持し、`big_orders` コレクションに書き込みます。

**ステップ:**

- `orders` → `datasource_read` (`datasource: demo-mongo`, `target: orders`, `page_size: 20`): 20行ごとに1アイテム
- `big` → `filter_records` (`where: amount > 500`)
- `save` → `datasource_write` (`demo-mongo`, `target: big_orders`, `key: [order_id]`)

**変更可能なパラメータ:** `big` の `where` (例: `amount > 300`)、`orders` の `page_size`。

**確認する場所:** **Explore** で `big_orders` を確認してください。フローを2回実行しても、コレクションには各注文が1回ずつしか保存されません。

**学ぶべきこと:** データベースは**ページ**単位で読み込まれます（各ページは1アイテム）。`datasource_write` は `key` を指定して**アップサート**します。同じ `order_id` の行は上書きされ、再度追加されません。そのため、再実行しても問題ありません。

詳しくは、[データの読み書き](/docs/standard-operators#reading-and-writing-data)、[datasource_read](/docs/operators-explained#datasource_read)、[datasource_write](/docs/operators-explained#datasource_write)、[filter_records](/docs/operators-explained#filter_records) を参照してください。

### example-incremental-read: 新しいデータのみを読み込む

**何をするか。** これは`orders_copy`に注文をコピーします。最初の実行ではすべての注文を読み込み、その後の実行では、前の実行で見た`updated_at`よりも新しい注文のみを読み込みます。

**ステップ:**

- `changed` → `datasource_read` (`demo-mongo`, `orders`, `watermark_field: updated_at`, `page_size: 25`)
- `copy` → `datasource_write` (`demo-mongo`, `target: orders_copy`, `key: [order_id]`)

**変更可能なパラメータ:** `page_size`。`watermark_field`は、行が追加または変更されるたびに増加するフィールドでなければなりません。

**確認すべき点:** 最初の実行と次の実行における`changed`アイテムの数。注意点として、最高値が読み込まれた値（**ウォーターマーク**）は、**公開されたバージョンの成功した実行**によってのみ保存されます。ワーキングコピーのテスト実行では、毎回すべてのデータが読み込まれます。

**学ぶべき点:** 毎晩実行されるフローは、毎回テーブル全体を読み込むべきではありません。ウォーターマークフィールドは簡単な方法です。

詳しくは、[新しいデータのみを読み込む](/docs/data-sources#reading-only-what-is-new)をご覧ください。

### orders-enrich: インラインPythonで行を変更

**何をするか。** 新しい注文（ウォーターマーク付き）を読み込み、税込合計とサイズを追加し、結果を`orders_enriched`に書き込みます。

**手順:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 20`, `watermark_field: updated_at`)
- `enrich` → インラインコード (`EnrichOrders`)：各行に対して、`total_with_tax` = amount × (1 + `tax_rate`) と、`size` は 500 を超えた場合に `large`、それ以外は `small`
- `save` → `datasource_write` (`demo-mongo`, `target: orders_enriched`, `key: [order_id]`)

**変更可能なパラメータ:** 実行パラメータ `tax_rate`（デフォルト `0.1`）。ステップ `enrich` はこれを `${params.tax_rate}` として読み込みます。

**確認する点:** **Explore** にある `orders_enriched` で、`order_id`、`customer`、`amount`、`total_with_tax`、`size`、`updated_at` を確認してください。

**学ぶ点:** `input_kind = "records"` のインラインコードは、1ページの行を取得し、新しい行を返します。**実行パラメータ**は、フローを編集することなく、1回の実行ごとに値を変更できます。ウォーターマークのため、公開された実行が保存した後は、後の実行は新しいまたは変更された注文のみを読み込みます。新しい `tax_rate` はそれらの注文にのみ適用されます。

詳しくは、[実行パラメータ](/docs/building-flows#run-parameters)、[インラインロジック](/docs/building-flows#inline-logic) を参照してください。

## ジョイン

これらのフローは、注文 (`demo-mongo`) と顧客 (`crm-mongo`) の2つの異なるデータソースを結合します。

### example-lookup-join: コードを使わないジョイン

**何をしているか。** 顧客の名前、セグメント、割引、業種をすべての注文に追加し、1つのCSVテーブルを作成します。

**ステップ:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`)
- `customers` → `datasource_read` (`crm-mongo`, `customers`): 2番目のデータソース
- `join` → `join_records` に、`orders` と `customers` への検索を指定し、**すべてのレコード** (`on: customer`, `how: left`, `columns: [name, segment, discount, industry]`, `suffix: _customer`)
- `table` → `combine_records` (`sort_by: [order_id]`, `format: csv`)

**変更可能なパラメータ:** `how` (`inner` は顧客を持つ注文のみを保持), `columns`.

**確認すべき点:** 1つの `table` アイテムのプレビュー; `join` アイテムの `matched` と `unmatched` フィールド。

**学ぶべき点:** 小さなテーブル (顧客) は、ステップに **lookup, match all** として渡されます。すべてのワーカーが一度読み込み、すべての注文ページをそのテーブルと結合します。`combine_records` はすべてのページを1つのテーブルにまとめます。

詳しくは: [join_records](/docs/operators-explained#join_records), [Match all](/docs/building-flows#match-all)

### example-join-databases: join, update, write to two places

**何をするか。** CRMデータベースから各注文とその顧客を結合し、ネット金額とサイズバンドを計算し、その行を3番目のデータベース（`warehouse-mongo`、コレクション`orders_by_customer`）に書き込み、また1つのParquetファイルとして保存します。注文はウォーターマークを使用して読み込まれるため、後の実行は新しいまたは変更された注文のみを処理します。

**ステップ:**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`, `watermark_field: updated_at`)
- `join` → インラインコード: 各ワーカーごとに顧客データを一度読み込む（`ctx.datasource`；このステップは`crm-mongo`を`uses`にリストしています）し、`customer_name`, `industry`, `segment`, `discount`を追加
- `update` → インラインコード: `net_amount`, `band`（`large`, `medium`, `small`）, `updated_by`；MongoDBの`_id`を削除
- `to_warehouse` → `datasource_write` (`warehouse-mongo`, `orders_by_customer`, `key: [order_id]`)
- `table` → `combine_records` (`format: parquet`)、その後`parquet` → `publish_files` (hot, `examples/joined-orders`)

**変更可能なパラメータ:** `join`ステップのパラメータ（`crm`, `table`, `key`）。

**確認すべきところ:** `warehouse-mongo`の**Explore**で`orders_by_customer`；`hot:examples/joined-orders/<run id>/`にあるParquetファイル。

**学ぶべきこと:** データソースを開くコードは`uses`で宣言しなければなりません；1つのステップ（`update`）が2つのブランチに供給できます。`example-lookup-join`と比較してください。これはコードを使わずに結合を行います。

詳しくは: [ワークド・エクサメプル](/docs/standard-operators#worked-example-join-two-databases)（ステップごとに、2回目の実行で何が起こるかを含む）

## Web API

### 例: 各項目に対してAPIを呼び出す

**何をするか。** 4つのサンプル顧客に対して、信用チェックサービス(GET)とテキストサービス(POST)を呼び出し、それぞれの顧客に両方の結果を追加し、1つのCSVテーブルを作成します。どちらのサービスもIDCPの小さなデモAPIであり、フローは外部サービスを必要としません。

**ステップ:**

- `customers` → インラインソース: 1つの開始項目
- `per_customer` → インライン**分割**: 顧客ごとに1つの項目(`customer`, `name`)
- `credit` → `http_request` (`GET`, `url: "{idcp_api}/api/v1/demo/credit/{customer}"`, `out_field: credit`, `concurrency: 4`, `rate_per_s: 20`, `retries: 3`)
- `name_words` → `http_request` (`POST` to `{idcp_api}/api/v1/demo/text-stats`, `body: template`, `body_template: {text: "{name}"}`, `response_field: words`, `out_field: name_words`)
- `table` → `combine_records` (`sort_by: [customer]`, `format: csv`)

**変更すべきパラメータ:** `concurrency` (ワーカーごとの同時実行リクエスト数), `rate_per_s` (ワーカーごとの秒あたりのリクエスト数), `retries` (再試行回数)。実際のサービスでは`url`を変更し、`headers`にトークンを`{secret:NAME}`として設定してください。平文で設定しないでください。

**確認すべき点:** `table`項目のプレビュー: 各顧客の`credit`の結果と`name_words`。

**学ぶべき点:** URLやボディテンプレート内の`{field}`は項目の値を取ります。`out_field`は結果の保存先を指定し、`response_field`は結果の一部のみを保持します。自分のデータでは、`datasource_read`と`rows_to_items`（行ごとに1つの項目）を使用して、インラインステップではなく開始します。

詳しくは: [http_request](/docs/operators-explained#http_request)。

## Parquet と大規模なテーブル

これらのフローは、フォルダ内の Parquet ファイルを読み込みます。デフォルトでは、`cold:nemotron/` にある Nemotron のサンプルデータを読み込みます。プリセット **test data (example-make-test-parquet)** は、[example-make-test-parquet](#example-make-test-parquet) が `warm:test-parquet/` に書き込む大規模なテストファイルを代わりに読み込みます（このフローをまず実行してください）。**Run** ダイアログでプリセットを選択してください。

### example-parquet-slices: 大規模なファイルをコピーせずにスライスする

**何をするか。** このフローは、フォルダ内のすべての Parquet ファイルを、**スライス**（各行グループごと、約 `target_mb` ずつ）に分割します。コピーせずに処理し、クラスター上で並列に各スライスをフィルタリングします。

**ステップ:**

- `slices` → `parquet_slices` (`backend`, `prefix`, `target_mb` からランパラメータ): 1つのスライスごとに1項目
- `keep` → `filter_records` (`where: ${params.where}`, `format: parquet`, バッチサイズ 1)

**ランパラメータ:** `backend` (`cold`), `prefix` (`nemotron`), `target_mb` (`256`), `where` (`text != ''`).

**確認すべき点:** 数個の大規模なファイルが `slices` にいくつの項目を生成するか; 各 `keep` は1つのスライスのフィルタリングされた行です。

**学ぶべき点:** 大規模なファイルはディスク上で分割しなくても並列処理できます。結果のみを保持する場合にスライスを使用してください。ソースファイルは場所を変更せずに読み込まれます。スライスはソースフォルダから読み込まれるため、作業ノードが高速に読み取れるストレージに配置してください。

詳細: [parquet_plan と parquet_slices](/docs/operators-explained#parquet_plan)

### example-split-parquet: テーブルをリサイズして保持する

**何をするか。** これは、フォルダ内のすべてのParquetファイルを`target_mb`程度のサイズに分割し、`part-000000.parquet`、`part-000001.parquet`などのように番号を振ったファイルとして出力フォルダに保存します。その後のフローで使用できるようになります。

**手順:**

- `plan` → `parquet_plan`: ファイルのフッターのみを読み込み、各ファイルのピース数を決定します
- `split` → `split_parquet` (`compression: same`, batch size 1), **出力フォルダ**: `output: {backend: ${params.out_backend}, path: ${params.out_folder}}`

**実行パラメータ:** `backend` (`cold`), `prefix` (`nemotron`), `target_mb` (`256`), `out_backend` (`cold`), `out_folder` (`tables/resized`).

**確認すべき点:** **Storage** ページ上の出力フォルダ `<out_backend>:<out_folder>/<run id>/` と、分割後のファイルのサイズ。

**学ぶべき点:** ファイルを作成するステップで**出力フォルダに書き込む**こと。ファイルは一度書き込まれ、保存場所を指定し、実行のクリーンアップで削除されません。`publish_files` ステップは必要ありません。`example-parquet-slices` と比較してください。

詳しくは、[split_parquet](/docs/operators-explained#split_parquet)、[Output](/docs/building-flows#output) を参照してください。

## データ品質チェックとトレーニング用データセット

### example-training-dataset: 検証済み、バージョン管理されたデータセットを公開

**何を行うか。** Nemotronのサンプルから、言語モデルをトレーニングするための2つのデータセットを作成します：プリトレーニング用のテキスト行、およびファインチューニング用のチャット会話（`messages`）。それぞれは品質チェックが行われ、データセットとしてエクスポートされ、ファイルとして公開されます。Nemotronのサンプルと`curator_text`オペレータが必要です。

**ステップ（2つの分岐）：**

- プリトレーニング：`web_text`（`list_files`、CC-High-QualityおよびCC-MATHファイル）→ `clean`（`curator_text_modify`）→ `filter`（`curator_text_filter`）→ `dedupe`（`curator_text_exact_dedup`）→ `pretrain`（`reshape_records`、`id`と`text`を保持、品質チェック）→ `publish_pretrain`（`publish_files`、ウォーム、`training/pretrain`）
- ファインチューニング：`sft_text`（`list_files`、SFTファイル）→ `to_chat`（インラインコード：テキストを`messages`に変換、品質チェック）→ `publish_sft`（`publish_files`、ウォーム、`training/sft`）
- エクスポート：`pretrain`はデータセット`training-pretrain`として、`to_chat`は`training-sft`としてエクスポートされます

**変更可能なパラメータ：** `filter`のフィルタ、チェックの制限。

**確認すべき点：** 実行ページの**品質チェック**リスト（例えば`min_rows`、`text`の`unique`、`text_length`、`max_pii`の警告）。公開バージョンの実行が成功した後、2つのデータセットは**データセット**の下に新しいバージョンが作成されます。

**学ぶべき点：** セverityが*error*のチェックは実行を失敗させ、新しいデータセットバージョンが作成されません。*warning*のチェックはのみ報告されます。各成功した公開実行は1つのバージョンを追加し、トレーニングジョブが読み込むことができます。

詳しくは、[ワークドキュメント例](/docs/standard-operators#worked-example-publish-a-training-dataset)、[品質チェック](/docs/building-flows#quality-checks)、[データ品質](/docs/data-quality)をご参照ください。

## NeMo Curator

これらの2つのフローは、Nemotronのサンプル（CC-High-QualityとCC-MATHファイル）に対して`curator_text`オペレータを使用しています。管理者は**オペレータ → NeMo Curatorのインポート**からオペレータをインポートする必要があります。それまでフローは実行できません。これらは、**1つの**ステップが複数のフィルターやモディファイアを順番に実行することを示しています。

### example-curator-review: 何も削除せずに制限を試してみる

**何をするか。** 6つのモディファイアでテキストをクリーンアップし、その後、17つのフィルターアナロジで各行をスコア付けます（**何も削除せずに**）。そして、保持される行と拒否される行を横に並べて表示します。

**ステップ:** `web_text` (`list_files`) → `clean` (`curator_text_modify`, 6つのモディファイア、結果として新しい列`clean_text`が生成される) → `score` (`curator_text_filter`, `mode: annotate`, 17つのフィルター) → `kept` (`filter_records`, `kept == true`) および `rejected` (`filter_records`, `kept == false`).

**変更可能なパラメータ:** `score`内のフィルターリミット。

**確認すべき点:** `rejected`ファイル。各行にはフィルターごとのスコアと`rejected_by`（その行を削除するフィルター）が含まれています。`score`の`dropped_<Filter>`フィールドは、各フィルターが削除する行数をカウントしています。

**学ぶべき点:** まずアナロジを行い、どの行が棄却されるかを確認し、その後に限界を調整し、それから`mode: drop`に切り替えること。

詳しくは、[example-curator-review](/docs/standard-operators#example-curator-review)（テスト実行の数値付き）をご覧ください。

### 例: example-curator-paragraphs: ドキュメント内をクリーンアップ

**何をするか。** このフローは、各ドキュメントを段落に分割し、段落をクリーンアップしてフィルタリングし、良い段落を再びドキュメントに戻し、同じドキュメントを削除します。

**ステップ:** `web_text` (`list_files`) → `ids` (`curator_text_add_id`, `doc_id`) → `paragraphs` (`curator_text_split`, `separator: "\n"`) → `tidy` (`curator_text_modify`) → `good_paragraphs` (`curator_text_filter`, `mode: drop`, 5つのフィルタ) → `documents` (`curator_text_join` by `doc_id`) → `dedupe` (`curator_text_exact_dedup`, `add_hash: true`; `min_rows`、`not_null` および `unique` が `doc_id` でチェックされ、`_hash` で `unique` がチェックされます)。

**変更可能なパラメータ:** `good_paragraphs` 内の `WordCountFilter` の `min_words` (これは3で、段落は短いためです)。

**確認すべき点:** `paragraphs` と `good_paragraphs` の行数、および `dedupe` のチェック。

**学ぶべき点:** ドキュメントは悪い部分を含まずに保持できます。制限はフィルタリングするデータのサイズに合わせて調整する必要があります。

詳しくは、[example-curator-paragraphs](/docs/standard-operators#example-curator-paragraphs)、[NeMo Curator text operators](/docs/standard-operators#nemo-curator-text-operators) を参照してください。

## GPU とモデル

これらのフローは **GPU Ray ワーカー** を実行しており、GPU イメージ (`idcp-ray-gpu-ocrfix`) を使用しています。モデルフローでは、`cold:models/` にモデルフォルダが必要です。GPU がないクラスターでは起動できません。

### example-gpu-check: すべての GPU が存在していますか？

**何をするか。** これは `count` 空の作業項目を作成し、それらに GPU ステップを実行します。各項目に対して、マシン、GPU Ray がワーカーに割り当てた GPU、および `nvidia-smi` が示す情報（名前、メモリ、使用率）を報告します。GPU マシンを追加したり、新しい Ray イメージを追加した後にはこれを実行してください。

**ステップ:**

- `tasks` → インラインソース: `count` 件の項目
- `gpu` → インラインコード、`ray_actors`、**レプリカ数** 2、バッチサイズ 1、アクターごとに 1 GPU と 1 CPU

**変更可能なパラメータ:** 実行パラメータ `count`（デフォルト値 `4`）；`gpu` の **レプリカ数**（GPU の数に設定してください）。

**確認すべき点:** 各 `gpu` 項目のプレビュー: `host`、`ray_gpu_ids`、`gpu`、`uuid`、`memory_used_mib`、`util_percent`。すべての GPU が表示され、アクターごとに 1 回ずつ表示される必要があります。

**学ぶべき点:** ステップが GPU を確保する方法 (`resources: {num_gpus: 1}`) と、`ray_actors` が固定数の長生きワーカーを起動し、`setup()` を一度実行する方法。

詳しくは、[タスクあたりのCPUとGPU](/docs/running-on-ray#cpus-and-gpus-per-task)、[ray_actors](/docs/running-on-ray#ray_actors) を参照してください。

### example-gpu-text-models: ネモトロンのウェブテキストモデル

**何をするか。** ネモトロンのウェブテキストにおいて、各行に品質スコアを割り当て、次にベクトル（埋め込み）を作成し、すべてのファイル間で近い重複を除去し、スコアが `min_score` 以上の行のみを保持します。`fineweb-edu-classifier` と `all-MiniLM-L6-v2` というモデルが必要で、それらは `cold:models/` に配置する必要があります。

**ステップ:** `web_text` (`list_files`) → `score` (`text_classify`, `edu_score`; `ray_actors`, 4レプリカ、各1GPU) → `embed` (`text_embed`, `embedding`; `ray_actors`, 4レプリカ、各1GPU) → `dedup` (`semantic_dedup`, `threshold: 0.95`, `drop_vectors: true`; 1GPU) → `keep` (`filter_records`, `edu_score >= ${params.min_score}`).

**変更可能なパラメータ:** 実行パラメータ `min_score`（デフォルト `2`）；`dedup` の `threshold`；レプリカ数（一度に動作するGPUの数）。

**確認すべき点:** `score` と `embed` の各項目がどのワーカーで実行されたか、`device: cuda` のフィールド、および `dedup` の `input_rows` と `duplicates` のフィールド。

**学ぶべき点:** モデルステップは `ray_actors` として実行され、各アクターが自身のGPUにモデルを一度だけロードします。`model` パラメータはIDCPストレージ内のフォルダを指定し、ワーカーがそれをコピーするため、インターネット接続は必要ありません。

詳細: [例: example-gpu-text-models フロー](/docs/standard-operators#example-flow-example-gpu-text-models), [text_classify](/docs/operators-explained#text_classify), [text_embed](/docs/operators-explained#text_embed), [semantic_dedup](/docs/operators-explained#semantic_dedup).

### example-topic-classify: 大規模なGPUジョブ

**何をするか。** `topic_classify` プログラムを使用して、Parquet形式のウェブテキストの各行にトピックを割り当て、トピックごとのドキュメント数をカウントします。`cold:models/` に `topic-classifier-nourl` モデルが必要です。

**ステップ:**

- `tasks` → `topic_tasks`: 各Parquetファイルを、約`target_rows`行ごとのタスクに分割します（コピーは行われません）。`Nemotron-Code-Metadata` フォルダは除外され、その中のファイルにはテキスト列がありません。
- `topics` → `topic_classify` (`ray_actors`, 4レプリカ、バッチサイズ4、各1GPUと16CPU; `max_len: 512`, `keep_cols: id`)、出力フォルダを指定します。
- `per_topic` → `aggregate_records`（`topic`でグループ化：`docs` = カウント、`avg_prob` = `topic_prob`の平均）

**実行パラメータ:** `backend` (`cold`), `prefix` (`nemotron`), `target_rows` (`100000`), `out_backend` (`cold`), `out_folder` (`tables/topics`)。**ベンチマーク**のプリセットは `cold:nemotron-bench/` を読み込みます。

**確認すべき点:** 出力フォルダ内の結果ファイル（タスクごとに1つのParquetファイル、`row_idx`, `topic`, `topic_prob`, ... を含む）、ステップのログにあるスループットライン、`per_topic`のカウント。

**学ぶべき点:** 大規模なGPUプログラムがフローとしてどのように実行されるか：ソースからのタスク、1GPUごとに1アクター、結果が出力フォルダに保持される仕組み。

詳細: [Topic classify](/docs/topic-classify)、このフローに関する独自のページ：必要なもの、このフローの実行、速度とトラブルシューティング；および [topic_tasks と topic_classify](/docs/standard-operators#topic_tasks)。

## テストおよびヘルパーフロー

これらのフローはIDCPをテストするか、テストデータを作成します。学習の最初の場所としては最適ではありません。

### example-make-test-parquet: Parquetテストデータの作成

`count`個のParquetファイルを`target`に作成します。各ファイルのサイズは`target_gb`GB程度です（`id`、`file`、`group`、`value`、`created_at`、およびランダムなフィラー文字で構成される`text`列の列）。デフォルトでは`warm:test-parquet/`に0.25GBの4ファイルを作成します。プリセットの**large: 1.1GBの12ファイル**は約13GBを作成します。ステップは、インラインソース（`files`、1ファイルごとに1項目）→ インラインステップ（`make`、`ray_tasks`、2つのCPUで1タスクごとに1ファイルを書き込む）です。上記のParquet例はこれらのファイルを**テストデータ**として読み込みます。largeプリセットを実行する前に、ストレージに十分な容量があることを確認してください。

### nemotron-dag-test: 1つのステップが3つに供給する

NemotronのParquetファイル（実行パラメータ`folder`）をリストアップし、warmストレージ（`stage`）にコピーします。その後、3つのステップがコピーされたファイルを読み込みます：`info`（`file_info`で`records: true`：ファイルごとに、レコードごとに詳細）、`to_mongo`（`datasource_write`で`nemotron-mongo`に、ファイルごとに1つのコレクション）、`to_md`（`records_to_files`で1つのMarkdownファイルごとに1レコード）。これは`example-fan-in`の逆です。注意点として、サンプルのすべてのレコードがMongoDBとMarkdownファイルの両方に2回書き込まれることを覚えておいてください。

### nemotron-math-test: フィルタリングとカウント

Nemotron Parquetファイルの一覧を表示し、`metadata.finemath_int_scores >= 4`の行のみを保持(`filter_records`)し、各スコアごとにその平均`metadata.finemath_scores`を計算(`aggregate_records`)します。短いテストですが、ドットを使用してネストされたオブジェクト内のフィールド名にアクセスできることが示されています。

### pdf-ocr-loadtest: 複数のPDFに対してpdf-ocrを実行

`pdf-ocr`と同じ手順を用いて、`cold:loadtest/`ディレクトリにある300の生成されたPDFファイル（5,447ページ）を処理し、`hot:loadtest-corpus`に公開します。このフローはデータセットをエクスポートしません。PDFファイルはインストールされていません：管理者が最初にそれらを生成する必要があります（インストールガイドを参照してください）。このフローを使用して、パイプラインがクラスター上でどれくらいの時間を要するかを測定できます。

## これらのフローのいずれかから独自のフローを作成する

1. **最も近いフロー**を表の上に選択し、それを開きます。
2. **コピーします**。管理者でない場合は、「**Save as my copy**」をクリックし、自分のコピーに名前を付けます。管理者が所有するフローのコピーは、**New flow**を作成し、送信されたフローの**YAML**ビューを開き、そのYAMLを新しいフローのYAMLビューに貼り付けます。
   - コピーはトリガーを引き継がないため、`doc-stats`のセンサーはコピーではオフになっています。自分のコピーの**Flow settings**でそれをオンにします。
   - 1つのフローしか特定のデータセット名をエクスポートできません。エクスポートがあるフロー（`pdf-ocr`、`example-training-dataset`など）のコピーは、エクスポート名が保持されるため、拒否されます（「データセット … は既にフロー … によってエクスポートされています」）。YAMLを新しいフローに貼り付ける前に、エクスポート名を新しい名前に変更するか、それらを削除してください。
   - コピーは独自のウォーターマークを持ち、最初の実行ではすべての行を再読み込みします。
3. **自分のコピーを変更します**：`list_files`内の自分のフォルダ、`datasource_read`内のデータソース、自分のフィルタリング条件。実行ごとに変化する値は**run parameters**に、2回目のコピーに置かないでください。
4. **テストします**。**Sample**で**Run**して、数秒で最初のいくつかの項目を試してみましょう。修正、保存、再度実行してください。変化していないステップはキャッシュから再利用されます。
5. **動作した場合、バージョンを公開します**。スケジュール、センサー、エクスポートされたデータセットは、公開されたバージョンのみを使用します。

詳しくは、[Your first flow](/docs/your-first-flow)、[Save, run, publish](/docs/building-flows#save-run-publish)、[Run parameters](/docs/building-flows#run-parameters)をご覧ください。

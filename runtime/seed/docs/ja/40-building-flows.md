# フローの構築
<!-- translation: source=be3e2d2d72b4a00e machine -->

**フロー**を開き、**新規フロー**（またはフローの名前）を選択します。エディタには3つの部分があります：左側にはオペレータ、中央にはキャンバス、右側には選択したステップの設定が表示されます。

## ステップの追加

- 左側のオペレータを**検索**します（すべての単語が名前または説明に含まれている必要があります）。種別または形状でフィルタリングし、キャンバスに**ドラッグ**するか、選択したステップの後に追加するには**ダブルクリック**します（単一のクリックはのみハイライトします）。
- **Ctrl+K**、またはキャンバスを**ダブルクリック**：クイック検索ボックスが表示されます。Enterキーまたはオペレータを**ダブルクリック**すると、そのステップが追加されます（単一のクリックはのみハイライトします）。既に選択したステップと接続されています。
- 左パネルには、このフロー内のオペレータ、**お気に入り**（☆）、**最近使用した**オペレータの一覧が表示されます。
- **新規インラインロジック**（左パネルの上部にある折りたたまれたボックス；初めて開くまで枠が脈動します）は、フロー内に保存された一時的なPythonコードを追加します：以下で**インラインロジック**を参照してください。

ステップを接続するには、1つのボックスの下部ハンドルをドラッグし、他のボックスの上部ハンドルにドラッグします。削除するには、削除キーを使用します。ループ（サイクル）を作成する接続は拒否されます。

すべてのステップには**id**があります：パネルの上部にある名前（`ocr`、`chunk`、`totals`など）。クリックしてステップ名を変更できます。idはフォルダ名（`runs/<run id>/<step id>/`）や他のステップ（入力、照合、マージなど）で使用されるため、`/`、`.`、`$`を含めることはできません。また、先頭または末尾にスペースを含めることはできません。最大100文字以内でなければなりません。2つのステップには同じidを割り当てることはできません。

## ステップパネル

ボックスをクリックしてパネルを開きます。上部の行にはステップID、**形状**、およびゴミ箱アイコン（ステップを削除）が表示されます。形状はステップが項目を結果にどのように変換するかを示します：

| 形状 | 何をするか | 例 |
|---|---|---|
| `source` | フローの項目を生成する；入力がない | フォルダ内のファイル一覧を表示 |
| `map` | 1項目入力、1結果出力 | PDFのテキストを抽出 |
| `split` | 1項目入力、複数の子項目出力 | ドキュメントをチャンクに分割 |
| `merge` | 1項目の子項目を再び1結果に統合 | 編集されたチャンクをドキュメントに戻す |
| `aggregate` | すべての項目（またはその中のグループ）を1結果に統合 | カテゴリ別の合計 |
| `sink` | 各項目をランの外のシステムに書き込む | データベースに行をロード |

形状はオペレータ（またはインラインコード）から来ます。パネルには次のタブがあります：

| タブ | 内容 |
|---|---|
| **ロジック** | オペレータ（**変更…**で別のものを選ぶ）とその**バージョン**：空欄 = 最新、`1.2.0` = 精確、`^1` = 最新1.x、`draft` = オペレータの保存された作業コピー（テストランのみ） |
| **入力** | 読み込むステップ；`when:` 条件（例：`rows > 0`）；**検索**：他のステップの完了した結果、条件またはステップのコードに使用；複数の入力に対する結合；集計用の`group_by` |
| **パラメータ** | オペレータのパラメータ；`${params.name}` はランパラメータを使用 |
| **実行** | Ray上でどのように実行されるか：[Rayでの実行](/docs/running-on-ray) を参照 |
| **出力** | 結果がどこに行くか；**データセットとしてエクスポート**して他のフローが読み込めるようにする |
| **チェック** | ステップのデータに対する品質チェック：以下で「品質チェック」を参照 |

空のキャンバスをクリックして**フロー設定**を表示します：名前、説明、ランパラメータ、**作業ストレージ**（このフローのランがファイルを書く場所）とトリガー（cronスケジュール、または *このデータセットに新しいバージョンが追加されたとき*）。すべての設定は以下の**フロー設定**で説明されています。

各タブは以下でフィールドごとに説明されています。

### ロジック

**オペレータを使用するステップの場合:**

| フィールド | 何を意味するか |
|---|---|
| **オペレータ** | オペレータの名前で、バッジがついています: *公式*（管理者によって公開されたもの）または *カスタム*。**変更…** は別のオペレータを選択するためのクイック検索を開きます。ステップはID、入力、他の設定、および新しいオペレータにも含まれるパラメータを保持します。IDCPはそれらを削除する前に確認します。また、古いオペレータのピン留めされたバージョンを削除する前に確認します |
| **バージョン** | どのバージョンのオペレータが実行されます。下記の表を参照してください |
| **コードを表示** | オペレータのコードを開きます（読み取り専用）。ここから **インラインステップとしてコピー** すると、このステップにインラインロジックとしてコピーされます |

**バージョン** フィールド:

| 入力 | 実行時に使用 | 使用するケース |
|---|---|---|
| *(空欄)* | 最新の **アクティブ** バージョン（引くバージョンは使用されません） | 最新の修正を常に使用したい |
| `1.2.0` | まさにこのバージョン | 結果が変更されるのを防ぎたい |
| `^1` | 最新のアクティブな `1.x` バージョン | 修正は受け入れたいが、結果を変更する可能性のある新しいメジャーバージョンは受け入れたくない |
| `draft` | オペレータの保存された **ワーキングコピー** | オペレータ自体の変更をテストしている |

知っておくとよいこと:

- バージョンは**各実行開始時に選択**されます。空欄のフィールドの場合、新しいオペレータバージョンは次の実行から適用され、コードが変更されているため、そのアイテムが再計算されます。
- `draft` は**テスト実行（エディタ内の**実行**）**のみで機能します。**バージョンを公開**は、`draft` ステップを含むフローを拒否します。まずオペレータを公開し、その後この場所にバージョンを設定してください。
- 引くバージョンまたは存在しないバージョンは、実行が始まる前に停止し、その理由が表示されます。

**インラインステップ**（フロー内に保存されたPython）の場合、タブには **コードを編集** と **依存関係** が表示されます。依存関係は、コードが必要とするpipパッケージで、1行ごとに記述されます（例: `pandas==2.2.2`）。依存関係はRayによってステップのワーカーにインストールされます。戦略が `local` のステップはこれらを取得しません。詳しくは、**インラインロジック**の下記を参照してください。

### Inputs

The **Inputs** tab says what the step reads and which items it works on. A `source` step has no inputs (it produces items), so only **Data sources this step's code opens** is shown for it.

#### Inputs (connect boxes on the canvas)

The steps this step reads, one line each. Add one by drawing an arrow on the canvas; **remove** deletes it. Every step except a source needs at least one input.

#### Join mode (two or more inputs)

When a step has several inputs, the **Join mode** says how their items are combined. There are two modes:

| Mode | Gives the step | Use it when |
|---|---|---|
| **zip** (default) | **one item per key** that is present in **every** input. The step's code receives a dict `{input step id: value}` | two steps computed different things about the same items, and you need both |
| **union** | **every item of every input**, one by one, as if they came from one step | the same kind of item comes from several places |

Example of **zip**: `text` extracts the text of each PDF, `pages` counts its pages. Both are keyed by the same file name. A step `report` with inputs `text` and `pages` (zip) gets, for each file, `{"text": "...", "pages": {"pages": 12}}`.

Example of **union**: two `list_files` sources read two folders; one `convert` step with both as inputs (union) converts every file of both.

Pitfalls:

- **zip** waits for a key to arrive from **all** inputs. A key that exists in only one input never reaches the step, and nothing tells you so. Make sure all inputs produce the same keys (with `list_files`, the key is the file's path inside the folder, without its extension).
- **zip**: the small result fields (used by conditions) of all inputs are merged; when two inputs have a field with the same name, the last input listed wins.
- **union**: if two inputs produce the **same key**, only the first one to arrive is kept. Give the items different keys (for example different folder names) if both must be processed. The same happens inside one folder with `list_files`: `a.pdf` and `a.png` both get the key `a` unless you set `strip_ext` to false.
- If an item failed in one input, the zipped item for that key is marked *upstream failed*.

#### 条件（when）

のみ条件を満たす項目が計算されます。他の項目は**スキップ**されます：それらは**変更なし**で次のステップに渡されます（次のステップは、入力が元の状態のままを受け取ります）。

条件は、項目の**フィールド**と値を比較します：

| パート | 允許される値 |
|---|---|
| フィールド | 前のステップで返された小さな値（数値、真偽値、64文字までの短いテキスト；`text` ではない）、またはソースから項目に与えられた値（メタ情報、例えば `size`）。ドット名は内部にアクセスします：`lookup.threshold` |
| 操作子 | `<` `<=` `>` `>=` `==` `!=` |
| 値 | 数値（`0.8`、`-3`、`1e6`）、クォートで囲まれたテキスト（`"pdf"`）、`true`、`false`、`null`、ランパラメータ `params.name`、または `lookup.field`（以下で説明する **lookup** を参照） |
| 複数の条件句 | `and` で結合されます：`score < 0.8 and pages >= 2`。`or` は存在しません |

例:

| 条件 | 計算される項目は |
|---|---|
| `rows > 0` | 前のステップで少なくとも1行が返された場合 |
| `score < params.threshold` | スコアがランパラメータ `threshold` 未満の場合 |
| `lang == "en"` | フィールド `lang` がテキスト `en` の場合 |
| `pages >= 2 and pages <= 50` | ドキュメントが2〜50ページの場合 |

注意点:

- **欠落している**フィールドまたは**null**のフィールドは、条件を満たさず、項目はスキップされます。
- 型が一致する必要があります：`score < "0.8"`（テキスト）は数値のスコアでは常に通らないし、`lang == en`（クォートなし）は保存または実行時に拒否されます。
- `params.threshold`（`${}` なし）は、条件がランパラメータを読み込む方法です；このパラメータは **フロー設定 → ランパラメータ** に存在する必要があります。
- 統計ステップでは、グループごとに条件がチェックされ、グループのフィールド（`count` および `group_by` の値）が使用されます。

#### ロックアップ

**ロックアップ** は、**別のステップ**の完了した結果をステップに提供します：条件式では `lookup.<field>`（例: `score < lookup.threshold`）で、ステップのコードでは `ctx.lookup` で使用します。選択肢は以下の通りです：

- **ロックアップ**: 読み込むステップ。リストには、このステップの下流にないすべてのステップが表示され、その形状（**グループ化**がある場合は、「*field* ごとに 1 つの結果」と表示されます）が示されます。
- **マッチ**: 各アイテムがどの部分を取得するかを指定します。**グループ**: アグリゲート結果のアイテムごとのグループ。**フィールド**: キーがこのアイテムのフィールドのいずれかと一致するアイテム；**On**（そのフィールド、例: `customer_id`）を設定し、ロックアップアイテムがそのフィールドでキー付けされていない場合は、**ロックアップアイテムのキー フィールド**を設定します。**すべて**: ロックアップステップのすべてのアイテム（コードでのみ使用可能、例: `join_records`）。

詳細な説明、例、注意点については、**他のステップの結果を使用する（ロックアップ）**のセクションをご参照ください。

#### ネイバー コンテキスト

**ネイバー コンテキスト** は、**スプリット**ステップで出力された**現在のアイテムの隣接するアイテム**への読み取り専用アクセスをステップに提供します。例えば、チャンクごとに同じドキュメントの前のチャンクと次のチャンクのテキスト。スプリットステップと**ウィンドウ**（各側に 1 〜 5 の隣接アイテム；デフォルトは 1）を選択します。

ステップの入力（JSON、辞書でなければなりません）には、追加のキーが追加されます：

```python
{"text": "chunk 4 ...", "score": 0.4,
 "context": {"prev": ["chunk 3 ..."], "next": ["chunk 5 ..."]}}
```

Use it when a chunk cannot be fixed alone: an OCR correction that needs the sentence before, a summary that needs the surrounding paragraphs.

Good to know: choose the **split step itself** (the one that created the chunks); the neighbours' `text` field is read from its outputs. The first chunk has an empty `prev`, the last an empty `next`. `context` is removed before the result is written. Changing the context recomputes the step. It also works when the split step's items were reused from an earlier run.

#### グループ化 (集約ステップ)

集約ステップに表示されます。空欄: **すべての項目に対して1つの結果**（入力のすべての項目）。フィールド名（`category`、`doc`など）: そのフィールドの**値ごとに1つの結果**。値は項目の結果フィールドから読み込まれ、それがない場合はメタ情報から読み込まれます。

例: `score`（チャンクごとに1つの項目、`doc`というフィールドを持つ）の後に、**グループ化**が`doc`で行われると、各ドキュメントに対して1つの結果が得られます。

Good to know:

- 集約ステップは、**入力ステップが完了したときに開始**します（すべての項目が必要です）。入力はちょうど1つです。
- フィールドがない項目は、グループ名`(none)`に分類されます。値に`/`が含まれる場合は、結果のキーに`_`として書き込まれます。
- 入力の項目が失敗した場合、集約ステップは実行されず、すべてのグループが*上流で失敗*とマークされます。ただし、フローに**失敗した項目を許容**が有効で、入力ステップの失敗率がその範囲内であれば、成功した項目のみで実行されます。残りの項目を取得するには、**失敗した項目を再試行**を選択してください。
- 1つのワーカーが各グループを処理します。ただし、並列集約（以下参照）の場合は例外です。

#### スライスサイズ（並列集約）

集約オペレータが部分的に処理できる場合（`partial()` と `combine()` を持つ場合）に表示されます。各グループは、この数程度のメンバーを持つ **スライス** に分割され、スライスは複数のワーカーで同時に実行され、その後、1つのタスクが結果を結合します。

| 値 | 効果 |
|---|---|
| *(空)* | 1つのスライスに1000件のメンバー |
| 小さい数値 | 一度に多くのワーカー（大きなグループでは速く処理） |
| `0` | スライスなし：1つのグループに対して1つのタスク |

スライスのサイズは半分から2倍程度です。いくつかのメンバーを追加した場合、それら周辺のスライスのみが再計算され、他のスライスは **キャッシュから再利用** されます。

#### 子ノードをマージ（マージステップ）

**マージ** ステップで表示されます。このステップが再構築する **スプリット** ステップを選択します（例: `chunk`）。このステップは、選択したステップの**上流**にありなければなりません。マージは、**1つのアイテムのすべての子ノード**が到着するのを待ってから、**元の順序**でそれらを取得します。

1つの子ノードが失敗した場合、マージされたアイテムは *上流で失敗* とマークされ（「1つの部分が失敗しました」）、失敗した子ノードを再試行し、マージが再実行されます。

#### このステップのコードが開く（使用する）データソース

`ctx.datasource("name")` 自身を呼び出すコードの許可リスト（カスタムまたはインラインオペレータで直接データベースを読み込む場合）。このオペレータが開くことができる登録済みデータソースを選択してください。なければ、「`uses` でデータソース … を宣言しなければならない」というエラーになります。

`datasource_read`、`datasource_write` など、**Params → datasource** でデータソース名を指定するステップについては必要ありません。そのデータソースは自動的に許可されます。詳しくは [Data sources](/docs/data-sources) を参照してください。

### パラメータ

**Params** タブには、オペレータの各パラメータに対して説明がついたフィールドがあります。フィールドはパラメータの型に応じて以下のように表示されます：

| 型 | フィールド |
|---|---|
| text | テキストボックス |
| number | 数値（または `${params.…}` の参照）を入力できるテキストボックス |
| true / false | チェックボックス |
| 固定の選択肢リスト | ドロップダウン |
| リストまたはオブジェクト | 小さなJSONボックス |
| `datasource` | 登録済みデータソースの一覧を検索できるリスト |

フィールドをそのままにした場合、オペレータの**デフォルト値**（フィールドに表示されている値）が使用されます。フィールドの下には、**すべてのパラメータ（JSON）** と呼ばれるセクションがあり、ステップのパラメータをJSON形式で表示しています。コピーしたり、一度に複数のパラメータを設定したりするのに便利です。パラメータ名が `_` で始まるものは内部パラメータであり、非表示です。

**ランパラメータ。** `${params.name}` を使用してランパラメータを参照できます（以下で詳しく説明します）：

| あなたが書く | ステップが得る |
|---|---|
| `${params.limit}`（全体の値） | パラメータの型を保持したままの値：数値は数値のまま |
| `scans/${params.folder}/`（テキスト内） | テキストとして、値が埋め込まれた形で `scans/batch-07/` などになります |

注意点：

- オペレータに存在しないパラメータ名は、保存または実行時に拒否されます（「未知のパラメータ …」）。スペルミスを確認してください。
- 登録されていないデータソースやストレージバックエンドの名前は、ランパラメータからも拒否されます（ランが開始時にランの値をチェックします）。
- パラメータを変更すると、このステップが再計算されます。その後のステップは、結果が実際に変化したアイテムに対してのみ再計算されます。パラメータを使用していないステップは再利用されます。

### Execution

How the step's work is spread over the cluster. Every field has a default; leave them empty until a step is too slow or uses too much memory. The full explanation, with examples for models and GPUs, is in [Running on Ray](/docs/running-on-ray).

| Field | Default | What it does |
|---|---|---|
| **Strategy** | `ray_tasks` | how the work runs (see below) |
| **Replicas (actors)** | 1 | `ray_actors` only: how many long-lived workers to start |
| **Batch size** | 8 (1 for merge and aggregate steps) | how many items are sent to a worker at once. An operator with `process_batch` gets them together |
| **Max batches in flight** | 16 | `ray_tasks`: at most this many batches of this step run at the same time |
| **Max attempts per item** | 3 | how often an item is tried before it is marked **failed** |
| **CPUs per task** | the operator's value, else 1 | CPUs Ray reserves for each task or actor |
| **GPUs per task** | the operator's value, else 0 | GPUs reserved; `0.5` lets two workers share one GPU |
| **GPU memory per task (GB)** | the operator's value, else none | free GPU memory the step needs: checked before it starts, so a GPU busy with another program stops it with a clear message ([Running on Ray](/docs/running-on-ray)) |
| **Item cache** | on (off for operators marked non-deterministic) | reuse results computed before (see below) |

The three strategies:

| Strategy | What happens | Use it for |
|---|---|---|
| `ray_tasks` | each batch is a separate Ray task, anywhere in the cluster | most steps: stateless work such as parsing, converting, filtering |
| `ray_actors` | **Replicas** workers start once (`setup()` runs once each) and handle batch after batch; they stop when the step is done | steps that load a model or a big resource: load it once, not per batch |
| `local` | runs inside the run's driver process, on a few threads | very small steps, and debugging. No resources are reserved and **Requirements** are not installed |

A source step lists its partitions in parallel Ray tasks; the strategy of a source matters little.

**Retries.** When an item fails, it goes back to the queue and is tried again (by any worker) until **Max attempts** is reached. Then it is marked **failed**, and the items that depend on it are marked **upstream failed**. If a worker crashes (out of memory, lost machine), every item of its batch counts one failed attempt. Pausing or cancelling a run does not use up attempts.

**The item cache.** Before an item is computed, IDCP looks for an earlier result with:

- the same step logic: operator and version (or the same inline code), the same parameters, the same join, context and group settings;
- the same values of the run parameters the step reads: those in its condition or written as `params.x` in its parameters (filter_records `where: amount > params.min`), and **all** run parameters when its code reads `ctx.params`. Other run parameters do not count, so changing one recomputes only the steps that use it;
- the same item key;
- the same input (its content fingerprint).

ある前の実行で存在する場合、項目は**再利用**されます。再度計算されず、そのときに書かれたファイルへのポインタを指します。これが、変更されていないフローの二回目の実行がほぼ即時で完了する理由であり、変更した部分のみが計算される理由です。

| キャッシュ設定 | 影響 |
|---|---|
| **デフォルト（オン）** | できるだけ再利用します。オペレータが非決定的（例: LLM呼び出し）にマークされている場合、デフォルトは**オフ**です |
| **オン** | 非決定的なオペレータでも再利用します。前の実行と同じ結果を得られます |
| **オフ** | このステップを常に計算します |

**実行**設定（戦略、バッチサイズ、リソース）を変更しても、何らかの計算は再実行されません。これらはキャッシュキーに含まれません。フローを変更せずに一度だけ再計算するには、**Recompute from**（再計算から）または**Cache: キャッシュを無視**（ランダイアログで）を使用してください（詳しくは [Runs](/docs/runs) を参照してください）。

YAMLでは、ステップでメモリを予約することもできます: `resources: {memory: 4000000000}`（バイト単位）。値は保存または実行時にチェックされます: `num_cpus`、`num_gpus` および `gpu_memory_gb` は 0 以上の数値でなければなりません。`memory` は正の整数バイトでなければなりません。

### 出力

**結果が保存される場所。** 各アイテムの結果は、フローの **ワークストレージ** 上の実行フォルダに書き込まれます: `runs/<run id>/<step id>/<item key><extension>` (パネルにはパスが表示されます)。キーは入力のフォルダ構造を保持します: `list_files` がファイル `scans/a.pdf` にキー `scans/a` (拡張子を除く) を与えるため、ステップ `ocr` は `runs/<run id>/ocr/scans/a.md` に書き込みます (拡張子はオペレータによって異なります)。分割ステップは、その子を `<item key>/0000.json`、`0001.json` などとして書き込みます。

**出力フォルダに書き込む。** このオプションをチェックすると、ステップのファイルが指定したフォルダに送信され、実行フォルダではなく、そのフォルダに保存されます: ストレージとフォルダを選択してください (**Browse…** は存在するフォルダを表示します)。各実行は、自身のサブフォルダに書き込まれます: `<storage>:<folder>/<run id>/<item key><extension>`。実行フォルダとは異なり、出力フォルダは **実行のクリーンアップ時に削除されません** ため、後で使用する結果に使用してください: リサイズされたテーブル、最終的なエクスポートなど。コピーは行われません: ステップは直接その場所に書き込み、後のステップはそのファイルをその場所から読み込みます。

| | 実行フォルダ (デフォルト) | 出力フォルダ |
|---|---|---|
| パス | `<work storage>/runs/<run id>/<step id>/<key>` | `<storage>:<folder>/<run id>/<key>` |
| 実行のクリーンアップで削除される | はい | いいえ: 必要なくなったときにStorageページで手動で削除してください |
| 適しています | 中間結果 | 保持する結果 |

知っておくとよいこと:
- フォルダは実行パラメータを使用できます。例えば `tables/${params.name}`。
- フォルダはストレージのトップや `runs/` の下にないことが望ましいです (実行のクリーンアップの領域)。ソースステップは出力フォルダを持たず (アイテムのみをリストアップします)、`publish_files` のようなシンクステップも出力フォルダを持たないため (自身のパラメータで書き込みます)。ファイルを作成するステップ (例えば `split_parquet`) にのみ出力フォルダを設定してください。それにより、`publish_files` ステップは必要ありません: ファイルは一度書き込まれ、保持するフォルダに直接保存されます。
- フォルダを変更するとステップが再実行されます。入力が変化していない再実行は、前の実行のファイルを再利用します (その実行のサブフォルダ内)。新しいファイルは書き込まれません。ステップの **Recompute from** を使用して再度書き込みます。
- YAML では、ステップに `output: {backend: cold, path: tables/resized}` を指定します。

**データセットとしてエクスポート (他のフローから読み込むことができます)。** 名前を入力 (例: `ocr-md`) して、このステップの結果を他のフローと共有します。ステップの結果はデータカタログで **エクスポートされた** タイプのデータセットになります。**公開されたバージョンの成功した実行** ごとに、**新しいバージョン** が作成され、ステップの完了アイテムが保持されます。他のフローは `asset_items` ソースステップを使用して読み込み、新しいバージョンが出現したときに自動的に実行を開始できます (以下で説明する **トリガー** を参照してください、[データセット](/docs/datasets)、*エクスポートされたデータセット* を参照)。存在した後、**データセットページを開く** フィールドの下に表示され、バージョンと使用しているフローが表示されます。以前は *データ資産* と呼ばれていました。

| 実行 | エクスポートされたデータセットの新しいバージョンを作成しますか? |
|---|---|
| カレンダーまたはセンサー実行、再実行 "最新の公開バージョン"、または "公開された実行の通り" | 成功した場合、はい |
| 作業コピーのテスト実行 (**エディタの** "実行"、または再実行 "作業コピー")、または **バージョンの公開** 後に作業コピーが公開バージョンと一致した場合 | **いいえ** |
| **サンプル** での実行 (最初のいくつかのアイテム: 部分的なデータ)、または公開バージョンでの実行 | **いいえ** |
| 失敗した実行、または **エラー** の品質チェックで失敗した実行 | **いいえ** |

知っておくとよい点: 各エクスポートには他のフローで使われない明確な名前をつけてください（同じ名前の2つのフローは、1つのデータセット内でバージョンを混ぜてしまいます）。フィールドを空にするとエクスポートを停止します。エクスポートはフローと一緒に保存されるため、**バージョンを公開**する必要があります。

### チェック

ステップのデータに対する品質チェックで、そのステップのすべての項目が完了した後に実行されます。例えば、「少なくとも1行」や「`id` が常に空でない」など。各チェックには **重み（severity）** があり、*error* は実行を失敗させ（そのエクスポートされたデータセットの新しいバージョンが作成されません）、*warning* はただ報告します。詳しくは下記の「品質チェック」をご覧ください。

## 他のステップの結果を使用する（lookup）

通常、ステップは自身の入力のみを認識します。**lookup** は、それに加えて、**他のステップ**の完了した結果をステップに提供します。例えば、データから計算された制限、注文の顧客、または小さなテーブル全体を結合するなど。lookup ステップが完了した後にこのステップが開始され、各項目はその結果の一部を受け取ります：

| マッチ | 各項目が受け取る内容 | lookup ステップは | 条件に | コードに |
|---|---|---|---|---|
| **group**（デフォルト） | 項目のグループ（aggregate の **group by** の値）ごとの集計結果 | 一個の集計ステップ | `lookup.threshold` | `ctx.lookup["threshold"]` |
| **field** | lookup 項目のキーが項目の **On** の値（例: `customer_id`）と一致するフィールド | このステップの下流にないステップ（スプリットではない） | `lookup.discount` | `ctx.lookup["discount"]` |
| **all** | lookup ステップのすべての項目、ワーカーごとに一度読み込まれる | このステップの下流にないステップ（スプリットではない）；最大50,000行、200MB | — | `ctx.lookup`（テーブル、詳しくは下記を参照） |

YAML では `lookup: threshold` はマッチグループの短い表記であり、他のモードはマッピングとして記述されます：

```yaml
lookup: threshold                                              # group: the aggregate's result for the item's group
lookup: {step: customers, match: field, on: customer_id}       # field: the customers item keyed by the item's customer_id
lookup: {step: customers, match: field, on: code, key_field: code}  # field, matching the lookup items' `code` field instead of their key
lookup: {step: customers, match: all}                          # all: every customers item, for the code
```

### マッチグループ: グループごとの制限値を計算

条件 (`when`) は通常、アイテムのフィールドを数値や実行パラメータと比較します: `score < 0.8`, `score < params.threshold`。制限値が**データから計算される必要がある場合**は、**集約**ステップでそれを計算し、条件で**参照**するようにします。

例（`pdf-ocr` フロー）: 同じドキュメントの最良のチャンクよりも明らかに劣るチャンクのみを修正します。

```
chunk ─▶ score ─┬────────────────────────────▶ correct   when: score < lookup.threshold
                └─▶ threshold (chunk_threshold,            lookup: threshold
                     group_by: doc)  ── one threshold per document ──┘
```

1. `score`の後に`chunk_threshold`という集計を追加します。**入力 → グループ化**は`doc`（ドキュメントごとに1つの結果：そのドキュメントの2番目に良いスコアの平均値を`factor`倍します）。
2. フィルタリングするステップ（`correct`）の**入力 → ロックアップ**で`threshold`（**一致**: グループ）を選択します。
3. 条件は`score < lookup.threshold`です。

各チャンクに対して、プラットフォームはそのチャンクのドキュメントの`threshold`の結果を使用します（ロックアップステップの`group_by`値、ここではチャンクの`doc`フィールド）。ロックアップステップに`group_by`がない場合、すべての項目は同じ単一の結果を使用します。条件を満たすチャンクは計算され、満たさないチャンクは**スキップ**され、変更なしにそのまま通過します。

### 一致フィールド: 一致するキーを持つ項目

各項目が他のステップの**1つの項目**を名前付ける場合に使用します。例えば、注文がその顧客を名前付ける場合です。例: 注文ごとに1つの項目（`order_id`、`customer_id`、`amount`）があり、`profiles`というステップで顧客ごとに1つの項目があり、顧客ID（`c1`、`c2`など）でキー付けされており、その結果には`credit_limit`と`segment`というフィールドがあります。顧客の信用枠を超えた注文のみをレビューします。

```yaml
review:
  operator: http_request          # any step that handles items one by one
  inputs: [orders]
  lookup: {step: profiles, match: field, on: customer_id}
  when: amount > lookup.credit_limit
```

For each order, the platform finds the `profiles` item whose **key** equals the order's `customer_id` (from its fields, else its meta) and hands its fields over as `lookup`. A number finds the same key written as text (`17` finds `"17"`). When the lookup items carry the id in a field rather than in their key (e.g. aggregate groups, whose keys replace `/` with `_`), add `key_field: <that field>`; if two lookup items have the same value, the first in key order wins.

### Match all: a whole small table for the step's code

Use it when the code needs **every** item of another step, typically a small table to join with. The standard operator **`join_records`** does exactly that (see [Standard operators](/docs/standard-operators)): the bundled flow `example-lookup-join` adds each order's customer to the order rows:

```yaml
customers:
  operator: datasource_read
  params: {datasource: crm-mongo, target: customers}
join:
  operator: join_records
  inputs: [orders]                                  # pages of order rows
  lookup: {step: customers, match: all}              # every customers item, loaded once per worker
  params: {on: customer, how: left, columns: [name, segment, discount, industry]}
```

There is no `lookup.<field>` per item with match all, so conditions cannot use it (refused when you save). Your own code reads it as `ctx.lookup` (see [Writing operators](/docs/writing-operators)).

### Good to know

- The step starts when the lookup step **and** its input have finished: it needs the whole result first.
- The lookup is part of each item's **cache key**. Group and field: when an item's lookup result changes, that item is decided and computed again, the others are reused. All: the whole lookup side counts, so **any** change there (one customer more, one changed) computes **every** item again.
- Any field of the lookup result can be used: `lookup.threshold`, `lookup.chunks`, … A lookup is for steps with **one input** that handle items one by one (not sources or aggregates).

### Pitfalls

- **No match skips.** An item without the value (no `doc`, no `customer_id`) or without a matching lookup item gets an empty lookup, so a condition on `lookup.…` is false and the item is **skipped** (passed on unchanged). Without a condition it is computed, with an empty `ctx.lookup`.
- **Size limit of match all.** Every worker holds the whole lookup side in memory, so it may have at most **500,000 rows** and **200 MB** of files. A larger one fails the step's items with *lookup "…" is too large for match all*; use match field (one item each) or make the lookup step's result smaller.
- The lookup step must **not** be downstream of this step, match group needs an **aggregate**, match field needs **On**, and a split step cannot be looked up (its children belong to the next steps): look up the step after it.
- Using `lookup.…` in a condition without choosing a lookup step is refused.

## 保存、実行、公開

ツールバー: バージョンセレクター、ビュー切り替え（キャンバス / スプリット / YAML）、自動レイアウト、関連フロー、削除、**保存**、**バージョンを公開**、**実行**。バッジはフローに問題があるかどうか（「2つの問題」）または「有効」であることを示します。

1. **保存**は作業コピーを保持します。自動的に実行されることはありません。
2. **実行**は、デフォルトでは画面に表示されている内容（保存された後）を実行します。フローに公開されたバージョンがある場合、実行ダイアログでそのバージョンを実行することもできます。実行ダイアログの**サンプル**を使用して、最初のいくつかの項目のみを試すことができます。
3. 修正、保存、再度実行: 変更されていないステップは**キャッシュから再利用**されるため、変更した部分のみが計算されます。
4. 完了したら**バージョンを公開**します: スケジュールとセンサーがこのバージョンを実行します。次のバージョンのために作業コピーを続けて編集してください。

### 作業コピーと公開されたバージョン

フローには1つの**作業コピー**と任意の数の**公開されたバージョン**（v1、v2、…）があります。

| | 作業コピー | 公開されたバージョン |
|---|---|---|
| 作成方法 | **保存** | **バージョンを公開** |
| 変更可能 | 保存ごとにはい | いいえ |
| 実行方法 | エディタの**実行**（テスト実行） | スケジュール、センサー、エディタの**実行: 公開されたバージョン v3**、**再実行 → 最新の公開されたバージョンを使用** |
| エクスポートされたデータセットのバージョンを追加 | いいえ | 実行が成功したときにはい |
| オペレータの`draft`を使用可能 | はい | いいえ |

バージョンセレクターの隣にあるバッジは、現在の状態を示します: 「14:02 保存 · 公開されていない」、「14:02 保存 · v3 にはまだ含まれていない」、「v3 と同一」、または「未保存の変更があります」。

**バージョンを公開**は「何が変更されましたか？」と尋ねます（短いメッセージ、例: 「スコア閾値を上げる」）し、画面に表示されている内容を次のバージョンとして作成します。最新バージョンから何も変更されていない場合、「バージョン3以降に変更はありません」というメッセージが表示され、新しいバージョンは作成されません。フローにはエラーがなければなりません。

古いバージョンを確認するには、**バージョンセレクター**で選択します。開くことによって何の変更も行われません。その後、**保存**をクリックして作業コピーにします。これにより、そのバージョンから作業を再開できます（例: 不良な変更を元に戻すために、その後再度**バージョンを公開**します）。**バージョンを公開**した後、作業コピーは新しいバージョンそのものです。

古い実行は常に実行されたときのフローの正確な状態を表示します（グラフとコードは保持されます）。

### 2人で同じフローを編集する

ロックは存在しません：誰でもフローを編集できるため、他の人が編集している間にも同時に開いて保存できます。一方が他方の作業を上書きしてしまうのを防ぐため、編集画面を開いたときにそのコピーが最後に保存された時間を記憶しています。

- **他の人が**あなたが開いた後でフローを保存した場合、**保存**と**バージョンを公開**のボタンは停止し、以下のようなメッセージを表示します：*「(誰か) が (時間) にこのフローを保存しました。上書きしますか？」*
  - **上書き**: 画面に表示されている内容が他の人の変更を上書きします。
  - **キャンセル**: 何も保存されません。ページをリロードして他の人のバージョンを確認し、再度変更を行ってください。
- 他の人が15分以内にフローを保存した場合、その旨の通知が表示されます：まだ他の人が編集している可能性があるため、事前に確認してください。
- 自分が保存した場合でも、他の人の保存をトリガーすることは決してありません（複数のブラウザタブからも同様です）。

古い実行履歴は、実行された時点のフローの状態を正確に表示します。**関連フロー**（ツールバー）は、このフローにデータを供給するフローおよびこのフローが供給するフロー（エクスポートされたデータセットを通じて）を表示します。

## 実行パラメータ: 1つのフロー、多くの入力

フロー（または編集・保存して）を別のフォルダで実行するのではなく、**パラメータ**を指定してください。

1. **フロー設定 → 実行パラメータ → パラメータを追加**: 名前（`folder`）、タイプ（*Folder* はストレージをブラウズできます）、デフォルト値、説明を指定します。
2. ステップ内で `${params.folder}` として使用します（例: `list_files` → `prefix`）。
3. **実行**: ダイアログはパラメータごとに1つのフィールドを表示し、入力とチェックを行います（数値は数値でなければなりません）。この実行のために値を変更するだけで、フローはデフォルト値を保持します。
4. **プリセット**: **Save as preset…** で値のセットを名前（"High quality folder"）で保存します。次回は **Preset** リストから選択します。

各実行はパラメータを記録します。**再実行**は同じパラメータを使用します。スケジュールとセンサーはデフォルト値を使用します。

**名前**: 英字、数字、`_` で構成され、数字で始まってはいけません（`folder`、`min_score`）。2つのパラメータは同じ名前を共有できません。YAMLでも同じルールが適用されます。`${params.…}` として使用できない名前は、フローでエラーになります。

**デフォルト値**: タイプに合致する必要があります（*Number* は数値、*True / false* は `true` または `false`、*Text* および *Folder* はテキスト）。スケジュールとセンサーはデフォルト値を使用するため、保存時に型が間違っているデフォルト値はエラーになります。

**タイプ**:

| タイプ | 保持する内容 | 例のデフォルト値 |
|---|---|---|
| **Text** | 任意のテキスト | `invoices` |
| **Number** | 数値; 数値でない場合は実行が拒否されます | `0.8` |
| **True / false** | チェックボックス | `false` |
| **Folder (ストレージ)** | ストレージバックエンド内のフォルダパス、**Browse…** でブラウズ可能 | `incoming/batch-07` |
| **JSON** | リストまたはオブジェクト | `["*.pdf", "*.png"]` |

どこで使用するか:

| 使用場所 | 書き方 |
|---|---|
| ステップのパラメータ | `${params.folder}` |
| 条件 (`when`) | `score < params.threshold`（`${}` は不要） |
| 自分のオペレータのコード | `ctx.params["folder"]` |

**プリセット**の詳細: プリセットは、フローに一度保存された名前のついた値のセットです（フローのバージョンには含まれません）。プリセットを選択するとフィールドが自動的に埋まり、その後フィールドを変更するとその値は一時的な値に戻ります。ゴミ箱アイコンで選択したプリセットを削除できます。1つのフローに最大50個のプリセットを保存できます。フローを編集できるユーザーのみが保存または削除できます。

例: フローはスキャンされたフォルダを変換します。パラメータは `folder`（Folder、デフォルト `incoming`）と `dpi`（Number、デフォルト `200`）です。ステップ `files` は `list_files` で `prefix: ${params.folder}` を使用し、ステップ `ocr` は `dpi: ${params.dpi}` を使用します。別のバッチで高品質に実行するには、**実行**をクリックし、`folder` を `incoming/batch-08` に、`dpi` を `300` に設定し、次回のために **Save as preset…** で "High quality" を保存します。

注意点:

- **Folder** の値は**パス**のみで、どのストレージにいるかはステップの `backend` パラメータで決定されます。**Browse…** はパラメータを使用するステップのストレージを開きます。**フロー設定**でストレージを切り替えると、それらのステップの `backend` も設定されます。実行ダイアログではストレージは固定です。
- ステップで `${params.x}` として使用しているパラメータを削除またはリネームすると、保存または実行時に拒否されます（"${params.x} is not a flow parameter"）。使用していない `params.x` に依存する条件も拒否されます。
- デフォルト値の変更は**保存**（およびスケジュールとセンサーの場合は**バージョンを公開**）後にのみ有効になります。
- フローにない実行パラメータは実行開始時に拒否されます（"unknown run parameter(s) …"）: 拼写を確認してください。以前の実行の**再実行**は、選択したバージョンがもはや持たないパラメータを無視します。

## インラインロジック: フロー内のPython

すべてのロジックがオペレータとして扱われるわけではありません。**インラインロジック**とは、フローの1つのステップ内で直接Pythonを記述したもので、名前を選ぶ必要も、バージョンを公開する必要もありません。一時的な処理（フィールド名の変更、形式の修正、簡単なフィルタなど）に使用してください。他のフローでも利用できる場合は、**オペレータ**として作成してください。

| | インラインロジック | オペレータ |
|---|---|---|
| 保存場所 | このフロー（一緒に保存され、公開されたバージョンとともにバージョン管理される） | オペレータライブラリ |
| 他のフローでの再利用 | なし | あり |
| 自身のバージョン、取り下げ、使用先 | なし | あり |
| コード | 同じPython: `flowsdk`, `process`, `params`, `input_kind`… | |

### インラインステップを追加する

1. 編集画面の左パネルで、**New inline logic（新しいインラインロジック）**を展開します。
2. キャンバスに7つの開始ポイントのいずれかをドラッグします：

| 開始ポイント | 開始元 | 用途 |
|---|---|---|
| **インラインステップ（1件ずつ）** | `process(value, ctx)` | 1件入力、1件出力（`map`） |
| **インラインステップ（バッチごと）** | `process_batch(values, ctx)` | 1件入力、1件出力（バッチごとで処理し、モデルやベクトル化コードとの組み合わせで高速） |
| **インラインスプリット（1 → 複数）** | `shape = "split"`、`yield` 子ステップ | 1件を複数に分割（ドキュメントをチャンクに分割） |
| **インラインマージ（複数 → 1、スプリットの後）** | `shape = "merge"` | 1つの親の子ステップを1件に戻す（チャンクをドキュメントに戻す）；**入力 → グループの**をスプリットステップに設定 |
| **インライン集約（すべてまたはグループ → 1）** | `shape = "aggregate"` | すべての項目に対して1件、またはグループごとに1件（**入力 → グループで**）：合計、レポート、結合されたテーブル |
| **インラインソース** | ソースクラス | フローの項目を自分で生成 |
| **インラインシンク（外部に書き込む）** | `shape = "sink"` | 各項目を実行の外のシステムに書き込む（API、`ctx.datasource`を通じたデータベースなど） |

3. 他のステップと同じように接続します（上のボックスからドラッグして接続）。
4. ボックスを**ダブルクリック**（または**ロジック → コード編集**）してコードを開きます。各開始ポイントにはコメント付きの小さな動作例が含まれています；必要に応じて変更してください。

コードダイアログ：左側はエディタ、右側は**クラス**（空欄は唯一の`Operator`サブクラス）と契約の要約（1件ごとの処理、Rayコードなし、戻り値、小さな数値はフィールドに変換）が表示されます。**完了**でステップ内のコードを保持し、**保存**でフローを保存して保持します。

ステップの**ロジック**タブでは、オペレータ同様に**依存関係**（pipパッケージ、1行ずつ）をリストすることもできます。

### 例: 大きなファイルの名前のみを保持

`info` (from [Your first flow](/docs/your-first-flow)) の後で、**Inline step (per item)** をドラッグし、`info → it` に接続し、次のように記述します:

```python
from flowsdk import Operator, param

class BigName(Operator):
    input_kind = "json"
    output_ext = ".json"
    params = {"min_kb": param(50, description="Smallest size kept, in KB")}

    def process(self, info, ctx):
        kb = info["size"] / 1024
        return {"name": info.get("name", ""), "kb": round(kb, 1), "big": kb >= self.p["min_kb"]}
```

**Save**, **Run** with **Sample** `3` to try it on three files, look at the items, fix, run again. Its parameter `min_kb` appears on the step's **Params** tab like any operator's.

### From inline to operator, and back

- **Promote to operator…** (in the code dialog): give a name, a version (proposed) and a description, tick **use it in this step**, **Publish**. The code becomes a custom operator in the library, and the step now uses `name@version` instead of the inline code. Other flows can use it from now on.
- **Duplicate as inline step**: double-click a step that uses an operator to read its code; this button copies the code into the step as inline logic, so you can change it for this flow only (the operator itself is untouched).

Good to know: inline code is cached like an operator (changing the code recomputes that step and the ones after it); anyone who can open the flow can read it; a published flow version keeps the inline code it had.

## Flow settings

Click an empty spot on the canvas: the right panel shows **Flow settings**, everything that belongs to the flow as a whole rather than to one step.

| Setting | What it does | Saved |
|---|---|---|
| **Owner** | the person responsible for the flow; others open it read-only (with **Save as my copy**). **Change owner** is for admins | at once |
| **Co-editors** | people who may edit, save, publish and run the flow besides its owner (see **Owner and co-editors** below). Set by the owner or an admin | at once |
| **Name**, **Description** | how the flow is listed and found in search | at once, when you leave the field |
| **Docs link** | where people read about the flow: a docs page (`/docs/<page>#<section>`) or a web address (`https://…`). The **Docs** button in the Flows list and in the editor's toolbar opens it; the flows that ship with IDCP have one | at once, when you leave the field |
| **Run parameters** | named values that steps use as `${params.name}`; each run may change them | with **Save** (part of the flow version) |
| **Work storage** | where this flow's runs write their step outputs (`runs/<run id>/`) | with **Save** (part of the flow version) |
| **Tolerated failed items** | the share of a step's items (0 to 50 %) that may fail without failing the whole run | with **Save** (part of the flow version) |
| **Triggers** | start runs by themselves: on a schedule, or when an exported dataset gets a new version | at once |

Run parameters are explained above, work storage in [Storage](/docs/storage).

"With **Save**" means: the working copy has it after Save, test runs use it at once, and schedules and sensors use it after **Publish version**.

### 作業用ストレージ

このフローの各実行がステップ結果を書き込むストレージバックエンドは、`runs/<run id>/` フォルダです。理由がある限りは **プラットフォームデフォルト** を維持してください。デフォルトは管理者によって設定されています（初期状態では `warm` です）。

フローが大量のデータを書き込む場合（大容量で安価なバックエンドを使用する）または高速性が求められる場合（クラスターに近い高速なバックエンドを使用する）には、別のバックエンドを選択してください。この選択は **新しい** 実行に適用されます。以前の実行は、ファイルを現在の場所に保持します。キャッシュから**再利用される**結果はコピーされません。それらは、それらを計算した実行のフォルダに残ります。

スペースを空けるには、古い実行のファイルを削除してください：[Runs](/docs/runs) と [Storage](/docs/storage) を参照してください。

### 所有者と共同編集者

フローには **1人の所有者** と、オプションで **共同編集者** のリストがあり、チームが同じフローを編集できるようにします。所有者が不在の場合でも誰もブロックされません。

| 誰 | できる |
|---|---|
| **所有者** | すべて: 編集、保存、公開、実行、実行の制御、削除、共同編集者の選択。フローの担当者 |
| **共同編集者** | 編集、保存、公開、実行、実行の制御（所有者と同様）。ただし、フローの削除、権限の移管、共同編集者のリストの変更はできません |
| **管理者** | すべて |
| **その他** | 読み取り専用で開く、実行しない。**Save as my copy** は、自身のフローを作成します |

共同編集者を追加するには、フローを開き、キャンバス上の空いている場所をクリックし、**Flow settings → Co-editors** で人のユーザーIDの一部（例: `jsmith`）を入力し、選択します（選択できるのはアクティブなエンジニアと管理者のみ）。すぐに保存されます。名前の横にある **×** をクリックして誰かを削除できます。フローには最大50人の共同編集者がいます。

- 管理者がフローを新しい所有者に移管する場合、前の所有者は共同編集者として残されます（必要なければ削除してください）。
- 2人が同時に同じフローを編集している場合、**同じフローを編集する2人のユーザー** で説明されている警告で保護されます。
- **Flows** リストは所有者を表示し、共同編集者がいる場合は "+2" を表示します（ホバーで名前を確認できます）。**Mine** フィルターは、所有しているか共同編集しているフローを表示します。

### 許容可能な失敗項目

デフォルトでは（0 %）**1つの失敗項目で実行が失敗します**。これは安全な選択肢ですが、大量の不完全な入力（数千のスキャンファイル、そのうちいくつかが破損しているなど）の場合、実行が常に成功しないことになり、エクスポートされたデータセットの新しいバージョンも作成されません。

**許容可能な失敗項目**を設定して、受け入れ可能な失敗率を指定してください。例えば `1`（%）:

- これは**各ステップごとにチェックされます**：1,000項目のステップでは、最大で10項目が失敗（または入力が失敗したためスキップ）する可能性があります。実行は最悪のステップを確認します。
- **許容範囲内であれば**、実行は**黄色の警告メッセージ**とともに成功します（「3項目が失敗しました…で成功しました」など）。そのエクスポートされたデータセットは通常通り新しいバージョンが作成されます。失敗した項目は結果に含まれません。
- **どのステップでも許容範囲を超えた場合**、実行は以前と同じように失敗し、何も公開されません。赤いメッセージはそのステップを示します。例えば「step unz: 1 of 3 item(s), 33.3 %; tolerated: 5.0 %」など。
- どちらの場合も、失敗した項目は実行の**Items**タブにリストされ、エラーも表示されます。**失敗した**実行、または許容可能な失敗項目で成功した実行の場合、**失敗項目を再試行**すると、それらの項目が再度試行されます。再試行後、実行は再度確認されます。

小さな値（数%程度）にして、欠損項目が許容可能なフローでのみ使用してください。許容可能な最大値は50 %です。YAMLでは `execution.max_failed_ratio` とし、分数で指定します：`0.01` は1 %です。

知っておくとよい点：**集計**ステップでは、入力ステップの失敗率が許容範囲内であれば、成功した項目のみが処理されます。許容範囲を超えた場合、または許容範囲が設定されていない場合、**すべてのグループが upstream failed** とマークされます。（**マージ**ステップでは、1つの子が失敗した項目のみが失敗します。）

### データ品質チェック

実行が成功しても、不良データを生成する可能性があります：空のテーブル、欠損値、行数の急激な減少など。**品質チェック**はこのような問題を検出します。これらは**オプション**です：チェックがなければ、ステップは以前とまったく同じように動作します。チェックはステップの**チェック**タブで見つかります。**データ品質 → チェック結果**では、使用中のすべてのチェックとその最新の結果が一覧表示されます。

**チェックの仕組み。**

1. 実行のすべての項目が完了した後、プラットフォームはステップのデータを一度読み込みます：その出力行、またはデータソースに書き込むステップ（`datasource_write`）の場合、書き込んだ行。行内のデータはテーブル、JSON、JSON Lines、CSV、Parquet、ORCなどであり、PDFなどのファイルは行を持たないためチェックできません：このようなファイルを持つステップでは、すべてのチェックで*チェックされていない*と表示されます。チェックは実行がすでに失敗している場合は実行されません。
2. 各チェックは**通過**、**失敗**、または**チェックされていない**（データを読み込めなかった）のいずれかの結果を返します。
3. 重大度が**エラー**のチェック（またはチェックが実行できなかった場合）は、**実行を失敗**させ、その理由が実行のエラーに記録され、実行のエクスポートされたデータセットには**新しいバージョンが作成されません**。重大度が**警告**のチェックは、**実行は成功**しますが、警告を報告します。
4. 結果は実行のページ（**品質チェック**）に表示されます。失敗は実行を開始した人、データの所有者、管理者に通知されます（通知 `check.failed`）。

実行中に書き込まれたテーブルは戻せません：チェック失敗はあなたに通知しますが、書き込みを元に戻しません。

チェックを追加するには：**チェック → チェックを追加**。初期値は*少なくともN行*（最小値1、重大度*エラー*）です。チェックの種類を変更し、フィールドを入力（表を参照）し、重大度を選択します。削除するには、チェックのアイコンをクリックします。

数値（行数、割合、最小/最大値）を持つルールには、限界の隣に小さなオプションの**警告を出す**ボックスがあります：これを埋めると、限界を越える前に警告を出し、限界を越えた場合のみ失敗します（例：1行未満で失敗、1000行未満で警告）。チェックの種類セレクトリストには、チームの**チェックルール**（*公式ルール*と*カスタムルール*に分類）が表示されます：これらは**データ品質 → チェックルール**で作成されたプリセットと条件です。[チェックルール → 1つのチェックで警告限界とエラー限界](/docs/check-rules#a-warning-limit-and-an-error-limit-in-one-check) と [チェックルール：プリセットと式ルール](/docs/check-rules#check-rules-presets-and-expression-rules) を参照してください。

**チェック。**

| チェック | 通過条件 | 入力項目 |
|---|---|---|
| **少なくともN行** | データに少なくとも*最小値*の行がある | 最小値 |
| **常に空ではない** | すべての行がフィールドに値を含んでいる（欠損値、null、または空白ではない） | フィールド |
| **一意** | フィールドの値が2つの行で重複していない（空の行は無視される） | フィールド |
| **許可された値のみ** | フィールドに記録されている値はリストに含まれている | フィールド、許可された値（`a, b, c`） |
| **範囲内** | フィールドの数値が最小値と最大値の間にある | フィールド、最小値と/または最大値 |
| **空の値が少ない** | 最大でこの割合の行がフィールドを空にしている | フィールド、最大割合（％） |
| **行数の大きな減少がない** | 最後の公開バージョンの成功した実行からの行数がこの割合以上減少していない | 最大割合（％） |
| **テキスト長さ** | テキストが最小値と最大値の間の文字数である（空のテキストや巨大なトレーニングサンプルがない） | フィールド、最小値と/または最大値 |
| **チャット形式** | フィールドが会話である：`role`（system、user、assistant、tool）と`content`を持つメッセージのリスト | フィールド |
| **個人データが少なめ** | 最大でこの割合の行にメールアドレス、電話番号、または支払いカード番号が含まれている | 最大割合（％）；フィールド、またはすべてのテキストフィールドで空 |

Good to know:

- **No big drop in rows** は、*公開*されたバージョンの最後の成功した実行と比較します（テスト実行とは比較しません）。
  増分読み取り（ウォーターマーク）には使用しないでください：それらは新しい行のみを読み取り、行数が増減します。
- チェックは**すべての行**を読み取ります（ステップ内のすべてのチェックに対して1回のパスで）、そのため非常に大きなデータでは実行の終わりに時間がかかります。
- テスト実行（ワーキングコピー）もチェックを実行しますので、チェックを試すことができます。ただし、データの品質履歴にはのみ公開された実行がカウントされます。

すべてのルールについては、[Check rules](/docs/check-rules) で詳細な説明と例、および使用するタイミングが記載されています。

**深刻度の選択。** *エラー*は不良データを停止します：実行が失敗し、そのエクスポートされたデータセットには新しいバージョンが作成されません。*警告*はただ通知します。良い出発点としては、次のステップが生き残れないようなこと（空出力、IDの欠如、壊れたチャットフォーマットなど）には*エラー*、"異常な見た目"（行数の減少、通常より多くの空値など）には*警告*を使用し、その正常なレベルがわかれば警告をエラーに変更してください。

YAML ではステップのチェックは次のようになります（シェアは割合：`0.05` は 5 %；`severity` はデフォルトの `error` または `warn`；`warn` にはオプションの警告限界が設定されます；チェックルールは `rule` と `version` で名前とバージョンを指定します）：

```yaml
steps:
  clean:
    operator: my_cleaner
    inputs: [read]
    checks:
      - { check: min_rows, args: { min: 1 }, warn: { min: 1000 } }
      - { check: not_null, args: { field: id } }
      - { check: max_empty, args: { field: text, ratio: 0.05 }, severity: warn }
      - { rule: amount-not-negative, version: 1 }
```

データカタログは、データセットに対して**チェック**（そのページ → **品質**）も保持できます。これらは、公開された実行がそのデータセットを書き込むたびに実行され、どのフローからでも実行されます。データセットのチェックは、この実行の行ではなく、**全体のデータセット**を対象にすることができます。また、**チェックを今すぐ実行**するか、スケジュールで実行できます。ステップのチェックは常にそのステップの行を対象とし、`scope: dataset`をステップに指定することは拒否されます。詳しくは、[データセット](/docs/datasets)をご覧ください。

## トリガー

トリガーは、誰も「実行」ボタンを押さなくてもランを開始します。トリガーには2種類があり、フローはどちらか、あるいは両方、あるいはどちらも使用しないことができます。

両方のトリガーに共通するルール:

- トリガーされたランは、フローの**最新の公開バージョン**を使用し、ワーク中のコピーは使用しません。公開バージョンが存在しないフローはトリガーできません（何も開始されず、APIログにその理由が記録されます）。したがって、**バージョンを公開**する必要があります。
- トリガーされたランは、ランパラメータの**デフォルト値**を使用します（手動で開始されたランにはプリセット値と一時的な値が使用されます）。
- トリガーは**変更した直ちに保存**されます：保存または公開する必要はありません。チェックボックスをチェックまたは外すことで、トリガーをオンまたはオフにできます。
- トリガーされたランは他のランと同じように扱われます：**実行**ページに表示され、*schedule* または *sensor* として開始方法が表示され、キャッシュを再利用し、一時停止、再実行、削除が可能です。
- プラットフォームは**10秒ごとに**トリガーをチェックするため、ランはそのスケジュール時間から最大10秒後に開始されます。
- トリガーは同じフローの前のランがまだ実行中であることを待つことはありません：次のランが予定されているときに前のランがまだ実行中でも、両方のランが実行されます。十分な時間を確保するスケジュールを選択してください。
- トリガーされたランには、**ユーザーごとの同時実行ランの制限**（**管理 → 設定**）は適用されません。

### サーチェド (cron)

フローを固定の時間に実行します。これは**cron式**で表され、スペースで区切られた5つのフィールドで構成されます。

```
┌ minute        (0-59)
│ ┌ hour        (0-23)
│ │ ┌ day of month (1-31)
│ │ │ ┌ month   (1-12)
│ │ │ │ ┌ day of week (0-6, 0 = Sunday)
0 2 * * *
```

`*` は「すべて」を意味します。`*/15` は「15分ごと」を意味し、`1-5` は範囲、`9,18` はリストを意味します。例:

| 表達式 | 実行時刻 |
|---|---|
| `0 2 * * *` | 毎日午前2時00分 |
| `*/15 * * * *` | 15分ごと |
| `0 * * * *` | 毎時、時刻のきっかり |
| `30 6 * * 1-5` | 月曜日から金曜日の午前6時30分 |
| `0 0 1 * *` | 毎月1日の午前0時 |
| `0 9,18 * * *` | 毎日午前9時と午後6時 |

知っておくとよいこと:

- 時間は **プラットフォームのタイムゾーン** で表示されます。これは管理者が **Admin → Settings → General → Time zone** で設定し、cron フィールドの下に UTC オフセットとして表示されます（例: 「UTC+2（プラットフォームのタイムゾーン）」）。新規インストールでは、サーバーのタイムゾーンが使用されますが、インストーラーが別のタイムゾーンを設定した場合はそのタイムゾーンが使用されます。
- スケジュールを有効にした後（または式を変更した後）、最初の実行は **次の一致する時間** に実行されます。すぐに実行したい場合は、**Run** をクリックし、ダイアログで **Run: published version** を選択してください（テスト実行の場合は作業コピーを残しておいてもかまいません）。
- プラットフォームがスケジュール時間にダウンしていた場合、復旧後には **1回だけ** 実行が開始されます。欠損した時間分の実行は行われません。
- 実行不可能な式は、フィールドを離したときに拒否され、その理由が下に表示されます。例: 範囲外の値（`0 25 * * *`）、決して来ない日付（`0 0 30 2 *`、2月30日）、または6つのフィールド（秒フィールドは1分間に複数回実行を開始します）。スケジュールがオフの間、空欄のフィールドは問題ありません。
- スケジュールを有効にするには、フローに公開されたバージョンがある必要があります。スケジュールは最新の公開バージョンを実行します。

#### 例: 夜間のインポート

フローはフォルダ内の新しいファイルを一覧表示し、それらを読み込みます (`folder` はランパラメータでデフォルト値が `incoming` で、`list_files` で `backend: cold` と `prefix: ${params.folder}` で使用されます)。

1. **Run** で構築・テストし、その後 **Publish version** を実行します。
2. フロー設定 → **スケジュール (cron)**: チェックボックスをオンにして `0 1 * * *` を入力します。
3. 毎夜午前1時 (プラットフォーム時間) に、最新の公開バージョンで実行されます。すでに処理済みのファイルは **キャッシュから再利用** されるため、新しいファイルのみが処理されます。

夜間の実行内容を変更するには、フローを編集し、再度 **Publish version** を実行します: 次のスケジュール実行は新しいバージョンを取得します。

### このデータセットが新しいバージョンを受け取るとき (センサー)

**エクスポートされたデータセット** が新しいバージョンを受け取るたびにフローを開始します。これはフローが **チェーン状に接続される** 方法です: 一つのフローがデータを生成し、次のフローがそのデータが存在するたびにそれを消費します。

1. 生成するフローで、共有したい結果を持つステップを選択し、その **Output** タブで **Export as dataset** (例: `scans-md`) を選択し、**Publish version** を実行します。これで、すべての成功した実行で `scans-md` のバージョンが追加されます。
2. 消費するフローで、`asset_items` ソースステップでデータセットを読み込みます (その `asset` パラメータは `scans-md` で、バージョンは空にします)。
3. フロー設定 → **このデータセットが新しいバージョンを受け取るとき** をチェックし、`scans-md` というデータセット名を入力 (またはリストから選択) します。**Publish version** を実行します。

知っておくとよいこと:

- センサーをオンにしても、**既存のバージョンに対して実行を開始しない** ため、そのバージョンを記録し、**次のバージョンを待機** します。現在のデータも処理したい場合は、**Run** → **Run: published version** をダイアログで実行してください (その自身のエクスポートが公開されます)。
- エクスポートされたデータセットがまだ存在しない場合でも、同じことが適用されます: **最初のバージョンはセンサーをアームする** だけで、実行は**2番目のバージョンから始まります**。チェーンに依存する前に最初のバージョンを生成するか、最初の消費実行を手動で実行してください。
- データセット名を変更する場合も同様です: センサーは新しいデータセットの現在のバージョンをアームし、次のバージョンを待機します。
- 名前はフローがエクスポートする名前 (公開済みかワーキングコピーのいずれか) でなければなりません。誤った名前はフィールドで拒否されます。フローは自身がエクスポートするデータセットを監視することはできません: 各実行が次の実行を開始するためです。
- 1つのチェック内で複数の新しいバージョンが出現した場合 (10秒以内)、フローは**最新のバージョンに対して1回だけ実行**されます。
- センサーはフローを開始するだけで、フローが読み込むバージョンはソースステップで設定されます (空 = 最新、これは通常望ましいものです)。
- **公開バージョンの成功した実行** (サンプルではない) だけが新しいバージョンを生成するため、生成フローのテスト実行やサンプル実行は消費者を開始しません。
- データセットページの **Used by** タブでは、新しいバージョンがこのフローを開始するということが **Starts flows** に表示されます。エディタツールバーの **Related flows** ではチェーンが表示されます。

#### 例: バンドルされたチェーン

`pdf-ocr` は `scans-md` を公開し、`doc-stats` はそれを読み込み（`asset_items`）し、`scans-md` が新しいバージョンになったときに実行されます。それぞれの成功した `pdf-ocr` 実行は新しい `scans-md` バージョンを作成し、10秒以内に `doc-stats` が自動的にそのバージョンを処理します。

### トリガーをオフにする

チェックボックスを外します。すでに実行されている実行は継続しますが、新しい実行は開始されません。式またはデータセット名は入力されたままなので、後で再度有効化できます。

## YAML

すべてのフローはYAML（**YAML**または**分割**ビュー）でも表示されます：同じフローをテキストとして編集します。キャンバス上のボックスの位置は別途保持されます。

```yaml
steps:
  files:
    operator: list_files
    params: {backend: cold, prefix: invoices, include: ["**/*.csv"]}
  good:
    operator: filter_records
    inputs: [files]
    params: {where: "amount > 0", format: parquet}
  totals:
    operator: aggregate_records
    inputs: [good]
    params: {by: [category], metrics: {orders: count, total: "sum:amount"}}
exports:
  - {step: totals, dataset: invoice-totals}
```

`exports` により、ステップ `totals` がエクスポートされたデータセット `invoice-totals` として表示されます。以前のバージョンでは `asset:` が `dataset:` の代わりに使われていたが、今でも動作します。

ステップのキーと、それぞれ対応するパネルのフィールド:

| Key | パネルのフィールド | 例 |
|---|---|---|
| `operator` | ロジック → オペレータ、バージョン | `pdf_text`, `pdf_text@^1`, `pdf_text@draft` |
| `code` | インラインロジック: `{source, class, requirements}` |  |
| `inputs` | 入力 | `[ocr]` |
| `join` | 入力 → 結合モード | `zip` (デフォルト) または `union` |
| `when` | 入力 → 条件 | `"score < params.threshold"` |
| `lookup` | 入力 → ロックアップ、マッチ、オン、キーのフィールド | `threshold` (マッチグループ), `{step: customers, match: field, on: customer_id}`, `{step: customers, match: all}` |
| `context` | 入力 → 隣接コンテキスト | `{from: chunk, window: 1}` |
| `group_by` | 入力 → グループ化 | `doc` |
| `part_size` | 入力 → スライスサイズ | `1000` |
| `group_of` | 入力 → 子をマージする | `chunk` |
| `uses` | 入力 → このステップのコードが開くデータソース | `[orders-db]` |
| `params` | パラメータ | `{dpi: "${params.dpi}"}` |
| `strategy`, `replicas`, `batch_size`, `max_in_flight`, `max_attempts` | 実行 | `strategy: ray_actors` |
| `resources` | 実行 → CPU、GPU、GPUメモリ（および `memory`、バイト単位） | `{num_cpus: 2, num_gpus: 1, gpu_memory_gb: 16}` |
| `cache` | 実行 → アイテムキャッシュ | `false` |
| `checks` | チェック | *品質チェック* を参照 |

トップレベルでは、`params`（実行パラメータとそのデフォルト）、`param_info`（型と説明）、`execution.storage`（作業ストレージ）、`execution.max_failed_ratio`（許容される失敗アイテムの比率）および `exports`（エクスポートされたデータセット）があります。

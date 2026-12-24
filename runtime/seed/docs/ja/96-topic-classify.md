# トピック分類: ウェブテキストのトピック
<!-- translation: source=708a2ff9bb5c01bb machine -->

## 用途

**トピック分類**は、大量のテキストファイルの各行に**トピック**を割り当てます。モデルは各テキストを読み込み、24のトピックの中から最も可能性の高い2つのトピックを選び、それぞれの確率を示します。トピックは以下の通りです：成人向け、芸術・デザイン、食事・飲食、ゲーム、健康、歴史、住宅・趣味、工業、文学、政治、宗教、科学・技術、ソフトウェア開発、ソフトウェア、スポーツ・フィットネス、輸送、旅行、犯罪・法律、教育・仕事、ハードウェア、エンターテインメント、社会生活、ファッション・美容、金融・ビジネス。この機能は、コーパスの内容を把握するため、モデルの学習前のトピックの選択や削除、データセットのトピック間でのバランス調整に使用できます。

これは**大量のテキスト**を処理するために設計されています：多くのGPU上で処理されるテラバイト単位のウェブテキスト。IDCPでは、`topic_classify`パッケージから2つのオペレータを使用してフローとして実行します：

- **`topic_tasks`** はファイルを**タスク**に分割し、それぞれ約10万行のピースにします。コピーは一切行いません。
- **`topic_classify`** はGPU上でタスクを分類し、1つのGPUにつき1つのワーカーを使用して、各タスクごとに1つの結果ファイルを出力します。

**Flows**の下にあるフロー**`example-topic-classify`**はこれら2つのオペレータを使用し、その後トピックごとのドキュメント数をカウントします。このフローから開始してください。

### ただの言葉で説明

数十億行のデータを1行ずつ処理するのは遅いため、作業はタスクに分割され、クラスター内のすべてのGPUが同時に自分のタスクを処理します。各GPUにはCPU上の**トークナイザプロセス**が補助としてついており、テキストをモデルが読み取れる数字に変換するため、GPUはテキストを待つことなく動作します。結果は、タスクごとに1つずつ作成される小さなParquetファイルで、ソースデータの各行がどのトピックに属するかを示します。これらのファイルにはテキスト自体は含まれていません。必要に応じて、ソースデータと結合して使用します。

### このページで使用される用語

| 用語 | 意味 |
|---|---|
| **タスク** | 1つのParquetファイルの**行グループ**全体を処理する実行、`target_rows`行（デフォルトでは100,000行）程度。フローの1項目。 |
| **行グループ** | Parquetファイルが保存されるブロック。タスクは常に行グループ全体で構成されるため、1,000,000行の行グループとして保存されたファイルは、1,000,000行のタスクを形成します。 |
| **アクター** | ステップ全体で生き続けるRayワーカー。`topic_classify`は1つのGPUごとに1つのアクターを実行し、モデルを一度読み込み、その後タスクを順番に処理します。 |
| **トークナイザプロセス** | タスクのテキストを読み込み、GPUにバッチ処理でトークンに変換するアクターのCPUプロセス。デフォルトでは1GPUあたり6つ。 |
| **トークン** | 単語の一部で、モデルが読み取る単位。モデルは各テキストの最初の`max_len`トークン（デフォルトでは512トークン）を読み取ります。 |

## 何が必要か

| 必要事項 | どこに配置 | 備考 |
|---|---|---|
| **GPU Ray worker** | Rayクラスター | NVIDIA GPUを搭載し、`idcp-ray-gpu-ocrfix` (1.3.0以降; クラスターは1.3.1を実行) のGPUイメージを実行しており、NVIDIAドライバ580以降が必要です。このイメージにはPyTorch、transformers、tokenizers、xformersが含まれているため、実行開始時に何もインストールしません。[Rayでの実行](/docs/running-on-ray)、*GPU worker* を参照してください。 |
| **モデル** | `cold:models/topic-classifier-nourl` | WebOrganizer/TopicClassifier-NoURLのフォルダで、Hugging Faceが提供する形式で、モデルの独自コード (`modeling.py`, `configuration.py`) を含みます。リリースは`models`フォルダに含まれています: **ストレージ → cold → models → フォルダをアップロード** でアップロードしてください。インターネットからダウンロードされることはありません。 |
| **テキスト** | 任意のストレージバックエンド | テキスト列（デフォルトでは`text`）を持つParquetファイル、またはJSON Linesファイル。例では`cold:nemotron/`以下のNemotronサンプルを読み込んでいます。 |

CPUイメージ `idcp-ray` ではこのステップを実行できません。GPUが必要であり、パッケージのライブラリはパッケージサーバーからインストールする必要があります。

## 例の実行

1. **モデルを確認します。** **ストレージ → cold → フォルダ → models → topic-classifier-nourl** を開きます。ここには `config.json`、重み (`model.safetensors`)、トークナイザーファイル、および `modeling.py` が含まれているはずです。
2. **フロー** `example-topic-classify` を **フロー** で開きます。その手順は以下の通りです：

```
tasks       topic_tasks        every Parquet file under cold:/nemotron → tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (one actor each), 4 tasks at a time → cold:tables/topics/<run id>/
   │
per_topic   aggregate_records  documents and average probability per topic
```

3. **実行します。** 実行パラメータ:

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend`, `prefix` | `cold`, `nemotron` | テキストファイルの場所 |
| `target_rows` | `100000` | 各タスクの行数 |
| `out_backend`, `out_folder` | `cold`, `tables/topics` | 結果ファイルの出力先（各実行ごとにフォルダ） |

事前に設定された**ベンチマーク: cold:/nemotron-bench にある 12 ファイル**は、より大きなデータセットを読み込み、`tables/topics-bench` に書き出すことで、速度を測定します。

4. **確認します。** 実行ページでは、ステップ `topics` がタスクを表示します。そのログには、30秒ごとに通過量のラインが表示されます（*Speed* を参照）。
5. **結果を確認します。** ステップ `per_topic` には、各トピックごとに 1 行があり、`docs`（ドキュメント数）と `avg_prob`（モデルがどれだけ確信していたかの平均）があります。結果ファイルは **Storage → cold → tables/topics/<run id>/** にあります。

この例では、ステップ `tasks` で `exclude` されているフォルダ `Nemotron-Code-Metadata` は省略されています。これらのファイルにはテキスト列がなく、タスクが失敗するためです。

**2回目の実行**では、ファイルが変更されていないタスクは再利用されます（実行のキャッシュ）。つまり、新しいか変更されたファイルのみが再度分類されます。`target_rows` が変更された場合、新しいタスクが作成されるため、すべてのファイルが再度分類されます。

## 2つのオペレータ

### topic_tasks

`backend`/`prefix`（サブフォルダも含む）以下のファイルをリストアップし、`include`に一致するファイルで`exclude`に一致しないファイルを読み込み、各Parquetファイルの**フッター**（各行グループの行数）のみを読み込みます。これによりタスクが生成されます。コピーは一切行われないため、数千ファイルのリストアップでも高速です。

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `backend`, `prefix` | `cold`, 空 | ファイルが保存されている場所 |
| `include` | `["**/*.parquet"]` | 対象のファイル（`**` = 任意の深さ）; JSON Linesの場合は`["**/*.jsonl"]` |
| `exclude` | `[]` | 除外するファイル、例: `["**/stats/**"]` |
| `target_rows` | `100000` | 1つのタスクあたりの行数（全体の行グループを含むため、タスクはやや大きくなる可能性があります） |
| `threads` | `32` | 一度に読み込むフッターの数 |

各タスクは、`part-00000/rg00000-00002`（`part-00000.parquet`の行グループ0と1）などのキーを持つアイテムです。JSON Linesファイルは常に1つのタスクであり、途中から読み込むことはできません。

### topic_classify

**`ray_actors`**という戦略でGPU上で実行されます：**replicas** = 一度に動作するGPUの数、1つのアクターごとに1つです。最もよく変更するパラメータは次のとおりです：

| パラメータ | デフォルト | 意味 |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | IDCPストレージ内のモデルフォルダ |
| `text_col` | `text` | テキストが含まれる列 |
| `keep_cols` | `id` | 結果にコピーされる列、カンマ区切り（`id,url`） |
| `max_len` | `512` | モデルが読み込む各テキストのトークン数：**最も大きな速度調整パラメータ**（小さいほど速いですが、長いテキストは短い開始部分で評価されます） |
| `token_budget` | `131072` | GPUバッチあたりのトークン数：GPUのメモリが不足した場合はこれを下げてください |
| `tok_workers` | `6` | 1つのGPUあたりのトークナイザーのプロセス数 |
| `save_probs` | `false` | すべての24の確率も保存するか |

すべてのパラメータとその内部での動作については、[Standard operators](/docs/standard-operators#topic_tasks-and-topic_classify)、*topic_classify: the topics* を参照してください。コードのステップバイステップの説明は、[Standard operators: how they work](/docs/operators-explained#topic_tasks-and-topic_classify) にあります。

### タスクの分類方法

```
one actor = one GPU
  tokenizer processes (CPU, 6)        GPU loop                  writer
  read the task's text column  ─▶     model in bfloat16,   ─▶   one Parquet file per task
  cut, tokenize, sort by length,      xformers unpadding        into the step's folder
  make batches
```

1. テキストのトークナイズプロセスは全体のタスクを担当します：テキスト列とその行グループの`keep_cols`のみを読み込み、各テキストを`max_len × chars_per_token`文字に切り詰め、トークナイズして長さでソートします。これにより、各バッチは長さがほぼ同じテキストを持ち、パディングにかかるコストが少なくて済みます。
2. GPUループはバッチごとにモデルを実行します。xformers（画像の場合）ではパディングにコストが発生しません。
3. ライターは各タスクの結果をまとめ、ファイルに書き込みます。タスクの項目はそのファイルが保存されたときに完了します。

モデルは**各アクターごとに1回だけ**ロードされます。各マシンはストレージからモデルを**1回だけ**モデルキャッシュ（Rayコンテナ内の`/home/ray/.cache/idfp/models`）にコピーし、そのマシンの他のアクターは同じコピーを使用します。ストレージ内のファイルが変更された場合、次の実行では再度コピーされます。

## 書き出す内容

タスクごとに1つのParquetファイルを出力します（テキストは含まれません）：

| カラム | 意味 |
|---|---|
| *`keep_cols`のカラム* | 例：`id`、ソースファイルからのものです |
| `row_idx` | ソースファイル内の行の番号（0から始まる） |
| `topic_id`, `topic` | 最も可能性が高いトピック：その番号（0–23）と名前 |
| `topic_prob` | モデルがそのトピックである確信度（0–1） |
| `topic2_id`, `topic2_prob` | 次に可能性が高いトピック |
| `probs` | すべての24つの確率、`save_probs`が有効な場合にのみ含まれます |

タスクのファイルは`<out_folder>/<run id>/<file>/rgAAAAA-BBBBB.parquet`の形式で、ソースファイルのパスとその行グループを表します。**テキストの隣にトピックを配置するには**、結果ファイルをソースファイルと結合します：ソースファイルの`row_idx`行は結果ファイルの行に対応します。`keep_cols: id`の場合、`id`で結合することも可能です。

## 速度とサイズ設定

ステップのログは、30秒ごとに `docs/s=… tok/s=… pad_eff=… gpu_busy=…` などの行を表示します:

| 値 | 何を示しているか |
|---|---|
| `docs/s` | このGPUでのドキュメント処理速度: 総行数 ÷ (`docs/s` × GPUs) は、実行にかかる時間の概算になります |
| `pad_eff` | 実際のトークン数 ÷ パディングを含むトークン数: 1に近いほど良い |
| `gpu_busy` | 1に近い場合、GPUが制限要因となっています（望ましい状態です）。明確に1未満の場合、GPUがテキストを待っているため、`tok_workers`（およびそれに伴う`num_cpus`）を追加するか、大きなバッチサイズを使用してください |

実行のサイズ設定方法:

1. **タスク数をカウントする**: 総行数 ÷ `target_rows` で、少なくとも1つずつファイルごとにタスクを割り当てます。小さな行グループは均等なタスクを生成します。1つの大きな行グループとしてファイルを書くと、1つの大きなタスクになります（より小さな行グループに分割するには `split_parquet` を使用してください）。
2. **GPU**: レプリカ数 = 使用したいGPUの数（空いているGPUが少ない場合は、それ以下の数から始めるのが良いです）。タスク数がレプリカ数 × バッチサイズよりも明確に多いようにする必要があります。そうしないと、最後にGPUが空いてしまう可能性があります。
3. **バッチサイズ**（アクターが一度に受け取るタスク数）: トークナイザープロセスがタスクを持つように、少なくとも `tok_workers`（6）を設定してください。
4. **CPU**: ステップのリソースは `num_gpus: 1, num_cpus: 16` です。トークナイザープロセスは `tok_workers × tok_threads` のスレッドを使用します（デフォルトでは12）。これらの値を変更する場合は、`num_cpus` も変更してください。
5. **まず小さな実行を試す**: `prefix` または `include` を1つまたは2つのファイルに指定し、`docs/s` と `gpu_busy` を確認した後で、すべてのファイルを実行してください。

## 他のスタンドアロンプログラムとの比較

このパッケージは **topic_classify** プログラムそのものです: ファイルの読み込み、トークナイズ、バッチ処理、モデル、結果の書き込みなど、すべてのコードが含まれています。そのため、フローは **同じ結果ファイル** を書き出します。違いは以下の通りです:

| | プログラム | IDCP において |
|---|---|---|
| タスク | `make_tasks.py` が Redis キューを埋めます | `topic_tasks` が実行の項目として作成します |
| ファイル | 共有フォルダ (`--data-root`, `--output`) | IDCP ストレージ: 入力フォルダとステップの出力フォルダ |
| タスクの再実行 | 既存の出力はスキップされます | 実行のキャッシュ、リトライ、進捗 |
| インストール | プログラムの `wheels` フォルダ、各マシンごとに | 何もありません: GPU Ray イメージにはすべてのライブラリが含まれています |
| transformers | 4.x だけ | 4.x と 5.x (パッケージは、transformers 5 がこのモデルをロード時に空にした部分を再構築します) |

プログラムの `wheels` フォルダには、GPU イメージとは異なるバージョン（たとえば CUDA 13 用の torch 2.15；イメージには CUDA 12.8 用の torch 2.11 が含まれています）があります。**これらの wheels を Ray ワーカーにインストールしないでください**: それらは、他の GPU オペレータや vLLM が必要とするイメージのライブラリを置き換えてしまいます。結果は同じトピックですが、ライブラリバージョンによって最後の桁の確率が異なる可能性があります。

## Troubleshooting

| What you see | Why | What to do |
|---|---|---|
| A task fails with *KeyError: text column 'text' not in [...]* | that file has no column `text` | set `text_col` to the file's text column, or leave such files out with `exclude` on `topic_tasks`. **file_info** on the folder shows each file's columns. Files with different column names need separate `topic_tasks` → `topic_classify` steps. |
| *model …: no files there* | the model folder in storage is empty or misnamed | upload the model folder to `cold:models/topic-classifier-nourl`, or set `model` |
| The step waits and never starts | no free GPU for the actors | look at **Ray workers** on the Dashboard; lower replicas, or wait for the other runs |
| *GPU … has X GB free … but the step needs N GB* | another program uses the GPU | run again when it is free (see [Running on Ray](/docs/running-on-ray), *GPU memory*) |
| CUDA out of memory | the batches are too large for the GPU | lower `token_budget` or `max_bs` |
| A worker runs out of memory (RAM) | many large tasks held at once | lower `target_rows`, `tok_workers` or `prefetch` |
| The log warns *xformers unpadding disabled* | xformers is missing (not the GPU image) | use the GPU image; without xformers it runs, much slower |
| Slow, `gpu_busy` well below 1 | the tokenizer processes cannot keep up | more `tok_workers` (and `num_cpus`), a larger batch size, or a smaller `max_len` |

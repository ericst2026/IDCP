# レイ上で実行
<!-- translation: source=e0d34416b8aed837 machine -->

You never write Ray code in IDCP. You write an operator for **one item**; IDCP and Ray run many copies of it at once on many machines. This page explains, from the beginning, what happens and what each setting in a step's **実行**タブ changes.

## Rayの5分間

**Ray**は、複数のマシン（**クラスター**）上でPythonコードを実行するシステムで、それらを1台の大規模なコンピュータのように扱います。

| 単語 | 意味 | IDCP（ローカル設定）での対応 |
|---|---|---|
| **クラスター** | Rayが使用できるすべてのマシン | 1台のヘッドノード＋ワーカー（Dockerコンテナ；インストールガイドは2台を起動します） |
| **ヘッドノード** | 実行を調整するマシン：どこで実行するかを知っています | `idcp-ray-head`。Rayに**0つのCPU**を提供するため、タスクやアクターはここに配置されません。実行ドライバーはここに実行されます。Rayダッシュボード: http://localhost:8266 |
| **ワーカーノード** | 実際に作業を行うマシン | `idcp-ray-worker-1`, `idcp-ray-worker-2`、それぞれ**4つのCPU**とGPUなし |
| **CPU / GPUスロット** | ノードが一度にどれだけの作業を受け入れるか：8つのCPUを持つノードは、同時に8つの1CPUのジョブを実行できます | ダッシュボード（**Rayワーカー**）で表示されます |
| **タスク** | Rayがどこかで実行し、その後忘れてしまう1つの関数呼び出し | 1つの**バッチ**のアイテム（戦略 `ray_tasks`） |
| **アクター** | ワーカー上の長生きするPythonオブジェクト；繰り返し呼び出します；ロードしたものを保持します | あなたのオペレータの1つの**レプリカ**（戦略 `ray_actors`） |
| **ワーカープロセス** | ノード上のPythonプロセスでタスクを実行します；Rayは次のタスクのために再利用します | あなたのオペレータオブジェクトが存在する場所 |
| **ドライバー** | IDCPが各実行のために開始する小さなプログラム、ヘッドノード上のRayジョブとして実行されます | バッチをRayに渡し、IDCPサーバーに結果を報告します |

Rayの役割はただ**どこで実行するか**です：タスクやアクターを、要求したCPU/GPUが空いているノードに配置し、空いていない場合はキューイングします。

より多くのワーカー：管理者が `docker compose up -d --scale ray-worker=3` を実行します（3つのワーカー × 4つのCPU = 12つのCPU）。新しいワーカーはクラスターに自動的に参加します；実行が開始されるとすぐにそれらを使用します。

## 設定はどこにあるか

フローを開き、ステップをクリックして、**実行**タブを開きます。最初はすべてのフィールドが空欄になっています：空欄は*デフォルト値*を意味します（フィールド内に灰色で表示されます）。設定はステップごとに属するため、1つのフロー内の2つのステップが非常に異なる方法で実行されることがあります：例えば、安い`list_files`ステップとGPUモデルステップが並んで実行されることがあります。

| フィールド | YAMLキー | デフォルト | 使用するステップ | 何をするか |
|---|---|---|---|---|
| **戦略** | `strategy` | `ray_tasks` | すべて | バッチがコードに到達する方法: `ray_tasks`, `ray_actors` または `local` |
| **レプリカ（アクター）** | `replicas` | 1 | `ray_actors` | ステップが取得する長生きするアクターの数 |
| **バッチサイズ** | `batch_size` | 8（**merge** および **aggregate** ステップでは 1） | すべて | 1回の呼び出しで渡されるアイテム数 |
| **最大同時バッチ数** | `max_in_flight` | 16 | `ray_tasks`, `local` | このステップが一度に実行中またはキューイング中のバッチ数 |
| **アイテムごとの最大試行回数** | `max_attempts` | 3 | すべて | アイテムが`failed`になる前に試行される回数 |
| **タスクあたりのCPU数** | `resources.num_cpus` | オペレータの値、それ以外は 1 | `ray_tasks`, `ray_actors` | タスクまたはアクターが確保するCPU数 |
| **タスクあたりのGPU数** | `resources.num_gpus` | オペレータの値、それ以外は 0 | `ray_tasks`, `ray_actors` | タスクまたはアクターが確保するGPU数 |
| *(YAMLのみ)* | `resources.memory` | なし | `ray_tasks`, `ray_actors` | タスクまたはアクターが確保するメモリ（バイト単位） |
| **タスクあたりのGPUメモリ（GB）** | `resources.gpu_memory_gb` | なし（チェックされない） | `ray_tasks`, `ray_actors` | タスクが開始する前に必要な空きGPUメモリ（チェックされるが確保されない） |
| **アイテムキャッシュ** | `cache` | on（オペレータが`deterministic = False`を指定した場合は off） | すべて | 同じアイテムの以前の結果を再利用する |

レプリカ、バッチサイズ、最大同時バッチ数、最大試行回数は1以上の整数でなければなりません。保存時にそれ以外の値は拒否されます。CPUとGPUは小数（編集画面では0.25単位）で指定可能です。

タブは戦略が使用するフィールドのみを表示します：`ray_actors`の場合に限り*レプリカ*、`ray_tasks`および`local`の場合に限り*最大同時バッチ数*、`local`の場合にはCPUやGPUは表示されません。

ステップの独自の**パラメータ**とオペレータの**バージョン**はスケジューリング方法に影響しません。影響を与えるのは上記のフィールドのみです。

## ステップが実行されるときの流れ

ステップ `clean`（オペレータ `clean_text`）が1,000個のテキストファイルを入力として受ける場合を考えます。

1. **IDCP サーバー** には、`clean` に対して `pending` 状態のアイテムが1,000個登録されます。
2. 実行の **ドライバー** は、**バッチサイズ**（デフォルトは8）ごとにアイテムを **バッチ単位で**  claiming（取得）します。125バッチになります。ドライバーは、アイテムの `size` が大きい順に取得します。これにより、1つの大きなファイルが最後に実行され、実行全体を遅らせるのを防ぎます。
3. ドライバーは一度に **Max batches in flight**（デフォルトは16）のバッチを **Ray** に送信します。
4. **Ray** は、空いているCPUを持つワーカーに各バッチを割り当てます。2つのワーカー × 4つのCPU = 8つのCPUがある場合、**8つのバッチが同時に実行**されます。残りの8つのバッチは Ray のキューに待機します。
5. ワーカーでは、IDCP のホストコードがバッチの入力（最大16個同時に読み込み）を読み込み、アイテムごとに `process()` を呼び出したり、バッチ単位で `process_batch()` を呼び出したりします。出力は書き込まれ、アイテムごとに1つの結果が返されます。
6. ドライバーは結果を報告し、サーバーはアイテムを `done`（または失敗した場合は再試行）にマークし、次のステップのアイテムをすぐに作成します。各バッチが完了するたびに、ドライバーは次のバッチを送信します。

ステップ同士は待機しません。`clean` が最初のアイテムを終了した時点で、次のステップがそれらのアイテムを処理を開始できます（**ストリーミング**）。ただし、**集約**ステップは、入力ステップが完了するのを待つ必要があります。複数のステップが処理を行う場合、ドライバーはフローの順序（先に実行するステップから）で、毎秒ごとにそれらを処理します。

したがって、処理速度は以下のようになります：*アイテム数 ÷ （同時に実行中のバッチ数 × バッチサイズ） × バッチあたりの時間*。1つのファイルが2秒かかる場合、8つのバッチが同時に実行される場合、1,000アイテム ÷ 64アイテム/時間 ≈ 16回 × 16秒 ≈ 4〜5分です。

### ソースステップは異なります

**ソース**ステップ（例: `list_files` または `datasource_read`）は、バッチ処理の入力アイテムを持たないため、2つのフェーズで実行されます。どちらもステップの CPU/GPU を使用した Ray タスクとして実行されます:

1. 1つのタスクがオペレータから**パーティション**を要求します（`list_files` の場合、トップレベルのサブフォルダごとに1つ、さらにトップレベルのファイルも1つ）；
2. 各パーティションごとに1つのタスクがアイテムをリストアップします。**すべてのパーティションが同時に実行されます**。

*戦略*、*バッチサイズ*、*最大同時バッチ数*、*レプリカ数*、*最大試行回数*は、ソースステップには適用されません。リストアップが失敗した場合、実行全体が失敗します（アイテムごとの再試行は行われません：まだアイテムは存在していません）。

## 3つの戦略

**戦略**は、バッチがコードにどのように届くかを決定します。選ぶ際には、*準備（セットアップ）がどれほど費用がかかるか*、*1つのアイテムがどれくらい時間がかかるか*を考慮してください。

### ray_tasks: バッチごとに新しい呼び出し（デフォルト）

```
driver ──batch 1──▶ Ray task ──▶ any free worker ──▶ process(item) × 8 ──▶ results
       ──batch 2──▶ Ray task ──▶ another worker   ──▶ ...
       (up to "Max batches in flight" at once; Ray queues the rest until CPUs are free)
```

- Every batch is an **independent Ray task**. Ray may run it on any worker, and tasks of one step spread over the whole cluster.
- Your operator object is created inside the worker process the first time it is needed, and `setup()` runs then. Ray **reuses** worker processes, so `setup()` usually runs once per process and run, not once per batch, **but this is not guaranteed**: a new process (after a crash, or when Ray starts more) runs `setup()` again. A new run always runs `setup()` again. A worker process keeps the set-up operators of at most 4 steps (`IDFP_MAX_OPERATORS`) and drops the least recently used idle one; so a process that serves more steps runs `setup()` again.
- When the step has no more work, nothing stays reserved: other steps and flows get the CPUs.
- Ray does not retry a task by itself: if it fails, the ledger decides, item by item (see *Max attempts*).
- **Concurrency** = the smaller of *Max batches in flight* and what the cluster can fit (*free CPUs ÷ CPUs per task*).

**Use it for** almost everything whose setup is cheap: reading and converting files, record operations (filter, reshape, aggregate), text cleaning, HTTP calls, database writes.

**Example:** `filter_records` on 5,000 CSV files, each a few MB: ray_tasks, batch size 16, max in flight 32, 1 CPU. That is 313 batches; on 8 CPUs, 8 run at once and 24 more wait in Ray's queue, ready to start the moment a CPU is free.

### ray_actors: 長時間稼働するワーカーで、データを保持します

```
first batch arrives ──▶ IDCP starts N actors (Replicas, fewer if the cluster cannot hold them all); each runs setup() ONCE (e.g. loads a 2 GB model)
driver ──batch 1──▶ actor A ──▶ process_batch(…) ──▶ results ──▶ actor A is free again
       ──batch 2──▶ actor B ──▶ …
       ──batch 3──▶ waits until A or B is free
step finished ──▶ the actors stop and give back their CPUs / GPUs (later steps can use them)
```

- IDCP starts **Replicas** actors for the step when its **first** work arrives (so GPUs are not taken while the step is idle), fewer if the cluster cannot hold them all, and gives each started actor **one batch at a time**.
- `setup()` runs **exactly once per actor**, then the actor handles batch after batch with everything still loaded.
- **Concurrency** = Replicas. *Max batches in flight* is not used.
- If an actor crashes (out of memory, lost node), the items of its batch count one failed attempt (error `worker crashed: …`) and go back to the queue if they have attempts left; IDCP replaces the actor with a new one, which runs `setup()` again.
- The CPUs/GPUs of an actor stay reserved until the step is finished, even between batches. The actors are stopped as soon as the step is finished (and when the run is paused or cancelled).
- Every actor must fit on **one** node: an actor asking for 2 GPUs needs a node with 2 free GPUs.

**Use it for** steps whose setup is expensive: ML models (embedding, OCR, classification, LLMs on your own GPUs), big lookup tables loaded into memory, connection pools that are slow to open.

**Example:** an embedding model on 2 GPUs: ray_actors, replicas 2, GPUs per task 1, batch size 64, operator uses `process_batch`. Each GPU loads the model once and then embeds 64 chunks per call.

**Why not always actors?** They hold their CPUs/GPUs until the step is finished, even when idle, and parallelism is fixed at *Replicas*. For cheap steps, tasks spread better and free the cluster sooner.

**Pitfall:** replicas 4 with 1 GPU each on a cluster that has 2 GPUs. IDCP starts only as many actors as the nodes can hold (here 2) and logs "ray_actors: only 2 of 4 replicas could start (not enough CPUs/GPUs on the cluster); lower Replicas or the CPUs per replica". The step then runs with those 2: an actor gets batches only once it has started. An actor that has not started after 120 s (`IDFP_ACTOR_START_SECONDS`; 600 s for steps with **Requirements**), counted while no other step of the run uses the cluster, is given up. If none started at all, the step's items fail with that message instead of the run hanging. Set *Replicas* × *GPUs per task* (and × *CPUs per task*) to no more than the cluster really has free.

### local: 実行のドライバー内、Rayを使わない場合

```
driver ──batch──▶ a thread inside the driver process (4 threads: IDFP_LOCAL_WORKERS) ──▶ process(item) …
```

- バッチはドライバー内にある小さなスレッドプール **inside the driver** で実行されます：Ray、ワーカー、スケジューリングは一切ありません。ドライバーはヘッドノード上で実行されます。
- プールには4つのスレッドがあり（管理者は環境変数 `IDFP_LOCAL_WORKERS` を使ってこの数を変更できます）、**すべての `local` ステップが共有します**。したがって、一度に最大4つのバッチが実行され、*Max batches in flight* が何を指定しても関係ありません（その設定はプールのキューに待機するバッチの数を制限するだけです）。
- *タスクあたりのCPU/GPU* と *レプリカ数* は無視されます：何も予約されません。
- クラスター全体に分散されません；ここでの重いステップは全体のドライバーを遅くし、ここでのステップがプロセスをクラッシュ（メモリ不足）するとドライバーが停止します。IDCPは新しいドライバーを起動し、実行は停止した場所から再開します。

**使用目的は**：Rayタスクを起動するコストよりも作業が小さいステップ（少数の項目にフィールドを追加するなど）や、**デバッグ**に使用します。エラーとログは実行のログに直接表示されます。

### どちらを使うべきか？

| 質問 | 回答 → 策略 |
|---|---|
| `setup()` は秒単位以上かかりますか（モデル、大きなテーブルなど）？ | はい → **ray_actors** |
| GPUが必要ですか？ | はい → **ray_actors**（通常） |
| 各項目は速く、setupは安価ですか？ | はい → **ray_tasks** |
| すべてのステップが非常に小さく、またはデバッグしていますか？ | はい → **local** |
| まだ決めていない？ | **ray_tasks** |

並べて比較：

| | ray_tasks | ray_actors | local |
|---|---|---|---|
| コードが実行される場所 | 任意のワーカー、バッチごと | ワーカー上のN個の固定アクター | ドライバー（ヘッドノード） |
| `setup()` が実行される回数 | ワーカープロセスと実行ごとに約1回* | アクターごとに1回 | 実行ごとに1回 |
| 一度に実行されるバッチ数 | min(*Max in flight*, 空きCPU ÷ タスクあたりのCPU) | *レプリカ数* | min(4スレッド, *Max in flight*) |
| 予約されるリソース | バッチが実行されている間 | 最初のバッチからステップが終わるまで | なし |
| 適しているケース | 多くのステップ | モデル、GPU、遅いsetup | 小さなステップ、デバッグ |

* ワーカープロセスは最大4つのステップ（`IDFP_MAX_OPERATORS`）のセットアップオペレータを保持し、最も最近使用されていないアイドルのものを削除します。より多くのステップを処理するプロセスは、再度 `setup()` を実行します。

## その他の設定、例を含む

### バッチサイズ

タスクまたはアクター呼び出しあたりのアイテム数。デフォルトは **8** で、**merge** および **aggregate** ステップではデフォルトが **1**（それぞれのアイテムがすでに全体のグループになっているため）です。

- 小さなサイズ（1–4）：各アイテムが大きく、または遅い（例：500ページのPDF、2GBのファイル）。失敗しても再実行する範囲が小さく、作業が均等に分散されます。
- 大きなサイズ（32–256）：各アイテムが速い、またはオペレータが `process_batch` を使用している（モデルが1回の呼び出しで64テキストをスコアリングする方が、64回の単一呼び出しよりもはるかに速い）。
- レジャーは常にすべての **アイテム** を追跡します：バッチ内の1つのアイテムが失敗した場合、そのアイテムのみが再実行されます。`process_batch` を使用した場合、失敗した呼び出しは **1アイテムずつ** 再実行されるため、良いアイテムは依然として成功し、悪いアイテムのみが失敗します（これにより、バッチが頻繁に失敗する場合、1アイテムあたり1回の追加呼び出しが発生するため、遅くなります）。
- 太いサイズは悪影響を及ぼします：256アイテムのバッチは、一度に1つのワーカーのメモリに収まる必要があります。また、ステップの最後のバッチは、他のワーカーが空いている状態で1つのワーカーを忙しくさせることになります。

**目安：** バッチが **5〜60秒** かかるように設定してください。1アイテムあたり2秒 → バッチサイズ4〜16。1アイテムあたり20ミリ秒 → バッチサイズ256。

### 最大同時バッチ数

`ray_tasks`（および `local`）の場合、このステップの同時進行中のバッチ数の上限。デフォルトは **16**。

- これは**上限**であり、目標値ではありません：8つの空きCPUがある場合、最大同時バッチ数16は8つの実行を実行し、Rayのキューに8つを待機状態で保持します（したがって、ドライバーがCPUを待つことはありません）。
- クラスターが大きい場合、この値を上げるべきです：40つのCPUがある場合、最大同時バッチ数16は24つのCPUを空けます。このステップで使用したいCPU数の**2倍程度**に設定してください。
- 外部リソースを保護する場合は、この値を下げてください：データベースや、レート制限のあるAPIなど。
- 例：ステップがデータベースに書き込み、データベースが10つの接続を許可している場合。バッチサイズが200で、最大同時バッチ数が**4**の場合、同時に4つのライターが動作し、800行が処理中になります。
- 例：APIが毎秒5つのリクエストを許可し、1つの項目が約1秒かかる場合：最大同時バッチ数を**5**に設定し、バッチサイズを1にします。

### レプリカ

`ray_actors`の場合、アクターの数。デフォルトは **1**。通常は、使用したいGPUの数、またはCPUモデルでは2〜8です。

- 各レプリカは、ステップ全体でタスクごとの*CPU数*と*GPU数*を確保します：レプリカ4 × 2 CPU = 8 CPU、すべてが2ワーカーのローカルクラスターのものです。
- 各レプリカは、`setup()`がロードするものをそれぞれロードします：3GBのモデルの4つのレプリカは、ノード全体で12GBのメモリが必要です。

### 各項目の最大試行回数

項目が`failed`（失敗）とマークされるまでの試行回数。デフォルトは**3**。

- 試行が失敗すると、項目はすぐに`pending`（待機）に戻される。試行はすぐに再実行される（試行間には待機時間がありません）。ただし、別のワーカーで再実行される可能性があります。
- 試行とは：該当項目のコードで例外が発生した場合、読み込めない入力があった場合、`setup()`が失敗した場合（全体のバッチが失敗）、ワーカーがクラッシュした場合（そのワーカーのバッチ内のすべての項目）。
- 試行とはみなさないのは：一時停止やキャンセル（進行中の項目は試行を使用せずに戻される）。
- フラクタルなネットワークの場合は値を上げて（例：5）、常に実際の失敗（悪い入力データ）のステップの場合は値を1に下げてください。悪いデータの再試行は時間の無駄です。
- 最後の試行後、項目は`failed`（失敗）となり、それに依存する項目は`upstream_failed`（上流失敗）になります。**実行ページで失敗した項目を再試行**すると、失敗した項目に新たな試行回数が与えられます（たとえば、データソースを修正した後など）。
- 失敗した項目が全体の実行を失敗させるかどうかは、フローごとに設定されています：**許容される失敗項目**（[フローの構築](/docs/building-flows)を参照）。

### タスクごとのCPUとGPU

各タスクまたはアクターがノード上で**確保する**リソース。デフォルト値: オペレータが`resources`で宣言した値。それがない場合は**1つのCPU**と**0つのGPU**。フィールド内の灰色の値はオペレータ自身の値を示しており、入力した値が優先されます。

- Rayは、そのリソースが空いているノードにのみタスクを配置します。クラスター内のどのノードも満たせないリクエストは、**実行開始時に拒否されます**（「1つのCPUと1つのGPUを要求しているが、クラスター内のどのノードもそのリソースを持っていない」）。それ以外の場合は永遠に待機します。ローカルの設定では、ワーカーが4つのCPUとGPUを持たないため、*タスクごとのCPU数*6または*タスクごとのGPU数*1は実行されません。
- コードが複数のコアを使用する場合（マルチスレッドライブラリを使用する場合）のみ、2〜4つのCPUを要求してください。それ以外の場合は1つを使用してください。
- 小数は許可されています。0.5つのCPUは、2つのタスクが1つのCPUを共有できるようにします（ネットワークに待機しているステップに適しています）。
- GPU: 1は1つのGPUを意味し、0.5は2つの小さなモデルが1つのGPUを共有できるようにします。
- これらは**確保されたリソースであり、制限ではありません**。Rayはタスクがより多くのリソースを使用するのを止めません。実際に使用するリソースを要求してください。それ以外の場合、ノードが過負荷になる可能性があります。
- `local`ステップはこれらを無視します。
- **GPUステップは、GPUイメージ`idcp-ray-gpu-ocrfix:1.3.1`を実行するGPUワーカーが必要です**（ヘッドとワーカーの両方に同じイメージを使用し、すべてのGPUフロー、OCR修正フローを含む）。ヘッドでも使用してください。CPUイメージ`idcp-ray`にはPyTorchやCUDAが含まれていません。これらはPyTorchとCUDA、sentence-transformers、transformersを含むため、`text_embed`などのオペレータはノードにインストールする必要がありません（オペレータページの要件チェックで*image*が表示されます）。各GPUマシンを起動する際には`--gpus all`と`NUM_GPUS`を使用してください（インストール/ray-cluster.md、ステップ6bと7b）。各GPUは1つとして提供され、Rayは1つのGPUを要求するステップを、空いているGPUがあるマシンにのみ実行します。4つのGPUと*レプリカ数*4の場合、各GPUに1つのアクターが割り当てられます。
- **モデルはIDCPストレージから取得されます**。モデルのフォルダを、たとえば`cold:/models/<name>`に配置し、オペレータに`idfp://cold/models/<name>`を指定してください。オペレータは各マシンのモデルキャッシュ（`idfp.models.local_model`）に一度コピーし、後の実行で再利用します。マシンはインターネットから何もないものをダウンロードしません。

ローカルクラスター（8つのCPU）での例、`ray_tasks`、最大同時実行数16:

| タスクごとのCPU数 | 一度に処理するバッチ数 |
|---|---|
| 0.5 | 16（最大同時実行数によって制限） |
| 1 | 8 |
| 2 | 4 |
| 4 | 2 |
| 6 | 0: 実行開始時に拒否されます（ワーカーに6つのCPUはありません） |

### メモリ

メモリはバイト単位で、オペレータの `resources` (`{"memory": 4_000_000_000}`) またはフローの YAML でステップに (`resources: {memory: 4000000000}`) 予約できます。エディタにはこのフィールドは存在しません。Ray は、そのメモリがまだ予約されていないノードにタスクを配置します。大容量メモリが必要なステップに有効で、Ray が1つの16GBノードに3つの6GBタスクを配置しないようにします。

### GPUメモリ

Ray はGPUの数をカウントし、そのメモリ量は考慮しません。GPUマシンがIDCP以外のプログラム（誰かのトレーニングジョブ、別のvLLMなど）によっても使用されている場合でも、RayはそのGPUをステップに割り当て、ステップのモデルが途中でメモリ不足になって長時間のCUDAエラーになることがあります。

**タスクあたりのGPUメモリ（GB）** (`resources.gpu_memory_gb`) でこれを防ぎます。ステップの `setup()` 以前（モデルがロードされる前）に、ワーカーは `nvidia-smi` を使って、Rayが割り当てたGPUの空きメモリ量を読み込みます。Ray以外のプログラムもカウントされます。空きメモリがステップが必要な量より少ない場合、モデルはロードされず、ステップのアイテムは即座に明確なメッセージとともに失敗します。例えば：

> 10.0.0.3のGPU 0（RTX 4090）は24.0 GB中4.1 GBの空きメモリがありますが、ステップは16 GB（resources.gpu_memory_gb）が必要です。他のプログラムがこのGPUを使用しています。別のタイミングで再度実行するか、GPUメモリを減らしてください。

- ステップの **実行** 設定またはYAMLで設定できます：`resources: {num_gpus: 1, gpu_memory_gb: 16}`。オペレータは自身の `resources` で宣言できます。
- GPUを予約するステップ（*タスクあたりのGPU* が0より大きいステップ）のみがチェックされます。空欄の場合はチェックが行われません（以前と同様）。
- オペレータがセットアップされるときにチェックされます：ワーカープロセスごとに1回、`ray_actors` ごとに1回。GPUがまだ不足している間、新しいバッチごとに再度チェックされるため、他のプログラムが終了した後、ステップは継続できます。間違ったアイテムは **失敗したアイテムを再実行** で再度実行できます。
- これは **チェックであり、予約ではありません**：Rayはステップのためにメモリを確保しません。同じGPUで同時に開始する2つのGPUステップは、どちらも通過することが可能です。
- クラスタ内のどのGPUもステップが必要なメモリ量を持たない場合にのみ、**実行が拒否されます**（「40 GBのGPUメモリを要求していますが、クラスタの最大GPUは24.0 GBです」）。空きメモリは常に変化するため、実行開始時に評価されません。
- どのくらい要求するか：モデルのサイズに加えて、バッチに余裕を持たせる必要があります。ダッシュボードのクラスタページには、各GPUの現在のメモリ使用量が表示されます。
- ワーカーが `nvidia-smi` を実行できない場合、ワーカーログに警告とともにチェックがスキップされます。

### アイテムキャッシュ

*default*, *on*, *off*。デフォルトは **on** ですが、オペレータが `deterministic = False` を宣言した場合（その場合は off になり、フィールドにその旨が表示されます）はその例外です。

- On: 入力、オペレータバージョン、パラメータが変化していないアイテムは、以前の出力（ステータス `reused`）を再利用し、まったく実行されません。キャッシュキーの詳細については、[Concepts](/docs/concepts) を参照してください。
- Off: すべてのアイテムが各実行で再計算されます。
- 非決定性オペレータの場合、古い結果を受け入れる場合に限り、**on** にしてください（例：先週のLLMの回答）。
- キャッシュが見ることができないものを読み込むステップがある場合（例：入力ファイルが同じでもAPIの応答が変化するステップ）には、**off** にしてください。
- 1回の実行だけを対象とする場合、実行ダイアログからキャッシュを無視することも可能です。**特定のステップから再計算**（そのステップとその後のすべてのステップ）または **キャッシュ: 全てのステップでキャッシュを無視** を選択できます。実行ページで **再実行 → 特定のステップから再計算** は同じ動作を行います。

### オペレータが必要とするパッケージ

オペレータ（またはインラインステップ）は、追加のPythonパッケージ（*requirements*; どのように書くか、公開時のチェックについて：[Writing operators](/docs/writing-operators)）をリスト化できます。

- **ワーカーイメージにすべてのパッケージが既に含まれており、適切なバージョンである場合**、インストールは行われず、ステップはすぐに開始されます。
- それ以外の場合、IDCPはRayにそのステップ専用の**別環境**にパッケージをインストールさせます。各ワーカーの**最初のバッチ**はインストールを待つことになり（数秒から数分）、その後のバッチや実行はその環境を再利用します。新しいワーカーが後から参加した場合、そのステップを初めて実行するときにインストージョンが行われ、ノードにインストールする必要はありません。
- `local` ステップはrequirementsをインストールしません。パッケージはドライバーのイメージにすでに含まれている必要があります。

手動で実行中のRayコンテナに `pip install` を行わないでください。コンテナが再作成されると失われるため、新しいワーカーはそのパッケージを持っていませんし、Rayを壊す可能性もあります。すべてのノードで常に持つべきパッケージは、ワーカーイメージに含める必要があります（下記参照）。

#### For admins: where packages come from (the company package server)

Workers install packages with `pip`, from the package index pip is set up with on the Ray nodes. Without any setting
that is the public `pypi.org`, which a company network usually cannot reach. Point the nodes at your **company's
internal pip server** (Nexus, Artifactory, devpi, …) instead:

1. Ask the people who run it for the **pip index address** (the "simple" URL, e.g.
   `https://nexus.example.internal/repository/pypi-all/simple`), whether it needs a user name and password, and
   whether it uses `https` with a company certificate.
2. In IDCP's `.env` (next to `docker-compose.yml`) set:

   ```
   IDCP_PIP_INDEX_URL=https://nexus.example.internal/repository/pypi-all/simple
   # only when the server uses plain http, or a certificate pip does not trust:
   IDCP_PIP_TRUSTED_HOST=nexus.example.internal
   ```

ユーザー名とパスワードを使用して、アドレスに以下のように設定してください: `https://user:token@nexus.example.internal/...`。
   IDCP はパスワードを表示せずにアドレスを表示します。
3. Ray コンテナを再作成し、設定を取得させるようにします:
   `docker compose up -d ray-head ray-worker --scale ray-worker=2` (IDCP を開始する際に使用する `-f` ファイルを追加してください)。
4. 検証: **オペレータ → 新しいオペレータ** で、イメージにないパッケージ（例: `humanize==4.11.0`）を **要件** に記入し、**チェック** をクリックします。すると *インストールされます* と表示され、その下に *あなたのサーバーのアドレスから* と表示されます。
   設定が間違っている場合、テーブルの下にメッセージが表示され、パッケージはチェックされません:

   | メッセージ | 解決策 |
   |---|---|
   | *… plain http を使用しているため、pip は無視します: 管理者が IDCP_PIP_TRUSTED_HOST=… を設定する必要があります* | ホスト名を表示したホスト名を `IDCP_PIP_TRUSTED_HOST` に設定し、ステップ 3 を実行 |
   | *パッケージインデックスにアクセスできませんでした …* | ホスト名が間違っている、ファイアウォール、またはサーバーが停止している: Ray のマシンでブラウザでアドレスを試してみてください |
   | *… /simple で終わらないアドレスが指定されています: そのアドレスを確認してください* | アドレスが pip インデックスではない: 「simple」URL を求めます |
   | *… アクセス拒否 (HTTP 401)* | Ray のマシンでアドレスにユーザー名とパスワードを追加または修正 |

   インデックスを使用できない場合でも、パッケージの公開は動作します（バージョンは *チェックされていない* と表示されます）。ただし、イメージにないパッケージを使用するステップは、起動時にエラーになります。これは、ワーカーがそれらのパッケージをインストールできないためです。

Kubernetes では、Ray ヘッドとワーカーのポッドの環境変数に `PIP_INDEX_URL`（および `PIP_TRUSTED_HOST`）を設定してください（`deploy/k8s/ray.yaml`）。コンテナを使用していないマシンでは、すべての Ray ノードの `/etc/pip.conf` に同じ設定を記述してください:

```
[global]
index-url = https://nexus.example.internal/repository/pypi-all/simple
```

**ワーカーイメージにパッケージを追加する。** 複数のオペレータで共有されるパッケージ、大きなパッケージ（`torch`など）、Linuxシステムライブラリが必要なパッケージはイメージに追加する：それらを`runtime/requirements-ray.txt`にピン留めして追加し、Rayイメージ`idcp-ray`を再構築する（`docker compose build ray-head`：ワーカーも同じイメージを使用する；またはリリースキットを使用する場合は、インストールガイドを参照してください）。`docker compose build`は同じ会社のpipサーバーからダウンロードします（`.env`内の`IDCP_PIP_INDEX_URL`）；リリースキットの`tools/release/build-images.sh`では、シェルでまず`PIP_INDEX_URL`（および`PIP_TRUSTED_HOST`）を設定してください。ヘッドとワーカーは常に同じイメージを使用しなければならないため、公開時のチェックはヘッドで実行されます。

## 失敗、再試行と時間制限

| 何が起こる | IDCPが行う動作 |
|---|---|
| あなたのコードが1つのアイテムに対して例外を発生させる | そのアイテムの試行が失敗し、バッチの他のアイテムは影響を受けない |
| `setup()`が例外を発生させる | バッチのすべてのアイテムが1回試行失敗する（`ray_actors`の場合、アクターが置き換えられ、`setup()`を再試行する） |
| ワーカーのプロセスまたはノードがクラッシュする | そのバッチのすべてのアイテムが1回試行失敗する（`worker crashed: …`）；`ray_actors`は新しいアクターを取得する |
| ドライバーがクラッシュする | そのアイテムはその**リース**が切れるまで`running`のまま（デフォルトでは10分；管理者が`IDFP_LEASE_SECONDS`を設定する）；その後、`pending`に戻る。IDCPはハートビートが2分間ない場合に新しいドライバーを開始し、実行は継続される |
| アイテムが非常に長い時間実行される | 何も止められない：**アイテムごとの時間制限はない**。ドライバーはアイテムのリースを維持する。30分間どのアイテムも完了しなかった場合（管理者 → 設定）、実行は**停止中**とマークされ、通知が送信される |
| あなたが一時停止またはキャンセルする | 実行中のアイテムは試行せずに`pending`に戻る；アクターは停止される |

**陥りやすい落とし穴：** アイテムごとの時間制限がないため、長時間にわたる呼び出し（ネットワークリクエストなど）は、あなたのコードで独自にタイムアウトを設定する必要があります。たとえば`requests.get(url, timeout=30)`。タイムアウトが発生した場合は、正常な失敗として扱われ、最大試行回数まで再試行されます。

## 事例

すべての数値はローカルクラスターを想定しています：2つのワーカー × 4つのCPU = 8つのCPU、GPUはなし。

**1. 20,000の小さなJSONファイルをParquetに変換**
迅速な処理（各項目約50ms）、低コストのセットアップ → `ray_tasks`、バッチサイズ64、最大同時進行32、1つのCPU。約313バッチ；8つのCPUで8バッチ同時に実行され、各バッチは約3秒かかります。313 ÷ 8 ≈ 40回のループ × 3秒 ≈ 2分。

**2. 300枚のスキャンされたPDFをOCR処理（各PDF約30秒）**
遅い処理 → `ray_tasks`、バッチサイズ1、最大同時進行16、1つのCPU（OCRライブラリが2つのコアを使用する場合、2つのCPU）。各PDFは個別のタスクです；クラッシュすると1つのPDFを再実行します。1つのCPUで：300 ÷ 8 ≈ 38回のループ × 30秒 ≈ 19分。タスクごとに2つのCPUを使用する場合、同時に4つのタスクが実行されるため、ライブラリが2つのコアで2倍の速度になる場合にのみ速くなります。

**3. 2つのGPUで200万のテキストチャンクを埋め込む**
高コストのセットアップ、GPU → `ray_actors`、レプリカ数2、タスクごとのGPU数1、バッチサイズ128、`process_batch`を持つオペレータ。各GPUはモデルを1回ロードし、1回の呼び出しで128のチャンクを埋め込みます：2,000,000 ÷ 128 = 15,625回の呼び出し、2つのアクターに分散されます。（これはGPUワーカーを持つクラスターが必要です：ローカルクラスターにはGPUはありません。）

**4. 100万行をPostgreSQLにUpsert**
データベースを保護 → `ray_tasks`、1,000行ごとに1,000行のページ（1,000項目）、バッチサイズ1、最大同時進行4。同時に4つのライターが動作し、キーによるUpsertにより再試行が安全です。

**5. 10,000件のレコードに対してレート制限付きAPIを呼び出す**
APIは約10件/秒のリクエストを許可し、1つの呼び出しは約0.5秒かかります → `ray_tasks`、バッチサイズ10、最大同時進行2、0.5つのCPU。各バッチは10つの呼び出しを順番に実行します（5秒）、2つのバッチを同時に実行すると約4件/秒になり、制限を安全に下回ります。`max_attempts`を5に設定し、コード内でリクエストタイムアウトを設定してください。

**6. デバッグ中に50項目に1つのフィールドを追加**
`local`、バッチサイズ50。Rayタスクの起動がありません；`print()`やエラーは実行の**ログ**タブに表示されます。

## YAMLでの設定

フローのYAMLビューでの同じ設定:

```yaml
steps:
  files:
    operator: list_files
    params: {backend: cold, prefix: scans, include: ["**/*.pdf"]}
  ocr:
    operator: pdf_text
    inputs: [files]
    strategy: ray_tasks
    batch_size: 1
    max_in_flight: 16
    max_attempts: 2
    resources: {num_cpus: 2, memory: 4000000000}
  embed:
    operator: my_embedder          # your own operator with setup() and process_batch()
    inputs: [ocr]
    strategy: ray_actors
    replicas: 2
    batch_size: 128
    resources: {num_gpus: 1}
    cache: true
```

## Watching it run

- **Run page**: per-step counts (pending, running, done, reused, skipped, failed) on the graph; the **Items** tab lists every item with its status, **Tries** (attempts so far) and error; the **Logs** tab shows the driver's messages (for example a warning `batch: {'done': 6, 'retry': 2, 'failed': 0, 'stale': 0}` when items of a batch are retried).
- **Dashboard → Ray workers**: each node, its state, CPUs and CPU use, memory. **0 workers** means runs wait until one joins. The **Ray dashboard ↗** link opens Ray's own page.
- **Ray dashboard** (http://localhost:8266; inside Docker the head listens on port 8265, published as 8266):
  - **Cluster**: nodes and how many CPUs/GPUs are in use. All busy = the cluster is the limit.
  - **Jobs**: one job per run (the driver), named `idfp-<run id>-…`.
  - **Actors**: the actors of `ray_actors` steps (`OperatorHost`), and whether they are alive.
  - **Logs**: each worker's output, including your operator's `print()` and errors.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| The run is refused: "asks for …, but no node of the cluster has that much" | the step asks for more CPUs/GPUs/memory than any single node has (e.g. 1 GPU on a cluster without GPUs) | lower *CPUs/GPUs per task*, or add such a node |
| Items stay **pending**, nothing runs | the nodes that could run the step are busy, or such a node left the cluster after the run started | wait, or look at Dashboard → Ray workers |
| Nothing runs at all, for any flow | no live Ray worker | Dashboard → Ray workers; an admin starts workers (`docker compose up -d --scale ray-worker=2`) |
| Slow, but the cluster is mostly idle | *Max batches in flight* (or *Replicas*) too low | raise it |
| Slow, and every CPU is busy | the cluster is the limit | add workers, or lower CPUs per task if your code uses fewer |
| The first batch of a step takes minutes, later ones are quick | packages (*requirements*) are being installed on the worker | normal, once per worker |
| Items fail with "GPU 0 … has 4.1 GB free …, but the step needs 16 GB" | another program uses that GPU | wait until it is done and **Retry failed items**, or lower *GPU memory per task* if the model needs less |
| Workers die, items retry with "worker crashed" or "out of memory" | items too big for memory | smaller batch size, stream the input (`item.rows()`), reserve `memory` |
| A model loads again and again | strategy `ray_tasks` | use `ray_actors` |
| GPU step is slow | one item per call | use `process_batch` and a bigger batch size |
| A run is marked **stuck** | an item hangs (no time limit per item), or a step waits for resources it never gets | look at the running items on the run page; add a timeout in the code; cancel and fix |
| All items fail at once with the same error | `setup()` fails (bad parameter, missing file, missing package) | read the error of one failed item; fix and **Retry failed items** |
| Errors you cannot see | they are in the worker logs | open the failed item on the run page (its error), or the Ray dashboard's Logs |

## 巨大なデータ

- 大量の入力は、何行かずつ (`item.rows()`) で読み込み、`flowsdk.TableWriter` を使って大規模なテーブルを書き出すことで、メモリはファイルサイズに関係なく一定のままに保つ。
- `partial()` + `combine()` を実装した集約は、**スライス**（`part_size`、デフォルトは 1,000、各スライスはその半分から2倍程度）で複数のワーカーで同時に実行され、その後に1回の結合処理が行われる。インクリメンタルな実行では、変更されたスライスのみを再計算する。スライスサイズが **0** の場合は、各グループを1つのタスクで処理する。このフィールドは、集約の **入力** タブに表示される。
- 集約（スライスなし）は、メンバーをページ単位（1回に500件ずつ）で読み込むため、数百万件のアイテムを含むグループでもメモリにすべて読み込む必要はなく、ただし1つのタスクで1つのワーカーで実行される。
- アイテムはファイルやパーティション単位で、1行ごとに1つにするのではなく、レジスターはすべてのアイテムを追跡しており、数百万の小さなアイテムはコストがかかる。

v1 ではすべてのフローが1つのクラスターを共有するが、後述の別個のプール（例：チームごとの GPU ノード）は後で導入される。

# 在 Ray 上运行
<!-- translation: source=e0d34416b8aed837 machine -->

你从不直接在 IDCP 中编写 Ray 代码。你为 **一个项目** 编写一个算子；IDCP 和 Ray 会在多台机器上同时运行它的多个副本。本页将从头开始解释发生了什么，以及每个步骤的 **执行** 选项卡中的设置会如何改变。

## 五分钟了解 Ray

**Ray** 是一个系统，它可以在一组机器（一个 **集群**）上运行 Python 代码，就像它是一台巨大的计算机一样。

| 词汇 | 含义 | 在 IDCP（本地设置）中 |
|---|---|---|
| **集群** | Ray 可以使用的所有机器 | 一个主节点 + 工作节点（Docker 容器；安装指南会启动两个） |
| **主节点** | 协调的机器：知道在哪里运行任务 | `idcp-ray-head`。它向 Ray 提供 **0 个 CPU**，因此没有任务或 actor 会在此运行。运行驱动程序在此运行。Ray 仪表盘：http://localhost:8266 |
| **工作节点** | 执行工作的机器 | `idcp-ray-worker-1`、`idcp-ray-worker-2`，每个节点有 **4 个 CPU** 且无 GPU |
| **CPU / GPU 插槽** | 节点一次可以接受多少工作：一个有 8 个 CPU 的节点可以同时运行 8 个单 CPU 任务 | 在仪表盘中显示（**Ray 工作节点**） |
| **任务** | Ray 在某处运行的一个函数调用，然后就忘记了 | 一个 **批次** 的项目（策略为 `ray_tasks`） |
| **Actor** | 一个长生命周期的 Python 对象，位于工作节点上；你可以反复调用它；它会保留加载的内容 | 你算子的一个 **副本**（策略为 `ray_actors`） |
| **工作进程** | 在节点上运行任务的 Python 进程；Ray 会重用它来运行下一个任务 | 你的算子对象所在的位置 |
| **驱动程序** | IDCP 为每个运行启动的一个小型程序，作为主节点上的 Ray 作业 | 将批次交给 Ray 并将结果报告给 IDCP 服务器 |

Ray 的唯一职责是 **在哪里运行任务**：它会将每个任务或 actor 放置在有空闲 CPU/GPU 的节点上，并在没有可用节点时排队等待。

更多工作节点：管理员运行 `docker compose up -d --scale ray-worker=3`（3 个工作节点 × 4 个 CPU = 12 个 CPU）。新工作节点会自动加入集群；运行会立即使用它们。

## 设置的位置

打开流程，点击一个步骤，打开 **执行** 标签。每个字段最初都是空的：空表示 *默认值*（字段中显示为灰色）。设置属于步骤，因此一个流程中的两个步骤可以运行得非常不同：一个便宜的 `list_files` 步骤和一个 GPU 模型步骤可以并排运行。

| 字段 | YAML 键 | 默认值 | 用于 | 作用 |
|---|---|---|---|---|
| **策略** | `strategy` | `ray_tasks` | 所有 | 批量如何到达你的代码：`ray_tasks`、`ray_actors` 或 `local` |
| **副本（actors）** | `replicas` | 1 | `ray_actors` | 该步骤获得的长生命周期 actors 数量 |
| **批量大小** | `batch_size` | 8（**merge** 和 **aggregate** 步骤为 1） | 所有 | 一次调用中传递的项目数量 |
| **最大并发批次数** | `max_in_flight` | 16 | `ray_tasks`、`local` | 该步骤同时运行或排队的批次数量 |
| **每个项目的最大尝试次数** | `max_attempts` | 3 | 所有 | 项目在被标记为 `failed` 前尝试的次数 |
| **每个任务的 CPU 数量** | `resources.num_cpus` | 操作符自身的值，否则为 1 | `ray_tasks`、`ray_actors` | 每个任务或 actor 预留的 CPU 数量 |
| **每个任务的 GPU 数量** | `resources.num_gpus` | 操作符自身的值，否则为 0 | `ray_tasks`、`ray_actors` | 每个任务或 actor 预留的 GPU 数量 |
| *(仅 YAML)* | `resources.memory` | 无 | `ray_tasks`、`ray_actors` | 每个任务或 actor 预留的内存，以字节为单位 |
| **每个任务的 GPU 内存（GB）** | `resources.gpu_memory_gb` | 无（不检查） | `ray_tasks`、`ray_actors` | 任务启动前需要的空闲 GPU 内存（检查但不预留） |
| **项目缓存** | `cache` | 开启（当操作符设置 `deterministic = False` 时关闭） | 所有 | 重用相同项目的先前结果 |

副本、批量大小、最大并发批次数和最大尝试次数必须为 1 或更大的整数；保存时拒绝其他任何值。CPU 和 GPU 可以是小数（编辑器中以 0.25 为步长）。

该标签仅显示策略使用的字段：*副本* 仅用于 `ray_actors`，*最大并发批次数* 仅用于 `ray_tasks` 和 `local`，而 `local` 不使用 CPU 或 GPU。

一个步骤自身的 **参数** 和其操作符的 **版本** 不会影响其调度方式；只有上述字段会影响。

## 一个步骤运行时会发生什么

假设有一个步骤 `clean`（算子 `clean_text`），它接收 1,000 个文本文件。

1. **IDCP 服务器** 在其账本中为 `clean` 有 1,000 个 `pending` 项。
2. 该运行的 **驱动程序** 以 *Batch size*（默认 8）的批次来声明项：125 批次。它会优先声明 **最大的项**（按其 `size`），这样大文件不会最后开始并拖慢整个运行的结束。
3. 它一次将最多 *Max batches in flight*（默认 16）个批次提交给 Ray。
4. **Ray** 将每个批次分配到一个有空闲 CPU 的工作节点上。拥有 2 个工作节点 × 4 个 CPU = 8 个 CPU，**8 个批次可以同时运行**；其余 8 个批次则在 Ray 的队列中等待。
5. 在工作节点上，IDCP 的主机代码读取批次的输入（最多同时进行 16 次读取），对每个项调用你的 `process()`（或对整个批次调用 `process_batch()`），写入输出，并为每个项返回一个结果。
6. 驱动程序报告结果；服务器将项标记为 `done`（或重试失败的项），并立即创建下一步的项。每当一个批次完成，驱动程序就会发送下一个批次。

步骤之间不会互相等待：只要 `clean` 完成了它的第一个项，下一步就可以开始处理这些项（**流式处理**）。只有 **聚合操作** 会等待其输入步骤完成。当有多个步骤需要处理时，驱动程序会按流程顺序（先处理前面的步骤）每秒或每隔一段时间填充这些步骤。

因此，处理速度大约是：*项数 ÷ （同时运行的批次数 × 每个批次的大小） × 每个批次的耗时*。如果一个文件需要 2 秒，而 8 个批次同时运行（每个批次 8 个项）：1,000 项 ÷ 64 项/次 ≈ 16 轮 × 16 秒 ≈ 4–5 分钟。

### 源步骤不同

一个**源**步骤（如 `list_files` 或 `datasource_read`）没有输入项需要批量处理。它分为两个阶段运行，两个阶段都作为 Ray 任务，使用步骤的 CPUs/GPUs：

1. 一个任务向算子请求其**分区**（对于 `list_files`：每个顶层子文件夹一个，再加上顶层文件的一个）；
2. 每个分区一个任务列出其项，**所有分区同时进行**。

*策略*、*批量大小*、*最大并发批次数*、*副本数*和*最大尝试次数*不适用于源步骤。如果列出失败，整个运行会失败（没有对每个项进行重试：因为此时还没有项存在）。

## 三种策略

**策略**决定了批次如何到达你的代码。选择时可以问自己：*准备（设置）的代价有多高，单个项需要多长时间？*

### ray_tasks：每个批次一个新调用（默认）

```
driver ──batch 1──▶ Ray task ──▶ any free worker ──▶ process(item) × 8 ──▶ results
       ──batch 2──▶ Ray task ──▶ another worker   ──▶ ...
       (up to "Max batches in flight" at once; Ray queues the rest until CPUs are free)
```

- 每个批次都是一个**独立的 Ray 任务**。Ray 可以在任意一个工作节点上运行它，同一步骤的任务会分布在整个集群中。
- 你的算子对象在第一次被需要时会在工作节点进程中创建，并在此时运行 `setup()`。Ray **复用**工作节点进程，因此 `setup()` 通常每个进程和每个运行只运行一次，而不是每个批次都运行一次，**但这种情况并不绝对保证**：在发生崩溃或 Ray 启动更多进程后，会再次运行 `setup()`。每次新的运行都会再次运行 `setup()`。一个工作节点进程最多保留 4 个步骤的已设置算子（`IDFP_MAX_OPERATORS`），并丢弃最近最少使用的空闲算子；因此，一个服务于更多步骤的进程会再次运行 `setup()`。
- 当步骤没有更多工作时，不会保留任何资源：其他步骤和流程可以使用这些 CPU。
- Ray 不会自动重试任务：如果任务失败，账本会逐项决定（参见 *最大尝试次数*）。
- **并发性** = *最大同时进行的批次数* 和 集群能容纳的数量（*空闲 CPU ÷ 每个任务所需的 CPU*）中的较小值。

**适用于**几乎所有设置成本低廉的场景：读取和转换文件、记录操作（过滤、重塑、聚合）、文本清理、HTTP 调用、数据库写入。

**示例：** 对 5,000 个 CSV 文件进行 `filter_records` 操作，每个文件几 MB：使用 Ray 任务，批次大小为 16，最大同时进行批次数为 32，1 个 CPU。这将产生 313 个批次；在 8 个 CPU 的情况下，8 个运行同时进行，另外 24 个在 Ray 的队列中等待，随时准备在 CPU 释放时开始执行。

### ray_actors: 长生命周期的工作进程，保持数据加载

```
first batch arrives ──▶ IDCP starts N actors (Replicas, fewer if the cluster cannot hold them all); each runs setup() ONCE (e.g. loads a 2 GB model)
driver ──batch 1──▶ actor A ──▶ process_batch(…) ──▶ results ──▶ actor A is free again
       ──batch 2──▶ actor B ──▶ …
       ──batch 3──▶ waits until A or B is free
step finished ──▶ the actors stop and give back their CPUs / GPUs (later steps can use them)
```

- IDCP 在该步骤的**第一个**任务到达时启动 **Replicas** 个 actor（因此在步骤空闲时不会占用 GPU），如果集群无法容纳所有 actor，则启动数量会更少，并且每个启动的 actor 一次只处理**一个批次**。
- `setup()` **每个 actor 只执行一次**，然后 actor 会持续处理批次，所有资源仍然保持加载状态。
- **并发数** = Replicas。*最大并发批次数* 不会被使用。
- 如果一个 actor 崩溃（如内存不足、节点丢失），该批次中的项目会记录一次失败尝试（错误 `worker crashed: …`），如果还有重试次数，会回到队列中；IDCP 会用一个新的 actor 替换它，并再次运行 `setup()`。
- 一个 actor 的 CPU/GPU 会一直被保留，直到该步骤完成，即使是在批次之间也是如此。一旦步骤完成（或运行暂停、取消），actor 会立即停止。
- 每个 actor 必须运行在**一个**节点上：一个请求 2 个 GPU 的 actor 需要一个拥有 2 个空闲 GPU 的节点。

**适用于**那些**设置成本高昂**的步骤：机器学习模型（嵌入、OCR、分类、使用你自己的 GPU 的大语言模型），加载到内存中的大型查找表，缓慢打开的连接池。

**示例：** 一个使用 2 个 GPU 的嵌入模型：ray_actors，replicas 2，每个任务使用 1 个 GPU，批次大小 64，算子使用 `process_batch`。每个 GPU 会加载模型一次，然后每次调用处理 64 个片段。

**为什么不总是使用 actor？** 它们会一直占用 CPU/GPU 直到步骤完成，即使在空闲时也是如此，并发数固定为 *Replicas*。对于成本较低的步骤，任务分布更优，能更早释放集群资源。

**陷阱：** replicas 4，每个使用 1 个 GPU，而集群只有 2 个 GPU。IDCP 会启动尽可能多的 actor（此处为 2 个），并记录 "ray_actors: 只有 4 个 replicas 中的 2 个能够启动（集群中没有足够的 CPU/GPU）；降低 Replicas 或每个 replica 的 CPU 数量"。该步骤将使用这 2 个 actor：一个 actor 只有在启动之后才能处理批次。如果一个 actor 在 120 秒（`IDFP_ACTOR_START_SECONDS`；对于带有 **Requirements** 的步骤为 600 秒）内没有启动，且在没有其他步骤使用集群的情况下，该 actor 会被放弃。如果没有任何 actor 启动，该步骤的项目会以该消息失败，而不是让运行挂起。将 *Replicas* × *每个任务的 GPU 数量*（以及 × *每个任务的 CPU 数量*）设置为不超过集群实际拥有的空闲资源。

### local: 在运行的驱动程序内部，不使用 Ray

```
driver ──batch──▶ a thread inside the driver process (4 threads: IDFP_LOCAL_WORKERS) ──▶ process(item) …
```

- 批处理在驱动程序内部的小线程池中运行：无需 Ray，无需工作节点，无需调度。驱动程序运行在主节点上。
- 该线程池有 4 个线程（管理员可以通过环境变量 `IDFP_LOCAL_WORKERS` 修改此设置），**被运行中所有 `local` 步骤共享**。因此，最多同时运行 4 个批次，不管 *Max batches in flight* 设置如何（该设置仅限制在池的队列中等待的批次数量）。
- *每个任务的 CPU/GPU* 和 *副本数* 被忽略：没有任何资源被保留。
- 所有操作都集中在集群上；此处的重负载步骤会减慢整个运行的驱动程序，而导致进程崩溃（内存不足）的步骤会停止驱动程序。IDCP 会启动一个新的驱动程序，运行会从停止的地方继续。

**适用于** 非常小的步骤，其中启动 Ray 任务的成本高于实际工作（例如向少量项目添加字段），以及用于 **调试**：错误和日志会直接显示在运行日志中。

### 选择哪种？

| 问题 | 答案 → 策略 |
|---|---|
| `setup()` 是否需要数秒或更长时间（如模型、大表）？ | 是 → **ray_actors** |
| 是否需要 GPU？ | 是 → **ray_actors**（通常） |
| 每个项目是否快速且 setup 成本低？ | 是 → **ray_tasks** |
| 整个步骤是否非常小，或者你正在调试？ | 是 → **local** |
| 不确定？ | **ray_tasks** |

并排对比：

| | ray_tasks | ray_actors | local |
|---|---|---|---|
| 代码运行在哪里 | 任何工作节点，每个批次 | 工作节点上的 N 个固定 actor | 驱动程序（主节点） |
| `setup()` 运行 | 每个工作进程和运行大约一次* | 每个 actor 一次 | 每个运行一次 |
| 同时运行的批次 | min(*Max in flight*, 可用 CPU ÷ 每个任务的 CPU) | *Replicas* | min(4 个线程, *Max in flight*) |
| 预留资源 | 批次运行期间 | 从第一个批次到步骤完成 | 没有 |
| 适合 | 大多数步骤 | 模型、GPU、慢 setup | 极小步骤、调试 |

\* 一个工作进程最多保留 4 个步骤的 setup 操作符（`IDFP_MAX_OPERATORS`），丢弃最近最少使用的空闲操作符；一个服务更多步骤的进程会再次运行 `setup()`。

## 其他设置，示例

### 批量大小

每个任务或 actor 调用处理的项目数量。默认值为 **8**；对于 **merge** 和 **aggregate** 步骤，默认值为 **1**（每个项目的数据已经是完整的组）。

- 小型（1–4）：每个项目较大或处理较慢（如 500 页的 PDF 文件、2 GB 的文件）。一个项目失败时，重试的范围较小；工作负载分布均匀。
- 大型（32–256）：每个项目处理速度快，或者算子使用 `process_batch`（例如，一个模型在一个调用中对 64 个文本进行评分，比 64 次单次调用快得多）。
- 仍会记录每个 **项目**：如果一个批次中的某个项目失败，只有该项目会被重试。使用 `process_batch` 时，一个失败的调用会逐个项目重试，因此其余项目仍能成功，只有失败的项目会失败（这会为每个项目多消耗一次调用，因此频繁失败的批次会很慢）。
- 批量过大可能会影响性能：一个包含 256 个大文件的批次必须一次性全部放入一个 worker 的内存中，并且某个步骤的最后一个批次可能会让一个 worker 持续忙碌，而其他 worker 则处于空闲状态。

**经验法则**：目标是让每个批次的处理时间在 **5 到 60 秒** 之间。每个项目耗时 2 秒 → 批量大小为 4–16。每个项目耗时 20 毫秒 → 批量大小为 256。

### 最大并发批次数

对于 `ray_tasks`（和 `local`）：此步骤在集群中最多可以同时有多少个批次。默认值为 **16**。

- 这是一个 **限制**，而不是目标：如果有 8 个空闲 CPU，最大并发 16 会运行 8 个，并在 Ray 的队列中保留 8 个待命（因此 CPU 不会等待驱动程序）。
- 当集群更大时，可以提高此值：有 40 个 CPU 时，最大并发 16 会留下 24 个 CPU 空闲。将其设置为大约 **2 × 你希望此步骤使用的 CPU 数量**。
- 降低此值以保护外部资源：例如数据库、有速率限制的 API。
- 示例：一个步骤写入数据库，数据库允许 10 个连接。批次大小为 200，最大并发 **4**：最多同时有 4 个写入器，最多有 800 行正在处理中。
- 示例：API 允许每秒 5 个请求，一个项目大约需要 1 秒：最大并发 **5**，批次大小为 1。

### 副本数

对于 `ray_actors`：有多少个 actor。默认值为 **1**。通常等于你希望使用的 GPU 数量，或对于 CPU 模型为 2–8。

- 每个副本为整个步骤保留 *每个任务的 CPU 数量* 和 *每个任务的 GPU 数量*：副本 4 × 2 个 CPU = 8 个 CPU，全部用于一个 2 个 worker 的本地集群。
- 每个副本都会加载 `setup()` 加载的自身副本：4 个副本的 3 GB 模型需要节点间总共 12 GB 的内存。

### 每个项目的最大尝试次数

项目在被标记为 `failed` 之前可以尝试的次数。默认值为 **3**。

- 一次失败的尝试会立即将项目重新放回 `pending` 状态；它会立即再次尝试（尝试之间没有等待时间），可能在另一个工作节点上执行。
- 什么算作一次尝试：在该项目的代码中出现异常、无法读取输入、`setup()` 失败（整个批次失败）或工作节点崩溃（该工作节点批次中的所有项目）。
- 什么不算作一次尝试：暂停或取消（正在处理中的项目会直接返回，而不消耗尝试次数）。
- 对于网络不稳定的情况，可以增加此值（例如设为 5）；对于那些失败总是由于真实问题（如输入数据错误）的步骤，可以将其降低为 1（重试错误数据会浪费时间）。
- 在最后一次尝试后，项目会被标记为 `failed`；依赖该项目的项目会变为 `upstream_failed`。在运行页面上 **重试失败的项目** 可以为失败的项目提供新的尝试机会（例如在修复了数据源之后）。
- 是否失败的项目会导致整个运行失败，是在流程设置中按流程配置的：在 **流程设置** 中设置 **容忍失败的项目**（详见 [构建流程](/docs/building-flows)）。

### 每个任务的 CPU 和 GPU

每个任务或 actor 在节点上**预留**的资源。默认值：由算子在其 `resources` 中声明的值，否则为 **1 个 CPU** 和 **0 个 GPU**。字段中的灰色值表示算子自身的值；你输入的值会覆盖它。

- Ray 只会在有足够资源的节点上放置任务。如果集群中没有任何一个节点能满足该请求，任务会在运行开始时被**拒绝**（“请求 1 个 CPU 和 1 个 GPU，但集群中没有任何节点有这么多资源”）；否则它将永远等待。在本地设置中，一个 worker 有 4 个 CPU 和没有 GPU：*每个任务的 CPU 数* 6 或 *每个任务的 GPU 数* 1 在这里都无法运行。
- 只有在你的代码确实使用多个核心（多线程库）时才请求 2–4 个 CPU，否则使用 1 个。
- 允许使用小数：0.5 个 CPU 可以让两个任务共享一个 CPU（适合主要等待网络的任务）。
- GPU：1 表示一个完整的 GPU；0.5 可以让两个小型模型共享一个 GPU。
- 这些是**预留资源，不是限制**：Ray 不会阻止任务使用更多资源。请请求你实际使用的资源，否则节点可能会过载。
- `local` 步骤会忽略这些设置。
- **GPU 步骤需要运行 GPU 镜像的 GPU 工作节点** `idcp-ray-gpu-ocrfix:1.3.1`（一个镜像用于头节点和工作节点，适用于所有 GPU 流程，包括 OCR 修复流程；也可以在头节点上使用；CPU 镜像 `idcp-ray` 没有 PyTorch 或 CUDA）。它们包含 PyTorch、CUDA、sentence-transformers 和 transformers，因此像 `text_embed` 这样的算子不需要在节点上安装（算子页面在需求检查中显示 *image*）。启动每个 GPU 机器时使用 `--gpus all` 和 `NUM_GPUS`（安装/ray-cluster.md，步骤 6b 和 7b）。每个 GPU 被视为 1 个；Ray 只会在有空闲 GPU 的机器上运行请求 1 个 GPU 的步骤。如果有 4 个 GPU 和 *Replicas* 4，每个 GPU 会分配一个 actor。
- **模型** 来自 IDCP 存储：将模型文件夹放入例如 `cold:/models/<name>`，并给算子 `idfp://cold/models/<name>`。算子会将模型复制到每台机器的模型缓存（`idfp.models.local_model`）中，并在后续运行中重用它；无需任何机器从互联网下载内容。

在本地集群（8 个 CPU）上的示例，`ray_tasks`，最大并发数为 16：

| 每个任务的 CPU 数 | 同时处理的批次数 |
|---|---|
| 0.5 | 16（受限于最大并发数） |
| 1 | 8 |
| 2 | 4 |
| 4 | 2 |
| 6 | 0：在运行开始时被拒绝（没有 worker 有 6 个 CPU） |

### 内存

内存可以以字节为单位进行预留，在算子的 `resources` (`{"memory": 4_000_000_000}`) 或者流程的 YAML 文件中步骤的 `resources: {memory: 4000000000}` 中指定；编辑器中没有对应的字段。Ray 会将任务仅放置在具有足够未预留内存的节点上。这对于大内存需求的步骤很有用，这样 Ray 不会将三个 6GB 的任务放在一个 16GB 内存的节点上。

### GPU 内存

Ray 统计的是 GPU 的数量，而不是其内存。如果一个 GPU 节点也被用于 IDCP 之外的程序（比如某人的训练任务，另一个 vLLM 任务），Ray 仍然会将该 GPU 分配给一个步骤，而该步骤的模型可能会在运行过程中内存不足，导致长时间的 CUDA 错误。

**每个任务的 GPU 内存（GB）** (`resources.gpu_memory_gb`) 可以防止这种情况。在步骤的 `setup()` 之前（在模型加载之前），工作者会使用 `nvidia-smi` 读取 Ray 分配给它的 GPU 上当前可用的内存。IDCP 之外的程序也会占用这部分内存。如果可用内存少于步骤所需，模型不会被加载，步骤中的项目会立即失败，并显示明确的信息，例如：

> GPU 0 (RTX 4090) 在 10.0.0.3 上有 4.1 GB 的可用内存，但该步骤需要 16 GB (resources.gpu_memory_gb)。另一个程序正在使用该 GPU：请在它空闲时再次运行，或降低 GPU 内存需求

- 在步骤的 **执行** 设置中设置，或在 YAML 中设置：`resources: {num_gpus: 1, gpu_memory_gb: 16}`。算子也可以在其自身的 `resources` 中声明。
- 仅对预留了 GPU 的步骤（*每个任务的 GPU 数量* 大于 0）进行检查。空值：不检查（与之前相同）。
- 在算子设置时进行检查：每个工作者进程一次，每个副本一次（使用 `ray_actors`）。当 GPU 内存仍然不足时，每个新批次都会再次检查，因此当其他程序完成后，步骤可以继续运行。在此期间失败的项目可以通过 **重试失败的项目** 重新运行。
- 这是一个 **检查，而不是预留**：Ray 不会为该步骤保留内存。两个在相同 GPU 上同时启动的 GPU 步骤都可以通过。
- 仅当集群中没有 GPU 的总内存满足该步骤需求时（“请求了 40 GB 的 GPU 内存，但集群中最大的 GPU 有 24.0 GB”），运行才会被拒绝。可用内存会不断变化，因此不会在运行开始时进行判断。
- 请求多少内存：模型的大小加上一些用于批次的缓冲空间。仪表盘的集群页面会显示每个 GPU 当前的内存使用情况。
- 如果工作者无法运行 `nvidia-smi`，则会在工作者日志中发出警告并跳过检查。

### 项目缓存

*默认*, *开启*, *关闭*。默认是**开启**，除非算子声明 `deterministic = False`（此时为关闭，字段会说明）。

- 开启：如果一个项目的输入、算子版本和参数没有变化，它会重用之前的输出（状态为 `reused`）且完全不运行。有关缓存键的具体内容，请参阅[概念](/docs/concepts)。
- 关闭：每次运行时，每个项目都会重新计算。
- 仅在你接受旧结果（例如上周的LLM回答）的情况下，才为非确定性算子**开启**缓存。
- 当步骤读取缓存无法看到的内容时，例如调用一个API，其答案会变化而输入文件保持不变，此时应**关闭**缓存。
- 对于单次运行，可以在运行对话框中忽略缓存而不更改流程：**从某个步骤重新计算**（该步骤及之后的所有步骤），或**缓存：忽略所有步骤的缓存**。在运行页面上，**重新运行 → 从步骤重新计算**也执行相同操作。

### 算子所需的包

一个算子（或内联步骤）可以列出额外的Python包（*依赖项*；如何编写它们以及发布时的检查请参阅[编写算子](/docs/writing-operators)）。

- 如果**工作节点镜像已经包含**所有符合版本的包，则无需安装：步骤会立即开始。
- 否则，IDCP会要求Ray在**单独的环境中**为该步骤安装这些包。每个工作节点上的**第一个批次**会在安装时等待（几秒到几分钟）；后续批次和运行会重用该环境。新加入的工作节点在首次获取该步骤时会安装这些包：无需在节点上手动安装任何内容。
- `local` 步骤不会安装依赖项：这些包必须已经存在于驱动程序的镜像中。

不要手动通过 `pip install` 安装到正在运行的Ray容器中：当容器被重新创建时，这些安装会丢失，新工作节点不会拥有这些包，还可能破坏Ray。所有节点都应该拥有的包应放入工作节点镜像中（如下）。

#### 对于管理员：包的来源（公司包服务器）

工作者使用 `pip` 安装包，从 Ray 节点上配置的包索引中获取。如果没有特别设置，默认是公共的 `pypi.org`，而公司网络通常无法访问。请将节点指向你们公司的**内部 pip 服务器**（如 Nexus、Artifactory、devpi 等）：

1. 向运行该服务器的人询问**pip 索引地址**（即“simple”URL，例如 `https://nexus.example.internal/repository/pypi-all/simple`），并确认是否需要用户名和密码，以及是否使用带有公司证书的 `https`。
2. 在 IDCP 的 `.env` 文件（位于 `docker-compose.yml` 旁边）中设置：

   ```
   IDCP_PIP_INDEX_URL=https://nexus.example.internal/repository/pypi-all/simple
   # only when the server uses plain http, or a certificate pip does not trust:
   IDCP_PIP_TRUSTED_HOST=nexus.example.internal
   ```

使用用户名和密码，将其放入地址：`https://user:token@nexus.example.internal/...`。
   IDCP 会显示该地址，但密码会被隐藏。
3. 重新创建 Ray 容器，使它们获取该设置：
   `docker compose up -d ray-head ray-worker --scale ray-worker=2`（添加你启动 IDCP 时使用的 `-f` 文件）。
4. 检查：在 **算子 → 新建算子** 中，输入一个不在镜像中的包（例如 `humanize==4.11.0`）到 **依赖项** 中并点击 **检查**。它应该显示 *将被安装*，并在下方显示 *从* 你服务器的地址。
   如果设置错误，检查表下方会显示错误信息，且包不会被检查：

   | 信息 | 解决方法 |
   |---|---|
   | *… 使用了 plain http，所以 pip 忽略它：管理员设置 IDCP_PIP_TRUSTED_HOST=…* | 将 `IDCP_PIP_TRUSTED_HOST` 设置为显示的主机名，然后执行步骤 3 |
   | *无法连接到包索引 …* | 主机名错误、防火墙或服务器宕机：在 Ray 机器上用浏览器尝试该地址 |
   | *… 返回 HTTP 404：检查其地址（它应以 /simple 结尾）* | 地址不是 pip 索引：请求 "simple" URL |
   | *… 拒绝访问（HTTP 401）* | 在地址中添加或更正用户名和密码 |

   在无法使用索引的情况下，发布仍然可以工作（版本标记为 *未检查*），但那些依赖项不在镜像中的步骤在启动时会失败，因为工作节点也无法安装它们。

在 Kubernetes 上，将 `PIP_INDEX_URL`（和 `PIP_TRUSTED_HOST`）设置在 Ray 头节点和工作节点 Pod 的环境变量中（`deploy/k8s/ray.yaml`）。在没有容器的机器上，将相同的设置写入每台 Ray 节点的 `/etc/pip.conf` 中：

```
[global]
index-url = https://nexus.example.internal/repository/pypi-all/simple
```

**向工作节点镜像中添加包。** 许多算子共享的包、大型包（如 `torch`）以及需要 Linux 系统库的包应放入镜像中：将它们添加到 `runtime/requirements-ray.txt` 文件中并进行版本锁定，然后重新构建 Ray 镜像 `idcp-ray`（`docker compose build ray-head`：工作节点使用相同的镜像；或使用发布工具包，参见安装指南），并重新创建容器。`docker compose build` 会从同一家公司的 pip 服务器下载包（`.env` 中的 `IDCP_PIP_INDEX_URL`）；对于发布工具包的 `tools/release/build-images.sh`，首先在 shell 中设置 `PIP_INDEX_URL`（和 `PIP_TRUSTED_HOST`）。
头节点和工作节点必须始终使用相同的镜像，因为发布时的检查是在头节点上运行的。

## 失败、重试和时间限制

| 发生了什么 | IDCP 会做什么 |
|---|---|
| 你的代码对某一项抛出异常 | 该项的尝试失败；批次中的其他项不受影响 |
| `setup()` 抛出异常 | 批次中的每一项都失败一次尝试（对于 `ray_actors`，会替换 actor 并重新尝试 `setup()`） |
| 工作节点进程或节点崩溃 | 该节点批次中的每一项都失败一次尝试（`worker crashed: …`）；`ray_actors` 会获得新的 actor |
| 驱动程序崩溃 | 其项会保持 `running` 状态，直到其 **租约** 到期（默认为 10 分钟；管理员设置 `IDFP_LEASE_SECONDS`），之后会回到 `pending` 状态。IDCP 在大约 2 分钟内没有心跳后启动新的驱动程序，运行会继续 |
| 一项运行时间非常长 | 没有对单个项设置 **时间限制**。驱动程序会保持该项的租约。在 30 分钟内没有任何完成的项（管理员 → 设置）后，运行会被标记为 **卡住** 并发送通知 |
| 你暂停或取消 | 正在运行的项会回到 `pending` 状态，且不使用尝试；actor 会被停止 |

**常见陷阱：** 因为没有对单个项设置时间限制，一个可能挂起的调用（如网络请求）应在你的代码中设置自己的超时时间，例如 `requests.get(url, timeout=30)`。一个引发超时的调用将被视为正常的失败尝试，并最多重试 *最大尝试次数*。

## 实例演示

所有数字均假设使用本地集群：2个工作节点 × 4个CPU = 8个CPU，无GPU。

**1. 将20,000个小JSON文件转换为Parquet**
快速任务（每个约50毫秒），低成本设置 → 使用`ray_tasks`，批次大小64，最大并发32，1个CPU。大约313个批次；8个批次同时运行在8个CPU上，每个批次大约需要3秒。313 ÷ 8 ≈ 40轮 × 3秒 ≈ 2分钟。

**2. 识别300个扫描的PDF文件（每个约30秒）**
慢速任务 → 使用`ray_tasks`，批次大小1，最大并发16，1个CPU（如果OCR库使用两个核心，则为2个CPU）。每个PDF是一个独立任务；如果发生崩溃，只需重新处理一个PDF。使用1个CPU：300 ÷ 8 ≈ 38轮 × 30秒 ≈ 19分钟。如果每个任务使用2个CPU，则只有4个任务可以同时运行，因此只有当库在两个核心上速度提升一倍时，才能更快。

**3. 在2个GPU上嵌入200万个文本块**
昂贵的设置，使用GPU → `ray_actors`，副本数2，每个任务使用1个GPU，批次大小128，使用`process_batch`算子。每个GPU加载模型一次，每次调用嵌入128个块：2,000,000 ÷ 128 = 15,625次调用，分布在2个actor上。（这需要一个包含GPU工作节点的集群：本地集群没有GPU。）

**4. 将100万行数据插入PostgreSQL**
保护数据库 → 使用`ray_tasks`，将数据项按每1000行分页（1000个项），批次大小1，最大并发4。同时有四个写入器；通过键进行upsert操作，使重试安全。

**5. 为10,000条记录调用一个有速率限制的API**
API每秒允许约10次请求；一次调用大约需要0.5秒 → 使用`ray_tasks`，批次大小10，最大并发2，0.5个CPU。每个批次依次进行10次调用（5秒），两个批次同时运行 ≈ 每秒4次调用，安全地低于限制。在代码中设置`max_attempts`为5，并设置请求超时。

**6. 调试时向50个项添加一个字段**
使用`local`，批次大小50。无需启动Ray任务；`print()`或错误信息会显示在运行的**日志**选项卡中。

## YAML 中的设置

在流程的 YAML 视图中相同的设置：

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

## 巨大数据

- 逐行读取大输入（`item.rows()`），并使用 `flowsdk.TableWriter` 写入大表：无论文件大小，内存占用保持稳定。
- 实现了 `partial()` + `combine()` 的聚合操作会在多个工作节点上以大约 *Slice size* 个成员（`part_size`，默认值为 1,000；每个切片的数量在该值的一半到两倍之间）进行分片处理，然后进行一次合并；增量运行只会重新计算已更改的切片。Slice size 设置为 **0** 时，每个组会在一个任务中处理。该字段位于聚合操作的 **输入** 选项卡中。
- 未使用分片的聚合操作会按页读取其成员（每次读取 500 个），因此数百万个项目的组不需要全部加载到内存中，但这是在单个工作节点上的一个任务。
- 保持项目大小与文件或分区大小一致，而不是每个项目一行：账本会跟踪每个项目，而数百万个微小项目会带来更高的成本。

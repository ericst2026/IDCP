# 主题分类：网页文本主题
<!-- translation: source=708a2ff9bb5c01bb machine -->

## 用途

**主题分类**为大量文本文件的每一行分配一个**主题**。一个模型会读取每段文本，并从中选出最可能的24个主题中的两个，以及对每个主题的置信度。主题包括：成人内容、艺术与设计、餐饮与美食、游戏、健康、历史、家居与爱好、工业、文学、政治、宗教、科学与技术、软件开发、软件、体育与健身、交通运输、旅游、犯罪与法律、教育与就业、硬件、娱乐、社交生活、时尚与美容、金融与商业。可以使用它来了解语料库的内容，或在训练模型前选择或排除某些主题，也可以在主题之间平衡数据集。

它专为**大量文本**设计：在多个GPU上处理数TB的网络文本。IDCP将其作为包含两个算子的流程运行，来自`topic_classify`包：

- **`topic_tasks`** 将文件分割成**任务**，每个任务包含约100,000行，且不复制任何数据。
- **`topic_classify`** 在GPU上对任务进行分类，每个GPU一个工作节点，并为每个任务生成一个结果文件。

在**流程**下的流程**`example-topic-classify`** 使用了这两个算子，然后统计每个主题的文档数量。从该流程开始。

### 用简单的话解释

逐行分类数十亿行数据会很慢，因此工作被分成多个任务，每个集群中的GPU同时处理自己的任务。每个GPU都会在CPU上获得助手（**分词进程**），将文本转换为模型可以读取的数字，这样GPU就无需等待文本处理。结果是小的Parquet文件，每个任务一个，它们说明了源数据中每一行所属的主题。这些文件不包含原始文本本身：当你需要同时使用文本和主题时，可以将它们重新连接回去。

### 本页使用的术语

| 术语 | 含义 |
|---|---|
| **任务** | 一个Parquet文件的整个**行组**的运行，大约`target_rows`行（默认为100,000行）。流程中的一个项目。 |
| **行组** | Parquet文件存储的块。一个任务总是由完整的行组组成，因此一个存储为一个行组的1,000,000行文件会生成一个1,000,000行的任务。 |
| **Actor** | 一个在整个步骤中保持活跃的Ray工作者。`topic_classify`为每个GPU运行一个Actor：它加载模型一次，然后依次处理任务。 |
| **分词进程** | 一个Actor的CPU进程，读取任务的文本并将其转换为令牌，以批次形式供GPU使用。默认每个GPU有6个。 |
| **令牌** | 词语的一部分，模型读取的内容。模型会读取每段文本的前`max_len`个令牌（默认为512个）。 |

## 你需要什么

| 项目 | 位置 | 说明 |
|---|---|---|
| **GPU Ray 工作节点** | Ray 集群 | 每个节点需配备 NVIDIA GPU，运行 GPU 镜像 `idcp-ray-gpu-ocrfix`（1.3.0 或更高版本；集群运行 1.3.1），NVIDIA 驱动需为 580 或更高版本。该镜像已预装 PyTorch、transformers、tokenizers 和 xformers，因此运行时无需额外安装。详见 [在 Ray 上运行](/docs/running-on-ray)，*GPU 工作节点*。 |
| **模型** | `cold:models/topic-classifier-nourl` | WebOrganizer/TopicClassifier-NoURL 的文件夹，以 Hugging Face 的格式存储，包含模型自身的代码（`modeling.py`、`configuration.py`）。该版本的发布包包含在 `models` 文件夹中：通过 **存储 → cold → models → 上传文件夹** 进行上传。该模型不会从互联网下载。 |
| **文本数据** | 任意存储后端 | 包含文本列（默认为 `text`）的 Parquet 文件，或 JSON Lines 文件。示例读取 `cold:nemotron/` 下的 Nemotron 样本。 |

在 CPU 镜像 `idcp-ray` 上无法运行该步骤：它需要 GPU，且必须从包服务器安装该包的库。

## 运行示例

1. **检查模型。** 打开 **存储 → 冷存储 → 文件夹 → models → topic-classifier-nourl**：它应包含 `config.json`，权重文件（`model.safetensors`），分词器文件和 `modeling.py`。
2. **打开流程** `example-topic-classify` 下的 **流程**。其步骤：

```
tasks       topic_tasks        every Parquet file under cold:/nemotron → tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (one actor each), 4 tasks at a time → cold:tables/topics/<run id>/
   │
per_topic   aggregate_records  documents and average probability per topic
```

3. **运行它。** 运行参数如下：

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend`, `prefix` | `cold`, `nemotron` | 文本文件存储的位置 |
| `target_rows` | `100000` | 每个任务处理的行数 |
| `out_backend`, `out_folder` | `cold`, `tables/topics` | 结果文件的存储位置（每个运行对应一个文件夹） |

预设的**基准测试：cold:/nemotron-bench 中的 12 个文件**会读取更大的数据集，并写入到 `tables/topics-bench`，以测量速度。

4. **查看运行状态。** 在运行页面上，`topics` 步骤会显示其任务。其日志每 30 秒显示一条吞吐量信息（见下文 *速度* 部分）。
5. **查看结果。** `per_topic` 步骤中每行对应一个主题：`docs`（文档数量）和 `avg_prob`（模型平均置信度）。结果文件位于 **存储 → cold → tables/topics/<运行ID>/**。

示例中省略了样本中的 `Nemotron-Code-Metadata` 文件夹（在 `tasks` 步骤中设置 `exclude`）：这些文件没有文本列，其任务会失败。

**第二次运行**会重用所有文件未发生变化的任务（运行的缓存）：只有新文件或更改的文件才会再次被分类。如果更改了 `target_rows`，则会生成新的任务，因此所有内容都会重新分类。

## 两个算子

### topic_tasks

列出 `backend`/`prefix`（包括子文件夹）下匹配 `include` 且不匹配 `exclude` 的文件，并仅读取每个 Parquet 文件的 **文件尾部**：每个行组有多少行。根据这些信息生成任务。没有文件被复制，因此即使列出数千个文件也非常快速。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend`, `prefix` | `cold`, 空 | 文件所在位置 |
| `include` | `["**/*.parquet"]` | 哪些文件（`**` 表示任意深度）；对于 JSON Lines 文件为 `["**/*.jsonl"]` |
| `exclude` | `[]` | 排除的文件，例如 `["**/stats/**"]` |
| `target_rows` | `100000` | 每个任务的行数（整个行组，因此任务可能略大） |
| `threads` | `32` | 同时读取的文件尾部数量 |

每个任务是一个条目，其键如 `part-00000/rg00000-00002`（`part-00000.parquet` 文件的行组 0 和 1）。JSON Lines 文件始终是一个任务：无法从中间读取。

### topic_classify

在 GPU 上运行，使用策略 **`ray_actors`**：**replicas** = 一次同时工作的 GPU 数量，每个 GPU 一个 actor。您最常更改的参数如下：

| 参数 | 默认值 | 含义 |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | IDCP 存储中的模型文件夹 |
| `text_col` | `text` | 包含文本的列 |
| `keep_cols` | `id` | 复制到结果中的列，逗号分隔（`id,url`） |
| `max_len` | `512` | 模型读取的每个文本的标记数：**最大的速度调节器**（越小越快，但长文本会根据较短的开头进行判断） |
| `token_budget` | `131072` | 每个 GPU 批次的标记数：如果 GPU 内存不足，可以降低此值 |
| `tok_workers` | `6` | 每个 GPU 的标记器进程数 |
| `save_probs` | `false` | 也存储所有 24 个概率 |

所有参数及其内部作用详见 [标准算子](/docs/standard-operators#topic_tasks-and-topic_classify)，*topic_classify: 主题*。代码的逐步实现详见 [标准算子：它们如何工作](/docs/operators-explained#topic_tasks-and-topic_classify)。

### 任务如何分类

```
one actor = one GPU
  tokenizer processes (CPU, 6)        GPU loop                  writer
  read the task's text column  ─▶     model in bfloat16,   ─▶   one Parquet file per task
  cut, tokenize, sort by length,      xformers unpadding        into the step's folder
  make batches
```

1. 一个分词进程处理整个任务：它只读取文本列和其行组的`keep_cols`，将每个文本切割为`max_len × chars_per_token`个字符，对其进行分词并按长度排序，这样每个批次中的文本长度大致相同，从而减少填充的开销。
2. GPU循环按批次运行模型。使用xformers（在图像中），填充不会产生任何计算开销。
3. 写入器将每个任务的结果合并并写入文件。当任务的文件被存储时，该任务的项即完成。

模型在每个**actor**上仅加载一次。每台机器从存储中将模型文件**仅复制一次**到其模型缓存（在Ray容器中为`/home/ray/.cache/idfp/models`）；该机器上的其他actor使用相同的副本。当存储中的文件发生变化时，下一次运行会再次复制这些文件。

## 它写入的内容

每个任务对应一个Parquet文件，不包含文本：

| 列 | 含义 |
|---|---|
| *`keep_cols`列* | 例如`id`，如源文件中的内容 |
| `row_idx` | 在其**源文件**中的行号，从0开始 |
| `topic_id`, `topic` | 最可能的主题：其编号（0–23）和名称 |
| `topic_prob` | 模型对该主题的置信度（0–1） |
| `topic2_id`, `topic2_prob` | 第二可能的主题 |
| `probs` | 所有24个概率值，仅在`save_probs`时存在 |

任务的文件路径为`<out_folder>/<run id>/<file>/rgAAAAA-BBBBB.parquet`：源文件的路径，然后是其行组。**要将主题与文本放在一起**，将结果文件与其源文件进行连接：源文件的行`row_idx`对应结果文件的行。如果`keep_cols: id`，也可以通过`id`进行连接。

## 速度和资源配置

每隔30秒，步骤的日志会显示一行如 `docs/s=… tok/s=… pad_eff=… gpu_busy=…` 的内容：

| 值 | 表示的含义 |
|---|---|
| `docs/s` | 该GPU每秒处理的文档数：总行数 ÷ (`docs/s` × GPUs) 可以大致估算运行时间 |
| `pad_eff` | 实际令牌数 ÷ 带填充的令牌数：接近1表示良好 |
| `gpu_busy` | 接近1：GPU是瓶颈，这是理想状态。明显低于1：GPU在等待文本，因此可以增加 `tok_workers`（以及与之对应的 `num_cpus`）或使用更大的批次大小 |

如何配置运行：

1. **计算任务数量**：大约是总行数 ÷ `target_rows`，每个文件至少一个任务。较小的行组可以使得任务更均衡；一个文件写成一个大的行组则是一个大的任务（参见 `split_parquet` 以写入较小的行组）。
2. **GPU**：副本数 = 想要使用的GPU数量（如果可用GPU较少，可以先启动较少的副本）。确保任务数量明显多于副本数 × 批次大小，以避免最后GPU空闲。
3. **批次大小**（每次一个actor获取的任务数）：至少为 `tok_workers`（6），以确保每个分词进程都有任务。
4. **CPU**：该步骤的资源为 `num_gpus: 1, num_cpus: 16`。分词进程使用 `tok_workers × tok_threads` 个线程（默认为12）；当你更改这些参数时，也要更改 `num_cpus`。
5. **先尝试一个小规模运行**：将 `prefix` 或 `include` 指向一个或两个文件，查看 `docs/s` 和 `gpu_busy`，然后再运行全部内容。

## 与独立程序相比

该包**就是**topic_classify程序：它自己的代码用于读取文件、分词、批处理、模型和写入结果，因此一个流程会**生成相同的输出文件**。只有这些方面不同：

| | 程序 | 在IDCP中 |
|---|---|---|
| 任务 | `make_tasks.py`填充一个Redis队列 | `topic_tasks`将它们作为运行中的项目创建 |
| 文件 | 一个共享文件夹（`--data-root`，`--output`） | IDCP存储：输入文件夹和步骤的输出文件夹 |
| 重新执行任务 | 存在的输出会被跳过 | 运行的缓存、重试和进度 |
| 安装 | 程序的`wheels`文件夹，每台机器都需要 | 无需安装：GPU Ray镜像已经包含了所有库 |
| transformers | 仅支持4.x版本 | 支持4.x和5.x版本（该包会重建transformers 5在加载此模型时留空的部分） |

该程序的`wheels`文件夹包含其他版本的库（例如，用于CUDA 13的torch 2.15；镜像中使用的是用于CUDA 12.8的torch 2.11）。**不要在Ray工作节点上安装这些wheel包**：它们会替换镜像中的库，而其他GPU算子和vLLM都需要这些库。结果的主题是相同的；不同库版本之间的概率最后几位数字可能会有所不同。

## 故障排除

| 你看到的问题 | 原因 | 应该怎么做 |
|---|---|---|
| 任务因 *KeyError: text column 'text' not in [...]* 而失败 | 该文件没有 `text` 列 | 将 `text_col` 设置为文件的文本列，或使用 `exclude` 在 `topic_tasks` 中排除此类文件。**file_info** 显示文件的列信息。具有不同列名的文件需要单独的 `topic_tasks` → `topic_classify` 步骤。 |
| *model …: no files there* | 存储中的模型文件夹为空或名称错误 | 将模型文件夹上传到 `cold:models/topic-classifier-nourl`，或设置 `model` |
| 步骤等待但从未开始 | 没有空闲 GPU 供 actor 使用 | 查看仪表盘上的 **Ray workers**；减少副本数，或等待其他运行完成 |
| *GPU … has X GB free … but the step needs N GB* | 其他程序正在使用 GPU | 在 GPU 空闲时重新运行（参见 [Running on Ray](/docs/running-on-ray)，*GPU memory*) |
| CUDA 内存不足 | 批次太大，超出 GPU 容量 | 降低 `token_budget` 或 `max_bs` |
| 工作节点内存（RAM）不足 | 一次持有大量大型任务 | 降低 `target_rows`、`tok_workers` 或 `prefetch` |
| 日志警告 *xformers unpadding disabled* | 缺少 xformers（不是 GPU 镜像） | 使用 GPU 镜像；没有 xformers 也能运行，但速度会慢很多 |
| 运行缓慢，`gpu_busy` 远低于 1 | 分词器进程无法跟上 | 增加 `tok_workers`（和 `num_cpus`），更大的批次大小，或更小的 `max_len` |

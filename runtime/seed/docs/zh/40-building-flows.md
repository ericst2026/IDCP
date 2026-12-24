# 构建流程
<!-- translation: source=be3e2d2d72b4a00e machine -->

打开 **流程**，然后 **新建流程**（或某个流程的名称）。编辑器包含三个部分：左侧是算子，中间是画布，右侧是所选步骤的设置。

## 添加步骤

- 在左侧搜索算子（每个词必须出现在名称或描述中），按类型或形状进行筛选，然后将算子 **拖拽** 到画布上，或 **双击** 它以在所选步骤之后添加该步骤（单击仅高亮显示）。
- 使用 **Ctrl+K** 或 **双击空白画布**：快速搜索框；按 **Enter** 或 **双击** 一个算子，将步骤添加到该位置（单击仅高亮显示），并且已与所选步骤连接。
- 左侧面板还列出了该流程中的算子、你的 **收藏**（☆）和 **最近使用的** 算子。
- **新建内联逻辑**（左侧面板顶部的折叠框；其轮廓在你第一次打开它之前会闪烁）可在流程中保存一次性 Python 代码：详见下方的 **内联逻辑** 部分。

通过从一个框的底部句柄拖拽到另一个框的顶部句柄来连接步骤。使用 Delete 键删除一个框或箭头。如果连接会导致循环（一个环路），则会被拒绝。

每个步骤都有一个 **id**：其面板顶部的名称（`ocr`、`chunk`、`totals`）。点击它可重命名该步骤。id 会被用于文件夹名称（`runs/<run id>/<step id>/`）和其他步骤（输入、查找、合并）中，因此不能包含 `/`、`.` 或 `$`，不能以空格开头或结尾，且最多为 100 个字符。两个步骤不能有相同的 id。

## 步骤面板

点击一个框以打开其面板。顶部显示步骤的 ID、其 **形状** 和一个垃圾桶图标（删除该步骤）。形状表示该步骤如何将项目转换为结果：

| 形状 | 功能 | 示例 |
|---|---|---|
| `source` | 生成流程的项目；没有输入 | 列出文件夹中的文件 |
| `map` | 一个项目输入，一个结果输出 | 提取 PDF 的文本 |
| `split` | 一个项目输入，多个子项目输出 | 将文档切分成块 |
| `merge` | 将一个项目的子项目合并为一个结果 | 将校正后的块合并为文档 |
| `aggregate` | 所有项目（或其中一组）合并为一个结果 | 每个类别的总计 |
| `sink` | 将每个项目写入运行之外的系统 | 将行加载到数据库中 |

形状来源于算子（或你的内联代码）。面板包含以下标签页：

| 标签页 | 内容 |
|---|---|
| **逻辑** | 算子（**更改…** 以选择另一个）及其 **版本**：空 = 最新版本，`1.2.0` = 精确版本，`^1` = 最新 1.x 版本，`draft` = 算子的保存工作副本（仅限测试运行） |
| **输入** | 该步骤读取的步骤；`when:` 条件（例如 `rows > 0`）；一个 **查找**：另一个步骤的完成结果，用于条件或该步骤的代码；多个输入的连接；`group_by` 用于聚合 |
| **参数** | 算子的参数；`${params.name}` 使用运行参数 |
| **执行** | 在 Ray 上如何运行：参见 [在 Ray 上运行](/docs/running-on-ray) |
| **输出** | 结果去向；**导出为数据集** 以便其他流程读取 |
| **检查** | 对步骤数据的质量检查：参见下方的 *质量检查* |

点击空白画布以查看 **流程设置**：名称、描述、运行参数、**工作存储**（该流程运行时写入文件的位置）和触发器（一个 cron 调度，或 *当此数据集获得新版本时*）。每个设置在下方的 **流程设置** 中都有详细说明。

每个标签页将在下方逐字段进行解释。

### 逻辑

**对于使用算子的步骤：**

| 字段 | 含义 |
|---|---|
| **算子** | 算子的名称，带有徽章：*官方*（由管理员发布）或 *自定义*。**更改…** 打开快速搜索选择另一个算子；该步骤保留其 ID、输入和其他设置，以及新算子也拥有的参数。IDCP 在删除其他版本之前会询问，且在删除旧算子的固定版本之前也会询问 |
| **版本** | 运行的算子版本。请参见下表 |
| **查看代码** | 打开算子的代码，只读。从这里，**作为内联步骤复制** 将其复制到此步骤中作为内联逻辑 |

**版本** 字段：

| 你输入 | 运行使用 | 使用场景 |
|---|---|---|
| *(空)* | 最新的 **活动** 版本（被撤回的版本永远不会使用） | 你总是希望使用最新的修复 |
| `1.2.0` | 恰好这个版本 | 结果不能在你决定之前改变 |
| `^1` | 最新的活动 `1.x` 版本 | 你希望获得修复，但不希望出现可能改变结果的新主版本 |
| `draft` | 算子的保存 **工作副本** | 你正在测试算子本身的更改 |

小贴士：

- 版本在 **每次运行开始时** 选择。当字段为空时，新的算子版本会从下一次运行开始改变流程的执行（并且其项目会重新计算，因为代码发生了变化）。
- `draft` 仅适用于测试运行（**编辑器中的运行**）。**发布版本** 拒绝包含 `draft` 步骤的流程：首先发布算子，然后在此处设置其版本。
- 撤回或缺失的版本会在运行开始前停止运行，并给出原因。

**对于内联步骤**（在流程中保存的 Python 代码），标签显示 **编辑代码** 和 **依赖项**：代码需要的 pip 包，每行一个（例如 `pandas==2.2.2`）。依赖项由 Ray 为步骤的工作者安装；使用策略为 `local` 的步骤不会安装这些依赖项。请参见下方的 **内联逻辑** 部分。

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

#### 条件（当）

只有满足条件的项会被计算，其余项会被**跳过**：它们会**保持原样**传递给下一步（下一步接收到的输入与之前相同）。

条件将项的**字段**与一个值进行比较：

| 部分 | 允许 |
|---|---|
| 字段 | 上一步返回的小值（数字、true/false、最多64个字符的短文本；不包括`text`），或数据源给项的值（其元数据，如`size`）。带点的名称可以深入访问：`lookup.threshold` |
| 运算符 | `<` `<=` `>` `>=` `==` `!=` |
| 值 | 数字（如`0.8`、`-3`、`1e6`）、带引号的文本（如`"pdf"`）、`true`、`false`、`null`、运行参数`params.name`，或`lookup.field`（见下文的**查找**） |
| 多个子句 | 用`and`连接：`score < 0.8 and pages >= 2`。不支持`or` |

示例：

| 条件 | 计算满足以下条件的项 |
|---|---|
| `rows > 0` | 上一步返回至少一行 |
| `score < params.threshold` | 分数低于运行参数`threshold` |
| `lang == "en"` | 字段`lang`的值为文本`en` |
| `pages >= 2 and pages <= 50` | 文档有2到50页 |

常见问题：

- 如果字段**缺失**或**为null**，条件为假：项会被跳过。
- 类型必须匹配：`score < "0.8"`（文本）永远不会通过数字的比较，且`lang == en`（无引号）在保存或运行时会被拒绝。
- `params.threshold`（不使用`${}`）是条件读取运行参数的方式；该参数必须存在于**流程设置 → 运行参数**中。
- 在聚合步骤中，条件会针对每个组进行一次检查，检查组的字段（`count`和`group_by`的值）。

#### 查找

**查找** 给步骤提供**另一个步骤**的最终结果：在条件中如 `lookup.<field>` (`score < lookup.threshold`)，在步骤代码中如 `ctx.lookup`。选择：

- **查找**：要读取的步骤。列表显示所有不是该步骤下游的步骤，以及其形状（当它有 **group by** 时，聚合步骤显示为 "(one result per *field*)")。
- **匹配**：每个项目获取查找结果的哪一部分。**group**：该项目所属组的聚合结果。**field**：该项目的键等于该条目某个字段的项目；设置 **On**（该字段，例如 `customer_id`），如果查找项目的键不是以该字段为基准，则设置 **查找项目的键字段**。**all**：查找步骤中的所有项目，仅用于代码（例如 `join_records`）。

完整解释、示例和常见陷阱：**使用另一个步骤的结果（查找）** 部分。

#### 邻居上下文

**邻居上下文** 给步骤提供只读访问权限，可以访问当前项目**旁边的**项目，这些项目来自**split**步骤的输出：对于一个块，同一文档中前一个和后一个块的文本。选择 split 步骤和一个 **窗口**（每侧 1 到 5 个邻居；默认为 1）。

该步骤的输入（必须是 JSON，一个字典）然后会有一个额外的键：

```python
{"text": "chunk 4 ...", "score": 0.4,
 "context": {"prev": ["chunk 3 ..."], "next": ["chunk 5 ..."]}}
```

使用此功能当一个块无法单独修复时：需要前一句的OCR更正，或需要上下文段落的摘要。

小贴士：选择**拆分步骤本身**（创建块的步骤）；邻居的`text`字段从其输出中读取。第一个块的`prev`为空，最后一个块的`next`为空。`context`在结果写入前会被移除。更改上下文会重新计算该步骤。即使拆分步骤的项是从之前的运行中重用的，此功能也适用。

#### 按字段分组（聚合步骤）

此功能显示在**聚合步骤**中。为空：**所有输入项都合并为一个结果**。字段名（如`category`、`doc`）：**每个字段值对应一个结果**。值从项的结果字段中读取，若没有则从其元数据中读取。

示例：在`score`步骤之后（每个块对应一个项，包含字段`doc`），使用**按`doc`分组**的聚合，将为每个文档生成一个结果。

小贴士：

- 聚合步骤**在其输入步骤完成时才开始运行**（它需要所有成员）。聚合步骤有且仅有一个输入。
- 缺少该字段的项会被归入名为`(none)`的组。值中包含`/`的字段在结果的键中会写成`_`。
- 如果输入项中有失败的项，聚合步骤不会运行，所有组都会标记为*上游失败*，除非流程启用了**容忍失败项**，并且输入步骤的失败项比例在其容忍范围内：此时聚合步骤会在成功项上运行。使用**重试失败项**功能来获取其余项的结果。

#### 分片大小（并行聚合）

当聚合算子可以分部分处理（它具有 `partial()` 和 `combine()` 方法）时显示。每个组会被切分成大约包含此数量成员的**分片**；这些分片会在多个工作节点上并行运行，然后一个任务将它们的结果合并。

| 值 | 效果 |
|---|---|
| *(空)* | 每个分片包含 1000 个成员 |
| 更小的数字 | 更多的工作节点同时运行（在大组上更快） |
| `0` | 不进行分片：每个组一个任务 |

分片的大小在一半到两倍之间。当你添加几个成员时，只有这些成员周围的分片会被重新计算；其他分片会**重用**缓存中的结果。

#### 合并子项（合并步骤）

用于**合并**步骤。选择**拆分**步骤，该步骤将此步骤的子项重新组合（例如 `chunk`）。该步骤必须位于此步骤的上游。合并操作会等待**某个项的所有子项**都到达，然后按**原始顺序**获取它们。

如果其中一个子项失败，合并项会被标记为 *上游失败*（“1 个部分失败”）：重试失败的子项，然后重新运行合并。

#### 本步骤代码打开（使用）的数据源

用于调用 `ctx.datasource("name")` 的代码白名单（一个自定义或内联算子，直接读取数据库）。选择它可能打开的已注册数据源。如果没有设置，调用会失败并提示“必须在 `uses` 中声明数据源 …”。

对于 `datasource_read`、`datasource_write` 和其他在 **参数 → datasource** 中明确指定数据源的步骤，不需要设置此白名单：该数据源会自动被允许。详见 [数据源](/docs/data-sources)。

### 参数

**参数** 标签页中，每个参数都有一个字段，包含其描述。字段的类型与参数的类型匹配：

| 类型 | 字段 |
|---|---|
| 文本 | 文本框 |
| 数字 | 文本框，接受数字（或 `${params.…}` 引用） |
| true / false | 复选框 |
| 固定选项列表 | 下拉框 |
| 列表或对象 | 小型 JSON 框 |
| `datasource` | 已注册数据源的可搜索列表 |

字段保持原样时使用算子的 **默认值**（显示在字段中）。字段下方的 **所有参数（JSON）** 显示该步骤的参数作为 JSON：方便复制，或一次设置多个参数。名称以 `_` 开头的参数是内部参数，会被隐藏。

**运行参数。** 使用 `${params.name}` 来引用运行参数（详见下方的 **运行参数**）：

| 你输入 | 步骤获得 |
|---|---|
| `${params.limit}`（整个值） | 参数及其类型：数字保持为数字 |
| `scans/${params.folder}/`（在文本中） | 文本，值被替换为：`scans/batch-07/` |

常见问题：

- 如果算子没有该参数名，保存或运行时会拒绝（“未知参数(s) …”）。请检查拼写。
- 如果数据源或存储后端名称未注册，也会被拒绝，即使它来自运行参数（在运行开始时检查，使用运行的值）。
- 修改参数会重新计算该步骤。后续步骤仅在结果实际变化的项目上重新计算。不使用该参数的步骤会被复用。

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

如果在之前的任何一次运行中存在该项，它将被**复用**：不会重新计算，而是指向当时写入的文件。这就是为什么一个未更改的流程的第二次运行几乎是瞬时的，只有你修改的部分才会被重新计算。

| 缓存设置 | 效果 |
|---|---|
| **默认（开启）** | 尽可能复用。对于标记为非确定性（例如LLM调用）的操作符，默认是**关闭** |
| **开启** | 即使是非确定性操作符也进行复用：你将得到与上次相同的结果 |
| **关闭** | 始终重新计算这一步 |

更改**执行**设置（策略、批处理大小、资源）不会重新计算任何内容：它们不包含在缓存键中。若要不更改流程的情况下重新计算一次，可以使用运行对话框中的**从头重新计算**或**缓存：忽略缓存**（参见 [运行](/docs/runs)）。

在YAML中，步骤还可以预留内存：`resources: {memory: 4000000000}`（字节）。这些值在保存或运行时进行检查：`num_cpus`、`num_gpus` 和 `gpu_memory_gb` 必须是大于等于0的数字，`memory` 必须是大于0的字节数。

### 输出

**结果存储的位置。** 每个项目的输出结果会写入流程的 **工作存储** 中的运行文件夹：`runs/<run id>/<step id>/<item key><extension>`（面板显示路径）。键保留输入的文件夹结构：`list_files` 会将文件 `scans/a.pdf` 的键设为 `scans/a`（不带扩展名），因此步骤 `ocr` 会写入 `runs/<run id>/ocr/scans/a.md`（扩展名取决于算子）。一个拆分步骤会将其子项写入为 `<item key>/0000.json`、`0001.json` 等。

**写入输出文件夹。** 勾选此选项可将步骤的文件写入你选择的文件夹，而不是运行文件夹：选择存储和文件夹（**浏览…** 显示存在的文件夹）。每个运行会写入其自己的子文件夹，文件夹名称为运行 ID：`<storage>:<folder>/<run id>/<item key><extension>`。与运行文件夹不同，输出文件夹在清理运行时**不会被删除**，因此适用于你保留并后续使用的成果：调整大小的表格、最终导出。没有文件被复制：步骤直接写入该文件夹，后续步骤从该文件夹读取文件。

| | 运行文件夹（默认） | 输出文件夹 |
|---|---|---|
| 路径 | `<work storage>/runs/<run id>/<step id>/<key>` | `<storage>:<folder>/<run id>/<key>` |
| 是否被运行清理删除 | 是 | 否：当你不再需要它时，需在存储页面手动删除 |
| 适用于 | 中间结果 | 你保留的结果 |

小贴士：
- 文件夹可以使用运行参数，例如 `tables/${params.name}`。
- 文件夹不能是存储的顶层或位于 `runs/` 下（运行清理的区域）。源步骤没有输出文件夹（它只列出项目），也没有像 `publish_files` 这样的汇步骤（它按照自己的参数写入位置）：在生成文件的步骤上设置输出文件夹，例如 `split_parquet`。然后不需要 `publish_files` 步骤：文件一次写入到你保留的文件夹中。
- 更改文件夹会使步骤重新运行。如果输入未更改，重新运行会**重用**早期运行的文件（在该运行的子文件夹中）：不会写入新文件。使用步骤上的 **从重新计算** 来重新写入。
- 在 YAML 中：`output: {backend: cold, path: tables/resized}`。

**导出为数据集（其他流程可读取）。** 输入名称（例如 `ocr-md`）以与其他流程共享此步骤的结果。该步骤的结果会成为数据目录中的一个**导出类型**数据集。每个**成功运行的已发布版本**都会添加该数据集的一个**新版本**，包含该步骤完成的项目。其他流程通过 `asset_items` 源步骤读取它，并在新版本出现时自行启动（参见下方的 **触发器** 和 [数据集](/docs/datasets)，*导出数据集*）。一旦存在，**打开数据集页面**会显示其版本和使用者。导出数据集之前称为 *数据资产*。

| 运行 | 是否生成导出数据集的新版本？ |
|---|---|
| 调度或传感器运行、重新运行“使用最新已发布版本”或“如之前”运行的已发布运行 | 成功时是 |
| 工作副本的测试运行（编辑器中的 **运行** 或重新运行“使用工作副本”），以及在 **发布版本** 后立即运行（当工作副本与已发布版本相同） | **否** |
| 在 **样本** 上运行（仅前几项：部分数据），以及已发布版本的运行 | **否** |
| 失败运行，或有 **错误** 质量检查失败的运行 | **否** |

小贴士：为每个导出操作赋予一个清晰的名称，确保没有其他流程使用相同的名称（两个流程导出相同名称会导致它们的版本混合在一个数据集中）。清空字段以停止导出。导出操作会与流程一起保存，因此需要**发布版本**才能生效。

### 检查

对步骤数据进行质量检查，当该步骤的所有项都完成时运行：例如“至少一行数据”、“`id` 字段永不为空”。每个检查都有一个**严重程度**：*错误* 会导致运行失败（并且不会生成其导出数据集的新版本），*警告* 仅会报告问题。详见下方的*数据质量检查*。

## 使用其他步骤的结果（查找）

通常，一个步骤只能看到自己的输入。**查找**功能可以为它提供**另一个步骤**的已完成结果：一个从数据中计算出的限制值、订单的客户信息、一个完整的较小表用于连接。该步骤会在查找步骤完成后才开始执行，每个项目都会获得该结果的一部分：

| 匹配类型 | 每个项目获得 | 查找步骤可以是 | 在条件中 | 在代码中 |
|---|---|---|---|---|
| **group**（默认） | 该项目所属组的聚合结果（其聚合的 **group by** 值） | 一个聚合步骤 | `lookup.threshold` | `ctx.lookup["threshold"]` |
| **field** | 查找项目的字段，其键等于该项目的 **On** 值（例如 `customer_id`） | 任何不是该步骤下游的步骤（不是拆分步骤） | `lookup.discount` | `ctx.lookup["discount"]` |
| **all** | 查找步骤中的所有项目，每个工作者读取一次 | 任何不是该步骤下游的步骤（不是拆分步骤）；最多 500,000 行和 200 MB | — | `ctx.lookup`（一个表，详见下文） |

在 YAML 中，`lookup: threshold` 是匹配组的简写形式；其他模式则以映射形式书写：

```yaml
lookup: threshold                                              # group: the aggregate's result for the item's group
lookup: {step: customers, match: field, on: customer_id}       # field: the customers item keyed by the item's customer_id
lookup: {step: customers, match: field, on: code, key_field: code}  # field, matching the lookup items' `code` field instead of their key
lookup: {step: customers, match: all}                          # all: every customers item, for the code
```

### 分组匹配：按组计算限制

一个条件（`when`）通常将一个项目的字段与一个数字或运行参数进行比较：`score < 0.8`，`score < params.threshold`。当限制必须**从数据中计算得出**时，请在**聚合**步骤中进行计算，并通过查找让条件读取该值。

示例（`pdf-ocr` 流程）：仅纠正那些明显比同一文档中最佳块差的块。

```
chunk ─▶ score ─┬────────────────────────────▶ correct   when: score < lookup.threshold
                └─▶ threshold (chunk_threshold,            lookup: threshold
                     group_by: doc)  ── one threshold per document ──┘
```

1. 添加一个聚合操作，计算 `chunk_threshold`，在 `score` 之后，**输入 → 按字段分组**为 `doc`（每个文档一个结果：其两个最佳分数的平均值，乘以 `factor`）。
2. 在过滤步骤（`correct`）中，**输入 → 查找**：选择 `threshold`（**匹配**：分组）。
3. 其条件为：`score < lookup.threshold`。

对于每个 chunk，平台会使用 `threshold` 的结果，**对应 chunk 自身文档的值**（查找步骤的 `group_by` 值，此处为 chunk 的 `doc` 字段），并进行比较。如果没有在查找步骤中使用 `group_by`，则每个项都会使用同一个单一结果。通过条件的 chunk 会被计算；未通过的 chunk 会被**跳过**，并保持原样传递，如同任何条件判断一样。

### 匹配字段：具有匹配键的项

使用它时，每个项都指代另一个步骤中的**一个**项，例如订单指代其客户。示例：每个订单一个项（字段 `order_id`、`customer_id`、`amount`），并有一个步骤 `profiles`，每个客户一个项，按客户 ID（`c1`、`c2` 等）键值存储，其结果包含字段 `credit_limit` 和 `segment`。只审查超过客户信用额度的订单：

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

没有 `lookup.<field>` 用于每个项的匹配所有，因此条件无法使用它（保存时被拒绝）。你自己的代码将其读作 `ctx.lookup`（参见 [编写算子](/docs/writing-operators)）。

### 需要了解

- 该步骤在 **查找步骤** 和其 **输入** 都完成时才开始：它需要整个结果。
- 查找是每个项的 **缓存键** 的一部分。按组和字段：当某个项的查找结果发生变化时，该项将被重新计算，其他项则被重用。按全部：整个查找侧都会被计算，因此 **任何** 变化（一个客户增加，一个客户更改）都会导致 **所有** 项重新计算。
- 查找结果的任何字段都可以使用：`lookup.threshold`、`lookup.chunks` 等。查找适用于具有 **一个输入** 的步骤，这些步骤逐个处理项（而不是源或聚合）。

### 常见陷阱

- **无匹配项会被跳过。** 如果某个项没有对应的值（没有 `doc`，没有 `customer_id`）或没有匹配的查找项，它将获得一个空的查找结果，因此对 `lookup.…` 的条件判断为假，该项将被 **跳过**（保持不变）。如果没有条件，它将被计算，但 `ctx.lookup` 为空。
- **匹配所有有大小限制。** 每个工作节点在内存中保存整个查找侧，因此最多只能有 **500,000 行** 和 **200 MB** 的文件。如果更大，则该步骤的项会失败，提示 *lookup "…" 对于匹配所有来说太大*；使用匹配字段（每个项单独匹配）或使查找步骤的结果更小。
- 查找步骤 **不能** 是该步骤的下游步骤，匹配组需要一个 **聚合**，匹配字段需要 **On**，并且拆分步骤不能被查找（其子步骤属于后续步骤）：查找该步骤之后的步骤。
- 在条件中使用 `lookup.…` 但未选择查找步骤会被拒绝。

## 保存、运行、发布

工具栏：版本选择器、视图切换（画布 / 分屏 / YAML）、自动布局、相关流程、删除、**保存**、**发布版本**、**运行**。一个徽章显示流程是否有问题（"2 个问题"）或是否为"有效"。

1. **保存** 保留工作副本。从它不会自动运行任何内容。
2. **运行** 默认运行屏幕上显示的内容（保存后运行）。一旦流程有发布版本，运行对话框可以运行该版本。在运行对话框中使用 **示例** 只尝试前几项。
3. 修复、保存、再次运行：未更改的步骤会从缓存中**复用**，因此只有你更改的部分会被计算。
4. 当准备就绪时点击 **发布版本**：调度器和传感器现在会运行该版本。为下一个版本继续编辑工作副本。

### 工作副本和发布版本

一个流程有一个 **工作副本** 和任意数量的 **发布版本**（v1, v2, …）。

| | 工作副本 | 发布版本 |
|---|---|---|
| 由什么创建 | **保存** | **发布版本** |
| 是否可更改 | 是，每次保存都可以 | 不可以 |
| 由什么运行 | 编辑器中的 **运行**（*测试运行*） | 调度器、传感器、编辑器中的 **运行：发布版本 v3**、**重新运行 → 使用最新发布版本** |
| 是否添加导出数据集的版本 | 否 | 是，当运行成功时 |
| 是否可以使用算子的 `draft` | 是 | 否 |

版本选择器旁边的徽章显示你当前所处的位置："已保存 14:02 · 未发布"、"已保存 14:02 · 未进入 v3"、"与 v3 相同" 或 "有未保存的更改"。

**发布版本** 会询问 *"发生了什么变化？"*（一个简短的信息，例如 "提高评分阈值"），并将屏幕上显示的内容设为下一个版本。如果自最新版本以来没有变化，则不会创建新版本（"自版本 3 以来无变化"）。流程必须没有错误。

要查看旧版本，请在 **版本选择器** 中选择它。打开它不会有任何更改。**保存** 后，它将成为工作副本，因此你可以从它继续（例如撤销一个错误更改，然后再次 **发布版本**）。在 **发布版本** 之后，工作副本就是新版本本身。

旧的运行始终显示流程运行时的确切状态（它们的图和代码会被保留）。

### 两个人编辑同一个流程

没有锁定机制：任何有权限编辑流程的人都可以同时打开和保存流程。为了防止一个人在未察觉的情况下覆盖另一个人的工作，编辑器会记住你打开流程时工作副本最后一次保存的时间。

- 如果**其他人**在你打开流程之后保存了流程，**保存**和**发布版本**按钮会停止并提示：*“(谁)在 (时间) 保存了这个流程，是在你打开之后。是否覆盖？”*
  - **覆盖**：屏幕上显示的内容将替换他们的更改。
  - **取消**：不保存任何内容。重新加载页面以查看他们的版本，然后再进行更改。
- 当你打开一个在最近15分钟内被其他人保存的流程时，会有一个提示说明这一点：他们可能仍在进行编辑，因此请先与他们确认。
- 你自己的保存操作永远不会触发这个问题，即使是从两个浏览器标签页进行操作。

旧的运行始终显示流程在运行时的确切状态。**相关流程**（工具栏）显示的是通过导出数据集喂入该流程的流程，以及该流程喂入的其他流程。

## 运行参数：一个流程，多个输入

不要复制一个流程（或编辑并保存）以在另一个文件夹中运行它：请为其提供一个**参数**。

1. **流程设置 → 运行参数 → 添加参数**：一个名称（`folder`），一个类型（*文件夹* 可以浏览存储），一个默认值和一个描述。
2. 在一个步骤中，使用它作为 `${params.folder}`（例如 `list_files` → `prefix`）。
3. **运行**：对话框显示每个参数的一个字段，类型检查（数字必须为数字）。仅更改本次运行的值；流程保留其默认值。
4. **预设**：**保存为预设…** 将一组值存储在名称下（"高质量文件夹"）；下次从 **预设** 列表中选择。

每次运行都会记录其参数；在运行页面上**重新运行**使用相同的参数。计划和传感器使用默认值。

**名称**：字母、数字和 `_`，不能以数字开头（`folder`，`min_score`）。两个参数不能共享同一个名称。在 YAML 中也是如此：另一个名称不能作为 `${params.…}` 使用，因此流程会显示错误。

**默认值** 必须符合类型（数字用于 *数字*，`true` 或 `false` 用于 *布尔值*，文本用于 *文本* 和 *文件夹*）：计划和传感器使用默认值，因此在保存时类型错误是一个错误，而不是之后运行失败。

**类型**：

| 类型 | 存储 | 示例默认值 |
|---|---|---|
| **文本** | 任何文本 | `invoices` |
| **数字** | 一个数字；如果它不是数字，运行将被拒绝 | `0.8` |
| **布尔值** | 一个复选框 | `false` |
| **文件夹（存储）** | 存储后端中的文件夹路径，带有 **浏览…** | `incoming/batch-07` |
| **JSON** | 一个列表或对象 | `["*.pdf", "*.png"]` |

在哪里使用它们：

| 地点 | 写法 |
|---|---|
| 步骤的参数 | `${params.folder}` |
| 条件（`when`） | `score < params.threshold`（不需要 `${}`） |
| 您的操作符代码 | `ctx.params["folder"]` |

**预设** 详细说明：预设是一个命名的值集合，一次性保存在流程中（它不是流程版本的一部分）。选择预设会填充字段；之后更改字段会使它再次变为一次性值。垃圾桶图标删除所选预设。每个流程最多 50 个预设；只有可以编辑流程的人才能保存或删除它们。

示例：一个流程将扫描文件夹转换。其参数是 `folder`（文件夹，默认值 `incoming`）和 `dpi`（数字，默认值 `200`）。步骤 `files` 使用 `list_files` 与 `prefix: ${params.folder}`，步骤 `ocr` 使用 `dpi: ${params.dpi}`。要以更高质量运行另一个批次，**运行**，将 `folder` 设置为 `incoming/batch-08` 并将 `dpi` 设置为 `300`，然后 **保存为预设…** "高质量" 以备下次使用。

常见陷阱：

- 一个 **文件夹** 值仅是 **路径**；它位于哪个存储上由步骤自身的 `backend` 参数决定。**浏览…** 打开使用该参数的步骤的存储。在 **流程设置** 中，您可以切换存储，这也会设置这些步骤的 `backend`；在运行对话框中，存储是固定的。
- 删除或重命名一个步骤仍在使用 `${params.x}` 的参数时，保存或运行时会拒绝："${params.x} 不是流程参数"。使用缺失的 `params.x` 的条件也会被拒绝。
- 修改后的默认值只有在您 **保存**（以及 **发布版本** 对于计划和传感器）后才生效。
- 如果流程中没有运行参数，启动运行时会拒绝（"未知的运行参数(s) …"）：请检查拼写。**重新运行** 之前的运行会丢弃所选版本不再拥有的参数。

## 内联逻辑：在流程中使用 Python

并不是每一段逻辑都需要一个算子。**内联逻辑**是直接写入流程中某一步骤的 Python 代码：无需选择名称，无需发布版本。使用它来处理一次性粘合操作（重命名字段、修复格式、快速过滤）；当其他流程也可能使用它时，创建一个**算子**。

| | 内联逻辑 | 算子 |
|---|---|---|
| 存储位置 | 该流程（与之一起保存，与发布版本一起版本化） | 算子库 |
| 被其他流程复用 | 否 | 是 |
| 自有版本，可回滚，被使用 | 否 | 是 |
| 代码 | 相同的 Python：`flowsdk`、`process`、`params`、`input_kind`… | |

### 添加一个内联步骤

1. 在编辑器的左侧面板中，展开顶部的 **新增内联逻辑**。
2. 将以下七个起始点之一拖到画布上：

| 起始点 | 从什么开始 | 用途 |
|---|---|---|
| **内联步骤（逐项处理）** | `process(value, ctx)` | 一项输入，一项输出（一个 `map`） |
| **内联步骤（批量处理）** | `process_batch(values, ctx)` | 同样处理，但以批次为单位（适合模型或向量化代码，处理速度快） |
| **内联拆分（1 → 多）** | `shape = "split"`，`yield` 子步骤 | 一项输入，生成多项输出（例如将文档拆分为块） |
| **内联合并（多 → 1，拆分之后）** | `shape = "merge"` | 将一个父步骤的子步骤合并为一个结果（例如将块合并为文档）；设置 **输入 → 拆分步骤** |
| **内联聚合（全部或按组 → 1）** | `shape = "aggregate"` | 所有项生成一个结果，或按组生成一个结果（**输入 → 按组**）：总计、报告、合并表 |
| **内联源** | 一个源类 | 由你自己生成流程的项 |
| **内联汇（写入外部系统）** | `shape = "sink"` | 将每个项写入流程之外的系统（API、通过 `ctx.datasource` 写入数据库） |

3. 像其他步骤一样连接它（从上方的框拖到它）。
4. **双击**该框（或 **逻辑 → 编辑代码**）打开代码。每个起始点都提供了一个带有注释的小型工作示例；你可以对其进行修改。

代码对话框：左侧是编辑器；右侧是 **类**（空表示唯一的 `Operator` 子类），以及合同摘要（为一项编写代码，不使用 Ray 代码，返回值，小数字变为字段）。**完成**将代码保留在该步骤中；**保存**流程以保留更改。

在步骤的 **逻辑** 标签页中，你还可以列出 **依赖项**（每行一个 pip 包），如同算子一样。

### 示例：仅保留大文件的名称

在 `info`（来自 [Your first flow](/docs/your-first-flow)）之后，拖动 **Inline step (per item)**，连接 `info → it`，并编写：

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

**保存**, **运行** 使用 **示例** `3` 来尝试处理三个文件，查看项目，修复，再次运行。其参数 `min_kb` 会显示在步骤的 **参数** 标签页中，如同任何算子的参数一样。

### 从内联代码到算子，再返回

- **提升为算子…**（在代码对话框中）：输入名称、版本（建议）和描述，勾选 **在此步骤中使用它**，然后 **发布**。代码会变成库中的自定义算子，该步骤现在使用 `name@version` 而不是内联代码。其他流程从此可以使用它。
- **复制为内联步骤**：双击使用算子的步骤以读取其代码；此按钮将代码复制到该步骤中作为内联逻辑，以便仅对该流程进行更改（算子本身不会被更改）。

小贴士：内联代码会被缓存，如同算子一样（更改代码会重新计算该步骤及其之后的步骤）；任何可以打开流程的人都可以查看它；发布后的流程版本会保留其内联代码。

## 流程设置

在画布上点击空白区域：右侧面板显示 **流程设置**，这些设置属于整个流程，而不是某个步骤。

| 设置 | 作用 | 是否保存 |
|---|---|---|
| **所有者** | 负责该流程的人；其他人只能以只读方式打开（通过 **保存为我的副本**）。**更改所有者** 是管理员的功能 | 立即保存 |
| **共同编辑者** | 除所有者外，可以编辑、保存、发布和运行流程的人（详见下方的 **所有者和共同编辑者**）。由所有者或管理员设置 | 立即保存 |
| **名称**, **描述** | 流程在列表中和搜索中的显示方式 | 立即保存，离开字段时保存 |
| **文档链接** | 人们阅读该流程的地方：一个文档页面（`/docs/<page>#<section>`）或一个网页地址（`https://…`）。流程列表中的 **文档** 按钮和编辑器工具栏中的 **文档** 按钮会打开它；IDCP 随附的流程有一个文档链接 | 立即保存，离开字段时保存 |
| **运行参数** | 步骤使用的命名值 `${params.name}`；每次运行可能不同 | 通过 **保存**（作为流程版本的一部分） |
| **工作存储** | 该流程的运行写入其步骤输出的位置（`runs/<run id>/`） | 通过 **保存**（作为流程版本的一部分） |
| **容忍失败的项目比例** | 步骤的项目（0 到 50%）中可以失败而不会导致整个运行失败的比例 | 通过 **保存**（作为流程版本的一部分） |
| **触发器** | 以自身启动运行：按计划，或当导出的数据集获得新版本时 | 立即保存 |

运行参数已在上方解释，工作存储请参阅 [存储](/docs/storage)。

“通过 **保存**” 表示：保存后工作副本包含该设置，测试运行会立即使用它，而计划和传感器在 **发布版本** 后使用它。

### 工作存储

每个流程运行的步骤结果写入的存储后端，位于 `runs/<run id>/` 文件夹中。除非有特殊原因，否则请保持为 **平台默认**；默认值由管理员设置（默认为 `warm`）。

当流程写入大量数据（将其放在一个大而便宜的后端）或需要快速访问（一个靠近集群的快速后端）时，可以选择其他后端。此选择适用于 **新** 运行；之前的运行会保留其文件在原位置。从缓存中**重用**的结果不会被复制：它们保留在计算它们的运行的文件夹中。

要释放空间，请删除旧运行的文件：参见 [Runs](/docs/runs) 和 [Storage](/docs/storage)。

### 所有者和协作者

一个流程有 **一个所有者**，并且可选地有一组 **协作者**，这样团队可以共同处理同一个流程，当所有者不在时，没有人会被阻塞。

| 身份 | 可以 |
|---|---|
| **所有者** | 所有操作：编辑、保存、发布、运行、控制其运行、删除流程、选择其协作者。流程的联系人 |
| **协作者** | 编辑、保存、发布、运行和控制其运行，如同所有者。不能：删除流程、转让流程或更改协作者列表 |
| **管理员** | 所有操作 |
| **其他人** | 只能以只读方式打开，不能运行任何操作；**另存为我的副本** 可以基于此创建自己的流程 |

添加协作者：打开流程，点击画布上的空白区域，然后在 **流程设置 → 协作者** 中输入部分用户的用户 ID（例如 `jsmith`），并选择他们（只有活跃的工程师和管理员可以被选择）。更改会立即保存；通过姓名旁边的 **×** 可以移除某人。一个流程最多可以有 50 个协作者。

- 当管理员将流程交给新所有者时，前一个所有者会作为协作者保留（如果他们不应保留，请移除）。
- 两个人同时编辑同一个流程时，会受到 **同一流程被两人编辑** 中描述的警告保护。
- **流程** 列表显示所有者，如果有协作者则显示为 "+2"（悬停可查看协作者姓名）；**我的** 过滤器显示你拥有或协作者的流程。

### 可容忍的失败项

默认情况下（0%）**一个失败项会使整个运行失败**。这是安全的选择，但对于大量、杂乱的输入（例如数千个扫描文件，其中几个损坏）来说，这意味着运行永远不会成功，因此其导出的数据集也不会获得新的版本。

设置 **可容忍的失败项** 以接受的失败比例，例如 `1`（%）：

- 它是**按步骤检查**的：一个包含 1,000 个项的步骤，最多可以有 10 个失败（或因输入失败而跳过的项）。运行会查看最差的步骤。
- **在限制范围内**，运行会**成功**，并在其页面上显示黄色警告（“成功，但有 3 个失败项…”），其导出的数据集也会像往常一样获得新的版本。失败的项只是简单地不在结果中。
- **在任何步骤超过限制**，运行会**失败**，如同之前一样，且不会发布任何内容。红色消息会指出该步骤，例如“步骤 unz: 1 个项中的 3 个，33.3%；可容忍：5.0%”。
- 无论如何，失败的项都会在运行的 **项** 标签中列出并显示其错误。在 **失败** 的运行，或成功但容忍了失败项的运行中，**重试失败项** 会尝试重新运行它们；重试后，运行会再次检查。

保持数值较小（百分之几）并且仅在可以接受缺失项的流程中使用。最高允许的值为 50%。在 YAML 中，它表示为 `execution.max_failed_ratio`，是一个分数：`0.01` 表示 1%。

小贴士：具有容忍度时，**聚合** 步骤会在其输入步骤的失败比例在容忍范围内时，仅对成功项进行处理。如果超出容忍范围，或没有容忍度，**所有** 组都会被标记为 *上游失败*。（**合并** 步骤只会丢失那个失败子项的项。）

### 数据质量检查

一个运行可以成功但仍产生不良数据：空表、缺失值、行数突然下降。**数据质量检查**可以捕捉到这些问题。它们是**可选的**：没有检查的步骤与之前的行为完全相同。您可以在步骤的**检查**选项卡中找到它们。**数据质量 → 检查结果**会列出所有正在使用的检查及其最新的结果。

**它们的工作方式。**

1. 当运行中的每一项都完成时，平台会读取步骤的数据一次：其输出行，或者对于写入数据源的步骤（`datasource_write`），则是它写入的行。行中的数据意味着表格、JSON、JSON Lines、CSV、Parquet 和 ORC；像 PDF 这样的文件没有行可供检查：包含此类文件的步骤对每个检查都会显示为*未检查*。只有在运行本应成功的情况下（已失败的运行不会进行检查）才会运行检查。
2. 每个检查会给出**通过**、**失败**或**未检查**（数据无法读取）的结果。
3. 严重程度为**错误**的检查失败（或无法检查的检查）会导致**运行失败**，并在运行的错误信息中说明原因，同时该运行导出的数据集不会生成**新版本**。严重程度为**警告**的检查仅报告结果：运行仍会成功。
4. 检查结果会显示在运行页面的(**数据质量检查**)中。失败会发送给启动运行的人、数据的所有者和管理员（通知 `check.failed`）。

在运行过程中写入的表格无法被阻止：检查失败会通知你，但不会撤销写入操作。

要添加一个检查：**检查 → 添加检查**。它初始为*至少 N 行*（最小值 1，严重程度为*错误*）；更改类型，填写其字段（参见下表）并选择严重程度。通过其垃圾桶图标删除一个检查。

带有数字（行数、比例、最小/最大值）的规则旁边还有一个小的可选**警告阈值**框：填写它以提前警告并在超过阈值后才失败（在一个检查中，例如低于 1 行时失败，低于 1000 行时警告）。类型选择器还列出了团队的**检查规则**（分为*官方规则*和*自定义规则*）：在**数据质量 → 检查规则**中创建的预设和条件。参见 [检查规则 → 一个检查中的警告阈值和错误阈值](/docs/check-rules#a-warning-limit-and-an-error-limit-in-one-check) 和 [检查规则：预设和表达式规则](/docs/check-rules#check-rules-presets-and-expression-rules)。

**检查类型。**

| 检查类型 | 通过条件 | 填写内容 |
|---|---|---|
| **至少 N 行** | 数据至少有 *最小值* 行 | 最小值 |
| **永不为空** | 每一行在该字段都有值（不缺失、不为 null 或空白） | 字段 |
| **唯一值** | 没有两行在该字段有相同的值（空值被忽略） | 字段 |
| **仅允许的值** | 该字段只包含列出的值 | 字段，允许的值 (`a, b, c`) |
| **在范围内** | 该字段中的数字在最小值和最大值之间 | 字段，最小值和/或最大值 |
| **少量空值** | 至多有该比例的行在该字段为空 | 字段，最大比例 (%) |
| **行数无大幅下降** | 行数自上次成功运行的发布版本以来没有下降超过该比例 | 最大比例 (%) |
| **文本长度** | 文本字符数在最小值和最大值之间（无空或巨大的训练样本） | 字段，最小值和/或最大值 |
| **聊天格式** | 该字段是一个对话：包含 `role`（system、user、assistant、tool）和 `content` 的消息列表 | 字段 |
| **少量个人数据** | 至多有该比例的行包含电子邮件地址、电话号码或支付卡号 | 最大比例 (%)；一个字段，或留空以适用于所有文本字段 |

有用信息：

- **没有大幅减少行数** 与上次成功运行的 *已发布* 版本进行比较（从不与测试运行比较）。
  不要在增量读取（水位线）上使用它：这些读取仅新行，因此行数会波动。
- 检查会 **读取所有行**（在一个通过中完成该步骤所有检查），因此在非常大的数据上会增加运行的最后阶段时间。
- 测试运行（工作副本）也会运行检查，因此您可以尝试它们；只有已发布的运行会记录数据的质量历史。

每条规则都有详细说明，包括示例和使用场景，详见 [检查规则](/docs/check-rules)。

**选择严重程度。** *错误* 会阻止不良数据：运行失败，其导出数据集不会获得新版本。*警告* 仅通知您。一个好的起点是：对下一步无法处理的问题（空输出、缺失 ID、损坏的聊天格式）使用 *错误*，对“看起来不寻常”的情况（行数减少、空值过多）使用 *警告*，一旦您知道其正常水平，就将警告改为错误。

在 YAML 中，一个步骤的检查看起来像这样（份额是一个分数：`0.05` 表示 5%；`severity` 默认为 `error`，也可以是 `warn`；`warn` 可选地设置一个警告阈值；检查规则通过 `rule` 和 `version` 命名）：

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

数据目录还可以保存对**数据集**的检查（其页面 → **数据质量**）：它们会在已发布的运行写入该数据集时自动运行，无论该运行来自哪个流程。数据集的检查还可以查看整个数据集，而不是当前运行的行，并且可以手动运行（**立即检查**）或按计划运行。步骤的检查始终查看该步骤自身的行（在步骤上设置`scope: dataset`会被拒绝）。详见 [数据集](/docs/datasets)。

## 触发器

触发器可以在不点击**运行**的情况下启动一个运行。有两种类型；一个流程可以使用其中一种、两种或都不使用。

两种触发器共有的规则：

- 触发的运行使用流程的**最新已发布版本**，而不是工作副本。没有发布版本的流程无法被触发（不会启动；API日志会说明原因）。因此：**先发布版本**。
- 它使用运行参数的**默认值**（预设值和一次性值用于手动启动的运行）。
- 触发器在你更改它们时**立即保存**：无需保存或发布。勾选或取消勾选复选框即可开启或关闭触发器。
- 触发的运行与其他运行一样：在**运行**页面中显示，*schedule* 或 *sensor* 表示其启动方式，会重用缓存，并且可以暂停、重新运行或删除。
- 平台每**10 秒**检查一次触发器，因此运行可能在计划时间后最多 10 秒启动。
- 触发器不会等待同一流程的先前运行：如果一个运行仍在进行中，下一个运行仍会启动。请选择一个留有足够时间的计划。
- 对于同时运行的运行数量，**每人限制**（**管理 → 设置**）不适用于触发的运行。

### 定时任务 (cron)

在固定时间运行流程，以 **cron 表达式** 的形式书写：五个字段，用空格分隔。

```
┌ minute        (0-59)
│ ┌ hour        (0-23)
│ │ ┌ day of month (1-31)
│ │ │ ┌ month   (1-12)
│ │ │ │ ┌ day of week (0-6, 0 = Sunday)
0 2 * * *
```

`*` 表示“每一个”。`*/15` 表示“每15个”。`1-5` 表示一个范围，`9,18` 表示一个列表。示例：

| 表达式 | 运行时间 |
|---|---|
| `0 2 * * *` | 每天 02:00 |
| `*/15 * * * *` | 每15分钟 |
| `0 * * * *` | 每小时整点 |
| `30 6 * * 1-5` | 每周一至周五 06:30 |
| `0 0 1 * *` | 每月第一天的午夜 |
| `0 9,18 * * *` | 每天 09:00 和 18:00 |

注意事项：

- 时间是按照**平台时区**来计算的，由管理员在 **管理 → 设置 → 通用 → 时区** 中设置，并在 cron 字段下方显示为 UTC 偏移量（“时间在 UTC+2（平台时区）”）。新安装的平台会使用其运行的服务器时区，除非安装程序设置了其他时区。
- 在开启计划（或更改表达式）后，**第一次运行会在下一个匹配时间**，而不是立即运行。若希望立即运行，点击 **运行** 并在对话框中选择 **运行：已发布的版本**（或保留工作副本进行测试运行）。
- 如果平台在计划时间处于离线状态，它会在恢复后**只启动一次运行**，而不是为每个错过的时间启动一次。
- 如果表达式无法触发，离开字段时会拒绝该表达式，并在下方显示原因：值超出范围（`0 25 * * *`）、永远不会出现的日期（`0 0 30 2 *`，2月30日）或六个字段（秒字段会每分钟触发多次运行）。在计划关闭时，空字段是允许的。
- 只有在流程有已发布的版本后，才能开启计划：计划运行的是最新的已发布版本。

#### 示例：夜间导入

一个流程会列出文件夹中的新文件并加载它们（`folder` 是一个运行参数，默认值为 `incoming`，`list_files` 使用 `backend: cold` 和 `prefix: ${params.folder}`）。

1. 通过 **运行** 构建并测试它；然后 **发布版本**。
2. 流程设置 → **计划（cron）**：勾选并输入 `0 1 * * *`。
3. 每天凌晨 01:00（平台时间）运行最新发布的版本。它已经处理过的文件会从缓存中**复用**，因此只有新文件会被计算。

要更改夜间运行的内容，请编辑流程并再次**发布版本**：下一次计划运行将使用新的版本。

### 当此数据集获得新版本（传感器）

每次**导出数据集**获得新版本时，都会启动流程。这是如何**链接流程**的：一个流程生成数据，下一个流程在数据存在时立即消费它。

1. 在生成数据的流程中，选择要共享的步骤；在其 **输出** 选项卡中，**导出为数据集**（例如 `scans-md`），并**发布版本**。每次成功运行后，现在都会为 `scans-md` 添加一个版本。
2. 在消费数据的流程中，使用 `asset_items` 数据源步骤读取数据集（其 `asset` 参数为 `scans-md`；留空版本参数以获取最新版本）。
3. 流程设置 → 勾选 **当此数据集获得新版本**，并输入（或从列表中选择）数据集名称 `scans-md`。**发布版本** 的消费流程。

小贴士：

- 启用传感器不会为已存在的版本启动运行：它会记住并等待**下一个**版本。若要处理当前数据，手动启动一次运行（**运行** → 在对话框中选择 **运行：已发布版本**，这样它的导出也会被发布）。
- 当导出的数据集尚不存在时，同样的规则适用：其**第一个**版本只会激活传感器；从**第二个**版本开始运行。在依赖链之前生成第一个版本，或手动启动第一个消费运行。
- 更改数据集名称的规则相同：传感器会在新数据集的当前版本上激活并等待其下一个版本。
- 名称必须是某个流程导出的名称（已发布或工作副本中的）；拼写错误的名称会被拒绝。流程不能监视它自己导出的数据集：每个运行都会启动下一个运行。
- 如果在一次检查（10 秒）内出现多个新版本，流程**仅运行一次**，在最新版本上。
- 传感器仅启动流程；流程读取哪个版本由其数据源步骤设置（空 = 最新，这通常是您想要的）。
- 仅**成功运行的已发布版本**（非样本）会生成新版本，因此生成流程的测试运行和样本运行永远不会启动消费者。
- 数据集页面的 **被使用** 选项卡中，**启动流程** 下会显示新版本启动此流程；编辑器工具栏中的 **相关流程** 会显示链路。

#### 示例：捆绑链

`pdf-ocr` 发布 `scans-md`；`doc-stats` 读取它（`asset_items`）并在 `scans-md` 有新版本时启动。每次成功的 `pdf-ocr` 运行都会生成一个新的 `scans-md` 版本，并在 10 秒内自动在该版本上启动 `doc-stats`。

### 关闭触发器

取消勾选其复选框。已经启动的运行会继续执行；不会启动新的运行。表达式或数据集名称仍保持填写状态，因此您可以稍后重新启用它。

## YAML

每个流程也可以以 YAML（**YAML** 或 **分拆** 视图）形式呈现：相同的流程，以文本形式进行编辑。画布上的框位置会单独保存。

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

`exports` 将步骤 `totals` 设置为一个名为 `invoice-totals` 的导出数据集。使用 `asset:` 而不是 `dataset:` 的旧文件仍然可以正常工作。

步骤的键，以及每个键对应的面板字段：

| 键 | 面板字段 | 示例 |
|---|---|---|
| `operator` | 逻辑 → 算子，版本 | `pdf_text`, `pdf_text@^1`, `pdf_text@draft` |
| `code` | 内联逻辑: `{source, class, requirements}` |  |
| `inputs` | 输入 | `[ocr]` |
| `join` | 输入 → 拼接模式 | `zip`（默认）或 `union` |
| `when` | 输入 → 条件 | `"score < params.threshold"` |
| `lookup` | 输入 → 查找，匹配，关联，键字段 | `threshold`（匹配组），`{step: customers, match: field, on: customer_id}`，`{step: customers, match: all}` |
| `context` | 输入 → 邻近上下文 | `{from: chunk, window: 1}` |
| `group_by` | 输入 → 按字段分组 | `doc` |
| `part_size` | 输入 → 分片大小 | `1000` |
| `group_of` | 输入 → 合并子步骤 | `chunk` |
| `uses` | 输入 → 该步骤代码打开的数据源 | `[orders-db]` |
| `params` | 参数 | `{dpi: "${params.dpi}"}` |
| `strategy`, `replicas`, `batch_size`, `max_in_flight`, `max_attempts` | 执行 | `strategy: ray_actors` |
| `resources` | 执行 → CPU，GPU，GPU内存（以及 `memory`，以字节为单位） | `{num_cpus: 2, num_gpus: 1, gpu_memory_gb: 16}` |
| `cache` | 执行 → 项目缓存 | `false` |
| `checks` | 检查 | 参见 *数据质量检查* |

在顶层：`params`（运行参数及其默认值），`param_info`（参数类型和描述），`execution.storage`（工作存储），`execution.max_failed_ratio`（可容忍的失败项目比例）和 `exports`（导出数据集）。

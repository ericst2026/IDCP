# 标准流程
<!-- translation: source=a30c6e924ca4e02b machine -->

IDCP 安装了一组预置的流程。您可以在 **流程** 中找到它们。它们属于 IDCP 安装时创建的管理员账户。每个流程都小巧且展示一个或两个概念：如何读取文件、如何只读取数据库中的新行、如何连接两个表、如何在 GPU 上运行模型。研究这些流程以学习如何构建自己的流程。

如何从流程中学习：

1. **打开它**（点击 **流程** 下的名称）。画布以框和箭头的形式展示步骤。点击一个框可以查看其右侧的设置：其算子（该步骤运行的代码）、其输入、其参数以及其运行方式。点击画布的空白区域可以查看 **流程设置**：运行参数、触发器以及流程的 **文档** 链接。
2. **阅读 YAML 文件**。切换视图到 **YAML**（或 **分屏** 以同时查看两者）。它与文本形式的相同流程一致，通常是查看所有设置的最快方式。请参阅 [构建流程](/docs/building-flows#yaml)。
3. **运行它** 并打开运行页面。点击运行图中的一个步骤以查看其项目，然后点击一个项目以预览其结果。请参阅 [运行](/docs/runs#the-run-page)。
4. **复制它** 并更改复制的版本。请参阅本页末尾的 *从这些流程中创建自己的流程* 部分。

谁可以做什么：一个预置的流程是管理员的流程。如果您不是管理员，它将以 **只读** 模式打开：您可以查看所有设置，但不能更改或运行它。**另存为我的副本**（在工具栏中；针对工程师）可从它创建自己的流程，包含相同的步骤、运行参数和导出，您将成为其所有者。然后您可以按照自己的喜好更改和运行您的副本。管理员可以直接运行预置的流程。请参阅 [所有者和协作者](/docs/building-flows#owner-and-co-editors)。

**示例数据。** 大多数流程运行在 IDCP 安装的数据上：

- **示例 PDF** 存储在冷存储中，位于文件夹 `scans/`（嵌套文件夹中），以 `cold:scans/` 的形式表示。
- **演示 MongoDB 数据库**，在 **数据源** 下注册：`demo-mongo`（一个集合 `orders`：包含 `order_id`、`customer`、`amount` 和 `updated_at` 的订单行），`crm-mongo`（一个集合 `customers`：四个示例客户 `acme`、`globex`、`initech` 和 `umbrella`，包含名称、行业、细分和折扣），以及 `warehouse-mongo`（空：用于写入连接结果的存储位置）。
- **示例表** 存储在 `cold:tables/`（Parquet 和 ORC 文件），以数据集的形式展示。

一些流程需要更多数据。文本流程读取 **Nemotron 示例**（Web 文本和聊天数据的 Parquet 文件）在 `cold:nemotron/`；管理员会将其复制到该位置，因为它不是安装的一部分。GPU 流程需要 GPU Ray 工作节点和 `cold:models/` 中的模型文件夹。NeMo Curator 流程需要 `curator_text` 算子，管理员可以在 **算子 → 导入 NeMo Curator** 下导入。每个部分下方都会说明其流程所需的内容。

初学者的推荐顺序：`example-files-to-hot`、`example-db-to-db`、`inline-pdf-report`、`example-fan-in`、`pdf-ocr` 与 `doc-stats`，然后根据您的实际工作选择其他流程。

## 哪个流程展示了什么

| 流程 | 它做了什么 | 从中可以学到什么 |
|---|---|---|
| **文件和PDF** | | |
| [example-files-to-hot](#example-files-to-hot) | 描述每个示例PDF并发布描述 | 源、映射步骤和汇：最简单的完整流程 |
| [example-fan-in](#example-fan-in) | 三个步骤处理相同的PDF，一个步骤合并它们的结果 | 通过项目键（join模式 **zip**）连接多个输入 |
| [inline-pdf-report](#inline-pdf-report) | PDF → 页面 → 单词 → 每个文档 → 一份报告 | 每个步骤的形状，以内联Python编写 |
| [example-chunk-threshold](#example-chunk-threshold) | PDF → 分块 → 评分 → 每个文档一个阈值 | 带有 **Group by** 的聚合步骤 |
| [pdf-ocr](#pdf-ocr) | PDF → 文本 → 分块 → 修复弱分块 → 文档再次 | 条件、查找、邻近上下文、合并、导出 |
| **链式流程** | | |
| [doc-stats](#doc-stats) | 统计每个文档的单词、行数和字符数 `pdf-ocr` 发布的文档 | 阅读已发布的数据集；以自身为起点（传感器） |
| [example-asset-to-hot](#example-asset-to-hot) | 将 `pdf-ocr` 发布的文档复制到热存储 | `asset_items` + `publish_files` |
| **数据库和增量读取** | | |
| [example-db-to-db](#example-db-to-db) | 读取订单，保留大的订单，写入另一个集合 | 读取和写入数据库；通过键进行upsert |
| [example-incremental-read](#example-incremental-read) | 复制订单，之后仅复制新或更改的订单 | `watermark_field`：仅读取新内容 |
| [orders-enrich](#orders-enrich) | 为新订单添加含税的总计 | 在数据库行上使用内联Python；一个运行参数 |
| **连接** | | |
| [example-lookup-join](#example-lookup-join) | 添加每个订单的客户详细信息，无需编写代码 | 使用查找（匹配所有）的 `join_records` |
| [example-join-databases](#example-join-databases) | 连接两个数据库，更新字段，写入第三个数据库和Parquet | 在代码中进行连接；一个步骤输出两个结果 |
| **Web API** | | |
| [example-http-request](#example-http-request) | 为每个客户调用两个Web API，生成一个CSV表格 | `http_request`：从项目字段获取URL，正文模板，速率限制 |
| **Parquet和大数据表** | | |
| [example-parquet-slices](#example-parquet-slices) | 在不复制的情况下将大Parquet文件切片，过滤每个切片 | 在巨大文件上并行工作 |
| [example-split-parquet](#example-split-parquet) | 将Parquet表重写为选定大小的片段，供以后使用 | `parquet_plan` + `split_parquet`；一个输出文件夹 |
| **质量检查和训练数据集** | | |
| [example-training-dataset](#example-training-dataset) | 从网络文本和聊天数据构建两个训练数据集 | 质量检查；带有版本的导出数据集 |
| **NeMo Curator** | | |
| [example-curator-review](#example-curator-review) | 使用17个过滤器对网络文本进行评分，不丢弃任何内容，显示保留和拒绝的行 | 在丢弃数据之前调整过滤器限制 |
| [example-curator-paragraphs](#example-curator-paragraphs) | 按段落清理文档 | 分割、过滤并重新连接；精确去重 |
| **GPU和模型** | | |
| [example-gpu-check](#example-gpu-check) | 报告每个工作节点获得的机器和GPU | GPU资源；`ray_actors` |
| [example-gpu-text-models](#example-gpu-text-models) | 对网络文本进行质量评分、嵌入和近似重复项删除 | 在GPU上使用模型操作 |
| [example-topic-classify](#example-topic-classify) | 为每行网络文本分配一个主题，然后统计每个主题的文档数 | 一个大型GPU任务，带有输出文件夹 |
| **测试和辅助流程** | | |
| [example-make-test-parquet](#example-make-test-parquet) | 写入大型Parquet测试文件 | 为Parquet示例生成测试数据 |
| [nemotron-dag-test](#nemotron-dag-test) | Nemotron文件 → 文件详情、MongoDB和Markdown文件 | 一个步骤输出三个结果的测试 |
| [nemotron-math-test](#nemotron-math-test) | 过滤并统计Nemotron数学样本 | 一个简短的过滤 + 聚合测试 |
| [pdf-ocr-loadtest](#pdf-ocr-loadtest) | 对300个生成的PDF运行 `pdf-ocr` | 一个负载测试 |

## 文件和PDF

这些流程读取`cold:scans/`中的示例PDF。它们不需要其他内容。

### example-files-to-hot: 描述文件并发布结果

**它做了什么。** 它列出`cold:scans/`中的每个PDF，描述每个文件（名称、大小、哈希值等），并将描述复制到热存储中。

**步骤：**

- `pdfs` → `list_files`（后端`cold`，前缀`scans`，包含`**/*.pdf`）：每个PDF一个条目
- `info` → `file_info`：每个PDF一个JSON描述
- `publish` → `publish_files`（后端`hot`，路径`examples/pdf-info`）

**需要更改的参数：** 在流程级别上没有需要更改的参数。尝试在`pdfs`上更改另一个`prefix`或`include`。

**查看内容：** `hot:examples/pdf-info/<run id>/`中的文件：每个PDF一个JSON，与PDF文件的文件夹结构相同。在运行页面上，每个条目的**Key**是PDF路径去掉`.pdf`后的部分；后续每个步骤都保留这个Key。

**需要学习的内容：** 每个流程都有这种模式。**源**生成条目，**map**步骤对每个条目进行处理，**sink**将结果写入运行之外的位置。`publish_files`为每个运行写入一个新的文件夹，因此之前的成果永远不会被覆盖。

更多信息：[文件：list_files、publish_files、stage](/docs/standard-operators#files-list_files)，[file_info](/docs/operators-explained#file_info)。

### example-fan-in: 三个步骤处理相同的数据项，生成一个结果

**功能说明。** 三个步骤同时处理相同的 PDF 文件：一个用于描述文件，一个用于提取文本，一个用于统计页数。第四个步骤将这三个结果合并为一个小型记录：文件名、大小、哈希值、页数、字数和第一行内容。

**步骤：**

- `pdfs` → `list_files`（`cold:scans/` 目录下的 PDF 文件）
- `info` → `file_info`，`text` → `pdf_text`，`pages` → 内联代码（使用 pypdf 统计页数）：三个步骤都读取 `pdfs`
- `combine` → 内联代码，输入为 `info`、`text` 和 `pages`，连接模式为 `zip`
- `publish` → `publish_files`（热存储，`examples/fan-in`）

**需要更改的参数：** 无。

**建议查看内容：** 查看 `combine` 的一个数据项及其预览。打开 `combine` 的代码：它接收一个字典 `{"info": …, "text": …, "pages": …}`，每个输入步骤对应一个条目。

**需要学习的内容：** 使用 **zip** 模式时，一个具有多个输入的步骤会为每个数据项键合并所有输入的结果。只有当所有输入生成相同的键时（此处它们都从 `pdfs` 开始），此功能才能正常工作。相反，一个步骤向多个步骤提供输入的情况是 `nemotron-dag-test`。

更多信息：[连接模式](/docs/building-flows#join-mode)。

### inline-pdf-report: 每一个形状，都在内联 Python 中

**它做了什么。** 它构建了一个关于所有样本 PDF 的报告：每份文档的页面、单词和字符数量，总计以及最长的文档。它完全不使用算子：每一步都是**内联逻辑**，Python 代码直接嵌入在流程中。

**步骤：**

- `pdfs` → 内联 **源**：一个 PDF 对应一个条目，位于冷存储的一个文件夹下（步骤参数 `prefix`，默认为 `scans`）
- `pages` → 内联 **拆分**：每个页面对应一个子条目，包含其文本
- `words` → 内联 **映射**：一个页面的单词和字符
- `document` → 内联 **合并**（合并 `pages` 的子条目）：每个 PDF 对应一个结果
- `report` → 内联 **聚合**：所有文档的一个报告
- `save` → 内联 **汇入**：将报告写入 `hot:reports/inline-pdf-report/<run id>.json`（步骤参数 `folder`）

**需要更改的参数：** `pdfs` 上的 `prefix` 和 `save` 上的 `folder`（步骤参数，不是运行参数）。

**值得关注的内容：** 在运行的图表中查看每一步的条目数量：少量 PDF，大量页面，然后是少量文档和一个报告。然后查看热存储中的报告文件。

**需要学习的内容：** 六种 **形状**（源、映射、拆分、合并、聚合、汇入）以及每种形状所需的小型 Python 类。每一步的代码都很简短；请在形状表旁边阅读。当内联步骤在其他流程中也有用时，将其转换为算子。

更多信息：[步骤面板](/docs/building-flows#the-step-panel)（形状）、[内联逻辑](/docs/building-flows#inline-logic)、[合并子条目](/docs/building-flows#merge-the-children-of)、[编写算子](/docs/writing-operators)。

### example-chunk-threshold: 每个组一个结果

**它做什么。** 它将每个 PDF 的文本分割成块，对每个块的文本质量进行评分，并为每个文档计算一个质量阈值：其两个最佳块评分的平均值。

**步骤：** `pdfs` (`list_files`) → `text` (`pdf_text`) → `chunk` (`md_chunker`) → `score` (`chunk_score`) → `threshold` (`chunk_threshold`, **按** `doc` 分组，`top_n: 2`).

**需要更改的参数：** `threshold` 上的 `top_n`；也可以尝试 `factor`（例如 `0.9`），就像 `pdf-ocr` 一样。

**需要查看的内容：** `threshold` 中的项目：每个文档一个，每个包含 `threshold`、`top` 评分和 `chunks` 的数量。

**需要学习的内容：** 一个 **聚合** 步骤将多个项目转换为一个结果。没有 **Group by** 你会得到所有块的一个结果；使用 **Group by** `doc`（每个块都携带的字段）你会得到每个文档一个结果。这是 `pdf-ocr` 用作查找的步骤。

更多信息：[chunk_threshold](/docs/operators-explained#chunk_threshold)，[Group by](/docs/building-flows#group-by)，[示例算子](/docs/standard-operators#example-operators)。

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

## 流程串联

这些流程读取 `pdf-ocr` 导出的数据集 `scans-md`。首先运行 `pdf-ocr` 的**已发布版本**，以便 `scans-md` 具有版本。

### doc-stats：当另一个流程有新数据时启动

**它做什么。** 它读取 `scans-md` 的最新版本，并统计每个文档的单词数、行数和字符数。

**步骤：**

- `docs` → `asset_items` (`asset: scans-md`, `version: latest`)
- `stats` → 内联代码 (`DocStats`)，策略 `local`

**触发器：** 传感器 **当此数据集获得新版本时** 已启用，针对 `scans-md`。因此，每个 `scans-md` 的新版本都会自行启动 `doc-stats`。传感器不会为已存在的版本运行；如果 `doc-stats` 尚未启动，请自行点击 **运行**。

**需要更改的参数：** `docs` 上的 `version`（数字表示读取该版本）。

**需要查看的内容：** 每个 `stats` 项的**字段**（`words`、`lines`、`chars`），以及它启动的运行的触发器 `sensor`。编辑器工具栏中的**相关流程**显示链式关系。

**需要学习的内容：** 一个流程如何使用另一个流程的结果，以及如何在没有计划的情况下串联流程。此外：`local` 在运行的驱动程序内运行一个微小步骤，无需启动 Ray 任务。

更多信息：[示例：捆绑的流程链](/docs/building-flows#example-the-bundled-chain)，[当此数据集获得新版本](/docs/building-flows#when-this-dataset-gets-a-new-version)，[导出的数据集](/docs/datasets#exported-datasets)，[asset_items](/docs/operators-explained#asset_items)。

### example-asset-to-hot: 复制另一个流程的结果

**它做了什么。** 它读取 `scans-md` 的最新版本并将 Markdown 文件放到热存储中。

**步骤:** `docs` (`asset_items`, `asset: scans-md`, `version: latest`) → `publish` (`publish_files`, hot, `examples/scans-md`).

**需要更改的参数:** `docs` 上的 `version`。

**查看内容:** `hot:examples/scans-md/<run id>/`。项目键是 `pdf-ocr` 给出的键。

**要学习的内容:** 一个流程导出的数据集可以作为其他流程的来源。与 `doc-stats` 不同，此流程没有触发器：它只有在你启动它时才会运行。

更多信息: [另一个流程中读取一个数据集](/docs/datasets#read-one-in-another-flow)。

## 数据库和增量读取

这些流程使用演示 MongoDB 数据源。要查看它们写入的内容，请打开 **数据源**，然后在 `demo-mongo` 上点击 **探索**。

### example-db-to-db: 数据库到数据库并带有过滤器

**它做了什么。** 它读取订单，保留金额超过 500 的订单，并将它们写入集合 `big_orders`。

**步骤:**

- `orders` → `datasource_read` (`datasource: demo-mongo`, `target: orders`, `page_size: 20`): 每页 20 行，每页一个项目
- `big` → `filter_records` (`where: amount > 500`)
- `save` → `datasource_write` (`demo-mongo`, `target: big_orders`, `key: [order_id]`)

**需要更改的参数:** `big` 上的 `where`（例如 `amount > 300`），`orders` 上的 `page_size`。

**查看内容:** **探索** 中的 `big_orders`。运行流程两次：集合中每个订单只保留一次。

**要学习的内容:** 数据库是按 **页** 读取的（每页是一个项目），并且 `datasource_write` 与 `key` **进行 upsert 操作**：具有相同 `order_id` 的行会被替换，而不是再次添加。因此，再次运行是安全的。

更多信息: [读取和写入数据](/docs/standard-operators#reading-and-writing-data)，[datasource_read](/docs/operators-explained#datasource_read)，[datasource_write](/docs/operators-explained#datasource_write)，[filter_records](/docs/operators-explained#filter_records)。

### example-incremental-read: 仅读取新数据

**它做了什么。** 它将订单复制到 `orders_copy`。第一次运行会读取所有订单。后续运行只会读取 `updated_at` 字段比上次运行看到的值更新的订单。

**步骤：**

- `changed` → `datasource_read` (`demo-mongo`, `orders`, `watermark_field: updated_at`, `page_size: 25`)
- `copy` → `datasource_write` (`demo-mongo`, `target: orders_copy`, `key: [order_id]`)

**需要更改的参数：** `page_size`。`watermark_field` 必须是一个在行被添加或更改时会增长的字段。

**需要关注的内容：** 第一次运行和下一次运行中 `changed` 项的数量。请注意，最高读取值（**watermark**）仅在**已发布版本的成功运行**中保存；工作副本的测试运行每次都会读取所有数据。

**需要学习的内容：** 每天运行一次的流程不应每次读取整个表。使用 watermark 字段是一种简单的方法。

更多信息：[仅读取新数据](/docs/data-sources#reading-only-what-is-new)

### orders-enrich: 用内联 Python 修改行

**它做什么。** 它读取新的订单（带有水位标记），添加含税总价和尺寸，并将结果写入 `orders_enriched`。

**步骤：**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 20`, `watermark_field: updated_at`)
- `enrich` → 内联代码 (`EnrichOrders`)：对每一行，`total_with_tax` = amount × (1 + `tax_rate`)，并且 `size` 是 `large` 在超过 500 时，否则为 `small`
- `save` → `datasource_write` (`demo-mongo`, `target: orders_enriched`, `key: [order_id]`)

**需要更改的参数：** 运行参数 `tax_rate`（默认 `0.1`）。步骤 `enrich` 会将其读取为 `${params.tax_rate}`。

**查看内容：** **Explore** 中的 `orders_enriched`：`order_id`，`customer`，`amount`，`total_with_tax`，`size`，`updated_at`。

**学习内容：** 使用 `input_kind = "records"` 的内联代码会获取一页的行并返回新的行。**运行参数** 允许你在不修改流程的情况下为一次运行更改值。由于有水位标记，一旦发布运行已保存数据，后续运行只会读取新或已更改的订单：新的 `tax_rate` 只会影响这些订单。

更多信息：[运行参数](/docs/building-flows#run-parameters)，[内联逻辑](/docs/building-flows#inline-logic)。

## Join

这些流程将订单（`demo-mongo`）与客户（`crm-mongo`）两个不同的数据源进行连接。

### example-lookup-join：一个无需编码的连接

**它做了什么。** 它为每张订单添加客户的名称、细分市场、折扣和行业信息，并生成一个CSV表格。

**步骤：**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`)
- `customers` → `datasource_read` (`crm-mongo`, `customers`): 第二个数据源
- `join` → `join_records`，输入为 `orders`，并以 `customers` 作为查找表，匹配 **全部** (`on: customer`, `how: left`, `columns: [name, segment, discount, industry]`, `suffix: _customer`)
- `table` → `combine_records` (`sort_by: [order_id]`, `format: csv`)

**需要更改的参数：** `how`（`inner` 仅保留有客户的订单），`columns`。

**建议查看：** 一个 `table` 项的预览；`join` 项的 `matched` 和 `unmatched` 字段。

**可以学到：** 小表格（客户）作为 **查找表，匹配全部** 提供给该步骤：每个工作节点加载一次该表，并将订单的每一页与之连接。`combine_records` 将所有页面合并为一个表格。

更多信息：[join_records](/docs/operators-explained#join_records)，[Match all](/docs/building-flows#match-all)。

### example-join-databases: join, update, write to two places

**它做了什么。** 它将每个订单与其来自CRM数据库的客户进行连接，计算净金额和尺寸带，将行写入第三个数据库（`warehouse-mongo`，集合`orders_by_customer`），并将其保存为一个Parquet文件。它使用水印读取订单，因此后续运行只会处理新订单或已更改的订单。

**步骤：**

- `orders` → `datasource_read` (`demo-mongo`, `orders`, `page_size: 25`, `watermark_field: updated_at`)
- `join` → 内联代码：每个工作线程加载一次客户信息（`ctx.datasource`；该步骤在其`uses`中列出了`crm-mongo`），并添加`customer_name`, `industry`, `segment`, `discount`
- `update` → 内联代码：`net_amount`, `band` (`large`, `medium`, `small`), `updated_by`；移除MongoDB的`_id`
- `to_warehouse` → `datasource_write` (`warehouse-mongo`, `orders_by_customer`, `key: [order_id]`)
- `table` → `combine_records` (`format: parquet`)，然后`parquet` → `publish_files` (hot, `examples/joined-orders`)

**需要更改的参数：** `join`步骤的参数（`crm`, `table`, `key`）。

**建议查看：** 在`warehouse-mongo`的**Explore**中查看`orders_by_customer`；在`hot:examples/joined-orders/<run id>/`中查看Parquet文件。

**建议学习：** 本身打开数据源的代码必须在`uses`中声明；一个步骤（`update`）可以同时喂入两个分支。与`example-lookup-join`进行比较，后者在不使用代码的情况下完成连接。

更多信息：[工作示例](/docs/standard-operators#worked-example-join-two-databases)（逐步说明，包括第二次运行时发生的情况）。

## Web APIs

### 示例 HTTP 请求：为每个项目调用一个 API

**功能说明。** 对于四个示例客户，它会调用信用检查服务（GET）和文本服务（POST），并将两个服务的响应添加到每个客户中，最终生成一个CSV表格。这两个服务都是IDCP自己的小型演示API，因此流程不需要外部服务。

**步骤：**

- `customers` → 内联数据源：一个起始项
- `per_customer` → 内联**拆分**：每个客户一个项（`customer`, `name`）
- `credit` → `http_request`（`GET`, `url: "{idcp_api}/api/v1/demo/credit/{customer}"`, `out_field: credit`, `concurrency: 4`, `rate_per_s: 20`, `retries: 3`）
- `name_words` → `http_request`（`POST`到`{idcp_api}/api/v1/demo/text-stats`, `body: template`, `body_template: {text: "{name}"}`, `response_field: words`, `out_field: name_words`）
- `table` → `combine_records`（`sort_by: [customer]`, `format: csv`）

**需要更改的参数：** `concurrency`（每个工作线程同时进行的请求数），`rate_per_s`（每个工作线程每秒的请求数），`retries`。对于真实的服务，更改`url`，并在`headers`中添加一个令牌，格式为`{secret:NAME}`，不要以明文形式出现。

**建议查看：** `table`项的预览：每个客户及其`credit`响应和`name_words`。

**建议学习：** 在URL或请求体模板中的`{field}`会从项中获取值。`out_field`说明响应结果存储的位置，`response_field`仅保留响应的一部分。对于自己的数据，建议从`datasource_read`和`rows_to_items`（每行一个项）开始，而不是使用内联步骤。

更多信息：[http_request](/docs/operators-explained#http_request)。

## Parquet 和大表

这些流程读取文件夹下的 Parquet 文件。默认情况下，它们读取 `cold:nemotron/` 中的 Nemotron 示例数据。预设 **test data (example-make-test-parquet)** 会读取 [example-make-test-parquet](#example-make-test-parquet) 写入到 `warm:test-parquet/` 中的大测试文件（运行该流程之前请先运行该流程）。在 **Run** 对话框中选择预设。

### example-parquet-slices: 不复制的情况下切分大文件

**它做了什么。** 它将文件夹下的每个 Parquet 文件切分为 **切片**，每个切片包含完整的行组（大约每个切片为 `target_mb` 大小），而无需复制任何数据，然后在集群上并行地对每个切片进行过滤。

**步骤：**

- `slices` → `parquet_slices` (`backend`, `prefix`, `target_mb` 从运行参数中获取)：每个切片一个条目
- `keep` → `filter_records` (`where: ${params.where}`, `format: parquet`，批量大小为 1)

**运行参数：** `backend` (`cold`)，`prefix` (`nemotron`)，`target_mb` (`256`)，`where` (`text != ''`)。

**查看内容：** 几个大文件会生成多少个 `slices` 条目；每个 `keep` 条目是单个切片过滤后的行。

**学习要点：** 大文件不必在磁盘上进行分割即可并行处理。当你只需要保留结果时使用切片；源文件在原地被读取。切片从源文件夹中读取，因此请将源文件夹放在工作节点可以快速读取的存储位置上。

更多信息：[parquet_plan 和 parquet_slices](/docs/operators-explained#parquet_plan)。

### example-split-parquet: 调整表大小并保留

**它做什么。** 它将一个文件夹下的每个 Parquet 文件重写为大小约为 `target_mb` 的片段，命名为一个表的片段（`part-000000.parquet`, `part-000001.parquet`, …），输出到一个后续流程可以使用的输出文件夹。

**步骤：**

- `plan` → `parquet_plan`：仅读取文件的尾部信息，并决定每个文件的片段数量
- `split` → `split_parquet` (`compression: same`, batch size 1)，带有 **输出文件夹**：`output: {backend: ${params.out_backend}, path: ${params.out_folder}}`

**运行参数：** `backend` (`cold`), `prefix` (`nemotron`), `target_mb` (`256`), `out_backend` (`cold`), `out_folder` (`tables/resized`).

**查看内容：** 在 **存储** 页面上查看输出文件夹 `<out_backend>:<out_folder>/<run id>/`，以及片段的大小。

**学习点：** 在生成文件的步骤上**写入输出文件夹**：它们会在一次写入后保留在你指定的位置，运行清理会保留它们。不需要 `publish_files` 步骤。与 `example-parquet-slices` 进行比较。

更多信息：[split_parquet](/docs/operators-explained#split_parquet), [Output](/docs/building-flows#output).

## 数据质量检查和训练数据集

### example-training-dataset: 发布经过检查、版本化的数据集

**它做了什么。** 从Nemotron示例中构建两个用于训练语言模型的数据集：用于预训练的文本行，以及用于微调的聊天对话（`messages`）。每个数据集都会进行质量检查，导出为数据集，并发布为文件。需要Nemotron示例和`curator_text`算子。

**步骤（两个分支）：**

- 预训练：`web_text`（`list_files`，CC-High-Quality和CC-MATH文件）→ `clean`（`curator_text_modify`）→ `filter`（`curator_text_filter`）→ `dedupe`（`curator_text_exact_dedup`）→ `pretrain`（`reshape_records`，保留`id`和`text`；质量检查）→ `publish_pretrain`（`publish_files`，暖启动，`training/pretrain`）
- 微调：`sft_text`（`list_files`，SFT文件）→ `to_chat`（内联代码：文本转为`messages`；质量检查）→ `publish_sft`（`publish_files`，暖启动，`training/sft`）
- 导出：`pretrain`作为数据集`training-pretrain`，`to_chat`作为`training-sft`

**需要更改的参数：** `filter`的过滤器；检查的限制。

**需要查看的内容：** 运行页面上的**质量检查**列表（例如`min_rows`、`text`上的`unique`、`text_length`和`max_pii`作为警告）。在成功运行发布版本后，两个数据集会在**数据集**下有一个新的版本。

**需要学习的内容：** 严重程度为*error*的检查会使运行失败，之后不会生成新的数据集版本；*warning*检查仅报告结果。每次成功的发布运行都会添加一个版本，训练作业可以读取该版本。

更多信息：[工作示例](/docs/standard-operators#worked-example-publish-a-training-dataset)，[质量检查](/docs/building-flows#quality-checks)，[数据质量](/docs/data-quality)。

## NeMo Curator

这两个流程使用 `curator_text` 算子处理 Nemotron 示例数据（CC-High-Quality 和 CC-MATH 文件）。管理员需要在 **算子 → 导入 NeMo Curator** 中导入这些算子，否则流程无法运行。它们展示了 **一个** 步骤可以运行多个过滤器或修饰器，按顺序列出。

### example-curator-review: 在丢弃任何数据之前尝试限制

**它做了什么。** 它使用六个修饰器清理文本，然后使用 17 个过滤器对每一行进行评分 **不丢弃任何数据**，并并排显示会被保留和被拒绝的行。

**步骤：** `web_text` (`list_files`) → `clean` (`curator_text_modify`, 六个修饰器，结果生成一个新列 `clean_text`) → `score` (`curator_text_filter`, `mode: annotate`, 17 个过滤器) → `kept` (`filter_records`, `kept == true`) 和 `rejected` (`filter_records`, `kept == false`).

**需要更改的参数：** `score` 中的过滤器限制。

**需要关注的内容：** `rejected` 文件：每一行都有每个过滤器的评分和 `rejected_by`，即会丢弃该行的过滤器。`score` 中的 `dropped_<Filter>` 字段统计每个过滤器会移除的数据量。

**需要学习的内容：** 先进行标注，查看哪些数据会被丢弃，调整限制，然后再切换为 `mode: drop`。

更多信息：[example-curator-review](/docs/standard-operators#example-curator-review)（包含一次测试运行的数值）。

### 示例：curator-paragraphs：清理文档内部内容

**作用：** 它将每个文档拆分为段落，清理并过滤段落，将好的段落重新组合成文档，并删除重复的文档。

**步骤：** `web_text` (`list_files`) → `ids` (`curator_text_add_id`, `doc_id`) → `paragraphs` (`curator_text_split`, `separator: "\n"`) → `tidy` (`curator_text_modify`) → `good_paragraphs` (`curator_text_filter`, `mode: drop`, 五个过滤器) → `documents` (`curator_text_join` by `doc_id`) → `dedupe` (`curator_text_exact_dedup`, `add_hash: true`; 检查 `min_rows`, `not_null` 和 `unique` 在 `doc_id`, `unique` 在 `_hash` 上)。

**需要更改的参数：** `good_paragraphs` 中 `WordCountFilter` 的 `min_words`（其默认值为 3，因为段落较短）。

**需要关注的内容：** `paragraphs` 和 `good_paragraphs` 的行数，以及 `dedupe` 的检查结果。

**需要学习的内容：** 一个文档可以保留其良好的部分，而去除不良部分。限制条件必须与你过滤的内容大小相匹配。

更多信息：[example-curator-paragraphs](/docs/standard-operators#example-curator-paragraphs)，[NeMo Curator 文本算子](/docs/standard-operators#nemo-curator-text-operators)。

## GPU 和模型

这些流程需要 **GPU Ray 工作节点** 运行 GPU 镜像 (`idcp-ray-gpu-ocrfix`)。模型流程还需要在 `cold:models/` 中的模型文件夹。在没有 GPU 的集群上，它们无法启动。

### example-gpu-check：每个 GPU 是否都存在？

**它做了什么。** 它创建 `count` 个空的工作项，并在它们上运行一个 GPU 步骤。对于每个项，它会报告机器、GPU Ray 分配给工作节点的 GPU 信息，以及 `nvidia-smi` 关于它的信息（名称、内存、使用情况）。在添加 GPU 机器或新的 Ray 镜像后运行它。

**步骤：**

- `tasks` → 内联源：`count` 个项
- `gpu` → 内联代码，`ray_actors`，**副本数** 2，批量大小 1，每个 actor 使用 1 个 GPU 和 1 个 CPU

**需要更改的参数：** 运行参数 `count`（默认值为 `4`）；`gpu` 上的 **副本数**（设置为 GPU 的数量）。

**需要查看的内容：** 每个 `gpu` 项的预览：`host`、`ray_gpu_ids`、`gpu`、`uuid`、`memory_used_mib`、`util_percent`。每个 GPU 应该出现一次，每个 actor 对应一次。

**需要了解的内容：** 步骤如何保留 GPU（`resources: {num_gpus: 1}`），以及 `ray_actors` 如何启动固定数量的长期运行的工作节点，并在启动时运行一次 `setup()`。

更多信息：[每个任务的 CPU 和 GPU](/docs/running-on-ray#cpus-and-gpus-per-task)，[ray_actors](/docs/running-on-ray#ray_actors)。

### example-gpu-text-models: 网络文本模型

**功能说明。** 在Nemotron网络文本处理中，它为每一行分配一个质量评分，然后生成一个向量（嵌入），在所有文件中去除近似重复项，并保留评分至少为`min_score`的行。需要在`cold:models/`中使用模型`fineweb-edu-classifier`和`all-MiniLM-L6-v2`。

**步骤：** `web_text` (`list_files`) → `score` (`text_classify`, `edu_score`; `ray_actors`, 4个副本，每个副本1个GPU) → `embed` (`text_embed`, `embedding`; `ray_actors`, 4个副本，每个副本1个GPU) → `dedup` (`semantic_dedup`, `threshold: 0.95`, `drop_vectors: true`; 1个GPU) → `keep` (`filter_records`, `edu_score >= ${params.min_score}`)。

**需要更改的参数：** 运行参数`min_score`（默认值为`2`）；`dedup`上的`threshold`；副本数（一次运行的GPU数量）。

**需要关注的内容：** 每个`score`和`embed`项在哪个工作节点上运行，字段`device: cuda`，以及`dedup`的字段`input_rows`和`duplicates`。

**需要学习的内容：** 一个模型步骤以`ray_actors`方式运行，因此每个actor会将其模型加载到其GPU上。`model`参数指定了IDCP存储中的一个文件夹；工作节点会复制该模型，因此它们不需要互联网连接。

更多信息：[示例流程：example-gpu-text-models](/docs/standard-operators#example-flow-example-gpu-text-models)，[text_classify](/docs/operators-explained#text_classify)，[text_embed](/docs/operators-explained#text_embed)，[semantic_dedup](/docs/operators-explained#semantic_dedup)。

### example-topic-classify: 一个大型GPU任务

**它做了什么。** 它使用 `topic_classify` 程序在 Ray 上为每行 Parquet 网络文本分配主题，然后统计每个主题的文档数量。需要在 `cold:models/` 中使用模型 `topic-classifier-nourl`。

**步骤：**

- `tasks` → `topic_tasks`：将每个 Parquet 文件分割成任务，每个任务包含完整的行组（大约 `target_rows` 行）；不进行复制。它会排除样本中的 `Nemotron-Code-Metadata` 文件夹，因为这些文件没有文本列
- `topics` → `topic_classify`（`ray_actors`，4 个副本，批量大小为 4，每个使用 1 个 GPU 和 16 个 CPU；`max_len: 512`，`keep_cols: id`），并输出一个文件夹
- `per_topic` → `aggregate_records`（按 `topic`：`docs` = 计数，`avg_prob` = `topic_prob` 的平均值）

**运行参数：** `backend`（`cold`），`prefix`（`nemotron`），`target_rows`（`100000`），`out_backend`（`cold`），`out_folder`（`tables/topics`）。预设的 **benchmark** 会读取 `cold:nemotron-bench/` 而不是其他路径。

**需要查看的内容：** 输出文件夹中的结果文件（每个任务一个 Parquet 文件，包含 `row_idx`、`topic`、`topic_prob` 等），步骤日志中的吞吐量信息，以及 `per_topic` 的计数。

**需要学习的内容：** 如何运行一个大型 GPU 程序作为流程：从源数据开始的任务，每个 GPU 一个 actor，结果保存在输出文件夹中。

更多信息：[Topic classify](/docs/topic-classify)，该页面详细介绍了所需内容、运行此流程、速度和故障排除；以及 [topic_tasks 和 topic_classify](/docs/standard-operators#topic_tasks)。

## 测试和辅助流程

这些流程用于测试 IDCP 或生成测试数据。它们并不是学习的最佳起点。

### example-make-test-parquet: 生成 Parquet 测试数据

写入 `count` 个 Parquet 文件，每个文件大约 `target_gb` GB，写入到 `target` 目录中（包含 `id`、`file`、`group`、`value`、`created_at` 字段以及一个由随机填充字母组成的 `text` 字段）。默认情况下会在 `warm:test-parquet/` 目录中生成 4 个 0.25 GB 的文件；预设 **large**（12 个 1.1 GB 的文件）则生成约 13 GB 的数据。步骤包括：一个内联数据源（`files`，每个文件一个条目）→ 一个内联步骤，每个任务生成一个文件（`make`、`ray_tasks`，使用 2 个 CPU）。上述 Parquet 示例使用其预设 **测试数据** 来读取这些文件。在运行 large 预设之前，请确保存储空间足够。

### nemotron-dag-test: 一步喂三个

列出 Nemotron Parquet 文件（运行参数 `folder`），将其复制到 warm 存储（`stage`），然后三个步骤读取这些复制的文件：`info`（使用 `file_info`，设置 `records: true`：每个文件和每条记录的详细信息）、`to_mongo`（通过 `datasource_write` 写入到 `nemotron-mongo`，每个文件一个集合）和 `to_md`（使用 `records_to_files`：每条记录生成一个 Markdown 文件）。这是 `example-fan-in` 的反向流程。请注意，它会将样本中的每条记录写入两次：一次写入 MongoDB，另一次作为 Markdown 文件。

### nemotron-math-test: 过滤和计数

列出Nemotron Parquet文件，保留`metadata.finemath_int_scores >= 4`的行（`filter_records`），并按分数统计这些行及其平均`metadata.finemath_scores`（`aggregate_records`）。这是一个简短的测试；它展示了字段名可以使用点号深入嵌套对象。

### pdf-ocr-loadtest: 在大量PDF上进行PDF OCR

与`pdf-ocr`相同的步骤，处理`cold:loadtest/`目录下的300个生成PDF文件（共5,447页），发布到`hot:loadtest-corpus`。它不导出任何数据集。这些PDF文件未安装：管理员需要先生成它们（请参阅安装指南）。使用它来测量数据管道在您的集群上运行所需的时间。

## 从这些流程中创建自己的流程

1. **选择最接近的流程**，在上面的表格中打开它。
2. **复制它**。如果您不是管理员，点击**保存为我的副本**并给您的副本命名。管理员拥有已发布的流程，不会看到此按钮：创建一个**新流程**，打开已发布流程的**YAML**视图，将它的YAML内容粘贴到新流程的YAML视图中。
   - 复制不会继承触发器：`doc-stats`的传感器在复制中是关闭的。在您的副本的**流程设置**中开启它。
   - 只有一个流程可以导出给定的数据集名称。复制带有导出的流程（如`pdf-ocr`、`example-training-dataset`）时，如果导出名称已被使用，将被拒绝（“数据集……已被流程……导出”）。在粘贴YAML到新流程之前，请给导出的新名称或删除它们。
   - 复制有自己的水印：其首次运行会重新读取每一行。
3. **修改您的副本**：在`list_files`中使用您的文件夹，在`datasource_read`中使用您的数据源，以及您自己的过滤条件。从运行到运行发生变化的值应放在**运行参数**中，而不是第二个副本中。
4. **测试它**。使用**示例**运行以在几秒钟内尝试前几项；修复、保存并再次运行。未更改的步骤将从缓存中重用。
5. **发布版本**当它运行正常时。计划、传感器和导出的数据集仅使用已发布的版本。

更多信息：[您的第一个流程](/docs/your-first-flow)，[保存、运行、发布](/docs/building-flows#save-run-publish)，[运行参数](/docs/building-flows#run-parameters)。

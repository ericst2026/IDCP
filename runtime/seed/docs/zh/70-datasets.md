# 数据集
<!-- translation: source=6ba8da15337b99bf machine -->

The **data catalog** is one place to **find the data the platform knows, understand it and trust it**: like a library
catalog, it does not hold the data, it tells you what exists, what it is and who uses it. It is always on, for
everyone: there is nothing to switch on. In the menu it is the first group, **Data catalog**:

- **Search**: find datasets by their name, columns, description, tags or owners, and filter the results (see
  [Search](/docs/search)). It also finds flows, operators, check rules and docs pages.
- **Datasets**: the list of datasets, and one page per dataset (this page).
- **Lineage**: where data comes from and where it goes (see [Lineage](/docs/lineage)).

Quality has its own group, **Data quality**: checks and freshness are explained in
[Check results](/docs/data-quality), the rules in [Check rules](/docs/check-rules).

## What a dataset is

A **dataset** is a place where data lives, or a named result a flow makes for other flows. There are four kinds:

| Kind | What it is | Its identifier | Found from steps using |
|---|---|---|---|
| **Table** | a table, collection or index of a data source | `ds:<data source>/<table>` | `datasource_read`, `datasource_write` |
| **Folder** | a folder of a storage backend | `st:<backend>/<folder>` | `list_files`, `publish_files` |
| **File folder** | a folder of a file data source (for example an S3 or FTP source) | `dsf:<data source>/<folder>` | `datasource_files`, `datasource_upload` |
| **Exported** | a flow step's result that other flows read, with versions (see *Exported datasets* below) | `asset:<name>` | flows' `exports:`, `asset_items` |

Examples: `ds:shop-pg/orders` (the `orders` table of the data source `shop-pg`), `st:hot/reports/daily` (the folder
`reports/daily` on the storage backend `hot`), `dsf:partner-sftp/incoming`, `asset:scans-md`.

Tables, folders and file folders are **external**: the data lives in a database or a storage, and has no versions in
IDCP. An **exported** dataset lives in IDCP itself: each successful run adds a **version**.

### 每种类型显示哪些标签

一个数据集页面最多有六个标签。并不是每个标签对每种类型都适用：

| 类型 | 概览 | 版本 | 被使用 | 架构 | 质量 | 搜索 |
|---|---|---|---|---|---|---|
| **表** | 是 | 不显示 | 不显示 | 是 | 是 | 是 |
| **导出** | 是 | 是 | 是 | 是 | 是（当其项是带有行的文件时） | 是 |
| **文件夹** | 是 | 不显示 | 不显示 | 不显示 | 是（当其文件带有行时） | 是 |
| **文件夹类型** | 是 | 不显示 | 不显示 | 不显示 | 是（当其文件带有行时） | 是 |

- **版本** 和 **被使用** 仅适用于导出数据集（详见下方的 *导出数据集*）。
- **架构** 仅适用于表和导出数据集。文件夹可以包含任何类型的文件（PDF、图片、CSV 等），因此没有单一的字段列表可以显示。
- **质量** 需要 **行**。行指的是数据库中的表，或以表格格式存储的文件：JSON、JSON Lines（`.jsonl`, `.ndjson`）、CSV、TSV、Parquet 和 ORC。PDF 或图片文件夹没有行，因此对其执行的检查 **不会被验证**（详见 [无行数据](/docs/data-quality#data-without-rows)）。
- **所有者**、**标签** 和 **新鲜度** 规则适用于所有类型（它们位于概览标签中）。

### 数据集如何被创建

**自动创建。** 每当一个**已发布版本**的流程运行结束时，平台会记录其每一步读取或写入的所有数据集。工作副本的运行（*运行草稿*、*运行样本*）不会被记录，因此尝试调试不会改变目录。

仅识别以下步骤：`datasource_read`（当它有 `target` 时）、`datasource_write`、`list_files`、`publish_files`、`datasource_files`、`datasource_upload`、`asset_items`，以及被导出为数据集的步骤。不识别：

- 你自定义的算子或内联代码中使用 `ctx.datasource(...)` 读写数据；
- 仅包含 `query` 而没有 `target` 的 `datasource_read` 步骤。

这些数据不会自动出现。如果希望人们找到它们，需要手动添加。

**手动添加**（工程师和管理员）：

- **数据集 → 添加数据集**：选择**类型**，然后选择数据源或存储后端，再选择表、集合、索引或文件夹（对于导出数据集：其名称），并可选地添加描述。只能添加已存在的内容：未注册（或类型错误）的数据源或存储后端、没有名称的表，或未被任何流程导出的导出数据集将被拒绝。你很少需要手动添加导出数据集：它们会自动出现。
- 在 *存储 → 浏览* 中点击 **添加到数据集**，将当前文件夹添加为一个**文件夹**。
- 在 *数据源 → 探索* 中点击 **添加到数据集**，将预览框中输入的内容添加为一个**表**。若要将文件数据源的文件夹添加为一个**文件夹**，请使用 *数据集 → 添加数据集*，并选择 *文件夹*。

手动添加对于尚未被任何流程处理的数据很有用，这样人们可以找到它并阅读其描述。如果数据集已经在目录中，你会被提示打开它。

**从扫描中创建。** 数据源和存储后端会被扫描（参见下方的 *发现的表*）。扫描找到的内容还不是数据集。点击 **添加为数据集** 将其变为数据集。为发现的表编写第一个描述也起到相同作用。

### Found tables

A **scan** reads the structure of a data source or storage backend: the names of its tables, views and collections,
their columns, keys, database comments and estimated size. For storage and file data sources it lists the folders, and
reads the columns of one sample file in each folder. A scan never reads the rows themselves.

What a scan finds is called a **found table** (a found folder for files). When the files of a file data source sit
directly in its folder (the data source's **path** is the folder of files), that top folder is a found folder too,
named `/`, with every file below it; its dataset is `dsf:<data source>/`. Found tables are kept apart from datasets.
Everyone signed in can see them: in the **Tables** tab of the data source, under **Found folders** in a storage
backend's details, and in Search (*In data sources, not registered yet*).

A found table becomes a dataset when:

- someone presses **Add as dataset** (on the found table, in the Tables tab or in Search);
- someone writes its first description (**Write a description** on the found table);
- a published run reads or writes it (as before).

The person who adds it becomes its **first owner**. Only people allowed to use the data source may add it: engineers and
admins, and only admins when the data source is kept to runs started by an admin. The dataset gets the same identifier
the found table showed (`ds:<data source>/<table>`, `dsf:<data source>/<folder>`, `st:<backend>/<folder>`), so a flow
that uses it later finds the same dataset.

**Database comments.** When the database has a comment on a table or a column, it shows as the description until someone
writes one. A scan never changes what people wrote.

**When a table disappears.** If a later scan no longer finds a table, its found table is removed. If it was a dataset,
the dataset stays, with everything people wrote, and gets a **Gone** badge. The badge goes away by itself when a scan
finds the table again. While it is gone, its content is not found by searches (see *Search inside a dataset*).

**When scans run.** See *Tables: what a scan finds* in [Data sources](/docs/data-sources).

### 数据集页面

它列出了所有数据集，包含以下列：

| 列 | 显示内容 |
|---|---|
| **数据集** | 其名称，当其错过新鲜度规则时显示一个 *延迟* 标记，以及其描述的第一行 |
| **类型** | 表、文件夹、文件文件夹或导出 |
| **版本** | 对于导出数据集：其最新版本以及生成它的流程和步骤（*来自 pdf-ocr · assemble*）；其他类型显示为破折号，因为它们没有版本 |
| **标签** | 其标签 |
| **所有者** | 其所有者，按用户 ID 显示 |
| **写入的流程** / **读取的流程** | 当前版本中写入和读取它的流程数量（仅使用旧版本的不算在内） |
| **最后使用时间** | 最近一次已发布运行使用它的日期（对于手动添加的数据集，显示为 *尚未被运行使用*） |

筛选条件：**类型**（选择 *导出* 以仅查看导出数据集），**新鲜度**（无规则、按时、延迟），**标签**，**数据源 / 存储**。所选类型会显示在页面地址中（`/datasets?kind=asset` 表示导出），因此您可以分享筛选后的列表。搜索功能可查找名称、描述和标签（`#sales`）。若要按列名或所有者进行搜索，请使用 **数据目录 → 搜索**（参见上方的 *搜索*）。

### 数据集页面

- **概览**：其标识符和所在位置（带链接到数据源或存储后端；对于导出数据集：**由谁生成**，导出它的流程和步骤，以及它的**最新版本**）；任何工程师都可以编辑的**描述**（数据是什么，来自哪里，读者需要知道的任何信息：单位、已知的缺失部分、应该联系谁）；其**所有者**、**新鲜度**规则和**标签**；何时进入目录（以及谁手动添加）；以及**使用它的流程**：每个读取或写入它的流程和步骤，流程版本，最后一次运行（链接）以及使用它的运行次数。仅由旧版本流程使用的使用情况会列出并灰显，显示*旧版本；当前版本不再执行此操作*；
- **版本**和**被使用情况**（导出数据集）：参见下面的*导出数据集*；
- **模式**（表格和导出数据集，以及扫描发现的任何内容）：其字段及其变化，以及带有描述的列；
- **质量**：对这个数据集及其每个结果的检查；
- **搜索**：使其内容可搜索并在其中进行搜索（参见[在数据集中搜索](/docs/search#search-inside-a-dataset)）；
- 名称旁边的**血缘**按钮打开围绕它的[血缘](/docs/lineage)图。

小贴士：

- 一个步骤的表格或文件夹包含占位符（例如目标 `{file}`，每个输入文件一个表格）会显示为一个带有占位符名称的数据集。此类数据集不会获得模式，且在其质量标签上设置的检查不会运行（请将检查放在写入步骤上）；
- 名称旁边的**已移除**徽章表示其数据源的最后一次扫描未找到该表格（参见上面的*找到的表格*）。数据不会被删除；
- 删除一个表格、文件夹或文件夹（管理员：其页面上的垃圾桶图标）仅将其从目录中移除；数据不会被更改。其模式历史和检查结果会随之删除。下次有已发布的运行使用它时，它会重新出现，但不会保留旧描述；
- 在**导出**数据集上的垃圾桶图标会删除它（参见下面的*删除导出数据集*）。

## 导出数据集

一个**导出数据集**是一个由一个流程生成并被其他流程使用的命名结果，例如 `scans-md`："每个扫描PDF的Markdown格式内容"。如果没有它，第二个流程将不得不知道第一个流程文件的位置（如 `warm:/runs/r00010-7ab6/assemble/…`），而这个位置会随着每次运行而改变。有了它，第二个流程只需请求**`scans-md` 的最新版本**。导出数据集之前被称为 *数据资产*。

- **单一生产者。** 它由一个流程中的一个步骤生成（即你导出的步骤）。
- **版本。** 每个**已发布版本的流程的成功运行**都会添加一个新的版本：v1, v2, v3… 一旦版本生成，它就不会再改变，因此一个流程今天读取 v3，明年也会读取相同的内容。
- **无复制。** 一个版本指向该运行步骤的结果：项目（键、输出文件、字段）保持在运行写入的位置。无论大小，生成版本都是即时的。

```
pdf-ocr (producer)                         doc-stats (consumer)
  files ─▶ ocr ─▶ assemble ══ exports ══▶ scans-md v1, v2, v3 … ══ asset_items ══▶ docs ─▶ stats
                                                     ╚═ new version starts doc-stats (trigger)
```

**何时使用一个。** 当**IDCP 上的另一个流程**需要此流程的结果时，导出一个数据集：您将一个长管道拆分为由不同人拥有的流程，或者多个流程都基于相同清洗后的数据。如果数据必须**离开** IDCP（数据库、存储桶、搜索索引），请改用一个 sink 步骤（见下方 *有用信息*）。

### 创建一个：导出一个步骤

1. 打开产生数据的流程，选择其他人需要其结果的步骤（通常是最后一个有用的步骤）。
2. **输出** 标签 → **导出为数据集**：输入一个名称（如 `scans-md`；使用小写和 `-` 是一种好习惯）。一旦有了名称，**打开数据集页面** 会出现在框下方。
3. **保存**，然后 **发布版本**。
4. **运行** 发布的版本。当运行**成功**时，版本 1 会出现在 **数据集**（类型为 *导出*）和数据集页面上。

在流程的 YAML 文件中，同一导出操作会在 `exports` 下显示为一行：

```yaml
exports:
  - { step: assemble, dataset: scans-md }
```

较旧的流程使用 `asset:` 而不是 `dataset:`（例如：`- { step: assemble, asset: scans-md }`）：两者含义相同，且在旧的备份与迁移文件中也能正常工作。编辑器在保存时会使用 `dataset:`。

一个流程可以导出多个步骤，每个步骤都有自己的名称。名称会成为页面地址：不能包含 `/`、`\`、`?` 或 `#`，也不能以空格开头或结尾。

当以下情况发生时不会生成版本：

- 运行使用了 **工作副本**（只有已发布的版本才会发布数据：测试运行永远不会成为他人依赖的内容）；
- 运行是 **示例**（仅包含前几项），即使是对已发布版本的示例：部分数据不能成为其他人读取的最新版本；
- 运行 **失败** 或被取消（未完成的结果永远不会发布），即使大部分项目成功。一个成功运行但有容忍失败的运行会发布：其版本会缺少失败的项目；
- **质量检查** 的严重程度为 *error* 时失败（运行则会失败）：坏数据永远不会发布。在导出步骤或数据集的 **质量** 选项卡上添加检查，以保护消费者获取的数据（参见 [检查结果](/docs/data-quality)）。

一个版本的 **项目数量** 是该运行中导出步骤完成的项目数量。

### 在另一个流程中读取一个数据集

1. 在消费流程中，添加标准算子 **asset_items** ("读取一个导出的数据集") 作为源步骤。
2. **参数**: `asset` = `scans-md`; `version` = `latest`（默认）或一个数字（如 `3`）以固定某一版本。
3. 正常连接后续步骤。每个项目保留生产者的 **key**（例如 `2023/contracts/nda`），其输出文件和字段，因此你的步骤可以像处理任何输入一样读取它。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `asset` |  | 导出数据集的名称（**始终**） |
| `version` | `latest` | `latest`: 运行时列出的最新版本；数字：始终使用该版本 |
| `page_size` | 2000 | 每页列出的项目数（很少更改） |

该算子及其参数保留其名称（`asset_items`、`asset`）：在重命名之前编写的流程仍能正常运行。

**使用最新版本还是固定版本？** `latest` 对大多数流程是正确的选择：每次运行都会获取最新的数据。**固定版本**用于需要每次使用相同输入的情况，例如重现报告或在相同数据上比较两个模型训练。固定版本的流程在你更改数字之前不会迁移到新版本。

如果项目与早期版本中的项目相同（文件内容相同），则会**从缓存中复用**：当 v4 只更改了 10,000 个文档中的 10 个时，消费者只会计算这 10 个文档。

### 在数据集有新版本时启动流程

要每当出现新版本时自行运行消费者，打开其 **流程设置** → **触发器**，勾选 **当此数据集有新版本时**，并输入导出数据集的名称（框中会提示已有的名称）。详见 [构建流程](/docs/building-flows) 中的 **触发器**。

- 启用它不会为已存在的版本启动一次运行：第一次运行是在 **下一个** 新版本出现时。
- 如果在两次检查之间出现多个版本，消费者只会运行一次。
- 这些运行始终使用消费者 **最新发布的版本**，而不是其工作副本。
- 一个流程不能由它自己导出的数据集启动（每次运行都会启动下一个运行）。

### 导出数据集的页面

从 **数据集**（类型为 *导出*）中打开，或从流程编辑器中的链接打开，或从顶部栏搜索打开。旧的 *数据资产* 页面已不再存在：其地址 `/assets` 现在打开的是 **数据集** 页面，并且过滤为 *导出* 类型；`/assets/<name>` 打开该数据集的页面。

| 标签 | 显示内容 |
|---|---|
| **概览** | 和其他数据集一样（标识符、描述、所有者、新鲜度、标签、使用它的流程），再加上 **生成者**（流程、链接和步骤）和 **最新版本**（版本号、项目数、时间、生成它的运行，以及 **所有版本**） |
| **版本** | 谁读取了 **最新** 版本，谁被 **固定** 到某个版本号；然后每个版本：生成它的运行（包含流程版本）、项目数、其 **文件** 是否保留或被删除、时间。点击一个版本查看其 **项目**：每个项目的键和输出文件（下载图标），以及 **计算于**：该运行，或 *从之前的运行缓存*。**读取者** 列出读取该版本的运行 |
| **被使用** | **生成者**（导出它的流程和步骤）；**读取者**：每个使用 `asset_items` 读取它的流程步骤，读取的版本（*最新* 或 *v3 (固定)*），在哪个流程版本或工作副本中，以及所有者；**启动流程**：触发器为该数据集新版本的流程，开启或关闭 |
| **模式** | 其字段及其如何变化，如同表格一样 |
| **质量** | 其检查和结果；整个数据集的检查会查看其最新版本 |

**读取者** 回答了“谁使用了错误的数据？”：如果 v4 被发现是错误的，它会列出读取 v4 的运行，这样你就知道要重新计算什么。

### 删除一个导出的数据集

在其页面上的垃圾桶图标会删除它：它的版本消失并离开目录；文件仍然保留在它们的运行中。
在流程导出或读取它时，**拒绝删除**，因此首先需要移除导出和`asset_items`步骤（已发布的版本和工作副本）。只有该数据集的拥有者、生产流程的拥有者或共同编辑者，或者管理员可以删除它。名称再次可用；使用相同名称的新导出将继续旧的版本号。

### 需要知道的事项

- **文件的位置：** 在生产运行的文件存储中的运行文件夹内（`runs/<run id>/<step>/…`）。这就是为什么当运行持有**最新**版本的导出数据集，或者该版本重用了其文件时，**不能删除运行的文件**（手动或通过设置中的清理）。删除持有**旧版本**的运行的文件是允许的；该版本的项目之后将没有文件（版本标签显示为*已删除*），因此固定到该版本的流程将找不到任何内容来读取。
- **重命名：** 在生产步骤的输出标签中更改名称并发布；读者也必须更改他们的`asset`参数。在从未使用过的名称下，版本将从v1重新开始。
- **单一生产者。** 一个流程的两个步骤导出的名称是错误，当另一个流程的最新已发布版本已经导出该名称时，**发布版本**将被拒绝（“数据集……已被流程……导出”）：两个版本将在同一名称下混合。为每个导出分配一个唯一的名称，或者从另一个流程中移除导出并先发布它。
- **导出的数据集与接收器：** 导出的数据集是为**此平台上的其他流程**准备的。要将数据**发送到外部**（数据库、存储桶、搜索索引），请使用接收器步骤（`datasource_write`、`datasource_upload`、`publish_files`）；一个流程可以同时进行两者。

**示例。** 流程`pdf-ocr`（拥有者`jsmith`）将其步骤`assemble`导出为`scans-md`。流程`doc-stats`（拥有者`akim`）以`asset_items`开始（`asset: scans-md`，`version: latest`），其触发器是“当此数据集获得新版本”时触发`scans-md`。每晚`pdf-ocr`按照其计划运行；当它成功时，`scans-md`将获得一个新版本，`doc-stats`将自动启动，仅计算发生变化的文档。

### 谁使用什么

| 地点 | 显示内容 |
|---|---|
| 算子页面: **被流程使用**, **在运行中使用** | 使用它的流程；使用它并发布（在不良版本后）的运行 |
| 数据源: **被使用** | 读取或写入它的流程 |
| 导出数据集: **被使用** 标签 | 导出它的流程、读取它的流程、它启动的流程 |
| 流程编辑器: **相关流程** | 为它提供数据的流程和它提供数据的流程 |

## 所有者和标签

**所有者**是负责数据的人。当数据形状发生变化、通过检查失败或延迟时，他们会被告知。他们（或管理员）可以更改数据集的所有者、标签、检查规则和新鲜度规则；而数据集没有所有者时，任何工程师都可以设置。描述是不同的：任何工程师都可以编辑它。

你不需要设置所有者：一个流程**写入**的数据集在第一次写入时会继承该流程的所有者。一旦有人手动设置所有者，运行将不再更改它们。

**导出数据集**遵循相同的模型，但有一个例外：它们的所有者初始值为生成流程的所有者。除了它们的所有者和管理员外，生成流程的**所有者和共同编辑者**也可以管理它们（所有者、标签、检查、新鲜度、立即检查、删除），因为它们决定数据集包含什么内容。在**所有者**框中选择人员（它们以用户 ID 显示，例如 `jsmith`）；只有活跃账户可以成为所有者，每个数据集最多 20 个所有者。

数据的所有者与流程的所有者不同：流程所有者决定谁可以*编辑流程*；数据的所有者*负责数据*。

**标签**是用于分组和查找数据集的自由词语：`sales`、`pii`、`training`、`raw`。在数据集页面上输入一个标签并按 Enter（或逗号）；× 可以删除它。标签以小写形式存储，空格变为 `-`，开头的 `#` 会被删除；最多 30 个标签，每个标签最多 40 个字符。

## 模式：字段及其变更

对于每个**表**和**导出数据集**，平台会在运行**成功**后，在后台检查该运行读取或写入的表和导出数据集的行样本（最多1,000行，每行最多20个字段），并记录以下信息：

| 列 | 含义 |
|---|---|
| **字段** | 字段（列）名称 |
| **类型** | `string`、`integer`、`number`、`boolean`、`object`、`array`，或日期类型等；当行中字段类型不同时显示为两个类型（`integer\|string`）；如果字段始终为空则显示为`null`。这是运行中行的值类型，而不是数据库列类型：因为步骤以JSON传递行，所以`timestamp`或`date`列会显示为`string`（只有Parquet文件保留日期类型） |
| **空值** | 字段为空（缺失、null、空白）的行占比 |
| **存在** | 包含该字段的行占比 |

只有行中的数据有模式：表、JSON、JSON Lines、CSV、TSV、Parquet和ORC文件。文件（如PDF、图片）没有模式。

每个不同的模式都会被保留一次，并记录首次和最后一次出现的时间。当运行遇到不同的模式时，会记录一个**变更**：新增字段、移除字段或字段类型变更。**移除的字段**或**类型变更**是**破坏性变更**（读取该字段的流程可能会失败）：所有者和管理员会收到通知（`schema.changed`）。新增字段不是破坏性变更。如果字段在样本行中出现的次数少于一半且之后消失，该字段会被列出但不会标记为破坏性变更：样本可能只是遗漏了该字段。如果类型仅变得更窄（如`array|string` → `array`，或`number` → `integer`），也会被列出但不会标记为破坏性变更：因为所有值仍然符合读者已处理的类型。 

在**模式**标签页中：当前字段、**变更**列表（每个变更有**比较**功能），以及**比较两个模式**以查看任意两个版本的对比。

### 列描述和标签

在**Schema**标签页上的**Columns**表中，将运行所看到的内容与最近一次扫描所看到的内容进行关联：每个列的名称、数据库类型、键和**描述**。点击列旁边的铅笔图标，可以编写该列的含义（如“金额以分计算，含税”）并为其添加标签。任何工程师都可以编写描述；标签的更改由数据集的所有者（或管理员）进行。

在有人编写描述之前，列的**数据库注释**会显示出来，并标记为*(数据库注释)*。扫描不会更改人们所写的任何内容。搜索会根据数据集的列描述和标签来查找数据集。

## 影响：更改会触及哪些内容

在删除或更改某项内容之前，**影响**会回答“哪些内容会出错，我需要通知谁？”。

- 在流程、算子、导出数据集和数据源的**删除**对话框中，以及在发布算子的新版本之前，如果某项内容有下游内容，会显示一行额外信息：*下游：3个数据集和1个流程；需要通知2人*，并显示**查看影响**。
- **影响页面**会列出使用该内容的流程，每个流程是否受影响（仅**已发布**的版本、仅**工作副本**，或完全不受影响，因为它被**固定**到另一个算子版本，如`my_op@1.2.0`），以及它们下游的数据集和流程（从血缘关系开始，最多三个流程），以及相关的人：流程的所有者和共同编辑者，以及数据集的所有者。
- **通知他们**会将您的消息（更改内容、时间、需要做什么）发送给所有相关人，通过他们的IDCP通知（以及希望接收`impact.notice`的Webhook）。此操作会被记录在审计日志中。

**示例：** 在更改`ds:shop-pg/orders`数据集的`amount`列，从以分为单位改为以单位为单位之前，打开其影响：它会显示读取该列的两个流程、它们写入的报告文件夹，以及需要通知的三个人。编写“从下周开始，金额以单位为单位，而非分：停止除以100”并点击**通知他们**。

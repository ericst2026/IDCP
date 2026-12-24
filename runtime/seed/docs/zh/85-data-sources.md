# 数据源
<!-- translation: source=b68f1f9dce117a6a machine -->

**数据源**是一个外部系统，流程通过名称读取或写入它：数据库、仓库、搜索索引、队列、对象存储、文件服务器、API。您只需注册一次（位置和登录方式），并给它一个名称，例如 `shop-pg`，之后每个流程只需说 `datasource: shop-pg`。密码保留在 IDCP 中：由标准步骤构建的流程不会显示它（您写入步骤中的代码可以读取它：请参阅 *Secrets*）。

数据源是**外部**系统。IDCP 自己的文件区域（冷、温、热）是 [存储后端](/docs/storage) 而非数据源。

## 连接器：您可以连接到哪些系统

每种系统都有一个**连接器**，并带有其自己的表单。当您添加一个数据源时，首先在画廊中选择一个连接器（按名称搜索：`postgres`、`kafka`、`s3`…，或按类别筛选）：

| 类别 | 连接器 |
|---|---|
| **关系型数据库** | PostgreSQL、MySQL、MariaDB、Microsoft SQL Server、Oracle Database、SQLite、CockroachDB、其他 SQL 数据库（SQLAlchemy URL） |
| **分析与仓库** | ClickHouse、DuckDB、Trino / Presto |
| **NoSQL 与键值对** | MongoDB、Apache Cassandra / ScyllaDB、Amazon DynamoDB、Neo4j、Redis / Valkey |
| **搜索** | Elasticsearch、OpenSearch、Apache Solr |
| **向量数据库** | Chroma、Milvus / Zilliz Cloud、Qdrant、Weaviate |
| **文件与对象存储** | Amazon S3 / S3 兼容、Google Cloud Storage、Azure Blob Storage / ADLS Gen2、SFTP / SSH、FTP / FTPS、Windows 共享（SMB / CIFS）、WebDAV、HDFS（WebHDFS / HttpFS）、挂载文件夹、Web 文件夹（HTTP/HTTPS） |
| **数据集与湖仓** | Apache Iceberg、Delta Lake、Hugging Face Hub（数据集和模型） |
| **数据枢纽与目录** | CKAN 开放数据门户、Data Package（datahub.io、Frictionless）、DataHub（元数据目录） |
| **流与队列** | Apache Kafka、RabbitMQ、Amazon SQS、MQTT |
| **API 与 SaaS** | REST / JSON API、GraphQL API、电子邮件（IMAP） |

没有适合的？*其他 SQL 数据库（SQLAlchemy URL）* 和 *REST / JSON API* 可以覆盖大多数其他系统。

一些云服务的连接器（Snowflake、BigQuery、Databricks、Redshift、Salesforce、Google Sheets、Pinecone）在经过真实账户测试之前是隐藏的；服务器设置 `IDFP_UNTESTED_CONNECTORS=1` 会显示它们。标记为 **驱动缺失** 的连接器需要一个未安装在该服务器上的 Python 包：管理员必须在 API 和 Ray 镜像中添加该包后才能使用。

**连接器可以做什么。** 每个卡片上的标签说明了它的功能：

| 标签 | 含义 | 用于 |
|---|---|---|
| **rows** | 可以以行的方式读取，分页读取，支持并行读取 | `datasource_read` |
| **rows (snapshot)** | 行按页依次读取并首先保存在运行中（队列、某些 API 和存储） | `datasource_read` |
| **write** | 可以写入行 | `datasource_write` |
| **files** | 存储可以列出和读取的文件 | `datasource_files` |
| **upload** | 可以将文件放入其中 | `datasource_upload`，以及 Explore 中的 **上传** |
| **incremental** | 可以只读取自上次运行以来的新内容 | `datasource_read` 配合 `watermark_field` 或 `incremental` |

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

**必须能够访问的位置。** **测试**、**浏览**、**探索**和上传运行在 **API 主机** 上；运行在 **Ray 工作节点** 上。系统必须从这两个位置都可访问（网络、防火墙、DNS）。

## 测试连接

- 在表单中，**测试连接** 会在保存之前尝试你输入的设置，并显示 *up*（以及所用时间）和（连接器找到的内容，例如条目数量），或 *down*（以及错误信息）。表单中的 **浏览** 功能会列出连接可以查看的内容。测试不会更改任何内容：一个不存在的 SQLite 或 DuckDB 文件会显示为 *down*（“数据库文件未找到”），不会被创建；一个没有响应的服务器会在 **连接超时**（选项）后显示为 *down*；一个其他类型的数据库连接字符串会被拒绝，并显示表单中的示例。
- 在列表中，**测试** 图标用于测试已保存的数据源（任何人都可以）。当你打开页面时，所有数据源会在后台以每四次为一组进行测试；**状态** 列显示 *up*（带延迟时间）、*down*（带错误信息）或 *未测试*，以及上次检查的时间。
- 无法在 60 秒内获得响应的测试会被视为 *down*。
- 选择多行以 **测试**（或管理员 **删除**）它们。通过类别、连接器或状态来筛选列表。

## 探索：浏览和预览

**探索**图标会在不进行任何写入操作的情况下，打开一个数据源的浏览界面。

**浏览**（左侧）列出系统中存储的内容：数据库和表、集合、索引、主题、文件夹和文件。点击名称可以进入其中，*（顶部）* 或路径的一部分可以返回上一级。长列表可以进行过滤。**预览**某个条目可以查看其内容；文件有**下载**按钮（下载操作会被记录在审计日志中，格式为`datasource.download`）。对于无法浏览的连接器（如API），会提示说明：在右侧输入目标。

**预览**（右侧）：

1. 输入**目标**。标签会说明该目标在该连接器中的含义：*表*、*集合*、*索引（或模式）*、*主题*、*文件夹或文件*、*端点路径*等。
2. 可选输入**查询**，使用连接器的语言（如SQL的`SELECT …`，MongoDB的过滤器如`{"status": "paid"}`，Elasticsearch Query DSL，API查询参数等）。
3. **预览**显示**前50行**（最多14列）。预览不会读取更多数据；流程会逐页读取所有行。对于文件源，预览会显示文件（最多2000个，包含大小、类型过滤和下载），当文件是表（如CSV、Parquet等）时，还会显示前几行。

对于读取**消耗**消息的队列（如SQS、RabbitMQ、MQTT），预览中只会显示计数，因此浏览操作不会将消息从读者处移除。

**在流程中使用它**（底部）会提供一个可以直接复制的YAML步骤，用于你预览的内容。
**添加到数据集**将预览的目标添加到[目录](/docs/datasets)中。

在编写流程之前，使用探索来找到正确的`target`：名称必须与系统中完全一致。

## 表：扫描发现了什么

在一行中的 **Tables** 图标（或在资源管理器中的 **Tables** 选项卡）显示了数据源最后一次 **扫描** 找到的内容，包括它们的列、数据库注释和预估大小：

- 数据库中的表和视图，以及湖仓表（Delta、Iceberg）；
- MongoDB 和向量数据库中的集合；
- 图形数据库（Neo4j）中的节点标签和关系类型；
- 文件数据源中的文件夹。

点击某个表可查看其列、主键和索引。列旁边的小标签说明了该列的其他信息，除了类型外还包括：**主键**、**分区键**、**聚簇键** 或 **排序键**（表的主键）、**分区列**（湖仓表按此列进行分割）、**向量**、**唯一**、**索引** 和 **静态**。扫描到的表还不是数据集：点击 **添加为数据集** 可将其转换为数据集（详见 [数据集](/docs/datasets) 中的 *发现的表*）。

**扫描读取的内容。** 仅读取结构：名称、列、类型、键、注释以及数据库预估的大小。对于 MongoDB，它会从 100 个文档样本中猜测字段。对于文件，它会列出文件夹并为每个文件夹读取一个样本文件的列（Parquet：其页脚；CSV 和 JSON Lines：前 64 KB）。它从不读取行，也从不保存密码或密钥。扫描会在 5,000 个表或 15 分钟后停止（管理员可以在 **管理 → 设置 → 搜索 → 表扫描** 中更改这两个限制）；页面会提示部分表可能缺失。

**扫描忽略的内容。** 系统表和模式（`pg_catalog`、`information_schema`、`system.*` 集合等）始终被忽略，隐藏的文件夹也是如此。没有表的连接器（API、队列）不会被扫描。

**扫描运行的时间。**

- 数据源添加或保存后立即运行；
- 按计划运行：所有数据源和存储后端使用一个计划，由管理员在 **管理 → 设置 → 搜索 → 表扫描** 中设置（默认每天凌晨 3 点）。数据源也可以有自己的计划（详见下方的 **扫描设置**）；
- 当有人点击 **立即扫描**（工程师和管理员可以使用数据源）。

扫描在后台运行：标签显示 *正在扫描…*，扫描完成后会显示耗时、发现的内容以及任何问题。它还会显示下一次计划扫描的时间。如果扫描失败，错误信息会显示在那里。

**扫描设置**（在列表上方打开；所有人都可以看到，管理员可以通过 **更改** 进行修改）：

| 设置 | 含义 |
|---|---|
| **按计划扫描** | 关闭此数据源的计划扫描 |
| **自己的计划** | 关闭（默认）：使用平台的计划，从 **管理 → 设置 → 搜索** 中设置，显示在旁边。开启：使用此数据源自己的计划（一个 cron 行，与其他计划相同） |
| **仅这些** | 要扫描的内容模式，每行一个，例如 `public.*` 或 `sales_*`。为空：全部扫描 |
| **排除这些** | 不要扫描的内容模式，例如 `tmp_*`。被排除的内容会立即从 **Tables** 选项卡和搜索中消失 |
| **文件夹层级** | 文件数据源：多少层级的文件夹会被视为发现的文件夹（1 到 5，默认为 2）。更深的文件夹会计算在其父文件夹中 |

在模式中，`*` 匹配任意字符，`?` 匹配一个字符。一个模式匹配表名或 `schema.table`（一个图关系：它的名称，例如 `PLACED`）。

## 将文件上传到文件数据源

工程师和管理员可以将计算机上的文件上传到可以接收文件的数据源：S3、Google Cloud Storage、Azure Blob、SFTP、FTP、SMB、WebDAV、HDFS 和挂载的文件夹（不是网络文件夹、Hugging Face 或数据集）。

1. 打开 **探索**，并在左侧列表中进入目标文件夹。
2. **上传文件**、**上传文件夹**（其子文件夹会被保留），或直接将文件或文件夹拖放到列表中。

这与上传到存储的方式类似：有进度条、在替换同名文件前会提示、相同的大小限制（**管理 → 设置 → 运行与存储 → 上传限制**），以及一个审计日志条目（`datasource.upload`）。文件会直接传入系统，不会被 IDCP 保留。然后一个流程会使用 `datasource_files` 来读取这些文件。

## 密码

密码、密钥、令牌、私钥和连接字符串是 **密码**：

- 它们永远不会返回到浏览器：表单中显示为 `••••`。保留它们以保持保存的值，或输入新的值。使用隐藏密码进行 **连接测试** 会使用保存的值；
- 管理员可以点击 **显示** 来查看它们；每次查看都会记录在审计日志中（`datasource.reveal`）；
- 当服务器有主密钥时（`IDFP_SECRET_KEY`），它们会被加密存储；请参阅 [设置 → 存储的密码](/docs/settings#stored-secrets-the-master-key)；
- 一个运行的工作者仅在运行期间接收设置，包括密码，并且仅限于流程中 **命名** 的数据源：一个步骤的 `datasource`（也包括从运行参数如 `${params.source}` 来的）和每个步骤的 `uses` 列表。

**步骤中的代码可以看到什么。** 工作者需要密码来连接，而你的代码（内联步骤或你自己的算子）会在其中运行。因此，该代码 **可以读取运行所接收的每个数据源的设置**，包括密码，而无需 `ctx.datasource`。因此，任何可以使用自己的代码运行流程的人都可以读取该流程所命名的数据源的密码。为了防止工程师看到密码，将数据源的 **谁可以在流程中使用它**（选项）设置为 *仅管理员启动的运行*：当工程师启动运行时，命名该数据源的运行会被拒绝。

优先使用仅具有流程所需权限的账户（例如，仅用于读取的用户）。

## 谁可以使用数据源

| 操作 | 谁 |
|---|---|
| 查看列表、**测试**、**探索**、预览、下载文件、**被使用** | 所有人 |
| 上传文件 | 工程师和管理员 |
| 查看**扫描**发现的**表** | 所有人 |
| **立即扫描**、**添加为数据集** | 工程师和管理员，如果他们可能在运行中使用它 |
| 修改**扫描设置** | 管理员 |
| 添加、编辑、删除、**显示**密钥 | 管理员 |
| 在运行中使用它 | 所有运行流程的人，或者仅管理员（**谁可以在流程中使用它**，选项） |

没有按项目或团队限制：每个注册的数据源都可以被每个流程使用，除非是仅由管理员启动的运行所保留的数据源。

**被使用**（每行的图标）列出了使用它的流程。如果一个数据源仍被某个流程使用（其发布版本或其工作副本），则不能删除：请先更改这些流程。删除对话框还会显示下游内容（参见 *影响* 在 [数据集](/docs/datasets)）。

## 在流程中使用数据源

四个标准算子适用于**所有**数据源；连接器决定 `target` 的含义。详细信息和所有参数：[标准算子](/docs/standard-operators)。

| 步骤 | 功能 | 主要参数 |
|---|---|---|
| `datasource_read`（源） | 读取行，每页 `page_size` 行（默认为 1000） | `datasource`、`target`、`query`、`filter`、`columns`、`watermark_field` |
| `datasource_write`（汇） | 写入每个输入项的行；当设置 `key` 时进行 upsert，否则进行插入 | `datasource`、`target`、`key`、`mode` |
| `datasource_files`（源） | 每个文件对应一个项（任何深度） | `datasource`、`path`、`include`、`exclude` |
| `datasource_upload`（汇） | 将每个项的文件复制到一个文件夹 | `datasource`、`path`（默认为 `published`）、`run_folder` |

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

**在你自己的代码中。** 一个算子或内联步骤可以通过 `ctx.datasource(name)` 打开一个数据源。该步骤必须在它的 `uses` 列表中**声明**它（在编辑器中：*输入 → 该步骤代码打开的数据源*）；否则调用会被拒绝。一个步骤自身的 `datasource` 参数被视为已声明。一个运行只会接收到其流程中命名的数据源：一个步骤如果读取了另一个流程从数据源中获取的行（例如通过 `asset_items`），则必须也在它的 `uses` 中列出该数据源，否则会失败并提示 *数据源 … 无法用于此运行*。

```yaml
  join:
    inputs: [read]
    uses: [crm-mongo]
    code: { source: "..." }   # ctx.datasource("crm-mongo").partitions(...), .read(...), .write(...)
```

See [编写算子](/docs/writing-operators)。请注意，通过这种方式读取或写入的数据不会出现在数据目录的数据集和血缘关系中。

## 仅读取新数据（水位标记）

一个每天运行一次的流程不应每次读取整个表。有两种方法：

- **`watermark_field`**（数据库、MongoDB、搜索索引、湖仓表、API）：一个在添加或更改行时会增长的列，例如 `updated_at`。在成功运行一个已发布的版本后，IDCP 会记住每个流程和每个步骤的**最高读取值**。下一次运行只会读取该值**之后**的行。
- **`incremental: true`**（Kafka、邮件和其他没有此类列的数据源）：下一次运行会从上次的偏移量或消息继续。

**示例：** `target: orders`, `watermark_field: updated_at`。周一的运行读取所有数据并记住 `2026-03-02T23:58:10`。周二的运行只会读取 `updated_at` 在此时间之后的订单。

注意事项：

- 水位标记仅在运行**成功**时移动。失败的运行（包括因数据质量检查失败的运行）会保留当前水位标记，因此下一次运行会再次读取相同的行。只有成功运行的**已发布版本**会移动水位标记：工作副本的测试运行和样本运行会保留当前水位标记。
- 数据库、MongoDB、搜索索引和湖仓表会进行“严格大于”比较：一个在之后写入但 `updated_at` 与记住的值完全相同的行不会被读取。使用精确的时间戳。对于 REST API，该值会作为数据源的 **Watermark 参数**（分页部分）中指定的查询参数发送，API 会决定返回哪些数据。
- 必须更新水位标记列，否则更改不会被看到。删除的行永远不会被看到。
- **完整刷新：** 一个带有 *Recompute from* 该步骤的运行（运行对话框，或在运行页面上点击 **Re-run**）会忽略水位标记，并从头开始读取所有数据。成功完整刷新一个已发布版本后，水位标记会保持在最高读取值，因此下一次运行会再次以增量方式运行。
- *行数大幅下降* 的数据质量检查不适合增量读取：它们的计数自然会上下波动。

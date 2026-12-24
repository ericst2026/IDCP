# 标准算子
<!-- translation: source=e0e8651fa7a8793f machine -->

The operators that ship with IDCP, installed **official** at the first start. Each is an ordinary package you can open, test and publish new versions of (admins). **Parallel** aggregates run in slices on many workers ([Running on Ray](/docs/running-on-ray)). Open an operator's page for its parameters and code. Two example packages are installed as well, as **custom** operators: `pdf_tools` and `chunk_threshold` (see *Example operators* at the end).

How to read this page:

- **Reading and writing data** and the two **worked examples** show the operators in real flows.
- **At a glance** lists every operator by shape, with its parameters.
- **Every standard operator: parameters** gives each operator's parameters with their exact defaults, an example and what to watch out for.
- **NeMo Curator text operators** covers the six `curator_text_*` operators.
- **GPU model operators** covers `text_embed`, `text_classify` and `semantic_dedup` (package `text_models`), and `topic_tasks` and `topic_classify` (package `topic_classify`): models on GPU workers.
- How each operator works inside, with its Python code explained step by step: [Standard operators: how they work](/docs/operators-explained).

Things most operators share:

- **Table operators** (`*_records`, `curator_text_*`, …) read any table file: JSON Lines, JSON (a list of objects), CSV, Parquet or ORC (ORC is read, not written), and also database pages from `datasource_read`. They stream the rows, so files larger than memory are fine. They write a table again in their `format` parameter (`jsonl` unless said otherwise) and set the item field `rows`.
- **Field names** may point into nested objects with dots: `customer.id` reads `{"customer": {"id": …}}` (a literal key `customer.id` wins). Where an operator only takes top-level fields, its section says so.
- **Every output format keeps every field of every row**, also when rows have different fields (MongoDB documents, `_errors` added to some rows). In CSV and Parquet a row without a field gets an empty value (`null` in Parquet); a Parquet column whose values mix types is stored as text.
- **CSV values are text.** A CSV `amount` of `20` is the text `"20"`. Conditions compare it as a number when the other side is a number; `allowed` lists and `mask_fields` do not. Cast first with `reshape_records` when it matters.
- Any parameter can be a run parameter: `${params.name}`.


## 读取和写入数据：数据源和数据汇

每个流程都以一个**数据源**（它生成项目）开始，通常以一个**数据汇**或导出（它将结果存储到某个地方）结束。这些是你最常使用的操作符。

| 你想… | 使用 | 读取/写入 |
|---|---|---|
| 处理 IDCP 存储中的 **文件**（冷存储、温存储、热存储） | `list_files` | 每个文件一个项目 |
| 处理外部文件系统中的 **文件**（S3、SFTP、SMB、WebDAV、Hugging Face 等） | `datasource_files` | 每个文件一个项目 |
| 处理数据库、数据仓库、搜索索引、队列、API、湖仓表或文件表中的 **行** | `datasource_read` | 每页行一个项目 |
| 处理 **另一个流程**发布的数据 | `asset_items` | 一个导出数据集版本的项目 |
| 将 **行** 写入数据库、索引、队列、向量存储、表文件等 | `datasource_write` | 每个项目的行 |
| 将 **文件** 存入外部文件系统 | `datasource_upload` | 每个项目的文件 |
| 将 **文件** 存入 IDCP 存储（通常为热存储） | `publish_files` | 每个项目的文件，每个运行一个文件夹 |
| 让 **其他流程** 使用某一步骤的结果 | 不需要操作符：步骤的 **输出** 标签，*导出为数据集* | 步骤项目的版本 |

`datasource_*` 操作符通过其 **连接器**（每个系统一个：PostgreSQL、MongoDB、Kafka 等）与在 **数据源** 中注册的每个数据源进行交互。一个操作符涵盖所有数据源；下面的参数说明哪些参数适用于哪种系统。不适用于所选数据源的参数将被忽略。

**示例流程**（在 **流程** 下，可直接打开和运行；每个流程的描述说明它展示的内容）：

| 流程 | 展示 |
|---|---|
| `example-db-to-db` | `datasource_read`（MongoDB `orders`）→ `filter_records` → `datasource_write`（按 `order_id` 插入或更新 `big_orders`） |
| `example-incremental-read` | 使用 `watermark_field: updated_at` 的 `datasource_read`：后续运行仅读取新或已更改的行 → `datasource_write` |
| `example-files-to-hot` | `list_files`（冷存储:/scans 中的 PDF 文件）→ `file_info` → `publish_files`（热存储:/examples/pdf-info） |
| `example-asset-to-hot` | `asset_items`（导出数据集 `scans-md`）→ `publish_files`（热存储:/examples/scans-md） |
| `example-join-databases` | （详细说明如下）两个数据库的连接：`datasource_read`（orders）→ 内联连接，查找每个订单的客户信息（在步骤的 `uses` 中声明的 `ctx.datasource`）→ 内联更新字段 → `datasource_write` 到第三个数据库 **和** `combine_records`（`format: parquet`）→ `publish_files`：一个 Parquet 文件 |
| `example-lookup-join` | 不使用代码的相同连接：`datasource_read`（orders）和 `datasource_read`（customers，另一个数据库）→ 使用 **查找，匹配所有** 的 `join_records`（每个工作节点加载一次 customers）→ `combine_records`（`format: csv`） |
| `example-training-dataset` | （详细说明如下）一个训练数据的配方：`list_files` → `curator_text_modify` → `curator_text_filter` → `curator_text_exact_dedup` → Parquet 文本行，以及对话中的聊天消息 → 质量检查 → 导出数据集 `training-pretrain` 和 `training-sft`（带版本）→ `publish_files` |
| `example-curator-review` | （如下所述，*NeMo Curator 文本操作符*）一个 `curator_text_modify` 带六个修饰符，一个 `curator_text_filter` 带 17 个过滤器在 **注释** 模式下，然后保留和被拒绝的行并排显示 |
| `example-curator-paragraphs` | （如下所述）`curator_text_add_id` → `curator_text_split` → `curator_text_modify` → 每个段落的 `curator_text_filter` → `curator_text_join` → `curator_text_exact_dedup` |
| `example-gpu-text-models` | （如下所述，*GPU 模型操作符*）在 GPU 工作节点上：`list_files` → `text_classify`（每行一个质量评分）→ `text_embed`（每行一个向量）→ `semantic_dedup`（去除近似重复项）→ `filter_records`（评分至少为 `min_score`） |

### datasource_read: rows from a data source

Lists the data source's rows in **pages** (`page_size` rows each) and makes **one item per page**; each item holds its rows (JSON Lines), so later steps read them as a table (`input_kind = "records"`, `curator_text_*`, `filter_records`, …); file and text operators (`clean_text`, `publish_files`, …) read a page as a `.jsonl` file. Pages are listed and read **in parallel**.

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` | | the registered data source (**always**) |
| `target` | | what to read: table, collection, index, topic, endpoint, folder, … (see below) |
| `query` | | your own query instead of a plain `target` read (see below) |
| `filter` | | a condition added to the `target` read |
| `columns` | all | only these columns / fields |
| `page_size` | 1000 | rows per item |
| `watermark_field` | | read only rows **newer than last run** (a column such as `updated_at`) |
| `incremental` | false | continue where the last run stopped, without a column (queue offsets, mail UIDs) |
| `partition_by` | primary key | numeric column used to split a big table into parallel ranges (SQL) |
| `format`, `include` | auto, all | file sources read as tables: file format and which files |
| `max_items` | 0 = all | queues: stop after this many messages |
| `max_pages` | 0 = all | APIs: stop after this many pages |
| `options` | `{}` | connector-specific extras, as JSON (rarely needed) |

**What `target`, `query` and `filter` mean for each kind of system:**

| Kind of data source | `target` | `query` | `filter` | Also used |
|---|---|---|---|---|
| **SQL databases** (PostgreSQL, MySQL, MariaDB, SQL Server, Oracle, SQLite, DuckDB, Redshift, CockroachDB, Trino, Snowflake, BigQuery, Databricks) | table, e.g. `orders` | a full `SELECT …` (instead of target) | a WHERE condition, e.g. `status = 'paid'` | `columns`, `watermark_field`, `partition_by` |
| **MongoDB** | collection | filter JSON, e.g. `{"status": "paid"}` | the same (extra filter) | `columns` (projection), `watermark_field` |
| **Cassandra / ScyllaDB** | table | CQL WHERE condition | | `columns` |
| **DynamoDB** | table | filter expression | | |
| **Redis** | key pattern, e.g. `orders:*`; one list key (no `*`) is drained like a queue (each message read once) | | | `max_items` (draining a list) |
| **Neo4j** | node label | a Cypher query returning rows | | |
| **Elasticsearch / OpenSearch** | index or pattern | Query DSL JSON, e.g. `{"match": {"status": "paid"}}` | | `columns`, `watermark_field` |
| **Solr** | collection | Solr `q`, e.g. `status:paid` | | |
| **Kafka, RabbitMQ, SQS, MQTT** (queues) | topic / queue | | | `incremental` (continue from the last offset), `max_items` |
| **Files as tables** (S3, GCS, Azure Blob, HDFS, SFTP, FTP, SMB, WebDAV, HTTP, Hugging Face) | folder or file | | | `format`, `include`, `columns` |
| **Lakehouse tables** (Delta, Iceberg) | table path / `namespace.table` | | row filter, e.g. `year = 2024` | `columns`, `watermark_field` |
| **Vector databases** (Qdrant, Milvus, Weaviate, Pinecone, Chroma) | collection / index | | filter (the store's syntax) | `columns` |
| **REST / GraphQL APIs, Sheets, Salesforce, mail** | endpoint path / worksheet / object / mailbox | query parameters JSON / GraphQL query / SOQL / IMAP search | | `max_pages`, `watermark_field`, `incremental` (mail) |

**数据源 → 探索** 显示数据源的表、集合或文件夹，并预览行：使用它来找到正确的 `target`。

**示例**

| 目标 | 参数 |
|---|---|
| 整个 MySQL 表 | `datasource: shop-mysql`, `target: orders` |
| 仅付费订单 | … `filter: status = 'paid'` |
| 自定义 SQL | `datasource: shop-mysql`, `query: SELECT o.id, c.name FROM orders o JOIN customers c ON …` |
| 每天读取新或更改的行 | `target: orders`, `watermark_field: updated_at`（加上一个调度） |
| MongoDB 中某一类型的文档 | `datasource: events-mongo`, `target: events`, `query: {"type": "click"}` |
| 自上次运行以来的 Kafka 消息 | `datasource: kafka`, `target: clicks`, `incremental: true` |
| S3 存储桶中的 Parquet 文件，作为行读取 | `datasource: lake-s3`, `target: exports/2026`, `include: ["**/*.parquet"]` |

**仅读取新增内容。** 使用 `watermark_field`，每个成功运行的 **已发布版本**（不是在样本上运行的运行）都会记住它读取的最高值（每一步）；下一次运行只会读取该值之上的行。更改的行必须更新该列。队列和邮件没有此类列：`incremental: true` 会从上次的偏移量或消息继续。使用 **从该步骤重新计算** 的运行是完整刷新：它会忽略 watermark 并从头开始重新读取所有内容。

### 数据源写入：将行写入数据源

将每个输入项的行（任何表格文件：JSONL、CSV、Parquet、JSON）批量写入数据源。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `datasource` |  | 注册的数据源（**始终**） |
| `target` |  | 表、集合、索引、主题、队列、文件夹；一个类似 `{file}` 的模板为每个输入项提供一个目标 |
| `mode` | 当设置 `key` 时为 upsert，否则为 insert | `insert` 添加行；`upsert` 插入或替换具有相同键的行。Redis：`set`、`hset`、`rpush`、`xadd` |
| `key` | `[]` | 识别一行的字段：upsert 键、文档 ID、消息键 |
| `row_number_field` |  | 在此名称下添加每行在其输入项中的位置（例如 `_row`），从每个输入项的 0 开始 |
| `item_field` |  | 在此名称下添加输入项的键（例如 `_item`）：与 `row_number_field` 一起使用时，`key: [_item, _row]` 可标识没有 ID 的行 |
| `batch` | 1000 | 每个请求的行数 |
| `create_if_missing` | true | 数据库：从第一行创建表（猜测列类型：整数、小数、true/false 和任意长度的文本；键列最多保存 255 个字符） |
| `vector_field` | `vector` | 向量数据库：保存嵌入的字段 |
| `format` | jsonl | 文件数据源：将行写入为 jsonl、csv 或 parquet 文件 |
| `options` | `{}` | 连接器特定的额外参数，以 JSON 格式提供 |

**按系统类型**

| 类型 | `target` | 使用 `key` 进行 upsert |
|---|---|---|
| SQL 数据库 | 表（如果缺失则创建） | `ON CONFLICT`（PostgreSQL、SQLite）、`ON DUPLICATE KEY`（MySQL、MariaDB），其他：在一个事务中删除并插入批次的键 |
| MongoDB | 集合 | 通过这些字段替换 |
| Elasticsearch / OpenSearch / Solr | 索引 / 集合 | 文档 ID |
| Kafka、RabbitMQ、SQS、MQTT | 主题 / 队列 | 消息键 |
| Redis | 键前缀 | 由 `mode` 决定：`set`、`hset`、`rpush`、`xadd` |
| 向量数据库 | 集合 | 点 ID；`vector_field` 是嵌入 |
| Lakehouse 表 | 表 | 通过键合并 |
| 文件数据源 | 文件夹 | （无：每个输入项一个文件，在 `format` 中） |

**示例：** 将客户 upsert 到 PostgreSQL：`datasource: crm-pg`，`target: customers`，`key: ["id"]`。将事件追加到 MongoDB：`target: events`（无 key）。将每一行发送到 Kafka：`target: orders-out`，`key: ["order_id"]`。

使用 `key`（upsert）进行写入是安全的：重试或重新运行的项会再次写入相同的行，而不会产生重复。没有 key（insert）时，重新运行会再次添加行。

某些系统无法写入（只读 API、目录）：该步骤会失败并提示 *"… 无法写入"*。文件通过 `datasource_upload` 写入文件系统，而不是 `datasource_write`。

### 文件：list_files, datasource_files, datasource_upload, publish_files, stage

| 算子 | 参数 | 说明 |
|---|---|---|
| `list_files` (源) | `backend` (默认冷存储), `prefix` (文件夹), `include` (默认 `**/*`), `exclude`, `strip_ext` | 每个 **IDCP 存储** 中的文件对应一个条目；条目的键是路径去掉扩展名 (`2023/contracts/nda`)，后续步骤会保留该键。未更改的文件会被识别并复用 |
| `datasource_files` (源) | `datasource`, `path`, `include`, `exclude`, `strip_ext` | 对于 **外部文件系统** 的相同处理；文件由工作者按需读取 |
| `datasource_upload` (汇) | `datasource`, `path`, `run_folder` (默认 true), `ext` | 将每个条目的文件复制到 `<path>/<run id>/<key><ext>`；若 `run_folder: false`，则复制到 `<path>/<key><ext>`（最新运行会覆盖旧文件） |
| `publish_files` (汇) | `backend` (默认热存储), `path`, `ext`, `layout` | 将每个条目的文件复制到 IDCP 存储，路径为 `<backend>/<path>/<run id>/`。`layout: tree` (默认) 保留键的文件夹结构：`<key><ext>`。`layout: flat` 将每个文件放入同一个文件夹，键中的 `/` 用 `-` 表示：键 `part-00000/00003` 会变成 `part-00000-00003.parquet` |
| `stage` (映射) | | 将文件从冷存储复制到运行的热工作区（相同相对路径），以便后续步骤快速读取本地副本 |

包含模式：`**/*.pdf`（任意深度的 PDF 文件），`2024/*.csv`（直接位于 2024/ 文件夹中的 CSV 文件），`["**/*.json", "**/*.jsonl"]`（多个模式）。模式匹配的是相对于 `prefix` / `path` 的路径。

条目键：若 `strip_ext: true`（默认），`scans/a.pdf` 和 `scans/a.png` 会变成相同的键 `scans/a`，后者会与前者冲突。若一个文件夹中包含相同名称但不同扩展名的文件，应设置 `strip_ext: false`。

**布局选择。** 运行的专属文件夹是临时工作区：在此处布局不重要，因为后续步骤读取的是条目，而非文件夹。发布时布局才重要。若文件是 **一张表** 的部分（例如 `split_parquet` 的结果），使用 `flat`：`<run id>/part-00000-00000.parquet`、`part-00000-00001.parquet` 等；大多数工具（pyarrow、DuckDB、Spark）和 IDCP 的文件夹扫描会将一个文件夹视为一张表。若文件夹结构有特殊含义（例如 `list_files` 的键如 `2024/contracts/nda`），则使用 `tree`。使用 `flat` 时，仅名称不同但包含 `/` 和 `-` 的键（如 `a/b` 和 `a-b`）会变成相同名称，后者会覆盖前者。

`publish_files` 与任何步骤一样会被缓存：若重新运行且输入未变化，条目会被 **复用**，仍指向之前运行发布的文件（在该运行的文件夹中）；不会将文件复制到新运行的文件夹中。若要重新复制，需在步骤上选择 **重新计算**。`datasource_upload` 永远不会被缓存：每次运行都会重新上传。

### asset_items: 读取一个导出的数据集

| 参数 | 默认值 | 含义 |
|---|---|---|
| `asset` |  | 导出数据集的名称 (**必须**) |
| `version` | `latest` | 指定一个版本号以锁定特定版本，或使用 `latest` |
| `page_size` | 2000 | 每页列出的条目数 |

每个条目保留生产者的键、文件和字段。算子及其参数保留其旧名称 (`asset`)，这是在导出数据集被称为 *data assets* 时使用的名称。详见 [数据集](/docs/datasets)，*导出数据集*。

## 实操示例：连接两个数据库，更新，写入第三个，保存为 Parquet（增量）

流程 **`example-join-databases`**（在 **流程** 下）展示了一个完整、真实的包含源和目标的数据管道。本节将逐步解释该流程，以便您可以基于此构建自己的流程。

### 目标

- **订单** 存在于一个数据库中，**客户** 存在于另一个数据库中。
- 每个订单都应该获取其客户的详细信息（名称、行业、客户细分、折扣），某些字段需要计算（净金额、尺寸带），并将结果写入 **第三个数据库**（仓库）并 **保存为 Parquet 文件**。
- 当流程再次运行时，它应仅处理 **新订单或已更改的订单**，而不是重新处理所有数据。

### The data

| Data source | Database | Table (collection) | Holds |
|---|---|---|---|
| `demo-mongo` | `idfp_demo` | `orders` | `order_id`, `customer`, `amount`, `updated_at` |
| `crm-mongo` | `idfp_crm` | `customers` | `customer`, `name`, `industry`, `segment`, `discount` |
| `warehouse-mongo` | `idfp_warehouse` | `orders_by_customer` | the joined, updated orders (written by the flow) |

The three data sources are registered under **Data sources**. In the example they are three databases on the same MongoDB server; with real systems (PostgreSQL for the CRM, a warehouse database, …) only the data sources change, not the flow.

### The flow

```
orders        datasource_read   demo-mongo → orders, 25 rows per item, watermark updated_at
   │
join          inline map        adds each order's customer (looked up in crm-mongo → customers)
   │
update        inline map        net_amount, band, updated_by; drops _id
   ├─────────────────────────────┐
to_warehouse                   table          combine_records: all rows into one table, format parquet
datasource_write                  │
warehouse-mongo → orders_by_customer, upsert by order_id
                               parquet        publish_files → hot:/examples/joined-orders/<run id>/all.parquet
```

作为 YAML（编辑器的 **YAML** 视图显示相同）：

```yaml
steps:
  orders:
    operator: datasource_read
    params: {datasource: demo-mongo, target: orders, page_size: 25, watermark_field: updated_at}
  join:
    inputs: [orders]
    uses: [crm-mongo]                  # the data source the code opens
    code: {source: "…JoinCustomers…"}  # inline logic, see below
  update:
    inputs: [join]
    code: {source: "…UpdateFields…"}
  to_warehouse:
    operator: datasource_write
    inputs: [update]
    params: {datasource: warehouse-mongo, target: orders_by_customer, key: [order_id]}
  table:
    operator: combine_records
    inputs: [update]
    params: {sort_by: [order_id], format: parquet}
  parquet:
    operator: publish_files
    inputs: [table]
    params: {backend: hot, path: examples/joined-orders}
```

### 步骤说明

**1. `orders`: 读取订单 (`datasource_read`).** 读取 `demo-mongo` 中的 `orders` 表，每次读取 25 行；每页数据成为一项（60 条订单生成 3 项），并通过后续步骤并行处理这些页。`watermark_field: updated_at` 使读取过程具备增量性（详见下方 *再次运行* 部分）。

**2. `join`: 为每条订单添加客户信息（内联逻辑）。** 该步骤的代码简要如下：

```python
class JoinCustomers(Operator):
    input_kind = "records"                       # gets the rows of one page as a list of dicts
    params = {"crm": param("crm-mongo"), "table": param("customers"), "key": param("customer")}

    def setup(self, ctx):                        # once per worker, before any page
        crm = ctx.datasource(self.p["crm"])      # allowed because the step lists crm-mongo in `uses`
        self.customers = {}
        for part in crm.partitions({"target": self.p["table"]}):
            for row in crm.read(part):
                self.customers[row[self.p["key"]]] = row      # index: customer → customer row

    def process(self, orders, ctx):              # once per page of orders
        joined = []
        for o in orders:
            c = self.customers.get(o.get(self.p["key"]), {})  # the customer with the same key
            joined.append({**o, "customer_name": c.get("name"), "industry": c.get("industry"),
                           "segment": c.get("segment"), "discount": c.get("discount", 0.0)})
        return joined
```

- 客户表**每个工作节点读取一次**（在`setup`中），并以字典形式保留在内存中；然后每个订单通过字典查找进行连接。这是一种**广播连接**：当一方数据量小（客户表）而另一方数据量大（订单表）时使用。最多几百个客户数据量是可行的。
- **连接字段**是`key`参数（参数选项卡）：两个表共有的字段。如果两个表中都有`customer_id`，则设置`key: customer_id`。
- **未匹配的订单会被保留**，客户字段为空（即*左连接*）。如果是*内连接*，则跳过这些记录：`if not c: continue`。
- **重复的键**：如果两个客户共享同一个键，最后读取的那个会覆盖前面的。
- **不同的字段名**（订单表中的`customer_id`，客户表中的`id`）：给代码提供两个参数（`order_key`，`customer_key`），一个用于索引，另一个用于查找。
- 该步骤必须在**输入 → 本步骤代码打开的数据源**中列出`crm-mongo`：一个步骤的代码只能打开它声明的数据源。

**3. `update`: 更新字段（内联逻辑）。** 对于每一行连接后的数据：

```python
r["net_amount"] = round(amount * (1 - discount), 2)                         # price after the customer's discount
r["band"] = "large" if amount >= 500 else "medium" if amount >= 100 else "small"
r["updated_by"] = ctx.run_id                                                # which run wrote it
# and MongoDB's internal _id is removed: the warehouse makes its own
```

将任意业务规则放在这里；它会在每页上并行运行。

**4. `to_warehouse`: 写入第三个数据库（`datasource_write`）**。将行写入 `orders_by_customer` 表中 `warehouse-mongo`。`key: [order_id]` 使其成为一个 **upsert**：新订单被插入，已有订单则 **被替换** 为新值。因此，再次运行时不会创建重复项。

**5. `table` + `parquet`: 一个 Parquet 文件（`combine_records` + `publish_files`）**。`combine_records` 是一个聚合操作：它等待所有页面，并将它们的行放入 **一个** 表中，按 `order_id` 排序，以 **Parquet** 格式写入。`publish_files` 将该文件复制到 IDCP 存储：`hot:/examples/joined-orders/<run id>/all.parquet`。每个运行都有自己的文件夹。

`update` 之后的两个分支独立运行：仓库是按页面写入的，而 Parquet 则等待最后一页。

### 再次运行：仅处理新订单或已更改的订单

在 `orders` 步骤中设置 `watermark_field: updated_at`：

1. 一次成功的运行会记住它读取的最高 `updated_at` 值（针对此流程和步骤）。
2. 下一次运行只会读取 `updated_at` **更新时间更晚** 的订单。

测试结果（示例的两次运行）：

| | 第一次运行 | 第二次运行 |
|---|---|---|
| 读取的订单 | 所有 60 个（3 页） | **4 个**：3 个新订单（`o-0060` … `o-0062`）和 1 个已编辑的订单（`o-0000`，金额从 854.12 变为 999.99） |
| 记住的水印 | `2026-11-18T05:00` | `2026-12-09T09:15` |
| 仓库 | 60 行 | **63 行**：3 个新增，`o-0000` 在原地更新（净金额 879.99），其余 59 个未受影响 |
| 该运行的 Parquet 文件 | 60 行 | **4 行**：仅包含该运行的订单 |

需要了解的内容：

- **该列必须在每次行更改时发生变化**。如果一个订单在没有新 `updated_at` 的情况下被编辑，则不会再次读取。如果只关心新订单，可以使用创建时间（`created_at`）或递增的 ID。
- **每个运行的 Parquet 文件仅包含该运行的行**，而不是整个表。若要生成一个完整的文件，可以在一个小型的第二流程中读取仓库表（始终完整），并将其写入 Parquet。
- **客户信息的更改不会重新关联旧订单**。只有在运行中读取的订单会获得当时的客户数据。若要完全刷新，运行时选择 **从** `orders` **重新计算**（从头开始读取所有数据）。
- **自动运行**：流程设置 → 触发器 → 调度，例如 `0 * * * *`（每小时，UTC）。计划运行使用最新的 **已发布** 版本，因此请先发布流程。
- **运行失败** 的运行不会移动水印：下一次运行会再次读取相同的订单，而 upsert 会确保仓库中没有重复项。

### 变体

| 您想要 | 修改 |
|---|---|
| 使用 SQL 数据库而不是 MongoDB | 注册为数据源；`target` 变为表名（`filter` 变为 SQL 的 `WHERE`） |
| 仅部分订单 | 在 `orders` 步骤上使用 `filter`，例如 MongoDB 中的 `{"status": "paid"}`，SQL 中的 `status = 'paid'` |
| 仓库保存订单的每个版本 | 使用 `datasource_write` 而不使用 `key`（插入）：每次运行都会追加 |
| 在外部系统（S3、SFTP 等）上使用 Parquet | 将 `publish_files` 替换为 `datasource_upload` 到文件数据源 |
| 使用 CSV 或 JSON Lines 而不是 Parquet | 使用 `combine_records`：`format: csv` 或 `jsonl` |
| 不用代码进行连接 | 使用 `join_records` 与一个读取 CRM 表的 `customers` 步骤进行查找（匹配所有）：参见捆绑的流程 `example-lookup-join` |
| 两个非常大的表（两者都太大无法放入内存） | 不使用此模式：广播连接需要一侧能够放入内存 |

## 工作示例：发布训练数据集（食谱）

流程 **`example-training-dataset`**（在 **流程** 下）将原始文本转换为语言模型训练所需的两种数据类型，检查其质量，并将其发布为 **带版本控制** 的数据。它使用 NVIDIA 的 Nemotron 数据集的样本，位于 `cold:/nemotron`，并使用 `curator_text_*` 算子（参见下方的 *NeMo Curator 文本算子*）。

### 两种格式

| 类型 | 用途 | 一行 | 写作方式 | 导出数据集 | 文件 |
|---|---|---|---|---|---|
| **预训练** | 从纯文本中教模型语言 | `{"id": …, "text": "…"}` | Parquet | `training-pretrain` | `warm:/training/pretrain/<run id>/all.parquet` |
| **微调** (SFT) | 教它像助手一样回答 | `{"id": …, "messages": [{"role": "user", "content": "…"}, {"role": "assistant", "content": "…"}]}` | JSON Lines | `training-sft` | `warm:/training/sft/<run id>/…/*.jsonl` |

### 流程

```
web_text   list_files              CC-High-Quality + CC-MATH Parquet files (one item per file)
   │
clean      curator_text_modify     Unicode and whitespace repair
   │
filter     curator_text_filter     drop rows: fewer than 50 words, many repeated lines, too many URLs
   │
dedupe     curator_text_exact_dedup  drop exact copies, across all files (aggregate)
   │
pretrain   reshape_records         keep id + text, Parquet          ◀ checks · export training-pretrain
   │
publish_pretrain  publish_files    warm:/training/pretrain/<run id>/

sft_text   list_files              SFT-General + SFT-MATH Parquet files
   │
to_chat    inline map (ToChat)     text → messages                 ◀ checks · export training-sft
   │
publish_sft  publish_files         warm:/training/sft/<run id>/
```

两个分支之间没有关联，它们并行运行。

### 步骤说明

**1. `web_text` / `sft_text`: 查找文件 (`list_files`).** 每个匹配的冷存储文件成为一项，因此后续步骤会并行处理这些文件。

**2. `clean`: 修复文本 (`curator_text_modify`).** 修复损坏的 Unicode 和奇怪的空格，使得以两种方式书写的相同文本变成相同的文本（这有助于去重）。

**3. `filter`: 删除质量差的行 (`curator_text_filter`).** 使用 Curator 的三个过滤器，每个行都会应用这些过滤器：`WordCountFilter`（至少 50 个单词）、`RepeatedLinesFilter`（不是大部分重复行）和 `UrlsFilter`（不是大部分链接）。该条目中的 **字段** 显示每个过滤器删除了多少行。

**4. `dedupe`: 删除完全相同的副本 (`curator_text_exact_dedup`).** 这是一个聚合操作：它等待所有文件完成，因此当某一行的副本出现在 **另一个** 文件中时，该行也会被删除。

**5. `pretrain`: 最终的行 (`reshape_records`).** 仅保留 `id` 和 `text`，并写入 Parquet 格式。其 **检查** 标签说明了良好结果的标准（见下文），其 **输出** 标签将其导出为数据集 `training-pretrain`。

**6. `to_chat`: 将文本转换为聊天消息（内联逻辑）。** 示例以两种方式编写对话，该步骤会读取这两种方式：

```
<extra_id_1>User                        input: What is 2 + 2?  output: 4
What is 2 + 2?
<extra_id_1>Assistant
4
```

每一行都转换为 `messages: [{"role": "user", …}, {"role": "assistant", …}]`。如果一行中既没有用户消息也没有助手消息，则会被排除（其计数在 `dropped` 字段中）。导出为 `training-sft`。

**7. `publish_pretrain` / `publish_sft`: 复制文件 (`publish_files`)。** 供需要将文件存储在温存储中的人员和工具使用。

### 数据质量检查

| 步骤 | 检查 | 严重程度 | 原因 |
|---|---|---|---|
| `pretrain` | `min_rows` 500 | 错误 | 几乎为空的结果意味着上游流程出现了问题 |
| `pretrain` | `not_null` 文本、`unique` 文本 | 错误 | 空行和重复行会损害训练 |
| `pretrain` | `text_length` 200 – 200 000 个字符 | 错误 | 非常短的行教学效果差；非常长的行通常是垃圾数据 |
| `pretrain` | `max_pii` 8 % | 警告 | 文本中包含电子邮件、电话号码和信用卡号 |
| `pretrain` | `max_drop_ratio` 30 % | 警告 | 行数远少于上次发布的运行 |
| `to_chat` | `min_rows` 100、`chat_format` 消息 | 错误 | 每一行都必须是有效的对话 |
| `to_chat` | `max_pii` 8 % | 警告 | 消息中包含个人数据 |

一个失败的 **错误** 检查会使运行失败：**不会生成新的导出数据集版本**，训练师将继续使用上一个成功的版本。一个失败的 **警告** 检查不会停止运行：它会在运行页面上显示，并发送通知（以及发送到数据集的所有者）。请参阅 [构建流程](/docs/building-flows) 中的 *数据质量检查*。

### 版本

每次成功的运行都会为每个导出的数据集添加**一个版本**（`training-pretrain` v1, v2, …）。一个版本会精确列出该运行所使用的文件及其校验和，并且之后不会更改。因此：

- 模型可以始终追溯到其训练所使用的精确数据（在模型上写下版本号）；
- 新的运行不会更改早期训练所使用的内容；
- 未更改的部分不会重新计算：在第二次运行时，缓存的步骤会被**复用**，并且一个版本可以指向早期运行所写入的文件。始终从版本中获取文件列表，而不是从文件夹中获取。

测试结果（两次运行）：1 739 条网页数据 → 1 540 条经过过滤后（66 条太短，132 条包含大量重复行，1 条主要是链接）且去重后没有剩余的精确副本，所有检查都通过（3.2% 的行包含个人数据：警告级别，而非失败）；2 000 条对话，没有被丢弃。第二次运行复用了所有步骤，并为两个导出数据集生成了 v2 版本。

### 训练师如何找到最新版本

| 来源 | 方法 |
|---|---|
| 另一个流程 | `asset_items` 算子，使用 `asset: training-sft`（`version: latest` 是默认值，或固定编号） |
| 脚本 | `GET /api/v1/assets/training-sft/versions/latest/items?limit=1000`（需登录令牌）：版本号和每个文件的 `output_uri` 和校验和 |
| 人员 | **数据目录 → 数据集** → `training-sft`（类型 *导出*），**版本** 标签：版本、每个版本对应的运行及其文件 |
| 原始文件 | 来自版本所属运行的 `warm:/training/sft/<run id>/` |

若要自动开始训练，请在训练流程的设置（流程设置 → 触发器）中勾选 **当此数据集获得新版本时**，并选择 `training-sft`：每次新版本出现时都会运行。

### 变体

| 您想要 | 修改 |
|---|---|
| 自定义文本 | 将 `web_text` (`list_files`) 指向您的文件，或使用 `datasource_read` 读取行 |
| 更严格的过滤 | 在 `filter` 上添加更多过滤条件（参见下方的 `curator_text_filter`），或提高 `min_words` |
| 近似副本被移除 | 未内置：仅查找完全副本 |
| 文件在 IDCP 之外 | 用 `datasource_upload` 替换 `publish_files`，上传到文件数据源 |
| 仅在数据更改时创建新版本 | 在训练前，将版本的校验和与上一版本的校验和进行比较 |

## 快速概览：数据源

| 算子 | 功能 | 参数 |
|---|---|---|
| [`asset_items`](/operators/asset_items) | 读取一个导出的数据集 - 读取其版本（默认为最新版本）中的项目，由另一个流程导出。 | `asset`, `version`, `page_size` |
| [`datasource_files`](/operators/datasource_files) | 列出文件数据源中的文件，深度不限（每个文件一项，由工作节点按需读取）。 | `datasource`, `path`, `include`, `exclude`, `strip_ext` |
| [`datasource_read`](/operators/datasource_read) | 从任何数据源（数据库、仓库、搜索索引、主题、API、文件作为表格）读取行。每个分区一项。 | `datasource`, `target`, `query`, `filter`, `columns`, `page_size`, `watermark_field`, `incremental`, `partition_by`, `format`, `include`, `max_items`, `max_pages`, `options`, `_since`（由平台设置） |
| [`list_files`](/operators/list_files) | 列出存储前缀下的文件，深度不限（每个文件一项；键为相对路径）。 | `backend`, `prefix`, `include`, `exclude`, `strip_ext` |
| [`topic_tasks`](/operators/topic_tasks) | 列出 `topic_classify` 的任务：每个 Parquet 文件在运行中处理大约 `target_rows` 行的整行组。 | `backend`, `prefix`, `include`, `exclude`, `target_rows`, `threads` |

## At a glance: map (one item in, one out)

| Operator | What it does | Parameters |
|---|---|---|
| [`chunk_score`](/operators/chunk_score) | *Example (custom).* Score the OCR quality of each chunk (0..1) from word shapes. | — |
| [`clean_text`](/operators/clean_text) | Normalise text: Unicode form, whitespace, control characters, case. | `unicode_form`, `collapse_spaces`, `max_blank_lines`, `strip_control`, `lowercase`, `ext` |
| [`convert_records`](/operators/convert_records) | Convert a table between CSV, JSON, JSON Lines and Parquet. | `format` |
| [`curator_text_add_id`](/operators/curator_text_add_id) | A stable ID for every row of a table. | `id_field`, `prefix`, `overwrite`, `format` |
| [`curator_text_filter`](/operators/curator_text_filter) | Keep or drop rows with NeMo Curator's text filters (35 in Curator 1.5.0). | `filters`, `text_field`, `mode`, `add_scores`, `format` |
| [`curator_text_join`](/operators/curator_text_join) | Join the parts made by `curator_text_split` back into one row per document. | `document_id_field`, `separator`, `text_field`, `segment_id_field`, `format` |
| [`curator_text_modify`](/operators/curator_text_modify) | Rewrite each row's text with NeMo Curator's modifiers. | `modifiers`, `text_field`, `output_field`, `format` |
| [`text_classify`](/operators/text_classify) | *GPU.* Add a classifier's label and score for a text field to each row (Hugging Face model). | `field`, `model`, `label_field`, `score_field`, `scores_field`, `max_length`, `batch_size`, `device`, `format` |
| [`topic_classify`](/operators/topic_classify) | *GPU.* The topic of every row of a task from `topic_tasks` (top 2 of 24, WebOrganizer/TopicClassifier-NoURL): the topic_classify program on Ray. | `model`, `text_col`, `keep_cols`, `max_len`, `token_budget`, `tok_workers`, … |
| [`text_embed`](/operators/text_embed) | *GPU.* Add an embedding vector of a text field to each row (sentence-transformers model). | `field`, `model`, `output_field`, `normalize`, `batch_size`, `device`, `format` |
| [`curator_text_split`](/operators/curator_text_split) | Cut each row's text into parts (rows), e.g. paragraphs. | `separator`, `text_field`, `segment_id_field`, `format` |
| [`derive_fields`](/operators/derive_fields) | Add fields from templates, e.g. {full_name: '{first} {last}'}. | `fields`, `types`, `format` |
| [`file_info`](/operators/file_info) | Describe each file: size, SHA-256, type, lines of text, table details (Parquet), and optionally every record. | `records`, `summarize_fields`, `preview_chars`, `record_link` |
| [`filter_records`](/operators/filter_records) | Keep the rows matching a condition, e.g. amount > 100 and status == 'paid'. | `where`, `keep`, `format` |
| [`fix_ocr`](/operators/fix_ocr) | *Example (custom).* Correct common OCR errors in a chunk's text. | `dictionary` |
| [`flatten_records`](/operators/flatten_records) | Flatten nested objects into a.b columns; explode list fields into rows. | `explode`, `separator`, `format` |
| [`http_request`](/operators/http_request) | Call an HTTP API for every item: the item's values in the URL, query and body; retries, a rate limit, requests at once; the answer added to the item. | `url`, `method`, `query`, `headers`, `body`, `body_field`, `body_template`, `response_field`, `output`, `out_field`, `fail_on_status`, `retries`, `backoff_s`, `rate_per_s`, `concurrency`, `timeout_s`, `verify_tls` |
| [`join_records`](/operators/join_records) | Join each row with the matching rows of another step's table (the step's lookup, match all): inner or left join. | `on`, `left_on`, `right_on`, `how`, `columns`, `suffix`, `format` |
| [`mask_fields`](/operators/mask_fields) | Hide personal data: hash, redact or keep the last 4 characters. | `fields`, `method`, `salt`, `format` |
| [`pdf_text`](/operators/pdf_text) | *Example (custom).* Extract the text layer of a PDF as Markdown, one section per page. | `page_marker` |
| [`records_to_files`](/operators/records_to_files) | Write every record of a table as its own file (e.g. Markdown), in a folder named after the table file. | `name_template`, `body_field`, `ext`, `front_matter` |
| [`reshape_records`](/operators/reshape_records) | Select, drop, rename and cast fields; fill defaults. | `select`, `drop`, `rename`, `cast`, `defaults`, `format` |
| [`sample_records`](/operators/sample_records) | Take a repeatable random sample of rows (a count or a fraction). | `rows`, `fraction`, `seed`, `format` |
| [`sort_records`](/operators/sort_records) | Sort rows by one or more fields. | `by`, `descending`, `limit`, `format` |
| [`stage`](/operators/stage) | Copy files from cold storage into the run's warm work area (same relative path). | — |
| [`validate_records`](/operators/validate_records) | Check rows against rules (required, types, ranges, allowed values, patterns). | `required`, `types`, `ranges`, `allowed`, `patterns`, `on_invalid`, `format` |

## 一目了然：拆分（一个项目拆分为多个）

| 算子 | 功能 | 参数 |
|---|---|---|
| [`expand_list`](/operators/expand_list) | 将列表文件（JSON、JSONL 或 CSV 路径）拆分为每个条目一个项目。 | `backend`, `strip_ext` |
| [`md_chunker`](/operators/md_chunker) | *示例（自定义）*。按段落边界将 Markdown 拆分为大约 `max_chars` 字符的块。 | `max_chars` |
| [`rows_to_items`](/operators/rows_to_items) | 每行生成一个项目（作为 JSON），例如每个客户一个请求。 | `key_field` |
| [`split_records`](/operators/split_records) | 将表格拆分为项目：N 行一组，或按字段值每个值一个项目。 | `rows_per_item`, `by`, `format` |
| [`split_parquet`](/operators/split_parquet) | 将大型 Parquet 文件拆分为较小的 Parquet 文件，以便集群分担工作。在 `parquet_plan` 之后：编号为一个表。 | `target_mb`, `rows_per_piece`, `compression`, `keep_small` |
| [`parquet_plan`](/operators/parquet_plan) (源) | 通过文件尾部列出 Parquet 文件的拆分计划，供 `split_parquet` 用于将片段编号为一个表。 | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `rows_per_piece`, `threads` |
| [`parquet_slices`](/operators/parquet_slices) (源) | 虚拟拆分：每个完整的行组（约 `target_mb`）一个项目。不复制任何内容。 | `backend`, `prefix`, `include`, `exclude`, `target_mb`, `threads` |
| [`unzip_files`](/operators/unzip_files) | 解压 .zip 归档文件：每个内部文件一个项目。 | `include`, `max_mb`, `strip_ext` |

## 一目了然：合并（子项合并为一个）

| 算子 | 功能 | 参数 |
|---|---|---|
| [`merge_json`](/operators/merge_json) | 将一个父项的子项按顺序合并为一个 JSON 列表。 | — |
| [`merge_text`](/operators/merge_text) | 按顺序将一个父项的子项合并为一个文本文件（例如：分块 -> 文档）。 | `field`, `separator`, `ext` |

## 一目了然：聚合（所有项或一组项合并为一个）

| 算子 | 功能 | 参数 | 是否并行 |
|---|---|---|---|
| [`aggregate_records`](/operators/aggregate_records) | 按字段分组并计算总计（计数、总和、平均值、最小值、最大值、唯一值）。任意大小：在并行切片中运行。 | `by`, `metrics`, `format` | 是 |
| [`chunk_threshold`](/operators/chunk_threshold) | *示例（自定义）*。一个质量阈值：每个文档或所有文档的前 N 个分块得分的平均值。 | `field`, `top_n`, `factor` |  |
| [`combine_records`](/operators/combine_records) | 将所有项的行合并为一个表（可选排序）。任意大小：在并行切片中运行。 | `sort_by`, `descending`, `source_field`, `format` | 是 |
| [`concat_text`](/operators/concat_text) | 按键顺序将所有项的文本合并为一个文件。任意大小：在并行切片中运行。 | `separator`, `header`, `field`, `ext` | 是 |
| [`curator_text_exact_dedup`](/operators/curator_text_exact_dedup) | 移除文本与另一行完全相同的行（跨所有项）。 | `text_field`, `keep`, `add_hash`, `format` | 是 |
| [`dedupe_records`](/operators/dedupe_records) | 移除所有项中的重复行（按键字段或整行）。任意大小：在并行切片中运行。 | `by`, `keep`, `keep_empty`, `format` | 是 |
| [`semantic_dedup`](/operators/semantic_dedup) | *GPU*。通过向量的余弦相似度移除（或标记）所有项中的近似重复行。 | `field`, `threshold`, `action`, `duplicate_field`, `similarity_field`, `drop_vectors`, `block_rows`, `device`, `format` | 切片聚合，一个任务进行比较 |
| [`summarize_items`](/operators/summarize_items) | 对项进行一次汇总：计数、总大小，以及它们的数值字段的总计。在并行切片中运行。 | `fields` | 是 |
| [`zip_files`](/operators/zip_files) | 将所有项打包为一个 .zip 文件（路径 = 项键）。流式处理：任意大小的文件。 | `max_mb` |  |

## 一目了然：sink（在运行外部写入）

| 算子 | 功能 | 参数 |
|---|---|---|
| [`datasource_upload`](/operators/datasource_upload) | 将每个输入文件上传到文件数据源（S3、SFTP、SMB、WebDAV、Hugging Face 等）。 | `datasource`, `path`, `run_folder`, `ext` |
| [`datasource_write`](/operators/datasource_write) | 将行写入任何数据源：通过键插入或更新（数据库、索引、向量存储），发布（主题、队列），文件。 | `datasource`, `target`, `mode`, `key`, `row_number_field`, `item_field`, `batch`, `create_if_missing`, `vector_field`, `format`, `options` |
| [`publish_files`](/operators/publish_files) | 将每个输入文件发布到 <backend>/<path>/<run id>/<key><ext>（一个带版本控制的结果文件夹）。 | `backend`, `path`, `ext`, `layout` |

## 每个标准算子：参数

所有标准算子的参数及其默认值，按形状分组（`curator_text_*` 算子有其自己的部分，示例算子在最后）。在步骤的 **参数** 选项卡上设置它们；任何内容也可以作为运行参数 (`${params.name}`)。每个条目说明算子读取和写入的内容，然后给出示例以及需要注意的事项。

### 源算子

#### asset_items

读取一个导出数据集 - 该数据集的一个版本（默认最新版本）中的项，由另一个流程导出。*(源：生成项)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `asset` |  | 导出数据集名称。 |
| `version` | `latest` | 版本号或 'latest'。 |
| `page_size` | `2000` | 每页列出的项数。 |

每个项保留生产者的键、文件、元数据和校验和；校验和是指纹，因此未更改的项会在下一次运行中被重用。页面会并行列出。

- **示例：** `asset: training-sft`（始终读取最新版本），或 `asset: scans-md`，`version: 3`（固定版本）。
- **注意：** `latest` 会跟随生产者：新版本会改变你的流程读取的内容。当结果必须可重复时，请固定版本号。运行会被记录为该版本的读者（参见 [血缘](/docs/lineage)）。

#### datasource_files

列出文件数据源中的文件（任意深度，每个文件一个项，由工作者按需懒加载）。*(源)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `datasource` |  | 注册的数据源名称。 |
| `path` |  | 数据源中的文件夹。 |
| `include` | `['**/*']` | 要包含的通配符模式（** 表示任意深度）。 |
| `exclude` | `[]` | 要排除的通配符模式。 |
| `strip_ext` | `true` | 从项键中去掉文件扩展名。 |

键是相对于 `path` 的路径；每个项的元数据包含 `size`、`ext` 和 `name`。在列出文件时不会下载任何内容：每个工作者在其需要时才读取文件。

- **示例：** `datasource: lake-s3`，`path: exports/2026`，`include: ["**/*.pdf"]`。
- **注意：** 数据源必须包含文件（S3、GCS、Azure Blob、SFTP、SMB、WebDAV、HDFS、Hugging Face 等）。如需读取表的行，请使用 `datasource_read`。

#### datasource_read

从任意数据源（数据库、仓库、搜索索引、主题、API、文件表）读取行。每个分区一条记录。*(源)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `datasource` |  | 注册的数据源名称。 |
| `target` |  | 表 / 集合 / 索引 / 主题 / 端点 / 文件夹（取决于连接器）。 |
| `query` |  | 可选查询：SQL、过滤 JSON、Cypher、SOQL 等（取决于连接器）。 |
| `filter` |  | 可选额外条件（SQL WHERE 文本、过滤 JSON 等）。 |
| `columns` | `[]` | 仅这些列/字段（空：全部）。 |
| `page_size` | `1000` | 每条记录的行数。 |
| `watermark_field` |  | 如 updated_at 这样的列：下一次运行仅读取更新的行。 |
| `incremental` | `false` | 不使用水印列（Kafka 偏移量、邮件 UID 等）从上次运行继续。 |
| `partition_by` |  | 用于分割范围的数字列（数据库；默认：整数主键）。 |
| `format` | `auto` | 文件作为表：auto、parquet、csv、tsv、jsonl、json、xlsx。 |
| `include` | `[]` | 文件作为表：要读取的文件的 glob 模式。 |
| `max_items` | `0` | 队列：停止读取此数量的消息（0 = 读取直到为空）。 |
| `max_pages` | `0` | API：停止读取此数量的页面（0 = 所有页面）。 |
| `options` | `{}` | 连接器特定的额外参数（JSON）。 |
| `_since` | `null` | 由平台设置：上一次运行的水印。请勿自行设置。 |

针对不同系统的每个参数含义及示例：*datasource_read: 从数据源读取行* 上述内容。项目键：`part-000000` 等用于数据库页面；`<file>/rg-0000` 用于每个 Parquet 文件的行组；`p000/<offset>` 用于主题分区；`page-000000` 用于 API。

- **注意：** 如果数据源既不提供行也不提供页面，将失败并提示 *… 无法作为行读取；使用 datasource_files 读取文件*。空参数不会发送到连接器，因此 `filter: ""` 表示无过滤。

#### list_files

在存储前缀下的任意深度列出文件（每个文件一项；键为相对路径）。*(来源)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend` | `cold` | 存储后端名称。 |
| `prefix` |  | 后端中的文件夹，例如 scans/。 |
| `include` | `['**/*']` | 要包含的通配符模式 (** 表示任意深度)。 |
| `exclude` | `[]` | 要排除的通配符模式。 |
| `strip_ext` | `true` | 从项目键中去掉文件扩展名。 |

每个顶层子文件夹并行列出。每个项目的元数据包含 `size`、`ext` 和 `name`；指纹可用于后续运行重用未更改的文件。

- **示例：** `backend: cold`，`prefix: scans/`，`include: ["**/*.pdf"]`，`exclude: ["**/draft/**"]`。
- **注意：** 模式匹配的是 `prefix` 下面的路径（例如 `2024/a.pdf`，而不是 `scans/2024/a.pdf`）。请参阅上方 *Files* 部分中关于 `strip_ext` 的说明。

### 映射算子

#### clean_text

规范化文本：Unicode 形式、空格、控制字符、大小写。*(读取 `text`，写入 `.txt` 或 `ext`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `unicode_form` | `NFKC` | Unicode 规范化（空：无）。可选值：`NFKC`、`NFC`、``。 |
| `collapse_spaces` | `true` | 多个空格和制表符变为一个空格。 |
| `max_blank_lines` | `1` | 保留最多此数量的连续空行（-1：保留所有）。 |
| `strip_control` | `true` | 移除控制字符。 |
| `lowercase` | `false` | 将所有内容转为小写。 |
| `ext` | `.txt` | 输出扩展名。 |

处理顺序：Unicode 规范化；换行符变为 `\n`；控制字符被移除（制表符和换行符保留）；多个空格、制表符和非断行空格变为一个空格，每行被修剪；限制空行数量；转为小写。结果被修剪并以一个换行符结尾。

- **示例：** `max_blank_lines: 0` 移除所有空行；`ext: .md` 保留 Markdown 文件 `.md`。
- **注意：** 一个输入文件是一个文本（UTF-8）。对于表格中的文本列，请使用 `curator_text_modify`。`NFKC` 也会重写一些字符（`²` → `2`，`ﬁ` → `fi`）；选择 `NFC` 以保留它们。

#### convert_records

将表格在 CSV、JSON、JSON Lines 和 Parquet 之间进行转换。*(读取任何表格，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `format` | `parquet` | 输出格式。可选值包括：`jsonl`、`json`、`csv`、`parquet`。 |

- **示例：** CSV 文件转 Parquet：`list_files` (`include: ["**/*.csv"]`) → `convert_records`（默认为 `parquet`）。
- **注意：** 默认输出格式是 **Parquet**，而不是 JSON Lines。CSV 值是文本，因此 CSV 转换为 Parquet 后列是文本类型；如果需要数字类型，先使用 `reshape_records` 并设置 `cast`。

#### derive_fields

从模板中添加字段，例如 {full_name: '{first} {last}'}。*(读取任何表格，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `fields` | `{}` | {new_field: template}；{name} 插入字段，纯文本是常量。 |
| `types` | `{}` | 可选 {new_field: type} 用于转换结果类型。 |
| `format` | `jsonl` | 输出格式。可选值包括：`jsonl`、`json`、`csv`、`parquet`。 |

模板是带有字段名的大括号的文本。缺失字段会生成空文本。嵌套字段 `customer.name` 会写成 `{customer_name}`（点号变为下划线）。非文本值（如数字、`true`）会原样存储，每行都相同。结果是文本，除非 `types` 进行转换（`int`、`float`、`str`、`bool`、`date`、`datetime`、`json`）。

- **示例：** `fields: {"label": "{category}-{id}", "source": "crm"}` 会在每一行生成 `label: books-1` 和 `source: crm`。
- **注意：** `{customer.name}` 会导致错误（错误信息会说明如何书写）：应写成 `{customer_name}`。要写字面大括号，请使用 `{{` 和 `}}`。模板仅连接文本：不支持算术运算（使用内联步骤进行运算）。

#### file_info

描述每个文件：大小、SHA-256、类型、文本行数、表格详情（Parquet）以及可选的每条记录。*(读取 `file`，写入 `.json`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `records` | `false` | 表格：在列表中也列出每条记录及其字段。 |
| `summarize_fields` | `['text']` | 长字段在记录列表中以 {chars, preview} 的形式存储。 |
| `preview_chars` | `200` | 概要字段保留的字符数。 |
| `record_link` |  | 每条记录的可选路径，例如 {run_root}/to_md/{key}/{id}.md ({index}, {key}, {run_root}, 任意字段)。 |

输出包含 `key`、`name`、`uri`、`size`、`sha256`、`mime`、`ext`、`is_text`、`lines`（文本文件）以及，对于 Parquet 文件，`table`（行数、行组、列、压缩、模式：仅从文件尾部读取）。类型由前几个字节（PDF、PNG、JPEG、GIF、ZIP、Parquet、gzip、TIFF、WebP）或扩展名决定。文件一次性读取并流式处理。字段包括 `size`、`mime`、`is_text`、`lines` 等（当 `records: true` 时，还包括 `size` 和 `records`）。

- **示例：** 一个 Parquet 表的目录，包含每条记录的 Markdown 文件链接：`records: true`，`record_link: "{run_root}/to_md/{key}/{id}.md"`。
- **注意：** `records: true` 会将每条记录写入一个 JSON 文件：适用于数千行，但百万行时会很重。

#### filter_records

保留符合某个条件的行，例如 amount > 100 且 status == 'paid'。*(读取任何表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `where` |  | 条件：field < value，用 and / or 连接；也支持 [..]，包含。 |
| `keep` | `true` | 保留匹配的行（关闭：删除它们）。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`、`json`、`csv`、`parquet`。 |

如何编写 `where`：

| 部分 | 写法 | 示例 |
|---|---|---|
| 比较 | `<` `<=` `>` `>=` `==` `!=` | `amount >= 100` |
| 列表 | `in [...]`，`not in [...]` | `status in ['paid', 'sent']` |
| 文本 | `contains` | `title contains 'report'` |
| 组合 | `and`，`or`（`and` 优先；无需括号） | `a > 1 and b == 2 or c == 3` = (a and b) or c |
| 值 | 数字、`'text'`、`true`/`false`、`null`、`params.name`（一个运行参数） | `amount > params.min` |
| 字段 | 一个名称，或 `a.b` 表示嵌套 | `customer.tier == 'gold'` |

缺失或为 null 的字段会使比较结果为 false（除了 `==` / `!=`：`email == null`）。从 CSV 中提取的文本在值为数字时会被当作数字进行比较。行字段：`rows`（保留）和 `dropped`。

- **示例：** `where: amount >= 100 and status == 'paid'`；当 `keep: false` 时，相同的条件会删除这些行。
- **注意：** 空的 `where` 会使项目失败（*设置 `where`*）。使用 `params.min` 读取运行参数也有效：运行参数是缓存键的一部分，因此更改它会重新计算该步骤。`where: amount >= ${params.min}` 也是一样的效果，并且会在步骤中显示该值。

#### flatten_records

将嵌套对象展平为 a.b 列；将列表字段展开为行。*(读取任何表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `explode` | `[]` | 要展开的列表字段：每个元素一行。 |
| `separator` | `.` | 连接嵌套名称。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`, `json`, `csv`, `parquet`。 |

首先按顺序展开 `explode` 字段，然后进行展平。空列表或非列表值保持行不变。

- **示例：** `{"id": 1, "customer": {"user": "jsmith"}, "lines": [{"sku": "a"}, {"sku": "b"}]}`，当 `explode: ["lines"]` 时，会生成两行：`{"id": 1, "customer.user": "jsmith", "lines.sku": "a"}` 和 `"b"` 的相同内容。
- **注意：** 展开两个列表字段会生成所有组合（3 × 4 个元素 = 12 行）。不展开的列表保持列表形式。当后续工具不支持列名中的点号时，使用 `separator: "_"`。

#### http_request

为每个项目调用 HTTP API：将项目的值插入 URL、查询和正文；重试、速率限制、同时发送的请求数；将响应添加到项目中。*(读取 `json`，写入 `.json`；从不缓存；版本 2.0.1)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `url` |  | 地址；`{field}` 插入一个项目值（URL 编码；`a.b` 表示嵌套字段），`{idcp_api}` 表示工作节点访问的 IDCP API。 |
| `method` | `GET` | HTTP 方法。可选值：`GET`, `POST`, `PUT`, `PATCH`, `DELETE`。 |
| `query` | `{}` | 查询参数，`{name: value}`；值中可以包含 `{field}`。 |
| `headers` | `{}` | 额外的头部，`{name: value}`；`{secret:NAME}` 插入平台密钥，`{field}` 插入项目值。 |
| `body` | `item` | POST/PUT/PATCH 发送的内容：整个项目、一个字段、一个模板或空。可选值：`item`, `field`, `template`, `none`。 |
| `body_field` |  | 当 `body` 为 `field` 时发送的字段。 |
| `body_template` | `{}` | 当 `body` 为 `template` 时发送的 JSON；`"{field}"` 单独使用时会保留原始值（数字保持为数字），在较长文本中插入为文本。 |
| `response_field` |  | 仅保留 JSON 响应中的这一部分（点号路径，例如 `data.score` 或 `choices.0.message.content`；空：保留全部）。 |
| `output` | `merge` | `merge`：将响应添加到 `out_field` 中的项目；`response`：仅包含 `{status, url, response}`。可选值：`merge`, `response`。 |
| `out_field` | `response` | 响应存储的字段（`output` 为 `merge`）。 |
| `fail_on_status` | `true` | 在 HTTP 4xx/5xx 或无响应（重试后）时失败；关闭：项目保留 `status` 和 `error`。 |
| `retries` | `3` | 在无响应、HTTP 429 和 5xx 错误时重试（等待 `backoff_s` 秒，每次翻倍；遵循 `Retry-After`）。 |
| `backoff_s` | `1.0` | 第一次重试前的秒数。 |
| `rate_per_s` | `0.0` | 每个工作节点最多每秒发送的请求数（0：无限制）。 |
| `concurrency` | `4` | 每个工作节点同时发送的请求数（批次中的项目并行处理）。 |
| `timeout_s` | `30` | 一个请求在多少秒后放弃。 |
| `verify_tls` | `true` | 检查服务器的 HTTPS 证书（仅在公司服务器使用自定义证书时关闭）。 |

Each item is one request; make one item per row first with `rows_to_items`.

**Values from the item.** `{field}` works in `url`, `query`, `headers` and `body_template`. A dotted name reads a nested value (`customer.id`) or a list position (`lines.0.sku`). A missing field gives empty text; an object or a list is inserted as JSON text. In `url` the value is URL-encoded; `query` values are encoded when they are added to the URL (after a `?`, or with `&` when the URL already has one). `{secret:NAME}` inserts a platform secret, `{idcp_api}` the address of the IDCP API as the workers reach it (empty when the workers were not given one). A secret is sent, but never shown: in the step's log, in an item's error and in the `url` of `output: response` it appears as `***`.

**When one item of a batch fails**, the platform asks for each item of the batch again, one by one. The requests that worked are not sent again: their answers are kept from the batch. Only the failed item's request is sent again.

**The body** is sent only by POST, PUT and PATCH (GET and DELETE never send one):

| `body` | Sends |
|---|---|
| `item` | the whole item, as JSON |
| `field` | the value of `body_field` (a dotted name works too) |
| `template` | `body_template` with the item's values filled in. A text that is exactly `"{field}"` becomes the value itself (a number stays a number, a list stays a list, a missing field becomes `null`); a longer text such as `"Summarise: {text}"` gets the value as text |
| `none` | no body |

A body that is text is sent as `text/plain; charset=utf-8`, anything else as JSON (`application/json`), unless `headers` sets `Content-Type`.

**The answer** is read as JSON when the server says so (`Content-Type`) or when it starts with `{` or `[`; otherwise it is kept as text. `response_field` keeps one part of a JSON answer (a path that is not there gives `null`); a text answer is kept whole.

| `output` | The item's output |
|---|---|
| `merge` (default) | the item's own fields, plus `out_field` (the answer) and `status` (the HTTP status). A field of the item with the same name is replaced |
| `response` | `{"status": 200, "url": "…", "response": …}`, as in version 1.0.0 (`url` is the address that was called) |

When a request failed and the item was kept (`fail_on_status: false`), the output also has `error`, e.g. `HTTP 404` or `no answer: timed out`; `status` is `0` when no answer came. `status` becomes an item field, so a later step can use `when: status < 400`.

**Retries.** No answer (no connection, a timeout), HTTP 429 and 5xx are tried again, up to `retries` more times: first after `backoff_s` seconds, then twice as long each time. When the server sends `Retry-After` in seconds, that wait is used instead (at most 300 seconds). Other answers (2xx, 3xx, 4xx except 429) are not retried. Each retry writes a line to the step's log.

**Speed.** The platform hands a worker the step's **batch size** of items at once (8 by default); `concurrency` of them are sent at the same time. `rate_per_s` spaces the requests of one worker; with several workers on the step, the total is up to `rate_per_s` times the number of workers.

- **示例：查找操作。** `url: https://api.example.com/v1/customers/{id}`, `headers: {"Authorization": "Bearer {secret:CRM_TOKEN}"}`, `response_field: data`, `out_field: customer`: 每个条目都会获得一个 `customer` 字段。
- **示例：模型服务器。** `method: POST`, `url: https://llm.example.com/v1/chat/completions`, `body: template`, `body_template: {"model": "my-model", "messages": [{"role": "user", "content": "{text}"}]}`, `response_field: choices.0.message.content`, `out_field: answer`, `rate_per_s: 5`。
- **注意事项：**
  - **从 1.0.0 版本开始：** 默认输出现在是 `merge`。一个读取 `response` 和 `status` 的流程仍然可以找到它们；如果需要 `url`，则设置 `output: response`。
  - **一个失败的条目会重复其他条目。** 当一批条目中的某一项失败（设置 `fail_on_status: true`），平台会重新运行该批次中的条目，逐个查找失败项，因此其他条目的请求会被再次发送。对于一个重复调用会造成损害的 API（如订单、支付），应将该步骤的 **批次大小** 设置为 1，或设置 `fail_on_status: false` 并在后续进行过滤。
  - 该步骤永远不会被缓存：每次运行都会再次调用 API。
  - 在 `headers` 中放入令牌时，请使用 `{secret:NAME}`，而不是在 `url` 中：URL 会在重试时写入日志、错误信息以及输出中（如果设置 `output: response`）。
  - 整个回答会保留在内存中：这是用于 API 回答，而不是下载大文件。

#### join_records

将每一行与另一个步骤表中的匹配行进行连接（该步骤的查找，匹配所有）：内连接或左连接。*(读取任何表，以输入格式或`format`写入)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `on` |  | 两个表共有的字段（或设置 `left_on` 和 `right_on`）。 |
| `left_on` |  | 本步骤行的字段（为空：`on`）。 |
| `right_on` |  | 查找表行的字段（为空：`on`）。 |
| `how` | `inner` | `inner`: 仅匹配的行；`left`: 每一行，无匹配时右字段为空。可选值：`inner`, `left`。 |
| `columns` | `[]` | 要添加的查找表字段（为空：所有字段但主键）。 |
| `suffix` | `_right` | 添加到与行中已有字段同名的查找字段。 |
| `format` | `same` | 输出格式（`same`: 输入格式；数据库行：`jsonl`）。可选值：`same`, `jsonl`, `json`, `csv`, `parquet`。 |

该步骤的 **输入** 是左表（逐个项，流式传输）；**右表** 是该步骤的查找表：在 **输入** 选项卡中选择包含查找表的步骤作为 **查找**，并设置 **匹配：所有**。每个工作节点会读取右表一次并将其保留在内存中，按连接字段索引，然后将每个项与之连接（*广播连接*）。键值作为文本进行比较，因此 `17` 和 `"17"` 会匹配。项字段：`rows`（写入），`matched` 和 `unmatched`（左行有无匹配）。

- **示例**（捆绑流程 `example-lookup-join`）：订单 → `join_records`，`lookup: {step: customers, match: all}`，`on: customer`，`how: left`，`columns: [name, segment, discount, industry]`：每个订单行都会获得其客户的名称、细分市场、折扣和行业。

  ```yaml
  join:
    operator: join_records
    inputs: [orders]
    lookup: {step: customers, match: all}
    params: {on: customer, how: left, columns: [name, segment, discount, industry]}
  ```
- **注意：** 一个带有多个右表的键会为每个匹配项生成一行输出（如同 SQL）。右表必须适合内存：最多 500,000 行和 200 MB，否则该步骤会因 *too large for match all* 而失败。右表的任何更改都会重新计算每个项目（它是每个项目缓存键的一部分）。如果没有匹配查找，项目会因 *needs the table to join with* 而失败。

#### mask_fields

隐藏个人数据：哈希、遮蔽或保留最后 4 个字符。*(读取任何表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `fields` | `[]` | 需要遮蔽的字段。 |
| `method` | `hash` | 哈希（sha256，相同输入 = 相同输出）、遮蔽或最后 4 个字符。可选值：`hash`、`redact`、`last4`。 |
| `salt` |  | 哈希前添加的内容。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`、`json`、`csv`、`parquet`。 |

| `method` | `ACC-0020931774` 变为 |
|---|---|
| `hash` | 64 个十六进制字符（salt + 值的 SHA-256） |
| `redact` | `***` |
| `last4` | `**********1774`（星号，然后是最后 4 个字符） |

空值和 null 值保持原样。值会转换为文本。

- **示例：** `fields: ["email", "phone"]`，`method: hash`，`salt: "${params.salt}"`。相同的值始终生成相同的哈希，因此仍可以基于它进行表连接。
- **注意：** 仅支持 **顶层字段**，通过精确名称。没有盐值的哈希可以通过尝试可能的值（电话号码、短 ID）来还原；盐值对可以打开流程的任何人都是可见的。`last4` 保留了长度信息。

#### records_to_files

将表中的每条记录写成一个单独的文件（例如 Markdown），存放在以表文件命名的文件夹中。*(读取 `file`，写入 `.json`：文件索引)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `name_template` | `{id}` | 从记录字段中生成文件名，例如 {id} 或 {category}-{index}。 |
| `body_field` | `text` | 存储文件内容的字段。 |
| `ext` | `.md` | 文件的扩展名。 |
| `front_matter` | `true` | 将记录的其他字段放在文件顶部（--- key: value ---）。 |

文件存储路径为 `<run root>/<step>/<table key>/<name><ext>`。在文件名中，`{index}` 表示记录的位置；非字母、数字、`.`、`-` 和 `_` 的字符会被替换为 `_`；空文件名则变为 `record-000017`。如果 `body_field` 不是文本类型（例如聊天 `messages`），则以 JSON 块形式写入。该步骤的输出会列出这些文件：`{"folder", "files", "bytes", "list"}`。

- **示例：** 一个 Parquet 文件 `docs/part-0001` 包含列 `id`、`title`、`text`，会生成 `…/docs/part-0001/<id>.md`，每个文件以 `title: "…"` 开始，位于 `---` 行之间。
- **注意：** 如果两个记录有相同的文件名，后者会覆盖前者：确保文件名唯一（使用 `{id}`，或添加 `{index}`）。不能在文件名中使用嵌套字段。这些文件由算子写入，因此后续步骤不会将它们视为项目；`file_info` 通过 `record_link` 可以指向这些文件。

#### reshape_records

选择、删除、重命名和转换字段；填充默认值。*(读取任何表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `select` | `[]` | 保留的字段，按顺序排列（空：全部）。 |
| `drop` | `[]` | 要删除的字段。 |
| `rename` | `{}` | {旧字段名: 新字段名}。 |
| `cast` | `{}` | {字段名: int / float / str / bool / date / datetime / json}。 |
| `defaults` | `{}` | 缺失或空字段的默认值。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`, `json`, `csv`, `parquet`。 |

步骤执行顺序为：**select → drop → defaults → cast → rename**。因此 `drop`、`defaults` 和 `cast` 使用的是**旧字段名**。

| 转换类型 | 结果 |
|---|---|
| `int` | 整数（`"3.7"` → 3：截断，不四舍五入） |
| `float` | 数字 |
| `str` | 文本（列表和对象以 JSON 文本形式表示） |
| `bool` | `true` 对应 `1`、`true`、`yes`、`y`、`t`（任意大小写），否则为 `false` |
| `date`, `datetime` | ISO 格式文本：`2026-01-31`，`2026-01-31T08:00:00+00:00` |
| `json` | 从 JSON 文本解析出的对象或列表 |

空值保持为空（null）。无法转换的值会导致该项失败（*字段 'amount': 无法将 'abc' 转换为 float*）。

- **示例：** `select: [id, amount, email]`，`rename: {email: mail}`，`cast: {id: int, amount: float}`，`defaults: {email: unknown}`。
- **注意：** `select: ["customer.id"]` 会将嵌套值提取到名为 `customer.id` 的列中。若要保留部分行，请使用 `filter_records`。

#### sample_records

Take a repeatable random sample of rows (a count or a fraction). *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `rows` | `100` | How many rows (used when fraction is 0). |
| `fraction` | `0.0` | Share of rows, e.g. 0.1. |
| `seed` | `42` | Same seed = same sample. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

The table is read twice (count, then pick), streamed. The rows keep their order. The same seed and the same item give the same sample; each item (file) gets its own sample.

- **Example:** `fraction: 0.1` keeps about 10 % of each file; `rows: 500` keeps 500 rows (all of them when the file has fewer).
- **Watch out:** the sample is **per item**: `rows: 100` on 50 files gives up to 5 000 rows. For one sample of everything, put `combine_records` first.

#### sort_records

Sort rows by one or more fields. *(reads any table, writes `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `by` | `[]` | Fields to sort by. |
| `descending` | `false` | Largest first. |
| `limit` | `0` | Keep only the first N rows (0: all). |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Numbers, and text that looks like a number, sort as numbers, before other text. Empty values always go last, also with `descending` (since `sort_records` 1.0.1). With `limit`, only N rows are kept in memory; without it, large tables are sorted on the worker's disk.

- **Example:** the ten largest orders: `by: [amount]`, `descending: true`, `limit: 10`.
- **Watch out:** it sorts **within each item** (file). For one sorted table of all items, use `combine_records` with `sort_by`. `descending` applies to every field in `by`.

#### stage

从冷存储复制文件到运行的暖工作区（相同的相对路径）。*(读取 `file`，写入 `same`)*

无参数。

每个文件被复制并流式传输到 `<run root>/<step>/<key><ext>`。当后续步骤需要多次读取相同文件且源存储较慢时使用。

- **注意：** 它会占用与文件大小相等的暖空间。

#### validate_records

根据规则检查行（必填字段、类型、范围、允许值、模式）。*(读取任何表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `required` | `[]` | 必须存在且不为空的字段。 |
| `types` | `{}` | {field: int / float / str / bool / date / datetime}。 |
| `ranges` | `{}` | {field: [min, max]}（null 表示无上限）。 |
| `allowed` | `{}` | {field: [允许的值]}。 |
| `patterns` | `{}` | {field: 正则表达式}。 |
| `on_invalid` | `fail` | 失败项、丢弃坏行或标记它们（_errors 字段）。可选值：`fail`、`drop`、`mark`。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`、`json`、`csv`、`parquet`。 |

空值仅由 `required` 检查。`types` 接受 `reshape_records` 可转换的类型；`ranges` 比较数字；`allowed` 精确比较；`patterns` 必须匹配整个值。使用 `fail` 时，项会因错误数量和第一行错误而失败，例如 *2 of 4 rows are invalid; first: row 3: amount: not float*。使用 `mark` 时，每行错误都会获得 `_errors`，一个消息列表，例如 *amount: -2 is below the minimum 0*。字段：`valid`、`invalid`。

- **示例：** `required: [id, email]`，`types: {amount: float}`，`ranges: {amount: [0, null]}`，`allowed: {status: [paid, open]}`，`patterns: {id: "[0-9]+"}`，`on_invalid: mark`。
- **注意：** CSV 值是文本：`allowed: {level: [1, 2]}` 会拒绝文本 `"1"`；应写成 `["1", "2"]`。`bool` 从不失败（任何文本都会转换为 true 或 false），`int` 接受 `3.7`。

### 分割算子

#### expand_list

将一个列表文件（JSON、JSONL 或 CSV 路径）转换为每个条目一个项目。*(读取 `text`，为每个条目生成一个子项目)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend` |  | 列表中相对路径的后端（空值：条目是完整的 idfp:// URI）。 |
| `strip_ext` | `true` | 从派生键中删除扩展名。 |

该列表可以是 JSON 数组（路径或对象）、JSON 行对象，或 CSV 文件，其**第一列**包含路径。对象提供 `uri` 或 `path`，可选地提供自己的 `key`；其其他字段成为项目的元数据。如果没有键，则键是路径去掉扩展名。文件不会被复制：每个子项目指向其文件。

- **示例：** 一个名为 `todo.json` 的文件包含 `["scans/a.pdf", {"path": "scans/b.pdf", "key": "b", "lang": "en"}]`，并设置 `backend: cold`。
- **注意：** 相对路径需要 `backend`。CSV 的标题行（`path`）也会成为条目：请在不带标题的情况下编写列表，或以 JSON 格式编写。

#### rows_to_items

每行生成一个项目（作为 JSON），例如每个客户一个请求。*(读取任何表格，每行生成一个子项目，每个子项目是一个 `.json` 文件)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `key_field` |  | 用作项目键的字段（空值：行号）。 |

子键为 `<table key>/<value of key_field>`（值中的 `/` 变为 `_`），或在没有 `key_field` 时为 `<table key>/000017`。每个子项目是该行的 JSON 对象，因此下一步可以使用 `input_kind = "json"`（例如 `http_request`）来读取。

- **示例：** 客户表 → `rows_to_items`（`key_field: id`）→ `http_request`（`url: …/customers/{id}`）。
- **注意：** `key_field` 的值在表格中必须唯一：同一值的两行将得到相同的键。对于数千行，每行一个项目是合适的；对于数百万行，请使用表格（`split_records`，`*_records` 算子）。

#### split_records

Split a table into items: chunks of N rows, or one item per value of a field. *(reads any table, makes child items in `format`)*

| Parameter | Default | Meaning |
|---|---|---|
| `rows_per_item` | `1000` | Rows per chunk (when `by` is empty). |
| `by` |  | Field: one item per distinct value. |
| `format` | `jsonl` | Output format. One of: `jsonl`, `json`, `csv`, `parquet`. |

Chunks get the keys `<table key>/0000`, `/0001`, …; with `by`, `<table key>/<value>` (an empty value: `(empty)`). Each child's meta holds `rows`, `parent_key` and, with `by`, the value under the field's name. Streamed: one chunk is written at a time.

- **Example:** a 2-million-row file with `rows_per_item: 100000` gives 20 items that the next steps handle in parallel. `by: category` gives one file per category.
- **Watch out:** `by` splits **within each item**: the same category in two input files gives two items. To group across all items, use an aggregate step with **Group by** instead.

#### split_parquet

Split large Parquet files into smaller Parquet files (about `target_mb` each). *(reads Parquet `file`s, makes one child item per piece)*

| Parameter | Default | Meaning |
|---|---|---|
| `target_mb` | `256` | About how large each piece is, in MB (compressed, like the source file). The first piece is measured and the rest are sized from it, so this holds whatever `compression` you choose. After `parquet_plan`, that step's `target_mb` counts. |
| `rows_per_piece` | `0` | Fixed rows per piece instead of a size (`0`: worked out from `target_mb`). |
| `compression` | `same` | Compression of the pieces. `same`: the source file's (so the sizes match it, and nothing is compressed in another way). Or one of: `zstd`, `snappy`, `gzip`, `none`. |
| `keep_small` | `true` | A file already about the target size is passed on as it is, without a copy. Not after `parquet_plan`: there every piece gets its number. |

**Why:** one file is one item, and one item runs on one CPU. An 8 GB file split into 256 MB pieces becomes about 32
items, which every worker can take at the same time; a failure then redoes 256 MB, not 8 GB. Pieces get the keys
`<file key>/00000`, `/00001`, …; each child's meta holds `rows`, `part` and `parent_key`. The data is copied a batch
at a time with the same columns and types as the source, so the step is fast and needs little memory.

**Two ways to name the pieces**, chosen by the step before it:

| Before `split_parquet` | Piece names | Use it for |
|---|---|---|
| `list_files` | `<file key>/00000.parquet`, `/00001`, … (per file) | pieces only for later steps of the same run |
| `parquet_plan` | `part-000000.parquet`, `part-000001.parquet`, … across **all** files | a resized table you keep: one folder, numbered |

With `parquet_plan`, the numbers are decided **before** anything is split: `parquet_plan` reads only each file's footer
(a few KB) and works out how many pieces each file gives, so file 1 gets `part-000000` to `part-000039`, file 2
`part-000040` to …, and so on. Every file is then split at the same time on the cluster, and each piece is written
once, under its final name: no renaming, no second copy. A file that gives only one piece is copied under its number
(on the same storage: a hard link or a server-side copy, which moves no data).

- **示例：** `example-split-parquet`: `parquet_plan` → `split_parquet` 有一个 **输出文件夹**（步骤面板，
  **输出** 标签页）：`cold:tables/resized/<run id>/part-000000.parquet`，… 会保留供后续流程使用。
- **示例：** `list_files`（包含 `**/*.parquet`）→ `split_parquet` → `curator_text_modify` → … 应该紧跟在列表之后，并且仅用于大文件：小文件不会从中获益。
- **注意：** 这些片段是数据的第二个副本。在运行的工作区中，它们会在运行结束后被清理；在输出文件夹中，它们会被保留。一个写入为一个巨型行组的文件也会被分割，但读取该行组需要内存来存储其大小。如果在 `parquet_plan` 和分割之间文件发生变化，该步骤会失败（数字将不再匹配）：重新运行。
- **大表：** 40 TB 的数据分割为 256 MB 的片段大约有 160,000 个文件。工作受限于存储的读写速度（40 TB 以 1 GB/s 的速度读写大约需要 11 小时），而不是 CPU：使用靠近工作节点的存储。

#### parquet_plan

列出 Parquet 文件并为 `split_parquet` 提供分割计划。*(来源：每个文件一个条目)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend`, `prefix` | `cold`, `""` | 要列出的文件夹（及其子文件夹）。 |
| `include`, `exclude` | `**/*.parquet`, none | 作为通配符模式的文件。 |
| `target_mb` | `256` | 每个片段的大约大小（压缩后），以 MB 为单位。 |
| `rows_per_piece` | `0` | 用固定行数代替大小。 |
| `threads` | `32` | 一次读取的文件尾数。 |

文件按路径顺序读取，因此每次运行的编号都相同。每个条目的元数据包含 `rows`、`row_groups` 和 `plan`（`per`: 每个片段的行数，`first`: 其第一个片段的编号，`parts`, `digits`）。其字段 `rows`、`pieces` 和 `first_piece` 会在运行页面上显示。当一个文件被添加到其他文件前面时，其后的文件编号会移动，因此这些文件会被重新分割。

#### parquet_slices

虚拟切片：每个运行对应一个完整的 **行组**（约 `target_mb` 大小）。*(来源：每个切片对应一个条目)*

与 `parquet_plan` 相同的参数（不包括 `rows_per_piece`）。一个 Parquet 文件存储为 **行组**（行块，通常为 64–512 MB），并且读取器可以只读取一个行组而无需读取其余部分。`parquet_slices` 仅读取文件的页脚，并将连续的行组分组为约 `target_mb` 大小的切片。**没有任何数据被复制**：每个条目指向原始文件，其元数据说明了哪些行组（`slice: {uri, row_groups: [first, end]}`）。键值在所有文件中统一编号：`part-000000`, `part-000001`, …；元数据还包含 `rows`、`size` 和 `source_key`（文件）。

表操作符（`filter_records`、`convert_records`、`derive_fields`、`text_classify`、`text_embed`、`split_parquet` 等）**仅读取条目中的行组**。它们的结果是各自独立的新文件，因此后续步骤会正常读取这些文件。

- **示例：** `example-parquet-slices`：`parquet_slices` → `filter_records`，每个切片独立并行处理。
- **何时使用：** 当你只保留 **结果**（分数、过滤后的行），而不是调整大小的文件时：它可以避免将整个表写入一次。若要保留调整大小的文件，请使用 `parquet_plan` → `split_parquet`。
- **注意：** 一个切片至少包含一个行组。一个文件写成一个巨大的行组会生成一个巨大的切片（日志会警告行组大小超过 `target_mb` 的两倍）：请改用 `split_parquet` 来分割此类文件。读取整个文件的文件和文本操作符（`publish_files`、`file_info`、`clean_text`）会看到整个文件，而不是切片。

#### unzip_files

Unpack .zip archives: one item per file inside. *(reads `file`, makes one child item per member)*

| Parameter | Default | Meaning |
|---|---|---|
| `include` | `['**/*']` | Glob patterns of members to keep. |
| `max_mb` | `4096` | Fail when the unpacked files add up to more than this. |
| `strip_ext` | `true` | Drop the extension from item keys. |

The members are written to the run's work area; child keys are `<archive key>/<path inside>`. Folders, absolute paths, paths with `..` and `__MACOSX/` entries are skipped.

- **Example:** `include: ["**/*.csv"]` keeps only the CSV files of each archive.
- **Watch out:** `max_mb` counts the **unpacked** size, to stop archives that expand hugely. The archive is downloaded to the worker first (zip needs a seekable file).

### Merge operators

Set the merge step's **Merge the children of** to the split step. The children arrive in their key order; children dropped on the way are simply missing.

#### merge_json

Collect the children of one parent into one JSON list, in order. *(reads `file`, writes `.json`)*

No parameters.

Each child's output is parsed as JSON; a child that is not JSON is added as text.

- **Example:** `md_chunker` → `chunk_score` → `merge_json`: one list of scored chunks per document.

#### merge_text

将一个父节点的子节点合并成一个文本文件，按顺序排列（例如：块 -> 文档）。*(读取 `file`，写入 `.md` 或 `ext`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `field` | `text` | 从 JSON 成员中提取的字段。 |
| `separator` | `\n\n` | 放在成员之间的文本。 |
| `ext` | `.md` | 输出扩展名。 |

一个子节点是 JSON 对象时，会提供其 `field`（当缺失时为空）；其他类型的子节点则直接作为文本处理。

- **示例：** 通过 `fix_ocr` 修正后的块 → `merge_text`：生成一个 Markdown 文件，包含修正后的文档。

### 聚合算子

聚合算子会等待其输入步骤完成。如果在步骤中设置了 **按字段分组**，则该算子会按该字段的每个值运行一次，并为每个分组生成一个输出；否则，生成一个包含所有数据的输出（键为 `all`）。

#### aggregate_records

按字段分组行并计算总计（计数、求和、平均值、最小值、最大值、不同值）。任何大小：并行切片运行。*(读取表格，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `by` | `[]` | 按哪些字段分组行（空：总计一行）。 |
| `metrics` | `{'rows': 'count'}` | {输出: 'count' / 'sum:f' / 'avg:f' / 'min:f' / 'max:f' / 'distinct:f' / 'first:f' / 'last:f' / 'list:f'}。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`、`json`、`csv`、`parquet`。 |

`metrics` 将输出列映射到一个指标和一个字段（`metric:field`）：

| 指标 | 提供的内容 |
|---|---|
| `count` | 行数；`count:f` 统计 `f` 不为空的行数 |
| `sum:f`, `avg:f` | `f` 中数字的总和和平均值（数字文本计数；其他值被跳过） |
| `min:f`, `max:f` | 最小值和最大值（数字，否则按文本比较） |
| `distinct:f` | 不同值的数量 |
| `first:f`, `last:f` | 按项目和行顺序的第一个和最后一个非空值 |
| `list:f` | 每个非空值，作为列表保存 |

输出为每个分组一行：`by` 字段，然后是指标。字段：`groups`。

- **示例：** `by: [category]`，`metrics: {"orders": "count", "revenue": "sum:amount", "average": "avg:amount", "customers": "distinct:customer"}`。
- **注意：** `list:f` 会将每个值保留在内存中：仅适用于小分组。此算子对**行**进行分组；步骤的**按字段分组**对**项目**进行分组（每个项目组生成一个输出）。你可以同时使用两者。

#### combine_records

将所有项的行合并成一张表（可选排序）。任意大小：在并行切片中运行。*(读取表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `sort_by` | `[]` | 按照哪些字段排序（空：保持项的顺序）。 |
| `descending` | `false` | 从最大值开始。 |
| `source_field` |  | 添加一个字段，保存每行的项键（空：不添加）。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`, `json`, `csv`, `parquet`。 |

排序遵循 `sort_records` 的规则；每个切片在其工作节点上排序，然后合并切片。字段：`rows`, `items`。

- **示例：** `sort_by: [order_id]`, `source_field: source_file`, `format: parquet` 会生成一个 Parquet 文件 `all.parquet`，包含所有读取的页面。
- **注意：** 不同列的项会合并成一张包含所有列的表；缺少某列的行会得到空值。空值在 `descending` 情况下也排在最后（自 `combine_records` 1.0.1 版本起）。

#### concat_text

将所有项的文本合并成一个文件，按键顺序排列。任意大小：在并行切片中运行。*(读取 `file`，写入 `.txt` 或 `ext`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `separator` | `\n\n` | 放在项之间的文本。 |
| `header` |  | 每个项之前的文本；{key} 插入项键。 |
| `field` | `text` | 当项是 JSON 时，要读取的字段。 |
| `ext` | `.txt` | 输出扩展名。 |

如果项是 JSON 对象，则使用其 `field`；其他类型的项则直接作为文本（UTF-8）。流式处理：结果可能比内存大。字段：`items`。

- **示例：** 将所有章节合并成一本书：`header: "## {key}\n\n"`, `ext: .md`。
- **注意：** 顺序是项的 **键** 顺序（文本顺序：`ch10` 在 `ch2` 之前；命名文件时使用 `ch02`, `ch10`）。

#### dedupe_records

根据关键字段或整行去除重复行。任意规模：并行处理切片。*(读取表，写入 `format`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `by` | `[]` | 用于标识一行的字段（为空：整行）。 |
| `keep` | `first` | 保留哪个重复项（按关键字段顺序）。可选值：`first`，`last`。 |
| `keep_empty` | `true` | 保留所有 `by` 字段都为空的行（false：它们被视为一个值，只保留一个）。 |
| `format` | `jsonl` | 输出格式。可选值：`jsonl`，`json`，`csv`，`parquet`。 |

保留的行保持原始顺序。字段：`duplicates`（被移除的行）。对于**完全没有键**的行（所有 `by` 字段为空或缺失），它们不被视为彼此的重复项，类似于 SQL 中的空值：它们都会被保留。对于部分字段有值的行，比较方式与平常相同（空字段匹配空字段）。

- **示例：** 每个客户一行，最新文件胜出：`by: [customer_id]`，`keep: last`（文件命名方式使得最新文件排序在最后）。
- **注意：** 整行比较是精确的：`"5"` 和 `5` 不同，且任何字段不同的行（如时间戳）也不同。对于文本相同的情况，请参见 `curator_text_exact_dedup`。

#### summarize_items

对项目的一个汇总：计数、总大小，以及它们的数值字段的总和。并行处理。*(读取 `file`，写入 `.json`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `fields` | `[]` | 要汇总的数值字段（空表示所有字段）。 |

它会汇总每个项目中的元数据和字段中的数值（不包括文件内容）。输出：`{"group": "all", "items": 120, "total_size": 48213, "total_rows": 9000, …}`：`group` 是当步骤有 **Group by** 时组的值；`total_size` 出现在项目带有 `size`（例如从 `list_files` 得到）时。

- **示例：** 在 `file_info` 之后，`fields: [size, lines]` 会汇总所有文件的总字节数和行数。
- **注意：** `true`/`false` 值不会被计数。如果没有指定 `fields`，则会汇总所有数值字段，即使某些字段的总和意义不大（如年份、ID）。

#### zip_files

将所有项目打包成一个 .zip 文件（路径 = 项目键）。流式处理：支持任意大小的文件。*(读取 `file`，写入 `.zip`)*

| 参数 | 默认值 | 含义 |
|---|---|---|
| `max_mb` | `2048` | 当成员总大小超过此值时失败。 |

每个项目在存档中变为 `<key><ext>`。字段：`files`，`bytes`。

- **示例：** `list_files` → `zip_files` → `publish_files`：每个运行生成一个可下载的存档。如果步骤上有 **Group by**，则每个组生成一个存档。
- **注意：** `max_mb` 是在压缩前计算文件大小的。

### Sink operators

#### datasource_upload

Upload each input file to a file data source (S3, SFTP, SMB, WebDAV, Hugging Face, ...). *(reads `file`, writes `same`; never cached)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `path` | `published` | Folder inside the data source. |
| `run_folder` | `true` | Put each run's files in a folder named after the run. |
| `ext` |  | Extension to use (empty: keep the input's). |

Files go to `<path>/<run id>/<key><ext>`, or `<path>/<key><ext>` with `run_folder: false`. Field: `uploaded`.

- **Example:** the Parquet of a run to a bucket: `datasource: lake-s3`, `path: exports/orders`.
- **Watch out:** each file is read into memory once before it is sent: very large files need a worker with that much memory. With `run_folder: false`, every run overwrites the files of the one before.

#### datasource_write

Write rows to any data source: insert or upsert by key (databases, indexes, vector stores), publish (topics, queues), files. *(reads tables, writes `.json`: a receipt; never cached)*

| Parameter | Default | Meaning |
|---|---|---|
| `datasource` |  | Registered data source name. |
| `target` |  | Table / collection / index / topic / queue / folder; a template like {file} gives one per input. |
| `mode` |  | upsert or insert (default: upsert when key is set); Redis: set, hset, rpush, xadd. |
| `key` | `[]` | Fields identifying a row (upsert, document ids, message keys). |
| `row_number_field` |  | Add each row's position in its input item (from 0 in every item) under this name (e.g. _row). |
| `item_field` |  | Add the input item's key under this name (e.g. _item): with row_number_field, a key unique across items. |
| `batch` | `1000` | Rows written per request. |
| `create_if_missing` | `true` | Databases: create the table from the first rows. |
| `vector_field` | `vector` | Vector databases: the embedding field. |
| `format` | `jsonl` | File data sources: jsonl, csv or parquet. |
| `options` | `{}` | Connector-specific extras (JSON). |

`target` templates: `{file}` (the item key with `/` as `__`), `{name}` (the key's last part), `{key}` (the key itself), or any text or number in the item's meta. The receipt is `{"target": …, "written": n}`. More: *datasource_write: rows into a data source* above.

- **Watch out:** `row_number_field` starts again at 0 in every input item: as a key alone it makes the rows of one item overwrite another's; use `key: [_item, _row]` with `item_field: _item`. It makes a stable key only while the input files keep their rows in the same order. A database error names the table and the database's reason, never the rows' values.

#### publish_files

Publish each input file to <backend>/<path>/<run id>/<key><ext> (a versioned result folder). *(reads `file`, writes `same`)*

| Parameter | Default | Meaning |
|---|---|---|
| `backend` | `hot` | Target storage backend. |
| `path` | `published` | Folder inside the target backend. |
| `ext` |  | Extension to use (empty: keep the input's). |
| `layout` | `tree` | `tree`: keep the folders of the item keys (`a/b` → `a/b.parquet`); `flat`: every file in one folder, the key's `/` written as `-` (`a/b` → `a-b.parquet`), e.g. the pieces of one table from `split_parquet`. One of: `tree`, `flat`. |

The copy is streamed (any size). Field: `published`. Which layout to choose: *Files* above.

- **Example:** `backend: hot`, `path: examples/joined-orders`.
- **Watch out:** cached like any step: see the note under *Files* above.

## NeMo Curator text operators

Six operators named `curator_text_*` bring the text-cleaning tools of **NVIDIA NeMo Curator** (the library used to prepare training data for Nemotron) to IDCP. Filters and modifiers are Curator's own code (Apache 2.0), **imported from a Curator release** by an admin (see *Updating them* below): the operator's version is the Curator release it came from, e.g. `curator_text_filter` 1.5.0. ID, split, join and exact dedup are written for IDCP with Curator's behaviour.

They all work on **tables**: each item is a file of rows (JSONL, JSON, CSV or Parquet) with a text column, usually `text`. Rows are streamed, so files larger than memory are fine. Each writes a table again (`format`: jsonl by default).

A typical cleaning flow:

```
list_files ─▶ curator_text_add_id ─▶ curator_text_modify ─▶ curator_text_filter ─▶ curator_text_exact_dedup
(JSONL files)  (an id per row)        (fix the text)         (drop bad rows)        (drop identical rows)
```

先清理（修改），再判断（过滤）：一个损坏的字符或一个多余的 URL 不应该让一个好文档失败。

### curator_text_filter: 保留或丢弃行

对每一行的文本运行一个或多个 Curator 的过滤器。每个过滤器都会给出一个 **分数**（例如单词数量）和一个 **决定**（保留或丢弃）。过滤器按给定顺序运行；一行被第一个拒绝它的过滤器丢弃。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `filters` | `["WordCountFilter"]` | 过滤器，按顺序排列：一个名称，或 `{"name": ..., "args": {...}}` 以更改其限制 |
| `text_field` | `text` | 包含文本的列 |
| `mode` | `drop` | `drop`: 移除被拒绝的行。`annotate`: 保留每一行，并添加每个分数（`<Filter>_score`）、`kept`（true/false）和 `rejected_by`（第一个拒绝它的过滤器）。使用 annotate 来在丢弃任何内容之前查看过滤器会做什么 |
| `add_scores` | false | 在 drop 模式下，也添加保留行的分数 |
| `format` | `jsonl` | 输出表格式：`jsonl`、`json`、`csv` 或 `parquet` |

示例 `filters`：

```json
[
  {"name": "WordCountFilter", "args": {"min_words": 50, "max_words": 100000}},
  "RepeatingTopNGramsFilter",
  {"name": "UrlsFilter", "args": {"max_url_to_text_ratio": 0.1}}
]
```

项目字段：`rows`、`dropped` 以及每个过滤器的 `dropped_<Filter>`（每个过滤器移除的行数），以便运行页面可以显示哪个过滤器移除了最多的行。

**启发式过滤器**（纯文本规则；大部分来自 Gopher 和 C4 论文）。参数是限制值，其默认值如下：

| 过滤器 | 参数 | 当文档满足以下条件时会被移除 |
|---|---|---|
| WordCountFilter | `min_words=50`, `max_words=100000`, `lang='en'` | 文档的词数少于或超过指定范围 |
| MeanWordLengthFilter | `min_mean_word_length=3`, `max_mean_word_length=10`, `lang` | 文档的平均词长超出指定范围 |
| LongWordFilter | `max_word_length=1000`, `lang` | 文档包含一个长度超过指定值的“词”（可捕获压缩代码） |
| NonAlphaNumericFilter | `max_non_alpha_numeric_to_text_ratio=0.25` | 文档中非字母数字字符的比例超过 25% |
| SymbolsToWordsFilter | `max_symbol_to_word_ratio=0.1`, `lang` | 每个词中 `#` 或 `…` 等符号的比例过高 |
| NumbersFilter | `max_number_to_text_ratio=0.15` | 文档中数字的比例超过 15% |
| UrlsFilter | `max_url_to_text_ratio=0.2`, `url_regex`（你的 URL 模式；为空则使用 Curator 的） | 文档中 URL 的比例超过 20% |
| PornographicUrlsFilter | `url_regex`（与 UrlsFilter 相同） | 文档中包含指向色情内容的 URL |
| BulletsFilter | `max_bullet_lines_ratio=0.9` | 文档中超过 90% 的行以项目符号开头 |
| WhiteSpaceFilter | `max_white_space_ratio=0.25` | 文档中空格的比例超过 25% |
| ParenthesesFilter | `max_parentheses_ratio=0.1` | 文档中括号的比例超过 10% |
| PunctuationFilter | `max_num_sentences_without_endmark_ratio=0.85` | 85% 的句子没有结束标点（. ! ?） |
| EllipsisFilter | `max_num_lines_ending_with_ellipsis_ratio=0.3` | 30% 的行以 "…" 结尾 |
| CommonEnglishWordsFilter | `min_num_common_words=2`, `stop_at_false=True`（一旦满足条件就停止计数，因此得分最多为 `min_num_common_words`） | 文档中包含的常见英文单词少于 2 个（如 the, and 等） |
| WordsWithoutAlphabetsFilter | `min_words_with_alphabets=0.8`, `lang` | 文档中少于 80% 的词包含字母 |
| BoilerPlateStringFilter | `max_boilerplate_string_ratio=0.4`（它还接受 `remove_if_at_top_or_bottom`，此处无效果） | 文档中 40% 的段落是模板内容（如 "terms of use"、"privacy policy"），或包含 "lorem ipsum" |
| SubstringFilter | `substring`, `position`（`prefix`、`suffix` 或 `any`） | 文档中不包含指定的子串（保留规则） |
| RepeatedLinesFilter | `max_repeated_line_fraction=0.7` | 删除重复行会删除超过 30% 的行 |
| RepeatedParagraphsFilter | `max_repeated_paragraphs_ratio=0.7` | 删除重复段落会删除超过 30% 的段落 |
| RepeatedLinesByCharFilter | `max_repeated_lines_char_ratio=0.8` | 重复行占字符总数的 20% 以上 |
| RepeatedParagraphsByCharFilter | `max_repeated_paragraphs_char_ratio=0.8` | 重复段落占字符总数的 20% 以上 |
| RepeatingTopNGramsFilter | `n=2`, `max_repeating_ngram_ratio=0.2`, `lang` | 最常见的 n 词短语覆盖文本的 20% 以上 |
| RepeatingDuplicateNGramsFilter | `n=2`, `max_repeating_duplicate_ngram_ratio=0.2`, `lang` | 重复的 n 词短语覆盖文本的 20% 以上 |
| HistogramFilter | `lang='en'`, `threshold=0.8`, `cache_dir`, `threshold_char=']'` | 文档中少于 80% 的字符在 `lang` 的字符直方图文件中。需要 Curator 的直方图文件（`histograms.tar.gz`，解压后为一个 `histograms/` 文件夹）。在没有网络的机器上，需将该文件夹上传到存储，并将其父目录作为 `cache_dir`，例如 `idfp://cold/models/curator-histograms`：每台机器会复制一次。没有这些文件时，该步骤会停止并提示如何处理 |
| TokenCountFilter | `hf_model_name`, `min_tokens=0`, `max_tokens` | 文档的 token 数少于或超过指定范围。`hf_model_name` 是 IDCP 存储中的一个分词器文件夹（如 `idfp://cold/models/Qwen3-8B`：每台机器会复制一次；它不会从 Hugging Face 下载）。需要 `transformers` 库，GPU 镜像已包含该库；在 CPU 镜像中，该步骤会失败并提示 *cannot run on this worker* |

`lang` 会改变词语的分割方式：`en`（默认）和大多数语言会按空格分割；`zh` 和 `ja` 需要额外的库（jieba、MeCab），但这些库未安装。

**fastText 过滤器**（一个小型、快速的模型；CPU）。它们需要一个模型文件：将它放在存储后端并提供其地址，例如 `"model_path": "idfp://cold/models/lid.176.bin"`；每个工作节点会复制一次该文件。

| 过滤器 | 参数 | 功能 |
|---|---|---|
| FastTextLangId | `model_path`, `min_langid_score=0.3`, `lang` | 检测语言（使用 fastText 的 `lid.176.bin`，支持 176 种语言）；删除最佳猜测得分低于该值的行，或（当 `lang: "en"` 时）不是该语言的行。得分列保存置信度和语言 |
| FastTextQualityFilter | `model_path`, `label='__label__hq'`, `alpha=3`, `seed=42` | 使用你训练的 fastText 分类器对质量进行评分（高质量文本 vs 低质量文本） |

**代码过滤器**（用于将源代码文件作为行处理；源自 StarCoder 的数据准备）：

| 过滤器 | 参数 | 当文件满足以下条件时会被删除 |
|---|---|---|
| PythonCommentToCodeFilter | `min_comment_to_code_ratio=0.01`, `max_comment_to_code_ratio=0.85` | Python 代码几乎无注释，或几乎全是注释 |
| GeneralCommentToCodeFilter | `language`（MIME 类型，例如 `text/x-java-source`），相同比率 | 其他语言的相同情况 |
| NumberOfLinesOfCodeFilter | `min_lines=10`, `max_lines=20000` | 行数太少或太多 |
| AlphaFilter | `min_alpha_ratio=0.25` | 字母比例低于 25%（数据表或张量以代码形式存储） |
| XMLHeaderFilter | `char_prefix_search_length=100` | 以 XML 头开始（文件扩展名错误） |
| HTMLBoilerplateFilter | `min_lang_content_ratio=0.2`, `min_lang_content_num_chars=100` | HTML 内容主要是标记，文本很少 |
| TokenizerFertilityFilter | `path_to_tokenizer`, `min_char_to_token_ratio=2.5` | 分词器每字符需要太多分词（需要一个 SentencePiece 模型文件） |
| PerExtensionFilter | `lang`, `extension`, `metadata_file` | 不符合元数据 CSV 文件的扩展名规则 |

### curator_text_modify: 重写文本

对每一行的文本应用一个或多个 Curator 的修饰符，按顺序执行；每个修饰符都会使用前一个修饰符的结果。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `modifiers` | `["UnicodeReformatter", "NewlineNormalizer"]` | 修饰符列表，按顺序排列：一个名称，或 `{"name": ..., "args": {...}}` |
| `text_field` | `text` | 包含文本的列 |
| `output_field` | 空 | 将结果写入另一列（空：替换文本） |
| `format` | `jsonl` | 输出表格式：`jsonl`、`json`、`csv` 或 `parquet` |

项字段：`rows` 和 `changed`（修饰符后文本不同的行数）。

| 修饰符 | 参数 | 功能 |
|---|---|---|
| UnicodeReformatter | ftfy 选项，例如 `uncurl_quotes`、`normalization: "NFC"` | 修复损坏的 Unicode（"cafÃ©" → "café"）、HTML 实体和控制字符 |
| NewlineNormalizer | | 连续 3 个或更多换行符变为 2 个 |
| UrlRemover | | 移除所有 URL |
| QuotationRemover | | 移除包裹整个文本的引号 |
| MarkdownRemover | `markdown_bold_regex`、`markdown_italic_regex`、`markdown_underline_regex`、`markdown_link_regex`（您自己的模式；每个匹配项被其第一个组替换；为空：Curator 的默认值） | 移除 Markdown 格式：加粗、斜体、下划线、链接（保留链接文本） |
| LineRemover | `patterns`（字符串列表） | 移除与模式完全匹配的行（例如 `["Advertisement", "Share this"]`） |
| BoilerPlateStringModifier | `remove_if_at_top_or_bottom=True` | 移除顶部或底部的模板段落（"隐私政策"、"Cookie"） |
| FastTextLabelModifier | `label` | 在文本前添加 `label` 和一个空格，将换行符转换为空格，并从文本中移除 `__label__`：用于训练 fastText 分类器的行格式 |
| Slicer | `left=0`、`right=None`（结尾）、`include_left=True`、`include_right=True`、`strip=True` | 仅保留文本的一部分：两个位置（数字）之间的部分，或从第一个 `left` 标记到最后一个 `right` 标记（文本）。找不到的标记会使文本 **为空** |

示例：`["UnicodeReformatter", "UrlRemover", {"name": "LineRemover", "args": {"patterns": ["Advertisement"]}}, "NewlineNormalizer"]`。

### curator_text_add_id: an ID for every row

Writes `<prefix><item key>-<row number>` into `id_field` (default `id`), e.g. `web-2024/part_0001-17`. The same row of the same file always gets the same ID, so IDs survive re-runs and you can trace a row through later steps. `overwrite` (default off) keeps IDs rows already have.

| Parameter | Default | Meaning |
|---|---|---|
| `id_field` | `id` | the column to write the ID to |
| `prefix` | empty | text before every ID, e.g. the dataset name and a dash (`web-`) |
| `overwrite` | false | off: a row that already has a non-empty ID keeps it; on: every row gets a new one |
| `format` | `jsonl` | output table format |

Row numbers count from 0 within each item. If rows are added to or removed from the **middle** of a source file, the rows after it get other IDs: add the IDs once, as early as possible.

### curator_text_split and curator_text_join: work on parts of documents

`curator_text_split` cuts each row's text at `separator` (default a blank line, i.e. paragraphs) into one row per part, with all other columns copied and a `segment_id` (0, 1, 2…). Use it to filter or modify paragraphs instead of whole documents. Add IDs first, so the parts can be put back together.

`curator_text_join` does the reverse: rows with the same `document_id_field` (default `id`) are joined in `segment_id` order, with `separator` between them, into one row per document. Parts dropped in between are simply missing from the result.

| `curator_text_split` parameter | Default | Meaning |
|---|---|---|
| `separator` | `\n\n` (a blank line) | cut the text where this appears |
| `text_field` | `text` | the column with the text |
| `segment_id_field` | `segment_id` | the column numbering the parts (0, 1, 2…) |
| `format` | `jsonl` | output table format |

Item fields: `documents` (rows read) and `segments` (rows written). Every part becomes a row, also an empty one (two separators in a row): drop those with a filter, e.g. `WordCountFilter` with a small `min_words`.

| `curator_text_join` parameter | Default | Meaning |
|---|---|---|
| `document_id_field` | `id` | the column saying which document a part belongs to |
| `separator` | `\n\n` (a blank line) | what to put between the parts |
| `text_field` | `text` | the column with the text |
| `segment_id_field` | `segment_id` | the part order; the column is removed after joining |
| `format` | `jsonl` | output table format |

Item field: `documents`. The other columns are taken from the document's first part. Rows **without** a document ID pass through unchanged, each as its own row. The parts of one item are held in memory while joining.

```
add_id ─▶ split (paragraphs) ─▶ filter (drop bad paragraphs) ─▶ join ─▶ documents without their bad paragraphs
```

在同一项（一个文件）内进行拆分和合并：保持文档的各个部分在同一个文件中，由拆分操作处理。

### curator_text_exact_dedup: 移除完全相同的文档

这是一个**聚合操作**：它会查看**所有**项的所有行，并仅保留每个相同文本（通过`text_field`的MD5值判断）的第一行（`keep: last`则保留最后一行）。该操作可以在并行切片中运行，并将数据溢出到磁盘，因此适用于任意大小的数据。项字段：`duplicates`（移除的行数）。`add_hash`会将文本的MD5值作为`_hash`列保留。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `text_field` | `text` | 包含文本的列 |
| `keep` | `first` | 保留`first`或`last`个副本（按键顺序排列的项） |
| `add_hash` | false | 将文本的MD5值作为`_hash`列保留 |
| `format` | `jsonl` | 输出表格式 |

保留的行会保持原来的顺序。如果在步骤中设置了**分组**，则仅在每个组内查找副本。

该操作仅移除**完全相同的**副本。近似的副本（如同一篇文章但日期不同）需要使用模糊去重，这需要GPU工作节点且目前尚未提供。一个空格或大小写差异会使两个文本被视为不同：请先运行`curator_text_modify`。

### 示例流程：一个步骤中包含多个功能

一个 `curator_text_filter` 步骤可以包含多个过滤器，一个 `curator_text_modify` 步骤可以包含多个修改器。你**不需要为每个功能创建一个步骤**：在步骤的 **参数** 中列出它们，按它们应运行的顺序排列。每个条目可以是名称（如 `UrlsFilter`），使用默认限制，或者带有参数的名称：

```yaml
filters:
  - name: WordCountFilter      # a name with its own limits
    args: {min_words: 50, max_words: 100000}
  - UrlsFilter                 # a name alone: the default limits
  - RepeatedLinesFilter
```

顺序很重要。修饰符会依次传递文本：每个修饰符都会接收前一个修饰符产生的文本。过滤器会在第一个拒绝某行的过滤器处停止，并且该过滤器会被记录在 `dropped_<Filter>` 中，并在 `rejected_by` 中命名。将拒绝率最高的过滤器放在前面：这样可以节省后续过滤器的工作量。

在 **Flows** 下有两个流程展示了这一点，它们在 `cold:/nemotron` 的 Nemotron 示例上运行，大约需要一分钟。

#### example-curator-review: 在丢弃任何内容之前先尝试限制条件

```
web_text  list_files            2 Parquet files, one item each
   │
clean     curator_text_modify   6 modifiers → clean_text (text kept)
   │
score     curator_text_filter   17 filters, annotate: none dropped
   ├──────────────┐
kept      filter_records       rejected   filter_records
          kept == true                    kept == false
```

- **`clean`** 链接六个修饰器：
  1. `UnicodeReformatter`: 修复损坏的字符。
  2. `MarkdownRemover`
  3. `UrlRemover`
  4. `LineRemover`: 移除 "Advertisement"、"Share this" 和 "Read more" 这些行。
  5. `BoilerPlateStringModifier`: 移除顶部或底部的 Cookie 和隐私条款段落。
  6. `NewlineNormalizer`

  使用 `output_field: clean_text`，结果会进入一个新的列，因此每一行都会显示处理前后的文本。该条目中的 `changed` 字段统计文本经过修饰器处理后发生变化的行数。
- **`score`** 运行 17 个过滤器，在 `mode: annotate` 模式下运行。每一行都会被**保留**，并且每一行都会获得：
  - 每个过滤器的 `<Filter>_score`；
  - `kept`: true 或 false；
  - `rejected_by`: 首个会丢弃该行的过滤器。

  该条目中的 `dropped_<Filter>` 字段统计每个过滤器**会移除**的内容。
- **`kept` / `rejected`** 是两个 `filter_records` 步骤，读取相同的 `score` 输出。在运行页面上打开 **rejected**，然后预览一个文件：你会看到每个过滤器会丢弃的实际文本，旁边是它们的评分。

测试运行的结果如下：

| 文件 | 行数 | 会被丢弃 | 原因 |
|---|---|---|---|
| CC-High-Quality | 785 | 283 | 主要是 `PunctuationFilter`（98）、`RepeatingDuplicateNGramsFilter`（97）和 `WordCountFilter`（66） |
| CC-MATH | 954 | 791 | 主要是 `NonAlphaNumericFilter`（596）：公式中充满了符号 |

第二行就是先进行标注的目的。默认的限制适合网络文章，但会丢弃大部分数学数据集。在丢弃任何内容之前：

1. 放宽拒绝过多内容的限制，例如将 `max_non_alpha_numeric_to_text_ratio: 0.5` 设置为数学数据集的值。
2. 再次运行并检查 `rejected` 行。
3. 当这些行看起来合适时，将 `mode` 切换为 `drop`，或者将过滤器列表复制到自己的流程中。

#### example-curator-paragraphs: 清理文档内的内容

有些文档整体是好的，只是包含几行不需要的内容：一个菜单、一个Cookie通知、一行符号。丢弃整个文档会浪费掉有用的部分。此流程会对**段落**进行判断，保留每个文档，去除其中不好的部分：

```
web_text         list_files
ids              curator_text_add_id       doc_id = cc-<file>-<row>   (join needs it)
paragraphs       curator_text_split        one row per line, numbered segment_id
tidy             curator_text_modify       UnicodeReformatter, UrlRemover, MarkdownRemover
good_paragraphs  curator_text_filter       5 filters, mode: drop, on each paragraph
documents        curator_text_join         paragraphs of the same doc_id back into one text
dedupe           curator_text_exact_dedup  identical documents across all files; add_hash keeps the MD5 in _hash
                                           ◀ checks: min_rows, not_null doc_id, unique doc_id, unique _hash
```

- **分割使用 `separator: "\n"`**，因为 Nemotron 样本将每个段落放在单独的一行。对于段落之间有空行的文本，请保留默认设置。
- **对段落的过滤需要段落级别的限制。** `WordCountFilter` 设置 `min_words: 3` 会过滤掉单独的标题和菜单项。通常的 50 会过滤掉几乎所有段落。
- **`curator_text_join`** 按 `doc_id` 分组并按 `segment_id` 排序。如果一个文档的所有段落都被过滤掉，该文档将消失。

测试运行的结果如下：

- CC-High-Quality: 785 个文档 → 21 795 行。其中 11 923 行被过滤掉，几乎都是因为太短。770 个文档保留下来。
- CC-MATH: 954 个文档 → 82 158 行，54 864 行被过滤掉。每个保留的文档至少保留一行。
- 清洗后，有 8 个文档变得完全相同，去重操作将它们移除。
- 所有检查都通过。

### 更新它们：导入 NeMo Curator

这六个算子是一个包，名为 `curator_text`，版本统一更新。NVIDIA 定期发布新的 Curator 版本；**管理员**可以导入新版本，无需编写代码：

1. 从 NVIDIA 的 Curator 项目在 GitHub 上下载发布版的源代码 zip 文件（*Releases* → *Source code (zip)*，例如 `Curator-1.4.0.zip`）。
2. **算子 → 导入 NeMo Curator**，选择 zip 文件，点击 **检查**。此时还没有发布任何内容：IDCP 会显示导入将会执行的操作。
3. 阅读报告，然后点击 **导入为 …**。六个算子将获得新版本，并作为官方版本发布。

**检查显示的内容**

| 行 | 含义 |
|---|---|
| NeMo Curator 发布版 | zip 文件中的版本（`nemo_curator/package_info.py`），以及现在导入的版本 |
| 新版本 | 它将发布的包版本。它遵循 Curator 的版本：Curator 1.4.0 → 1.4.0。在 IDCP 升级后再次导入相同发布版时，将使用下一个可用编号，1.4.1 |
| 找到 | 它找到的过滤器和修饰器数量 |
| 新增 / 移除 | 自当前版本以来出现或消失的过滤器和修饰器。**移除**的过滤器和修饰器会使使用它们的流程失败：请先更改这些流程 |
| 参数更改 | 添加了参数（`+name`）、移除了参数（`-name`）或默认值更改（`min_words 50 → 40`） |
| 代码更改 | 过滤器和修饰器的代码发生了变化：其结果可能不同，因此不会重用缓存结果 |
| 无法在工作节点上运行 | 需要 Ray 工作节点上没有的库的类（例如 `TokenCountFilter` 需要 `transformers`）。它们被导入，但使用它们的步骤会失败，提示 *cannot run on this worker … It needs: …* |
| 忽略 | 导入未包含的 Curator 文件及其原因 |

**导入 Curator 代码时 IDCP 所做的操作**（所有操作都是通过读取代码完成的，而不是在服务器上运行）：

- 它会提取 `nemo_curator/stages/text/filters`、`modifiers` 和 `utils`。它会忽略 Curator 自己的管道包装器（`score_filter.py`、`modifier.py`：`curator_text_filter` 和 `curator_text_modify` 在 IDCP 中完成其工作），需要 Curator 其他部分的模块（其 GPU 和管道引擎），以及没有过滤器或修饰器使用的模块。
- 它会重写 Curator 的导入，使代码在算子包内运行，并将 Curator 的日志库（loguru）替换为 Python 标准库。
- 它会检查过滤器是否仍然按照算子期望的方式工作（`score_document`、`keep_document`、`modify_document`）。如果 NVIDIA 改变了这些功能，导入将被拒绝并提示信息：此时 IDCP 本身需要更新。
- 它会将过滤器和修饰器列表写入算子的描述中，并记录自上次导入以来的变化日志。

**拒绝导入的情况：** 一个不是 Curator 源 zip 文件的 zip 包；一个**比当前导入版本更旧**的发布版本（勾选 **允许导入旧版本** 可以添加它，但它不会成为最新版本）；与当前版本代码相同的发布版本（*无内容可导入*）。

**导入之后**，使用未指定版本算子的流程在下次运行时会使用新版本，步骤也会重新计算（算子版本是缓存键的一部分）。若要保持使用某个版本，请在步骤中指定它（`curator_text_filter@1.4.0`）。若要回退到旧版本，请指定旧版本或在算子页面上**撤回**新版本。

**仅导入文本过滤器和修饰器**。Curator 的其他阶段（分类器、模糊和语义去重、图像、视频和音频）需要 GPU 工作节点和 Curator 自己的管道引擎，而 IDCP 目前尚未具备这些功能。导入代码所需的库（regex、ftfy、fastText、BeautifulSoup、comment_parser、sentencepiece）已安装在 Ray 镜像中。

## GPU 模型算子：text_embed、text_classify、semantic_dedup

一个官方包 `text_models`（版本 1.0.2），包含三个可在 **GPU 工作节点上运行** 的算子。它们读取和写入表格，与其他表格算子一样（支持任何输入格式；默认输出为 `parquet`，可保持向量紧凑），每行处理一个文本字段，且不特定于任何语言或文本类型：它们的行为取决于你提供的模型。

| 算子 | 形状 | 为每行添加的内容 | 典型用途 |
|---|---|---|---|
| `text_embed` | map | 文本的向量（`embedding`） | 语义去重、搜索、聚类、向量存储（`datasource_write`） |
| `text_classify` | map | 标签和分数（`label`，`score`） | 质量评分、主题或安全分类、任何 Hugging Face 分类器 |
| `semantic_dedup` | aggregate | （删除行或标记行） | 删除运行中所有文件的近似重复项 |

**它们需要：**

- **带有 GPU 镜像的 GPU 工作节点**（`idcp-ray-gpu-ocrfix:1.3.1`，一个镜像用于头节点和工作节点，适用于所有 GPU 流程）：它包含 PyTorch（CUDA 12.8）和 sentence-transformers，因此在运行开始时无需安装任何内容。机器需要 NVIDIA 驱动程序 580 或更高版本。在 CPU 镜像 `idcp-ray` 中，包的 *Requirements*（`torch`、`sentence-transformers`）将从包服务器安装，该服务器需要工作节点能够访问。请参阅 [在 Ray 上运行](/docs/running-on-ray)，*GPU 工作节点*。
- **存储在 IDCP 存储中的模型**。`model` 是存储中的一个文件夹，默认为 `idfp://cold/models/<name>`：该文件夹与 Hugging Face 的结构相同（`config.json`、权重文件 `*.safetensors`、分词器文件）。每个工作节点机器会在首次需要该步骤时将文件夹**复制一次**到其模型缓存中；后续步骤和运行将使用该复制内容，直到存储中的文件发生变化。因此，工作节点无需联网。通过 **存储 → 冷存储 → 模型 → 上传文件夹** 上传模型；发布版本的模型（不在镜像中，也不在工具包中）位于工具包旁边的 `models/` 文件夹中。模型名称如 `sentence-transformers/all-MiniLM-L6-v2` 也适用，只要工作节点能够访问 Hugging Face。
- **每个任务 1 个 GPU**（其默认 `resources`），以及对于两个 map 算子策略 **`ray_actors`**：每个 actor 会将模型加载到其 GPU 上并保留用于每个批次。**副本数** = 一次应同时工作的 GPU 数量；**批次大小** 为 1（每个调用一个文件；算子本身会将文件的行以 `batch_size` 的批次发送到 GPU）。

**模型的位置。** 一个模型有两个位置：其在 IDCP 存储中的文件夹（你上传的，以及 `model` 参数命名的）和每个工作节点上的一个副本（由算子创建；你无需管理）。

| 算子 | `model`（默认） | 模型 | 大小 |
|---|---|---|---|
| `text_embed` | `idfp://cold/models/all-MiniLM-L6-v2` | sentence-transformers all-MiniLM-L6-v2：384 维向量，文本最多 256 个 token | 92 MB |
| `text_classify` | `idfp://cold/models/fineweb-edu-classifier` | HuggingFaceFW fineweb-edu-classifier：每段文本的教育价值评分 0 到 5 | 439 MB |
| `semantic_dedup` | *(无：它比较由 `text_embed` 生成的向量)* | | |
| `topic_classify` | `idfp://cold/models/topic-classifier-nourl` | WebOrganizer TopicClassifier-NoURL：每段网络文本对应 24 个主题之一（gte-base 骨干） | 550 MB |

- `idfp://cold/models/fineweb-edu-classifier` 是一个 **IDCP 存储地址**，不是 Ray 机器上的路径：后端 `cold`（存储页面），文件夹 `models/fineweb-edu-classifier`。你可以在 **存储 → cold → 文件夹 → models** 中看到这些文件。
- **工作节点上的副本** 存放在 Ray 容器的 `/home/ray/.cache/idfp/models/cold__models__fineweb-edu-classifier-<code>`（`<code>` 在存储中的文件变化时会改变；旧版本会被删除）。它在该机器上的某个步骤首次需要该模型时创建，并且步骤的日志会说明这一点。当容器被重新创建时，该副本会被删除，并在下一次运行时重新复制；若要保留它，可以挂载一个文件夹到该位置（在 `docker run` 中使用 `-v ~/idcp-models:/home/ray/.cache/idfp/models`），或通过环境变量 `IDFP_MODEL_CACHE` 指定另一个位置。一个 Ray 镜像也可能在 `/opt/idcp-models/cold__models__fineweb-edu-classifier/` 内部包含该模型：该副本会被使用，且无需复制，只要该镜像中的文件与存储中的模型文件相同（另一个文件夹：`IDFP_MODELS_BUILT_IN`）。一个发布版本的镜像中不包含任何模型。
- **另一个模型：** 上传其文件夹（例如到 `cold:/models/<name>`），并在步骤的 `model` 中使用 `idfp://cold/models/<name>`。在工作节点上的路径（`/data/models/<name>`）会直接使用，因此必须在每个工作节点上都存在。

`device` 在所有地方都是 `auto`：由 Ray 分配给该步骤的 GPU，或在该步骤未预留 GPU 时使用 CPU（在 CPU 集群上进行小规模测试时较慢，但可以接受：将 *每个任务的 GPU 数量* 设置为 0）。

### text_embed: 每行一个向量

| 参数 | 默认值 | 含义 |
|---|---|---|
| `field` | `text` | 文本字段（嵌套字段的点分路径；非文本值以 JSON 形式嵌入） |
| `model` | `idfp://cold/models/all-MiniLM-L6-v2` | 一个 **sentence-transformers** 模型文件夹 |
| `output_field` | `embedding` | 存储向量的字段，是一个数字列表（all-MiniLM-L6-v2 为 384） |
| `normalize` | `true` | 向量长度为 1：两行的余弦相似度等于它们的点积（向量存储和 `semantic_dedup` 所需） |
| `batch_size` | `64` | 每个 GPU 调用的文本数量；当 GPU 内存不足时降低该值 |
| `device` | `auto` | `auto`、`cuda`（无 GPU 会失败）或 `cpu` |
| `format` | `parquet` | 输出格式 |

该操作会获取字段 `rows`、`dim`（向量长度）和 `device`。模型会将长文本截断到其自身的限制（all-MiniLM-L6-v2 为 256 个 token）：对于长文档，请先进行分割（`curator_text_split`）再进行嵌入。

### text_classify: 每行一个标签和一个分数

| 参数 | 默认值 | 含义 |
|---|---|---|
| `field` | `text` | 文本字段 |
| `model` | `idfp://cold/models/fineweb-edu-classifier` | 一个 Hugging Face **序列分类** 模型文件夹 |
| `label_field` | `label` | 获取最可能的类别名称（模型的 `id2label`）；对于只有一个输出的模型（如 fineweb-edu-classifier：0 到 5），获取该分数四舍五入后的整数 |
| `score_field` | `score` | 获取该类别的概率；对于只有一个输出的模型，获取其值 |
| `scores_field` | *(空)* | 如果设置，获取每个类别的概率，格式为 `{label: probability}`（不适用于只有一个输出的模型） |
| `max_length` | `512` | 更长的文本将被截断为该数量的 token |
| `batch_size` | `32` | 每个 GPU 调用的文本数量 |
| `device` | `auto` | 同上；在 GPU 上模型以半精度（float16）运行 |
| `format` | `parquet` | 输出格式 |

在后续步骤中使用该分数：`filter_records` 中使用 `where: score >= 3`，或在步骤条件中使用，或在检查中使用。

### semantic_dedup: 近似重复项输出

比较**所有**项（来自`text_embed`）的所有行的向量，并按顺序处理行（按项键顺序，然后按行顺序）：如果一行与**之前保留**的一行的余弦相似度达到`threshold`，则视为重复项。因此，每个近似重复项组中，只有第一行会被保留。

| 参数 | 默认值 | 含义 |
|---|---|---|
| `field` | `embedding` | 向量字段 |
| `threshold` | `0.95` | 相似度达到此值时，两行被视为重复项。0.95–0.99：重新发布或轻微编辑的副本；0.85–0.9：也可能是改写（建议先查看示例，使用`action: mark`）；1.0：仅相同向量 |
| `action` | `drop` | `drop`：删除重复项，或`mark`：保留所有行，并添加以下两个字段 |
| `duplicate_field` | `duplicate` | `mark`：重复行的字段值为`true` |
| `similarity_field` | `similarity` | `mark`：与之前保留行的最高相似度（为空：不写入） |
| `drop_vectors` | `false` | 输出时排除向量字段（当后续不需要时，可减小文件大小） |
| `block_rows` | `4096` | 一次比较的行数；当GPU内存不足时，降低此值 |
| `device` | `auto` | 如上所述 |
| `format` | `parquet` | 输出格式 |

结果是一个包含`input_rows`、`rows`（保留的行）、`duplicates`和`without_vector`（无向量的行：始终保留）字段的表。无向量的行永远不会被视为重复项。

扩展性说明：切片仅收集行；比较是**一个任务**，该任务将所有向量保留在内存中（100万行 × 384个数字 = 1.5GB），并在GPU上分块比较每块行与之前的所有行。100万行在单个GPU上需要几分钟，CPU则要慢得多。超过数百万行时，建议先按组进行去重（在步骤中使用`group_by`，例如按来源或月份），或在使用精确去重（`curator_text_exact_dedup`）之前进行近似去重。

### topic_tasks 和 topic_classify：Ray 上的 topic_classify 程序

*包 `topic_classify`（版本 2.0.0），两个官方算子。* 为新用户提供介绍，包含示例流程、速度和故障排除，页面为 [Topic classify](/docs/topic-classify)。为一组 Parquet（或 JSON Lines）文件的每一行分配 **主题**：从模型 WebOrganizer/TopicClassifier-NoURL 中获取 24 个主题（Adult、Art & Design、Software Dev. 等等、Travel）中最可能的两个及其概率。

**topic_classify 程序是什么。** 一个独立程序，用于在多个 GPU 上对数 TB 的网页文本进行分类。它包含两个部分：`make_tasks.py` 将输入文件分割成 **任务**（连续的整行组，每个约 10 万行），并将它们放入 Redis 队列；每个 GPU 一个 **GPU 工作进程** 从队列中获取任务，读取文本，通过多个 CPU 进程进行分词，运行模型并为每个任务写入一个 Parquet 结果文件。

**IDCP 如何运行它。** 该包 **就是** 该程序，作为两个算子。其数据处理使用的是程序本身的代码，未做更改：如何将文件分割成任务、分词进程、批次、使用 xformers 的模型以及输出文件。因此，一个流程会生成 **与程序相同的结果文件**。只有三件事不同：

| | 程序 | 在 IDCP 中 |
|---|---|---|
| 任务来源 | Redis（或任务列表文件），由 `make_tasks.py` 填充 | `topic_tasks` 的项；每个 GPU 代理从运行中获取其项，并将其传递给其分词进程 |
| 文件存储位置 | 共享文件夹（`--data-root`、`--output`） | IDCP 存储：输入文件夹和步骤的输出文件夹 |
| 哪些任务会重新运行 | 已存在的输出会被跳过 | 运行的缓存（未更改的任务不会再次分类）；重试和进度由运行管理 |

```
topic_tasks (source, CPU)            topic_classify (map, one Ray actor per GPU)
 lists the files, reads footers  ─▶   tokenizer processes ─▶ GPU loop ─▶ writer ─▶ one Parquet file per task
 one item per task                    (CPU)                   (model)
```

#### 它读取的内容

- **Parquet 文件**位于 `backend`/`prefix`（以及每个子文件夹）下，由 `include` 和 `exclude` 选择。JSON Lines 文件也适用（`include: ["**/*.jsonl"]`；也支持 `.json`，每个文件必须包含一行一个对象，以及压缩的 `.jsonl.gz` 和 `.json.gz`；`.jsonl.zst` 需要工作节点上安装 `zstandard` 库）：这样的文件是一个任务，因为它无法从中间读取。
- 一个**文本列**，`text_col`（默认 `text`），用于存储文本；空值或 null 值被视为空文本。
- 可选的其他列用于复制到结果中，`keep_cols`（默认 `id`）；文件中没有的列会被忽略。

仅读取文本列和保留的列；文件的其他列永远不会被加载。

#### topic_tasks：任务

| 参数 | 默认值 | 含义 |
|---|---|---|
| `backend` | `cold` | 存储后端 |
| `prefix` | *(空)* | 后端中的文件夹；其子文件夹也会被列出 |
| `include` | `["**/*.parquet"]` | 相对于 `prefix` 的文件 glob 模式（`**` 表示任意深度）；对于 JSON Lines 文件：`**/*.jsonl` |
| `exclude` | `[]` | 要排除的文件 glob 模式 |
| `target_rows` | `100000` | 每个任务的行数。一个任务由完整的行组组成：它会在达到 `target_rows` 或更多行的第一个行组处结束，因此任务可能稍大一些，但永远不会小于一个行组。文件的最后一个任务将包含剩余的内容 |
| `threads` | `32` | 同时读取文件脚注的文件数 |

仅读取每个 Parquet 文件的**脚注**：每个行组的行数。不复制任何内容。每个任务成为一项：

- **键**：文件在 `prefix` 下的路径（不带扩展名），然后是行组：`part-00000/rg00000-00002` 是 `part-00000.parquet` 文件的行组 0 和 1（结束数字不包含）。JSON Lines 文件 `docs/a.jsonl` 的键为 `docs/a`。
- **字段 `rows`**：任务的行数（JSON Lines 文件为 `-1`：在列出时不会计数）。
- **元数据 `task`**：文件、行组以及任务在文件中的起始行位置。
- **指纹**：由文件指纹、任务和 `target_rows` 生成。当文件和 `target_rows` 不变时，其任务保持相同的指纹，因此第二次运行可以重用其结果。更改 `target_rows` 会生成新的任务，并重新分类所有内容。

该步骤的日志会说明从多少文件中生成了多少任务。

#### topic_classify: 主题分类

参数是程序的命令行选项，包含默认值：

| 参数 | 默认值 | 含义 |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | IDCP 存储中的模型文件夹（见下文 *模型* 部分）；在工作节点上使用的是原始文件夹路径 |
| `text_col` | `text` | 文本列 |
| `keep_cols` | `id` | 复制到结果中的列，以逗号分隔的文本形式（`id,url`）；文件中没有的列会被忽略 |
| `max_len` | `512` | 模型读取的每个文本的标记数（前几个；模型最多可处理 8192 个）。**最大的速度调节器**；使用较小的值时，长文本将由较短的开头进行判断 |
| `chars_per_token` | `10` | 在分词之前，每个文本会被截断为 `max_len × chars_per_token` 个字符（默认为 5,120 个字符），因此那些无论如何都会被截断的文本永远不会被分词 |
| `token_budget` | `131072` | 每个 GPU 批次的标记数（包含填充），如果 GPU 内存不足，可以降低此值 |
| `max_bs` | `4096` | 每个 GPU 批次最多处理的文本数 |
| `pool_size` | `16384` | 一起进行分词并按长度排序的文本数，这样每个批次中的文本长度大致相同，减少填充的浪费 |
| `tok_workers` | `6` | 每个 GPU 的分词进程数 |
| `tok_threads` | `2` | 每个分词进程的线程数 |
| `prefetch` | `64` | 最多等待 GPU 的批次数（用于分词批次的内存） |
| `save_probs` | `false` | 也存储所有 24 个概率值，保存在 `probs` 列中 |
| `no_mem_eff` | `false` | 即使有 xformers 也关闭其无填充功能（速度更慢） |
| `attn_budget` | `1073741824` | 仅在没有 xformers 时：批次还受到文本数 × 长度 × 长度 ≤ 该值的限制 |
| `compile` | `false` | 使用 `torch.compile` 编译模型（支持动态形状） |
| `log_every` | `30` | 步骤日志中吞吐量行之间的秒数 |
| `verbose` | `false` | 每个任务（行、批次、秒）输出一行日志 |

在一个 actor（一个 GPU）内部：

1. 每个 `tok_workers` **分词进程** 一次处理一个完整的任务：读取其行组的文本列，将每个文本截断为 `max_len × chars_per_token` 个字符，每次分词 `pool_size` 个文本，按长度排序并截断 **批次**，每个批次最多包含 `token_budget` 个标记和 `max_bs` 个文本。
2. **GPU 循环** 使用 bfloat16 运行模型并启用 **xformers 无填充**（填充标记不消耗计算资源），并在下一个批次运行时将结果复制回内存。
3. **写入器** 将每个任务的结果合并，写入一个 Parquet 文件并存储在步骤的文件夹中。

#### 它写的内容

每个任务一个 Parquet 文件（zstd 压缩），不包含文本，与程序写入的完全一致：

| 列 | 类型 | |
|---|---|---|
| *`keep_cols` 列* | 与源数据相同 | 默认为 `id` |
| `row_idx` | int64 | 该行在**源文件**中的行号（从 0 开始）：通过 (文件, `row_idx`) 进行关联 |
| `topic_id`, `topic` | int8, text | 最可能的主题：其编号和名称 |
| `topic_prob` | float32 | 其概率 |
| `topic2_id`, `topic2_prob` | int8, float32 | 第二可能的主题 |
| `probs` | 24 × float32 | 仅在 `save_probs` 时存在 |

行的顺序与任务的顺序一致：结果文件的第 `n` 行对应源文件的 `row_idx` 行。文件路径为 `<file>/rgAAAAA-BBBBB.parquet`（任务的键加上 `.parquet`），位于步骤的文件夹中：如果有输出文件夹（**输出**标签页），则路径为 `<backend>:<path>/<run id>/<file>/rg00000-00002.parquet`，运行结束后保留；如果没有输出文件夹，则保存在运行的工作目录中。JSON Lines 任务生成的文件为 `<file>.parquet`。每个结果项包含字段 `rows`。

#### 模型

`model` 指定 IDCP 存储中的一个文件夹，默认为 `idfp://cold/models/topic-classifier-nourl`（后端 `cold`，文件夹 `models/topic-classifier-nourl`；您可以在 **存储 → cold → 文件夹 → models** 下看到它）。该文件夹必须包含 Hugging Face 格式下的模型文件：`config.json`、权重文件、分词器文件（`tokenizer_config.json` 等）以及模型自身的代码（`modeling.py`、`configuration.py`）。发布版本中的模型位于其 `models/topic-classifier-nourl` 文件夹中；请使用 **存储 → cold → models → 上传文件夹** 来上传它。模型及其代码始终从该文件夹加载，而不是从互联网上获取，因此工作节点不需要联网。

每个 GPU 机器在以下顺序中查找模型：

1. **内置到 Ray 镜像中的模型副本**，位于 `/opt/idcp-models/cold__models__topic-classifier-nourl/`（另一个文件夹：环境变量 `IDFP_MODELS_BUILT_IN`）。当该文件夹包含与存储中相同的文件时，或者存储中的文件夹为空或缺失时，会使用该内置副本，且不会进行复制。
2. **机器的模型缓存**，`~/.cache/idfp/models/cold__models__topic-classifier-nourl-<code>`（在 Ray 容器中为 `/home/ray/.cache/idfp/models/…`；另一个位置：`IDFP_MODEL_CACHE`）。一台机器上第一个需要该模型的 actor 会将文件夹复制到该缓存位置（日志中会说明）；该机器上的其他 actor 会等待并使用相同的副本。`<code>` 在存储中的文件发生变化时会改变：下一次运行会复制新文件并删除旧副本。

如果存储中没有文件且也没有内置副本，该步骤会失败并提示 *model …: no files there*。

#### GPU、CPU和批次大小

- **需要GPU。** 算子始终在Ray分配给actor的GPU上运行模型，没有CPU模式，也没有`device`参数。
- **策略 `ray_actors`**：每个actor启动其分词进程并加载模型一次，然后依次处理任务。**副本数** = 一次同时工作的GPU数量（每个GPU一个actor）。
- **资源**（算子的默认值）：`num_gpus: 1, num_cpus: 16`。CPU用于分词进程：`tok_workers × tok_threads` = 默认12个线程，加上actor自身的线程。如果你更改了`tok_workers`或`tok_threads`，请相应地更改`num_cpus`，以确保Ray不会在机器上分配超过其核心数的工作量。
- **批次大小**（步骤，**执行**标签页） = 每个actor每次获取的任务数量。它们进入actor的队列并一起处理，因此GPU在任务之间保持忙碌。只有当批次中的所有任务都被写入后，actor才会获取新的任务。每个分词进程一次只处理一个任务，因此当批次大小小于`tok_workers`时，一些分词进程会等待：例如，在4个（如示例中所示）和6个分词进程的情况下，有两个进程无事可做。批次大小至少为`tok_workers`可以确保所有分词进程都忙碌。
- **工作者内存**：每个忙碌的分词进程会保留其任务的文本（最多约`target_rows`个文本），加上最多`prefetch`个等待GPU的分词批次。如果工作者内存不足，请降低`target_rows`、`tok_workers`或`prefetch`。
- **GPU内存**：一个批次最多为`token_budget`个token；如果GPU内存不足，请降低它（或`max_bs`）。

每隔`log_every`秒（默认30秒），步骤的日志会显示程序的吞吐量信息：`docs/s`、`tok/s`、`total_docs`、`tasks`、`pad_eff`（实际token数 / 带填充的token数）、`prefetch`（等待的批次数）和`gpu_busy`（接近1表示分词进程跟得上；明显低于1表示GPU在等待它们：可以增加`tok_workers`、增大批次大小或减小`max_len`）。

#### 如何配置运行

1. **统计任务数量。** 关于总行数 ÷ `target_rows`，按文件计算：每个有行数的文件至少产生一个任务，且任务不会小于一个行组。例如：40 个包含 1,000,000 行的文件，每个文件的行组为 100,000 行，会产生 400 个任务；如果这些文件以每个文件一个行组的方式写入，则会产生 40 个任务，每个任务包含 1,000,000 行（较小的任务需要较小的行组；参见 `split_parquet`）。
2. **选择 GPU。** 复制品 = 集群中空闲的 GPU 数量（如果空闲的 GPU 较少，则启动的复制品也较少）。应该确保任务数量明显多于复制品 × 批量大小，这样在最后不会有 GPU 等待，而另一个 GPU 正在处理一个大的最后一批数据。
3. **选择批量大小**：至少为 `tok_workers`（6），如上所述。
4. **先尝试一个小规模运行。** 将 `prefix`（或 `include`）指向一个或两个文件，并查看日志中的 `docs/s` 和 `gpu_busy`。总行数 ÷ (`docs/s` × GPU 数量) 可以大致估算完整运行的时间。

#### 不包含文本列的文件

`topic_tasks` 仅读取文件尾部信息，不会查看列，因此缺少列 `text_col` 的文件会像其他文件一样生成任务。当 `topic_classify` 处理此类任务时，分词器进程会因 *KeyError: text column 'text' not in [...]*（未找到的列）而停止，该任务的项会失败；其他任务继续执行并被写入。重试也会以相同方式失败。对于 JSON Lines 文件，如果没有任何行包含该字段，或文本列存储的是数字而非文本，或 `include` 匹配的文件既不是 Parquet 也不是 JSON Lines（会被当作 JSON Lines 处理），任务也会失败（并显示另一条消息）。

为了避免这种情况：

- **选择包含文本列的文件**：在 `topic_tasks` 上使用 `include` 和 `exclude`，确保只列出包含文本列的文件（例如 `include: ["web/**/*.parquet"]`，`exclude: ["**/stats/**"]`）。
- **命名列**：将 `text_col` 设置为文件实际拥有的列名（如 `content`、`body` 等）。
- **不同列名的文件** 需要不同的步骤：使用两个 `topic_tasks` 步骤，每个步骤使用不同的 `include`，每个步骤后跟随其自己的 `topic_classify`，并设置其自己的 `text_col`。
- **先检查**：在相同文件夹中使用 `list_files` → `file_info`，查看每个 Parquet 文件的 `table.schema`（仅从文件尾部读取）中的列信息。

#### 示例：example-topic-classify

流程 **`example-topic-classify`**（位于 **流程** 下）会对 `cold:/nemotron` 下的每个 Parquet 文件进行分类，并统计每个主题的文档数量。它需要使用带有 GPU 镜像和位于 `cold:/models/topic-classifier-nourl` 中模型的 GPU Ray 工作节点。

```
tasks       topic_tasks        cold:/nemotron, tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (ray_actors, 4 replicas), 4 tasks per call; output folder cold:tables/topics
   │
per_topic   aggregate_records  documents and average probability per topic
```

```yaml
params:
  backend: cold
  prefix: nemotron
  target_rows: 100000
  out_backend: cold
  out_folder: tables/topics
steps:
  tasks:
    operator: topic_tasks
    params:
      backend: ${params.backend}
      prefix: ${params.prefix}
      target_rows: ${params.target_rows}
      exclude: ["**/Nemotron-Code-Metadata/**"]   # no text column there
  topics:
    operator: topic_classify
    inputs: [tasks]
    strategy: ray_actors
    replicas: 4                       # one actor per GPU
    batch_size: 4                     # tasks per call
    resources: {num_gpus: 1, num_cpus: 16}
    params: {max_len: 512, keep_cols: id}
    output:
      backend: ${params.out_backend}
      path: ${params.out_folder}
  per_topic:
    operator: aggregate_records
    inputs: [topics]
    params:
      by: [topic]
      metrics: {docs: count, avg_prob: "avg:topic_prob"}
```

1. **`tasks`** 列出 `cold:/nemotron` 下的每一个 `*.parquet` 文件，并为每个任务生成一个条目。其运行参数是流程的参数：预设 *benchmark: 12 files in cold:/nemotron-bench* 设置 `prefix: nemotron-bench` 和 `out_folder: tables/topics-bench`。
2. **`topics`** 启动 4 个 actor，每个 GPU 一个。每个 actor 在每台机器上复制一次模型（或使用镜像中的复制），启动 6 个 tokenizer 进程，并每次处理 4 个任务。每个任务生成 `cold:tables/topics/<run id>/<file>/rgAAAAA-BBBBB.parquet`，其中包含 `id`、`row_idx`、`topic_id`、`topic`、`topic_prob`、`topic2_id` 和 `topic2_prob`。
3. **`per_topic`** 读取所有结果文件，并为每个主题写入一行：`docs`（文档数量）和 `avg_prob`（平均 `topic_prob`）。

要将主题与文本放在一起，可以通过 `row_idx` 将结果文件与其源文件进行连接：源文件的行 `row_idx`（从 0 开始计数）。使用 `keep_cols: id`，也可以通过 `id` 进行连接。

- **transformers 5:** 模型的代码是为 transformers 4 编写的。程序拒绝使用 transformers 5；该包会重新构建 transformers 5 加载时留空的少数模型表（旋转位置表和位置编号），与 transformers 4 构建的方式完全相同。
- **所需内容:** GPU 镜像 `idcp-ray-gpu-ocrfix:1.3.1`（它包含 PyTorch、transformers、tokenizers 和 xformers：运行开始时不会安装任何内容）。没有 xformers 时，该步骤仍然可以运行，但速度要慢得多；其日志会发出警告 *xformers unpadding disabled*。

### 示例流程：example-gpu-text-models

```
list_files ─▶ text_classify ─▶ text_embed ─▶ semantic_dedup ─▶ filter_records
 (Nemotron     score: edu_score   embed: 384     dedup: 0.95,       keep: edu_score >=
  Parquet)     ray_actors × 4     ray_actors × 4  drop_vectors       params.min_score
               1 GPU each         1 GPU each      1 GPU
```

```yaml
steps:
  web_text:
    operator: list_files
    params: {backend: cold, prefix: nemotron, include: ["Nemotron-Pretraining-Dataset-sample/Nemotron-CC-*/*.parquet"]}
  score:
    operator: text_classify
    inputs: [web_text]
    strategy: ray_actors
    replicas: 4                 # how many GPUs work at once (fewer start if the cluster has fewer free)
    batch_size: 1               # one Parquet file per call
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/fineweb-edu-classifier", label_field: edu_label, score_field: edu_score}
  embed:
    operator: text_embed
    inputs: [score]
    strategy: ray_actors
    replicas: 4
    batch_size: 1
    resources: {num_gpus: 1}
    params: {field: text, model: "idfp://cold/models/all-MiniLM-L6-v2"}
  dedup:
    operator: semantic_dedup
    inputs: [embed]
    params: {threshold: 0.95, drop_vectors: true}
  keep:
    operator: filter_records
    inputs: [dedup]
    params: {where: "edu_score >= ${params.min_score}"}
```

运行后应查看的内容：运行页面显示了`score`和`embed`每个项在哪个工作节点上运行；项字段显示`device: cuda`；`dedup`的字段`input_rows`和`duplicates`。仪表盘中的*Ray workers*会显示模型步骤运行时每个GPU的使用情况。

## 示例算子：pdf_tools 和 chunk_threshold

两个示例包随 IDCP 一起安装作为**自定义**算子（由管理员拥有，非官方）。它们展示了扫描 PDF 上的形状处理过程，并被示例流程 `pdf-ocr` 和 `example-chunk-threshold` 使用。可以复制并修改它们，或替换为真实的引擎。

```
list_files ─▶ pdf_text ─▶ md_chunker ─▶ chunk_score ─┬─▶ chunk_threshold (group_by: doc)
 (PDFs)        (map)        (split)        (map)       └─▶ fix_ocr (when: score < lookup.threshold) ─▶ merge_text ─▶ publish_files
```

### pdf_tools: pdf_text, md_chunker, chunk_score, fix_ocr

一个包，版本 1.0.1，四个算子：

| 算子 | 形状 | 读取 → 写入 | 参数 | 默认值 | 功能 |
|---|---|---|---|---|---|
| `pdf_text` | map | `file` → `.md` | `page_marker` | `true` | 将 PDF 的文本层转换为 Markdown，每页之间用空行分隔；使用 `page_marker` 时，每页以 `<!-- page N -->` 开始。保留 1 个 CPU |
| `md_chunker` | split | `text` → 子项 | `max_chars` | `600` | 在空行处切分文本，生成约 `max_chars` 字符的块；每个块是一个子项 `{"text": …}` |
| `chunk_score` | map | `json` → `.json` | | | 为每个块添加 `score`（0 到 1）；使用 `process_batch` 写入 |
| `fix_ocr` | map | `json` → `.json` | `dictionary` | 空（额外单词添加到内置的 12 个单词中） | 修正块文本中的典型 OCR 错误；添加 `corrected: true` 和 `changes`（更改的单词） |

它们检查和修正的内容：

- **`chunk_score`** 统计可疑单词：字母与数字混合（如 `c0ntract`）、超过 3 个字母没有元音、以及应为 `m` 的 `rn`（如 `payrnent`）；此外，单词在换行处被连字符打断。每个错误扣除 0.25 分，并分摊到块中：一个错误已经导致得分低于 0.75；干净的块得分为 1。
- **`fix_ocr`** 合并换行处被连字符打断的单词，合并双空格，将单词中的 `0`、`1`、`5`（也包含字母）转换为 `o`、`l`、`s`，并将 `rn` 转换为 `m`，当这能生成内置单词（如 `payment`、`amount`、`summary`、`terms`、`time`、`name`、`number`、`statement`、`assessment`、`company`、`documents`、`comment`）或 `dictionary` 中的额外单词时。

注意事项：

- `pdf_text` 仅读取文本层（使用 pypdf，是工作节点镜像的一部分）。如果是仅图像的扫描页，会返回空文本：请将 `process` 替换为 OCR 引擎，并为该步骤分配 GPU 和 `ray_actors` 策略（参见 [Running on Ray](/docs/running-on-ray)）。
- `md_chunker` 不会在段落内部进行切分：段落长度超过 `max_chars` 时，会生成一个长块。
- 每个块携带其文档的键作为字段 `doc`（以及其位置作为 `idx`），这是 `group_by: doc` 和 `merge_text` 使用的内容。
- `fix_ocr` 是一个简单的 LLM 校正器替代品：`0` → `o` 也会更改如 `A10B` 这样的代码。自版本 1.0.1 起，`dictionary` 列出添加到内置列表中的额外单词（默认为空）。

### chunk_threshold

A quality threshold from the chunk scores: the average of the top N scores. *(aggregate, reads `json`, writes `.json`)*

| Parameter | Default | Meaning |
|---|---|---|
| `field` | `score` | the field holding each chunk's score |
| `top_n` | `2` | how many of the best scores to average (0: all of them) |
| `factor` | `1.0` | multiply the average by this (e.g. 0.9: a little below the best chunks) |

With the step's **Group by** set to `doc`, it gives one threshold per document; without, one for all chunks. The output is `{"group": …, "threshold": 0.91, "top": [0.95, 0.87], "chunks": 14}` (`threshold` is `null` when no chunk has a score). The score is read from the item's fields, so no file is opened when the score is a field.

- **Example:** in `pdf-ocr`, the step `correct` (`fix_ocr`) runs only for chunks with `when: score < lookup.threshold`, where `lookup` points to this step: each chunk is compared with its own document's threshold.
- **Watch out:** it is a plain `process` aggregate (no slices): fine for thousands of chunks per group.

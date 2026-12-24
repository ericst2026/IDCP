# 备份与迁移
<!-- translation: source=dca271daf99e83f3 machine -->

**Admin → Backup & transfer** puts flows, operators, data sources, storage backends, docs, catalog datasets and check rules into **one file** and reads such a file back: to keep a backup, or to move content from one IDCP server to another (test to production, an old server to a new one).

## Export

1. Pick what to export, on the tabs **Flows**, **Operators**, **Data sources**, **Storage**, **Docs**, **Datasets**, **Check rules** (search, tick, or *all shown*). The tab titles count what you picked.
2. Options:
   - **Versions**: **every version** (default: the full history of each flow and operator, yanked operator versions included and marked) or **only the latest version**.
   - **Working copies** (on by default): also the unpublished working copies of flows and operators.
   - **Include what flows use** (on by default): the operators, data sources and storage backends the chosen flows use come along, so the flows work on the other server. So do the settings of the catalog datasets they read and write (description, owners, tags, freshness rule and **quality checks**: a dataset's checks of severity *error* decide whether runs fail, so they must travel with the flows). The **check rules** that the flows' checks and those datasets' checks name come along too.
   - **Include secrets** (off by default): passwords and keys of data sources and storage. Off, they are left out and must be entered on the other server; on, they are in the file **encrypted with this server's master key** (see *Stored secrets: the master key*): only a server with the same key can use them, so keep the key apart from the file.
3. **Export** downloads `idfp-export-<date>.zip`.

What the file holds:

| In the file | What |
|---|---|
| `manifest.json` | when, by whom, and a list of everything inside |
| `operators/<package>@<version>.zip` | every version of each operator package exactly as stored: same code, same version number. A package with several operators (`pdf_tools`, `curator_text`) goes once per version, whole |
| `operators/<name>.working.yaml` | an operator's working copy (when exported) |
| `flows/<name>.yaml` | description, run parameter presets, sensor, **every version** (number, message, author, date, steps, layout) and the **working copy** (schedules are exported switched off) |
| `datasources/<name>.yaml`, `storage/<name>.yaml` | their settings (secrets masked unless included) |
| `docs/<slug>.yaml` | title, position, group, draft, text |
| `datasets/<id>.yaml` | what people set on a catalog dataset: description, owners, tags, freshness rule, quality checks (only datasets that have something set) |
| `check-rules/<name>.yaml` | a check rule (Data quality → Check rules): kind, description, co-editors, official or not, and **every version** with its definition |

Run history, the versions of exported datasets and stored files are not in it (they are data, not definitions). Of the data catalog only what people set on datasets is in it: which flows use a dataset, its schema and its check results are found again by the runs on the other server. Users and Admin → Settings are not in it either. A docs page's **Group** is in the file too. Files from older exports have none: those pages land in **More**; set their Group there.

## 导入

1. 选择要导入的文件。
2. 决定已存在的内容将如何处理：

| 已存在 | 选项 |
|---|---|
| 名称相同的流程 | **相同历史版本**（两个版本的内容完全一致）：仅添加缺失的版本，每个版本有自己的编号。**不同历史版本**：文件的最新版本成为其**下一个版本**（默认），或保持原样 |
| 工作副本（流程或算子） | 保持原样（默认）或被导入的版本**替换** |
| 名称相同的数据库源、存储后端或文档页面 | 保持原样（默认）或被导入的版本**替换** |
| 目录中的数据集 | 保留此处设置的内容；仅缺失的部分（描述、所有者、标签、新鲜度规则、检查）会从文件中**补充**。此处没有活跃账户的所有者会被忽略 |
| 检查规则 | 缺失的版本会**添加**，每个版本有自己的编号；如果此处已有相同名称但**定义不同**的规则，会报告冲突且不导入该规则（版本不可变）。新规则属于导入的管理员，并保留其官方标记；其表达式会再次检查 |
| 算子版本 | 永远不会改变：**相同代码**会被跳过；**不同代码**但版本号相同会被报告且不导入（版本不可变；请在此处发布为新版本） |

3. **预览**会列出每个项目及其将如何处理：*添加*、*新版本*、*替换*、*补充*、*保持*、*相同*、*冲突*，并附带说明（例如：*密码/密钥未包含在文件中*）。此时尚未进行任何写入操作。
4. **导入**会按照存储 → 数据源 → 算子 → 检查规则 → 流程 → 文档 → 数据集的顺序执行，以确保流程能找到其使用的内容。结果表格会说明每个项目发生了什么变化。

注意事项：

- 导入**永远不会删除**任何内容。
- 导入的流程属于导入的管理员；其计划任务默认处于关闭状态。导入的算子保留其官方或自定义类型。
- 无法在此处发布的流程（例如需要服务器没有的数据源）会被添加为**工作副本**；说明中会注明原因。在编辑器中修复后，再发布。
- 未包含密钥的数据源和存储导入后，其密码和密钥为空：在 **数据源** / **存储** 下打开它们，输入密钥并**测试**。
- 每次导出和导入都会记录在审计日志中。
- 备份是导出所有内容：在每个标签页中勾选 *所有显示*，并如果文件存放在安全位置，勾选 *包含密钥*。**设置 → 备份** 会按照计划为您执行此操作（同时还会保留未被任何流程使用的数据集设置，而手动导出仅包含使用这些数据集的流程的设置）。

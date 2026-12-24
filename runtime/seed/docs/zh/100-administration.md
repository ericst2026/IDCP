# 管理
<!-- translation: source=53425b746c2b4136 machine -->

此页面是为管理员准备的：概览管理员页面，以及他们在这些页面之外所做的工作（官方算子、删除、文档、管理运行）。**管理员**侧边栏组仅对管理员可见，包含五个页面，每个页面在这些文档的单独页面中进行解释，顺序相同：

| 管理页面 | 用途 | 文档 |
|---|---|---|
| **用户** | 账户、角色、批准注册、密码 | [用户](/docs/users) |
| **设置** | 九个平台设置标签页：语言和时间、运行和存储、通知、账户、备份、清理、搜索、品牌、翻译 | [设置](/docs/settings) |
| **使用情况** | 平台的使用者及其使用量、哪些流程失败、哪些步骤运行缓慢 | [使用情况](/docs/usage) |
| **审计日志** | 谁做了什么，何时做的 | [审计日志](/docs/audit-log) |
| **备份与迁移** | 一个包含流程、算子、数据源、存储、文档、数据集和检查规则的文件：备份，或迁移到另一台服务器 | [备份与迁移](/docs/backup-and-transfer) |

设置平台本身（服务器、Ray 集群及其机器、离线安装）在 IDCP 的安装指南中（例如 `install/`，如 `install/ray-cluster.md`）。流程如何在该集群上运行是面向所有用户的：[在 Ray 上运行](/docs/running-on-ray)。

## 哪个页面对应哪个任务

| 你想 … | 前往 |
|---|---|
| 让某人进入系统、更改角色、重置密码 | [用户](/docs/users) |
| 更改语言、时区、日期格式 | [设置 → 通用](/docs/settings#general) |
| 限制运行、选择运行写入的位置、设置上传限制 | [设置 → 运行与存储](/docs/settings#runs-storage) |
| 被告知出现问题 | 使用内置的 **铃铛**；在 **设置 → 通知** 中也可以在聊天、Mattermost 或 PMIS 中收到通知 |
| 开启或关闭注册、允许用户使用 PMIS 或 Mattermost 账户登录 | [设置 → 账户](/docs/settings#accounts) |
| 确保数据不会丢失 | [设置 → 备份](/docs/settings#backups) |
| 定期释放存储空间 | [设置 → 清理](/docs/settings#cleanup) |
| 在 IDCP 上添加自己的 logo、名称和文字 | [设置 → 品牌与登录](/docs/settings#branding-sign-in) |
| 查看谁在使用平台、使用量、哪些流程失败、哪些步骤运行缓慢 | [使用情况](/docs/usage) |
| 查找是谁执行了某个操作 | [审计日志](/docs/audit-log) |
| 停止运行、查找卡住的运行 | **运行**（管理员操作，参见下方的 *管理运行*） |
| 将流程、算子、数据源、存储、文档复制到另一台服务器，或将其保存为文件 | [备份与迁移](/docs/backup-and-transfer) |

## 铃铛：IDCP 中的通知

**这是什么。** 在右上角，靠近你的名字旁边有一个铃铛图标。红色数字显示自你上次打开它以来有多少新通知。无需任何设置：它始终可用。

**你在这里会看到什么。**

| 谁 | 看到的内容 |
|---|---|
| 所有人 | 他们**自己的**运行失败或成功（他们启动的运行；由计划或传感器启动的运行仅通知管理员） |
| 一个数据集的所有者 | 该数据集的失败质量检查、模式更改和延迟数据（数据目录） |
| 在影响页面上被提及的人 | **通知他们**的消息 |
| 管理员 | **所有**事件：任何运行失败或成功、卡住的运行、存储服务宕机或恢复、账户请求、备份（成功或失败）、清理、调度器接管 |

**如何使用。** 点击铃铛图标：列表打开，按时间顺序显示，最新通知在最前面。新通知会被高亮显示；打开列表会将其标记为已读。点击通知可跳转到相关页面（运行、存储、用户）。红色圆点表示严重问题（运行失败、存储宕机、备份失败、质量检查失败）；琥珀色表示其他问题（例如卡住的运行）或账户请求；绿色表示成功；灰色表示其他情况。

**所有通知。** 铃铛图标仅列出最近的30条通知。**所有通知**在列表底部打开完整历史记录（也位于 `/notifications`）：可以搜索消息、按事件或时间筛选、排序并翻页，就像审计日志一样。

**警报声音。** 如果管理员上传了声音（设置 → 通知），IDCP 在新通知到达时会播放该声音。在浏览器中静音：**账户 → 首选项 → 警报声音**。浏览器只有在你点击页面上的某个位置后才会播放声音。

**你知道吗。** 通知会保留**90天**（管理员可以更改此设置），之后会自动删除。铃铛图标每30秒检查一次是否有新通知。如果管理员添加了Mattermost或PMIS目的地，你也会在这些地方收到通知。

## 运行管理

在 **运行** 页面上，管理员可以看到一个复选框列：

1. 勾选运行（或页面顶部的复选框以选择整个页面的所有运行）。
2. **暂停**：正在运行和排队的运行将停止接收新任务；正在进行的运行将继续执行完毕；在每个运行页面上点击 **恢复** 可以从暂停的位置继续执行。
3. **取消**：运行结束；已完成的项目保留（其结果被后续运行保留并重用）。

不适用的运行会被跳过（您不能暂停已完成的运行）。如果一个正在运行的运行在 *卡顿后* 时间内没有完成的项目，其状态旁边会出现一个琥珀色的 **卡顿** 标签，管理员会收到 `run.stuck` 通知；当运行再次移动时，该标签会自动消失。打开该运行：其图表会显示哪个步骤在等待。常见原因包括：没有 Ray 工作节点（仪表盘 → Ray 工作节点）、某个步骤在等待 GPU 但没有可用的工作节点、数据源未响应。暂停或取消运行，修复原因，然后重新运行（未更改的结果会被重用）。另请参阅 [运行](/docs/runs) 和 [在 Ray 上运行](/docs/running-on-ray)。

## 官方算子

每个新算子都是 **自定义** 的。当一个算子经过审核后，管理员可以在其页面上点击 **标记为官方**；从那时起，只有管理员可以发布其版本、将其撤回或更改该算子（**移除官方** 会撤销此操作）。标准库的算子是默认官方的。这两个操作都会记录在审计日志中（`operator.official`，`operator.unofficial`）。

## 平台包含的内容

该仓库在首次启动时安装了**种子**内容：标准算子（`runtime/seed/operators`）和这些文档（`runtime/seed/docs`）。之后，MongoDB 是主副本：在应用中编辑它们；重启和升级不会覆盖您的更改。

- 一个**没有人编辑过的**文档页面会跟随种子：升级会带来其改进的文本。一旦管理员编辑了它，它就是管理员的页面，升级不会影响它。管理员删除的页面不会再次安装。
- 一个来自升级的新标准算子版本只会被提供（在算子页面上有一个**安装**按钮）。

备份 MongoDB：它保存了算子、流程、运行、用户、设置和文档。

## 删除内容

| 内容 | 删除意味着 | 拒绝删除的情况 |
|---|---|---|
| 流程 | 隐藏，名称释放；运行和历史记录保留 | 从不（当其他流程依赖它时会发出警告） |
| 算子 | 从画板中隐藏，名称释放；过去的运行仍然有效 | 流程使用它 |
| 算子版本 | **撤回**：新运行拒绝使用它；使用“最新”版本的流程将回退（**恢复**使其重新可用） | 从不 |
| 导出数据集（在其数据集页面上的垃圾桶图标） | 隐藏及其版本；文件仍保留在其运行中。其所有者、生成流程的所有者和共同编辑者，或管理员可以删除它 | 流程导出、读取或由它启动 |
| 数据源 | 被删除 | 流程使用它 |
| 存储后端（存储页面上的垃圾桶图标） | 被删除（其文件仍保留在原处） | 它是*默认工作存储*、备份目标、流程的工作存储、流程的步骤读取或写入它，或它是唯一的后端 |
| 运行文件 | 文件被删除，历史记录保留 | 运行可能仍在写入，或它生成了导出数据集的最新版本 |
| 文档页面 | 隐藏；种子页面不会再次安装 | 从不 |
| 用户账户 | 不可能：**禁用**它 | — |

## Docs

Admins edit these pages: **Edit** (the pencil) on a page, **New page** in the list, the bin to delete. Pages are Markdown (headings, lists, tables, code blocks, links such as `[Runs](/docs/runs)`); the preview is shown next to the editor.

The fields of a page:

| Field | What it does |
|---|---|
| **Title** | The name in the list and at the top of the page. Required. |
| **Address** | The page's address: `/docs/<address>`. Empty: made from the title. Links from other pages use it, so change it with care. |
| **Group** | Where the page is listed in the Docs list: **Getting started**, **Data catalog**, **Data pipelines**, **Data quality**, **Data connections**, **Admin** or **More** (the groups of the main sidebar, in its order, with *Getting started* first and *More* last: pages that help but that not everyone needs). New pages start in **More**. |
| **Position** | The order inside the group: smaller numbers first. A new page gets the last position + 10. |
| **Draft (admins only)** | A draft page is seen only by admins: not in the list, the page or the search for anyone else. New pages start as drafts; **Publish page** on the page makes it visible to everyone. |

Every change is in the Audit log (`doc.create`, `doc.update`, `doc.delete`).

**Other languages.** English is the source of every page. A page can have a translation into each UI language, and people whose UI language it is see that translation. Pages without one are shown in English, with a note.

- **Translations** (the 文A button on a page) lists the UI languages and this page's translation into each one: *not translated*, *by the model, not checked*, *by the model, checked*, *by a person*, and *English changed since* when the English page was edited after the translation was made.
- **Translate** makes a translation with the model of [Settings → Translation](/docs/settings#translation) in a minute or two. The page is sent in parts; code blocks are never sent. Each part must come back with the same headings, `code`, link addresses and comments, or it is asked again. A part that fails twice stays in English, and the page says how many did.
- **Write** (or **Edit**, when there is a translation) opens the docs editor for that language: you write its **title** and its text yourself. With no translation yet, it starts from the English text, to replace part by part. Or: choose the language in **Account → Preferences**, open the page and click **Edit**, the pencil, which then edits the translation you see. Keep the headings in the same order: links to a section use the English heading's name in every language. A saved translation counts as *by a person*.
- **Mark checked** removes the *not checked* note from a model's translation that a person has read.
- **Translate all pages** translates, for one language, every page without a translation and every model translation whose English changed. A translation a person saved is never replaced there; when its English changes it is shown as *English changed since*, for someone to update.
- **Write files** (on a development server) saves a language's translations into the source as `runtime/seed/docs/<language>/<file>.md`, with the same file names as the English pages. Translations in those files ship with IDCP: on start, each server installs them as the pages' translations, unless a person changed that translation in the app. Group and order come from the English file, and the Docs groups use the screen's own words, so they are in every language.
- **Those files can be written by hand too**, in the source: `# Title` on the first line, then the page's text in Markdown, under the English file's name in the language's folder (`runtime/seed/docs/zh/104-audit-log.md`). The line `<!-- translation: source=… machine -->` that Write files puts under the title says which English the translation was made from and that the model made it: delete the word `machine` once a person has checked the file, and delete the whole line after you translate a newer English text yourself. A file without that line counts as written by a person for the English file next to it.

审计日志也进行了翻译（`doc.translation`，`doc.translation_delete`，`doc.translate`，`doc.translation_files`）。搜索功能也可以通过翻译后的文字找到页面。

**链接到某个章节。** 每个页面的标题同时也是地址：点击标题并点击其旁边的 **#** 即可获取该地址，例如 `/docs/operators-explained#text_embed-a-vector-per-row`（标题文字小写，空格用 `-` 替代）。只需标题的开头部分即可：`/docs/operators-explained#text_embed` 会打开以 `text_embed` 开头的第一个标题，因此即使标题变长，链接依然有效。请在页面中使用此类链接，并作为算子和流程的 **文档链接**（它们的文档按钮）。IDCP 随附的算子和流程会从 `runtime/seed/docs-links.yaml` 中获取其链接；如果有人更改或清除了链接，则保留原链接。如果你重命名了此类链接指向的标题，请同时更改链接。

## 运行多个 API 实例（调度器故障转移）

API 可以作为 **多个实例**（容器或机器）运行在负载均衡器后面，以获得更高的容量，并且当其中一个实例停止时，IDCP 仍能正常工作。请求可以发送到任意实例：所有数据都存储在 MongoDB 中。

**后台任务**（定时任务，*当此数据集获得新版本* 触发器，数据集的计划检查，重启丢失的运行驱动程序，自动备份和清理，卡住的运行检查，存储检查）由 **一个实例** 一次执行，该实例称为 *调度器*：

- 实例们共享 MongoDB 中的一个 **租约**。持有租约的实例执行后台任务，并每 10 秒续租一次。
- 如果该实例停止或挂起，其租约将在 **30 秒后** 过期，另一个实例会自动接管。管理员会收到通知（*scheduler.takeover*），并记录接管过程。一个正常关闭的实例会立即移交租约。
- 即使在接管过程中，也不会有重复启动的任务：每个定时任务触发、传感器触发、备份和清理操作在开始前都会在数据库中进行声明，且只有一个声明能成功。
- **仪表盘** 在存储部分显示调度器是否正在运行以及运行了多长时间（悬停可查看实例名称）。

要添加一个实例，请启动另一个具有与第一个实例 **相同设置** 的 API 容器：相同的 `IDFP_MONGO_URI`、`IDFP_JWT_SECRET`、`IDFP_WORKER_TOKEN` 和 `IDFP_SECRET_KEY`，并在其前面放置一个负载均衡器（例如 nginx）。请参阅安装指南，*可选：多个 API 实例*。

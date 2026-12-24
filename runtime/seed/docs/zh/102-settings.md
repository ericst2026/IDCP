# 设置
<!-- translation: source=595338c5a3c4d544 machine -->

**Admin → 设置** 有九个标签页：**通用**, **运行与存储**, **通知**, **账户**, **备份**, **清理**, **搜索**, **品牌与登录**, **翻译**。

**设置保存方式。**

- 在任意标签页上更改所需内容，然后点击 **保存设置**（右上角）。它会**一次性保存所有标签页**，因此您可以更改多个标签页后一次性保存。离开页面而不保存将丢失更改。
- 在按钮旁边会显示 *Saved 14:05:09.*。更改将在几秒钟内生效；无需重启。某些浏览器端的默认值（语言、表格搜索）会在其他人下次打开 IDCP 时生效。
- 如果输入的数字超出允许范围，会将其设置为最近的允许值（例如 *Stuck after* `2` 保存为 `5`），小数会四舍五入为整数。保存后请查看字段。空的数字字段或非数字字段将被拒绝：*"max_runs_per_user 必须是数字"*。
- 在标签页下方会显示最后更改设置的人以及时间。每次保存都会在审计日志中记录为 `settings.update`，并包含更改的组名。
- 设置存储在 MongoDB 中。它们**不在**导出或备份文件中：请注意您的选择，或备份数据库。

**所有设置概览**

| 标签页 | 设置 | 默认值 | 允许值 |
|---|---|---|---|
| 通用 | 默认语言 | 英语 | 英语、中文、法语、日语，以及在翻译中添加的语言 |
| 通用 | 时区 | `IDFP_TIMEZONE`，否则 `UTC` | `UTC-12` … `UTC+14` |
| 通用 | 日期和时间格式 | `2026.12.31.` / `2026.12.31 14:05:09` | 5 种格式 |
| 通用 | 表格搜索 | 60 分钟 | 0 – 10080 分钟（一周） |
| 通用 | 存储的密钥 | — | 只读 |
| 运行与存储 | 默认工作存储 | `warm`（或 `IDFP_RUN_ROOT_BACKEND`） | 任何存储后端 |
| 运行与存储 | 每人运行数 | 0（无限制） | 0 – 1000 |
| 运行与存储 | 超时后 | 30 分钟 | 5 – 1440 分钟 |
| 运行与存储 | 上传限制 | 2048 MB | 1 MB 及以上 |
| 运行与存储 | 存储检查 | 每 5 分钟 | 1 – 1440 分钟 |
| 运行与存储 | 使用情况统计 | 每 6 小时 | 1 – 168 小时 |
| 通知 | 保留通知 | 90 天 | 7 – 3650 天 |
| 通知 | 报警声音 / 播放对象 | 无声音 / 每个新通知 | MP3 最大 2 MB；全部、仅问题、从不 |
| 通知 | 目的地 | 无 | 可以有任意数量 |
| 账户 | 注册 | 开启（除非 `IDFP_ALLOW_REGISTRATION=0`） | 开启 / 关闭 |
| 账户 | 密码长度 | 8 个字符 | 6 – 64 |
| 账户 | 使用其他系统的账户登录 | 无 | PMIS 和 Mattermost 数据源，任意数量 |
| 备份 | 自动备份 | 关闭，`0 2 * * *`，`warm:/backups`，保留 7，无密钥 | 保留 1 – 365 |
| 清理 | 自动清理 | 关闭，`0 3 * * *`，超过 30 天，保留每个流程最新的 5 个 | 1 – 3650 天；0 – 1000 次运行 |
| 品牌与登录 | Logo、名称、登录文本 | 空（内置的） | 图片最大 256 KB |
| 翻译 | 添加的语言 | 无 | 最多 20；2 或 3 个字母的代码 |
| 翻译 | 翻译服务器 / 提示 | 无 / 内置提示 | 最多 20 个服务器；提示最大 8000 个字符 |
| 翻译 | 温度、一次请求次数、每次请求文本数、最长等待时间 | 0.2、4、40、300 秒 | 0 – 2、1 – 32、1 – 200、5 – 1800 秒 |

## 通用

三个组别：**语言和时间**、**功能**和**安全**。

**语言和时间**

**默认语言**

- **作用：** 对于未选择自己语言的用户，IDCP 的语言。每个人可以在 *账户 → 首选项 → 语言* 或登录页面上选择（参见 [概览](/docs/overview)）。
- **默认：** 英语。**选项：** 英语、中文、法语、日语，以及在 **翻译** 标签页中添加的任何语言。
- **更改后：** 从未选择语言的用户下次打开 IDCP 时会看到新语言。已选择语言的用户保持不变。
- **建议：** 选择团队大多数人阅读的语言。您自己写的名称和文本（流程、文档、品牌）不会被翻译。

**时区（UTC 偏移量）**

- **作用：** 每个计划都基于此偏移量从 UTC 时间运行：流程的 cron 计划、自动备份和自动清理。
- **默认：** `IDFP_TIMEZONE` 环境值（`UTC` 或偏移量如 `+09:00`）；如果没有设置，则为 `UTC`。
- **选项：** `UTC`、整小时的 `UTC-12` … `UTC+14`，以及带有分钟的偏移量，如 `UTC+5:30`、`UTC+5:45` 或 `UTC-3:30`。**使用此电脑的（UTC…）** 会采用您电脑当前的偏移量；仅在与保存的偏移量不同时显示。
- **更改后：** 在 **保存设置** 后，计划将在下一次运行时使用新的偏移量。流程的计划在其 cron 字段下显示偏移量，备份和清理标签页显示下一次运行。
- **建议：** 偏移量是 **固定的**：夏令时不会改变它。如果您的时钟在一年中向前或向后调整，应在同一天在此处更改，否则计划会提前或延迟一小时运行。旧版本安装可能仍保留时区名称：它会以今天的偏移量显示；选择一个偏移量并保存以替换它。
- 页面上显示的时间是每个人自己的电脑时间，而不是此偏移量。

**日期和时间格式**

- **作用：** 对于未选择自己格式的用户，IDCP 中日期和时间的写法（*账户 → 首选项 → 日期和时间格式*，其中 *平台默认* 遵循此设置）。
- **默认：** 日期为 `2026.12.31.`，日期和时间为 `2026.12.31 14:05:09`。
- **选项**（所有选项均使用 24 小时制）：

| 日期 | 日期和时间 |
|---|---|
| `2026.12.31.`（默认） | `2026.12.31 14:05:09` |
| `2026-12-31` | `2026-12-31 14:05:09` |
| `2026/12/31` | `2026/12/31 14:05:09` |
| `31/12/2026` | `31/12/2026 14:05:09` |
| `12/31/2026` | `12/31/2026 14:05:09` |

- **更改后：** 使用 *平台默认* 的用户在下一次页面加载时会看到新格式。格式仅影响日期的显示方式；存储的时间不会改变。
- **建议：** 如果您的团队习惯不同，避免使用日先月后或月先日后的格式：`31/12` 明确，但 `05/06` 不明确。年先格式不会被误解。

**表格搜索**

- **作用：** 主列表（运行、流程、算子、数据集、审计日志等）在您最后一次使用它们后，记住搜索、过滤器和您所在的页面多长时间。其他表格，如存储浏览器中文件夹的文件，每次都会从空搜索开始。排序和每页行数始终会被记住。
- **默认：** 60 分钟。**允许：** 0 到 10080 分钟（一周）；`0` = 表格立即忘记搜索。
- **每个人都可以在 *账户 → 首选项 → 记住表格搜索* 中覆盖此设置**（从不、15 分钟、1 小时、4 小时、1 天、1 周）。他们的选择会保存在浏览器中。
- **更改后：** 没有自己选择的用户下次打开 IDCP 时会看到新值。
- **建议：** 60 分钟适合大多数团队：您从一个运行返回时会看到相同的行，但第二天早上会重新开始。

**功能**

**数据目录**

- 数据目录对所有人**始终开启**：**数据目录**组（**搜索**，**数据集**，**血缘**）和**数据质量**组（**检查结果**，**检查规则**）在每个侧边栏中都存在。此处没有开关，且在 *账户 → 首选项* 中也没有。
- 数据集是从已发布的运行中收集的，因此当流程运行时，目录会自动填充（参见 [数据集](/docs/datasets) 和 [血缘](/docs/lineage)）。

**安全**

**存储的密钥**（只读）

- **它显示什么：** 密码、密钥和令牌是否以加密形式存储。*加密*（绿色）显示主密钥的 ID（8 位字符，例如 `master key id 3fa2b9c1`；密钥本身从不显示），或 *未加密*（琥珀色）当 `IDFP_SECRET_KEY` 未设置时。
- **受保护的内容：** 数据源和存储后端的密码、密钥和连接字符串，以及通知目标和账户源的令牌。
- **如何更改它：** 不在此处：主密钥存在于服务器的环境变量中。请参见下方 *存储的密钥：主密钥*。
- **建议：** 每个真实服务器都应该显示 *加密*。

## Runs & storage

Two groups: **Runs** and **Storage**.

**Runs**

**Default work storage**

- **What it does:** the storage backend where runs write their step outputs (`runs/<run id>/`), unless a flow chooses another in its Flow settings. See [Storage](/docs/storage).
- **Default:** `warm` (or the `IDFP_RUN_ROOT_BACKEND` environment value). **Choices:** every storage backend under **Storage** (a name that is not there is refused).
- **When you change it:** only **new** runs write to the new place. Old runs keep their files where they are, and their outputs still work (cache, downloads, cleanup). Flows with their own work storage are not affected.
- **Advice:** a fast, large backend that every Ray worker can reach. Do not delete the backend that is set here.

**Runs per person**

- **What it does:** how many runs one person may have **queued, running or pausing** at the same time. Test runs of a working copy count too. Paused runs do not count.
- **Default:** `0` = no limit. **Allowed:** 0 to 1000.
- **Who is limited:** everyone who starts runs, admins included. Runs started by schedules and sensors are never limited.
- **When the limit is reached:** a new run is refused with *you already have 3 run(s) going (the limit is 3): wait for one to finish*. Nothing is queued for later: the person starts it again when a run has finished.
- **When you change it:** the next run started is checked against the new number. Runs already going are not stopped.
- **Advice:** 3 to 5 on a shared cluster, so one person cannot fill it. Look at **Usage → Per person** to see who starts many runs.

**Stuck after**

- **What it does:** a **running** run with no finished item for this many minutes (counted from its last finished item, or from its start) is marked **stuck**: an amber badge on Runs and on the run's page, and a `run.stuck` notification to admins.
- **Default:** 30 minutes. **Allowed:** 5 to 1440 minutes (one day).
- **How it is checked:** every 2 minutes, so the mark comes between N and N + 2 minutes. The notification is sent once per stall. When the run finishes an item again, the mark goes away by itself. Queued runs are never marked.
- **When you change it:** the next check uses the new number. Runs already marked keep the mark until they move again.
- **Advice:** longer than your slowest single item. 30 minutes is a good start; 120 for big GPU steps. Too short gives false alarms; too long hides real hangs.

**Storage**

**Upload limit**

- **What it does:** the largest single file people may upload in **Storage → Browse**, and into file data sources on **Data sources**. A larger file is refused with *the file is larger than the upload limit (… MB, Admin → Settings)*.
- **Default:** 2048 MB (2 GB). **Allowed:** 1 MB and more. On S3 storage, a single file can be at most 5 GB.
- **When you change it:** the next upload is checked against the new limit. Files already uploaded stay.
- **Advice:** keep it no bigger than you really need. Bulk data is better loaded by a flow from a data source than uploaded by hand.

**存储检查**

两个数字：*每隔 N 分钟；使用情况每隔 M 小时*。

- **检查，每隔 N 分钟：** 每个存储后端都会被检查：是否可达，以及响应速度如何。延迟数据会记录在 Storage 的 24 小时图表中。当后端宕机或恢复时，管理员会收到 `storage.down` / `storage.up` 通知。**默认：** 每隔 5 分钟。**允许范围：** 1 到 1440 分钟。
- **使用情况，每隔 M 小时：** 每个后端使用的空间（文件和大小）会在后台被测量。**默认：** 每隔 6 小时。**允许范围：** 1 到 168 小时（一周）。
- **当你更改它时：** 下一次检查或测量会按照新的间隔执行。
- **建议：** 较短的检查间隔可以更快发现故障（例如 5 分钟，大约在 5 分钟内）。测量大型后端会读取每个文件名，这会耗费时间和资源：每隔 6 到 24 小时就足够了。

## 通知

**铃铛**是内置的，并且始终开启（见上文）。此标签设置铃铛保留通知的时间、警报声音以及通知的其他接收位置。

**内置：铃铛**

**保留通知 … 天数**

- **作用：** 超过此时间的通知会自动删除，对所有人（铃铛和 *所有通知*）都适用。
- **默认：** 90 天。**允许范围：** 7 到 3650 天。
- **当你更改它时：** 设置较短：保存后大约一分钟内删除旧通知；它们无法恢复。设置较长：已经删除的通知将保持删除状态。
- **建议：** 90 天可以覆盖大多数问题。如需长期记录谁做了什么，使用审计日志，它永远不会被删除。

**警报声音**

- **作用：** 当某人收到新通知时，在每个打开的 IDCP 页面播放声音。
- **默认：** 没有声音（浏览器保持静音）；*播放给：* 每个新通知。
- **上传 MP3…**（仅支持 MP3，最大 2 MB；**替换…** 当已有文件时），**▶ 播放**以试听，垃圾桶图标以删除。上传和删除立即生效，无需 **保存设置**（审计记录为 `settings.sound`）。
- **播放给：** *每个新通知*、*仅问题*（失败运行、卡住的运行、存储宕机、备份失败、检查失败、延迟数据集、更改的模式）或 *从不*。此选择在 **保存设置** 时保存。
- **每个人都可以在浏览器中静音：** *账户 → 首选项 → 警报声音*。
- **小贴士：** 页面每 30 秒检查一次，因此声音会在事件发生后最多 30 秒内响起，并且即使多个通知到达，也只会播放一次。浏览器只有在用户点击页面上的某个位置后才会播放声音。
- **建议：** 短声音（1 到 2 秒）。*仅问题* 对团队屏幕来说是最佳选择；*每个新通知* 很快就会变成噪音。

**可选：同时发送到其他地方**

在 **可选：同时发送到其他地方** 下，你可以添加任意数量的 **目的地**，有三种类型，每种类型都有自己的事件。可以自由混合使用：多个聊天频道、多个 Mattermost 服务器、多个 PMIS 站点。

| 类型 | 谁收到什么 | 需要 |
|---|---|---|
| **聊天频道（webhook）** | 每个事件在 **一个频道** 中发布一次，整个团队可见，使用英文 | 一个 webhook URL（Slack、Mattermost、Teams、任何 JSON 接收器） |
| **Mattermost 直接消息** | **每个人** 都会收到一个 **自己的** 通知，用他们的语言（如果没有选择语言，则使用平台的 *默认语言*） | Mattermost 地址和一个 bot token |
| **PMIS 铃铛** | **每个人** 的通知也会出现在他们的 **PMIS** 铃铛中，用他们的语言（或 *默认语言*）；点击打开 IDCP | PMIS 地址和一个 API token |

"每个人" 指的是 IDCP 铃铛中的相同人员：管理员会收到所有事件；启动运行的人会收到该运行的结果；数据集的所有者会收到该数据集的检查、模式更改和新鲜度信息。人员通过 **电子邮件** 进行匹配；没有该电子邮件账户的人会被跳过。禁用的 IDCP 账户不会收到任何信息。

目标的字段：

| 字段 | 作用 |
|---|---|
| **名称** | 用于你区分不同的目标（例如 `team channel`）。可选。 |
| **Webhook URL** / **Mattermost 地址** / **PMIS 地址** | 发送到哪里。必须以 `http://` 或 `https://` 开头。如果地址为空，保存时该目标会被删除。 |
| **Bot token** / **API token**（Mattermost、PMIS） | IDCP 如何登录到该平台。使用主密钥加密存储，且不再显示：该字段会显示为 *已保存（替换类型）*；留空以保留已保存的 token。没有 token 的话，不会发送任何信息。 |
| **测试** | Webhook：发送一条真实的测试消息（*IDCP: 测试通知*）并显示 *已发送（HTTP 200）*。Mattermost 和 PMIS：检查地址和 token（*以 @idcp 登录*，*已登录到 PMIS*）而不发送消息。测试时，如果字段为空，会使用已保存的 token。 |
| **事件** | 哪些事件发送到该目标；搜索以添加，`*` = 所有事件。下一行会以文字形式列出事件名称。新聊天频道默认包含失败的运行、存储不可用、账户请求和失败的备份；新 Mattermost 和 PMIS 目标默认包含 `*`。任何类型的目标如果没有事件，都不会收到任何信息。 |
| 垃圾箱 | 删除该目标（在 **保存设置** 后）。 |

当发送失败（Webhook、Mattermost 或 PMIS）时，目标会显示 *上次发送失败 …* 并显示错误信息，直到发送成功为止。（此信息保存在 API 的内存中：重启后会清除。）当 Mattermost 返回某人没有该平台账户时，IDCP 会记住该信息 10 分钟。发送不会阻塞或失败导致通知的动作。

**逐步添加聊天频道（Webhook）**

1. **Mattermost**：*主菜单 → 集成 → 进入 Webhook → 添加进入 Webhook*，选择频道，**保存**，复制 URL（`https://chat.example.com/hooks/…`）。系统管理员必须首先启用 *系统控制台 → 集成 → 集成管理 → 启用进入 Webhook*。
   **Slack**：*应用 → 进入 WebHooks → 添加到 Slack*，选择频道，复制 URL。**Teams**：一个工作流 *"当收到 Webhook 请求时向频道发布"*。
2. 在 IDCP：**设置 → 通知 → + 添加聊天频道（Webhook）**，输入一个 **名称**（用于你），粘贴 **URL**。
3. **事件**：会自动填充一个合理的集合（失败的运行、存储不可用、账户请求、失败的备份）；`*` = 所有事件。至少保留一个事件：任何类型的目标如果没有事件，都不会收到任何信息。
4. **测试**：几秒钟内，测试消息会出现在频道中。然后 **保存设置**。

其他系统会收到一个 JSON 体：`event`、`text`（以 `IDCP:` 开头的可读句子）、详情（运行 ID、流程、错误、…）、`link` 和 `at`。

**添加 Mattermost 直接消息，逐步操作**

1. 在 Mattermost（作为系统管理员）：*系统控制台 → 集成 → 机器人账户* → **启用机器人账户创建** = true。
2. *主菜单 → 集成 → 机器人账户 → 添加机器人账户*：用户名例如 `idcp`，显示名称 `IDCP`，**创建**，并复制显示的 **令牌**（仅显示一次）。PMIS 机器人的令牌也适用。
3. 在 IDCP：**设置 → 通知 → + 添加 Mattermost 直接消息**：输入 **Mattermost 地址**（例如 `http://chat.example.com:8065`），输入 **机器人令牌**，**测试**（显示 *已作为 @idcp 登录*），选择事件，**保存设置**。

每条消息都会以机器人发送的直接消息形式出现，使用用户的语言（或 *默认语言*），并以 **在 IDCP 中打开** 结尾，是一个链接到运行或页面。

**添加 PMIS 铃铛，逐步操作**

1. 在 PMIS 中，以拥有 *集成* 管理权限的用户身份登录。右上角：你的名字 → **账户设置与 API 令牌** → **API 令牌** 部分：输入名称（例如 `IDCP`），设置过期时间，**创建**，并复制令牌（以 `pmis_` 开头；仅显示一次）。
2. 在 IDCP：**设置 → 通知 → + 添加 PMIS 铃铛**：输入 **PMIS 地址**（例如 `http://pmis.example.com:5000`），输入 **API 令牌**，**测试**（显示 *已登录到 PMIS*），选择事件，**保存设置**。

通知会在 PMIS 铃铛中显示，并带有 🔗 图标；点击它会在新标签页中打开 IDCP。当 PMIS 中的令牌过期时，通知会失败（*上次发送失败*）：创建新的令牌并粘贴。

**不会重复发送消息。** PMIS 可以自行将通知转发到 Mattermost。如果你在 IDCP 中没有设置 Mattermost 目的地，PMIS 也会将 IDCP 的通知转发；如果你设置了 Mattermost 目的地，IDCP 会要求 PMIS 不要转发，以避免重复发送相同的消息。（PMIS 需要包含 `POST /api/notifications/external` 的版本。）

**事件**

| 事件 | 发送时机 | 除管理员外发送给 |
|---|---|---|
| `run.failed` / `run.succeeded` | 一个运行结束（失败时包含错误信息） | 启动该运行的人（不包括计划任务和传感器） |
| `run.stuck` | 一个正在运行的运行在 *停滞后* 时间内没有完成任何项目（每次停滞一次） | — |
| `storage.down` / `storage.up` | 存储后端变得不可达/再次可达 | — |
| `user.registered` | 有人请求注册账户 | — |
| `backup.done` / `backup.failed` | 自动备份运行 | — |
| `cleanup.done` | 自动清理释放了空间 | — |
| `scheduler.takeover` | 另一个 API 实例接管了调度器（参见 *运行多个 API 实例*） | — |
| `check.failed` | 一个运行中的数据质量检查失败，或在数据集的计划检查中失败（数据目录） | 启动该运行的人，数据的所有者 |
| `schema.changed` | 数据集丢失了一个字段或字段类型发生变化（数据目录） | 数据集的所有者 |
| `dataset.late` | 一个具有新鲜度规则的数据集未能及时获取新数据（数据目录） | 数据集的所有者 |
| `impact.notice` | 在影响页面上使用了 **通知他们** | 涉及的人员 |

消息中的链接使用 `IDFP_PUBLIC_URL`（默认 `http://localhost:5280`）：在真实服务器上，将该地址设置为 API 的公开地址，以便链接正常工作。

## 账户

两个面板：**IDCP 中的账户**，然后是 **使用其他系统的账户登录**。

**IDCP 中的账户**

**注册**

- **作用：** 当开启时，登录页面在登录框下方显示一个 **注册** 链接：人们申请账户，管理员在用户部分（选择他们的角色）批准。当关闭时，链接消失，只有管理员可以创建账户。
- **默认：** 开启，除非服务器启动时设置了 `IDFP_ALLOW_REGISTRATION=0`。
- **更改后：** 登录页面立即生效。已等待的请求仍保留在用户部分：批准或拒绝它们。
- **建议：** 对于面向互联网的服务器，建议关闭；对于公司内网，建议开启。

**密码长度**

- **作用：** 新密码和更改密码的最小字符数：注册、*添加用户*、*编辑*（使用新密码）和 *账户 → 密码*。这些表单中的提示信息会显示此长度。
- **默认：** 8。**允许范围：** 6 到 64。
- **更改后：** 现有密码仍然有效；规则适用于下一个设置的密码。重置密码 `12345678` 仍然提供，其拥有者随后必须选择一个符合规则的密码。
- **建议：** 生产服务器建议设置为 12。

**使用其他系统的账户登录**

列出可以使用自己的用户 ID（或电子邮件）和密码登录 IDCP 的系统。目前有两种类型可用：**PMIS** 和 **Mattermost**，您可以列出任意组合（例如两个 PMIS 站点和一个 Mattermost）。以后还可以通过相同方式添加其他类型（LDAP / Active Directory、使用 OpenID Connect 的单点登录）。

**登录过程如下：**

1. IDCP 首先检查密码本身。
2. 如果它不认识该用户，或者密码不是其 IDCP 密码，它会按显示的顺序询问每个列出的系统（仅那些勾选了 *用户可以登录* 的系统）。第一个接受的系统将用户登录。
3. 如果没有 IDCP 账户具有该 **电子邮件**，IDCP 将创建一个具有 **Viewer** 角色的账户，并使用其他系统的用户 ID 作为 IDCP 用户 ID（当该 ID 为空闲且有效时）。从那时起，该来源可以使用此账户登录。通过 **现在导入人员** 创建的账户也视为该来源的账户。在 IDCP 本身或由其他来源创建的账户永远不会由来源登录：它们保持其 IDCP 密码。
4. IDCP 从不存储其他系统的密码：该系统每次都会检查密码。禁用或待处理的 IDCP 账户永远不会登录。

**注意：** 仅列出您信任的系统。一个来源仅登录它创建的账户（直到您更改角色，均为 **Viewer**），因此给予其中一个来源更高的角色意味着您信任该系统拥有该角色。

账户来源的字段：

| 字段 | 作用 |
|---|---|
| **名称** | 对您而言，例如 `PMIS`。同一种类的两个来源需要不同的名称（来源创建的账户属于其种类和名称），否则保存会被拒绝。 |
| **地址** | 系统的地址，以 `http://` 或 `https://` 开头。没有地址的来源在保存时会被删除。 |
| **API token**（PMIS） / **Bot token**（Mattermost） | 可选：仅在 **现在导入人员** 时需要。加密存储；留空以保留已保存的 token。 |
| **测试** | 检查地址是否响应；如果有 token，还会检查 token 是否有效（*已登录到 PMIS*，*以 @idcp 身份登录*）。没有 token 时会显示 *可达；添加 … token …*：足以进行登录。 |
| **登录：用户可以使用他们的 … 账户登录** | 勾选：此来源在登录时会被询问。未勾选：保留在列表中但不会被询问。 |
| **人员：现在导入人员** | 为系统列出的每个人创建一个 IDCP 账户（Viewer），这样您可以在人员首次登录之前分配角色。显示 *N 个账户已创建，M 个已存在*。需要 token 和已保存的来源。审计记录为 `users.import`。 |
| 垃圾桶 | 删除来源（在 **保存设置** 之后）。通过它登录的人员保持其 IDCP 账户，但无法通过其他来源登录。重命名来源对它创建的人员有相同的影响。 |

**添加PMIS账户，逐步操作**

1. **设置 → 账户 → + 添加PMIS**：输入一个**名称**（例如 `PMIS`）和**地址**（例如 `http://pmis.example.com:5000`）。**测试**。
2. **人们可以使用他们的PMIS账户登录**：勾选。**保存设置**。从现在起，用户 `jsmith`（或邮箱）使用PMIS密码可以在IDCP登录页面登录。
3. 第一次以这种方式登录时，IDCP会为他们创建一个**Viewer**角色的账户（当IDCP用户ID未被占用时，使用PMIS用户ID作为IDCP用户ID）。在 **管理 → 用户** 中为他们分配更高的角色。在IDCP中禁用账户仍然会阻止他们登录。
4. 可选，若要在人们首次登录前分配角色：添加一个**API令牌**（与PMIS铃铛相同），**保存设置**，然后**现在导入人员**：为PMIS列出的每个人创建一个IDCP账户（Viewer角色），最多500人，显示 *N已创建，M已存在*。

如果某人离职（退休或在PMIS中被禁用），将无法再通过这种方式登录。如果他们之前还拥有自己的IDCP密码，也应禁用他们的IDCP账户。

**添加Mattermost账户，逐步操作**

1. **设置 → 账户 → + 添加Mattermost**：输入一个**名称**和Mattermost的**地址**（例如 `http://chat.example.com:8065`）。**测试**。
2. **人们可以使用他们的Mattermost账户登录**：勾选。**保存设置**。现在人们可以使用他们的Mattermost用户名（或邮箱）和Mattermost密码登录IDCP；首次登录时，会创建一个**Viewer**角色的IDCP账户，与PMIS相同。
3. 可选：添加一个**机器人令牌**（与用于Mattermost直接消息的机器人相同），**保存设置**，然后**现在导入人员**：为每个活跃的Mattermost用户创建一个IDCP账户（机器人和已停用的用户将被排除）。

当列出多个系统时，IDCP会按照显示的顺序询问用户；第一个接受密码的系统将成功登录。要更改顺序，请使用源的**↑ ↓**箭头调整顺序，然后**保存设置**。不要移除一个源再重新添加，因为IDCP通过源的类型和**名称**（当没有名称时使用其地址）识别该源创建的用户，因此如果以另一个名称重新添加该源，将不再为他们登录。

**通知或账户？** 它们是独立的：PMIS铃铛目的地（通知标签）发送消息；PMIS账户源（账户标签）允许PMIS用户登录。可以使用其中一种或两种，使用相同的PMIS或不同的PMIS。同一个令牌可以同时用于两者。

## Backups

**What it is for.** If the server or its database is lost, a backup lets you rebuild all **definitions**: flows, operators (exact versions), data sources, storage backends, docs, catalog datasets (what people set on them) and check rules (with their versions). It is the same file as **Backup & transfer → Export** with everything ticked, made automatically on a schedule.

**Not in a backup:** run history, the versions of exported datasets, the uses, schemas and check results of datasets (their descriptions, owners, tags, freshness rules and checks are in it), users, Admin → Settings, and the files in storage. (Protect those with the database and storage backups of your infrastructure; *Install guide → Optional: move your existing data* shows how to dump the database.)

**The settings** (panel **Schedule**):

| Setting | What it does | Default | Allowed / advice |
|---|---|---|---|
| **Automatic backup** | on: a backup is made at each scheduled time | off | Switch it on on every real server. |
| **Schedule (cron)** | when, as `minute hour day-of-month month weekday`, at the *Time zone* offset (General) | `0 2 * * *` (every day at 02:00) | Pick from **examples…**: `0 2 * * *` every day at 02:00, `0 3 * * 0` Sundays at 03:00, `0 */6 * * *` every 6 hours, `30 1 1 * *` the 1st of the month at 01:30. An expression IDCP cannot read, one that never fires (`0 0 30 2 *`) or one with six fields (seconds) is refused when you save. A quiet hour is best. |
| **Where** | a storage backend (one that exists under **Storage**) and a folder: `<backend>:/<folder>/<date-time>/idfp-backup.zip` | `warm`, folder `backups` | A backend that is itself safe (replicated, or backed up by your infrastructure). The folder stays inside the backend: `.` and `..` are refused. |
| **Keep** | how many backups to keep; after each new one, the oldest beyond this number are removed | 7 | 1 – 365. With a daily schedule, 7 = one week, 30 = one month. |
| **Secrets** | include passwords and keys of data sources and storage | off | On: a restore needs no typing; they stay encrypted with the master key. Keep the key somewhere else than the backups. |

**When you change them.** The schedule line shows the **next** backup time after **Save settings**. If you change **Where**, the list and *Keep* follow the new place only: older backups at the old place are neither listed nor removed.

**Set it up, step by step:**

1. **Settings → Backups**, panel **Schedule**: tick **on**.
2. **Schedule (cron)**: when to back up, like a flow's schedule. The **examples** list fills one in.
3. **Where**: a storage backend and a folder. The line under it shows the full place: `warm:/backups/<date-time>/idfp-backup.zip`. A backup on the same disk as the platform does not survive losing that disk.
4. **Keep**: how many backups to keep.
5. **Secrets**: tick to include passwords and keys of data sources and storage.
6. **Save settings**. The schedule line now shows the **next** backup time.

**Check it works:** press **Back up now** in the **Stored backups** panel: a row appears (time in UTC, size, file). With the schedule on, a new row appears at each scheduled time, and each scheduled backup sends `backup.done` (or `backup.failed` with the reason) to the bell. The panel's title line shows the last backup and, if it failed, the last error. **Back up now** shows an error directly instead of a notification.

**恢复，逐步进行：**

1. **已存储的备份** → 备份行 → **恢复…**。 （在新服务器上：安装 IDCP，然后通过 **备份与迁移 → 导入** 使用下载的文件。）
2. 选择已存在的内容如何处理（保留或替换数据源、存储和文档；现有流程是否将备份的版本作为其下一个版本）。
3. **预览**：每个项目将发生什么（*添加*、*保留*、*相同*、*新版本*、*替换*、*冲突*）。此时还没有任何内容被写入。
4. **导入**。恢复 **永远不会删除** 任何内容；它会添加缺失的内容，并根据选择更新已存在的内容。
5. 如果备份中没有密钥，请打开每个数据源和存储后端，输入其密码或密钥，然后 **测试**。

行上的下载图标将备份文件保存到您的计算机：定期将一份备份文件保存在服务器之外。

## 清理

**用途。** 每个运行都会在工作存储中保留其步骤输出，因此存储会随着每次运行而增长。清理会定期删除**旧运行的文件**，但保留它们的**历史记录**（项目、血缘、日志、它们的输出）：您仍然可以看到旧运行做了什么；只是不能再下载其文件。

**设置**（面板 **规则**）：

| 设置 | 作用 | 默认值 | 允许值 / 建议 |
|---|---|---|---|
| **自动清理** | 开启：在每个计划时间应用规则 | 关闭 | 在预览看起来合适后开启。 |
| **计划（cron）** | 在 *时区* 偏移量的什么时间 | `0 3 * * *`（每天 03:00） | 与备份相同的格式和示例。不要与备份同时进行。 |
| **删除运行文件超过 N 天的** | 仅删除超过 N 天前启动的运行 | 30 | 1 – 3650 |
| **除了每个流程的最新 N 次运行** | 这些运行始终被保留，无论多旧 | 5 | 0 – 1000；`0` = 没有运行因这个原因被保留 |

无论如何规则，始终保留的内容：未完成的运行（只有成功、失败和取消的运行会被清理），以及**导出数据集的最新版本**的运行（其他流程读取这些文件）。

示例：*超过 30 天，每个流程保留最新的 5 次运行*。一个流程运行了 40 次，会保留其最后 5 次运行的文件以及过去 30 天内的所有内容；其他运行的文件会被删除。

**何时更改它们。** 面板 **保存的规则现在将删除什么** 始终显示 **保存的规则** 的效果：先保存，再查看。自动清理使用运行时保存的规则。

**逐步设置：**

1. **设置 → 清理**：设置两个数字，**保存设置**。
2. 查看面板 **保存的规则现在将删除什么**：运行、流程、启动时间、文件大小以及将释放的空间。更改数字并保存，直到它符合您的期望。**刷新** 会重新加载列表。
3. 要么按下 **立即清理**（需要确认），或者勾选 **开启** 并设置一个 **计划**（例如 `0 3 * * 0`，周日 03:00）让其自动运行。面板中的行显示最近一次清理：清理了多少运行和释放了多少空间。无法清理的运行（例如仍在写入）会被跳过并命名。

**小贴士。** 当一个运行的文件被删除时，缓存会忘记这些结果：后续需要这些结果的运行会重新计算它们（正确，只是稍慢一次）。释放的空间会在存储（按流程显示运行文件）中显示。自动清理释放了空间后会发送 `cleanup.done`；每次清理都会记录在审计日志中。

## 搜索

**用途。** **搜索** 页面和顶部的搜索框使用一个 **搜索服务器**（Elasticsearch，其自己的容器）。搜索服务器保存了 IDCP 对数据集、流程、算子、检查规则和文档页面的 **副本**。数据库保持原始数据。这个副本可以随时重建，因此搜索服务器 **不需要备份**。此标签设置搜索服务器、查找表的扫描以及内容搜索。更改后按 **保存**。

每个字段都会显示简短的帮助和默认值。每次更改都会记录在审计日志中为 `settings.update`。

**搜索服务器（Elasticsearch）**

| 字段 | 作用 |
|---|---|
| **使用搜索服务器** | 关闭：搜索仅在数据库上运行（可以工作，但更简单），且内容搜索不可用 |
| **地址** | IDCP 如何到达它，例如 `http://search:9200`（与 IDCP 一起安装的）或你自己的集群 |
| **登录** | *无*（与 IDCP 一起安装的）、*用户名和密码* 或 *API 密钥* |
| **密码** / **API 密钥** | 加密存储（参见下方的 *存储的密钥*），且不再显示。留空以保留已存储的密钥 |
| **证书** | 仅用于 `https://` 地址：仅在信任服务器自己的证书时关闭 **检查证书** |
| **索引运行的地址** | 当搜索服务器不是上述地址时，索引运行如何到达搜索服务器。留空：使用相同地址 |
| **最长等待时间** | IDCP 在使用数据库搜索之前等待回答的最长时间 |

**测试连接** 会在保存前尝试表单中的值（空密码或密钥：使用已存储的密钥）。它会显示 *可达*、版本、健康状态（*绿色* 或 *黄色* 是可以接受的）以及 **analysis-icu** 插件是否存在。没有该插件时，没有空格的语言的单词无法被找到：在你的集群上安装它。

**更改地址。** 当你保存另一个地址时，IDCP 会立即在新服务器上填充元数据索引。之后，每个可搜索的数据集（内容搜索，下方）会依次在新服务器上重新索引；在此期间，其搜索会显示 *正在索引*。旧服务器上的索引会保留：如果你不再需要它们，可以自行删除。开启和关闭搜索服务器会保留地址：复制会与数据库立即比较，同时更改的数据集会在下次检查时重新索引。

**元数据索引。** 此部分显示：

| 行 | 说明 |
|---|---|
| **搜索节点** | *可达* 或 *不可达*，其地址、版本和健康状态 |
| **索引中的文档** | 按类型可查找的项目数量和所占空间；*正在填充* 当首次复制进行中 |
| **等待更改** | 尚未复制到副本中的更改。通常为 *无*：更改会在几秒内复制 |
| **最后比较** | 复制与数据库进行比较并修复，作为安全措施。通常不会写入任何内容 |
| **重建** | 最近的 **重建索引**：何时、由谁、多少文档 |
| **每多久比较一次** | 比较运行的频率（默认为 10 分钟） |

**如何更改传递到搜索服务器。** 每个更改（新的描述、标签、发布的流程、文档页面）首先被写入数据库，然后在几秒钟内复制到搜索服务器。当搜索服务器停止运行时，更改会留在数据库中；当它恢复运行时，这些更改会被复制。不会有任何数据丢失。

**当搜索服务器不可达时，** 搜索将继续在数据库上运行，但会更简单（不拆分名称为单词，不进行排名）。人们会在搜索页面看到一个简短的 *简单搜索* 提示。

**逐步重建索引：**

1. 打开 **管理 → 设置 → 搜索**。
2. 点击 **重建索引** 并确认。
3. 观察 **重建** 行：*正在重建：… 个文档已写入*。搜索同时继续在旧的副本上运行。
4. 当它显示 *已重建 …* 时，新的副本开始使用，旧的副本被删除。

在恢复数据库备份或搜索结果看起来不正确时使用此功能。每次重建都会记录在审计日志中，作为 `search.rebuild`。

**表扫描。** 扫描会查找每个数据源和存储后端的表、列和文件夹，以便人们可以在搜索中找到它们（参见 *数据源 → 已发现的表*）。

| 字段 | 作用 |
|---|---|
| **计划** | 每个数据源和存储后端的扫描计划（默认每天凌晨 03:00）。在 **保存** 后，会显示下一次扫描时间。数据源可以在其 **表** 选项卡中拥有自己的计划 |
| **最长扫描时间** | 超过此时间的扫描会暂停并保留已找到的内容（默认为 15 分钟） |
| **每个扫描最多表数** | 一次扫描最多列出的表、集合或文件夹（默认为 5,000） |
| **同时进行的扫描数** | 其他扫描会等待（默认为 2） |

**内容搜索。** 所有者可以将数据集的行和文本设为可搜索（参见 *数据集 → 搜索*）。这些限制可防止搜索服务器和 Ray 被过载：

| 字段 | 作用 |
|---|---|
| **最多可搜索的数据集** | 超过此限制时，会显示明确信息拒绝开启（默认为 300） |
| **每个数据集的索引大小** | 索引在此大小时停止，同时在数据集页面显示信息（默认为 2,048 MB） |
| **同时进行的索引运行数** | 其他运行会排队等待（默认为 1） |
| **每个索引运行的 CPU 数** | 一次索引运行同时处理的数据集部分（默认为 1）。索引运行的优先级低于其他运行 |
| **每** 检查外部更改 | 检查外部更改的便宜检查（默认为 60 分钟）；表遵循其所有者的索引计划 |
| **段长度** / **段重叠** | 长文本被分割为约 1,000 个字符的段，每个段开头重复 100 个字符。更改会在下一次完整索引时生效 |
| **表示个人数据的标签** | 标有这些标签的列会排除，除非所有者选择它们（默认为 `pii`, `personal`, `personal-data`） |

在限制之下，**可搜索的数据集** 列表显示每个可搜索数据集的状态、文档数量、索引大小、最后索引时间和所有者。**关闭** 会删除其搜索索引（所有者可以再次开启）。**立即检查更改** 会立即运行外部更改检查。

**仅在 `.env` 文件中设置**（它们属于安装配置，而非日常使用）：

- `IDFP_SEARCH_HEAP`：搜索服务器的内存（`1g` 足够尝试 IDCP；生产环境使用 `2g` 到 `4g`），然后
  `docker compose up -d search`;
- `IDFP_SEARCH_INDEX` 和 `IDFP_CONTENT_INDEX_PREFIX`：索引的名称。之后更改它们会保留旧索引。

其他搜索变量（`IDFP_SEARCH_URL`、`IDFP_SEARCH_TIMEOUT_MS`、`IDFP_SEARCH_RECONCILE_MINUTES`、
`IDFP_SEARCH_URL_FOR_WORKERS`、`IDFP_SCAN_MAX_SECONDS`、`IDFP_SCAN_CONCURRENT`、`IDFP_CONTENT_CHECK_MINUTES`）只提供初始值：一旦管理员保存此标签页，此处的值将生效。

## 品牌与登录

此标签页包含两个面板：**Logo 和名称**（左侧）和 **登录页面文字**（右侧）。每个字段都可以留空：使用内置的 Logo、名称和文字。

**文字的语言**（面板上方）：每段文字都有对应语言的版本。选择 **英文**、**中文**、**法语** 或 **日语**（内置语言；在翻译标签页中添加的语言在此处显示英文文字），填写字段，选择下一种语言，依此类推；**保存设置** 会保存所有内容。访客会看到他们自己语言的文字。如果他们在该语言中字段为空，则会看到你写的英文文字，如果英文文字也为空，则会看到该语言的内置文字。空字段中的灰色文字会准确显示该语言访客看到的内容。

**Logo 和名称**

| 字段 | 会更改什么 | 限制 |
|---|---|---|
| **Logo** | **上传图片…** 并选择 PNG、JPEG、SVG 或 WebP 文件（正方形图片效果最佳）。它会替换登录页面（页眉和登录框）、顶部栏（左上角，平台名称旁边）和浏览器标签页图标上的内置 Logo。**使用内置 Logo** 会恢复。所有语言中相同。 | 256 KB |
| **平台名称** | 顶部栏中 Logo 旁边、登录页面页眉和“登录到 …”中的名称。空：*Integrated Data Curation Platform*，每种语言中相同。 | 80 个字符 |
| **浏览器标签页标题** | 浏览器标签页和书签中的文字。空：平台名称。 | 120 个字符 |

点击 **保存设置**：你会立即看到顶部栏和浏览器标签页的变化，其他用户下次打开页面时也会看到变化。

**登录页面文字**

登录页面右侧显示登录框，左侧显示平台简介：一个标题、一句关于 IDCP 的说明，以及四个瓷砖（数据目录、数据管道、数据质量、数据连接：菜单的四个区域）。此面板允许你更改这些文字，例如以与你的团队沟通。

| 字段 | 出现在哪里 | 限制 |
|---|---|---|
| **标题** 和 **标题结尾高亮部分** | 大标题；第二部分以蓝色显示。 | 120 和 60 个字符 |
| **标语** | 标题下方的句子。 | 300 个字符 |
| **页脚图片** | 页面左下角你的公司 Logo，位于左页脚文字之前。**上传图片…**（PNG、JPEG、SVG 或 WebP；宽 Logo 可行）；**移除图片** 会删除它。所有语言中相同。 | 256 KB |
| **页脚，左侧** | 页面左下角，例如你的实验室或部门名称。空：版本号（*Version 0.2.0*）。 | 120 个字符 |
| **页脚，右侧** | 页面右下角，例如版权信息或联系帮助的人员。空：*© <年份> <平台名称>*。 | 120 个字符 |
| **瓷砖 1–4** | 每个瓷砖的标题和一行描述，以及其 **图标** 和 **颜色**：点击图标可从列表中选择另一个，点击颜色方块可选择颜色；**使用内置图标** 会恢复。图标和颜色在所有语言中相同。 | 标题 40 个字符，描述 160 个字符 |

- **打开登录页面**（面板顶部的链接）会在新浏览器标签页中显示页面，即使你已经登录。请先按 **保存设置**：页面会显示已保存的文本。

登录页面的其他部分：**记住我**（勾选：关闭浏览器后保持登录状态；未勾选：关闭浏览器后登出），**注册**（仅当*注册*功能开启时显示）和**忘记密码？**（说明管理员在**用户**下设置新密码；没有电子邮件重置功能）。

## 翻译

此标签页用于翻译 IDCP 的界面：用户可以选择哪些语言，一个用于建议翻译的语言模型，以及每种语言的翻译进度。翻译本身在界面的**翻译模式**（下方）中进行。只有管理员可以看到此标签页和翻译模式。

同样的模型也用于翻译**文档页面**：在文档页面上的**翻译**（参见 [管理 → 文档](/docs/administration#docs)）。它使用当前运行的服务器，使用此标签页的 **温度值**、**额外请求字段**、**最长等待时间** 和 **每次请求的数量**（每台服务器），以及一个专为 Markdown 页面设计的提示。

**如何保存一种语言的文本。** 界面的文本存储在 Web 应用的 *本地化文件* 中（源代码中的 `frontend/src/locales/`：每个语言一个文件夹）。你在这里翻译的内容会保存在 IDCP 的数据库中，并立即显示给所有人，覆盖这些文件：无需重启，无需新版本。之后你可以**导出**包含你翻译内容的文件，并将其放入源代码中，以便下次发布时包含这些内容（参见下方的 *将文本放入源代码*）。尚未翻译的文本会显示为英文。

**语言**

面板列出所有界面语言：

- **英语** 始终存在且无法移除：一种语言没有翻译的文本会显示为英文。
- **中文、法语、日语** 有 *源代码中的文件*（它们的文本随 IDCP 一起提供）；你在这里保存的内容会覆盖这些文件。
- 你**添加**的语言只有在此处保存的文本（翻译模式或模型），尚未翻译的文本显示为英文。

要添加一种语言，请填写表格最后一行的三个字段并按 **添加语言**：

| 字段 | 应填写内容 | 示例 |
|---|---|---|
| **代码** | 语言的 ISO 639 代码：2 或 3 个小写字母。浏览器会根据该语言自动选择。 | `es`, `de`, `ko` |
| **菜单中的名称** | 该语言的使用者如何书写名称：这是语言菜单中显示的名称 | `Español` |
| **英文名称** | 用于告诉翻译模型的名称 | `Spanish` |

- 该语言会出现在所有语言菜单中：在登录页面、*账户 → 偏好设置* 下，以及在“常规”标签页中的 *默认语言*。其文本在你翻译之前显示为英文。
- **移除** 可以从菜单中移除除英语以外的任何语言，包括有源代码文件的语言。不会删除任何内容：保存的文本仍然保留，文件也仍然保留。被移除的语言会保留在表格中，标记为 *已移除*，并带有 **恢复** 按钮；你添加的语言可以通过再次添加来恢复。之前选择该语言的用户会看到默认语言。
- **默认语言**（常规标签页）不能被移除：请先选择另一种默认语言。
- 品牌标签页中的 **登录页面文本** 只有英文和有文件的语言字段：在添加的语言中，该页面显示英文文本。

**Translation model**

A model can suggest a translation for every text, so that you mostly check and correct. Any chat server with an
**OpenAI-compatible API** works; the usual one is **vLLM** serving an open model such as Qwen3-8B on a GPU machine.
IDCP's API server sends the requests; browsers never talk to the model.

*Servers.* **Add a server** for each model server, then fill in:

| Column | What to write |
|---|---|
| **On** | ticked: the server takes part. Untick it to leave a server out for a while without deleting it. |
| **Address** | the API's base address, ending in `/v1`. vLLM: `http://<machine>:8000/v1`, e.g. `http://10.0.0.30:8000/v1`. |
| **Model** | the model name the server serves. vLLM: its `--served-model-name`, else the model folder it was started with. The server's `/v1/models` page lists it. |
| **API key** | only if the server asks for one (vLLM's `--api-key`). Kept encrypted; the field then says *set*. **Remove** deletes it. |
| **Prompt** | this server's own prompt (see *Prompt* below); empty: the shared one. |

Several servers **share the work**: single suggestions take turns between them, and *Translate missing* spreads its
requests over all of them. A server that does not answer is skipped: its request goes to another server, and after 3
failures in a row it gets no more requests until the next translation.

*Starting a vLLM server* (on a GPU machine with vLLM installed and the model folder copied to it):

```bash
vllm serve /models/Qwen3-8B --served-model-name Qwen3-8B --host 0.0.0.0 --port 8000 \
  --gpu-memory-utilization 0.85 --max-model-len 16384
```

一个这种规模的模型会占用大部分24GB GPU。如果这台机器同时也是Ray工作节点，那么在vLLM运行时，需要其GPU的流程无法在此运行：在这些运行之前停止vLLM，或使用Ray不使用的GPU。

*所有服务器的设置。*

| 设置 | 作用 | 默认值 |
|---|---|---|
| **Temperature** | 模型生成回答的自由程度：数值低时保持回答更接近且一致 | 0.2 |
| **一次处理的请求数** | 每个服务器在翻译所有缺失文本时的并发请求数 | 4 |
| **每个请求的文本数** | 一次请求中发送的文本数量：数量越多越快，但较长的回答更容易出错 | 40 |
| **最长等待时间** | 一个请求在被判定为失败前可以等待的最长时间 | 300秒 |
| **Prompt** | 模型被告知的内容（下方） | 内置的提示模板 |
| **额外请求字段** | 添加到每个请求中的JSON对象。对于在vLLM上运行的Qwen3模型，`{"chat_template_kwargs": {"enable_thinking": false}}`会关闭其“思考”功能：速度更快，翻译结果相同 | 空 |
  
*Prompt*。框中显示的是当前使用的提示模板作为真实文本；在框下方进行编辑表示这是你自定义的；**使用默认提示模板**会恢复内置的提示模板。每个请求包含两个部分：

1. **Prompt**，其中`{language}`会替换为语言的英文名称（如*Japanese*）；
2. **texts**，以JSON格式表示：`{"glossary": {"Run": "実行", …}, "texts": [{"id": "0", "text": "Run the flow", "key": "common: actions.run", "screen": "/flows", "element": "button", "nearby": […]}]}`。
   *key* 表示文本在文件中的位置，*screen*、*element* 和 *nearby*（周围文本）表示该文本在屏幕上显示的位置，*glossary* 包含已经翻译的简短词汇，以确保相同词汇在各处翻译一致。

内置的提示模板会告诉模型 IDCP 是什么，保留占位符（如`{{name}}`、`{0}`）、标签（如`<b>…</b>`）和产品名称不变，使用词汇表，并以**一个 JSON 对象**作为回答：每个文本的 id 作为键，其翻译作为值。无论你如何更改，都请保留这个最后的请求：IDCP 会以这种方式读取回答。你可以添加一些内容，如语气（正式或非正式）、需要保持英文的词汇，以及你团队的术语。服务器自己的提示模板（其行中的**Prompt**按钮）用于需要其他表达方式的模型；它从共享的提示模板开始。

**测试**会要求每个服务器（包括关闭的服务器）将两个简短文本翻译成日文，并显示每个回答和耗时。它使用**保存的设置**：请先点击**保存设置**。

**每个语言一个面板**

除了英语之外，每个语言都有一个面板：

- 统计信息：文本总数，以及其中**来自文件**、**已审核**、**草稿**（由模型生成但尚未检查）和**缺失**（以英文显示）的文本数量；然后是每个区域（`common.json`、`data.json`等）和*字典*（许多屏幕共享的简短文本）的统计信息；
- **使用模型翻译N个缺失文本**：将每个缺失文本发送给模型，并将每个回答保存为**草稿**。如果有多个服务器，按钮旁边的列表可以选择使用哪个服务器进行翻译：**所有在线的服务器**（它们共享工作），或一个模型。该操作在服务器上运行：你可以离开页面；按钮下方的行显示每个服务器的进度。**停止**会在请求进行中结束该操作。你**已审核**的文本永远不会被替换，因此可以随时再次运行：它只会填充仍然缺失的内容。
  - 当模型的回答中包含与英文不同的占位符或标签（*模型更改了值或标签*）或没有服务器回答时，文本会失败。失败的文本仍会显示为缺失：在翻译模式中进行翻译。
  - 草稿文本对所有人显示得如同已审核的文本。在翻译模式中检查它们（橙色边框）。
- **在屏幕上翻译**：为该语言启动翻译模式；
- **导出文件**和**写入源文件**：参见*将文本放入源文件*；
- **编辑服务器的消息**：服务器发送的错误和通知（如*"name is taken"*、运行的错误、铃铛的文本）以及放入其中的词汇（如*edit*、*delete*等）。它们在面板中被计为*服务器消息*和*服务器词汇*，并且**使用模型翻译N个缺失文本**也会翻译它们。这些消息不会在屏幕上静止，因此翻译模式无法触及它们：请在此列表中进行翻译或更正。该列表是一个表格，与其他列表类似：可以搜索、按*类型*或*状态*（*缺失*显示剩余内容）进行筛选、排序；当你离开字段时保存文本，空字段会恢复为文件中的文本（若没有则为英文）。保留`{0}`、`{1}`等不变：服务器会在这些位置插入名称和数字。中文和法语在源文件中已有这些占位符；日语和新增语言则初始为空。

**翻译模式**

翻译模式会在文本显示的位置进行翻译，因此您可以在原位置看到每个翻译内容。通过在语言面板中选择 **Translate on the screens**，或从账户菜单（右上角）→ **翻译模式** 来启动该模式。

- **屏幕保持英文**，因此您始终能看到原始内容。顶部会显示您正在翻译的语言：在此处更改。**退出** 结束该模式（或从账户菜单 → **离开翻译模式**）；屏幕将恢复为您的语言。
- **按住 Alt** 并移动鼠标：指针下方的文本会显示一个轮廓。**绿色**：已翻译；**橙色**：草稿；**红色**：缺失。
- **Alt+点击** 打开该文本的编辑器。正常点击仍然有效，因此可以打开对话框、菜单和标签页以访问其文本。

编辑器显示：

- 文本的 **键** 和文件（`data.json › runs.title`）以及它是什么类型的元素（按钮、标题、提示框等）。**共享文本**（字典文本）为每处显示该英文文本的屏幕提供一个翻译；
- **英文**，以及每种语言的状态（*已审核*、*草稿*、*来自文件*、*缺失*）以及其它语言的内容；
- 一个用于翻译的框，填充了当前的翻译；
- 模型的建议，当编辑器打开时会立即请求（包括屏幕和周围的文本，以便模型了解上下文）。如果有多个服务器，**每个服务器都会响应**，每行以模型命名，因此您可以进行比较。**使用** 将建议放入框中，**再次询问模型** 会再次请求；
- 包含数字的文本（*3 runs*）会为语言所需的每种**复数形式**提供一个框（日语和中文：一个框；法语：每种形式一个框）；
- 当点击命中多个文本（例如一个带有链接的句子）时，每个文本都有一个标签页。

**保存** 会一次性保存所有文本，除非您取消勾选 *已审核*（则保持为草稿）。**删除已保存的文本** 会回到文件中的文本或回到英文。每次保存都会在审计日志中记录为 `translation.save`。

**将文本放入源代码中**

在此处保存的文本存储在数据库中。要将其包含在下一个版本中，某人需要将它们放入源代码的本地化文件中：

- **导出文件** 下载 `locales-<code>.zip`：`<code>/common.json` … `<code>/admin.json` 和 `<code>.json`（字典），以及源代码中所有已保存文本合并后的文件。将其解压到 `frontend/src/locales/` 并与代码一起提交。如果服务器消息已被保存，zip 文件中还会包含 `server-messages.<code>.json`：它们应放入 `server/src/locales/messages.json`（该语言的列），开发人员会从其中填充这些内容。
- **写入源代码** 会直接将相同的文件写入源代码中。它仅在 API 服务器可以看到源代码文件夹的地方有效：使用 IDCP 的 `docker-compose.yml` 启动的开发机器（它会将 `frontend/src/locales` 输入并设置 `IDFP_LOCALES_DIR`）。否则它会显示 *"写入源代码需要 IDFP_LOCALES_DIR"*：使用 **导出文件** 替代。服务器消息不会被写入：请从 zip 文件中获取它们。

Once the files are in the source, the saved texts and the files say the same, and nothing changes on the screens.

**Taking texts from older files (Import files)**

**Import files** in a language's panel takes texts from locale files into the app, for example when IDCP was updated
and the translations made for the old version are still on your company's network:

1. Press **Import files** and choose an **export of this tab** (`locales-<code>.zip`), or its `.json` files
   (`<code>/common.json` …, `<code>.json`, `server-messages.<code>.json`; several at once).
2. Each text in the files is compared with what the app shows now. The list shows only the texts that **differ**:
   *missing now* (shown in English today) and *different now* (the app has another translation). The line above it
   counts the others: the same as now, no longer in IDCP (a text that was removed or renamed), and texts whose values
   or tags (`{0}`, `{{name}}`, `<b>`) do not match today's English (the English changed since: translate them again).
3. Tick the texts to take. *Missing now* ones are ticked at first; search, filter by *What* or *Area*, and use the
   table's select-all to choose many at once.
4. **Take N chosen texts** saves them for everyone at once, **reviewed** (or as drafts, when you untick *Save as
   reviewed*). They replace what was saved for those texts; every import is in the Audit log as
   `translation.import`.

When the files are of another language than the panel (a zip of `ja` opened in the `es` panel), it says so and
compares them anyway; files holding several languages but not this one are not used.

*Giving an added language files in the source* (a developer's task, once its texts are exported): in
`frontend/src/i18n.js` add `import es from './locales/es.json'`, `['es', 'Español']` to `LANGUAGES` and `es` to
`DICTS`; in `server/src/utils/languages.js` add `es: { label: 'Español', name: 'Spanish' }` to `SOURCE_LANGUAGES`. For
its server messages in the source, also add `'es'` to `LANGS` in `server/src/utils/i18n.js` and to the list in
`server/src/scripts/messages-check.mjs`, and a column to `server/src/locales/messages.json`. The language stays in the
table; its *Texts* column then says *files in the source + saved here*.

**If something is wrong**

| What you see | Why | What to do |
|---|---|---|
| *no translation model yet* | no server is set, or none is on | add a server, tick **On**, **Save settings** |
| **Test**: *did not answer* | the address is wrong, the server is not running, or a firewall is between it and the IDCP server | open `<address>/models` from the IDCP server's machine; start the model server |
| **Test**: *answered 404* | the model name is not the one the server serves | copy the `id` from `<address>/models` |
| very slow answers from a Qwen3 model | the model "thinks" before answering | Extra request fields: `{"chat_template_kwargs": {"enable_thinking": false}}` |
| many texts fail with *changed the values or tags* | the model drops tags in long texts | fewer **Texts per request**, a larger model, or translate those few in translate mode |
| a saved text does not appear | that browser has an old copy of the page | reload the page |

## 存储的密钥：主密钥

数据源和存储后端的密码、密钥和连接字符串，以及通知目标和账户源的令牌，都以**加密**的形式存储在数据库中，使用一个**主密钥**，该密钥仅存在于服务器的环境中（`IDFP_SECRET_KEY`，通常位于 `docker-compose.yml` 文件旁边的 `.env` 文件中）。拥有数据库副本、备份或导出文件的人，没有该密钥是无法读取这些信息的。

- **对用户来说没有任何变化**：表单仍然显示 `••••`，**显示**（仅限管理员，记录在审计日志中）仍然显示原始文本。连接测试、浏览和运行仍如之前一样正常工作：密钥仅在使用时在内存中解密。
- **在** **管理 → 设置 → 通用 → 存储的密钥** 中查看**当前状态**：*加密*（带有密钥的 ID）或 *未加密*。
- **密钥**：32 个随机字节，以 base64 格式（如 `openssl rand -base64 32` 打印的）或 64 个十六进制字符。任何至少 16 个字符的其他文本也有效（IDCP 会将其转换为密钥）；较短的密钥会在 API 启动时停止服务。
- **启用密钥**（没有密钥的服务器）：创建一个密钥，将其放入 `.env` 文件中，并重新创建 API：

  ```bash
  openssl rand -base64 32                       # prints a new key
  # .env:  IDFP_SECRET_KEY=<that key>
  docker compose up -d api
  ```

在启动时，所有现有的数据源和存储的密钥，以及通知目标和账户源的令牌，都会立即加密（审计日志：`secrets.encrypt`）。
- **务必安全保管密钥，并将其与备份分开存放。** 如果丢失密钥，意味着丢失了存储的密钥：必须重新在数据源、存储和设置 → 通知 / 账户中输入。与密钥一起存储的备份无法提供任何保护。
- **使用 *Include secrets* 进行导出和备份** 时，密钥**仍然加密**。它们可以在使用**相同**密钥的服务器上导入；在使用另一个密钥的服务器上导入时，会提示哪些密钥需要重新输入。
- **更改密钥**（例如当知道密钥的人离职时）：将新密钥放入 `IDFP_SECRET_KEY`，将旧密钥放入 `IDFP_SECRET_KEY_OLD`，然后执行 `docker compose up -d api`。启动时，数据源和存储的密钥，以及通知目标和账户源的令牌，会使用新密钥重新加密。之后可以删除 `IDFP_SECRET_KEY_OLD`。
- 对于生产服务器，也推荐使用带有独立登录和 TLS 的 MongoDB，以及磁盘加密。

# 检查规则
<!-- translation: source=84c6beba56fa3fa3 machine -->

一个数据质量检查使用一个 **规则**：要检查什么，以及数据失败时的条件。本页面是这些规则的参考：
包括所有检查都可以使用的十个内置规则，以及您团队自行创建的 **检查规则**（预设规则和表达式规则，详见 **数据质量 → 检查规则**）。有关检查的设置、运行方式以及结果含义，请参阅 [检查结果](/docs/data-quality)。

## 数据质量检查规则

这是十个规则的完整参考。它们是大多数数据团队常用的检查：您会在诸如 dbt、Great Expectations 或 Soda 等工具中看到类似的理念。这些是常见的实践，而不是正式的标准。最后三个（*文本长度*、*聊天格式*、*少量个人数据*）是针对 AI 训练数据的。

### 规则概览

| 标签（UI） | YAML 名称 | 填写内容 | 通过条件 |
|---|---|---|---|
| **至少 N 行** | `min_rows` | 最小值 | 数据至少有 *最小值* 行 |
| **永不为空** | `not_null` | 字段 | 每一行在该字段都有值 |
| **唯一** | `unique` | 字段 | 没有两行在该字段有相同的值（空值被忽略） |
| **仅允许的值** | `in_set` | 字段，允许的值 (`a, b, c`) | 每个非空值都在列表中 |
| **在范围内** | `range` | 字段，最小值和/或最大值 | 字段中的每个数字都在最小值和最大值之间 |
| **空值较少** | `max_empty` | 字段，最大占比 (%) | 最多有此占比的行在该字段为空 |
| **行数下降不多** | `max_drop_ratio` | 最大占比 (%) | 自上一次成功发布的运行以来，行数下降不超过此占比 |
| **文本长度** | `text_length` | 字段，最小值和/或最大值 | 每一行的文本字符数在最小值和最大值之间 |
| **聊天格式** | `chat_format` | 字段 | 每一行的字段是一个有效的对话（消息列表） |
| **少量个人数据** | `max_pii` | 最大占比 (%)；字段，或留空以适用于所有文本字段 | 最多有此占比的行包含电子邮件地址、电话号码或支付卡号 | 

每个检查还具有一个 **严重程度**：*错误*（默认）或 *警告*，并且可以有一个 **警告阈值**（参见 *一个检查中的警告阈值和错误阈值*）。除了这十个内置规则外，您还可以选择在检查规则页面上创建的 **检查规则**（参见 *检查规则：预设规则和表达式规则*）。

### Rules shared by all checks

- **Field** is a top-level field (column) name, exactly as in the data: `Status` and `status` are different. Nested
  fields (`customer.id`) are not supported. **Check the spelling:** a field that appears in no row at all gives
  *not checked*, with the fields that do exist: `field "Status" not found in the data (fields: id, status, amount, text, messages)`.
  The same goes for *Little personal data* when it names a field. A field that exists but is empty in some rows is
  judged normally.
- **Empty** means: missing, `null`, text with only spaces (or none), an empty list `[]` or an empty object `{}`.
  `0` and `false` are values, not empty.
- **Share (%)** is typed as a percentage from 0 to 100 (decimals allowed: `0.5`). In YAML it is a fraction from 0 to
  1, under `ratio`: 5 % is `0.05`.
- **CSV and TSV** files hold only text. Numbers written as text still count for *Within a range*; an empty cell is
  empty.
- The detail of a result always says how many rows were bad, for example `1 of 4 rows empty (25.00 %)`.

### The sample table

Every example below uses the same small table: four rows, the output of a step.

| id | status | amount | text | messages |
|---|---|---|---|---|
| 1 | paid | 120 | `"Thanks, it works."` | `[{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello!"}]` |
| 2 | paid | -5 | `""` | `[]` |
| 3 | refunded | 40 | `"Call me at 0123 456 789"` | `"Hi"` |
| 3 | lost | 3000 | `"ok"` | `[{"role": "bot", "content": "ok"}]` |

It has several problems on purpose: `id` 3 twice, an unexpected status `lost`, a negative amount and one too large, an
empty text and a very short one, a phone number in a text, and three broken conversations.

### Each rule in detail

#### At least N rows (`min_rows`)

- **Fill in:** *Min*, a whole number. It is required, in the form and in YAML (`args: { min: 1 }`); a check added
  in the form simply starts with 1 filled in.
- **How it decides:** counts every row of the data, across all items of the step, and passes when there are at least
  *Min*. *Min* 0 always passes: it records the row count without asking for a minimum. A negative *Min* is refused.
- **Example:** *Min* 1 passes: "4 rows (at least 1)". *Min* 10 fails: "4 rows (at least 10)".
- **Use it** to catch the most common silent failure, an **empty or nearly empty result**: a source that returned
  nothing, a filter that was too strict, a wrong path. *Min* 1 on every important output is a good habit.
- **Pitfalls:** on a step of files without rows (PDFs) this check is *not checked*. An incremental read
  (a watermark) can rightly find nothing new on a quiet day: use a warning there, or check a later step.
- **Severity:** *error*. An empty output is rarely what anyone wants downstream.

#### 不允许为空 (`not_null`)

- **填写内容：** 字段。
- **判断方式：** 每一行该字段必须有值。空值包括缺失、`null`、仅空格的文本、`[]` 或 `{}`。`0` 和 `false` 被视为有效值。
- **示例：** 在 `text` 字段上，出现 "4 行中有 1 行为空 (25.00 %)"（第 2 行）。在 `id` 字段上，出现 "4 行中 0 行为空 (0.00 %)"。
- **适用场景：** 用于后续步骤无法缺少的字段，如 ID、键、模型训练所用的文本。
- **注意事项：** 单行为空会导致检查失败。如果允许少量空值，使用 *少量空值* 检查规则。
- **严重程度：** 对于 ID 和键字段为 *错误*；对于可选字段为 *警告*。

#### 唯一 (`unique`)

- **填写内容：** 字段。
- **判断方式：** 字段中的值不能重复。每出现一次重复值都算作一个重复项：三个相同值的行会被视为两个重复项。空值会被忽略。值的比较是精确的，包括类型：文本 `"3"` 和数字 `3` 被视为不同，`1` 和 `1.0` 也被视为不同。检查会将所有不同的值保存在内存中；当 **超过 5,000,000 个不同值** 时，检查会报告 *未检查* 而不是因内存不足而失败。
- **示例：** 在 `id` 字段上，出现 "4 行中有 1 行重复 (25.00 %)"（第二个 `3`）。
- **适用场景：** 用于 ID 和键字段：重复的键通常意味着连接操作导致行数乘增，或同一文件被读取两次。
- **注意事项：** 空值不会被计数，因此如果键字段必须始终存在，应添加 *不允许为空* 检查规则。检查仅针对当前运行的数据，不考虑目标表中已有的行。对于非常大的输出（超过 500 万个不同键），检查无法完成：以 *错误* 严重程度导致运行失败。
- **严重程度：** 对于用于 upsert 或连接的键字段为 *错误*。

#### 允许的值仅限于（`in_set`）

- **填写方式：** *字段* 和 *允许的值*，用逗号分隔：`paid, refunded`。逗号前后空格会被忽略。
- **判断方式：** 每个非空值必须是列表中的一个。值作为文本进行比较，区分大小写：数字 `1` 匹配 `1`，但 `Paid` 不匹配 `paid`。空值会被忽略。
- **示例：** `status` 使用 `paid, refunded` 时失败： "4 行中 1 行不允许 (25.00 %)" (`lost`)。
- **适用场景：** 用于代码和分类（状态、语言、标签、类别等）：可以捕捉拼写错误、未计划的新值或列偏移。
- **注意事项：** 输入表单时，值中不能包含逗号（使用 YAML，其中 `values` 是一个列表）。布尔字段比较时以 `True` 和 `False`（首字母大写）进行比较。十进制数字按数据中写入的方式进行比较：`1.0` 不匹配 `1`。
- **严重程度：** 如果后续步骤根据该值分支，则为 *错误*；如果新值仅仅是值得注意，则为 *警告*。

#### 在范围内（`range`）

- **填写方式：** *字段* 和 *最小值* 和/或 *最大值*（至少填写一个）。两个限制值都包含在内；留空一个表示“无限制”。
- **判断方式：** 字段中的数字必须至少为 *最小值* 且最多为 *最大值*。以文本形式书写的数字（`"42"`）也计入。非数字值（单词、日期、布尔值）和空值将被**跳过**。
- **示例：** `amount` 设置 *最小值* 为 0，*最大值* 为 1000 时失败： "4 行中 2 行超出范围 (50.00 %)" (-5 和 3000)。
- **适用场景：** 用于有自然限制的值：金额不能为负数，分数在 0 到 1 之间，年龄低于 130，页数高于 0。
- **注意事项：** 因为非数字值会被跳过，所以一个全是文本的字段会通过检查。如果字段必须填写，添加 *永不为空*。日期不能使用此规则进行检查。
- **严重程度：** 对于不可能的值（负数计数）为 *错误*；对于“异常大的”值为 *警告*。

#### 少量空值 (`max_empty`)

- **填写:** *字段* 和 *最大占比 (%)*。
- **判断方式:** 类似于 *从不为空*，但更宽容：当空行占比不超过给定的占比时通过。0% 的行为与 *从不为空* 相同。
- **示例:** `text` 字段有 30% 的空值时通过 ("1 of 4 rows empty (25.00 %)"); 有 10% 的空值时失败。
- **适用场景:** 用于那些应该大多数时候被填充的可选字段（如描述、标题、语言），当空值突然增加时意味着上游出现了问题。
- **注意事项:** 首先查看该字段在数据集的 *Schema* 标签页上的 **空值** 占比，将限制设置在其正常水平之上一点，否则在正常日子里就会失败。
- **严重程度:** 初始为 *警告*；当你知道其正常水平后变为 *错误*。

#### 行数大幅下降 (`max_drop_ratio`)

- **填写:** *最大占比 (%)*：数据可能减少多少。
- **判断方式:** 比较当前运行的行数与同一流程中相同步骤在 **最近一次成功发布的版本** 的行数。当行数减少超过给定占比时失败。行数增长总是可以接受的。如果没有可比较的先前发布运行，则通过："4 行；没有先前发布的运行可供比较"。
- **示例:** 最近一次成功发布的运行有 10 行，当前运行有样本表中的 4 行：减少了 60%。设置为 20% 时失败："4 行，10 行之前：减少了 60.0%（最多 20.0%）"。设置为 70% 时通过。
- **适用场景:** 用于应该大致保持稳定或增长的输出（如每日全量导出、清洗后的语料库）：它可以捕捉到数据源只交付了一半数据，或过滤器突然移除了过多数据的情况。
- **注意事项:**
  - 不要用于 **增量读取**（如水位线）：这些只读取新行，因此行数自然会上下波动。
  - 仅已执行过检查的运行才作为比较对象。在你添加检查后第一次运行会通过；比较从下一次运行开始。
  - 测试运行也会被比较，但它们永远不会成为比较对象。失败的运行也不会成为比较对象：在真实数据下降后，每次运行都会失败，直到数据恢复或你更改限制。
  - 在数据集的 *数据质量* 标签页上，比较是按写入流程和步骤进行的。
- **严重程度:** 初始为 *警告*（下降可能是合理的）；当下降总是意味着数据源出错时变为 *错误*。

#### Text length (`text_length`)

- **Fill in:** *Field* and *Min* and/or *Max* (at least one), in characters.
- **How it decides:** every row's text must have between *Min* and *Max* characters (spaces and punctuation count). A
  row where the field is missing, empty, or not text (a number, a list) counts as length 0, so it fails a *Min*.
- **Example:** `text` with *Min* 3 fails: "2 of 4 rows too short or too long (50.00 %)" (`""` and `"ok"`).
- **Use it** on training and search data: very short samples (`"ok"`, an empty page) teach nothing, very long ones (a
  whole book in one row, binary junk) slow everything down or get cut. Typical values: *Min* 20–200, *Max* the
  longest text your model or index accepts.
- **Pitfalls:** it counts characters, not words or tokens. It cannot measure a conversation (a list): use *Chat
  format* for that field.
- **Severity:** *error* for the *Min* on training text; *warning* for the *Max* until you know your longest documents.

#### Chat format (`chat_format`)

- **Fill in:** *Field*, usually `messages`.
- **How it decides:** every row's field must be a conversation: a **non-empty list** of messages, each an object with
  a `role` and a `content`. The role must be one of `system`, `user`, `assistant`, `tool`, `function` or `developer`
  (lower case). The content must be text or a list of parts. Other keys in a message (`name`, `tool_calls`) are
  allowed.
- **Example:** on `messages` it fails: "3 of 4 rows not a valid chat (75.00 %)". Row 1 is valid; row 2 is an empty
  list, row 3 is plain text (`"Hi"`), row 4 has the role `bot`.
- **Use it** on the output of a step that builds chat (fine-tuning) data, before you publish it: a training job that
  meets one malformed row usually stops, hours later.
- **Pitfalls:** a message whose `content` is `null` (common for assistant messages that only call a tool) fails.
  The check does not look at the order of the messages, nor whether a content is empty. A conversation saved as
  JSON **text** (for example in a CSV cell) is text, not a list, and fails: write chat data as JSON Lines or
  Parquet.
- **Severity:** *error*: a malformed conversation breaks training.

#### 小量个人数据 (`max_pii`)

- **填写内容：** *最大比例 (%)*；以及一个 *字段*，或留空以检查该行中的**所有文本字段**。
- **判断方式：** 统计包含以下内容的行数：
  - 一个 **电子邮件地址** (`name@example.com`)；
  - 一个 **电话号码**：以 `+` 开头的国际号码，或由空格、点、破折号或括号分隔的数字组，例如 `0123 456 789`；
  - 一个 **支付卡号**：13 到 19 位数字，且通过卡号校验和（普通长数字不计，也不包括较长单词中的数字，如哈希或 ID：被 `mask_fields` 以 `hash` 掩码的值会通过）。

  当此类行的比例不超过给定比例时，检查通过。
- **示例：** 当字段为空且比例为 0% 时，检查失败：“4 行中有 1 行包含个人数据（25.00%）”（第 3 行的电话号码）。当比例为 30% 时，检查通过。
- **使用场景：** 在发布离开团队的数据，或模型将从中学习的数据之前使用。
- **注意事项：**
  - 这是一个快速检查，不是保证：它无法检测到姓名或邮政地址。
  - 以三组数字形式书写的数字（如订单号 `120-4500-7781`）看起来像电话号码，会被计数。日期（`2024-01-15`）则不会。
  - 当字段为空时，它会读取该行中的**所有文本**，包括列表和对象（如 `messages` 中的对话），最多深入 8 层。一个包含列表或对象的命名字段也会以相同方式读取。
  - 与一个清理步骤配合使用，以删除或掩码个人数据（例如 `mask_fields`），并将此检查作为安全网保留。
- **严重程度：** 对离开团队的数据，比例为 0% 时为 *错误*；对内部数据，比例较小时为 *警告*。

### Choosing severity

*Error* stops bad data: the run fails and its exported datasets get no new version. *Warning* only tells you. A good start:

| Use *error* for | Use *warning* for |
|---|---|
| things the next step cannot survive: empty output, missing or duplicate ids, broken chat format, personal data in data that leaves your team | "looks unusual": a drop in rows, more empty values than usual, a new category, very long texts |

Change a warning into an error once you know its normal level.

### A warning limit and an error limit in one check

Often you want both: be warned early, fail only when it gets bad. One check can carry **two limits**. Next to the
error limit, fill in the small optional **warn at** box:

| Rule | Error limit | Warn at | Result |
|---|---|---|---|
| *At least N rows* | Min 1 | 1000 | fewer than 1 row fails; 1 to 999 rows warns; 1000 or more passes |
| *Few empty values* `text` | 10 % | 2 % | more than 10 % empty fails; more than 2 % warns |
| *Within a range* `amount` | Min 0, Max 10000 | Max 1000 | below 0 or above 10000 fails; above 1000 warns |

The rules with a warning limit: *At least N rows* (Min), *Few empty values*, *No big drop in rows* and *Little personal
data* (share), *Within a range* and *Text length* (Min and/or Max), and row-condition check rules (share). The other
rules either pass or fail, with no number to set two limits on.

- The warning limit must be reached **before** the error limit: warn at 1000 rows, fail at 1, not the other way round.
  Otherwise the check is refused: "the warning limit must be reached before the error limit".
- A check with a warning limit has severity *error*: the warning limit gives the warnings. The severity select is
  locked while **warn at** is filled in.
- The result says which level was hit: *failed* past the error limit (it fails the run like any error), *warning*
  past the warning limit only (the run goes on), *passed* otherwise. The detail names both limits, for example
  `600 rows (at least 1; warning below 1000)`.

In YAML the warning limit is `warn`, with the same names as `args`: `{ check: min_rows, args: { min: 1 }, warn: { min: 1000 } }`.

### 检查会一起被判断

检查之间也会相互比较，因为它们是在相同的数据上运行的：一个步骤的检查、一个数据集的检查，以及一个步骤的检查与它所写数据集的检查。每个检查都会被编号，并且在你输入时，如果出现问题，会在对应的检查下方显示红色（拒绝）或琥珀色（警告）。保存时也适用同样的规则：流程会显示错误，无法发布或运行，质量标签页也会拒绝保存。

| 两个检查… | 示例 | 结果 |
|---|---|---|
| 是同一个规则重复两次 | *至少 N 行* 1 重复两次；*永不为空* `id` 接着 *少数空值* `id` 0% | 拒绝："检查 2 (min_rows) 重复检查 1"（也适用于其他严重程度：保留一个） |
| 一个是较宽松的，具有相同或较低的严重程度 | *至少 N 行* 1 接着 100；*少数空值* `text` 10%（警告）接着 *永不为空* `text`；*永不为空* `messages` 接着 *聊天格式* `messages`（聊天格式永远不会为空） | 拒绝："检查 1 (min_rows) 没有添加任何内容：检查 2 (min_rows) 更严格且至少同样严重"。除非更严格的检查失败，否则它永远不会失败，而该检查的详细信息已经显示了数值。 |
| 一个是较宽松的，具有**更高的**严重程度 | *至少 N 行* 1（错误）和 1000（警告） | 允许，但会提示："检查 1 (min_rows ≥ 1) 和检查 2 可以合并为一个检查：错误在 1，警告在 1000（一个警告限制）。" 用一个具有**警告限制**的检查替换这对检查。 |
| 无法同时通过 | *允许值* `a, b` 和 `c` 在一个字段上；*文本长度* 最小 50 和另一个最大 10；*允许值* `500, 900` 与 *在范围内* 最大 100；*唯一* 在一个字段上只允许一个值；*聊天格式* 与 *文本长度* 最小 1（列表计为长度 0） | 拒绝："检查 2 (in_set 状态) 与检查 1 (in_set 状态) 矛盾：没有值能同时满足两者" |
| 无法与行数同时通过 | *至少 N 行* 5、*永不为空*、*唯一* 和 *允许值* `a, b` 在一个字段上 | 拒绝：5 行需要 5 个不同的值，但只允许 2 个 |
| 看起来像一个错误 | *允许值* `1, 500` 与 *在范围内* 最大 100（500 永远无法通过）；*在范围内* 在一个 *聊天格式* 字段上（它永远不会看到一个数字） | 警告；保存是允许的 |

一个具有警告限制的检查在这里被视为两个检查（其错误级别和警告级别）；其自身的两个级别永远不会相互比较。具有不同作用域（当前运行的行、整个数据集）的检查查看不同的数据，不会相互比较。一个**预设**会被视为基于其的内置规则，使用其保存的限制；一个**表达式规则**仅会被比较为精确重复（相同的规则、版本和限制重复两次）。

不同字段上的检查永远不会冲突。一个具有容忍比例（`ratio`，YAML）的检查不会被视为与另一个检查矛盾：允许某些行失败。一个步骤的检查和一个数据集的检查如果重复，只会给出一个**警告**（它们属于不同的人，可以分别更改：流程的作者保留自己的保证）；它们之间的矛盾会在双方都拒绝，因为该步骤的每次运行都会失败。

### YAML 中的检查

在一个流程的 YAML 中，一个步骤的检查是在 `checks` 下的列表。每个检查包含 `check`（YAML 名称）、`args`，可选的严重程度 `severity`（默认为 `error`，或 `warn`），以及可选的警告限制 `warn`。一个份额是一个分数：`0.05` 表示 5%。一个检查规则使用 `rule` 和 `version` 代替 `check`（参见 *YAML 中的检查规则*）。

```yaml
steps:
  clean:
    operator: my_cleaner
    inputs: [read]
    checks:
      - { check: min_rows, args: { min: 1 }, warn: { min: 1000 } }
      - { check: not_null, args: { field: id } }
      - { check: unique, args: { field: id } }
      - { check: in_set, args: { field: status, values: [paid, refunded] } }
      - { check: range, args: { field: amount, min: 0 } }
      - { check: max_empty, args: { field: text, ratio: 0.05 }, severity: warn }
      - { check: max_drop_ratio, args: { ratio: 0.2 }, severity: warn }
      - { check: text_length, args: { field: text, min: 20, max: 20000 } }
      - { check: chat_format, args: { field: messages } }
      - { check: max_pii, args: { ratio: 0 } }
```

每个检查所需的参数：`min_rows` 需要 `min`；`max_empty`、`max_drop_ratio` 和 `max_pii` 需要 `ratio`；`range` 和 `text_length` 需要 `min` 或 `max`；除 `min_rows`、`max_drop_ratio` 和 `max_pii` 以外的所有参数都需要 `field`；`in_set` 需要 `values` 作为包含至少一个值的列表。限制必须是有效的：`min` 不能高于 `max`，并且对于 `min_rows` 和 `text_length`，必须是整数且不能为负数。规则未读取的参数会被拒绝而不是被忽略（例如在 `min_rows` 上使用 `max`：没有“最多 N 行”的规则）。包含检查缺少其中一个参数（或有无效限制）的流程会显示错误，无法发布或运行；数据集的“数据质量”标签拒绝保存该数据集。

提示（仅适用于 YAML）：将 `ratio` 添加到 `not_null`、`unique`、`in_set`、`range`、`text_length` 或 `chat_format` 中，使其具有容忍性，例如“少量空值”：此时检查会通过，只要不良行的比例不超过 `ratio`。

数据集的检查具有相同的格式，还可以选择一个 `scope`：`run`（本次运行的行，默认值）或 `dataset`（整个数据集）。您在“备份与迁移”文件中以这种方式查看它们：

```yaml
checks:
  - { check: unique, args: { field: order_id }, scope: dataset }
  - { check: min_rows, args: { min: 1 }, warn: { min: 1000000 }, scope: dataset }
  - { check: max_empty, args: { field: note, ratio: 0.1 }, warn: { ratio: 0.02 } }
```

## 检查规则：预设规则和表达式规则

内置的十条规则涵盖了常见情况。当您的团队需要重复使用相同的检查，或者现有规则无法覆盖某些情况（例如“当`status`为`paid`时，`amount`永远不会为负”、“至少一半的订单是已支付的”），请创建一个**检查规则**，并在任意检查列表中选择它。检查规则在**数据质量 → 检查规则**中列出。

### 检查规则页面

列表显示每条规则的**名称**、**类型**、定义、版本、**所有者**（包括共同编辑者）、上次**更新时间**以及**描述**。您可以按类型、官方或自定义规则、以及规则所属人进行筛选。点击一条规则可查看该规则、其版本以及它被使用的位置。**新建检查规则**可创建一条新规则。

有三种类型：

| 类型 | 说明 | 使用该规则的检查的限制 |
|---|---|---|
| **预设规则** | 一种内置规则，带有保存的参数，例如在`note`字段中10%的空值，2%时发出警告 | 无：预设规则保存了这些参数；检查选择严重程度和范围 |
| **行条件** | 每一行必须满足的条件：`amount >= 0` | 可能失败的行占比（默认为0%）和警告占比 |
| **数据集条件** | 对整个数据集的一个条件：`count() >= 1000` | 无：该条件为真或假 |

在检查列表中，规则选择被分组为**内置规则**、**官方规则**和**自定义规则**；检查下方会显示规则的描述作为帮助信息。请为选择该规则的人编写描述：它检查了什么，为什么需要它。

### 预设

预设是在一个自定义名称下（如：`order-key-unique`、`notes-mostly-filled`）预填充参数的内置规则。它还可以包含一个警告阈值和整个数据集的范围（一个检查在数据集上可能选择另一个范围；在步骤上，预设始终查看该步骤的行）。当阈值需要更改时，只需更改一次预设（生成一个新版本），而不是每次检查都更改。

### 行条件

行条件的写法类似于 *filter_records* 步骤的 `where`：**字段 比较 值**，使用 `and` 和 `or` 连接（`and` 优先级更高；没有括号）。

- 比较操作符：`<`, `<=`, `>`, `>=`, `==`, `!=`, `in [ … ]`, `not in [ … ]`, `contains`。
- 值：数字（`0`，`2.5`），带引号的文本（`'paid'`），`true`，`false`，`null`，列表（`['paid', 'refunded']`）。
- 如果字段缺失，该行在所有比较操作符中都会失败，除了 `==` 和 `!=`。流程参数（`params.x`）不能使用：规则不是流程的一部分。

检查会统计不满足条件的行数，并在这些行的比例不超过检查设置的阈值时通过（0%：所有行都必须满足条件）。在示例表格中：

| 条件 | 结果 |
|---|---|
| `amount >= 0` | 失败： "4 行中有 1 行不满足条件（25.00 %)"（第 2 行，-5） |
| `amount >= 0 and amount <= 1000` | 失败： 4 行中有 2 行（-5 和 3000）不满足条件 |
| `status in ['paid', 'refunded'] or amount < 100` | 通过，比例为 25 % 或更高：只有第 4 行（`lost`，3000）不满足条件 |

### 数据集条件

数据集条件是对整个数据的一句话描述，由**聚合函数**构建而成：

| 聚合函数 | 提供的信息 | 在示例表上 |
|---|---|---|
| `count()` | 行数 | 4 |
| `count_distinct(f)` | `f` 中不同非空值的数量 | `count_distinct(id)` = 3 |
| `null_count(f)` | `f` 为空的行数 | `null_count(text)` = 1 |
| `sum(f)`, `avg(f)`, `min(f)`, `max(f)` | 对 `f` 中的数字进行计算（文本形式的数字会被计算；其他值会被忽略） | `sum(amount)` = 3155, `max(amount)` = 3000 |
| `share(row condition)` | 满足行条件的行占比，范围在 0 到 1 之间 | `share(status == 'paid')` = 0.5 |

可以使用数字、`+ - * /`、比较运算符（`<`, `<=`, `>`, `>=`, `==`, `!=`）、`x between a and b`、`and`、`or`、`not` 和括号进行组合。示例：

| 条件 | 在示例表上 |
|---|---|
| `count() >= 1000` | false: 4 行 |
| `count_distinct(id) == count()` | false: 4 行中有 3 个不同的 id（id 3 出现了两次） |
| `null_count(text) / count() < 0.3` | true: 4 行中有 1 行为空 |
| `share(status == 'paid') between 0.5 and 1 and avg(amount) < 2000` | true: 0.5，且平均金额为 788.75 |

结果的详细信息会显示每个聚合函数的值，例如 `count_distinct(id) = 3, count() = 4: false`。如果某个聚合函数没有值（例如字段中没有数字的平均值，或没有行满足条件的占比），则所有与之比较的条件都会为 false，除以零也会导致条件为 false。

表达式是通过一个小型解析器进行**读取**的，而不是作为代码运行：只有上述提到的词语会被理解。在输入时，编辑器会显示表达式是否读取正确，或者在何处停止，并在位置下标出提示：“在位置 1 处未知函数 'size'（请使用 count(), count_distinct(), …）”。保存时也会显示相同的提示信息。

在表级别的作用域下，对于 SQL 数据源中的表，行条件和数据集条件会在数据库内部像内置规则一样进行评估。

### 版本

对规则定义的每次更改（预设规则和限制，或表达式）都会生成一个**新版本**；仅更改描述不会生成新版本。检查会存储规则的名称**和**其保存时的版本，因此更改永远不会静默地影响检查。当存在新版本时，检查编辑器会显示**更新到 vN**：点击它以使用最新版本，然后保存。规则页面会列出所有版本，包括谁创建的以及何时创建的。

### 谁可以做什么

与算子类似：

- **工程师**和管理员可以创建检查规则。创建者是**所有者**。
- 所有者、所有者选择的**协作者**以及管理员可以更改规则。
- **管理员**可以将规则标记为**官方**（已审核并推荐给所有人）或移除该标记。只有管理员可以更改或删除官方规则。
- 所有可以编辑检查的人都可以**使用**任何规则；查看者可以看到这些规则。
- 只有在没有任何检查使用该规则时，规则才可以被**删除**（由其所有者或管理员删除）：不包括数据集的检查，也不包括任何流程的最新发布版本或工作副本。规则页面会在**被使用**下列出这些信息。

创建、更改、标记为官方和删除规则的操作都会记录在审计日志中（`check_rule.create`，`check_rule.update`，`check_rule.official`，`check_rule.delete`）。检查规则会包含在**备份与迁移**文件中，包含其所有版本。

### YAML 中的检查规则

使用规则的检查包含 `rule` 和 `version` 而不是 `check`：

```yaml
checks:
  - { rule: order-key-unique, version: 2 }                                   # a preset: only severity and scope
  - { rule: amount-not-negative, version: 1, args: { ratio: 0.01 }, warn: { ratio: 0 } }  # a row condition
  - { rule: mostly-paid, version: 1, severity: warn, scope: dataset }        # a dataset condition
```

一行条件接受 `args: { ratio }`（允许失败的行占比，未指定时为 0）和其下方的 `warn: { ratio }`。预设和数据集条件不接受 `args` 或 `warn`。保存时，如果规则名称不存在或版本不存在，则会被拒绝。

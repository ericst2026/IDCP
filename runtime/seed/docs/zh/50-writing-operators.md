# 编写算子
<!-- translation: source=194031ffc3f6c508 machine -->

一个算子是一个为**一个项目**（或一个批次）编写的 Python 类。它**不包含 Ray 代码**：平台会为你读取每个项目的输入，在多个工作节点上同时调用你的方法，存储你返回的结果，并跟踪每个项目（重试、缓存、血缘）。

本页首先有一个简短的教程，然后是参考内容：声明、参数、`ctx` 提供的功能、每种形状的一个示例、包、版本、缓存和测试。有关 IDCP 提供的算子，请参阅 [标准算子](/docs/standard-operators)。

## 教程：你的第一个算子

一个 20 分钟的引导流程，从零开始：用 Python 编写自己的步骤逻辑，将其用于从 [你的第一个流程](/docs/your-first-flow) 中的流程，然后使用一个工作副本安全地改进它。你需要 **工程师** 角色。

它会做什么：对于每个由 `file_info` 描述的文件，它会判断该文件是**小文件**还是**大文件**，你可以为每个步骤设置一个大小限制。

```
files ──▶ info ──▶ size ──▶ summary
                 (your operator)
```

### 1. 编写

1. **算子 → 新建算子**。编辑器打开：左侧是代码，右侧是算子的详细信息。
2. 将代码替换为：

```python
from flowsdk import Operator, param

class SizeClass(Operator):
    """Labels each file small or large by its size."""
    input_kind = "json"          # the step before gives JSON (file_info's result): you get a dict
    output_ext = ".json"         # what you return is stored as JSON
    params = {
        "limit_kb": param(100, description="Files bigger than this many KB are large"),
    }

    def process(self, info, ctx):
        kb = round(info["size"] / 1024, 1)
        return {"size_kb": kb, "size_class": "large" if kb > self.p["limit_kb"] else "small"}
```

3. 在右侧：**名称** `size_class`，**版本** `0.1.0`，**形状** `map`（一个输入，一个输出结果）。**类** 留空（代码中的唯一类已使用）。编写一个**描述**：它会显示在调色板和算子页面上，并用于搜索。（文档字符串只是一个注释，供代码读者参考；而**描述**字段，或类属性 `description = "..."`，才是 IDCP 显示的内容。）**文档链接**是可选的：人们在哪里阅读关于该算子的信息，可以是文档页面（`/docs/<page>#<section>`）或网页地址（`https://…`）。在算子列表和算子页面上的**文档**按钮会打开该链接。与描述一样，它立即生效，不属于某个版本；标准算子有一个。
4. 点击**检查**：它会读取代码而不会运行它，并显示它找到的内容（形状、输入类型、`limit_kb` 参数），或显示错误（拼写错误、缺少 `process`、`shape` 或 `input_kind` 不存在）。发布时会拒绝相同的问题。
5. 点击**发布 size_class@0.1.0**。算子页面打开：它是**自定义**的（属于你）且版本 0.1.0 存在。

逐行说明：

| 行 | 原因 |
|---|---|
| `input_kind = "json"` | 平台会为你读取上一步的输出并解析它：`info` 是一个字典。其他类型：`text`、`records`、`file`（见下方的**声明**） |
| `params = {...}` | 显示在步骤的**参数**标签页上；通过 `self.p["limit_kb"]` 读取 |
| `process(self, info, ctx)` | 每个项目调用一次，在多个工作节点上同时运行。不涉及文件循环，不使用 Ray 代码 |
| `return {...}` | 存储为项目的输出。`size_kb` 和 `size_class` 是小值，因此它们也变为项目的**字段** |

### 2. 在流程中使用它

1. 打开 `my-first-flow`（从 [Your first flow](/docs/your-first-flow)）。
2. 选择 `info`，按下 **Ctrl+K**，输入 `size class`，按 Enter。新的步骤会添加在 `info` 之后。将其重命名为 `size`。
3. 新的步骤位于 `info` 和空之间：从 `size` 的底部拖动到 `summary` 的顶部，并删除旧的箭头 `info → summary`（点击它，按 Delete 键）。现在顺序为 `files → info → size → summary`。
4. 点击 `size`，打开 **参数**：`limit_kb` 显示为 `100`。将其设置为 `50`。
5. **保存**，**运行**。`files` 和 `info` 会被 **复用**（它们没有变化）；只有 `size` 和 `summary` 会运行。
6. 在运行页面，**项目**，选择一个 `size` 的项目：其输出为 `{"size_kb": 74.2, "size_class": "large"}` 以及其字段。

字段非常有用：选择 `summary`，**输入**，并将 `group_by` 设置为 `size_class`：现在摘要将按 **类别** 进行（小文件一个结果，大文件一个结果）。

### 3. 安全地进行更改：工作副本

你想要标签 `medium` 也。在你尝试的过程中，使用 `size_class` 的流程不应中断。

1. 在算子页面，**编辑**。更改 `process`：

```python
    def process(self, info, ctx):
        kb = round(info["size"] / 1024, 1)
        limit = self.p["limit_kb"]
        label = "small" if kb <= limit / 2 else "medium" if kb <= limit else "large"
        return {"size_kb": kb, "size_class": label}
```

2. 点击 **保存**（磁盘图标）。因为一个运行已经使用了 0.1.0（步骤 2），保存会将你的更改保存为算子的 **工作副本**：不会创建新版本，且每个流程仍然使用 0.1.0。（如果还没有运行使用过最新版本，保存会直接更新该版本：请参见下方的 **编辑、测试、发布** 部分。）
3. 测试一下：在 `my-first-flow` 中，选择 `size`，点击 **逻辑** 选项卡，将 **版本** 设置为 `draft`。**保存**，然后 **运行**（在运行对话框中，**示例** `3` 只运行三个文件：fast）。检查这些项目。
4. 如果有问题？可以编辑、保存、再次运行，随时进行。想要放弃？在编辑器中点击 **丢弃工作副本**。
5. 当它运行正常时：**发布 size_class@0.1.1**（编辑器会建议下一个版本；在 **更改内容** 中填写你所做的更改）。
6. 在流程中，将该步骤的 **版本** 恢复为空（= 最新版本，现在是 0.1.1）。**保存**。

使用 `draft` 的流程可以运行，但不能被 **发布**：发布流程仅使用已发布的算子，因此没有人安排的运行会依赖仍在编辑的内容。

### 4. 如果某个版本有问题

在算子页面上，**撤销**（Yank）一个版本：新的运行将拒绝使用它，且设置为“最新”的流程将回退到之前的版本（**取消撤销**（Un-yank）可以恢复它）。修复代码并发布下一个版本。**被流程使用**显示哪些流程使用了该算子；**被运行使用**显示每个版本被哪些运行使用（以及它们发布了什么），这样你可以知道需要重新计算什么。

也可以在流程中**内联**（Inline）编写单个流程的特殊逻辑：参见 [构建流程](/docs/building-flows) 中的 **内联逻辑**，以及下方的 **内联逻辑还是算子？**。

## 算子的结构

```python
from flowsdk import Operator, param          # the only module you import from the platform

class WordCount(Operator):
    """Counts the words of a text file."""   # a comment for readers of the code
    description = "Counts the words of a text file."   # shown in the palette (or fill the editor's Description)
    input_kind = "text"                      # the platform reads the file and gives you a str
    output_ext = ".json"                     # what you return is stored as JSON
    params = {                               # settings the flow designer fills in (Params tab)
        "min_len": param(1, description="Shortest word counted"),
    }

    def setup(self, ctx):                    # once per worker before any item: load models, open clients
        self.seen = 0                        # (never use this to share results between items)

    def process(self, text, ctx):            # called for each item
        words = [w for w in text.split() if len(w) >= self.p["min_len"]]
        return {"words": len(words), "chars": len(text)}
```

一个项目 `notes/2026/a`（文件 `notes/2026/a.txt`）会发生以下情况：
1. 平台将文件作为文本（`input_kind = "text"`）读取，并调用 `process(text, ctx)`。
2. 你返回一个字典；它会被存储为 `…/<step>/notes/2026/a.json`。
3. 字典中的小数字（`words`、`chars`）会成为项目的**字段**：后续步骤可以使用 `when: words > 100` 来判断。

项目的**键**（`notes/2026/a`）在每一步中都保持不变。你的输出会以该键和你的 `output_ext` 存储在步骤文件夹下，因此后续步骤会镜像输入文件夹的树状结构。

## 声明

声明是**类属性**。所有声明都是可选的；默认值在第二列中。

| 属性 | 默认值 | 含义 | 可选值 |
|---|---|---|---|
| `shape` | `map` | 项目如何通过该步骤流动 | `map`、`split`、`merge`、`aggregate`、`sink`；源步骤继承自 `SourceOperator`（形状为 `source`） |
| `input_kind` | `file`（源步骤为 `none`） | `process` 接收的内容 | `file`：一个 `Item` 处理句柄（尚未读取内容）；`text`：字符串；`json`：字典/列表；`records`：行字典列表（JSON、JSONL、CSV、Parquet、数据库页面） |
| `output_ext` | `.json` | 存储输出的扩展名 | `.json`、`.md`、`.parquet` 等，或 `"same"`（保留输入的扩展名） |
| `params` | `{}` | 步骤的设置 | `{"name": param(default, description=…, enum=[…])}`；通过 `self.p["name"]` 读取 |
| `resources` | 1 个 CPU，无 GPU | 每个任务在集群上预留的资源 | `{"num_cpus": 2}`、`{"num_gpus": 1}`、`{"memory": 4_000_000_000}`、`{"num_gpus": 1, "gpu_memory_gb": 16}` |
| `requirements` | 无 | 工作节点安装的 pip 包 | `["pypdf==4.3.1"]`（在编辑器的**依赖项**框或 `operator.yaml` 中设置，不在类中设置） |
| `deterministic` | `True` | 相同输入是否产生相同输出？ | 对于 LLM、网络调用和任何随机内容，设置为 `False`：不缓存 |
| `description`、`category` | | 在注册表中显示 | 编辑器的**描述**（或 `operator.yaml` 中的描述）优先于类属性；`category` 用于对算子进行分组 |
| `name`、`version` | | 仅用于信息展示 | 实际起作用的名称和版本是编辑器中的字段（或 `operator.yaml` 中的字段） |

### 形状

根据输入和输出的项目数量选择形状。流程中的一个步骤可以覆盖形状，但通常使用算子的默认形状。

| 形状 | 输入 → 输出 | 典型用途 |
|---|---|---|
| `map` | 1 个项目 → 1 个输出 | 转换、清理、评分、提取 |
| `split` | 1 个项目 → 多个子项目 | 将文档切分成块，将表格分成部分 |
| `merge` | 1 个父项的子项 → 1 个输出 | 将块重新组合成一个文档 |
| `aggregate` | 所有项目（或一个 `group_by` 组）→ 1 个输出 | 总计、一个合并后的表格、去重 |
| `sink` | 1 个项目 → 一个收据 | 写入数据库、上传、发布 |
| `source` | 无输入 → 多个项目 | 列出文件、分页读取数据库 |

参见下方的 **编写方法** 和 **每种形状的一个示例**。

### input_kind：你的方法接收什么

| `input_kind` | 你得到 | 用于 | 注意事项 |
|---|---|---|---|
| `file` | 一个 `Item` 处理器：直到你请求才读取内容 | 二进制文件（PDF、图片、zip）、大文件、仅复制的文件 | 使用 `item.open()` 或 `item.rows()` 进行流式读取；`item.read_bytes()` 会加载整个文件 |
| `text` | 文件解码为 UTF-8（`str`） | 文本和 Markdown | 整个文件在内存中；非 UTF-8 文件会导致项目失败 |
| `json` | 解析后的 JSON（`dict` 或 `list`） | 早期步骤的结果（大多数为 JSON） | 整个文件在内存中 |
| `records` | 一个行字典的 `list` | 小型和中型表格（JSON、JSON Lines、CSV、Parquet、ORC、数据库分页） | 整个表格在内存中；CSV 值以文本形式到达。对于大表格，请使用 `file` + `item.rows()` |

对于 `records`，格式由文件扩展名决定；如果没有扩展名，则通过文件的前几个字节识别 Parquet 和 ORC，然后是 JSON，然后是 JSON Lines，最后是 CSV（分隔符会被猜测为 `,`、`;`、制表符 `|`）。

### output_ext

The extension of what the platform stores for you. `"same"` keeps the input's extension (`.bin` when it has none). You can also choose the extension **per item**: return `Output(data, ext=".csv")`.

Some standard operators set the extension from a parameter: they assign `self.output_ext = self.p["ext"]` in `__init__`. That works at run time; the operator's page still shows the class value.

### Parameters: `param(...)`

```python
from flowsdk import param

params = {
    "limit_kb":  param(100, description="Files bigger than this many KB are large"),
    "mode":      param("drop", description="What to do with bad rows", enum=["drop", "mark", "fail"]),
    "fields":    param([], description="Fields to check (empty: all)"),
    "threshold": param(None, type="number", description="Optional cut-off"),
}
```

`param(default, *, type=None, description="", enum=None)`:

| 参数 | 含义 |
|---|---|
| `default` | 当步骤未设置值时的默认值 |
| `type` | 值的类型。若未指定，则从默认值推断：`True`/`False` → `boolean`，`3` → `integer`，`0.5` → `number`，`[]` → `array`，`{}` → `object`，其他情况（文本、`None`）→ `string`。当默认值为 `None` 时需显式指定 |
| `description` | 在 **参数** 选项卡中显示的帮助文本 |
| `enum` | 允许的值：参数选项卡中显示为下拉列表（适用于任何类型，包括数字） |

**参数** 选项卡中显示每种类型的样式：`boolean` 显示为复选框，`integer`/`number` 显示为数字框，`array`/`object` 显示为 JSON 框，带有 `enum` 的参数显示为下拉列表，其他文本参数显示为文本框。

通过 `self.p["name"]` 读取值：步骤的值或默认值。每个值也可以是运行参数：`${params.name}`（详见 [构建流程](/docs/building-flows) 中的 *运行参数*）。

常见问题：

- **使用列表作为列表参数的默认值。** 应使用 `param([])`，而不是 `param("")`：否则参数选项卡会显示为文本框。
- **未知名称会被拒绝。** 设置一个操作符未声明的参数会导致流程检查失败（*未知参数(s) …*）。仅在新版本中重命名参数，并更新流程。
- **默认值 `0` 会被视为整数。** 对于小数如 `0.5`，应将默认值写为 `0.0`。
- **不要在 `process` 中更改 `self.p`。** 它是工作线程中所有项目的共享值。

### Declarations are read without running your code

When you click **Check**, publish a version or save a flow, IDCP reads the declarations **statically**: it parses the file and never runs it (the server never runs operator code). So a declaration must be something that can be read without running Python.

| Allowed | Example |
|---|---|
| plain values: text, numbers (also `-1`, `4_000_000_000`), `True`/`False`/`None`, lists, tuples, dicts | `output_ext = ".md"`, `resources = {"num_gpus": 1}` |
| `param(...)` calls whose arguments are allowed values | `param(100, description="…")` |
| names of **module-level constants** assigned a plain value (a constant may use an earlier constant) | `FORMATS = ["jsonl", "csv"]` then `param("jsonl", enum=FORMATS)` |
| several attributes on one line | `shape, input_kind = "aggregate", "records"` |

| Not allowed (not read) | Example | Write instead |
|---|---|---|
| arithmetic and other computed values | `{"memory": 4 * 1024**3}` | `{"memory": 4_294_967_296}` |
| function calls other than `param` | `param(sorted(WORDS))`, `list(range(5))` | `param(["a", "b"])` |
| names imported from another module | `from .consts import FORMATS` | define the constant in the same file |
| attributes inherited from a base class | `class A(MyBase)` where `MyBase` sets `shape` | repeat the declarations in the class itself |
| f-strings, comprehensions, class attributes of other classes | `param(f"{X}-x")` | a plain value |

**`params` must be readable completely.** One computed value inside it is refused: *params['limit'] (line 12): only plain values, param(...) and module-level constants can be read without running the code*. **Check**, publishing and uploading then fail until you write it as a plain value. **Other attributes that cannot be read are skipped without an error:** a skipped `shape` falls back to `map`, `input_kind` to `file`, `output_ext` to `.json`. So after every change, click **Check** and make sure it lists your shape, input kind and every parameter.

At run time the worker imports your class normally, so computed values outside `params` do work there; only what the platform shows and checks comes from the static reading.

### 资源

`resources` 是步骤中一个任务在集群上预留的资源：`num_cpus`（默认 1），`num_gpus`（默认 0），`memory`（字节），以及 `gpu_memory_gb`：模型需要的空闲 GPU 内存，在 `setup()` 之前进行检查，这样如果另一个程序正在使用 GPU，该步骤会显示明确的信息而不是内存不足错误。步骤的 **资源** 设置会覆盖算子的设置。只有在代码使用 GPU 时才预留 GPU：任务会等待直到有一个空闲 GPU 的工作节点可用。详见 [在 Ray 上运行](/docs/running-on-ray)。

### 依赖项

*依赖项* 是您的算子所需的额外 Python 包：在编辑器的 **依赖项** 框中每行一个（或在 `operator.yaml` 中的 `requirements:`），写法与 `pip install` 相同，例如

```
omegaconf==2.4.0
regex==2024.11.6
```

没有需要按的按钮，也不需要手动安装任何内容：你列出包，IDCP在你发布时检查它们，当步骤运行时，Ray会在工作节点上安装缺失的包。

**1. 当你发布（或点击检查）时，IDCP会检查Ray集群上的每个包**，并显示以下结果之一：

| 结果 | 含义 | 会发生什么 |
|---|---|---|
| **在镜像中** | 工作节点已经有符合的版本（版本号会显示） | 不会安装：步骤会立即开始 |
| **将被安装** | 包服务器上有该包 | 第一次需要该包时，会在每个工作节点上安装（见下文） |
| **与Ray冲突** | 它会更改Ray或IDCP自身运行的包版本：`numpy`, `pyarrow`, `pandas`, `pydantic`, `grpcio`, `protobuf`, `ray`… | 拒绝：使用镜像中已有的版本（消息中会显示），或请管理员更改镜像 |
| **不在包索引中** | 包服务器上没有该包或版本 | 拒绝：请更正包名或版本，或请运行包服务器的人添加该包 |
| **冲突** | 包需要的其他包版本无法兼容 | 拒绝：pip的消息会说明哪些包冲突 |
| **无效** | 不是pip能理解的依赖项，或是一个链接或文件（`pkg @ https://…`） | 拒绝：请使用`name==version`格式 |
| **不适用于工作节点** | 它的标记不适用于Linux工作节点，例如`pywin32; sys_platform == "win32"` | 忽略 |

被拒绝的依赖项会阻止发布，并显示原因，且不会保存任何内容。你的包所需的其他包也会被检查，结果会以*Also installed*（同时安装）的形式列出。如果无法连接到集群，发布仍会继续进行，操作符页面会显示依赖项**未被检查**。

**2. 当一个步骤在Ray上运行时**，如果所有包都*在镜像中*，则不会安装任何内容。否则，每个工作节点在第一次运行该步骤时，会为该步骤创建一个独立的Python环境，从**包服务器**（由管理员设置的公司内部pip服务器；详见[Running on Ray](/docs/running-on-ray)）安装这些包，并保留该环境。每个工作节点上的第一个批次会等待这个过程（几秒到几分钟）；后续批次和运行会立即开始。每个操作符都有自己的环境，因此两个操作符可以使用同一库的不同版本，而不会互相干扰或影响Ray。

**检查的结果会保留在操作符页面上**（声明 → 依赖项），适用于每个版本。

内联步骤逻辑（在步骤的**属性**中编写的代码）也有一个依赖项框。当步骤运行时，它会以相同的方式安装，但不会预先检查：对于任何超出快速测试的内容，请将其作为操作符处理。

最佳实践：

- **固定版本**（`==`）：库的新版本不应在不通知的情况下改变你的结果。
- 优先使用镜像中已有的包：点击**检查**，当一个包显示为*在镜像中*并带有版本号时，请固定该版本。
- 将重型库**导入到**`setup`或`process`中，而不是文件顶部，这样缺少库时只会为该步骤提供明确的错误信息。
- 使用步骤策略`local`（无Ray）时，不会安装任何内容：库必须已经存在于机器上。
- 非常大的库（例如`torch`）、多个操作符共享的库，以及需要Linux系统包或GPU构建的库，应放入**工作节点镜像**中：请请求管理员处理。一旦这些库被放入镜像，检查会显示它们为*在镜像中*，运行时不会安装任何内容。

### 你可以返回的内容

| 返回类型 | 存储为 |
|---|---|
| `str` | 文本文件 |
| `bytes` | 原始字节 |
| `dict` / `list` | JSON（字典的小值变为字段项，详见下文） |
| `Output(data, fields={...}, ext=".csv")` | `data` 如上所述，包含你自定义的字段和扩展名 |
| `Written(uri, sha, fields)` | 不做任何存储：你自行写入文件（用于巨大输出） |

`Output` 来自 `flowsdk`（`from flowsdk import Output`）。`Written` 通过 `from idfp.runtime.host import Written` 导入；你很少需要直接使用它，因为 `TableWriter.store(...)` 会为你返回一个。

```python
from flowsdk import Operator, Output

class ToCsv(Operator):
    input_kind = "records"

    def process(self, rows, ctx):
        lines = ["id,amount"] + [f'{r["id"]},{r["amount"]}' for r in rows]
        return Output("\n".join(lines) + "\n", fields={"rows": len(rows)}, ext=".csv")
```

### 项目字段

字段是关于项目的细微事实，存储在运行的账本中（而不是文件中）。流程条件（`when: score < 0.7`）、`group_by`、查找和质量检查会使用它们，运行页面也会显示它们。

- 从返回的 **dict** 中：每个值如果是数字、`True`/`False` 或最多 64 个字符的文本，都会成为字段。键名为 `text` 的情况永远不会成为字段；列表和嵌套的 dict 也永远不会成为字段。
- 从 `Output(..., fields={...})` 和 `Written(..., fields={...})`：你提供的字段（通过 `Output`，添加到数据的字段中）。
- 返回列表、文本或字节不会生成字段；使用 `Output` 来添加一些字段。

保持字段简短：计数、评分、标签、标志。长值应存储在输出文件中。

### `ctx` 提供的内容

`ctx` 是每个方法的第二个参数。你代码中所有接触的内容（除了输入）都通过它进行处理。

| | |
|---|---|
| `ctx.run_id`, `ctx.step_id` | 当前的位置 |
| `ctx.run_root` | 运行的工作文件夹，例如 `idfp://warm/runs/<run id>` |
| `ctx.params` | **运行**的参数（一个 dict）。使用 `${params.name}` 的步骤参数通常更清晰：步骤会显示它使用的值 |
| `ctx.output_uri(key, ext)` | 此步骤存储项目输出的位置：`<run root>/<step>/<key><ext>` |
| `ctx.storage` | 读取和写入平台存储（见下文） |
| `ctx.datasource(name)` | 连接到已注册的数据源 |
| `ctx.secret(name)` | 一个秘密值 |
| `ctx.log` | 一个日志记录器（`ctx.log.info("…")`）：消息会出现在工作节点日志中 |
| `ctx.seed(key)` | 为本次运行、步骤和键固定的数字：用于可重复的随机性（`random.Random(ctx.seed(item.key))`） |
| `ctx.model_cache` | 工作节点上的一个文件夹，用于下载模型 |
| `ctx.lookup` | 该步骤的 **查找**（输入 → 查找），见下文；如果没有查找则为 `None` |

**`ctx.lookup`** 是另一个步骤的已完成结果，它在步骤的 **输入** 标签页中选择（见 [构建流程](/docs/building-flows) 中的 **使用另一个步骤的结果（查找）**）：

- **匹配组或字段**：一个 dict，该项目的查找结果（`ctx.lookup.get("threshold")`），与条件中读取的 `lookup.threshold` 值相同；当没有匹配时为 `{}`。在 `process_batch` 中，`ctx.lookups` 是批次的列表，顺序与值相同。
- **匹配所有**：查找步骤中的每个项目，每个工作节点加载 **一次** 并保留（也适用于 `setup`）。`ctx.lookup.items()` 提供 `Item` 处理程序（`key`、`uri`、`fields`；像输入一样读取它们），`ctx.lookup.get(key)` 获取其中一个，`ctx.lookup.records()` 获取每个项目的每一行（表格），`ctx.lookup.index("customer_id")` 通过一个字段以文本形式查找这些行，如 `{"17": [row, …]}`。最多 500,000 行和 200 MB。

```python
class AddSegment(Operator):
    input_kind = "records"                     # the rows of one item

    def process(self, rows, ctx):              # the step has lookup: {step: customers, match: all}
        customers = ctx.lookup.index("customer_id")
        return [{**r, "segment": (customers.get(str(r["customer_id"])) or [{}])[0].get("segment")} for r in rows]
```

**`ctx.storage`** 与 `idfp://<backend>/<path>` 地址配合使用：

| 方法 | 功能 |
|---|---|
| `read_bytes(uri)`, `read_text(uri)` | 读取整个文件（仅限小文件） |
| `open(uri, "rb")` / `open(uri, "wb")` | 获取文件对象，用于流式处理 |
| `exists(uri)`, `info(uri)` | 检查文件是否存在；获取大小和详细信息 |
| `local_copy(uri)` | 获取一个真实的本地路径，供需要本地路径的库使用 |
| `write_atomic(uri, data)` | 写入字节；读者永远不会看到半成品文件。返回 SHA-256 哈希值 |
| `write_file_atomic(uri, local_path)` | 以相同方式上传本地文件 |
| `write_stream(uri, fileobj)` | 从打开的文件对象分块复制 |
| `copy(src, dst)` | 流式复制文件；返回 SHA-256 哈希值 |

仅在 `ctx.output_uri(...)` 下进行写入（或 `ctx.step_dir`，即步骤的文件夹：当流程设置输出文件夹时，即为该文件夹；否则为 `<run_root>/<step id>`）。在其他位置写入会跳过血缘追踪和重试机制；如需发布文件，请使用 `publish_files` 或 `datasource_upload` 算子。

**`ctx.datasource(name)`** 打开一个已注册的数据源。步骤必须在 **uses** 中声明该名称（输入 → *此步骤代码打开的数据源*），除非它是该步骤自己的 `datasource` 参数；否则会报错 *必须在 `uses` 中声明数据源 …*。连接的方法取决于系统类型（`partitions` + `read` 用于行数据，`write(spec, rows)`，`list_files`，`read_bytes`，`write_bytes` 等）。在 `setup` 中打开，当每个项目都需要它时。

**`ctx.secret(name)`** 返回管理员提供给工作节点的密钥，作为环境变量 `IDFP_SECRET_<NAME>`（名称全大写）。缺少密钥会引发错误。永远不要返回密钥或将其写入日志。

### 读取输入：`Item` 和 `Group`

使用 `input_kind = "file"` 会得到一个 `Item`：

| | |
|---|---|
| `item.key`, `item.uri` | 项目键和其数据地址 |
| `item.meta`, `item.fields` | 来自早期步骤的小型事实信息（大小、扩展名、行数等） |
| `item.read_bytes()`, `item.read_text()`, `item.read_json()` | 整个内容 |
| `item.open("rb")` | 文件对象，用于流式传输字节 |
| `item.rows()` | 表的行，流式传输（CSV、JSON Lines、Parquet、ORC、JSON、数据库页面）：适用于内存之外的大型表 |
| `item.local_path()` | 本地文件路径（当需要时下载到节点） |

聚合操作会得到一个 `Group`（`group.key`, `group.count`, `group.by`, `group.value`）：`group.items()` 会将每个成员作为 `Item` 返回，`group.values()` 会将每个成员以你的 `input_kind` 方式读取，`group.records()` 会流式传输每个成员的每一行。在 `combine` 中，`parts.states()` 会返回每个切片的结果。

### 写入大型表：`TableWriter`

要写入内存之外的表，将行流式传输到 `TableWriter` 并存储。行会先写入本地临时文件，然后进行一次上传。

```python
from flowsdk import Operator, TableWriter

class OnlyPaid(Operator):
    input_kind = "file"
    output_ext = ".parquet"

    def process(self, item, ctx):
        w = TableWriter("parquet")                      # jsonl, json, csv or parquet
        try:
            for row in item.rows():                     # streamed: a few rows at a time
                if row.get("status") == "paid":
                    w.write(row)
        except BaseException:
            w.discard()                                 # remove the temporary file
            raise
        return w.store(ctx, ctx.output_uri(item.key, ".parquet"), source=item.key)   # a `rows` field is added
```

- 每种格式都保留每行的每个字段。在CSV和Parquet格式中，列包含所有看到的字段，按首次出现的顺序排列；缺少字段的行会获得空值（在Parquet中为`null`）。这些行会暂存在一个本地临时文件中，然后写入到`store`。
- Parquet会根据所有行推断每列的类型（整数和小数混合时会变成小数）。如果某一列的值混合了其他类型（如数字和文本），则该列将被存储为文本。
- `store`返回一个带有`rows`字段以及你传递的字段的`Written`对象。

### 子进程：`spawn_target`

一个算子可能会启动自己的进程，例如用于在GPU上准备模型数据的CPU工作者。请使用multiprocessing的**spawn**方式启动它们（在CUDA和Ray线程旁边是安全的），并将函数包装在`spawn_target`中：

```python
import multiprocessing as mp
from flowsdk import Operator, spawn_target
from .prepare import prepare_main          # a function in your package

class Model(Operator):
    def setup(self, ctx):
        spawn = mp.get_context("spawn")
        self.jobs = spawn.Queue()
        self.procs = [spawn.Process(target=spawn_target(prepare_main), args=(self.jobs, k), daemon=True)
                      for k in range(4)]
        for p in self.procs:
            p.start()
```

- **为什么使用包装器：** IDCP 会在一个私有模块名称下加载您的包，因此新进程无法通过名称找到 `prepare_main`。`spawn_target` 会记住包的位置，并以相同的方式在新进程中加载它。
- 进程的生命周期与工作者（`setup` 每个工作者运行一次）相同。使用 `daemon=True`，以便它们与工作者一同停止。
- 示例：`topic_classify` 包（其分词进程）。

## 应该编写哪些方法

操作符的 **形状** 决定了平台调用哪些方法。只有聚合操作符有选择。

| 形状 | 您需要编写 | 调用方式 | 调用次数 |
|---|---|---|---|
| **map**（默认） | `process(value, ctx)` **或** `process_batch(values, ctx)` | 单个输入项，或它们的列表 | 每个项一次，或每个批次一次 |
| **split** | `process(value, ctx)` 该方法 **生成** 子项 | 单个项 | 每个项一次；每个生成的值成为子项 |
| **merge** | `process(group, ctx)` | 一个父项的子项 | 每个父项一次 |
| **aggregate** | `process(group, ctx)` **或** `partial(group, ctx)` + `combine(parts, ctx)` | 所有项，或一个 `group_by` 分组 | 参见下方说明 |
| **sink** | `process(value, ctx)` | 单个项 | 每个项一次；返回一个小的收据 |
| **source** | `partitions(ctx)` + `list(partition, ctx)` | 没有输入：它生成项 | `partitions` 一次，然后 `list` 每个分区一次，平行执行 |

`setup(self, ctx)` 对于所有形状都是可选的：它在任何项处理之前，每个工作者运行一次（加载模型，打开客户端）。

**map：使用 `process` 还是 `process_batch`？** 平台总是以批次方式将项发送到工作者（步骤的 **批次大小**，默认为 8；合并和聚合步骤为 1）。使用 `process` 时，您的方法会为批次中的每个项调用一次；使用 `process_batch` 时，会为整个列表调用一次。只有当您的代码在一次处理多个项时更快时（例如，一个模型一次调用可对 64 个文本进行评分），才编写 `process_batch`。它必须返回一个与输入 **长度和顺序相同** 的列表。如果 `process_batch` 失败，平台会逐个重试项，因此只有坏的项会失败。当一个类同时包含两者时，会使用 `process_batch`。

**aggregate：使用 `process` 还是 `partial` + `combine`？** 根据数据量大小选择：

- **`process(group)`**：一次调用看到整个组；使用 `group.items()`、`group.values()` 或 `group.records()`（流式读取）来读取成员。简单，适用于小数据和中等数据。示例：`chunk_threshold`。
- **`partial(group)` + `combine(parts)`**：用于数据太大，无法在一个工作者中处理的情况。组会被切分成切片；`partial` 在不同工作者上并行运行在每个切片上，并返回部分结果；`combine` 将它们合并为最终结果（使用 `parts.states()` 读取）。示例：`summarize_items`、`dedupe_records`、`curator_text_exact_dedup`。

```
members ─┬─ slice 1 → partial ─┐
         ├─ slice 2 → partial ─┼─▶ combine → one result
         └─ slice 3 → partial ─┘
```

平台在类中同时包含 `partial` 和 `combine` 时，会自行进行切片处理；仅包含 `process` 时，整个组作为一个调用处理。切片大小在步骤中设置（**输入 → 切片大小**，每个并行切片的成员数，默认为 1000；0 表示每个组一个任务）。一个可以放入一个切片中的组会在一个任务中同时运行 `partial` 和 `combine`。

`partial` 和 `combine` 的规则如下：

- `partial` 返回一个 **JSON 值**（字典、列表、数字），或者对于较大的部分结果，返回一个文件（`Output`，或从 `TableWriter.store` 返回的 `Written`）。`parts.states()` 会将 JSON 值作为值返回，文件则作为 `Item` 处理句柄返回。
- `combine` 必须无论成员如何切片都返回相同的结果：求和和计数会相加，列表会按照成员顺序进行拼接（切片按键顺序到达）。
- 在后续运行中，只有成员发生变化的切片会被重新计算。

**简而言之：** 默认使用 `process`；对于批量处理更快的代码使用 `process_batch`；仅在对非常大的数据进行聚合时使用 `partial` + `combine`；仅在数据源中使用 `partitions` + `list`。每种形状的完整示例如下。

## 每种形状一个示例

### map：一个输入项，一个输出项（带批量版本）

```python
from flowsdk import Operator

class Uppercase(Operator):
    input_kind = "json"

    def process(self, doc, ctx):
        return {**doc, "title": doc.get("title", "").upper()}
```

当批量处理比逐个处理更快时（例如机器学习模型），请实现 `process_batch`：你接收一个列表，返回一个长度相同且顺序一致的列表。

```python
class Embed(Operator):
    input_kind = "json"
    resources = {"num_gpus": 1}

    def setup(self, ctx):
        from sentence_transformers import SentenceTransformer
        self.model = SentenceTransformer("all-MiniLM-L6-v2")

    def process_batch(self, docs, ctx):
        vectors = self.model.encode([d["text"] for d in docs])
        return [{**d, "vector": v.tolist()} for d, v in zip(docs, vectors)]
```

### split: one item in, many child items out

Each yielded dict becomes a child item (`<parent key>/0000`, `/0001`, …) that the next steps handle one by one. The platform stores each child as JSON and adds `doc` (the parent key) and `idx` (its position) to it; its small values become the child's fields.

```python
class Paragraphs(Operator):
    shape = "split"
    input_kind = "text"

    def process(self, text, ctx):
        for i, part in enumerate(p for p in text.split("\n\n") if p.strip()):
            yield {"text": part, "n": i}
```

要让指向你自己编写的文件（一个大表的一块，一个归档中的文件）的子项生成 `NewItem(key=..., uri=..., meta=..., fingerprint=...)` 而不是字典：对于这种情况，不会做其他处理。`split_records` 和 `unzip_files` 就是这样工作的。

### merge：将一个父项的子项合并为一个输出

在拆分之后，合并步骤会在所有子项都到达后，按顺序收集每个父项的子项。在流程中，将合并步骤的 **合并以下父项的子项** 设置为拆分步骤。你的 `process` 会将父项作为 `Item` 接收；`group.meta["members"]` 会按顺序列出子项的输出（缺失的子项会被标记为已丢弃）。

```python
class JoinParagraphs(Operator):
    shape = "merge"
    input_kind = "file"
    output_ext = ".md"

    def process(self, group, ctx):
        uris = group.meta.get("members") or []           # the children's outputs, in order
        return "\n\n".join(ctx.storage.read_text(u) for u in uris if u)
```

### 聚合：将所有项（或一组）合并为一个输出

在其输入步骤完成之后运行。如果在步骤上设置了**按组**（例如 `category`），则每个值都会运行一次。

```python
class TotalAmount(Operator):
    shape = "aggregate"
    input_kind = "records"

    def process(self, group, ctx):
        total, rows = 0.0, 0
        for row in group.records():                       # every row of every item, streamed
            total += float(row.get("amount") or 0)
            rows += 1
        return {"group": group.value, "items": group.count, "rows": rows, "total": total}
```

对于巨大的输入，使用 `partial` + `combine` 替代 `process`：分组的切片在多个工作节点上运行，然后进行一次合并。

```python
    def partial(self, group, ctx):                        # one slice
        return {"total": sum(float(r.get("amount") or 0) for r in group.records())}

    def combine(self, parts, ctx):                        # all slices' results, in order
        return {"total": sum(p["total"] for p in parts.states())}
```

### sink: 将每个项写入运行之外的某个位置

```python
class SaveOrders(Operator):
    shape = "sink"
    input_kind = "records"
    deterministic = False

    def process(self, rows, ctx):
        n = ctx.datasource("orders-db").write({"target": "orders", "key": ["order_id"]}, rows)
        return {"written": n}                             # a small receipt
```

在步骤的 **uses** 中声明 `orders-db`。通过键（upsert）方式进行写入可以确保重试安全。标记 sink 为 `deterministic = False`：否则，使用未更改的输入重新运行时会重用旧的收据并写入空内容。

### source: 生成商品

```python
from flowsdk import NewItem, SourceOperator, param

class DailyFiles(SourceOperator):
    params = {"days": param(7)}

    def partitions(self, ctx):                            # listed in parallel
        return list(range(self.p["days"]))

    def list(self, day, ctx):
        yield NewItem(key=f"day-{day:02d}", uri=f"idfp://cold/daily/{day:02d}.csv", fingerprint=f"day-{day}")
```

`partitions` 返回一个小 JSON 值的列表（默认：一个分区，`None`）；`list` 每个分区调用一次，并产生 `NewItem`：

| `NewItem` 字段 | 含义 |
|---|---|
| `key` | 在步骤内唯一；通常是一个不带扩展名的相对路径 |
| `uri` | 项目数据的位置（`idfp://…`），或 `None` |
| `meta` | 小型事实（大小、扩展名等），传递给后续步骤 |
| `fingerprint` | 当数据变化时会变化的任何内容（校验和、大小 + 修改时间） |

**fingerprint**（例如文件的大小和修改时间）允许后续运行重用未更改项目的成果。没有它，就无法进行任何重用。

## 合约

1. 处理一个项目或批量数据，**在项目之间不保留任何状态**：多个副本可以同时运行，在任何顺序上，运行在不同的机器上。
2. 在 `setup()` 中进行缓慢的一次性工作。
3. **返回**结果；让平台写入它们。仅在需要处理巨大输出时才自行写文件（`flowsdk.TableWriter`，`ctx.storage`，然后返回 `Written`）。
4. **保持幂等性**：同一个项目的运行两次（重试）必须产生相同的结果。
5. **流式处理**大输入：使用 `item.rows()` 处理表格，使用 `item.open()` 处理字节；不要在巨大文件上使用 `read_bytes()`。
6. 对于不良项目抛出异常：该项目失败（并重试，最多重试次数为步骤的 **max attempts**，默认为 3）；其他项目继续运行。写出清晰的错误信息：它会显示在运行页面上。

## 缓存与确定性

当以下内容保持不变时，IDCP 会重用某项的先前结果，而不是重新计算：

- 算子版本（对于内联代码和工作副本，是代码本身）；
- 步骤的参数（`${params.name}` 填充后）、形状、输入类型和输出扩展；
- 如果流程有运行参数，则是运行的参数；
- 项键及其输入（指纹）。

将 `deterministic = False` 关闭此功能：每次运行都会重新计算每一项。适用于 LLM、网络调用、无固定种子的随机抽样、接收器以及任何读取时钟的操作。步骤可以通过 `cache: true` 或 `cache: false` 覆盖此设置。

常见问题：

- **运行参数是缓存键的一部分。** 修改任何运行参数会使步骤重新运行（没有运行参数的流程不受影响）。步骤参数（如 `limit: ${params.limit}`）仍然能更清晰地表明步骤使用的是哪个值。
- 你算子的新 **版本** 会使使用它的所有步骤重新计算每一项。
- 资源和需求不包含在键中：更改它们会重用结果。
- 使用 `ctx.seed(item.key)` 或 `seed` 参数以实现可重复的随机性，这样 `deterministic` 可以保持为 `True`。

## 包：operator.yaml

每个发布的算子都是一种**包版本**：一个以 `operator.yaml` 为根目录的 zip 文件，其旁边存放 Python 代码。编辑器会为你构建这个 zip 文件。你可以自己编写一个包来将**多个算子放在一个包中**（它们共享代码并一起进行版本控制），或者上传在 IDCP 外部编写的代码（**算子 → 上传包（.zip）**）。

```
text_tools/                 (zip root)
├── operator.yaml
└── text_tools/
    ├── __init__.py
    ├── _common.py          shared helpers: from ._common import …
    ├── clean.py
    └── stats.py
```

```yaml
name: text_tools
version: 1.2.0
description: Text cleaning and statistics.
requirements: ["regex==2024.11.6"]
changelog: "1.2.0: word_stats counts sentences too."
operators:
  - name: text_clean
    entry: text_tools.clean:Clean          # module:Class
    description: Normalises whitespace and quotes.
  - name: word_stats
    entry: text_tools.stats:WordStats
    description: Counts words and sentences.
```

| Field | Meaning |
|---|---|
| `name` | the package name |
| `version` | `MAJOR.MINOR.PATCH`, e.g. `1.2.0`. All operators of the package get this version |
| `description` | used when an operator has none |
| `requirements` | pip packages for all operators of the package |
| `changelog` | what changed, shown on the version |
| `operators` | one entry per operator: `name` (lower case, unique in IDCP), `entry` (`module.path:ClassName`, the file must be in the zip), `description` |

Pitfalls:

- Versions are **immutable**: `name@1.2.0 already exists` means: raise the version.
- A package with several operators is published as a whole: its latest version cannot be updated in place from the editor; publish a new version of the package.
- Each class is read statically like any operator: run **Check** on each class first (see *Declarations are read without running your code*).
- The standard `curator_text` package is an example: six operators, one module each, shared code in `_curator/`.

## Versions, official operators and yanking

- **Versions** follow `MAJOR.MINOR.PATCH`. Raise PATCH for fixes, MINOR for new options, MAJOR when results or parameters change in a way flows must adapt to.
- A step chooses the version in **Logic → Version**: empty = the latest active version; `1.2.0` = exactly that one; `^1` = the latest `1.x.y`; `draft` = the working copy (test runs only). A run records the exact versions it used, so it can be repeated.
- **Official** operators are published or approved by an admin; only admins publish their new versions. Anything else is **custom**: its owner, co-editors and admins publish versions. A new operator is always custom; an admin marks it official on its page.
- **Yank** a bad version: new runs refuse it when it is asked for by number, and steps on "latest" use the newest version that is not yanked (the operator's page, the list and the editor's palette then show that version as the latest). Old runs keep their record. Yanking does not delete: a version yanked by mistake is made active again with **Un-yank** on the operator's page (the same people may yank and un-yank). Saving in place never brings a yanked version back.
- **Delete** removes a whole operator once no flow uses it.

## 编辑、测试、发布

1. **算子 → 新建算子**：编写代码；右侧面板包含名称、版本、形状、描述和依赖项。**检查** 会读取你的声明而无需运行任何内容。**发布** 创建版本 `0.1.0`。
2. 要稍后更改它，请在它的页面上**编辑**。**保存** 会执行两种操作之一，标题旁边的徽章会说明是哪一种（*被运行使用* / *尚未被任何运行使用*）：
   - 当**没有任何运行使用**最新版本时，保存会将你的更改（代码、参数）直接写入该版本，版本号相同，所有使用它的流程会立即看到更改；
   - 一旦有任何运行使用了它（或它被撤回），该版本将被锁定：保存会保留一个**工作副本**（无版本）。无论哪种情况，描述都会立即生效。
3. 在流程中测试工作副本：在步骤的 **逻辑** 标签页上将 **版本** 设置为 `draft`，然后**运行** 流程（尝试 **示例** 来测试少量项目）。
4. 当它运行正常时：**发布** 下一版本（例如 `0.1.1`）。**丢弃工作副本** 会回到最新版本。

如果已发布的版本出现问题，**撤回** 它：使用 "latest" 的流程会回退到上一版本；发布一个修复后的版本。**删除** 会移除一个算子，前提是没有任何流程在使用它。

**协作者。** 在算子页面上，其所有者（或管理员）可以在所有者行下添加**协作者**：他们可以更改工作副本、测试它并发布新版本，如同所有者一样，但不能删除算子、移交它或更改列表。官方算子只能由管理员更改，因此它们没有协作者。在算子页面上的 **我的** 过滤器会显示你拥有或协作者的算子。

小型的一次性逻辑也可以**内联** 存在于流程中（新建内联逻辑）；**提升为算子…** 会在它值得重用时将其转换为算子。

## 测试

**1. 检查。** 每次更改后点击 **检查**：形状、输入类型和每个参数都必须列出（参见 *声明在不运行你的代码的情况下被读取*）。

**2. 纯粹的 Python，运行在你自己的机器上。** 一个算子是一个普通的类：使用参数值创建它并调用 `process`。不使用 `ctx` 的方法不需要任何参数。

```python
from size_class import SizeClass          # your file

op = SizeClass(limit_kb=50)               # unknown parameter names raise an error, as in a flow
assert op.process({"size": 80_000}, None) == {"size_kb": 78.1, "size_class": "large"}
assert op.process({"size": 10_000}, None)["size_class"] == "small"
```

对于一个拆分，将调用用 `list(...)` 包裹起来。对于使用 `ctx` 的代码，传递一个包含你使用的属性的小的占位对象（`log`、`run_id` 等）。

**3. 一个示例运行。** 在一个流程中使用工作副本（`draft`），并将 **Sample** 设置为几个项目。在运行页面上打开这些项目：输出、字段以及失败项的错误及其回溯信息。

**4. 值得单独测试的边缘情况：** 一个空文件、缺少你需要的字段的一行、包含特殊字符的文本、非常大的输入（是否流式处理？）、两次相同的项目（是否产生相同的结果？）。

## 内联逻辑还是算子？

| | 内联逻辑 | 算子 |
|---|---|---|
| 位置 | 位于一个流程的步骤内部（**新的内联逻辑**） | **算子**，可被所有流程使用 |
| 版本 | 没有：代码是流程的一部分 | 有编号，可以回滚 |
| 适用场景 | 一次性粘合：一个连接、一个重命名、一个仅此流程需要的规则 | 被多个流程或其他人使用的逻辑 |

内联代码遵循与算子相同的合同和声明（一个从 `Operator` 派生的类）。当它值得重用时，打开步骤的代码并点击 **提升为算子…**：提供一个名称、版本和描述并发布；勾选 *在本步骤中使用*，该步骤将使用新的算子而不是其内联代码。参见 [构建流程](/docs/building-flows) 中的 *从内联到算子，再回到内联*。

## 常见错误

| 提示信息 | 原因 | 解决方法 |
|---|---|---|
| *expected exactly one Operator subclass* | 多个类继承自 `Operator`（或没有继承） | 在 **类** 字段中填写要使用的类 |
| *unknown parameter(s) …* | 步骤设置了操作符未声明的参数 | 修正参数名称 |
| *params['name'] (line N): only plain values, param(...) and module-level constants can be read without running the code* | `params` 中的值是计算得出的（算术运算、函数调用、导入的名称） | 将默认值写成普通值并 **检查** |
| *must declare data source … in `uses`* | 代码调用了 `ctx.datasource(name)` | 在步骤的 **输入** 选项卡中添加数据源 |
| *process_batch returned 3 results for 8 inputs* | `process_batch` 返回了长度不同的列表 | 按顺序为每个输入返回一个结果 |
| *secret … is not available to this step* | 密钥未提供给工作节点 | 联系管理员 |
| *… already exists (versions are immutable)* | 发布了一个已存在的版本号 | 使用下一个版本 |
| *… is yanked* | 步骤通过版本号请求了一个被撤回的版本 | 使用另一个版本，或留空版本 |
| `ModuleNotFoundError` | 工作节点上未安装该库 | 添加到 **依赖项**（或工作节点镜像） |
| *requirements: numpy>=2: clash (the worker image has numpy 1.26.4 …)* | 该包会替换 Ray 或 IDCP 运行所需的包 | 使用镜像中的版本，或联系管理员更改镜像 |
| *requirements: …: missing (the package index has no version that fits)* | 公司包服务器上没有该包或版本 | 修正名称或版本，或将其添加到包服务器 |
| 步骤的第一个批次等待几分钟 | 包正在安装到该工作节点（每个工作节点一次） | 正常现象；如果包较大，将其放入工作节点镜像中 |

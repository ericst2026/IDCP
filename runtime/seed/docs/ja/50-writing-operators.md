# オペレータの作成
<!-- translation: source=194031ffc3f6c508 machine -->

オペレータは、**1つのアイテム**（または1つのバッチ）に対して書かれたPythonクラスです。これは**Rayのコードを含んでいません**：プラットフォームが各アイテムの入力を自動で読み込み、複数のワーカーであなたのメソッドを一度に呼び出し、返した結果を保存し、すべてのアイテム（リトライ、キャッシュ、血縁関係）を追跡します。

このページではまず簡単なチュートリアル、その後に参照情報があります：宣言、パラメータ、`ctx`が提供する情報、各形状の例、パッケージ、バージョン、キャッシュ、テストについてです。IDCPに同梱されているオペレータについては、[標準オペレータ](/docs/standard-operators)をご覧ください。

## チュートリアル: 最初のオペレータ

20分のガイドウォークスルーで始めてください：Pythonで独自のステップロジックを書く、[Your first flow](/docs/your-first-flow)からフローで使用する、そして作業コピーを使って安全に改善します。**エンジニア**ロールが必要です。

実行内容：`file_info`で記述された各ファイルに対して、**サイズが小さい**か**大きい**かを判定します。これはステップごとに設定可能なサイズ制限で行います。

```
files ──▶ info ──▶ size ──▶ summary
                 (your operator)
```

### 1. 書き方

1. **オペレータ → 新しいオペレータ**。エディタが開きます：左側にコード、右側にオペレータの詳細が表示されます。
2. コードを次の内容に置き換えます:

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

3. 右側: **名前** `size_class`, **バージョン** `0.1.0`, **形状** `map` (1項目入力、1結果出力)。**クラス**は空に残す（コード内の唯一のクラスは使用される）。**説明**を書く: パレットやオペレータのページに表示され、検索にも使用される。ドキュメントストリングはコードの読者向けのコメントであり、**説明**フィールド、またはクラス属性 `description = "..."` が IDCP で表示される。**ドキュメントリンク**は任意: オペレータについて読む場所（ドキュメントページ `/docs/<page>#<section>` またはウェブアドレス `https://…`）。オペレータ一覧とオペレータのページにある **ドキュメント** ボタンで開く。説明と同様に、即座に適用され、バージョンに含まれない。標準オペレータは1つずつ持つ。

4. **チェック**をクリック: コードを実行せずに読み込み、見つかった内容（形状、入力種類、`limit_kb` パラメータ）や問題（スペルミス、`process` の欠如、存在しない `shape` または `input_kind`）を表示する。公開は同じ問題を拒否する。

5. **Publish size_class@0.1.0** をクリック。オペレータのページが開く: これは **カスタム**（あなたの）オペレータで、バージョン 0.1.0 が存在する。

行ごとの説明:

| 行 | なぜ |
|---|---|
| `input_kind = "json"` | プラットフォームが前のステップの出力を自動で読み込み、解析する: `info` は辞書。他の種類: `text`, `records`, `file`（以下で**宣言**を参照） |
| `params = {...}` | ステップの **パラメータ** タブに表示される; `self.p["limit_kb"]` で読み込む |
| `process(self, info, ctx)` | 1項目ごとに呼び出され、複数のワーカーで同時に実行される。ファイルのループや Ray コードは不要 |
| `return {...}` | 項目の出力として保存される。`size_kb` と `size_class` は小さな値なので、これらもまた項目の **フィールド** になる |

### 2. フロー内で使用する

1. `my-first-flow` を開く（[Your first flow](/docs/your-first-flow) から）。
2. `info` を選択し、**Ctrl+K** を押して `size class` を入力し、Enter を押す。新しいステップが `info` の後に追加される。それを `size` にリネームする。
3. 新しいステップは `info` と何もつながっていない状態になる：`size` の下部ハンドルを `summary` の上部にドラッグし、古い矢印 `info → summary` をクリックして Delete キーで削除する。これで `files → info → size → summary` となる。
4. `size` をクリックし、**Params** を開く。`limit_kb` は `100` になっている。これを `50` に変更する。
5. **保存**、**実行**。`files` と `info` は再利用される（変更されていないため）；`size` と `summary` だけが実行される。
6. 実行ページで **Items** を選択し、`size` のアイテムを選択。その出力 `{"size_kb": 74.2, "size_class": "large"}` とそのフィールドを確認する。

フィールドはすぐに役立つ：`summary` をクリックし、**Inputs** を開き、`group_by` を `size_class` に設定する。これでサマリーはクラスごとに作成される（小さなファイルと大きなファイルそれぞれ1つの結果）。

### 3. 安全に変更する：作業コピー

`medium` というラベルも必要です。`size_class` を使用しているフローは、変更中に壊れてはいけません。

1. オペレータのページで **編集** をクリック。`process` を変更する：

```python
    def process(self, info, ctx):
        kb = round(info["size"] / 1024, 1)
        limit = self.p["limit_kb"]
        label = "small" if kb <= limit / 2 else "medium" if kb <= limit else "large"
        return {"size_kb": kb, "size_class": label}
```

2. Click **Save** (the disk icon). Because a run has already used 0.1.0 (step 2), Save keeps your change as the operator's **working copy**: no version is made, and every flow still uses 0.1.0. (If no run had used the latest version yet, Save would update that version in place: see **Edit, test, publish** below.)
3. Test it: in `my-first-flow`, select `size`, **Logic** tab, set **Version** to `draft`. **Save**, **Run** (in the run dialog, **Sample** `3` runs only three files: fast). Check the items.
4. Wrong? Edit, Save, Run again, as often as you like. Want to give up? **Discard working copy** on the editor.
5. When it works: **Publish size_class@0.1.1** (the editor proposes the next version; write in **What changed** what you did).
6. In the flow, set the step's **Version** back to empty (= latest, now 0.1.1). **Save**.

A flow that uses `draft` can run, but cannot be **published**: published flows use only published operators, so nobody's scheduled run depends on something still being edited.

### 4. バージョンが悪かった場合

オペレータのページで、**Yank** してバージョンを無効化: 新しい実行はこれを拒否し、"latest" に設定されているフローは前のバージョンに戻ります (**Un-yank** はこれを元に戻します)。コードを修正し、次のバージョンを公開してください。**Used by flows** はオペレータを使用しているフローを示し、**Used in runs** は各バージョンを使用した実行（およびそれが公開したもの）を示しますので、再計算が必要なものを把握できます。

また、単一のフローに特化したロジックは、フロー内で**インライン**で記述することもできます: [Building flows](/docs/building-flows) にある **Inline logic** を参照し、**Inline logic かオペレータか？** のセクションも確認してください。

## オペレータの構造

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

アイテム `notes/2026/a` (ファイル `notes/2026/a.txt`) に対して何が起こるか:
1. プラットフォームはファイルをテキストとして読み込み (`input_kind = "text"`) し、`process(text, ctx)` を呼び出します。
2. あなたが返す辞書は、`…/<step>/notes/2026/a.json` として保存されます。
3. 辞書内の小さな数字 (`words`, `chars`) はアイテムの **フィールド** になります: 後のステップで `when: words > 100` と指定できます。

**アイテムキー** (`notes/2026/a`) はすべてのステップを通して変わりません。出力は、そのステップのフォルダ内にそのキーと `output_ext` を使って保存されるため、後続のステップは入力フォルダのツリー構造を反映します。

## 宣言

宣言は **クラス属性** です。すべてオプションで、デフォルト値は2列目に示されています。

| 属性 | デフォルト | 意味 | 値 |
|---|---|---|---|
| `shape` | `map` | アイテムがステップを通る方法 | `map`, `split`, `merge`, `aggregate`, `sink`; ソースは `SourceOperator` のサブクラス (shape `source`) |
| `input_kind` | `file` (`none` はソースの場合) | `process` が受け取る内容 | `file`: `Item` ハンドル (まだ読み込まれていない); `text`: 文字列; `json`: ディクショナリ/リスト; `records`: 行ディクショナリのリスト (JSON, JSONL, CSV, Parquet, データベースページ) |
| `output_ext` | `.json` | 保存される出力の拡張子 | `.json`, `.md`, `.parquet`, … または `"same"` (入力のものを保持) |
| `params` | `{}` | ステップの設定 | `{"name": param(default, description=…, enum=[…])}`; `self.p["name"]` として読み込まれる |
| `resources` | 1 CPU、GPUなし | クラスター上で各タスクが確保するリソース | `{"num_cpus": 2}`, `{"num_gpus": 1}`, `{"memory": 4_000_000_000}`, `{"num_gpus": 1, "gpu_memory_gb": 16}` |
| `requirements` | なし | ワーカーがインストールする pip パッケージ | `["pypdf==4.3.1"]` (エディタの **要件** ボックスまたは `operator.yaml` で設定、クラス内には設定しない) |
| `deterministic` | `True` | 同じ入力 → 同じ出力か? | LLM、ウェブ呼び出し、ランダムな処理などには `False` を指定: キャッシュなし |
| `description`, `category` | | レジストリで表示される | エディタの **説明** (または `operator.yaml` のもの) がクラス属性を上書き; `category` はオペレータをグループ化 |
| `name`, `version` | | 情報のみ | 名前とバージョンはエディタのフィールド (または `operator.yaml`) が有効 |

### Shape

Pick the shape by how many items go in and come out. A step in a flow can override the shape, but normally the operator's shape is used.

| Shape | In → out | Typical use |
|---|---|---|
| `map` | 1 item → 1 output | convert, clean, score, extract |
| `split` | 1 item → many child items | cut a document into chunks, a table into pieces |
| `merge` | the children of 1 parent → 1 output | put chunks back into one document |
| `aggregate` | all items (or one `group_by` group) → 1 output | totals, one combined table, deduplication |
| `sink` | 1 item → a receipt | write to a database, upload, publish |
| `source` | nothing → many items | list files, read a database in pages |

See **Which methods to write** and **One example per shape** below.

### input_kind: what your method receives

| `input_kind` | You get | Use it for | Watch out |
|---|---|---|---|
| `file` | an `Item` handle: nothing is read until you ask | binary files (PDF, images, zip), huge files, files you only copy | read with `item.open()` or `item.rows()` to stream; `item.read_bytes()` loads the whole file |
| `text` | the file decoded as UTF-8 (`str`) | text and Markdown | the whole file is in memory; a non-UTF-8 file fails the item |
| `json` | the parsed JSON (`dict` or `list`) | results of earlier steps (most of them are JSON) | the whole file is in memory |
| `records` | a `list` of row dicts | small and medium tables (JSON, JSON Lines, CSV, Parquet, ORC, database pages) | the whole table is in memory; CSV values arrive as text. For big tables use `file` + `item.rows()` |

With `records`, the format is taken from the file extension; without one, Parquet and ORC are recognised by their first bytes, then JSON, then JSON Lines, then CSV (the delimiter is guessed: `,` `;` tab `|`).

### output_ext

プラットフォームがあなたのために保存する際の拡張子です。`"same"`は入力の拡張子を保持します（拡張子がない場合は`.bin`）。また、アイテムごとに拡張子を選択することもできます：`Output(data, ext=".csv")`を返してください。

いくつかの標準オペレータでは、パラメータから拡張子を設定します。これらは`__init__`で`self.output_ext = self.p["ext"]`を割り当てます。これは実行時に行われ、オペレータのページではクラス値がまだ表示されます。

### パラメータ: `param(...)`

```python
param(...)
```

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

| Argument | Meaning |
|---|---|
| `default` | the value when the step does not set one |
| `type` | the kind of value. Left out, it comes from the default: `True`/`False` → `boolean`, `3` → `integer`, `0.5` → `number`, `[]` → `array`, `{}` → `object`, anything else (text, `None`) → `string`. Give it when the default is `None` |
| `description` | the help text on the **Params** tab |
| `enum` | the allowed values: the Params tab shows a drop-down list (for any type, numbers included) |

How the **Params** tab shows each type: `boolean` a checkbox, `integer`/`number` a number box, `array`/`object` a JSON box, any parameter with `enum` a drop-down list, other text a text box.

Read the values with `self.p["name"]`: the step's value, or the default. Every value can also be a run parameter: `${params.name}` (see *Run parameters* in [Building flows](/docs/building-flows)).

Pitfalls:

- **Use a list default for list parameters.** `param([])`, not `param("")`: otherwise the Params tab offers a text box.
- **Unknown names are refused.** A step that sets a parameter the operator does not declare fails the flow check (*unknown parameter(s) …*). Rename a parameter only in a new version, and update the flows.
- **The default `0` makes an integer.** For a fraction such as `0.5`, write the default as `0.0`.
- **Don't change `self.p` in `process`.** It is shared by every item of the worker.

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

### リソース

`resources` は、ステップのタスクがクラスター上で確保するリソースです: `num_cpus` (デフォルト 1), `num_gpus` (デフォルト 0), `memory` (バイト単位), および `gpu_memory_gb`: モデルが必要とする空きGPUメモリで、`setup()` が呼ばれる前にチェックされます。これにより、他のプログラムが使用しているGPUは、明確なメッセージとともにステップを停止し、メモリ不足エラーではなく処理を中断します。ステップの **リソース** 設定は、オペレータの設定を上書きします。コードでGPUを使用する場合のみGPUを確保してください: タスクは、空きGPUを持つワーカーが存在するまで待機します。詳しくは [Ray 上での実行](/docs/running-on-ray) を参照してください。

### 要件

*要件* は、オペレータが必要とする追加のPythonパッケージです: エディタの **要件** ボックスで1行ずつ指定するか (または `operator.yaml` での `requirements:`)、`pip install` 用の形式で記述します。例:

```
omegaconf==2.4.0
regex==2024.11.6
```

**押すボタンはなく、手動でインストールするものもありません**: パッケージ一覧を指定し、IDCPは公開時に確認し、ステップが実行されるときに、ワーカーに必要なパッケージをRayが自動的にインストールします。

**1. 公開（または「チェック」を押す）時に、IDCPはRayクラスター上の各パッケージを確認し、以下のいずれかを表示します**:

| 結果 | 意味 | 何が起こるか |
|---|---|---|
| **イメージに含まれている** | ワーカーがすでに互換性のあるバージョンを持っている（バージョンが表示されます） | インストールは行われず、ステップがすぐに実行されます |
| **インストールされます** | パッケージサーバーに存在する | ステップが必要になった最初のときに、各ワーカーにインストールされます（以下を参照） |
| **Rayと衝突する** | RayまたはIDCP自体が使用するパッケージのバージョンを変更する可能性がある: `numpy`, `pyarrow`, `pandas`, `pydantic`, `grpcio`, `protobuf`, `ray`… | 拒否: イメージに含まれているバージョン（メッセージで表示されます）を使用するか、管理者にイメージを変更してもらう必要があります |
| **パッケージインデックスにない** | パッケージサーバーにそのパッケージやバージョンが存在しない | 拒否: 名前やバージョンを修正するか、パッケージサーバーを運用している人に追加してもらう必要があります |
| **衝突** | 他のパッケージのバージョンが必要で、互換性がない | 拒否: pipのメッセージがどのパッケージのバージョンが衝突しているかを示します |
| **無効** | pipが理解できない形式、またはリンクやファイル（`pkg @ https://…`） | 拒否: `name==version`の形式で記述してください |
| **ワーカーには適用されない** | Linuxワーカーには適用されないマーカーがある、例: `pywin32; sys_platform == "win32"` | 無視されます |

拒否された要件は、理由とともに公開を停止し、保存されません。あなたのパッケージが必要とする他のパッケージも確認されます。結果にはそれらが *Also installed（同時にインストール）* として表示されます。クラスターに接続できない場合、公開は継続され、オペレーターページには要件が **チェックされていない** と表示されます。

**2. Ray上でステップが実行されるとき**、すべてのパッケージが *イメージに含まれている* 場合は、インストールは行われません。それ以外の場合、各ワーカーがそのステップを初めて実行するときに、別個のPython環境を作成し、**パッケージサーバー**（運用管理者が設定した会社内pipサーバー、詳しくは [Ray上で実行](/docs/running-on-ray) を参照）からパッケージをインストールし、保持します。各ワーカーの最初のバッチはこのインストールを待つことになります（数秒から数分程度）。その後のバッチや実行はすぐに開始されます。各オペレータが独自の環境を持つため、2つのオペレータが同じライブラリの異なるバージョンを使用しても、お互いやRayに影響を与えません。

**チェックの結果はオペレーターページに残ります**（宣言 → 要件）で、すべてのバージョンに対して表示されます。

ステップのインラインロジック（ステップの **プロパティ** に記述されたコード）にも Requirements（要件） ボックスがあります。ステップが実行されるときに同じようにインストールされますが、事前にチェックされません。何かテスト以外の用途には、オペレータとして作成してください。

ベストプラクティス:

- **バージョンを固定** (`==`): ライブラリの新バージョンが静かに結果を変更しないようにします。
- イメージにすでに含まれているものを優先: **チェック** を押して、パッケージが *イメージに含まれている* と表示され、バージョンが表示される場合、そのバージョンを固定してください。
- 重いライブラリはファイルのトップではなく、`setup` または `process` 内で **インポート** してください。これにより、欠落したライブラリが特定のステップで明確なエラーとして表示されます。
- ステップ戦略が `local`（Rayなし）の場合、インストールは行われません: ライブラリはすでにマシンにインストールされている必要があります。
- 非常に大きなライブラリ（例: `torch`）、多くのオペレータで共有されるライブラリ、またはLinuxシステムパッケージやGPUビルドが必要なライブラリは、**ワーカーイメージ** に配置する必要があります: 管理者に相談してください。それらがイメージに含まれると、チェック結果に *イメージに含まれている* と表示され、実行時にインストールは行われません。

### 戻り値の種類

| 戻り値 | 保存形式 |
|---|---|
| `str` | テキストファイル |
| `bytes` | バイト列そのまま |
| `dict` / `list` | JSON（辞書の小さな値は項目フィールドになります。詳しくは下記を参照） |
| `Output(data, fields={...}, ext=".csv")` | `data` と同じ形式で、独自のフィールドと拡張子を指定 |
| `Written(uri, sha, fields)` | ファイルを自分で書いたので何もしない（非常に大きな出力の場合） |

`Output` は `flowsdk` からインポートします（`from flowsdk import Output`）。`Written` は `from idfp.runtime.host import Written` でインポートしますが、`TableWriter.store(...)` が自動的に返すため、直接使用する必要は rarely です。

```python
from flowsdk import Operator, Output

class ToCsv(Operator):
    input_kind = "records"

    def process(self, rows, ctx):
        lines = ["id,amount"] + [f'{r["id"]},{r["amount"]}' for r in rows]
        return Output("\n".join(lines) + "\n", fields={"rows": len(rows)}, ext=".csv")
```

### Item fields

Fields are small facts about an item, kept in the run's ledger (not in a file). Flow conditions (`when: score < 0.7`), `group_by`, lookups and quality checks use them, and the run page shows them.

- From a returned **dict**: every value that is a number, `True`/`False`, or text of at most 64 characters becomes a field. A key named `text` never does; lists and nested dicts never do.
- From `Output(..., fields={...})` and `Written(..., fields={...})`: the fields you give (with `Output`, added to those of the data).
- Returning a list, text or bytes gives no fields; use `Output` to add some.

Keep fields small: counts, scores, labels, flags. Long values belong in the output file.

### What `ctx` gives you

`ctx` is the second argument of every method. Everything your code touches outside its input goes through it.

| | |
|---|---|
| `ctx.run_id`, `ctx.step_id` | where you are |
| `ctx.run_root` | the run's work folder, e.g. `idfp://warm/runs/<run id>` |
| `ctx.params` | the **run's** parameters (a dict). Step parameters with `${params.name}` are often clearer: the step shows which value it uses |
| `ctx.output_uri(key, ext)` | where this step stores an item's output: `<run root>/<step>/<key><ext>` |
| `ctx.storage` | read and write platform storage (see below) |
| `ctx.datasource(name)` | a connection to a registered data source |
| `ctx.secret(name)` | a secret value |
| `ctx.log` | a logger (`ctx.log.info("…")`): messages appear in the worker logs |
| `ctx.seed(key)` | a number fixed for this run, step and key: for repeatable randomness (`random.Random(ctx.seed(item.key))`) |
| `ctx.model_cache` | a folder on the worker for downloaded models |
| `ctx.lookup` | the step's **lookup** (Inputs → Lookup), see below; `None` without one |

**`ctx.lookup`** is another step's finished result, chosen on the step's **Inputs** tab (see **Using another step's result (lookup)** in [Building flows](/docs/building-flows)):

- **match group or field**: a dict, this item's lookup result (`ctx.lookup.get("threshold")`), the same values a condition reads as `lookup.threshold`; `{}` when nothing matched. In `process_batch`, `ctx.lookups` is the list for the batch, in the same order as the values.
- **match all**: every item of the lookup step, loaded **once per worker** and kept (also available in `setup`). `ctx.lookup.items()` gives `Item` handles (`key`, `uri`, `fields`; read them like an input), `ctx.lookup.get(key)` one of them, `ctx.lookup.records()` every row of every item (tables), and `ctx.lookup.index("customer_id")` those rows by one field, as text: `{"17": [row, …]}`. At most 500,000 rows and 200 MB.

```python
class AddSegment(Operator):
    input_kind = "records"                     # the rows of one item

    def process(self, rows, ctx):              # the step has lookup: {step: customers, match: all}
        customers = ctx.lookup.index("customer_id")
        return [{**r, "segment": (customers.get(str(r["customer_id"])) or [{}])[0].get("segment")} for r in rows]
```

**`ctx.storage`** は `idfp://<backend>/<path>` アドレスと連携して動作します：

| メソッド | 行う動作 |
|---|---|
| `read_bytes(uri)`, `read_text(uri)` | ファイル全体を読み込む（小規模なファイルのみ） |
| `open(uri, "rb")` / `open(uri, "wb")` | ファイルオブジェクトをストリーム処理するために使用 |
| `exists(uri)`, `info(uri)` | 存在するかを確認；サイズと詳細情報を取得 |
| `local_copy(uri)` | ライブラリが必要な実際のローカルパス |
| `write_atomic(uri, data)` | バイトデータを書き込む；読者には半分のファイルが見えない。SHA-256を返す |
| `write_file_atomic(uri, local_path)` | ローカルファイルを同じ方法でアップロード |
| `write_stream(uri, fileobj)` | 開いているファイルオブジェクトからチャンク単位でコピー |
| `copy(src, dst)` | ファイルをストリーム処理でコピー；SHA-256を返す |

書き込みは `ctx.output_uri(...)` の下（または `ctx.step_dir`、ステップのフォルダ：フローがフォルダを設定した場合、その出力フォルダ、それ以外は `<run_root>/<step id>`）に限ります。他の場所に書き込むと血縁関係と再試行が無視され、ファイルを公開するには `publish_files` または `datasource_upload` オペレータを使用してください。

**`ctx.datasource(name)`** は登録されたデータソースを開きます。ステップは、**uses**（入力 → *このステップのコードが開くデータソース*）で名前を宣言する必要があります。ただし、ステップの own `datasource` パラメータである場合は除きます。それ以外の場合、*must declare data source … in `uses`* というエラーが発生します。接続のメソッドはシステムの種類に依存します（行の場合は `partitions` + `read`、`write(spec, rows)`、`list_files`、`read_bytes`、`write_bytes`、など）。すべての項目で使用する場合は `setup` で開きます。

**`ctx.secret(name)`** は、管理者がワーカーに環境変数 `IDFP_SECRET_<NAME>`（名前は大文字）として提供した秘密を返します。存在しない場合はエラーが発生します。秘密を返したり、ログに記録したりしないでください。

### 入力の読み込み: `Item` と `Group`

`input_kind = "file"` の場合、`Item` を取得します:

| | |
|---|---|
| `item.key`, `item.uri` | アイテムのキーとデータのアドレス |
| `item.meta`, `item.fields` | 以前のステップからの小さな事実（サイズ、拡張子、行数など） |
| `item.read_bytes()`, `item.read_text()`, `item.read_json()` | 全体のコンテンツ |
| `item.open("rb")` | バイトをストリーム処理するためのファイルオブジェクト |
| `item.rows()` | 表の行（CSV、JSON Lines、Parquet、ORC、JSON、データベースページなど）をストリーム処理（メモリよりも大きい表でも問題ありません） |
| `item.local_path()` | ローカルのファイルパス（必要に応じてノードにダウンロードされます） |

アグリゲートには `Group` が渡されます（`group.key`, `group.count`, `group.by`, `group.value`）: `group.items()` は各メンバーを `Item` として取得し、`group.values()` は各メンバーを `input_kind` として読み込み、`group.records()` は各メンバーのすべての行をストリーム処理します。`combine` では、`parts.states()` がスライスごとの結果を提供します。

### 大規模な表の書き込み: `TableWriter`

メモリよりも大きい表を書き込むには、行を `TableWriter` にストリーム処理し、保存します。行はローカルのテンポラリーファイルに保存され、その後1つずつアップロードされます。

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

- すべての形式は、各行のすべてのフィールドを保持します。CSV および Parquet では、列は最初に出現した順序ですべてのフィールドを含み、フィールドがない行は空の値（Parquet では `null`）になります。行はローカルの一時ファイルに待機し、テーブルは `store` に書き込まれます。
- Parquet は、すべての行から各列の型を推論します（整数と小数が混在する場合は小数になります）。値が他の型（数値とテキストなど）を混在させる列はテキストとして保存されます。
- `store` は、`rows` フィールドと渡されたフィールドを含む `Written` を返します。

### 子プロセス: `spawn_target`

オペレータは、たとえば GPU でモデルにデータを準備する CPU ワーカーなどの独自のプロセスを開始できます。それらは multiprocessing の **spawn** で開始し（CUDA および Ray のスレッドの隣で安全）、関数を `spawn_target` でラップします：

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

- **なぜラッパーが必要か:** IDCPは、あなたのパッケージをプライベートなモジュール名の下でロードするため、新しいプロセスが`prepare_main`の名前で見つけることはできません。`spawn_target`はパッケージの場所を覚えており、新しいプロセスで同じ方法でロードします。
- プロセスはワーカーが生きている間だけ生きています（`setup`は各ワーカーごとに1回実行されます）。`daemon=True`を設定することで、ワーカーとともに停止します。
- 例: `topic_classify`パッケージ（そのトークナイザープロセス）。

## どのメソッドを書くべきか

オペレータの**形状**によって、プラットフォームが呼び出すメソッドが決まります。アグリゲートのみが選択肢を持ちます。

| 形状 | あなたが書く | 呼び出される入力 | 呼び出されるタイミング |
|---|---|---|---|
| **map**（デフォルト） | `process(value, ctx)` **または** `process_batch(values, ctx)` | 1つのアイテムの入力、またはそれらのリスト | 各アイテムごとに1回、またはバッチごとに1回 |
| **split** | `process(value, ctx)` で**yield**する子アイテム | 1つのアイテム | 各アイテムごとに1回；各yieldされた値が子アイテムになります |
| **merge** | `process(group, ctx)` | 1つの親の子アイテム | 各親ごとに1回 |
| **aggregate** | `process(group, ctx)` **または** `partial(group, ctx)` + `combine(parts, ctx)` | 全てのアイテム、または1つの`group_by`グループ | 詳細は以下を参照 |
| **sink** | `process(value, ctx)` | 1つのアイテム | 各アイテムごとに1回；小さなレシートを返す |
| **source** | `partitions(ctx)` + `list(partition, ctx)` | 何もありません：アイテムを作成します | `partitions`は1回、`list`はパーティションごとに並列で1回ずつ呼び出されます |

`setup(self, ctx)`はすべての形状に対してオプションです：ワーカーごとに1回実行され、アイテムの処理が始まる前に実行されます（モデルをロードする、クライアントを開くなど）。

**map: `process` または `process_batch` はどちらか？** プラットフォームは常にアイテムをワーカーにバッチ単位で送信します（ステップの**バッチサイズ**、デフォルトは8；mergeとaggregateステップでは1）。`process`を使用すると、バッチ内の各アイテムごとにメソッドが呼び出されます。`process_batch`を使用すると、バッチ全体が一度に処理されます。コードが複数のアイテムを一度に処理するときに高速化される場合にのみ`process_batch`を使用してください。返すリストは**同じ長さと順序**でなければなりません。`process_batch`が失敗した場合、プラットフォームはアイテムを1つずつ再試行するため、のみ悪いアイテムが失敗します。クラスに両方がある場合、`process_batch`が使用されます。

**aggregate: `process` または `partial` + `combine` はどちらか？** サイズによって選択します：

- **`process(group)`**: 1つの呼び出しでグループ全体を処理します。`group.items()`、`group.values()`、`group.records()`（ストリーム形式）でメンバーを読み込みます。シンプルで、小規模および中規模データには適しています。例: `chunk_threshold`。
- **`partial(group)` + `combine(parts)`**: 1つのワーカーに収まらないデータの場合。グループはスライスに分割され、`partial`は各スライスに対して**並列に**異なるワーカーで実行され、部分的な結果を返します。`combine`はそれらを最終的な結果に統合します（`parts.states()`で読み込みます）。例: `summarize_items`、`dedupe_records`、`curator_text_exact_dedup`。

```
members ─┬─ slice 1 → partial ─┐
         ├─ slice 2 → partial ─┼─▶ combine → one result
         └─ slice 3 → partial ─┘
```

プラットフォームは、クラスが**両方**`partial`と`combine`を持つ場合、それらを自身でスライスします。`process`のみの場合、グループは1つの呼び出しになります。スライスサイズはステップで設定します（**入力 → スライスサイズ**、並列スライスあたりのメンバー数、デフォルトは1000；0: グループごとに1つのタスク）。1つのスライスに収まるグループは、`partial`と`combine`を1つのタスクで一緒に実行します。

`partial`と`combine`のルール:

- `partial`は**JSON値**（dict、list、number）を返します。大きな部分結果の場合は、ファイル（`Output`、または`TableWriter.store`からの`Written`）を返します。`parts.states()`はJSON値を値として、ファイルを`Item`ハンドルとして返します。
- `combine`は、メンバーがどのようにスライスされたかに関係なく同じ結果を返さなければなりません。合計やカウントは足し算され、リストは**メンバーの順序に従って**結合されます（スライスはキーの順序で到着します）。
- 後続の実行では、メンバーが変化したスライスのみが再計算されます。

**要約:** デフォルトでは`process`を使用します。コードがバッチ処理で速い場合は`process_batch`を使用します。集計処理が非常に大きなデータに対して必要である場合のみ`partial`＋`combine`を使用します。ソースに対しては`partitions`＋`list`のみを使用します。各形状については下記に完全な例があります。

## 1つの形状ごとに1つの例

### map: 1つの項目入力、1つの出力（バッチバージョンあり）

```python
from flowsdk import Operator

class Uppercase(Operator):
    input_kind = "json"

    def process(self, doc, ctx):
        return {**doc, "title": doc.get("title", "").upper()}
```

バッチ全体で1つ1つよりも速く処理できる場合（例：MLモデル）、`process_batch`を実装してください：リストを受け取り、同じ長さと順序のリストを返してください。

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

子供たちが自分自身が書いたファイル（大きなテーブルのチャンク、アーカイブからのファイル）を指している場合、`NewItem(key=..., uri=..., meta=..., fingerprint=...)` を辞書ではなく返すようにしてください。これにより、それ以上何も書かれません。`split_records` と `unzip_files` もこのように動作します。

### merge: 一つの親の子供たちを一つの出力に戻す

分割後、マージステップはすべての子供が到着した時点で、それぞれの親の子供たち（順序を保ちながら）を収集します。フロー内で、マージステップの **Merge the children of** を分割ステップに設定してください。`process` では、親が `Item` として渡されます。`group.meta["members"]` は、子供たちの出力を順序付きでリストアップします（ドロップされた子供は欠落しています）。

```python
class JoinParagraphs(Operator):
    shape = "merge"
    input_kind = "file"
    output_ext = ".md"

    def process(self, group, ctx):
        uris = group.meta.get("members") or []           # the children's outputs, in order
        return "\n\n".join(ctx.storage.read_text(u) for u in uris if u)
```

### aggregate: 全ての項目（または1つのグループ）を1つの出力にまとめる

入力ステップが完了した後に1回実行されます。ステップで**Group by**が設定されている場合（例: `category`）、各値に対して1回ずつ実行されます。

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

巨大な入力の場合は、`partial` + `combine` を `process` ではなく実装してください：グループのスライスが複数のワーカーで実行され、その後、1つのcombineが行われます。

```python
    def partial(self, group, ctx):                        # one slice
        return {"total": sum(float(r.get("amount") or 0) for r in group.records())}

    def combine(self, parts, ctx):                        # all slices' results, in order
        return {"total": sum(p["total"] for p in parts.states())}
```

### sink: 実行の外に各項目をどこかに書き込む

```python
class SaveOrders(Operator):
    shape = "sink"
    input_kind = "records"
    deterministic = False

    def process(self, rows, ctx):
        n = ctx.datasource("orders-db").write({"target": "orders", "key": ["order_id"]}, rows)
        return {"written": n}                             # a small receipt
```

`orders-db` をステップの **uses** に宣言します。キー（アップセット）で書くことでリトライが安全になります。シンクに `deterministic = False` をマークしてください：それ以外の場合、入力が変化していない再実行では古いレシートが再利用され、何も書き込まれません。

### ソース: 項目を生成する

```python
from flowsdk import NewItem, SourceOperator, param

class DailyFiles(SourceOperator):
    params = {"days": param(7)}

    def partitions(self, ctx):                            # listed in parallel
        return list(range(self.p["days"]))

    def list(self, day, ctx):
        yield NewItem(key=f"day-{day:02d}", uri=f"idfp://cold/daily/{day:02d}.csv", fingerprint=f"day-{day}")
```

`partitions` returns a list of small JSON values (default: one partition, `None`); `list` is called once per partition and yields `NewItem`s:

| `NewItem` field | Meaning |
|---|---|
| `key` | unique within the step; usually a relative path without extension |
| `uri` | where the item's data is (`idfp://…`), or `None` |
| `meta` | small facts (size, extension, …), passed on to later steps |
| `fingerprint` | anything that changes when the data changes (a checksum, size + change time) |

The **fingerprint** (e.g. a file's size and change time) lets later runs reuse results of unchanged items. Without one, nothing can be reused.

## The contract

1. Work on one item or batch and keep **no state between items**: many copies run at once, in any order, on different machines.
2. Do slow one-time work in `setup()`.
3. **Return** results; let the platform write them. Write files yourself only for huge outputs (`flowsdk.TableWriter`, `ctx.storage`, then return `Written`).
4. Be **idempotent**: the same item run twice (a retry) must give the same result.
5. **Stream** big inputs: `item.rows()` for tables, `item.open()` for bytes; never `read_bytes()` on huge files.
6. Raise an exception for a bad item: that item fails (and is retried, up to the step's **max attempts**, default 3); the others go on. Write a clear message: it is shown on the run page.

## キャッシュと決定性

IDCP は、以下の項目が変更されていない場合、アイテムの以前の結果を再計算せずに再利用します：

- オペレータのバージョン（インラインコードやワークコピーの場合、コードそのもの）；
- ステップのパラメータ（`${params.name}` が埋め込まれた後）、形状、入力の種類、出力拡張子；
- フローにパラメータがある場合、その実行のパラメータ；
- アイテムキーとその入力（フィンガープリント）。

`deterministic = False` はこの挙動をオフにします：すべての実行ですべてのアイテムを再計算します。これは、LLM、Web呼び出し、固定シードなしのランダムサンプリング、シンク、時計を読み込むなど、再現性が不要な処理に使用します。ステップは `cache: true` または `cache: false` でこの設定を上書きできます。

注意点：

- **実行パラメータはキャッシュキーの一部です。** どの実行パラメータも変更すると、ステップが再実行されます（実行パラメータを持たないフローは影響を受けません）。ステップパラメータ（`limit: ${params.limit}`）は、ステップがどの値を使用しているかを明確にするためにまだ有効です。
- あなたのオペレータの**新しいバージョン**は、そのオペレータを使用するすべてのステップのアイテムを再計算します。
- リソースと要件はキーの一部ではありません：それらを変更しても結果は再利用されます。
- 一貫性のあるランダム性が必要な場合は、`ctx.seed(item.key)` または `seed` パラメータを使用して、`deterministic` を `True` のままにできます。

## パッケージ: operator.yaml

すべての公開されたオペレータは、**パッケージバージョン**です：ルートに `operator.yaml` があり、Python コードが隣接している zip ファイルです。エディタがこの zip ファイルを自動で構築します。自分で作成して、**複数のオペレータを1つのパッケージにまとめ**る（コードを共有し、バージョンを一緒に管理する）か、**IDCP 外部で作成したコードをアップロード**する場合に使用します（オペレータ → パッケージ (.zip) のアップロード）。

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

## 編集、テスト、公開

1. **オペレータ → 新しいオペレータ**: コードを書く; 右側のパネルには名前、バージョン、形状、説明、依存関係があります。**チェック**はコードを実行せずにあなたの宣言を読み込みます。**公開**はバージョン `0.1.0` を作成します。
2. 後で変更する場合は、**そのオペレータのページで編集**します。**保存**は2つの動作のどちらかを行い、タイトルの横にあるバッジがどちらかを示します (*実行によって使用されている* / *まだどの実行も使用していない*)：
   - どの実行も最新バージョンを使用していない場合、**保存**はあなたの変更 (コード、パラメータ) をそのバージョン、同じ番号に直接書き込み、すべてのフローで即座に反映されます;
   - 一度実行が使用した場合 (またはバージョンが取り消された場合)、バージョンはロックされます: **保存**は**作業コピー** (バージョンなし) を保持します。どちらの場合も説明は即座に適用されます。
3. フロー内で作業コピーをテストします: ステップの **論理** タブで **バージョン** を `draft` に設定し、その後 **フローを実行** (いくつかの項目を試すには **サンプル** を選択) します。
4. 効果が確認できた場合: **次のバージョンを公開** (例: `0.1.1`) します。**作業コピーを破棄**すると、最新バージョンに戻ります。

公開されたバージョンが悪かった場合、**取り消す**ことで、"latest" に依存しているフローは前のバージョンに戻ります。修正したバージョンを公開してください。**削除**は、どのフローも使用していないオペレータを完全に削除します。

**共同編集者**。オペレータのページで、所有者 (または管理者) は、所有者の行の下に **共同編集者** を追加できます: これらは作業コピーを変更し、テストし、新しいバージョンを公開できるようになります (所有者と同様ですが、オペレータを削除したり、譲渡したり、リストを変更することはできません)。公式オペレータは管理者のみが変更できるため、共同編集者はいません。**オペレータ**ページの **マイ** フィルターは、あなたが所有または共同編集しているオペレータを表示します。

小さな一時的なロジックは、**フロー内でインライン**に (新しいインラインロジック) 作成することもできます。**オペレータに昇格…** は、再利用価値があるときにオペレータに変換します。

## テスト

**1. 検証。** すべての変更後、**チェック**をクリックしてください：形状、入力の種類、およびすべてのパラメータが一覧表示される必要があります（*コードを実行せずに宣言が読み込まれます*を参照）。

**2. 自分のマシン上の純粋なPython。** オペレータは通常のクラスです：パラメータ値で作成し、`process`を呼び出します。`ctx`を使用しないメソッドは、何も必要ありません。

```python
from size_class import SizeClass          # your file

op = SizeClass(limit_kb=50)               # unknown parameter names raise an error, as in a flow
assert op.process({"size": 80_000}, None) == {"size_kb": 78.1, "size_class": "large"}
assert op.process({"size": 10_000}, None)["size_class"] == "small"
```

分割する場合、呼び出しを `list(...)` で囲みます。`ctx` を使用するコードでは、使用する属性（`log`、`run_id` など）を持つ小さな代替オブジェクトを渡してください。

**3. サンプル実行。** フロー内で作業コピー（`draft`）を使用し、**サンプル**をいくつかの項目に設定して実行します。実行ページで項目を開き、出力、フィールド、および失敗した場合のエラーとトレースバックを確認してください。

**4. それぞれ1つのテストに値するエッジケース:** 空ファイル、必要なフィールドがない行、特殊な文字を含むテキスト、非常に大きな入力（ストリーム処理されますか？）、同じ項目が2回出現する（同じ結果になりますか？）。

## インラインロジックかオペレータか？

| | インラインロジック | オペレータ |
|---|---|---|
| 位置 | 1つのフローのステップ内 (**新しいインラインロジック**) | **オペレータ**、すべてのフローで使用可能 |
| バージョン | なし: コードはフローの一部 | バージョン付き、取り消すことが可能 |
| 適しています | 一時的な接続: 結合、リネーム、このフローだけに必要なルール | 複数のフローで使用されるロジック、または他のユーザーによって使用されるロジック |

インラインコードはオペレータと同じ契約と宣言に従います（`Operator` を継承する1つのクラス）。再利用価値がある場合、ステップのコードを開き、**オペレータに昇格…** をクリックします。名前、バージョン、説明を入力し、公開します。*このステップで使用する* にチェックを入れると、ステップは新しいオペレータを使用するようになります。詳しくは、[フローの構築](/docs/building-flows) にある *インラインからオペレータへ、そして逆も* を参照してください。

## 一般的なエラー

| メッセージ | 原因 | 解決策 |
|---|---|---|
| *expected exactly one Operator subclass* | 複数のクラスが `Operator` を継承している（または継承していない） | 使用するクラスを **Class** に記入 |
| *unknown parameter(s) …* | ステップがオペレータが宣言していないパラメータを設定している | 名前を修正 |
| *params['name'] (line N): only plain values, param(...) and module-level constants can be read without running the code* | `params` 内の値が計算されている（算術、関数呼び出し、インポートされた名前など） | デフォルト値を plain value として記入し、**Check** を実行 |
| *must declare data source … in `uses`* | コードが `ctx.datasource(name)` を呼び出している | ステップの **Inputs** タブにデータソースを追加 |
| *process_batch returned 3 results for 8 inputs* | `process_batch` が別の長さのリストを返した | 入力ごとに1つの結果を順番に返す |
| *secret … is not available to this step* | シークレットがワーカーに渡されていない | 管理者に相談 |
| *… already exists (versions are immutable)* | 既存のバージョン番号を公開している | 次のバージョンを使用 |
| *… is yanked* | ステップが番号で指定された yanked バージョンを要求している | 他のバージョンを使用するか、Version を空欄に |
| `ModuleNotFoundError` | ライブラリがワーカーにインストールされていない | **Requirements**（またはワーカーイメージ）に追加 |
| *requirements: numpy>=2: clash (the worker image has numpy 1.26.4 …)* | パッケージが Ray または IDCP が実行されているイメージのパッケージを置き換える | イメージにあるバージョンを使用するか、管理者にイメージを変更してもらう |
| *requirements: …: missing (the package index has no version that fits)* | 会社のパッケージサーバーにそのパッケージまたはバージョンが存在しない | 名前またはバージョンを修正するか、パッケージサーバーに追加してもらう |
| ステップの最初のバッチが数分待機する | そのワーカーでパッケージがインストールされている（1つのワーカーごとに1回） | 通常の挙動です。パッケージが大きい場合は、ワーカーイメージにパッケージを含めるのが良い |

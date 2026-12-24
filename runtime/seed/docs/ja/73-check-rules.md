# チェックルール
<!-- translation: source=84c6beba56fa3fa3 machine -->

品質チェックは、**ルール**を使用します：チェック対象となる項目と、データが失格となった場合の条件です。このページは、チェックで使用可能な10つのビルトインルールと、チームが自分で作成する**チェックルール**（プリセットと式ルール、**データ品質 → チェックルール**でリストされています）の参照です。チェックが設定されている場所、チェックがどのように実行され、その結果の意味については、[チェック結果](/docs/data-quality)をご覧ください。

## 品質チェックルール

これは10つのルールの完全な参照です。これらは、ほとんどのデータチームが使用するチェックです：dbt、Great Expectations、Sodaなどのツールでも同じアイデアが見られます。これらは一般的な実践であり、正式な基準ではありません。最後の3つ（*テキスト長さ*、*チャット形式*、*少量の個人データ*）はAIトレーニングデータ向けに設計されています。

### ルール一覧

| ラベル（UI） | YAML名 | 填充 | 通過条件 |
|---|---|---|---|
| **少なくともN行** | `min_rows` | 最小値 | データが少なくとも*最小値*行以上である |
| **常に空ではない** | `not_null` | フィールド | すべての行がフィールドに値を持つ |
| **一意** | `unique` | フィールド | フィールドの値が2行以上で重複しない（空の値は無視される） |
| **許可された値のみ** | `in_set` | フィールド、許可された値（`a, b, c`） | すべての非空値がリストにある |
| **範囲内** | `range` | フィールド、最小値と/または最大値 | フィールド内のすべての数値が最小値と最大値の間にある |
| **空値が少なめ** | `max_empty` | フィールド、最大割合（%） | この割合以下の行がフィールドを空にしている |
| **行数の大幅な減少がない** | `max_drop_ratio` | 最大割合（%） | 以前の成功した公開実行からの行数減少がこの割合以下である |
| **テキスト長さ** | `text_length` | フィールド、最小値と/または最大値 | すべての行のテキストが最小値と最大値の文字数の間にある |
| **チャット形式** | `chat_format` | フィールド | すべての行のフィールドが有効な会話（メッセージのリスト）である |
| **少量の個人データ** | `max_pii` | 最大割合（%）；フィールド、またはすべてのテキストフィールドに空で指定 | この割合以下の行にメールアドレス、電話番号、またはクレジットカード番号が含まれている |

すべてのチェックには、**重大度**（*エラー*（デフォルト）または *警告*）があり、**警告閾値**を持つこともできます（*1つのチェックにおける警告閾値とエラー閾値*を参照）。これらの10つのビルトインルールに加えて、**チェックルール**ページで作成されたチェックルールを選択できます（*チェックルール：プリセットと式ルール*を参照）。

### すべてのチェックで共有されるルール

- **フィールド** は、データ内のトップレベルのフィールド（カラム）名であり、`Status` と `status` は異なる。ネストされたフィールド（`customer.id`）はサポートされていない。**スペルを確認する:** どの行にも存在しないフィールドは *未チェック* とされ、存在するフィールドは `field "Status" not found in the data (fields: id, status, amount, text, messages)` と表示される。*少量の個人データ* がフィールド名を指定する場合も同様である。フィールドが存在するが、いくつかの行で空欄になっている場合は、通常の評価が行われる。
- **空欄** は、欠損、`null`、スペースのみのテキスト（または空欄）、空リスト `[]` または空オブジェクト `{}` を意味する。`0` と `false` は値であり、空欄とはみなされない。
- **割合 (%)** は 0 から 100 までのパーセンテージ（小数も許可: `0.5`）として入力される。YAML では、`ratio` の下で 0 から 1 までの分数として表される: 5% は `0.05` となる。
- **CSV および TSV** ファイルはテキストのみを含む。テキストとして記述された数字も *範囲内* のチェックに含まれる。空セルは空欄とみなされる。
- 結果の詳細には常に悪い行数が表示される。例えば `1 of 4 rows empty (25.00 %)` となる。

### サンプルテーブル

以下のすべての例では、同じ小さなテーブルを使用しています: 4行、ステップの出力。

| id | status | amount | text | messages |
|---|---|---|---|---|
| 1 | paid | 120 | `"Thanks, it works."` | `[{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello!"}]` |
| 2 | paid | -5 | `""` | `[]` |
| 3 | refunded | 40 | `"Call me at 0123 456 789"` | `"Hi"` |
| 3 | lost | 3000 | `"ok"` | `[{"role": "bot", "content": "ok"}]` |

このテーブルには意図的にいくつかの問題があります: `id` 3が2回出現している、予期しないステータス`lost`、負の金額とそれほど大きくない金額、空のテキストと非常に短いテキスト、テキスト内に電話番号が含まれている、そして3つの破損した会話があります。

### 各ルールの詳細

#### 最小行数 (`min_rows`)

- **入力:** *Min*、整数。これはフォームとYAML（`args: { min: 1 }`）で必須であり、フォームでチェックを追加する場合は1を入力するだけで開始できます。
- **判断方法:** ステップのすべての項目の行数をカウントし、*Min* 以上の行数がある場合に通過します。*Min* 0は常に通過します（行数を記録するだけで最小値を確認しません）。負の*Min*は拒否されます。
- **例:** *Min* 1は「4行（少なくとも1行）」で通過します。*Min* 10は「4行（少なくとも10行）」で失敗します。
- **使用目的:** 最も一般的な静かな失敗を検出するために使用します。**空またはほぼ空の結果**、例えば、何も返さないソース、過度に厳しいフィルタ、または間違ったパス。重要な出力に対して*Min* 1を設定することは良い習慣です。
- **注意点:** ファイル形式（PDFなど）のステップでは、このチェックは*実行されません*。ウォーターマーク（インクリメンタル読み取り）は静かな日に何も新しいデータが見つからない場合、正しい挙動です。そのような場合は警告を使用するか、後のステップでチェックしてください。
- **重大度:** *エラー*。空の出力は、通常、後続処理で望まれることはほとんどありません。

#### 未入力 (`not_null`)

- **入力:** *フィールド*.
- **判定方法:** すべての行がそのフィールドに値を持つ必要があります。空欄は欠損値、`null`、空白のテキスト（スペースのみ）、`[]` または `{}` を意味します。`0` と `false` は問題ありません。
- **例:** `text` では「4行中1行が空欄（25.00 %）」（行2）となり失敗します。`id` では「4行中0行が空欄（0.00 %）」となり通過します。
- **使用例:** 次のステップで必要不可欠なフィールド（ID、キー、モデルの学習に使用されるテキストなど）に適用します。
- **注意点:** 1行の空欄でもチェックが失敗します。少数の空欄が許容される場合は、*少数の空欄* を使用してください。
- **重大度:** IDやキーに対しては *エラー*、それ以外のフィールドに対しては *警告* です。

#### 一意 (`unique`)

- **入力:** *フィールド*.
- **判定方法:** どの2行もそのフィールドに同じ値を持つことはできません。繰り返しはすべてカウントされます。同じ値を持つ3行は2つの重複とみなされます。空欄は無視されます。値は厳密に比較され、型も考慮されます。テキストの `"3"` と数値の `3` は異なるものとみなされ、`1` と `1.0` も異なります。すべての異なる値をメモリに保持しますが、**5,000,000 個を超える異なる値**があるとメモリ不足になるのではなく、「チェック未実施」として報告します。
- **例:** `id` では「4行中1行が重複（25.00 %）」（2番目の `3`）となり失敗します。
- **使用例:** IDやキーに適用します。通常、重複したキーは結合で行数が倍になることや、同じファイルが2回読み込まれたことを意味します。
- **注意点:** 空欄はカウントされませんので、キーが常に存在する必要がある場合は *未入力* を追加してください。チェックはこの実行のデータのみを対象とし、ターゲットテーブルにすでに存在する行は考慮しません。非常に大きな出力（50万を超える異なるキー）ではチェックが実行できません。重大度が *エラー* で、実行が失敗します。
- **重大度:** ユニットアップサートや結合に使用されるキーに対しては *エラー* です。

#### 許可された値のみ (`in_set`)

- **入力:** *フィールド* と *許可された値*、カンマで区切ります: `paid, refunded`。カンマの前後にあるスペースは無視されます。
- **判定方法:** すべての空でない値がリストの中にある必要があります。値はテキストとして比較され、大文字小文字が区別されます: 数字 `1` は `1` と一致しますが、`Paid` は `paid` と一致しません。空の値は無視されます。
- **例:** `status` が `paid, refunded` の場合、"4 行中 1 行が許可されていない (25.00 %)" (`lost`) と失敗します。
- **使用例:** コードやカテゴリ (ステータス、言語、ラベル、カテゴリなど) に使用します。これはスペルミスや想定外の値、または列が移動した場合に気づくのに役立ちます。
- **注意点:** 入力フォームで入力する際、値にカンマが含まれることはできません (YAML を使用し、`values` をリストとして指定してください)。真偽値のフィールドは `True` と `False` (大文字で始まる) として比較されます。小数はデータに書かれたように比較されます: `1.0` は `1` と一致しません。
- **重大度:** 後続のステップが値によって分岐する場合、*エラー* とします。新しい値が単に知る価値があるだけの場合は *警告* とします。

#### 範囲内 (`range`)

- **入力:** *フィールド* と *最小値* および/または *最大値* (少なくとも1つは入力してください)。両方の制限値は含めます。一方を空にすることで「制限なし」とします。
- **判定方法:** フィールド内の数値は少なくとも *最小値* 以上で、最大値以下である必要があります。テキストとして書かれた数値 (`"42"`) も含みます。数値でない値 (文字、日付、真偽値) と空の値は **スキップ** されます。
- **例:** *最小値* 0 と *最大値* 1000 で `amount` がチェックされると、"4 行中 2 行が範囲外 (50.00 %)" (-5 と 3000) と失敗します。
- **使用例:** 自然な制限がある値に使用します: 金額は負の値にならない、スコアは 0 から 1 の間、年齢は 130 未満、ページ数は 0 以上など。
- **注意点:** 数値でない値はスキップされるため、テキストでいっぱいのフィールドは通過します。フィールドが必ず入力される必要がある場合は *空欄不可* を追加してください。日付はこのチェックでは確認できません。
- **重大度:** 無理な値 (負の数) に対しては *エラー*、"異常に大きい" 値に対しては *警告* とします。

#### いくつかの空値 (`max_empty`)

- **入力:** *フィールド* と *最大割合 (%)*。
- **判定方法:** *決して空にならない* と同様ですが、許容範囲があるため、空行の割合が指定された割合以内であれば通過します。0% は *決して空にならない* と同様の動作を行います。
- **例:** `text` が 30% の場合、通過します（「1 of 4 行が空（25.00%）」）；10% の場合、失敗します。
- **使用例:** ほとんどの場合を埋めるべきオプションフィールド（説明、タイトル、言語など）で、突然の空値の増加が上流で何かが壊れたことを意味する場合に使用します。
- **注意点:** まず、データセットの *スキーマ* タブでフィールドの *空* 割合を見て、通常のレベルより少し上に限界を設定してください。そうでないと、通常の日には失敗します。
- **重大度:** 最初は *警告*；通常のレベルを把握した後は *エラー* にします。

#### 行数の大幅な減少 (`max_drop_ratio`)

- **入力:** *最大割合 (%)*: データがどれだけ小さくなるかを示します。
- **判定方法:** この実行の行数と、同じフローの同じステップの**最後に成功した公開バージョンの実行**の行数を比較します（どのバージョンでも、最新のバージョン）。行数が指定された割合以上減少した場合、失敗します。増加は常に問題ありません。比較対象となる実行がない場合は、通過します（「4 行；比較対象となる以前の公開実行がありません」）。
- **例:** 最後に成功した公開実行は 10 行、この実行はサンプルテーブルの 4 行です：60% の減少。20% の場合、失敗します（「4 行、10 行前：60.0% 減少（最大 20.0%）」）。70% の場合、通過します。
- **使用例:** ほぼ安定または増加するべき出力（毎日のフルエクスポート、クリーンされたコーパスなど）で、ソースがデータの半分を提供したか、またはフィルタが突然あまりにも多くのデータを削除したことを検出します。
- **注意点:**
  - **インクリメンタル読み込み**（ウォーターマーク）には使用しないでください。それらは新しい行のみを読み込むため、行数は自然に増減します。
  - すでにこのステップでチェックが実施された実行のみが比較対象になります。チェックを追加した後の最初の実行は通過し、比較は次の実行から始まります。
  - テスト実行も比較対象になりますが、それらは比較対象にはなりません。失敗した実行も比較対象にはなりません。実際の減少が発生した後、データが戻るか、限界を変更するまで、すべての実行が失敗します。
  - データセットの *品質* タブでは、比較は書き込みフローとステップごとに実施されます。
- **重大度:** 最初は *警告*（減少は正当な場合もあります）；常に減少が壊れたソースを意味する場合に *エラー* にします。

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

#### 小規模な個人データ (`max_pii`)

- **入力:** *最大割合 (%)*; および *フィールド*, または空欄にすることで、行の**すべてのテキストフィールド**を調べます。
- **判定方法:** 以下のいずれかを含む行をカウントします。
  - **メールアドレス** (`name@example.com`);
  - **電話番号**: 国際番号で `+` から始まる、またはスペース、ドット、ハイフン、かっこで区切られたグループに分かれた数字、例えば `0123 456 789`;
  - **クレジットカード番号**: 13〜19桁で、カードチェックサムを通過するもの（通常の長い数字はカウントされず、ハッシュやIDなどの長い単語の中の数字はカウントされません。`mask_fields` で `hash` でマスクされた値はカウントされます）。

  その行の割合が指定された割合を超えない限り、通過します。
- **例:** 空欄で 0 % に設定すると失敗します: "4 行中 1 行が個人データを含みます (25.00 %)"（行 3 の電話番号）。30 % に設定すると通過します。
- **使用例:** 自社チームから流出するデータや、モデルが学習するデータを公開する前に使用します。
- **注意点:**
  - これは速いスクリーンで、保証ではありません: 名前や郵便番号は検出されません。
  - 3つのグループに分かれた数字、例えば注文番号 `120-4500-7781` は電話番号のように見え、カウントされます。日付 (`2024-01-15`) はカウントされません。
  - フィールドが空欄の場合、行の**すべてのテキスト**を読み込みます（リストやオブジェクト内も含む、`messages` などの会話も）、最大で 8 レベルまで読み込みます。リストまたはオブジェクトを保持する名前付きフィールドも同様に読み込まれます。
  - 個人データを削除またはマスクするクリーンアップステップ（例: `mask_fields`）と併用し、このチェックを安全網として維持してください。
- **重大度:** 自社チームから流出するデータで 0 % は *エラー*、内部データで小さな割合は *警告* です。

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

### チェックは一緒に評価されます

チェックは一緒に同じデータ上で実行されるため、互いに比較されます：あるステップのチェック、あるデータセットのチェック、そしてステップのチェックとそのステップが書き出すデータセットのチェック。各チェックには番号がつけられ、入力中に問題がある場合、チェックの下に赤（拒否）または黄色（警告）で表示されます。保存する際も同じルールが適用され、フローはエラーを表示し、公開または実行できません。品質タブも保存を拒否します。

| 2つのチェック… | 例 | 結果 |
|---|---|---|
| 同じルールを2回使用 | *少なくともN行* 1を2回使用；*空でない* `id` と *空値が少ない* `id` 0% | 拒否: "チェック2 (min_rows) はチェック1を繰り返しています"（別の深刻度でも同様：1つだけ保持） |
| 同じまたは低い深刻度で、緩いチェック | *少なくともN行* 1と100；*空値が少ない* `text` 10%（警告）と *空でない* `text`；*空でない* `messages` と *チャット形式* `messages`（チャットは常に空でない） | 拒否: "チェック1 (min_rows) は追加する内容がありません: チェック2 (min_rows) は厳格で同等またはより深刻です。チェック2が失敗しない限り、チェック1が失敗しない限り、チェック2の詳細には数値が表示されます" |
| 高い深刻度で緩いチェック | *少なくともN行* 1（エラー）と 1000（警告） | 允許され、ヒントが表示されます: "チェック1 (min_rows ≥ 1) とチェック2は1つのチェックにまとめられます: エラーは1、警告は1000（警告の限界）です。チェック1とチェック2を1つのチェックに置き換えて、**限界で警告**を設定してください" |
| 両方が通過することはできません | 1つのフィールドに *許可された値* `a, b` と `c`；*テキスト長さ* 最小50と最大10の別のチェック；*許可された値* `500, 900` と *範囲内* 最大100；*一意* が1つのフィールドに適用され、*チャット形式* と *テキスト長さ* 最小1（リストは長さ0とみなされる） | 拒否: "チェック2 (in_set status) はチェック1 (in_set status) と矛盾しています: 両方のチェックによって許可される値はありません" |
| 行数で両方が通過することはできません | *少なくともN行* 5、*空でない*、*一意* と *許可された値* `a, b` が1つのフィールドに適用される | 拒否: 5行は5つの異なる値を必要とし、許可されるのは2つだけです |
| 間違いのように見える | *許可された値* `1, 500` と *範囲内* 最大100（500は決して通過しません）；*範囲内* が *チャット形式* フィールドに適用される（数値は見ません） | 警告；保存は可能 |

警告限界を持つチェックはここでは2つのチェックとして扱われます（エラーレベルと警告レベル）；自身の2つのレベルは比較されません。異なるスコープ（この実行の行、全体のデータセット）を持つチェックは異なるデータを検査し、比較されません。**プリセット**は、それに基づく組み込みルールと同じように評価され、保存された限界が適用されます；**式ルール**は、同じルール、バージョン、限界を2回使用した場合にのみ正確な繰り返しとして比較されます。

異なるフィールドのチェックは衝突しません。許容される比率（`ratio`、YAML）を持つチェックは、他のチェックと矛盾しているとはみなされません：いくつかの行が失敗しても許容されます。ステップのチェックとデータセットのチェックが繰り返し行われる場合、**警告**のみが表示されます（異なるユーザーがそれぞれ変更するため、フローの作成者が自分の保証を保持するため）；一方で、それらの間の矛盾は拒否されます。なぜなら、そのステップのすべての実行が失敗するからです。

### YAMLでのチェック

フローのYAMLにおいて、ステップのチェックは`checks`の下にあるリストです。それぞれには`check`（YAML名）、`args`、オプションで`severity`（`error`、デフォルト、または`warn`）、およびオプションで警告限界`warn`があります。シェアは小数で表され、`0.05`は5%を表します。チェックルールは`rule`と`version`で名前を指定し、`check`ではなく指定します（*YAMLでのチェックルール*を参照）。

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

各チェックが必要とする引数: `min_rows` には `min` が必要; `max_empty`、`max_drop_ratio` および `max_pii` には `ratio` が必要; `range` および `text_length` には `min` または `max` が必要; それ以外の `min_rows`、`max_drop_ratio` および `max_pii` 以外のものは `field` が必要; `in_set` には `values` という少なくとも1つの値を持つリストが必要です。限界は可能でなければなりません: `min` が `max` を上回ってはいけません。`min_rows` および `text_length` には整数で、負の値は許容されません。ルールが読み取らない引数は拒否され、無視されることはありません (例えば `max` が `min_rows` に指定されている場合: 「最大N行」のルールはありません)。チェックがどれか1つを欠いているか、不可能な限界を持つフローはエラーを表示し、公開または実行できません。データセットの品質タブは、そのデータセットを保存しません。

ヒント (YAML 限定): `not_null`、`unique`、`in_set`、`range`、`text_length` または `chat_format` に `ratio` を追加すると、それは許容されるようになります。例えば「空値が少なければよい」のように、そのチェックは悪い行の割合が `ratio` 以内であれば通過します。

データセットのチェックは同じ形式を持ち、オプションで `scope` が指定できます: `run` (この実行の行、デフォルト) または `dataset` (全体のデータセット)。これはバックアップと転送ファイルでこのように表示されます:

```yaml
checks:
  - { check: unique, args: { field: order_id }, scope: dataset }
  - { check: min_rows, args: { min: 1 }, warn: { min: 1000000 }, scope: dataset }
  - { check: max_empty, args: { field: note, ratio: 0.1 }, warn: { ratio: 0.02 } }
```

## Check rules: presets and expression rules

The ten built-in rules cover the common cases. When your team needs the same check again and again, or a rule they do
not cover ("`amount` is never negative when `status` is `paid`", "at least half of the orders are paid"), make a
**check rule** once and pick it in any check list. Check rules are listed on **Data quality → Check rules**.

### The Check rules page

The list shows each rule's **name**, **kind**, definition, version, **owner** (with co-editors), when it was last
**updated**, and its **description**. Filter by kind, by official or custom, and by whose rules. Click a rule to see it,
its versions and where it is used. **New check rule** makes one.

There are three kinds:

| Kind | What it is | Limits on a check that uses it |
|---|---|---|
| **preset** | a built-in rule with saved arguments, for example *Few empty values* on `note` at 10 % with a warning at 2 % | none: the preset holds them; the check chooses severity and scope |
| **row condition** | a condition every row must meet: `amount >= 0` | the share of rows that may fail (0 % by default) and a warning share |
| **dataset condition** | one condition on the whole data: `count() >= 1000` | none: it is true or false |

In a check list, the rule select is grouped **Built-in**, **Official rules** and **Custom rules**; a rule's
description is shown as help under the check. Write descriptions for the people who pick the rule: what it checks
and why.

### プレセット

プレセットは、名前（例: `order-key-unique`、`notes-mostly-filled`）で指定された組み込みのルールで、引数が事前に埋め込まれています。また、警告の閾値や全体データセットのスコープ（データセットのチェックでは別のスコープを選択できるが、ステップでは常にステップの行を対象とする）も保持できます。閾値が変更が必要な場合は、チェックごとに変更するのではなく、プレセットを一度変更（新しいバージョン）することで対応できます。

### 行条件

行条件は、*filter_records* ステップの `where` と同様に記述されます：**フィールド比較値**を `and` と `or` で結合します（`and` が優先されます。括弧は使用しません）。

- 比較演算子: `<`, `<=`, `>`, `>=`, `==`, `!=`, `in [ … ]`, `not in [ … ]`, `contains`。
- 値: 数値（`0`、`2.5`）、クォートで囲まれたテキスト（`'paid'`）、`true`、`false`、`null`、リスト（`['paid', 'refunded']`）。
- フィールドが欠落している行は、`==` と `!=` を除き、すべての比較で失敗します。フローのパラメータ（`params.x`）は使用できません：ルールはフローの一部ではありません。

チェックは、条件を満たさない行の数をカウントし、その割合がチェックで設定された割合（0 %: すべての行が条件を満たす必要があります）を超えない場合に通過します。サンプルテーブルでは次のようになります：

| 条件 | 結果 |
|---|---|
| `amount >= 0` | 失敗: "4行のうち1行が条件を満たしていません（25.00 %）"（行2、-5） |
| `amount >= 0 and amount <= 1000` | 失敗: 2行（-5 と 3000）が条件を満たしていません |
| `status in ['paid', 'refunded'] or amount < 100` | 25 % 以上の割合で通過します: みつからない行のみ（行4、`lost`、3000）が条件を満たしていません |

### データセット条件

データセット条件は、**集計**を使って全体のデータについての1文です：

| 集計 | 表示内容 | サンプルテーブル |
|---|---|---|
| `count()` | 行数 | 4 |
| `count_distinct(f)` | `f`の異なる非空値の数 | `count_distinct(id)` = 3 |
| `null_count(f)` | `f`が空の行数 | `null_count(text)` = 1 |
| `sum(f)`, `avg(f)`, `min(f)`, `max(f)` | `f`の数値について（テキストで書かれた数値はカウント、他の値は無視） | `sum(amount)` = 3155, `max(amount)` = 3000 |
| `share(row condition)` | 行条件を満たす行の割合（0から1） | `share(status == 'paid')` = 0.5 |

これらを数値、`+ - * /`、比較演算子（`<`, `<=`, `>`, `>=`, `==`, `!=`）、`x between a and b`、`and`、`or`、`not`、括弧で組み合わせます。例：

| 条件 | サンプルテーブル |
|---|---|
| `count() >= 1000` | false: 4行 |
| `count_distinct(id) == count()` | false: 4行中3つの異なるid（id 3は2回） |
| `null_count(text) / count() < 0.3` | true: 4行中1行 |
| `share(status == 'paid') between 0.5 and 1 and avg(amount) < 2000` | true: 0.5、平均は788.75 |

結果の詳細では、各集計値が表示されます。例えば `count_distinct(id) = 3, count() = 4: false`。集計値が存在しない場合（数値のないフィールドの平均、行条件を満たす行がない場合の割合など）は、すべての比較が偽となり、0で割ることも偽となります。

式は**読み込まれる**小さなパーサーによって処理され、コードとして実行されることはありません。理解されるのは上記の単語だけです。入力中に、式が正しく読み込まれているか、どこで停止しているか、その位置にマークが表示されます：「unknown function 'size' at position 1 (use count(), count_distinct(), …)」。保存時に同じメッセージで拒否されます。

全体データセットのスコープで、SQLデータソースのテーブルに対して、行条件とデータセット条件はデータベース内で組み込まれたルールのように評価されます。

### バージョン

ルールの定義（プリセットのルールと制限、または式）の変更は、**新しいバージョン**として記録されます。説明の変更だけは新しいバージョンとはみなされません。チェックはルールの名前と、保存時に使用したバージョンを記録するため、変更によってチェックが静かに変更されることはありません。新しいバージョンが存在する場合、エディタに「**vN に更新**」と表示されます。クリックして最新バージョンを使用し、その後保存します。ルールのページには、すべてのバージョンと作成者、作成日が表示されます。

### 誰が何ができるか

オペレータと同様に：

- **エンジニア**と管理者がチェックルールを作成します。作成者は**所有者**です。
- 所有者、所有者が選んだ**共編集者**、および管理者がルールを変更できます。
- **管理者**がルールを**公式**（レビュー済みで全員に推奨）としてマークしたり、マークを取り消したりできます。公式なルールの変更や削除は管理者だけが行えます。
- チェックを編集できる誰もが、**任意のルールを使用**できます。閲覧者もそれらを確認できます。
- ルールは、チェックが使用していないときにのみ削除できます。データセットのチェック、またはフローの最新公開バージョンや作業コピーには使用されていない必要があります。ルールのページには、**Used by**（使用されているもの）の下にそれらが表示されます。

チェックルールの作成、変更、公式化、削除は、監査ログ（`check_rule.create`、`check_rule.update`、`check_rule.official`、`check_rule.delete`）に記録されます。チェックルールは**バックアップと転送**ファイルにすべてのバージョンとともに含まれます。

### チェックルールのYAML

ルールを使用したチェックでは `rule` と `version` が `check` の代わりに使用されます:

```yaml
checks:
  - { rule: order-key-unique, version: 2 }                                   # a preset: only severity and scope
  - { rule: amount-not-negative, version: 1, args: { ratio: 0.01 }, warn: { ratio: 0 } }  # a row condition
  - { rule: mostly-paid, version: 1, severity: warn, scope: dataset }        # a dataset condition
```

1行の条件には `args: { ratio }`（失敗する行の割合、省略時は0）とその下の `warn: { ratio }` が含まれます。プリセットやデータセットの条件には `args` または `warn` がありません。ルール名やバージョンが存在しない場合は、保存時に拒否されます。

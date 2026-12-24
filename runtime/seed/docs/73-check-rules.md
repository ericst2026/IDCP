# Check rules
<!-- section: quality -->

A quality check uses a **rule**: what to look at, and when the data fails. This page is the reference of the rules:
the ten built-in rules every check can use, and the **check rules** your team makes itself (presets and expression
rules, listed on **Data quality → Check rules**). Where checks are set, how they run and what their results mean is
on [Check results](/docs/data-quality).

## Quality check rules

This is the full reference of the ten rules. They are the checks most data teams use: you find the same ideas in tools
such as dbt, Great Expectations or Soda. They are common practice, not a formal standard. The last three (*Text
length*, *Chat format*, *Little personal data*) are aimed at AI training data.

### The rules at a glance

| Label (UI) | YAML name | Fill in | Passes when |
|---|---|---|---|
| **At least N rows** | `min_rows` | Min | the data has at least *Min* rows |
| **Never empty** | `not_null` | Field | every row has a value in the field |
| **Unique** | `unique` | Field | no two rows share a value in the field (empty ones ignored) |
| **Allowed values only** | `in_set` | Field, Allowed values (`a, b, c`) | every non-empty value is one of the list |
| **Within a range** | `range` | Field, Min and/or Max | every number in the field is between Min and Max |
| **Few empty values** | `max_empty` | Field, Max share (%) | at most this share of rows have the field empty |
| **No big drop in rows** | `max_drop_ratio` | Max share (%) | the row count fell by at most this share since the last successful published run |
| **Text length** | `text_length` | Field, Min and/or Max | every row's text has between Min and Max characters |
| **Chat format** | `chat_format` | Field | every row's field is a valid conversation (a list of messages) |
| **Little personal data** | `max_pii` | Max share (%); Field, or empty for every text field | at most this share of rows contain an e-mail address, phone number or payment card number |

Every check also has a **severity**: *error* (the default) or *warning*, and can have a **warning limit** (see *A
warning limit and an error limit in one check*). Besides these ten built-in rules, you can pick **check rules** made on
the Check rules page (see *Check rules: presets and expression rules*).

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

#### Never empty (`not_null`)

- **Fill in:** *Field*.
- **How it decides:** every row must have a value in the field. Empty means missing, `null`, blank text (spaces only),
  `[]` or `{}`. `0` and `false` pass.
- **Example:** on `text` it fails: "1 of 4 rows empty (25.00 %)" (row 2). On `id` it passes: "0 of 4 rows empty
  (0.00 %)".
- **Use it** on fields the next steps cannot do without: ids, keys, the text a model is trained on.
- **Pitfalls:** a single empty row fails it. If a few empty values are acceptable, use *Few empty values* instead.
- **Severity:** *error* for ids and keys; *warning* for fields that are nice to have.

#### Unique (`unique`)

- **Fill in:** *Field*.
- **How it decides:** no two rows may share a value in the field. Every repeat counts: three rows with the same value
  are two duplicates. Empty values are ignored. Values are compared exactly, type included: the text `"3"` and the
  number `3` are different, and so are `1` and `1.0`. It keeps every distinct value in memory; beyond **5,000,000
  distinct values** it reports *not checked* rather than run out of memory.
- **Example:** on `id` it fails: "1 of 4 rows duplicate (25.00 %)" (the second `3`).
- **Use it** on ids and keys: a duplicate key usually means a join that multiplied rows, or the same file read twice.
- **Pitfalls:** empty values are not counted, so add *Never empty* if the key must always be there. The check looks at
  this run's data only, not at rows already in the target table. On very large outputs (more than 5 million
  different keys) it cannot answer: with severity *error* that fails the run.
- **Severity:** *error* on keys used for upserts or joins.

#### Allowed values only (`in_set`)

- **Fill in:** *Field* and *Allowed values*, separated by commas: `paid, refunded`. Spaces around the commas are
  ignored.
- **How it decides:** every non-empty value must be one of the list. Values are compared as text and case matters:
  the number `1` matches `1`, but `Paid` does not match `paid`. Empty values are ignored.
- **Example:** `status` with `paid, refunded` fails: "1 of 4 rows not allowed (25.00 %)" (`lost`).
- **Use it** on codes and categories (status, language, label, category…): it catches typos, a new value nobody
  planned for, or a column that shifted.
- **Pitfalls:** a value cannot contain a comma when typed in the form (use YAML, where `values` is a list). True/false
  fields compare as `True` and `False` (capital first letter). Decimal numbers compare as written by the data: `1.0`
  does not match `1`.
- **Severity:** *error* when later steps branch on the value; *warning* when a new value is merely worth knowing.

#### Within a range (`range`)

- **Fill in:** *Field* and *Min* and/or *Max* (at least one). Both limits are included; leave one empty for "no limit".
- **How it decides:** numbers in the field must be at least *Min* and at most *Max*. Numbers written as text (`"42"`)
  count. Values that are not numbers (words, dates, true/false) and empty values are **skipped**.
- **Example:** `amount` with *Min* 0 and *Max* 1000 fails: "2 of 4 rows out of range (50.00 %)" (-5 and 3000).
- **Use it** for values that have a natural limit: amounts are not negative, a score is between 0 and 1, an age is
  below 130, a page count is above 0.
- **Pitfalls:** because non-numbers are skipped, a field full of text passes. Add *Never empty* if the field must be
  filled. Dates cannot be checked with it.
- **Severity:** *error* for impossible values (negative counts); *warning* for "unusually large".

#### Few empty values (`max_empty`)

- **Fill in:** *Field* and *Max share (%)*.
- **How it decides:** like *Never empty*, but tolerant: passes while the share of empty rows is at most the given
  share. 0 % behaves like *Never empty*.
- **Example:** `text` with 30 % passes ("1 of 4 rows empty (25.00 %)"); with 10 % it fails.
- **Use it** for optional fields that should still be filled most of the time (a description, a title, a language),
  where a sudden jump in empty values means something upstream broke.
- **Pitfalls:** look at the field's **Empty** share on the dataset's Schema tab first, and set the limit a little above
  its normal level, or it fails on normal days.
- **Severity:** *warning* at first; *error* once you know its normal level.

#### No big drop in rows (`max_drop_ratio`)

- **Fill in:** *Max share (%)*: how much smaller the data may get.
- **How it decides:** compares this run's row count with the row count of the same step in the **last successful run
  of a published version** of the same flow (any version, the most recent one). It fails when the count fell by more
  than the share. Growth is always fine. When there is nothing to compare with, it passes: "4 rows; no earlier
  published run to compare with".
- **Example:** the last successful published run had 10 rows, this one has the 4 rows of the sample table: a 60 % drop.
  With 20 % it fails: "4 rows, 10 before: 60.0 % fewer (at most 20.0 %)". With 70 % it passes.
- **Use it** on outputs that should be roughly stable or growing (a daily full export, a cleaned corpus): it catches a
  source that delivered half its data, or a filter that suddenly removes too much.
- **Pitfalls:**
  - Do not use it on **incremental reads** (a watermark): those read only the new rows, so their count rises and falls
    by nature.
  - Only runs that already had checks on this step count as the comparison. The first run after you add the check
    passes; the comparison starts with the next one.
  - Test runs are compared too, but they never become the comparison. A failed run never does either: after a real
    drop, every run keeps failing until the data comes back or you change the limit.
  - On a dataset's Quality tab, the comparison is per writing flow and step.
- **Severity:** *warning* at first (a drop can be legitimate); *error* when a drop always means a broken source.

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

#### Little personal data (`max_pii`)

- **Fill in:** *Max share (%)*; and a *Field*, or leave it empty to look in **every text field** of the row.
- **How it decides:** counts the rows that contain at least one of:
  - an **e-mail address** (`name@example.com`);
  - a **phone number**: an international number starting with `+`, or digits written in groups separated by spaces,
    dots, dashes or brackets, such as `0123 456 789`;
  - a **payment card number**: 13 to 19 digits that pass the card checksum (ordinary long numbers do not count, nor
    digits inside a longer word such as a hash or an id: a value masked by `mask_fields` with `hash` passes).

  It passes while the share of such rows is at most the given share.
- **Example:** with an empty field and 0 % it fails: "1 of 4 rows with personal data (25.00 %)" (row 3's phone number).
  With 30 % it passes.
- **Use it** before publishing data that leaves your team, or that a model will learn from.
- **Pitfalls:**
  - It is a quick screen, not a guarantee: it does not find names or postal addresses.
  - Numbers written in three groups, such as an order number `120-4500-7781`, look like phone numbers and are
    counted. Dates (`2024-01-15`) are not.
  - With the field empty it reads **every text** in the row, also inside lists and objects (a conversation in
    `messages`), up to 8 levels deep. A named field that holds a list or an object is read the same way.
  - Pair it with a cleaning step that removes or masks personal data (for example `mask_fields`), and keep this check
    as the safety net.
- **Severity:** *error* with 0 % on data that leaves your team; *warning* with a small share on internal data.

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

### Checks are judged together

Checks are also compared with each other, because they run together on the same data: the checks of one step, the
checks of one dataset, and a step's checks with the checks of the datasets it writes. Each check is numbered in the
form, and a problem shows in red (refused) or amber (a warning) under the check it is about, as you type. The same
rules apply when you save: the flow shows the error and cannot be published or run, the Quality tab refuses to save.

| Two checks… | Example | Result |
|---|---|---|
| are the same rule twice | *At least N rows* 1 twice; *Never empty* `id` next to *Few empty values* `id` 0 % | refused: "check 2 (min_rows) repeats check 1" (also with another severity: keep one) |
| one is looser, with the same or a lower severity | *At least N rows* 1 next to 100; *Few empty values* `text` 10 % (warning) next to *Never empty* `text`; *Never empty* `messages` next to *Chat format* `messages` (a conversation is never empty) | refused: "check 1 (min_rows) adds nothing: check 2 (min_rows) is stricter and at least as severe". It can never fail unless the stricter one fails too, and that one's detail already shows the number. |
| one is looser, with a **higher** severity | *At least N rows* 1 (error) and 1000 (warning) | allowed, with a hint: "check 1 (min_rows ≥ 1) and check 2 can be one check: error at 1, warning at 1000 (a warning limit)". Replace the pair with one check with a **warn at** limit. |
| can never both pass | *Allowed values* `a, b` and `c` on one field; *Text length* Min 50 and another with Max 10; *Allowed values* `500, 900` with *Within a range* Max 100; *Unique* on a field allowed only one value; *Chat format* with *Text length* Min 1 (a list counts as length 0) | refused: "check 2 (in_set status) contradicts check 1 (in_set status): no value is allowed by both" |
| cannot pass with the row count | *At least N rows* 5, *Never empty*, *Unique* and *Allowed values* `a, b` on one field | refused: 5 rows need 5 different values, only 2 are allowed |
| look like a mistake | *Allowed values* `1, 500` with *Within a range* Max 100 (500 can never pass); *Within a range* on a *Chat format* field (it never sees a number) | a warning; saving is allowed |

A check with a warning limit counts as two checks here (its error level and its warning level); its own two levels are
never compared with each other. Checks with different scopes (this run's rows, the whole dataset) look at different
data and are not compared. A **preset** is judged like the built-in rule it is based on, with its saved limits; an
**expression rule** is only compared for exact repeats (the same rule, version and limits twice).

Checks on different fields never clash. A check with a tolerated share (`ratio`, YAML) is not taken as contradicting
another: some failing rows are allowed. A step's check and a dataset's check that repeat each other only give a
**warning** (they belong to different people and change separately: the flow's author keeps their own guarantee); a
contradiction between them is refused on both sides, since every run of that step would fail.

### Checks in YAML

In a flow's YAML, a step's checks are a list under `checks`. Each has `check` (the YAML name), `args`, an optional
`severity` (`error`, the default, or `warn`) and an optional warning limit `warn`. A share is a fraction: `0.05` is
5 %. A check rule is named with `rule` and `version` instead of `check` (see *Check rules in YAML*).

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

The arguments each check needs: `min_rows` needs `min`; `max_empty`, `max_drop_ratio` and `max_pii` need `ratio`;
`range` and `text_length` need `min` or `max`; all others except `min_rows`, `max_drop_ratio` and `max_pii` need
`field`; `in_set` needs `values` as a list with at least one value. Limits must be possible: `min` not above `max`,
and for `min_rows` and `text_length` a whole number, not negative. An argument the rule does not read is refused rather
than ignored (for example `max` on `min_rows`: there is no "at most N rows" rule). A flow with a check that misses one
of them (or has impossible limits) shows an error and cannot be published or run; a dataset's Quality tab refuses to
save it.

Tip (YAML only): adding `ratio` to `not_null`, `unique`, `in_set`, `range`, `text_length` or `chat_format` makes it
tolerant, like *Few empty values*: it then passes while the share of bad rows is at most `ratio`.

A dataset's checks have the same form, plus an optional `scope`: `run` (this run's rows, the default) or `dataset`
(the whole dataset). You see them this way in Backup & transfer files:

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

### Presets

A preset is a built-in rule with its arguments filled in, under a name of your choice: `order-key-unique`,
`notes-mostly-filled`. It can also hold a warning limit and the whole-dataset scope (a check on a dataset may choose
another scope; on a step the preset always looks at the step's rows). When the limits need to change, change the preset
once (a new version) instead of every check.

### Row conditions

A row condition is written like a *filter_records* step's `where`: **field comparison value**, joined with `and` and
`or` (`and` binds first; there are no brackets).

- Comparisons: `<`, `<=`, `>`, `>=`, `==`, `!=`, `in [ … ]`, `not in [ … ]`, `contains`.
- Values: numbers (`0`, `2.5`), text in quotes (`'paid'`), `true`, `false`, `null`, lists (`['paid', 'refunded']`).
- A row where the field is missing fails every comparison except `==` and `!=`. Flow parameters (`params.x`) cannot be
  used: a rule is not part of a flow.

The check counts the rows that do **not** meet the condition, and passes while their share is at most the share set
on the check (0 %: every row must meet it). On the sample table:

| Condition | Result |
|---|---|
| `amount >= 0` | fails: "1 of 4 rows not meeting the condition (25.00 %)" (row 2, -5) |
| `amount >= 0 and amount <= 1000` | fails: 2 of 4 rows (-5 and 3000) |
| `status in ['paid', 'refunded'] or amount < 100` | passes with a share of 25 % or more: only row 4 (`lost`, 3000) fails |

### Dataset conditions

A dataset condition is one sentence about the whole data, built from **aggregates**:

| Aggregate | Gives | On the sample table |
|---|---|---|
| `count()` | the number of rows | 4 |
| `count_distinct(f)` | the number of different non-empty values of `f` | `count_distinct(id)` = 3 |
| `null_count(f)` | the number of rows where `f` is empty | `null_count(text)` = 1 |
| `sum(f)`, `avg(f)`, `min(f)`, `max(f)` | over the numbers in `f` (numbers written as text count; other values are skipped) | `sum(amount)` = 3155, `max(amount)` = 3000 |
| `share(row condition)` | the share of rows meeting a row condition, from 0 to 1 | `share(status == 'paid')` = 0.5 |

Combine them with numbers, `+ - * /`, comparisons (`<`, `<=`, `>`, `>=`, `==`, `!=`), `x between a and b`, `and`, `or`,
`not` and brackets. Examples:

| Condition | On the sample table |
|---|---|
| `count() >= 1000` | false: 4 rows |
| `count_distinct(id) == count()` | false: 3 different ids in 4 rows (id 3 twice) |
| `null_count(text) / count() < 0.3` | true: 1 of 4 |
| `share(status == 'paid') between 0.5 and 1 and avg(amount) < 2000` | true: 0.5, and an average of 788.75 |

The detail of a result shows each aggregate's value, for example
`count_distinct(id) = 3, count() = 4: false`. An aggregate without a value (the average of a field with no numbers,
the share of no rows) makes every comparison with it false, and so does dividing by 0.

The expression is **read** by a small parser, never run as code: only the words above are understood. As you type, the
editor shows whether the expression reads correctly, or where it stops, with a mark under the position: "unknown
function 'size' at position 1 (use count(), count_distinct(), …)". Saving is refused with the same message.

With the whole-dataset scope, on a table in an SQL data source, row and dataset conditions are evaluated inside the
database like the built-in rules.

### Versions

Each change to a rule's definition (the preset's rule and limits, or the expression) makes a **new version**; changing
only the description does not. A check stores the rule's name **and** the version it was saved with, so a change never
alters checks silently. When a newer version exists, the check shows **Update to vN** in the editor: click it to use the
latest version, then save. The rule's page lists every version with who made it and when.

### Who may do what

Like operators:

- **Engineers** and admins create check rules. The creator is the **owner**.
- The owner, the **co-editors** the owner chooses, and admins change a rule.
- **Admins** mark a rule **official** (reviewed and recommended for everyone) or take the mark away. Only admins change
  or delete an official rule.
- Everyone who may edit checks can **use** any rule; viewers see them.
- A rule can be **deleted** (by its owner or an admin) only while no check uses it: not a dataset's checks, nor the
  latest published version or the working copy of any flow. The rule's page lists them under **Used by**.

Creating, changing, marking official and deleting rules are recorded in the Audit log (`check_rule.create`,
`check_rule.update`, `check_rule.official`, `check_rule.delete`). Check rules travel in **Backup & transfer** files,
with all their versions.

### Check rules in YAML

A check that uses a rule has `rule` and `version` instead of `check`:

```yaml
checks:
  - { rule: order-key-unique, version: 2 }                                   # a preset: only severity and scope
  - { rule: amount-not-negative, version: 1, args: { ratio: 0.01 }, warn: { ratio: 0 } }  # a row condition
  - { rule: mostly-paid, version: 1, severity: warn, scope: dataset }        # a dataset condition
```

A row condition takes `args: { ratio }` (the share of rows that may fail, 0 when left out) and a `warn: { ratio }`
below it. A preset and a dataset condition take no `args` or `warn`. A rule name that does not exist, or a version
that does not exist, is refused when you save.

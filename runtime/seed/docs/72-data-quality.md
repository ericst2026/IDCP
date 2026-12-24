# Check results
<!-- section: quality -->

Is the data right, and is it up to date? **Quality checks** and **freshness** rules answer that. In the menu, **Data quality** has two
pages, and these docs have one page for each:

- **Check results** (this page): where checks are set, how they run, what happens when one fails, freshness, and the
  Check results page with every check in use and its latest result (see *The Check results page* below).
- **Check rules**: the rules a check can use, built in and your team's own (see [Check rules](/docs/check-rules)).

You set checks on a dataset (see [Datasets](/docs/datasets)) or on a step of a flow (see
[Building flows](/docs/building-flows)). This page explains both.

## Quality checks on a dataset

A run can succeed and still produce bad data: an empty table, missing values, a sudden drop in rows. **Quality
checks** catch that. They are **optional**: data without checks is handled exactly as before.

### Where you can set checks

There are two places. They use the same rules (see [Check rules](/docs/check-rules)).

| | A step's **Checks** tab | A dataset's **Quality** tab |
|---|---|---|
| Where | flow editor, select the step | Datasets, open the dataset |
| Shown | always | always |
| Checks | the data of that one step | this dataset, whichever flow and step writes it |
| Who can change them | whoever may edit the flow | the dataset's owners or an admin (any engineer while it has no owner; for an exported dataset also the producing flow's owner and co-editors) |
| Saved | with the flow; published with the next flow version | at once, with **Save** (recorded in the Audit log as `dataset.checks`) |
| Good for | the flow's author: "my step must produce at least 1,000 rows" | the data's owner: "whoever writes `orders`, `order_id` must be unique" |
| What they look at | the rows this step produces in the run | the rows the run writes, or the **whole dataset** (see *This run's rows or the whole dataset*) |
| Run outside a flow | no | yes: **Check now**, and on a **schedule** |

Changing a step's checks does not make its items compute again: the cached results are kept.

### What "the data" is

- For most steps: the step's **output** rows (all its items together).
- For a step that **writes outside** (`datasource_write`, `datasource_upload`, `publish_files`): the rows it was
  **given to write**.
- A check on a **dataset** runs on the data of the step that **writes** it: a `datasource_write` for a table, a
  `publish_files` for a folder, a `datasource_upload` for a file folder, the exported step for an exported dataset. A dataset
  that flows only read (filled by another system) is never checked.

### How checks run

1. When every item of the run is done, and the run would otherwise succeed, the platform reads the data **once**, for
   all checks of the run together. If items already failed the run, checks are not run.
2. Each check gives **passed**, **failed**, or **not checked** (see below).
3. A failed check of severity **error**, or an error check that could not be checked, **fails the run**. A check of
   severity **warning** only reports: the run succeeds.
4. Checks of a dataset that look at the **whole dataset** run last, after every step, so the writing step has
   finished writing (see below).
5. The results are on the run's page, section **Quality checks**: result, step (with *check of the dataset …* when the
   check came from a dataset's Quality tab, and *whole dataset* for those checks), check, severity and detail.

Test runs of a working copy run the checks too, including the checks of the datasets they write, so you can try them;
a failed error check fails the test run as well. Only published runs count in a dataset's results and send
notifications.

### What happens when a check fails

When an **error** check fails (or cannot be checked):

- the run ends **failed**; its error says which checks, for example
  `quality check(s) failed: clean: not_null id (1 of 4 rows empty (25.00 %))`;
- the flow's exported datasets get **no new version**, so consuming flows keep reading the last good one;
- an incremental read does not move its watermark forward: the next run reads the same rows again;
- the notification `check.failed` goes to the admins, the person who started the run and the owners of the datasets
  the checked step writes (and to webhooks that want `check.failed`). This is sent for published runs, for every
  check that did not pass, warnings included.

**Nothing written is taken back.** Rows a `datasource_write` step already wrote, and files `publish_files` or
`datasource_upload` already copied, stay where they are: a failed check tells you, it does not undo the write. To
keep bad data away from a table, check an **earlier** step (for example the step before the sink), so the run fails
before the sink writes.

### This run's rows or the whole dataset

Each check on a dataset's Quality tab has a **scope**, the select next to its severity:

- **this run's rows** (the default): the check looks at the rows the run writes, like a step's check. A table that a
  run appends 500 rows to is checked on those 500 rows.
- **whole dataset**: the check looks at **everything** in the dataset after the run has written: the whole table, every
  file in the folder, the latest version of the exported dataset. Use it for rules about the data as a whole: "the table has
  at least 1 million rows", "`order_id` is unique in the whole table, not only in today's rows".

How the whole dataset is read:

- A **table in an SQL data source** (PostgreSQL, MySQL, SQL Server, SQLite and the other SQL connectors) is checked
  **inside the database**: the platform sends a few counting queries (`COUNT(*)`, `COUNT(DISTINCT …)`, sums) and
  reads no rows. A table of millions of rows is checked in seconds. *Chat format*, *Little personal data* and *Within
  a range* on a column that is not a number cannot be written as such a query: for those, the rows are read.
- Other tables (from connectors that are not SQL), **folders** and **file folders** are read row by row: every file in
  the folder, in a table format (see *Data without rows*).
- An **exported dataset** is checked on its **latest version**.
- A dataset with a **template name** (a `{…}` in its name, one table per input) has no single whole: its whole-dataset
  checks report *not checked*.

*No big drop in rows* with the whole-dataset scope compares with the row count of the previous whole-dataset check of
this dataset.

Whole-dataset checks exist only on a dataset's Quality tab. A step's checks always look at the step's own rows: a step
check with `scope: dataset` is refused.

### Check now and scheduled checks

Data can change outside your flows: another system writes the table, someone deletes files. Under **Check now and on a
schedule** on the Quality tab you can check the dataset at any time, not only when a run writes it.

- **Check now** runs **every** check of the dataset on the **whole dataset**, as it is now, whatever scope each check
  has. It runs in the background: the line next to the button shows *running*, then *done* with how many checks passed,
  failed or were not checked. The results appear under **Results** when it ends. One check at a time per dataset: a
  second **Check now** while one is running is refused. A check that takes more than 30 minutes is stopped and its
  checks are *not checked*.
- **Scheduled checks** do the same on a timetable. Click **Set schedule**, tick **Check on a schedule** and give a cron
  expression (minute hour day month weekday, like a flow's schedule; pick an example from the list). The time zone is
  the one in Settings → General, shown next to the schedule, with the next time it fires. **Turn off** stops it.
- When a **scheduled** check finds a problem (a check that did not pass, warnings included), the dataset's **owners**
  get the notification `check.failed`. A Check now does not notify: you are looking at the result.
- Checks of a table in an SQL data source run inside the database, as above; nothing runs on the workers.

Who may use them: the dataset's owners or an admin (any engineer while the dataset has no owner; for an exported dataset
also the producing flow's owner and co-editors). For a table or a
file folder, the person must also be allowed to use its data source (*Who may use it in flows*, on the Data sources
page). A schedule keeps running with the role of the person who set it: if that person may no longer use the data
source, the scheduled check does not start and the owners are told. Check now and schedule changes are recorded in the
Audit log (`dataset.check_now`, `dataset.check_schedule`).

### Check history on the dataset

The dataset's **Quality** tab lists, under **Results**, every result on this dataset: from published runs (test runs
are not listed), from **Check now** and from **scheduled** checks. For each: when, result, check (with *whole dataset*
when it looked at the whole dataset), what started it (the run, a link with its flow and step, or *Check now* or
*schedule* with the person) and the detail. It holds the checks of the dataset itself **and** the checks of the step
that writes it. The newest 500 are shown; filter by result or by what started it.

### The Check results page

**Data quality → Check results** shows every quality check in use, one row each, with its **latest result**:

- **dataset checks**, from each dataset's Quality tab;
- **step checks**, from the **latest published version** of each flow (a working copy's checks are not listed until
  you publish it; test runs do not count as results);
- **freshness rules**, with *late* when the dataset missed its time.

| Column | Shows |
|---|---|
| **Checks** | the dataset (a link, with its kind), or the flow (a link, with its version) and step |
| **Rule** | the built-in rule with its limits (*Never empty · id*), or a check rule's name and version (*order-key-unique v2*); for freshness, *new data every N hours* |
| **Severity** | error or warning; *with a warning level* when the check has two limits |
| **On** | each run's data, the whole dataset, the step's data, or new data (freshness) |
| **Latest result** | passed, warning, failed, not checked, late, or *not run yet* (a check added since the last run, or never run) |
| **Detail**, **When**, **From** | the result's detail, when it ran, and what ran it: the run (a link), *Check now* or *schedule* with the person |

Filters: **Latest result** (for example *failed* or *late*), **Severity**, **Kind** (dataset check, step check,
freshness); the search finds datasets, flows, steps and rules. The worst results come first. On a dataset's row, people
who may manage the dataset have a **Check now** button (it starts the same Check now as the Quality tab; the row shows
*running* until it ends), and **Quality** opens the dataset's Quality tab; on a step's row, **Flow** opens the flow.
Change checks where they are set: step checks in the flow editor (step → **Checks**), dataset checks on the Quality
tab, freshness on the Overview tab.

### Not checked

**Not checked** means the check could not give an answer:

- an item of the step could not be read as rows: it is not a table (a PDF, for example) or the file is damaged. Then
  every check of that step is *not checked*, with a detail such as "3 of 10 items could not be read as rows (not a
  table: .pdf)";
- reading took longer than 10 minutes (all checks of a run together);
- the **Field** of the check appears in no row at all, usually a spelling mistake (see *Rules shared by all checks*);
- **Unique** met more than 5,000,000 different values (it stops rather than run out of memory);
- a whole-dataset check could not reach the data: the table does not exist, the data source is unreachable, the data
  exported dataset has no version yet, or the dataset has a template name;
- the check names a **check rule** that was deleted.

A *not checked* result with severity **error** fails the run, like a failure: an important check that cannot be done
is not taken as a pass. With severity **warning** it is only reported.

### Data without rows

Checks read only files in a table format (JSON, JSON Lines, CSV, TSV, Parquet) and rows of a database. Other files
(PDF, images, text, Markdown, Excel) are not tables. If **any** item of a step is such a file, or a damaged file,
**every** check of that step is **not checked**: "2 of 10 items could not be read as rows (not a table: .pdf)". With
severity *error* this fails the run. A `.json` item that holds a single value (not rows) counts as not a table too.
This is the same for files listed from a file data source (`datasource_files`: a PDF on S3 or SFTP is not a table)
and for files in a folder of a storage backend.

Checks read what the step **produced**: for an aggregate that runs in slices on many workers (`part_size`, for example
`aggregate_records` or `dedupe_records`), only its final result, never the partial slice files it combines.

Put checks on a step that produces rows (for example the step that extracts text into JSON Lines), not on a step of
files.

## Freshness: is it up to date?

A freshness rule says **"new data at least every N hours"**. Set it on the dataset's Overview tab with **Set a rule**
(owners or admins; any engineer while it has no owner); **Change** and **Remove the rule** are next to it.

How it is judged:

- The clock starts at the dataset's **last write by a successful published run** (shown under the rule, with a link
  to the run). If no successful published run has written it yet, it starts when the rule was set.
- About every two minutes the platform looks for datasets past their time. A late one is marked **late** (a badge on
  its page and in the list; filter *Freshness: late*) and its owners and admins are told **once** (`dataset.late`),
  with the likely reason when the platform knows it: the writing flow's last run failed or is stuck, or it has no
  schedule or sensor on.
- The next write by a successful published run clears it. Changing or removing the rule clears it too.

Note that only a **successful** published run counts as a write. A run that failed (also one failed by a quality
check) leaves the dataset late.

Nothing is set automatically. When a flow that writes the dataset runs on a **schedule**, the page suggests twice
its interval (one missed run is tolerated), for example 48 hours for a daily schedule: **Use N hours** sets it in one
click. Only data that flows write can be watched this way: a table only read (filled by another system) has no "last
written", so a rule on a dataset no current flow version writes is refused. A rule is a whole number of hours, from
1 hour to 8,784 hours (a year).

**Example:** the flow `daily-orders` runs every day at 02:00 and writes `ds:shop-pg/orders`. Set the rule to 48 hours.
If the flow's schedule is switched off by mistake, two days later `jsmith` (the owner) gets *orders has no new data:
expected at least every 48 hour(s), last written … UTC; likely: daily-orders has no schedule or sensor on*.

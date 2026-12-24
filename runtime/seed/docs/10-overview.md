# Overview
<!-- section: start -->

**IDCP (Integrated Data Curation Platform)** is one place to **process** data and to **look after** it:

- **Data catalog.** Every table, folder and exported dataset the flows touch is listed as a **dataset**, with its owners, schema, quality checks, freshness and lineage. You can then find data, trust it and see what a change would break.
- **Data pipelines.** Build flows: chains of steps that read data, transform it and write results, from a few files to millions of items. Each step works on one item at a time. The platform spreads the work over a **Ray** cluster, remembers every item's progress, and can pause, resume, retry and re-use earlier results.
- **Data quality.** Checks on the data flows make and on datasets, with one page that shows every check and its latest result.
- **Data connections.** Flows reach outside systems (databases, object stores, file servers, queues, APIs) and IDCP's own storage by name, with the passwords kept in IDCP.

## The parts

| Area | Part | What it is |
|---|---|---|
| Data catalog | **Search** | One search over everything IDCP knows: datasets (by name, column, description, tag or owner), flows, operators, check rules and docs pages; and words inside the datasets whose content is searchable (the **Contents** tab). |
| | **Datasets** | Every place data lives that flows read or write: database tables and collections, storage folders, file folders, and **exported** datasets (a flow step's result that other flows read, with versions). Each has owners, tags, a schema and a history. |
| | **Freshness** | A rule saying how often a dataset must be written. Late data is marked and its owners are told. |
| | **Lineage** | Where data comes from and where it goes: datasets and flows drawn as boxes and arrows. |
| Data pipelines | **Flows** | A graph of steps, built by drag and drop or in YAML. Saved as a *working copy*; **published versions** are what triggers run. A step can be **exported as a dataset** so other flows can read it. |
| | **Runs** | One execution of a flow. Every item of every step is tracked in the *ledger*: status, output, where it came from. |
| | **Operators** | Reusable step logic (Python classes), versioned. **Official** ones are vetted by admins; **custom** ones are made by engineers. The standard library includes NeMo Curator's text tools, which an admin updates by importing a new Curator release. |
| | **Triggers** | What starts a run without anyone pressing **Run**: a **schedule** (cron) or a new version of an exported dataset (*When this dataset gets a new version*). |
| Data quality | **Check results** | Every quality check in use and its latest result: passed, warning, failed, not run yet, or late data. |
| | **Check rules** | Rules on the data a step or dataset gets, such as "at least 1,000 rows" or "`order_id` is unique", including your team's own rules. A failed *error* check fails the run, so bad data is not published. **Check now** or a schedule checks a dataset without a run. |
| Data connections | **Storage** | Where files live: backends labelled cold (raw archive), warm (run work areas) and hot (published results). |
| | **Data sources** | Outside systems flows read and write by name: databases, warehouses, search indexes, queues, APIs, file servers. |
| Platform | **Notifications** | The bell: your runs, failed checks and late data of your datasets, and for admins every platform event. They can also go to chat tools and webhooks. |
| | **Administration** | Users and roles, settings, usage, the audit log, backups, and moving flows and operators between installations. |

## How a run works

```
your flow ──▶ IDCP server (decides WHAT: items, order, cache, retries)
                 │
                 ▼
           driver (decides WHO: batches items, asks Ray)
                 │
                 ▼
           Ray cluster (decides WHERE: CPUs / GPUs on worker machines)
                 │
                 ▼
           your operator's process() runs on each item, results go to storage
```

The server keeps the truth in MongoDB; workers only do the work. If a worker dies, its items go back to the queue and are tried again (up to 3 attempts by default); if a run is paused, it continues later exactly where it stopped. See [Running on Ray](/docs/running-on-ray) for the details.

## Finding your way around

The screen has three parts: the **top bar** (logo, search, the bell, your account), the **left sidebar** (the pages) and the work area in the middle.

## The left sidebar

The pages are in groups:

| Group | Page | What you do there |
|---|---|---|
| *(no group, at the top)* | **Dashboard** | the state of the platform at a glance: how many flows, operators and datasets there are, active and failed runs (click a figure to open its list), the recent runs, storage use, the **Ray workers** (the machines that do the work, with a link to the Ray dashboard) and whether the scheduler is running |
| **Data catalog** | **Search** | find datasets by name, column, description, tag or owner, with filters; also flows, operators, check rules and docs; and words inside searchable datasets (see [Search](/docs/search)) |
| | **Datasets** | every table, folder and file flows read and write, and the exported datasets flows make for each other (with their versions): owners, schema, quality, freshness (see [Datasets](/docs/datasets)) |
| | **Lineage** | what feeds what: which flows and runs made a dataset, and what uses it (see [Lineage](/docs/lineage)) |
| **Data pipelines** | **Flows** | list, open, create and delete flows; the flow editor (see [Building flows](/docs/building-flows) and, to learn from ready-made flows, [Standard flows](/docs/standard-flows)) |
| | **Runs** | every run of every flow; filter by flow, status or trigger; open one to watch it (see [Runs](/docs/runs)) |
| | **Operators** | the step logic you can use: standard ones and your own; write new ones (see [Writing operators](/docs/writing-operators), [Standard operators](/docs/standard-operators) and [how they work](/docs/operators-explained)) |
| **Data quality** | **Check results** | every quality check in use with its latest result; filter by result, severity or kind (see [Check results](/docs/data-quality)) |
| | **Check rules** | the built-in rules and your team's own check rules: presets and expressions (see [Check rules](/docs/check-rules)) |
| **Data connections** | **Storage** | where files live (cold, warm, hot backends); browse folders, upload files; see what uses the space (see [Storage](/docs/storage)) |
| | **Data sources** | external systems (databases, object stores, APIs) flows read and write by name (see [Data sources](/docs/data-sources)) |
| **Admin** (only admins see it) | **Users** | accounts and roles (see [Users](/docs/users)) |
| | **Settings** | platform-wide settings: General, Runs & storage, Notifications, Accounts, Backups, Cleanup, Search, Branding & sign-in, Translation (see [Settings](/docs/settings)) |
| | **Usage** | runs, failures, run time and space used, per flow, per person and per day; the steps that take the most time (see [Usage](/docs/usage)) |
| | **Audit log** | who changed what, and when (see [Audit log](/docs/audit-log)) |
| | **Backup & transfer** | back up the platform, move flows and operators between installations (see [Backup and transfer](/docs/backup-and-transfer)) |
| *(no group, at the bottom)* | **Docs** | these pages |

The icon at the top of the sidebar **minimizes** it to icons only (hover an icon for its name); click again to expand. The choice is remembered in this browser. On a narrow screen the sidebar is hidden: the menu button at the left of the top bar slides it in.

The logo and platform name at the left of the top bar take you back to the Dashboard.

## Search everything

The search box at the top finds datasets, flows, operators, check rules, exported datasets, data sources, storage backends, docs pages and runs (by run id, e.g. `r00042`). Press **/** anywhere (outside a text field) to jump into it. Every word you type must appear, in any order, upper or lower case (`json csv` finds things mentioning both). A word can be just its beginning (`ord` already finds `orders`), and a small spelling mistake is allowed in longer words (`ordres` finds `orders`). A few results per kind are shown; use the arrow keys and Enter, or click. When a dataset was found by one of its columns, the column is named next to it. After the datasets comes **In data sources, not registered yet**: tables and folders a scan found that are not datasets yet.

**See all results** at the bottom (or Enter before you pick a result) opens the **Search** page with the same words, where you see every result and can filter them (see [Search](/docs/search)).

## Your account

The round initial and your name at the top right open your menu: your name, User ID and role, then **Account** and **Log out**. If an admin reset your password, the initial is highlighted until you choose a new one.

The **Account** page has two groups of tabs:

| Tab | What you do there |
|---|---|
| **Profile** | see your User ID, email, role and since when you are a member; change your name |
| **Password** | change your password (at least the length your admin set) |
| **Preferences** | your **language**, your **theme**, your **date and time format**, how long tables remember your searches, and the **alarm sound** in this browser (each explained below) |
| **My flows / My operators / My runs** | everything that is yours, in one place |

### Preferences

Every preference applies at once, no Save button. Some are saved with your account (they follow you to any computer or browser), others only in this browser.

| Preference | Choices | Default | Saved |
|---|---|---|---|
| **Language** | English, 中文 (Chinese), Français (French), 日本語 (Japanese), and any language your admin added | the admin's default language | with your account |
| **Theme** | **Match my browser**, **Light**, **Indigo**, **Dark** | Match my browser | with your account |
| **Date and time format** | *Platform default*, `2026.12.31.`, `2026-12-31`, `2026/12/31`, `31/12/2026`, `12/31/2026` | Platform default | with your account |
| **Remember table searches for** | Not at all, 15 minutes, 1 hour, 4 hours, 1 day, 1 week | the admin's choice (1 hour unless changed) | in this browser |
| **Alarm sound**: Play the alarm sound in this browser | on / off | on | in this browser |

- **Theme**: **Light**; **Indigo** (an indigo top bar and sidebar around a light work area); **Dark**; **Match my browser** (Light or Dark as the browser's appearance setting says, which by default follows the computer).
- **Date and time format**: how dates are written everywhere in IDCP. Times always use the 24-hour clock in your computer's own time, e.g. `2026.12.31 14:05:09`. *Platform default* uses what the admin chose in Admin → Settings → General (the list shows an example of it).
- **Remember table searches for**: how long the main lists (flows, runs, operators, datasets, data sources, checks, users, audit, notifications, and the *My …* lists) keep their search, filters and page after you last used them, so you can open a run and come back to the same filtered list. Other tables, such as a folder's files in the storage browser, start with an empty search each time. Sorting and rows per page are always kept.
- **Alarm sound**: played when a new notification arrives, if an admin uploaded a sound. Browsers play sound only after you have clicked somewhere on the page.

### Language

IDCP comes with **English**, **中文** (Chinese), **Français** (French) and **日本語** (Japanese). Your admin chooses which of them are offered, and can add more languages and translate the screens themselves (Administration → Settings → Translation). Each person chooses their own:

- **Account → Preferences → Language**: the whole app switches at once. Your choice is saved with your account, so it follows you to any computer or browser.
- **On the sign-in page**: the language list at the top right of the page, before you sign in.

Until you choose, IDCP uses the language your admin set as the default (or your browser's language, if IDCP has it). The way dates are written does not depend on the language: it follows your **Date and time format**.

Messages from the server follow your language as well: error messages ("flow not found", "the file is larger than the upload limit"), notifications under the bell and why a run failed. A message the server has no translation for yet appears in English. Messages sent to Mattermost and PMIS use each person's language, or the default language if they have not chosen one. Notifications sent to outside webhooks stay in English.

**These docs pages** are shown in your language when the page has a translation. A page without one is shown in English, with a note at the top. A translation made by the translation model and not checked by a person yet says so, and so does one made before the English page last changed. **Show English** shows the English page; links to sections work in every language.

What stays as it is: names and descriptions people write (flows, operators, steps), code and technical words (`process`, `group_by`, cron schedules), and errors written by step code (Python tracebacks, quality check details).

### The bell

The bell next to your initial shows notifications: your runs that failed or succeeded (admins also see the platform's events). A red number counts the new ones; click a notification to open what it is about.

## Tables

Long lists are tables with the same controls everywhere: a **search** box (every word must match), **filters** (e.g. Status: failed), click a **column title** to sort (click again to reverse), and pages at the bottom (**Rows per page**). Some tables let you tick rows for actions on several at once.

## Icons

Small icon buttons are explained when you hover them: the pencil edits, the trash deletes (always after a confirmation), the eye opens or browses, the pulse checks a connection, the disk saves. Deleting is refused while something still uses the thing (the message says what).

## Roles: what you can do

| Role | Can |
|---|---|
| **viewer** | see everything, change nothing |
| **engineer** | create flows and operators; change and run their own, and those whose owner made them a co-editor |
| **admin** | everything |

Someone else's flow opens **read-only** (unless you are its co-editor); **Save as my copy** makes your own copy to change. People are shown by their User ID (e.g. `jsmith`).

## A learning path

Read the pages in this order. It follows the Docs list, which has the groups of the sidebar in the same order: the data catalog first, because everything else reads or writes datasets.

1. **Getting started**
   1. **Concepts**: the words used everywhere: dataset, flow, step, item, run, cache, version, data source, quality check, lineage.
   2. **Your first flow**: build and run a flow from standard operators, hands on.
2. **Data catalog**
   1. **Search**: find datasets, flows, operators and docs, and words inside datasets.
   2. **Datasets**: the kinds of datasets, owners, schema, exported datasets and their versions, and freshness.
   3. **Lineage**: where data comes from and what depends on it.
3. **Data pipelines**
   1. **Building flows**: everything in the editor: steps, parameters, inline logic, flow settings, triggers and chaining flows through exported datasets.
   2. **Standard flows**: the flows that ship with IDCP, what each one shows, to learn from and to copy.
   3. **Runs**: watch, pause, re-run, inspect items, free space.
   4. **Writing operators**: starts with a hands-on tutorial (your first operator), then every shape with examples.
   5. **Standard operators** and **Standard operators: how they work**: the ready-made steps, their parameters, and how each one works.
4. **Data quality**
   1. **Check results**: quality checks on datasets and flow steps, how they run, and their latest results.
   2. **Check rules**: the built-in rules and your team's own rules.
5. **Data connections**
   1. **Storage**: IDCP's own file areas.
   2. **Data sources**: outside systems, and reading only what is new (watermarks).
6. **Admin** (for admins): **Administration** first (the admin pages at a glance), then **Users**, **Settings**, **Usage**, **Audit log** and **Backup and transfer**.
7. **More**: helpful, but not needed by everyone. **Running on Ray**: how steps run on the cluster and what each Execution setting changes, to make big jobs fast; **NeMo Curator operators**: importing NeMo Curator's text tools; **[Topic classify](/docs/topic-classify)**: topics for large amounts of web text on GPUs; and background notes.

After it you can:
- find data in the catalog, set quality checks and freshness on it, and follow its lineage;
- build flows, write operators, and schedule and chain flows on the cluster;
- connect outside systems.

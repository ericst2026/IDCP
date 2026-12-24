# Administration
<!-- section: admin -->

This page is for admins: the admin pages at a glance, and what admins do outside them (official operators, deleting, the docs, managing runs). The **Admin** group of the sidebar, seen only by admins, has five pages, each explained on its own page of these docs, in the same order:

| Admin page | What it is for | Docs |
|---|---|---|
| **Users** | accounts, roles, approving sign-ups, passwords | [Users](/docs/users) |
| **Settings** | nine tabs of platform settings: language and time, runs and storage, notifications, accounts, backups, cleanup, search, branding, translation | [Settings](/docs/settings) |
| **Usage** | who uses the platform and how much, which flows fail, which steps are slow | [Usage](/docs/usage) |
| **Audit log** | who did what, and when | [Audit log](/docs/audit-log) |
| **Backup & transfer** | one file with flows, operators, data sources, storage, docs, datasets and check rules: a backup, or a move to another server | [Backup and transfer](/docs/backup-and-transfer) |

Setting up the platform itself (the server, the Ray cluster and its machines, an offline install) is in the install guides that come with IDCP (`install/`, for example `install/ray-cluster.md`). How flows run on that cluster is for everyone: [Running on Ray](/docs/running-on-ray).

## Which page for which task

| You want to … | Go to |
|---|---|
| let someone in, change a role, reset a password | [Users](/docs/users) |
| change the language, time zone, date format | [Settings → General](/docs/settings#general) |
| limit runs, choose where runs write, set the upload limit | [Settings → Runs & storage](/docs/settings#runs-storage) |
| be told when something goes wrong | the **bell** (built in); **Settings → Notifications** to also get it in a chat, Mattermost or PMIS |
| switch registration on or off, let people sign in with PMIS or Mattermost accounts | [Settings → Accounts](/docs/settings#accounts) |
| make sure nothing is lost | [Settings → Backups](/docs/settings#backups) |
| free storage space regularly | [Settings → Cleanup](/docs/settings#cleanup) |
| put your own logo, name and texts on IDCP | [Settings → Branding & sign-in](/docs/settings#branding-sign-in) |
| see who uses the platform and how much, which flows fail, which steps are slow | [Usage](/docs/usage) |
| find out who did something | [Audit log](/docs/audit-log) |
| stop runs, find runs that hang | **Runs** (admin actions, see *Managing runs* below) |
| copy flows, operators, data sources, storage, docs to another server, or keep them as a file | [Backup & transfer](/docs/backup-and-transfer) |

## The bell: notifications in IDCP

**What it is.** The bell icon at the top right, next to your name. A red number shows how many notifications are new since you last opened it. Nothing has to be set up: it always works.

**What you get there.**

| Who | Sees |
|---|---|
| everybody | their **own** runs failing or succeeding (runs they started; runs started by a schedule or a sensor go to admins only) |
| a dataset's owners | its failed quality checks, schema changes and late data (data catalog) |
| people named on an impact page | the **Notify them** message |
| admins | **every** event: any run failing or succeeding, runs that are stuck, storage going down or coming back, account requests, backups (done or failed), cleanups, scheduler takeovers |

**How to use it.** Click the bell: the list opens, newest first, with the time. New ones are highlighted; opening the list marks them read. Click a notification to go to the page it is about (the run, Storage, Users). Red dot = a serious problem (failed run, storage down, failed backup, failed quality check); amber = another problem (a stuck run, for example) or an account request; green = a success; grey = the rest.

**All notifications.** The bell lists only the latest 30. **All notifications** at the bottom of the list opens the full history (also at `/notifications`): search the messages, filter by event or time, sort, and page through, like the Audit log.

**Alarm sound.** If an admin uploaded one (Settings → Notifications), IDCP plays it when a new notification arrives. To silence it in your browser: **Account → Preferences → Alarm sound**. Browsers play sound only after you have clicked somewhere on the page.

**Good to know.** Notifications are kept **90 days** (an admin can change this), then removed automatically. The bell checks for new ones every 30 seconds. If an admin added Mattermost or PMIS destinations, you get your notifications there too.

## Managing runs

On **Runs**, admins see a checkbox column:

1. Tick runs (or the header box for the whole page).
2. **Pause**: running and queued runs stop taking new work; what is running finishes; **Resume** on each run's page continues exactly where it stopped.
3. **Cancel**: the runs end; finished items stay (their results are kept and reused by later runs).

Runs that do not apply are skipped (you cannot pause a finished run). A running run with no finished item for the *Stuck after* time shows an amber **stuck** badge next to its status, and admins get a `run.stuck` notification; the badge goes away by itself when the run moves again. Open it: its graph shows which step waits. Common causes: no Ray workers (Dashboard → Ray workers), a step waiting for a GPU no worker has, a data source that does not answer. Pause or cancel it, fix the cause, and re-run (unchanged results are reused). See also [Runs](/docs/runs) and [Running on Ray](/docs/running-on-ray).

## Official operators

Every new operator is **custom**. When one is vetted, an admin clicks **Mark as official** on its page; from then on only admins publish its versions, yank them or change the operator (**Remove official** undoes it). The standard library is installed official. Both actions are in the Audit log (`operator.official`, `operator.unofficial`).

## What ships with the platform

The repository holds **seed** content installed at the first start: the standard operators (`runtime/seed/operators`) and these docs (`runtime/seed/docs`). After that, MongoDB is the master copy: edit them in the app; restarts and upgrades never overwrite your changes.

- A docs page **nobody has edited** follows the seed: an upgrade brings its improved text. Once an admin edits it, it is the admin's page and upgrades leave it alone. A page an admin deleted is not installed again.
- A newer standard operator version from an upgrade is only offered (an **Install** button on the operator's page).

Back up MongoDB: it holds the operators, flows, runs, users, settings and docs.

## Deleting things

| Thing | Delete means | Refused when |
|---|---|---|
| Flow | hidden, name free; runs and history stay | never (warns when other flows depend on it) |
| Operator | hidden from the palette, name free; past runs still work | a flow uses it |
| Operator version | **Yank**: new runs refuse it; flows on "latest" fall back (**Un-yank** makes it active again) | never |
| Exported dataset (bin icon on its dataset page) | hidden with its versions; files stay in their runs. Its owners, the producing flow's owner and co-editors, or an admin may delete it | a flow exports, reads or is started by it |
| Data source | removed | a flow uses it |
| Storage backend (bin icon on the Storage page) | removed (its files stay where they are) | it is the *Default work storage*, the backup destination, a flow's work storage, a flow's step reads or writes it, or it is the only backend |
| Run files | files deleted, history kept | the run may still write, or it made an exported dataset's latest version |
| Docs page | hidden; a seed page is not installed again | never |
| User account | not possible: **Disable** it | — |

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

The translation changes are in the Audit log too (`doc.translation`, `doc.translation_delete`, `doc.translate`, `doc.translation_files`). Search finds a page by its translated words as well.

**Links to a section.** Every heading of a page is also an address: point at a heading and click the **#** next to it to get it, e.g. `/docs/operators-explained#text_embed-a-vector-per-row` (the heading's words in lower case, spaces as `-`). The start of it is enough: `/docs/operators-explained#text_embed` opens the first heading that starts with `text_embed`, so the link still works when the heading gets longer. Use such links in pages and as the **Docs link** of operators and flows (their Docs button). The operators and flows that ship with IDCP get theirs once from `runtime/seed/docs-links.yaml`; a link someone changed or cleared is kept. If you rename a heading that such a link points at, change the link too.

## Running several API instances (scheduler failover)

The API can run as **several instances** (containers or machines) behind a load balancer, for more capacity and so that IDCP keeps working when one of them stops. Requests can go to any instance: everything is stored in MongoDB.

The **background work** (cron schedules, *When this dataset gets a new version* triggers, datasets' scheduled checks, restarting lost run drivers, automatic backups and cleanup, stuck-run checks, storage checks) is done by **one instance at a time**, the *scheduler*:

- The instances share a **lease** in MongoDB. The one holding it runs the background work and renews the lease every 10 seconds.
- If that instance stops or hangs, its lease runs out after **30 seconds** and another instance takes over by itself. Admins get a notification (*scheduler.takeover*) and the takeover is logged. An instance that shuts down normally hands the lease over at once.
- Nothing starts twice, even during a takeover: each schedule firing, sensor trigger, backup and cleanup is claimed in the database before it starts, and only one claim can win.
- The **Dashboard** shows under Storage whether the scheduler is running and since when (hover for the instance's name).

To add an instance, start another API container with the **same settings** as the first one: the same `IDFP_MONGO_URI`, `IDFP_JWT_SECRET`, `IDFP_WORKER_TOKEN` and `IDFP_SECRET_KEY`, and put a load balancer (for example nginx) in front of them. See the install guide, *Optional: several API instances*.

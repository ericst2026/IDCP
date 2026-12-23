# Administration
<!-- section: admin -->

This page is for admins. It explains how to manage people, content and the platform's settings. The **Settings** part (under *Admin pages: a guide*) is a full reference: every setting on every tab, with its default, its allowed values, advice, and what happens when you change it.

## Users and roles

| Role | Can |
|---|---|
| **viewer** | see everything; change nothing |
| **engineer** | create flows and operators; change and run only their own (or those where they are a co-editor) |
| **admin** | everything: users, settings, official operators, storage, data sources, docs |

Admins manage accounts under **Admin → Users**:

| Action | How | Good to know |
|---|---|---|
| **Add user** | User ID (empty: made from the email), email, name, role, password (twice) | The role is **Engineer** unless you pick another. The password must be as long as *Settings → Accounts → Password length* asks. |
| **Change a role** | the role list in the user's row, or **Edit** | Applies at once. You cannot change your own role: another admin must do it. |
| **Edit** | the pencil: name, User ID, role, a new password | Leave the password empty to keep the current one. |
| **Reset password** | the key icon | See *Accounts → Forgotten passwords* below. |
| **Disable / Enable** | the button in the row | A disabled account cannot sign in. What it owns stays: hand it over on each flow's or operator's page. |

There is no *delete* for accounts: disable them instead, so the history (who ran or changed what) keeps its names.

**The last admin is protected.** IDCP refuses to disable the last active admin or to take the admin role away from them, and nobody can remove their own admin access.

Someone else's flow opens read-only with **Save as my copy**; admins can hand a flow or operator to another owner, and add or remove its **co-editors** (people who may edit, publish and run it besides the owner; see [Building flows](/docs/building-flows) → Owner and co-editors). Schedules and sensors still start runs on their own.

## Accounts

- **User ID and email:** every account has a User ID (e.g. `jsmith`), an email and a name. Sign in with the User ID **or** the email. A User ID has 3 to 32 characters: lower-case letters, digits, `.`, `_` and `-`, starting with a letter or a digit. Pages show people by their User ID.
- **Ask for an account:** on the sign-in page, **Register** (under the sign-in box) opens the form; **Request account** sends a request (User ID, name, email, password). The account cannot sign in until an admin approves it. Admins get a `user.registered` notification.
- **Approve or reject:** requests wait at the top of **Admin → Users** (*Waiting for approval*). Pick the role (**Viewer** is preselected) and **Approve**, or **Reject**: the request is removed and the person may ask again. While a request waits, the same email or User ID cannot ask a second time.
- **Switch registration on or off:** *Admin → Settings → Accounts → Registration*. When it is off, the **Register** link disappears and only admins create accounts. (The environment value `IDFP_ALLOW_REGISTRATION=0` only gives the starting value of a new installation; the setting wins after that.)
- **Your account:** the round initial at the top right opens your menu: **Account** (your name, your password, your preferences, your flows, operators and runs) and **Log out**.
- **Forgotten passwords:** there is no email reset. An admin uses **Reset password** (the key icon) in Users: the password becomes `12345678`, shown once to the admin to pass on. Its owner sees a banner and is asked to choose a new one on the Account page at the next sign-in. The reset password works even when *Password length* asks for more than 8 characters; the new password chosen afterwards must follow the rule.
- **Accounts from other systems:** people can also sign in with their PMIS or Mattermost account, if an admin set that up (*Settings → Accounts*, see below).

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
| **Group** | Where the page is listed in the Docs list: **Getting started**, **Data pipelines**, **Data catalog**, **Data connections**, **Admin** or **More** (the groups of the main sidebar, with *Getting started* first and *More* last). New pages start in **More**. |
| **Position** | The order inside the group: smaller numbers first. A new page gets the last position + 10. |
| **Draft (admins only)** | A draft page is seen only by admins: not in the list, the page or the search for anyone else. New pages start as drafts; **Publish page** on the page makes it visible to everyone. |

Every change is in the Audit log (`doc.create`, `doc.update`, `doc.delete`).

## Backup and transfer (export / import)

**Admin → Backup & transfer** puts flows, operators, data sources, storage backends, docs, catalog datasets and check rules into **one file** and reads such a file back: to keep a backup, or to move content from one IDCP server to another (test to production, an old server to a new one).

### Export

1. Pick what to export, on the tabs **Flows**, **Operators**, **Data sources**, **Storage**, **Docs**, **Datasets**, **Check rules** (search, tick, or *all shown*). The tab titles count what you picked.
2. Options:
   - **Versions**: **every version** (default: the full history of each flow and operator, yanked operator versions included and marked) or **only the latest version**.
   - **Working copies** (on by default): also the unpublished working copies of flows and operators.
   - **Include what flows use** (on by default): the operators, data sources and storage backends the chosen flows use come along, so the flows work on the other server. So do the settings of the catalog datasets they read and write (description, owners, tags, freshness rule and **quality checks**: a dataset's checks of severity *error* decide whether runs fail, so they must travel with the flows). The **check rules** that the flows' checks and those datasets' checks name come along too.
   - **Include secrets** (off by default): passwords and keys of data sources and storage. Off, they are left out and must be entered on the other server; on, they are in the file **encrypted with this server's master key** (see *Stored secrets: the master key*): only a server with the same key can use them, so keep the key apart from the file.
3. **Export** downloads `idfp-export-<date>.zip`.

What the file holds:

| In the file | What |
|---|---|
| `manifest.json` | when, by whom, and a list of everything inside |
| `operators/<package>@<version>.zip` | every version of each operator package exactly as stored: same code, same version number. A package with several operators (`pdf_tools`, `curator_text`) goes once per version, whole |
| `operators/<name>.working.yaml` | an operator's working copy (when exported) |
| `flows/<name>.yaml` | description, run parameter presets, sensor, **every version** (number, message, author, date, steps, layout) and the **working copy** (schedules are exported switched off) |
| `datasources/<name>.yaml`, `storage/<name>.yaml` | their settings (secrets masked unless included) |
| `docs/<slug>.yaml` | title, position, group, draft, text |
| `datasets/<id>.yaml` | what people set on a catalog dataset: description, owners, tags, freshness rule, quality checks (only datasets that have something set) |
| `check-rules/<name>.yaml` | a check rule (Data quality → Check rules): kind, description, co-editors, official or not, and **every version** with its definition |

Run history, the versions of exported datasets and stored files are not in it (they are data, not definitions). Of the data catalog only what people set on datasets is in it: which flows use a dataset, its schema and its check results are found again by the runs on the other server. Users and Admin → Settings are not in it either. A docs page's **Group** is in the file too. Files from older exports have none: those pages land in **More**; set their Group there.

### Import

1. Choose the export file.
2. Decide what happens to things that **already exist here**:

| Existing | Choices |
|---|---|
| a flow with the same name | **same history** (the versions both have are identical): only the versions it is missing are added, with their own numbers. **Different history**: the file's latest becomes its **next version** (default), or it is left as it is |
| a working copy (flow or operator) | is **kept** (default) or **replaced** by the imported one |
| a data source, storage backend or docs page with the same name | is **kept** (default) or **replaced** by the imported one |
| a dataset of the catalog | keeps what was set here; only what it lacks (description, owners, tags, freshness rule, checks) is **filled in** from the file. Owners without an active account here are left out |
| a check rule | the versions it lacks here are **added** with their own numbers; one that exists here with a **different definition** is reported and nothing of that rule is imported (versions never change). A new rule belongs to the importing admin and keeps its official mark; its expressions are checked again |
| an operator version | never changes: the **same code** is skipped; **different code** under the same version number is reported and not imported (versions are immutable; publish it here as a new version instead) |

3. **Preview** lists every item and what will happen to it: *add*, *new version*, *replace*, *fill*, *keep*, *same*, *conflict*, with notes (e.g. *its passwords / keys are not in the file*). Nothing is written yet.
4. **Import** applies it, in the order storage → data sources → operators → check rules → flows → docs → datasets, so the flows find what they use. The result table says what happened to each item.

Good to know:

- Importing **never deletes** anything.
- Imported flows belong to the importing admin; their schedules start switched off. Imported operators keep their official or custom kind.
- A flow that cannot be published here (for example it needs a data source this server does not have) is added as a **working copy**; the note says why. Fix it in the editor and publish.
- Data sources and storage imported **without secrets** have their passwords and keys empty: open them under **Data sources** / **Storage**, enter them and **Test**.
- Every export and import is recorded in the audit log.
- A backup is an export of everything: tick *all shown* on every tab, and **Include secrets** if the file is kept somewhere safe. **Settings → Backups** does this for you on a schedule (and also keeps the settings of datasets no flow uses, which an export by hand only carries with the flows that use them).

## Admin pages: a guide

The sidebar groups are **Dashboard**, **Data catalog** (Search, Datasets, Lineage), **Data pipelines** (Flows, Runs, Operators), **Data quality** (Checks, Check rules), **Data connections** (Storage, Data sources), **Admin** and **Docs**. Admins see the **Admin** group (above **Docs**): **Users**, **Settings**, **Usage**, **Audit log** and **Backup & transfer**. Everybody also has the **bell** at the top right. This guide explains each one: what it is for, how to use it step by step, and what to watch out for.

### Which page for which task

| You want to … | Go to |
|---|---|
| let someone in, change a role, reset a password | **Users** |
| change the language, time zone, date format | **Settings → General** |
| limit runs, choose where runs write, set the upload limit | **Settings → Runs & storage** |
| be told when something goes wrong | the **bell** (built in); **Settings → Notifications** to also get it in a chat, Mattermost or PMIS |
| switch registration on or off, let people sign in with PMIS or Mattermost accounts | **Settings → Accounts** |
| make sure nothing is lost | **Settings → Backups** |
| free storage space regularly | **Settings → Cleanup** |
| put your own logo, name and texts on IDCP | **Settings → Branding & sign-in** |
| see who uses the platform and how much, which flows fail, which steps are slow | **Usage** |
| find out who did something | **Audit log** |
| stop runs, find runs that hang | **Runs** (admin actions) |
| copy flows, operators, data sources, storage, docs to another server, or keep them as a file | **Backup & transfer** (see *Backup and transfer* above) |

---

### The bell: notifications in IDCP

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

---

### Settings

**Admin → Settings** has nine tabs: **General**, **Runs & storage**, **Notifications**, **Accounts**, **Backups**, **Cleanup**, **Search**, **Branding & sign-in**, **Translation**.

**How saving works.**

- Change what you need on any tab, then press **Save settings** (top right). It saves **all tabs at once**, so you can change several tabs and save once. Leaving the page without saving loses the changes.
- *Saved 14:05:09.* appears next to the button. Changes apply within a few seconds; nothing needs a restart. Some browser-side defaults (language, table searches) reach other people the next time they open IDCP.
- A number outside its allowed range is set to the nearest allowed value (for example *Stuck after* `2` is saved as `5`), and decimals are rounded to whole numbers. Look at the field after saving. An empty number field, or one that is not a number, is refused: *"max_runs_per_user must be a number"*.
- Below the tabs it says who changed the settings last, and when. Every save is in the Audit log as `settings.update`, with the names of the changed groups.
- Settings are stored in MongoDB. They are **not** in an export or backup file: note your choices, or back up the database.

**All settings at a glance**

| Tab | Setting | Default | Allowed |
|---|---|---|---|
| General | Default language | English | English, 中文, Français, 日本語, and the languages added under Translation |
| General | Time zone | `IDFP_TIMEZONE`, else `UTC` | `UTC-12` … `UTC+14` |
| General | Date and time format | `2026.12.31.` / `2026.12.31 14:05:09` | 5 formats |
| General | Table searches | 60 minutes | 0 – 10080 minutes (one week) |
| General | Stored secrets | — | read only |
| Runs & storage | Default work storage | `warm` (or `IDFP_RUN_ROOT_BACKEND`) | any storage backend |
| Runs & storage | Runs per person | 0 (no limit) | 0 – 1000 |
| Runs & storage | Stuck after | 30 minutes | 5 – 1440 minutes |
| Runs & storage | Upload limit | 2048 MB | 1 MB and more |
| Runs & storage | Storage checks | every 5 minutes | 1 – 1440 minutes |
| Runs & storage | Usage measured | every 6 hours | 1 – 168 hours |
| Notifications | Keep notifications | 90 days | 7 – 3650 days |
| Notifications | Alarm sound / Play it for | no sound / every new notification | MP3 up to 2 MB; all, problems only, never |
| Notifications | Destinations | none | as many as you like |
| Accounts | Registration | on (unless `IDFP_ALLOW_REGISTRATION=0`) | on / off |
| Accounts | Password length | 8 characters | 6 – 64 |
| Accounts | Sign in with accounts from other systems | none | PMIS and Mattermost sources, any number |
| Backups | Automatic backup | off, `0 2 * * *`, `warm:/backups`, keep 7, no secrets | keep 1 – 365 |
| Cleanup | Automatic cleanup | off, `0 3 * * *`, older than 30 days, keep newest 5 per flow | 1 – 3650 days; 0 – 1000 runs |
| Branding & sign-in | Logo, names, sign-in texts | empty (built-in ones) | pictures up to 256 KB |
| Translation | Languages added | none | up to 20; codes of 2 or 3 letters |
| Translation | Translation servers / Prompt | none / the built-in prompt | up to 20 servers; prompt up to 8000 characters |
| Translation | Temperature, Requests at once, Texts per request, Longest wait | 0.2, 4, 40, 300 seconds | 0 – 2, 1 – 32, 1 – 200, 5 – 1800 seconds |

#### General

Three groups: **Language and time**, **Features** and **Security**.

**Language and time**

**Default language**

- **What it does:** the language of IDCP for people who have not chosen their own. Each person can choose under *Account → Preferences → Language* or on the sign-in page (see [Overview](/docs/overview)).
- **Default:** English. **Choices:** English, 中文, Français, 日本語, and any language added on the **Translation** tab.
- **When you change it:** people who never chose a language see the new one the next time they open IDCP. People who chose their own keep it.
- **Advice:** pick the language most of your team reads. Names and texts you write yourself (flows, docs, branding) are not translated.

**Time zone (UTC offset)**

- **What it does:** every schedule runs at this offset from UTC: flows' cron schedules, the automatic backup and the automatic cleanup.
- **Default:** the `IDFP_TIMEZONE` environment value (`UTC` or an offset such as `+09:00`); without it, `UTC`.
- **Choices:** `UTC`, the whole hours `UTC-12` … `UTC+14`, and the offsets with minutes such as `UTC+5:30`, `UTC+5:45` or `UTC-3:30`. **Use this computer's (UTC…)** takes your computer's current offset; it is shown only when it differs from the saved one.
- **When you change it:** after **Save settings**, schedules fire at the new offset from their next time on. A flow's schedule shows the offset under its cron field, and the Backups and Cleanup tabs show the next run.
- **Advice:** the offset is **fixed**: summer time does not change it. If your clocks move forward or back during the year, change it here on the same day, or schedules run one hour early or late. An older installation may still hold a zone name: it is shown by its offset today; pick an offset and save to replace it.
- Times shown on pages are in each person's own computer time, not in this offset.

**Date and time format**

- **What it does:** how dates and times are written everywhere in IDCP, for people who have not chosen their own format (*Account → Preferences → Date and time format*, where *Platform default* follows this setting).
- **Default:** `2026.12.31.` for a date, `2026.12.31 14:05:09` for a date and time.
- **Choices** (all with a 24-hour clock):

| Date | Date and time |
|---|---|
| `2026.12.31.` (default) | `2026.12.31 14:05:09` |
| `2026-12-31` | `2026-12-31 14:05:09` |
| `2026/12/31` | `2026/12/31 14:05:09` |
| `31/12/2026` | `31/12/2026 14:05:09` |
| `12/31/2026` | `12/31/2026 14:05:09` |

- **When you change it:** people on *Platform default* see the new format on their next page load. The format is only how dates are shown; stored times do not change.
- **Advice:** avoid the day-first and month-first formats when your team mixes habits: `31/12` is clear, but `05/06` is not. The year-first formats can't be misread.

**Table searches**

- **What it does:** how long the main lists (Runs, Flows, Operators, Datasets, Audit log, …) remember a search, its filters and the page you were on, after you last used them. Other tables, such as the files of a folder in the storage browser, start with an empty search each time. Sorting and rows per page are always remembered.
- **Default:** 60 minutes. **Allowed:** 0 to 10080 minutes (one week); `0` = tables forget the search at once.
- **Each person can override it** under *Account → Preferences → Remember table searches for* (not at all, 15 minutes, 1 hour, 4 hours, 1 day, 1 week). Their choice is kept in their browser.
- **When you change it:** people without their own choice get the new value the next time they open IDCP.
- **Advice:** 60 minutes suits most teams: you come back from a run and find the same rows, but the next morning starts clean.

**Features**

**Data catalog**

- The data catalog is **always on** for everyone: the **Data catalog** group (**Search**, **Datasets**, **Lineage**) and the **Data quality** group (**Checks**, **Check rules**) are in every sidebar. There is no switch here and none in *Account → Preferences*.
- Datasets are collected from published runs, so the catalog fills itself as flows run (see [Datasets](/docs/datasets) and [Lineage](/docs/lineage)).

**Security**

**Stored secrets** (read only)

- **What it shows:** whether passwords, keys and tokens are stored encrypted. *encrypted* (green) with the master key's id (8 characters, e.g. `master key id 3fa2b9c1`; the key itself is never shown), or *not encrypted* (amber) when `IDFP_SECRET_KEY` is not set.
- **What is protected:** passwords, keys and connection strings of data sources and storage backends, and the tokens of notification destinations and account sources.
- **How to change it:** not here: the master key lives in the server's environment. See *Stored secrets: the master key* below.
- **Advice:** every real server should show *encrypted*.

#### Runs & storage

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

**Storage checks**

Two numbers: *every N minutes; usage measured every M hours*.

- **Checks, every N minutes:** each storage backend is checked: is it reachable, and how fast does it answer. The latency is recorded for the 24-hour chart on Storage. When a backend goes down or comes back, admins get `storage.down` / `storage.up`. **Default:** every 5 minutes. **Allowed:** 1 to 1440 minutes.
- **Usage, every M hours:** how much space each backend uses (files and size) is measured in the background. **Default:** every 6 hours. **Allowed:** 1 to 168 hours (one week).
- **When you change it:** the next check or measurement follows the new interval.
- **Advice:** a short check interval finds outages sooner (with 5 minutes, within about 5 minutes). Measuring a large backend reads every file name, which takes time and load: every 6 to 24 hours is enough.

#### Notifications

The **bell** is built in and always on (see above). This tab sets how long the bell keeps notifications, the alarm sound, and where else notifications go.

**Built in: the bell**

**Keep notifications … days**

- **What it does:** notifications older than this are deleted automatically, for everyone (bell and *All notifications*).
- **Default:** 90 days. **Allowed:** 7 to 3650 days.
- **When you change it:** shorter: older notifications are deleted within about a minute after saving; they cannot be brought back. Longer: notifications already deleted stay deleted.
- **Advice:** 90 days covers most questions. For long-term records of who did what, use the Audit log, which is never deleted.

**Alarm sound**

- **What it does:** a sound played in every open IDCP page when a new notification arrives for that person.
- **Default:** no sound (browsers stay silent); *Play it for*: every new notification.
- **Upload MP3…** (only MP3, at most 2 MB; **Replace…** when one is there), **▶ Play** to listen, the bin to remove it. Uploading and removing take effect at once, without **Save settings** (audited as `settings.sound`).
- **Play it for:** *every new notification*, *problems only* (failed runs, stuck runs, storage down, failed backups, failed checks, late datasets, changed schemas), or *never*. This choice is saved with **Save settings**.
- **Each person can mute it** in their browser: *Account → Preferences → Alarm sound*.
- **Good to know:** pages check every 30 seconds, so the sound comes up to 30 seconds after the event, and once per check even when several notifications arrived. Browsers play sound only after the person has clicked somewhere on the page.
- **Advice:** a short sound (1 to 2 seconds). *Problems only* is best for a team screen; *every new notification* quickly becomes noise.

**Optional: send them elsewhere as well**

Under **Optional: send them elsewhere as well** you can add as many **destinations** as you like, of three kinds, each with its own events. Mix them freely: several chat channels, several Mattermost servers, several PMIS sites.

| Kind | Who gets what | Needs |
|---|---|---|
| **Chat channel (webhook)** | one post per event in **one channel** the whole team sees, in English | a webhook URL (Slack, Mattermost, Teams, any JSON receiver) |
| **Mattermost direct messages** | **each person** gets *their own* notifications from a bot, in their language (or the platform's *Default language* if they have not chosen one) | the Mattermost address and a bot token |
| **PMIS bell** | **each person**'s notifications also appear in their **PMIS** bell, in their language (or the *Default language*); clicking opens IDCP | the PMIS address and an API token |

"Each person" means the same people as in the IDCP bell: admins get every event; whoever started a run gets its result; a dataset's owners get its checks, schema changes and freshness. People are matched by **email**; someone without an account there (same email) is skipped. Disabled IDCP accounts get nothing.

The fields of a destination:

| Field | What it does |
|---|---|
| **Name** | For you, to tell destinations apart (e.g. `team channel`). Optional. |
| **Webhook URL** / **Mattermost address** / **PMIS address** | Where to send. Must start with `http://` or `https://`. A destination with an empty address is dropped when you save. |
| **Bot token** / **API token** (Mattermost, PMIS) | How IDCP signs in there. Stored encrypted with the master key and never shown again: the field then says *saved (type to replace it)*; leave it empty to keep the saved one. Without a token, nothing is sent. |
| **Test** | Webhook: sends a real test message (*IDCP: test notification*) and shows *sent (HTTP 200)*. Mattermost and PMIS: checks the address and the token (*signed in as @idcp*, *signed in to PMIS*) without sending a message. A test uses the saved token when the field is empty. |
| **Events** | Which events go there; search to add, `*` = every event. The line below names them in words. New chat channels start with failed runs, storage down, account requests and failed backups; new Mattermost and PMIS destinations start with `*`. A destination of any kind with no events gets nothing. |
| the bin | Removes the destination (after **Save settings**). |

When a delivery fails (webhook, Mattermost or PMIS), the destination shows *Last delivery failed …* with the error, until a delivery works again. (This is kept in the API's memory: it is cleared by a restart.) When Mattermost answers that a person has no account there, IDCP remembers it for 10 minutes. Sending never blocks or fails the action that caused the notification.

**Add a chat channel (webhook), step by step**

1. **Mattermost**: *Main menu → Integrations → Incoming Webhooks → Add Incoming Webhook*, choose the channel, **Save**, copy the URL (`https://chat.example.com/hooks/…`). A system admin must first turn on *System Console → Integrations → Integration Management → Enable Incoming Webhooks*.
   **Slack**: *Apps → Incoming WebHooks → Add to Slack*, choose the channel, copy the URL. **Teams**: a workflow *"Post to a channel when a webhook request is received"*.
2. In IDCP: **Settings → Notifications → + Add Chat channel (webhook)**, a **name** (for you), paste the **URL**.
3. **Events**: a sensible set is filled in (failed runs, storage down, account requests, failed backups); `*` = every event. Keep at least one event: a destination of any kind with no events gets nothing.
4. **Test**: a test message appears in the channel within seconds. Then **Save settings**.

Any other system receives a JSON body: `event`, `text` (a readable sentence starting with `IDCP:`), details (run id, flow, error, …), `link` and `at`.

**Add Mattermost direct messages, step by step**

1. In Mattermost (as a system admin): *System Console → Integrations → Bot Accounts* → **Enable Bot Account Creation** = true.
2. *Main menu → Integrations → Bot Accounts → Add Bot Account*: username e.g. `idcp`, display name `IDCP`, **Create**, and copy the **token** shown (only shown once). The PMIS bot's token also works.
3. In IDCP: **Settings → Notifications → + Add Mattermost direct messages**: the **Mattermost address** (e.g. `http://chat.example.com:8065`), the **Bot token**, **Test** (says *signed in as @idcp*), choose the events, **Save settings**.

Each message comes as a direct message from the bot, in the person's language (or the *Default language*), and ends with **Open in IDCP**, a link to the run or page.

**Add the PMIS bell, step by step**

1. In PMIS, sign in as someone with the *Integrations* admin permission. Top right: your name → **Account settings & API tokens** → section **API tokens**: a name (e.g. `IDCP`), an expiry, **Create**, and copy the token (starts with `pmis_`; shown only once).
2. In IDCP: **Settings → Notifications → + Add PMIS bell**: the **PMIS address** (e.g. `http://pmis.example.com:5000`), the **API token**, **Test** (says *signed in to PMIS*), choose the events, **Save settings**.

The notification shows in the PMIS bell with a 🔗 icon; clicking it opens IDCP in a new tab. When the token expires in PMIS, deliveries fail (*Last delivery failed*): create a new token and paste it.

**No double messages.** PMIS can itself forward its notifications to Mattermost. If you have **no** Mattermost destination in IDCP, PMIS forwards IDCP's notifications too; if you **do** have one, IDCP asks PMIS not to, so nobody gets the same message twice. (PMIS needs the version with `POST /api/notifications/external`.)

**Events**

| Event | Sent when | To (besides admins) |
|---|---|---|
| `run.failed` / `run.succeeded` | a run ends (with the error for a failure) | who started it (not for schedules and sensors) |
| `run.stuck` | a running run has had no finished item for the *Stuck after* time (once per stall) | — |
| `storage.down` / `storage.up` | a storage backend becomes unreachable / reachable again | — |
| `user.registered` | someone asks for an account | — |
| `backup.done` / `backup.failed` | the automatic backup ran | — |
| `cleanup.done` | the automatic cleanup freed space | — |
| `scheduler.takeover` | another API instance took over the scheduler (see *Running several API instances*) | — |
| `check.failed` | a quality check failed in a run, or in a dataset's scheduled check (data catalog) | who started the run, the data's owners |
| `schema.changed` | a dataset lost a field or a field changed type (data catalog) | its owners |
| `dataset.late` | a dataset with a freshness rule got no new data in time (data catalog) | its owners |
| `impact.notice` | someone used **Notify them** on an impact page | the people concerned |

Links in the messages use `IDFP_PUBLIC_URL` (default `http://localhost:5280`): on a real server, set it on the API to the address people open, so the links work.

#### Accounts

Two panels: **Accounts in IDCP**, then **Sign in with accounts from other systems**.

**Accounts in IDCP**

**Registration**

- **What it does:** when on, the sign-in page has a **Register** link under the sign-in box: people ask for an account and an admin approves it under Users (choosing their role). When off, the link is gone and only admins create accounts.
- **Default:** on, unless the server was started with `IDFP_ALLOW_REGISTRATION=0`.
- **When you change it:** the sign-in page follows at once. Requests already waiting stay in Users: approve or reject them.
- **Advice:** off on a server open to the internet; on inside a company network.

**Password length**

- **What it does:** the minimum number of characters for new and changed passwords: registration, *Add user*, *Edit* with a new password, and *Account → Password*. The hints in these forms show this length.
- **Default:** 8. **Allowed:** 6 to 64.
- **When you change it:** existing passwords keep working; the rule applies to the next password set. The reset password `12345678` is still given, and its owner must then choose one that follows the rule.
- **Advice:** 12 for a production server.

**Sign in with accounts from other systems**

List the systems whose people may sign in to IDCP with their own User ID (or email) and password. Two kinds are available today, **PMIS** and **Mattermost**, and you can list any mix (e.g. two PMIS sites and one Mattermost). More kinds (LDAP / Active Directory, single sign-on with OpenID Connect) can be added the same way later.

**How sign-in works then**

1. IDCP first checks the password itself.
2. If it does not know the person, or the password is not their IDCP password, it asks each listed system **in the order shown** (only those with *People can sign in* ticked). The first that accepts signs the person in.
3. If no IDCP account has that **email**, IDCP makes one with the role **Viewer**, and their User ID from the other system as IDCP User ID when it is free and valid. From then on, that source can sign the person in to this account. Accounts made by **Import people now** count as the source's too. An account made in IDCP itself, or by another source, is never signed in by a source: it keeps its IDCP password.
4. IDCP never stores the other system's password: that system checks it each time. A disabled or pending IDCP account is never signed in.

**Be careful:** list only systems you trust. A source signs in only the accounts it made (as **Viewer** until you change the role), so giving one of them a higher role trusts that system with that role.

The fields of an account source:

| Field | What it does |
|---|---|
| **Name** | For you, e.g. `PMIS`. Two sources of the same kind need different names (the accounts a source makes belong to its kind and name), else saving is refused. |
| **Address** | The system's address, starting with `http://` or `https://`. A source without an address is dropped when you save. |
| **API token** (PMIS) / **Bot token** (Mattermost) | Optional: only needed for **Import people now**. Stored encrypted; leave empty to keep the saved one. |
| **Test** | Checks that the address answers; with a token, also that the token works (*signed in to PMIS*, *signed in as @idcp*). Without a token it says *reachable; add … token …*: enough for sign-in. |
| **Sign-in: People can sign in with their … account** | Ticked: this source is asked at sign-in. Unticked: kept in the list but not asked. |
| **People: Import people now** | Makes an IDCP account (Viewer) for everyone the system lists, so you can give roles before people first sign in. Shows *N accounts made, M already here*. Needs the token and a saved source. Audited as `users.import`. |
| the bin | Removes the source (after **Save settings**). People who signed in through it keep their IDCP accounts, but cannot sign in through another source. Renaming a source has the same effect for the people it made. |

**Add PMIS accounts, step by step**

1. **Settings → Accounts → + Add PMIS**: a **name** (e.g. `PMIS`) and the **address** (e.g. `http://pmis.example.com:5000`). **Test**.
2. **People can sign in with their PMIS account**: ticked. **Save settings**. From now on, `jsmith` (or the email) with the PMIS password works on the IDCP sign-in page.
3. The first time someone signs in this way, IDCP makes their account with the role **Viewer** (and their PMIS User ID as IDCP User ID when it is free). Give a higher role under **Admin → Users**. Disabling the account in IDCP still blocks them.
4. Optional, to give roles before people first sign in: add an **API token** (same as for the PMIS bell), **Save settings**, then **Import people now**: an IDCP account (Viewer) for everyone PMIS lists (up to 500), with *N made, M already here*.

Someone who leaves (retired or blocked in PMIS) can no longer sign in this way. If they also had an IDCP password of their own, disable their IDCP account too.

**Add Mattermost accounts, step by step**

1. **Settings → Accounts → + Add Mattermost**: a **name** and the Mattermost **address** (e.g. `http://chat.example.com:8065`). **Test**.
2. **People can sign in with their Mattermost account**: ticked. **Save settings**. People now sign in to IDCP with their Mattermost username (or email) and Mattermost password; the first time, an IDCP account with role **Viewer** is made, as for PMIS.
3. Optional: a **Bot token** (the same bot as for Mattermost direct messages works), **Save settings**, then **Import people now**: an IDCP account for every active Mattermost person (bots and deactivated people are left out).

When several systems are listed, IDCP asks them in the order shown; the first that accepts the password wins. To change the order, use the **↑ ↓** arrows on a source, then **Save settings**. Do not remove a source and add it again for this: IDCP knows the people a source made by the source's kind and **name** (its address when it has no name), so a source added back under another name no longer signs them in.

**Notifications or accounts?** They are separate: a PMIS bell destination (Notifications tab) sends messages; a PMIS account source (Accounts tab) lets PMIS people sign in. Use either or both, with the same PMIS or different ones. The same token can serve both.

#### Backups

**What it is for.** If the server or its database is lost, a backup lets you rebuild all **definitions**: flows, operators (exact versions), data sources, storage backends and docs. It is the same file as **Backup & transfer → Export** with everything ticked, made automatically on a schedule.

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

**Restore, step by step:**

1. **Stored backups** → the row of the backup → **Restore…**. (On a new server: install IDCP, then **Backup & transfer → Import** with the downloaded file.)
2. Choose what happens to things that already exist (keep or replace data sources, storage and docs; whether existing flows get the backup's version as their next version).
3. **Preview**: every item with what will happen (*add*, *keep*, *same*, *new version*, *replace*, *conflict*). Nothing is written yet.
4. **Import**. A restore **never deletes** anything; it adds what is missing and, as chosen, updates what exists.
5. If the backup had no secrets, open each data source and storage backend, enter its password or key, and **Test**.

The download icon on a row saves the backup file to your computer: keep one copy outside the server from time to time.

#### Cleanup

**What it is for.** Every run keeps its step outputs in the work storage, so storage grows with every run. Cleanup deletes the **files** of old runs regularly, but keeps their **history** (items, lineage, logs, which outputs they had): you can still see what an old run did; you just cannot download its files any more.

**The settings** (panel **Rules**):

| Setting | What it does | Default | Allowed / advice |
|---|---|---|---|
| **Automatic cleanup** | on: the rules are applied at each scheduled time | off | Switch it on once the preview looks right. |
| **Schedule (cron)** | when, at the *Time zone* offset | `0 3 * * *` (every day at 03:00) | Same format and examples as Backups. Not at the same time as the backup. |
| **Delete run files older than N days** | only runs started more than N days ago | 30 | 1 – 3650 |
| **except each flow's newest N runs** | these are always kept, however old | 5 | 0 – 1000; `0` = no run is kept for this reason |

Always kept, whatever the rules: runs that are not finished (only succeeded, failed and cancelled runs are cleaned), and runs holding an **exported dataset's latest version** (other flows read those files).

Example: *older than 30 days, keep the newest 5 per flow*. A flow that ran 40 times keeps the files of its last 5 runs and of anything from the last 30 days; the files of the other runs are deleted.

**When you change them.** The panel **What the saved rules delete now** always shows the effect of the **saved** rules: save first, then look. The automatic cleanup uses the rules saved at the time it runs.

**Set it up, step by step:**

1. **Settings → Cleanup**: set the two numbers, **Save settings**.
2. Look at the panel **What the saved rules delete now**: the runs (run, flow, started, size of files) and the space they would free. Change the numbers and save until it matches what you want. **Refresh** reloads the list.
3. Either press **Clean up now** (asks for confirmation), or tick **on** and give a **schedule** (e.g. `0 3 * * 0`, Sundays at 03:00) to let it run by itself. The panel's line shows the last cleanup: how many runs and how much space. A run that cannot be cleaned (for example it is still writing) is skipped and named.

**Good to know.** When a run's files are deleted, the cache forgets those results: a later run that needs them computes them again (correct, just slower once). The space freed is shown on Storage (run files per flow). An automatic cleanup that freed something sends `cleanup.done`; every cleanup is in the Audit log.

#### Search

**What it is for.** The **Search** page and the search box at the top use a **search server** (Elasticsearch, its own
container). The search server keeps a **copy** of what IDCP knows about datasets, flows, operators, check rules and
docs pages. The database stays the original. The copy can be rebuilt at any time, so the search server needs **no
backup**. This tab sets up the search server, the scans that find tables, and content search. Press **Save** after a
change. Every field shows a short help and its default. Every change is in the Audit log as `settings.update`.

**Search server (Elasticsearch)**

| Field | What it does |
|---|---|
| **Use a search server** | off: search runs on the database only (it works, but more simply), and content search is unavailable |
| **Address** | where IDCP reaches it, e.g. `http://search:9200` (the one installed with IDCP) or your own cluster |
| **Sign-in** | *None* (the one installed with IDCP), *User and password*, or *API key* |
| **Password** / **API key** | stored encrypted (see *Stored secrets* below) and never shown again. Leave the field empty to keep the stored one |
| **Certificate** | only for an `https://` address: turn **Check the certificate** off only for a server with its own certificate that you trust |
| **Address for indexing runs** | where the indexing runs on Ray reach the search server, when it is not the address above. Empty: the same |
| **Longest wait** | how long IDCP waits for an answer before it uses the database search instead |

**Test connection** tries the values in the form before you save (an empty password or key: the stored one). It shows
*reachable*, the version, the health (*green* or *yellow* is fine) and whether the **analysis-icu** plugin is there.
Without that plugin, words in languages written without spaces are not found: install it on your cluster.

**Changing the address.** When you save another address, IDCP fills the metadata index on the new server at once.
Every searchable dataset (content search, below) is then indexed again on the new server, one after another; until
then its search says *being indexed*. The indexes on the old server are left there: delete them yourself if you no
longer need them. Turning the search server off and on again keeps the address: the copy is compared with the
database at once, and datasets changed meanwhile are indexed again at the next check.

**Metadata index.** This part shows:

| Line | What it tells you |
|---|---|
| **Search node** | *reachable* or *not reachable*, its address, its version and its health |
| **Documents in the index** | how many things can be found, per kind, and how much space they take; *filling* while the first copy is being made |
| **Waiting changes** | changes not in the copy yet. Normally *None*: a change is copied within a few seconds. |
| **Last comparison** | the whole copy is compared with the database and fixed, as a safety net. It normally writes nothing. |
| **Rebuild** | the last **Rebuild index**: when, by whom, how many documents |
| **Compare every** | how often that comparison runs (10 minutes by default) |

**How changes reach the search server.** Every change (a new description, a tag, a published flow, a docs page) is
first written down in the database, then copied to the search server within seconds. While the search server is
stopped, the changes wait in the database; when it is back, they are copied. Nothing is lost.

**When the search server is not reachable,** search keeps working on the database, but more simply (no splitting of
names into words, no ranking). People see a short *Simple search* note on the Search page.

**Rebuild index, step by step:**

1. Open **Admin → Settings → Search**.
2. Press **Rebuild index** and confirm.
3. Watch the **Rebuild** line: *Rebuilding: … of … documents written*. Search keeps working on the old copy meanwhile.
4. When it says *Rebuilt …*, the new copy is in use and the old one is deleted.

Use it after restoring a database backup, or when search results look wrong. Every rebuild is in the Audit log as
`search.rebuild`.

**Scans for tables.** Scans find the tables, columns and folders of every data source and storage backend, so people
can find them in search (see *Data sources → Found tables*).

| Field | What it does |
|---|---|
| **Schedule** | one schedule for the scans of every data source and storage backend (every night at 03:00 by default). The next scan time shows under it after **Save**. A data source can have its own schedule in its **Tables** tab |
| **Longest scan** | a scan that takes longer stops and keeps what it found (15 minutes by default) |
| **Most tables per scan** | tables, collections or folders one scan lists at most (5,000 by default) |
| **Scans at the same time** | the others wait their turn (2 by default) |

**Content search.** Owners can make the rows and texts of a dataset searchable (see *Datasets → Search*). These limits
keep the search server and Ray from being overloaded:

| Field | What it does |
|---|---|
| **Searchable datasets at most** | turning on one more is refused with a clear message (300 by default) |
| **Index size per dataset** | indexing stops at this size, with a message on the dataset's page (2,048 MB by default) |
| **Indexing runs at the same time** | the others wait in a queue (1 by default) |
| **CPUs per indexing run** | parts of a dataset indexed at once (1 by default). Indexing runs at a lower priority than other runs |
| **Look for outside changes every** | a cheap check for folders and exported datasets changed outside IDCP (60 minutes by default); tables follow their owners' indexing schedules |
| **Passage length** / **Passage overlap** | long texts are cut into passages of about 1,000 characters, 100 repeated at the start of the next one. A change applies at the next full indexing |
| **Tags that mean personal data** | columns with one of these tags are left out unless the owner picks them (`pii`, `personal`, `personal-data` by default) |

Below the limits, **Searchable datasets** lists every searchable dataset with its state, number of documents, index
size, last indexing and owners. **Turn off** deletes its search index (its owners can turn it on again). **Check for
changes now** runs the check for outside changes at once.

**Set only in the `.env` file** (they belong to the installation, not to daily work):

- `IDFP_SEARCH_HEAP`: the search server's memory (`1g` is enough to try IDCP; use `2g` to `4g` in production), then
  `docker compose up -d search`;
- `IDFP_SEARCH_INDEX` and `IDFP_CONTENT_INDEX_PREFIX`: the names of the indexes. Changing them later would leave the
  old indexes behind.

The other search variables (`IDFP_SEARCH_URL`, `IDFP_SEARCH_TIMEOUT_MS`, `IDFP_SEARCH_RECONCILE_MINUTES`,
`IDFP_SEARCH_URL_FOR_WORKERS`, `IDFP_SCAN_MAX_SECONDS`, `IDFP_SCAN_CONCURRENT`, `IDFP_CONTENT_CHECK_MINUTES`) give only
the first values: once an admin saves this tab, the values here count.

#### Branding & sign-in

This tab has two panels: **Logo and name** (left) and **Sign-in page texts** (right). Every field may stay empty: the built-in logo, name and texts are used then.

**Language of the texts** (above the panels): each text has a version per language. Choose **English**, **中文**, **Français** or **日本語** (the built-in languages; a language added on the Translation tab shows the English texts here), fill in the fields, choose the next language, and so on; **Save settings** saves all of them. Visitors see the texts of their own language. When a field is empty in their language they see the English text you wrote, and when that is empty too, the built-in text in their language. The greyed text in an empty field shows exactly what visitors of that language will see.

**Logo and name**

| Field | What it changes | Limit |
|---|---|---|
| **Logo** | **Upload picture…** and choose a PNG, JPEG, SVG or WebP file (a square picture looks best). It replaces the built-in logo on the sign-in page (header and sign-in box), in the top bar (top left, next to the platform name), and as the browser tab icon. **Use the built-in logo** goes back. The same in every language. | 256 KB |
| **Platform name** | The name next to the logo in the top bar, in the sign-in page header and in "Sign in to …". Empty: *Integrated Data Curation Platform*, in each reader's language. | 80 characters |
| **Browser tab title** | The text of the browser tab and of bookmarks. Empty: the platform name. | 120 characters |

Press **Save settings**: the top bar and the browser tab change at once for you, and for others when they next open a page.

**Sign-in page texts**

The sign-in page shows the sign-in box on the right and, on the left, a short presentation of the platform: a headline, a sentence about what IDCP does, and four tiles (Data catalog, Data pipelines, Data quality, Data connections: the four areas of the menu). This panel lets you change those texts, for example to speak to your own teams.

| Field | Where it appears | Limit |
|---|---|---|
| **Headline** and **Highlighted end of the headline** | The big title; the second part is shown in blue. | 120 and 60 characters |
| **Tagline** | The sentence under the title. | 300 characters |
| **Footer picture** | Your company logo at the bottom left of the page, before the left footer text. **Upload picture…** (PNG, JPEG, SVG or WebP; a wide logo is fine); **Remove the picture** takes it away. The same in every language. | 256 KB |
| **Footer, left** | Bottom left of the page, e.g. the name of your lab or department. Empty: the version (*Version 0.2.0*). | 120 characters |
| **Footer, right** | Bottom right of the page, e.g. a copyright or who to contact for help. Empty: *© <year> <platform name>*. | 120 characters |
| **Tile 1–4** | Each tile's title and its one-line description, and its **icon** and **colour**: click the icon to choose another from the list, click the colour square to pick a colour; **Built-in icon** goes back. The icon and colour are the same in every language. | title 40, description 160 characters |

- **Open the sign-in page** (link at the top of the panel) shows the page in a new browser tab even while you are signed in. Press **Save settings** first: the page shows the saved texts.

Other parts of the sign-in page: **Remember me** (ticked: you stay signed in after closing the browser; not ticked: you are signed out when the browser closes), **Register** (only when *Registration* is on) and **Forgot password?** (explains that an admin sets a new password under **Users**; there is no email reset).

#### Translation

This tab is for translating IDCP's screens: which languages people can choose, a language model that suggests
translations, and, per language, how much is translated. The translating itself happens on the screens, in
**translate mode** (below). Only admins see this tab and translate mode.

**How the texts of a language are kept.** The screens' texts are in the web app's *locale files*
(`frontend/src/locales/` in the source: one folder per language). What you translate here is saved in IDCP's database
and shown to everyone **at once**, laid over those files: no restart, no new version. Later you can **export** the
files with your texts merged in and put them into the source, so that the next release has them (see *Putting the
texts into the source* below). A text nobody translated yet is shown in English.

**Languages**

The panel lists every language of the screens:

- **English** is always there and cannot be taken out: a text that a language has no translation for is shown in
  English.
- **中文, Français, 日本語** have *files in the source* (their texts come with IDCP); what you save here is laid over
  them.
- Languages you **add** here have only the texts saved here (translate mode, or the model), English where none is yet.

To add one, fill in the three fields in the table's last row and press **Add the language**:

| Field | What to write | Example |
|---|---|---|
| **Code** | the language's ISO 639 code: 2 or 3 small letters. Browsers set to that language pick it by themselves. | `es`, `de`, `ko` |
| **Name in its menu** | the name as people of that language write it: it is what the language menus show | `Español` |
| **Name in English** | what the translation model is told | `Spanish` |

- The language is in every language menu at once: on the sign-in page, under *Account → Preferences*, and as the
  *Default language* on the General tab. Its texts are English until you translate them.
- **Take out** removes any language but English from the menus, also one with files in the source. Nothing is deleted:
  its saved texts stay, and so do its files. A language with files that was taken out stays in the table, marked
  *taken out*, with **Put back**; one you added comes back by adding it again. People who had chosen it see the
  default language.
- The **default language** (General tab) cannot be taken out: choose another default first.
- The **sign-in page texts** of the Branding tab have a field only for English and the languages with files: in an
  added language that page shows the English ones.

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

A model of this size takes most of a 24 GB GPU. If that machine is also a Ray worker, flows that need its GPU cannot
run there while vLLM runs: stop vLLM before such runs, or use a GPU that Ray does not use.

*Settings for all servers.*

| Setting | What it does | Default |
|---|---|---|
| **Temperature** | how freely the model words its answers: low keeps it close and consistent | 0.2 |
| **Requests at once** | per server, when translating all missing texts | 4 |
| **Texts per request** | texts sent together in one request: more is faster, but a long answer is more likely to break | 40 |
| **Longest wait** | how long one request may take before it counts as failed | 300 seconds |
| **Prompt** | what the model is told (below) | the built-in prompt |
| **Extra request fields** | a JSON object added to every request. For a Qwen3 model on vLLM, `{"chat_template_kwargs": {"enable_thinking": false}}` turns its "thinking" off: much faster, the same translations. | empty |

*Prompt.* The box shows the prompt in use as real text; change it there. *Edited* under the box means it is your own;
**Use the default again** goes back to the built-in one. Each request has two parts:

1. the **prompt**, where `{language}` becomes the language's English name (*Japanese*);
2. the **texts**, as JSON: `{"glossary": {"Run": "実行", …}, "texts": [{"id": "0", "text": "Run the flow", "key": "common: actions.run", "screen": "/flows", "element": "button", "nearby": […]}]}`.
   *key* is where the text lives in the files, *screen*, *element* and *nearby* (texts around it) say where it is
   shown when it was picked on a screen, and the *glossary* holds short words already translated, so that the same
   word is translated the same way everywhere.

The built-in prompt tells the model what IDCP is, to keep placeholders (`{{name}}`, `{0}`), tags (`<b>…</b>`) and
product names unchanged, to use the glossary, and to answer with **one JSON object: each text's id as the key, its
translation as the value**. Whatever you change, keep that last request: IDCP reads the answer that way. Good things
to add: the tone (formal or not), words to keep in English, your team's own terms. A server's own prompt (the
**Prompt** button in its row) is for a model that needs other wording; it starts from the shared prompt.

**Test** asks every server (also those that are off) to translate two short texts into Japanese and shows each answer
and how long it took. It uses the **saved** settings: press **Save settings** first.

**One panel per language**

Each language other than English has a panel:

- the counts: how many texts there are, and how many come **from the files**, are **reviewed** here, are **drafts**
  (made by the model, not checked yet) and are **missing** (shown in English); then the same per area (`common.json`,
  `data.json`, …, and the *dictionary*: short texts shared by many screens);
- **Translate N missing texts with the model**: sends every missing text to the model and saves each answer as a
  **draft**. With several servers, the list next to the button chooses which one translates: **Every server that is
  on** (they share the work), or one model. It runs on the server: you may leave the page; the line under the buttons
  shows how far it is, per server when there are several. **Stop** ends it after the requests on their way. A text you **reviewed** is never
  replaced, so you can run it again at any time: it only fills what is still missing.
  - A text fails when the model's answer has other placeholders or tags than the English (*the model changed the
    values or tags*) or when no server answered. Failed texts stay missing: translate them in translate mode.
  - Drafts are shown to everyone like reviewed texts. Check them in translate mode (orange outline).
- **Translate on the screens**: starts translate mode for this language;
- **Export files** and **Write into the source**: see *Putting the texts into the source*;
- **Edit the server's messages**: the errors and notifications the server sends (*"name is taken"*, a run's error,
  the bell's texts) and the words put into them (*edit*, *delete* …). They are counted in the panel as *server
  messages* and *server words*, and **Translate N missing texts with the model** translates them too. They never
  stand still on a screen, so translate mode cannot reach them: translate or correct them in this list instead. The list
  is a table like the other lists: search it, filter by *Kind* or *State* (*missing* shows what is left), sort it; a text is saved when you leave its field, and an empty field
  goes back to the file's text (English when there is none). Keep `{0}`, `{1}` … as they are: the server puts the
  names and numbers there. Chinese and French have them in the source already; Japanese and added languages start
  empty.

**Translate mode**

Translate mode translates texts where they are shown, so you see each one in its place. Start it with
**Translate on the screens** in a language's panel, or from the account menu (top right) → **Translate mode**.

- The **screens stay in English**, so you always see the original. A bar at the top shows the language you translate
  into: change it there. **Exit** ends the mode (or the account menu → **Leave translate mode**); the screens come back
  in your own language.
- **Hold Alt** and move the mouse: the text under the pointer gets an outline. **Green**: translated; **orange**: a
  draft; **red**: missing.
- **Alt+click** opens the editor for that text. Normal clicks keep working, so open dialogs, menus and tabs as usual to
  reach their texts.

The editor shows:

- the text's **key** and file (`data.json › runs.title`) and what kind of element it is (button, heading, tooltip …).
  A **shared text** (a dictionary text) has one translation for every screen that shows this English text;
- the **English**, and for each language its state (*reviewed*, *draft*, *from the file*, *missing*) and what the other
  languages have;
- a box for the translation, filled with the current one;
- the model's suggestion, asked for at once when the editor opens (with the screen and the texts around it, so the
  model knows the context). With several servers, **every server that is on answers**, each line named by its model,
  so you can compare them. **Use** puts a suggestion into the box, **Ask the model again** asks once more;
- texts with a number in them (*3 runs*) have one box per **plural form** the language needs (Japanese and Chinese:
  one box; French: one per form French uses);
- when the click hit several texts (a sentence with a link, for instance), a tab for each.

**Save** saves the text for everyone at once, **reviewed** unless you untick *Reviewed* (it stays a draft then).
**Remove saved text** goes back to the file's text, or to English. Every save is in the Audit log as
`translation.save`.

**Putting the texts into the source**

The texts saved here live in the database. To ship them with the next release, someone puts them into the locale files
of the source:

- **Export files** downloads `locales-<code>.zip`: `<code>/common.json` … `<code>/admin.json` and `<code>.json` (the
  dictionary), the files of the source with every saved text merged in. Unzip it over `frontend/src/locales/` and
  commit it with the code. When server messages were saved, the zip also has `server-messages.<code>.json`: they
  belong in `server/src/locales/messages.json` (the language's column), which a developer fills from it.
- **Write into the source** writes the same files there directly. It works only where the API server can see the
  source folder: a development machine started with IDCP's `docker-compose.yml` (it passes `frontend/src/locales` in
  and sets `IDFP_LOCALES_DIR`). Elsewhere it says *"writing into the source needs IDFP_LOCALES_DIR"*: use **Export
  files** instead. The server messages are not written: take them from the zip.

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

---

### Stored secrets: the master key

Passwords, keys and connection strings of data sources and storage backends, and the tokens of notification destinations and account sources, are stored **encrypted** in the database, with one **master key** that lives only in the server's environment (`IDFP_SECRET_KEY`, normally in the `.env` file next to `docker-compose.yml`). Someone with a copy of the database, a backup or an export cannot read them without that key.

- **Nothing changes for people:** forms still show `••••`, and **Reveal** (admins only, recorded in the Audit log) still shows the original text. Connection tests, browsing and runs work as before: secrets are decrypted only in memory, at the moment they are used.
- **See the state** in **Admin → Settings → General → Stored secrets**: *encrypted* (with the key's id) or *not encrypted*.
- **The key:** 32 random bytes, as base64 (as `openssl rand -base64 32` prints) or 64 hex characters. Any other text of at least 16 characters also works (IDCP turns it into a key); a shorter one stops the API at start-up.
- **Switch it on** (a server without a key): create a key, put it in `.env`, and recreate the API:

  ```bash
  openssl rand -base64 32                       # prints a new key
  # .env:  IDFP_SECRET_KEY=<that key>
  docker compose up -d api
  ```

  At start-up every existing secret of data sources and storage, and every token of notification destinations and account sources, is encrypted at once (Audit log: `secrets.encrypt`).
- **Keep the key safe, and apart from the backups.** Losing it means losing the stored secrets: they must then be entered again under Data sources, Storage, and Settings → Notifications / Accounts. A backup stored together with its key protects nothing.
- **Exports and backups with *Include secrets*** carry the secrets **still encrypted**. They can be imported on a server with the **same** key; on a server with another key the import says which secrets must be entered again.
- **Change the key** (e.g. when someone who knew it leaves): put the new key in `IDFP_SECRET_KEY` and the old one in `IDFP_SECRET_KEY_OLD`, then `docker compose up -d api`. At start-up the secrets of data sources and storage, and the tokens of notification destinations and account sources, are re-encrypted with the new key. Then `IDFP_SECRET_KEY_OLD` can go.
- Also recommended for a production server: MongoDB with its own login and TLS, and disk encryption.

### Running several API instances (scheduler failover)

The API can run as **several instances** (containers or machines) behind a load balancer, for more capacity and so that IDCP keeps working when one of them stops. Requests can go to any instance: everything is stored in MongoDB.

The **background work** (cron schedules, *When this dataset gets a new version* triggers, datasets' scheduled checks, restarting lost run drivers, automatic backups and cleanup, stuck-run checks, storage checks) is done by **one instance at a time**, the *scheduler*:

- The instances share a **lease** in MongoDB. The one holding it runs the background work and renews the lease every 10 seconds.
- If that instance stops or hangs, its lease runs out after **30 seconds** and another instance takes over by itself. Admins get a notification (*scheduler.takeover*) and the takeover is logged. An instance that shuts down normally hands the lease over at once.
- Nothing starts twice, even during a takeover: each schedule firing, sensor trigger, backup and cleanup is claimed in the database before it starts, and only one claim can win.
- The **Dashboard** shows under Storage whether the scheduler is running and since when (hover for the instance's name).

To add an instance, start another API container with the **same settings** as the first one: the same `IDFP_MONGO_URI`, `IDFP_JWT_SECRET`, `IDFP_WORKER_TOKEN` and `IDFP_SECRET_KEY`, and put a load balancer (for example nginx) in front of them. See the install guide, *Optional: several API instances*.

### Usage

**What it is for.** Answers questions like: *Who uses the platform most? Which flows fail often? What fills the storage? Which steps are slow, worth optimising, or worth more workers?*

**How to read it.** Choose the period at the top right (last 7, 30, 90 or 365 days). The four figures at the top are for all runs **started** in that period: number of runs, failed runs (and the share), total run time, and the space their files use. Then one panel per table; every table can be searched and sorted (click a column title).

| Panel | One row per | Look for |
|---|---|---|
| **Per flow** | flow | a high **failure rate** (fix or ask its owner); large **space used** (cleanup rules, or fewer intermediate steps) |
| **Per person** | who started the runs (schedules show as `schedule@scheduler`, sensors as `sensor@scheduler`) | who needs help, or a limit (*Settings → Runs & storage → Runs per person*) |
| **Per day** | day | trends: growth, days with many failures (an outage?) |
| **Steps that take the most time** | flow and step (the top 50) | steps with a large **total**: more workers or GPU there, or a faster operator; a high **per item** time: the operator itself is slow |

*Run time* is from a run's start to its end. In the steps table, *total* adds up the time of every item, so steps with many items in parallel show more time than the wall clock: it measures work, not waiting. Space used counts only runs whose files have been measured; runs whose files were cleaned up count as nothing.

---

### Audit log

**What it is for.** Every change and sensitive action is recorded: who, what, on which item, when, with details. Use it to answer *who deleted this flow?*, *who changed this data source?*, *who looked at the production password?*, *when were the settings changed?*

**How to use it.** **Admin → Audit log**: newest first, 25 per page.

- **Search** finds words in the person, the action or the item (`pdf-ocr`, `reset`, `jsmith`).
- **Filters**: **Person**, **Action** (the list shows every action that occurred), **When** (last 24 hours, 7, 30, 90 days).
- **Item**: for a run, flow, operator, dataset or docs page that still exists, click it to open its page.
- **Details**: hover the details column to see everything recorded (e.g. which settings changed, how many items an import had).

Frequent actions:

| Action | Means |
|---|---|
| `flow.create`, `flow.save`, `flow.delete`, `flow.owner`, `flow.editors`, `flow.import` | a flow created, a version published, deleted, handed to another owner, its co-editors changed, imported |
| `package.publish`, `operator.update_in_place`, `operator.yank`, `operator.unyank`, `operator.delete`, `operator.owner`, `operator.description` | operator versions published, updated in place, taken out of use or back into use; an operator deleted, handed over, its description changed; `operator.editors`: its co-editors changed |
| `operator.official`, `operator.unofficial`, `operator.seed_install` | an operator marked or unmarked official; a newer standard version installed |
| `run.start`, `run.pause`, `run.resume`, `run.cancel`, `run.retry_failed`, `run.files_delete` | runs started and controlled; a run's files deleted (by a person or the cleanup) |
| `datasource.create` / `update` / `delete`, `storage.create` / `update` / `delete` | data sources and storage backends changed |
| `datasource.reveal`, `storage.reveal`, `datasource.download` | someone looked at a secret, or downloaded a file from a data source |
| `storage.upload`, `storage.file_delete`, `storage.folder_create`, `datasource.upload` | files uploaded into storage or a file data source; a storage file deleted, a folder created |
| `user.create`, `user.register`, `user.approve`, `user.reject`, `user.update`, `user.password`, `user.password_reset`, `users.import` | accounts: created, asked for, approved, rejected, changed (role, disabled, …), own password changed, password reset by an admin, people imported from PMIS or Mattermost |
| `doc.create`, `doc.update`, `doc.delete`, `asset.delete` | docs pages and exported datasets (`asset.delete`: an exported dataset deleted) |
| `dataset.add`, `dataset.update`, `dataset.delete`, `dataset.checks`, `dataset.freshness`, `impact.notify` | data catalog: a dataset added by hand, its description, owners or tags changed, removed from the catalog; its checks or freshness rule changed; someone notified the people a change touches |
| `dataset.check_now`, `dataset.check_schedule` | someone used **Check now** on a dataset; its scheduled checks were set, changed or turned off |
| `check_rule.create`, `check_rule.update`, `check_rule.official`, `check_rule.delete`, `check_rule.import` | check rules: made, changed (a new version, the description or the co-editors), marked or unmarked official, deleted, imported |
| `settings.update`, `settings.sound` | Admin → Settings saved (details: which groups); the alarm sound uploaded or removed |
| `secrets.encrypt` | stored secrets encrypted or re-encrypted with the master key at start-up |
| `transfer.export`, `transfer.import`, `backup.done`, `cleanup.done` | exports and imports, backups and cleanups |

The audit log cannot be edited or deleted from the app.

---

### Managing runs

On **Runs**, admins see a checkbox column:

1. Tick runs (or the header box for the whole page).
2. **Pause**: running and queued runs stop taking new work; what is running finishes; **Resume** on each run's page continues exactly where it stopped.
3. **Cancel**: the runs end; finished items stay (their results are kept and reused by later runs).

Runs that do not apply are skipped (you cannot pause a finished run). A running run with no finished item for the *Stuck after* time shows an amber **stuck** badge next to its status, and admins get a `run.stuck` notification; the badge goes away by itself when the run moves again. Open it: its graph shows which step waits. Common causes: no Ray workers (Dashboard → Ray workers), a step waiting for a GPU no worker has, a data source that does not answer. Pause or cancel it, fix the cause, and re-run (unchanged results are reused). See also [Runs](/docs/runs) and [Running on Ray](/docs/running-on-ray).

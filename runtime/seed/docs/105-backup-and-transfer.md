# Backup and transfer
<!-- section: admin -->

**Admin → Backup & transfer** puts flows, operators, data sources, storage backends, docs, catalog datasets and check rules into **one file** and reads such a file back: to keep a backup, or to move content from one IDCP server to another (test to production, an old server to a new one).

## Export

1. Pick what to export, on the tabs **Flows**, **Operators**, **Data sources**, **Storage**, **Docs**, **Datasets**, **Check rules** (search, tick, or *all shown*). The tab titles count what you picked.
2. Options:
   - **Versions**: **every version** (default: the full history of each flow and operator, yanked operator versions included and marked) or **only the latest version**.
   - **Working copies** (on by default): also the unpublished working copies of flows and operators.
   - **Include what flows use** (on by default): the operators, data sources and storage backends the chosen flows use come along, so the flows work on the other server. So do the settings of the catalog datasets they read and write (description, owners, tags, freshness rule and **quality checks**: a dataset's checks of severity *error* decide whether runs fail, so they must travel with the flows). The **check rules** that the flows' checks and those datasets' checks name come along too.
   - **Docs languages** (shown when the picked docs pages have translations): the pages always come in English; their translations come only in the languages ticked here (all by default). Untick them all for English only.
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
| `docs/<slug>.yaml` | title, position, group, draft, text, and its translations in the ticked languages |
| `datasets/<id>.yaml` | what people set on a catalog dataset: description, owners, tags, freshness rule, quality checks (only datasets that have something set) |
| `check-rules/<name>.yaml` | a check rule (Data quality → Check rules): kind, description, co-editors, official or not, and **every version** with its definition |

Run history, the versions of exported datasets and stored files are not in it (they are data, not definitions). Of the data catalog only what people set on datasets is in it: which flows use a dataset, its schema and its check results are found again by the runs on the other server. Users and Admin → Settings are not in it either. A docs page's **Group** is in the file too. Files from older exports have none: those pages land in **More**; set their Group there.

## Import

1. Choose the export file.
2. Decide what happens to things that **already exist here**:

| Existing | Choices |
|---|---|
| a flow with the same name | **same history** (the versions both have are identical): only the versions it is missing are added, with their own numbers. **Different history**: the file's latest becomes its **next version** (default), or it is left as it is |
| a working copy (flow or operator) | is **kept** (default) or **replaced** by the imported one |
| a data source, storage backend or docs page with the same name | is **kept** (default) or **replaced** by the imported one. A replaced docs page keeps its translations into languages the file does not hold |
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

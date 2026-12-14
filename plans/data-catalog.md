# Plan: the IDCP data catalog

Status: **built** (decided 2026-12-09; built 2026-12-10): features 0–7. Differences from the plan below:

- **Schemas (2)** are not collected inside the workers: after a published run, the API reads a sample of each table's
  and data asset's rows (up to 1,000 rows of 20 items) with the runtime's helper (`python -m idfp.helper profile`,
  `runtime/idfp/profile.py`), in the background. No worker change; a field missing from the sample can be missed.
- **Quality checks (3)** read *all* rows of the checked steps once, in the API container, when the run's items are
  done (same helper, one pass for all checks of a step). Fine for normal sizes; for very large outputs this should
  move to a Ray task. `unique` keeps at most 5 million distinct values.
- The late event is `dataset.late` (not `freshness.late`); other new events: `check.failed`, `schema.changed`,
  `impact.notice`. Owners/tags edit rights: the dataset's owners and admins (anyone while it has no owner).

## What the data catalog is

The **data catalog** is one place in IDCP where an engineer can **find any data the platform knows, understand it and
trust it**, like a library catalog for data: it does not hold the data, it tells you what exists, what it is, who is
responsible, where it came from, whether it is good and who depends on it.

In IDCP the catalog is:

- **the Datasets list**: every table, folder and data asset that flows read or write (found automatically from runs, or
  added by hand), searchable and filterable;
- **one page per dataset**, answering six questions, one per feature below:

| Question about a dataset | Answered by |
|---|---|
| Where does it come from, where does it go? | 1. Lineage |
| What is inside, and did that change? | 2. Schema |
| Can I trust it? | 3. Quality checks |
| Who is responsible, what is it about? | 4. Owners and tags |
| Is it up to date? | 5. Freshness |
| What breaks if I change it? | 6. Impact |

The information behind these answers (fields, owners, check results, lineage, …) is **metadata**, data about data;
the catalog is where it is collected, kept and shown. Built only on what IDCP itself records: no DataHub or other
external catalog.

## Principles (apply to every feature)

These features are for **skilled data engineers**. **Flow designers who do not care about them must not notice them**:
the IDCP they use stays exactly as it is today.

1. **Nothing required.** No new field must be filled to create, run or publish a flow. Everything works with zero
   input; metadata (lineage, schemas, owners) is collected silently from runs.
2. **Nothing blocks unless someone asked for it.** A run or a publish is only stopped by a quality check that an
   engineer added on purpose. Without checks, flows behave exactly as now.
3. **Out of the designer's way.** New screens live in their own sidebar group, **Data catalog** (Datasets, Lineage).
   The flow editor gets only a **Checks** tab on a step, shown when the catalog is on for that person (see 4); it is
   empty until a check is added.
4. **Shown only to those who want it.**
   - Per person: **Account → Preferences → Show data catalog features**, **off** by default.
   - Platform: **Admin → Settings → General → Data catalog** on/off (off: nothing is shown to anyone; collection may
     continue so it is ready when switched on).
   - Off: the sidebar group, the extra tabs and badges are simply not there.
5. **No noise.** Schema, quality and freshness notifications go only to the data's **owners** and admins, never to
   every designer.
6. **No slowdown, no new failures.** Metadata is collected per step and batched (never per item into MongoDB).
   If collecting fails, the run still succeeds; the problem is only logged.
7. **The one shared touchpoint stays small.** Delete and publish dialogs already say "used by N flows"; impact (6) adds
   at most one line with a link to details.
8. **Test runs don't count.** Working-copy runs do not change lineage, schema history, quality history or freshness.

## Overview

| # | Feature | A designer notices | An engineer (catalog on) gets | Effort |
|---|---|---|---|---|
| 0 | Foundation: datasets, the catalog switch | nothing | the Data catalog group, the dataset page | S |
| 1 | Lineage graph | nothing | Lineage page; Lineage buttons on assets, data sources, flows | M |
| 2 | Schemas and change alerts | nothing (collected silently) | Schema tab, history, change alerts as owner | M |
| 3 | Quality checks | nothing, unless a check exists on their step | Checks tab, results per run, blocking rules | M |
| 4 | Owners and tags | nothing (set automatically) | editing, tag filters, search by tag | S |
| 5 | Freshness | nothing | freshness rules, late alerts as owner | S |
| 6 | Impact before changes | one more line in delete/publish dialogs | the full list, "notify owners" | S |
| 7 | **Docs** | — | — | S |

Order: **0 → 1 → 2 → 3 → 4 → 5 → 6 → 7**. Each is usable on its own; docs are also written per feature as it is
finished (7 collects and completes them). S ≈ a session, M ≈ 1–2.

---

## 0. Foundation: the catalog itself (Datasets list, dataset page, switch)

**Built 2026-12-10**: `services/catalog.js` (`collectFromRun`, `addDataset`), `routes/catalog.js`, collections `datasets` and `dataset_uses`; UI `pages/Datasets.jsx`, `useCatalog()` in `auth.jsx`. Not done: matching one table reached through two data source names (each name is its own dataset for now).

**Datasets** are the places data lives:

| Kind | Identity | Known from |
|---|---|---|
| table / collection / index / topic of a data source | `ds:<datasource>/<target>` | `datasource_read` / `datasource_write` params |
| folder in a storage backend | `st:<backend>/<prefix>` | `list_files`, `publish_files` |
| folder of a file data source | `dsf:<datasource>/<path>` | `datasource_files`, `datasource_upload` |
| data asset | `asset:<name>` | flow `exports`, `asset_items` |

- Collection `datasets` `{_id: urn, kind, name, …, description, owners[], tags[], freshness, first_seen, last_seen}`,
  filled **automatically** at the end of published-version runs from the run lock (`server/src/services/runs.js` →
  `buildLock`), and **by hand** from Storage → Browse / Data sources → Explore ("Add to datasets", shown only with the
  catalog on), so files and tables no flow has touched yet can be found too (UDPT strength: its file catalog).
- A table reached through two data source names is matched by connection + database + table.
- **One dataset page** `/datasets/:urn` holds everything (description, owners/tags, schema, quality, freshness,
  lineage, runs): no page per feature. **Datasets** list (DataTable: search, kind and tag filters).
- **Switches:** setting `catalog_enabled` (Admin → Settings → General) and the person's preference
  `show_catalog` (Account → Preferences); a single `useCatalog()` hook in the UI decides whether anything is shown.
- Collection runs in `finishRun` (services/runs.js) inside a try/catch that only logs.

---

## 1. Lineage graph

**Built 2026-12-10**: edges are the `dataset_uses` documents (`current: false` once a newer flow version stops using one); `GET /lineage?node=&up=&down=&all=`; UI `pages/Lineage.jsx` with Lineage buttons on the dataset page, data assets and flows (data sources: filter the Datasets list by data source).

**Goal.** One picture of where data comes from and goes: datasets → flows → datasets, across flows chained by data assets.

- At the end of each published-version run: upsert edges `{from, to, flow_id, step_id, flow_version, last_run_id,
  last_at, runs}` (aggregated; never per item).
- API `GET /lineage?node=…&up=2&down=2`.
- UI (catalog on): **Lineage** page and "Lineage" buttons on the dataset page, data assets, data sources and flows;
  click a node to recenter; an edge shows flow, step, version and last run, with a link to that run (where IDCP's
  per-item lineage already lets you follow single items — UDPT stopped at whole outputs).
- **Builds on:** `routes/flows.js` (usage, relations, asset readers), run locks, React Flow (already in the editor).
  UDPT reference: `d:\pdh88\UDPT\server\src\services\lineage.js` (`lineageGraph`).

## 2. Schemas and change alerts

**Built 2026-12-10.**

**Goal.** Know each dataset's fields and types, see changes, be warned when one can break flows.

- Runtime (`runtime/idfp/records.py`): readers and `TableWriter` note field → type and empty counts for the first
  ~1000 rows of each item; the step's report carries it; the server merges per dataset (names, types, counts: cheap).
- Distinct schemas stored per dataset (by hash) with first/last seen — no copy per run.
- After a run: compare with the previous schema → added / removed / type changed. Removed or changed type =
  **breaking** → `schema.changed` notification to the dataset's owners and admins only.
- Dataset page → **Schema** tab: fields, history, diff between two.
- UDPT reference: `worker/udpt_worker/qc.py` (`new_profile`, `profile_record`, `merge_profiles`).

## 3. Quality checks

**Built 2026-12-10.**

**Goal.** A run can succeed and still produce bad data — for those who want to guard against it.

- Checks on a step's output (editor → step → **Checks** tab, catalog on) or on a dataset (dataset page):
  `{check, args, severity: warn|error}`.
- Built-in checks:
  - general: `min_rows`, `not_null field`, `unique field`, `in_set field values`, `range field min max`,
    `max_empty field ratio`
  - **compared with the previous published version** (UDPT strength `max_drop_ratio`; a better baseline than "the
    previous run", which can be a test run): `max_drop_ratio`
  - **for training / text data** (UDPT strengths): `text_length min max`, `chat_format`, `max_pii ratio`
- Computed in the same streaming pass as (2); results per run `{check, status, observed}`.
- `severity: error` failing → the step's **data asset version is not published** and the run fails with the reason.
  Sinks are not held back (they write while the run goes): the failure is reported. Flows without checks: unchanged.
- UI: run page → **Checks** panel (shown only when the run had checks); dataset page → pass/fail history;
  `check.failed` notification to owners.
- UDPT reference: `worker/udpt_worker/qc.py` (`evaluate`, the checks), spec `qc: [{check, params, severity}]`.

## 4. Owners and tags

**Built 2026-12-10.**

- `owners[]`, `tags[]` on datasets and data assets. Defaults without typing: a data asset's owner = its producing
  flow's owner; a written table's = the writing flow's owner. Editable on the dataset page (MultiPick).
- The flow/operator owner keeps meaning "may edit"; dataset owners mean "responsible for the data" (notifications).
- Tag filter on Datasets (and Data assets with the catalog on); global search matches tags (UDPT strength: tag facets).

## 5. Freshness

**Built 2026-12-10.**

- On a dataset or data asset: "new data at least every N hours"; suggested from the producing flow's schedule (cron),
  accepted with one click. Nothing is set automatically.
- The maintenance tick (`services/maintenance.js`) checks fresh / late; on change, `freshness.late` to owners and
  admins, with the likely reason when IDCP knows it (last run failed or stuck, schedule off).
- Badge on the dataset page and the Datasets list; filter "late".

## 6. Impact before changes

**Built 2026-12-10.**

- One API combining today's usage (`/usage`, `inUse`) with lineage (1): affected flows (published versions or only
  working copies; flows **pinned** to an older operator version listed as not affected), downstream datasets and data
  assets, their owners.
- In delete dialogs and before publishing a new operator version: **one line** ("…and 2 downstream datasets"), with a
  link to the full list (catalog on) and a "notify owners" button there.

## 7. Docs (after the features are implemented)

**Built 2026-12-10**, merged into existing pages (the user prefers that to new pages): *Runs, history and data → The data catalog* (datasets, owners and tags, schema, dataset checks, freshness, impact, lineage), *Building flows → Quality checks* (every check, YAML), *Administration* (the switch, events, audit actions), *Overview* (the preference).

Written for **two readers**, kept apart so designers are not confronted with catalog features:

- **New docs page "Data catalog"** (for engineers): what it is and how to switch it on (Account → Preferences);
  datasets and the dataset page; lineage; schemas and change alerts; quality checks with every built-in check and
  examples (incl. `max_drop_ratio`, training-data checks) and the blocking rule; owners and tags; freshness; impact.
  Step-by-step "how to" for each, like the Administration guide.
- **Administration** page: the platform switch, who gets which notifications, what collection costs.
- **Overview** page: one short paragraph only ("there is an optional Data catalog for data engineers; switch it on in
  Account → Preferences"), so designers know it exists without having to learn it.
- **Building flows** page: one short note on the optional Checks tab (shown only with the catalog on).
- Update the seed docs (`runtime/seed/docs/*.md`) **and** the live pages admins edited (MongoDB `docs`).
- Translate the new UI texts (locales en/zh/fr, `npm run i18n:check` clean); the docs pages themselves stay English.

---

## Left out on purpose (too complicated or rarely used)

- Glossary, business terms, domains.
- Column-level lineage.
- Data contracts declared by consumer flows.
- Quarantine of single failing items; check gate steps that hold sinks back.
- Dynamic check thresholds via lookups.
- Shadow runs / data diff before publishing; cost estimates of a change.
- Lineage drill-down beyond linking to the run.
- DataHub integration.

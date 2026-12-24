# Search
<!-- section: catalog -->

**Data catalog → Search** looks through everything IDCP knows about your data. Type a few words: the results come as you
type. The page address keeps your words (`/search?q=orders`), so you can send the link to someone.

**What it finds.** Datasets by their name, table or folder path, data source, description, tags, owners (by User ID),
**column names** and **column descriptions**. Tables and folders that a scan found in a data source or storage backend
but that are not datasets yet (see [Found tables](/docs/datasets#found-tables)), by their name, schema, database comment, column names and
column comments. Flows by name, description, step names and the operators they use. Operators by name,
description, category and parameter names. Check rules by name and description. Docs pages by title and text.

**How words match.**

- Every word you type must appear, in any order. Upper and lower case and accents do not matter.
- Names are also split into words: `orders` finds `tb_orders_clean` and `OrdersDaily`, `customer` finds
  `CustomerAccounts`.
- A word can be just its beginning: `invo` finds `invoice`, `lang` finds `language`.
- A small spelling mistake is allowed in words of 4 letters or more: `invoce` finds `invoice`. Exact matches come first.
- Words can match different parts: `orders email` finds the `orders` table because it has a column `customer_email`.
- Any language works, also languages written without spaces.

**The tabs.**

| Tab | What it shows |
|---|---|
| **Datasets** | the datasets found. Each result shows its kind, data source, description, owners, tags, quality (*passed*, *warning*, *failed*), *late* when new data did not come in time, *gone* when the last scan no longer found it, and **matched column** when a column name or description matched. It also names the flows that write and read it. Below them, a second group: **In data sources, not registered yet**, the found tables that match (see [Found tables](/docs/datasets#found-tables)), each with **Add as dataset**. |
| **Contents** | words inside the data: the rows and texts of the datasets whose content is searchable (see *Search inside a dataset* below) |
| **Other** | flows, operators, check rules and docs pages. **All** shows the best 5 of each type; **Show all N** (or a type button at the top) lists only that type, 20 at a time, with **Show more** |

**Filters** (left of the dataset results): **Kind**, **Data source**, **Tag**, **Owner** and **Quality**. Each value
shows how many datasets have it. **Kind** and **Data source** also narrow the found tables; the other filters keep
only datasets, since found tables have no tags, owners or checks. Click a value to keep only those datasets; click it again to drop the filter.
*Clear filters* drops them all. With no words typed, the Datasets tab lists every dataset, so the filters also work as
a browser: for example *Quality: failed* shows every dataset whose checks failed.

**Order of results.** The best matches come first: a whole name before a part of a name, names before descriptions.
Datasets that were written recently come a little higher; datasets with failed checks or late data a little lower.

Good to know:

- Draft docs pages are found by admins only.
- Search does not look inside run history, logs, settings or passwords. It looks inside the data only on the
  **Contents** tab, and only in datasets whose content is searchable.
- A change (a new description, a tag, a new dataset) shows in search within a few seconds.
- If the line *Simple search: …* appears under the tabs, the search node is not available right now. Search still
  works, but more simply: names are not split into words, and results are in name order. Admins see why under
  **Admin → Settings → Search**.

## Search inside a dataset

The owners of a dataset can make its **content** searchable: its rows, and the text of its files. Then anyone allowed
to use its data source can find words inside it, on the dataset's **Search** tab and on the Search page's **Contents** tab.

**What becomes searchable.**

- **Tables** (database tables and collections, and CSV, JSON Lines, Parquet and ORC files): every row. A long text in
  a row (more than about 1,500 characters) is cut into **passages** of about 1,000 characters; each passage links to its
  row.
- **A folder of table files** (for example `part-0000.parquet`, `part-0001.parquet` …, or `.orc` files): the folder is
  **one dataset**, the same as one database table, and every row of every file is searchable. Each result shows the
  file it came from. Add the folder itself (not each file) as a dataset. When a file is added, changed or removed, the
  hourly check indexes only that file. The files may have different columns: each column found becomes searchable.
- **Text files** (`.txt`, `.md`, HTML and similar) and **PDFs that contain text**: passages, with the file and, for a
  PDF, the page. Scanned PDFs (pictures of pages), office files, images and other files are skipped; the Search tab
  says how many were skipped and why.
- **Exported datasets**: their latest version.

**Try it on the examples.** A new installation has two example datasets with content search already on, in cold
storage: `cold/tables/products-parquet` (a product catalogue in 3 Parquet files) and `cold/tables/tickets-orc`
(maintenance tickets in 3 ORC files), 600 rows each. Open one and its **Search** tab, and type `titanium`,
`waterproof kettle`, `overheating` or `firmware`, or search both at once on the Search page's **Contents** tab.

**Turn it on, step by step** (owners, or admins; an engineer when the dataset has no owner):

1. Open the dataset and its **Search** tab.
2. Press **Turn on…**. IDCP looks at a sample and shows an **estimate**: rows or files, the size of the index and the
   time of the first indexing.
3. Check the **columns**. Text and number columns become searchable (type `500` to find order 500); numbers and dates
   can also be filtered by range. Columns tagged
   as personal data (tags `pii`, `personal` or `personal-data`, see [Column descriptions and tags](/docs/datasets#column-descriptions-and-tags)) and columns
   named like passwords or keys are left out. Tick them only if people may find their values.
4. **"Updated at" column** (tables): with it, IDCP later indexes only the rows changed since the last time.
5. **"Deleted" column** (tables): a true/false column that marks a row as deleted (IDCP suggests one named like
   `deleted` or `is_deleted`). Rows where it is true stay in the index but are never found, and **Open row** does not
   show them. To delete a row, set it to true **and** update its "updated at" column: the next indexing then sees the
   change. Rows removed for real (`DELETE`) are dropped by the next full indexing.
6. Press **Turn on**. The first indexing runs in the background on Ray (the **Search index** panel shows it).

**The Search index panel** shows the state (*being indexed*, *ready*, *failed*), when it was last indexed, the
number of documents and the size, the columns, how it is kept current, and the last
**indexing runs** with links to them. **Columns…** changes the choices (the data is indexed again);
**Index again** starts a full indexing now; **Turn off** deletes the index.

**How it stays current.**

- **After a run:** when a flow run writes the dataset, it is indexed again when the run ends.
- **Tables: the indexing schedule.** The owner chooses when a table is indexed again. On the **Search index** panel,
  **Indexing schedule** → **Set schedule**, tick *Index the changed rows on a schedule* and give a cron expression
  (like a flow's schedule, in the time zone of Settings → General). Each time it fires, only the rows changed since the
  last indexing are indexed: rows with a newer "updated at", and rows marked in the "deleted" column are hidden.
  - **The rule:** a schedule needs the **"updated at"** column, the **"deleted"** column and a **key** (primary key).
    Choose the two columns with **Columns…**; until then the panel says what is missing and **Set schedule** is not
    offered.
  - To change a row, update its "updated at" with it. To delete a row, set "deleted" to true and update "updated at".
  - Rows removed from the table for real (`DELETE`), or changed without a newer "updated at", stay as they were until a
    full indexing: press **Index again** when you want one.
  - A column added to or dropped from the table makes the next scheduled indexing a full one.
  - Without a schedule, a table changed outside IDCP is indexed only after runs that write it, or with **Index again**.
    Tables are not compared by the hourly check (no row counts).
- **Folders and exported datasets: every hour.** A cheap check compares the folder's files (names, sizes, tags) or the
  exported dataset's latest version with what was indexed. A folder needs no rule: only the **new and changed files**
  are indexed, and the documents of **removed files** are taken out. (More than 2,000 changed files at once, or a folder
  with more than 50,000 files: everything again.)

A full indexing builds a new index next to the old one; searches use the old one until the new one is complete.

**Search in this dataset** (the box on the Search tab): type words; results come as you type, with the matched words
marked. A word may be just the beginning of a word, and a small spelling mistake is allowed, except in a word with a
digit: numbers and codes (`1500`, `SKU-77777`) must be right. Pick a **Column** to search only there. Each number or date column has a **from – to** filter. A passage
shows its column (or its file and page); **Open row** shows all the values of its row. A file name downloads the file.

**Several datasets at once** (Search page → **Contents**): **All** searches every dataset you may search. To search
only some, type a name in **Pick datasets** and choose them (as many as you like). **Found in** names the datasets
with the most results and how many each has; click one to search only it (**+N more** shows the rest).
**Filters** opens the **Column** choice and the **from – to** ranges of all the picked datasets' columns. A column or
range filter applies only to datasets that have that column; the others are left out, and a note says which and why.

**Dates** in the range filters are typed in your own date format (**Account → Preferences → Date and time format**),
for example `2026.12.10.`; the calendar button next to each box picks a day.

**How words match.** Every word must appear. Text in any script is split into words the same way, also text written
without spaces between words, so there is nothing to choose and data with several languages mixed works as well. A
word can be just its beginning (`invo` finds `invoice` and `invoices`), and a small spelling mistake is allowed in
words of 4 letters or more (`invoce` finds `invoice`). Other forms of a word are found through their common
beginning: `compan` finds `company` and `companies`. A row or passage with all your words, side by side and exact,
comes first.

**The indexing flow.** Indexing runs as the system flow `system-content-index` (its runs appear under **Runs**). You
can open it to see its steps, but nobody can change, run or delete it: the platform runs it and updates it with each
new IDCP version. To change how indexing works, use the settings in **Admin → Settings → Search**.

Good to know:

- People not allowed to use the data source (see [Data sources](/docs/data-sources)) cannot search its content. They
  still find the dataset itself on the Datasets tab.
- Indexing uses few CPUs and runs after other work. Admins set the limits in **Admin → Settings → Search**: how many
  datasets can be searchable, the largest index per dataset (indexing stops with a message when it is reached), how
  many indexings run at once. A message says so when a limit is reached.
- When the search server is not available, content search says *unavailable* (the Datasets and Other tabs keep working).
- **A dataset marked Gone** (the last scan did not find its table or folder) is left out of content search: its Search
  tab says so, and on the **Contents** tab it is listed under *Left out* as *gone*. Its index is kept, and it is not
  indexed again while it is gone. When a scan finds it again, its rows are found again (a schedule or the hourly check
  then brings the index up to date).

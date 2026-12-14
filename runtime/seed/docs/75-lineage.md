# Lineage
<!-- section: catalog -->

**Lineage** answers *where does this data come from, and where does it go?* It draws datasets and flows as boxes
connected by arrows: a dataset → the flows that read it → the datasets those flows write, and so on, also across flows
chained by exported datasets.

Use it when you need to know:

- **where a number comes from**: a report looks wrong; follow it upstream to the tables and files it was made from;
- **what a change breaks**: you want to change or empty a table; follow it downstream to the flows and datasets that
  depend on it (the [impact page](/docs/datasets) then tells you whom to warn);
- **how flows fit together**: which flow feeds which, through tables, folders and exported datasets.

Lineage is part of the data catalog, which is always on: sidebar → **Data catalog → Lineage**.

## Opening it

From the sidebar (**Data catalog → Lineage**), or with the **Lineage** button on:

- a dataset's page (next to its name);
- an exported dataset (its dataset page, next to its name);
- a flow (*Flows*, at the end of its row).

## Using the graph

| To… | Do this |
|---|---|
| choose what to start from | **Start from**: any dataset or flow (type to search) |
| see further or less far | **Flows upstream** / **Flows downstream**: how many flows to follow in each direction (0, 1, 2, 3 or 5; 2 by default) |
| see what a box is | click it: a panel beside the graph shows, for a dataset, its owners, last write, how many flows write and read it, and its quality checks (with **late** when overdue); for a flow, its owner, published version, schedule and last run. Click the background to close it |
| center on another box | double-click it, or click it and **Center here** |
| open a dataset or flow | click its box, then **Open the dataset** / **Open the flow** |
| see which step reads or writes, and its last run | click the arrow; the panel links to the run |
| see what older flow versions used | tick **Include what older flow versions used**: those arrows are dashed |
| move around | drag the background, zoom with the wheel or the + / − buttons; boxes can be dragged |

**Reading it.** Upstream is on the left, downstream on the right; the box you started from has a colored ring. Each box
says what it is: *Flow*, or the dataset's kind (*Table*, *Folder*, *File folder*, *Exported*). Each arrow is labelled
with the **step** that reads or writes. The panel of an arrow shows the flow, the step and whether it reads or writes,
the flow version, the last run that did it (with its time) and how many runs did.

**How far is "2 flows"?** With *Flows downstream* = 2, starting from a table: the flows that read the table, the
datasets they write, the flows that read those, and the datasets they write. Raise it to see a longer chain; lower it
when the graph gets crowded.

## Example

Start from the table `ds:shop-pg/orders` with 2 flows downstream:

```
ds:shop-pg/orders ─read by─▶ daily-orders ─writes─▶ asset:orders-clean ─read by─▶ sales-report ─writes─▶ st:hot/reports/sales
```

Clicking the arrow between `daily-orders` and `asset:orders-clean` shows the step `clean`, *writes*, flow version v4,
and the last run. Double-clicking `sales-report` opens that flow.

## Where lineage comes from

Like datasets, lineage comes only from runs of **published** versions (runs of a working copy are left out), and it is
recorded when such a run finishes. When a new version of a flow stops reading or writing a dataset, the old arrow is
kept as history (dashed, hidden unless you ask for it). Deleted flows are not shown.

Only the steps the catalog recognises draw arrows: `datasource_read` (with a `target`), `datasource_write`,
`list_files`, `publish_files`, `datasource_files`, `datasource_upload`, `asset_items`, and exported steps. Good to
know:

- data your own operators or inline code read or write through `ctx.datasource(...)` does **not** appear;
- a `datasource_read` with only a `query` (no `target`) does not appear;
- a target with a placeholder (`{file}`) appears as one dataset with the placeholder in its name.

A box with no arrows (*Nothing is connected to it yet*) usually means no published run has used it yet, for example
a dataset added by hand.

## Single items

Lineage shows whole datasets. To follow **single items** (one file, one record) through the steps, open the run: its
page shows each item's inputs and outputs. For exported datasets, the **Versions** tab of the dataset page lists the runs that read each
version (see [Datasets](/docs/datasets), *Exported datasets*).

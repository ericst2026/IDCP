# Usage
<!-- section: admin -->

**What it is for.** Answers questions like: *Who uses the platform most? Which flows fail often? What fills the storage? Which steps are slow, worth optimising, or worth more workers?*

**How to read it.** Choose the period at the top right (last 7, 30, 90 or 365 days). The four figures at the top are for all runs **started** in that period: number of runs, failed runs (and the share), total run time, and the space their files use. Then one panel per table; every table can be searched and sorted (click a column title).

| Panel | One row per | Look for |
|---|---|---|
| **Per flow** | flow | a high **failure rate** (fix or ask its owner); large **space used** (cleanup rules, or fewer intermediate steps) |
| **Per person** | who started the runs (schedules show as `schedule@scheduler`, sensors as `sensor@scheduler`) | who needs help, or a limit (*Settings → Runs & storage → Runs per person*) |
| **Per day** | day | trends: growth, days with many failures (an outage?) |
| **Steps that take the most time** | flow and step (the top 50) | steps with a large **total**: more workers or GPU there, or a faster operator; a high **per item** time: the operator itself is slow |

*Run time* is from a run's start to its end. In the steps table, *total* adds up the time of every item, so steps with many items in parallel show more time than the wall clock: it measures work, not waiting. Space used counts only runs whose files have been measured; runs whose files were cleaned up count as nothing.

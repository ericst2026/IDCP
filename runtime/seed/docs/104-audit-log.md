# Audit log
<!-- section: admin -->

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
| `doc.translation`, `doc.translation_delete`, `doc.translate`, `doc.translation_files` | a docs page's translation saved or marked checked, deleted; pages translated by the model; translations written into the source files |
| `dataset.add`, `dataset.update`, `dataset.delete`, `dataset.checks`, `dataset.freshness`, `impact.notify` | data catalog: a dataset added by hand, its description, owners or tags changed, removed from the catalog; its checks or freshness rule changed; someone notified the people a change touches |
| `dataset.check_now`, `dataset.check_schedule` | someone used **Check now** on a dataset; its scheduled checks were set, changed or turned off |
| `check_rule.create`, `check_rule.update`, `check_rule.official`, `check_rule.delete`, `check_rule.import` | check rules: made, changed (a new version, the description or the co-editors), marked or unmarked official, deleted, imported |
| `settings.update`, `settings.sound` | Admin → Settings saved (details: which groups); the alarm sound uploaded or removed |
| `secrets.encrypt` | stored secrets encrypted or re-encrypted with the master key at start-up |
| `transfer.export`, `transfer.import`, `backup.done`, `cleanup.done` | exports and imports, backups and cleanups |

The audit log cannot be edited or deleted from the app.

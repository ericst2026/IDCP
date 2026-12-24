# 审计日志
<!-- translation: source=3d9592e8b3896f14 machine -->

**用途是什么。** 每一个变更和敏感操作都会被记录：谁、做了什么、针对哪个项目、何时、详情。使用它来回答诸如 *谁删除了这个流程？*、*谁更改了这个数据源？*、*谁查看了生产密码？*、*设置何时被更改？* 等问题。

**如何使用。** **管理 → 审计日志**：按最新顺序显示，每页25条。

- **搜索** 可以查找人员、操作或项目中的关键词（`pdf-ocr`、`reset`、`jsmith`）。
- **筛选器**：**人员**、**操作**（列表显示所有发生过的操作）、**时间**（最近24小时、7天、30天、90天）。
- **项目**：对于仍然存在的运行、流程、算子、数据集或文档页面，点击它以打开对应页面。
- **详情**：悬停详情列可以看到所有记录的内容（例如哪些设置被更改、导入了多少项）。

常见操作：

| 操作 | 含义 |
|---|---|
| `flow.create`, `flow.save`, `flow.delete`, `flow.owner`, `flow.editors`, `flow.import` | 创建流程、发布版本、删除流程、将流程交给其他所有者、更改其共同编辑者、导入流程 |
| `package.publish`, `operator.update_in_place`, `operator.yank`, `operator.unyank`, `operator.delete`, `operator.owner`, `operator.description` | 发布算子版本、就地更新算子、将算子移出使用或重新启用；删除算子、将算子交给其他人、更改算子描述；`operator.editors`：更改其共同编辑者 |
| `operator.official`, `operator.unofficial`, `operator.seed_install` | 标记或取消标记算子为官方；安装一个更新的标准版本 |
| `run.start`, `run.pause`, `run.resume`, `run.cancel`, `run.retry_failed`, `run.files_delete` | 启动和控制运行；删除运行的文件（由人员或清理任务删除） |
| `datasource.create` / `update` / `delete`, `storage.create` / `update` / `delete` | 数据源和存储后端发生变化 |
| `datasource.reveal`, `storage.reveal`, `datasource.download` | 某人查看了秘密，或从数据源下载了文件 |
| `storage.upload`, `storage.file_delete`, `storage.folder_create`, `datasource.upload` | 文件上传到存储或文件数据源；删除存储文件、创建文件夹 |
| `user.create`, `user.register`, `user.approve`, `user.reject`, `user.update`, `user.password`, `user.password_reset`, `users.import` | 账户：创建、注册、批准、拒绝、更改（角色、禁用等）、更改自己的密码、管理员重置密码、从PMIS或Mattermost导入人员 |
| `doc.create`, `doc.update`, `doc.delete`, `asset.delete` | 文档页面和导出数据集（`asset.delete`：导出数据集被删除） |
| `doc.translation`, `doc.translation_delete`, `doc.translate`, `doc.translation_files` | 保存文档页面的翻译或标记为已检查、删除翻译；由模型翻译的页面；翻译写入源文件 |
| `dataset.add`, `dataset.update`, `dataset.delete`, `dataset.checks`, `dataset.freshness`, `impact.notify` | 数据目录：手动添加数据集、更改其描述、所有者或标签、从目录中移除数据集；更改其检查或新鲜度规则；通知受影响的人员 |
| `dataset.check_now`, `dataset.check_schedule` | 某人使用 **立即检查** 检查数据集；设置、更改或关闭其计划检查 |
| `check_rule.create`, `check_rule.update`, `check_rule.official`, `check_rule.delete`, `check_rule.import` | 检查规则：创建、更改（新版本、描述或共同编辑者）、标记或取消标记为官方、删除、导入 |
| `settings.update`, `settings.sound` | 管理 → 设置保存（详情：哪些组被更改）；上传或删除警报声音 |
| `secrets.encrypt` | 使用主密钥在启动时加密或重新加密存储的密钥 |
| `transfer.export`, `transfer.import`, `backup.done`, `cleanup.done` | 导出和导入、备份和清理 |

审计日志无法在应用中进行编辑或删除。

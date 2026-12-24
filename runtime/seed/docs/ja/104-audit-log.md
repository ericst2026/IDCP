# 監査ログ
<!-- translation: source=3d9592e8b3896f14 machine -->

**目的。** すべての変更と敏感な操作は記録されます：誰が、何を行ったのか、どの項目に対して、いつ、詳細情報。これを使って *このフローを誰が削除したのか？*、*このデータソースを誰が変更したのか？*、*生産用のパスワードを誰が見ましたか？*、*設定はいつ変更されましたか？* といった質問に答えてください。

**使い方。** **Admin → 監査ログ**：最新のものが先に表示され、1ページあたり25件。

- **検索**は、人物、行動、または項目（`pdf-ocr`、`reset`、`jsmith`）の中の単語を検索します。
- **フィルター**：**人物**、**行動**（リストには発生したすべての行動が表示されます）、**日時**（24時間以内、7日、30日、90日）。
- **項目**：実行、フロー、オペレータ、データセット、ドキュメントページがまだ存在する場合、クリックしてそのページを開きます。
- **詳細**：詳細列をマウスオーバーすると、記録されたすべての情報が表示されます（例：どの設定が変更されたか、インポートで何項目あったかなど）。

頻繁な行動：

| 行動 | 意味 |
|---|---|
| `flow.create`, `flow.save`, `flow.delete`, `flow.owner`, `flow.editors`, `flow.import` | フローが作成され、バージョンが公開され、削除され、他の所有者に渡され、共編集者変更、インポート |
| `package.publish`, `operator.update_in_place`, `operator.yank`, `operator.unyank`, `operator.delete`, `operator.owner`, `operator.description` | オペレータバージョンが公開され、場所で更新され、使用から外されたり戻されたり、オペレータが削除され、所有者が渡され、説明が変更されたり、`operator.editors`：共編集者が変更された |
| `operator.official`, `operator.unofficial`, `operator.seed_install` | オペレータが公式または非公式にマークされ、新しい標準バージョンがインストールされた |
| `run.start`, `run.pause`, `run.resume`, `run.cancel`, `run.retry_failed`, `run.files_delete` | 実行が開始され、制御され、実行のファイルが削除された（人物またはクリーンアップによって） |
| `datasource.create` / `update` / `delete`, `storage.create` / `update` / `delete` | データソースとストレージバックエンドが変更された |
| `datasource.reveal`, `storage.reveal`, `datasource.download` | 有人が秘密を確認した、またはデータソースからファイルをダウンロードした |
| `storage.upload`, `storage.file_delete`, `storage.folder_create`, `datasource.upload` | ファイルがストレージまたはデータソースにアップロードされ、ストレージファイルが削除され、フォルダが作成された |
| `user.create`, `user.register`, `user.approve`, `user.reject`, `user.update`, `user.password`, `user.password_reset`, `users.import` | アカウント：作成、登録依頼、承認、却下、変更（ロール、無効化など）、自身のパスワード変更、管理者によるパスワードリセット、PMISやMattermostからユーザーのインポート |
| `doc.create`, `doc.update`, `doc.delete`, `asset.delete` | ドキュメントページとエクスポートされたデータセット（`asset.delete`：エクスポートされたデータセットが削除された） |
| `doc.translation`, `doc.translation_delete`, `doc.translate`, `doc.translation_files` | ドキュメントページの翻訳が保存され、チェックマークが付けられ、削除された；モデルによってページが翻訳され、翻訳がソースファイルに書き込まれた |
| `dataset.add`, `dataset.update`, `dataset.delete`, `dataset.checks`, `dataset.freshness`, `impact.notify` | データカタログ：手動でデータセットが追加され、説明、所有者、タグが変更され、カタログから削除された；チェックまたは新鮮さルールが変更され、変更が関与する人々に通知された |
| `dataset.check_now`, `dataset.check_schedule` | 有人がデータセットに **Check now** を使用した；スケジュールされたチェックが設定され、変更され、または無効にされた |
| `check_rule.create`, `check_rule.update`, `check_rule.official`, `check_rule.delete`, `check_rule.import` | チェックルール：作成、変更（新しいバージョン、説明、共編集者）、公式または非公式にマーク、削除、インポート |
| `settings.update`, `settings.sound` | Admin → Settings が保存され（詳細：どのグループ）、アラーム音がアップロードまたは削除された |
| `secrets.encrypt` | セキュリティ情報がマスターキーで暗号化または再暗号化された |
| `transfer.export`, `transfer.import`, `backup.done`, `cleanup.done` | エクスポートとインポート、バックアップとクリーンアップ |

アプリからは監査ログを編集または削除することはできません。

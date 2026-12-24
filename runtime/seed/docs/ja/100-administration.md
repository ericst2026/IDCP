# 管理
<!-- translation: source=53425b746c2b4136 machine -->

このページは管理者向けです：管理者が一目で確認できるページと、それらのページの外で行う作業（公式オペレータ、削除、ドキュメント、実行の管理など）についてです。**Admin** グループのサイドバーは管理者のみが見ることができ、このドキュメントの各ページで説明されています。順番も同じです：

| 管理者ページ | そのページの目的 | ドキュメント |
|---|---|---|
| **Users** | アカウント、ロール、サインアップの承認、パスワード | [Users](/docs/users) |
| **Settings** | プラットフォーム設定の9つのタブ：言語と時間、実行とストレージ、通知、アカウント、バックアップ、クリーンアップ、検索、ブランド、翻訳 | [Settings](/docs/settings) |
| **Usage** | プラットフォームの利用者と利用量、どのフローが失敗するか、どのステップが遅いか | [Usage](/docs/usage) |
| **Audit log** | 誰が何をいつ行ったか | [Audit log](/docs/audit-log) |
| **Backup & transfer** | フロー、オペレータ、データソース、ストレージ、ドキュメント、データセット、チェックルールを含む1つのファイル：バックアップ、または別のサーバーへの移動 | [Backup and transfer](/docs/backup-and-transfer) |

プラットフォーム自体の設定（サーバー、Rayクラスターとそのマシン、オフラインインストール）は、IDCPに同梱されているインストールガイド（例：`install/`、`install/ray-cluster.md`など）に記載されています。フローがそのクラスター上でどのように実行されるかは誰でも利用できます：[Running on Ray](/docs/running-on-ray)。

## どのタスクに対応するページ

| あなたが … | へ移動 |
|---|---|
| 他人を許可する、ロールを変更する、パスワードをリセットする | [Users](/docs/users) |
| 言語、時刻のゾーン、日付形式を変更する | [Settings → General](/docs/settings#general) |
| 実行を制限する、実行が書き込む場所を選ぶ、アップロードの制限を設定する | [Settings → Runs & storage](/docs/settings#runs-storage) |
| 何かがうまくいかないときに通知される | **ベル**（内蔵）；**Settings → Notifications** でチャット、Mattermost または PMIS にも通知を受けることもできます |
| 登録をオン／オフにし、人々が PMIS または Mattermost アカウントでサインインできるようにする | [Settings → Accounts](/docs/settings#accounts) |
| 何が失われてもいいようにする | [Settings → Backups](/docs/settings#backups) |
| ストレージスペースを定期的に空にする | [Settings → Cleanup](/docs/settings#cleanup) |
| IDCP に自分のロゴ、名前、テキストを追加する | [Settings → Branding & sign-in](/docs/settings#branding-sign-in) |
| プラットフォームを使用しているユーザーを確認し、使用量を確認する、どのフローが失敗するか、どのステップが遅いかを確認する | [Usage](/docs/usage) |
| 誰が何をしたかを確認する | [Audit log](/docs/audit-log) |
| 実行を停止し、停止している実行を見つける | **Runs**（管理者アクション、下記の *Managing runs* を参照） |
| フロー、オペレータ、データソース、ストレージ、ドキュメントを別のサーバーにコピーする、またはファイルとして保存する | [Backup & transfer](/docs/backup-and-transfer) |

## ベル：IDCPの通知

**何であるか。** あなたの名前の隣にある右上にあるベルアイコン。赤い数字は、最後に開いた後で新たに来た通知の数を示します。設定は必要ありません：常に動作します。

**何が表示されるか。**

| 通知の送信者 | 誰が見るか |
|---|---|
| すべてのユーザー | 自分の**自分の**実行が失敗したり成功したりした場合（自分が開始した実行；スケジュールまたはセンサーによって開始された実行は管理者のみが見る） |
| データセットの所有者 | データセットの失敗した品質チェック、スキーマ変更、遅延データ（データカタログ） |
| インパクトページに名前が記載されているユーザー | **通知を送る**メッセージ |
| 管理者 | **すべての**イベント：どの実行が失敗したり成功したりしたか、停止した実行、ストレージの停止または復旧、アカウントリクエスト、バックアップ（成功または失敗）、クリーンアップ、スケジューラのオーバーテイク |

**どのように使うか。** ベルをクリックすると、リストが開き、最新のものが先に表示されます。時間も表示されます。新しい通知はハイライトされ、リストを開くことで通知が読まれたとみなされます。通知をクリックすると、その通知に関連するページ（実行、ストレージ、ユーザーなど）に移動します。赤い点は重大な問題（失敗した実行、ストレージの停止、失敗したバックアップ、失敗した品質チェック）を示します。オレンジ色は他の問題（例えば、停止した実行）またはアカウントリクエストを示します。緑色は成功を示し、灰色はそれ以外です。

**すべての通知。** ベルは最新の30件のみを表示します。リストの下にある「**すべての通知**」は、すべての履歴を開きます（また `/notifications` にもあります）。メッセージを検索し、イベントまたは時間でフィルタリングし、並べ替え、ページをめくることができます（監査ログと同様です）。

**アラーム音。** 管理者が設定した場合（設定 → 通知）、IDCPは新しい通知が到着するたびにその音を再生します。ブラウザでアラーム音を静かにするには：**アカウント → お気に入り → アラーム音**。ブラウザはページ上でどこかをクリックした後で音を再生します。

**知っておくとよいこと。** 通知は**90日間**保持され（管理者が変更可能）、その後自動的に削除されます。ベルは30秒ごとに新しい通知をチェックします。管理者がMattermostまたはPMISの宛先を追加した場合、通知はそれらにも届きます。

## 実行の管理

**実行**では、管理者がチェックボックス列を表示します：

1. 実行をチェック（またはページ全体のヘッダーボックスをチェック）します。
2. **一時停止**: 実行中およびキューイング中の実行は新しい作業を受け付けなくなり、現在実行中の作業は終了します。**再開**は各実行のページで、停止した場所から正確に続きます。
3. **キャンセル**: 実行が終了します。完了した項目は保持され、後の実行で再利用されます。

適用対象外の実行はスキップされます（終了した実行は一時停止できません）。*Stuck after* 時間経過後に完了項目がない実行中実行には、ステータスの横にアンバーの **ストッキング** バッジが表示され、管理者に `run.stuck` の通知が送信されます。実行が再び動き始めると、バッジは自動的に消えます。開くと、そのグラフはどのステップが待っているかを示します。一般的な原因: Ray ワーカーがない（ダッシュボード → Ray ワーカー）、GPU を待っているステップでワーカーがない、応答しないデータソースです。一時停止またはキャンセルし、原因を修正し、再実行します（変更されていない結果は再利用されます）。詳しくは、[実行](/docs/runs) および [Ray 上での実行](/docs/running-on-ray) を参照してください。

## 公式オペレータ

すべての新しいオペレータは**カスタム**です。オペレータが検証されると、管理者がそのページの**公式としてマーク**をクリックします。それ以降、そのオペレータのバージョンを公開、リコール、またはオペレータを変更するには管理者が必要になります（**公式を解除**はその操作を元に戻します）。標準ライブラリは公式としてインストールされます。これらのアクションはすべて監査ログに記録されます（`operator.official`、`operator.unofficial`）。

## プラットフォームに含まれる内容

リポジトリには**種子**コンテンツが最初の起動時にインストールされています：標準オペレータ（`runtime/seed/operators`）とこれらのドキュメント（`runtime/seed/docs`）。その後、MongoDBがマスターコピーになります：アプリ内で編集し、再起動やアップグレードではあなたの変更が上書きされることはありません。

- 編集されていないドキュメントページは種子に従います：アップグレードにより改善されたテキストが提供されます。管理者が編集した後は、そのページは管理者のページとなり、アップグレードでは変更されません。管理者が削除したページは再インストールされません。
- アップグレードにより提供される新しい標準オペレータバージョンは、オペレータのページに**インストール**ボタンが表示されます。

MongoDBをバックアップしてください：ここにオペレータ、フロー、実行、ユーザー、設定、ドキュメントが保存されています。

## 物品の削除

| 物品 | 削除とは | 拒否される場合 |
|---|---|---|
| フロー | 隠され、名前が解放される；実行と履歴は残る | 他のフローが依存している場合（警告を表示） |
| オペレータ | パレットから隠され、名前が解放される；過去の実行は依然として動作する | フローが使用している場合 |
| オペレータバージョン | **Yank（取り除く）**：新しい実行はこれを拒否し、"latest"のフローはバックアップする（**Un-yank（再利用）**で再度有効化） | いつでも |
| エクスポートされたデータセット（データセットページのbinアイコン） | バージョンとともに隠される；ファイルは実行の場所に残る。所有者、生成フローの所有者および共編集者、または管理者が削除可能 | フローがエクスポート、読み込み、またはその実行を開始している場合 |
| データソース | 削除 | フローが使用している場合 |
| ストレージバックエンド（ストレージページのbinアイコン） | 削除（ファイルはその場所に残る） | それが*デフォルトのワークストレージ*、バックアップ先、フローのワークストレージ、フローのステップが読み書きしている、またはそれが唯一のバックエンドの場合 |
| 実行ファイル | ファイルが削除され、履歴は残る | 実行がまだ書き込みを続ける、またはエクスポートされたデータセットの最新バージョンを作成した場合 |
| ドキュメントページ | 隠される；種子ページは再インストールされない | いつでも |
| ユーザーアカウント | できません：**無効化** | — |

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

監査ログにも翻訳の変更が反映されます（`doc.translation`、`doc.translation_delete`、`doc.translate`、`doc.translation_files`）。検索は翻訳された言語のページ名でも行われます。

**セクションへのリンク。** すべてのページの見出しは、アドレスとしても使用できます：見出しにカーソルを合わせて、その横にある **#** をクリックして取得できます。例えば、`/docs/operators-explained#text_embed-a-vector-per-row`（見出しの単語を小文字にし、スペースを `-` に置き換え）です。見出しの開始部分だけで十分で、`/docs/operators-explained#text_embed` は `text_embed` で始まる最初の見出しを開きます。見出しの長さが変わってもリンクは機能します。ページ内でこのようなリンクを使用し、オペレーターやフローの **Docs ボタン** として使用することもできます。IDCP に同梱されているオペレーターやフローは、`runtime/seed/docs-links.yaml` から自動的にリンクを取得します。ユーザーがリンクを変更したり削除したりした場合は、そのリンクは保持されます。このようなリンクが指している見出しの名前を変更した場合は、リンクも変更してください。

## 複数の API インスタンスを実行する（スケジューラのフェイルオーバー）

API は、ロードバランサーの背後で **複数のインスタンス**（コンテナまたはマシン）として実行され、より多くの容量を確保し、1つのインスタンスが停止した場合でも IDCP が動作し続けるようにします。リクエストはどのインスタンスにも送信可能で、すべてのデータは MongoDB に保存されます。

**バックグラウンド作業**（cron スケジュール、*このデータセットに新しいバージョンが追加されたら* トリガー、データセットのスケジュールされたチェック、失われた実行ドライバーの再起動、自動バックアップとクリーンアップ、停止した実行のチェック、ストレージのチェック）は、**1つのインスタンスのみ**で行われます。これは *スケジューラ* です：

- インスタンスは MongoDB で **レース** を共有しています。レースを保持しているインスタンスがバックグラウンド作業を行い、10秒ごとにレースを更新します。
- そのインスタンスが停止したり、フリーズしたりした場合、レースは **30秒後に期限切れ** になり、他のインスタンスが自動的に引き継ぎます。管理者には通知（*scheduler.takeover*）が送信され、引き継ぎがログに記録されます。正常にシャットダウンするインスタンスは、即座にレースを譲渡します。
- トーケンが発行されるたびに、スケジュールの発火、センサーのトリガー、バックアップとクリーンアップは、データベースで事前に取得され、同時に実行されることはありません。1つの取得のみが成功します。
- **ダッシュボード** は、ストレージの下でスケジューラが稼働しているか、いつから稼働しているかを表示します（マウスオーバーでインスタンス名を確認できます）。

インスタンスを追加するには、最初のインスタンスと同じ設定で別の API コンテナを起動します：同じ `IDFP_MONGO_URI`、`IDFP_JWT_SECRET`、`IDFP_WORKER_TOKEN` と `IDFP_SECRET_KEY` を使用し、それらの前にロードバランサー（例：nginx）を配置します。インストールガイドの *オプション: 複数の API インスタンス* を参照してください。

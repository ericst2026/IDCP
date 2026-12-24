# バックアップと転送
<!-- translation: source=dca271daf99e83f3 machine -->

**Admin → Backup & transfer** puts flows, operators, data sources, storage backends, docs, catalog datasets and check rules into **one file** and reads such a file back: to keep a backup, or to move content from one IDCP server to another (test to production, an old server to a new one).

## Export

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

## インポート

1. エクスポートファイルを選択します。
2. ここで**既に存在する**ものの処理方法を決定します：

| 既存 | 選択肢 |
|---|---|
| 同じ名前のフロー | **同じ履歴**（両方のバージョンが同一）: どちらにもないバージョンは追加され、それぞれの番号が付けられます。**異なる履歴**: ファイルの最新バージョンが**次のバージョン**になります（デフォルト）または変更されません |
| 作業コピー（フローまたはオペレータ） | **保持**（デフォルト）または**インポートされたもので置き換え**られます |
| 同じ名前のデータソース、ストレージバックエンド、ドキュメントページ | **保持**（デフォルト）または**インポートされたもので置き換え**られます |
| カタログのデータセット | ここで設定されたものは保持され、ファイルにないもの（説明、所有者、タグ、新鮮さルール、チェック）は**埋め込まれます**。ここでアクティブなアカウントを持たない所有者は除外されます |
| チェックルール | ここでないバージョンは**追加**され、それぞれの番号が付けられます。ここで存在するが**定義が異なる**ルールは報告され、そのルールの内容はインポートされません（バージョンは変更されません）。新しいルールはインポートする管理者に所属し、公式なマークを保持し、式が再チェックされます |
| オペレータバージョン | 変更されません：**同じコード**はスキップされます。**同じバージョン番号でコードが異なる**場合は報告され、インポートされません（バージョンは変更不可能であり、ここに新しいバージョンとして公開する必要があります） |

3. **プレビュー**はすべての項目とそれに対する処理（*追加*、*新バージョン*、*置き換え*、*埋め込み*、*保持*、*同じ*、*競合*）をリストアップします。まだ何も書き込まれません。
4. **インポート**はストレージ → データソース → オペレータ → チェックルール → フロー → ドキュメント → データセットの順序で適用されます。これにより、フローが使用するものを見つけられます。結果のテーブルは各項目に対する処理内容を示します。

知っておくとよいこと：

- インポートは**何も削除しません**。
- インポートされたフローは**インポートする管理者に所属**し、スケジュールは**初期状態でオフ**になります。インポートされたオペレータは公式またはカスタムの種類を保持します。
- ここに公開できないフロー（たとえば、このサーバーにないデータソースが必要な場合など）は**作業コピー**として追加され、その理由がメモに記載されます。エディタで修正し、公開してください。
- セキュリティ情報（シークレット）を含まないデータソースやストレージは、パスワードやキーが空になります：**データソース** / **ストレージ**の下でそれらを開き、入力し、**テスト**を行います。
- すべてのエクスポートとインポートは**監査ログ**に記録されます。
- バックアップはすべての内容のエクスポートです：すべてのタブで「すべて表示」をチェックし、ファイルを安全な場所に保管する場合は「シークレットを含める」をチェックしてください。**設定 → バックアップ**は定期的にこれを自動で行い、使用されていないデータセットの設定も保持します（手動でのエクスポートでは、使用しているフローとともにのみ保持されます）。

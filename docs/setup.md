# セットアップとデプロイ

## 必要環境

- Node.js 20以上
- npm
- Google Sheetsを使うためのスプレッドシートID
- 候補確認シートへの読み書きにはGoogle Sheets APIとサービスアカウント鍵

## ローカル環境

```bash
npm install
cp .env.example .env.local
```

`.env.local` に次の値を設定します。

| 変数 | 必須 | 用途 |
| --- | --- | --- |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | 必須 | 年別マスタと候補確認・候補履歴のスプレッドシートID |
| `FESTIVAL_YEARS` | 任意 | `fetch-data` が取得する年。例：`2026,2027,2028` |
| `NEXT_PUBLIC_GOOGLE_FORM_EMBED_URL` | 任意 | `/register/` に表示するGoogleフォームの埋め込みURL |
| `NEXT_PUBLIC_CONTACT_X_URL` | 任意 | 関連情報ページの問い合わせ先。未設定時は既定のXプロフィール |
| `GOOGLE_APPLICATION_CREDENTIALS` | 任意 | サービスアカウントJSONのパス。省略時はプロジェクト直下の `credentials.json` |
| `GOOGLE_FORM_RESPONSES_SPREADSHEET_ID` | 任意 | 候補作成時に読み取るフォーム回答先のスプレッドシートID |
| `GOOGLE_FORM_RESPONSES_SHEET_NAME` | 任意 | 回答タブ名。既定は `フォームの回答 1` |
| `GOOGLE_FORM_RESPONSE_FIELD_MAP` | 任意 | フォーム質問名とマスタ列名が異なる場合の対応JSON |

公開サイトのデータ取得だけなら、マスタシートを「リンクを知っている全員：閲覧者」にすればサービスアカウントは不要です。この設定ではシートの内容をリンクを知る人が閲覧できます。公開可能な情報だけを置いてください。

候補調査・マスタ反映・履歴移動にはサービスアカウントを使います。Google CloudでGoogle Sheets APIを有効にして鍵JSONを発行し、`.env.local` で指定した場所か `credentials.json` に保存します。サービスアカウントをマスタスプレッドシートの編集者として共有してください。鍵ファイルはGitに追加しません。

フォーム回答を候補として読む場合は、回答先シートにもサービスアカウントを共有します。「転記済」列の更新を行うため、回答先にも編集者権限が必要です。質問列名がマスタ列名と異なるときは、たとえば次のように対応付けます。

```env
GOOGLE_FORM_RESPONSE_FIELD_MAP='{"投稿祭名":"投稿祭名を入力してください","詳細URL":"告知URL"}'
```

設定後、開発サイトを起動します。

```bash
npm run fetch-data
npm run dev
```

`npm run fetch-data` が `FESTIVAL_YEARS` に指定された各年のシートを読み、`public/data/` にJSONを生成します。詳細は[データ仕様](data-spec.md)を参照してください。

## GitHub Pages

1. このプロジェクトをGitHubリポジトリの `main` ブランチへpushします。
2. リポジトリの **Settings → Pages → Build and deployment** でSourceを **GitHub Actions** にします。
3. **Settings → Secrets and variables → Actions** に次を登録します。

   **Repository secret**

   - `GOOGLE_SHEETS_SPREADSHEET_ID`

   **Repository variables**

   - `FESTIVAL_YEARS`（例：`2026,2027,2028`）
   - `NEXT_PUBLIC_GOOGLE_FORM_EMBED_URL`（フォームを表示する場合）
   - `NEXT_PUBLIC_CONTACT_X_URL`（既定の問い合わせ先を変更する場合）

4. **Actions** タブで `Deploy to GitHub Pages` を実行します。

ワークフローは `main` へのpush、手動実行、毎日03:17 JSTにデータ取得・ビルド・デプロイを行います。GitHub ActionsのスケジュールはUTCの `18:17` で設定されています。

候補シートへ書き込むサービスアカウント鍵はGitHub Pagesのデプロイには使いません。候補操作はローカルCLIで実行してください。

## ローカルで公開データを更新

マスタを更新した後、次の順に実行します。

```bash
npm run fetch-data
npm run build
```

ビルド成果物は `out/` に生成されます。GitHub Pagesへのデプロイは上記GitHub Actionsが担当します。

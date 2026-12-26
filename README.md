# 投稿祭カレンダー

音楽系投稿祭の投稿期間・開催期間を、カード一覧とカレンダーで確認できる静的サイトです。Google Sheetsを情報のマスタとして使い、GitHub Pagesに公開します。

## 主な機能

- 年別の投稿祭データをカードまたはカレンダーで表示
- 投稿祭の種類、対象、終了済み、お気に入りで絞り込み
- 投稿祭名・主催者名で検索し、開催日の早い順・遅い順に並べ替え
- 投稿祭情報の提供フォームと関連情報リンクを掲載

## 投稿祭候補の調査と転記

投稿祭を調査するときは `$festival-research`、採用候補のマスタ反映と候補履歴への移動には `$festival-transfer` を使います。

1. 調査を依頼します。

   ```text
   $festival-research 2027年以降の音楽系投稿祭を調査し、既存情報と照合して候補確認シートへ追記してください。
   ```

2. 候補確認シートで各行を確認し、「判断」を「採用」「保留」「却下」のいずれかにします。調査で追加した候補は「未確認」で登録され、調査だけでマスタへ反映されることはありません。

3. 採用・却下の判断後、マスタ反映と履歴移動をまとめて依頼します。

   ```text
   $festival-transfer 採用候補をマスタへ反映し、反映確認後に却下候補と反映済みの採用候補を候補履歴へ移動してください。
   ```

   スキルはマスタ反映、読み戻し検証、「反映日時」の記録、候補履歴への移動の順で実行します。マスタ反映できなかった採用候補は候補確認に残ります。

詳細な判断条件、直接CLIを使う場合のコマンド、エラー時の扱いは[運用手順](docs/operations.md)を参照してください。

## ローカル起動

```bash
npm install
cp .env.example .env.local
npm run fetch-data
npm run dev
```

`.env.local` の設定、Sheets共有、サービスアカウント、GitHub Pages公開手順は[セットアップ](docs/setup.md)を参照してください。

## ドキュメント

- [セットアップとデプロイ](docs/setup.md)
- [調査・候補確認・マスタ反映・候補履歴への移動](docs/operations.md)
- [Google Sheets、候補シート、日付、JSONの仕様](docs/data-spec.md)
- [サイトの使い方と設定箇所](docs/site-usage.md)

## 開発コマンド

```bash
npm run dev          # ローカル開発
npm run typecheck    # TypeScript型チェック
npm run fetch-data   # Sheetsから年別JSONを生成
npm run build        # 静的サイトをビルド
```

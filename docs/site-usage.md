# サイトの使い方と設定箇所

## ページ

- `/`：投稿祭一覧。カード表示とカレンダー表示を切り替えます。
- `/register/`：投稿祭情報の提供フォーム。`NEXT_PUBLIC_GOOGLE_FORM_EMBED_URL` が必要です。
- `/links/`：関連情報、このサイトについて、問い合わせ先。

## 一覧の操作

カード表示では年を選び、投稿祭名・主催者名で検索できます。開催日の早い順または遅い順に並べ替え、投稿祭の種類、対象、終了済み、お気に入りで絞り込めます。お気に入りは利用者のブラウザ内に保存されます。

カレンダー表示では月ごとに日程を確認できます。投稿期間と開催期間が別の日程のときは両方を表示します。期間が同一のときは重ねて表示しません。

## 関連リンクと問い合わせ先

関連情報ページのリンク一覧は `src/app/links/page.tsx` の `relatedLinks` 配列で編集します。各項目に `name`、`description`、`url` を設定します。

問い合わせ先のXプロフィールは `NEXT_PUBLIC_CONTACT_X_URL` で変更できます。未設定時は既定の `@GAKKI_D_Neb` プロフィールを使います。

## 主な実装箇所

- 一覧ページ：`src/components/FestivalList.tsx`
- カード：`src/components/FestivalCard.tsx`
- カレンダー：`src/components/FestivalCalendar.tsx`
- フィルター：`src/components/FestivalFilters.tsx`
- サイト共通ナビゲーション：`src/components/SiteHeader.tsx`
- SheetsからJSONを生成：`scripts/fetch-festivals.ts`
- 投稿祭データの型：`src/types/festival.ts`

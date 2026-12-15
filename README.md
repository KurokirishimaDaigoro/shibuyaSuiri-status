# 渋谷クロ 開発状況

ゲーム「渋谷クロ」（[KurokirishimaDaigoro/shibuyaSuiri](https://github.com/KurokirishimaDaigoro/shibuyaSuiri)）の自動開発の状況を、日本語でスマホから見るためのページです。

- 表示するもの：あなたの確認が必要なPR、自動開発の状態（稼働中／停止中・今日の実行回数）、作業中のPR（区分・テスト・Codexのレビュー）、最近マージされた変更、TASKS.md、最近の自動処理。
- しくみ：ページを開いたときに、ブラウザが GitHub の公開API（認証なし）から読むだけです。ログイン・Secret・GitHub Actions は使わないので、料金や使用枠には影響しません。
- 制限：認証なしの読み込みは1時間に60回まで（IPアドレスごと）。1回の表示で6〜15回使います。2分以内の再表示はブラウザに保存した結果を使います。
- 別のリポジトリを見る：`?repo=owner/name`。

## 置き場所
GitHub Pages（Settings → Pages → Source を「Deploy from a branch」、ブランチ `main`、フォルダ `/ (root)`）。

## 管理用Issueの状態の形式
ゲームのリポジトリの管理用Issue（ラベル `ai-control`）の本文に、ワークフローが次の形で書きます。

```
<!-- ai-state:v1 {"running":false,"until":null,"stopReason":"...","focus":"...","task":"T-101",
  "today":{"date":"2026-12-15","claude":0,"codex":0,"merge":0},
  "limits":{"claude":5,"codex":5,"rounds":3,"merge":5,"hours":8},"updatedAt":"..."} -->
```

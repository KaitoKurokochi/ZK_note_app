# ZK Note App

高校野球チームの選手情報と、選手ごとのメモ（伝えたこと・様子・課題）を記録するスマホ向けWebアプリ。
画面は GitHub Pages、データは Google スプレッドシート（Apps Script 経由）に保存する。

## 構成

| ファイル | 役割 |
|---|---|
| `index.html` / `style.css` / `app.js` | 画面（GitHub Pages で配信） |
| `gas/Code.gs` | スプレッドシート側 API（Apps Script に貼り付けて使う） |

データ（シート）:
- `players`: id, name, grade, number, position, throws, bats, height, weight, profile, created_at, updated_at
- `notes`: id, player_id, date, type, content, created_at, updated_at

## セットアップ

1. Google スプレッドシートを新規作成（例: `ZK Note DB`）
2. 拡張機能 → Apps Script を開き、`gas/Code.gs` の内容を貼り付けて保存
3. 関数 `setup` を選んで実行（初回は権限の承認が必要）→ 実行ログに **API token** が出る
4. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
   - 実行ユーザー: 自分 / アクセスできるユーザー: 全員
   - 発行された `https://script.google.com/macros/s/…/exec` をコピー
5. アプリを開き ⚙︎（設定）に URL とトークンを入力 → 保存

URL・トークンはリポジトリには含めず、各端末のブラウザ（localStorage）にだけ保存する。
未設定の間は「デモモード」で、その端末だけにデータが保存される。

`Code.gs` を変更したら「デプロイを管理 → 編集 → 新バージョン」で更新する（URL は変わらない）。
トークンを変えたいときは `rotateToken` を実行する。

## ローカル確認

```sh
python3 -m http.server 8000
# http://localhost:8000
```

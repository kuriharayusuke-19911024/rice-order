# 車両・機械の整備台帳 — 導入手順

- 画面：`sharyo.html`（GitHub Pages で公開 → https://kuriharayusuke-19911024.github.io/rice-order/sharyo.html ）
- 保存：Googleスプレッドシート「車両整備台帳」＋ Apps Script（`sharyo_gas.js` の中身を貼る）

## 1. Apps Script を貼る
1. スプレッドシート「車両整備台帳」を開く → 拡張機能 > Apps Script
2. 中身を全部消して、`sharyo_gas.js` を全部貼って保存
3. 関数のプルダウンで `setup` を選んで「実行」→ 権限を許可（詳細 → 安全ではないページに移動 → 許可）
4. シート「車両」に13台、「整備記録」に見出しができれば成功

## 2. ウェブアプリとしてデプロイ
1. デプロイ > 新しいデプロイ > 種類「ウェブアプリ」
2. 次のユーザーとして実行：自分／アクセスできるユーザー：全員
3. URL：https://script.google.com/macros/s/AKfycbwxCxAOVjYxNf8iB6h3mfNyaCnouRLsliWzK4TdaZoMSmZLmrfIUyXAoRpAzJFUdOti/exec （2026-12-10 デプロイ v1。`sharyo.html` の `API_URL` に設定済み）
- スプレッドシート：https://docs.google.com/spreadsheets/d/1hlDZSfT2CdDanSH0Rrk6lT7NgTDilDSgv-iyq9aNNRg/edit （Apps Script「車両整備台帳API」）

## 3. 使う人に送る
- 上の公開URLを送り、スマホの「ホーム画面に追加」で使う
- ほかの人が入れた内容は「最新にする」で出る（アプリを開き直したときも自動で読み直す）

## 注意
- GASのURLを知っている人は読み書きできる（他の業務アプリと同じ方式）
- 保存の仕組みを直したら：デプロイ > デプロイを管理 > 鉛筆 > 新バージョン（新しいデプロイを作るとURLが変わる）

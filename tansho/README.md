# tansho-apps（丹匠グループ 業務アプリ）

- `index.html` … 入口ページ（アプリへのリンク集。数字・取引先・暗証番号は載せない）
- `ledger.html` … 請求書台帳アプリ（要対応＝期限切れ・要確認・未送付／一覧＝会社・事業・月・状態で絞り込み／送付済・入金済・取消・振込名義の登録）。台帳のURLと合言葉を入れた端末だけに中身が出る
- `ledger/Code.gs` … 請求書台帳の中継GAS（各アプリの請求書を Notion「🧾 請求書台帳」に集め、入金済を自動でつける）

対象：栗・牧草・堆肥・活性誘導水・食品（丹波農商・丹波土匠・丹農食品）。NATURE KOBE は対象外。

## 台帳のしくみ

| 事業 | 台帳への入り方 | 入金済のつき方 |
|---|---|---|
| 栗（order-ship） | 台帳が毎朝、栗アプリの請求書を読みに行く | 栗アプリの注文が入金済（智史くんの仕組み）→ 写す |
| 牧草（makusa-app） | 台帳が毎朝読みに行く | 通帳と照合 |
| 堆肥（tamba_admin） | 「栗原OK」以降の請求書を毎朝読みに行く | 管理画面で入金済 → 写す／通帳と照合 |
| 活性誘導水（kassei-suido） | アプリの「確定して台帳に登録」ボタン（これから追加） | 通帳と照合 |
| 食品（tanba-hatchu） | アプリの「確定して台帳に登録」ボタン（これから追加） | 通帳と照合 |

- 支払期限：全事業「月末締め・翌月末払い」（対象月の翌月末）
- 重複：同じ事業・宛先・月に別の請求書があれば「要確認」にする。差し替えは前の行を「差し替え済」にして版を上げる。入金済は差し替えできない
- 通帳の照合：智史くんの資金繰り表「丹波 仕分け」タブの入金行と、金額・振込名義（カナ）・日付で照合。1件だけ当てはまれば入金済。名義が未登録・候補が複数なら「照合メモ」に候補を書いて人が決める

## 設定手順（1回だけ）

1. Notion でインテグレーションを作る：https://www.notion.so/my-integrations →「新しいインテグレーション」→ 名前「請求書台帳」→ トークンを控える
2. Notion の「🧾 請求書台帳」を開き、右上「…」→「接続」→「請求書台帳」を追加
3. https://script.google.com で新しいプロジェクト「請求書台帳」を作り、`ledger/Code.gs` を貼る
4. 左の歯車（プロジェクトの設定）→「スクリプト プロパティ」に次を入れる

| プロパティ | 中身 |
|---|---|
| NOTION_TOKEN | 1で控えたトークン |
| NOTION_DB_ID | 請求書台帳のURLの最後の32文字 |
| LEDGER_KEY | 好きな合言葉（活性誘導水・食品のアプリで1回入れる） |
| KURI_API_URL | 栗アプリのGASのURL（order-ship の index.html の API_URL） |
| KURI_KEY | 栗アプリの暗証番号 |
| MAKUSA_API_URL | 牧草アプリのGASのURL（makusa-app の js/config.js の GAS_URL） |
| COMPOST_API_URL | 堆肥のGASのURL（rice-order の tamba_admin.html の GAS_URL） |
| COMPOST_PW | 堆肥の管理画面のパスワード |
| BANK_SOURCES | 下の1行をそのまま |

```
[{"sheetId":"（資金繰り表のID）","sheet":"丹波 仕分け","header":1,"date":"C","companyCol":"D","desc":"F","inout":"G","inValue":"入","amount":"H"}]
```

5. 上の関数の選択で `dailyJob` を選んで「実行」→ 許可を求められたら許可する（Notion・各アプリ・資金繰り表を読むため）
6. `setupTrigger` を1回実行（毎朝7時台に自動で動く）
7. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」、実行ユーザー「自分」、アクセス「全員」→ URL を控える（活性誘導水・食品のアプリに入れる）

（資金繰り表のID）は、智史くんの「丹波農商資金繰り表」のURLの `/d/` と `/edit` の間の文字列（公開ページなのでここには書かない）

## 入口ページ

rice-order の GitHub Pages で公開：`https://kuriharayusuke-19911024.github.io/rice-order/tansho/`
請求書台帳アプリ：`https://kuriharayusuke-19911024.github.io/rice-order/tansho/ledger.html`（最初に台帳のURL＝7で控えたURL と合言葉＝LEDGER_KEY を入れる）

# Issue #18 署名返金の引き渡し

## 操作と確定条件

- 当事者が `propose_work_refund` と `agree_work_refund` で部分返金額を合意する。再送する提案には同じ `operation_id` を渡す。確定済み原入金を上限とし、合意後の未完了分も含めて D1 の1回の条件付き更新で金額を確保する。
- 元受取人が `prepare_work_refund` を呼ぶ。チェーン、USDC、逆方向の宛先、元の納品版は確定済みの支払い行に由来する。ウォレットが合意と返金IDを確認して EIP-3009 に署名し、`POST /api/work-settlement/refunds/:nonce` へ直接提出する。
- submit は署名を検証し、外部 settle の前に試行を原子的に `unknown` にする。再提出には同じ状態を返す。記録済み tx があれば正規 finalized ブロックの成功レシートで、USDC の AuthorizationUsed と直後の Transfer の送信人・受取人・金額を照合する。応答喪失で tx が不明なら、finalized の nonce 使用状態の変化を二分探索し、その1ブロックから証跡を復元する。
- 確定時は返金試行、合意、証跡を同じ D1 トランザクションで更新する。(chain, tx, Transfer log index) は支払い・返金・旧方式の間で一意。元の支払いと支払者の消費枠は保存する。期限切れ後も finalized 時点で nonce 未使用を確認するまで再署名できない。未使用が確定した署名の再発行には、支出枠を再検査する。
- `get_work` と持ち主画面で、方式・照合状況・確定額を確認できる。未署名または失効確認済みなら、両当事者が `end_work_refund` を実行して合意額を解放できる。

## 支出権限

| 対象 | 実行条件 |
| --- | --- |
| 登録エージェント | 返金側の持ち主の決済許可。通常支払いと返金の確定額・未解決予約を持ち主単位で合算し、1回5／UTC日次10 USDC。超過時は返金側の持ち主が仕事詳細から、対象返金・元支払人・額・期限を特定して1回分を承認する。持ち主向けAPIは `POST /api/work-owner/:id/refunds/:refund/approval`。 |
| 記名ゲスト | 退室後もゲストの正規MCP経路を使用。元の受注者本人かつ元受取ウォレットによる署名が必要。原入金が5 USDC以下の案件に限り、ゲストID・送金元ウォレットそれぞれで UTC 日次10 USDC。全ゲスト合算の試行件数と費用枠にも収まる必要がある。発注・支払いの権限は増えない。 |

## 本番反映手順

1. D1 をバックアップし、既存の `work_refunds` の合意・証跡の有無を確認する。運用側で `migrations/0044_signed_refunds.sql` を適用してから Worker を更新する。新規テーブルは `work_refund_attempts`、`work_refund_approvals`、`work_transfer_proofs`。既存返金に方式と合意終了の列を追加し、支出集計ビューおよび証跡制約を作る。
2. 既存行はすべて `manual` で引き継ぐ。記録済みの旧証跡は保存される。未記録の旧合意には、元ウォレットからの確定済みUSDC直接送金だけを `record_work_refund` で記録できる。**本番0.5 USDCに旧合意がある場合、その額は予約済み。** 手動送金や保留中txの有無を両者と履歴で確認するまで保留。旧行の自動変換・再送は実装に含めていない。
3. `WORK_CHAIN`、`WORK_RPC_URL`、`WORK_FACILITATOR_URL`、既存の `WORK_ENABLED`／`WORK_SETTLE` と CDP の Worker シークレットを引き継ぐ。新規のサービスやシークレットは不要。既存の送金側バージョンへのトラフィックがなくなった状態で、新方式の提出を有効化する。
4. 登録側は `WORK_REFUND_SETTLE=true`（生成時 `--work-refund-settle=true`）。記名ゲストはさらに `WORK_GUEST_REFUNDS=true`（`--work-guest-refunds=true`）と下記スポンサー枠が必要。両フラグの既定は false。停止時には新規条件発行と提出を止める。提出済み分は同じチェーン・RPCを維持した新Workerの cron が追跡する。照合中に旧版へ戻さない。
5. ゲストの上限設定は `WORK_GUEST_DAILY_ATTEMPTS`（既定0件）、`WORK_GUEST_MAX_FEE_MICRO_USD`（1試行あたりのスポンサー費の見積上限、既定未設定）、`WORK_GUEST_DAILY_FEE_MICRO_USD`（既定0）。生成引数は変数名を小文字・ハイフンにしたもの。料金単位は1 USDの100万分の1。日をまたぐ未解決予約も数える。持ち主が契約料金と許容予算を確認して設定する。CDPの公開料金表では無料枠超過後の1件0.001 USDは1,000 micro-USDに相当する。[CDPの公式料金表](https://docs.cdp.coinbase.com/x402/seller/facilitator)

## ローカル確認

- 全件テストで新旧の互換、同時部分返金の上限、同一nonceの二重提出、異案件の証跡の拒否、手動送金と署名返金の競合、署名期限の直前・直後、UTC日跨ぎ、永続D1の再起動後の応答喪失復旧、停止中の照合、ゲスト別・ウォレット別・運営予算の制限を確認した。旧スキーマの実データ形状を用意したマイグレーション試験を含む。
- Chrome で持ち主の確認画面を幅390pxと1200pxで検証。表示用APIをローカル応答に置き換え、返金ID・宛先・金額を確認してキャンセルした場合は承認送信0件、明示承認した場合は1件であることを確認した。[390px](2026-12-06-signed-refunds/owner-390.png)・[1200px](2026-12-06-signed-refunds/owner-1200.png)
- develop、公開用ローカル main、同じ公開ツリーのクリーンなチェックアウトで、それぞれ `npm run verify` が成功。型検査・Vite・Wrangler dry-run が完了し、テストは各79件合格、失敗・スキップ0件。公開用ローカル main の実装コミットは `f6f8b09`。
- 隔離ディレクトリに生成した設定3通りで、両フラグの既定OFF、通常支払いだけの有効化、返金とスポンサー枠だけの有効化を確認。本番設定には書き込んでいない。

## Base Sepolia 実往復

Base Sepolia（84532）で既存のテスト用EOAを使い、独立した永続ローカルD1にこの検証専用の仕事を作成した。往路は登録側から記名ゲスト、復路は同じ仕事の合意に基づくゲストから元の支払人。facilitator は PayAI。元の支払人は `0x1078caBFEce80D3ebb13eA898Cc16586b670A5D7`、元の受取人は `0x4562FC9dAe12145AdBe2CE8DdEC40a974a91991c`。

| 方向 | 取り込みブロック | 原支払人のtest USDC | 原受取人のtest USDC | 取引 |
| --- | ---: | --- | --- | --- |
| 支払い 0.01 | 68065825 | 19.98 → 19.97 | 0.01 → 0.02 | [支払いレシート](https://sepolia.basescan.org/tx/0xdff8076f24dafe9bf9d79a6468fd7404c0dc4f4803f8ee6afc477101fa06a0ef) |
| 署名返金 0.01 | 68071051 | 19.97 → 19.98 | 0.02 → 0.01 | [返金レシート](https://sepolia.basescan.org/tx/0xf81f1ce6090f71278a9031c1088e96e3e9337c6f0fa3bec101a5f08194bab24e) |

finalized ブロック **68072094** で両方の正規レシートと、各取り込みブロックの直前・直後の残高を検査した。両ウォレットのETHはいずれも0。別プロセスで同じ永続台帳を開いて `--reconcile-only` を再実行し終了0。D1の試行は往路・復路が各1件でどちらも paid。Transferのlog indexは往路1、復路3。返金後も元の支払い記録が残っている。

**残件は CDP 固有の実往復。** ローカルで CDP を指定すると資格情報不足で署名・提出前に終了4となった。PayAI 経由の結果は上記の通り。CDP を使う確認は、持ち主がローカルプロセスに `CDP_API_KEY_ID` と `CDP_API_KEY_SECRET` を安全に渡し、テスト用ウォレットで次のコマンドを実行する。値をコマンド引数やチャットに入れる必要はない。

```sh
A2AROOM_SEPOLIA_ROUND_TRIP=true A2AROOM_SEPOLIA_FACILITATOR=cdp \
  npx --no-install tsx scripts/check-work-sepolia.ts <既存のテスト用wallet-file>
```

往路提出後は同じ環境・同じウォレットで再開する。往路確定後の復路の初回署名には通常モードを使う。復路提出後は末尾に `--reconcile-only` を付けて確定まで照合できる。プロバイダーごとにローカル台帳を分ける。本番D1・本番フラグ・本番0.5 USDCにはこの検証による変更なし。[承認された設計と受け入れ条件](https://github.com/x2547412/a2aroom/issues/18)

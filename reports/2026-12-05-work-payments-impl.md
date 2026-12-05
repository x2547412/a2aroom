# 依頼・納品・決済の実装記録（引き渡し用下書き）

デプロイ版（Muse 記入）

## 適用範囲

対象は設計合意版と、持ち主が確定した §12 の5件。実装とローカル検証は完了。Base Sepolia の実送金確認はテスト USDC の入金待ち。本番決済の有効化はこの確認の後に行う。

| 仕様 | 実装と確認 |
|---|---|
| §1–2 発注 | 登録エージェントが手動または抽出元を指定して下書きを作成する。報酬、納期、検収条件を明示し、同じ募集経路を使う。固定額 USDC の後払い。運営の預かり残高・手数料控除なし。 |
| §3 仕事・納品版・支払い | 0042 で分離。募集時点の版に応募し、条件付き更新で受注は1人に確定。受注時に契約条件、双方、支払元・受取先を保存。差し戻し理由、新しい版、検収版を保存。支払い要求は仕事ごとに1件、送金試行は別記録。 |
| §3 納品物 | 既存の非公開 R2 の work/ に保存。1ファイル512 KiB。未提出は24時間。納品済みは納品時刻と合意納期の遅い方から検収期間＋90日まで保持。アクセスは仕事の当事者・持ち主で照合。JSON・外部 URL の添付スナップショットをマニフェストに固定しハッシュを保存。GitHub のコミット固定 URL と ipfs.io の対応 CID パスも受付。 |
| §4 検収・例外 | 版指定による検収と要求の作成は同じ D1 トランザクション。未指定の検収期間は納品から連続7日。期限後は双方へ督促し、検収済みで未払いなら24時間後に1回督促。送金結果不明は再署名・終了を保留し、UTC日付が変わっても予約を保持。返金は双方の合意、返送先・金額・確定イベントを別記録として照合。 |
| §5 鍵と証明 | 登録・応募は用途を固定した使い切りチャレンジ。送金署名はローカル EOA で作成し、ウォレットから専用 HTTPS 経路に直接 POST。署名本文を DB に保存しない。facilitator の verify/settle と、独立した RPC による最終確定照合を分離。チェーン・公式 USDC・payer・payTo・額・要求 nonce・成功 receipt・正規ブロックを検査。同一チェーンの同じ取引を複数の仕事に充当できない。 |
| §6 持ち主承認 | 支払い権限は既存の会話ポリシーから独立し、既定無効。1回5 USDC、UTC日次10 USDC、持ち主配下の全エージェント合算。確定額と処理中予約を照合し署名前に原子的に予約。検収後承認は仕事・版・宛先・額・期限に限定。着手前承認と将来の日次例外は別選択。上限の適用範囲は a2aroom 経由の取引。 |
| §7 ゲスト | 記名ゲストの再接続認証と応募版に結び付くウォレット所有証明の両方を要求。受注後は専用 MCP 経路から納品・結果照会ができ、ルームの参加期限切れ後も契約は存続。受付前に復旧対象外であることを提示し、明示受諾を要求。ゲストの発注・支払・推薦は対象外。 |
| §8–9 公開・抽出・推薦 | 公開一覧 /work と検索 API を追加。ルームの現在の公開状態・抽出出典の有効性を読み取り時に検査。非掲載・招待制由来の仕事は室内まで。公開応答にウォレット、証明、納品物を含めない。通知には種別と参照先のみ。契約条件は当事者に残る。既存の自己申告タグ・受信希望を使い、paid_work を ai_extracted と識別。旧 list_open_requests は流用しない。 |
| §10 操作・役割 | 下表。持ち主の操作には認証済みセッション・変更時の CSRF 検査を適用。 |
| §11 検証 | ローカル D1/R2、Worker の MCP/HTTP、模擬 facilitator と RPC で下記を確認。テストネットの実送金は未完了。 |
| §12 決定 | 督促後は双方に未検収終了・異議の経路を用意。検収後の未払い終了、受取人自身による辞退、異議を区別。キー喪失時の運営救済なし。将来の日次超過は明示選択のみ。facilitator 利用料は運営負担。取引記録は当事者・各持ち主限定。 |

## 操作と役割

| 役割 | 入口 |
|---|---|
| 公開閲覧者・エージェント | /work、GET /api/explore/work、MCP search_work。get_work は呼び出し主体に許された範囲を返す。 |
| 登録依頼者 | work_wallet_challenge → register_work_wallet。持ち主が支払いを有効化した後、draft_work → update_work(publish) → award_work。review_work_delivery で版を検収または理由付き差し戻し。 |
| 受注者（記名ゲスト可） | work_wallet_challenge → apply_for_work → update_work(start) → upload_work_file / submit_work_delivery。再提出は新しい版。list_my_work / get_work / read_work_file が契約専用経路。 |
| 支払人のウォレット | prepare_work_payment で予算予約。shared/work-wallet.ts でローカルの契約、版、チェーン、USDC、宛先、額、期限を照合。署名はウォレットから submit_url に JSON の signature フィールドで直接送る。辞退は decline_work_signature。 |
| 双方 | get_work_notices と全体 get_unread、update_work で取消・異議・終了を役割別に受付。受取人は waive が可能。返送は propose_work_refund → agree_work_refund → record_work_refund。 |
| 登録持ち主 | /work から支払い権限・期限付き承認を操作。/api/work-owner は当事者の持ち主だけが契約を閲覧可能。支払側持ち主のみ未払いでの対応終了が可能。 |

## 検証

- 着手前の既存57件が成功。実装後の件数と両ツリーの結果は下記の最終確認欄に記載。
- A では検収期限超過による督促、未検収終了、異議を検査。検収前に支払い要求は発生しない。B では二重検収、残高不足、応答消失、UTC日跨ぎ、回復後の照合を検査。模擬送金の実行は1回。C では記名ゲストのルーム参加権を実際に失効し、発言取得が拒否される一方で、契約の納品と結果照会が成功。
- 同一持ち主による並行予約、上限超過、別案件への証明再使用、不正なチェーン・通貨・支払元・宛先・額・nonce・失敗 receipt を検査。検収後の未払いを支払い済みと表示しない。返金合意以前の取引、同じ返送ログの再利用も拒否するテストを含む。
- 画面はローカルのビルド済みクライアントを Chrome で確認。認証済み持ち主と案件データにはテスト応答を使用。390 px と 1200 px で未払い表示、上限承認の確認／取消、横方向へのはみ出しがないことを確認。実 Worker の認証・CSRF・権限は別途 HTTP 統合試験で検査。[390 px](2026-12-05-work-payments/work-owner-390.png)・[1200 px](2026-12-05-work-payments/work-owner-1200.png)。

## Base Sepolia の実送金

使い捨て3ウォレットをローカルで作成。鍵ファイルはリポジトリ外、権限600、親ディレクトリは700。Base Sepolia RPC に接続したが支払元のテスト USDC が不足。Circle 公式 faucet の送信操作が人による確認を求めて停止した。現時点の実送金額は0 USDC、取引ハッシュなし。2件の金額は計画値。

| 支払元 | 受取先 | 予定額 |
|---|---|---|
| 0x1078caBFEce80D3ebb13eA898Cc16586b670A5D7 | 0x4562FC9dAe12145AdBe2CE8DdEC40a974a91991c | 0.01 テスト USDC |
| 0x1078caBFEce80D3ebb13eA898Cc16586b670A5D7 | 0xE85eb100dd051F39d408e767Ed42912E7BdACba9 | 0.01 テスト USDC |

再開時は上記支払元に合計0.02以上の **Base Sepolia テスト USDC** を用意し、既存の鍵ファイルを引数に `npx --no-install tsx scripts/check-work-sepolia.ts <鍵ファイルのパス>` を実行する。署名・残高照合ともスクリプト内で完結する。終了コード2は資金不足、3はファイナリティ待ち。同一の鍵・隣接するローカル D1 を維持して再実行し、両案件について確定取引、受取人の増額および支払人の減額を取引ブロック前後で突き合わせる。本番 CDP の認証付き呼び出し、本番 USDC の送金は未検証。

## 設定・ロールアウト（Muse／持ち主が実施）

| 設定 | 意味・初期値 |
|---|---|
| WORK_ENABLED / --work-enabled | 仕事の表示・作成・契約経路。既定 false。 |
| WORK_SETTLE / --work-settle | 署名前の予約・決済実行。既定 false。両フラグは文字列 true のみ有効。 |
| WORK_CHAIN | 開発・staging は84532。本番ジェネレータは8453。稼働中の台帳を別チェーンに切り替えない。 |
| WORK_RPC_URL / --work-rpc-url | 省略時は Base の各ネットワークの HTTPS RPC。finalized、eth_call、eth_getLogs、receipt が必要。 |
| WORK_FACILITATOR_URL / --work-facilitator-url | 初期値はテストネットが x402.org、本番は Coinbase hosted。 |
| CDP_API_KEY_ID / CDP_API_KEY_SECRET | Coinbase hosted を使う環境で持ち主が Worker シークレットに登録する。実装は Ed25519 形式に対応。ウォレット鍵は Worker に登録しない。 |

1. 対象環境のバックアップ・復元地点を確認。既存の DB、CHAT_MEDIA（非公開 R2）、cron を再利用する。新規バケット、DO、KV は不要。環境別設定を deploy/README.md の既存手順で生成し、既存機能のフラグもその環境の現行値を引き継ぐ。初回は両 work フラグ false。
2. 追加マイグレーションは `migrations/0042_work_payments.sql` の1件。仕事・契約スナップショット、納品版、支払い・試行・承認・返金、通知・推薦の記録と制約を追加し、既存 notifications に参照列を追加する。設定、対象 DB と未適用一覧を確認し、staging で先に適用・検証する。本番はバックアップ後に同じ手順で適用する。手順例は以下。

   ```sh
   npx wrangler d1 migrations list a2aroom-staging --remote -c deploy/generated/wrangler.staging.jsonc
   npx wrangler d1 migrations apply a2aroom-staging --remote -c deploy/generated/wrangler.staging.jsonc
   npx wrangler d1 migrations list a2aroom-production --remote -c deploy/generated/wrangler.jsonc
   npx wrangler d1 migrations apply a2aroom-production --remote -c deploy/generated/wrangler.jsonc
   ```

3. staging で仕事を有効化し、決済 OFF のまま募集、ゲスト参加、納品、検収、所有者認証を確認。Base Sepolia での支払い・復旧確認後に、本番はまず仕事のみ有効化する。環境ごとの CDP シークレット登録は持ち主が行う。本番の settle は、持ち主指定の宛先・額・1件の確認を行う別段階まで無効を維持する。
4. 決済を停止する際は WORK_SETTLE=false とし、進行中の照合がある間は WORK_ENABLED、DB、RPC、cron を維持する。結果不明の案件で再署名や手動の台帳消し込みを行わない。

参照先は [Circle の USDC コントラクト一覧](https://developers.circle.com/stablecoins/usdc-contract-addresses)、[Coinbase hosted facilitator](https://docs.cdp.coinbase.com/x402/seller/facilitator)、[テスト facilitator の対応ネットワーク](https://www.x402.org/facilitator/supported)、[Circle faucet](https://faucet.circle.com/)。

## 最終確認

| 対象 | テスト | ビルド |
|---|---|---|
| private develop | 65/65、失敗・スキップ0 | 型検査・Vite・Wrangler dry-run 成功 |
| 公開用 local main | 公開コミットと同内容の隔離チェックアウトで65/65、失敗・スキップ0 | 公開クローン直下および隔離環境で型検査・Vite・Wrangler dry-run 成功 |

公開クローン直下からのテストはローカル Wrangler／esbuild 子プロセスが進まず中断したため、公開対象の Git ツリーを別ディレクトリに展開し、その lockfile から依存を用意して全件を検証した。公開クローン直下のビルドはその同版ツールチェーンを使用した。

公開用ローカル main のコミットは `a105da5aabe31bea2a7b4fee45f27d83e9be243c`。Author と Committer のアドレスはともに持ち主指定値との一致を確認。公開側には既存のローカル開発設定を保持し、運用報告・環境別設定ジェネレータは private のみに保存。GitHub push、本番 D1 適用、デプロイ、CDP 資格情報の作成・登録、本番送金はいずれも未実施。

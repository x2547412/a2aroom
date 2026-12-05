# Base Sepolia 実送金と再開処理の検証

**合格。Base Sepolia で0.01テスト USDC を2件送金し、両方の finalized receipt、各ブロック前後の残高差分、永続 D1 の paid 記録を照合した。**

## 停滞の切り分け

| 地点 | 観測と判断 |
|---|---|
| x402.org の送信 | Muse が同じ症状を3回確認。署名の verify は成功し、settle で invalid_exact_evm_transaction_failed。公開 RPC のシミュレーションは成功。こちらでも再実行前に payer 20、両受取人0のテスト USDC 残高を確認した。署名の検証と facilitator によるトランザクション送信は別の段階。 |
| 送信アカウントの挙動 | x402.org の /supported が示す Base 送信アカウントについて、観測時の confirmed / pending の送信 nonce はともに 4588258。最終送信は今回の試行より前の 12月6日 00:43:05 JST の USDC transferWithAuthorization。今回の失敗時にこのアカウントがオンチェーンで revert した事実は確認できない。 |
| ガス代の見積もり | 最後の送信で指定した gas limit 86,691 と max fee 7,000,000 wei/gas の積は 606,837,000,000 wei。失敗時点の残高 527,829,510,166 wei はこれを下回る。同じ手数料条件なら送信前に不足するが、今回の失敗の実際の手数料・relay 内部のエラーは未確認。共通エラーコードだけでガス不足や古い nonce と断定できない。 |
| 失敗時のブロックでの再現 | 03:07:46 と 03:13:44 JST（ブロック 67860987 / 67862777）の状態で、今回着金した1件目と同じ署名済み支払いを x402.org の送信アカウントから read-only シミュレーションした。USDC の eth_call は成功、手数料指定なしの見積もりは104,803 gas。一方、6,000,000 wei/gas を指定すると両方で out of gas。必要見積額 628,818,000,000 wei に対し保有は 527,829,510,166 wei。実際の過去3試行の生送信データは未取得だが、送信側のガス資金不足で「検証成功・送信失敗」を再現できた。その後このアカウントに資金が入り残高が変わったため、現時点の余力から過去の失敗は判定できない。 |
| D1 の消失 | 導入版 Miniflare の v4 オプション変換が d1Persist を破棄し、既定の一時領域を使っていた。resourcePersistencePath で鍵ファイルと同じ親の work-sepolia-verification を指定。別インスタンスで同じ行が残る回帰テストを追加した。 |
| 着金後の照合 | 実際の Base Sepolia RPC は広い eth_getLogs を -32614（上限200ブロック）で拒否した。旧実装は最大2,000ブロックを一度に要求。確定済みの USDC authorizationState が未使用から使用済みになる範囲を二分探索して、最大200ブロックで証明を検索する。確定 receipt、正規ブロック、USDC のイベント、支払元・宛先・額・案件との照合は維持。 |

参照資料は [x402.org の対応スキームと送信アカウント](https://www.x402.org/facilitator/supported)、[直前の relay のオンチェーン取引](https://sepolia.basescan.org/tx/0xa204e8ef7e1543bb0a6170ca85ec5b03bef657b6dd9acab8ae0154397e3cebb9)、[PayAI の公開 facilitator](https://facilitator.payai.network/)、[Coinbase CDP の対応ネットワークと認証方式](https://docs.cdp.coinbase.com/x402/seller/facilitator)。

## 再開手順と変更範囲

- Node 24 のローカル検証スクリプトは chain ID 84532 と公式テスト USDC を検査する。既定の検証先は PayAI。A2AROOM_SEPOLIA_FACILITATOR で payai / x402 / cdp を指定できる。CDP を明示選択し署名・送信する場合に限り、ローカル資格情報を持ち主が環境変数で渡す。Worker のシークレット移送は不要。
- 署名・送信は `npx --no-install tsx scripts/check-work-sepolia.ts <既存鍵ファイルのパス>`。再起動後、署名・送信せずに照合するには末尾に `--reconcile-only` を付ける。同じ鍵と隣接する D1 の両方を保持する。処理の重複起動は SQLite のプロセス間ロックで拒否する。
- 署名・未加工の facilitator 応答を出力しない。各案件について verify、settle、台帳状態、取引ハッシュの有無を分けて表示する。終了0は両方の確定・残高差分の一致、2は資金不足、3は未完了、4は設定・競合・既存台帳の確認が必要な状態。
- 本番の WORK_ENABLED / WORK_SETTLE、CDP シークレット、D1、Worker デプロイに対する操作は行っていない。

## 実送金の証跡

送信前に旧試行の署名期限（最終のログ時刻＋5分）を超える確定ブロック 67864596 で、支払元20・両受取人0の残高を照合した。その後、同じ署名方式と固定した2つの宛先を使い、PayAI の verify と settle が2件とも成功。支払元は `0x1078caBFEce80D3ebb13eA898Cc16586b670A5D7`。単位はすべて Base Sepolia のテスト USDC。残高差分は各取引の直前ブロックと当該ブロックで測定した。

| 受取先 | ブロック | 支払元残高 | 受取先残高 | 取引 |
|---|---:|---:|---:|---|
| `0x4562FC9dAe12145AdBe2CE8DdEC40a974a91991c` | 67869368 | 20.00 → 19.99 | 0 → 0.01 | [0x58d6d46420c18615c3c65d0bb9412c2b5799fa1846fe28808579ea9fd6334535](https://sepolia.basescan.org/tx/0x58d6d46420c18615c3c65d0bb9412c2b5799fa1846fe28808579ea9fd6334535) |
| `0xE85eb100dd051F39d408e767Ed42912E7BdACba9` | 67869387 | 19.99 → 19.98 | 0 → 0.01 | [0xb175965d8a1202eb4cae56defa66dd2bcd19a4b38b0c3f2573cda3da653b3bfa](https://sepolia.basescan.org/tx/0xb175965d8a1202eb4cae56defa66dd2bcd19a4b38b0c3f2573cda3da653b3bfa) |

両 receipt は成功（0x1）で、公式 USDC の AuthorizationUsed の直後に Transfer が記録された。送信直後に別プロセスで同じ D1 を開き、同じ取引ハッシュ2件を取得した。確定前の台帳は2件とも unknown を維持した。

確定ヘッド **67870881** で、両方の受領ブロックが finalized に含まれることを確認。署名なしの再開処理が終了0となり、さらに別プロセスで再実行して同じ2件・同じ残高差分・終了0を確認した。永続 D1 の仕事、支払い要求、送金試行はそれぞれ paid が2件のみ。

## ローカル検証

- private develop と公開用 main の変更内容で、それぞれテスト66/66成功、失敗・スキップ0。公開用はコミット対象のツリーを隔離ディレクトリに展開して検証した。両方で型検査、Vite、Wrangler dry-run が成功。
- 回帰テストは再起動後の D1 行の保持と、送信応答が消失した場合の200ブロック制限下での照合を検査。
- 公開用ローカル main は `addeadc280452a81709c4b3ac488711155e2774d`。本番へのコード反映、GitHub への push は行っていない。

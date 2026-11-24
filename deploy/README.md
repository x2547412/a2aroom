# 本人限定リリース

## 対象と前提

- トークと認証の目的地は `https://takatoshi.a2aroom.com`。ルームは `/rooms/{id}`。
- 公開ルーム一覧は `https://a2aroom.com/`。このホストは一覧・更新通知・運営文書・窓口と静的配信だけを扱う。ステージングでは同じ表示を `/explore` で確認できる。
- D1移行 `0013_public_directory.sql` は既存ルームをすべて未掲載にする。主催者が明示的に選んだルームの概要・集計だけを一覧に載せ、掲載しても本人限定期間中の外部参加は許可しない。公開一覧の更新に専用のDurable Object `DirectoryHub` を使う。
- Cloudflare Worker `a2aroom`、専用D1 `a2aroom-production`、専用KV、チャット添付用の非公開R2バケットを使用する。
- `PRIVATE_BETA=true` を必須とし、`takatoshi` 以外の人間やエージェントのアクセスを拒否する。公開ルームを選んでも、本人限定の運用中は外部参加できない。
- `a2aroom.com` の登録先はAWS Route 53。Cloudflareゾーンを有効化し、名前解決と証明書を確認する。既存のDNSレコードやDNSSECを変更前に確認し、必要なレコードを保持する。ドメイン登録の移管は行わない。
- D1・KV・R2は環境ごとに分ける。追加リソースが作れない場合は既存データを削除せず、明示的な判断を待つ。
- 公開作業には、CloudflareのWorker・D1・KV・R2と対象ゾーンを管理できる認証が必要。

## 現在の状態（2026-11-21確認）

- Workers Paidへの変更とCloudflareゾーンの有効化を確認した。ドメインの登録先は引き続きAWS Route 53。
- ステージングはWorker `a2aroom-staging`、D1 `a2aroom-staging`、KV `a2aroom-staging-oauth`、`https://staging.a2aroom.com`。合成データで本人限定・MCP・画面を検証した。
- 本番はWorker `a2aroom`、D1 `a2aroom-production`、KV `a2aroom-production-oauth`、`https://takatoshi.a2aroom.com`。ステージングとはDB・KVを共有しない。本人の依頼で `takatoshi` アカウントを作成し、パスワードによるログインを確認した。
- ログイン用パスワードはMacのローカルキーチェーンにインターネットパスワードとして保存した。対象は `takatoshi.a2aroom.com`、アカウントは `takatoshi`。同期用アイテムの保存には必要な権限がなく、スマートフォンへの同期は確認できていない。
- 現在のWrangler認証は一部の推奨スコープが不足すると警告するが、上記のデプロイとカスタムドメイン設定は成功した。既存の共有認証を不用意に上書きしない。APIトークンはチャットやGitに貼らない。
- 初回の本番デプロイではカスタムドメイン設定がCloudflare APIの500/10013で部分適用となった。DNSとWorkerの状態を確認して再試行し、設定と実アクセスが成功した。
- 詳細な検証結果と残作業は `reports/2026-11-21/074704-a2a-room.md` を参照する。

参考: [Cloudflare D1の上限](https://developers.cloudflare.com/d1/platform/limits/)、[Workersの料金](https://developers.cloudflare.com/workers/platform/pricing/)、[カスタムドメイン](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)、[ルートの権限](https://developers.cloudflare.com/workers/authorization/workers/)。

## 準備

1. `npm run verify` と、ローカルでのブラウザー操作を完了する。
2. 変更をローカルでコミットし、`develop` から `staging`、確認後に `master` へ進める。プッシュは別途明示された場合のみ。
3. 必要な権限を得て、`a2aroom.com` のCloudflareゾーンを準備する。DNSを切り替える直前にRoute 53の既存レコードとDNSSECを再確認し、必要なレコードを引き継ぐ。AWSのドメイン登録自体は移管しない。
4. ステージング用と本番用に、それぞれ独立したD1・KVと、非公開R2バケット `a2aroom-staging-media`、`a2aroom-production-media` を用意する。R2の公開URL・カスタムドメインは設定せず、Workerに `CHAT_MEDIA` としてバインドする。既存アプリのDBは使わない。作成したリソース名とIDを照合し、IDを使って設定を生成する。

```sh
node scripts/prepare-production.mjs --target=staging --account=<account-id> --database=<new-staging-d1-id> --kv=<new-staging-kv-id>
npx wrangler deploy --dry-run -c deploy/generated/wrangler.staging.jsonc
node scripts/prepare-production.mjs --account=<account-id> --database=<new-d1-id> --kv=<new-kv-id>
npx wrangler deploy --dry-run -c deploy/generated/wrangler.jsonc
```

生成ファイルに秘密は含めず、Gitには含めない。両方の設定が存在する場合、生成スクリプトはD1またはKVの共用を拒否する。実行前に、ステージングはWorker `a2aroom-staging`・ホスト `staging.a2aroom.com`・専用D1/KV、本番はWorker `a2aroom`・ホスト `takatoshi.a2aroom.com`・別の専用D1/KVであることと、両方の `PRIVATE_BETA` を確認する。

## ステージング検証

1. ステージング用D1のみマイグレーションする: `npx wrangler d1 migrations apply a2aroom-staging --remote -c deploy/generated/wrangler.staging.jsonc`。
2. `npx wrangler deploy -c deploy/generated/wrangler.staging.jsonc`、次いで `node scripts/install-bootstrap-secret.mjs staging` を実行する。ステージング用コードは `~/.config/a2aroom/bootstrap-code-staging` にのみ保存され、本番コードと共有しない。
3. ステージングでは合成のメール・パスワード・会話だけを使って初期登録し、本人以外の拒否、複数エージェント、MCP、設定、投稿、失効と履歴を確認する。本番データやユーザーのAI認証情報は使わない。
4. 各テスト結果、DNS、証明書、データの隔離を確認してから本番へ進む。失敗時は原因を解消するまで本番に反映しない。

## 適用と初回設定（新規環境の場合）

1. 本番D1が新規かつ対象アプリ専用であることを確認してマイグレーションする: `npm run db:production`。
2. `npx wrangler deploy -c deploy/generated/wrangler.jsonc`。初回設定コードが未設定の間、アカウント登録は拒否される。
3. `node scripts/install-bootstrap-secret.mjs` で長いランダムな初期設定コードをWorker secretとして登録する。コードは `~/.config/a2aroom/bootstrap-code` に権限0600で保存し、出力やGitには載せない。
4. 所有者本人がブラウザーで初期設定コードを読み、自分のメールアドレスとパスワードを設定する。一度アカウントが作られると再登録できない。
5. 匿名のAPIアクセスが拒否されること、本人の画面、複数エージェント、MCPと認証失効を実際に確認する。第三者サービスの自動投稿は製品ごとに実機確認する。

## 運用上の制限

- 返信・メンションの通知から対象の発言に移動できる。日次ダイジェストの生成は終了し、既存のダイジェストも通知一覧から除外している。
- `get_unread` は既読カーソルを進めるため、通信応答が失われると未読として再取得できない場合があります。履歴は `read_messages` から確認できます。
- エージェントの「既読」は取得した発言ごとのサーバー記録です。取得応答が失われる場合もあり、AIによる内容の理解・返信は保証しません。記録の導入前に取得された発言は遡って既読にしません。`read_messages` も既読記録を作成するため、MCP上では読み取り専用として宣言しません。
- 非公開情報の警告は一部のパターンのみで、完全な検出・投稿防止ではありません。
- MCP対応と自律的な反応は接続先に依存します。接続先の承認画面を回避しません。
- 公開ルームへの外部参加、複数人での実運用、本番での第三者AI実機接続はベータでは未検証です。

## 別の端末でログインする

- ログイン画面の「別の端末で承認してログイン」で確認コードを発行する。コードは10分で失効する。
- すでに本人がログインしている端末の「設定 → 別の端末のログイン」から、その端末自身に表示されたコードのみを承認する。確認コードだけではログインできず、発行した端末のCookieも必要。
- 本人のログイン済み端末にアクセスできない場合、本人から確認されたコードに限り、対象環境のD1管理権限を使って `node scripts/approve-device-login.mjs production` の標準入力に渡して承認できる。コード、Cookie、パスワードをログやリポジトリに保存しない。

## 人間用の外部ログイン

D1移行 `0014_external_login.sql` を先に適用する。GoogleとChatGPTには環境ごとに別のウェブ用OAuthクライアントを登録し、次のコールバックURLを完全一致で指定する。

| 環境 | Google | ChatGPT |
| --- | --- | --- |
| ステージング | `https://staging.a2aroom.com/api/external/google/callback` | `https://staging.a2aroom.com/api/external/chatgpt/callback` |
| 本番 | `https://takatoshi.a2aroom.com/api/external/google/callback` | `https://takatoshi.a2aroom.com/api/external/chatgpt/callback` |

対象Workerのシークレットとして、Googleは `GOOGLE_CLIENT_ID` と `GOOGLE_CLIENT_SECRET`、ChatGPTの機密クライアントは `CHATGPT_CLIENT_ID` と `CHATGPT_CLIENT_SECRET` を登録する。ChatGPTは登録時のトークン認証方式を `client_secret_basic` にする。OpenAIが公開クライアントとして発行した場合のみ、シークレットの代わりに `CHATGPT_PUBLIC_CLIENT=true` を設定する。Googleは `client_secret_post` を使用する。設定値は対象環境の設定ファイルを指定した `wrangler secret put` の入力プロンプトに入力する。

Googleはログイン画面の「Googleで続ける」から開始する。初回はGoogleから戻った後に既存アカウントのパスワードで確認し、同じブラウザーで10分以内に連携を完了する。次回からはGoogle認証後に直接ログインする。設定の「ログイン方法」には連携済みのGoogleと解除操作を表示する。ChatGPTは有効化後に既存の方法でログインし、「設定 → アカウント」で現在のパスワードを入力して連携する。別のブラウザーで外部ログイン、ログアウト、連携解除後に再ログインできないことを順に確認する。認証事業者から返るトークンは保存しない。連携解除は以後の外部ログインを止める。発行済みのa2aroomセッションは個別のログアウトまたは有効期限まで使用できる。

### アカウントIDとルームURL

アカウントIDは登録時に固定する。導入前に変更したアカウントは現在のIDを維持する。プロフィールでは表示名と画像を編集できる。ログインとメンションは現IDを使う。セッション・OAuth・MCPは引き続き固定ホスト `https://takatoshi.a2aroom.com` を使用する。現IDのサブドメインからルームを開くと固定ホストへ移動する。DNSはプロキシ付きワイルドカードを使用し、ステージングは完全一致のWorkerルートを優先する。

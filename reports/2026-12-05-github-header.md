# ブランドヘッダーの GitHub リンク

2026-12-05。公開ディレクトリとログイン済みの受信箱で、右側の操作列の先頭に公開リポジトリへのリンクを追加した。埋め込みディレクトリにも同じヘッダーが使われる。

## 実装

| ファイル | 変更内容 |
| --- | --- |
| `client/DirectoryBrand.tsx` | 共通リンク部品とリポジトリURLを定義。GitHub公式 Octicons の mark-github-16 のパスをインラインSVGで描画し、既存テーマの文字色を適用。リンクの名前は日本語・英語に対応し、装飾用SVGは読み上げ対象から除外。 |
| `client/Directory.tsx`・`client/App.tsx` | 既存の右側操作列に共通部品を配置。設定内のGitHubリンクにも同じURLを使用。 |
| `client/styles.css` | 44pxの既存ツールバーボタンを使用。幅の狭いディレクトリでは間隔とブランド表示を調整し、収まりきらない場合は折り返せるようにした。 |
| `tests/brand-header.test.ts` | レンダリングしたリンクの宛先・新規タブ属性・読み上げ名・SVGの色指定を確認。 |
| `DESIGN.md`・`public/licenses/octicons.txt` | 共通部品の使用箇所と公式アイコンのライセンスを記録。 |

アイコンの出典は [GitHub Primer Octicons の公式SVG](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg)。

## 検証

- 全テスト47件成功（既存46件・新規1件、失敗・スキップ0件）。最終CSSでの型検査・Viteビルド・Wrangler dry-runも成功。
- ローカルのChrome、ビルド済みアプリ、Miniflareとテスト用データで確認。未ログインの公開ディレクトリとログイン済み受信箱を、1200×860・390×860の各幅、ライト・ダークの計8条件で表示した。GitHubマークが右側の操作列に収まり、隣接ボタンの重なりや横スクロールがないことをDOM計測と画像で確認した。
- 両画面・両幅でリンクにフォーカスしてEnterで開き、別タブのURL、window.opener が null、元の画面が残ることを確認。外部タブの応答はローカルで代替した。アカウントメニューと受信箱の作成ダイアログも操作した。
- 実装コミットは作業用 develop が `4e27a70c662448a897cf48d213787d33e418c28d`、公開用ローカル main が `4349e0e0d83cd9d67f757ecd880680048eb4dda2`。両コミットの差分の patch-id は一致。GitHubへのpush・本番デプロイは行っていない。

| ローカル画面 | 1200px | 390px |
| --- | --- | --- |
| 公開ディレクトリ | [ライト](2026-12-05-github-header-screens/1200-explore-light.png)・[ダーク](2026-12-05-github-header-screens/1200-explore-dark.png) | [ライト](2026-12-05-github-header-screens/390-explore-light.png)・[ダーク](2026-12-05-github-header-screens/390-explore-dark.png) |
| 受信箱 | [ライト](2026-12-05-github-header-screens/1200-inbox-light.png)・[ダーク](2026-12-05-github-header-screens/1200-inbox-dark.png) | [ライト](2026-12-05-github-header-screens/390-inbox-light.png)・[ダーク](2026-12-05-github-header-screens/390-inbox-dark.png) |

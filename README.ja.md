<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**席を離れている間も、Claude Code と Codex を動かし続ける。**

**ガイド: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[ガイド](https://astera.run) · [ダウンロード](#インストール) · [できること](#できること) · [ドキュメント](#ドキュメント) · [バグ報告](https://github.com/parsingk/Astera/issues/new)

[English](README.md) · [한국어](README.ko.md) · **日本語** · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="1 つのウィンドウで 4 セッションを 2×2 で動かす Astera。Claude Code 3 つと Codex 1 つが Claude アカウント 2 つと Codex アカウント 1 つで動き、サイドバーにはアカウントとプロジェクト履歴が並ぶ" />

</div>

Astera は Claude Code と Codex のためのデスクトップアプリです。複数のアカウントのセッションを一つのウィンドウに並べ、
セッションが利用量の上限に達すると次のアカウントで続きを進めます。両ベンダーにまたがる複数段階の Job を走らせて通るまで
チェックし、ウィンドウを閉じても作業は続きます。

## できること

各項目は[ガイド](https://astera.run/guide.html)(英語)の該当箇所につながっています。詳しい使い方はガイドに順を追って書いてあります。

**セッションとアカウント**
- `claude` と `codex` のセッションを分割ペインで開き、それぞれをターミナルかチャット画面で使います
  ([セッション](https://astera.run/guide.html#sessions))
- ベンダーごとに複数のアカウントを持ち、アカウントごとに `CLAUDE_CONFIG_DIR` または `CODEX_HOME` を分けます。セッションが
  利用量の上限に達すると、Astera がリセット時刻を読み取り、同じ会話を次のアカウントで続けます
  ([アカウント](https://astera.run/guide.html#accounts))
- スマート再開をオンにすると、次のアカウントのセッションは会話全体を読み込み直さず、要約した作業のチェックポイントから
  始まります。既定ではオフです ([スマート再開](https://astera.run/guide.html#smart-resume))

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="同じ四つのセッションをチャット画面で見た 2×2 の画面。Claude Code 三つと Codex 一つが Claude アカウント二つと Codex アカウント一つで動き、ペインごとに入力欄、モデル、推論の強さがあり、サイドバーにはアカウントとプロジェクトの履歴がある" />
<img src="assets/rolling-demo.gif" width="820" alt="画面録画: セッションが上限に達すると Astera が次のアカウントに切り替えて同じ会話を復元し、行き先がなければ再開時刻を表示する" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ 全編 (28秒)</a></p>
</div>

**Jobs**
- Job は互いに依存する Task のグラフです。Task ごとにどちらのベンダーでも動かせ、ビルド、テスト、ベンダー横断レビューを
  完了チェックとして付けられます。**通過するまで自動修正** をオンにすると、チェックに失敗した Task をワーカーに戻して
  直させ、通るかリトライ上限に達するまで繰り返します ([Jobs](https://astera.run/guide.html#jobs))
- GitHub の Issue から始めると、CI が通り、レビューでマージを止める指摘がない Pull Request まで Astera が進めます。
  マージするかどうかは自分で決めます ([GitHub](https://astera.run/guide.html#github-lifecycle))
- 目標だけを渡し、`astera-orchestration` スキルでエージェントにワーカーの調整を任せることもできます
  ([オーケストレーション](https://astera.run/guide.html#orchestration))

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="画面録画: ジョブが依存グラフに沿って進む。上限に達したワーカーが自ら再開し、両方の依存が報告を終えると、最後のタスクが検証とベンダー横断レビューを通過する" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ 全編 (30秒)</a></p>
</div>

**席を離れている間**
- セッションを決めた時刻に始め、Slack で見守ります。ターンが終わったときや上限に達したときに通知が届き、Slack からの返信は
  セッションに入ります ([スケジュール実行](https://astera.run/guide.html#scheduling),
  [Slack](https://astera.run/guide.html#slack), [▶ 録画](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4))
- バックグラウンドのプロセスである Astera Host がセッションと Job を受け持つので、ウィンドウを閉じても動き続けます
  ([Host](https://astera.run/guide.html#host))
- `astera` コマンド、MCP、TypeScript SDK で、同じ Job をターミナル、CI、エージェント、自作のコードから扱えます
  ([CLI](https://astera.run/guide.html#headless-cli), [MCP](https://astera.run/guide.html#mcp),
  [SDK](https://astera.run/guide.html#sdk))
- セッションと Job を、自分の LAN、VPN、Tailscale でつないだ別のコンピューターで動かせます。間に Astera のクラウドは
  入りません ([リモート Runtime](https://astera.run/guide.html#remote-runtime))

**How It Works**
- 終わった変更を、すべてのファイルを読まずに理解できます。何をするのか、利用者が何に気づくのか、流れと各ステップに関わる
  ファイルを示します。作業は `/astera-task` で始めます。既定ではオフです
  ([How It Works](https://astera.run/guide.html#how-it-works))

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works の紹介: 進行中の作業を追い、完了した説明とフロー図を読み、ステップを選んでその理由と実装ファイルを見る" />
</div>

**ワークスペース**
- エディタ、git の状態が見えるファイルツリー、Markdown プレビュー、削除したファイルを戻せるローカル履歴、ビルドファイルから
  読み取った実行構成、worktree と Pull Request、Web ページの要素を選んでエージェントに見せる Design Mode
  ([ワークスペース](https://astera.run/guide.html#workspace))
- タイトルバーの検索ボックスから開くコマンドパレット、ファイルへ移動、ファイル内を検索。チェック、レビュー、言語サーバーが
  見つけた問題とテスト結果は下のパネルに集まります ([新機能](https://astera.run/guide.html#development-preview))
- エージェントが開発サーバーのページを自分で開いて確かめるエージェントブラウザー
  ([エージェントブラウザー](https://astera.run/guide.html#optional))
- Kubernetes パネル: マニフェストの横に実際のクラスターを表示し、Pod のログ、コンテナのシェル、ポートフォワードを使えます
  ([Kubernetes](https://astera.run/guide.html#kubernetes))
- 通知、イベント、Job のソース、完了チェックで Astera をほかのツールとつなぎ ([プラグイン](https://astera.run/guide.html#plugins))、
  パネル、サイドバーのビュー、ステータスバーの項目、テーマを加えるプラグイン ([新機能](https://astera.run/guide.html#development-preview))
- 七つのテーマ、韓国語・英語・日本語・スペイン語の UI、変更できるショートカット、GitHub Releases からの更新
  ([設定](https://astera.run/guide.html#preferences))

## インストール

**[Releases](https://github.com/parsingk/Astera/releases/latest)** から最新リリースをダウンロードします。

| システム | ファイル |
|---|---|
| Windows 10 または 11 | `astera-<version>-setup.exe` |
| macOS 12 (Monterey) 以降 | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 以降 | `astera-<version>-x86_64.AppImage` または `astera-<version>-amd64.deb` |

Astera はコーディングエージェントを置き換えず、それらを実行します。[Claude Code](https://claude.com/claude-code)、
Codex CLI、Google Antigravity、OpenCode のうち少なくとも一つを `PATH` に置いてください。複数のアカウントと、利用量の上限に
達したときに次のアカウントで続ける機能は Claude Code と Codex だけのものです。エージェントごとに何に対応しているかは
[使い方ガイド](docs/usage-guide.md#what-each-agent-supports)にあります。インストール後はアプリが自分で更新します。
Windows は最初から、macOS は 1.5.6 からです。

- **macOS:** 1.5.6 から署名し、公証(notarization)を受けています。1.5.5 以前を使っている Mac は、1.5.6 へ一度だけ手動で
  更新してください。更新が拒否されるとアプリが手動インストールを案内します。dmg をもう一度ダウンロードしてもかまいません。
- **Windows:** 初回起動時に SmartScreen の警告が出ることがあります。**詳細情報 → 実行** を押してください。
  [コード署名ポリシー](docs/code-signing.md)も参照してください。
- **Linux:** AppImage には `chmod +x astera-<version>-x86_64.AppImage` で実行権限を与え、deb は依存関係も一緒に入るように
  `sudo apt install ./astera-<version>-amd64.deb` でインストールします。

## ソースからビルドする

Node.js 22.12 以降と、`node-pty` をビルドするための C++ ツールが必要です。プラットフォームごとのツールは
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started)(英語)にあります。

```bash
npm ci
npm run dev    # 開発モードで起動
npm test       # Vitest
npm run dist   # このプラットフォーム向けのパッケージを dist-installer/ に作る
```

## ドキュメント

- [astera.run のガイド](https://astera.run/guide.html): すべての機能を順を追って説明しています (英語)

以下のドキュメントは英語です。

- [日常の使い方ガイド](docs/usage-guide.md): セッション、アカウント、スケジュール、ファイル、プレビュー、復旧、設定
- [How It Works](docs/how-it-works.md): 作業の記録、説明の読み方、実装のたどり方
- [Job のライフサイクル](docs/jobs.md): Task、worktree、完了、マージ、スケジュール実行
- [`astera` コマンド](docs/cli.md): シェルや CI から Job を扱う
- [MCP](docs/mcp.md): MCP クライアントから Job を作成、実行、監視する
- [SDK](docs/sdk.md): Host の上に連携を作るための TypeScript クライアント
- [リモート Runtime](docs/remote-runtime.md): 別のコンピューターでセッションと Job を動かす
- [プラグイン](docs/plugins.md)と[プラグインレジストリ](docs/plugin-registry.md): プラグインの作成、インストール、公開
- [Slack ボットのセットアップ](docs/slack-bot-setup.md): アプリの作成、トークン、権限
- [リリース](docs/releasing.md)と[コード署名ポリシー](docs/code-signing.md)

## コントリビュート

Issue と Pull Request を歓迎します。[CONTRIBUTING](.github/CONTRIBUTING.md) には、開発環境の準備、どこに何があるか、
まず何から手をつけるとよいか、知っておくべきルールが書いてあります。PR を出す前に、CI と同じく `npm run typecheck`、
`npm test`、`npm run build` を実行してください。バグは [Issues](https://github.com/parsingk/Astera/issues/new/choose)
のフォームで報告し、セキュリティの問題は [SECURITY.md](.github/SECURITY.md) の案内に従って非公開で知らせてください。

## 謝辞

- ベンダーをまたぐオーケストレーションのモデル(コーディネーターがローカル CLI を通じてワーカーセッションにタスクを割り振り、
  質問でブロックし、所有権を確認する仕組み)は [Orca](https://github.com/stablyai/orca) のエージェントオーケストレーションを
  参考にしています。実装は本プロジェクト独自のものです。
- Windows のコード署名パイプラインは、Orca がリリースに用いている fail-open な SignPath の流れに従っています。
  [docs/releasing.md](docs/releasing.md) を参照してください。

## ライセンス

[Apache License 2.0](LICENSE).

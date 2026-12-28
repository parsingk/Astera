<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**席を離れている間も、コーディングエージェントを動かし続ける。**

**ガイド: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[ガイド](https://astera.run) · [ダウンロード](#インストール) · [できること](#できること) · [ドキュメント](#ドキュメント) · [バグ報告](https://github.com/parsingk/Astera/issues/new)

[English](README.md) · [한국어](README.ko.md) · **日本語** · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="1 つのウィンドウで 4 セッションを 2×2 で動かす Astera。Claude Code 3 つと Codex 1 つが Claude アカウント 2 つと Codex アカウント 1 つで動き、サイドバーにはアカウントとプロジェクト履歴が並ぶ" />

</div>

## 対応エージェント

<div align="center">
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/claude-code.svg" width="48" height="48" alt="" /><br /><b>Claude Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/codex.svg" width="48" height="48" alt="" /><br /><b>Codex</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/antigravity.svg" width="48" height="48" alt="" /><br /><b>Antigravity</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/opencode.svg" width="48" height="48" alt="" /><br /><b>OpenCode</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/copilot.svg" width="48" height="48" alt="" /><br /><b>GitHub Copilot</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/grok-build.svg" width="48" height="48" alt="" /><br /><b>Grok Build</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/kimi-code.svg" width="48" height="48" alt="" /><br /><b>Kimi Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/qwen-code.svg" width="48" height="48" alt="" /><br /><b>Qwen Code</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/pi.svg" width="48" height="48" alt="" /><br /><b>Pi</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/deepseek-harness.svg" width="48" height="48" alt="" /><br /><b>DeepSeek Harness</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/hermes-agent.svg" width="48" height="48" alt="" /><br /><b>Hermes Agent</b></td>
</tr>
</table>

<sub><a href="docs/usage-guide.md#what-each-agent-supports">各エージェントが対応していること</a></sub>

</div>

Astera はコーディングエージェントのためのデスクトップアプリです。Claude Code、Codex、Google Antigravity、OpenCode を
はじめ、11 種類のエージェントを動かします。複数のセッションを一つのウィンドウに並べ、Claude Code や Codex のセッションが利用量の上限に達すると次の
アカウントで続きを進めます。複数のエージェントにまたがる複数段階の Job を走らせて通るまでチェックし、ウィンドウを閉じても
作業は続きます。別のコンピューターにあるプロジェクトも開けます。

## インストール

**[Releases](https://github.com/parsingk/Astera/releases/latest)** から最新リリースをダウンロードします。

| システム | ファイル |
|---|---|
| Windows 10 または 11 | `astera-<version>-setup.exe` |
| macOS 13 (Ventura) 以降 | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 以降 | `astera-<version>-x86_64.AppImage` または `astera-<version>-amd64.deb` |
| デスクトップのない Linux サーバー | `astera-host_<version>_amd64.deb` または `astera-host-<version>-linux-x64.tar.gz` ([導入方法](docs/remote-runtime.md#install-on-a-server-with-no-desktop)) |

Astera はコーディングエージェントを置き換えず、それらを実行します。[Claude Code](https://claude.com/claude-code)、
Codex CLI、Google Antigravity、GitHub Copilot、Grok Build、Kimi Code、Qwen Code、Pi、DeepSeek Harness、Hermes Agent、OpenCode のうち少なくとも一つを `PATH` に置いてください。
複数のアカウントは OpenCode 以外のすべてのエージェントで使えます。利用量の上限に達したときに次のアカウントで続ける機能は Claude Code と Codex だけのものです。エージェントごとに何に対応しているかは
[使い方ガイド](docs/usage-guide.md#what-each-agent-supports)にあります。インストール後はアプリが自分で更新します。
Windows は最初から、macOS は 1.5.6 からです。

- **macOS:** 1.5.6 から署名し、公証(notarization)を受けています。1.5.5 以前を使っている Mac は、1.5.6 へ一度だけ手動で
  更新してください。更新が拒否されるとアプリが手動インストールを案内します。dmg をもう一度ダウンロードしてもかまいません。
- **Windows:** 初回起動時に SmartScreen の警告が出ることがあります。**詳細情報 → 実行** を押してください。
  [コード署名ポリシー](docs/code-signing.md)も参照してください。
- **Linux:** AppImage には `chmod +x astera-<version>-x86_64.AppImage` で実行権限を与え、deb は依存関係も一緒に入るように
  `sudo apt install ./astera-<version>-amd64.deb` でインストールします。

## できること

それぞれの名前は、その機能を順を追って説明したページにつながっています。多くは[ガイド](https://astera.run/guide.html)(英語)にあります。

### セッションとアカウント

| | |
|---|---|
| [ターミナルかチャット](https://astera.run/guide.html#sessions) | セッションを分割ペインで開き、それぞれをエージェント自身のターミナル画面かチャット画面で使います |
| [複数のアカウント](https://astera.run/guide.html#accounts) | OpenCode 以外のすべてのエージェントは複数のアカウントを持ち、アカウントごとにフォルダ（`CLAUDE_CONFIG_DIR`、`CODEX_HOME`）を分けます。Claude Code または Codex のセッションが利用量の上限に達すると、Astera がリセット時刻を読み取り、同じ会話を次のアカウントで続けます |
| [スマート再開](https://astera.run/guide.html#smart-resume) | 次のアカウントのセッションが、会話全体を読み込み直さず、要約した作業のチェックポイントから始まります。既定ではオフです |
| [ほかのエージェント](docs/usage-guide.md#use-the-other-agents) | Antigravity、Copilot、Grok Build、Kimi Code、Qwen Code、Pi、DeepSeek Harness、Hermes Agent、OpenCode のセッションも同じように開き、サインインはそれぞれのものを使います。過去の会話は履歴に並びます。どのエージェントがインストール済みで使える状態かは[エージェント一覧](docs/usage-guide.md#check-your-agents-in-the-agent-list)で確かめられます |
| [モデルプロファイル](docs/usage-guide.md#start-opencode-on-a-model-profile) | OpenCode を Ollama のモデルで始めます |
| [MCP & Skills](https://astera.run/guide.html#mcp-skills) | MCP サーバーとスキルを一度設定すれば、複数のアカウントで共有できます |
| [エージェントプロファイル](https://astera.run/guide.html#agent-profiles) | 作業のやり方に名前を付けておきます。順に切り替えて使うアカウント、外しておく共有 MCP サーバー、権限の確認方法をまとめます |

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="同じ四つのセッションをチャット画面で見た 2×2 の画面。Claude Code 三つと Codex 一つが Claude アカウント二つと Codex アカウント一つで動き、ペインごとに入力欄、モデル、推論の強さがあり、サイドバーにはアカウントとプロジェクトの履歴がある" />
<img src="assets/rolling-demo.gif" width="820" alt="画面録画: セッションが上限に達すると Astera が次のアカウントに切り替えて同じ会話を復元し、行き先がなければ再開時刻を表示する" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ 全編 (28秒)</a></p>
</div>

### Jobs

| | |
|---|---|
| [Jobs](https://astera.run/guide.html#jobs) | Job は互いに依存する Task のグラフです。Task は Claude Code か Codex で動かし、ビルド、テスト、ベンダー横断レビューを完了チェックとして付けられます。**通過するまで自動修正** をオンにすると、チェックに失敗した Task をワーカーに戻して直させ、通るかリトライ上限に達するまで繰り返します |
| [Issue から Pull Request まで](https://astera.run/guide.html#github-lifecycle) | GitHub の Issue から Job を始めると、CI が通り、レビューでマージを止める指摘がない Pull Request まで Astera が進めます。マージするかどうかは自分で決めます |
| [オーケストレーション](https://astera.run/guide.html#orchestration) | 目標だけを渡し、`astera-orchestration` スキルでエージェントにワーカーの調整を任せます |
| [レビュアーとほかのエージェント](https://astera.run/guide.html#reviewers) | どのエージェントがレビューするかをアプリ全体で一つ選び、OpenCode のように自分で登録したエージェントに Task を任せられます ([外部ワーカー](https://astera.run/guide.html#acp-workers)) |
| [複数のコンピューター](docs/remote-runtime.md#use-it-from-the-astera-app) | 一つの Job の Task を、このコンピューターとペアリングしたコンピューターで分担します。結果はブランチとして戻り、一台との接続が切れてもほかのコンピューターの Task は続きます |
| [プラグインによるチェック](https://astera.run/guide.html#completion-plugins) | プラグインが Task の変更を自分で決めたルールでチェックし、見つけたことを報告します |

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="画面録画: ジョブが依存グラフに沿って進む。上限に達したワーカーが自ら再開し、両方の依存が報告を終えると、最後のタスクが検証とベンダー横断レビューを通過する" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ 全編 (30秒)</a></p>
</div>

### 席を離れている間

| | |
|---|---|
| [スケジュール実行](https://astera.run/guide.html#scheduling) | セッションをスケジュールどおりに動かします。間隔で決めるか、毎日、毎週、毎月のルールで決めます ([▶ 録画](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4)) |
| [Slack](https://astera.run/guide.html#slack) | ターンが終わったとき、上限に達したとき、入力が必要なときに通知が届き、Slack からの返信はセッションに入ります |
| [Host](https://astera.run/guide.html#host) | バックグラウンドのプロセスがセッションと Job を受け持つので、ウィンドウを閉じても動き続けます |
| [CLI](https://astera.run/guide.html#headless-cli)、[MCP](https://astera.run/guide.html#mcp)、[SDK](https://astera.run/guide.html#sdk) | `astera` コマンド、MCP、TypeScript SDK で、同じ Job をターミナル、CI、エージェント、自作のコードから扱えます |
| [リモート Runtime](https://astera.run/guide.html#remote-runtime) | SSH や自分の LAN、VPN、Tailscale でつないだ別のコンピューターのプロジェクトを開けます。ファイル、Git、ターミナル、実行、プレビュー、セッション、Job はすべてそのコンピューターで動きます。間に Astera のクラウドは入りません |

### ワークスペース

| | |
|---|---|
| [エディタとファイル](https://astera.run/guide.html#workspace) | エディタ、git の状態が見えるファイルツリー、Markdown プレビュー、削除したファイルを戻せるローカル履歴、ビルドファイルから読み取った実行構成、worktree と Pull Request、Web ページの要素を選んでエージェントに見せる Design Mode |
| [Git](https://astera.run/guide.html#git) | エージェントが作業しているリポジトリをすぐ横で見られます。コミットグラフ、ファイル・hunk・行単位のステージング、ブランチとタグ、マージとリベース、スタッシュ、blame、Git-flow があり、エージェントの編集やコミットにパネルが追従します |
| [検索、問題、テスト](https://astera.run/guide.html#workspace-search) | タイトルバーの検索ボックスから開くコマンドパレット、ファイルへ移動、ファイル内を検索。チェック、レビュー、言語サーバーが見つけた問題とテスト結果は下のパネルに集まります ([新機能](https://astera.run/guide.html#development-preview)) |
| [エージェントブラウザー](https://astera.run/guide.html#optional)と[エージェントアプリ作業スペース](https://astera.run/guide.html#agent-app) | エージェントが開発サーバーのページを開いたり、デスクトップアプリを人の目に入らない場所で動かしたりして、自分で確かめます |
| [Kubernetes](https://astera.run/guide.html#kubernetes) | マニフェストの横に実際のクラスターを表示し、Pod のログ、コンテナのシェル、ポートフォワードを使えます |
| [プラグイン](https://astera.run/guide.html#plugins) | 通知、イベント、Job のソース、完了チェックで Astera をほかのツールとつなぎ、エージェント、パネル、タブ、サイドバーのビュー、ステータスバーの項目、テーマを加えます |
| [Creative Hub](https://astera.run/guide.html#creative-hub) | エージェントが使うクリエイティブ系プラットフォームのアカウントを、Claude Code や Codex のアカウントとは別に持ちます。最初の対応先は Higgsfield です |
| [Security & Access](https://astera.run/guide.html#security-access) | エージェントのツール呼び出しが何をしたかの記録、セッションの作業をそのフォルダーの中にとどめる [Sandbox](https://astera.run/guide.html#sandbox)、確認が必要なことを知らせる [Findings](https://astera.run/guide.html#findings)。記録と Sandbox は既定ではオフです |
| [設定](https://astera.run/guide.html#preferences) | 七つのテーマ、韓国語・英語・日本語・スペイン語の UI、変更できるショートカット、GitHub Releases からの更新 |

### How It Works

終わった変更を、すべてのファイルを読まずに理解できます。何をするのか、利用者が何に気づくのか、流れと各ステップに関わる
ファイルを示します。作業は `/astera-task` で始めます。既定ではオフです
([How It Works](https://astera.run/guide.html#how-it-works))。

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works の紹介: 進行中の作業を追い、完了した説明とフロー図を読み、ステップを選んでその理由と実装ファイルを見る" />
</div>

## ドキュメント

- [astera.run のガイド](https://astera.run/guide.html): すべての機能を順を追って説明しています (英語)

以下のドキュメントは英語です。

**Astera を使う**
- [日常の使い方ガイド](docs/usage-guide.md): セッション、アカウント、ほかのエージェントと各エージェントが対応していること、
  スケジュール、ファイル、プレビュー、復旧、設定
- [How It Works](docs/how-it-works.md): 作業の記録、説明の読み方、実装のたどり方
- [Job のライフサイクル](docs/jobs.md): Task、worktree、完了、マージ、スケジュール実行
- [リモート Runtime](docs/remote-runtime.md): 別のコンピューターのプロジェクトを開き、セッションと Job を動かす
- [Slack ボットのセットアップ](docs/slack-bot-setup.md): アプリの作成、トークン、権限

**自動化する**
- [`astera` コマンド](docs/cli.md): シェルや CI から Job を扱う
- [MCP](docs/mcp.md): MCP クライアントから Job を作成、実行、監視する
- [SDK](docs/sdk.md): Host の上に連携を作るための TypeScript クライアント

**拡張する**
- [プラグイン](docs/plugins.md)と[プラグインレジストリ](docs/plugin-registry.md): プラグインの作成、インストール、公開

**プロジェクト**
- [リリース](docs/releasing.md)と[コード署名ポリシー](docs/code-signing.md)

## ソースからビルドする

Node.js 22.12 以降と、`node-pty` をビルドするための C++ ツールが必要です。プラットフォームごとのツールは
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started)(英語)にあります。

```bash
npm ci
npm run dev    # 開発モードで起動
npm test       # Vitest
npm run dist   # このプラットフォーム向けのパッケージを dist-installer/ に作る
```

## コントリビュート

Issue と Pull Request を歓迎します。[CONTRIBUTING](.github/CONTRIBUTING.md) には、開発環境の準備、どこに何があるか、
まず何から手をつけるとよいか、知っておくべきルールが書いてあります。PR を出す前に、CI と同じく `npm run typecheck`、
`npm test`、`npm run build` を実行してください。バグは [Issues](https://github.com/parsingk/Astera/issues/new/choose)
のフォームで報告し、セキュリティの問題は [SECURITY.md](.github/SECURITY.md) の案内に従って非公開で知らせてください。

## スポンサー

Astera は無料のオープンソースです。役に立ったと感じたら、[GitHub Sponsors](https://github.com/sponsors/parsingk) から
メンテナンスと新機能の開発を支援できます。

## 謝辞

- ベンダーをまたぐオーケストレーションのモデル(コーディネーターがローカル CLI を通じてワーカーセッションにタスクを割り振り、
  質問でブロックし、所有権を確認する仕組み)は [Orca](https://github.com/stablyai/orca) のエージェントオーケストレーションを
  参考にしています。実装は本プロジェクト独自のものです。
- Windows のコード署名パイプラインは、Orca がリリースに用いている fail-open な SignPath の流れに従っています。
  [docs/releasing.md](docs/releasing.md) を参照してください。

## ライセンス

[Apache License 2.0](LICENSE).

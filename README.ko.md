<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**자리에 없는 동안에도 코딩 에이전트를 계속 일하게 하세요.**

**가이드: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[가이드](https://astera.run) · [다운로드](#설치) · [기능](#하는-일) · [문서](#문서) · [버그 신고](https://github.com/parsingk/Astera/issues/new)

[English](README.md) · **한국어** · [日本語](README.ja.md) · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="한 창에서 네 세션을 2×2로 돌리는 Astera. Claude Code 셋과 Codex 하나가 Claude 계정 둘과 Codex 계정 하나로 돌고, 사이드바에는 계정과 프로젝트 히스토리가 있다" />

</div>

## 지원하는 에이전트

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

<sub><a href="docs/usage-guide.md#what-each-agent-supports">에이전트마다 지원하는 것</a></sub>

</div>

Astera는 코딩 에이전트를 위한 데스크톱 앱입니다. Claude Code, Codex, Google Antigravity, OpenCode를 비롯한 에이전트 11개를 쓸 수 있습니다. 여러
세션을 한 창에 나란히 띄우고, Claude Code나 Codex 세션이 사용량 한도에 걸리면 다음 계정으로 이어서 작업합니다. 큰 작업은
여러 에이전트가 단계를 나눠 맡고, 검사를 통과할 때까지 고칩니다. 창을 닫아도 작업은 계속됩니다. 다른 컴퓨터에 있는
프로젝트도 열 수 있습니다.

## 설치

**[Releases](https://github.com/parsingk/Astera/releases/latest)** 에서 최신 릴리스를 내려받습니다.

| 시스템 | 파일 |
|---|---|
| Windows 10 또는 11 | `astera-<version>-setup.exe` |
| macOS 13 (Ventura) 이상 | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 이상 | `astera-<version>-x86_64.AppImage` 또는 `astera-<version>-amd64.deb` |
| GUI 없는 Linux 서버 | `astera-host_<version>_amd64.deb` 또는 `astera-host-<version>-linux-x64.tar.gz` ([설치 방법](docs/remote-runtime.md#install-on-a-server-with-no-desktop)) |

Astera는 코딩 에이전트를 대체하지 않고 실행만 합니다. [Claude Code](https://claude.com/claude-code), Codex CLI,
Google Antigravity, GitHub Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent, OpenCode 가운데 하나 이상을 `PATH`에 두세요.
계정은 OpenCode를 뺀 모든 에이전트에서 여러 개 둘 수 있고, 사용량 한도에 걸렸을 때 다음 계정으로 이어 가기는 Claude Code와 Codex에만 있습니다. 에이전트마다 무엇을 지원하는지는
[사용 가이드](docs/usage-guide.md#what-each-agent-supports)에 있습니다. 설치한 뒤에는 앱이 스스로 업데이트합니다.
Windows는 처음부터, macOS는 1.5.6부터입니다.

- **macOS:** 1.5.6부터 서명하고 공증합니다. 1.5.5 이하를 쓰는 Mac은 1.5.6으로 한 번만 직접 업데이트해야 합니다.
  업데이트가 거절되면 앱이 수동 설치를 제안합니다. dmg를 다시 받아 설치해도 됩니다.
- **Windows:** 첫 실행 때 SmartScreen 경고가 뜰 수 있습니다. **추가 정보 → 실행**을 누르세요.
  [코드 서명 정책](docs/code-signing.md)도 참고하세요.
- **Linux:** AppImage는 `chmod +x astera-<version>-x86_64.AppImage`로 실행 권한을 주고 deb는 의존성도 함께 설치되도록
  `sudo apt install ./astera-<version>-amd64.deb`로 설치합니다.

## 하는 일

이름마다 그 기능을 단계별로 설명한 페이지로 연결됩니다. 대부분은 [가이드](https://astera.run/guide.ko.html)에 있습니다.

### 세션과 계정

| | |
|---|---|
| [터미널 또는 채팅](https://astera.run/guide.ko.html#sessions) | 세션을 창을 나눠 띄우고 세션마다 에이전트의 터미널 화면이나 채팅 화면으로 엽니다 |
| [계정 여러 개](https://astera.run/guide.ko.html#accounts) | OpenCode를 뺀 모든 에이전트는 계정을 여러 개 두고 계정마다 폴더(`CLAUDE_CONFIG_DIR`, `CODEX_HOME`)를 따로 씁니다. Claude Code나 Codex 세션이 사용량 한도에 걸리면 Astera가 초기화 시각을 읽고 같은 대화를 다음 계정에서 이어 갑니다 |
| [스마트 재개](https://astera.run/guide.ko.html#smart-resume) | 다음 계정의 세션이 대화 전체를 다시 싣지 않고 간추린 작업 요약에서 시작합니다. 기본은 꺼져 있습니다 |
| [다른 에이전트](docs/usage-guide.md#use-the-other-agents) | Antigravity, Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent, OpenCode 세션도 같은 방식으로 열고 로그인은 각자의 것을 씁니다. 지난 대화는 히스토리에 함께 나옵니다. 어떤 에이전트가 설치되어 있고 쓸 준비가 됐는지는 [에이전트 목록](docs/usage-guide.md#check-your-agents-in-the-agent-list)에서 봅니다 |
| [모델 프로필](docs/usage-guide.md#start-opencode-on-a-model-profile) | OpenCode를 Ollama의 모델로 시작합니다 |
| [MCP & Skills](https://astera.run/guide.ko.html#mcp-skills) | MCP 서버와 스킬을 한 번만 설정해 여러 계정이 함께 씁니다 |
| [에이전트 프로필](https://astera.run/guide.ko.html#agent-profiles) | 일하는 방식에 이름을 붙여 둡니다. 차례로 넘겨 쓸 계정, 빼 둘 공유 MCP 서버, 권한 확인 방식을 묶습니다 |

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="같은 네 세션을 채팅 화면으로 본 2×2 화면. Claude Code 셋과 Codex 하나가 Claude 계정 둘과 Codex 계정 하나로 돌고, 창마다 입력란과 모델, 추론 강도가 따로 있으며, 사이드바에는 계정과 프로젝트 히스토리가 있다" />
<img src="assets/rolling-demo.gif" width="820" alt="화면 녹화: 세션이 한도에 걸리면 Astera가 다음 계정으로 전환해 같은 대화를 복원하고, 갈 곳이 없으면 재개 시각을 알려 준다" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ 전체 영상 (28초)</a></p>
</div>

### Jobs

| | |
|---|---|
| [Jobs](https://astera.run/guide.ko.html#jobs) | Job은 서로 의존하는 Task들의 그래프입니다. Task는 Claude Code나 Codex로 돌리고 빌드와 테스트, 교차 벤더 리뷰를 완료 검사로 붙일 수 있습니다. **통과할 때까지 자동 수정**을 켜면 검사에 실패한 Task를 워커에게 돌려보내 고치게 하고 통과하거나 재시도 한도에 이를 때까지 반복합니다 |
| [이슈에서 풀 리퀘스트까지](https://astera.run/guide.ko.html#github-lifecycle) | GitHub 이슈에서 Job을 시작하면, CI를 통과하고 리뷰에서 병합을 막을 지적이 없는 풀 리퀘스트까지 Astera가 진행합니다. 병합은 직접 결정합니다 |
| [오케스트레이션](https://astera.run/guide.ko.html#orchestration) | 목표만 주고 `astera-orchestration` 스킬로 에이전트에게 워커 조율을 맡깁니다 |
| [검토자와 다른 에이전트](https://astera.run/guide.ko.html#reviewers) | 어느 에이전트가 검토할지 앱 전체에 하나로 정하고, OpenCode처럼 직접 등록한 에이전트에게 Task를 맡길 수 있습니다([외부 워커](https://astera.run/guide.ko.html#acp-workers)) |
| [여러 컴퓨터](docs/remote-runtime.md#use-it-from-the-astera-app) | Job 하나의 Task를 이 컴퓨터와 페어링한 컴퓨터들이 나눠 맡습니다. 결과는 브랜치로 받고, 한 대의 연결이 끊겨도 다른 컴퓨터의 Task는 계속됩니다 |
| [플러그인 검사](https://astera.run/guide.ko.html#completion-plugins) | 플러그인이 Task의 변경을 내가 정한 규칙으로 검사하고 찾은 것을 알려 줍니다 |

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="화면 녹화: Job이 의존성 그래프를 따라 진행된다. 한도에 걸린 워커가 스스로 이어 가고, 두 의존성이 보고를 마치면 마지막 Task가 검증과 교차 벤더 리뷰를 통과한다" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ 전체 영상 (30초)</a></p>
</div>

### 자리를 비운 동안

| | |
|---|---|
| [예약 실행](https://astera.run/guide.ko.html#scheduling) | 세션을 일정에 맞춰 돌립니다. 간격으로 정하거나 매일, 매주, 매월 규칙으로 정합니다([▶ 영상](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4)) |
| [Slack](https://astera.run/guide.ko.html#slack) | 턴이 끝나거나 한도에 걸리거나 입력이 필요하면 알림이 오고, Slack에서 보낸 답장은 세션으로 들어갑니다 |
| [Host](https://astera.run/guide.ko.html#host) | 백그라운드 프로세스가 세션과 Job을 맡고 있어서 창을 닫아도 계속 돌아갑니다 |
| [CLI](https://astera.run/guide.ko.html#headless-cli), [MCP](https://astera.run/guide.ko.html#mcp), [SDK](https://astera.run/guide.ko.html#sdk) | `astera` 명령, MCP, TypeScript SDK로 같은 Job을 터미널, CI, 에이전트, 직접 짠 코드에서 다룹니다 |
| [원격 Runtime](https://astera.run/guide.ko.html#remote-runtime) | SSH나 내 LAN, VPN, Tailscale로 연결한 다른 컴퓨터의 프로젝트를 엽니다. 파일, Git, 터미널, 실행, 미리보기, 세션, Job이 모두 원격 컴퓨터에서 돌아갑니다. 중간에 Astera 클라우드를 거치지 않습니다 |

### 작업 공간

| | |
|---|---|
| [에디터와 파일](https://astera.run/guide.ko.html#workspace) | 에디터, git 상태가 보이는 파일 트리, 마크다운 미리보기, 지운 파일을 되살리는 로컬 히스토리, 빌드 파일에서 읽어 온 실행 구성, worktree와 풀 리퀘스트, 웹 페이지의 요소를 골라 에이전트에게 보여 주는 Design Mode |
| [Git](https://astera.run/guide.ko.html#git) | 에이전트가 일하는 저장소를 바로 옆에서 봅니다. 커밋 그래프, 파일·hunk·줄 단위 스테이징, 브랜치와 태그, 병합과 리베이스, 스태시, blame, Git-flow가 있고, 에이전트가 고치고 커밋하는 대로 패널이 따라갑니다 |
| [검색, 문제, 테스트](https://astera.run/guide.ko.html#workspace-search) | 타이틀바 검색창에서 여는 명령 팔레트, 파일로 이동, 파일 내용에서 찾기. 검사와 리뷰, 언어 서버가 찾은 문제와 테스트 결과는 아래쪽 패널에 모입니다([새 기능](https://astera.run/guide.ko.html#development-preview)) |
| [에이전트 브라우저](https://astera.run/guide.ko.html#optional)와 [에이전트 앱 작업 공간](https://astera.run/guide.ko.html#agent-app) | 에이전트가 개발 서버의 페이지를 열거나 데스크톱 앱을 사람 눈에 띄지 않는 곳에서 실행해 직접 확인합니다 |
| [Kubernetes](https://astera.run/guide.ko.html#kubernetes) | 매니페스트 옆에 실제 클러스터를 띄우고 Pod 로그와 컨테이너 셸, 포트 포워딩을 씁니다 |
| [플러그인](https://astera.run/guide.ko.html#plugins) | 알림, 이벤트, Job 소스, 완료 검사로 Astera를 다른 도구와 연결하고, 에이전트, 패널, 탭, 사이드바 뷰, 상태 표시줄 항목, 테마를 추가합니다 |
| [Creative Hub](https://astera.run/guide.ko.html#creative-hub) | 에이전트가 쓰는 크리에이티브 플랫폼의 계정을 Claude Code·Codex 계정과 따로 둡니다. 첫 플랫폼은 Higgsfield입니다 |
| [Security & Access](https://astera.run/guide.ko.html#security-access) | 에이전트의 도구 호출이 무엇을 했는지 남기는 기록, 세션의 작업을 그 폴더 안에 묶어 두는 [Sandbox](https://astera.run/guide.ko.html#sandbox), 살펴봐야 할 것을 알려 주는 [Findings](https://astera.run/guide.ko.html#findings). 기록과 Sandbox는 기본으로 꺼져 있습니다 |
| [환경 설정](https://astera.run/guide.ko.html#preferences) | 테마 7개, 한국어·영어·일본어·스페인어 UI, 바꿀 수 있는 단축키, GitHub Releases에서 받는 업데이트 |

### How It Works

끝난 변경을 파일을 다 읽지 않고도 이해할 수 있습니다. 무엇을 하는지, 사용자가 무엇을 알아차리는지, 흐름과 단계마다
관련된 파일을 보여 줍니다. 작업은 `/astera-task`로 시작합니다. 기본은 꺼져 있습니다
([How It Works](https://astera.run/guide.ko.html#how-it-works)).

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works 둘러보기: 진행 중인 작업을 따라가고, 완료된 설명과 흐름도를 읽은 뒤, 단계를 골라 그 이유와 구현 파일을 본다" />
</div>

## 문서

- [astera.run 가이드](https://astera.run/guide.ko.html): 모든 기능을 단계별로 설명합니다

아래 문서는 영어로 되어 있습니다.

**Astera 쓰기**
- [일상 사용 가이드](docs/usage-guide.md): 세션, 계정, 다른 에이전트와 에이전트마다 지원하는 것, 예약 실행, 파일,
  미리보기, 복구, 설정
- [How It Works](docs/how-it-works.md): 작업 기록, 설명 읽기, 구현 따라가기
- [Job 생애 주기](docs/jobs.md): Task, worktree, 완료, 병합, 예약 실행
- [원격 Runtime](docs/remote-runtime.md): 다른 컴퓨터의 프로젝트 열기, 세션과 Job 돌리기
- [Slack 봇 설정](docs/slack-bot-setup.md): 앱 생성, 토큰, 권한

**자동화하기**
- [`astera` 명령](docs/cli.md): 셸이나 CI에서 Job 다루기
- [MCP](docs/mcp.md): MCP 클라이언트로 Job을 만들고 실행하고 지켜보기
- [SDK](docs/sdk.md): Host 위에 연동을 만드는 TypeScript 클라이언트

**확장하기**
- [플러그인](docs/plugins.md)과 [플러그인 레지스트리](docs/plugin-registry.md): 플러그인 작성, 설치, 배포

**프로젝트**
- [릴리스](docs/releasing.md)와 [코드 서명 정책](docs/code-signing.md)

## 소스에서 빌드하기

Node.js 22.12 이상과 `node-pty`를 빌드할 C++ 도구가 필요합니다. 플랫폼별 도구는
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started)에 있습니다(영어).

```bash
npm ci
npm run dev    # 개발 모드로 실행
npm test       # Vitest
npm run dist   # 이 플랫폼용 패키지를 dist-installer/에 만든다
```

## 기여

이슈와 풀 리퀘스트를 환영합니다. [CONTRIBUTING](.github/CONTRIBUTING.md)에 개발 환경 준비, 무엇이 어디에 있는지,
무엇부터 맡으면 좋은지, 알아 둘 규칙이 있습니다. PR을 열기 전에 CI처럼 `npm run typecheck`, `npm test`,
`npm run build`를 실행하세요. 버그는 [Issues](https://github.com/parsingk/Astera/issues/new/choose)의 양식으로
신고하고 보안 문제는 [SECURITY.md](.github/SECURITY.md)의 안내대로 비공개로 알려 주세요.

## 후원

Astera는 무료 오픈소스입니다. 도움이 되었다면 [GitHub Sponsors](https://github.com/sponsors/parsingk)에서 유지보수와 새 기능
개발을 후원할 수 있습니다.

## 감사

- 벤더를 넘나드는 오케스트레이션 모델(코디네이터가 로컬 CLI로 워커 세션에 작업을 나눠 주고 질문으로 작업을 멈춰
  세우고 소유권을 확인하는 방식)은 [Orca](https://github.com/stablyai/orca)의 에이전트 오케스트레이션에서
  착안했습니다. 구현은 이 프로젝트에서 직접 했습니다.
- Windows 코드 서명 파이프라인은 Orca가 릴리스에 쓰는 fail-open SignPath 흐름을 따릅니다.
  [docs/releasing.md](docs/releasing.md)를 보세요.

## 라이선스

[Apache License 2.0](LICENSE).

<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**자리에 없는 동안에도 Claude Code와 Codex를 계속 일하게 하세요.**

**가이드: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[가이드](https://astera.run) · [다운로드](#설치) · [기능](#하는-일) · [문서](#문서) · [버그 신고](https://github.com/parsingk/Astera/issues/new)

[English](README.md) · **한국어** · [日本語](README.ja.md) · [Español](README.es.md)

<img src="assets/hero.jpg" width="960" alt="한 창에서 네 세션을 2×2로 돌리는 Astera. Claude Code 셋과 Codex 하나가 Claude 계정 둘과 Codex 계정 하나로 돌고, 사이드바에는 계정과 프로젝트 히스토리가 있다" />

</div>

Astera는 Claude Code와 Codex를 위한 데스크톱 앱입니다. 여러 계정의 세션을 한 창에 나란히 띄우고 세션이 사용량 한도에
걸리면 다음 계정에서 이어 가게 합니다. 두 벤더에 걸친 여러 단계의 Job을 돌리면서 통과할 때까지 검사합니다. 창을 닫아도
작업은 계속됩니다.

## 하는 일

항목마다 [가이드](https://astera.run/guide.ko.html)의 해당 부분으로 연결됩니다. 자세한 사용법은 가이드에 단계별로 있습니다.

**세션과 계정**
- `claude`와 `codex` 세션을 창을 나눠 띄우고 세션마다 터미널이나 채팅 화면으로 엽니다
  ([세션](https://astera.run/guide.ko.html#sessions))
- 벤더마다 계정을 여러 개 두고 계정마다 `CLAUDE_CONFIG_DIR`나 `CODEX_HOME`을 따로 씁니다. 세션이 사용량 한도에 걸리면
  Astera가 초기화 시각을 읽고 같은 대화를 다음 계정에서 이어 갑니다
  ([계정](https://astera.run/guide.ko.html#accounts))
- 스마트 재개를 켜면 다음 계정의 세션은 대화 전체를 다시 싣지 않고 간추린 작업 요약에서 시작합니다. 기본은 꺼져
  있습니다 ([스마트 재개](https://astera.run/guide.ko.html#smart-resume))

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="같은 네 세션을 채팅 화면으로 본 2×2 화면. Claude Code 셋과 Codex 하나가 Claude 계정 둘과 Codex 계정 하나로 돌고, 창마다 입력란과 모델, 추론 강도가 따로 있으며, 사이드바에는 계정과 프로젝트 히스토리가 있다" />
<img src="assets/rolling-demo.gif" width="820" alt="화면 녹화: 세션이 한도에 걸리면 Astera가 다음 계정으로 전환해 같은 대화를 복원하고, 갈 곳이 없으면 재개 시각을 알려 준다" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ 전체 영상 (28초)</a></p>
</div>

**Jobs**
- Job은 서로 의존하는 Task들의 그래프입니다. Task마다 어느 벤더로든 돌릴 수 있고 빌드와 테스트, 교차 벤더 리뷰를
  완료 검사로 붙일 수 있습니다. **통과할 때까지 자동 수정**을 켜면 검사에 실패한 Task를 워커에게 돌려보내 고치게 하고
  통과하거나 재시도 한도에 이를 때까지 반복합니다 ([Jobs](https://astera.run/guide.ko.html#jobs))
- GitHub 이슈에서 시작하면, CI를 통과하고 리뷰에서 병합을 막을 지적이 없는 풀 리퀘스트까지 Astera가 진행합니다.
  병합은 직접 결정합니다 ([GitHub](https://astera.run/guide.ko.html#github-lifecycle))
- 목표만 주고 `astera-orchestration` 스킬로 에이전트에게 워커 조율을 맡길 수도 있습니다
  ([오케스트레이션](https://astera.run/guide.ko.html#orchestration))

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="화면 녹화: Job이 의존성 그래프를 따라 진행된다. 한도에 걸린 워커가 스스로 이어 가고, 두 의존성이 보고를 마치면 마지막 Task가 검증과 교차 벤더 리뷰를 통과한다" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ 전체 영상 (30초)</a></p>
</div>

**자리를 비운 동안**
- 세션을 정해 둔 시각에 시작하고 Slack으로 지켜봅니다. 턴이 끝나거나 한도에 걸리면 알림이 오고 Slack에서 보낸 답장은
  세션으로 들어갑니다 ([예약 실행](https://astera.run/guide.ko.html#scheduling),
  [Slack](https://astera.run/guide.ko.html#slack), [▶ 영상](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4))
- 백그라운드 프로세스인 Astera Host가 세션과 Job을 맡고 있어서 창을 닫아도 계속 돌아갑니다
  ([Host](https://astera.run/guide.ko.html#host))
- `astera` 명령, MCP, TypeScript SDK로 같은 Job을 터미널, CI, 에이전트, 직접 짠 코드에서 다룹니다
  ([CLI](https://astera.run/guide.ko.html#headless-cli), [MCP](https://astera.run/guide.ko.html#mcp),
  [SDK](https://astera.run/guide.ko.html#sdk))
- 세션과 Job을 내 LAN, VPN, Tailscale로 연결한 다른 컴퓨터에서 돌릴 수 있습니다. 중간에 Astera 클라우드를 거치지
  않습니다 ([원격 Runtime](https://astera.run/guide.ko.html#remote-runtime))

**How It Works**
- 끝난 변경을 파일을 다 읽지 않고도 이해할 수 있습니다. 무엇을 하는지, 사용자가 무엇을 알아차리는지, 흐름과 단계마다
  관련된 파일을 보여 줍니다. 작업은 `/astera-task`로 시작합니다. 기본은 꺼져 있습니다
  ([How It Works](https://astera.run/guide.ko.html#how-it-works))

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="How It Works 둘러보기: 진행 중인 작업을 따라가고, 완료된 설명과 흐름도를 읽은 뒤, 단계를 골라 그 이유와 구현 파일을 본다" />
</div>

**작업 공간**
- 에디터, git 상태가 보이는 파일 트리, 마크다운 미리보기, 지운 파일을 되살리는 로컬 히스토리, 빌드 파일에서 읽어 온
  실행 구성, worktree와 풀 리퀘스트, 웹 페이지의 요소를 골라 에이전트에게 보여 주는 Design Mode
  ([작업 공간](https://astera.run/guide.ko.html#workspace))
- 타이틀바 검색창에서 여는 명령 팔레트, 파일로 이동, 파일 내용에서 찾기. 검사와 리뷰, 언어 서버가 찾은 문제와 테스트
  결과는 아래쪽 패널에 모입니다 ([새 기능](https://astera.run/guide.ko.html#development-preview))
- 에이전트가 개발 서버의 페이지를 직접 열어 확인하는 에이전트 브라우저
  ([에이전트 브라우저](https://astera.run/guide.ko.html#optional))
- Kubernetes 패널: 매니페스트 옆에 실제 클러스터를 띄우고 Pod 로그와 컨테이너 셸, 포트 포워딩을 씁니다
  ([Kubernetes](https://astera.run/guide.ko.html#kubernetes))
- 알림, 이벤트, Job 소스, 완료 검사로 Astera를 다른 도구와 잇고 ([플러그인](https://astera.run/guide.ko.html#plugins)),
  패널, 사이드바 뷰, 상태 표시줄 항목, 테마를 더하는 플러그인 ([새 기능](https://astera.run/guide.ko.html#development-preview))
- 테마 7개, 한국어·영어·일본어·스페인어 UI, 바꿀 수 있는 단축키, GitHub Releases에서 받는 업데이트
  ([환경 설정](https://astera.run/guide.ko.html#preferences))

## 설치

**[Releases](https://github.com/parsingk/Astera/releases/latest)** 에서 최신 릴리스를 내려받습니다.

| 시스템 | 파일 |
|---|---|
| Windows 10 또는 11 | `astera-<version>-setup.exe` |
| macOS 12 (Monterey) 이상 | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 이상 | `astera-<version>-x86_64.AppImage` 또는 `astera-<version>-amd64.deb` |

Astera는 코딩 에이전트를 대체하지 않고 실행만 합니다. [Claude Code](https://claude.com/claude-code), Codex CLI,
Google Antigravity, OpenCode 가운데 하나 이상을 `PATH`에 두세요. 계정 여러 개와 사용량 한도에 걸렸을 때 다음 계정으로
이어 가기는 Claude Code와 Codex에만 있습니다. 에이전트마다 무엇을 지원하는지는
[사용 가이드](docs/usage-guide.md#what-each-agent-supports)에 있습니다. 설치한 뒤에는 앱이 스스로 업데이트합니다.
Windows는 처음부터, macOS는 1.5.6부터입니다.

- **macOS:** 1.5.6부터 서명하고 공증합니다. 1.5.5 이하를 쓰는 Mac은 1.5.6으로 한 번만 직접 업데이트해야 합니다.
  업데이트가 거절되면 앱이 수동 설치를 제안합니다. dmg를 다시 받아 설치해도 됩니다.
- **Windows:** 첫 실행 때 SmartScreen 경고가 뜰 수 있습니다. **추가 정보 → 실행**을 누르세요.
  [코드 서명 정책](docs/code-signing.md)도 참고하세요.
- **Linux:** AppImage는 `chmod +x astera-<version>-x86_64.AppImage`로 실행 권한을 주고 deb는 의존성도 함께 설치되도록
  `sudo apt install ./astera-<version>-amd64.deb`로 설치합니다.

## 소스에서 빌드하기

Node.js 22.12 이상과 `node-pty`를 빌드할 C++ 도구가 필요합니다. 플랫폼별 도구는
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started)에 있습니다(영어).

```bash
npm ci
npm run dev    # 개발 모드로 실행
npm test       # Vitest
npm run dist   # 이 플랫폼용 패키지를 dist-installer/에 만든다
```

## 문서

- [astera.run 가이드](https://astera.run/guide.ko.html): 모든 기능을 단계별로 설명합니다

아래 문서는 영어로 되어 있습니다.

- [일상 사용 가이드](docs/usage-guide.md): 세션, 계정, 예약 실행, 파일, 미리보기, 복구, 설정
- [How It Works](docs/how-it-works.md): 작업 기록, 설명 읽기, 구현 따라가기
- [Job 생애 주기](docs/jobs.md): Task, worktree, 완료, 병합, 예약 실행
- [`astera` 명령](docs/cli.md): 셸이나 CI에서 Job 다루기
- [MCP](docs/mcp.md): MCP 클라이언트로 Job을 만들고 실행하고 지켜보기
- [SDK](docs/sdk.md): Host 위에 연동을 만드는 TypeScript 클라이언트
- [원격 Runtime](docs/remote-runtime.md): 다른 컴퓨터에서 세션과 Job 돌리기
- [플러그인](docs/plugins.md)과 [플러그인 레지스트리](docs/plugin-registry.md): 플러그인 작성, 설치, 배포
- [Slack 봇 설정](docs/slack-bot-setup.md): 앱 생성, 토큰, 권한
- [릴리스](docs/releasing.md)와 [코드 서명 정책](docs/code-signing.md)

## 기여

이슈와 풀 리퀘스트를 환영합니다. [CONTRIBUTING](.github/CONTRIBUTING.md)에 개발 환경 준비, 무엇이 어디에 있는지,
무엇부터 맡으면 좋은지, 알아 둘 규칙이 있습니다. PR을 열기 전에 CI처럼 `npm run typecheck`, `npm test`,
`npm run build`를 실행하세요. 버그는 [Issues](https://github.com/parsingk/Astera/issues/new/choose)의 양식으로
신고하고 보안 문제는 [SECURITY.md](.github/SECURITY.md)의 안내대로 비공개로 알려 주세요.

## 감사

- 벤더를 넘나드는 오케스트레이션 모델(코디네이터가 로컬 CLI로 워커 세션에 작업을 나눠 주고 질문으로 작업을 멈춰
  세우고 소유권을 확인하는 방식)은 [Orca](https://github.com/stablyai/orca)의 에이전트 오케스트레이션에서
  착안했습니다. 구현은 이 프로젝트에서 직접 했습니다.
- Windows 코드 서명 파이프라인은 Orca가 릴리스에 쓰는 fail-open SignPath 흐름을 따릅니다.
  [docs/releasing.md](docs/releasing.md)를 보세요.

## 라이선스

[Apache License 2.0](LICENSE).

# Astera macOS 점검 결과 (2026-11-30, 3회차: v1.5.5 이후)

v1.5.5(2026-11-24) 뒤에 develop 에 들어온 것(`v1.5.5..921fb320`, 커밋 289개)을 이 Mac 에서 확인했습니다. 1·2회차
(`docs/2026-10-29-mac-check-results.md`, `docs/2026-11-02-mac-check-results.md`)와 같이 사람 대신 Claude Code 에이전트가
했습니다. 1·2회차 점검표(`scripts/mac-check/checklist.md`)는 sandbox 와 Control Plane 을 보는 것이라, 이번에는 그
뒤에 들어온 기능에 맞춰 점검을 새로 짰습니다.

- 환경: macOS 26.7.3 (arm64), Node 24.22.2, npm 11.19.1, Claude Code 2.1.332, Codex 0.165.0. develop `921fb320`.
- CI: 같은 커밋의 CI(run 46359085880)가 macOS 러너를 포함한 세 OS 에서 typecheck 와 전체 테스트를 통과했습니다. 그래서
  이번 점검은 CI 가 못 보는 것, 곧 이 Mac 에서만 도는 테스트와 로그인된 데스크톱의 실제 앱 동작을 봤습니다.
- 방법
  - 개발용 앱(`out/` 빌드)과 패키지한 앱을 에이전트 앱 작업 공간에서 띄우고, main 프로세스 inspector 로 `app.hide()` 해
    사람의 화면에 보이지 않게 했습니다. 처음부터 숨긴 창은 그려지지 않아, 투명·클릭 통과로 바꾼 뒤 포커스 없이 한 번
    보이고(`showInactive`) 다시 숨겼습니다.
  - 키와 마우스는 페이지의 CDP(`Input.dispatchKeyEvent`/`dispatchMouseEvent`)로 보냈습니다. 앱 작업 공간의 `press()` 는
    조합 키를 받지 않기 때문입니다. ⌘ 는 Meta 수식키입니다. macOS 메뉴의 붙여넣기는 CDP 의 `commands: ['paste']` 로
    냈습니다.
  - 폴더 고르는 창은 main 프로세스에서 `dialog.showOpenDialog` 를 바꿔치기했습니다.
  - 클립보드 점검 전에 사람의 클립보드 글을 저장했고 끝난 뒤 되돌렸습니다.
  - dev 프로필의 Claude 계정이 주간 사용량 99% 여서 모델 호출은 하지 않았습니다(세션은 띄우되 입력창에 붙이기만 함).
- 결과: 아래 자동 점검과 손 점검 25개가 모두 통과했습니다. 다만 점검 중에 버그 3개(Safe Mode 2개, git 언어 1개, 아래
  '찾은 것')와 작은 것 1개를 찾았고, 버그 3개는 그 뒤에 고쳤습니다.

## 자동 점검 (`scripts/mac-check/run.sh`)

모두 PASS. 빌드 6초.

```text
PASS  posix-tree-kill        통과 46 / 실패 0 / 건너뜀 0 / 모두 46
PASS  mac-desk               통과 42 / 실패 0 / 건너뜀 0 / 모두 42
PASS  mac-desk-e2e           통과 1 / 실패 0 / 건너뜀 0 / 모두 1
PASS  manual-install         통과 20 / 실패 0 / 건너뜀 0 / 모두 20
PASS  utf8-ctype             통과 5 / 실패 0 / 건너뜀 0 / 모두 5
PASS  rollout-owner          통과 77 / 실패 0 / 건너뜀 3 / 모두 80
PASS  sandbox-builders       통과 424 / 실패 0 / 건너뜀 28 / 모두 452
PASS  total                  실패 없음
```

## 손 점검

점검용 저장소 `~/astera-mac-check-2026-11-30/work/r3` 에는 다음을 넣었습니다: NFD 로 쓴 한글 이름 파일, `.env`,
`.ignore`, 타입 오류가 있는 `src/bad.ts`·`py/bad.py`, JUnit 보고서를 쓰는 `node --test` 스크립트.

| # | 점검 | 관련 커밋 | 결과 | 본 것 |
|---|---|---|---|---|
| 1 | 타이틀바 가운데 검색창 | `921fb320` | 통과 | 가운데 정렬(오차 0px). 로고가 x=78 에서 시작해 신호등 버튼(x=12)과 겹치지 않음. 창 끌기(drag) 구역 안에서 버튼만 `no-drag`. 라벨 `파일·명령 검색`, 키 `Cmd+P`. 누르면 파일 목록이 열리고, 힌트에 `> 명령 팔레트 Cmd+Shift+P`, `% 파일 내용에서 찾기 Cmd+Shift+F` |
| 2 | 명령 팔레트 ⌘⇧P | `ad82f74b` 외 | 통과 | 31개 명령과 Mac 표기 키. 지금 못 쓰는 명령은 이유를 보여 주고 Enter 해도 실행 안 됨. Ctrl+Shift+P 로는 안 열림 |
| 3 | 터미널 안에서 팔레트 | `0c733464`, `40cd5d2c` | 통과 | 세션 터미널·아래 터미널·편집기 어디서 ⌘⇧P/⌘P 를 눌러도 열리고, Esc 로 닫으면 원래 자리로 포커스가 돌아옴. 터미널의 Ctrl+P 는 셸로 감 |
| 4 | Go to file ⌘P, NFD 한글 이름 | `c315b0bb` | 통과 | 디스크에 NFD 로 쓴 `한글메모.txt` 를 NFC 로 친 `한글메모`, `메모` 가 찾고, Enter 로 내용이 열림. `>` 를 치면 명령 목록으로 바뀜 |
| 5 | Find in files ⌘⇧F / `%` | `a609d5c9`, `6d25c38d` | 통과 | `needle-r3` 가 `notes.md:5` 하나만 나옴. `.env` 와 `.ignore` 의 `ignored-dir/` 는 빠짐. Enter 로 5번째 줄에 열림 |
| 6 | 선택 영역을 에이전트에게 | `8002b854`, `3c6f758d` | 통과 | 미리보기에 `비밀로 보이는 값 1개를 가렸습니다`(ghp_ 모양 → `[REDACTED]`), `보이지 않는 제어 문자 2개를 뺐습니다`. `입력창에 붙이기` 를 누르면 Claude 입력창에 `[Pasted text #1 +11 lines]` 만 생기고 전송되지 않음 |
| 7 | Tests 탭 | `71c183d8`, `115786a9` | 통과 | `통과 1 · 실패 1 · 건너뜀 0`. 다시 실행 됨. 실패만 다시 실행하면 `이 구성은 실패만 골라 돌릴 수 없어 전체를 다시 돌립니다`. 실패한 테스트가 문제 탭에 `test/math.test.mjs:5` 로 들어감 |
| 8 | 문제 탭 ⌘⇧M | `ea053e15` | 통과 | 행을 누르면 그 파일의 그 줄(`py/bad.py` 6번째 줄)이 열림 |
| 9 | 언어 서버 설치와 진단 | `0342a118` 외 | 통과 | TypeScript 7.0.2 (`@typescript/typescript-darwin-arm64`, 26.2 MB, Mach-O arm64)와 pyright 1.1.414 가 각 2초 만에 설치됨. 승인 창에 패키지·버전·라이선스·크기가 나옴. 파일을 연 뒤 5초 안에 TS 1개·Python 2개가 문제 탭에 줄 번호와 함께 나옴 |
| 10 | 레이아웃 프리셋 | `759b4ba3` | 통과 | `레이아웃: 코딩` 이 탐색기, 왼쪽 파일, 오른쪽 세션, 아래 패널로 배치함. `저장한 프리셋` 에 `r3-preset` 저장 |
| 11 | 다시 켰을 때 레이아웃 | `a9b73fbb` 외 | 통과 | 앱을 끄고 다시 켜자 탐색기, 파일 탭 5개, 분할, 살아 있는 세션 탭, 아래 패널의 터미널 탭이 돌아옴. 플러그인 패널은 `불러오기` 를 누를 때까지 기다림. 작은 것 하나는 아래 '찾은 것' 3 |
| 12 | 앱이 띄운 터미널의 UTF-8 LC_CTYPE | `c99db773` | 통과 | `LANG` 이 없는 환경으로 띄운 앱(개발용·패키지 모두)의 터미널에 `LC_CTYPE=en_US.UTF-8`. `printf "한글 ✓" \| wc -m` 이 5 |
| 13 | Option-드래그로 선택 | `dd041e78` | 통과 | 마우스 추적(`?1000h ?1002h ?1006h`)을 켠 터미널에서 그냥 드래그하면 선택 0, Option-드래그하면 선택됨 |
| 14 | sandbox 렌더러의 클립보드 | `9ed3c0cc` | 통과 | 아래 터미널 ⌘C 가 main 을 거쳐 `r3-copy-out` 을 씀. 세션 터미널 ⌘V 가 main 에서 동기로 읽어 `r3-clip-in` 을 붙임. 메뉴 붙여넣기도 됨. 클립보드는 원래대로 되돌림 |
| 15 | 기능 끄기 스위치 | `22ce9bf8` 외 | 통과 | 설정 › 일반에 스위치 7개. `문제 탭` 을 끄면 탭과 ⌘⇧M 이 사라지고, 켜면 돌아옴 |
| 16 | 단축키 키 해제 | `028cee3b` | 통과 | `파일로 이동` 을 키 해제하면 ⌘P 가 안 열리고, 타이틀바 검색창은 키 표시 없이 그대로 열림. `기본값` 으로 돌아옴 |
| 17 | 플러그인 CLI | `1df92916` 외 | 통과 | `init`(ui, host), `validate`, `test`(host 플러그인: starts/denied/stops) 통과. `pack` 을 두 번 해도 sha256 이 같음. `--file` 과 `--path` 로 설치 |
| 18 | 플러그인 패널, 명령, 사이드바, 상태 표시줄 | `4e188075`, `d6a28c40`, `a825baa3` | 통과 | 팔레트의 `Open Hello panel` 이 sandbox guest(webview, `astera-plugin://`)를 워크벤치 탭으로 열고 그 탭에 포커스를 줌. 레일 버튼과 상태 표시줄 `Hello` 가 나옴 |
| 19 | 플러그인 패널 안의 앱 단축키 | `c0ac2cca`, `6fac6a52` | 통과 | 패널 guest 안에서 누른 ⌘⇧P·⌘P 가 앱 팔레트를 열고, Esc 로 패널에 포커스가 돌아옴. 앱이 쓰지 않는 키(`x`)는 패널에 남음 |
| 20 | 플러그인 테마 | `2f443bb4` | 통과 | 설정 › 모양 › 플러그인 테마의 `Dusk` 로 accent `#5aa9e6`, 상태 표시줄 `#1d4f7a`. 플러그인을 끄면 기본으로 돌아가고, 다시 켜면 몇 초 뒤 Dusk 가 돌아옴 |
| 21 | Plugin Inspector | `58a2896a` | 통과 | `자세히` 에 상태, 신뢰 수준, 권한, 더하는 것, 검사, 최근 기록. `plugins audit` 에 Safe Mode 켬/끔과 패널 열림이 남음 |
| 22 | Safe Mode | `5433e66b` | 통과 (버그 있음) | 켜면 테마, 레일, 상태 표시줄, 패널이 사라지고 Host 플러그인이 멈춤. 끄면 돌아옴. 단 아래 '찾은 것' 1, 2 |
| 23 | 외부 에이전트 능력표 | `04aa563e` | 통과 | `astera agents capabilities` 에 `external-agent`(resume false, toolApproval astera, sandbox false). 이 Mac 에 ACP 에이전트가 없어 실행은 하지 않음 |
| 24 | 패키지한 앱 | `a3b025ae`, `9ed3c0cc` | 통과 | 이름을 바꿔 빌드(`AsteraMacCheck`, ad-hoc 서명): 17초, 367 MB. 패키지 안의 Host 가 dev 프로필에서 돎. CSP meta 있음(`default-src 'self'; script-src 'self'; …`). 렌더러에 `require`·`process` 없음. CSP 위반 0, 콘솔 오류 0. 플러그인 패널이 CSP 아래에서 그려짐. 검색이 됨. 패키지 Host 의 TS 서버가 새로 넣은 `bad.ts:8` 오류를 잡음. Tests 탭과 터미널 LC_CTYPE 도 됨 |
| 25 | 패키지한 앱이 바꾼 `astera` 명령 되돌리기 | | 통과 | 패키지한 앱이 `~/.local/bin/astera` 를 자기를 가리키게 바꾼 것을 끈 뒤 되돌림. 설치된 Astera(1.5.5)를 가리키는 것을 확인 |

## 찾은 것

### 1. Safe Mode 를 켜면 열어 봤던 플러그인 패널의 저장소가 지워집니다 (버그, 데이터 손실)

- 재현: Hello 패널을 열고 그 안에서 `localStorage.setItem('r3-key', …)` → `astera plugins safe-mode --on` → 8초 →
  `--off` → 패널을 다시 열면 `localStorage.getItem('r3-key')` 가 `null`. Safe Mode 를 거치지 않으면 값이 남습니다(대조군).
  설정 › 플러그인의 `Safe Mode 켜기` 버튼도 같은 길을 탑니다.
- 원인: Safe Mode 에서 `src/core/plugins/pluginRows.ts` 의 `pluginRowsOf` 가 빈 목록을 돌려줍니다. 그러면
  `src/main/plugins/panelGuests.ts` 의 `refresh` 가 이 앱 실행 중에 패널을 연 플러그인을 모두 '목록에서 사라짐 = 지워짐'
  으로 보고(`known` 을 도는 반복) `forget(id, { wipe: true })` 를 부릅니다. 이것이 그 partition 의 `clearStorageData()` 를
  합니다. 같은 파일의 `prepare` 도 같은 이유로 `missing` 과 wipe 를 고릅니다.
- 설정의 Safe Mode 설명은 "모든 플러그인을 멈추고 … 그리지 않습니다" 뿐이라, 저장소가 지워질 것을 알 수 없습니다.
- macOS 전용이 아닙니다.

### 2. Safe Mode 를 끈 뒤에도 열려 있던 패널 탭이 "이 플러그인은 설치되어 있지 않습니다" 로 남습니다

1 과 같은 원인(`missing`)입니다. Safe Mode 동안 그 탭은 '설치되지 않음' 으로 나오고, Safe Mode 를 꺼서 레일과 상태 표시줄이
돌아온 뒤에도 그대로입니다. `다시 열기` 를 눌러야 돌아옵니다.

**이후 1, 2 를 고쳤습니다.**

- 무엇을 바꿨나
  - main 이 Safe Mode 목록을 빈 목록이 아니라 `'safeMode'` 로 받습니다(`ipc.ts` 의 `panelGuests.listFrom`, 새
    `inSafeMode`).
  - `panelGuests` 는 Safe Mode 에서 패널을 닫고 파일을 내주지 않지만, 저장소는 지우지 않고 `known` 도 남깁니다. 그래서
    Safe Mode 중에 실제로 지운 플러그인은 끈 뒤 목록에 그것이 보일 때 지웁니다.
  - 새 거절 코드 `safeMode` 의 문구를 4개 언어로 넣었습니다.
  - 그 코드로 거절된 탭은 플러그인 목록이 바뀌면(Safe Mode 를 끄면) 스스로 다시 요청합니다.
- 확인
  - 단위 테스트 7개가 먼저 실패했다가 통과합니다.
  - 개발용 앱에서 패널에 값을 저장하고 Safe Mode 를 CLI 로 한 번, 설정 버튼으로 두 번 켜고 껐습니다. 켜면 탭에 Safe Mode
    안내가 나오고, 끄면 누르지 않아도 다시 열리고, 값이 남습니다.
  - 플러그인을 지우고 다시 설치하면 값은 여전히 지워집니다(`null`).

### 4. git 이 한국어로 답하는 Mac 에서는 worktree 목록의 경쟁 재시도가 일어나지 않습니다 (버그)

전체 테스트에서 `src/core/worktrees/gitListRetry.test.ts` 의 "with real git, an empty admin file of another worktree fails
the listing in git's words" 하나만 실패했습니다. 이 Mac 의 git 은 `…/commondir을(를) 읽는데 실패했습니다` 로 답하고, 테스트는
영어 문구(`failed to read …worktrees`)를 기대합니다. `LC_ALL=C` 로 돌리면 통과합니다.

테스트만의 문제가 아니었습니다. v1.5.5 뒤의 `60bfa030` 은 `isAdminFileRace` 가 git 의 영어 문구로 경쟁 상태를 알아보고
목록을 다시 읽습니다. 그래서 git 이 사람의 언어로 답하는 컴퓨터에서는 그 재시도가 한 번도 일어나지 않습니다. 2회차의
`07687fec` 는 테스트 쪽 문제였지만, 이번은 제품 코드 쪽입니다.

**이후 고쳤습니다.** `git()` 이 `env` 를 받고, `listGitWorktrees` 의 목록 호출은 `LC_ALL=C` 로 git 을 부릅니다. 목록 내용
(porcelain)은 그대로입니다. 어느 컴퓨터에서나 실패하는 테스트 2개를 더했습니다(목록 호출이 영어로 묻는지, `git()` 이
`env` 를 넘기는지). 고친 뒤 이 Mac 에서 전체 테스트(23,269개)가 실패 없이 통과했습니다.

### 3. 다시 켠 직후 상태 표시줄이 "세션 없음" (작은 것)

레이아웃 복원으로 살아 있는 세션 탭이 보이는데도, 그 탭을 한 번 누를 때까지 상태 표시줄이 `세션 없음` 이었습니다. 누르면
계정, 폴더, 사용량, `세션 1` 이 나옵니다.

## 하지 않은 것

- Job 이 있어야 하는 기능: 에이전트 리뷰(diff 위의 찾은 것, 시도별 범위와 변경자 표시), 찾은 것의 상태와 무시, 문제를
  에이전트에게 보내기·고치게 하기, hunk 로 Job 초안 만들기. dev 프로필의 Claude 계정이 주간 사용량 99% 라 모델을 부르는
  Job 은 돌리지 않았습니다. 이 기능들은 플랫폼에 따라 달라지는 부분이 적고 CI 의 macOS 러너에서 테스트가 통과했습니다.
- 외부 에이전트(ACP)로 Task 실행: 이 Mac 에 ACP 에이전트가 없습니다.
- 수동 설치본에서 돌 때 Applications 로 옮기기를 권하는 것(`5ffda13b`): 설치된 Astera 1.5.5 가 바로 그 수동 설치본
  (`~/Library/Caches/astera-updater/manual/1.5.5/Astera.app`)에서 돌고 있습니다. 이 기능은 그 뒤 버전에 들어 있어서 다음
  업데이트 때 볼 수 있습니다. 압축 풀기와 `rm` 은 `run.sh` 의 manual-install 테스트(20개)가 통과했습니다.
- 공증(`1b0351ed`): 릴리스 CI 에서만 일어납니다.
- Kubernetes 포워드 수정(`9795ab8e`, `9ac71e94`): 클러스터가 없습니다.
- worktree 차례 지키기(`b710349f`, `60bfa030`, `0ead0637`): Windows 에서 본 문제를 고친 것이고, CI 의 macOS 러너에서
  테스트가 통과했습니다. 따로 동시에 만들어 보지는 않았습니다.
- 사람만 하는 것: 트랙패드, macOS 한글 입력기, 화면에 보이는 창의 Cmd+Q.

## 남은 것

- 결과 폴더 `~/astera-mac-check-2026-11-30` (로그, 점검용 저장소 `work/r3`, 플러그인 템플릿 `work/plugins`).
- dev 프로필(`~/Library/Application Support/astera-dev`)에 설치한 언어 서버 2개(`language-servers/`)와 실행 구성
  `r3-test` 의 테스트 보고서 설정. 시험용 플러그인 3개는 지웠습니다.
- 패키지 빌드와 `AsteraMacCheck` 의 흔적은 지웠고, `~/.local/bin/astera` 는 되돌렸습니다.

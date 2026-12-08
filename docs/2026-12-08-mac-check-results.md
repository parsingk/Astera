# Astera macOS 점검 결과 (2026-12-08, 4회차: v1.5.7 릴리스 전)

v1.5.6 뒤에 develop 에 들어온 것(`v1.5.6..48f1a277`, 커밋 384개, `chore: v1.5.7` 까지)을 릴리스 전에 이 Mac 에서
확인했습니다. 1~3회차(`docs/2026-10-29-…`, `docs/2026-11-02-…`, `docs/2026-11-30-mac-check-results.md`)와 같이 사람 대신
Claude Code 에이전트가 했습니다. v1.5.7 의 중심은 플러그인 플랫폼이라, 공식 플러그인 9개, 서명된 카탈로그, 업데이트와
되돌리기, 회수, Safe Mode, 에이전트의 플러그인 도구를 실제로 써 봤습니다. 마지막에는 릴리스와 같은 Developer ID 서명과
공증으로 앱을 빌드해 보았습니다.

- 환경: macOS 26.7.3 (25G342, arm64), Node 24.22.2, npm 11.19.1, Claude Code 2.1.339, Codex 0.165.0, Docker Engine
  29.1.3, Xcode notarytool 1.1.4. develop `48f1a277`. 설치된 Astera 는 `/Applications/Astera.app` 1.5.6.
- CI: HEAD(`48f1a277`)에서 돈 CI 가 없습니다. develop 의 CI 는 손으로 돌릴 때만 돌고, 마지막 run 은 2026-12-01 의 것(성공)입니다.
  그래서 이번에는 이 Mac 에서 typecheck 와 전체 테스트도 돌렸습니다.
- 방법
  - 개발용 앱(`npm run dev`)과 패키지한 앱을 에이전트 앱 작업 공간에서 띄웠습니다. 사람 화면에 보이지 않게 하려고
    `--inspect-brk` 로 멈춘 main 프로세스에서 앱 코드보다 먼저 `BrowserWindow` 의 `show`·`focus`·`maximize` 를 바꿔치기하고,
    새 창은 투명·클릭 통과로 만들었습니다. 데스크톱 알림은 띄우지 않고 기록만 했습니다.
  - 플러그인 패널의 버튼은 패널 브로커가 사람의 클릭(5초 안의 mouseDown/keyDown)만 받기 때문에, 페이지 스크립트가 아니라
    CDP 의 `Input.dispatchMouseEvent`(trusted 입력)로 눌렀습니다.
  - MySQL 8.4, PostgreSQL 16, Redis 7 은 Docker 컨테이너로 `127.0.0.1` 에만 띄웠습니다. HTTP 는 `127.0.0.1:18765` 의 에코
    서버로 시험했습니다.
  - 업데이트, 되돌리기, 회수는 공식 카탈로그로는 할 수 없어서, 점검용 키(`r4main`)로 서명한 로컬 카탈로그를 만들어
    `catalog-configure` 로 바꿔 끼우고, 끝나고 `--clear` 로 공식 카탈로그로 되돌렸습니다.
  - 에이전트 도구는 개발용 앱 안의 실제 Claude 세션(짧게)으로 시험했습니다.
  - 클립보드 점검 전에 사람의 클립보드를 확인했고(비어 있었음) 끝난 뒤 다시 비웠습니다.
- 사고: 처음 띄울 때 숨김 패치가 실패해(Electron 기본 진입점이 ESM 이라 `require` 가 없었음) 개발용 앱 창이 09:34:41 부터
  약 25초 동안 화면에 보이고 포커스를 가져갔습니다. `createRequire` 로 고친 뒤로는 보이지 않았습니다. 09:56 에 다시 띄웠을
  때는 창이 투명했지만 약 7초 동안 포커스를 가져갔습니다.
- 결과: 아래 자동 점검과 손 점검 27개가 모두 통과했고, Mac 에서만 생기는 문제는 없었습니다. 다만 **릴리스 노트와
  공개된 것이 맞지 않는 것 4개**(아래 '릴리스 전에 볼 것')를 찾았습니다. 이것은 Mac 과 상관없이 v1.5.7 을 내기 전에 정해야
  합니다. 작은 것 6개도 '찾은 것'에 적었고, 그 가운데 3개(1, 2 의 Safe Mode 문구, 3)는 그 뒤에 고쳤습니다.

## 자동 점검

`scripts/mac-check/run.sh`: 모두 PASS. 빌드 7초.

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

- `npm run typecheck`: 통과.
- 전체 테스트(vitest): `Test Files 1491 passed | 8 skipped`, `Tests 25622 passed | 127 skipped`, 실패 0, 141초.

## 손 점검

점검용 폴더는 `~/astera-mac-check-2026-12-08/work/` 의 `r4`(한글 노드가 든 `flow.mmd`, mermaid 블록이 든 `notes.md`)와
`r4pw`(`@playwright/test` 1.65.2, 일부러 실패하는 테스트 2개와 건너뛰는 테스트 1개)입니다.

| # | 점검 | 결과 | 본 것 |
|---|---|---|---|
| 1 | 공식 카탈로그 서명 검증 | 통과 | 앱에 들어 있는 키로 `https://parsingk.github.io/astera-plugins/index.json` 을 검증해 읽음: `official: true`, sequence 3, 2027-03-05 만료. 설정 › 플러그인 › 카탈로그에 `Astera 공식 카탈로그 · 인덱스 3`, `이 인덱스로는 2027. 3. 5.까지 설치할 수 있습니다`. 플러그인은 3개(아래 '릴리스 전에 볼 것' 1, 2) |
| 2 | 카탈로그의 세부 정보와 필터 | 통과 | `세부 정보` 에 `서명된 인덱스 3 … 확인함`, 패키지 sha256, `Astera >=1.5.7, 모든 플랫폼에서 실행됩니다`, 문서, 변경 기록. 필터는 분류·출처·신뢰 수준·`이 Astera 에서 실행되는 것` |
| 3 | 공식 카탈로그에서 설치 | 통과 | Mermaid Editor 0.1.0 을 화면에서: `내려받는 중 / 취소` 뒤 승인 창에 출처, 게시자 `astera`, sha256, 권한 4개(체크를 끄면 주지 않음). HTTP API Client 0.1.0 은 CLI `catalog-install --yes` 로. 둘 다 공식 릴리스의 바이트(sha256 이 인덱스와 같음) |
| 4 | 9개 플러그인 패키지와 설치 | 통과 | 릴리스처럼(`npm ci --ignore-scripts` → build → `plugins pack`) 9개를 모두 패키지함. `sonarqube-check-0.1.0.tgz` 는 공식 릴리스와 바이트까지 같음(16,578 B, sha256 `62f46c73…`). tgz 로 설치한 Database Explorer 에는 묶인 의존성(mysql2, pg, @redis/client)이 들어감. SonarQube 는 패키지한 앱에서 공식 카탈로그로 설치함(23번) |
| 5 | Mermaid Editor | 통과 | 편집기 탭 메뉴의 `Mermaid에서 열기 (Mermaid Editor)` 로 패널이 열리고 한글 노드와 간선이 그려짐. SVG 내보내기는 Astera 의 파일 만들기 창(`r4 안에서 새 파일의 폴더와 이름을 고르세요`)을 거쳐 `flow.svg 파일로 내보냈습니다.` 파일(14,810 B)에 `<script>`·`on*=`·외부 링크 없음. 단 세 번 눌러야 했음('찾은 것' 1) |
| 6 | HTTP API Client: 주소별 허락 | 통과 | 처음 `GET http://127.0.0.1:18765/ping` 에서 `이 주소는 지금 쓰는 컴퓨터입니다`, `읽어 오려고 합니다 (GET, HEAD)`, `보내기도 허락` / `거절` / `허락`. 허락 뒤 `200 · 6 ms`. 허락은 플러그인 목록의 `origins` 에 `by: prompt` 로 남음 |
| 7 | HTTP API Client: 비밀값 | 통과 | 헤더의 `{{secret:r4token}}` → `r4token 비밀값이 아직 설정되지 않았습니다` → Astera 의 비밀값 창(용도, 보낼 수 있는 주소 체크) → 서버는 `Bearer` + 30자를 받음. 패널 글에는 값이 없음. 값은 `plugins/secrets/@astera-app+http-client/panel-r4token`(`-rw-------`, 폴더 `drwx------`)에 있고, 문서에 적힌 대로 암호화하지 않은 파일 |
| 8 | Docker Explorer | 통과 | `desktop-linux`, `Docker 29.1.3 · 엔진 29.1.3`, 컨테이너 3 / 이미지 4, `Up 11 minutes`. `Docker Explorer는 사용자 권한으로 docker 명령을 실행합니다` 경고. 에이전트 허용 토글 |
| 9 | Playwright Testing | 통과 | `Playwright 1.65.2`, `Node 24.22.2`, 처음 여는 폴더의 동의 카드. 파일 2개, 테스트 4개. 브라우저가 없으면 `테스트를 돌릴 브라우저가 없습니다` 와 `Chromium 설치`. 설치 확인 창에 Chrome for Testing 159.0.8154.6 등 경로, 약 25초에 끝남(586 MB). `실패만 다시 실행` 이 실패 2개만 다시 돌림. 실패한 테스트에 `Expected: "맥 점검 r5"`, `Received: "맥 점검 r4"`, 위치, 스크린샷 |
| 10 | Database Explorer: MySQL | 통과 | `MySQL 8.4.13 · TLS 꺼짐`. 비밀번호는 플러그인 비밀값으로 저장(`저장된 비밀번호가 있습니다`). 읽기 모드의 `CREATE TABLE` 은 보내지 않고 이유를 말함(`MySQL은 CREATE나 DROP 같은 문장을 실행하기 전에 스스로 커밋하기 때문에 …`). 쓰기 모드는 `이 쓰기를 실행할까요?` 승인 뒤 실행, INSERT 는 `트랜잭션이 열려 있습니다 … 118초 뒤 저절로 롤백됩니다` 에서 커밋. 한글이 그대로 나옴 |
| 11 | Database Explorer: PostgreSQL | 통과 | `PostgreSQL 16.16 · TLS 꺼짐`, `SELECT current_database(), 1+1` → `1행 · 6 ms` |
| 12 | Database Explorer: Redis | 통과 | `Redis 7.4.12 · TLS 꺼짐`. `찾기`(SCAN)로 `r4:greeting`(string), `r4:user`(hash), 둘 다 `만료 없음`. 해시 값 `name 맥 점검` 이 그대로 나옴 |
| 13 | 패널에서 클립보드로 복사 | 통과 | Database Explorer 에서 행을 고르고 `복사` → `1행을 복사했습니다`. macOS 클립보드에 `id\tnote\n1\t맥 점검`(TSV, 한글 그대로). 클립보드는 다시 비움 |
| 14 | 패널이 앱 테마를 따름 | 통과 | Vega 에서 패널 `--astera-bg #0a0a0a`, accent `#4c7ef3`, 글꼴 Geist. 앱을 Aurora 로 바꾸면 패널도 `#181b1a`, `#7ccba0`, IBM Plex Sans 로 앱과 같아짐. Vega 로 되돌려 둠 |
| 15 | 제거 | 통과 | `plugins remove` 가 비밀값(`r4token`)을 지우고 저장소(1,674 B)는 `kept` 로 남김. 다른 곳(로컬 카탈로그)에서 다시 설치하면 남긴 데이터를 지움(`keptDataDeleted: true`, 문서대로) |
| 16 | 업데이트와 백업 | 통과 | 로컬 카탈로그에 Mermaid 0.2.0 을 올리자 설정 버튼 이름이 `설정 · 플러그인 업데이트나 회수 소식` 으로 바뀌고 행에 `업데이트 있음: 0.2.0`. 승인 창에 `설치된 0.1.0 버전을 바꿉니다.` 바꾸기 전에 0.1.0 의 백업(`backups/…/0.1.0-…`)이 생기고 패널 초안이 그대로 남음 |
| 17 | 되돌리기 | 통과 | `plugins rollback` 은 `--restore-data` 나 `--keep-data` 없이는 거절하고 무엇이 일어나는지 설명함. `--restore-data --yes` 로 0.1.0 이 돌아옴 |
| 18 | 시작에 실패하는 업데이트 | 통과 | `activate()` 에서 throw 하는 `r4-health` 0.2.0 을 설치하자 3.3초 안에 3번 실패한 뒤 저절로 0.1.0 으로 돌아가고 이유(`activate threw: … (3 times in a row, each within 30 s of starting)`)가 남음 |
| 19 | 자동 업데이트 | 통과 | 자동 업데이트를 켜면 사람이 되돌아온 0.2.0 은 건너뛰고(`autoUpdateSkip`), 0.2.1 이 올라오자 0.1.0 → 0.2.1 로 저절로 업데이트. 상태 확인에 실패했던 r4-health 0.2.0 은 기다림: `0.2.0은(는) 전에 상태 확인에 실패해서 자동으로 설치하지 않습니다.` |
| 20 | 회수와 관리 중단 | 통과 | 카탈로그가 0.2.1 을 회수하자 Mermaid 가 꺼지고, 알림 하나 `Mermaid Editor 0.2.1 버전이 회수되어 꺼졌습니다`, 행에 회수 이유. 관리 중단된 r4-health 는 `관리 중단` 배지, 이유, `대체 플러그인: HTTP API Client` 를 보이고 꺼지지 않음 |
| 21 | Safe Mode 가 저절로 켜짐 | 통과 | Host 를 거듭 죽이자 10분 안의 안정되지 않은 시작 3번(52초 안)에 `safeMode: true`, 알림 `Safe Mode 가 켜졌습니다: 플러그인을 시작하는 동안 Host 가 계속 멈췄습니다`. 모든 플러그인이 멈춤. `safe-mode --off` 뒤 5초 안에 모두 돌아옴. 행의 영어 문구는 '찾은 것' 2 |
| 22 | 에이전트가 플러그인 도구를 씀 | 통과 | 개발용 앱의 Claude 세션이 `astera plugins tools` 와 `call` 로 Docker 의 `containers`(3개)를 읽음. `astera-r4-redis` 재시작은 `waiting-approval` 로 기다리고, 패널에 카드(요청한 곳 `r4 · Claude`, 정확한 명령 `docker --context desktop-linux restart …`, 마감 시각, `거절` / `실행`). 다른 화면으로 옮기면 Docker 레일 버튼에 점(`rail-dot`). `실행` 뒤 에이전트가 `outcome: done` 을 받고 컨테이너가 다시 시작됨 |
| 23 | 플러그인 만들기 | 통과 | `plugins init --template host`(package.json, index.mjs, README, LICENSE, SDK 0.4.0 고정), `validate`(문제 없음), `test`(starts, crash, denied, stops 모두 ok), `guide`(112줄), `registry-keygen`·`registry-validate`·`registry-sign`. 개발용 앱이 `~/.claude/skills/astera-plugin-authoring` 과 Codex 계정 폴더에 스킬을 둠. 단 `npm install` 은 실패('릴리스 전에 볼 것' 4) |
| 24 | Trivy, GitLab, Jira (계정 없이) | 통과 | Trivy 가 없으면 `Trivy 를 찾지 못했습니다. 설치하거나 플러그인 설정에 경로를 넣어 주세요.` GitLab·Jira 는 탭(`지켜보기·제안`, `MR·파이프라인`/`보고`, `연결`, `AI 에이전트`)과 빈 상태가 나옴 |
| 25 | Developer ID 서명과 공증 빌드 | 통과 | 이름을 바꿔(`AsteraMacCheck`, `io.github.parsingk.astera.maccheck`) `electron-builder --mac --universal`, 키체인 프로필 `astera-notary`: 8분 21초(공증 약 2분 포함). 앱 574 MB, dmg 234 MB, zip 232 MB. `spctl -a -vvv -t exec` → `accepted`, `source=Notarized Developer ID`. `stapler validate` 통과, `Notarization Ticket=stapled`, `flags=0x10000(runtime)`, x86_64+arm64, `codesign --verify --deep --strict` 통과, `syspolicy_check distribution` 통과. node-pty 의 `pty.node`·`spawn-helper` 도 runtime 서명 |
| 26 | 패키지한 앱 | 통과 | dev 프로필로 띄움. 패키지 안의 Host(`app.asar/out/main/host.js`)가 dev 프로필에서 일하고, 신뢰 플러그인 7개가 hardened runtime 아래 `plugin-host.js` 로 돎. CSP meta 있음, 렌더러에 `require`·`process`·`module` 없음, CSP 위반 0, 콘솔 오류 0. Docker·Database·HTTP 패널이 CSP 아래에서 그려짐. 패키지 CLI 로 Docker `containers` 도구 호출 됨. 공식 카탈로그에서 SonarQube Quality Gate 0.1.0 을 내려받아 설치(sha256 확인, `needs settings: serverUrl` 로 기다림). 아래 터미널이 Host 의 zsh 로 뜨고 `LC_CTYPE=en_US.UTF-8`, 한글 정상 |
| 27 | 패키지한 앱이 바꾼 `astera` 명령 되돌리기 | 통과 | 패키지한 앱이 `~/.local/bin/astera` 를 자기를 가리키게 바꾼 것을 끈 뒤 되돌림. `/Applications/Astera.app` 을 가리키는 것을 확인. 앱을 끈 뒤에도 Host 는 열린 터미널 세션 때문에 남았는데(문서대로 Host 는 앱보다 오래 삶), 그 셸을 끝내고 `host stop` 으로 끔 |

## 릴리스 전에 볼 것 (Mac 과 상관없음)

v1.5.7 릴리스 노트(`docs/release-notes/v1.5.7.md`)와 지금 공개된 것이 맞지 않습니다. 앱 코드의 버그는 아니지만, 이대로
내면 사용자가 노트에 적힌 것을 할 수 없습니다.

### 1. 공식 카탈로그에 플러그인이 9개가 아니라 3개입니다

노트는 "Nine are listed" 라고 쓰지만, 공식 카탈로그(sequence 3)에는 HTTP API Client, Mermaid Editor, SonarQube Quality
Gate 0.1.0 만 있습니다. Database Explorer, Docker Explorer, Playwright Testing, Trivy, GitLab, Jira 는 `plugin-*` 태그도
릴리스도 없습니다. 패널 복사(노트의 "can copy to the clipboard")를 보여 주는 Database Explorer 도 이 6개 안에 있습니다.

### 2. 공식 카탈로그의 플러그인이 '공식' 으로 표시되지 않습니다

인덱스의 어느 항목에도 `official: true` 가 없습니다. 그래서 카탈로그의 출처 필터에서 `공식` 을 고르면 `찾는 플러그인이
없습니다` 가 나오고, 세 플러그인은 `커뮤니티` 에만 나옵니다. 공식 배지도 없습니다. 화면은 플러그인마다 `p.official === true`
를 봅니다(`src/renderer/src/components/PluginCatalog.tsx:45`, `:219`). 카탈로그 자체가 공식이라는 표시(`catalog.official`)와는
따로입니다.

### 3. HTTP API Client 0.2.0 을 카탈로그에 올릴 수 없습니다

develop 의 0.2.0 은 에이전트 도구를 더하면서 `trusted` 가 되었고, 카탈로그의 0.1.0 은 `restricted-ui` 입니다. 레지스트리
저장소 사본에서 publish 를 미리 돌려 보면 이렇게 실패합니다.

```text
@astera-app/http-client is listed as restricted-ui, and this package is trusted: a new version keeps the trust level the catalog holds for the plugin
```

로컬 카탈로그에 넣어 보아도 `registry-validate` 가 같은 이유로 거절했습니다. 그래서 노트의 "agents can send through it with
your approval" 는 지금 설치할 수 있는 0.1.0 으로는 되지 않고, 0.1.0 에는 응답 복사 버튼도 없습니다. 같은 id 로 신뢰 수준을
바꾸는 길을 정하거나(규칙 예외, 새 id 등) 노트를 고쳐야 합니다. Mermaid Editor 0.2.0(패널 테마 따르기)도 아직 출시
전이고, publish 를 미리 돌려 보면 변경에 `sourceUrl removed` 가 들어 있습니다. 의도한 것인지 볼 만합니다.

### 4. `@astera-app/plugin-sdk` 0.4.0 과 `@astera-app/client` 0.8.0 이 npm 에 없습니다

npm 에는 plugin-sdk 0.3.2, client 0.7.0 까지만 있습니다(10:12 에 다시 확인). `astera plugins init` 은 SDK 를 0.4.0 으로
고정하므로, 노트대로 플러그인을 만들기 시작한 사람의 첫 `npm install` 이 실패합니다.

```text
npm error notarget No matching version found for @astera-app/plugin-sdk@0.4.0.
```

## 찾은 것 (작은 것)

### 1. Mermaid 의 SVG 내보내기를 세 번 눌러야 합니다

`SVG 내보내기` 를 누르면 Astera 의 파일 만들기 창이 뜹니다. 거기서 이름을 치고 `만들기` 를 누르는 사이 5초가 지나면, 패널
브로커가 클릭이 없었다고 보고(`NO_GESTURE: files.save needs a key press or click in the panel within the last 5 seconds`)
파일을 쓰지 않습니다. 패널에는 `파일에 쓰려면 SVG 내보내기 버튼을 한 번 더 누르세요.` 가 나오고, 한 번 더 눌러야 써집니다.
사람이 파일 이름을 치는 시간은 거의 늘 5초를 넘으므로, Astera 의 창에서 고른 것은 클릭으로 쳐 주는 편이 맞아 보입니다.
macOS 전용이 아닙니다.

**이후 고쳤습니다.** 사람이 Astera 의 창에서 파일을 고르거나 이름을 붙이면(`files.pick`, `files.create`), main 이 그 답을
그 패널의 클릭으로 칩니다. 그래서 뒤따르는 저장은 답한 때부터 5초 안이면 됩니다. 취소는 클릭으로 치지 않습니다
(`src/main/plugins/panelGuests.ts`). 이름을 짓는 데 20초가 걸려도 저장되고, 답한 뒤 5초가 지나거나 취소하면 여전히
`NO_GESTURE` 인지 보는 테스트를 더했습니다. `docs/plugin-api.md` 와 `docs/plugins.md` 의 클릭 규칙에도 적었습니다.

### 2. 한국어 화면에 영어 문구 2개

- 설정 › 플러그인의 각 행: `Safe Mode is on: no plugin runs` (`src/host/plugins/manager.ts:131` 의 `SAFE_MODE_REASON`,
  v1.5.6 부터 있었음).
- Mermaid 에서 파일 창이 떠 있을 때 한 번 더 누르면: `하지 못했습니다 (BUSY): Mermaid Editor is already asking you something`.

**Safe Mode 문구는 이후 고쳤습니다.** Host 가 플러그인의 `reason` 에 쓰는 Safe Mode 문장 두 개를
`src/core/plugins/safeModeReasons.ts` 로 옮겨 Host 와 앱이 함께 읽고, 설정 화면은 그 문장을 사람의 언어로 보여 줍니다
(`Safe Mode 가 켜져 있어 어떤 플러그인도 실행되지 않습니다.`). 같은 종류의 문장(Safe Mode 를 켤 때 이미 돌던 플러그인)도
4개 언어로 넣었습니다. CLI 는 전처럼 Host 의 영어 문장을 그대로 보여 줍니다. BUSY 문구는 Mermaid 패널의 것이라 그대로입니다.

### 3. `catalog-configure` 바로 뒤의 `catalog-install` 이 거절됩니다

카탈로그를 바꾼 직후에는 `CONFLICT: the catalog has no verified index yet; refresh it` 이고, `catalog --refresh` 를 한 번
해야 설치됩니다. 바꿀 때 한 번 읽어 두면 한 단계가 줄어듭니다.

**이후 고쳤습니다.** 다만 바꿀 때가 아니라, 설치하거나 세부 정보를 볼 때 읽습니다. 카탈로그를 설정하기만 해서는 아무 데도
연락하지 않는다는 원칙이 테스트로 지켜지고 있기 때문입니다. `catalog-install` 과 `catalog-inspect` 는 검증된 인덱스가
아직 없으면 새로 읽기와 똑같이(회수 처리까지) 한 번 읽고 이어 가며, 읽지 못하면 그 이유를 거절 문구에 넣습니다
(`src/host/plugins/manager.ts` 의 `readCatalogIfNone`). CLI 도움말과 `docs/plugins.md` 에도 적었습니다.

### 4. 폴더 설치에는 묶인 의존성이 따라오지 않습니다

`plugins install --path plugins/database-explorer` 는 `running` 이 되지만 설치된 폴더에 `node_modules` 가 없습니다
(`bundleDependencies` 인 mysql2, pg, @redis/client). 릴리스처럼 pack 한 tgz 로는 들어갑니다. 저장소의 플러그인을 폴더로
시험하는 사람에게 `npm ci` 를 먼저 하라고 안내하거나 install 이 알려 주면 좋겠습니다.

### 5. 로그에만 남는 것

- 개발용 앱과 패키지한 앱 모두, 시작할 때 `Error occurred in handler for 'files.list': Error: 허용되지 않은 경로입니다` 가
  남습니다. 화면에 드러나는 것은 없었습니다.
- 패키지한 앱의 main 이 `DEP0190` 경고(`Passing args to a child process with shell option true …`)를 냅니다.

### 6. dmg 에는 서명이 없습니다 (참고)

electron-builder 의 기본대로 dmg 자체는 서명하지 않고(`spctl … -t open` → `no usable signature`), 그 안의 앱이 공증되고
스테이플되어 있습니다. Gatekeeper 는 앱을 보므로 지금도 됩니다. dmg 도 서명하려면 `dmg.sign: true` 입니다.

## 하지 않은 것

- MCP 로 플러그인 도구 쓰기(`list_plugin_tools`, `call_plugin_tool`): 시험한 Claude 세션에 astera MCP 서버가 등록되어 있지
  않았습니다. CLI 경로만 했습니다.
- GitLab·Jira 실제 계정, SonarQube 서버, 이를 쓰는 Job 원천과 완료 검사(`could not tell`, `pending`): 계정과 서버가 없습니다.
- Trivy 가 설치된 상태의 스캔: 이 Mac 에 Trivy 가 없습니다.
- OpenCode 외부 에이전트: 설치되어 있지 않습니다.
- `rollback --keep-data`, 같은 곳에서 다시 설치해 남긴 데이터를 되찾기, Database Explorer 의 `에이전트용으로 저장`·구조
  내보내기·.sql 가져오기, Playwright trace 뷰어.
- 1.5.6 → 1.5.7 자동 업데이트: 릴리스 뒤에만 볼 수 있습니다(`docs/releasing.md` 의 확인 단계).
- 격리 속성(`com.apple.quarantine`)을 붙인 첫 실행 연습: 앱이 사람 화면에 뜨므로 하지 않았습니다. 대신 `spctl` 과
  `syspolicy_check distribution` 으로 서명과 공증을 봤습니다.
- 사람만 하는 것: 트랙패드, macOS 한글 입력기, 화면에 보이는 창의 Cmd+Q.

## 남은 것

- 결과 폴더 `~/astera-mac-check-2026-12-08`: 로그, 점검용 폴더(`work/r4`, `work/r4pw`), 패키지한 플러그인(`work/src`,
  `work/packs`), 로컬 카탈로그와 그 점검용 개인 키(`work/catalog`, `work/catalog-keys/r4main.pem`), 레지스트리 사본
  (`work/astera-plugins`, `work/pubout`), 시험용 플러그인(`work/plugins-r4`).
- `~/Library/Caches/ms-playwright`(586 MB): Playwright 패널이 설치한 Chromium.
- `~/.claude/skills/astera-plugin-authoring` 과 Codex 계정 폴더의 같은 스킬: 개발용 앱(1.5.7)이 둔 것입니다. 이 스킬은
  v1.5.7 에서 들어와, 설치된 Astera 1.5.6 은 두지 않습니다.
- dev 프로필(`~/Library/Application Support/astera-dev`): 플러그인 10개(공식 9개와 `r4-health`)는 남긴 데이터와 비밀값까지
  지웠고, 카탈로그는 공식 카탈로그로 되돌렸습니다. 감사 기록(`plugins/audit*.jsonl`)과 카탈로그 캐시 파일, r4 폴더의 세션
  기록은 남았습니다. 테마는 Vega 입니다.
- 지운 것: 패키지 빌드(`packaged/`), `AsteraMacCheck` 의 설정 파일, Docker 컨테이너 3개와 그 이미지(mysql:8.4,
  postgres:16-alpine, redis:7-alpine)와 익명 볼륨 3개. 원래 꺼져 있던 Docker Desktop 은 다시 껐습니다. `~/.local/bin/astera`
  는 되돌렸습니다.

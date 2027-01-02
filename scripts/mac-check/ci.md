# Mac에서 돌리는 자동 시험

GitHub에는 빌려 쓸 수 있는 Mac이 부족해서 1~2분짜리 시험이 20분씩 기다리거나 취소됐습니다. 그래서 macOS 시험은 GitHub 대신
이 Mac에서 돌리고, 결과를 GitHub의 그 커밋에 `mac check`라는 이름으로 남깁니다. Windows와 Linux 시험은 그대로 GitHub에서 돕니다.

이 Mac에서 연 Claude Code나 Codex 세션에게 "Mac 시험 돌려 줘"라고 해도 됩니다. 세션은 이 문서를 읽고 아래대로 합니다.

## 언제 돌리나요

- **앱을 릴리스하기 전**: 릴리스할 커밋이 `develop`에 올라간 뒤, 태그를 만들기 전에 돌립니다.
- **공식 플러그인만 릴리스하기 전**: 플러그인 태그를 만들기 전에 돌립니다. 플러그인 9개를 한 번에 봅니다.
- **macOS와 관련된 것을 고친 뒤**: 다른 사람이 보낸 PR도 합치기 전에 코드를 먼저 읽고, 그 커밋으로 돌립니다.

앱과 플러그인을 같은 커밋에서 함께 릴리스하면 한 번만 돌리면 됩니다.

## 준비물

- Node 24 (22.12 이상이면 돌아가지만, 릴리스 전에는 24로 돌립니다. Node 22는 GitHub의 Windows와 Linux에서 봅니다)
- Xcode Command Line Tools: `xcode-select --install`
- GitHub에 로그인된 `gh`: `gh auth login`. 결과를 커밋에 남길 때만 씁니다.
- 로그인된 화면. 화면이 잠겨 있지 않을 때 돌리세요.
- 디스크 여유 5GB쯤

## 돌리기

저장소 폴더에서:

```sh
git pull
node scripts/mac-check/ci.mjs
```

GitHub의 `develop` 최신 커밋을 시험합니다. 다른 커밋은 뒤에 적습니다. 그 커밋이 GitHub에 올라가 있어야 합니다.

```sh
node scripts/mac-check/ci.mjs 1a2b3c4
```

`~/astera-mac-ci`에 저장소를 따로 받아서 돌리므로, 저장소 폴더에서 고치던 파일은 시험에 섞이지 않고 그대로 있습니다.
도는 동안에는 Mac이 저절로 잠자기에 들어가지 않습니다.

## 하는 일

| 줄 | 하는 일 |
|---|---|
| `install`, `typecheck`, `tests`, `build` | GitHub의 `build` 작업과 같은 `npm ci`, 타입 검사, 전체 테스트, 빌드 |
| `MCP over HTTP` | 빌드한 명령으로 Host를 켜서 MCP로 접속 |
| `agent workspace` | 에이전트가 앱을 화면 뒤에서 띄우는 기능을 실제로 실행 |
| `plugins` | 공식 플러그인을 모두 빌드하고 검사해서 묶음 |
| `plugins on develop` | 이 커밋의 Astera에 플러그인을 설치하고, 켜고, 시험하고, 지움 |
| `plugins on v…` | 플러그인이 지원한다고 적은 가장 낮은 Astera 버전에서 같은 일을 함 |

줄마다 `PASS`, `FAIL`, `SKIP`이 붙습니다. `SKIP`은 아직 릴리스되지 않은 버전이라 돌려 볼 수 없었다는 뜻이고, 통과로 치지
않습니다. 그 버전을 릴리스한 뒤에 한 번 더 돌리세요.

## 결과

- 마지막 줄이 `success`면 통과입니다. 커밋 주소도 함께 나오고, GitHub의 그 커밋에 `mac check`가 초록색으로 보입니다.
- `FAIL`이면 바로 아래에 이유와 기록 파일 위치가 나옵니다. 기록은 `~/astera-mac-ci/logs/<커밋>`에 있습니다.
- 고친 뒤에는 `develop`에 올리고 다시 돌립니다. 같은 커밋을 다시 돌리면 새 결과가 앞의 결과를 대신합니다.

GitHub에 남기는 것은 macOS 버전, 칩 종류, Node 버전, 실패한 줄의 이름뿐입니다. Mac 이름과 사용자 이름은 남기지 않습니다.

## 건드리지 않는 것

- 설치된 Astera와 그 프로필, 돌고 있는 세션과 Host
- Claude Code, Codex, `~/.ssh`, 키체인의 로그인 정보
- 고치던 저장소 폴더의 파일과 `node_modules`

Astera의 탭 안에서 돌려도 됩니다. 그 세션의 환경 변수와 GitHub 로그인 값은 시험에 넘기지 않습니다.

## 세션에게

- 셸 도구가 기다리는 시간보다 오래 걸립니다. 백그라운드로 돌리고 끝나면 결과를 봅니다.
- 끝나면 어느 커밋이 통과했는지, 실패했으면 어느 줄이 왜 실패했는지 사람에게 말합니다. `SKIP`도 빼지 말고 말합니다.
- 실패하면 기록부터 읽고 원인을 찾습니다. 시험을 빼거나 건너뛰게 해서 통과시키지 않습니다.
- 고친 것을 push하거나 태그를 만드는 일은 사람에게 먼저 묻습니다.
- `scripts/app-check/flow.mjs`는 이 Mac에서 돌리지 않습니다. 아래에 이유가 있습니다.

## iPhone 앱

모바일 앱의 iPhone 쪽은 Mac에서만 만들 수 있습니다. 이 명령은 앱을 시뮬레이터용으로 만들고, 연결·열쇠·저장이 약속대로 되는지
시험하고, 화면마다 사진을 찍습니다. `apps/mobile`이나 `packages/mobile-client`를 고쳤을 때 돌립니다. 위의 `ci.mjs`와는 따로이고,
결과를 GitHub에 남기지 않습니다.

**준비물**: Xcode 26.4 이상과 iOS 시뮬레이터(`xcodebuild -downloadPlatform iOS`), CocoaPods(`brew install cocoapods`), Node 24,
디스크 여유 20GB쯤. Apple 계정으로 로그인하지 않아도 됩니다.

고치던 저장소 폴더와 섞이지 않게 폴더를 따로 만들어 돌립니다. `<가지>`에는 시험할 가지를 적습니다.

```sh
git fetch origin
git worktree add --detach ~/astera-iphone origin/<가지>
cd ~/astera-iphone
node scripts/mac-check/mobile.mjs
```

새로 올라온 것을 다시 시험할 때는 그 폴더에서 `git fetch origin && git checkout --detach origin/<가지>`를 한 뒤 돌립니다.

| 줄 | 하는 일 |
|---|---|
| `packages`, `project`, `pods` | 필요한 패키지를 받고 Xcode 프로젝트를 만듦 |
| `simulator`, `build` | 시험용 iPhone 시뮬레이터를 새로 만들고 앱을 빌드 |
| `proof` | 앱을 켜고 시험용 컴퓨터와 연결해 하나씩 확인. 확인마다 `OK`나 `FAILED`가 붙음 |

- 마지막에 `통과했습니다`가 나오면 됩니다. 화면 사진은 `~/astera-iphone/out/iphone/pictures`에, 기록은 그 옆 `logs`에 있습니다.
- 사진과 시험에 나오는 컴퓨터, Job, 대화는 모두 지어낸 것입니다. 이 Mac의 이름이나 프로젝트는 나오지 않습니다.
- 시뮬레이터 창은 뜨지 않고, 만든 시뮬레이터는 끝나면 지웁니다. 이 Mac의 Astera, 로그인, 다른 시뮬레이터는 건드리지 않습니다.
- 다 끝나면 `git worktree remove --force ~/astera-iphone`으로 지웁니다.

시뮬레이터로는 볼 수 없어서 실제 iPhone에서 봐야 하는 것이 셋 있습니다. 로컬 네트워크 접근을 허용하지 않았을 때의 안내,
열쇠를 Secure Enclave에 만드는 것, Face ID나 암호로 앱 잠금을 푸는 것입니다.

세션이 돌릴 때도 백그라운드로 돌립니다. `FAIL`이나 `FAILED`가 나오면 기록을 읽고 `apps/mobile/modules/astera-link/ios`부터 봅니다.
고친 것은 커밋해서 사람에게 보여 주고, push는 먼저 묻습니다.

## GitHub에 남은 Mac 작업

- **릴리스의 `macos`**: 배포할 macOS 앱을 만들고 서명합니다. 서명 열쇠가 GitHub에만 있고, 파일의 출처 기록도 GitHub에서 만든
  것이어야 남습니다. 만든 앱을 켜 보는 확인(`scripts/packaged-app.mjs`)도 여기서 합니다.
- **CI의 `app-macos`**: 앱을 띄워 원격 컴퓨터에 연결하고 끝까지 써 봅니다. `~/.ssh/config`와 Astera 프로필을 바꾸고 창을
  화면에 띄우기 때문에, 쓰고 버리는 컴퓨터에서만 돌립니다. 평소에는 돌지 않고, macOS에서 원격 연결 화면을 고쳤을 때
  `gh workflow run ci.yml --ref <가지> -f mac_app=true`로 켭니다.

## 정리

`~/astera-mac-ci`는 다음에 다시 쓰므로 두면 더 빨리 끝납니다. 지우려면 저장소 폴더에서:

```sh
rm -rf ~/astera-mac-ci
git worktree prune
```

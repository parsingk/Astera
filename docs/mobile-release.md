# 모바일 앱 출시

Google Play와 App Store에 올릴 앱을 만들고 등록하는 순서입니다. 스토어에 적을 글은 [mobile-store](mobile-store) 폴더에 언어별로
있고, 심사자에게 전할 영어 글은 [mobile-store/review.md](mobile-store/review.md)에 있습니다.

App Store에 `Astera`라는 앱이 이미 있어서 두 스토어에는 `Astera Mobile`로 등록합니다. 설치한 뒤 기기의 홈 화면에 보이는 이름은
`Astera`입니다.

서명 키, Apple 인증서, 비밀번호는 출시하는 사람만 가집니다. 저장소에 넣지 않고, 명령에 직접 적거나 세션에 알려 주지도 않습니다.

## 출시 순서

1. 두 스토어에 올려 내부 테스트와 TestFlight로 실제 기기에서 확인합니다.
2. 두 스토어에 심사를 넣습니다. 승인되어도 바로 공개되지 않게, Google Play는 **관리형 게시**를 켜고 App Store는 **수동 출시**를 고릅니다.
3. 둘 다 승인되면 PC 앱을 먼저 릴리스합니다. 이 릴리스에서 `src/core/remote/phonesReleased.ts`의 `PHONES_RELEASED`를 `true`로 바꿉니다.
   그 전까지 배포된 PC 앱에는 모바일 설정이 보이지 않습니다. 심사를 기다리는 동안 PC 앱을 릴리스할 일이 있으면 `false`로 둡니다.
   PC 앱의 릴리스 방법은 [releasing.md](releasing.md)에 있습니다.
4. PC 앱이 공개되면 두 스토어에서 앱을 공개합니다. Google Play는 일부 사용자부터 단계적으로 늘립니다.
5. 스토어에서 앱을 받을 수 있게 되면 README와 astera.run에 모바일 앱과 스토어 링크를 넣습니다. astera.run의 비교 페이지에는 모바일
   클라이언트가 없다고 적혀 있으니 함께 고칩니다.

## 올릴 때마다: 버전과 번호

- 버전은 `apps/mobile/app.config.ts`의 `version`과 `apps/mobile/package.json`의 `version`입니다. 둘이 같아야 합니다.
- 번호는 `apps/mobile/app.config.ts`의 `BUILD`입니다. 두 스토어가 함께 쓰고, **올릴 때마다 1씩 올립니다.** 스토어는 한 번 받은 번호를
  다시 받지 않습니다.
- 바꾼 것을 커밋한 뒤에 만듭니다. 커밋하지 않은 파일이 있으면 아래 두 명령은 앱을 만들지 않습니다.

## Android

### 업로드 키 만들기(처음 한 번)

PowerShell에서 실행합니다. 비밀번호와 이름은 실행하면 묻습니다.

```powershell
& "$env:JAVA_HOME\bin\keytool.exe" -genkeypair -v -keystore '<키 파일을 둘 곳>\astera-upload.jks' -alias astera-upload -keyalg RSA -keysize 2048 -validity 10000
```

키 파일과 비밀번호는 저장소 밖에 따로 보관합니다. 잃어버리면 Play Console에서 업로드 키 재설정을 요청해야 합니다.

### 만들기

```bash
node scripts/mobile-release/android.mjs
```

JDK 17과 Android SDK가 필요하고, `JAVA_HOME`과 `ANDROID_HOME`에 그 폴더가 적혀 있어야 합니다. `out/mobile-release`에
`astera-<버전>-<번호>-<커밋>.aab` 파일이 생깁니다. 이 파일은 아직 서명되지 않았습니다.

### 서명하고 올리기

명령이 끝나면 서명하는 명령이 나옵니다. `<키 파일>`과 `<키 별칭>`만 바꿔 PowerShell에서 실행하고, 서명된 파일을 Play Console에 올립니다.
처음 올릴 때 **Play 앱 서명**을 사용합니다. 배포용 키는 Google이 보관하고, 위의 키는 올리는 사람을 확인하는 데만 씁니다.

## iPhone

Mac에서 합니다. Xcode 26.4 이상과 CocoaPods가 필요하고, Xcode의 설정에서 Apple 개발자 계정으로 로그인되어 있어야 합니다. 팀 ID는
developer.apple.com의 Membership details에 있는 10자리입니다.

```sh
node scripts/mobile-release/iphone.mjs --team <팀 ID>
```

`out/mobile-release`에 `.xcarchive`가 생깁니다. 앱 식별자 `run.astera.app`과 인증서가 계정에 없으면 이때 Xcode가 만듭니다.
처음이라면 여기까지 한 뒤 App Store Connect에서 앱을 등록하고, 끝에 `--upload`를 붙여 다시 실행합니다.

```sh
node scripts/mobile-release/iphone.mjs --team <팀 ID> --upload
```

App Store Connect로 보내는 것은 `--upload`를 붙였을 때뿐입니다. 만든 파일은 Xcode의 Organizer에서 올려도 됩니다.

## 스토어 사진

사진은 앱 안의 예시를 다크 모드로 찍습니다. 실제 PC나 프로젝트의 이름은 나오지 않습니다. 네 언어로 일곱 장씩 `store-<언어>-<번호>-<화면>.png`라는
이름으로 남습니다.

- **iPhone**: Mac에서 `node scripts/mac-check/mobile.mjs --store`를 실행하면 `out/iphone/pictures`에 생깁니다. App Store가 받는 가장
  큰 화면(Pro Max)으로 찍습니다. 앱을 시험하는 명령이라 다른 화면 사진도 함께 생깁니다.
- **Android**: 에뮬레이터에서 `apps/mobile/proof/drive.mjs`를 `--shots <폴더>`와 함께 돌리면 생깁니다.

Google Play에는 사진 2~8장, 아이콘(512x512), 대표 그림(1024x500)이 필요합니다. App Store에는 언어마다 1~10장을 올립니다.

## 심사용 영상

- **Google Play**: 포그라운드 서비스를 신고할 때 영상 링크를 넣습니다. PC와 연결하고, 앱을 닫은 뒤 질문 알림을 받아 답하는 장면이
  있어야 합니다.
- **App Store**: 실제 iPhone으로 찍습니다. PC의 QR 코드를 카메라로 읽어 연결하고, Job을 열어 질문에 답하는 장면까지 담습니다.
  TestFlight로 확인할 때 함께 찍어 두면 됩니다. PC 화면에 다른 프로젝트나 개인 정보가 보이지 않게 합니다.

## Google Play에 적을 것

| 항목 | 답 |
|---|---|
| 앱 이름, 간단한 설명, 자세한 설명 | [mobile-store](mobile-store)의 언어별 글 |
| 카테고리 | 도구 |
| 개인정보처리방침 | `https://astera.run/ko/privacy/`(한국어), `https://astera.run/privacy/`(그 밖) |
| 로그인 세부정보 | 일부 기능이 제한됨. 계정 없이 `review.md`의 Sign-in details를 영어 그대로 안내로 추가 |
| 광고 | 없음 |
| 데이터 보안 | 수집하거나 공유하는 데이터 없음. 아래 설명 참고 |
| 포그라운드 서비스 | `connectedDevice`. `review.md`의 Foreground service와 위의 영상 |

**데이터 보안의 근거.** 앱이 보내는 정보는 사용자의 PC로만 가고, 모바일 기기와 PC만 풀 수 있게 암호화됩니다. Google은 개발자를 포함해
중간의 누구도 읽을 수 없는 종단 간 암호화 데이터를 수집에서 제외합니다. 이 앱이 여기에 해당한다는 것은 정책을 읽고 내린 판단이며,
Google의 확인을 받은 것은 아닙니다.

## App Store에 적을 것

| 항목 | 답 |
|---|---|
| 이름, 부제, 홍보 문구, 설명, 키워드 | [mobile-store](mobile-store)의 언어별 글 |
| 카테고리 | 개발자 도구 |
| 개인정보 처리방침 URL, 지원 URL | 위의 방침 주소, `https://github.com/parsingk/Astera/issues` |
| 앱이 수집하는 개인정보 | 데이터를 수집하지 않음 |
| 로그인 정보 | 로그인 필요 없음 |
| 심사 메모와 첨부 | `review.md`의 App Review notes와 위의 영상 |
| 암호화 | 묻지 않습니다. 운영체제의 암호화만 쓴다고 앱 안에 적혀 있습니다. |

**처음 심사를 넣기 전에** `review.md`의 질문을 App Review에 보냅니다. Apple의 심사 지침 2.1(a)는 로그인 계정 대신 데모 모드를 쓰려면 먼저
Apple의 승인을 받으라고 합니다. 이 앱에는 계정이 없지만 심사자가 같은 기준을 댈 수 있어 미리 묻습니다.

**Apple이 VPN 기능이 있는지 물으면** `review.md`의 A reply to App Review about VPN을 답장으로 보내고, 심사 메모에 NO VPN FUNCTIONALITY 문단을
넣습니다. 앱에는 VPN 기능이 없습니다. 연결 안내에 VPN이라는 말이 있어 자동 검사가 묻는 것이고, 빌드를 새로 올리라는 요청은 아닙니다.

## 내부 테스트와 TestFlight에서 볼 것

에뮬레이터와 시뮬레이터로는 볼 수 없는 것입니다. Android와 iPhone에서 하나씩 확인합니다.

이때 배포된 PC 앱에는 아직 모바일 설정이 없습니다. 연결할 PC에서는 이 저장소의 `develop`을 받아 `npm ci`와 `npm run dev`로 PC 앱을
켭니다. 설치한 앱과는 다른 프로필(`astera-dev`)을 쓰므로 시험할 프로젝트와 계정을 그 앱에 따로 추가해야 합니다.

- [ ] 첫 화면의 ‘PC 없이 둘러보기’가 열리고, 그 뒤에 실제 PC와 연결하면 예시가 사라짐
- [ ] 같은 Wi-Fi에서 QR 코드로 연결. iPhone은 로컬 네트워크 접근을 허용하지 않았을 때의 안내도 확인
- [ ] VPN으로 집 밖에서 연결
- [ ] 지문과 Face ID로 앱 잠금 해제
- [ ] 화면을 끈 동안 오는 알림. iPhone은 iOS가 정하는 때에 가끔 확인하므로 늦게 오거나 오지 않을 수 있음
- [ ] 하룻밤 두었을 때의 배터리 사용량
- [ ] 영상과 이미지 저장
- [ ] App Store 심사용 영상 찍기

## 세션에게

- 키 만들기, 서명, 업로드, 스토어 양식 입력은 사람이 합니다. 키 파일과 비밀번호를 묻거나 읽지 않습니다.
- `--upload`는 사람이 직접 실행합니다.
- 스토어 글을 고치면 네 언어를 함께 고칩니다. 글자 수는 `scripts/mobile-release/store.test.mjs`가 셉니다.
- 앱이 저장하거나 보내는 정보가 달라지면 astera.run의 개인정보 처리방침과 위의 두 표도 고칩니다.

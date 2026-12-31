# The Astera app

Astera on a phone: the Jobs and the conversations of the computers it is paired with. Android first, then iPhone. What it does
that is no screen is `packages/mobile-client`; here are the screens and the native half that client needs.

| Folder | What is in it |
| --- | --- |
| `src/app` | the screens, as expo-router names them |
| `src/platform.ts` | the client's `Platform`, over the native module |
| `modules/astera-link` | the native module: a TLS 1.3 connection to a pinned key, keys that stay in the phone's key store, the app's own records, the network, the phone's own lock and what covers the app while it is away, the player of a video, what is saved to the phone, its notices, and what keeps the connection while the app is off the screen |
| `proof` | that native half, held to what the client counts on, on a phone; and a walk through the screens, for a picture of each |
| `stage` | two made-up computers, for `proof` and for a look at the app: no agent runs, and nothing on a picture is anybody's |
| `plugins` | what the made Android and Xcode projects have that Expo has no setting for |
| `assets/logo` | the originals of the icons in `assets`, which are these at 1024 by 1024 |

`android/` and `ios/` are made by `npx expo prebuild` and are not in the repository: a change belongs in `app.config.ts`,
`plugins` or `modules`.

It has its own `package.json` and lock file, and takes no package from the desktop app's `node_modules`. It takes
`packages/mobile-client` and the few files of `src/core` that client uses, by their paths (`metro.config.js`).

## Building it for Android

A JDK 17 and an Android SDK with `platforms/android-37.0`, `build-tools/37.0.0`, `ndk/27.1.12297006` and `cmake/3.22.1`, named by
`ANDROID_HOME`. Then, from this folder:

```bash
npm ci
npx expo prebuild --platform android --no-install
cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
```

On Windows, keep the repository's path short: ninja opens no path over 260 letters.

## Building it for iPhone

On a Mac, with Xcode 26.4 or later and CocoaPods:

```bash
npm ci
npx expo prebuild --platform ios --no-install
cd ios && pod install
```

`ios/Astera.xcworkspace` then opens in Xcode. For the simulator, `node scripts/mac-check/mobile.mjs` from the repository's root
does all of it, and the checks below.

## Notices

What a phone tells its person of is chosen from one list, the computer's `activity-list`, by the client (`ComputerView.news`):
one notice for one Job or session, never of what happened before the phone was paired or over a day ago. `src/lib/notices.ts` says
it, and `src/notices.ts` is where that meets the phone. No push service is in it, so a notice comes only over a connection:

- **Android** keeps the connection with a foreground service (`connectedDevice`) while a computer is paired, notices are
  allowed and the person has it on. The notice of that service is always there; React Native runs with no window.
- **iPhone** says it at once while the app is open. Closed, it looks now and then, when iOS lets it (`BGAppRefreshTask`), so a
  notice may come late or, where the person closed the app by hand, not at all.

A notice carries no name and no words of the work until the person turns that on, and never a command.

## For a screen reader and large text

`src/access.test.ts` reads every screen for what can be told from its source: a role and a name on all that is pressed, headings,
no text held to a size. `Live` (`src/ui/Live.tsx`) is for what comes up by itself, which React Native reads out on Android only.
`Text` gives twice the lines to what is cut in large text, and `useLarge()` says when what stands side by side goes one above
another. What can be pressed is 44 by 44 at least.

## Checking it

```bash
npm run typecheck
npm run bundle          # both platforms' JavaScript, and that every import is found
```

The native half is checked on a phone, an emulator or a simulator. `EXPO_PUBLIC_PROOF=1` while building puts `proof/` in the
app's place, and this installs it, answers it and prints a line for each case. It needs the repository's own `npm ci` too, for
`stage/`.

```bash
node proof/drive.mjs --app <file.apk> --device <serial> --adb <file>       # Android
node proof/drive.mjs --app <Astera.app> --device <udid>                    # iPhone simulator
```

`--hold` in the place of the other cases checks notices and the connection off the screen, some of it in the phone's deep sleep: five
minutes and more. A phone of a person's own is only turned off for a minute, and not restarted.

`--shots <folder>` then goes through the screens, dark, light and in large text, and leaves a picture of each. On a phone of a
person's own, how it looks, its network and its lock are left as they are, and one that has the app already is not touched. An
emulator is given a PIN for the cases of the lock, and rid of it.

`node stage/index.mjs up` starts the made-up computers alone. `node stage/index.mjs offer` makes a pairing code, and the other
commands are in `stage/stage.ts`.

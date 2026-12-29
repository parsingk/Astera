# The Astera app

Astera on a phone: the Jobs and the conversations of the computers it is paired with. Android first, then iPhone. What it does
that is no screen is `packages/mobile-client`; here are the screens and the native half that client needs.

| Folder | What is in it |
| --- | --- |
| `src/app` | the screens, as expo-router names them |
| `src/platform.ts` | the client's `Platform`, over the native module |
| `modules/astera-link` | the native module: a TLS 1.3 connection to a pinned key, keys that stay in the phone's key store, the app's own records, the network |
| `proof` | that native half, held to what the client counts on, on a phone |
| `plugins` | what the made Android project has that Expo has no setting for |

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

## Checking it

```bash
npm run typecheck
npm run bundle          # both platforms' JavaScript, and that every import is found
```

The native half is checked on a phone or an emulator. `EXPO_PUBLIC_PROOF=1` while building puts `proof/` in the app's place, and
`node proof/drive.mjs --apk <file> --adb <file> --device <serial>` installs it, answers it and prints a line for each case.
With `--cli "<an astera of a scratch profile that lets phones in>"` it also pairs there and reads its lists.

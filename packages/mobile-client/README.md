# The mobile client

What the Astera phone app does that is no screen and not native: pairing from a QR code, signing in, keeping its lists
current, and changes that never run twice. The app and a later web page sit on the same code.

It has no Node, no DOM and no React. What it needs of the device (a pinned TLS socket, a key it never sees, a small private
store, a clock) comes in as one `Platform` (`src/platform.ts`). It imports the few files of `src/core` that the computer uses
too, and nothing else of the app (`src/fence.test.ts`).

It is not published. Its tests run with the app's: `npx vitest run packages/mobile-client`.

# The mobile client

What the Astera phone app does that is no screen and not native: pairing from a QR code, signing in, keeping its lists
current, and changes that never run twice. The app and a later web page sit on the same code.

It has no Node, no DOM and no React. What it needs of the device (a pinned TLS socket, a key it never sees, a small private
store, a clock) comes in as one `Platform` (`src/platform.ts`). It imports the few files of `src/core` that the computer uses
too, and nothing else of the app (`src/fence.test.ts`).

```ts
const client = createMobileClient({ platform, version, os: 'android' })
await client.load()                                   // once, before anything else
client.on(render)                                     // something of client.computers() changed
const { done, cancel } = client.pair(qrText, 'Pixel', showStep)

const [computer] = client.computers()
computer.state                                        // of the connection, never of the work there
computer.jobs.value                                   // what was read last, with `readAt`, `kept` and `problem`
const { end } = computer.run('sessions-send', { id, text })
await end                                             // done, refused, answered-before, not-sent, not-landed or lost
const talk = computer.conversation(id, showTurns)     // until talk.close()
await computer.read('tasks-result', { id }, taskResult) // once: { value } or { problem }, and kept nowhere
await computer.read('tasks-media', { id }, taskOutputs) // the videos and images a Task made, by name
await computer.read('tasks-media-chunk', { id, file, offset, length }, outputPiece) // one piece of one of them
```

`client.remove(id)` asks the computer to forget this phone too, and says whether it did (`told`). `client.forget()` drops the names
and states kept of every computer, and stays paired.

A file is read in pieces of any length up to 4 MiB; the app asks for 512 KiB, two at a time. Each names the version it is
of (`identity`, `size`, `mtimeMs`), and pieces of two versions are never one file. What puts pieces together, plays and
saves them is the app's (`apps/mobile/src/lib/film.ts`, `lib/save.ts`).

A change is never sent again by itself. `not-sent` and `not-landed` mean that nothing was done; `lost` means that nobody can tell.

`load()` rejects where the store could not be read: call it again, since no computer can be paired until it was. A computer whose
state is `ended` with `not-paired` says nothing more to what a screen has open of it: close the conversation and show none of it.
What a callback of the screen throws goes to `platform.broke` and ends nothing here.

It is not published. Its tests run with the app's: `npx vitest run packages/mobile-client`.

/**
 * Asks before the app quits with files not saved, this computer's or a server's (the renderer counts both and sends
 * the number, `app.unsaved`). Every way out goes through `confirm`: before-quit (Cmd+Q, the Dock, the tray, the update
 * gate's Quit), the Linux window close, the two paths that end the Host's sessions first, and the automatic update's
 * install. One answer covers one quit: a quit passes before-quit, a window close and an install's own before-quit in a
 * few seconds, and none of them asks again. It lasts AGREED_MS, so a quit that never happened (an install refused) does
 * not carry the agreement to the next one.
 *
 * `held` is true while the latest attempt was refused: the other before-quit listeners (leaving.ts, the Host's
 * replacement rule, the Slack and log cleanup) stand aside then, so a cancelled quit leaves the app as it was.
 */
export const AGREED_MS = 30_000

export type QuitGuard = {
  /** How many open files are not saved, as the renderer last said */
  setUnsaved(n: number): void
  /** How to ask: true to quit. Until it is set (before the window exists) nothing is held. */
  setAsk(ask: (count: number) => boolean): void
  /** True when the quit may go on: nothing unsaved, agreed a moment ago, or the person agrees now. */
  confirm(): boolean
  /** Whether the latest attempt was refused */
  held(): boolean
}

export function createQuitGuard(now: () => number = Date.now): QuitGuard {
  let unsaved = 0
  let ask: ((count: number) => boolean) | null = null
  let agreedAt: number | null = null
  let refused = false
  return {
    setUnsaved(n) {
      unsaved = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
    },
    setAsk(a) {
      ask = a
    },
    confirm() {
      refused = false
      if (unsaved === 0 || ask === null) return true
      if (agreedAt !== null && now() - agreedAt < AGREED_MS) return true
      if (ask(unsaved)) {
        agreedAt = now()
        return true
      }
      agreedAt = null
      refused = true
      return false
    },
    held: () => refused
  }
}

/** The app's one guard: index.ts sets how it asks, ipc.ts feeds it the count and checks it before its own steps. */
export const quitGuard = createQuitGuard()

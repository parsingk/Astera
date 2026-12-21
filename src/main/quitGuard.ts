/**
 * Asks before the app quits with files not saved, this computer's or a server's (the renderer counts both and sends
 * the number, `app.unsaved`). Every way out goes through it: before-quit (Cmd+Q, the Dock, the tray, the update gate's
 * Quit), the Linux window close, the two paths that end the Host's sessions first, and the automatic update's install.
 *
 * **The main process never waits on the question.** A synchronous message box would hold every IPC answer, timer and
 * relayed byte while it is open (found on the real app: the debugging port itself stopped answering). An event that must
 * be answered now (before-quit, a window close) is stopped with `pass`, the question goes up, and when the person agrees
 * `again` does that quit once more. A path that can wait (an install, ending the Host's sessions) awaits `confirm`.
 *
 * One answer covers one quit: a quit passes before-quit, a window close and an install's own before-quit in a few
 * seconds, and none of them asks again. It lasts AGREED_MS, and ends sooner when something new is left unsaved (more
 * files, or typing again), so a quit that never happened (an install refused) does not carry the agreement over to edits
 * nobody was asked about. A question that fails to show keeps the app: losing files is the worse mistake.
 *
 * Typed text reaches the renderer's buffers up to a second late (editCoalescer.ts), so while an editor holds text back
 * (`setEditing`) there is something unsaved even when the count says 0.
 *
 * When a path that waits (`confirm`: an install, ending the Host's sessions, a relaunch) shares the question with a
 * stopped event, a yes is that path's to act on: the event is not done again, or it would quit before the install or the
 * retire it is waiting for.
 *
 * `held` is true while the latest stop is in force: the other before-quit listeners (leaving.ts, the Host's replacement
 * rule, the Slack and log cleanup) stand aside then, so a stopped quit leaves the app as it was.
 */
export const AGREED_MS = 30_000

export type QuitGuard = {
  /** How many open files are not saved, as the renderer last said */
  setUnsaved(n: number): void
  /** Whether an editor holds typed text back, as the renderer last said */
  setEditing(busy: boolean): void
  /** How to ask: resolves true to quit. Until it is set (before the window exists) nothing is stopped. */
  setAsk(ask: (count: number) => Promise<boolean>): void
  /** For an event answered now: true lets it through; false stops it, the question is up, and `again` runs if the
   *  person agrees. */
  pass(again: () => void): boolean
  /** For a path that can wait: true to go on with the quit. */
  confirm(): Promise<boolean>
  /** Whether the latest event was stopped */
  held(): boolean
}

export function createQuitGuard(now: () => number = Date.now): QuitGuard {
  let unsaved = 0
  let editing = false
  let ask: ((count: number) => Promise<boolean>) | null = null
  let agreedAt: number | null = null
  let stopped = false
  /** The question on screen: a second quit while it is open waits for the same answer instead of asking again. `waited`
   *  says a path that acts on its own yes (`confirm`) is among those waiting. */
  let question: { answer: Promise<boolean>; waited: boolean } | null = null
  const nothing = (): boolean => unsaved === 0 && !editing
  const free = (): boolean => nothing() || ask === null || (agreedAt !== null && now() - agreedAt < AGREED_MS)
  const askOnce = (asker: (count: number) => Promise<boolean>): { answer: Promise<boolean>; waited: boolean } => {
    if (question) return question
    const open = {
      answer: asker(Math.max(unsaved, 1)).then(
        (yes) => {
          question = null
          agreedAt = yes === true ? now() : null
          return yes === true
        },
        () => {
          question = null
          agreedAt = null
          return false
        }
      ),
      waited: false
    }
    question = open
    return open
  }
  return {
    setUnsaved(n) {
      const next = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
      if (next > unsaved) agreedAt = null
      unsaved = next
    },
    setEditing(busy) {
      if (busy && !editing) agreedAt = null
      editing = busy
    },
    setAsk(a) {
      ask = a
    },
    pass(again) {
      stopped = false
      if (free() || ask === null) return true
      stopped = true
      const open = askOnce(ask)
      void open.answer.then((yes) => {
        if (yes && !open.waited) again()
      })
      return false
    },
    confirm() {
      if (free() || ask === null) return Promise.resolve(true)
      const open = askOnce(ask)
      open.waited = true
      return open.answer
    },
    held: () => stopped
  }
}

/** The app's one guard: index.ts sets how it asks, ipc.ts feeds it the count and checks it before its own steps. */
export const quitGuard = createQuitGuard()

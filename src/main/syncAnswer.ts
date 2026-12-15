/** Answers an `ipcRenderer.sendSync` once asynchronous work settles.
 *
 *  Electron replies to a synchronous message when its `returnValue` is set, and the sender stays blocked until
 *  then, so setting it later is allowed. From Electron 44 the clipboard calls main makes return promises, while
 *  the terminal's key handler still needs its answer synchronously (preload/index.ts clipboard). The fallback
 *  covers a failure: a reply that never comes would keep the sender frozen until main's next garbage collection
 *  (main/ipcGuard.ts). */
export function answerSyncWhenSettled<T>(e: { returnValue?: unknown }, work: () => Promise<T>, fallback: T): void {
  Promise.resolve()
    .then(work)
    .then(
      (value) => {
        e.returnValue = value
      },
      () => {
        e.returnValue = fallback
      }
    )
}

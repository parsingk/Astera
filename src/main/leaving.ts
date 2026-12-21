/** Something that says it is about to end the app: Electron's `app` and its `autoUpdater`, or a test's EventEmitter. */
type Emits<E extends string> = { on(event: E, listener: () => void): unknown }

/**
 * Whether this app is on its way out, which is what lets the main window's close through instead of hiding it to the
 * tray (index.ts). Two events say so. `before-quit` is the usual one. `before-quit-for-update` is the other, and on
 * macOS the only one in time: autoUpdater.quitAndInstall closes every window first and emits `before-quit` only after
 * they are all closed (Electron's docs on both events). A guard that waited for `before-quit` hid the window instead,
 * so nothing quit and the update never went in (1.5.6 -> 1.5.7, 2026-12-08). electron-updater emits it on Windows and
 * Linux too, just before its own app.quit().
 *
 * `held` says the quit was just refused (quitGuard.ts: the person kept their unsaved files): that before-quit is not a
 * way out, and the window still hides to the tray. An install's event is never held: its handler asked first.
 */
export function watchLeaving(
  app: Emits<'before-quit'>,
  updater: Emits<'before-quit-for-update'>,
  held: () => boolean = () => false
): () => boolean {
  let leaving = false
  app.on('before-quit', () => {
    if (!held()) leaving = true
  })
  updater.on('before-quit-for-update', () => {
    leaving = true
  })
  return () => leaving
}

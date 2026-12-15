/** A live-update watcher as the renderer starts and stops it (files.watch, files.watchProject, git.watch). */
export interface WatchSlot {
  watch(root: string): Promise<void>
  unwatch(): Promise<void>
}

/** Puts a watcher behind main's path guard. The guard is awaited before the watcher is asked, and it can be slow (a
 *  project known only from history on a cold cache, a folder only the Host knows), so a watch whose check answers after
 *  a later unwatch or watch would land last and undo it: the old document's folder watched again after a reload, or the
 *  previous root after a switch. Every watch and unwatch takes a new generation, and a watch that is no longer the
 *  latest when its check answers does nothing. The watcher keeps its own order for the calls that reach it.
 *
 *  `onWatch` runs for a watch that is still the latest, just before the watcher is asked. A refused check rejects, as
 *  the guard does. */
export function createWatchSlot(
  watcher: { watch(root: string): Promise<void>; unwatch(): Promise<void> },
  check: (root: string) => Promise<unknown>,
  onWatch: (root: string) => void = () => {}
): WatchSlot {
  let generation = 0
  return {
    async watch(root) {
      const mine = ++generation
      await check(root)
      if (mine !== generation) return
      onWatch(root)
      await watcher.watch(root)
    },
    unwatch() {
      generation += 1
      return watcher.unwatch()
    }
  }
}

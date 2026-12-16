/** A live-update watcher as the renderer starts and stops it (files.watch, files.watchProject, git.watch,
 *  gitPanel.watch). */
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
 *  The root watched is the one `check` answers when it answers one (the Git panel's check resolves the root it was
 *  asked), else the root as asked. So a guard that answers something else must not be passed as it is: main's
 *  assertAllowedPath answers the allowed root that holds the path. `onWatch` runs for a watch that is still the latest,
 *  with the root about to be watched, just before the watcher is asked. A refused check rejects, as the guard does. */
export function createWatchSlot(
  watcher: { watch(root: string): Promise<void>; unwatch(): Promise<void> },
  check: (root: string) => Promise<string | void>,
  onWatch: (root: string) => void = () => {}
): WatchSlot {
  let generation = 0
  return {
    async watch(root) {
      const mine = ++generation
      const checked = await check(root)
      if (mine !== generation) return
      const target = typeof checked === 'string' ? checked : root
      onWatch(target)
      await watcher.watch(target)
    },
    unwatch() {
      generation += 1
      return watcher.unwatch()
    }
  }
}

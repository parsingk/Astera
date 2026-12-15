import { useEffect, useRef, useState } from 'react'
import { isSubPath } from '../../../core/files/ops'
import { flattenVisible } from '../../../core/files/selection'
import { onFileChanges } from '../lib/fileChanges'
import {
  createDelayedPending,
  createDirLoadQueue,
  planBatchReload,
  planRefresh,
  type DelayedPending,
  type DirLoadQueue
} from '../../../core/files/dirReload'

export interface Entry {
  name: string
  path: string
  isDir: boolean
}

export interface DirState {
  entries?: Entry[]
  error?: string
}

/** What the explorer tree cache hook returns (from breaking FileExplorer's hooks apart — useFileTree
 *  extracted). It knows nothing about selection, clipboard, file operations or inline editing — it is
 *  responsible for "the tree cache and keeping it up to date" only. */
export interface FileTree {
  dirs: Record<string, DirState>
  expanded: Set<string>
  /** Folders whose children have been reading for over ROW_SPINNER_DELAY_MS — the row's inline loading indicator */
  loading: ReadonlySet<string>
  dirsRef: React.RefObject<Record<string, DirState>>
  loadDir: (dirPath: string) => void
  toggleDir: (dirPath: string) => void
  /** Expands a parent folder (used when paste or create needs the target folder open) */
  expandDir: (dirPath: string) => void
  /** Adopts a preserved tree snapshot as-is (a remount with the same root — the explorer toggle) */
  adoptTree: (s: { expanded: Set<string>; dirs: Record<string, DirState> }) => void
  /** Clears the tree and, if load is given, reloads that folder (no root / root changed) */
  resetTree: (opts?: { load?: string }) => void
  /** Re-reads the root and the open folders, keeping them open (the refresh button) */
  refreshTree: () => void
  findEntry: (p: string | null) => Entry | null
  entriesOf: (paths: Iterable<string>) => Entry[]
  /** Flat order of the rows visible on screen (flattenVisible) — an empty array when there is no root */
  flatVisible: () => string[]
}

/** Explorer tree cache — lazy loading (files.list only when a folder is expanded) plus live updates
 *  (the file watcher). Extracted from FileExplorer.tsx with no behavior change. The root-switch vs
 *  remount branching still lives in FileExplorer's `[root]` effect (it is part of the data-loss
 *  guards), which calls this hook's `adoptTree`/`resetTree` to adopt or reset just the tree. */
export function useFileTree(
  root: string | null,
  /** Initial value so a remount with the same root (the explorer toggle) uses the preserved tree from
   *  the very first render. Filling it in from an effect instead shows 'loading…' for one frame — the
   *  ExplorerTreeState snapshot exists precisely to remove that flicker. The root-match check is the
   *  component's job. */
  initialTree: { expanded: Set<string>; dirs: Record<string, DirState> } | null
): FileTree {
  const [expanded, setExpanded] = useState<Set<string>>(() => initialTree?.expanded ?? new Set())
  const [dirs, setDirs] = useState<Record<string, DirState>>(() => initialTree?.dirs ?? {})

  const rootRef = useRef(root)
  rootRef.current = root
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set())

  // One read of a folder. Only stable setters and refs are used, because the queue below keeps the
  // first render's copy of this function. Both outcomes are handled, so the promise never rejects.
  const readDir = (dirPath: string): Promise<void> =>
    window.api.files.list(dirPath).then(
      (entries) => setDirs((prev) => ({ ...prev, [dirPath]: { entries } })),
      (err) => {
        const msg = err instanceof Error ? err.message : String(err)
        // For a folder that is gone, do not cache the error — drop the entry itself. A cached ENOENT
        // left behind means 'Read failed: ENOENT' keeps showing after the folder is recreated under
        // the same name. It has to come out of expanded too, so the recreated folder appears cleanly
        // in a collapsed state.
        // Why the check is done on the string: Electron's IPC serialization does not preserve the
        // error's `code` property, so the renderer only gets message. Other failures (a permission
        // error, etc.) are cached as-is and shown to the user.
        // The dirPath !== root condition: when a child folder is evicted it also drops out of the
        // parent's entries list, so it disappears from the tree entirely and there is no problem, but
        // the root has no parent and the tree (buildTreeRows) always renders it regardless of the
        // expanded/dirs state — evicting the root takes the !state branch and gets permanently stuck
        // on 'loading…', with no way out because a path that is already gone gets no further watcher
        // events and no re-query either. When the root itself is gone, cache the error as it does now
        // so 'Read failed: ENOENT' shows the reason.
        if (msg.includes('ENOENT') && dirPath !== rootRef.current) {
          setDirs((prev) => {
            if (!(dirPath in prev)) return prev
            const { [dirPath]: _drop, ...rest } = prev
            return rest
          })
          setExpanded((prev) => {
            if (!prev.has(dirPath)) return prev
            const next = new Set(prev)
            next.delete(dirPath)
            return next
          })
          return
        }
        setDirs((prev) => ({ ...prev, [dirPath]: { error: msg } }))
      }
    )

  // Every read goes through one per-folder single flight (core/files/dirReload.ts): a folder is never
  // read twice at once, and changes that arrive during a read become one more read after it.
  // The spinner set lags the pending set by ROW_SPINNER_DELAY_MS so short re-reads do not blink the row.
  const delayedRef = useRef<DelayedPending | null>(null)
  if (!delayedRef.current) delayedRef.current = createDelayedPending(setLoading)
  const queueRef = useRef<DirLoadQueue | null>(null)
  if (!queueRef.current) queueRef.current = createDirLoadQueue(readDir, (p) => delayedRef.current!.update(p))
  useEffect(() => () => delayedRef.current!.clear(), [])
  const loadDir = (dirPath: string): void => queueRef.current!.request(dirPath)

  const dirsRef = useRef(dirs)
  dirsRef.current = dirs
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded

  // Live updates: start watching the root, and on a change re-query only the cached parent folder.
  // On re-entry the preserved cache can be stale, so the root is re-queried once.
  useEffect(() => {
    if (!root) return
    // A refused or failed watch leaves the tree working without live updates — logged, not thrown
    window.api.files.watch(root).catch((err: unknown) => console.warn('Explorer file watch failed', err))
    loadDir(root) // re-query the root level on re-entry to pick up recent changes (deeper expanded folders catch up via later events or a refresh)
    // One message per watcher window (core/files/changeBatch.ts): its unlinkDir changes clean up the cache,
    // and its parents — already deduplicated, content changes excluded — are the folders to re-query
    const off = onFileChanges((batch) => {
      for (const c of batch.changes) {
        if (c.kind !== 'unlinkDir') continue
        // Clean up the cache and expanded state for the deleted folder itself and everything under
        // it. Without this, (1) a stale ENOENT cache can survive into a recreate under the same name
        // (a separate path from the ENOENT cleanup in loadDir(a) — the deleted folder itself only
        // disappears from its parent's child list, so loadDir is never called for it again), and
        // (2) repeated multi-deletes keep piling stale keys into dirs/expanded
        setDirs((prev) => {
          const next = { ...prev }
          let changed = false
          for (const key of Object.keys(next)) {
            if (isSubPath(c.path, key)) {
              delete next[key]
              changed = true
            }
          }
          return changed ? next : prev
        })
        setExpanded((prev) => {
          const next = new Set(prev)
          let changed = false
          for (const key of prev) {
            if (isSubPath(c.path, key)) {
              next.delete(key)
              changed = true
            }
          }
          return changed ? next : prev
        })
      }
      // The root itself went: a pinned folder inside the current project, which main's project watcher reports while
      // the root's own watcher, watching from inside it, cannot. The loop above dropped its listing and no parent of it
      // is on screen to re-read, so it is read here: the read failure says why, a folder made again lists again, and
      // the root does not stay 'reading' for good.
      if (batch.changes.some((c) => c.kind === 'unlinkDir' && isSubPath(c.path, root))) loadDir(root)
      // Each changed folder at most once per batch, and only what is on screen: the root and expanded
      // folders are re-read; a cached but collapsed one is dropped from the cache so expanding it reads
      // it fresh. Uncached folders are left alone. Side effects stay outside the updaters.
      const plan = planBatchReload(batch.parents, {
        root,
        isCached: (d) => d in dirsRef.current,
        isExpanded: (d) => expandedRef.current.has(d)
      })
      if (plan.evict.length > 0) {
        setDirs((prev) => {
          const next = { ...prev }
          for (const d of plan.evict) delete next[d]
          return next
        })
      }
      for (const dir of plan.reload) loadDir(dir)
    })
    return () => {
      off()
      void window.api.files.unwatch()
    }
  }, [root])

  const toggleDir = (dirPath: string): void => {
    // Guards against StrictMode double invocation — no IPC (side effect) inside the updater (the same rule as App.tsx's closeFileTab)
    if (!expanded.has(dirPath) && !dirs[dirPath]) loadDir(dirPath)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  const expandDir = (dirPath: string): void => setExpanded((prev) => new Set(prev).add(dirPath))

  const adoptTree = (s: { expanded: Set<string>; dirs: Record<string, DirState> }): void => {
    setExpanded(s.expanded)
    setDirs(s.dirs)
  }

  const resetTree = (opts?: { load?: string }): void => {
    setExpanded(new Set())
    setDirs({})
    if (opts?.load) loadDir(opts.load)
  }

  /** The refresh button: the open folders stay open (planRefresh). Their old listings stay on screen until
   *  the new ones land, so nothing blinks to 'loading…'; a folder gone on disk leaves through readDir's
   *  ENOENT handling. Reads the refs, so a second press before a render plans from the same state and the
   *  queue's single flight keeps it to one more read per folder. */
  const refreshTree = (): void => {
    const r = rootRef.current
    if (!r) return
    const plan = planRefresh({ root: r, cached: Object.keys(dirsRef.current), expanded: expandedRef.current })
    if (plan.evict.length > 0) {
      setDirs((prev) => {
        const next = { ...prev }
        for (const d of plan.evict) delete next[d]
        return next
      })
    }
    for (const d of plan.reload) loadDir(d)
  }

  /** Collects the Entries for paths out of the cache (the number of cached folders is small, so a linear scan is enough). */
  const entriesOf = (paths: Iterable<string>): Entry[] => {
    const want = new Set(paths)
    const out: Entry[] = []
    for (const state of Object.values(dirs)) {
      for (const en of state.entries ?? []) if (want.has(en.path)) out.push(en)
    }
    return out
  }

  /** A path outside the current root is treated as not existing — the invariant is that anything not
   *  on screen cannot be the target of an operation. During a root switch, an old project's directory
   *  listing can land in the dirs cache the current root is rendering from (the onRestored case), so
   *  being in the cache is not on its own a guarantee of being "a row visible right now". This is the
   *  same check operableSelection (explorerState.ts) makes for the selection, for the same reason —
   *  here it covers findEntry's consumers that that function does not handle (pasteDir, F2 rename).
   *  isSubPath(root, root) is true, but the root itself is not in any entries array anyway, so the
   *  loop below naturally returns null. */
  const findEntry = (p: string | null): Entry | null => {
    if (!p || !root || !isSubPath(root, p)) return null
    for (const state of Object.values(dirs)) {
      const hit = state.entries?.find((en) => en.path === p)
      if (hit) return hit
    }
    return null
  }

  const flatVisible = (): string[] => (root ? flattenVisible(root, dirs, expanded) : [])

  return {
    dirs,
    expanded,
    loading,
    dirsRef,
    loadDir,
    toggleDir,
    expandDir,
    adoptTree,
    resetTree,
    refreshTree,
    findEntry,
    entriesOf,
    flatVisible
  }
}

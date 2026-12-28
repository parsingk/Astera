// Hearing that something was not heard (remote verification design F3). Linux holds at most `max_queued_events` file
// events for a process, one queue for all its `fs.watch`es, and drops the rest while the process is busy with something
// else. Nothing says so: no error, no event without a name (measured 2026-12-27: 20,972 of 40,000 names missing after the
// process was busy for 0.3 s, and a change in another folder with them). What can be seen is a turn of the event loop that
// brought about as many events as the queue holds. So every watch of the Host counts here, and one that keeps what it
// heard (the language servers' watch of a project) is told when some may be missing. A watch that compares the disk with
// what it knew (remoteWatch.ts, dirWatch.ts) needs no telling and only counts.
//
// Node only. Windows and macOS have no such queue; Windows tells of a loss with an event that names nothing.
import { readFileSync } from 'node:fs'

/** How long after the last sign of a loss it is told: what makes thousands of files at once makes more. */
const QUIET_MS = 2_000
/** The least time between two tellings while it goes on. What is told starts language servers again. */
const EVERY_MS = 60_000
/** The kernel's own default. */
const QUEUED = 16_384

const queued = (): number => {
  if (process.platform !== 'linux') return QUEUED
  try {
    const n = Number(readFileSync('/proc/sys/fs/inotify/max_queued_events', 'utf8'))
    return Number.isInteger(n) && n > 0 ? n : QUEUED
  } catch {
    return QUEUED
  }
}

export interface WatchTurn {
  /** An event of any `fs.watch`; null: one that names nothing. */
  heard(name: string | Buffer | null): void
  /** Calls `fn` when events may have been lost, in any folder that is watched. Answers what stops it. */
  onLost(fn: () => void): () => void
}

export function createWatchTurn(
  o: { limit?: number; soon?: (fn: () => void) => void; now?: () => number; setTimer?: (fn: () => void, ms: number) => () => void } = {}
): WatchTurn {
  const soon = o.soon ?? ((fn: () => void) => void setImmediate(fn))
  const now = o.now ?? Date.now
  const setTimer =
    o.setTimer ??
    ((fn: () => void, ms: number): (() => void) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return () => clearTimeout(t)
    })
  const listeners = new Set<() => void>()
  // Half: a watch nobody thought to count here takes its share of the queue too
  let half: number | null = null
  let events = 0
  let first: number | null = null
  let last = 0
  let told: number | null = null
  let waiting = false

  const due = (): number => Math.max(Math.min(last + QUIET_MS, (first as number) + EVERY_MS), told === null ? 0 : told + EVERY_MS)
  const wait = (): void => {
    waiting = true
    setTimer(() => {
      waiting = false
      if (first === null) return
      if (now() < due()) return wait()
      first = null
      told = now()
      for (const fn of [...listeners]) {
        try {
          fn()
        } catch {
          // One listener's trouble is no reason for the others not to hear
        }
      }
    }, Math.max(0, due() - now()))
  }
  const lost = (): void => {
    last = now()
    first ??= last
    if (!waiting) wait()
  }

  return {
    heard(name) {
      // The app has no such listener: its watches count for nothing
      if (listeners.size === 0) return
      if (name === null) return lost()
      if (events++ === 0) soon(() => void (events = 0))
      if (events === (half ??= Math.max(1, Math.floor((o.limit ?? queued()) / 2)))) lost()
    },
    onLost(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    }
  }
}

/** This process's own: its watches share one queue. */
export const watchTurn = createWatchTurn()

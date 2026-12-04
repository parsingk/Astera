// The one desktop notification of a crash loop (PE-D part 3): main reads the Host's plugin list on a timer, and Safe Mode
// the Host turned on by itself after a crash loop is told once per time it did. The first read tells it too: it happened
// at a Host start, which the app may not have been open to see.

export interface CrashLoopWatch {
  /** The Host's `plugins-list` answer, as main read it. */
  seen(body: unknown): void
}

export function createCrashLoopWatch(d: { notify: () => void }): CrashLoopWatch {
  const told = new Set<number>()
  return {
    seen(body) {
      if (typeof body !== 'object' || body === null) return
      const b = body as { safeMode?: unknown; safeModeBy?: unknown; safeModeAt?: unknown }
      if (b.safeMode !== true || b.safeModeBy !== 'crash-loop' || typeof b.safeModeAt !== 'number' || told.has(b.safeModeAt)) return
      told.add(b.safeModeAt)
      d.notify()
    }
  }
}

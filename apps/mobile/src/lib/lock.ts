// Whether the app is locked: from its start, and again once it was away for a while. Whoever holds the phone is asked by the
// phone's own lock (biometrics, or its PIN), and the app has none of its own.

/** An app that was away no longer than this is as it was left. */
export const AWAY_MS = 60_000

export interface Lock {
  /** Once what is kept was read: only then is it known whether there is anything to lock. */
  start(): void
  is(): 'locked' | 'open'
  /** How often it came: it asks by itself once each time. */
  times(): number
  left(): void
  back(): void
  /** Asks, one question at a time, and opens the app where the answer is yes. The time a question takes is no time away: the
   *  phone's own PIN is asked for in a screen that is not this app's. */
  prove(ask: () => Promise<boolean>): Promise<boolean>
  on(cb: () => void): () => void
}

export function createLock(o: { /** The phone has a lock of its own. */ lockable(): boolean; now(): number; /** The person wants it, and there is something to lock. */ on(): boolean }): Lock {
  let is: 'locked' | 'open' = 'open'
  let times = 0
  let since: number | null = null
  let asking = false
  /** The app was back before the answer was. */
  let early = false
  const listeners = new Set<() => void>()
  const tell = (): void => listeners.forEach((cb) => cb())
  const guarded = (): boolean => o.on() && o.lockable()
  const come = (): void => {
    is = 'locked'
    times++
    tell()
  }
  const open = (): void => {
    since = null
    if (is === 'open') return
    is = 'open'
    tell()
  }
  const back = (): void => {
    if (asking) {
      early = true
      return
    }
    const away = since === null ? 0 : o.now() - since
    since = null
    if (!guarded()) open()
    // Behind a clock that was set back it could have been any time
    else if (away > AWAY_MS || away < 0) come()
  }
  return {
    start: () => void (guarded() && come()),
    is: () => is,
    times: () => times,
    left: () => void (since ??= o.now()),
    back,
    prove: async (ask) => {
      if (asking) return false
      asking = true
      const ok = await ask().catch(() => false)
      asking = false
      if (ok) open()
      else if (early) back()
      early = false
      return ok
    },
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}

/** Switched off only by whoever could open the app. */
export async function switchLock(on: boolean, o: { lock: Lock; ask(): Promise<boolean>; set(on: boolean): void }): Promise<void> {
  if (on || (await o.lock.prove(o.ask))) o.set(on)
}

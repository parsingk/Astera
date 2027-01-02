// What a screen shows and the one opened over it shows too: asked for once, by the first of them, and gone with the last. What
// a result, a diff or an output says is nowhere else in the app (Mobile M3c design §7).
export interface Held {
  /** Follows `key` until what it gives back is called. `start` is how to ask for it, and gives how to stop. */
  on(key: string, start: (put: (value: unknown) => void) => () => void, cb: () => void): () => void
  /** `undefined` until it is there. */
  of(key: string): unknown
}

export function createHeld(): Held {
  const all = new Map<string, { value: unknown; hear: Set<() => void>; stop(): void }>()
  return {
    on: (key, start, cb) => {
      const hear = (): void => cb()
      const there = all.get(key)
      const one = there ?? { value: undefined, hear: new Set<() => void>(), stop: () => {} }
      one.hear.add(hear)
      if (!there) {
        all.set(key, one)
        one.stop = start((value) => {
          if (all.get(key) !== one) return
          one.value = value
          one.hear.forEach((f) => f())
        })
      }
      return () => {
        if (!one.hear.delete(hear) || one.hear.size > 0) return
        all.delete(key)
        one.stop()
      }
    },
    of: (key) => all.get(key)?.value
  }
}

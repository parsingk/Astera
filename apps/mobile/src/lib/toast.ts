// One line at the bottom that says what came of a press whose place is gone.
export interface Said {
  title: string
  sub?: string
  good: boolean
}
export interface Toast {
  say(s: Said): void
  now(): Said | null
  drop(): void
  on(cb: () => void): () => void
}

const SHOWN_MS = 3_500
/** Two lines take longer to read. */
const LONG_MS = 6_000

export function createToast(): Toast {
  let said: Said | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  const put = (s: Said | null): void => {
    said = s
    clearTimeout(timer)
    if (s) timer = setTimeout(() => put(null), s.sub === undefined ? SHOWN_MS : LONG_MS)
    listeners.forEach((cb) => cb())
  }
  return {
    say: put,
    now: () => said,
    drop: () => put(null),
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}

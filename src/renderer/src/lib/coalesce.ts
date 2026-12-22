// One run at a time of a read that many things ask for (the server Git view's status: a watch answer, a window focus, a
// write that ended, the refresh button). A call while one runs asks for one more run after it, and any number of such
// calls make that one run; it resolves when that run ends. A fresh call (the view moved to another project) starts at
// once and drops the run the old one had waiting.

export function coalesce(fn: () => Promise<void>): (fresh?: boolean) => Promise<void> {
  let current: Promise<void> | null = null
  let next: Promise<void> | null = null
  let gen = 0
  const start = (): Promise<void> => {
    const p = fn().finally(() => {
      if (current === p) current = null
    })
    current = p
    return p
  }
  return (fresh = false) => {
    if (fresh || current === null) {
      gen++
      next = null
      return start()
    }
    if (next === null) {
      const g = gen
      const after = (): Promise<void> | undefined => {
        if (g !== gen) return undefined
        next = null
        return start()
      }
      next = current.then(after, after)
    }
    return next
  }
}

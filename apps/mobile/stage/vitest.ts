// What testHost.ts asks of vitest, for a Host that stands on its own.
export const vi = {
  async waitFor<T>(fn: () => T | Promise<T>, o: { timeout: number; interval: number }): Promise<T> {
    for (const until = Date.now() + o.timeout; ; await new Promise((r) => setTimeout(r, o.interval)))
      try {
        return await fn()
      } catch (e) {
        if (Date.now() > until) throw e
      }
  }
}
export const expect = (got: number) => ({
  toBeGreaterThanOrEqual(n: number): void {
    if (got < n) throw new Error(`${got} < ${n}`)
  }
})

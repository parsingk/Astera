// What is being written to a session, kept while the app runs: a screen that is left, or a permission that is taken away for a
// moment, does not lose it. It is never written down.
export interface Drafts {
  get(runtimeId: string, id: string): string
  set(runtimeId: string, id: string, text: string): void
  /** Drops all that was being written to a computer. */
  forget(runtimeId: string): void
}

export function createDrafts(): Drafts {
  const all = new Map<string, string>()
  return {
    get: (runtimeId, id) => all.get(`${runtimeId} ${id}`) ?? '',
    set: (runtimeId, id, text) => void (text === '' ? all.delete(`${runtimeId} ${id}`) : all.set(`${runtimeId} ${id}`, text)),
    forget: (runtimeId) => {
      for (const k of [...all.keys()]) if (k.startsWith(`${runtimeId} `)) all.delete(k)
    }
  }
}

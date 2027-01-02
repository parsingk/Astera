// How the records of who may reach this Host are written (remote runtime design §4.6): shared by the paired computers
// (controllers.ts) and the phones (phones.ts). Memory changes first and is written whole, so whoever was removed is refused
// before the write lands, and a write that failed is tried again until one does.

/** The waits before a removal that could not be saved is saved again (security audit SEC-3); the last repeats. */
export const REVOKE_RETRY_MS = [1_000, 5_000, 30_000, 2 * 60_000, 10 * 60_000]

export interface RecordSaves {
  /** Writes memory as it is when this save's turn comes. */
  save(): Promise<void>
  /** Saves again until a save lands. `id` is in `unsaved()` until then. */
  retry(id: string): void
  /** Whose change no save has landed yet: a Host start would read them back from the file as they were. */
  unsaved(): string[]
}

export function createRecordSaves(write: () => Promise<void>): RecordSaves {
  /** The saves, one after another. The store's lock is not a queue, so two saves let run together could land in
   *  either order; chained, each takes memory as it is when it starts, and the last to start is the last to land. */
  let saving: Promise<void> = Promise.resolve()
  const unsaved = new Set<string>()
  const save = (): Promise<void> => {
    const next = saving.then(async () => {
      await write()
      // Every save writes memory whole, so any save that lands carries the changes made before it.
      unsaved.clear()
    })
    saving = next.catch(() => {})
    return next
  }

  /** With waits that grow to REVOKE_RETRY_MS's last. */
  let retrying = false
  const again = (attempt: number): void => {
    if (retrying && attempt === 0) return
    retrying = true
    const wait = REVOKE_RETRY_MS[Math.min(attempt, REVOKE_RETRY_MS.length - 1)]
    setTimeout(() => {
      if (unsaved.size === 0) return void (retrying = false)
      save().then(
        () => void (retrying = false),
        () => again(attempt + 1)
      )
    }, wait).unref?.()
  }

  return {
    save,
    retry: (id) => {
      unsaved.add(id)
      again(0)
    },
    unsaved: () => [...unsaved]
  }
}

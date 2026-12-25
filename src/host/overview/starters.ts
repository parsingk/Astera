// Where each session `sessions create` started was asked from (remote status design §7.3.1): a pairing's id, the mark
// for this machine, or the mark for nobody (an agent's). Kept in the Host's memory beside its registries, which hold
// the sessions themselves for exactly as long, and never sent anywhere: an overview turns it into one of four words.

/** More notes than a Host ever holds sessions for. Past it the oldest goes, so a Host nobody asks for an overview does
 *  not keep a note of every session it ever started. */
export const STARTERS_MAX = 5_000

export interface SessionStarters {
  note(sessionId: string, by: string): void
  of(sessionId: string): string | undefined
  /** Told the sessions that are live now: a session that replaced another in an account roll takes that one's note,
   *  and the notes of sessions that are gone are forgotten. */
  settle(live: readonly { id: string; rolledFrom?: string }[]): void
}

export function createSessionStarters(): SessionStarters {
  const notes = new Map<string, string>()
  return {
    note(sessionId, by) {
      notes.delete(sessionId)
      notes.set(sessionId, by)
      if (notes.size > STARTERS_MAX) for (const oldest of notes.keys()) {
        notes.delete(oldest)
        if (notes.size <= STARTERS_MAX) break
      }
    },
    of: (sessionId) => notes.get(sessionId),
    settle(live) {
      for (const s of live) {
        if (s.rolledFrom === undefined || notes.has(s.id)) continue
        const from = notes.get(s.rolledFrom)
        if (from !== undefined) notes.set(s.id, from)
      }
      const ids = new Set(live.map((s) => s.id))
      for (const id of [...notes.keys()]) if (!ids.has(id)) notes.delete(id)
    }
  }
}

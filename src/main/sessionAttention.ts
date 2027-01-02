// The Host's word on its terminal sessions' waits, as the app holds it (IDE-04): a Codex session's states, which reach the
// app no other way, and a prompt the Host reads on a session's screen. Each goes to the one attention verdict, from which
// the desktop notification fires, and what the session asks is kept beside it for the list of what needs a person.
// ipc.ts wires it; it is here so the rules can be tested without Electron.
import type { HostMessage } from '../core/host/protocol'
import type { AttentionState } from '../core/sessions/attention'

type Push = Extract<HostMessage, { t: 'session-attention' }>

const STATES: ReadonlySet<unknown> = new Set(['working', 'waiting', 'idle', 'answered'])
const PROMPTS: ReadonlySet<unknown> = new Set(['permission', 'question', null])

/** The push, narrowed (never trust the wire), or null for one this build cannot read. */
function pushOf(m: HostMessage): Push | null {
  const v = m as unknown as Record<string, unknown>
  if (typeof v.id !== 'string' || v.id === '' || !STATES.has(v.state) || !PROMPTS.has(v.prompt) || typeof v.notify !== 'boolean' || typeof v.watched !== 'boolean') return null
  return m as Push
}

export interface SessionAttention {
  /** Every Host message goes through here; only `session-attention` is read. Never throws. */
  pushed(m: HostMessage): void
  /** What a waiting session asks, as the Host said it; null where it did not say, or the session waits no more. */
  promptOf(id: string): 'permission' | 'question' | null
  /** The session ended. */
  forget(id: string): void
}

export function createSessionAttention(d: { attention: Pick<AttentionState, 'set' | 'answered'>; log?(m: string): void }): SessionAttention {
  const prompts = new Map<string, 'permission' | 'question'>()
  return {
    pushed: (m) => {
      if (m?.t !== 'session-attention') return
      const s = pushOf(m)
      if (s === null) {
        d.log?.('a session-attention push this build cannot read was dropped')
        return
      }
      // Before the verdict, whose listeners read it
      if (s.state === 'waiting' && s.prompt !== null) prompts.set(s.id, s.prompt)
      else prompts.delete(s.id)
      if (s.state === 'answered') d.attention.answered(s.id)
      else d.attention.set(s.id, s.state, { quiet: s.state === 'waiting' && !s.notify, watched: s.watched })
    },
    promptOf: (id) => prompts.get(id) ?? null,
    forget: (id) => void prompts.delete(id)
  }
}

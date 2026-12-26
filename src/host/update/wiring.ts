// The Host's own parts, read at one moment for what is at work (remote update design §5.2). A session's turn is known by
// whoever runs it: the hook file for a terminal, the agent terminals' and the conversations' managers, the chats'. Asked
// before the rule in working.ts, which is pure.
import type { HostSession } from '../../core/orchestration/command'
import type { OrchState } from '../../core/orchestration/state'
import type { ServerShellHeld } from '../../core/remote/serverShells'
import type { ServerRunLive } from '../runs/serverRuns'
import { workingNow, type SessionTurn } from './working'

const UNKNOWN: SessionTurn = { state: 'unknown', prompt: false }

export function workingReader(d: {
  state(): OrchState
  /** The registries' sessions: terminals, chats and agent terminals. */
  sessions(): Promise<HostSession[]>
  /** The agent conversations, which are in neither registry. */
  conversations(): HostSession[]
  /** A terminal session's turn, an agent terminal's included; null for a session of another kind (sessions.ts). */
  sessionTurn(id: string): Promise<{ alive: boolean; state: SessionTurn['state']; prompt: string | null } | null>
  /** A chat's or an agent conversation's turn, and whether it stopped at an open request; null when its manager does not
   *  run it. */
  chatTurn(id: string): { status: 'idle' | 'working' | 'waiting'; open: boolean } | null
  heldTasks(): ReadonlySet<string>
  checking(taskId: string): boolean
  lastOutputAt(ptyId: string): number | null
  runs(): readonly ServerRunLive[]
  shells(): readonly ServerShellHeld[]
  now(): number
}): () => Promise<ReturnType<typeof workingNow>> {
  return async () => {
    const sessions = [...(await d.sessions()), ...d.conversations()].filter((s) => s.alive)
    const turns = new Map<string, SessionTurn>()
    await Promise.all(
      sessions.map(async (s) => {
        const chat = d.chatTurn(s.id)
        if (chat !== null) return void turns.set(s.id, { state: chat.status === 'working' ? 'working' : 'waiting', prompt: chat.open })
        // A turn that cannot be read is unknown, which is not idle
        const t = await d.sessionTurn(s.id).catch(() => null)
        if (t !== null && t.alive) turns.set(s.id, { state: t.state, prompt: t.prompt !== null })
      })
    )
    return workingNow({
      state: d.state(),
      sessions,
      heldTasks: d.heldTasks(),
      checking: d.checking,
      turnOf: (s) => turns.get(s.id) ?? UNKNOWN,
      lastOutputAt: d.lastOutputAt,
      runs: d.runs(),
      shells: d.shells(),
      now: d.now()
    })
  }
}

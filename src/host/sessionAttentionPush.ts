// Which terminal sessions wait on a person, to the app (IDE-04). The app learns of Claude Code from its hooks and of an
// agent terminal from `agent-terminal-state`; this tells it the rest, which only the Host sees:
//
// - a Codex terminal, which says of itself what it does and asks (codexTurns.ts);
// - a screen no hook tells of: a folder trust question, a sign-in, a consent (blockedSessions.ts);
// - that a question is off the screen: an approved command can run for minutes before its hook, and one closed has none;
// - which sessions wait as the app attaches: it may not have been there when they began to.
//
// `notify` is true for a Codex question alone, as it begins. Every other one is told as it stands: Claude's own hook
// notifies of its questions, and the screens before a first turn have never notified.
//
// `watched` is true while the question is one blockedSessions.ts reads on the screen: its end is told from there, and until
// then no hook of the session ends it (core/sessions/attention.ts).
import type { HostMessage } from '../core/host/protocol'
import type { SessionTurn } from '../core/orchestration/command'
import type { BlockedSessions } from './blockedSessions'
import type { HostCodexTurns } from './codexTurns'

type Told = Extract<HostMessage, { t: 'session-attention' }>

export interface SessionAttentionPush {
  /** An app has just proved it is the app, or said hello again (server.ts `onAppGreeted`): where each live session stands. */
  greeted(send: (m: HostMessage) => void): void
  /** The session's terminal ended. */
  ended(sessionId: string): void
}

const WAITS_BEFORE_A_TURN: ReadonlySet<string> = new Set(['consent', 'folder-trust', 'sign-in'])

export function attachSessionAttentionPush(d: {
  /** The ids of the live terminal sessions. */
  live(): string[]
  turnOf(sessionId: string): Promise<SessionTurn | null>
  codex: Pick<HostCodexTurns, 'subscribe'>
  blocked: Pick<BlockedSessions, 'subscribe' | 'snapshot'>
  broadcast(m: HostMessage): void
  log(m: string): void
}): SessionAttentionPush {
  /** What the app was last told of each session, and how many times it was told anything. */
  const last = new Map<string, { said: string; n: number }>()
  const note = (m: Told): boolean => {
    const was = last.get(m.id)
    const said = `${m.state} ${m.prompt} ${m.watched}`
    if (was?.said === said) return false
    last.set(m.id, { said, n: (was?.n ?? 0) + 1 })
    return true
  }
  const tell = (m: Told): void => {
    if (!note(m)) return
    // Inside the terminal's own output handling: a push that cannot go out must not cost the session its state.
    try {
      d.broadcast(m)
    } catch (err) {
      d.log(`session-attention broadcast failed session=${m.id}: ${String(err)}`)
    }
  }
  const waits = (id: string): boolean => last.get(id)?.said.startsWith('waiting') === true
  const message = (id: string, state: Told['state'], prompt: Told['prompt'] = null, o: { notify?: true; watched?: boolean } = {}): Told => ({
    t: 'session-attention',
    id,
    state,
    prompt,
    notify: o.notify === true,
    watched: o.watched === true
  })
  /** What a turn asks; null for nothing. One that is over (`waiting`, no prompt) asks nothing. */
  const askOf = (turn: SessionTurn | null): Told['prompt'] => (turn?.alive === true && turn.state === 'waiting' ? turn.prompt : null)
  const asks = async (id: string): Promise<Told['prompt']> => askOf(await d.turnOf(id))

  d.codex.subscribe((id, move) => {
    if (move.to === 'asks') tell(message(id, 'waiting', move.prompt, { notify: true }))
    else tell(message(id, move.to === 'works' ? 'working' : 'idle'))
  })

  const marked = async (id: string): Promise<void> => {
    const reason = d.blocked.snapshot().get(id)?.reason
    if (reason === undefined) {
      if (!waits(id)) return
      const prompt = await asks(id)
      if (d.blocked.snapshot().has(id) || !waits(id)) return
      // The next question can be up already, on a screen no rule here knows: its end is the hooks' to tell
      return tell(prompt === null ? message(id, 'answered') : message(id, 'waiting', prompt))
    }
    if (WAITS_BEFORE_A_TURN.has(reason)) return tell(message(id, 'waiting', 'question', { watched: true }))
    if (reason === 'permission-question') return tell(message(id, 'waiting', 'permission', { watched: true }))
    // A Codex approval, whose end Codex says itself. The screen was read up to a second ago, and one it gave is behind it by then
    if (waits(id)) return
    const prompt = await asks(id)
    if (prompt !== null && !waits(id)) tell(message(id, 'waiting', prompt, { notify: true, watched: true }))
  }
  d.blocked.subscribe((id) => {
    marked(id).catch((err) => d.log(`could not read the turn of session ${id}: ${String(err)}`))
  })

  return {
    greeted: (send) => {
      for (const id of d.live()) {
        const before = last.get(id)?.n
        void d
          .turnOf(id)
          .then((turn) => {
            // It moved while its turn was read: what went out since is newer
            if (last.get(id)?.n !== before) return
            const reason = d.blocked.snapshot().get(id)?.reason
            const now = askOf(turn) ?? (reason === undefined ? null : WAITS_BEFORE_A_TURN.has(reason) ? 'question' : 'permission')
            // The turn cannot be told, and nothing here said its question is over: the app keeps what it holds
            if (now === null && (turn === null || turn.state === 'unknown') && (before === undefined || waits(id))) return
            const m = now === null ? message(id, 'answered') : message(id, 'waiting', now, { watched: reason !== undefined })
            note(m)
            send(m)
          })
          .catch((err) => d.log(`could not tell the app of session ${id}: ${String(err)}`))
      }
    },
    ended: (id) => void last.delete(id)
  }
}

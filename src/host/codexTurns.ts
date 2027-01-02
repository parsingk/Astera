// The Codex terminals this Host holds, heard for what they say of themselves (core/sessions/codexTurn.ts).
import type { PtyRegistry } from './registry'
import type { BlockedReason } from '../core/publicContract'
import { createCodexTurns, type CodexMove, type CodexTurns } from '../core/sessions/codexTurn'

export interface HostCodexTurns extends Pick<CodexTurns, 'turnOf' | 'asking'> {
  /** Each move of a session's terminal, by its own word. Returns the unsubscribe. */
  subscribe(cb: (sessionId: string, move: CodexMove) => void): () => void
}

export function attachCodexTurns(d: {
  registry: Pick<PtyRegistry, 'onData' | 'onExit' | 'metaOf' | 'openedAt'>
  /** What a session's screen waits on a person with (blockedSessions.ts). */
  blockOf(sessionId: string): BlockedReason | null
  now?(): number
}): HostCodexTurns {
  const listeners = new Set<(sessionId: string, move: CodexMove) => void>()
  const sessionOf = (ptyId: string): NonNullable<ReturnType<PtyRegistry['metaOf']>> | null => {
    const meta = d.registry.metaOf(ptyId)
    return meta?.kind === 'session' ? meta : null
  }
  const turns = createCodexTurns({
    rolloutOf: (ptyId) => {
      const p = sessionOf(ptyId)?.restore?.rolloutPath
      return typeof p === 'string' && p !== '' ? p : null
    },
    onScreen: (ptyId) => {
      const s = sessionOf(ptyId)
      const block = s && d.blockOf(s.id)
      return block && (block === 'approval' ? 'permission' : 'question')
    },
    openedAt: (ptyId) => d.registry.openedAt(ptyId),
    onMove: (ptyId, move) => {
      const s = sessionOf(ptyId)
      if (s) for (const cb of listeners) cb(s.id, move)
    },
    ...(d.now ? { now: d.now } : {})
  })
  d.registry.onData((ptyId, data) => {
    if (sessionOf(ptyId) !== null) turns.heard(ptyId, data)
  })
  d.registry.onExit((ptyId) => turns.forget(ptyId))
  return { turnOf: turns.turnOf, asking: turns.asking, subscribe: (cb) => (listeners.add(cb), () => void listeners.delete(cb)) }
}

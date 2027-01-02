// R3 gap 1 (2026-12-22 design): which of this computer's Job workers wait on a person, for the local Jobs snapshot. The
// Host reads a remote worker's turn; here the attention verdict main already keeps (core/sessions/attention.ts, the one
// behind the desktop notifier) says it, and `waitKindOf` what it is for where something says so.
import type { AttentionState } from '../core/sessions/attention'
import type { Attention, NeedsPersonKind } from '../core/types'
import type { OrchState } from '../core/orchestration/state'

/** What a waiting session asks: the question Claude Code is showing (its capture is the surest word), what the Host read on
 *  the screen, an agent terminal's own state, or the tool call a permission prompt is up for. Null where none says. */
export function waitKindOf(o: {
  pendingTool: (sessionId: string) => string | undefined
  hostPrompt: (sessionId: string) => 'permission' | 'question' | null
  agentPrompt: (sessionId: string) => 'permission' | 'question' | null
}): (sessionId: string) => 'permission' | 'question' | null {
  return (id) => {
    const tool = o.pendingTool(id)
    if (tool === 'AskUserQuestion') return 'question'
    return o.hostPrompt(id) ?? o.agentPrompt(id) ?? (tool === undefined ? null : 'permission')
  }
}

/** `prompted`: the session has a prompt a person answers (a terminal); a chat is left out, as the Host leaves it out. */
export function localNeedsPersonOf(o: {
  attention: Pick<AttentionState, 'get'>
  prompted: (sessionId: string) => boolean
  kindOf: (sessionId: string) => 'permission' | 'question' | null
}): (sessionId: string) => NeedsPersonKind | null {
  return (id) => (o.prompted(id) && o.attention.get(id) === 'waiting' ? (o.kindOf(id) ?? 'input') : null)
}

/** The sessions of open attempts (no outcome, not ended): the only ones whose wait the snapshot shows, so a change of any
 *  other session's verdict pushes nothing. */
export function openAttemptSessions(state: OrchState): Set<string> {
  return new Set(state.dispatches.filter((d) => !d.outcome && !d.endedAt).map((d) => d.sessionId))
}

/** Whether a session's new verdict moved it into waiting or out of it (final review): the verdict moves between working
 *  and idle all the time, and only a move across waiting changes a Task's mark, so only that pushes the snapshot again. */
export function createWaitEdges(): (sessionId: string, value: Attention) => boolean {
  const waiting = new Set<string>()
  return (sessionId, value) => {
    if (value === 'waiting') {
      if (waiting.has(sessionId)) return false
      waiting.add(sessionId)
      return true
    }
    return waiting.delete(sessionId)
  }
}

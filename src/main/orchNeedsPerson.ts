// R3 gap 1 (2026-12-22 design): which of this computer's Job workers wait on a person, for the local Jobs snapshot. The
// Host reads a remote worker's turn; here the attention verdict main already keeps (core/sessions/attention.ts, the one
// behind the desktop notifier) says it. That verdict has no kind, so a local wait reads `input`.
import type { AttentionState } from '../core/sessions/attention'
import type { NeedsPersonKind } from '../core/types'
import type { OrchState } from '../core/orchestration/state'

/** `prompted`: the session has a prompt a person answers (a Claude terminal, an agent terminal); a Codex terminal or a
 *  chat is left out, as the Host leaves them out. */
export function localNeedsPersonOf(o: {
  attention: Pick<AttentionState, 'get'>
  prompted: (sessionId: string) => boolean
}): (sessionId: string) => NeedsPersonKind | null {
  return (id) => (o.prompted(id) && o.attention.get(id) === 'waiting' ? 'input' : null)
}

/** The sessions of open attempts (no outcome, not ended): the only ones whose wait the snapshot shows, so a change of any
 *  other session's verdict pushes nothing. */
export function openAttemptSessions(state: OrchState): Set<string> {
  return new Set(state.dispatches.filter((d) => !d.outcome && !d.endedAt).map((d) => d.sessionId))
}

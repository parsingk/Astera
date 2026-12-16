// What the Host does when a chat coordinator's session changes (design call 12): a chat that is closed or failed while
// a Run's coordinator slot still names it frees the slot (the same release a terminal coordinator's exit makes); one
// that is only disconnected keeps it, since the session may come back; a checkpoint restart (a new chat restartOf the
// old one) moves the slot to the new chat and releases nothing. **No automatic resume.**
import { EXIT_DEFER_MS } from '../core/orchestration/exec/exitOwner'
import { isAcpSessionId } from '../core/acpSessions/ids'
import type { AcpSessionManager } from './acpSessions'

/** The chats that still hold a Run slot: every row whose lifecycle is not closed or failed. */
export function chatSlotHolders(acp: Pick<AcpSessionManager, 'rows'> | null): string[] {
  if (!acp) return []
  return acp
    .rows()
    .filter((r) => r.lifecycle !== 'closed' && r.lifecycle !== 'failed')
    .map((r) => r.id)
}

export interface ChatCoordinatorWatch {
  /** A chat coordinator Astera just started: its first turn is watched for one Astera tool call. */
  arm(sessionId: string): void
  /** A recognised token call from that session reached the Host. */
  used(sessionId: string): void
  close(): void
}

export function watchChatCoordinators(d: {
  acp: Pick<AcpSessionManager, 'subscribe' | 'record' | 'rows'>
  /** A Run's coordinator or external coordinator slot names it. */
  slotOf(sessionId: string): boolean
  rekey(a: { oldSessionId: string; newSessionId: string }): Promise<boolean>
  exited(e: { sessionId: string; exitCode: number }): Promise<void>
  log(line: string): void
  /** An armed chat ended its first turn without one Astera tool call: a warning on its Run, never a stop. */
  noTools(sessionId: string): Promise<void>
  /** Default EXIT_DEFER_MS, the window every exit subscriber waits so a restart's rekey lands first. */
  deferMs?: number
  setTimer?: (fn: () => void, ms: number) => { cancel(): void }
}): ChatCoordinatorWatch {
  const deferMs = d.deferMs ?? EXIT_DEFER_MS
  const setTimer = d.setTimer ?? ((fn, ms) => {
    const h = setTimeout(fn, ms)
    h.unref?.()
    return { cancel: () => clearTimeout(h) }
  })
  const timers = new Map<string, { cancel(): void }>()
  let closed = false
  // A chat whose first turn is watched: waiting for it to start, or in it. A disarmed one is dropped for good.
  const armed = new Map<string, 'waiting' | 'working'>()
  // The chats that made a tool call (bounded: only chats, dropped when one ends), kept so a call made before `arm` (the first turn starts inside the create) still counts.
  const called = new Set<string>()

  const rekeyTo = async (oldId: string, newId: string): Promise<boolean> => {
    if (!d.slotOf(oldId)) return false
    try {
      const moved = await d.rekey({ oldSessionId: oldId, newSessionId: newId })
      if (moved) d.log(`chat coordinator ${oldId} was restarted as ${newId} - its Run slot follows`)
      return moved
    } catch (err) {
      d.log(`chat coordinator ${oldId}: the slot could not follow ${newId}: ${String(err)}`)
      return false
    }
  }

  const settle = async (id: string): Promise<void> => {
    timers.delete(id)
    if (closed || !d.slotOf(id)) return
    const lifecycle = d.acp.record(id)?.lifecycle
    if (lifecycle !== 'closed' && lifecycle !== 'failed') return
    // A successor the signals did not show (the restart's first status may have come before this one ended).
    const successor = d.acp.rows().find((r) => r.restartOf === id)
    if (successor && (await rekeyTo(id, successor.id))) return
    if (closed || !d.slotOf(id)) return
    await d.exited({ sessionId: id, exitCode: lifecycle === 'failed' ? 1 : 0 }).catch((err) => d.log(`chat coordinator ${id}: the release failed: ${String(err)}`))
  }

  const unsubscribe = d.acp.subscribe((id, s) => {
    if (closed) return
    if (s.type === 'ended') {
      armed.delete(id)
      called.delete(id)
    }
    else if (s.status === 'working' && armed.get(id) === 'waiting') armed.set(id, 'working')
    else if (s.status === 'idle' && armed.get(id) === 'working') {
      armed.delete(id)
      d.log(`chat coordinator ${id} ended its first turn without an Astera tool call`)
      void d.noTools(id).catch((err) => d.log(`chat coordinator ${id}: the warning could not be recorded: ${String(err)}`))
    }
    const of = d.acp.record(id)?.restartOf
    if (of !== undefined && d.slotOf(of)) void rekeyTo(of, id)
    if (s.type !== 'ended' || timers.has(id) || !d.slotOf(id)) return
    timers.set(id, setTimer(() => void settle(id), deferMs))
  })

  return {
    arm(sessionId) {
      if (closed || called.has(sessionId)) return
      // The create sends the first prompt before it answers, so the turn may already be running
      const l = d.acp.record(sessionId)?.lifecycle
      armed.set(sessionId, l === 'running' || l === 'awaitingApproval' ? 'working' : 'waiting')
    },
    used(sessionId) {
      // Only a chat's call is remembered (a terminal or native session is never armed); `ended` forgets it
      if (isAcpSessionId(sessionId) || armed.has(sessionId)) called.add(sessionId)
      armed.delete(sessionId)
    },
    close() {
      closed = true
      unsubscribe()
      for (const t of timers.values()) t.cancel()
      timers.clear()
      armed.clear()
    }
  }
}

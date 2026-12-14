// What the Host does when a chat coordinator's session changes (design call 12): a chat that is closed or failed while
// a Run's coordinator slot still names it frees the slot (the same release a terminal coordinator's exit makes); one
// that is only disconnected keeps it, since the session may come back; a checkpoint restart (a new chat restartOf the
// old one) moves the slot to the new chat and releases nothing. **No automatic resume.**
import { EXIT_DEFER_MS } from '../core/orchestration/exec/exitOwner'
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
  close(): void
}

export function watchChatCoordinators(d: {
  acp: Pick<AcpSessionManager, 'subscribe' | 'record' | 'rows'>
  /** A Run's coordinator or external coordinator slot names it. */
  slotOf(sessionId: string): boolean
  rekey(a: { oldSessionId: string; newSessionId: string }): Promise<boolean>
  exited(e: { sessionId: string; exitCode: number }): Promise<void>
  log(line: string): void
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
    const of = d.acp.record(id)?.restartOf
    if (of !== undefined && d.slotOf(of)) void rekeyTo(of, id)
    if (s.type !== 'ended' || timers.has(id) || !d.slotOf(id)) return
    timers.set(id, setTimer(() => void settle(id), deferMs))
  })

  return {
    close() {
      closed = true
      unsubscribe()
      for (const t of timers.values()) t.cancel()
      timers.clear()
    }
  }
}

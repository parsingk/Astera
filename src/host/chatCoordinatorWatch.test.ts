import { describe, expect, it, vi } from 'vitest'
import { chatSlotHolders, watchChatCoordinators } from './chatCoordinatorWatch'
import type { AcpSessionSignal } from './acpSessions'

type Rec = { lifecycle: string; restartOf?: string }

const rig = (o: { slots?: Set<string> } = {}) => {
  const records = new Map<string, Rec>()
  const slots = o.slots ?? new Set<string>(['acp_1'])
  let cb: ((id: string, s: AcpSessionSignal) => void) | null = null
  const acp = {
    subscribe: (f: (id: string, s: AcpSessionSignal) => void) => {
      cb = f
      return () => {
        cb = null
      }
    },
    record: (id: string) => records.get(id) as never,
    rows: () => [...records].map(([id, r]) => ({ id, ...r }) as never)
  }
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []
  const rekey = vi.fn(async (a: { oldSessionId: string; newSessionId: string }) => {
    if (!slots.has(a.oldSessionId)) return false
    slots.delete(a.oldSessionId)
    slots.add(a.newSessionId)
    return true
  })
  const exited = vi.fn(async (_e: { sessionId: string; exitCode: number }) => {})
  const watch = watchChatCoordinators({
    acp,
    slotOf: (id) => slots.has(id),
    rekey,
    exited,
    log: () => {},
    deferMs: 3000,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false }
      timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    }
  })
  const signal = (id: string, s: AcpSessionSignal) => cb?.(id, s)
  const advance = async () => {
    for (const t of timers.splice(0)) if (!t.cancelled) t.fn()
    await new Promise((r) => setTimeout(r, 0))
  }
  return { records, signal, advance, rekey, exited, watch, slots }
}

describe('watchChatCoordinators', () => {
  it('a closed chat that still holds a slot is released after the defer, with exit 0', async () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'closed' })
    r.signal('acp_1', { type: 'ended' })
    expect(r.exited).not.toHaveBeenCalled()
    await r.advance()
    expect(r.exited).toHaveBeenCalledWith({ sessionId: 'acp_1', exitCode: 0 })
  })

  it('a failed chat is released with exit 1', async () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'failed' })
    r.signal('acp_1', { type: 'ended' })
    await r.advance()
    expect(r.exited).toHaveBeenCalledWith({ sessionId: 'acp_1', exitCode: 1 })
  })

  it('a disconnected chat keeps its slot', async () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'disconnected' })
    r.signal('acp_1', { type: 'ended' })
    await r.advance()
    expect(r.exited).not.toHaveBeenCalled()
  })

  it('a checkpoint restart moves the slot to the new chat and releases nothing', async () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'closed' })
    r.signal('acp_1', { type: 'ended' })
    r.records.set('acp_2', { lifecycle: 'ready', restartOf: 'acp_1' })
    r.signal('acp_2', { type: 'status', status: 'idle' })
    await new Promise((x) => setTimeout(x, 0))
    expect(r.rekey).toHaveBeenCalledWith({ oldSessionId: 'acp_1', newSessionId: 'acp_2' })
    await r.advance()
    expect(r.exited).not.toHaveBeenCalled()
  })

  it('a successor found only at the defer still takes the slot', async () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'closed' })
    r.signal('acp_1', { type: 'ended' })
    r.records.set('acp_2', { lifecycle: 'ready', restartOf: 'acp_1' })
    await r.advance()
    expect(r.rekey).toHaveBeenCalledWith({ oldSessionId: 'acp_1', newSessionId: 'acp_2' })
    expect(r.exited).not.toHaveBeenCalled()
  })

  it('a chat no slot names is left alone', async () => {
    const r = rig({ slots: new Set() })
    r.records.set('acp_1', { lifecycle: 'closed' })
    r.records.set('acp_2', { lifecycle: 'ready', restartOf: 'acp_1' })
    r.signal('acp_1', { type: 'ended' })
    r.signal('acp_2', { type: 'status', status: 'idle' })
    await r.advance()
    expect(r.exited).not.toHaveBeenCalled()
    expect(r.rekey).not.toHaveBeenCalled()
  })
})

describe('chatSlotHolders', () => {
  it('lists rows whose lifecycle is not closed or failed, and nothing for null', () => {
    const rows = [
      { id: 'acp_a', lifecycle: 'ready' },
      { id: 'acp_b', lifecycle: 'closed' },
      { id: 'acp_c', lifecycle: 'failed' },
      { id: 'acp_d', lifecycle: 'disconnected' }
    ]
    expect(chatSlotHolders({ rows: () => rows as never })).toEqual(['acp_a', 'acp_d'])
    expect(chatSlotHolders(null)).toEqual([])
  })
})

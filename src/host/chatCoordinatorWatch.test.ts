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
  const noTools = vi.fn(async (_id: string) => {})
  const watch = watchChatCoordinators({
    acp,
    slotOf: (id) => slots.has(id),
    rekey,
    exited,
    noTools,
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
  return { records, signal, advance, rekey, exited, noTools, watch, slots }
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

describe('the first turn of a chat coordinator', () => {
  const working = { type: 'status', status: 'working' } as const
  const idle = { type: 'status', status: 'idle' } as const

  it('marks an armed chat whose first turn ends with no tool call', () => {
    const r = rig()
    r.watch.arm('acp_1')
    r.signal('acp_1', working)
    r.signal('acp_1', idle)
    expect(r.noTools).toHaveBeenCalledTimes(1)
    expect(r.noTools).toHaveBeenCalledWith('acp_1')
    r.signal('acp_1', working)
    r.signal('acp_1', idle)
    expect(r.noTools).toHaveBeenCalledTimes(1)
  })

  it('a tool call during the first turn disarms it', () => {
    const r = rig()
    r.watch.arm('acp_1')
    r.signal('acp_1', working)
    r.watch.used('acp_1')
    r.signal('acp_1', idle)
    expect(r.noTools).not.toHaveBeenCalled()
  })

  it('a tool call before the arm (the turn starts inside the create) disarms it too', () => {
    const r = rig()
    r.watch.used('acp_00000000000a')
    r.watch.arm('acp_00000000000a')
    r.signal('acp_00000000000a', working)
    r.signal('acp_00000000000a', idle)
    expect(r.noTools).not.toHaveBeenCalled()
  })

  it('a call by an owner that is no chat is not remembered', () => {
    const r = rig()
    r.watch.used('agt_x')
    r.watch.arm('agt_x')
    r.signal('agt_x', working)
    r.signal('agt_x', idle)
    expect(r.noTools).toHaveBeenCalledWith('agt_x')
  })

  it('an ended chat forgets its call', () => {
    const r = rig()
    r.watch.used('acp_00000000000a')
    r.signal('acp_00000000000a', { type: 'ended' })
    r.watch.arm('acp_00000000000a')
    r.signal('acp_00000000000a', working)
    r.signal('acp_00000000000a', idle)
    expect(r.noTools).toHaveBeenCalledTimes(1)
  })

  it('a chat armed while its turn already runs is marked when that turn ends', () => {
    const r = rig()
    r.records.set('acp_1', { lifecycle: 'running' })
    r.watch.arm('acp_1')
    r.signal('acp_1', idle)
    expect(r.noTools).toHaveBeenCalledTimes(1)
  })

  it('an unarmed chat is never marked', () => {
    const r = rig()
    r.signal('acp_1', working)
    r.signal('acp_1', idle)
    expect(r.noTools).not.toHaveBeenCalled()
  })

  it('a chat that ends during its first turn is not marked', () => {
    const r = rig()
    r.watch.arm('acp_1')
    r.signal('acp_1', working)
    r.signal('acp_1', { type: 'ended' })
    r.signal('acp_1', idle)
    expect(r.noTools).not.toHaveBeenCalled()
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

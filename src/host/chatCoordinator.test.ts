import { describe, it, expect, vi } from 'vitest'
import { startChatCoordinator } from './chatCoordinator'
import type { HostSession } from '../core/orchestration/command'

// A registered agent that coordinates from an ACP chat: the Host opens the chat with no prompt, and the command layer calls
// `afterAttach` once the Run's slot holds the chat; that sends the brief (and arms the first-turn watch just before).
describe('startChatCoordinator', () => {
  const row: HostSession = { id: 'acp_00000000000a', kind: 'chat', title: 'Coordinator · run_0123456789', accountId: null, cwd: 'D:/p', alive: true, state: 'unknown' }
  const BRIEF = 'BRIEF\nsecond line'
  const busy = (): Error => Object.assign(new Error('session acp_00000000000a is running: a prompt is sent only when it is ready'), { code: 'BUSY' })
  const ask = { runId: 'run_0123456789abcdef', cwd: 'D:/p', agentId: 'ext_1', brief: BRIEF }

  /** A manager stand-in whose `signal` drives the subscribers, and whose record says the lifecycle. */
  function manager(lifecycle: string = 'ready') {
    const subs = new Set<(id: string, s: { type: 'status'; status: 'idle' | 'working' | 'waiting' } | { type: 'ended' }) => void>()
    const state = { lifecycle }
    return {
      state,
      create: vi.fn(async () => row),
      send: vi.fn(async () => ({ sent: true as const })),
      record: vi.fn(() => ({ lifecycle: state.lifecycle }) as never),
      subscribe: vi.fn((cb: never) => {
        subs.add(cb)
        return () => void subs.delete(cb)
      }),
      signal: (s: { type: 'status'; status: 'idle' | 'working' | 'waiting' } | { type: 'ended' }) => subs.forEach((cb) => cb('acp_00000000000a', s)),
      subs
    }
  }
  type M = ReturnType<typeof manager>

  it("opens the agent's chat with no prompt, titled as a terminal coordinator is, and sends nothing yet", async () => {
    const m = manager()
    const r = await startChatCoordinator({ acp: m }, ask)
    expect(r.sessionId).toBe('acp_00000000000a')
    expect(typeof r.afterAttach).toBe('function')
    expect(m.create).toHaveBeenCalledTimes(1)
    expect(m.create).toHaveBeenCalledWith(
      { agentId: 'ext_1', cwd: 'D:/p', title: 'Coordinator · run_01234567', startedBy: 'agent' },
      { callerBoxed: false }
    )
    expect(m.create.mock.calls[0] as unknown[]).not.toContainEqual(expect.objectContaining({ prompt: expect.anything() }))
    expect(m.send).not.toHaveBeenCalled()
  })

  it('afterAttach arms the watch, then sends the brief', async () => {
    const m = manager()
    const order: string[] = []
    m.send.mockImplementation(async () => {
      order.push('send')
      return { sent: true as const }
    })
    const r = await startChatCoordinator({ acp: m, arm: (id) => void order.push(`arm ${id}`) }, ask)
    await r.afterAttach()
    expect(order).toEqual(['arm acp_00000000000a', 'send'])
    expect(m.send).toHaveBeenCalledWith('acp_00000000000a', BRIEF)
  })

  it('a send that is refused as busy is retried once the chat reads idle, and the retry does not hold the start', async () => {
    const m: M = manager('running')
    m.send.mockRejectedValueOnce(busy())
    const logs: string[] = []
    const r = await startChatCoordinator({ acp: m, log: (l) => void logs.push(l), idleWaitMs: 5000 }, ask)
    await r.afterAttach()
    expect(m.send).toHaveBeenCalledTimes(1)
    m.state.lifecycle = 'ready'
    m.signal({ type: 'status', status: 'idle' })
    await vi.waitFor(() => expect(m.send).toHaveBeenCalledTimes(2))
    expect(m.send).toHaveBeenLastCalledWith('acp_00000000000a', BRIEF)
    await vi.waitFor(() => expect(m.subs.size).toBe(0))
    expect(logs.join('\n')).not.toContain(BRIEF)
  })

  it('gives up after the bound, logs it, and never logs the brief', async () => {
    const m: M = manager('running')
    m.send.mockRejectedValue(busy())
    const logs: string[] = []
    const r = await startChatCoordinator({ acp: m, log: (l) => void logs.push(l), idleWaitMs: 20 }, ask)
    await r.afterAttach()
    await vi.waitFor(() => expect(logs.join('\n')).toContain('gave up'))
    expect(m.send).toHaveBeenCalledTimes(1)
    expect(m.subs.size).toBe(0)
    expect(logs.join('\n')).not.toContain('second line')
  })

  it('a send refused for another reason rejects, for the command layer to log', async () => {
    const m = manager()
    m.send.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'NOT_FOUND' }))
    const r = await startChatCoordinator({ acp: m }, ask)
    await expect(r.afterAttach()).rejects.toThrow('gone')
  })
})

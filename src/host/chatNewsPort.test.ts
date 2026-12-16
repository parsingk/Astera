import { describe, expect, it, vi } from 'vitest'
import { chatNewsPort } from './chatNewsPort'
import type { AgentInput, AgentInputResult } from '../core/sessions/agentInput'

const ID = 'acp_00000000000a'

const port = (result: AgentInputResult, turns: { role: 'user' | 'assistant'; text: string; tools: string[] }[] = []) => {
  const deliver = vi.fn(async (_id: string, _text: string, _by: string) => result)
  const chatTurns = vi.fn(async (_id: string, _last: number) => turns)
  const p = chatNewsPort({ acp: () => ({ has: (id: string) => id === ID, chatTurns }), input: () => ({ deliver }) as AgentInput })
  return { p, deliver, chatTurns }
}

describe('chatNewsPort', () => {
  it('send maps the deliver results, always by news', async () => {
    const cases: [AgentInputResult, string][] = [
      [{ ok: true }, 'sent'],
      [{ ok: false, code: 'BUSY', reason: 'not-ready' }, 'busy'],
      [{ ok: false, code: 'ENDED' }, 'ended'],
      [{ ok: false, code: 'NOT_FOUND' }, 'gone']
    ]
    for (const [r, want] of cases) {
      const { p, deliver } = port(r)
      expect(await p.send(ID, 'hi')).toBe(want)
      expect(deliver).toHaveBeenCalledWith(ID, 'hi', 'news')
    }
  })

  it('carried is true only when a user turn among the last 8 holds the marker', async () => {
    const a = port({ ok: true }, [{ role: 'user', text: 'Astera: 1 new message [dlv_1]', tools: [] }])
    expect(await a.p.carried(ID, '[dlv_1]')).toBe(true)
    expect(a.chatTurns).toHaveBeenCalledWith(ID, 8)
    expect(await a.p.carried(ID, '[dlv_2]')).toBe(false)
    const b = port({ ok: true }, [{ role: 'assistant', text: 'I saw [dlv_1]', tools: [] }])
    expect(await b.p.carried(ID, '[dlv_1]')).toBe(false)
  })

  it('isChat is an acp_ id the manager holds', () => {
    const { p } = port({ ok: true })
    expect(p.isChat(ID)).toBe(true)
    expect(p.isChat('acp_00000000000b')).toBe(false)
    expect(p.isChat('agt_00000000000a')).toBe(false)
  })
})

// The Host's one input path into agent sessions (release step 5 task 1): nothing is typed while the agent works, shows
// a prompt or is in a state nobody has read, and no Enter follows a paste when a prompt opened meanwhile.
import { describe, it, expect, vi } from 'vitest'
import type { SessionState } from '../core/hooks/sessionState'
import { agentInputText } from '../core/sessions/agentInput'
import { createAgentInput } from './agentInput'

type Turn = { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null; resendsEnter?: true }
const FREE: Turn = { alive: true, state: 'waiting', prompt: null }
const AGT = 'agt_0123456789ab'
const ACP = 'acp_0123456789ab'

function rig(turns: Array<Turn | null> = [FREE], o: { acp?: { has: (id: string) => boolean; send: (id: string, t: string) => Promise<unknown>; record?: (id: string) => { lifecycle: string } | undefined } | null } = {}) {
  const writes: Array<{ data: string; by: { person: true } | undefined }> = []
  let clock = 1_000
  let calls = 0
  const agentTurn = vi.fn((_id: string, _since?: number): Turn | null => turns[Math.min(calls++, turns.length - 1)] ?? null)
  const input = createAgentInput({
    agentTurn,
    agentPty: () => 'pty-1',
    write: (_pty, data, by) => void writes.push({ data, by }),
    lastOutput: () => clock,
    acp: () => (o.acp ?? null) as never,
    // a fake clock the waits advance, so the quiet wait ends at once
    wait: async (ms) => void (clock += ms),
    now: () => clock
  })
  return { input, writes, agentTurn }
}

describe('createAgentInput', () => {
  it.each([
    ['permission' as const],
    ['question' as const]
  ])('refuses at a %s prompt', async (prompt) => {
    const r = rig([{ alive: true, state: 'waiting', prompt }])
    expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt' })
    expect(r.writes).toEqual([])
  })

  it('refuses while working or unknown', async () => {
    const w = rig([{ alive: true, state: 'working', prompt: null }])
    expect(await w.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'BUSY', reason: 'working' })
    const u = rig([{ alive: true, state: 'unknown', prompt: null }])
    expect(await u.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'BUSY', reason: 'unknown' })
    expect(w.writes).toEqual([])
    expect(u.writes).toEqual([])
  })

  it('an ended or unknown session', async () => {
    const e = rig([{ alive: false, state: 'unknown', prompt: null }])
    expect(await e.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'ENDED' })
    const n = rig([null], { acp: { has: () => false, send: async () => ({}) } })
    expect(await n.input.deliver('agt_ffffffffffff', 'go', 'schedule')).toEqual({ ok: false, code: 'NOT_FOUND' })
    expect(e.writes.length + n.writes.length).toBe(0)
  })

  it('types then Enter when free', async () => {
    const r = rig()
    expect(await r.input.deliver(AGT, 'fix the tests', 'schedule')).toEqual({ ok: true })
    expect(r.writes.map((w) => w.data)).toEqual(['fix the tests', '\r'])
  })

  // dsh-tui's input box can let an Enter go by while it gets ready (as Orca found): its Enter is given again each second, for
  // thirty seconds at most, until its state moves; asked with the time of the first Enter, an unmoved state reads unknown
  describe('an agent that can miss an Enter', () => {
    const READY: Turn = { ...FREE, resendsEnter: true }
    const UNMOVED: Turn = { alive: true, state: 'unknown', prompt: null }
    it('is given it again each second until its state moves', async () => {
      const r = rig([READY, READY, UNMOVED, UNMOVED, { alive: true, state: 'working', prompt: null }])
      expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: true })
      expect(r.writes.map((w) => w.data)).toEqual(['go', '\r', '\r', '\r'])
      // Asked with the time of the first Enter
      expect(r.agentTurn.mock.calls.slice(2).every((c) => typeof (c as unknown[])[1] === 'number')).toBe(true)
    })
    it('for thirty seconds at most, and not once its state moved to a question', async () => {
      const r = rig([READY, READY, UNMOVED])
      expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: true })
      expect(r.writes.map((w) => w.data)).toEqual(['go', '\r', ...Array(30).fill('\r')])
      const q = rig([READY, READY, { alive: true, state: 'waiting', prompt: 'permission' }])
      await q.input.deliver(AGT, 'go', 'schedule')
      expect(q.writes.map((w) => w.data)).toEqual(['go', '\r'])
      const gone = rig([READY, READY, { alive: false, state: 'unknown', prompt: null }])
      await gone.input.deliver(AGT, 'go', 'schedule')
      expect(gone.writes.map((w) => w.data)).toEqual(['go', '\r'])
    })
  })

  it('no Enter when a prompt opened after the paste', async () => {
    const r = rig([FREE, { alive: true, state: 'waiting', prompt: 'question' }])
    expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt', typed: true })
    expect(r.writes.map((w) => w.data)).toEqual(['go'])
  })

  it.each([
    ['working' as const, { alive: true, state: 'working' as const, prompt: null }],
    ['unknown' as const, { alive: true, state: 'unknown' as const, prompt: null }]
  ])('no Enter when the agent reads %s after the paste', async (reason, turn) => {
    const r = rig([FREE, turn])
    expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'BUSY', reason, typed: true })
    expect(r.writes.map((w) => w.data)).toEqual(['go'])
  })

  it('no Enter when the session ended after the paste', async () => {
    const r = rig([FREE, { alive: false, state: 'unknown', prompt: null }])
    expect(await r.input.deliver(AGT, 'go', 'schedule')).toEqual({ ok: false, code: 'ENDED', typed: true })
    expect(r.writes.map((w) => w.data)).toEqual(['go'])
  })

  it("a slack delivery is a person's, a schedule's is not", async () => {
    const s = rig()
    await s.input.deliver(AGT, 'hi', 'slack')
    expect(s.writes.map((w) => w.by)).toEqual([{ person: true }, { person: true }])
    const c = rig()
    await c.input.deliver(AGT, 'hi', 'schedule')
    expect(c.writes.map((w) => w.by)).toEqual([undefined, undefined])
  })

  // Release step 9: the Host continuing a session after its limit lifted is not a person typing, as a schedule's round is not
  it("by 'limit' writes no person flag", async () => {
    const r = rig()
    expect(await r.input.deliver(AGT, 'Continue the work', 'limit')).toEqual({ ok: true })
    expect(r.writes).toEqual([
      { data: 'Continue the work', by: undefined },
      { data: '\r', by: undefined }
    ])
    // And it is held to the same checks: nothing at a prompt
    const prompt = rig([{ alive: true, state: 'waiting', prompt: 'question' }])
    expect(await prompt.input.deliver(AGT, 'go', 'limit')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt' })
    expect(prompt.writes).toEqual([])
  })

  // Release step 7: the browser's send from the app is a person's, under the same checks as every other delivery
  it("a person's delivery from the app writes as a person, and only when the agent is free", async () => {
    const p = rig()
    expect(await p.input.deliver(AGT, 'look at this', 'person')).toEqual({ ok: true })
    expect(p.writes).toEqual([
      { data: 'look at this', by: { person: true } },
      { data: '\r', by: { person: true } }
    ])
    const prompt = rig([{ alive: true, state: 'waiting', prompt: 'permission' }])
    expect(await prompt.input.deliver(AGT, 'go', 'person')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt' })
    const working = rig([{ alive: true, state: 'working', prompt: null }])
    expect(await working.input.deliver(AGT, 'go', 'person')).toEqual({ ok: false, code: 'BUSY', reason: 'working' })
    expect(prompt.writes.length + working.writes.length).toBe(0)
    // A prompt that opened while the text was drawn gets no Enter
    const late = rig([FREE, { alive: true, state: 'waiting', prompt: 'question' }])
    expect(await late.input.deliver(AGT, 'go', 'person')).toEqual({ ok: false, code: 'BUSY', reason: 'prompt', typed: true })
    expect(late.writes).toEqual([{ data: 'go', by: { person: true } }])
  })

  it('agentInputText', async () => {
    expect(agentInputText('a\r\nb\n\nc')).toBe('a b c')
    expect(agentInputText('a\x1bb\x03c')).toBe('abc')
    expect(agentInputText('  hi  ')).toBe('hi')
    expect(agentInputText('\n \n')).toBe('')
    const r = rig()
    expect(await r.input.deliver(AGT, '\n \n', 'slack')).toEqual({ ok: false, code: 'EMPTY' })
    expect(r.writes).toEqual([])
  })

  it('types the cleaned text', async () => {
    const r = rig()
    await r.input.deliver(AGT, 'a\r\nb\x1b', 'slack')
    expect(r.writes.map((w) => w.data)).toEqual(['a b', '\r'])
  })

  it('acp sessions go to acp.send', async () => {
    const send = vi.fn(async () => ({}))
    const r = rig([FREE], { acp: { has: (id) => id === ACP, send } })
    expect(await r.input.deliver(ACP, 'line1\nline2', 'schedule')).toEqual({ ok: true })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(ACP, 'line1\nline2')
    expect(r.writes).toEqual([])
    const busy = rig([FREE], { acp: { has: () => true, send: async () => Promise.reject(Object.assign(new Error('x'), { code: 'BUSY' })), record: () => ({ lifecycle: 'starting' }) } })
    expect(await busy.input.deliver(ACP, 'go', 'slack')).toEqual({ ok: false, code: 'BUSY', reason: 'not-ready' })
    const gone = rig([FREE], { acp: { has: () => true, send: async () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' })) } })
    expect(await gone.input.deliver(ACP, 'go', 'slack')).toEqual({ ok: false, code: 'NOT_FOUND' })
  })

  // An ended chat is ENDED (Slack says the session ended), a starting one is still not-ready
  it.each(['closed', 'failed', 'disconnected', 'closing'])('a %s acp session answers ENDED, a starting one BUSY not-ready', async (lifecycle) => {
    const busy = () => Promise.reject(Object.assign(new Error('x'), { code: 'BUSY' }))
    const ended = rig([FREE], { acp: { has: () => true, send: busy, record: () => ({ lifecycle }) } })
    expect(await ended.input.deliver(ACP, 'go', 'slack')).toEqual({ ok: false, code: 'ENDED' })
    const starting = rig([FREE], { acp: { has: () => true, send: busy, record: () => ({ lifecycle: 'starting' }) } })
    expect(await starting.input.deliver(ACP, 'go', 'slack')).toEqual({ ok: false, code: 'BUSY', reason: 'not-ready' })
  })

  it('one delivery at a time per session', async () => {
    const r = rig()
    const [a, b] = await Promise.all([r.input.deliver(AGT, 't1', 'schedule'), r.input.deliver(AGT, 't2', 'schedule')])
    expect([a, b]).toEqual([{ ok: true }, { ok: true }])
    expect(r.writes.map((w) => w.data)).toEqual(['t1', '\r', 't2', '\r'])
  })
})

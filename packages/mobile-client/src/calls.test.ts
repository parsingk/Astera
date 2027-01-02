import { describe, expect, it } from 'vitest'
import type { ControllerFrame } from '../../../src/core/remote/frames'
import { fakeClock, settled } from '../test/fakes'
import { createCalls, type Reply } from './calls'

const make = () => {
  const clock = fakeClock()
  const sent: Array<Extract<ControllerFrame, { t: 'call' }>> = []
  const at = { live: true }
  const calls = createCalls({ send: (f) => (at.live ? (sent.push(f as never), true) : false), platform: clock })
  return { clock, sent, at, calls }
}
/** What a promise gave by now, or 'open'. */
const now = async (p: Promise<Reply>): Promise<Reply | 'open'> => {
  let got: Reply | 'open' = 'open'
  void p.then((r) => (got = r))
  await settled()
  return got
}

describe('a call', () => {
  it('gets its own answer, whichever comes first', async () => {
    const c = make()
    const [a, b] = [c.calls.call('jobs-list', {}), c.calls.call('jobs-get', { id: 'job_1' }, { request: 'rq1' })]
    expect(c.sent).toEqual([
      { t: 'call', id: c.sent[0].id, cmd: 'jobs-list', args: {} },
      { t: 'call', id: c.sent[1].id, cmd: 'jobs-get', args: { id: 'job_1' }, request: 'rq1' }
    ])
    expect(c.sent[0].id).not.toBe(c.sent[1].id)
    c.calls.frame({ t: 'result', id: c.sent[1].id, status: 404, body: { error: 'x', code: 'NOT_FOUND' } })
    c.calls.frame({ t: 'result', id: c.sent[0].id, status: 200, body: [1] })
    expect(await a).toEqual({ ok: true, body: [1] })
    expect(await b).toEqual({ ok: false, status: 404, body: { error: 'x', code: 'NOT_FOUND' } })
    expect(c.clock.waiting()).toBe(0)
  })

  it('refused before the computer ran it is answered so', async () => {
    const c = make()
    const a = c.calls.call('jobs-list', {})
    c.calls.frame({ t: 'error', id: c.sent[0].id, code: 'RUNTIME_BUSY', message: 'm' })
    expect(await a).toEqual({ ok: false, status: 503, body: { error: 'm', code: 'RUNTIME_BUSY' } })
  })

  it('a refusal whose body is no record has an empty one', async () => {
    const c = make()
    const a = c.calls.call('jobs-list', {})
    c.calls.frame({ t: 'result', id: c.sent[0].id, status: 500, body: 'oops' })
    expect(await a).toEqual({ ok: false, status: 500, body: {} })
  })

  it('with no answer in its time is late, and what comes after goes nowhere', async () => {
    const c = make()
    const [a, long] = [c.calls.call('jobs-list', {}), c.calls.call('events-poll', {}, { ms: 45_000 })]
    await c.clock.pass(19_999)
    expect(await now(a)).toBe('open')
    await c.clock.pass(1)
    expect(await a).toEqual({ ok: null, why: 'late' })
    c.calls.frame({ t: 'result', id: c.sent[0].id, status: 200, body: {} })
    expect(await now(long)).toBe('open')
    await c.clock.pass(25_000)
    expect(await long).toEqual({ ok: null, why: 'late' })
  })

  it('open when the connection goes is answered so, and one made after it on the next is not', async () => {
    const c = make()
    const [a, b] = [c.calls.call('jobs-list', {}), c.calls.call('jobs-list', {})]
    c.calls.ended()
    expect([await a, await b]).toEqual([{ ok: null, why: 'ended' }, { ok: null, why: 'ended' }])
    const next = c.calls.call('jobs-list', {})
    c.calls.frame({ t: 'result', id: c.sent[0].id, status: 200, body: 'of the one before' })
    expect(await now(next)).toBe('open')
  })

  it('whose connection goes while it is sent is answered so at once', async () => {
    const clock = fakeClock()
    const calls = createCalls({ platform: clock, send: () => (calls.ended(), true) })
    expect(await now(calls.call('jobs-list', {}))).toEqual({ ok: null, why: 'ended' })
    expect(clock.waiting()).toBe(0)
  })

  it('is not sent while there is no connection', async () => {
    const c = make()
    c.at.live = false
    expect(await c.calls.call('jobs-list', {})).toEqual({ ok: null, why: 'not-live' })
    expect([c.sent, c.clock.waiting()]).toEqual([[], 0])
  })
})

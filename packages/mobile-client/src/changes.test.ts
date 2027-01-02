import { describe, expect, it } from 'vitest'
import { fakePlatform, settled, type FakePlatform } from '../test/fakes'
import type { Reply } from './calls'
import { createChanges, type ChangeEnd, type OpenChange } from './changes'

type Asked = { cmd: string; args: Record<string, unknown>; request?: string; give(r: Reply): void }
const KEY = 'changes:rt_1'

const make = async (p: FakePlatform = fakePlatform()) => {
  const asked: Asked[] = []
  const at = { boot: 'b1', grant: 'g1', live: true }
  const told: Array<[string, ChangeEnd]> = []
  const changes = createChanges({
    runtimeId: 'rt_1',
    platform: p.platform,
    standing: () => (at.live ? { boot: at.boot, grant: at.grant } : null),
    onChange: () => {},
    calls: {
      call: (cmd, args, over = {}) => {
        if (!at.live) return Promise.resolve({ ok: null, why: 'not-live' })
        p.did.push(`ask ${cmd}`)
        return new Promise((give) => asked.push({ cmd, args, ...(over.request !== undefined ? { request: over.request } : {}), give }))
      }
    }
  })
  await changes.load()
  changes.onSettled((c: OpenChange, e) => told.push([c.id, e]))
  /** The frames of the change itself, and the questions about it. */
  const of = (cmd: string): Asked[] => asked.filter((a) => a.cmd === cmd)
  const lose = async () => {
    at.live = false
    for (const a of asked.splice(0)) a.give({ ok: null, why: 'ended' })
    changes.ended()
    await settled()
  }
  const back = async () => {
    at.live = true
    changes.live()
    await settled()
  }
  return { p, asked, at, told, changes, of, lose, back, kept: () => JSON.parse(p.store.kept.get(KEY) ?? '[]') as OpenChange[] }
}
const shown = (state: string, response?: { status: number; body: unknown }): Reply => ({ ok: true, body: { id: 'x', state, hostStartedAt: 'h', ...(response ? { response } : {}) } })
/** What an end gave by now. */
const now = async (p: Promise<ChangeEnd>): Promise<ChangeEnd | 'open'> => {
  let got: ChangeEnd | 'open' = 'open'
  void p.then((r) => (got = r))
  await settled()
  return got
}

describe('a change', () => {
  it('is written down before it is sent, without its words, and forgotten once it is answered', async () => {
    const c = await make()
    const { id, end } = c.changes.run('sessions-send', { id: 's1', text: 'a secret plan' })
    await settled()
    expect(c.p.did).toEqual([`set ${KEY}`, 'ask sessions-send'])
    expect(c.kept()).toEqual([{ id, cmd: 'sessions-send', target: 's1', at: c.p.clock.now(), boot: 'b1', grant: 'g1' }])
    expect(c.p.store.kept.get(KEY)).not.toContain('secret')
    expect(c.asked[0]).toMatchObject({ args: { id: 's1', text: 'a secret plan' }, request: id })
    expect(c.changes.unknown()).toEqual([])
    c.asked[0].give({ ok: true, body: { sent: true } })
    expect(await end).toEqual({ at: 'done', body: { sent: true } })
    await settled()
    expect(c.kept()).toEqual([])
    expect(c.told).toEqual([[id, { at: 'done', body: { sent: true } }]])
  })

  it('refused says what that means', async () => {
    const c = await make()
    const { end } = c.changes.run('sessions-send', { id: 's1', text: 'x' })
    await settled()
    const body = { error: 'e', code: 'SESSION_TEXT_LEFT', reason: 'prompt' }
    c.asked[0].give({ ok: false, status: 409, body })
    expect(await end).toEqual({ at: 'refused', said: { say: 'left-in-input', reason: 'prompt' }, body })
    await settled()
    expect(c.kept()).toEqual([])
  })

  it('pressed twice is one, and made again after it ended is another', async () => {
    const c = await make()
    const [a, b] = [c.changes.run('runs-stop', { id: 'r1' }), c.changes.run('runs-stop', { id: 'r1' })]
    expect(b.id).toBe(a.id)
    const other = c.changes.run('runs-stop', { id: 'r2' })
    expect(other.id).not.toBe(a.id)
    await settled()
    expect(c.of('runs-stop')).toHaveLength(2)
    c.asked[0].give({ ok: true, body: {} })
    await a.end
    expect(await b.end).toEqual({ at: 'done', body: {} })
    const again = c.changes.run('runs-stop', { id: 'r1' })
    expect(again.id).not.toBe(a.id)
    await settled()
    expect(c.of('runs-stop')).toHaveLength(3)
  })

  it('is not sent with no connection, nor when it cannot be written down', async () => {
    const c = await make()
    c.at.live = false
    expect(await c.changes.run('runs-stop', { id: 'r1' }).end).toEqual({ at: 'not-sent' })
    c.at.live = true
    c.p.store.fails = true
    expect(await c.changes.run('runs-stop', { id: 'r1' }).end).toEqual({ at: 'not-sent' })
    c.p.store.fails = false
    await c.back()
    expect(c.asked).toEqual([])
    expect(c.changes.unknown()).toEqual([])
  })
})

describe('a change that is slow to be written down', () => {
  it('is not sent on another connection than the one it was pressed on', async () => {
    const c = await make()
    let go = (): void => {}
    c.p.store.before = (what) => (what === `set ${KEY}` ? new Promise((r) => (go = r)) : undefined)
    const { end } = c.changes.run('runs-stop', { id: 'r1' })
    await settled()
    await c.lose()
    await c.back()
    c.p.store.before = null
    go()
    expect(await now(end)).toEqual({ at: 'not-sent' })
    expect(c.asked).toEqual([])
    expect(c.kept()).toEqual([])
  })

  it('is not sent after 10 seconds, nor is the next one while the store says nothing', async () => {
    const c = await make()
    c.p.store.before = () => new Promise(() => {})
    const first = c.changes.run('runs-stop', { id: 'r1' })
    await c.p.clock.pass(9_999)
    expect(await now(first.end)).toBe('open')
    const next = c.changes.run('runs-stop', { id: 'r2' })
    await c.p.clock.pass(1)
    expect(await now(first.end)).toEqual({ at: 'not-sent' })
    await c.p.clock.pass(10_000)
    expect(await now(next.end)).toEqual({ at: 'not-sent' })
    expect(c.asked).toEqual([])
  })
})

describe('a change whose answer was lost', () => {
  const lost = async (cmd = 'sessions-send', args: Record<string, unknown> = { id: 's1', text: 'x' }) => {
    const c = await make()
    const run = c.changes.run(cmd, args)
    await settled()
    await c.lose()
    return { ...c, ...run }
  }

  it('is asked about when the connection is back, and gives the answer it had', async () => {
    const c = await lost()
    expect(await now(c.end)).toBe('open')
    expect(c.changes.unknown()).toMatchObject([{ id: c.id, cmd: 'sessions-send', target: 's1' }])
    await c.back()
    expect(c.asked.map((a) => [a.cmd, a.args])).toEqual([['requests-show', { id: c.id }]])
    c.asked[0].give(shown('completed', { status: 200, body: { sent: true } }))
    expect(await c.end).toEqual({ at: 'done', body: { sent: true } })
    await settled()
    expect([c.changes.unknown(), c.kept()]).toEqual([[], []])
  })

  it('gives a refusal it had as well', async () => {
    const c = await lost()
    await c.back()
    const body = { error: 'e', code: 'SESSION_NOT_WAITING', reason: 'working' }
    c.asked[0].give(shown('completed', { status: 409, body }))
    expect(await c.end).toEqual({ at: 'refused', said: { say: 'not-waiting', reason: 'working' }, body })
  })

  it('is asked about after 20 seconds on a connection that still stands, and by the word of the computer', async () => {
    const c = await make()
    const late = c.changes.run('sessions-create', { project: 'p1', prompt: 'x' })
    const full = c.changes.run('runs-stop', { id: 'r1' })
    await settled()
    c.changes.run('tasks-recheck', { task: 't1' })
    await settled()
    expect(c.kept().map((k) => k.target)).toEqual(['p1', 'r1', 't1'])
    c.asked[0].give({ ok: null, why: 'late' })
    c.asked[1].give({ ok: false, status: 503, body: { error: 'e', code: 'RUNTIME_OUTCOME_UNKNOWN' } })
    await settled()
    expect(c.changes.unknown().map((u) => u.id)).toEqual([late.id, full.id])
    expect(c.of('requests-show').map((a) => a.args.id)).toEqual([late.id, full.id])
  })

  it('that still runs is asked about again after 2, 4, 8 and then every 15 seconds', async () => {
    const c = await lost()
    await c.back()
    for (const s of [2, 4, 8, 15, 15]) {
      c.asked.at(-1)!.give(shown('pending'))
      await settled()
      const asked = c.of('requests-show').length
      await c.p.clock.pass(s * 1000 - 1)
      expect(c.of('requests-show')).toHaveLength(asked)
      await c.p.clock.pass(1)
      expect(c.of('requests-show')).toHaveLength(asked + 1)
    }
    c.asked.at(-1)!.give(shown('completed', { status: 200, body: {} }))
    expect(await c.end).toEqual({ at: 'done', body: {} })
    await c.p.clock.pass(60_000)
    expect(c.of('sessions-send')).toEqual([])
  })

  it('did not land only when the same computer, still up, says so twice', async () => {
    const c = await lost()
    await c.back()
    c.asked[0].give(shown('absent'))
    // A frame of the connection that went may still be on its way
    expect(await now(c.end)).toBe('open')
    await c.p.clock.pass(5_000)
    expect(c.of('requests-show')).toHaveLength(2)
    c.asked[1].give(shown('absent'))
    expect(await c.end).toEqual({ at: 'not-landed' })
    await settled()
    expect(c.kept()).toEqual([])
  })

  it('that lands late, between the two, is done', async () => {
    const c = await lost()
    await c.back()
    c.asked[0].give(shown('absent'))
    await c.p.clock.pass(5_000)
    c.asked[1].give(shown('completed', { status: 200, body: {} }))
    expect(await c.end).toEqual({ at: 'done', body: {} })
  })

  it('is asked about on the next connection when this one goes with the word that there is no receipt', async () => {
    const c = await lost()
    await c.back()
    c.asked[0].give(shown('absent'))
    await c.lose()
    expect(await now(c.end)).toBe('open')
    await c.back()
    c.asked[0].give(shown('absent'))
    await c.p.clock.pass(5_000)
    c.asked[1].give(shown('absent'))
    expect(await c.end).toEqual({ at: 'not-landed' })
  })

  it('by a computer that will not say is one nobody can tell of once a receipt would have run out, unless it still runs', async () => {
    const c = await lost()
    await c.back()
    c.p.clock.sleep(55 * 60_000)
    c.asked[0].give(shown('pending'))
    await c.p.clock.pass(2_000)
    expect(await now(c.end)).toBe('open')
    c.asked[1].give({ ok: false, status: 500, body: {} })
    expect(await now(c.end)).toEqual({ at: 'lost' })
  })

  it.each([
    ['the computer started again', (c: { at: { boot: string } }) => void (c.at.boot = 'b2'), { at: 'lost', restarted: true }],
    ['the phone was given another grant', (c: { at: { grant: string } }) => void (c.at.grant = 'g2'), { at: 'lost' }],
    ['its receipt may have run out', (c: { p: FakePlatform }) => c.p.clock.sleep(55 * 60_000), { at: 'lost' }],
    ['the phone’s clock was set back', (c: { p: FakePlatform }) => c.p.clock.sleep(-3_600_000), { at: 'lost' }]
  ])('nobody can tell of when %s', async (_what, then, end) => {
    const c = await lost()
    then(c as never)
    await c.back()
    c.asked[0].give(shown('absent'))
    expect(await c.end).toEqual(end)
  })

  it('is still told of by the receipt, where there is one, after a grant was changed', async () => {
    const c = await lost()
    c.at.grant = 'g2'
    await c.back()
    c.asked[0].give(shown('completed', { status: 200, body: {} }))
    expect(await c.end).toEqual({ at: 'done', body: {} })
  })

  it('stays unknown while nobody answers, through more lost connections, and is one question at a time', async () => {
    const c = await lost()
    await c.back()
    c.changes.live()
    await settled()
    expect(c.asked).toHaveLength(1)
    await c.lose()
    await c.p.clock.pass(60_000)
    expect(c.changes.unknown()).toHaveLength(1)
    await c.back()
    expect(c.asked.map((a) => a.cmd)).toEqual(['requests-show'])
    // An answer of a shape nobody knows, or a refusal to say, is asked for again later
    c.asked[0].give({ ok: true, body: 'x' })
    await c.p.clock.pass(2_000)
    c.asked[1].give({ ok: false, status: 500, body: {} })
    await c.p.clock.pass(4_000)
    expect(c.asked).toHaveLength(3)
  })

  it('is asked about after the app was killed, and told to whoever listens then', async () => {
    const first = await lost('questions-answer', { id: 'q1', answer: 'yes' })
    const next = await make(first.p)
    expect(next.changes.unknown()).toMatchObject([{ id: first.id, target: 'q1' }])
    await next.back()
    expect(next.asked.map((a) => a.cmd)).toEqual(['requests-show'])
    next.asked[0].give(shown('completed', { status: 200, body: { id: 'q1', resolution: 'yes' } }))
    await settled()
    expect(next.told).toEqual([[first.id, { at: 'done', body: { id: 'q1', resolution: 'yes' } }]])
    expect(next.kept()).toEqual([])
  })

  it('is forgotten with the computer', async () => {
    const c = await lost()
    await c.changes.clear()
    expect([c.changes.unknown(), c.p.store.kept.has(KEY)]).toEqual([[], false])
    expect(await c.end).toEqual({ at: 'lost' })
    expect(c.told).toEqual([[c.id, { at: 'lost' }]])
    await c.back()
    expect(c.asked).toEqual([])
  })

  it('is not taken for none when the store could not be read', async () => {
    const c = await lost()
    c.p.store.before = () => {
      throw new Error('locked')
    }
    await expect(make(c.p)).rejects.toThrow('locked')
  })

  it('a record nobody can read is none', async () => {
    for (const text of ['{', '7', '[7,{"id":"a"}]']) {
      const p = fakePlatform()
      p.store.kept.set(KEY, text)
      expect((await make(p)).changes.unknown()).toEqual([])
    }
  })
})

describe('an answer somebody gave before', () => {
  it('to a question is told with what it was', async () => {
    const c = await make()
    const [mine, same] = [c.changes.run('questions-answer', { id: 'q1', answer: 'yes' }), c.changes.run('questions-answer', { id: 'q2', answer: 'yes' })]
    await settled()
    // The computer answers 200 either way, with the answer that holds
    c.asked[0].give({ ok: true, body: { id: 'q1', status: 'resolved', resolution: 'no' } })
    c.asked[1].give({ ok: true, body: { id: 'q2', status: 'resolved', resolution: 'yes' } })
    expect(await mine.end).toEqual({ at: 'answered-before', answer: 'no' })
    expect((await same.end).at).toBe('done')
  })

  it('to a card is told, though not what it was', async () => {
    const c = await make()
    const { end } = c.changes.run('sessions-answer', { id: 's1', request: 'c1', answer: { kind: 'approval', decision: 'accept' } })
    await settled()
    c.asked[0].give({ ok: false, status: 409, body: { error: 'e', reason: 'not-open' } })
    expect(await end).toEqual({ at: 'answered-before' })
  })
})

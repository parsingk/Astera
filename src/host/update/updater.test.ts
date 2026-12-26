// The wait before a change of version, and the leaving (remote update design §5.3, §5.4, §5.5).
import { describe, it, expect, vi } from 'vitest'
import { ANSWER_FIRST_MS, IN_FLIGHT_MAX_MS, NAMES_MAX, UPDATE_LOOK_MS, createHostUpdater } from './updater'
import type { UpdateEnds, WorkingItem } from '../../core/remote/update'

const ENDS: UpdateEnds = { sessions: 1, terminals: 2, coordinated: 0 }
const JOB: WorkingItem = { kind: 'job', name: 'Subtitles' }
const RUN: WorkingItem = { kind: 'run', name: 'dev' }

const rig = (o: { installed?: string | null; working?: WorkingItem[]; app?: boolean; handOver?: () => Promise<boolean> } = {}) => {
  let at = 0
  let timers: Array<{ due: number; fn: () => void }> = []
  const box = { installed: o.installed === undefined ? '1.6.0' : o.installed, working: o.working ?? [], app: o.app ?? false }
  const order: string[] = []
  const logs: string[] = []
  const settle = vi.fn(async () => void order.push('settle'))
  const d = {
    running: '1.5.12',
    installed: vi.fn(async () => box.installed),
    working: vi.fn(async () => ({ working: box.working, ends: ENDS })),
    hasApp: () => box.app,
    hold: vi.fn((v: string | null) => void order.push(`hold ${v}`)),
    wake: vi.fn(),
    settle,
    handOver: vi.fn(o.handOver ?? (async () => (order.push('handOver'), true))),
    leave: vi.fn(() => void order.push('leave')),
    log: (m: string) => void logs.push(m),
    now: () => at,
    after: (ms: number, fn: () => void) => {
      const t = { due: at + ms, fn }
      timers.push(t)
      return () => void (timers = timers.filter((x) => x !== t))
    }
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const pass = async (ms: number): Promise<void> => {
    const end = at + ms
    for (;;) {
      const next = timers.filter((t) => t.due <= end).sort((a, b) => a.due - b.due)[0]
      if (!next) break
      timers = timers.filter((x) => x !== next)
      at = next.due
      next.fn()
      await flush()
    }
    at = end
    await flush()
  }
  return { up: createHostUpdater(d), d, box, order, logs, pass, flush, timers: () => timers.length }
}

describe('asked to change', () => {
  it('when the work is done, with nothing at work: answers that it is leaving, then leaves', async () => {
    const r = rig()
    const said = await r.up.ask('idle')
    expect(said).toEqual({ status: 200, body: { state: 'leaving', installed: '1.6.0', running: '1.5.12', working: [], counts: { job: 0, session: 0, run: 0 }, more: 0, ends: ENDS } })
    // The answer goes out first: the link it travels on ends with the Host
    expect(r.d.leave).not.toHaveBeenCalled()
    await r.pass(ANSWER_FIRST_MS)
    expect(r.order).toEqual(['hold 1.6.0', 'handOver', 'settle', 'leave'])
    expect(r.d.settle).toHaveBeenCalledWith(IN_FLIGHT_MAX_MS)
  })

  it('now, with work under way: leaves all the same, and the answer says what was at work', async () => {
    const r = rig({ working: [JOB, RUN] })
    expect((await r.up.ask('now')).body).toMatchObject({ state: 'leaving', working: [JOB, RUN], ends: ENDS })
    await r.pass(ANSWER_FIRST_MS)
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('is refused with no newer version installed: none, the same, or an older one', async () => {
    for (const installed of [null, '1.5.12', '1.5.11']) {
      const r = rig({ installed })
      for (const when of ['idle', 'now'] as const) expect(await r.up.ask(when)).toMatchObject({ status: 409 })
      expect(r.d.hold).not.toHaveBeenCalled()
      await r.pass(60_000)
      expect(r.d.leave).not.toHaveBeenCalled()
    }
  })

  it('is refused while the desktop app is open on that computer: it would start its own Host again', async () => {
    const r = rig({ app: true })
    const said = await r.up.ask('now')
    expect(said.status).toBe(409)
    expect((said.body as { error: string }).error).toMatch(/Astera app is open/)
  })

  it('a second ask while it leaves answers the same and leaves once', async () => {
    const r = rig()
    await r.up.ask('now')
    expect((await r.up.ask('idle')).body).toMatchObject({ state: 'leaving' })
    await r.pass(5_000)
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('a starter that cannot be started keeps the Host, opens the gate again and says so', async () => {
    const r = rig({ handOver: async () => false })
    const said = await r.up.ask('now')
    expect(said.status).toBe(500)
    expect((said.body as { error: string }).error).toMatch(/could not be started/)
    expect(r.d.hold).toHaveBeenLastCalledWith(null)
    expect(r.d.wake).toHaveBeenCalled()
    await r.pass(60_000)
    expect(r.d.leave).not.toHaveBeenCalled()
  })
})

// Final review minor 5: the starter takes a moment, and a second ask came in between
describe('asked again while the starter is being started', () => {
  const slow = () => {
    let started = (_: boolean): void => {}
    const r = rig({ working: [JOB], handOver: () => new Promise<boolean>((resolve) => { started = resolve }) })
    return { r, started: (ok: boolean) => started(ok) }
  }

  it('a second ask starts no second one, and a cancel does not say that nothing happens', async () => {
    const { r, started } = slow()
    const first = r.up.ask('now')
    await r.flush()
    const [second, cancel] = [r.up.ask('now'), r.up.ask('cancel')]
    await r.flush()
    started(true)
    for (const said of [await first, await second, await cancel]) expect(said.body).toMatchObject({ state: 'leaving' })
    expect(r.d.handOver).toHaveBeenCalledTimes(1)
    await r.pass(ANSWER_FIRST_MS)
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('and when it cannot be started, each hears that nothing changes', async () => {
    const { r, started } = slow()
    const first = r.up.ask('now')
    await r.flush()
    const [second, cancel] = [r.up.ask('now'), r.up.ask('cancel')]
    await r.flush()
    started(false)
    expect((await first).status).toBe(500)
    expect((await second).status).toBe(500)
    expect((await cancel).body).toMatchObject({ state: 'none' })
  })
})

it('now changes even when what is at work cannot be read: that is when a person needs it', async () => {
  const r = rig()
  r.d.working.mockRejectedValue(new Error('registry'))
  expect((await r.up.ask('idle')).status).toBe(500)
  expect((await r.up.ask('now')).body).toMatchObject({ state: 'leaving', working: [] })
  expect(r.logs.join('\n')).toMatch(/could not be read/)
})

describe('waiting', () => {
  it('holds new work, and leaves after two quiet looks in a row', async () => {
    const r = rig({ working: [JOB] })
    expect((await r.up.ask('idle')).body).toMatchObject({ state: 'waiting', working: [JOB], ends: ENDS })
    expect(r.d.hold).toHaveBeenLastCalledWith('1.6.0')
    await r.pass(10 * 60_000)
    expect(r.d.leave).not.toHaveBeenCalled()
    r.box.working = []
    await r.pass(UPDATE_LOOK_MS)
    expect(r.d.handOver).not.toHaveBeenCalled()
    await r.pass(UPDATE_LOOK_MS + ANSWER_FIRST_MS)
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('work seen on the second look starts the count over', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.box.working = []
    await r.pass(UPDATE_LOOK_MS)
    r.box.working = [RUN]
    await r.pass(UPDATE_LOOK_MS)
    r.box.working = []
    await r.pass(UPDATE_LOOK_MS)
    expect(r.d.handOver).not.toHaveBeenCalled()
    await r.pass(UPDATE_LOOK_MS)
    expect(r.d.handOver).toHaveBeenCalledTimes(1)
  })

  it('asked again it answers the same, with one look at a time', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    expect((await r.up.ask('idle')).body).toMatchObject({ state: 'waiting', working: [JOB] })
    expect(r.timers()).toBe(1)
    expect(r.logs.filter((l) => l.includes('waiting to change'))).toHaveLength(1)
  })

  it('asked to change now, it stops waiting', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    expect((await r.up.ask('now')).body).toMatchObject({ state: 'leaving' })
    await r.pass(ANSWER_FIRST_MS)
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('called off, the gate opens and what waited starts', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    expect((await r.up.ask('cancel')).body).toMatchObject({ state: 'none', installed: '1.6.0' })
    expect(r.d.hold).toHaveBeenLastCalledWith(null)
    expect(r.d.wake).toHaveBeenCalledTimes(1)
    r.box.working = []
    await r.pass(60_000)
    expect(r.d.leave).not.toHaveBeenCalled()
    // With nothing to call off it is no error
    expect(await r.up.ask('cancel')).toMatchObject({ status: 200, body: { state: 'none' } })
    expect(r.d.wake).toHaveBeenCalledTimes(1)
  })

  it('the package taken back meanwhile calls it off', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.box.working = []
    r.box.installed = '1.5.12'
    await r.pass(2 * UPDATE_LOOK_MS)
    expect(r.d.hold).toHaveBeenLastCalledWith(null)
    expect(r.logs.at(-1)).toMatch(/called off.*no newer version/)
    await r.pass(60_000)
    expect(r.d.leave).not.toHaveBeenCalled()
  })

  it('an install that cannot be read for a moment (a package being replaced) is looked at again, not called off', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.box.working = []
    r.box.installed = null
    await r.pass(3 * UPDATE_LOOK_MS)
    expect(r.d.hold).toHaveBeenLastCalledWith('1.6.0')
    // An even newer one was put there: that is where it goes
    r.box.installed = '1.7.0'
    await r.pass(UPDATE_LOOK_MS + ANSWER_FIRST_MS)
    expect(r.d.hold).toHaveBeenLastCalledWith('1.7.0')
    expect(r.d.leave).toHaveBeenCalledTimes(1)
  })

  it('the desktop app opened on that computer meanwhile calls it off and says so', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.box.working = []
    r.box.app = true
    await r.pass(2 * UPDATE_LOOK_MS)
    expect(r.d.hold).toHaveBeenLastCalledWith(null)
    expect(r.logs.at(-1)).toMatch(/called off.*Astera app/)
  })

  it('a look that fails is no quiet look, and the wait goes on', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.d.working.mockRejectedValue(new Error('registry'))
    await r.pass(5 * UPDATE_LOOK_MS)
    expect(r.d.handOver).not.toHaveBeenCalled()
    expect(r.timers()).toBe(1)
    expect(r.logs.filter((l) => l.includes('registry'))).toHaveLength(1)
  })

  it('a starter that fails at the end calls the wait off and says so', async () => {
    const r = rig({ working: [JOB], handOver: async () => false })
    await r.up.ask('idle')
    r.box.working = []
    await r.pass(2 * UPDATE_LOOK_MS)
    expect(r.d.hold).toHaveBeenLastCalledWith(null)
    expect(r.logs.at(-1)).toMatch(/called off.*could not be started/)
  })

  it('the log says the wait with what it is for, and its end, once each', async () => {
    const r = rig({ working: [JOB, JOB, RUN] })
    await r.up.ask('idle')
    await r.pass(60_000)
    r.box.working = []
    await r.pass(3 * UPDATE_LOOK_MS)
    expect(r.logs).toEqual([
      'update: waiting to change from 1.5.12 to 1.6.0 for 2 jobs and 1 run; new Job work starts on the new version',
      'update: nothing is at work any more; leaving for 1.6.0'
    ])
  })

  it('disposed (the Host leaves for another reason), it looks no more', async () => {
    const r = rig({ working: [JOB] })
    await r.up.ask('idle')
    r.up.dispose()
    r.box.working = []
    await r.pass(60_000)
    expect(r.d.handOver).not.toHaveBeenCalled()
    expect(r.timers()).toBe(0)
  })
})

describe('what a window is shown', () => {
  it('nothing without a newer version', async () => {
    expect(await rig({ installed: '1.5.12' }).up.view()).toBeNull()
    expect(await rig({ installed: null }).up.view()).toBeNull()
  })

  it('what is installed, at work and would end, and whether it waits', async () => {
    const r = rig({ working: [JOB] })
    expect(await r.up.view()).toEqual({ installed: '1.6.0', running: '1.5.12', waiting: false, working: [JOB], counts: { job: 1, session: 0, run: 0 }, more: 0, ends: ENDS })
    await r.up.ask('idle')
    expect(await r.up.view()).toMatchObject({ waiting: true })
  })

  it('at most twenty names, and how many more', async () => {
    const r = rig({ working: Array.from({ length: 23 }, (_, n) => ({ kind: 'run' as const, name: `r${n}` })) })
    expect(NAMES_MAX).toBe(20)
    const v = await r.up.view()
    expect(v?.working).toHaveLength(20)
    expect(v?.more).toBe(3)
    expect(v?.counts).toEqual({ job: 0, session: 0, run: 23 })
  })
})

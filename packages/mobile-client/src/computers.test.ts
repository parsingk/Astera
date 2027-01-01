import { describe, expect, it } from 'vitest'
import { formatPhoneOffer } from '../../../src/core/remote/phoneText'
import { fakePlatform, settled, type FakePlatform, type FakeWire } from '../test/fakes'
import type { ChangeEnd } from './changes'
import { createMobileClient, type ComputerView, type MobileClient } from './computers'
import type { Computer, PairStep } from './pair'

const PIN = 'F'.repeat(43)
const grant = { actions: ['reply', 'approve', 'control', 'start'] as never[], projects: ['p1'], namesOnly: false }
const computer = (n: string, over: Partial<Computer> = {}): Computer => ({
  runtimeId: `rt_${n}`, name: `pc ${n}`, device: `ph_${n}`, pin: PIN, port: 47_831, addresses: [n], keyId: `key_${n}`, grant, pairedAt: 0, ...over
})
const job = (id: string, title: string) => ({ id, objective: title, cwd: 'C:/x', projectId: 'p1', createdAt: 't', outcome: 'running', progress: { done: 0, total: 1 }, questionsOpen: 0 })
const session = (id: string) => ({ id, kind: 'terminal', title: id, alive: true, state: 'working', provider: 'claude', projectId: 'p1' })

const answered = new WeakSet<object>()
/** The oldest call of this command nobody answered yet. */
const callOf = (w: FakeWire, cmd: string) => w.of('call').find((f) => f.cmd === cmd && !answered.has(f)) as (Record<string, unknown> & { id: string; args: Record<string, unknown> }) | undefined
const give = async (w: FakeWire, cmd: string, body: unknown, status = 200) => {
  const f = callOf(w, cmd)
  if (!f) throw new Error(`no open ${cmd}`)
  answered.add(f)
  w.gives({ t: 'result', id: f.id, status, body })
  await settled()
}
const signIn = async (w: FakeWire, over: Record<string, unknown> = {}) => {
  w.gives({ t: 'phone-challenge', nonce: 'N'.repeat(43), protocol: 1 })
  await settled()
  w.gives({
    t: 'phone-ready', protocol: 1, runtimeId: `rt_${w.address}`, displayName: `pc ${w.address}`, version: '1.6.0', bootId: `boot_${w.address}`, platform: 'win32',
    serverTime: '2026-12-30T00:00:00.000Z', device: { id: `ph_${w.address}`, name: 'Pixel' }, grant, ...over
  })
  await settled()
}
/** Its lists, as after every sign-in. */
const fill = async (w: FakeWire, o: { jobs?: unknown[]; sessions?: unknown[]; activity?: unknown[] } = {}) => {
  await give(w, 'events-poll', { events: [], cursor: 'c1', gap: false })
  await give(w, 'projects-list', [{ id: 'p1', name: 'app' }])
  await give(w, 'jobs-list', o.jobs ?? [])
  await give(w, 'questions-list', [])
  await give(w, 'sessions-list', o.sessions ?? [])
  await give(w, 'activity-list', { rows: o.activity ?? [] })
}
const CHOICES = { choices: { asks: true, ends: true, replies: true, quiet: null }, minute: 0, seeing: null }

const make = async (computers: unknown[], p: FakePlatform = fakePlatform()) => {
  if (computers.length > 0) p.store.kept.set('computers', JSON.stringify({ as: 1, computers }))
  for (const c of computers) if (typeof (c as Computer | null)?.keyId === 'string') p.keys.add((c as Computer).keyId)
  const client: MobileClient = createMobileClient({ platform: p.platform, version: '1.0.0', os: 'android' })
  await client.load()
  await settled()
  const at = (n: string): ComputerView => client.computers().find((c) => c.runtimeId === `rt_${n}`)!
  const wire = (n: string): FakeWire => p.wires.filter((w) => w.address === n).at(-1)!
  const kept = (): Array<Computer & { gone?: true }> => JSON.parse(p.store.kept.get('computers') ?? '{"computers":[]}').computers
  return { p, client, at, wire, kept }
}
const code = (n: string, runtimeId = `rt_${n}`) => formatPhoneOffer({ addresses: [n], port: 47_831, offer: 'O'.repeat(22), fingerprint: PIN, runtimeId, protocol: { min: 1, max: 1 } })
const pair = async (c: Awaited<ReturnType<typeof make>>, address: string, runtimeId?: string) => {
  const steps: PairStep[] = []
  const pairing = c.client.pair(code(address, runtimeId), 'Pixel', (s) => steps.push(s))
  await settled()
  c.wire(address).gives({ t: 'phone-paired', device: 'ph_new', runtimeId: runtimeId ?? `rt_${address}`, displayName: 'new name', grant })
  await settled()
  return { steps, done: pairing.done }
}

/** The person removes it while it is connected, and the computer does not answer. */
const unheard = async (c: Awaited<ReturnType<typeof make>>): Promise<{ removed: Promise<unknown> }> => {
  const removed = c.client.remove('rt_a')
  removed.catch(() => {})
  await settled()
  await c.p.clock.pass(5_000)
  return { removed }
}

describe('the paired computers', () => {
  it('are none at first; one that is paired is kept, listed and connected', async () => {
    const c = await make([])
    expect(c.client.computers()).toEqual([])
    let told = 0
    const off = c.client.on(() => void told++)
    const { steps, done } = await pair(c, 'a')
    expect(steps.map((s) => s.at)).toEqual(['connecting', 'paired'])
    expect((await done).at).toBe('paired')
    expect(told).toBeGreaterThan(0)
    expect(c.kept()).toMatchObject([{ runtimeId: 'rt_a', device: 'ph_new', keyId: [...c.p.keys][0] }])
    expect(c.at('a')).toMatchObject({ name: 'new name', grant, state: { at: 'signing-in' } })
    // Its own connection, not the one it was paired on
    expect(c.p.wires).toHaveLength(2)
    off()
    const before = told
    await signIn(c.wire('a'))
    expect(told).toBe(before)
    expect(c.at('a').state.at).toBe('live')
  })

  it('that cannot be kept is not paired, and leaves no key', async () => {
    const c = await make([])
    c.p.store.fails = true
    const { steps, done } = await pair(c, 'a')
    expect(await done).toEqual({ at: 'failed', why: 'failed' })
    expect(steps.at(-1)).toEqual({ at: 'failed', why: 'failed' })
    expect(c.client.computers()).toEqual([])
    expect(c.p.keys.size).toBe(0)
  })

  it('are all there at the next start, but for a record nobody can read', async () => {
    const c = await make([computer('a'), 7, { runtimeId: 'rt_x' }, { ...computer('y'), grant: { projects: [] } }, { ...computer('z'), addresses: [] }, computer('b')])
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_a', 'rt_b'])
    expect(c.p.wires.map((w) => w.address)).toEqual(['a', 'b'])
    for (const text of ['{', '7', '{"computers":7}']) {
      const p = fakePlatform()
      p.store.kept.set('computers', text)
      expect((await make([], p)).client.computers()).toEqual([])
    }
  })

  it('are not taken for none when the store could not be read', async () => {
    const p = fakePlatform()
    p.store.kept.set('computers', JSON.stringify({ as: 1, computers: [computer('a')] }))
    p.keys.add('key_a')
    const get = p.platform.store.get
    p.platform.store.get = async () => {
      throw new Error('the phone is locked')
    }
    const client = createMobileClient({ platform: p.platform, version: '1.0.0', os: 'ios' })
    await expect(client.load()).rejects.toThrow('locked')
    p.platform.store.get = get
    await client.load()
    expect(client.computers()).toHaveLength(1)
  })

  it('tell their name and what this phone was given as the computer says it last', async () => {
    const c = await make([computer('a')])
    const less = { ...grant, actions: [], projects: ['p2'] }
    await signIn(c.wire('a'), { displayName: 'studio', grant: less })
    expect(c.at('a')).toMatchObject({ name: 'studio', grant: less })
    expect(c.kept()).toMatchObject([{ name: 'studio', grant: less }])
    expect(c.at('a').may('sessions-send')).toEqual({ say: 'not-allowed' })
    expect(c.at('a').may('jobs-list')).toBeNull()
  })

  it('keep what worked of their addresses first', async () => {
    const c = await make([computer('a', { addresses: ['off', 'a'] })], fakePlatform({ reach: (x) => (x === 'off' ? 'no' : 'yes') }))
    await signIn(c.wire('a'))
    expect(c.kept()[0].addresses).toEqual(['a', 'off'])
    expect(c.at('a').addresses).toEqual(['a', 'off'])
  })

  it('learn at a sign-in where else they are, and are found there the next time', async () => {
    let there = 'a'
    const c = await make([computer('a')], fakePlatform({ reach: (x) => (x === there ? 'yes' : 'no') }))
    await signIn(c.wire('a'), { addresses: ['a', 'vpn'] })
    expect(c.kept()[0].addresses).toEqual(['a', 'vpn'])
    there = 'vpn'
    c.wire('a').drops()
    // As long as it may wait before the second try, which is put off by chance
    await c.p.clock.pass(2_500)
    await signIn(c.wire('vpn'), { runtimeId: 'rt_a', addresses: ['a', 'vpn'] })
    expect(c.at('a').state.at).toBe('live')
    expect(c.kept()[0].addresses).toEqual(['vpn', 'a'])
    // The person took one away on the computer
    c.wire('vpn').drops()
    await c.p.clock.pass(2_500)
    await signIn(c.wire('vpn'), { runtimeId: 'rt_a', addresses: ['vpn'] })
    expect(c.kept()[0].addresses).toEqual(['vpn'])
  })

  it('show nothing of what was kept once the person has it forgotten, and one that is connected is read anew', async () => {
    const first = await make([computer('a'), computer('b')])
    for (const n of ['a', 'b']) {
      await signIn(first.wire(n))
      await fill(first.wire(n), { jobs: [job('job_1', `of ${n}`)] })
    }
    await first.p.clock.pass(5_000)
    first.wire('b').drops()
    await settled()
    expect(first.at('b').jobs.value).toHaveLength(1)
    await first.client.forget()
    expect([first.at('a').jobs.value, first.at('b').jobs.value]).toEqual([null, null])
    expect([...first.p.store.kept.keys()].filter((k) => k.startsWith('names:'))).toEqual([])
    await give(first.wire('a'), 'jobs-list', [job('job_1', 'of a')])
    expect(first.at('a').jobs.value).toHaveLength(1)
    // It is still paired with both
    expect(first.kept().map((x) => x.runtimeId)).toEqual(['rt_a', 'rt_b'])
  })

  it('are not said to be forgotten where the store would not let them go', async () => {
    const c = await make([computer('a')])
    c.p.store.before = (what) => {
      if (what === 'drop names:rt_a') throw new Error('locked')
    }
    await expect(c.client.forget()).rejects.toThrow('locked')
  })

  it('are the same objects while nothing of them changed', async () => {
    const c = await make([computer('a'), computer('b')])
    const [all, a, b] = [c.client.computers(), c.at('a'), c.at('b')]
    expect(c.client.computers()).toBe(all)
    await signIn(c.wire('a'))
    expect(c.client.computers()).not.toBe(all)
    expect(c.at('a')).not.toBe(a)
    expect(c.at('b')).toBe(b)
  })
})

describe('a store that fails', () => {
  const locked = (at: string) => (what: string) => {
    if (what === at) throw new Error('locked')
  }

  it('to give the computers lets none be paired over them, until it was read', async () => {
    const p = fakePlatform()
    p.store.kept.set('computers', JSON.stringify({ as: 1, computers: [computer('a')] }))
    p.keys.add('key_a')
    p.store.before = locked('get computers')
    const client = createMobileClient({ platform: p.platform, version: '1.0.0', os: 'android' })
    await expect(client.load()).rejects.toThrow('locked')
    const steps: PairStep[] = []
    expect(await client.pair(code('b'), 'Pixel', (s) => steps.push(s)).done).toEqual({ at: 'failed', why: 'failed' })
    expect(steps).toEqual([{ at: 'failed', why: 'failed' }])
    expect([p.wires, [...p.keys]]).toEqual([[], ['key_a']])
    p.store.before = null
    await client.load()
    expect(client.computers().map((x) => x.runtimeId)).toEqual(['rt_a'])
    expect(JSON.parse(p.store.kept.get('computers')!).computers).toHaveLength(1)
  })

  it('to give what was sent fails the start, and is told of once it was read', async () => {
    const p = fakePlatform()
    p.store.kept.set('changes:rt_a', JSON.stringify([{ id: 'c1', cmd: 'runs-stop', target: 'r1', at: p.clock.now(), boot: 'boot_a', grant: 'g' }]))
    p.store.before = locked('get changes:rt_a')
    await expect(make([computer('a')], p)).rejects.toThrow('locked')
    expect(p.wires).toEqual([])
    p.store.before = null
    const c = await make([computer('a')], p)
    expect(c.at('a').unknown).toMatchObject([{ id: 'c1' }])
  })

  it('to keep a computer paired again leaves the one it had, also on a screen that looked meanwhile', async () => {
    const c = await make([computer('a')])
    let go = (_e: Error): void => {}
    c.p.store.before = (what) => (what === 'set computers' ? new Promise((_r, no) => (go = no)) : undefined)
    const { done } = await pair(c, 'vpn', 'rt_a')
    expect(c.at('a').name).toBe('new name')
    let told = 0
    c.client.on(() => void told++)
    go(new Error('full'))
    expect((await done).at).toBe('failed')
    expect([c.at('a').name, told > 0]).toEqual(['pc a', true])
  })

  it('to answer does not hold a pairing for ever', async () => {
    const c = await make([])
    c.p.store.before = (what) => (what === 'set computers' ? new Promise(() => {}) : undefined)
    const { done } = await pair(c, 'a')
    await c.p.clock.pass(10_000)
    expect(await done).toEqual({ at: 'failed', why: 'failed' })
  })
})

describe('a store that answers late, or not at all', () => {
  const holding = (c: Awaited<ReturnType<typeof make>>, at: string): (() => void) => {
    const held: Array<() => void> = []
    c.p.store.before = (what) => (what === at ? new Promise((r) => held.push(r)) : undefined)
    return () => {
      c.p.store.before = null
      for (const go of held) go()
    }
  }

  it('does not hold a removal, or the same computer paired again, for ever', async () => {
    for (const at of ['drop key key_a', 'drop names:rt_a', 'drop changes:rt_a', 'drop marks:rt_a']) {
      const c = await make([computer('a')])
      holding(c, at)
      const { done } = await pair(c, 'vpn', 'rt_a')
      await c.p.clock.pass(10_000)
      expect((await done).at).toBe('paired')
      const d = await make([computer('a')])
      holding(d, at)
      const removed = d.client.remove('rt_a').then(() => 'removed', (e: Error) => e.message)
      await d.p.clock.pass(10_000)
      expect(await removed).toBe('the store did not answer')
    }
  })

  it('has what holds at the end, when what was given up is written after all', async () => {
    const c = await make([computer('a')])
    const paired = holding(c, 'set computers')
    const { done } = await pair(c, 'vpn', 'rt_a')
    await c.p.clock.pass(10_000)
    expect((await done).at).toBe('failed')
    paired()
    await settled()
    expect(c.kept()).toMatchObject([{ device: 'ph_a', keyId: 'key_a' }])
    const removing = holding(c, 'set computers')
    const removed = c.client.remove('rt_a').then(() => 'removed', () => 'failed')
    await c.p.clock.pass(10_000)
    expect(await removed).toBe('failed')
    removing()
    await settled()
    expect(c.kept()).toMatchObject([{ keyId: 'key_a' }])
    expect(c.kept()[0].gone).toBeUndefined()
  })
})

describe('what a screen does wrong', () => {
  it('ends nothing here, and is told to the platform', async () => {
    const c = await make([computer('a')])
    const bad = (what: string) => () => {
      throw new Error(what)
    }
    c.client.on(bad('on'))
    c.at('a').onSettled(bad('settled'))
    await signIn(c.wire('a'))
    await fill(c.wire('a'))
    expect(c.at('a').state.at).toBe('live')
    // What it watches is read on, for all it throws
    c.at('a').watch('runs-get', { id: 'r1' }, { read: bad('read'), hears: bad('hears'), onView: bad('view') })
    c.at('a').conversation('s1', bad('talk'))
    await give(c.wire('a'), 'runs-get', {})
    await give(c.wire('a'), 'sessions-facts', { id: 's1', alive: true, status: 'waiting', prompt: null })
    await give(c.wire('a'), 'sessions-conversation', { turns: [], from: 0, more: false, available: true })
    await give(c.wire('a'), 'events-poll', { events: [{ type: 'run.started', runId: 'r1' }], cursor: 'c2', gap: false })
    expect(callOf(c.wire('a'), 'runs-get')).toBeDefined()
    await c.p.clock.pass(10_000)
    expect(callOf(c.wire('a'), 'sessions-conversation')).toBeDefined()
    const run = c.at('a').run('runs-stop', { id: 'r1' })
    await settled()
    await give(c.wire('a'), 'runs-stop', {})
    expect((await run.end).at).toBe('done')
    c.wire('a').drops()
    await c.p.clock.pass(2_000)
    await signIn(c.wire('a'))
    expect(c.at('a').state.at).toBe('live')
    expect(new Set(c.p.broken.map((e) => (e as Error).message))).toEqual(new Set(['on', 'settled', 'read', 'hears', 'view', 'talk']))
  })

  it('does not stop a pairing', async () => {
    const c = await make([])
    const { done } = c.client.pair(code('a'), 'Pixel', () => {
      throw new Error('step')
    })
    await settled()
    c.wire('a').gives({ t: 'phone-waiting', ms: 1_000, displayName: 'n', platform: 'win32' })
    c.wire('a').gives({ t: 'phone-paired', device: 'ph_new', runtimeId: 'rt_a', displayName: 'n', grant })
    expect((await done).at).toBe('paired')
    expect((await c.client.pair('no code', 'Pixel', () => {
      throw new Error('step')
    }).done).at).toBe('failed')
    expect(c.p.keys.size).toBe(1)
  })
})

describe('a connection that is gone and has not said so', () => {
  it('ends with what is sent on it, which is asked about on the next', async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    c.wire('a').dead = true
    const run = c.at('a').run('runs-stop', { id: 'r1' })
    await settled()
    expect(c.at('a')).toMatchObject({ state: { at: 'waiting' }, unknown: [{ id: run.id }] })
    await c.p.clock.pass(2_000)
    await signIn(c.wire('a'))
    await give(c.wire('a'), 'requests-show', { id: run.id, state: 'completed', response: { status: 200, body: {} } })
    expect((await run.end).at).toBe('done')
  })

  it('is left for a new one when the phone is on another network, but not off screen', async () => {
    const c = await make([computer('a'), computer('b')])
    await signIn(c.wire('a'))
    const [a, b] = [c.wire('a'), c.wire('b')]
    c.p.move()
    await settled()
    expect([a.closed, b.closed, c.p.wires.length]).toEqual([true, true, 4])
    await signIn(c.wire('a'))
    expect(c.at('a').state.at).toBe('live')
    c.p.show(false)
    await c.p.clock.pass(20_000)
    c.p.move()
    await settled()
    expect(c.p.wires).toHaveLength(4)
    c.p.show(true)
    await settled()
    c.client.close()
    const tried = c.p.wires.length
    c.p.move()
    await settled()
    expect(c.p.wires).toHaveLength(tried)
  })
})

describe('two computers with one Job id (AMC-53)', () => {
  const both = async () => {
    const c = await make([computer('a'), computer('b')])
    for (const n of ['a', 'b']) {
      await signIn(c.wire(n))
      await fill(c.wire(n), { jobs: [job('job_1', `of ${n}`)], sessions: [session('s1')] })
    }
    return c
  }

  it('each show their own, and an event of one reads that one', async () => {
    const c = await both()
    expect(['a', 'b'].map((n) => c.at(n).jobs.value![0].title)).toEqual(['of a', 'of b'])
    await give(c.wire('a'), 'events-poll', { events: [{ type: 'job.updated', jobId: 'job_1' }], cursor: 'c2', gap: false })
    expect(callOf(c.wire('b'), 'jobs-list')).toBeUndefined()
    await give(c.wire('a'), 'jobs-list', [])
    expect(['a', 'b'].map((n) => c.at(n).jobs.value!.length)).toEqual([0, 1])
  })

  it('keep a change and a name of one apart from the other', async () => {
    const c = await both()
    const ends: Array<[string, ChangeEnd]> = []
    for (const n of ['a', 'b']) c.at(n).onSettled((_c, e) => ends.push([n, e]))
    void c.at('a').run('sessions-send', { id: 's1', text: 'x' })
    await settled()
    expect(callOf(c.wire('b'), 'sessions-send')).toBeUndefined()
    c.wire('a').drops()
    await settled()
    expect([c.at('a').unknown.length, c.at('b').unknown.length]).toEqual([1, 0])
    expect([c.at('a').state.at, c.at('b').state.at]).toEqual(['waiting', 'live'])
    // A connection that is gone says nothing of the work there (AMC-27)
    expect(c.at('a').jobs.value![0].outcome).toBe('running')
    await c.p.clock.pass(5_000)
    expect(c.p.store.kept.get('names:rt_a')).toContain('of a')
    expect(c.p.store.kept.get('names:rt_b')).not.toContain('of a')
    await signIn(c.wire('a'))
    await give(c.wire('a'), 'requests-show', { id: 'x', state: 'completed', response: { status: 200, body: {} } })
    expect(ends).toEqual([['a', { at: 'done', body: {} }]])
  })
})

describe('on screen and off', () => {
  it('off for 20 seconds closes every connection, and nothing is tried', async () => {
    const c = await make([computer('a'), computer('b')])
    await signIn(c.wire('a'))
    await signIn(c.wire('b'))
    c.p.show(false)
    await c.p.clock.pass(19_000)
    expect(c.p.wires.map((w) => w.closed)).toEqual([false, false])
    c.p.show(true)
    await c.p.clock.pass(5_000)
    expect(c.p.wires.map((w) => w.closed)).toEqual([false, false])
    c.p.show(false)
    await c.p.clock.pass(20_000)
    expect(c.p.wires.map((w) => w.closed)).toEqual([true, true])
    expect([c.at('a').state, c.at('b').state]).toEqual([{ at: 'off' }, { at: 'off' }])
    await c.p.clock.pass(3_600_000)
    expect(c.p.wires).toHaveLength(2)
    c.p.show(true)
    await settled()
    expect(c.p.wires).toHaveLength(4)
  })

  it('back after a time in which no timer ran signs in anew on a new connection', async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    c.p.show(false)
    c.p.clock.sleep(3_600_000)
    c.p.show(true)
    await settled()
    expect(c.p.wires.map((w) => w.closed)).toEqual([true, false])
    expect(c.at('a').state.at).toBe('signing-in')
    // The timer that was due while it slept closes nothing now
    await c.p.clock.pass(1_000)
    expect(c.p.wires.map((w) => w.closed)).toEqual([true, false])
  })

  it('back while one waits to try again tries at once', async () => {
    const c = await make([computer('a')])
    c.wire('a').drops()
    expect(c.at('a').state.at).toBe('waiting')
    c.p.show(false)
    c.p.show(true)
    await settled()
    expect(c.p.wires).toHaveLength(2)
  })

  it('started off screen connects to nothing until it is on it', async () => {
    const p = fakePlatform()
    p.show(false)
    const c = await make([computer('a')], p)
    expect(p.wires).toEqual([])
    p.show(true)
    await settled()
    expect(c.p.wires).toHaveLength(1)
  })

  it('loaded twice, connects once', async () => {
    const c = await make([computer('a')])
    const a = c.at('a')
    await Promise.all([c.client.load(), c.client.load()])
    await settled()
    expect(c.p.wires).toHaveLength(1)
    expect(c.at('a')).toBe(a)
    c.client.close()
    expect(c.p.wires.map((w) => w.closed)).toEqual([true])
  })

  it('closed, does nothing more', async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    c.client.close()
    expect(c.wire('a').closed).toBe(true)
    c.p.show(false)
    c.p.show(true)
    await c.p.clock.pass(60_000)
    expect(c.p.wires).toHaveLength(1)
  })
})

describe('a computer that is not paired any more', () => {
  const full = async () => {
    const c = await make([computer('a'), computer('b')])
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { jobs: [job('job_1', 'of a')] })
    await c.p.clock.pass(5_000)
    const run = c.at('a').run('runs-stop', { id: 'r1' })
    await settled()
    expect([...c.p.store.kept.keys()].sort()).toEqual(['changes:rt_a', 'computers', 'marks:rt_a', 'names:rt_a'])
    return { ...c, run }
  }

  it('by its own word keeps nothing but its place in the list, at the next start too', async () => {
    const c = await full()
    c.wire('a').gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    await settled()
    expect(await c.run.end).toEqual({ at: 'lost' })
    expect(c.at('a')).toMatchObject({ name: 'pc a', state: { at: 'ended', why: 'not-paired' }, jobs: { value: null }, unknown: [] })
    expect([...c.p.keys]).toEqual(['key_b'])
    expect([...c.p.store.kept.keys()]).toEqual(['computers'])
    await c.p.clock.pass(20_000)
    expect([...c.p.store.kept.keys()]).toEqual(['computers'])
    c.client.close()
    const tried = c.p.did.filter((d) => d === 'connect a').length
    const next = createMobileClient({ platform: c.p.platform, version: '1.0.0', os: 'android' })
    await next.load()
    next.computers()[0].refresh()
    await settled()
    expect(next.computers()[0].state).toEqual({ at: 'ended', why: 'not-paired' })
    expect(c.p.did.filter((d) => d === 'connect a')).toHaveLength(tried)
    await next.remove('rt_a')
    expect(next.computers().map((x) => x.runtimeId)).toEqual(['rt_b'])
  })

  it('by the person’s keeps nothing at all, and the other goes on', async () => {
    const c = await full()
    const removed = c.client.remove('rt_a')
    await settled()
    // The computer is told first: it lets the phone go, and says so by closing
    expect(callOf(c.wire('a'), 'phones-leave')).toMatchObject({ args: {} })
    expect(c.client.computers()).toHaveLength(2)
    c.wire('a').gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    expect(await removed).toEqual({ told: true })
    expect(await c.run.end).toEqual({ at: 'lost' })
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_b'])
    expect(c.kept().map((x) => x.runtimeId)).toEqual(['rt_b'])
    expect(c.wire('a').closed).toBe(true)
    expect(c.wire('b').closed).toBe(false)
    expect([...c.p.keys]).toEqual(['key_b'])
    await c.p.clock.pass(20_000)
    expect([...c.p.store.kept.keys()].filter((k) => k.endsWith('rt_a'))).toEqual([])
    await c.client.remove('rt_nobody')
  })

  it.each([
    ['answered', async (c: Awaited<ReturnType<typeof full>>) => give(c.wire('a'), 'phones-leave', { removed: true }), true],
    ['does not answer', async (c: Awaited<ReturnType<typeof full>>) => c.p.clock.pass(5_000), false],
    ['is of an Astera that knows no such thing', async (c: Awaited<ReturnType<typeof full>>) => give(c.wire('a'), 'phones-leave', { code: 'PHONE_NOT_ALLOWED' }, 403), false],
    ['goes away', async (c: Awaited<ReturnType<typeof full>>) => c.wire('a').drops(), false]
  ])('says whether the computer knows, which %s', async (_what, then, told) => {
    const c = await full()
    const removed = c.client.remove('rt_a')
    await settled()
    await then(c)
    expect(await removed).toEqual({ told })
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_b'])
    expect([...c.p.keys]).toEqual(['key_b'])
  })

  it('is removed at once where it is not connected, and where the computer had let it go', async () => {
    const c = await full()
    expect(await c.client.remove('rt_b')).toEqual({ told: false })
    c.wire('a').gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    await settled()
    expect(await c.client.remove('rt_a')).toEqual({ told: true })
    expect(c.client.computers()).toEqual([])
  })

  it('stays where the store would not let it go', async () => {
    const c = await full()
    c.p.store.fails = true
    await expect((await unheard(c)).removed).rejects.toThrow('full')
    await settled()
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_a', 'rt_b'])
    expect(c.p.keys.has('key_a')).toBe(true)
    expect(c.at('a').state.at).not.toBe('off')
  })
})

describe('a computer whose removal did not get to its end', () => {
  const kept = (c: Awaited<ReturnType<typeof make>>) => [[...c.p.store.kept.keys()].filter((k) => k.endsWith('rt_a')), c.p.keys.has('key_a')]
  const full = async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { jobs: [job('job_1', 'of a')] })
    await c.p.clock.pass(5_000)
    expect(kept(c)).toEqual([['marks:rt_a', 'names:rt_a'], true])
    return c
  }

  it('has nothing left after the next start', async () => {
    const c = await full()
    // The app is killed before anything was dropped
    c.p.store.before = (what) => (what.startsWith('drop') ? new Promise(() => {}) : undefined)
    await unheard(c)
    expect(kept(c)).toEqual([['marks:rt_a', 'names:rt_a'], true])
    c.client.close()
    c.p.store.before = null
    const next = createMobileClient({ platform: c.p.platform, version: '1.0.0', os: 'android' })
    await next.load()
    await settled()
    expect(kept(c)).toEqual([[], false])
    expect(next.computers()).toMatchObject([{ state: { at: 'ended', why: 'not-paired' } }])
  })

  it.each(['drop names:rt_a', 'drop key key_a', 'drop marks:rt_a'])('says so when the store failed (%s), and is removed when asked again', async (at) => {
    const c = await full()
    c.p.store.before = (what) => {
      if (what === at) throw new Error('locked')
    }
    await expect((await unheard(c)).removed).rejects.toThrow('locked')
    expect(c.at('a').state).toEqual({ at: 'ended', why: 'not-paired' })
    c.p.store.before = null
    await c.client.remove('rt_a')
    expect([c.client.computers(), c.kept(), ...kept(c)]).toEqual([[], [], [], false])
  })

  it('is still in the list when the list could not be written at the end, whoever looked meanwhile', async () => {
    const c = await full()
    let writes = 0
    let go = (_e: Error): void => {}
    c.p.store.before = (what) => (what === 'set computers' && ++writes === 2 ? new Promise((_r, no) => (go = no)) : undefined)
    const { removed } = await unheard(c)
    c.client.computers()
    go(new Error('full'))
    await expect(removed).rejects.toThrow('full')
    expect(c.client.computers()).toMatchObject([{ runtimeId: 'rt_a', state: { at: 'ended', why: 'not-paired' } }])
  })
})

describe('the same computer paired again', () => {
  it('and removed before that was over is not connected to', async () => {
    const c = await make([computer('a')])
    let go = (): void => {}
    c.p.store.before = (what) => (what === 'drop key key_a' ? new Promise((r) => (go = r)) : undefined)
    const { done } = await pair(c, 'vpn', 'rt_a')
    const tried = c.p.wires.length
    await c.client.remove('rt_a')
    go()
    await done
    await c.p.clock.pass(60_000)
    expect([c.client.computers(), c.p.wires.length]).toEqual([[], tried])
  })

  it('is one, with its new key first and every address it had', async () => {
    const c = await make([computer('a'), computer('b')])
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { jobs: [job('job_1', 'of a')] })
    const old = c.wire('a')
    await pair(c, 'vpn', 'rt_a')
    expect(old.closed).toBe(true)
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_a', 'rt_b'])
    const [a] = c.kept()
    expect(a).toMatchObject({ device: 'ph_new', addresses: ['vpn', 'a'] })
    expect([...c.p.keys].sort()).toEqual([a.keyId, 'key_b'].sort())
    expect(c.wire('vpn').of('phone-hello')).toMatchObject([{ device: 'ph_new' }])
    expect(c.at('a').jobs.value).toBeNull()
  })

  it('after it had been taken from it works again', async () => {
    const c = await make([{ ...computer('a'), gone: true }])
    expect(c.at('a').state).toEqual({ at: 'ended', why: 'not-paired' })
    await pair(c, 'a')
    await signIn(c.wire('a'))
    expect(c.at('a').state.at).toBe('live')
    expect(c.kept()[0].gone).toBeUndefined()
  })
})

describe('what is open on the screen', () => {
  const page = (text: string) => ({ turns: [{ id: 't1', role: 'user', parts: [{ kind: 'text', text }] }], from: 0, more: false, available: true })
  const facts = { id: 's1', alive: true, status: 'waiting', prompt: null, model: null }

  it('a conversation reads again for its own session, after a message was sent, and after a sign-in', async () => {
    const c = await make([computer('a')])
    const w = c.wire('a')
    await signIn(w)
    await fill(w, { sessions: [session('s1')] })
    const seen: string[] = []
    const talk = c.at('a').conversation('s1', (v) => seen.push(((v.value?.turns[0]?.parts[0] ?? {}) as { text?: string }).text ?? ''))
    const read = async (on: FakeWire, text: string) => {
      await give(on, 'sessions-facts', facts)
      await give(on, 'sessions-conversation', page(text))
    }
    await read(w, 'one')
    expect(seen.at(-1)).toBe('one')
    await give(w, 'events-poll', { events: [{ type: 'session.input_needed', sessionId: 's2' }], cursor: 'c2', gap: false })
    expect(callOf(w, 'sessions-conversation')).toBeUndefined()
    await give(w, 'sessions-list', [session('s1')])
    await give(w, 'events-poll', { events: [{ type: 'session.input_needed', sessionId: 's1' }], cursor: 'c3', gap: false })
    await read(w, 'two')
    await give(w, 'sessions-list', [session('s1')])
    void c.at('a').run('sessions-send', { id: 's1', text: 'x' })
    await settled()
    await give(w, 'sessions-send', { sent: true })
    await read(w, 'three')
    // No event tells of what this phone did to a session
    expect(callOf(w, 'sessions-list')).toBeDefined()
    w.drops()
    await c.p.clock.pass(2_000)
    await signIn(c.wire('a'))
    await fill(c.wire('a'))
    await read(c.wire('a'), 'four')
    expect(seen.at(-1)).toBe('four')
    talk.close()
    void c.at('a').refresh()
    await settled()
    expect(callOf(c.wire('a'), 'sessions-conversation')).toBeUndefined()
    expect(callOf(c.wire('a'), 'jobs-list')).toBeDefined()
  })

  // The permission of an agent on a Task is answered with no event, and a person looks at the row they answered
  it('reads what a change was about once it is settled, whether or not an event tells of it', async () => {
    const c = await make([computer('a')])
    const w = c.wire('a')
    await signIn(w)
    await fill(w)
    for (const [cmd, lists] of [['questions-answer', ['jobs-list', 'questions-list']], ['runs-stop', ['jobs-list', 'questions-list']], ['jobs-run', ['jobs-list']], ['sessions-answer', ['jobs-list', 'sessions-list']]] as const) {
      expect(lists.filter((l) => callOf(w, l))).toEqual([])
      void c.at('a').run(cmd, { id: 'x', answer: 'y', request: 'r' })
      await settled()
      await give(w, cmd, {})
      await settled()
      expect(['jobs-list', 'questions-list', 'sessions-list'].filter((l) => callOf(w, l)), cmd).toEqual([...lists])
      for (const l of lists) await give(w, l, [])
    }
  })

  // Its state says by then why it was refused
  it('reads the Task again after it was sent back, though that was refused', async () => {
    const c = await make([computer('a')])
    const w = c.wire('a')
    await signIn(w)
    await fill(w)
    const stop = c.at('a').watch('tasks-result', { id: 't1' }, { read: (b) => b, hears: (e) => e.taskId === 't1', onView: () => {} })
    await settled()
    await give(w, 'tasks-result', {})
    expect(callOf(w, 'tasks-result')).toBeUndefined()
    const { end } = c.at('a').run('tasks-revise', { task: 't1', instruction: 'x' })
    await settled()
    await give(w, 'tasks-revise', { error: 'e', reason: 'merged' }, 409)
    expect(await end).toMatchObject({ at: 'refused', said: { say: 'not-now', why: 'merged' } })
    await settled()
    expect(callOf(w, 'tasks-result')).toBeDefined()
    stop()
  })

  it('a watch is the computer’s own', async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    const seen: unknown[] = []
    const stop = c.at('a').watch('accounts-usage', {}, { read: (b) => b, hears: () => false, onView: (v) => seen.push(v.value) })
    await settled()
    await give(c.wire('a'), 'accounts-usage', { accounts: [] })
    expect(seen).toEqual([{ accounts: [] }])
    stop()
  })

  it('one thing is read once, and kept nowhere', async () => {
    const c = await make([computer('a')])
    const w = c.wire('a')
    await signIn(w)
    await fill(w)
    await c.p.clock.pass(5_000)
    const kept = [...c.p.store.kept]
    const read = (id: string, by: (b: unknown) => string | null = (b) => (b as { text?: string }).text ?? null) => c.at('a').read('tasks-check-output', { id, check: 'c' }, by)

    const first = read('t1')
    await settled()
    expect(callOf(w, 'tasks-check-output')?.args).toEqual({ id: 't1', check: 'c' })
    await give(w, 'tasks-check-output', { text: 'it broke' })
    expect(await first).toEqual({ value: 'it broke' })

    const odd = read('t1')
    await give(w, 'tasks-check-output', {})
    expect(await odd).toEqual({ problem: { say: 'unknown', code: 'SHAPE' } })
    const broken = read('t1', () => {
      throw new Error('of the screen')
    })
    await give(w, 'tasks-check-output', {})
    expect(await broken).toEqual({ problem: { say: 'unknown', code: 'SHAPE' } })
    const gone = read('t2')
    await give(w, 'tasks-check-output', { code: 'NOT_FOUND' }, 404)
    expect(await gone).toEqual({ problem: { say: 'gone' } })

    const late = read('t1')
    await c.p.clock.pass(20_000)
    expect(await late).toEqual({ problem: { say: 'not-reached' } })
    const cut = read('t1')
    await settled()
    w.drops()
    expect(await cut).toEqual({ problem: { say: 'not-reached' } })
    expect(await read('t1')).toEqual({ problem: { say: 'not-reached' } })
    expect(JSON.stringify([...c.p.store.kept])).not.toContain('it broke')
    expect([...c.p.store.kept.keys()]).toEqual(kept.map(([k]) => k))
  })
})

describe('what happened on a computer', () => {
  const happened = (id: string, over: object = {}) => ({ id, at: '2026-12-30T00:00:00.000Z', what: 'done', stands: 'open', job: job('j1', 'fix it'), ...over })
  const replied = (id: string) => happened(id, { what: 'replied', job: undefined, session: session('s1') })
  const hears = async (w: FakeWire, rows: unknown[]) => {
    await give(w, 'events-poll', { events: [{ type: 'question.created' }], cursor: 'c2', gap: false })
    await give(w, 'activity-list', { rows })
  }
  const shown = (v: ComputerView) => v.news(CHOICES)?.show.map((n) => n.row.id)
  const live = async (o: { p?: FakePlatform; activity?: unknown[] } = {}) => {
    const c = await make([computer('a')], o.p)
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { activity: o.activity ?? [] })
    return c
  }

  it('is told of once, over a start of the app too, and nothing of before the first look', async () => {
    const c = await make([computer('a')])
    expect(c.at('a').news(CHOICES)).toBeNull()
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { activity: [happened('e1')] })
    expect(shown(c.at('a'))).toEqual([])
    expect([...c.at('a').unread]).toEqual([])
    await hears(c.wire('a'), [happened('e2')])
    expect([...c.at('a').unread]).toEqual(['e2'])
    expect(shown(c.at('a'))).toEqual(['e2'])
    expect(shown(c.at('a'))).toEqual([])
    c.client.close()
    const next = await live({ p: c.p, activity: [happened('e2')] })
    expect(shown(next.at('a'))).toEqual([])
    expect([...next.at('a').unread]).toEqual(['e2'])
  })

  it('has a dot until it was seen', async () => {
    const c = await live()
    await hears(c.wire('a'), [happened('e2'), happened('e1', { job: job('j2', 'x') })])
    let told = 0
    c.client.on(() => void told++)
    c.at('a').seen(['e1'])
    expect([[...c.at('a').unread], told]).toEqual([['e2'], 1])
    c.at('a').seen('all')
    c.at('a').seen('all')
    expect([[...c.at('a').unread], told]).toEqual([[], 2])
  })

  it('has the reply to what this phone wrote, and no other', async () => {
    const c = await live({ activity: [replied('e1')] })
    expect(c.at('a').activity.value).toEqual([])
    const sent = c.at('a').run('sessions-send', { id: 's1', text: 'go on' })
    await settled()
    // The answer comes after what it brought about
    await hears(c.wire('a'), [replied('e2')])
    expect(c.at('a').activity.value).toEqual([])
    await give(c.wire('a'), 'sessions-send', { ok: true })
    await sent.end
    await settled()
    expect(c.at('a').activity.value?.map((r) => r.id)).toEqual(['e2'])
    expect(shown(c.at('a'))).toEqual(['e2'])
  })

  it('has the first word of a session this phone began', async () => {
    const c = await live()
    const begun = c.at('a').run('sessions-create', { account: 'acc', project: 'p1', prompt: 'go' })
    await settled()
    await give(c.wire('a'), 'sessions-create', { id: 's1' })
    await begun.end
    await hears(c.wire('a'), [replied('e1')])
    expect(shown(c.at('a'))).toEqual(['e1'])
  })

  it('of a computer written to before its first look is of before, and the reply is new', async () => {
    const c = await make([computer('a')])
    await signIn(c.wire('a'))
    await give(c.wire('a'), 'events-poll', { events: [], cursor: 'c1', gap: false })
    const sent = c.at('a').run('sessions-send', { id: 's1', text: 'go on' })
    await settled()
    await give(c.wire('a'), 'sessions-send', { ok: true })
    await sent.end
    await settled()
    await give(c.wire('a'), 'activity-list', { rows: [happened('e2'), replied('e1')] })
    expect([shown(c.at('a')), [...c.at('a').unread], c.at('a').activity.value?.map((r) => r.id)]).toEqual([[], [], ['e2']])
    await hears(c.wire('a'), [replied('e3'), happened('e2')])
    expect(shown(c.at('a'))).toEqual(['e3'])
  })

  it('of a project this phone was let see since is of before', async () => {
    const c = await live()
    await hears(c.wire('a'), [happened('e1')])
    expect(shown(c.at('a'))).toEqual(['e1'])
    c.wire('a').gives({ t: 'closing', code: 'PHONE_GRANT_CHANGED' })
    await settled()
    await signIn(c.wire('a'), { grant: { ...grant, projects: ['p1', 'p2'] } })
    const others = [happened('e3', { job: { ...job('j3', 'x'), projectId: 'p2' } }), happened('e2', { job: job('j2', 'y') }), happened('e1')]
    await fill(c.wire('a'), { activity: others })
    expect([shown(c.at('a')), [...c.at('a').unread]]).toEqual([['e2'], ['e2', 'e1']])
    await hears(c.wire('a'), [happened('e4', { job: { ...job('j4', 'z'), projectId: 'p2' } }), ...others])
    expect(shown(c.at('a'))).toEqual(['e4'])
  })

  it('is told of again after a start where the store kept nothing, and nothing worse', async () => {
    const c = await live()
    c.p.store.fails = true
    await hears(c.wire('a'), [happened('e2')])
    expect(shown(c.at('a'))).toEqual(['e2'])
    expect(shown(c.at('a'))).toEqual([])
    await settled()
    c.client.close()
    c.p.store.fails = false
    expect(shown((await live({ p: c.p, activity: [happened('e2')] })).at('a'))).toEqual(['e2'])
  })

  it('of a store nobody can read is as at the first look', async () => {
    for (const text of ['{', '7', '{"told":7}', '{"told":["a"],"read":[],"wrote":{"s":7}}']) {
      const p = fakePlatform()
      p.store.kept.set('marks:rt_a', text)
      expect(shown((await live({ p, activity: [happened('e1')] })).at('a')), text).toEqual([])
    }
  })

  it('goes with the computer, and stays read when the person has the names forgotten', async () => {
    const c = await live()
    await hears(c.wire('a'), [happened('e2')])
    c.at('a').seen('all')
    await settled()
    await c.client.forget()
    expect(c.at('a').activity.value).toBeNull()
    await give(c.wire('a'), 'activity-list', { rows: [happened('e2')] })
    expect([[...c.at('a').unread], shown(c.at('a'))]).toEqual([[], []])
    c.wire('a').gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    await settled()
    expect(c.p.store.kept.has('marks:rt_a')).toBe(false)
  })

  it('that this phone may not see any more is no news, and leaves no notice up', async () => {
    const c = await live()
    await hears(c.wire('a'), [happened('e2')])
    expect(c.at('a').news(CHOICES)?.stay).toEqual(new Set(['job:j1']))
    await give(c.wire('a'), 'events-poll', { events: [{ type: 'run.completed' }], cursor: 'c3', gap: false })
    await give(c.wire('a'), 'activity-list', { code: 'PHONE_NOT_ALLOWED' }, 403)
    expect(c.at('a').news(CHOICES)).toEqual({ show: [], stay: new Set(), quiet: false })
  })
})

describe('off the screen, where the phone holds the app', () => {
  const LISTS = ['projects-list', 'jobs-list', 'questions-list', 'sessions-list', 'activity-list']
  const asked = (w: FakeWire) => LISTS.map((cmd) => w.of('call').filter((f) => f.cmd === cmd).length)
  const happened = (id: string) => ({ id, at: '2026-12-30T00:00:00.000Z', what: 'done', stands: 'open', job: job('j1', 'fix it') })
  /** Live, read, and then off the screen for long enough. */
  const away = async (p = fakePlatform({ holds: true })) => {
    const c = await make([computer('a')], p)
    await signIn(c.wire('a'))
    await fill(c.wire('a'))
    c.p.show(false)
    await c.p.clock.pass(20_000)
    return c
  }

  it('it stays, and reads only what happened', async () => {
    const p = fakePlatform({ holds: true })
    const c = await make([computer('a')], p)
    await signIn(c.wire('a'))
    await fill(c.wire('a'), { sessions: [session('s1')] })
    const w = c.wire('a')
    c.at('a').conversation('s1', () => {})
    c.at('a').watch('jobs-get', { id: 'j1' }, { read: (b) => b, hears: () => true, onView: () => {} })
    await settled()
    p.show(false)
    await p.clock.pass(20_000)
    expect([w.closed, c.at('a').state.at, w.of('phone-rest')]).toEqual([false, 'live', [{ t: 'phone-rest', on: true }]])
    // What happened up to now, and then nothing by the clock but the wait for more
    await give(w, 'activity-list', { rows: [] })
    await give(w, 'events-poll', { events: [], cursor: 'c2', gap: false })
    const before = w.of('call').length
    expect(w.of('call').at(-1)).toMatchObject({ cmd: 'events-poll', args: { after: 'c2', waitMs: 240_000 } })
    await p.clock.pass(230_000)
    expect(w.of('call')).toHaveLength(before)
    await give(w, 'events-poll', { events: [{ type: 'session.turn_ended', sessionId: 's1' }], cursor: 'c3', gap: false })
    expect(w.of('call').slice(before).map((f) => f.cmd)).toEqual(['activity-list', 'events-poll'])
    await give(w, 'activity-list', { rows: [happened('e1')] })
    expect(c.at('a').news(CHOICES)?.show.map((n) => n.row.id)).toEqual(['e1'])
    await give(w, 'events-poll', { events: [{ type: 'job.updated' }], cursor: 'c4', gap: false })
    expect(w.of('call').slice(before).map((f) => f.cmd)).toEqual(['activity-list', 'events-poll', 'events-poll'])
  })

  it('what is asked is looked at again after each wait: one that was answered at the computer has no event', async () => {
    const c = await away()
    const w = c.wire('a')
    const asks = { ...happened('e1'), what: 'asks' }
    await give(w, 'activity-list', { rows: [asks] })
    expect(c.at('a').news(CHOICES)?.stay).toEqual(new Set(['job:j1']))
    const read = () => w.of('call').filter((f) => f.cmd === 'activity-list').length
    const before = read()
    await give(w, 'events-poll', { events: [{ type: 'session.input_needed' }], cursor: 'c2', gap: false })
    await give(w, 'activity-list', { rows: [asks] })
    await c.p.clock.pass(240_000)
    await give(w, 'events-poll', { events: [], cursor: 'c3', gap: false })
    await give(w, 'activity-list', { rows: [{ ...asks, stands: 'answered' }] })
    expect([read() - before, c.at('a').news(CHOICES)?.stay]).toEqual([2, new Set()])
    await c.p.clock.pass(240_000)
    await give(w, 'events-poll', { events: [], cursor: 'c4', gap: false })
    expect(read() - before).toBe(2)
  })

  it('it lets go when it is not held any more, and is back at rest when it is again', async () => {
    const c = await away()
    c.p.hold(false)
    expect([c.wire('a').closed, c.at('a').state]).toEqual([true, { at: 'off' }])
    c.p.hold(true)
    await settled()
    expect(c.p.wires).toHaveLength(2)
    await signIn(c.wire('a'))
    expect(c.wire('a').of('phone-rest')).toEqual([{ t: 'phone-rest', on: true }])
  })

  it('what is held changes nothing on the screen, nor in the first 20 seconds off it', async () => {
    const p = fakePlatform({ holds: false })
    const c = await make([computer('a')], p)
    await signIn(c.wire('a'))
    p.hold(true)
    p.hold(false)
    p.show(false)
    p.hold(true)
    await p.clock.pass(10_000)
    expect([p.wires.length, c.wire('a').closed, c.wire('a').of('phone-rest')]).toEqual([1, false, []])
    p.hold(false)
    await p.clock.pass(10_000)
    expect(c.wire('a').closed).toBe(true)
  })

  it('started with no screen it connects, at rest, as soon as it is held', async () => {
    for (const early of [true, false]) {
      const p = fakePlatform({ holds: early })
      p.show(false)
      const c = await make([computer('a')], p)
      expect(p.wires).toHaveLength(early ? 1 : 0)
      p.hold(true)
      await settled()
      expect(p.wires).toHaveLength(1)
      await signIn(c.wire('a'))
      await give(c.wire('a'), 'events-poll', { events: [], cursor: 'c1', gap: false })
      expect([c.wire('a').of('phone-rest').length, asked(c.wire('a'))]).toEqual([1, [0, 0, 0, 0, 1]])
    }
  })

  it('a tick finds the dead connection, and leaves one that lives', async () => {
    const c = await away()
    c.wire('a').gives({ t: 'ping' })
    c.p.tick()
    await settled()
    expect(c.p.wires).toHaveLength(1)
    c.p.clock.sleep(3_600_000)
    c.p.tick()
    await settled()
    expect(c.p.wires.map((w) => w.closed)).toEqual([true, false])
  })

  it('the waits between two tries grow to a quarter of an hour, and another network is tried at once', async () => {
    let there: 'yes' | 'no' = 'yes'
    const c = await away(fakePlatform({ holds: true, reach: () => there }))
    there = 'no'
    c.wire('a').drops()
    await c.p.clock.pass(6 * 3_600_000)
    const tries = () => c.p.did.filter((d) => d === 'connect a').length
    const by = tries()
    await c.p.clock.pass(3_600_000)
    expect(tries() - by).toBeGreaterThanOrEqual(4)
    expect(tries() - by).toBeLessThanOrEqual(7)
    there = 'yes'
    c.p.move()
    await settled()
    expect(c.at('a').state.at).toBe('signing-in')
  })

  it('back on the screen all is read, on the same connection', async () => {
    const c = await away()
    const w = c.wire('a')
    w.gives({ t: 'ping' })
    const views: unknown[] = []
    // A screen that is drawn while nobody sees it
    c.at('a').watch('jobs-get', { id: 'j1' }, { read: (b) => b, hears: () => true, onView: (v) => void views.push(v) })
    c.at('a').conversation('s1', () => {})
    await settled()
    expect(w.of('call').filter((f) => ['jobs-get', 'sessions-facts', 'sessions-conversation'].includes(f.cmd as string))).toEqual([])
    await give(w, 'activity-list', { rows: [] })
    const before = asked(w)
    c.p.show(true)
    w.gives({ t: 'pong' })
    await settled()
    expect(w.of('phone-rest').at(-1)).toEqual({ t: 'phone-rest', on: false })
    const poll = w.of('call').filter((f) => f.cmd === 'events-poll').at(-1)!
    expect(poll.args).toEqual({ tail: true })
    w.gives({ t: 'result', id: poll.id, status: 200, body: { events: [], cursor: 'c9', gap: false } })
    await settled()
    expect(asked(w)).toEqual(before.map((n) => n + 1))
    expect(['jobs-get', 'sessions-facts', 'sessions-conversation'].every((cmd) => w.of('call').some((f) => f.cmd === cmd))).toBe(true)
    expect(c.p.wires).toHaveLength(1)
  })
})

describe('a visit off the screen', () => {
  const hidden = async (o: Parameters<typeof fakePlatform>[0] = {}) => {
    const p = fakePlatform(o)
    p.show(false)
    return make([computer('a'), computer('b')], p)
  }
  const answers = async (w: FakeWire) => {
    await signIn(w)
    await give(w, 'events-poll', { events: [], cursor: 'c1', gap: false })
    await give(w, 'activity-list', { rows: [] })
  }
  const during = (v: Promise<void>) => {
    const s = { over: false }
    void v.then(() => void (s.over = true))
    return s
  }

  it('connects, reads what happened, and closes', async () => {
    const c = await hidden()
    const v = during(c.client.visit(20_000))
    await settled()
    expect(c.p.wires).toHaveLength(2)
    await answers(c.wire('a'))
    expect(v.over).toBe(false)
    await answers(c.wire('b'))
    expect([v.over, c.p.wires.map((w) => w.closed), c.at('a').activity.value]).toEqual([true, [true, true], []])
    expect(c.wire('a').of('call').map((f) => f.cmd)).toEqual(['events-poll', 'activity-list', 'events-poll'])
    // The next one reads anew
    await c.p.clock.pass(1_000)
    const next = during(c.client.visit(20_000))
    await settled()
    await answers(c.wire('a'))
    expect(next.over).toBe(false)
    await answers(c.wire('b'))
    expect(next.over).toBe(true)
  })

  it('that nobody answers ends in its time', async () => {
    const c = await hidden({ reach: (a) => (a === 'a' ? 'yes' : 'no') })
    const v = during(c.client.visit(20_000))
    await settled()
    await answers(c.wire('a'))
    await c.p.clock.pass(19_000)
    expect(v.over).toBe(false)
    await c.p.clock.pass(1_000)
    expect([v.over, c.p.wires.every((w) => w.closed), c.at('b').state.at]).toEqual([true, true, 'off'])
    await c.p.clock.pass(3_600_000)
    expect(c.p.wires).toHaveLength(1)
  })

  it('that the person comes into stays', async () => {
    const c = await hidden()
    const v = during(c.client.visit(20_000))
    await settled()
    c.p.show(true)
    await settled()
    await answers(c.wire('a'))
    await answers(c.wire('b'))
    await c.p.clock.pass(20_000)
    expect([v.over, c.p.wires.some((w) => w.closed), c.wire('a').of('phone-rest').length]).toEqual([true, false, 0])
  })

  it('reads nothing where all is read already, and does not wait for a computer that let the phone go', async () => {
    const c = await make([computer('a')])
    await c.client.visit(20_000)
    expect(c.p.wires).toHaveLength(1)
    const p = fakePlatform()
    p.show(false)
    const gone = await make([{ ...computer('a'), gone: true }], p)
    await gone.client.visit(20_000)
    expect(p.wires).toEqual([])
  })
})

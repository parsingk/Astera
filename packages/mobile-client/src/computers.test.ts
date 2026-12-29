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
const fill = async (w: FakeWire, o: { jobs?: unknown[]; sessions?: unknown[] } = {}) => {
  await give(w, 'events-poll', { events: [], cursor: 'c1', gap: false })
  await give(w, 'projects-list', [{ id: 'p1', name: 'app' }])
  await give(w, 'jobs-list', o.jobs ?? [])
  await give(w, 'questions-list', [])
  await give(w, 'sessions-list', o.sessions ?? [])
}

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
const code = (n: string, runtimeId = `rt_${n}`) => formatPhoneOffer({ address: n, port: 47_831, offer: 'O'.repeat(22), fingerprint: PIN, runtimeId, protocol: { min: 1, max: 1 } })
const pair = async (c: Awaited<ReturnType<typeof make>>, address: string, runtimeId?: string) => {
  const steps: PairStep[] = []
  const pairing = c.client.pair(code(address, runtimeId), 'Pixel', (s) => steps.push(s))
  await settled()
  c.wire(address).gives({ t: 'phone-paired', device: 'ph_new', runtimeId: runtimeId ?? `rt_${address}`, displayName: 'new name', grant })
  await settled()
  return { steps, done: pairing.done }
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
    expect([...c.p.store.kept.keys()].sort()).toEqual(['changes:rt_a', 'computers', 'names:rt_a'])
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
    await c.client.remove('rt_a')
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

  it('stays where the store would not let it go', async () => {
    const c = await full()
    c.p.store.fails = true
    await expect(c.client.remove('rt_a')).rejects.toThrow('full')
    await settled()
    expect(c.client.computers().map((x) => x.runtimeId)).toEqual(['rt_a', 'rt_b'])
    expect(c.p.keys.has('key_a')).toBe(true)
    expect(c.at('a').state.at).not.toBe('off')
  })
})

describe('the same computer paired again', () => {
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
})

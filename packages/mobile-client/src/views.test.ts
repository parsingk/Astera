import { describe, expect, it } from 'vitest'
import { askedCalls } from '../test/asked'
import { fakePlatform, settled, type FakePlatform } from '../test/fakes'
import { agentRows, createViews, jobDetail, jobRows, loadOf, projectRows, questionRows, sessionModels, sessionRows, usageRows } from './views'

const KEY = 'names:rt_1'
const job = (id: string, over: Record<string, unknown> = {}) => ({ id, objective: `${id} title\nthe secret rest`, cwd: 'C:/x', projectId: 'p1', createdAt: 't', outcome: 'running', progress: { done: 1, total: 3 }, questionsOpen: 1, ...over })
const jobRow = (id: string) => ({ id, title: `${id} title`, projectId: 'p1', createdAt: 't', outcome: 'running', done: 1, total: 3, questionsOpen: 1, scheduled: false })
const question = (id: string) => ({ id, runId: 'r1', taskId: 't1', question: 'a secret question', options: ['a', 'b'], status: 'open', createdAt: 't' })
const session = (id: string) => ({ id, kind: 'terminal', title: 'fix it', accountId: 'acc', cwd: 'C:/x', alive: true, state: 'working', provider: 'claude', projectId: 'p1' })
const LISTS = ['projects-list', 'jobs-list', 'questions-list', 'sessions-list', 'activity-list']

const make = async (p: FakePlatform = fakePlatform()) => {
  const asked = askedCalls()
  let changes = 0
  const views = createViews({ runtimeId: 'rt_1', calls: asked.calls, platform: p.platform, onChange: () => void changes++ })
  await views.load()
  return { p, asked, views, changes: () => changes, count: (cmd: string) => asked.of(cmd).length }
}
const filled = async (p?: FakePlatform) => {
  const v = await make(p)
  v.views.all()
  await v.asked.last('projects-list').give([{ id: 'p1', name: 'app', path: 'C:/x' }])
  await v.asked.last('jobs-list').give([job('job_1')])
  await v.asked.last('questions-list').give([question('q1')])
  await v.asked.last('sessions-list').give([session('s1')])
  await v.asked.last('activity-list').give({ rows: [{ id: 'ev_1', at: 't', what: 'asks', stands: 'open', job: job('job_1', { needs: 'answer', ask: 'a secret question' }) }] })
  return v
}

describe('the lists', () => {
  it('have a title of 120 letters at most, as the computer gives one where it gives names only', () => {
    expect(jobRows([job('job_1', { objective: '가'.repeat(5_000) })])![0].title).toBe('가'.repeat(120))
  })

  it('say what each Job and session is at, as far as the computer says it and in a shape that is known', () => {
    const at = { agent: 'My Copilot', mark: 'copilot', now: 'write the tests', needs: 'answer', asks: { question: 'q' }, runId: 'run_1', pausedAt: 'p', ask: 'Which one?', askedAt: 'a', choices: 3, checks: { passed: 2, total: 3 }, startedAt: 's', endedAt: 'e' }
    expect(jobRows([job('job_1', at)])).toEqual([{ ...jobRow('job_1'), ...at }])
    expect(jobRows([job('job_1', { asks: { session: 's' } })])![0].asks).toEqual({ session: 's' })
    for (const asks of [{ coffee: 'q' }, { question: 7 }, 'q', { session: '' }]) expect(jobRows([job('job_1', { asks })])![0]).not.toHaveProperty('asks')
    expect(jobRows([job('job_1', { agent: 1, now: null, needs: 'coffee', asks: 7, runId: 7, pausedAt: 7, ask: {}, mark: 3, askedAt: 9, choices: 'many', checks: { passed: 'all' }, startedAt: 5, endedAt: [] })])).toEqual([jobRow('job_1')])
    expect(sessionRows([{ ...session('s1'), last: 'All 14 tests pass', lastAt: 't' }])![0]).toMatchObject({ last: 'All 14 tests pass', lastAt: 't' })
    expect(sessionRows([{ ...session('s1'), last: 7, lastAt: null }])).toEqual(sessionRows([session('s1')]))
    expect(sessionRows([{ ...session('s1'), needs: 'answer', askedAt: 't', limit: { resetsAt: 'u' } }])![0]).toMatchObject({ needs: 'answer', askedAt: 't', limit: { resetsAt: 'u' } })
    expect(sessionRows([{ ...session('s1'), needs: 'other', limit: 3 }])).toEqual(sessionRows([session('s1')]))
  })

  it('are read all at once, and each shows when it was', async () => {
    const v = await make()
    expect(v.views.jobs()).toEqual({ value: null, readAt: null, kept: false, problem: null })
    v.views.all()
    expect(v.asked.names().sort()).toEqual([...LISTS].sort())
    expect(v.asked.last('questions-list').args).toEqual({ status: 'open' })
    await v.asked.last('jobs-list').give([job('job_1')])
    expect(v.views.jobs()).toEqual({ value: [jobRow('job_1')], readAt: v.p.clock.now(), kept: false, problem: null })
    expect(v.views.sessions().value).toBeNull()
    expect(v.changes()).toBe(1)
  })

  it('are read again for what was heard: once for many, and once more for what came meanwhile', async () => {
    const v = await filled()
    v.views.heard([{ type: 'job.updated' }, { type: 'task.failed' }, { type: 'run.started' }])
    expect([v.count('jobs-list'), v.count('questions-list'), v.count('sessions-list'), v.count('projects-list')]).toEqual([2, 2, 1, 1])
    v.views.heard([{ type: 'job.updated' }])
    v.views.heard([{ type: 'job.updated' }])
    expect(v.count('jobs-list')).toBe(2)
    await v.asked.last('jobs-list').give([job('job_1'), job('job_2')])
    // What it said is newer than what was shown, and it is asked for once more
    expect(v.views.jobs().value).toHaveLength(2)
    expect(v.count('jobs-list')).toBe(3)
    await v.asked.last('jobs-list').give([job('job_3')])
    expect(v.views.jobs().value).toEqual([jobRow('job_3')])
    expect(v.count('jobs-list')).toBe(3)
  })

  it('that no event speaks of are read by the clock: sessions every 10 seconds, the others every minute', async () => {
    const v = await filled()
    await v.p.clock.pass(10_000)
    expect(LISTS.map(v.count)).toEqual([1, 1, 1, 2, 1])
    await v.asked.last('sessions-list').give([])
    await v.p.clock.pass(10_000)
    expect(v.count('sessions-list')).toBe(3)
    await v.asked.last('sessions-list').give([])
    await v.p.clock.pass(40_000)
    expect(LISTS.slice(0, 3).map(v.count)).toEqual([2, 2, 2])
    await v.asked.drop()
    v.views.ended()
    const before = v.asked.all.length
    v.asked.at.live = true
    await v.p.clock.pass(600_000)
    expect(v.asked.all).toHaveLength(before)
  })

  it('keep what they had when the connection goes, and take nothing it still brings', async () => {
    const v = await filled()
    v.views.heard([{ type: 'job.updated' }])
    const old = v.asked.last('jobs-list')
    v.views.ended()
    await old.give([])
    expect(v.views.jobs()).toMatchObject({ value: [jobRow('job_1')], problem: null })
    // The next connection's read is not held up by it either
    v.views.all()
    expect(v.count('jobs-list')).toBe(3)
  })

  it('keep what they had when an answer cannot be read, and say so; the others go on', async () => {
    const v = await filled()
    v.views.all()
    await v.asked.last('jobs-list').give({ jobs: [] })
    await v.asked.last('sessions-list').give([])
    expect(v.views.jobs()).toMatchObject({ value: [jobRow('job_1')], problem: { say: 'unknown', code: 'SHAPE' } })
    expect(v.views.sessions()).toMatchObject({ value: [], problem: null })
    v.views.heard([{ type: 'job.updated' }])
    await v.asked.last('jobs-list').give([])
    expect(v.views.jobs()).toMatchObject({ value: [], problem: null })
  })

  it('that the computer was too busy for, or did not answer, are asked for again in 5 seconds', async () => {
    const v = await filled()
    v.views.heard([{ type: 'job.updated' }])
    await v.asked.last('jobs-list').refuse(503, { code: 'RUNTIME_BUSY' })
    expect(v.views.jobs()).toMatchObject({ value: [jobRow('job_1')], problem: { say: 'busy' } })
    await v.p.clock.pass(5_000)
    expect(v.count('jobs-list')).toBe(3)
    await v.asked.last('jobs-list').none('late')
    await v.p.clock.pass(5_000)
    expect(v.count('jobs-list')).toBe(4)
  })
})

describe('names kept for the next start', () => {
  it('are names and states only, written at most once in 5 seconds', async () => {
    const v = await filled()
    expect(v.p.store.kept.has(KEY)).toBe(false)
    await v.p.clock.pass(5_000)
    const text = v.p.store.kept.get(KEY)!
    expect(text).toContain('job_1 title')
    expect(text).not.toContain('secret')
    expect(v.p.did.filter((d) => d === `set ${KEY}`)).toHaveLength(1)
  })

  it('of what happened are rows with the Job or the session as the lists have it, and no others', async () => {
    const v = await filled()
    expect(v.views.activity().value).toEqual([{ id: 'ev_1', at: 't', what: 'asks', stands: 'open', job: { ...jobRow('job_1'), needs: 'answer', ask: 'a secret question' } }])
    v.views.heard([{ type: 'session.turn_ended', sessionId: 's1' }])
    const row = { at: 't', stands: 'open' }
    await v.asked.last('activity-list').give({
      rows: [{ ...row, id: '1', what: 'replied', session: session('s1') }, { ...row, id: '2', what: 'made up', session: session('s1') }, { ...row, id: '3', what: 'done' }, { ...row, id: '4', what: 'done', job: { id: 'x' } }, { ...row, id: '5', what: 'done', stands: 'made up', job: job('job_1') }]
    })
    expect(v.views.activity().value).toMatchObject([{ id: '1', what: 'replied', session: { id: 's1', kind: 'terminal' } }, { id: '5', stands: 'over' }])
    v.views.heard([{ type: 'run.completed' }])
    await v.asked.last('activity-list').give([])
    expect(v.views.activity().problem).toEqual({ say: 'unknown', code: 'SHAPE' })
  })

  it('have nothing of what a Job asks or what was said last in a session', async () => {
    const v = await make()
    v.views.all()
    await v.asked.last('jobs-list').give([job('job_1', { now: 'write the tests', needs: 'permission', ask: 'a secret command' })])
    await v.asked.last('sessions-list').give([{ ...session('s1'), last: 'a secret answer', lastAt: 't9' }])
    expect(v.views.jobs().value![0].ask).toBe('a secret command')
    await v.p.clock.pass(5_000)
    const text = v.p.store.kept.get(KEY)!
    for (const kept of ['write the tests', 'permission', 't9']) expect(text).toContain(kept)
    expect(text).not.toContain('secret')
  })

  it('are shown at the next start as kept, with their time, until they are read', async () => {
    const first = await filled()
    const at = first.p.clock.now()
    await first.p.clock.pass(5_000)
    first.views.ended()
    first.p.clock.sleep(3_600_000)
    const v = await make(first.p)
    expect(v.views.jobs()).toEqual({ value: [jobRow('job_1')], readAt: at, kept: true, problem: null })
    expect(v.views.questions().value).toEqual([{ id: 'q1', runId: 'r1', taskId: 't1', question: '', createdAt: 't' }])
    v.views.all()
    await v.asked.last('jobs-list').give([])
    expect(v.views.jobs()).toMatchObject({ value: [], kept: false })
  })

  it('are gone after 24 hours, and with the computer', async () => {
    const first = await filled()
    await first.p.clock.pass(5_000)
    first.views.ended()
    first.p.clock.sleep(86_400_000)
    expect((await make(first.p)).views.jobs().value).toBeNull()
    expect(first.p.store.kept.has(KEY)).toBe(false)
    const v = await filled()
    await v.p.clock.pass(5_000)
    v.views.heard([{ type: 'job.updated' }])
    await v.asked.last('jobs-list').give([job('job_9')])
    await v.views.clear()
    expect(v.views.jobs().value).toBeNull()
    await v.p.clock.pass(10_000)
    expect(v.p.store.kept.has(KEY)).toBe(false)
  })

  it('are forgotten when the person says so, on the screen too, and what is watched goes on', async () => {
    const v = await filled()
    await v.p.clock.pass(5_000)
    v.views.watch('runs-get', { id: 'r1' }, { read: (b) => b, hears: () => true, onView: () => {} })
    v.views.heard([{ type: 'job.updated' }])
    await v.asked.last('jobs-list').give([job('job_9')])
    await v.views.forget()
    expect([v.views.jobs().value, v.views.sessions().value, v.p.store.kept.has(KEY)]).toEqual([null, null, false])
    // The write that was on its way is none any more
    await v.p.clock.pass(10_000)
    expect(v.p.store.kept.has(KEY)).toBe(false)
    const before = v.count('runs-get')
    v.views.all()
    await v.asked.last('jobs-list').give([job('job_1')])
    expect(v.views.jobs().value).toEqual([jobRow('job_1')])
    await v.asked.last('runs-get').give({})
    expect(v.count('runs-get')).toBeGreaterThan(before)
    await v.p.clock.pass(5_000)
    expect(v.p.store.kept.has(KEY)).toBe(true)
  })

  it('that nobody can read are none', async () => {
    for (const text of ['{', '7', '{"jobs":7,"sessions":{"at":"x","rows":[]}}']) {
      const p = fakePlatform()
      p.store.kept.set(KEY, text)
      const v = await make(p)
      expect([v.views.jobs().value, v.views.sessions().value]).toEqual([null, null])
    }
  })

  it('a store that fails is not in the way', async () => {
    const p = fakePlatform()
    p.store.fails = true
    const v = await filled(p)
    await p.clock.pass(5_000)
    expect(v.views.jobs().value).toHaveLength(1)
  })
})

describe('one Job', () => {
  const job = { id: 'job_1', cwd: 'C:/x', objective: 'Move the DB\n\nOnly the payments.', createdAt: 'a', outcome: 'running', projectId: 'p', progress: { done: 1, total: 2 } }
  it('is what its row is, the rest of what it is for, and its Tasks', () => {
    const task = { id: 't1', title: 'Move', status: 'dispatched', agent: 'codex', working: true, sessionId: 's', attempts: 2, needs: 'permission', ask: 'run?', checks: { passed: 1, total: 2 }, startedAt: 'b', limit: { resetsAt: 'c' } }
    expect(jobDetail({ ...job, tasks: [task, { id: 't2', title: 'Test', status: 'sleeping', added: true }, { id: 't3' }] })).toEqual({
      id: 'job_1', title: 'Move the DB', about: 'Only the payments.', projectId: 'p', createdAt: 'a', outcome: 'running', done: 1, total: 2, questionsOpen: 0, scheduled: false,
      tasks: [{ ...task, added: false }, { id: 't2', title: 'Test', status: 'unknown', working: false, added: true }]
    })
  })
  it('gives a first line that is too long for a name in full below it', () => {
    const long = 'x'.repeat(200)
    expect(jobDetail({ ...job, objective: long })).toMatchObject({ title: 'x'.repeat(120), about: long })
    expect(jobDetail({ ...job, objective: 'One line' })).toMatchObject({ title: 'One line', about: '' })
  })
  it('of a computer that does not say its Tasks has none to show, and is no Job where the rest is wrong', () => {
    expect(jobDetail(job)).toMatchObject({ tasks: null })
    for (const b of [null, [], 'x', { id: 'job_1' }]) expect(jobDetail(b)).toBeNull()
  })
  it('is stopped by a usage limit whether or not the computer knows until when', () => {
    expect(jobDetail({ ...job, stale: true, tasks: [{ id: 't1', title: 'T', stale: true }, { id: 't2', title: 'U', stale: 'x' }] })).toMatchObject({ stale: true, tasks: [{ stale: true }, { id: 't2' }] })
    expect(jobDetail({ ...job, tasks: [{ id: 't2', title: 'U', stale: 'x' }] })?.tasks?.[0]).not.toHaveProperty('stale')
    expect(jobDetail({ ...job, limit: { resetsAt: 4 } })).toMatchObject({ limit: {} })
    expect(jobDetail({ ...job, limit: true })).not.toHaveProperty('limit')
  })
})

describe('something watched', () => {
  const run = (id: string) => ({ read: (b: unknown) => (b as { id?: string }).id ?? null, hears: (e: { runId?: string }) => e.runId === id })
  const watch = (v: Awaited<ReturnType<typeof make>>) => {
    const seen: unknown[] = []
    const stop = v.views.watch('runs-get', { id: 'r1' }, { ...run('r1'), onView: (x) => seen.push(x) })
    return { seen, stop }
  }

  it('is read at once, again for its own events and again with everything, until it is not', async () => {
    const v = await filled()
    const w = watch(v)
    expect(v.asked.last('runs-get').args).toEqual({ id: 'r1' })
    await v.asked.last('runs-get').give({ id: 'one' })
    expect(w.seen).toEqual([{ value: 'one', readAt: v.p.clock.now(), kept: false, problem: null }])
    v.views.heard([{ type: 'task.failed', runId: 'r2' }])
    expect(v.count('runs-get')).toBe(1)
    v.views.heard([{ type: 'task.failed', runId: 'r1' }])
    expect(v.count('runs-get')).toBe(2)
    const last = v.asked.last('runs-get')
    w.stop()
    await last.give({ id: 'two' })
    v.views.all()
    expect(w.seen).toHaveLength(1)
    expect(v.count('runs-get')).toBe(2)
  })

  it('before there is a connection is read with it', async () => {
    const v = await make()
    v.asked.at.live = false
    const w = watch(v)
    await settled()
    expect(w.seen).toEqual([])
    v.asked.at.live = true
    v.views.all()
    expect(v.count('runs-get')).toBe(1)
  })

  it('is read as often as it asks to be, and else every minute', async () => {
    const v = await make()
    const none = { read: (b: unknown) => b, hears: () => false, onView: () => {} }
    v.views.watch('runtime-overview', {}, { ...none, every: 10_000 })
    v.views.watch('accounts-usage', {}, none)
    await v.asked.last('runtime-overview').give({})
    await v.asked.last('accounts-usage').give({})
    await v.p.clock.pass(10_000)
    expect([v.count('runtime-overview'), v.count('accounts-usage')]).toEqual([2, 1])
    await v.p.clock.pass(50_000)
    expect(v.count('accounts-usage')).toBe(2)
  })

  it('is read as often as what it last read has it', async () => {
    const v = await make()
    let busy = true
    v.views.watch('tasks-result', { id: 't' }, { read: (b) => b as { busy: boolean }, hears: () => false, onView: (x) => (busy = x.value!.busy), every: () => (busy ? 5_000 : undefined) })
    await v.asked.last('tasks-result').give({ busy: true })
    await v.p.clock.pass(5_000)
    expect(v.count('tasks-result')).toBe(2)
    await v.asked.last('tasks-result').give({ busy: false })
    await v.p.clock.pass(59_000)
    expect(v.count('tasks-result')).toBe(2)
    await v.p.clock.pass(1_000)
    expect(v.count('tasks-result')).toBe(3)
  })

  it('that this phone may not see any more shows nothing of what it was', async () => {
    const v = await filled()
    const w = watch(v)
    await v.asked.last('runs-get').give({ id: 'one' })
    for (const [status, code, say] of [[403, 'NAMES_ONLY', 'names-only'], [403, 'PHONE_NOT_ALLOWED', 'not-allowed'], [404, 'NOT_FOUND', 'gone']] as const) {
      v.views.heard([{ type: 'task.failed', runId: 'r1' }])
      await v.asked.last('runs-get').refuse(status, { code })
      expect(w.seen.at(-1)).toMatchObject({ value: null, problem: { say } })
    }
  })
})

describe('rows', () => {
  it('are read field by field; one that is wrong is left out, and what is no list is none', () => {
    expect(jobRows([job('a'), 7, { id: 'b' }, job('c', { outcome: 'flying' }), job('d', { projectId: undefined, schedule: { every: 'day' }, questionsOpen: undefined })])).toEqual([
      jobRow('a'),
      { ...jobRow('c'), outcome: 'unknown' },
      { id: 'd', title: 'd title', createdAt: 't', outcome: 'running', done: 1, total: 3, questionsOpen: 0, scheduled: true }
    ])
    expect(questionRows([question('q'), { ...question('r'), options: [7], kind: 'review' }, {}])).toEqual([
      { id: 'q', runId: 'r1', taskId: 't1', question: 'a secret question', options: ['a', 'b'], createdAt: 't' },
      { id: 'r', runId: 'r1', taskId: 't1', question: 'a secret question', kind: 'review', createdAt: 't' }
    ])
    expect(sessionRows([session('s'), { ...session('t'), title: null, state: 'new', provider: undefined, agent: { id: 'x', name: 'Goose' }, kind: 'chat' }, { id: 7 }])).toEqual([
      { id: 's', kind: 'terminal', title: 'fix it', projectId: 'p1', provider: 'claude', alive: true, state: 'working' },
      { id: 't', kind: 'chat', title: null, projectId: 'p1', agent: 'Goose', alive: true, state: 'unknown' }
    ])
    expect(projectRows([{ id: 'p', name: 'n', path: 'C:/secret' }, { id: 'q' }])).toEqual([{ id: 'p', name: 'n' }])
    for (const read of [jobRows, questionRows, sessionRows, projectRows]) expect([read(null), read({}), read('x')]).toEqual([null, null, null])
  })
})

describe('how a computer fares', () => {
  it('is how much of it is in use, and nothing where it was not measured', () => {
    const o = { at: 1, startedAt: 'a', platform: 'win32', version: '1.6.0', cpu: { percent: 41.6, cores: 8 }, memory: { total: 200, available: 64 }, disk: { free: 13, total: 100, where: 'projects' } }
    expect(loadOf(o)).toEqual({ cpu: 42, memory: 68, disk: 87 })
    expect(loadOf({ ...o, cpu: { percent: null, cores: 8 }, memory: { total: 0, available: 0 }, disk: null })).toEqual({ cpu: null, memory: null, disk: null })
    expect(loadOf({ cpu: { percent: 130 }, memory: { total: 10, available: 12 } })).toEqual({ cpu: 100, memory: 0, disk: null })
    for (const b of [null, [], 'x']) expect(loadOf(b)).toBeNull()
  })
  it('is how much of each account is used up, one that could not be read too', () => {
    const w = (usedPercent: number, resetsAt: string | null = 'r') => ({ usedPercent, resetsAt })
    const claude = { id: 'a1', name: 'Work', provider: 'claude', session: w(36), weekly: w(62, null), readAt: 't' }
    expect(usageRows({ accounts: [claude, { id: 'a2', name: 'Home', provider: 'codex', session: null, weekly: { usedPercent: 'x' }, readAt: null }, { id: 'a3', name: 'Old', provider: 'gemini' }, 7] })).toEqual([
      { id: 'a1', name: 'Work', provider: 'claude', session: 36, weekly: 62, readAt: 't' },
      { id: 'a2', name: 'Home', provider: 'codex', session: null, weekly: null }
    ])
    for (const b of [null, [], {}, { accounts: 7 }]) expect(usageRows(b)).toBeNull()
  })
})

describe('sessionModels', () => {
  it('is what a session is on and what may be picked, without what it cannot use', () => {
    const opus = { id: 'opus', name: 'Opus 5.6', default: true, efforts: ['low', 'high'] }
    expect(sessionModels({ model: 'opus', effort: 'high', models: [opus, { id: 'haiku', name: 'Haiku 5.5', default: 'x', efforts: [] }, { id: 'x' }, { name: 'y' }, 7] })).toEqual({
      model: 'opus',
      effort: 'high',
      models: [opus, { id: 'haiku', name: 'Haiku 5.5' }]
    })
    expect(sessionModels({ models: [{ id: 'a', name: 'A', efforts: ['low', 7] }] })).toEqual({ model: null, effort: null, models: [{ id: 'a', name: 'A', efforts: ['low'] }] })
  })
  it('is nothing where it is no such answer', () => {
    for (const b of [null, [], {}, { models: 7 }]) expect(sessionModels(b)).toBeNull()
  })
})

describe('agentRows', () => {
  it('reads who can be started besides the accounts, and leaves out what it cannot read', () => {
    expect(agentRows([{ id: 'ext_1', agentId: 'github-copilot-cli', name: 'My Copilot', mark: 'copilot', state: 'ready' }, { id: 'ext_2', name: 'Mine', state: 'sign-in', mark: 7 }, { id: 'ext_3', name: 'x' }, { id: 'ext_4', state: 'ready' }, 7])).toEqual([
      { id: 'ext_1', name: 'My Copilot', mark: 'copilot', state: 'ready' },
      { id: 'ext_2', name: 'Mine', state: 'sign-in' }
    ])
    expect(agentRows({ error: 'no' })).toBeNull()
  })
})

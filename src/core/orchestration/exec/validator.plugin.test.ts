// The check runner's plugin kind (plugin Phase 5 C8, C9): a `plugin:` entry is asked of the plugin instead of started in
// a terminal, in order with the run configurations, stopping at the first failure; an `error` is asked once more, and a
// second one settles the round with it (the verdict, not the runner, turns it into a question).
import { describe, it, expect, vi } from 'vitest'
import { TaskValidator, pendingWaitMs, type ValidatorPluginRunner, type ValidatorRunner } from './validator'
import { absPath } from '../../testPaths'
import type { CheckResult } from '../types'
import type { CompletionCheckPrevious, PluginCheckAnswer } from '../pluginChecks'

type Settled = { taskId: string; results: CheckResult[] }

/** Command checks: records starts; the test ends each with onRunExit. */
const fakeRunner = (): ValidatorRunner & { started: { configId: string; runId: string }[] } => {
  const started: { configId: string; runId: string }[] = []
  return {
    started,
    start: async (a) => {
      const runId = `run_${started.length + 1}`
      started.push({ configId: a.configId, runId })
      return { runId, name: a.configId.toUpperCase() }
    },
    output: () => 'out',
    stop: () => {}
  }
}

/** Plugin checks: each configId answers from its own queue of answers (the last one repeats). */
type Call = { configId: string; previous?: CompletionCheckPrevious; timeoutMs: number; at: number }
const fakePlugins = (answers: Record<string, Array<Omit<PluginCheckAnswer, 'name'> | 'skip' | Error>>): ValidatorPluginRunner & { asked: string[]; calls: Call[] } => {
  const asked: string[] = []
  const calls: Call[] = []
  return {
    asked,
    calls,
    run: async ({ configId, previous, timeoutMs }) => {
      const queue = answers[configId] ?? []
      const n = asked.filter((x) => x === configId).length
      asked.push(configId)
      calls.push({ configId, ...(previous ? { previous } : {}), timeoutMs, at: Date.now() })
      const a = queue[Math.min(n, queue.length - 1)]
      if (a instanceof Error) throw a
      if (a === 'skip') return 'skip'
      return { name: configId.toUpperCase(), ...a }
    }
  }
}

/** `since` is a round's first ask, stamped as Astera makes it: at, or a moment before, the time the fake took that call.
 *  Equality failed on a slow Windows runner (2026-12-03), where the two clock reads fell a millisecond apart. */
const stampedFor = (since: string, at: number): void => {
  const t = Date.parse(since)
  expect(t).toBeLessThanOrEqual(at)
  expect(at - t).toBeLessThan(1_000)
}

const make = (
  plugins: ValidatorPluginRunner | undefined,
  runner: ValidatorRunner = fakeRunner(),
  o: { timeoutMs?: number; pendingWait?: (count: number, hint?: number) => number } = {}
) => {
  const settled: Settled[] = []
  const cannot: { taskId: string; reason: string }[] = []
  const v = new TaskValidator({
    runner,
    ...(plugins ? { plugins } : {}),
    ...o,
    onSettled: async (a) => void settled.push(a),
    onCannotRun: async (a) => void cannot.push(a)
  })
  return { v, settled, cannot }
}

const strip = (r: CheckResult): Partial<CheckResult> => {
  const { startedAt: _s, endedAt: _e, ...rest } = r
  return rest
}

describe('a plugin check in the check runner', () => {
  // Batch C design §1c: the commit a result was judged against stays with it
  it('records the revision a passed plugin check named', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'passed', summary: 'ok', revision: 'abc1234def' }] })
    const { v, settled } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:a', name: 'PLUGIN:A', status: 'passed', summary: 'ok', revision: 'abc1234def' }])
  })

  it('keeps the named revision when it was not HEAD and the result became unknown', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'unknown', summary: 'other commit', revision: 'fff0000', revisionNotHead: true }] })
    const { v, settled } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([
      { configId: 'plugin:a', name: 'PLUGIN:A', status: 'error', unknown: true, summary: 'other commit', revision: 'fff0000', revisionNotHead: true }
    ])
  })

  it('asks the plugin and records its answer', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:a', name: 'PLUGIN:A', status: 'passed', summary: 'ok' }])
    expect(settled[0].results[0].startedAt).toBeDefined()
    expect(settled[0].results[0].endedAt).toBeDefined()
  })

  it('runs in order with the run configurations and stops at a plugin’s failure', async () => {
    const runner = fakeRunner()
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'failed', summary: '1 leftover', diagnostics: [{ file: 'a.ts', line: 3, message: 'adds console.log' }] }] })
    const { v, settled } = make(plugins, runner)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['npm-test', 'plugin:a', 'lint'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([
      { configId: 'npm-test', name: 'NPM-TEST', status: 'passed', exitCode: 0, outputTail: 'out' },
      { configId: 'plugin:a', name: 'PLUGIN:A', status: 'failed', summary: '1 leftover', diagnostics: [{ file: 'a.ts', line: 3, message: 'adds console.log' }] },
      { configId: 'lint', name: 'lint', status: 'not-run' }
    ])
    expect(runner.started).toHaveLength(1)
  })

  it('goes on to the next check after a plugin’s pass', async () => {
    const runner = fakeRunner()
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, runner)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a', 'lint'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(runner.started[0].configId).toBe('lint')
    v.onRunExit({ runId: 'run_1', exitCode: 0 })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map((r) => r.status)).toEqual(['passed', 'passed'])
  })

  it('asks an error once more, and records the answer that follows', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'error', summary: 'down' }, { status: 'passed', summary: 'ok' }] })
    const { v, settled, cannot } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(plugins.asked).toEqual(['plugin:a', 'plugin:a'])
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:a', name: 'PLUGIN:A', status: 'passed', summary: 'ok' }])
    expect(cannot).toEqual([])
  })

  it('settles the round with a second error, the checks after it not run', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'error', summary: 'down' }, { status: 'error', summary: 'still down' }] })
    const { v, settled, cannot } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a', 'lint'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([
      { configId: 'plugin:a', name: 'PLUGIN:A', status: 'error', summary: 'still down' },
      { configId: 'lint', name: 'lint', status: 'not-run' }
    ])
    expect(cannot).toEqual([])
  })

  it('counts the retry per check: each of two plugins gets its own', async () => {
    const plugins = fakePlugins({
      'plugin:a': [{ status: 'error', summary: 'a down' }, { status: 'passed', summary: 'a ok' }],
      'plugin:b': [{ status: 'error', summary: 'b down' }, { status: 'passed', summary: 'b ok' }]
    })
    const { v, settled } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a', 'plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(plugins.asked).toEqual(['plugin:a', 'plugin:a', 'plugin:b', 'plugin:b'])
    expect(settled[0].results.map((r) => r.status)).toEqual(['passed', 'passed'])
  })

  it('asks a plugin named twice in one list once a round', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a', 'plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(plugins.asked).toEqual(['plugin:a'])
    expect(settled[0].results).toHaveLength(1)
  })

  it('leaves quietly when the Task no longer needs its checks, and the folder’s queue moves on', async () => {
    const plugins = fakePlugins({ 'plugin:a': ['skip'], 'plugin:b': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled, cannot } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    v.enqueue({ taskId: 't2', cwd: absPath('w1'), configIds: ['plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].taskId).toBe('t2')
    expect(cannot).toEqual([])
    expect(v.holds('t1')).toBe(false)
  })

  it('puts a check it could not ask to a person, as a run it could not start, and moves on', async () => {
    const plugins = fakePlugins({ 'plugin:a': [new Error('the path is not allowed')], 'plugin:b': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled, cannot } = make(plugins)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    v.enqueue({ taskId: 't2', cwd: absPath('w1'), configIds: ['plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(cannot).toEqual([{ taskId: 't1', reason: 'Error: the path is not allowed' }])
    expect(settled[0].taskId).toBe('t2')
  })

  it('answers error, twice, where no plugin runner is wired', async () => {
    const { v, settled } = make(undefined)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:a', name: 'plugin:a', status: 'error', summary: 'plugin checks cannot run here' }])
  })

  it('carries the results a person let the round go on with in front of the checks it runs', async () => {
    const plugins = fakePlugins({ 'plugin:c': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins)
    const done: CheckResult[] = [
      { configId: 'npm-test', name: 'Tests', status: 'passed' },
      { configId: 'plugin:b', name: 'B', status: 'not-run', skipped: true, summary: 'Skipped by a person: down' }
    ]
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:c'], done })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map((r) => r.configId)).toEqual(['npm-test', 'plugin:b', 'plugin:c'])
  })

  it('settles at once a carried round with nothing left to run', async () => {
    const { v, settled, cannot } = make(fakePlugins({}))
    const done: CheckResult[] = [{ configId: 'plugin:b', name: 'B', status: 'not-run', skipped: true, summary: 'Skipped by a person: down' }]
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: [], done })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results).toEqual(done)
    expect(cannot).toEqual([])
  })

  it('holds the Task while its plugin is asked, and only its own folder', async () => {
    let answer: (a: PluginCheckAnswer) => void = () => {}
    const plugins: ValidatorPluginRunner = { run: () => new Promise((r) => (answer = r)) }
    const runner = fakeRunner()
    const { v, settled } = make(plugins, runner)
    v.enqueue({ taskId: 't1', cwd: absPath('w1'), configIds: ['plugin:a'] })
    v.enqueue({ taskId: 't2', cwd: absPath('w2'), configIds: ['lint'] })
    await vi.waitFor(() => expect(runner.started).toHaveLength(1))
    expect(v.holds('t1')).toBe(true)
    answer({ name: 'A', status: 'passed', summary: 'ok' })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(v.holds('t1')).toBe(false)
  })
})

// PE-B part 2: a check whose result is not ready is asked again within its 30 minutes, with what it said, and one that
// never finishes or cannot tell is recorded as unknown: an `error` a person chooses for, flagged
describe('a pending plugin check (PE-B part 2)', () => {
  const W = absPath('wp')
  const waits: Array<[number, number | undefined]> = []
  const wait = (ms: number) => (count: number, hint?: number) => (waits.push([count, hint]), ms)

  it('waits 10 s, then twice as long each time up to 60, or as long as the plugin said', () => {
    expect([1, 2, 3, 4, 9].map((n) => pendingWaitMs(n))).toEqual([10_000, 20_000, 40_000, 60_000, 60_000])
    expect(pendingWaitMs(1, 30)).toBe(30_000)
  })

  it('asks again after the wait with what the check said, and records the answer that follows', async () => {
    waits.length = 0
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'pending', summary: 'queued', retryAfterSeconds: 7, state: 's1' }, { status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:s', name: 'PLUGIN:S', status: 'passed', summary: 'ok' }])
    expect(plugins.calls[0].previous).toBeUndefined()
    expect(plugins.calls[1].previous).toEqual({ pending: 1, since: expect.any(String), state: 's1' })
    stampedFor(plugins.calls[1].previous!.since, plugins.calls[0].at)
    expect(waits).toEqual([[1, 7]])
  })

  it('hands back the latest state, keeps the first ask’s time, and asks within what is left of the budget', async () => {
    const plugins = fakePlugins({
      'plugin:s': [
        { status: 'pending', summary: 'q', state: 'a' },
        { status: 'pending', summary: 'q', state: 'b' },
        { status: 'passed', summary: 'ok' }
      ]
    })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    const [first, second, third] = plugins.calls
    expect(third.previous).toEqual({ pending: 2, since: second.previous!.since, state: 'b' })
    expect(first.timeoutMs).toBe(10_000)
    for (const c of [second, third]) {
      expect(c.timeoutMs % 1000).toBe(0)
      expect(c.timeoutMs).toBeGreaterThanOrEqual(1000)
      expect(c.timeoutMs).toBeLessThanOrEqual(10_000 - (c.at - first.at) + 1000)
    }
  })

  it('records a check still pending when its budget runs out as unknown, and asks nothing after', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'pending', summary: 'queued' }], 'plugin:b': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 1200, pendingWait: wait(50) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s', 'plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results.map(strip)).toEqual([
      { configId: 'plugin:s', name: 'PLUGIN:S', status: 'error', unknown: true, summary: 'still pending after 1.2 s (the plugin said: queued)' },
      { configId: 'plugin:b', name: 'plugin:b', status: 'not-run' }
    ])
    const asks = plugins.asked.length
    await new Promise((r) => setTimeout(r, 200))
    expect(plugins.asked).toHaveLength(asks)
    expect(plugins.asked).not.toContain('plugin:b')
  })

  it('leaves quietly when the Task stopped validating during the wait, and the folder’s next entry starts', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'pending', summary: 'q' }, 'skip'], 'plugin:n': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    v.enqueue({ taskId: 't2', cwd: W, configIds: ['plugin:n'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].taskId).toBe('t2')
    expect(v.holds('t1')).toBe(false)
  })

  it('asks an error after a pending answer once more while a second is left, with what it said', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'pending', summary: 'q', state: 'x' }, { status: 'error', summary: 'down' }, { status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(settled[0].results[0].status).toBe('passed')
    expect(plugins.calls[2].previous).toMatchObject({ pending: 1, state: 'x' })
  })

  // Review Focus 1: the error comes back when less than a second of the 30 minutes is left
  it('records an error after a pending answer once less than a second is left, without asking again', async () => {
    const asked: number[] = []
    const plugins: ValidatorPluginRunner = {
      run: async () => {
        asked.push(Date.now())
        if (asked.length === 1) return { name: 'S', status: 'pending', summary: 'q' }
        await new Promise((r) => setTimeout(r, 700))
        return { name: 'S', status: 'error', summary: 'down' }
      }
    }
    const { v, settled } = make(plugins, undefined, { timeoutMs: 1500, pendingWait: () => 5 })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1), { timeout: 5000 })
    expect(asked).toHaveLength(2)
    expect(settled[0].results.map(strip)).toEqual([{ configId: 'plugin:s', name: 'S', status: 'error', summary: 'down' }])
  })

  it('keeps today’s rule for an error with no pending answer before it: once more at once, with the whole budget', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'error', summary: 'down' }, { status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(plugins.calls.map((c) => [c.timeoutMs, c.previous])).toEqual([
      [10_000, undefined],
      [10_000, undefined]
    ])
  })

  it('records an unknown answer at once, flagged, and asks it nothing more', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'unknown', summary: 'no analysis for this commit', externalUrl: 'https://sonar.example/1' }], 'plugin:b': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s', 'plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    expect(plugins.asked).toEqual(['plugin:s'])
    expect(settled[0].results.map(strip)).toEqual([
      { configId: 'plugin:s', name: 'PLUGIN:S', status: 'error', unknown: true, summary: 'no analysis for this commit', externalUrl: 'https://sonar.example/1' },
      { configId: 'plugin:b', name: 'plugin:b', status: 'not-run' }
    ])
  })

  it('gives each check its own waiting: a pass before it leaves the next one’s budget whole', async () => {
    const plugins = fakePlugins({ 'plugin:a': [{ status: 'passed', summary: 'ok' }], 'plugin:b': [{ status: 'pending', summary: 'q' }, { status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(5) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:a', 'plugin:b'] })
    await vi.waitFor(() => expect(settled).toHaveLength(1))
    const [a, b1, b2] = plugins.calls
    expect(a.previous).toBeUndefined()
    expect(b1.previous).toBeUndefined()
    expect(b1.timeoutMs).toBe(10_000)
    expect(b2.previous).toEqual({ pending: 1, since: expect.any(String) })
    stampedFor(b2.previous!.since, b1.at)
    expect(Date.parse(b2.previous!.since)).toBeGreaterThanOrEqual(a.at)
  })

  it('holds its folder while it waits: another Task’s check there is asked once it settles', async () => {
    const plugins = fakePlugins({ 'plugin:s': [{ status: 'pending', summary: 'q' }, { status: 'pending', summary: 'q' }, { status: 'passed', summary: 'ok' }], 'plugin:n': [{ status: 'passed', summary: 'ok' }] })
    const { v, settled } = make(plugins, undefined, { timeoutMs: 10_000, pendingWait: wait(20) })
    v.enqueue({ taskId: 't1', cwd: W, configIds: ['plugin:s'] })
    v.enqueue({ taskId: 't2', cwd: W, configIds: ['plugin:n'] })
    await vi.waitFor(() => expect(settled).toHaveLength(2))
    expect(plugins.asked).toEqual(['plugin:s', 'plugin:s', 'plugin:s', 'plugin:n'])
    expect(settled.map((s) => s.taskId)).toEqual(['t1', 't2'])
  })
})

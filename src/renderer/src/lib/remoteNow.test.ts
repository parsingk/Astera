// Remote status design §7.6, §7.7, §7.9, §7.10: what the status window and the settings section draw, worked out from one
// `runtime-overview` answer, and the loop that reads it.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { GIB, type OverviewCheck, type OverviewRow, type RuntimeOverview } from '../../../core/remote/overview'
import {
  BAR_POLL_MS,
  BUSY_FROM,
  NOW_POLL_MS,
  barWarning,
  busiestRow,
  byWord,
  caseKeys,
  checkSummary,
  createNowLoop,
  nowWindowFor,
  elapsedMs,
  gbText,
  holdFigureText,
  holdIsShort,
  holdReason,
  kindCounts,
  limitUnit,
  limitValue,
  overviewAsk,
  nowStateOf,
  sizeText,
  spanText,
  stopAllAsk,
  stopArgs,
  turnOffAsk,
  watchBarWarning,
  type NowState
} from './remoteNow'

const t = (key: string, p?: Record<string, string | number>): string => (p ? `${key}${JSON.stringify(p)}` : key)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const overview = (over: Partial<RuntimeOverview> = {}): RuntimeOverview => ({
  at: 1_000_000,
  startedAt: '2026-12-25T00:00:00.000Z',
  platform: 'linux',
  cpu: { percent: 12, cores: 8 },
  memory: { total: 32 * GIB, available: 20 * GIB },
  disk: { free: 100 * GIB, total: 500 * GIB, where: 'projects' },
  jobContinuity: true,
  appAttached: false,
  counts: { jobs: 0, sessions: 0, held: 0, runs: 0, terminals: 0 },
  rowUsage: true,
  ...over
})
const row = (over: Partial<OverviewRow> = {}): OverviewRow => ({ kind: 'session', id: 's1', name: 'one', by: 'you', startedAt: null, cpu: null, memory: null, stop: 'sessions-stop', ...over })

describe('the paces', () => {
  it('are five seconds for an open window and a minute for the status bar', () => {
    expect([NOW_POLL_MS, BAR_POLL_MS, BUSY_FROM]).toEqual([5_000, 60_000, 50])
  })
})

describe('spanText', () => {
  it('says under a minute, then minutes', () => {
    expect(spanText(59_000, t, 2)).toBe('settings.remote.now.span.under')
    expect(spanText(0, t, 1)).toBe('settings.remote.now.span.under')
    expect(spanText(47 * MIN + 30_000, t, 2)).toBe('settings.remote.now.span.min{"n":47}')
  })
  it('hours with the minutes when two units are asked for and there are any', () => {
    expect(spanText(3 * HOUR, t, 2)).toBe('settings.remote.now.span.hour{"n":3}')
    expect(spanText(3 * HOUR + 12 * MIN, t, 2)).toBe('settings.remote.now.span.hourMin{"n":3,"m":12}')
    expect(spanText(3 * HOUR + 12 * MIN, t, 1)).toBe('settings.remote.now.span.hour{"n":3}')
  })
  it('days with the hours likewise', () => {
    expect(spanText(2 * DAY + 5 * HOUR, t, 2)).toBe('settings.remote.now.span.dayHour{"n":2,"m":5}')
    expect(spanText(2 * DAY + 5 * HOUR, t, 1)).toBe('settings.remote.now.span.day{"n":2}')
    expect(spanText(2 * DAY, t, 2)).toBe('settings.remote.now.span.day{"n":2}')
  })
  it('a span that is not a time reads as under a minute, never NaN', () => {
    expect(spanText(-5, t, 2)).toBe('settings.remote.now.span.under')
    expect(spanText(Number.NaN, t, 2)).toBe('settings.remote.now.span.under')
  })
})

describe('gbText', () => {
  it('one decimal below 10 GiB, whole from 10, cut and never rounded up', () => {
    expect(gbText(7.44 * GIB)).toBe('7.4')
    expect(gbText(56.4 * GIB)).toBe('56')
    expect(gbText(0)).toBe('0.0')
    expect(gbText(4.99 * GIB)).toBe('4.9')
    expect(gbText(10 * GIB)).toBe('10')
  })
})

describe('sizeText', () => {
  it('whole MB below 1 GiB, the GB figure from there, each with its unit', () => {
    const MIB = 1024 ** 2
    expect(sizeText(310 * MIB)).toBe('310 MB')
    expect(sizeText(12.9 * MIB)).toBe('12 MB')
    expect(sizeText(0)).toBe('0 MB')
    expect(sizeText(GIB - 1)).toBe('1023 MB')
    expect(sizeText(GIB)).toBe('1.0 GB')
    expect(sizeText(2.1 * GIB)).toBe('2.1 GB')
    expect(sizeText(12.6 * GIB)).toBe('12 GB')
  })
  it('a figure that is no size reads as nothing held', () => {
    expect(sizeText(-5)).toBe('0 MB')
    expect(sizeText(Number.NaN)).toBe('0 MB')
  })
})

// Review focus 5: the remote's clock, never this computer's
describe('elapsedMs', () => {
  it("is the remote's clock: the answer's time less the row's start, whatever this computer's clock says", () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(9_999_999_999)
    expect(elapsedMs({ at: 10_000 }, 4_000)).toBe(6_000)
    now.mockReturnValue(0)
    expect(elapsedMs({ at: 10_000 }, 4_000)).toBe(6_000)
    now.mockRestore()
  })
  it('a start after the answer is no time at all, and no start is not known', () => {
    expect(elapsedMs({ at: 10_000 }, 12_000)).toBe(0)
    expect(elapsedMs({ at: 10_000 }, null)).toBeNull()
  })
})

describe('busiestRow', () => {
  it('is the row with the highest CPU, when that is 50 or more', () => {
    const rows = [row({ id: 'a', cpu: 20 }), row({ id: 'b', cpu: 140 }), row({ id: 'c', cpu: 60 }), row({ id: 'd', cpu: null })]
    expect(busiestRow(rows)?.id).toBe('b')
    expect(busiestRow([row({ id: 'a', cpu: 50 })])?.id).toBe('a')
  })
  it('is nobody when all are below 50 or not measured', () => {
    expect(busiestRow([row({ cpu: 49.9 }), row({ cpu: 0 })])).toBeNull()
    expect(busiestRow([row({ cpu: null })])).toBeNull()
    expect(busiestRow([])).toBeNull()
  })
})

describe('kindCounts', () => {
  it('leaves out a kind with none and terminals that were not told, with previews last', () => {
    expect(kindCounts(overview({ counts: { jobs: 2, sessions: 3, held: 1, runs: 0, terminals: null } }), 1)).toEqual([
      { kind: 'job', n: 2 },
      { kind: 'session', n: 3 },
      { kind: 'preview', n: 1 }
    ])
    expect(kindCounts(overview({ counts: { jobs: 0, sessions: 0, held: 0, runs: 4, terminals: 2 } }), 0)).toEqual([
      { kind: 'run', n: 4 },
      { kind: 'terminal', n: 2 }
    ])
    expect(kindCounts(overview(), 0)).toEqual([])
  })

  it('counts the Job work agents that wait last, and says nothing of them when none waits', () => {
    const waiting = { n: 3, hold: { why: 'disk' as const, free: 3 * GIB, keep: 5 * GIB } }
    expect(kindCounts(overview({ counts: { jobs: 1, sessions: 0, held: 0, runs: 0, terminals: 0 }, waiting }), 1)).toEqual([
      { kind: 'job', n: 1 },
      { kind: 'preview', n: 1 },
      { kind: 'waiting', n: 3 }
    ])
    expect(kindCounts(overview({ waiting: { n: 0, hold: null } }), 0)).toEqual([])
  })
})

describe('holdReason', () => {
  it('says why work waits: the disk, the memory, or how many run at once', () => {
    expect(holdReason({ why: 'disk', free: 3 * GIB, keep: 5 * GIB }, t)).toBe('jobs.held.why.disk')
    expect(holdReason({ why: 'memory', total: 16 * GIB, available: GIB / 2, keepPercent: 5 }, t)).toBe('jobs.held.why.memory')
    expect(holdReason({ why: 'away' }, t)).toBe('jobs.held.why.away')
    expect(holdReason({ why: 'limit', limit: 6, open: 6 }, t)).toBe('jobs.held.why.limit{"n":6}')
  })

  it('a change of version: the work starts on the new one, and it is no shortage', () => {
    const hold = { why: 'update' as const, version: '1.6.0' }
    expect(holdReason(hold, t)).toBe('jobs.held.why.update')
    expect(holdFigureText(hold, t)).toBeNull()
    expect(holdIsShort(hold)).toBe(false)
  })
})

describe('limitValue', () => {
  it('reads a whole number inside the limit\u2019s range', () => {
    expect(limitValue('jobWorkers', '4')).toBe(4)
    expect(limitValue('jobWorkers', ' 32 ')).toBe(32)
    expect(limitValue('freeDiskGb', '0')).toBe(0)
    expect(limitValue('freeDiskGb', '1000')).toBe(1000)
    expect(limitValue('freeMemoryPercent', '50')).toBe(50)
  })

  it('reads nothing from a number out of range, a fraction, or what is no plain number', () => {
    expect(limitValue('jobWorkers', '0')).toBeNull()
    expect(limitValue('jobWorkers', '33')).toBeNull()
    expect(limitValue('jobWorkers', '2.5')).toBeNull()
    expect(limitValue('jobWorkers', '')).toBeNull()
    expect(limitValue('jobWorkers', '1e1')).toBeNull()
    expect(limitValue('jobWorkers', '0x10')).toBeNull()
    expect(limitValue('freeDiskGb', '1001')).toBeNull()
    expect(limitValue('freeMemoryPercent', '51')).toBeNull()
    expect(limitValue('freeMemoryPercent', '-1')).toBeNull()
  })
})

describe('overviewAsk', () => {
  it('sends what this version reads with every ask, whatever else is asked', () => {
    expect(overviewAsk({})).toEqual({ reads: 3 })
    expect(overviewAsk({ rows: true, checks: true })).toEqual({ rows: true, checks: true, reads: 3 })
  })

  it('every ask for the overview in the window goes through it', () => {
    const src = (rel: string): string => readFileSync(path.join(__dirname, '..', rel), 'utf8')
    for (const rel of ['App.tsx', 'components/RemoteNowPopover.tsx', 'components/RemoteNowSection.tsx']) {
      const asks = src(rel).split("'runtime-overview'").slice(1)
      expect(asks.length, rel).toBeGreaterThan(0)
      for (const ask of asks) expect(ask.startsWith(', overviewAsk('), rel).toBe(true)
    }
  })
})

describe('byWord', () => {
  it('names this PC, that computer or another computer, never one by name, and nothing when not known', () => {
    expect(byWord('you', t)).toBe('settings.remote.now.by.you')
    expect(byWord('runtime', t)).toBe('settings.remote.now.by.runtime')
    expect(byWord('other', t)).toBe('serverRun.byOther')
    expect(byWord(null, t)).toBe('')
  })
})

describe('stopArgs', () => {
  it('is the id alone for each of the four commands', () => {
    for (const kind of ['job', 'session', 'run', 'terminal'] as const) expect(stopArgs(row({ kind, id: `${kind}_1` }))).toEqual({ id: `${kind}_1` })
  })
})

describe('stopAllAsk', () => {
  it('counts what ends by kind, a chat the remote\'s own app holds not among them', () => {
    const o = overview({ counts: { jobs: 2, sessions: 3, held: 2, runs: 2, terminals: 1 } })
    expect(stopAllAsk(o)).toEqual({
      parts: [
        { kind: 'job', n: 2 },
        { kind: 'session', n: 1 },
        { kind: 'run', n: 2 },
        { kind: 'terminal', n: 1 }
      ],
      total: 6,
      others: 0
    })
  })
  it('leaves a kind at zero out, and terminals that were not told count as none', () => {
    expect(stopAllAsk(overview({ counts: { jobs: 0, sessions: 2, held: 2, runs: 1, terminals: null } }))).toEqual({ parts: [{ kind: 'run', n: 1 }], total: 1, others: 0 })
    expect(stopAllAsk(overview())).toEqual({ parts: [], total: 0, others: 0 })
  })
  it('says how many of the listed rows another computer or the remote itself started', () => {
    const rows = [
      row({ id: 'a', by: 'other' }),
      row({ id: 'b', by: 'runtime' }),
      row({ id: 'c', by: 'other', kind: 'run', stop: 'consoles-stop' }),
      row({ id: 'd', by: 'you' }),
      row({ id: 'e', by: null }),
      // Held by the remote's own app: not ended, so not counted
      row({ id: 'f', by: 'runtime', held: 'app' })
    ]
    expect(stopAllAsk(overview({ counts: { jobs: 0, sessions: 5, held: 1, runs: 1, terminals: 0 }, rows })).others).toBe(3)
  })
})

describe('turnOffAsk', () => {
  it('says how many things end, and of Jobs whether they go on when it is turned on again', () => {
    expect(turnOffAsk(overview({ counts: { jobs: 0, sessions: 2, held: 1, runs: 1, terminals: 1 } }))).toEqual({ total: 3, jobs: null })
    expect(turnOffAsk(overview({ counts: { jobs: 1, sessions: 0, held: 0, runs: 0, terminals: 0 }, jobContinuity: true }))).toEqual({ total: 1, jobs: 'resume' })
    expect(turnOffAsk(overview({ counts: { jobs: 1, sessions: 0, held: 0, runs: 0, terminals: 0 }, jobContinuity: false }))).toEqual({ total: 1, jobs: 'lost' })
  })
})

describe('checkSummary', () => {
  const checks: OverviewCheck[] = [
    { id: 'disk', status: 'warn', code: 'disk.low', params: { free: '12' } },
    { id: 'agents', status: 'ok' },
    { id: 'service', status: 'skipped' },
    { id: 'terminal', status: 'ok' },
    { id: 'sandbox', status: 'fail', code: 'sandbox.missing' },
    { id: 'media', status: 'ok' }
  ]
  it('counts by status with a skipped check nowhere, the passed ones in the order they came, and the rest open', () => {
    expect(checkSummary(checks)).toEqual({ ok: 3, warn: 1, fail: 1, passed: ['agents', 'terminal', 'media'], open: [checks[0], checks[4]] })
    expect(checkSummary([])).toEqual({ ok: 0, warn: 0, fail: 0, passed: [], open: [] })
  })
})

describe('caseKeys', () => {
  it("are a case's title and line", () => {
    expect(caseKeys({ id: 'disk', status: 'warn', code: 'disk.low' })).toEqual({ title: 'settings.remote.now.case.disk.low.title', line: 'settings.remote.now.case.disk.low.line' })
    expect(caseKeys({ id: 'media', status: 'warn', code: 'media.noFfprobe' })).toEqual({
      title: 'settings.remote.now.case.media.noFfprobe.title',
      line: 'settings.remote.now.case.media.noFfprobe.line'
    })
  })
  it('are none for a code the app has no words for, or no code: the check then shows its name and status alone', () => {
    expect(caseKeys({ id: 'agents', status: 'warn', code: 'agents.hidden' })).toBeNull()
    expect(caseKeys({ id: 'agents', status: 'warn', code: 'agents.fromTheFuture' })).toBeNull()
    expect(caseKeys({ id: 'agents', status: 'fail' })).toBeNull()
    // Never a key built from what another computer sent
    expect(caseKeys({ id: 'agents', status: 'warn', code: '__proto__' })).toBeNull()
  })
})

describe('barWarning', () => {
  const tight = { total: 100 * GIB, available: 4 * GIB } // 96 % used
  it('is the disk when it is in danger, whatever the memory says', () => {
    expect(barWarning(overview({ disk: { free: 3 * GIB, total: 100 * GIB, where: 'astera' }, memory: tight }))).toEqual({ key: 'settings.remote.now.bar.disk', free: '3.0' })
  })
  it('is the memory when only that is in danger, with what is left of it', () => {
    expect(barWarning(overview({ memory: tight }))).toEqual({ key: 'settings.remote.now.bar.memory', free: '4.0' })
  })
  it('is nothing at a warning, which the open window shows and the status bar does not', () => {
    expect(barWarning(overview({ disk: { free: 12 * GIB, total: 100 * GIB, where: 'projects' } }))).toBeNull()
    expect(barWarning(overview({ memory: { total: 100 * GIB, available: 10 * GIB } }))).toBeNull()
    expect(barWarning(overview())).toBeNull()
  })
  it("is the memory's verdict alone when no disk was read", () => {
    expect(barWarning(overview({ disk: null }))).toBeNull()
    expect(barWarning(overview({ disk: null, memory: tight }))).toEqual({ key: 'settings.remote.now.bar.memory', free: '4.0' })
  })

  it('follows the limits the remote keeps: 9 GB left of 10 kept is a danger, 15 GB is none', () => {
    const limits = { jobWorkers: 6, freeDiskGb: 10, freeMemoryPercent: 5 }
    expect(barWarning(overview({ disk: { free: 9 * GIB, total: 100 * GIB, where: 'projects' }, limits }))).toEqual({ key: 'settings.remote.now.bar.disk', free: '9.0' })
    expect(barWarning(overview({ disk: { free: 15 * GIB, total: 100 * GIB, where: 'projects' }, limits }))).toBeNull()
  })

  it('a remote that keeps 20% of its memory free warns from there', () => {
    const limits = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 20 }
    expect(barWarning(overview({ memory: { total: 100 * GIB, available: 15 * GIB }, limits }))).toEqual({ key: 'settings.remote.now.bar.memory', free: '15' })
    expect(barWarning(overview({ memory: { total: 100 * GIB, available: 15 * GIB } }))).toBeNull()
  })
})

describe('nowStateOf', () => {
  it('a good answer is ready', () => {
    const o = overview({ rows: [row()] })
    expect(nowStateOf({ status: 200, body: o })).toEqual({ phase: 'ready', overview: o })
  })
  it('an answer this app cannot read has failed, never an empty remote', () => {
    expect(nowStateOf({ status: 200, body: { at: 'yesterday' } })).toMatchObject({ phase: 'failed' })
    // Its Astera is off, which its row says, with what can still be done there
    expect(nowStateOf({ status: 503, body: { code: 'RUNTIME_OFFLINE', error: 'x', reason: 'gateway-closed' } })).toEqual({ phase: 'failed', code: 'RUNTIME_OFFLINE', message: 'x', off: true })
    expect(nowStateOf({ status: 503, body: { code: 'RUNTIME_OFFLINE', error: 'x', reason: 'timeout' } })).toEqual({ phase: 'failed', code: 'RUNTIME_OFFLINE', message: 'x' })
    expect(nowStateOf({ status: 200, body: null })).toMatchObject({ phase: 'failed' })
  })
  it("a remote whose Astera does not have the command is older, and nothing else is", () => {
    expect(nowStateOf({ status: 501, body: { error: 'update it', code: 'RUNTIME_CAPABILITY_MISSING' } })).toEqual({ phase: 'older' })
    expect(nowStateOf({ status: 501, body: { error: 'x', code: 'SOMETHING_ELSE' } })).toMatchObject({ phase: 'failed', code: 'SOMETHING_ELSE' })
  })
  it("a failure carries the body's code and words", () => {
    expect(nowStateOf({ status: 503, body: { error: 'the Runtime does not answer', code: 'RUNTIME_OFFLINE' } })).toEqual({
      phase: 'failed',
      code: 'RUNTIME_OFFLINE',
      message: 'the Runtime does not answer'
    })
    expect(nowStateOf({ status: 500, body: 'boom' })).toEqual({ phase: 'failed', code: '', message: '' })
  })
  it('keeps the tools and the size of the logs with the checks they came with', () => {
    const kept = overview({ checks: [{ id: 'disk', status: 'ok' }], tools: [{ name: 'Git', version: '2' }], logs: { bytes: 5 } })
    const next = overview({ at: 2_000_000 })
    expect(nowStateOf({ status: 200, body: next }, kept)).toEqual({ phase: 'ready', overview: { ...next, checks: kept.checks, tools: kept.tools, logs: kept.logs } })
    // A remote that says them no more, with new checks, has them no more
    const fresh = overview({ checks: [{ id: 'disk', status: 'ok' }] })
    expect(nowStateOf({ status: 200, body: fresh }, kept)).toEqual({ phase: 'ready', overview: fresh })
  })
  it('keeps the checks it had when the new answer brings none, and takes new ones when it does', () => {
    const checks: OverviewCheck[] = [{ id: 'disk', status: 'ok' }]
    const kept = overview({ checks })
    const next = overview({ at: 2_000_000 })
    expect(nowStateOf({ status: 200, body: next }, kept)).toEqual({ phase: 'ready', overview: { ...next, checks } })
    const fresh: OverviewCheck[] = [{ id: 'disk', status: 'warn', code: 'disk.low' }]
    expect(nowStateOf({ status: 200, body: { ...next, checks: fresh } }, kept)).toEqual({ phase: 'ready', overview: { ...next, checks: fresh } })
    expect(nowStateOf({ status: 200, body: next })).toEqual({ phase: 'ready', overview: next })
  })
})

describe('createNowLoop', () => {
  /** A loop over a clock that moves only when the test says so. */
  function rig(o: { paused?: () => boolean } = {}) {
    const sleeps: Array<{ ms: number; wake: () => void }> = []
    const asked: Array<{ rows?: boolean; checks?: boolean }> = []
    const answers: Array<(a: { status: number; body: unknown }) => void> = []
    const states: NowState[] = []
    const waiting: Array<() => void> = []
    const loop = createNowLoop({
      read: (args) => {
        asked.push(args)
        return new Promise((resolve) => answers.push(resolve))
      },
      onState: (s) => states.push(s),
      sleep: (ms) => new Promise<void>((resolve) => sleeps.push({ ms, wake: resolve })),
      paused: o.paused ?? (() => false),
      resumed: () => new Promise<void>((resolve) => waiting.push(resolve)),
      everyMs: 5_000,
      failedEveryMs: 10_000
    })
    /** The window is shown again: whoever waited for that goes on. */
    const resume = async (): Promise<void> => {
      waiting.splice(0).forEach((go) => go())
      await settle()
    }
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    }
    /** Answers the oldest unanswered read. */
    const answer = async (body: unknown = overview(), status = 200): Promise<void> => {
      answers.shift()!({ status, body })
      await settle()
    }
    /** Lets the oldest sleep end. */
    const wake = async (): Promise<void> => {
      sleeps.shift()!.wake()
      await settle()
    }
    return { loop, sleeps, asked, answers, states, answer, wake, settle, resume, waiting }
  }

  it('reads once with rows and checks, then every five seconds with rows alone', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    expect(r.asked).toEqual([{ rows: true, checks: true }])
    expect(r.sleeps).toHaveLength(0)
    await r.answer(overview({ checks: [{ id: 'disk', status: 'ok' }] }))
    expect(r.states).toHaveLength(1)
    expect(r.sleeps.map((s) => s.ms)).toEqual([5_000])
    await r.wake()
    expect(r.asked).toEqual([{ rows: true, checks: true }, { rows: true }])
    await r.answer(overview({ at: 2 }))
    // The checks read at the start are still shown
    expect(r.states[1]).toMatchObject({ phase: 'ready', overview: { at: 2, checks: [{ id: 'disk', status: 'ok' }] } })
    expect(r.sleeps.map((s) => s.ms)).toEqual([5_000])
    r.loop.stop()
  })
  it('the status bar reads without rows, turn after turn', async () => {
    const r = rig()
    r.loop.start({ rows: false, checks: false })
    await r.settle()
    await r.answer()
    await r.wake()
    expect(r.asked).toEqual([{ rows: false, checks: false }, { rows: false }])
    r.loop.stop()
  })
  it('reads nothing while paused, and reads at once when it is not any more', async () => {
    let paused = false
    const r = rig({ paused: () => paused })
    r.loop.start({ rows: true, checks: false })
    await r.settle()
    await r.answer()
    paused = true
    await r.wake()
    // Its turn came while paused: nothing asked. Final review M13: and no timer wakes meanwhile, it waits to be told
    expect(r.asked).toHaveLength(1)
    expect(r.sleeps).toHaveLength(0)
    expect(r.waiting).toHaveLength(1)
    // Told while still hidden (another tab of the window came and went): it waits again
    await r.resume()
    expect(r.asked).toHaveLength(1)
    expect(r.sleeps).toHaveLength(0)
    paused = false
    await r.resume()
    // Not another five seconds first
    expect(r.asked).toHaveLength(2)
    r.loop.stop()
  })
  // Final review M1: a Runtime that does not answer is asked half as often, at the pace a link that is down is pinged
  it('after a read that failed the next one comes in ten seconds, and in five again once one answers', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    await r.answer({ error: 'no answer', code: 'RUNTIME_OFFLINE' }, 503)
    expect(r.states.at(-1)).toMatchObject({ phase: 'failed', code: 'RUNTIME_OFFLINE' })
    expect(r.sleeps.map((s) => s.ms)).toEqual([10_000])
    await r.wake()
    await r.answer({ error: 'no answer', code: 'RUNTIME_OFFLINE' }, 503)
    expect(r.sleeps.map((s) => s.ms)).toEqual([10_000])
    await r.wake()
    await r.answer()
    expect(r.sleeps.map((s) => s.ms)).toEqual([5_000])
    r.loop.stop()
  })
  it('an older Runtime, which answered, keeps the five seconds', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    await r.answer({ error: 'unknown command', code: 'RUNTIME_CAPABILITY_MISSING' }, 501)
    expect(r.states.at(-1)).toEqual({ phase: 'older' })
    expect(r.sleeps.map((s) => s.ms)).toEqual([5_000])
    r.loop.stop()
  })
  it('a start while paused waits too', async () => {
    let paused = true
    const r = rig({ paused: () => paused })
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    expect(r.asked).toHaveLength(0)
    paused = false
    await r.resume()
    expect(r.asked).toEqual([{ rows: true, checks: true }])
    r.loop.stop()
  })
  it('stop ends it: a late answer is not reported and nothing is read again', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    r.loop.stop()
    await r.answer()
    expect(r.states).toHaveLength(0)
    expect(r.sleeps).toHaveLength(0)
    expect(r.asked).toHaveLength(1)
  })
  it('again reads now, and one timer goes on after it, not two', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    await r.answer()
    expect(r.sleeps).toHaveLength(1)
    const done = r.loop.again({ rows: true, checks: true })
    await r.settle()
    expect(r.asked).toHaveLength(2)
    expect(r.asked[1]).toEqual({ rows: true, checks: true })
    await r.answer(overview({ at: 7 }))
    await done
    expect(r.states).toHaveLength(2)
    // The sleep from before `again` wakes and reads nothing; the one after it is the timer now
    expect(r.sleeps).toHaveLength(2)
    await r.wake()
    expect(r.asked).toHaveLength(2)
    expect(r.sleeps).toHaveLength(1)
    await r.wake()
    expect(r.asked).toHaveLength(3)
    expect(r.asked[2]).toEqual({ rows: true })
    r.loop.stop()
  })
  it('an answer older than the one already shown is dropped', async () => {
    const r = rig()
    r.loop.start({ rows: true, checks: true })
    await r.settle()
    const done = r.loop.again({ rows: true, checks: true })
    await r.settle()
    expect(r.answers).toHaveLength(2)
    // The second read answers first
    r.answers.pop()!({ status: 200, body: overview({ at: 22 }) })
    await done
    await r.answer(overview({ at: 11 }))
    expect(r.states.map((s) => (s.phase === 'ready' ? s.overview.at : s.phase))).toEqual([22])
    r.loop.stop()
  })
  it('a read that throws is a failure, and the loop goes on', async () => {
    const sleeps: Array<() => void> = []
    const states: NowState[] = []
    let n = 0
    const loop = createNowLoop({
      read: async () => {
        n++
        throw new Error('ipc gone')
      },
      onState: (s) => states.push(s),
      sleep: () => new Promise<void>((resolve) => sleeps.push(resolve)),
      paused: () => false,
      resumed: () => new Promise<void>(() => {}),
      everyMs: 5_000,
      failedEveryMs: 10_000
    })
    loop.start({ rows: true, checks: true })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(states).toEqual([{ phase: 'failed', code: '', message: 'ipc gone' }])
    sleeps.shift()!()
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(n).toBe(2)
    loop.stop()
  })
})

// §7.12: the status bar's own read, once a minute while a remote project is the root
describe('watchBarWarning', () => {
  const answer = (over: Partial<RuntimeOverview> = {}): { status: number; body: unknown } => ({ status: 200, body: overview(over) })
  const setup = (first: { status: number; body: unknown } | Error = answer()) => {
    vi.useFakeTimers()
    const state = { hidden: false, next: first as { status: number; body: unknown } | Error }
    const read = vi.fn(async () => {
      if (state.next instanceof Error) throw state.next
      return state.next
    })
    const seen: unknown[] = []
    const stop = watchBarWarning({ read, onWarning: (w) => void seen.push(w), hidden: () => state.hidden, everyMs: BAR_POLL_MS })
    return { state, read, seen, stop }
  }
  const flush = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0)
  }

  it('reads at once and then once a minute, saying what it found each time', async () => {
    const { state, read, seen, stop } = setup(answer({ disk: { free: 3 * GIB, total: 100 * GIB, where: 'projects' } }))
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([{ key: 'settings.remote.now.bar.disk', free: '3.0' }])
    state.next = answer()
    await vi.advanceTimersByTimeAsync(BAR_POLL_MS - 1)
    expect(read).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2)
    expect(seen).toEqual([{ key: 'settings.remote.now.bar.disk', free: '3.0' }, null])
    stop()
    vi.useRealTimers()
  })

  it('does not read while the window is hidden', async () => {
    const { state, read, stop } = setup()
    state.hidden = true
    await flush()
    await vi.advanceTimersByTimeAsync(3 * BAR_POLL_MS)
    expect(read).toHaveBeenCalledTimes(1)
    state.hidden = false
    await vi.advanceTimersByTimeAsync(BAR_POLL_MS)
    expect(read).toHaveBeenCalledTimes(2)
    stop()
    vi.useRealTimers()
  })

  it('a read that fails or throws leaves what was said standing', async () => {
    const { state, seen, stop } = setup(answer({ memory: { total: 16 * GIB, available: 0.4 * GIB } }))
    await flush()
    expect(seen).toEqual([{ key: 'settings.remote.now.bar.memory', free: '0.4' }])
    state.next = { status: 504, body: { code: 'REMOTE_TIMEOUT', error: 'slow' } }
    await vi.advanceTimersByTimeAsync(BAR_POLL_MS)
    state.next = new Error('main is gone')
    await vi.advanceTimersByTimeAsync(BAR_POLL_MS)
    expect(seen).toHaveLength(1)
    stop()
    vi.useRealTimers()
  })

  it('a remote too old to say has no warning', async () => {
    const { seen, stop } = setup({ status: 501, body: { code: 'RUNTIME_CAPABILITY_MISSING' } })
    await flush()
    expect(seen).toEqual([null])
    stop()
    vi.useRealTimers()
  })

  it('asks for neither rows nor checks', async () => {
    const { read, stop } = setup()
    await flush()
    expect(read).toHaveBeenCalledWith()
    stop()
    vi.useRealTimers()
  })

  it('once stopped it reads no more, and an answer on its way is dropped', async () => {
    vi.useFakeTimers()
    let give = (_: { status: number; body: unknown }): void => {}
    const read = vi.fn(() => new Promise<{ status: number; body: unknown }>((resolve) => (give = resolve)))
    const seen: unknown[] = []
    const stop = watchBarWarning({ read, onWarning: (w) => void seen.push(w), hidden: () => false, everyMs: BAR_POLL_MS })
    await vi.advanceTimersByTimeAsync(0)
    stop()
    give(answer({ disk: { free: 1 * GIB, total: 100 * GIB, where: 'projects' } }))
    await vi.advanceTimersByTimeAsync(5 * BAR_POLL_MS)
    expect(read).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([])
    vi.useRealTimers()
  })
})

// Final review M7: the small window stayed "open" for its Runtime while another root was in front, and came back by
// itself, at the old place and reading again, when that Runtime was the root once more
describe('the small window and the root in front', () => {
  const open = { runtimeId: 'rt_a', anchor: { left: 1 } }
  it('stays while its Runtime is the root', () => {
    expect(nowWindowFor(open, 'rt_a')).toBe(open)
  })
  it('is closed when another Runtime, or this computer, is the root', () => {
    expect(nowWindowFor(open, 'rt_b')).toBeNull()
    expect(nowWindowFor(open, null)).toBeNull()
  })
  it('a closed one stays closed', () => {
    expect(nowWindowFor(null, 'rt_a')).toBeNull()
  })
})

describe('limitUnit', () => {
  it('is what the value text leaves once the number is taken out, in every language', async () => {
    const { ko } = await import('../../../core/i18n/messages/ko')
    const { en } = await import('../../../core/i18n/messages/en')
    const { ja } = await import('../../../core/i18n/messages/ja')
    const { es } = await import('../../../core/i18n/messages/es')
    for (const messages of [ko, en, ja, es] as Array<Record<string, string | undefined>>) {
      const say = (key: string, p?: Record<string, string | number>): string =>
        String(messages[key] ?? '').replace(/\{(\w+)\}/g, (_, name: string) => String(p?.[name] ?? ''))
      expect(limitUnit('freeDiskGb', say)).toBe('GB')
      expect(limitUnit('freeMemoryPercent', say)).toBe('%')
      expect(limitUnit('jobWorkers', say)).toBeNull()
    }
  })
})

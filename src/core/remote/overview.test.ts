import { describe, expect, it } from 'vitest'
import { GIB, OVERVIEW_CAPABILITY, OVERVIEW_READS, OVERVIEW_ROWS_MAX, cpuLevel, diskLevel, endable, memoryLevel, parseNetworkChecks, parseOverview, type OverviewRow, type RuntimeOverview } from './overview'
import { LIMIT_DEFAULTS, type RuntimeLimits } from './limits'
import { gbFigure, gbTenths } from './overview'

const row = (over: Partial<OverviewRow> = {}): OverviewRow => ({ kind: 'session', id: 's1', name: 'a session', by: 'you', startedAt: 1_000, cpu: 12, memory: 2048, stop: 'sessions-stop', ...over })

const full = (): RuntimeOverview => ({
  at: 1_800_000_000_000,
  startedAt: '2026-12-25T01:00:00.000Z',
  platform: 'linux',
  cpu: { percent: 42, cores: 16 },
  memory: { total: 32 * GIB, available: 20 * GIB },
  disk: { free: 56 * GIB, total: 512 * GIB, where: 'projects' },
  jobContinuity: true,
  appAttached: false,
  counts: { jobs: 1, sessions: 2, held: 1, runs: 1, terminals: 1 },
  rowUsage: true,
  rows: [
    row({ kind: 'job', id: 'r1', name: 'a job', stop: 'runs-stop' }),
    row(),
    row({ id: 's2', stop: null, held: 'app', by: 'runtime' }),
    row({ kind: 'run', id: 'c1', name: 'dev', by: 'other', stop: 'consoles-stop' }),
    row({ kind: 'terminal', id: 't1', name: 'bash', by: null, startedAt: null, cpu: null, memory: null, stop: 'terminals-close' })
  ],
  more: 0,
  own: { memory: 300 * 1024 * 1024 },
  checks: [
    { id: 'disk', status: 'ok' },
    { id: 'agents', status: 'warn', code: 'agents.absent', params: { tools: 'codex' } }
  ],
  tools: [
    { name: 'Git', version: '2.43.0' },
    { name: 'Chromium', version: null }
  ],
  logs: { bytes: 18_000_000 }
})

describe('the overview thresholds', () => {
  it('names the capability and the row cap', () => {
    expect(OVERVIEW_CAPABILITY).toBe('remote.overview')
    expect(OVERVIEW_ROWS_MAX).toBe(200)
  })

  it('disk free below 5 GiB is danger and below 20 GiB is a warning', () => {
    expect(diskLevel(5 * GIB - 1)).toBe('danger')
    expect(diskLevel(5 * GIB)).toBe('warn')
    expect(diskLevel(20 * GIB - 1)).toBe('warn')
    expect(diskLevel(20 * GIB)).toBe('ok')
  })

  it('memory used from 85 % is a warning and from 95 % is danger', () => {
    expect(memoryLevel({ total: 1000, available: 151 })).toBe('ok')
    expect(memoryLevel({ total: 1000, available: 150 })).toBe('warn')
    expect(memoryLevel({ total: 1000, available: 51 })).toBe('warn')
    expect(memoryLevel({ total: 1000, available: 50 })).toBe('danger')
  })

  it('a machine that reports no memory is not in danger', () => {
    expect(memoryLevel({ total: 0, available: 0 })).toBe('ok')
  })

  it('CPU from 85 % is a warning and from 95 % is danger, and an unmeasured CPU is neither', () => {
    expect(cpuLevel(null)).toBe('ok')
    expect(cpuLevel(84)).toBe('ok')
    expect(cpuLevel(85)).toBe('warn')
    expect(cpuLevel(95)).toBe('danger')
  })
})

// Remote short resources design §5.4: with a Runtime's limits in hand, danger is exactly where it holds work back
describe('the thresholds of a Runtime that sent its limits', () => {
  const limits = (over: Partial<RuntimeLimits>): RuntimeLimits => ({ ...LIMIT_DEFAULTS, ...over })

  it('the disk is in danger below what the Runtime keeps free, and the warning stays at 20 GiB', () => {
    const keep10 = limits({ freeDiskGb: 10 })
    expect(diskLevel(10 * GIB - 1, keep10)).toBe('danger')
    expect(diskLevel(10 * GIB, keep10)).toBe('warn')
    expect(diskLevel(15 * GIB, keep10)).toBe('warn')
    expect(diskLevel(25 * GIB, keep10)).toBe('ok')
  })
  it('a Runtime that keeps more than 20 GiB free has no warning band: short of it is danger, past it is fine', () => {
    const keep30 = limits({ freeDiskGb: 30 })
    expect(diskLevel(25 * GIB, keep30)).toBe('danger')
    expect(diskLevel(31 * GIB, keep30)).toBe('ok')
  })
  it('a Runtime that never waits for the disk shows it as before', () => {
    const off = limits({ freeDiskGb: 0 })
    expect(diskLevel(4 * GIB, off)).toBe('danger')
    expect(diskLevel(6 * GIB, off)).toBe('warn')
  })
  it('the default limits put the disk where it always was', () => {
    for (const free of [1, 5 * GIB - 1, 5 * GIB, 20 * GIB - 1, 20 * GIB]) expect(diskLevel(free, LIMIT_DEFAULTS)).toBe(diskLevel(free))
  })
  it('memory is in danger when a smaller share is available than the Runtime keeps', () => {
    const keep20 = limits({ freeMemoryPercent: 20 })
    expect(memoryLevel({ total: 1000, available: 199 }, keep20)).toBe('danger')
    expect(memoryLevel({ total: 1000, available: 200 }, keep20)).toBe('ok')
    const keep10 = limits({ freeMemoryPercent: 10 })
    expect(memoryLevel({ total: 1000, available: 120 }, keep10)).toBe('warn')
    expect(memoryLevel({ total: 1000, available: 99 }, keep10)).toBe('danger')
  })
  it('a Runtime that never waits for memory shows it as before', () => {
    const off = limits({ freeMemoryPercent: 0 })
    expect(memoryLevel({ total: 1000, available: 40 }, off)).toBe('danger')
    expect(memoryLevel({ total: 1000, available: 120 }, off)).toBe('warn')
  })
  it('a machine that reports no memory is not in danger whatever the limits', () => {
    expect(memoryLevel({ total: 0, available: 0 }, LIMIT_DEFAULTS)).toBe('ok')
  })
})

describe('what a wide action ends', () => {
  it('leaves a chat the remote app holds and takes every other row, a terminal of another owner included', () => {
    expect(endable(row({ stop: null, held: 'app' }))).toBe(false)
    expect(endable(row())).toBe(true)
    expect(endable(row({ kind: 'terminal', stop: null }))).toBe(true)
    expect(endable(row({ kind: 'job', stop: 'runs-stop' }))).toBe(true)
  })
})

describe('reading an overview another computer sent', () => {
  it('gives a full answer back as it was', () => {
    expect(parseOverview(full())).toEqual(full())
  })

  it('gives the light answer back without rows, own or checks', () => {
    const { rows: _rows, more: _more, own: _own, checks: _checks, ...light } = full()
    const read = parseOverview(light)
    expect(read).toEqual(light)
    expect(read && 'rows' in read).toBe(false)
  })

  it('keeps a terminal count that was not told as null', () => {
    const o = full()
    const read = parseOverview({ ...o, counts: { ...o.counts, terminals: null } })
    expect(read?.counts.terminals).toBeNull()
  })

  it('keeps an unmeasured CPU and a disk that could not be read as null', () => {
    const read = parseOverview({ ...full(), cpu: { percent: null, cores: 8 }, disk: null })
    expect(read?.cpu).toEqual({ percent: null, cores: 8 })
    expect(read?.disk).toBeNull()
  })

  it('drops keys it does not know, in the answer and in a row', () => {
    const o = full()
    const read = parseOverview({ ...o, secret: 'x', rows: [{ ...row(), cwd: '/home/u', clientId: 'c9' }] })
    expect(read).not.toBeNull()
    expect(JSON.stringify(read)).not.toContain('secret')
    expect(JSON.stringify(read)).not.toContain('/home/u')
    expect(JSON.stringify(read)).not.toContain('c9')
  })

  it('keeps only string and number params of a check', () => {
    const read = parseOverview({ ...full(), checks: [{ id: 'disk', status: 'fail', code: 'disk.critical', params: { free: 3, odd: { a: 1 } } }] })
    expect(read?.checks).toEqual([{ id: 'disk', status: 'fail', code: 'disk.critical', params: { free: 3 } }])
  })

  it.each([
    ['nothing', null],
    ['a string', 'overview'],
    ['no cpu', (() => { const { cpu: _cpu, ...rest } = full(); return rest })()],
    ['a count that is a string', { ...full(), counts: { ...full().counts, jobs: '1' } }],
    ['no held count', { ...full(), counts: { jobs: 1, sessions: 2, runs: 1, terminals: 1 } }],
    ['a row of an unknown kind', { ...full(), rows: [{ ...row(), kind: 'daemon' }] }],
    ['a row with an unknown stop', { ...full(), rows: [{ ...row(), stop: 'rm-rf' }] }],
    ['a row with an unknown by', { ...full(), rows: [{ ...row(), by: 'studio-mac' }] }],
    ['a check of an unknown id', { ...full(), checks: [{ id: 'desk', status: 'ok' }] }],
    ['a check of an unknown status', { ...full(), checks: [{ id: 'disk', status: 'great' }] }],
    ['a disk in an unknown place', { ...full(), disk: { free: 1, total: 2, where: 'tmp' } }],
    ['a negative memory', { ...full(), memory: { total: -1, available: 0 } }],
    ['a time that is not a number', { ...full(), at: 'now' }]
  ])('refuses %s', (_name, body) => {
    expect(parseOverview(body)).toBeNull()
  })
})

describe('gbFigure: free space as a person reads it', () => {
  it('is whole from 10 GiB and has one decimal below, never rounded up past what is there', () => {
    expect(gbFigure(56.4 * GIB)).toBe(56)
    expect(gbFigure(19.99 * GIB)).toBe(19)
    expect(gbFigure(10 * GIB)).toBe(10)
    expect(gbFigure(7.44 * GIB)).toBe(7.4)
    expect(gbFigure(5 * GIB - 1)).toBe(4.9)
    expect(gbFigure(0)).toBe(0)
  })
})

// Remote short resources design §5.3, §5.10
describe('an overview that says what the Runtime holds back', () => {
  it('reads two for the checks it knows', () => {
    expect(OVERVIEW_READS).toBeGreaterThanOrEqual(2)
  })
  it('keeps the limits and what waits, with each reason', () => {
    const limits = { jobWorkers: 4, freeDiskGb: 10, freeMemoryPercent: 0 }
    for (const hold of [
      { why: 'disk', free: 3 * GIB, keep: 10 * GIB },
      { why: 'memory', total: 16 * GIB, available: 1, keepPercent: 5 },
      { why: 'limit', limit: 4, open: 4 }
    ] as const) {
      const read = parseOverview({ ...full(), limits, waiting: { n: 3, hold } })
      expect(read?.limits).toEqual(limits)
      expect(read?.waiting).toEqual({ n: 3, hold })
    }
    expect(parseOverview({ ...full(), limits, waiting: { n: 0, hold: null } })?.waiting).toEqual({ n: 0, hold: null })
  })
  it('an overview with neither reads as before', () => {
    const read = parseOverview(full())
    expect(read && 'limits' in read).toBe(false)
    expect(read && 'waiting' in read).toBe(false)
  })
  it('limits that are not whole numbers are not an overview', () => {
    expect(parseOverview({ ...full(), limits: { jobWorkers: 'x', freeDiskGb: 5, freeMemoryPercent: 5 } })).toBeNull()
    expect(parseOverview({ ...full(), limits: { jobWorkers: 4, freeDiskGb: 5 } })).toBeNull()
    expect(parseOverview({ ...full(), limits: { jobWorkers: 4.5, freeDiskGb: 5, freeMemoryPercent: 5 } })).toBeNull()
  })
  // A later Runtime may allow more than this version's ranges: the window shows what the Runtime said
  it('limits past the ranges this version edits within are kept as sent', () => {
    expect(parseOverview({ ...full(), limits: { jobWorkers: 64, freeDiskGb: 5, freeMemoryPercent: 5 } })?.limits?.jobWorkers).toBe(64)
  })
  it('a waiting count that is not a count is not an overview', () => {
    expect(parseOverview({ ...full(), waiting: { n: -1, hold: null } })).toBeNull()
    expect(parseOverview({ ...full(), waiting: { n: 1.5, hold: null } })).toBeNull()
    expect(parseOverview({ ...full(), waiting: 3 })).toBeNull()
  })
  // A reason a later Runtime adds must not cost the window the whole overview
  it('a reason this version has no words for reads as no reason, and the count stands', () => {
    expect(parseOverview({ ...full(), waiting: { n: 2, hold: { why: 'network' } } })?.waiting).toEqual({ n: 2, hold: null })
  })
  it('reads the two checks a Runtime sends to an asker that reads them', () => {
    const checks = [
      { id: 'memory', status: 'fail', code: 'memory.holding', params: { used: 15.4, total: 16 } },
      { id: 'worktrees', status: 'warn', code: 'worktrees.leftover', params: { n: 2, paths: '/a\n/b' } }
    ]
    expect(parseOverview({ ...full(), checks })?.checks).toEqual(checks)
  })
})

// Memory that runs short is a matter of a few hundred MB on a small machine: the figure beside "new work waits"
// keeps one decimal at every size, where the cards round a large figure to whole GB
describe('a figure to one decimal', () => {
  it('cuts to a tenth of a GB at every size, never rounding up', () => {
    expect(gbTenths(15.46 * GIB)).toBe(15.4)
    expect(gbTenths(0.99 * GIB)).toBe(0.9)
    expect(gbTenths(16 * GIB)).toBe(16)
    expect(gbTenths(-5)).toBe(0)
  })
})

describe('a newer version installed on the Runtime (remote update design §5.10)', () => {
  const update = {
    installed: '1.6.0', running: '1.5.12', waiting: true,
    working: [{ kind: 'job', name: 'Subtitles' }, { kind: 'run', name: 'dev' }], counts: { job: 1, session: 0, run: 1 }, more: 0,
    ends: { sessions: 2, terminals: 1, coordinated: 0 }
  }

  it('is read whole, with only the fields this version knows', () => {
    expect(parseOverview({ ...full(), update: { ...update, later: 1, ends: { ...update.ends, later: 1 } } })?.update).toEqual(update)
    expect(parseOverview({ ...full(), update: { ...update, ends: { ...update.ends, terminals: null } } })?.update?.ends.terminals).toBeNull()
  })

  it('is absent from a Runtime that says nothing of it', () => {
    const read = parseOverview(full())
    expect(read !== null && 'update' in read).toBe(false)
  })

  it('something at work of a kind this version does not know is left out of the names, never the overview', () => {
    const read = parseOverview({ ...full(), update: { ...update, working: [...update.working, { kind: 'upload', name: 'x' }] } })
    expect(read?.update?.working).toEqual(update.working)
  })

  it('one that is malformed is not an overview', () => {
    for (const bad of [
      { ...update, installed: 7 }, { ...update, waiting: 'yes' }, { ...update, working: 'dev' }, { ...update, working: [{ kind: 'run' }] },
      { ...update, more: -1 }, { ...update, ends: {} }, { ...update, counts: { job: 1 } }, 'soon'
    ])
      expect(parseOverview({ ...full(), update: bad })).toBeNull()
  })
})

// Remote logs and diagnosis design §5.9
describe('tools, logs and the internet', () => {
  it('a tool or a size of another kind makes the whole null, as any known field does', () => {
    for (const bad of [{ tools: {} }, { tools: [{ name: 'Git' }] }, { tools: [{ name: 1, version: null }] }, { logs: { bytes: '1' } }, { logs: 3 }]) expect(parseOverview({ ...full(), ...bad })).toBeNull()
  })
  it('reads the new checks by their ids', () => {
    expect(OVERVIEW_READS).toBe(3)
    const checks = (['network', 'login', 'port'] as const).map((id) => ({ id, status: 'ok' as const }))
    expect(parseOverview({ ...full(), checks })?.checks).toEqual(checks)
  })
  it('the internet answer is the network checks alone', () => {
    const down = { id: 'network', status: 'fail', code: 'network.agent', params: { host: 'api.anthropic.com', agent: 'Claude' } }
    expect(parseNetworkChecks({ checks: [down, { ...down, status: 'warn' }], z: 1 })).toEqual([down, { ...down, status: 'warn' }])
    for (const bad of [null, {}, { checks: [{ id: 'disk', status: 'ok' }] }, { checks: [{ id: 'network' }] }]) expect(parseNetworkChecks(bad)).toBeNull()
  })
})

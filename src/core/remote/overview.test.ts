import { describe, expect, it } from 'vitest'
import { GIB, OVERVIEW_CAPABILITY, OVERVIEW_ROWS_MAX, cpuLevel, diskLevel, endable, memoryLevel, parseOverview, type OverviewRow, type RuntimeOverview } from './overview'
import { gbFigure } from './overview'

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
  ]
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

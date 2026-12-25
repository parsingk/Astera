import { describe, expect, it } from 'vitest'
import { SAMPLE_GAP_MS, SAMPLE_REUSE_MS, SAMPLE_STALE_MS, cpuPercentBetween, cpuTimesOf, createOverviewSampler, parseMeminfo, tightestDisk } from './machine'
import type { ProcSample, ProcessReader } from './processes'

const core = (user: number, idle: number, sys = 0, nice = 0, irq = 0) => ({ times: { user, nice, sys, idle, irq } })
const p = (pid: number, ppid: number, cpuMs = 0, rssBytes = 0): ProcSample => ({ pid, ppid, cpuMs, rssBytes })

describe('the machine CPU', () => {
  it('sums the cores', () => {
    expect(cpuTimesOf([core(10, 90, 5, 1, 2), core(20, 80)])).toEqual({ idle: 170, total: 208 })
  })

  it('is the share of the time between two readings that was not idle', () => {
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 150, total: 400 })).toBe(75)
  })

  it('is not measured when no time passed between the readings', () => {
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull()
  })

  it('stays between 0 and 100', () => {
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 90, total: 210 })).toBe(100)
    expect(cpuPercentBetween({ idle: 100, total: 200 }, { idle: 300, total: 300 })).toBe(0)
  })
})

describe('/proc/meminfo', () => {
  it('gives the total and what is available, in bytes', () => {
    expect(parseMeminfo('MemTotal:       16384000 kB\nMemFree:              1 kB\nMemAvailable:    4096000 kB\nBuffers: 5 kB\n')).toEqual({ total: 16_384_000 * 1024, available: 4_096_000 * 1024 })
  })

  it('is nothing without the available line', () => {
    expect(parseMeminfo('MemTotal: 16384000 kB\nMemFree: 1 kB\n')).toBeNull()
  })
})

describe('the tightest disk', () => {
  const rig = (devs: Record<string, number | null>, disks: Record<number, { free: number; total: number } | null>) => {
    const asked: string[] = []
    return {
      asked,
      dev: async (path: string) => devs[path] ?? null,
      statfs: async (path: string) => {
        asked.push(path)
        const dev = devs[path]
        return dev === null || dev === undefined ? null : disks[dev]
      }
    }
  }

  it('is the disk with the fewest free bytes, said to hold projects when a project is on it', async () => {
    const r = rig({ '/home/u/.astera': 1, '/work/a': 2, '/work/b': 2 }, { 1: { free: 900, total: 1000 }, 2: { free: 50, total: 500 } })
    expect(await tightestDisk({ profileDir: '/home/u/.astera', projectRoots: ['/work/a', '/work/b'], dev: r.dev, statfs: r.statfs })).toEqual({ free: 50, total: 500, where: 'projects' })
  })

  it('is said to be where Astera writes when no project is on it', async () => {
    const r = rig({ '/home/u/.astera': 1, '/work/a': 2 }, { 1: { free: 10, total: 1000 }, 2: { free: 50, total: 500 } })
    expect(await tightestDisk({ profileDir: '/home/u/.astera', projectRoots: ['/work/a'], dev: r.dev, statfs: r.statfs })).toEqual({ free: 10, total: 1000, where: 'astera' })
  })

  it('holds projects when the profile and a project share it', async () => {
    const r = rig({ '/home/u/.astera': 1, '/home/u/code': 1 }, { 1: { free: 10, total: 1000 } })
    expect(await tightestDisk({ profileDir: '/home/u/.astera', projectRoots: ['/home/u/code'], dev: r.dev, statfs: r.statfs })).toEqual({ free: 10, total: 1000, where: 'projects' })
  })

  it('asks a disk once however many folders are on it', async () => {
    const r = rig({ '/p': 1, '/a': 2, '/b': 2, '/c': 2 }, { 1: { free: 9, total: 10 }, 2: { free: 5, total: 10 } })
    await tightestDisk({ profileDir: '/p', projectRoots: ['/a', '/b', '/c'], dev: r.dev, statfs: r.statfs })
    expect(r.asked).toHaveLength(2)
  })

  it('skips a folder that is gone and a disk that cannot be read', async () => {
    const r = rig({ '/p': 1, '/gone': null, '/odd': 3 }, { 1: { free: 9, total: 10 }, 3: null })
    expect(await tightestDisk({ profileDir: '/p', projectRoots: ['/gone', '/odd'], dev: r.dev, statfs: r.statfs })).toEqual({ free: 9, total: 10, where: 'astera' })
  })

  it('is nothing when nothing could be read', async () => {
    const r = rig({ '/p': null }, {})
    expect(await tightestDisk({ profileDir: '/p', projectRoots: [], dev: r.dev, statfs: r.statfs })).toBeNull()
  })
})

describe('the sampler', () => {
  const rig = (o: { tables?: Array<ProcSample[] | null>; reader?: null } = {}) => {
    let clock = 1_000_000
    const sleeps: number[] = []
    let cpuReads = 0
    let reads = 0
    // Each CPU reading is 1000 ms of one core further on, 40 % of it busy.
    const cpus = () => {
      cpuReads += 1
      return [core(400 * cpuReads, 600 * cpuReads)]
    }
    const tables = o.tables ?? []
    const reader: ProcessReader | null =
      o.reader === null
        ? null
        : {
            read: async () => {
              const t = tables[Math.min(reads, tables.length - 1)]
              reads += 1
              return t
            }
          }
    const sampler = createOverviewSampler({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      cpus,
      memory: async () => ({ total: 100, available: 40 }),
      disk: async () => ({ free: 5, total: 10, where: 'projects' as const }),
      reader
    })
    return { sampler, sleeps, advance: (ms: number) => { clock += ms }, cpuReads: () => cpuReads, reads: () => reads, at: () => clock }
  }

  it('says its three times', () => {
    expect([SAMPLE_REUSE_MS, SAMPLE_STALE_MS, SAMPLE_GAP_MS]).toEqual([2_000, 60_000, 500])
  })

  it('the first machine reading takes two CPU readings half a second apart', async () => {
    const r = rig()
    const m = await r.sampler.machine()
    expect(r.sleeps).toEqual([500])
    expect(r.cpuReads()).toBe(2)
    expect(m).toEqual({ at: r.at(), cpu: { percent: 40, cores: 1 }, memory: { total: 100, available: 40 }, disk: { free: 5, total: 10, where: 'projects' } })
  })

  it('a second machine reading within two seconds is the first one, and reads nothing', async () => {
    const r = rig()
    const first = await r.sampler.machine()
    r.advance(1_000)
    expect(await r.sampler.machine()).toBe(first)
    expect(r.cpuReads()).toBe(2)
  })

  it('a machine reading five seconds later measures against the earlier one and does not wait', async () => {
    const r = rig()
    await r.sampler.machine()
    r.advance(5_000)
    const m = await r.sampler.machine()
    expect(r.sleeps).toEqual([500])
    expect(r.cpuReads()).toBe(3)
    expect(m.cpu.percent).toBe(40)
  })

  it('a machine reading a minute after the last starts over with two readings', async () => {
    const r = rig()
    await r.sampler.machine()
    r.advance(61_000)
    await r.sampler.machine()
    expect(r.sleeps).toEqual([500, 500])
    expect(r.cpuReads()).toBe(4)
  })

  it('ten machine readings asked at once share one', async () => {
    const r = rig()
    const all = await Promise.all(Array.from({ length: 10 }, () => r.sampler.machine()))
    expect(new Set(all).size).toBe(1)
    expect(r.cpuReads()).toBe(2)
  })

  it('has no tree figures where there is no reader', async () => {
    const r = rig({ reader: null })
    expect(await r.sampler.trees(new Map([['a', [10]]]))).toBeNull()
  })

  it('the first tree reading reads the table twice half a second apart and answers both figures', async () => {
    const r = rig({ tables: [[p(10, 1, 1000, 100), p(11, 10, 0, 20)], [p(10, 1, 1250, 110), p(11, 10, 250, 30)]] })
    const figures = await r.sampler.trees(new Map([['a', [10]]]))
    expect(r.reads()).toBe(2)
    expect(r.sleeps).toEqual([500])
    // 500 ms of processor time in 500 ms of clock: one whole core.
    expect(figures?.get('a')).toEqual({ cpu: 100, memory: 140 })
  })

  it('a tree whose processes are all new since the earlier table counts their whole time over the gap', async () => {
    const r = rig({ tables: [[p(1, 0, 5, 1)], [p(1, 0, 5, 1), p(30, 1, 100, 7)]] })
    const figures = await r.sampler.trees(new Map([['new', [30]]]))
    expect(figures?.get('new')).toEqual({ cpu: 20, memory: 7 })
  })

  it('a root that is not running has no figures', async () => {
    const r = rig({ tables: [[p(1, 0, 5, 1)]] })
    const figures = await r.sampler.trees(new Map([['gone', [77]], ['none', []]]))
    expect(figures?.get('gone')).toEqual({ cpu: null, memory: null })
    expect(figures?.get('none')).toEqual({ cpu: null, memory: null })
  })

  it('two tree readings within two seconds read the table once', async () => {
    const r = rig({ tables: [[p(10, 1, 1000, 100)], [p(10, 1, 1100, 100)]] })
    await r.sampler.trees(new Map([['a', [10]]]))
    r.advance(1_000)
    const again = await r.sampler.trees(new Map([['a', [10]]]))
    expect(r.reads()).toBe(2)
    expect(again?.get('a')).toEqual({ cpu: 20, memory: 100 })
  })

  it('a tree reading five seconds later reads once and measures against the earlier table', async () => {
    const r = rig({ tables: [[p(10, 1, 1000, 100)], [p(10, 1, 1100, 100)], [p(10, 1, 6100, 100)]] })
    await r.sampler.trees(new Map([['a', [10]]]))
    r.advance(5_000)
    const later = await r.sampler.trees(new Map([['a', [10]]]))
    expect(r.reads()).toBe(3)
    expect(r.sleeps).toEqual([500])
    expect(later?.get('a')).toEqual({ cpu: 100, memory: 100 })
  })

  it('at most one table read in 2 s: ten tree readings asked at once share one pair', async () => {
    const r = rig({ tables: [[p(10, 1, 1000, 100)], [p(10, 1, 1100, 100)]] })
    await Promise.all(Array.from({ length: 10 }, () => r.sampler.trees(new Map([['a', [10]]]))))
    expect(r.reads()).toBe(2)
  })

  it('has no tree figures when the table cannot be read, and tries again the next time', async () => {
    const r = rig({ tables: [null, [p(10, 1, 1000, 100)], [p(10, 1, 1100, 100)]] })
    expect(await r.sampler.trees(new Map([['a', [10]]]))).toBeNull()
    r.advance(3_000)
    expect((await r.sampler.trees(new Map([['a', [10]]])))?.get('a')).toEqual({ cpu: 20, memory: 100 })
  })
})

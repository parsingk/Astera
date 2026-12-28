import { describe, expect, it } from 'vitest'
import {
  DISK_READ_BOUND_MS,
  DISK_READS_WAITING,
  SAMPLE_GAP_MS,
  SAMPLE_REUSE_MS,
  SAMPLE_STALE_MS,
  cpuPercentBetween,
  cpuTimesOf,
  createDiskReader,
  createOverviewSampler,
  memoryOf,
  parseMeminfo,
  parseVmStat,
  tightestDisk
} from './machine'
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

// Remote short resources design §5.11: what a Mac can give back counts as available, as MemAvailable does on Linux
describe('vm_stat', () => {
  // As an Apple silicon Mac prints it (16 KiB pages)
  const SAMPLE = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                3585.',
    'Pages active:                            177520.',
    'Pages inactive:                          175113.',
    'Pages speculative:                         1016.',
    'Pages throttled:                              0.',
    'Pages wired down:                        136287.',
    'Pages purgeable:                           2514.',
    '"Translation faults":                 763841893.',
    'Pages copy-on-write:                   23340873.',
    'File-backed pages:                       116420.',
    'Anonymous pages:                         237229.',
    'Pages stored in compressor:              880573.',
    'Pages occupied by compressor:            503987.',
    'Pageins:                               27590523.',
    ''
  ].join('\n')

  it('gives what is free, speculative and inactive, in bytes of the page size the header names', () => {
    expect(parseVmStat(SAMPLE)).toEqual({ available: (3585 + 1016 + 175113) * 16384 })
    expect(parseVmStat(SAMPLE)?.available).toBe(2_944_434_176)
  })

  it('reads an Intel Mac’s 4096-byte pages, and Windows line ends', () => {
    const intel = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\r\nPages free: 10.\r\nPages inactive: 20.\r\nPages speculative: 5.\r\n'
    expect(parseVmStat(intel)).toEqual({ available: 35 * 4096 })
  })

  it('counts a line that is not there as none of those pages', () => {
    expect(parseVmStat('Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 10.\n')).toEqual({ available: 10 * 4096 })
  })

  it('is nothing without the header’s page size, without the free line, or for other text', () => {
    expect(parseVmStat(SAMPLE.split('\n').slice(1).join('\n'))).toBeNull()
    expect(parseVmStat('Mach Virtual Memory Statistics: (page size of 0 bytes)\nPages free: 10.\n')).toBeNull()
    expect(parseVmStat(SAMPLE.replace(/^Pages free:.*$/m, ''))).toBeNull()
    expect(parseVmStat('vm_stat: command not found')).toBeNull()
    expect(parseVmStat('')).toBeNull()
  })
})

describe('the memory of a machine, by its system', () => {
  const GIB = 1024 ** 3
  const rig = (o: { meminfo?: string | Error; vmStat?: string | Error } = {}) => {
    const asked: string[] = []
    const answer = async (name: string, v: string | Error | undefined): Promise<string> => {
      asked.push(name)
      if (v === undefined || v instanceof Error) throw v ?? new Error(`${name} is not on this system`)
      return v
    }
    return {
      asked,
      deps: { meminfo: () => answer('meminfo', o.meminfo), vmStat: () => answer('vm_stat', o.vmStat), os: () => ({ total: 16 * GIB, available: 0.2 * GIB }) }
    }
  }
  const VM = (free: number, inactive: number): string => `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: ${free}.\nPages inactive: ${inactive}.\nPages speculative: 0.\n`

  it('Linux: what /proc/meminfo says, else what the system call says', async () => {
    const ok = rig({ meminfo: 'MemTotal: 16777216 kB\nMemAvailable: 4194304 kB\n' })
    expect(await memoryOf({ platform: 'linux', ...ok.deps })).toEqual({ total: 16 * GIB, available: 4 * GIB })
    expect(ok.asked).toEqual(['meminfo'])
    expect(await memoryOf({ platform: 'linux', ...rig({ meminfo: new Error('EACCES') }).deps })).toEqual({ total: 16 * GIB, available: 0.2 * GIB })
    expect(await memoryOf({ platform: 'linux', ...rig({ meminfo: 'MemTotal: 1 kB\n' }).deps })).toEqual({ total: 16 * GIB, available: 0.2 * GIB })
  })

  it('macOS: the whole from the system call, and what vm_stat says can be given back', async () => {
    const ok = rig({ vmStat: VM(12_000, 250_000) })
    expect(await memoryOf({ platform: 'darwin', ...ok.deps })).toEqual({ total: 16 * GIB, available: 262_000 * 16384 })
    expect(ok.asked).toEqual(['vm_stat'])
  })

  it('macOS: a vm_stat that fails, takes too long or prints something else leaves the system call’s figure', async () => {
    const plain = { total: 16 * GIB, available: 0.2 * GIB }
    expect(await memoryOf({ platform: 'darwin', ...rig({ vmStat: new Error('timed out') }).deps })).toEqual(plain)
    expect(await memoryOf({ platform: 'darwin', ...rig({ vmStat: 'usage: vm_stat [[-c count] interval]' }).deps })).toEqual(plain)
  })

  it('macOS: never more available than there is', async () => {
    expect(await memoryOf({ platform: 'darwin', ...rig({ vmStat: VM(2_000_000, 0) }).deps })).toEqual({ total: 16 * GIB, available: 16 * GIB })
  })

  it('Windows: the system call alone, and nothing else is run', async () => {
    const win = rig()
    expect(await memoryOf({ platform: 'win32', ...win.deps })).toEqual({ total: 16 * GIB, available: 0.2 * GIB })
    expect(win.asked).toEqual([])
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

  // Final review, Review Focus 3: a filesystem that answers no size at all (a FUSE mount that implements no statfs) has
  // told nothing. Read as "0 bytes free" it would hold every Job's work back, and freeing space would never end it.
  it('skips a disk that answers a size of zero', async () => {
    const r = rig({ '/p': 1, '/fuse': 2 }, { 1: { free: 9, total: 10 }, 2: { free: 0, total: 0 } })
    expect(await tightestDisk({ profileDir: '/p', projectRoots: ['/fuse'], dev: r.dev, statfs: r.statfs })).toEqual({ free: 9, total: 10, where: 'astera' })
  })

  it('is none when every disk answers a size of zero', async () => {
    const r = rig({ '/p': 1, '/fuse': 2 }, { 1: { free: 0, total: 0 }, 2: { free: 0, total: 0 } })
    expect(await tightestDisk({ profileDir: '/p', projectRoots: ['/fuse'], dev: r.dev, statfs: r.statfs })).toBeNull()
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

// Final review I1: a registered project on a disk that stopped answering (a hard NFS mount whose server is gone) must
// not hang the overview, `astera runtime status` or the shutdown that asks it. A read is given two seconds, a folder
// whose read has not come back is not asked again, and no more than two project folders may be waited for, each
// holding one of the four threads Node reads files with.
describe('a disk read that may never come back', () => {
  const rig = (o: { hung?: string[]; devs: Record<string, number> }) => {
    const hung = new Set(o.hung ?? [])
    const asked: string[] = []
    const back: Array<() => void> = []
    const bounds: Array<() => void> = []
    const waits: number[] = []
    const call = <T>(key: string, value: T): Promise<T> => {
      asked.push(key)
      return hung.has(key) ? new Promise<T>((r) => back.push(() => r(value))) : Promise.resolve(value)
    }
    const read = createDiskReader({
      dev: (p) => call(`dev ${p}`, o.devs[p] ?? null),
      statfs: (p) => call(`fs ${p}`, p.startsWith('/nfs') ? { free: 1, total: 10 } : p.startsWith('/big') ? { free: 5, total: 10 } : { free: 9, total: 10 }),
      wait: (ms) => {
        waits.push(ms)
        return new Promise<void>((r) => bounds.push(r))
      }
    })
    /** Lets every bound that is still waited for pass, as two seconds would, until the read ends. A read that answers
     *  has answered by then: the bounds pass only after everything that could run has run. */
    const through = async <T>(running: Promise<T>): Promise<T> => {
      let done = false
      void running.finally(() => {
        done = true
      })
      for (let i = 0; i < 50 && !done; i++) {
        await new Promise((r) => setTimeout(r, 0))
        bounds.splice(0).forEach((r) => r())
      }
      return running
    }
    return { read, asked, waits, through, comeBack: () => back.splice(0).forEach((r) => r()), mend: (key: string) => hung.delete(key) }
  }

  it('says its bound and how many reads may wait', () => {
    expect([DISK_READ_BOUND_MS, DISK_READS_WAITING]).toEqual([2_000, 2])
  })

  it('reads as the tightest disk does when every folder answers', async () => {
    const r = rig({ devs: { '/p': 1, '/big/a': 2, '/big/b': 2 } })
    expect(await r.through(r.read({ profileDir: '/p', projectRoots: ['/big/a', '/big/b'] }))).toEqual({ free: 5, total: 10, where: 'projects' })
    expect(r.asked).toEqual(['dev /p', 'dev /big/a', 'dev /big/b', 'fs /p', 'fs /big/a'])
  })

  it('a folder that never answers is given two seconds, then left out, and the rest is still read', async () => {
    const r = rig({ devs: { '/p': 1, '/nfs/a': 2, '/big/a': 3 }, hung: ['dev /nfs/a'] })
    expect(await r.through(r.read({ profileDir: '/p', projectRoots: ['/nfs/a', '/big/a'] }))).toEqual({ free: 5, total: 10, where: 'projects' })
    expect(r.waits.length).toBeGreaterThan(0)
    expect(r.waits.every((ms) => ms === DISK_READ_BOUND_MS)).toBe(true)
    expect(r.asked).toEqual(['dev /p', 'dev /nfs/a', 'dev /big/a', 'fs /p', 'fs /big/a'])
  })

  it('a folder whose read has not come back is not asked again, and is asked again once it has', async () => {
    const r = rig({ devs: { '/p': 1, '/nfs/a': 2 }, hung: ['dev /nfs/a'] })
    const ask = { profileDir: '/p', projectRoots: ['/nfs/a'] }
    expect(await r.through(r.read(ask))).toEqual({ free: 9, total: 10, where: 'astera' })
    await r.through(r.read(ask))
    await r.through(r.read(ask))
    expect(r.asked.filter((a) => a === 'dev /nfs/a')).toHaveLength(1)
    r.mend('dev /nfs/a')
    r.comeBack()
    await new Promise((res) => setTimeout(res, 0))
    expect(await r.through(r.read(ask))).toEqual({ free: 1, total: 10, where: 'projects' })
    expect(r.asked.filter((a) => a === 'dev /nfs/a')).toHaveLength(2)
  })

  it('a disk whose size never comes back is left out the same way, and its folder is asked nothing meanwhile', async () => {
    const r = rig({ devs: { '/p': 1, '/nfs/a': 2 }, hung: ['fs /nfs/a'] })
    const ask = { profileDir: '/p', projectRoots: ['/nfs/a'] }
    expect(await r.through(r.read(ask))).toEqual({ free: 9, total: 10, where: 'astera' })
    expect(await r.through(r.read(ask))).toEqual({ free: 9, total: 10, where: 'astera' })
    expect(r.asked.filter((a) => a.endsWith(' /nfs/a'))).toEqual(['dev /nfs/a', 'fs /nfs/a'])
  })

  it('no more than two project folders are waited for at once, and the profile folder is asked all the same', async () => {
    const r = rig({ devs: { '/p': 1, '/m1/a': 2, '/m2/a': 3, '/m3/a': 4, '/big/a': 5 }, hung: ['dev /m1/a', 'dev /m2/a', 'dev /m3/a'] })
    const ask = { profileDir: '/p', projectRoots: ['/m1/a', '/m2/a', '/m3/a', '/big/a'] }
    expect(await r.through(r.read(ask))).toEqual({ free: 9, total: 10, where: 'astera' })
    // A third folder could hold a third thread: neither it nor any folder after it is asked while two are out
    expect(r.asked).toEqual(['dev /p', 'dev /m1/a', 'dev /m2/a', 'fs /p'])
    expect(await r.through(r.read(ask))).toEqual({ free: 9, total: 10, where: 'astera' })
    expect(r.asked.filter((a) => a === 'dev /m3/a' || a === 'dev /big/a')).toHaveLength(0)
    expect(r.asked.filter((a) => a === 'fs /p')).toHaveLength(2)
  })

  it('a read that throws is a disk that could not be read', async () => {
    const read = createDiskReader({
      dev: async () => {
        throw new Error('EIO')
      },
      statfs: async () => {
        throw new Error('EIO')
      },
      wait: () => new Promise<void>(() => {})
    })
    expect(await read({ profileDir: '/p', projectRoots: ['/a'] })).toBeNull()
  })
})

describe('the disk alone', () => {
  it('is read without a CPU reading, and shared with the machine reading for two seconds', async () => {
    let clock = 5_000_000
    let disks = 0
    let cpuReads = 0
    const sleeps: number[] = []
    const sampler = createOverviewSampler({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      cpus: () => (cpuReads++, [core(400 * cpuReads, 600 * cpuReads)]),
      memory: async () => ({ total: 100, available: 40 }),
      disk: async () => (disks++, { free: 5, total: 10, where: 'projects' as const }),
      reader: null
    })
    expect(await sampler.disk()).toEqual({ free: 5, total: 10, where: 'projects' })
    expect([cpuReads, sleeps.length, disks]).toEqual([0, 0, 1])
    // The machine reading inside those two seconds takes the same disk figure, with no second read
    clock += 1_000
    expect((await sampler.machine()).disk).toEqual({ free: 5, total: 10, where: 'projects' })
    expect(disks).toBe(1)
    clock += 2_500
    await sampler.disk()
    expect(disks).toBe(2)
  })
  it('two callers at once share one read', async () => {
    let disks = 0
    const sampler = createOverviewSampler({
      now: () => 1,
      sleep: async () => {},
      cpus: () => [core(1, 1)],
      memory: async () => ({ total: 1, available: 1 }),
      disk: async () => (disks++, { free: 5, total: 10, where: 'astera' as const }),
      reader: null
    })
    const [a, b] = await Promise.all([sampler.disk(), sampler.disk()])
    expect([a, b, disks]).toEqual([{ free: 5, total: 10, where: 'astera' }, { free: 5, total: 10, where: 'astera' }, 1])
  })
  it('a read that fails is no figure', async () => {
    const sampler = createOverviewSampler({
      now: () => 1,
      sleep: async () => {},
      cpus: () => [core(1, 1)],
      memory: async () => ({ total: 1, available: 1 }),
      disk: async () => {
        throw new Error('EIO')
      },
      reader: null
    })
    expect(await sampler.disk()).toBeNull()
  })
})

// Remote short resources design §5.2: the gate asks for the memory before every start, so it must cost no CPU reading
describe('the memory alone', () => {
  const rig = () => {
    let clock = 7_000_000
    let reads = 0
    let cpuReads = 0
    const sleeps: number[] = []
    let fails = false
    const sampler = createOverviewSampler({
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      cpus: () => (cpuReads++, [core(400 * cpuReads, 600 * cpuReads)]),
      memory: async () => {
        reads++
        if (fails) throw new Error('no reading')
        return { total: 100, available: 40 - reads }
      },
      disk: async () => ({ free: 5, total: 10, where: 'projects' as const }),
      reader: null
    })
    return { sampler, sleeps, reads: () => reads, cpuReads: () => cpuReads, advance: (ms: number) => { clock += ms }, fail: () => { fails = true } }
  }
  it('is read without a CPU reading or a wait', async () => {
    const r = rig()
    expect(await r.sampler.memory()).toEqual({ total: 100, available: 39 })
    expect([r.cpuReads(), r.sleeps.length, r.reads()]).toEqual([0, 0, 1])
  })
  it('a reading is reused for two seconds, by the machine reading too', async () => {
    const r = rig()
    await r.sampler.memory()
    r.advance(1_000)
    expect(await r.sampler.memory()).toEqual({ total: 100, available: 39 })
    expect((await r.sampler.machine()).memory).toEqual({ total: 100, available: 39 })
    expect(r.reads()).toBe(1)
    r.advance(2_500)
    expect(await r.sampler.memory()).toEqual({ total: 100, available: 38 })
    expect(r.reads()).toBe(2)
  })
  it('a read that fails is no figure, and the next one is tried again', async () => {
    const r = rig()
    r.fail()
    expect(await r.sampler.memory()).toBeNull()
    expect(await r.sampler.memory()).toBeNull()
    expect(r.reads()).toBe(2)
  })
})

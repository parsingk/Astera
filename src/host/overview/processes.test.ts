import { describe, expect, it } from 'vitest'
import { LINUX_PAGE_BYTES, LINUX_TICK_MS, PS_TIMEOUT_MS, linuxReader, linuxUnits, parsePs, parsePsTime, parseProcStat, psReader, treeCpuMs, treeMemory, treePids, type ProcSample } from './processes'

const p = (pid: number, ppid: number, cpuMs = 0, rssBytes = 0): ProcSample => ({ pid, ppid, cpuMs, rssBytes })

// The fields after the name, in /proc's order: state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt
// utime stime cutime cstime priority nice threads itrealvalue starttime vsize rss
const stat = (pid: number, name: string, ppid: number, utime: number, stime: number, rss: number): string =>
  `${pid} (${name}) S ${ppid} ${pid} ${pid} 0 -1 4194304 100 0 0 0 ${utime} ${stime} 0 0 20 0 11 0 100 1000000 ${rss} 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0`

describe('a /proc stat line', () => {
  it('says the constants of the only packaged architecture', () => {
    expect(LINUX_TICK_MS).toBe(10)
    expect(LINUX_PAGE_BYTES).toBe(4096)
  })

  it('gives the parent, the processor time and the resident memory', () => {
    expect(parseProcStat(4242, stat(4242, 'node', 4000, 250, 50, 2560))).toEqual({ pid: 4242, ppid: 4000, cpuMs: 3000, rssBytes: 2560 * 4096 })
  })

  it('a name with ") (" inside is read from its last bracket', () => {
    expect(parseProcStat(7, stat(7, 'my ) (prog', 1, 10, 5, 30))).toEqual({ pid: 7, ppid: 1, cpuMs: 150, rssBytes: 30 * 4096 })
  })

  it('a name with spaces and a newline is read the same', () => {
    expect(parseProcStat(8, stat(8, 'Web Content\nx', 2, 1, 1, 1))).toEqual({ pid: 8, ppid: 2, cpuMs: 20, rssBytes: 4096 })
  })

  it('is nothing without a closing bracket, with too few fields, or with a field that is no number', () => {
    expect(parseProcStat(1, '1 (init S 0 1 1')).toBeNull()
    expect(parseProcStat(1, '1 (init) S 0 1 1 0 -1')).toBeNull()
    expect(parseProcStat(1, stat(1, 'init', 0, 1, 1, 1).replace(' S 0 ', ' S x '))).toBeNull()
  })
})

describe('ps output', () => {
  it('reads a processor time in each of the forms ps writes', () => {
    expect(parsePsTime('0:00.12')).toBe(120)
    expect(parsePsTime('12:34.50')).toBe(754_500)
    expect(parsePsTime('01:02:03')).toBe(3_723_000)
    expect(parsePsTime('2-03:04:05')).toBe(183_845_000)
    expect(parsePsTime('x')).toBeNull()
    expect(parsePsTime('')).toBeNull()
  })

  it('gives one sample a line, memory in bytes, and skips a line it cannot read', () => {
    expect(parsePs('  10  1  2048  0:01.50\n  11  10  1024  0:00.25\n junk\n\n')).toEqual([p(10, 1, 1500, 2048 * 1024), p(11, 10, 250, 1024 * 1024)])
  })
})

describe('a process tree', () => {
  const table = [p(10, 1, 1000, 100), p(11, 10, 200, 20), p(12, 11, 300, 3), p(20, 1, 9000, 900)]

  it('holds the root and everything under it, and not a neighbour', () => {
    expect(treePids(table, [10]).sort((a, b) => a - b)).toEqual([10, 11, 12])
  })

  it('is empty for a root that is not in the table', () => {
    expect(treePids(table, [99])).toEqual([])
  })

  it('counts a process once when two roots share it', () => {
    expect(treePids(table, [10, 11]).sort((a, b) => a - b)).toEqual([10, 11, 12])
  })

  it('ends on a parent loop', () => {
    expect(treePids([p(10, 11), p(11, 10)], [10]).sort((a, b) => a - b)).toEqual([10, 11])
  })

  it('sums the memory of its processes', () => {
    expect(treeMemory(table, [10, 11, 12])).toBe(123)
  })

  it('sums the processor time used since the earlier table, a process born in between counting whole', () => {
    const prev = new Map([[10, 1000], [11, 200]])
    const now = [p(10, 1, 1500), p(11, 10, 200), p(12, 11, 300)]
    expect(treeCpuMs(prev, now, [10, 11, 12])).toBe(800)
  })

  it('a pid reused between samples adds nothing negative', () => {
    expect(treeCpuMs(new Map([[10, 5000]]), [p(10, 1, 40)], [10])).toBe(0)
  })

  it('a process that ended between samples adds nothing', () => {
    expect(treeCpuMs(new Map([[10, 100], [11, 900]]), [p(10, 1, 150)], [10, 11])).toBe(50)
  })
})

describe('the Linux reader', () => {
  it('reads every numbered entry of /proc and leaves out a process that ended meanwhile', async () => {
    const asked: string[] = []
    const reader = linuxReader({
      readdir: async () => ['1', '42', 'self', 'cpuinfo', '007x'],
      readFile: async (file) => {
        asked.push(file)
        if (file === '/proc/42/stat') throw Object.assign(new Error('gone'), { code: 'ENOENT' })
        return stat(1, 'init', 0, 1, 2, 3)
      }
    })
    expect(await reader.read()).toEqual([p(1, 0, 30, 3 * 4096)])
    expect(asked.sort()).toEqual(['/proc/1/stat', '/proc/42/stat'])
  })

  // Final review, set aside by the reviewer: a tick and a page were taken to be amd64's. A 16K or 64K page (some arm64
  // kernels) made every row's memory four or sixteen times too small
  it('counts in the ticks and pages the machine says it has, asked once', async () => {
    let asked = 0
    const reader = linuxReader({
      readdir: async () => ['1'],
      readFile: async () => stat(1, 'init', 0, 1, 2, 3),
      units: async () => (asked++, { tickMs: 4, pageBytes: 16_384 })
    })
    expect(await reader.read()).toEqual([p(1, 0, 12, 3 * 16_384)])
    await reader.read()
    expect(asked).toBe(1)
  })

  it('units that cannot be asked are taken to be amd64\u2019s', async () => {
    const reader = linuxReader({ readdir: async () => ['1'], readFile: async () => stat(1, 'init', 0, 1, 2, 3), units: async () => Promise.reject(new Error('no getconf')) })
    expect(await reader.read()).toEqual([p(1, 0, 30, 3 * 4096)])
  })

  it('linuxUnits asks getconf for the tick rate and the page size, and takes amd64\u2019s for an answer it cannot read', async () => {
    const asked: string[] = []
    const exec = (answers: Record<string, string | Error>) => async (file: string, args: string[]) => {
      asked.push(`${file} ${args.join(' ')}`)
      const a = answers[args[0]!]
      if (a === undefined || a instanceof Error) throw a ?? new Error('unknown')
      return a
    }
    expect(await linuxUnits(exec({ CLK_TCK: '250\n', PAGESIZE: '65536\n' }))).toEqual({ tickMs: 4, pageBytes: 65_536 })
    expect(asked.sort()).toEqual(['getconf CLK_TCK', 'getconf PAGESIZE'])
    expect(await linuxUnits(exec({ CLK_TCK: 'x', PAGESIZE: new Error('no') }))).toEqual({ tickMs: 10, pageBytes: 4096 })
    expect(await linuxUnits(exec({ CLK_TCK: '0', PAGESIZE: '-4096' }))).toEqual({ tickMs: 10, pageBytes: 4096 })
  })

  it('answers nothing when /proc cannot be listed', async () => {
    const reader = linuxReader({ readdir: async () => { throw new Error('no /proc') }, readFile: async () => '' })
    expect(await reader.read()).toBeNull()
  })
})

describe('the ps reader', () => {
  it('runs one ps in the C locale with its time bound', async () => {
    const calls: Array<{ file: string; args: string[]; o: { timeoutMs: number; env: Record<string, string> } }> = []
    const reader = psReader({
      run: async (file, args, o) => {
        calls.push({ file, args, o })
        return { code: 0, stdout: ' 5 1 100 0:00.10\n' }
      }
    })
    expect(await reader.read()).toEqual([p(5, 1, 100, 100 * 1024)])
    expect(calls).toEqual([{ file: 'ps', args: ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'time='], o: { timeoutMs: PS_TIMEOUT_MS, env: { LC_ALL: 'C' } } }])
    expect(PS_TIMEOUT_MS).toBe(5_000)
  })

  // Final review M11: POSIX reads everything after the first `=` of one -o as a single header, so the four columns
  // are asked for with one -o each, as the tree listing of a desk does (posixProc PS_TREE_ARGS)
  it('asks for each column with its own -o', async () => {
    let args: string[] = []
    await psReader({ run: async (_file, a) => ((args = a), { code: 0, stdout: ' 1 0 10 0:00.01\n' }) }).read()
    expect(args).toEqual(['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'time='])
  })

  // A ps that ran but whose lines could not be read is a table that was not read: rows then carry no figures and the
  // screen says so, where an empty table would read as every process being gone
  it('answers nothing when no line of the output could be read', async () => {
    expect(await psReader({ run: async () => ({ code: 0, stdout: 'PID PPID RSS TIME\n' }) }).read()).toBeNull()
    expect(await psReader({ run: async () => ({ code: 0, stdout: '' }) }).read()).toBeNull()
  })

  it('answers nothing when ps fails or could not run', async () => {
    expect(await psReader({ run: async () => ({ code: 1, stdout: '' }) }).read()).toBeNull()
    expect(await psReader({ run: async () => { throw new Error('timed out') } }).read()).toBeNull()
  })
})

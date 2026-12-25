// The machine's own figures for a Runtime's overview, and the sampler that measures only when asked (remote status
// design §7.2): CPU as the difference of two `os.cpus()` readings, memory from /proc/meminfo where there is one, the
// tightest of the disks that hold the profile folder and the registered projects, and a session's process tree summed
// over the process table. Nothing here runs on a timer. Callers share a reading in flight, and a reading is reused for
// two seconds, so the process table is read at most once in that time however many windows ask.

import { treeCpuMs, treeMemory, treePids, type ProcSample, type ProcessReader } from './processes'

type Cpus = ReadonlyArray<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }>

export interface CpuTimes {
  idle: number
  total: number
}

export function cpuTimesOf(cpus: Cpus): CpuTimes {
  let idle = 0
  let total = 0
  for (const c of cpus) {
    idle += c.times.idle
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq
  }
  return { idle, total }
}

/** The share of the time between two readings that was not idle, 0 to 100, or null when no time passed. */
export function cpuPercentBetween(a: CpuTimes, b: CpuTimes): number | null {
  const total = b.total - a.total
  if (!(total > 0)) return null
  const busy = total - (b.idle - a.idle)
  return Math.min(100, Math.max(0, Math.round((busy / total) * 100)))
}

/** MemTotal and MemAvailable of /proc/meminfo, in bytes. `os.freemem()` on Linux counts the page cache as used, which
 *  reads as a full machine when it is not; MemAvailable is what a new program could take. */
export function parseMeminfo(text: string): { total: number; available: number } | null {
  const kb = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm').exec(text)
    return m ? Number(m[1]) * 1024 : null
  }
  const total = kb('MemTotal')
  const available = kb('MemAvailable')
  return total === null || available === null ? null : { total, available }
}

/** What macOS `vm_stat` says can be had without taking it from a program, in bytes (remote short resources design
 *  §5.11): the pages that are free, speculative and inactive, of the size the header names. The system call's "free"
 *  is the first of the three alone, which on a Mac in use is close to nothing. A line that is not there counts as no
 *  pages; null without the header's page size or the free line, so text that is not vm_stat's is never a figure. */
export function parseVmStat(text: string): { available: number } | null {
  const size = /\(page size of (\d+) bytes\)/.exec(text)
  const pageBytes = size ? Number(size[1]) : 0
  if (!(pageBytes > 0)) return null
  const pages = (name: string): number | null => {
    const m = new RegExp(`^Pages ${name}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text)
    return m ? Number(m[1]) : null
  }
  const free = pages('free')
  if (free === null) return null
  return { available: (free + (pages('speculative') ?? 0) + (pages('inactive') ?? 0)) * pageBytes }
}

/** The machine's memory as its system tells it best: Linux's MemAvailable, macOS's vm_stat under the whole the system
 *  call names, and elsewhere the system call alone. A reader that fails, or prints what cannot be read, leaves the
 *  system call's figure: low on a Mac, and never a reason to show nothing. */
export async function memoryOf(d: {
  platform: NodeJS.Platform
  meminfo(): Promise<string>
  vmStat(): Promise<string>
  os(): { total: number; available: number }
}): Promise<{ total: number; available: number }> {
  if (d.platform === 'linux') {
    const text = await d.meminfo().catch(() => null)
    return (text === null ? null : parseMeminfo(text)) ?? d.os()
  }
  if (d.platform === 'darwin') {
    const text = await d.vmStat().catch(() => null)
    const read = text === null ? null : parseVmStat(text)
    const whole = d.os()
    return read === null ? whole : { total: whole.total, available: Math.min(read.available, whole.total) }
  }
  return d.os()
}

export type DiskFigure = { free: number; total: number; where: 'projects' | 'astera' }

/** The disk with the fewest free bytes among those that hold the profile folder and the project roots, each disk
 *  asked once. It "holds projects" when a root is on it. A folder that is gone, a disk that cannot be read and one
 *  that answers a size of zero are skipped; null when none could be read. */
export async function tightestDisk(d: {
  profileDir: string
  projectRoots: readonly string[]
  dev(p: string): Promise<number | null>
  statfs(p: string): Promise<{ free: number; total: number } | null>
}): Promise<DiskFigure | null> {
  const disks = new Map<number, { path: string; projects: boolean }>()
  const note = async (path: string, project: boolean): Promise<void> => {
    const dev = await d.dev(path).catch(() => null)
    if (dev === null) return
    const seen = disks.get(dev)
    if (seen) seen.projects = seen.projects || project
    else disks.set(dev, { path, projects: project })
  }
  await note(d.profileDir, false)
  for (const root of d.projectRoots) await note(root, true)

  let tightest: DiskFigure | null = null
  for (const disk of disks.values()) {
    const space = await d.statfs(disk.path).catch(() => null)
    // A size of zero is a filesystem that told nothing (a FUSE mount with no statfs of its own), not a full disk: read
    // as 0 bytes free it would hold every Job's work back for good
    if (!space || !(space.total > 0)) continue
    if (tightest === null || space.free < tightest.free) tightest = { free: space.free, total: space.total, where: disk.projects ? 'projects' : 'astera' }
  }
  return tightest
}

/** How long one read of a folder's disk is waited for. A disk that stopped answering (a hard NFS mount whose server is
 *  gone) never answers at all, and the status of a Runtime is what a person asks for when it misbehaves. */
export const DISK_READ_BOUND_MS = 2_000
/** How many project folders may be waited for past their bound. Each holds one of the four threads Node reads files
 *  with until its disk answers, so a third is not asked while two are out. */
export const DISK_READS_WAITING = 2

/** The tightest disk, read so that a folder that never answers costs two seconds once and nothing after: its read is
 *  left out when the bound passes, and the folder is asked nothing more until that read comes back. No more than
 *  `DISK_READS_WAITING` project folders are waited for at once; the folders after them are left out meanwhile. The
 *  profile folder is asked all the same: Astera writes there, so a Host whose profile disk is gone is past saving. */
export function createDiskReader(d: {
  dev(p: string): Promise<number | null>
  statfs(p: string): Promise<{ free: number; total: number } | null>
  /** Ends after `ms`; nothing waits on it once its read came back. */
  wait(ms: number): Promise<void>
}): (ask: { profileDir: string; projectRoots: readonly string[] }) => Promise<DiskFigure | null> {
  /** The folders with a read that has not come back. */
  const out = new Set<string>()
  const bounded = <T>(path: string, always: boolean, read: (p: string) => Promise<T | null>): Promise<T | null> => {
    if (out.has(path)) return Promise.resolve(null)
    if (!always && out.size >= DISK_READS_WAITING) return Promise.resolve(null)
    out.add(path)
    const answer = Promise.resolve()
      .then(() => read(path))
      .catch(() => null)
      .finally(() => out.delete(path))
    return Promise.race([answer, d.wait(DISK_READ_BOUND_MS).then(() => null)])
  }
  return (ask) =>
    tightestDisk({
      profileDir: ask.profileDir,
      projectRoots: ask.projectRoots,
      dev: (p) => bounded(p, p === ask.profileDir, d.dev),
      statfs: (p) => bounded(p, p === ask.profileDir, d.statfs)
    })
}

export interface MachineSample {
  /** The clock when the reading was finished, in milliseconds. */
  at: number
  cpu: { percent: number | null; cores: number }
  memory: { total: number; available: number }
  disk: DiskFigure | null
}

export interface TreeFigures {
  /** Percent of one core. */
  cpu: number | null
  memory: number | null
}

export interface OverviewSampler {
  machine(): Promise<MachineSample>
  /** The tightest disk alone, with no CPU reading: what `astera runtime status` and the checks ask. Shared with the
   *  machine reading for as long as a reading is reused; null when it could not be read. */
  disk(): Promise<DiskFigure | null>
  /** The memory alone, with no CPU reading: what the gate for a Job's work agent asks before a start (remote short
   *  resources design §5.2). Shared with the machine reading for as long as a reading is reused; null when it could
   *  not be read. */
  memory(): Promise<{ total: number; available: number } | null>
  /** Figures per key for the given root pids; null where the platform has no reader or the table could not be read. */
  trees(roots: ReadonlyMap<string, readonly number[]>): Promise<Map<string, TreeFigures> | null>
}

/** A reading is reused this long. */
export const SAMPLE_REUSE_MS = 2_000
/** An earlier reading older than this is not measured against: the difference would be an average over a time nobody
 *  was looking, so the sampler starts over with two readings. */
export const SAMPLE_STALE_MS = 60_000
/** The wait between the two readings of a start-over. */
export const SAMPLE_GAP_MS = 500

type Table = { at: number; table: ProcSample[] }
type TablePair = { before: { at: number; cpu: Map<number, number> }; last: Table }

export function createOverviewSampler(d: {
  now(): number
  sleep(ms: number): Promise<void>
  cpus(): Cpus
  memory(): Promise<{ total: number; available: number }>
  disk(): Promise<DiskFigure | null>
  reader: ProcessReader | null
}): OverviewSampler {
  let cpuBefore: { at: number; times: CpuTimes } | null = null
  let machineLast: MachineSample | null = null
  let machineBusy: Promise<MachineSample> | null = null
  let diskLast: { at: number; disk: DiskFigure | null } | null = null
  let diskBusy: Promise<DiskFigure | null> | null = null

  const readDisk = (): Promise<DiskFigure | null> => {
    if (diskLast && d.now() - diskLast.at < SAMPLE_REUSE_MS) return Promise.resolve(diskLast.disk)
    diskBusy ??= Promise.resolve()
      .then(() => d.disk())
      .catch(() => null)
      .then((disk) => {
        diskLast = { at: d.now(), disk }
        return disk
      })
      .finally(() => {
        diskBusy = null
      })
    return diskBusy
  }

  let memoryLast: { at: number; memory: { total: number; available: number } } | null = null
  /** Throws when the reading fails, as the machine reading always has; `memory()` turns that into null. */
  const readMemory = async (): Promise<{ total: number; available: number }> => {
    if (memoryLast && d.now() - memoryLast.at < SAMPLE_REUSE_MS) return memoryLast.memory
    const memory = await d.memory()
    memoryLast = { at: d.now(), memory }
    return memory
  }

  const readMachine = async (): Promise<MachineSample> => {
    let from = cpuBefore
    if (!from || d.now() - from.at > SAMPLE_STALE_MS) {
      from = { at: d.now(), times: cpuTimesOf(d.cpus()) }
      await d.sleep(SAMPLE_GAP_MS)
    }
    const cpus = d.cpus()
    const times = cpuTimesOf(cpus)
    const [memory, disk] = await Promise.all([readMemory(), readDisk()])
    const at = d.now()
    cpuBefore = { at, times }
    machineLast = { at, cpu: { percent: cpuPercentBetween(from.times, times), cores: cpus.length }, memory, disk }
    return machineLast
  }

  let pair: TablePair | null = null
  let pairBusy: Promise<TablePair | null> | null = null

  const cpuOf = (table: ProcSample[]): Map<number, number> => new Map(table.map((p) => [p.pid, p.cpuMs]))

  const readPair = async (reader: ProcessReader): Promise<TablePair | null> => {
    let before: TablePair['before']
    if (pair && d.now() - pair.last.at <= SAMPLE_STALE_MS) before = { at: pair.last.at, cpu: cpuOf(pair.last.table) }
    else {
      const first = await reader.read()
      if (!first) return null
      before = { at: d.now(), cpu: cpuOf(first) }
      await d.sleep(SAMPLE_GAP_MS)
    }
    const table = await reader.read()
    if (!table) return null
    return { before, last: { at: d.now(), table } }
  }

  return {
    machine() {
      if (machineLast && d.now() - machineLast.at < SAMPLE_REUSE_MS) return Promise.resolve(machineLast)
      machineBusy ??= readMachine().finally(() => {
        machineBusy = null
      })
      return machineBusy
    },

    disk: readDisk,

    memory: () => readMemory().catch(() => null),

    async trees(roots) {
      const reader = d.reader
      if (!reader) return null
      let current = pair
      if (!current || d.now() - current.last.at >= SAMPLE_REUSE_MS) {
        pairBusy ??= readPair(reader)
          .then((read) => {
            // A failed read keeps nothing: the next caller starts over rather than measuring against a table from
            // before the failure.
            pair = read
            return read
          })
          .finally(() => {
            pairBusy = null
          })
        current = await pairBusy
      }
      if (!current) return null
      const elapsed = current.last.at - current.before.at
      const out = new Map<string, TreeFigures>()
      for (const [key, pids] of roots) {
        const tree = treePids(current.last.table, pids)
        if (tree.length === 0) {
          out.set(key, { cpu: null, memory: null })
          continue
        }
        const used = treeCpuMs(current.before.cpu, current.last.table, tree)
        out.set(key, { cpu: elapsed > 0 ? Math.round((used / elapsed) * 100) : null, memory: treeMemory(current.last.table, tree) })
      }
      return out
    }
  }
}

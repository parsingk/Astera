// The process table as a Runtime's overview needs it (remote status design §7.2): each process's parent, the processor
// time it has used and the memory it holds, read from /proc on Linux and from one `ps` on macOS, and the sums over a
// session's process tree. Everything here is a read: nothing is signalled, written or kept. The parsing and the sums
// are pure over a table; the two readers take their effects from outside.
//
// A process that left its parent's tree (re-parented to init after its parent ended, or started through a service
// manager) is not under the row that started it and is not counted there. Windows has no reader here: rows on a
// Windows Runtime carry no figures.

export interface ProcSample {
  pid: number
  ppid: number
  /** Processor time used since the process started, user and system together, in milliseconds. */
  cpuMs: number
  rssBytes: number
}

/** A clock tick and a page on Linux amd64, the one architecture the Host package is built for (`getconf CLK_TCK` 100,
 *  `getconf PAGESIZE` 4096): what is counted in when the machine cannot be asked. */
export const LINUX_TICK_MS = 10
export const LINUX_PAGE_BYTES = 4096

/** What /proc counts in on this machine. */
export interface LinuxUnits {
  tickMs: number
  pageBytes: number
}
const AMD64_UNITS: LinuxUnits = { tickMs: LINUX_TICK_MS, pageBytes: LINUX_PAGE_BYTES }

/** The machine's own units from `getconf`: a Host run from source on a kernel with 16K or 64K pages (some arm64) would
 *  otherwise show every row's memory four or sixteen times too small. An answer that cannot be read is amd64's. */
export async function linuxUnits(exec: (file: string, args: string[]) => Promise<string>): Promise<LinuxUnits> {
  const ask = (name: string): Promise<number | null> =>
    exec('getconf', [name]).then(
      (text) => {
        const n = Number(text.trim())
        return Number.isSafeInteger(n) && n > 0 ? n : null
      },
      () => null
    )
  const [hz, page] = await Promise.all([ask('CLK_TCK'), ask('PAGESIZE')])
  return { tickMs: hz === null ? LINUX_TICK_MS : 1000 / hz, pageBytes: page ?? LINUX_PAGE_BYTES }
}

/** One process from its `/proc/<pid>/stat` line. The command name sits in brackets and may itself hold spaces,
 *  brackets and line breaks, so the fields are counted from the last `)`: the parent is the second after it, the user
 *  and system ticks the twelfth and thirteenth, the resident pages the twenty-second. */
export function parseProcStat(pid: number, text: string, units: LinuxUnits = AMD64_UNITS): ProcSample | null {
  const close = text.lastIndexOf(')')
  if (close < 0) return null
  const f = text.slice(close + 1).trim().split(/\s+/)
  if (f.length < 22) return null
  const ppid = Number(f[1])
  const utime = Number(f[11])
  const stime = Number(f[12])
  const rss = Number(f[21])
  if (![ppid, utime, stime, rss].every((n) => Number.isSafeInteger(n) && n >= 0)) return null
  return { pid, ppid, cpuMs: (utime + stime) * units.tickMs, rssBytes: rss * units.pageBytes }
}

/** A processor time as `ps` writes it: `M:SS.cc` on macOS, `HH:MM:SS` or `D-HH:MM:SS` from procps. Milliseconds. */
export function parsePsTime(s: string): number | null {
  const m = /^(?:(\d+)-)?(\d+(?::\d+){0,2})(\.\d+)?$/.exec(s.trim())
  if (!m) return null
  const parts = m[2].split(':').map(Number)
  if (parts.length < 2) return null
  let seconds = 0
  for (const part of parts) seconds = seconds * 60 + part
  seconds += Number(m[1] ?? 0) * 86_400 + Number(m[3] ?? 0)
  return Math.round(seconds * 1000)
}

/** The table from `ps -A -o pid=,ppid=,rss=,time=`: one process a line, memory in KiB. A line that does not read as
 *  four fields of those kinds is left out. */
export function parsePs(stdout: string): ProcSample[] {
  const out: ProcSample[] = []
  for (const line of stdout.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f.length !== 4) continue
    const pid = Number(f[0])
    const ppid = Number(f[1])
    const rssKb = Number(f[2])
    const cpuMs = parsePsTime(f[3])
    if (![pid, ppid, rssKb].every((n) => Number.isSafeInteger(n) && n >= 0) || cpuMs === null) continue
    out.push({ pid, ppid, cpuMs, rssBytes: rssKb * 1024 })
  }
  return out
}

/** The processes of the roots and everything started under them, each once. A root that is not in the table has no
 *  tree. */
export function treePids(table: readonly ProcSample[], roots: readonly number[]): number[] {
  const children = new Map<number, number[]>()
  const known = new Set<number>()
  for (const p of table) {
    known.add(p.pid)
    const list = children.get(p.ppid)
    if (list) list.push(p.pid)
    else children.set(p.ppid, [p.pid])
  }
  const seen = new Set<number>()
  const queue = roots.filter((r) => known.has(r))
  while (queue.length > 0) {
    const pid = queue.pop() as number
    if (seen.has(pid)) continue
    seen.add(pid)
    for (const child of children.get(pid) ?? []) if (!seen.has(child)) queue.push(child)
  }
  return [...seen]
}

export function treeMemory(table: readonly ProcSample[], pids: readonly number[]): number {
  const want = new Set(pids)
  let sum = 0
  for (const p of table) if (want.has(p.pid)) sum += p.rssBytes
  return sum
}

/** The processor time these processes used since the earlier table (`prev`: every process's time then, by pid). A
 *  process born since counts whole; one that ended counts nothing; one whose time went backwards is a pid given to a
 *  new process, and counts nothing rather than less than nothing. */
export function treeCpuMs(prev: ReadonlyMap<number, number>, table: readonly ProcSample[], pids: readonly number[]): number {
  const want = new Set(pids)
  let sum = 0
  for (const p of table) {
    if (!want.has(p.pid)) continue
    const before = prev.get(p.pid)
    sum += before === undefined ? p.cpuMs : Math.max(0, p.cpuMs - before)
  }
  return sum
}

/** The whole process table now, or null when it could not be read. */
export interface ProcessReader {
  read(): Promise<ProcSample[] | null>
}

/** How many stat files are read at once: one open file each, and a busy machine runs hundreds of processes. */
const PROC_BATCH = 32

export function linuxReader(d: {
  readdir(p: string): Promise<string[]>
  readFile(p: string): Promise<string>
  /** The machine's ticks and pages (linuxUnits), asked once; amd64's without it or when it cannot be asked. */
  units?(): Promise<LinuxUnits>
}): ProcessReader {
  let asked: Promise<LinuxUnits> | null = null
  const unitsOnce = (): Promise<LinuxUnits> => (asked ??= d.units === undefined ? Promise.resolve(AMD64_UNITS) : d.units().catch(() => AMD64_UNITS))
  return {
    async read() {
      const units = await unitsOnce()
      let names: string[]
      try {
        names = await d.readdir('/proc')
      } catch {
        return null
      }
      const pids = names.filter((n) => /^\d+$/.test(n)).map(Number)
      const out: ProcSample[] = []
      for (let i = 0; i < pids.length; i += PROC_BATCH) {
        await Promise.all(
          pids.slice(i, i + PROC_BATCH).map(async (pid) => {
            try {
              const sample = parseProcStat(pid, await d.readFile(`/proc/${pid}/stat`), units)
              if (sample) out.push(sample)
            } catch {
              // Ended between the listing and the read, or not ours to read: it is in no tree we sum.
            }
          })
        )
      }
      return out.sort((a, b) => a.pid - b.pid)
    }
  }
}

export const PS_TIMEOUT_MS = 5_000
/** The whole table, one row a process and no header: the columns each with their own -o, since POSIX reads everything
 *  after the first `=` of one -o as a single header (the tree listing of a desk asks the same way, posixProc). */
export const PS_ARGS = ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'rss=', '-o', 'time=']

export function psReader(d: { run(file: string, args: string[], o: { timeoutMs: number; env: Record<string, string> }): Promise<{ code: number; stdout: string }> }): ProcessReader {
  return {
    async read() {
      try {
        // LC_ALL=C: the time's decimal mark and the column widths are the C locale's whatever the service's locale is.
        const r = await d.run('ps', PS_ARGS, { timeoutMs: PS_TIMEOUT_MS, env: { LC_ALL: 'C' } })
        if (r.code !== 0) return null
        // A machine always runs something, this Host for one: a table with no row is one whose lines were not read
        const table = parsePs(r.stdout)
        return table.length > 0 ? table : null
      } catch {
        return null
      }
    }
  }
}

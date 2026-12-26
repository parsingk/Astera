// What a Runtime is doing now (remote status design §7.1, §7.5): the answer `runtime-overview` gives, the three
// thresholds the window colours by, and the reader the window puts another computer's answer through. Pure: the Host
// fills the answer in and the window draws it, so both import this file.

import { LIMIT_KEYS, holdOf, type Hold, type RuntimeLimits } from './limits'
import { updateOf, type RuntimeUpdate } from './update'

/** The hello capability a Host that answers `runtime-overview` and `runtime-stop-all` offers. */
export const OVERVIEW_CAPABILITY = 'remote.overview'

export type OverviewRowKind = 'job' | 'session' | 'run' | 'terminal'
/** The command that ends a row, sent with `{ id }`. */
export type OverviewStop = 'runs-stop' | 'sessions-stop' | 'consoles-stop' | 'terminals-close'
/** Who asked for a row, as the caller sees it: never a name or an id of another computer (§7.13). `runtime` is the
 *  remote itself (its own app or shell), null is not known. */
export type OverviewBy = 'you' | 'other' | 'runtime' | null

export interface OverviewRow {
  kind: OverviewRowKind
  id: string
  name: string
  by: OverviewBy
  /** Milliseconds on the Runtime's clock, to be set against the answer's `at`, never against this computer's clock. */
  startedAt: number | null
  /** Percent of one core over the row's process tree, so four busy cores read 400. Null when not measured. */
  cpu: number | null
  /** Resident bytes over the row's process tree. Null when not measured. */
  memory: number | null
  /** Null when this caller may not end it. */
  stop: OverviewStop | null
  /** A chat the remote's own app holds: neither wide action ends it. */
  held?: 'app'
}

/** `memory` and `worktrees` came with the limits (remote short resources design §5.10). A Runtime sends them only to
 *  an asker that says it reads them (`OVERVIEW_READS`): a window from before them takes an id it does not know for a
 *  broken answer and shows nothing at all. */
export type OverviewCheckId =
  | 'disk'
  | 'agents'
  | 'service'
  | 'terminal'
  | 'settings'
  | 'accounts'
  | 'sandbox'
  | 'version'
  | 'media'
  | 'memory'
  | 'worktrees'
  // Remote logs and diagnosis design §5.9. `network` is never in an overview: it is asked for apart (`runtime-network`)
  | 'login'
  | 'port'
  | 'network'

export interface OverviewCheck {
  id: OverviewCheckId
  status: 'ok' | 'warn' | 'fail' | 'skipped'
  /** Which case it is, for the window to word (§9.3). A code the window has no words for draws the check's name alone. */
  code?: string
  params?: Record<string, string | number>
}

/** A tool the Jobs' work calls, and its version: null when it is not there, `?` when it does not say. */
export interface OverviewTool {
  name: string
  version: string | null
}

export interface OverviewCounts {
  jobs: number
  sessions: number
  /** How many of `sessions` are chats the remote's own app holds. */
  held: number
  runs: number
  /** Null: not told, to a read-only pairing. */
  terminals: number | null
  /** Of `jobs`, those led by a coordinator, which is started again by hand after any restart (remote update design §6).
   *  Absent where there is none, and from an older Runtime. */
  coordinated?: number
}

export interface RuntimeOverview {
  /** The Runtime's clock when it answered, in milliseconds. */
  at: number
  startedAt: string
  platform: string
  cpu: { percent: number | null; cores: number }
  memory: { total: number; available: number }
  /** The tightest of the disks that hold the profile folder and the registered projects. */
  disk: { free: number; total: number; where: 'projects' | 'astera' } | null
  jobContinuity: boolean
  /** The remote's own desktop app is attached to this Host. */
  appAttached: boolean
  counts: OverviewCounts
  /** False where rows carry no figures (a Windows Runtime). */
  rowUsage: boolean
  rows?: OverviewRow[]
  /** How many rows were left out past `OVERVIEW_ROWS_MAX`. */
  more?: number
  /** The Host and its language servers. */
  own?: { memory: number | null }
  checks?: OverviewCheck[]
  /** What this Runtime holds new Job work back for (remote short resources design §5.1). Absent from a Runtime
   *  that is older, and from a computer not used as a remote. */
  limits?: RuntimeLimits
  /** How many of the Jobs' work agents wait to start now, and why. `hold` is null when nothing holds work back, and
   *  when the reason is one this version has no words for. */
  waiting?: { n: number; hold: Hold | null }
  /** A newer version is installed there than the one that runs (remote update design §5.10). Absent where none is, and
   *  from a Runtime that does not say. */
  update?: RuntimeUpdate
  /** With the checks (remote logs and diagnosis design §5.9): what is installed for the work here. */
  tools?: OverviewTool[]
  /** With the checks, to full control: how much the logs take. A Runtime that sends it can give them. */
  logs?: { bytes: number }
}

/** What this version's window reads, sent with each ask as `reads`. 2: the `memory` and `worktrees` checks. 3: `login` and
 *  `port`. */
export const OVERVIEW_READS = 3

/** What the Host keeps as "who asked" for something started on the Runtime itself (its own app, CLI or MCP), beside
 *  the pairing ids it keeps for the rest. No pairing id reads like it. */
export const SESSION_BY_HERE = 'here'
/** What it keeps for a session an agent started: nobody's (design §7.3.1). Said in so many words, so that a session with
 *  no note at all, which the Runtime's own app opened, is not taken for one. */
export const SESSION_BY_NOBODY = ''

/** The cases the app has words for (remote status design §9.3), in that table's order, which is also the order a check
 *  with two cases at once picks by. A check (core/runtime/statusChecks.ts) may send a code outside it (`agents.hidden`: a tool the Host finds and
 *  an installed unit would not); the app then shows the check's name and its status alone (§7.4). */
export const OVERVIEW_CASE_CODES: readonly string[] = [
  'disk.low',
  'disk.critical',
  // On a computer used as a remote (remote short resources design §5.10)
  'disk.holding',
  'memory.holding',
  'worktrees.leftover',
  'agents.absent',
  'service.notInstalled',
  'service.notEnabled',
  'service.noLinger',
  'service.notActive',
  'terminal.unloadable',
  'settings.missing',
  'settings.unreadable',
  'settings.skip',
  'settings.continuityOff',
  'accounts.unreadable',
  'accounts.none',
  'accounts.folderMissing',
  'accounts.open',
  'sandbox.missing',
  'sandbox.userns',
  'version.mismatch',
  'media.noFfprobe',
  // Remote logs and diagnosis design §5.9
  'login.none',
  'port.inUse',
  'network.agent',
  'network.agentSome',
  'network.github'
]

export const GIB = 1024 ** 3
export const OVERVIEW_ROWS_MAX = 200

/** Bytes as the GB figure a person reads: whole from 10 GiB, one decimal below, and cut, never rounded up, so a disk
 *  under a threshold never reads as the threshold. */
export function gbFigure(bytes: number): number {
  const gb = Math.max(0, bytes) / GIB
  return gb >= 10 ? Math.floor(gb) : Math.floor(gb * 10) / 10
}

/** Bytes as a GB figure to one decimal at every size, cut like `gbFigure`. For memory that runs short, where the
 *  whole-GB figure of a large machine would hide the few hundred MB that matter. */
export function gbTenths(bytes: number): number {
  return Math.floor((Math.max(0, bytes) / GIB) * 10) / 10
}

export const DISK_WARN_BYTES = 20 * GIB
export const DISK_DANGER_BYTES = 5 * GIB
export const USED_WARN_PERCENT = 85
export const USED_DANGER_PERCENT = 95

export type Level = 'ok' | 'warn' | 'danger'

const usedLevel = (percent: number): Level => (percent >= USED_DANGER_PERCENT ? 'danger' : percent >= USED_WARN_PERCENT ? 'warn' : 'ok')

/** With a Runtime's `limits`, danger is exactly where it holds new Job work back (remote short resources design
 *  §5.4), so the red figure and the waiting work never disagree. Without them, and for a limit of zero (never wait
 *  for that reason), the fixed thresholds stand. The warning band does not move. */
export function diskLevel(freeBytes: number, limits?: RuntimeLimits): Level {
  const danger = limits && limits.freeDiskGb > 0 ? limits.freeDiskGb * GIB : DISK_DANGER_BYTES
  return freeBytes < danger ? 'danger' : freeBytes < DISK_WARN_BYTES ? 'warn' : 'ok'
}

export function memoryLevel(m: { total: number; available: number }, limits?: RuntimeLimits): Level {
  if (!(m.total > 0)) return 'ok'
  const used = ((m.total - m.available) / m.total) * 100
  if (!limits || !(limits.freeMemoryPercent > 0)) return usedLevel(used)
  if ((m.available / m.total) * 100 < limits.freeMemoryPercent) return 'danger'
  return used >= USED_WARN_PERCENT ? 'warn' : 'ok'
}

export function cpuLevel(percent: number | null): Level {
  return percent === null ? 'ok' : usedLevel(percent)
}

/** Whether stop-all and turning off end this row: everything but a chat the remote's own app holds. */
export function endable(row: OverviewRow): boolean {
  return row.held !== 'app'
}

const KINDS: readonly string[] = ['job', 'session', 'run', 'terminal']
const STOPS: readonly string[] = ['runs-stop', 'sessions-stop', 'consoles-stop', 'terminals-close']
const BYS: readonly string[] = ['you', 'other', 'runtime']
const CHECK_IDS: readonly string[] = ['disk', 'agents', 'service', 'terminal', 'settings', 'accounts', 'sandbox', 'version', 'media', 'memory', 'worktrees', 'login', 'port', 'network']
const STATUSES: readonly string[] = ['ok', 'warn', 'fail', 'skipped']

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const amountOrNull = (v: unknown): v is number | null => v === null || amount(v)

function rowOf(v: unknown): OverviewRow | null {
  const b = obj(v)
  if (!b) return null
  if (typeof b.kind !== 'string' || !KINDS.includes(b.kind)) return null
  if (typeof b.id !== 'string' || typeof b.name !== 'string') return null
  if (b.by !== null && (typeof b.by !== 'string' || !BYS.includes(b.by))) return null
  if (b.stop !== null && (typeof b.stop !== 'string' || !STOPS.includes(b.stop))) return null
  if (!amountOrNull(b.startedAt) || !amountOrNull(b.cpu) || !amountOrNull(b.memory)) return null
  return {
    kind: b.kind as OverviewRowKind,
    id: b.id,
    name: b.name,
    by: b.by as OverviewBy,
    startedAt: b.startedAt,
    cpu: b.cpu,
    memory: b.memory,
    stop: b.stop as OverviewStop | null,
    ...(b.held === 'app' ? { held: 'app' as const } : {})
  }
}

function checkOf(v: unknown): OverviewCheck | null {
  const b = obj(v)
  if (!b) return null
  if (typeof b.id !== 'string' || !CHECK_IDS.includes(b.id)) return null
  if (typeof b.status !== 'string' || !STATUSES.includes(b.status)) return null
  const params: Record<string, string | number> = {}
  const given = obj(b.params)
  if (given) for (const [k, p] of Object.entries(given)) if (typeof p === 'string' || (typeof p === 'number' && Number.isFinite(p))) params[k] = p
  return {
    id: b.id as OverviewCheckId,
    status: b.status as OverviewCheck['status'],
    ...(typeof b.code === 'string' ? { code: b.code } : {}),
    ...(given ? { params } : {})
  }
}

function toolOf(v: unknown): OverviewTool | null {
  const b = obj(v)
  return b && typeof b.name === 'string' && (b.version === null || typeof b.version === 'string') ? { name: b.name, version: b.version } : null
}

const count = (v: unknown): v is number => amount(v) && Number.isInteger(v)

/** The three limits as whole numbers. Not held to this version's ranges: the Runtime decides what it allows, and the
 *  window shows what it said. */
export function limitsRead(v: unknown): RuntimeLimits | null {
  const b = obj(v)
  if (!b) return null
  for (const key of LIMIT_KEYS) if (!count(b[key])) return null
  return { jobWorkers: b.jobWorkers as number, freeDiskGb: b.freeDiskGb as number, freeMemoryPercent: b.freeMemoryPercent as number }
}

function listOf<T>(v: unknown, one: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v)) return null
  const out: T[] = []
  for (const x of v) {
    const read = one(x)
    if (read === null) return null
    out.push(read)
  }
  return out
}

/** An overview another computer's Astera sent, rebuilt from the fields this version knows: null when a field it needs
 *  is missing or of another kind, and anything it does not know is left behind. */
export function parseOverview(body: unknown): RuntimeOverview | null {
  const b = obj(body)
  if (!b) return null
  if (!amount(b.at) || typeof b.startedAt !== 'string' || typeof b.platform !== 'string') return null
  const cpu = obj(b.cpu)
  if (!cpu || !amountOrNull(cpu.percent) || !amount(cpu.cores)) return null
  const memory = obj(b.memory)
  if (!memory || !amount(memory.total) || !amount(memory.available)) return null
  let disk: RuntimeOverview['disk'] = null
  if (b.disk !== null) {
    const d = obj(b.disk)
    if (!d || !amount(d.free) || !amount(d.total) || (d.where !== 'projects' && d.where !== 'astera')) return null
    disk = { free: d.free, total: d.total, where: d.where }
  }
  if (typeof b.jobContinuity !== 'boolean' || typeof b.appAttached !== 'boolean' || typeof b.rowUsage !== 'boolean') return null
  const counts = obj(b.counts)
  if (!counts || !amount(counts.jobs) || !amount(counts.sessions) || !amount(counts.held) || !amount(counts.runs) || !amountOrNull(counts.terminals)) return null

  const out: RuntimeOverview = {
    at: b.at,
    startedAt: b.startedAt,
    platform: b.platform,
    cpu: { percent: cpu.percent, cores: cpu.cores },
    memory: { total: memory.total, available: memory.available },
    disk,
    jobContinuity: b.jobContinuity,
    appAttached: b.appAttached,
    counts: {
      jobs: counts.jobs,
      sessions: counts.sessions,
      held: counts.held,
      runs: counts.runs,
      terminals: counts.terminals,
      ...(count(counts.coordinated) && counts.coordinated > 0 ? { coordinated: counts.coordinated } : {})
    },
    rowUsage: b.rowUsage
  }
  if (b.rows !== undefined) {
    const rows = listOf(b.rows, rowOf)
    if (!rows) return null
    out.rows = rows
  }
  if (b.more !== undefined) {
    if (!amount(b.more)) return null
    out.more = b.more
  }
  if (b.own !== undefined) {
    const own = obj(b.own)
    if (!own || !amountOrNull(own.memory)) return null
    out.own = { memory: own.memory }
  }
  if (b.checks !== undefined) {
    const checks = listOf(b.checks, checkOf)
    if (!checks) return null
    out.checks = checks
  }
  if (b.limits !== undefined) {
    const limits = limitsRead(b.limits)
    if (!limits) return null
    out.limits = limits
  }
  if (b.waiting !== undefined) {
    const waiting = obj(b.waiting)
    if (!waiting || !count(waiting.n)) return null
    // A reason a later Runtime adds reads as none, so the count still shows
    out.waiting = { n: waiting.n, hold: holdOf(waiting.hold) }
  }
  if (b.update !== undefined) {
    const update = updateOf(b.update)
    if (!update) return null
    out.update = update
  }
  if (b.tools !== undefined) {
    const tools = listOf(b.tools, toolOf)
    if (!tools) return null
    out.tools = tools
  }
  if (b.logs !== undefined) {
    const logs = obj(b.logs)
    if (!logs || !amount(logs.bytes)) return null
    out.logs = { bytes: logs.bytes }
  }
  return out
}

/** What `runtime-network` answered (remote logs and diagnosis design §5.9): the tries of the addresses this Runtime needs,
 *  one row for each that did not answer, or one for all. Null for anything else. */
export function parseNetworkChecks(body: unknown): OverviewCheck[] | null {
  const checks = listOf(obj(body)?.checks, checkOf)
  return checks !== null && checks.every((c) => c.id === 'network') ? checks : null
}

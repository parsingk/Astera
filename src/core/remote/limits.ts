// What a computer used as a remote holds back when it runs short (remote short resources design §5.1, §5.2): three
// limits a person may change, and the one decision every path that starts a Job's work agent asks. Pure: no clock,
// no disk. The Host reads the figures and asks; nothing here is persisted but the limits themselves, which sit in
// `remote-runtime.json` (`settings.ts`).

/** In whole numbers: work agents Jobs may run at once, GiB of disk kept free, percent of memory kept available. */
export interface RuntimeLimits {
  jobWorkers: number
  freeDiskGb: number
  freeMemoryPercent: number
}

export const LIMIT_DEFAULTS: RuntimeLimits = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }

/** Lowest and highest, both allowed. Zero for the disk or the memory means "never wait for that reason". */
export const LIMIT_RANGES = { jobWorkers: [1, 32], freeDiskGb: [0, 1000], freeMemoryPercent: [0, 50] } as const

export const LIMIT_KEYS = ['jobWorkers', 'freeDiskGb', 'freeMemoryPercent'] as const satisfies readonly (keyof RuntimeLimits)[]

/** The hello capability a Host that answers `runtime-limits-set` offers (design §5.5). */
export const LIMITS_CAPABILITY = 'remote.limits'

// `overview.ts` reads holds and limits with this file, so its GIB is not imported here (the two would import each
// other); `limits.test.ts` holds the two to the same figure.
const GIB = 1024 ** 3

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const inRange = (key: keyof RuntimeLimits, v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= LIMIT_RANGES[key][0] && v <= LIMIT_RANGES[key][1]

/** The keys of `raw` that are limits and read well: what a file may carry on to its next write. */
export function limitsSet(raw: unknown): Partial<RuntimeLimits> {
  const out: Partial<RuntimeLimits> = {}
  if (!isRecord(raw)) return out
  for (const key of LIMIT_KEYS) if (inRange(key, raw[key])) out[key] = raw[key]
  return out
}

/** What a file holds, read forgivingly: a value that is not a whole number in its range is its default. A
 *  hand-edited limit must never close a Runtime, so nothing here throws. */
export function limitsOf(raw: unknown): RuntimeLimits {
  return { ...LIMIT_DEFAULTS, ...limitsSet(raw) }
}

/** Whether what a Runtime holds work back for differs between two reads of its settings: whether the limits apply at
 *  all (Remote on or off), or any of the three. Work that waited for the earlier rules may start under the later. */
export function holdRulesChanged(before: { open: boolean; limits: RuntimeLimits }, after: { open: boolean; limits: RuntimeLimits }): boolean {
  return before.open !== after.open || LIMIT_KEYS.some((k) => before.limits[k] !== after.limits[k])
}

/** A change someone sent, read strictly: the first thing wrong with it as a sentence naming the range, or null. */
export function limitsProblem(patch: unknown): string | null {
  if (!isRecord(patch)) return 'the limits to change must be given as named values'
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined)
  if (keys.length === 0) return 'no limit was given to change'
  for (const key of keys) {
    if (!(LIMIT_KEYS as readonly string[]).includes(key)) return `"${key}" is not a limit; the limits are ${LIMIT_KEYS.join(', ')}`
    const k = key as keyof RuntimeLimits
    if (!inRange(k, patch[k])) return `${k} must be a whole number from ${LIMIT_RANGES[k][0]} to ${LIMIT_RANGES[k][1]}`
  }
  return null
}

/** Why new Job work is held back, with the figures that say so (bytes for the disk and the memory). `update`: the
 *  Runtime is about to change to the version installed on it (remote update design §5.4). `away`: of one Job only, whose
 *  computer handed it over and has not asked for it for a day (several-remotes design §12). */
export type Hold =
  | { why: 'update'; version: string }
  | { why: 'disk'; free: number; keep: number }
  | { why: 'memory'; total: number; available: number; keepPercent: number }
  | { why: 'limit'; limit: number; open: number }
  | { why: 'away' }

/** The code of the 409 a start that was held back answers: a wait, which the dispatch loop reads as "not now" and
 *  never as a failure or as a Host that is leaving. The reason travels beside it as `hold`. */
export const HOLDS_WORK = 'RUNTIME_HOLDS_WORK'

/** `room`: how many more work agents may start now. `Infinity` where no limit is counted. */
export type Admission = { ok: true; room: number } | { ok: false; hold: Hold }

/** What a Host measured for the gate: its limits, and the disk and memory figures as it last read them (bytes).
 *  Null for a figure it could not read. */
export interface GateFigures {
  limits: RuntimeLimits
  disk: { free: number } | null
  memory: { total: number; available: number } | null
  /** The version this Runtime is about to change to; absent while it is not. */
  update?: string
}

/** The share of memory that is available, in percent, or null when the figure says nothing. */
const availablePercent = (m: { total: number; available: number }): number | null =>
  Number.isFinite(m.total) && Number.isFinite(m.available) && m.total > 0 ? (m.available / m.total) * 100 : null

/** May one more work agent of a Job start? A change of version comes first and holds repairs and reviewers too: what
 *  it holds starts on the new version, and the sooner the running work ends the sooner that is. Then the disk is named,
 *  then the memory, then the limit: the first two of these are the ones a person must do something about. A figure that could not be read never holds work back.
 *  `open` is every work agent already running (or being started). `shortageOnly`: a repair or a reviewer of work
 *  already under way, which waits for disk and memory but is not counted against the limit. */
export function admit(a: GateFigures & { open: number; shortageOnly?: boolean }): Admission {
  const { limits } = a
  if (a.update !== undefined) return { ok: false, hold: { why: 'update', version: a.update } }
  const keep = limits.freeDiskGb * GIB
  if (a.disk !== null && limits.freeDiskGb > 0 && Number.isFinite(a.disk.free) && a.disk.free < keep)
    return { ok: false, hold: { why: 'disk', free: a.disk.free, keep } }
  const share = a.memory === null ? null : availablePercent(a.memory)
  if (a.memory !== null && share !== null && limits.freeMemoryPercent > 0 && share < limits.freeMemoryPercent)
    return {
      ok: false,
      hold: { why: 'memory', total: a.memory.total, available: a.memory.available, keepPercent: limits.freeMemoryPercent }
    }
  if (a.shortageOnly) return { ok: true, room: Infinity }
  if (a.open >= limits.jobWorkers) return { ok: false, hold: { why: 'limit', limit: limits.jobWorkers, open: a.open } }
  return { ok: true, room: limits.jobWorkers - a.open }
}

const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** A hold another computer sent, or null when it is not one. Only the fields a hold has are kept. */
export function holdOf(v: unknown): Hold | null {
  if (!isRecord(v)) return null
  if (v.why === 'disk') return amount(v.free) && amount(v.keep) ? { why: 'disk', free: v.free, keep: v.keep } : null
  if (v.why === 'memory')
    return amount(v.total) && amount(v.available) && amount(v.keepPercent)
      ? { why: 'memory', total: v.total, available: v.available, keepPercent: v.keepPercent }
      : null
  if (v.why === 'update') return typeof v.version === 'string' && v.version !== '' && v.version.length <= 64 ? { why: 'update', version: v.version } : null
  if (v.why === 'away') return { why: 'away' }
  if (v.why === 'limit') return amount(v.limit) && amount(v.open) ? { why: 'limit', limit: v.limit, open: v.open } : null
  return null
}

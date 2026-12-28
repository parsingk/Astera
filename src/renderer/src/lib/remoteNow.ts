// What "지금" draws (remote status design §7.6, §7.7, §7.9, §7.10): the words and figures the status window and the
// settings section work out from one `runtime-overview` answer, and the loop that reads it. Pure but for the loop, whose
// clock and reads are handed in, so the two screens draw the same thing from the same answer.
import type { MessageKey } from '../../../core/i18n'
import { LIMIT_RANGES, type Hold, type RuntimeLimits } from '../../../core/remote/limits'
import {
  GIB,
  OVERVIEW_CASE_CODES,
  OVERVIEW_READS,
  diskLevel,
  endable,
  gbFigure,
  gbTenths,
  memoryLevel,
  parseOverview,
  type OverviewBy,
  type OverviewCheck,
  type OverviewCheckId,
  type OverviewRow,
  type OverviewRowKind,
  type RuntimeOverview
} from '../../../core/remote/overview'
import { isHostOff } from './serverLinks'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

/** How often an open status window or settings section reads (§7.6, §7.7). */
export const NOW_POLL_MS = 5_000
/** How often the status bar reads for its warning while nothing is open (§7.12). */
export const BAR_POLL_MS = 60_000
/** The CPU a row needs, in percent of one core, to be named as the busiest (§7.6). */
export const BUSY_FROM = 50
/** How often they read while the last read failed: the pace a link that is down is pinged at, since each read of a
 *  Runtime that cannot be reached dials it. */
export const NOW_FAILED_POLL_MS = 10_000

/** The small window over the status bar's Runtime name (§7.6), as it stands with `root` in front: itself while its
 *  Runtime is the root, closed for any other root or for this computer. */
export const nowWindowFor = <W extends { runtimeId: string }>(open: W | null, root: string | null): W | null =>
  open !== null && open.runtimeId === root ? open : null

/** Ends when the window is shown again: what a loop that rested while it was hidden waits on, with no timer. */
export const windowShown = (): Promise<void> =>
  new Promise((resolve) => {
    const on = (): void => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', on)
      resolve()
    }
    document.addEventListener('visibilitychange', on)
  })

const MIB = 1024 ** 2
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** A length of time in the person's words: under a minute, minutes, hours, days. With two units the smaller one is said
 *  when it is not zero ("3시간 12분"), with one it never is. Cut, not rounded: 59 s is under a minute. */
export function spanText(ms: number, t: T, units: 1 | 2): string {
  const span = Number.isFinite(ms) && ms > 0 ? ms : 0
  if (span < MIN) return t('settings.remote.now.span.under')
  if (span < HOUR) return t('settings.remote.now.span.min', { n: Math.floor(span / MIN) })
  if (span < DAY) {
    const n = Math.floor(span / HOUR)
    const m = Math.floor((span % HOUR) / MIN)
    return units === 2 && m > 0 ? t('settings.remote.now.span.hourMin', { n, m }) : t('settings.remote.now.span.hour', { n })
  }
  const n = Math.floor(span / DAY)
  const m = Math.floor((span % DAY) / HOUR)
  return units === 2 && m > 0 ? t('settings.remote.now.span.dayHour', { n, m }) : t('settings.remote.now.span.day', { n })
}

/** Bytes as the GB figure beside "GB": one decimal below 10 GiB, whole from 10 (core `gbFigure`, which cuts). */
export function gbText(bytes: number): string {
  const gb = gbFigure(bytes)
  return gb >= 10 ? String(gb) : gb.toFixed(1)
}

/** Bytes as a row and the lines under the table say them, with the unit: whole MB below 1 GiB ("310 MB"), the GB figure
 *  from there ("2.1 GB"). Cut, as `gbText` cuts; a figure that is no size reads as nothing held. */
export function sizeText(bytes: number): string {
  const b = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  return b < GIB ? `${Math.floor(b / MIB)} MB` : `${gbText(b)} GB`
}

/** How long a row has run, by the remote's own clock: the answer's time less the row's start, both the remote's. This
 *  computer's clock is never read, so two clocks apart do not make a row a day old or not yet begun. */
export function elapsedMs(o: { at: number }, startedAt: number | null): number | null {
  return startedAt === null ? null : Math.max(0, o.at - startedAt)
}

/** The row with the highest CPU, when that is `BUSY_FROM` or more; the first of equals. */
export function busiestRow(rows: readonly OverviewRow[]): OverviewRow | null {
  let top: OverviewRow | null = null
  for (const r of rows) if (r.cpu !== null && r.cpu >= BUSY_FROM && (top === null || r.cpu > (top.cpu as number))) top = r
  return top
}

/** What a count in the small window is of: a kind of thing that runs, this app's previews, or the Job work agents that
 *  wait to start (short resources design §6). */
export type CountKind = OverviewRowKind | 'preview' | 'waiting'

/** What is running, a count per kind in the order the screens say them, a kind with none left out. `previews` is this
 *  app's own forwards to the remote, which the remote does not count. What waits comes last: it is not running. */
export function kindCounts(o: RuntimeOverview, previews: number): Array<{ kind: CountKind; n: number }> {
  const all: Array<{ kind: CountKind; n: number | null }> = [
    { kind: 'job', n: o.counts.jobs },
    { kind: 'session', n: o.counts.sessions },
    { kind: 'run', n: o.counts.runs },
    { kind: 'terminal', n: o.counts.terminals },
    { kind: 'preview', n: previews },
    { kind: 'waiting', n: o.waiting?.n ?? 0 }
  ]
  return all.flatMap((c) => (c.n !== null && c.n > 0 ? [{ kind: c.kind, n: c.n }] : []))
}

/** Why work waits, as the screens say it after the count (§6): the disk, the memory, or how many run at once. */
export function holdReason(hold: Hold, t: T): string {
  if (hold.why === 'update') return t('jobs.held.why.update')
  if (hold.why === 'away') return t('jobs.held.why.away')
  return hold.why === 'limit' ? t('jobs.held.why.limit', { n: hold.limit }) : t(hold.why === 'disk' ? 'jobs.held.why.disk' : 'jobs.held.why.memory')
}

/** What is short, in the figures its check says it with (§6): what is left of the disk, or the memory used of the whole,
 *  the used to a tenth so that the few hundred MB that matter show on a large machine. Nothing for the count of work
 *  agents, which is not a shortage. */
export function holdFigureText(hold: Hold, t: T): string | null {
  if (hold.why === 'disk') return t('settings.remote.now.diskFree', { free: gbFigure(hold.free) })
  if (hold.why === 'memory') return t('settings.remote.now.memoryOf', { used: gbTenths(hold.total - hold.available), total: gbFigure(hold.total) })
  return null
}

/** Whether a hold is a shortage (the disk or the memory), which the screens draw in the danger tone; a full count of
 *  work agents is the Runtime working as set, and is drawn plainly. */
export const holdIsShort = (hold: Hold | null | undefined): boolean => hold?.why === 'disk' || hold?.why === 'memory'

/** One of the three limits (§5.5). */
export type LimitKey = keyof RuntimeLimits

/** What was typed into a limit's field, as the number to send: a whole number inside the limit's range, written in
 *  plain digits. Null for anything else, which is never sent. */
export function limitValue(key: LimitKey, text: string): number | null {
  const typed = text.trim()
  if (!/^\d+$/.test(typed)) return null
  const n = Number(typed)
  return limitInRange(key, n) ? n : null
}

/** Whether a number is one a limit can be set to. */
export function limitInRange(key: LimitKey, n: number): boolean {
  const [min, max] = LIMIT_RANGES[key]
  return Number.isSafeInteger(n) && n >= min && n <= max
}

/** The unit a limit's value is said in ("GB", "%"), read out of the value's own text so no language needs a second
 *  key; null for a plain count. */
export function limitUnit(key: LimitKey, t: T): string | null {
  if (key === 'jobWorkers') return null
  const unit = t(key === 'freeDiskGb' ? 'settings.remote.now.limits.gb' : 'settings.remote.now.limits.percent', { n: '' }).trim()
  return unit === '' ? null : unit
}

/** What every ask for the overview carries beside what it asks for: what this version reads, so a newer Runtime sends
 *  the checks this window has words for (§7). */
export function overviewAsk(args: { rows?: boolean; checks?: boolean }): { rows?: boolean; checks?: boolean; reads: number } {
  return { ...args, reads: OVERVIEW_READS }
}

/** "시작한 곳": this PC, that computer, or another computer, which is never named (§7.13). Nothing when not known. */
export function byWord(by: OverviewBy, t: T): string {
  return by === 'you' ? t('settings.remote.now.by.you') : by === 'runtime' ? t('settings.remote.now.by.runtime') : by === 'other' ? t('serverRun.byOther') : ''
}

/** What a row's `stop` command is sent with: the id, for all four. */
export function stopArgs(row: OverviewRow): Record<string, unknown> {
  return { id: row.id }
}

/** What the wide actions end, from the counts: everything but the chats the remote's own app holds. */
const ending = (o: RuntimeOverview): Array<{ kind: OverviewRowKind; n: number }> => [
  { kind: 'job', n: o.counts.jobs },
  { kind: 'session', n: Math.max(0, o.counts.sessions - o.counts.held) },
  { kind: 'run', n: o.counts.runs },
  { kind: 'terminal', n: o.counts.terminals ?? 0 }
]
const sum = (parts: ReadonlyArray<{ n: number }>): number => parts.reduce((n, p) => n + p.n, 0)

export interface StopAllAsk {
  parts: Array<{ kind: OverviewRowKind; n: number }>
  total: number
  /** How many of the listed rows that end were started by another computer or by the remote itself. */
  others: number
}

/** What 모두 멈추기 asks first (§7.9): the counts by kind, and how many are not this computer's. */
export function stopAllAsk(o: RuntimeOverview): StopAllAsk {
  const parts = ending(o)
  return {
    parts: parts.filter((p) => p.n > 0),
    total: sum(parts),
    others: (o.rows ?? []).filter((r) => endable(r) && (r.by === 'other' || r.by === 'runtime')).length
  }
}

/** What Astera 끄기 asks first (§7.10): how many things end, and of Jobs, when there is one, whether they go on once it is
 *  turned on again (the remote's Job Continuity setting). */
export function turnOffAsk(o: RuntimeOverview): { total: number; jobs: 'resume' | 'lost' | null } {
  return { total: sum(ending(o)), jobs: o.counts.jobs > 0 ? (o.jobContinuity ? 'resume' : 'lost') : null }
}

/** 점검 at a glance (§7.7): the counts by status, a skipped check counted nowhere, the names of those that passed in the
 *  order they came, and the ones to show a block for. */
export function checkSummary(checks: readonly OverviewCheck[]): { ok: number; warn: number; fail: number; passed: OverviewCheckId[]; open: OverviewCheck[] } {
  const of = (status: OverviewCheck['status']): OverviewCheck[] => checks.filter((c) => c.status === status)
  return {
    ok: of('ok').length,
    warn: of('warn').length,
    fail: of('fail').length,
    passed: of('ok').map((c) => c.id),
    open: checks.filter((c) => c.status === 'warn' || c.status === 'fail')
  }
}

/** A check's title and line (§9.3), for a case the app has words for. Null for any other code, which a newer remote may
 *  send, and for none: the check then shows its name and status alone (§7.4). Only a code on the list makes a key. */
export function caseKeys(c: OverviewCheck): { title: MessageKey; line: MessageKey } | null {
  if (c.code === undefined || !OVERVIEW_CASE_CODES.includes(c.code)) return null
  return { title: `settings.remote.now.case.${c.code}.title` as MessageKey, line: `settings.remote.now.case.${c.code}.line` as MessageKey }
}

/** What the status bar says beside the remote's name (§7.12): only a danger, the disk before the memory, with what is
 *  left. A warning waits for the window to be opened. The danger starts where the remote's own limits put it. */
export type BarWarning = { key: 'settings.remote.now.bar.disk' | 'settings.remote.now.bar.memory'; free: string }
export function barWarning(o: RuntimeOverview): BarWarning | null {
  if (o.disk !== null && diskLevel(o.disk.free, o.limits) === 'danger') return { key: 'settings.remote.now.bar.disk', free: gbText(o.disk.free) }
  if (memoryLevel(o.memory, o.limits) === 'danger') return { key: 'settings.remote.now.bar.memory', free: gbText(o.memory.available) }
  return null
}

/** What a screen shows of the remote's status: still reading, a remote whose Astera is too old to say (§7.11), a read
 *  that failed, or the answer. */
export type NowState = { phase: 'reading' } | { phase: 'older' } | { phase: 'failed'; code: string; message: string; /** Its Astera is off, which its row says. */ off?: true } | { phase: 'ready'; overview: RuntimeOverview }

/** One `runtime-overview` reply as a state. The checks are read only now and then (§7.7), so an answer without them keeps
 *  those of `kept`, the last answer shown. An answer this app cannot read has failed: never an empty, healthy remote. */
export function nowStateOf(answer: { status: number; body: unknown }, kept?: RuntimeOverview): NowState {
  const body = typeof answer.body === 'object' && answer.body !== null ? (answer.body as Record<string, unknown>) : {}
  const code = typeof body.code === 'string' ? body.code : ''
  if (answer.status === 200) {
    const overview = parseOverview(answer.body)
    if (overview === null) return { phase: 'failed', code: '', message: '' }
    if (overview.checks !== undefined || kept?.checks === undefined) return { phase: 'ready', overview }
    // The tools and the size of the logs come with the checks, and stay with them
    return { phase: 'ready', overview: { ...overview, checks: kept.checks, ...(kept.tools ? { tools: kept.tools } : {}), ...(kept.logs ? { logs: kept.logs } : {}) } }
  }
  if (answer.status === 501 && code === 'RUNTIME_CAPABILITY_MISSING') return { phase: 'older' }
  return { phase: 'failed', code, message: typeof body.error === 'string' ? body.error : '', ...(isHostOff(code, typeof body.reason === 'string' ? body.reason : null) ? { off: true as const } : {}) }
}

/** Reads the overview now and then every `everyMs`, the turns never two at a time, resting while `paused()` (the window
 *  hidden) and reading at once when it no longer is: it waits on `resumed()` for that, with no timer of its own.
 *  `start` reads what it is given (the checks too, when a detail opens); the turns after it read the rows alone, or not
 *  even those for the status bar. `again` reads now (다시 점검, after a row's action), even while a turn's read is still
 *  out, whose answer is then dropped; the turns go on from there: one timer, never two. A read that throws is a failed
 *  state, and the loop goes on, at `failedEveryMs` until a read answers: a Runtime that cannot be reached is dialled by
 *  each read, so it is asked at the pace a link that is down is pinged at. */
export function createNowLoop(d: {
  read(args: { rows?: boolean; checks?: boolean }): Promise<{ status: number; body: unknown }>
  onState(s: NowState): void
  sleep(ms: number): Promise<void>
  paused(): boolean
  /** Ends when the window may be shown again; `paused()` is asked again then. */
  resumed(): Promise<void>
  everyMs: number
  failedEveryMs: number
}): { start(first: { rows: boolean; checks: boolean }): void; again(args: { rows: boolean; checks: boolean }): Promise<void>; stop(): void } {
  let stopped = false
  /** The chain of turns that is current: one started before the last `start` or `again` ends when it next wakes. */
  let chain = 0
  /** The read asked last: an answer to an older one is dropped, so the screen never steps back. */
  let asked = 0
  let kept: RuntimeOverview | undefined
  let rows = true
  /** Whether the read shown last failed: the next turn then comes at the slower pace. */
  let failed = false

  const read = async (args: { rows?: boolean; checks?: boolean }): Promise<void> => {
    const mine = ++asked
    const answer = await d.read(args).catch((err: unknown) => ({ status: 0, body: { error: err instanceof Error ? err.message : String(err) } }))
    if (stopped || mine !== asked) return
    const state = nowStateOf(answer, kept)
    if (state.phase === 'ready') kept = state.overview
    failed = state.phase === 'failed'
    d.onState(state)
  }
  /** Waits out a pause. False when the loop stopped or another chain took over meanwhile. */
  const shown = async (mine: number): Promise<boolean> => {
    while (!stopped && mine === chain && d.paused()) await d.resumed()
    return !stopped && mine === chain
  }
  const turns = async (mine: number): Promise<void> => {
    for (;;) {
      await d.sleep(failed ? d.failedEveryMs : d.everyMs)
      if (stopped || mine !== chain || !(await shown(mine))) return
      await read({ rows })
      if (stopped || mine !== chain) return
    }
  }
  return {
    start(first) {
      rows = first.rows
      const mine = ++chain
      void (async () => {
        if (!(await shown(mine))) return
        await read(first)
        if (!stopped && mine === chain) void turns(mine)
      })()
    },
    async again(args) {
      rows = args.rows
      const mine = ++chain
      await read(args)
      if (!stopped && mine === chain) void turns(mine)
    },
    stop() {
      stopped = true
    }
  }
}

/** The status bar's own read (§7.12): at once and then every `everyMs`, with neither rows nor checks, never while the
 *  window is hidden and never two at a time. Each answer says the warning it holds, or none; a read that failed says
 *  nothing, so what the bar shows stands until the Runtime answers again. Returns what stops it. */
export function watchBarWarning(d: {
  read(): Promise<{ status: number; body: unknown }>
  onWarning(w: BarWarning | null): void
  hidden(): boolean
  everyMs: number
}): () => void {
  let stopped = false
  let reading = false
  const look = async (): Promise<void> => {
    if (stopped || reading || d.hidden()) return
    reading = true
    try {
      const state = nowStateOf(await d.read())
      if (stopped) return
      if (state.phase === 'ready') d.onWarning(barWarning(state.overview))
      else if (state.phase === 'older') d.onWarning(null)
    } catch {
      // main was not reached: the next turn asks again
    } finally {
      reading = false
    }
  }
  void look()
  const timer = setInterval(() => void look(), d.everyMs)
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

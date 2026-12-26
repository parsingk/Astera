// What runs on a Runtime, as rows for one caller (remote status design §7.3): Job runs with work in flight, live
// sessions outside them, server runs and server shells, each with the process roots its figures are summed from, who
// asked for it as this caller may know it, and the command that ends it when this caller may end it. Pure over what
// the Host's registries and orchestration state say now.
//
// What never leaves here (§7.13): a pairing's id or name, a working folder, a command line. `by` is one of four words,
// and a row's name is one the caller's own reads (`jobs list`, `sessions list`, the run and terminal lists) already
// give it. A read-only pairing is told of no terminal at all, as it is refused `terminals-list`.

import { OVERVIEW_ROWS_MAX, SESSION_BY_HERE, type OverviewBy, type OverviewCounts, type OverviewRow } from '../../core/remote/overview'
import type { HostSession } from '../../core/orchestration/command'
import { jobNameOf } from '../../core/orchestration/jobName'
import { runIsLed, runIsRunning } from '../../core/orchestration/running'
import type { OrchState } from '../../core/orchestration/state'
import type { PtyEntry } from '../../core/host/protocol'
import type { ServerShellHeld } from '../../core/remote/serverShells'
import type { ServerRunLive } from '../runs/serverRuns'

/** Who asks. `clientId` null is this machine's own app or CLI. */
export interface OverviewCaller {
  clientId: string | null
  permission: 'read-only' | 'full-control'
}

/** A row with the pids its process tree starts from. The roots are the Host's own business: the answer drops them. */
export interface RowWithRoots extends OverviewRow {
  roots: number[]
}

/** What was recorded as "who asked" (a pairing's id, `SESSION_BY_HERE`, or nothing), as this caller may know it. */
export function byOf(recorded: string | null | undefined, caller: OverviewCaller): OverviewBy {
  if (recorded === undefined || recorded === null || recorded === '') return null
  if (recorded === SESSION_BY_HERE) return caller.clientId === null ? 'you' : 'runtime'
  return recorded === caller.clientId ? 'you' : 'other'
}

const NAME_MAX = 80

/** One line, at most 80 characters: a Job's objective can be paragraphs. */
export const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > NAME_MAX ? `${flat.slice(0, NAME_MAX - 1)}…` : flat
}

const KIND_ORDER: Record<OverviewRow['kind'], number> = { job: 0, session: 1, run: 2, terminal: 3 }

export function overviewRows(a: {
  state: OrchState
  /** Every session the Host lists, agent conversations included. */
  sessions: readonly HostSession[]
  ptys: readonly PtyEntry[]
  procs: readonly PtyEntry[]
  /** The agent process of a live agent conversation, which is in neither registry. */
  acpPid(sessionId: string): number | null
  /** When the session's process was started, in epoch ms; null when not known. */
  startedAtOf(session: HostSession): number | null
  /** Where `sessions create` was asked from, when it was noted. */
  starterOf(sessionId: string): string | undefined
  /** When this Host started, in epoch ms: a session nobody noted that began after it was started on this machine. */
  hostStartedAt: number
  /** Whether the Host holds this chat's process itself (and so can end it), rather than the machine's own app. */
  chatHeldByHost(sessionId: string): boolean
  runs: readonly ServerRunLive[]
  shells: readonly ServerShellHeld[]
  shellOpenedAt(ptyId: string): number | null
  /** The language servers' processes: the Host's own, counted with it. */
  lspPids: readonly number[]
  caller: OverviewCaller
}): { rows: RowWithRoots[]; more: number; counts: OverviewCounts; ownRoots: number[] } {
  const may = a.caller.permission === 'full-control'
  const livePid = (list: readonly PtyEntry[], id: string | undefined): number | null => {
    if (id === undefined) return null
    const e = list.find((x) => x.id === id)
    return e && e.alive ? e.pid : null
  }
  const pidOfSession = (s: HostSession): number | null => livePid(a.ptys, s.ptyId) ?? livePid(a.procs, s.procId) ?? a.acpPid(s.id)
  const sessionById = new Map(a.sessions.map((s) => [s.id, s]))
  const rootsOf = (sessionIds: Iterable<string>): number[] => {
    const out: number[] = []
    for (const id of sessionIds) {
      const s = sessionById.get(id)
      const pid = s ? pidOfSession(s) : null
      if (pid !== null && !out.includes(pid)) out.push(pid)
    }
    return out
  }

  const rows: RowWithRoots[] = []
  const inRuns = new Set<string>()

  // Job runs with work in flight, by the rule the Host counts running runs with
  const taskRun = new Map(a.state.tasks.map((t) => [t.id, t.runId]))
  for (const run of a.state.runs) {
    if (!runIsRunning(a.state, run)) continue
    const own: string[] = []
    if (run.coordinatorSessionId !== undefined) own.push(run.coordinatorSessionId)
    for (const d of a.state.dispatches) if (!d.outcome && !d.endedAt && taskRun.get(d.taskId) === run.id) own.push(d.sessionId)
    for (const id of own) inRuns.add(id)
    const job = a.state.jobs.find((j) => j.id === run.jobId)
    const made = job?.createdBy
    const startedAt = Date.parse(run.createdAt)
    rows.push({
      kind: 'job',
      id: run.id,
      name: oneLine(job ? jobNameOf(job) : run.id),
      by: byOf(made?.clientId ?? (made?.here ? SESSION_BY_HERE : undefined), a.caller),
      startedAt: Number.isFinite(startedAt) ? startedAt : null,
      cpu: null,
      memory: null,
      stop: may ? 'runs-stop' : null,
      roots: rootsOf(own)
    })
  }

  // A session a Job opened, in a run that is not running now (paused, or ended with a worker kept), is its Job's maker's
  const jobMaker = new Map<string, string | undefined>()
  for (const run of a.state.runs) {
    const made = a.state.jobs.find((j) => j.id === run.jobId)?.createdBy
    const by = made?.clientId ?? (made?.here ? SESSION_BY_HERE : undefined)
    if (run.coordinatorSessionId !== undefined) jobMaker.set(run.coordinatorSessionId, by)
    for (const d of a.state.dispatches) if (taskRun.get(d.taskId) === run.id) jobMaker.set(d.sessionId, by)
  }

  // Live sessions that belong to no running run
  let held = 0
  for (const s of a.sessions) {
    if (!s.alive || inRuns.has(s.id)) continue
    const startedAt = a.startedAtOf(s)
    // A chat's line process is held either by the Host or by this machine's own app, and the Host cannot end the
    // app's. An agent conversation (no line process, no pty) is always the Host's.
    const appHeld = s.kind === 'chat' && s.procId !== undefined && !a.chatHeldByHost(s.id)
    if (appHeld) held += 1
    // Who asked, by what was noted for it; a Job's session by its Job. With neither it was opened on this machine by
    // its own app, unless it is older than this Host (an agent conversation restored at a restart), which nobody can say
    const noted = a.starterOf(s.id) ?? (jobMaker.has(s.id) ? jobMaker.get(s.id) : startedAt !== null && startedAt >= a.hostStartedAt ? SESSION_BY_HERE : undefined)
    const pid = pidOfSession(s)
    rows.push({
      kind: 'session',
      id: s.id,
      name: oneLine(s.customTitle || s.title || s.agent?.name || s.id),
      by: byOf(noted, a.caller),
      startedAt,
      cpu: null,
      memory: null,
      stop: may && !appHeld ? 'sessions-stop' : null,
      ...(appHeld ? { held: 'app' as const } : {}),
      roots: pid === null ? [] : [pid]
    })
  }

  for (const r of a.runs) {
    const pid = livePid(a.ptys, r.ptyId)
    rows.push({ kind: 'run', id: r.runId, name: oneLine(r.configName), by: byOf(r.by, a.caller), startedAt: r.startedAt, cpu: null, memory: null, stop: may ? 'consoles-stop' : null, roots: pid === null ? [] : [pid] })
  }

  // Server shells, every owner's, for a full-control caller only: it may know that one runs, and close its own
  if (may)
    for (const h of a.shells) {
      const pid = livePid(a.ptys, h.ptyId)
      rows.push({
        kind: 'terminal',
        id: h.id,
        name: oneLine(h.title),
        by: byOf(h.owner, a.caller),
        startedAt: a.shellOpenedAt(h.ptyId),
        cpu: null,
        memory: null,
        stop: h.owner === a.caller.clientId ? 'terminals-close' : null,
        roots: pid === null ? [] : [pid]
      })
    }

  const count = (kind: OverviewRow['kind']): number => rows.filter((r) => r.kind === kind).length
  const led = a.state.runs.filter((r) => runIsLed(a.state, r)).length
  const counts: OverviewCounts = { jobs: count('job'), sessions: count('session'), held, runs: count('run'), terminals: may ? count('terminal') : null, ...(led > 0 ? { coordinated: led } : {}) }

  // Oldest first inside a kind, an unknown start last; the sort is stable, so equal starts keep the registries' order
  rows.sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || (x.startedAt ?? Infinity) - (y.startedAt ?? Infinity))
  const listed = rows.slice(0, OVERVIEW_ROWS_MAX)
  return { rows: listed, more: rows.length - listed.length, counts, ownRoots: [...a.lspPids] }
}

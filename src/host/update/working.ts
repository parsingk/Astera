// What is at work on this Runtime and what a change of version would end (remote update design §5.2). Pure over what the
// Host's registries and orchestration state say at one moment: the wait asks it every few seconds, and the overview
// shows the same answer, so a person reads what the change really waits for.

import type { HostSession } from '../../core/orchestration/command'
import { jobNameOf } from '../../core/orchestration/jobName'
import { runIsLed } from '../../core/orchestration/running'
import type { OrchState } from '../../core/orchestration/state'
import type { JobRun } from '../../core/orchestration/types'
import type { ServerShellHeld } from '../../core/remote/serverShells'
import type { UpdateEnds, WorkingItem } from '../../core/remote/update'
import { oneLine } from '../overview/rows'
import type { ServerRunLive } from '../runs/serverRuns'

/** Where a session's turn is. `prompt`: it stopped in the middle of its turn to ask for permission. */
export interface SessionTurn {
  state: 'working' | 'waiting' | 'unknown'
  prompt: boolean
}

/** How long a session whose turn cannot be read is quiet before it counts as idle: an agent CLI redraws its screen all
 *  the time it works. */
export const QUIET_OUTPUT_MS = 60_000

export function workingNow(a: {
  state: OrchState
  sessions: readonly HostSession[]
  /** The Tasks whose restart, repair or reviewer the gate holds (admission.ts). Work the gate stopped for the change is
   *  never what the change waits for, though a held repair's Dispatch is open and a held review's Task is `reviewing`. */
  heldTasks: ReadonlySet<string>
  /** Whether this Host validates the Task or is starting its review now (checks.ts): false once the reviewer runs. */
  checking(taskId: string): boolean
  turnOf(session: HostSession): SessionTurn
  lastOutputAt(ptyId: string): number | null
  runs: readonly ServerRunLive[]
  shells: readonly ServerShellHeld[]
  now: number
}): { working: WorkingItem[]; ends: UpdateEnds } {
  const live = new Map(a.sessions.filter((s) => s.alive).map((s) => [s.id, s]))
  const atWork = (s: HostSession): boolean => {
    const turn = a.turnOf(s)
    if (turn.state !== 'unknown') return turn.state === 'working' || turn.prompt
    // Not known is never idle by itself: only a screen that stopped moving says so
    const last = s.ptyId === undefined ? null : a.lastOutputAt(s.ptyId)
    return last === null || a.now - last < QUIET_OUTPUT_MS
  }

  const open = a.state.dispatches.filter((d) => !d.outcome && !d.endedAt)
  const openTasks = new Set(open.map((d) => d.taskId))
  const runWorks = (r: JobRun): boolean => {
    const lead = r.coordinatorSessionId === undefined || !runIsLed(a.state, r) ? undefined : live.get(r.coordinatorSessionId)
    if (lead !== undefined && atWork(lead)) return true
    return a.state.tasks.some(
      (t) =>
        t.runId === r.id &&
        !a.heldTasks.has(t.id) &&
        // GitHub's checks run there: the wait for them is recorded, and the next Host goes on with it
        t.ciWait === undefined &&
        // A reviewer that runs is an open Dispatch: `checking` answers only until it is there
        ((t.status === 'dispatched' || t.status === 'reviewing') && openTasks.has(t.id) || (t.status === 'validating' || t.status === 'reviewing') && a.checking(t.id) || t.recheck !== undefined)
    )
  }

  const working: WorkingItem[] = []
  for (const r of a.state.runs) {
    if (!runWorks(r)) continue
    const job = a.state.jobs.find((j) => j.id === r.jobId)
    working.push({ kind: 'job', name: oneLine(job ? jobNameOf(job) : r.id) })
  }
  // A coordinator with nothing left to lead is a session like any other: it ends with the change, and is said to
  const ofJobs = new Set([...open.map((d) => d.sessionId), ...a.state.runs.flatMap((r) => (r.coordinatorSessionId !== undefined && runIsLed(a.state, r) ? [r.coordinatorSessionId] : []))])
  let idle = 0
  for (const s of live.values()) {
    if (ofJobs.has(s.id)) continue
    if (atWork(s)) working.push({ kind: 'session', name: oneLine(s.customTitle || s.title || s.agent?.name || s.id) })
    else idle += 1
  }
  for (const r of a.runs) working.push({ kind: 'run', name: oneLine(r.configName) })
  return { working, ends: { sessions: idle, terminals: a.shells.length, coordinated: a.state.runs.filter((r) => runIsLed(a.state, r)).length } }
}

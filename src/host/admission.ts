// The Host's gate for a Job's work agent (remote short resources design §5.2, §5.3). On a computer used as a remote,
// new work of a Job waits while the disk or the memory is short, or while as many work agents run as the Runtime may
// run at once. This file reads the figures and asks the pure decision (`core/remote/limits.ts`); it starts and stops
// nothing. Nothing about waiting is stored: what is held is worked out from the state each time someone asks.
import { LIMIT_DEFAULTS, admit, type Admission, type GateFigures, type Hold, type RuntimeLimits } from '../core/remote/limits'
import { shortNote } from '../core/remote/holdText'
import { awayTasks } from '../core/orchestration/remotePlacement'
import { openWorkCount, roomIn, slotsToFill, slotsWithin } from '../core/orchestration/schedule'
import type { OrchState } from '../core/orchestration/state'
import type { Task } from '../core/orchestration/types'

export interface HostAdmission {
  /** What the command layer decides by, read before it reads the state: the limits and the two figures. Null while
   *  this computer is not used as a remote: nothing is measured and nothing is held back. */
  figures(): Promise<GateFigures | null>
  /** The dispatch loop's and recovery's question: may more start now, and how many. `shortageOnly`: a repair or a
   *  reviewer of work already under way, which waits for disk and memory but is not counted against the limit.
   *  `taskId`: whose start it is, held whatever room there is when another computer handed it over and went away. */
  ask(o?: { shortageOnly?: boolean; taskId?: string }): Promise<Admission>
  /** The limits in force, or null while this computer is not used as a remote. */
  limits(): Promise<RuntimeLimits | null>
  /** What this Host is holding back on the paths that do not go through the loop, by its Task: a lost worker's
   *  `restart`, which takes a place in its Run as a first start does, or a `check` (a repair's worker or a reviewer),
   *  which finishes work that already has one. The loop's own slots need no note: they are counted from the state. */
  note(taskId: string, kind: HeldKind): void
  clear(taskId: string): void
  /** The Tasks whose restart, repair or reviewer is held now: work this gate stopped itself (remote update design §5.2). */
  heldTasks(): ReadonlySet<string>
  /** The version this Runtime is about to change to, which holds every new work of a Job, whether or not it is used as
   *  a remote; null when it is not (remote update design §5.4). */
  setUpdate(version: string | null): void
  /** What this Runtime is short of right now, as one clause for the record of a work agent that just ended (design
   *  §5.7), or null: a full disk, else memory under what is kept. Null while this computer is not used as a remote. */
  shortNote(): Promise<string | null>
  /** What is held now and why. `held`: per Run, the work agents waiting to start. `hold`: a short disk or memory
   *  whenever there is one, since a person must act on it; the limit only while something waits for it. `away`: the Runs
   *  that would go on and wait for the computer that handed them over instead, which are in none of the counts. */
  now(): Promise<HeldNow>
}
export type HeldNow = { hold: Hold | null; held: Record<string, number>; n: number; away?: string[] }

export type HeldKind = 'restart' | 'check'

/** How long the gate waits for one of its reads (the settings, the disk, the memory): a little over what one disk read
 *  is given. Every start of a Job's work agent, the dispatch loop and the Jobs view wait on these, so a read that never
 *  comes back costs this once and then reads as a figure that cannot be told, whatever the reader behind it does. */
export const GATE_READ_BOUND_MS = 3_000

const afterMs = (ms: number, fn: () => void): (() => void) => {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => clearTimeout(timer)
}


const isOver = (t: Task): boolean => t.status === 'completed' || t.status === 'failed'

export function createHostAdmission(d: {
  /** Whether other computers may connect, and the limits, as `remote-runtime.json` has them now. */
  remote(): Promise<{ open: boolean; limits: RuntimeLimits }>
  disk(): Promise<{ free: number } | null>
  memory(): Promise<{ total: number; available: number } | null>
  state(): OrchState
  /** For a test: the timer the reads' bound runs on. Runs `fn` after `ms`; what it returns calls it off. */
  after?(ms: number, fn: () => void): () => void
  nowMs?(): number
}): HostAdmission {
  const nowMs = d.nowMs ?? Date.now
  const noted = new Map<string, HeldKind>()
  let update: string | null = null
  const after = d.after ?? afterMs

  /** A read's answer, or null when it failed or did not come back within the bound. */
  const within = <T>(read: () => Promise<T>): Promise<T | null> =>
    new Promise((resolve) => {
      const cancel = after(GATE_READ_BOUND_MS, () => resolve(null))
      const end = (answer: T | null): void => {
        cancel()
        resolve(answer)
      }
      Promise.resolve()
        .then(read)
        .then(end, () => end(null))
    })

  /** A figure or a setting that cannot be read never holds work back (design §5.2). */
  const figures = async (): Promise<GateFigures | null> => {
    const remote = await within(() => d.remote())
    // Nothing is measured where the limits do not apply: the change alone is the reason
    if (!remote || !remote.open) return update === null ? null : { limits: LIMIT_DEFAULTS, disk: null, memory: null, update }
    const [disk, memory] = await Promise.all([within(() => d.disk()), within(() => d.memory())])
    return { limits: remote.limits, disk: disk === null ? null : { free: disk.free }, memory, ...(update === null ? {} : { update }) }
  }

  return {
    figures,

    async ask(o) {
      if (o?.taskId !== undefined && awayTasks(d.state(), nowMs()).has(o.taskId)) return { ok: false, hold: { why: 'away' } }
      const f = await figures()
      if (!f) return { ok: true, room: Infinity }
      return admit({ ...f, open: openWorkCount(d.state()), ...(o?.shortageOnly ? { shortageOnly: true } : {}) })
    },

    async limits() {
      const remote = await within(() => d.remote())
      return remote && remote.open ? remote.limits : null
    },

    note: (taskId, kind) => void noted.set(taskId, kind),
    clear: (taskId) => void noted.delete(taskId),
    heldTasks: () => new Set(noted.keys()),
    setUpdate: (version) => void (update = version),

    async shortNote() {
      const f = await figures()
      return f ? shortNote(f) : null
    },

    async now() {
      const f = await figures()
      // The state is read after the figures, and nothing is awaited from here on: one picture of one moment
      const s = d.state()
      const away = awayTasks(s, nowMs())
      const awayRuns = new Set(away.size === 0 ? [] : slotsToFill(s).filter((x) => away.has(x.taskId)).map((x) => x.runId))
      for (const t of s.tasks) if (away.has(t.id) && noted.has(t.id) && t.runId !== undefined && !isOver(t)) awayRuns.add(t.runId)
      const waitsForIt = awayRuns.size > 0 ? { away: [...awayRuns] } : {}
      if (!f) return { hold: null, held: {}, n: 0, ...waitsForIt }
      const open = openWorkCount(s)
      const answer = admit({ ...f, open })
      const within = slotsWithin(s, answer.ok ? answer.room : 0, away)
      const count = (into: Record<string, number>, runId: string): void => void (into[runId] = (into[runId] ?? 0) + 1)
      const granted: Record<string, number> = {}
      for (const slot of within.slots) count(granted, slot.runId)
      const restarts: Record<string, number> = {}
      const checks: Record<string, number> = {}
      for (const [taskId, kind] of [...noted]) {
        const t = s.tasks.find((x) => x.id === taskId)
        // The caller clears its own note when the work starts; this is for a Task that ended or went another way
        if (!t || t.runId === undefined || isOver(t)) {
          noted.delete(taskId)
          continue
        }
        if (away.has(taskId)) continue
        count(kind === 'restart' ? restarts : checks, t.runId)
      }
      const held: Record<string, number> = {}
      for (const runId of new Set([...Object.keys(within.held), ...Object.keys(restarts), ...Object.keys(checks)])) {
        // A restart and a first start share the Run's own room: one place wanted by both is one work agent waiting
        const places = Math.min((within.held[runId] ?? 0) + (restarts[runId] ?? 0), Math.max(0, roomIn(s, runId) - (granted[runId] ?? 0)))
        const waiting = places + (checks[runId] ?? 0)
        if (waiting > 0) held[runId] = waiting
      }
      const n = Object.values(held).reduce((a, b) => a + b, 0)
      if (!answer.ok) return { hold: answer.hold.why === 'limit' && n === 0 ? null : answer.hold, held, n, ...waitsForIt }
      // Room for some and not for all: what is left over waits for the limit
      return { hold: n > 0 ? { why: 'limit', limit: f.limits.jobWorkers, open } : null, held, n, ...waitsForIt }
    }
  }
}

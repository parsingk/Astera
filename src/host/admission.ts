// The Host's gate for a Job's work agent (remote short resources design §5.2, §5.3). On a computer used as a remote,
// new work of a Job waits while the disk or the memory is short, or while as many work agents run as the Runtime may
// run at once. This file reads the figures and asks the pure decision (`core/remote/limits.ts`); it starts and stops
// nothing. Nothing about waiting is stored: what is held is worked out from the state each time someone asks.
import { admit, type Admission, type GateFigures, type Hold, type RuntimeLimits } from '../core/remote/limits'
import { openWorkCount, slotsWithin } from '../core/orchestration/schedule'
import type { OrchState } from '../core/orchestration/state'

export interface HostAdmission {
  /** What the command layer decides by, read before it reads the state: the limits and the two figures. Null while
   *  this computer is not used as a remote: nothing is measured and nothing is held back. */
  figures(): Promise<GateFigures | null>
  /** The dispatch loop's and recovery's question: may more start now, and how many. `shortageOnly`: a repair or a
   *  reviewer of work already under way, which waits for disk and memory but is not counted against the limit. */
  ask(o?: { shortageOnly?: boolean }): Promise<Admission>
  /** The limits in force, or null while this computer is not used as a remote. */
  limits(): Promise<RuntimeLimits | null>
  /** A restart, a repair or a reviewer this Host is holding back, by its Task. The loop's own slots need no note:
   *  they are counted from the state. */
  note(taskId: string): void
  clear(taskId: string): void
  /** What is held now and why. `held`: per Run, the work agents waiting to start. `hold`: a short disk or memory
   *  whenever there is one, since a person must act on it; the limit only while something waits for it. */
  now(): Promise<{ hold: Hold | null; held: Record<string, number>; n: number }>
}

const NOTHING = { hold: null, held: {}, n: 0 } as const

export function createHostAdmission(d: {
  /** Whether other computers may connect, and the limits, as `remote-runtime.json` has them now. */
  remote(): Promise<{ open: boolean; limits: RuntimeLimits }>
  disk(): Promise<{ free: number } | null>
  memory(): Promise<{ total: number; available: number } | null>
  state(): OrchState
}): HostAdmission {
  const noted = new Set<string>()

  /** A figure or a setting that cannot be read never holds work back (design §5.2). */
  const figures = async (): Promise<GateFigures | null> => {
    const remote = await d.remote().catch(() => null)
    if (!remote || !remote.open) return null
    const [disk, memory] = await Promise.all([d.disk().catch(() => null), d.memory().catch(() => null)])
    return { limits: remote.limits, disk: disk === null ? null : { free: disk.free }, memory }
  }

  return {
    figures,

    async ask(o) {
      const f = await figures()
      if (!f) return { ok: true, room: Infinity }
      return admit({ ...f, open: openWorkCount(d.state()), ...(o?.shortageOnly ? { shortageOnly: true } : {}) })
    },

    async limits() {
      const remote = await d.remote().catch(() => null)
      return remote && remote.open ? remote.limits : null
    },

    note: (taskId) => void noted.add(taskId),
    clear: (taskId) => void noted.delete(taskId),

    async now() {
      const f = await figures()
      if (!f) return { ...NOTHING, held: {} }
      // The state is read after the figures, and nothing is awaited from here on: one picture of one moment
      const s = d.state()
      const open = openWorkCount(s)
      const answer = admit({ ...f, open })
      const held = { ...slotsWithin(s, answer.ok ? answer.room : 0).held }
      for (const taskId of [...noted]) {
        const t = s.tasks.find((x) => x.id === taskId)
        // The caller clears its own note when the work starts; this is for a Task that ended or went another way
        if (!t || t.runId === undefined || t.status === 'completed' || t.status === 'failed') {
          noted.delete(taskId)
          continue
        }
        held[t.runId] = (held[t.runId] ?? 0) + 1
      }
      const n = Object.values(held).reduce((a, b) => a + b, 0)
      if (!answer.ok) return { hold: answer.hold.why === 'limit' && n === 0 ? null : answer.hold, held, n }
      // Room for some and not for all: what is left over waits for the limit
      return { hold: n > 0 ? { why: 'limit', limit: f.limits.jobWorkers, open } : null, held, n }
    }
  }
}

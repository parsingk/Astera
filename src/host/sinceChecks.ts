// Which finished Tasks' code changed after their checks, for the lists a phone reads (mobile results, design 3). A list is
// read at every event, so it takes what is known already: the folders whose answer is a minute old are read behind it, one
// after another, and the next list has what they said.
import { changedSince, checkedAtOf, sinceChecks } from '../core/orchestration/checkedCommit'
import type { OrchState } from '../core/orchestration/state'
import type { FolderState, Task } from '../core/orchestration/types'

/** Of the finished Runs that still can be judged, how many are looked at: the newest, which a list shows first. */
const RUNS = 20
const AGAIN_MS = 60_000

export interface SinceChecks {
  /** The Tasks of `runs` whose code is known to have changed since. */
  of(s: OrchState, runs: ReadonlySet<string>): ReadonlySet<string>
}

export function createSinceChecks(d: { read(folder: string): Promise<FolderState | null>; now(): number; log(m: string): void }): SinceChecks {
  /** What each folder said last, and when that read began and ended. A folder being read keeps what it said before. */
  const said = new Map<string, { state: FolderState | null; from: number; at: number }>()
  const waiting = new Set<string>()
  let reads = Promise.resolve()

  /** What the folder said since `checkedAt`: before it, it was not what those checks ran on. */
  const saidSince = (folder: string, checkedAt: number) => {
    const last = said.get(folder)
    return last && last.from >= checkedAt ? last : undefined
  }
  const read = (folder: string, checkedAt: number): void => {
    if (waiting.has(folder) || d.now() - (saidSince(folder, checkedAt)?.at ?? -Infinity) < AGAIN_MS) return
    waiting.add(folder)
    reads = reads.then(async () => {
      const from = d.now()
      const state = await d.read(folder).catch((e: unknown) => {
        d.log(`${folder} could not be read for the changes since its checks: ${e instanceof Error ? e.message : String(e)}`)
        return null
      })
      said.set(folder, { state, from, at: d.now() })
      waiting.delete(folder)
    })
  }

  return {
    of: (s, runs) => {
      const ended = s.runs.flatMap((r) => (r.endedAt !== undefined && runs.has(r.id) ? [{ id: r.id, endedAt: r.endedAt }] : [])).sort((a, b) => b.endedAt.localeCompare(a.endedAt))
      const tasks = new Map<string | undefined, Task[]>()
      for (const t of s.tasks) if (t.checked !== undefined) tasks.set(t.runId, [...(tasks.get(t.runId) ?? []), t])
      const changed = new Set<string>()
      let judged = 0
      for (const run of ended) {
        if (judged === RUNS) break
        const found = (tasks.get(run.id) ?? []).flatMap((t) => {
          const since = sinceChecks(s, t)
          return since ? [{ id: t.id, checkedAt: Date.parse(checkedAtOf(t)), ...since }] : []
        })
        if (found.length > 0) judged++
        for (const { id, checked, checkedAt, at } of found) {
          if ('folder' in at) read(at.folder, checkedAt)
          const now = 'folder' in at ? saidSince(at.folder, checkedAt)?.state : at
          if (now && changedSince(checked, now)) changed.add(id)
        }
      }
      return changed
    }
  }
}

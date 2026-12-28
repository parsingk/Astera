// R3 gap 1 (2026-12-22 design): which remote workers started waiting on a person between two replies of the remote Jobs
// poll, so the app notifies once for each wait. A Runtime pushes nothing to this app, so the poll is the only witness.
import type { JobRow, JobTask, OrchSnapshot } from '../../../core/types'

const tasksOf = (runs: readonly JobRow[]): JobTask[] => runs.flatMap((r) => [...r.tasks, ...tasksOf(r.children ?? [])])
const waitKey = (t: JobTask): string => `${t.id}\0${t.sessionId}`

/** The Tasks waiting in `next` that were not waiting, in the same session, in `prev`. The first reply (`prev` null) is a
 *  baseline, and an offline reply (the Runtime's last list, kept by main) announces nothing. A wait that only changed
 *  kind is the same wait. */
export function newWaits(prev: OrchSnapshot | null, next: OrchSnapshot): Array<{ sessionId: string; title: string }> {
  if (prev === null || next.runtime?.offline === true) return []
  const before = new Set(tasksOf(prev.runs).filter((t) => t.needsPerson).map(waitKey))
  return tasksOf(next.runs)
    .filter((t) => t.needsPerson && t.sessionId !== undefined && !before.has(waitKey(t)))
    .map((t) => ({ sessionId: t.sessionId!, title: t.title }))
}

/** What the next comparison starts from: an offline reply leaves the last answered one, so a wait it repeats is not
 *  announced again when the Runtime answers. */
export const nextBaseline = (prev: OrchSnapshot | null, next: OrchSnapshot): OrchSnapshot | null => (next.runtime?.offline === true ? prev : next)

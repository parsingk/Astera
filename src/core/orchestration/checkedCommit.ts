// The commit a Task's checks ran on, and whether the code went on since (mobile results, design 3). The record is made
// with the round's verdict (exec/validation.ts); here is what it may be compared with, which is not everything:
//
// - The project's own folder is never judged: it moves on with other work, and every result there would soon read as out
//   of date. This is the rule changed files already follow.
// - A folder a later attempt began in is compared as that attempt found it, not as it left it.
// - A folder Astera may have merged other work of the Run into is not judged. That merge moves the commit, nobody changed
//   what was checked, and the two cannot be told apart here.
import { isSamePath } from '../files/tree'
import { runRootOf } from './integrate'
import type { OrchState } from './state'
import type { Dispatch, FolderState, Task } from './types'

/** When the last of its checks ended; empty while none has. */
export const checkedAtOf = (task: Pick<Task, 'checks'>): string => (task.checks ?? []).reduce((last, c) => (c.endedAt !== undefined && c.endedAt > last ? c.endedAt : last), '')

/** Where to look: a folder as it is now, or a commit already recorded. Null when nothing can be said. */
export function sinceChecks(s: Pick<OrchState, 'jobs' | 'runs' | 'tasks' | 'dispatches'>, task: Task): { checked: FolderState; at: { folder: string } | { head: string } } | null {
  const { checked } = task
  const run = s.runs.find((r) => r.id === task.runId)
  const checkedAt = checkedAtOf(task)
  if (checked === undefined || run === undefined || checkedAt === '') return null
  const works = s.dispatches.filter((d) => !d.review)
  const inOrder = (a: Dispatch, b: Dispatch): number => a.startedAt.localeCompare(b.startedAt)
  const mine = works.filter((d) => d.taskId === task.id && d.startedAt <= checkedAt).sort(inOrder).at(-1)
  if (mine === undefined || mine.remote !== undefined) return null
  const folder = mine.cwd
  const job = s.jobs.find((j) => j.id === run.jobId)
  if (job === undefined || isSamePath(folder, job.cwd)) return null

  const inRun = new Map(s.tasks.filter((t) => t.runId === run.id).map((t) => [t.id, t]))
  const here = (d: Dispatch): boolean => d.remote === undefined && isSamePath(d.cwd, folder)
  const next = works.filter((d) => d.startedAt > checkedAt && here(d)).sort(inOrder)[0]
  if (next !== undefined && !inRun.has(next.taskId)) return null
  if (next !== undefined || isSamePath(folder, runRootOf(run, job))) {
    // What the Task was built on was merged before it began (integrate.ts); what it was not may be merged at any later start
    const under = new Set([task.id])
    for (const id of under) for (const d of inRun.get(id)?.deps ?? []) under.add(d)
    if (works.some((d) => inRun.has(d.taskId) && !under.has(d.taskId) && !here(d))) return null
  }
  if (next === undefined) return { checked, at: { folder } }
  return next.git?.base === undefined ? null : { checked, at: { head: next.git.base } }
}

/** Another commit, or a folder that was clean at the check and is not now. One that already held edits then is told by its
 *  commit alone, and so is one git could not tell of. */
export const changedSince = (checked: FolderState, now: { head: string; clean?: boolean | null }): boolean =>
  now.head !== checked.head || (checked.clean === true && now.clean === false)

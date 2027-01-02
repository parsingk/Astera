// What the app's completion block shows of one Task: why it stands where it does (completion.ts), what its checks ran on
// and where that folder is now, and whether they can be run again from here (mobile results, designs 3 and 4).
import { changedSince, sinceChecks } from './checkedCommit'
import { completionDetailOf, type CompletionView } from './completion'
import { planRecheck } from './recheck'
import type { OrchState } from './state'
import type { FolderState } from './types'

/** What is asked of the computer the Task's folder is on. */
export interface CompletionHere {
  now: string
  folderExists(p: string): boolean
  folderState(p: string): Promise<FolderState | null>
}

/**
 * The Task's view, or null when there is nothing to say of it: no check, no finding, nothing to run again. **It must be
 * the Run's own Task**: a caller proves only that the Run is its project's, and a Task of another Run answers as one that
 * is not there. `here`: absent for a Task another Runtime keeps, whose folder is not on this computer.
 */
export async function completionViewOf(s: OrchState, runId: string, taskId: string, here?: CompletionHere): Promise<CompletionView | null> {
  const task = s.tasks.find((t) => t.id === taskId && t.runId === runId)
  if (!task) return null
  const since = here ? sinceChecks(s, task) : null
  const now = since && ('head' in since.at ? since.at : await here!.folderState(since.at.folder))
  const more = {
    ...(since && now ? { commit: { checked: since.checked.head, now: now.head, changed: changedSince(since.checked, now) } } : {}),
    ...(task.recheck !== undefined ? { recheck: task.recheck } : {}),
    ...(task.recheckFailed !== undefined ? { recheckFailed: task.recheckFailed } : {}),
    ...(here && planRecheck(s, taskId, here.now, here).ok ? { recheckMay: true as const } : {})
  }
  const detail = completionDetailOf(task)
  if (detail === null && Object.keys(more).length === 0) return null
  return { ...(detail ?? { taskId, checks: [], blockingIssues: [], otherIssueCount: 0, suspiciousFiles: [], policyChanged: false }), ...more }
}

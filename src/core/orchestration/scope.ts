import type { OrchState } from './state'

/** Who asks, as the collaboration reads see it, decided from Host state and never from what the caller says of itself.
 *  A person (the app, the SDK, a person's own shell) is bound by nothing here. An agent's `runIds` are the Runs it works
 *  on: it coordinates one (`coordinatorSessionId`, `externalCoordinatorSessionId`) or holds a Dispatch in it. `worker`
 *  is set when it holds a Dispatch in any Run: only a worker is held to its own Runs (ADR-UA-11: a plain agent session
 *  and a coordinator read as before). */
export type CallerScope =
  | { kind: 'person' }
  | { kind: 'agent'; sessionId: string; runIds: ReadonlySet<string>; worker: boolean }

export function callerScopeOf(s: OrchState, caller: { sessionId: string; agent: boolean }): CallerScope {
  if (!caller.agent) return { kind: 'person' }
  const sessionId = caller.sessionId
  const runIds = new Set<string>()
  let worker = false
  if (sessionId !== '') {
    for (const r of s.runs) if (r.coordinatorSessionId === sessionId || r.externalCoordinatorSessionId === sessionId) runIds.add(r.id)
    for (const d of s.dispatches) {
      if (d.sessionId !== sessionId) continue
      worker = true
      const task = d.taskId === undefined ? undefined : s.tasks.find((t) => t.id === d.taskId)
      if (task?.runId !== undefined) runIds.add(task.runId)
    }
  }
  return { kind: 'agent', sessionId, runIds, worker }
}

/** Whether this caller is held to its own Runs: a worker, and only a worker. */
export const scopeBinds = (scope: CallerScope): boolean => scope.kind === 'agent' && scope.worker

/** Whether the Run is one the caller may read. A person may read any; an agent, those in its `runIds`. */
export const runInScope = (scope: CallerScope, runId: string): boolean => scope.kind === 'person' || scope.runIds.has(runId)

/** Whether the Task is in a Run the caller may read. A Task that is not there is in no Run. */
export function taskInScope(s: OrchState, scope: CallerScope, taskId: string): boolean {
  if (scope.kind === 'person') return true
  const task = s.tasks.find((t) => t.id === taskId)
  return task?.runId !== undefined && scope.runIds.has(task.runId)
}

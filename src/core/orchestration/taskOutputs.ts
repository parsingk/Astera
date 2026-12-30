// What a Task's attempts left in their work folders, as the state tells it (Mobile M3d design §2, §3). The files themselves are
// read by core/files/resultFiles.ts, on the machine that has them.
import { isSamePath } from '../files/tree'
import type { OutputSpan } from '../files/resultFiles'
import { dispatchRevision } from './collabResult'
import type { OrchState } from './state'
import { revisionOf, type Dispatch, type RemoteWork, type Task } from './types'

/** The folders attempts ran in that no attempt names once some are deleted. */
export function foldersLetGo(prev: OrchState, next: OrchState): string[] {
  if (next.dispatches.length >= prev.dispatches.length) return []
  const cwds = (s: OrchState): string[] => [...new Set(s.dispatches.map((d) => d.cwd).filter((c) => !!c))]
  const named = cwds(next)
  return cwds(prev).filter((c) => !named.some((n) => isSamePath(n, c)))
}

const UNDER_WAY: ReadonlySet<Task['status']> = new Set(['dispatched', 'validating', 'reviewing'])

/** Where the results of a Task's revision are and when they were written: the folder of its last attempt, from when that
 *  revision's work in it began until its last attempt, check and review ended. The current revision by default, or the one
 *  before it that was tried where it has not begun; `all` is every one, for work another computer handed over: its rounds here
 *  are one attempt there. `away`: that attempt ran on another computer, which has them. Null where nothing was tried. */
export function outputSpan(task: Task, dispatches: readonly Dispatch[], revision: 'all'): OutputSpan | null
export function outputSpan(task: Task, dispatches: readonly Dispatch[], revision?: number): OutputSpan | { away: RemoteWork } | null
export function outputSpan(task: Task, dispatches: readonly Dispatch[], revision?: number | 'all'): OutputSpan | { away: RemoteWork } | null {
  const all = dispatches.filter((d) => d.taskId === task.id).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
  const work = all.filter((d) => !d.review)
  const asked = typeof revision === 'number' ? revision : work.length > 0 ? dispatchRevision(work.at(-1)!) : 0
  const ofIt = (d: Dispatch): boolean => revision === 'all' || dispatchRevision(d) === asked
  const tries = work.filter(ofIt)
  const last = tries.at(-1)
  if (last?.remote && revision !== 'all') return { away: last.remote }
  if (!last?.cwd) return null
  const first = tries.find((d) => !d.remote && isSamePath(d.cwd, last.cwd))!
  const span = { folder: last.cwd, since: Date.parse(first.startedAt), ...(first.git?.base !== undefined ? { base: first.git.base } : {}) }
  const next = work.find((d) => dispatchRevision(d) > asked)
  if (next) return { ...span, until: Date.parse(next.startedAt) }
  const current = asked === revisionOf(task)
  if (!last.endedAt || (current && UNDER_WAY.has(task.status))) return span
  const ends = [...all.filter(ofIt), ...(current ? (task.checks ?? []) : [])].flatMap((x) => (x.endedAt ? [Date.parse(x.endedAt)] : []))
  return { ...span, until: Math.max(...ends) }
}

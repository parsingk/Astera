// What the state remembers of work on another computer (several-remotes design §7, §12): here, the remotes that are still to be
// told that an attempt is over; on the remote, the work orders it was handed. Pure, like every rule of this folder.
import type { OrchState } from './state'
import type { Dispatch, JobRun } from './types'

const isOpen = (d: Dispatch | undefined): boolean => d !== undefined && !d.outcome && !d.endedAt

/** One work order this computer was handed by a paired one. It outlives the Job that carries it out, so the same order is
 *  never carried out twice and a stop that came before its start is remembered. */
export type PlacementEntry = NonNullable<OrchState['placements']>[number]

export const placementOf = (s: OrchState, key: string): PlacementEntry | undefined => s.placements?.find((p) => p.key === key)

/** `next` with a stop owed to its remote for each attempt this commit closed or deleted, whoever closed it: the remote may
 *  still be working on it, or holds its worktree and its result until it is told. Every commit goes through here, so no way of
 *  closing an attempt can forget it. The driver (exec/remoteWork.ts) tells the remote and takes the entry away.
 *
 *  `fromApp`: the state came whole from the app, whose copy may be older than these records or not know them at all. They are
 *  the Host's, so the ones before are kept. The same state back when nothing moved. */
export function stampRemoteWork(prev: OrchState, next: OrchState, now: string, o: { fromApp?: boolean } = {}): OrchState {
  let s = next
  if (o.fromApp && (next.owedStops !== prev.owedStops || next.placements !== prev.placements)) {
    const { owedStops: _owed, placements: _placed, ...rest } = next
    s = { ...rest, ...(prev.owedStops ? { owedStops: prev.owedStops } : {}), ...(prev.placements ? { placements: prev.placements } : {}) }
  }
  if (prev.dispatches === next.dispatches) return s
  const over = prev.dispatches.filter(
    (d) => d.remote !== undefined && isOpen(d) && !isOpen(next.dispatches.find((x) => x.id === d.id)) && !s.owedStops?.some((o2) => o2.key === d.remote?.key)
  )
  if (over.length === 0) return s
  return { ...s, owedStops: [...(s.owedStops ?? []), ...over.map((d) => ({ runtimeId: d.remote!.runtimeId, key: d.remote!.key, at: now }))] }
}

/** When the clean-up may start counting for a finished Run: null while it is another computer's work whose result was not
 *  taken yet, else when it was taken or the work was stopped. `undefined` for every other Run, whose own times decide. */
export function placedRunSettledAt(s: OrchState, run: JobRun): string | null | undefined {
  const mark = s.jobs.find((j) => j.id === run.jobId)?.placed
  const entry = mark && placementOf(s, mark.key)
  if (!entry) return undefined
  return entry.releasedAt ?? entry.stoppedAt ?? null
}

/** `s` without the work orders that are settled longer ago than `cutoffMs` and whose Job is gone. */
export function pruneOrders(s: OrchState, cutoffMs: number): OrchState {
  if (!s.placements || s.placements.length === 0) return s
  const kept = s.placements.filter((p) => {
    const settled = p.releasedAt ?? p.stoppedAt
    return settled === undefined || Date.parse(settled) > cutoffMs || s.jobs.some((j) => j.id === p.jobId)
  })
  return kept.length === s.placements.length ? s : { ...s, placements: kept }
}

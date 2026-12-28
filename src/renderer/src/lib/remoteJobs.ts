// The pure half of the Jobs view on a remote Runtime (remote runtime design Phase 6): what its two selectors offer, and
// what an unreachable Runtime says. A Runtime that cannot be reached shows what it last showed and says its Jobs may
// still be running: a network loss never fails a Job (§1.2), so the screen must not say so either.
import type { OrchSnapshot, RuntimeView } from '../../../core/types'
import { findRun } from '../../../core/orchestration/snapshot'
import { holdOf, type Hold } from '../../../core/remote/limits'

/** The runtime selector's value for this computer's own Host. */
export const LOCAL = 'local'

type T = (key: never, params?: Record<string, string | number>) => string
const tt = (t: T) => t as (k: string, p?: Record<string, string | number>) => string

export const isRemoteRuntime = (runtimeId: string): boolean => runtimeId !== LOCAL

/** A Runtime that did not answer the last time this app asked it is marked in the choice (review minor). */
export function runtimeOptions(paired: Array<{ runtimeId: string; name: string; offline?: boolean | null }>, t: T): Array<{ value: string; label: string }> {
  return [
    { value: LOCAL, label: tt(t)('jobs.runtime.local') },
    ...paired.map((r) => ({ value: r.runtimeId, label: r.offline === true ? tt(t)('jobs.runtime.optionOffline', { name: r.name }) : r.name }))
  ]
}

/** Whether the remote list may be asked: the view is open, a paired Runtime is chosen, and the project is that
 *  Runtime's own. In the commit that switches Runtimes the project is still the last one's (review minor). */
export function remotePollReady(a: { runtimeId: string; project: string | null; projectFor: string | null; disconnected?: boolean }): boolean {
  // Nothing is asked of a Runtime this computer disconnected from (remote status design §7.8)
  return isRemoteRuntime(a.runtimeId) && a.project !== null && a.projectFor === a.runtimeId && a.disconnected !== true
}

/** The remote Jobs poll's interval while the window is hidden (R3 gap 1): slower, never stopped, so a worker that starts
 *  waiting on a person is still heard. Shown, it is App's REMOTE_JOBS_POLL_MS. */
export const REMOTE_JOBS_HIDDEN_POLL_MS = 15_000

/** What a remote detail is asked again on: its own row and whether the Runtime answers, not every poll's new
 *  snapshot (review minor: each poll asked the Runtime's whole state and timeline again). */
export function remoteDetailKey(snapshot: OrchSnapshot | null, runId: string): string {
  if (snapshot === null) return 'none'
  return JSON.stringify([findRun(snapshot, runId) ?? null, snapshot.runtime?.offline ?? false])
}

export function projectOptions(projects: Array<{ id: string; name: string | null; path: string | null }>, t: T): Array<{ value: string; label: string }> {
  return projects.map((p) => ({ value: p.id, label: p.id === 'unregistered' ? tt(t)('jobs.runtime.unregistered') : (p.name ?? p.path ?? p.id) }))
}

/** The line over an unreachable Runtime's Jobs, or null while it answers. `disconnected`: this computer disconnected from
 *  it (remote status design §7.8), said in the place of "does not answer" whatever was last read. */
export function offlineNote(
  view: RuntimeView | undefined,
  name: string,
  lastSeenAt: string | null,
  t: T,
  when: (iso: string) => string,
  disconnected = false
): string | null {
  if (disconnected) return tt(t)('settings.remote.now.disconnected.band', { name })
  if (!view?.offline) return null
  const head = tt(t)('jobs.runtime.offline', { name })
  return lastSeenAt ? `${head} ${tt(t)('jobs.runtime.lastSeen', { at: when(lastSeenAt) })}` : head
}

/** The folder a new Job on a paired Runtime is made in: its project's own path there. null for "Unregistered folders"
 *  (no folder to make one in) or a project it does not list (Phase 7). Never a path on this computer. */
export function remoteNewJobFolder(projects: Array<{ id: string; path: string | null }> | null, projectKey: string | null): string | null {
  return projects?.find((p) => p.id === projectKey && p.id !== 'unregistered')?.path ?? null
}

/** Why control is off on a paired Runtime: a read-only pairing, or a level this app does not know (the Runtime
 *  reads that as read only too, controllerGate). null when the pairing is full-control (Phase 7). */
export function controlReason(permission: string | undefined, t: T): string | null {
  return permission === 'full-control' ? null : tt(t)('jobs.runtime.readOnlyReason')
}

/** Whether an open detail closes because its Run is not in the list. A paired Runtime's list is read, not pushed, so
 *  a Run just made there is missing until the next read: its detail closes only once the Run was seen and then went.
 *  This computer's list is pushed, so a missing Run is gone (the local rule, unchanged). */
export function detailRunGone(a: { remote: boolean; found: boolean; seen: boolean }): boolean {
  if (a.found) return false
  return a.remote ? a.seen : true
}

/** Whether an open detail closes because the Jobs view left the screen (G8 demo): another sidebar view opened, or the
 *  sidebar collapsed. The view's snapshot is cleared then (App's subscription effect), so a detail left open would draw a
 *  Run it cannot find — no title, graph or GitHub block. */
export function detailOffScreen(a: { jobsOpen: boolean; sidebarOpen: boolean }): boolean {
  return !a.jobsOpen || !a.sidebarOpen
}

/** What a paired Runtime's Jobs answer says of work it holds back (short resources design §6), read as another
 *  computer's words: a hold this version can read, and how many work agents wait per Run, a count that is no count left
 *  out. Nothing from an answer kept from before the Runtime went out of reach, which says nothing of now. */
export function remoteHold(snapshot: OrchSnapshot | null): { hold: Hold | null; held: Record<string, number> | undefined; away?: string[] } {
  if (snapshot === null || snapshot.runtime?.offline === true) return { hold: null, held: undefined }
  const raw: unknown = snapshot.held
  const counts =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? Object.entries(raw as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isSafeInteger(e[1]) && e[1] > 0)
      : []
  const away = Array.isArray(snapshot.away) ? (snapshot.away as unknown[]).filter((x): x is string => typeof x === 'string') : []
  return { hold: holdOf(snapshot.hold), held: counts.length > 0 ? Object.fromEntries(counts) : undefined, ...(away.length > 0 ? { away } : {}) }
}

// What a Task's attempts left in their work folders, as the state tells it (Mobile M3d design §2, §3). The files themselves are
// read by core/files/resultFiles.ts, on the machine that has them.
import { isSamePath } from '../files/tree'
import type { OrchState } from './state'

/** The folders attempts ran in that no attempt names once some are deleted. */
export function foldersLetGo(prev: OrchState, next: OrchState): string[] {
  if (next.dispatches.length >= prev.dispatches.length) return []
  const cwds = (s: OrchState): string[] => [...new Set(s.dispatches.map((d) => d.cwd).filter((c) => !!c))]
  const named = cwds(next)
  return cwds(prev).filter((c) => !named.some((n) => isSamePath(n, c)))
}

// The project a session is in, for whoever is told of a session by its project: a paired phone, and the public event log.
import { isPathWithin } from '../files/tree'
import type { WorktreeInfo } from '../types'
import { projectOfSession, type HostSession } from './command'
import { findProjectContaining } from './projects'
import type { OrchState } from './state'

/** A session's project, by its id: its Job's, else the one whose root is nearest above its folder. A worktree is the
 *  repository it was made from, wherever it lies, also inside another project's folder. `s` is the whole state. */
export function sessionProjectId(s: OrchState, session: Pick<HostSession, 'id' | 'cwd'>, worktrees: readonly Pick<WorktreeInfo, 'path' | 'repoPath'>[]): string | undefined {
  const { cwd } = session
  const tree = cwd === null ? undefined : worktrees.filter((w) => isPathWithin(w.path, cwd)).sort((a, b) => b.path.length - a.path.length)[0]
  const root = tree && findProjectContaining(s, cwd as string)?.path
  // A project registered inside the worktree is nearer than the worktree is
  const nearer = tree !== undefined && root !== undefined && isPathWithin(tree.path, root)
  return projectOfSession(s, tree && !nearer ? { ...session, cwd: tree.repoPath } : session)?.id
}

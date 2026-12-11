import type { Message } from '../../../core/i18n'
import { isCancelled } from './worktreeErrors'

export type AgentFolder =
  | { kind: 'ready'; cwd: string; worktreeName: string | null }
  | { kind: 'cancelled' }
  | { kind: 'failed'; raw: string }

/** What worktrees.create resolves with, as far as this needs. The warnings are the real Message type (a
 *  MessageKey, not a bare string) so a caller can hand them straight to t(). */
export interface WorktreeCreated {
  info: { path: string; name: string }
  warnings: ReadonlyArray<Message>
}

/** The folder an agent session starts in: the project folder as it is, or a new worktree made for it. A
 *  cancelled creation (rolled back, asked for) is told apart from a failed one. */
export async function prepareAgentFolder(o: {
  cwd: string
  worktree: { repoRoot: string; name: string; baseRef: string; opId?: string } | null
  create: (opts: {
    repoPath: string
    name?: string
    baseRef?: string
    opId?: string
  }) => Promise<WorktreeCreated>
  onWarning: (w: Message) => void
  onCreated: () => void
}): Promise<AgentFolder> {
  if (!o.worktree) return { kind: 'ready', cwd: o.cwd, worktreeName: null }
  const { repoRoot, name, baseRef, opId } = o.worktree
  try {
    const created = await o.create({
      repoPath: repoRoot,
      name: name.trim() || undefined,
      baseRef: baseRef.trim() || undefined,
      opId
    })
    created.warnings.forEach((w) => o.onWarning(w))
    o.onCreated()
    return { kind: 'ready', cwd: created.info.path, worktreeName: created.info.name }
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return isCancelled(raw) ? { kind: 'cancelled' } : { kind: 'failed', raw }
  }
}

/** The words for a start that failed after its worktree was made: the worktree is kept, and the text says so. */
export function agentStartFailureText(
  message: string,
  worktreeName: string | null,
  t: (key: 'session.spawn.failedWorktreeKept', p: { message: string; name: string }) => string
): string {
  return worktreeName === null ? message : t('session.spawn.failedWorktreeKept', { message, name: worktreeName })
}

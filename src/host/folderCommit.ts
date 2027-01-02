// The folder's commit and whether it holds changes that are in no commit (PE-B part 2), read by the Host when a
// completion check is asked: the commit is handed to the plugin, and a result naming a revision is judged against both
// (core/orchestration/pluginChecks.ts judgeRevision). Read again at each ask: the commit an attempt recorded is written
// after an asynchronous read and is absent for a lifecycle Task, so it cannot stand in (spec "the current commit is
// read when Astera asks").
import type { FolderState } from '../core/orchestration/types'
import { git } from '../core/worktrees/git'

/** One git read's limit: CHECK_ASK_OVERHEAD_MS counts two of them in a row. */
export const FOLDER_READ_MS = 30_000
const COMMIT = /^[0-9a-f]{40,64}$/

/** HEAD's commit in `root`, lower case, or null when it cannot be read (not a repository, no commit yet, git failed). */
export async function folderHead(root: string): Promise<string | null> {
  const r = await git(['rev-parse', 'HEAD'], { cwd: root, timeoutMs: FOLDER_READ_MS })
  const head = r.ok ? r.stdout.trim().toLowerCase() : ''
  return COMMIT.test(head) ? head : null
}

/** Whether the working tree `root` is in holds nothing outside its commit: no tracked change and no untracked file that
 *  is not ignored, anywhere in it (a Task folder inside a larger repository counts the whole tree). Null when it cannot
 *  be read. `--no-optional-locks` so the read never takes `index.lock` beside a worker's own git. */
export async function folderClean(root: string): Promise<boolean | null> {
  const r = await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], { cwd: root, timeoutMs: FOLDER_READ_MS, trim: false })
  if (!r.ok) return null
  return r.stdout.trim() === ''
}

/** Both of `root`, or null when it is at no commit git can name. */
export async function folderState(root: string): Promise<FolderState | null> {
  const [head, clean] = await Promise.all([folderHead(root), folderClean(root)])
  return head === null ? null : { head, clean }
}

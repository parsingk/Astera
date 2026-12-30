// Whether git has a file of a work folder as it is now, and since when (Mobile M3d design §2.2): the pictures a checkout or a
// merge wrote are no result of the work done there, one it committed is, and one no commit has is lost with the folder.
import { foldPathCase } from '../files/paths'
import { git } from '../worktrees/git'

/** `base`: as the work found it. `commit`: as a commit made since has it. `none`: only the folder has it. */
export type Held = 'base' | 'commit' | 'none'

/** Answers for paths from `folder`, with `/`. With no `base`, or one git does not know, whatever a commit has counts as found
 *  there; where git cannot read the folder at all, no commit has anything. */
export async function heldIn(folder: string, base?: string): Promise<(rel: string) => Held> {
  const read = async (args: string[]): Promise<Set<string> | null> => {
    const r = await git(args, { cwd: folder, trim: false })
    return r.ok ? new Set(r.stdout.split('\0').map((p) => foldPathCase(p))) : null
  }
  const NAMES = ['diff', '--no-ext-diff', '--no-renames', '--name-only', '--relative', '-z']
  // Not one diff of the folder against HEAD: without its write to the index it names a file whose time alone changed
  // (measured, git 2.45), and with it an agent's `git add` there may meet the lock
  const [tracked, changed, staged, since] = await Promise.all([
    read(['ls-files', '-z']),
    read(['ls-files', '-m', '-z']),
    read([...NAMES, '--cached', 'HEAD', '--']),
    base === undefined ? null : read([...NAMES, base, 'HEAD', '--'])
  ])
  return (rel) => {
    const p = foldPathCase(rel)
    if (!tracked?.has(p) || !changed || changed.has(p) || !staged || staged.has(p)) return 'none'
    return since?.has(p) ? 'commit' : 'base'
  }
}

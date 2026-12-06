// @ts-check
// A run's identity (PE-06): the commit the folder was on and whether it had uncommitted changes, recorded with the
// run so a result can be told apart from the code it is shown beside. Read without git's optional locks, so a status
// beside an agent's `git add` never takes index.lock from it.

export const GIT_TIMEOUT_MS = 12_000

/**
 * @param {import('./process.mjs').Runner} git
 * @param {string} folder
 * @returns {Promise<{ commit: string | null, dirty: boolean | null, why?: 'not-git' | 'no-git' | 'failed' }>}
 */
export async function identity(git, folder) {
  const head = await git.run(['rev-parse', 'HEAD'], { timeoutMs: GIT_TIMEOUT_MS, cwd: folder })
  if (head.failure === 'not-found') return { commit: null, dirty: null, why: 'no-git' }
  const commit = head.stdout.trim()
  if (head.code !== 0 || !/^[0-9a-f]{40,64}$/.test(commit))
    return { commit: null, dirty: null, why: /not a git repository/i.test(head.stderr) ? 'not-git' : 'failed' }
  const status = await git.run(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--', '.'], { timeoutMs: GIT_TIMEOUT_MS, cwd: folder })
  if (status.code !== 0) return { commit, dirty: null, why: 'failed' }
  return { commit, dirty: status.stdout.trim() !== '' }
}

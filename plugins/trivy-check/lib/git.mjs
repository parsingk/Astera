// @ts-check
// Git for the check (batch D design §11): the folder's commit and whether it has changes in no commit, a file as the
// Task's base commit has it, and that commit exported to a temporary folder for its own scan. The repository is never
// changed: no worktree, no index, no checkout, and git's optional locks are not taken, so a status beside an agent's
// `git add` never holds index.lock. The export is `git archive` into a tar file beside the folder, then `tar -x` (the
// tar Windows ships in System32), the tar file removed after, also on failure and cancel.
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'

export const GIT_TIMEOUT_MS = 15_000
/** An export of a large repository: well inside a check round's 30 minutes. */
export const EXPORT_TIMEOUT_MS = 5 * 60_000
const COMMIT = /^[0-9a-f]{7,64}$/

/** @typedef {import('./process.mjs').Runner} Runner */

/**
 * The tar program: Windows' own in System32 (a tar on PATH may be another one that reads `C:` as a remote host).
 * @param {NodeJS.Platform} platform
 * @param {NodeJS.ProcessEnv} env
 */
export function tarProgram(platform, env) {
  if (platform !== 'win32') return 'tar'
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  return path.win32.join(root, 'System32', 'tar.exe')
}

/**
 * The folder's commit, or null outside a repository (or when git is not there).
 * @param {string} root @param {Runner} git @returns {Promise<string | null>}
 */
export async function headOf(root, git) {
  const r = await git.run(['rev-parse', 'HEAD'], { timeoutMs: GIT_TIMEOUT_MS, cwd: root })
  const commit = r.stdout.trim()
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
}

/**
 * Whether the folder has changes that are in no commit; null when git could not tell.
 * @param {string} root @param {Runner} git @returns {Promise<boolean | null>}
 */
export async function dirtyOf(root, git) {
  const r = await git.run(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--', '.'], { timeoutMs: GIT_TIMEOUT_MS, cwd: root })
  return r.code === 0 ? r.stdout.trim() !== '' : null
}

/** @param {string} commit */
function checkCommit(commit) {
  if (!COMMIT.test(commit)) throw new Error(`${commit} is not a commit`)
}

/**
 * A file of the folder as `commit` has it (the path relative to the folder), or null when the commit has none.
 * @param {string} root @param {string} commit @param {string} file @param {Runner} git @returns {Promise<string | null>}
 */
export async function fileAtCommit(root, commit, file, git) {
  checkCommit(commit)
  if (file === '' || file.startsWith('-') || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error(`${file} is not a path in the folder`)
  // `<commit>:./<path>` is the path relative to the folder git runs in; cat-file reads the blob as it is (no textconv)
  const r = await git.run(['cat-file', 'blob', `${commit}:./${file.replaceAll('\\', '/')}`], { timeoutMs: GIT_TIMEOUT_MS, cwd: root })
  return r.code === 0 ? r.stdout : null
}

/**
 * The folder as `commit` has it, written into `dir` (made here): `git archive` of the commit's tree under the folder,
 * then `tar -x`. Throws when cancelled or when either fails; the tar file beside `dir` is removed in any case.
 * @param {string} root
 * @param {string} commit
 * @param {string} dir
 * @param {{ git: Runner, tar: Runner }} run
 * @param {AbortSignal} [signal]
 */
export async function exportCommit(root, commit, dir, run, signal) {
  checkCommit(commit)
  const archive = `${dir}.tar`
  try {
    if (signal?.aborted) throw new Error('the export was cancelled')
    // core.autocrlf off: the files as the commit has them, not as this computer's checkout would write them
    const a = await run.git.run(['-c', 'core.autocrlf=false', 'archive', '--format=tar', `--output=${archive}`, `${commit}:./`], { timeoutMs: EXPORT_TIMEOUT_MS, cwd: root, ...(signal ? { signal } : {}) })
    if (a.failure === 'cancelled' || signal?.aborted) throw new Error('the export was cancelled')
    if (a.code !== 0) throw new Error(`git archive failed: ${(a.detail ?? a.stderr).trim().slice(0, 300) || `exit ${a.code}`}`)
    await mkdir(dir, { recursive: true })
    const t = await run.tar.run(['-x', '-f', archive, '-C', dir], { timeoutMs: EXPORT_TIMEOUT_MS, ...(signal ? { signal } : {}) })
    if (t.failure === 'cancelled' || signal?.aborted) throw new Error('the export was cancelled')
    if (t.code !== 0) throw new Error(`tar failed: ${(t.detail ?? t.stderr).trim().slice(0, 300) || `exit ${t.code}`}`)
  } finally {
    await rm(archive, { force: true }).catch(() => {})
  }
}

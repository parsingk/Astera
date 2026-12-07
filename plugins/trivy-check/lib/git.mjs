// @ts-check
// Git for the check (batch D design §11): the folder's commit and whether it has changes in no commit, a file as the
// Task's base commit has it, and that commit exported to a temporary folder for its own scan. The repository is never
// changed: no worktree, no index, no checkout, and git's optional locks are not taken, so a status beside an agent's
// `git add` never holds index.lock.
//
// What a Task can write in `.git` never shapes the base: every call runs with replacement objects off
// (GIT_NO_REPLACE_OBJECTS), the export is written here from the commit's own blobs (`ls-tree` and `cat-file --batch`), so
// no smudge filter, no eol conversion and no Git LFS download touches it, and `git status` runs without an fsmonitor hook.
// No tar either: Windows' own reads an archive's non-ASCII names in the code page (the final review found it).
import { spawn } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { childEnv, killTree } from './process.mjs'

export const GIT_TIMEOUT_MS = 15_000
/** An export of a large repository: inside a check round's 30 minutes with two scans beside it. */
export const EXPORT_TIMEOUT_MS = 5 * 60_000
/** The most of a committed ignore file read; a larger one is not read. */
export const IGNORE_MAX_BYTES = 256 * 1024
/** The variables every git call runs with: replacement objects off, no Git LFS download. */
export const GIT_ENV = { GIT_NO_REPLACE_OBJECTS: '1', GIT_LFS_SKIP_SMUDGE: '1' }
const COMMIT = /^[0-9a-f]{7,64}$/

/** @typedef {import('./process.mjs').Runner} Runner */

/**
 * The folder's commit, or null outside a repository (or when git is not there).
 * @param {string} root @param {Runner} git @returns {Promise<string | null>}
 */
export async function headOf(root, git) {
  const r = await git.run(['rev-parse', 'HEAD'], { timeoutMs: GIT_TIMEOUT_MS, cwd: root, env: GIT_ENV })
  const commit = r.stdout.trim()
  return r.code === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
}

/**
 * Whether the folder has changes that are in no commit; null when git could not tell.
 * @param {string} root @param {Runner} git @returns {Promise<boolean | null>}
 */
export async function dirtyOf(root, git) {
  const r = await git.run(['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--', '.'], { timeoutMs: GIT_TIMEOUT_MS, cwd: root, env: GIT_ENV })
  return r.code === 0 ? r.stdout.trim() !== '' : null
}

/** @param {string} commit */
function checkCommit(commit) {
  if (!COMMIT.test(commit)) throw new Error(`${commit} is not a commit`)
}

/**
 * A file of the folder as `commit` has it (the path relative to the folder): its text, or why there is none.
 * @param {string} root @param {string} commit @param {string} file @param {Runner} git
 * @returns {Promise<{ ok: true, text: string } | { ok: false, why: 'missing' | 'too-large' | 'failed' }>}
 */
export async function fileAtCommit(root, commit, file, git) {
  checkCommit(commit)
  if (file === '' || file.startsWith('-') || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error(`${file} is not a path in the folder`)
  // `<commit>:./<path>` is the path relative to the folder git runs in; cat-file reads the blob as it is (no textconv)
  const r = await git.run(['cat-file', 'blob', `${commit}:./${file.replaceAll('\\', '/')}`], { timeoutMs: GIT_TIMEOUT_MS, cwd: root, env: GIT_ENV, maxBytes: IGNORE_MAX_BYTES })
  if (r.failure === 'too-large') return { ok: false, why: 'too-large' }
  if (r.code === 0) return { ok: true, text: r.stdout }
  return { ok: false, why: /does not exist|exists on disk, but not in|not a valid object name|Not a valid object name/i.test(r.stderr) ? 'missing' : 'failed' }
}

/**
 * The blobs of `oids`, in order, from one `git cat-file --batch`: `onBlob` gets each one's bytes. Ends the process on
 * cancel and timeout.
 * @param {string} root @param {string[]} oids @param {(i: number, bytes: Buffer) => Promise<void>} onBlob @param {AbortSignal | undefined} signal
 */
function catBatch(root, oids, onBlob, signal) {
  return new Promise((resolve, reject) => {
    // A cancel that came before the reading began (between the listing and here) stops it too (found by PE-J's CI)
    if (signal?.aborted) return reject(new Error('the export was cancelled'))
    const child = spawn('git', ['cat-file', '--batch'], { cwd: root, env: { ...childEnv(process.env), ...GIT_ENV }, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    let failed = /** @type {Error | null} */ (null)
    const end = (/** @type {Error} */ e) => {
      if (failed) return
      failed = e
      if (child.pid !== undefined && child.exitCode === null) killTree(child.pid, process.platform)
    }
    const timer = setTimeout(() => end(new Error(`the export took longer than ${EXPORT_TIMEOUT_MS / 60_000} minutes`)), EXPORT_TIMEOUT_MS)
    const onAbort = () => end(new Error('the export was cancelled'))
    signal?.addEventListener('abort', onAbort, { once: true })
    /** @type {Buffer} */
    let buf = Buffer.alloc(0)
    let at = 0
    /** @type {{ size: number } | null} */
    let header = null
    let writing = Promise.resolve()
    child.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (header === null) {
          const nl = buf.indexOf(10)
          if (nl < 0) break
          const line = buf.subarray(0, nl).toString('utf8')
          const m = /^[0-9a-f]+ blob (\d+)$/.exec(line)
          if (!m) return end(new Error(`git cat-file answered "${line.slice(0, 120)}"`))
          header = { size: Number(m[1]) }
          buf = buf.subarray(nl + 1)
        }
        if (buf.length < header.size + 1) break
        const bytes = Buffer.from(buf.subarray(0, header.size))
        buf = buf.subarray(header.size + 1)
        header = null
        const i = at++
        writing = writing.then(() => (failed ? undefined : onBlob(i, bytes)))
      }
    })
    let stderr = ''
    child.stderr.on('data', (/** @type {Buffer} */ b) => (stderr = (stderr + b.toString('utf8')).slice(-4000)))
    child.on('error', (e) => end(e))
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      writing
        .then(() => {
          if (failed) return reject(failed)
          if (code !== 0 || at !== oids.length) return reject(new Error(`git cat-file failed: ${stderr.trim().slice(0, 300) || `exit ${code}`}`))
          resolve(undefined)
        })
        .catch(reject)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(oids.length > 0 ? `${oids.join('\n')}\n` : '')
  })
}

/**
 * The folder as `commit` has it, written into `dir` (made here) from the commit's own blobs: regular files only (a
 * symbolic link and a submodule are left out). Throws when cancelled or when git fails; `dir` is removed then.
 * @param {string} root
 * @param {string} commit
 * @param {string} dir
 * @param {Runner} git
 * @param {AbortSignal} [signal]
 */
export async function exportCommit(root, commit, dir, git, signal) {
  checkCommit(commit)
  try {
    if (signal?.aborted) throw new Error('the export was cancelled')
    const list = await git.run(['-c', 'core.quotepath=off', 'ls-tree', '-r', '-z', `${commit}:./`], { timeoutMs: EXPORT_TIMEOUT_MS, cwd: root, env: GIT_ENV, maxBytes: 256 * 1024 * 1024, ...(signal ? { signal } : {}) })
    if (list.failure === 'cancelled' || signal?.aborted) throw new Error('the export was cancelled')
    if (list.code !== 0) throw new Error(`git ls-tree failed: ${(list.detail ?? list.stderr).trim().slice(0, 300) || `exit ${list.code}`}`)
    /** @type {Array<{ oid: string, file: string }>} */
    const blobs = []
    for (const entry of list.stdout.split('\0')) {
      const m = /^(\d{6}) blob ([0-9a-f]+)\t(.+)$/s.exec(entry)
      if (!m || (m[1] !== '100644' && m[1] !== '100755')) continue
      const parts = m[3].split('/')
      if (parts.some((p) => p === '' || p === '.' || p === '..')) continue
      blobs.push({ oid: m[2], file: path.join(dir, ...parts) })
    }
    await mkdir(dir, { recursive: true })
    if (blobs.length > 0)
      await catBatch(
      root,
        blobs.map((b) => b.oid),
        async (i, bytes) => {
          await mkdir(path.dirname(blobs[i].file), { recursive: true })
          await writeFile(blobs[i].file, bytes)
        },
        signal
      )
  } catch (e) {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
    throw e
  }
}

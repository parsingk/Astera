// What the Git panel writes (design §7): stage, unstage and discard files, apply picked diff lines, commit. Every write
// goes through git() with the long write deadline and is never cut short; paths are literal and after `--`. A write
// that meets someone else's index.lock says so and leaves the lock where it is. None throws.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git, GIT_WRITE_TIMEOUT_MS } from '../../core/worktrees/git'
import { QUOTEPATH_OFF } from '../../core/git/changes'
import { PatchSplitError, buildPartialPatch, patchable } from '../../core/git/partialPatch'
import { writeFailure } from '../../core/git/writeReply'
import type { GitLinesRequest, GitWriteReply } from '../../core/git/panelTypes'
import { readDiff, readStatus } from './reads'

type Run = typeof git

const OK: GitWriteReply = { ok: true }
/** A refusal with no git output to show: the panel's own message says what happened. */
const failed = (output = ''): GitWriteReply => ({ ok: false, reason: 'failed', output })
const thrown = (e: unknown): GitWriteReply => failed(e instanceof Error ? e.message : String(e))

async function write(root: string, args: string[], run: Run): Promise<GitWriteReply> {
  const r = await run([...QUOTEPATH_OFF, ...args], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
  return r.ok ? OK : writeFailure(r)
}

/** A file in a fresh temp folder, removed after `use`: a patch or a commit message git reads. */
async function withTempFile<T>(name: string, text: string, use: (file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-git-'))
  try {
    const file = path.join(dir, name)
    await fs.writeFile(file, text, 'utf8')
    return await use(file)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** `git add -A`: new, changed and deleted files alike. */
export async function stage(root: string, paths: string[] | 'all', run: Run = git): Promise<GitWriteReply> {
  return write(root, paths === 'all' ? ['add', '-A'] : ['add', '-A', '--', ...paths], run)
}

/** `git restore --staged`, or before the first commit (no HEAD to restore from) `git rm --cached`. */
export async function unstage(root: string, paths: string[] | 'all', run: Run = git): Promise<GitWriteReply> {
  const spec = paths === 'all' ? ['.'] : paths
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
  if (head.exitCode === 1) return write(root, ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...spec], run)
  return write(root, ['restore', '--staged', '--', ...spec], run)
}

/** A tracked file's work-tree change goes (`git restore --worktree`); an untracked file goes to the system trash. A path
 *  with no work-tree change, or a conflicted one, is left alone. */
export async function discard(root: string, paths: string[], trash: (abs: string) => Promise<void>, run: Run = git): Promise<GitWriteReply> {
  const status = await readStatus(root, run)
  if (!status) return failed()
  const byPath = new Map(status.entries.map((e) => [e.path, e]))
  const tracked: string[] = []
  const untracked: string[] = []
  for (const p of paths) {
    const w = byPath.get(p)?.worktree ?? null
    if (w === null || w === 'conflicted') continue
    ;(w === 'untracked' ? untracked : tracked).push(p)
  }
  if (tracked.length > 0) {
    const r = await write(root, ['restore', '--worktree', '--', ...tracked], run)
    if (!r.ok) return r
  }
  for (const p of untracked) {
    try {
      await trash(path.join(root, p))
    } catch (e) {
      return thrown(e)
    }
  }
  return OK
}

const APPLY: Record<GitLinesRequest['action'], string[]> = {
  stage: ['--cached'],
  unstage: ['--cached', '-R'],
  discard: ['-R'],
}

/** The picked rows of the diff the person saw. The diff is read again; when it is not what they saw nothing is applied
 *  (stale). The patch is built here from that read, never taken from the renderer. */
export async function applyLines(root: string, req: GitLinesRequest, run?: Run): Promise<GitWriteReply> {
  if (req.side !== (req.action === 'unstage' ? 'staged' : 'working')) return failed()
  const reply = await readDiff({ root, side: req.side, path: req.path }, run)
  if (!reply) return failed()
  if (reply.diff !== req.shown) return { ok: false, reason: 'stale', output: '' }
  if (reply.truncated || reply.binary || !patchable(reply.diff)) return failed()
  let patch: string | null
  try {
    patch = buildPartialPatch(reply.diff, new Set(req.rows), req.action !== 'stage')
  } catch (e) {
    if (e instanceof PatchSplitError) return { ok: false, reason: 'split', output: '' }
    return thrown(e)
  }
  if (patch === null) return failed()
  return withTempFile('lines.patch', patch, (file) => write(root, ['apply', ...APPLY[req.action], '--whitespace=nowarn', file], run ?? git)).catch(thrown)
}

/** `git commit -F <file>`, hooks running as git runs them; `--amend` replaces the last commit. */
export async function commit(root: string, req: { message: string; amend: boolean }, run: Run = git): Promise<GitWriteReply> {
  return withTempFile('message.txt', req.message, (file) => write(root, ['commit', '-F', file, ...(req.amend ? ['--amend'] : [])], run)).catch(thrown)
}

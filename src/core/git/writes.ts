// What the Git panel writes (design §7): stage, unstage and discard files, apply picked diff lines, commit. Every write
// goes through git() with the long write deadline and is never cut short; paths are literal and after `--`. A write
// that meets someone else's index.lock says so and leaves the lock where it is. None throws.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git, GIT_WRITE_TIMEOUT_MS } from '../worktrees/git'
import { QUOTEPATH_OFF } from './changes'
import { PatchSplitError, buildPartialPatch, patchable } from './partialPatch'
import { parseStatusV2 } from './statusV2'
import { writeFailure } from './writeReply'
import type { GitLinesRequest, GitStatusEntry, GitWriteReply } from './panelTypes'
import { readPatchSource } from './reads'

export type Run = typeof git

const OK: GitWriteReply = { ok: true }
/** A refusal with no git output to show: the panel's own message says what happened. */
const failed = (output = ''): GitWriteReply => ({ ok: false, reason: 'failed', output })
export const thrown = (e: unknown): GitWriteReply => failed(e instanceof Error ? e.message : String(e))
const writeOpts = (root: string): { cwd: string; timeoutMs: number } => ({ cwd: root, timeoutMs: GIT_WRITE_TIMEOUT_MS })

/** Characters of paths one git run takes: Windows holds a command line to 32767, and git's own arguments need room. A
 *  longer list is written in several runs. */
const PATHS_CHARS_MAX = 24_000

/** One git write; exported for the remote, branch and tag writes. `env`: laid over git's environment (a network call's
 *  prompts off). `signal`: only a fetch is given one; a cancelled run answers `cancelled`. `literalPathspecs: false`
 *  for git stash, which runs its own commands with pathspec magic (`:/`) that --literal-pathspecs breaks: with it, a
 *  stash of untracked files leaves them in the work tree. Stash takes no path. */
export async function write(
  root: string,
  args: string[],
  run: Run,
  o: { commit?: boolean; env?: Record<string, string>; signal?: AbortSignal; literalPathspecs?: false } = {}
): Promise<GitWriteReply> {
  const pre = o.literalPathspecs === false ? QUOTEPATH_OFF.filter((a) => a !== '--literal-pathspecs') : QUOTEPATH_OFF
  const r = await run([...pre, ...args], { ...writeOpts(root), ...(o.env ? { env: o.env } : {}), ...(o.signal ? { signal: o.signal } : {}) })
  if (r.ok) return OK
  if (r.cancelled) return { ok: false, reason: 'cancelled', output: '' }
  return failure(root, r, run, o.commit === true)
}

/** writeFailure knows git's English words. A git that speaks the person's language (a Mac in Korean) says none of
 *  them, so a failure it calls plain is asked again in ways no language changes: is index.lock there, and for a
 *  commit, can git name the author and committer. */
async function failure(root: string, r: { stdout: string; stderr: string }, run: Run, commit: boolean): Promise<GitWriteReply> {
  const reply = writeFailure(r)
  if (reply.ok || reply.reason !== 'failed') return reply
  if (await lockHeld(root, run)) return { ...reply, reason: 'locked' }
  if (commit && (await identityMissing(root, run))) return { ...reply, reason: 'identity' }
  return reply
}

/** A failed write that left conflicted files (a merge, rebase, cherry-pick, revert or pull that stopped part way) is
 *  `conflicts`, asked of `ls-files -u`, which no language changes; any other reply stays as it is. */
export async function withConflicts(root: string, reply: GitWriteReply, run: Run): Promise<GitWriteReply> {
  if (reply.ok || reply.reason !== 'failed') return reply
  return (await hasUnmerged(root, run)) ? { ...reply, reason: 'conflicts' } : reply
}

async function hasUnmerged(root: string, run: Run): Promise<boolean> {
  const r = await run(['ls-files', '-u', '-z'], writeOpts(root))
  return r.ok && r.stdout !== ''
}

/** A merge, rebase, cherry-pick, revert or pull, which may stop on conflicts: `conflicts` only when the conflicted files
 *  came from it. One git refuses because files were conflicted already stays `failed`, with git's words. */
export async function startStopping(root: string, run: Run, start: () => Promise<GitWriteReply>): Promise<GitWriteReply> {
  const before = await hasUnmerged(root, run)
  const reply = await start()
  return before ? reply : withConflicts(root, reply, run)
}

async function lockHeld(root: string, run: Run): Promise<boolean> {
  const r = await run(['rev-parse', '--git-path', 'index.lock'], writeOpts(root))
  if (!r.ok || r.stdout.trim() === '') return false
  return fs.stat(path.resolve(root, r.stdout.trim())).then(
    () => true,
    () => false
  )
}

async function identityMissing(root: string, run: Run): Promise<boolean> {
  for (const v of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    if (!(await run(['var', v], writeOpts(root))).ok) return true
  }
  return false
}

/** `args`, `--` and the paths, in as many runs as the command line needs; the first refusal ends it. */
async function writePaths(root: string, args: string[], paths: string[], run: Run): Promise<GitWriteReply> {
  let batch: string[] = []
  let chars = 0
  for (const p of paths) {
    if (batch.length > 0 && chars + p.length + 3 > PATHS_CHARS_MAX) {
      const r = await write(root, [...args, '--', ...batch], run)
      if (!r.ok) return r
      batch = []
      chars = 0
    }
    batch.push(p)
    chars += p.length + 3
  }
  return batch.length > 0 ? write(root, [...args, '--', ...batch], run) : OK
}

/** Every changed path, past the cap the panel's list stops at: a write acts on what git sees, not on what is drawn. */
async function statusOf(root: string, run: Run): Promise<GitStatusEntry[] | null> {
  const r = await run(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all'], { ...writeOpts(root), trim: false })
  return r.ok ? parseStatusV2(r.stdout, Number.POSITIVE_INFINITY).entries : null
}

/** A file in a fresh temp folder, removed after `use`: a patch or a commit message git reads. */
export async function withTempFile<T>(name: string, data: string | Buffer, use: (file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-git-'))
  try {
    const file = path.join(dir, name)
    await fs.writeFile(file, data)
    return await use(file)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** `git add -A`: new, changed and deleted files alike. All of them, unless a file is conflicted: `add -A` would take it
 *  with its markers, marked resolved, so then only the files listed as unstaged go. */
export async function stage(root: string, paths: string[] | 'all', run: Run = git): Promise<GitWriteReply> {
  if (paths !== 'all') return writePaths(root, ['add', '-A'], paths, run)
  const entries = await statusOf(root, run)
  if (!entries) return failed()
  if (!entries.some((e) => e.worktree === 'conflicted')) return write(root, ['add', '-A'], run)
  const unstaged = entries.filter((e) => e.worktree !== null && e.worktree !== 'conflicted')
  return writePaths(root, ['add', '-A'], unstaged.flatMap((e) => (e.worktree === 'renamed' && e.oldPath !== undefined ? [e.oldPath, e.path] : [e.path])), run)
}

/** `git restore --staged`, or before the first commit (no HEAD to restore from) `git rm --cached`. All of them, unless
 *  a file is conflicted: restoring it would end its conflict, so then only the files listed as staged go. */
export async function unstage(root: string, paths: string[] | 'all', run: Run = git): Promise<GitWriteReply> {
  let spec = paths === 'all' ? ['.'] : paths
  if (paths === 'all') {
    const entries = await statusOf(root, run)
    if (!entries) return failed()
    if (entries.some((e) => e.index === 'conflicted')) {
      const staged = entries.filter((e) => e.index !== null && e.index !== 'conflicted')
      spec = staged.flatMap((e) => (e.oldPath !== undefined ? [e.oldPath, e.path] : [e.path]))
    }
  }
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD'], writeOpts(root))
  if (head.exitCode === 1) return writePaths(root, ['rm', '--cached', '-r', '-q', '--ignore-unmatch'], spec, run)
  return writePaths(root, ['restore', '--staged'], spec, run)
}

/** A tracked file's work-tree change goes (`git restore --worktree`); an untracked file goes to the system trash, and so
 *  does an intent-to-add one (`git add -N`, whose content no git object holds), which then leaves the index; its rename
 *  brings the old name back. A path with no work-tree change, or a conflicted one, is left alone.
 *  `keep` (server Git writes, R2b Part 2: the server's deleted-items store) hears each file about to be restored or
 *  trashed that is there, all of them before anything is written; a throw from it restores and trashes nothing. */
export async function discard(
  root: string,
  paths: string[],
  trash: (abs: string) => Promise<void>,
  run: Run = git,
  keep?: (abs: string) => Promise<void>
): Promise<GitWriteReply> {
  const entries = await statusOf(root, run)
  if (!entries) return failed()
  const byPath = new Map(entries.map((e) => [e.path, e]))
  const restore: string[] = []
  const toTrash: string[] = []
  const offIndex: string[] = []
  for (const p of paths) {
    const e = byPath.get(p)
    const w = e?.worktree ?? null
    if (!e || w === null || w === 'conflicted') continue
    if (w === 'untracked') {
      toTrash.push(p)
    } else if (e.index === null && (w === 'added' || w === 'renamed')) {
      toTrash.push(p)
      offIndex.push(p)
      if (w === 'renamed' && e.oldPath !== undefined) restore.push(e.oldPath)
    } else {
      restore.push(p)
    }
  }
  if (keep) {
    for (const p of [...restore, ...toTrash]) {
      const abs = path.join(root, p)
      const there = await fs.lstat(abs).then(
        () => true,
        () => false
      )
      if (!there) continue
      try {
        await keep(abs)
      } catch (e) {
        return thrown(e)
      }
    }
  }
  if (restore.length > 0) {
    const r = await writePaths(root, ['restore', '--worktree'], restore, run)
    if (!r.ok) return r
  }
  for (const p of toTrash) {
    try {
      await trash(path.join(root, p))
    } catch (e) {
      return thrown(e)
    }
  }
  return offIndex.length > 0 ? writePaths(root, ['rm', '--cached', '-q', '--ignore-unmatch'], offIndex, run) : OK
}

const APPLY: Record<GitLinesRequest['action'], string[]> = {
  stage: ['--cached'],
  unstage: ['--cached', '-R'],
  discard: ['-R'],
}

/** The picked rows of the diff the person saw. The diff is read again; when it is not what they saw nothing is applied
 *  (stale). The patch is built here from that read's bytes, never taken from the renderer, so a line that is not UTF-8
 *  goes into the index or back into the file as it was. */
export async function applyLines(root: string, req: GitLinesRequest, run?: Run): Promise<GitWriteReply> {
  if (req.side !== (req.action === 'unstage' ? 'staged' : 'working')) return failed()
  const src = await readPatchSource({ root, side: req.side, path: req.path }, run)
  if (!src) return failed()
  if (src.shown !== req.shown) return { ok: false, reason: 'stale', output: '' }
  if (src.truncated || src.binary || !patchable(src.shown)) return failed()
  let patch: string | null
  try {
    patch = buildPartialPatch(src.bytes, new Set(req.rows), req.action !== 'stage')
  } catch (e) {
    if (e instanceof PatchSplitError) return { ok: false, reason: 'split', output: '' }
    return thrown(e)
  }
  if (patch === null) return failed()
  const bytes = Buffer.from(patch, 'latin1')
  return withTempFile('lines.patch', bytes, (file) => write(root, ['apply', ...APPLY[req.action], '--whitespace=nowarn', file], run ?? git)).catch(thrown)
}

/** `git commit -F <file>`, hooks running as git runs them; `--amend` replaces the last commit. */
export async function commit(root: string, req: { message: string; amend: boolean }, run: Run = git): Promise<GitWriteReply> {
  return withTempFile('message.txt', req.message, (file) => write(root, ['commit', '-F', file, ...(req.amend ? ['--amend'] : [])], run, { commit: true })).catch(thrown)
}

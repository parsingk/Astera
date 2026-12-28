// A Run's changed files and one file's diff, read from the owning machine's git (remote runtime design Phase 10). The
// Host answers them to controllers and the app answers them for its own Runs, so they live in core. A file is named by
// an id derived from what it is in the range, never by a path a caller sends (§4.8); its `path` is the repo's own,
// relative and with forward slashes, shown as text.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { git } from '../worktrees/git'
import { windowsExecutable } from '../sessions/windowsExecutable'
import type { GitRun } from './range'
import { CHANGES_MAX_FILES, type ChangedFile } from './changedFile'

export type { ChangedFile } from './changedFile'

/** A diff past this is cut at a line and marked truncated: the reply crosses the link whole. */
export const DIFF_MAX_BYTES = 1024 * 1024
const TIMEOUT_MS = 30_000
/** Every read: paths as written, never a glob (`[id].tsx` is that file, not `d.tsx`), and names unescaped. */
export const QUOTEPATH_OFF = ['--literal-pathspecs', '-c', 'core.quotePath=false']
/** A diff that never rewrites the index: a live Job's changes are read from the folder its agent works in, and a refresh
 *  there holds .git/index.lock, so the agent's `git add` at that moment fails. git diff ignores --no-optional-locks (git
 *  2.45, measured) and stops only on this; the answer is the same, as both compare contents (trackedTreeState below). */
export const NO_INDEX_WRITE = ['-c', 'diff.autoRefreshIndex=false']
export { CHANGES_MAX_FILES } from './changedFile'
/** The diff a person gets from plain `git diff`, whatever their config adds: no colour, no external diff tool, no text
 *  conversion filters. */
export const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv']

const defaultRun: GitRun = (args, opts) => git(args, opts)

export function fileIdOf(f: { status: string; path: string; oldPath?: string }): string {
  return createHash('sha256').update(`${f.status}\0${f.oldPath ?? ''}\0${f.path}`).digest('base64url').slice(0, 16)
}

/** The revisions, after `--end-of-options`: a recorded value that starts with `-` is a revision git does not know, never
 *  an option (`--output=<file>` would write a file). */
const range = (base: string, head: string | null): string[] => ['--end-of-options', ...(head === null ? [base] : [base, head])]

/** How many files the range changed, when the list was cut at CHANGES_MAX_FILES; its length otherwise. */
export function totalOf(files: ChangedFile[]): number {
  return (files as ChangedFile[] & { total?: number }).total ?? files.length
}

const statusOf = (letter: string): ChangedFile['status'] =>
  letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : 'modified'

/** `--name-status -z`: a status field, then one path, or two for a rename or copy. */
function parseNameStatus(out: string): Array<{ status: ChangedFile['status']; path: string; oldPath?: string; letter: string }> {
  const parts = out.split('\0')
  const files: Array<{ status: ChangedFile['status']; path: string; oldPath?: string; letter: string }> = []
  for (let i = 0; i < parts.length; ) {
    const field = parts[i++]
    if (!field) continue
    const letter = field[0]
    if (letter === 'R' || letter === 'C') {
      const oldPath = parts[i++]
      const path = parts[i++]
      // A copy leaves its source in place: what changed is a new file.
      files.push(letter === 'R' ? { status: 'renamed', path, oldPath, letter } : { status: 'added', path, letter })
    } else files.push({ status: statusOf(letter), path: parts[i++], letter })
  }
  return files
}

/** `--numstat -z`: `added\tdeleted\tpath\0`, or for a rename `added\tdeleted\t\0old\0new\0`; `-` for binary. */
function parseNumstat(out: string): Map<string, { additions?: number; deletions?: number; binary?: true }> {
  const parts = out.split('\0')
  const counts = new Map<string, { additions?: number; deletions?: number; binary?: true }>()
  for (let i = 0; i < parts.length; ) {
    const field = parts[i++]
    if (!field) continue
    const [a, d, inline] = field.split('\t')
    const path = inline === '' || inline === undefined ? (i++, parts[i++]) : inline
    counts.set(path, a === '-' ? { binary: true } : { additions: Number(a), deletions: Number(d) })
  }
  return counts
}

/** The files that differ between `base` and `head`, or the working tree when `head` is null (tracked files only).
 *  `pathspec` keeps the list to one folder (a project registered below its repository's top); paths stay the
 *  repository's own. Null when git cannot answer (an unknown commit, a folder that is not a repo). */
export async function readChanges(
  repo: string,
  base: string,
  head: string | null,
  run: GitRun = defaultRun,
  o: { maxFiles?: number; pathspec?: string } = {}
): Promise<ChangedFile[] | null> {
  const maxFiles = o.maxFiles ?? CHANGES_MAX_FILES
  const opts = { cwd: repo, timeoutMs: TIMEOUT_MS, trim: false }
  const paths = o.pathspec !== undefined ? [o.pathspec] : []
  const [names, nums] = await Promise.all([
    run([...QUOTEPATH_OFF, ...NO_INDEX_WRITE, 'diff', ...PLAIN, '--name-status', '-z', '-M', ...range(base, head), '--', ...paths], opts),
    run([...QUOTEPATH_OFF, ...NO_INDEX_WRITE, 'diff', ...PLAIN, '--numstat', '-z', '-M', ...range(base, head), '--', ...paths], opts)
  ])
  if (!names.ok || !nums.ok) return null
  const counts = parseNumstat(nums.stdout)
  // With the index left alone, --name-status lists a file whose time alone moved as modified, while --numstat compares its
  // content and leaves it out (git 2.45, measured; a mode change stays, as 0 0): one modified here and not there changed
  // nothing. Only an M: a conflict (U) or a type change (T) is never left out on this account
  const all = parseNameStatus(names.stdout).filter((f) => f.letter !== 'M' || counts.has(f.path))
  const files = all.slice(0, maxFiles).map((f) => {
    const c = counts.get(f.path) ?? {}
    const file: ChangedFile = { id: fileIdOf(f), path: f.path, ...(f.oldPath !== undefined ? { oldPath: f.oldPath } : {}), status: f.status }
    if (c.binary) file.binary = true
    else {
      if (c.additions !== undefined) file.additions = c.additions
      if (c.deletions !== undefined) file.deletions = c.deletions
    }
    return file
  })
  if (all.length > files.length) Object.defineProperty(files, 'total', { value: all.length, enumerable: false })
  return files
}

/** A whole range's diff past this is cut at a line (GitHub lifecycle G5a): what `weakeningFindings` reads of a pull
 *  request; the reviewer reads the diff itself. */
export const RANGE_DIFF_MAX_BYTES = 2 * 1024 * 1024

/** Left out of a whole range's diff (G5a final review M-8): lockfiles and minified bundles say nothing about the checks,
 *  and one big lockfile would spend the bound before the tests (git prints paths in order). */
const RANGE_DIFF_EXCLUDED = [
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'Cargo.lock', 'poetry.lock',
  'Pipfile.lock', 'uv.lock', 'Gemfile.lock', 'composer.lock', 'go.sum', '*.min.js'
].map((name) => `:(glob,exclude)**/${name}`)

/** The whole diff from `base` to `head`, as `git diff -M` prints it, with `a/` and `b/` whatever the person's prefix
 *  settings say (G5a final review I-1: the parser reads the paths by them), lockfiles left out; cut at a line past
 *  `maxBytes`. Null when git cannot answer (an unknown commit, a folder that is not a repo). The pathspecs are magic
 *  ones, so this read alone goes without `--literal-pathspecs`. */
export async function readRangeDiff(
  repo: string,
  base: string,
  head: string,
  o: { maxBytes?: number } = {}
): Promise<{ diff: string; truncated: boolean } | null> {
  const maxBytes = o.maxBytes ?? RANGE_DIFF_MAX_BYTES
  const args = ['-c', 'core.quotePath=false', 'diff', ...PLAIN, '--src-prefix=a/', '--dst-prefix=b/', '-M', ...range(base, head), '--', '.', ...RANGE_DIFF_EXCLUDED]
  const r = await gitBounded(args, repo, maxBytes)
  if (!r.ok) return null
  if (r.out.length <= maxBytes) return { diff: r.out.toString('utf8'), truncated: false }
  const cut = r.out.subarray(0, maxBytes).toString('utf8')
  const at = cut.lastIndexOf('\n')
  return { diff: at < 0 ? '' : cut.slice(0, at + 1), truncated: true }
}

/** git with its output read up to `maxBytes`: past it git is stopped, so a file of any size costs no more than that.
 *  `okExit` are the exit codes that answer (`git diff --no-index` exits 1 when the files differ). */
function gitBounded(
  args: string[],
  cwd: string,
  maxBytes: number,
  okExit: number[] = [0]
): Promise<{ ok: boolean; out: Buffer; cut: boolean }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    let cut = false
    let done = false
    const finish = (r: { ok: boolean; out: Buffer; cut: boolean }): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    // By PATH on win32, not by name: libuv looks a bare name up in the child's cwd first, and the cwd here is a repository
    // (worktrees/git.ts, security review 2026-09-28; follow-up R2)
    const child = spawn(windowsExecutable('git'), args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, out: Buffer.alloc(0), cut: false })
    }, TIMEOUT_MS)
    child.stdout.on('data', (b: Buffer) => {
      if (cut) return
      chunks.push(b)
      size += b.length
      if (size > maxBytes) {
        cut = true
        child.kill()
        finish({ ok: true, out: Buffer.concat(chunks), cut: true })
      }
    })
    child.on('error', () => finish({ ok: false, out: Buffer.alloc(0), cut: false }))
    child.on('close', (code) => finish({ ok: code !== null && okExit.includes(code), out: Buffer.concat(chunks), cut: false }))
  })
}

/** One file's diff over the same range, as `git diff` prints it; cut at a line past `maxBytes`. */
export async function readFileDiff(
  repo: string,
  base: string,
  head: string | null,
  f: ChangedFile,
  o: { maxBytes?: number; run?: GitRun } = {}
): Promise<{ diff: string; truncated: boolean } | null> {
  const paths = f.oldPath !== undefined ? [f.oldPath, f.path] : [f.path]
  return boundedDiff([...QUOTEPATH_OFF, ...NO_INDEX_WRITE, 'diff', ...PLAIN, '-M', ...range(base, head), '--', ...paths], repo, o)
}

/** A diff git prints for `args`, cut at a line past `maxBytes`: read up to the bound, or through `run` when one is given
 *  (tests). Null when git fails, which is any exit code outside `okExit` (default 0). */
export async function boundedDiff(
  args: string[],
  repo: string,
  o: { maxBytes?: number; run?: GitRun; okExit?: number[] } = {}
): Promise<{ diff: string; truncated: boolean } | null> {
  const r = await boundedDiffBytes(args, repo, o)
  return r && { diff: r.out.toString('utf8'), truncated: r.truncated }
}

/** boundedDiff's bytes as git wrote them, for a patch built from them (a file that is not UTF-8 keeps its bytes). Cut
 *  at the last whole line past `maxBytes`; a character split by the byte cut is dropped with it. */
export async function boundedDiffBytes(
  args: string[],
  repo: string,
  o: { maxBytes?: number; run?: GitRun; okExit?: number[] } = {}
): Promise<{ out: Buffer; truncated: boolean } | null> {
  const maxBytes = o.maxBytes ?? DIFF_MAX_BYTES
  const okExit = o.okExit ?? [0]
  let out: Buffer
  if (o.run) {
    const r = await o.run(args, { cwd: repo, timeoutMs: TIMEOUT_MS, trim: false })
    if (!r.ok && !(r.exitCode !== undefined && okExit.includes(r.exitCode))) return null
    out = Buffer.from(r.stdout)
  } else {
    const r = await gitBounded(args, repo, maxBytes, okExit)
    if (!r.ok) return null
    out = r.out
  }
  if (out.length <= maxBytes) return { out, truncated: false }
  const at = out.subarray(0, maxBytes).lastIndexOf(0x0a)
  return { out: out.subarray(0, at + 1), truncated: true }
}

/** What an external reviewer must not change (external reviewers design 3.4): `git rev-parse HEAD` + '\n' +
 *  `git status --porcelain --untracked-files=no` + the sha256 of `git diff --binary HEAD`, so a commit, a checkout or an
 *  edit to a tracked file changes the answer, a second edit of a file already modified included (its status line stays
 *  ` M`; final fix wave A1), and a new untracked file does not. Null when `cwd` is not a repository or git fails. */
export async function trackedTreeState(cwd: string): Promise<string | null> {
  const headRev = await git(['rev-parse', 'HEAD'], { cwd, timeoutMs: TIMEOUT_MS })
  if (!headRev.ok) return null
  // Neither read rewrites the index. Otherwise git refreshes stale stat data under .git/index.lock, and a person or agent
  // running `git add` in this folder at that moment fails with "index.lock: File exists". status stops on
  // --no-optional-locks; diff ignores that (git 2.45, measured) and stops only on diff.autoRefreshIndex=false. The answer is
  // the same either way: both compare contents, and the patch leaves out a file whose time alone moved.
  const status = await git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no'], { cwd, timeoutMs: TIMEOUT_MS, trim: false })
  if (!status.ok) return null
  const diff = await gitHashed([...NO_INDEX_WRITE, 'diff', ...PLAIN, '--binary', '--end-of-options', 'HEAD', '--'], cwd)
  if (diff === null) return null
  return `${headRev.stdout}\n${status.stdout}\n${diff}`
}

/** The sha256 of git's output, hashed as it streams (a large diff is never held); null when git fails or times out. */
function gitHashed(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = createHash('sha256')
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (r: string | null): void => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(r)
    }
    // By PATH on win32, not by name (see gitBounded); a spawn that throws answers null like any other failure
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(windowsExecutable('git'), args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      return finish(null)
    }
    timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, TIMEOUT_MS)
    child.stdout?.on('data', (b: Buffer) => hash.update(b))
    child.stdout?.on('error', () => finish(null))
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code === 0 ? hash.digest('hex') : null))
  })
}

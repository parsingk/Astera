// What the Git panel reads from git (design §4, §5, §6, §7 read only). Every read leaves the index alone: status with
// --no-optional-locks, diffs with diff.autoRefreshIndex=false, so a person's or agent's `git add` never meets an
// index.lock this panel holds. None throws; null means git could not answer.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git, listGitWorktrees } from '../../core/worktrees/git'
import { QUOTEPATH_OFF, NO_INDEX_WRITE, PLAIN, DIFF_MAX_BYTES, boundedDiff, boundedDiffBytes, readChanges, readFileDiff, totalOf } from '../../core/git/changes'
import { parseStatusV2 } from '../../core/git/statusV2'
import { DETAIL_FORMAT, EMPTY_TREE, UTF8_LOG, logArgs, logPageSize, parseCommitDetail, parseLog } from '../../core/git/log'
import { REFS_FORMAT, STASH_FORMAT, parseRefs, parseStashList } from '../../core/git/refs'
import { operationFrom, type GitOperationFiles } from '../../core/git/operation'
import type {
  GitAmendInfo,
  GitCommitDetail,
  GitDiffReply,
  GitDiffTarget,
  GitLogPage,
  GitOperation,
  GitResetLoss,
  GitSidebarRefs,
  GitStashDetail,
  GitStatusSummary,
  GitWorkTree,
} from '../../core/git/panelTypes'

type Run = typeof git

const NUL = String.fromCharCode(0)

const READ_TIMEOUT_MS = 30_000
const opts = (cwd: string): { cwd: string; timeoutMs: number; trim: false } => ({ cwd, timeoutMs: READ_TIMEOUT_MS, trim: false })
/** A file is binary, as git decides it, when a NUL byte is in its first 8000 bytes. */
const BINARY_SNIFF_BYTES = 8000

const PATCH_SHAPE = ['--src-prefix=a/', '--dst-prefix=b/', '-U3']

const emptyTreeFor = (hash: string): string => EMPTY_TREE[hash.length === 64 ? 'sha256' : 'sha1']

/** The work tree's top level, from any folder inside it. */
export async function repoTop(dir: string, run: Run = git): Promise<string | null> {
  const r = await run(['rev-parse', '--show-toplevel'], { cwd: dir, timeoutMs: READ_TIMEOUT_MS })
  return r.ok && r.stdout ? path.resolve(r.stdout) : null
}

export async function readStatus(root: string, run: Run = git): Promise<GitStatusSummary | null> {
  const r = await run(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], opts(root))
  return r.ok ? parseStatusV2(r.stdout) : null
}

/** One page of history, or `count` rows (logPageSize). A repository with no commit yet answers an empty page. */
export async function readLogPage(root: string, o: { skip: number; scope: 'all' | 'current'; count?: number }, run: Run = git): Promise<GitLogPage | null> {
  const size = logPageSize(o.count)
  const r = await run(logArgs(o), opts(root))
  if (r.ok) return parseLog(r.stdout, size)
  // git log names HEAD, which an unborn branch does not have: rev-parse says so with exit 1 (not a repository: 128).
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD'], opts(root))
  if (head.exitCode !== 1) return null
  const none = { rows: [], more: false }
  if (o.scope === 'current') return none
  // An orphan branch in a repository with history: all branches is what the other refs reach. With no ref at all, git
  // log falls back on HEAD and fails again.
  const rest = await run(logArgs({ ...o, head: false }), opts(root))
  return rest.ok ? parseLog(rest.stdout, size) : none
}

export async function readRefs(root: string, run: Run = git): Promise<GitSidebarRefs | null> {
  const [refs, stashes, merged, remotes, urls] = await Promise.all([
    run(['for-each-ref', `--format=${REFS_FORMAT}`, 'refs/heads', 'refs/remotes', 'refs/tags'], opts(root)),
    run([...UTF8_LOG, '-c', 'log.showSignature=false', 'stash', 'list', '--no-color', '-z', `--format=${STASH_FORMAT}`], opts(root)),
    // The full ref: %(refname:short) prints heads/<name> for a branch a tag shares its name with
    run(['for-each-ref', '--merged', 'HEAD', '--format=%(refname)', 'refs/heads'], opts(root)),
    readRemoteNames(root, run),
    // Exit 1 when no remote has a URL: an empty list then
    run(['config', '-z', '--get-regexp', '^remote\\..*\\.url$'], opts(root)),
  ])
  if (!refs.ok || !stashes.ok || remotes === null) return null
  // An unborn HEAD has no history, so `--merged HEAD` fails there: nothing is merged
  const mergedSet = new Set(merged.ok ? lines(merged.stdout).map((r) => r.slice('refs/heads/'.length)) : [])
  const parsed = parseRefs(refs.stdout, { merged: mergedSet, remotes })
  const urlOf = remoteUrls(urls.ok ? urls.stdout : '')
  return { ...parsed, remotes: parsed.remotes.map((r) => ({ ...r, url: urlOf.get(r.name) ?? null })), stashes: parseStashList(stashes.stdout) }
}

/** Each remote's first URL, from `config -z --get-regexp`: `remote.<name>.url`, a newline, the value, a NUL. A name may
 *  hold dots, so it is what lies between `remote.` and the last `.url`. */
function remoteUrls(stdout: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const entry of stdout.split(String.fromCharCode(0))) {
    const nl = entry.indexOf('\n')
    if (nl < 0) continue
    const key = entry.slice(0, nl)
    if (!key.startsWith('remote.') || !key.endsWith('.url')) continue
    const name = key.slice('remote.'.length, -'.url'.length)
    if (!out.has(name)) out.set(name, entry.slice(nl + 1))
  }
  return out
}

const lines = (out: string): string[] => out.split('\n').map((l) => l.trim()).filter((l) => l !== '')

/** The configured remotes (`git remote`): the only names a remote write may run against. */
export async function readRemoteNames(root: string, run: Run = git): Promise<string[] | null> {
  const r = await run(['remote'], opts(root))
  return r.ok ? lines(r.stdout) : null
}

/** Every spelling git reads as false. */
const FALSE = new Set(['false', 'no', 'off', '0'])

/** Whether Pull rebases by default, as git pull decides: the current branch's `branch.<name>.rebase`, else `pull.rebase`;
 *  any value but unset or false in any spelling (true, merges, interactive). */
export async function readPullRebase(root: string, run: Run = git): Promise<boolean> {
  const head = await run(['symbolic-ref', '--short', '-q', 'HEAD'], opts(root))
  const branch = head.ok ? head.stdout.trim() : ''
  let r = branch !== '' ? await run(['config', '--get', `branch.${branch}.rebase`], opts(root)) : null
  if (r === null || !r.ok || r.stdout.trim() === '') r = await run(['config', '--get', 'pull.rebase'], opts(root))
  const v = r.ok ? r.stdout.trim().toLowerCase() : ''
  return v !== '' && !FALSE.has(v)
}

const OPERATION_PATHS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']

/** Which merge, rebase, cherry-pick or revert is stopped part way (design §9): the files git keeps in this work tree's
 *  git dir, found through `rev-parse --git-path` (a linked worktree has its own). Reads files only, never the index. */
export async function readOperation(root: string, run: Run = git): Promise<GitOperation | null> {
  const r = await run(['rev-parse', ...OPERATION_PATHS.flatMap((p) => ['--git-path', p])], opts(root))
  if (!r.ok) return null
  const found = r.stdout.split(/\r?\n/).filter((l) => l !== '')
  if (found.length !== OPERATION_PATHS.length) return null
  const [mergeHead, cherryPickHead, revertHead, rebaseMerge, rebaseApply] = found.map((p) => path.resolve(root, p))
  const exists = (p: string): Promise<boolean> => fs.stat(p).then(() => true, () => false)
  const text = (p: string): Promise<string | null> => fs.readFile(p, 'utf8').catch(() => null)
  let rebase: GitOperationFiles['rebase'] = null
  if (await exists(rebaseMerge)) {
    rebase = {
      headName: await text(path.join(rebaseMerge, 'head-name')),
      step: await text(path.join(rebaseMerge, 'msgnum')),
      total: await text(path.join(rebaseMerge, 'end')),
      done: await text(path.join(rebaseMerge, 'done')),
      todo: await text(path.join(rebaseMerge, 'git-rebase-todo'))
    }
  } else if (await exists(path.join(rebaseApply, 'rebasing'))) {
    rebase = { headName: await text(path.join(rebaseApply, 'head-name')), step: await text(path.join(rebaseApply, 'next')), total: await text(path.join(rebaseApply, 'last')) }
  }
  const files: GitOperationFiles = { mergeHead: await exists(mergeHead), cherryPickHead: await exists(cherryPickHead), revertHead: await exists(revertHead), rebase }
  if (!files.rebase && !files.mergeHead && (files.cherryPickHead || files.revertHead)) {
    // The commit being applied, and whether anything is left to commit: an index that matches HEAD (no conflicted file
    // either, which diff counts as a difference) leaves git nothing to continue with
    files.head = await text(files.cherryPickHead ? cherryPickHead : revertHead)
    files.empty = (await run([...NO_INDEX_WRITE, 'diff', '--cached', '--quiet', 'HEAD', '--'], opts(root))).ok
  }
  return operationFrom(files)
}

/** What a hard reset to `hash` loses besides the uncommitted changes: how many commits HEAD has that `hash` lacks, and
 *  the files `hash` holds that the index does not but the work tree does (untracked or ignored), which the reset writes
 *  over. */
export async function readLeaving(root: string, hash: string, run: Run = git): Promise<GitResetLoss | null> {
  const [count, missing] = await Promise.all([
    run(['rev-list', '--count', `${hash}..HEAD`], opts(root)),
    // From the commit to the index: a file the commit has and the index lacks shows as deleted
    run([...QUOTEPATH_OFF, ...NO_INDEX_WRITE, 'diff', '--cached', '--name-only', '--no-renames', '--diff-filter=D', '-z', hash, '--'], opts(root))
  ])
  const n = count.ok ? Number(count.stdout.trim()) : NaN
  if (!Number.isInteger(n) || !missing.ok) return null
  const names = missing.stdout.split(NUL).filter((p) => p !== '')
  const present = await Promise.all(names.map((p) => fs.lstat(path.join(root, p)).then(() => true, () => false)))
  return { commits: n, untracked: names.filter((_, i) => present[i]) }
}

/** A commit's detail and its files against its first parent (a root commit against the empty tree). */
export async function readCommitDetail(root: string, hash: string, run: Run = git): Promise<GitCommitDetail | null> {
  const r = await run(
    [...UTF8_LOG, '-c', 'log.showSignature=false', 'show', '-s', '-z', '--no-color', `--format=${DETAIL_FORMAT}`, '--end-of-options', hash, '--'],
    opts(root),
  )
  if (!r.ok) return null
  const d = parseCommitDetail(r.stdout)
  if (!d) return null
  const files = await readChanges(root, d.parents[0] ?? emptyTreeFor(d.hash), d.hash, run)
  if (!files) return null
  return { ...d, files, total: totalOf(files) }
}

/** A stash (design §10): its tracked changes against the commit it was made on (the first parent), and the untracked
 *  files it took, which git keeps in a third parent with no history (so against the empty tree). null for a commit with
 *  fewer than two parents, which no stash is. */
export async function readStashDetail(root: string, hash: string, run: Run = git): Promise<GitStashDetail | null> {
  const r = await run(
    [...UTF8_LOG, '-c', 'log.showSignature=false', 'show', '-s', '-z', '--no-color', `--format=${DETAIL_FORMAT}`, '--end-of-options', hash, '--'],
    opts(root),
  )
  if (!r.ok) return null
  const d = parseCommitDetail(r.stdout)
  if (!d || d.parents.length < 2) return null
  const files = await readChanges(root, d.parents[0], d.hash, run)
  if (!files) return null
  const third = d.parents[2]
  const untrackedFiles = third === undefined ? null : await readChanges(root, emptyTreeFor(third), third, run)
  if (third !== undefined && !untrackedFiles) return null
  return {
    hash: d.hash,
    base: d.parents[0],
    message: d.message.split('\n')[0],
    author: d.author,
    email: d.email,
    time: d.time,
    files,
    total: totalOf(files),
    untracked: third === undefined || !untrackedFiles ? null : { commit: third, files: untrackedFiles, total: totalOf(untrackedFiles) },
  }
}

const withBinary = (r: { diff: string; truncated: boolean }): GitDiffReply => ({ ...r, binary: /^Binary files .* differ$/m.test(r.diff) })

type PatchTarget = { path: string; oldPath?: string; side: 'working' | 'staged' }
/** The index against HEAD (staged) or the work tree against the index (working). Prefixes and context pinned: the panel
 *  builds patches from this text for `git apply`, so a person's diff.noprefix, diff.mnemonicPrefix or diff.context must
 *  not change it. */
function patchDiffArgs(t: PatchTarget): string[] {
  const paths = t.oldPath !== undefined ? [t.oldPath, t.path] : [t.path]
  return [...QUOTEPATH_OFF, ...NO_INDEX_WRITE, 'diff', ...PLAIN, ...PATCH_SHAPE, ...(t.side === 'staged' ? ['--cached'] : []), '-M', '--', ...paths]
}

/** What a picked-lines write is built from: one read of the diff, as the panel shows it (`shown`, UTF-8) and as git
 *  wrote it (`bytes`, one character per byte). A line that is not UTF-8 shows replacement characters but keeps its
 *  bytes in the patch; the two split into the same lines, since no UTF-8 decoding swallows a newline byte. */
export async function readPatchSource(
  t: PatchTarget & { root: string },
  run?: Run
): Promise<{ shown: string; bytes: string; truncated: boolean; binary: boolean } | null> {
  const r = await boundedDiffBytes(patchDiffArgs(t), t.root, { run })
  if (!r) return null
  const shown = r.out.toString('utf8')
  return { shown, bytes: r.out.toString('latin1'), truncated: r.truncated, binary: withBinary({ diff: shown, truncated: false }).binary }
}

/** One file's diff: a commit against its first parent, the index against HEAD (staged), or the work tree against the
 *  index (working), where a file the index does not have is shown all added. */
export async function readDiff(t: GitDiffTarget, run?: Run): Promise<GitDiffReply | null> {
  const paths = t.oldPath !== undefined ? [t.oldPath, t.path] : [t.path]
  if (typeof t.side === 'object') {
    const hash = t.side.commit
    if (t.side.base !== undefined) {
      const file = { id: '', path: t.path, ...(t.oldPath !== undefined ? { oldPath: t.oldPath } : {}), status: 'modified' as const }
      const r = await readFileDiff(t.root, t.side.base, hash, file, { run })
      return r && withBinary(r)
    }
    const p = await (run ?? git)(['rev-list', '--parents', '-n', '1', '--end-of-options', hash, '--'], opts(t.root))
    if (!p.ok) return null
    const first = p.stdout.trim().split(' ')[1]
    const file = { id: '', path: t.path, ...(t.oldPath !== undefined ? { oldPath: t.oldPath } : {}), status: 'modified' as const }
    const r = await readFileDiff(t.root, first ?? emptyTreeFor(hash), hash, file, { run })
    return r && withBinary(r)
  }
  const r = await boundedDiff(patchDiffArgs({ ...t, side: t.side }), t.root, { run })
  if (!r) return null
  if (r.diff !== '' || t.side === 'staged') return withBinary(r)
  // `H` tracked (so nothing differs), `?` untracked and not ignored. Anything else, an ignored file or a path inside
  // .git, answers nothing: the panel never reads a file git does not show.
  const listed = await (run ?? git)([...QUOTEPATH_OFF, 'ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard', '--', t.path], opts(t.root))
  if (!listed.ok) return null
  if (!listed.stdout.startsWith('? ')) return { diff: '', truncated: false, binary: false }
  return untrackedDiff(path.join(t.root, t.path))
}

/** A file the index does not have, read as git would show it added. A link is its target, as git stores it, never the
 *  file it points at (which may be outside the work tree). */
async function untrackedDiff(file: string): Promise<GitDiffReply | null> {
  const st = await fs.lstat(file).catch(() => null)
  if (!st) return { diff: '', truncated: false, binary: false }
  if (st.isSymbolicLink()) return { diff: addedFileDiff(await fs.readlink(file)), truncated: false, binary: false }
  if (st.isDirectory()) return { diff: '', truncated: false, binary: false, folder: true }
  if (!st.isFile()) return null
  const handle = await fs.open(file, 'r')
  let buf: Buffer
  try {
    const want = Buffer.alloc(Math.min(st.size, DIFF_MAX_BYTES + 1))
    const { bytesRead } = await handle.read(want, 0, want.length, 0)
    buf = want.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
  if (buf.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { diff: '', truncated: false, binary: true }
  const truncated = buf.length > DIFF_MAX_BYTES
  let text = buf.subarray(0, DIFF_MAX_BYTES).toString('utf8')
  if (truncated) text = text.slice(0, text.lastIndexOf('\n') + 1)
  return { diff: addedFileDiff(text), truncated, binary: false }
}

/** A whole text as one added hunk, as git prints a new file's: lines split on LF only (a CRLF line keeps its CR), and
 *  git's line when the text has no final newline. */
export function addedFileDiff(text: string): string {
  if (text === '') return ''
  const endsWithNewline = text.endsWith('\n')
  const lines = (endsWithNewline ? text.slice(0, -1) : text).split('\n')
  const header = lines.length === 1 ? '@@ -0,0 +1 @@' : `@@ -0,0 +1,${lines.length} @@`
  return [header, ...lines.map((l) => '+' + l), ...(endsWithNewline ? [] : ['\\ No newline at end of file'])].join('\n') + '\n'
}

/** The last commit's message and whether HEAD is already on its upstream; null before the first commit. */
export async function readAmendInfo(root: string, run: Run = git): Promise<GitAmendInfo | null> {
  const log = await run([...UTF8_LOG, '-c', 'log.showSignature=false', 'log', '-1', '--no-color', '--format=%B'], opts(root))
  if (!log.ok) return null
  const message = log.stdout.replace(/\n+$/, '')
  const up = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], opts(root))
  const upstream = up.ok ? up.stdout.trim() : ''
  if (upstream === '') return { message, upstream: null, pushed: false }
  const pushed = await run(['merge-base', '--is-ancestor', 'HEAD', '@{upstream}'], opts(root))
  return { message, upstream, pushed: pushed.ok }
}

/** The repository's work trees, the main one first. */
export async function readWorkTrees(root: string, run: Run = git): Promise<GitWorkTree[] | null> {
  try {
    const rows = await listGitWorktrees(root, run)
    return rows.map((r, i) => ({ path: path.resolve(r.path), branch: r.branch, main: i === 0 }))
  } catch {
    return null
  }
}

// What the Git panel reads from git (design §4, §5, §6, §7 read only) besides the daily loop's reads, which are in core
// (src/core/git/reads.ts). Every read leaves the index alone: status with --no-optional-locks, diffs with
// diff.autoRefreshIndex=false, so a person's or agent's `git add` never meets an index.lock this panel holds. None
// throws; null means git could not answer.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git, listGitWorktrees } from '../../core/worktrees/git'
import { QUOTEPATH_OFF, NO_INDEX_WRITE, readChanges, totalOf } from '../../core/git/changes'
import { DETAIL_FORMAT, UTF8_LOG, logArgs, logPageSize, parseCommitDetail, parseLog } from '../../core/git/log'
import { REFS_FORMAT, STASH_FORMAT, parseRefs, parseStashList } from '../../core/git/refs'
import type { GitCommitDetail, GitLogPage, GitResetLoss, GitSidebarRefs, GitStashDetail, GitWorkTree } from '../../core/git/panelTypes'
import { emptyTreeFor, lines, opts, readRemoteNames, type Run } from '../../core/git/reads'
// The daily loop's reads moved to core (server Git writes, R2b Part 2): main's IPC and the other git files still find them here
export { repoTop, readStatus, readRemoteNames, readPullRebase, readOperation, readPatchSource, readDiff, addedFileDiff, readAmendInfo } from '../../core/git/reads'

const NUL = String.fromCharCode(0)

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

/** The repository's work trees, the main one first. */
export async function readWorkTrees(root: string, run: Run = git): Promise<GitWorkTree[] | null> {
  try {
    const rows = await listGitWorktrees(root, run)
    return rows.map((r, i) => ({ path: path.resolve(r.path), branch: r.branch, main: i === 0 }))
  } catch {
    return null
  }
}

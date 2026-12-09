// The Git panel's search, file history, two-commit compare and blame (git panel design §10): reads only, never a write.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { QUOTEPATH_OFF, readChanges, totalOf } from '../../core/git/changes'
import { blameArgs, parseBlame } from '../../core/git/blame'
import { fileHistoryArgs, parseFileHistory, parseLog, searchArgs } from '../../core/git/log'
import { GIT_BLAME_MAX_BYTES, GIT_SEARCH_MAX, type GitBlame, type GitCommitRow, type GitCompare, type GitFileHistory, type GitSearchReply, type GitSearchRequest } from '../../core/git/panelTypes'

type Run = typeof git

const READ_TIMEOUT_MS = 30_000
/** A content search reads every commit's diff: it may take a while on a big history. */
const CONTENT_TIMEOUT_MS = 120_000
/** A blame walks the file's whole history: slow on a long one. */
const BLAME_TIMEOUT_MS = 120_000
const NUL = String.fromCharCode(0)
const opts = (cwd: string, timeoutMs = READ_TIMEOUT_MS): { cwd: string; timeoutMs: number; trim: false } => ({ cwd, timeoutMs, trim: false })

/** A text that may be the start of a commit's hash (sha1 or sha256). */
const HEX = /^[0-9a-fA-F]{4,64}$/

/** At most this many objects a short prefix names are looked at: 4 hex characters can name many in a big repository. */
const HASH_CANDIDATES_MAX = 20

/** Whether the graph's scope shows the commit: the current branch's history, or any branch, remote branch or tag. Not a
 *  commit (a tree or blob a prefix also names) answers no. */
async function inScope(root: string, hash: string, scope: 'all' | 'current', run: Run): Promise<boolean> {
  if ((await run(['merge-base', '--is-ancestor', hash, 'HEAD'], opts(root))).ok) return true
  if (scope === 'current') return false
  const r = await run(['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${hash}`, 'refs/heads', 'refs/remotes', 'refs/tags'], opts(root))
  return r.ok && r.stdout.trim() !== ''
}

/** The commits a hash prefix names that the graph's scope shows. Every object with the prefix is looked at
 *  (`--disambiguate`), so a branch or tag named like the text neither matches nor hides the commit, and a prefix two
 *  commits share lists both. */
async function commitsByHash(root: string, req: GitSearchRequest, run: Run): Promise<GitCommitRow[]> {
  const prefix = req.text.toLowerCase()
  const r = await run(['rev-parse', `--disambiguate=${prefix}`], opts(root))
  if (!r.ok) return []
  const candidates = r.stdout
    .split('\n')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(prefix))
    .slice(0, HASH_CANDIDATES_MAX)
  const shown = await Promise.all(candidates.map((h) => inScope(root, h, req.scope, run)))
  const hashes = candidates.filter((_, i) => shown[i])
  if (hashes.length === 0) return []
  const rows = await run(
    ['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false', 'log', '--no-color', '--decorate=full', '-z', '--no-walk', `--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D`, '--end-of-options', ...hashes, '--'],
    opts(root),
  )
  // An annotated tag the prefix names peels to a commit whose own hash is another
  return rows.ok ? parseLog(rows.stdout).rows.filter((x) => x.hash.startsWith(prefix)) : []
}

/** The content search running in each repository: a new one stops it, as typing or a ref move starts another. */
const contentRuns = new Map<string, AbortController>()

/** Commits whose message or author holds the text, or whose hash starts with it, and with content asked those that
 *  added or removed it: one list, newest author time first, at most GIT_SEARCH_MAX. Null when git gave no answer. */
export async function searchCommits(root: string, req: GitSearchRequest, run: Run = git): Promise<GitSearchReply | null> {
  // The root ipc checked, the same string for the same repository each time
  const key = root
  contentRuns.get(key)?.abort()
  const stop = req.content ? new AbortController() : null
  if (stop) contentRuns.set(key, stop)
  const quick = Promise.all((['message', 'author'] as const).map((k) => run(searchArgs(k, req), opts(root))))
  const slow = stop ? run(searchArgs('content', req), { ...opts(root, CONTENT_TIMEOUT_MS), signal: stop.signal }) : Promise.resolve(null)
  const [reads, content, byHash] = await Promise.all([quick, slow, HEX.test(req.text) ? commitsByHash(root, req, run) : Promise.resolve([])])
  if (stop && contentRuns.get(key) === stop) contentRuns.delete(key)
  if (reads.some((r) => !r.ok)) return null
  const found = new Map<string, GitCommitRow>()
  let capped = false
  for (const row of byHash) found.set(row.hash, row)
  // A content search that ran out of time or was stopped leaves the rest standing
  const contentFailed = content !== null && !content.ok
  for (const r of content?.ok ? [...reads, content] : reads) {
    const page = parseLog(r.stdout, GIT_SEARCH_MAX)
    capped ||= page.more
    for (const row of page.rows) if (!found.has(row.hash)) found.set(row.hash, row)
  }
  const rows = [...found.values()].sort((a, b) => b.time - a.time)
  return { rows: rows.slice(0, GIT_SEARCH_MAX), capped: capped || rows.length > GIT_SEARCH_MAX, ...(contentFailed ? { contentFailed: true as const } : {}) }
}

/** One file's commits across renames, with the path it had in each. The path is read literally, never as a pattern. */
export async function readFileHistory(root: string, req: { path: string; scope: 'all' | 'current' }, run: Run = git): Promise<GitFileHistory | null> {
  const r = await run([...QUOTEPATH_OFF, ...fileHistoryArgs(req.path, req.scope)], opts(root))
  if (!r.ok) return null
  const { rows, paths } = parseFileHistory(r.stdout)
  return { rows: rows.slice(0, GIT_SEARCH_MAX), paths, capped: rows.length > GIT_SEARCH_MAX }
}

/** What changed from one commit to another: from is the older, as the panel orders them. */
export async function readCompare(root: string, req: { from: string; to: string }, run: Run = git): Promise<GitCompare | null> {
  const [from, to] = await olderFirst(root, req.from, req.to, run)
  const files = await readChanges(root, from, to, run)
  if (!files) return null
  return { from, to, files, total: totalOf(files) }
}

/** The two commits older first: by ancestry when one holds the other, else by author time. The panel orders them by
 *  graph row, which a search or file history (or a commit outside them) cannot tell. */
async function olderFirst(root: string, a: string, b: string, run: Run): Promise<[string, string]> {
  if (a === b || (await run(['merge-base', '--is-ancestor', a, b], opts(root))).ok) return [a, b]
  if ((await run(['merge-base', '--is-ancestor', b, a], opts(root))).ok) return [b, a]
  const t = await run(['log', '--no-walk=unsorted', '--no-color', '--format=%at', '--end-of-options', a, b, '--'], opts(root))
  const [ta, tb] = t.ok ? t.stdout.trim().split('\n').map(Number) : [0, 0]
  return tb < ta ? [b, a] : [a, b]
}

/** The file's size at the revision, or on disk for the work tree; null when it is not there. */
async function sizeOf(root: string, rev: string | 'working', file: string, run: Run): Promise<number | null> {
  if (rev === 'working') {
    try {
      const st = await fs.stat(path.join(root, file))
      return st.isFile() ? st.size : null
    } catch {
      return null
    }
  }
  const r = await run(['cat-file', '-s', `${rev}:${file}`], opts(root))
  if (!r.ok) return null
  const n = Number(r.stdout.trim())
  return Number.isFinite(n) ? n : null
}

/** A blame.ignoreRevsFile setting naming a file that is missing, as set: git then refuses every blame, and no setting
 *  on the command line clears it (measured on git 2.45). Asked of the setting and the file, not of git's words, which a
 *  git in another language says otherwise. A relative path is the work tree's, `~/` the home folder's. */
async function missingIgnoreRevs(root: string, run: Run): Promise<string | null> {
  const r = await run(['config', '--get-all', 'blame.ignoreRevsFile'], opts(root))
  if (!r.ok) return null
  for (const file of r.stdout.split(/\r?\n/).filter((l) => l !== '')) {
    const abs = file.startsWith('~/') ? path.join(os.homedir(), file.slice(2)) : path.resolve(root, file)
    if (!(await fs.stat(abs).then(() => true, () => false))) return file
  }
  return null
}

/** Every line of the file and the commit that last changed it, at a commit or in the work tree (lines not committed
 *  yet as null). A file over maxBytes is not blamed, and one with a NUL byte is binary. Null when the revision has no
 *  such file or git gave no answer. */
export async function readBlame(
  root: string,
  t: { rev: string | 'working'; path: string },
  run: Run = git,
  o: { maxBytes?: number } = {}
): Promise<GitBlame | null> {
  const size = await sizeOf(root, t.rev, t.path, run)
  if (size === null) return null
  if (size > (o.maxBytes ?? GIT_BLAME_MAX_BYTES)) return { kind: 'tooBig' }
  const r = await run(blameArgs(t.rev, t.path), opts(root, BLAME_TIMEOUT_MS))
  if (!r.ok) {
    const missing = await missingIgnoreRevs(root, run)
    return missing !== null ? { kind: 'ignoreRevs', file: missing } : null
  }
  const { lines, commits } = parseBlame(r.stdout)
  if (lines.some((l) => l.text.includes(NUL))) return { kind: 'binary' }
  return { kind: 'lines', lines, commits }
}

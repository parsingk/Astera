// The Git panel's search, file history, two-commit compare and blame (git panel design §10): reads only, never a write.
import { promises as fs } from 'node:fs'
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

/** The commit a hash prefix names, when it is one and the graph's scope shows it: a branch or tag that happens to be
 *  named like the text is not a match, and a commit no branch holds (the scope's) is not listed. */
async function commitByHash(root: string, req: GitSearchRequest, run: Run): Promise<GitCommitRow | null> {
  const prefix = req.text.toLowerCase()
  const r = await run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${prefix}^{commit}`], opts(root))
  const hash = r.ok ? r.stdout.trim() : ''
  if (!hash.startsWith(prefix)) return null
  const inScope =
    req.scope === 'current'
      ? (await run(['merge-base', '--is-ancestor', hash, 'HEAD'], opts(root))).ok
      : (await run(['merge-base', '--is-ancestor', hash, 'HEAD'], opts(root))).ok ||
        ((await run(['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${hash}`, 'refs/heads', 'refs/remotes', 'refs/tags'], opts(root))).stdout.trim() !== '')
  if (!inScope) return null
  const row = await run(
    ['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'log.showSignature=false', 'log', '--no-color', '--decorate=full', '-z', '--no-walk', `--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D`, '--end-of-options', hash, '--'],
    opts(root),
  )
  return row.ok ? (parseLog(row.stdout).rows[0] ?? null) : null
}

/** Commits whose message or author holds the text, or whose hash starts with it, and with content asked those that
 *  added or removed it: one list, newest author time first, at most GIT_SEARCH_MAX. Null when git gave no answer. */
export async function searchCommits(root: string, req: GitSearchRequest, run: Run = git): Promise<GitSearchReply | null> {
  const kinds: ('message' | 'author' | 'content')[] = req.content ? ['message', 'author', 'content'] : ['message', 'author']
  const [reads, byHash] = await Promise.all([
    Promise.all(kinds.map((k) => run(searchArgs(k, req), opts(root, k === 'content' ? CONTENT_TIMEOUT_MS : READ_TIMEOUT_MS)))),
    HEX.test(req.text) ? commitByHash(root, req, run) : Promise.resolve(null),
  ])
  if (reads.some((r) => !r.ok)) return null
  const found = new Map<string, GitCommitRow>()
  let capped = false
  if (byHash) found.set(byHash.hash, byHash)
  for (const r of reads) {
    const page = parseLog(r.stdout, GIT_SEARCH_MAX)
    capped ||= page.more
    for (const row of page.rows) if (!found.has(row.hash)) found.set(row.hash, row)
  }
  const rows = [...found.values()].sort((a, b) => b.time - a.time)
  return { rows: rows.slice(0, GIT_SEARCH_MAX), capped: capped || rows.length > GIT_SEARCH_MAX }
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
  const files = await readChanges(root, req.from, req.to, run)
  if (!files) return null
  return { from: req.from, to: req.to, files, total: totalOf(files) }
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
  if (!r.ok) return null
  const { lines, commits } = parseBlame(r.stdout)
  if (lines.some((l) => l.text.includes(NUL))) return { kind: 'binary' }
  return { kind: 'lines', lines, commits }
}

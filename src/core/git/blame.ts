// A file's blame for the Git panel's blame tab (git panel design §10): the arguments and the `--porcelain` parse.
// Node-free; main runs git (src/main/git/history.ts readBlame).
import type { GitBlameCommit, GitBlameLine } from './panelTypes'

/** `git blame --porcelain` at a commit, or on the work tree (what is not committed yet included) with no revision. The
 *  revision is a hash main checked, so it can never read as an option; the path comes after `--`. */
export function blameArgs(rev: string | 'working', path: string): string[] {
  return ['-c', 'i18n.logOutputEncoding=UTF-8', 'blame', '--porcelain', ...(rev === 'working' ? [] : [rev]), '--', path]
}

/** A group's first line: the commit (sha1 or sha256), its line in that commit, its line in the file, and on the first
 *  line of a run how many lines follow from it. */
const HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ \d+( \d+)?$/
/** The hash git gives a line not committed yet. */
const UNCOMMITTED = /^0+$/

/** Every line of the file with the commit that last changed it, and each commit's author, time and summary, read the
 *  first time the commit shows (porcelain gives them once). A line not committed yet has hash null. */
export function parseBlame(stdout: string): { lines: GitBlameLine[]; commits: Record<string, GitBlameCommit> } {
  const lines: GitBlameLine[] = []
  const commits: Record<string, GitBlameCommit> = {}
  let hash: string | null = null
  let fresh: GitBlameCommit | null = null
  for (const raw of stdout.split('\n')) {
    if (raw.startsWith('\t')) {
      const text = raw.slice(1)
      lines.push({ hash, text: text.endsWith('\r') ? text.slice(0, -1) : text })
      continue
    }
    const m = HEADER.exec(raw)
    if (m) {
      hash = UNCOMMITTED.test(m[1]) ? null : m[1]
      fresh = hash !== null && !(hash in commits) ? { author: '', time: 0, summary: '' } : null
      if (fresh && hash !== null) commits[hash] = fresh
      continue
    }
    if (!fresh) continue
    const sp = raw.indexOf(' ')
    const key = sp < 0 ? raw : raw.slice(0, sp)
    const value = sp < 0 ? '' : raw.slice(sp + 1)
    if (key === 'author') fresh.author = value
    else if (key === 'author-time') fresh.time = Number(value) || 0
    else if (key === 'summary') fresh.summary = value
  }
  return { lines, commits }
}

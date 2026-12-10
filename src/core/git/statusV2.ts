// `git status --porcelain=v2 -z --branch` parsed keeping the index and work-tree columns apart: the Git panel lists
// a partly staged file under both, which `foldStatus` (status.ts) cannot tell. Node-free.
import { CHANGES_MAX_FILES } from './changedFile'
import type { GitFileState, GitStatusEntry, GitStatusSummary } from './panelTypes'

const NUL = String.fromCharCode(0)

const LETTER: Record<string, GitFileState> = {
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'typechange',
}

const column = (c: string): GitFileState | null => LETTER[c] ?? null

/** The path of a `1` or `2` record: everything after its fixed fields, spaces included. */
function pathAfter(rec: string, fields: number): string {
  let at = 0
  for (let n = 0; n < fields; n++) {
    at = rec.indexOf(' ', at) + 1
    if (at === 0) return ''
  }
  return rec.slice(at)
}

export function parseStatusV2(stdout: string, maxEntries: number = CHANGES_MAX_FILES): GitStatusSummary {
  const out: GitStatusSummary = { branch: null, head: null, upstream: null, ahead: null, behind: null, entries: [], total: 0 }
  const push = (e: GitStatusEntry): void => {
    out.total++
    if (out.entries.length < maxEntries) out.entries.push(e)
  }
  const fields = stdout.split(NUL)
  for (let i = 0; i < fields.length; i++) {
    const rec = fields[i]
    if (rec.startsWith('# ')) {
      const sp = rec.indexOf(' ', 2)
      const key = sp < 0 ? rec.slice(2) : rec.slice(2, sp)
      const value = sp < 0 ? '' : rec.slice(sp + 1)
      if (key === 'branch.oid') out.head = value === '(initial)' ? null : value
      else if (key === 'branch.head') out.branch = value === '(detached)' ? null : value
      else if (key === 'branch.upstream') out.upstream = value
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(value)
        if (m) {
          out.ahead = Number(m[1])
          out.behind = Number(m[2])
        }
      }
      continue
    }
    const kind = rec[0]
    if (kind === '1') {
      // 1 XY sub mH mI mW hH hI path
      push({ path: pathAfter(rec, 8), index: column(rec[2]), worktree: column(rec[3]) })
    } else if (kind === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path, then the source path in the next field
      const oldPath = fields[++i] ?? ''
      push({ path: pathAfter(rec, 9), oldPath, index: column(rec[2]), worktree: column(rec[3]) })
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      push({ path: pathAfter(rec, 10), index: 'conflicted', worktree: 'conflicted' })
    } else if (kind === '?') {
      push({ path: rec.slice(2), index: null, worktree: 'untracked' })
    }
    // '!' (ignored) and the trailing empty field are left out.
  }
  return out
}

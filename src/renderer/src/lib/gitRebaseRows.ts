// The interactive rebase dialog's rows (git panel design §10, board G5d). Pure: the dialog keeps the rows in state and
// asks these for what to draw and whether 리베이스 시작 may run.
import type { GitRebaseAction, GitRebaseCommit, GitRebaseStep } from '../../../core/git/panelTypes'

/** One commit as the person left it: its action, and its message (the edited one while reword). */
export type RebaseRow = { hash: string; action: GitRebaseAction; message: string }
/** Why 리베이스 시작 cannot run, in the order the dialog checks. unchanged says nothing under the list. */
export type RebaseRefusal = 'emptyMessage' | 'orphanFold' | 'allDropped' | 'unchanged'

const trimEnd = (s: string): string => s.replace(/\s+$/, '')

export function initialRows(commits: readonly GitRebaseCommit[]): RebaseRow[] {
  return commits.map((c) => ({ hash: c.hash, action: 'pick', message: trimEnd(c.message) }))
}

export function moveRow(rows: readonly RebaseRow[], from: number, to: number): RebaseRow[] {
  const out = rows.slice()
  const [r] = out.splice(from, 1)
  out.splice(to, 0, r)
  return out
}

/** Whether row i may squash or fix up: a kept row above takes it in (git refuses a fold with none). */
export function canFold(rows: readonly RebaseRow[], i: number): boolean {
  return rows.slice(0, i).some((r) => r.action !== 'drop')
}

/** A row's action as git will see it: a reword that keeps the commit's own text is a pick. */
function effective(r: RebaseRow, byHash: ReadonlyMap<string, GitRebaseCommit>): GitRebaseAction {
  if (r.action !== 'reword') return r.action
  const c = byHash.get(r.hash)
  return c !== undefined && trimEnd(c.message) === trimEnd(r.message) ? 'pick' : 'reword'
}

/** How many rows from the top are the commits as they were, in their places: git keeps those commits as they are. */
function unchangedPrefix(commits: readonly GitRebaseCommit[], rows: readonly RebaseRow[]): number {
  const byHash = new Map(commits.map((c) => [c.hash, c]))
  let i = 0
  while (i < rows.length && i < commits.length && rows[i].hash === commits[i].hash && effective(rows[i], byHash) === 'pick') i++
  return i
}

/** The steps for main, or why there are none: a blank reword, a fold with no kept row above, every row dropped, or
 *  nothing changed. */
export function rebaseSteps(commits: readonly GitRebaseCommit[], rows: readonly RebaseRow[]): { ok: true; steps: GitRebaseStep[] } | { ok: false; reason: RebaseRefusal } {
  if (rows.some((r) => r.action === 'reword' && r.message.trim() === '')) return { ok: false, reason: 'emptyMessage' }
  if (rows.some((r, i) => (r.action === 'squash' || r.action === 'fixup') && !canFold(rows, i))) return { ok: false, reason: 'orphanFold' }
  if (rows.every((r) => r.action === 'drop')) return { ok: false, reason: 'allDropped' }
  if (unchangedPrefix(commits, rows) === rows.length) return { ok: false, reason: 'unchanged' }
  const byHash = new Map(commits.map((c) => [c.hash, c]))
  const steps = rows.map((r): GitRebaseStep => {
    const action = effective(r, byHash)
    return action === 'reword' ? { hash: r.hash, action, message: trimEnd(r.message) } : { hash: r.hash, action }
  })
  return { ok: true, steps }
}

/** The pushed commits the rows rewrite: every one from the first row that changes on (a new commit takes a new hash, and
 *  so does every commit after it), a dropped one included. */
export function changedPushed(commits: readonly GitRebaseCommit[], rows: readonly RebaseRow[]): number {
  const from = unchangedPrefix(commits, rows)
  return commits.filter((c, i) => c.pushed && i >= from).length
}

/** The rows after the commits were read again (the repository moved under the dialog): the person's rows for the
 *  commits still there, in their order with their actions and messages, then the commits new to the list, kept. */
export function mergeRows(prev: readonly RebaseRow[], commits: readonly GitRebaseCommit[]): RebaseRow[] {
  const now = new Set(commits.map((c) => c.hash))
  const kept = prev.filter((r) => now.has(r.hash))
  const had = new Set(kept.map((r) => r.hash))
  return [...kept, ...initialRows(commits.filter((c) => !had.has(c.hash)))]
}

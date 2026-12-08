// A git diff in two columns for the Git panel's diff tab (git panel design §6): the rows the unified view draws, paired
// hunk by hunk with the kube confirmation's own pairing (sideBySide.ts), so a removed line is never set beside an
// added line of another hunk. File header lines are left out.
import type { DiffRow } from './diffLines'
import { toSideBySide, type SideRow } from './sideBySide'

export type GitSplitRow = { hunk: string } | SideRow

export function gitSideBySideRows(rows: DiffRow[]): GitSplitRow[] {
  const out: GitSplitRow[] = []
  let run: { kind: 'ctx' | 'add' | 'del'; text: string; oldNo?: number; newNo?: number }[] = []
  const flush = (): void => {
    if (run.length > 0) out.push(...toSideBySide(run))
    run = []
  }
  for (const r of rows) {
    if (r.kind === 'hunk') {
      flush()
      out.push({ hunk: r.text })
    } else if (r.kind !== 'meta') {
      run.push({ kind: r.kind, text: r.text, ...(r.oldNo !== undefined ? { oldNo: r.oldNo } : {}), ...(r.newNo !== undefined ? { newNo: r.newNo } : {}) })
    }
  }
  flush()
  return out
}

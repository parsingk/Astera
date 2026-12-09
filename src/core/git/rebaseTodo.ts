// The todo the Git panel hands git for an interactive rebase (git panel design §10). git reads it in place of the one
// it would open an editor on: one line per commit in the order the person left them. A reword is a pick followed by an
// amend reading the new message from its file, so no editor starts and the message is taken as written
// (--cleanup=whitespace keeps a line that starts with #). A drop is written out: git refuses a todo that leaves a
// commit out (rebase.missingCommitsCheck=error), which is how a commit nobody showed the person is never lost.
import type { GitRebaseStep } from './panelTypes'

/** `s` in sh single quotes: a quote inside closes them, is escaped, and opens them again. */
export function shq(s: string): string {
  return `'${s.split("'").join("'\\''")}'`
}

/** The todo for `steps`; msgPath(i) is the i-th reword's message file, counted from 1. */
export function rebaseTodo(steps: GitRebaseStep[], msgPath: (i: number) => string): string {
  let rewords = 0
  const lines: string[] = []
  for (const s of steps) {
    if (s.action !== 'reword') {
      lines.push(`${s.action} ${s.hash}`)
      continue
    }
    rewords += 1
    lines.push(`pick ${s.hash}`, `exec git commit --amend --allow-empty --cleanup=whitespace -F ${shq(msgPath(rewords))}`)
  }
  return lines.map((l) => l + '\n').join('')
}

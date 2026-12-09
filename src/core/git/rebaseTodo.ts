// The todo the Git panel hands git for an interactive rebase (git panel design §10). git reads it in place of the one
// it would open an editor on, in the order the person left the rows; no editor starts.
//
// A kept row and the folds after it make one chain. A chain whose message the panel sets (its first row reworded, or a
// squash in it) runs between two execs: the first notes HEAD before the chain, the last amends HEAD with the prepared
// message only when HEAD moved since. A pick git skips or drops as empty (the person pressed 건너뛰기, or resolved a
// conflict to nothing) leaves HEAD where it was, so the commit before it is never given that message. Each squash is
// folded as a fixup and the chain's message joined here, not by git: git with no editor cleans a squash message in
// strip mode, which removes every line starting with #, the person's own included. `--cleanup=whitespace` keeps them.
// A drop is written out: git refuses a todo that leaves a commit out (rebase.missingCommitsCheck=error), which is how
// a commit nobody showed the person is never lost.
import type { GitRebaseStep } from './panelTypes'

/** `s` in sh single quotes: a quote inside closes them, is escaped, and opens them again. */
export function shq(s: string): string {
  return `'${s.split("'").join("'\\''")}'`
}

const tidy = (s: string): string => s.replace(/\r\n/g, '\n').replace(/\s+$/, '')

type Chain = { lines: string[]; hashes: string[]; texts: string[]; reword: boolean }

/** The todo for `steps`, and the message files to write beside it (`<n>.msg`, n counting the chains whose message the
 *  panel sets, from 1). `message(hash)`: a commit's own message. `file(name)`: a file's path as git's sh reads it.
 *  `updateRefs`: branches to move, each after the chain (or the drop) holding the commit it points at, as git's own
 *  rebase.updateRefs would. */
export function rebaseTodo(
  steps: GitRebaseStep[],
  o: { message: (hash: string) => string; file: (name: string) => string; updateRefs?: { ref: string; at: string }[] }
): { todo: string; files: { name: string; text: string }[] } {
  const out: string[] = []
  const files: { name: string; text: string }[] = []
  const refsAt = (hashes: string[]): string[] => (o.updateRefs ?? []).filter((u) => hashes.includes(u.at)).map((u) => `update-ref ${u.ref}`)
  let chain: Chain | null = null
  const close = (): void => {
    if (chain === null) return
    const c = chain
    chain = null
    if (!c.reword && c.texts.length === 1) {
      out.push(...c.lines, ...refsAt(c.hashes))
      return
    }
    const n = files.length + 1
    const head = shq(o.file(`${n}.head`))
    files.push({ name: `${n}.msg`, text: c.texts.join('\n\n') + '\n' })
    out.push(
      `exec git rev-parse HEAD >${head}`,
      ...c.lines,
      `exec test "$(git rev-parse HEAD)" = "$(cat ${head})" || git commit --amend --allow-empty --cleanup=whitespace -F ${shq(o.file(`${n}.msg`))}`,
      ...refsAt(c.hashes)
    )
  }
  for (const s of steps) {
    if (s.action === 'pick' || s.action === 'reword') {
      close()
      chain = { lines: [`pick ${s.hash}`], hashes: [s.hash], texts: [tidy(s.action === 'reword' ? (s.message ?? '') : o.message(s.hash))], reword: s.action === 'reword' }
    } else if (chain === null) {
      // A drop before any kept row (a fold there is refused in ipc.ts)
      out.push(`${s.action} ${s.hash}`, ...refsAt([s.hash]))
    } else {
      const c: Chain = chain
      c.hashes.push(s.hash)
      if (s.action === 'squash') {
        c.lines.push(`fixup ${s.hash}`)
        c.texts.push(tidy(o.message(s.hash)))
      } else c.lines.push(`${s.action} ${s.hash}`)
    }
  }
  close()
  return { todo: out.map((l) => l + '\n').join(''), files }
}

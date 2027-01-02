// One file's diff as its screen draws it (Mobile M3c design §6). A hunk's header says how many lines each side has, and lines are
// taken for the hunk's until both are used up: one that looks like a header there is a line of the file.
import { inOrder } from '../../../../src/core/prompts/toolRequest'

export type DiffRow =
  /** Where the next lines are now, and what git says they are in. */
  | { kind: 'hunk'; at: number; text: string }
  /** `was` and `now`: the line's number before and after. */
  | { kind: 'add' | 'del' | 'same'; was?: number; now?: number; text: string }
  /** The line above is the last, and does not end. */
  | { kind: 'note'; note: 'no-newline' }

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?([^]*)$/
const KINDS = { '+': 'add', '-': 'del', ' ': 'same' } as const
/** Of a longer line the start is shown: one of a bundle or of data can be the whole file. */
const LINE_MAX = 2_000

/** A character that turns the text after it around, or is none to see, by its number. */
const shown = (text: string): string => inOrder(text).replace(/[^\P{Cc}\t]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
const line = (text: string): string => (text.length > LINE_MAX ? `${shown(text.slice(0, LINE_MAX))}…` : shown(text))

export function diffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = []
  let [was, now, wasLeft, nowLeft] = [0, 0, 0, 0]
  // After the last end of a line there is nothing, or a line that was cut
  for (const l of patch.split('\n').slice(0, -1)) {
    const kind = wasLeft > 0 || nowLeft > 0 ? KINDS[(l[0] ?? ' ') as keyof typeof KINDS] : undefined
    if (kind) {
      rows.push({ kind, ...(kind === 'add' ? {} : { was: was++ }), ...(kind === 'del' ? {} : { now: now++ }), text: l.slice(1) })
      if (kind !== 'add') wasLeft--
      if (kind !== 'del') nowLeft--
      continue
    }
    const h = HUNK.exec(l)
    if (h) {
      ;[was, now, wasLeft, nowLeft] = [Number(h[1]), Number(h[3]), Number(h[2] ?? 1), Number(h[4] ?? 1)]
      rows.push({ kind: 'hunk', at: now, text: h[5].trim() })
    } else if (l.startsWith('\\') && rows.length > 0) rows.push({ kind: 'note', note: 'no-newline' })
  }
  // How a line ends is shown where only some of the changed ones end so, for that may be all that changed
  const some = rows.some((r) => (r.kind === 'add' || r.kind === 'del') && !r.text.endsWith('\r'))
  return rows.map((r) => (r.kind === 'note' ? r : { ...r, text: line(r.text.endsWith('\r') && (r.kind === 'same' || !some) ? r.text.slice(0, -1) : r.text) }))
}

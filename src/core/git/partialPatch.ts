// A patch of the lines a person picked in one file's diff (Git panel design §7, by hunk and by line). The renderer uses
// the line kinds to draw its buttons; main builds the patch from its own fresh read of the diff and hands it to
// `git apply`. Node-free: the renderer imports it.
//
// Forward (staging, `git apply --cached`): a picked added line is kept, an unpicked one dropped; a picked removed line
// is kept, an unpicked one stays as context. Reverse (unstaging or discarding, applied with `-R`): the new side must
// match the target whole, so an unpicked added line becomes context and an unpicked removed line is dropped.

export type PatchLineKind = 'meta' | 'hunk' | 'ctx' | 'add' | 'del'

/** A picked set that cannot be split this way: git's "\ No newline at end of file" line would sit before another line
 *  of the patch. The person acts on the whole hunk instead. */
export class PatchSplitError extends Error {}

// The function text runs to the end of the line, whatever it holds: `.` stops at U+2028 and a lone CR, which git
// copies from the function line as they are.
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@([\s\S]*)/
const NOT_PLAIN = /^(new file mode|deleted file mode|rename from|copy from|old mode|similarity index|Binary files|GIT binary patch)/

function linesOf(diff: string): string[] {
  const lines = diff.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** One kind per line, index i = line i of the diff, exactly as lib/diffLines numbers its rows: lines are hunk lines
 *  while either side of the last header has lines left, so a removed line that starts `---` is not a file header. */
export function patchLineKinds(diff: string): PatchLineKind[] {
  const kinds: PatchLineKind[] = []
  let oldLeft = 0
  let newLeft = 0
  for (const line of linesOf(diff)) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('+')) {
        kinds.push('add')
        newLeft--
        continue
      }
      if (line.startsWith('-')) {
        kinds.push('del')
        oldLeft--
        continue
      }
      if (line.startsWith(' ') || line === '') {
        kinds.push('ctx')
        oldLeft--
        newLeft--
        continue
      }
    }
    const h = HUNK.exec(line)
    if (h) {
      oldLeft = h[2] === undefined ? 1 : Number(h[2])
      newLeft = h[4] === undefined ? 1 : Number(h[4])
      kinds.push('hunk')
      continue
    }
    kinds.push('meta')
  }
  return kinds
}

/** A plain modification of one file: one `diff --git` header, at least one hunk, and no line saying it is added,
 *  deleted, renamed, copied, a mode change or binary. Those are staged or discarded by file. */
export function patchable(diff: string): boolean {
  const lines = linesOf(diff)
  const kinds = patchLineKinds(diff)
  let headers = 0
  for (let i = 0; i < lines.length; i++) {
    if (kinds[i] !== 'meta') continue
    if (lines[i].startsWith('diff --git ')) headers++
    if (NOT_PLAIN.test(lines[i])) return false
  }
  return headers === 1 && kinds.includes('hunk')
}

/** The lines of the hunk whose header is line `hunkLine`: its counted lines and the "\" lines among them. */
function hunkBody(lines: string[], kinds: PatchLineKind[], hunkLine: number): number[] {
  const body: number[] = []
  for (let i = hunkLine + 1; i < lines.length; i++) {
    const k = kinds[i]
    if (k === 'ctx' || k === 'add' || k === 'del' || (k === 'meta' && lines[i].startsWith('\\'))) body.push(i)
    else break
  }
  return body
}

/** The add and del lines of the hunk whose header is line `hunkLine`. */
export function hunkChangeLines(diff: string, hunkLine: number): number[] {
  const lines = linesOf(diff)
  const kinds = patchLineKinds(diff)
  if (kinds[hunkLine] !== 'hunk') return []
  return hunkBody(lines, kinds, hunkLine).filter((i) => kinds[i] === 'add' || kinds[i] === 'del')
}

const range = (start: number, count: number): string => (count === 1 ? String(start) : `${start},${count}`)
/** A side's first line, 1-based; a side with no line names the line before it. */
const posOf = (start: number, count: number): number => (count === 0 ? start + 1 : start)
const startOf = (pos: number, count: number): number => (count === 0 ? pos - 1 : pos)

/** A patch of the picked add and del lines only, or null when no picked line changes anything. `reverse` false builds
 *  a patch to apply forward (`git apply --cached`, stage); true builds one to apply with `-R` (unstage, discard).
 *  Throws PatchSplitError when a "\ No newline at end of file" line would end up before another kept line. */
export function buildPartialPatch(diff: string, picked: ReadonlySet<number>, reverse: boolean): string | null {
  const lines = linesOf(diff)
  const kinds = patchLineKinds(diff)
  const first = kinds.indexOf('hunk')
  if (first < 0) return null
  const out = lines.slice(0, first)
  let emitted = false
  /** The emitted hunks' new count minus old count so far. */
  let delta = 0
  for (let h = first; h < lines.length; h++) {
    if (kinds[h] !== 'hunk') continue
    const m = HUNK.exec(lines[h])
    if (!m) continue
    const body = hunkBody(lines, kinds, h)
    if (!body.some((i) => (kinds[i] === 'add' || kinds[i] === 'del') && picked.has(i))) continue
    const kept: string[] = []
    let oldCount = 0
    let newCount = 0
    let lastKept = false
    // A "\" line says the line before it is the last of its side (old for `-`, new for `+`, both for context), so no
    // later line may belong to that side.
    let oldEnded = false
    let newEnded = false
    for (const i of body) {
      const line = lines[i]
      const k = kinds[i]
      if (k === 'meta') {
        if (!lastKept) continue
        const before = kept[kept.length - 1]
        if (!before.startsWith('+')) oldEnded = true
        if (!before.startsWith('-')) newEnded = true
        kept.push(line)
        continue
      }
      let text: string | null
      if (k === 'ctx') text = line
      else if (picked.has(i)) text = line
      else if ((k === 'del') !== reverse) text = ' ' + line.slice(1)
      else text = null
      lastKept = text !== null
      if (text === null) continue
      if ((oldEnded && !text.startsWith('+')) || (newEnded && !text.startsWith('-'))) throw new PatchSplitError()
      kept.push(text)
      if (text.startsWith('+')) newCount++
      else if (text.startsWith('-')) oldCount++
      else {
        oldCount++
        newCount++
      }
    }
    const oldStart = Number(m[1])
    const newStart = Number(m[3])
    let header: string
    if (reverse) {
      const oldPos = posOf(newStart, newCount) - delta
      header = `@@ -${range(startOf(oldPos, oldCount), oldCount)} +${range(newStart, newCount)} @@${m[5]}`
    } else {
      const newPos = posOf(oldStart, oldCount) + delta
      header = `@@ -${range(oldStart, oldCount)} +${range(startOf(newPos, newCount), newCount)} @@${m[5]}`
    }
    out.push(header, ...kept)
    delta += newCount - oldCount
    emitted = true
  }
  return emitted ? out.join('\n') + '\n' : null
}

// Takes the secrets out of a log on its way to a person (remote logs and diagnosis design §5.2): the values the profile
// keeps, every shape a credential has, and private keys, which run over many lines. One hider reads one run of lines in
// their order, since it remembers a key block it is inside of. Node-free: only text in and text out.
import { UNCHECKED, redactCutShape, redactShapes, redactTerms, redactionTerms } from '../remote/redact'

const HIDDEN = '[redacted]'
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/
const KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/
/** The most lines a key can have (16384 bits in PEM's 64 characters a line). A begin line with no end hides this many and
 *  no more, so one that is only quoted does not take the rest of the log. */
const KEY_LINES_MAX = 220
/** A line that is nothing but base64: the inside of a key whose begin line is on a page before this one. */
const BARE_BASE64 = /^\s*[A-Za-z0-9+/]{40,}={0,2}\s*$/
/** Whether such a line is of random bytes, which hold every kind of character and few slashes. A git object's name, a long
 *  path with no dot in it and a long word are written in the same alphabet. */
const random = (l: string): boolean => /[A-Z]/.test(l) && /[a-z]/.test(l) && /\d/.test(l) && (l.match(/\//g)?.length ?? 0) * 8 <= l.trim().length
/** The fewest characters a stored value's beginning is known by where a line was cut inside it. */
const CUT_MIN = 6

export interface Hider {
  /** The line as a person may read it. */
  line(l: string): string
  /** The same for a line whose end is not written yet: a credential may have only begun there. */
  unfinished(l: string): string
}

export function createHider(values: Iterable<string>): Hider {
  const terms = redactionTerms(values)
  const cuttable = terms.filter((t) => t.length > CUT_MIN)
  /** Without the beginning of a stored value at its end: whoever wrote the line may have cut it there. */
  const withoutCut = (l: string): string => {
    for (const t of cuttable) {
      const from = Math.max(0, l.length - t.length + 1)
      for (let i = l.indexOf(t.slice(0, CUT_MIN), from); i >= 0; i = l.indexOf(t.slice(0, CUT_MIN), i + 1))
        if (t.startsWith(l.slice(i))) return `${l.slice(0, i)}${HIDDEN}`
    }
    return l
  }
  /** How many more lines the open key block may take; 0 outside one. */
  let key = 0
  /** The line without the key it opens, holds or ends. Null: all of it is the key's. */
  const withoutKey = (l: string): string | null => {
    if (key > 0) {
      const end = KEY_END.exec(l)
      key = end ? 0 : key - 1
      return null
    }
    const begin = KEY_BEGIN.exec(l)
    if (!begin) return BARE_BASE64.test(l) && random(l) ? null : l
    const rest = l.slice(begin.index + begin[0].length)
    const end = KEY_END.exec(rest)
    if (!end) key = KEY_LINES_MAX
    const before = l.slice(0, begin.index)
    const after = end ? rest.slice(end.index + end[0].length) : ''
    return `${before}${HIDDEN}${after === '' ? '' : withoutKey(after) ?? HIDDEN}`
  }
  const shown = (l: string, last: (s: string) => string): string => {
    try {
      const open = withoutKey(l)
      return open === null ? HIDDEN : last(redactShapes(withoutCut(redactTerms(open, terms))))
    } catch {
      return UNCHECKED
    }
  }
  return { line: (l) => shown(l, (s) => s), unfinished: (l) => shown(l, redactCutShape) }
}

// Takes the secrets out of a log on its way to a person (remote logs and diagnosis design §5.2): the values the profile
// keeps, every shape a credential has, and private keys, which run over many lines. One hider reads one run of lines in
// their order, since it remembers a key block it is inside of. Node-free: only text in and text out.
import { UNCHECKED, redactShapes, redactTerms, redactionTerms } from '../remote/redact'

const HIDDEN = '[redacted]'
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/
const KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/
/** The most lines a key can have (16384 bits in PEM's 64 characters a line). A begin line with no end hides this many and
 *  no more, so one that is only quoted does not take the rest of the log. */
const KEY_LINES_MAX = 220
/** A line that is nothing but base64: the inside of a key whose begin line is on a page before this one. */
const BARE_BASE64 = /^\s*[A-Za-z0-9+/=]{40,}\s*$/
/** Nothing but a git object's name, which is base64's alphabet too. */
const OBJECT_ID = /^\s*(?:[0-9a-f]{40}|[0-9a-f]{64})\s*$/

export interface Hider {
  /** The line as a person may read it. */
  line(l: string): string
}

export function createHider(values: Iterable<string>): Hider {
  const terms = redactionTerms(values)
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
    if (!begin) return BARE_BASE64.test(l) && !OBJECT_ID.test(l) ? null : l
    const rest = l.slice(begin.index + begin[0].length)
    const end = KEY_END.exec(rest)
    if (!end) key = KEY_LINES_MAX
    const before = l.slice(0, begin.index)
    const after = end ? rest.slice(end.index + end[0].length) : ''
    return `${before}${HIDDEN}${after === '' ? '' : withoutKey(after) ?? HIDDEN}`
  }
  return {
    line(l) {
      try {
        const open = withoutKey(l)
        return open === null ? HIDDEN : redactShapes(redactTerms(open, terms))
      } catch {
        return UNCHECKED
      }
    }
  }
}

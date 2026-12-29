// A large answer arrives in pieces of base64 (core/remote/chunks.ts makes them, and `bytes.test.ts` holds this to it). Neither
// base64 nor UTF-8 is read by the language itself, and what does read them differs from place to place, so both are here.

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUE = new Int8Array(128).fill(-1)
for (let i = 0; i < DIGITS.length; i++) VALUE[DIGITS.charCodeAt(i)] = i

function fromBase64(text: string): Uint8Array | null {
  let end = text.length
  while (end > 0 && text[end - 1] === '=') end--
  const out = new Uint8Array((end * 3) >> 2)
  let held = 0
  let bits = 0
  let at = 0
  for (let i = 0; i < end; i++) {
    const v = VALUE[text.charCodeAt(i)] ?? -1
    if (v < 0) return null
    held = ((held << 6) | v) & 0xffff
    bits += 6
    if (bits >= 8) out[at++] = (held >> (bits -= 8)) & 0xff
  }
  return out
}

const BROKEN = 0xfffd

/** The text of UTF-8 in parts, a letter cut between two of them included. What is no letter becomes U+FFFD. */
function textOf(parts: readonly Uint8Array[]): string {
  let text = ''
  let units: number[] = []
  const put = (code: number): void => {
    if (code > 0xffff) units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff))
    else units.push(code)
    if (units.length < 8192) return
    text += String.fromCharCode(...units)
    units = []
  }
  /** Of the letter being read: its bits, the bytes still to come, and the least value that needed as many. */
  let code = 0
  let left = 0
  let least = 0
  for (const part of parts)
    for (const b of part) {
      if (left > 0 && (b & 0xc0) === 0x80) {
        code = (code << 6) | (b & 0x3f)
        if (--left === 0) put(code < least || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? BROKEN : code)
        continue
      }
      if (left > 0) put(BROKEN)
      left = b >= 0xf0 && b < 0xf5 ? 3 : b >= 0xe0 && b < 0xf0 ? 2 : b >= 0xc2 && b < 0xe0 ? 1 : 0
      if (left > 0) {
        code = b & (0x3f >> left)
        least = [0, 0x80, 0x800, 0x10000][left]
      } else put(b < 0x80 ? b : BROKEN)
    }
  if (left > 0) put(BROKEN)
  return text + String.fromCharCode(...units)
}

/** The most one answer may be, as the computer has it. */
const CAP = 64 << 20
/** Answers in pieces at once; past it the oldest will never end. */
const OPEN_MAX = 16

export interface Piece {
  ref: string
  i: number
  n: number
  data: string
}

/** Answers the whole text with an answer's last piece, null before it, or why its pieces make none. */
export function createJoiner(cap = CAP): { add(p: Piece): string | null | { error: string } } {
  const open = new Map<string, { n: number; parts: Uint8Array[]; bytes: number }>()
  return {
    add(p) {
      const held = open.get(p.ref) ?? { n: p.n, parts: [], bytes: 0 }
      open.delete(p.ref)
      if (p.n < 1 || p.n !== held.n || p.i !== held.parts.length) return { error: 'a piece out of order' }
      const part = fromBase64(p.data)
      if (!part) return { error: 'a piece that is no base64' }
      held.bytes += part.length
      if (held.bytes > cap) return { error: 'an answer too large' }
      held.parts.push(part)
      if (held.parts.length === held.n) return textOf(held.parts)
      // Put back last: the first of the map is the one whose pieces stopped the longest ago
      open.set(p.ref, held)
      for (const ref of open.keys()) {
        if (open.size <= OPEN_MAX) break
        open.delete(ref)
      }
      return null
    }
  }
}

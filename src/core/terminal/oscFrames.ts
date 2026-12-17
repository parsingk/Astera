// The frames of one OSC sequence (ESC ] <number> ; <body> (BEL | ESC \)) in a pty's output. Pure module, browser-safe.

/** Length of the longest suffix of `s` that is a proper prefix of `prefix` (a frame start cut by a chunk edge). */
function partialPrefixLength(prefix: string, s: string): number {
  for (let n = Math.min(prefix.length - 1, s.length); n > 0; n--) {
    if (prefix.startsWith(s.slice(s.length - n))) return n
  }
  return 0
}

/** The bodies of the frames that begin with `prefix`. One instance per pty: a frame can be cut at a chunk boundary, so the
 *  unfinished tail is carried to the next push, unless it has outgrown `maxFrame`. */
export function createOscScanner(prefix: string, maxFrame: number): { push(chunk: string): string[] } {
  let tail = ''
  return {
    push(chunk: string): string[] {
      let buf = tail + chunk
      tail = ''
      const out: string[] = []
      for (;;) {
        const start = buf.indexOf(prefix)
        if (start < 0) {
          tail = buf.slice(buf.length - partialPrefixLength(prefix, buf))
          return out
        }
        // Terminator: BEL, or ESC \. A lone ESC at the very end may still become ESC \.
        let end = -1
        let termLen = 0
        for (let i = start + prefix.length; i < buf.length; i++) {
          const c = buf[i]
          if (c === '\x07') {
            end = i
            termLen = 1
            break
          }
          if (c === '\x1b') {
            if (i + 1 >= buf.length) break // undecided: wait for the next chunk
            end = i
            termLen = buf[i + 1] === '\\' ? 2 : 0 // ESC followed by anything else ends the frame badly
            break
          }
        }
        if (end < 0) {
          // Unfinished frame: carry it, unless it has already outgrown the cap.
          if (buf.length - start <= maxFrame) tail = buf.slice(start)
          return out
        }
        if (termLen > 0 && end + termLen - start <= maxFrame) out.push(buf.slice(start + prefix.length, end))
        buf = buf.slice(end + termLen)
      }
    }
  }
}

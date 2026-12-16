// Turns a stream of chunks into complete lines. Shared by the Host's process registry and the app's
// no-Host fallback, so the two cannot disagree about what a line is: everything up to a `\n`, with a
// `\r` before it dropped. Lives under core/host because the Host bundle may import nothing else
// (see src/host/registry.ts's own note).

export interface LineSplitter {
  push(chunk: string): void
  /** Delivers whatever is left without a newline — the last line of a process that exited mid-line. */
  flush(): void
}

export interface LineSplitterOptions {
  /** A line longer than this is dropped up to its newline instead of held; unset means no limit. */
  maxChars?: number
  /** Called once per dropped line, with the characters held when the limit was passed. */
  onOversize?(chars: number): void
}

export function createLineSplitter(onLine: (line: string) => void, o: LineSplitterOptions = {}): LineSplitter {
  let partial = ''
  /** True while the rest of an oversize line is being thrown away, up to its newline. */
  let skipping = false
  const max = o.maxChars
  const over = (chars: number): void => {
    skipping = true
    partial = ''
    o.onOversize?.(chars)
  }
  return {
    push(chunk) {
      if (skipping) {
        const nl = chunk.indexOf('\n')
        if (nl === -1) return
        skipping = false
        chunk = chunk.slice(nl + 1)
      }
      partial += chunk
      let at = partial.indexOf('\n')
      while (at !== -1) {
        let line = partial.slice(0, at)
        partial = partial.slice(at + 1)
        if (max !== undefined && line.length > max) {
          o.onOversize?.(line.length)
        } else {
          if (line.endsWith('\r')) line = line.slice(0, -1)
          onLine(line)
        }
        at = partial.indexOf('\n')
      }
      if (max !== undefined && partial.length > max) over(partial.length)
    },
    flush() {
      if (partial === '') return
      const line = partial.endsWith('\r') ? partial.slice(0, -1) : partial
      partial = ''
      onLine(line)
    }
  }
}

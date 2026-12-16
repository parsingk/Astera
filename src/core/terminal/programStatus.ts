// OSC 7501 program status: a terminal program (agy, ...) reports its own state in-band as
//   ESC ] 7501 ; key=value(:key=value)* (BEL | ESC \)
// Pure module — run it over a pty's output. Browser-safe (atob + TextDecoder, no Buffer).
import type { SessionState } from '../hooks/sessionState'

export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'clear'

export interface ProgramStatusReport {
  state: ProgramState
  kind?: 'permission' | 'question' | 'auth'
  id?: string
  app?: string
  msg?: string
  title?: string
}

const PREFIX = '\x1b]7501;'
const MAX_FRAME = 4096
const MAX_MSG_BYTES = 2048
const MAX_TITLE_BYTES = 192
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/
const STATES: readonly string[] = ['idle', 'working', 'done', 'blocked', 'error', 'clear']
const KINDS: readonly string[] = ['permission', 'question', 'auth']

/** base64 → UTF-8 text, or null when it is malformed or decodes past maxBytes. */
function decodeB64(value: string, maxBytes: number): string | null {
  try {
    const bin = atob(value)
    if (bin.length > maxBytes) return null
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/** One frame body (between `7501;` and the terminator) → a report, or null when it is a query or invalid. */
function parseBody(body: string): ProgramStatusReport | null {
  if (body.startsWith('?')) return null
  const fields: Record<string, string> = {}
  for (const pair of body.split(':')) {
    const eq = pair.indexOf('=')
    if (eq <= 0) return null
    const value = pair.slice(eq + 1)
    if (!VALUE_RE.test(value)) return null
    fields[pair.slice(0, eq)] = value
  }
  if (!STATES.includes(fields.state)) return null
  const report: ProgramStatusReport = { state: fields.state as ProgramState }
  if (fields.kind !== undefined) {
    if (!KINDS.includes(fields.kind)) return null
    report.kind = fields.kind as ProgramStatusReport['kind']
  }
  if (fields.id !== undefined) report.id = fields.id
  if (fields.app !== undefined) report.app = fields.app
  if (fields.msg !== undefined) {
    const msg = decodeB64(fields.msg, MAX_MSG_BYTES)
    if (msg === null) return null
    report.msg = msg
  }
  if (fields.title !== undefined) {
    const title = decodeB64(fields.title, MAX_TITLE_BYTES)
    if (title === null) return null
    report.title = title
  }
  return report
}

/** Length of the longest suffix of `s` that is a proper prefix of PREFIX (a frame start cut by a chunk edge). */
function partialPrefixLength(s: string): number {
  for (let n = Math.min(PREFIX.length - 1, s.length); n > 0; n--) {
    if (PREFIX.startsWith(s.slice(s.length - n))) return n
  }
  return 0
}

/** One instance per pty. A frame can be cut at a chunk boundary, so the unfinished tail is carried to the next push. */
export function createProgramStatusScanner(): { push(chunk: string): ProgramStatusReport[] } {
  let tail = ''
  return {
    push(chunk: string): ProgramStatusReport[] {
      let buf = tail + chunk
      tail = ''
      const out: ProgramStatusReport[] = []
      for (;;) {
        const start = buf.indexOf(PREFIX)
        if (start < 0) {
          tail = buf.slice(buf.length - partialPrefixLength(buf))
          return out
        }
        // Terminator: BEL, or ESC \. A lone ESC at the very end may still become ESC \.
        let end = -1
        let termLen = 0
        for (let i = start + PREFIX.length; i < buf.length; i++) {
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
          if (buf.length - start <= MAX_FRAME) tail = buf.slice(start)
          return out
        }
        if (termLen > 0 && end + termLen - start <= MAX_FRAME) {
          const report = parseBody(buf.slice(start + PREFIX.length, end))
          if (report) out.push(report)
        }
        buf = buf.slice(end + (termLen > 0 ? termLen : 0))
      }
    }
  }
}

/** The agent-state reading of a report, or null for a child record (one carrying `id`). */
export function agentStateOf(
  r: ProgramStatusReport
): { state: SessionState; prompt: 'permission' | 'question' | null } | null {
  if (r.id !== undefined) return null
  switch (r.state) {
    case 'working':
      return { state: 'working', prompt: null }
    case 'idle':
    case 'done':
    case 'error':
      return { state: 'waiting', prompt: null }
    case 'blocked':
      return { state: 'waiting', prompt: r.kind === 'permission' ? 'permission' : 'question' }
    case 'clear':
      return { state: 'unknown', prompt: null }
  }
}

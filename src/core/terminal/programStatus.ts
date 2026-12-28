// OSC 7501 program status: a terminal program (agy, ...) reports its own state in-band as
//   ESC ] 7501 ; key=value(:key=value)* (BEL | ESC \)
// Pure module — run it over a pty's output. Browser-safe (atob + TextDecoder, no Buffer).
import type { SessionState } from '../hooks/sessionState'
import { createOscScanner } from './oscFrames'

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

/** One instance per pty (createOscScanner). */
export function createProgramStatusScanner(): { push(chunk: string): ProgramStatusReport[] } {
  const frames = createOscScanner(PREFIX, MAX_FRAME)
  return {
    push: (chunk) =>
      frames.push(chunk).flatMap((body) => {
        const report = parseBody(body)
        return report === null ? [] : [report]
      })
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

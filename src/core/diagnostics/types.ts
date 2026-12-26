// The shapes a remote's logs and its diagnostic file travel in (remote logs and diagnosis design §5.3, §5.5), and the
// readers a window puts another computer's answer through. Pure: the Host and the command line fill them in, main and
// the window read them, so all of them import this file.

/** The hello capability a Host that answers `runtime-logs`, `runtime-log`, `runtime-diagnose` and `runtime-network` offers. */
export const DIAGNOSTICS_CAPABILITY = 'remote.diagnostics'

/** Who wrote a log: Astera itself, a plugin, or a language server. */
export type LogGroup = 'astera' | 'plugin' | 'lsp'

export interface LogEntry {
  /** What the log is asked for by: `host`, `plugin:<folder>`, `lsp:<server>-<hash>`. Never a path. */
  name: string
  group: LogGroup
  /** A plugin's own name, a language server's with its project. Null for Astera's own, which the window words. */
  label: string | null
  /** Bytes, the older part included. */
  size: number
  /** The last write. */
  at: string
}
export interface LogList {
  logs: LogEntry[]
  total: number
}

/** Whole lines of one log. Pages joined in their order are the log. `start` and `end` are cursors: `before: start` is the
 *  page ahead of this one, `after: end` what came since. */
export interface LogPage {
  name: string
  text: string
  /** A last line still being written. It comes again, whole, once it has ended. */
  tail?: string
  start: string
  end: string
  atStart: boolean
  /** False: more waits after this page. */
  atEnd: boolean
  /** The cursor asked with names nothing any more: this is the log's last page instead. */
  reset?: true
  /** The secret stores that could not be read, so their values were not looked for. */
  unchecked?: string[]
}
/** What one page is asked for with. */
export interface LogAsk {
  before?: string
  after?: string
  /** Bytes. */
  max?: number
}

/** The diagnostic file as `runtime-diagnose` answers it. */
export interface DiagnosticsAnswer {
  name: string
  /** The zip's bytes, and their sum: whoever writes it checks both. */
  size: number
  sha256: string
  base64: string
  /** What is not in it, or not whole, a line each. */
  leftOut: string[]
}

/** One of these as the app's main process gives it to a window: over the link, or over SSH while the remote's Astera is off. */
export type DiagnosticsReply<T> = { ok: true; value: T; over: 'link' | 'ssh' } | { ok: false; code: string; message: string }

/** What the file is called, by the clock of whoever names it, and by no computer: a file's name is read before the file. */
export const diagnosticsName = (at: Date): string => {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `astera-diagnostics-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.zip`
}

const GROUPS: readonly string[] = ['astera', 'plugin', 'lsp']
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** A list another computer sent, rebuilt from the fields this version knows. An entry of a group a later remote added is
 *  left out; a field of another kind makes the whole null. */
export function parseLogList(v: unknown): LogList | null {
  const b = obj(v)
  if (!b || !Array.isArray(b.logs) || !amount(b.total)) return null
  const logs: LogEntry[] = []
  for (const x of b.logs) {
    const e = obj(x)
    if (!e || typeof e.name !== 'string' || typeof e.group !== 'string' || (e.label !== null && typeof e.label !== 'string') || !amount(e.size) || typeof e.at !== 'string') return null
    if (GROUPS.includes(e.group)) logs.push({ name: e.name, group: e.group as LogGroup, label: e.label, size: e.size, at: e.at })
  }
  return { logs, total: b.total }
}

export function parseLogPage(v: unknown): LogPage | null {
  const b = obj(v)
  if (!b) return null
  if (typeof b.name !== 'string' || typeof b.text !== 'string' || typeof b.start !== 'string' || typeof b.end !== 'string') return null
  if (typeof b.atStart !== 'boolean' || typeof b.atEnd !== 'boolean') return null
  if ((b.tail !== undefined && typeof b.tail !== 'string') || (b.unchecked !== undefined && !texts(b.unchecked))) return null
  return {
    name: b.name,
    text: b.text,
    ...(typeof b.tail === 'string' ? { tail: b.tail } : {}),
    start: b.start,
    end: b.end,
    atStart: b.atStart,
    atEnd: b.atEnd,
    ...(b.reset === true ? { reset: true as const } : {}),
    ...(texts(b.unchecked) ? { unchecked: b.unchecked } : {})
  }
}

/** The name goes into a save dialog, so only one Astera gives is taken. */
const DIAGNOSTICS_NAME = /^astera-diagnostics-\d{8}-\d{4}\.zip$/
export function parseDiagnostics(v: unknown): DiagnosticsAnswer | null {
  const b = obj(v)
  if (!b || typeof b.name !== 'string' || !DIAGNOSTICS_NAME.test(b.name) || !amount(b.size)) return null
  if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256) || typeof b.base64 !== 'string' || !texts(b.leftOut)) return null
  return { name: b.name, size: b.size, sha256: b.sha256, base64: b.base64, leftOut: b.leftOut }
}

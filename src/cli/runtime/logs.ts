// `astera runtime logs` (remote logs and diagnosis design §5.8): this computer's logs, read from their files by this
// process. It asks no Host, so it answers when the Host is what died; the app runs it over SSH for a remote whose Astera
// is off, with `--page` and the cursors a page gives.
import type { LogAsk, LogList, LogPage } from '../../core/diagnostics/types'
import { logFileOf } from '../../core/log/logFiles'
import { PAGE_BYTES, PAGE_BYTES_MAX } from '../../core/log/logPages'
import { terminalSafe } from '../../core/orchestration/cliHuman'
import type { CliError } from '../../core/orchestration/cliOutput'
import type { HostCommandResult } from '../host'

export const LINES_DEFAULT = 200
export const LINES_MAX = 100_000
/** How often `--follow` looks for new lines. */
const FOLLOW_MS = 1_000
/** What one page may be as an answer: over SSH what passes 4 MiB is cut off (core/remote/sshTransport.ts). */
const ANSWER_MAX = 3 * 1024 * 1024

export interface LogsDeps {
  agentSession: boolean
  logs(): Promise<LogList>
  log(ask: LogAsk & { name: string }): Promise<LogPage | null>
  /** Straight to stdout, for `--follow`. */
  write(text: string): void
  sleep(ms: number): Promise<void>
  /** Whether `--follow` goes on. The process ends with Ctrl+C; a test ends it here. */
  going(): boolean
}

const failure = (code: CliError['code'], message: string): HostCommandResult => ({ ok: false, error: { code, message } })
const linesOf = (text: string): string[] => (text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'))
const joined = (lines: readonly string[]): string => (lines.length > 0 ? `${lines.join('\n')}\n` : '')

/** The last `n` lines, over as many pages as they take, and where the log went on from there. Null: no such log now. */
async function last(d: LogsDeps, name: string, n: number): Promise<{ lines: string[]; tail: string | undefined; end: string; unchecked?: string[] } | null> {
  const first = await d.log({ name, ...(n > LINES_DEFAULT ? { max: PAGE_BYTES_MAX } : {}) })
  if (!first) return null
  const pages = [linesOf(first.text)]
  let have = pages[0].length
  for (let page = first; have < n && !page.atStart; ) {
    const older = await d.log({ name, before: page.start, max: PAGE_BYTES_MAX })
    // Rotated away under the walk: what is read is what there is
    if (!older || older.reset) break
    pages.unshift(linesOf(older.text))
    have += pages[0].length
    page = older
  }
  return { lines: pages.flat().slice(-n), tail: first.tail, end: first.end, ...(first.unchecked ? { unchecked: first.unchecked } : {}) }
}

export async function runLogs(
  args: { name?: string; list?: boolean; lines?: number; follow?: boolean; page?: boolean; before?: string; after?: string; json?: boolean },
  d: LogsDeps
): Promise<HostCommandResult> {
  if (d.agentSession) return failure('PERMISSION_DENIED', 'astera runtime logs is for a person at their own shell, not an agent session')
  for (const flag of ['name', 'before', 'after'] as const)
    if (args[flag] !== undefined && typeof args[flag] !== 'string') return failure('INVALID_ARGUMENTS', `--${flag} needs a value`)
  const page = args.page === true || args.before !== undefined || args.after !== undefined
  if ([args.list === true, args.follow === true, page].filter(Boolean).length > 1 || (page && args.lines !== undefined) || (args.before !== undefined && args.after !== undefined))
    return failure('INVALID_ARGUMENTS', 'give one of --list, --follow and --page; --before or --after with --page; --lines without them')
  if (args.follow === true && args.json === true) return failure('INVALID_ARGUMENTS', '--follow prints lines as they come, so --json does not go with it; read on from a cursor with --page --after')
  if (args.lines !== undefined && (!Number.isInteger(args.lines) || args.lines < 1 || args.lines > LINES_MAX))
    return failure('INVALID_ARGUMENTS', `--lines needs a whole number from 1 to ${LINES_MAX}`)
  if (args.list === true) return { ok: true, body: { ...(await d.logs()) } }

  const name = args.name ?? 'host'
  const none = async (): Promise<HostCommandResult> => {
    const there = (await d.logs()).logs.map((l) => l.name)
    return failure('NOT_FOUND', `no log is named "${name}", or nothing was written to it yet; ${there.length > 0 ? `there are: ${there.join(', ')}` : 'there is none here'}`)
  }
  if (logFileOf('', name) === null) return none()
  if (page) {
    const ask = { name, ...(args.before !== undefined ? { before: args.before } : {}), ...(args.after !== undefined ? { after: args.after } : {}) }
    // A walk back is a connection a page for the app, so it gets as much as one answer holds, and less of a log that takes
    // more room written as JSON than as text
    for (let max = args.before !== undefined ? PAGE_BYTES_MAX : PAGE_BYTES; ; max = Math.floor(max / 2)) {
      const got = await d.log({ ...ask, max })
      if (!got) return none()
      if (max <= PAGE_BYTES / 4 || JSON.stringify(got).length <= ANSWER_MAX) return { ok: true, body: { ...got } }
    }
  }
  const lines = args.lines ?? LINES_DEFAULT
  const begun = await last(d, name, lines)
  if (args.follow !== true) {
    if (!begun) return none()
    const all = [...begun.lines, ...(begun.tail !== undefined ? [begun.tail] : [])].slice(-lines)
    return { ok: true, body: { name, text: joined(all), lines: all.length, ...(begun.unchecked ? { unchecked: begun.unchecked } : {}) } }
  }
  // A line still being written waits until it is whole; a log that is not there yet is waited for
  let end = begun?.end
  if (begun) d.write(terminalSafe(joined(begun.lines)))
  while (d.going()) {
    await d.sleep(FOLLOW_MS)
    for (;;) {
      const more = await d.log({ name, ...(end !== undefined ? { after: end } : {}) })
      if (!more) break
      if (more.reset) d.write('(the log started again)\n')
      if (more.text !== '') d.write(terminalSafe(more.text))
      end = more.end
      if (more.atEnd) break
    }
  }
  return { ok: true, body: { name, followed: true } }
}

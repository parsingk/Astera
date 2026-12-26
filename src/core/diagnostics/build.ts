// The diagnostic file (remote logs and diagnosis design §5.5): a zip of the report, the logs and what was left out, made
// on the computer it is about, by its Host or by its command line. It is held in memory and written by whoever asked, so
// it can be made on a full disk. What goes in is named here one by one: no folder of the profile is ever added whole.
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { withoutForeign } from '../log/foreign'
import { createHider } from '../log/hider'
import { listLogs, logFileOf } from '../log/logFiles'
import { PAGE_BYTES_MAX, readLogPage } from '../log/logPages'
import { reportText, type ReportFacts } from './report'
import { createScrubber, scrubLines, type ScrubNames } from './scrub'
import { zipOf } from './zip'
import type { DiagnosticsAnswer, LogEntry } from './types'

/** Its base64 passes what an SSH step keeps of a command's output (4 MiB, core/remote/sshTransport.ts). */
export const ZIP_MAX_BYTES = 2.5 * 1024 * 1024
/** What each log gives at most, from its end. */
export const LOG_SHARE_BYTES = 4 * 1024 * 1024

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const sizeText = (n: number): string => (n < 1024 ? `${n} bytes` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`)
const two = (n: number): string => String(n).padStart(2, '0')
/** Named by the maker's own clock, and by no computer: the file's name is read before the file. */
const nameAt = (at: Date): string => `astera-diagnostics-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.zip`
/** A log's name as a file's on any system. */
const fileName = (log: string): string => `logs/${log.replace(/[:<>"|?*\\/]/g, '-')}.log`

/** The last `share` bytes of a log in whole lines, its secrets out, and whether that is all of it. */
async function lastOf(file: string, share: number, values: readonly string[]): Promise<{ lines: string[]; whole: boolean } | null> {
  const pages: string[] = []
  let before: string | undefined
  let left = share
  for (;;) {
    const page = await readLogPage(file, { ...(before !== undefined ? { before } : {}), max: Math.min(PAGE_BYTES_MAX, left) }, createHider(values))
    if (page === null) return null
    // It was rotated away under the walk: what is read stands, and is not all
    if (before !== undefined && page.reset) return { lines: linesOf(pages), whole: false }
    pages.unshift(page.text + (page.tail ?? ''))
    left -= PAGE_BYTES_MAX
    if (page.atStart || left <= 0) return { lines: linesOf(pages), whole: page.atStart }
    before = page.start
  }
}
const linesOf = (pages: readonly string[]): string[] => {
  const text = pages.join('')
  return text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}
/** The last lines that together are at most `share` characters. */
const lastLines = (lines: readonly string[], share: number): string[] => {
  let size = 0
  let from = lines.length
  while (from > 0 && size + lines[from - 1].length + 1 <= share) size += lines[--from].length + 1
  return lines.slice(from)
}

/** How many transcripts of outside reviews and attempts there are, and their size. They are never in the file. */
async function transcripts(profileDir: string): Promise<{ n: number; bytes: number }> {
  const dir = path.join(profileDir, 'orch', 'review-logs')
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const sizes = await Promise.all(names.map((n) => fs.stat(path.join(dir, n)).then((s) => (s.isFile() ? s.size : null), () => null)))
  const files = sizes.filter((s) => s !== null)
  return { n: files.length, bytes: files.reduce((a, b) => a + b, 0) }
}

const NO_FACTS = (error: string): ReportFacts => {
  const e = { error }
  return { madeBy: { by: 'cli' }, astera: e, machine: e, host: e, checks: e, tools: e, settings: e, remote: e, limits: e, counts: e, plugins: e }
}

export async function buildDiagnostics(d: {
  profileDir: string
  /** Now, on this computer's clock. */
  at: Date
  facts(): Promise<ReportFacts>
  /** Every secret value the profile keeps, and the stores that could not be read. */
  secrets(): Promise<{ values: string[]; unchecked: string[] }>
  scrub: ScrubNames
  labels?: Parameters<typeof listLogs>[1]
  /** The logs of plugins and language servers too, and what other programs wrote into Astera's own. */
  allLogs: boolean
  maxZip?: number
  maxLog?: number
}): Promise<DiagnosticsAnswer> {
  const maxZip = d.maxZip ?? ZIP_MAX_BYTES
  const [facts, secrets, list, reviews] = await Promise.all([
    d.facts().catch((e: unknown) => NO_FACTS(messageOf(e))),
    d.secrets().catch((e: unknown) => ({ values: [] as string[], unchecked: [`the secret stores (${messageOf(e)})`] })),
    listLogs(d.profileDir, d.labels),
    transcripts(d.profileDir)
  ])
  const hide = createHider(secrets.values)
  const scrub = createScrubber(d.scrub)
  const wanted = (l: LogEntry): boolean => d.allLogs || l.group === 'astera'

  const out: string[] = list.logs.filter((l) => !wanted(l)).map((l) => `${l.name}: ${sizeText(l.size)}, another program's log`)
  if (!d.allLogs) out.push("what other programs wrote into Astera's own logs")
  if (reviews.n > 0) out.push(`${reviews.n} review transcript${reviews.n === 1 ? '' : 's'}, ${sizeText(reviews.bytes)}: conversations and code`)
  const logs: Array<{ entry: LogEntry; lines: string[]; whole: boolean }> = []
  for (const entry of list.logs.filter(wanted)) {
    try {
      const read = await lastOf(logFileOf(d.profileDir, entry.name) as string, d.maxLog ?? LOG_SHARE_BYTES, secrets.values)
      if (read) logs.push({ entry, whole: read.whole, lines: await scrubLines(d.allLogs ? read.lines : withoutForeign(read.lines), scrub) })
    } catch (e) {
      out.push(`${entry.name}: could not be read (${messageOf(e)})`)
    }
  }

  const report = reportText(facts, d.at)
    .split('\n')
    .map((l) => hide.line(l))
    .join('\n')
  const made = async (share: number): Promise<{ zip: Buffer; left: string[] }> => {
    const left = [...out]
    const bodies = logs.map((l) => {
      const lines = lastLines(l.lines, share)
      const text = lines.length > 0 ? `${lines.join('\n')}\n` : ''
      if (!l.whole || lines.length < l.lines.length) left.push(`${l.entry.name}: only its last ${sizeText(text.length)} of ${sizeText(l.entry.size)}`)
      return { name: fileName(l.entry.name), body: Buffer.from(text) }
    })
    for (const u of secrets.unchecked) left.push(`not looked for in the logs, since it could not be read: the secrets of ${u}`)
    const said = left.map((l) => scrub(hide.line(l)))
    const text = said.length > 0 ? `Not in this file, or not all of it:\n\n${said.map((l) => `  ${l}\n`).join('')}` : 'Nothing was left out.\n'
    return {
      left: said,
      zip: await zipOf([{ name: 'report.txt', body: Buffer.from(scrub(report)) }, { name: 'left-out.txt', body: Buffer.from(text) }, ...bodies], d.at)
    }
  }
  // Over the limit, each log gives half of what it gave, until the file fits. With nothing left of them the report still does
  let share = d.maxLog ?? LOG_SHARE_BYTES
  let last = await made(share)
  while (last.zip.length > maxZip && share > 0) {
    share = share > 1024 ? Math.floor(share / 2) : 0
    last = await made(share)
  }
  return {
    name: nameAt(d.at),
    size: last.zip.length,
    sha256: createHash('sha256').update(last.zip).digest('hex'),
    base64: last.zip.toString('base64'),
    leftOut: last.left
  }
}

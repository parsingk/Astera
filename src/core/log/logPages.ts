// One page of a log, its older part `<file>.1` in front of it as if the two were one file (remote logs and diagnosis
// design §5.3). A page is always whole lines, whatever length they have: a line cut in two could show the half of a secret
// that no rule knows. What is cut for the eye is cut after the secrets are out.
//
// A cursor names a file by its inode and its first bytes, and a byte in it. So it survives a rotation, which only renames
// the file, and is no longer good for a file that was cut to nothing or for a new one that was given an old inode.
import { createHash } from 'node:crypto'
import { open, stat, type FileHandle } from 'node:fs/promises'
import type { LogAsk, LogPage } from '../diagnostics/types'
import type { Hider } from './hider'
import { olderPart } from './logFiles'

export const PAGE_BYTES = 256 * 1024
export const PAGE_BYTES_MAX = 1024 * 1024
/** The most characters of one line that are shown. */
export const LINE_SHOWN_MAX = 16 * 1024
/** Read ahead of a page and given to the hider unseen, so that it knows of a key that began there. */
const CONTEXT_BYTES = 32 * 1024
/** The first bytes a file is known by: a Host log begins with a time to the millisecond, of this length. */
const HEAD_BYTES = 24
const NL = 0x0a

interface Part {
  handle: FileHandle
  size: number
  inode: string
  /** Of the first HEAD_BYTES; empty while the file is shorter. */
  head: string
  /** Where this part begins in the run of the two. */
  base: number
}

async function openPart(file: string): Promise<Omit<Part, 'base'> | null> {
  let handle: FileHandle
  try {
    handle = await open(file, 'r')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  try {
    const st = await handle.stat({ bigint: true })
    if (!st.isFile()) {
      await handle.close()
      return null
    }
    const size = Number(st.size)
    const first = Buffer.alloc(HEAD_BYTES)
    const n = size >= HEAD_BYTES ? (await handle.read(first, 0, HEAD_BYTES, 0)).bytesRead : 0
    return { handle, size, inode: String(st.ino), head: n === HEAD_BYTES ? createHash('sha256').update(first).digest('hex').slice(0, 12) : '' }
  } catch (e) {
    await handle.close().catch(() => {})
    throw e
  }
}

const inodeOf = (file: string): Promise<string | null> => stat(file, { bigint: true }).then((s) => String(s.ino), () => null)
/** How often the two are opened again when the log was rotated between them. */
const OPEN_TRIES = 4
/** The older part and the log, the older first, and only the ones there are. A rotation between the two openings would
 *  leave out the part it made, so the older one's name is looked at again once both are open. */
async function openBoth(file: string, between?: () => Promise<void>): Promise<Array<Omit<Part, 'base'>>> {
  for (let i = 1; ; i++) {
    const older = await openPart(olderPart(file))
    let newer: Omit<Part, 'base'> | null
    try {
      await between?.()
      newer = await openPart(file)
    } catch (e) {
      await older?.handle.close().catch(() => {})
      throw e
    }
    const both = [older, newer].filter((p) => p !== null)
    if (i >= OPEN_TRIES || (await inodeOf(olderPart(file))) === (older?.inode ?? null)) return both
    for (const p of both) await p.handle.close().catch(() => {})
  }
}

/** The bytes from `from` to `to` of the parts as one run. Shorter where a file was cut meanwhile. */
async function bytes(parts: readonly Part[], from: number, to: number): Promise<Buffer> {
  const out: Buffer[] = []
  for (const p of parts) {
    const a = Math.max(from, p.base) - p.base
    const b = Math.min(to, p.base + p.size) - p.base
    if (b <= a) continue
    const buf = Buffer.alloc(b - a)
    let got = 0
    while (got < buf.length) {
      const { bytesRead } = await p.handle.read(buf, got, buf.length - got, a + got)
      if (bytesRead === 0) break
      got += bytesRead
    }
    out.push(buf.subarray(0, got))
  }
  return Buffer.concat(out)
}

const cursorAt = (parts: readonly Part[], pos: number): string => {
  // The last part that begins at or before it: the end of the older one is the newer one's start
  const p = [...parts].reverse().find((x) => x.base <= pos) ?? parts[0]
  return `${p.inode}.${p.head}:${pos - p.base}`
}
const CURSOR = /^(\d{1,24})\.([0-9a-f]{0,12}):(\d{1,15})$/
/** Where a cursor points in the run, or null when it names nothing in it. */
function positionOf(parts: readonly Part[], cursor: string): number | null {
  const m = CURSOR.exec(cursor)
  if (!m) return null
  const at = Number(m[3])
  // A cursor from while the file was still too short to be known by its head goes by the inode alone
  const p =
    parts.find((x) => x.inode === m[1] && (m[2] === '' ? at < HEAD_BYTES : x.head === m[2]) && at <= x.size) ??
    // Copied to the older part and then cut, as the Host's own stderr is: the copy has the beginning, under another inode
    parts.slice(0, -1).find((x) => m[2] !== '' && x.head === m[2] && at <= x.size)
  return p ? p.base + at : null
}

const linesOf = (buf: Buffer): string[] => {
  if (buf.length === 0) return []
  const text = buf.toString('utf8')
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
}
const forTheEye = (l: string): string => {
  if (l.length <= LINE_SHOWN_MAX) return l
  const last = l.charCodeAt(LINE_SHOWN_MAX - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? LINE_SHOWN_MAX - 1 : LINE_SHOWN_MAX
  return `${l.slice(0, end)} … [${l.length - end} more characters]`
}

/** The page `ask` names, or null when the log has no file. `hide` is a new hider: a page is one run of lines. `between` is
 *  a test's, called between the openings of the two parts. */
export async function readLogPage(file: string, ask: LogAsk, hide: Hider, between?: () => Promise<void>): Promise<Omit<LogPage, 'name' | 'unchecked'> | null> {
  const opened = await openBoth(file, between)
  if (opened.length === 0) return null
  let base = 0
  const parts: Part[] = opened.map((p) => {
    const at = { ...p, base }
    base += p.size
    return at
  })
  const total = base
  try {
    const max = Math.max(1, Math.min(PAGE_BYTES_MAX, Math.floor(ask.max === undefined || !Number.isFinite(ask.max) || ask.max <= 0 ? PAGE_BYTES : ask.max)))
    const wanted = ask.after ?? ask.before
    const from = wanted === undefined ? null : positionOf(parts, wanted)
    const reset = wanted !== undefined && from === null

    let start: number
    let buf: Buffer
    if (ask.after !== undefined && from !== null) {
      start = from
      let to = Math.min(total, start + max)
      buf = await bytes(parts, start, to)
      // A line longer than the page: to its end, or to the log's
      while (to < total && !buf.includes(NL)) {
        const more = Math.min(total, to + PAGE_BYTES_MAX)
        buf = Buffer.concat([buf, await bytes(parts, to, more)])
        to = more
      }
    } else {
      const to = ask.before !== undefined && from !== null ? from : total
      start = Math.max(0, to - max)
      buf = await bytes(parts, start, to)
      for (;;) {
        if (start === 0) break
        // What stands before the first line's end began ahead of this page
        const cut = buf.indexOf(NL)
        if (cut >= 0 && cut < buf.length - 1) {
          start += cut + 1
          buf = buf.subarray(cut + 1)
          break
        }
        const further = Math.max(0, start - PAGE_BYTES_MAX)
        buf = Buffer.concat([await bytes(parts, further, start), buf])
        start = further
      }
    }
    const whole = buf.lastIndexOf(NL) + 1
    const end = start + whole
    // Only the log's own end has a line still being written; elsewhere the rest comes with the next page
    const atEnd = start + buf.length >= total && !(ask.before !== undefined && !reset)
    const open = atEnd ? buf.subarray(whole) : Buffer.alloc(0)

    for (const l of linesOf(await bytes(parts, Math.max(0, start - CONTEXT_BYTES), start))) hide.line(l)
    const shown = linesOf(buf.subarray(0, whole)).map((l) => forTheEye(hide.line(l)))
    return {
      text: shown.length > 0 ? `${shown.join('\n')}\n` : '',
      ...(open.length > 0 ? { tail: linesOf(open).map((l) => forTheEye(hide.unfinished(l))).join('\n') } : {}),
      start: cursorAt(parts, start),
      end: cursorAt(parts, end),
      atStart: start === 0,
      atEnd,
      ...(reset ? { reset: true as const } : {})
    }
  } finally {
    for (const p of parts) await p.handle.close().catch(() => {})
  }
}

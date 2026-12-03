// One line a person types in the console `astera plugins dev` runs in (PE-B part 3, the person's decision 2). The CLI runs
// as Electron in Node mode, and on Windows its standard input is closed at once even in a console (measured under ConPTY,
// 2026-12-03: isTTY undefined, a readline on stdin reads nothing), so the line is read from the console itself: CONIN$ on
// Windows, the terminal (/dev/tty) elsewhere. The read is asynchronous, so Ctrl+C while the question is open still reaches
// the process; `cancel` answers null at once and lets the console go.
import { constants, promises as fs } from 'node:fs'

/** The part of a file handle read here: fs.promises' FileHandle, or a test's fake. */
export interface FileHandleLike {
  read(buffer: Buffer, offset: number, length: number, position: number | null): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

const WINDOWS_CONSOLE = '\\\\.\\CONIN$'
const TERMINAL = '/dev/tty'
/** How many reads that end with nothing a Windows console is asked again before it is taken for an answer of nothing. */
const EMPTY_READS = 20

/** The console's line, without its line end ('' when input ended with nothing typed); null when no console opens or it is
 *  cancelled. `onOpen` runs once the console is open, before the read: a prompt printed there is one that can be answered. */
export function readConsoleLine(
  o: { platform?: NodeJS.Platform; open?: (p: string, flags: number | string) => Promise<FileHandleLike>; onOpen?: () => void; retryMs?: number } = {}
): { line: Promise<string | null>; cancel(): void } {
  const open = o.open ?? ((p: string, flags: number | string) => fs.open(p, flags))
  const windows = (o.platform ?? process.platform) === 'win32'
  const where = windows ? WINDOWS_CONSOLE : TERMINAL
  // The terminal non-blocking (final review I1): a blocking read holds a pool thread that process.exit waits for, so a
  // stop during the question would hang until a line came; non-blocking, a read answers EAGAIN and the loop sees a cancel
  const flags = windows ? 'r' : constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
  let cancelled = false
  let handle: FileHandleLike | null = null
  let settle: (v: string | null) => void = () => {}
  const letGo = (): void => {
    const h = handle
    handle = null
    void h?.close().catch(() => {})
  }

  const read = async (): Promise<string | null> => {
    try {
      handle = await open(where, flags)
    } catch {
      return null
    }
    if (cancelled) {
      letGo()
      return null
    }
    o.onOpen?.()
    const chunks: Buffer[] = []
    let empty = 0
    const buf = Buffer.alloc(256)
    try {
      for (;;) {
        if (cancelled || handle === null) return null
        let n: number
        try {
          n = (await handle.read(buf, 0, buf.length, null)).bytesRead
        } catch (e) {
          // A console with nothing typed yet can answer EAGAIN: asked again in a moment
          if ((e as NodeJS.ErrnoException).code === 'EAGAIN') {
            await new Promise((r) => setTimeout(r, o.retryMs ?? 50))
            continue
          }
          return null
        }
        if (n === 0) {
          // A console has no end of input: on Windows a read that ends with nothing is one Ctrl+C cut short just before
          // Windows ends the process (measured 2026-12-03), so it is asked again rather than taken for an answer; one that
          // keeps answering nothing is given up on
          if (windows && chunks.length === 0 && ++empty <= EMPTY_READS) {
            await new Promise((r) => setTimeout(r, o.retryMs ?? 50))
            continue
          }
          break
        }
        const piece = Buffer.from(buf.subarray(0, n))
        const end = piece.findIndex((b) => b === 0x0a || b === 0x0d)
        if (end >= 0) {
          chunks.push(piece.subarray(0, end))
          return Buffer.concat(chunks).toString('utf8')
        }
        chunks.push(piece)
      }
      // Input ended: what was typed, or nothing ('' is an answer, not a missing console)
      return Buffer.concat(chunks).toString('utf8')
    } finally {
      letGo()
    }
  }

  const line = new Promise<string | null>((resolve) => {
    settle = resolve
    void read().then(resolve, () => resolve(null))
  })
  return {
    line,
    cancel() {
      cancelled = true
      settle(null)
      letGo()
    }
  }
}

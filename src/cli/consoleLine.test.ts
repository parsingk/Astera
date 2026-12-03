import { describe, it, expect, vi } from 'vitest'
import { constants } from 'node:fs'
import { readConsoleLine, type FileHandleLike } from './consoleLine'

// PE-B part 3 (spec dev, decision 2): one line a person types in the console dev runs in, read without blocking the event
// loop. The console is a fake here; the real one was measured under ConPTY (CONIN$, 2026-12-03).

/** A console that hands out `chunks` one read at a time, then nothing more (end of input). */
function fakeConsole(chunks: string[]): { open: (p: string) => Promise<FileHandleLike>; opened: string[]; closed: () => boolean } {
  const opened: string[] = []
  let closed = false
  const queue = chunks.map((c) => Buffer.from(c, 'utf8'))
  return {
    opened,
    closed: () => closed,
    open: async (p) => {
      opened.push(p)
      return {
        read: async (buffer, offset, length) => {
          const next = queue.shift()
          if (next === undefined) return { bytesRead: 0 }
          const n = Math.min(length, next.length)
          next.copy(buffer, offset, 0, n)
          if (n < next.length) queue.unshift(next.subarray(n))
          return { bytesRead: n }
        },
        close: async () => {
          closed = true
        }
      }
    }
  }
}

describe('readConsoleLine', () => {
  it('reads one line and trims the line end, from CONIN$ on Windows', async () => {
    const c = fakeConsole(['y', 'es\r\n', 'ignored'])
    const r = readConsoleLine({ platform: 'win32', open: c.open })
    expect(await r.line).toBe('yes')
    expect(c.opened).toEqual(['\\\\.\\CONIN$'])
    expect(c.closed()).toBe(true)
  })

  it('reads from the terminal itself elsewhere, whatever standard input is', async () => {
    const c = fakeConsole(['n\n'])
    expect(await readConsoleLine({ platform: 'darwin', open: c.open }).line).toBe('n')
    expect(c.opened).toEqual(['/dev/tty'])
  })

  // Final review I1: a blocking read of /dev/tty holds a pool thread that process.exit then waits for, so a stop during the
  // question hung until a line was typed (measured in WSL). Opened non-blocking, the EAGAIN loop sees the cancel.
  it('opens the terminal non-blocking elsewhere, and CONIN$ for reading on Windows', async () => {
    const flags: unknown[] = []
    const open = (c: ReturnType<typeof fakeConsole>) => async (p: string, f: number | string) => (flags.push(f), c.open(p))
    await readConsoleLine({ platform: 'linux', open: open(fakeConsole(['y\n'])) }).line
    await readConsoleLine({ platform: 'win32', open: open(fakeConsole(['y\n'])) }).line
    expect(flags).toEqual([constants.O_RDONLY | (constants.O_NONBLOCK ?? 0), 'r'])
  })

  it('says it opened the console before it reads, so a prompt shows only when it can be answered', async () => {
    const c = fakeConsole(['y\n'])
    const order: string[] = []
    const r = readConsoleLine({ platform: 'win32', open: async (p) => (order.push('open'), c.open(p)), onOpen: () => order.push('prompt') })
    await r.line
    expect(order).toEqual(['open', 'prompt'])
  })

  it('answers what was typed before the input ended, which may be nothing (an answer, not a missing console)', async () => {
    expect(await readConsoleLine({ platform: 'linux', open: fakeConsole(['y']).open }).line).toBe('y')
    expect(await readConsoleLine({ platform: 'linux', open: fakeConsole([]).open }).line).toBe('')
  })

  // Measured 2026-12-03: Ctrl+C ends a pending CONIN$ read with 0 bytes just before Windows ends the process, which read as
  // an answer of nothing and printed "not installed". A console has no end of input: the read is asked again.
  it('reads CONIN$ again after a read Ctrl+C ended with nothing', async () => {
    let n = 0
    const r = readConsoleLine({
      platform: 'win32',
      retryMs: 1,
      open: async () => ({
        read: async (buffer, offset) => {
          if (n++ === 0) return { bytesRead: 0 }
          buffer.write('y\r\n', offset)
          return { bytesRead: 3 }
        },
        close: async () => {}
      })
    })
    expect(await r.line).toBe('y')
  })

  it('gives up on a console that keeps answering nothing, as an answer of nothing', async () => {
    expect(await readConsoleLine({ platform: 'win32', retryMs: 1, open: fakeConsole([]).open }).line).toBe('')
  })

  it('answers null when the console cannot be opened, saying nothing', async () => {
    const onOpen = vi.fn()
    const r = readConsoleLine({ platform: 'linux', open: async () => Promise.reject(Object.assign(new Error('no tty'), { code: 'ENXIO' })), onOpen })
    expect(await r.line).toBeNull()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('tries a read again that the console answered with EAGAIN', async () => {
    let first = true
    const r = readConsoleLine({
      platform: 'win32',
      retryMs: 1,
      open: async () => ({
        read: async (buffer, offset) => {
          if (first) {
            first = false
            throw Object.assign(new Error('try again'), { code: 'EAGAIN' })
          }
          buffer.write('y\n', offset)
          return { bytesRead: 2 }
        },
        close: async () => {}
      })
    })
    expect(await r.line).toBe('y')
  })

  it('cancel ends a pending read with null, and lets the console go', async () => {
    let closed = false
    const r = readConsoleLine({
      platform: 'win32',
      open: async () => ({
        read: () => new Promise<{ bytesRead: number }>(() => {}),
        close: async () => {
          closed = true
        }
      })
    })
    await new Promise((res) => setTimeout(res, 5))
    r.cancel()
    expect(await r.line).toBeNull()
    expect(closed).toBe(true)
  })
})

// Server file operations design, Download (main): the save dialog, the rows the strip shows, and quitting.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServerDownloads, defaultSavePath } from './serverDownloads'
import { partPathOf } from '../../core/files/download'
import type { DownloadRow } from '../../core/types'

const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
/** Waits for `cond`, as long as a busy machine takes (a fixed number of turns was too few with a whole bundle running). */
const until = async (cond: () => boolean): Promise<void> => {
  const end = Date.now() + 10_000
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 10))
  }
}

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'astera-sdl-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function harness(o: { dest?: string | null; hold?: boolean; noDownloads?: boolean } = {}) {
  const rows: DownloadRow[] = []
  const asked: string[] = []
  const revealed: string[] = []
  const file = Buffer.from('server text')
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const calls: Array<{ runtimeId: string; cmd: string; args: Record<string, unknown> }> = []
  const d = createServerDownloads({
    call: async (runtimeId, cmd, args) => {
      calls.push({ runtimeId, cmd, args })
      if (o.hold) await held
      const offset = args.offset as number
      const piece = file.subarray(offset, offset + (args.length as number))
      return { status: 200, body: { identity: '1:2', size: file.length, offset, base64: piece.toString('base64'), sha256: sha(piece) } }
    },
    askDest: async (p) => {
      asked.push(p)
      return o.dest === undefined ? join(dir, 'notes.txt') : o.dest
    },
    downloadsDir: () => {
      // Electron throws when the OS cannot say where Downloads is (a profile without one)
      if (o.noDownloads) throw new Error("Failed to get 'downloads' path")
      return join(dir, 'Downloads')
    },
    send: (r) => void rows.push(r),
    reveal: (p) => void revealed.push(p)
  })
  return { d, rows, asked, revealed, calls, release, file }
}

describe('serverDownloads', () => {
  it('the save dialog default is Downloads and the file name', async () => {
    expect(defaultSavePath(join('C:', 'Users', 'x', 'Downloads'), 'logs/app/notes.txt')).toBe(join('C:', 'Users', 'x', 'Downloads', 'notes.txt'))
    const h = harness({ dest: null })
    expect(await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'logs/notes.txt' })).toEqual({ cancelled: true })
    expect(h.asked).toEqual([join(dir, 'Downloads', 'notes.txt')])
    expect(h.calls).toEqual([])
  })

  it('a computer whose Downloads folder cannot be found still downloads: the dialog starts from the bare file name', async () => {
    const h = harness({ noDownloads: true })
    const r = await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'logs/notes.txt' })
    expect(r).toMatchObject({ id: expect.any(String) })
    expect(h.asked).toEqual(['notes.txt'])
    await until(() => h.rows[h.rows.length - 1]?.state === 'done')
    expect(readFileSync(join(dir, 'notes.txt')).toString()).toBe('server text')
  })

  it('a download sends its rows and the done row can open its folder', async () => {
    const h = harness()
    const r = await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'logs/notes.txt' })
    expect(r).toMatchObject({ id: expect.any(String) })
    await until(() => h.rows[h.rows.length - 1]?.state === 'done')
    const id = (r as { id: string }).id
    expect(h.calls[0]).toMatchObject({ runtimeId: 'rt', cmd: 'files-chunk', args: { root: 'p1', path: 'logs/notes.txt', offset: 0 } })
    expect(h.rows[0]).toMatchObject({ id, name: 'notes.txt', state: 'running' })
    expect(h.rows[h.rows.length - 1]).toEqual({ id, name: 'notes.txt', done: h.file.length, total: h.file.length, state: 'done', dest: join(dir, 'notes.txt') })
    expect(readFileSync(join(dir, 'notes.txt')).toString()).toBe('server text')
    h.d.reveal(id)
    h.d.reveal('nobody')
    expect(h.revealed).toEqual([join(dir, 'notes.txt')])
  })

  it('cancel stops a running download and removes its part file', async () => {
    const h = harness({ hold: true })
    const r = (await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'a.bin' })) as { id: string }
    await until(() => existsSync(partPathOf(join(dir, 'notes.txt'))) && h.calls.length > 0)
    expect(existsSync(partPathOf(join(dir, 'notes.txt')))).toBe(true)
    h.d.cancel(r.id)
    h.release()
    await until(() => h.rows[h.rows.length - 1]?.state === 'cancelled')
    expect(h.rows[h.rows.length - 1]).toMatchObject({ id: r.id, state: 'cancelled' })
    expect(existsSync(partPathOf(join(dir, 'notes.txt')))).toBe(false)
    expect(existsSync(join(dir, 'notes.txt'))).toBe(false)
  })

  it('cancelAll removes the part files at once', async () => {
    const h = harness({ hold: true })
    await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'a.bin' })
    await until(() => existsSync(partPathOf(join(dir, 'notes.txt'))) && h.calls.length > 0)
    h.d.cancelAll()
    expect(existsSync(partPathOf(join(dir, 'notes.txt')))).toBe(false)
    h.release()
    await until(() => h.rows[h.rows.length - 1]?.state === 'cancelled')
  })

  it('a second download to a destination still downloading is refused, and the first finishes intact (final review I1)', async () => {
    const h = harness({ hold: true })
    const first = (await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'a/notes.txt' })) as { id: string }
    await until(() => existsSync(partPathOf(join(dir, 'notes.txt'))) && h.calls.length > 0)
    const second = (await h.d.download({ runtimeId: 'rt', projectId: 'p2', rel: 'b/notes.txt' })) as { id: string }
    expect(second.id).not.toBe(first.id)
    expect(h.rows.find((r) => r.id === second.id && r.state === 'failed')).toMatchObject({ reason: 'busy' })
    expect(h.calls.filter((c) => c.args.root === 'p2')).toEqual([])
    h.release()
    await until(() => h.rows.some((r) => r.id === first.id && r.state === 'done'))
    expect(readFileSync(join(dir, 'notes.txt')).toString()).toBe('server text')
  })

  it('a part file a crash left beside the destination is replaced', async () => {
    writeFileSync(partPathOf(join(dir, 'notes.txt')), 'left by a crash')
    const h = harness()
    await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'notes.txt' })
    await until(() => h.rows[h.rows.length - 1]?.state === 'done')
    expect(readFileSync(join(dir, 'notes.txt')).toString()).toBe('server text')
    expect(existsSync(partPathOf(join(dir, 'notes.txt')))).toBe(false)
  })

  it('the save dialog asks before replacing, on Linux too (final review)', () => {
    const ipc = read('../ipc.ts')
    expect(ipc).toMatch(/showSaveDialog\(win, \{ defaultPath: p, properties: \['showOverwriteConfirmation'\] \}\)/)
  })

  it('refuses arguments that are not strings', async () => {
    const h = harness()
    await expect(h.d.download({ runtimeId: 1, projectId: 'p1', rel: 'a' } as never)).rejects.toThrow()
    await expect(h.d.download(null as never)).rejects.toThrow()
  })

  it('quitting cancels running downloads', () => {
    const index = read('../index.ts')
    const quit = index.slice(index.indexOf("app.on('before-quit', () => {"), index.indexOf('})', index.indexOf("app.on('before-quit', () => {")))
    expect(quit.indexOf('if (quitGuard.held()) return')).toBeGreaterThanOrEqual(0)
    expect(quit.indexOf('cancelAllServerDownloads()')).toBeGreaterThan(quit.indexOf('if (quitGuard.held()) return'))
    const ipc = read('../ipc.ts')
    expect(ipc).toContain("ipcMain.handle('serverFiles.download'")
    expect(ipc).toContain("ipcMain.handle('serverFiles.cancel'")
    expect(ipc).toContain("ipcMain.handle('serverFiles.reveal'")
    expect(ipc).toMatch(/send\('serverFiles:progress', r\)/)
    expect(ipc).toContain('defaultPath: p')
  })
})

// Remote status design §7.8, review focus 3: a download retries an offline remote for five minutes, so a disconnect ends
// it there and then
describe('serverDownloads: a Runtime this computer disconnected from', () => {
  it('a download in flight ends with RUNTIME_DISCONNECTED, its part file gone', async () => {
    const h = harness({ hold: true })
    const r = (await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'a.bin' })) as { id: string }
    await until(() => existsSync(partPathOf(join(dir, 'notes.txt'))) && h.calls.length > 0)
    h.d.cancelRuntime('rt')
    h.release()
    await until(() => h.rows[h.rows.length - 1]?.state !== 'running')
    expect(h.rows[h.rows.length - 1]).toMatchObject({ id: r.id, state: 'failed', reason: 'RUNTIME_DISCONNECTED' })
    expect(existsSync(partPathOf(join(dir, 'notes.txt')))).toBe(false)
    expect(existsSync(join(dir, 'notes.txt'))).toBe(false)
    const asked = h.calls.length
    await new Promise((res) => setTimeout(res, 50))
    expect(h.calls).toHaveLength(asked)
  })
  it('a download of another Runtime goes on', async () => {
    const h = harness({ hold: true })
    const r = (await h.d.download({ runtimeId: 'rt_b', projectId: 'p1', rel: 'a.bin' })) as { id: string }
    await until(() => h.calls.length > 0)
    h.d.cancelRuntime('rt_a')
    h.release()
    await until(() => h.rows[h.rows.length - 1]?.state !== 'running')
    expect(h.rows[h.rows.length - 1]).toMatchObject({ id: r.id, state: 'done' })
    expect(readFileSync(join(dir, 'notes.txt'))).toEqual(h.file)
  })
  it('a person’s own cancel still reads as cancelled', async () => {
    const h = harness({ hold: true })
    const r = (await h.d.download({ runtimeId: 'rt', projectId: 'p1', rel: 'a.bin' })) as { id: string }
    await until(() => h.calls.length > 0)
    h.d.cancel(r.id)
    h.d.cancelRuntime('rt_other')
    h.release()
    await until(() => h.rows[h.rows.length - 1]?.state !== 'running')
    expect(h.rows[h.rows.length - 1]).toMatchObject({ id: r.id, state: 'cancelled' })
  })
})

import { describe, it, expect } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { READ_OUTSIDE_ROOT, READ_NOT_A_FILE, readWithinRoot } from './boundedRead'

const mk = async (): Promise<{ root: string; outside: string }> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-boundedread-'))
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(root)
  await fs.mkdir(outside)
  return { root, outside }
}

describe('readWithinRoot', () => {
  it('reads a plain file whole', async () => {
    const { root } = await mk()
    const file = path.join(root, 'a.txt')
    await fs.writeFile(file, 'hello 안녕')
    expect(await readWithinRoot(root, file, 1024)).toEqual({ content: 'hello 안녕', truncated: false, binary: false })
  })

  it('stops at the limit and says the file was cut', async () => {
    const { root } = await mk()
    const file = path.join(root, 'big.txt')
    await fs.writeFile(file, 'x'.repeat(50))
    expect(await readWithinRoot(root, file, 10)).toEqual({ content: 'x'.repeat(10), truncated: true, binary: false })
  })

  it('a file of exactly the limit is not cut', async () => {
    const { root } = await mk()
    const file = path.join(root, 'edge.txt')
    await fs.writeFile(file, 'y'.repeat(10))
    expect(await readWithinRoot(root, file, 10)).toEqual({ content: 'y'.repeat(10), truncated: false, binary: false })
  })

  it('gives no text for a file with a NUL byte', async () => {
    const { root } = await mk()
    const file = path.join(root, 'b.bin')
    await fs.writeFile(file, Buffer.from([0x61, 0x00, 0x62]))
    expect(await readWithinRoot(root, file, 1024)).toEqual({ content: '', truncated: false, binary: true })
  })

  // R0 audit 2026-12-20: the editor's read checked the path only lexically and then followed links,
  // so a repository shipping `notes.txt -> ~/.ssh/id_ed25519` showed the key in the editor. The
  // image read (files.readDataUrl) already re-checked the real path for exactly this; the text
  // read did not.
  it('refuses a file link that points out of the root, and returns nothing of its target', async () => {
    const { root, outside } = await mk()
    const secret = path.join(outside, 'id_ed25519')
    await fs.writeFile(secret, 'PRIVATE KEY')
    const link = path.join(root, 'notes.txt')
    await fs.symlink(secret, link)
    await expect(readWithinRoot(root, link, 1024)).rejects.toThrow(READ_OUTSIDE_ROOT)
  })

  it('refuses a file under a directory link that points out of the root', async () => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(outside, 'config'), 'Host *')
    await fs.symlink(outside, path.join(root, 'cfg'), 'junction')
    await expect(readWithinRoot(root, path.join(root, 'cfg', 'config'), 1024)).rejects.toThrow(READ_OUTSIDE_ROOT)
  })

  it('a link inside the root that resolves inside the root still reads', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'real'))
    await fs.writeFile(path.join(root, 'real', 'c.txt'), 'via link')
    await fs.symlink(path.join(root, 'real'), path.join(root, 'alias'), 'junction')
    expect(await readWithinRoot(root, path.join(root, 'alias', 'c.txt'), 1024)).toMatchObject({ content: 'via link' })
  })

  it('refuses a path that is not a regular file', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'dir'))
    await expect(readWithinRoot(root, path.join(root, 'dir'), 1024)).rejects.toThrow(READ_NOT_A_FILE)
  })
})

describe('files.read', () => {
  it('reads through readWithinRoot and shows the refusal as the path-not-allowed message', () => {
    const src = readFileSync(path.join(__dirname, '../../main/ipc.ts'), 'utf8')
    const start = src.indexOf("ipcMain.handle('files.read',")
    expect(start).toBeGreaterThan(-1)
    const handler = src.slice(start, src.indexOf('ipcMain.handle(', start + 10))
    expect(handler).toContain('readWithinRoot(root, filePath, FILE_READ_MAX)')
    expect(handler).toContain("t(core.lang, 'files.error.pathNotAllowed')")
    expect(handler).not.toContain('fs.readFile(')
  })
})

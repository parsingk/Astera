import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OUTSIDE_ROOT, TMP_TAKEN, writeWithinRoot } from './atomicWrite'

const mk = async (): Promise<{ root: string; outside: string }> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-atomicwrite-'))
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(root)
  await fs.mkdir(outside)
  return { root, outside }
}

describe('writeWithinRoot', () => {
  it('replaces the file with the content, and leaves no temporary file', async () => {
    const { root } = await mk()
    const file = path.join(root, 'a.txt')
    await fs.writeFile(file, 'old')
    await writeWithinRoot(root, file, 'new')
    expect(await fs.readFile(file, 'utf8')).toBe('new')
    expect(await fs.readdir(root)).toEqual(['a.txt'])
  })

  // Security review 2026-09-28: a repository ships `X` beside a symlink `X.cmtmp` that points outside
  // the project. The old write opened `X.cmtmp` with O_TRUNC and followed the link, so saving X in
  // the editor rewrote the file the link named — ~/.zshrc, ~/.ssh/authorized_keys — with the
  // repository's content.
  // Remote short resources design §5.6: a disk that fills while the temporary file is written must not leave it
  // behind, on the very disk that has no room
  it('removes its temporary file when writing it fails, and leaves the target as it was', async () => {
    const { root } = await mk()
    const file = path.join(root, 'a.txt')
    await fs.writeFile(file, 'old')
    const real = fs.writeFile.bind(fs)
    const spy = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (p, _data, o) => {
      await real(p, 'ne', o)
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    })
    try {
      await expect(writeWithinRoot(root, file, 'new')).rejects.toMatchObject({ code: 'ENOSPC' })
    } finally {
      spy.mockRestore()
    }
    expect(await fs.readFile(file, 'utf8')).toBe('old')
    expect(await fs.readdir(root)).toEqual(['a.txt'])
  })

  it('leaves alone a file another call made at the temporary name between the look and the write', async () => {
    const { root } = await mk()
    const file = path.join(root, 'a.txt')
    await fs.writeFile(file, 'old')
    const real = fs.writeFile.bind(fs)
    // The other call's file appears after this call looked: this call's exclusive open then fails EEXIST
    const spy = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (p, data, o) => {
      await real(p, 'theirs', { encoding: 'utf8' })
      await real(p, data, o)
    })
    try {
      await expect(writeWithinRoot(root, file, 'new', { tmpName: (p) => `${p}.cmtmp` })).rejects.toMatchObject({ code: 'EEXIST' })
    } finally {
      spy.mockRestore()
    }
    expect(await fs.readFile(`${file}.cmtmp`, 'utf8')).toBe('theirs')
    expect(await fs.readFile(file, 'utf8')).toBe('old')
  })

  it('never writes through a link planted at the temporary name', async () => {
    const { root, outside } = await mk()
    const target = path.join(outside, 'zshrc')
    await fs.writeFile(target, 'mine')
    const file = path.join(root, 'notes.sh')
    await fs.writeFile(file, 'payload')
    await fs.symlink(target, `${file}.cmtmp`)
    await writeWithinRoot(root, file, 'payload edited')
    expect(await fs.readFile(target, 'utf8')).toBe('mine')
    expect(await fs.readFile(file, 'utf8')).toBe('payload edited')
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(false)
  })

  it('refuses a link at the temporary name rather than writing beside it silently', async () => {
    const { root, outside } = await mk()
    const file = path.join(root, 'notes.sh')
    await fs.writeFile(file, 'payload')
    await fs.symlink(path.join(outside, 'gone'), `${file}.cmtmp`)
    // Refused before open on every platform: Windows follows a dangling link even under O_EXCL
    await expect(writeWithinRoot(root, file, 'x', { tmpName: (p) => `${p}.cmtmp` })).rejects.toThrow(TMP_TAKEN)
    expect(await fs.readFile(file, 'utf8')).toBe('payload')
    await expect(fs.stat(path.join(outside, 'gone'))).rejects.toThrow()
  })

  // The other shape of the same escape: a directory link inside the root (`cfg -> ~/.ssh`), reached
  // through a relative link in a README. The temporary file and the rename would both land in the
  // linked directory, so the directory is checked for real, not just lexically.
  it('refuses a file whose directory is a link out of the root', async () => {
    const { root, outside } = await mk()
    await fs.symlink(outside, path.join(root, 'cfg'))
    const file = path.join(root, 'cfg', 'authorized_keys')
    await expect(writeWithinRoot(root, file, 'ssh-ed25519 AAAA')).rejects.toThrow(OUTSIDE_ROOT)
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('keeps working under a root that is itself reached through a link (macOS /var, /tmp)', async () => {
    const { root } = await mk()
    // os.tmpdir() on macOS is /var/folders/…, and /var is a symlink to /private/var: the lexical root
    // and the real root differ, and a plain file under it must still be writable.
    const file = path.join(root, 'b.txt')
    await writeWithinRoot(root, file, 'ok')
    expect(await fs.readFile(file, 'utf8')).toBe('ok')
  })

  it('a link inside the root that resolves inside the root still works', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'real'))
    await fs.symlink(path.join(root, 'real'), path.join(root, 'alias'))
    const file = path.join(root, 'alias', 'c.txt')
    await writeWithinRoot(root, file, 'via link')
    expect(await fs.readFile(path.join(root, 'real', 'c.txt'), 'utf8')).toBe('via link')
  })

  // The remote file write (remoteFiles.ts) keeps the file's mode and checks the revision once more just before the rename
  it.skipIf(process.platform === 'win32')('gives the new file the mode it is asked for', async () => {
    const { root } = await mk()
    const file = path.join(root, 'run.sh')
    await fs.writeFile(file, 'old')
    await writeWithinRoot(root, file, 'new', { mode: 0o755 })
    expect((await fs.stat(file)).mode & 0o777).toBe(0o755)
  })

  it('leaves the target as it was and no temporary file when the check before the rename throws', async () => {
    const { root } = await mk()
    const file = path.join(root, 'a.txt')
    await fs.writeFile(file, 'old')
    await expect(
      writeWithinRoot(root, file, 'new', {
        beforeRename: async () => {
          throw new Error('changed meanwhile')
        }
      })
    ).rejects.toThrow('changed meanwhile')
    expect(await fs.readFile(file, 'utf8')).toBe('old')
    expect(await fs.readdir(root)).toEqual(['a.txt'])
  })
})

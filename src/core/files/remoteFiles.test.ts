// The remote file commands' file service (remote files design): every call checks the path on the real disk, against
// the real path of the project, and a write lands only on the revision the caller read.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { FILE_MAX_BYTES, LIST_MAX_ENTRIES, fileErrorRefusal, listFiles, listingStamp, openChecked, readFile, readImage, revisionAt, searchFiles, writeFile, type Refused } from './remoteFiles'
import { OUTSIDE_ROOT, TMP_TAKEN } from './atomicWrite'
import { createFileIndex } from './fileIndex'

let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})

const mk = async (): Promise<{ root: string; outside: string }> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-remotefiles-'))
  bases.push(base)
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(root)
  await fs.mkdir(outside)
  return { root, outside }
}

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const codeOf = (r: object): string | null => ('refused' in r ? (r as { refused: { code: string } }).refused.code : null)
const ok = <T extends object>(r: T): Exclude<T, Refused> => {
  if ('refused' in r) throw new Error(`refused: ${JSON.stringify(r.refused)}`)
  return r as Exclude<T, Refused>
}
const person = { credentials: true }
const agent = { credentials: false }

describe('the root', () => {
  it('answers ROOT_NOT_FOUND for every call when the registered folder is gone', async () => {
    const { root } = await mk()
    await fs.rm(root, { recursive: true })
    const index = createFileIndex()
    expect(codeOf(await listFiles(root, '', person))).toBe('ROOT_NOT_FOUND')
    expect(codeOf(await readFile(root, 'a.txt', person))).toBe('ROOT_NOT_FOUND')
    expect(codeOf(await writeFile(root, 'a.txt', 'x', { create: true, ...person }))).toBe('ROOT_NOT_FOUND')
    expect(codeOf(await searchFiles(root, 'x', { index }))).toBe('ROOT_NOT_FOUND')
  })

  it('refuses a path the lexical rules refuse, before the disk', async () => {
    const { root } = await mk()
    expect(codeOf(await readFile(root, '../x', person))).toBe('PATH_REFUSED')
    expect(codeOf(await readFile(root, '.git/config', person))).toBe('PATH_REFUSED')
  })
})

describe('listFiles', () => {
  it('lists a folder, folders first, without .git', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, '.git'))
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'b.txt'), 'bb')
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    const r = ok(await listFiles(root, '', person))
    expect(r.entries.map((e) => [e.name, e.kind])).toEqual([
      ['src', 'dir'],
      ['a.txt', 'file'],
      ['b.txt', 'file']
    ])
    expect(r.entries[2].size).toBe(2)
    expect(r.truncated).toBe(false)
  })

  it('answers a listing stamp that moves with the listing and only with it', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    const first = ok(await listFiles(root, '', person))
    expect(first.stamp).toMatch(/^[0-9a-f]{64}$/)
    expect(first.stamp).toBe(listingStamp(first.entries, first.truncated))
    expect(ok(await listFiles(root, '', person)).stamp).toBe(first.stamp)
    await fs.writeFile(path.join(root, 'b.txt'), 'b')
    const added = ok(await listFiles(root, '', person)).stamp
    expect(added).not.toBe(first.stamp)
    await fs.rename(path.join(root, 'b.txt'), path.join(root, 'c.txt'))
    const renamed = ok(await listFiles(root, '', person)).stamp
    expect(renamed).not.toBe(added)
    await fs.appendFile(path.join(root, 'c.txt'), 'more')
    expect(ok(await listFiles(root, '', person)).stamp).not.toBe(renamed)
  })

  it('says where a link leads: inside the root by kind, outside only that it is outside', async () => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(root, 'real.txt'), 'x')
    await fs.symlink(path.join(root, 'real.txt'), path.join(root, 'alias.txt'))
    await fs.symlink(outside, path.join(root, 'away'), 'junction')
    const r = ok(await listFiles(root, '', person))
    expect(r.entries.find((e) => e.name === 'alias.txt')).toMatchObject({ kind: 'link', target: 'file' })
    const away = r.entries.find((e) => e.name === 'away')
    expect(away).toMatchObject({ kind: 'link', outside: true })
    expect(away?.target).toBeUndefined()
  })

  it(`stops at ${LIST_MAX_ENTRIES} entries and says so`, async () => {
    const { root } = await mk()
    await Promise.all(Array.from({ length: LIST_MAX_ENTRIES + 1 }, (_, i) => fs.writeFile(path.join(root, `f${i}.txt`), '')))
    const r = ok(await listFiles(root, '', person))
    expect(r.entries).toHaveLength(LIST_MAX_ENTRIES)
    expect(r.truncated).toBe(true)
  }, 60_000)

  it('refuses to list a file, and hides credential files from an agent', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, '.env'), 'TOKEN=1')
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    expect(codeOf(await listFiles(root, 'a.txt', person))).toBe('NOT_A_FOLDER')
    expect(ok(await listFiles(root, '', agent)).entries.map((e) => e.name)).toEqual(['a.txt'])
    expect(ok(await listFiles(root, '', person)).entries.map((e) => e.name)).toEqual(['.env', 'a.txt'])
  })
})

describe('readFile', () => {
  it('answers the text and the revision of its bytes', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1\n')
    const r = ok(await readFile(root, 'src/a.ts', person))
    expect(r).toMatchObject({ content: 'export const a = 1\n', size: 19, binary: false, utf8: true, truncated: false })
    expect(r.revision).toBe(sha('export const a = 1\n'))
    expect(typeof r.mtime).toBe('string')
  })

  it('refuses a link out of the root, naming the path it was sent and nothing of the target', async () => {
    const { root, outside } = await mk()
    const secret = path.join(outside, 'id_ed25519')
    await fs.writeFile(secret, 'PRIVATE KEY')
    await fs.symlink(secret, path.join(root, 'notes.txt'))
    const r = await readFile(root, 'notes.txt', person)
    expect(codeOf(r)).toBe('OUTSIDE_ROOT')
    const text = JSON.stringify(r)
    expect(text).not.toContain('PRIVATE KEY')
    expect(text).not.toContain('id_ed25519')
    expect(text).toContain('notes.txt')
  })

  it('refuses a file under a junction out of the root', async () => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(outside, 'config'), 'Host *')
    await fs.symlink(outside, path.join(root, 'cfg'), 'junction')
    expect(codeOf(await readFile(root, 'cfg/config', person))).toBe('OUTSIDE_ROOT')
  })

  // A link that stays inside the root can still name .git or a credential file: the real path is checked as the sent one is
  it('refuses a link inside the root that leads into .git, and one that leads to a credential file for an agent', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, '.git'))
    await fs.writeFile(path.join(root, '.git', 'config'), 'url = https://token@host/x')
    await fs.writeFile(path.join(root, '.env'), 'TOKEN=1')
    await fs.symlink(path.join(root, '.git', 'config'), path.join(root, 'gitcfg'))
    await fs.symlink(path.join(root, '.env'), path.join(root, 'settings.txt'))
    expect(codeOf(await readFile(root, 'gitcfg', person))).toBe('PATH_REFUSED')
    expect(codeOf(await readFile(root, 'settings.txt', agent))).toBe('CREDENTIAL_FILE')
    expect(ok(await readFile(root, 'settings.txt', person)).content).toBe('TOKEN=1')
  })

  it('says a file with a NUL byte is binary and sends none of it', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'b.bin'), Buffer.from([1, 0, 2]))
    const r = ok(await readFile(root, 'b.bin', person))
    expect(r).toMatchObject({ binary: true, size: 3 })
    expect(r.content).toBeUndefined()
  })

  // RW-18 (docs/remote-checks.md). A whole read would take the 512 MiB; what else runs in this process is far below 128
  it('opens a 512 MiB file by its head alone: a binary one sends nothing, a text one its first MiB', { timeout: 60_000 }, async () => {
    const { root } = await mk()
    const grown = async (name: string, head: Buffer): Promise<void> => {
      await fs.writeFile(path.join(root, name), head)
      await fs.truncate(path.join(root, name), 512 * 1024 * 1024)
    }
    await grown('video.mp4', Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]))
    await grown('big.log', Buffer.alloc(FILE_MAX_BYTES + 4096, 0x61))
    const before = process.memoryUsage().rss
    let most = 0
    for (let i = 0; i < 3; i++) {
      const video = ok(await readFile(root, 'video.mp4', person))
      expect(video).toMatchObject({ binary: true, size: 512 * 1024 * 1024 })
      expect(video.content).toBeUndefined()
      const log = ok(await readFile(root, 'big.log', person))
      expect(log).toMatchObject({ truncated: true, binary: false, size: 512 * 1024 * 1024 })
      expect(Buffer.byteLength(log.content ?? '')).toBe(FILE_MAX_BYTES)
      most = Math.max(most, process.memoryUsage().rss - before)
    }
    expect(most).toBeLessThan(128 * 1024 * 1024)
  })

  it('sends no text for bytes that are not UTF-8, so a lossy decode cannot be written back', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'old.txt'), Buffer.from([0x41, 0xc3, 0x28]))
    const r = ok(await readFile(root, 'old.txt', person))
    expect(r).toMatchObject({ utf8: false, binary: false })
    expect(r.content).toBeUndefined()
    expect(r.revision).toBe(sha(Buffer.from([0x41, 0xc3, 0x28])))
  })

  it('cuts text over 1 MiB on a whole character and gives the file a stat revision', async () => {
    const { root } = await mk()
    const whole = Buffer.from('가'.repeat(Math.ceil(FILE_MAX_BYTES / 3) + 10))
    await fs.writeFile(path.join(root, 'big.txt'), whole)
    const r = ok(await readFile(root, 'big.txt', person))
    expect(r.truncated).toBe(true)
    expect(r.utf8).toBe(true)
    expect(Buffer.byteLength(r.content ?? '')).toBeLessThanOrEqual(FILE_MAX_BYTES)
    expect(r.content).not.toContain('�')
    expect(r.content?.endsWith('가')).toBe(true)
    expect(r.size).toBe(whole.length)
    expect(r.revision).toMatch(/^stat:\d+:\d+:\d+$/)
  })

  it('gives a file over 1 MiB a stat revision and reads only its head', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'big.bin'), Buffer.alloc(FILE_MAX_BYTES + 10, 0x61))
    const opened = await fs.open(path.join(root, 'big.bin'), 'r')
    const proto = Object.getPrototypeOf(opened) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> }
    await opened.close()
    let bytes = 0
    const real = proto.read
    const spy = vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...a: unknown[]) {
      const r = await real.apply(this, a)
      bytes += r.bytesRead
      return r
    })
    try {
      const r = ok(await readFile(root, 'big.bin', person))
      expect(r.revision).toMatch(/^stat:\d+:\d+:\d+$/)
      expect(r.revision.startsWith(`stat:${FILE_MAX_BYTES + 10}:`)).toBe(true)
      expect(r.truncated).toBe(true)
      expect(bytes).toBeLessThanOrEqual(FILE_MAX_BYTES + 64 * 1024)
    } finally {
      spy.mockRestore()
    }
  })

  it("moves a large file's revision when its tail changes", async () => {
    const { root } = await mk()
    const p = path.join(root, 'big.bin')
    await fs.writeFile(p, Buffer.alloc(FILE_MAX_BYTES + 10, 0x61))
    const before = ok(await readFile(root, 'big.bin', person)).revision
    const h = await fs.open(p, 'r+')
    await h.write(Buffer.from('b'), 0, 1, FILE_MAX_BYTES + 9)
    await h.close()
    const later = new Date(Date.now() + 5000)
    await fs.utimes(p, later, later)
    expect(ok(await readFile(root, 'big.bin', person)).revision).not.toBe(before)
  })

  it('keeps the SHA-256 for a file up to 1 MiB', async () => {
    const { root } = await mk()
    const bytes = Buffer.alloc(FILE_MAX_BYTES, 0x62)
    await fs.writeFile(path.join(root, 'edge.txt'), bytes)
    expect(ok(await readFile(root, 'edge.txt', person)).revision).toBe(sha(bytes))
  })

  it("revisionAt answers null for a missing file and the read's revision otherwise", async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'hello')
    expect(await revisionAt(root, 'a.txt', person)).toBe(sha('hello'))
    expect(await revisionAt(root, 'gone.txt', person)).toBeNull()
    // A credential file is refused to an agent whether or not it is there: its absence is not told either
    expect(codeOf((await revisionAt(root, '.env', agent)) as object)).toBe('CREDENTIAL_FILE')
    await fs.writeFile(path.join(root, '.env'), 'X=1')
    expect(codeOf((await revisionAt(root, '.env', agent)) as object)).toBe('CREDENTIAL_FILE')
  })

  it('refuses a folder, a missing file, and a credential file for an agent only', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, '.env'), 'TOKEN=1')
    expect(codeOf(await readFile(root, 'src', person))).toBe('NOT_A_FILE')
    expect(codeOf(await readFile(root, 'nope.txt', person))).toBe('FILE_NOT_FOUND')
    expect(codeOf(await readFile(root, '.env', agent))).toBe('CREDENTIAL_FILE')
    expect(ok(await readFile(root, '.env', person)).content).toBe('TOKEN=1')
  })
})

describe('writeFile', () => {
  const seed = async (text: string | Buffer = 'old\n') => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), text)
    return { root, outside, file: path.join(root, 'a.txt'), rev: sha(text) }
  }

  it('replaces the file when the caller names its current revision, and answers the new one', async () => {
    const { root, file, rev } = await seed()
    const r = ok(await writeFile(root, 'a.txt', 'new\n', { expect: rev, ...person }))
    expect(r).toEqual({ revision: sha('new\n'), size: 4 })
    expect(await fs.readFile(file, 'utf8')).toBe('new\n')
  })

  it('refuses a stale revision with the current one, and leaves the file alone', async () => {
    const { root, file, rev } = await seed()
    const r = await writeFile(root, 'a.txt', 'new\n', { expect: sha('something else'), ...person })
    expect(codeOf(r)).toBe('REVISION_CONFLICT')
    expect((r as { refused: { current?: string } }).refused.current).toBe(rev)
    expect(await fs.readFile(file, 'utf8')).toBe('old\n')
  })

  it('creates a missing file, and refuses to create one that exists', async () => {
    const { root } = await seed()
    expect(ok(await writeFile(root, 'b.txt', 'b', { create: true, ...person })).revision).toBe(sha('b'))
    expect(await fs.readFile(path.join(root, 'b.txt'), 'utf8')).toBe('b')
    expect(codeOf(await writeFile(root, 'a.txt', 'x', { create: true, ...person }))).toBe('FILE_EXISTS')
  })

  it(`refuses content over ${FILE_MAX_BYTES} bytes`, async () => {
    const { root, rev } = await seed()
    expect(codeOf(await writeFile(root, 'a.txt', 'x'.repeat(FILE_MAX_BYTES + 1), { expect: rev, ...person }))).toBe('CONTENT_TOO_LARGE')
  })

  it('refuses when the file changed between the check and the rename', async () => {
    const { root, file, rev } = await seed()
    const r = await writeFile(root, 'a.txt', 'new\n', {
      expect: rev,
      ...person,
      beforeRenameForTest: async () => {
        await fs.writeFile(file, 'someone else\n')
      }
    })
    expect(codeOf(r)).toBe('REVISION_CONFLICT')
    expect(await fs.readFile(file, 'utf8')).toBe('someone else\n')
    expect(await fs.readdir(root)).toEqual(['a.txt'])
  })

  // Remote verification design F2
  describe('a parent swapped for a link out of the project', () => {
    const inSub = async () => {
      const { root, outside } = await mk()
      await fs.mkdir(path.join(root, 'sub'))
      await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'old\n')
      await fs.writeFile(path.join(outside, 'a.txt'), 'old\n')
      const swap = async (): Promise<void> => {
        await fs.rename(path.join(root, 'sub'), path.join(root, 'moved'))
        await fs.symlink(outside, path.join(root, 'sub'), 'junction')
      }
      const left = async () => ({
        outside: [await fs.readdir(outside), await fs.readFile(path.join(outside, 'a.txt'), 'utf8')],
        moved: [await fs.readdir(path.join(root, 'moved')), await fs.readFile(path.join(root, 'moved', 'a.txt'), 'utf8')]
      })
      return { root, swap, left }
    }
    const untouched = { outside: [['a.txt'], 'old\n'], moved: [['a.txt'], 'old\n'] }

    it('before the last look: refused, and nothing is written anywhere', async () => {
      const { root, swap, left } = await inSub()
      const r = await writeFile(root, 'sub/a.txt', 'new\n', { expect: sha('old\n'), ...person, heldForTest: { beforeLookForTest: swap } })
      expect(codeOf(r)).toBe('OUTSIDE_ROOT')
      expect(await left()).toEqual(untouched)
    })
    it('while the content was written: refused, and the temporary file is gone', async () => {
      const { root, swap, left } = await inSub()
      const r = await writeFile(root, 'sub/a.txt', 'new\n', { expect: sha('old\n'), ...person, beforeRenameForTest: swap })
      expect(codeOf(r)).toBe('OUTSIDE_ROOT')
      if (process.platform === 'linux') expect(await left()).toEqual(untouched)
      else expect((await left()).outside).toEqual(untouched.outside)
    })
  })

  it('refuses a target that is a link, and touches neither the link nor what it names', async () => {
    const { root } = await seed()
    await fs.symlink(path.join(root, 'a.txt'), path.join(root, 'alias.txt'))
    const r = await writeFile(root, 'alias.txt', 'x', { expect: sha('old\n'), ...person })
    expect(codeOf(r)).toBe('LINK_TARGET')
    expect((await fs.lstat(path.join(root, 'alias.txt'))).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('old\n')
  })

  it('makes no folder, and refuses a parent that leads out of the root', async () => {
    const { root, outside } = await seed()
    expect(codeOf(await writeFile(root, 'new/b.txt', 'b', { create: true, ...person }))).toBe('FOLDER_NOT_FOUND')
    await expect(fs.stat(path.join(root, 'new'))).rejects.toThrow()
    await fs.symlink(outside, path.join(root, 'away'), 'junction')
    expect(codeOf(await writeFile(root, 'away/b.txt', 'b', { create: true, ...person }))).toBe('OUTSIDE_ROOT')
    expect(await fs.readdir(outside)).toEqual([])
  })

  it('refuses a credential file to an agent and writes it for a person', async () => {
    const { root } = await seed()
    expect(codeOf(await writeFile(root, '.env', 'T=1', { create: true, ...agent }))).toBe('CREDENTIAL_FILE')
    expect(ok(await writeFile(root, '.env', 'T=1', { create: true, ...person })).size).toBe(3)
  })

  it.skipIf(process.platform === 'win32')('keeps the mode the file had', async () => {
    const { root, file, rev } = await seed()
    await fs.chmod(file, 0o755)
    ok(await writeFile(root, 'a.txt', 'new\n', { expect: rev, ...person }))
    expect((await fs.stat(file)).mode & 0o777).toBe(0o755)
  })

  // Review Focus 2: a file read truncated cannot be written back, or its tail would be lost
  it('refuses to write over a file larger than a read can return whole', async () => {
    const { root } = await mk()
    const whole = Buffer.alloc(2 * FILE_MAX_BYTES, 'a')
    await fs.writeFile(path.join(root, 'big.txt'), whole)
    const read = ok(await readFile(root, 'big.txt', person))
    expect(read.truncated).toBe(true)
    const r = await writeFile(root, 'big.txt', read.content ?? '', { expect: read.revision, ...person })
    expect(codeOf(r)).toBe('FILE_TOO_LARGE')
    expect((await fs.stat(path.join(root, 'big.txt'))).size).toBe(whole.length)
  })

  // Review Focus 4: a BOM and CRLF line ends survive a read and a write of the same text
  it('writes back the bytes it read, BOM and CRLF included', async () => {
    const original = Buffer.from('﻿a\r\nb\r\n', 'utf8')
    const { root, file, rev } = await seed(original)
    const read = ok(await readFile(root, 'a.txt', person))
    expect(read.revision).toBe(rev)
    const r = ok(await writeFile(root, 'a.txt', read.content ?? '', { expect: read.revision, ...person }))
    expect(r.revision).toBe(rev)
    expect((await fs.readFile(file)).equals(original)).toBe(true)
  })

  it('writes an empty file', async () => {
    const { root, file, rev } = await seed()
    expect(ok(await writeFile(root, 'a.txt', '', { expect: rev, ...person }))).toEqual({ revision: sha(''), size: 0 })
    expect(await fs.readFile(file, 'utf8')).toBe('')
  })
})

describe('searchFiles', () => {
  it('finds the lines that hold the query, with root-relative paths, and never reads a credential file', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'src'))
    await fs.mkdir(path.join(root, 'docs'))
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'const needle = 1\n')
    await fs.writeFile(path.join(root, 'docs', 'b.md'), 'a needle here\n')
    await fs.writeFile(path.join(root, '.env'), 'NEEDLE=1\nneedle\n')
    const r = ok(await searchFiles(root, 'needle', { index: createFileIndex() }))
    expect(r.matches.map((m) => m.path).sort()).toEqual(['docs/b.md', 'src/a.ts'])
    expect(r.matches.find((m) => m.path === 'src/a.ts')).toMatchObject({ line: 1 })
    expect(r.truncated).toBe(false)
  })

  it('searches only under --path when it is given', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'needle\n')
    await fs.writeFile(path.join(root, 'top.ts'), 'needle\n')
    const r = ok(await searchFiles(root, 'needle', { dir: 'src', index: createFileIndex() }))
    expect(r.matches.map((m) => m.path)).toEqual(['src/a.ts'])
  })

  it('reads nothing through a link or a junction out of the root', async () => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(outside, 'secret.txt'), 'needle\n')
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'notes.txt'))
    await fs.symlink(outside, path.join(root, 'away'), 'junction')
    await fs.writeFile(path.join(root, 'own.txt'), 'needle\n')
    const r = ok(await searchFiles(root, 'needle', { index: createFileIndex() }))
    expect(r.matches.map((m) => m.path)).toEqual(['own.txt'])
  })

  it('refuses a query longer than the search takes', async () => {
    const { root } = await mk()
    expect(codeOf(await searchFiles(root, 'x'.repeat(257), { index: createFileIndex() }))).toBe('QUERY_REFUSED')
  })
})

// Final review C1, I1: a disk can open one file under several names (another case on a case-insensitive disk, which
// Windows, macOS and a Windows drive mounted in WSL all are; a Windows 8.3 short name). The rules for .git and
// credential files are made on the name the folder lists, so every other name is refused before anything is opened
describe('a name the folder does not list', () => {
  it('reads, lists and writes nothing under another case of a name', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'README.md'), 'hello\n')
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'a\n')
    expect(codeOf(await readFile(root, 'readme.md', person))).toBe('FILE_NOT_FOUND')
    expect(codeOf(await readFile(root, 'SRC/a.ts', person))).toBe('FILE_NOT_FOUND')
    expect(codeOf(await listFiles(root, 'SRC', person))).toBe('FILE_NOT_FOUND')
    const w = await writeFile(root, 'readme.md', 'x\n', { expect: sha('hello\n'), ...person })
    expect(codeOf(w)).toBe('FILE_NOT_FOUND')
    expect(codeOf(await writeFile(root, 'SRC/b.ts', 'x\n', { create: true, ...person }))).toBe('FOLDER_NOT_FOUND')
    // The file keeps its name and its bytes
    expect(await fs.readdir(root)).toContain('README.md')
    expect(await fs.readFile(path.join(root, 'README.md'), 'utf8')).toBe('hello\n')
  })

  it.skipIf(process.platform === 'linux')('refuses to create a file that exists under another case', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'README.md'), 'hello\n')
    expect(codeOf(await writeFile(root, 'readme.md', 'x\n', { create: true, ...person }))).toBe('FILE_EXISTS')
    expect(await fs.readdir(root)).toEqual(['README.md'])
  })

  it('refuses a folder named .GIT on every platform, through a link too', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, '.GIT'))
    await fs.writeFile(path.join(root, '.GIT', 'config'), 'url = https://user:token@example.com\n')
    await fs.symlink(path.join(root, '.GIT'), path.join(root, 'cfg'), 'junction')
    expect(codeOf(await readFile(root, '.GIT/config', person))).toBe('PATH_REFUSED')
    expect(codeOf(await readFile(root, 'cfg/config', person))).toBe('PATH_REFUSED')
    expect(codeOf(await listFiles(root, 'cfg', person))).toBe('PATH_REFUSED')
    expect(ok(await listFiles(root, '', person)).entries.map((e) => e.name)).toEqual(['cfg'])
  })

  it.runIf(process.platform === 'win32')('refuses a Windows short name for .git and for a credential file, and leaks no revision', async (ctx) => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, '.git'))
    await fs.writeFile(path.join(root, '.git', 'config'), 'url = https://user:token@example.com\n')
    await fs.writeFile(path.join(root, '.env'), 'TOKEN=secret\n')
    // 8.3 names exist only where the volume makes them
    if (!(await fs.stat(path.join(root, 'GIT~1')).then(() => true, () => false))) return ctx.skip()
    expect(codeOf(await readFile(root, 'GIT~1/config', person))).toBe('FILE_NOT_FOUND')
    expect(codeOf(await listFiles(root, 'GIT~1', person))).toBe('FILE_NOT_FOUND')
    expect(codeOf(await readFile(root, 'ENV~1', agent))).toBe('FILE_NOT_FOUND')
    const w = await writeFile(root, 'ENV~1', 'pwned\n', { expect: 'abc', ...agent })
    expect(codeOf(w)).toBe('FILE_NOT_FOUND')
    expect('refused' in w && w.refused.current).toBeFalsy()
    expect(codeOf(await writeFile(root, 'ENV~1', 'pwned\n', { create: true, ...agent }))).toBe('FILE_EXISTS')
    expect(await fs.readFile(path.join(root, '.env'), 'utf8')).toBe('TOKEN=secret\n')
  })
})

// Final review M2, M6: credential files are named by where they really are, the project's own folder included
describe('credential files by their real place', () => {
  it('hides what a link to .ssh holds from an agent', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, '.ssh'))
    await fs.writeFile(path.join(root, '.ssh', 'config'), 'Host x\n')
    await fs.symlink(path.join(root, '.ssh'), path.join(root, 'keys'), 'junction')
    expect(ok(await listFiles(root, 'keys', agent)).entries).toEqual([])
    expect(ok(await listFiles(root, 'keys', person)).entries.map((e) => e.name)).toEqual(['config'])
    expect(codeOf(await readFile(root, 'keys/config', agent))).toBe('CREDENTIAL_FILE')
  })

  it('closes a project registered at .aws itself to an agent: list, read, write and search', async () => {
    const { root } = await mk()
    const aws = path.join(root, '.aws')
    await fs.mkdir(aws)
    await fs.writeFile(path.join(aws, 'config'), 'needle = 1\n')
    expect(ok(await listFiles(aws, '', agent)).entries).toEqual([])
    expect(codeOf(await readFile(aws, 'config', agent))).toBe('CREDENTIAL_FILE')
    expect(codeOf(await writeFile(aws, 'config', 'x', { expect: sha('needle = 1\n'), ...agent }))).toBe('CREDENTIAL_FILE')
    expect(ok(await searchFiles(aws, 'needle', { index: createFileIndex() })).matches).toEqual([])
    expect(ok(await readFile(aws, 'config', person)).content).toBe('needle = 1\n')
  })
})

// Final review I3: a disk error answers a coded refusal naming the path as sent, never the resolved one its message holds
describe('disk errors', () => {
  it('maps each disk error to a refusal that carries no path, and leaves any other error thrown', () => {
    const errno = (code: string): Error => Object.assign(new Error(`${code}: denied, open '/home/u/proj/a.txt'`), { code })
    const cases: Array<[unknown, string]> = [
      [errno('EACCES'), 'FILE_ACCESS_DENIED'],
      [errno('EPERM'), 'FILE_ACCESS_DENIED'],
      [errno('EBUSY'), 'FILE_BUSY'],
      [errno('ENOENT'), 'FILE_NOT_FOUND'],
      [errno('ENOTDIR'), 'FILE_NOT_FOUND'],
      [errno('EIO'), 'FILE_FAILED'],
      [new Error(`${OUTSIDE_ROOT}: /home/u/proj/a.txt`), 'OUTSIDE_ROOT'],
      [new Error(`${TMP_TAKEN}: /home/u/proj/a.txt.1.cmtmp`), 'FILE_BUSY']
    ]
    for (const [e, code] of cases) {
      const r = fileErrorRefusal('a.txt', e)
      expect(r?.refused.code, String(e)).toBe(code)
      expect(r?.refused.message).toContain('"a.txt"')
      expect(r?.refused.message).not.toContain('/home/u')
    }
    expect(fileErrorRefusal('a.txt', new TypeError('x is not a function'))).toBeNull()
  })

  // Remote short resources design §5.6: a full disk, or a quota that is used up, is its own refusal
  it('names a full disk as DISK_FULL, with the path as sent and the error’s code', () => {
    for (const code of ['ENOSPC', 'EDQUOT']) {
      const r = fileErrorRefusal('src/a.txt', Object.assign(new Error(`${code}: no space left on device, write '/home/u/proj/src/a.txt'`), { code }))
      expect(r?.refused).toEqual({ status: 409, code: 'DISK_FULL', message: `"src/a.txt" could not be written: the disk is full (${code})` })
    }
  })

  it('a save the full disk refuses leaves the file as it was, and no temporary file', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'old words')
    const real = fs.writeFile.bind(fs)
    // What a full disk does: the temporary file is made, part of it lands, and the write ends ENOSPC
    const spy = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (p, _data, o) => {
      await real(p, 'new w', o)
      throw Object.assign(new Error(`ENOSPC: no space left on device, write '${String(p)}'`), { code: 'ENOSPC' })
    })
    try {
      const r = await writeFile(root, 'a.txt', 'new words', { expect: sha('old words'), ...person })
      expect(codeOf(r)).toBe('DISK_FULL')
      expect((r as Refused).refused.message).toBe('"a.txt" could not be written: the disk is full (ENOSPC)')
    } finally {
      spy.mockRestore()
    }
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('old words')
    expect(await fs.readdir(root)).toEqual(['a.txt'])
  })

  it.runIf(process.platform === 'win32')('answers a write onto a read-only file with FILE_ACCESS_DENIED', async () => {
    const { root } = await mk()
    const f = path.join(root, 'locked.txt')
    await fs.writeFile(f, 'a\n')
    await fs.chmod(f, 0o444)
    try {
      const r = await writeFile(root, 'locked.txt', 'b\n', { expect: sha('a\n'), ...person })
      expect(codeOf(r)).toBe('FILE_ACCESS_DENIED')
      expect(JSON.stringify(r)).not.toContain(root.replace(/\\/g, '\\\\'))
    } finally {
      await fs.chmod(f, 0o666)
    }
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('answers a folder this user cannot read with FILE_ACCESS_DENIED', async () => {
    const { root } = await mk()
    const d = path.join(root, 'pgdata')
    await fs.mkdir(d)
    await fs.chmod(d, 0)
    try {
      const r = await listFiles(root, 'pgdata', person)
      expect(codeOf(r)).toBe('FILE_ACCESS_DENIED')
      expect(JSON.stringify(r)).not.toContain(root)
    } finally {
      await fs.chmod(d, 0o755)
    }
  })
})

// Final review M1: the file opened is the one realpath named, never a link put there since
describe('openChecked', () => {
  it('opens nothing through a link', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a\n')
    await fs.symlink(path.join(root, 'a.txt'), path.join(root, 'l.txt'))
    expect(await openChecked(path.join(root, 'l.txt'))).toBeNull()
    const opened = await openChecked(path.join(root, 'a.txt'))
    expect(opened).not.toBeNull()
    await opened?.handle.close()
  })
})

// Final review m7, m8: a picture costs the Host what it weighs, not the 5 MB cap, and only a regular file is read
describe('readImage', () => {
  it('a small picture is read without setting the 5 MB cap aside in memory', async () => {
    const { root } = await mk()
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    await fs.writeFile(path.join(root, 'a.png'), bytes)
    const alloc = vi.spyOn(Buffer, 'alloc')
    try {
      const r = ok(await readImage(root, 'a.png', person))
      expect(r).toEqual({ mime: 'image/png', size: 4, base64: bytes.toString('base64') })
      expect(Math.max(0, ...alloc.mock.calls.map((c) => Number(c[0])))).toBeLessThanOrEqual(64 * 1024)
    } finally {
      alloc.mockRestore()
    }
  })
  it('a picture several reads long comes back whole', async () => {
    const { root } = await mk()
    const bytes = Buffer.alloc(200 * 1024 + 7, 7)
    await fs.writeFile(path.join(root, 'b.png'), bytes)
    const r = ok(await readImage(root, 'b.png', person))
    expect(r.size).toBe(bytes.length)
    expect(Buffer.from(r.base64, 'base64').equals(bytes)).toBe(true)
  })
  it.skipIf(process.platform === 'win32')('a pipe named like a picture is not read', async () => {
    const { root } = await mk()
    execFileSync('mkfifo', [path.join(root, 'p.png')])
    expect(codeOf(await readImage(root, 'p.png', person))).toBe('NOT_A_FILE')
  })
})

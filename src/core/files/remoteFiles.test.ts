// The remote file commands' file service (remote files design): every call checks the path on the real disk, against
// the real path of the project, and a write lands only on the revision the caller read.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { FILE_MAX_BYTES, LIST_MAX_ENTRIES, listFiles, readFile, searchFiles, writeFile, type Refused } from './remoteFiles'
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

  it('sends no text for bytes that are not UTF-8, so a lossy decode cannot be written back', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'old.txt'), Buffer.from([0x41, 0xc3, 0x28]))
    const r = ok(await readFile(root, 'old.txt', person))
    expect(r).toMatchObject({ utf8: false, binary: false })
    expect(r.content).toBeUndefined()
    expect(r.revision).toBe(sha(Buffer.from([0x41, 0xc3, 0x28])))
  })

  it('cuts text over 1 MiB on a whole character and gives the whole file its revision', async () => {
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
    expect(r.revision).toBe(sha(whole))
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

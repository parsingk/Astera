// The file service's changes inside a project (server file operations design): make a folder, rename, delete with a
// snapshot first, list what was deleted and restore it, by the same real-path rules every `files` call follows.
import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalHistoryStore } from '../localHistory/store'
import { listHistory, makeFolder, removeEntry, renameEntry, restoreEntry } from './remoteFileOps'
import type { HeldSeams } from './heldParent'
import type { Refused } from './remoteFiles'

let bases: string[] = []
afterEach(async () => {
  for (const b of bases) await fs.rm(b, { recursive: true, force: true })
  bases = []
})

const mk = async (o: { maxEntries?: number } = {}): Promise<{ root: string; outside: string; history: LocalHistoryStore; base: string }> => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-fileops-'))
  bases.push(base)
  const root = path.join(base, 'root')
  const outside = path.join(base, 'outside')
  await fs.mkdir(root)
  await fs.mkdir(outside)
  const history = new LocalHistoryStore(path.join(base, 'history'), process.platform, o)
  await history.load()
  return { root, outside, history, base }
}

const exists = (p: string): Promise<boolean> => fs.lstat(p).then(() => true, () => false)
const codeOf = (r: object): string | null => ('refused' in r ? (r as Refused).refused.code : null)
const ok = <T extends object>(r: T): Exclude<T, Refused> => {
  if ('refused' in r) throw new Error(`refused: ${JSON.stringify((r as Refused).refused)}`)
  return r as Exclude<T, Refused>
}
const person = { credentials: true, folders: true }
const agent = { credentials: false, folders: false }

describe('makeFolder', () => {
  it('makes a folder, refuses one that exists (FILE_EXISTS), a missing parent (FOLDER_NOT_FOUND) and .git/x (PATH_REFUSED)', async () => {
    const { root } = await mk()
    expect(ok(await makeFolder(root, 'src', person))).toEqual({})
    expect((await fs.stat(path.join(root, 'src'))).isDirectory()).toBe(true)
    expect(codeOf(await makeFolder(root, 'src', person))).toBe('FILE_EXISTS')
    expect(codeOf(await makeFolder(root, 'a/b', person))).toBe('FOLDER_NOT_FOUND')
    expect(codeOf(await makeFolder(root, '.git/x', person))).toBe('PATH_REFUSED')
  })
})

describe('renameEntry', () => {
  it('renames a file and a folder, refuses an existing destination (FILE_EXISTS) and the root (PATH_REFUSED)', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    await fs.writeFile(path.join(root, 'b.txt'), 'b')
    await fs.mkdir(path.join(root, 'dir'))
    expect(ok(await renameEntry(root, 'a.txt', 'c.txt', person))).toEqual({})
    expect(await fs.readFile(path.join(root, 'c.txt'), 'utf8')).toBe('a')
    expect(ok(await renameEntry(root, 'dir', 'dir2', person))).toEqual({})
    expect(await exists(path.join(root, 'dir2'))).toBe(true)
    expect(codeOf(await renameEntry(root, 'c.txt', 'b.txt', person))).toBe('FILE_EXISTS')
    expect(await fs.readFile(path.join(root, 'b.txt'), 'utf8')).toBe('b')
    expect(codeOf(await renameEntry(root, '', 'x', person))).toBe('PATH_REFUSED')
    expect(codeOf(await renameEntry(root, 'missing.txt', 'x.txt', person))).toBe('FILE_NOT_FOUND')
  })

  it('renames a.txt to A.txt', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    expect(ok(await renameEntry(root, 'a.txt', 'A.txt', person))).toEqual({})
    expect(await fs.readdir(root)).toEqual(['A.txt'])
  })

  it('moves a file into another folder of the project with to', async () => {
    const { root } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    await fs.mkdir(path.join(root, 'sub'))
    expect(ok(await renameEntry(root, 'a.txt', 'sub/a.txt', person))).toEqual({})
    expect(await fs.readFile(path.join(root, 'sub', 'a.txt'), 'utf8')).toBe('a')
    expect(codeOf(await renameEntry(root, 'sub', 'sub/inner', person))).toBe('PATH_REFUSED')
  })

  it('renames a link as a link and leaves its target alone', async () => {
    const { root, outside } = await mk()
    await fs.writeFile(path.join(outside, 'keep.txt'), 'k')
    await fs.symlink(outside, path.join(root, 'out'), 'junction')
    expect(ok(await renameEntry(root, 'out', 'out2', person))).toEqual({})
    expect((await fs.lstat(path.join(root, 'out2'))).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('k')
  })

  it('refuses a folder to an agent and a credential file on either side', async () => {
    const { root } = await mk()
    await fs.mkdir(path.join(root, 'dir'))
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    expect(codeOf(await renameEntry(root, 'dir', 'dir2', agent))).toBe('FOLDER_REFUSED')
    expect(codeOf(await renameEntry(root, 'a.txt', '.env', agent))).toBe('CREDENTIAL_FILE')
    expect(ok(await renameEntry(root, 'a.txt', 'b.txt', agent))).toEqual({})
  })
})

describe('removeEntry and restoreEntry', () => {
  it('removes a file and restores it from history', async () => {
    const { root, history } = await mk()
    await fs.writeFile(path.join(root, 'a.txt'), 'hello')
    const r = ok(await removeEntry(root, 'a.txt', { ...person, history }))
    expect('id' in r.history).toBe(true)
    expect(await exists(path.join(root, 'a.txt'))).toBe(false)
    const id = (r.history as { id: string }).id
    expect(ok(await restoreEntry(root, id, { ...person, history }))).toEqual({ path: 'a.txt' })
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('hello')
  })

  it('removes a link to an outside folder, never the folder', async () => {
    const { root, outside, history } = await mk()
    await fs.writeFile(path.join(outside, 'keep.txt'), 'k')
    await fs.symlink(outside, path.join(root, 'out'), 'junction')
    ok(await removeEntry(root, 'out', { ...person, history }))
    expect(await exists(path.join(root, 'out'))).toBe(false)
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('k')
  })

  it('removes a folder with what it holds, and answers skipped too-large past the cap', async () => {
    const { root, history } = await mk({ maxEntries: 3 })
    await fs.mkdir(path.join(root, 'many'))
    for (const n of ['1', '2', '3', '4']) await fs.writeFile(path.join(root, 'many', n), n)
    expect(ok(await removeEntry(root, 'many', { ...person, history }))).toEqual({ history: { skipped: 'too-large' } })
    expect(await exists(path.join(root, 'many'))).toBe(false)
    expect(codeOf(await removeEntry(root, '', { ...person, history }))).toBe('PATH_REFUSED')
  })

  it('refuses a folder to an agent (FOLDER_REFUSED) and a credential file to an agent (CREDENTIAL_FILE)', async () => {
    const { root, history } = await mk()
    await fs.mkdir(path.join(root, 'dir'))
    await fs.writeFile(path.join(root, '.env'), 'X=1')
    expect(codeOf(await removeEntry(root, 'dir', { ...agent, history }))).toBe('FOLDER_REFUSED')
    expect(codeOf(await removeEntry(root, '.env', { ...agent, history }))).toBe('CREDENTIAL_FILE')
    expect(await exists(path.join(root, 'dir'))).toBe(true)
    expect(await exists(path.join(root, '.env'))).toBe(true)
  })

  it('lists history for this project only, newest first, hiding credential files from an agent', async () => {
    const { root, history, base } = await mk()
    const other = path.join(base, 'other')
    await fs.mkdir(other)
    await fs.writeFile(path.join(other, 'o.txt'), 'o')
    await fs.writeFile(path.join(root, 'first.txt'), '1')
    await fs.writeFile(path.join(root, '.env'), 'X=1')
    ok(await removeEntry(other, 'o.txt', { ...person, history }))
    ok(await removeEntry(root, 'first.txt', { ...person, history }))
    await new Promise((r) => setTimeout(r, 5))
    ok(await removeEntry(root, '.env', { ...person, history }))
    expect(ok(await listHistory(root, { credentials: true, history })).entries.map((e) => e.path)).toEqual(['.env', 'first.txt'])
    expect(ok(await listHistory(root, { credentials: false, history })).entries.map((e) => e.path)).toEqual(['first.txt'])
  })

  it('restores under a unique name when the place is taken, and re-creates a missing parent', async () => {
    const { root, history } = await mk()
    await fs.mkdir(path.join(root, 'sub'))
    await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'old')
    const id = (ok(await removeEntry(root, 'sub/a.txt', { ...person, history })).history as { id: string }).id
    await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'new')
    const again = ok(await restoreEntry(root, id, { ...person, history }))
    expect(again.path).not.toBe('sub/a.txt')
    expect(again.path.startsWith('sub/')).toBe(true)
    expect(await fs.readFile(path.join(root, ...again.path.split('/')), 'utf8')).toBe('old')
    await fs.rm(path.join(root, 'sub'), { recursive: true })
    expect(ok(await restoreEntry(root, id, { ...person, history }))).toEqual({ path: 'sub/a.txt' })
    expect(codeOf(await restoreEntry(root, 'nope', { ...person, history }))).toBe('HISTORY_NOT_FOUND')
  })

  it('restores in a project registered through a link', async () => {
    const { root, history, base } = await mk()
    const linked = path.join(base, 'linked')
    await fs.symlink(root, linked, 'junction')
    await fs.writeFile(path.join(root, 'a.txt'), 'a')
    const id = (ok(await removeEntry(linked, 'a.txt', { ...person, history })).history as { id: string }).id
    expect(ok(await listHistory(linked, { credentials: true, history })).entries.map((e) => e.path)).toEqual(['a.txt'])
    expect(ok(await restoreEntry(linked, id, { ...person, history }))).toEqual({ path: 'a.txt' })
  })

  it('stops a removal whose parent became a link out of the root meanwhile', async () => {
    const { root, outside, history } = await mk()
    await fs.mkdir(path.join(root, 'sub'))
    await fs.writeFile(path.join(root, 'sub', 'a.txt'), 'in')
    await fs.writeFile(path.join(outside, 'a.txt'), 'out')
    const r = await removeEntry(root, 'sub/a.txt', {
      ...person,
      history,
      beforeRemoveForTest: async () => {
        await fs.rename(path.join(root, 'sub'), path.join(root, 'sub-moved'))
        await fs.symlink(outside, path.join(root, 'sub'), 'junction')
      }
    })
    expect(codeOf(r)).toBe('OUTSIDE_ROOT')
    expect(await fs.readFile(path.join(outside, 'a.txt'), 'utf8')).toBe('out')
  })
})

// Remote verification design F2: every command judges the parent of what it changes and then acts on a name in it
describe('a parent swapped for a link out of the project', () => {
  const seed = async () => {
    const m = await mk()
    const sub = path.join(m.root, 'sub')
    await fs.mkdir(sub)
    await fs.writeFile(path.join(sub, 'a.txt'), 'in')
    await fs.writeFile(path.join(m.root, 'top.txt'), 'top')
    await fs.writeFile(path.join(m.outside, 'a.txt'), 'out')
    const swap = async (): Promise<void> => {
      await fs.rename(sub, path.join(m.root, 'moved'))
      await fs.symlink(m.outside, sub, 'junction')
    }
    return { ...m, sub, swap }
  }
  type Seeded = Awaited<ReturnType<typeof seed>>
  /** Each command, what it needs first, and what the folder that was looked at holds once it was done there. */
  const commands: Array<{ name: string; first?: (m: Seeded) => Promise<string>; run: (m: Seeded, held: HeldSeams, id: string) => Promise<object>; left: string[] }> = [
    { name: 'mkdir', run: (m, heldForTest) => makeFolder(m.root, 'sub/new', { ...person, heldForTest }), left: ['a.txt', 'new'] },
    { name: 'rename out of it', run: (m, heldForTest) => renameEntry(m.root, 'sub/a.txt', 'b.txt', { ...person, heldForTest }), left: [] },
    { name: 'rename into it', run: (m, heldForTest) => renameEntry(m.root, 'top.txt', 'sub/b.txt', { ...person, heldForTest }), left: ['a.txt', 'b.txt'] },
    { name: 'rm', run: (m, heldForTest) => removeEntry(m.root, 'sub/a.txt', { ...person, history: m.history, heldForTest }), left: [] },
    {
      name: 'restore',
      first: async (m) => (ok(await removeEntry(m.root, 'sub/a.txt', { ...person, history: m.history })).history as { id: string }).id,
      run: (m, heldForTest, id) => restoreEntry(m.root, id, { ...person, history: m.history, heldForTest }),
      left: ['a.txt']
    }
  ]

  for (const c of commands) {
    it(`before the last look: ${c.name} is refused and writes nothing anywhere`, async () => {
      const m = await seed()
      const id = (await c.first?.(m)) ?? ''
      const had = await fs.readdir(m.sub)
      expect(codeOf(await c.run(m, { beforeLookForTest: m.swap }, id))).toBe('OUTSIDE_ROOT')
      expect(await fs.readdir(m.outside)).toEqual(['a.txt'])
      expect(await fs.readFile(path.join(m.outside, 'a.txt'), 'utf8')).toBe('out')
      expect(await fs.readdir(path.join(m.root, 'moved'))).toEqual(had)
      expect(await fs.readFile(path.join(m.root, 'top.txt'), 'utf8')).toBe('top')
    })

    it.runIf(process.platform === 'linux')(`after the last look: ${c.name} is done in the folder that was looked at`, async () => {
      const m = await seed()
      const id = (await c.first?.(m)) ?? ''
      ok((await c.run(m, { afterLookForTest: m.swap }, id)) as Refused)
      expect(await fs.readdir(m.outside)).toEqual(['a.txt'])
      expect(await fs.readFile(path.join(m.outside, 'a.txt'), 'utf8')).toBe('out')
      expect((await fs.readdir(path.join(m.root, 'moved'))).sort()).toEqual(c.left)
    })
  }

  it('a folder on the way to a restored file is made in the project or not at all', async () => {
    const m = await seed()
    await fs.mkdir(path.join(m.sub, 'deep', 'er'), { recursive: true })
    await fs.writeFile(path.join(m.sub, 'deep', 'er', 'x.txt'), 'x')
    const id = (ok(await removeEntry(m.root, 'sub/deep/er/x.txt', { ...person, history: m.history })).history as { id: string }).id
    await fs.rm(path.join(m.sub, 'deep'), { recursive: true })
    expect(codeOf(await restoreEntry(m.root, id, { ...person, history: m.history, heldForTest: { beforeLookForTest: m.swap } }))).toBe('OUTSIDE_ROOT')
    expect(await fs.readdir(m.outside)).toEqual(['a.txt'])
  })
})

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RegistryUnreadable, pluginsRoot, readRegistry, writeRegistry, type PluginRecord } from './registry'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-registry-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const record = (over: Partial<PluginRecord> = {}): PluginRecord => ({
  id: '@acme/astera-jira',
  version: '1.0.0',
  folder: '@acme+astera-jira',
  enabled: true,
  granted: ['jobs.read'],
  installedAt: 1_000,
  source: { kind: 'folder', path: path.join(dir, 'src') },
  ...over
})

describe('the plugin registry', () => {
  it('lives in <profile>/plugins', () => {
    expect(pluginsRoot(dir)).toBe(path.join(dir, 'plugins'))
  })

  it('reads as empty before anything was installed', async () => {
    expect(await readRegistry(pluginsRoot(dir))).toEqual([])
  })

  it('reads back what it wrote, as JSON with a version', async () => {
    const root = pluginsRoot(dir)
    await writeRegistry(root, [record(), record({ id: 'astera-webhook', folder: 'astera-webhook', enabled: false, granted: [] })])
    expect(await readRegistry(root)).toEqual([record(), record({ id: 'astera-webhook', folder: 'astera-webhook', enabled: false, granted: [] })])
    const text = await fs.readFile(path.join(root, 'plugins.json'), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ version: 1, plugins: [{ id: '@acme/astera-jira' }, { id: 'astera-webhook' }] })
    // Nothing is left beside it from the write.
    expect(await fs.readdir(root)).toEqual(['plugins.json'])
  })

  it('waits out a scanner that holds plugins.json for longer than a moment', async () => {
    const root = pluginsRoot(dir)
    let refusals = 8
    await writeRegistry(root, [record()], {
      waitsMs: Array<number>(10).fill(0),
      rename: async (from, to) => {
        if (refusals > 0) {
          refusals -= 1
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        }
        await fs.rename(from, to)
      }
    })
    expect(await readRegistry(root)).toEqual([record()])
    expect(refusals).toBe(0)
  })

  // Found by PE-J's CI on Windows: the file being replaced (written beside, then renamed over) refuses a read for a moment,
  // and a catalog check took that refusal for no plugin installed and checked nothing
  it('waits out a moment the system refuses the read, as a move does', async () => {
    const root = pluginsRoot(dir)
    await writeRegistry(root, [record()])
    let tries = 0
    const readFile = async (file: string): Promise<string> => {
      tries++
      if (tries < 3) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
      return fs.readFile(file, 'utf8')
    }
    expect(await readRegistry(root, { readFile, waitsMs: [1, 1, 1] })).toEqual([record()])
    expect(tries).toBe(3)
    const refusing = async (): Promise<string> => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    }
    await expect(readRegistry(root, { readFile: refusing, waitsMs: [1, 1] })).rejects.toThrow(/operation not permitted/)
  })

  it('refuses a file that is not JSON, naming the file and how to repair it', async () => {
    const root = pluginsRoot(dir)
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(path.join(root, 'plugins.json'), '{ broken')
    const read = readRegistry(root)
    await expect(read).rejects.toBeInstanceOf(RegistryUnreadable)
    await expect(readRegistry(root)).rejects.toThrow(path.join(root, 'plugins.json'))
    await expect(readRegistry(root)).rejects.toThrow(/fix it or delete it/)
  })

  it('refuses a record of the wrong shape and a file of another version', async () => {
    const root = pluginsRoot(dir)
    await fs.mkdir(root, { recursive: true })
    const bad: unknown[] = [
      { version: 1, plugins: [{ ...record(), enabled: 'yes' }] },
      { version: 1, plugins: [{ ...record(), granted: 'jobs.read' }] },
      { version: 1, plugins: [{ ...record(), source: { kind: 'npm' } }] },
      { version: 1, plugins: [{ ...record(), folder: '../out' }] },
      { version: 1, plugins: {} },
      { version: 2, plugins: [] },
      []
    ]
    for (const b of bad) {
      await fs.writeFile(path.join(root, 'plugins.json'), JSON.stringify(b))
      await expect(readRegistry(root), JSON.stringify(b)).rejects.toBeInstanceOf(RegistryUnreadable)
    }
  })
})

// PE-B part 1: the origins a plugin may reach live in its record
describe('a record with network grants', () => {
  it('reads a record with origins', async () => {
    const origins = [
      { origin: 'https://api.example.com', access: 'send' as const, private: false, at: 5, by: 'install' as const },
      { origin: 'http://localhost:3000', access: 'read' as const, private: true, at: 6, by: 'prompt' as const }
    ]
    await writeRegistry(dir, [record({ origins })])
    expect((await readRegistry(dir))[0].origins).toEqual(origins)
  })
  it('drops a grant whose origin is not canonical', async () => {
    await fs.mkdir(dir, { recursive: true })
    const bad = { ...record(), origins: [{ origin: 'https://API.example.com/x', access: 'read', private: false, at: 1, by: 'prompt' }] }
    await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [bad] }))
    expect((await readRegistry(dir))[0].origins).toBeUndefined()
  })
  it('drops a grant with an unknown access or source', async () => {
    await fs.mkdir(dir, { recursive: true })
    const bad = { ...record(), origins: [{ origin: 'https://a.com', access: 'write', private: false, at: 1, by: 'prompt' }] }
    await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [bad] }))
    expect((await readRegistry(dir))[0].origins).toBeUndefined()
  })
})

// PE-D part 1: a copy under check, the previous verified copy and the last rollback, and where a catalog install came from
describe('the install transaction fields', () => {
  it('reads and writes activation, previous, rolledBack and a catalog source index and publisher', async () => {
    const r = record({
      source: { kind: 'catalog', id: '@acme/astera-jira', version: '1.1.0', sha256: 'ab', url: 'https://c/x.tgz', index: 'https://c/index.json', publisher: 'acme' },
      activation: { state: 'checking', since: 5, operationId: 'op1' },
      previous: { version: '1.0.0', source: { kind: 'folder', path: path.join(dir, 'old') }, granted: ['jobs.read'], installedAt: 2 },
      rolledBack: { from: '1.2.0', to: '1.1.0', reason: 'boom', at: 4 }
    })
    await writeRegistry(dir, [r])
    expect(await readRegistry(dir)).toEqual([r])
  })

  it('drops a malformed activation, previous or rolledBack and reads the rest of the record', async () => {
    await fs.mkdir(dir, { recursive: true })
    for (const bad of [{ activation: { state: 'x', since: 1, operationId: 'o' } }, { previous: { version: 1 } }, { rolledBack: 'no' }]) {
      await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), ...bad }] }))
      const [got] = await readRegistry(dir)
      expect(got, JSON.stringify(bad)).toEqual(record())
    }
  })

  // PE-D part 2b: the backup a going back took, and the version auto-update skips
  it('reads and writes previous.data and autoUpdateSkip, and drops them malformed', async () => {
    const previous = { version: '1.0.0', source: { kind: 'folder' as const, path: path.join(dir, 'old') }, granted: ['jobs.read' as const], installedAt: 2 }
    const r = record({ previous: { ...previous, data: '1.1.0-5-abcdef' }, autoUpdateSkip: '1.2.0' })
    await writeRegistry(dir, [r])
    expect(await readRegistry(dir)).toEqual([r])
    for (const bad of [{ autoUpdateSkip: 5 }, { autoUpdateSkip: 'soon' }]) {
      await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), ...bad }] }))
      expect((await readRegistry(dir))[0], JSON.stringify(bad)).toEqual(record())
    }
    // Final review M2: a malformed backup name drops that name, never the previous version it rides on
    await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), previous: { ...previous, data: '../x' } }] }))
    expect((await readRegistry(dir))[0]).toEqual(record({ previous }))
  })

  // PE-E part 1: the version a person cancelled the auto-update of
  it('autoUpdateCancelled round-trips and a malformed one drops', async () => {
    const r = record({ autoUpdate: true, autoUpdateCancelled: '1.2.0' })
    await writeRegistry(dir, [r])
    expect(await readRegistry(dir)).toEqual([r])
    for (const bad of [{ autoUpdateCancelled: 5 }, { autoUpdateCancelled: 'soon' }]) {
      await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), ...bad }] }))
      expect((await readRegistry(dir))[0], JSON.stringify(bad)).toEqual(record())
    }
  })

  it('reads and writes autoUpdate and autoUpdated, and drops them malformed', async () => {
    const r = record({ autoUpdate: true, autoUpdated: { from: '1.0.0', to: '1.1.0', at: 3 } })
    await writeRegistry(dir, [r])
    expect(await readRegistry(dir)).toEqual([r])
    for (const bad of [{ autoUpdate: 'yes' }, { autoUpdate: false }, { autoUpdated: { from: '1.0.0' } }]) {
      await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), ...bad }] }))
      expect((await readRegistry(dir))[0], JSON.stringify(bad)).toEqual(record())
    }
  })

  it('reads a record from before this part unchanged', async () => {
    await writeRegistry(dir, [record()])
    expect(await readRegistry(dir)).toEqual([record()])
  })

  // PE-D part 1 final review: a failed check is remembered, and a restored copy's check is a re-check
  it('reads and writes checkFailed and a re-check, and drops them malformed', async () => {
    const r = record({ activation: { state: 'checking', since: 5, operationId: 'op1', recheck: true }, checkFailed: { reason: 'boom', at: 6 } })
    await writeRegistry(dir, [r])
    expect(await readRegistry(dir)).toEqual([r])
    for (const bad of [{ checkFailed: { reason: 1, at: 1 } }, { checkFailed: 'no' }]) {
      await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), ...bad }] }))
      expect((await readRegistry(dir))[0], JSON.stringify(bad)).toEqual(record())
    }
    await fs.writeFile(
      path.join(dir, 'plugins.json'),
      JSON.stringify({ version: 1, plugins: [{ ...record(), activation: { state: 'checking', since: 1, operationId: 'o', recheck: 'yes' } }] })
    )
    expect((await readRegistry(dir))[0]).toEqual(record())
  })
})

describe('a grant the registry cannot read', () => {
  it('is dropped, and the plugin and its other grants are kept', async () => {
    await fs.mkdir(dir, { recursive: true })
    const good = { origin: 'https://a.com', access: 'read', private: false, at: 1, by: 'prompt' }
    const bad = { origin: 'https://API.example.com/x', access: 'read', private: false, at: 1, by: 'prompt' }
    await fs.writeFile(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: [{ ...record(), origins: [bad, good] }] }))
    expect((await readRegistry(dir))[0].origins).toEqual([good])
  })
})

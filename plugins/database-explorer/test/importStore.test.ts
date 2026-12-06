// An import's record under the OS temp folder (schema export and import design, call 4): written as it starts, as each
// statement ends and when it ends, so a plugin that stopped mid import still says how far it got when it starts again.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { createImportStore, RECORD_DAYS } = await import('../lib/importStore.mjs')

const ID = 'abcd1234'
const entries = [
  { text: 'CREATE TABLE a (id INT)', delimiter: ';', kind: 'CREATE TABLE', line: 1 },
  { text: 'CREATE TABLE b (id INT)', delimiter: ';', kind: 'CREATE TABLE', line: 2 }
]
const rec = { jobId: 'j1', fileName: 'a.sql', kind: 'mysql', target: { database: 'shop' }, total: 41, entries }
let base = ''

beforeEach(async () => {
  base = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'dbx-store-')), 'imports')
})
afterEach(async () => {
  await fsp.rm(path.dirname(base), { recursive: true, force: true })
})

describe('the import record', () => {
  it('keeps an import’s record and its progress, and reads a running one left by a stopped plugin as stopped', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    store.markLive(ID, 'j1')
    await store.progress(ID, { done: 12, running: 13 })
    const read = await store.read(ID)
    expect(read?.rec).toMatchObject({ ...rec, at: 1000 })
    expect(read?.state).toEqual({ state: 'running', done: 12, running: 13 })
    const again = createImportStore({ base, fs: fsp, now: () => 2000 })
    expect((await again.read(ID))?.state).toEqual({ state: 'stopped', done: 12, running: 13 })
  })

  it('ends, and is removed', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    store.markLive(ID, 'j1')
    await store.end(ID, { state: 'failed', done: 1, failed: { number: 2, line: 2, text: 'CREATE TABLE b (id INT)', message: 'exists' } })
    store.markIdle(ID, 'j1')
    expect((await store.read(ID))?.state).toEqual({ state: 'failed', done: 1, failed: { number: 2, line: 2, text: 'CREATE TABLE b (id INT)', message: 'exists' } })
    await store.remove(ID)
    expect(await store.read(ID)).toBeNull()
    expect(await fsp.readdir(base)).toEqual([])
  })

  it('sweeps records older than 7 days and keeps newer ones', async () => {
    const day = 86_400_000
    let t = 0
    const store = createImportStore({ base, fs: fsp, now: () => t })
    await store.start(ID, rec)
    t = 5 * day
    await store.start('efgh5678', rec)
    t = (RECORD_DAYS + 1) * day
    await store.sweep()
    expect(await store.read(ID)).toBeNull()
    expect(await store.read('efgh5678')).not.toBeNull()
    expect(RECORD_DAYS).toBe(7)
  })

  it('reads a state file cut short as stopped with nothing known', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    await fsp.writeFile(path.join(base, `${ID}.state.json`), '{"sta')
    expect((await store.read(ID))?.state).toEqual({ state: 'stopped', done: null, running: null })
  })

  it('refuses a name that is not a profile id, and never follows a link', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await expect(store.start('../x', rec)).rejects.toThrow(/profile id/)
    expect(await store.read('../x')).toBeNull()
    await fsp.mkdir(base, { recursive: true })
    const outside = path.join(path.dirname(base), 'outside.json')
    await fsp.writeFile(outside, JSON.stringify({ ...rec, at: 1 }))
    let linked = true
    try {
      await fsp.symlink(outside, path.join(base, `${ID}.json`), 'file')
    } catch {
      linked = false // Windows without the right to make links: nothing to check
    }
    if (linked) {
      expect(await store.read(ID)).toBeNull()
      await store.remove(ID)
      expect(JSON.parse(await fsp.readFile(outside, 'utf8')).at).toBe(1)
    }
  })

  // Final review: the folder has a fixed name in a temporary folder other accounts may write to
  it('refuses a record folder that is a link, and never writes through a link', async () => {
    const elsewhere = path.join(path.dirname(base), 'elsewhere')
    await fsp.mkdir(elsewhere)
    const linked = path.join(path.dirname(base), 'linked')
    let made = true
    try {
      await fsp.symlink(elsewhere, linked, 'dir')
    } catch {
      made = false
    }
    if (made) await expect(createImportStore({ base: path.join(linked, 'imports'), fs: fsp, now: () => 1 }).start(ID, rec)).rejects.toThrow(/folder of its own/)
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    const outside = path.join(path.dirname(base), 'outside.txt')
    await fsp.writeFile(outside, 'keep')
    await fsp.rm(path.join(base, `${ID}.state.json`))
    try {
      await fsp.symlink(outside, path.join(base, `${ID}.state.json`), 'file')
    } catch {
      return
    }
    await store.progress(ID, { done: 1, running: 2 }).catch(() => {})
    expect(await fsp.readFile(outside, 'utf8')).toBe('keep')
  })

  it('writes the record whole, leaving no part file', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    expect((await fsp.readdir(base)).sort()).toEqual([`${ID}.json`, `${ID}.state.json`])
  })

  // Final review: a late end of the previous import unmarked the one started right after it
  it('keeps an import live until its own end, not an earlier one’s', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    await store.start(ID, rec)
    store.markLive(ID, 'j2')
    store.markIdle(ID, 'j1')
    expect((await store.read(ID))?.state.state).toBe('running')
    store.markIdle(ID, 'j2')
    expect((await store.read(ID))?.state.state).toBe('stopped')
  })

  it('reads nothing when there is no record or no folder', async () => {
    const store = createImportStore({ base, fs: fsp, now: () => 1000 })
    expect(await store.read(ID)).toBeNull()
    await store.sweep()
  })
})

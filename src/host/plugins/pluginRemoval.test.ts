// PE-D part 3 (spec §5.3): what a removal keeps and deletes, and which install takes kept data over.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  cursorFile,
  keepPluginDataForDev,
  keptNoteFile,
  keptPluginData,
  panelBindingsFile,
  pluginSecrets,
  pluginStorage,
  readSettings,
  secretsDir,
  settingsFile,
  writePanelBindings,
  writeSettings
} from './pluginData'
import { takeBackup } from './pluginBackups'
import { keptDataList, keptOf, removePluginData, settleKeptData } from './pluginRemoval'
import { pluginsRoot, type PluginRecord } from './registry'

let dir: string
let profile: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-removal-'))
  profile = path.join(dir, 'my profile 프로필')
  await fs.mkdir(profile)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const F = 'acme+jira'
const CATALOG: PluginRecord['source'] = { kind: 'catalog', id: '@acme/jira', version: '1.0.0', sha256: 'ab', url: 'x.tgz', index: 'https://c.example/index.json', publisher: 'acme' }
const FOLDER: PluginRecord['source'] = { kind: 'folder', path: path.join(os.tmpdir(), 'jira-src') }
/** Settings, panel storage, a backup, a setting secret, a panel secret with its binding, and a cursor. */
async function everything(): Promise<void> {
  await writeSettings(profile, F, { a: 1, b: 2 })
  await pluginStorage(profile, F).set('k', 'v')
  await takeBackup(profile, F, '@acme/jira', '0.9.0', 1)
  await pluginSecrets(profile, F).setting.set('token', 'tok')
  await pluginSecrets(profile, F).panel.set('api', 'key')
  await writePanelBindings(profile, F, { api: { origins: ['https://a.example'] } })
  await fs.mkdir(path.dirname(cursorFile(profile, F)), { recursive: true })
  await fs.writeFile(cursorFile(profile, F), '{}')
}

describe('removePluginData', () => {
  it('a removal keeps settings, storage and backups, and deletes secrets, bindings, cursor', async () => {
    await everything()
    const r = await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: false, at: 5 })
    expect(r.kept).toMatchObject({ settings: 2, backups: 1, dir: pluginsRoot(profile) })
    expect(r.kept?.storageBytes).toBeGreaterThan(2)
    expect(r.deletedSecrets).toEqual(['api', 'token'])
    expect(r.left).toBeUndefined()
    expect(existsSync(secretsDir(profile, F))).toBe(false)
    expect(existsSync(panelBindingsFile(profile, F))).toBe(false)
    expect(existsSync(cursorFile(profile, F))).toBe(false)
    expect(await readSettings(profile, F)).toEqual({ a: 1, b: 2 })
    expect(await keptPluginData(profile, F)).toEqual({ id: '@acme/jira', keptAt: 5, by: 'remove', source: CATALOG })
  })

  it('deleteData deletes everything and writes no note', async () => {
    await everything()
    const r = await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: true, at: 5 })
    expect(r.kept).toBeUndefined()
    expect(existsSync(settingsFile(profile, F))).toBe(false)
    expect(existsSync(keptNoteFile(profile, F))).toBe(false)
    expect(existsSync(path.join(pluginsRoot(profile), 'backups', F))).toBe(false)
  })

  it('a plugin that stored nothing keeps nothing and writes no note', async () => {
    const r = await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: false, at: 5 })
    expect(r).toEqual({ deletedSecrets: [] })
    expect(existsSync(keptNoteFile(profile, F))).toBe(false)
  })

  it('a secrets folder that will not go is said, and the note is still written', async () => {
    await everything()
    const r = await removePluginData(profile, F, {
      id: '@acme/jira',
      source: CATALOG,
      deleteData: false,
      at: 5,
      removeFolder: async () => {
        throw new Error('EBUSY: resource busy or locked')
      }
    })
    expect(r.left).toContain(secretsDir(profile, F))
    expect(await keptPluginData(profile, F)).not.toBeNull()
  })
})

describe('settleKeptData', () => {
  it('an install from the same source takes kept data over, from another it is deleted', async () => {
    await everything()
    await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: false, at: 5 })
    expect(await settleKeptData(profile, F, { source: { ...CATALOG, version: '1.1.0', sha256: 'cd' }, dev: false })).toBe('taken-over')
    expect(await readSettings(profile, F)).toEqual({ a: 1, b: 2 })
    expect(existsSync(keptNoteFile(profile, F))).toBe(false)
    await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: false, at: 6 })
    expect(await settleKeptData(profile, F, { source: FOLDER, dev: false })).toBe('deleted')
    expect(existsSync(settingsFile(profile, F))).toBe(false)
    expect(await settleKeptData(profile, F, { source: FOLDER, dev: false })).toBe('none')
  })

  it('a non-dev install over a dev note of the same folder keeps settings and drops the dev secrets', async () => {
    await everything()
    await keepPluginDataForDev(profile, F, { id: '@acme/jira', path: (FOLDER as { path: string }).path, keptAt: 5 })
    expect(await settleKeptData(profile, F, { source: FOLDER, dev: false })).toBe('taken-over')
    expect(await readSettings(profile, F)).toEqual({ a: 1, b: 2 })
    expect(existsSync(secretsDir(profile, F))).toBe(false)
    expect(existsSync(panelBindingsFile(profile, F))).toBe(false)
    // A dev install of the same folder takes the secrets over too
    await pluginSecrets(profile, F).setting.set('token', 'tok')
    await keepPluginDataForDev(profile, F, { id: '@acme/jira', path: (FOLDER as { path: string }).path, keptAt: 6 })
    expect(await settleKeptData(profile, F, { source: FOLDER, dev: true })).toBe('taken-over')
    expect(await pluginSecrets(profile, F).setting.get('token')).toBe('tok')
  })

  it('an old dev note reads as a dev note of its folder, and an unreadable source counts as another source', async () => {
    await fs.mkdir(path.dirname(keptNoteFile(profile, F)), { recursive: true })
    await fs.writeFile(keptNoteFile(profile, F), JSON.stringify({ id: '@acme/jira', path: '/w/jira', keptAt: 3 }))
    expect(await keptPluginData(profile, F)).toEqual({ id: '@acme/jira', keptAt: 3, by: 'dev', path: '/w/jira', source: { kind: 'folder', path: '/w/jira' } })
    await writeSettings(profile, F, { a: 1 })
    await fs.writeFile(keptNoteFile(profile, F), JSON.stringify({ id: '@acme/jira', keptAt: 3, by: 'remove', source: { kind: 'x' } }))
    expect((await keptPluginData(profile, F))?.source).toBeUndefined()
    expect(await settleKeptData(profile, F, { source: CATALOG, dev: false })).toBe('deleted')
    expect(existsSync(settingsFile(profile, F))).toBe(false)
  })
})

describe('keptOf and keptDataList', () => {
  it('keptOf and keptDataList say what is kept', async () => {
    await everything()
    await removePluginData(profile, F, { id: '@acme/jira', source: CATALOG, deleteData: false, at: 5 })
    expect(await keptOf(profile, F, CATALOG)).toEqual({ from: CATALOG, keptAt: 5, used: true })
    expect(await keptOf(profile, F, FOLDER)).toEqual({ from: CATALOG, keptAt: 5, used: false })
    expect(await keptOf(profile, 'other', FOLDER)).toBeNull()
    const list = await keptDataList(profile, new Set())
    expect(list).toEqual([{ id: '@acme/jira', keptAt: 5, from: CATALOG, settings: 2, storageBytes: expect.any(Number), backups: 1 }])
    expect(await keptDataList(profile, new Set([F]))).toEqual([])
  })
})

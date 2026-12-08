import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  PluginCursorUnreadable,
  backupsDir,
  copyPluginData,
  restorePluginData,
  PluginStorageRefused,
  panelBindingsFile,
  pluginStorage,
  readPanelBindings,
  storageFile,
  writePanelBindings,
  PluginSecretRefused,
  PluginSettingsUnreadable,
  cursorFile,
  forgetPluginData,
  pluginCursor,
  pluginSecrets,
  readSettings,
  secretsDir,
  settingsFile,
  writeSettings
} from './pluginData'

let dir: string
let profile: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-data-'))
  // Spec §48: a space and Hangul in the profile's path.
  profile = path.join(dir, 'my profile 프로필')
  await fs.mkdir(profile)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('a plugin settings file', () => {
  it('lives in <profile>/plugins/settings, and reads as empty before anything was set', async () => {
    expect(settingsFile(profile, '@acme+jira')).toBe(path.join(profile, 'plugins', 'settings', '@acme+jira.json'))
    expect(await readSettings(profile, '@acme+jira')).toEqual({})
  })

  it('reads back what was written, as JSON with a version', async () => {
    await writeSettings(profile, '@acme+jira', { baseUrl: 'https://jira.example.com', pageSize: 50, dryRun: false })
    expect(await readSettings(profile, '@acme+jira')).toEqual({ baseUrl: 'https://jira.example.com', pageSize: 50, dryRun: false })
    expect(JSON.parse(await fs.readFile(settingsFile(profile, '@acme+jira'), 'utf8'))).toMatchObject({ version: 1 })
    expect((await fs.readdir(path.dirname(settingsFile(profile, '@acme+jira')))).sort()).toEqual(['@acme+jira.json'])
  })

  it('refuses a file broken by hand, naming it', async () => {
    await fs.mkdir(path.dirname(settingsFile(profile, 'x')), { recursive: true })
    for (const text of ['{ nope', '[]', '{"version":2,"values":{}}', '{"version":1,"values":[]}']) {
      await fs.writeFile(settingsFile(profile, 'x'), text)
      const e = await readSettings(profile, 'x').catch((err: unknown) => err)
      expect(e, text).toBeInstanceOf(PluginSettingsUnreadable)
      expect((e as Error).message).toContain(settingsFile(profile, 'x'))
    }
  })
})

describe('a plugin secret store', () => {
  // 5d (performance review: every secret read ran icacls three times): one store per plugin, so its ACL and SID checks
  // are cached across calls, and let go with the plugin's data
  it('is the same store for every call about one plugin, and a fresh one once the plugin’s data is forgotten', async () => {
    const first = pluginSecrets(profile, 'kept')
    expect(pluginSecrets(profile, 'kept')).toBe(first)
    expect(pluginSecrets(profile, 'other')).not.toBe(first)
    await forgetPluginData(profile, 'kept')
    expect(pluginSecrets(profile, 'kept')).not.toBe(first)
  })

  it('keeps the plugin secrets and its secret settings apart, by name', async () => {
    const s = pluginSecrets(profile, '@acme+jira')
    await s.secret.set('refresh-token', 'r-123')
    await s.setting.set('token', 'tok-456')
    expect(await s.secret.get('refresh-token')).toBe('r-123')
    expect(await s.setting.get('token')).toBe('tok-456')
    expect(await s.secret.get('token')).toBeUndefined()
    expect(await s.secret.names()).toEqual(['refresh-token'])
    expect(await s.setting.names()).toEqual(['token'])
    expect((await s.values()).sort()).toEqual(['r-123', 'tok-456'])
    await s.secret.delete('refresh-token')
    expect(await s.secret.get('refresh-token')).toBeUndefined()
    expect(existsSync(secretsDir(profile, '@acme+jira'))).toBe(true)
  })

  it('keeps one plugin from another', async () => {
    await pluginSecrets(profile, 'plugin-a').secret.set('token', 'a-secret')
    expect(await pluginSecrets(profile, 'plugin-b').secret.get('token')).toBeUndefined()
  })

  it('creates nothing to answer a read, a list or the values of a plugin with no secrets', async () => {
    const s = pluginSecrets(profile, 'quiet')
    expect(await s.secret.get('x')).toBeUndefined()
    expect(await s.secret.names()).toEqual([])
    expect(await s.values()).toEqual([])
    expect(existsSync(secretsDir(profile, 'quiet'))).toBe(false)
  })

  it('refuses a name that could reach another file, and a value too long', async () => {
    const s = pluginSecrets(profile, 'p')
    for (const name of ['../other', 'a/b', '', 'x'.repeat(74), '.hidden', 'has space'])
      expect(await s.secret.set(name, 'v').catch((e: unknown) => e), name).toBeInstanceOf(PluginSecretRefused)
    expect(await s.secret.get('../other').catch((e: unknown) => e)).toBeInstanceOf(PluginSecretRefused)
    const long = await s.secret.set('big', 'x'.repeat(64 * 1024 + 1)).catch((e: unknown) => e)
    expect(long).toBeInstanceOf(PluginSecretRefused)
    expect((long as Error).message).toBe('a plugin secret holds at most 65536 characters')
    expect(await s.secret.set('ok', 3 as unknown as string).catch((e: unknown) => e)).toBeInstanceOf(PluginSecretRefused)
  })
})

describe('forgetPluginData', () => {
  it('deletes the settings file and the secrets of one plugin, and nothing of another', async () => {
    await writeSettings(profile, 'gone', { a: 1 })
    await pluginSecrets(profile, 'gone').secret.set('t', 'v')
    await writeSettings(profile, 'kept', { a: 2 })
    await forgetPluginData(profile, 'gone')
    expect(existsSync(settingsFile(profile, 'gone'))).toBe(false)
    expect(existsSync(secretsDir(profile, 'gone'))).toBe(false)
    expect(await readSettings(profile, 'kept')).toEqual({ a: 2 })
    await forgetPluginData(profile, 'never-installed')
  })
})

// 2c final review M10: on Windows two names that differ in case, or by a trailing dot, are one file.
describe('secret names on a file system that folds case', () => {
  it('keeps names that differ only in case as one secret, everywhere', async () => {
    const s = pluginSecrets(profile, 'p')
    await s.secret.set('Token', 'upper')
    await s.secret.set('token', 'lower')
    expect(await s.secret.get('TOKEN')).toBe('lower')
    expect(await s.secret.names()).toEqual(['token'])
  })

  it('refuses a name ending in a dot', async () => {
    expect(await pluginSecrets(profile, 'p').secret.set('a.', 'v').catch((e: unknown) => e)).toBeInstanceOf(PluginSecretRefused)
  })
})

describe('pluginCursor (plugin Phase 3 N6)', () => {
  it('lives in <profile>/plugins/cursors, has none until one is written, then reads back the last one written', async () => {
    expect(cursorFile(profile, '@acme+jira')).toBe(path.join(profile, 'plugins', 'cursors', '@acme+jira.json'))
    const c = pluginCursor(profile, 'p')
    expect(await c.read()).toBeNull()
    await c.write('ev_aaaaaaaaaaaa_3')
    await c.write('ev_aaaaaaaaaaaa_4')
    expect(await c.read()).toBe('ev_aaaaaaaaaaaa_4')
    expect(JSON.parse(await fs.readFile(cursorFile(profile, 'p'), 'utf8'))).toEqual({ version: 1, cursor: 'ev_aaaaaaaaaaaa_4' })
  })

  it('refuses a file that is not a version 1 cursor naming an event id', async () => {
    await fs.mkdir(path.dirname(cursorFile(profile, 'p')), { recursive: true })
    for (const text of ['{ broken', '{"version":2,"cursor":"ev_aaaaaaaaaaaa_1"}', '{"version":1,"cursor":"nope"}', '[]']) {
      await fs.writeFile(cursorFile(profile, 'p'), text)
      await expect(pluginCursor(profile, 'p').read(), text).rejects.toBeInstanceOf(PluginCursorUnreadable)
    }
  })

  it('goes with the plugin’s other data', async () => {
    await pluginCursor(profile, 'p').write('ev_aaaaaaaaaaaa_1')
    await forgetPluginData(profile, 'p')
    expect(existsSync(cursorFile(profile, 'p'))).toBe(false)
  })
})

// PE-B part 1: secrets a person entered for a panel, the origins each is bound to, and the panel's lasting state
describe('a plugin’s panel data', () => {
  it('keeps panel secrets apart from secret and setting entries', async () => {
    const s = pluginSecrets(profile, 'http-client')
    await s.panel.set('token', 'p-value-1234')
    await s.secret.set('token', 's-value-1234')
    expect(await s.panel.names()).toEqual(['token'])
    expect(await s.secret.names()).toEqual(['token'])
    expect(await s.setting.names()).toEqual([])
    expect(await s.panel.get('token')).toBe('p-value-1234')
    expect((await s.values()).sort()).toEqual(['p-value-1234', 's-value-1234'])
  })
  it('keeps the origins each panel secret is bound to, empty before any', async () => {
    expect(panelBindingsFile(profile, 'http-client')).toBe(path.join(profile, 'plugins', 'panel', 'http-client.json'))
    expect(await readPanelBindings(profile, 'http-client')).toEqual({})
    await writePanelBindings(profile, 'http-client', { token: { origins: ['https://api.example.com'] } })
    expect(await readPanelBindings(profile, 'http-client')).toEqual({ token: { origins: ['https://api.example.com'] } })
  })
  it('storage keeps values across a new store', async () => {
    const st = pluginStorage(profile, 'http-client')
    await st.set('history', [{ url: 'https://a.com', status: 200 }])
    await st.set('env', { base: 'x' })
    expect(await st.get('history')).toEqual([{ url: 'https://a.com', status: 200 }])
    expect(await st.keys()).toEqual(['env', 'history'])
    expect(storageFile(profile, 'http-client')).toBe(path.join(profile, 'plugins', 'storage', 'http-client.json'))
    expect(JSON.parse(await fs.readFile(storageFile(profile, 'http-client'), 'utf8'))).toEqual({
      version: 1,
      values: { history: [{ url: 'https://a.com', status: 200 }], env: { base: 'x' } }
    })
    // Another profile path's store reads its own file: what this one wrote is on disk, not only in memory
    await st.delete('env')
    expect(await st.keys()).toEqual(['history'])
    expect(await st.bytes()).toBe(Buffer.byteLength(JSON.stringify({ history: [{ url: 'https://a.com', status: 200 }] })))
  })
  it('storage refuses a write past 5 MiB with STORAGE_FULL', async () => {
    const st = pluginStorage(profile, 'big')
    await st.set('a', 'x'.repeat(4 * 1024 * 1024))
    const e = await st.set('b', 'y'.repeat(1024 * 1024)).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PluginStorageRefused)
    expect((e as PluginStorageRefused).code).toBe('STORAGE_FULL')
    expect(await st.keys()).toEqual(['a'])
  })
  it('storage refuses a key longer than 128 or empty', async () => {
    const st = pluginStorage(profile, 'keys')
    for (const key of ['', 'k'.repeat(129), 7]) {
      const e = await st.set(key as string, 1).catch((x: unknown) => x)
      expect((e as PluginStorageRefused).code, String(key)).toBe('BAD_KEY')
    }
    await st.set('k'.repeat(128), 1)
  })
  it('storage clears whole', async () => {
    const st = pluginStorage(profile, 'clear')
    await st.set('a', 1)
    await st.clear()
    expect(await st.keys()).toEqual([])
    expect(await st.bytes()).toBe(2)
  })
  it('forgetPluginData removes the panel bindings and the storage', async () => {
    await writePanelBindings(profile, 'gone', { token: { origins: ['https://a.com'] } })
    await pluginStorage(profile, 'gone').set('a', 1)
    await forgetPluginData(profile, 'gone')
    expect(existsSync(panelBindingsFile(profile, 'gone'))).toBe(false)
    expect(existsSync(storageFile(profile, 'gone'))).toBe(false)
    expect(await pluginStorage(profile, 'gone').keys()).toEqual([])
  })
})

describe('a panel store and the names objects already have', () => {
  it('answers nothing for a prototype key, and keeps one set under such a name', async () => {
    const st = pluginStorage(profile, 'proto')
    expect(await st.get('constructor')).toBeUndefined()
    expect(await st.get('__proto__')).toBeUndefined()
    expect(await st.get('toString')).toBeUndefined()
    await st.set('__proto__', { a: 1 })
    expect(await st.get('__proto__')).toEqual({ a: 1 })
    expect(await st.keys()).toEqual(['__proto__'])
  })
})

// PE-D part 2b: what going back puts back, under the same per-file order the panel broker writes with
describe('restoring a plugin’s data', () => {
  it('restoring puts the backed up files back, deletes a kind the backup lacks, and a panel reads the restored value', async () => {
    const st = pluginStorage(profile, 'back')
    await st.set('a', 1)
    const saved = path.join(dir, 'saved')
    expect(await copyPluginData(profile, 'back', saved)).toEqual(['storage'])
    await st.set('a', 2)
    await writeSettings(profile, 'back', { x: 2 })
    await restorePluginData(profile, 'back', saved, ['storage'])
    expect(await pluginStorage(profile, 'back').get('a')).toBe(1)
    expect(existsSync(settingsFile(profile, 'back'))).toBe(false)
  })

  // Final review M4: a store a panel request took before the restore reads the restored values, and writes over them only
  // what it sets
  it('a store held from before a restore reads what was restored', async () => {
    const st = pluginStorage(profile, 'held')
    await st.set('a', 1)
    const saved = path.join(dir, 'saved-held')
    await copyPluginData(profile, 'held', saved)
    await st.set('a', 2)
    await restorePluginData(profile, 'held', saved, ['storage'])
    expect(await st.get('a')).toBe(1)
    await st.set('b', 3)
    expect(await pluginStorage(profile, 'held').keys()).toEqual(['a', 'b'])
    expect(await st.get('a')).toBe(1)
  })

  // Final review (declined to judge, ruled a finding): a restore never lets a panel secret go to more origins than today
  it('restoring panel bindings never widens where a secret may go', async () => {
    await writePanelBindings(profile, 'bind', { token: { origins: ['https://a.example', 'https://b.example'] }, gone: { origins: ['https://c.example'] } })
    const saved = path.join(dir, 'saved-bind')
    await copyPluginData(profile, 'bind', saved)
    // Since the backup, the person narrowed token to one origin, and gone's secret went
    await writePanelBindings(profile, 'bind', { token: { origins: ['https://a.example'] }, fresh: { origins: ['https://d.example'] } })
    await restorePluginData(profile, 'bind', saved, ['panel'])
    expect(await readPanelBindings(profile, 'bind')).toEqual({ token: { origins: ['https://a.example'] } })
  })

  it('removing a plugin’s data deletes its backups', async () => {
    await fs.mkdir(path.join(backupsDir(profile, 'gone'), '1.0.0-1-abcdef'), { recursive: true })
    await forgetPluginData(profile, 'gone')
    expect(existsSync(backupsDir(profile, 'gone'))).toBe(false)
  })
})

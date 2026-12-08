// PE-D part 2b: a plugin's data backed up before a version change, listed newest first, the three newest kept.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { backupsDir, cursorFile, pluginSecrets, pluginStorage, writePanelBindings, writeSettings } from './pluginData'
import { BACKUPS_KEPT, listBackups, pruneBackups, takeBackup } from './pluginBackups'

let dir: string
let profile: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-plugin-backups-'))
  profile = path.join(dir, 'my profile 프로필')
  await fs.mkdir(profile)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('plugin backups', () => {
  it('a backup holds settings, storage and panel bindings, never secrets or the cursor', async () => {
    await writeSettings(profile, 'jira', { site: 'a' })
    await pluginStorage(profile, 'jira').set('k', 1)
    await writePanelBindings(profile, 'jira', { token: { origins: ['https://a.example'] } })
    await pluginSecrets(profile, 'jira').secret.set('token', 'hunter2')
    await fs.mkdir(path.dirname(cursorFile(profile, 'jira')), { recursive: true })
    await fs.writeFile(cursorFile(profile, 'jira'), '{}')
    const b = await takeBackup(profile, 'jira', 'jira', '1.0.0', 5)
    expect(b).toMatchObject({ from: '1.0.0', at: 5, files: ['settings', 'storage', 'panel'] })
    expect(path.dirname(b.dir)).toBe(backupsDir(profile, 'jira'))
    expect((await fs.readdir(b.dir)).sort()).toEqual(['backup.json', 'panel.json', 'settings.json', 'storage.json'])
    expect(JSON.parse(await fs.readFile(path.join(b.dir, 'backup.json'), 'utf8'))).toEqual({ version: 1, plugin: 'jira', from: '1.0.0', at: 5, files: ['settings', 'storage', 'panel'] })
    // No copy of a secret anywhere in it
    for (const f of await fs.readdir(b.dir)) expect(await fs.readFile(path.join(b.dir, f), 'utf8')).not.toContain('hunter2')
  })

  it('a plugin with no data gets a backup naming no files', async () => {
    const b = await takeBackup(profile, 'none', 'none', '1.0.0', 1)
    expect(b.files).toEqual([])
    expect(await listBackups(profile, 'none')).toEqual([b])
  })

  it('two backups in the same millisecond are two folders', async () => {
    await takeBackup(profile, 'jira', 'jira', '1.0.0', 7)
    await takeBackup(profile, 'jira', 'jira', '1.0.0', 7)
    expect(await listBackups(profile, 'jira')).toHaveLength(2)
  })

  it('the three newest are kept, and a name asked for', async () => {
    const made = []
    for (let at = 1; at <= 5; at++) made.push(await takeBackup(profile, 'jira', 'jira', `1.0.${at}`, at))
    const broken = path.join(backupsDir(profile, 'jira'), '9.9.9-9-000000')
    await fs.mkdir(broken)
    expect(BACKUPS_KEPT).toBe(3)
    await pruneBackups(profile, 'jira', [made[0].name])
    expect((await listBackups(profile, 'jira')).map((b) => b.at)).toEqual([5, 4, 3, 1])
    expect(existsSync(broken)).toBe(false)
  })

  it('lists nothing for a plugin never backed up', async () => {
    expect(await listBackups(profile, 'never')).toEqual([])
    await pruneBackups(profile, 'never', [])
  })
})

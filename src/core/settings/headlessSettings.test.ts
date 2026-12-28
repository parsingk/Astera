import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HEADLESS_DEFAULTS, createHeadlessSettingsIfMissing, readSettingsSummary, updateAppSettings } from './headlessSettings'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-headless-settings-')) })
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
const at = (): string => path.join(dir, 'app-settings.json')
const read = async (): Promise<unknown> => JSON.parse(await fs.readFile(at(), 'utf8'))

describe('createHeadlessSettingsIfMissing (headless runtime design §1)', () => {
  it('creates the five defaults when the file is missing', async () => {
    expect(await createHeadlessSettingsIfMissing(at())).toBe(true)
    expect(await read()).toEqual({
      agentPermissionMode: 'manual',
      jobContinuityEnabled: true,
      orchAlwaysOnMigrated: true,
      firstRunAsked: false,
      firstSessionMade: false
    })
    expect(await read()).toEqual(HEADLESS_DEFAULTS)
  })
  it('never replaces an existing file', async () => {
    const before = '{"agentPermissionMode":"yolo","x":1}'
    await fs.writeFile(at(), before)
    expect(await createHeadlessSettingsIfMissing(at())).toBe(false)
    expect(await fs.readFile(at(), 'utf8')).toBe(before)
  })
  it('a file that appears first wins, and no temp file is left behind', async () => {
    expect(await createHeadlessSettingsIfMissing(at())).toBe(true)
    await fs.writeFile(at(), '{"theme":"dark"}')
    expect(await createHeadlessSettingsIfMissing(at())).toBe(false)
    expect(await read()).toEqual({ theme: 'dark' })
    expect(await fs.readdir(dir)).toEqual(['app-settings.json'])
  })
  // Final review: a disk that takes no hard links (some network and FAT mounts) made runtime start throw. There the file is
  // made with an exclusive create, which still never replaces one that is there.
  it('a disk with no hard links gets the file by an exclusive create, which still never replaces', async () => {
    const noLinks = vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('not supported'), { code: 'EPERM' }))
    try {
      expect(await createHeadlessSettingsIfMissing(at())).toBe(true)
      expect(await read()).toEqual(HEADLESS_DEFAULTS)
      await fs.writeFile(at(), '{"theme":"dark"}')
      expect(await createHeadlessSettingsIfMissing(at())).toBe(false)
      expect(await read()).toEqual({ theme: 'dark' })
      expect(await fs.readdir(dir)).toEqual(['app-settings.json'])
    } finally {
      noLinks.mockRestore()
    }
  })
})

describe('updateAppSettings', () => {
  it('keeps other keys and never adds the migration marker', async () => {
    await fs.writeFile(at(), JSON.stringify({ theme: 'dark', agentPermissionMode: 'yolo' }))
    expect(await updateAppSettings(at(), { agentPermissionMode: 'manual' })).toEqual({ created: false })
    expect(await read()).toEqual({ theme: 'dark', agentPermissionMode: 'manual' })
  })
  it('on a missing file writes the defaults plus the patch', async () => {
    expect(await updateAppSettings(at(), { jobContinuityEnabled: false })).toEqual({ created: true })
    expect(await read()).toEqual({ ...HEADLESS_DEFAULTS, jobContinuityEnabled: false })
  })
  it('refuses an unreadable file and writes nothing', async () => {
    await fs.writeFile(at(), '{not json')
    await expect(updateAppSettings(at(), { agentPermissionMode: 'manual' })).rejects.toThrow(/app-settings\.json/)
    expect(await fs.readFile(at(), 'utf8')).toBe('{not json')
  })
})

describe('readSettingsSummary', () => {
  it('reads the headless defaults as ask, on, migrated', async () => {
    await createHeadlessSettingsIfMissing(at())
    expect(await readSettingsSummary(at())).toEqual({ permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' })
  })
  it('a missing file is what the readers answer for one: skip, off, no-settings', async () => {
    expect(await readSettingsSummary(at())).toEqual({ permissionMode: 'skip', jobContinuity: false, dispatchGate: 'no-settings' })
  })
  it('a file without the marker says not-migrated', async () => {
    await fs.writeFile(at(), '{}')
    expect(await readSettingsSummary(at())).toEqual({ permissionMode: 'skip', jobContinuity: false, dispatchGate: 'not-migrated' })
  })
})

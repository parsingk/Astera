import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSettingsCommand, type SettingsDeps } from './settings'
import { HEADLESS_DEFAULTS } from '../core/settings/headlessSettings'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-settings-cmd-')) })
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
const file = (): string => path.join(dir, 'app-settings.json')
const read = async (): Promise<Record<string, unknown>> => JSON.parse(await fs.readFile(file(), 'utf8'))

/** A profile whose Host answers what the test says, counting the reloads it is asked for. */
const rig = (o: { host?: Awaited<ReturnType<SettingsDeps['hostStatus']>>; agentSession?: boolean } = {}) => {
  let reloads = 0
  const deps: SettingsDeps = {
    settingsFile: file(),
    agentSession: o.agentSession ?? false,
    hostStatus: async () => o.host ?? { up: false },
    journalReload: async () => { reloads++ }
  }
  return { deps, reloads: () => reloads }
}

describe('astera settings (headless runtime design §2)', () => {
  it('get reports the permission mode, Job Continuity and the dispatch gate', async () => {
    await fs.writeFile(file(), JSON.stringify(HEADLESS_DEFAULTS))
    expect(await runSettingsCommand('settings-get', {}, rig().deps)).toEqual({
      ok: true,
      body: { permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' }
    })
  })

  it('set ask writes manual and set skip writes yolo', async () => {
    await fs.writeFile(file(), JSON.stringify(HEADLESS_DEFAULTS))
    const h = rig()
    expect(await runSettingsCommand('settings-set', { permissionMode: 'skip' }, h.deps)).toMatchObject({ ok: true, body: { permissionMode: 'skip' } })
    expect((await read()).agentPermissionMode).toBe('yolo')
    expect(await runSettingsCommand('settings-set', { permissionMode: 'ask' }, h.deps)).toMatchObject({ ok: true, body: { permissionMode: 'ask' } })
    expect((await read()).agentPermissionMode).toBe('manual')
  })

  it('set --job-continuity off writes false, and on writes true', async () => {
    await fs.writeFile(file(), JSON.stringify(HEADLESS_DEFAULTS))
    const h = rig()
    expect(await runSettingsCommand('settings-set', { jobContinuity: 'off' }, h.deps)).toMatchObject({ ok: true, body: { jobContinuity: false } })
    expect((await read()).jobContinuityEnabled).toBe(false)
    await runSettingsCommand('settings-set', { jobContinuity: 'on' }, h.deps)
    expect((await read()).jobContinuityEnabled).toBe(true)
  })

  it('set with no flag, or a word it does not know, is INVALID_ARGUMENTS and writes nothing', async () => {
    const h = rig()
    for (const args of [{}, { permissionMode: 'maybe' }, { jobContinuity: 'yes' }, { permissionMode: true }])
      expect(await runSettingsCommand('settings-set', args, h.deps)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    await expect(fs.stat(file())).rejects.toThrow()
  })

  it('set refuses an agent session and writes nothing', async () => {
    const h = rig({ agentSession: true })
    expect(await runSettingsCommand('settings-set', { permissionMode: 'skip' }, h.deps)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    await expect(fs.stat(file())).rejects.toThrow()
  })

  it('set refuses while the app is attached, naming its Settings, and writes nothing', async () => {
    await fs.writeFile(file(), '{"agentPermissionMode":"yolo"}')
    const h = rig({ host: { up: true, appAttached: true } })
    const r = await runSettingsCommand('settings-set', { permissionMode: 'ask' }, h.deps)
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(r.ok ? '' : r.error.message).toMatch(/Settings/)
    expect(await fs.readFile(file(), 'utf8')).toBe('{"agentPermissionMode":"yolo"}')
  })

  it('set refuses when the Host cannot be asked, and writes nothing', async () => {
    const h = rig({ host: { error: { code: 'TIMEOUT', message: 'no answer' } } })
    expect(await runSettingsCommand('settings-set', { permissionMode: 'ask' }, h.deps)).toEqual({ ok: false, error: { code: 'TIMEOUT', message: 'no answer' } })
    await expect(fs.stat(file())).rejects.toThrow()
  })

  it('set writes when no Host runs, and asks no reload', async () => {
    const h = rig()
    expect(await runSettingsCommand('settings-set', { permissionMode: 'skip' }, h.deps)).toMatchObject({ ok: true, body: { created: true } })
    expect(await read()).toEqual({ ...HEADLESS_DEFAULTS, agentPermissionMode: 'yolo' })
    expect(h.reloads()).toBe(0)
  })

  it('set asks the Host to read Job Continuity again when it runs without the app', async () => {
    await fs.writeFile(file(), JSON.stringify(HEADLESS_DEFAULTS))
    const h = rig({ host: { up: true, appAttached: false } })
    const r = await runSettingsCommand('settings-set', { jobContinuity: 'off' }, h.deps)
    expect(r.ok && 'created' in r.body).toBe(false)
    expect(h.reloads()).toBe(1)
  })

  it('set skip carries the note on Claude’s own consent; set ask does not', async () => {
    await fs.writeFile(file(), JSON.stringify(HEADLESS_DEFAULTS))
    const h = rig()
    const skip = await runSettingsCommand('settings-set', { permissionMode: 'skip' }, h.deps)
    expect(skip.ok ? String(skip.body.note) : '').toMatch(/consent/)
    const ask = await runSettingsCommand('settings-set', { permissionMode: 'ask' }, h.deps)
    expect(ask.ok && 'note' in ask.body).toBe(false)
  })

  it('set never adds the migration marker to an existing file', async () => {
    await fs.writeFile(file(), '{"theme":"dark"}')
    await runSettingsCommand('settings-set', { permissionMode: 'ask' }, rig().deps)
    expect(await read()).toEqual({ theme: 'dark', agentPermissionMode: 'manual' })
  })

  it('set refuses an unreadable file with the repair message, and get says it cannot read it', async () => {
    await fs.writeFile(file(), '{not json')
    const set = await runSettingsCommand('settings-set', { permissionMode: 'ask' }, rig().deps)
    expect(set).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(set.ok ? '' : set.error.message).toMatch(/repair/)
    expect(await fs.readFile(file(), 'utf8')).toBe('{not json')
    expect(await runSettingsCommand('settings-get', {}, rig().deps)).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { repair: 'app-settings.json' } } })
  })
})

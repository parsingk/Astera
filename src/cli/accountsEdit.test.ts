import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runAccountsEdit, type AccountsEditDeps } from './accountsEdit'
import { AccountRegistry } from '../core/accounts/registry'
import type { HostPresence } from './settings'

let root: string
let home: string
let profile: string
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-accounts-edit-'))
  home = path.join(root, 'home')
  profile = path.join(root, 'profile')
  await fs.mkdir(path.join(home, '.claude'), { recursive: true })
  await fs.mkdir(profile, { recursive: true })
})
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })
const accountsFile = (): string => path.join(profile, 'accounts.json')
const stored = async (): Promise<Array<Record<string, unknown>>> => JSON.parse(await fs.readFile(accountsFile(), 'utf8')).accounts

const rig = (o: { host?: HostPresence; agentSession?: boolean } = {}): AccountsEditDeps => ({
  accountsFile: accountsFile(),
  registry: () => new AccountRegistry(accountsFile(), path.join(home, '.claude-accounts'), path.join(home, '.codex-accounts')),
  home,
  cwd: path.join(root, 'here'),
  agentSession: o.agentSession ?? false,
  hostStatus: async () => o.host ?? { up: false }
})

describe('astera accounts add and remove (headless runtime design §3)', () => {
  it('add registers the ambient claude folder and says to sign in with claude', async () => {
    const r = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'wsl' }, rig())
    expect(r).toMatchObject({ ok: true, body: { provider: 'claude', label: 'wsl', configDir: path.join(home, '.claude'), signIn: 'claude' } })
    expect(await stored()).toEqual([expect.objectContaining({ label: 'wsl', configDir: path.join(home, '.claude'), provider: 'claude' })])
  })

  it('add a second claude folder says to sign in with CLAUDE_CONFIG_DIR', async () => {
    const dir = path.join(root, 'work-claude')
    await fs.mkdir(dir)
    const r = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'work', configDir: dir }, rig())
    expect(r).toMatchObject({ ok: true, body: { configDir: dir, signIn: `CLAUDE_CONFIG_DIR=${dir} claude` } })
  })

  // Final review: a --config-dir that names a file threw from mkdir and printed a stack trace
  it('add refuses a --config-dir that names a file, and writes nothing', async () => {
    const file = path.join(root, 'not-a-folder')
    await fs.writeFile(file, 'x')
    const r = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'f', configDir: file }, rig())
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    await expect(fs.readFile(accountsFile(), 'utf8')).rejects.toThrow()
  })

  it('add codex: the ambient folder says codex login, another says CODEX_HOME', async () => {
    const a = await runAccountsEdit('accounts-add', { provider: 'codex', label: 'cx' }, rig())
    expect(a).toMatchObject({ ok: true, body: { provider: 'codex', configDir: path.join(home, '.codex'), signIn: 'codex login' } })
    const dir = path.join(root, 'cx2')
    const b = await runAccountsEdit('accounts-add', { provider: 'codex', label: 'cx2', configDir: dir }, rig())
    expect(b).toMatchObject({ ok: true, body: { signIn: `CODEX_HOME=${dir} codex login` } })
  })

  it('add expands ~ and resolves a relative folder, and stores them absolute', async () => {
    const t = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'tilde', configDir: '~/alt-claude' }, rig())
    expect(t).toMatchObject({ ok: true, body: { configDir: path.join(home, 'alt-claude') } })
    const rel = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'rel', configDir: 'rel-claude' }, rig())
    expect(rel).toMatchObject({ ok: true, body: { configDir: path.join(root, 'here', 'rel-claude') } })
    for (const a of await stored()) expect(path.isAbsolute(String(a.configDir))).toBe(true)
  })

  it('add creates a missing folder', async () => {
    const dir = path.join(root, 'new', 'claude')
    expect(await runAccountsEdit('accounts-add', { provider: 'claude', label: 'n', configDir: dir }, rig())).toMatchObject({ ok: true })
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
  })

  it('add asks for an owner-only folder when it creates one', async () => {
    const mkdir = vi.spyOn(fs, 'mkdir')
    try {
      const dir = path.join(root, 'new', 'claude')
      expect(await runAccountsEdit('accounts-add', { provider: 'claude', label: 'n', configDir: dir }, rig())).toMatchObject({ ok: true })
      expect(mkdir).toHaveBeenCalledWith(dir, { recursive: true, mode: 0o700 })
    } finally {
      mkdir.mockRestore()
    }
  })

  it.skipIf(process.platform === 'win32')('the folder it creates is owner-only, an existing one is left as it is', async () => {
    const made = path.join(root, 'made', 'claude')
    expect(await runAccountsEdit('accounts-add', { provider: 'claude', label: 'made', configDir: made }, rig())).toMatchObject({ ok: true })
    expect((await fs.stat(made)).mode & 0o777).toBe(0o700)
    const kept = path.join(root, 'kept')
    await fs.mkdir(kept)
    await fs.chmod(kept, 0o755)
    expect(await runAccountsEdit('accounts-add', { provider: 'claude', label: 'kept', configDir: kept }, rig())).toMatchObject({ ok: true })
    expect((await fs.stat(kept)).mode & 0o777).toBe(0o755)
  })

  it('add refuses a folder already registered, with the existing id', async () => {
    const first = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'one' }, rig())
    const id = first.ok ? first.body.id : ''
    const again = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'two', configDir: path.join(home, '.claude') }, rig())
    expect(again).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { id } } })
    expect(await stored()).toHaveLength(1)
  })

  it('add refuses an unknown provider or a missing label', async () => {
    for (const args of [{ provider: 'gemini', label: 'x' }, { label: 'x' }, { provider: 'claude' }, { provider: 'claude', label: '  ' }])
      expect(await runAccountsEdit('accounts-add', args, rig())).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    await expect(fs.stat(accountsFile())).rejects.toThrow()
  })

  it('remove drops the registration and leaves the folder', async () => {
    const added = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'one' }, rig())
    const id = added.ok ? String(added.body.id) : ''
    expect(await runAccountsEdit('accounts-remove', { id }, rig())).toMatchObject({ ok: true, body: { id, removed: true } })
    expect(await stored()).toEqual([])
    expect((await fs.stat(path.join(home, '.claude'))).isDirectory()).toBe(true)
  })

  it('remove an unknown id is NOT_FOUND, and no id is INVALID_ARGUMENTS', async () => {
    expect(await runAccountsEdit('accounts-remove', { id: 'acc_nope' }, rig())).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
    expect(await runAccountsEdit('accounts-remove', {}, rig())).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
  })

  it('refuses an agent session, the app attached and a Host that cannot be asked, writing nothing', async () => {
    const refusals: Array<[AccountsEditDeps, string]> = [
      [rig({ agentSession: true }), 'PERMISSION_DENIED'],
      [rig({ host: { up: true, appAttached: true } }), 'CONFLICT'],
      [rig({ host: { error: { code: 'TIMEOUT', message: 'no answer' } } }), 'TIMEOUT']
    ]
    for (const [deps, code] of refusals) {
      expect(await runAccountsEdit('accounts-add', { provider: 'claude', label: 'x' }, deps)).toMatchObject({ ok: false, error: { code } })
      expect(await runAccountsEdit('accounts-remove', { id: 'acc_x' }, deps)).toMatchObject({ ok: false, error: { code } })
    }
    await expect(fs.stat(accountsFile())).rejects.toThrow()
  })

  it('refuses a damaged accounts.json with the repair message, and leaves it as it was', async () => {
    await fs.writeFile(accountsFile(), '{"accounts":[{"id":1}]}')
    const r = await runAccountsEdit('accounts-add', { provider: 'claude', label: 'x' }, rig())
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { repair: 'accounts.json' } } })
    expect(await fs.readFile(accountsFile(), 'utf8')).toBe('{"accounts":[{"id":1}]}')
    expect(await fs.readdir(profile)).toEqual(['accounts.json'])
  })
})

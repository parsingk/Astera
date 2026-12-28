import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { probeLocal, type ProbeDeps } from './statusProbe'

let profile: string
beforeEach(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-status-probe-'))
})
afterEach(async () => {
  await fs.rm(profile, { recursive: true, force: true })
})

type Ran = { code: number; stdout: string; stderr: string }
const enoent = (): Error => Object.assign(new Error('spawn systemctl ENOENT'), { code: 'ENOENT' })

const rig = (o: Partial<ProbeDeps> & { answers?: Record<string, Ran | Error> } = {}): { deps: ProbeDeps; ran: string[]; asked: string[] } => {
  const ran: string[] = []
  const asked: string[] = []
  const deps: ProbeDeps = {
    platform: 'linux',
    env: { PATH: '/usr/local/bin:/usr/bin' },
    user: 'u',
    profileDir: profile,
    cliEntry: path.join(profile, 'app', 'out', 'main', 'cli.js'),
    version: '1.5.11',
    electron: false,
    run: async (file, args) => {
      ran.push(`${file} ${args.join(' ')}`)
      const a = o.answers?.[file]
      if (a instanceof Error) throw a
      return a ?? { code: 0, stdout: '', stderr: '' }
    },
    stat: async (p) => {
      const st = await fs.stat(p).catch(() => null)
      return st ? { mode: st.mode } : null
    },
    readFileSync: () => null,
    loadPty: () => {},
    statfs: async () => ({ free: 40 * 1024 ** 3, total: 100 * 1024 ** 3 }),
    findTool: async (pathValue, name) => {
      asked.push(`${pathValue}#${name}`)
      return `${pathValue.split(':')[0]}/${name}`
    },
    ...o
  }
  return { deps, ran, asked }
}

describe('probeLocal: the facts runtime status judges (Host package design §4)', () => {
  // Remote logs and diagnosis design §5.9
  it('says who is signed in, by the accounts file; with none to ask, or no way to, it does not say', async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [{ id: 'a1', label: '회사', provider: 'claude', configDir: '/c1', color: '#fff', createdAt: '2026-12-01T00:00:00.000Z' }] }))
    const asked: unknown[] = []
    const { deps } = rig({ signIns: async (accounts) => (asked.push(accounts), { checked: 1, out: [{ id: 'a1', label: '회사' }] }) })
    expect((await probeLocal(deps)).signIns).toEqual({ checked: 1, out: [{ id: 'a1', label: '회사' }] })
    expect(asked).toEqual([[{ id: 'a1', label: '회사', provider: 'claude', configDir: '/c1' }]])
    expect((await probeLocal(rig().deps)).signIns).toBeNull()
    expect((await probeLocal(rig({ signIns: () => Promise.reject(new Error('EIO')) }).deps)).signIns).toBeNull()
  })

  it('no user systemd bus is no-bus with its error, and no unit PATH is read', async () => {
    const { deps } = rig({ answers: { systemctl: { code: 1, stdout: '', stderr: 'Failed to connect to bus: No medium found\n' } } })
    const p = await probeLocal(deps)
    expect(p.service).toEqual({ state: 'no-bus', error: 'Failed to connect to bus: No medium found' })
    expect(p.unitTools).toBeNull()
  })

  it('no systemctl at all is no-systemd', async () => {
    const { deps } = rig({ answers: { systemctl: enoent() } })
    expect((await probeLocal(deps)).service).toEqual({ state: 'no-systemd' })
  })

  it("reads the unit's state, its PATH for the tools, and lingering", async () => {
    const { deps, asked } = rig({
      answers: {
        systemctl: { code: 0, stdout: 'LoadState=loaded\nUnitFileState=enabled\nActiveState=active\nEnvironment=PATH=/a:/b HOME=/h\n', stderr: '' },
        loginctl: { code: 0, stdout: 'Linger=yes\n', stderr: '' }
      }
    })
    const p = await probeLocal(deps)
    expect(p.service).toEqual({ state: 'ok', installed: true, enabled: true, active: true, linger: true })
    expect(asked).toContain('/a:/b#claude')
    expect(p.unitTools).toEqual({ claude: '/a/claude', codex: '/a/codex', git: '/a/git' })
    expect(p.shellTools).toEqual({ claude: '/usr/local/bin/claude', codex: '/usr/local/bin/codex', git: '/usr/local/bin/git' })
  })

  it('a unit that is not there is not installed, and has no PATH to read', async () => {
    const { deps } = rig({ answers: { systemctl: { code: 0, stdout: 'LoadState=not-found\nUnitFileState=\nActiveState=inactive\nEnvironment=\n', stderr: '' } } })
    const p = await probeLocal(deps)
    expect(p.service).toEqual({ state: 'ok', installed: false, enabled: false, active: false, linger: false })
    expect(p.unitTools).toBeNull()
  })

  it('a terminal module that does not load is terminal not ok, with its error', async () => {
    const { deps } = rig({
      loadPty: () => {
        throw new Error("/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.35' not found")
      }
    })
    expect((await probeLocal(deps)).terminal).toEqual({ ok: false, error: "/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.35' not found" })
  })

  it('a damaged accounts.json and a damaged app-settings.json are unreadable, not a throw', async () => {
    await fs.writeFile(path.join(profile, 'accounts.json'), '{not json')
    await fs.writeFile(path.join(profile, 'app-settings.json'), '{not json')
    const p = await probeLocal(rig().deps)
    expect(p.accounts.state).toBe('unreadable')
    expect(p.settings.state).toBe('unreadable')
  })

  it('no app-settings.json is missing; the accounts list each folder, whether it is there, and its mode', async () => {
    const dir = path.join(profile, 'claude-a')
    await fs.mkdir(dir)
    const gone = path.join(profile, 'gone')
    const acct = (id: string, configDir: string, provider: string) => ({ id, label: `the ${id}`, configDir, provider, color: '#888', createdAt: '2026-12-21T00:00:00Z' })
    await fs.writeFile(path.join(profile, 'accounts.json'), JSON.stringify({ accounts: [acct('a1', dir, 'claude'), acct('a2', gone, 'codex')] }))
    const p = await probeLocal(rig({ stat: async (q) => (q === dir ? { mode: 0o40755 } : null) }).deps)
    expect(p.settings).toEqual({ state: 'missing' })
    expect(p.accounts).toEqual({
      state: 'ok',
      list: [
        { id: 'a1', label: 'the a1', provider: 'claude', dir, exists: true, mode: 0o40755 },
        { id: 'a2', label: 'the a2', provider: 'codex', dir: gone, exists: false, mode: null }
      ]
    })
  })

  // Final review: the sandbox runs on socat and rg too, so all three are looked up on the shell's PATH.
  it('on Linux the sandbox names which of bwrap, socat and rg the PATH lacks', async () => {
    const { deps } = rig({ findTool: async (_p, name) => (name === 'socat' || name === 'rg' ? null : `/usr/bin/${name}`) })
    const p = await probeLocal(deps)
    expect(p.sandbox).toEqual({ missing: ['socat', 'rg'], usernsRestricted: false })
  })

  it('on Windows: no systemctl is asked, no sandbox, and modes are not read', async () => {
    const { deps, ran } = rig({ platform: 'win32', env: { PATH: 'C:\\bin' } })
    const p = await probeLocal(deps)
    expect(ran).toEqual([])
    expect(p.service).toEqual({ state: 'no-systemd' })
    expect(p.sandbox).toBeNull()
  })

  it('the Host package is told by its manifest at the tree root', async () => {
    const manifest = path.join(profile, 'host-manifest.json')
    const { deps } = rig({ readFileSync: (q) => (q === manifest ? JSON.stringify({ kind: 'host-package', version: '1.5.11' }) : null) })
    expect((await probeLocal(deps)).install.kind).toBe('host-package')
    // Launched through a link that leads to a newer package by now (remote update design §5.1)
    expect((await probeLocal({ ...deps, installedVersion: () => '9.9.9' })).install).toMatchObject({ kind: 'host-package', version: '9.9.9' })
    expect((await probeLocal({ ...deps, installedVersion: () => null })).install.version).not.toBe('9.9.9')
  })

  // Remote status design §7.4: with no Host answering, `runtime status` judges this folder's disk and the shell's PATH
  it('reads the disk the profile folder is on, and null when it cannot be read', async () => {
    const asked: string[] = []
    const p = await probeLocal(rig({ statfs: async (q) => (asked.push(q), { free: 7, total: 9 }) }).deps)
    expect(p.localDisk).toEqual({ free: 7, total: 9 })
    expect(asked).toEqual([profile])
    expect((await probeLocal(rig({ statfs: async () => null }).deps)).localDisk).toBeNull()
    expect((await probeLocal(rig({ statfs: async () => Promise.reject(new Error('EACCES')) }).deps)).localDisk).toBeNull()
  })

  it('looks for ffprobe on the shell’s PATH', async () => {
    const found = rig()
    expect((await probeLocal(found.deps)).shellFfprobe).toBe(true)
    expect(found.asked).toContain('/usr/local/bin:/usr/bin#ffprobe')
    expect((await probeLocal(rig({ findTool: async (_p, name) => (name === 'ffprobe' ? null : `/usr/bin/${name}`) }).deps)).shellFfprobe).toBe(false)
  })
})

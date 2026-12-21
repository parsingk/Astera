import { describe, it, expect } from 'vitest'
import { statusChecks, type StatusCheck, type StatusCheckInput, type ToolLookup } from './statusChecks'

const ORDER = ['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'desk']
const ALL: ToolLookup = { claude: '/usr/local/bin/claude', codex: '/usr/local/bin/codex', git: '/usr/bin/git' }

const well = (): StatusCheckInput => ({
  platform: 'linux',
  install: { kind: 'host-package', version: '1.5.11', node: '24.15.0', arch: 'x64' },
  terminal: { ok: true },
  settings: { state: 'ok', summary: { permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' } },
  accounts: { state: 'ok', list: [{ id: 'a1', dir: '/home/u/.claude', exists: true, mode: 0o700 }] },
  tools: { shell: ALL, host: ALL, unit: ALL },
  service: { state: 'ok', installed: true, enabled: true, active: true, linger: true },
  sandbox: { bwrap: true, usernsRestricted: false },
  hostVersion: '1.5.11'
})

const run = (patch: Partial<StatusCheckInput>): StatusCheck[] => {
  const checks = statusChecks({ ...well(), ...patch })
  expect(checks.map((c) => c.id)).toEqual(ORDER)
  return checks
}
const check = (patch: Partial<StatusCheckInput>, id: string): StatusCheck => run(patch).find((c) => c.id === id) as StatusCheck

describe('statusChecks: what a fresh server still needs (Host package design §4)', () => {
  it('all well on a Host package: every check ok but the desk, skipped', () => {
    const checks = run({})
    expect(checks.filter((c) => c.status !== 'ok').map((c) => [c.id, c.status])).toEqual([['desk', 'skipped']])
  })

  it('terminal: a module that does not load fails, with its error', () => {
    const c = check({ terminal: { ok: false, error: "GLIBC_2.35' not found" } }, 'terminal')
    expect(c.status).toBe('fail')
    expect(c.message).toContain("GLIBC_2.35' not found")
  })

  it('settings: skip and Continuity off warn with the settings set line; missing warns; unreadable fails', () => {
    const skip = check({ settings: { state: 'ok', summary: { permissionMode: 'skip', jobContinuity: true, dispatchGate: 'migrated' } } }, 'settings')
    expect(skip.status).toBe('warn')
    expect(skip.fix).toContain('astera settings set --permission-mode ask')
    const off = check({ settings: { state: 'ok', summary: { permissionMode: 'ask', jobContinuity: false, dispatchGate: 'migrated' } } }, 'settings')
    expect(off.status).toBe('warn')
    expect(off.fix).toContain('--job-continuity on')
    const missing = check({ settings: { state: 'missing' } }, 'settings')
    expect(missing.status).toBe('warn')
    expect(missing.fix).toContain('astera runtime start')
    const bad = check({ settings: { state: 'unreadable', error: 'Unexpected token } in JSON' } }, 'settings')
    expect(bad.status).toBe('fail')
    expect(bad.message).toContain('Unexpected token } in JSON')
  })

  it('accounts: none warns, a missing folder fails by id, a readable folder warns with chmod 700, unreadable fails', () => {
    const none = check({ accounts: { state: 'ok', list: [] } }, 'accounts')
    expect(none.status).toBe('warn')
    expect(none.fix).toContain('astera accounts add')
    const gone = check({ accounts: { state: 'ok', list: [{ id: 'gone1', dir: '/home/u/x', exists: false, mode: null }] } }, 'accounts')
    expect(gone.status).toBe('fail')
    expect(gone.message).toContain('gone1')
    const open = check({ accounts: { state: 'ok', list: [{ id: 'a1', dir: '/home/u/.claude', exists: true, mode: 0o755 }] } }, 'accounts')
    expect(open.status).toBe('warn')
    expect(open.fix).toBe('chmod 700 /home/u/.claude')
    const bad = check({ accounts: { state: 'unreadable', error: 'accounts.json is not JSON' } }, 'accounts')
    expect(bad.status).toBe('fail')
    expect(bad.message).toContain('accounts.json is not JSON')
  })

  it('agents: with no Host and no unit it reads the shell alone and says so', () => {
    const c = check({ tools: { shell: ALL, host: null, unit: null } }, 'agents')
    expect(c.status).toBe('ok')
    expect(c.message).toMatch(/only the shell's PATH/)
  })

  it("agents: a tool the shell finds and the unit's PATH does not names its folder for the unit's PATH", () => {
    const shell = { ...ALL, claude: '/home/u/.npm-global/bin/claude' }
    const c = check({ tools: { shell, host: shell, unit: { ...ALL, claude: null } } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.message).toContain('claude')
    expect(c.fix).toContain('/home/u/.npm-global/bin')
    expect(c.fix).toContain("unit's PATH")
  })

  it("agents: the unit's PATH counts over a running Host's that has the tool", () => {
    const c = check({ tools: { shell: ALL, host: ALL, unit: { ...ALL, codex: null } } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.message).toContain('codex')
  })

  it('agents: a tool nobody finds is a warn that names it', () => {
    const none = { ...ALL, codex: null }
    const c = check({ tools: { shell: none, host: null, unit: null } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.message).toContain('codex')
  })

  it('service: no systemd or no user bus is skipped, with the reason; enabled without linger warns; not installed warns', () => {
    expect(check({ service: { state: 'no-systemd' } }, 'service').status).toBe('skipped')
    const bus = check({ service: { state: 'no-bus', error: 'Failed to connect to bus: No medium found' } }, 'service')
    expect(bus.status).toBe('skipped')
    expect(bus.message).toContain('Failed to connect to bus')
    const linger = check({ service: { state: 'ok', installed: true, enabled: true, active: true, linger: false } }, 'service')
    expect(linger.status).toBe('warn')
    expect(linger.message).toMatch(/stops at logout/)
    expect(linger.fix).toContain('loginctl enable-linger')
    const absent = check({ service: { state: 'ok', installed: false, enabled: false, active: false, linger: false } }, 'service')
    expect(absent.status).toBe('warn')
    expect(absent.fix).toContain('systemctl --user enable --now astera-runtime')
  })

  it('sandbox: not Linux is skipped; no bwrap names bubblewrap; a restricted namespace warns', () => {
    expect(check({ sandbox: null }, 'sandbox').status).toBe('skipped')
    const bw = check({ sandbox: { bwrap: false, usernsRestricted: false } }, 'sandbox')
    expect(bw.status).toBe('warn')
    expect(bw.fix).toContain('bubblewrap')
    expect(check({ sandbox: { bwrap: true, usernsRestricted: true } }, 'sandbox').status).toBe('warn')
  })

  it('version: skipped with no Host; another version warns with astera host stop', () => {
    expect(check({ hostVersion: null }, 'version').status).toBe('skipped')
    const c = check({ hostVersion: '1.5.10' }, 'version')
    expect(c.status).toBe('warn')
    expect(c.fix).toContain('astera host stop')
  })

  it('desk: the Host package says the Linux Desk is not available; elsewhere it is not checked here', () => {
    expect(check({}, 'desk').message).toMatch(/Desk is not available/)
    const app = check({ install: { kind: 'app', version: '1.5.11', node: '24.15.0', arch: 'x64' } }, 'desk')
    expect(app.status).toBe('skipped')
    expect(app.message).toMatch(/not checked here/)
  })
})

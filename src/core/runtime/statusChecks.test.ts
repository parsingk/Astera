import { describe, it, expect } from 'vitest'
import { overviewChecks, statusChecks, type StatusCheck, type StatusCheckInput, type ToolLookup } from './statusChecks'
import { GIB } from '../remote/overview'

const ORDER = ['terminal', 'settings', 'accounts', 'login', 'agents', 'service', 'port', 'sandbox', 'version', 'disk', 'memory', 'worktrees', 'media', 'desk']
const ALL: ToolLookup = { claude: '/usr/local/bin/claude', codex: '/usr/local/bin/codex', git: '/usr/bin/git' }

const well = (): StatusCheckInput => ({
  platform: 'linux',
  install: { kind: 'host-package', version: '1.5.11', node: '24.15.0', arch: 'x64' },
  terminal: { ok: true },
  settings: { state: 'ok', summary: { permissionMode: 'ask', jobContinuity: true, dispatchGate: 'migrated' } },
  accounts: {
    state: 'ok',
    list: [
      { id: 'a1', provider: 'claude', dir: '/home/u/.claude', exists: true, mode: 0o700 },
      { id: 'a2', provider: 'codex', dir: '/home/u/.codex', exists: true, mode: 0o700 }
    ]
  },
  tools: { shell: ALL, host: ALL, unit: ALL },
  service: { state: 'ok', installed: true, enabled: true, active: true, linger: true },
  sandbox: { missing: [], usernsRestricted: false },
  hostVersion: '1.5.11',
  disk: { free: 25 * GIB, total: 100 * GIB, scope: 'host' },
  memory: { total: 32 * GIB, available: 20 * GIB },
  ffprobe: { found: true, scope: 'host' },
  signIns: { checked: 2, out: [] },
  gateway: { port: 47831, inUse: false }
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
    const gone = check({ accounts: { state: 'ok', list: [{ id: 'gone1', provider: 'claude', dir: '/home/u/x', exists: false, mode: null }] } }, 'accounts')
    expect(gone.status).toBe('fail')
    expect(gone.message).toContain('gone1')
    const open = check({ accounts: { state: 'ok', list: [{ id: 'a1', provider: 'claude', dir: '/home/u/.claude', exists: true, mode: 0o755 }] } }, 'accounts')
    expect(open.status).toBe('warn')
    expect(open.fix).toBe('chmod 700 /home/u/.claude')
    // Real check, finding D: the app's line named the account by a long id nobody chose. With a label it says the label;
    // the command line's own sentence keeps the id, which is what its commands take
    const named = (list: Array<{ exists: boolean; mode: number | null; label?: string }>): ReturnType<typeof check> =>
      check({ accounts: { state: 'ok', list: list.map((x, n) => ({ id: `0f3c-${n}`, provider: 'claude', dir: `/home/u/c${n}`, ...x })) } }, 'accounts')
    const openNamed = named([{ exists: true, mode: 0o755, label: 'work' }, { exists: true, mode: 0o755 }, { exists: true, mode: 0o755, label: '  ' }])
    expect(openNamed.params).toEqual({ ids: 'work, 0f3c-1, 0f3c-2' })
    expect(openNamed.message).toContain('0f3c-0, 0f3c-1, 0f3c-2')
    const goneNamed = named([{ exists: false, mode: null, label: 'work' }])
    expect(goneNamed.params).toEqual({ ids: 'work' })
    expect(goneNamed.message).toContain('0f3c-0')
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

  // Final review: a server with Claude accounts only never needs codex, and a check that always warns about it is one a
  // person learns to ignore.
  it('agents: a tool no account uses is not a warn, and the message says it was not found', () => {
    const claudeOnly: StatusCheckInput['accounts'] = { state: 'ok', list: [{ id: 'a1', provider: 'claude', dir: '/home/u/.claude', exists: true, mode: 0o700 }] }
    const noCodex = { ...ALL, codex: null }
    const c = check({ accounts: claudeOnly, tools: { shell: noCodex, host: noCodex, unit: noCodex } }, 'agents')
    expect(c.status).toBe('ok')
    expect(c.message).toMatch(/codex.*no account uses it/)
  })

  it('agents: with no account at all only git is needed', () => {
    const gitOnly = { claude: null, codex: null, git: '/usr/bin/git' }
    expect(check({ accounts: { state: 'ok', list: [] }, tools: { shell: gitOnly, host: null, unit: null } }, 'agents').status).toBe('ok')
    const none = { claude: null, codex: null, git: null }
    const c = check({ accounts: { state: 'ok', list: [] }, tools: { shell: none, host: null, unit: null } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.fix).toContain('install git')
  })

  // Final review: with no unit the running Host is the reference, and its fix is a Host started again, not the unit.
  it("agents: with the running Host as the reference the fix starts the Host again, and names no unit", () => {
    const shell = { ...ALL, claude: '/home/u/.npm-global/bin/claude' }
    const c = check({ tools: { shell, host: { ...ALL, claude: null }, unit: null } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.message).toContain("the running Host's PATH")
    expect(c.fix).toContain('/home/u/.npm-global/bin')
    expect(c.fix).toContain('astera host stop')
    expect(c.fix).not.toContain('systemctl')
  })

  it("agents: a tool missing everywhere names the PATHs that were read", () => {
    const c = check({ tools: { shell: { ...ALL, codex: null }, host: ALL, unit: { ...ALL, codex: null } } }, 'agents')
    expect(c.status).toBe('warn')
    expect(c.message).toContain("the shell's PATH")
    expect(c.message).toContain("the astera-runtime unit's PATH")
  })

  it('agents: off Linux, reading the shell alone mentions no systemd unit', () => {
    const c = check({ platform: 'darwin', tools: { shell: ALL, host: null, unit: null } }, 'agents')
    expect(c.message).toMatch(/only the shell's PATH/)
    expect(c.message).not.toContain('unit')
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
    const bw = check({ sandbox: { missing: ['bwrap'], usernsRestricted: false } }, 'sandbox')
    expect(bw.status).toBe('warn')
    expect(bw.fix).toContain('bubblewrap')
    expect(check({ sandbox: { missing: [], usernsRestricted: true } }, 'sandbox').status).toBe('warn')
  })

  // Final review: the sandbox runs on socat and rg as well, and a check that saw bwrap alone said ok while sandboxed
  // Tasks failed.
  it('sandbox: a missing socat or rg warns, and the fix installs only what is missing', () => {
    const c = check({ sandbox: { missing: ['socat', 'rg'], usernsRestricted: false } }, 'sandbox')
    expect(c.status).toBe('warn')
    expect(c.message).toContain('socat')
    expect(c.message).toContain('rg')
    expect(c.fix).toBe('sudo apt install socat ripgrep')
  })

  it('version: skipped with no Host; an older one that runs is changed with astera runtime update', () => {
    expect(check({ hostVersion: null }, 'version').status).toBe('skipped')
    const c = check({ hostVersion: '1.5.10' }, 'version')
    expect(c.status).toBe('warn')
    expect(c.fix).toBe('astera runtime update changes to 1.5.11 once the work is done; --now does it at once')
  })

  // Remote update design §5.6: the older one would refuse what the newer one wrote
  it('version: an older one installed under a newer that runs is not to be changed to', () => {
    const c = check({ hostVersion: '1.6.0' }, 'version')
    expect(c.status).toBe('warn')
    expect(c.fix).toBe('install 1.6.0 or later again: 1.5.11 does not start on what 1.6.0 wrote')
  })

  it('desk: the Host package says the Linux Desk is not available; elsewhere it is not checked here', () => {
    expect(check({}, 'desk').message).toMatch(/Desk is not available/)
    const app = check({ install: { kind: 'app', version: '1.5.11', node: '24.15.0', arch: 'x64' } }, 'desk')
    expect(app.status).toBe('skipped')
    expect(app.message).toMatch(/not checked here/)
  })
})

// Remote status design §7.4, §9.3: the app words a check from its code, so each case names itself beside the sentence
// the CLI prints. No sentence moves: `runtimesSsh.ts` reads one by its words, and must go on reading an older remote's.
describe('statusChecks: each case names itself with a code', () => {
  const coded = (patch: Partial<StatusCheckInput>, id: string): Pick<StatusCheck, 'status' | 'code' | 'params' | 'message'> => {
    const { status, code, params, message } = check(patch, id)
    return { status, code, params, message }
  }
  const settingsOf = (permissionMode: 'ask' | 'skip', jobContinuity: boolean): Partial<StatusCheckInput> => ({
    settings: { state: 'ok', summary: { permissionMode, jobContinuity, dispatchGate: 'migrated' } }
  })
  const account = (id: string, over: Partial<{ exists: boolean; mode: number | null; provider: string }> = {}) => ({ id, provider: 'claude', dir: `/home/u/${id}`, exists: true, mode: 0o700, ...over })
  const serviceOf = (over: Partial<{ installed: boolean; enabled: boolean; active: boolean; linger: boolean }>): Partial<StatusCheckInput> => ({
    service: { state: 'ok', installed: true, enabled: true, active: true, linger: true, ...over }
  })

  it('a check that is well, or skipped, carries no code', () => {
    for (const c of run({})) expect([c.id, c.code, c.params]).toEqual([c.id, undefined, undefined])
    expect(check({ service: { state: 'no-systemd' } }, 'service').code).toBeUndefined()
    expect(check({ hostVersion: null }, 'version').code).toBeUndefined()
  })

  it('terminal', () => {
    expect(coded({ terminal: { ok: false, error: 'boom' } }, 'terminal')).toEqual({
      status: 'fail',
      code: 'terminal.unloadable',
      params: undefined,
      message: 'the terminal module (node-pty) does not load, so no agent session can start: boom'
    })
  })

  it('settings', () => {
    expect(coded({ settings: { state: 'missing' } }, 'settings')).toEqual({ status: 'warn', code: 'settings.missing', params: undefined, message: 'this profile has no app-settings.json yet' })
    expect(coded({ settings: { state: 'unreadable', error: 'bad' } }, 'settings')).toEqual({ status: 'fail', code: 'settings.unreadable', params: undefined, message: 'app-settings.json cannot be read: bad' })
    expect(coded(settingsOf('skip', true), 'settings')).toEqual({ status: 'warn', code: 'settings.skip', params: undefined, message: 'agents act without asking (permission mode skip)' })
    expect(coded(settingsOf('ask', false), 'settings')).toEqual({
      status: 'warn',
      code: 'settings.continuityOff',
      params: undefined,
      message: 'Job Continuity is off, so a Host restart loses running Jobs'
    })
  })

  it('two cases at once send the first by the table’s order', () => {
    const both = coded(settingsOf('skip', false), 'settings')
    expect(both.code).toBe('settings.skip')
    expect(both.message).toBe('agents act without asking (permission mode skip); Job Continuity is off, so a Host restart loses running Jobs')
    expect(coded({ sandbox: { missing: ['bwrap'], usernsRestricted: true } }, 'sandbox').code).toBe('sandbox.missing')
  })

  it('accounts', () => {
    expect(coded({ accounts: { state: 'unreadable', error: 'bad' } }, 'accounts')).toEqual({ status: 'fail', code: 'accounts.unreadable', params: undefined, message: 'accounts.json cannot be read: bad' })
    expect(coded({ accounts: { state: 'ok', list: [] } }, 'accounts')).toEqual({ status: 'warn', code: 'accounts.none', params: undefined, message: 'no account is registered, so no agent can sign in' })
    expect(coded({ accounts: { state: 'ok', list: [account('a1', { exists: false, mode: null }), account('a2', { exists: false, mode: null }), account('a3')] } }, 'accounts')).toEqual({
      status: 'fail',
      code: 'accounts.folderMissing',
      params: { ids: 'a1, a2' },
      message: 'the folder of a1, a2 is missing'
    })
    expect(coded({ accounts: { state: 'ok', list: [account('a1', { mode: 0o755 }), account('a2', { mode: 0o750 })] } }, 'accounts')).toEqual({
      status: 'warn',
      code: 'accounts.open',
      params: { ids: 'a1, a2' },
      message: 'other users can read the sign-in folder of a1, a2'
    })
  })

  it('agents: what is found nowhere is absent, and what only the shell finds is a case the app has no words for', () => {
    const noCodex = { ...ALL, codex: null }
    expect(coded({ tools: { shell: noCodex, host: null, unit: null } }, 'agents')).toMatchObject({ status: 'warn', code: 'agents.absent', params: { tools: 'codex' } })
    expect(coded({ tools: { shell: noCodex, host: ALL, unit: noCodex } }, 'agents')).toMatchObject({ status: 'warn', code: 'agents.absent', params: { tools: 'codex' } })
    const hidden = coded({ tools: { shell: ALL, host: ALL, unit: noCodex } }, 'agents')
    expect(hidden).toMatchObject({ status: 'warn', code: 'agents.hidden', params: { tools: 'codex' } })
    // A service with another PATH takes the Host over only once the Host that runs has ended (release checks design §5.11)
    expect(hidden.message).toContain("codex found by the shell but not on the astera-runtime unit's PATH")
    // both at once: absent is the case with words
    const both = coded({ tools: { shell: { ...ALL, git: null }, host: ALL, unit: { ...ALL, git: null, codex: null } } }, 'agents')
    expect(both).toMatchObject({ code: 'agents.absent', params: { tools: 'git' } })
  })

  // The unit has it, so this check said "found" while no session on the Host that runs could start it
  it('agents: a tool on the unit’s PATH that the running Host does not find is not found, with the steps that hand the Host over', () => {
    const outside = check({ tools: { shell: ALL, host: { ...ALL, claude: null }, unit: ALL } }, 'agents')
    expect(outside).toMatchObject({
      status: 'warn',
      code: 'agents.hidden',
      params: { tools: 'claude' },
      message: "claude is on the astera-runtime unit's PATH but not on the running Host's, which was started with another PATH",
      fix: 'astera host stop, then systemctl --user restart astera-runtime'
    })
    // The same for a service's own Host, once its unit has another PATH and it was not started again
    // One no account uses is no warning there either
    expect(check({ tools: { shell: ALL, host: { ...ALL, codex: null }, unit: ALL }, accounts: { state: 'ok', list: [account('a1')] } }, 'agents').status).toBe('ok')
  })

  it('service', () => {
    expect(coded(serviceOf({ installed: false, enabled: false, active: false, linger: false }), 'service')).toMatchObject({
      status: 'warn',
      code: 'service.notInstalled',
      message: 'the astera-runtime user unit is not installed, so the Runtime does not start on its own'
    })
    expect(coded(serviceOf({ enabled: false }), 'service')).toMatchObject({ code: 'service.notEnabled', message: 'the astera-runtime unit is installed but not enabled' })
    expect(coded(serviceOf({ linger: false }), 'service')).toMatchObject({ code: 'service.noLinger', message: 'the astera-runtime unit is enabled without lingering, so it stops at logout' })
    expect(coded(serviceOf({ active: false }), 'service')).toMatchObject({ code: 'service.notActive', message: 'the astera-runtime unit is enabled but not running' })
  })

  it('sandbox', () => {
    expect(coded({ sandbox: { missing: ['bwrap', 'socat'], usernsRestricted: false } }, 'sandbox')).toEqual({
      status: 'warn',
      code: 'sandbox.missing',
      params: { tools: 'bwrap, socat' },
      message: 'not on the PATH: bwrap, socat, so sandboxed Claude Tasks cannot run'
    })
    expect(coded({ sandbox: { missing: [], usernsRestricted: true } }, 'sandbox')).toEqual({
      status: 'warn',
      code: 'sandbox.userns',
      params: undefined,
      message: "Ubuntu's AppArmor profile for bubblewrap keeps a sandboxed Claude Task from running commands"
    })
  })

  it('version', () => {
    expect(coded({ hostVersion: '1.5.10' }, 'version')).toEqual({
      status: 'warn',
      code: 'version.mismatch',
      params: { running: '1.5.10', installed: '1.5.11' },
      message: 'the running Host is 1.5.10 and this install is 1.5.11: it was replaced under a running Host'
    })
  })
})

describe('statusChecks: disk and ffprobe (remote status design §7.4)', () => {
  const disk = (free: number, scope: 'host' | 'profile-only' = 'host'): StatusCheck => check({ disk: { free, total: 100 * GIB, scope } }, 'disk')

  it('a disk nobody could read is skipped', () => {
    const c = check({ disk: null }, 'disk')
    expect([c.status, c.code]).toEqual(['skipped', undefined])
  })

  it('20 GiB free or more is ok', () => {
    expect(disk(25 * GIB)).toMatchObject({ status: 'ok' })
    expect(disk(20 * GIB)).toMatchObject({ status: 'ok' })
    expect(disk(25 * GIB).message).toContain('25 GB free of 100 GB')
  })

  it('below 20 GiB warns, and below 5 GiB fails, each with how much is left', () => {
    expect(disk(12 * GIB)).toMatchObject({ status: 'warn', code: 'disk.low', params: { free: 12 } })
    expect(disk(20 * GIB - 1)).toMatchObject({ status: 'warn', code: 'disk.low', params: { free: 19 } })
    expect(disk(5 * GIB)).toMatchObject({ status: 'warn', code: 'disk.low', params: { free: 5 } })
    expect(disk(3 * GIB)).toMatchObject({ status: 'fail', code: 'disk.critical', params: { free: 3 } })
    expect(disk(5 * GIB - 1)).toMatchObject({ status: 'fail', code: 'disk.critical', params: { free: 4.9 } })
    expect(disk(0)).toMatchObject({ status: 'fail', code: 'disk.critical', params: { free: 0 } })
  })

  it('with no Host answering it says only the profile folder’s disk was read', () => {
    expect(disk(25 * GIB).message).not.toMatch(/profile folder/)
    for (const free of [25 * GIB, 12 * GIB, 3 * GIB]) expect(disk(free, 'profile-only').message).toMatch(/only the profile folder's disk was read/)
  })

  it('ffprobe found is ok, and absent warns', () => {
    expect(check({ ffprobe: { found: true, scope: 'host' } }, 'media')).toMatchObject({ status: 'ok' })
    const none = check({ ffprobe: { found: false, scope: 'host' } }, 'media')
    expect(none).toMatchObject({ status: 'warn', code: 'media.noFfprobe' })
    expect(none.params).toBeUndefined()
    expect(none.message).toMatch(/Host's PATH/)
  })

  it('with no Host answering it says only the shell’s PATH was read', () => {
    expect(check({ ffprobe: { found: true, scope: 'shell' } }, 'media').message).toMatch(/only the shell's PATH was read/)
    expect(check({ ffprobe: { found: false, scope: 'shell' } }, 'media').message).toMatch(/only the shell's PATH was read/)
  })
})

describe('overviewChecks: what the app is sent', () => {
  it('every check but the desk, with its status, code and params and no sentence', () => {
    const sent = overviewChecks(run({ disk: { free: 3 * GIB, total: 100 * GIB, scope: 'host' }, hostVersion: '1.5.10' }))
    expect(sent.map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'media'])
    expect(sent.find((c) => c.id === 'disk')).toEqual({ id: 'disk', status: 'fail', code: 'disk.critical', params: { free: 3 } })
    // Remote short resources design §5.10: an asker that did not say it reads the two new checks is sent neither,
    // since a window from before them drops the whole overview at an id it does not know
    const all = run({ leftover: ['/w/a'] })
    const BEFORE = ['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'media']
    expect(overviewChecks(all, 1).map((c) => c.id)).toEqual(BEFORE)
    expect(overviewChecks(all, 0).map((c) => c.id)).toEqual(BEFORE)
    expect(overviewChecks(all, 2).map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'agents', 'service', 'sandbox', 'version', 'disk', 'memory', 'worktrees', 'media'])
    // Remote logs and diagnosis design §5.9: login and port the same way, from 3
    expect(overviewChecks(all, 3).map((c) => c.id)).toEqual(['terminal', 'settings', 'accounts', 'login', 'agents', 'service', 'port', 'sandbox', 'version', 'disk', 'memory', 'worktrees', 'media'])
    expect(overviewChecks(all, 2).find((c) => c.id === 'worktrees')).toEqual({ id: 'worktrees', status: 'warn', code: 'worktrees.leftover', params: { n: 1, paths: '/w/a' } })
    expect(sent.find((c) => c.id === 'version')).toEqual({ id: 'version', status: 'warn', code: 'version.mismatch', params: { running: '1.5.10', installed: '1.5.11' } })
    expect(sent.find((c) => c.id === 'terminal')).toEqual({ id: 'terminal', status: 'ok' })
    for (const c of sent) {
      expect(c).not.toHaveProperty('message')
      expect(c).not.toHaveProperty('fix')
    }
  })
})

// Remote short resources design §5.10: on a computer used as a remote the checks say what the gate does
describe('statusChecks: a computer used as a remote (remote short resources design §5.10)', () => {
  const LIMITS = { jobWorkers: 6, freeDiskGb: 5, freeMemoryPercent: 5 }
  const remote = (over: Partial<typeof LIMITS> = {}) => ({ limits: { ...LIMITS, ...over } })
  const disk = (free: number, r: ReturnType<typeof remote> | null): StatusCheck => check({ disk: { free, total: 100 * GIB, scope: 'host' }, remote: r }, 'disk')
  const memory = (available: number, r: ReturnType<typeof remote> | null, total = 32 * GIB): StatusCheck => check({ memory: { total, available }, remote: r }, 'memory')

  it('disk: below the kept amount fails as holding, and says new Job work waits', () => {
    const c = disk(3 * GIB, remote())
    expect(c).toMatchObject({ status: 'fail', code: 'disk.holding', params: { free: 3 }, fix: 'free space on that disk' })
    expect(c.message).toBe('3 GB free of 100 GB, so new Job work waits')
    expect(disk(5 * GIB - 1, remote())).toMatchObject({ status: 'fail', code: 'disk.holding', params: { free: 4.9 } })
    expect(disk(5 * GIB, remote())).toMatchObject({ status: 'warn', code: 'disk.low' })
  })

  it('disk: the kept amount is the line, whatever the fixed threshold says', () => {
    // Keeping 2 GB: 3 GB free is not held back, so it is not a failure either
    expect(disk(3 * GIB, remote({ freeDiskGb: 2 }))).toMatchObject({ status: 'warn', code: 'disk.low', params: { free: 3 } })
    expect(disk(1 * GIB, remote({ freeDiskGb: 2 }))).toMatchObject({ status: 'fail', code: 'disk.holding' })
    // Keeping 50 GB: 30 GB free is held back, though it is above every fixed threshold
    expect(disk(30 * GIB, remote({ freeDiskGb: 50 }))).toMatchObject({ status: 'fail', code: 'disk.holding', params: { free: 30 } })
  })

  it('disk: a kept amount of zero never waits, and without Remote it is as it was', () => {
    expect(disk(3 * GIB, remote({ freeDiskGb: 0 }))).toMatchObject({ status: 'fail', code: 'disk.critical' })
    expect(disk(3 * GIB, null)).toMatchObject({ status: 'fail', code: 'disk.critical' })
    expect(disk(3 * GIB, null).message).toBe('3 GB free of 100 GB, so new work can fail')
  })

  it('memory: nobody told it is skipped; read, it is ok and says how much is in use', () => {
    expect(check({ memory: null }, 'memory')).toMatchObject({ status: 'skipped' })
    expect(check({ memory: undefined }, 'memory')).toMatchObject({ status: 'skipped' })
    const c = memory(20 * GIB, null)
    expect(c.status).toBe('ok')
    expect(c.message).toBe('12 of 32 GB in use')
    expect(c.code).toBeUndefined()
  })

  it('memory: below the kept percent on a remote fails as holding, with what is in use', () => {
    const c = memory(1 * GIB, remote())
    expect(c).toMatchObject({ status: 'fail', code: 'memory.holding', params: { used: 31, total: 32 } })
    expect(c.message).toBe('31 of 32 GB in use, so new Job work waits')
    expect(c.fix).toBe('end something that runs there, or keep less with astera runtime limits --free-memory')
    // 5% of 32 GiB is 1.6 GiB: exactly at it is not below it
    expect(memory(1.6 * GIB, remote())).toMatchObject({ status: 'ok' })
    expect(memory(0.5 * GIB, remote(), 1.92 * GIB)).toMatchObject({ status: 'ok' })
  })

  it('memory: a kept percent of zero never waits, without Remote nothing is held, and a total of zero is not judged', () => {
    expect(memory(0, remote({ freeMemoryPercent: 0 }))).toMatchObject({ status: 'ok' })
    expect(memory(0, null)).toMatchObject({ status: 'ok' })
    expect(memory(0, remote(), 0)).toMatchObject({ status: 'skipped' })
  })

  it('worktrees: none left behind is ok; some warn with how many and up to five of them', () => {
    expect(check({}, 'worktrees')).toMatchObject({ status: 'ok' })
    expect(check({ leftover: [] }, 'worktrees')).toMatchObject({ status: 'ok' })
    const two = check({ leftover: ['/w/a', '/w/b'] }, 'worktrees')
    expect(two).toMatchObject({ status: 'warn', code: 'worktrees.leftover', params: { n: 2, paths: '/w/a\n/w/b' }, fix: 'remove them on this computer' })
    expect(two.message).toBe('2 Job worktrees could not be removed: /w/a, /w/b')
    const seven = check({ leftover: ['/w/1', '/w/2', '/w/3', '/w/4', '/w/5', '/w/6', '/w/7'] }, 'worktrees')
    expect(seven.params).toEqual({ n: 7, paths: '/w/1\n/w/2\n/w/3\n/w/4\n/w/5' })
    expect(seven.message).toBe('7 Job worktrees could not be removed: /w/1, /w/2, /w/3, /w/4, /w/5 and 2 more')
    expect(check({ leftover: ['/w/a'] }, 'worktrees').message).toBe('1 Job worktree could not be removed: /w/a')
  })
})

describe('login and port (remote logs and diagnosis design §5.9)', () => {
  // Final review I8: the sentence is what a diagnostic file's report holds, and a label can be a person's name
  it('login: the accounts that are signed out, by their labels in the window and by their ids in the sentence, else how many are signed in', () => {
    expect(check({ signIns: { checked: 3, out: [{ id: 'a1', label: '회사' }, { id: 'codex-work' }] } }, 'login')).toMatchObject({
      status: 'warn',
      code: 'login.none',
      params: { ids: '회사, codex-work' },
      message: 'not signed in: a1, codex-work'
    })
    expect(check({}, 'login')).toEqual({ id: 'login', status: 'ok', message: '2 accounts, each signed in' })
    expect(check({ signIns: { checked: 1, out: [] } }, 'login').message).toBe('1 account, signed in')
  })
  it('login: skipped where none signs in by its CLI, and where nobody looked', () => {
    for (const signIns of [{ checked: 0, out: [] }, null, undefined]) expect(check({ signIns }, 'login').status).toBe('skipped')
  })
  it('port: taken by another program is a warning with its number; Remote off is skipped', () => {
    expect(check({ gateway: { port: 47831, inUse: true } }, 'port')).toMatchObject({ status: 'warn', code: 'port.inUse', params: { port: 47831 } })
    expect(check({}, 'port')).toEqual({ id: 'port', status: 'ok', message: 'port 47831 is free for the Gateway or held by it' })
    for (const gateway of [null, undefined]) expect(check({ gateway }, 'port').status).toBe('skipped')
  })
})

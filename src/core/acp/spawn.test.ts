import { afterEach, describe, it, expect } from 'vitest'
import { accountFields } from '../agents/agentAccount'
import { agentChildEnv, resolveAgentCommand } from './spawn'
import { declaredAgentsOf, setDeclaredAgents } from '../agents/declared'
import { MANAGED_ENV_KEYS, INHERITED_AGENT_ENV_KEYS } from '../sessions/cliEnv'

describe('agentChildEnv', () => {
  it('removes the managed, inherited-agent and Host-only keys and adds NO_BROWSER', () => {
    const base: NodeJS.ProcessEnv = { PATH: '/bin', HOME: '/h', GEMINI_API_KEY: 'k', ELECTRON_RUN_AS_NODE: '1', ASTERA_HOST_PIPE: 'p', astera_host_x: '1' }
    for (const k of MANAGED_ENV_KEYS) base[k] = 'x'
    for (const k of INHERITED_AGENT_ENV_KEYS) base[k] = 'x'
    const env = agentChildEnv(base, 'linux')
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', GEMINI_API_KEY: 'k', NO_BROWSER: 'true' })
    expect(base.PATH).toBe('/bin')
    expect(base.ASTERA_CLI).toBe('x')
  })
  // Final fix wave A2: the reviewed folder must not decide which program a bare name runs
  it('tells Windows not to look for a program in the current folder first, under one spelling of the name', () => {
    const env = agentChildEnv({ PATH: 'C:/bin', nodefaultcurrentdirectoryinexepath: '0' }, 'win32')
    expect(env).toEqual({ PATH: 'C:/bin', NoDefaultCurrentDirectoryInExePath: '1', NO_BROWSER: 'true' })
    expect(agentChildEnv({ PATH: '/bin' }, 'darwin')).not.toHaveProperty('NoDefaultCurrentDirectoryInExePath')
  })
  // Hermes's shell gets this mark from Astera alone (spec 2026-12-19 decision 7): one inherited is never passed on
  it('leaves out an agent-shell mark it inherits, and the session it would carry', () => {
    expect(agentChildEnv({ PATH: '/bin', ASTERA_AGENT_SHELL: '1' }, 'linux')).toEqual({ PATH: '/bin', NO_BROWSER: 'true' })
    expect(agentChildEnv({ PATH: '/bin', ASTERA_AGENT_SHELL: '0', ASTERA_SESSION: 's', ASTERA_GATEWAY_TOKEN: 't' }, 'linux')).toEqual({ PATH: '/bin', NO_BROWSER: 'true' })
    expect(MANAGED_ENV_KEYS).toContain('ASTERA_AGENT_SHELL')
  })
  it('leaves out what has Copilot approve by itself', () => {
    expect(agentChildEnv({ PATH: '/bin', COPILOT_ALLOW_ALL: 'true', COPILOT_ASSISTED_APPROVAL: 'true', COPILOT_HOME: '/c' }, 'linux')).toEqual({ PATH: '/bin', COPILOT_HOME: '/c', NO_BROWSER: 'true' })
  })
})

// Paths use forward slashes: path.win32 reads both, and a tool call can eat doubled backslashes.
describe('resolveAgentCommand', () => {
  const noEnsure = { ensure: async () => {} }
  it('hands the command over as given off win32', async () => {
    expect(await resolveAgentCommand({ command: 'gemini', args: ['--acp'] }, 'linux', noEnsure)).toEqual({ ok: true, file: 'gemini', args: ['--acp'] })
  })
  it('asks for a freshly installed command to be found before resolving it, and wraps a shim in cmd.exe on win32', async () => {
    const seen: string[] = []
    const r = await resolveAgentCommand({ command: 'gemini', args: ['--acp'] }, 'win32', {
      ensure: async (n) => void seen.push(n),
      resolve: (n) => (n === 'gemini' ? 'C:/npm/gemini.cmd' : null)
    })
    expect(seen).toEqual(['gemini'])
    expect(r).toEqual({ ok: true, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:/npm/gemini.cmd', '--acp'] })
  })
  it('spawns an .exe directly', async () => {
    const r = await resolveAgentCommand({ command: 'agent', args: [] }, 'win32', { ...noEnsure, resolve: () => 'C:/t/agent.exe' })
    expect(r).toEqual({ ok: true, file: 'C:/t/agent.exe', args: [] })
  })
  it('keeps an absolute command with an extension as the path it is', async () => {
    const r = await resolveAgentCommand({ command: 'C:/tools/agent.cmd', args: ['a'] }, 'win32', { ...noEnsure, resolve: (n) => n, exists: () => true })
    expect(r).toEqual({ ok: true, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:/tools/agent.cmd', 'a'] })
  })
  it('gives an extensionless absolute command the shim extension that exists beside it', async () => {
    const r = await resolveAgentCommand({ command: 'C:/Users/x/AppData/Roaming/npm/gemini', args: [] }, 'win32', {
      ...noEnsure,
      resolve: (n) => n,
      exists: (p) => p === 'C:/Users/x/AppData/Roaming/npm/gemini.cmd'
    })
    expect(r).toEqual({ ok: true, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:/Users/x/AppData/Roaming/npm/gemini.cmd'] })
  })
  // Hermes's shell commands run with what Hermes has (spec 2026-12-19 decisions 4 and 7): no session of Astera's, only the mark
  it('starts Hermes with the agent-shell mark, on Windows and elsewhere', async () => {
    const reg = { command: 'hermes', preset: 'hermes' as const, ...accountFields('hermes', '/h/.hermes/profiles/astera-w') }
    expect(await resolveAgentCommand(reg, 'linux', noEnsure)).toEqual({ ok: true, file: 'hermes', args: ['acp'], env: { ASTERA_AGENT_SHELL: '1' } })
    expect(await resolveAgentCommand(reg, 'win32', { ...noEnsure, resolve: () => 'C:/h/bin/hermes.exe' })).toEqual({ ok: true, file: 'C:/h/bin/hermes.exe', args: ['acp'], env: { ASTERA_AGENT_SHELL: '1' } })
    expect(await resolveAgentCommand({ command: 'gemini', args: ['--acp'] }, 'linux', noEnsure)).not.toHaveProperty('env')
  })
  it('starts a Copilot account nobody signed in to so that it says so', async () => {
    const reg = { command: 'copilot', preset: 'copilot' as const, ...accountFields('copilot', '/no/such/copilot-home') }
    expect(await resolveAgentCommand(reg, 'linux', noEnsure)).toEqual({ ok: true, file: 'copilot', args: ['--acp', '--no-auto-login'] })
    expect(await resolveAgentCommand(reg, 'win32', { ...noEnsure, resolve: () => 'C:/t/copilot.exe' })).toEqual({ ok: true, file: 'C:/t/copilot.exe', args: ['--acp', '--no-auto-login'] })
  })
  // Final fix wave A2: a relative path runs from the reviewed folder, which the reviewed work can write
  it('refuses a command that is a relative path, on every platform, and keeps a bare name and an absolute path', async () => {
    const bs = String.fromCharCode(92)
    for (const command of ['./agent', `bin${bs}agent`, 'tools/agent'])
      for (const platform of ['win32', 'linux'] as const) {
        const r = await resolveAgentCommand({ command, args: [] }, platform, { ...noEnsure, resolve: (n) => n, exists: () => false })
        expect(r).toEqual({ ok: false, error: expect.stringContaining('relative path') })
      }
    expect((await resolveAgentCommand({ command: '/usr/bin/agent', args: [] }, 'linux', noEnsure)).ok).toBe(true)
    expect((await resolveAgentCommand({ command: `C:${bs}t${bs}agent.exe`, args: [] }, 'win32', { ...noEnsure, resolve: (n) => n })).ok).toBe(true)
  })
  // Measured: `--x=a&echo INJECTED` ran `echo` through a .cmd shim
  it('refuses an argument cmd.exe cannot carry when the command goes through cmd.exe, and names the character', async () => {
    const shim = { ...noEnsure, resolve: () => 'C:/npm/gemini.cmd' }
    for (const [arg, ch] of [['--x=a&echo INJECTED', '&'], ['a|b', '|'], ['a<b', '<'], ['a>b', '>'], ['a^b', '^'], ['%PATH%', '%'], ['a!b', '!'], ['a"b', '"']])
      expect(await resolveAgentCommand({ command: 'gemini', args: ['--acp', arg] }, 'win32', shim)).toEqual({
        ok: false,
        error: `this command runs through cmd.exe, which cannot carry ${ch} in an argument`
      })
    expect(await resolveAgentCommand({ command: 'gemini', args: ['a\nb'] }, 'win32', shim)).toEqual({
      ok: false,
      error: 'this command runs through cmd.exe, which cannot carry a line break in an argument'
    })
    // an .exe is not run through cmd.exe: the same argument is carried as it is
    const exe = await resolveAgentCommand({ command: 'agent', args: ['--x=a&b'] }, 'win32', { ...noEnsure, resolve: () => 'C:/t/agent.exe' })
    expect(exe).toEqual({ ok: true, file: 'C:/t/agent.exe', args: ['--x=a&b'] })
  })
  it('refuses a command line Windows cannot carry', async () => {
    const r = await resolveAgentCommand({ command: 'agent', args: ['x'.repeat(40_000)] }, 'win32', { ...noEnsure, resolve: () => 'C:/t/agent.exe' })
    expect(r.ok).toBe(false)
  })
})

const DECLARED_ROW = (agents: unknown[], over: Record<string, unknown> = {}) => ({
  id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: 'C:\\Users\\\ud64d \uae38\ub3d9\\p\\installed\\@acme+mock-agents',
  permissions: ['agents.register'], contributes: { agents }, ...over
})
const MOCK_DECL = { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker', 'reviewer'], acp: { args: ['acp'] }, version: { args: ['--version'], min: '1.2.0' } }
const ECHO_DECL = { id: 'echo', name: 'Echo', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: ['--x'] } }

// Provider plugin SDK §7: a registration of a declared agent starts what the plugin declares, read at the start
describe('resolveAgentCommand, a declared agent', () => {
  const noEnsure = { ensure: async () => {} }
  const reg = (key: string) => ({ name: 'Mock (work)', command: '', args: [], plugin: key })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('runs its command with the chat side\'s arguments, through the shim and cmd.exe as any command, % still refused', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [DECLARED_ROW([MOCK_DECL, { ...MOCK_DECL, id: 'pct', command: 'pct-agent', acp: { args: ['50%'] } }])] }))
    expect(await resolveAgentCommand(reg('@acme/mock-agents:mock'), 'linux', noEnsure)).toEqual({ ok: true, file: 'mock-agent', args: ['acp'] })
    const shim = { ...noEnsure, resolve: (n: string) => `C:/npm/${n}.cmd` }
    expect(await resolveAgentCommand(reg('@acme/mock-agents:mock'), 'win32', shim)).toEqual({ ok: true, file: 'cmd.exe', args: ['/d', '/c', 'call', 'C:/npm/mock-agent.cmd', 'acp'] })
    expect(await resolveAgentCommand(reg('@acme/mock-agents:pct'), 'win32', shim)).toMatchObject({ ok: false, error: expect.stringContaining('%') })
  })

  it('runs a script on Astera\'s Node with its path whole, no cmd.exe, and says so when the file is gone', async () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [DECLARED_ROW([ECHO_DECL])] }))
    const file = 'C:\\Users\\\ud64d \uae38\ub3d9\\p\\installed\\@acme+mock-agents\\dist\\echo.mjs'
    const r = await resolveAgentCommand(reg('@acme/mock-agents:echo'), 'win32', { ...noEnsure, exists: (p) => p === file })
    expect(r).toEqual({ ok: true, file: process.execPath, args: [file, '--x'], env: { ELECTRON_RUN_AS_NODE: '1' } })
    expect(await resolveAgentCommand(reg('@acme/mock-agents:echo'), 'win32', { ...noEnsure, exists: () => false })).toEqual({
      ok: false, error: "Mock (work) cannot start: the plugin's file dist/echo.mjs is not there"
    })
  })

  it('refuses one whose plugin is gone, asleep or not read yet, in its own words, running nothing', async () => {
    let ensured = 0
    const o = { ensure: async () => void ensured++ }
    expect(await resolveAgentCommand(reg('@acme/mock-agents:mock'), 'linux', o)).toMatchObject({ ok: false, error: expect.stringContaining('has not read the plugins') })
    setDeclaredAgents(declaredAgentsOf({ plugins: [] }))
    expect(await resolveAgentCommand(reg('@acme/mock-agents:mock'), 'linux', o)).toEqual({ ok: false, error: 'Mock (work) comes from the plugin @acme/mock-agents, which is not installed' })
    setDeclaredAgents(declaredAgentsOf({ plugins: [DECLARED_ROW([MOCK_DECL], { enabled: false })] }))
    expect(await resolveAgentCommand(reg('@acme/mock-agents:mock'), 'linux', o)).toEqual({ ok: false, error: 'Mock (work) cannot start: Mock Agents is turned off' })
    expect(ensured).toBe(0)
  })
})

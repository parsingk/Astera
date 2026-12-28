// A declared agent's terminal launch (provider plugin SDK design §4, §7): the arguments its plugin declares, slot by slot,
// after `terminal.args`; a choice it has no arguments for is refused with the reason.
import { describe, expect, it } from 'vitest'
import { declaredTerminalLaunchOf } from './declaredLaunch'
import { terminalLaunchOf } from './launch'
import { declaredAgentsOf, setDeclaredAgents, type DeclaredAgent } from '../agents/declared'
import { afterEach } from 'vitest'

const SPEC_TERMINAL = {
  args: [],
  prompt: { args: ['--prompt', '{prompt}'] },
  sessionId: { args: ['--session-id', '{id}'] },
  resume: { args: ['--resume', '{id}'] },
  ask: { args: [] },
  skip: { args: ['--yes'] },
  status: 'osc7501',
  ready: 'Type a message'
}
const body = (terminal: Record<string, unknown>, more: Record<string, unknown> = { command: 'mock-agent' }) => ({
  plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', roles: ['interactive'], ...more, terminal }] } }]
})
const agentOf = (terminal: Record<string, unknown>, more?: Record<string, unknown>): DeclaredAgent => declaredAgentsOf(body(terminal, more)).agents[0]
const O = { ask: true, sessionId: 'sid-1', resumeToken: 'tok-1', platform: 'linux' as const }

describe('declaredTerminalLaunchOf', () => {
  it('fills the declared slots of a new session after terminal.args', () => {
    const launch = declaredTerminalLaunchOf(agentOf(SPEC_TERMINAL), { ...O, initialPrompt: 'hi' })
    expect(launch).toEqual({
      command: 'mock-agent',
      args: ['--session-id', 'sid-1', '--prompt', 'hi'],
      env: { OSC7577_TOKEN: 'tok-1' },
      files: [],
      status: 'osc7501',
      conversationId: 'sid-1',
      ready: 'Type a message'
    })
  })

  it('goes back into the conversation a resume names, with no prompt', () => {
    const launch = declaredTerminalLaunchOf(agentOf(SPEC_TERMINAL), { ...O, resume: 'c1', initialPrompt: 'hi' })
    expect(launch).toMatchObject({ args: ['--resume', 'c1'], conversationId: 'c1' })
  })

  it('gives the skip arguments to a session that runs without permission checks', () => {
    const launch = declaredTerminalLaunchOf(agentOf(SPEC_TERMINAL), { ...O, ask: false, skipPermissions: true })
    expect(launch).toMatchObject({ args: ['--session-id', 'sid-1', '--yes'] })
  })

  it('types a typed prompt once the program shows what it waits for, and puts none on the command line', () => {
    const launch = declaredTerminalLaunchOf(agentOf({ args: ['--tui'], prompt: { typed: { after: 'Ask anything' } }, ask: { args: ['--ask'] }, status: 'osc7501' }), { ...O, initialPrompt: 'hi' })
    expect(launch).toMatchObject({ args: ['--tui', '--ask'], typed: { text: 'hi', after: 'Ask anything' } })
    expect(launch).not.toHaveProperty('conversationId')
  })

  it('keeps a prompt whole in its slot, $ and spaces included', () => {
    const launch = declaredTerminalLaunchOf(agentOf({ args: [], prompt: { args: ['--query={prompt}'] }, ask: { args: [] }, status: 'none' }), { ...O, initialPrompt: 'a $& b' })
    expect(launch).toMatchObject({ args: ['--query=a $& b'], status: 'none' })
  })

  it('refuses a choice the plugin gives no arguments for, each with its reason', () => {
    const bare = agentOf({ args: [], prompt: { args: ['{prompt}'] }, status: 'osc7501' })
    expect(declaredTerminalLaunchOf(bare, O)).toEqual({ error: 'Mock Agents gives Mock Agent no way to ask before it acts. Run it without permission checks.' })
    expect(declaredTerminalLaunchOf(bare, { ...O, ask: false, skipPermissions: true })).toEqual({ error: 'Mock Agents gives Mock Agent no way to run without permission checks. Run it asking first.' })
    const asks = agentOf({ args: [], prompt: { args: ['{prompt}'] }, ask: { args: [] }, status: 'osc7501' })
    expect(declaredTerminalLaunchOf(asks, { ...O, resume: 'c1' })).toEqual({ error: 'Mock Agents gives Mock Agent no way to go back into a conversation. Start a new session.' })
  })

  it('runs a script on Astera\'s Node, the script first', () => {
    const launch = declaredTerminalLaunchOf(agentOf({ args: ['--tui'], prompt: { args: ['{prompt}'] }, ask: { args: [] }, status: 'osc7501' }, { script: 'bin/tui.js' }), { ...O, exists: () => true })
    expect(launch).toMatchObject({ command: process.execPath, args: ['/p/m/bin/tui.js', '--tui'], env: { OSC7577_TOKEN: 'tok-1', ELECTRON_RUN_AS_NODE: '1' } })
    expect(declaredTerminalLaunchOf(agentOf({ args: [], prompt: { args: ['{prompt}'] }, ask: { args: [] }, status: 'osc7501' }, { script: 'bin/tui.js' }), { ...O, exists: () => false })).toEqual({
      error: "Mock Agent cannot start: the plugin's file bin/tui.js is not there"
    })
  })
})

describe('terminalLaunchOf of a declared registration', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const reg = { id: 'ext_0a1b2c3d', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' }
  const base = { platform: 'linux' as const, sessionDir: '/s', nodePath: 'node', captureScriptPath: '/c.js', opencodeConfigDir: '/o', ask: true, opencodeVersion: null, opencodeSessionId: 'x', hostEnv: {}, home: { sessionId: 'sid-1', resumeToken: 'tok-1' } }

  it('launches from the declaration the list holds now', () => {
    setDeclaredAgents(declaredAgentsOf(body(SPEC_TERMINAL)))
    expect(terminalLaunchOf(reg, { ...base, initialPrompt: 'hi' })).toMatchObject({ command: 'mock-agent', args: ['--session-id', 'sid-1', '--prompt', 'hi'] })
  })

  it('is refused PLUGIN_AGENT_UNAVAILABLE when the list does not hold it, or it has no terminal side', () => {
    expect(terminalLaunchOf(reg, base)).toEqual({ error: "Mock comes from a plugin, and Astera has not read the plugins' list yet; try again in a moment", code: 'PLUGIN_AGENT_UNAVAILABLE' })
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: [] } }] } }] }))
    expect(terminalLaunchOf(reg, base)).toMatchObject({ code: 'PLUGIN_AGENT_UNAVAILABLE' })
  })
})

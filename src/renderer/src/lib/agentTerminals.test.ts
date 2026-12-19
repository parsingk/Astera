// The app's side of the Host's agent terminal sessions (S5b Task 9): which registrations open as a terminal, the tab a
// row or a held pty opens in, what each push does to it, the start and resume through the Host, and the words a refusal
// is given from its code.
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import { t as translate, type Message } from '../../../core/i18n'
import { acpRowsOf, acpTabOf, agentTabTitle, localAcpCall, type AcpCall } from './acpSessions'
import {
  agentBodyFocusesOnMount,
  agentEndErrorsOf,
  agentTabAfterSync,
  agentTabDraw,
  agentTitleAfterClear,
  agentTerminalRefusalMessage,
  agentTerminalRowsOf,
  agentTerminalTabOf,
  agentTerminalTabOfHeld,
  closeAgentTerminal,
  createAgentTerminalArgs,
  limitResumeFields,
  endAgentTerminal,
  openAgentTab,
  readAgentRow,
  renameAgentSession,
  resumeAgentTerminal,
  startAgentTerminal,
  stopAgentTerminal,
  terminalAgentChoices,
  withAgentHeld,
  withAgentName,
  withAgentRow,
  withAgentState,
  type AgentTerminalRow,
  type AgentTerminalTab
} from './agentTerminals'

const AGT = 'agt_0123456789ab'
const reg = (id: string, name: string, command: string, args: string[], preset?: ExternalReviewer['preset']): ExternalReviewer => ({
  id,
  name,
  command,
  args,
  ...(preset ? { preset } : {})
})
const REGS: ExternalReviewer[] = [
  reg('ext_0000000a', 'Antigravity (work)', 'agy', ['acp'], 'antigravity'),
  reg('ext_0000000b', 'Copilot', 'copilot', ['--acp'], 'copilot'),
  reg('ext_0000000c', 'OpenCode', 'opencode', ['acp']),
  reg('ext_0000000d', 'Gemini', 'gemini', ['--acp'], 'gemini'),
  reg('ext_0000000e', 'Mine', 'C:\\tools\\agent.exe', []),
  // A preset kept whose command is another program: presetOf does not read it as that preset
  reg('ext_0000000f', 'Not really', 'node', ['x.js'], 'opencode')
]

const row = (over: Partial<AgentTerminalRow> = {}): AgentTerminalRow => ({
  id: AGT,
  kind: 'terminal',
  title: 'Fix the login',
  cwd: 'D:/work/app',
  alive: true,
  state: 'working',
  agent: { id: 'google-antigravity', instanceId: 'ext_0000000a', name: 'Antigravity (work)', adapter: 'pty' },
  ...over
})

const tabOf = (over: Partial<AgentTerminalTab> = {}): AgentTerminalTab => ({ ...agentTerminalTabOf(row(), AGT, 'D:/work'), ...over })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('terminalAgentChoices', () => {
  it('terminalAgentChoices keeps the registrations of an agent with a terminal session only', () => {
    expect(terminalAgentChoices(REGS)).toEqual([
      { id: 'ext_0000000a', name: 'Antigravity (work)', preset: 'antigravity' },
      { id: 'ext_0000000b', name: 'Copilot', preset: 'copilot' },
      // Read from its command and args, as presetOf does for a registration saved before the key was kept
      { id: 'ext_0000000c', name: 'OpenCode', preset: 'opencode' }
    ])
    expect(terminalAgentChoices([])).toEqual([])
  })
})

describe('the rows of an agent terminal session', () => {
  const body = [
    row(),
    row({ id: 'agt_00000000000a', agent: { id: 'github-copilot-cli', instanceId: 'ext_0000000b', name: 'Copilot', adapter: 'pty' } }),
    row({ id: 'agt_00000000000b', alive: false, state: 'unknown', title: null, agent: { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'pty' } }),
    // An ACP chat row, a Claude terminal and junk: none is an agent terminal
    { id: 'acp_0123456789ab', kind: 'chat', title: null, cwd: 'D:/w', alive: true, state: 'waiting', agent: { id: 'x', instanceId: 'ext_0000000b', name: 'Copilot', adapter: 'acp' } },
    { id: 'c1f0b9a2-0000-4000-8000-000000000000', kind: 'terminal', title: 'Claude', cwd: 'D:/w', alive: true, state: 'working', accountId: 'a1' },
    { id: 'agt_0123', kind: 'terminal', alive: true, agent: { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'pty' } },
    { id: 'agt_00000000000c', kind: 'terminal', title: null, cwd: null, alive: 'yes', state: 'working', agent: { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'pty' } },
    { id: 'agt_00000000000d', kind: 'terminal', title: null, cwd: null, alive: true, state: 'working', agent: { id: 'custom.ext_0000000e', instanceId: 'ext_0000000e', name: 'Mine', adapter: 'pty' } },
    null,
    'agt_0123456789ab'
  ]

  // Provider plugin SDK §7: a declared agent's terminal is listed by its plugin key, and its tab draws its plugin's badge
  it('keeps a declared agent\u2019s terminal row, whose tab carries its plugin key', () => {
    const declared = row({ id: 'agt_00000000000e', agent: { id: '@acme/mock-agents:mock', instanceId: 'ext_0000d0c1', name: 'Mock', adapter: 'pty' } })
    expect(agentTerminalRowsOf([declared]).map((r) => r.id)).toEqual(['agt_00000000000e'])
    const tab = agentTerminalTabOf(declared, 'agt_00000000000e', 'D:/work')
    expect(tab).toMatchObject({ preset: 'plugin', plugin: '@acme/mock-agents:mock', name: 'Mock' })
    expect(agentTabDraw(tab)).toMatchObject({ logo: 'plugin', logoAgentId: '@acme/mock-agents:mock' })
    expect(agentTabDraw(tabOf()).logo).toBe('antigravity')
    expect(agentTabDraw(tabOf())).not.toHaveProperty('logoAgentId')
  })

  it('keeps the agt_ terminal rows of a known preset, and the ACP list keeps ignoring them', () => {
    expect(agentTerminalRowsOf(body).map((r) => r.id)).toEqual([AGT, 'agt_00000000000a', 'agt_00000000000b'])
    expect(agentTerminalRowsOf({ rows: body })).toEqual([])
    // Carried from Task 7's review: acpRowsOf reads acp_ ids only, so an agent terminal never becomes an ACP tab
    expect(acpRowsOf(body).map((r) => r.id)).toEqual(['acp_0123456789ab'])
  })

  // F5: New Session lists no agent terminal session to open again, so nothing here picks the ones to list
  it('has no list of sessions to open again', async () => {
    expect(Object.keys(await import('./agentTerminals'))).not.toContain('reopenableAgentRows')
  })
})

describe('a session whose row says it skips permission checks', () => {
  it('a terminal tab carries skipsChecks from its row, keeps it through a push, and loses it when the row stops saying it', () => {
    expect(agentTerminalTabOf(row({ skipsChecks: true }), AGT).skipsChecks).toBe(true)
    expect(agentTerminalTabOf(row({}), AGT)).not.toHaveProperty('skipsChecks')
    expect(tabOf()).not.toHaveProperty('skipsChecks')
    const tab = withAgentRow(tabOf(), row({ skipsChecks: true }))
    expect(tab.skipsChecks).toBe(true)
    expect(withAgentState(tab, { id: tab.sessionId, state: 'working', prompt: null, alive: true }).skipsChecks).toBe(true)
    // A relaunch under another setting: the row read again drops it
    expect(withAgentRow(tab, row({})).skipsChecks).toBeUndefined()
    // The same row again is the same tab
    expect(withAgentRow(tab, row({ skipsChecks: true }))).toBe(tab)
  })
})

// Task 12 real run, check 3: the status bar names the profile from the tab, so the tab follows the profile the Host says
// the session runs on now: from a row, and from a push (a resume from the CLI or another window answers no tab). A push
// that says null clears it (a profile gone and accepted); one from an older Host, which says nothing of it, keeps it
describe("a session's model profile, from its row and its pushes", () => {
  const GPT = { profileId: 'mp_0123456789ab', revision: 1, name: 'GPT OSS', modelProviderId: 'ollama', modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434', runtimeId: 'local', billingKind: 'local' as const, authKind: 'local-no-auth' }
  it('takes the model a push carries, clears it on null, and keeps it through a push that says nothing of it', () => {
    // The tab keeps the profile's billing too (a local session's bar shows no count of tokens, 2026-12-13)
    const tab = withAgentRow(tabOf(), row({ model: GPT }))
    expect(tab.model).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b', billingKind: 'local' })
    const moved = withAgentState(tab, { id: AGT, state: 'unknown', prompt: null, alive: true, model: { modelProviderId: 'ollama', modelId: 'qwen3:4b', billingKind: 'local' } })
    expect(moved.model).toEqual({ modelProviderId: 'ollama', modelId: 'qwen3:4b', billingKind: 'local' })
    expect(withAgentState(moved, { id: AGT, state: 'working', prompt: null, alive: true }).model).toEqual({ modelProviderId: 'ollama', modelId: 'qwen3:4b', billingKind: 'local' })
    expect(withAgentState(moved, { id: AGT, state: 'unknown', prompt: null, alive: true, model: null })).not.toHaveProperty('model')
    // The same model again is the same tab; the same model with its billing no longer said is not
    const same = withAgentState(tab, { id: AGT, state: tab.state, prompt: tab.prompt, alive: tab.alive, model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b', billingKind: 'local' } })
    expect(same).toBe(tab)
    const unbilled = withAgentState(tab, { id: AGT, state: tab.state, prompt: tab.prompt, alive: tab.alive, model: { modelProviderId: 'ollama', modelId: 'gpt-oss:20b' } })
    expect(unbilled).not.toBe(tab)
    expect(unbilled.model).toEqual({ modelProviderId: 'ollama', modelId: 'gpt-oss:20b' })
  })
})

describe('a session whose status source is none', () => {
  it('a row with sources.status none is statusless; wired, silent or absent sources are not', () => {
    expect(agentTerminalTabOf(row({ sources: { status: 'none' } }), AGT).statusless).toBe(true)
    expect(agentTerminalTabOf(row({ sources: { status: 'plugin' } }), AGT)).not.toHaveProperty('statusless')
    expect(agentTerminalTabOf(row({ state: 'unknown' }), AGT)).not.toHaveProperty('statusless')
    // A held pty (no row yet) is not known to be statusless
    expect(tabOf()).not.toHaveProperty('statusless')
    // The row read again later says it, and a push keeps it
    const tab = withAgentRow(tabOf(), row({ sources: { status: 'none' } }))
    expect(tab.statusless).toBe(true)
    expect(withAgentState(tab, { id: AGT, state: 'waiting', prompt: null, alive: true }).statusless).toBe(true)
  })
})

describe('agentTerminalTabOf', () => {
  it('agentTerminalTabOf builds the tab from a row', () => {
    expect(agentTerminalTabOf(row(), AGT)).toEqual({
      key: `session:${AGT}`,
      sessionId: AGT,
      termId: AGT,
      name: 'Antigravity (work)',
      preset: 'antigravity',
      cwd: 'D:/work/app',
      title: 'Fix the login',
      alive: true,
      state: 'working',
      prompt: null,
      // Its calls go through the folder it was started in unless another is given
      route: 'D:/work/app',
      // Whose colour the tab has
      registration: row().agent.instanceId
    })
    const ended = agentTerminalTabOf(row({ alive: false, state: 'zzz', cwd: null, agent: { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'pty' } }), AGT, 'D:/listed')
    expect(ended).toMatchObject({ preset: 'opencode', alive: false, state: 'unknown', cwd: 'D:/listed', route: 'D:/listed' })
  })

  it('builds the tab of a pty main took back from its note and the registration', () => {
    const info = { id: AGT, agentId: 'ext_0000000c', cwd: 'D:/work/app', title: null }
    expect(agentTerminalTabOfHeld(info, REGS, 'D:/project')).toEqual({
      key: `session:${AGT}`,
      sessionId: AGT,
      termId: AGT,
      name: 'OpenCode',
      preset: 'opencode',
      cwd: 'D:/work/app',
      title: null,
      alive: true,
      state: 'unknown',
      prompt: null,
      route: 'D:/project',
      registration: 'ext_0000000c'
    })
    // A registration that is gone, or no longer a terminal agent, names nothing to open it as
    expect(agentTerminalTabOfHeld({ ...info, agentId: 'ext_0000000d' }, REGS, 'D:/p')).toBeNull()
    expect(agentTerminalTabOfHeld({ ...info, agentId: 'ext_99999999' }, REGS, 'D:/p')).toBeNull()
  })
})

describe('what a push and a row do to a tab', () => {
  // A Claude or Codex tab's name never follows what its CLI says of itself, so neither does an agent's (2026-12-16)
  it('takes the state, the prompt and the end of a push, and never the title the agent reports of itself', () => {
    const t = tabOf()
    expect(withAgentState(t, { id: AGT, state: 'waiting', prompt: 'permission', alive: true })).toMatchObject({ state: 'waiting', prompt: 'permission', alive: true, title: 'Fix the login' })
    expect(withAgentState(t, { id: AGT, state: 'working', prompt: null, alive: true, title: 'Renamed' })).toBe(t)
    expect(withAgentState(t, { id: AGT, state: 'unknown', prompt: null, alive: false })).toMatchObject({ alive: false, state: 'unknown', prompt: null })
    // A push for another session, and one that changes nothing, return the tab itself
    expect(withAgentState(t, { id: 'agt_00000000000b', state: 'unknown', prompt: null, alive: false })).toBe(t)
    expect(withAgentState(t, { id: AGT, state: 'working', prompt: null, alive: true })).toBe(t)
  })

  it('takes a row’s facts and keeps the folder its calls go through', () => {
    const t = tabOf()
    const next = withAgentRow(t, row({ alive: false, state: 'unknown', title: null, cwd: 'D:/other' }))
    expect(next).toMatchObject({ alive: false, state: 'unknown', title: null, cwd: 'D:/other', route: 'D:/work', prompt: null })
  })

  it('opens a tab once, an open one keeping its route', () => {
    const t = tabOf()
    const opened = openAgentTab([], t)
    expect(opened).toEqual([t])
    const again = openAgentTab(opened, { ...t, route: 'D:/elsewhere', state: 'waiting' })
    expect(again).toHaveLength(1)
    expect(again[0]).toMatchObject({ route: 'D:/work', state: 'waiting' })
  })
})

describe('agentTabDraw', () => {
  it('names the tab as a Claude tab is named, with its agent’s logo, a spinner while working and a mark while a prompt waits', () => {
    expect(agentTabDraw(tabOf({ title: null }))).toEqual({ title: 'app', logo: 'antigravity', busy: true, exited: false, needsYou: null })
    expect(agentTabDraw(tabOf({ title: null, preset: 'opencode' }))).toMatchObject({ logo: 'opencode' })
    expect(agentTabDraw(agentTerminalTabOf(row({ agent: { id: 'github-copilot-cli', instanceId: 'ext_0000000b', name: 'Copilot', adapter: 'pty' } }), AGT))).toMatchObject({ logo: 'copilot' })
    for (const [id, logo] of [['grok-build', 'grok'], ['kimi-code', 'kimi'], ['qwen-code', 'qwen'], ['pi', 'pi']] as const)
      expect(agentTabDraw(agentTerminalTabOf(row({ agent: { id, instanceId: 'ext_0000000b', name: 'Mine', adapter: 'pty' } }), AGT)), id).toMatchObject({ logo })
    expect(agentTabDraw(tabOf())).toMatchObject({ title: 'Fix the login' })
    expect(agentTabDraw(tabOf({ state: 'waiting', prompt: 'permission' }))).toMatchObject({ busy: false, needsYou: 'permission' })
    expect(agentTabDraw(tabOf({ state: 'waiting', prompt: 'question', title: null }))).toMatchObject({ needsYou: 'question' })
    // A turn's end waits on nobody in particular: no mark
    expect(agentTabDraw(tabOf({ state: 'waiting', prompt: null }))).toMatchObject({ busy: false, needsYou: null })
    // Ended: struck through, nothing spins and nothing waits
    expect(agentTabDraw(tabOf({ alive: false, state: 'working', prompt: 'permission' }))).toMatchObject({ busy: false, exited: true, needsYou: null })
  })
})

describe('the Host’s commands of an agent terminal', () => {
  const stubHost = (reply: (cmd: string, args: Record<string, unknown>) => { status: number; body: unknown }) => {
    const command = vi.fn(async (_route: string, cmd: string, args: Record<string, unknown>) => reply(cmd, args))
    vi.stubGlobal('window', { api: { orch: { command } } })
    return command
  }

  it('limitResumeFields sends the choice only where the row is offered and ticked', () => {
    expect(limitResumeFields(true, true, 'go on')).toEqual({ limitResume: { prompt: 'go on' } })
    expect(limitResumeFields(true, false, 'go on')).toEqual({})
    // ticked before an OpenCode pick: nothing goes
    expect(limitResumeFields(false, true, 'go on')).toEqual({})
  })

  it('createAgentTerminalArgs passes limitResume only when set, and a blank prompt as {}', () => {
    const base = { agentId: 'ext_0000000a', cwd: 'D:/w', title: '' }
    expect(createAgentTerminalArgs(base)).not.toHaveProperty('limitResume')
    expect(createAgentTerminalArgs({ ...base, limitResume: { prompt: ' go on ' } })).toMatchObject({ limitResume: { prompt: 'go on' } })
    expect(createAgentTerminalArgs({ ...base, limitResume: { prompt: '   ' } })).toMatchObject({ limitResume: {} })
    expect(createAgentTerminalArgs({ ...base, limitResume: {} })).toMatchObject({ limitResume: {} })
    expect(createAgentTerminalArgs({ ...base, limitResume: { prompt: '   ' } }).limitResume).not.toHaveProperty('prompt')
  })

  it('starts with the agent, kind terminal, the folder and a title only when given', async () => {
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '  ' })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w' })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: ' Fix ' })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', title: 'Fix' })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', slack: true })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', slack: true })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', slack: false })).not.toHaveProperty('slack')
    // Release step 5, Task 7a: the form's "권한 확인 없이 실행" is sent either way, since unticked asks under the app-wide bypass
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', bypassPermissions: true })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', bypassPermissions: true })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', bypassPermissions: false })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', bypassPermissions: false })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '' })).not.toHaveProperty('bypassPermissions')
    // A start on a past conversation carries its id and store, both or neither
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', conversation: 'ses_x', conversationStore: 'opencode-v2' })).toEqual({ agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', conversation: 'ses_x', conversationStore: 'opencode-v2' })
    expect(createAgentTerminalArgs({ agentId: 'ext_0000000a', cwd: 'D:/w', title: '', conversation: 'ses_x' })).not.toHaveProperty('conversation')
    const command = stubHost(() => ({ status: 200, body: row({ state: 'unknown' }) }))
    const r = await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'Antigravity (work)' })
    expect(command.mock.calls).toEqual([['D:/w', 'sessions-create', { agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w' }]])
    expect(r).toEqual({ tab: { ...agentTerminalTabOf(row({ state: 'unknown' }), AGT, 'D:/w') } })
    await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'Antigravity (work)', bypassPermissions: false })
    expect(command.mock.calls[1]).toEqual(['D:/w', 'sessions-create', { agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', bypassPermissions: false }])
  })

  it('words a refused start from its code, never the Host’s sentence', async () => {
    stubHost(() => ({ status: 400, body: { error: 'Gemini CLI does not open in a terminal: only …', code: 'UNSUPPORTED_AGENT' } }))
    expect(await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000b', cwd: 'D:/w', title: '', agentName: 'Gemini CLI' })).toEqual({
      refusal: { key: 'agentTerminal.unsupportedAgent', params: { agent: 'Gemini CLI' } }
    })
    stubHost(() => ({ status: 409, body: { error: 'ENFORCE_UNAVAILABLE: agent-terminal', code: 'ENFORCE_UNAVAILABLE' } }))
    expect(await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'A' })).toEqual({
      refusal: { key: 'session.spawn.enforce.agentTerminal' }
    })
  })

  it('a start refused with LIMIT_RESUME_UNSUPPORTED goes again without the limit choice, once', async () => {
    const command = stubHost((_cmd, args) =>
      args.limitResume !== undefined
        ? { status: 409, body: { error: 'cannot be asked to go on', code: 'LIMIT_RESUME_UNSUPPORTED' } }
        : { status: 200, body: row({ state: 'unknown' }) }
    )
    const r = await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'OpenCode', limitResume: { prompt: 'go on' } })
    expect(command.mock.calls).toEqual([
      ['D:/w', 'sessions-create', { agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w', limitResume: { prompt: 'go on' } }],
      ['D:/w', 'sessions-create', { agent: 'ext_0000000a', kind: 'terminal', cwd: 'D:/w' }]
    ])
    expect(r).toEqual({ tab: agentTerminalTabOf(row({ state: 'unknown' }), AGT, 'D:/w') })
  })

  it('any other 409 is not started again, and one with no limit choice is not either', async () => {
    const command = stubHost(() => ({ status: 409, body: { error: 'ENFORCE_UNAVAILABLE: agent-terminal', code: 'ENFORCE_UNAVAILABLE' } }))
    const r = await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'A', limitResume: { prompt: 'go on' } })
    expect(command).toHaveBeenCalledTimes(1)
    expect(r).toEqual({ refusal: { key: 'session.spawn.enforce.agentTerminal' } })
    const again = stubHost(() => ({ status: 409, body: { error: 'x', code: 'LIMIT_RESUME_UNSUPPORTED' } }))
    const r2 = await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'A' })
    expect(again).toHaveBeenCalledTimes(1)
    expect('refusal' in r2).toBe(true)
    // a refusal that persists after the retry is the second answer's
    const twice = stubHost(() => ({ status: 409, body: { error: 'x', code: 'LIMIT_RESUME_UNSUPPORTED' } }))
    await startAgentTerminal(localAcpCall('D:/w'), { agentId: 'ext_0000000a', cwd: 'D:/w', title: '', agentName: 'A', limitResume: {} })
    expect(twice).toHaveBeenCalledTimes(2)
  })

  it('resume refused with NO_CONVERSATION says so with the agent’s name', async () => {
    const command = stubHost(() => ({ status: 409, body: { error: 'Antigravity reported no conversation for session …', code: 'NO_CONVERSATION' } }))
    const r = await resumeAgentTerminal(localAcpCall('D:/work'), tabOf({ alive: false }))
    expect(command.mock.calls).toEqual([['D:/work', 'sessions-resume', { id: AGT }]])
    expect(r).toEqual({ refusal: { key: 'agentTerminal.noConversation', params: { agent: 'Antigravity (work)' } } })
  })

  it('a resume that worked hands back the session’s row', async () => {
    stubHost(() => ({ status: 200, body: row({ state: 'unknown' }) }))
    expect(await resumeAgentTerminal(localAcpCall('D:/work'), tabOf({ alive: false }))).toEqual({ row: row({ state: 'unknown' }) })
  })

  // Model profiles, Task 7: a session whose model profile changed is asked about, and resent once when the person agrees
  it('a resume whose model profile changed asks, resends once with acceptModelChange on yes, and is canceled on no', async () => {
    const details = { change: { kind: 'changed', name: 'GPT OSS', from: { modelId: 'gpt-oss:20b', baseUrl: 'http://127.0.0.1:11434' }, to: { modelId: 'qwen3:4b', baseUrl: 'http://127.0.0.1:11434' } }, terminalKeepsLast: true }
    const command = stubHost((_cmd, args) => (args.acceptModelChange === true ? { status: 200, body: row({ state: 'unknown' }) } : { status: 409, body: { error: 'x', code: 'MODEL_PROFILE_CHANGED', details } }))
    const confirm = vi.fn(async () => true)
    expect(await resumeAgentTerminal(localAcpCall('D:/work'), tabOf({ alive: false }), confirm)).toEqual({ row: row({ state: 'unknown' }) })
    expect(confirm.mock.calls).toEqual([[details]])
    expect(command.mock.calls).toEqual([
      ['D:/work', 'sessions-resume', { id: AGT }],
      ['D:/work', 'sessions-resume', { id: AGT, acceptModelChange: true }]
    ])
    command.mockClear()
    expect(await resumeAgentTerminal(localAcpCall('D:/work'), tabOf({ alive: false }), async () => false)).toEqual({ canceled: true })
    expect(command).toHaveBeenCalledTimes(1)
  })

  // Final review, Important 1: a tab adopted after startup reads its row through its folder's list
  it('readAgentRow asks sessions-list for the agent rows and hands back the session\u2019s own, else null', async () => {
    const command = stubHost(() => ({ status: 200, body: [row({ id: 'agt_ffffffffffff' }), row({ skipsChecks: true })] }))
    expect(await readAgentRow(localAcpCall('D:/work'), AGT)).toEqual(row({ skipsChecks: true }))
    expect(command.mock.calls).toEqual([['D:/work', 'sessions-list', { acp: true }]])
    // A list without it, a refused list and a call that failed leave the tab as it is
    expect(await readAgentRow(localAcpCall('D:/work'), 'agt_000000000000')).toBeNull()
    stubHost(() => ({ status: 409, body: { error: 'no' } }))
    expect(await readAgentRow(localAcpCall('D:/work'), AGT)).toBeNull()
    expect(await readAgentRow(async () => { throw new Error('gone') }, AGT)).toBeNull()
  })

  it('stops through sessions-stop, and says a refusal in the app’s words', async () => {
    const command = stubHost(() => ({ status: 200, body: { stopped: true, via: 'killed' } }))
    expect(await stopAgentTerminal(localAcpCall('D:/work'), tabOf())).toBeNull()
    expect(command.mock.calls).toEqual([['D:/work', 'sessions-stop', { id: AGT }]])
    stubHost(() => ({ status: 409, body: { error: 'session is being resumed', code: 'BUSY' } }))
    expect(await stopAgentTerminal(localAcpCall('D:/work'), tabOf())).toEqual({ key: 'agentTerminal.busy' })
  })

  // Final review, Important 1: End session ends the session through endAgentTerminal (a tab's close since round 3, G5,
  // through closeAgentTerminal). Its tab stays unless that says nothing: the session stopped, or had already ended.
  // Anything else is what its head row says, and the agent still runs: a refusal in the app's words (main refusing the
  // folder the tab's calls go through included), or a call that failed before any Host answered, in its own.
  it('ends a session, saying nothing once it stopped or had ended, and what refused it otherwise', async () => {
    const words = (m: Message): string => translate('en', m.key, m.params)
    stubHost(() => ({ status: 200, body: { stopped: true, via: 'killed' } }))
    expect(await endAgentTerminal(localAcpCall('D:/work'), tabOf(), words)).toBeNull()
    stubHost(() => ({ status: 409, body: { error: `session ${AGT} has ended` } }))
    expect(await endAgentTerminal(localAcpCall('D:/work'), tabOf(), words)).toBeNull()
    stubHost(() => ({ status: 409, body: { error: 'session is being resumed', code: 'BUSY' } }))
    expect(await endAgentTerminal(localAcpCall('D:/work'), tabOf(), words)).toBe(translate('en', 'agentTerminal.busy'))
    const throwing = (err: Error) => vi.stubGlobal('window', { api: { orch: { command: vi.fn(async () => Promise.reject(err)) } } })
    throwing(new Error(`Error invoking remote method 'orch.command': Error: ${translate('en', 'files.error.pathNotAllowed')}`))
    expect(await endAgentTerminal(localAcpCall('D:/work'), tabOf(), words)).toBe(translate('en', 'acp.session.folderUnknown'))
    throwing(new Error("Error invoking remote method 'orch.command': Error: the pipe broke"))
    expect(await endAgentTerminal(localAcpCall('D:/work'), tabOf(), words)).toBe('the pipe broke')
  })

  // Round 3, G5: a tab's close ends the session in the background once its tab went, as a Claude/Codex terminal tab's close
  // kills its session at c102087c and as a chat tab's close (closeAcpSession, G1): nothing to log once it stopped or had
  // ended, else what refused it or the call that failed, for the log alone. It never throws.
  it('a tab’s close stops the session through sessions-stop and says only for the log what refused it', async () => {
    const command = stubHost(() => ({ status: 200, body: { stopped: true, via: 'killed' } }))
    expect(await closeAgentTerminal(localAcpCall('D:/work'), tabOf())).toBeNull()
    expect(command.mock.calls).toEqual([['D:/work', 'sessions-stop', { id: AGT }]])
    stubHost(() => ({ status: 409, body: { error: `session ${AGT} has ended` } }))
    expect(await closeAgentTerminal(localAcpCall('D:/work'), tabOf())).toBeNull()
    stubHost(() => ({ status: 409, body: { error: 'session is being resumed', code: 'BUSY' } }))
    expect(await closeAgentTerminal(localAcpCall('D:/work'), tabOf())).toBe(`${AGT}: 409 BUSY session is being resumed`)
    vi.stubGlobal('window', { api: { orch: { command: vi.fn(async () => Promise.reject(new Error('the pipe broke'))) } } })
    expect(await closeAgentTerminal(localAcpCall('D:/work'), tabOf())).toContain('the pipe broke')
    // Round 3 fix round, H8: a tab whose session ended is closed with a stop too, and a Host that no longer holds the
    // session has nothing to end: neither is a failure to log
    stubHost(() => ({ status: 404, body: { error: `no session ${AGT} on this Runtime` } }))
    expect(await closeAgentTerminal(localAcpCall('D:/work'), tabOf({ alive: false }))).toBeNull()
  })

  it('keeps what an end was refused for only while its tab is open and its session runs', () => {
    const errors = { [AGT]: 'refused', agt_00000000000b: 'refused too', agt_00000000000c: 'gone' }
    const tabs = [tabOf(), tabOf({ sessionId: 'agt_00000000000b', alive: false })]
    expect(agentEndErrorsOf(errors, tabs)).toEqual({ [AGT]: 'refused' })
    const kept = { [AGT]: 'refused' }
    expect(agentEndErrorsOf(kept, tabs)).toBe(kept)
  })

  // Task 9 review, minor 2: a session that had already ended is what a stop asks for, so closing its tab says nothing
  it('reads a stop of a session that had already ended as done', async () => {
    stubHost(() => ({ status: 409, body: { error: `session ${AGT} has ended` } }))
    expect(await stopAgentTerminal(localAcpCall('D:/work'), tabOf())).toBeNull()
    // Another 409 with no code is still a refusal
    stubHost(() => ({ status: 409, body: { error: 'something else' } }))
    expect(await stopAgentTerminal(localAcpCall('D:/work'), tabOf())).toEqual({ key: 'acp.session.failed', params: { status: 409 } })
  })
})

// Task 9 review, Important 1: an agent tab's terminal is mounted again on events the person did not cause (a reconnect's
// sweep, a resume from the CLI or another window). Only a terminal the person is looking at, in the pane they are in,
// takes the keyboard as it mounts: the first one of a tab, or the one a Resume they pressed in that pane brought.
describe('agentBodyFocusesOnMount', () => {
  it('the first terminal of a tab takes the keyboard only in the active pane, and not while the app holds it back', () => {
    expect(agentBodyFocusesOnMount({ active: true, held: false, gen: 0, resumedHere: false })).toBe(true)
    expect(agentBodyFocusesOnMount({ active: false, held: false, gen: 0, resumedHere: false })).toBe(false)
    expect(agentBodyFocusesOnMount({ active: true, held: true, gen: 0, resumedHere: false })).toBe(false)
  })

  it('a terminal mounted again on a new pty never does, unless the person pressed Resume in that pane', () => {
    expect(agentBodyFocusesOnMount({ active: true, held: false, gen: 1, resumedHere: false })).toBe(false)
    expect(agentBodyFocusesOnMount({ active: false, held: false, gen: 1, resumedHere: false })).toBe(false)
    expect(agentBodyFocusesOnMount({ active: true, held: false, gen: 2, resumedHere: true })).toBe(true)
    expect(agentBodyFocusesOnMount({ active: false, held: false, gen: 2, resumedHere: true })).toBe(false)
  })
})

// Task 9 review, minor 2: a restored tab is taken as live until main's list and the Host's row say. When the Host's list
// could not be read and main does not hold it, nothing says so: it shows as ended, with Resume (whose refusal says why),
// rather than as a live session with no terminal. main taking its pty back (agentTerminal:created) makes it live again.
describe('agentTabAfterSync and withAgentHeld', () => {
  it('takes the Host’s row when the list was read', () => {
    const t = tabOf()
    expect(agentTabAfterSync(t, false, [row({ alive: false, state: 'unknown' })])).toMatchObject({ alive: false, state: 'unknown' })
    // Listed alive (main has not taken its pty back yet): it stays live
    expect(agentTabAfterSync(t, false, [row()])).toMatchObject({ alive: true })
    // Not in the list: as it was
    expect(agentTabAfterSync(t, false, [])).toBe(t)
  })

  it('shows a tab neither main holds nor the Host listed as ended; one main holds stays live', () => {
    const t = tabOf({ state: 'waiting', prompt: 'permission' })
    expect(agentTabAfterSync(t, false, null)).toEqual({ ...t, alive: false, state: 'unknown', prompt: null })
    expect(agentTabAfterSync(t, true, null)).toBe(t)
    const ended = tabOf({ alive: false })
    expect(agentTabAfterSync(ended, false, null)).toBe(ended)
  })

  it('makes a tab live once main took its session’s pty back, and leaves others alone', () => {
    const ended = tabOf({ alive: false, state: 'unknown' })
    expect(withAgentHeld(ended, AGT)).toEqual({ ...ended, alive: true })
    expect(withAgentHeld(ended, 'agt_00000000000b')).toBe(ended)
    const live = tabOf()
    expect(withAgentHeld(live, AGT)).toBe(live)
  })
})

describe('agentTerminalRefusalMessage', () => {
  const r = (status: number, body: unknown) => ({ status, body })
  it('words the agent terminal codes, and the rest as an agent session’s refusal', () => {
    expect(agentTerminalRefusalMessage(r(409, { code: 'NO_CONVERSATION' }), { agent: 'OpenCode' })).toEqual({ key: 'agentTerminal.noConversation', params: { agent: 'OpenCode' } })
    expect(agentTerminalRefusalMessage(r(409, { code: 'BUSY' }), { agent: 'OpenCode' })).toEqual({ key: 'agentTerminal.busy' })
    expect(agentTerminalRefusalMessage(r(400, { code: 'UNSUPPORTED_AGENT' }), { agent: 'Copilot' })).toEqual({ key: 'agentTerminal.unsupportedAgent', params: { agent: 'Copilot' } })
    // A resume refused UNSUPPORTED_AGENT (its registration changed) answers 409 with the same code
    expect(agentTerminalRefusalMessage(r(409, { code: 'UNSUPPORTED_AGENT' }), { agent: 'X' })).toEqual({ key: 'agentTerminal.unsupportedAgent', params: { agent: 'X' } })
    // History's 이어서 열기 (release step 6): a conversation the registered agent cannot open
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v1', agentMajor: 2 } }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.storeMismatch', params: { store: '1.x', major: '2' } })
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v2', agentMajor: 1 } }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.storeMismatch', params: { store: '2.x', major: '1' } })
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_STORE_MISMATCH', details: { store: 'opencode-v1' } }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.storeMismatchNoMajor', params: { store: '1.x' } })
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_STORE_MISMATCH' }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.storeMismatchNoMajor', params: { store: '2.x' } })
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_VERSION_UNKNOWN' }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.versionUnknown' })
    expect(agentTerminalRefusalMessage(r(400, { code: 'CONVERSATION_AGENT_MISMATCH' }), { agent: 'OpenCode' })).toEqual({ key: 'history.agent.otherAgent', params: { agent: 'OpenCode' } })
    // A conversation a running session already continues: 이어서 열기's start and a resume alike
    expect(agentTerminalRefusalMessage(r(409, { code: 'CONVERSATION_OPEN', details: { sessionId: 'agt_0123456789ab' } }), { agent: 'OpenCode' })).toEqual({ key: 'agentTerminal.conversationOpen' })
    expect(agentTerminalRefusalMessage(r(409, { error: 'SANDBOX_UNAVAILABLE: agent-terminal', code: 'SANDBOX_UNAVAILABLE' }), {})).toEqual({ key: 'session.spawn.sandbox.agentTerminal' })
    expect(agentTerminalRefusalMessage(r(424, { code: 'COMMAND_REFUSED', agent: 'OpenCode' }), {})).toEqual({ key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'COMMAND_REFUSED' } })
    expect(agentTerminalRefusalMessage(r(424, { code: 'PROVIDER_CRASH', agent: 'OpenCode' }), {})).toEqual({ key: 'session.spawn.agentFailed', params: { agent: 'OpenCode', code: 'PROVIDER_CRASH' } })
    expect(agentTerminalRefusalMessage(r(404, { error: 'no session' }), {})).toEqual({ key: 'acp.session.notFound' })
    expect(agentTerminalRefusalMessage(r(409, { code: 'HOST_NOT_RUNNING' }), {})).toEqual({ key: 'acp.session.hostDown' })
    expect(agentTerminalRefusalMessage(r(500, {}), {})).toEqual({ key: 'acp.session.failed', params: { status: 500 } })
  })
})

// Release step 7, Task 2: an Antigravity or OpenCode tab is renamed as a Claude tab is. The Host keeps the name
// (`customTitle`, Task 1); the tab reads it from its rows and main's pushes, shows it as its label (its editor starts from
// that label, as a Claude tab's does) and asks the Host through the folder its calls go through.
describe('a name the person gives an agent session', () => {
  it('a row carries the name, and a row without one has none', () => {
    expect(agentTerminalTabOf(row({ title: 'README 정리', customTitle: 'README 정리' }), AGT)).toMatchObject({ customTitle: 'README 정리' })
    expect(agentTerminalTabOf(row(), AGT).customTitle ?? null).toBeNull()
    // Anything but a name is none
    expect(agentTerminalTabOf(row({ customTitle: '' }), AGT).customTitle ?? null).toBeNull()
    expect(agentTerminalTabOf(row({ customTitle: 7 as never }), AGT).customTitle ?? null).toBeNull()
  })

  it('a row with a name keeps the tab’s own title, so a cleared name shows it again; a row without one takes the row’s', () => {
    const t = tabOf({ title: 'Fix the login' })
    const named = withAgentRow(t, row({ title: 'README 정리', customTitle: 'README 정리' }))
    expect(named).toMatchObject({ customTitle: 'README 정리', title: 'Fix the login' })
    const cleared = withAgentRow(named, row({ title: 'Fix the login' }))
    expect(cleared.customTitle ?? null).toBeNull()
    expect(cleared.title).toBe('Fix the login')
    // The same facts: the same tab
    expect(withAgentRow(named, row({ title: 'README 정리', customTitle: 'README 정리' }))).toBe(named)
  })

  it('a push sets or clears the name, and one without the key (an older Host) keeps it', () => {
    const t = tabOf()
    const named = withAgentState(t, { id: AGT, state: 'working', prompt: null, alive: true, customTitle: 'README 정리' })
    expect(named).toMatchObject({ customTitle: 'README 정리', title: 'Fix the login' })
    expect(withAgentState(named, { id: AGT, state: 'working', prompt: null, alive: true })).toBe(named)
    expect(withAgentState(named, { id: AGT, state: 'working', prompt: null, alive: true, customTitle: 'README 정리' })).toBe(named)
    expect(withAgentState(named, { id: AGT, state: 'working', prompt: null, alive: true, customTitle: null }).customTitle).toBeNull()
  })

  it('opening a tab that is open takes its name', () => {
    const t = tabOf()
    const [again] = openAgentTab([t], { ...t, customTitle: 'README 정리' })
    expect(again.customTitle).toBe('README 정리')
  })

  it('renames through agent-rename on the folder the tab’s calls go through, and says a refusal in the app’s words', async () => {
    let reply: { status: number; body: unknown } = { status: 200, body: { ok: true, title: 'README 정리' } }
    const command = vi.fn(async (..._a: unknown[]) => reply)
    vi.stubGlobal('window', { api: { orch: { command } } })
    const say = (m: Message): string => translate('en', m.key, m.params)
    expect(await renameAgentSession(localAcpCall('D:/work'), AGT, ' README 정리 ', { agent: 'OpenCode', words: say })).toEqual({ customTitle: 'README 정리' })
    expect(command).toHaveBeenLastCalledWith('D:/work', 'agent-rename', { id: AGT, title: ' README 정리 ' })
    // A chat session's tab goes the same way
    expect(await renameAgentSession(localAcpCall('D:/p'), 'acp_0123456789ab', 'Chat', { agent: null, words: say })).toEqual({ customTitle: 'README 정리' })
    expect(command).toHaveBeenLastCalledWith('D:/p', 'agent-rename', { id: 'acp_0123456789ab', title: 'Chat' })
    // Blank clears it: the Host answers null
    reply = { status: 200, body: { ok: true, title: null } }
    expect(await renameAgentSession(localAcpCall('D:/work'), AGT, '', { agent: 'OpenCode', words: say })).toEqual({ customTitle: null })
    reply = { status: 404, body: { code: 'NOT_FOUND', error: 'no agent session agt_0123456789ab' } }
    expect(await renameAgentSession(localAcpCall('D:/work'), AGT, 'x', { agent: 'OpenCode', words: say })).toEqual({ error: translate('en', 'acp.session.notFound') })
    reply = { status: 409, body: { code: 'HOST_NOT_RUNNING' } }
    expect(await renameAgentSession(localAcpCall('D:/work'), AGT, 'x', { agent: 'OpenCode', words: say })).toEqual({ error: translate('en', 'acp.session.hostDown') })
    // A call that failed before any Host answered is its own words
    command.mockRejectedValueOnce(new Error("Error invoking remote method 'orch.command': Error: orchestration router failed"))
    expect(await renameAgentSession(localAcpCall('D:/work'), AGT, 'x', { agent: 'OpenCode', words: say })).toEqual({ error: 'orchestration router failed' })
  })
})

// Release step 7, Task 2 fix round 1: a tab opened from a row that already carried a name (a resume from 세션 이어하기, a
// tab adopted after the rename) holds that name as its title too, since a named row's title is the name. Clearing the name
// must leave the tab as a never-named tab of that session shows, so a clear reads the session's own title from its row
// once, and only for such a tab.
describe('clearing the name of a tab opened from a named row', () => {
  const ACP = 'acp_0123456789ab'
  const acpRow = (over: Record<string, unknown> = {}) => ({
    id: ACP,
    kind: 'chat',
    title: 'Fix the login',
    cwd: 'D:/work/app',
    alive: true,
    state: 'unknown',
    agent: { id: 'opencode', instanceId: 'ext_0000000c', name: 'OpenCode', adapter: 'acp' },
    lifecycle: 'ready',
    ...over
  })
  const lister = (rows: unknown[] | null) => {
    const asked: Array<[string, Record<string, unknown>]> = []
    const call: AcpCall = async (cmd, args) => {
      asked.push([cmd, args])
      return rows === null ? { status: 409, body: { code: 'HOST_NOT_RUNNING' } } : { status: 200, body: rows }
    }
    return { call, asked }
  }

  it('a terminal tab shows what a never-named tab of the session shows', async () => {
    const named = agentTerminalTabOf(row({ title: 'README 정리', customTitle: 'README 정리' }), AGT, 'D:/work')
    expect(named.title).toBe('README 정리')
    const h = lister([row()])
    const own = await agentTitleAfterClear(h.call, AGT, named)
    expect(h.asked).toEqual([['sessions-list', { acp: true }]])
    expect(own).toBe('Fix the login')
    const cleared = withAgentName(named, null, own)
    const never = agentTerminalTabOf(row(), AGT, 'D:/work')
    expect(agentTabTitle(cleared)).toBe(agentTabTitle(never))
    expect(agentTabTitle(cleared)).toBe('Fix the login')
  })

  it('a chat tab shows what a never-named tab of the session shows', async () => {
    const [namedRow] = acpRowsOf([acpRow({ title: '정리', customTitle: '정리' })])
    const named = acpTabOf(namedRow, 'D:/work')
    const h = lister([acpRow()])
    const own = await agentTitleAfterClear(h.call, ACP, named)
    expect(own).toBe('Fix the login')
    const [plain] = acpRowsOf([acpRow()])
    expect(agentTabTitle(withAgentName(named, null, own))).toBe(agentTabTitle(acpTabOf(plain, 'D:/work')))
    expect(agentTabTitle(withAgentName(named, null, own))).toBe('Fix the login')
  })

  it('a session with no title of its own shows none', async () => {
    const named = agentTerminalTabOf(row({ title: 'README 정리', customTitle: 'README 정리' }), AGT, 'D:/work')
    expect(await agentTitleAfterClear(lister([row({ title: null })]).call, AGT, named)).toBeNull()
  })

  it('reads nothing for a tab whose title is its own, and keeps it when the row cannot say', async () => {
    // Its title is not the name: a tab open before the rename (withAgentRow kept its own title)
    const own = lister([row()])
    expect(await agentTitleAfterClear(own.call, AGT, { title: 'Fix the login', customTitle: 'README 정리' })).toBeUndefined()
    expect(await agentTitleAfterClear(own.call, AGT, { title: null, customTitle: null })).toBeUndefined()
    expect(own.asked).toEqual([])
    const named = { title: 'README 정리', customTitle: 'README 정리' }
    // The list failed, the session is not in it, or it carries a name again: nothing known, the title stays
    expect(await agentTitleAfterClear(lister(null).call, AGT, named)).toBeUndefined()
    expect(await agentTitleAfterClear(lister([row({ id: 'agt_00000000000b' })]).call, AGT, named)).toBeUndefined()
    expect(await agentTitleAfterClear(lister([row({ title: 'Other', customTitle: 'Other' })]).call, AGT, named)).toBeUndefined()
    const throws: AcpCall = async () => {
      throw new Error('router failed')
    }
    expect(await agentTitleAfterClear(throws, AGT, named)).toBeUndefined()
  })

  it('withAgentName sets the name and the title read, and is the tab itself when nothing changes', () => {
    const t = tabOf({ customTitle: 'README 정리', title: 'README 정리' })
    expect(withAgentName(t, null, 'Fix the login')).toMatchObject({ customTitle: null, title: 'Fix the login' })
    expect(withAgentName(t, null, undefined)).toMatchObject({ customTitle: null, title: 'README 정리' })
    expect(withAgentName(t, 'New', undefined)).toMatchObject({ customTitle: 'New', title: 'README 정리' })
    expect(withAgentName(t, 'README 정리', undefined)).toBe(t)
    expect(withAgentName(t, 'README 정리', 'README 정리')).toBe(t)
    const none = tabOf()
    expect(withAgentName(none, null, undefined)).toBe(none)
  })
})

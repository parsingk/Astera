import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_CATALOG, agentEntry, catalogEntry, catalogIdOf, customEntry, declaredEntry, installGuideFor, orphanEntry } from './catalog'
import { declaredAgentsOf, setDeclaredAgents, type DeclaredAgent } from './declared'
import { statusFrom } from './evidence'
import { ROLES, type Capability } from './types'
import { REVIEWER_PRESETS } from '../settings/externalReviewers'

/** The four added on 2026-12-17, tried on a local model only: nothing of theirs is supported yet. */
const HOME_FOUR = ['grok-build', 'kimi-code', 'qwen-code', 'pi']
// The agents Astera opens in a terminal of their own on contract records alone: the four, and DeepSeek in dsh-tui
const TERMINAL_CONTRACT = [...HOME_FOUR, 'deepseek-harness']

describe('built-in agent catalog', () => {
  it('ids are unique and match /^[a-z][a-z0-9-]*$/', () => {
    const ids = BUILTIN_CATALOG.map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]*$/)
    for (const id of ['claude', 'codex', 'google-antigravity', 'deepseek-harness', 'hermes-agent', 'opencode', 'gemini-cli', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi']) {
      expect(catalogEntry(id)).toBeDefined()
    }
  })

  it('claude and codex carry their Provider and every role supported', () => {
    for (const id of ['claude', 'codex'] as const) {
      const e = catalogEntry(id)!
      expect(e.provider).toBe(id)
      for (const r of ROLES) expect(e.capabilities.roles[r].status).toBe('supported')
    }
  })

  it('no ACP entry claims a supported role or capability without a real-account record', () => {
    for (const e of BUILTIN_CATALOG.filter(x => x.kind !== 'native')) {
      const { roles, ...rest } = e.capabilities
      for (const c of [...Object.values(roles), ...Object.values(rest)] as Capability<unknown>[]) {
        if (c.status === 'supported') expect(c.evidence?.some(ev => ev.kind === 'real-account')).toBe(true)
      }
      // Antigravity's worker role (PoC-A 2026-12-10) and OpenCode's (R3 run A', 2026-12-11) have real-account records; every other ACP worker is unverified
      expect(roles.worker.status).toBe(['google-antigravity', 'opencode'].includes(e.id) ? 'supported' : 'unverified')
      // A terminal agent coordinates from its own shell: OpenCode (R3, 2026-12-11) and Antigravity (2027-01-02) have real coordinator runs, Copilot's record waits for a GitHub account; a chat agent coordinates through its chatCoordinator capability
      expect(roles.coordinator.status).toBe(['google-antigravity', 'opencode'].includes(e.id) ? 'supported' : ['github-copilot-cli', ...TERMINAL_CONTRACT].includes(e.id) ? 'unverified' : 'unsupported')
    }
  })

  it('the only supported ACP capabilities are the real-account records: Antigravity as worker (PoC-A), in a conversation session (S5 real run) and a terminal session (S5b real run); OpenCode cancel, a terminal session (S5b real run), the roles and chat capabilities from release step 3 runs (R3, 2026-12-11), model profiles and usage from the model profiles real runs (2026-12-13), and the Astera tools of a chat from the chat coordinator real run (2026-12-15); Copilot from its real run (2026-12-17)', () => {
    const supported: string[] = []
    for (const e of BUILTIN_CATALOG.filter(x => x.kind !== 'native')) {
      const { roles, ...rest } = e.capabilities
      for (const [k, c] of [...Object.entries(roles), ...Object.entries(rest)] as [string, Capability<unknown>][])
        if (c.status === 'supported') supported.push(`${e.id} ${k}`)
    }
    expect(supported.sort()).toEqual([
      'github-copilot-cli accountSelection', 'github-copilot-cli interactive', 'github-copilot-cli mcp', 'github-copilot-cli permission',
      'github-copilot-cli structuredChat', 'github-copilot-cli terminalSession', 'github-copilot-cli toolCalls',
      'google-antigravity attachments', 'google-antigravity cancel', 'google-antigravity chatCoordinator', 'google-antigravity configOptions', 'google-antigravity coordinator',
      'google-antigravity interactive', 'google-antigravity mcp', 'google-antigravity modelSelection', 'google-antigravity permission', 'google-antigravity reasoningSelection',
      'google-antigravity resume', 'google-antigravity reviewer', 'google-antigravity streaming', 'google-antigravity structuredChat', 'google-antigravity terminalSession', 'google-antigravity toolCalls',
      'google-antigravity worker',
      'opencode cancel', 'opencode configOptions', 'opencode coordinator', 'opencode interactive', 'opencode mcp', 'opencode modelProfiles', 'opencode modelSelection', 'opencode reviewer',
      'opencode streaming', 'opencode structuredChat', 'opencode terminalSession', 'opencode toolCalls', 'opencode usage', 'opencode worker',
    ])
  })

  it('launch commands are argument arrays from the spec', () => {
    expect(catalogEntry('google-antigravity')!.launch).toMatchObject({ command: 'agy', args: ['acp'] })
    expect(catalogEntry('deepseek-harness')!.launch).toMatchObject({ command: 'dsh', args: ['--profile', 'acp'] })
    expect(catalogEntry('hermes-agent')!.launch).toMatchObject({ command: 'hermes', args: ['acp'] })
    expect(catalogEntry('opencode')!.launch).toMatchObject({ command: 'opencode', args: ['acp'] })
    expect(catalogEntry('gemini-cli')!.launch).toMatchObject({ command: 'gemini', args: ['--acp'] })
    expect(catalogEntry('github-copilot-cli')!.launch).toMatchObject({ command: 'copilot', args: ['--acp'] })
    for (const id of HOME_FOUR) {
      const e = catalogEntry(id)!
      const preset = REVIEWER_PRESETS.find((p) => p.key === e.presetKey)!
      expect(e.launch, id).toMatchObject({ command: preset.command, args: preset.args })
    }
  })

  it('gemini-cli is legacy and its notice names Antigravity; deepseek-harness and github-copilot-cli are preview', () => {
    const g = catalogEntry('gemini-cli')!
    expect(g.stage).toBe('legacy')
    expect(g.notice).toContain('Antigravity')
    expect(catalogEntry('deepseek-harness')!.stage).toBe('preview')
    expect(catalogEntry('deepseek-harness')!.notice).toBe('Developer preview (npm @deepseek-ai/dsh 0.3.0).')
    expect(catalogEntry('github-copilot-cli')!.stage).toBe('preview')
  })

  it('preset keys are set only where they exist today', () => {
    expect(catalogEntry('gemini-cli')!.presetKey).toBe('gemini')
    expect(catalogEntry('github-copilot-cli')!.presetKey).toBe('copilot')
    expect(catalogEntry('opencode')!.presetKey).toBe('opencode')
    expect(catalogEntry('google-antigravity')!.presetKey).toBe('antigravity')
    expect(catalogEntry('deepseek-harness')!.presetKey).toBe('deepseek-harness')
    expect(catalogEntry('hermes-agent')!.presetKey).toBe('hermes')
    expect(HOME_FOUR.map((id) => catalogEntry(id)!.presetKey)).toEqual(['grok', 'kimi', 'qwen', 'pi'])
  })

  it('catalogIdOf maps a preset key to its catalog id and anything else to custom.<ext id>', () => {
    const r = (command: string, args: string[], preset?: 'gemini' | 'copilot' | 'opencode' | 'antigravity' | 'deepseek-harness') =>
      ({ id: 'ext_0123abcd', command, args, ...(preset ? { preset } : {}) })
    expect(catalogIdOf(r('gemini', ['--acp'], 'gemini'))).toBe('gemini-cli')
    expect(catalogIdOf(r('copilot', ['--acp'], 'copilot'))).toBe('github-copilot-cli')
    expect(catalogIdOf(r('opencode', ['acp'], 'opencode'))).toBe('opencode')
    expect(catalogIdOf(r('agy', ['acp']))).toBe('google-antigravity')
    expect(catalogIdOf(r('dsh', ['--profile', 'acp']))).toBe('deepseek-harness')
    expect(catalogIdOf(r('hermes', ['acp']))).toBe('hermes-agent')
    expect(catalogIdOf(r('my-agent', ['x']))).toBe('custom.ext_0123abcd')
    // A declared agent's registration is its catalog row, whatever line it might hold
    expect(catalogIdOf({ ...r('hermes', ['acp']), plugin: '@acme/mock-agents:mock' })).toBe('@acme/mock-agents:mock')
    for (const e of BUILTIN_CATALOG) if (e.presetKey) expect(catalogEntry(e.id)).toBeDefined()
  })
})

// Hermes Agent (spec 2026-12-19): a terminal agent whose shell Astera hands no session, and never a reviewer
describe('Hermes Agent in the catalog', () => {
  const h = () => catalogEntry('hermes-agent')!.capabilities
  it('comes after DeepSeek Harness and before OpenCode, installed as its README says', () => {
    const ids = BUILTIN_CATALOG.map((e) => e.id)
    expect(ids.indexOf('hermes-agent')).toBe(ids.indexOf('deepseek-harness') + 1)
    expect(ids.indexOf('opencode')).toBe(ids.indexOf('hermes-agent') + 1)
    expect(catalogEntry('hermes-agent')).toMatchObject({ name: 'Hermes Agent', publisher: 'Nous Research', stage: 'stable' })
    expect(installGuideFor(catalogEntry('hermes-agent')!, 'win32')?.command).toBe('iex (irm https://hermes-agent.nousresearch.com/install.ps1)')
    expect(installGuideFor(catalogEntry('hermes-agent')!, 'linux')?.command).toBe('curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash')
  })
  it('is no reviewer and no terminal coordinator, and says why; its chat coordinates and its terminal opens', () => {
    expect(h().roles.reviewer).toMatchObject({ status: 'unsupported', reason: 'Hermes asks before no ordinary shell command, so a review cannot be held to reading' })
    expect(h().roles.coordinator).toMatchObject({ status: 'unsupported', reason: "Astera hands Hermes's shell no session, so its terminal cannot coordinate; its chat can" })
    expect(h().roles.worker.status).toBe('unverified')
    expect(h().chatCoordinator.status).toBe('unverified')
    expect(h().terminalSession.status).toBe('unverified')
    expect(h().usage.value).toBe('reported')
    expect(h().accountSelection.status).toBe('unverified')
  })
})

describe('catalog reasons and keys', () => {
  it('an implemented capability carries an explicit reason unless a real-account record makes it supported', () => {
    // Copilot's coordinator has a contract record only; OpenCode's (R3, 2026-12-11) and Antigravity's (2027-01-02) have real-account records: supported, no reason
    expect(catalogEntry('github-copilot-cli')!.capabilities.roles.coordinator.reason).toBe('terminal sessions only; contract tests only')
    for (const id of ['google-antigravity', 'opencode']) expect(catalogEntry(id)!.capabilities.roles.coordinator, id).not.toHaveProperty('reason')
    // Claude's coordinator is real-account: supported, no reason
    expect(catalogEntry('claude')!.capabilities.roles.coordinator).not.toHaveProperty('reason')
    // the defaults still apply where no reason is given
    expect(catalogEntry('deepseek-harness')!.capabilities.configOptions.reason).toBe('contract tests only')
    expect(catalogEntry('opencode')!.capabilities.filesystemIsolation.reason).toBe('not run')
  })

  const ACP = ['google-antigravity', 'deepseek-harness', 'opencode', 'gemini-cli', 'github-copilot-cli', ...HOME_FOUR]
  it('ACP worker and reviewer are unverified because only contract tests ran, except where a real-account record stands: OpenCode (R3, 2026-12-11) and Antigravity (2026-12-10 as worker, 2027-01-02 as reviewer and coordinator)', () => {
    for (const id of ACP) {
      const c = catalogEntry(id)!.capabilities
      const real = id === 'google-antigravity' || id === 'opencode'
      if (real) expect(c.roles.worker.status).toBe('supported')
      else expect(c.roles.worker).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      if (real) expect(c.roles.reviewer.status).toBe('supported')
      else expect(c.roles.reviewer).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      if (real) expect(c.roles.coordinator.status).toBe('supported')
      else if (id === 'github-copilot-cli' || TERMINAL_CONTRACT.includes(id)) expect(c.roles.coordinator).toMatchObject({ status: 'unverified', reason: 'terminal sessions only; contract tests only' })
      else expect(c.roles.coordinator.reason).toBe('no terminal session: this agent coordinates from a chat session')
      expect(c.filesystemIsolation).toMatchObject({ status: 'unverified', value: 'none', reason: 'not run' })
    }
  })
  it('every ACP entry and a custom one may coordinate from a chat, unverified but for Antigravity; Claude and Codex may not; only Antigravity\'s, OpenCode\'s and Copilot\'s Astera tools are supported', () => {
    for (const [id, c] of [...ACP.map(id => [id, catalogEntry(id)!.capabilities] as const), ['ext_0123abcd', customEntry('ext_0123abcd', 'Mine').capabilities] as const]) {
      if (id === 'pi') continue
      expect(c.chatCoordinator.status, id).toBe(id === 'google-antigravity' ? 'supported' : 'unverified')
      expect(c.mcp.status, id).toBe(['google-antigravity', 'opencode', 'github-copilot-cli'].includes(id) ? 'supported' : 'unverified')
    }
    for (const id of ['claude', 'codex']) expect(catalogEntry(id)!.capabilities.chatCoordinator.status).toBe('unsupported')
  })
  it('a chat coordinator and the Astera tools rest on the contract suite for every ACP agent; OpenCode\'s tools also on the chat coordinator real run, Copilot\'s on its own, and both of Antigravity\'s on its own', () => {
    for (const [id, c] of [...ACP.map(id => [id, catalogEntry(id)!.capabilities] as const), ['ext_0123abcd', customEntry('ext_0123abcd', 'Mine').capabilities] as const]) {
      if (id === 'pi') continue
      if (id !== 'google-antigravity') expect(c.chatCoordinator, id).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      for (const cap of [c.chatCoordinator, c.mcp]) expect(cap.evidence?.some(e => e.ref === 'src/core/orchestration/collabContract.test.ts'), id).toBe(true)
      if (!['google-antigravity', 'opencode', 'github-copilot-cli'].includes(id)) expect(c.mcp, id).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    }
    const real = catalogEntry('opencode')!.capabilities.mcp.evidence!.filter(e => e.kind === 'real-account')
    expect(real).toHaveLength(1)
    expect(real[0]).toMatchObject({ date: '2026-12-15', version: '2.5.1', platform: 'win32' })
    expect(real[0].ref).toContain('acp_2ffbb78430eb')
  })
  // pi-acp takes the list of MCP servers and hands Pi none of it (its README)
  it('a Pi chat has no Astera tools, so it coordinates nothing from one', () => {
    const c = catalogEntry('pi')!.capabilities
    for (const cap of [c.mcp, c.chatCoordinator]) expect(cap).toMatchObject({ status: 'unsupported', reason: 'the adapter Pi speaks ACP through hands it no MCP server' })
  })
  const S5_REF = 'S5 real run 2026-12-10, acp_d3fdebad10f8'
  const NOT_ANTIGRAVITY = ACP.filter(id => id !== 'google-antigravity')
  it("an ACP agent's interactive role is unverified with contract tests only, except Antigravity's, OpenCode's and Copilot's", () => {
    // OpenCode's conversation was seen in R3 run D (2026-12-11), so it is supported too
    expect(catalogEntry('opencode')!.capabilities.roles.interactive.status).toBe('supported')
    expect(customEntry('ext_0123abcd', 'Mine').capabilities.roles.interactive).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
  })
  it('structuredChat, configOptions and resume are unverified with contract tests only for ACP agents but Antigravity, OpenCode and Copilot (structuredChat), and every custom agent', () => {
    for (const c of [...NOT_ANTIGRAVITY.filter(id => id !== 'opencode' && id !== 'github-copilot-cli').map(id => catalogEntry(id)!.capabilities), customEntry('ext_0123abcd', 'Mine').capabilities]) {
      expect(c.roles.interactive.status).toBe('unverified')
      expect(c.structuredChat).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      expect(c.configOptions).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      expect(c.resume).toMatchObject({ status: 'unverified', reason: 'contract tests only', value: 'native' })
      for (const k of ['streaming', 'toolCalls', 'permission'] as const) expect(c[k].status).not.toBe('supported')
    }
  })
  it('step 8: model, thought level, mode and attachments of the agent chat (R8 real check, 2026-12-12)', () => {
    const real = (c: Capability<unknown>) => c.evidence?.filter(e => e.kind === 'real-account') ?? []
    const agy = catalogEntry('google-antigravity')!.capabilities
    const oc = catalogEntry('opencode')!.capabilities
    // thought level: only an agent measured to offer one; mode: a new real record on top of S5's
    expect(agy.reasoningSelection.status).toBe('supported')
    expect(real(agy.reasoningSelection)).toContainEqual(expect.objectContaining({ ref: expect.stringContaining('acp_35ff47e1e032'), date: '2026-12-12', version: '1.5.29', platform: 'win32' }))
    expect(real(agy.configOptions)).toContainEqual(expect.objectContaining({ ref: expect.stringContaining('acp_35ff47e1e032'), date: '2026-12-12' }))
    // one model only on that day: its choice was exercised on 2027-01-02, when two were offered
    expect(real(agy.modelSelection).map(e => e.date)).toEqual(['2027-01-02'])
    // OpenCode was measured: no thought_level option, and the reason names the measurement
    expect(oc.reasoningSelection.status).toBe('unsupported')
    expect(oc.reasoningSelection.reason).toContain('OpenCode 2.5.1')
    expect(oc.reasoningSelection.reason).toContain('2026-12-12')
    expect(oc.modelSelection.status).toBe('supported')
    expect(real(oc.modelSelection)).toContainEqual(expect.objectContaining({ ref: expect.stringContaining('acp_6680e2f9733f'), date: '2026-12-12', version: '2.5.1', platform: 'win32' }))
    expect(real(oc.configOptions)).toContainEqual(expect.objectContaining({ ref: expect.stringContaining('acp_6680e2f9733f'), date: '2026-12-12' }))
    // every other ACP agent and a custom one: implemented, contract tests only; nothing reasons
    for (const c of [...['deepseek-harness', 'gemini-cli', 'github-copilot-cli', ...HOME_FOUR].map(id => catalogEntry(id)!.capabilities), customEntry('ext_0123abcd', 'Mine').capabilities]) {
      expect(c.modelSelection).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      expect(c.attachments).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      // nobody measured these: the chat draws a thought level row when the agent offers one, so implemented and unverified
      expect(c.reasoningSelection).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    }
    // attachments: nothing was sent in the real check, so its records are of other days (Antigravity's 2027-01-02) or none
    expect(real(agy.attachments).map(e => e.date)).toEqual(['2027-01-02'])
    expect(oc.attachments.status).toBe('unverified')
    expect(real(oc.attachments)).toEqual([])
    // native entries are unchanged
    for (const id of ['claude', 'codex']) expect(catalogEntry(id)!.capabilities.attachments.status).toBe('unsupported')
  })
  it("Antigravity's conversation-session capabilities are supported on the 2026-12-10 real-account run", () => {
    const c = catalogEntry('google-antigravity')!.capabilities
    for (const cap of [c.roles.interactive, c.structuredChat, c.streaming, c.toolCalls, c.permission, c.configOptions, c.resume]) {
      expect(cap.status).toBe('supported')
      expect(cap.evidence).toContainEqual(expect.objectContaining({
        kind: 'real-account', ref: S5_REF, date: '2026-12-10', version: '1.5.27', platform: 'win32',
      }))
    }
    expect(c.resume.value).toBe('native')
  })
  it("Antigravity's interactive role rests on exactly two real-account records: the S5 conversation and the S5c one opened from the account list", () => {
    const real = catalogEntry('google-antigravity')!.capabilities.roles.interactive.evidence!.filter(e => e.kind === 'real-account')
    expect(real).toHaveLength(2)
    expect(real).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: S5_REF, version: '1.5.27', date: '2026-12-10', platform: 'win32' }),
      expect.objectContaining({ ref: 'S5c real run 2026-12-11, opened from the account list, acp_b2cbf3a26081', version: '1.5.28', date: '2026-12-11', platform: 'win32' }),
    ]))
  })
  // The real check with a Google account (2027-01-02): what it showed, and nothing it did not
  it('Antigravity is supported for what the 2027-01-02 run showed, and no more', () => {
    const c = catalogEntry('google-antigravity')!.capabilities
    for (const shown of [c.roles.coordinator, c.roles.reviewer, c.chatCoordinator, c.mcp, c.attachments, c.cancel, c.modelSelection]) {
      expect(shown.status).toBe('supported')
      expect(shown.evidence).toContainEqual(expect.objectContaining({ kind: 'real-account', date: '2027-01-02', version: '1.6.7', platform: 'win32' }))
    }
    for (const not of [c.limitResume, c.accountSelection, c.filesystemIsolation]) {
      expect(not.status).toBe('unverified')
      expect((not.evidence ?? []).some(e => e.kind === 'real-account')).toBe(false)
    }
  })
  it('only OpenCode and Antigravity have a real cancel record', () => {
    for (const id of ['opencode', 'google-antigravity']) expect(catalogEntry(id)!.capabilities.cancel.status, id).toBe('supported')
    expect(catalogEntry('gemini-cli')!.capabilities.cancel).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
  })
  it('native non-role capabilities follow the baseline', () => {
    for (const id of ['claude', 'codex']) {
      const c = catalogEntry(id)!.capabilities
      for (const k of ['structuredChat', 'streaming', 'toolCalls', 'permission', 'resume', 'accountRolling', 'cancel', 'modelSelection', 'filesystemIsolation', 'accountSelection', 'mcp'] as const) {
        expect(c[k].status).toBe('supported')
      }
      expect(c.resume.value).toBe('native')
      expect(c.fork.status).toBe('unsupported')
    }
    expect(catalogEntry('claude')!.capabilities.usage).toMatchObject({ status: 'supported', value: 'reported' })
    expect(catalogEntry('codex')!.capabilities.usage).toMatchObject({ status: 'unsupported', value: 'unavailable' })
  })
  it('terminalSession is supported for antigravity: the contract records and the 2026-12-11 real-account records (S5b, and S5c from the account list)', () => {
    const t = catalogEntry('google-antigravity')!.capabilities.terminalSession
    expect(t.status).toBe('supported')
    expect(t.evidence!.map(e => e.ref)).toContain('src/host/agentTerminals.test.ts')
    expect(t.evidence!.filter(e => e.kind === 'real-account')).toEqual([
      expect.objectContaining({ ref: 'S5b real run 2026-12-11, agt_beb2ddbce382, agt_3643a3510b2e', version: '1.5.28', date: '2026-12-11', platform: 'win32' }),
      expect.objectContaining({ ref: 'S5c real run 2026-12-11, opened from the account list, agt_3819206b0376', version: '1.5.28', date: '2026-12-11', platform: 'win32' }),
    ])
  })
  it('terminalSession is supported for opencode: the contract records and the 2026-12-11 real-account records (S5b, and S5c from the account list)', () => {
    const t = catalogEntry('opencode')!.capabilities.terminalSession
    expect(t.status).toBe('supported')
    expect(t.evidence!.map(e => e.ref)).toContain('src/host/agentTerminals.test.ts')
    expect(t.evidence!.filter(e => e.kind === 'real-account')).toEqual([
      expect.objectContaining({ ref: 'S5b real run 2026-12-11, agt_4c7fea8f3af5, agt_87f47cdef06e', version: '1.19.6', date: '2026-12-11', platform: 'win32' }),
      expect.objectContaining({ ref: 'S5c real run 2026-12-11, opened from the account list, agt_1bc13b71c4e4', version: '1.19.6', date: '2026-12-11', platform: 'win32' }),
      expect.objectContaining({ ref: 'R3 real run 2026-12-11, run_c7709459e8372639, agt_078037eaa1c0', version: '2.5.1', date: '2026-12-11', platform: 'win32' }),
    ])
  })
  // Final review, Task 10 minor: principle 1. Claude and Codex terminals are the native ones; the capability is only the
  // agents Astera opens in a terminal of their own, and must never leak onto the two providers
  it('terminalSession is unsupported for claude and codex', () => {
    for (const id of ['claude', 'codex']) expect(catalogEntry(id)!.capabilities.terminalSession.status, id).toBe('unsupported')
  })

  // The real check with a GitHub account on Copilot Free (2026-12-17): what it showed, and nothing it did not
  it('copilot is supported for what a real GitHub account showed, and no more', () => {
    const c = catalogEntry('github-copilot-cli')!.capabilities
    for (const shown of [c.roles.interactive, c.structuredChat, c.terminalSession, c.toolCalls, c.permission, c.mcp, c.accountSelection]) {
      expect(shown.status).toBe('supported')
      expect(shown.evidence).toContainEqual(expect.objectContaining({ kind: 'real-account', date: '2026-12-17', version: '1.0.128', platform: 'win32' }))
    }
    for (const not of [c.roles.coordinator, c.roles.worker, c.roles.reviewer, c.streaming, c.resume, c.cancel, c.modelSelection, c.chatCoordinator]) {
      expect(not.status).not.toBe('supported')
      expect((not.evidence ?? []).some(e => e.kind === 'real-account')).toBe(false)
    }
  })
  it('terminalSession is unverified for deepseek-harness, on contract records of dsh-tui, and unsupported for gemini-cli', () => {
    expect(catalogEntry('deepseek-harness')!.capabilities.terminalSession.status).toBe('unverified')
    expect((catalogEntry('deepseek-harness')!.capabilities.terminalSession.evidence ?? []).map(e => e.kind)).not.toContain('real-account')
    expect(catalogEntry('gemini-cli')!.capabilities.terminalSession.status).toBe('unsupported')
    expect(customEntry('ext_0123abcd', 'Mine').capabilities.terminalSession.status).toBe('unsupported')
  })
  it('limitResume is unverified with the preview reason for google-antigravity', () => {
    expect(catalogEntry('google-antigravity')!.capabilities.limitResume).toMatchObject({
      status: 'unverified',
      reason: 'Preview: Antigravity terminal sessions; a resume through a real reset is not observed yet',
    })
    expect(catalogEntry('google-antigravity')!.capabilities.limitResume.evidence?.some(e => e.kind === 'contract')).toBe(true)
  })
  it('limitResume is unsupported for OpenCode and the other ACP agents', () => {
    for (const id of ['opencode', 'deepseek-harness', 'gemini-cli', 'github-copilot-cli', ...HOME_FOUR]) {
      expect(catalogEntry(id)!.capabilities.limitResume, id).toMatchObject({ status: 'unsupported', reason: 'the agent reports no quota' })
    }
    expect(customEntry('ext_0123abcd', 'Mine').capabilities.limitResume.status).toBe('unsupported')
  })
  it('a terminal session of the four added on 2026-12-17 is unverified: only their own programs on a local model were run', () => {
    for (const id of HOME_FOUR) {
      const t = catalogEntry(id)!.capabilities.terminalSession
      expect(t, id).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
      expect(t.evidence!.map(e => e.ref), id).toContain('src/host/agentTerminals.test.ts')
    }
  })
  it('accountSelection is unverified for google-antigravity, the four added on 2026-12-17 and DeepSeek Harness, whose accounts have no real sign-in on record, and unsupported for the other ACP agents', () => {
    for (const id of ['google-antigravity', ...HOME_FOUR, 'deepseek-harness']) {
      const c = catalogEntry(id)!.capabilities.accountSelection
      expect(c.status, id).toBe('unverified')
      expect(c.evidence!.map(e => e.ref), id).toContain('src/main/agentAccounts.test.ts')
      expect(c.evidence!.every(e => e.kind === 'contract'), id).toBe(true)
    }
    for (const id of ['opencode', 'gemini-cli']) expect(catalogEntry(id)!.capabilities.accountSelection.status, id).toBe('unsupported')
  })
  it('limitResume is supported for claude and codex', () => {
    for (const id of ['claude', 'codex']) expect(catalogEntry(id)!.capabilities.limitResume.status, id).toBe('supported')
  })
  // Measured 2026-12-18 on a local model, each as a worker: no vendor account, so none of them is more than unverified
  it('says Copilot, Grok Build, Qwen Code and Pi report what they use, and Kimi Code does not', () => {
    for (const id of ['github-copilot-cli', 'grok-build', 'qwen-code', 'pi']) expect(catalogEntry(id)!.capabilities.usage, id).toMatchObject({ status: 'unverified', value: 'reported' })
    for (const id of ['kimi-code', 'google-antigravity', 'deepseek-harness', 'gemini-cli']) expect(catalogEntry(id)!.capabilities.usage, id).toMatchObject({ status: 'unsupported', value: 'unavailable' })
  })
  // Ruling 31: the Model Profile Gate passed in real runs (task-12-run-report.md, Runs 1-4 of 2026-12-13), so OpenCode's
  // model profiles and its usage carry real-account records beside their contract rows, and statusFrom makes them supported
  it('model profiles and usage: the 2026-12-13 Runs 1-4 are real-account records beside the contract rows', () => {
    const oc = catalogEntry('opencode')!
    for (const cap of ['modelProfiles', 'usage'] as const) {
      const evidence = oc.capabilities[cap].evidence!
      const real = evidence.filter(e => e.kind === 'real-account')
      expect(real.length, cap).toBeGreaterThan(0)
      for (const e of real) expect(e, cap).toMatchObject({ date: '2026-12-13', platform: 'win32' })
      expect(real.some(e => e.version === '2.5.1'), cap).toBe(true)
      expect(real.map(e => e.ref).join(' '), cap).toMatch(/Run 1/)
      // the contract rows stay
      expect(evidence.some(e => e.kind === 'contract'), cap).toBe(true)
    }
    const refs = (cap: 'modelProfiles' | 'usage'): string => oc.capabilities[cap].evidence!.filter(e => e.kind === 'real-account').map(e => e.ref).join(' ')
    for (const said of ['acp_1e59235aa853', 'acp_e9dbdd21813e', 'acp_7655940addbb', 'agt_563e21688614']) expect(refs('modelProfiles'), said).toContain(said)
    expect(refs('usage')).toContain('job_4b0f14bf8dc506ff')
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'evidence.ts'), 'utf8')
    const comment = src.slice(src.indexOf('// Model profiles (Ollama) for OpenCode'), src.indexOf("agentId: 'opencode', capability: 'modelProfiles'"))
    expect(comment).toContain('Runs 1-4')
    expect(comment).not.toContain('still lacks')
  })
  it('model profiles: OpenCode only, supported; its usage is the reported kind, also supported', () => {
    const oc = catalogEntry('opencode')!
    expect(oc.modelProviderHints).toEqual(['ollama'])
    expect(oc.capabilities.modelProfiles.status).toBe('supported')
    expect(oc.capabilities.modelProfiles.evidence!.map(e => e.ref)).toEqual(expect.arrayContaining(['src/core/modelProfiles/store.test.ts', 'src/core/modelProfiles/start.test.ts', 'src/host/agentTerminals.test.ts', 'src/host/acpSessions.test.ts']))
    expect(oc.capabilities.usage).toMatchObject({ status: 'supported', value: 'reported' })
    expect(oc.capabilities.usage.evidence!.map(e => e.ref)).toEqual(expect.arrayContaining(['src/core/modelProfiles/usage.test.ts', 'src/core/agentHistory/opencodeUsage.test.ts']))
    for (const id of ['claude', 'codex', 'google-antigravity', 'deepseek-harness', 'gemini-cli', 'github-copilot-cli', ...HOME_FOUR]) {
      expect(catalogEntry(id)!.capabilities.modelProfiles.status, id).toBe('unsupported')
    }
    expect(customEntry('ext_0123abcd', 'Mine').capabilities.modelProfiles.status).toBe('unsupported')
  })
  it('claude and codex keep every capability they had', () => {
    for (const id of ['claude', 'codex']) {
      const { modelProfiles, ...rest } = catalogEntry(id)!.capabilities
      expect(modelProfiles).toEqual({ status: 'unsupported' })
      expect(Object.keys(rest).sort()).toEqual(['accountRolling', 'accountSelection', 'attachments', 'cancel', 'chatCoordinator', 'configOptions', 'filesystemIsolation', 'fork', 'limitResume', 'mcp', 'modelSelection', 'permission', 'reasoningSelection', 'remote', 'resume', 'roles', 'streaming', 'structuredChat', 'terminalSession', 'toolCalls', 'usage'])
    }
  })
  it('every entry has exactly the contract capability keys', () => {
    const keys = ['accountRolling', 'accountSelection', 'attachments', 'cancel', 'chatCoordinator', 'configOptions', 'filesystemIsolation', 'fork', 'limitResume', 'mcp', 'modelProfiles', 'modelSelection', 'permission', 'reasoningSelection', 'remote', 'resume', 'roles', 'streaming', 'structuredChat', 'terminalSession', 'toolCalls', 'usage']
    for (const e of BUILTIN_CATALOG) expect(Object.keys(e.capabilities).sort()).toEqual(keys)
  })
})

describe('statusFrom', () => {
  const contract = { kind: 'contract' as const, ref: 't', date: '2026-12-09' }
  const realRec = { kind: 'real-account' as const, ref: 'r', date: '2026-12-09' }
  it('derives the status from implementation and evidence only', () => {
    expect(statusFrom(false, [])).toEqual({ status: 'unsupported' })
    expect(statusFrom(true, [])).toEqual({ status: 'unverified', reason: 'not run' })
    expect(statusFrom(true, [contract])).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    expect(statusFrom(true, [contract, realRec]).status).toBe('supported')
  })
})

describe('customEntry', () => {
  it('is a preview custom ACP entry built like the others, with generic contract evidence', () => {
    const e = customEntry('ext_0123abcd', 'Mine')
    expect(e).toMatchObject({ id: 'custom.ext_0123abcd', name: 'Mine', kind: 'acp', source: 'custom', stage: 'preview' })
    expect(e.presetKey).toBeUndefined()
    expect(e.upstream).toBeUndefined()
    expect(e.capabilities.roles.worker).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    expect(e.capabilities.roles.reviewer).toMatchObject({ status: 'unverified', reason: 'contract tests only' })
    expect(e.capabilities.roles.coordinator.status).toBe('unsupported')
    expect(e.capabilities.roles.interactive.status).toBe('unverified')
    expect(e.capabilities.roles.coordinator.reason).toBe(catalogEntry('gemini-cli')!.capabilities.roles.coordinator.reason)
    expect(customEntry('custom.ext_0123abcd', 'Mine').id).toBe('custom.ext_0123abcd')
  })
  it('pins the official install commands of the ACP entries', () => {
    const g = (id: string) => catalogEntry(id)!.install
    expect(g('google-antigravity')).toEqual({ docs: 'https://antigravity.google/docs/getting-started/', commands: {
      win32: 'irm https://antigravity.google/cli/install.ps1 | iex',
      darwin: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      linux: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' } })
    expect(g('opencode')).toEqual({ docs: 'https://opencode.ai/docs', commands: {
      win32: 'npm install -g @opencode/cli', darwin: 'curl -fsSL https://opencode.ai/v2/install | bash', linux: 'curl -fsSL https://opencode.ai/v2/install | bash' } })
    const npm = (pkg: string) => ({ win32: `npm install -g ${pkg}`, darwin: `npm install -g ${pkg}`, linux: `npm install -g ${pkg}` })
    expect(g('gemini-cli')).toEqual({ docs: 'https://github.com/google-gemini/gemini-cli', commands: npm('@google/gemini-cli') })
    expect(g('github-copilot-cli')).toEqual({ docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/install-copilot-cli', commands: npm('@github/copilot') })
    expect(g('deepseek-harness')).toEqual({ docs: 'https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md', commands: npm('@deepseek-ai/dsh') })
    expect(g('grok-build')).toEqual({ docs: 'https://x.ai/cli', commands: {
      win32: 'irm https://x.ai/cli/install.ps1 | iex', darwin: 'curl -fsSL https://x.ai/cli/install.sh | bash', linux: 'curl -fsSL https://x.ai/cli/install.sh | bash' } })
    expect(g('kimi-code')).toEqual({ docs: 'https://moonshotai.github.io/kimi-code/', commands: {
      win32: 'irm https://code.kimi.ai/kimi-code/install.ps1 | iex', darwin: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash', linux: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash' } })
    expect(g('qwen-code')).toEqual({ docs: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview', commands: npm('@qwen-code/qwen-code@latest') })
    expect(g('pi')).toEqual({ docs: 'https://pi.dev', commands: {
      win32: 'irm https://pi.dev/install.ps1 | iex', darwin: 'curl -fsSL https://pi.dev/install.sh | sh', linux: 'curl -fsSL https://pi.dev/install.sh | sh' } })
    expect(catalogEntry('claude')!.install).toBeUndefined()
    expect(catalogEntry('codex')!.install).toBeUndefined()
  })
  it('gives the command of this platform only, and the docs alone where there is none', () => {
    expect(installGuideFor(catalogEntry('opencode')!, 'win32')).toEqual({ docs: 'https://opencode.ai/docs', command: 'npm install -g @opencode/cli' })
    expect(installGuideFor(catalogEntry('opencode')!, 'freebsd')).toEqual({ docs: 'https://opencode.ai/docs' })
    expect(installGuideFor(catalogEntry('claude')!, 'win32')).toBeUndefined()
  })
})

// Provider plugin SDK §7: a declared agent's row, its roles the plugin's claim narrowed by the sides it has
describe('declaredEntry and orphanEntry', () => {
  const MOCK = {
    id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive', 'worker', 'reviewer', 'coordinator'],
    install: { docs: 'https://example.com/mock', command: { win32: 'npm i -g mock-agent' } },
    acp: { args: ['acp'] },
    terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'osc7501' },
    account: { homeEnv: 'MOCK_HOME', secretFiles: ['auth.json'], secretDirs: [], clearEnv: [], signIn: { in: 'session' } }
  }
  const row = (agent: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', installedAt: 1,
    permissions: ['agents.register'], contributes: { commands: [], panels: [], agents: [agent] }, ...over
  })
  const declared = (agent: Record<string, unknown>, over: Record<string, unknown> = {}): DeclaredAgent => declaredAgentsOf({ plugins: [row(agent, over)] }).agents[0]
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('is a plugin row keyed by the declaration, every capability it has unverified', () => {
    const e = declaredEntry(declared(MOCK))
    expect(e).toMatchObject({ id: '@acme/mock-agents:mock', name: 'Mock Agent', kind: 'plugin', source: 'plugin', publisher: 'Acme', stage: 'preview' })
    expect(e.install).toEqual({ docs: 'https://example.com/mock', commands: { win32: 'npm i -g mock-agent' } })
    expect(e.notice).toBeUndefined()
    const statuses = [...Object.values(e.capabilities.roles), ...Object.entries(e.capabilities).filter(([k]) => k !== 'roles').map(([, v]) => v)].map((c) => (c as { status: string }).status)
    expect(statuses).not.toContain('supported')
    for (const k of ['structuredChat', 'terminalSession', 'mcp', 'chatCoordinator', 'cancel', 'accountSelection'] as const) expect(e.capabilities[k].status, k).toBe('unverified')
    for (const role of ROLES) expect(e.capabilities.roles[role].status, role).toBe('unverified')
    for (const k of ['usage', 'accountRolling', 'modelProfiles', 'limitResume'] as const) expect(e.capabilities[k]).toMatchObject({ status: 'unsupported', reason: 'declared by a plugin' })
  })

  it('works and reviews only from a chat side, and coordinates from a terminal only when its status is OSC 7501', () => {
    const term = declared({ ...MOCK, acp: undefined, account: undefined })
    const e = declaredEntry(term)
    expect(e.capabilities.roles.interactive.status).toBe('unverified')
    expect(e.capabilities.roles.worker.status).toBe('unsupported')
    expect(e.capabilities.roles.reviewer.status).toBe('unsupported')
    expect(e.capabilities.roles.coordinator.status).toBe('unverified')
    expect(e.capabilities.chatCoordinator.status).toBe('unsupported')
    expect(e.capabilities.structuredChat.status).toBe('unsupported')
    expect(e.capabilities.accountSelection.status).toBe('unsupported')
    const quiet = declaredEntry(declared({ ...MOCK, terminal: { ...MOCK.terminal, status: 'none' } }))
    expect(quiet.capabilities.roles.coordinator.status).toBe('unsupported')
    // Its chat still coordinates
    expect(quiet.capabilities.chatCoordinator.status).toBe('unverified')
    const chatOnly = declaredEntry(declared({ ...MOCK, terminal: undefined }))
    expect(chatOnly.capabilities.terminalSession.status).toBe('unsupported')
    expect(chatOnly.capabilities.roles.worker.status).toBe('unverified')
  })

  it('takes no role the plugin does not claim', () => {
    const e = declaredEntry(declared({ ...MOCK, roles: ['interactive'] }))
    for (const role of ['worker', 'reviewer', 'coordinator'] as const) expect(e.capabilities.roles[role].status, role).toBe('unsupported')
    expect(e.capabilities.chatCoordinator.status).toBe('unsupported')
  })

  it('asleep, takes no role and says why', () => {
    const e = declaredEntry(declared(MOCK, { enabled: false }))
    expect(e.notice).toBe('Mock Agents is turned off')
    for (const role of ROLES) expect(e.capabilities.roles[role]).toMatchObject({ status: 'unsupported', reason: 'Mock Agents is turned off' })
  })

  it('an orphan row takes no role, with the reason', () => {
    const e = orphanEntry('@acme/gone:mock', 'Mock Agent')
    expect(e).toMatchObject({ id: '@acme/gone:mock', name: 'Mock Agent', kind: 'plugin', source: 'plugin', notice: 'the plugin that adds it is not installed' })
    for (const role of ROLES) expect(e.capabilities.roles[role]).toMatchObject({ status: 'unsupported', reason: 'the plugin that adds it is not installed' })
  })

  it('agentEntry finds a built-in id, then a declared key, then nothing', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [row(MOCK)] }))
    expect(agentEntry('opencode')?.id).toBe('opencode')
    expect(agentEntry('@acme/mock-agents:mock')?.kind).toBe('plugin')
    expect(agentEntry('@acme/mock-agents:other')).toBeUndefined()
  })
})

import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { NONE_FOUND } from '../../../core/agents/detect'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import {
  PICK_KIND_LABEL,
  sessionPickGroups, pickValue, pickOfValue, pickAfterKindSwitch, defaultAgentPick, pickUsageSummary, loadAgentPickData, untrustedIds,
  hasAgentToUse, hasPickableAgent, pickableAtOnce, pickableIds, type PickGroup
} from './sessionPick'

const CLAUDE = { id: 'a1', label: 'Work', provider: 'claude' as const }
const CODEX = { id: 'a2', label: 'Codex main', provider: 'codex' as const }
const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const AGY2 = { id: 'ext_0000000b', name: 'Antigravity (work)', command: 'agy', args: ['acp'] }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
const COPILOT = { id: 'ext_0000000d', name: 'Copilot', command: 'copilot', args: ['--acp'], preset: 'copilot' as const }
const GEMINI = { id: 'ext_00000010', name: 'Gemini', command: 'gemini', args: ['--acp'], preset: 'gemini' as const }
const HIDDEN = { ...OC, id: 'ext_0000000e', hidden: true }
const DET = { presets: { ...NONE_FOUND, antigravity: { found: true, path: 'x' } }, commandExists: {}, searchedAt: null }

const base = {
  accounts: [CLAUDE, CODEX], regs: [AGY, AGY2, OC, COPILOT, GEMINI, HIDDEN], commandExists: {}, usage: {},
  now: Date.parse('2026-12-11T03:05:00Z'), terminalAgents: true, chatAccounts: true, chatAgents: true
}
const ids = (gs: PickGroup[]) => gs.map((g) => [g.kind, g.items.map((i) => i.pick.id)])

describe('sessionPick', () => {
  it('lists Grok Build, Kimi Code, Qwen Code and Pi after Copilot, each a group with its name', () => {
    const more = (['pi', 'qwen', 'kimi', 'grok'] as const).map((preset, i) => ({ id: `ext_0000002${i}`, name: preset, command: preset, args: [], preset }))
    for (const sessionKind of ['terminal', 'chat'] as const)
      expect(sessionPickGroups({ ...base, regs: [OC, COPILOT, ...more], sessionKind }).slice(2).map((g) => g.kind)).toEqual(['copilot', 'grok', 'kimi', 'qwen', 'pi', 'opencode'])
    expect([PICK_KIND_LABEL.grok, PICK_KIND_LABEL.kimi, PICK_KIND_LABEL.qwen, PICK_KIND_LABEL.pi]).toEqual(['Grok Build', 'Kimi Code', 'Qwen Code', 'Pi'])
  })
  it('terminal lists Claude, Codex, Antigravity(Gemini), Copilot and OpenCode in that order', () => {
    expect(ids(sessionPickGroups({ ...base, sessionKind: 'terminal' }))).toEqual([['claude', ['a1']], ['codex', ['a2']], ['antigravity', ['ext_0000000a', 'ext_0000000b']], ['copilot', ['ext_0000000d']], ['opencode', ['ext_0000000c']]])
    expect(sessionPickGroups({ ...base, sessionKind: 'terminal' })[2].items.map((i) => i.name)).toEqual(['Antigravity', 'Antigravity (work)'])
  })
  it('chat lists every registration, the others under custom; a custom agent is chat only; hidden is never listed', () => {
    expect(ids(sessionPickGroups({ ...base, sessionKind: 'chat' }))).toEqual([['claude', ['a1']], ['codex', ['a2']], ['antigravity', ['ext_0000000a', 'ext_0000000b']], ['copilot', ['ext_0000000d']], ['opencode', ['ext_0000000c']], ['custom', ['ext_00000010']]])
  })
  it('a registration whose command is missing is listed disabled with the missing marker', () => {
    const item = sessionPickGroups({ ...base, sessionKind: 'terminal', commandExists: { ext_0000000a: false } })[2].items[0]
    expect(item).toMatchObject({ disabled: true, missing: true })
  })
  it("with the Host's acp-sessions off no agent item is listed and the account groups are unchanged", () => {
    const off = { ...base, terminalAgents: false, chatAgents: false }
    expect(ids(sessionPickGroups({ ...off, sessionKind: 'terminal' }))).toEqual([['claude', ['a1']], ['codex', ['a2']]])
    expect(ids(sessionPickGroups({ ...off, sessionKind: 'chat' }))).toEqual([['claude', ['a1']], ['codex', ['a2']]])
  })
  it('chat without the proc family lists agents only', () => {
    expect(ids(sessionPickGroups({ ...base, sessionKind: 'chat', chatAccounts: false })).map(([k]) => k)).toEqual(['antigravity', 'copilot', 'opencode', 'custom'])
  })
  it('an Antigravity item carries its usage view; another agent none', () => {
    const usage = { ext_0000000a: { buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' } }, checkedAt: '2026-12-11T03:00:00.000Z' } }
    const gs = sessionPickGroups({ ...base, sessionKind: 'terminal', usage })
    expect(gs[2].items[0].usage).toEqual({ checkedAt: '2026-12-11T03:00:00.000Z', buckets: [{ name: 'gemini-weekly', reset: false, remainingPercent: 86, resetTime: '2026-12-17T01:34:40Z' }] })
    expect(gs[3].items[0].usage).toBeNull()
  })
  it('pickValue and pickOfValue round-trip; anything else is null', () => {
    expect(pickOfValue(pickValue({ kind: 'agent', id: 'ext_0000000a' }))).toEqual({ kind: 'agent', id: 'ext_0000000a' })
    expect(pickValue({ kind: 'account', id: 'a1' })).toBe('account:a1')
    for (const v of ['', 'x', 'agent:', 'other:a1']) expect(pickOfValue(v)).toBeNull()
  })
  it('switching to terminal with a custom agent picked falls back to the first account', () => {
    const term = sessionPickGroups({ ...base, sessionKind: 'terminal' })
    expect(pickAfterKindSwitch({ kind: 'agent', id: 'ext_00000010' }, term)).toEqual({ kind: 'account', id: 'a1' })
    expect(pickAfterKindSwitch({ kind: 'agent', id: 'ext_0000000a' }, term)).toEqual({ kind: 'agent', id: 'ext_0000000a' })
    const noAccounts = sessionPickGroups({ ...base, sessionKind: 'chat', chatAccounts: false })
    expect(pickAfterKindSwitch({ kind: 'account', id: 'a1' }, noAccounts)).toEqual({ kind: 'agent', id: 'ext_0000000a' })
    expect(pickAfterKindSwitch({ kind: 'agent', id: 'ext_0000000a' }, sessionPickGroups({ ...base, sessionKind: 'terminal', commandExists: { ext_0000000a: false } }))).toEqual({ kind: 'account', id: 'a1' })
    expect(pickAfterKindSwitch(null, [])).toBeNull()
  })
  it("defaultAgentPick uses the folder's agent only for its kind and while it is listed and can start", () => {
    const term = sessionPickGroups({ ...base, sessionKind: 'terminal' })
    expect(defaultAgentPick({ id: 'ext_0000000a', kind: 'terminal' }, 'terminal', term)).toEqual({ kind: 'agent', id: 'ext_0000000a' })
    expect(defaultAgentPick({ id: 'ext_0000000a', kind: 'chat' }, 'terminal', term)).toBeNull()
    expect(defaultAgentPick({ id: 'ext_000000ff', kind: 'terminal' }, 'terminal', term)).toBeNull()
    expect(defaultAgentPick({ id: 'ext_0000000e', kind: 'terminal' }, 'terminal', term)).toBeNull()
    expect(defaultAgentPick(null, 'terminal', term)).toBeNull()
  })
  it('pickUsageSummary prefers the weekly bucket and says reset for a passed one', () => {
    const v = { checkedAt: 'x', buckets: [{ name: 'gemini-daily', reset: false as const, remainingPercent: 40, resetTime: '2026-12-12T12:00:00Z' }, { name: 'gemini-weekly', reset: false as const, remainingPercent: 86, resetTime: '2026-12-17T12:00:00Z' }] }
    expect(pickUsageSummary(v)).toEqual({ key: 'session.pick.usage', params: { bucket: 'gemini-weekly', percent: 86, date: '12/17' } })
    expect(pickUsageSummary({ checkedAt: 'x', buckets: [{ name: 'gemini-weekly', reset: true }] })).toEqual({ key: 'session.pick.usageReset', params: { bucket: 'gemini-weekly' } })
    expect(pickUsageSummary(null)).toBeNull()
  })
  it('loadAgentPickData reads the registrations only after the search under way ended', async () => {
    const order: string[] = []
    const api = { agentAccounts: { state: async () => (order.push('state'), DET), refresh: async () => DET, usage: async () => (order.push('usage'), {}) }, settings: { getReviewerSettings: async () => (order.push('regs'), { reviewers: [AGY], reviewBy: null }) } }
    const d = await loadAgentPickData(api as never)
    expect(d.regs).toEqual([AGY])
    // The whole settings, for a screen that saves them back (final review I1): read after the search too
    expect(d.settings).toEqual({ reviewers: [AGY], reviewBy: null })
    expect(order[0]).toBe('state')
  })
  it('loadAgentPickData gives an empty value for a read that fails and does not reject', async () => {
    const boom = async (): Promise<never> => { throw new Error('no host') }
    const r = await loadAgentPickData({ agentAccounts: { state: boom, refresh: boom, usage: boom }, settings: { getReviewerSettings: boom } } as never)
    expect(r.regs).toEqual([])
    expect(r.settings).toBeNull()
    expect(r.usage).toEqual({})
    expect(r.detection.commandExists).toEqual({})
  })
})

describe('sessionPick untrusted marking', () => {
  it('marks an untrusted registration and keeps it selectable', () => {
    const g = sessionPickGroups({ ...base, sessionKind: 'chat', untrusted: new Set([COPILOT.id]) })
    const items = g.flatMap((x) => x.items)
    expect(items.find((i) => i.pick.id === COPILOT.id)).toMatchObject({ untrusted: true, disabled: false })
    expect(items.find((i) => i.pick.id === OC.id)?.untrusted).toBeUndefined()
  })
  it('marks nothing without a set', () => {
    const items = sessionPickGroups({ ...base, sessionKind: 'chat' }).flatMap((x) => x.items)
    expect(items.some((i) => i.untrusted === true)).toBe(false)
  })
  it('untrustedIds: the saved registrations not in trusted; nothing when the states have a problem or are unknown', () => {
    expect(untrustedIds([AGY, OC], { trusted: [AGY.id], stored: {} })).toEqual(new Set([OC.id]))
    expect(untrustedIds([AGY, OC], { trusted: [], stored: {}, problem: 'failed' })).toBeUndefined()
    expect(untrustedIds([AGY, OC], null)).toBeUndefined()
  })
  it('loadAgentPickData carries the untrusted set only when the states were read', async () => {
    const mk = (agentStates: () => Promise<unknown>) => ({
      agentAccounts: { state: async () => DET, usage: async () => ({}) },
      settings: { getReviewerSettings: async () => ({ reviewers: [AGY, OC] }), agentStates }
    }) as never
    const ok = await loadAgentPickData(mk(async () => ({ trusted: [AGY.id], stored: {} })))
    expect(ok.untrusted).toEqual(new Set([OC.id]))
    const bad = await loadAgentPickData(mk(async () => { throw new Error('x') }))
    expect(bad.untrusted).toBeUndefined()
  })
})

// The entry gate (agents screen design 4.4): the install screen covers the app only while New Session has no agent to pick,
// by the rule its list marks `missing` by. A command not known yet counts, so a registration lets a person in before the
// startup search answers.
describe('hasPickableAgent', () => {
  it('a hidden registration only: nothing to pick', () => {
    expect(hasPickableAgent([HIDDEN], {})).toBe(false)
    expect(hasPickableAgent([HIDDEN], { [HIDDEN.id]: true })).toBe(false)
  })
  it('a registration whose command is known missing: nothing to pick', () => {
    expect(hasPickableAgent([AGY], { [AGY.id]: false })).toBe(false)
    expect(hasPickableAgent([AGY, HIDDEN], { [AGY.id]: false, [HIDDEN.id]: true })).toBe(false)
  })
  it('a registration whose command is not known yet, or found: pickable', () => {
    expect(hasPickableAgent([AGY], {})).toBe(true)
    expect(hasPickableAgent([AGY], { [AGY.id]: true })).toBe(true)
    expect(hasPickableAgent([HIDDEN, OC], { [OC.id]: true })).toBe(true)
  })
  it('no registration: nothing to pick', () => {
    expect(hasPickableAgent([], {})).toBe(false)
  })
  // Final fix F15 (design 4.4: the gate and the picker decide by the same function): the picker's `missing` is pickableIds's
  it('the picker marks missing exactly what pickableIds leaves out, through that one function', () => {
    const regs = [AGY, AGY2, COPILOT, OC, GEMINI, HIDDEN]
    const commandExists = { [AGY.id]: false, [OC.id]: true, [HIDDEN.id]: true }
    const pickable = pickableIds(regs, commandExists)
    const groups = sessionPickGroups({ sessionKind: 'chat', accounts: [], regs, commandExists, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: true })
    const items = groups.flatMap((g) => g.items)
    expect(items.map((i) => i.pick.id)).toEqual([AGY.id, AGY2.id, COPILOT.id, OC.id, GEMINI.id])
    for (const i of items) expect(i.missing, i.pick.id).toBe(!pickable.has(i.pick.id))
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'sessionPick.ts'), 'utf8')
    const body = src.slice(src.indexOf('export function sessionPickGroups('), src.indexOf('export const pickValue'))
    expect(body).toContain('pickableIds(o.regs, o.commandExists)')
    expect(body).not.toContain('commandExists[')
  })
})

// Antigravity and Copilot are accounts a person adds (agentAccounts.ts), so a search that found one registers nothing: the
// gate lets a person whose only agent it is in, to add it, as it does a person with Claude installed and no account yet.
describe('hasAgentToUse', () => {
  it('is a registration to pick, or an agent with accounts found on this PC', () => {
    expect(hasAgentToUse([AGY], { ...DET, commandExists: {}, presets: NONE_FOUND })).toBe(true)
    expect(hasAgentToUse([], { ...DET, presets: { ...NONE_FOUND, antigravity: { found: true, path: '/agy' } } })).toBe(true)
    expect(hasAgentToUse([], { ...DET, presets: { ...NONE_FOUND, copilot: { found: true, path: '/copilot' } } })).toBe(true)
    expect(hasAgentToUse([], { ...DET, presets: { ...NONE_FOUND, pi: { found: true, path: '/pi' } } })).toBe(true)
    expect(hasAgentToUse([HIDDEN], { ...DET, commandExists: {}, presets: NONE_FOUND })).toBe(false)
  })
})

// Ruling R17: the entry gate's first question, asked without waiting for the startup search. Main answers its memory of
// each registration's command as it stands (agentAccounts.peek): an absolute command by its file, a bare preset name as not
// found until the search found it. Anything but a pickable answer leaves the question to the search.
describe('pickableAtOnce', () => {
  const mk = (peek: () => Promise<unknown>, regs: unknown[] = [AGY]) => {
    const state = vi.fn(() => new Promise(() => {}))
    const api = { agentAccounts: { peek, state, usage: async () => ({}) }, settings: { getReviewerSettings: async () => ({ reviewers: regs, reviewBy: null }) } }
    return { api: api as never, state }
  }
  it('an absolute command whose file is missing: not at once, and the search is not waited on', async () => {
    const { api, state } = mk(async () => ({ ...DET, commandExists: { [AGY.id]: false } }))
    expect(await pickableAtOnce(api)).toBe(false)
    expect(state).not.toHaveBeenCalled()
  })
  it('its file there: at once', async () => {
    const { api, state } = mk(async () => ({ ...DET, commandExists: { [AGY.id]: true } }))
    expect(await pickableAtOnce(api)).toBe(true)
    expect(state).not.toHaveBeenCalled()
  })
  it('a hidden registration, or none, is nothing at once', async () => {
    expect(await pickableAtOnce(mk(async () => ({ ...DET, commandExists: { [HIDDEN.id]: true } }), [HIDDEN]).api)).toBe(false)
    expect(await pickableAtOnce(mk(async () => DET, []).api)).toBe(false)
  })
  it('a read that fails counts nothing, which leaves the answer to the search', async () => {
    expect(await pickableAtOnce(mk(async () => { throw new Error('no handler') }).api)).toBe(false)
    const noSettings = { agentAccounts: { peek: async () => ({ ...DET, commandExists: { [AGY.id]: true } }) }, settings: { getReviewerSettings: async () => { throw new Error('x') } } }
    expect(await pickableAtOnce(noSettings as never)).toBe(false)
  })
})

// Provider plugin SDK §11 and the approved mockup: a plugin's agent in New Session, under its own name, in the list of
// the side it has; one that cannot start now is not offered
describe('a plugin\u2019s agents in New Session', () => {
const ACCOUNT_DECL = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn: { in: 'terminal', args: ['login'] } }
  const declaredPlugins = (): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [
      { id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [
        { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' }, account: ACCOUNT_DECL },
        { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
      ] } },
      { id: '@acme/off', displayName: 'Off', enabled: false, status: 'ready', dir: '/p/o', permissions: ['agents.register'], contributes: { agents: [{ id: 'off', name: 'Off Agent', publisher: 'Acme', command: 'off-agent', roles: ['interactive'], acp: { args: ['acp'] } }] } }
    ] }))
  const MOCK_REG = { id: 'ext_0000000f', name: '회사 Mock', command: '', args: [], plugin: '@acme/mock-agents:mock', env: [{ name: 'MOCK_HOME', secret: false as const, value: 'C:/u/.astera-agent-accounts/@acme+mock-agents+mock/a1' }] }
  const ECHO_REG = { id: 'ext_00000011', name: 'Echo Adapter', command: '', args: [], plugin: '@acme/mock-agents:echo' }
  const OFF_REG = { id: 'ext_00000012', name: 'Off Agent', command: '', args: [], plugin: '@acme/off:off' }
  const GONE_REG = { id: 'ext_00000013', name: 'Gone', command: '', args: [], plugin: '@acme/gone:sample' }
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('lists each under its agent\u2019s name, by the side it has, before the agents added by hand; never one asleep or gone', () => {
    declaredPlugins()
    const regs = [GEMINI, MOCK_REG, ECHO_REG, OFF_REG, GONE_REG]
    const chat = sessionPickGroups({ ...base, regs, sessionKind: 'chat' })
    expect(chat.slice(2).map((g) => [g.kind, g.agentId, g.name, g.items.map((i) => i.pick.id)])).toEqual([
      ['plugin', '@acme/mock-agents:mock', 'Mock Agent', ['ext_0000000f']],
      ['plugin', '@acme/mock-agents:echo', 'Echo Adapter', ['ext_00000011']],
      ['custom', undefined, undefined, ['ext_00000010']]
    ])
    // Echo has no terminal side
    const terminal = sessionPickGroups({ ...base, regs, sessionKind: 'terminal' })
    expect(terminal.slice(2).map((g) => g.agentId)).toEqual(['@acme/mock-agents:mock'])
  })

  it('says a registration with no folder of its own runs on this PC\u2019s sign-in, and carries the agent for its badge', () => {
    declaredPlugins()
    const items = sessionPickGroups({ ...base, regs: [MOCK_REG, ECHO_REG], sessionKind: 'chat' }).slice(2).map((g) => g.items[0])
    expect(items.map((i) => [i.agentId, i.pcLogin])).toEqual([['@acme/mock-agents:mock', undefined], ['@acme/mock-agents:echo', true]])
  })
})

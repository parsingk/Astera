import { readFileSync } from 'node:fs'
import { afterEach, describe, it, expect } from 'vitest'
import { reviewerSettingsOf, type ReviewerSettings } from '../../../core/settings/externalReviewers'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import { chatSignInOf, agentAccountRows, agentAccountUsage, agentColorOf, agentInUseText, agentStoreColorOf, foundAgentRows, signInWatch, withAgentHidden, writeAgentSettings, agentLoadOutcome, agentSignOutNote, hasSignInToRead } from './agentAccounts'
import { loadAgentPickData, sessionPickGroups } from './sessionPick'
import { agentChoices } from './agentHistory'
import { withReviewerAdded } from './reviewerSettingsView'
import { REVIEWER_PRESETS } from '../../../core/settings/externalReviewers'
import { commandExistsOf, NONE_FOUND } from '../../../core/agents/detect'
import type { HistoryEntry } from '../../../core/types'

const AGY = { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const }
const AGY2 = { id: 'ext_0000000b', name: 'Antigravity (work)', command: 'agy', args: ['acp'] }
const OC = { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
const COPILOT = { id: 'ext_0000000d', name: 'Copilot', command: 'copilot', args: ['--acp'], preset: 'copilot' as const }
const GEMINI = { id: 'ext_00000010', name: 'Gemini', command: 'gemini', args: ['--acp'], preset: 'gemini' as const }
const HIDDEN = { ...OC, id: 'ext_0000000e', hidden: true }
const DET = {
  presets: { ...NONE_FOUND, antigravity: { found: true, path: 'C:\\agy\\agy.exe' } },
  commandExists: { ext_0000000c: false },
  searchedAt: '2026-12-11T03:00:00.000Z'
}
const same = (r: ReviewerSettings | { error: string }): void => {
  if ('error' in r) throw new Error(r.error)
  expect(r).toEqual(reviewerSettingsOf({ externalReviewers: r.reviewers, reviewBy: r.reviewBy }))
}

describe('agentAccounts', () => {
  it('says which sessions keep an agent’s account, or that it could not be checked', () => {
    const t = (key: string, params?: object): string => `${key} ${JSON.stringify(params ?? {})}`
    expect(agentInUseText(['a', 'b'], t)).toBe('account.agent.inUse {"titles":"a, b"}')
    expect(agentInUseText([], t)).toBe('account.agent.inUseUnknown {}')
  })
  it('every preset always has a row, a registered one per registration', () => {
    expect(agentAccountRows([AGY, AGY2, GEMINI], DET).map((r) => [r.key, r.status, r.source])).toEqual([
      ['ext_0000000a', 'found', 'detected'], ['ext_0000000b', 'found', 'manual'], ...['copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes', 'opencode'].map((p) => [`preset:${p}`, 'missing', null])
    ])
  })
  it('a registered command that is gone reads missing, and a hidden one is listed as hidden', () => {
    const rows = agentAccountRows([OC, HIDDEN], DET).filter((r) => r.preset === 'opencode')
    expect(rows.map((r) => r.status)).toEqual(['missing', 'found'])
    expect(rows.map((r) => r.hidden)).toEqual([false, true])
  })
  it('a bare program name that is the preset’s own shows the found program’s full path; an absolute command shows itself', () => {
    const full = 'C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe'
    const found = { ...DET, presets: { ...DET.presets, antigravity: { found: true, path: full } } }
    const bare = { id: 'ext_0000000f', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' as const }
    expect(agentAccountRows([bare], found)[0].path).toBe(full)
    expect(agentAccountRows([bare], { ...found, presets: { ...found.presets, antigravity: { found: false, path: null } } })[0].path).toBe('agy')
    expect(agentAccountRows([AGY], found)[0].path).toBe('C:\\agy\\agy.exe')
  })
  // R9 (2026-12-12): Settings > 계정 lists an Antigravity or OpenCode as a row only once it is found on this PC; with none
  // found the list is as it was before the agents came
  it('the account list has a row per registration found on this PC and not taken out of the list, and none else', () => {
    expect(foundAgentRows([], DET)).toEqual([])
    expect(foundAgentRows([], null)).toEqual([])
    expect(foundAgentRows([OC, HIDDEN, GEMINI], DET)).toEqual([])
    expect(foundAgentRows([COPILOT, AGY], DET).map((r) => [r.key, r.preset])).toEqual([['ext_0000000a', 'antigravity'], ['ext_0000000d', 'copilot']])
    expect(foundAgentRows([AGY, OC, AGY2], DET).map((r) => r.key)).toEqual(['ext_0000000a', 'ext_0000000b'])
    const ocFound = { ...DET, commandExists: {} }
    expect(foundAgentRows([OC, AGY], ocFound).map((r) => [r.key, r.preset])).toEqual([['ext_0000000a', 'antigravity'], ['ext_0000000c', 'opencode']])
  })
  it('an account of its own stays in the list with its program gone, as a Claude account does', () => {
    const gone = { ...DET, commandExists: { ext_0000000a: false, ext_0000000d: false } }
    const own = { ...COPILOT, env: [{ name: 'COPILOT_HOME', secret: false as const, value: '/h/cp' }] }
    expect(foundAgentRows([COPILOT], gone)).toEqual([])
    expect(foundAgentRows([own], gone).map((r) => r.key)).toEqual(['ext_0000000d'])
    expect(agentStoreColorOf([{ ...own, color: '#a855f7' }], 'copilot', '/h/cp')).toBe('#a855f7')
    expect(agentStoreColorOf([{ ...own, color: '#a855f7' }], 'copilot')).toBeNull()
  })
  // Its usage goes in the Claude/Codex row's usage slot: the weekly window, as an Antigravity terminal's status reads it
  // (core/agentTerminals/status.ts), a remembered reading with the time it was taken
  it('Antigravity’s usage is the weekly window of its last reading, nothing once that window reset or with none', () => {
    const NOW = Date.parse('2026-12-12T00:00:00.000Z')
    const rec = { checkedAt: '2026-12-11T03:00:00.000Z', buckets: { 'gemini-daily': { remainingFraction: 0.5, resetTime: '2026-12-13T00:00:00Z' }, 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T01:34:40Z' } } }
    expect(agentAccountUsage(rec, NOW)).toEqual({ session: null, weekly: { usedPercent: 14, resetsAt: '2026-12-17T01:34:40Z' }, readAt: '2026-12-11T03:00:00.000Z', remembered: true })
    expect(agentAccountUsage({ ...rec, buckets: { weekly: { remainingFraction: 0.86, resetTime: '2026-12-11T00:00:00Z' } } }, NOW)).toBeUndefined()
    expect(agentAccountUsage({ ...rec, buckets: { 'gemini-daily': rec.buckets['gemini-daily'] } }, NOW)).toBeUndefined()
    expect(agentAccountUsage(undefined, NOW)).toBeUndefined()
  })
  it('remove from list hides and show again brings it back, the registration kept', () => {
    const s = { reviewers: [AGY, OC], reviewBy: null }
    const h = withAgentHidden(s, 'ext_0000000a', true)
    expect(h.reviewers[0]).toMatchObject({ hidden: true })
    same(h)
    const back = withAgentHidden(h, 'ext_0000000a', false)
    expect(back).toEqual(s)
    same(back)
  })
})

describe('an agent’s colour', () => {
  const regs = [
    { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy.exe', args: ['acp'], preset: 'antigravity' as const, hidden: true, color: '#22c55e' },
    { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const }
  ]

  it('is its registration’s by id, and null for one that is gone, has none yet or is not known', () => {
    expect(agentColorOf(regs, 'ext_0000000a')).toBe('#22c55e')
    for (const id of ['ext_0000000c', 'ext_99999999', undefined]) expect(agentColorOf(regs, id)).toBeNull()
  })

  // A conversation in History says only which agent's store it is in
  it('of a conversation in History is the first registration of that agent’s, one out of the list too', () => {
    expect(agentStoreColorOf(regs, 'antigravity')).toBe('#22c55e')
    expect(agentStoreColorOf([], 'antigravity')).toBeNull()
  })

  // An account of its own keeps its conversations in its own folder (agyAccount.ts), which the row names
  it('of an Antigravity conversation is the account’s that holds it', () => {
    const work = { ...regs[0], id: 'ext_0000000b', args: ['acp', '--gemini_dir=/h/work'], color: '#a855f7' }
    expect(agentStoreColorOf([work, ...regs], 'antigravity')).toBe('#22c55e')
    expect(agentStoreColorOf([work, ...regs], 'antigravity', '/h/work')).toBe('#a855f7')
    expect(agentStoreColorOf([work, ...regs], 'antigravity', '/h/gone')).toBeNull()
  })
})

describe('writeAgentSettings', () => {
  const prev = { reviewers: [], reviewBy: null }
  const next = { reviewers: [OC], reviewBy: null }
  it('shows the new list at once, then the saved one', async () => {
    const seen: number[] = []
    expect(await writeAgentSettings(next, prev, async (s) => s, (s) => seen.push(s.reviewers.length))).toBe(true)
    expect(seen).toEqual([1, 1])
  })
  it('puts the old list back when the write fails', async () => {
    const seen: number[] = []
    const ok = await writeAgentSettings(next, prev, () => Promise.reject(new Error('x')), (s) => seen.push(s.reviewers.length))
    expect(ok).toBe(false)
    expect(seen).toEqual([1, 0])
  })
})

describe('a failed settings load', () => {
  const failing = {
    agentAccounts: { state: () => Promise.resolve(DET), usage: () => Promise.resolve({}) },
    settings: { getReviewerSettings: () => Promise.reject(new Error('read failed')) }
  } as unknown as Parameters<typeof loadAgentPickData>[0]
  const before = reviewerSettingsOf({ reviewers: [AGY] })

  it('is reported and keeps the settings from before, so the rows stay as they were', async () => {
    const out = agentLoadOutcome(await loadAgentPickData(failing), before)
    expect(out).toEqual({ failed: true, settings: before })
  })
  it('a successful load clears it and takes the new settings', () => {
    const next = reviewerSettingsOf({ reviewers: [AGY, OC] })
    expect(agentLoadOutcome({ settings: next }, null)).toEqual({ failed: false, settings: next })
  })
})

// F2, then G3 (fix round 2): an agent taken out of Settings > 계정 comes back when it is added again in Settings > 검토자,
// from its preset as the add form does: the hidden registration is shown again, everywhere, and no second one is added.
describe('adding an agent again after it was taken out of the list', () => {
  it('shows the hidden registration again in Settings > 계정, New Session and the resume window', () => {
    const hidden = { ...AGY, hidden: true }
    const p = REVIEWER_PRESETS.find((x) => x.key === 'antigravity')!
    const added = withReviewerAdded({ reviewers: [hidden], reviewBy: null }, { name: p.name, command: p.command, args: [...p.args], preset: 'antigravity' })
    if ('error' in added) throw new Error(added.error)
    same(added)
    expect(added.reviewers).toHaveLength(1)
    const fresh = added.reviewers[0]
    expect(fresh.id).toBe(AGY.id)
    expect(fresh.hidden).toBeUndefined()
    // main's snapshot computes each registration's presence at each read: the bare `agy` by the search that found it
    const presets = { ...NONE_FOUND, antigravity: { found: true, path: AGY.command } }
    const det = { presets, commandExists: Object.fromEntries(added.reviewers.map((r) => [r.id, commandExistsOf(r, presets, (f) => f === AGY.command, 'win32')])), searchedAt: '2026-12-12T00:00:00.000Z' }
    // Settings > 계정
    expect(foundAgentRows(added.reviewers, det).map((r) => r.reg.id)).toEqual([fresh.id])
    // New Session
    const groups = sessionPickGroups({ sessionKind: 'terminal', accounts: [], regs: added.reviewers, commandExists: det.commandExists, usage: {}, now: 0, terminalAgents: true, chatAccounts: false, chatAgents: false })
    expect(groups.flatMap((g) => g.items).map((i) => [i.pick.id, i.disabled])).toEqual([[fresh.id, false]])
    // The resume window (ResumeDialog's read: hidden left out, then the conversation's agent)
    const entry = { id: 'agent:antigravity:c', accountId: 'agent:antigravity', sessionId: 'c', projectPath: 'D:/w', title: 't', updatedAt: '', filePath: '', awaitingReply: false, rootUuid: null, agent: { kind: 'antigravity', store: 'agy' } } as HistoryEntry
    const regs = added.reviewers.filter((r) => r.hidden !== true).map((r) => ({ id: r.id, name: r.name, preset: r.preset }))
    expect(agentChoices(entry, regs).map((r) => r.id)).toEqual([fresh.id])
  })
})

describe('signInWatch', () => {
  const tab = (registration: string | undefined, state: 'working' | 'waiting', prompt: 'question' | null) => ({ registration, state, prompt })
  const signIn = { ext_1: { loggedIn: false, who: null }, ext_2: { loggedIn: true, who: 'mona' } }

  // A sign-in by a code typed on a phone never takes the focus from the window, so nothing else says it is done
  it('changes as a session of a signed-out account moves on', () => {
    const asked = signInWatch([tab('ext_1', 'waiting', 'question')], signIn)
    expect(signInWatch([tab('ext_1', 'waiting', null)], signIn)).not.toBe(asked)
    expect(signInWatch([tab('ext_1', 'working', null)], signIn)).not.toBe(asked)
    expect(signInWatch([tab('ext_1', 'waiting', 'question')], signIn)).toBe(asked)
  })

  it('is empty for an account signed in, one not asked about and a session of no registration', () => {
    expect(signInWatch([tab('ext_2', 'working', null), tab('ext_3', 'working', null), tab(undefined, 'working', null)], signIn)).toBe('')
  })

  it('is what the sign-ins are read again by', () => {
    const hook = readFileSync(new URL('../hooks/useAgentAccounts.ts', import.meta.url), 'utf8')
    expect(hook).toContain('const watch = signInWatch(tabs, signIn)')
    expect(hook).toMatch(/if \(watch !== ''\) rereadRef\.current\?\.changed\(\)\r?\n\s+\}, \[watch\]\)/)
    expect(readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')).toContain('useAgentAccounts(showSettings, agentTabs)')
  })
})

// The app check of the provider plugin SDK (Task 14): with only a plugin's agent's account in the list, the sidebar never
// asked who was signed in, and its login dot stayed blank
describe('hasSignInToRead', () => {
  const KEY = '@acme/mock-agents:mock'
  const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn: { in: 'terminal', args: ['login'] }, signedIn: { files: ['auth.json'] } }
  const declare = (account?: unknown): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
      contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, ...(account !== undefined ? { account } : {}) }] } }] }))
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  const MOCK = { id: 'ext_0000000f', name: '개인', command: '', args: [], plugin: KEY }

  it('is true for a declared agent’s account, as for a built-in agent’s', () => {
    declare(ACCOUNT)
    expect(hasSignInToRead([MOCK])).toBe(true)
    expect(hasSignInToRead([AGY])).toBe(true)
  })
  // The account list is read as the window opens, beside the plugin list: the window may not have the declared agents yet.
  // Main answers only for those whose plugin gives them accounts.
  it('is true for a declared agent’s account before the window has read the plugin list', () => {
    expect(hasSignInToRead([MOCK])).toBe(true)
  })
  it('is false with no account to ask about: a hidden one, OpenCode, an empty list', () => {
    declare(ACCOUNT)
    expect(hasSignInToRead([{ ...MOCK, hidden: true }])).toBe(false)
    expect(hasSignInToRead([OC, HIDDEN])).toBe(false)
    expect(hasSignInToRead([])).toBe(false)
  })
  it('is what the account list asks before it reads the sign-ins', () => {
    const hook = readFileSync(new URL('../hooks/useAgentAccounts.ts', import.meta.url), 'utf8')
    expect(hook).toContain('if (!hasSignInToRead(settingsRef.current?.reviewers ?? [])) return')
  })
})

describe('agentSignOutNote', () => {
  const t = (k: string, p?: Record<string, unknown>): string => `${k} ${JSON.stringify(p ?? {})}`
  it('says the sign-in stays, and how to end it where the agent has a command for it', () => {
    const of = (preset: string): string | undefined => agentSignOutNote({ name: 'x', command: preset, args: [], preset } as never, t as never)
    for (const [preset, agent] of [['copilot', 'Copilot'], ['grok', 'Grok Build'], ['kimi', 'Kimi Code'], ['pi', 'Pi']]) expect(of(preset)).toBe(`account.agent.logoutNote {"agent":"${agent}"}`)
    expect(of('qwen')).toBe('account.agent.signInStays {"agent":"Qwen Code"}')
    // DeepSeek Harness has no log-out command: its keys are taken out in dsh web
    expect(agentSignOutNote({ name: 'x', command: 'dsh', args: ['--profile', 'acp'], preset: 'deepseek-harness' } as never, t as never)).toBe('account.agent.signInStays {"agent":"DeepSeek Harness"}')
    // Antigravity's window has the log-out box, and OpenCode's is not an account
    for (const p of ['antigravity', 'opencode']) expect(of(p)).toBeUndefined()
  })
})

describe('a plugin\u2019s agent\u2019s rows', () => {
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  it('come after the built-in ones, one per registration not taken out; one whose plugin cannot run it is marked, gone or asleep', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [
      { id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }] } },
      { id: '@acme/off', displayName: 'Off', enabled: false, status: 'ready', dir: '/p/o', permissions: ['agents.register'], contributes: { agents: [{ id: 'off', name: 'Off Agent', publisher: 'Acme', command: 'off-agent', roles: ['interactive'], acp: { args: ['acp'] } }] } }
    ] }))
    const mine = { id: 'ext_0000000f', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' }
    const off = { id: 'ext_00000011', name: 'Off', command: '', args: [], plugin: '@acme/off:off' }
    const gone = { id: 'ext_00000010', name: 'Gone', command: '', args: [], plugin: '@acme/gone:sample' }
    const hidden = { id: 'ext_00000012', name: 'Hidden', command: '', args: [], plugin: '@acme/mock-agents:mock', hidden: true }
    const rows = foundAgentRows([mine, AGY, off, gone, hidden], DET)
    expect(rows.map((r) => [r.key, r.preset, r.plugin, r.dormant])).toEqual([
      ['ext_0000000a', 'antigravity', undefined, undefined],
      ['ext_0000000f', 'plugin', '@acme/mock-agents:mock', undefined],
      ['ext_00000011', 'plugin', '@acme/off:off', 'asleep'],
      ['ext_00000010', 'plugin', '@acme/gone:sample', 'gone']
    ])
  })
})

describe('a chat\u2019s sign-in tab', () => {
  const ACCOUNT_DECL = (signIn: Record<string, unknown>) => ({ homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn })
  const declare = (): void =>
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'], contributes: { agents: [
      { id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, account: ACCOUNT_DECL({ in: 'terminal', args: ['login'] }) },
      { id: 'web', name: 'Web Agent', publisher: 'Acme', command: 'web-agent', roles: ['interactive'], acp: { args: ['acp'] }, account: ACCOUNT_DECL({ in: 'session', hint: 'Sign in at the page it opens.' }) },
      { id: 'echo', name: 'Echo Adapter', publisher: 'Acme', script: 'dist/echo.mjs', roles: ['interactive'], acp: { args: [] } }
    ] } }] }))
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('is offered for DeepSeek and Hermes in their words, and for a plugin\u2019s agent whose account signs in from a tab, with its command', () => {
    declare()
    expect(chatSignInOf('deepseek-harness')).toEqual({ chat: { key: 'chat.signIn.deepseek' }, button: { key: 'account.signIn.deepseek' } })
    expect(chatSignInOf('hermes-agent')).toEqual({ chat: { key: 'chat.signIn.hermes' }, button: { key: 'account.signIn.hermes' } })
    expect(chatSignInOf('@acme/mock-agents:mock')).toEqual({
      chat: { key: 'chat.signIn.plugin', params: { agent: 'Mock Agent', command: 'mock-agent login' } },
      button: { key: 'account.signIn.plugin', params: { command: 'mock-agent login' } }
    })
    for (const id of ['@acme/mock-agents:web', '@acme/mock-agents:echo', '@acme/gone:x', 'google-antigravity', undefined]) expect(chatSignInOf(id)).toBeNull()
  })
})

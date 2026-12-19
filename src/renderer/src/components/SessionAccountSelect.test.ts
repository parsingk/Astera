import { describe, it, expect, vi, afterEach } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { t as translate } from '../../../core/i18n'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import { sessionPickGroups } from '../lib/sessionPick'
import { SessionAccountSelect, accountsOnly, sessionPickOptions } from './SessionAccountSelect'
import { AccountSelect } from './AccountSelect'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (k: never, p?: never) => translate('ko', k, p), tm: (m: unknown) => String(m) })
}))

const tko = (k: never, p?: never): string => translate('ko', k, p)
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

const regs = [
  { id: 'ext_0000000a', name: 'Antigravity', command: 'C:\\agy\\agy.exe', args: ['acp'], preset: 'antigravity' as const, source: 'detected' as const },
  { id: 'ext_0000000b', name: 'Antigravity (work)', command: 'agy', args: ['acp'] },
  { id: 'ext_0000000c', name: 'OpenCode', command: 'opencode', args: ['acp'], preset: 'opencode' as const },
  { id: 'ext_0000000d', name: 'Copilot', command: 'copilot', args: ['--acp'], preset: 'copilot' as const },
  { id: 'ext_0000000e', name: 'Gemini', command: 'gemini', args: ['--acp'], preset: 'gemini' as const }
]
const usage = { ext_0000000a: { buckets: { 'gemini-weekly': { remainingFraction: 0.86, resetTime: '2026-12-17T12:00:00Z' } }, checkedAt: '2026-12-11T03:00:00.000Z' } }
const groups = sessionPickGroups({
  sessionKind: 'chat',
  accounts: [{ id: 'a1', label: 'Work', provider: 'claude' }, { id: 'a2', label: 'Codex main', provider: 'codex' }],
  regs, commandExists: { ext_0000000c: false }, usage, now: Date.parse('2026-12-11T03:05:00Z'),
  terminalAgents: true, chatAccounts: true, chatAgents: true
})

describe('SessionAccountSelect', () => {
  it('labels agent items as accounts under their kind, with usage or the missing marker', () => {
    expect(sessionPickOptions(groups, tko as never).map(({ value, label, group, meta, disabled }) => ({ value, label, group, meta, disabled }))).toEqual([
      { value: 'account:a1', label: 'Work', group: 'Claude', meta: undefined, disabled: undefined },
      { value: 'account:a2', label: 'Codex main', group: 'Codex', meta: undefined, disabled: undefined },
      { value: 'agent:ext_0000000a', label: 'Antigravity', group: 'Antigravity(Gemini)', meta: 'gemini-weekly 86% 남음 · 12/17 리셋', disabled: false },
      { value: 'agent:ext_0000000b', label: 'Antigravity (work)', group: 'Antigravity(Gemini)', meta: undefined, disabled: false },
      { value: 'agent:ext_0000000d', label: 'Copilot', group: 'Copilot', meta: undefined, disabled: false },
      { value: 'agent:ext_0000000c', label: 'OpenCode', group: 'OpenCode', meta: '못 찾음', disabled: true },
      { value: 'agent:ext_0000000e', label: 'Gemini', group: '직접 등록한 에이전트', meta: undefined, disabled: false }])
  })
  it('shows the picked agent by its name, and no CLI anywhere', () => {
    const html = renderToStaticMarkup(React.createElement(SessionAccountSelect, { groups, value: { kind: 'agent', id: 'ext_0000000a' }, onChange: () => {} }))
    expect(html).toContain('Antigravity')
    expect(html).not.toContain('sel-trigger-meta')
    expect(html).not.toContain('session-pick-kind')
    expect(html).not.toMatch(/\bCLI\b/)
  })
  it('says inside the box that an agent is one a person registered, and nothing for an account, an agent’s of its own kind included', () => {
    const by = Object.fromEntries(sessionPickOptions(groups, tko as never).map((o) => [o.value, o.triggerMeta]))
    expect(by['agent:ext_0000000a']).toBeUndefined()
    expect(by['agent:ext_0000000c']).toBeUndefined()
    expect(by['agent:ext_0000000d']).toBeUndefined()
    expect(by['agent:ext_0000000e']).toBe('직접 등록한 에이전트')
    expect(by['account:a1']).toBeUndefined()
    expect(by['account:a2']).toBeUndefined()
  })
  it('a picked Claude account shows no text inside the box and no chip outside it', () => {
    const html = renderToStaticMarkup(React.createElement(SessionAccountSelect, { groups, value: { kind: 'account', id: 'a1' }, onChange: () => {} }))
    expect(html).not.toContain('sel-trigger-meta')
    expect(html).not.toContain('session-pick-kind')
    expect(css).not.toContain('.session-pick-kind')
  })
  it('the sign-in text is dim, 12px, shrinks first (before the account name) and sits right before the caret', () => {
    expect(css).toMatch(/\.sel-trigger-meta \{[^}]*flex: 0 1000 auto;[^}]*white-space: nowrap;[^}]*font-size: 12px;[^}]*color: var\(--text-faint\)/)
  })
  it("the picker's group headings keep their case", () => {
    expect(css).toMatch(/\.session-pick-select \.sel-group \{ text-transform: none;/)
  })
  // Task 7a fix round 1: in New Session's slot 0 the picker is the flex item of the account row, so it grows as the roll
  // slots' AccountSelect does, and the primary account control keeps its width
  it('fills slot 0 of the account row as the roll slots do', () => {
    expect(css).toContain('.account-slot > .session-pick { flex: 1; min-width: 0; }')
  })
})

// The person's rule (2026-12-12): with only Claude/Codex accounts New Session's picker is the one that was there before the
// agents came, the dialog's accounts in their order
describe('SessionAccountSelect with no agent in the list', () => {
  const accounts = [
    { id: 'a1', label: 'Work', provider: 'claude' as const, configDir: '', color: '', createdAt: '' },
    { id: 'a2', label: 'Codex main', provider: 'codex' as const, configDir: '', color: '', createdAt: '' },
    { id: 'a3', label: 'Old', configDir: '', color: '', createdAt: '' }
  ]
  const accountsOnlyGroups = sessionPickGroups({
    sessionKind: 'terminal', accounts, regs: [], commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: true
  })
  const asBefore = (value: string): string => renderToStaticMarkup(React.createElement(AccountSelect, { accounts, value, onChange: () => {} }))
  it('renders as the AccountSelect of c102087c: no group headers and no wrapper', () => {
    expect(accountsOnlyGroups.map((g) => g.kind)).toEqual(['claude', 'codex'])
    expect(accountsOnly(accountsOnlyGroups)).toBe(true)
    for (const [pick, id] of [[{ kind: 'account', id: 'a1' }, 'a1'], [{ kind: 'account', id: 'a2' }, 'a2'], [null, '']] as const) {
      const html = renderToStaticMarkup(React.createElement(SessionAccountSelect, { groups: accountsOnlyGroups, value: pick, onChange: () => {}, plainAccounts: accounts }))
      expect(html).toBe(asBefore(id))
      expect(html).not.toContain('session-pick')
    }
    // A chat list the Host has not answered for yet lists no account: the plain list still shows the dialog's accounts
    const html = renderToStaticMarkup(React.createElement(SessionAccountSelect, { groups: [], value: { kind: 'account', id: 'a1' }, onChange: () => {}, plainAccounts: accounts }))
    expect(html).toBe(asBefore('a1'))
  })
  it('keeps the grouped list once an agent is in it', () => {
    expect(accountsOnly(groups)).toBe(false)
    const html = renderToStaticMarkup(React.createElement(SessionAccountSelect, { groups, value: { kind: 'account', id: 'a1' }, onChange: () => {}, plainAccounts: accounts }))
    expect(html).toContain('<div class="session-pick">')
  })
  it('New Session hands its slot 0 accounts to the plain list', () => {
    const dialog = readFileSync(new URL('./NewSessionDialog.tsx', import.meta.url), 'utf8')
    expect(dialog).toContain('<SessionAccountSelect groups={groups} plainAccounts={options(0)} ')
  })
})

describe('an unverified agent row', () => {
  it('an unverified agent row shows 미검증, and missing wins', () => {
    const g = (over: object): never => [{ kind: 'opencode', items: [{ pick: { kind: 'agent', id: 'ext_1' }, kind: 'opencode', name: 'OpenCode', disabled: false, missing: false, usage: null, unverified: true, ...over }] }] as never
    expect(sessionPickOptions(g({}), tko as never)[0].meta).toBe('미검증')
    expect(sessionPickOptions(g({ missing: true, disabled: true }), tko as never)[0].meta).toBe('못 찾음')
  })
})

describe('SessionAccountSelect, a plugin\u2019s agents', () => {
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

  it('draws each with its plugin\u2019s badge under its agent\u2019s name, one on this PC\u2019s sign-in saying so', () => {
    declaredPlugins()
    const g = sessionPickGroups({ sessionKind: 'chat', accounts: [], regs: [MOCK_REG, ECHO_REG], commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: true })
    const options = sessionPickOptions(g, tko as never)
    expect(options.map(({ value, label, group, meta }) => ({ value, label, group, meta }))).toEqual([
      { value: 'agent:ext_0000000f', label: '회사 Mock', group: 'Mock Agent', meta: undefined },
      { value: 'agent:ext_00000011', label: 'Echo Adapter', group: 'Echo Adapter', meta: '이 PC 로그인' }
    ])
    expect(renderToStaticMarkup(options[0].icon as React.ReactElement)).toContain('class="provider-badge plugin"')
  })
})

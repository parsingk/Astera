import { afterEach, describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../core/agents/view'
import type { AgentState } from '../../../core/agents/agentStateNames'
import { en } from '../../../core/i18n/messages/en'
import { cannotStartActionsOf, cannotStartOf, declaredCommandLines, declaredModeOf, declaredSourceOf, kindLineOf, rowActionsOf, screenNameOf, stateLabelKey, visibleRows } from './agentListView'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'

function row(agentId: string, o: Partial<AgentRow> = {}): AgentRow {
  return {
    agentId, name: agentId, kind: 'acp', stage: 'stable', source: 'builtin', instances: [], roles: {} as AgentRow['roles'], ...o
  }
}
const reg = { kind: 'external', id: 'ext_1', name: 'Mine', command: 'x', args: [] } as unknown as AgentRow['instances'][number]

describe('screenNameOf', () => {
  it('renames three catalog rows on the screen only', () => {
    expect(screenNameOf(row('gemini-cli', { name: 'Gemini CLI' }))).toBe('Gemini')
    expect(screenNameOf(row('github-copilot-cli', { name: 'GitHub Copilot CLI' }))).toBe('GitHub Copilot')
    expect(screenNameOf(row('google-antigravity', { name: 'Google Antigravity' }))).toBe('Antigravity')
    expect(screenNameOf(row('opencode', { name: 'OpenCode' }))).toBe('OpenCode')
  })
})

describe('visibleRows', () => {
  const rows = [
    row('claude', { name: 'Claude Code', kind: 'native', state: 'accounts' }),
    row('deepseek-harness', { name: 'DeepSeek', state: 'found' }),
    row('github-copilot-cli', { name: 'GitHub Copilot CLI', state: 'not-installed' }),
    row('opencode', { name: 'OpenCode', state: 'untrusted', instances: [reg] }),
    row('custom.ext_9', { name: 'Mine', source: 'custom', state: 'ready', instances: [reg] }),
    row('gemini-cli', { name: 'Gemini CLI', state: 'unsearched' })
  ]
  const ids = (f: Parameters<typeof visibleRows>[1], q = ''): string[] => visibleRows(rows, f, q).map((r) => r.agentId)

  // DeepSeek Harness was left out until it could be used as the others are (2026-12-18)
  it('shows the DeepSeek catalog row as any other, with or without a registration', () => {
    expect(ids('all')).toContain('deepseek-harness')
    expect(ids('all')).toContain('custom.ext_9')
    const own = [row('deepseek-harness', { state: 'untested', instances: [reg] })]
    expect(visibleRows(own, 'all', '')).toHaveLength(1)
  })
  it('filters', () => {
    expect(ids('installed')).toEqual(['claude', 'custom.ext_9', 'opencode', 'deepseek-harness'])
    expect(ids('available')).toEqual(['github-copilot-cli'])
    expect(ids('custom')).toEqual(['custom.ext_9'])
  })
  it('finds by screen name and publisher, case-insensitively', () => {
    expect(ids('all', 'copilot')).toEqual(['github-copilot-cli'])
    expect(ids('all', 'ANTHROPIC')).toEqual(['claude'])
  })
  it('sorts ready, then untrusted, then not-installed, keeping input order within a rank', () => {
    const r = [row('a', { state: 'not-installed' }), row('b', { state: 'untrusted' }), row('c', { state: 'ready' }), row('d', { state: 'untrusted' })]
    expect(visibleRows(r, 'all', '').map((x) => x.agentId)).toEqual(['c', 'b', 'd', 'a'])
  })
  // Final fix F7, design 4.1 순서: four groups, and inside one the catalog order, then custom registrations in their order
  it('sorts by group: ready and accounts; the states that need a step; found; not installed, then never searched', () => {
    const r = [
      row('claude', { kind: 'native', state: 'no-account' }),
      row('codex', { kind: 'native', state: 'accounts' }),
      row('google-antigravity', { state: 'error' }),
      row('opencode', { state: 'ready' }),
      row('gemini-cli', { state: 'unsearched' }),
      row('github-copilot-cli', { state: 'not-installed' }),
      row('qwen', { state: 'found' }),
      row('a1', { state: 'trust-unavailable' }),
      row('a2', { state: 'too-old' }),
      row('a3', { state: 'sign-in' }),
      row('a4', { state: 'secret-missing' }),
      row('custom.ext_1', { source: 'custom', state: 'untrusted' }),
      row('custom.ext_2', { source: 'custom', state: 'ready' })
    ]
    expect(visibleRows(r, 'all', '').map((x) => x.agentId)).toEqual([
      'codex', 'opencode', 'custom.ext_2',
      'claude', 'google-antigravity', 'a1', 'a2', 'a3', 'a4', 'custom.ext_1',
      'qwen',
      'github-copilot-cli', 'gemini-cli'
    ])
  })
  it('keeps a row in its place when its Test passes or fails: it moves between groups, never past one in its group', () => {
    const before = [row('claude', { kind: 'native', state: 'accounts' }), row('google-antigravity', { state: 'untested' }), row('opencode', { state: 'untested' })]
    const order = (rows: AgentRow[]): string[] => visibleRows(rows, 'all', '').map((x) => x.agentId)
    expect(order(before)).toEqual(['claude', 'google-antigravity', 'opencode'])
    // OpenCode passes: it joins Claude Code's group after it, as the catalog has it, not above it
    expect(order([before[0], before[1], { ...before[2], state: 'ready' }])).toEqual(['claude', 'opencode', 'google-antigravity'])
    // Antigravity fails or asks for a sign-in: it stays where it was in its group
    expect(order([before[0], { ...before[1], state: 'error' }, before[2]])).toEqual(['claude', 'google-antigravity', 'opencode'])
    expect(order([before[0], { ...before[1], state: 'sign-in' }, before[2]])).toEqual(['claude', 'google-antigravity', 'opencode'])
  })
})

describe('rowActionsOf', () => {
  const acp = row('opencode')
  it('sends a Gemini sign-in to test, and the agents with a terminal session to it', () => {
    expect(rowActionsOf(acp, 'sign-in', 'gemini')).toEqual(['test', 'details'])
    expect(rowActionsOf(acp, 'sign-in', 'antigravity')).toContain('open-terminal')
    expect(rowActionsOf(acp, 'sign-in', 'copilot')).toEqual(['open-terminal', 'details'])
    expect(rowActionsOf(acp, 'sign-in', 'opencode')).not.toContain('test')
    // DeepSeek signs in with dsh web, from its account's row in Accounts, not in dsh-tui
    expect(rowActionsOf(acp, 'sign-in', 'deepseek-harness')).toEqual(['accounts', 'details'])
    // Hermes with hermes model, from its account's row too, not in its TUI
    expect(rowActionsOf(acp, 'sign-in', 'hermes')).toEqual(['accounts', 'details'])
  })
  it('gives nothing for trust-unavailable', () => {
    expect(rowActionsOf(acp, 'trust-unavailable')).toEqual([])
  })
  // An account of Antigravity or Copilot is added under a nickname in Accounts, as a Claude one is (agentAccounts.ts), not
  // registered here
  it('sends an installed Antigravity or Copilot nobody added to Accounts', () => {
    expect(rowActionsOf({ ...acp, agentId: 'google-antigravity' }, 'found')).toEqual(['accounts'])
    expect(rowActionsOf({ ...acp, agentId: 'github-copilot-cli' }, 'found')).toEqual(['accounts'])
  })
  it('follows the state table', () => {
    expect(rowActionsOf(acp, 'found')).toEqual(['register'])
    expect(rowActionsOf(acp, 'not-installed')).toEqual(['install-guide'])
    expect(rowActionsOf(acp, 'unsearched')).toEqual(['search'])
    expect(rowActionsOf(acp, 'untrusted')).toEqual(['confirm', 'details'])
    expect(rowActionsOf(acp, 'secret-missing')).toEqual(['details'])
    expect(rowActionsOf(acp, 'too-old')).toEqual(['install-guide', 'details'])
    expect(rowActionsOf(acp, 'ready')).toEqual(['details', 'test'])
    expect(rowActionsOf(acp, 'error')).toEqual(['details', 'test'])
    expect(rowActionsOf(acp, 'untested')).toEqual(['details', 'test'])
  })
  it('gives native rows their own actions', () => {
    const n = row('claude', { kind: 'native' })
    expect(rowActionsOf(n, 'not-installed')).toEqual(['install-native'])
    expect(rowActionsOf(n, 'accounts')).toEqual(['accounts'])
    expect(rowActionsOf(n, 'no-account')).toEqual(['accounts'])
    expect(rowActionsOf(n, 'unsearched')).toEqual(['search'])
  })
})

describe('labels', () => {
  // The approved mockup: the line under a name says the kind with what it needs said beside it
  it('says a row\u2019s kind, ACP before a preview and the way to Antigravity beside the older agent', () => {
    expect(kindLineOf(row('x', { source: 'custom' }))).toEqual([{ key: 'agentList.kind.custom' }])
    expect(kindLineOf(row('claude', { kind: 'native' }))).toEqual([{ key: 'agentList.kind.nativeAgent' }])
    expect(kindLineOf(row('x', { stage: 'legacy' }))).toEqual([{ key: 'agentList.kind.legacy' }, { key: 'agentList.legacyNotice' }])
    expect(kindLineOf(row('x', { stage: 'preview' }))).toEqual([{ key: 'agentList.kind.acp' }, { key: 'agentList.kind.preview' }])
    expect(kindLineOf(row('x'))).toEqual([{ key: 'agentList.kind.acp' }])
  })
  it('has a text for every state', () => {
    const all: AgentState[] = ['unsearched', 'not-installed', 'found', 'trust-unavailable', 'untrusted', 'secret-missing', 'too-old', 'sign-in', 'ready', 'error', 'untested', 'no-account', 'accounts']
    for (const s of all) expect(en).toHaveProperty([stateLabelKey(s)])
  })
})

// Provider plugin SDK §11 and the approved mockup: a plugin's agents under the 플러그인 filter, with their plugin, their
// program lines and, for one that cannot start, why and the way back to its plugin
describe('a plugin\u2019s rows', () => {
  const KEY = '@acme/mock-agents:mock'
  const ACCOUNT = { homeEnv: 'MOCK_HOME', pcDir: '.mock', secretFiles: [], secretDirs: [], clearEnv: [], signIn: { in: 'terminal', args: ['login'] } }
  const plugin = (over: Record<string, unknown> = {}, agent: Record<string, unknown> = {}) => ({
    id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
    contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] }, terminal: { args: [], prompt: { args: ['{prompt}'] }, status: 'none' }, ...agent }] },
    ...over
  })
  const declare = (...plugins: Record<string, unknown>[]): void => setDeclaredAgents(declaredAgentsOf({ plugins }))
  const mine = row(KEY, { name: 'Mock Agent', kind: 'plugin' as AgentRow['kind'], source: 'plugin' })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))

  it('the 플러그인 filter keeps the declared rows only, found by the publisher their plugin names too', () => {
    declare(plugin())
    const rows = [row('opencode', { name: 'OpenCode' }), mine, row('custom.ext_1', { source: 'custom' })]
    expect(visibleRows(rows, 'plugin', '').map((r) => r.agentId)).toEqual([KEY])
    expect(visibleRows(rows, 'custom', '').map((r) => r.agentId)).toEqual(['custom.ext_1'])
    expect(visibleRows(rows, 'all', 'acme').map((r) => r.agentId)).toEqual([KEY])
    // Its plugin by name, then the version installed when the list says it; a plugin gone says only that it is a plugin's
    expect(kindLineOf(mine)).toEqual([{ key: 'agentList.kind.pluginNamed', params: { plugin: 'Mock Agents' } }])
    declare(plugin({ version: '0.3.0' }))
    expect(kindLineOf(mine)).toEqual([{ key: 'agentList.kind.pluginVersion', params: { plugin: 'Mock Agents', version: '0.3.0' } }])
    setDeclaredAgents({ agents: [], plugins: [], read: true })
    expect(kindLineOf(mine)).toEqual([{ key: 'agentList.kind.plugin' }])
  })

  it('one nobody registered: added in Accounts when its plugin gives it accounts, registered when not', () => {
    declare(plugin({}, { account: ACCOUNT }))
    expect(rowActionsOf(mine, 'found')).toEqual(['accounts'])
    expect(rowActionsOf(mine, 'sign-in')).toEqual(['accounts', 'details'])
    declare(plugin())
    expect(rowActionsOf(mine, 'found')).toEqual(['register'])
    expect(rowActionsOf(mine, 'sign-in')).toEqual(['test', 'details'])
    expect(rowActionsOf(mine, 'ready')).toEqual(['details', 'test'])
    expect(cannotStartOf(mine)).toBeNull()
  })

  it('says why one cannot start, by its own reason', () => {
    expect(cannotStartOf(row('opencode'))).toBeNull()
    expect(cannotStartOf(mine)).toEqual({ key: 'agentList.declared.notRead' })
    declare()
    expect(cannotStartOf(mine)).toEqual({ key: 'agentList.orphan.not-installed', params: { plugin: '@acme/mock-agents' } })
    declare(plugin({ contributes: { agents: [] } }))
    expect(cannotStartOf(mine)).toEqual({ key: 'agentList.orphan.dropped', params: { plugin: 'Mock Agents' } })
    declare(plugin({ enabled: false }))
    expect(cannotStartOf(mine)).toEqual({ key: 'agentList.dormant.off', params: { plugin: 'Mock Agents' } })
    declare(plugin({ permissions: [] }))
    expect(cannotStartOf(mine)).toEqual({ key: 'agentList.dormant.not-granted', params: { plugin: 'Mock Agents' } })
  })

  it('one that cannot start offers its plugin on the row and taking out each registration, never a start', () => {
    expect(cannotStartActionsOf({ key: 'agentList.orphan.not-installed' }, { row: true, registration: true })).toEqual(['find-plugin', 'remove'])
    expect(cannotStartActionsOf({ key: 'agentList.dormant.off' }, { row: true, registration: false })).toEqual(['find-plugin'])
    expect(cannotStartActionsOf({ key: 'agentList.orphan.dropped' }, { row: false, registration: true })).toEqual(['remove'])
    // Nothing to find: Astera builds it in now, Safe Mode runs no plugin, or the list is not read yet
    for (const key of ['agentList.dormant.built-in', 'agentList.dormant.safe-mode', 'agentList.declared.notRead'] as const)
      expect(cannotStartActionsOf({ key }, { row: true, registration: true }), key).toEqual(['remove'])
  })

  it('says where it comes from, how it runs and the lines it runs', () => {
    declare(plugin())
    expect(declaredSourceOf(mine)).toEqual({ key: 'agentList.detail.sourcePlugin', params: { plugin: 'Mock Agents', id: '@acme/mock-agents', publisher: 'Acme' } })
    const a = declaredAgentsOf({ plugins: [plugin()] }).agents[0]
    expect(declaredModeOf(a)).toEqual({ acp: true, terminal: true })
    expect(declaredCommandLines(a)).toEqual(['mock-agent acp', 'mock-agent'])
    const script = declaredAgentsOf({ plugins: [plugin({}, { command: undefined, script: 'dist/echo.mjs', terminal: undefined })] }).agents[0]
    expect(declaredModeOf(script)).toEqual({ acp: true, terminal: false })
    expect(declaredCommandLines(script)).toEqual(['dist/echo.mjs acp'])
    declare(plugin({ contributes: { agents: [] } }))
    expect(declaredSourceOf(mine)).toEqual({ key: 'agentList.detail.sourcePluginOnly', params: { plugin: 'Mock Agents', id: '@acme/mock-agents' } })
    declare()
    expect(declaredSourceOf(mine)).toEqual({ key: 'agentList.detail.sourcePluginGone', params: { id: '@acme/mock-agents' } })
  })
})

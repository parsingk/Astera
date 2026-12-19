import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../core/agents/view'
import type { AgentState } from '../../../core/agents/agentStateNames'
import { en } from '../../../core/i18n/messages/en'
import { kindLabelKey, rowActionsOf, screenNameOf, stateLabelKey, visibleRows } from './agentListView'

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
  it('maps kinds', () => {
    expect(kindLabelKey(row('x', { source: 'custom' }))).toBe('agentList.kind.custom')
    expect(kindLabelKey(row('claude', { kind: 'native' }))).toBe('agentList.kind.native')
    expect(kindLabelKey(row('x', { stage: 'legacy' }))).toBe('agentList.kind.legacy')
    expect(kindLabelKey(row('x', { stage: 'preview' }))).toBe('agentList.kind.preview')
    expect(kindLabelKey(row('x'))).toBe('agentList.kind.acp')
  })
  it('has a text for every state', () => {
    const all: AgentState[] = ['unsearched', 'not-installed', 'found', 'trust-unavailable', 'untrusted', 'secret-missing', 'too-old', 'sign-in', 'ready', 'error', 'untested', 'no-account', 'accounts']
    for (const s of all) expect(en).toHaveProperty([stateLabelKey(s)])
  })
})

import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../core/agents/view'
import type { AgentState } from '../../../core/agents/agentStateNames'
import { en } from '../../../core/i18n/messages/en'
import { kindLabelKey, rowActionsOf, screenNameOf, stateLabelKey, visibleRows, SCREEN_HIDDEN_AGENTS } from './agentListView'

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

  it('hides the DeepSeek catalog row without a registration, keeps a custom row and a DeepSeek registration', () => {
    expect(SCREEN_HIDDEN_AGENTS.has('deepseek-harness')).toBe(true)
    expect(ids('all')).not.toContain('deepseek-harness')
    expect(ids('all')).toContain('custom.ext_9')
    const own = [row('deepseek-harness', { state: 'untested', instances: [reg] })]
    expect(visibleRows(own, 'all', '')).toHaveLength(1)
  })
  it('filters', () => {
    expect(ids('installed')).toEqual(['custom.ext_9', 'claude', 'opencode'])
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
})

describe('rowActionsOf', () => {
  const acp = row('opencode')
  it('sends a Gemini sign-in to test, Antigravity and OpenCode to the terminal', () => {
    expect(rowActionsOf(acp, 'sign-in', 'gemini')).toEqual(['test', 'details'])
    expect(rowActionsOf(acp, 'sign-in', 'antigravity')).toContain('open-terminal')
    expect(rowActionsOf(acp, 'sign-in', 'opencode')).not.toContain('test')
  })
  it('gives nothing for trust-unavailable', () => {
    expect(rowActionsOf(acp, 'trust-unavailable')).toEqual([])
  })
  it('follows the state table', () => {
    expect(rowActionsOf(acp, 'found')).toEqual(['register'])
    expect(rowActionsOf(acp, 'not-installed')).toEqual(['install-guide'])
    expect(rowActionsOf(acp, 'unsearched')).toEqual(['search'])
    expect(rowActionsOf(acp, 'untrusted')).toEqual(['confirm', 'details', 'test'])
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

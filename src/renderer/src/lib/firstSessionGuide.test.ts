import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../core/agents/view'
import { NONE_FOUND, type AgentDetection } from '../../../core/agents/detect'
import type { CoreApi } from '../../../core/types'
import { browserTab, fileTab, sessionTab } from '../../../core/panes/tabId'
import { createGroup, createSplit } from '../../../core/panes/tree'
import { guideAgentsOf, hasSessionTab, readGuideAgents } from './firstSessionGuide'
import { pickableIds } from './sessionPick'

function row(agentId: string, o: Partial<AgentRow> = {}): AgentRow {
  return { agentId, name: agentId, kind: 'acp', stage: 'stable', source: 'builtin', instances: [], roles: {} as AgentRow['roles'], ...o }
}
const reg = (id: string): AgentRow['instances'][number] => ({ kind: 'external', id, name: id, command: 'x', args: [] }) as AgentRow['instances'][number]

describe('guideAgentsOf', () => {
  it('lists Claude without an account as no account', () => {
    const rows = [row('claude', { name: 'Claude Code', kind: 'native', state: 'no-account' }), row('codex', { name: 'Codex', kind: 'native', state: 'accounts' }), row('x', { name: 'Gone', kind: 'native', state: 'not-installed' })]
    expect(guideAgentsOf(rows, new Set())).toEqual([{ name: 'Claude Code', noAccount: true, agentId: 'claude', native: true }, { name: 'Codex', noAccount: false, agentId: 'codex', native: true }])
  })

  it('lists an ACP agent only when one of its registrations is pickable, under its screen name', () => {
    const rows = [row('gemini-cli', { name: 'Gemini CLI', instances: [reg('ext_1')] }), row('opencode', { instances: [reg('ext_2')] })]
    expect(guideAgentsOf(rows, new Set(['ext_1']))).toEqual([{ name: 'Gemini', noAccount: false, agentId: 'gemini-cli', native: false }])
  })

  it('lists Antigravity or Copilot found with no account as no account, as Claude is', () => {
    expect(guideAgentsOf([row('github-copilot-cli', { name: 'GitHub Copilot CLI', state: 'found' })], new Set())).toEqual([{ name: 'GitHub Copilot', noAccount: true, agentId: 'github-copilot-cli', native: false }])
    expect(guideAgentsOf([row('google-antigravity', { name: 'Google Antigravity', state: 'found' })], new Set())).toEqual([{ name: 'Antigravity', noAccount: true, agentId: 'google-antigravity', native: false }])
    expect(guideAgentsOf([row('google-antigravity', { name: 'Google Antigravity', state: 'not-installed' })], new Set())).toEqual([])
    expect(guideAgentsOf([row('gemini-cli', { name: 'Gemini CLI', state: 'found' })], new Set())).toEqual([])
  })

  it('does not list a hidden or missing registration', () => {
    const pickable = pickableIds([{ id: 'ext_1', hidden: true }, { id: 'ext_2' }, { id: 'ext_3' }], { ext_3: false })
    expect([...pickable]).toEqual(['ext_2'])
    expect(guideAgentsOf([row('opencode', { name: 'OpenCode', instances: [reg('ext_1')] })], pickable)).toEqual([])
  })

  it('lists DeepSeek found with no account as one to add an account of, and a pickable DeepSeek registration', () => {
    expect(guideAgentsOf([row('deepseek-harness', { name: 'DeepSeek', state: 'found' })], new Set())).toEqual([{ name: 'DeepSeek', noAccount: true, agentId: 'deepseek-harness', native: false }])
    expect(guideAgentsOf([row('deepseek-harness', { name: 'DeepSeek', instances: [reg('ext_2')] })], new Set(['ext_2']))).toEqual([{ name: 'DeepSeek', noAccount: false, agentId: 'deepseek-harness', native: false }])
  })
})

// Agents screen final fix F1: on a new install agent-search.json does not exist until main's start-up search writes it,
// and Antigravity is registered by that search, so a Host read that ran first would miss Claude, Codex and Antigravity.
describe('readGuideAgents', () => {
  const deferred = <T>(): { promise: Promise<T>; resolve: (v: T) => void } => {
    let resolve!: (v: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }
  const NONE: AgentDetection = { presets: NONE_FOUND, commandExists: {}, searchedAt: null }
  const fakeApi = (state: Promise<AgentDetection>, read: () => Promise<Awaited<ReturnType<CoreApi['agentList']['read']>>>) => {
    const calls: string[] = []
    const api = {
      agentAccounts: {
        state: () => (calls.push('state'), state),
        usage: async () => ({})
      },
      settings: {
        getReviewerSettings: async () => (calls.push('regs'), { reviewers: [{ id: 'ext_1', name: 'OpenCode', command: 'opencode', args: ['acp'] }] }),
        agentStates: async () => ({ trusted: ['ext_1'] })
      },
      agentList: {
        read: () => (calls.push('list'), read())
      }
    } as unknown as Parameters<typeof readGuideAgents>[0]
    return { api, calls }
  }

  it('reads the Host list only after main’s pick data, which waits for the start-up search', async () => {
    const search = deferred<AgentDetection>()
    const { api, calls } = fakeApi(search.promise, async () => ({ ok: true, rows: [row('opencode', { name: 'OpenCode', instances: [reg('ext_1')] })] }))
    const out = readGuideAgents(api)
    await new Promise((r) => setTimeout(r, 0))
    expect(calls).toEqual(['state'])
    search.resolve(NONE)
    expect(await out).toEqual([{ name: 'OpenCode', noAccount: false, agentId: 'opencode', native: false }])
    expect(calls).toEqual(['state', 'regs', 'list'])
  })

  it('answers null when the Host read fails or answers not ok, so the caller reads again later', async () => {
    expect(await readGuideAgents(fakeApi(Promise.resolve(NONE), () => Promise.reject(new Error('no host'))).api)).toBeNull()
    expect(await readGuideAgents(fakeApi(Promise.resolve(NONE), async () => ({ ok: false, error: 'host not connected' })).api)).toBeNull()
  })
})

// Agents screen final fix F3: the guide goes away when a session is made (design 4.3), not when any tab opens
describe('hasSessionTab', () => {
  it('is false for no layout, and for a layout of file, preview and git tabs only', () => {
    expect(hasSessionTab(null)).toBe(false)
    const others = createSplit('row', 0.5, createGroup(fileTab('C:/a.ts')), createGroup(browserTab('b1')))
    expect(hasSessionTab(others)).toBe(false)
    expect(hasSessionTab(createGroup('git:x/y/z/'))).toBe(false)
  })

  it('is true once any group holds a session tab, local or remote', () => {
    const g = createGroup(fileTab('C:/a.ts'))
    expect(hasSessionTab(createSplit('row', 0.5, g, { ...createGroup(sessionTab('s1')) }))).toBe(true)
    expect(hasSessionTab({ ...g, tabIds: [fileTab('C:/a.ts'), sessionTab('rt1:s2')] })).toBe(true)
  })
})

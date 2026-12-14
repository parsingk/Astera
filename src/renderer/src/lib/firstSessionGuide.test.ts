import { describe, expect, it } from 'vitest'
import type { AgentRow } from '../../../core/agents/view'
import { guideAgentsOf } from './firstSessionGuide'
import { pickableIds } from './sessionPick'

function row(agentId: string, o: Partial<AgentRow> = {}): AgentRow {
  return { agentId, name: agentId, kind: 'acp', stage: 'stable', source: 'builtin', instances: [], roles: {} as AgentRow['roles'], ...o }
}
const reg = (id: string): AgentRow['instances'][number] => ({ kind: 'external', id, name: id, command: 'x', args: [] }) as AgentRow['instances'][number]

describe('guideAgentsOf', () => {
  it('lists Claude without an account as no account', () => {
    const rows = [row('claude', { name: 'Claude Code', kind: 'native', state: 'no-account' }), row('codex', { name: 'Codex', kind: 'native', state: 'accounts' }), row('x', { name: 'Gone', kind: 'native', state: 'not-installed' })]
    expect(guideAgentsOf(rows, new Set())).toEqual([{ name: 'Claude Code', noAccount: true }, { name: 'Codex', noAccount: false }])
  })

  it('lists an ACP agent only when one of its registrations is pickable, under its screen name', () => {
    const rows = [row('gemini-cli', { name: 'Gemini CLI', instances: [reg('ext_1')] }), row('opencode', { instances: [reg('ext_2')] })]
    expect(guideAgentsOf(rows, new Set(['ext_1']))).toEqual([{ name: 'Gemini', noAccount: false }])
  })

  it('does not list a hidden or missing registration', () => {
    const pickable = pickableIds([{ id: 'ext_1', hidden: true }, { id: 'ext_2' }, { id: 'ext_3' }], { ext_3: false })
    expect([...pickable]).toEqual(['ext_2'])
    expect(guideAgentsOf([row('opencode', { name: 'OpenCode', instances: [reg('ext_1')] })], pickable)).toEqual([])
  })

  it('drops the DeepSeek catalog row without a registration, and lists a pickable DeepSeek registration', () => {
    expect(guideAgentsOf([row('deepseek-harness', { name: 'DeepSeek' })], new Set())).toEqual([])
    expect(guideAgentsOf([row('deepseek-harness', { name: 'DeepSeek', instances: [reg('ext_2')] })], new Set(['ext_2']))).toEqual([{ name: 'DeepSeek', noAccount: false }])
  })
})

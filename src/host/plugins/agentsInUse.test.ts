import { describe, it, expect } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { declaredAgentsOf } from '../../core/agents/declared'
import type { OrchState } from '../../core/orchestration/state'
import { agentsInUseOf, sessionsToEnd } from './agentsInUse'

// Provider plugin SDK §8: what keeps a plugin from being updated, turned off or removed, and what Safe Mode and a
// revocation end at once
const row = (id: string, kind: 'chat' | 'terminal', agentId: string | null, alive = true, title: string | null = `${id} title`) => ({
  id,
  kind,
  title,
  alive,
  ...(agentId !== null ? { agent: { id: agentId, instanceId: 'ext_00000001', name: 'n', adapter: kind === 'chat' ? ('acp' as const) : ('pty' as const) } } : {})
})

describe('agentsInUseOf', () => {
  const regs = [
    { id: 'ext_0000000a', name: 'Mock', command: '', args: [], plugin: '@acme/mock-agents:mock' },
    { id: 'ext_0000000b', name: 'Other', command: '', args: [], plugin: '@acme/mock-agents-two:mock' },
    { id: 'ext_0000000c', name: 'Gemini', command: 'gemini', args: ['--acp'] }
  ]
  const state = {
    tasks: [{ id: 't1', title: 'Fix the login' }, { id: 't2', title: 'Review it' }, { id: 't3', title: 'Elsewhere' }, { id: 't4', title: 'Not running here' }],
    dispatches: [
      { id: 'd1', taskId: 't1', externalAgent: { id: 'ext_0000000a', name: 'Mock' } },
      { id: 'd2', taskId: 't2', externalReviewer: { id: 'ext_0000000a', name: 'Mock' } },
      { id: 'd3', taskId: 't3', externalAgent: { id: 'ext_0000000b', name: 'Other' } },
      { id: 'd4', taskId: 't4', externalAgent: { id: 'ext_0000000a', name: 'Mock' } },
      { id: 'd5', taskId: 't1', externalAgent: { id: 'ext_0000000a', name: 'Mock' } }
    ]
  } as unknown as OrchState

  it('names the live chats and terminals of its agents, and the Tasks its agents work or review in this Host now', () => {
    const sessions = [
      row('acp_1', 'chat', '@acme/mock-agents:mock'),
      row('agt_1', 'terminal', '@acme/mock-agents:mock', true, null),
      row('acp_2', 'chat', '@acme/mock-agents:mock', false),
      row('acp_3', 'chat', '@acme/mock-agents-two:mock'),
      row('acp_4', 'chat', 'google-antigravity'),
      row('s_1', 'terminal', null)
    ]
    // d4 is not run by this Host; d5 is a second Dispatch of the same Task, said once
    expect(agentsInUseOf('@acme/mock-agents', { sessions, inFlight: new Set(['d1', 'd2', 'd3', 'd5']), state, regs })).toEqual({
      sessions: [
        { id: 'acp_1', title: 'acp_1 title', kind: 'chat', agent: '@acme/mock-agents:mock' },
        { id: 'agt_1', title: 'agt_1', kind: 'terminal', agent: '@acme/mock-agents:mock' }
      ],
      busy: ['Fix the login', 'Review it']
    })
  })

  // The app check of the provider plugin SDK (Task 14): a chat with no title of its own was listed by its id, where its tab
  // shows its folder's name
  it('names a session as its tab does: its title, else its folder\u2019s name, else its id', () => {
    const at = (cwd: string | null, title: string | null) => ({ ...row('acp_9', 'chat', '@acme/mock-agents:mock', true, title), cwd })
    const named = (cwd: string | null, title: string | null) => agentsInUseOf('@acme/mock-agents', { sessions: [at(cwd, title)], inFlight: new Set(), state: null, regs }).sessions[0].title
    expect(named(path.join(os.tmpdir(), 'proj'), null)).toBe('proj')
    expect(named(path.join(os.tmpdir(), 'proj'), '로그인 고치기')).toBe('로그인 고치기')
    expect(named(null, null)).toBe('acp_9')
  })

  it('finds nothing with no state, nothing in flight and no session of its agents', () => {
    expect(agentsInUseOf('@acme/mock-agents', { sessions: [row('acp_4', 'chat', 'google-antigravity')], inFlight: new Set(['d1']), state: null, regs })).toEqual({ sessions: [], busy: [] })
  })
})

describe('sessionsToEnd', () => {
  const list = (o: { safeMode?: boolean; revoked?: boolean }) =>
    declaredAgentsOf({
      ...(o.safeMode ? { safeMode: true } : {}),
      plugins: [
        {
          id: '@acme/mock-agents',
          displayName: 'Mock Agents',
          enabled: !o.revoked,
          ...(o.revoked ? { revoked: 'leaks tokens' } : {}),
          status: o.revoked ? 'stopped' : 'ready',
          dir: '/p/m',
          permissions: ['agents.register'],
          contributes: { agents: [{ id: 'mock', name: 'Mock Agent', publisher: 'Acme', command: 'mock-agent', roles: ['interactive'], acp: { args: ['acp'] } }] }
        },
        {
          id: '@acme/off',
          displayName: 'Off',
          enabled: false,
          status: 'stopped',
          dir: '/p/o',
          permissions: ['agents.register'],
          contributes: { agents: [{ id: 'off', name: 'Off Agent', publisher: 'Acme', command: 'off-agent', roles: ['interactive'], acp: { args: ['acp'] } }] }
        }
      ]
    })
  const sessions = [row('acp_1', 'chat', '@acme/mock-agents:mock'), row('acp_2', 'chat', '@acme/off:off'), row('acp_3', 'chat', 'google-antigravity'), row('acp_4', 'chat', '@acme/mock-agents:mock', false)]

  it('ends the live sessions of an agent Safe Mode or a revocation put to sleep, and no built-in agent’s', () => {
    expect(sessionsToEnd(list({ safeMode: true }), sessions)).toEqual([
      { id: 'acp_1', title: 'acp_1 title', plugin: '@acme/mock-agents', agent: 'Mock Agent', code: 'safe-mode' },
      { id: 'acp_2', title: 'acp_2 title', plugin: '@acme/off', agent: 'Off Agent', code: 'safe-mode' }
    ])
    expect(sessionsToEnd(list({ revoked: true }), sessions)).toEqual([{ id: 'acp_1', title: 'acp_1 title', plugin: '@acme/mock-agents', agent: 'Mock Agent', code: 'revoked' }])
    // A person's turn off waits for them instead (the manager's gate)
    expect(sessionsToEnd(list({}), sessions)).toEqual([])
  })
})

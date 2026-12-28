// An agent's shell that Astera hands no session says so (Hermes, spec 2026-12-19 decision 7: `ASTERA_AGENT_SHELL=1`, which
// the CLI hands the Host as `agentShell`). Every rule that keeps a person's commands from a session's shell keeps them from
// this one too; a shell with neither is a person's, and is answered.
import { describe, it, expect, vi } from 'vitest'
import { acpScopeRefusal, handleCommand, type HostSession, type OrchServerDeps, type RuleCaller } from './command'
import { emptyState, type OrchState } from './state'
import type { AgentProfile } from '../agentProfiles/types'
import { absPath } from '../testPaths'

const NOW = '2026-12-19T00:00:00.000Z'
const ROOT = absPath('p')

const makeDeps = (extra: Partial<OrchServerDeps> = {}): OrchServerDeps => {
  const box: { state: OrchState } = { state: { ...emptyState(), projects: [{ id: 'prj_p', path: ROOT, name: 'p', addedAt: NOW }] } }
  const bypass: AgentProfile = { id: 'ap_b', name: 'Unattended', status: 'active', accountIds: ['acc1'], mcpExclude: [], permission: 'bypass', sandbox: false, createdAt: NOW, updatedAt: NOW }
  return {
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    startWorker: async () => ({ sessionId: 'sess1', cwd: ROOT, specPath: 'spec.md' }),
    releaseWorker: async () => {},
    listAccounts: () => [{ id: 'acc1', label: 'One', provider: 'claude' as const }],
    readWorker: async () => '',
    now: () => NOW,
    readAgentProfiles: async () => ({ version: 1, profiles: [bypass] }),
    appWideYolo: async () => false,
    ...extra
  } as OrchServerDeps
}

type Caller = RuleCaller & { role: 'cli' }
const agentShell: Caller = { sessionId: '', role: 'cli', agentShell: true }
const personShell: Caller = { sessionId: '', role: 'cli' }
const errorOf = (r: { body: unknown }): string => (r.body as { error: string }).error

describe('an agent shell with no session, at the rules for a person', () => {
  it('is refused chats answer, which a person shell reaches', async () => {
    const r = await handleCommand(makeDeps(), agentShell, 'chats-answer', { id: 'p1', allow: true })
    expect(r.status).toBe(403)
    expect(errorOf(r)).toMatch(/chats answer is for a person/)
    // No Host to answer it here: a person gets past the rule to that
    expect((await handleCommand(makeDeps(), personShell, 'chats-answer', { id: 'p1', allow: true })).status).toBe(409)
  })

  it('is refused a bypass agent profile while the app setting is off', async () => {
    const r = await handleCommand(makeDeps(), agentShell, 'jobs-create', { objective: 'o', cwd: ROOT, agentProfile: 'ap_b' })
    expect([r.status, (r.body as { reason?: unknown }).reason]).toEqual([403, 'agent-profile-bypass-refused'])
    expect((await handleCommand(makeDeps(), personShell, 'jobs-create', { objective: 'o', cwd: ROOT, agentProfile: 'ap_b' })).status).toBe(200)
  })

  it('is refused tasks dismiss', async () => {
    const r = await handleCommand(makeDeps(), agentShell, 'tasks-dismiss', { task: 'tsk_1', finding: 'f', note: 'n' })
    expect(r.status).toBe(403)
    expect((await handleCommand(makeDeps(), personShell, 'tasks-dismiss', { task: 'tsk_1', finding: 'f', note: 'n' })).status).toBe(404)
  })

  it('reaches no agent session it did not start', () => {
    const acp = { has: () => true, record: () => ({ createdBy: 'sess_other' }) } as unknown as Parameters<typeof acpScopeRefusal>[0]
    expect(acpScopeRefusal(acp, agentShell, 'acp_1')?.status).toBe(403)
    expect(acpScopeRefusal(acp, personShell, 'acp_1')).toBeNull()
  })

  it('is refused typing into a terminal at a permission prompt, with nothing typed', async () => {
    const rig = () => {
      const sendSession = vi.fn(async () => {})
      const row: HostSession = { id: 't1', kind: 'terminal', title: 't', accountId: 'acc1', cwd: ROOT, alive: true, state: 'waiting' }
      const deps = makeDeps({
        listSessions: async () => [row],
        readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
        sendSession,
        readChat: async () => [],
        chatSend: vi.fn(async () => ({ sent: true as const })),
        sessionTurn: vi.fn(async () => ({ alive: true, state: 'waiting' as const, prompt: 'permission' as const }))
      } as Partial<OrchServerDeps>)
      return { deps, sendSession }
    }
    const agent = rig()
    expect((await handleCommand(agent.deps, agentShell, 'sessions-send', { id: 't1', text: '1' })).status).toBe(409)
    expect(agent.sendSession).not.toHaveBeenCalled()
    const person = rig()
    expect((await handleCommand(person.deps, personShell, 'sessions-send', { id: 't1', text: '1' })).status).toBe(200)
    expect(person.sendSession).toHaveBeenCalledTimes(1)
  })

  it('is refused clearing the start marks, which the app, the Host and a person shell send', async () => {
    const r = await handleCommand(makeDeps(), agentShell, 'run-start-marks-clear', {})
    expect(r.status).toBe(403)
    expect((await handleCommand(makeDeps(), personShell, 'run-start-marks-clear', {})).status).not.toBe(403)
  })
})

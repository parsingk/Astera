import { describe, it, expect } from 'vitest'
import { emptyState } from './state'
import type { OrchState } from './state'
import { mcpCoordinatorRefusal, MCP_COORDINATOR_COMMANDS, START_RUN_KEYS } from './mcpCoordinator'

const A = 'acp_00000000000a'
const B = 'acp_00000000000b'

const state = (): OrchState =>
  ({
    ...emptyState(),
    runs: [
      { id: 'run_a', coordinatorSessionId: A },
      { id: 'run_b', externalCoordinatorSessionId: B }
    ],
    tasks: [
      { id: 'tsk_a', runId: 'run_a' },
      { id: 'tsk_b', runId: 'run_b' },
      { id: 'tsk_plan' },
      { id: 'tsk_orphan', runId: 'run_gone' }
    ],
    messages: [{ id: 'msg_a', runId: 'run_a', type: 'question' }]
  }) as unknown as OrchState

const ARGS: Record<string, Record<string, unknown>> = {
  'run-create': { objective: 'o', cwd: 'D:/p' },
  reply: { id: 'msg_a', body: 'x' },
  'gate-create': { task: 'tsk_a', question: 'q' },
  'worker-start': { taskId: 'tsk_a', agent: 'claude', account: 'acc' }
}

describe('mcpCoordinatorRefusal', () => {
  it('names the four commands', () => {
    expect([...MCP_COORDINATOR_COMMANDS].sort()).toEqual(['gate-create', 'reply', 'run-create', 'worker-start'])
  })
  it('leaves every role but mcp alone', () => {
    expect(mcpCoordinatorRefusal(state(), { sessionId: '', role: 'cli' }, 'reply', { id: 'msg_a' })).toBeNull()
    expect(mcpCoordinatorRefusal(state(), { sessionId: A, role: 'app' }, 'worker-start', { taskId: 'tsk_b' })).toBeNull()
  })
  it('refuses an mcp caller with no proven session', () => {
    for (const cmd of MCP_COORDINATOR_COMMANDS)
      expect(mcpCoordinatorRefusal(state(), { sessionId: A, role: 'mcp' }, cmd, ARGS[cmd])).toEqual({
        status: 403,
        body: { error: `${cmd} needs the chat session that called it: this MCP client passed no session Astera recognised` }
      })
  })
  it('lets the proven coordinator of the target Run through, by either slot', () => {
    const a = { sessionId: A, role: 'mcp', byToken: true } as const
    expect(mcpCoordinatorRefusal(state(), a, 'reply', { id: 'msg_a' })).toBeNull()
    expect(mcpCoordinatorRefusal(state(), a, 'gate-create', { task: 'tsk_a' })).toBeNull()
    expect(mcpCoordinatorRefusal(state(), a, 'worker-start', { taskId: 'tsk_a' })).toBeNull()
    expect(mcpCoordinatorRefusal(state(), { sessionId: B, role: 'mcp', byToken: true }, 'worker-start', { task: 'tsk_b' })).toBeNull()
  })
  it('refuses a proven chat that does not coordinate the target Run', () => {
    expect(mcpCoordinatorRefusal(state(), { sessionId: B, role: 'mcp', byToken: true }, 'gate-create', { task: 'tsk_a' })).toEqual({
      status: 403,
      body: { error: 'run run_a is not a Run this session coordinates' }
    })
  })
  it('answers null for a target that is not there, so the command answers its own 404', () => {
    expect(mcpCoordinatorRefusal(state(), { sessionId: A, role: 'mcp', byToken: true }, 'reply', { id: 'msg_x' })).toBeNull()
  })
  it('start_run takes none of the coordinator or schedule keys, and the nested jobs-create forward passes', () => {
    const c = { sessionId: A, role: 'mcp', byToken: true } as const
    for (const key of ['schedule', 'coordinatorAccount', 'coordinatorProvider', 'coordinatorAgent', 'coordinatorKind', 'workerAccount', 'coordinatorLimitResume', 'agentProfileId', 'githubLifecycle', 'modelProfile', 'somethingNew'])
      expect(mcpCoordinatorRefusal(state(), c, 'run-create', { objective: 'o', [key]: 'x' })).toEqual({
        status: 400,
        body: { error: `${key} is not taken from a chat: the chat that calls start_run coordinates the Run itself` }
      })
    expect(mcpCoordinatorRefusal(state(), c, 'run-create', { objective: 'o', cwd: 'D:/p' })).toBeNull()
    const all = { objective: 'o', cwd: 'D:/p', concurrency: 2, convergence: true, maxFixAttempts: 1, maxReviewRounds: 1, blockingSeverity: 'high', maxTotalMinutes: 5 }
    expect(mcpCoordinatorRefusal(state(), c, 'run-create', all)).toBeNull()
    expect([...START_RUN_KEYS]).toEqual(expect.arrayContaining(Object.keys(all)))
    expect(mcpCoordinatorRefusal(state(), c, 'run-create', { auto: true, coordinatorAccount: 'acc' })).toBeNull()
    // jobs-create's forward carries the MCP caller as it came, proven or not
    expect(mcpCoordinatorRefusal(state(), { sessionId: '', role: 'mcp' }, 'run-create', { auto: true, coordinatorAccount: 'acc' })).toBeNull()
  })
  it('refuses a Task with no Run, or whose Run is gone, and passes a Task or message that is missing', () => {
    const c = { sessionId: A, role: 'mcp', byToken: true } as const
    expect(mcpCoordinatorRefusal(state(), c, 'gate-create', { task: 'tsk_plan' })).toEqual({
      status: 403,
      body: { error: 'task tsk_plan is not in a Run this session coordinates' }
    })
    expect(mcpCoordinatorRefusal(state(), c, 'worker-start', { taskId: 'tsk_plan' })?.status).toBe(403)
    expect(mcpCoordinatorRefusal(state(), c, 'gate-create', { task: 'tsk_orphan' })).toEqual({
      status: 403,
      body: { error: 'run run_gone is not a Run this session coordinates' }
    })
    expect(mcpCoordinatorRefusal(state(), c, 'gate-create', { task: 'tsk_none' })).toBeNull()
    expect(mcpCoordinatorRefusal(state(), c, 'reply', { id: 'msg_none' })).toBeNull()
  })
})

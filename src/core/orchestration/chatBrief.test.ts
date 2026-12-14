import { describe, expect, it } from 'vitest'
import { chatCoordinatorBriefOf, coordinatorBriefInput } from './chatBrief'
import { buildChatHandoverPrompt } from './chatHandover'
import type { OrchState } from './state'

const job = { id: 'job_1', objective: 'Fix login', coordinatorAgentId: 'ext_a', coordinatorAgentKind: 'chat', workerAccountId: 'acc_w', concurrency: 2 }
const run = { id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: '2026-12-14T00:00:00.000Z', coordinatorSessionId: 'acp_aaaaaaaaaaaa' }
const task = { id: 'tsk_1', runId: 'run_1' }
const stateOf = (o: { job?: object; run?: object; tasks?: object[] } = {}): OrchState =>
  ({ jobs: [{ ...job, ...o.job }], runs: [{ ...run, ...o.run }], tasks: o.tasks ?? [] }) as unknown as OrchState

describe('chatCoordinatorBriefOf', () => {
  it('is the chat brief of the Run whose slot names the session, from its Tasks as they are now', () => {
    const planning = chatCoordinatorBriefOf(stateOf(), 'acp_aaaaaaaaaaaa')!
    expect(planning).toContain('PLAN THIS JOB FIRST')
    const laidOut = chatCoordinatorBriefOf(stateOf({ tasks: [task] }), 'acp_aaaaaaaaaaaa')!
    expect(laidOut).toContain('THE PLAN IS ALREADY MADE')
    expect(laidOut).toBe(buildChatHandoverPrompt(coordinatorBriefInput(stateOf({ tasks: [task] }), job as never, 'run_1', { kind: 'agent', id: 'ext_a' })))
    expect(planning).toContain('accountId=acc_w')
  })

  it('is null for a session no Run holds, a Job that is not a chat one, a finished Run and a Job that is gone', () => {
    expect(chatCoordinatorBriefOf(stateOf(), 'acp_bbbbbbbbbbbb')).toBeNull()
    expect(chatCoordinatorBriefOf(stateOf({ job: { coordinatorAgentKind: undefined } }), 'acp_aaaaaaaaaaaa')).toBeNull()
    expect(chatCoordinatorBriefOf(stateOf({ run: { endedAt: '2026-12-14T01:00:00.000Z' } }), 'acp_aaaaaaaaaaaa')).toBeNull()
    expect(chatCoordinatorBriefOf(stateOf({ run: { jobId: 'job_gone' } }), 'acp_aaaaaaaaaaaa')).toBeNull()
  })
})

import { describe, it, expect, vi } from 'vitest'
import { startChatCoordinator } from './chatCoordinator'
import type { HostSession } from '../core/orchestration/command'

// A registered agent that coordinates from an ACP chat: the Host opens the chat with the brief as its first prompt.
describe('startChatCoordinator', () => {
  const row: HostSession = { id: 'acp_00000000000a', kind: 'chat', title: 'Coordinator · run_0123456789', accountId: null, cwd: 'D:/p', alive: true, state: 'unknown' }
  const BRIEF = 'BRIEF\nsecond line'

  it("opens the agent's chat with the brief as its first prompt, titled as a terminal coordinator is", async () => {
    const create = vi.fn(async () => row)
    const r = await startChatCoordinator({ acp: { create } }, { runId: 'run_0123456789abcdef', cwd: 'D:/p', agentId: 'ext_1', brief: BRIEF })
    expect(r).toEqual({ sessionId: 'acp_00000000000a' })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith(
      { agentId: 'ext_1', cwd: 'D:/p', title: 'Coordinator · run_01234567', prompt: BRIEF, startedBy: 'agent' },
      { callerBoxed: false }
    )
    expect(create.mock.calls[0] as unknown[]).not.toContainEqual(expect.objectContaining({ unattended: expect.anything() }))
  })
})

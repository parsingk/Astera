import { describe, expect, it } from 'vitest'
import { heldSessions } from './heldSessions'

const rig = (ptys: number, procs: number, chats: number | null) => ({
  registry: { holdingCount: () => ptys },
  procs: { liveCount: () => procs },
  acp: chats === null ? null : { live: () => Array.from({ length: chats }, (_, i) => ({ id: `acp_${i}` })) }
})

// Found with a real Antigravity chat (2027-01-02): the Host left a minute after its last client and ended the open chat
describe('the sessions that hold the Host', () => {
  it('an external agent\u2019s live chat holds it with nothing else running', () => {
    expect(heldSessions(rig(0, 0, 1))).toBe(1)
  })
  it('ptys, Claude and Codex chats and external agents\u2019 chats are one count', () => {
    expect(heldSessions(rig(2, 1, 3))).toBe(6)
  })
  it('nothing live holds nothing, a Host with no external agents too', () => {
    expect(heldSessions(rig(0, 0, 0))).toBe(0)
    expect(heldSessions(rig(0, 0, null))).toBe(0)
  })
})

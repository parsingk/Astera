import { describe, it, expect } from 'vitest'
import { attachAcpSessionPush } from './acpSessionPush'
import { HOST_YIELD_ACP_SESSIONS, type HostMessage } from '../core/host/protocol'
import type { AcpSessionSignal } from './acpSessions'
import type { AcpSessionRecord } from '../core/acpSessions/registry'

const rec = (id: string, o: { title?: string | null; restartOf?: string; slack?: boolean; customTitle?: string } = {}): AcpSessionRecord =>
  ({
    schemaVersion: 1,
    id,
    title: o.title ?? null,
    cwd: 'D:/p',
    agent: { id: 'opencode', instanceId: 'ext_1', name: 'OpenCode', adapter: 'acp' },
    lifecycle: 'ready',
    ...(o.restartOf !== undefined ? { restartOf: o.restartOf } : {}),
    ...(o.slack === true ? { slack: true } : {}),
    ...(o.customTitle !== undefined ? { customTitle: o.customTitle } : {})
  }) as unknown as AcpSessionRecord

type Stand = { status: 'idle' | 'working' | 'waiting'; prompt: 'permission' | null }

/** The manager's members the push reads, over fixed live sessions, their records and where they stand. */
const fake = (sessions: Record<string, { rec: AcpSessionRecord; stand: Stand | null; live?: boolean }>) => {
  let cb: ((id: string, s: AcpSessionSignal) => void) | null = null
  let unsubscribed = 0
  const acp = {
    subscribe: (f: (id: string, s: AcpSessionSignal) => void) => {
      cb = f
      return () => {
        cb = null
        unsubscribed += 1
      }
    },
    live: () =>
      Object.entries(sessions)
        .filter(([, s]) => s.live !== false)
        .map(([id, s]) => ({ id, cwd: s.rec.cwd, title: s.rec.title || s.rec.agent.name })),
    stateOf: (id: string) => sessions[id]?.stand ?? null,
    recordOf: (id: string) => sessions[id]?.rec ?? null
  }
  return { acp, tell: (id: string, s: AcpSessionSignal) => cb?.(id, s), unsubscribed: () => unsubscribed }
}

const ACP = 'acp_0123456789ab'

describe('the ACP session state push (release step 5, Task 3)', () => {
  it('tells a status signal with the record title, name, cwd and restartOf, only to apps that yield acp-sessions', () => {
    const f = fake({ [ACP]: { rec: rec(ACP, { title: '이슈 #4', restartOf: 'acp_0ddba11ba11d' }), stand: null } })
    const sent: Array<{ m: HostMessage; older: boolean; current: boolean }> = []
    const push = attachAcpSessionPush({
      acp: f.acp,
      broadcast: (m, to) =>
        sent.push({ m, older: to(new Set(['worktrees']), new Set()), current: to(new Set(['worktrees', HOST_YIELD_ACP_SESSIONS]), new Set()) })
    })
    f.tell(ACP, { type: 'status', status: 'waiting', prompt: 'permission' })
    expect(sent).toEqual([
      {
        m: { t: 'acp-session-state', id: ACP, status: 'waiting', prompt: 'permission', title: '이슈 #4', customTitle: null, name: 'OpenCode', cwd: 'D:/p', slack: false, restartOf: 'acp_0ddba11ba11d' },
        older: false,
        current: true
      }
    ])
    push.dispose()
    expect(f.unsubscribed()).toBe(1)
    f.tell(ACP, { type: 'status', status: 'idle' })
    expect(sent).toHaveLength(1)
  })

  it('uses the agent name when the title is empty, and reads slack from the record', () => {
    const f = fake({ [ACP]: { rec: rec(ACP, { slack: true }), stand: null } })
    const sent: HostMessage[] = []
    attachAcpSessionPush({ acp: f.acp, broadcast: (m) => sent.push(m) })
    f.tell(ACP, { type: 'status', status: 'idle' })
    expect(sent).toEqual([{ t: 'acp-session-state', id: ACP, status: 'idle', prompt: null, title: 'OpenCode', customTitle: null, name: 'OpenCode', cwd: 'D:/p', slack: true }])
  })

  // Release step 7: the name a person gave the session rides beside its title, which stays the record's own (an older app
  // reads that one), null when it has none
  it("carries the person's name for the session beside the record title, on each signal and in the greeting", () => {
    const f = fake({ [ACP]: { rec: rec(ACP, { title: '이슈 #4', customTitle: '쿠폰 고치기' }), stand: { status: 'idle', prompt: null } } })
    const sent: HostMessage[] = []
    const push = attachAcpSessionPush({ acp: f.acp, broadcast: (m) => sent.push(m) })
    f.tell(ACP, { type: 'status', status: 'working' })
    f.tell(ACP, { type: 'ended' })
    expect(sent).toMatchObject([
      { status: 'working', title: '이슈 #4', customTitle: '쿠폰 고치기' },
      { status: 'ended', title: '이슈 #4', customTitle: '쿠폰 고치기' }
    ])
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_ACP_SESSIONS]))
    expect(told).toMatchObject([{ id: ACP, status: 'idle', customTitle: '쿠폰 고치기' }])
  })

  it('tells ended as status ended', () => {
    const f = fake({ [ACP]: { rec: rec(ACP), stand: null } })
    const sent: HostMessage[] = []
    attachAcpSessionPush({ acp: f.acp, broadcast: (m) => sent.push(m) })
    f.tell(ACP, { type: 'ended' })
    expect(sent).toMatchObject([{ t: 'acp-session-state', id: ACP, status: 'ended', prompt: null }])
  })

  it('says nothing for a session whose record is gone', () => {
    const f = fake({})
    const sent: HostMessage[] = []
    attachAcpSessionPush({ acp: f.acp, broadcast: (m) => sent.push(m) })
    f.tell(ACP, { type: 'ended' })
    expect(sent).toEqual([])
  })

  it('tells a yielding app one message per live session right after its hello, and no other app', () => {
    const f = fake({
      acp_aaaaaaaaaaaa: { rec: rec('acp_aaaaaaaaaaaa'), stand: { status: 'working', prompt: null } },
      acp_bbbbbbbbbbbb: { rec: rec('acp_bbbbbbbbbbbb'), stand: { status: 'waiting', prompt: 'permission' } },
      acp_cccccccccccc: { rec: rec('acp_cccccccccccc'), stand: null, live: false }
    })
    const push = attachAcpSessionPush({ acp: f.acp, broadcast: () => {} })
    const told: HostMessage[] = []
    push.greeted((m) => told.push(m), new Set(['worktrees']))
    expect(told).toEqual([])
    push.greeted((m) => told.push(m), new Set([HOST_YIELD_ACP_SESSIONS]))
    expect(told.map((m) => m.t === 'acp-session-state' && [m.id, m.status, m.prompt])).toEqual([
      ['acp_aaaaaaaaaaaa', 'working', null],
      ['acp_bbbbbbbbbbbb', 'waiting', 'permission']
    ])
  })

  it('logs a broadcast that throws and does not rethrow it', () => {
    const f = fake({ [ACP]: { rec: rec(ACP), stand: null } })
    const logs: string[] = []
    attachAcpSessionPush({
      acp: f.acp,
      broadcast: () => {
        throw new Error('socket gone')
      },
      log: (m) => logs.push(m)
    })
    expect(() => f.tell(ACP, { type: 'status', status: 'idle' })).not.toThrow()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain(ACP)
    expect(logs[0]).toContain('socket gone')
  })
})

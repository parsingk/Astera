import { describe, it, expect } from 'vitest'
import { pathInUseVerdict, acpSessionsForInUse, acpSessionRoot, agentUsers, reapBeforeRemove, type PathUsers } from './pathInUse'

const none: PathUsers = { sessions: [], runs: [], agentTerminals: [], acpSessions: [] }
const P = process.platform === 'win32' ? 'D:\\w\\a' : '/w/a'
const IN = process.platform === 'win32' ? 'D:\\w\\a\\sub' : '/w/a/sub'

describe('pathInUseVerdict', () => {
  it('a running session in the folder', () => {
    expect(pathInUseVerdict(P, { ...none, sessions: [{ status: 'running', cwd: IN, title: 't' }] })).toBe('SESSION:t')
    expect(pathInUseVerdict(P, { ...none, sessions: [{ status: 'stopped', cwd: IN, title: 't' }] })).toBeNull()
  })
  it('an active run', () => {
    expect(pathInUseVerdict(P, { ...none, runs: [{ projectPath: IN, configName: 'dev' }] })).toBe('RUN:dev')
  })
  it('an agent terminal in the folder', () => {
    expect(pathInUseVerdict(P, { ...none, agentTerminals: [{ cwd: IN, title: 'gem', agentId: 'ext_1' }] })).toBe('SESSION:gem')
    expect(pathInUseVerdict(P, { ...none, agentTerminals: [{ cwd: IN, title: null, agentId: 'ext_1' }] })).toBe('SESSION:ext_1')
  })
  it('a live ACP session in the folder', () => {
    expect(pathInUseVerdict(P, { ...none, acpSessions: [{ cwd: IN, title: 'chat', alive: true }] })).toBe('SESSION:chat')
    expect(pathInUseVerdict(P, { ...none, acpSessions: [{ cwd: IN, title: 'chat', alive: false }] })).toBeNull()
  })
  it("acpSessions 'unknown' is UNKNOWN when nothing else matched", () => {
    expect(pathInUseVerdict(P, { ...none, acpSessions: 'unknown' })).toBe('UNKNOWN')
    expect(pathInUseVerdict(P, { ...none, runs: [{ projectPath: IN, configName: 'dev' }], acpSessions: 'unknown' })).toBe('RUN:dev')
  })
  it.runIf(process.platform === 'win32')('matches across a trailing separator and slash direction', () => {
    expect(pathInUseVerdict('D:/w/a/', { ...none, acpSessions: [{ cwd: 'D:\\w\\a\\sub', title: 'x', alive: true }] })).toBe('SESSION:x')
  })
})

describe('acpSessionsForInUse', () => {
  const rows = [{ id: 'acp_1', kind: 'chat', title: 'g', cwd: 'D:/p', alive: true }]
  it('reads the rows of a 200', async () => {
    expect(await acpSessionsForInUse(async () => ({ status: 200, body: rows }))).toEqual([{ cwd: 'D:/p', title: 'g', alive: true }])
  })
  it('no Host means none', async () => {
    expect(await acpSessionsForInUse(async () => ({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }))).toEqual([])
  })
  it('a timeout, a lost Host or a throw is unknown', async () => {
    expect(await acpSessionsForInUse(async () => ({ status: 504, body: { code: 'TIMEOUT' } }))).toBe('unknown')
    expect(await acpSessionsForInUse(async () => ({ status: 502, body: { code: 'HOST_LOST' } }))).toBe('unknown')
    expect(await acpSessionsForInUse(async () => { throw new Error('x') })).toBe('unknown')
  })
})

describe('agentUsers', () => {
  const rows = [
    { id: 'agt_1', title: 'astera', cwd: 'D:/p/astera', alive: true, agent: { id: 'google-antigravity', instanceId: 'ext_1' } },
    { id: 'acp_2', title: '', cwd: 'D:/p/web', alive: true, agent: { id: 'google-antigravity', instanceId: 'ext_1' } },
    { id: 'acp_3', title: 'ended', cwd: 'D:/p', alive: false, agent: { instanceId: 'ext_1' } },
    { id: 'acp_4', title: 'no agent', cwd: 'D:/p', alive: true }
  ]
  it('names each running session by its tab, with the registration it runs on', async () => {
    expect(await agentUsers(async () => ({ status: 200, body: rows }))).toEqual([{ agentId: 'ext_1', title: 'astera' }, { agentId: 'ext_1', title: 'web' }])
  })
  it('is none with no Host and unknown when it did not answer', async () => {
    expect(await agentUsers(async () => ({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }))).toEqual([])
    expect(await agentUsers(async () => ({ status: 504, body: {} }))).toBe('unknown')
  })
})

describe('a row without a title', () => {
  // As its tab is named, so a person finds the session the refusal speaks of
  it('is tagged with the name a person gave it, else its folder', async () => {
    const n = await acpSessionsForInUse(async () => ({ status: 200, body: [
      { id: 'acp_9', title: 'mine', agent: { name: 'OpenCode' }, cwd: 'D:/p', alive: true },
      { id: 'acp_8', title: '', agent: { name: 'OpenCode' }, cwd: 'D:/p', alive: true },
      { id: 'acp_7', title: '', agent: {}, cwd: 'D:/p', alive: true }
    ] }))
    expect(n).toEqual([{ cwd: 'D:/p', title: 'mine', alive: true }, { cwd: 'D:/p', title: 'p', alive: true }, { cwd: 'D:/p', title: 'p', alive: true }])
  })
})

describe('reapBeforeRemove', () => {
  const main = () => ({ sessions: [], runs: [], agentTerminals: [] })
  it('keeps a folder under a live ACP session', async () => {
    const f = reapBeforeRemove(async () => ({ status: 200, body: [{ id: 'acp_1', title: 'g', cwd: IN, alive: true }] }), main)
    expect(await f(P)).toBe('SESSION:g')
  })
  it('keeps the folder when the Host did not answer, frees it when none runs', async () => {
    expect(await reapBeforeRemove(async () => ({ status: 504, body: {} }), main)(P)).toBe('UNKNOWN')
    expect(await reapBeforeRemove(async () => ({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }), main)(P)).toBeNull()
  })
})

// main's folder check allows the folder of each agent session the Host holds, chat or terminal, live or ended, as it does
// a session's of its own (ipc.ts assertAllowedPath): a session started in a folder nothing else knows keeps its calls
describe('acpSessionRoot', () => {
  it('answers the folder of the Host\'s agent session the path is in, an ended one too', async () => {
    const list = async () => ({ status: 200, body: [{ id: 'acp_1', title: 'g', cwd: P, alive: false }] })
    expect(await acpSessionRoot(IN, list)).toBe(P)
    expect(await acpSessionRoot(P, list)).toBe(P)
  })
  it('is null for a path in no agent session\'s folder', async () => {
    const OUT = process.platform === 'win32' ? 'D:\\w\\b' : '/w/b'
    expect(await acpSessionRoot(OUT, async () => ({ status: 200, body: [{ id: 'acp_1', title: 'g', cwd: P, alive: true }] }))).toBeNull()
  })
  it('is null with no Host, a Host that did not answer, or a throw', async () => {
    expect(await acpSessionRoot(IN, async () => ({ status: 409, body: { code: 'HOST_NOT_RUNNING' } }))).toBeNull()
    expect(await acpSessionRoot(IN, async () => ({ status: 504, body: { code: 'TIMEOUT' } }))).toBeNull()
    expect(await acpSessionRoot(IN, async () => { throw new Error('x') })).toBeNull()
  })
})

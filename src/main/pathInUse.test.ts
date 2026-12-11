import { describe, it, expect } from 'vitest'
import { pathInUseVerdict, acpSessionsForInUse, type PathUsers } from './pathInUse'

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

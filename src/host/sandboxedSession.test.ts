// Final fix pass (C3): the Host reads whether a caller's session runs in the sandbox from the note its manager wrote.
import { describe, it, expect } from 'vitest'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry, type RegistryProc } from './procRegistry'
import { sessionHeldIn, sessionSandboxedIn } from './sandboxedSession'

const fakePty = (): RegistryPty => ({ pid: 1, onData: () => {}, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {}, pause: () => {}, resume: () => {} })
const fakeProc = (): RegistryProc => ({ pid: 2, onData: () => {}, onExit: () => {}, write: () => {}, kill: () => {} })

describe('sessionSandboxedIn', () => {
  it('reads the mark off a live terminal’s or chat’s note, and answers false for a session not held', () => {
    const ptys = new PtyRegistry({ spawn: () => fakePty(), log: () => {} })
    const procs = new ProcRegistry({ spawn: () => fakeProc(), log: () => {} })
    const opts = { cwd: 'D:/p', cols: 80, rows: 24, env: {} }
    ptys.open({ id: 'p1', file: 'codex', args: [], opts, meta: { kind: 'session', id: 'ses_box', restore: { sandboxed: true, sandboxKind: 'sandbox' } } })
    ptys.open({ id: 'p2', file: 'codex', args: [], opts, meta: { kind: 'session', id: 'ses_open', restore: {} } })
    procs.open({ id: 'q1', file: 'codex', args: ['app-server'], opts: { cwd: 'D:/p', env: {} }, meta: { kind: 'chat', id: 'chat_box', restore: { sandboxed: true } } })
    procs.open({ id: 'q2', file: 'codex', args: ['app-server'], opts: { cwd: 'D:/p', env: {} }, meta: { kind: 'chat', id: 'chat_open', restore: {} } })
    const asked = (id: string) => sessionSandboxedIn({ ptys, procs }, id)
    expect(asked('ses_box')).toBe(true)
    expect(asked('chat_box')).toBe(true)
    expect(asked('ses_open')).toBe(false)
    expect(asked('chat_open')).toBe(false)
    expect(asked('ses_gone')).toBe(false)
  })

  // Remote governance design §7.4 (ruling R13-1): `caller-sandboxed` counts a session this Host does not hold as sandboxed.
  it('sessionHeldIn says whether a live terminal or chat holds the session', () => {
    const ptys = new PtyRegistry({ spawn: () => fakePty(), log: () => {} })
    const procs = new ProcRegistry({ spawn: () => fakeProc(), log: () => {} })
    ptys.open({ id: 'p1', file: 'codex', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 'ses_open', restore: {} } })
    procs.open({ id: 'q1', file: 'codex', args: ['app-server'], opts: { cwd: 'D:/p', env: {} }, meta: { kind: 'chat', id: 'chat_open', restore: {} } })
    const held = (id: string) => sessionHeldIn({ ptys, procs }, id)
    expect(held('ses_open')).toBe(true)
    expect(held('chat_open')).toBe(true)
    expect(held('ses_gone')).toBe(false)
  })

  // S5b Task 7: an agent terminal session's own CLI (ASTERA_SESSION is its `agt_` id) is a session this Host holds, never
  // in a sandbox (a sandboxed caller starts none), so it is not refused what a Claude terminal's CLI may do
  it("an agent terminal's live pty holds its session, which is not sandboxed; once it ended it is not held", () => {
    let exit: (e: { exitCode: number }) => void = () => {}
    const ptys = new PtyRegistry({ spawn: () => ({ ...fakePty(), onExit: (cb) => void (exit = cb) }), log: () => {} })
    const procs = new ProcRegistry({ spawn: () => fakeProc(), log: () => {} })
    ptys.open({
      id: 'p1',
      file: 'agy',
      args: [],
      opts: { cwd: 'D:/p', cols: 120, rows: 30, env: {} },
      meta: { kind: 'agent', id: 'agt_0123456789ab', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/p', title: null } }
    })
    expect(sessionHeldIn({ ptys, procs }, 'agt_0123456789ab')).toBe(true)
    expect(sessionSandboxedIn({ ptys, procs }, 'agt_0123456789ab')).toBe(false)
    exit({ exitCode: 0 })
    expect(sessionHeldIn({ ptys, procs }, 'agt_0123456789ab')).toBe(false)
  })
})

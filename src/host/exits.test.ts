import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PtyRegistry, type RegistryPty } from './registry'
import { createHostExits, ENDED_WITHOUT_A_CODE, ptyHeldBy, type HostExitsDeps } from './exits'
import { EXIT_DEFER_MS } from '../core/orchestration/exec/exitOwner'
import type { ClientMessage, PtyMeta } from '../core/host/protocol'

/** A pty whose exit the test fires. */
function fakePty(): RegistryPty & { exit(code: number): void } {
  let onExit: (e: { exitCode: number }) => void = () => {}
  return {
    pid: 1,
    onData: () => {},
    onExit: (cb) => { onExit = cb },
    write: () => {},
    resize: () => {},
    kill: () => {},
    pause: () => {},
    resume: () => {},
    exit: (code) => onExit({ exitCode: code })
  }
}

const opts = { cwd: 'D:/p', cols: 80, rows: 24, env: {} }

/** A real registry over fake ptys, and the exit owner listening to it. */
const rig = (over: { sessionExited?: HostExitsDeps['sessionExited']; orphaned?: HostExitsDeps['orphanedSessions'] } = {}) => {
  const ptys = new Map<string, ReturnType<typeof fakePty>>()
  let opening = ''
  const registry = new PtyRegistry({
    spawn: () => {
      const p = fakePty()
      ptys.set(opening, p)
      return p
    },
    log: () => {}
  })
  const logs: string[] = []
  const exits = createHostExits({
    registry,
    sessionExited: over.sessionExited ?? (async () => {}),
    orphanedSessions: over.orphaned ?? (() => []),
    log: (m) => logs.push(m)
  })
  return {
    registry,
    exits,
    logs,
    open(id: string, meta: PtyMeta): void {
      opening = id
      const r = registry.open({ id, file: 'cmd.exe', args: [], opts, meta })
      if (!r.ok) throw new Error(r.error)
    },
    exit(id: string, code: number): void {
      ptys.get(id)!.exit(code)
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('createHostExits', () => {
  it('handles the exit of a session no app holds, after the defer', async () => {
    const exited: Array<{ sessionId: string; exitCode: number }> = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    h.exit('p1', 1)
    expect(exited).toEqual([])
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: 1 }])
  })

  it('leaves the exit of a session an app holds to that app', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    h.exits.heldBy('p1', 7)
    h.exit('p1', 0)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(exited).toEqual([])
  })

  it("an agent pty's exit reaches sessionExited after the defer, held or not", async () => {
    const exited: Array<{ sessionId: string; exitCode: number }> = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'agent', id: 'agt_0123456789ab', restore: {} })
    h.open('p2', { kind: 'agent', id: 'agt_ba9876543210', restore: {} })
    h.exits.heldBy('p2', 7)
    h.exit('p1', 0)
    h.exit('p2', 3)
    expect(exited).toEqual([])
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'agt_0123456789ab', exitCode: 0 }, { sessionId: 'agt_ba9876543210', exitCode: 3 }])
  })

  it('ignores ptys that are not agent sessions', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'run', id: 'run_1', restore: {} })
    h.open('p2', { kind: 'terminal', id: 'trm_1', restore: {} })
    h.exit('p1', 1)
    h.exit('p2', 1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(exited).toEqual([])
  })

  // Review of Task 11, I3: a worker the Host spawned for a CLI call while the app is open is held by
  // nobody, because the app never sent a pty-spawn or pty-attach for it. The owner is whoever spawned
  // it, so the Host handles its exit even with an app attached.
  it('handles the exit of a session the Host spawned while an app is attached and holds others', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p_app', { kind: 'session', id: 'ses_app', restore: {} })
    h.exits.heldBy('p_app', 7)
    h.open('p_host', { kind: 'session', id: 'ses_host', restore: {} })
    h.exit('p_host', 2)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_host', exitCode: 2 }])
  })

  // §2.6: the exit that lands while the app is quitting inside its own defer.
  it('closes, at handover, a Dispatch whose session died while the app held it', async () => {
    const exited: unknown[] = []
    const h = rig({
      sessionExited: async (e) => { exited.push(e) },
      orphaned: (alive) => ['ses_1', 'ses_live', 'ses_never'].filter((s) => !alive(s))
    })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.open('p2', { kind: 'session', id: 'ses_live', restore: {} }); h.exits.heldBy('p2', 7)
    h.exit('p1', 3) // held: the app should have handled it, and quit instead
    h.exits.appGone(7)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: 3 }])
    expect(h.logs.join('\n')).toMatch(/ses_never/) // R3: never held here, skipped and said
  })

  // M1 of Tasks 6-8: a pty that ended with no code has ended. The handover closes it, and only a
  // session the registry never held is skipped.
  it('closes, at handover, a session whose pty ended with no code', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) }, orphaned: (alive) => ['ses_1'].filter((s) => !alive(s)) })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.exit('p1', undefined as unknown as number)
    h.exits.appGone(7)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: ENDED_WITHOUT_A_CODE }])
  })

  it('hands on a pty with no code as the same ended-without-a-code value', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    h.exit('p1', undefined as unknown as number)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: ENDED_WITHOUT_A_CODE }])
  })

  it('keeps another app socket\'s marks when one app socket closes', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.open('p2', { kind: 'session', id: 'ses_2', restore: {} }); h.exits.heldBy('p2', 8)
    h.exits.appGone(7)
    h.exit('p2', 1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(exited).toEqual([])
  })

  // The CLI connects once per command, and its socket held nothing to hand over.
  it('runs no handover for a socket that never held a pty', async () => {
    const asked: number[] = []
    const h = rig({ orphaned: () => { asked.push(1); return [] } })
    h.exits.appGone(9)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(asked).toEqual([])
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.exits.appGone(7)
    h.exits.appGone(7) // a second close of the same socket number has nothing left to hand over
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(asked).toEqual([1])
  })

  // Sandbox follow-ups, round 2: a pty message from anything but the proven app is refused (ptyHost.ts), so it holds
  // nothing either: a CLI that attached would otherwise keep the Host from a pty's exit and its rolling. (A hello with no
  // role, an app 1.3.25 or older, speaks protocol 3 elsewhere and never reaches this Host.)
  it('lets no socket but the app hold a pty, so the Host keeps the exit of one a CLI attached', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_old', restore: {} })
    for (const role of ['cli', 'mcp'] as const) expect(ptyHeldBy({ t: 'pty-attach', id: 'p1' }, { greeted: true, role })).toBeNull()
    expect(ptyHeldBy({ t: 'pty-spawn', id: 'p2', file: 'cmd.exe', args: [], opts }, { greeted: true, role: 'cli' })).toBeNull()
    expect(h.exits.holdersOf('p1')).toEqual([])
    h.exit('p1', 1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS * 2)
    expect(exited).toEqual([{ sessionId: 'ses_old', exitCode: 1 }])
  })

  it('holds a pty for a pty-spawn or a pty-attach and for nothing the CLI sends', () => {
    const greeted = { greeted: true, role: 'app' as const }
    const spawn: ClientMessage = { t: 'pty-spawn', id: 'p1', file: 'cmd.exe', args: [], opts }
    expect(ptyHeldBy(spawn, greeted)).toBe('p1')
    expect(ptyHeldBy({ t: 'pty-attach', id: 'p2' }, greeted)).toBe('p2')
    const cli: ClientMessage[] = [
      { t: 'hello', protocol: 3, app: '1.4.0', role: 'cli' },
      { t: 'ping', seq: 1 },
      { t: 'orch-call', call: 'c1', cmd: 'worker-start', args: {} },
      { t: 'retire', reason: 'user' }
    ]
    for (const m of cli) expect(ptyHeldBy(m, greeted)).toBeNull()
    // Asking about a pty is not holding it.
    expect(ptyHeldBy({ t: 'pty-list' }, greeted)).toBeNull()
    expect(ptyHeldBy({ t: 'pty-kill', id: 'p1' }, greeted)).toBeNull()
  })

  // Review of Task 1: close releases only a greeted socket's marks (`onClientGone` is never called for
  // one that never said hello), so a mark made for a silent socket would never go, and `hostMayAct`,
  // which wants every holder to yield rolling, would keep the Host's rolling quiet on that pty for good.
  it('does not make a never-greeted socket a holder of the pty it attaches (review of Task 1)', () => {
    const h = rig()
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    const held = ptyHeldBy({ t: 'pty-attach', id: 'p1' }, { greeted: false, role: 'app' })
    if (held) h.exits.heldBy(held, 7)
    expect(h.exits.holdersOf('p1')).toEqual([])
    expect(ptyHeldBy({ t: 'pty-spawn', id: 'p2', file: 'cmd.exe', args: [], opts }, { greeted: false, role: 'app' })).toBeNull()
  })

  // Review of Task 12, M8: the app reconnects on a new socket inside the handover's defer.
  it('closes, at handover, a session that died after its app re-attached on a new socket, and leaves the live one', async () => {
    const exited: unknown[] = []
    const h = rig({
      sessionExited: async (e) => { exited.push(e) },
      orphaned: (alive) => ['ses_1', 'ses_2'].filter((s) => !alive(s))
    })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.open('p2', { kind: 'session', id: 'ses_2', restore: {} }); h.exits.heldBy('p2', 7)
    h.exits.appGone(7)
    h.exits.heldBy('p1', 8); h.exits.heldBy('p2', 8)
    h.exit('p1', 4) // held by the new socket: its app handles it; the sweep's overlap is harmless
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: 4 }])
  })

  it('handles a later exit of a session whose app socket has gone', async () => {
    const exited: unknown[] = []
    const h = rig({ sessionExited: async (e) => { exited.push(e) } })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} }); h.exits.heldBy('p1', 7)
    h.exits.appGone(7)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    h.exit('p1', 1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(exited).toEqual([{ sessionId: 'ses_1', exitCode: 1 }])
  })

  // Carried from Tasks 6-8: the deferred callbacks run outside any caller's try/catch, so a throw in
  // them would reach the event loop and take the Host down with every pty it holds.
  it('lets nothing thrown or rejected inside a deferred callback escape, and says so', async () => {
    const h = rig({
      sessionExited: () => { throw new Error('exit broke') },
      orphaned: () => { throw new Error('sweep broke') }
    })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    h.exit('p1', 1)
    h.open('p2', { kind: 'session', id: 'ses_2', restore: {} }); h.exits.heldBy('p2', 7)
    h.exits.appGone(7)
    await expect(vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)).resolves.not.toThrow()
    const rejecting = rig({ sessionExited: async () => { throw new Error('exit rejected') } })
    rejecting.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    rejecting.exit('p1', 1)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(h.logs.join('\n')).toMatch(/exit broke/)
    expect(h.logs.join('\n')).toMatch(/sweep broke/)
    expect(rejecting.logs.join('\n')).toMatch(/exit rejected/)
  })

  // T12-review M5: a pty-attach that arrives after the exit (A3) marked the socket as a holder of a pty
  // that can never exit again, so the mark was never released by an exit and the socket's close ran a
  // sweep that had nothing of its own to hand over.
  it('makes no mark, and so runs no handover, for a socket that only attached a pty that had ended', async () => {
    const orphaned = vi.fn(() => [])
    const h = rig({ orphaned })
    h.open('p1', { kind: 'session', id: 'ses_1', restore: {} })
    h.exit('p1', 0)
    h.exits.heldBy('p1', 7) // the pty-attach that arrived after the exit (A3)
    h.exits.appGone(7)
    await vi.advanceTimersByTimeAsync(EXIT_DEFER_MS)
    expect(orphaned).not.toHaveBeenCalled()
  })
})

describe('holdersOf (S6 R1)', () => {
  it('names the sockets holding a pty, forgets a socket that closes, and forgets them all at the exit', () => {
    const r = rig()
    r.open('p1', { kind: 'session', id: 's1', restore: {} })
    r.exits.heldBy('p1', 3)
    r.exits.heldBy('p1', 5)
    expect(r.exits.holdersOf('p1').sort()).toEqual([3, 5])
    r.exits.appGone(3)
    expect(r.exits.holdersOf('p1')).toEqual([5])
    r.exit('p1', 0)
    expect(r.exits.holdersOf('p1')).toEqual([])
    expect(r.exits.holdersOf('nope')).toEqual([])
  })
})

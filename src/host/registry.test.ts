import { withoutForeign } from '../core/log/foreign'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { describe, it, expect, vi } from 'vitest'
import { LAST_SCREEN_CHARS, LAST_SCREEN_WITHIN_MS, PtyRegistry, SCROLLBACK_CHARS, DEAD_ENTRIES_KEPT, ENDED_SESSIONS_KEPT, ENDED_SESSION_CODES_KEPT, EXITED_RETAIN_MS, EXITED_RINGS_MAX, EXITED_RING_BYTES_MAX, EXITED_TERMINAL_BYTES, SUBMISSIONS_KEPT, type PtyReplay, type RegistryPty } from './registry'
import type { PtyMeta } from '../core/host/protocol'
import { RING_EVENT_COST } from './ptyRing'

const meta = (over: Partial<PtyMeta> = {}): PtyMeta => ({ kind: 'terminal', id: 'trm_1', restore: { projectPath: 'D:/p' }, ...over })

/** A pty that records what it was told and lets the test drive its callbacks. */
function fakePty(pid = 4242): RegistryPty & { sent: string[]; sizes: Array<[number, number]>; killed: boolean; paused: number; emit(d: string): void; exit(code: number): void } {
  let onData: (d: string) => void = () => {}
  let onExit: (e: { exitCode: number }) => void = () => {}
  return {
    pid,
    sent: [],
    sizes: [],
    killed: false,
    paused: 0,
    onData: (cb) => { onData = cb },
    onExit: (cb) => { onExit = cb },
    write(d) { this.sent.push(d) },
    resize(c, r) { this.sizes.push([c, r]) },
    kill() { this.killed = true },
    pause() { this.paused += 1 },
    resume() { this.paused -= 1 },
    emit: (d) => onData(d),
    exit: (code) => onExit({ exitCode: code })
  }
}

const registry = (over: { pty?: RegistryPty; scrollback?: number } = {}): { r: PtyRegistry; logs: string[]; made: RegistryPty[] } => {
  const logs: string[] = []
  const made: RegistryPty[] = []
  const r = new PtyRegistry({
    spawn: () => {
      const p = over.pty ?? fakePty()
      made.push(p)
      return p
    },
    log: (m) => logs.push(m),
    scrollback: over.scrollback
  })
  return { r, logs, made }
}

const opts = { cwd: 'D:/p', cols: 80, rows: 24, env: {} }

describe('PtyRegistry', () => {
  it('opens a session and reports the pid the pty gave it', () => {
    const h = registry()
    expect(h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })).toEqual({ ok: true, pid: 4242 })
    expect(h.r.liveCount()).toBe(1)
  })

  // Real check: two server shells kept `astera host stop` on the server refusing with "2 sessions are still running" while
  // `sessions list` there showed none. A server shell ends with its Host (server terminal design 1.3); it does not hold it
  it('counts what holds the Host: every live pty but a server shell', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    h.r.open({ id: 'shell-1', file: 'bash', args: ['-l'], opts, meta: { kind: 'shell', id: 'sh_1', restore: { owner: 'c1', projectId: 'p1', title: 'repo' } } })
    expect(h.r.liveCount()).toBe(2)
    expect(h.r.holdingCount()).toBe(1)
  })

  // Real check (server runs): a server run kept `astera host stop` refusing with "1 session is still running" while
  // `sessions list` showed none alive. A server run ends with its Host as a server shell does (server runs design §5.1)
  it('counts a server run no more than a server shell', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    h.r.open({ id: 'run-1', file: 'sh', args: ['-c', 'vite'], opts, meta: { kind: 'server-run', id: 'r1', restore: { projectId: 'p1', by: 'c1', launchId: 'L1' } } })
    expect(h.r.liveCount()).toBe(2)
    expect(h.r.holdingCount()).toBe(1)
  })

  it('refuses a second open on the same id rather than losing the first pty', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    const again = h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(again).toEqual({ ok: false, error: 'a session with id p1 is already open' })
    expect(h.made).toHaveLength(1)
  })

  it('turns a spawn that throws into a refusal', () => {
    const logs: string[] = []
    const r = new PtyRegistry({ spawn: () => { throw new Error('conpty said no') }, log: (m) => logs.push(m) })
    const res = r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(res).toMatchObject({ ok: false })
    expect((res as { error: string }).error).toContain('conpty said no')
    expect(r.liveCount()).toBe(0)
  })

  it('forwards write, resize, kill, pause and resume to the pty', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    h.r.write('p1', 'ls\r')
    h.r.resize('p1', 100, 40)
    h.r.pause('p1')
    h.r.resume('p1')
    h.r.kill('p1')
    expect(p.sent).toEqual(['ls\r'])
    expect(p.sizes).toEqual([[100, 40]])
    expect(p.paused).toBe(0)
    expect(p.killed).toBe(true)
  })

  // `sessions read` renders the scrollback at the size the tab has — spawn says it, resize changes it.
  it('remembers the size a pty was opened at and the last size it was resized to', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(h.r.size('p1')).toEqual({ cols: 80, rows: 24 })
    h.r.resize('p1', 100, 40)
    expect(h.r.size('p1')).toEqual({ cols: 100, rows: 40 })
    expect(h.r.size('nope')).toBe(null)
  })

  // `sessions list` judges a hook event against it (host/sessions.ts): input written after the event
  // is something the event cannot account for. Resizing is not input.
  it('remembers when a pty was last written to, and only for a write that reached it', () => {
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(r.lastWrite('p1')).toBe(null)
    r.write('p1', 'x')
    expect(r.lastWrite('p1')).toBe(1000)
    clock = 2000
    r.resize('p1', 100, 40)
    expect(r.lastWrite('p1')).toBe(1000)
    r.write('p1', '\r')
    expect(r.lastWrite('p1')).toBe(2000)
    r.write('nope', 'x')
    expect(r.lastWrite('nope')).toBe(null)
  })

  // `sessions send` waits for the TUI to have drawn the text and gone quiet before its Enter (sessionDriver.ts)
  it('remembers when a pty last printed anything', () => {
    let clock = 1000
    const pty = fakePty()
    const r = new PtyRegistry({ spawn: () => pty, log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(r.lastOutput('p1')).toBe(null)
    pty.emit('hello')
    expect(r.lastOutput('p1')).toBe(1000)
    clock = 2500
    r.write('p1', 'x')
    expect(r.lastOutput('p1')).toBe(1000)
    pty.emit('x')
    expect(r.lastOutput('p1')).toBe(2500)
    expect(r.lastOutput('nope')).toBe(null)
  })

  // The app's xterm writes its own reports into the pty — a focus change, the answer to a query the
  // agent's TUI sent. They reach the pty (the TUI asked for them), but nobody typed them.
  it('a write of only terminal reports reaches the pty but is not input; a keystroke is', () => {
    const esc = String.fromCharCode(27)
    let clock = 1000
    const p = fakePty()
    const r = new PtyRegistry({ spawn: () => p, log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.write('p1', `${esc}[O`)
    r.write('p1', `${esc}[?12;40R`)
    expect(p.sent).toEqual([`${esc}[O`, `${esc}[?12;40R`])
    expect(r.lastWrite('p1')).toBe(null)
    r.write('p1', `${esc}[A`)
    expect(r.lastWrite('p1')).toBe(1000)
    clock = 2000
    r.write('p1', esc)
    expect(r.lastWrite('p1')).toBe(2000)
    clock = 3000
    r.write('p1', `${esc}[I`)
    expect(r.lastWrite('p1')).toBe(2000)
  })

  // 2026-10-02: a finished Run's sessions end once nobody has typed into them for a while
  // (dispatchLoop.ts, FINISHED_RUN_GRACE_MS). The Host's own writes (a nudge, a spawn's or a roll's
  // prompt) are input to the pty but not a person's, so only a write marked `person` moves this.
  it('only a write marked as a person’s moves lastPersonWrite, and terminal reports never do', () => {
    const esc = String.fromCharCode(27)
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.write('p1', 'nudge\r')
    expect(r.lastWrite('p1')).toBe(1000)
    expect(r.lastPersonWrite('p1')).toBe(null)
    clock = 2000
    r.write('p1', 'x', { person: true })
    expect(r.lastPersonWrite('p1')).toBe(2000)
    clock = 3000
    r.write('p1', `${esc}[I`, { person: true })
    r.write('p1', 'prompt\r')
    expect(r.lastPersonWrite('p1')).toBe(2000)
    expect(r.lastPersonWrite('nope')).toBe(null)
  })

  // Observe deferred fix round 1, Important 1: a prompt in a transcript does not say who typed it, so the pty keeps who
  // sent each of its last submissions (a write with an Enter in it): a person's keys, or the Host's own typing
  it('tells who sent the latest submission in a span, a person or the Host, and keeps only the last few', () => {
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.write('p1', 'Your Run has 1 unread message(s).')
    clock = 1100
    r.write('p1', '\r')
    clock = 2000
    r.write('p1', 'a', { person: true })
    clock = 2100
    r.write('p1', '\r', { person: true })
    expect(r.submittedBetween('p1', 0, 1500)).toBe('host')
    expect(r.submittedBetween('p1', 1100, 1500)).toBeNull()
    expect(r.submittedBetween('p1', 1500, 2050)).toBeNull()
    expect(r.submittedBetween('p1', 0, 3000)).toBe('person')
    expect(r.submittedBetween('nope', 0, 3000)).toBeNull()
    for (let i = 0; i < SUBMISSIONS_KEPT; i++) {
      clock = 5000 + i
      r.write('p1', '\r')
    }
    expect(r.submittedBetween('p1', 0, 3000)).toBeNull()
  })

  // Fix round 4: a roll's new session takes its first prompt as the Host's carry-on unless a person typed before it, so
  // the pty is asked whether a person submitted anything in a span, apart from who submitted the latest. Its spawn notes
  // nothing: the carry-on may be recorded minutes after it
  it('tells whether a person submitted anything in a span, and notes nothing at a roll’s spawn', () => {
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'codex', args: ['resume', 'th', 'Continue where you left off'], opts, meta: meta({ kind: 'session', id: 's2', restore: { rolledFrom: 's1' } }) })
    expect(r.submittedBetween('p1', 0, 2000)).toBeNull()
    clock = 1500
    r.write('p1', 'hi\r', { person: true })
    clock = 1800
    r.write('p1', 'nudge\r')
    expect(r.submittedBetween('p1', 0, 2000)).toBe('host')
    expect(r.personSubmittedBetween('p1', 0, 2000)).toBe(true)
    expect(r.personSubmittedBetween('p1', 1500, 2000)).toBe(false)
    expect(r.personSubmittedBetween('nope', 0, 2000)).toBe(false)
  })

  it('tells what a person last typed after a moment, not what the Host did', () => {
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'copilot', args: [], opts, meta: meta({ kind: 'session', id: 's1' }) })
    expect(r.personTypedAfter('p1', 0)).toBeNull()
    r.write('p1', '2', { person: true })
    clock = 1500
    r.write('p1', 'x')
    expect(r.personTypedAfter('p1', 999)).toBe('2')
    expect(r.personTypedAfter('p1', 1000)).toBeNull()
    expect(r.personTypedAfter('nope', 0)).toBeNull()
  })

  // Fix round 2, Important a: an app's own delivery (a schedule, a roll's prompt) still holds a finished Run's sessions
  // open as before, but its Enter is not a person's prompt
  it('counts an app’s own delivery toward lastPersonWrite, but not as a person’s submission', () => {
    let clock = 1000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.write('p1', 'status\r', { person: true, delivery: true })
    expect(r.lastPersonWrite('p1')).toBe(1000)
    expect(r.submittedBetween('p1', 0, 2000)).toBe('host')
    clock = 1500
    r.write('p1', 'hi\r', { person: true })
    expect(r.submittedBetween('p1', 0, 2000)).toBe('person')
  })

  // A message for a session that has gone is ordinary, not exceptional: the app may have sent it
  // before it learned the pty exited.
  it('ignores every command for an id it does not have', () => {
    const h = registry()
    expect(() => {
      h.r.write('nope', 'x')
      h.r.resize('nope', 1, 1)
      h.r.pause('nope')
      h.r.resume('nope')
      h.r.kill('nope')
    }).not.toThrow()
    expect(h.r.buffer('nope')).toBe('')
  })

  // The brief's requirement is that an exited session stops accepting commands, which is a different
  // branch from an id that was never here — and the one a careless simplification of `live` would
  // quietly drop.
  it('refuses commands for a session it still lists but that has exited', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.exit(0)
    p.sent.length = 0
    p.sizes.length = 0
    h.r.write('p1', 'too late')
    h.r.resize('p1', 10, 10)
    h.r.pause('p1')
    h.r.resume('p1')
    expect([p.sent, p.sizes, p.paused]).toEqual([[], [], 0])
    expect(h.r.list()).toHaveLength(1)
  })

  // The note is written at spawn and the app learns things about a session afterwards — its new
  // title, the rollout file a codex session turned out to write to. Merged, never replaced: each
  // caller knows one key and must not erase the ones the others wrote.
  it('merges a note into what it remembers, leaving the keys the patch does not name alone', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'sess_1', restore: { accountId: 'acc_1', title: 'old' } }) })
    h.r.note('p1', { title: 'new' })
    h.r.note('p1', { rolloutPath: 'D:/r/one.jsonl' })
    expect(h.r.list()[0].meta).toEqual({
      kind: 'session',
      id: 'sess_1',
      restore: { accountId: 'acc_1', title: 'new', rolloutPath: 'D:/r/one.jsonl' }
    })
  })

  // The note the app already holds must not change under it: `list` hands out the meta object itself.
  it('does not rewrite a note it has already handed out', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ restore: { title: 'old' } }) })
    const before = h.r.list()[0].meta
    h.r.note('p1', { title: 'new' })
    expect(before?.restore).toEqual({ title: 'old' })
  })

  it('ignores a note for an id it does not have', () => {
    const h = registry()
    expect(() => h.r.note('nope', { title: 'new' })).not.toThrow()
    expect(h.r.list()).toEqual([])
  })

  // Same rule as every other message that names a pty. Nothing reads a dead entry's note either:
  // reattachSessions skips an entry that is not alive before it ever looks at one.
  it('ignores a note for a session it still lists but that has exited', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ restore: { title: 'old' } }) })
    p.exit(0)
    h.r.note('p1', { title: 'new' })
    expect(h.r.list()[0].meta?.restore).toEqual({ title: 'old' })
  })

  // Only the three managers spawn, and all three pass a note — but a patch cannot invent the kind and
  // the id a note needs, so with nothing to merge into there is nothing to do.
  it('ignores a note for a pty opened without one', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts })
    h.r.note('p1', { title: 'new' })
    expect(h.r.list()[0].meta).toBeNull()
  })

  // The ring replaced the tail (remote runtime design §3.7): it keeps whole events, each costing its text plus
  // RING_EVENT_COST, and drops the oldest once over the bound.
  it('keeps the newest output and drops the oldest once the buffer is full', () => {
    const p = fakePty()
    const h = registry({ pty: p, scrollback: 2 * (7 + RING_EVENT_COST) - 1 })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('abcdefg')
    p.emit('hijklmn')
    expect(h.r.buffer('p1')).toBe('hijklmn')
    const q = fakePty()
    const roomy = registry({ pty: q, scrollback: 2 * (7 + RING_EVENT_COST) })
    roomy.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    q.emit('abcdefg')
    q.emit('hijklmn')
    expect(roomy.r.buffer('p1')).toBe('abcdefghijklmn')
  })

  it('keeps a single chunk larger than the whole buffer whole: output nobody has seen is not cut', () => {
    const p = fakePty()
    const h = registry({ pty: p, scrollback: 5 })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('0123456789')
    expect(h.r.buffer('p1')).toBe('0123456789')
  })

  // The Host outlives the app, and a Run finishing every minute would otherwise leave a quarter of a
  // million characters behind each time. Nothing reads a dead session's scrollback: an app that was
  // attached already has the output, and one that was not is forbidden to attach to a dead entry.
  it('lets go of the scrollback when a session ends, but still lists it as gone', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('a lot of output')
    expect(h.r.buffer('p1')).not.toBe('')
    p.exit(0)
    expect(h.r.buffer('p1')).toBe('')
    expect(h.r.list()).toEqual([{ id: 'p1', pid: p.pid, meta: meta(), alive: false }])
  })

  // ConPTY can deliver output after the exit. An ended entry is kept (a session for good), so output
  // that landed in its buffer then would be kept for the rest of the Host's life, with no reader.
  it('keeps no output that arrives after the exit, and still hands it to the listeners', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    const heard: string[] = []
    h.r.onData((_, d) => heard.push(d))
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    p.emit('before')
    p.exit(0)
    p.emit('after')
    expect(h.r.buffer('p1')).toBe('')
    expect(heard).toEqual(['before', 'after'])
  })

  // Measured on win32: node-pty's ConPTY kill runs a helper process to enumerate the console's
  // processes, and that helper fails with "AttachConsole failed" under ELECTRON_RUN_AS_NODE. The throw
  // reaches here. Before this guard it ended the loop, so the Host kept the rest of its sessions alive
  // and never reached the exit that follows killAll.
  it('kills the rest when one session refuses to die', () => {
    const bad = fakePty(1)
    bad.kill = () => {
      throw new Error('AttachConsole failed')
    }
    const good = fakePty(2)
    const queue = [bad, good]
    const logs: string[] = []
    const r = new PtyRegistry({ spawn: () => queue.shift() as RegistryPty, log: (m) => logs.push(m) })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.open({ id: 'p2', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(() => r.killAll()).not.toThrow()
    expect(good.killed).toBe(true)
    expect(logs.some((m) => m.includes('p1') && m.includes('AttachConsole'))).toBe(true)
  })

  it('a scrollback of zero keeps only the newest event, rather than turning the cap off', () => {
    const p = fakePty()
    const h = registry({ pty: p, scrollback: 0 })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('01234')
    p.emit('56789')
    expect(h.r.buffer('p1')).toBe('56789')
  })

  it('reports data and exit to its subscriber, with the id', () => {
    const p = fakePty(77)
    const h = registry({ pty: p })
    const data: Array<[string, string]> = []
    const exits: Array<[string, number]> = []
    h.r.onData((id, d) => data.push([id, d]))
    h.r.onExit((id, code) => exits.push([id, code]))
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('hello')
    p.exit(3)
    expect(data).toEqual([['p1', 'hello']])
    expect(exits).toEqual([['p1', 3]])
  })

  // The entry outlives the process, so the app can tell a session that ended while it was away from one
  // that was never here. What it does not outlive is the scrollback — see the release test below.
  it('keeps an exited session listed, not alive, and out of the live count', () => {
    const p = fakePty(77)
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ id: 'trm_9' }) })
    p.emit('goodbye')
    p.exit(0)
    expect(h.r.liveCount()).toBe(0)
    expect(h.r.list()).toEqual([{ id: 'p1', pid: 77, meta: meta({ id: 'trm_9' }), alive: false }])
  })

  it('killAll ends every live pty', () => {
    const a = fakePty(1)
    const b = fakePty(2)
    const made = [a, b]
    let i = 0
    const r = new PtyRegistry({ spawn: () => made[i++], log: () => {} })
    r.open({ id: 'p1', file: 'x', args: [], opts, meta: meta() })
    r.open({ id: 'p2', file: 'x', args: [], opts, meta: meta() })
    r.killAll()
    expect([a.killed, b.killed]).toEqual([true, true])
  })

  // Measured on win32 (2026-10-01): node-pty 1.1.0's ConPTY kill calls ClosePseudoConsole on the same
  // handle every time it is called, and a second call on a pty still alive ended the Host with
  // STATUS_HEAP_CORRUPTION (0xC0000374), no log line, and every session it held with it. `runs stop`
  // reached it: its stop marks the slot pending, and the driving loop resent the stop 12 ms later.
  it('sends a live pty one kill, however often it is asked, and logs the repeats', () => {
    const p = fakePty()
    let kills = 0
    p.kill = () => { kills += 1 }
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    h.r.kill('p1')
    h.r.kill('p1')
    h.r.killAll()
    expect(kills).toBe(1)
    expect(h.logs.some((m) => m.includes('p1') && m.includes('already'))).toBe(true)
  })

  // A repeat means the one kill has not ended it. The process tree is ended instead (taskkill /T /F on
  // win32), which never touches the ConPTY handle; once, and never another pty kill.
  it('a repeat kill on a live pty ends its process tree once, and never sends the pty kill again', async () => {
    const p = fakePty(4321)
    let kills = 0
    p.kill = () => { kills += 1 }
    const trees: number[] = []
    const logs: string[] = []
    const r = new PtyRegistry({ spawn: () => p, log: (m) => logs.push(m), killTree: async (pid) => { trees.push(pid) } })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.kill('p1')
    expect(trees).toEqual([])
    r.kill('p1')
    r.kill('p1')
    await Promise.resolve()
    expect(kills).toBe(1)
    expect(trees).toEqual([4321])
    expect(logs.some((m) => m.includes('p1') && m.includes('4321') && m.includes('process tree'))).toBe(true)
  })

  it('a tree kill that fails is logged, not thrown', async () => {
    const p = fakePty(4321)
    const logs: string[] = []
    const r = new PtyRegistry({ spawn: () => p, log: (m) => logs.push(m), killTree: async () => { throw new Error('access denied') } })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.kill('p1')
    expect(() => r.kill('p1')).not.toThrow()
    await new Promise((res) => setTimeout(res, 0))
    expect(logs.some((m) => m.includes('p1') && m.includes('access denied'))).toBe(true)
  })

  it('a repeat kill on a pty that has exited does nothing', () => {
    const p = fakePty(4321)
    const trees: number[] = []
    const r = new PtyRegistry({ spawn: () => p, log: () => {}, killTree: async (pid) => { trees.push(pid) } })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    r.kill('p1')
    p.exit(1)
    r.kill('p1')
    expect(trees).toEqual([])
  })

  it('killAll kills a fresh pty exactly once and leaves one already sent its kill alone', () => {
    const a = fakePty(1)
    const b = fakePty(2)
    const kills = { a: 0, b: 0 }
    a.kill = () => { kills.a += 1 }
    b.kill = () => { kills.b += 1 }
    const trees: number[] = []
    const made = [a, b]
    let i = 0
    const r = new PtyRegistry({ spawn: () => made[i++], log: () => {}, killTree: async (pid) => { trees.push(pid) } })
    r.open({ id: 'p1', file: 'x', args: [], opts, meta: meta() })
    r.open({ id: 'p2', file: 'x', args: [], opts, meta: meta() })
    r.kill('p1')
    r.killAll()
    expect(kills).toEqual({ a: 1, b: 1 })
    expect(trees).toEqual([])
  })

  it('a kill that threw is not sent again either', () => {
    const p = fakePty()
    let kills = 0
    p.kill = () => {
      kills += 1
      throw new Error('AttachConsole failed')
    }
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(() => h.r.kill('p1')).toThrow('AttachConsole failed')
    h.r.kill('p1')
    expect(kills).toBe(1)
  })

  it('the default scrollback is the one the design fixed', () => {
    expect(SCROLLBACK_CHARS).toBe(256_000)
  })

  // node-pty's two argument forms are not interchangeable on win32 (the string form is a verbatim
  // command line that skips argv quoting; see core/run/shell.ts's shellSpawn) — so the registry must
  // pass whichever one it was given straight to spawn rather than converting between them.
  it('passes a string args — node-pty\'s verbatim command line form — to spawn unchanged', () => {
    let received: string[] | string | undefined
    const r = new PtyRegistry({
      spawn: (file, args) => {
        received = args
        return fakePty()
      },
      log: () => {}
    })
    r.open({ id: 'p1', file: 'cmd.exe', args: '/s /c "npm run build"', opts, meta: meta() })
    expect(received).toBe('/s /c "npm run build"')
  })
})

// A worker that died a second after it started left nothing but a timestamp and an exit code the pty
// layer could not even supply, because the buffer is cleared on the next line and the Host is the
// only place it existed. The last screen is the difference between "it ended" and knowing why.
describe('the last screen of a session that ended badly', () => {
  it('logs the tail, stripped of escapes and on one line', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit("\u001b[31m'codex' is not recognized\u001b[0m\nas a command\n")
    p.exit(1)
    const line = logs.find((l) => l.includes('last screen'))
    expect(line).toBeDefined()
    expect(line).toContain("'codex' is not recognized")
    expect(line).not.toContain('\u001b')
    expect(line).not.toContain('\n')
  })

  // A session someone closed is the ordinary end of a session, and its screen is theirs, not the log's.
  it('says nothing for a clean exit', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('all done\n')
    p.exit(0)
    expect(logs.some((l) => l.includes('last screen'))).toBe(false)
  })

  // Security audit SEC-8: terminal output is never logged (§4.7), and a session's screen can hold what the person typed
  // or printed. The line exists for a session that fails as it starts; a session that ran a while and then ended badly
  // logs its code only, and what is logged passes through redactSecrets.
  it('logs no screen for a session that ran past its start before it ended badly', () => {
    const p = fakePty()
    let t = 1_000_000
    const logs: string[] = []
    const r = new PtyRegistry({ spawn: () => p, log: (m) => logs.push(m), now: () => t })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('my private work\n')
    t += LAST_SCREEN_WITHIN_MS + 1
    p.exit(1)
    expect(logs.some((l) => l.includes('last screen'))).toBe(false)
    expect(logs.join('\n')).not.toContain('my private work')
  })
  // Server terminal design 1.1: a shell's screen is what the person typed and saw on the server, so even one that ends
  // badly at once logs its exit only.
  it('a shell that ends badly at once logs its exit, never its screen', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'bash', args: ['-l'], opts, meta: { kind: 'shell', id: 'sh_1', restore: { owner: 'c1', projectId: 'p1', title: 'repo' } } })
    p.emit('secret-typed\n')
    p.exit(1)
    expect(logs.some((l) => l.includes('last screen'))).toBe(false)
    expect(logs.join('\n')).not.toContain('secret-typed')
  })
  // SEC-8 again: a server run's screen is its program's output, read in its own console, and the Host log never holds it
  it('a server run that ends badly at once logs its exit, never its screen', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'run-1', file: 'sh', args: ['-c', 'npm test'], opts, meta: { kind: 'server-run', id: 'r1', restore: { projectId: 'p1', by: 'c1', launchId: 'L1' } } })
    p.emit('printed-by-the-program\n')
    p.exit(3)
    expect(logs.some((l) => l.includes('last screen'))).toBe(false)
    expect(logs.join('\n')).not.toContain('printed-by-the-program')
  })
  // The page a person reads about logs (docs/remote-runtime.md, Security) states these two bounds in numbers
  it('is described in the docs with the bounds this file has', () => {
    const doc = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../docs/remote-runtime.md'), 'utf8')
    expect(doc).toContain(`within ${LAST_SCREEN_WITHIN_MS / 1000} seconds of its start, the last ${LAST_SCREEN_CHARS} characters of its screen`)
  })
  it('passes the screen it logs through redactSecrets', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit(`token=${'a'.repeat(43)}\n`)
    p.exit(1)
    expect(logs.find((l) => l.includes('last screen'))).toContain('[redacted]')
  })
  // Final review M-8: the screen was cut to its last characters before it was redacted, so a cut that fell inside the
  // word "token" left the secret after it whole.
  it('redacts before it cuts the screen to its tail', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    const secret = 'S'.repeat(43)
    p.emit(`token=${secret} ${'x'.repeat(400 - 44)}`)
    p.exit(1)
    const line = logs.find((l) => l.includes('last screen')) ?? ''
    expect(line).not.toContain(secret)
  })
  // Remote logs and diagnosis, final review C1: a diagnostic file says that it leaves a terminal's words out
  it('marks the screen as the words of somebody else, which a diagnostic file leaves out', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('> const bonus = salary * 0.35\n')
    p.exit(1)
    const shown = withoutForeign(logs.map((l) => `2026-12-26T05:03:21.000Z ${l}`)).join('\n')
    expect(shown).toContain('last screen')
    expect(shown).not.toContain('bonus')
  })
  it('says so when the session ended badly with nothing on screen', () => {
    const p = fakePty()
    const { r, logs } = registry({ pty: p })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.exit(1)
    expect(logs.some((l) => l.includes('last screen: (nothing)'))).toBe(true)
  })

  // F4: the Host's spawner subscribes beside attachPtyHost, and the second subscriber must not
  // silently disconnect the first.
  it('tells every subscriber, not only the last one', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    const a: string[] = []; const b: string[] = []
    h.r.onData((_id, d) => a.push(d)); h.r.onData((_id, d) => b.push(d))
    const ea: number[] = []; const eb: number[] = []
    h.r.onExit((_id, c) => ea.push(c)); h.r.onExit((_id, c) => eb.push(c))
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    p.emit('x'); p.exit(2)
    expect([a, b, ea, eb]).toEqual([['x'], ['x'], [2], [2]])
  })
  it('finds a live session pty by the app id in its note', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    expect(h.r.sessionPty('ses_1')).toBe('p1')
    expect(h.r.sessionPty('ses_2')).toBeNull()
    expect(h.r.metaOf('p1')?.id).toBe('ses_1')
    p.exit(7)
    expect(h.r.sessionPty('ses_1')).toBeNull()
    expect(h.r.sessionExitCode('ses_1')).toEqual({ code: 7 })
  })
  it('does not answer a session lookup with a pty of another kind', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'terminal', id: 'ses_1' }) })
    expect(h.r.sessionPty('ses_1')).toBeNull()
  })
  // S5b Task 7: an agent terminal session (host/agentTerminals.ts) is a session too, in a pty of its own kind: what is
  // asked of a session by its id (a send, whether its caller is held) reaches it as it reaches a Claude terminal's
  it("finds an agent terminal session's live pty by its session id, the one opened last once it was resumed", () => {
    const made = [fakePty(1), fakePty(2)]
    let i = 0
    const r = new PtyRegistry({ spawn: () => made[i++], log: () => {} })
    const note = meta({ kind: 'agent', id: 'agt_0123456789ab', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/p', title: null } })
    r.open({ id: 'p1', file: 'agy', args: [], opts, meta: note })
    expect(r.sessionPty('agt_0123456789ab')).toBe('p1')
    made[0].exit(0)
    expect(r.sessionPty('agt_0123456789ab')).toBeNull()
    r.open({ id: 'p2', file: 'agy', args: [], opts, meta: note })
    expect(r.sessionPty('agt_0123456789ab')).toBe('p2')
  })
  it('sessionExitCode answers for an ended agent terminal', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'agy', args: [], opts, meta: meta({ kind: 'agent', id: 'agt_0123456789ab', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/p', title: null } }) })
    expect(h.r.sessionExitCode('agt_0123456789ab')).toBeNull()
    p.exit(5)
    expect(h.r.sessionExitCode('agt_0123456789ab')).toEqual({ code: 5 })
  })
  it('aliveSessionIds counts a live session and a live agent terminal, and nothing else', () => {
    const ptys = [fakePty(1), fakePty(2), fakePty(3), fakePty(4)]
    let i = 0
    const r = new PtyRegistry({ spawn: () => ptys[i++], log: () => {} })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    r.open({ id: 'p2', file: 'agy', args: [], opts, meta: meta({ kind: 'agent', id: 'agt_0123456789ab', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/p', title: null } }) })
    r.open({ id: 'p3', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'terminal', id: 'trm_1' }) })
    r.open({ id: 'p4', file: 'agy', args: [], opts, meta: meta({ kind: 'agent', id: 'agt_ba9876543210', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/p', title: null } }) })
    ptys[3].exit(0)
    expect([...r.aliveSessionIds()].sort()).toEqual(['agt_0123456789ab', 'ses_1'])
  })
  it('has no exit code for a session that is alive or was never here', () => {
    const h = registry()
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    expect(h.r.sessionExitCode('ses_1')).toBeNull()
    expect(h.r.sessionExitCode('nope')).toBeNull()
  })

  // I1: a listener that throws must not starve the ones after it, and must not escape into node-pty's
  // own event handler, where nothing catches it and the Host would exit with every pty it holds.
  it('keeps calling the other listeners when one throws, and lets nothing escape', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.onData(() => { throw new Error('tap broke') })
    h.r.onExit(() => { throw new Error('exit tap broke') })
    const data: string[] = []; const exits: number[] = []
    h.r.onData((_id, d) => data.push(d))
    h.r.onExit((_id, c) => exits.push(c))
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta() })
    expect(() => { p.emit('x'); p.emit('y'); p.exit(2) }).not.toThrow()
    expect([data, exits]).toEqual([['x', 'y'], [2]])
    // Once per listener per kind: a tap that throws on every chunk must not flood the log.
    const dataLogs = h.logs.filter((l) => l.includes('tap broke') && !l.includes('exit tap'))
    const exitLogs = h.logs.filter((l) => l.includes('exit tap broke'))
    expect(dataLogs).toHaveLength(1)
    expect(exitLogs).toHaveLength(1)
    expect(dataLogs[0]).toContain('p1')
  })

  // I3: during a roll that keeps the session id the old pty can still be alive (a slow ConPTY kill)
  // when the new one opens. A command for the session belongs to the new one.
  it('answers a session lookup with the last-opened live pty', () => {
    const made = [fakePty(1), fakePty(2)]
    let i = 0
    const r = new PtyRegistry({ spawn: () => made[i++], log: () => {} })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    r.open({ id: 'p2', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    expect(r.sessionPty('ses_1')).toBe('p2')
    made[1].exit(0)
    expect(r.sessionPty('ses_1')).toBe('p1')
  })
  // Task D: whose codex holds a rollout is asked about the session's live pty process, the one sessionPty names.
  it("answers a session's process id with its last-opened live pty's", () => {
    const made = [fakePty(101), fakePty(102)]
    let i = 0
    const r = new PtyRegistry({ spawn: () => made[i++], log: () => {} })
    r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    r.open({ id: 'p2', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    expect(r.sessionPid('ses_1')).toBe(102)
    made[1].exit(0)
    expect(r.sessionPid('ses_1')).toBe(101)
    made[0].exit(0)
    expect(r.sessionPid('ses_1')).toBeNull()
    expect(r.sessionPid('nope')).toBeNull()
  })
  // M1: node-pty can deliver an exit with no code (the `exited undefined` lines). That session has
  // ended, and the answer must say so: the Host's handover closes an ended session and skips one it
  // never held (R3), so "ended with no code" cannot read like "never here".
  it('answers an ended session with no code as ended, not as never here', () => {
    const p = fakePty()
    const h = registry({ pty: p })
    h.r.open({ id: 'p1', file: 'cmd.exe', args: [], opts, meta: meta({ kind: 'session', id: 'ses_1', restore: {} }) })
    p.exit(undefined as unknown as number)
    expect(h.r.sessionExitCode('ses_1')).toEqual({ code: null })
    expect(h.r.sessionExitCode('nope')).toBeNull()
  })
})

// Host S3 R8 and the M4 carry: the Host judges "is this folder in use" from what its live ptys were
// opened in, and a Host that outlives many builds must not keep every one of them.
describe('what each live pty runs in, and how many ended ones are kept', () => {
  /** A registry whose ptys the test ends by id. */
  const rig = (): { reg: PtyRegistry; exit(id: string, code: number): void } => {
    const ptys = new Map<string, ReturnType<typeof fakePty>>()
    let opening = ''
    const reg = new PtyRegistry({
      spawn: () => {
        const p = fakePty()
        ptys.set(opening, p)
        return p
      },
      log: () => {}
    })
    const open = reg.open.bind(reg)
    reg.open = (a) => {
      opening = a.id
      return open(a)
    }
    return { reg, exit: (id, code) => ptys.get(id)!.exit(code) }
  }

  it('names the folder each live pty was opened in, and forgets it once it ends', () => {
    const { reg, exit } = rig()
    reg.open({ id: 'p1', file: 'x', args: [], opts: { cwd: 'D:/wt/a', cols: 80, rows: 24, env: {} }, meta: { kind: 'run', id: 'r1', restore: { configName: 'dev' } } })
    reg.open({ id: 'p2', file: 'x', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} } })
    expect(reg.liveEntries()).toEqual([
      { id: 'p1', cwd: 'D:/wt/a', meta: { kind: 'run', id: 'r1', restore: { configName: 'dev' } } },
      { id: 'p2', cwd: 'D:/p', meta: null }
    ])
    exit('p1', 0)
    expect(reg.liveEntries().map((e) => e.id)).toEqual(['p2'])
  })

  // M4: a project that runs a build every minute must not grow the Host for the rest of its life.
  it('keeps only the newest ended entries that are not sessions, and every ended session', () => {
    const { reg, exit } = rig()
    const open = (id: string, kind: 'run' | 'session'): void => {
      reg.open({ id, file: 'x', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} }, meta: { kind, id: `m_${id}`, restore: {} } })
    }
    open('s0', 'session')
    exit('s0', 1)
    // Live and older than every ended one: age alone never evicts.
    open('first', 'run')
    for (let i = 0; i < DEAD_ENTRIES_KEPT + 6; i++) {
      open(`r${i}`, 'run')
      exit(`r${i}`, 0)
    }
    open('live', 'run')
    const ids = reg.list().map((e) => e.id)
    expect(ids).toContain('s0')
    expect(ids).toContain('first')
    expect(ids).toContain('live')
    expect(ids.filter((id) => /^r\d+$/.test(id))).toHaveLength(DEAD_ENTRIES_KEPT)
    expect(ids).not.toContain('r0')
    expect(ids).not.toContain('r5')
    expect(ids).toContain('r6')
    expect(reg.sessionExitCode('m_s0')).toEqual({ code: 1 })
    // The pty that just ended is the newest ended one, so a late attach still hears its exit.
    expect(reg.exitCodeOf(`r${DEAD_ENTRIES_KEPT + 5}`)).toEqual({ code: 0 })
  })

  // Performance audit H5: a Host that runs worker sessions for a week must not keep every ended session's entry, which
  // every scan (`list`, `sessionPty`, the spawner's per-second checks) walks. The newest ended sessions keep their
  // entry; older ones keep only how they ended, which `sessionExitCode` still answers by session id.
  it('keeps the newest ended sessions whole and only the exit code of older ones', () => {
    const { reg, exit } = rig()
    const open = (id: string): void => {
      reg.open({ id, file: 'x', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: `m_${id}`, restore: {} } })
    }
    for (let i = 0; i < ENDED_SESSIONS_KEPT + 10; i++) {
      open(`s${i}`)
      exit(`s${i}`, i % 2)
    }
    open('live')
    const ids = reg.list().map((e) => e.id)
    expect(ids.filter((id) => /^s\d+$/.test(id))).toHaveLength(ENDED_SESSIONS_KEPT)
    expect(ids).toContain('live')
    expect(ids).not.toContain('s0')
    expect(reg.sessionExitCode('m_s0')).toEqual({ code: 0 })
    expect(reg.sessionExitCode('m_s1')).toEqual({ code: 1 })
    expect(reg.sessionExitCode(`m_s${ENDED_SESSIONS_KEPT + 9}`)).toEqual({ code: 1 })
    expect(reg.sessionExitCode('m_live')).toBeNull()
    expect(reg.sessionExitCode('m_never')).toBeNull()
    expect(ENDED_SESSION_CODES_KEPT).toBeGreaterThan(ENDED_SESSIONS_KEPT)
    // Final review M2: a session whose entry went was still held here (the spawner's release asks)
    expect(reg.heldSession('m_s0')).toBe(true)
    expect(reg.heldSession('m_live')).toBe(true)
    expect(reg.heldSession('m_never')).toBe(false)
  })

  // Opening order is not ending order: a dev server opened at the Host's start that ends after a day
  // of builds is the newest ended entry, and a late pty-attach for it must still hear its exit.
  it('drops the entry that ended longest ago, not the one opened first', () => {
    const { reg, exit } = rig()
    const open = (id: string): void => {
      reg.open({ id, file: 'x', args: [], opts: { cwd: 'D:/p', cols: 80, rows: 24, env: {} }, meta: { kind: 'run', id: `m_${id}`, restore: {} } })
    }
    open('server')
    for (let i = 0; i < DEAD_ENTRIES_KEPT; i++) {
      open(`r${i}`)
      exit(`r${i}`, 0)
    }
    exit('server', 1)
    expect(reg.exitCodeOf('server')).toEqual({ code: 1 })
    expect(reg.exitCodeOf('r0')).toBeNull()
    expect(reg.list()).toHaveLength(DEAD_ENTRIES_KEPT)
  })

  it('keeps the cap the design fixed', () => {
    expect(DEAD_ENTRIES_KEPT).toBe(64)
  })
})

describe('PtyRegistry.onMeta (Slack in the Host, P7)', () => {
  it('tells a note at open and after each merge, and nothing for a pty with no note', () => {
    const { r } = registry()
    const heard: Array<[string, string, unknown]> = []
    r.onMeta((id, m, why) => heard.push([id, why, m.restore.title]))
    r.open({ id: 'p1', file: 'x', args: [], opts, meta: meta({ kind: 'session', id: 's1', restore: { title: 'a' } }) })
    r.open({ id: 'p2', file: 'x', args: [], opts })
    r.note('p1', { title: 'b' })
    r.note('p2', { title: 'c' })
    expect(heard).toEqual([['p1', 'open', 'a'], ['p1', 'note', 'b']])
  })
  it('isolates a listener that throws, logs it once, and unsubscribes', () => {
    const { r, logs } = registry()
    const heard: string[] = []
    r.onMeta(() => { throw new Error('boom') })
    const off = r.onMeta((id) => heard.push(id))
    r.open({ id: 'p1', file: 'x', args: [], opts, meta: meta() })
    r.note('p1', { x: 1 })
    expect(heard).toEqual(['p1', 'p1'])
    expect(logs.filter((l) => /a meta listener threw/.test(l))).toHaveLength(1)
    off()
    r.note('p1', { x: 2 })
    expect(heard).toEqual(['p1', 'p1'])
  })
})

// Remote runtime design §3.7 (N1, X1-02): every pty keeps a ring of seq'd events and a live terminal, and an exited one
// is still readable for 10 minutes within the exited budget.
describe('PtyRegistry ring, live terminal and replay (Phase 8)', () => {
  const made = (o: { now?: () => number; bootId?: string; exitedBudget?: { rings: number; bytes: number; terminal?: number } } = {}) => {
    const ptys: Array<ReturnType<typeof fakePty>> = []
    const r = new PtyRegistry({
      spawn: () => {
        const p = fakePty()
        ptys.push(p)
        return p
      },
      log: () => {},
      now: o.now,
      bootId: o.bootId ?? 'boot-a',
      ...(o.exitedBudget ? { exitedBudget: o.exitedBudget } : {})
    })
    return { r, ptys, open: (id: string) => (r.open({ id, file: 'sh', args: [], opts }), ptys[ptys.length - 1]) }
  }

  it('output, resize and exit are ring events in order, and onEvent hears each', () => {
    const { r, open } = made()
    const heard: string[] = []
    r.onEvent((id, e) => heard.push(`${id}:${e.seq}:${e.kind}`))
    const p = open('a')
    p.emit('hi')
    r.resize('a', 100, 30)
    p.exit(0)
    expect(heard).toEqual(['a:1:data', 'a:2:resize', 'a:3:exit'])
  })

  // Enforce (enforce design §5): the Host says in the tab why it stops a session, and an app attaching later sees it
  it('says Astera’s own line in a pty’s output, replayed like the pty’s, and nothing once it ended', async () => {
    // Final review M5: kill keeps its own doc comment
    expect(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'registry.ts'), 'utf8')).toMatch(/\*\/\n  kill\(id: string\): void \{/)
    const { r, open } = made()
    const data: string[] = []
    const events: string[] = []
    r.onData((id, d) => data.push(`${id}:${d}`))
    r.onEvent((id, e) => events.push(`${id}:${e.seq}:${e.kind}`))
    const p = open('a')
    p.emit('hi')
    r.say('a', '\r\n[Astera] stopped\r\n')
    expect(data).toEqual(['a:hi', 'a:\r\n[Astera] stopped\r\n'])
    expect(events).toEqual(['a:1:data', 'a:2:data'])
    expect(r.buffer('a')).toBe('hi\r\n[Astera] stopped\r\n')
    const replay = await r.replayFrom('a', { fromSeq: 1, bootId: 'boot-a' })
    expect(replay).not.toBe('behind')
    p.exit(0)
    r.say('a', 'late')
    r.say('nope', 'x')
    expect(data).toHaveLength(2)
  })

  it('buffer keeps its meaning: the output while alive, empty once ended', () => {
    const { r, open } = made()
    const p = open('a')
    p.emit('hello ')
    p.emit('world')
    expect(r.buffer('a')).toBe('hello world')
    p.exit(0)
    expect(r.buffer('a')).toBe('')
  })

  it('a held fromSeq on the same boot replays the events and no gap', async () => {
    const { r, open } = made()
    const p = open('a')
    p.emit('one')
    p.emit('two')
    const got = (await r.replayFrom('a', { fromSeq: 2, bootId: 'boot-a' })) as PtyReplay | null
    expect(got?.gap).toBeNull()
    expect(got?.checkpoint).toBeNull()
    expect(got?.events.map((e) => e.seq)).toEqual([2])
  })

  it('no fromSeq, an evicted one, or another boot gives a gap, a checkpoint and the events after its watermark', async () => {
    const { r, open } = made()
    const p = open('a')
    p.emit('one')
    p.emit('two')
    for (const ask of [{}, { fromSeq: 1, bootId: 'boot-b' }, { fromSeq: 99, bootId: 'boot-a' }]) {
      const got = (await r.replayFrom('a', ask)) as PtyReplay | null
      expect(got?.gap).not.toBeNull()
      expect(got?.checkpoint?.watermark).toBe(2)
      expect(got?.events).toEqual([])
    }
  })

  it('output after the exit is still a ring event', () => {
    const { r, open } = made()
    const heard: string[] = []
    r.onEvent((_id, e) => heard.push(e.kind))
    const p = open('a')
    p.exit(1)
    p.emit('late')
    expect(heard).toEqual(['exit', 'data'])
  })

  it('an exited pty answers for 10 minutes, then is cleared', async () => {
    let t = 0
    const { r, open } = made({ now: () => t })
    const p = open('a')
    p.emit('bye')
    p.exit(0)
    t = EXITED_RETAIN_MS - 1
    r.sweepExited()
    expect(await r.replayFrom('a', {})).not.toBeNull()
    expect((await r.readScreen('a', 10))?.screen).toEqual(['bye'])
    t = EXITED_RETAIN_MS + 1
    r.sweepExited()
    expect(await r.replayFrom('a', {})).toBeNull()
    expect(await r.readScreen('a', 10)).toBeNull()
  })

  it('more exited rings than the budget allows clears the oldest first', async () => {
    let t = 0
    // Terminals counted at nothing here, so the count decides (the bytes are the next test's).
    const { r, open } = made({ now: () => t, exitedBudget: { rings: EXITED_RINGS_MAX, bytes: EXITED_RING_BYTES_MAX, terminal: 0 } })
    for (let i = 0; i <= EXITED_RINGS_MAX; i++) {
      t = i
      const p = open(`p${i}`)
      p.emit('x')
      p.exit(0)
    }
    expect(await r.replayFrom('p0', {})).toBeNull()
    expect(await r.replayFrom('p1', {})).not.toBeNull()
  })

  it('exited rings over the byte budget clear the oldest first', async () => {
    let t = 0
    // A small byte budget and a large count budget, so the bytes decide (EXITED_RING_BYTES_MAX in production).
    const ptys: Array<ReturnType<typeof fakePty>> = []
    const r = new PtyRegistry({ spawn: () => (ptys.push(fakePty()), ptys[ptys.length - 1]), log: () => {}, now: () => t, exitedBudget: { rings: 1000, bytes: 1_000_000, terminal: 0 } })
    const open = (id: string) => (r.open({ id, file: 'sh', args: [], opts }), ptys[ptys.length - 1])
    expect(EXITED_RING_BYTES_MAX).toBe(64 << 20)
    const big = 'z'.repeat(200_000)
    const n = Math.ceil(1_000_000 / (big.length * 2)) + 1
    for (let i = 0; i < n; i++) {
      t = i
      const p = open(`b${i}`)
      p.emit(big)
      p.exit(0)
    }
    expect(await r.replayFrom('b0', {})).toBeNull()
    expect(await r.replayFrom(`b${n - 1}`, {})).not.toBeNull()
  })
})

// Phase 8 review I2: output faster than the Host parses never ends the Host: the live terminal that lost its place is
// built again from the ring, and replays and reads go on.
describe('PtyRegistry under an output flood', () => {
  it('a flood does not throw out of the pty callback, and the pty still replays and reads', async () => {
    const p = fakePty()
    const r = new PtyRegistry({ spawn: () => p, log: () => {}, bootId: 'b' })
    r.open({ id: 'p1', file: 'sh', args: [], opts })
    const piece = 'x'.repeat(65_536)
    expect(() => {
      for (let i = 0; i < 800; i++) p.emit(piece)
    }).not.toThrow()
    p.emit('end of the flood')
    const replay = (await r.replayFrom('p1', {})) as PtyReplay | null
    expect(replay?.checkpoint).not.toBeNull()
    const screen = await r.readScreen('p1', 10)
    expect(screen?.screen.join('')).toContain('end of the flood')
  }, 120_000)
})

// Phase 8 review I6: an exited pty keeps its live terminal (about 3.2 MiB, O5), so the exited budget counts it, and an
// idle Host clears exited ptys on time without anyone asking.
describe('PtyRegistry exited budget counts terminals, and clears on its own', () => {
  it('a terminal counts EXITED_TERMINAL_BYTES against the exited byte budget', async () => {
    let t = 0
    const ptys: Array<ReturnType<typeof fakePty>> = []
    const r = new PtyRegistry({ spawn: () => (ptys.push(fakePty()), ptys[ptys.length - 1]), log: () => {}, now: () => t })
    // Each exited pty: its terminal's estimate and its ring (the exit event, RING_EVENT_COST units of two bytes).
    const keep = Math.floor(EXITED_RING_BYTES_MAX / (EXITED_TERMINAL_BYTES + RING_EVENT_COST * 2))
    for (let i = 0; i < keep + 4; i++) {
      t = i
      r.open({ id: `p${i}`, file: 'sh', args: [], opts })
      ptys[ptys.length - 1].exit(0)
    }
    expect(r.exitedHeld()).toBe(keep)
    r.stopSweeping()
  })

  it('an idle Host clears an exited pty after EXITED_RETAIN_MS, and keeps no timer once none is held', async () => {
    vi.useFakeTimers()
    try {
      const p = fakePty()
      const r = new PtyRegistry({ spawn: () => p, log: () => {} })
      r.open({ id: 'p1', file: 'sh', args: [], opts })
      expect(vi.getTimerCount()).toBe(0)
      p.exit(0)
      expect(r.exitedHeld()).toBe(1)
      await vi.advanceTimersByTimeAsync(EXITED_RETAIN_MS + 60_000)
      expect(r.exitedHeld()).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

// A pty watched from two computers has one size: the one the side that typed last wants (tmux's `window-size latest`).
// `local` is this machine's apps, `controller:<id>` a paired controller; terminal reports never count as typing.
describe('PtyRegistry size owner', () => {
  const open = () => {
    const pty = fakePty()
    const h = registry({ pty })
    h.r.open({ id: 'p1', file: 'claude', args: [], opts, meta: meta() })
    const sizes: Array<[number, number]> = []
    h.r.onSize((_id, s) => void sizes.push([s.cols, s.rows]))
    return { r: h.r, pty, sizes }
  }

  it('applies every resize of a pty nobody else has resized or typed into, as before', () => {
    const h = open()
    expect(h.r.resizeFor('p1', 'local', 100, 30)).toBe(true)
    expect(h.r.resizeFor('p1', 'local', 120, 40)).toBe(true)
    expect(h.pty.sizes).toEqual([[100, 30], [120, 40]])
    expect(h.sizes).toEqual([[100, 30], [120, 40]])
  })

  it('lets a controller take the size when no local app holds the pty, and refuses it while one does', () => {
    const held = open()
    expect(held.r.resizeFor('p1', 'controller:mac', 90, 20)).toBe(false)
    expect(held.pty.sizes).toEqual([])
    expect(held.r.resizeFor('p1', 'controller:mac', 90, 20, { free: true })).toBe(true)
    expect(held.r.ownerOf('p1')).toBe('controller:mac')
    // The local app's own resize is then kept for later, not applied.
    expect(held.r.resizeFor('p1', 'local', 200, 50)).toBe(false)
    expect(held.pty.sizes).toEqual([[90, 20]])
  })

  it('gives the size to the side that types, with the size it wants, before the keystroke', () => {
    const h = open()
    h.r.resizeFor('p1', 'local', 200, 50)
    h.r.resizeFor('p1', 'controller:mac', 90, 20)
    const order: string[] = []
    h.pty.resize = (c, r) => void order.push(`resize ${c}x${r}`)
    h.pty.write = (d) => void order.push(`write ${d}`)
    h.r.write('p1', 'hi', { person: true, side: 'controller:mac' })
    expect(order).toEqual(['resize 90x20', 'write hi'])
    expect(h.r.ownerOf('p1')).toBe('controller:mac')
    h.r.write('p1', 'yo', { person: true, side: 'local' })
    expect(order).toEqual(['resize 90x20', 'write hi', 'resize 200x50', 'write yo'])
    expect(h.r.ownerOf('p1')).toBe('local')
    expect(h.sizes).toEqual([[200, 50], [90, 20], [200, 50]])
  })

  it('does not move the size for a terminal report, a write with no side, or the owner typing again', () => {
    const h = open()
    h.r.resizeFor('p1', 'local', 200, 50)
    h.r.resizeFor('p1', 'controller:mac', 90, 20)
    h.r.write('p1', '\x1b[I', { person: true, side: 'controller:mac' })
    h.r.write('p1', 'nudge')
    h.r.write('p1', 'x', { person: true, side: 'local' })
    expect(h.r.ownerOf('p1')).toBe('local')
    expect(h.pty.sizes).toEqual([[200, 50]])
  })

  // Final review I7: a side with no window (a CLI's input) has no size to own; taking the size without one left the app
  // that did own it judging its own size the pty's.
  it('a side that has not said what size it wants does not take the size', () => {
    const h = open()
    h.r.write('p1', 'x', { person: true, side: 'controller:mac' })
    expect(h.r.ownerOf('p1')).toBeNull()
    expect(h.pty.sizes).toEqual([])
  })

  // Final review I5: a plain cursor position report (CSI row;col R) is what a terminal answers a CSI 6n with, which
  // Codex asks for; both sides' terminals answer, and the later answer must not take the size.
  it('a plain cursor position report does not take the size', () => {
    const h = open()
    h.r.resizeFor('p1', 'local', 200, 50)
    h.r.resizeFor('p1', 'controller:mac', 90, 20)
    h.r.write('p1', '\x1b[12;40R', { person: true, side: 'controller:mac' })
    expect(h.r.ownerOf('p1')).toBeNull()
  })

  // Final review M5: tmux's `latest` works the size out again when a client leaves. A controller that closed its tab
  // gives the size back, and the local app's size is applied.
  it('a side that leaves gives the size back to the local apps', () => {
    const h = open()
    h.r.resizeFor('p1', 'local', 200, 50)
    h.r.resizeFor('p1', 'controller:mac', 90, 20, { free: true })
    h.r.release('p1', 'controller:mac')
    expect(h.r.ownerOf('p1')).toBeNull()
    expect(h.pty.sizes).toEqual([[200, 50], [90, 20], [200, 50]])
    // Its size is forgotten: typing from it again takes nothing until it says what size it wants.
    h.r.write('p1', 'x', { person: true, side: 'controller:mac' })
    expect(h.r.ownerOf('p1')).toBeNull()
  })

  it('a side that leaves without owning the size changes nothing', () => {
    const h = open()
    h.r.resizeFor('p1', 'local', 200, 50)
    h.r.resizeFor('p1', 'controller:mac', 90, 20)
    h.r.release('p1', 'controller:mac')
    expect(h.pty.sizes).toEqual([[200, 50]])
  })

  it('says whether the local apps own the size', () => {
    const h = open()
    expect(h.r.localOwns('p1')).toBe(true)
    h.r.resizeFor('p1', 'controller:mac', 90, 20, { free: true })
    expect(h.r.localOwns('p1')).toBe(false)
  })
})

describe('PtyRegistry: when an entry was opened', () => {
  it('keeps the clock of its opening, and knows nothing of an id it does not hold', () => {
    let clock = 1_000
    const r = new PtyRegistry({ spawn: () => fakePty(), log: () => {}, now: () => clock })
    r.open({ id: 'a', file: 'sh', args: [], opts })
    clock = 5_000
    r.open({ id: 'b', file: 'sh', args: [], opts })
    expect(r.openedAt('a')).toBe(1_000)
    expect(r.openedAt('b')).toBe(5_000)
    expect(r.openedAt('nope')).toBeNull()
  })
})

import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, utimesSync, mkdirSync, copyFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PtyRegistry, type RegistryPty } from './registry'
import { ProcRegistry, type RegistryProc } from './procRegistry'
import { redactedScreen, registrySessions, sourcesOf } from './sessions'
import { attachCodexTurns } from './codexTurns'
import { rememberSecretValues } from '../core/remote/redact'
import { menuGuard, phoneSendRefusal, type HostSession } from '../core/orchestration/command'
import { ENTER_MAX_WAIT_MS, ENTER_QUIET_MS } from '../core/sessions/sessionDriver'
import type { BlockedReason } from '../core/publicContract'
import { encodeUserTurn } from '../core/chat/claudeProtocol'
import { encodeRequest, turnStartParams } from '../core/chat/codexProtocol'
import type { Account } from '../core/types'

const ESC = String.fromCharCode(27)

/** A pty that records what it was typed and lets the test drive its output and exit. */
function fakePty(): RegistryPty & { sent: string[]; emit(d: string): void; exit(code: number): void } {
  let onData: (d: string) => void = () => {}
  let onExit: (e: { exitCode: number }) => void = () => {}
  return {
    pid: 1,
    sent: [],
    onData: (cb) => { onData = cb },
    onExit: (cb) => { onExit = cb },
    write(d) { this.sent.push(d) },
    resize() {},
    kill() {},
    pause() {},
    resume() {},
    emit: (d) => onData(d),
    exit: (code) => onExit({ exitCode: code })
  }
}

/** A line process whose exit the test can drive. */
function fakeProc(): RegistryProc & { exit(code: number): void } {
  let onExit: (e: { exitCode: number }) => void = () => {}
  return {
    pid: 2,
    onData: () => {},
    onExit: (cb) => { onExit = cb },
    write: () => {},
    kill: () => {},
    exit: (code) => onExit({ exitCode: code })
  }
}

const opts = { cwd: 'D:/p', cols: 80, rows: 24, env: {} }

/** A folder no test writes into: every session in it has no hook event file. */
const NO_HOOK_DIR = path.join(os.tmpdir(), 'astera-sessions-test-no-hook-events')
/** The registry's write clock, so a test can put input before or after an event file's mtime. */
const clock = { now: 0 }

/**
 * The Host's four kinds of process, one each, the way the app spawns them: **the Host's pty id is
 * not the app's id**. `createHostPtyFactory` (main/host/ptyFactory.ts) mints its own UUID for the pty
 * and the app's session id travels in the note — so the id a person has (`ASTERA_SESSION`, a
 * Dispatch's `sessionId`) is `meta.id`, and every lookup here has to go through it.
 */
const harness = (size: { cols: number; rows: number } = { cols: 80, rows: 24 }, hookEventsDir = NO_HOOK_DIR, accounts: Account[] = []) => {
  const made = new Map<string, ReturnType<typeof fakePty>>()
  const procsMade: ReturnType<typeof fakeProc>[] = []
  let next = ''
  const ptys = new PtyRegistry({
    spawn: () => {
      const p = fakePty()
      made.set(next, p)
      return p
    },
    log: () => {},
    now: () => clock.now
  })
  const procs = new ProcRegistry({
    spawn: () => {
      const p = fakeProc()
      procsMade.push(p)
      return p
    },
    log: () => {}
  })
  const open = (ptyId: string, meta: Parameters<PtyRegistry['open']>[0]['meta']) => {
    next = ptyId
    ptys.open({ id: ptyId, file: 'sh', args: [], opts: { ...opts, ...size }, meta })
    return made.get(ptyId)!
  }
  // An agent session (core/sessions/manager.ts), a plain shell tab (main/terminalManager.ts) and a
  // run configuration's process (main/runManager.ts) — all three are ptys.
  const agent = open('pty-a', {
    kind: 'session',
    id: 'ses-1',
    restore: { accountId: 'acc1', cwd: 'D:/repo', title: 'repo' }
  })
  const shell = open('pty-b', { kind: 'terminal', id: 'trm-1', restore: { projectPath: 'D:/repo' } })
  open('pty-c', { kind: 'run', id: 'run-1', restore: { projectPath: 'D:/repo', command: 'npm test' } })
  // A chat session is a line process, in the other registry (core/chat/manager.ts).
  const openChat = (procId: string) =>
    procs.open({
      id: procId,
      file: 'claude',
      args: [],
      opts: { cwd: 'D:/repo', env: {} },
      meta: { kind: 'chat', id: 'chat-1', restore: { accountId: 'acc2', cwd: 'D:/repo', title: '대화' } }
    })
  openChat('proc-a')
  return { ptys, procs, agent, shell, openChat, procsMade, sessions: registrySessions({ ptys, procs, hookEventsDir, accounts: async () => accounts }) }
}

// Performance audit H4: a remote keystroke, resize, stop or facts read names one session; finding it must not build
// every session's row (each reads its hook file).
describe('registrySessions — one by id', () => {
  it('answers the same row the list has, and none for an id it does not hold', async () => {
    const { sessions, agent, procsMade, openChat } = harness()
    for (const id of ['ses-1', 'chat-1']) expect(await sessions.sessionById!(id)).toEqual((await sessions.listSessions()).find((s) => s.id === id))
    expect(await sessions.sessionById!('nobody')).toBeNull()
    agent.exit(0)
    procsMade[0].exit(1)
    openChat('proc-b')
    expect(await sessions.sessionById!('ses-1')).toMatchObject({ alive: false })
    expect(await sessions.sessionById!('chat-1')).toMatchObject({ alive: true, procId: 'proc-b' })
  })
})

describe('registrySessions — list', () => {
  // **Agent sessions only.** A plain shell tab and a run configuration are ptys too, but neither is a
  // session a person or an agent talks to: the tab has no account, and the run is a build.
  it('lists agent sessions and chat sessions by the app’s id, and nothing else', async () => {
    const { sessions } = harness()
    expect(await sessions.listSessions()).toEqual([
      { id: 'ses-1', kind: 'terminal', title: 'repo', accountId: 'acc1', cwd: 'D:/repo', alive: true, state: 'unknown', ptyId: 'pty-a', sources: { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' } },
      { id: 'chat-1', kind: 'chat', title: '대화', accountId: 'acc2', cwd: 'D:/repo', alive: true, state: 'unknown', procId: 'proc-a', sources: { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' } }
    ])
  })

  // Phase 9a (remote runtime N13, X1-06): what a controller needs to show a row: the pty or process behind it, the
  // provider, what it was rolled from, and which facts the Host has a source for.
  it('a row carries its pty or process, its provider, and the sources by provider and kind', async () => {
    const acc = (id: string, provider: 'claude' | 'codex'): Account => ({ id, label: id, configDir: `D:/${id}`, color: '#000', createdAt: 'x', provider })
    const { sessions } = harness(undefined, NO_HOOK_DIR, [acc('acc1', 'claude'), acc('acc2', 'codex')])
    const rows = await sessions.listSessions()
    expect(rows.find((r) => r.id === 'ses-1')).toMatchObject({
      ptyId: 'pty-a',
      provider: 'claude',
      sources: { status: 'hooks', prompt: 'hooks', usage: 'statusline', conversation: 'transcript' }
    })
    expect(rows.find((r) => r.id === 'chat-1')).toMatchObject({
      procId: 'proc-a',
      provider: 'codex',
      sources: { status: 'chat', prompt: 'chat', usage: 'none', conversation: 'chat' }
    })
  })

  it('a Codex terminal is watched through its rollout; a rolled session says what it was rolled from', async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    ptys.open({ id: 'pty-x', file: 'codex', args: [], opts, meta: { kind: 'session', id: 'ses-2', restore: { accountId: 'cx', cwd: 'D:/repo', rolledFrom: 'ses-1' } } })
    const accounts: Account[] = [{ id: 'cx', label: 'cx', configDir: 'D:/cx', color: '#000', createdAt: 'x', provider: 'codex' }]
    const rows = await registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => accounts }).listSessions()
    expect(rows[0]).toMatchObject({ provider: 'codex', rolledFrom: 'ses-1', sources: { status: 'rollout', prompt: 'osc7501', usage: 'rollout', conversation: 'rollout' } })
  })

  // Task 7 fix round 1: a session started from an agent profile says which, by its id (the note's restore)
  it('a session started from an agent profile carries its id; one without carries none', async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    ptys.open({ id: 'pty-p', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-p', restore: { accountId: 'cx', cwd: 'D:/repo', agentProfileId: 'ap_1' } } })
    ptys.open({ id: 'pty-n', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-n', restore: { accountId: 'cx', cwd: 'D:/repo' } } })
    const rows = await registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [] }).listSessions()
    expect(rows.find((r) => r.id === 'ses-p')).toMatchObject({ agentProfileId: 'ap_1' })
    expect(rows.find((r) => r.id === 'ses-n')).not.toHaveProperty('agentProfileId')
  })

  // A session in its CLI's sandbox says so, and what protection that is (SessionInfo.sandboxed and sandboxKind, which the
  // spawn writes into the note): only `true` marks it, and only a kind this build knows is named, as the app reads them
  it('a sandboxed session carries the mark and its kind; one outside the sandbox carries neither', async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    const restore = { accountId: 'cx', cwd: 'D:/repo' }
    ptys.open({ id: 'pty-s', file: 'codex', args: [], opts, meta: { kind: 'session', id: 'ses-s', restore: { ...restore, sandboxed: true, sandboxKind: 'sandbox' } } })
    ptys.open({ id: 'pty-d', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-d', restore: { ...restore, sandboxed: true, sandboxKind: 'deny-only' } } })
    ptys.open({ id: 'pty-u', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-u', restore: { ...restore, sandboxed: true, sandboxKind: 'jail' } } })
    ptys.open({ id: 'pty-n', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-n', restore } })
    ptys.open({ id: 'pty-x', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-x', restore: { ...restore, sandboxed: 'yes', sandboxKind: 'sandbox' } } })
    procs.open({ id: 'proc-s', file: 'codex', args: [], opts: { cwd: 'D:/repo', env: {} }, meta: { kind: 'chat', id: 'chat-s', restore: { ...restore, sandboxed: true, sandboxKind: 'sandbox' } } })
    const rows = await registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [] }).listSessions()
    const row = (id: string) => rows.find((r) => r.id === id)
    expect(row('ses-s')).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
    expect(row('ses-d')).toMatchObject({ sandboxed: true, sandboxKind: 'deny-only' })
    expect(row('chat-s')).toMatchObject({ kind: 'chat', sandboxed: true, sandboxKind: 'sandbox' })
    expect(row('ses-u')).toMatchObject({ sandboxed: true })
    expect(row('ses-u')).not.toHaveProperty('sandboxKind')
    for (const id of ['ses-n', 'ses-x']) {
      expect(row(id), id).not.toHaveProperty('sandboxed')
      expect(row(id), id).not.toHaveProperty('sandboxKind')
    }
  })

  // The entry stays after the exit so `list` can say it ended (registry.ts) — and so does this one.
  it('an ended session stays listed, as not alive', async () => {
    const { sessions, agent } = harness()
    agent.exit(0)
    expect((await sessions.listSessions())[0]).toMatchObject({ id: 'ses-1', alive: false })
  })

  // `ChatManager.respawnWithBypass` spawns again under the same note, so the ended process and its
  // replacement share one session id. One id is one session: the live one answers for it.
  it('a session id held by an ended and a live process is listed once, as the live one', async () => {
    const { sessions, procsMade, openChat } = harness()
    procsMade[0].exit(1)
    openChat('proc-b')
    const chats = (await sessions.listSessions()).filter((s) => s.id === 'chat-1')
    expect(chats).toEqual([
      { id: 'chat-1', kind: 'chat', title: '대화', accountId: 'acc2', cwd: 'D:/repo', alive: true, state: 'unknown', procId: 'proc-b', sources: { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' } }
    ])
  })

  // A note the app wrote is the app's, and nothing forces its keys to be strings.
  it('a note key that is not a string reads as null rather than being passed on', async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    ptys.open({ id: 'p', file: 'sh', args: [], opts, meta: { kind: 'session', id: 's', restore: { title: 7 } } })
    // And a pty opened with no note at all (an older build, a hand-written client) is nobody.
    ptys.open({ id: 'q', file: 'sh', args: [], opts })
    expect(await registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [] }).listSessions()).toEqual([
      { id: 's', kind: 'terminal', title: null, accountId: null, cwd: null, alive: true, state: 'unknown', ptyId: 'p', sources: { status: 'none', prompt: 'none', usage: 'none', conversation: 'none' } }
    ])
  })
})

// S5b Task 4: an Antigravity or OpenCode terminal session is held by the Host's agent terminal manager, which knows its
// agent and where its facts come from; its pty's `agent` note is not a row of the registries'.
describe('registrySessions — agent terminals', () => {
  const agentRow: HostSession = {
    id: 'agt_0123456789ab',
    kind: 'terminal',
    title: null,
    accountId: null,
    cwd: 'D:/repo',
    alive: true,
    state: 'unknown',
    ptyId: 'pty-agt',
    agent: { id: 'google-antigravity', instanceId: 'ext_0000a9a9', name: 'Google Antigravity', adapter: 'pty' },
    sources: sourcesOf('terminal', undefined, { preset: 'antigravity', status: 'osc7501' })
  }

  it("lists the manager's rows after the registries' and finds one by id; its pty's note is not listed twice", async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    ptys.open({ id: 'pty-s', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-s', restore: { cwd: 'D:/repo' } } })
    ptys.open({ id: 'pty-agt', file: 'agy', args: [], opts, meta: { kind: 'agent', id: 'agt_0123456789ab', restore: { agentId: 'ext_0000a9a9', cwd: 'D:/repo', title: null } } })
    const sessions = registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [], agentTerminals: { list: () => [agentRow], turnOf: () => null } })
    expect((await sessions.listSessions()).map((r) => r.id)).toEqual(['ses-s', 'agt_0123456789ab'])
    expect((await sessions.listSessions())[1]).toEqual(agentRow)
    expect(await sessions.sessionById!('agt_0123456789ab')).toEqual(agentRow)
    expect(await sessions.sessionById!('agt_ba9876543210')).toBeNull()
  })

  // S5b Task 5: an agent terminal's turn is its manager's, from OSC 7501 or the status plugin; never a hook file
  it("sessionTurn reads an agent terminal's turn from its manager, with the send's start", async () => {
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    ptys.open({ id: 'pty-s', file: 'claude', args: [], opts, meta: { kind: 'session', id: 'ses-s', restore: { cwd: 'D:/repo' } } })
    const asked: Array<[string, number | undefined]> = []
    const turnOf = (id: string, since?: number) => {
      asked.push([id, since])
      return id === agentRow.id ? { alive: true, state: 'waiting' as const, prompt: 'question' as const } : null
    }
    const sessions = registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [], agentTerminals: { list: () => [agentRow], turnOf } })
    expect(await sessions.sessionTurn(agentRow.id)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    expect(await sessions.sessionTurn(agentRow.id, 1_000)).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    expect(await sessions.sessionTurn('agt_ba9876543210')).toBeNull()
    // A Claude terminal's turn is still its hooks'
    expect(await sessions.sessionTurn('ses-s')).toMatchObject({ alive: true })
    expect(asked).toEqual([
      [agentRow.id, undefined],
      [agentRow.id, 1_000],
      ['agt_ba9876543210', undefined]
    ])
  })

  // S5b Task 7: read and send find an agent terminal's pty by its session id in its `agent` note, as a Claude terminal's
  // in its `session` note: the screen it shows, and text typed into it
  it("reads an agent terminal's screen and types into its pty by its session id, the live pty once it was resumed", async () => {
    const made: ReturnType<typeof fakePty>[] = []
    const ptys = new PtyRegistry({
      spawn: () => {
        const p = fakePty()
        made.push(p)
        return p
      },
      log: () => {}
    })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    const note = { kind: 'agent' as const, id: agentRow.id, restore: { agentId: 'ext_0000a9a9', cwd: 'D:/repo', title: null } }
    ptys.open({ id: 'pty-agt', file: 'agy', args: [], opts, meta: note })
    const sessions = registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [], agentTerminals: { list: () => [agentRow], turnOf: () => null } })
    made[0].emit('agy is ready')
    expect((await sessions.readSession(agentRow.id, 200)).screen).toEqual(['agy is ready'])
    await sessions.sendSession(agentRow.id, 'hello', false)
    expect(made[0].sent).toEqual(['hello'])
    // A resume opens a new pty under the same session id: the live one is read and typed into
    made[0].exit(0)
    ptys.open({ id: 'pty-agt-2', file: 'agy', args: [], opts, meta: note })
    made[1].emit('resumed')
    expect((await sessions.readSession(agentRow.id, 200)).screen).toEqual(['resumed'])
    await sessions.sendSession(agentRow.id, 'again', false)
    expect([made[0].sent, made[1].sent]).toEqual([['hello'], ['again']])
  })

  // Custom agents Task 6: an agent terminal's agent holds its registration's secret values (launchGate.ts remembers each
  // one it hands over), so its screen is read redacted, a value a wrap split over rows too; a Claude terminal's is not
  it("reads an agent terminal's screen with a handed secret value redacted, and a Claude terminal's as it is", async () => {
    const SECRET = 'sk-test-sessions-read-1'
    rememberSecretValues([SECRET])
    const made: ReturnType<typeof fakePty>[] = []
    const ptys = new PtyRegistry({
      spawn: () => {
        const p = fakePty()
        made.push(p)
        return p
      },
      log: () => {}
    })
    const procs = new ProcRegistry({ spawn: fakeProc, log: () => {} })
    const narrow = { ...opts, cols: 20, rows: 6 }
    ptys.open({ id: 'pty-agt', file: 'agy', args: [], opts: narrow, meta: { kind: 'agent', id: agentRow.id, restore: { agentId: 'ext_0000a9a9', cwd: 'D:/repo', title: null } } })
    ptys.open({ id: 'pty-s', file: 'claude', args: [], opts: narrow, meta: { kind: 'session', id: 'ses-s', restore: { cwd: 'D:/repo' } } })
    const sessions = registrySessions({ ptys, procs, hookEventsDir: NO_HOOK_DIR, accounts: async () => [], agentTerminals: { list: () => [agentRow], turnOf: () => null } })
    // Two lines wider than the 20-column tab, the value across each wrap, then a prompt
    made[0].emit(`${SECRET}\r\nkey: ${SECRET}!\r\n>`)
    const read = await sessions.readSession(agentRow.id, 200)
    const rows = [...read.scrollback, ...read.screen]
    expect(rows.join('')).not.toContain(SECRET)
    // Each line laid back over its own rows, which stay as many, with their marks
    expect(rows).toEqual(['[redacted]', '', 'key: [redacted]!', '', '>'])
    expect([...(read.scrollbackWrapped ?? []), ...(read.screenWrapped ?? [])]).toEqual([false, true, false, true, false])
    // A Claude terminal is read as it is: it was handed nothing
    made[1].emit('--token abc')
    expect((await sessions.readSession('ses-s', 200)).screen).toEqual(['--token abc'])
  })

  it('redactedScreen lays a redacted line back over its rows, and without marks that fit redacts each row alone', () => {
    const SECRET = 'sk-test-sessions-read-2'
    rememberSecretValues([SECRET])
    // 'key: sk-test-sessions-read-2 ok' at 12 columns: three rows, the value over all of them
    const line = `key: ${SECRET} ok`
    const rows = [line.slice(0, 12), line.slice(12, 24), line.slice(24)]
    const wrapped = redactedScreen({ cols: 12, rows: 4, scrollback: ['before'], screen: rows, scrollbackWrapped: [false], screenWrapped: [false, true, true] })
    expect(wrapped.scrollback).toEqual(['before'])
    expect(wrapped.screen).toHaveLength(3)
    expect(wrapped.screen.join('')).toBe('key: [redacted] ok')
    // Marks that do not fit the rows: row by row, which catches a value on one row
    const alone = redactedScreen({ cols: 40, rows: 4, scrollback: [], screen: [`a ${SECRET}`, 'b'], screenWrapped: [false] })
    expect(alone.screen).toEqual(['a [redacted]', 'b'])
  })

  it('sourcesOf gives plugin for opencode 1.x and osc7501 for every other agent that opens in a terminal', () => {
    expect(sourcesOf('terminal', undefined, { preset: 'antigravity', status: 'osc7501' })).toEqual({
      status: 'osc7501',
      prompt: 'osc7501',
      usage: 'agent-statusline',
      conversation: 'store'
    })
    expect(sourcesOf('terminal', undefined, { preset: 'opencode', status: 'plugin' })).toEqual({ status: 'plugin', prompt: 'plugin', usage: 'none', conversation: 'store' })
    // An OpenCode session started without the plugin (a user's own OPENCODE_CONFIG_DIR) has no status source
    expect(sourcesOf('terminal', undefined, { preset: 'opencode', status: 'none' })).toEqual({ status: 'none', prompt: 'none', usage: 'none', conversation: 'store' })
    for (const preset of ['copilot', 'grok', 'kimi', 'qwen', 'pi'] as const)
      expect(sourcesOf('terminal', undefined, { preset, status: 'osc7501' }), preset).toEqual({ status: 'osc7501', prompt: 'osc7501', usage: 'none', conversation: 'store' })
    // Nothing says where a plugin's agent keeps what was said
    expect(sourcesOf('terminal', undefined, { preset: 'plugin', status: 'osc7501' })).toEqual({ status: 'osc7501', prompt: 'osc7501', usage: 'none', conversation: 'none' })
    // A preset that opens no terminal has no source at all
    expect(sourcesOf('terminal', undefined, { preset: 'gemini', status: 'osc7501' })).toEqual({ status: 'none', prompt: 'none', usage: 'none', conversation: 'none' })
  })
})

/**
 * **`state`, from the hook event files the capture script appends** (core/sessions/statusline.ts,
 * `hook-events/<sessionId>.jsonl` under the profile, named by the app's session id). The fixtures are
 * the lines the capture writes: one hook payload per line, newline-terminated. The file's mtime is
 * when its last line landed, and the registry's clock is when the pty was last typed into.
 */
describe('registrySessions — state', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const withEvents = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-hook-events-'))
    dirs.push(dir)
    const h = harness(undefined, dir)
    /** Appends one event line, then pins the file's mtime so the test decides what came first. */
    const event = (sessionId: string, payload: unknown, atMs = 1_000_000) => {
      const file = path.join(dir, `${sessionId}.jsonl`)
      appendFileSync(file, JSON.stringify(payload) + '\n')
      utimesSync(file, atMs / 1000, atMs / 1000)
      return file
    }
    const stateOf = async (id: string) => (await h.sessions.listSessions()).find((s) => s.id === id)?.state
    clock.now = 0
    return { ...h, dir, event, stateOf }
  }

  it('flips with the last event: Stop is waiting, a tool call is working, a permission prompt is waiting', async () => {
    const { event, stateOf } = withEvents()
    expect(await stateOf('ses-1')).toBe('unknown')
    event('ses-1', { hook_event_name: 'Stop', session_id: 'native-uuid' })
    expect(await stateOf('ses-1')).toBe('waiting')
    event('ses-1', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1' })
    expect(await stateOf('ses-1')).toBe('working')
    event('ses-1', { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'needs permission' })
    expect(await stateOf('ses-1')).toBe('waiting')
    event('ses-1', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1' })
    expect(await stateOf('ses-1')).toBe('working')
  })

  // No hook announces a new turn, so the file cannot say one started. Typing after the event —
  // the next prompt and its Enter, an answer to the prompt, Esc — leaves the event unable to answer.
  it('input typed after the last event makes it unknown, until the next event', async () => {
    const { event, stateOf, ptys } = withEvents()
    event('ses-1', { hook_event_name: 'Stop' }, 1_000_000)
    clock.now = 1_000_500
    ptys.write('pty-a', 'next prompt\r')
    expect(await stateOf('ses-1')).toBe('unknown')
    event('ses-1', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2' }, 1_001_000)
    expect(await stateOf('ses-1')).toBe('working')
  })

  it('input typed before the last event does not matter', async () => {
    const { event, stateOf, ptys } = withEvents()
    clock.now = 999_000
    ptys.write('pty-a', 'x')
    event('ses-1', { hook_event_name: 'Stop' }, 1_000_000)
    expect(await stateOf('ses-1')).toBe('waiting')
  })

  // `sessions send` types through the same registry, so it counts as input like any other.
  it('a send through the Host counts as input', async () => {
    const { event, stateOf, sessions } = withEvents()
    event('ses-1', { hook_event_name: 'Stop' }, 1_000_000)
    clock.now = 2_000_000
    await sessions.sendSession('ses-1', 'go', false)
    expect(await stateOf('ses-1')).toBe('unknown')
  })

  it('a report of something finished, or a line that is not JSON, says nothing', async () => {
    const { event, dir, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'Stop' })
    event('ses-1', { hook_event_name: 'Notification', notification_type: 'agent_completed' })
    expect(await stateOf('ses-1')).toBe('unknown')
    appendFileSync(path.join(dir, 'ses-1.jsonl'), 'garbage\n')
    expect(await stateOf('ses-1')).toBe('unknown')
  })

  // The capture appends the payload and its newline in one write; a last line without one is an
  // event still arriving, and the line before it is no longer the latest.
  it('a last line still being written is unknown', async () => {
    const { event, dir, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'Stop' })
    appendFileSync(path.join(dir, 'ses-1.jsonl'), '{"hook_event_name":"PreTo')
    expect(await stateOf('ses-1')).toBe('unknown')
  })

  // A Write's PreToolUse carries the whole file in tool_input — one line can be far longer than the
  // first window read from the end.
  it('reads a last line longer than the first window whole', async () => {
    const { event, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'Stop' })
    event('ses-1', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { content: 'x'.repeat(300_000) } })
    expect(await stateOf('ses-1')).toBe('working')
  })

  it('an ended session is unknown, whatever its file says', async () => {
    const { event, stateOf, agent } = withEvents()
    event('ses-1', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1' })
    agent.exit(0)
    expect(await stateOf('ses-1')).toBe('unknown')
  })

  // A chat session has no hooks: its status comes from its protocol, which the app's adapter reads.
  it('a chat session is unknown, even with a file under its id', async () => {
    const { event, stateOf } = withEvents()
    event('chat-1', { hook_event_name: 'Stop' })
    expect(await stateOf('chat-1')).toBe('unknown')
  })

  it('an empty file is unknown', async () => {
    const { dir, stateOf } = withEvents()
    writeFileSync(path.join(dir, 'ses-1.jsonl'), '')
    expect(await stateOf('ses-1')).toBe('unknown')
  })

  // UserPromptSubmit and StopFailure are async hooks, so their captures can land out of order. The
  // capture stamps when it started (`astera_at`), and the event that happened last decides.
  it('an instant API error whose StopFailure landed before its own prompt reads waiting', async () => {
    const { event, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'StopFailure', error: 'server_error', astera_at: 1_000_005 })
    event('ses-1', { hook_event_name: 'UserPromptSubmit', prompt: 'go', astera_at: 1_000_000 })
    expect(await stateOf('ses-1')).toBe('waiting')
  })

  it("a prompt whose UserPromptSubmit landed before the previous turn's StopFailure reads working", async () => {
    const { event, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'UserPromptSubmit', prompt: 'again', astera_at: 1_000_020 })
    event('ses-1', { hook_event_name: 'StopFailure', error: 'rate_limit', astera_at: 1_000_000 })
    expect(await stateOf('ses-1')).toBe('working')
  })

  // A wall clock set back 30 s after a tool call stamps the turn's Stop earlier than the call. That is
  // far past any reordering, so the lines keep the order they landed in and the session is waiting.
  it('a Stop stamped 30 s before the call it follows, after a clock step back, reads waiting', async () => {
    const { event, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', astera_at: 1_000_000 })
    event('ses-1', { hook_event_name: 'Stop', astera_at: 1_000_000 - 29_900 })
    expect(await stateOf('ses-1')).toBe('waiting')
  })

  // An empty-stdin capture leaves a blank line. It must not push aside the pick before it.
  it('a blank line between events does not hide the one that happened last', async () => {
    const { event, dir, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'UserPromptSubmit', prompt: 'again', astera_at: 1_000_020 })
    appendFileSync(path.join(dir, 'ses-1.jsonl'), '\n')
    event('ses-1', { hook_event_name: 'StopFailure', error: 'rate_limit', astera_at: 1_000_000 })
    expect(await stateOf('ses-1')).toBe('working')
  })

  // Lines from a capture that predates the stamp keep today's rule: the last line to land.
  it('lines with no stamp are read in the order they landed', async () => {
    const { event, stateOf } = withEvents()
    event('ses-1', { hook_event_name: 'StopFailure', error: 'server_error' })
    event('ses-1', { hook_event_name: 'UserPromptSubmit', prompt: 'go' })
    expect(await stateOf('ses-1')).toBe('working')
  })
})

/**
 * **The screen, not the stream.** ConPTY paints with cursor positioning and sends only what changed,
 * so the bytes in the scrollback are not lines. They are replayed into a headless terminal at the
 * size the tab has, and what comes back is what the tab shows.
 */
describe('registrySessions — read renders the screen', () => {
  // Remote runtime design §3.7 (Phase 8): an exited pty's live terminal stays readable for 10 minutes, so an ended
  // session reads as its last screen, output after the exit included (it was a blank screen before).
  it('an ended terminal session reads as its last screen within the exited retention', async () => {
    const { sessions, agent } = harness()
    const crlf = String.fromCharCode(13, 10)
    agent.emit('before' + crlf)
    agent.exit(0)
    agent.emit('after' + crlf)
    expect((await sessions.readSession('ses-1', 200)).screen).toEqual(['before', 'after'])
  })

  // Phase 8: the live terminal saw everything, so a header a TUI painted once is still there after more than the old
  // 256,000-character tail of repaints below it.
  it('a header painted before more output than the old tail held is still on the screen', async () => {
    const { sessions, agent } = harness({ cols: 80, rows: 6 })
    const crlf = String.fromCharCode(13, 10)
    const esc = String.fromCharCode(27)
    agent.emit('HEADER' + crlf)
    // Each repaint fits one row, so nothing scrolls; together they are more than the old 256,000-character tail.
    for (let i = 0; i < 4000; i++) agent.emit(`${esc}[3;1H${'x'.repeat(70)}`)
    expect((await sessions.readSession('ses-1', 10)).screen[0]).toBe('HEADER')
  })

  it('a read asks for at most 1,000 rows above the screen (DC-7)', async () => {
    const { sessions, agent } = harness({ cols: 20, rows: 3 })
    agent.emit(Array.from({ length: 1500 }, (_, i) => `r${i}`).join(String.fromCharCode(13, 10)))
    expect((await sessions.readSession('ses-1', 5000)).scrollback).toHaveLength(1000)
  })

  it('a ConPTY-style stream with cursor moves and no newlines renders as its lines', async () => {
    const { sessions, agent } = harness({ cols: 80, rows: 10 })
    agent.emit(
      `${ESC}[?25l${ESC}[2J${ESC}[m${ESC}[HMicrosoft Windows${ESC}]0;cmd.exe${String.fromCharCode(7)}\r\n` +
        `(c) Microsoft Corporation.${ESC}[4;1HD:\\repo>${ESC}[?25hecho hi\r\nhi${ESC}[7;1HD:\\repo>`
    )
    expect(await sessions.readSession('ses-1', 200)).toEqual({
      cols: 80,
      rows: 10,
      screen: ['Microsoft Windows', '(c) Microsoft Corporation.', '', 'D:\\repo>echo hi', 'hi', '', 'D:\\repo>'],
      scrollback: [],
      screenWrapped: [false, false, false, false, false, false, false],
      scrollbackWrapped: []
    })
  })

  // A row the terminal wrapped onto the next (a line wider than the tab) says so, so a reader can
  // join the line again: a secret split over two rows is one secret (MCP P1 fix round 1).
  it('marks each row that continues the one above it, in the screen and in the scrollback', async () => {
    const { sessions, agent } = harness({ cols: 10, rows: 2 })
    agent.emit('abcdefghijklmno\r\nshort\r\n0123456789ABCDEFGHIJxyz')
    const r = await sessions.readSession('ses-1', 200)
    expect([...r.scrollback, ...r.screen]).toEqual(['abcdefghij', 'klmno', 'short', '0123456789', 'ABCDEFGHIJ', 'xyz'])
    expect([...(r.scrollbackWrapped ?? []), ...(r.screenWrapped ?? [])]).toEqual([false, true, false, false, true, true])
    expect(r.screenWrapped).toHaveLength(r.screen.length)
    expect(r.scrollbackWrapped).toHaveLength(r.scrollback.length)
  })

  // A TUI paints wherever it likes and overwrites what it painted.
  it('a TUI that paints by cursor position renders as the screen it painted last', async () => {
    const { sessions, agent } = harness({ cols: 20, rows: 5 })
    agent.emit(`${ESC}[2J${ESC}[1;1Hloading${ESC}[3;5Hmiddle${ESC}[1;1H${ESC}[2KREADY`)
    expect((await sessions.readSession('ses-1', 200)).screen).toEqual(['READY', '', '    middle'])
  })

  it('--lines bounds the scrollback above the screen, oldest first', async () => {
    const { sessions, agent } = harness({ cols: 20, rows: 3 })
    agent.emit(Array.from({ length: 10 }, (_, i) => `l${i}\r\n`).join(''))
    const r = await sessions.readSession('ses-1', 2)
    expect(r.screen).toEqual(['l8', 'l9'])
    expect(r.scrollback).toEqual(['l6', 'l7'])
    expect((await sessions.readSession('ses-1', 200)).scrollback).toEqual(['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'])
  })

  it('a resize changes the width it renders at', async () => {
    const { sessions, agent, ptys } = harness({ cols: 10, rows: 5 })
    agent.emit('abcdefghijklmno')
    expect((await sessions.readSession('ses-1', 200)).screen).toEqual(['abcdefghij', 'klmno'])
    ptys.resize('pty-a', 20, 5)
    // The live terminal reads at the new size, and rows painted before the resize keep their width (remote runtime
    // design §3.7): they are not rebuilt from the text at the new width, as the old tail replay did.
    const wide = await sessions.readSession('ses-1', 200)
    expect(wide).toMatchObject({ cols: 20, rows: 5, screen: ['abcdefghij', 'klmno'] })
    agent.emit(String.fromCharCode(13, 10) + 'pqrstuvwxyzABCDEFGHIJ')
    expect((await sessions.readSession('ses-1', 200)).screen.slice(-2)).toEqual(['pqrstuvwxyzABCDEFGHI', 'J'])
  })

  // A pty id and a shell tab's id are not session ids. An ended session reads as its last screen while its exited
  // retention lasts (Phase 8).
  it('a pty id and a shell tab’s id render nothing; an ended session its last screen', async () => {
    const { sessions, agent } = harness()
    agent.emit('x')
    for (const id of ['pty-a', 'trm-1']) expect((await sessions.readSession(id, 200)).screen).toEqual([])
    agent.exit(0)
    expect((await sessions.readSession('ses-1', 200)).screen).toEqual(['x'])
  })
})

describe('registrySessions — send', () => {
  /** The agent draws what it was sent, on the registry's clock, at the fake timers' now. */
  const draw = (agent: { emit(d: string): void }, d: string): void => {
    clock.now = Date.now()
    agent.emit(d)
  }

  // **ptyDriver's convention** — the text, then Enter once the agent has drawn it and gone quiet (sessionDriver.ts).
  it('types the text, then Enter once the agent has drawn it and been quiet ENTER_QUIET_MS, into the pty behind the id', async () => {
    vi.useFakeTimers()
    try {
      const { sessions, agent, shell } = harness()
      const p = sessions.sendSession('ses-1', 'echo hi', true)
      expect(agent.sent).toEqual(['echo hi'])
      await vi.advanceTimersByTimeAsync(20)
      draw(agent, 'echo hi')
      await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS - 1)
      expect(agent.sent).toEqual(['echo hi'])
      await vi.advanceTimersByTimeAsync(1)
      await p
      expect(agent.sent).toEqual(['echo hi', '\r'])
      expect(shell.sent).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  // Found on the dev app: Codex swallowed an Enter 150 ms after a long text (its paste detection, openai/codex#56982)
  // and left the message in its input. Enter waits while the agent is still drawing what it was sent
  it('holds Enter while the agent is still drawing a long text', async () => {
    vi.useFakeTimers()
    try {
      const { sessions, agent } = harness()
      const p = sessions.sendSession('ses-1', 'a long instruction '.repeat(20), true)
      for (const at of [100, 250, 400]) {
        await vi.advanceTimersByTimeAsync(at - (at === 100 ? 0 : at === 250 ? 100 : 250))
        draw(agent, 'part')
      }
      expect(agent.sent).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS)
      await p
      expect(agent.sent).toHaveLength(2)
      expect(agent.sent[1]).toBe('\r')
    } finally {
      vi.useRealTimers()
    }
  })

  // Observe deferred fix round 2, Minor b: a person's `sessions send` is written as a person's, its Enter a person's
  // prompt; an agent's or the Host's is the Host's own
  it('writes a person’s send marked as a person’s, and any other as the Host’s own', async () => {
    vi.useFakeTimers()
    try {
      const { sessions, ptys, agent } = harness()
      const sent = sessions.sendSession('ses-1', 'go', true, { person: true })
      draw(agent, 'go')
      await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS)
      await sent
      expect(ptys.submittedBetween('pty-a', -Infinity, Infinity)).toBe('person')
      expect(ptys.lastPersonWrite('pty-a')).not.toBeNull()
      await vi.advanceTimersByTimeAsync(1000)
      const other = sessions.sendSession('ses-1', 'go', true)
      draw(agent, 'go')
      await vi.advanceTimersByTimeAsync(ENTER_QUIET_MS)
      await other
      expect(ptys.submittedBetween('pty-a', -Infinity, Infinity)).toBe('host')
    } finally {
      vi.useRealTimers()
    }
  })

  it('without Enter types the text only, and waits for nothing', async () => {
    const { sessions, agent } = harness()
    await sessions.sendSession('ses-1', 'draft', false)
    expect(agent.sent).toEqual(['draft'])
  })

  // Two callers inside one 150ms window would otherwise give the pty `a`, `b`, `\r`, `\r`: one
  // message "ab" and an empty Enter.
  it('two sends to one session do not interleave — the second waits for the first’s Enter', async () => {
    vi.useFakeTimers()
    try {
      const { sessions, agent } = harness()
      const a = sessions.sendSession('ses-1', 'a', true)
      const b = sessions.sendSession('ses-1', 'b', true)
      // An agent that draws nothing: each Enter goes at the longest wait
      await vi.advanceTimersByTimeAsync(ENTER_MAX_WAIT_MS * 2)
      await Promise.all([a, b])
      expect(agent.sent).toEqual(['a', '\r', 'b', '\r'])
    } finally {
      vi.useRealTimers()
    }
  })

  // A phone's message (Mobile M1 design §9): looked at once more in the session's own queue, right before the first byte
  it('asks its guard after the send before it, and types nothing when it refuses', async () => {
    vi.useFakeTimers()
    try {
      const { sessions, agent } = harness()
      const seen: string[][] = []
      const refused = { status: 409, body: { error: 'not now' } }
      const a = sessions.sendSession('ses-1', 'a', true)
      const b = sessions.sendSession('ses-1', 'b', true, undefined, async () => (seen.push([...agent.sent]), refused))
      const c = sessions.sendSession('ses-1', 'c', false, undefined, async () => null)
      await vi.advanceTimersByTimeAsync(ENTER_MAX_WAIT_MS * 2)
      expect(await Promise.all([a, b, c])).toEqual([null, refused, null])
      expect(seen).toEqual([['a', '\r']])
      expect(agent.sent).toEqual(['a', '\r', 'c'])
    } finally {
      vi.useRealTimers()
    }
  })

  // One send that throws must not wedge every later send to that session.
  it('a failed send does not hold up the next one', async () => {
    const { sessions, agent } = harness()
    const write = agent.write
    agent.write = () => {
      throw new Error('gone')
    }
    await expect(sessions.sendSession('ses-1', 'a', false)).rejects.toThrow('gone')
    agent.write = write
    await sessions.sendSession('ses-1', 'b', false)
    expect(agent.sent).toEqual(['b'])
  })

  it('a pty id, or the id of a shell tab, reaches no pty', async () => {
    const { sessions, agent, shell } = harness()
    await sessions.sendSession('pty-a', 'no', false)
    await sessions.sendSession('trm-1', 'no', false)
    expect(agent.sent).toEqual([])
    expect(shell.sent).toEqual([])
  })
})

/**
 * **A chat session: the conversation from the file the agent CLI writes, and a turn in the app's own
 * bytes** (CLI phase D4). The line process is the one the app spawned (core/chat/manager.ts), and its
 * note carries what the Host needs: the provider, the account, the thread and, for Codex, the rollout.
 */
describe('registrySessions — chat', () => {
  const FIXTURES = path.join(__dirname, '..', 'core', 'history', 'fixtures')
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  /** One chat line process with the note the app writes, over a fabricated account whose configDir
   *  is a temp folder. `written` is every line the process was handed, newline included. */
  const chatHarness = (restore: Record<string, unknown>) => {
    const cfg = mkdtempSync(path.join(os.tmpdir(), 'astera-chat-cfg-'))
    dirs.push(cfg)
    const written: string[] = []
    let exit: (code: number) => void = () => {}
    const ptys = new PtyRegistry({ spawn: fakePty, log: () => {} })
    const procs = new ProcRegistry({
      spawn: () => ({
        pid: 3,
        onData: () => {},
        onExit: (cb) => {
          exit = (code) => cb({ exitCode: code })
        },
        write: (d) => {
          written.push(d)
        },
        kill: () => {}
      }),
      log: () => {}
    })
    procs.open({
      id: 'proc-x',
      file: 'claude',
      args: [],
      opts: { cwd: 'D:/repo', env: {} },
      meta: { kind: 'chat', id: 'chat-9', restore: { accountId: 'acc-c', cwd: 'D:/repo', title: '대화', ...restore } }
    })
    const account: Account = { id: 'acc-c', label: 'c', configDir: cfg, color: '#fff', createdAt: '2026-09-23T00:00:00.000Z' }
    let n = 0
    const sessions = registrySessions({
      ptys,
      procs,
      hookEventsDir: NO_HOOK_DIR,
      accounts: async () => [account],
      mintId: () => `id-${++n}`
    })
    return { sessions, written, cfg, procs, exit: () => exit(0) }
  }
  /** The transcript where the Claude rule looks for it: <configDir>/projects/<slug>/<threadId>.jsonl. */
  const plantTranscript = (cfg: string, threadId: string) => {
    mkdirSync(path.join(cfg, 'projects', 'D--repo'), { recursive: true })
    copyFileSync(path.join(FIXTURES, 'conversation-turn.jsonl'), path.join(cfg, 'projects', 'D--repo', `${threadId}.jsonl`))
  }

  it('reads a Claude session from its transcript under the account’s configDir, by the thread in the note', async () => {
    const { sessions, cfg } = chatHarness({ provider: 'claude', threadId: 'th-claude' })
    plantTranscript(cfg, 'th-claude')
    const turns = await sessions.readChat('chat-9', 20)
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user'])
    expect(turns[2]).toEqual({ role: 'user', text: '일반으로 바꾸자', tools: [] })
    expect((await sessions.readChat('chat-9', 2)).map((t) => t.role)).toEqual(['assistant', 'user'])
  })

  // The file is the agent's and outlives the process; the note stays on the ended entry.
  it('an ended chat session still reads from its file', async () => {
    const { sessions, cfg, exit } = chatHarness({ provider: 'claude', threadId: 'th-claude' })
    plantTranscript(cfg, 'th-claude')
    exit()
    expect(await sessions.readChat('chat-9', 20)).toHaveLength(3)
  })

  it('reads a Codex session from the rollout path in its note', async () => {
    const { sessions } = chatHarness({ provider: 'codex', threadId: 'th-codex', rolloutPath: path.join(FIXTURES, 'codex-rollout.jsonl') })
    const turns = await sessions.readChat('chat-9', 20)
    expect(turns.map((t) => t.text)).toEqual([
      '빌드가 왜 깨지는지 봐줘',
      '먼저 빌드 로그를 보겠습니다.\n\n타입이 안 맞습니다. 고치겠습니다.\n\n고쳤습니다. 빌드가 지나갑니다.',
      '고마워'
    ])
  })

  // A brand-new session has no file yet (Claude writes it with the first turn; Codex may not have
  // named its rollout), and an unknown account has no folder to look in. None of them is an error.
  it('no transcript yet, no thread, no rollout path or no such account is an empty conversation', async () => {
    expect(await chatHarness({ provider: 'claude', threadId: 'th-none' }).sessions.readChat('chat-9', 20)).toEqual([])
    expect(await chatHarness({ provider: 'claude' }).sessions.readChat('chat-9', 20)).toEqual([])
    expect(await chatHarness({ provider: 'codex', threadId: 't' }).sessions.readChat('chat-9', 20)).toEqual([])
    const other = chatHarness({ provider: 'claude', threadId: 'th-claude', accountId: 'acc-gone' })
    plantTranscript(other.cfg, 'th-claude')
    expect(await other.sessions.readChat('chat-9', 20)).toEqual([])
  })

  it('an id that is not a chat session reads as empty', async () => {
    const { sessions } = chatHarness({ provider: 'claude', threadId: 'th' })
    expect(await sessions.readChat('proc-x', 20)).toEqual([])
  })

  // The app's own encoder, and the registry adds the newline the app's proc-write gets from the Host.
  it('sends a Claude turn as exactly encodeUserTurn’s line', async () => {
    const { sessions, written } = chatHarness({ provider: 'claude', threadId: 'th' })
    await sessions.sendChat('chat-9', '다음으로 가자')
    expect(written).toEqual([encodeUserTurn('다음으로 가자') + '\n'])
  })

  // Observe deferred fix round 2, Minor b: a person's send is written as a person's line, any other as the Host's own
  it('writes a person’s turn marked as a person’s line, and any other as the Host’s own', async () => {
    for (const provider of ['claude', 'codex'] as const) {
      const person = chatHarness({ provider, threadId: 'th' })
      await person.sessions.sendChat('chat-9', 'go', undefined, { person: true })
      expect(person.procs.submittedBetween('proc-x', -Infinity, Infinity), provider).toBe('person')
      const host = chatHarness({ provider, threadId: 'th' })
      await host.sessions.sendChat('chat-9', 'go')
      expect(host.procs.submittedBetween('proc-x', -Infinity, Infinity), provider).toBe('host')
    }
  })

  // turn/start on the thread in the note, with an id of the Host's own that the app's adapter never
  // mints; the adapter's replay tolerates a response to an id it did not send.
  it('sends a Codex turn as turn/start on the note’s thread', async () => {
    const { sessions, written } = chatHarness({ provider: 'codex', threadId: 'th-codex', rolloutPath: null })
    await sessions.sendChat('chat-9', 'go on')
    expect(written).toEqual([
      encodeRequest(
        'id-1',
        'turn/start',
        turnStartParams({ threadId: 'th-codex', text: 'go on', model: null, effort: null, planMode: false, planEffort: null, threadModel: null, threadEffort: null })
      ) + '\n'
    ])
    expect(JSON.parse(written[0])).toEqual({ id: 'id-1', method: 'turn/start', params: { threadId: 'th-codex', input: [{ type: 'text', text: 'go on' }] } })
  })

  it('refuses a Codex turn with no thread yet, an ended session, and a provider it does not know, writing nothing', async () => {
    const noThread = chatHarness({ provider: 'codex' })
    await expect(noThread.sessions.sendChat('chat-9', 'x')).rejects.toThrow(/no Codex thread yet/)
    expect(noThread.written).toEqual([])
    const ended = chatHarness({ provider: 'claude', threadId: 'th' })
    ended.exit()
    await expect(ended.sessions.sendChat('chat-9', 'x')).rejects.toThrow(/has ended/)
    const odd = chatHarness({ provider: 'gemini' })
    await expect(odd.sessions.sendChat('chat-9', 'x')).rejects.toThrow(/provider/)
    expect(odd.written).toEqual([])
  })

  // The receipt mark goes on only when bytes are about to go out: a refusal before the write must
  // leave nothing that says the send took effect (orchDeps passes onEffect here).
  it('calls beforeWrite right before it writes, and never when it refuses', async () => {
    const ok = chatHarness({ provider: 'claude', threadId: 'th' })
    const seen: string[] = []
    await ok.sessions.sendChat('chat-9', 'go', () => seen.push(`mark at ${ok.written.length}`))
    expect(seen).toEqual(['mark at 0'])
    expect(ok.written).toHaveLength(1)
    const noThread = chatHarness({ provider: 'codex' })
    let marked = 0
    await expect(noThread.sessions.sendChat('chat-9', 'x', () => marked++)).rejects.toThrow(/no Codex thread yet/)
    expect(marked).toBe(0)
  })

  // What orchDeps runs both routes of a chat send through: one at a time per session, in call order,
  // and a failure does not hold up the next.
  it('serial runs one at a time per session, in order, past a failure', async () => {
    const { sessions } = chatHarness({ provider: 'claude', threadId: 'th' })
    const order: string[] = []
    let release: () => void = () => {}
    const first = sessions.serial(
      'chat-9',
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            order.push('a')
            resolve()
          }
        })
    )
    const second = sessions.serial('chat-9', async () => {
      order.push('b')
      throw new Error('no')
    })
    const third = sessions.serial('chat-9', async () => {
      order.push('c')
      return 3
    })
    await sessions.serial('chat-other', async () => {
      order.push('x')
    })
    expect(order).toEqual(['x'])
    release()
    await first
    await expect(second).rejects.toThrow('no')
    expect(await third).toBe(3)
    expect(order).toEqual(['x', 'a', 'b', 'c'])
  })
})

// The emulator is loaded when a read needs it, not when the Host starts. A checkout that pulled the
// dependency without `npm install` then fails one command instead of refusing to start the Host that
// every terminal in the app runs on.
describe('the @xterm/headless load', () => {
  it('is not a top-level import of the Host', async () => {
    const { readFileSync } = await import('node:fs')
    // The live terminal (liveTerminal.ts) loads the packages now, lazily, as sessions.ts's render did.
    const src = readFileSync(new URL('./liveTerminal.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/^import\s+(?!type\b)[^\n]*from\s+'@xterm\/(headless|addon-serialize)'/m)
    expect(src).toContain("import('@xterm/headless')")
    expect(src).toContain("import('@xterm/addon-serialize')")
  })
})

// `sessions send --wait` (CLI spec §15): the turn of one terminal session, read off the same hook file
// `state` reads, with the prompt a `waiting` is, and the stamp that says the event came after the send.
describe('registrySessions — sessionTurn', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const withEvents = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-hook-turn-'))
    dirs.push(dir)
    const h = harness(undefined, dir)
    const event = (payload: unknown, atMs = 1_000_000) => {
      const file = path.join(dir, 'ses-1.jsonl')
      appendFileSync(file, JSON.stringify(payload) + '\n')
      utimesSync(file, atMs / 1000, atMs / 1000)
    }
    clock.now = 0
    return { ...h, event }
  }

  it('a turn that ended is waiting with no prompt; a permission prompt says so', async () => {
    const h = withEvents()
    h.event({ hook_event_name: 'Stop' })
    expect(await h.sessions.sessionTurn('ses-1')).toEqual({ alive: true, state: 'waiting', prompt: null })
    h.event({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, 1_000_100)
    expect(await h.sessions.sessionTurn('ses-1')).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    h.event({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' }, 1_000_200)
    expect(await h.sessions.sessionTurn('ses-1')).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
  })

  // R3 re-check: Claude Code sends its permission notification a few seconds after AskUserQuestion goes up, and the
  // question is still what the person is asked
  it('the permission notification a question that is up sends is still the question', async () => {
    const h = withEvents()
    h.event({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'tu1' }, 1_000_000)
    h.event({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }, 1_006_000)
    expect(await h.sessions.sessionTurn('ses-1')).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    // Answered, the next permission prompt is a permission
    h.event({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'tu1' }, 1_010_000)
    h.event({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tu2' }, 1_011_000)
    h.event({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, 1_017_000)
    expect(await h.sessions.sessionTurn('ses-1')).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
  })

  // A phone's message (Mobile M1 design §9): the text takes its time to be drawn, and what opens meanwhile would take its Enter
  describe('the look before Enter', () => {
    const send = async (meanwhile: (h: ReturnType<typeof withEvents>) => void) => {
      const h = withEvents()
      h.event({ hook_event_name: 'Stop' }, Date.now() - 60_000)
      clock.now = Date.now()
      const looks: unknown[] = []
      const refused = { status: 409, body: { error: 'left' } }
      const sent = h.sessions.sendSession('ses-1', 'go on', true, { person: true }, async (typed) => {
        looks.push(typed)
        return typed === undefined || (typed?.state === 'waiting' && typed.prompt === null) ? null : refused
      })
      await vi.waitFor(() => expect(h.agent.sent).toEqual(['go on']))
      meanwhile(h)
      clock.now = Date.now()
      h.agent.emit('go on')
      return { answer: await sent, looks, sent: h.agent.sent, refused }
    }
    it('leaves its own typing out: a session that still waits gets the Enter', async () => {
      const r = await send(() => {})
      expect(r).toMatchObject({ answer: null, looks: [undefined, { alive: true, state: 'waiting', prompt: null }], sent: ['go on', '\r'] })
    })
    it.each([
      [{ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, { state: 'waiting', prompt: 'permission' }],
      [{ hook_event_name: 'PreToolUse', tool_name: 'Bash' }, { state: 'working', prompt: null }]
    ])('sees %j, and no Enter follows the text', async (event, turn) => {
      const r = await send((h) => h.event(event, Date.now()))
      expect(r.looks[1]).toMatchObject(turn)
      expect(r.answer).toEqual(r.refused)
      expect(r.sent).toEqual(['go on'])
    })
  })

  it('input after the event leaves it unknown, as state does', async () => {
    const h = withEvents()
    h.event({ hook_event_name: 'Stop' }, 1_000_000)
    clock.now = 1_000_500
    h.ptys.write('pty-a', 'go\r')
    expect(await h.sessions.sessionTurn('ses-1')).toMatchObject({ state: 'unknown' })
  })

  it('an event stamped before the send says nothing about this turn, however late it landed', async () => {
    const h = withEvents()
    // A Stop of the turn before, stamped at 999_000, lands after the send's input.
    h.event({ hook_event_name: 'Stop', astera_at: 999_000 }, 1_000_900)
    expect(await h.sessions.sessionTurn('ses-1', 1_000_000)).toMatchObject({ state: 'unknown' })
    h.event({ hook_event_name: 'Stop', astera_at: 1_000_950 }, 1_000_960)
    expect(await h.sessions.sessionTurn('ses-1', 1_000_000)).toMatchObject({ state: 'waiting', prompt: null })
  })

  it('an ended session, and one this Host does not hold', async () => {
    const h = withEvents()
    h.agent.exit(0)
    expect(await h.sessions.sessionTurn('ses-1')).toMatchObject({ alive: false })
    expect(await h.sessions.sessionTurn('ses-nope')).toBeNull()
  })
})

// Mobile M3b design §4.1: what a Codex terminal does, from its own records and its rollout (core/sessions/codexTurn.ts)
describe('a Codex terminal', () => {
  const START = Date.parse('2026-12-30T07:41:40.000Z')
  const osc = (body: string): string => `${ESC}]7501;state=${body}${ESC}\\`
  const event = (at: number, type: string): string => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type, turn_id: 't1' } })}\n`
  const at = (o: { block?: BlockedReason } = {}) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'astera-codex-session-'))
    const rollout = path.join(dir, 'rollout.jsonl')
    clock.now = START
    const { procs } = harness()
    const pty = fakePty()
    const registry = new PtyRegistry({ spawn: () => pty, log: () => {}, now: () => clock.now })
    const codexTurns = attachCodexTurns({ registry, blockOf: (id) => (id === 'ses-x' ? (o.block ?? null) : null), now: () => clock.now })
    registry.open({ id: 'pty-x', file: 'codex', args: [], opts, meta: { kind: 'session', id: 'ses-x', restore: { accountId: 'cx', cwd: 'D:/repo', rolloutPath: rollout } } })
    const accounts: Account[] = [{ id: 'cx', label: 'cx', configDir: 'D:/cx', color: '#000', createdAt: 'x', provider: 'codex' }]
    let reads = 0
    const sessions = registrySessions({ ptys: registry, procs, hookEventsDir: dir, accounts: async () => (reads++, accounts), codexTurns })
    const state = async (): Promise<string | undefined> => (await sessions.listSessions()).find((s) => s.id === 'ses-x')?.state
    return { dir, rollout, pty, registry, sessions, state, reads: () => reads, done: () => rmSync(dir, { recursive: true, force: true }) }
  }

  it('works, asks and waits, in the list and by its id', async () => {
    const h = at()
    try {
      expect(await h.state()).toBe('unknown')
      h.pty.emit(osc('working:app=codex'))
      expect(await h.state()).toBe('working')
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: true, state: 'working', prompt: null })
      h.pty.emit(osc('blocked:app=codex:kind=permission'))
      expect(await h.state()).toBe('waiting')
      expect((await h.sessions.sessionById!('ses-x'))?.state).toBe('waiting')
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
      appendFileSync(h.rollout, event(START, 'task_started') + event(START + 5_000, 'task_complete'))
      h.pty.emit(osc('done:app=codex'))
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: true, state: 'waiting', prompt: null })
      // Typed into since
      clock.now = START + 6_000
      h.registry.write('pty-x', 'half', { person: true })
      expect(await h.state()).toBe('unknown')
      h.pty.exit(0)
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: false, state: 'unknown', prompt: null })
    } finally {
      h.done()
    }
  })

  it('opened again after its turn was cut, it does not read as at work', async () => {
    const h = at()
    try {
      writeFileSync(h.rollout, event(START - 60_000, 'task_started'))
      expect(await h.state()).toBe('unknown')
      appendFileSync(h.rollout, event(START + 1_000, 'task_started'))
      expect(await h.state()).toBe('working')
    } finally {
      h.done()
    }
  })

  it('its hook file says what is asked, and nothing of its state', async () => {
    const h = at()
    try {
      writeFileSync(path.join(h.dir, 'ses-x.jsonl'), `${JSON.stringify({ hook_event_name: 'Stop' })}\n`)
      expect(await h.state()).toBe('unknown')
    } finally {
      h.done()
    }
  })

  it('says what it asks a permission for, by the line its hook wrote since it went on', async () => {
    const h = at()
    const hook = (stamp: number, command: string): void =>
      appendFileSync(path.join(h.dir, 'ses-x.jsonl'), `${JSON.stringify({ astera_at: stamp, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } })}\n`)
    try {
      hook(START - 1_000, 'an earlier one')
      h.pty.emit(osc('working:app=codex'))
      expect(await h.sessions.askingOf('ses-x')).toBeNull()
      hook(START + 1_000.5, 'npm run migrate')
      h.pty.emit(osc('blocked:app=codex:kind=permission'))
      expect(await h.sessions.askingOf('ses-x')).toEqual({ tool: 'Bash', command: 'npm run migrate' })
      expect(await h.sessions.askingOf('another')).toBeNull()
      h.pty.exit(0)
      expect(await h.sessions.askingOf('ses-x')).toBeNull()
    } finally {
      h.done()
    }
  })

  it('a turn that ended before a send began is not the end of what was sent', async () => {
    const h = at()
    try {
      writeFileSync(h.rollout, event(START, 'task_started') + event(START + 5_000, 'task_complete'))
      expect((await h.sessions.sessionTurn('ses-x', START + 4_000))?.state).toBe('waiting')
      expect((await h.sessions.sessionTurn('ses-x', START + 6_000))?.state).toBe('unknown')
    } finally {
      h.done()
    }
  })

  it('an older Codex asks on its screen', async () => {
    const h = at({ block: 'approval' })
    try {
      writeFileSync(h.rollout, event(START, 'task_started'))
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: true, state: 'waiting', prompt: 'permission' })
    } finally {
      h.done()
    }
  })

  it('opened again in a folder it asks about, it takes no message', async () => {
    const h = at({ block: 'folder-trust' })
    try {
      writeFileSync(h.rollout, event(START, 'task_started') + event(START + 5_000, 'task_complete'))
      h.pty.emit(osc('idle:app=codex'))
      expect(await h.sessions.sessionTurn('ses-x')).toEqual({ alive: true, state: 'waiting', prompt: 'question' })
    } finally {
      h.done()
    }
  })

  it("a phone's message is typed while it waits, and at a question not one key is", async () => {
    const h = at()
    const guard = async (after?: Parameters<typeof phoneSendRefusal>[0]) =>
      after === undefined ? phoneSendRefusal(await h.sessions.sessionTurn('ses-x'), 'ses-x') : phoneSendRefusal(after, 'ses-x', true)
    try {
      writeFileSync(h.rollout, event(START, 'task_started'))
      h.pty.emit(osc('blocked:app=codex:kind=question'))
      expect(await h.sessions.sendSession('ses-x', 'yes', true, { person: true }, guard)).toMatchObject({ status: 409, body: { code: 'SESSION_NOT_WAITING', reason: 'prompt' } })
      expect(h.pty.sent).toEqual([])
      appendFileSync(h.rollout, event(START + 5_000, 'task_complete'))
      h.pty.emit(osc('done:app=codex'))
      expect(await h.sessions.sendSession('ses-x', 'go on', true, { person: true }, guard)).toBeNull()
      expect(h.pty.sent).toEqual(['go on', '\r'])
    } finally {
      h.done()
    }
  }, 15_000)

  it('an approval that opens while a note is drawn is not answered by its Enter', async () => {
    const h = at()
    try {
      writeFileSync(h.rollout, event(START, 'task_started'))
      h.pty.emit(osc('working:app=codex'))
      const sent = h.sessions.sendSession('ses-x', 'progress note', true, undefined, menuGuard(h.sessions.sessionTurn, 'ses-x'))
      setTimeout(() => h.pty.emit(osc('blocked:app=codex:kind=permission')), 30)
      expect(await sent).toMatchObject({ status: 409, body: { code: 'SESSION_TEXT_LEFT', reason: 'prompt' } })
      expect(h.pty.sent).toEqual(['progress note'])
    } finally {
      h.done()
    }
  }, 15_000)

  it("asks for the account's vendor once", async () => {
    const h = at()
    try {
      await h.sessions.sessionTurn('ses-x')
      await h.sessions.sessionTurn('ses-x')
      expect(h.reads()).toBe(1)
    } finally {
      h.done()
    }
  })
})

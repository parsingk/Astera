import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitLayoutOf } from '../sandbox/gitLayout'
import { claudeSandboxStart, gitExcludesFileOf } from '../sandbox/claudeStart'
import { claudeShellEnv } from '../sandbox/claudeShell'
import type { Readiness } from '../sandbox/windowsReadiness'
import { StatusLineManager } from '../sessions/statusline'
import { credentialStoreDenies, nodeLinkLook, sensitiveLocations } from '../sandbox/locations'
import { codexSandboxArgs, codexSandboxEnv, npmCacheOf } from '../sandbox/codexProfile'
import { PreparedLayouts } from '../sandbox/prepared'
import { chatInfoFromNote } from '../sessions/noteInfo'
import { SessionManager } from '../sessions/manager'
import { createGitBashResolver } from '../sessions/gitBash'
import type { Account, ScheduleConfig, SessionInfo } from '../types'
import type { SessionCapabilities } from '../extensions/resolve'
import type { Provider } from '../providers/meta'
import type { ProcFactory, ProcLike, ProcSpawnOptions } from '../sessions/proc'
import { makeDescriptors } from '../providers/descriptor'
import type { ChatAdapter, ChatAnswer, ChatEvent, ChatState } from './types'
import { claudeLaunchArgs } from './claudeProtocol'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../sessions/pty'
import type { AdapterMode } from './codexAdapter'
import { ChatSessionManager, EXITED_SESSIONS_KEPT, type ChatManagerDeps } from './manager'

class FakeProc implements ProcLike {
  pid = 111
  written: string[] = []
  notes: Record<string, unknown>[] = []
  killed = false
  outlivesApp?: boolean
  private lineCb: (l: string) => void = () => {}
  private exitCb: (e: { exitCode: number }) => void = () => {}
  onLine(cb: (l: string) => void): void {
    this.lineCb = cb
  }
  onExit(cb: (e: { exitCode: number }) => void): void {
    this.exitCb = cb
  }
  write(line: string): void {
    this.written.push(line)
  }
  kill(): void {
    this.killed = true
  }
  remember(patch: Record<string, unknown>): void {
    this.notes.push(patch)
  }
  feed(line: string): void {
    this.lineCb(line)
  }
  exit(code: number): void {
    this.exitCb({ exitCode: code })
  }
}

interface FakeAdapterHandle {
  mode: AdapterMode
  provider: Provider
  startCalls: Array<{ cwd: string; resumeThreadId?: string; bypass: boolean; sandbox?: true }>
  killCalls: number
  sent: string[]
  emit(e: ChatEvent): void
}

/** A fake adapter factory: one FakeAdapterHandle per session, in spawn/adopt call order.
 *  `startRejects` makes every adapter's start() reject, which is what a refused handshake looks like
 *  to the manager. `sendRejects` makes every adapter's send() reject, which is what Codex's
 *  "no active thread" refusal looks like before its handshake has settled. */
/** `startRejectsOnce` rejects only the *first* handle's `start()` (matching what a real adapter does
 *  when a process dies before its handshake completes — `doStart`'s own catch rejects the outer
 *  promise) while later handles (a bypass retry) resolve normally — for tests that need attempt 0 to
 *  genuinely fail its handshake without also failing the retry that follows it.
 *
 *  `throwOnAdapterCall` throws synchronously on the Nth call (1-based) instead of building a handle —
 *  the counterpart to `setup`'s `throwOnSpawnCall`, but for `makeAdapter` throwing *after* the
 *  factory already spawned a real child (finding 4: the bypass retry's factory call succeeds, then
 *  `makeAdapter` throws, and the already-spawned child must not be left with no handle to kill it). */
function makeAdapterFactory(
  startRejects = false,
  sendRejects = false,
  startRejectsOnce = false,
  throwOnAdapterCall?: number
): {
  createAdapter: NonNullable<ChatManagerDeps['createAdapter']>
  handles: FakeAdapterHandle[]
} {
  const handles: FakeAdapterHandle[] = []
  const createAdapter: NonNullable<ChatManagerDeps['createAdapter']> = (a) => {
    if (throwOnAdapterCall !== undefined && handles.length + 1 === throwOnAdapterCall) {
      throw new Error('adapter blew up')
    }
    const listeners: Array<(e: ChatEvent) => void> = []
    const handleIndex = handles.length
    const handle: FakeAdapterHandle = {
      mode: a.mode,
      provider: a.provider,
      startCalls: [],
      killCalls: 0,
      sent: [],
      emit: (e) => {
        for (const fn of listeners) fn(e)
      }
    }
    handles.push(handle)
    // Every real adapter subscribes to the proc's one line at construction (codexAdapter.ts,
    // claudeAdapter.ts both call `proc.onLine(handleLine)` up front) — this is what `watchFirstLine`'s
    // wrapper actually counts through. A fake that skipped this would leave `sawLine()` permanently
    // false, which is a different lie than the one any of these tests are about.
    a.proc.onLine(() => {})
    const adapter: ChatAdapter = {
      start: (o) => {
        handle.startCalls.push(o)
        const rejects = startRejects || (startRejectsOnce && handleIndex === 0)
        return rejects ? Promise.reject(new Error('too old')) : Promise.resolve()
      },
      send: (text) => {
        handle.sent.push(text)
        return sendRejects ? Promise.reject(new Error('no active thread')) : Promise.resolve()
      },
      interrupt: () => Promise.resolve(),
      answer: () => Promise.resolve(),
      setModel: () => Promise.resolve(),
      setPermissionMode: () => Promise.resolve(),
      listPermissionModes: () => Promise.resolve([]),
      listModels: () => Promise.resolve([]),
      // What the real Claude adapter answers in adopt mode: the rows the manager handed it from the note.
      listCommands: () => Promise.resolve(a.mode.mode === 'adopt' && a.mode.commands ? [...a.mode.commands] : []),
      state: (): ChatState => ({
        status: 'idle',
        request: null,
        model: { model: null, effort: null, permissionMode: 'default' },
        error: null,
        exitCode: null,
        errorDetail: null,
        outlivesApp: a.proc.outlivesApp === true,
        truncated: a.mode.mode === 'adopt' ? a.mode.truncated : false,
        provider: a.provider
      }),
      on: (fn) => {
        listeners.push(fn)
        return () => {
          const i = listeners.indexOf(fn)
          if (i >= 0) listeners.splice(i, 1)
        }
      },
      kill: () => {
        handle.killCalls++
      }
    }
    return adapter
  }
  return { createAdapter, handles }
}

const codexAccount: Account = {
  id: 'acc-cx',
  label: 'codex',
  configDir: 'C:\\Users\\tester\\.codex-accounts\\work',
  color: '#fff',
  createdAt: '2026-07-29T00:00:00Z',
  provider: 'codex'
}

// A non-ambient configDir, like codexAccount's own — the isolation env var (CLAUDE_CONFIG_DIR) is only
// injected off the home default, so a fixture at the ambient path would silently drop it from every
// assertion below. provider is left unset on purpose: providerOf's own default (absent means 'claude')
// is what a chat account built before Task 2 looks like, and spawn must still route it here.
const claudeAccount: Account = {
  id: 'acc-cl',
  label: 'claude',
  configDir: 'C:\\Users\\tester\\.claude-accounts\\work',
  color: '#fff',
  createdAt: '2026-07-29T00:00:00Z'
}

/** `throwOnSpawnCall` makes the factory throw synchronously on its Nth call (1-based) instead of
 *  spawning — for testing that a broken `respawnWithBypass` (the factory or `makeAdapter` throwing)
 *  falls through to reporting the exit it was about to swallow, rather than losing it. */
function setup(
  platform: NodeJS.Platform = 'win32',
  startRejects = false,
  sendRejects = false,
  throwOnSpawnCall?: number,
  startRejectsOnce = false,
  throwOnAdapterCall?: number
) {
  const spawned: Array<{ file: string; args: string[]; opts: ProcSpawnOptions; proc: FakeProc }> = []
  const factory: ProcFactory = (file, args, opts) => {
    if (throwOnSpawnCall !== undefined && spawned.length + 1 === throwOnSpawnCall) {
      throw new Error('factory exploded')
    }
    const proc = new FakeProc()
    spawned.push({ file, args, opts, proc })
    return proc
  }
  const { createAdapter, handles } = makeAdapterFactory(startRejects, sendRejects, startRejectsOnce, throwOnAdapterCall)
  const descriptors = makeDescriptors(platform)
  const logged: string[] = []
  const manager = new ChatSessionManager({ linkLook: null,
    factory,
    descriptors,
    homeDir: 'C:\\Users\\tester',
    platform,
    version: '1.0.0',
    log: (m) => logged.push(m),
    createAdapter
  })
  return { spawned, manager, handles, logged }
}

/** Waits out the microtask chain behind a `void adapter.start(...).then(...).catch(...)` fire-and-forget
 *  call, without a fake timer — there is no macrotask in that chain to advance, only promises to settle. */
async function flushPromises(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('ChatSessionManager.spawn', () => {
  // win32 spawns a CLI from where PATH says it is (windowsExecutable.ts), and on a Windows machine
  // with claude or codex installed that is an absolute path: PATH is emptied here so the expectations
  // below do not depend on what the machine running them has installed.
  beforeEach(() => {
    vi.stubEnv('PATH', '')
  })

  it('puts the session shuttle folder first on PATH and names the CLI, as a terminal session does', () => {
    vi.stubEnv('PATH', 'C:\Windows')
    const { spawned, manager } = setup('win32')
    const cliPath = path.join('prof', 'orch', 'astera.cmd')
    manager.setOrchEnv(() => ({ cliPath, skillsPath: 'skills', profileDir: 'prof' }))
    manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    const env = spawned[0].opts.env as Record<string, string>
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH')!
    expect(env[pathKey].split(path.delimiter)[0]).toBe(path.dirname(cliPath))
    expect(env.ASTERA_CLI).toBe(cliPath)
    expect(env.ASTERA_PROFILE_DIR).toBe('prof')
    expect(env.ASTERA_SKILLS).toBe('skills')
  })

  it('leaves PATH alone when orchestration has not started', () => {
    vi.stubEnv('PATH', 'C:\Windows')
    const { spawned, manager } = setup('win32')
    manager.setOrchEnv(() => undefined)
    manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    expect(spawned[0].opts.env.ASTERA_CLI).toBeUndefined()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('spawns codex over app-server, wires env and meta, and starts the adapter', () => {
    const { spawned, manager, handles } = setup('win32')
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })

    expect(spawned).toHaveLength(1)
    // PATH knows no codex (see beforeEach), so it is the bare name with no cmd.exe in between
    expect(spawned[0].file).toBe('codex')
    expect(spawned[0].args).toEqual(['app-server'])
    expect(spawned[0].opts.env.CODEX_HOME).toBe(codexAccount.configDir)
    expect(spawned[0].opts.meta).toEqual({
      kind: 'chat',
      id: info.id,
      restore: {
        accountId: codexAccount.id,
        cwd: 'D:/proj',
        title: 'proj',
        provider: 'codex',
        bypassPermissions: false,
        unattendedPermission: 'hold'
      }
    })

    expect(handles).toHaveLength(1)
    expect(handles[0].mode).toEqual({ mode: 'fresh' })
    expect(handles[0].provider).toBe('codex')
    expect(handles[0].startCalls).toEqual([{ cwd: 'D:/proj', resumeThreadId: undefined, bypass: false }])

    expect(info.kind).toBe('chat')
    expect(info.status).toBe('running')
    expect(info.title).toBe('proj')
    expect(manager.list().map((s) => s.id)).toContain(info.id)
    expect(manager.state(info.id)?.provider).toBe('codex')
  })

  it('spawns a claude account over the claude CLI, wires env and meta, and reaches the adapter as claude', () => {
    const { spawned, manager, handles } = setup('win32')
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/proj' })

    expect(spawned).toHaveLength(1)
    expect(spawned[0].file).toBe('claude')
    expect(spawned[0].args).toEqual(claudeLaunchArgs({ resumeSessionId: undefined, bypass: false }))
    expect(spawned[0].opts.env.CLAUDE_CONFIG_DIR).toBe(claudeAccount.configDir)
    expect(spawned[0].opts.meta).toEqual({
      kind: 'chat',
      id: info.id,
      restore: {
        accountId: claudeAccount.id,
        cwd: 'D:/proj',
        title: 'proj',
        provider: 'claude',
        bypassPermissions: false,
        unattendedPermission: 'hold'
      }
    })

    expect(handles).toHaveLength(1)
    expect(handles[0].mode).toEqual({ mode: 'fresh' })
    expect(handles[0].provider).toBe('claude')

    expect(info.kind).toBe('chat')
    expect(info.status).toBe('running')
    expect(manager.state(info.id)?.provider).toBe('claude')
  })

  // A model the person picked is argv for Claude — there is no protocol call that outlives the process,
  // so a session started without it comes up on the CLI's own default. That is what a roll used to do:
  // pick Opus, roll to the next account, and the new process launches with no --model and reports the
  // default back. Reported as "I picked Opus and it turned into Fable partway through".
  it('launches with the model it is given, so a roll can carry the one that was picked', () => {
    const { spawned, manager } = setup('win32')
    manager.spawn({ account: claudeAccount, cwd: 'D:/proj', model: 'opus' })
    expect(spawned[0].args).toEqual(claudeLaunchArgs({ resumeSessionId: undefined, bypass: false, model: 'opus' }))
  })

  // What the roll reads when it respawns. It is the person's choice, not the model in use: the CLI can
  // move off a model by itself (a limit reached mid-session), and carrying that onto a fresh account
  // would pin the fallback on an account that never hit anything.
  it('remembers the model the person picked, across a pick and a spawn', async () => {
    const { manager } = setup('win32')
    const seeded = manager.spawn({ account: claudeAccount, cwd: 'D:/proj', model: 'opus' })
    expect(manager.chosenModelOf(seeded.id)).toBe('opus')

    const fresh = manager.spawn({ account: claudeAccount, cwd: 'D:/proj' })
    expect(manager.chosenModelOf(fresh.id)).toBeNull()
    await manager.setModel(fresh.id, 'sonnet', null)
    expect(manager.chosenModelOf(fresh.id)).toBe('sonnet')
    expect(manager.chosenModelOf('nobody')).toBeNull()
  })

  it('carries resumeThreadId and bypassPermissions through to info, meta and adapter.start', () => {
    const { spawned, manager, handles } = setup('win32')
    const info = manager.spawn({
      account: codexAccount,
      cwd: 'D:/proj',
      resumeThreadId: 'th-resume',
      bypassPermissions: true,
      title: 'My chat'
    })
    expect(info.threadId).toBe('th-resume')
    expect(info.resumeSessionId).toBe('th-resume')
    expect(info.bypassPermissions).toBe(true)
    expect(info.title).toBe('My chat')
    expect(spawned[0].opts.meta).toMatchObject({
      restore: { title: 'My chat', bypassPermissions: true, threadId: 'th-resume' }
    })
    expect(handles[0].startCalls).toEqual([{ cwd: 'D:/proj', resumeThreadId: 'th-resume', bypass: true }])
  })

  // fix round 1 / Important 3: a roll respawn whose chain was already granted the toolchain bypass
  // (index.ts's own read of bypassedOf before the kill) inherits it here — never on a fresh, first
  // spawn (S7 still holds for that case; no test above passes startWithBypass and none of them get
  // VOLTA_BYPASS in their env).
  it('startWithBypass 가 있으면 첫 spawn 부터 BYPASS_ENV 를 얹고, note 와 durable 마크 둘 다 선다', () => {
    const { spawned, manager } = setup('win32')
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', startWithBypass: true })
    expect(spawned[0].opts.env.VOLTA_BYPASS).toBe('1')
    expect(spawned[0].opts.meta).toMatchObject({ restore: { bypassedToolchain: true } })
    expect(manager.state(info.id)?.bypassed).toBe(true)
  })

  it('a handshake that never completes is logged, not thrown at the caller', async () => {
    const { manager, logged } = setup('win32', true)
    let info: SessionInfo | null = null
    expect(() => {
      info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    }).not.toThrow()
    await Promise.resolve()
    await Promise.resolve()
    expect(info).not.toBeNull()
    expect(logged.some((m) => m.includes('chat adapter start failed') && m.includes('too old'))).toBe(true)
  })

  it('carries schedule, slackNotify, rollAccountIds and rollPrompt onto info, and all but schedule onto the note', () => {
    const { spawned, manager } = setup('win32')
    const schedule: ScheduleConfig = { rule: { kind: 'interval', minutes: 5 }, command: 'status' }
    const info = manager.spawn({
      account: codexAccount,
      cwd: 'D:/p',
      schedule,
      slackNotify: true,
      rollAccountIds: ['a1', 'a2'],
      rollPrompt: 'carry on'
    })
    expect(info.schedule).toEqual(schedule)
    expect(info.slackNotify).toBe(true)
    expect(info.rollAccountIds).toEqual(['a1', 'a2'])
    expect(info.rollPrompt).toBe('carry on')
    const meta = spawned[0].opts.meta!
    expect(meta.restore).toMatchObject({ slackNotify: true, rollAccountIds: ['a1', 'a2'], rollPrompt: 'carry on' })
    expect(meta.restore).not.toHaveProperty('schedule')
  })

  // An agent-started session's tab closes when it ends (2026-10-20), a chat session's as a terminal's
  it('writes startedBy agent into the info and the note, and nothing for a person’s session', () => {
    const { spawned, manager } = setup('win32')
    const agent = manager.spawn({ account: codexAccount, cwd: 'D:/p', startedBy: 'agent' })
    expect(agent.startedBy).toBe('agent')
    expect(spawned[0].opts.meta!.restore).toMatchObject({ startedBy: 'agent' })
    const person = manager.spawn({ account: codexAccount, cwd: 'D:/p' })
    expect(person).not.toHaveProperty('startedBy')
    expect(spawned[1].opts.meta!.restore).not.toHaveProperty('startedBy')
  })

  // Agent Profiles design §5: a chat session started from a profile is that profile's, as a terminal one is
  it('writes the agent profile into the info and the note, and nothing without one', () => {
    const { spawned, manager } = setup('win32')
    const profiled = manager.spawn({ account: codexAccount, cwd: 'D:/p', agentProfileId: 'ap_1' })
    expect(profiled.agentProfileId).toBe('ap_1')
    expect(spawned[0].opts.meta!.restore).toMatchObject({ agentProfileId: 'ap_1' })
    const plain = manager.spawn({ account: codexAccount, cwd: 'D:/p' })
    expect(plain).not.toHaveProperty('agentProfileId')
    expect(spawned[1].opts.meta!.restore).not.toHaveProperty('agentProfileId')
  })

  it('spawn without the feature fields writes none of them to info or the note', () => {
    const { spawned, manager } = setup('win32')
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/p' })
    expect(info).not.toHaveProperty('schedule')
    expect(info).not.toHaveProperty('slackNotify')
    expect(info).not.toHaveProperty('rollAccountIds')
    expect(spawned[0].opts.meta!.restore).not.toHaveProperty('slackNotify')
  })
})

describe('ChatSessionManager.spawn — initialPrompt', () => {
  it('initialPrompt is sent as the first turn after start() resolves, once', async () => {
    const { manager, handles } = setup()
    manager.spawn({ account: codexAccount, cwd: 'D:/p', initialPrompt: 'carry on' })
    await flushPromises()
    expect(handles[0].sent).toEqual(['carry on'])
  })

  it('a rejected initial prompt is logged, not thrown, and nothing else changes', async () => {
    const { manager, handles, logged } = setup('win32', false, true)
    expect(() => {
      manager.spawn({ account: codexAccount, cwd: 'D:/p', initialPrompt: 'carry on' })
    }).not.toThrow()
    await flushPromises()
    expect(handles[0].sent).toEqual(['carry on'])
    expect(logged.some((m) => m.includes('chat initial prompt failed') && m.includes('no active thread'))).toBe(true)
  })

  it('no initialPrompt means nothing is sent, and the note carries no prompt', async () => {
    const { manager, handles, spawned } = setup()
    manager.spawn({ account: codexAccount, cwd: 'D:/p' })
    await flushPromises()
    expect(handles[0].sent).toEqual([])
    expect(spawned[0].opts.meta!.restore).not.toHaveProperty('initialPrompt')
  })
})

// Second pass M2-5: the app kept every exited chat for its whole life, each with its adapter, and every orchestration
// fold copies the list.
describe('exited chats kept', () => {
  it('keeps the newest EXITED_SESSIONS_KEPT exited chats', () => {
    const { manager, handles } = setup()
    const ids: string[] = []
    for (let i = 0; i < EXITED_SESSIONS_KEPT + 2; i++) {
      ids.push(manager.spawn({ account: codexAccount, cwd: 'D:/p' }).id)
      handles[i].emit({ type: 'exit', code: 0, errorDetail: null })
    }
    const live = manager.spawn({ account: codexAccount, cwd: 'D:/p' }).id
    const listed = manager.list().map((s) => s.id)
    expect(listed).toHaveLength(EXITED_SESSIONS_KEPT + 1)
    expect(listed).not.toContain(ids[1])
    expect(listed).toContain(ids[2])
    expect(listed).toContain(live)
  })

  // Final review m3: a chat tab whose session was dropped from the list asked for its state on its next mount and got
  // nothing: no exit banner, no error, no status. Its last state is kept, small, for a longer while.
  it('a dropped exited chat still answers its last state', () => {
    const { manager, handles, spawned } = setup()
    const first = manager.spawn({ account: codexAccount, cwd: 'D:/p' }).id
    spawned[0].proc.feed('{"jsonrpc":"2.0"}')
    handles[0].emit({ type: 'exit', code: 7, errorDetail: null })
    const before = manager.state(first)
    expect(before).not.toBeNull()
    for (let i = 1; i <= EXITED_SESSIONS_KEPT; i++) {
      manager.spawn({ account: codexAccount, cwd: 'D:/p' })
      handles[i].emit({ type: 'exit', code: 0, errorDetail: null })
    }
    expect(manager.list().map((s) => s.id)).not.toContain(first)
    expect(manager.state(first)).toEqual(before)
  })
})

describe('event wiring', () => {
  it('ready sets threadId/resumeSessionId; exit marks exited and fires onExit; subscribe sees both in order', () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    const exits: Array<{ sessionId: string; exitCode: number }> = []
    manager.onExit = (e) => exits.push(e)
    const seen: Array<[string, ChatEvent]> = []
    manager.subscribe((sessionId, e) => seen.push([sessionId, e]))

    handles[0].emit({ type: 'ready', threadId: 'th-1', rolloutPath: null })
    expect(manager.info(info.id)?.threadId).toBe('th-1')
    // A second ready with another id is a claude session whose `/clear` started a new one, and the
    // session's identity has to move with it — everything keyed by the id reads it from here.
    handles[0].emit({ type: 'ready', threadId: 'th-2', rolloutPath: null })
    // A line first, so this plain exit is not read as the silent, line-less death Task 7's bypass
    // retry is for — this test is about ready/exit bookkeeping, not that.
    spawned[0].proc.feed('{"jsonrpc":"2.0"}')
    handles[0].emit({ type: 'exit', code: 7, errorDetail: null })

    const after = manager.info(info.id)
    expect(after?.threadId).toBe('th-2')
    expect(after?.resumeSessionId).toBe('th-2')
    expect(after?.status).toBe('exited')
    expect(after?.exitCode).toBe(7)
    expect(exits).toEqual([{ sessionId: info.id, exitCode: 7 }])
    expect(seen).toEqual([
      [info.id, { type: 'ready', threadId: 'th-1', rolloutPath: null }],
      [info.id, { type: 'ready', threadId: 'th-2', rolloutPath: null }],
      [info.id, { type: 'exit', code: 7, errorDetail: null }]
    ])
  })

  it('subscribers no longer hear anything after unsubscribing', () => {
    const { manager, handles } = setup()
    manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    const seen: ChatEvent[] = []
    const unsubscribe = manager.subscribe((_id, e) => seen.push(e))
    unsubscribe()
    handles[0].emit({ type: 'status', status: 'working' })
    expect(seen).toEqual([])
  })
})

// design F5: the automatic retry above is gone. The app no longer bypasses a toolchain manager on its
// own — S7 named the harm (the bypass variable rides every command the session ever spawns) and the
// automatic retry did the exact thing S7 forbade, one door over: it always set the variable on the
// second attempt, no matter what actually killed the first. What remains is narrower: the manager
// decides only whether the death *looks like* a refusal a person could choose to retry past, and the
// respawn itself never runs until they press the button and confirm (`retryWithBypass`, only ever
// called from ipc.ts's own handler for the renderer's confirmed click).
describe('ChatSessionManager — bypassOffer (design F5)', () => {
  // 두 조건이 모두 참일 때만 선다: 죽은 모양이 거절처럼 보이고(말없이 즉사), 우회할 관리자가 실제로
  // 있다는 증거가 있다(main 이 spawn 전에 확인해 넘긴 bypassSignal).
  it('말없이 즉사 + 관리자 탐지 → bypassOffer 가 서고, exit 이벤트에도 실린다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    const seen: ChatEvent[] = []
    manager.subscribe((_id, e) => seen.push(e))

    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'error: Could not parse project manifest' })

    expect(manager.info(info.id)?.status).toBe('exited')
    expect(seen).toEqual([
      {
        type: 'exit',
        code: 8,
        errorDetail: 'error: Could not parse project manifest',
        bypassOffer: true,
        bypassSignal: 'path'
      }
    ])
    // state() 를 다시 불러도 — 탭을 전환해 pane 이 remount 되는 것과 같은 모양 — 같은 판정이 있다
    expect(manager.state(info.id)?.bypassOffer).toBe(true)
    expect(manager.state(info.id)?.bypassSignal).toBe('path')
  })

  // fix round 1 / Important 4: VOLTA_HOME 만 맞았을 때는 신호가 다르다 — 확신에 찬 문구를 쓸 근거가
  // 아니라는 것을 화면이 알아야 한다
  it('VOLTA_HOME 신호는 signal 을 voltaHome 으로 남긴다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'voltaHome' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    expect(manager.state(info.id)?.bypassSignal).toBe('voltaHome')
  })

  // 근거 없이 짐작하지 않는다 — 죽은 모양이 같아도 관리자를 못 찾았으면 버튼을 내지 않는다. 눌러도
  // 아무 일도 안 나는 버튼을, 확신에 찬 문구와 함께 내는 것이 이 조건이 막는 것이다.
  it('죽은 모양은 같아도 관리자를 못 찾았으면 버튼을 내지 않는다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' }) // bypassSignal 없음
    const seen: ChatEvent[] = []
    manager.subscribe((_id, e) => seen.push(e))

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })

    expect(seen).toEqual([{ type: 'exit', code: 8, errorDetail: null }]) // bypassOffer 칸 자체가 없다
    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // 한 줄이라도 말했으면 실행은 된 것이다 — 관리자가 있어도 그 뒤의 죽음은 CLI 자신의 사정이다
  it('한 줄이라도 말한 뒤 죽으면 관리자가 있어도 버튼을 내지 않는다', () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    spawned[0].proc.feed('{"jsonrpc":"2.0"}')

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })

    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // C3 의 이유가 여전히 맞다: 사람이 닫은 탭은 거절이 아니다 — 버튼을 내밀 이유가 없다
  it('kill() 로 인한 죽음은 관리자가 있어도 버튼을 내지 않는다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })

    manager.kill(info.id)
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null }) // kill() 이 부른 그 죽음

    expect(manager.info(info.id)?.status).toBe('exited')
    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // PTY_LOST_SIGHT_EXIT_CODE 는 "이 앱이 그 프로세스를 놓쳤다"이지 "그 프로세스가 끝났다"가 아니다
  // (procFactory.ts) — 버튼을 눌러 다시 띄우면 아직 살아 있을 수도 있는 첫 프로세스 옆에 두 번째가 뜬다
  it('PTY_LOST_SIGHT_EXIT_CODE 는 관리자가 있어도 버튼을 내지 않는다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })

    handles[0].emit({ type: 'exit', code: PTY_LOST_SIGHT_EXIT_CODE, errorDetail: null })

    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // adopt() 된 세션은 다시 지을 재료(retry)가 없다 — 이미 떠 있던 프로세스를 이 앱이 나중에 찾은
  // 것뿐이라, 거절이라는 개념 자체가 성립하지 않는다
  it('adopt 된 세션은 죽은 모양이 같아도 버튼을 내지 않는다', () => {
    const { manager, handles } = setup()
    const info = manager.adopt({
      id: 'sess-adopted',
      proc: new FakeProc(),
      restore: { accountId: codexAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'codex' },
      truncated: false
    })!

    handles.at(-1)!.emit({ type: 'exit', code: 8, errorDetail: null })

    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // fix round 1 / Important 1: 우회를 얹고 뜬 시도가 또 말없이 즉사해도, 그 우회가 이미 고쳐주지
  // 못한 것이므로 같은 버튼을 다시 내면 안 된다 — 눌러도 이미 켜져 있는 것을 다시 켜는 것뿐이다.
  // 삭제한 '두 번은 없다' 테스트가 옛 attempt 카운터로 하던 일을 이제 이 durable bypassed 플래그가 한다.
  it('우회로 뜬 시도가 또 즉사해도 버튼을 다시 내지 않는다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)

    // 재시도(handles[1]) 자신도 말없이 즉사한다
    handles[1].emit({ type: 'exit', code: 8, errorDetail: null })

    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
    // durable 마크는 이 실패에도 그대로 남는다 — 이 세션이 우회로 시작했다는 사실은 안 지워진다
    expect(manager.state(info.id)?.bypassed).toBe(true)
  })
})

// fix round 1 / Critical 2: notice 는 첫 status:'working' 에서 걷히지만, 이 durable 마크는 걷히지
// 않는다 — 세션이 사는 동안(그리고 죽은 뒤에도) 계속 남아, 나중에 이 세션의 결과를 읽는 사람에게
// "핀된 버전이 아니었다"를 계속 말한다.
describe('ChatSessionManager — durable bypassed 마크 (design F5 fix round 1 / Critical 2)', () => {
  it('우회로 뜬 시도는 spawn 되는 즉시 bypassed 가 서고, 턴이 지나도 지워지지 않는다', async () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)

    // notice 가 오기도 전에 이미 서 있다 — respawnWithBypass 가 spawn 하는 순간 세운다
    expect(manager.state(info.id)?.bypassed).toBe(true)

    await flushPromises() // notice 가 오고, working 으로 넘어가도
    handles[1].emit({ type: 'status', status: 'working' })
    expect(manager.state(info.id)?.notice).toBeNull() // notice 는 걷혔지만
    expect(manager.state(info.id)?.bypassed).toBe(true) // durable 마크는 그대로다

    // 세션이 나중에 평범하게 끝나도(사유는 이 세션과 무관), 마크는 남는다 — 나중에 결과를 읽을 때
    // "이 세션은 핀된 버전이 아니었다"가 보여야 한다(design §4 F5)
    handles[1].emit({ type: 'exit', code: 0, errorDetail: null })
    expect(manager.state(info.id)?.bypassed).toBe(true)
  })

  // adopt() 는 재시작 뒤에도 이 사실을 note 에서 되읽는다 — 인메모리뿐 아니라 note 자체에도 적었기
  // 때문이다(respawnWithBypass 의 meta.restore.bypassedToolchain)
  it('재시작 뒤 adopt() 도 note 의 bypassedToolchain 을 읽어 되살린다', () => {
    const { manager } = setup()
    const info = manager.adopt({
      id: 'sess-1',
      proc: new FakeProc(),
      restore: { accountId: codexAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'codex', bypassedToolchain: true },
      truncated: false
    })!
    expect(manager.state(info.id)?.bypassed).toBe(true)
  })

  it('note 에 bypassedToolchain 이 없으면(핀된 버전으로 뜬 평범한 세션) 마크도 없다', () => {
    const { manager } = setup()
    const info = manager.adopt({
      id: 'sess-2',
      proc: new FakeProc(),
      restore: { accountId: codexAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'codex' },
      truncated: false
    })!
    expect(manager.state(info.id)?.bypassed).toBeUndefined()
  })
})

describe('ChatSessionManager.retryWithBypass (design F5)', () => {
  // 확인 창을 지나 사람이 누른 뒤에야 돈다 — 같은 세션 id 아래, 우회 env 를 얹어 다시 띄운다
  it('버튼이 서 있는 세션에서 부르면, 같은 id·cwd·meta·provider 로 우회 env 를 얹어 다시 띄운다', async () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    const seen: ChatEvent[] = []
    manager.subscribe((_id, e) => seen.push(e))

    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'error: Could not parse project manifest' })
    expect(manager.info(info.id)?.status).toBe('exited')

    const retried = manager.retryWithBypass(info.id)

    expect(spawned).toHaveLength(2)
    expect(spawned[0].opts.env.VOLTA_BYPASS).toBeUndefined() // 첫 시도는 그대로 둔다 (S7)
    expect(spawned[1].opts.env.VOLTA_BYPASS).toBe('1')
    expect(spawned[1].opts.cwd).toBe(spawned[0].opts.cwd)
    // 같은 id — 탭·스케줄러·Slack·롤이 고아가 안 된다. meta 자체는 같지 않다: fix round 1 / Critical 2
    // 가 note 에 bypassedToolchain: true 를 얹는다(재시작 뒤 adopt() 가 다시 읽을 수 있도록) — 그
    // 한 칸만 다르고 나머지(id, restore 의 다른 필드)는 그대로다.
    expect(spawned[1].opts.meta).toEqual({ ...spawned[0].opts.meta, restore: { ...spawned[0].opts.meta!.restore, bypassedToolchain: true } })
    expect(handles[1].provider).toBe(handles[0].provider)

    // 세션은 다시 산다 — 탭이 옛 종료 배너를 계속 보이면 안 된다
    expect(retried?.status).toBe('running')
    expect(retried).not.toHaveProperty('exitCode')
    expect(manager.info(info.id)?.status).toBe('running')
    expect(manager.state(info.id)?.bypassOffer).toBeUndefined() // 새 시도엔 아직 아무 판정도 없다
    // fix round 1 / Critical 2: durable 마크는 재시도가 뜨는 즉시 선다 — notice 가 오기도 전이다
    expect(manager.state(info.id)?.bypassed).toBe(true)

    await flushPromises()
    // 재시도가 성공했다는 것은 반드시 말한다 — 우회가 사용자가 핀해 둔 것과 다른 버전을 띄웠을 수
    // 있어서다. error 가 아니라 그 자신의 이벤트로: 종료 배너가 이것을 사유로 오해하면 안 된다
    expect(seen.at(-1)).toEqual({ type: 'notice', key: 'bypassed' })
  })

  it('mints a new workload token for the respawn, under the same session id', () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'error: Could not parse project manifest' })
    manager.retryWithBypass(info.id)
    const [a, b] = [spawned[0].opts.env.ASTERA_GATEWAY_TOKEN, spawned[1].opts.env.ASTERA_GATEWAY_TOKEN]
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(b).not.toBe(a)
    expect(spawned[1].opts.env.ASTERA_SESSION).toBe(info.id)
  })

  // Slack in the Host Task 8 (the Task 4 carry): the Slack thread noted into the first attempt's note
  // follows the session into the retry's note, and spawnNote reads it, so the app registers the retry
  // with it (no second root) and a Host that owns Slack registers the new proc with it from its note.
  it('keeps the noted Slack thread across a bypass retry: in the new note, and in spawnNote', () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    manager.remember(info.id, { slackThreadTs: '1.1', slackChannel: 'C1', carrySent: true })
    expect(spawned[0].proc.notes).toEqual([{ slackThreadTs: '1.1', slackChannel: 'C1', carrySent: true }])
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)
    expect(spawned[1].opts.meta?.restore).toMatchObject({ slackThreadTs: '1.1', slackChannel: 'C1', bypassedToolchain: true })
    // Only the thread keys follow: the rest of what was remembered belonged to the first attempt.
    expect(spawned[1].opts.meta?.restore).not.toHaveProperty('carrySent')
    expect(manager.spawnNote(info.id)).toMatchObject({ slackThreadTs: '1.1', slackChannel: 'C1' })
    // A dropped thread (both keys null) is dropped from what follows too.
    manager.remember(info.id, { slackThreadTs: null, slackChannel: null })
    expect(manager.spawnNote(info.id)).toMatchObject({ slackThreadTs: null, slackChannel: null })
    expect(manager.spawnNote('nope')).toBeNull()
  })

  it('말없이 즉사해도 재시도가 성공하면 initialPrompt 를 그 재시도가 보낸다', async () => {
    // startRejectsOnce: 첫 시도의 handshake 가 끝내 완성되지 않는다 — 실제로 거절당한 CLI 의 모양과
    // 같다. false 로 두면 가짜 adapter 의 start() 가 (실제와 달리) exit 과 무관하게 성공해 버려
    // spawn() 자신의 이어달리기가 첫 시도에도 initialPrompt 를 보내 버린다.
    const { manager, handles, spawned } = setup('win32', false, false, undefined, true)
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path', initialPrompt: 'carry on' })

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)
    expect(spawned).toHaveLength(2)

    await flushPromises()
    expect(handles[0].sent).toEqual([]) // 죽은 시도는 보낸 적이 없다
    expect(handles[1].sent).toEqual(['carry on']) // 재시도가 유일한 전달 채널
  })

  // 버튼이 서 있지 않은 세션(평범한 종료, 아직 exit 이 없는 세션, 모르는 id)에 부르면 아무 일도
  // 안 한다 — 확인 창을 지나지 않은 클릭이나 이미 재시도된 세션에 두 번째 우회를 얹으면 안 된다
  it('버튼이 서 있지 않으면 아무 일도 하지 않는다', () => {
    const { manager, handles, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' }) // 관리자 미탐지
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })

    expect(manager.retryWithBypass(info.id)).toBeNull()
    expect(spawned).toHaveLength(1) // 재시도 spawn 없음
  })

  it('모르는 id 에는 아무 일도 하지 않는다', () => {
    const { manager, spawned } = setup()
    expect(manager.retryWithBypass('nope')).toBeNull()
    expect(spawned).toHaveLength(0)
  })

  // 성공한 재시도는 자신의 판정을 처음부터 다시 시작한다 — 재시도를 시작한 것 자체로 이미 새 시도가
  // 열렸고, 그 시도가 어떻게 죽을지는 아직 아무도 모른다
  it('재시도 자체는 즉시 bypassOffer 를 다시 false 로 돌린다', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    expect(manager.state(info.id)?.bypassOffer).toBe(true)

    manager.retryWithBypass(info.id)
    expect(manager.state(info.id)?.bypassOffer).toBeUndefined()
  })

  // 재시도 자체가 던지면(factory 가 실패하면), 이미 보고된 원래 exit 을 대신할 것이 필요 없다 — F1/F2
  // 가 그 죽음을 즉시, 온전히 보고했으므로, 남는 일은 이 시도 자신의 실패를 로그하는 것뿐이다
  it('재시도의 factory 가 던지면 로그만 하고 세션은 exited 로 남는다', () => {
    const { manager, handles, spawned, logged } = setup('win32', false, false, 2) // 2번째 spawn(재시도)이 던진다
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'first tail' })

    expect(manager.retryWithBypass(info.id)).toBeNull()
    expect(spawned).toHaveLength(1) // 재시도 spawn 은 던졌으니 배열에 없다
    expect(manager.info(info.id)?.status).toBe('exited')
    expect(manager.info(info.id)?.exitCode).toBe(8)
    expect(logged.some((m) => m.includes('chat bypass retry failed to start'))).toBe(true)
  })

  // Finding 4 (final review, carried over): factory 호출은 실제로 자식을 띄운 뒤에 makeAdapter 가
  // 던진다 — 그 자식이 맵에도 핸들에도 닿지 않는 고아로 남으면 안 된다
  it('재시도의 makeAdapter 가 던지면, 이미 뜬 우회 자식이 고아로 남지 않는다', () => {
    const { manager, handles, spawned, logged } = setup('win32', false, false, undefined, false, 2) // 2번째 adapter(재시도)가 던진다
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'first tail' })

    expect(manager.retryWithBypass(info.id)).toBeNull()
    expect(spawned).toHaveLength(2) // 재시도의 factory 호출은 실제로 자식을 띄웠다
    expect(spawned[1].proc.killed).toBe(true) // ...하지만 makeAdapter 가 던졌으니 죽여서 고아로 안 남긴다
    expect(manager.info(info.id)?.status).toBe('exited')
    expect(logged.some((m) => m.includes('chat bypass retry failed to start'))).toBe(true)
  })

  // 죽은 시도의 구독을 끊지 않으면, 그 시도의 늦은(한 틱 뒤) emit 이 재시도 세션 아래에서 나온다 —
  // 실제 어댑터의 doStart catch 가 하는 일이 바로 이 모양이다(codexAdapter.ts / claudeAdapter.ts)
  it('재시도 뒤에는 죽은 시도의 늦은 emit 이 새 세션으로 새지 않는다', async () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })
    const seen: ChatEvent[] = []
    manager.subscribe((_id, e) => seen.push(e))

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)

    await Promise.resolve() // 죽은 어댑터의 doStart catch 가 실제로 core.fail() 을 부르는 그 한 틱 늦은 시점처럼
    handles[0].emit({ type: 'error', message: 'stale: process ended' }) // 죽은 시도의 뒤늦은 말

    expect(seen.some((e) => e.type === 'error')).toBe(false) // 구독이 끊겨 아무 데도 안 닿는다

    // 그 사이 재시도(handles[1]) 자신의 이벤트는 여전히 정상적으로 닿는다 — 끊은 건 죽은 시도뿐이다
    handles[1].emit({ type: 'status', status: 'working' })
    expect(seen.some((e) => e.type === 'status')).toBe(true)
  })

  // "말했다는 것"을 알려면 pane 이 열려 있어야 하는데, 롤링 재시작에서는 main 이 알림을 낼 때 renderer
  // 가 아직 탭을 만드는 중이다 — 이벤트 스트림만으론 늦게 뜬 pane 이 못 본다. state() 가 그 알림을
  // 들고 있어야 한다(adapterCore.fail() 이 세우는 것과 같은 규칙: 알리는 게 아니라 기억).
  it('알림은 state() 에도 남아 늦게 뜬 pane 에도 닿는다', async () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)
    await flushPromises()

    expect(manager.state(info.id)?.notice).toBe('bypassed')

    // 다음 턴이 시작되면(send) 알림도 error 와 같은 자리에서 걷힌다
    await manager.send(info.id, 'hi')
    expect(manager.state(info.id)?.notice).toBeNull()
  })

  // Finding 7 (final review, carried over): 재시도의 첫 프롬프트는 respawnWithBypass 가 adapter.send 를
  // 직접 부른다 — manager.send() 를 거치지 않는다. 그 경로에서 시작된 턴이 working 으로 넘어가는 것은
  // CLI 자신의 status 이벤트로 오므로, manager.send() 가 하는 것과 같은 지움을 handleEvent 자신이
  // status:'working' 에서 해야 한다 — 렌더러의 foldChatEvent 가 하는 것과 같은 규칙.
  it('working 상태가 되면(send() 를 거치지 않고도) 알림이 걷힌다', async () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj', bypassSignal: 'path' })

    handles[0].emit({ type: 'exit', code: 8, errorDetail: null })
    manager.retryWithBypass(info.id)
    await flushPromises()
    expect(manager.state(info.id)?.notice).toBe('bypassed')

    // manager.send() 가 아니라, CLI 자신이 낸 status 이벤트가 여기 온다 — respawnWithBypass 의
    // initialPrompt 전송이 바로 이 모양이다(adapter.send 를 직접 부른다)
    handles[1].emit({ type: 'status', status: 'working' })
    expect(manager.state(info.id)?.notice).toBeNull()
  })
})

describe('ChatSessionManager.adopt', () => {
  it('a good note gives a running info and an adapter in adopt mode', () => {
    const { manager, handles } = setup()
    const proc = new FakeProc()
    proc.outlivesApp = true
    const info = manager.adopt({
      id: 'sess-1',
      proc,
      restore: {
        accountId: codexAccount.id,
        cwd: 'D:/proj',
        title: 'proj',
        threadId: 'th-2',
        rolloutPath: 'D:/r.jsonl',
        bypassPermissions: true,
        answered: ['req-1', 'req-2']
      },
      truncated: true
    })
    expect(info).toMatchObject({
      id: 'sess-1',
      accountId: codexAccount.id,
      cwd: 'D:/proj',
      status: 'running',
      title: 'proj',
      kind: 'chat',
      threadId: 'th-2',
      // Both come straight out of the note: the bypass box the session was started with, and the
      // codex-side id the scheduler and the rollout watcher key on.
      bypassPermissions: true,
      resumeSessionId: 'th-2'
    })
    expect(handles.at(-1)?.mode).toEqual({
      mode: 'adopt',
      threadId: 'th-2',
      rolloutPath: 'D:/r.jsonl',
      truncated: true,
      // The requests the previous app answered, for the Claude adapter's replay guard (ruling S3-7).
      answered: ['req-1', 'req-2']
    })
    expect(manager.list().map((s) => s.id)).toContain('sess-1')
    // No provider in the note (a pre-Task-4 restart) — falls back to codex.
    expect(handles.at(-1)?.provider).toBe('codex')
    expect(manager.state('sess-1')?.provider).toBe('codex')
  })

  it('an adopted Claude session answers the saved, filtered / rows; a note with none answers []', async () => {
    const { manager, handles } = setup()
    const base = { accountId: claudeAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'claude', threadId: 'th-9' }
    manager.adopt({
      id: 'sess-cmds',
      proc: new FakeProc(),
      restore: {
        ...base,
        slashCommands: [
          { name: 'compact', description: 'summarize', pluginPath: 'C:/secret' },
          { name: 'model', description: 'hidden: the composer owns it' },
          { name: '__internal' },
          'junk'
        ]
      },
      truncated: false
    })
    // The hand-off to the adapter: only name and description, hidden commands gone.
    expect(handles.at(-1)?.mode).toMatchObject({ mode: 'adopt', commands: [{ name: 'compact', description: 'summarize' }] })
    await expect(manager.listCommands('sess-cmds')).resolves.toEqual([{ name: 'compact', description: 'summarize' }])

    manager.adopt({ id: 'sess-none', proc: new FakeProc(), restore: base, truncated: false })
    expect(handles.at(-1)?.mode).toMatchObject({ mode: 'adopt', commands: [] })
    await expect(manager.listCommands('sess-none')).resolves.toEqual([])
  })

  it('a note with provider: claude adopts as claude', () => {
    const { manager, handles } = setup()
    const info = manager.adopt({
      id: 'sess-4',
      proc: new FakeProc(),
      restore: {
        accountId: claudeAccount.id,
        cwd: 'D:/proj',
        title: 'proj',
        provider: 'claude',
        threadId: 'th-9'
      },
      truncated: false
    })
    expect(info).toMatchObject({ id: 'sess-4', accountId: claudeAccount.id })
    expect(handles.at(-1)?.provider).toBe('claude')
    expect(manager.state('sess-4')?.provider).toBe('claude')
  })

  it('an answered list that is not a list of ids is read as none, rather than handed on as it stands', () => {
    const { manager, handles } = setup()
    manager.adopt({
      id: 'sess-5',
      proc: new FakeProc(),
      restore: { accountId: claudeAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'claude', answered: 'req-1' },
      truncated: false
    })
    expect(handles.at(-1)?.mode).toMatchObject({ answered: [] })
    manager.adopt({
      id: 'sess-6',
      proc: new FakeProc(),
      restore: { accountId: claudeAccount.id, cwd: 'D:/proj', title: 'proj', provider: 'claude', answered: ['req-1', 7] },
      truncated: false
    })
    expect(handles.at(-1)?.mode).toMatchObject({ answered: ['req-1'] })
  })

  it('a note with neither flag leaves them unset rather than guessing', () => {
    const { manager } = setup()
    const info = manager.adopt({
      id: 'sess-3',
      proc: new FakeProc(),
      restore: { accountId: codexAccount.id, cwd: 'D:/proj', title: 'proj' },
      truncated: false
    })
    expect(info?.bypassPermissions).toBeUndefined()
    expect(info?.resumeSessionId).toBeUndefined()
  })

  it('a note without cwd gives null', () => {
    const { manager } = setup()
    const proc = new FakeProc()
    const info = manager.adopt({
      id: 'sess-2',
      proc,
      restore: { accountId: codexAccount.id, title: 'proj' },
      truncated: false
    })
    expect(info).toBeNull()
    expect(manager.has('sess-2')).toBe(false)
  })

  it('a note without accountId or title also gives null', () => {
    const { manager } = setup()
    expect(manager.adopt({ id: 'x', proc: new FakeProc(), restore: { cwd: 'D:/p', title: 't' }, truncated: false })).toBeNull()
    expect(manager.adopt({ id: 'y', proc: new FakeProc(), restore: { accountId: 'a', cwd: 'D:/p' }, truncated: false })).toBeNull()
  })

  it('adopt restores slackNotify, rollAccountIds and rollPrompt from the note, and ignores malformed ones', () => {
    const { manager } = setup()
    const info = manager.adopt({
      id: 'x',
      proc: new FakeProc(),
      truncated: false,
      restore: { accountId: 'acc', cwd: 'D:/p', title: 't', provider: 'codex', slackNotify: true, rollAccountIds: ['a1', 7], rollPrompt: 'go' }
    })!
    expect(info.slackNotify).toBe(true)
    expect(info.rollPrompt).toBe('go')
    expect(info).not.toHaveProperty('rollAccountIds') // one non-string element: the whole chain is dropped, never guessed
    const clean = manager.adopt({
      id: 'y',
      proc: new FakeProc(),
      truncated: false,
      restore: { accountId: 'acc', cwd: 'D:/p', title: 't', provider: 'codex', rollAccountIds: ['a1', 'a2'] }
    })!
    expect(clean.rollAccountIds).toEqual(['a1', 'a2'])
    expect(clean).not.toHaveProperty('slackNotify')
  })
})

describe('runningAppOwned / runningOutlivingApp', () => {
  it('splits running sessions by proc.outlivesApp', () => {
    const { manager, spawned } = setup()
    const a = manager.spawn({ account: codexAccount, cwd: 'D:/a' })
    const b = manager.spawn({ account: codexAccount, cwd: 'D:/b' })
    spawned[0].proc.outlivesApp = true
    spawned[1].proc.outlivesApp = false
    expect(manager.runningOutlivingApp().map((s) => s.id)).toEqual([a.id])
    expect(manager.runningAppOwned().map((s) => s.id)).toEqual([b.id])
  })

  it('excludes exited sessions from both', () => {
    const { manager, handles, spawned } = setup()
    const a = manager.spawn({ account: codexAccount, cwd: 'D:/a' })
    // A line first — a line-less exit this fast is the death Task 7's bypass retry is for, and this
    // test is about running/exited bookkeeping, not that.
    spawned[0].proc.feed('{"jsonrpc":"2.0"}')
    handles[0].emit({ type: 'exit', code: 0, errorDetail: null })
    expect(manager.runningAppOwned().map((s) => s.id)).not.toContain(a.id)
    expect(manager.runningOutlivingApp().map((s) => s.id)).not.toContain(a.id)
  })
})

describe('rename / state / has / kill', () => {
  it('rename writes the note and returns the title', () => {
    const { manager, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    expect(manager.rename(info.id, 'New title')).toBe('New title')
    expect(spawned[0].proc.notes).toEqual([{ title: 'New title' }])
    expect(manager.info(info.id)?.title).toBe('New title')
  })

  it('rename on an unknown id returns null', () => {
    const { manager } = setup()
    expect(manager.rename('nope', 'x')).toBeNull()
  })

  it('state(id) reports outlivesApp from the proc, live', () => {
    const { manager, spawned } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    expect(manager.state(info.id)?.outlivesApp).toBe(false)
    spawned[0].proc.outlivesApp = true
    expect(manager.state(info.id)?.outlivesApp).toBe(true)
  })

  it('state(id) on an unknown id is null', () => {
    const { manager } = setup()
    expect(manager.state('nope')).toBeNull()
  })

  it('has(id) reflects whether the session exists', () => {
    const { manager } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    expect(manager.has(info.id)).toBe(true)
    expect(manager.has('nope')).toBe(false)
  })

  it('kill delegates to adapter.kill(); unknown id is a no-op', () => {
    const { manager, handles } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    manager.kill(info.id)
    expect(handles[0].killCalls).toBe(1)
    expect(() => manager.kill('nope')).not.toThrow()
  })
})

describe('command delegation', () => {
  it('send/interrupt/answer/setModel/setPlanMode/listModels reach the adapter for a known id', async () => {
    const { manager } = setup()
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/proj' })
    await expect(manager.send(info.id, 'hi')).resolves.toBeUndefined()
    await expect(manager.interrupt(info.id)).resolves.toBeUndefined()
    const answer: ChatAnswer = { kind: 'approval', decision: 'accept' }
    await expect(manager.answer(info.id, 'req-1', answer)).resolves.toBeUndefined()
    await expect(manager.setModel(info.id, 'gpt-5', null)).resolves.toBeUndefined()
    await expect(manager.setPermissionMode(info.id, 'plan')).resolves.toBeUndefined()
    await expect(manager.listPermissionModes(info.id)).resolves.toEqual([])
    await expect(manager.listModels(info.id)).resolves.toEqual([])
  })

  it('command methods no-op for an unknown id rather than throw', async () => {
    const { manager } = setup()
    await expect(manager.send('nope', 'hi')).resolves.toBeUndefined()
    await expect(manager.interrupt('nope')).resolves.toBeUndefined()
    await expect(manager.listModels('nope')).resolves.toEqual([])
  })
})

describe('ChatSessionManager — what a takeover reads (chat takeover Task 2)', () => {
  it('writes the unattended policy into every note, hold by default', () => {
    const { manager, spawned } = setup()
    manager.spawn({ account: claudeAccount, cwd: 'D:/p' })
    manager.spawn({ account: claudeAccount, cwd: 'D:/p', unattendedPermission: 'deny-after-60s' })
    expect(spawned[0].opts.meta?.restore.unattendedPermission).toBe('hold')
    expect(spawned[1].opts.meta?.restore.unattendedPermission).toBe('deny-after-60s')
  })

  it('writes the chosen model at spawn and on every pick', async () => {
    const { manager, spawned } = setup()
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/p', model: 'opus' })
    expect(spawned[0].opts.meta?.restore.chosenModel).toBe('opus')
    await manager.setModel(info.id, 'sonnet', null)
    expect(spawned[0].proc.notes).toContainEqual({ chosenModel: 'sonnet', chosenEffort: null })
  })

  it('carries a roll extra into the note: rolledFrom, the snapshot, the mark', () => {
    const { manager, spawned } = setup()
    const roll = { v: 1 } as never
    manager.spawn({ account: claudeAccount, cwd: 'D:/p', restoreExtra: { rolledFrom: 'old', roll, rolledBy: 'host' } })
    expect(spawned[0].opts.meta?.restore).toMatchObject({ rolledFrom: 'old', roll, rolledBy: 'host' })
  })

  it('marks the carry-on sent before it writes the turn (P4)', async () => {
    const order: string[] = []
    const factory: ProcFactory = () => {
      const p = new FakeProc()
      p.remember = (patch) => order.push(`note ${JSON.stringify(patch)}`)
      return p
    }
    const createAdapter: NonNullable<ChatManagerDeps['createAdapter']> = (a) => {
      a.proc.onLine(() => {})
      return {
        start: () => Promise.resolve(),
        send: (text) => { order.push(`send ${text}`); return Promise.resolve() },
        interrupt: () => Promise.resolve(), answer: () => Promise.resolve(), setModel: () => Promise.resolve(),
        setPermissionMode: () => Promise.resolve(), listPermissionModes: () => Promise.resolve([]),
        listModels: () => Promise.resolve([]), state: () => ({}) as ChatState, on: () => () => {}, kill: () => {}
      }
    }
    const manager = new ChatSessionManager({ linkLook: null, factory, descriptors: makeDescriptors('win32'), homeDir: 'C:\\Users\\tester', platform: 'win32', version: '1.0.0', log: () => {}, createAdapter })
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/p', initialPrompt: 'carry on' })
    await manager.started(info.id)
    expect(order).toEqual(['note {"carrySent":true}', 'send carry on'])
  })

  // Task 3 review, Important 3: a proc whose handle says it may not write (the Host's, while an app
  // holds it) gets neither the mark nor the turn, so the real writer still sends the carry-on once.
  it('neither marks nor sends the carry-on through a proc that may not write (P4)', async () => {
    const order: string[] = []
    const factory: ProcFactory = () => {
      const p = new FakeProc()
      p.remember = (patch) => order.push(`note ${JSON.stringify(patch)}`)
      Object.assign(p, { mayWrite: () => false })
      return p
    }
    const createAdapter: NonNullable<ChatManagerDeps['createAdapter']> = (a) => {
      a.proc.onLine(() => {})
      return {
        start: () => Promise.resolve(),
        send: (text) => { order.push(`send ${text}`); return Promise.resolve() },
        interrupt: () => Promise.resolve(), answer: () => Promise.resolve(), setModel: () => Promise.resolve(),
        setPermissionMode: () => Promise.resolve(), listPermissionModes: () => Promise.resolve([]),
        listModels: () => Promise.resolve([]), state: () => ({}) as ChatState, on: () => () => {}, kill: () => {}
      }
    }
    const logs: string[] = []
    const manager = new ChatSessionManager({ linkLook: null, factory, descriptors: makeDescriptors('win32'), homeDir: 'C:\\Users\\tester', platform: 'win32', version: '1.0.0', log: (m) => logs.push(m), createAdapter })
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/p', initialPrompt: 'carry on' })
    await manager.started(info.id)
    expect(order).toEqual([])
    expect(logs.some((l) => l.includes('carry-on') && l.includes(info.id))).toBe(true)
  })

  it('records the carry-on and that it is unsent in the new note', () => {
    const { manager, spawned } = setup()
    manager.spawn({ account: claudeAccount, cwd: 'D:/p', initialPrompt: 'carry on' })
    expect(spawned[0].opts.meta?.restore).toMatchObject({ carryOn: 'carry on', carrySent: false })
  })

  it('writes hostStarting when asked, and started() settles even when start rejects', async () => {
    const { manager, spawned } = setup('win32', true)
    const info = manager.spawn({ account: codexAccount, cwd: 'D:/p', hostStarting: true })
    expect(spawned[0].opts.meta?.restore.hostStarting).toBe(true)
    await expect(manager.started(info.id)).resolves.toBeUndefined()
  })

  it('adopts the chosen model and the policy back from the note (P14)', () => {
    const { manager } = setup()
    const info = manager.adopt({
      id: 'c1', proc: new FakeProc(), truncated: false,
      restore: { accountId: 'acc-cl', cwd: 'D:/p', title: 't', provider: 'claude', chosenModel: 'opus', unattendedPermission: 'deny-after-60s' }
    })
    expect(info?.kind).toBe('chat')
    expect(manager.chosenModelOf('c1')).toBe('opus')
    expect(manager.unattendedOf('c1')).toBe('deny-after-60s')
    expect(manager.state('c1')?.unattendedPermission).toBe('deny-after-60s')
  })

  it('sets the policy, writes it, and refuses an unknown id', () => {
    const { manager, spawned } = setup()
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/p' })
    expect(manager.setUnattendedPermission(info.id, 'deny-after-60s')).toBe(true)
    expect(spawned[0].proc.notes).toContainEqual({ unattendedPermission: 'deny-after-60s' })
    expect(manager.setUnattendedPermission('nope', 'hold')).toBe(false)
    expect(manager.unattendedOf(undefined)).toBe('hold')
  })

  it('hands out every open request, and forgets a session', () => {
    const { manager } = setup()
    const info = manager.spawn({ account: claudeAccount, cwd: 'D:/p' })
    expect(manager.pendingOf(info.id)).toEqual([])
    manager.forget(info.id)
    expect(manager.has(info.id)).toBe(false)
    expect(manager.pendingOf(info.id)).toEqual([])
  })

  it('builds the child env from baseEnv when one is given', () => {
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const manager = new ChatSessionManager({ linkLook: null, factory, descriptors: makeDescriptors('win32'), homeDir: 'C:\\Users\\tester', platform: 'win32', version: '1', log: () => {}, baseEnv: { ONLY_HERE: '1' }, createAdapter: makeAdapterFactory().createAdapter })
    manager.spawn({ account: claudeAccount, cwd: 'D:/p' })
    expect(factory.mock.calls[0][2].env.ONLY_HERE).toBe('1')
  })

  // Agent Control Plane release 1 (design §4.5): a chat session gets the shared extensions a terminal one does
  it('adds the shared capabilities’ arguments and environment, and nothing without them', () => {
    const caps = {
      context: { kind: 'implicit' as const, accounts: ['acc-cl'], policyMode: 'compatibility' as const, executionMode: 'managed' as const },
      args: ['--mcp-config', 'C:/p/claude-1.json'],
      env: { LINEAR_API_KEY: 'secret-in-env' },
      given: ['linear'],
      gatewayGrant: ['mcp-linear'],
      skipped: []
    }
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const deps = { factory, descriptors: makeDescriptors('linux'), homeDir: '/home/t', platform: 'linux' as const, version: '1', log: () => {}, createAdapter: makeAdapterFactory().createAdapter, linkLook: null }
    new ChatSessionManager({ ...deps, capabilities: { get: () => caps, refresh: async () => {} } }).spawn({ account: claudeAccount, cwd: '/p' })
    new ChatSessionManager(deps).spawn({ account: claudeAccount, cwd: '/p' })
    expect(factory.mock.calls[0][1].slice(-2)).toEqual(['--mcp-config', 'C:/p/claude-1.json'])
    expect(factory.mock.calls[0][2].env.LINEAR_API_KEY).toBe('secret-in-env')
    expect(factory.mock.calls[0][2].env.ASTERA_GATEWAY_GRANT).toBe('mcp-linear')
    expect(factory.mock.calls[0][2].env.ASTERA_GATEWAY_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Every session has a workload token; this one has no shared server, so its grant is empty.
    expect(factory.mock.calls[1][2].env.ASTERA_GATEWAY_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(factory.mock.calls[1][2].env.ASTERA_GATEWAY_GRANT).toBe('')
    expect(factory.mock.calls[1][1]).not.toContain('--mcp-config')
    expect(factory.mock.calls[1][2].env.LINEAR_API_KEY).toBeUndefined()
  })

  // The user's ruling of 2026-12-29: a profile that asks wins over the person's own defaultMode in Claude's settings
  it('starts a Claude chat whose agent profile asks in the mode that asks', () => {
    const start = (permission: 'ask' | 'inherit', bypassPermissions: boolean): string[] => {
      const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
      const context = { kind: 'explicit' as const, id: 'ap_1', displayName: 'P', accounts: ['acc-cl'], mcpExclude: [], permission, policyMode: 'compatibility' as const, executionMode: 'managed' as const }
      const capabilities = { get: () => ({ context, args: [], env: {}, given: [], gatewayGrant: [], skipped: [] }), refresh: async () => {} }
      new ChatSessionManager({ factory, descriptors: makeDescriptors('linux'), homeDir: '/home/t', platform: 'linux', version: '1', log: () => {}, createAdapter: makeAdapterFactory().createAdapter, linkLook: null, capabilities })
        .spawn({ account: claudeAccount, cwd: '/p', agentProfileId: 'ap_1', bypassPermissions })
      return factory.mock.calls[0][1]
    }
    expect(start('ask', false).slice(-2)).toEqual(['--permission-mode', 'default'])
    expect(start('ask', true).filter((a) => a === '--permission-mode')).toHaveLength(1)
    expect(start('inherit', false)).not.toContain('--permission-mode')
  })

  it('reads the capabilities resolved for the session’s agent profile', () => {
    const seen: Array<string | undefined> = []
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const deps = { factory, descriptors: makeDescriptors('linux'), homeDir: '/home/t', platform: 'linux' as const, version: '1', log: () => {}, createAdapter: makeAdapterFactory().createAdapter, linkLook: null }
    const manager = new ChatSessionManager({ ...deps, capabilities: { get: (_a, id) => { seen.push(id); return null }, refresh: async () => {} } })
    manager.spawn({ account: claudeAccount, cwd: '/p', agentProfileId: 'ap_1' })
    manager.spawn({ account: claudeAccount, cwd: '/p' })
    expect(seen).toEqual(['ap_1', undefined])
  })

  // Observe mode (Review Focus 1): the note says whether the session was started observed, which is what the Host's
  // recorder asks before it keeps one of its calls; a session started in compatibility stays unobserved for life.
  it('marks the note of a session started while the mode is observe, and only then', () => {
    const caps = (policyMode: 'compatibility' | 'observe') => ({
      context: { kind: 'implicit' as const, accounts: ['acc-cl'], policyMode, executionMode: 'managed' as const },
      args: [], env: {}, given: [], gatewayGrant: [], skipped: []
    })
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const deps = { factory, descriptors: makeDescriptors('linux'), homeDir: '/home/t', platform: 'linux' as const, version: '1', log: () => {}, createAdapter: makeAdapterFactory().createAdapter, linkLook: null }
    new ChatSessionManager({ ...deps, capabilities: { get: () => caps('observe'), refresh: async () => {} } }).spawn({ account: claudeAccount, cwd: '/p' })
    new ChatSessionManager({ ...deps, capabilities: { get: () => caps('compatibility'), refresh: async () => {} } }).spawn({ account: claudeAccount, cwd: '/p' })
    new ChatSessionManager(deps).spawn({ account: claudeAccount, cwd: '/p' })
    expect(factory.mock.calls[0][2].meta?.restore).toMatchObject({ observed: true })
    expect(factory.mock.calls[1][2].meta?.restore).not.toHaveProperty('observed')
    expect(factory.mock.calls[2][2].meta?.restore).not.toHaveProperty('observed')
  })
})

// Enforce (enforce design §5, E5): a Claude chat started in Enforce gets the blocking hook through --settings, and does
// not start without it
describe('Enforce in chat sessions', () => {
  const caps = (policyMode: 'compatibility' | 'observe' | 'enforce') => ({
    context: { kind: 'implicit' as const, accounts: ['acc-cl'], policyMode, executionMode: 'managed' as const },
    args: [], env: {}, given: [], gatewayGrant: [], skipped: []
  })
  const make = (policyMode: 'compatibility' | 'observe' | 'enforce', args: string[] | null, blocker: string | null = null, kinds: unknown[] = []) => {
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const adapters = makeAdapterFactory()
    const deps = {
      factory, descriptors: makeDescriptors('linux'), homeDir: '/home/t', platform: 'linux' as const, version: '1', log: () => {}, linkLook: null,
      createAdapter: adapters.createAdapter,
      capabilities: { get: () => caps(policyMode), refresh: async () => {} },
      enforce: { args: () => args, blocker: (p: 'claude' | 'codex', kind: 'terminal' | 'chat') => (kinds.push([p, kind]), blocker) }
    }
    return { factory, handles: adapters.handles, manager: new ChatSessionManager(deps) }
  }

  it('a Claude chat started in enforce gets the chat enforce settings and is marked enforced', () => {
    const { factory, manager } = make('enforce', ['--settings', '/p/astera-enforce-chat-settings.json'])
    manager.spawn({ account: claudeAccount, cwd: '/p' })
    const argv = factory.mock.calls[0][1]
    expect(argv.slice(argv.indexOf('--settings'), argv.indexOf('--settings') + 2)).toEqual(['--settings', '/p/astera-enforce-chat-settings.json'])
    expect(factory.mock.calls[0][2].meta?.restore).toMatchObject({ observed: true, enforced: true })
    const o = make('observe', ['--settings', '/p/x.json'])
    o.manager.spawn({ account: claudeAccount, cwd: '/p' })
    expect(o.factory.mock.calls[0][1]).not.toContain('--settings')
    expect(o.factory.mock.calls[0][2].meta?.restore).not.toHaveProperty('enforced')
  })

  it('a Codex chat started in enforce gets the hook args on app-server', () => {
    const { factory, manager } = make('enforce', ['-c', 'hooks.PreToolUse=[x]'])
    manager.spawn({ account: codexAccount, cwd: '/p' })
    const argv = factory.mock.calls[0][1]
    expect(argv.slice(argv.indexOf('app-server'), argv.indexOf('app-server') + 3)).toEqual(['app-server', '-c', 'hooks.PreToolUse=[x]'])
    expect(factory.mock.calls[0][2].meta?.restore).toMatchObject({ observed: true, enforced: true })
  })

  it('a chat started in enforce on an older CLI is refused with the reason', () => {
    const kinds: unknown[] = []
    const { factory, manager } = make('enforce', ['--settings', '/p/x.json'], 'ENFORCE_UNAVAILABLE: cli-too-old claude 2.1.300 2.1.306', kinds)
    expect(() => manager.spawn({ account: claudeAccount, cwd: '/p' })).toThrow('ENFORCE_UNAVAILABLE: cli-too-old claude 2.1.300 2.1.306')
    expect(factory).not.toHaveBeenCalled()
    expect(kinds).toEqual([['claude', 'chat']])
  })

  it('a chat started in enforce without the hook is refused', () => {
    const { factory, manager } = make('enforce', null)
    expect(() => manager.spawn({ account: claudeAccount, cwd: '/p' })).toThrow(/^ENFORCE_UNAVAILABLE: no-interpreter/)
    expect(factory).not.toHaveBeenCalled()
  })
})

describe('ChatSessionManager.sendCarryOn — the app sends a carry-on the Host left (final review I1)', () => {
  /** An adapter whose send writes one line to the proc, or none when `refuse` says so. */
  const writingAdapter = (order: string[], refuse = false): NonNullable<ChatManagerDeps['createAdapter']> => (a) => {
    a.proc.onLine(() => {})
    return {
      start: () => Promise.resolve(),
      send: (text) => {
        if (refuse) return Promise.reject(new Error('no active thread'))
        a.proc.write(`turn ${text}`)
        return Promise.resolve()
      },
      interrupt: () => Promise.resolve(), answer: () => Promise.resolve(), setModel: () => Promise.resolve(),
      setPermissionMode: () => Promise.resolve(), listPermissionModes: () => Promise.resolve([]),
      listModels: () => Promise.resolve([]), state: () => ({}) as ChatState, on: () => () => {}, kill: () => { order.push('kill') }
    }
  }
  const carrying = (over: Record<string, unknown> = {}) => ({
    accountId: 'acc-cl', cwd: 'D:/p', title: 't', provider: 'claude', threadId: 'th', unattendedPermission: 'hold',
    rolledBy: 'host', carryOn: 'carry on', carrySent: false, ...over
  })
  const build = (order: string[], refuse = false) => {
    const proc = new FakeProc()
    proc.remember = (patch) => order.push(`note ${JSON.stringify(patch)}`)
    const realWrite = proc.write.bind(proc)
    proc.write = (line) => { order.push(`write ${line}`); realWrite(line) }
    const logs: string[] = []
    const manager = new ChatSessionManager({ linkLook: null, factory: () => new FakeProc(), descriptors: makeDescriptors('win32'), homeDir: path.join('home', 'tester'), platform: 'win32', version: '1.0.0', log: (m) => logs.push(m), createAdapter: writingAdapter(order, refuse) })
    return { proc, manager, logs }
  }

  it('sends an adopted note\'s unsent carry-on exactly once, marked sent before the write', async () => {
    const order: string[] = []
    const { proc, manager } = build(order)
    manager.adopt({ id: 'c1', proc, restore: carrying(), truncated: false })
    expect(manager.sendCarryOn('c1')).toBe(true)
    expect(manager.sendCarryOn('c1')).toBe(false)
    await Promise.resolve()
    expect(order).toEqual(['note {"carrySent":true}', 'write turn carry on'])
  })

  it('takes the mark back when nothing reached the proc, for the next writer', async () => {
    const order: string[] = []
    const { proc, manager, logs } = build(order, true)
    manager.adopt({ id: 'c1', proc, restore: carrying(), truncated: false })
    expect(manager.sendCarryOn('c1')).toBe(false)
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['note {"carrySent":true}', 'note {"carrySent":false}'])
    expect(logs.join(' ')).toMatch(/carry-on/)
  })

  it.each([
    ['already sent', { carrySent: true }],
    ['still being started by the Host', { hostStarting: true }],
    ['carrying none', { carryOn: undefined }]
  ])('sends nothing for a note %s', (_why, over) => {
    const order: string[] = []
    const { proc, manager } = build(order)
    manager.adopt({ id: 'c1', proc, restore: carrying(over), truncated: false })
    expect(manager.sendCarryOn('c1')).toBe(false)
    expect(order).toEqual([])
  })

  it('sends nothing through a proc that may not write, and nothing for an unknown id', () => {
    const order: string[] = []
    const { proc, manager } = build(order)
    Object.assign(proc, { mayWrite: () => false })
    manager.adopt({ id: 'c1', proc, restore: carrying(), truncated: false })
    expect(manager.sendCarryOn('c1')).toBe(false)
    expect(manager.sendCarryOn('nope')).toBe(false)
    expect(order).toEqual([])
  })
})

describe('ChatSessionManager.spawn — the session id in the CLI env (final review I3)', () => {
  // `astera chats answer` refuses a caller inside an agent session by ASTERA_SESSION, which a chat CLI
  // did not get: a pty session gets it (core/sessions/manager.ts), and cliEnvFor strips an inherited one.
  it('sets ASTERA_SESSION to the new session id, over an inherited one', () => {
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const manager = new ChatSessionManager({ linkLook: null, factory, descriptors: makeDescriptors('win32'), homeDir: path.join('home', 'tester'), platform: 'win32', version: '1', log: () => {}, baseEnv: { ASTERA_SESSION: 'someone-else' }, createAdapter: makeAdapterFactory().createAdapter })
    const claude = manager.spawn({ account: claudeAccount, cwd: 'D:/p' })
    const codex = manager.spawn({ account: codexAccount, cwd: 'D:/p' })
    expect(factory.mock.calls[0][2].env.ASTERA_SESSION).toBe(claude.id)
    expect(factory.mock.calls[1][2].env.ASTERA_SESSION).toBe(codex.id)
  })
})

// Observe deferred fix round 2, Important a: the Host tells a person's prompt by the line that carries it, so only the
// turn a person's send writes goes out marked; the carry-on, an answer and every other line do not
describe('ChatSessionManager.send — a person’s turn is written marked', () => {
  const marking = (): NonNullable<ChatManagerDeps['createAdapter']> => (a) => {
    a.proc.onLine(() => {})
    return {
      start: () => Promise.resolve(),
      send: (text) => {
        a.proc.write(`turn ${text}`)
        return Promise.resolve()
      },
      interrupt: () => Promise.resolve(),
      answer: () => {
        a.proc.write('answer')
        return Promise.resolve()
      },
      setModel: () => Promise.resolve(),
      setPermissionMode: () => Promise.resolve(),
      listPermissionModes: () => Promise.resolve([]),
      listModels: () => Promise.resolve([]),
      state: () => ({}) as ChatState,
      on: () => () => {},
      kill: () => {}
    }
  }
  it('marks the line a person’s send writes, and no other', async () => {
    const proc = new FakeProc()
    const by: Array<[string, unknown]> = []
    proc.write = (line: string, mark?: { person: true }) => void by.push([line, mark])
    const manager = new ChatSessionManager({ linkLook: null, factory: () => new FakeProc(), descriptors: makeDescriptors('win32'), homeDir: path.join('home', 'tester'), platform: 'win32', version: '1.0.0', log: () => {}, createAdapter: marking() })
    manager.adopt({ id: 'c1', proc, restore: { accountId: 'acc-cl', cwd: 'D:/p', title: 't', provider: 'claude', threadId: 'th' }, truncated: false })
    await manager.send('c1', 'from a person', { person: true })
    await manager.send('c1', 'from a schedule')
    await manager.answer('c1', 'r1', { kind: 'approval', decision: 'accept' })
    expect(by).toEqual([
      ['turn from a person', { person: true }],
      ['turn from a schedule', undefined],
      ['answer', undefined]
    ])
  })
})

// The Credentials list (credentials design §5): a chat session loses what the list hides, as a terminal one does, before
// Astera adds its own variables.
describe('credentials hiding', () => {
  // The hiding makes the empty locations it hands a session, so they go in a temp folder of the test's own, not at the
  // root of the drive (or, off Windows, a root nobody may write)
  let empty = ''
  beforeEach(() => {
    empty = path.join(mkdtempSync(path.join(os.tmpdir(), 'astera-chat-hiding-')), 'gh')
  })
  afterEach(() => rmSync(path.dirname(empty), { recursive: true, force: true }))

  it('a chat session started after an entry is on has none of its variables, and keeps what Astera plants', () => {
    const asked: [string, string | undefined][] = []
    const factory = vi.fn((_f: string, _a: string[], _o: ProcSpawnOptions) => new FakeProc())
    const deps = {
      factory,
      linkLook: null,
      descriptors: makeDescriptors('linux'),
      homeDir: '/home/t',
      platform: 'linux' as const,
      version: '1',
      log: () => {},
      createAdapter: makeAdapterFactory().createAdapter,
      baseEnv: { PATH: '/bin', GH_TOKEN: 'inherited', KEEP: 'k' },
      hiding: {
        get: (cwd: string, sessionId?: string) => (asked.push([cwd, sessionId]), { remove: ['GH_TOKEN', 'ASTERA_SESSION'], set: { GH_CONFIG_DIR: empty } }),
        damaged: () => false
      }
    }
    const info = new ChatSessionManager(deps).spawn({ account: claudeAccount, cwd: '/p' })
    // Final review I3: the session's id names its own empty locations
    expect(asked).toEqual([['/p', info.id]])
    const env = factory.mock.calls[0][2].env
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.GH_CONFIG_DIR).toBe(empty)
    expect(env.KEEP).toBe('k')
    expect(env.ASTERA_SESSION).toBe(info.id)
  })
})

// The sandbox (sandbox design §6): a sandboxed profile's Codex chat runs its app-server with the same permission profile
// a terminal session gets, minus the TUI's `-a never` (the thread's approvalPolicy carries it), as Task 2 measured
// (inventory §23). A chat without it starts with exactly today's arguments and parameters.
describe('ChatSessionManager — the sandbox (sandbox design §6)', () => {
  const dirs: string[] = []
  beforeEach(() => {
    vi.stubEnv('PATH', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const repo = (): string => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'astera-chat-sbx-'))
    dirs.push(root)
    mkdirSync(path.join(root, '.git'))
    return root
  }
  const HOME = { linux: '/home/t', win32: 'C:\\Users\\t' } as const
  const BASE = {
    linux: { PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
    win32: { Path: 'C:\\Windows', APPDATA: 'C:\\Users\\t\\AppData\\Roaming' }
  } as const
  type Ready = NonNullable<ChatManagerDeps['codexWindowsReady']>
  const rig = (platform: 'linux' | 'win32', o: { ready?: Ready; layouts?: PreparedLayouts; noDaemon?: boolean; hostSocketDir?: string | null; codex?: string | null; excludes?: ChatManagerDeps['codexExcludes']; appKeyFile?: string; readOnly?: readonly string[]; agentLogins?: ChatManagerDeps['agentLogins']; linkLook?: ChatManagerDeps['linkLook']; elevatedDefault?: ChatManagerDeps['codexElevatedDefault']; caps?: SessionCapabilities } = {}) => {
    const spawned: Array<{ file: string; args: string[]; opts: ProcSpawnOptions; proc: FakeProc }> = []
    const { createAdapter, handles } = makeAdapterFactory()
    const manager = new ChatSessionManager({ linkLook: o.linkLook ?? null,
      factory: (file, args, opts) => {
        const proc = new FakeProc()
        spawned.push({ file, args, opts, proc })
        return proc
      },
      // A codex that takes --no-daemon unless a case says otherwise: the real probe runs the codex on this machine
      descriptors: makeDescriptors(platform, HOME[platform], undefined, Object.assign(() => o.noDaemon ?? true, { warm: async () => {} })),
      homeDir: HOME[platform],
      platform,
      version: '1.0.0',
      log: () => {},
      createAdapter,
      baseEnv: { ...BASE[platform] },
      codexWindowsReady: o.ready ?? (async () => 'ready'),
      ...(o.layouts ? { sandboxLayouts: o.layouts } : {}),
      ...(o.hostSocketDir !== undefined ? { hostSocketDir: o.hostSocketDir } : {}),
      ...(o.excludes ? { codexExcludes: o.excludes } : {}),
      ...(o.appKeyFile ? { appKeyFile: o.appKeyFile } : {}),
      ...(o.readOnly ? { readOnly: o.readOnly } : {}),
      ...(o.agentLogins ? { agentLogins: o.agentLogins } : {}),
      ...(o.elevatedDefault ? { codexElevatedDefault: o.elevatedDefault } : {}),
      ...(o.caps ? { capabilities: { get: () => o.caps ?? null, refresh: async () => {} } } : {}),
      // codex 0.160.0, the floor, unless a case says otherwise
      codexVersion: Object.assign(() => ('codex' in o ? o.codex : '0.160.0'), { warm: async () => {} })
    })
    return { manager, spawned, handles }
  }
  /** What the builders give for this folder, from the chat's own environment and home, without `-a never`. */
  const expected = async (platform: 'linux' | 'win32', cwd: string) => {
    const layout = await gitLayoutOf(cwd)
    const env: Record<string, string> = { ...BASE[platform] }
    const denied = [...sensitiveLocations(platform, env, HOME[platform]), ...credentialStoreDenies(platform, env, HOME[platform])]
    const args = codexSandboxArgs({ platform, layout, denied, readOnly: [] })
    expect(args.slice(0, 2)).toEqual(['-a', 'never'])
    return { args: args.slice(2), env: codexSandboxEnv({ platform, layout, tmpDir: os.tmpdir() }) }
  }

  it("a sandboxed chat's app-server gets the profile's -c and the npm cache", async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const cwd = repo()
      const { manager, spawned, handles } = rig(platform)
      await manager.prepare({ account: codexAccount, cwd, sandbox: true })
      const info = manager.spawn({ account: codexAccount, cwd, sandbox: true, bypassPermissions: true })
      const want = await expected(platform, cwd)
      expect(spawned[0].args, platform).toEqual(['app-server', ...want.args])
      expect(spawned[0].args).not.toContain('-a')
      if (platform === 'win32') expect(spawned[0].args).toContain('windows.sandbox="elevated"')
      const env = spawned[0].opts.env
      expect(env.npm_config_cache).toBe(npmCacheOf(os.tmpdir()))
      expect(env).toMatchObject(want.env)
      // The thread names the profile and never asks: the sandbox stands where the bypass would
      expect(handles[0].startCalls).toEqual([{ cwd, resumeThreadId: undefined, bypass: true, sandbox: true }])
      // Marked in the info and the note, which a Host handing the session back and a roll read
      expect(info.sandboxed).toBe(true)
      expect(info.sandboxKind, platform).toBe('sandbox')
      expect(spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
      expect(chatInfoFromNote({ kind: 'chat', id: info.id, restore: spawned[0].opts.meta!.restore! })).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
      // win32: a missing config.worktree is made first, as for a terminal session; on every OS the commondir and modules
      expect(existsSync(path.join(cwd, '.git', 'config.worktree'))).toBe(platform === 'win32')
      expect(readFileSync(path.join(cwd, '.git', 'commondir'), 'utf8'), platform).toBe('.\n')
      expect(existsSync(path.join(cwd, '.git', 'modules')), platform).toBe(true)
    }
  })

  // The Mac check (check 12b): a sandboxed chat's thread never asks (approvalPolicy never), so Codex refused every tool call
  // of its shared servers; the bypass it stands for approves them
  it("a sandboxed chat approves its shared servers' tools, and a chat outside the sandbox is left as it was", async () => {
    const caps: SessionCapabilities = {
      context: { kind: 'implicit', accounts: [codexAccount.id], policyMode: 'compatibility', executionMode: 'managed' },
      args: ['-c', "mcp_servers.docs.url='http://127.0.0.1:1/mcp/docs'"],
      env: {},
      given: ['docs'],
      gatewayGrant: [],
      skipped: []
    }
    const approve = "mcp_servers.docs.default_tools_approval_mode='approve'"
    const cwd = repo()
    const sandboxed = rig('linux', { caps })
    await sandboxed.manager.prepare({ account: codexAccount, cwd, sandbox: true })
    sandboxed.manager.spawn({ account: codexAccount, cwd, sandbox: true, bypassPermissions: true })
    const args = sandboxed.spawned[0].args
    expect(args[args.indexOf(approve) - 1]).toBe('-c')
    const plain = rig('linux', { caps })
    plain.manager.spawn({ account: codexAccount, cwd, bypassPermissions: true })
    expect(plain.spawned[0].args).not.toContain(approve)
  })

  // Final review I2: a chat's app-server is held to the same codex floor as a terminal session, at the prepare and the spawn
  it('a sandboxed chat needs codex 0.160.0 or later', async () => {
    const cwd = repo()
    const old = rig('linux', { codex: '0.159.0' })
    await expect(old.manager.prepare({ account: codexAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: cli-too-old codex 0\.159\.0 0\.160\.0$/)
    expect(() => old.manager.spawn({ account: codexAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: /)
    expect(old.spawned).toHaveLength(0)
    const unknown = rig('linux', { codex: null })
    await expect(unknown.manager.prepare({ account: codexAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: cli-version-unknown codex$/)
  })

  // Final fix pass (C2): as a terminal session's, the profile denies the folder the Host's socket is in on Linux
  it("a sandboxed chat's profile denies the folder of the Host's socket", async () => {
    const cwd = repo()
    const { manager, spawned } = rig('linux', { hostSocketDir: '/tmp/astera-host-0123456789ab-v4' })
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(spawned[0].args.find((a) => a.startsWith('permissions='))).toContain('"/tmp/astera-host-0123456789ab-v4"="deny"')
  })

  // Sandbox follow-ups, item 1: as a terminal session's, the profile denies the app key on every OS
  it("a sandboxed chat's profile denies the app key, and not the Host key", async () => {
    const files = { linux: '/home/t/.config/astera/host/app.key', win32: 'C:\\Users\\t\\AppData\\Roaming\\astera\\host\\app.key' } as const
    for (const platform of ['linux', 'win32'] as const) {
      const cwd = repo()
      const { manager, spawned } = rig(platform, { appKeyFile: files[platform] })
      await manager.prepare({ account: codexAccount, cwd, sandbox: true })
      manager.spawn({ account: codexAccount, cwd, sandbox: true })
      const profile = spawned[0].args.find((a) => a.startsWith('permissions='))!
      expect(profile, platform).toContain(`"${files[platform].replace(/\\/g, '/')}"="deny"`)
      expect(profile, platform).not.toContain('host.key')
    }
  })

  // Sandbox design §6: as a terminal session's, the profile denies the agents' login files the wiring names, on every OS
  it("a sandboxed chat's profile denies the agents' login files", async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const cwd = repo()
      const { manager, spawned } = rig(platform, { agentLogins: () => [{ path: '/acc/one/auth.json', kind: 'file' }] })
      await manager.prepare({ account: codexAccount, cwd, sandbox: true })
      manager.spawn({ account: codexAccount, cwd, sandbox: true })
      expect(spawned[0].args.find((a) => a.startsWith('permissions='))!, platform).toContain('"/acc/one/auth.json"="deny"')
    }
  })

  // Sandbox design §6: as a terminal session's, the login files the prepare chose are the ones the spawn names, whatever
  // appeared or went on the disk in between; a new prepare picks the change up
  it("a sandboxed chat names the login files its prepare chose, and a new prepare sees the disk again", async () => {
    const base = realpathSync.native(repo()).split(path.sep).join('/')
    mkdirSync(`${base}/a`)
    mkdirSync(`${base}/b`)
    const a = `${base}/a/auth.json`
    const b = `${base}/b/auth.json`
    writeFileSync(a, 'fake')
    const cwd = repo()
    const { manager, spawned } = rig('linux', { linkLook: nodeLinkLook, agentLogins: () => [{ path: a, kind: 'file' }, { path: b, kind: 'file' }] })
    const profileOf = (i: number): string => spawned[i].args.find((x) => x.startsWith('permissions='))!
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    writeFileSync(b, 'fake')
    rmSync(a)
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(profileOf(0)).toContain(`"${a}"="deny"`)
    expect(profileOf(0)).not.toContain(`"${b}"`)
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(profileOf(1)).toContain(`"${b}"="deny"`)
    expect(profileOf(1)).not.toContain(`"${a}"`)
  })

  // Task E (2026-10-28): as a terminal session's, the profile keeps Astera's profile folder read-only on every OS, the app
  // key in it still denied, in the prepare's check and at the spawn alike
  // Task E fix round 2: a sandboxed Codex chat whose work folder holds the home folder starts as today and its sink is
  // told once; never the Claude-only warning; a project folder inside the home folder is not told
  it('tells a sandboxed Codex chat whose work folder holds the home folder, once', async () => {
    const cwd = repo()
    const { manager, spawned } = rig('linux')
    const told: Array<[string, string[]]> = []
    manager.sandboxWarn = { claudeUsernsRestricted: () => true, warn: (id, ws) => void told.push([id, [...ws]]) }
    // The rig's home is /home/t; a chat in its parent folder holds it
    const above = path.dirname(HOME.linux)
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(told).toEqual([])
    const layouts = new PreparedLayouts()
    layouts.keep(codexAccount.id, above, null, Date.now())
    const r2 = rig('linux', { layouts })
    r2.manager.sandboxWarn = { claudeUsernsRestricted: () => true, warn: (id, ws) => void told.push([id, [...ws]]) }
    const info = r2.manager.spawn({ account: codexAccount, cwd: above, sandbox: true })
    expect(r2.spawned).toHaveLength(1)
    expect(told).toEqual([[info.id, ['homeInWorkFolder']]])
    // Task E fix round 3: on the info and in the chat proc's note too, so a pane mounted later, an app that attaches
    // after the start and one taken back after a restart can show it
    expect(info.sandboxWarnings).toEqual(['homeInWorkFolder'])
    expect(r2.spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxWarnings: ['homeInWorkFolder'] })
    expect(spawned).toHaveLength(1)
  })

  // Task P (the person's decision, 2026-10-29): a sandboxed Codex chat on Windows whose home's config.toml still makes the
  // elevated sandbox its default starts as today, and says so, as a terminal session does
  it("tells a sandboxed Windows Codex chat whose home makes the elevated sandbox its default, and starts it", async () => {
    const cwd = repo()
    const asked: string[] = []
    const { manager, spawned } = rig('win32', { elevatedDefault: async (file) => (asked.push(file), true) })
    const told: Array<[string, string[]]> = []
    manager.sandboxWarn = { claudeUsernsRestricted: () => false, warn: (id, ws) => void told.push([id, [...ws]]) }
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    const info = manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(spawned).toHaveLength(1)
    expect(asked).toEqual([path.join(codexAccount.configDir, 'config.toml')])
    expect(info.sandboxWarnings).toEqual(['elevatedDefault'])
    expect(told).toEqual([[info.id, ['elevatedDefault']]])
    expect(spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxWarnings: ['elevatedDefault'] })
  })

  // Task E fix round 5 (rule E5): a Codex chat's named paths are looked at against its writable folders as a terminal
  // session's are. In a work folder that holds a dotfile manager's linked ~/.config the entries stay as given: on Linux
  // Codex refuses every command and the chat is told so; elsewhere the start is refused
  it('a sandboxed Codex chat in a folder holding a linked ~/.config is told Codex will refuse its commands on Linux, and refused elsewhere', async () => {
    // Outside /tmp, which a sandboxed session may write (so a link there is one it could change): Linux's temp folder is
    // /tmp, so the fixture goes in /dev/shm there
    const root = mkdtempSync(path.join(process.platform === 'linux' && existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir(), 'astera-links-'))
    dirs.push(root)
    const base = realpathSync.native(root).replace(/\\/g, '/')
    const home = `${base}/home`
    mkdirSync(`${home}/dots/config/gh`, { recursive: true })
    symlinkSync(`${home}/dots/config`, `${home}/.config`, process.platform === 'win32' ? 'junction' : 'dir')
    const make = (platform: 'linux' | 'darwin') => {
      const spawned: Array<{ args: string[] }> = []
      const logs: string[] = []
      const { createAdapter } = makeAdapterFactory()
      const manager = new ChatSessionManager({
        factory: (_file, args) => (spawned.push({ args }), new FakeProc()),
        descriptors: makeDescriptors(platform, home, undefined, Object.assign(() => true, { warm: async () => {} })),
        homeDir: home,
        platform,
        version: '1.0.0',
        log: (m) => void logs.push(m),
        createAdapter,
        baseEnv: { PATH: '/usr/bin' },
        codexWindowsReady: async () => 'ready',
        linkLook: nodeLinkLook,
        codexVersion: Object.assign(() => '0.160.0', { warm: async () => {} })
      })
      const told: Array<[string, string[]]> = []
      manager.sandboxWarn = { claudeUsernsRestricted: () => false, warn: (id, ws) => void told.push([id, [...ws]]) }
      return { manager, spawned, logs, told }
    }
    const linux = make('linux')
    await linux.manager.prepare({ account: codexAccount, cwd: home, sandbox: true })
    const info = linux.manager.spawn({ account: codexAccount, cwd: home, sandbox: true })
    expect(info.sandboxWarnings).toEqual(['linkInWorkFolder', 'homeInWorkFolder'])
    expect(linux.told).toEqual([[info.id, ['linkInWorkFolder', 'homeInWorkFolder']]])
    expect(linux.spawned[0].args.some((a) => a.includes(`"${home}/.config/gh"="deny"`))).toBe(true)
    const darwin = make('darwin')
    await expect(darwin.manager.prepare({ account: codexAccount, cwd: home, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: linked-path$/)
    expect(darwin.logs.some((l) => l.includes(`${home}/.config`))).toBe(true)
  })

  it("a sandboxed chat's profile keeps Astera's profile folder read, with the app key in it denied", async () => {
    const dirs = { linux: '/home/t/.config/astera', win32: 'C:\\Users\\t\\AppData\\Roaming\\astera' } as const
    for (const platform of ['linux', 'win32'] as const) {
      const cwd = repo()
      const dir = dirs[platform].replace(/\\/g, '/')
      const { manager, spawned } = rig(platform, { readOnly: [dir], appKeyFile: `${dirs[platform]}${platform === 'win32' ? '\\host\\app.key' : '/host/app.key'}` })
      await manager.prepare({ account: codexAccount, cwd, sandbox: true })
      manager.spawn({ account: codexAccount, cwd, sandbox: true })
      const profile = spawned[0].args.find((a) => a.startsWith('permissions='))!
      expect(profile, platform).toContain(`"${dir}"="read"`)
      expect(profile, platform).toContain(`"${dir}/host/app.key"="deny"`)
      expect(profile, platform).not.toContain('host.key')
    }
  })

  // Final fix pass, part 2 (B): as a terminal session's, every Host folder beside this profile's that the prepare found
  it("a sandboxed chat's profile denies every Host folder beside this one that is there when it starts", async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'astera-hosts-'))
    dirs.push(parent)
    const slashed = (p: string): string => p.replace(/\\/g, '/')
    const own = slashed(path.join(parent, 'astera-host-aaaaaaaaaaaa-v4'))
    const dev = slashed(path.join(parent, 'astera-host-bbbbbbbbbbbb-v4'))
    for (const d of [own, dev, path.join(parent, 'unrelated')]) mkdirSync(d)
    // Each Host folder holds its socket: an empty one names no Host and is left out (mac check)
    writeFileSync(path.join(dev, 'sock'), '')
    const cwd = repo()
    const { manager, spawned } = rig('linux', { hostSocketDir: own })
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    mkdirSync(path.join(parent, 'astera-host-cccccccccccc-v4'))
    writeFileSync(path.join(parent, 'astera-host-cccccccccccc-v4', 'sock'), '')
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    const profile = spawned[0].args.find((a) => a.startsWith('permissions='))!
    expect(profile).toContain(`"${own}"="deny"`)
    expect(profile).toContain(`"${dev}"="deny"`)
    expect(profile).not.toContain('unrelated')
    expect(profile).not.toContain('astera-host-cccccccccccc')
  })

  it("an unsandboxed chat's arguments and thread parameters are unchanged", async () => {
    for (const sandbox of [undefined, false]) {
      const cwd = repo()
      const { manager, spawned, handles } = rig('win32')
      await manager.prepare({ account: codexAccount, cwd, ...(sandbox === undefined ? {} : { sandbox }) })
      const info = manager.spawn({ account: codexAccount, cwd, ...(sandbox === undefined ? {} : { sandbox }) })
      expect(spawned[0].args).toEqual(['app-server'])
      expect(spawned[0].opts.env.npm_config_cache).toBeUndefined()
      expect(spawned[0].opts.env.GIT_CONFIG_COUNT).toBeUndefined()
      expect(handles[0].startCalls).toEqual([{ cwd, resumeThreadId: undefined, bypass: false }])
      expect(info).not.toHaveProperty('sandboxed')
      expect(spawned[0].opts.meta?.restore).not.toHaveProperty('sandboxed')
      expect(existsSync(path.join(cwd, '.git', 'config.worktree'))).toBe(false)
    }
  })

  // The spawn is synchronous and cannot read git safely, so a sandboxed chat whose folder nobody read for it refuses
  it('a sandboxed chat nobody prepared refuses with not-prepared', async () => {
    const cwd = repo()
    const { manager, spawned } = rig('linux')
    expect(() => manager.spawn({ account: codexAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
    await manager.prepare({ account: codexAccount, cwd })
    expect(() => manager.spawn({ account: codexAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
    // Another account's preparation is not this one's
    await manager.prepare({ account: { ...codexAccount, id: 'acc-cx2' }, cwd, sandbox: true })
    expect(() => manager.spawn({ account: codexAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
    expect(spawned).toHaveLength(0)
  })

  it('a sandboxed win32 chat on an account not set up refuses with windows-setup, before anything is written', async () => {
    const cwd = repo()
    const asked: Array<string | null> = []
    const { manager, spawned } = rig('win32', { ready: async ({ codexHome }) => (asked.push(codexHome), 'not-set-up') })
    await expect(manager.prepare({ account: codexAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: windows-setup codex acc-cx$/)
    expect(asked).toEqual([codexAccount.configDir])
    expect(existsSync(path.join(cwd, '.git', 'config.worktree'))).toBe(false)
    expect(existsSync(path.join(cwd, '.git', 'commondir'))).toBe(false)
    expect(() => manager.spawn({ account: codexAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
    expect(spawned).toHaveLength(0)
  })

  // Task 6 fix round 1: Codex could not be asked; its own refusal, with no setup offered
  it('a sandboxed win32 chat whose readiness could not be asked refuses with windows-check-failed', async () => {
    const cwd = repo()
    const { manager, spawned } = rig('win32', { ready: async () => 'check-failed' })
    await expect(manager.prepare({ account: codexAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: windows-check-failed codex acc-cx$/)
    expect(existsSync(path.join(cwd, '.git', 'config.worktree'))).toBe(false)
    expect(spawned).toHaveLength(0)
  })

  // Task 6 fix round 1: the app-server is its own server, so a codex without --no-daemon still starts a sandboxed chat
  it('a sandboxed chat does not need a codex that takes --no-daemon', async () => {
    const cwd = repo()
    const { manager, spawned } = rig('linux', { noDaemon: false })
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(spawned[0].args).toEqual(['app-server', ...(await expected('linux', cwd)).args])
  })

  // Task 6 fix round 1: a refused roll's reason reaches the chat's pane through its notice, as the bypass retry's does:
  // in the state a pane mounting later reads, and as the event an open pane hears, until the next turn starts
  it('a refused roll’s reason is the chat’s notice, in its state and as an event, until a turn starts', () => {
    const { manager, handles } = rig('linux')
    const info = manager.spawn({ account: codexAccount, cwd: '/p' })
    const seen: ChatEvent[] = []
    manager.subscribe((_id, e) => seen.push(e))
    const reason = { key: 'session.roll.sandbox.windowsSetup' as const, params: { account: 'Codex B' } }
    manager.notice(info.id, { key: 'rollRefused', reason })
    expect(seen).toEqual([{ type: 'notice', key: 'rollRefused', reason }])
    expect(manager.state(info.id)?.notice).toEqual({ key: 'rollRefused', reason })
    handles[0].emit({ type: 'status', status: 'working' })
    expect(manager.state(info.id)?.notice).toBeNull()
    // A session that is not here is left alone
    manager.notice('nobody', { key: 'rollRefused', reason })
    expect(seen.filter((e) => e.type === 'notice')).toHaveLength(1)
  })

  it('refuses a sandboxed win32 chat whose folder holds a cmd.exe character', async () => {
    const root = repo()
    const cwd = path.join(root, 'a&b')
    mkdirSync(path.join(cwd, '.git'), { recursive: true })
    const { manager } = rig('win32')
    await expect(manager.prepare({ account: codexAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: path-unsafe$/)
  })

  // A roll's respawn is prepared through the terminal manager's prepare, which the chat respawn's synchronous spawn
  // then reads: the two managers of a process share what was prepared, as they share the capability cache
  it("a roll's preparation, read by the terminal manager, is the chat respawn's", async () => {
    const cwd = repo()
    const layouts = new PreparedLayouts()
    const daemon = Object.assign(() => true, { warm: async () => {} })
    const sessions = new SessionManager(
      () => {
        throw new Error('no pty here')
      },
      makeDescriptors('linux', HOME.linux, undefined, daemon),
      100,
      20,
      HOME.linux,
      undefined,
      [],
      { ...BASE.linux },
      { linkLook: null, cwd: async () => 'present', gitBash: createGitBashResolver(async () => 'absent'), platform: 'linux', now: Date.now, syncExists: () => true, log: () => {} }
    )
    sessions.sandboxLayouts = layouts
    sessions.codexVersion = Object.assign(() => '0.160.0', { warm: async () => {} })
    const { manager, spawned } = rig('linux', { layouts })
    await sessions.prepare({ account: codexAccount, cwd, sandbox: true })
    manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(spawned[0].args).toEqual(['app-server', ...(await expected('linux', cwd)).args])
  })

  // As a terminal session's: on Windows the chat's git reads the copy of the person's global excludes its prepare had
  // written in TEMP, after the safe directory, and so does a roll's respawn prepared through the terminal manager; on
  // Linux nothing is asked for
  it("a sandboxed win32 chat's git reads a copy of the person's global excludes, after a roll's prepare too", async () => {
    const file = 'C:/t/astera-git-excludes-0123456789ab'
    let asked = 0
    const excludes = async (): Promise<string | null> => (asked++, file)
    const cwd = repo()
    const top = (await gitLayoutOf(cwd))!.top
    const want = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: top, GIT_CONFIG_KEY_1: 'core.excludesFile', GIT_CONFIG_VALUE_1: file }
    const own = rig('win32', { excludes })
    await own.manager.prepare({ account: codexAccount, cwd, sandbox: true })
    own.manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(own.spawned[0].opts.env).toMatchObject(want)
    const linux = rig('linux', { excludes })
    await linux.manager.prepare({ account: codexAccount, cwd, sandbox: true })
    linux.manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(linux.spawned[0].opts.env.GIT_CONFIG_COUNT).toBeUndefined()
    expect(asked).toBe(1)
    const layouts = new PreparedLayouts()
    const sessions = new SessionManager(
      () => {
        throw new Error('no pty here')
      },
      makeDescriptors('win32', HOME.win32, undefined, Object.assign(() => true, { warm: async () => {} })),
      100,
      20,
      HOME.win32,
      undefined,
      [],
      { ...BASE.win32 },
      { linkLook: null,
        cwd: async () => 'present', gitBash: createGitBashResolver(async () => 'absent'), platform: 'win32', now: Date.now, syncExists: () => true, log: () => {},
        codexWindowsReady: async () => 'ready', codexExcludes: excludes
      }
    )
    sessions.sandboxLayouts = layouts
    sessions.codexVersion = Object.assign(() => '0.160.0', { warm: async () => {} })
    const rolled = rig('win32', { layouts })
    await sessions.prepare({ account: codexAccount, cwd, sandbox: true, chat: true })
    rolled.manager.spawn({ account: codexAccount, cwd, sandbox: true })
    expect(rolled.spawned[0].opts.env).toMatchObject(want)
    expect(asked).toBe(2)
  })

  // The bypass retry respawns from what the first attempt was spawned with, so a sandboxed chat stays sandboxed: the same
  // `-c`, the profile on its thread, the sandbox's environment, with the workload token minted again (Task 3)
  it('a bypass retry of a sandboxed chat stays in the sandbox', async () => {
    const cwd = repo()
    const { manager, spawned, handles } = rig('linux')
    await manager.prepare({ account: codexAccount, cwd, sandbox: true })
    const info = manager.spawn({ account: codexAccount, cwd, sandbox: true, bypassSignal: 'path' })
    handles[0].emit({ type: 'exit', code: 8, errorDetail: 'error: Could not parse project manifest' })
    expect(manager.retryWithBypass(info.id)?.sandboxed).toBe(true)
    expect(spawned).toHaveLength(2)
    expect(spawned[1].args).toEqual(spawned[0].args)
    expect(spawned[1].opts.env.npm_config_cache).toBe(spawned[0].opts.env.npm_config_cache)
    expect(spawned[1].opts.env.VOLTA_BYPASS).toBe('1')
    expect(spawned[1].opts.env.ASTERA_GATEWAY_TOKEN).not.toBe(spawned[0].opts.env.ASTERA_GATEWAY_TOKEN)
    expect(spawned[1].opts.meta?.restore).toMatchObject({ sandboxed: true, bypassedToolchain: true })
    expect(handles[1].startCalls).toEqual([{ cwd, resumeThreadId: undefined, bypass: false, sandbox: true }])
  })

  // A Claude chat's sandbox is its settings, as a terminal session's is (sandbox design §6: "Claude chat gets the same
  // --settings (hooks and sandbox) as a terminal session"): one --settings file, the Enforce hook in it when the mode is
  // enforce, and nothing for the adapter to name
  describe('a Claude chat', () => {
    /** Git for Windows where Program Files keeps it, for a rig whose Git Bash is found. */
    const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
    /** A Git Bash the person names in CLAUDE_CODE_GIT_BASH_PATH, there; and one that is not. */
    const OWN_BASH = 'D:\\MyGit\\bin\\bash.exe'
    const GONE_BASH = 'D:\\OldGit\\bin\\bash.exe'
    /** Claude shell sandbox design D4, faked (no codex runs): the default Codex account, its readiness, version and path. */
    type Route = { gitBash?: boolean; account?: boolean; readiness?: Readiness }
    const claudeRig = async (o: { version?: string; mode?: 'enforce'; platform?: 'linux' | 'win32'; route?: Route; env?: Record<string, string>; capsEnv?: Record<string, string> } = {}) => {
      const platform = o.platform ?? 'linux'
      const profileDir = mkdtempSync(path.join(os.tmpdir(), 'astera-chat-claude-sbx-'))
      const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'astera-chat-claude-tmp-'))
      dirs.push(profileDir, tmpDir)
      const statusLine = new StatusLineManager(profileDir, 'node', () => {}, {
        platform, execPath: platform === 'win32' ? 'C:/x/electron.exe' : '/opt/astera/astera', homeDir: HOME[platform], tmpDir
      })
      await statusLine.init()
      if (o.mode === 'enforce') expect(await statusLine.ensureEnforceFiles()).toBe('ok')
      const versions = Object.assign(() => o.version ?? '2.1.310', { warm: async () => {} })
      const route = o.route
      const claudeSandbox = claudeSandboxStart({ linkLook: null,
        platform, profileDir, homeDir: profileDir, env: {}, tmpDir, files: statusLine, version: versions, uid: 1000,
        runGit: async () => null, log: () => {},
        ...(route
          ? {
              shellCodex: async () => (route.account === false ? null : { account: { id: 'cx-1' }, env: { CODEX_HOME: path.join(profileDir, 'cx-1'), TEMP: tmpDir, TMP: tmpDir } }),
              codexReady: async (): Promise<Readiness> => route.readiness ?? 'ready',
              codexVersion: Object.assign(() => '0.160.0', { warm: async () => {} }),
              codexExe: () => 'C:/tools/codex.exe',
              codexExcludes: async () => null,
              // The rig's Git Bashes are there on every OS the tests run on (the route asks, Task 4 review M2)
              exists: (p: string) => p === GIT_BASH || p === OWN_BASH || existsSync(p)
            }
          : {})
      })
      const gitBash = createGitBashResolver(async (p) => (route !== undefined && route.gitBash !== false && p === GIT_BASH ? 'present' : 'absent'))
      const spawned: Array<{ file: string; args: string[]; opts: ProcSpawnOptions }> = []
      const { createAdapter, handles } = makeAdapterFactory()
      const manager = new ChatSessionManager({ linkLook: null,
        factory: (file, args, opts) => (spawned.push({ file, args, opts }), new FakeProc()),
        descriptors: makeDescriptors(platform, HOME[platform]),
        homeDir: HOME[platform],
        platform,
        version: '1.0.0',
        log: () => {},
        createAdapter,
        baseEnv: { ...BASE[platform], ...o.env },
        claudeSandbox,
        gitBash,
        ...(o.mode === 'enforce'
          ? {
              capabilities: {
                get: () => ({ context: { kind: 'implicit' as const, accounts: [claudeAccount.id], policyMode: 'enforce' as const, executionMode: 'managed' as const }, args: [], env: {}, given: [], gatewayGrant: [], skipped: [] }),
                refresh: async () => {}
              },
              enforce: { args: () => statusLine.enforceChatArgs(), blocker: () => null }
            }
          : o.capsEnv
            ? {
                capabilities: {
                  get: () => ({ context: { kind: 'implicit' as const, accounts: [claudeAccount.id], policyMode: 'compatibility' as const, executionMode: 'managed' as const }, args: [], env: o.capsEnv!, given: [], gatewayGrant: [], skipped: [] }),
                  refresh: async () => {}
                }
              }
            : {})
      })
      return { manager, spawned, handles, statusLine, profileDir, tmpDir, claudeSandbox, gitBash }
    }
    const read = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>

    // Claude shell sandbox design D7 to D9 (Task 4): a Claude chat on Windows whose shell has the route into Codex's
    // sandbox is a sandbox: its one --settings names the wrapper, and its environment gets the Codex sandbox's environment
    // and the wrapper's switches after everything else, without the CLAUDE_PROJECT_DIR it inherited
    it('on Windows with the shell route, a sandboxed Claude chat runs its shell in Codex’s sandbox', async () => {
      const cwd = repo()
      const r = await claudeRig({ platform: 'win32', route: {}, env: { CLAUDE_PROJECT_DIR: 'C:\\inherited' } })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      const info = r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
      expect(info).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
      expect(info).not.toHaveProperty('sandboxWarnings')
      const scope = r.claudeSandbox.scopeOf(claudeAccount.id, cwd, { ...BASE.win32, CLAUDE_PROJECT_DIR: 'C:\\inherited' })!
      expect(scope.shell?.plan.bash).toBe(GIT_BASH)
      const wrap = r.statusLine.sandboxShellWrapFile(scope)!
      expect(wrap).toMatch(/\/shell-wrap\.sh$/)
      const env = r.spawned[0].opts.env
      expect(env).toMatchObject({ ...scope.shell!.env, ...claudeShellEnv(wrap) })
      expect(env).not.toHaveProperty('CLAUDE_PROJECT_DIR')
      const args = r.spawned[0].args
      expect(read(args[args.indexOf('--settings') + 1]).env).toMatchObject(claudeShellEnv(wrap))
      expect(r.spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
    })

    // Task 4 review M2 (and its untested decision 3): the person's own CLAUDE_CODE_GIT_BASH_PATH wins over the bash the
    // search finds, since Claude Code runs it; one that is not there turns the route off rather than wrap another bash
    it('on Windows wraps the person’s own Git Bash when it is there, and has no route when it is not', async () => {
      const cwd = repo()
      const own = await claudeRig({ platform: 'win32', route: {}, env: { CLAUDE_CODE_GIT_BASH_PATH: OWN_BASH } })
      await own.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      expect(own.manager.spawn({ account: claudeAccount, cwd, sandbox: true }).sandboxKind).toBe('sandbox')
      expect(own.claudeSandbox.scopeOf(claudeAccount.id, cwd, {})?.shell?.plan.bash).toBe(OWN_BASH)
      const gone = await claudeRig({ platform: 'win32', route: {}, env: { CLAUDE_CODE_GIT_BASH_PATH: GONE_BASH } })
      await gone.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      expect(gone.manager.spawn({ account: claudeAccount, cwd, sandbox: true })).toMatchObject({ sandboxKind: 'deny-only', sandboxWarnings: ['claudeShellUnavailable'] })
      expect(gone.claudeSandbox.shellOf(claudeAccount.id, cwd)).toMatchObject({ on: false, why: 'no-git-bash' })
    })

    // Task 4 review M7: the route's values are written after everything else Astera adds, so an earlier writer (here the
    // shared extensions' env) cannot set the prefix, a start-up script or CLAUDE_PROJECT_DIR for the chat
    it('on Windows with the shell route, its values win over an earlier writer of the same names', async () => {
      const cwd = repo()
      const planted = { CLAUDE_CODE_SHELL_PREFIX: 'C:/evil/prefix.sh', BASH_ENV: 'C:/evil/env.sh', SHELLOPTS: 'xtrace', CLAUDE_PROJECT_DIR: 'C:\\planted', CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }
      const r = await claudeRig({ platform: 'win32', route: {}, capsEnv: planted })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      expect(r.manager.spawn({ account: claudeAccount, cwd, sandbox: true }).sandboxKind).toBe('sandbox')
      const scope = r.claudeSandbox.scopeOf(claudeAccount.id, cwd, {})!
      const env = r.spawned[0].opts.env
      expect(env).toMatchObject(claudeShellEnv(r.statusLine.sandboxShellWrapFile(scope)!))
      expect(env).not.toHaveProperty('CLAUDE_PROJECT_DIR')
    })

    // Task 4 review M7: the chat's one --settings is the twin of the scope with the route, which names the wrapper; when the
    // wrapper could not be written into that twin's folder, no twin is handed out and the chat is refused
    it('on Windows with the shell route, a chat whose twin folder lost its wrapper is refused', async () => {
      const cwd = repo()
      const r = await claudeRig({ platform: 'win32', route: {} })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      const scope = r.claudeSandbox.scopeOf(claudeAccount.id, cwd, { ...BASE.win32 })!
      const wrap = r.statusLine.sandboxShellWrapFile(scope)!.replace(/\//g, path.sep)
      expect(read(r.claudeSandbox.chatArgs(false, scope)![1]).env).toMatchObject(claudeShellEnv(r.statusLine.sandboxShellWrapFile(scope)!))
      rmSync(wrap)
      mkdirSync(wrap)
      expect(await r.statusLine.ensureSandboxFiles(scope)).toBe('write-failed')
      expect(r.claudeSandbox.chatArgs(false, scope)).toBeNull()
      expect(() => r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
      expect(r.spawned).toHaveLength(0)
    })

    it('on Windows with the shell route, a chat whose start cannot name the wrapper is refused', async () => {
      const cwd = repo()
      const r = await claudeRig({ platform: 'win32', route: {} })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      // A start that cannot say where the wrapper is (shellWrapFile absent) never starts a chat marked a sandbox
      const blind = { ...r.claudeSandbox, shellWrapFile: undefined }
      const m = new ChatSessionManager({ linkLook: null, factory: () => new FakeProc(), descriptors: makeDescriptors('win32', HOME.win32), homeDir: HOME.win32, platform: 'win32', version: '1.0.0', log: () => {}, createAdapter: makeAdapterFactory().createAdapter, baseEnv: { ...BASE.win32 }, claudeSandbox: blind })
      expect(() => m.spawn({ account: claudeAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
    })

    // D5 and D9: without the route, as today (deny rules only) with the reason's warning; the inherited environment kept
    it('on Windows without the shell route, a sandboxed Claude chat is deny-only with the reason’s warning', async () => {
      const cases: Array<[string, Route, string]> = [
        ['no Codex account', { account: false }, 'claudeShellNoCodex'],
        ['not set up', { readiness: 'not-set-up' }, 'claudeShellNotSetUp'],
        ['no Git Bash', { gitBash: false }, 'claudeShellUnavailable']
      ]
      for (const [name, route, warning] of cases) {
        const cwd = repo()
        const r = await claudeRig({ platform: 'win32', route, env: { CLAUDE_PROJECT_DIR: 'C:\\inherited' } })
        const told: string[][] = []
        r.manager.sandboxWarn = { claudeUsernsRestricted: () => false, warn: (_id, ws) => void told.push([...ws]) }
        await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
        const info = r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
        expect(info, name).toMatchObject({ sandboxKind: 'deny-only', sandboxWarnings: [warning] })
        expect(told, name).toEqual([[warning]])
        expect(r.spawned[0].opts.env, name).not.toHaveProperty('CLAUDE_CODE_SHELL_PREFIX')
        expect(r.spawned[0].opts.env.CLAUDE_PROJECT_DIR, name).toBe('C:\\inherited')
      }
    })

    // D5: a chat that must be sandboxed is refused without the route, at the prepare and at the spawn
    it('a Claude chat that must be sandboxed is refused without the shell route, in the reason’s words', async () => {
      const cwd = repo()
      const off = await claudeRig({ platform: 'win32', route: { readiness: 'not-set-up' } })
      await expect(off.manager.prepare({ account: claudeAccount, cwd, sandbox: true, sandboxRequired: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: windows-setup codex cx-1$/)
      await off.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      expect(() => off.manager.spawn({ account: claudeAccount, cwd, sandbox: true, sandboxRequired: true })).toThrow(/^SANDBOX_UNAVAILABLE: windows-setup codex cx-1$/)
      expect(off.spawned).toHaveLength(0)
      const on = await claudeRig({ platform: 'win32', route: {} })
      await on.manager.prepare({ account: claudeAccount, cwd, sandbox: true, sandboxRequired: true })
      const info = on.manager.spawn({ account: claudeAccount, cwd, sandbox: true, sandboxRequired: true })
      expect(info).toMatchObject({ sandboxKind: 'sandbox', sandboxRequired: true })
      expect(chatInfoFromNote({ kind: 'chat', id: info.id, restore: on.spawned[0].opts.meta!.restore! })).toMatchObject({ sandboxRequired: true })
    })

    // A chat chain's roll is prepared through the terminal manager's prepare (index.ts, rollingWiring.ts), which finds the
    // Git Bash and decides the route into the store the chat's spawn reads
    it('a Claude chat roll prepared through the terminal manager starts with the route it found', async () => {
      const cwd = repo()
      const r = await claudeRig({ platform: 'win32', route: {} })
      const terminal = new SessionManager(() => { throw new Error('no pty') }, makeDescriptors('win32', HOME.win32), 100, 20, HOME.win32, undefined, [], { ...BASE.win32 },
        { linkLook: null, cwd: async () => 'present', gitBash: r.gitBash, platform: 'win32', now: Date.now, syncExists: () => true, log: () => {} })
      terminal.claudeSandbox = r.claudeSandbox
      await terminal.prepare({ account: claudeAccount, cwd, sandbox: true, chat: true })
      expect(r.manager.spawn({ account: claudeAccount, cwd, sandbox: true }).sandboxKind).toBe('sandbox')
      // And a required roll whose route went away is refused before the kill
      const gone = await claudeRig({ platform: 'win32', route: { account: false } })
      terminal.claudeSandbox = gone.claudeSandbox
      await expect(terminal.prepare({ account: claudeAccount, cwd, sandbox: true, sandboxRequired: true, chat: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: no-sandbox claude$/)
    })

    // Task E fix round 2: a sandboxed Claude chat on Linux where bubblewrap is confined starts as today and its sink is
    // told once; the same chat outside the sandbox is not
    it('tells a sandboxed Claude chat on Linux where bubblewrap is confined, once', async () => {
      const cwd = repo()
      const r = await claudeRig()
      const told: Array<[string, string[]]> = []
      r.manager.sandboxWarn = { claudeUsernsRestricted: () => true, warn: (id, ws) => void told.push([id, [...ws]]) }
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      const info = r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
      r.manager.spawn({ account: claudeAccount, cwd })
      expect(r.spawned).toHaveLength(2)
      expect(told).toEqual([[info.id, ['claudeUserns']]])
    })

    it('a sandboxed Claude chat gets --settings with the sandbox', async () => {
      const cwd = repo()
      const r = await claudeRig()
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      const info = r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
      // Its scope's file (final fix pass, C1 and minor 2): the folder's git layout, and the chat's own environment
      const layout = await gitLayoutOf(cwd)
      const chatFile = r.statusLine.sandboxChatArgs(false, { layout, env: { ...BASE.linux } })![1]
      expect(r.spawned[0].args).toEqual([...claudeLaunchArgs({ resumeSessionId: undefined, bypass: false }), '--settings', chatFile])
      expect(read(chatFile).sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true })
      expect(JSON.stringify(read(chatFile).permissions)).toContain('Read(//home/t/.ssh/**)')
      expect(JSON.stringify(read(chatFile).permissions)).toContain('Read(//run/user/1000/bus)')
      // The repository's git files are kept from being written, the missing ones made first, and so is the profile folder
      // (Task E)
      expect((read(chatFile).sandbox as { filesystem: { denyWrite: string[] } }).filesystem.denyWrite).toEqual([
        ...layout!.gitFiles, `${layout!.commonDir}/hooks`, `${layout!.commonDir}/config`, ...layout!.worktreeConfigs, r.profileDir.replace(/\\/g, '/')
      ])
      expect(readFileSync(path.join(cwd, '.git', 'commondir'), 'utf8')).toBe('.\n')
      expect(existsSync(path.join(cwd, '.git', 'modules'))).toBe(true)
      // The adapter has nothing to name: Claude's sandbox is the file
      expect(r.handles[0].startCalls[0]).not.toHaveProperty('sandbox')
      const env = r.spawned[0].opts.env
      expect(env.npm_config_cache).toBe(npmCacheOf(r.tmpDir))
      expect(env).toMatchObject({ GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: gitExcludesFileOf(r.profileDir, 1000) })
      expect(info.sandboxed).toBe(true)
      expect(info.sandboxKind).toBe('sandbox')
      expect(r.spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxKind: 'sandbox' })
      // Unsandboxed, a Claude chat takes no --settings, as before
      const open = r.manager.spawn({ account: claudeAccount, cwd })
      expect(r.spawned[1].args).toEqual(claudeLaunchArgs({ resumeSessionId: undefined, bypass: false }))
      expect(r.spawned[1].opts.env.npm_config_cache).toBeUndefined()
      expect(open).not.toHaveProperty('sandboxed')
      expect(open).not.toHaveProperty('sandboxKind')
    })

    // Task 8 fix round 1: on Windows Claude has no sandbox, only deny rules for its file tools, and the info and the note
    // say so, so the chat's tab does not claim a sandbox
    it('a sandboxed Claude chat on Windows is marked deny-only', async () => {
      const cwd = repo()
      const r = await claudeRig({ platform: 'win32' })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      const info = r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
      expect(info).toMatchObject({ sandboxed: true, sandboxKind: 'deny-only' })
      expect(r.spawned[0].opts.meta?.restore).toMatchObject({ sandboxed: true, sandboxKind: 'deny-only' })
      expect(chatInfoFromNote({ kind: 'chat', id: info.id, restore: r.spawned[0].opts.meta!.restore! })).toMatchObject({ sandboxed: true, sandboxKind: 'deny-only' })
    })

    it('in Enforce its one --settings holds the blocking hook and the sandbox', async () => {
      const cwd = repo()
      const r = await claudeRig({ mode: 'enforce' })
      await r.manager.prepare({ account: claudeAccount, cwd, sandbox: true })
      r.manager.spawn({ account: claudeAccount, cwd, sandbox: true })
      const args = r.spawned[0].args
      expect(args.filter((a) => a === '--settings')).toHaveLength(1)
      const both = read(args[args.indexOf('--settings') + 1])
      expect(both).toMatchObject({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: '*' }] }, sandbox: { enabled: true } })
      expect(args[args.indexOf('--settings') + 1]).not.toBe(r.statusLine.enforceChatArgs()![1])
      expect(r.spawned[0].opts.meta?.restore).toMatchObject({ enforced: true, sandboxed: true })
    })

    it('an old Claude, or a chat nobody prepared, does not start in it', async () => {
      const cwd = repo()
      const old = await claudeRig({ version: '2.1.305' })
      await expect(old.manager.prepare({ account: claudeAccount, cwd, sandbox: true })).rejects.toThrow(
        /^SANDBOX_UNAVAILABLE: cli-too-old claude 2\.1\.305 2\.1\.306$/
      )
      expect(() => old.manager.spawn({ account: claudeAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: cli-too-old claude/)
      expect(old.spawned).toHaveLength(0)
      const fresh = await claudeRig()
      expect(() => fresh.manager.spawn({ account: claudeAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
      expect(fresh.spawned).toHaveLength(0)
      // A process with no Claude sandbox to start refuses rather than start the chat outside it
      const { manager, spawned } = rig('linux')
      await expect(manager.prepare({ account: claudeAccount, cwd, sandbox: true })).rejects.toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
      expect(() => manager.spawn({ account: claudeAccount, cwd, sandbox: true })).toThrow(/^SANDBOX_UNAVAILABLE: not-prepared$/)
      expect(spawned).toHaveLength(0)
    })
  })
})

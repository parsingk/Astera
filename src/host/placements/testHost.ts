// A Host for the tests of work between computers (several-remotes design §18): a real orch, store, dispatch loop, checks and
// worktrees over a profile and a repository of its own, as index.ts builds them. Faked is only what starts a process: the
// spawner's worker, whose starts are written down, and the pty spawn. Two of these beside each other are two computers; with
// `gateway` and `remotes` they are paired and speak over a real Gateway on this machine's loopback.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, vi } from 'vitest'
import type { Provider } from '../../core/types'
import type { HostSession, SessionTurn } from '../../core/orchestration/command'
import type { ControllerPrincipal, OrchCaller } from '../../core/host/orchProtocol'
import { HostRetiring } from '../../core/host/hostRetiring'
import { readDispatchGate } from '../../core/host/driver'
import { refusedBeforeActing } from '../../core/host/orchProtocol'
import { readChanges, readFileDiff } from '../../core/git/changes'
import { bringWork } from '../../core/orchestration/exec/startCommit'
import { startGateway, type GatewayHandle } from '../../cli/runtime/gateway'
import { controllerRegistry, runRuntimesCommand } from '../../cli/runtimes'
import { connectRuntime } from '../../core/remote/client'
import { loadOrCreateIdentity } from '../../core/remote/identity'
import { LIMIT_DEFAULTS } from '../../core/remote/limits'
import { openRemoteLink } from '../../core/remote/link'
import type { GatewayState } from '../../core/remote/gatewayState'
import { GIB } from '../../core/remote/overview'
import { formatPairing } from '../../core/remote/pairing'
import { formatPhoneOffer, PHONE_PROTOCOL } from '../../core/remote/phoneText'
import { TASK_MEDIA_CAPABILITY } from '../../core/remote/outputs'
import { PLACEMENTS_CAPABILITY } from '../../core/remote/placements'
import { openSecretStore } from '../../core/secrets/secretStore'
import { removeFixture } from '../../core/testFixtures'
import { gitSync, makeRepo, tempDir } from '../../core/worktrees/testRepo'
import { isAncestorOf } from '../../core/workUnit/gitProbe'
import { createHostAdmission } from '../admission'
import { controllerRecordsFile, createControllerRegistry } from '../controllers'
import { composeHostDriving } from '../drivingWiring'
import { attachGatewayLink, type GatewayLinkHandle } from '../gatewayLink'
import { createHostEventLog } from '../eventLog'
import { folderState } from '../folderCommit'
import { createHostOrch, type HostOrch } from '../orch'
import { createPhoneAdmin } from '../phoneAdmin'
import { createPhoneRegistry, phoneRecordsFile } from '../phones'
import { ProcRegistry } from '../procRegistry'
import { PtyRegistry, type RegistryPty } from '../registry'
import { createRemoteComputers } from '../remoteComputers'
import { createRemoteLinks } from '../remoteLinks'
import { createRemoteSessions } from '../remoteSessions'
import { createRunGitRecorder } from '../runGitRecorder'
import type { HostLocal, HostSpawner } from '../spawner'
import { createHostWorktrees } from '../worktrees'

export const NOW = '2026-12-28T00:00:00.000Z'
export const until = <T>(fn: () => T | Promise<T>): Promise<T> => vi.waitFor(fn, { timeout: 20_000, interval: 20 })

export type Answer = { status: number; body: Record<string, unknown> }
export interface Start {
  dispatchId: string
  taskId: string
  sessionId: string
  accountId: string
  cwd: string
  terminal?: string
  placed?: true
}
export interface TestHostFolders {
  profileDir: string
  home: string
}
export type TestHost = Awaited<ReturnType<typeof startTestHost>>
export interface Paired {
  name: string
  port?: number
  fingerprint?: string
  ok(cmd: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** A commit of one file in `dir`; answers its id. */
export async function commitFile(dir: string, file: string, body = file): Promise<string> {
  await fs.writeFile(path.join(dir, file), body)
  gitSync(dir, ['add', file])
  gitSync(dir, ['commit', '-m', file])
  return gitSync(dir, ['rev-parse', 'HEAD'])
}

export interface TestHostOptions {
  name: string
  accounts?: Provider[]
  /** The folders of a Host that ran before, which this one goes on with. */
  at?: TestHostFolders
  /** Other computers may be paired with it and reach it, at `port` when it ran there before. */
  gateway?: { port?: number }
  /** It hands work to the computers it was paired with, and asks one that does not answer again soon. */
  remotes?: true
  /** It keeps its events as the real one does. Without them `events-poll` is not offered. */
  events?: true
  /** Another start of a Host has another. */
  bootId?: string
  /** What it says it is. */
  version?: string
  /** Agent terminals a person opened on it. */
  sessions?: TestSessions
}
/** What stands for agent terminals: their rows, whose state is their turn, and every text that was typed and entered.
 *  `transcript` is the file each one's conversation is read from, or says it of each. */
export interface TestSessions {
  rows: HostSession[]
  typed: string[]
  transcript?: string | ((id: string) => string | undefined)
  /** What each has open for a person. */
  prompt?: SessionTurn['prompt']
  /** Called once a text is typed and before it is entered. */
  typing?(): void
}

/** `cleanups` run last in, first out, after the test. */
export async function startTestHost(o: TestHostOptions, cleanups: Array<() => Promise<void> | void>) {
  const accounts = (o.accounts ?? ['claude', 'codex']).map((provider) => ({ id: `acc_${provider}`, label: provider, configDir: '', color: '#888', createdAt: NOW, provider }))
  const at = o.at ?? { profileDir: await tempDir(`astera-${o.name}-profile-`), home: await tempDir(`astera-${o.name}-home-`) }
  if (!o.at) {
    cleanups.push(async () => {
      for (const d of [at.profileDir, at.home]) await removeFixture(d)
    })
    for (const a of accounts) {
      a.configDir = path.join(at.home, 'cfg', a.id)
      await fs.mkdir(a.configDir, { recursive: true })
      await fs.writeFile(path.join(a.configDir, a.provider === 'codex' ? 'auth.json' : '.credentials.json'), '{}')
    }
    await fs.writeFile(path.join(at.profileDir, 'accounts.json'), JSON.stringify({ accounts }))
    await fs.writeFile(path.join(at.profileDir, 'app-settings.json'), JSON.stringify({ orchAlwaysOnMigrated: true }))
    await fs.writeFile(path.join(at.profileDir, 'worktrees.json'), JSON.stringify({ root: path.join(at.home, 'wt'), items: [] }))
  }
  const { profileDir, home } = at

  const logs: string[] = []
  const log = (m: string): void => void logs.push(m)
  /** `folders`: something holds them, and none can be removed. */
  const short = { disk: false, folders: false }
  let busy = 0
  const track =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      busy += 1
      try {
        return await fn(...args)
      } finally {
        busy -= 1
      }
    }

  const ptys = new Map<number, RegistryPty & { exit(code: number): void }>()
  let nextPid = 7000
  const registry = new PtyRegistry({
    spawn: () => {
      let onExit: (e: { exitCode: number }) => void = () => {}
      const pty = {
        pid: nextPid++,
        onData: () => {},
        onExit: (cb: (e: { exitCode: number }) => void) => void (onExit = cb),
        write() {},
        resize() {},
        kill: () => pty.exit(1),
        pause() {},
        resume() {},
        exit: (code: number) => onExit({ exitCode: code })
      }
      ptys.set(pty.pid, pty)
      return pty
    },
    log
  })
  const procs = new ProcRegistry({ spawn: () => ({ pid: 1, onData() {}, onExit() {}, write() {}, kill() {} }), log })
  const box: { orch: HostOrch | null } = { orch: null }
  const orchOf = (): HostOrch => box.orch!
  const noApp = async (): Promise<never> => {
    throw new Error('no app is attached in this rig')
  }
  const worktrees = createHostWorktrees({
    profileDir, homeDir: home, ptys: registry, procs, getState: () => orchOf().state(), lang: () => 'en', broadcast: () => {}, log,
    app: { hasApp: () => false, act: noApp }, closeTimeoutMs: 500, pollMs: 10
  })
  await worktrees.load()
  worktrees.fork = track(worktrees.fork)
  worktrees.integrate = track(worktrees.integrate)
  worktrees.mergeInto = track(worktrees.mergeInto)
  worktrees.reap = track(worktrees.reap)

  const starts: Start[] = []
  let retiring = false
  const open = (sessionId: string, cwd: string): void => {
    const opened = registry.open({ id: `pty_${sessionId}`, file: 'agent', args: [], opts: { cwd, cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: sessionId, restore: {} } })
    if (!opened.ok) throw new Error(opened.error)
  }
  const local: HostLocal = {
    owns: () => true,
    startWorker: track(async (a: Parameters<HostLocal['startWorker']>[0]) => {
      if (retiring) throw refusedBeforeActing(new HostRetiring())
      const cwd =
        a.terminal !== undefined ? (a.terminalCwd ?? a.runCwd)
        : a.worktree === 'new' ? await worktrees.fork({ repoPath: a.runCwd, name: a.name ?? a.taskId, start: a.start })
        : a.worktree === 'current' ? a.runCwd
        : a.worktree
      const lacking = a.start && a.worktree !== 'new' ? await bringWork({ cwd, start: a.start }, { log, merge: worktrees.mergeInto }) : []
      const sessionId = a.terminal ?? `ses_${o.name}_${starts.length + 1}`
      if (a.terminal === undefined) open(sessionId, cwd)
      const specPath = path.join(profileDir, 'orch', 'specs', `${a.dispatchId}.md`)
      await fs.mkdir(path.dirname(specPath), { recursive: true })
      await fs.writeFile(specPath, a.specFileContent ?? a.spec)
      starts.push({ dispatchId: a.dispatchId, taskId: a.taskId, sessionId, accountId: a.accountId, cwd, ...(a.terminal !== undefined ? { terminal: a.terminal } : {}), ...(a.placed ? { placed: a.placed } : {}) })
      return { sessionId, cwd, specPath, ...(lacking.length > 0 ? { lacking } : {}) }
    }),
    startCoordinator: async (a) => {
      open('ses_coord', a.cwd)
      return { sessionId: 'ses_coord' }
    },
    // The worker's session ends with it, as the real one's does
    releaseWorker: async (a) => {
      const d = orchOf().state().dispatches.find((x) => x.id === a.dispatchId)
      const pty = registry.list().find((e) => e.alive && e.meta?.id === d?.sessionId)
      if (pty) ptys.get(pty.pid)!.exit(0)
    },
    readWorker: async () => '',
    probeLimit: async () => null,
    readReviewFile: async (p) => await fs.readFile(p, 'utf8').catch(() => null),
    makeRunWorktree: (a) => worktrees.makeRunWorktree(a),
    mergeWorktrees: (runCwd, paths) => worktrees.mergeWorktrees(runCwd, paths),
    removeWorktrees: async (paths, results) => (short.folders ? { ...(await worktrees.removeWorktrees([], results)), failed: paths } : await worktrees.removeWorktrees(paths, results))
  }
  const notHere = (): never => {
    throw new Error('not in this rig')
  }
  const spawner = {
    orchEnvNow: () => undefined,
    ...local,
    inFlight: () => 0,
    closeAndSettle: async () => void (retiring = true),
    trackedSessions: () => starts.length,
    sessionBusy: () => null,
    typeInto: () => false,
    isRetiring: () => retiring,
    prepareRollSpawn: async () => notHere(),
    rollSpawn: notHere,
    statusLinePayload: async () => null,
    onSpawned: () => {},
    onRolloutLocated: () => {},
    onBusyChanged: () => {},
    retarget: () => {},
    createSession: async () => notHere(),
    linkLook: null
  } satisfies HostSpawner

  const store = openSecretStore({ dir: path.join(profileDir, 'remote'), profileDir })
  const identity = o.gateway ? await loadOrCreateIdentity(store, { displayName: o.name }) : null
  const runtimeId = identity?.runtimeId ?? `rt_${o.name}`
  const controllers = o.gateway ? createControllerRegistry({ records: controllerRecordsFile(store) }) : null
  await controllers?.load()
  const phones = identity ? createPhoneRegistry({ fingerprint: () => identity.spkiSha256, records: phoneRecordsFile(store) }) : null
  await phones?.load()
  /** Who may reach it, as Settings has it, and what a phone is told of where. The Gateway itself is at 127.0.0.1. */
  const lets: { phones: boolean; computers: boolean; /** Where phones connect, as the settings would say. */ listen: string[]; gateway?: GatewayState; /** As one that started again says it. */ boot?: string; /** When its next events are of. */ at?: string } = { phones: true, computers: true, listen: ['192.168.0.10'] }
  let link: GatewayLinkHandle | null = null
  const links = o.remotes ? createRemoteLinks({ profileDir, version: '9.9.9', open: (a) => openRemoteLink({ ...a, reconnectForMs: 200 }) }) : null

  const admission = createHostAdmission({
    remote: async () => ({ open: true, limits: LIMIT_DEFAULTS }),
    disk: async () => ({ free: short.disk ? GIB : 100 * GIB }),
    memory: async () => null,
    state: () => orchOf().state()
  })
  const wiring = composeHostDriving({
    profileDir,
    launch: { check: async () => ({ ok: true as const, env: {}, secretNames: [] }) },
    platform: process.platform,
    env: { PATH: process.env.PATH },
    registry, spawner, worktrees, orch: orchOf,
    server: () => ({ hasApp: () => false, appsKeep: () => false, broadcast: () => {} }),
    log,
    now: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    // No tick: every pass comes from a load, a commit or a test's own `tick()`
    every: () => () => {},
    after: (_ms, fn) => {
      const h = setTimeout(fn, 0)
      return () => clearTimeout(h)
    },
    readGate: track((p: string) => readDispatchGate(p)),
    // Never a real taskkill: the fake pids are numbers some real process may hold
    killRunner: (cmd) => {
      const p = ptys.get(Number(cmd.args[cmd.args.indexOf('/pid') + 1]))
      if (p) setTimeout(() => p.exit(1), 5)
    },
    admission: () => admission,
    ...(links ? { remotes: links, remoteRetryMs: 100 } : {})
  })
  const gitOf = async (cwd: string, args: string[]): Promise<string | null> => {
    try {
      return gitSync(cwd, args)
    } catch {
      return null
    }
  }
  const recorder = createRunGitRecorder({
    record: (args) => orchOf().handle('runs-git-record', args as Record<string, unknown>),
    headOf: track((cwd: string) => gitOf(cwd, ['rev-parse', 'HEAD'])),
    mergeBase: track((cwd: string, ref: string) => gitOf(cwd, ['merge-base', 'HEAD', ref])),
    baseRefOf: (p) => worktrees.infoOf(p)?.baseRef ?? null,
    isDir: (p) => fs.stat(p).then((x) => x.isDirectory(), () => false),
    log
  })
  const blocked = new Set<string>()
  const bootId = o.bootId ?? 'b'
  const events = o.events ? createHostEventLog({ dir: path.join(profileDir, 'orch'), bootId, now: () => lets.at ?? new Date().toISOString(), log }) : null
  await events?.load()
  const terminals = o.sessions
  const sessionById = async (id: string): Promise<HostSession | null> => terminals?.rows.find((s) => s.id === id) ?? null
  const sessionTurn = async (id: string): Promise<SessionTurn | null> => {
    const s = await sessionById(id)
    return s && { alive: s.alive, state: s.state, prompt: terminals?.prompt ?? null }
  }
  const orch = createHostOrch({
    profileDir,
    version: o.version ?? '9.9.9',
    now: () => new Date().toISOString(),
    hostStartedAt: () => NOW,
    runningSessions: () => registry.liveCount(),
    aliveSessionIds: () => new Set(registry.list().filter((e) => e.alive && e.meta?.kind === 'session').map((e) => e.meta!.id)),
    act: noApp,
    hasApp: () => false,
    onState: (s) => recorder.onState(s),
    log,
    sessions: {
      listSessions: async () => terminals?.rows ?? [], readSession: async () => ({ cols: 80, rows: 24, screen: [], scrollback: [] }),
      // A guarded one is asked for before it is typed and before it is entered, as the real one does
      sendSession: async (id, text, enter, _by, guard) => {
        const refused = await guard?.()
        if (refused) return refused
        terminals?.typing?.()
        const held = await guard?.(await sessionTurn(id))
        if (!held && enter) terminals?.typed.push(text)
        return held
      },
      readChat: async () => [], sendChat: async () => {}, serial: (_id, run) => run(),
      ...(terminals ? { sessionById, sessionTurn } : {})
    },
    ...(terminals
      ? {
          remoteSessions: createRemoteSessions({
            ptys: registry, procs, sessions: { listSessions: async () => terminals.rows, sessionById, sessionTurn } as never, holdersOf: () => [], hasApp: () => false,
            askApp: async () => ({}) as never, log, statusLinePayload: async (id) => {
              const file = typeof terminals.transcript === 'function' ? terminals.transcript(id) : terminals.transcript
              return file ? { transcript_path: file, session_id: 'x' } : null
            },
            accounts: async () => accounts as never, chats: null
          })
        }
      : {}),
    ...(events ? { events } : {}),
    local: spawner,
    specsDir: path.join(profileDir, 'orch', 'specs'),
    worktrees,
    changes: { read: readChanges, diff: readFileDiff, isAncestor: isAncestorOf, state: folderState },
    holdNow: () => admission.now(),
    blockedSessions: () => new Map([...blocked].map((id) => [id, { reason: 'consent' as const, since: NOW }])),
    placements: { runtimeId: () => runtimeId, pollMs: 10 },
    ...(controllers ? { controllers, closeControllerConns: (conns) => link?.closeConns(conns) } : {}),
    ...(phones && identity
      ? {
          phoneAdmin: createPhoneAdmin({
            phones,
            on: () => lets.phones,
            gateway: () => lets.gateway ?? { state: 'ready', listen: lets.listen[0], port: port!, fingerprint: identity.spkiSha256 },
            at: () => lets.listen,
            self: () => ({ runtimeId, displayName: o.name, spkiSha256: identity.spkiSha256 }),
            projects: async () => {
              await orchOf().ready()
              return orchOf().state().projects.map((p) => ({ id: p.id, name: p.name }))
            },
            close: (conns, code) => link?.closeConns(conns, code),
            log
          })
        }
      : {}),
    ...(links ? { computers: createRemoteComputers({ links, keptByApp: () => false, log }) } : {}),
    ...wiring.orchHooks
  })
  box.orch = orch
  const handle = orch.handle
  orch.handle = track((cmd: string, args: Record<string, unknown>) => handle(cmd, args))

  const call = async (cmd: string, args: Record<string, unknown>, from: OrchCaller, sessionId = ''): Promise<Answer> => (await orch.call({ cmd, args, sessionId, from })) as Answer
  const cli = (cmd: string, args: Record<string, unknown>, sessionId = ''): Promise<Answer> => call(cmd, args, { role: 'cli', toOthers: () => {} }, sessionId)
  const ok = async (cmd: string, args: Record<string, unknown>, sessionId = ''): Promise<Record<string, unknown>> => {
    const r = await cli(cmd, args, sessionId)
    if (r.status !== 200) throw new Error(`${o.name}: ${cmd} answered ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const settle = async (): Promise<void> => {
    const mark = (): string => JSON.stringify([busy, logs.length, starts.length, registry.list().length, orch.state()])
    let last = mark()
    let still = 0
    await until(async () => {
      await new Promise((r) => setTimeout(r, 15))
      const now = mark()
      still = busy === 0 && now === last ? still + 1 : 0
      last = now
      expect(still).toBeGreaterThanOrEqual(8)
    })
  }
  let port = o.gateway?.port
  let gateway: GatewayHandle | null = null
  /** The network to it is there, on the port it had before. */
  const plug = async (): Promise<void> => {
    if (!identity || gateway) return
    const [toHost, fromHost] = [new PassThrough(), new PassThrough()]
    link = attachGatewayLink({
      linkGen: 1, input: toHost, output: fromHost, controllers: controllers!, orch, log,
      // Where a phone of the tests does reach it: it goes to no address of somebody's network
      phones: { registry: phones!, on: () => lets.phones, listen: () => ['127.0.0.1'] },
      computersOn: () => lets.computers,
      hello: () => ({
        runtimeId, displayName: o.name, asteraVersion: o.version ?? '9.9.9', hostProtocol: 4, gatewayProtocol: 1, bootId: lets.boot ?? bootId, platform: process.platform,
        pathStyle: process.platform === 'win32' ? 'windows' : 'posix', capabilities: ['remote.jobs', PLACEMENTS_CAPABILITY, TASK_MEDIA_CAPABILITY]
      }),
      onReady: () => {}, onFailed: () => {}, onPhones: () => {}, onHardCap: () => {}
    })
    const started = await startGateway({ identity, listen: '127.0.0.1', port: port ?? 0, link: { input: fromHost, output: toHost } })
    if ('error' in started) throw new Error(`${o.name}: ${started.error.message}`)
    gateway = started
    port = started.port
  }
  /** The network to it goes, whatever it does meanwhile. */
  const unplug = async (): Promise<void> => {
    link?.detach()
    await gateway?.close()
    gateway = null
  }
  await plug()

  let stopped = false
  /** The Host ends, with every session it owns. */
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    await unplug()
    wiring.dispose()
    await spawner.closeAndSettle()
    registry.killAll()
    await settle().catch(() => {})
    await events?.flushed()
    events?.close()
  }
  cleanups.push(stop)

  return {
    orch, wiring, registry, worktrees, logs, short, blocked, starts, settle, stop, cli, ok,
    folders: at,
    runtimeId,
    port,
    plug,
    unplug,
    /** Pairs with `box`, as `astera runtimes add` does there and here. */
    pair: async (box: Paired, permission: 'read-only' | 'full-control' = 'full-control'): Promise<void> => {
      const { code } = (await box.ok('pair-create', { permission })) as { code: string }
      const paired = await runRuntimesCommand(
        'runtimes-add',
        { pair: formatPairing({ address: '127.0.0.1', port: box.port!, code, fingerprint: box.fingerprint! }), name: box.name },
        { registry: () => controllerRegistry(profileDir), profileDir, connect: (x) => connectRuntime(x), hostname: () => o.name, now: () => NOW, version: '9.9.9', agent: false }
      )
      if (!paired.ok) throw new Error(JSON.stringify(paired))
    },
    name: o.name,
    fingerprint: identity?.spkiSha256,
    phones,
    lets: lets,
    events,
    /** A new QR code: its id, and the text in it. */
    qr: (): { id: string; text: string } => {
      const made = phones!.offer()
      if ('error' in made) throw new Error(made.error)
      return { id: made.id, text: formatPhoneOffer({ addresses: ['127.0.0.1'], port: port!, offer: made.offer, fingerprint: identity!.spkiSha256, runtimeId, protocol: PHONE_PROTOCOL }) }
    },
    closeConns: (conns: Array<{ linkGen: number; conn: string }>, code?: string) => link?.closeConns(conns, code),
    state: () => orch.state(),
    /** A repository of its own, gone with the Host. */
    repo: async (name: string): Promise<string> => {
      const dir = await makeRepo(`astera-host-${name}-`)
      cleanups.unshift(() => removeFixture(dir))
      return dir
    },
    /** Registers a repository; answers its project's id. */
    addProject: async (dir: string): Promise<string> => {
      await ok('projects-add', { path: dir })
      return orch.state().projects.at(-1)!.id
    },
    /** What a paired computer sends. */
    as:
      (name: string, over: Partial<ControllerPrincipal> = {}) =>
      (cmd: string, args: Record<string, unknown> = {}): Promise<Answer> =>
        call(cmd, args, { role: 'controller', principal: { clientId: `cli_${name}`, name, permission: 'full-control', kind: 'person', ...over }, toOthers: () => {} }),
    says: (s: Start, args: Record<string, unknown>) => ok('send', { taskId: s.taskId, dispatchId: s.dispatchId, ...args }, s.sessionId),
    reports: (s: Start, outcome: 'succeeded' | 'failed' = 'succeeded', body = 'It is done.') =>
      ok('send', { type: 'worker_done', taskId: s.taskId, dispatchId: s.dispatchId, outcome, subject: 'done', body }, s.sessionId),
    /** Ends the newest check's process. */
    endCheck: (code: number): void => {
      const entry = registry.list().filter((e) => e.meta?.kind === 'run').at(-1)
      if (!entry) throw new Error('no check runs')
      ptys.get(entry.pid)!.exit(code)
    },
    checks: () => registry.list().filter((e) => e.alive && e.meta?.kind === 'run').length
  }
}

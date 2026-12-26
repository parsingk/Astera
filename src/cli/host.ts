// astera's `host-*` commands: they ask about the Host itself rather than about orchestration.
//
// **This file must not import from `./run` — `run.ts` imports this file, and the reverse would be a
// cycle.** So `runHostCommand` below returns a value instead of printing one; `run.ts` renders it
// with `renderOk` and calls `process.exit` itself.
import fsSync, { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { HOST_PROTOCOL } from '../core/host/protocol'
import { connectHost, type HostConnection } from '../core/host/connect'
import { LAUNCHED_AS, hostSpawnPlan, hostStderr, resolveHostEntry, type HostCliPaths } from '../core/host/spawn'
import { hostRuntimeBase, hostRuntimePaths } from '../core/host/runtime'
import { HOST_STOP_WAIT_MS } from '../core/host/unresponsive'
import { siblingHostAddresses } from '../host/address'
import { answers, LEGACY_APP_NOTICE } from '../host/server'
import { encodeLine } from '../host/framing'
import net from 'node:net'
import { resolveSkillsDir } from './skills'
import { hostTarget, profilePath } from '../core/publicContract'
import type { CliError } from '../core/orchestration/cliOutput'
import { installedAt } from '../core/runtime/installed'
import { readProfileVersion } from '../core/profile/versionFile'
import { compareVersions } from '../core/versions'
import { recordsNewer } from './runtime/recordsNewer'
import { HOST_WAIT_EVERY_MS, HOST_WAIT_NOTICE_MS, hostWaitLine } from '../core/orchestration/cliKeepalive'

/** What `astera host status` reports. **Answers without a Host**: the content says what is there and
 *  the exit code says whether the Host is running, which is the pair a script needs (spec §8). */
export function hostStatus(a: {
  conn: Pick<HostConnection, 'hello'> | null
  profileDir: string
  /** How many Jobs this profile's file holds, running or not. **Reported as `jobsInProfile`, and the
   *  name matters** (ruling F57/e): `host stop` refuses over a different number — the Runs with work
   *  in flight — and both were called `jobs`, so a script could read one and act on the other. */
  jobsInProfile: number
}): Record<string, unknown> {
  if (!a.conn)
    return { running: false, protocol: HOST_PROTOCOL, features: [], profile: a.profileDir, jobsInProfile: a.jobsInProfile }
  return {
    running: true,
    pid: a.conn.hello.pid,
    version: a.conn.hello.host,
    protocol: HOST_PROTOCOL,
    features: a.conn.hello.features,
    profile: a.profileDir,
    jobsInProfile: a.jobsInProfile,
    // Leftovers Task 5: an app 1.3.25 or older is attached. The Host counts it as the app, and the
    // commands that need the app still answer APP_REQUIRED until it is updated.
    ...(a.conn.hello.legacyApp === true ? { legacyApp: true, warning: LEGACY_APP_NOTICE } : {})
  }
}

/**
 * What a `host-*` command ends with. **A failure is a `CliError`, never a success-shaped body with a
 * non-zero exit** (review I1). run.ts sends it through `fail()`, so it gets the documented envelope
 * (`ok: false`, `error.code`, `error.nextSteps`) and, under `--human`, the `error:` sentence. What the
 * old bodies carried beside their message (the refusal's counts, the log path, the profile looked in)
 * is in `error.details`.
 */
export type HostCommandResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: CliError }

/**
 * The ending for a CLI that found nobody at its own address and a Host of **another** protocol
 * serving this profile (`otherProtocolHost`, conformance audit #12).
 *
 * **9, and the state file is not read.** The address carries the protocol, so the two builds miss
 * each other: the Host is running and writing that file, which is the one condition under which the
 * file cannot answer (stateFile.ts). It is the same fact `connectFailureEnd` answers 9 for when the
 * mismatch is seen in the handshake instead of in the address.
 *
 * `details` carries both protocols and the address, so `nextSteps` can tell this 9 from the one a
 * Host that does not know a command gives (cliOutput.ts). Here rather than in run.ts because the
 * `host-*` commands below end with it too, and this file cannot import run.ts.
 */
export function siblingHostError(a: { found: { protocol: number; address: string }; cliProtocol: number }): CliError {
  return {
    code: 'VERSION_MISMATCH',
    message:
      `a Host speaking protocol ${a.found.protocol} serves this profile at ${a.found.address}, and this astera speaks protocol ${a.cliProtocol}: ` +
      'they come from different builds of Astera. That Host is running, so its state was not read from the file. ' +
      (a.found.protocol < a.cliProtocol
        ? 'It is from an older Astera. `astera host start --replace` asks it to leave, and the sessions it holds end with it; opening this Astera does the same.'
        : 'Quit Astera, stop that Host with the build that started it, then start the build you mean to use.'),
    details: { hostProtocol: a.found.protocol, hostAddress: a.found.address, cliProtocol: a.cliProtocol }
  }
}

/** What `astera host stop` reports for each of the four ways it can end (host control plane design
 *  §12). Kept pure and separate from the connecting and waiting below, the same way `hostStatus` is,
 *  so the four shapes can be checked without a socket.
 *
 *  **`'absent'` exits 0, not `HOST_NOT_RUNNING`.** Stopping something that is not there is not a
 *  failure — the person asked for no Host to be running, and none is. **`'refused'` is `CONFLICT`**,
 *  because a Host that is running and holding work is the one state this command cannot leave the way
 *  it was asked to. **`'timeout'` is `TIMEOUT`, not `stopped: true` and not a guess at either.** A
 *  Host whose event loop is wedged inside a synchronous call (measured 2026-09-22,
 *  docs/2026-09-22-host-unresponsive-recovery-design.md) never answers `retire` and never closes its
 *  socket either — silence here is a third outcome, not evidence for one of the other two, and the
 *  body says so plainly because what a person does next differs from "it left". */
export function hostStopResult(
  a:
    | { outcome: 'absent' }
    | { outcome: 'stopped' }
    | { outcome: 'refused'; sessions: number; runs: number }
    | { outcome: 'timeout'; waitedMs: number }
): HostCommandResult {
  if (a.outcome === 'absent') return { ok: true, body: { stopped: true, message: 'no Host was running' } }
  if (a.outcome === 'stopped') return { ok: true, body: { stopped: true } }
  if (a.outcome === 'timeout')
    return {
      ok: false,
      error: {
        code: 'TIMEOUT',
        message: `retire was sent, but the Host did not answer within ${a.waitedMs}ms; it may still be running (and possibly stuck)`,
        details: { waitedMs: a.waitedMs }
      }
    }
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  return {
    ok: false,
    error: {
      code: 'CONFLICT',
      // **`run`, because Runs are what is counted** (ruling F57/e). It said "Job" while counting
      // Runs, so one Job with two concurrent Runs read as two Jobs.
      message: `Cannot stop Host: ${plural(a.sessions, 'session')} and ${plural(a.runs, 'run')} are still running.`,
      // The counts a script acts on. They used to ride a success-shaped body (`ok: true` with exit 6);
      // they are the same numbers in the envelope every other refusal uses (review I1).
      details: { sessions: a.sessions, runs: a.runs }
    }
  }
}

export type RetireOutcome =
  | { outcome: 'absent' }
  | { outcome: 'stopped' }
  | { outcome: 'refused'; sessions: number; runs: number }
  | { outcome: 'timeout'; waitedMs: number }
  /** Something answers at the address and it is not this profile's Host. */
  | { outcome: 'impostor' }

/**
 * Asks this profile's Host to leave and waits for it to. `'user'` is `astera host stop`, refused while the Host holds
 * sessions or runs; `'shutdown'` is `astera runtime shutdown` (remote status design §7.10), which asked what runs first
 * and is never refused.
 *
 * A `retire` that is honoured gets no reply, only the connection ending, so this races three outcomes:
 * `retire-refused`, the socket closing on its own, or neither ever arriving because the Host's event loop is wedged
 * and cannot run the code that would send either one.
 */
export async function retireHost(a: { address: string; profileDir: string; reason: 'user' | 'shutdown'; timeoutMs: number }): Promise<RetireOutcome> {
  const connected = await connectHost({ address: a.address, profileDir: a.profileDir, app: CLI_VERSION, log: logToStderr })
  if ('error' in connected && connected.error === 'impostor') return { outcome: 'impostor' }
  if ('error' in connected) return { outcome: 'absent' }
  const outcome = await new Promise<RetireOutcome>((resolve) => {
    let offMessage: () => void = () => {}
    let offClose: () => void = () => {}
    const settle = (r: RetireOutcome): void => {
      clearTimeout(timer)
      offMessage()
      offClose()
      resolve(r)
    }
    const timer = setTimeout(() => settle({ outcome: 'timeout', waitedMs: a.timeoutMs }), a.timeoutMs)
    timer.unref?.()
    offMessage = connected.onMessage((m) => {
      if (m.t === 'retire-refused') settle({ outcome: 'refused', sessions: m.sessions, runs: m.runs })
    })
    offClose = connected.onClose(() => settle({ outcome: 'stopped' }))
    connected.call({ t: 'retire', reason: a.reason })
  })
  connected.close()
  return outcome
}

/** This file's own copy of the build-time version. `run.ts` has one too (`CLI_VERSION`) but this file
 *  cannot import it (see the note at the top), so it reads the same injected global directly rather
 *  than going without an identity to hand the Host in `hello.app`. */
const CLI_VERSION = typeof __ASTERA_VERSION__ === 'string' ? __ASTERA_VERSION__ : '0.0.0'

/** The Job count for `host status` when nothing else has already read `orchestration.json`.
 *  **A bare `JSON.parse`, deliberately** — Task 8 (this SDD series) adds a shared loader that applies
 *  the same schema migration the app applies before trusting a count from this file; until then a
 *  count from an old shape may be slightly wrong, which is acceptable for this one command. Missing
 *  or unreadable file, or a shape with no `jobs` array, both read as 0 rather than failing the whole
 *  command over a count nobody asked for as the main answer. */
function jobCountFrom(profileDir: string): number {
  try {
    const parsed = JSON.parse(readFileSync(path.join(profileDir, 'orchestration.json'), 'utf8')) as {
      jobs?: unknown[]
    }
    return Array.isArray(parsed.jobs) ? parsed.jobs.length : 0
  } catch {
    return 0
  }
}

/** `connectHost`'s signal for a broken line or a handler that threw. stdout is the one structured
 *  envelope a command prints (`run.ts` renders it), so this goes to stderr instead — the same
 *  channel `host/index.ts` uses for its own startup errors, and one a person running this directly
 *  still sees without it landing inside anything a script parses. Exported because every other
 *  command connects to the same Host and owes its stdout to the same envelope. */
export const logToStderr = (m: string): void => {
  process.stderr.write(`astera: ${m}\n`)
}

/** Where a Host could be started from, most specific first.
 *
 *  **The prepared runtime comes first for a reason that is not speed.** The app spawns from it when
 *  it exists, and a CLI that spawned from somewhere else would put a second Host at the same address
 *  — one of them wins the pipe and the other exits, which is survivable but makes "which binary is
 *  my Host" unanswerable. Same candidate order, same Host. */
export function hostStartTargets(a: {
  cliEntry: string
  execPath: string
  profileDir: string
  version: string
  runtime?: PreparedRuntime
  /** `resolveSkillsDir`'s answer. Undefined when this build's skills cannot be found, and then no CLI
   *  paths are passed at all: the Host started without them does not spawn rather than guess (§2.2). */
  skillsDir?: string
}): { execPathFor(entry: string): string; candidates: string[]; logPath: string; cli?: HostCliPaths } {
  const beside = a.cliEntry.replace(/[^/\\]+$/, 'host.js')
  const runtime = a.runtime
  return {
    // The runtime's host.js runs on the runtime's own executable, as the app spawns it. Run from this
    // CLI's Astera.exe it would lock the install folder for as long as the Host lives, which is the
    // one thing the runtime exists to avoid (scripts/host-runtime.mjs).
    execPathFor: (entry) => (runtime && entry === runtime.entryPath ? runtime.exePath : a.execPath),
    candidates: runtime ? [runtime.entryPath, beside] : [beside],
    logPath: `${a.profileDir.replace(/[\\/]+$/, '')}/host/host.log`,
    // This CLI's own binary and bundle are what a worker's `astera` shuttle runs: the same pair the
    // app passes, so a Host started from either end spawns the same workers.
    ...(a.skillsDir ? { cli: { exec: a.execPath, entry: a.cliEntry, skills: a.skillsDir } } : {})
  }
}

/** Where this build's prepared Host runtime would be, if one was shipped and this machine already
 *  has it — undefined otherwise, which falls `hostStartTargets` through to the `host.js` beside
 *  `cli.js`.
 *
 *  **Only ever looks.** Laying a runtime down is `prepareHostRuntime`'s job
 *  (`src/main/host/runtime.ts`) — 87MB of copying that the app alone owns; the CLI outlives the app
 *  by design, but it never lays anything down itself.
 *
 *  **`resourcesPath` and `readFile` are parameters, not globals** — the same choice `resolveHostEntry`
 *  makes with `exists` and `prepareHostRuntime` makes with the whole `RuntimeFs`. The one branch that
 *  matters for a released build — a prepared runtime actually being there — can otherwise only be
 *  exercised by a packaged install; injecting the read is what lets a test put a fake `runtime.json`
 *  in front of it instead. In development `runtime.json` does not exist (nothing is shipped outside a
 *  packaged build), and an unset `resourcesPath` (not a real Electron process at all) reads the same
 *  way — both fall through to "no prepared runtime" rather than failing the command, the same way
 *  `src/main/ipc.ts`'s own read of this file treats it missing. */
export interface PreparedRuntime {
  entryPath: string
  exePath: string
}

export function preparedRuntime(a: {
  profileDir: string
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  resourcesPath: string | undefined
  readFile(p: string): string
}): PreparedRuntime | undefined {
  // `userDataDir`'s last path segment is the app's own name (`astera` or `astera-dev`) — the CLI has
  // no `app.getName()` to ask, and this is the one place written down instead of hardcoding either
  // string.
  //
  // **The path rules are `a.platform`'s, not this process's** — the same reason `platform` is a
  // parameter at all. Only win32 ever gets past `hostRuntimeBase`, whose own joins are `path.win32`;
  // with the host's `path` a win32 profile read on posix is one segment with no basename, and the
  // manifest path is joined with `/` (found by running this file's tests on Linux CI).
  const p = a.platform === 'win32' ? path.win32 : path.posix
  const appName = p.basename(a.profileDir)
  const base = hostRuntimeBase({
    platform: a.platform,
    localAppData: a.env.LOCALAPPDATA,
    userData: a.profileDir,
    appName
  })
  if (!base || !a.resourcesPath) return undefined
  try {
    const manifest = JSON.parse(a.readFile(p.join(a.resourcesPath, 'host-runtime', 'runtime.json'))) as {
      node?: unknown
    }
    const nodeVersion = typeof manifest.node === 'string' ? manifest.node.trim() : ''
    if (!nodeVersion) return undefined
    const { entryPath, exePath } = hostRuntimePaths({ base, nodeVersion, appVersion: CLI_VERSION })
    return { entryPath, exePath }
  } catch {
    // No `resources/host-runtime` at all (development), or a manifest this build cannot read. Either
    // way, `hostStartTargets` falls back to the candidate beside `cli.js`.
    return undefined
  }
}

/**
 * 이 실행이 말을 걸 Host — 그 주소와, 그 Host 가 쓰는 프로필 폴더. 규칙은 SDK 패키지의 `hostTarget` 이다
 * (packages/client/src/discovery.ts) — CLI 와 @astera-app/client 가 같은 Host 를 찾는다.
 *
 * **프로필이 먼저다.** 앱이 띄운 세션에는 그 앱의 프로필 폴더가 실려 온다(`ASTERA_PROFILE_DIR`,
 * core/sessions/manager.ts) — 주소도 보고 큐도 거기서 나온다. 그 변수가 없으면(사람이 셀에서 직접
 * 부른 경우) 플랫폼에서 계산한다.
 *
 * **왜 주소가 아니라 폴더인가.** 개발본은 `-dev` 접미사를 `app.isPackaged` 로 붙이고(src/main/index.ts)
 * 그 사실을 환경변수로 내보내는 곳이 없었다 — 그래서 개발본이 띄운 워커가 설치본의 Host 에 말을
 * 걸었고, 못 보낸 보고를 설치본의 큐에 적었다(F43, 2026-09-22 실측). 주소만으로는 못 고친다:
 * 상태 파일과 보고 큐가 있는 곳은 주소가 말해 주지 않는다.
 *
 * **`ASTERA_HOST` 는 주소만 이긴다.** 특정 Host 를 손으로 가리키는 장치이고, 그 Host 가 어느
 * 프로필을 쓰는지는 여전히 주소가 말해 주지 않는다.
 *
 * **실려 온 경로는 그 플랫폼의 철자로 맞춘다.** 주소는 이 문자열의 sha256 이라(host/address.ts)
 * 같은 폴더라도 철자가 다르면 **다른** Host 를 가리킨다 — 정슬래시로 적은 것과 역슬래시로 적은
 * 것이 그렇고(`nativePath`), 끝에 구분자를 붙인 것과 안 붙인 것이 그렇다
 * (`profilePath`). 어느 쪽이든 손으로 그렇게 적으면 살아 있는 Host 를 두고
 * `running: false` 라고 답하게 되고, 그것은 이 설계가 가장 애써 피하는 거짓말이다
 * (core/orchestration/stateFile.ts 의 머리말).
 * **지금 있는 주소는 하나도 바뀌지 않는다** — 값을 실어 보내는 쪽은 전부 이미 네이티브 철자이고
 * 끝에 구분자를 붙이지 않는다(앱과 Host 는 `app.getPath('userData')` 를 그대로 싣고,
 * `userDataDir` 은 win32 에서 `nativePath` 를 태우며 끝 구분자를 이미 걷는다). 사람이 직접 적은
 * 값만 구제된다.
 *
 * **대소문자는 여기서 손대지 않는다.** win32 의 경로는 대소문자를 가리지 않으므로 그것도 같은
 * 집안이지만, 맞추려면 지금 있는 주소가 전부 바뀐다 — 위 두 줄이 안전한 이유가 바로 "아무것도
 * 안 바뀐다" 이고, 그 성질이 없다. 남겨 둔 채로 적어 둔다.
 *
 * `run.ts` 와 이 파일이 같은 값을 쓴다. 두 벌로 두면 `astera host status` 가 보는 Host 와
 * `astera jobs list` 가 묻는 Host 가 갈리는 날이 온다.
 */
export function cliHostTarget(a: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
}): { address: string; profileDir: string } {
  return hostTarget({ env: a.env, platform: a.platform, home: a.home, tmpDir: os.tmpdir() })
}

/** The profile of the Host this session's workload token belongs to (final review I1): the one whose session shuttle the
 *  session's `astera` is (`ASTERA_CLI`, `<profile>/orch/astera…`, which the session's own Host or app plants beside the
 *  token and a person pointing a call elsewhere does not change), else the session's `ASTERA_PROFILE_DIR`. Null when
 *  neither says one. */
export function tokenProfileOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix
  const cli = env.ASTERA_CLI
  if (cli) {
    const orch = p.dirname(cli)
    if (p.basename(orch) === 'orch') return profilePath(p.dirname(orch), platform)
  }
  const given = env.ASTERA_PROFILE_DIR
  return given ? profilePath(given, platform) : null
}

/**
 * The session's workload token (`ASTERA_GATEWAY_TOKEN`) for a call to the Host of `profileDir`, or undefined (final
 * review I1). Only the session's own Host is handed it: any other answers every call that carries it with 401, and has
 * no business holding it, so a CLI a person points at another profile's Host (the dev app's, while developing Astera in a
 * session) is answered as before. Its own Host is the one of `tokenProfileOf`'s profile: over the pipe, at that
 * profile's own address (`address`; an `ASTERA_HOST` naming another is another Host's), and over the loopback (no
 * `address`), whose Host proves that profile's key before anything is sent.
 */
export function workloadTokenFor(a: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; home: string; profileDir: string; address?: string }): string | undefined {
  const token = a.env.ASTERA_GATEWAY_TOKEN
  if (!token) return undefined
  const own = tokenProfileOf(a.env, a.platform)
  const same = (x: string, y: string): boolean => (a.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y)
  if (own === null || !same(own, profilePath(a.profileDir, a.platform))) return undefined
  if (a.address === undefined) return token
  const ownAddress = cliHostTarget({ env: { ...a.env, ASTERA_HOST: undefined, ASTERA_PROFILE_DIR: own }, platform: a.platform, home: a.home }).address
  return a.address === ownAddress ? token : undefined
}

/** The answer when something at the address could not prove it is this profile's Host
 *  (core/host/hostKey.ts). PERMISSION_DENIED (5): it is somebody else's, and this CLI will not talk to
 *  it. Shared with run.ts's `connectFailureEnd`, which says the same thing for every other command. */
export function impostorError(address: string, profileDir: string): { code: 'PERMISSION_DENIED'; message: string; details: Record<string, unknown> } {
  return {
    code: 'PERMISSION_DENIED',
    message: `something at ${address} answered as a Host but could not prove it is the Host of the profile ${profileDir}. Another account on this machine may be holding the address; nothing was sent to it`,
    details: { address, profileDir }
  }
}

/** How long `host start` waits for a freshly spawned Host to answer its first `hello`, and how often
 *  it checks. Generous, not tuned: a cold start pays for requiring node-pty and opening the pipe, and
 *  there is nothing else this command is doing meanwhile. */
const START_TIMEOUT_MS = 5_000
const START_POLL_MS = 200

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Says on **stderr** that `host start` or `host stop` is still waiting (stage 4 T6): nothing for
 * `HOST_WAIT_NOTICE_MS`, then `hostWaitLine` every `HOST_WAIT_EVERY_MS` until stopped.
 *
 * run.ts's `startKeepalive` cannot serve here: it pings a Host over a connection, and these two wait
 * for a Host that is not there yet or is on its way out. So this is a bare timer, and the line says
 * only what the CLI knows, which is what it is waiting for and for how long. stdout is never touched,
 * so the envelope and the exit code are what they were. `--no-keepalive` (`enabled: false`) prints
 * nothing, like every other keepalive.
 */
export function startHostNotice(a: {
  cmd: string
  enabled: boolean
  firstMs?: number
  everyMs?: number
  now?: () => number
  write?: (line: string) => void
}): { stop: () => void } {
  if (!a.enabled || hostWaitLine({ cmd: a.cmd, elapsedMs: 0 }) === null) return { stop: () => {} }
  const now = a.now ?? Date.now
  const write = a.write ?? logToStderr
  const startedAt = now()
  const say = (): void => {
    const line = hostWaitLine({ cmd: a.cmd, elapsedMs: now() - startedAt })
    if (line !== null) write(line)
  }
  let every: ReturnType<typeof setInterval> | null = null
  const first = setTimeout(() => {
    say()
    every = setInterval(say, a.everyMs ?? HOST_WAIT_EVERY_MS)
    // The command's own sockets and timers keep the process up for exactly as long as it waits.
    every.unref?.()
  }, a.firstMs ?? HOST_WAIT_NOTICE_MS)
  first.unref?.()
  return {
    stop: () => {
      clearTimeout(first)
      if (every !== null) clearInterval(every)
      every = null
    }
  }
}

/** Runs a `host-*` command and hands back what happened, without printing anything on stdout (see
 *  the note at the top of this file) — `run.ts` renders `body` and exits with `code`. `host start` and
 *  `host stop` say on stderr that they are still waiting (startHostNotice). */
/**
 * How this CLI starts a Host for a profile: the build to run, the runtime to run it on, the CLI paths it hands its
 * workers. `host start` spawns it detached; `runtime serve` spawns it in the foreground (remote runtime design §2.9).
 */
export function hostSpawnPlanFor(a: {
  profileDir: string
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  /** `astera runtime serve` starts it (remote update design §5.5). */
  served?: true
}): { plan: ReturnType<typeof hostSpawnPlan>; logPath: string } | { error: CliError } {
  const targets = hostStartTargets({
    cliEntry: process.argv[1] ?? '',
    execPath: process.execPath,
    profileDir: a.profileDir,
    version: CLI_VERSION,
    runtime: preparedRuntime({
      profileDir: a.profileDir,
      platform: a.platform,
      env: a.env,
      resourcesPath: process.resourcesPath,
      readFile: (p) => readFileSync(p, 'utf8')
    }),
    skillsDir: resolveSkillsDir({ resourcesPath: process.resourcesPath, cliEntry: process.argv[1] ?? '', exists: existsSync })
  })
  const entry = resolveHostEntry(targets.candidates, existsSync)
  if (!entry)
    return {
      error: {
        code: 'HOST_NOT_RUNNING',
        message: `no Host build found among: ${targets.candidates.join(', ')}`,
        details: { candidates: targets.candidates }
      }
    }
  const plan = hostSpawnPlan({
    execPath: targets.execPathFor(entry),
    entryPath: entry,
    profileDir: a.profileDir,
    logPath: targets.logPath,
    version: CLI_VERSION,
    cli: targets.cli,
    ...(a.env[LAUNCHED_AS] ? { launchedAs: a.env[LAUNCHED_AS] } : {}),
    ...(a.served ? { served: true as const } : {})
  })
  return { plan, logPath: targets.logPath }
}

/** How long `host start --after` waits for that process: longer than a Host takes on its way out (the commands it took,
 *  then the spawns it took). */
export const AFTER_WAIT_MS = 120_000

/** True once no process has this pid, false when one still does after `maxMs`. */
export async function waitForExit(a: { pid: number; maxMs: number; lives(pid: number): boolean; sleep(ms: number): Promise<void>; now(): number }): Promise<boolean> {
  const end = a.now() + a.maxMs
  while (a.lives(a.pid)) {
    if (a.now() >= end) return false
    await a.sleep(200)
  }
  return true
}

/** The tree root of the Host package this CLI would be in: cli.js is at <root>/app/out/main. */
export const ownRoot = (): string => path.join(path.dirname(process.argv[1] ?? ''), '..', '..', '..')
export const textOrNull = (p: string): string | null => {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}
/** The version of the Host package this CLI is from, or null when it is from none. */
export const ownPackageVersion = (): string | null => installedAt({ launchedAs: null, ownRoot: ownRoot(), realpath: () => null, readFile: textOrNull })?.version ?? null

const pidLives = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function runHostCommand(a: {
  cmd: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  /** Overrides `HOST_STOP_WAIT_MS` for `host-stop`'s wait. Test injection only, the same way
   *  `HostServerDeps`'s `idleMs`/`helloMs` and `HostClientDeps`'s `pingMs` are — nothing waits out a
   *  real 35s to prove a silent Host resolves rather than hangs. */
  stopTimeoutMs?: number
  /** `--no-keepalive`: nothing on stderr while `host start` or `host stop` waits. */
  noKeepalive?: boolean
  /** `host start --replace`: a Host of an older protocol serving this profile is asked to leave, and
   *  the sessions it holds end with it. The person's choice, never the default. */
  replace?: boolean
  /** `host start --after <pid>`: only once that process has ended (remote update design §5.5). */
  after?: number
  /** The notice's timing and its writer. Test injection only. */
  notice?: { firstMs?: number; everyMs?: number; write?: (line: string) => void }
}): Promise<HostCommandResult> {
  const notice = startHostNotice({ cmd: a.cmd, enabled: a.noKeepalive !== true, ...a.notice })
  try {
    return await runHostCommandNow(a)
  } finally {
    notice.stop()
  }
}

async function runHostCommandNow(a: {
  cmd: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  home: string
  stopTimeoutMs?: number
  replace?: boolean
  after?: number
}): Promise<HostCommandResult> {
  if (a.cmd !== 'host-status' && a.cmd !== 'host-start' && a.cmd !== 'host-stop')
    return { ok: false, error: { code: 'FAILED', message: `${a.cmd} is not implemented yet` } }

  const { address, profileDir } = cliHostTarget({ env: a.env, platform: a.platform, home: a.home })

  /** One connect attempt, turned into the pair `runHostCommand` returns — or null when nothing
   *  answered, which the two callers below read differently (a failed `status` and a `start` that
   *  still has spawning left to do are not the same null). */
  const tryStatus = async (): Promise<HostCommandResult | null> => {
    const connected = await connectHost({ address, profileDir, app: CLI_VERSION, log: logToStderr })
    // Something is there and it is not this profile's Host: not "no Host", and nothing to start one
    // beside (its address is taken). Said, rather than answered from the state file.
    if ('error' in connected && connected.error === 'impostor') return { ok: false, error: impostorError(address, profileDir) }
    if ('error' in connected) return null
    const body = hostStatus({ conn: connected, profileDir, jobsInProfile: jobCountFrom(profileDir) })
    connected.close()
    return { ok: true, body }
  }

  /** A Host of another protocol on this profile, as the 9 both `host status` and `host start` end
   *  with: the same answer `status` gives (review M5), so a script hears one story. */
  const sibling = async (): Promise<HostCommandResult | null> => {
    const found = await otherProtocolHost({ profileDir, platform: a.platform, tmpDir: os.tmpdir() })
    return found === null ? null : { ok: false, error: siblingHostError({ found, cliProtocol: HOST_PROTOCOL }) }
  }

  if (a.cmd === 'host-status') {
    const up = await tryStatus()
    if (up) return up
    const other = await sibling()
    if (other) return other
    // **No Host is a 3 in the error envelope**, with what the success body used to say in `details`:
    // the profile looked in and how many Jobs its file holds. Troubleshooting sends people here to
    // read the profile, and the message names it too.
    return {
      ok: false,
      error: {
        code: 'HOST_NOT_RUNNING',
        message: `no Host is running for the profile ${profileDir}`,
        details: hostStatus({ conn: null, profileDir, jobsInProfile: jobCountFrom(profileDir) })
      }
    }
  }

  if (a.cmd === 'host-stop') {
    const left = await retireHost({ address, profileDir, reason: 'user', timeoutMs: a.stopTimeoutMs ?? HOST_STOP_WAIT_MS })
    return left.outcome === 'impostor' ? { ok: false, error: impostorError(address, profileDir) } : hostStopResult(left)
  }

  if (a.after !== undefined && !(await waitForExit({ pid: a.after, maxMs: AFTER_WAIT_MS, lives: pidLives, sleep, now: Date.now })))
    return { ok: false, error: { code: 'TIMEOUT', message: `process ${a.after} is still there after ${AFTER_WAIT_MS / 1000} s, so no Host was started`, details: { pid: a.after } } }

  // host-start: a Host that is already there is success, not an error — the person asked for a Host
  // to be running, and one is.
  const already = await tryStatus()
  if (already) return already
  // **Not while a Host of another protocol serves this profile** (conformance audit #12). It is at
  // another address, so nothing above saw it, and a second Host would write the same state file.
  // This is the step the 9 for that case offers next, so it has to be safe to follow.
  const found = await otherProtocolHost({ profileDir, platform: a.platform, tmpDir: os.tmpdir() })
  if (found) {
    // **Only an older one, and only when asked.** Its sessions end with it, so that is the person's
    // call (`--replace`); a newer Host is never pushed aside by an older astera.
    if (a.replace !== true || found.protocol > HOST_PROTOCOL)
      return { ok: false, error: siblingHostError({ found, cliProtocol: HOST_PROTOCOL }) }
    const left = await retireOtherHost(found.address, a.stopTimeoutMs ?? HOST_STOP_WAIT_MS)
    if (!left)
      return {
        ok: false,
        error: {
          code: 'TIMEOUT',
          message: `the Host speaking protocol ${found.protocol} at ${found.address} was asked to leave and is still there, so nothing was started beside it`,
          details: { hostProtocol: found.protocol, hostAddress: found.address }
        }
      }
  }

  // Said here, where the person reads it: the Host would refuse the same and be gone (remote update design §5.6)
  const mine = ownPackageVersion()
  const writtenBy = mine === null ? null : await readProfileVersion(profileDir)
  if (mine !== null && writtenBy !== null && compareVersions(writtenBy, mine) > 0) return { ok: false, error: recordsNewer(mine, writtenBy) }

  const planned = hostSpawnPlanFor({ profileDir, platform: a.platform, env: a.env })
  if ('error' in planned) return { ok: false, error: planned.error }
  const { plan, logPath } = planned
  // Its stderr to a file beside host.log, so a Host that dies of something it could not log leaves the reason.
  const stderr = hostStderr(path.join(profileDir, 'host', 'host-stderr.log'), fsSync)
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(plan.command, plan.args, { ...plan.options, stdio: stderr.stdio })
  } finally {
    stderr.close()
  }
  // A spawn that fails arrives as an async 'error' event, not a throw — see the same handling in
  // `src/main/ipc.ts`'s `startHostClient`. The polling loop below reports the outcome either way; this
  // only keeps a failed spawn from being an unhandled process-level error.
  child.on('error', (err) => logToStderr(`the Host could not be started: ${String(err)}`))
  child.unref()

  const deadline = Date.now() + START_TIMEOUT_MS
  for (;;) {
    const up = await tryStatus()
    if (up) return up
    if (Date.now() >= deadline) break
    await sleep(START_POLL_MS)
  }
  return {
    ok: false,
    error: {
      code: 'HOST_NOT_RUNNING',
      message: `the Host did not answer within ${START_TIMEOUT_MS}ms; its log is at ${logPath}`,
      details: { logPath }
    }
  }
}

/**
 * Asks the Host at `address` to leave and waits until nothing answers there, for at most `waitMs`.
 * True once the address is free.
 *
 * **`retire` with no reason and no hello**, the way the app's `retireOlderHosts` asks an older Host:
 * that is the one message every protocol's Host has taken the same way, and the `'protocol'` retire
 * is the one a Host never refuses (protocol.ts). Nothing else is said to it. If what answers there is
 * not a Host at all, it has been sent one line it can make nothing of.
 */
async function retireOtherHost(address: string, waitMs: number): Promise<boolean> {
  logToStderr(`asking the Host at ${address} to leave; the sessions it holds end with it`)
  await new Promise<void>((resolve) => {
    const sock = net.connect(address)
    const done = (): void => {
      sock.destroy()
      resolve()
    }
    sock.on('connect', () => sock.end(encodeLine({ t: 'retire' }), done))
    sock.on('error', done)
    setTimeout(done, 2_000).unref?.()
  })
  const deadline = Date.now() + waitMs
  for (;;) {
    if (!(await answers(address))) return true
    if (Date.now() >= deadline) return false
    await sleep(START_POLL_MS)
  }
}

/**
 * A Host of **another** protocol version that serves this profile right now, or `null`.
 *
 * **Asked only on the path where this CLI found nobody at its own address** (run.ts), before it
 * answers from the state file or says there is no Host. The address carries the protocol
 * (host/address.ts), so an installed build and a development build of different protocols miss each
 * other, and the one that misses would read the file a live Host is writing, or tell the person to
 * start a second Host on the same profile (conformance audit #12).
 *
 * Cheap and bounded: one directory listing, then one connect per sibling found, in parallel, each
 * given at most a second (`answers`). Connecting is what tells a live Host from a posix socket
 * directory its Host left behind. Nothing is said on the connection, so no Host of any version is
 * asked to do anything.
 */
export async function otherProtocolHost(a: {
  profileDir: string
  platform: NodeJS.Platform
  tmpDir: string
}): Promise<{ protocol: number; address: string } | null> {
  const siblings = siblingHostAddresses({ ...a, protocol: HOST_PROTOCOL, list: (dir) => readdirSync(dir) })
  const live = await Promise.all(siblings.map((s) => answers(s.address)))
  return siblings.find((_, i) => live[i]) ?? null
}

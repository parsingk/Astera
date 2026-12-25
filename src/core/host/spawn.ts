// How the app starts the Host (design §4). Pure: the plan is a value, and the caller passes it to
// child_process.spawn — which is what makes the shape of the call testable, the same arrangement
// src/core/orchestration/exec/shuttle.ts uses for the CLI shuttle.
import type { SpawnOptions } from 'node:child_process'
import path from 'node:path'
import { INHERITED_AGENT_ENV_KEYS } from '../sessions/cliEnv'
import { HOST_ONLY_ENV } from './hostOnlyEnv'

/** Variables that belong to one agent session and must not reach the Host (the workload token among them: a Host that
 *  held one would hand it to every worker it spawns): it is not a worker, and
 *  it spawns workers of its own that would inherit them in turn. The astera ones by prefix; the
 *  Claude Code ones are exactly the session-identity list cliEnvFor clears for an app worker
 *  (INHERITED_AGENT_ENV_KEYS), not the whole CLAUDE_CODE_ family: CLAUDE_CODE_USE_BEDROCK,
 *  CLAUDE_CODE_OAUTH_TOKEN and the like are settings a person chose, and a Host worker must keep
 *  them just as an app worker does. An inherited CLAUDE_CODE_CHILD_SESSION is what turns a worker's
 *  transcript off. */
const NOT_INHERITED_ASTERA = /^(ASTERA_SESSION|ASTERA_CLI|ASTERA_SKILLS|ASTERA_GATEWAY_|ASTERA_LOOPBACK)/
const NOT_INHERITED_AGENT: ReadonlySet<string> = new Set(INHERITED_AGENT_ENV_KEYS)
const notInherited = (k: string): boolean => NOT_INHERITED_ASTERA.test(k) || NOT_INHERITED_AGENT.has(k)

export { HOST_ONLY_ENV }

/** The environment a worker the Host spawns starts from (D4): the Host's own, minus HOST_ONLY_ENV.
 *  Everything else is kept on purpose. The Host was started from the app's environment minus only
 *  the parent session's identity (hostSpawnPlan), and SessionManager then runs this through
 *  cliEnvFor exactly as the app does, so a worker sees what a worker the app spawned would. */
export function hostWorkerBaseEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (!HOST_ONLY_ENV.test(k)) base[k] = v
  return base
}

/** The three paths a Host needs before it can spawn a worker itself (§2.2): the binary and the
 *  bundle the worker's `astera` shuttle runs, and the skills folder the CLI's help reads. The app and
 *  `astera host start` know them; the Host, started as plain Node, cannot find them on its own. */
export interface HostCliPaths {
  exec: string
  entry: string
  skills: string
}

/** How the Host was launched (remote update design §5.1, §5.5), given only by `hostSpawnPlan`'s caller. The prefix keeps
 *  both from what the Host spawns. */
export const HOST_LAUNCH_ENV = { launchedAs: 'ASTERA_HOST_LAUNCHED_AS', served: 'ASTERA_HOST_SERVED' } as const
/** What the Host package's shim says about how it was called; the Host gets it as `HOST_LAUNCH_ENV.launchedAs`. */
export const LAUNCHED_AS = 'ASTERA_LAUNCHED_AS'

const HOST_CLI_ENV = { exec: 'ASTERA_HOST_CLI_EXEC', entry: 'ASTERA_HOST_CLI_ENTRY', skills: 'ASTERA_HOST_SKILLS' } as const

/** Everything up to and including the first path segment that is an asar archive. */
const ASAR_ARCHIVE = /^(.*?\.asar)(?=[\\/]|$)/

/** Whether a path exists, asked from a process with no asar layer in its `fs`. **In a packaged build
 *  the CLI entry is inside `app.asar`**, and the Host runs from the prepared runtime's plain
 *  `node.exe`, which sees `app.asar` as a file and every path through it as ENOTDIR. The worker runs
 *  the entry through Electron, which does read asar, so the path is good exactly when the archive
 *  file is there. A path with no `.asar` segment is checked as it is. The executable and the skills
 *  folder sit outside the archive in a packaged build (the install directory, and extraResources in
 *  electron-builder.yml), so for them this is the plain check; they go through it anyway, so that no
 *  path is judged by a rule that depends on which one it is. */
function existsFromPlainNode(p: string, exists: (p: string) => boolean): boolean {
  const archive = ASAR_ARCHIVE.exec(p)?.[1]
  return exists(archive ?? p)
}

/** The CLI paths this Host was started with, or the names of the variables that are unset, empty, or
 *  name a path that is not there (`existsFromPlainNode`). **Any one missing means none**: the Host
 *  does not guess a path (§2.2), so a Host started by an older app or CLI, which passes none of them,
 *  does not spawn. The `ASTERA_HOST_` prefix is what keeps all three away from the workers
 *  (HOST_ONLY_ENV). */
export function hostCliPaths(
  env: NodeJS.ProcessEnv,
  exists: (p: string) => boolean
): HostCliPaths | { missing: string[] } {
  const missing: string[] = []
  for (const name of [HOST_CLI_ENV.exec, HOST_CLI_ENV.entry, HOST_CLI_ENV.skills]) {
    const v = env[name]
    if (!v || !existsFromPlainNode(v, exists)) missing.push(name)
  }
  if (missing.length > 0) return { missing }
  return { exec: env[HOST_CLI_ENV.exec]!, entry: env[HOST_CLI_ENV.entry]!, skills: env[HOST_CLI_ENV.skills]! }
}

export interface HostSpawnPlan {
  command: string
  args: string[]
  options: SpawnOptions & { env: NodeJS.ProcessEnv; cwd: string; detached: true; stdio: 'ignore' }
}

/** The first candidate that exists, or null when the bundle was never emitted (a partial build, or a
 *  packaging mistake). Null means the app runs without a Host, which is a supported state. */
export function resolveHostEntry(candidates: string[], exists: (p: string) => boolean): string | null {
  return candidates.find(exists) ?? null
}

export function hostSpawnPlan(a: {
  execPath: string
  entryPath: string
  profileDir: string
  logPath: string
  version: string
  env?: NodeJS.ProcessEnv
  /** Absent from a caller that cannot name all three, and then the Host it starts does not spawn. */
  cli?: HostCliPaths
  /** The path the Host package's program was called by; absent for any other install. */
  launchedAs?: string
  /** `astera runtime serve` starts it, and starts another when it leaves. */
  served?: true
}): HostSpawnPlan {
  const env: NodeJS.ProcessEnv = {}
  // HOST_ONLY_ENV too: what the Host is started with is this caller's to say, never an ancestor's. A
  // parent that already carried ASTERA_HOST_CLI_* would otherwise hand them to a Host whose caller
  // could not name the paths itself, and that Host would spawn with them anyway (review M2).
  for (const [k, v] of Object.entries(a.env ?? process.env)) if (!notInherited(k) && !HOST_ONLY_ENV.test(k) && k !== LAUNCHED_AS) env[k] = v
  return {
    command: a.execPath,
    args: [a.entryPath],
    options: {
      detached: true,
      // The Host outlives the app — by a minute in slice 1, indefinitely from slice 3 — and an
      // inherited working directory would pin whatever folder the app was launched from for that
      // whole time: on win32 that blocks deleting the install directory, on posix it keeps a mount
      // busy. The profile directory is somewhere the Host already has a stake in.
      cwd: a.profileDir,
      // Nothing reads the Host's output, and a pipe nobody drains would eventually block it. Its log
      // file is where it speaks.
      stdio: 'ignore',
      // The Host is a console program started from a windowed one, so without this Windows is free to
      // give it a console of its own — a black window that flashes up behind the app. `detached`
      // already asks for DETACHED_PROCESS, which normally covers it; this says so rather than
      // relying on that mapping, and costs nothing on the platforms that ignore it.
      windowsHide: true,
      env: {
        ...env,
        ELECTRON_RUN_AS_NODE: '1',
        ASTERA_HOST_PROFILE_DIR: a.profileDir,
        ASTERA_HOST_LOG: a.logPath,
        ASTERA_HOST_VERSION: a.version,
        ...(a.launchedAs !== undefined ? { [HOST_LAUNCH_ENV.launchedAs]: a.launchedAs } : {}),
        ...(a.served ? { [HOST_LAUNCH_ENV.served]: '1' } : {}),
        ...(a.cli
          ? {
              [HOST_CLI_ENV.exec]: a.cli.exec,
              [HOST_CLI_ENV.entry]: a.cli.entry,
              [HOST_CLI_ENV.skills]: a.cli.skills
            }
          : {})
      }
    }
  }
}

/** How large the Host's stderr file may grow before a spawn starts it over. */
export const HOST_STDERR_MAX = 1 << 20

/** The few `node:fs` calls `hostStderr` makes, passed in so this file stays free of a filesystem of its own. */
export interface StderrFs {
  statSync(p: string, o: { throwIfNoEntry: false }): { size: number } | undefined
  renameSync(from: string, to: string): void
  mkdirSync(p: string, o: { recursive: true }): unknown
  openSync(p: string, flags: 'a' | 'w'): number
  closeSync(fd: number): void
}

/**
 * Where a Host's stderr goes: appended to `file` (`host/host-stderr.log`); past HOST_STDERR_MAX the file is moved to
 * `<file>.1` first, so the record of the Host that just died is kept rather than cut (final review M3).
 *
 * 2026-10-12: a Host died with every session and nothing anywhere said why. It is spawned detached with its output
 * ignored, and host.log is only what the Host itself writes, so what node.exe prints on a fatal error was lost. The
 * descriptor is the child's own once the spawn returns; `close` drops this process's copy. A file that cannot be
 * opened costs the record, never the Host: stderr is then ignored, as it always was.
 */
export function hostStderr(file: string, fs: StderrFs): { stdio: ['ignore', 'ignore', number | 'ignore']; close(): void } {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0
    if (size > HOST_STDERR_MAX) fs.renameSync(file, `${file}.1`)
    const fd = fs.openSync(file, 'a')
    return {
      stdio: ['ignore', 'ignore', fd],
      close: () => {
        try {
          fs.closeSync(fd)
        } catch {
          /* already closed */
        }
      }
    }
  } catch {
    return { stdio: ['ignore', 'ignore', 'ignore'], close: () => {} }
  }
}

/** The Windows exit codes no Host sets itself, by what each says about how it ended. */
const HOST_EXIT_CAUSES: Record<number, string> = {
  1: 'ended by another process: what taskkill /F leaves',
  134: 'node.exe aborted: host-stderr.log says why',
  0xffffffff: 'ended by another process: what Stop-Process and Process.Kill leave',
  0xc0000005: 'a crash in native code: access violation',
  0xc0000409: 'a crash in native code: fail-fast or abort',
  0xc0000374: 'a crash in native code: heap corruption',
  0xc00000fd: 'a crash in native code: stack overflow',
  0xc000013a: 'a console Ctrl event'
}

/**
 * How a Host ended, from what its 'exit' event carries, for the log of whoever started it.
 *
 * 2026-10-28: a Host died with every session a second time, again with nothing in host.log or host-stderr.log. A crash
 * in native code and a kill from outside both end it before any JavaScript runs; only the exit code tells them apart.
 * The Host's own codes (src/host/exitCodes.ts) are given as they are, since host.log already says why it left with them.
 * Elsewhere a kill or a crash arrives as a signal, and a code is only ever the Host's own.
 */
export function hostExitReason(code: number | null, signal: NodeJS.Signals | null, platform: NodeJS.Platform): string {
  if (code === null) return `signal ${signal ?? 'unknown'}`
  // libuv hands Windows' DWORD over unsigned; a caller that read it as a 32-bit int has it negative.
  const u = code < 0 ? code + 2 ** 32 : code
  const cause = platform === 'win32' ? HOST_EXIT_CAUSES[u] : undefined
  const shown = u > 0xffff ? `0x${u.toString(16).toUpperCase()}` : String(u)
  return cause ? `exit code ${shown} (${cause})` : `exit code ${shown}`
}

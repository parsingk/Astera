// The version gate of an agent added from a preset that knows how to ask its version (batch C 9): Test and every start
// (a worker's Dispatch, an external review) ask it and refuse one older than the preset's minimum, so a later downgrade
// is caught. The answer is kept per executable file and its identity (real path, modified time and size) for at most
// VERSION_KEPT_MS, as the CLI version probe keeps it (sessions/cliVersion.ts), so a start does not run the agent twice;
// Test always asks afresh, so an update the launcher's file does not show (a copied shim) is seen at once.
import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'
import { fileIdentityAsync } from '../sessions/codexNoDaemon'
import { atLeast, parseCliVersion } from '../sessions/versionCompare'
import { killProcessTree } from '../run/kill'
import { REVIEWER_PRESETS, presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { agentChildEnv, resolveAgentCommand } from './spawn'
import { declaredAgentOf } from '../agents/declared'

/** What was learnt per executable file: the identity it was learnt at, when, and the version (null: printed none to read). */
export type VersionCache = Map<string, { key: string; at: number; version: string | null }>

/** How long an answer stands for a file that looks the same (the CLI version probe's TTL). */
export const VERSION_KEPT_MS = 10 * 60_000
const VERSION_TIMEOUT_MS = 5_000

/** The process-wide answers Test and every start share. */
const shared: VersionCache = new Map()

/** What `cmd` prints, or null when it fails or outlives `timeoutMs`; then everything it started is ended too: on Windows
 *  a shim's cmd.exe and the program under it (killProcessTree), elsewhere its own process group. */
export function runVersionCommand(cmd: { file: string; args: string[] }, env: Record<string, string | undefined>, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const group = process.platform !== 'win32'
    const child = spawn(cmd.file, cmd.args, { env: env as NodeJS.ProcessEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], detached: group })
    let out = ''
    let done = false
    const finish = (v: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(v)
    }
    const timer = setTimeout(() => {
      if (group && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // already gone
        }
      } else killProcessTree(child)
      finish(null)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (c: string) => {
      if (out.length < 64_000) out += c
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code === 0 ? out : null))
  })
}

/** The first file of `name` on `pathValue` that `isExecutable` accepts (macOS, Linux): a folder or a file that cannot
 *  run is passed over, as execvp passes it. */
export function findOnPosixPath(name: string, pathValue: string, isExecutable: (file: string) => boolean): string | null {
  for (const dir of pathValue.split(':')) {
    if (dir === '') continue
    const file = path.posix.join(dir, name)
    if (isExecutable(file)) return file
  }
  return null
}

/** Whether `file` is a file this process may run (macOS, Linux), as execvp tells. */
export const isExecutableFile = (file: string): boolean => {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The version `command args` prints, by its first `x.y.z`; null when it cannot be resolved, run or read. A failed run is
 *  not kept: the next start asks again. `env`: the environment the agent gets before agentChildEnv (the driver's for the
 *  folder, the Credentials list hidden); `fresh`: ask whatever is kept, and keep the new answer. */
export async function agentVersion(
  command: string,
  args: string[],
  o: {
    platform: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    fresh?: boolean
    /** How long the run may take; absent, VERSION_TIMEOUT_MS. */
    timeoutMs?: number
    cache?: VersionCache
    now?: () => number
    resolve?: typeof resolveAgentCommand
    exec?: (cmd: { file: string; args: string[] }, env: Record<string, string | undefined>, timeoutMs: number) => Promise<string | null>
    identity?: (file: string) => Promise<string>
    which?: (name: string) => Promise<string | null>
  }
): Promise<string | null> {
  const cache = o.cache ?? shared
  const now = o.now ?? Date.now
  const resolved = await (o.resolve ?? resolveAgentCommand)({ command, args }, o.platform)
  if (!resolved.ok) return null
  // The file that changes when the agent is updated: on win32 the shim cmd.exe calls (windowsSpawn), elsewhere the file a
  // bare name finds on PATH
  let file: string | null = resolved.file
  if (o.platform === 'win32') {
    if (resolved.file === 'cmd.exe') file = resolved.args[3] ?? null
  } else if (!/[\\/]/.test(resolved.file)) {
    file = await (o.which ?? (async (n: string) => findOnPosixPath(n, process.env.PATH ?? '', isExecutableFile)))(resolved.file)
  }
  if (file === null) return null
  const key = await (o.identity ?? fileIdentityAsync)(file)
  const known = cache.get(file)
  if (!o.fresh && known !== undefined && known.key === key && now() - known.at < VERSION_KEPT_MS) return known.version
  const env = agentChildEnv(o.env ?? process.env, o.platform)
  const timeoutMs = o.timeoutMs ?? VERSION_TIMEOUT_MS
  const out = await (o.exec ?? ((cmd, e, t) => runVersionCommand(cmd, e, t)))({ file: resolved.file, args: resolved.args }, env, timeoutMs)
  if (out === null) {
    cache.delete(file)
    return null
  }
  const version = parseCliVersion(out)
  cache.set(file, { key, at: now(), version })
  return version
}

/** Whether `version` is known and older than `min`. A version that could not be read is not refused: the gate is for a
 *  known downgrade, and a changed `--version` output must not lock out an agent that works. */
export function belowMinimum(version: string | null, min: string): boolean {
  return version !== null && !atLeast(version, min)
}

/** The version found and the preset's minimum, and why the agent may not start (null: it may). */
export interface VersionCheck {
  version: string | null
  min: string | null
  refusal: string | null
}

/** The gate for `agent`: null when its preset knows no version (nothing is asked), else what was found. Never throws.
 *  `env`, `fresh` and `timeoutMs` go to agentVersion. */
export async function checkAgentVersion(
  agent: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>,
  o: { platform: NodeJS.Platform; env?: NodeJS.ProcessEnv; fresh?: boolean; timeoutMs?: number; ask?: (command: string, args: string[]) => Promise<string | null> }
): Promise<VersionCheck | null> {
  // A declared agent's rule is its plugin's (provider plugin SDK §7), asked of its command; a script has none of its own
  const declared = agent.plugin !== undefined ? declaredAgentOf(agent.plugin) : undefined
  if (agent.plugin !== undefined && (declared?.version === undefined || declared.command === undefined)) return null
  const key = presetOf(agent)
  const preset = REVIEWER_PRESETS.find((p) => p.key === key)
  const rule = declared !== undefined && declared.command !== undefined && declared.version !== undefined
    ? { name: declared.name, command: declared.command, args: declared.version.args, min: declared.version.min }
    : preset?.version !== undefined ? { name: preset.name, command: agent.command, args: preset.version.args, min: preset.version.min } : null
  if (rule === null) return null
  const min = rule.min ?? null
  let version: string | null = null
  try {
    version = await (o.ask ?? ((c, a) => agentVersion(c, a, { platform: o.platform, env: o.env, fresh: o.fresh, timeoutMs: o.timeoutMs })))(rule.command, rule.args)
  } catch {
    version = null
  }
  const refusal =
    min !== null && belowMinimum(version, min)
      ? `${rule.name} ${version} is older than ${min}, the oldest version ${declared !== undefined ? 'its plugin names' : 'Astera was checked with'}. Update it and try again.`
      : null
  return { version, min, refusal }
}

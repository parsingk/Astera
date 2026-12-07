// The version gate of an agent added from a preset that knows how to ask its version (batch C 9): Test and every start
// (a worker's Dispatch, an external review) ask it and refuse one older than the preset's minimum, so a later downgrade
// is caught. The answer is kept per executable file and its identity (real path, modified time and size, as the CLI
// version probe keeps it, sessions/cliVersion.ts), so a start does not run the agent twice.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileIdentityAsync } from '../sessions/codexNoDaemon'
import { atLeast, parseCliVersion } from '../sessions/versionCompare'
import { REVIEWER_PRESETS, presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { agentChildEnv, resolveAgentCommand } from './spawn'

/** What was learnt per executable file: the identity it was learnt at and the version (null: printed none to read). */
export type VersionCache = Map<string, { key: string; version: string | null }>

/** The process-wide answers Test and every start share. */
const shared: VersionCache = new Map()

const VERSION_TIMEOUT_MS = 5_000

/** Runs the version command with the environment the agent itself gets (agentChildEnv), not the Host's whole one. */
const runVersion =
  (platform: NodeJS.Platform) =>
  (cmd: { file: string; args: string[] }): Promise<string | null> =>
    new Promise((resolve) => {
      execFile(cmd.file, cmd.args, { windowsHide: true, encoding: 'utf8', timeout: VERSION_TIMEOUT_MS, env: agentChildEnv(process.env, platform) }, (err, stdout) =>
        resolve(err ? null : stdout)
      )
    })

/** The first file of that name on PATH (macOS, Linux). */
async function whichPosix(name: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (dir === '') continue
    const file = path.posix.join(dir, name)
    if (existsSync(file)) return file
  }
  return null
}

/** The version `command args` prints, by its first `x.y.z`; null when it cannot be resolved, run or read. A failed run is
 *  not kept: the next start asks again. */
export async function agentVersion(
  command: string,
  args: string[],
  o: {
    platform: NodeJS.Platform
    cache?: VersionCache
    resolve?: typeof resolveAgentCommand
    exec?: (cmd: { file: string; args: string[] }) => Promise<string | null>
    identity?: (file: string) => Promise<string>
    which?: (name: string) => Promise<string | null>
  }
): Promise<string | null> {
  const cache = o.cache ?? shared
  const resolved = await (o.resolve ?? resolveAgentCommand)({ command, args }, o.platform)
  if (!resolved.ok) return null
  // The file that changes when the agent is updated: on win32 the shim cmd.exe calls (windowsSpawn), elsewhere the file a
  // bare name finds on PATH
  let file: string | null = resolved.file
  if (o.platform === 'win32') {
    if (resolved.file === 'cmd.exe') file = resolved.args[3] ?? null
  } else if (!/[\\/]/.test(resolved.file)) {
    file = await (o.which ?? whichPosix)(resolved.file)
  }
  if (file === null) return null
  const key = await (o.identity ?? fileIdentityAsync)(file)
  const known = cache.get(file)
  if (known !== undefined && known.key === key) return known.version
  const out = await (o.exec ?? runVersion(o.platform))({ file: resolved.file, args: resolved.args })
  if (out === null) {
    cache.delete(file)
    return null
  }
  const version = parseCliVersion(out)
  cache.set(file, { key, version })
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

/** The gate for `agent`: null when its preset knows no version (nothing is asked), else what was found. Never throws. */
export async function checkAgentVersion(
  agent: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>,
  o: { platform: NodeJS.Platform; ask?: (command: string, args: string[]) => Promise<string | null> }
): Promise<VersionCheck | null> {
  const key = presetOf(agent)
  const preset = REVIEWER_PRESETS.find((p) => p.key === key)
  if (preset?.version === undefined) return null
  const min = preset.version.min ?? null
  let version: string | null = null
  try {
    version = await (o.ask ?? ((c, a) => agentVersion(c, a, { platform: o.platform })))(agent.command, preset.version.args)
  } catch {
    version = null
  }
  const refusal =
    min !== null && belowMinimum(version, min)
      ? `${preset.name} ${version} is older than ${min}, the oldest version Astera works with. Update it and try again.`
      : null
  return { version, min, refusal }
}

// Who starts the new version once this Host is gone (remote update design §5.5). `astera runtime serve` ends with this
// Host, and what keeps it running starts the installed one. With no `serve`, the installed program is started now, apart
// from this process: it waits for this one to end and then starts a Host, as `astera host start` does.
import type { spawn as nodeSpawn } from 'node:child_process'
import { hostWorkerBaseEnv } from '../../core/host/spawn'

export async function handOver(d: {
  served: boolean
  /** What started this Host is gone (a `serve` that was killed), so nothing waits for its end. */
  orphaned: boolean
  /** Where this Astera was launched from; what is installed there now is the new version. */
  launchedAs: string | null
  /** This Host's own command line (`hostCliPaths`), for one that does not know how it was launched. */
  cli: { exec: string; entry: string } | null
  profileDir: string
  pid: number
  env: NodeJS.ProcessEnv
  spawn: typeof nodeSpawn
  log(message: string): void
}): Promise<boolean> {
  if (d.served && !d.orphaned) return true
  const line = d.launchedAs !== null ? [d.launchedAs] : d.cli !== null ? [d.cli.exec, d.cli.entry] : null
  if (line === null) {
    d.log('update: how this Astera was launched is not known, so nothing could start the new version')
    return false
  }
  const [file, ...before] = line
  return new Promise((resolve) => {
    const failed = (e: unknown): void => {
      d.log(`update: ${file} could not be started: ${e instanceof Error ? e.message : String(e)}`)
      resolve(false)
    }
    try {
      const child = d.spawn(file, [...before, 'host', 'start', '--after', String(d.pid), '--json'], {
        detached: true,
        stdio: 'ignore',
        cwd: d.profileDir,
        env: { ...hostWorkerBaseEnv(d.env), ASTERA_PROFILE_DIR: d.profileDir }
      })
      child.once('error', failed)
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch (e) {
      failed(e)
    }
  })
}

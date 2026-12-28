// Whether the agent a session is about to be started with is on this computer (remote verification design, RW-25). Off
// Windows node-pty forks before it runs the program: one that is not there opened a terminal that ended at once, and the
// caller had been told of a session that started. On a remote that is all a person sees of it, on another computer. So it
// is looked up first as execvp will look it up, on the PATH this process has, as an agent terminal's program is
// (host/agentTerminals.ts resolveTerminalCommand). On Windows the open of the terminal refuses it itself.
//
// After ensureInstallDirOnPath, which puts the folder Claude Code's own installer uses on that PATH.
import { findOnPosixPath, isExecutableFile } from '../acp/version'

/** Begins the refusal; the app says it in its own words (lib/spawnErrors.ts). */
export const CLI_MISSING = 'CLI_MISSING'

export function requireCli(
  name: 'claude' | 'codex',
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; isExecutable?: (file: string) => boolean } = {}
): void {
  if ((o.platform ?? process.platform) === 'win32') return
  if (findOnPosixPath(name, (o.env ?? process.env).PATH ?? '', o.isExecutable ?? isExecutableFile) !== null) return
  throw new Error(
    `${CLI_MISSING}: ${name} is not on the PATH the Astera Host runs with, so nothing was started. Install it on this computer, or put its folder on that PATH: astera runtime status shows where each program is found`
  )
}

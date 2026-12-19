// Starting an external reviewer's agent (design 3.5): what environment it gets and what exactly is handed to child_process.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { MANAGED_ENV_KEYS, INHERITED_AGENT_ENV_KEYS } from '../sessions/cliEnv'
import { AGENT_SHELL_ENV } from '../sessions/cliEnvKeys'
import { HOST_ONLY_ENV } from '../host/spawn'
import { fitsWindowsCommandLine, resolveWindowsExecutable, windowsSpawn } from '../sessions/windowsExecutable'
import { ensureOnWindowsPath } from '../sessions/windowsPath'
import { ensureInstallDirOnPath } from '../sessions/installDirPath'
import type { InstallableCli } from '../install/cliInstall'
import { COPILOT_APPROVES } from '../agents/copilotAccount'
import { DSH_PERMISSION, GROK_APPROVES } from '../agents/homeAgents'
import { copilotAcpArgs } from '../agents/copilotSignIn'
import { isRelativeCommandPath, presetOf, type ExternalReviewer } from '../settings/externalReviewers'
import { isPiChat, piArgsOf, piChatStart } from './piAdapter'
import { declaredStartOf } from '../agents/declared'
import { declaredCommandOf } from '../agents/declaredStart'

const WITHHELD: ReadonlySet<string> = new Set<string>([...MANAGED_ENV_KEYS, ...INHERITED_AGENT_ENV_KEYS, ...COPILOT_APPROVES, GROK_APPROVES, DSH_PERMISSION])

/** Whether the agent asks before it acts: a chat or a worker asks unless the person said not to, a reviewer only reads. */
export type AgentPermission = 'ask' | 'skip' | 'read-only'

/** DeepSeek Harness's sandbox modes (its sandbox README): workspace-write writes in the folder unasked and asks to go
 *  further, which is how it runs where nobody set one; read-only asks before any write. */
const DSH_MODES: Readonly<Record<AgentPermission, string>> = { ask: 'workspace-write', skip: 'danger-full-access', 'read-only': 'read-only' }

/** An agent whose start says whether it asks (DeepSeek Harness), which no option of its session changes later. */
export const decidesAskingAtStart = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): boolean => presetOf(r) === 'deepseek-harness'

/** The environment an external agent gets: `base` without what Astera plants for its own sessions, the parent session's
 *  identity and the Host's own switches, so the agent is never taken for one of them or handed their tokens. NO_BROWSER:
 *  a login the agent wants must not open a window on a Host that has no one in front of it. On win32 the agent runs in
 *  the reviewed folder, and Windows looks there for a program before PATH: NoDefaultCurrentDirectoryInExePath turns that
 *  off for whatever the agent starts (as npmEnv does, host/plugins/npm.ts), set once under one case (final fix wave A2). */
export function agentChildEnv(base: NodeJS.ProcessEnv, platform: NodeJS.Platform): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(base)) {
    if (WITHHELD.has(k) || HOST_ONLY_ENV.test(k)) continue
    if (platform === 'win32' && k.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') continue
    env[k] = v
  }
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1'
  env.NO_BROWSER = 'true'
  return env
}

/** What cmd.exe reads as its own syntax inside an argument, however it is quoted: `&|<>` run or redirect, `^` escapes,
 *  `%` and `!` expand, a double quote ends the quoting, and a line break ends the command (measured: `--x=a&echo INJECTED`
 *  ran `echo` through a `.cmd` shim). */
export const CMD_UNSAFE = /[&|<>^%!"\r\n]/

/** The extensions cmd.exe tries for a name without one, in its order. */
const SHIM_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd']

const ensureFound = async (name: string): Promise<void> => {
  await ensureOnWindowsPath([name])
  // The helper types its names as the two CLIs Astera installs; for any other name it only looks the name up on PATH
  await ensureInstallDirOnPath([name as InstallableCli])
}

export type ResolvedCommand = { ok: true; file: string; args: string[]; env?: Record<string, string> } | { ok: false; error: string }

/** What to hand child_process for `r`. A bare name is looked up on the PATH of this process after checking for a CLI
 *  installed since it started; on win32 a `.cmd` shim goes through cmd.exe as windowsSpawn does for every tool.
 *  An absolute command is a path and is not looked up (findOnWindowsPath), but npm writes `gemini`, `gemini.cmd` and
 *  `gemini.ps1` side by side, and `C:\...\npm\gemini` alone would be the shell script no Windows loader runs: an
 *  absolute command with none of cmd.exe's extensions takes the first of them that exists beside it.
 *  Refused (final fix wave A2): a relative path, which the settings refuse too but a hand-edited file can hold between a
 *  save and a review; and, for a command that runs through cmd.exe, an argument holding what cmd.exe reads as syntax.
 *  A registration is given whole: its ACP start may need an argument more (copilotAcpArgs), a variable that goes over the
 *  registration's own (`env`), or another program in front of it (piAdapter.ts). */
export async function resolveAgentCommand(
  r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'env' | 'plugin'> & { name?: string },
  platform: NodeJS.Platform,
  o: { ensure?: (name: string) => Promise<void>; resolve?: (name: string) => string | null; exists?: (p: string) => boolean; permission?: AgentPermission } = {}
): Promise<ResolvedCommand> {
  if (r.plugin !== undefined) return resolveDeclared({ plugin: r.plugin, name: r.name ?? r.plugin }, platform, o)
  if (isRelativeCommandPath(r.command))
    return { ok: false, error: `the command ${r.command} is a relative path, which would run from the reviewed folder. Use a name found on PATH or an absolute path.` }
  if (!/[\\/]/.test(r.command)) await (o.ensure ?? ensureFound)(r.command)
  const args = await copilotAcpArgs(r)
  // Its own settings can let a command run unasked where a sandbox of its own is on; DeepSeek reads whether it asks from
  // the environment when it starts, a value of the person's withheld (agentChildEnv) and the registration's refused. Hermes's
  // shell carries no session of Astera's, only the mark that it is an agent's (spec 2026-12-19 decision 7)
  const preset = presetOf(r)
  const env: { env?: Record<string, string> } =
    preset === 'grok' ? { env: { [GROK_APPROVES]: '0' } }
    : preset === 'deepseek-harness' ? { env: { [DSH_PERMISSION]: DSH_MODES[o.permission ?? 'ask'] } }
    : preset === 'hermes' ? { env: { [AGENT_SHELL_ENV]: '1' } }
    : {}
  if (platform !== 'win32') return isPiChat(r) ? piChatStart(r.command, piArgsOf(args), platform) : { ok: true, file: r.command, args, ...env }
  let command = r.command
  if (path.win32.isAbsolute(command) && !SHIM_EXTENSIONS.includes(path.win32.extname(command).toLowerCase())) {
    const exists = o.exists ?? existsSync
    const sibling = SHIM_EXTENSIONS.map((ext) => command + ext).find((p) => exists(p))
    if (sibling !== undefined) command = sibling
  }
  const resolve = o.resolve ?? resolveWindowsExecutable
  if (isPiChat(r)) return piChatStart(resolve(command) ?? command, piArgsOf(args), platform)
  const spawnable = windowsSpawn(command, args, resolve)
  if (spawnable.file === 'cmd.exe') {
    for (const a of args) {
      const unsafe = CMD_UNSAFE.exec(a)?.[0]
      if (unsafe !== undefined)
        return { ok: false, error: `this command runs through cmd.exe, which cannot carry ${unsafe === '\r' || unsafe === '\n' ? 'a line break' : unsafe} in an argument` }
    }
  }
  if (!fitsWindowsCommandLine(spawnable.file, spawnable.args))
    return { ok: false, error: `The command line for ${r.command} is longer than Windows can run. Shorten its arguments.` }
  return { ok: true, file: spawnable.file, args: spawnable.args, ...env }
}

/** A declared agent's chat side (provider plugin SDK §7): refused in the list's words when it cannot start; its command
 *  resolved as any command is (PATH, the shim, cmd.exe's refusals); its script started by Astera's Node with the
 *  installed path whole, which no shell reads, once the file is there. */
async function resolveDeclared(
  r: { plugin: string; name: string },
  platform: NodeJS.Platform,
  o: { ensure?: (name: string) => Promise<void>; resolve?: (name: string) => string | null; exists?: (p: string) => boolean }
): Promise<ResolvedCommand> {
  const start = declaredStartOf(r, 'acp')
  if (!start.ok) return { ok: false, error: start.error }
  const line = declaredCommandOf(start.agent, 'acp', platform)
  if (start.agent.script === undefined) return resolveAgentCommand({ command: line.command, args: line.args }, platform, o)
  if (!(o.exists ?? existsSync)(line.args[0])) return { ok: false, error: `${r.name} cannot start: the plugin's file ${start.agent.script} is not there` }
  if (platform === 'win32' && !fitsWindowsCommandLine(line.command, line.args))
    return { ok: false, error: `The command line for ${r.name} is longer than Windows can run. Shorten its arguments.` }
  return { ok: true, file: line.command, args: line.args, ...(line.env !== undefined ? { env: line.env } : {}) }
}

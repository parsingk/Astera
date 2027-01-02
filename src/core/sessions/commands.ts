import { claudeLaunchArgs } from '../chat/claudeProtocol'
import { sandboxUnavailable } from '../sandbox/unavailable'
import { resolveWindowsExecutable, windowsSpawn } from './windowsExecutable'

/** Where a CLI is on win32, by PATH alone — injected so a test can say where `claude` lives. The
 *  default asks this process's PATH (windowsExecutable.ts says why the working directory never takes
 *  part). */
export type ResolveExecutable = (name: string) => string | null

export interface SpawnCommand {
  file: string
  args: string[]
}
export type CommandBuilder = (opts: {
  resumeSessionId?: string
  settingsFile?: string
  bypassPermissions?: boolean
  /** Extra working directories for the session (Claude's --add-dir). Claude only. Claude Code asks each session whether
   *  it trusts an added directory, so the screenshot folder Design Mode writes to is not given this way any more: it is
   *  readable through a read rule in the settings file (previewShotsReadRule). */
  addDirs?: string[]
  resumePrompt?: string // codex only — the carry-on-working phrase appended after resume
  /** The initial prompt for an interactive session. Carried as the last positional argument.
   *  sanitizeResumePrompt is not applied — the caller (the coordinator) checks for forbidden characters and
   *  rejects them up front, so stripping characters here would silently break that path. */
  initialPrompt?: string
  /** codex only: what Astera tells the session at start, carried as `-c developer_instructions=…`
   *  (sessionContext.ts, codexDeveloperInstructions — Claude gets the same lines from a hook). */
  developerInstructions?: string
  /** Shared extensions' arguments (Agent Control Plane release 1): Claude `--plugin-dir <folder>`s and `--mcp-config
   *  <file>`, Codex `-c mcp_servers.*` overrides, from the spawn-time resolver (core/extensions/resolve.ts). */
  extraArgs?: string[]
  /** codex only: the sandbox (sandbox design §6), `-a never` and the Astera permission profile from codexSandboxArgs
   *  (core/sandbox/codexProfile.ts). Set, it takes the bypass flag's place and the bypass flag is left out. Claude's
   *  sandbox is a settings file, not arguments, so its builder ignores this. */
  sandboxArgs?: string[]
}) => SpawnCommand

export function buildClaudeCommand(platform: NodeJS.Platform, resolve: ResolveExecutable = resolveWindowsExecutable): CommandBuilder {
  return ({ resumeSessionId, settingsFile, bypassPermissions, addDirs, initialPrompt, extraArgs }) => {
    const args: string[] = []
    // Injects a session-scoped statusLine via --settings (the global settings.json is left alone) — goes before resume
    if (settingsFile) args.push('--settings', settingsFile)
    // Shared extensions, ahead of the variadic --add-dir so nothing reads them as one more directory
    if (extraArgs && extraArgs.length > 0) args.push(...extraArgs)
    // --add-dir is variadic.
    if (addDirs && addDirs.length > 0) args.push('--add-dir', ...addDirs)
    if (resumeSessionId) args.push('--resume', resumeSessionId)
    // Starts without permission prompts
    if (bypassPermissions) args.push('--dangerously-skip-permissions')
    // **`--` first, always.** The prompt is a positional argument and `--add-dir` above is variadic,
    // so with nothing between them the CLI reads the prompt as one more directory to grant — an
    // unreadable one, silently ignored — and the session comes up at an empty REPL having been told
    // nothing (measured on claude 2.1.268: `-p --add-dir <dir> "say PONG"` answers "Input must be
    // provided…", the same call with `--` answers PONG). Every launch that carries a prompt but no
    // permission bypass and no resume took that shape: the Job coordinator (main/ipc.ts's
    // startCoordinator withholds `bypassPermissions` on purpose) and the worker beside it, so a Job
    // sat at `ready` with a live session that had never been asked for anything.
    // Unconditional rather than only when addDirs is set: the fence costs one token and states the
    // rule once, where a condition would have to be revisited by whoever adds the next option.
    if (initialPrompt) args.push('--', initialPrompt)
    // On win32 claude may be a .cmd shim, which only cmd.exe can start — by its absolute path, never
    // by name (windowsExecutable.ts: a name would be looked up in the session's own folder first)
    return platform === 'win32' ? windowsSpawn('claude', args, resolve) : { file: 'claude', args }
  }
}

/** Strips shell metacharacters out of the resume prompt.
 *
 *  On win32 codex comes up as `cmd.exe /c codex resume <id> <prompt>`. node-pty quotes arguments by the
 *  MSVCRT rule (\"), but cmd.exe does not read `\"` as an escape — a prompt containing a quote has its
 *  quoting broken and fails to start (that is, the tab dies at the moment of the automatic switch), and a
 *  prompt containing `&` or `|` with no whitespace is not quoted by node-pty at all, so cmd runs it as
 *  separate commands (a UI text field → shell injection path).
 *
 *  Why removal was chosen over fixing the quoting: cmd.exe's quoting rules have too many exceptions, and
 *  hand-writing a complete escape would itself become a new bug surface. The prompt is only a human-readable
 *  resume phrase, so its meaning survives losing these characters. Sending a different string per platform
 *  would make reproduction harder, so the rule is kept common.
 *  (Replaced with a space, then whitespace is collapsed — a newline also cuts the cmd command line, so it is
 *  folded in the same way.)
 *
 *  `%` is stripped as well: cmd.exe's percent expansion (%VAR%) happens before metacharacter handling, so
 *  even with all of the above removed, a surviving `%NAME%` brings the separate-execution path back. Even
 *  with no malice involved, the prompt can be silently substituted with an environment variable's value and
 *  a different sentence reaches codex.
 *
 *  Exported so a second argv call site can reuse the same rule instead of inventing its own — see
 *  codexCoordinator.ts's blank-slate roll, which sanitizes a conversation briefing before it becomes
 *  initialPrompt (the initialPrompt field above deliberately does not sanitize on its own). */
/** The characters a prompt handed to a CLI on its command line must not carry: on win32 the launch
 *  goes through cmd.exe, which reads `"` `&` `|` `<` `>` `^` as syntax and expands `%NAME%`, and a
 *  line break ends the command line. A caller that puts an outside text on the command line checks
 *  this first and refuses, rather than stripping (the coordinator's worker launch, `sessions create`).
 *  Common to every platform on purpose, so a prompt that works here works there. */
export const LAUNCH_FORBIDDEN = /["&|<>^%\r\n]/

export function sanitizeResumePrompt(prompt: string): string {
  return prompt
    .replace(/["&|<>^%]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A briefing pointer as Codex's command line would carry it, or null when sanitizeResumePrompt would change it: a pointer
 *  it garbles names a file that is not there, so the caller refuses its smart start rather than send it (the history
 *  resume's historyResumePlan, and a continue in another agent's conversation: main/continueBrief.ts). */
export function argvSafePointer(pointer: string): string | null {
  const safe = sanitizeResumePrompt(pointer)
  return safe === pointer ? safe : null
}

/** The codex CLI command builder. settingsFile (Claude statusLine only) is ignored.
 *  resumePrompt is an optional argument of codex resume — unlike Claude's, it does not need to be typed into
 *  the PTY. `noDaemon` says whether this codex takes `--no-daemon` (codexNoDaemon.ts: without it a session's
 *  shell runs in another session's environment); the default asks nothing and leaves the flag out, so only
 *  the real wiring (providers/descriptor.ts) runs a binary to find out. */
export function buildCodexCommand(
  platform: NodeJS.Platform,
  resolve: ResolveExecutable = resolveWindowsExecutable,
  noDaemon: () => boolean = () => false
): CommandBuilder {
  return ({ resumeSessionId, bypassPermissions, resumePrompt, initialPrompt, developerInstructions, extraArgs, sandboxArgs }) => {
    // **No update check, ever.** With an update out, codex opens on "Update available … 1. Update now
    // 2. Skip" (measured 2026-10-07, 0.160.0 with 0.160.1 out), and a worker, a coordinator or a roll's
    // respawn has nobody in front of it to answer: the Job just stops. Settled for every session Astera
    // starts, a person's own tabs included; codex run outside Astera still says so. Ahead of `resume`,
    // where a root option reaches that subcommand too (measured: the menu without it, the session picker
    // with it). Not gated like --no-daemon: codex takes an unknown `-c` key and starts as usual.
    //
    // **No offer to switch models near a limit, either.** Above 90% of one, codex opens "Switch to <a smaller model>" by itself
    // once a turn is over (measured 2026-12-30, 0.172.0): what is then typed for the session is lost, and its Enter takes
    // the first choice, which changes the model. The rollout says a turn ended, so nothing here could tell. The limit itself is
    // still said, in a line of its own.
    const args: string[] = ['-c', 'check_for_update_on_startup=false', '-c', 'notice.hide_rate_limit_model_nudge=true']
    // Ahead of `resume` for the same reason. A value holding cmd.exe syntax is left out rather than
    // carried: it would break the launch itself, and a briefing is not worth a session that never starts.
    if (developerInstructions && !LAUNCH_FORBIDDEN.test(developerInstructions))
      args.push('-c', `developer_instructions=${developerInstructions}`)
    // Shared extensions' -c overrides, root options like the two above, so they reach `resume` too
    if (extraArgs && extraArgs.length > 0) args.push(...extraArgs)
    if (resumeSessionId) {
      args.push('resume', resumeSessionId)
      const safe = resumePrompt ? sanitizeResumePrompt(resumePrompt) : ''
      if (safe) args.push(safe) // a prompt that was nothing but metacharacters is not carried as an empty argument
    }
    const daemonless = noDaemon()
    // A sandboxed session's shell must run in its own server: one attached to another session's daemon would run its
    // tools in that session's environment and outside this session's sandbox. A codex that cannot say so does not
    // start in the sandbox at all (E5), rather than start outside it.
    if (sandboxArgs && !daemonless) throw sandboxUnavailable('codex-daemon codex')
    if (daemonless) args.push('--no-daemon')
    // The sandbox's `-a never` and permission profile stand where the bypass flag would: the session never asks, and
    // every command still runs inside Codex's sandbox, which the bypass flag would have turned off
    if (sandboxArgs) args.push(...sandboxArgs)
    // Starts without permission prompts — the counterpart to Claude's --dangerously-skip-permissions (measured on codex 0.143)
    else if (bypassPermissions) args.push('--dangerously-bypass-approvals-and-sandbox')
    if (initialPrompt) args.push(initialPrompt)
    return platform === 'win32' ? windowsSpawn('codex', args, resolve) : { file: 'codex', args }
  }
}

/** A chat session's line process: `codex app-server`, spoken over stdio (chat-sessions design §6.5,
 *  core/chat/codexProtocol.ts). No resume/bypass/prompt args here — those are protocol calls the
 *  adapter makes once the process is up (thread/start, thread/resume), not argv. Same win32 wrapping
 *  as buildCodexCommand, for the same reason: on win32 codex may be a shim the shell must resolve. */
export function buildCodexAppServerCommand(
  platform: NodeJS.Platform,
  resolve: ResolveExecutable = resolveWindowsExecutable,
  /** Shared extensions' `-c` overrides; app-server takes `-c` as its own option (measured, codex 0.160). */
  extraArgs: string[] = [],
  /** The sandbox (sandbox design §6): the permission profile's `-c` values without `-a never` (appServerSandboxArgs,
   *  core/sandbox/codexProfile.ts), after the extensions' as a terminal session has them. The app-server takes no
   *  `--no-daemon`: it is the server its own commands run in (inventory §23.2). */
  sandboxArgs: string[] = []
): { file: string; args: string[] } {
  const args = ['app-server', ...extraArgs, ...sandboxArgs]
  return platform === 'win32' ? windowsSpawn('codex', args, resolve) : { file: 'codex', args }
}

/** A sandboxed Task's check as Codex's own sandbox helper runs it (Task K): `codex sandbox <the profile's -c values> --
 *  <command>`, "a command under the same policies Codex uses internally" (learn.chatgpt.com/docs/developer-commands,
 *  `codex sandbox`), with the same win32 wrapping as the other codex commands. `sandboxArgs` are the session's profile
 *  without `-a never` (appServerSandboxArgs), the shape the S2 measurement ran (scripts/measure/s2.mjs). */
export function buildCodexSandboxCommand(
  platform: NodeJS.Platform,
  sandboxArgs: string[],
  command: string[],
  resolve: ResolveExecutable = resolveWindowsExecutable
): { file: string; args: string[] } {
  const args = ['sandbox', ...sandboxArgs, '--', ...command]
  return platform === 'win32' ? windowsSpawn('codex', args, resolve) : { file: 'codex', args }
}

/** A chat session's line process for Claude: `claude --output-format stream-json …`, spoken over stdio
 *  (chat-sessions design §6.5's Claude sibling, core/chat/claudeProtocol.ts). Unlike Codex's app-server
 *  command, resume/bypass/model are argv here (Claude has no equivalent of thread/resume) — built by
 *  claudeLaunchArgs so this and the adapter's own reasoning about those flags never drift apart. Same
 *  win32 wrapping as buildCodexAppServerCommand, for the same reason: on win32 claude may be a shim the
 *  shell must resolve. */
export function buildClaudeChatCommand(
  platform: NodeJS.Platform,
  opts: { resumeSessionId?: string; bypass: boolean; model?: string | null; effort?: string | null; extraArgs?: string[] },
  resolve: ResolveExecutable = resolveWindowsExecutable
): { file: string; args: string[] } {
  const args = [...claudeLaunchArgs(opts), ...(opts.extraArgs ?? [])]
  return platform === 'win32' ? windowsSpawn('claude', args, resolve) : { file: 'claude', args }
}

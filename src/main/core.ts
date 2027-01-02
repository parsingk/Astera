import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { existsSync, promises as fsp } from 'node:fs'
import { lineLog } from '../core/log/logWriter'
import { agentHistorySources } from '../core/agentHistory/sources'
import { sweepSnapshotCopies } from '../core/agentHistory/snapshot'
import { app, net } from 'electron'
import { AccountRegistry } from '../core/accounts/registry'
import { PROVIDERS, providerOf } from '../core/providers/meta'
import { makeDescriptors, descriptorOf, isAmbientDir, type ProviderDescriptor } from '../core/providers/descriptor'
import { SessionManager, askCodexWindowsReady, defaultSpawnChecks } from '../core/sessions/manager'
import { setProbeLog } from '../core/sessions/pathProbe'
import { usePiAdapter } from '../core/acp/piAdapter'
import { nodePtyFactory } from '../core/sessions/nodePtyFactory'
import { createPtyRouter } from './host/ptyRouter'
import { createProcRouter } from './host/procRouter'
import { shippedHostExe } from './host/runtimeInstall'
import { hostRuntimeBase } from '../core/host/runtime'
import { nodeProcFactory } from './chat/nodeProcFactory'
import { ChatSessionManager } from '../core/chat/manager'
import { HistoryIndex } from '../core/history/index'
import { SessionCwdCache } from '../core/history/sessionCwdCache'
import { ProjectSettings } from '../core/projects/settings'
import { StatusLineManager, resolveNodePath, withUseReports } from '../core/sessions/statusline'
import { RateLimitFetcher, type FetchLike } from '../core/usage/rateLimitFetcher'
import { CodexUsageFetcher } from '../core/usage/codexUsage'
import { AccountUsageStore } from '../core/usage/accountUsageStore'
import { parseStatusLinePayload } from '../core/usage/statusline'
import { defaultAccountIdOf } from '../core/accounts/defaultAccount'
import { RollConfigStore } from '../core/rolling/config'
import { SchedulerConfigStore } from '../core/scheduler/config'
import { RunConfigStore } from './runConfigStore'
import { KubeTargetStore } from './kube/targetStore'
import { OpenedReposStore } from './git/openedRepos'
import { RunManager } from '../core/run/runManager'
import { TerminalManager } from './terminalManager'
import { WorktreeRegistry, defaultWorktreeRoot } from '../core/worktrees/registry'
import { LocalHistoryStore } from '../core/localHistory/store'
import { ghostAccounts } from '../core/accounts/ghosts'
import { suggestableCandidates } from '../core/accounts/suggest'
import { AppSettingsStore } from './appSettingsStore'
import { KeybindingsStore } from './keybindingsStore'
import { pickInitialLang } from '../core/i18n/locale'
import { setPseudoLocalization } from '../core/i18n/pseudo'
import type { Lang, Message } from '../core/i18n'
import type { Account, DetectCandidate, Provider, SessionUsage } from '../core/types'
import type { PtyFactory } from '../core/sessions/pty'
import type { ProcFactory } from '../core/sessions/proc'
import type { BypassSignal } from '../core/sessions/retryBypass'
import { detectBypassableManager, locateCli, locateProgram } from './cliLocate'
import { createAgentDetection, type AgentAccountsPort } from './agentDetect'
import { createAgentAccounts, runAgent, type AgentAccountStore } from './agentAccounts'
import { agentChildEnv } from '../core/acp/spawn'
import { agentVersion } from '../core/acp/version'
import type { AccountPreset } from '../core/agents/agentAccount'
import { applyRegistrationEnv } from '../core/agents/registrationEnv'
import { createAgentRegistrations, hostAgentCheckRecorder, hostAgentUseRecorder, type AgentRegistrations, type HostCall } from './agentRegistrations'
import { shellLine } from '../core/shellLine'
import { createCapabilityCache, type CapabilityCache } from '../core/extensions/capabilityCache'
import { readPolicyMode } from '../core/audit/policy'
import type { EnforceStart } from '../core/audit/enforce'
import { cliVersionProbe, enforceBlocker } from '../core/sessions/cliVersion'
import { claudeSandboxStart, shellCodexOf } from '../core/sandbox/claudeStart'
import { cliEnvFor } from '../core/sessions/cliEnv'
import { resolveWindowsExecutable } from '../core/sessions/windowsExecutable'
import { srtCheckRunner } from '../core/sandbox/srtCheck'
import { codexCheckRunner } from '../core/sandbox/checkRunner'
import { codexExcludesWriter } from '../core/sandbox/gitExcludes'
import { hostAddress } from '../core/publicContract'
import { appKeyPath } from '../core/host/hostKey'
import { agentAccountFolders, agentLoginEntries, agyLoginEntries, homeLoginEntries, ensureOwnFolders, installRootOf, localAsteraDir, nodeLinkLook, presentOrNull, publicShuttleFiles, sandboxReadOnly, updaterCacheDir, type DenyEntry } from '../core/sandbox/locations'
import { binDirFor } from '../core/orchestration/cliInstall'
import { shuttleNames } from '../core/orchestration/exec/shuttle'
import { HOST_PROTOCOL } from '../core/host/protocol'
import { createManagedHooksCheck } from '../core/sessions/managedHooks'
import { codexNoDaemonProbe } from '../core/sessions/codexNoDaemon'
import { findInstalledHostExe } from '../core/host/installedRuntime'
import { settingsImportCopiesCapabilities } from '../core/extensions/registry'
import { claudePluginsShared } from '../core/extensions/claudePlugins/store'
import { extensionPaths, profilePaths } from '../core/profile/paths'
import { writeAgentSearch } from '../core/agents/agentSearchFile'
import { withFileLock } from '../core/fileLock'
import { hidingLog } from '../core/extensions/secrets'
import { createHidingSource, projectOfWorktrees } from '../core/credentials/hiding'
import { profileConversations, type ProfileConversations } from '../core/agentProfiles/conversations'

export interface Core {
  accounts: AccountRegistry
  sessions: SessionManager
  /** The chat sessions (chat-sessions design §6) — the line-process counterpart of `sessions`. Kept
   *  beside it rather than inside it because the two share only a SessionInfo: a chat session's
   *  process speaks the codex app-server protocol, not terminal bytes, so nothing about writing,
   *  resizing or acking a pty applies to it. `registerIpc` fans its events out as `chat:event` and
   *  every lookup that resolves a session id asks both. */
  chat: ChatSessionManager
  /** Shared extensions (Agent Control Plane release 1): one cache for both managers, refreshed by
   *  `sessions.prepare` and by the chat spawn path before each spawn. */
  capabilities: CapabilityCache
  /** Where the Host's MCP Gateway listens (Agent Control Plane release 2); registerIpc points `ask` at the Host once it
   *  can call it. Until then, and with no Host, there is no Gateway. */
  gateway: { ask: () => Promise<number | null> }
  history: HistoryIndex
  // Provider descriptor table. ipc reads per-provider facts from it without branching —
  // before it was exposed, choosing the transcript path mapper was a hardcoded branch in ipc.ts
  descriptors: Record<Provider, ProviderDescriptor>
  projects: ProjectSettings
  detectAccounts: () => Promise<DetectCandidate[]>
  // Re-scans for unregistered config dirs. Not awaited at startup — index.ts fires it in the background
  // alongside history.startBackground(), and ipc.ts re-runs it whenever the account list changes.
  refreshGhostAccounts: () => Promise<void>
  // The cached unregistered sources. Account-shaped so the history index can scan them, but they are NOT
  // registry accounts: they cannot authenticate, so they must never reach spawning, rolling or the account
  // management UI. Only the history sidebar and the resume modal see them.
  ghostAccounts: () => Account[]
  accountEmail: (id: string) => Promise<string | null>
  accountEmailOfDir: (configDir: string, provider?: Provider) => Promise<string | null>
  accountLogout: (id: string) => Promise<{ ok: boolean; message?: Message }>
  // No isDefaultAccountDir here any more. Which account is the default is derived per provider from the
  // account list plus login state, and the renderer computes it itself (core/accounts/defaultAccount.ts is
  // pure and node-free), so nothing has to be decorated onto each account at serialisation time.
  accountSyncSettings: (id: string) => Promise<{ ok: boolean; message?: Message }> // Import the provider's default account settings
  usageSession: (sessionId: string) => Promise<SessionUsage | null>
  /** The one account-usage fetcher. Shared rather than per-caller, and that sharing is the point: the
   *  5-minute success cache, the 429 back-off and the in-flight coalescing are all per configDir on
   *  this instance, so the limit verdict and the account panel asking about the same account cost one
   *  request between them. Two instances would compile and pass every test while sharing nothing. */
  usageFetcher: RateLimitFetcher
  /** The codex half of the same arrangement, and shared for the same reason. Separate from
   *  usageFetcher because the credentials and the endpoint differ, not the policy. */
  codexUsageFetcher: CodexUsageFetcher
  accountUsage: AccountUsageStore // last-known usage per account (design doc §3)
  statusLinePayload: (sessionId: string) => Promise<unknown | null> // Raw payload, for rolling
  /** Drops the stored statusline payload of every session not in `keep` — see
   *  StatusLineManager.pruneExcept for what it collects and when it may be called. */
  pruneStatusLinePayloads: (keep: ReadonlySet<string>) => Promise<void>
  /** Runs Claude Code's capture scripts under `node` for every session that starts from now on — see
   *  StatusLineManager.useNode. ipc.ts calls it on win32 once the Host runtime install has answered. */
  useCaptureNode: (node: string) => Promise<void>
  hookEventsDir: string // Hook event file directory — watched by index.ts's HookEventWatcher
  // Rolling config persistence. index.ts does the persisting (the claudeCoordinator.ts persistConfig wiring);
  // ipc.ts no longer restores from here — it only reads (get) for sessions.resumeDefaults
  rollConfig: RollConfigStore
  // Scheduler config persistence. Persisting is shared between index.ts (the scheduler.ts persistConfig
  // wiring) and ipc.ts's resume re-stamp (schedulerConfig.set). ipc.ts no longer auto-restores; it only
  // reads (get) for sessions.resumeDefaults.
  schedulerConfig: SchedulerConfigStore
  // Corruption-recovery result from schedulerConfig.load() — createCore has no logger, so index.ts logs it instead
  // pruned: how many expired (TTL) entries were cleaned up
  schedulerConfigLoad: { recovered: boolean; dropped: number; pruned: number }
  /** The agent profile each conversation ran as, by the provider's conversation id (core/agentProfiles/conversations.ts):
   *  index.ts and ipc.ts tell it the id when a session learns it, and ipc.ts reads it for sessions.resumeDefaults, so a
   *  history resume of a conversation no tab holds starts as its profile again. */
  profileConversations: ProfileConversations
  runConfig: RunConfigStore // User run config persistence
  kubeTargets: KubeTargetStore // Remembered kube target per folder, overlay per kustomize file
  gitOpenedRepos: OpenedReposStore // Repositories opened in the Git panel without a session (main's folder dialog only)
  explorerFolders: OpenedReposStore // Folders opened in the explorer without a session (main's folder dialog only)
  run: RunManager // Project run management
  terminal: TerminalManager // Project terminal management
  worktrees: WorktreeRegistry // git worktree registry for sessions
  localHistory: LocalHistoryStore // Snapshot store written just before a delete
  appSettings: AppSettingsStore // App-wide settings persistence
  keybindings: KeybindingsStore // User keybinding overrides
  // The current language main uses when building user-visible sentences — settings.setLang updates it.
  // Pure core modules only produce a Message (a key); translation happens in this layer, which knows the language
  lang: Lang
  // Switches the one PtyFactory that SessionManager, RunManager and TerminalManager were built with.
  // `registerIpc` calls `use()` exactly once, when the Host answers its first handshake, and nothing
  // calls it again: a dropped connection is not the Host dying, and going back to node-pty there would
  // spawn a session the Host's own ptys cannot be reconciled with. `use(null)` therefore has no caller
  // outside the router's test, and is kept as the honest inverse of a switch that can be made.
  // The router no longer answers "do the ptys outlive the app" for the app as a whole: it writes that
  // onto each handle instead (`PtyLike.outlivesApp`), because with a Host starting up both kinds are
  // live at once and the quit path has to end one and leave the other.
  ptyRouter: { use(f: PtyFactory | null): void }
  /** One ProcFactory for the app's life, for chat sessions' line processes; the Host-backed one is
   *  attached by registerIpc once the Host answers, the fallback is child_process (chat-sessions
   *  design §6.5). `factory` is exposed because the chat manager (slice 2) is built later than createCore. */
  procRouter: { factory: ProcFactory; use(f: ProcFactory | null): void }
  /** design F5 fix round 1 (Important 2 / 3): whether a bypassable toolchain manager is in the way of
   *  this CLI — `cliLocate.ts`'s `detectBypassableManager`, probed once in the background as this
   *  function starts (fired, not awaited — see below for why) and read synchronously ever after.
   *
   *  **Why synchronous.** The probe spawns a real shell (`locateCli`: `Get-Command`/`where` on
   *  Windows, a login shell on posix) with up to a 15s timeout on a hung one. Before this existed,
   *  ipc.ts's `spawnSession` awaited it on every chat spawn — the exact path "왜 시작 버튼이 안
   *  눌리나" exists to keep fast — and the rolling coordinators' respawn callbacks (index.ts) call
   *  `core.chat.spawn` synchronously and cannot await anything at all. One probe per CLI, ever, read
   *  the same way by both.
   *
   *  **Why fired rather than awaited here.** `createCore` blocks the whole app's startup on its own
   *  return; awaiting a shell that can take fifteen seconds on this line would trade a 15s spawn delay
   *  for a 15s *launch* delay, which is worse. The one cost is a narrow window right at startup: a
   *  chat session spawned before the probe resolves reads `null` (no manager found) for that one
   *  spawn, same as a machine with no manager at all — never wrong in a way that shows a false Volta
   *  story, only in a way that can, for a moment, decline to offer a true one. */
  bypassSignalFor: (cli: Provider) => BypassSignal
  /** S5c: where agy and opencode are, and the registrations made for them. `state` never searches. */
  agentAccounts: AgentAccountsPort
  agentAccountStore: AgentAccountStore
  /** Who runs on which agent registration now: only the Host knows, so registerIpc attaches the question. */
  agentAccountUsers: {
    /** `cannotRun`: whether the attached Host is too old for an agent's account (hostCannotRunAccount). */
    use(ask: () => Promise<Array<{ agentId: string; title: string }> | 'unknown'>, cannotRun: (preset: AccountPreset | null, ownFolder: boolean, before: number) => boolean): void
  }
  /** Registered agents (custom agents design): saving them with their secret values, a person's confirmation of each,
   *  signing what the agent search registers, and the launch gate every start in this process passes. */
  agentRegistrations: AgentRegistrations
  /** Main's list of declared agents read again from the Host (provider plugin SDK §5): only registerIpc can ask the Host's
   *  plugin list, so it attaches the read; until then the list main holds stands. */
  declaredRead: { use(read: () => Promise<void>): void; fresh(): Promise<void> }
  /** Sends each Test answer to the Host's record and clears one (hostAgentCheckRecorder), over the same Host call. */
  agentCheckRecorder: ReturnType<typeof hostAgentCheckRecorder>
  /** The Host call the gate's credential uses go to (hostAgentUseRecorder): registerIpc attaches its orch-call once, as it
   *  attaches procRouter's factory; until then a use is logged, not recorded. */
  credentialUseCall: { use(call: HostCall | null): void }
}

// An alias narrowed to just the shape accountLogout actually uses — node:child_process's execFile has so many
// overloads that using its type directly causes variance problems at the injection point (same reason as KillRunner in runManager.ts).
type ExecFileFn = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; shell: boolean; timeout: number; windowsHide: boolean },
  callback: (error: Error | null, stdout: string, stderr: string) => void
) => void

/**
 * Account logout wiring — assembles file/args/env from the descriptor, homeDir and configDir, then runs execFileFn.
 * Why this is split out of createCore() and exported on its own: createCore is heavy with file I/O (loading
 * accounts.json, initialising statusLine), and a test that only checks this wiring (whether the isolation env is
 * injected according to the ambient verdict, whether the per-provider file and args are right) does not need all of
 * that startup. Making execFileFn an injectable last argument, with the real execFile wrapped as its default,
 * follows RunManager's killRunner convention (optional parameter + default) — core.test.ts calls this function
 * directly to cover all four claude/codex x ambient/isolated combinations.
 */
export function runAccountLogout(
  d: ProviderDescriptor,
  homeDir: string,
  configDir: string,
  execFileFn: ExecFileFn = (file, args, options, callback) => execFile(file, args, options, callback)
): Promise<{ ok: boolean; message?: Message }> {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // Same rule as SessionManager.spawn — no isolation env is injected when ambient
  if (isAmbientDir(d, homeDir, configDir)) delete env[d.configDirEnv]
  else env[d.configDirEnv] = configDir
  return new Promise((resolve) => {
    execFileFn(shellLine(d.cliFile, d.logoutArgs), [], { env, shell: true, timeout: 30_000, windowsHide: true }, (err, _out, stderr) => {
      if (err) {
        const detail = (stderr || err.message || '').toString().trim()
        resolve({
          ok: false,
          message: detail
            ? { key: 'account.error.raw', params: { detail } }
            : { key: 'account.error.logoutFailed' }
        })
      } else resolve({ ok: true })
    })
  })
}


/** `paths.sandboxCheck`: Astera's check runner (Task K), bundled beside the main bundle (out/main/sandbox-check.js): a
 *  sandboxed Claude Task's check runs under srt through it on macOS and Linux, and a sandboxed Codex Task's check on
 *  Windows (fix round 2). index.ts names it, since only the entry knows its own folder. */
export async function createCore(userDataDir: string, osLocale: string, paths?: { sandboxCheck?: string; piAcp?: string }): Promise<Core> {
  // Same switch on the main side, so banners and error sentences are padded too
  // Dev-only layout check: VITE_PSEUDO_LOCALE=1 ASTERA_PSEUDO_LOCALE=1 npm run dev
  setPseudoLocalization(!app.isPackaged && process.env.ASTERA_PSEUDO_LOCALE === '1')
  const descriptors = makeDescriptors(process.platform)
  const accounts = new AccountRegistry(
    path.join(userDataDir, 'accounts.json'),
    path.join(os.homedir(), descriptors.claude.accountsRootName),
    path.join(os.homedir(), descriptors.codex.accountsRootName)
  )
  await accounts.load()
  // One-time repair of labels frozen at DEFAULT_ACCOUNT_PLACEHOLDER_LABEL back when the email could not be read (idempotent)
  await accounts.syncPlaceholderLabels((a) =>
    descriptorOf(descriptors, a).readEmail(a.configDir, os.homedir())
  )
  // statusLine usage hook: prepares the capture script and settings file, and injects a session-scoped
  // statusLine via --settings on every session spawn. The global settings.json is never touched.
  //
  // On win32 the capture scripts run under the Host runtime's node.exe, which ships with the app: a PC
  // without Node.js ran every hook into `node: command not found`, and nothing the app reads off the
  // hooks (attention, notifications, Slack, the statusline) arrived. The path is where the runtime
  // installer puts it, known before the install lands; ipc.ts corrects it once the installer answers,
  // back to a bare 'node' when there is no runtime. The same gates as that installer: packaged builds
  // only, so `npm run dev` keeps the bare 'node' from PATH. resolveNodePath is not used on win32 (see
  // its own comment). It is for macOS, where node under nvm/mise is otherwise unresolvable by the
  // shell that runs the statusLine command.
  const runtimeBase = hostRuntimeBase({
    platform: process.platform,
    localAppData: process.env.LOCALAPPDATA,
    userData: userDataDir,
    appName: app.getName()
  })
  // Enforce's hook on Windows when the capture scripts are left a bare node (development, or no runtime put in place):
  // a runtime an Astera installed here
  const findRuntime = (): Promise<string | null> => findInstalledHostExe(runtimeBase)
  // What a sandboxed session keeps read-only on every OS (Task E and its fix rounds 1 and 2): the profile folder and every
  // place the app itself writes code or an installer to and runs unsandboxed — the Windows Host runtime it lays down
  // (runtimeBase), electron-updater's download cache, the installed app's own folder (from its executable), on Windows
  // Astera's own %LOCALAPPDATA%\astera whole (the public CLI's bin, the session-`.cmd` junction), and on macOS and Linux
  // the public CLI's own files in the person's ~/.local/bin, where they are now. One list, for the twins and both managers,
  // naming only what is there when the app starts (fix round 3: no placeholder file at a missing one), as spelled: each
  // start names it where namedPathFor puts it for that session's folders (fix round 5). The updater cache and the Host runtime folder are made
  // first, empty if missing (fix round 4), so they are always named: a download that first made the cache while the app
  // runs would otherwise leave it writable until the next start
  const updaterCache = updaterCacheDir(process.platform, process.env, os.homedir())
  ensureOwnFolders([updaterCache, runtimeBase])
  const readOnly = sandboxReadOnly({
    profileDir: userDataDir,
    hostRuntimeBase: runtimeBase,
    updaterCache,
    installRoot: installRootOf(app.getPath('exe'), process.platform),
    localAstera: localAsteraDir(process.platform, process.env, os.homedir()),
    publicShuttle: publicShuttleFiles({ platform: process.platform, binDir: binDirFor({ platform: process.platform, env: process.env, home: os.homedir() }), names: shuttleNames(process.platform), exists: existsSync }),
    resolve: presentOrNull
  })
  // The agents' login files a sandboxed session may not read (sandbox design §6): the default folders' and every registered
  // account's plus every folder account detection would look at (agentAccountFolders: one nobody registered has a login
  // file too), and Antigravity's, from the registry and the disk as they are when a start asks, since accounts come and go
  // while the app runs
  const agentLogins = (): DenyEntry[] => [...agentLoginEntries({ homeDir: os.homedir(), accounts: [...accounts.list(), ...agentAccountFolders(os.homedir())] }), ...agyLoginEntries(os.homedir()), ...homeLoginEntries(os.homedir())]
  const statusLine = new StatusLineManager(
    userDataDir,
    process.platform !== 'win32'
      ? resolveNodePath(process.env as { PATH?: string }, existsSync, process.platform)
      : runtimeBase && app.isPackaged
        ? ((await shippedHostExe({
            base: runtimeBase,
            shippedRoot: path.join(process.resourcesPath, 'host-runtime'),
            appVersion: app.getVersion(),
            readFile: (p, enc) => fsp.readFile(p, enc)
          })) ?? 'node')
        : 'node',
    undefined,
    { findRuntime, readOnly, agentLogins }
  )
  await statusLine.init()
  // One factory for the app's life. Slice 2's Host-backed one is attached to it by registerIpc once
  // the Host answers; until then, and whenever there is no Host, this is node-pty exactly as before.
  const ptyRouter = createPtyRouter(nodePtyFactory)
  const procRouter = createProcRouter(nodeProcFactory)
  // Its own file, next to slack.log / orchestration.log / host-client.log — the same convention every
  // other long-running subsystem in main follows. A chat session's failures are protocol failures and
  // there is no terminal to print them on, so this file is the only place they are recorded.
  // Never throws: a log that cannot be written must not take a chat session down with it.
  const chatLog = lineLog(path.join(userDataDir, 'chat.log'))
  // The spawn path's own file, by the same convention: a path probe that timed out (an offline drive
  // on PATH, or a session folder on one) and a spawn that had to fall back to a sync check are told
  // here. Set as the probe log too, so the terminal's shell lookup writes to the same place.
  const sessionsLog = lineLog(path.join(userDataDir, 'sessions.log'))
  setProbeLog(sessionsLog)
  if (paths?.piAcp !== undefined) usePiAdapter({ script: paths.piAcp, dir: profilePaths(userDataDir).agentTerminals, gitBash: defaultSpawnChecks(sessionsLog).gitBash })
  // The folder this profile's Host listens in (macOS and Linux), which a sandboxed Codex session may not open: it reaches
  // the Host through the loopback with its workload token instead (final fix pass, C2)
  const hostSocketDir = hostAddress({ profileDir: userDataDir, platform: process.platform, tmpDir: os.tmpdir(), protocol: HOST_PROTOCOL }).dirToPrepare
  // The key that lets a process be the app to the Host, which a sandboxed session's profile denies (sandbox follow-ups,
  // item 1)
  const appKeyFile = appKeyPath(userDataDir)
  // The copy of the person's git excludes a sandboxed Codex session on Windows reads, in TEMP, for either manager's
  // prepare: the elevated sandbox's own account cannot read theirs
  const codexExcludes = codexExcludesWriter({ profileDir: userDataDir, tmpDir: os.tmpdir(), homeDir: os.homedir(), env: process.env, log: sessionsLog })
  // descriptors is injected explicitly — left unspecified, each of them calls makeDescriptors(process.platform)
  // again, so every instance gets its own table (plus two command builders SessionManager never uses).
  const sessions = new SessionManager(
    ptyRouter.factory,
    descriptors,
    undefined,
    undefined,
    undefined,
    // An observed session's settings carry the use hooks when its Claude Code reports uses (lifecycle design §4.12), as the
    // version its prepare warmed says: never asked of the CLI on this thread (fix round 2)
    (id, account, opts) => statusLine.spawnConfig(id, account, withUseReports(opts, () => cliVersions.cached('claude'))),
    // No --add-dir: the screenshot folder Design Mode writes to is readable through the read rule in every session's
    // settings file (previewShotsReadRule), since Claude Code asks each session whether it trusts an added directory.
    [],
    process.env,
    // The folders a sandboxed Codex session keeps read-only (Task E and its fix round 1)
    { ...defaultSpawnChecks(sessionsLog), hostSocketDir, appKeyFile, agentLogins, readOnly, linkLook: nodeLinkLook, codexExcludes }
  )
  // Shared extensions (Agent Control Plane release 1 design §4.5). The two managers read the same cache:
  // a chat roll's respawn is prepared through `sessions.prepare`, which refreshes the target account
  const gateway: Core['gateway'] = { ask: async () => null }
  // Enforce: each CLI's version, asked once per binary (E5: one too old to honour the hook does not start)
  const cliVersions = cliVersionProbe(process.platform)
  // Enforce: an organization's Claude Code policy that turns hooks off (final review C2)
  const managedHooks = createManagedHooksCheck(process.platform)
  const capabilities = createCapabilityCache({
    gatewayPort: () => gateway.ask(),
    profileDir: userDataDir,
    homeDir: os.homedir(),
    platform: process.platform,
    // Enforce: the refresh every spawn awaits first puts the blocking hook's files in place, so a chat spawn, which has
    // no await of its own, finds them written (StatusLineManager.ensureEnforceFiles)
    policyMode: async () => {
      const mode = await readPolicyMode(userDataDir)
      if (mode === 'enforce') await Promise.all([statusLine.ensureEnforceFiles(), cliVersions.warm('claude'), cliVersions.warm('codex'), managedHooks.warm()])
      return mode
    },
    log: hidingLog(userDataDir, sessionsLog)
  })
  sessions.capabilities = capabilities
  // The Credentials list (credentials design §5), shared by both managers: a worker's worktree counts as its project's
  // folder. `worktrees` is made below; this only reads it at a spawn, long after.
  const hiding = createHidingSource({ profileDir: userDataDir, projectOf: projectOfWorktrees(() => worktrees.list()), log: hidingLog(userDataDir, sessionsLog) })
  sessions.hiding = hiding
  // Observe mode: an observed Claude session's hook settings, written by its prepare (StatusLineManager.ensureObserveFiles),
  // and the Claude version that picks the file with the use hooks or without (lifecycle design §4.12), asked off the thread
  // so the spawn reads it from the probe's cache
  sessions.observeHooks = async () => {
    await Promise.all([statusLine.ensureObserveFiles(), cliVersions.warm('claude')])
  }
  // Enforce: the blocking hook, written by a session's prepare, which refuses the start without it (E5). A Claude terminal
  // session reads it from its settings file; a chat, and any Codex session, from these arguments
  sessions.enforceHooks = () => statusLine.ensureEnforceFiles()
  const enforce: EnforceStart = {
    args: (provider) => (provider === 'claude' ? statusLine.enforceChatArgs() : statusLine.codexHookArgs({ enforce: true, asks: false })),
    blocker: (provider, kind) =>
      enforceBlocker(provider, cliVersions(provider)) ??
      (provider === 'claude' && managedHooks.off() ? 'ENFORCE_UNAVAILABLE: hooks-off' : null) ??
      // A codex terminal without --no-daemon may run its tools in a daemon another session started (final review M11)
      (provider === 'codex' && kind === 'terminal' && !codexNoDaemonProbe(process.platform)() ? 'ENFORCE_UNAVAILABLE: codex-daemon' : null),
    warm: async (provider) => {
      await Promise.all([cliVersions.warm(provider), provider === 'claude' ? managedHooks.warm() : Promise.resolve()])
    }
  }
  sessions.enforce = enforce
  // Not to a codex without --no-daemon: a daemon another session started would run the hook, with that session's file
  sessions.codexHooks = (id, o) => {
    const args = statusLine.codexHookArgs({ enforce: o.enforce, asks: o.asks && codexNoDaemonProbe(process.platform)() })
    return args && { args, hookOutPath: statusLine.hookOutOf(id) }
  }
  // The sandbox for Claude (sandbox design §6): its settings twins, the version floor Enforce asks (one probe for both),
  // npm's cache folder and on Linux the git excludes, prepared by a sandboxed start of either manager. On Windows its
  // shell runs in Codex's sandbox when it can (claude shell sandbox design D4): under the default Codex account, from the
  // registry, with the environment that account's sessions start with, and what a sandboxed Codex start here is given
  // (the readiness question, the version probe, the codex on PATH, the excludes copy, the app key, the read-only folders,
  // the login files)
  const claudeSandbox = claudeSandboxStart({
    platform: process.platform,
    profileDir: userDataDir,
    homeDir: os.homedir(),
    env: process.env,
    tmpDir: os.tmpdir(),
    files: statusLine,
    version: cliVersions,
    linkLook: nodeLinkLook,
    log: sessionsLog,
    shellCodex: () =>
      shellCodexOf({
        accounts: accounts.list(),
        loggedIn: (a) => accounts.loginStatus(a.id),
        envOf: (a) => cliEnvFor({ base: process.env, account: a, descriptor: descriptorOf(descriptors, a), homeDir: os.homedir() })
      }),
    codexReady: askCodexWindowsReady,
    codexVersion: cliVersions,
    codexExe: () => resolveWindowsExecutable('codex'),
    codexExcludes,
    appKeyFile,
    readOnly,
    agentLogins
  })
  sessions.claudeSandbox = claudeSandbox
  // A sandboxed Claude Task's check under srt (Task K), on the systems Claude's sandbox runs on
  // Only where the runner was built (fix round 2): one that is not there would end each check as if the check had failed
  const checkRunnerPath = paths?.sandboxCheck !== undefined && existsSync(paths.sandboxCheck) ? paths.sandboxCheck : null
  if (process.platform !== 'win32' && checkRunnerPath) sessions.checkRunner = srtCheckRunner({ execPath: process.execPath, runnerPath: checkRunnerPath })
  // The same runner for a Windows Codex check (fix round 2): it tells a sandbox that stopped before the check from a check
  // that failed. Given on every system; the session manager asks for it on Windows only
  if (checkRunnerPath) sessions.codexCheckRunner = codexCheckRunner({ execPath: process.execPath, runnerPath: checkRunnerPath })
  // The codex floor a sandboxed Codex start asks, the version Enforce asks (final review I2)
  sessions.codexVersion = cliVersions
  // The chat sessions. It is handed `procRouter.factory` rather than a factory chosen now, for exactly
  // the reason SessionManager is handed `ptyRouter.factory`: which one a spawn reaches is decided at
  // spawn time, once registerIpc has learned whether this Host speaks procs. `version` is the app's
  // own — the codex app-server handshake reports a client version, and inventing one here would make
  // every Astera build look the same to it.
  const chat = new ChatSessionManager({
    factory: procRouter.factory,
    descriptors,
    homeDir: os.homedir(),
    platform: process.platform,
    version: app.getVersion(),
    log: chatLog,
    capabilities,
    hiding,
    enforce,
    // The sandbox (sandbox design §6): what the terminal manager's prepares read is the chat respawn's too, since a chat
    // chain's roll is prepared through `sessions.prepare`; Windows readiness is asked the same way by both
    sandboxLayouts: sessions.sandboxLayouts,
    codexWindowsReady: askCodexWindowsReady,
    claudeSandbox,
    // The process's one Git Bash resolver, the terminal manager's: a sandboxed Claude chat's shell route wraps that bash
    gitBash: defaultSpawnChecks(sessionsLog).gitBash,
    hostSocketDir,
    appKeyFile,
    agentLogins,
    readOnly,
    linkLook: nodeLinkLook,
    codexVersion: cliVersions,
    codexExcludes
  })
  // Lazy history: nothing is scanned at startup. The project list comes from a directory listing; sessions are
  // parsed when expanded. index.ts starts the file watcher with startBackground() after the window is up, so window creation never blocks on a scan.
  // Ghosts join the sources so an unregistered account's transcripts stay in the sidebar.
  // The cwd memo is what keeps codex — whose folder is a date, so its project list can only be built by
  // opening every rollout file — off that startup path from the second run on
  // Its own line log by the same convention: an agent store that cannot be read is told here, not on a console.
  const historyLog = lineLog(path.join(userDataDir, 'history.log'))
  // Store copies an earlier run left in the temp folder (it ended between a copy and its removal) hold an agent's whole
  // store, its credential tables included: swept once here, in the background. It never rejects; what fails is logged
  void sweepSnapshotCopies({ log: historyLog })
  const sessionCwd = new SessionCwdCache(path.join(userDataDir, 'session-cwd.json'))
  await sessionCwd.load()
  const history = new HistoryIndex(
    () => [...accounts.list(), ...ghostAccountList()],
    descriptors,
    sessionCwd,
    {},
    () => agentHistorySources({ env: process.env, homedir: os.homedir(), platform: process.platform, log: historyLog, accountDirs: agentAccountStore.accountDirs() })
  )
  const projects = new ProjectSettings(path.join(userDataDir, 'projects.json'))
  await projects.load()
  const rollConfig = new RollConfigStore(path.join(userDataDir, 'rolling.json'))
  await rollConfig.load()
  const schedulerConfig = new SchedulerConfigStore(path.join(userDataDir, 'scheduler.json'))
  const schedulerConfigLoad = await schedulerConfig.load()
  const conversationProfiles = profileConversations({
    profileDir: userDataDir,
    log: sessionsLog,
    profileOfSession: (id) => sessions.list().find((s) => s.id === id)?.agentProfileId ?? chat.info(id)?.agentProfileId
  })
  const runConfig = new RunConfigStore(path.join(userDataDir, 'run-configs.json'))
  await runConfig.load()
  const kubeTargets = new KubeTargetStore(path.join(userDataDir, 'kube-targets.json'))
  await kubeTargets.load()
  const gitOpenedRepos = new OpenedReposStore(path.join(userDataDir, 'git-opened-repos.json'))
  await gitOpenedRepos.load()
  const explorerFolders = new OpenedReposStore(path.join(userDataDir, 'explorer-opened-folders.json'))
  await explorerFolders.load()
  const worktrees = new WorktreeRegistry(
    path.join(userDataDir, 'worktrees.json'),
    // The default root carries the app name. It only steers new worktrees — a root saved in
    // worktrees.json wins over it, and existing entries keep the absolute path they were created at
    defaultWorktreeRoot(os.homedir()),
    // A recovery at load, a write refused over a damaged file and a throwing listener are recorded in
    // their own file, as chat.log is; nothing else would show them. Never throws.
    lineLog(path.join(userDataDir, 'worktrees.log'))
  )
  await worktrees.load()
  const localHistory = new LocalHistoryStore(path.join(userDataDir, 'local-history'))
  await localHistory.load()
  const appSettings = new AppSettingsStore(path.join(userDataDir, 'app-settings.json'))
  await appSettings.load()
  // electron's net.fetch, not Node's: it honours the system proxy and certificate store (S6 design §2.2).
  const appFetch: FetchLike = (u, i) => net.fetch(u, i) as unknown as ReturnType<FetchLike>
  const usageFetcher = new RateLimitFetcher(undefined, undefined, undefined, undefined, undefined, appFetch)
  const codexUsageFetcher = new CodexUsageFetcher(undefined, appFetch)
  const accountUsage = new AccountUsageStore(path.join(userDataDir, 'account-usage.json'))
  // A cache, so a failed load is an empty cache and nothing more — there is no recovered flag to
  // report and nothing for the caller to decide.
  await accountUsage.load()
  const keybindings = new KeybindingsStore(path.join(userDataDir, 'keybindings.json'))
  await keybindings.load()
  const run = new RunManager(ptyRouter.factory)
  const terminal = new TerminalManager(ptyRouter.factory)
  // ipc.ts owns the accounts.onChanged wiring (history.reload included); nothing is wired here because it would be overwritten there
  const detectFor = async (excludeDirs: string[]): Promise<DetectCandidate[]> => {
    const lists = await Promise.all(
      PROVIDERS.map((p) => descriptors[p].detect({ homeDir: os.homedir(), excludeDirs }))
    )
    return lists.flat()
  }
  // The roots create() puts new account dirs under — anything still there but unregistered was
  // unregistered by the user, which is what suggestableCandidates keys off
  const accountsRoots = PROVIDERS.map((p) => path.join(os.homedir(), descriptors[p].accountsRootName))
  // Both providers' detection results merged, for the "detected accounts" suggestion list. Registered
  // dirs are excluded, and so are the ones the user unregistered — otherwise an account removed a moment
  // ago comes straight back as a suggestion, since remove() leaves its directory (and transcripts) on disk.
  // The dismissal record only covers unregisters made since it existed, so suggestableCandidates adds the
  // retroactive half: an unregistered dir under our own accounts root is never suggested.
  const detectAccounts = async (): Promise<DetectCandidate[]> => {
    const registered = accounts.list().map((a) => a.configDir)
    const candidates = await detectFor([...registered, ...accounts.dismissedDirs()])
    return suggestableCandidates(candidates, {
      accountsRoots,
      registeredCount: registered.length
    })
  }
  /** Unregistered config dirs as account-shaped history sources. Unregistering leaves the transcripts on
   *  disk, so they stay visible in the sidebar instead of vanishing with the registry entry.
   *  Unlike the suggestion list this keeps the dismissed dirs: declining to be offered an account again
   *  and wanting its past history are separate requests.
   *  HistoryIndex calls getAccounts() synchronously in a dozen places while detection is async, so this is
   *  a cache refreshed out of band. Until the first refresh lands the sidebar simply shows the registered
   *  accounts; the caller follows a refresh with history.reload(), which makes the renderer re-query.
   *  A second scan rather than filtering detectAccounts()'s result: the exclusion is compared inside
   *  detect.ts with its own path normalization, and comparing here would mean a second copy of that rule.
   *  Both paths are rare (startup, account changes, the Detect button), so the extra readdir costs nothing. */
  let ghostCache: Account[] = []
  const refreshGhostAccounts = async (): Promise<void> => {
    ghostCache = ghostAccounts(await detectFor(accounts.list().map((a) => a.configDir)))
  }
  const ghostAccountList = (): Account[] => ghostCache
  const accountEmail = (id: string): Promise<string | null> => {
    const account = accounts.get(id)
    return descriptorOf(descriptors, account).readEmail(account.configDir, os.homedir())
  }
  const accountEmailOfDir = (configDir: string, provider?: Provider): Promise<string | null> =>
    descriptorOf(descriptors, { provider }).readEmail(configDir, os.homedir())
  // Runs the logout. The default (home) account gets no isolation env (ambient), isolated accounts do —
  // same rule as SessionManager.spawn. This is destructive: it removes the auth files. The wiring itself
  // lives in runAccountLogout (above) — this closure only looks the account up and hands it over.
  const accountLogout = (id: string): Promise<{ ok: boolean; message?: Message }> => {
    const account = accounts.get(id)
    const d = descriptorOf(descriptors, account)
    return runAccountLogout(d, os.homedir(), account.configDir)
  }
  /** That provider's default account. Deriving it needs the login state of every account of that provider,
   *  which is a file check each, so this fans out rather than reading a stored field. */
  const defaultAccountIdFor = async (provider: Provider): Promise<string | null> => {
    const list = accounts.list()
    const loggedIn = await Promise.all(
      list.map(async (a) => ((await accounts.loginStatus(a.id)) ? a.id : null))
    )
    return defaultAccountIdOf(
      provider,
      list,
      new Set(loggedIn.filter((id): id is string => id !== null))
    )
  }
  // Imports settings from the same provider's default account. Rejected when this account IS that default
  // (it would be its own source), and when the provider has no default at all (nothing is logged in yet).
  const accountSyncSettings = async (id: string): Promise<{ ok: boolean; message?: Message }> => {
    const account = accounts.get(id)
    const srcId = await defaultAccountIdFor(providerOf(account))
    if (srcId === null) return { ok: false, message: { key: 'account.sync.noDefault' } }
    if (srcId === account.id) return { ok: false, message: { key: 'account.sync.isDefaultSource' } }
    const src = accounts.get(srcId)
    const codex = providerOf(account) === 'codex'
    try {
      const r = await descriptorOf(descriptors, account).syncSettings(src.configDir, account.configDir, os.homedir(), {
        capabilities: await settingsImportCopiesCapabilities(userDataDir),
        // plugins are in their own store, not the registry above, so the button leaves the plugin keys of the account's
        // own provider alone once any plugin is shared
        keepTargetKeys: (await claudePluginsShared(userDataDir))
          ? codex
            ? ['plugins', 'marketplaces']
            : ['enabledPlugins', 'extraKnownMarketplaces']
          : [],
        // the Host's Codex pass writes the same config.toml under this lock
        ...(codex && {
          lock: <T>(fn: () => Promise<T>): Promise<T> =>
            withFileLock(extensionPaths(userDataDir).codexConfigLock, fn, { waitMs: 60_000, staleMs: 600_000 })
        })
      })
      if (!r.settingsApplied && !r.mcpApplied && r.contentApplied.length === 0)
        return { ok: true, message: { key: 'account.sync.nothingToCopy' } }
      return { ok: true }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return { ok: false, message: { key: 'account.error.raw', params: { detail } } }
    }
  }
  // Live session usage for a **claude** session — reads the statusLine capture file (context_window,
  // rate_limits) and maps it. No credential access.
  // Deliberately not provider-aware: codex has no statusLine, and its figures come from a rollout tail
  // that lives in main (CodexRolloutWatcher), which this module does not hold. The usage.session
  // handler in ipc.ts is the dispatcher that picks between the two.
  const usageSession = async (sessionId: string): Promise<SessionUsage | null> => {
    const payload = await statusLine.read(sessionId)
    return payload ? parseStatusLinePayload(payload) : null
  }
  // design F5 fix round 1 (Important 2): fired here, once, rather than awaited — see bypassSignalFor's
  // own doc on the `Core` interface for why blocking createCore's return on a probe that can take up
  // to 15 seconds would only move the delay from "a chat spawn" to "the whole app's launch".
  const bypassSignalCache: Partial<Record<Provider, BypassSignal>> = {}
  void Promise.all(
    (['claude', 'codex'] as const).map((cli) =>
      detectBypassableManager(cli).then(
        (signal) => {
          bypassSignalCache[cli] = signal
        },
        () => {
          bypassSignalCache[cli] = null
        }
      )
    )
  )
  // Registered agents' saves, confirmations and launch gate, in the profile's agent store. The credential uses of the secret
  // values its gate hands out go to the Host, the one writer of them, through the call registerIpc attaches
  let hostUseCall: HostCall | null = null
  const agentCheckRecorder = hostAgentCheckRecorder({ call: () => hostUseCall, log: (m) => sessionsLog(m) })
  const agentRegistrations = createAgentRegistrations({
    profileDir: userDataDir,
    appSettings,
    accountColors: () => accounts.list().map((a) => a.color),
    recordUse: hostAgentUseRecorder({ call: () => hostUseCall, log: (m) => sessionsLog(m) }),
    // New secret values make a recorded Test say nothing about them. The save answers once the Host cleared them, so the
    // agent list read after it no longer shows the old result
    onSecretsSaved: async (ids) => {
      await Promise.all(ids.map((id) => agentCheckRecorder.clear(id)))
    },
    hostCannot: (preset, ownFolder, before) => hostCannotRun(preset, ownFolder, before),
    log: (m) => sessionsLog(m)
  })
  const agentAccounts = createAgentDetection({
    platform: process.platform,
    env: process.env,
    locate: locateProgram,
    locateNative: locateCli,
    writeSearch: (r) => writeAgentSearch(profilePaths(userDataDir).agentSearch, r),
    exists: existsSync,
    // What the search registers or moves is signed before the file holds it (ruling R3: the list before the change first)
    settings: {
      get: () => appSettings.getReviewerSettings(),
      change: (fn) => agentRegistrations.detected(fn)
    },
    log: (m) => sessionsLog(m)
  })
  const agentAccountStore = createAgentAccounts({
    homedir: os.homedir(),
    settings: () => appSettings.getReviewerSettings(),
    change: (fn) => agentRegistrations.change(fn),
    command: async (preset) => (await agentAccounts.state()).presets[preset].path,
    version: (command) => agentVersion(command, ['--version'], { platform: process.platform }),
    envOf: async (r) => {
      const c = await agentRegistrations.gate.check(r)
      return c.ok ? applyRegistrationEnv(agentChildEnv(process.env, process.platform), c.env, process.platform) : null
    },
    baseEnv: () => agentChildEnv(process.env, process.platform),
    run: runAgent,
    users: () => agentAccountUsers(),
    hostCannot: (preset, ownFolder, before) => hostCannotRun(preset, ownFolder, before),
    pcLoginDismissed: { get: (preset) => appSettings.getPcLoginDismissed(preset), set: (preset, v) => appSettings.setPcLoginDismissed(preset, v) },
    onChanged: () => void history.reload().catch((e) => sessionsLog(`agent accounts: history could not be read again (${String(e)})`)),
    log: (m) => sessionsLog(m),
    freshDeclared: () => readDeclared()
  })
  let readDeclared: () => Promise<void> = async () => {}
  let agentAccountUsers: () => Promise<Array<{ agentId: string; title: string }> | 'unknown'> = async () => 'unknown'
  let hostCannotRun: (preset: AccountPreset | null, ownFolder: boolean, before: number) => boolean = () => false
  accounts.agentColors = () => appSettings.getReviewerSettings().reviewers.flatMap((r) => r.color ?? [])
  agentRegistrations.colour().catch((e) => sessionsLog(`agent registrations: the colours could not be saved (${e instanceof Error ? e.message : String(e)})`))
  void agentAccounts.refresh()
  return {
    accounts,
    sessions,
    chat,
    capabilities,
    gateway,
    history,
    descriptors,
    projects,
    detectAccounts,
    refreshGhostAccounts,
    ghostAccounts: ghostAccountList,
    accountEmail,
    accountEmailOfDir,
    accountLogout,
    accountSyncSettings,
    usageSession,
    statusLinePayload: (sessionId: string) => statusLine.read(sessionId),
    pruneStatusLinePayloads: (keep: ReadonlySet<string>) => statusLine.pruneExcept(keep),
    useCaptureNode: (node: string) => statusLine.useNode(node),
    hookEventsDir: statusLine.hookEventsDir,
    rollConfig,
    schedulerConfig,
    schedulerConfigLoad,
    profileConversations: conversationProfiles,
    runConfig,
    kubeTargets,
    gitOpenedRepos,
    explorerFolders,
    run,
    terminal,
    worktrees,
    localHistory,
    appSettings,
    usageFetcher,
    codexUsageFetcher,
    accountUsage,
    keybindings,
    lang: appSettings.getLang() ?? pickInitialLang(osLocale),
    ptyRouter,
    procRouter,
    bypassSignalFor: (cli: Provider) => bypassSignalCache[cli] ?? null,
    agentAccounts,
    agentAccountStore,
    agentRegistrations,
    agentCheckRecorder,
    agentAccountUsers: {
      use: (ask, cannotRun) => {
        agentAccountUsers = ask
        hostCannotRun = cannotRun
      }
    },
    credentialUseCall: { use: (call) => { hostUseCall = call } },
    declaredRead: { use: (read) => { readDeclared = read }, fresh: () => readDeclared() }
  }
}

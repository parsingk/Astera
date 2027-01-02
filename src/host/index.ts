// The Astera Host (design §4). Not an Electron app: it is this repository's third main-process
// bundle, run as plain Node through the app's own binary with ELECTRON_RUN_AS_NODE=1, the way the
// `astera` CLI shuttle already avoids shipping a Node binary.
//
// Everything it needs arrives in the environment, because it has no `app.getPath('userData')` to ask.
import { readGitHubLifecycleDefaults } from '../core/settings/githubLifecycle'
import childProcess from 'node:child_process'
import dns from 'node:dns'
import { createPluginManager } from './plugins/manager'
import { agentsInUseOf, createDeclaredReader } from './plugins/agentsInUse'
import { createPanelBroker } from './plugins/panelBroker'
import { createPanelNet } from './plugins/panelNet'
import { pluginsRoot } from './plugins/registry'
import { AUDIT_FILE, createPluginAudit } from '../core/plugins/pluginAudit'
import { createPluginCalls } from '../core/plugins/pluginCalls'
import { createHostExtensions } from './extensions/commands'
import { agentProfileInUse, createHostAgentProfiles } from './agentProfiles/commands'
import { createHostModelProfiles } from './modelProfiles/commands'
import { checkOllamaProfile, type OllamaDeps } from '../core/modelProfiles/ollama'
import { readModelProfiles } from '../core/modelProfiles/store'
import type { ModelProfilesPort } from '../core/modelProfiles/types'
import { createHostPolicies } from './audit/policyCommands'
import { createHostAudit } from './audit/auditCommands'
import { createAuditRecorder, dispatchOfWithTurns, registrySessionFacts } from './audit/recorder'
import { createAuditSources, pruneEnforceFiles } from './audit/sources'
import { extensionPaths, profilePaths } from '../core/profile/paths'
import { t, type MessageKey } from '../core/i18n'
import { openTokenStore } from './tokens/store'
import { createTokenSources, tokenOwnerOf } from './tokens/sources'
import { readAuditPolicy } from '../core/audit/policy'
import { keepPruning } from '../core/audit/store'
import { createGatewayHub } from './gateway/hub'
import { sessionOfOwner as ownerSession } from './gateway/owners'
import { createUseRecorder, recordPush, recordingGhRunner, workOfSession } from './credentials/recordUses'
import { createHostCredentials } from './credentials/commands'
import { createHostFindings } from './findings/commands'
import { readFindingsSince } from '../core/findings/since'
import { cliVersionProbe } from '../core/sessions/cliVersion'
import { srtCheckRunner } from '../core/sandbox/srtCheck'
import { REPORT_CAPABILITY } from '../core/controlPlane/report'
import { buildControlPlaneReport, cachedReportProbes } from './controlPlaneReport'
import { listPairedRuntimes, registryStamp } from '../core/runtimes/registry'
import { hidingLog } from '../core/extensions/secrets'
import { createHidingSource, projectOfWorktrees } from '../core/credentials/hiding'
import { sweepGeneratedMcp } from '../core/extensions/resolve'
import { createPluginCliRunner } from '../core/extensions/claudePlugins/cli'
import { createCodexPluginCliRunner } from '../core/extensions/codexPlugins/cli'
import { createCodexHooksList } from '../core/extensions/codexPlugins/hooks'
import { hostJobSources } from './jobSources'
import { hostPluginTools } from './pluginTools'
import { createAgentCallLog } from './plugins/agentCalls'
import { asksPerson } from '../core/orchestration/command'
import { createPendingCalls } from '../core/orchestration/commandPluginTools'
import { readMcpAccess } from '../core/settings/mcpAccess'
import { hostCompletionChecks } from './completionChecks'
import { PLUGIN_STOP_CAP_MS, createPluginRuntime } from './plugins/runtime'
import { existsSync, promises as fsp, readFileSync, realpathSync, rmSync } from 'node:fs'
import { defaultCwdProbe, defaultGateProbe, defaultProbe, findOnPath, setProbeLog } from '../core/sessions/pathProbe'
import { lookupTools } from '../core/runtime/toolLookup'
import { usePiAdapter } from '../core/acp/piAdapter'
import { defaultSpawnChecks } from '../core/sessions/manager'
import { createRequire } from 'node:module'
import os from 'node:os'
import { createLoginPathCache, withLoginPath } from '../core/sessions/loginPath'
import path from 'node:path'
import tls from 'node:tls'
import * as pty from 'node-pty'
import { hostAddress } from './address'
import { nodePtyMissing } from './nodePtyCheck'
import { hostPidFilePath, liveAppSince, writeHostPidFile } from '../core/host/pidFile'
import { SPAWN_DEADLINE_MS } from '../core/host/unresponsive'
import { hideForkedConsoleWindows } from './childWindows'
import { trustSystemCa } from './systemCa'
import { openHostLog, logUncaughtExceptions, logUnhandledRejections } from './log'
import { flushAll, flushAllLogsSync } from '../core/log/logWriter'
import { doneOpening, hasRecords, openProfileVersion } from '../core/profile/versionFile'
import { makeCopy } from '../core/profile/versionCopies'
import { installedAt } from '../core/runtime/installed'
import { connectHost } from '../core/host/connect'
import { startHostServer } from './server'
import { HOST_EXIT, listenExitCode } from './exitCodes'
import { controllerRecordsFile, createControllerRegistry } from './controllers'
import { openSecretStore, type SecretStore } from '../core/secrets/secretStore'
import { randomBytes } from 'node:crypto'
import { ensureAppKey, ensureHostKey, readAppKeySync } from '../core/host/hostKey'
import { pruneSandboxTwins, resolveNodePath } from '../core/sessions/statusline'
import { completeWindowsPath } from '../core/sessions/windowsPath'
import { PtyRegistry } from './registry'
import { createConhostReaper, reapWindowsConsoleHosts } from './conhostReaper'
import { createRemoteSessions, type RemoteSessions } from './remoteSessions'
import { createChatTools } from './chatTools'
import { asteraMcpServer, asteraShuttleWarm } from '../core/acp/mcpServer'
import { createAcpSessionManager, type AcpSessionManager } from './acpSessions'
import { createAgentTerminals } from './agentTerminals'
import { createServerShells } from './serverShells'
import { loginShellSpawn, SERVER_SHELL_CAPABILITY } from '../core/remote/serverShells'
import { SERVER_RUN_CAPABILITY, SERVER_TESTS_CAPABILITY } from '../core/remote/serverRuns'
import { createServerRuns } from './runs/serverRuns'
import { createServerTests } from './runs/serverTests'
import { endRunTree } from './runs/endRun'
import { createRunOutputs } from './runs/serverOutputs'
import { projectReadRules } from '../core/files/outputs'
import { sweepKept } from '../core/worktrees/keepOutputs'
import { isSamePath } from '../core/files/tree'
import { RUN_TTL_MS } from '../core/orchestration/store'
import { createMediaProbe, findFfprobe } from './media/probe'
import { createOverview } from './overview/answer'
import { createLiveSampler } from './overview/live'
import { createHostAdmission, type HostAdmission } from './admission'
import { createSessionStarters } from './overview/starters'
import { hostChecks, hostStatusChecks, overviewRowInputs, stopAllOver } from './overview/wiring'
import { overviewRows } from './overview/rows'
import { gatherFacts, loginName, scrubNamesHere } from './diagnostics/facts'
import { createDiagnosticsService } from './diagnostics/service'
import { keepLogsBounded } from './logBounds'
import { lspLogFile } from './lsp/session'
import { DIAGNOSTICS_CAPABILITY } from '../core/diagnostics/types'
import { toolVersionsHere } from '../core/runtime/toolVersions'
import { stopAll } from './overview/stopAll'
import { OVERVIEW_CAPABILITY } from '../core/remote/overview'
import { probeDepsFor, probeLocal } from '../core/runtime/statusProbe'
import { readContinuitySettings } from '../core/settings/continuitySettings'
import { SERVER_LINK_CAPABILITY, SERVER_MEDIA_CAPABILITY, TASK_MEDIA_CAPABILITY } from '../core/remote/outputs'
import { SERVER_GIT_CAPABILITY } from '../core/remote/serverGit'
import { SERVER_LSP_CAPABILITY } from '../core/remote/serverLsp'
import { sweepSnapshotCopies } from '../core/agentHistory/snapshot'
import { createAgentInput } from './agentInput'
import { createAgentLimitResume } from './agentLimitResume'
import { readAgentUsage } from '../core/agentTerminals/usageFile'
import { attachAgentTerminalPush } from './agentTerminalPush'
import { attachSessionAttentionPush } from './sessionAttentionPush'
import { attachAcpSessionPush } from './acpSessionPush'
import { readPolicyMode } from '../core/audit/policy'
import { attachPtyHost } from './ptyHost'
import { attachProcHost } from './procHost'
import { sessionHeldIn, sessionSandboxedIn } from './sandboxedSession'
import { createBlockedSessions } from './blockedSessions'
import { attachCodexTurns } from './codexTurns'
import { ProcRegistry } from './procRegistry'
import { createProcHolders, procHeldBy } from './procHolders'
import { nodeProcSpawn } from './nodeProc'
import { HOST_FEATURE_ORCH, HOST_FEATURE_REQUESTS, HOST_FEATURE_REQUEST_RETRY, HOST_PROTOCOL, HOST_YIELD_DISPATCH, HOST_YIELD_JOURNAL, HOST_YIELD_PERSON_WRITES, HOST_YIELD_UNDERSTANDING, HOST_YIELD_WORK_UNITS, HOST_YIELD_WORKSPACE, HOST_YIELD_WORKTREES } from '../core/host/protocol'
import { heldSessions } from './heldSessions'
import { createHostJournal } from './hostJournal'
import { createHostEventLog } from './eventLog'
import { hostNotifier } from './pluginNotify'
import { pickInitialLang } from '../core/i18n/locale'
import { createHostSessionEvents, type HostSessionEvents } from './sessionEvents'
import { createHostUnderstanding } from './hostUnderstanding'
import { createHostWorkUnits, readWorkUnitTracking, wireSessionExits, workUnitSessionsOf, type HostWorkUnits } from './hostWorkUnits'
import { readHostMerges, hostMergesPathIn } from '../core/git/hostMerges'
import { readFileRetrying } from '../core/renameRetry'
import { waitsOnRemotes } from '../core/orchestration/remotePlacement'
import { outcomeOf } from '../core/orchestration/running'
import { sessionProjectId } from '../core/orchestration/sessionProject'
import { descriptorOf, makeDescriptors } from '../core/providers/descriptor'
import { readRange } from '../core/git/range'
import { createHostOrch } from './orch'
import { chatNewsPort } from './chatNewsPort'
import { chatSlotHolders, watchChatCoordinators, type ChatCoordinatorWatch } from './chatCoordinatorWatch'
import { composeHostDriving } from './drivingWiring'
import { createRemoteComputers } from './remoteComputers'
import { createRemoteAccess } from './remoteAccess'
import { createRemoteLinks } from './remoteLinks'
import { offerAuthSock } from '../core/remote/sshTransport'
import { composeHostRolling } from './rollingWiring'
import { hostFeatures } from './features'
import { loadSlackSdk } from './slackSdk'
import { composeHostSlack, type HostSlackWiring } from './slackWiring'
import { createHostSpawner } from './spawner'
import { createHostAgents } from './agents'
import { createAgentChecksStore } from '../core/agents/agentChecksFile'
import { readAgentSearch } from '../core/agents/agentSearchFile'
import { readReviewerSettings } from '../core/settings/externalReviewersFile'
import { createLaunchGate } from '../core/agents/launchGate'
import { agentTrust } from '../core/agents/trust'
import { agentSecretStore } from '../core/agents/agentStore'
import { agentSecrets } from '../core/agents/agentSecrets'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import type { Account } from '../core/types'
import { isLoggedIn } from '../core/accounts/loginCheck'
import { shellCodexOf } from '../core/sandbox/claudeStart'
import { hostSandboxDefault, hostSandboxReadiness, hostSandboxSetup } from './sandboxSetup'
import { createHostWorktrees, loadWorktreesIfSpawning } from './worktrees'
import { createHostProjectRoots } from './projectRoots'
import { createHostExits, ptyHeldBy, type HostExits } from './exits'
import { registrySessions } from './sessions'
import type { Asks } from '../core/sessions/sessionDriver'
import { hookEventsDirIn } from '../core/hooks/sessionState'
import { readAccountEntries } from '../core/accounts/accountsFile'
import { CodexUsageFetcher } from '../core/usage/codexUsage'
import { RateLimitFetcher } from '../core/usage/rateLimitFetcher'
import { createAccountsUsage } from './accountsUsage'
import { createAccountModels } from './accountModels'
import { listClaudeModels, listCodexModels } from '../core/models/discover'
import { createPhoneAdmin, projectRows } from './phoneAdmin'
import { createPhoneRegistry, phoneRecordsFile } from './phones'
import { providerOf } from '../core/providers/meta'
import { readAgentPermissionMode } from '../core/settings/agentPermissionMode'
import { announceChatProc, createHostSessionStarter } from './sessionCreate'
import { previewShotsDir } from '../core/preview/shotsDir'
import { hostCliPaths, hostWorkerBaseEnv, type HostCliPaths } from '../core/host/spawn'
import { readAgentAppEnabled } from '../core/settings/agentAppEnabled'
import { DISPOSE_CAP_MS, createWorkspaceManager, disposeWithin } from './workspace/manager'
import { createLaunchResolver } from './workspace/launch'
import { workspaceDeskStarter } from './workspace/platformDesk'
import { probeLinuxTools, realProbeDeps } from './workspace/linuxTools'
import { workspaceSupported } from '../core/workspace/platform'
import { connectCdp } from './workspace/cdp'
import { freePort, killTree, processStartTimes } from './workspace/native'
import { defaultGhRunner } from '../core/github/gh'
import { readUnderstandingFile } from '../core/understanding/read'
import { createPullRequest, readCommits, readCommitsOrNull } from '../core/github/prCreate'
import { git as realGit, isCleanWorktree } from '../core/worktrees/git'
import { createRunGitRecorder, type RunGitRecorder } from './runGitRecorder'
import { createFindingAnchorRecorder } from './findingAnchors'
import { createGithubWatch, type GithubWatch } from './githubWatch'
import { armEarlyLoad } from './earlyLoad'
import { createLifecycleCi, type LifecycleCi } from './lifecycleCi'
import { createRunReportPoster, type RunReportPoster } from './runReportPost'
import { ancestry, createDraftPr, headOf, pushBranch } from '../core/github/lifecyclePush'
import { findOpenPrs } from '../core/github/prBinding'
import { readPrState } from '../core/github/prState'
import { prByNumber } from '../core/github/prs'
import { readRuleCheckNames } from '../core/github/ciVerdict'
import { readIssue } from '../core/github/issue'
import { readAnnotations, readJobLog } from '../core/github/evidence'
import { rerunFailed } from '../core/github/checks'
import { normalizeBaseForGh } from '../core/worktrees/push'
import { readChanges, readFileDiff } from '../core/git/changes'
import { isAncestorOf } from '../core/workUnit/gitProbe'
import { folderState } from './folderCommit'
import { auditWriteTargets } from '../core/review/auditWrites'
import { createMcpHttpSupervisor } from './mcpHttp'
import { createGatewaySupervisor } from './gatewaySupervisor'
import { attachGatewayLink } from './gatewayLink'
import { readRemoteSettings, writeLimits } from '../core/remote/settings'
import { UPDATE_CAPABILITY } from '../core/remote/update'
import { createHostUpdater, type HostUpdater } from './update/updater'
import { workingReader } from './update/wiring'
import { handOver } from './update/handOver'
import { HOST_LAUNCH_ENV } from '../core/host/spawn'
import { LIMIT_DEFAULTS, LIMITS_CAPABILITY, holdRulesChanged, limitsOf, type RuntimeLimits } from '../core/remote/limits'
import { PLACEMENTS_CAPABILITY } from '../core/remote/placements'
import { loadIdentity, type RuntimeIdentity } from '../core/remote/identity'
import { readMcpHttp } from '../core/settings/mcpHttp'
import { languageServersOf, readLanguageServers } from '../core/settings/languageServers'
import { createNpm } from './plugins/npm'
import { createLspInstaller } from './lsp/install'
import { LSP_STOP_CAP_MS, createLspManager } from './lsp/manager'
import { createLspOpenSets } from './lsp/openSets'
import { createLspProblemStore } from './lsp/problemStore'
import { isPathWithin } from '../core/files/tree'
import type { LspServerStatus } from '../core/lsp/model'
import { LSP_WATCH_SKIP, createLspRootWatch, watchTree, withWatchNotes } from './lsp/rootWatch'
import { createRootFollower } from './lsp/rootFollower'
import { watchTurn } from '../core/files/watchTurn'
import { requireCli } from '../core/sessions/requireCli'
import { createInterpreterLookup, pathInterpreters, venvInterpreterFor } from '../core/lsp/interpreter'
import { utf8CtypeFor } from '../core/terminal/utf8Locale'

// Before any session or terminal is spawned: a Host started under no locale (the app from the Finder, or launchd)
// would hand every child the C locale, under which pbcopy empties the clipboard for non-ASCII text
// (core/terminal/utf8Locale.ts). The app sets it too; this covers a Host started some other way.
{
  const ctype = utf8CtypeFor(process.env, process.platform)
  if (ctype) process.env.LC_CTYPE = ctype
}

/** A folder's `origin` URL, or null: the GitHub lifecycle reads and pushes origin alone (design L24). */
const originOf = async (cwd: string): Promise<string | null> => {
  const r = await realGit(['remote', 'get-url', 'origin'], { cwd })
  return r.ok && r.stdout !== '' ? r.stdout : null
}

/** With no client for this long, there is nothing for the Host to be. Slice 2 adds "and no session is
 *  alive" to this, and slice 3 adds "and no Run is in progress" (design §8). */
const IDLE_MS = 60_000

/** Plan ruling P8: how long after a session pty exits its workspace waits for a roll to reopen the id. */
const SESSION_GONE_MS = 5_000

/** How long the Host lets its own event loop turn after ending its sessions, before calling exit.
 *  Measured on win32: exit() called in the same turn as the kill never returns and never exits — it
 *  blocks inside node-pty's ConPTY teardown, and the pty exit callbacks never even run. One turn is
 *  enough for that teardown to finish, and exit() then works. */
const EXIT_SETTLE_MS = 300
/** The net under that, for a teardown that does not finish. A Host that has closed its address and
 *  ended its sessions has nothing left to do gracefully, and one that will not leave is worse than
 *  one that leaves hard: it holds the address's twin, and it is invisible outside Task Manager. */
const EXIT_HAMMER_MS = 1_500
/** How long `leave` waits for the log appends already in flight before its final sync flush (stage 3,
 *  task 3, review I1). Short: a disk that stalls this long gets the sync flush anyway. */
const LEAVE_LOG_FLUSH_CAP_MS = 1_000
/** How long `leave` waits for a run report's comment still on its way to the pull request. Short: a post that does not
 *  land by then is dropped with the process, and the Run's outcome never depended on it. */
const RUN_REPORT_IDLE_CAP_MS = 3_000

/** Where a path leads once every link is followed, or null when it leads nowhere. */
const realOrNull = (p: string): string | null => {
  try {
    return realpathSync(p)
  } catch {
    return null
  }
}

/** A file's text, or null when it is not there or cannot be read. */
const readOrNull = (p: string): string | null => {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/** Set once the Host listens: clients and their sessions may be on it from then on. */
let serving = false

async function main(): Promise<void> {
  // Before anything can create a child: node-pty forks a helper on every ConPTY kill, and from 1.3.20
  // this process is a console-subsystem node.exe, so that helper would be handed a console window of
  // its own — a black window flashing up whenever a person closes a session tab. See childWindows.ts.
  hideForkedConsoleWindows(childProcess, process.platform)

  const profileDir = process.env.ASTERA_HOST_PROFILE_DIR
  if (!profileDir) {
    process.stderr.write('astera-host: ASTERA_HOST_PROFILE_DIR is required\n')
    process.exit(HOST_EXIT.noProfile)
  }
  const log = openHostLog({ path: process.env.ASTERA_HOST_LOG ?? path.join(profileDir, 'host', 'host.log') })
  // Path probes that time out (an offline drive on PATH, or a session folder on one) are told here.
  setProbeLog((m) => log.write(m))
  usePiAdapter({ script: path.join(__dirname, 'pi-acp.js'), dir: profilePaths(profileDir).agentTerminals, gitBash: defaultSpawnChecks((m) => log.write(m)).gitBash })
  // Final review C1, the belt: a rejection nobody handled is logged and never ends the Host (and every
  // session in it). Each path keeps its own catch; this only keeps a miss from being fatal.
  logUnhandledRejections(process, log)
  // 2026-10-12: an exception nobody caught ended a Host with every session and no line; it is logged before the exit.
  logUncaughtExceptions(process, log, { code: HOST_EXIT.uncaught })
  // S6-22: the OS certificate store joins Node's default CAs before any HTTPS (the usage lookup), so a
  // TLS-inspecting proxy's root verifies. Never throws; on failure the defaults stay (systemCa.ts).
  trustSystemCa(tls, (m) => log.write(m))
  // win32: the PATH this Host was started with is whatever its starter had, the app or the shell that
  // ran `astera host start`, and it may predate a CLI's folder (core/sessions/windowsPath.ts). Completed
  // from the Path Windows keeps before anything is spawned. Never fatal: the inherited PATH otherwise.
  if (await completeWindowsPath().catch(() => false)) log.write('PATH completed from the Path Windows keeps')
  const addr = hostAddress({ profileDir, platform: process.platform, tmpDir: os.tmpdir(), protocol: HOST_PROTOCOL })

  // **Which version wrote this profile, before anything of it is opened** (remote update design §5.6): the journal, the
  // events, the worktrees and the sessions below are all read before this Host takes its address. The running version is
  // its own package's: `ASTERA_HOST_VERSION` is the version of whoever started it, which is another when an old `serve`
  // starts a host.js a new package put in its place.
  const ownRoot = path.join(__dirname, '..', '..', '..')
  const ownPackage = installedAt({ launchedAs: null, ownRoot, realpath: () => null, readFile: readOrNull })
  const runningVersion = ownPackage?.version ?? process.env.ASTERA_HOST_VERSION ?? '0.0.0'
  const opened = await openProfileVersion({
    profileDir,
    mine: runningVersion,
    package: ownPackage !== null,
    pid: process.pid,
    hostAnswers: async () => {
      const conn = await connectHost({ address: addr.address, profileDir, app: runningVersion, log: () => {} })
      if ('error' in conn) return conn.error !== 'unreachable'
      conn.close()
      return true
    },
    records: () => hasRecords(profileDir),
    copy: async (from) => {
      const made = await makeCopy({ profileDir, writtenBy: from, madeFor: `before ${runningVersion}`, now: new Date() })
      log.write(`version: ${runningVersion} runs here for the first time after ${from ?? 'an earlier version'}; what that wrote is kept as ${made.name}${made.left ? `, without ${made.left.join(', ')}` : ''}`)
    },
    log: (m) => log.write(m)
  })
  if (!opened.ok) {
    const why = `Astera ${runningVersion} does not start on this profile: its records were written by the newer version ${opened.writtenBy}. Install ${opened.writtenBy} or later, or put back a copy from before it with: astera runtime restore`
    log.write(why)
    process.stderr.write(`astera-host: ${why}\n`)
    flushAllLogsSync()
    process.exit(HOST_EXIT.newerRecords)
  }

  // Where node-pty's own JavaScript lives, for the check below. `createRequire(__filename)` rather
  // than `require.resolve` written bare: this file is bundled, and the explicit form is the one no
  // bundler rewrites. Null when it cannot be worked out, which `nodePtyMissing` treats as "do not
  // check" rather than as a failure.
  const ptyLibDir = ((): string | null => {
    try {
      return path.dirname(createRequire(__filename).resolve('node-pty'))
    } catch (err) {
      log.write(`could not locate node-pty to check it: ${String(err)}`)
      return null
    }
  })()

  // The Host is where node-pty lives now. `withExitedPtyGuard`'s job — swallowing a write or resize
  // to a pty that has already gone — is the registry's `live` check here instead: it knows which
  // sessions have exited, and the app across the socket does not.
  // Made once for this process (remote runtime design §3.2, N11): a client comparing it learns the Host restarted. The
  // local hello, the Gateway's hello and the pty registry's replays (§3.7) carry the same value.
  const bootId = randomBytes(16).toString('hex')
  const registry = new PtyRegistry({
    bootId,
    spawn: (file, args, opts) => {
      // **Checked here, before every spawn, and not once at startup.** The file can go missing while
      // this Host is running — that is exactly what happened on 2026-09-22 — and the Host would not
      // notice, because it never reads it again until a spawn needs it. Which is the moment it stops
      // being able to tell anyone anything (see nodePtyCheck.ts for the mechanism). Two `existsSync`
      // calls per session is nothing beside what a spawn already costs.
      const missing = nodePtyMissing({ platform: process.platform, libDir: ptyLibDir, exists: existsSync })
      // Thrown rather than returned: `PtyRegistry.open` already catches a spawn that throws and
      // answers `pty-failed` with the message, which is the path this wants — the app shows the
      // sentence on the terminal (ptyFactory.ts) instead of a session that never appears.
      if (missing) throw new Error(`node-pty is incomplete: ${missing} is missing; the app repairs this at the next Host start`)
      const spawned = pty.spawn(file, args, { name: 'xterm-256color', ...opts })
      // After it returns: the console host of this pty exists by now, and is made before this mark.
      conhostReaper.spawned()
      return spawned
    },
    log: (m) => log.write(m),
    // A repeat kill's escalation (registry.ts `kill`): never a second ConPTY kill.
    killTree: (pid) => killTree(pid)
  })
  // Leftovers Task 5 (S3-2): the console hosts node-pty leaves behind on win32, one per pty that ended
  // by itself, reaped once no pty is live (conhostReaper.ts). A no-op elsewhere. Its closures only run
  // on a spawn or an exit, long after both consts exist.
  const conhostReaper = createConhostReaper({
    platform: process.platform,
    hostPid: process.pid,
    livePtys: () => registry.liveCount(),
    reapChildren: (q) => reapWindowsConsoleHosts(q),
    log: (m) => log.write(m)
  })
  registry.onExit(() => conhostReaper.exited())
  let handlePty: ReturnType<typeof attachPtyHost> | null = null

  // The Host's second registry: line processes — a chat session's protocol child (chat-sessions design
  // §6.5). Same lifetime rules as the ptys, none of the terminal parts.
  const procs = new ProcRegistry({
    spawn: nodeProcSpawn({ log: (m) => log.write(m), platform: process.platform }),
    log: (m) => log.write(m)
  })
  let handleProc: ReturnType<typeof attachProcHost> | null = null
  // Which app sockets hold which chat proc (chat takeover, constraint 3): the Host is a chat proc's
  // writer only while no app socket holds it. Fed by the server hooks below; an ended proc drops its holds.
  const procHolders = createProcHolders({ log: (m) => log.write(m) })
  procs.onExit((id) => procHolders.ended(id))
  // The MCP Gateway (Agent Control Plane release 2): shared stdio servers run here once per folder, and each session the
  // two registries open with a Gateway token reaches them over 127.0.0.1. Listens for the Host's whole life: the same
  // listener is where a sandboxed session's commands come in.
  // Credential-use records (credentials design §6): the Gateway's tool calls, and the GitHub operations the command layer
  // and the lifecycle run, each for whoever asked. `orch` is read inside the calls, long after it is made below.
  const useRecorder = createUseRecorder({ profileDir, log: (m) => log.write(m) })
  // **The Host's launch gate** (custom agents design): no registered agent's program runs here, `--version` included,
  // before a person confirmed its exact command, args and env and every secret it needs is stored. One gate for every
  // start of a registered agent this Host makes: the agent chats and terminals and `agents doctor` take it below, and it
  // is made this early so the driving's checks can take it too. Its first read with no trust key marks the registrations
  // in app-settings.json as confirmed (an upgrade), so a Host with no app attached starts them as before. Each start it
  // hands a secret to is recorded as a credential use.
  const agentStore = agentSecretStore(profileDir)
  const trust = agentTrust(agentStore)
  const launch = createLaunchGate({
    actor: 'host',
    registrations: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers,
    trust,
    secrets: agentSecrets(agentStore),
    recordUse: (u) => useRecorder.record(u)
  })
  const sessionOfOwner = (ownerId: string): string | undefined => ownerSession(ownerId, { registry, procs, acp: () => acpSessions })
  const mcpGateway = createGatewayHub({
    profileDir,
    ptys: registry,
    procs,
    sessionOfOwner,
    // The loopback route a sandboxed session's `astera` calls come in by (sandbox design §6): `orch` and `server` are
    // read when a call arrives, long after both are made
    call: (a) => orch.call(a),
    cliCaller: () => server.cliCaller(),
    hello: (nonce) => server.loopbackHello(nonce),
    log: hidingLog(profileDir, (m) => log.write(m)),
    onToolCall: (c) => {
      const sessionId = sessionOfOwner(c.ownerId)
      useRecorder.record({
        actor: 'session',
        ...(sessionId !== undefined ? { sessionId, ...workOfSession(orch.state(), sessionId) } : {}),
        entryId: `mcp:${c.serverId}`,
        provider: 'mcp',
        action: 'mcp.call',
        resource: `${c.serverName}/${c.tool}`,
        outcome: c.outcome,
        evidence: 'managed'
      })
    }
  })
  // The Host's own GitHub calls (the lifecycle's watch and its writes): its scheduled reads are not recorded, its writes are
  const hostGh = recordingGhRunner(defaultGhRunner, { actor: 'host' }, useRecorder, { background: true, originOf })

  let server: Awaited<ReturnType<typeof startHostServer>>
  /** Declared here and assigned below `createHostOrch` (S6 final review M3): the rolling wiring's
   *  `exits` getter reads it, and a `const` below that getter would throw in its temporal dead zone if a
   *  chain ever decided before the assignment. Null until then, and null for good without a spawner. */
  let exits: HostExits | null = null
  /** A Runtime's sessions as controllers read and drive them (remote runtime Phase 9a); built with the orch below and
   *  let go with the Host (its chat subscription, review M5). */
  let remoteSessions: RemoteSessions | null = null
  /** The Host's ACP agent sessions (S5 Task 9): built beside the session registries below, started before the server
   *  answers and disposed on the way out. Declared here so the way out reads it even if it comes first. */
  let acpSessions: AcpSessionManager | null = null
  let chatWatch: ChatCoordinatorWatch | null = null
  /** Every way out goes through here, and it ends the process whatever happened on the way. An earlier
   *  version put `process.exit(0)` after `killAll()` inside a `.then()` that nothing caught, and on
   *  win32 that was not theoretical: node-pty's ConPTY kill runs a helper process to enumerate the
   *  console, the helper fails under ELECTRON_RUN_AS_NODE ("AttachConsole failed"), and the throw
   *  reached the promise. The Host then sat there with its pipe closed and its sessions still running,
   *  and the rejection went nowhere because the promise was only `void`ed. The registry guards each
   *  kill now, and this guards the rest of the path. */
  const leave = (why?: string, code: number = 0): void => {
    // The idle and retire paths have already said why in the server's own log line; a signal has not.
    if (why) log.write(`${why} — leaving`)
    // A wait for a new version ends with this Host, whatever it leaves for. Never throws.
    updater?.dispose()
    // **The driver stops first** (S4+S5, the review of Task 12): no tick from here on, no commit, load
    // or app coming or going starts a pass, and a pass already under way stops at its next `mayStart`
    // (drivingWiring.ts) — before the spawner's own retiring flag is set below. From here on this Host
    // also starts no validation, review or repair, and the `killAll` below is not read as a failed
    // check: the Task stays validating or reviewing, and the next Host restarts it (a convergence Job)
    // or gates it (otherwise). Never throws.
    wiring?.dispose()
    // The GitHub watch reads no more: a read under way records into a state that is about to be saved and left. Nor does
    // the carrier push, a retry it scheduled included, nor does the early load load (G6 final review M2).
    githubWatch?.stop()
    lifecycleCi?.stop()
    earlyLoad?.cancel()
    // No reap from here on: a leaked console host ends with the Host (measured 2026-09-26).
    conhostReaper.dispose()
    // **The rolling stops with it** (S6 R16): its tick and the app-gone watch stop, so no takeover starts
    // from here on, and every chain is quieted. No roll waits: `killAll` below ends every session, a roll
    // in flight included, and the spawner refuses new respawns from `closeAndSettle` on. Never throws.
    rollingWiring?.dispose()
    // So do the Antigravity limit waits: their timers stop, and their records keep them for the next Host. Never throws.
    agentLimitResume.dispose()
    // The session events stop with the rolling that feeds them. Never throws.
    sessionEvents?.dispose()
    // So do observe mode's sources; what they handed over is flushed below. Never throws.
    auditSources.dispose()
    // And the token sources; what they handed over is saved below. Never throws.
    tokenSources.dispose()
    // The work units' watchers and their sync timer stop with them. Never throws.
    hostWorkUnits?.dispose()
    // The MCP HTTP entrance stops with the Host (MCP HTTP §3): its stdin ends, which is its way out, and
    // a Host that exits before the kill's grace still ends that pipe. Never rejects.
    void mcpHttp.stop()
    // The Remote Gateway stops with the Host the same way: its stdin ends (remote runtime design §2.3). Never rejects.
    void gateway.stop()
    // The MCP Gateway's servers stop with the Host: they are its children, and nothing else would end them. Never rejects.
    void mcpGateway.close().catch(() => {})
    // **The Slack stops with them** (Slack in the Host, Task 5): its socket is closed and its timers
    // stopped before the server stops accepting, so a Host on its way out holds no socket an app taking
    // Slack back would be a second one beside. Never rejects.
    void slackWiring?.dispose()
    remoteSessions?.dispose()
    // A revoke's pause still waiting to be retried is dropped (remote governance R7-2): the next Host starts with no
    // timer, and the client stays revoked on disk. Never throws.
    chatWatch?.close()
    orch.dispose()
    // Before the close, so a Host that is on its way out is not offered up as one to end. A failure
    // here costs nothing: the app checks the executable behind the pid before acting on it, and a
    // record this Host left behind names a pid that is about to stop existing.
    try {
      rmSync(hostPidFilePath(profileDir), { force: true })
    } catch {
      /* the app validates what it reads there anyway */
    }
    // No new client from here on, and the ones connected are kept for the settle below: an app that
    // is replacing this Host must reach the new one, not this one (fix round, I3). `server` is unset
    // only if the listen itself failed, and that path exits without coming here.
    server.stopAccepting()
    void (async () => {
      // **The plugins stop with it** (plugin runtime design P11; 2b final review I3): each is sent `shutdown` with its
      // grace, then killed with what it started, while the orch still answers their last calls. Started here, beside
      // the workspaces and the spawns below, so the three caps overlap and the way out stays within the wait `host stop`
      // gives it (HOST_STOP_WAIT_MS). Capped: past the cap a plugin still ends, since its channel closes with this
      // process. Never rejects.
      // An install from npm still running ends too, rather than outlive this Host (2e final review M8).
      plugins.stopNpm()
      // The language servers stop with it too (Phase 3 Part 3): each sent shutdown and exit, then killed with what it
      // started; capped the same way, and awaited beside the plugins. An install still running ends with npm's.
      lspNpm.stopAll()
      lspOpenSets.dispose()
      lspRootWatch.close()
      const lspStopped = disposeWithin(lspManager.stopAll(), LSP_STOP_CAP_MS, () => log.write(`the language servers were still stopping after ${LSP_STOP_CAP_MS / 1000} s; leaving anyway`))
      const pluginsStopped = disposeWithin(pluginRuntime.stopAll(), PLUGIN_STOP_CAP_MS, () =>
        log.write(`the plugins were still stopping after ${PLUGIN_STOP_CAP_MS / 1000} s; leaving anyway`)
      )
      // The ACP agent sessions end with it (S5 Task 9): each connection disposed (its agent's process tree killed) and
      // each journal flushed; the records stay for the next Host, which spawns nothing for them. Capped like the rest.
      const acpStopped = acpSessions
        ? disposeWithin(
            acpSessions.dispose().catch((err) => log.write(`the ACP agent sessions could not be ended cleanly: ${String(err)}`)),
            DISPOSE_CAP_MS,
            () => log.write(`the ACP agent sessions were still ending after ${DISPOSE_CAP_MS / 1000} s; leaving anyway`)
          )
        : Promise.resolve()
      // A Host that leaves on its own settles its start, so it never counts toward a crash loop (PE-D part 3). Never rejects.
      const startSettled = plugins.leaving()
      // The workspaces first (spec, Lifecycle: "when the Host leaves"): each launched tree killed, each
      // desktop closed, each helper ended, and workspaces.json emptied. Never rejects. Capped (final
      // review Important 2): a hung helper must not hold the way out, and the server's listener with it,
      // for tens of seconds. Past the cap the cleanup goes on in the background and this Host moves on;
      // the next Host's leftover sweep ends whatever it had not reached.
      await disposeWithin(
        workspaces.dispose().catch((err) => log.write(`the agent workspaces could not be cleaned up: ${String(err)}`)),
        DISPOSE_CAP_MS,
        () => log.write(`the agent workspaces were still cleaning up after ${DISPOSE_CAP_MS / 1000} s; leaving anyway, the next Host sweeps what is left`)
      )
      // **The spawns this Host already took finish first** (Host S2 design §8.4, R8), and no new one
      // is taken from here on. Bounded by the app's own spawn deadline: past that, the app has given
      // up on the session anyway. `closeAndSettle` never rejects, and the chain below runs whatever
      // happens here.
      if (spawner) await spawner.closeAndSettle(SPAWN_DEADLINE_MS).catch((err) => log.write(`the spawns in flight could not be waited for: ${String(err)}`))
      // The plugins, awaited before the server closes (started at the top of this tail).
      await pluginsStopped
      await startSettled
      await lspStopped
      await acpStopped
      // A run report's comment already on its way finishes first, while the orch still answers its record. Capped. Never rejects.
      if (runReportPoster)
        await disposeWithin(runReportPoster.idle().catch(() => {}), RUN_REPORT_IDLE_CAP_MS, () =>
          log.write(`a run report was still being posted after ${RUN_REPORT_IDLE_CAP_MS / 1000} s; leaving anyway`)
        )
      await server
        .close()
        .catch((err) => log.write(`the server did not close cleanly: ${String(err)}`))
        .finally(async () => {
          // The journal's handle, once no command can reach a commit any more: the spawns have settled and
          // the server has closed. Never throws.
          hostJournal.close()
          // And the public event log's lines a failed write still holds (SDK 1d final review I1), capped like the
          // log's own flush below so a stuck disk cannot hold the way out. Never rejects.
          await disposeWithin(eventLog.flushed(), LEAVE_LOG_FLUSH_CAP_MS, () => {})
          eventLog.close()
          // And observe mode's records still on their way to the disk, capped the same way. Never rejects.
          await disposeWithin(auditRecorder.flushed(), LEAVE_LOG_FLUSH_CAP_MS, () => {})
          // And the plugin audit log's records, the plugins' last exits among them and a burst's count still open in its
          // window, capped the same way. Never rejects.
          await disposeWithin(pluginAudit.drain(), LEAVE_LOG_FLUSH_CAP_MS, () => {})
          // And the tokens read since the last save, capped the same way. Never rejects.
          await disposeWithin(tokenStore.save(), LEAVE_LOG_FLUSH_CAP_MS, () => {})
          // A server run killed here did not finish: its configuration keeps the result it had (server tests final review I2)
          serverRuns.closing()
          registry.killAll()
          procs.killAll()
          // Every buffered log line on disk before the exits below are armed (stage 3, task 3). First the
          // async appends already in flight are awaited, capped so a stuck disk cannot hold the way out
          // (review I1): a sync line written while one is in flight could land before it. Then what is
          // left goes synchronously. The process's exit hook flushes once more for anything written
          // after this. Neither throws nor rejects.
          await disposeWithin(flushAll(), LEAVE_LOG_FLUSH_CAP_MS, () => {})
          flushAllLogsSync()
          // Both deferred, and both unref'd: see EXIT_SETTLE_MS. Unref'd so that a Host whose loop
          // empties on its own is not held open by its own way out. Armed after the settle, so the
          // hammer never lands while a spawn is still being waited for.
          // A loop that empties before the timer ends the process too, with the same code
          process.exitCode = code
          setTimeout(() => process.exit(code), EXIT_SETTLE_MS).unref()
          setTimeout(() => process.kill(process.pid, 'SIGKILL'), EXIT_HAMMER_MS).unref()
        })
    })()
  }

  // Shared with `orch` below so the version the handshake reports and the version `orch-call status`
  // answers never drift apart.
  const hostVersion = runningVersion

  /** Session work units (E2 §4): built below, once `orch` exists, and only with a spawner. Declared here
   *  because the worktrees' `git-op` and the rolling's events reach it, and both are built first. */
  let hostWorkUnits: HostWorkUnits | null = null

  // The Host's own worktree registry (Host S3 §3.1, §3.3, §3.4): forks, merges and removes Job
  // worktrees over its own registry, whether or not an app is attached. Construction reads and writes
  // nothing, so building it unconditionally keeps S2's "constructed, not loaded" rule — at start its
  // registry is read only by `loadWorktreesIfSpawning` below, and only when there is a spawner (R5);
  // with no spawner nothing else here ever reaches `worktrees` either, so nothing is read at all.
  //
  // `server` and `orch` are assigned below; its closures only run inside an operation, long after both
  // exist.
  // Phase 10: the git range each Run and attempt worked over, recorded as the state moves and around every merge.
  // Made below, once `orch` exists to record through; the worktrees' merge hooks read it when a merge runs.
  let runGit: RunGitRecorder | null = null
  // Where each review finding was made (Phase 3 Part 4), recorded as reviews end; built beside runGit
  let findingAnchors: ReturnType<typeof createFindingAnchorRecorder> | null = null
  let githubWatch: GithubWatch | null = null
  let lifecycleCi: LifecycleCi | null = null
  /** Assigned below `createHostOrch`, which it needs: the orch hands it every Run a commit finishes (run report C2). */
  let runReportPoster: RunReportPoster | null = null
  let earlyLoad: { cancel(): void } | null = null
  const worktrees = createHostWorktrees({
    profileDir,
    integrateHooks: () => runGit,
    homeDir: os.homedir(),
    ptys: registry,
    procs,
    acp: () => acpSessions,
    getState: () => orch.state(),
    lang: () => (wiring ? wiring.checks.langNow() : 'en'),
    // E2 §4: a merge this Host runs is its own git operation for its work units too, registered before
    // the merge starts (the `begin` is told right before `git merge`).
    broadcast: (m) => {
      if (m.t === 'git-op') hostWorkUnits?.onGitOp(m)
      server.broadcast(m)
    },
    log: (m) => log.write(m),
    app: { hasApp: () => server.hasApp(), act: (name, args) => server.act(name, args), lastAppPid: () => server.lastAppPid() }
  })

  // The Job Journal (Host journal J1, J2): this Host writes it while every attached app yields it, or none
  // is attached. `server` is assigned below; `writer` and `hostStartedAt` run only inside a commit.
  const hostJournal = createHostJournal({
    profileDir,
    writer: () => !server.appsKeep(HOST_YIELD_JOURNAL),
    hostStartedAt: () => server.startedAt,
    now: () => new Date().toISOString(),
    log: (m) => log.write(m)
  })
  await hostJournal.start()

  // The public event log (SDK 1d): every commit's events, kept beside the state in <profile>/orch and read back here,
  // so a cursor outlives the Host that gave it. Only read before the bind; commits, which write it, come after.
  const eventLog = createHostEventLog({ dir: path.join(profileDir, 'orch'), bootId, now: () => new Date().toISOString(), log: (m) => log.write(m) })
  await eventLog.load()

  // What each session spent for a Dispatch or a Run's coordinator (observe mode design §10): <profile>/token-totals.json,
  // read once here beside the event log; written by the token sources (made below) and pruned with the Runs once the
  // orch (made below too) has the state in memory.
  const tokenStore = await openTokenStore({ profileDir, state: () => (orch.loaded() ? orch.state() : null), log: (m) => log.write(m) })

  // How It Works (E1 §2, §3): this Host writes understanding.json while every attached app yields it, or
  // none is attached, read per write. Loaded at start whether or not it writes now, so a record a dead
  // Host left `generating` reads as interrupted; **not the writer before the server listens** (a Host that
  // loses the bind race must write nothing), so that interruption is saved once it does, below, or when
  // the apps change. `orch` hands it every Run a commit finishes.
  const hostUnderstanding = createHostUnderstanding({
    file: path.join(profileDir, 'understanding.json'),
    profileDir,
    writer: () => server !== undefined && !server.appsKeep(HOST_YIELD_UNDERSTANDING),
    // accounts.json and app-settings.json: hostUnderstanding reads both per call, retried.
    descriptors: makeDescriptors(process.platform),
    // The Host's own registry; empty without a spawner, which never loads it, and then no key folds.
    worktrees: () => worktrees.list(),
    // The app's reader for the same material (ipc.ts): no range, or one git could not read, gives none.
    readCommits: async (root, from, to) => (from && to ? ((await readRange(root, from, to))?.subjects ?? []) : []),
    log: (m) => log.write(m),
    push: (root) => server.broadcast({ t: 'understanding-state', root }),
    // The Credentials list: the agent writing a record is started in the project, so it loses what a session there would
    hiding: createHidingSource({ profileDir, projectOf: projectOfWorktrees(() => worktrees.list()), log: hidingLog(profileDir, (m) => log.write(m)) })
  })
  await hostUnderstanding.load()

  // The Host's own spawn path (Host S2 design §2.1): orchestration workers and coordinators started in
  // this registry, so a coordinator's worker-start works with no Astera window open. Null when the
  // Host was started without the CLI paths, and then those commands go to the app as before (R1).
  //
  // It writes nothing until its first spawn (R6). `server` and `orch` are assigned below; its
  // closures only run inside a command, long after both exist.
  // The Host runtime's node.exe runs the capture scripts (spawner.ts); Electron run as node cannot,
  // since it needs ELECTRON_RUN_AS_NODE, which no agent may inherit (HOST_ONLY_ENV).
  const captureNode = process.versions.electron ? undefined : process.execPath
  /** Whether a session asks a person something now, for every text this Host types by itself. Read at the call: the session
   *  rows are built below, long before anything is typed. */
  const asks: Asks = async (id) => asksPerson(await hostSessions.sessionTurn(id))
  const spawner = createHostSpawner({
    profileDir,
    requireCli,
    // Synced first, so a spawn right after an import finds the listener open
    gatewayPort: () => mcpGateway.sync(),
    env: process.env,
    platform: process.platform,
    homeDir: os.homedir(),
    registry,
    broadcast: (m) => server.broadcast(m),
    getState: () => orch.state(),
    log: (m) => log.write(m),
    worktrees,
    captureNode,
    // R4: an app old enough to have no S3 worktree module of its own still keeps doing this work
    // itself, and says so in its `hello.yields` (HOST_YIELD_WORKTREES).
    appKeepsWorktrees: () => server.appKeeps(HOST_YIELD_WORKTREES),
    // Host journal (A19 lifted): the prompt rows of the workers this Host starts, read against its state.
    onPromptWrite: (e) => hostJournal.promptWrite(e, orch.state()),
    asks,
    // Agent Profiles design §5: a spawn from a profile stamps its use through the Host's own command
    touchAgentProfile: (id) => touchAgentProfile(id),
    // Task K: the runner bundled beside this Host's own bundle, run by this Host's executable as node: a sandboxed Claude
    // Task's check under srt on macOS and Linux (the app's Electron), and a sandboxed Codex Task's check on Windows (fix
    // round 2), from the copy the Host's runtime keeps beside host.js, under its own node (scripts/host-runtime.mjs)
    checkRunnerPath: path.join(__dirname, 'sandbox-check.js')
  })

  // R10: the one read that may heal a damaged worktrees.json, done once — and only when the Host
  // spawns anything of its own (R5). With no spawner nothing built above ever reaches `worktrees`, so
  // nothing is read here either, which is S2's rule kept whole in S3. Awaited (fix round 1, M2): an
  // operation that reached the registry before this heal finished would read it still damaged.
  await loadWorktreesIfSpawning({ hasSpawner: spawner !== null, worktrees, log: (m) => log.write(m) })

  // The Slack SDK (Slack in the Host, P1): loaded once, with import(), before the server fixes its
  // features, and **only with a spawner** (`slack-owner` rides `spawn`). A failed load is logged by its
  // error name and this Host announces no `slack-owner`, so the app keeps Slack. Nothing else reads it
  // yet: the Host's Slack composition is built below the rolling.
  const slackSdk = spawner ? await loadSlackSdk({ env: process.env, log: (m) => log.write(m) }) : null
  /** What this Host announces beyond the core flags: in every hello, and to a plugin's client (plugin runtime design P10). */
  const announcedFeatures = (): string[] =>
    hostFeatures({
      spawns: spawner !== null,
      slack: slackSdk !== null,
      workspace: workspaceSupported(process.platform),
      // The specs folder rides the spawner (below), and agentTerminals is built for every Host: orchDeps' own condition
      agentCoordinator: spawner !== null,
      // A chat coordinator rides the spawner as the agent coordinator does (its tools come through the `astera mcp serve` stdio shuttle and the Host connection)
      chatCoordinator: spawner !== null
    })

  // **The Host drives Jobs** (S4+S5 §4, §5.1): its own checks, the dispatch loop and its triggers, and
  // the hooks they hand `createHostOrch` and `startHostServer` — one composition, which the integration
  // rig builds too (N11). **Only with a spawner** (R7): a Host that cannot start a worker cannot place
  // one, and one that announced `dispatch` anyway would stop the app's own loop in front of a Host that
  // places nothing. `orch` and `server` are assigned below; every closure here runs long after both.
  // The server user's login shell PATH (server runs design §5.2, §5.12): a Host run as a service has its unit's fixed
  // PATH and no $SHELL, so the shell comes from the passwd entry. One cache for the checks and the server runs, warmed
  // now so the first one already has it.
  const loginPath = createLoginPathCache({
    platform: process.platform,
    shell: () => {
      try {
        return os.userInfo().shell || process.env.SHELL || undefined
      } catch {
        return process.env.SHELL || undefined
      }
    }
  })
  void loginPath.fresh()
  /** The Runtime's gate for a Job's work agent (remote short resources design §5.2). Built below, once the sampler
   *  and the orchestration it reads exist; until then, and on a computer not used as a remote, nothing is held back. */
  let admission: HostAdmission | null = null
  let updater: HostUpdater | null = null
  /** Whether other computers may connect to this Host, as the supervisor's settings read last said (set below, where
   *  that read is). False until then. */
  let remoteOpenNow: () => boolean = () => false
  // Closed with the driving, which holds them for as long as it drives
  const remoteLinks = createRemoteLinks({ profileDir, version: hostVersion })
  const wiring = spawner
    ? composeHostDriving({
        profileDir,
        admission: () => admission,
        reapGivesUp: () => remoteOpenNow(),
        remotes: remoteLinks,
        loginPath,
        launch,
        platform: process.platform,
        env: process.env,
        registry,
        procs,
        spawner,
        agentTurn: (id) => agentTerminals.turnOf(id),
        asks,
        acp: () => acpSessions,
        // A Run's news to a chat coordinator; the input is built below, read when the loop runs
        chat: chatNewsPort({ acp: () => acpSessions, input: () => agentInput }),
        worktrees,
        orch: () => orch,
        server: () => server,
        log: (m) => log.write(m),
        now: () => new Date().toISOString(),
        nowMs: () => Date.now(),
        // Host-owned recovery (remote runtime design §2.6) reads and writes the journal this Host writes.
        journal: hostJournal
      })
    : null

  // The tokens each session spent (observe mode design §10), in every mode: read from the transcripts, rollouts and
  // chat lines the providers already write, kept per session for the Dispatch or Run it worked for (whom from the
  // state as the orch holds it, made below), in the token store opened above. Before any pty or process opens, so every
  // session's start is heard; `runs get` and `tasks-get` total them. Made before the recorder, which asks them the turns
  // the sessions' lines tell.
  const tokenSources = createTokenSources({
    store: tokenStore,
    ptys: registry,
    procs,
    statusLinePayload: (sid) => (spawner ? spawner.statusLinePayload(sid) : Promise.resolve(null)),
    ownerOf: (sessionId, at, last, turn) => tokenOwnerOf(orch.state(), sessionId, at, last, turn),
    log: (m) => log.write(m)
  })
  // Observe mode's recorder (observe mode design §5, §8): the sources hand it the tool calls a session finished, and it
  // keeps them under <profile>/audit while the mode is observe, touching nothing in compatibility. Made above the
  // rolling, whose hook tap is one of its sources. A session is read from the two registries' notes and its Dispatch
  // from the state as the orch holds it (made below, before any source can call), never loaded for this: a Host that
  // has not loaded has placed none; an ended attempt's worker and a finished Run's coordinator after the end, until a
  // person prompts the session, as the token sources read its prompts (a task notification or what Astera types into
  // it does not end it). The mode is read through readAuditPolicy, which throws on a file it cannot read
  // cleanly, so the recorder keeps only a clean read (a missing file is compatibility); the copy of a damaged one is
  // the policies commands' to keep.
  // Enforce (enforce design §5, E5): a session started in Enforce whose calls arrive with no line of its blocking hook
  // runs unchecked, so it is stopped, and its tab says why first, in the app's language: a terminal's in its own output
  // (replayed to an app that attaches later), a chat's as its last error, through its process whoever writes it (final
  // review I3: the Host's own chat manager holds only the chats it writes).
  const stopUnhooked = (sessionId: string): void => {
    const sentence = t(wiring ? wiring.checks.langNow() : 'en', 'session.spawn.enforce.hookMissing')
    const ptyId = registry.sessionPty(sessionId)
    if (ptyId !== null) {
      registry.say(ptyId, `\r\n[Astera] ${sentence}\r\n`)
      registry.kill(ptyId)
      return
    }
    const procId = [...procs.list()].reverse().find((e) => e.alive && e.meta?.kind === 'chat' && e.meta.id === sessionId)?.id
    if (procId !== undefined) procs.stop(procId, sentence)
  }
  const auditRecorder = createAuditRecorder({
    profileDir,
    mode: async () => (await readAuditPolicy(profileDir, { keepDamaged: false }))?.mode ?? 'compatibility',
    sessionInfo: registrySessionFacts({ ptys: registry, procs }),
    dispatchOf: dispatchOfWithTurns(() => orch.state(), tokenSources),
    log: (m) => log.write(m),
    onHookMissing: (sessionId) => stopUnhooked(sessionId)
  })
  // The enforce files of an earlier Host's sessions, which ended with it: only the files of sessions alive stay, so a
  // session's file holds only its own calls. Before any session opens.
  await pruneEnforceFiles(profilePaths(profileDir).enforceEvents, new Set(registry.liveEntries().flatMap((e) => (e.meta ? [e.meta.id] : []))))
  // Its sources (audit/sources.ts): the observed Claude sessions' audit files in hook-events (their own watcher, apart
  // from the rolling's), the chat processes' lines and the Codex rollouts the pty notes name, followed for the sessions
  // started observed. Before any pty or process opens, so every session's start is heard.
  const auditSources = createAuditSources({
    recorder: auditRecorder,
    ptys: registry,
    procs,
    hookEventsDir: hookEventsDirIn(profileDir),
    enforceDir: profilePaths(profileDir).enforceEvents,
    // A terminal note that does not say whether its session got the use hooks (an app that did not write it) is a Claude
    // session's when its account is (lifecycle design §4.12, ruling R6-8)
    claudeAccount: async (accountId) => {
      const account = (await readAccountEntries(path.join(profileDir, 'accounts.json'))).find((a) => a.id === accountId)
      return account !== undefined && providerOf(account) === 'claude'
    },
    log: (m) => log.write(m)
  })

  // The agent sessions whose screen waits on a person (headless runtime design §4): a consent, a trust question, a
  // sign-in, a permission question, an approval. Read by `runs get`, `runs wait` and `runs follow`; nothing answers them.
  const blockedSessions = createBlockedSessions({
    registry,
    providerOf: async (accountId) => {
      const account = (await readAccountEntries(path.join(profileDir, 'accounts.json'), readFileRetrying)).find((a) => a.id === accountId)
      return account !== undefined ? providerOf(account) : null
    },
    now: () => new Date().toISOString(),
    log: (m) => log.write(m)
  })

  /** Declared above the rolling (the S6 final review M3 lesson): Task 6 has the rolling's events reach it,
   *  and a `const` below would be in its temporal dead zone. Null without a spawner or without the SDK. */
  let slackWiring: HostSlackWiring | null = null
  /** The session events of the public log (plugin Phase 3, events and notifications design N2, N3), declared above the
   *  rolling for the same reason: its taps read it at the call. Made below once the session rows exist; null without a
   *  spawner. */
  let sessionEvents: HostSessionEvents | null = null

  // **The Host rolls its sessions** (S6 §2, §3A): the two coordinators over this registry, the roll tap, and
  // the takeover of a gone app's sessions — one composition, which the S6 rig builds too. **Only with a
  // spawner** (R17): a roll's respawn is the spawner's, and `rolling` is announced with `spawn` or not at
  // all. `orch`, `server` and `exits` are assigned below; building reads none of them (preflight B2).
  const rollingWiring =
    spawner && wiring
      ? composeHostRolling({
          profileDir,
          platform: process.platform,
          registry,
          procs,
          procHolders,
          version: hostVersion,
          spawner,
          // No exits yet means no app has attached, so no app holds any pty: the holders are empty.
          exits: () => exits ?? { holdersOf: () => [] },
          server: () => server,
          orch: () => orch,
          lang: () => wiring.checks.langNow(),
          log: (m) => log.write(m),
          nowIso: () => new Date().toISOString(),
          asks,
          // Slack in the Host Task 6: the Host's own rolls and every hook event are its Slack's sources.
          // Read at the call: the Slack composition is built below, and each tap isolates itself.
          // E2 §4: and its work units, first, so the open unit is re-keyed before the old pty's exit lands.
          onRollEvent: (e) => {
            if (e.t === 'session-rolled')
              hostWorkUnits?.onRolled({ oldSessionId: e.oldSessionId, newSessionId: e.info.id, transcriptPath: e.dest, kind: e.info.kind })
            slackWiring?.onRollEvent(e)
            if (e.t === 'roll-state') sessionEvents?.onRollState(e.event)
          },
          hookTap: (sid, p) => {
            slackWiring?.onHookEvent(sid, p)
            sessionEvents?.onHookEvent(sid, p)
          }
        })
      : null

  // **The Host's Slack** (Slack in the Host, spec §3): slack.json read only, one notifier, one inbox, and
  // the socket held only while no attached app keeps Slack (P4). **Only with a spawner and the SDK**:
  // `slack-owner` is announced on the same two facts, and a Host without it answers slack-reload 501.
  // Nothing is opened until `start()` below, once the server exists. The accounts come from the rolling's
  // own snapshot, and its chats and chains are what the Host sources itself (Task 6).
  slackWiring =
    spawner && wiring && rollingWiring && slackSdk
      ? composeHostSlack({
          profileDir,
          sdk: slackSdk,
          registry,
          procs,
          statusLinePayload: (id) => spawner.statusLinePayload(id),
          chats: rollingWiring.chats,
          rolling: rollingWiring.rolling,
          server: () => server,
          lang: () => wiring.checks.langNow(),
          // Release step 5: the Antigravity and OpenCode sessions with Slack, and the one input path a reply goes through.
          // All three are built below; read at `start()` and at a reply, long after.
          agentTerminals: () => agentTerminals,
          acp: () => acpView,
          agentInput: () => agentInput,
          // A reply is how a Claude question is answered from Slack; a Codex menu takes none
          asks: async (id) => (await hostSessions.sessionById?.(id))?.provider === 'codex' && (await asks(id))
        })
      : null

  // The orchestration state and the commands over it (host control plane design §5, §6).
  //
  // **Constructed, not loaded.** `ready()` is deliberately not called here: the app still builds its
  // own store on this same file and still runs its boot cleanup, and loading here would put a second
  // process's restart recovery on it. The first call that needs the state loads it, and once the app
  // has pushed its state there is nothing left to load — see `createHostOrch`. That is still true now
  // that the Host can start sessions itself: a spawn happens only inside a command, and every command
  // waits on `ready()` first.
  //
  // `server` is assigned a few lines down; every one of these closures runs long after that, because
  // nothing can call them before a client has connected.

  // **The Host's agent terminal sessions** (S5b): a registered Antigravity or OpenCode agent's own TUI in a pty of this
  // registry, on no account, held here whether or not an app is attached. The registry itself, not a pty factory: their
  // `pty-opened` goes out from ptyHost.ts, to the apps that hold agent terminals only (S5b Task 8). Asking follows the
  // app-wide permission mode, the read a Claude terminal's bypass takes; the environment is a review agent's, as the ACP
  // sessions' below. agy's statusLine capture runs under the node
  // the spawner's Claude captures run under (its StatusLineManager's rule), looked up once, and under the bare `node` on a
  // Host with no spawner.
  let agentCaptureNode: string | null = null
  const agentCaptureNodeOf = (): string => {
    if (agentCaptureNode !== null) return agentCaptureNode
    if (spawner === null) agentCaptureNode = 'node'
    else if (process.platform === 'win32') agentCaptureNode = captureNode ?? 'node'
    else agentCaptureNode = resolveNodePath(process.env as { PATH?: string }, existsSync, process.platform)
    return agentCaptureNode
  }
  // How this Host reaches an Ollama (model profiles): fetch, and every address a name resolves to for the endpoint policy.
  // Only when asked: the `model-profiles-*` commands' load and try, and a session started on a profile (Task 5)
  const ollamaDeps: OllamaDeps = {
    fetch: (input, init) => fetch(input, init),
    lookup: async (host) => (await dns.promises.lookup(host, { all: true })).map((a) => a.address)
  }
  /** The model profiles an OpenCode agent session starts on (model profiles design 3.3): model-profiles.json read at each
   *  such start and the profile's Ollama checked against the endpoints of that read, by both agent managers and by
   *  `sessions create`. */
  const modelProfilePort: ModelProfilesPort = {
    read: () => readModelProfiles(profileDir),
    check: (p, allowed) => checkOllamaProfile(p, allowed, ollamaDeps)
  }
  const agentTerminals = createAgentTerminals({
    profileDir,
    platform: process.platform,
    ptys: registry,
    agents: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers,
    bypass: async () => (await readAgentPermissionMode(path.join(profileDir, 'app-settings.json'))) === 'yolo',
    policyMode: () => readPolicyMode(profileDir),
    env: (cwd) => {
      const base = hostWorkerBaseEnv(process.env)
      return spawner?.checkEnv ? spawner.checkEnv(base, cwd).env : base
    },
    nodePath: agentCaptureNodeOf,
    orchEnv: () => spawner?.orchEnvNow(),
    // A past conversation an agent chat session holds is continued there (round 3, R10); `acpSessions` is made below
    conversationHolder: (c) => acpSessions?.conversationHolder(c),
    // A new terminal on a conversation is compared against its last session, a chat's too (model profiles design 3.5)
    conversationBinding: (c) => acpSessions?.conversationBinding(c),
    modelProfiles: modelProfilePort,
    launch,
    // Typed once, as no person's; `agentInput` is made below
    deliver: (id, text) =>
      void agentInput.deliver(id, text, 'news').then((r) => {
        if (!r.ok) log.write(`agent terminal ${id}: its first prompt was not given (${r.code})`)
      }, (e: unknown) => log.write(`agent terminal ${id}: its first prompt was not given (${e instanceof Error ? e.message : String(e)})`)),
    log: (m) => log.write(m)
  })
  // Server terminal design 1.1: a shell a person at a paired computer opens in one of this Host's projects. The server
  // user's login shell, from the Host's worker environment (no token, no agent session's marks)
  const serverShells = createServerShells({
    ptys: registry,
    spawn: () =>
      loginShellSpawn(process.platform, {
        userShell: (() => {
          try {
            return os.userInfo().shell
          } catch {
            return null
          }
        })(),
        ...(process.env.SHELL ? { envShell: process.env.SHELL } : {}),
        locate: async (file) => (await findOnPath(process.env.PATH ?? '', file, defaultProbe)).at
      }),
    env: () => hostWorkerBaseEnv(process.env),
    log: (m) => log.write(m)
  })
  // Their last answers are read from a copy of the agent's store in the temp folder; copies an earlier Host left there (it
  // ended between a copy and its removal) are swept once, in the background. It never rejects; what fails is logged
  void sweepSnapshotCopies({ log: (m) => log.write(m) })
  // S5b Task 8: and their state, to the apps that hold them (those whose hello yields `agent-terminals`): each change, and
  // where each stands right after such an app's hello (`onAppGreeted` below). Their ptys reach only those apps too
  // (ptyHost.ts). `server` is assigned below; nothing is told before a session exists, which takes a command.
  const agentTerminalPush = attachAgentTerminalPush({
    terminals: agentTerminals,
    broadcast: (m, to) => server.broadcast(m, to),
    log: (m) => log.write(m)
  })
  // Before any session opens, so each is heard from its first byte
  const codexTurns = attachCodexTurns({ registry, blockOf: (id) => blockedSessions.snapshot().get(id)?.reason ?? null })
  /** `astera sessions`' registries: answered here and read back by `sessions create` for its answer. The agent terminal
   *  sessions are rows too, from their manager. */
  const hostSessions = registrySessions({
    ptys: registry,
    procs,
    hookEventsDir: hookEventsDirIn(profileDir),
    accounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
    agentTerminals,
    codexTurns
  })
  // IDE-04: and which of them wait on a person, where the app cannot see it itself
  const sessionAttentionPush = attachSessionAttentionPush({
    live: () => registry.list().flatMap((e) => (e.alive && e.meta?.kind === 'session' ? [e.meta.id] : [])),
    turnOf: (id) => hostSessions.sessionTurn(id),
    codex: codexTurns,
    blocked: blockedSessions,
    broadcast: (m) => server.broadcast(m),
    log: (m) => log.write(m)
  })
  registry.onExit((ptyId) => {
    const meta = registry.metaOf(ptyId)
    if (meta?.kind === 'session' && registry.sessionPty(meta.id) === null) sessionAttentionPush.ended(meta.id)
  })
  // **The Host's ACP agent sessions** (S5 Task 9): conversations with the registered ACP agents, started by this
  // process's own factory (spawner or not) and held here whether or not an app is attached. Their permission cards follow
  // the app-wide mode and each session's unattended policy; the Host is their writer while no app is attached, so the
  // policy is reviewed when an app attaches or leaves (`onAppsChanged` below, preflight finding 20) and when an app's
  // hold on a chat proc changes (the signal the Host's chats hear). Nothing runs until `start()`, before the server.
  const acpAppChanges = new Set<() => void>()
  // Each chat's agent is handed the Astera tools as a stdio MCP server; a Host with no spawner has no shuttle, and its chats keep []
  const chatTools = spawner
    ? createChatTools({
        entry: (id, token) =>
          asteraMcpServer({ platform: process.platform, shuttlePath: spawner.orchEnvNow()?.cliPath ?? null, comSpec: process.env.ComSpec, sessionId: id, token, profileDir }),
        register: (t, id, f) => mcpGateway.registerSession(t, id, f),
        forget: (id) => mcpGateway.forgetSession(id),
        // Its help printed and nothing else; ended if it has not gone in 30 s
        warm: () => {
          const w = asteraShuttleWarm({ platform: process.platform, shuttlePath: spawner.orchEnvNow()?.cliPath ?? null, comSpec: process.env.ComSpec })
          if (w === null) return
          try {
            const child = childProcess.spawn(w.command, w.args, { stdio: 'ignore', windowsHide: true })
            child.on('error', () => {})
            const timer = setTimeout(() => child.kill(), 30_000)
            child.on('exit', () => clearTimeout(timer))
          } catch (e) {
            log.write(`chat tools: not warmed: ${String(e)}`)
          }
        }
      })
    : undefined
  acpSessions = createAcpSessionManager({
    profileDir,
    clientVersion: hostVersion,
    platform: process.platform,
    agents: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers,
    spawn: nodeProcFactory,
    // A review's agent's environment, with the Credentials list's hiding applied in the session's folder when it can
    env: (cwd) => {
      const base = hostWorkerBaseEnv(process.env)
      return spawner?.checkEnv ? spawner.checkEnv(base, cwd).env : base
    },
    permissionMode: () => readAgentPermissionMode(path.join(profileDir, 'app-settings.json')),
    policyMode: () => readPolicyMode(profileDir),
    // `server` is assigned below; a card asks this only once a command, which needs the server, started a session
    appAttached: () => (server as typeof server | undefined)?.hasApp() === true,
    onAppChange: (cb) => {
      acpAppChanges.add(cb)
      const offHolds = procHolders.onChange(cb)
      return () => {
        acpAppChanges.delete(cb)
        offHolds()
      }
    },
    // A past conversation an agent terminal session holds is continued there (round 3, R10)
    conversationHolder: (c) => agentTerminals.conversationHolder(c),
    // A new chat on a conversation is compared against its last session, a terminal's too (model profiles design 3.5)
    conversationBinding: (c) => agentTerminals.conversationBinding(c),
    modelProfiles: modelProfilePort,
    ...(chatTools ? { chatTools } : {}),
    // A checkpoint restart of a chat that coordinates a Run: its brief as the Run stands now, and the slot moved first
    coordinatorBrief: (id) => orch.coordinatorBriefOf(id),
    rekeyCoordinator: (a) => orch.rekeyCoordinatorSession(a),
    launch,
    log: (m) => log.write(m)
  })
  const acp = acpSessions
  /** Release step 5: the agent chat sessions as the app's push and the Host's Slack read them. */
  const acpView = {
    subscribe: (cb: Parameters<typeof acp.subscribe>[0]) => acp.subscribe(cb),
    live: () => acp.live(),
    stateOf: (id: string) => {
      const t = acp.turnOf(id)
      return t === undefined ? null : { status: t.status, prompt: t.prompt === null ? null : ('permission' as const) }
    },
    recordOf: (id: string) => acp.record(id) ?? null,
    chatTurns: (id: string, last: number) => acp.chatTurns(id, last),
    setSlackThread: (id: string, t: Parameters<typeof acp.setSlackThread>[1]) => acp.setSlackThread(id, t)
  }
  // Release step 5: the app's scheduler hears where each agent chat session stands (each change, and right after a hello).
  const acpSessionPush = attachAcpSessionPush({
    acp: acpView,
    broadcast: (m, to) => server.broadcast(m, to),
    log: (m) => log.write(m)
  })
  // Plugin Phase 3 (N2, N3): a session waiting on a person, stopped at a limit or moved to another account, recorded in
  // the public event log. On every Host, since every Host holds ACP sessions (S5 Task 9): their signals come from the
  // manager, and their rows from it when the registries do not hold them. The chats and the chains are the rolling's,
  // so without a spawner (no hook tap, no chain to hear) only the ACP sessions and the registries are heard.
  sessionEvents = createHostSessionEvents({
    record: (drafts) => eventLog.recorded(drafts),
    sessionById: async (id) => (await hostSessions.sessionById?.(id)) ?? acp.rows().find((r) => r.id === id) ?? null,
    projectOf: async (session) => {
      await orch.ready()
      return sessionProjectId(orch.state(), session, worktrees.list())
    },
    registry,
    procs,
    chats: rollingWiring?.chats ?? null,
    rolling: rollingWiring?.rolling ?? null,
    acp,
    codex: codexTurns,
    // The agent terminal sessions' turns into waiting, as their manager judges them (S5b Task 5)
    agentTerminals,
    log: (m) => log.write(`session events: ${m}`)
  })
  const projectRoots = createHostProjectRoots({ profileDir, repoPaths: () => worktrees.repoPaths() })

  // The agent app workspace (agent workspace design): answered here whether or not an app is open (W2).
  // `server` is assigned below; `emit` and `hasWatchers` run only inside a script, long after.
  const skillsDir = ((): string | null => {
    const p = hostCliPaths(process.env, existsSync)
    return 'skills' in p ? p.skills : null
  })()
  const workspaces = createWorkspaceManager({
    platform: process.platform,
    env: process.env,
    recordFile: path.join(profileDir, 'orch', 'workspaces.json'),
    shotsDir: previewShotsDir(profileDir),
    enabled: () => readAgentAppEnabled(path.join(profileDir, 'app-settings.json')),
    guide: () => {
      if (!skillsDir) return ''
      try {
        return readFileSync(path.join(skillsDir, 'app-guide.md'), 'utf8')
      } catch {
        return ''
      }
    },
    sessionCwd: async (id) => (await hostSessions.listSessions()).find((s) => s.id === id && s.alive)?.cwd ?? null,
    resolveLaunch: createLaunchResolver({
      runConfigsFile: path.join(profileDir, 'run-configs.json'),
      platform: process.platform,
      baseEnv: () => hostWorkerBaseEnv(process.env),
      projectRoot: projectRoots.resolve
    }),
    startDesk: workspaceDeskStarter({ platform: process.platform, profileDir, hostEnv: process.env, log: (m) => log.write(m) }),
    linuxTools: () => probeLinuxTools(realProbeDeps(process.env)),
    connectCdp: (port, waitMs) => connectCdp(port, waitMs),
    freePort,
    killTree: (pid) => killTree(pid),
    startTimes: (pids) => processStartTimes(pids),
    emit: (event) => server.broadcast({ t: 'workspace', event }, (y) => y.has(HOST_YIELD_WORKSPACE)),
    hasWatchers: () => server.appsYield(HOST_YIELD_WORKSPACE),
    log: (m) => log.write(m)
  })
  // Plan ruling P8: a session's workspace ends with its last live pty or line process. The exited entry
  // is still listed (alive: false) when the exit fires, which is where its note is read.
  const watchSessionEnds = (reg: { list(): Array<{ id: string; alive: boolean; meta: { kind: string; id: string } | null }> }) => (id: string): void => {
    const meta = reg.list().find((e) => e.id === id)?.meta
    if (!meta || (meta.kind !== 'session' && meta.kind !== 'chat')) return
    const timer = setTimeout(() => {
      const live = [...registry.list(), ...procs.list()].some((e) => e.alive && e.meta?.id === meta.id)
      if (!live) workspaces.sessionEnded(meta.id)
    }, SESSION_GONE_MS)
    timer.unref()
  }
  registry.onExit(watchSessionEnds(registry))
  procs.onExit(watchSessionEnds(procs))

  // The MCP HTTP entrance (MCP HTTP design §3): started, watched and stopped here by the `mcpHttp` setting,
  // read at start (below, once the server listens), at each app greeting and on `mcp-http-reload`. Its
  // state goes to the apps as `mcp-http-state`. `server` is assigned below; `push` runs only after a read.
  const mcpHttp = createMcpHttpSupervisor({
    settings: () => readMcpHttp(path.join(profileDir, 'app-settings.json')),
    cli: ((): HostCliPaths | null => {
      const p = hostCliPaths(process.env, existsSync)
      return 'missing' in p ? null : p
    })(),
    profileDir,
    hostAddress: addr.address,
    env: process.env,
    push: (state) => server.broadcast({ t: 'mcp-http-state', state }),
    log: (m) => log.write(m)
  })

  // The paired remote controllers (remote runtime design §3.3): one registry for this Host's life, which Phase 3's
  // Gateway link will authenticate and bind against. Their records live in `remote/clients.json` in the secret store.
  // A file that is unsafe or broken leaves the registry empty and says why in the log; nothing falls back to an
  // unchecked read, and every later write fails the same way (design §4.6).
  const controllers = createControllerRegistry({
    records: controllerRecordsFile(openSecretStore({ dir: path.join(profileDir, 'remote'), profileDir }))
  })
  controllers.load().catch((e: unknown) => log.write(`remote clients: ${e instanceof Error ? e.message : String(e)}`))
  // The paired phones (Mobile M1 design §6), beside them in `remote/phones.json` and by the same rules
  const phones = createPhoneRegistry({
    fingerprint: () => remoteIdentity?.spkiSha256 ?? null,
    records: phoneRecordsFile(openSecretStore({ dir: path.join(profileDir, 'remote'), profileDir }))
  })
  phones.load().catch((e: unknown) => log.write(`phones: ${e instanceof Error ? e.message : String(e)}`))

  // The Remote Gateway (remote runtime design §2.3, §2.4): started, watched and stopped by remote-runtime.json, read
  // once the server listens, at each app greeting and on `runtime-reload`. Each generation's pipes become a link
  // (gatewayLink.ts) to the same registry and orchestration local clients use. Reading the settings also refreshes
  // two things the rest of the Host reads synchronously: who may connect, which also holds the Host up (N3), and the
  // identity the link's hello names.
  const remoteStore = openSecretStore({ dir: path.join(profileDir, 'remote'), profileDir })
  const remoteAccess = createRemoteAccess({ controllers, phones, close: (conns, code) => gateway.link()?.closeConns(conns, code) })
  /** What this Runtime holds back for when it runs short (remote short resources design §5.1), as last read. */
  let runtimeLimits: RuntimeLimits = { ...LIMIT_DEFAULTS }
  remoteOpenNow = remoteAccess.computers
  let remoteIdentity: RuntimeIdentity | null = null
  const gateway = createGatewaySupervisor({
    settings: async () => {
      const s = await readRemoteSettings(profileDir)
      // A Runtime shut down from another computer is closed as one with Remote off is (remote status design §7.10): no
      // Gateway, and Remote does not hold this Host from leaving idle
      const before = { open: remoteAccess.computers(), limits: runtimeLimits }
      remoteAccess.apply(s)
      // The limits as the file now has them (`astera runtime limits` writes it and asks for this read). The loop is
      // woken when they, or whether they apply at all, changed: work that waited for the old ones may start now
      runtimeLimits = limitsOf(s.limits)
      if (holdRulesChanged(before, { open: remoteAccess.computers(), limits: runtimeLimits })) wiring?.driving.kick('the limits changed')
      if (s.enabled || s.phones) remoteIdentity = await loadIdentity(remoteStore).catch(() => null)
      return s
    },
    cli: ((): HostCliPaths | null => {
      const p = hostCliPaths(process.env, existsSync)
      return 'missing' in p ? null : p
    })(),
    profileDir,
    env: process.env,
    push: (state) => server.broadcast({ t: 'gateway-state', state }),
    attach: (child, linkGen, events) =>
      attachGatewayLink({
        linkGen,
        input: child.stdout,
        output: child.stdin,
        controllers,
        phones: { registry: phones, on: remoteAccess.phones, listen: remoteAccess.phonesListen },
        computersOn: remoteAccess.computers,
        orch,
        hello: () => ({
          runtimeId: remoteIdentity?.runtimeId ?? '',
          displayName: remoteIdentity?.displayName ?? os.hostname(),
          asteraVersion: hostVersion,
          hostProtocol: HOST_PROTOCOL,
          gatewayProtocol: 1,
          bootId,
          platform: process.platform,
          pathStyle: process.platform === 'win32' ? 'windows' : 'posix',
          capabilities: ['remote.jobs', 'remote.retry', 'remote.changed-files', 'remote.diff', 'pty.seq', 'pty.checkpoint', 'remote.files', 'remote.files-find', 'remote.files-image', 'remote.files-ops', 'remote.files-watch', 'remote.files-chunk', SERVER_SHELL_CAPABILITY, SERVER_GIT_CAPABILITY, SERVER_LSP_CAPABILITY, SERVER_RUN_CAPABILITY, SERVER_TESTS_CAPABILITY, SERVER_MEDIA_CAPABILITY, SERVER_LINK_CAPABILITY, TASK_MEDIA_CAPABILITY, DIAGNOSTICS_CAPABILITY, REPORT_CAPABILITY, OVERVIEW_CAPABILITY, LIMITS_CAPABILITY, PLACEMENTS_CAPABILITY, ...(ownPackage !== null ? [UPDATE_CAPABILITY] : [])]
        }),
        log: (m) => log.write(m),
        onReady: events.ready,
        onFailed: events.failed,
        onPhones: events.phones,
        onHardCap: events.hardCap,
        // Pty subscriptions (remote runtime design §3.7, Phase 8): read only, from this Host's registry.
        ptys: registry
      }),
    log: (m) => log.write(m)
  })
  // The plugins this profile has installed (plugin runtime design P4, P5): answered to the app and the CLI by the orch,
  // and run by this Host while it runs (P2, P11): its own executable as Node, on the launcher bundled beside it
  // (out/main/plugin-host.js; the Windows runtime copies it beside host.js). A plugin's calls go to the orch as that
  // plugin, which is created just below and asked only once a plugin runs.
  // The plugin audit log (Workspace & Plugin Platform V2 spec E3): what happened to each plugin, kept apart from its own
  // log, which goes with it. The app writes its panels and their bridge to a file of its own beside this one.
  // Each plugin's calls and refusals since this Host started, for the Plugin Inspector (Phase 2 remaining)
  const pluginCalls = createPluginCalls()
  const pluginAudit = createPluginAudit({ file: path.join(pluginsRoot(profileDir), AUDIT_FILE), onError: (m) => log.write(`plugins audit: ${m}`) })
  // What agents asked of each plugin (plugin agent tools design §5): written by the tool commands, read by the panels
  const agentCallLog = createAgentCallLog({ profileDir, now: () => Date.now() })
  const pluginRuntime = createPluginRuntime({
    profileDir,
    exec: process.execPath,
    launcher: path.join(__dirname, 'plugin-host.js'),
    env: process.env,
    host: () => ({
      version: hostVersion,
      pid: process.pid,
      startedAt: server.startedAt,
      features: [HOST_FEATURE_ORCH, HOST_FEATURE_REQUESTS, HOST_FEATURE_REQUEST_RETRY, ...announcedFeatures()]
    }),
    orch: { call: (a) => orch.call(a) },
    log: (m) => log.write(m),
    audit: pluginAudit,
    // A plugin's ctx.panels.post goes to the app, which hands it to that plugin's open panels (PE-B part 1)
    postToPanels: (plugin, panel, message) => server.broadcast({ t: 'plugin-panel-post', plugin, ...(panel !== undefined ? { panel } : {}), message }),
    // A plugin's ctx.statusBar.set goes to the app's status bar (batch C design §1a)
    statusText: (plugin, item, text) => server.broadcast({ t: 'plugin-status-text', plugin, item, text }),
    // Host code's ctx.net, through the broker its panels use (HTTP Client agent tools design §1); bound late, as below
    hostNet: (plugin, op, args) => panelBroker.command({ ...args, op, plugin, from: 'host' }),
    // A new copy's health check is fed by the runtime's word (PE-D part 1). The manager is made below: no plugin starts
    // before it is, since plugins start from it
    onState: (id, state, reason) => plugins.runtimeChanged(id, state, reason),
    // Event plugins are handed the public event log from a cursor of their own (plugin Phase 3 N1)
    events: eventLog,
    // Notification plugins are sent each one worded in the app's language, read when it is made, a Job by its
    // objective once the state is in memory (N10, pluginNotify.ts). A Host with no checks (no spawner) reads no
    // settings: the system's language
    notify: hostNotifier({
      lang: async () =>
        wiring
          ? await wiring.checks.lang().catch(() => wiring.checks.langNow())
          : pickInitialLang(Intl.DateTimeFormat().resolvedOptions().locale),
      orch: { ready: () => orch.ready(), state: () => orch.state() }
    })
  })
  const plugins = createPluginManager({
    profileDir,
    hostVersion,
    runtime: pluginRuntime,
    log: (m) => log.write(m),
    calls: pluginCalls,
    audit: pluginAudit,
    watchCatalog: {},
    // A plugin the catalog turned off has its panels' requests in flight ended, as a disable does (PE-D part 2a)
    onTurnedOff: (id) => panelBroker.cancelAll(id),
    // Provider plugin SDK design §5: the agents the plugins declare, read again after each change of the list
    onListChanged: () => readDeclaredAgents(),
    // §8: an update, a turn off and a removal wait for the sessions and Task work of the plugin's agents, or end the
    // sessions first when a person asks
    agentsInUse: async (pluginId) =>
      agentsInUseOf(pluginId, {
        sessions: [...(acpSessions?.rows() ?? []), ...agentTerminals.list()],
        inFlight: wiring?.checks.externalInFlight() ?? new Set(),
        state: orch.loaded() ? orch.state() : null,
        regs: (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers
      }),
    endAgentSessions: (ids) => endAgentSessions(ids)
  })
  /** Ends agent sessions as a person's close does: a chat with session/close, a terminal killed. One that will not end is
   *  logged and the rest still end. */
  async function endAgentSessions(ids: readonly string[]): Promise<void> {
    await Promise.all(
      ids.map((id) =>
        (acpSessions?.has(id) ? acpSessions.stop(id) : agentTerminals.stop(id)).catch((e: unknown) =>
          log.write(`plugins: the agent session ${id} could not be ended: ${e instanceof Error ? e.message : String(e)}`)
        )
      )
    )
  }
  // The Host's list of declared agents, read now and after each change (createDeclaredReader); the Task work of an agent
  // put to sleep ends by its own driver's poll (externalWork, externalReview: declaredStopOf)
  const declaredReader = createDeclaredReader({
    list: () => plugins.listNow(),
    sessions: () => [...(acpSessions?.rows() ?? []), ...agentTerminals.list()],
    record: (e) => pluginAudit.record(e),
    end: (ids) => endAgentSessions(ids),
    log: (m) => log.write(m)
  })
  function readDeclaredAgents(): void {
    void declaredReader()
  }
  readDeclaredAgents()
  // A plugin panel's network requests, panel secrets, lasting state and messages to its Host code, asked by the app once
  // main has decided which plugin the panel is and that the person just acted (PE-B part 1)
  const panelBroker = createPanelBroker({ profileDir, records: () => plugins.records(), net: createPanelNet(), runtime: pluginRuntime, audit: pluginAudit, calls: pluginCalls, agentCalls: agentCallLog })
  // The shared extensions (Agent Control Plane release 1 design §4.3, §4.6): the registry this Host owns
  const extensions = createHostExtensions({
    profileDir,
    homeDir: os.homedir(),
    readAccounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
    log: (m) => log.write(m),
    gateway: mcpGateway,
    // And the shared Claude Code plugins, installed once in Astera's own plugin folder by `claude plugin …`. The
    // environment is read at each command, after its PATH refresh, as a worker's is at each start
    claudePluginRun: createPluginCliRunner({
      home: extensionPaths(profileDir).claudePluginHome,
      platform: process.platform,
      baseEnv: () => hostWorkerBaseEnv(process.env)
    }),
    // And those plugins brought into each Codex account after every change, in the same way: `codex plugin …` and the
    // hooks Codex loads are asked as a worker's CLI is started. In an account with an Astera-started Codex session alive,
    // only the installs, reinstalls and removals wait until that session ends; turning a plugin on or off does not
    codexPluginRun: createCodexPluginCliRunner({ platform: process.platform, baseEnv: () => hostWorkerBaseEnv(process.env) }),
    codexHooks: createCodexHooksList({ platform: process.platform, baseEnv: () => hostWorkerBaseEnv(process.env) }),
    liveAccountIds: async () =>
      new Set((await hostSessions.listSessions()).filter((s) => s.alive && s.provider === 'codex' && s.accountId !== null).map((s) => s.accountId!))
  })
  // Language servers (Phase 3 Part 3): installed after the person approves each in Settings (the plugins' npm, pinned
  // versions and sha512), run for the app's open files, at most four at once, stopped when idle and when this Host leaves.
  // The settings are read at each start, as the app writes them
  const lspNpm = createNpm({ profileDir, env: process.env, node: process.execPath })
  const lspInstaller = createLspInstaller({ profileDir, npm: lspNpm })
  /** The app connection whose open set the servers serve (final review M6). */
  let lspSyncSocket: number | null = null
  // Server language servers (design §5.2): what a paired computer reads with its waiting call
  const lspStore = createLspProblemStore({ stat: (p) => fsp.stat(p).then((st) => ({ mtimeMs: st.mtimeMs }), () => null), platform: process.platform })
  let lspStates: LspServerStatus[] = []
  const lspRootWatch = createLspRootWatch({
    watch: (root, on, failed) => {
      let h: { close(): void } | null = null
      let closed = false
      const ready = watchTree(root, LSP_WATCH_SKIP, on, failed).then((x) => {
        if (closed) x.close()
        else h = x
      })
      return {
        ready,
        close: () => {
          closed = true
          h?.close()
        }
      }
    },
    exists: (p) => fsp.access(p).then(() => true, () => false),
    saved: (paths, deleted) => lspManager.saved(paths, deleted),
    unwatchedChanged: () => lspStore.servers(withWatchNotes(lspStates, lspRootWatch.unwatched()))
  })
  const lspManager = createLspManager({
    profileDir,
    exec: process.execPath,
    env: process.env,
    installer: lspInstaller,
    settings: () => readLanguageServers(path.join(profileDir, 'app-settings.json')),
    emit: (files) => {
      server.broadcast({ t: 'lsp-diagnostics', files })
      lspStore.files(files)
    },
    state: (servers) => {
      server.broadcast({ t: 'lsp-state', servers })
      lspStates = servers
      lspStore.servers(withWatchNotes(servers, lspRootWatch.unwatched()))
      lspRoots.follow()
    },
    log: (m) => log.write(m)
  })
  const lspRoots = createRootFollower({
    watch: lspRootWatch,
    theirs: () => lspOpenSets.controllerRoots(),
    status: () => lspManager.status(),
    restartRoot: (root) => lspManager.restartRoot(root)
  })
  // More files changed at once than the system can tell of (remote verification design F3)
  watchTurn.onLost(() => {
    void lspRoots.lost().then((roots) => {
      if (roots.length === 0) return
      log.write(`files changed faster than they could be followed: the language servers of ${roots.length} project(s) were started again`)
    })
  })
  // Server language servers (design §5.1): the app's open files and each paired computer's, joined for the manager; a
  // computer's root gets this machine's own Python (design §5.3), found by looking, never by running anything
  const lspFileThere = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false)
  const lspInterpreterLookup = createInterpreterLookup({
    exists: lspFileThere,
    listOutside: () => pathInterpreters({ env: process.env, exists: lspFileThere, platform: process.platform }),
    platform: process.platform
  })
  // Server runs (server runs design §5.2): a paired computer's ▶ on a server project, run here from the configurations in
  // this profile's run-configs.json, with the login shell's PATH first
  // Their test results (design §5.9): kept as a run of a configuration naming a report ends, apart from the results this
  // machine's own app keeps; a watching computer hears of one through the runs' watch
  const serverTests = createServerTests({ dir: path.join(profileDir, 'server-test-results'), configsFile: path.join(profileDir, 'run-configs.json') })
  const serverRuns = createServerRuns({
    registry,
    platform: process.platform,
    endTree: endRunTree,
    env: process.env,
    configsFile: path.join(profileDir, 'run-configs.json'),
    loginPath,
    log: (m) => log.write(`server runs: ${m}`),
    t: (key, params) => t(wiring ? wiring.checks.langNow() : 'en', key as MessageKey, params),
    onExited: (s, cwd) => {
      void serverTests.recordExit(s, cwd).then(
        (kept) => {
          if (kept) serverRuns.changed(s.projectPath)
        },
        (e: unknown) => log.write(`server runs: test result of run ${s.runId} not kept: ${e instanceof Error ? e.message : String(e)}`)
      )
      // What the run made (remote render and outputs design §7.4): never rejects, and tells the run's row itself
      void runOutputs.recordExit(s, cwd)
    }
  })
  // A media file's facts (design §7.6): the remote's own ffprobe, found on the PATH the person's login shell builds.
  // Astera installs none; without one the rows keep their sizes and the window reads what its player reports
  const mediaProbe = createMediaProbe({
    find: () => findFfprobe({ loginPath, env: process.env, platform: process.platform }),
    log: (m) => log.write(`media: ${m}`)
  })
  // A finished run's videos and images (design §7.4), each kept only if the project's read rules give it
  const runOutputs = createRunOutputs({
    ...projectReadRules(),
    probe: mediaProbe,
    set: (runId, o) => serverRuns.setOutputs(runId, o),
    held: (runId) => serverRuns.rootOf(runId) !== null,
    log: (m) => log.write(`server runs: ${m}`)
  })
  const lspOpenSets = createLspOpenSets({
    sync: (open, interpreters) => lspManager.sync(open, interpreters),
    interpreterFor: async (root) => lspInterpreterLookup(root, await readLanguageServers(path.join(profileDir, 'app-settings.json')).catch(() => languageServersOf({ python: { enabled: false } }))),
    platform: process.platform
  })
  // Agent Profiles (design §4): the store this Host owns. A profile cannot be deleted while a live session holds it
  // (the session's note carries `agentProfileId`) or unfinished orchestration work does (a Job, a Task, an open
  // Dispatch). `orch` is made below; the guard reads it only when a delete is asked.
  // 설정하기 (sandbox design §6): Codex's Windows sandbox setup for one account, run here, where the sessions start, for
  // the sandboxed sessions only (Task P: the default Codex writes is taken back out, or the person's own value it wrote
  // over is put back, and the log says so)
  const sandboxSetup = hostSandboxSetup({
    platform: process.platform,
    homeDir: os.homedir(),
    baseEnv: () => hostWorkerBaseEnv(process.env),
    descriptors: makeDescriptors(process.platform),
    log: (m) => log.write(m)
  })
  // And the readiness Settings › Agent profiles shows beside it, asked as the Host's own sandboxed starts ask it
  const sandboxReadiness = hostSandboxReadiness({
    platform: process.platform,
    homeDir: os.homedir(),
    baseEnv: () => hostWorkerBaseEnv(process.env),
    descriptors: makeDescriptors(process.platform),
    log: (m) => log.write(m)
  })
  // And whether each account's config.toml still makes the elevated sandbox its default, with Remove beside it (Task P)
  const sandboxDefault = hostSandboxDefault({
    platform: process.platform,
    homeDir: os.homedir(),
    baseEnv: () => hostWorkerBaseEnv(process.env),
    descriptors: makeDescriptors(process.platform)
  })
  const agentProfiles = createHostAgentProfiles({
    profileDir,
    readAccounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
    inUse: agentProfileInUse({ sessions: () => [...registry.list(), ...procs.list()], orch: () => orch }),
    log: (m) => log.write(m),
    ...(sandboxSetup ? { sandboxSetup } : {}),
    ...(sandboxReadiness ? { sandboxReadiness } : {}),
    ...(sandboxDefault ? { sandboxDefault } : {}),
    // On Windows, the Codex account a sandboxed Claude profile's shell borrows, picked as the Host's Claude starts pick it
    ...(process.platform === 'win32'
      ? {
          claudeShellAccount: async (accounts: Account[]) => {
            const descriptors = makeDescriptors(process.platform)
            return (await shellCodexOf({ accounts, loggedIn: (a) => isLoggedIn(a, descriptors), envOf: () => ({}) }))?.account.id ?? null
          }
        }
      : {})
  })
  // Model profiles: model-profiles.json, which this Host alone writes. An Ollama is reached only when the app asks
  const modelProfiles = createHostModelProfiles({
    profileDir,
    ollama: ollamaDeps,
    log: (m) => log.write(m)
  })
  /** `agent-profiles-touch` as the app would send it, not awaited by the spawn that asks: the command logs its own
   *  failures and answers success, so a stamp never fails or delays a spawn. */
  const touchAgentProfile = (id: string): void => {
    void agentProfiles.command({ cmd: 'agent-profiles-touch', args: { id }, role: 'app', marks: { effects: 0 } }).catch((e) => log.write(`agent profile ${id}: its use could not be stamped: ${String(e)}`))
  }
  // Observe mode's rules and mode (observe mode design §7, ruling M1): audit-policy.json, which this Host alone writes. A
  // change tells the recorder, which reads the mode again at its next call
  const policies = createHostPolicies({ profileDir, onChange: (cmd) => auditRecorder.invalidate({ modeUnchanged: cmd !== 'policies-set-mode' }) })
  // And the records read back with the decisions those rules give them now (design §8)
  const audit = createHostAudit({ profileDir })
  // The Credentials list and its uses (credentials design §7); the session managers read the file at each spawn. The
  // projects an entry can be narrowed to are the registered ones, read after the state's load (`orch` is made below)
  const credentials = createHostCredentials({
    profileDir,
    // The app's own GitHub writes (its worktree panel's Create PR) are kept with the uses this Host records itself
    record: (u) => useRecorder.record(u),
    registrations: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers,
    projects: async () => {
      await orch.ready()
      return orch.state().projects
    }
  })
  // The findings (lifecycle design §6, §7, §8): computed on request from what this Host holds, kept a minute, and the
  // ignore list. The history stamp is written at this start (plan ruling 2), so the usage findings count from the first
  // run of this release, not from the first time someone asks. The orchestration state is loaded as every command loads
  // it; the Claude version is the spawner's probe, warmed first so nothing waits on a synchronous ask (one cache and one
  // `claude --version` for both; a Host with no spawner asks the process's one, which is the same per platform)
  void readFindingsSince(profileDir, Date.now(), { log: (m) => log.write(m) })
  const claudeVersions = spawner?.claudeVersions ?? cliVersionProbe(process.platform)
  const runtimesDir = path.join(profileDir, 'runtimes')
  let runtimeStore: SecretStore | undefined
  const findings = createHostFindings({
    profileDir,
    homeDir: os.homedir(),
    orchState: async () => {
      await orch.ready()
      return orch.state()
    },
    spent: () => tokenStore.spent(),
    appBypass: async () => (await readAgentPermissionMode(path.join(profileDir, 'app-settings.json'))) === 'yolo',
    readAccounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
    // None without opening the store while no Runtime was ever paired, and one store for every compute after, which keeps
    // its ACL checks (final fix list M-6)
    openRuntimes: () => listPairedRuntimes(runtimesDir, () => (runtimeStore ??= openSecretStore({ dir: runtimesDir, profileDir }))),
    claudeVersion: async () => {
      await claudeVersions.warm('claude')
      // What the warm learnt, never a synchronous ask: a CLI that is not there, or whose version could not be read, is unknown
      return claudeVersions.cached('claude') ?? null
    },
    asteraVersion: hostVersion,
    // Whoever writes runtimes.json (the app, the CLI, MCP), the next request computes afresh (remote governance §9.2)
    runtimesStamp: () => registryStamp(runtimesDir),
    log: (m) => log.write(m)
  })
  // The Runtime report (remote governance design §5.1, §5.2, §13): composed from the probes above without starting a
  // session. The spawner's Enforce blocker and its version probe, which serves both CLIs; the srt dependency check a
  // sandboxed Claude check's start makes, off Windows where the runner was built (ruling C5); and on Windows the Codex
  // readiness Settings asks, which runs `codex doctor` for each Codex account every time it is asked. Both start a
  // process, so the report keeps srt's answer and a ready home's ten minutes, one question shared while it is asked, and
  // drops the readiness ones when a setup forgets readiness (rulings R9-1, R9-4, R9-5)
  const checkRunnerPath = path.join(__dirname, 'sandbox-check.js')
  const checkRunner = existsSync(checkRunnerPath)
  const reportProbes = cachedReportProbes({
    ...(process.platform !== 'win32' && checkRunner
      ? { checkRunnerMissing: () => srtCheckRunner({ execPath: process.execPath, runnerPath: checkRunnerPath }).missing() }
      : {}),
    ...(sandboxReadiness ? { codexReadiness: sandboxReadiness } : {})
  })
  const controlPlaneReport = (): ReturnType<typeof buildControlPlaneReport> =>
    buildControlPlaneReport({
      profileDir,
      platform: process.platform,
      asteraVersion: hostVersion,
      readAccounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
      appBypass: async () => (await readAgentPermissionMode(path.join(profileDir, 'app-settings.json'))) === 'yolo',
      gatewayStates: () => mcpGateway.states(),
      enforce: spawner?.enforce,
      cliVersions: claudeVersions,
      claudeUsernsRestricted: () => spawner?.sandboxWarn?.claudeUsernsRestricted() ?? false,
      checkRunner,
      ...reportProbes,
      findings: () => findings.current(),
      log: (m) => log.write(m)
    })
  // The one input path into agent sessions for the scheduler and Slack (release step 5): typed only when the agent is
  // free. An agent terminal's pty is the live `kind: 'agent'` one of that id, never a shell tab's or a session's.
  const agentInput = createAgentInput({
    agentTurn: (id, since) => agentTerminals.turnOf(id, since),
    agentPty: (id) => {
      const pty = registry.sessionPty(id)
      return pty !== null && registry.metaOf(pty)?.kind === 'agent' ? pty : null
    },
    write: (pty, data, by) => registry.write(pty, data, by),
    lastOutput: (pty) => registry.lastOutput(pty),
    acp: () => acpSessions
  })
  // **An Antigravity terminal waits out its spent quota and goes on** (release step 9), when its person chose it: Claude's own
  // roll state through the rolling's fan-out (the banner, Slack and the desktop notice), and at the retry time the continue
  // text through the one input path above, as the limit. A Host with no rolling tells the apps alone. Its waits an earlier
  // Host left are armed again once the server exists (`boot` below). `server` is assigned below; nothing is told before a
  // session exists, which takes a command, or before that boot.
  const agentLimitResume = createAgentLimitResume({
    terminals: agentTerminals,
    deliver: (id, text) => agentInput.deliver(id, text, 'limit'),
    storedBuckets: async (agentId) => (await readAgentUsage(profileDir))[agentId]?.buckets ?? null,
    publish: (e) => (rollingWiring ? rollingWiring.publishRollState(e) : server.broadcast({ t: 'roll-state', event: e })),
    defaultText: () => t(wiring ? wiring.checks.langNow() : 'en', 'rolling.continuePrompt'),
    now: () => Date.now(),
    log: (m) => log.write(m)
  })
  // **A Runtime's overview** (remote status design §7): the machine's figures, what runs here and the checks, read only
  // when someone asks. One sampler for the Host's life, so every window that asks within two seconds shares a reading.
  // `orch` is read inside the closures, which run long after it is built below.
  const sessionStarters = createSessionStarters()
  const overviewSampler = createLiveSampler({
    platform: process.platform,
    profileDir,
    projectRoots: () => orch.state().projects.map((p) => p.path),
    // The disk Job worktrees are made on is the one a Job fills (remote short resources design §5.2). A Host with no
    // spawner makes none.
    worktreeRoot: () => (spawner ? worktrees.root() : null)
  })
  // Only while other computers may connect (design §3): the figures are the sampler's own, shared with every status
  // asked within two seconds, and nothing is measured on a timer
  const hostAdmission = (admission = createHostAdmission({
    remote: async () => ({ open: remoteAccess.computers(), limits: runtimeLimits }),
    disk: () => overviewSampler.disk(),
    memory: () => overviewSampler.memory(),
    state: () => orch.state()
  }))
  // **Changing to the version installed over this one** (remote update design): a Host from the Host package only, which is
  // replaced under a running one. Where it was launched from says what is installed now.
  const launchedAs = process.env[HOST_LAUNCH_ENV.launchedAs] ?? null
  /** Who started this process: a `serve` that was killed is no longer its parent. */
  const startedBy = process.ppid
  const installedVersion = (): string | null => installedAt({ launchedAs, ownRoot, realpath: realOrNull, readFile: readOrNull })?.version ?? null
  if (ownPackage !== null)
    updater = createHostUpdater({
      running: hostVersion,
      installed: async () => installedVersion(),
      working: workingReader({
        state: () => orch.state(),
        sessions: () => hostSessions.listSessions(),
        conversations: () => acpSessions?.rows() ?? [],
        sessionTurn: (id) => hostSessions.sessionTurn(id),
        chatTurn: (id) => {
          const conversation = acpSessions?.turnOf(id)
          if (conversation !== undefined) return { status: conversation.status, open: conversation.prompt !== null }
          const chat = rollingWiring?.chats?.turnOf(id) ?? null
          return chat === null ? null : { status: chat.status, open: rollingWiring?.chats?.hasOpenRequest(id) ?? false }
        },
        heldTasks: () => hostAdmission.heldTasks(),
        checking: (id) => wiring?.checks.checking(id) ?? false,
        lastOutputAt: (id) => registry.lastOutput(id),
        runs: () => serverRuns?.live() ?? [],
        shells: () => serverShells?.all() ?? [],
        now: () => Date.now()
      }),
      hasApp: () => server.hasApp(),
      hold: (version) => hostAdmission.setUpdate(version),
      wake: () => wiring?.driving.kick('the change of version was called off'),
      settle: (ms) => orch.settle(ms),
      handOver: () => {
        const own = hostCliPaths(process.env, existsSync)
        return handOver({ served: process.env[HOST_LAUNCH_ENV.served] === '1', orphaned: process.ppid !== startedBy, launchedAs, cli: 'missing' in own ? null : own, profileDir, pid: process.pid, env: process.env, spawn: childProcess.spawn, log: (m) => log.write(m) })
      },
      leave: () => leave('changing to the installed version', HOST_EXIT.updated),
      log: (m) => log.write(m),
      now: () => Date.now(),
      after: (ms, fn) => {
        const t = setTimeout(fn, ms)
        return () => clearTimeout(t)
      }
    })
  const ffprobeFound = async (): Promise<boolean> => (await findFfprobe({ loginPath, env: process.env, platform: process.platform })) !== null
  const overviewInputs = overviewRowInputs({
    state: () => orch.state(),
    sessions: () => hostSessions.listSessions(),
    acp: acpSessions,
    ptys: registry,
    procs,
    starters: sessionStarters,
    hostStartedAt: () => server.startedAt,
    chats: rollingWiring?.chats ?? null,
    serverRuns,
    serverShells,
    lsp: lspManager
  })
  /** What the checks are judged by, for the window (`hostChecks`) and with their sentences for the diagnostic file. */
  const checkDeps: Parameters<typeof hostStatusChecks>[0] = {
    probe: () => probeLocal({ ...probeDepsFor({ platform: process.platform, env: process.env, profileDir, version: hostVersion }), installedVersion }),
    runningVersion: hostVersion,
    disk: () => overviewSampler.disk(),
    ffprobe: ffprobeFound,
    // On a computer used as a remote the disk and the memory are judged by the gate's own limits (design §5.10)
    remote: async () => {
      const limits = await hostAdmission.limits()
      return limits ? { limits } : null
    },
    memory: () => overviewSampler.memory(),
    // The worktrees it gave up removing, after one more try at each (bounded, design §5.10)
    leftover: async () => {
      await wiring?.driving.retryLeftover()
      return wiring?.driving.leftover() ?? []
    },
    gateway: () => gateway.status()
  }
  /** The environment a worker of this Host gets: what the tools and the addresses are looked for with. */
  const workerEnv = (): NodeJS.ProcessEnv => withLoginPath(hostWorkerBaseEnv(process.env), loginPath.current())
  const signInAccounts = async (): Promise<Array<{ id: string; label: string; provider: 'claude' | 'codex'; configDir: string }>> =>
    (await readAccountEntries(path.join(profileDir, 'accounts.json'), readFileRetrying)).map((a) => ({ id: a.id, label: a.label, provider: providerOf(a), configDir: a.configDir }))
  const toolVersions = toolVersionsHere({ platform: process.platform, env: workerEnv, accounts: signInAccounts, cli: claudeVersions })
  const runningCounts = async (): Promise<ReturnType<typeof overviewRows>['counts']> => overviewRows({ ...(await overviewInputs()), caller: { clientId: null, permission: 'full-control' } }).counts
  // The logs, the diagnostic file and the internet check (remote logs and diagnosis design §5.3, §5.5, §5.9)
  const diagnostics = createDiagnosticsService({
    profileDir,
    now: () => new Date(),
    env: workerEnv,
    accounts: signInAccounts,
    roots: async () => orch.state().projects.map((p) => p.path),
    names: () => scrubNamesHere({ home: os.homedir(), user: loginName(), hostname: os.hostname(), displayName: remoteIdentity?.displayName ?? null, platform: process.platform }),
    facts: async (network) => {
      const { install } = await probeLocal(probeDepsFor({ platform: process.platform, env: process.env, profileDir, version: hostVersion }))
      return gatherFacts(
        {
          profileDir,
          madeBy: { by: 'host' },
          astera: async () => ({ running: hostVersion, installed: installedVersion() ?? install.version, kind: install.kind }),
          startedAt: server.startedAt,
          memory: () => overviewSampler.memory(),
          disk: () => overviewSampler.disk(),
          checks: hostStatusChecks(checkDeps),
          tools: toolVersions,
          paired: async () => controllers.list().length,
          limits: async () => runtimeLimits,
          counts: runningCounts
        },
        network
      )
    }
  })
  const overview = createOverview({
    now: () => Date.now(),
    hostStartedAt: () => server.startedAt,
    platform: process.platform,
    sampler: overviewSampler,
    rowInputs: overviewInputs,
    jobContinuity: async () => (await readContinuitySettings(path.join(profileDir, 'app-settings.json'))).enabled,
    hasApp: () => server.hasApp(),
    ownRss: () => process.memoryUsage().rss,
    checks: hostChecks(checkDeps),
    tools: toolVersions,
    logBytes: () => diagnostics.logBytes(),
    // The limits and what waits (remote short resources design §5.3): the gate's own answer, so the overview and the
    // Jobs view agree
    limits: () => hostAdmission.limits(),
    waiting: async () => {
      const now = await hostAdmission.now()
      return { n: now.n, hold: now.hold }
    },
    ...(updater ? { update: () => updater!.view() } : {})
  })
  const accountModels = createAccountModels({
    accounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
    list: async (account) => {
      const { cliFile } = descriptorOf(makeDescriptors(process.platform), account)
      const said = await (providerOf(account) === 'codex' ? listCodexModels : listClaudeModels)(cliFile, account.configDir, 'en', workerEnv())
      if (said.error !== undefined) log.write(`the model list of ${account.id} was not read: ${said.error}`)
      return said
    }
  })
  const orch = createHostOrch({
    profileDir,
    overview,
    accountModels,
    accountsUsage: createAccountsUsage({
      accounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
      claude: new RateLimitFetcher(),
      codex: new CodexUsageFetcher(),
      file: path.join(profileDir, 'account-usage.json')
    }),
    // Stop-all (design §7.9): the runs through this Host's own `runs-stop`, over a worker's hold; the sessions through its
    // own `sessions-stop`; the server runs and terminals through their services
    stopAll: () =>
      stopAll(
        stopAllOver({
          state: () => orch.state(),
          hostStop: (id) => orch.handle('runs-stop', { id, force: true }),
          sessions: async () => [...(await hostSessions.listSessions()), ...(acpSessions?.rows() ?? [])],
          chatHeldByHost: (id) => rollingWiring?.chats?.has(id) ?? false,
          stopSession: async (id) => (await remoteSessions?.change('sessions-stop', { id }, () => {})) ?? { status: 501 },
          serverRuns,
          serverShells,
          sleep: (ms) => new Promise((r) => setTimeout(r, ms))
        })
      ),
    // The disk and media checks of `astera runtime status` (design §7.4): the registered projects live in this Host's
    // state, and it is this Host's PATH ffprobe is run from. The disk alone: no CPU reading is taken for a status
    statusFacts: async () => ({ disk: await overviewSampler.disk(), ffprobe: await ffprobeFound(), memory: await overviewSampler.memory() }),
    // What this Runtime holds back and its limits (remote short resources design §5.3, §5.5), for `jobs-view` and
    // `runtime-status`
    holdNow: () => hostAdmission.now(),
    placements: { runtimeId: () => remoteIdentity?.runtimeId },
    computers: createRemoteComputers({
      links: remoteLinks,
      keptByApp: () => server !== undefined && server.appsKeep(HOST_YIELD_DISPATCH),
      log: (m) => log.write(m)
    }),
    runtimeLimits: () => hostAdmission.limits(),
    // A change of the limits from a paired computer (design §5.5): the file, then in force at once, without waiting
    // for the supervisor's next read, then the loop is woken, since work that waited for the old limits may start now
    setLimits: async (patch) => {
      const limits = await writeLimits(profileDir, patch)
      runtimeLimits = limits
      wiring?.driving.kick('the limits changed')
      return limits
    },
    ...(updater ? { updater, updateNow: () => updater!.view() } : {}),
    ...(wiring ? { leftover: { retry: () => wiring.driving.retryLeftover(), list: () => wiring.driving.leftover() } } : {}),
    // What runs here, counted from the registries with no reading of the machine (design §7.9): `astera runtime
    // shutdown` asks this of a Runtime that may be misbehaving
    running: runningCounts,
    diagnostics,
    noteSessionStarter: (id, by) => sessionStarters.note(id, by),
    runReports: { finished: (id) => runReportPoster?.finished(id) },
    useRecorder,
    version: hostVersion,
    controllers,
    plugins,
    pluginAudit,
    panelBroker,
    pluginCalls,
    extensions,
    lsp: {
      installer: lspInstaller,
      // A paired computer reads the states with the note of a root the Host could not watch
      manager: { ...lspManager, status: () => withWatchNotes(lspManager.status(), lspRootWatch.unwatched()) },
      // Server language servers (design §5.2): a paired computer's open set and the problems it waits for
      server: {
        openSets: lspOpenSets,
        store: lspStore,
        interpreterFor: async (root) => lspInterpreterLookup(root, await readLanguageServers(path.join(profileDir, 'app-settings.json')).catch(() => languageServersOf({ python: { enabled: false } }))),
        venvFound: (root) => venvInterpreterFor(root, lspFileThere, process.platform)
      }
    },
    // Server runs (server runs design §5.3): a paired computer's run configurations and runs
    serverRuns: { runs: serverRuns, tests: serverTests, loginPath, probe: mediaProbe },
    agentProfiles,
    modelProfiles,
    // The same store and check the agent managers start a session on a profile with, for `sessions create`
    modelProfilePort,
    policies,
    credentials,
    audit,
    findings,
    controlPlaneReport,
    // The job-source plugins a person makes Jobs from (plugin Phase 4 J10), asked through the runtime
    jobSources: hostJobSources({ manager: plugins, runtime: pluginRuntime }),
    // The plugins that offer agent tools (plugin agent tools design §2), through the same runtime; the app is told while
    // a change waits for the person
    pluginTools: hostPluginTools({
      manager: plugins,
      runtime: pluginRuntime,
      appConnected: () => server.hasApp(),
      mcpAccess: () => readMcpAccess(path.join(profileDir, 'app-settings.json')),
      attention: (on, m) =>
        server.broadcast(on ? { t: 'plugin-attention', plugin: m.plugin, displayName: m.displayName, panel: m.panel, callId: m.callId, project: m.project } : { t: 'plugin-attention-end', plugin: m.plugin, callId: m.callId }),
      log: agentCallLog,
      audit: pluginAudit,
      pending: createPendingCalls()
    }),
    // The completion check plugins a Task's checks ask (plugin Phase 5 C8), through the same runtime
    completionChecks: hostCompletionChecks({ manager: plugins, runtime: pluginRuntime }),
    // What the sessions spent, for `runs get` and `tasks-get` (observe mode design §10)
    spentTokens: () => tokenStore.spent(),
    // The agents Astera knows (universal agents Task 6): the catalog and this profile's registrations. A version check
    // and a probe start from the environment a review's agent gets, the Credentials list's hiding applied in the probe's
    // folder when the spawner can; the probe's agent is this process's own child, as a review's is.
    agents: createHostAgents({
      registrations: async () => (await readReviewerSettings(path.join(profileDir, 'app-settings.json'))).reviewers,
      platform: process.platform,
      env: (cwd) => {
        const base = hostWorkerBaseEnv(process.env)
        return cwd !== undefined && spawner?.checkEnv ? spawner.checkEnv(base, cwd).env : base
      },
      spawn: nodeProcFactory,
      clientVersion: hostVersion,
      checks: createAgentChecksStore(profilePaths(profileDir).agentChecks),
      launch,
      trusted: (all) => trust.trusted(all),
      search: () => readAgentSearch(profilePaths(profileDir).agentSearch),
      stored: (regs) => agentSecrets(agentStore).stored(regs)
    }),
    // The ACP agent sessions and their permission cards (S5 Task 9): `sessions create --agent`, and the sessions and chats
    // commands of an `acp_` id
    acpSessions: acp,
    // The same manager opens a chat coordinator and closes it; only a Host with a spawner starts one, and only while the MCP access
    // setting (read per call) is "control"
    acpSessionManager: acp,
    chatCoordinators: spawner !== null,
    chatToolsAvailable: () => chatTools?.available?.() ?? false,
    onChatCoordinator: (id) => chatWatch?.arm(id),
    mcpAccess: () => readMcpAccess(path.join(profileDir, 'app-settings.json')),
    // The agent terminal sessions (S5b Task 7): `sessions create --agent --kind terminal`, and `sessions list --acp`. Their
    // read, send and turn go through `sessions`, which joins their rows
    agentTerminals,
    serverShells,
    // Server language servers (design §5.1): the Host's own writes reach its language servers at once; `all` reads every
    // open file under the root again (a folder or a pull changed files nobody named)
    lspChanged: (c) => {
      const again = c.all ? lspOpenSets.all().filter((f) => isPathWithin(c.root, f.path)).map((f) => f.path) : []
      lspManager.saved([...new Set([...c.paths, ...again])], c.deleted)
    },
    agentInput,
    now: () => new Date().toISOString(),
    // The handshake's own string, not a second one taken here: `requests show` answers with it so a
    // caller can tell "this Host never saw my request" from "it never arrived" (request receipts
    // design §6), and the value the caller compares it against is the one its `hello` gave it.
    hostStartedAt: () => server.startedAt,
    // The same count `liveCounts` gives — this Host's own sessions, which `status` must be able to
    // answer with no app attached.
    runningSessions: () => heldSessions({ registry, procs, acp: acpSessions }),
    // What the restart cleanup inside `store.load` is judged against — the evidence the app used to
    // have to ask this Host for and could be told nothing about (design §6). A worker session is a
    // pty, so only `registry` is read: a line process is a chat session, and no `Dispatch.sessionId`
    // ever names one. `meta.id` is the app's own id for the session, which is what a Dispatch holds.
    aliveSessionIds: () => new Set([...registry.aliveSessionIds(), ...chatSlotHolders(acpSessions)]),
    act: (name, args) => server.act(name, args),
    hasApp: () => server.hasApp(),
    // Every commit goes to the clients, so the app can swap its mirror (design §5). Greeted sockets
    // only, which `broadcast` already guarantees.
    onState: (state, version) => {
      server.broadcast({ t: 'orch-state', state, version })
      runGit?.onState(state)
      findingAnchors?.onState(state)
      githubWatch?.onState(state)
      lifecycleCi?.onState(state)
    },
    // The command layer's own `deps.log?.()` calls end up here too (hostOrchDeps) — a limit probe
    // that could not run, an action that could not be forwarded. Otherwise the Host degrades in
    // silence, and a person looking for why nothing happened has nothing to read.
    log: (m) => log.write(m),
    // `astera sessions` — answered from the same two registries, by the app's id for each session,
    // plus the hook event files the sessions' own hooks append under this profile (read only), and
    // the profile's accounts.json for where a Claude chat session's transcript lives (read only).
    sessions: hostSessions,
    // A Runtime's sessions as a controller reads and drives them (remote runtime Phase 9a): facts from the hooks, the
    // statusline, the rollouts and the chats; input and stop through the registries; a resize that yields to an app
    // holding the pty.
    remoteSessions: (remoteSessions = createRemoteSessions({
      ptys: registry,
      procs,
      sessions: hostSessions,
      // Who holds a pty, from the exits tracker; a Host that keeps none cannot tell, and then a controller's resize is
      // not applied (review M1): the person at this machine may be looking at it.
      holdersOf: (ptyId) => (exits ? exits.holdersOf(ptyId) : null),
      // A chat the app writes is answered through it (review I2).
      hasApp: () => server.hasApp(),
      askApp: (act, args) => server.act(act, args),
      statusLinePayload: (sid) => (spawner ? spawner.statusLinePayload(sid) : Promise.resolve(null)),
      accounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
      chats: rollingWiring?.chats ?? null,
      // An ACP agent session's facts, conversation, cancel, option, stop and card (S5 Task 9)
      acp,
      // An agent terminal session's usage and model in its facts (S5b Task 5), and its stop and resume (Task 6); its status
      // comes through `sessions`
      agentTerminals,
      log: (m) => log.write(m)
    })),
    // Whether a caller's session runs in the sandbox, from its pty's or chat proc's note: what it starts then starts in
    // the sandbox too (final fix pass, C3)
    sessionSandboxed: (sessionId) => sessionSandboxedIn({ ptys: registry, procs }, sessionId),
    // Which sessions wait on their own screen for a person, for a Run's `blocked` (headless runtime design §4)
    blockedSessions: () => blockedSessions.snapshot(),
    // Whether the session is one this Host holds at all, for `caller-sandboxed` (remote governance design §7.4)
    sessionHeld: (sessionId) => sessionHeldIn({ ptys: registry, procs }, sessionId),
    // `sessions create` (CLI spec §14): the spawner's path for a terminal session, the chat manager's for
    // a chat one (sessionCreate.ts). Without a spawner both refuse with 6.
    createSession: createHostSessionStarter({
      spawner,
      requireCli,
      pickModel: accountModels.pick,
      chats: rollingWiring?.chats ?? null,
      rolling: rollingWiring?.rolling ?? null,
      readAccounts: () => readAccountEntries(path.join(profileDir, 'accounts.json')),
      refreshCapabilities: (account, agentProfileId) => spawner?.capabilities?.refresh(account, agentProfileId) ?? Promise.resolve(),
      bypass: async () => (await readAgentPermissionMode(path.join(profileDir, 'app-settings.json'))) === 'yolo',
      profileDir,
      touchAgentProfile: (id) => touchAgentProfile(id),
      probeCwd: defaultCwdProbe,
      announceProc: (procId) => announceChatProc(server, procId, (m) => log.write(m)),
      list: () => hostSessions.listSessions(),
      ptyOf: (id) => registry.sessionPty(id),
      log: (m) => log.write(m)
    }),
    // The `github-*` commands (MCP P2-B): the user's gh on this Host's PATH, and a Run's branch from this
    // Host's worktree registry. With no spawner the registry is never loaded, so `worktreeOf` is left
    // out and a Run-scoped command says so; the project-scoped ones still answer.
    github: {
      run: defaultGhRunner,
      ...(spawner ? { worktreeOf: (p: string) => worktrees.infoOf(p) } : {}),
      // github-pr-create: the app's own create PR path (push, then gh pr create), over the Run's worktree.
      createPr: (req, deps) => createPullRequest(req, deps),
      readCommits: (wt, base) => readCommits(wt, base),
      isClean: (wt) => isCleanWorktree(wt),
      // The lifecycle's preflight (design §7.2): this folder's origin, which the lifecycle pushes to alone (L24).
      originOf,
      // G3b2: "continue" on a GitHub external-head question, over this Host's own merge path into the Run root
      ...(spawner ? { fastForward: (cwd: string, branch: string) => worktrees.fastForwardRoot(cwd, branch) } : {}),
      // G7a: Settings › GitHub's defaults, read from the app's settings in this profile when a lifecycle Job is made
      lifecycleDefaults: () => readGitHubLifecycleDefaults(path.join(profileDir, 'app-settings.json'))
    },
    // How It Works records (MCP P2-C): the app's understanding.json in this profile, read on every
    // call and never written, so a record the app wrote is there while the app is closed.
    readUnderstanding: () => readUnderstandingFile(path.join(profileDir, 'understanding.json')),
    // A Run's changed files and diffs (remote runtime design Phase 10), from this machine's git, and whether a range is a
    // fast-forward (Phase 3 Part 4: one that is not is attributed to no one).
    changes: {
      read: (repo, base, head) => readChanges(repo, base, head),
      diff: (repo, base, head, f) => readFileDiff(repo, base, head, f),
      isAncestor: (repo, base, head) => isAncestorOf(repo, base, head),
      state: folderState
    },
    // The files this profile's observe audit saw a Task write (Phase 3 Part 4): "confirmed by observe audit".
    auditWrites: (a) => auditWriteTargets(profileDir, a),
    local: spawner,
    // Host journal (J1, J3, J4): the commits, the load's cleanup, journal-append and journal-reload.
    journal: hostJournal,
    // The public event log (SDK 1d): every commit's events, and `events-poll`.
    events: eventLog,
    // How It Works (E1 §3): every Run a commit finishes, recorded here while this Host is the writer.
    understanding: hostUnderstanding,
    // Session work units (E2 §5): built below, after this orch, since their in-Run test reads its state;
    // asked per call. Null without a spawner, and then the session-task commands only forward.
    workUnits: () => hostWorkUnits,
    // The spec sweep goes with the spawner (§2.7): a Host that spawns writes specs and announces
    // `spawn`, and the app then leaves the sweep to this load. One that does not leaves it to the app.
    specsDir: spawner ? path.join(profileDir, 'orch', 'specs') : undefined,
    // The four `worktree-*` orch-calls (R1, R5): only with a spawner, so a Host too old — or too
    // unconfigured — to own worktrees.json answers them 501 rather than ever reaching `worktrees`.
    worktrees: spawner ? worktrees : undefined,
    // The driver's hooks (drive, onCommit, mayDrain, onLoaded, driverStatus, validationStop): absent with
    // no spawner, and then validation, review and repair take their pre-S5 routes to the app.
    // `resolveProjectRoot` with no app attached, or while this Host drives (orchDeps' HOST_RESOLVES): the
    // app's rule over this Host's worktree registry and the profile's accounts' transcripts, read
    // only. With no spawner the registry is never loaded, so its list is empty and the transcripts
    // alone answer.
    resolveProjectRoot: projectRoots.resolve,
    // `app-js` and the mirror tab's three calls (agent workspace design).
    workspaces,
    ...(wiring?.orchHooks ?? {}),
    // The rolling's hooks (rolling, rolledInto, rekeyRolled): absent with no spawner, and then
    // `unregisterRolling` only forwards to the app and a rolled-from exit closes as before.
    ...(rollingWiring?.orchHooks ?? {}),
    // An Antigravity terminal's limit wait, for `roll-state` (release step 9)
    agentLimitResume,
    // After the driver's own after-load pass: what the profile already held, so work under way when this Host started
    // is recorded before anything changes (Phase 11). The load stays lazy; this only hears that it happened.
    onLoaded: () => {
      try {
        wiring?.orchHooks?.onLoaded?.()
      } catch (err) {
        log.write(`the Host's after-load pass failed to start: ${String(err)}`)
      }
      runGit?.onState(orch.state())
      findingAnchors?.onState(orch.state())
      githubWatch?.onState(orch.state())
      lifecycleCi?.onState(orch.state())
      // Renders kept of a removed work folder whose Run was deleted before it, or that could not be removed with it
      const root = worktrees.root()
      const named = (folder: string): boolean => orch.state().dispatches.some((d) => d.cwd !== undefined && isSamePath(d.cwd, folder))
      void sweepKept(root, named, Date.now() - RUN_TTL_MS)
        .then((n) => n > 0 && log.write(`kept result files — swept ${n} old folder(s) under ${root}`))
        .catch((err) => log.write(`kept result files — the sweep failed: ${String(err)}`))
    },
    // `slack-reload` (P17): absent without the Host's Slack, and the call then answers 501.
    slack: slackWiring ?? undefined,
    // `mcp-http-reload` and `mcp-http-status` (MCP HTTP §3).
    mcpHttp,
    // `runtime-reload` and `runtime-status`, and revocation closing live connections (remote runtime design §2.9, §3.3).
    gateway,
    closeControllerConns: (conns) => gateway.link()?.closeConns(conns),
    phoneAdmin: createPhoneAdmin({
      phones,
      on: remoteAccess.phones,
      gateway: () => gateway.phonesStatus(),
      at: () => gateway.phonesAt(),
      self: () => remoteIdentity,
      projects: async () => {
        await orch.ready()
        return projectRows(orch.state().projects, defaultGateProbe)
      },
      close: (conns, code) => gateway.link()?.closeConns(conns, code),
      log: (m) => log.write(m)
    }),
    // The agents check of `runtime status` (headless Host package design §4): what this Host, and the workers it
    // starts, find on its own PATH. Windows keeps its own lookup and is outside that check.
    lookupTools: process.platform === 'win32' ? undefined : () => lookupTools(process.env.PATH ?? '', defaultProbe)
  })
  // The run report's comment on a finished Run's pull request (run report C2, R8). The Slack side goes through the Host's Slack wiring (C13).
  runReportPoster = createRunReportPoster({
    state: () => orch.state(),
    gh: hostGh,
    accounts: async () => (await readAccountEntries(path.join(profileDir, 'accounts.json'), readFileRetrying)).map((x) => ({ id: x.id, label: x.label })),
    record: (args) => orch.handle('runs-github-record', args),
    slack: slackWiring,
    prefixes: [os.homedir(), profileDir],
    lang: () => (wiring ? wiring.checks.langNow() : 'en'),
    log: (m) => log.write(m)
  })
  findingAnchors = createFindingAnchorRecorder({
    record: (args) => orch.handle('tasks-anchors-record', args),
    read: (repo, base, head) => readChanges(repo, base, head),
    diff: (repo, base, head, f) => readFileDiff(repo, base, head, f),
    log: (m) => log.write(m)
  })
  runGit = createRunGitRecorder({
    record: (args) => orch.handle('runs-git-record', args),
    headOf: async (cwd) => {
      const r = await realGit(['rev-parse', 'HEAD'], { cwd })
      return r.ok ? r.stdout : null
    },
    mergeBase: async (cwd, ref) => {
      const r = await realGit(['merge-base', 'HEAD', ref], { cwd })
      return r.ok ? r.stdout : null
    },
    baseRefOf: (p) => worktrees.infoOf(p)?.baseRef ?? null,
    // Asynchronous, so a folder on a dead share does not stop the Host's one thread; a folder that is gone is settled.
    isDir: (p) => fsp.stat(p).then((st) => st.isDirectory(), () => false),
    log: (m) => log.write(m)
  })

  // The GitHub lifecycle's read-only watch (design 2026-10-17 §6.2, G1): the PR of each lifecycle Run's branch and its
  // CI, recorded through `runs-github-record`. With no spawner there is no worktree registry, so nothing to watch.
  githubWatch = spawner
    ? createGithubWatch({
        record: (args) => orch.handle('runs-github-record', args),
        worktreeOf: (p) => worktrees.infoOf(p),
        baseBranch: (repoPath, baseRef) => normalizeBaseForGh(repoPath, baseRef),
        originOf,
        findOpenPrs: (cwd, repo, branch, base) => findOpenPrs(hostGh, cwd, repo, branch, base),
        readPrState: (cwd, repo, n) => readPrState(hostGh, cwd, repo, n),
        ruleCheckNames: (cwd, repo, branch) => readRuleCheckNames(hostGh, cwd, repo, branch),
        readIssue: (cwd, n) => readIssue(hostGh, cwd, n),
        readJobLog: (cwd, repo, id) => readJobLog(hostGh, cwd, repo, id),
        readAnnotations: (cwd, repo, id) => readAnnotations(hostGh, cwd, repo, id),
        // G3b1: CI on the pushed head settles a lifecycle round through the Host's own validation (its store is the
        // authoritative one). G3b2: where it must stop, a GitHub question keeps the round's wait, in the person's language
        settle: (a) => (wiring ? wiring.checks.settleHandedOff(a) : Promise.resolve()),
        openGitHubGate: (a) => orch.handle('lifecycle-gate', { task: a.taskId, since: a.since, kind: a.kind, question: a.question, options: a.options }),
        ancestry: (cwd, head, sha) => ancestry(realGit, cwd, head, sha),
        // G4 (L9): a CI failure a rerun can cure is rerun in the Run's repository, within the Job's budget
        rerunCi: (cwd, repo, id) => rerunFailed(hostGh, cwd, id, repo),
        lang: () => (wiring ? wiring.checks.langNow() : 'en'),
        log: (m) => log.write(m)
      })
    : null
  githubWatch?.start()

  // G3b1 (design §4.1-4.3): a lifecycle round handed over at github:ci is pushed, bound to its pull request, and set to
  // wait; the watch above then reads CI on that head. Same condition as the watch: no spawner, no worktree registry.
  lifecycleCi = spawner
    ? createLifecycleCi({
        worktreeOf: (p) => worktrees.infoOf(p),
        originOf,
        isClean: (cwd) => isCleanWorktree(cwd),
        readCommits: (cwd, base) => readCommitsOrNull(cwd, base),
        baseBranch: (repoPath, baseRef) => normalizeBaseForGh(repoPath, baseRef),
        push: async (cwd, branch) => {
          const r = await pushBranch(realGit, cwd, branch)
          void recordPush(useRecorder, { actor: 'host' }, { cwd, branch, ok: r.ok, originOf })
          return r
        },
        headOf: (cwd, ref) => headOf(realGit, cwd, ref),
        findOpenPrs: (cwd, repo, branch, base) => findOpenPrs(hostGh, cwd, repo, branch, base),
        createDraftPr: (cwd, repo, pr) => createDraftPr(hostGh, cwd, repo, pr),
        // G6 (spec §30): the bound pull request as it is now, read before every push
        readPr: async (cwd, repo, n) => {
          const r = await prByNumber(hostGh, cwd, repo, n)
          // A pull request gh cannot find is a read that failed, never one to push onto (G6 final review M7)
          if (!r.ok) return r
          return r.pr ? { ok: true, state: r.pr.state } : { ok: false, kind: 'other', message: `pull request #${n} was not found` }
        },
        record: (args) => orch.handle('runs-github-record', args),
        recordWait: (args) => orch.handle('lifecycle-ci-wait', args),
        settle: (a) => (wiring ? wiring.checks.settleHandedOff(a) : Promise.resolve()),
        // G3b2: every stop is a GitHub question; a refused push and several pull requests keep the round's wait
        openGitHubGate: (a) => orch.handle('lifecycle-gate', { task: a.taskId, since: a.since, kind: a.kind, question: a.question, options: a.options }),
        lang: () => (wiring ? wiring.checks.langNow() : 'en'),
        log: (m) => log.write(m)
      })
    : null

  // Exits of the sessions no app holds (Host S2 design §2.6, R2): closing their Dispatches and
  // emptying their coordinator slots, and the handover sweep when an app leaves. **Only with a
  // spawner**, because the feature and the duty are one fact: without one the Host starts no session
  // of its own, every agent session was the app's, and the app handles its exits as it always has.
  exits = spawner
    ? createHostExits({
        registry,
        sessionExited: (e) => orch.sessionExited(e),
        orphanedSessions: (isAlive) => orch.orphanedSessions(isAlive),
        log: (m) => log.write(m)
      })
    : null
  // Session work units (E2 §3, §4): the collector over this Host's own sessions, writing workUnits.json while
  // no attached app keeps the duty, read per write. **Only with a spawner**, as the duty is announced: a
  // Host that cannot start sessions has none to watch. Tracking is read now; the collector starts once the
  // server listens and this Host is the writer, and its start interrupts the units of sessions not alive.
  if (spawner) {
    hostWorkUnits = createHostWorkUnits({
      file: path.join(profileDir, 'workUnits.json'),
      writer: () => server !== undefined && !server.appsKeep(HOST_YIELD_WORK_UNITS),
      sessions: () => workUnitSessionsOf(registry.list()),
      accounts: () => readAccountEntries(path.join(profileDir, 'accounts.json'), readFileRetrying),
      descriptors: makeDescriptors(process.platform),
      statusLinePayload: (id) => spawner.statusLinePayload(id),
      tracking: () => readWorkUnitTracking(path.join(profileDir, 'app-settings.json')),
      // The command layer's isWorker || isRunCoordinator, as the app's inRun asks it (ipc.ts). Before the
      // state is loaded nothing is known, and nothing is skipped.
      inRun: (sessionId) => {
        if (!orch.loaded()) return false
        const st = orch.state()
        if (st.dispatches.some((x) => x.sessionId === sessionId)) return true
        return st.runs.some((r) => r.coordinatorSessionId === sessionId && outcomeOf(st, r.id) === 'running')
      },
      hostMerges: () => readHostMerges(hostMergesPathIn(profileDir)),
      understanding: hostUnderstanding,
      push: (m) => server.broadcast(m),
      log: (m) => log.write(m)
    })
    const workUnits = hostWorkUnits
    spawner.onBusyChanged((sessionId, busy) => workUnits.onBusy(sessionId, busy))
    wireSessionExits(registry, workUnits)
    await workUnits.start()
  }

  // Protocol 4: the proof every client checks before it hands this Host anything (core/host/hostKey.ts).
  // Made before the bind, so no client can meet this Host before its key exists. A Host that cannot
  // make one would be refused by every client, so it does not serve at all.
  let hostKey: string
  try {
    hostKey = await ensureHostKey(profileDir)
  } catch (err) {
    log.write(`could not make the Host key: ${String(err)} — not serving`)
    process.exit(HOST_EXIT.keyFailure)
  }
  // Sandbox follow-ups, item 3: the sandbox twins folders not written for 30 days are removed, before any session this
  // Host starts. None of this Host's sessions is live yet, and none of an earlier Host's outlived it (it ends them on its
  // way out); the app's own (its fallback while no Host answers) are what the 30 days keep, since every sandboxed start
  // stamps its folder first. A session with the shell route runs its folder's wrapper on every command (final review
  // M8), so a folder holding one is kept when written since a live app started, which may be one of its own sessions'.
  const prunedTwins = await pruneSandboxTwins({ profileDir, now: Date.now(), inUse: new Set<string>(), liveAppSince: liveAppSince(profileDir), log: (m) => log.write(m) })
  if (prunedTwins.length > 0) log.write(`sandbox twins not written for 30 days removed: ${prunedTwins.join(', ')}`)
  // Sandbox follow-ups, item 1: the key the app proves it is the app with. The app makes it before it first talks to a
  // Host; made here too when there is none, before any session this Host starts, so a sandboxed session is denied a
  // file that is there (a deny of a path that does not exist yet holds for nothing on Windows). Not fatal: without it
  // no socket can be the app, and each is told so.
  await ensureAppKey(profileDir).catch((err) => log.write(`could not make the app key: ${String(err)} — no app can prove it is the app`))
  // S5 Task 9: the ACP sessions' records, read and mapped before any client can ask for one (nothing is spawned or
  // prompted again: restartMapping). A registry that cannot be read is logged; new sessions still start.
  await acp.start().catch((err) => log.write(`the ACP agent sessions could not be read: ${String(err)}`))
  // A chat coordinator that is closed or failed frees its Run's slot; a disconnected one keeps it (design call 12).
  chatWatch = watchChatCoordinators({
    acp,
    slotOf: (id) => orch.coordinatesAny(id),
    rekey: (a) => orch.rekeyCoordinatorSession(a),
    exited: (e) => orch.sessionExited(e),
    noTools: (sessionId) => orch.coordinatorNoTools({ sessionId }),
    log: (m) => log.write(m)
  })
  // S5b Task 6: the agent terminal sessions an earlier Host left, listed as ended (their ptys went with it) before any
  // client can ask for one, so each can be resumed. Never rejects: a registry that cannot be read is logged.
  await agentTerminals.boot()
  try {
    server = await startHostServer({
      sessionOfToken: (t) => mcpGateway.sessionOfToken(t),
      onTokenCall: (id) => chatWatch?.used(id),
      address: addr.address,
      hostKey,
      onAuthSock: offerAuthSock,
      // Read at each proof, so a key made after this Host started is the one checked
      appKey: () => readAppKeySync(profileDir),
      bootId,
      dirToPrepare: addr.dirToPrepare,
      version: hostVersion,
      idleMs: IDLE_MS,
      onIdle: () => leave(),
      onMessage: (m, send, from) => {
        // Before the pty handler, so the mark is in place before a spawn can exit. Only the proven app's,
        // the one socket its pty messages are served to (`ptyHeldBy`), which close releases.
        const held = ptyHeldBy(m, from)
        if (exits && held !== null) exits.heldBy(held, from.socket)
        // The chat twin (chat takeover Task 5): the proven app's proc-spawn or proc-attach makes it the
        // proc's writer, before the proc handler can answer.
        const heldProc = procHeldBy(m, from)
        if (heldProc !== null) procHolders.heldBy(heldProc, from.socket)
        // S6 D4: an app's block records, absorbed into the rolling's registry and never broadcast back.
        // Only from a greeted app (a CLI has no registry to share), and only when this Host rolls: one
        // without `rolling` never announced `blocks`, so no app sends it, and the line stays unknown.
        if (m.t === 'blocks' && rollingWiring) {
          if (from.greeted && from.role === 'app') rollingWiring.blocksFromApp(m)
          return true
        }
        // Slack in the Host (spec §3.3, P17): what only an app sees, told to the Host that owns Slack. Only
        // from a greeted app; the Host drops what it sources itself.
        if (m.t === 'slack-event') {
          if (slackWiring && from.greeted && from.role === 'app') slackWiring.forwarded(m.event)
          return true
        }
        // Plugin Phase 3 (N3): what only an app sees of its sessions, for the session events. Only from a greeted app;
        // the recorder drops what this Host sources itself.
        if (m.t === 'session-signal') {
          if (sessionEvents && from.greeted && from.role === 'app') sessionEvents.forwarded(m.signal)
          return true
        }
        // Phase 3 Part 3: the app's open files, whole each time, and its saves, for the language servers. From a greeted
        // app only
        if (m.t === 'lsp-sync') {
          if (from.greeted && from.role === 'app') {
            lspSyncSocket = from.socket
            lspOpenSets.app(m.open, m.interpreters)
            if (m.refresh) lspManager.refresh()
          }
          return true
        }
        if (m.t === 'lsp-saved') {
          if (from.greeted && from.role === 'app') lspManager.saved(m.paths, m.deleted)
          return true
        }
        // The role rides along: a pty-spawn or proc-spawn is served to the app's own connection only (final fix pass, C2)
        return (handlePty?.(m, send, { socket: from.socket, role: from.role }) ?? false) || (handleProc?.(m, send, { socket: from.socket, role: from.role }) ?? false)
      },
      // Released by the socket number, whatever role the socket has when it closes: one that named the
      // app is a CLI until its proof holds, and marks made as the app must still go when that socket
      // closes. A socket that never held a pty, which is every CLI call, runs no sweep (exits.ts).
      onClientGone: (from) => {
        exits?.appGone(from.socket)
        // Phase 3 Part 3: no app, no open files; the servers stop after their idle wait. Only the connection that sent
        // the open set takes it away: an old one noticed late after a reconnect must not close the new one's files
        if (from.role === 'app' && from.socket === lspSyncSocket) {
          lspSyncSocket = null
          lspOpenSets.appGone()
        }
        // Phase 8 (N2): what this socket paused is resumed, so a dead app does not leave a pty frozen.
        handlePty?.socketGone(from.socket)
        procHolders.appGone(from.socket)
        // E2: a Job merge the app registered with work-units-git-op and never ended is ended now.
        hostWorkUnits?.clientGone(from.socket)
        // PE-B part 3: a plugins dev that went, however it ended (Ctrl+C on Windows runs none of its own cleanup), takes its
        // install with it, keeping the settings and secrets for the next dev; recorded as its removal would be
        void plugins.devClientGone(from.socket).then(
          (ids) => {
            for (const id of ids) pluginAudit.record({ plugin: id, event: 'removed', by: 'cli', detail: 'its plugins dev ended; its settings and secrets kept for the next dev', at: Date.now() })
          },
          (err: unknown) => log.write(`plugins: a dev install could not be removed after its connection went: ${String(err)}`)
        )
      },
      // **Both halves are real now** (ruling F57). The Host owns the state, so it can answer the
      // question `docs/cli.md` already promises `astera host stop` answers: how many Runs have work
      // in flight. The rule is `runningRunCount`'s, which is the sidebar's rule over the state rather
      // than a second one — a Host that let you stop a Run the screen calls running would be the
      // worse half of two answers. The idle timer asks the same question (server.ts), so a Host
      // `astera host start` started stays while a run is in flight, and still leaves holding nothing.
      liveCounts: () => ({
        // A server shell or a server run does not hold the Host: it ends with it (registry.holdingCount)
        sessions: heldSessions({ registry, procs, acp: acpSessions }),
        runs: orch.runningRuns(),
        // Remote on: the Host waits for controllers instead of leaving idle (remote runtime N3). A Job that waits for another
        // computer needs it the other way round.
        remote: remoteAccess.open() || waitsOnRemotes(orch.state(), Date.now())
      }),
      orch,
      // Announced only when there is a spawner, so an app can tell a Host that starts sessions itself,
      // that it also owns worktrees.json (R5: the one decision is `spawner !== null`), that it drives
      // Jobs (R7) and that it rolls its sessions (R17) — the same one fact.
      features: announcedFeatures(),
      // An app's hello and its socket's close (N1). The server isolates the call too (`tellAppsChanged`).
      ...(wiring?.serverHooks ?? {}),
      // Both hear it: the driver's app-left rule and the rolling's app-gone watch. Each isolates itself.
      onAppsChanged: () => {
        wiring?.serverHooks.onAppsChanged()
        rollingWiring?.onAppsChanged()
        // P4: an app that keeps Slack attaching closes the Host's socket; the last one leaving opens it.
        slackWiring?.onAppsChanged()
        // E1: an app that kept How It Works leaving makes this Host the writer.
        void hostUnderstanding.writerMayHaveChanged()
        // E2: the same for the work units: the collector starts or stops with it.
        void hostWorkUnits?.writerMayHaveChanged()
        // S5 Task 9: the ACP sessions' unattended policy, armed while no app is attached (preflight finding 20)
        for (const cb of [...acpAppChanges]) {
          try {
            cb()
          } catch (err) {
            log.write(`the ACP sessions' unattended policy failed on an app change: ${String(err)}`)
          }
        }
      },
      // S6 D4: a newly greeted app gets the Host's whole block registry once, after its hello. Limits L3:
      // and who drives, so its Jobs sidebar can say why a parked Host starts nothing. Each isolates itself.
      // Final review I1: and the journal reads app-settings.json again, since a journal-reload the app sent
      // while its socket was down never arrived. Never a load: before one, the state is null.
      onAppGreeted: (send, yields) => {
        rollingWiring?.appGreeted(send)
        wiring?.appGreeted(send)
        void hostJournal.appGreeted(() => (orch.loaded() ? orch.state() : null))
        // E2: and the work units read the tracking setting again, for a work-units-reload that never arrived.
        void hostWorkUnits?.reload()
        // MCP HTTP §3: and the entrance reads its setting again, for an mcp-http-reload that never arrived.
        void mcpHttp.reload()
        // Remote runtime §2.3: and the Gateway, for a runtime-reload that never arrived.
        void gateway.reload()
        // S5b Task 8: and, to an app that holds agent terminals, where each of them stands now.
        agentTerminalPush.greeted(send, yields)
        // Release step 5: and, to an app that reads them, where each agent chat session stands.
        acpSessionPush.greeted(send, yields)
        // IDE-04: and which of its own terminal sessions wait on a person: it may not have been there when they began to.
        sessionAttentionPush.greeted(send)
      },
      log
    })
    serving = true
    await doneOpening(profileDir)
  } catch (err) {
    // Losing the bind race is the normal outcome of two apps starting at once, and it is not a
    // failure: the other Host serves them both. Any other listen failure is one, and says so in its
    // exit code (exitCodes.ts), which a supervisor reads.
    const code = listenExitCode(err)
    log.write(code === HOST_EXIT.lostBindRace ? 'another Host already serves this profile — leaving' : `could not listen: ${String(err)}`)
    process.exit(code)
  }

  // Written only once the address is ours: a Host that lost the bind race has nothing to say about
  // who serves this profile, and a record from it would name the wrong process. Never fatal — the
  // file is a convenience for the one case the handshake cannot cover (design F3), and a Host that
  // could not write it still serves every session perfectly well.
  try {
    writeHostPidFile(profileDir, { pid: process.pid, startedAt: server.startedAt, exe: process.execPath })
  } catch (err) {
    log.write(`could not record which process this Host is: ${String(err)}`)
  }

  // The Host's Slack starts once the server exists: who keeps Slack is the server's to say.
  slackWiring?.start()
  // And the Antigravity limit waits an earlier Host left (release step 9), after the agent terminals' own boot listed their
  // sessions, and once the server exists to tell the apps. Never rejects.
  void agentLimitResume.boot()
  // And How It Works: with no app attached yet this Host is the writer now (E1 §2).
  void hostUnderstanding.writerMayHaveChanged()
  // And the work units (E2 §3).
  void hostWorkUnits?.writerMayHaveChanged()
  // And the MCP HTTP entrance, once this Host is the one that serves the profile (MCP HTTP §3).
  void mcpHttp.reload()
  // And the Remote Gateway (remote runtime design §2.3: every Host start reads remote-runtime.json).
  void gateway.reload()
  // G6 (design §6.3 S5): a Remote Host with no app attached loads its state by itself, so its CI waits resume after a
  // restart with no client (host/earlyLoad.ts). Armed once the server listens, so `hasApp` has a server to ask, and
  // cancelled when the Host leaves (G6 final review M2).
  earlyLoad = armEarlyLoad({ remoteEnabled: remoteAccess.open, hasApp: () => server.hasApp(), load: () => orch.loadUnattended(), log: (m) => log.write(m) })
  // And the enabled plugins (plugin runtime design P11), once the orch that answers them listens. Never rejects.
  void plugins.startAll()
  // And the shared skills, commands and agents, into every account as it is now (design §4.6). A profile that shares
  // nothing writes nothing. Never rejects.
  void extensions.sync()
  // And the shared Claude Code plugins: their folder swept of the versions no session uses, before any plugin job runs,
  // then their marketplaces checked for updates, now and every day on a timer that never keeps the Host alive. A profile
  // that shares no plugin runs no check.
  extensions.keepCheckingClaudePlugins()
  // And the MCP Gateway, when a stdio server is shared. Never rejects.
  void mcpGateway.sync().catch(() => null)
  // And the generated MCP files no session used for 30 days (a session in use touches its own at every spawn)
  void sweepGeneratedMcp(profileDir, 30 * 24 * 60 * 60 * 1000)
  // And observe mode's records past 30 days or 50 MB (design §8): here at the start, then every hour on a timer that
  // never keeps the Host alive, and by the writes between. Never rejects, and a profile that never observed has no folder
  // to read.
  keepPruning(profileDir, { log: (m) => log.write(m) })
  // And its own stderr and the language servers' logs (remote logs and diagnosis design §5.10): here at the start, then on
  // timers that never keep the Host alive
  keepLogsBounded({
    profileDir,
    log: (m) => log.write(m),
    inUse: () => lspManager.status().filter((s) => s.status === 'starting' || s.status === 'running').map((s) => lspLogFile(profileDir, s.server, s.root))
  })

  // An older app is not shown the agent terminals' ptys: its hello leaves HOST_YIELD_AGENT_TERMINALS out (S5b Task 8)
  handlePty = attachPtyHost({ registry, broadcast: (m, to) => server.broadcast(m, to), yieldsOf: (socket) => server.yieldsOf(socket) })
  // An older app marks no person's chat line: its hello leaves HOST_YIELD_PERSON_WRITES out
  handleProc = attachProcHost({ registry: procs, broadcast: (m) => server.broadcast(m), marksWrites: (socket) => server.yieldsOf(socket)?.has(HOST_YIELD_PERSON_WRITES) === true })
  // The leftovers of a Host that died with workspaces open (spec, Lifecycle): killed when their start
  // time still matches, then the file is cleared. A launch waits for this. Never rejects.
  void workspaces.sweepLeftovers().catch((err) => log.write(`workspace leftovers: ${String(err)}`))
  // What work orders of paired computers left behind (several-remotes design §10): their files, and the commits held for them
  void orch.sweepPlacements().catch((err: unknown) => log.write(`placements: ${String(err)}`))

  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => leave(signal))
}

// A start that failed before anyone could reach this Host ends the process, with why: left running it would hold nothing,
// and ending with 0 reads to `astera runtime serve` as another Host at the address. Once it serves, every path keeps its
// own catch, and a miss is never fatal (logUnhandledRejections).
void main().catch((e: unknown) => {
  if (serving) return
  process.stderr.write(`astera-host: the Host could not start: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`)
  flushAllLogsSync()
  process.exit(HOST_EXIT.uncaught)
})

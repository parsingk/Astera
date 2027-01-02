import { dialog, app, shell, session, webContents, clipboard, type BrowserWindow, type WebContents } from 'electron'
import { quitGuard } from './quitGuard'
// Every handler here answers only the app's own window (ipcGuard.ts)
import { ipcMain, trustPluginGuest, untrustPluginGuest } from './ipcGuard'
import { randomBytes } from 'node:crypto'
import { readAgentUsage } from '../core/agentTerminals/usageFile'
import { createPanelGuests, type PanelGuests } from './plugins/panelGuests'
import { readPanelPlace } from '../core/plugins/panelTabs'
import { panelFontsDir } from './plugins/panelFonts'
import { pageKeys } from './pageKeys'
import { createPluginListWatch } from './plugins/pluginListWatch'
import { declaredAgentsOf, setDeclaredAgents } from '../core/agents/declared'
import { createRevokedWatch } from './plugins/revokedWatch'
import { createCrashLoopWatch } from './plugins/crashLoopWatch'
import { inSafeMode, pluginRowsOf } from '../core/plugins/pluginRows'
import { killProcessTree } from '../core/run/kill'
import { cachedByStamp } from '../core/stampCache'
import fsSync, { promises as fs, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { agentLastAnswer } from '../core/agentHistory/lastAnswer'
import { accountDirOf } from '../core/agents/agentAccount'
import { programLine } from '../core/agents/programLine'
import { HOME_PRESETS } from '../core/agents/homeAgents'
import { homeOf } from '../core/agents/homeSignIn'
import { createThisMachineControl, type ThisMachineDeps } from './remote/thisMachineControl'
import { createPhonesControl } from './remote/phonesControl'
import { phonesShown } from '../core/remote/phonesReleased'
import { readRemoteSettings, writeRemoteSettings } from '../core/remote/settings'
import { loadIdentity, loadOrCreateIdentity } from '../core/remote/identity'
import { openSecretStore } from '../core/secrets/secretStore'
import net from 'node:net'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Core } from './core'
import type { RollingCoordinator } from '../core/rolling/claudeCoordinator'
import type { CodexRollingCoordinator } from '../core/rolling/codexCoordinator'
import type { SchedulerCoordinator } from './scheduler'
import type { SlackNotifier } from '../core/slack/notifier'
import { readFileTail } from '../core/slack/notifier'
import { notedThreadOf } from '../core/slack/threadNote'
import { isForwardedChatEvent } from '../core/slack/forwarded'
import type { SlackOwnership } from './slackOwnership'
import type { SlackConfigStore } from './slackConfigStore'
import type { SlackConfig } from '../core/slack/config'
import { codexRolloutFromNote, noteRolloutPath, type CodexRolloutWatcher } from '../core/sessions/codexRolloutWatcher'
import type { DesktopNotifier } from './desktopNotifier'
import type { SessionSignalForwarder } from './sessionSignals'
import type { DesktopNotifySettings } from '../core/notify/settings'
import type { WorkspaceFeatures } from '../core/settings/workspaceFeatures'
import type { AttentionState, Attention } from '../core/sessions/attention'
import { createRendererGate } from './rendererGate'
import type { PendingPromptState } from '../core/sessions/pendingPrompt'
import {
  createConversationSessions,
  transcriptPathFor,
  codexModelFor,
  type ConversationSessions
} from './conversation'
import { HostClient, READY_TIMEOUT_MS } from './host/client'
import { hostExitReason, hostSpawnPlan, hostStderr, resolveHostEntry } from '../core/host/spawn'
import { hostRuntimeBase } from '../core/host/runtime'
import { createRuntimeInstaller, installHostRuntime, spawnableRuntime, spawnWhenInstalled, type InstalledRuntime } from './host/runtimeInstall'
import { executableProbe, parseExecutablePath, hostKillPlan, killHostCommand } from './host/hostProcess'
import { hostPidFilePath, parseHostPidFile } from '../core/host/pidFile'
import { ensureAppKey, readHostKey } from '../core/host/hostKey'
import { hostAddress, retireOlderHosts } from '../host/address'
import { folderHead, folderState } from '../host/folderCommit'
import { createMediaProbe, findFfprobe } from '../host/media/probe'
import { isFolder } from '../core/files/isFolder'
import { createHostPtyFactory } from './host/ptyFactory'
import { createHostProcFactory } from './host/procFactory'
import { APP_CALLER } from '../core/host/driver'
import { hostSpeaksProcs, hostSpeaksPing, hostSpeaksSpawn, hostSpeaksDispatch, hostSpeaksRolling, hostSpeaksChatTakeover, hostSpeaksUnderstanding, hostSpeaksWorkUnits, hostCannotRunAccount } from './host/outdated'
import { askHostCoordinatorIdle } from './host/coordinatorIdle'
import { createBlockSync } from './host/blockSync'
import { createHostDriverView, type HostDriverView } from './host/hostDriver'
import { createHostWorkspaceView, type HostWorkspaceView } from './host/hostWorkspace'
import { clampAppSize } from '../core/workspace/size'
import { createHostMcpHttpView, type HostMcpHttpView } from './host/hostMcpHttp'
import type { ReviewerSettings } from '../core/settings/externalReviewers'
import type { AgentRow } from '../core/agents/view'
import { agentAccountInputOf } from './agentAccounts'
import { agentIdOf, readAgentList, confirmShownOf, saveOptionsOf, testAgentRegistration } from './agentRegistrations'
import { mcpHttpHostsProblem, mcpHttpOf, type McpHttpSettings } from '../core/settings/mcpHttp'
import { appProfileSpawn, profileSpawn } from '../core/agentProfiles/permission'
import { readAgentProfiles } from '../core/agentProfiles/store'
import { createTokenReader, newToken, tokenPath } from '../core/mcp/httpToken'
import { createOfflineRolls } from './host/offlineRolls'
import type { BlockRegistry } from '../core/rolling/blockRegistry'
import { createHostRollView, installHostRollExit, orchHoldsSession, hostForced, announcesAdopted } from './host/hostRollView'
import { findHostHeld, hostHeldLive, nativeOfForwardedRekey } from './host/hostNativeGuard'
import { applyAdoptRolling } from './host/adoptRolling'
import { chatAdoptPlan, hostCarryOnIsOurs, hostStartingDefers } from './chatAdopt'
import { reattachSessions, type ReattachResult } from './host/reattach'
import { adoptAgentTerminal, agentTerminalNameOf, agentTerminalStateOf, createAgentTerminalStates, type AgentTerminalStates } from './agentTerminals'
import { createSessionAttention } from './sessionAttention'
import { createNeeds, promptDetailOf, type Needs } from './needs'
import type { DeclinedPrompts } from './declinedPrompts'
import { defaultSessionTitle } from '../core/sessions/title'
import { jobNeedsOf, projectOfPath } from '../core/orchestration/jobNeeds'
import { createSlackAgentFeed } from './slackAgentFeed'
import { agentScheduleTap, createAcpScheduleFeed, registerAgentSchedule } from './agentSend'
import { createWorktreeRoute, NO_HOST_CONNECTION, hostDeadlineMessage } from './host/worktreeRoute'
import { createPluginsRoute, hostSender } from './host/pluginsRoute'
import { createPanelAsker } from './plugins/panelAsk'
import { createPanelFiles } from './plugins/panelFiles'
import { createExtensionsRoute } from './host/extensionsRoute'
import { createAgentProfilesRoute } from './host/agentProfilesRoute'
import { createModelProfilesRoute } from './host/modelProfilesRoute'
import { forgetReadiness } from '../core/sandbox/windowsReadiness'
import { claudeUsernsCheck, sandboxWarningMessage } from '../core/sandbox/startWarnings'
import { createAuditRoute } from './host/auditRoute'
import { createCredentialsRoute } from './host/credentialsRoute'
import { createFindingsRoute } from './host/findingsRoute'
import { createAppPullRequests } from './host/appPullRequests'
import { createSourcesRoute } from './host/sourcesRoute'
import { createHostGitHubRoute } from './host/hostGitHubRoute'
import { createHostRoute } from './host/hostRoute'
import { hostSessionAsks } from './host/sessionAsks'
import type { Asks } from '../core/sessions/sessionDriver'
import { hostWritesFinding, stampFindings } from '../core/problems/findingStates'
import { stampResultMessages } from '../core/orchestration/inbox'
import { rememberedFolders } from '../core/orchestration/integrate'
import { createTestResults, resultOfRun, type TestRunResult } from '../core/tests/results'
import { readTestReport } from '../core/tests/read'
import { rerunArgs, type RerunPlan } from '../core/tests/rerun'
import { buildRunContext } from '../core/run/build'
import { needsHostGitHub } from '../core/orchestration/hostGitHub'
import { needsHostAgents } from '../core/orchestration/hostAgents'
import { needsHostAgentCoordinator } from '../core/orchestration/hostAgentCoordinator'
import { COMPUTERS_ROUTE_MS, mediaIsAway, needsHostComputers } from '../core/orchestration/hostComputers'
import { needsHostModelProfiles } from '../core/orchestration/hostModelProfiles'
import { createAgentCoordinatorRoute, loopHandle } from './host/agentCoordinatorRoute'
import { isAgentTerminalId } from '../core/agentTerminals/ids'
import { sessionKindOf } from '../core/sessions/kind'
import { createWaitEdges, localNeedsPersonOf, openAttemptSessions, waitKindOf } from './orchNeedsPerson'
import { isAcpSessionId } from '../core/acpSessions/ids'
import { PROBE_FOLDER_PREFIX } from '../core/acp/probeFolders'
import { ACP_FOLDERS_ROUTE_MS, ACP_RESUME_ROUTE_MS, ACP_START_ROUTE_MS, needsHostAcpSessions, opensPastConversation, startsAgentSessionIn } from '../core/orchestration/hostAcpSessions'
import { ownerMismatchOf } from '../core/orchestration/ownerCheck'
import { exactGithubLifecycleDefaults } from '../core/github/lifecycleDefaults'
import { createAppCompletionChecks } from './host/pluginChecksRoute'
import { createHostGitOps } from '../core/workUnit/hostGitOps'
import { appPathInUse } from './host/localPathInUse'
import { HOST_PROTOCOL, HOST_ACT_PATH_IN_USE, HOST_ACT_SLACK_ANSWER, HOST_ACT_CHAT_INTERRUPT, HOST_ACT_CHAT_MODELS, HOST_ACT_CHAT_SET_MODEL, type ClientMessage, type HostMessage, type PtyEntry } from '../core/host/protocol'
import { hostRollConfigPath, readRollConfigKey } from '../core/rolling/config'
import { DataBatcher } from '../core/sessions/batcher'
import { BusyScanner } from '../core/terminal/busy'
import { isOnlyTerminalReports } from '../core/terminal/reports'
import type { Account, CoreEvents, HistoryPageRequest, HistoryProjectsPageRequest, HostHoldings, HostStatus, NeedsPersonKind, OrchHostGate, OrchSnapshot, RunDetail, CompletionView, Provider, RateLimitWindow, ResumeStrategy, RollStateEvent, RunConfig, RunStatus, ScheduleConfig, SessionInfo } from '../core/types'
import { PROVIDER_META, providerOf } from '../core/providers/meta'
import { orchAccountsFor } from '../core/accounts/accountsFile'
import { descriptorOf } from '../core/providers/descriptor'
import { readGeneratorSettings } from '../core/understanding/generatorSettings'
import type { ModelListResult } from '../core/models/types'
import { attachmentNameOf, isAttachmentSessionId } from '../core/files/attachmentName'
import { installCommandFor } from '../core/install/cliInstall'
import { addToProfile, findAfterInstall, locateCli, runInstallCommand } from './cliLocate'
import { mcpClientsStatus, registerMcpClientNow } from './mcpClients'
import { mcpServerFor, shimPathFor } from '../core/install/mcpRegistration'
import { prependToPath } from '../core/sessions/manager'
import { listClaudeModels, listCodexModels } from '../core/models/discover'
import { UnderstandingPipeline } from '../core/understanding/pipeline'
import { copyTranscript, samePath } from '../core/rolling/transcript'
import { argvSafePointer } from '../core/sessions/commands'
import type { OrchLoadResult } from '../core/orchestration/store'
import { createMirrorStore, OrchStateConflict } from './orchestration/mirrorStore'
import { createResumeSweep, type ResumeSweep } from '../core/orchestration/exec/resumeSweep'
import { createOrchCommitHook } from './orchestration/commitHook'
import { createReviewStarter } from '../core/orchestration/exec/review'
import { createExternalWorks } from '../core/orchestration/exec/externalWork'
import { externalReviewIo } from '../core/orchestration/exec/externalReviewIo'
import { transcriptFileOf } from '../core/orchestration/exec/externalReview'
import { readExternalLogTail } from '../core/orchestration/exec/externalLogTail'
import { probeReviewer, type ReviewerProbe } from '../core/acp/probe'
import { nodeProcFactory } from '../core/sessions/nodeProcFactory'
import {
  createDispatchLoop,
  ORCH_FIRE_TICK_MS,
  type DispatchLoop
} from '../core/orchestration/exec/dispatchLoop'
import { answerOrchAct } from './orchestration/answerAct'
import { appDiscardRunWorktree, appTimerTick, stopRunFromPanel } from './orchestration/yieldDispatch'
import { HOST_UNRESPONSIVE_MS } from '../core/host/unresponsive'
import { readUnderstandingFile } from '../core/understanding/read'
import { readChanges, readFileDiff, readRangeDiff, trackedTreeState } from '../core/git/changes'
import { auditWriteTargets } from '../core/review/auditWrites'
import { readWorkUnitsFile } from '../core/workUnit/store'
import { HandoffStore } from './handoff/store'
import { createAppJournal } from './continuity/appJournal'
import { AppUnderstandingStore, createAppUnderstanding } from './understanding/appUnderstanding'
import { AppWorkUnitStore, createAppWorkUnits } from './workUnit/appWorkUnits'
import { promptWriteEventOf } from '../core/continuity/promptWrite'
import { readGitSummary } from '../core/orchestration/exec/gitSummary'
import { RecoveryReconciler } from '../core/recovery/reconciler'
import { executeRecovery } from '../core/recovery/execute'
import { readGitFacts } from '../core/recovery/git'
import { createRecoveryOwner } from './host/recoveryOwner'
import { createRemoteRuntimes } from './remote/runtimes'
import { createPreviewForwards } from './remote/previewForwards'
import { seenHere } from './remote/seenHere'
import { createRemoteGuests, type RemoteGuests } from './preview/remoteGuests'
import { guardRemoteFrames } from './preview/remoteFrames'
import { anyFreeLoopbackPort, hasIpv6Loopback, isListening, realLoopbackProbe } from './net/localPort'
import { defaultSshRunner, openSshPortForward } from '../core/remote/sshTransport'
import { createRemoteStreams, type RemoteStreams } from './remote/remoteStreams'
import { createOrchRouter, isLocalRuntime } from './remote/orchRouter'
import { createServerDownloads, registerServerDownloads } from './remote/serverDownloads'
import { createRemoteDiagnostics } from './remote/diagnostics'
import { diagnosticsName } from '../core/diagnostics/types'
import { registerRemoteMediaCall } from './media/remoteProtocol'
import type { Handoff } from '../core/handoff/types'
import { WorkUnitCollector, type CollectorSession } from '../core/workUnit/collector'
import { readGitRef, isAncestorOf, readChangedFiles } from '../core/workUnit/gitProbe'
import { readRange, readRangeFiles, readHeadSteps } from '../core/git/range'
import { changedNames } from '../core/git/changedNames'
import {
  OrchCoordinator,
  LAUNCH_FORBIDDEN,
  knowledgeIn
} from '../core/orchestration/exec/coordinator'
import { sweepStaleSpecFiles } from '../core/orchestration/exec/specFiles'
import { killWorkerSession } from './orchestration/stopWorker'
import {
  handleCommand as orchHandleCommand,
  type OrchServerDeps
} from '../core/orchestration/command'
import { applyPendingReports, readPendingReports } from '../core/orchestration/pendingDrain'
import { pauseWorkParkedByTheToggle } from '../core/orchestration/alwaysOn'
import {
  pendingReportsDirIn,
  dispatchesHeldOnlyByReport,
  reportedDispatchIdsOf
} from '../core/orchestration/pendingReports'
import { ExitsBeforeTap, OrchRollTap } from '../core/orchestration/exec/rollTap'
import { coordinatorReleaseOf, PendingCoordinatorReleases } from '../core/orchestration/exec/releaseDefer'
import type { TaskValidator } from '../core/orchestration/exec/validator'
import { createTaskValidation } from '../core/orchestration/exec/validation'
import { unavailable } from '../core/orchestration/pluginChecks'
import {
  bindNativeSession,
  writeOffDispatch
} from '../core/orchestration/state'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../core/sessions/pty'
import { chatAnswerFailureOf, chatPendingOf, chatPromptsOf } from '../core/sessions/chatRead'
import { answerSlackCard } from './slackAnswer'
import { interruptChat } from './chatInterrupt'
import { chatModels, setChatModel } from './chatModels'
import type { ChatAnswer, ChatContextUsage, RateLimitInfo } from '../core/chat/types'
import { chatSessionUsage } from '../core/usage/chatSession'
import { isPermissionMode, isUnattendedPermission } from '../core/chat/types'
import { performRepair, repairOnce, repairTargetFor, type RepairDeps } from '../core/orchestration/exec/repair'
import { snapshotFor, jobsForProject, outcomeOf } from '../core/orchestration/view'
import { archivedProfilesOfJob } from '../core/orchestration/archivedProfiles'
import { createOpenProjects } from './openProjects'
import { createOrchPush } from './orchPush'
import { emptyState, resolveRunId } from '../core/orchestration/state'
import { runRecordInputOf } from '../core/orchestration/runRecord'
import type { CliInstallStatus, PreviewJoinAnswer, WorktreeInfo } from '../core/types'

/** 이 프로젝트의 것인 id 전부 — Job 과 그 회차. **한 집합으로 묻는 이유**는 명령이 둘 중 무엇이든
 *  지목할 수 있기 때문이다: 사이드바의 Job 줄은 Job 의 id 를, 펼친 회차 줄은 회차의 id 를 보낸다. */
function idsOfProject(
  state: OrchState,
  project: string,
  worktrees: WorktreeInfo[]
): ReadonlySet<string> {
  const ids = new Set(jobsForProject(state, project, worktrees).map((j) => j.id))
  for (const r of state.runs) if (ids.has(r.jobId)) ids.add(r.id)
  return ids
}
import { timelineFor } from '../core/orchestration/timeline'
import { layersOf } from '../core/orchestration/graph'
import { completionViewOf } from '../core/orchestration/completionView'
import { repoPathOf } from '../core/worktrees/repo'
import type { OrchState } from '../core/orchestration/state'
import { makeLimitProbe } from '../core/orchestration/exec/limitProbe'
import {
  installShuttle,
  removeShuttle,
  sessionCmdLink,
  shuttleNames,
  syncShuttle,
  writeShuttle,
  type AppImageLaunch
} from '../core/orchestration/exec/shuttle'
import { appImageLaunchFor, binDirFor, isOnPath, pathHintFor } from '../core/orchestration/cliInstall'
import { addToUserPath, removeFromUserPath, takeOffUserPathIfItBreaks, userPathStatus } from './userPath'
import { WorkerTails } from '../core/orchestration/exec/tail'
import { releaseArgsFor } from '../core/orchestration/exec/release'
import {
  accountCoordinatorStart,
  preTrustWorkspace as preTrustWorkspaceFor,
  startCoordinatorSession,
  startWorkerWithChain
} from '../core/orchestration/exec/workerStart'
import {
  forkWorktree,
  integrateLive,
  integrateWorktrees,
  reapWorktree as reapWorktreeIn,
  worktreeDeps,
  type IntegrateContext,
  type ReapContext
} from '../core/orchestration/exec/integrateGit'
import { installStub, skillStubs } from './orchestration/stub'
import { AgentGuestRegistry, type GuestLike } from './agentBrowser/registry'
import { AgentBufferStore, attachBuffers, installNetworkCapture } from './agentBrowser/buffers'
import type { GuestDriver } from './agentBrowser/helpers'
import { AgentBrowserRuns, devServersFor } from './agentBrowser/runs'
import { previewShotsDir } from './preview/shots'
import { PREVIEW_PARTITION, remotePreviewPartition } from '../core/preview/guards'
import { guardPartition } from './preview/guest'
import { buildResumeNote, buildResumePacket, buildTabResumeText } from '../core/orchestration/exec/resumePacket'
import { continueBriefOf, continueSpawn } from './continueBrief'
import { extractStatusLineModel, extractStatusLineSession } from '../core/usage/statusline'
import { listCodexMentions } from './codexMentions'
import { createFileIndex } from '../core/files/fileIndex'
import { createFilesPort } from '../core/files/filesPort'
import { createResultFiles } from '../core/files/resultFiles'
import { createQuickOpen } from './quickOpen'
import { createTextSearch } from './textSearch'
import { completionProducer, createProblems, createProblemsPing, lspProducer, statMtime, testProducer } from './problems'
import { createHostLspView } from './host/hostLsp'
import { createInterpreterLookup, venvInterpreterFor } from '../core/lsp/interpreter'
import { interpreterPathProblem, languageServerPathProblem, type LanguageServerSettings } from '../core/settings/languageServers'
import type { LspOpenFile } from '../core/lsp/model'
import { filterFilePaths } from '../core/files/fileMatch'
import { pathInUseVerdict, acpSessionsForInUse, acpSessionRoot, agentUsers, reapBeforeRemove } from './pathInUse'
import { sortEntries, isPathWithin, isSamePath, renamePlan, resolveProjectRootFrom } from '../core/files/tree'
import { OUTSIDE_ROOT, writeWithinRoot } from '../core/files/atomicWrite'
import { READ_OUTSIDE_ROOT, readWithinRoot } from '../core/files/boundedRead'
import { warmWindowsExecutable, windowsSpawn } from '../core/sessions/windowsExecutable'
import { ensureOnWindowsPath } from '../core/sessions/windowsPath'
import { ensureInstallDirOnPath } from '../core/sessions/installDirPath'
import { claudeCliRunner, claudeResumeTarget } from '../core/sessions/claudeBackground'
import { cliEnvFor } from '../core/sessions/cliEnv'
import { writeFilesToClipboard } from './clipboardFiles'
import { answerSyncWhenSettled } from './syncAnswer'
import { createDialogStartFolder } from './dialogStartFolder'
import { validateName, uniqueName, canMove, canCopy } from '../core/files/ops'
import { copyTree, removeTree, removeWithSnapshot } from '../core/files/fsTree'
import { countFileOp, type FileOpCounter } from '../core/files/fileOpProgress'
import { imageMime } from '../core/files/imageMime'
import { parsePorcelainZ, type GitState } from '../core/git/status'
import { readHostMerges, hostMergesPathIn } from '../core/git/hostMerges'
import { FileWatcher } from './fileWatcher'
import type { FileChangeBatch } from '../core/files/changeBatch'
import { GitWatcher } from './gitWatcher'
import { createWatchSlot } from './watchSlot'
import { createWorktree } from '../core/worktrees/create'
import { createWorktreeOps } from '../core/worktrees/createOps'
import { listBranches, detectBaseRef } from '../core/worktrees/git'
import { goneWorktreeProjects } from '../core/worktrees/hiddenHistory'
import { deleteProjectHistory } from './historyDeletion'
import { removeWorktree } from '../core/worktrees/remove'
import { listWithStatus } from '../core/worktrees/list'
import { PresenceCache, PRESENCE_SWEEP_MS } from '../core/worktrees/presence'
import { probeLog } from '../core/sessions/pathProbe'
import { gateFolders, unreachableInLang, withUnreachableInLang } from './fileOpGate'
import { readConfiguredModel } from './models/configuredModel'
import { lastClaudeModelOf } from '../core/history/conversation'
import { createPresenceRepush } from './worktreePresenceRepush'
import { createArchivedProfilesCache } from './archivedProfilesCache'
import {
  git,
  repoRoot,
  probeRepoRoot,
  gitDir,
  isCleanWorktree
} from '../core/worktrees/git'
import { readPushState } from '../core/worktrees/push'
import { t, isLang, type MessageKey } from '../core/i18n'
import { isStoredThemeId } from '../core/plugins/pluginThemes'
import type { LangPreference } from '../core/i18n'
import { pickInitialLang } from '../core/i18n/locale'
import { listJdks } from '../core/run/scan/jdkScanner'
import { listOutsidePythonInterpreters, listPythonInterpreters } from '../core/run/scan/pythonScanner'
import { hasPythonProject } from '../core/run/python'
import { listComposeServices } from './composeScanner'
import { listDotnetProjects } from '../core/run/scan/dotnetScanner'
import { loadRunConfigs, prepareLaunch } from '../core/run/prepare'
import { allowingJobCwds, orchRunConfigOf } from '../core/run/runConfigsFile'
import { executeLaunch } from '../core/run/execute'
import { agentDirOf, folderToOpen, resolveConsolePath, resolveExistingPath } from './run/resolveLink'
import { mediaAllowlist } from './media/allowlist'
import { admitProjectMedia } from './media/admit'
import { existsInProject } from './projectFileExists'
import { mediaKindOf } from '../core/files/media'
import { saveConfigsBatch } from '../core/run/saveConfigs'
import { planFileRun } from './run/runFile'
import { decideStart } from '../core/run/instances'
import { createGithubPrs } from './githubPrs'
import { registerHiggsfieldIpc } from './higgsfield'
import { registerKubeIpc } from './kube/ipc'
import { registerGitPanelIpc } from './git/ipc'
import { registerExplorerFolderIpc, explorerFolderRoot } from './explorerFolders'
import * as gitPanelReads from './git/reads'
import * as gitPanelWrites from '../core/git/writes'
import * as gitPanelRemotes from '../core/git/remotes'
import * as gitPanelRefWrites from './git/refWrites'
import * as gitPanelOperations from './git/operations'
import * as gitPanelStash from './git/stash'
import * as gitPanelHistory from './git/history'
import * as gitPanelRebase from './git/interactiveRebase'
import * as gitPanelSubmodules from './git/submodules'
import * as gitPanelFlow from './git/gitflow'
import { createKubeService } from './kube/service'
import { createRealKubeDeps, kubeEnv, kubectlDisplayPath } from './kube/runtime'
import { createClusterReads } from './kube/cluster'
import { createLiveWrites } from './kube/liveWrites'
import { createWatchRegistry } from './kube/clusterWatch'
import { createLogRegistry } from './kube/logStreams'
import { createShellRegistry } from './kube/shells'
import { createForwardRegistry, pickLocalPort, realPoke, realPortProbe, realAnyFreePort } from './kube/forwards'
import { createForwardPodWatch } from './kube/forwardPods'
import { nodePtyFactory } from '../core/sessions/nodePtyFactory'
import { kubectlBin } from '../core/kube/kubectl'
import { streamKubectl } from '../core/kube/stream'
import { redactKubectlStderr } from '../core/kube/redact'
import { createAccountUsage } from './accountUsage'
import { shellLine } from '../core/shellLine'
import { createPullRequest, readCommits } from '../core/github/prCreate'
import { fillFromCommits } from '../core/github/fill'

/** startOrchestration 이 배선에게 돌려주는 손잡이. index.ts 가 이것을 들고 있는다.
 *  **stop 은 동기다** — will-quit 에서 불리므로 비동기 정리는 프로세스가 끝나기 전에 완료될 보장이
 *  없다. onRolled 도 같은 이유로 void 를 돌려준다: 롤링의 send 탭은 동기이고, 그 자리에서 기다릴 수
 *  없다. orchEnv 는 두 롤링 코디네이터가 읽는 세 번째 값이다 — 롤로 띄우는 워커 세션에 astera CLI
 *  환경을 실어야 롤 뒤의 워커가 완료를 보고할 수 있다(claudeCoordinator.ts/codexCoordinator.ts 의 orchEnv dep).
 *
 *  **onRollState 도 롤링의 send 탭에서 부른다 — 그래서 역시 void 다.** `RollStateEvent` 를 통째로
 *  넘기고, 그 중 어떤 게시가 정지 에피소드의 시작인지 가르는 일과 정지 스냅샷을 남기는 일은
 *  `OrchRollTap` 이 한다(core/orchestration/exec/rollTap.ts 의 onRollState). 통째로 넘기는 이유는 둘이다:
 *  같은 정지가 'switching' 을 두 번 게시하므로 `reattach` 를 봐야 하고, 리셋 시각(`nextRetryAt`)은
 *  이 이벤트에만 있어 여기서 버리면 브리핑이 그것을 되찾을 방법이 없다.
 *
 *  **resumeText 는 두 롤링 코디네이터가 읽는 네 번째 값이다** — RollingDeps/CodexRollingDeps 의
 *  resumeText dep 구현이고, sessionId 로 열린 Job Dispatch 를 찾아 재개 packet 을 spec 파일에 적어
 *  넣은 뒤 그 자리에 쓸 한 줄을 돌려준다(core/orchestration/exec/resumePacket.ts). Job 워커가 아니면(그리고
 *  `tabFallback` 이 참이면) 탭 브리핑으로 저하한다 — 그 저하는 `tabResumeTextFor` 를 그대로 감쌀
 *  뿐이라 서버가 서 있을 때만 쓸 수 있는 자원(OrchState)에 기대지 않는다. **이 handle 자체가 서버가
 *  선 뒤에만 존재한다는 점은 그대로다** — `orchRef` 가 null 인 경우의 탭 폴백은 index.ts 가 별도로
 *  받는 `tabResumeTextFor` 참조로 처리한다(fix wave 최종, F1 —
 *  `OrchWiring.onTabResumeReady`). */
export interface OrchHandle {
  stop: () => void
  onRolled: (oldSessionId: string, newInfo: { id: string; accountId: string }) => void
  onRollState: (e: RollStateEvent) => void
  orchEnv: () => { cliPath: string; skillsPath: string; profileDir: string } | undefined
  resumeText: (sessionId: string, form: 'handover' | 'update', tabFallback: boolean) => Promise<string | null>
  /** Job Continuity: binds the provider's session id to the open Dispatch of that app session. */
  onNativeSession: (sessionId: string, nativeSessionId: string) => void
}

/** The index.ts side of wiring up agent orchestration. Starting the server and coordinator happens
 *  in this file — the two values the coordinator needs (spawnSession, busyState) are owned here, so
 *  moving that into index.ts would only create roundabout wiring. index.ts gets the same share as it
 *  does for any other subsystem: the log file and shutdown cleanup, plus — now — the rolling seam
 *  (onRolled), since index.ts is where rolling's own send tap lives. */
export interface OrchWiring {
  log: (message: string) => void
  /** Where `log` writes — userData/orchestration.log. **Handed over rather than rebuilt here** so the
   *  two never drift: the Jobs view names this file when it cannot reach the Host, and a path that
   *  points at nothing is worse than no path. */
  logPath: string
  /** Hands over the shutdown cleanup handle once the server is up. Called from will-quit — and it is
   *  synchronous: asynchronous cleanup may not finish before the process ends, and deleting the token
   *  file has to happen (OS permissions on the token file are the access control). */
  onStarted: (h: OrchHandle) => void
  /** fix wave 최종, F1: hands over the tab-briefing function (`tabResumeTextFor` below) once,
   *  unconditionally — called synchronously from inside `registerIpc`, not from `bootOrch`. That is the
   *  whole point of a separate callback: `onStarted`/`OrchHandle` exist only once the orchestration
   *  server has actually come up, but a plain tab session's briefing has nothing to do with that — it
   *  reads a transcript and git, not `OrchState`. Before this, index.ts's two rolling coordinators
   *  reached the tab fallback only through `orchRef?.resumeText`, so whenever the server was not up
   *  `orchRef` was null and Smart Resume was inert regardless of its own setting. index.ts stores the function this hands over separately from `orchRef` and calls it
   *  directly when `orchRef` is null. */
  onTabResumeReady: (fn: (sessionId: string, form: 'handover' | 'update') => Promise<string | null>) => void
  /** One turn into a chat session through index.ts's session driver — the scheduler's and Slack's
   *  (`sessionDriver.deliver`), so `astera sessions send` moves the adapter's turn state the way they
   *  do. Handed over rather than rebuilt here: a second driver is a second place for the seam's
   *  "a rejection means not sent" contract to drift. `by.person`: a person sent it (a Slack reply the Host relays, a
   *  person's `sessions send`), written marked as a person's (observe deferred fix round 2). */
  deliverChat: (sessionId: string, text: string, by?: { person: true }) => Promise<void>
  /** Hands index.ts the app's route to the Host for `agent-send` (`hostAcpSessions`), once registerIpc has built it: the
   *  scheduler's driver for an `agt_`/`acp_` session sends through it. Called before any schedule can fire. */
  onAgentSendReady?: (call: (cmd: 'agent-send', args: { id: string; text: string; by: 'schedule' | 'slack' }) => Promise<{ status: number; body: unknown }>) => void
  /** Hands index.ts the Host's word on whether a terminal session asks a person something (host/sessionAsks.ts), for what it
   *  types itself: a schedule, a Slack reply, a Codex roll's carry-on line. */
  onAsksReady?: (asks: Asks) => void
}

/** The index.ts side of the Astera Host (design §4). Its own wiring rather than a member of
 *  `OrchWiring`, because the Host is not an orchestration feature — the same reason `startHostClient`
 *  below sits outside `bootOrch`. The client is built in this file (it needs the profile directory,
 *  the app version and the spawn plan, all of which are here); index.ts takes the share it takes of
 *  every other subsystem, the log file and the shutdown cleanup. */
export interface HostWiring {
  /** userData/host-client.log — one file per subsystem, the same arrangement as rolling.log,
   *  slack.log and orchestration.log. The Host keeps host/host.log from its own end; this is the
   *  app's end of the same conversation. */
  log: (message: string) => void
  /** index.ts's roll fan-out, for a roll the Host made and pushed (S6 §3.4): what it costs this app —
   *  the renderer, the Work Unit fork, the scheduler, Slack and the desktop sink. hostRollView always
   *  passes `orchestration: false` (the Host rekeyed); `codex` adds the codex rollout watcher's
   *  re-register; `renderer: false` keeps a rekey whose new session the app did not adopt from the
   *  renderer (S6-17). Optional so a test wiring can omit it. */
  fanOutRollEvent?: (
    channel: 'session:rolled' | 'session:rollState',
    payload: unknown,
    opts: { orchestration: boolean; codex: boolean; renderer?: boolean }
  ) => void
  /** The app's one block registry, shared by both coordinators (index.ts). Exchanged with a Host that
   *  announces `blocks` (S6 D4, blockSync.ts). Optional so a test wiring can omit it. */
  blocks?: BlockRegistry
  /** What only this app sees of its sessions, told to a Host that records session events (plugin Phase 3,
   *  sessionSignals.ts): handed the Host client below, and every chat event of this app's adapters. Optional so a
   *  test wiring can omit it. */
  sessionSignals?: SessionSignalForwarder
  /** Hands index.ts the Host's agent terminal states as main last heard them (release step 7), once and unconditionally from
   *  inside `registerIpc`, which builds them: its desktop notifier titles an agent terminal by the name a person gave it
   *  (`agentTerminalNameOf`'s `customTitleOf`). Optional so a test wiring can omit it. */
  onAgentTerminalStates?: (states: Pick<AgentTerminalStates, 'stateOf'>) => void
  /** Hands index.ts the list of what needs a person (IDE-04), the same way: every roll state goes to it (fanOutRollEvent).
   *  Optional so a test wiring can omit it. */
  onNeeds?: (needs: Pick<Needs, 'rollState'>) => void
  /** The questions closed with Esc (IDE-04, declinedPrompts.ts), which index.ts feeds the hooks: told here of each session
   *  the Host gives back and of each that ends. Optional so a test wiring can omit it. */
  declined?: Pick<DeclinedPrompts, 'takenBack' | 'forget'>
  /** Hands over the shutdown handle once the client is built. Called from inside `registerIpc`, not
   *  from a boot path — the same shape as `OrchWiring.onTabResumeReady` — and read from will-quit.
   *  Not called at all when there is no Host bundle to talk to: there is then nothing to stop. */
  /** The two controls the app needs over its Host once the client is up: `stop` closes this side's
   *  socket and timers on quit, `retire` also asks the Host itself to leave — see client.ts. */
  onHostClientReady: (controls: {
    stop: () => Promise<void>
    retire: () => Promise<void>
    /** Whether the Host survives an installer replacing the app — see `host.survivesUpdate`. Read at
     *  install time, not at wiring time: the Host's runtime is resolved after this hands over. */
    survivesUpdate: () => boolean
  }) => void
}

/** 앱 자신이 명령을 부를 때의 호출자 id. **어떤 세션 id 와도 겹칠 수 없는 모양**이어야 한다 —
 *  handleCommand 는 caller.sessionId 가 Dispatch 를 가진 적이 있으면 워커로 보고 COORDINATOR_ONLY
 *  명령을 막는다. 겹치면 앱이 워커로 오인되어 Task 를 만들 수 없게 된다. 세션 id 는 randomUUID
 *  (core/sessions/manager.ts)이므로 콜론이 들어갈 자리가 없다. */
/** The most this will write for one dropped or pasted file. A prompt attachment is a screenshot or a
 *  document, not a disk image, and the cap is what keeps a stray drop from filling a disk. */
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024

/** How long sessions.list({ afterTakeBack: true }) waits for the Host's startup take back before answering anyway. */
const SESSIONS_TAKEN_BACK_WAIT_MS = 5000
/** How often an open plugin panel's plugin is checked against the Host's list, to catch one turned off from the CLI. */
const PANEL_WATCH_MS = 5000
const afterTakeBack = (opts: unknown): boolean =>
  typeof opts === 'object' && opts !== null && (opts as { afterTakeBack?: unknown }).afterTakeBack === true

// The same string core's handleCommand lets send the driving loop's own calls (APP_CALLER).
const UI_CALLER = APP_CALLER

/** http:/https:/mailto: 만 허용하는 스킴 화이트리스트. 통과하면 파싱된 URL 을 돌려준다 —
 *  new URL 은 탭·개행을 스스로 걷어내므로, 호출자는 원래 문자열이 아니라 이 반환값의
 *  toString() 을 써야 프로토콜을 확인한 바로 그 문자열이 OS 로 간다.
 *
 *  system.openExternal(아래)와 main/index.ts 의 setWindowOpenHandler/will-navigate 가드가 이 검사를
 *  공유한다 — 스킴 목록이 두 곳에서 따로 자라다 어긋나는 사고를 막기 위해서다. */
export function parseAllowedExternalUrl(url: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:')
    return null
  return parsed
}

/** Which CLI a live session is running, or null when that cannot be decided (the session is gone, or
 *  its account has been deleted while the tab stayed open).
 *
 *  usage.session picks its source with this — codex reads the rollout watcher, claude the statusLine
 *  capture file. Exported and taking its inputs as plain arguments for the same reason
 *  parseAllowedExternalUrl is: the handler itself cannot be reached without an electron harness, so
 *  the branching lives where a test can call it. */
/** 이 계정을 쓰고 있는 **살아 있는** 세션들의 제목. 비어 있으면 지워도 된다.
 *
 *  **왜 필요한가.** `AccountRegistry.remove` 는 세션을 보지 않고 지우고, `get` 은 없는 id 에
 *  던진다. 그래서 돌아가는 세션의 계정을 지우면 그 세션은 provider 도 못 알아내고, 한도에 걸렸을 때
 *  롤도 못 한다 — 직전 브랜치들이 그 실패를 견디는 코드를 여러 겹 넣어야 했던 원인이 이것이다.
 *  견디게 만드는 것보다 **애초에 못 지우게 하는 것**이 옳다.
 *
 *  **현재 계정만 보지 않고 롤링 체인 전체를 본다.** 계정 둘인 체인이 a1 에서 돌고 있을 때 a2 를
 *  지우면 지금은 아무 일도 없지만, a1 이 한도에 걸리는 순간 갈아탈 곳이 사라져 롤이 중단된다. 그
 *  경우를 견디는 코드가 이미 있지만(중단 뒤 재예약), 사용자가 막을 수 있었던 실패를 굳이 겪을 이유가
 *  없다. 그래서 대기 계정도 차단 사유이고, 메시지가 그 사실을 말해야 한다("이 세션의 대기 계정").
 *
 *  종료된 세션은 세지 않는다 — 그 계정을 붙잡고 있지 않다.
 *
 *  핸들러가 아니라 여기 순수 함수로 두는 이유는 `providerOfSession` 과 같다: 핸들러는 electron
 *  하네스 없이는 닿을 수 없으므로, 판단은 테스트가 부를 수 있는 자리에 둔다. */
export function accountRemovalBlockers(
  accountId: string,
  sessions: readonly Pick<SessionInfo, 'accountId' | 'rollAccountIds' | 'status' | 'title'>[]
): string[] {
  return sessions
    .filter(
      (s) =>
        s.status !== 'exited' &&
        (s.accountId === accountId || (s.rollAccountIds ?? []).includes(accountId))
    )
    .map((s) => s.title)
}

export function providerOfSession(
  sessionId: string,
  sessions: readonly Pick<SessionInfo, 'id' | 'accountId'>[],
  getAccount: (id: string) => Account
): Provider | null {
  const s = sessions.find((x) => x.id === sessionId)
  if (!s) return null
  try {
    return providerOf(getAccount(s.accountId))
  } catch {
    return null // the account is gone — core.accounts.get throws, and the 3-second poll must not
  }
}

/**
 * Which rolling coordinator a session's account routes to, or `null` when the account is gone.
 * `spawnSession`'s own registration forks on `providerOf(account) === 'codex'` because it always has
 * the `Account` in hand; reattaching a session after a Host restart only has the id, so this wraps
 * `providerOfSession`'s lookup — and, unlike a caller that folds a `null` provider into its `else`
 * branch, keeps "the account is gone" as its own outcome rather than defaulting to `'rolling'`, which
 * would register a resurrected codex session with the wrong coordinator.
 *
 * A pure function for the same reason `providerOfSession` is one: the decision is unreachable by a
 * test where the reattach wiring itself sits (an electron-only closure inside `registerIpc`).
 */
export function rollCoordinatorForSession(
  sessionId: string,
  sessions: readonly Pick<SessionInfo, 'id' | 'accountId'>[],
  getAccount: (id: string) => Account
): 'rolling' | 'codexRolling' | null {
  const provider = providerOfSession(sessionId, sessions, getAccount)
  if (provider === null) return null
  return provider === 'codex' ? 'codexRolling' : 'rolling'
}

/**
 * design F5 fix round 1 (Critical 1): what a confirmed bypass retry has to re-register, now that the
 * first exit — no longer swallowed — has already run `onSessionExit` in full by the time a person
 * finishes reading the confirm dialog: the rolling chain disposed, the scheduler entry disposed,
 * Slack's delayed exit notice posted and its record deleted. The retry brings the session's *id* back
 * alive; nothing re-arms any of the three on its own.
 *
 * Pure, for the same reason `rollCoordinatorForSession` is: `chat.retryWithBypass`'s handler is an
 * Electron-only closure `registerIpc` cannot be exercised without, so the decision has to be
 * extractable to be testable at all. `provider` is `null` when the account could not be resolved (it
 * was removed while the dialog sat open) — schedule and rolling both need it and are refused; Slack
 * does not, and is judged from `info` alone.
 */
export function retryRegistrationsFor(
  info: Pick<SessionInfo, 'schedule' | 'slackNotify' | 'rollAccountIds'>,
  provider: Provider | null
): { schedule: boolean; slack: boolean; rolling: 'rolling' | 'codexRolling' | null } {
  return {
    schedule: info.schedule !== undefined && provider !== null,
    slack: info.slackNotify === true,
    rolling:
      provider !== null && (info.rollAccountIds?.length ?? 0) >= 1
        ? provider === 'codex'
          ? 'codexRolling'
          : 'rolling'
        : null
  }
}

/** What the Host could be got to say about the sessions that outlived the app. Three answers, and
 *  the difference between the last two is the difference between a stalled Job and two agents in one
 *  worktree — see `OrchestrationStore.load`'s own argument for the whole reasoning. */
export type SessionsTakenBack = ReattachResult | 'unknown' | null

/** The shape the app's own boot cleanup wants — `staleSpecFiles` and `dispatchesHeldOnlyByReport` —
 *  from the shape `startHostClient` produces. **No longer what the restart cleanup inside
 *  `OrchestrationStore.load` is judged against**: that runs in the Host now, against its own
 *  registry, where the middle answer cannot arise (design §6). Trivial, and a named function with
 *  tests anyway: this is the exact place the three answers could quietly become two, and that
 *  collapse is the duplicate-agent bug. */
/** Whether a session with this id is running in this app, a chat included (2026-10-13, spec E5): the loop's
 *  `sessionAlive`, which a Run's external coordinator is judged by. The caller passes the terminal and chat lists
 *  together (`allSessions`). */
export function liveSessionIn(sessions: readonly SessionInfo[], id: string): boolean {
  return sessions.some((x) => x.id === id && x.status !== 'exited')
}

export function liveWorkersFor(taken: SessionsTakenBack): ReadonlySet<string> | 'unknown' | undefined {
  if (taken === null) return undefined
  if (taken === 'unknown') return 'unknown'
  return new Set(taken.sessions)
}

/** What `startHostClient`'s outer catch settles `hostSessionsTakenBack` with when the whole chain
 *  fails outright, rather than through the reattach path above that already produces all three
 *  answers. Trivial, and a named function with tests anyway, for the same reason `liveWorkersFor` is:
 *  this is the one place `null` and `'unknown'` could quietly swap, and swapping them either closes a
 *  Dispatch whose worker is still running, or leaves one open forever.
 *
 *  `sawPeer` is `hostClient?.sawPeer()`: `false` when nothing in this attempt ever got as far as a
 *  peer answering — a throw in `hostAddress` or `retireOlderHosts`, both of which run before
 *  `HostClient` is even constructed — and that is the deterministic no-Host case a missing
 *  `out/main/host.js` already settles `null` for. `true` once a peer was seen — a throw in
 *  `createHostPtyFactory` or the trailing `onHostClientReady` wiring, both after `client.start()` — a
 *  Host may already be holding sessions this app never took back, and `null` there would have the
 *  restart cleanup write off a Dispatch whose worker is alive. */
export function sessionsTakenBackOnFailure(sawPeer: boolean): SessionsTakenBack {
  return sawPeer ? 'unknown' : null
}

/** What a completed handshake means for the ptys this app already had — the decision behind the
 *  `onConnect` wiring in `startHostClient`, hoisted here for the same reason `liveWorkersFor` is:
 *  the wiring itself is an electron-only closure no test can reach, and getting this wrong is the
 *  duplicate-agent bug from the other direction.
 *
 *  `held` is the identity of the Host this app's ptys live in, from the previous `hello`, or null
 *  before there has been one. `answered` is the identity in the `hello` that just arrived. Both are
 *  `${pid}@${startedAt}`, which is what makes them comparable: a pid alone repeats when a Host dies
 *  and its successor is given the same one, and `startedAt` alone is only a timestamp.
 *
 *  - `'first'` — nothing was held, so this is the app's first handshake and the startup chain is
 *    waiting on it. Sweeping again on it would run the same sweep twice.
 *  - `'same-host'` — the process that holds this app's ptys is back. Their handles ended when the
 *    socket dropped, but the processes did not, so the app takes them back by id (design §11).
 *  - `'other-host'` — a different process answered, so the Host that held them really did die and
 *    took them with it. Its successor's registry is empty and there is nothing to adopt. */
export function hostHandshakeMeans(held: string | null, answered: string): 'first' | 'same-host' | 'other-host' {
  if (held === null) return 'first'
  return held === answered ? 'same-host' : 'other-host'
}

/** What the Info tab's Host row reports the Host is holding, read off a `pty-listed` and a
 *  `proc-listed` reply. Hoisted out of the ipc handler for the usual reason in this file: the handler
 *  is an electron-only closure no test can reach.
 *
 *  **Runs are counted, on the same footing as the other two.** What decides it is not what a run is
 *  but what happens to one when the app quits, and `RunManager.stopAppOwned` skips every pty that
 *  outlives the app — so a Host-held run keeps running just as a session does. Leaving it out let
 *  the row tell someone whose held work is a long build or a dev server that nothing of theirs was
 *  protected, which is the one wrong answer this row must not give.
 *
 *  Two things are still not counted:
 *
 *  - **An exited pty.** The Host keeps one for its replay buffer, so it is in the list, but nothing
 *    about it survives closing the app — which is the only question this row answers.
 *  - **A pty with no note.** The reattach sweep kills that one rather than leave it ownerless, so
 *    counting it would report as held something the app is about to end.
 *
 *  Zero is a real answer, and the one a Host that has just started gives. It is only ever reached
 *  from entries the Host actually sent: a Host that has not answered is reported as nothing at all
 *  by the caller, never as this.
 *
 *  `procEntries` has no default: both callers (`maybeReplace`, and the `host.holdings` handler) must
 *  say explicitly what they are passing — `[]` for a Host that does not speak procs or did not
 *  answer, the real list otherwise — rather than one of them silently falling back to a default that
 *  reads as "no line processes" when it may only mean "not asked". */
export function hostHoldings(entries: PtyEntry[], procEntries: PtyEntry[]): HostHoldings {
  let sessions = 0
  let terminals = 0
  let runs = 0
  let chats = 0
  for (const e of entries) {
    if (!e.alive || !e.meta) continue
    // An agent terminal session the Host started (S5b) is a session to the person, and outlives the app as one does
    if (e.meta.kind === 'session' || e.meta.kind === 'agent') sessions += 1
    else if (e.meta.kind === 'terminal') terminals += 1
    else if (e.meta.kind === 'run') runs += 1
  }
  for (const e of procEntries) if (e.alive && e.meta?.kind === 'chat') chats += 1
  return { sessions, terminals, runs, chats }
}

/** Whether the Host should be replaced *now*. Four gates, and every one has to open:
 *
 *  - a reason: `outdated`, there is a newer build to run (`HostStatus.outdated`), or
 *    `runtimeIncomplete`, the runtime it runs from is missing files and could not be repaired while
 *    it holds them (docs/2026-09-22-host-unresponsive-recovery-design.md F6). The second is the more
 *    urgent of the two — that Host is one spawn away from stalling for good — but it earns the same
 *    treatment, because replacing it early still costs somebody their sessions.
 *  - `holdings` all zero — replacing costs nobody anything. **`null` is not zero**: it is the Host not
 *    answering the list in time, and a Host too slow to enumerate twelve terminals is not one to
 *    retire on the assumption it had none. The same distinction `host.holdings` and the restart
 *    cleanup already draw.
 *  - not `inFlight` — one replacement at a time; a Run tearing down its tree sends a burst of
 *    `pty-exit`s, and each of them asks this question.
 *  - not `quitting` — the app is on its way out, and `will-quit` is the one that decides what
 *    happens to the Host's ptys then.
 *
 *  Hoisted out of the wiring for the usual reason in this file: the wiring is an electron-only
 *  closure no test can reach, and this is the rule that ends a process. */
export function hostReplaceDue(a: {
  outdated: boolean
  runtimeIncomplete: boolean
  holdings: HostHoldings | null
  inFlight: boolean
  quitting: boolean
}): boolean {
  if ((!a.outdated && !a.runtimeIncomplete) || a.inFlight || a.quitting) return false
  if (a.holdings === null) return false
  return a.holdings.sessions === 0 && a.holdings.terminals === 0 && a.holdings.runs === 0 && a.holdings.chats === 0
}

/**
 * The line `replaceHost` logs once its ready wait is over (Host S2 fix round 2, N2).
 *
 * **A Host that is still leaving is not a replacement that failed.** A retired Host first waits up to
 * SPAWN_DEADLINE_MS for spawns it already took, and keeps its address the whole time (`leave()` in
 * host/index.ts); on win32 no new Host can bind the pipe name until it has closed. So the app's
 * ready wait can run out while the old Host (`oldPid`) is still alive, and the client's own cycle
 * reaches the new Host at a later attempt. Saying "did not come up" then sends a person looking for
 * a failure that is not there. `oldAlive` is the caller's check on that pid.
 */
export function replacementLogLine(a: {
  now: { connected: boolean; hostVersion: string | null; pid: number | null; problem: string | null }
  oldPid: number | null
  oldAlive: boolean
}): string {
  if (a.now.connected) return `host: replaced — now Host ${a.now.hostVersion} (pid ${a.now.pid})`
  if (a.oldPid !== null && a.oldAlive)
    return `host: the old Host (pid ${a.oldPid}) is still leaving and holds the address — the replacement is retried once it has gone`
  return `host: the replacement did not come up: ${a.now.problem ?? 'no answer'}`
}

/**
 * The schedule a session taken back from the Host should be re-armed with, or null when there is
 * none to find. `spawnSession` registers one right after `core.sessions.spawn`; nothing did it for an
 * adopted session, so a scheduled session came back from a restart with no schedule, no warning, and
 * no way to get it back short of ending the conversation that survived and reopening it from history.
 *
 * **Read from the scheduler's own store rather than carried in the Host's note.** The note can be
 * patched now (`pty-note`), but nothing would patch this one: `scheduler.disable` deletes from the
 * store, and a note nobody thought to clear there would revive a schedule the person turned off. The
 * store is the fresher truth, and the note is only ever asked for the *key* to read it under.
 *
 * **The store is keyed by the conversation's own session id, not by the app's** (SchedulerConfigStore:
 * "Key = claude session id"). That key is still reachable after a restart for the same reason design
 * §10 gives for keeping the app session id: either the session was started as a resume and carries the
 * key as `resumeSessionId`, or it was learned while the session ran and written down somewhere named
 * after the app session id, which adoption keeps. `learnedSessionId` is that second source, and which
 * file it came out of is the caller's business: for claude the statusLine payload the CLI writes into
 * the profile — the same place `SchedulerCoordinator.learnKey` reads, so this is that lookup run once
 * rather than a second way of doing it — and for codex, which writes no statusLine at all, the id its
 * rollout watcher mapped and left in the Host's note.
 *
 * Null when neither source knows the conversation: a claude session whose capture file is gone, or a
 * codex one whose rollout the scan had not mapped before the app went down. Then there is no schedule
 * to re-arm, stated rather than guessed at.
 *
 * A pure function for the same reason `rollCoordinatorForSession` is one: the wiring is an
 * electron-only closure inside `registerIpc`, and this is the exact place the app session id could be
 * used as the key by mistake, which would silently find nothing for every session.
 */
export function scheduleForAdoptedSession(
  info: { id: string; resumeSessionId?: string },
  learnedSessionId: string | null,
  stored: (key: string) => ScheduleConfig | null
): ScheduleConfig | null {
  const key = info.resumeSessionId ?? learnedSessionId
  if (!key) return null
  return stored(key)
}

// Moved to core with the watcher (Slack in the Host P13): the Host registers from the same note.
export { codexRolloutFromNote }

/**
 * The running chat session already on a protocol thread, if there is one. One `codex app-server` per
 * thread: two processes resuming the same thread would both append to the one rollout, and the second
 * would silently overwrite what the first is in the middle of writing.
 *
 * The terminal side has the same rule and its own index for it (`codexRolling.findLiveByCodexSession`,
 * which the resume path consults before spawning); a chat session is not in that index, so its own
 * check is this list scan. Pure, and separate from the spawn closure, for the same reason
 * `codexRolloutFromNote` above is.
 */
export function liveChatOnThread(threadId: string, sessions: SessionInfo[]): SessionInfo | null {
  return sessions.find((s) => s.status === 'running' && s.threadId === threadId) ?? null
}

/**
 * Whether a claude chat session's stored transcript survives a `ready`. A `ready` naming a new thread
 * is a `/clear`, whose file does not exist yet, so the old one goes. One naming the thread the file
 * already belongs to is a resumed session coming up: its file was found at spawn so the conversation
 * view could read it from its first look, and dropping it would put that view back to "no record yet"
 * until the lookup lands again. Claude names a transcript `<session id>.jsonl`, which is what ties the
 * two. Pure for the same reason as `liveChatOnThread`.
 */
export function keepsChatTranscriptOnReady(stored: string | undefined, threadId: string): boolean {
  return stored !== undefined && path.basename(stored) === `${threadId}.jsonl`
}

export { coordinatorBriefName, staleSpecFiles } from '../core/orchestration/exec/specFiles'

/**
 * 사이드바 히스토리 재개가 백지 재개로 갈지 정한다. `SPEC §11.5` 가 `--resume` 발원지로 꼽은 셋
 * 중 세 번째 자리이고, 앞의 둘(`claudeCoordinator.ts`·`codexCoordinator.ts` 의 `roll()`)이 쓰는 규칙과 같다.
 *
 * **판정을 `spawnSession` 안에 두지 않는 이유는 위 세 헬퍼와 같다** — 그 함수는 `registerIpc` 안의
 * 클로저라 electron 하네스 없이는 테스트가 닿을 수 없다.
 *
 * - `briefing` 이 null 이면 백지로 가지 않는다. **계획의 지배 제약이다** — 브리핑을 못 만들었는데
 *   대화까지 버리면 새 세션에 남는 것이 없다.
 * - codex 는 이 줄을 argv 로 싣고 `sanitizeResumePrompt` 가 `["&|<>^%]` 와 연속 공백을 지운다.
 *   그 변환에 걸리는 경로면 포인터가 없는 파일을 가리키게 되는데 **백지 세션에는 돌아갈 대화도
 *   없다** — 그래서 백지를 포기한다(`codexCoordinator.ts` 의 fix wave 7, finding 2 와 같은 판단).
 *   `mangled` 를 따로 돌리는 것은 그 거부가 로그 없이 영구화되지 않게 하기 위해서다(같은 파일의 F6).
 * - claude 는 그 sanitizer 를 지나지 않으므로 같은 경로에서도 백지로 간다.
 */
export function historyResumePlan(a: {
  strategy: ResumeStrategy
  provider: Provider
  briefing: string | null
}): { blankSlate: boolean; initialPrompt?: string; mangled: boolean } {
  if (a.strategy !== 'smart' || a.briefing === null) return { blankSlate: false, mangled: false }
  if (a.provider !== 'codex') return { blankSlate: true, initialPrompt: a.briefing, mangled: false }
  const safe = argvSafePointer(a.briefing)
  if (safe === null) return { blankSlate: false, mangled: true }
  return { blankSlate: true, initialPrompt: safe, mangled: false }
}

/**
 * Whether a session exit should forget its attention verdict (core/sessions/attention.ts), and does so.
 *
 * **Not on a lost-sight exit** (`PTY_LOST_SIGHT_EXIT_CODE`): that code means the app lost its pty
 * handle, not that the session ended — the Host keeps running it, and no hook event arrives again
 * until the next tool call. Forgetting here would silently drop a `waiting` banner while a permission
 * prompt is still on screen through the reconnect. slack.ts's `handleExit` guards the identical case
 * for the identical reason, and this reads the same field it does.
 *
 * A pure function for the same reason `historyResumePlan` above it is: the real call sits inside
 * `registerIpc`'s `onExit` closure, unreachable without an Electron harness.
 */
export function forgetAttentionOnExit(
  attention: Pick<AttentionState, 'forget'> | undefined,
  sessionId: string,
  exitCode: number
): void {
  if (exitCode === PTY_LOST_SIGHT_EXIT_CODE) return
  attention?.forget(sessionId)
}

/**
 * Whether a session exit should close its conversation window (main/conversation.ts), and does so.
 *
 * Same guard, and the same reason, as `forgetAttentionOnExit` just above: a lost-sight exit means the
 * app only lost its pty handle, not that the session ended — the Host keeps running it and the view
 * stays correct straight through the reconnect. Closing the conversation here would drop a window a
 * person still has open, for no reason.
 *
 * A pure function for the same reason `forgetAttentionOnExit` is one: the real call sits inside
 * `registerIpc`'s `onExit` closure, unreachable without an Electron harness.
 */
export function closeConversationOnExit(
  sessions: Pick<ConversationSessions, 'close'> | undefined,
  sessionId: string,
  exitCode: number
): void {
  if (exitCode === PTY_LOST_SIGHT_EXIT_CODE) return
  sessions?.close(sessionId)
}

/**
 * One session's attention verdict, read once rather than waited for. The conversation view's IPC
 * surface (core/types.ts's `conversation`) is otherwise push-only — 'conversation:attention' fires
 * only on a change — so a session already `waiting` (or `working`) when its conversation pane
 * mounts would read `idle` until the next change, and a `waiting` session's next change is the
 * answer to the very prompt the pane exists to surface. This is what the pane calls once on mount,
 * before it subscribes to the push stream.
 *
 * A pure function for the same reason `forgetAttentionOnExit` above is one: the real call sits
 * inside `registerIpc`'s handler registration, unreachable without an Electron harness.
 */
export function conversationAttentionOf(attention: Pick<AttentionState, 'get'>, sessionId: string): Attention {
  return attention.get(sessionId)
}

export function registerIpc(
  core: Core,
  win: BrowserWindow,
  /** The one attention verdict (core/sessions/attention.ts). Built in index.ts alongside `desktop` and handed
   *  the same instance — forgetting a session's verdict on exit, and pushing every change through
   *  `conversation:attention`, both read it. Required, not optional, and placed ahead of
   *  every optional parameter below (TypeScript refuses a required parameter after an optional one) —
   *  deliberately: dropping `attention` from index.ts's call used to compile silently and leave the
   *  feature dark (`forget` never called, and before that, the whole desktop sink dead), which no test
   *  caught either, since `registerIpc` cannot be exercised without a full Electron harness. Requiring
   *  it turns that specific mistake into a type error at the one real call site. */
  attention: AttentionState,
  /** The waiting-tool-call capture (core/sessions/pendingPrompt.ts). Required for the same reason `attention` is:
   *  dropping it from index.ts's call must be a type error, not a dark feature. */
  pendingPrompt: PendingPromptState,
  rolling?: RollingCoordinator,
  slack?: {
    notifier: SlackNotifier
    store: SlackConfigStore
    /** Who owns Slack (Slack in the Host, P4, P5): this app's notifier hears its inputs only while
     *  `local()`, a settings save is applied by the owner (`configChanged`), and while a Host owns Slack
     *  the events only this app sees are forwarded to it. */
    ownership: SlackOwnership
  }, // Slack notifications
  codexRolling?: CodexRollingCoordinator, // Codex rolling
  scheduler?: SchedulerCoordinator, // session scheduler
  codexRollout?: CodexRolloutWatcher, // codex rollout watcher — turn completion and usage
  orchWiring?: OrchWiring, // agent orchestration
  onLangChanged?: () => void, // rebuilds anything (the tray menu) built with a fixed language
  /** Hands the Work Unit collector's "this session is a continuation" notification over to index.ts,
   *  once and unconditionally — the same shape as `OrchWiring.onTabResumeReady`, and for the same
   *  reason: the value lives in this file (the collector is built here, with the session list and the
   *  store it needs), but one of its callers is a tap that only index.ts owns — the rolling
   *  coordinators' `send`, where `session:rolled` arrives. Without this, a session respawned by a
   *  usage-limit roll reaches the collector as a session it has never seen, and an unseen session is
   *  read from byte 0 — which for a `--resume` is the entire replayed conversation (스펙 §16.1).
   *
   *  `transcriptPath` is optional because the claude roll does not know it yet; see the collector's
   *  `onSessionForked`. Doing nothing when the feature is off is the notification's own contract, so
   *  index.ts calls this without consulting the toggle.
   *
   *  `oldSessionId` is how a roll's two taps (index.ts's `session:rolled` handlers) hand over the
   *  killed session's id, so the collector can re-key that session's still-`active` unit onto the
   *  resumed one instead of leaving it for the exit that follows to interrupt (Important 3 — a usage
   *  limit is not a completion). History resume does not have — and must not pass — one; see
   *  `onSessionForked`'s own doc for why. */
  onWorkUnitForkReady?: (
    notify: (newSessionId: string, transcriptPath?: string, oldSessionId?: string, hostRoll?: boolean) => void
  ) => void,
  /** The desktop notification sink. It is built in index.ts (it needs the BrowserWindow for both
   *  focus and the click), but the renderer's "this session is on screen" push arrives as IPC, which
   *  lives here — so the instance travels in rather than the state travelling out. */
  desktop?: DesktopNotifier,
  /** Which guest is which session's agent browser. Built in index.ts because installPreviewGuards
   *  (called there, before this) asks it on every will-navigate; the register/unregister IPC that
   *  fills it lives here. Optional so the existing harnesses keep compiling; a missing one is built. */
  agentGuestsIn?: AgentGuestRegistry<WebContents>,
  /** index.ts's share of the Astera Host — see HostWiring. */
  hostWiring?: HostWiring,
  /** Plugin panel guests (ADR-008), built in index.ts beside agentGuests: its attach guard asks them. A missing one is
   *  built, as agentGuests is. */
  panelGuestsIn?: PanelGuests,
  /** Remote preview guests (remote preview design §7.5), built in index.ts beside agentGuests: its navigation guard
   *  asks them. A missing one is built, as agentGuests is. */
  remoteGuestsIn?: RemoteGuests
): void {
  const agentGuests = agentGuestsIn ?? new AgentGuestRegistry<WebContents>((id) => webContents.fromId(id))
  // 재생 데이터는 렌더러가 귀를 열 때까지 게이트가 붙잡는다. `webContents.send` 는 들을 사람이
  // 없으면 그냥 버리고, 하필 그 순간이 부팅 직후다 — Host 에서 세션을 되찾아 ring buffer 를
  // 돌려받는 일이 앱이 켜진 지 130ms 만에 끝난다(rendererGate.ts 가 그 측정과 증상을 적어 둔다).
  const gate = createRendererGate((channel, payload) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  })
  const send = (channel: string, payload: unknown): void => gate.send(channel, payload)
  // Where a folder or file dialog opens when its caller names no folder (dialogStartFolder.ts).
  const dialogStart = createDialogStartFolder(path.join(app.getPath('userData'), 'dialog-start.json'))
  // 렌더러가 `sessionBus.init()` 으로 채널에 리스너를 건 직후 보내 온다. 페이지 로드 이벤트가
  // 아니라 렌더러 자신의 신고인 것은, 붙잡은 것을 푸는 조건이 "문서가 다 떴다" 가 아니라
  // "이 출력을 받을 리스너가 실제로 걸렸다" 이기 때문이다. 리로드하면 다시 온다.
  //
  // **신고가 끝내 오지 않아도 게이트는 열린다.** 이것이 없으면 이 수정은 고치려던 것보다 나쁜
  // 것을 만든다: 렌더러가 번들을 못 읽거나 죽어서 신고를 못 하면 세션 출력이 통째로, 영구히
  // 막힌다. 시간이 지나면 스스로 열어 최악의 경우에도 고치기 전의 동작 — 그 구간만큼의 유실 —
  // 으로 돌아가게 한다. 15초는 TerminalView 의 로딩 오버레이가 쓰는 것과 같은 값이고, 이유도
  // 같다: 그 안에 렌더러가 뜨지 못했다면 기다려서 나아질 상황이 아니다.
  //
  // 푼 양은 붙잡은 것이 있을 때만 남긴다. 평소 실행에서는 0 이라 로그가 늘 비어 있고, 줄이
  // 하나 찍혔다는 것 자체가 "이번 부팅은 Host 에서 세션을 되찾아 왔고 그 재생을 건져 냈다" 는
  // 뜻이 된다 — 이 경로가 실제로 일했는지 확인할 곳이 그 줄 말고는 없다.
  const openGate = (why: string): void => {
    const { count, chars } = gate.open()
    if (count > 0) hostWiring?.log(`renderer gate: released ${count} held chunk(s), ${chars} chars (${why})`)
  }
  const readyFailsafe = setTimeout(() => {
    hostWiring?.log('renderer never reported ready — releasing the held session output')
    openGate('failsafe')
  }, 15_000)
  ipcMain.on('system.rendererReady', () => {
    clearTimeout(readyFailsafe)
    openGate('renderer ready')
  })
  /** Every session this app holds, pty and chat alike. A chat session lives in its own manager
   *  (core.chat) but is a SessionInfo with a real accountId and cwd like any other, so every lookup
   *  that resolves a session id to its account, provider or folder has to look in both — otherwise a
   *  chat session has no provider (no model line, no usage chips), no cwd (no `@` files) and no
   *  account (no slash commands), while answering perfectly well on its own pane.
   *  Built fresh per call, exactly as the `core.sessions.list()` calls it replaces were: both managers
   *  already return copies, and the callers are user-paced. */
  const allSessions = (): SessionInfo[] => [...core.sessions.list(), ...core.chat.list()]

  // The conversation view: one follow per open session, polling only while at least one is open (see
  // conversation.ts's own doc). transcriptPathFor reads the same statusLine payload claudeCoordinator.ts,
  // scheduler.ts and slack.ts already read for a claude session's transcript path, and answers null for
  // a codex one exactly the way it answers null for a claude session with no status line yet — codex
  // never writes one, so this needs no provider branch of its own. A claude *chat* session writes no
  // statusline either (Task 4), so its transcript is found the same way a codex chat session's rollout
  // is — registered by id as the chat subscriber below learns it — rather than through that payload.
  /** How many file rows the composer's `@` menu shows. More than a screenful is not a menu. */
  const CONVERSATION_FILE_MATCHES = 30
  const fileIndex = createFileIndex()
  // A claude chat session's transcript path, keyed by the app session id (not the CLI's own threadId) —
  // filled by the chat subscriber's `ready`/`status` branches below once history's by-id lookup finds
  // the file, and read by `sourceFor` immediately after. Beside codexRollout in spirit: both are "where
  // a chat session's transcript lives", just registered through a different mechanism per CLI (codex
  // names its own rollout path on `ready`; claude's file is found by session id instead).
  const chatTranscripts = new Map<string, string>()
  /** The status-bar figures a claude chat session has reported about itself. A pty session has a
   *  statusLine capture to read these off; the chat transport never plants one (`ASTERA_STATUSLINE_OUT`
   *  is set by the pty manager alone), so they are kept here as the events carry them. Held beside
   *  `chatTranscripts` and dropped with it on exit, for the same reason: both are per-session facts that
   *  arrive on the event stream and are asked for later, by a handler that cannot wait for an event. */
  const chatUsage = new Map<
    string,
    { context: ChatContextUsage | null; limits: RateLimitInfo['windows'] }
  >()
  const rememberChatUsage = (
    sessionId: string,
    patch: Partial<{ context: ChatContextUsage | null; limits: RateLimitInfo['windows'] }>
  ): void => {
    const prev = chatUsage.get(sessionId) ?? { context: null, limits: null }
    chatUsage.set(sessionId, { ...prev, ...patch })
  }
  const conversationSessions = createConversationSessions({
    // A claude chat session's transcript first — it is already known by the time this is asked, so no
    // disk probe is needed here. Then claude's statusline-based route (a terminal claude session, or a
    // codex chat session's `ready` has not yet run), then the codex rollout. Neither of the latter two
    // answering is ordinary, not an error: a session that has only just started has written nothing to
    // point at yet.
    sourceFor: async (sessionId) => {
      const chatTranscript = chatTranscripts.get(sessionId)
      if (chatTranscript) return { path: chatTranscript, format: 'claude' }
      const transcript = await transcriptPathFor(sessionId, {
        readStatusPayload: (id) => core.statusLinePayload(id)
      })
      if (transcript !== null) return { path: transcript, format: 'claude' }
      const rollout = codexRollout?.rolloutPathFor(sessionId) ?? null
      return rollout === null ? null : { path: rollout, format: 'codex' }
    },
    emit: (sessionId, turns, restarted) => send('conversation:append', { sessionId, turns, restarted })
  })
  // Every attention change, for every session — unlike conversation:append this is not gated on an
  // open conversation. It is the same per-session verdict the desktop notifier already reads.
  attention.subscribe((sessionId, value) => send('conversation:attention', { sessionId, value }))
  // S5b Task 8: the Host's agent terminal sessions' state, as it pushes it (`agent-terminal-state`), to the renderer and
  // to the attention verdict above, whose move into waiting is the desktop notification. Fed by the Host wiring below.
  const agentTerminalStates = createAgentTerminalStates({ attention, send, log: (m) => hostWiring?.log(`host: ${m}`) })
  // IDE-04: the Host's word on a terminal session's wait, where the app cannot see it itself (`session-attention`)
  const sessionAttention = createSessionAttention({ attention, log: (m) => hostWiring?.log(`host: ${m}`) })
  /** What a waiting terminal session asks, for the Jobs view and the list of what needs a person. */
  const sessionWaitKind = waitKindOf({
    pendingTool: (id) => pendingPrompt.get(id)?.tool,
    hostPrompt: (id) => sessionAttention.promptOf(id),
    agentPrompt: (id) => agentTerminalStates.stateOf(id)?.prompt ?? null
  })
  /** What a waiting session asks and what about, for the same list: a chat by its open card, a terminal by the call held. */
  const waitOfSession = (id: string): { ask: NeedsPersonKind; detail?: string } => {
    const request = core.chat.state(id)?.request
    const detail = request
      ? request.kind === 'question'
        ? request.form.questions[0]?.question
        : request.about.lines[0]?.split('\n')[0]
      : ((p) => (p ? promptDetailOf(p.tool, p.input) : undefined))(pendingPrompt.get(id))
    const ask = request ? (request.kind === 'question' ? 'question' : 'permission') : (sessionWaitKind(id) ?? 'input')
    return { ask, ...(detail !== undefined ? { detail } : {}) }
  }
  // Release step 7: index.ts's desktop notifier titles an agent terminal by the name a person gave it, as main last heard it
  hostWiring?.onAgentTerminalStates?.(agentTerminalStates)
  // Release step 5: where the Host last said each agent chat session (`acp_`) stands, and the scheduler's feed from it. Built
  // below, with the scheduler; the schedule IPC reads its `stateOf`.
  let acpScheduleFeed: ReturnType<typeof createAcpScheduleFeed> | null = null
  /** The agent terminals as the in-use verdict reads them: titled by their tabs' names, which a person finds them by. */
  const agentTerminalUsers = () =>
    core.terminal.agentList().map((a) => ({
      ...a,
      title: agentTerminalNameOf(a.id, {
        agentOf: (x) => core.terminal.agentOf(x),
        customTitleOf: (x) => agentTerminalStates.stateOf(x)?.customTitle
      })
    }))
  pendingPrompt.subscribe((sessionId, prompt) => send('conversation:pendingPrompt', { sessionId, prompt }))
  // A renderer reload leaves every open conversation with nobody watching it — the same kind of gap
  // the preview.registerAgentGuest handler's own 'destroyed' listener exists for below, just with a
  // different signal: a guest `<webview>` is torn down with the DOM a reload replaces, so 'destroyed'
  // fires for it, but the main window's own WebContents survives a reload — nothing there is ever
  // destroyed.
  //
  // **'did-start-navigation', not 'will-navigate' or 'did-finish-load'.** 'will-navigate' is not a
  // substitute: it does not fire for `webContents.reload()` at all, which is how this window actually
  // reloads. 'did-finish-load' does fire, but too late — it races the fresh renderer's own re-open:
  // React mounts, the panel calls `conversation.open`, main creates the new entry and starts the
  // ticker, all before 'did-finish-load' gets around to firing, since nothing orders an
  // `ipcMain.handle` dispatch against this navigation observer. `closeAll()` there would wipe the
  // entry the fresh renderer had just opened, silently — no error, no retry, the panel just never
  // updates again. 'did-start-navigation' fires before the new document can run any script at all, so
  // this close always precedes whatever the fresh renderer goes on to open.
  //
  // Same dual-argument read as agentBrowser/buffers.ts's own onNav, for the same reason: Electron 41
  // emits a single `{ url, isSameDocument, isMainFrame, ... }` details object, alongside the older
  // positional arguments (marked deprecated) that this app still has to read for the boundary case
  // where only those arrive. isMainFrame excludes a sub-frame's own navigation; isSameDocument excludes
  // an in-page navigation (a hash change), which does not tear anything down and is not this app's own
  // reload.
  // Phase 9b: remote session tab streams, made below with the Runtime clients; declared here for the reload observer.
  let remoteStreams: RemoteStreams | null = null
  /** The forwards of remote preview tabs, made beside remoteRuntimes below: its client-change callback names them. */
  let previewForwards: ReturnType<typeof createPreviewForwards> | null = null
  /** What the old document held that nobody will let go of (second pass M2-4: a reload never unsubscribed its GitHub and
   *  usage panels, and both polls ran on for the app's life). */
  const onNewDocument: Array<() => void> = []
  win.webContents.on('did-start-navigation', (...args: unknown[]) => {
    const first = typeof args[0] === 'object' && args[0] !== null ? (args[0] as Record<string, unknown>) : null
    const isMainFrame = typeof first?.isMainFrame === 'boolean' ? first.isMainFrame : args[3]
    const isSameDocument = typeof first?.isSameDocument === 'boolean' ? first.isSameDocument : args[2]
    if (isMainFrame !== true || isSameDocument === true) return
    conversationSessions.closeAll()
    // The new document has no remote session tabs (Phase 9b review I2): their streams would keep the Runtime sending
    // output nobody shows, and a tab opened again would get its tail with no checkpoint before it.
    remoteStreams?.close()
    for (const forget of onNewDocument) forget()
  })

  // Session working/idle detection: decided from the window-title OSC in the output, and session:busy
  // is emitted only when the state changes.
  /** 계정 id → 그 계정의 모델 목록. **앱이 사는 동안만** 든다 — claude 쪽 왕복이 1.6초라
   *  설정을 열 때마다 물으면 눈에 띈다. 디스크에 두지 않는 이유: 목록은 계정의 구독·조직
   *  정책에 따라 바뀌고, 그 변화를 우리가 감지할 방법이 없다. 새로 고침은 사용자가 누른다. */
  const modelCache = new Map<string, ModelListResult>()
  /** Tells two attachments saved in the same second apart. */
  let attachmentNonce = 0
  const busyScanners = new Map<string, BusyScanner>()
  const busyState = new Map<string, boolean>()
  /** 그 세션의 busy 신호를 **판정에 쓸 수 있는가** (`ProviderDescriptor.busyTitleReliable`).
   *  orchIsBusy 가 값 대신 null 을 돌려주는 판정과 같은 값이고, workUnitSessions 의
   *  `idleSignalTrusted` 도 같은 자리에서 온다. codex 가 false 인 이유는 그 플래그의 선언 자리에
   *  실측으로 적혀 있다 — 창 제목이 장식이라 스피너가 계속 흐르고 자식 프로세스가 덮어쓴다.
   *
   *  계정이 사라졌으면 false 다: provider 를 못 가리면 그 신호가 무엇을 뜻하는지 알 수 없고,
   *  모르는 신호는 믿지 않는 편이 안전하다(workUnitSessions 가 그런 세션을 건너뛰는 것과 같은 판단). */
  const busySignalTrusted = (s: SessionInfo): boolean => {
    try {
      return descriptorOf(core.descriptors, core.accounts.get(s.accountId)).busyTitleReliable
    } catch {
      return false
    }
  }

  // ── Agent orchestration ────────────────────────────────────────────
  // The pure layers, the store, the server, the coordinator, and the CLI are first connected here.
  const orchLog = orchWiring?.log ?? ((): void => {})
  // The lengths and sizes of a Task's videos and images: this app answers for its own Runs, and the ffprobe it reads them
  // with is on the PATH it already took from the person's login shell (main/loginPath.ts)
  const mediaProbe = createMediaProbe({ find: () => findFfprobe({ loginPath: { fresh: async () => null }, env: process.env, platform: process.platform }), log: (m) => orchLog(`media: ${m}`) })
  /** The file `orchLog` writes to, for the one surface that names it — the Jobs view's "cannot reach
   *  the Host" state. Empty when there is no orchestration wiring, which is also when that state can
   *  never be reached (`bootOrch` does not run). */
  const orchLogFile = orchWiring?.logPath ?? ''
  /** Task 7 — the directory a tab session's 'handover' briefing is written into (see
   *  buildTabResumeText's JSDoc, core/orchestration/exec/resumePacket.ts). Same convention as
   *  `specsDir` below (userData, never the project folder — the briefing's own "inspect git status"
   *  instruction would otherwise pick up this app-owned file as evidence). Declared at this outer
   *  scope, not inside bootOrch the way specsDir is, because `tabResumeTextFor` (below) closes over
   *  it and is itself declared here, ahead of bootOrch.
   *
   *  **Wiped and recreated at startup, the same shape as specsDir below.** Nothing under either
   *  directory needs to survive a restart, and neither needs an age rule to tell a stale file from a
   *  fresh one — both are wiped wholesale, so there is nothing left to date. (An earlier version of
   *  this comment reasoned specsDir got to skip an age rule because "every Dispatch closes on
   *  restart" — that was the wrong reason: wiping everything needs no age rule regardless of what
   *  produced the files, and this directory needed the same wipe from the start.)
   *
   *  fix wave 7, finding 1 (CRITICAL): deletion used to run per session exit instead
   *  (`core.sessions.onExit`), keyed to the id that was actually exiting — that was the bug this
   *  startup sweep replaces. A smart-resume roll writes the briefing under the *old*,
   *  about-to-die session's id and hands the *new* session a pointer to that exact path before the
   *  kill (roll() in claudeCoordinator.ts/codexCoordinator.ts). The producer's id and the consumer's id are never
   *  the same id, so deleting the file the moment the producer exits removed it out from under a
   *  consumer that had not even booted yet — not as a rare race, but as the expected outcome of every
   *  smart resume. A startup sweep has no such mismatch: it runs before any session of this app run
   *  exists, so a file written during the run is never in flight when it fires.
   *
   *  Accepted consequence: a briefing file accumulates for the lifetime of the app run — one per
   *  smart resume, reclaimed only at the next restart. specsDir already carries the same shape. */
  const tabResumeDir = path.join(app.getPath('userData'), 'tab-resume')
  void (async (): Promise<void> => {
    await fs.rm(tabResumeDir, { recursive: true, force: true }).catch(() => {})
    await fs.mkdir(tabResumeDir, { recursive: true })
  })().catch((err) => orchLog(`tab resume dir create failed: ${String(err)}`))
  // fix wave 최종, F6: specsDir 아래의 같은 검사(이 파일 뒤쪽, bootOrch)와 같은 이유다. 탭
  // handover 의 포인터 한 줄은 이 디렉터리 아래 파일을 가리키므로, 이 경로에 금지 문자가 있으면
  // codex 의 인자 sanitizer(sanitizeResumePrompt, codexCoordinator.ts 의 roll())가 그 포인터를
  // 영구히 망가뜨린다 — 매 롤마다 codexCoordinator.ts 가 로그를 남기긴 하지만(F6 의 나머지 절반),
  // 그 로그는 실제로 롤이 일어나야만 나온다. 시작하자마자 원인을 알 수 있도록 여기서도 한 번
  // 경고한다. 시작은 막지 않는다 — specsDir 과 같은 태도.
  if (LAUNCH_FORBIDDEN.test(tabResumeDir))
    orchLog(
      `warning — the tab-resume directory path contains characters forbidden in a launch prompt (" & | < > ^ %): ${tabResumeDir} — codex Smart Resume will be refused for every tab session in this state`
    )
  // The handoff memos agents leave while they work (core/handoff/types.ts). Persistent, unlike
  // tab-resume above: a memo has to survive an app restart to serve a history resume. Declared this
  // early because both blank-start sites below and the CLI server deps close over it.
  const handoffs = new HandoffStore(path.join(app.getPath('userData'), 'handoff.json'))
  void handoffs
    .load()
    .then((r) => {
      if (r.recovered)
        orchLog(
          'failed to read or parse handoff.json — kept the .bak; memo lookups answer unknown until the next memo is saved'
        )
    })
    .catch((e) => orchLog(`handoff.json load failed: ${String(e)}`))
  let orch: {
    deps: OrchServerDeps
    cliPath: string
    skillsPath: string
    /** This app's own userData folder — what a spawned session is told so its `astera` finds this
     *  app's Host and this app's report queue rather than recomputing a profile it cannot know
     *  (see the ASTERA_PROFILE_DIR note in core/sessions/manager.ts). */
    profileDir: string
  } | null = null
  /** 롤링↔Dispatch 이음매. startOrchestration 이 만들고 stop 이 버린다. orch 와 생명주기가 같지만
   *  따로 두는 이유는 onExit 이 orch 대입보다 훨씬 먼저 배선되기 때문이다 — 그 콜백은 호출 시점에
   *  이 변수를 읽는다. */
  let orchRollTap: OrchRollTap | null = null
  /** The exits that arrive before `bootOrch` builds the tap, replayed into it once it does. The
   *  startup sweep's `pty-attach` hands those exits to this app before the tap exists; see the class. */
  const exitsBeforeTap = new ExitsBeforeTap()
  /** Astera Host slice 1: the channel exists, and nothing depends on it yet. Built at startup so
   *  slices 2 and 3 inherit an open line rather than one they have to reach for (design §7). */
  let hostClient: HostClient | null = null
  /** Who drives Jobs, as the Host last said it (limits L3). Null until `startHostClient` builds it. */
  let hostDriverView: HostDriverView | null = null
  let hostWorkspaceView: HostWorkspaceView | null = null
  /** The MCP HTTP entrance as the Host says it (MCP HTTP design §4). Null until `startHostClient` builds it. */
  let hostMcpHttpView: HostMcpHttpView | null = null
  /** Takes back the one pty a Host roll respawned into (`takeSessionsBack` with its id). Null until
   *  `startHostClient` has built the sweep queue, and then for good: nothing is pushed before then. */
  let takeBackRolledPty: ((ptyId: string) => Promise<unknown>) | null = null
  /** Chat takeover: the same for the one line process a Host chat roll respawned into
   *  (`session-rolled.procId`). Null until `startHostClient` has built the sweep queue. */
  let takeBackRolledProc: ((procId: string) => Promise<unknown>) | null = null
  /** The native session id (claude's session, codex's thread) each adopted session's note carried
   *  (S6 Task 13), by session id — the history guard's view of a session the Host rolls, which no
   *  coordinator here holds. Filled by the pty adopter, cleared on exit. */
  const adoptedNative = new Map<string, string>()
  /** The live session an adopted note named this native id for, if any (the history guard). */
  const liveByAdoptedNative = (native: string): SessionInfo | null => {
    for (const [id, n] of adoptedNative) {
      if (n !== native) continue
      const live = core.sessions.list().find((s) => s.id === id && s.status === 'running')
      if (live) return live
    }
    return null
  }
  /** Fix round 1, I1a: the same question put to the Host's own pty notes when the local indexes miss —
   *  a session a Host roll created while this app was attached was adopted before its native id was
   *  known. Only in front of a Host that rolls, bounded by the pty list's own deadline, and null on any
   *  failure: the guard then behaves as before rather than blocking the resume. */
  const liveByHostNative = async (native: string): Promise<SessionInfo | null> => {
    const found = await findHostHeld(
      {
        hostRolls: hostSpeaksRolling(hostClient?.status() ?? { connected: false, features: [] }),
        list: hostPtyList,
        // Chat takeover (Task 9 carry): a chat the Host rolls has no chain here (R8), so its native id is
        // looked for in the proc notes too, whose `threadId` the writer's adapter keeps current.
        listProcs: hostSpeaksChatTakeover(hostClient?.status() ?? { connected: false, features: [] }) ? hostProcList : null,
        isCodexAccount: (accountId) => {
          try {
            return providerOf(core.accounts.get(accountId)) === 'codex'
          } catch {
            return false
          }
        }
      },
      native
    )
    // CT-11: a Host chat this app has not adopted yet has no live session to hand back; the resume is
    // refused rather than started beside it on the same thread.
    return hostHeldLive(
      found,
      (id) =>
        core.sessions.list().find((x) => x.id === id && x.status === 'running') ??
        core.chat.list().find((x) => x.id === id && x.status === 'running') ??
        null,
      t(core.lang, 'session.resume.hostChatNotAdopted')
    )
  }
  /** The app's view of the Host's rolls (S6 §3.4) — the two pushes, turned into the app's own roll
   *  fan-out without its orchestration tap. Built here rather than in `startHostClient` because the
   *  exit path, `rolling.state` and the adopter all read it, and they are wired long before the Host
   *  answers. `isCodexPayload` (preflight C9): the codex rollout re-register is for a codex session,
   *  and a roll-state payload has no `info` — the session id is read off whichever the payload has. A
   *  rekey is judged by the `info` it carries, so an adoption that failed does not make it claude. */
  const isCodexPayload = (channel: 'session:rolled' | 'session:rollState', payload: unknown): boolean => {
    const p = payload as { info?: SessionInfo; sessionId?: unknown }
    const id = channel === 'session:rolled' ? p.info?.id : p.sessionId
    if (typeof id !== 'string') return false
    const sessions = channel === 'session:rolled' && p.info ? [p.info] : core.sessions.list()
    return providerOfSession(id, sessions, (x) => core.accounts.get(x)) === 'codex'
  }
  const hostRollView = createHostRollView({
    adopt: async (ptyId, procId) => {
      if (ptyId && takeBackRolledPty) await takeBackRolledPty(ptyId)
      // A chat roll's new half is a line process (chat takeover): the push comes only after its
      // handshake, so its note no longer says hostStarting and the sweep adopts it.
      else if (procId && takeBackRolledProc) await takeBackRolledProc(procId)
    },
    forward: (channel, payload, opts) => {
      const codex = isCodexPayload(channel, payload)
      hostWiring?.fanOutRollEvent?.(channel, payload, { ...opts, codex })
      // Fix round 1, I1b: a codex roll resumes the same thread, so the history guard knows the new
      // session by it at once — its note gains a nativeSessionId only after this adoption.
      const n = nativeOfForwardedRekey(channel, payload, codex)
      if (n) adoptedNative.set(n.sessionId, n.native)
    },
    log: (m) => hostWiring?.log(`host: ${m}`),
    // A Host roll of a chat chain the sandbox refused: its reason, as the chat's notice in its pane (Task 6 fix round 1)
    chatNotice: (sessionId, notice) => core.chat.notice(sessionId, notice),
    // Fix round 1, I2: the old session's exit waits until the mirror no longer names it.
    orchHolds: (id) => orchHoldsSession(orchMirror.loaded() ? orchMirror.getState() : null, id),
    // Fix round 1, 3: a rekey whose new session was not adopted leaves its forkSeen for the adopter.
    // A chat roll's new half is a chat session (chat takeover): held too, so no fork is left pending.
    isAdopted: (id) => core.sessions.list().some((x) => x.id === id) || core.chat.has(id)
  })
  /** Sessions whose note says the Host rolls them (fix round 1, 4), beside the ones hostRollView has
   *  heard about: the only sessions `rolling.state` asks the Host for. Cleared on exit. */
  const hostOwned = new Set<string>()
  /** One reply to one `orch-call` — today's HTTP status and body, unchanged (design §5). */
  type OrchReply = { status: number; body: unknown }
  let orchCallSeq = 0
  /** The `orch-call`s this app has sent and not had answered, by the correlation id it chose. One
   *  socket can have several outstanding, which is why the reply names which one it answers. */
  const pendingOrchCalls = new Map<
    string,
    { resolve(r: OrchReply): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }
  >()
  /** Fails everything still waiting. Called when the connection drops: the Host may well have done
   *  the work, but nothing is coming back on a socket that is gone, and a caller left waiting on one
   *  is a Job that stops moving. What repairs a `state-put` that landed and whose answer did not is
   *  the re-mirror on the next handshake, not this. */
  const failPendingOrchCalls = (why: string): void => {
    for (const [call, waiting] of [...pendingOrchCalls]) {
      pendingOrchCalls.delete(call)
      clearTimeout(waiting.timer)
      waiting.reject(new Error(why))
    }
  }
  /**
   * The app's side of `orch-call` (design §5) — one RPC channel to the Host's command layer.
   *
   * **A deadline is safe here although `orch-call` also carries the long polls.** Those are the CLI's
   * (`check --wait`, `ask`, `runs wait`); the only two commands this app ever sends are `state-get`
   * and `state-put`, and both are one file write at the far end. The constant is the one the Host
   * judges a silent app by in the other direction, so the two cannot drift.
   */
  const orchCall = (m: { cmd: string; args: Record<string, unknown>; sessionId: string; timeoutMs?: number }): Promise<OrchReply> =>
    new Promise((resolve, reject) => {
      const call = `app_${++orchCallSeq}`
      // Settings › Plugins' changes wait longer (pluginsRoute's PLUGIN_CHANGE_DEADLINE_MS): a large folder's copy runs
      // past the usual deadline.
      const ms = m.timeoutMs ?? HOST_UNRESPONSIVE_MS
      const timer = setTimeout(() => {
        pendingOrchCalls.delete(call)
        reject(new Error(hostDeadlineMessage(m.cmd, ms)))
      }, ms)
      timer.unref?.()
      pendingOrchCalls.set(call, { resolve, reject, timer })
      // A send that does not go out is the connection having dropped. Answered now rather than after
      // the deadline's wait for a reply to a question nobody heard. The sentence is the worktree route's
      // signal that nothing was sent (leftovers Task 1): a write there waits for the next Host and retries.
      if (!hostClient?.send({ t: 'orch-call', call, cmd: m.cmd, args: m.args, session: m.sessionId })) {
        pendingOrchCalls.delete(call)
        clearTimeout(timer)
        reject(new Error(NO_HOST_CONNECTION))
      }
    })
  // Asked before Astera types into a terminal session: a menu it shows would lose the text and take its Enter
  const asks = hostSessionAsks((cmd, args) => orchCall({ cmd, args, sessionId: '' }))
  orchWiring?.onAsksReady?.(asks)
  // The credential uses of the secret values main's launch gate hands a registered agent go to the Host through it
  core.credentialUseCall.use((m) => orchCall(m))
  // A Job's Antigravity or OpenCode coordinator, and any of a Job with other computers: started and stopped by the Host (release step 2,
  // `needsHostAgentCoordinator`), whose agent terminals it is; this process's copy of the command layer has none and
  // answered New Run with one 409. The window's commands (orchLocalCommand) and the dispatch loop's fire (bootOrch) both
  // take it, so it is built here, before either.
  const hostAgentCoordinator = createAgentCoordinatorRoute({ call: (m) => orchCall(m) })
  /** The app's copy of the orchestration state — the Host owns the file, this holds the last thing it
   *  said was in it (design §5, §6). One per app: `bootOrch` reads and writes it through the
   *  store-shaped facade it builds over this, and `startHostClient` fills it from every `orch-state`
   *  push. Constructed unconditionally, because the pushes arrive whether or not the Jobs feature is
   *  switched on in this app, and an empty mirror costs nothing. */
  // The Host's finding stamp run over main's own writes too (Phase 3 Part 1b): a repair asked here marks its findings at
  // once, without waiting for the Host's next push. So is its result stamp (universal agents Task 15): the Host does not
  // push this app's put back, so a result message only the Host stamped would be missing here, and this app's next put
  // would erase it. Stamped here, the put carries it and its record, and the Host tells it nothing more.
  const orchMirror = createMirrorStore({
    call: orchCall,
    stamp: (prev, next) => {
      const now = new Date().toISOString()
      return stampResultMessages(prev, stampFindings(prev, next, 'person', now, { fromApp: true }), now)
    }
  })
  /** Refills the mirror from the Host after a handshake, so a commit pushed while the socket was down
   *  is not simply missed. Null until `bootOrch` has run — the first handshake needs no refill,
   *  because `bootOrch` fills the mirror itself and waits for that handshake to do it. */
  let remirrorOrchState: (() => void) | null = null
  /** What this app owes a commit once it has landed — see `afterOrchCommit`, which this points at
   *  once `bootOrch` has built the things it needs (the journal, the scheduler, `prevOrchState`).
   *
   *  **Held out here because the commits are no longer all this app's** (ruling F54): the `orch-state`
   *  handler lives in `startHostClient`, outside `bootOrch`, and a commit the Host made owes the same
   *  six things as one this app made. Null before orchestration has started, which is also when there
   *  is nothing to owe: no journal, no scheduler, no sidebar subscription. */
  let onOrchCommit: ((a: { prev: OrchState; next: OrchState; catchingUp?: boolean }) => void) | null = null
  /** Re-drives the validations and reviews a restart interrupted, off the mirror (see
   *  `createResumeSweep`). **Run on every Host attachment, not once per Host lifetime** — the Host's
   *  `boot` findings go to one app only, and an app restarting against a surviving Host is handed
   *  `boot: null`, so this is the only thing that finds a Task the kill left `validating`. Null until
   *  `bootOrch` has built the dependencies it needs (`deps`, and `orch` for the spawn path).
   *
   *  **"Every attachment" has one exception, and it is `remirrorOrchState`'s** (ruling F39). A boot
   *  that could not read the state leaves that refill function null and returns, so a Host that comes
   *  back an hour later is never picked up — there is no handshake handler to sweep from. Nothing
   *  retries on its own: the next attempt is a toggle change or an app restart, which is what the
   *  Jobs view's `cannot reach the Host` state says in as many words. */
  let resumeSweep: ResumeSweep | null = null
  /** Whether the Host this app is connected to keeps its sessions through an update being installed.
   *  True off win32, where a running binary can simply be replaced; on win32 it is true only once the
   *  Host is running from its own runtime rather than the app's executable inside the install
   *  directory. Read by `host.survivesUpdate` for the install confirmation, which must not promise
   *  what the fallback path cannot deliver. */
  let hostSurvivesUpdate = process.platform !== 'win32'
  /** One `pty-list` round trip, or null before the Host wiring has built one. `startHostClient`
   *  assigns it; the `host.holdings` handler and worker-stop's `killSession` (for a session the Host
   *  runs and the app does not hold) are the callers, and both are outside that function, which is
   *  why this is here rather than a local.
   *
   *  **Not routed through the sweep queue.** A sweep can be waiting out its own five seconds, and a
   *  Settings row must not queue behind that; this asks its own question and reads its own reply.
   *  Two concurrent `pty-list` calls are safe — each resolves on the first `pty-listed` it sees, and
   *  both are the same Host describing the same registry a moment apart. */
  let hostPtyList: (() => Promise<PtyEntry[] | null>) | null = null
  /** `hostPtyList`'s twin for line processes. Same shape, same caller. */
  let hostProcList: (() => Promise<PtyEntry[] | null>) | null = null
  /** Retires the Host and starts one from this app's own build, resolving with the status the new
   *  connection settled at. Null before the Host wiring has run. The Info tab's *Restart now* and the
   *  automatic replacement in `startHostClient` both go through it, so there is one place that knows
   *  the order (docs/superpowers/specs/2026-09-14-host-replacement-design.md §5). */
  let hostReplace: (() => Promise<HostStatus>) | null = null
  /** Whether the connected Host announced the proc-* family in its hello — asked of a Host that
   *  cannot answer proc-list only runs the proc-list timer out, and an outdated Host is exactly the
   *  one the automatic replacement must still be able to reach (outdated.ts's own doc on
   *  `hostSpeaksProcs`). Defined once, here, because `sweep`/`maybeReplace` (inside
   *  `startHostClient`) and the `host.holdings` handler (outside it) all ask the same question — the
   *  same reason `hostPtyList` above is a local rather than a closure-only const. */
  const speaksProcs = (): boolean => hostSpeaksProcs(hostClient?.status() ?? { connected: false, features: [] })
  /** Set from `before-quit`. The replacement rule stands aside once this is true: the app is on its
   *  way out and `will-quit` decides what happens to the Host's ptys then. */
  let quittingForHost = false
  app.on('before-quit', () => {
    if (quitGuard.held()) return
    quittingForHost = true
  })
  /** Settles `hostSessionsTakenBack`. `startHostClient` owns it and must call it on **every** path it
   *  can leave by, including the one where there is no Host at all — a path that returns without
   *  calling it leaves `bootOrch` waiting forever. The initialiser is never the function that runs:
   *  a Promise executor is synchronous, so the line below has replaced it before anything can call
   *  this. */
  let settleSessionsTakenBack: (r: SessionsTakenBack) => void = () => {}
  /** What reattaching took back from the Host — the result, `'unknown'` when there is a Host that
   *  could not be got to say, or null when there was no Host at all. It never rejects, so awaiting it
   *  cannot throw a Host failure into a caller.
   *
   *  It exists so `bootOrch` can ask which workers are still running before its restart cleanup
   *  decides which ones were lost. Awaiting *this* rather than listing the Host's ptys again is the
   *  point: an entry reattach refused and killed is alive in that list and dead in this result, and
   *  calling it alive would leave its Dispatch open with nobody working it.
   *
   *  **Created here rather than assigned later by `startHostClient`.** That call is the last
   *  statement of `registerIpc` and the boot's `void startOrch()` is roughly a thousand lines above
   *  it, so a variable filled in there is only in place by the time `bootOrch` reads it because
   *  `bootOrch` happens to await something else first. Handing out the promise from the start makes
   *  that ordering irrelevant, and the thing it protects is worth not resting on an accident: a
   *  `bootOrch` that read this too early would see "nothing alive" and close the Dispatch of a worker
   *  the Host is still running, which is the duplicate-agent failure the cleanup exists to prevent. */
  const hostSessionsTakenBack = new Promise<SessionsTakenBack>((resolve) => {
    settleSessionsTakenBack = resolve
  })
  // Collect the statusline payloads of sessions that are gone. Hung off the promise above because
  // this is the first moment `sessions.list()` is the real set: before the Host answers, a session it
  // is still running has no record here, and dropping its payload then is what the old wipe at
  // StatusLineManager.init did — it cost every surviving session its transcript path. Settles on
  // every path, including the no-Host one, where the set is simply what the app restored by itself.
  // And their hook events with them. Not where a Host is there and could not be asked ('unknown'): what it runs is then
  // not in the list, and both are still being written.
  void hostSessionsTakenBack.then((back) => {
    if (back !== 'unknown') void core.pruneStatusLinePayloads(new Set(core.sessions.list().map((session) => session.id)))
  })
  // Slack in the Host (P5): who owns Slack is decided once the startup chain settles, and not before, so
  // this app opens no socket in front of a Slack-owning Host it has not heard from yet.
  void hostSessionsTakenBack.then(() => slack?.ownership.settled())
  const continuityFile = path.join(app.getPath('userData'), 'orch', 'continuity.sqlite')
  /** Job Continuity's journal, as this app sees it (Host journal J1, J2, J3). Off means no file is
   *  opened and nothing is written (spec §0.4). In front of a Host that announces `journal` the Host
   *  is the one writer and this app only reads, sending its reconciler's rows as `journal-append` and
   *  a changed setting as `journal-reload`; in front of an older Host it writes the file itself. The
   *  writer decision is kept from the last greeting (P8), so a dropped socket never makes this app a
   *  second writer. `orchCall` and `hostClient` are read inside the closures, at call time. */
  const appJournal = createAppJournal({
    file: continuityFile,
    status: () => hostClient?.status() ?? { connected: false, features: [] },
    call: (cmd, args) => orchCall({ cmd, args, sessionId: '' }),
    log: orchLog,
    // Read per row, not captured: these rows are rendered long after they were written, and the
    // settings handler reassigns core.lang under them.
    lang: () => core.lang,
    smartResume: () => core.appSettings.getResumeStrategy() === 'smart',
    handoffLookup: (sessionId) => handoffs.lookup(sessionId)
  })
  /** Job Continuity P1's reconciler, and the closure that builds it. **The builder is assigned inside
   *  bootOrch** — it needs the store and the server deps, which live there — while the callers are
   *  outside it (openContinuity, and the settings toggle). Same convention as releaseCoordinator. */
  let recovery: RecoveryReconciler | null = null
  let buildRecovery: (() => void) | null = null
  /** Remote runtime design §2.6: a Host that announces `recovery` recovers, and this app's reconciler then acts on
   *  nothing (its three doors below ask this). Read per ask; the last answer stands while the Host is away. */
  const recoveryOwner = createRecoveryOwner(() => hostClient?.status() ?? { connected: false, features: [] })
  /** Turns journaling on. Nothing is opened here: appJournal opens its reader, or its own writer, at
   *  the first use that needs one, and a writer that cannot open is logged there and never stops
   *  orchestration. Not yet assigned on the very first call (bootOrch turns it on before it builds the
   *  server deps the reconciler needs), so buildRecovery is a no-op then, built explicitly in bootOrch. */
  const openContinuity = (): void => {
    appJournal.open()
    buildRecovery?.()
  }
  const closeContinuity = (): void => {
    appJournal.close()
    recovery = null
  }
  /** 검증기. bootOrch 가 만들 때까지 null 이다 — 서버가 서지 못한 실행에서는 끝까지 null 로 남는다 */
  let orchValidator: TaskValidator | null = null
  /** 사라진 코디네이터의 자리를 비우는 함수. **bootOrch 안에서 대입한다** — 정의가 그 안에
   *  있어야 orch·deps 를 닫아 쓸 수 있고, 부르는 자리(core.sessions.onExit)는 그 밖이다.
   *  orch·orchValidator 와 같은 관례다. */
  let releaseCoordinator: ((sessionId: string, exitCode: number) => Promise<void>) | null = null
  /** The releases still inside their roll window (S6 R14). The server's `stop()` drops them, as it
   *  drops the roll tap's deferred exits: `orch` is never reset, so nothing else stops one of them
   *  from committing to a server that has gone. */
  const coordinatorReleases = new PendingCoordinatorReleases()
  /** 배치 루프(core/orchestration/exec/dispatchLoop.ts). bootOrch 가 짓기 전에는 null 이다 — orchSnapshotOf
   *  가 예약 템플릿의 다음 발화 시각을 여기서 읽는다(nextFireOf). 무장은 상태에 저장하지 않고 루프가
   *  메모리에 들고 있다: 재시작하면 비어 있고, 그것이 "앱이 꺼져 있던 동안의 발화는 버린다" 는
   *  규칙의 구현이다(그 이유는 루프의 `armed` 에 있다). */
  let orchLoop: DispatchLoop | null = null
  /** bootOrch's `hostDrives` (N8), for the two places outside it that must ask the same thing: the
   *  run panel's stop button and the `orch-act` answer. Assigned, never re-derived: one predicate. */
  let orchHostDrives: () => boolean = () => false
  let orchFireTimer: ReturnType<typeof setInterval> | null = null
  /** A bounded per-dispatch tail of worker output — what worker-read reads. The append, cap, eviction,
   *  and limit rules, along with "when does it get cleared", live in orchestration/tail.ts (its tests
   *  pin them down). Eviction is the only path that clears it — not a dead session, not a
   *  worker-release call: "preserve the output first, then close the session" is the contract. */
  const orchTails = new WorkerTails()
  /** The CLI-access environment variables planted into a session. **Every session gets them once the
   *  server is up**, because orchestration is not a toggle any more — it is something Astera has, like
   *  sessions, so there is no state in which a session created now must be kept from discovering the
   *  CLI. The one condition left is the server itself: nothing is injected before it stands, or after
   *  a startup that failed, since `cliPath`, `skillsPath` and `profileDir` are its values to give.
   *
   *  The other features ride on the same three: /astera-task needs this CLI and the same
   *  ASTERA_SESSION, `astera browser help`/`browser js` are that same CLI with skillsPath as where
   *  the guide is read from, and `astera handoff` stores the memo the Smart Resume briefing reads
   *  back. Which of those a session may actually call is the command gate's question, not this
   *  one's. */
  const orchEnvOf = (): { cliPath: string; skillsPath: string; profileDir: string } | undefined =>
    orch
      ? {
          cliPath: orch.cliPath,
          skillsPath: orch.skillsPath,
          profileDir: orch.profileDir
        }
      : undefined
  /** The project the Jobs sidebar is folded for. main is not otherwise told what the renderer has
   *  open, and the snapshot is per project, so orch.list doubles as the subscription: the last path
   *  it was asked about is the one 'orch:state' is pushed for. That is the shape files.watch and
   *  git.watch already use — the renderer names the root it is showing and main scopes its pushes to
   *  it — with the query and the subscription collapsed into one call, which a read-only view can do
   *  because it has nothing else to say. null before the renderer has asked and again after
   *  orch.unwatch — in both cases there is nothing to push, and never a path that has not been
   *  through assertAllowedPath.
   *
   *  Holds the **repository** path, not the path the renderer sent: orch.list runs it through
   *  repoPathOf first (see there). Storing the mapped value rather than the raw one is what keeps the
   *  push and the reply agreeing — pushOrchState folds on this variable, so a subscription armed for
   *  a worktree's repo must not later be pushed for the worktree itself.
   *
   *  That project, and the snapshot the renderer holds for it (kept so an unchanged fold is dropped
   *  instead of re-sent), live in `orchPushes` below (main/orchPush.ts): orch.list calls its `watch`,
   *  orch.unwatch its `unwatch`, and every commit its `push`, which folds once per tick (audit M1). */
  /** Bumped by every call that settles the subscription (orch.list, orch.unwatch). orch.list captures
   *  it before its await and re-checks after: **state set before an await is not state you may trust
   *  after it.** Without the re-check, unwatch racing an in-flight list re-arms a subscription the
   *  renderer has turned off (and nothing turns it off again), and two overlapping list calls can
   *  settle in the wrong order, leaving main pushing project A to a renderer showing B. */
  let orchRequest = 0
  /** 워크트리 폴더가 아직 있는가 — 비동기로 묻고, 시간 제한이 있고, 캐시된다(core/worktrees/presence.ts).
   *  **푸시 경로는 캐시만 읽는다.** 동기 existsSync 였을 때는 네트워크 공유·OneDrive·`\\wsl$` 위의
   *  워크트리 하나가 모든 setState 마다 메인 스레드를 20~60초씩 세웠다. 답이 아직 없으면 unknown 이고
   *  (사라졌다고 하지 않는다) 확인이 예약된다. 답이 새로 오거나 바뀌면 마지막 상태를 한 번 더 접어
   *  보낸다 — sameSnapshot 이 달라진 것이 없으면 버린다. 여러 답이 한꺼번에 와도 다시 접는 것은 한 번이다. */
  const worktreePresence = new PresenceCache({
    onChange: createPresenceRepush<OrchState>({
      // orch.list 가 접은 상태는 pushOrchState 를 지나지 않으므로 지금 상태를 먼저 읽는다
      current: () => (orch ? orch.deps.getState() : orchPushes.lastPushed()),
      push: (state) => pushOrchState(state),
      log: orchLog
    }),
    log: probeLog
  })
  // 주기적으로 알려진 경로 전부와 레지스트리의 워크트리를 다시 묻는다. 타이머는 프로세스를 붙잡지 않는다.
  worktreePresence.start(PRESENCE_SWEEP_MS, () => core.worktrees.list().map((w) => w.path))
  // Lifecycle design §5: the archived agent profiles a schedule waits on, for its card's waiting line. The fold below
  // cannot await the store, so it reads what this last read (main/archivedProfilesCache.ts), which reads again lazily,
  // with no timer of its own. A read that changes the archived set folds the current state again; the push drops it
  // when nothing on screen changed (sameSnapshot).
  const archivedProfiles = createArchivedProfilesCache({
    read: async () => (await readAgentProfiles(app.getPath('userData'))).profiles,
    nowMs: () => Date.now(),
    onChange: () => {
      const current = orch ? orch.deps.getState() : orchPushes.lastPushed()
      if (current !== null) pushOrchState(current)
    },
    log: orchLog
  })
  // R3 gap 1: a terminal has a prompt a person answers; a chat is left out, as the Host leaves it out
  const promptedIn = (listed: readonly SessionInfo[]) => (id: string): boolean => {
    if (isAgentTerminalId(id)) return true
    const s = listed.find((x) => x.id === id)
    return !!s && sessionKindOf(s) === 'terminal'
  }
  const orchSnapshotOf = (state: OrchState, projectPath: string): OrchSnapshot => {
    // The set is built once per fold rather than per Task — sessions.list() copies every SessionInfo.
    const listed = core.sessions.list()
    const known = new Set(listed.map((s) => s.id))
    const profiles = archivedProfiles.profiles()
    // The registry lives here, and runsForProject maps each Run.cwd through it — a Run created inside
    // a registered worktree is owned by the worktree's repository, which is the same mapping this
    // handler applies to the path the renderer sent (repoPathOf, in orch.list below).
    return snapshotFor(
      state,
      projectPath,
      (id) => known.has(id),
      core.worktrees.list(),
      // 예약 템플릿의 다음 발화 — 무장은 배치 루프가 들고 있다(N3). bootOrch 전에는 null 이다.
      (runId) => orchLoop?.nextFireOf(runId) ?? null,
      // 폴더가 아직 있는가 — 캐시만 읽는다(worktreePresence). 이 폴드는 모든 setState 뒤에 메인
      // 스레드에서 돌므로 fs 를 동기로 만지지 않는다. 확인된 missing 만 뺀다: unknown(아직 묻는 중)과
      // unreachable(닿지 못했다)은 사라졌다는 증거가 아니다.
      (p) => worktreePresence.peek(p) !== 'missing',
      Date.now(),
      (jobId) => archivedProfilesOfJob(state, jobId, profiles).map((p) => p.name),
      localNeedsPersonOf({ attention, prompted: promptedIn(listed), kindOf: sessionWaitKind })
    )
  }
  const openProjects = createOpenProjects({
    allowed: (p) => assertAllowedPath(p),
    repoOf: (p) => repoPathOf(core.worktrees.list(), p),
    state: () => orch?.deps.getState() ?? null,
    save: async (state) => orch?.deps.setState(state),
    now: () => new Date().toISOString(),
    log: orchLog
  })
  // The push is a notification hung off the awaited setState (below). It folds later in the tick, so a fold that
  // throws (it reads fields the store does not validate on load) can no longer reject a write already persisted;
  // orchPush logs it rather than swallowing it, because a fold that throws is a real defect and has to be findable.
  const orchPushes = createOrchPush({
    fold: orchSnapshotOf,
    send: (snapshot) => send('orch:state', snapshot),
    log: orchLog
  })
  // The Problems list asks again when what it is made of moved, whatever view is open (main/problems.ts)
  const problemsPing = createProblemsPing({ send: () => send('problems:changed', null) })
  // The last test result of each configuration a person runs (Phase 3 Part 2): written as a run ends, read by the Tests
  // tab and the Problems list
  const testResults = createTestResults({ dir: path.join(app.getPath('userData'), 'test-results') })
  /** The project's configurations that name a test report, by id with their name now: the results it lists (final
   *  review M5 and M6) */
  const testConfigsOf = (project: string): Map<string, string> =>
    new Map(core.runConfig.get(project).filter((c) => c.testReport !== undefined).map((c) => [c.id, c.name]))
  /** The runs tests.rerun started on part of a configuration's tests, each with the result it reran, until it really ends */
  const rerunBases = new Map<string, TestRunResult>()
  const recordTestRun = async (e: RunStatus): Promise<void> => {
    try {
      const config = core.runConfig.get(e.projectPath).find((c) => c.id === e.configId)
      const r = await resultOfRun({ status: e, config, cwd: core.run.cwdOf(e.runId) ?? e.projectPath, read: readTestReport })
      // A rerun of the failures is merged into the result it reran. An exit the app lost sight of is not its end: the mark
      // waits for the real one (final review M1)
      const base = rerunBases.get(e.runId)
      if (e.exitCode !== PTY_LOST_SIGHT_EXIT_CODE) rerunBases.delete(e.runId)
      if (!r) return
      await testResults.record(base ? { ...r, scope: 'failures' } : r, base)
      problemsPing.touch()
      send('tests:changed', e.projectPath)
    } catch (err) {
      console.error(`test result of run ${e.runId} not kept: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  ipcMain.handle('tests.list', async (_e, project: string) => {
    await assertAllowedPath(project)
    return testResults.load(project, testConfigsOf(project))
  })
  // Language servers (Phase 3 Part 3): the window's open files and saves go to the Host through whatever client is up;
  // its problems come back for the Problems list, its servers' states to Settings (main/host/hostLsp.ts). pyright's
  // interpreter is found without running anything inside the project (final review C1)
  const fileExists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
  const interpreterLookup = createInterpreterLookup({ exists: fileExists, listOutside: listOutsidePythonInterpreters, platform: process.platform })
  const lspView = createHostLspView({
    status: () => hostClient?.status() ?? { connected: false, features: [] },
    send: (m) => hostClient?.send(m) ?? false,
    interpreterFor: (root) => interpreterLookup(root, core.appSettings.getLanguageServers()),
    changed: () => problemsPing.touch(),
    stateChanged: (servers) => send('lsp:state', servers),
    log: orchLog
  })
  const lspRoute = createHostRoute({ call: (m) => orchCall(m), notRunning: 'The Astera Host is not running, and it runs the language servers. Start it and try again.' })
  // An install fetches up to 31 MB a package and checks it: well past the usual deadline
  const lspInstallRoute = createHostRoute({ call: (m) => orchCall(m), timeoutMs: 10 * 60_000, notRunning: 'The Astera Host is not running, and it installs the language servers. Start it and try again.' })
  const lspAnswer = async (route: typeof lspRoute, cmd: string, args: Record<string, unknown>): Promise<unknown> => {
    const r = await route(cmd, args)
    if (r.status === 200) return r.body
    const body = (typeof r.body === 'object' && r.body !== null ? r.body : {}) as { error?: unknown; code?: unknown }
    throw new Error(`${typeof body.code === 'string' ? `${body.code}: ` : ''}${typeof body.error === 'string' ? body.error : `${cmd} failed (${r.status})`}`)
  }
  ipcMain.handle('lsp.setOpen', async (_e, files: unknown) => {
    const allowed = new Map<string, boolean>()
    const ok: LspOpenFile[] = []
    for (const f of Array.isArray(files) ? files : []) {
      const o = (typeof f === 'object' && f !== null ? f : {}) as { path?: unknown; root?: unknown }
      // isPathWithin resolves `..`, as the files IPC does (final review M7)
      if (typeof o.path !== 'string' || typeof o.root !== 'string' || !isPathWithin(o.root, o.path)) continue
      if (!allowed.has(o.root)) allowed.set(o.root, await assertAllowedPath(o.root).then(() => true, () => false))
      if (allowed.get(o.root)) ok.push({ path: o.path, root: o.root })
    }
    await lspView.setOpen(ok)
  })
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : [])
  ipcMain.handle('lsp.saved', (_e, paths: unknown, deleted: unknown) => {
    lspView.saved(strings(paths), strings(deleted))
  })
  ipcMain.handle('lsp.status', () => lspAnswer(lspRoute, 'lsp-status', {}))
  ipcMain.handle('lsp.install', (_e, server: string) => lspAnswer(lspInstallRoute, 'lsp-install', { server }))
  ipcMain.handle('lsp.remove', (_e, server: string) => lspAnswer(lspRoute, 'lsp-remove', { server }))
  ipcMain.handle('lsp.restart', (_e, server: string, root: string) => lspAnswer(lspRoute, 'lsp-restart', { server, root }))
  ipcMain.handle('lsp.log', (_e, server: string, root: string) => lspAnswer(lspRoute, 'lsp-log', { server, root }))
  // The virtual environment found inside a project, which the person may allow pyright to use there
  ipcMain.handle('lsp.venvFor', async (_e, project: string) => {
    await assertAllowedPath(project)
    return venvInterpreterFor(project, fileExists, process.platform)
  })
  ipcMain.handle('settings.getLanguageServers', () => core.appSettings.getLanguageServers())
  ipcMain.handle('settings.setLanguageServers', async (_e, next: LanguageServerSettings) => {
    // A path that cannot replace the install is refused, not dropped: the person typed it
    for (const [server, p] of [['typescript', next?.typescript?.path], ['python', next?.python?.path]] as const) {
      if (typeof p !== 'string' || p === '') continue
      const problem = languageServerPathProblem(server, p)
      if (problem !== null) throw new Error(`INVALID_LANGUAGE_SERVER_PATH: ${problem}`)
    }
    if (typeof next?.python?.interpreter === 'string' && next.python.interpreter !== '') {
      const problem = interpreterPathProblem(next.python.interpreter)
      if (problem !== null) throw new Error(`INVALID_INTERPRETER_PATH: ${problem}`)
    }
    await core.appSettings.setLanguageServers(next)
    // A language turned on or off, another interpreter or another path reaches the Host with the open set again, marked
    // for a refresh: what that changed starts again (final review C2)
    await lspView.refresh()
  })
  // IDE-04: what of this computer needs a person, every project's, for the list in the title bar
  const needs = createNeeds({
    jobs: (from) => {
      const state = orch ? orch.deps.getState() : orchPushes.lastPushed()
      if (state === null) return { items: [], sessions: new Set() }
      const listed = core.sessions.list()
      const known = new Set(listed.map((s) => s.id))
      return jobNeedsOf(state, {
        isKnownSession: (id) => known.has(id),
        needsPersonOf: localNeedsPersonOf({ attention, prompted: promptedIn(listed), kindOf: sessionWaitKind }),
        worktrees: core.worktrees.list(),
        ...from,
        now: new Date().toISOString()
      })
    },
    sessions: () => [
      ...allSessions()
        .filter((s) => s.status === 'running')
        .map((s) => {
          const provider = core.accounts.get(s.accountId)?.provider
          const agent = provider ? { agent: { id: provider, name: PROVIDER_META[provider].displayName } } : {}
          return { id: s.id, title: s.title, cwd: s.cwd, ...agent, wait: attention.get(s.id) === 'waiting' ? waitOfSession(s.id) : null }
        }),
      // An agent's own terminal, whose tab knows its agent's name. One whose turn ended waits too, and asks nothing
      ...agentTerminalUsers().map((a) => {
        const s = agentTerminalStates.stateOf(a.id)
        return { id: a.id, title: a.title ?? defaultSessionTitle(a.cwd), cwd: a.cwd, wait: s?.state === 'waiting' && s.prompt ? { ask: s.prompt } : null }
      })
    ],
    projectOf: (cwd) => projectOfPath(orch?.deps.getState() ?? orchPushes.lastPushed() ?? emptyState(), core.worktrees.list(), cwd),
    send: (items) => send('needs:changed', items),
    log: orchLog
  })
  attention.subscribe((id, value, quiet) => needs.attention(id, value, quiet))
  pendingPrompt.subscribe((id) => {
    if (attention.get(id) === 'waiting') needs.changed()
  })
  hostWiring?.onNeeds?.(needs)
  ipcMain.handle('needs.list', () => needs.list())
  const pushOrchState = (state: OrchState): void => {
    orchPushes.push(state)
    problemsPing.onState(state)
    needs.changed()
  }
  // R3 gap 1: a local worker that starts or stops waiting on a person changes its Task's mark, and no commit pushes that
  // Only a move into or out of waiting: working and idle come and go all the time (final review)
  const waitEdges = createWaitEdges()
  attention.subscribe((sessionId, value) => {
    if (!waitEdges(sessionId, value)) return
    const current = orch ? orch.deps.getState() : orchPushes.lastPushed()
    if (current !== null && openAttemptSessions(current).has(sessionId)) pushOrchState(current)
  })
  /** Why the Jobs view has nothing to draw, when the reason is the Host (see `OrchHostGate`). Null
   *  whenever the snapshot's own emptiness is the honest answer: before `bootOrch` runs at all (every
   *  toggle off — nobody is waiting on anything), and again once it has succeeded. */
  let orchHostGate: OrchHostGate | null = null
  /**
   * Says it on screen, **on a channel of its own and with no project in it** (ruling F41).
   *
   * It used to ride `orch:state` as a field on `OrchSnapshot`, and that is what made it invisible in
   * the one state that needs it most. A snapshot is per project: main only pushes one while
   * `orchProject` is set, which `orch.list` sets and the renderer only calls with a project open —
   * and with none open the renderer substitutes a synthetic empty snapshot of its own that no push
   * ever replaces. So a fresh install, or any window that has not opened a session, met four dead
   * features and a sidebar saying "no project is open". Measured on screen.
   *
   * This gate is not per project — it is one fact about this app's Host — so it is answered by
   * `orch.hostGate` and pushed on `orch:host`, neither of which knows what a project is. The renderer
   * reads once at mount and listens after that, which is also what closes the window between the two:
   * a gate set before the window existed is still there to be read.
   */
  const setOrchHostGate = (next: OrchHostGate | null): void => {
    if (JSON.stringify(orchHostGate) === JSON.stringify(next)) return
    orchHostGate = next
    try {
      send('orch:host', next)
    } catch (err) {
      orchLog(`orch:host push failed: ${String(err)}`)
    }
  }

  // Task E fix rounds 2 and 3 (the person's decision): a sandboxed start that will not be as safe, or will not work, as
  // the person may expect starts as it does today, and says why. The managers decide (core/sandbox/startWarnings.ts) and
  // put the warnings on the session's info and note, which the tab shows as a line above the terminal or the chat (a line
  // in a terminal's output would sit behind the CLI's alternate screen); a chat also gets its notice at the start, which
  // its pane words; the same fact goes to the Host log. The Ubuntu check is asked once for this app process
  const claudeUsernsRestricted = claudeUsernsCheck(process.platform)
  core.sessions.sandboxWarn = {
    claudeUsernsRestricted,
    warn: (id, ws) => hostWiring?.log(`sandbox: session=${id} starts with a warning: ${ws.join(', ')}`)
  }
  core.chat.sandboxWarn = {
    claudeUsernsRestricted,
    warn: (id, ws) => {
      const m = sandboxWarningMessage(ws)
      if (m) core.chat.notice(id, { key: 'rollRefused', reason: m })
      hostWiring?.log(`sandbox: chat session=${id} starts with a warning: ${ws.join(', ')}`)
    }
  }

  // Events: core to renderer (session:data is batched at 16ms)
  const batcher = new DataBatcher(16, (sessionId, data) => send('session:data', { sessionId, data }))
  core.sessions.onOwnerQuestion = (e) => rolling?.handleOwnerQuestion(e)
  core.sessions.onData = (e) => {
    batcher.push(e.sessionId, e.data)
    rolling?.handleData(e)
    codexRolling?.handleData(e)
    // Working/idle detection — the renderer is told only when the state changes
    let scanner = busyScanners.get(e.sessionId)
    if (!scanner) busyScanners.set(e.sessionId, (scanner = new BusyScanner()))
    const busy = scanner.push(e.data)
    if (busyState.get(e.sessionId) !== busy) {
      busyState.set(e.sessionId, busy)
      send('session:busy', { sessionId: e.sessionId, busy })
      scheduler?.handleBusy(e.sessionId, busy) // releases a schedule that is waiting on idle
      // The agent's busy state flipped. There is no completion candidacy judged here any more —
      // that whole notion is gone with the declared boundary. What this feeds is the Work Unit
      // collector's git-operation attribution window (EG §26): busy → true opens the registration
      // (onSessionBusy), busy → false closes it (onSessionIdle) — nothing about whether a task is
      // done. If the collector is off, these calls do nothing.
      //
      // **시작 쪽도 함께 알린다.** 그 구간 안에서 옮겨진 HEAD 는 **이 세션이 만든 것**이고, 그것을
      // 알려 주는 신호가 앱에는 이것 하나뿐이다 — 에이전트가 터미널에 치는 커밋을 Astera 가 미리
      // 등록할 길은 없다(수집기의 onSessionBusy 주석).
      //
      // **그 신호를 믿을 수 있는지도 여기서 판정해 넘긴다.** orchIsBusy 가 바로 아래에서 같은
      // 판정을 하고 값 대신 null 을 돌려주는 그 이유다 — codex 의 창 제목은 장식이라 이 자리가
      // 초당 여러 번 뒤집히고, 그것을 그대로 등록하면 그 프로젝트의 외부 변경이 세션이 사는 동안
      // 통째로 삼켜진다. cwd 와 이 판정을 둘 다 여기서 찾는 이유는 같다: 세션의 첫 턴은 수집기의
      // 첫 회차보다 먼저 바빠질 수 있어 수집기의 세션 목록이 아직 비어 있다. busy 가 **바뀔 때만**
      // 도는 자리라 list() 비용은 문제되지 않는다(orchIsBusy 가 같은 목록을 같은 방식으로 뒤진다).
      if (busy) {
        const s = core.sessions.list().find((x) => x.id === e.sessionId)
        if (s) workUnitCollector.onSessionBusy(e.sessionId, s.cwd, busySignalTrusted(s))
        if (s && busySignalTrusted(s)) needs.working(e.sessionId)
      } else {
        void workUnitCollector
          .onSessionIdle(e.sessionId)
          .catch((err) => orchLog(`work unit idle failed: ${String(err)}`))
      }
    }
    try {
      if (slack?.ownership.local() !== false) slack?.notifier.handleData(e) // limit detection for non-rolling sessions (a Slack-owning Host reads the same output)
    } catch {
      /* A Slack failure does not block the session */
    }
    // Collecting the worker output tail (for worker-read) — for a session that is not tracked this
    // costs one Map lookup. **Do not wrap this in stripAnsi here**: arguments are evaluated before
    // push is entered, so that would put a regex on every byte of this hot path even with the toggle
    // off. Escape stripping lives inside push, behind the gate (tail.ts).
    orchTails.push(e.sessionId, e.data)
  }
  /** What an ended session costs the app, whichever manager it came from. `core.sessions.onExit` and
   *  `core.chat.onExit` are both this function: a chat session's exit has to reach the renderer as the
   *  same `session:exit` a pty's does (that is what marks its tab ended and closes its agent tab), and
   *  every other consumer here — the agent-browser run, the Slack notice, the Work Unit collector, the
   *  coordinators — reasons about a session id, not about how that session's process was spawned. The
   *  handful of things that are genuinely per-kind are NOT here: the pty's own cleanup (busy scanners,
   *  the rolling coordinators) is harmless for a chat id and is left where it was, and the chat's own
   *  (attention, the rollout watcher) lives in the chat subscriber below, next to the events that set
   *  them up. */
  // The exit of a session a Host roll is replacing waits until the new session is adopted, the rekey
  // forwarded and the mirror moved (S6 §3.4, withHostRollHold), so the renderer replaces the old tab
  // rather than closing it, and the app's orchestration tap finds the Dispatch already rekeyed.
  // installHostRollExit sets this one held handler as both core.sessions.onExit and core.chat.onExit (S6-20).
  /** When a person last typed into each session in this app's tabs (the renderer's `sessions.write`,
   *  terminal reports left out), by session id. A finished Run's sessions end once nobody has typed into
   *  them for a while (dispatchLoop.ts, FINISHED_RUN_GRACE_MS); the app's own writes (a nudge, a prompt)
   *  go through core.sessions.write directly and are not here. An entry goes with its session's exit
   *  (below), except a lost-sight one: that session is still running in the Host. */
  const personInputAt = new Map<string, number>()
  installHostRollExit(hostRollView, [core.sessions, core.chat], (e: { sessionId: string; exitCode: number }): void => {
    adoptedNative.delete(e.sessionId)
    hostOwned.delete(e.sessionId)
    batcher.flush()
    // Before the renderer hears about it, because that is what closes the tab. A run outlives its
    // session by up to the whole script deadline, and its next open() would find no guest, ask for a
    // tab, and be handed a fresh one built for a session that has already exited — tagged "agent",
    // and with no second session:exit ever coming to close it again.
    agentRuns.stop(e.sessionId)
    send('session:exit', e)
    rolling?.handleExit(e)
    codexRolling?.handleExit(e)
    codexRollout?.unregister(e.sessionId) // stop polling the rollout of a dead session
    scheduler?.handleExit(e) // clean up the schedule entry
    forgetAttentionOnExit(attention, e.sessionId, e.exitCode) // drop the Map entry (its own doc above)
    forgetAttentionOnExit(pendingPrompt, e.sessionId, e.exitCode) // same guard: a lost-sight exit keeps the capture
    forgetAttentionOnExit(sessionAttention, e.sessionId, e.exitCode) // same guard
    forgetAttentionOnExit(needs, e.sessionId, e.exitCode) // same guard
    forgetAttentionOnExit(hostWiring?.declined, e.sessionId, e.exitCode) // same guard
    forgetAttentionOnExit({ forget: (id) => personInputAt.delete(id) }, e.sessionId, e.exitCode) // same guard
    closeConversationOnExit(conversationSessions, e.sessionId, e.exitCode) // stop the follow (its own doc above)
    // The session ended (WU §14-4) — observation stops here, so any Work Unit still `active` is
    // interrupted, not completed; it waits on the How It Works screen until the person closes it.
    // A usage-limit roll's exit is not this case — the collector's `onSessionForked` re-keys the
    // unit onto the resumed session's id before this fires, so there is nothing left here to
    // interrupt (see that method's doc for the ordering this depends on).
    // Not for an exit that only means the app lost sight of the session, the same rule the line
    // below applies to the coordinator slot. This one is guarded here rather than inside the
    // collector because the collector is not wrong: `onSessionExit` is written for a session that
    // ended, and on that premise closing the busy registration, clearing the run state and marking
    // every active unit INTERRUPTED_BY_SESSION_END are all correct. It is the premise that is false
    // during a reconnect, and the premise belongs to the caller. Without this a socket blip leaves a
    // false interruption standing against a live session until a person clears it from the screen.
    if (e.exitCode !== PTY_LOST_SIGHT_EXIT_CODE)
      void workUnitCollector
        .onSessionExit(e.sessionId)
        .catch((err) => orchLog(`work unit exit failed: ${String(err)}`))
    // The exit code goes with the id: an exit that only means the app lost sight of the session must
    // not empty the slot. See `releaseCoordinator` itself for why refusing is the whole fix.
    // 이 세션이 어느 Run 의 관리자였다면 그 칸을 비운다 — 롤 창(EXIT_DEFER_MS)이 지난 뒤에: 롤이 다시
    // 띄운 코디네이터라면 그 사이 롤 탭이 칸을 새 세션으로 옮겨 두어, 옛 id 로는 칸을 찾지 못한다 (S6 R14).
    // The server's `stop()` cancels the releases still waiting (`coordinatorReleases.cancelAll`), so none
    // commits after it; before the first boot `releaseCoordinator` is null and nothing is armed.
    if (releaseCoordinator) coordinatorReleases.defer(releaseCoordinator, e, orchLog)
    // Task 7's tab-resume briefing file is no longer deleted here — see tabResumeDir's own comment
    // above (fix wave 7, finding 1 (CRITICAL)) for why a per-exit delete keyed to this id was wrong:
    // it fired for the *old* session a smart resume had just written the briefing under, while the
    // *new* session that needs to read it was still booting.
    // An exited session clears busy and disposes its scanner
    busyScanners.delete(e.sessionId)
    if (busyState.get(e.sessionId)) send('session:busy', { sessionId: e.sessionId, busy: false })
    busyState.delete(e.sessionId)
    try {
      // exit notification — delayed 3s, cancelled on a rolling switch. A Slack-owning Host sources every exit (P6).
      if (slack?.ownership.local() !== false) slack?.notifier.handleExit(e)
    } catch {
      /* A Slack failure does not block the session */
    }
    // Handling Dispatch termination for orchestration. **곧바로 부르지 않는다** — 롤링의 kill 이 만든
    // exit 가 살아 있는 워커의 Dispatch 를 닫는 것을 막기 위해 OrchRollTap 이 EXIT_DEFER_MS 만큼
    // 미뤄 두고, 그 창 안에 session:rolled 가 오면 취소한다(rollTap.ts 머리말).
    // **탭이 유일한 경로다.** orch 와 orchRollTap 은 바로 이어지는 두 줄에서 함께 대입되므로(시작
    // 전에는 둘 다 null), 탭이 없는데 orch 만 있는 상태는 시작 전에는 존재하지 않는다 — 도달하는
    // 유일한 경우는 stop() 이 탭을 null 로 되돌린 **뒤**, 즉 종료(quit) 중이다. 그때 도착한 exit 는
    // 일부러 버린다 — dispose() 의 정책과 같다: 열린 채 남은 Dispatch 는 다음 실행에서 store.load 의
    // 재시작 정리가 outcome_unknown 으로 처리하며 Task 는 건드리지 않는다.
    //
    // **Except before the first tap.** The startup sweep's `pty-attach` makes the Host leave these
    // exits to this app while `bootOrch` is still on its way to building the tap, so they wait in
    // `exitsBeforeTap` and are replayed into it (review of Task 12, I2). After that drain, a null tap is
    // the quit above again.
    if (orchRollTap) orchRollTap.onExit(e)
    else if (exitsBeforeTap.hold(e) === 'full')
      orchLog(`exit of session=${e.sessionId} dropped: too many exits arrived before orchestration started`)
  })
  /** Chat sessions' own log line, as this wiring block sees it. They are the Host's line processes, so
   *  their notices belong in the same file the Host's own do. Read from `hostWiring` here rather than
   *  through the reattach sweep's `hostLog`, which is declared inside a closure that runs much later
   *  than this subscriber. Named for the wiring, not for chat, because `core.ts` already has a
   *  `chatLog` of its own that writes `chat.log` — two different files, two different names. */
  const chatWiringLog = hostWiring?.log ?? ((): void => {})
  /** The sessions whose transcript lookup is in flight right now — see findClaudeChatTranscript. */
  const findingChatTranscript = new Set<string>()
  /** Looks up a claude chat session's transcript by (accountId, threadId) through the history index and
   *  stores it in `chatTranscripts` on a hit. A miss is not an error — the file appears with the
   *  session's first turn, so `ready` can easily run before it exists — the `status` branch below
   *  retries this on every later status change until it lands (a cheap directory probe when it keeps
   *  missing, since `locate` gives up on a `readdir`/`access` failure rather than throwing). One lookup
   *  per session at a time: a status can change several times inside one probe, and without that the
   *  retries would pile up, every one of them reading the same directory for the same answer.
   *
   *  A hit is kept only while the thread it was looked up for is still the session's. The id can change
   *  under a lookup that is already in flight — a `/clear` starts a new conversation with a new id, and
   *  the `ready` branch below drops the stored entry for exactly that reason — and the in-flight guard
   *  above is keyed by session, so the newer call returns at its first line and the older answer is the
   *  one that resolves. Without this check that answer would write the dead conversation's file back
   *  and, worse, disarm the retry: the `status` branch looks again only while the map has nothing for
   *  this session. The comparison is sound because the manager assigns `info.threadId` before it calls
   *  its subscribers, so by the time any lookup resolves it already names the newest thread. */
  const findClaudeChatTranscript = (sessionId: string, accountId: string, threadId: string): Promise<void> => {
    if (findingChatTranscript.has(sessionId)) return Promise.resolve()
    findingChatTranscript.add(sessionId)
    return core.history
      .transcriptPathById(accountId, threadId)
      .then((p) => {
        if (p && core.chat.info(sessionId)?.threadId === threadId) {
          chatTranscripts.set(sessionId, p)
          // The second half of what a pty chain reads off its statusLine. A claude chat session's file
          // does not exist at `ready`, so this lookup — not that event — is the moment the chain can be
          // told where its transcript is, and until it is told the limit tail has nothing to read.
          rolling?.onChatMeta(sessionId, { claudeSessionId: threadId, transcriptPath: p })
        }
      })
      .catch((err) => chatWiringLog(`chat ${sessionId}: transcript lookup failed: ${String(err)}`))
      .finally(() => findingChatTranscript.delete(sessionId))
  }
  /** Everything one chat session's adapter reports, in one subscriber (chat-sessions design §6). The
   *  event always goes to the renderer — the chat pane is driven entirely by this channel — and four
   *  of the seven kinds also settle something in main:
   *
   *  `ready` is the first moment the thread's identity exists, and it is the only moment the rollout's
   *  path is offered to us. Registering it with the **existing** watcher rather than teaching anything
   *  a second way to find a rollout is what makes every codex-shaped feature work for a chat session
   *  without knowing it is one: `sourceFor` reads the conversation through `rolloutPathFor`, the usage
   *  chips read `usage(sessionId)`, and `conversation.model` reads the model off the same file. That
   *  registration is for codex sessions only — claude writes no rollout at all, so the watcher would
   *  scan for a file that will never exist; a claude chat session's transcript is instead looked up by
   *  id through `findClaudeChatTranscript` and kept in `chatTranscripts` for `sourceFor`.
   *
   *  `ready` is also where a rolling chain is handed the identity a pty chain reads off its statusLine
   *  (slice 4c) — a chat session never calls that hook, so the two facts are pushed in from here
   *  instead. Half of the claude pair arrives later, with the transcript lookup.
   *
   *  `status` is the attention value. A chat session has no hook stream to infer one from — the
   *  adapter says outright what the session is doing, which is why `attention.set` exists. It also
   *  doubles as the retry for a claude transcript lookup that missed on `ready` (the file is not
   *  written until the session's first turn).
   *
   *  `rateLimit` is the chain's limit signal — the protocol says outright what a pty chain has to read
   *  off the screen.
   *
   *  `exit` drops both, plus the transcript entry. The rest of an exit is the pty's (`onSessionExit`,
   *  assigned just above) — including both coordinators' own `handleExit`, which is why disposing the
   *  chain is not on this list. */
  core.chat.subscribe((sessionId, event) => {
    send('chat:event', { sessionId, event })
    // Answering one card of two moves no status, and the next is asked now (IDE-04)
    if (event.type === 'request') needs.changed()
    // Plugin Phase 3 (N3): every chat of this app's adapters, for the Host's session events, whoever owns Slack. The
    // Host drops a signal for a chat whose adapter it holds itself, so a Host-held chat is recorded once.
    if (event.type === 'status' || event.type === 'request') {
      const info = core.chat.info(sessionId)
      const provider = core.chat.state(sessionId)?.provider
      hostWiring?.sessionSignals?.chat(
        { id: sessionId, kind: 'chat', ...(info?.title ? { title: info.title } : {}), ...(provider ? { provider } : {}), ...(info?.cwd ? { cwd: info.cwd } : {}) },
        event
      )
    }
    // Slack hears every event of a registered chat session (slice 4 design §7.1); unregistered ones
    // return at the notifier's first line. The transcript path is a getter because Claude's file exists
    // only after the first turn and Codex names its rollout at `ready` — the summary reads it when the
    // turn ends, not when the session starts.
    //
    // While a Host owns Slack, the events the notifier reads (never an exit: the Host sources those, P6)
    // are forwarded to it with the account and the transcript path known now (P11). The Host drops one for
    // a session whose adapter it holds itself, so a Host-held chat is announced once.
    if (slack?.ownership.local() !== false) {
      slack?.notifier.onChatEvent(sessionId, event, {
        provider: core.chat.state(sessionId)?.provider ?? 'codex',
        transcriptPath: () => chatTranscripts.get(sessionId) ?? codexRollout?.rolloutPathFor(sessionId) ?? null
      })
    } else if (isForwardedChatEvent(event)) {
      const accountId = core.chat.info(sessionId)?.accountId
      if (accountId)
        slack.ownership.forward({
          kind: 'chat',
          sessionId,
          accountId,
          event,
          provider: core.chat.state(sessionId)?.provider ?? 'codex',
          transcriptPath: chatTranscripts.get(sessionId) ?? codexRollout?.rolloutPathFor(sessionId) ?? null
        })
    }
    if (event.type === 'ready') {
      const info = core.chat.info(sessionId)
      if (!info) return
      // The thread is the conversation a history resume names (a `/clear` names a new one): the profile the session runs
      // as is written down by it, never waited on
      void core.profileConversations.learned(sessionId, event.threadId)
      // The rollout watcher is codex's: claude writes no rollout at all, so registering a claude session
      // would set the watcher scanning for a file that is never going to be there (once a second, each
      // one an ENOENT) and leave a log line saying it was looking.
      const provider = core.chat.state(sessionId)?.provider
      if (provider === 'codex') {
        try {
          // A chat session's turn end is announced from the protocol (onChatEvent above); the
          // watcher's own callback would make it two, so it is told not to notify on this one.
          if (event.rolloutPath === null) {
            // The thread exists but codex has not named its file yet. Registering unmapped (but with
            // the thread id already in hand) lets the watcher's own scan find the file by cwd and time,
            // exactly as it does for a terminal session that has not had its first turn, while
            // codexSessionIdFor answers this thread's id right away instead of waiting on that scan —
            // logged because a session that stays unmapped is mute (no conversation, no chips) and
            // nothing else would say why.
            chatWiringLog(`chat ${sessionId}: thread ${event.threadId} has no rollout path; the watcher will scan for it`)
            codexRollout?.register(info, undefined, event.threadId, { notifyTurns: false })
          } else codexRollout?.register(info, event.rolloutPath, event.threadId, { notifyTurns: false })
        } catch (err) {
          /* A failed rollout-watcher registration does not take the chat session down */
          chatWiringLog(`chat ${sessionId}: rollout registration failed: ${String(err)}`)
        }
        // The rolling chain learns the same pair from the same event, and this is the only moment it is
        // offered: the coordinator's own locate poll is a filesystem search, and for a session that
        // resumed a thread the file it would find is older than the search window. A session with no
        // chain returns at attachChat's first line.
        codexRolling?.attachChat(sessionId, event.threadId, event.rolloutPath)
      }
      if (provider === 'claude') {
        // A second `ready` means the thread id changed under the session — a `/clear` starts a new
        // conversation with a new id (claudeAdapter.ts). Its transcript file does not exist yet: it is
        // written with that conversation's first turn. Dropping the old entry is what re-arms the
        // retry, since the `status` branch below looks again only while the map has nothing for this
        // session, and the pane's follow re-seats itself onto the new file through `sourceFor`.
        // A resumed session's file, found at spawn, is this same thread's and stays
        // (keepsChatTranscriptOnReady).
        const kept = chatTranscripts.get(sessionId)
        if (!keepsChatTranscriptOnReady(kept, event.threadId)) chatTranscripts.delete(sessionId)
        // The chain is told the thread id now and the transcript path when the lookup below lands —
        // `applyMeta` applies whichever half it is given and ignores the other, so the two calls
        // complete the pair between them. The path is null here unless the file was kept just above:
        // otherwise at `ready` the file this conversation will be written to does not exist yet. On a
        // `/clear` this same call re-points the chain at the new thread.
        rolling?.onChatMeta(sessionId, {
          claudeSessionId: event.threadId,
          transcriptPath: chatTranscripts.get(sessionId) ?? null
        })
        // A `/clear` gives the conversation a new id; the schedule is keyed by the old one, so it is
        // re-keyed here for every ready (a codex thread id never changes, so the scheduler's own
        // same-key guard makes this a no-op there — but claude is the only provider that reaches this
        // branch anyway).
        scheduler?.relearn(sessionId, event.threadId)
        void findClaudeChatTranscript(sessionId, info.accountId, event.threadId)
      }
    } else if (event.type === 'status') {
      attention.set(sessionId, event.status)
      // The scheduler's busy signal for a chat session (slice 4 design §5.5): a pty's comes from the
      // OSC scanner, a chat session's from the protocol itself. `waiting` (a card is open) is busy too.
      scheduler?.handleBusy(sessionId, event.status !== 'idle')
      // A chat chain reads its health off a completed turn (spec §14.6), so both coordinators hear the
      // status; the one without a chain for this session returns at onChatStatus's first line.
      rolling?.onChatStatus(sessionId, event.status)
      codexRolling?.onChatStatus(sessionId, event.status)
      if (!chatTranscripts.has(sessionId) && core.chat.state(sessionId)?.provider === 'claude') {
        const info = core.chat.info(sessionId)
        if (info?.threadId) void findClaudeChatTranscript(sessionId, info.accountId, info.threadId)
      }
    } else if (event.type === 'rateLimit') {
      // What the limit phrase on a screen is to a pty chain. Only the claude coordinator is told, and
      // not because of a provider check: the claude adapter is the only one that produces this event
      // at all — codex opts out of `account/rateLimits/updated` at initialize (OPT_OUT_NOTIFICATIONS)
      // and `effectsOf` emits none — so asking which provider it is could not change the outcome. A
      // session with no chain returns at onChatLimit's first line.
      rolling?.onChatLimit(sessionId, event.info)
      // Only a signal that carried both windows is kept. One inferred from a rejected turn has no
      // figures at all, and storing its nulls would drop the pair a warning had just delivered.
      if (event.info.windows) rememberChatUsage(sessionId, { limits: event.info.windows })
    } else if (event.type === 'usage') {
      rememberChatUsage(sessionId, { context: event.context })
    } else if (event.type === 'exit') {
      attention.forget(sessionId)
      needs.forget(sessionId)
      codexRollout?.unregister(sessionId)
      chatTranscripts.delete(sessionId)
      chatUsage.delete(sessionId)
    }
  })
  // run output and status to the renderer
  // Batched as session output is (second pass M2-6: one message per pty chunk), and flushed before the status or exit
  // that must follow the last of it.
  /** Each run's output length after its last chunk, sent with the batch it ends (second pass R2-7). */
  const runEnds = new Map<string, number>()
  const runBatcher = new DataBatcher(16, (runId, data) => send('run:data', { runId, data, end: runEnds.get(runId) }))
  const terminalBatcher = new DataBatcher(16, (id, data) => send('terminal:data', { id, data }))
  core.run.onData = (e) => {
    runEnds.set(e.runId, e.end)
    runBatcher.push(e.runId, e.data)
  }
  core.run.onStatus = (e) => {
    runBatcher.flush()
    if (e.status === 'exited') runEnds.delete(e.runId)
    send('run:status', e)
    // A person's run of a configuration with a test report leaves its result (Phase 3 Part 2)
    if (e.status === 'exited' && e.validation !== true) void recordTestRun(e)
    // A validation run's exit comes through this one channel too — RunManager has one onStatus.
    // Every other run's exit flows in as well; TaskValidator ignores a runId that is not a queue head.
    if (e.status === 'exited') orchValidator?.onRunExit({ runId: e.runId, exitCode: e.exitCode ?? 1 })
  }
  // project terminal output and exit to the renderer
  core.terminal.onData = (e) => terminalBatcher.push(e.id, e.data)
  core.terminal.onExit = (e) => {
    terminalBatcher.flush()
    send('terminal:exit', e)
  }
  // 트랜스크립트가 바뀌었다는 신호는 이 하나뿐이다 — HistoryIndex 가 계정의 기록 디렉터리를 감시하고
  // 이미 Work Unit 이 쓰려던 것과 같은 값(150ms 디바운스 · 1000ms 상한)으로 접어서 부른다. 감시자를
  // 하나 더 세우지 않고 여기에 얹는다.
  core.history.onUpdated = () => {
    send('history:updated', { total: 0 })
    workUnitCollector.onTranscriptChanged()
  }
  // "Scanning Codex history… N/M" while the rollout index reads heads it does not know yet
  core.history.onScanProgress = (e) => send('history:scan', e)
  // Accounts go out exactly as stored. There is no default-account flag to decorate: the default is decided
  // per provider from the list plus login state, and the renderer already holds both (useAccountStatus), so
  // it derives that itself with core/accounts/defaultAccount.ts.
  core.accounts.onChanged = (accounts) => {
    send('accounts:changed', { accounts })
    // Re-scan for unregistered dirs before reloading: a just-unregistered account has to become a ghost in
    // the same pass, or its history disappears from the sidebar until the next app start
    void core.refreshGhostAccounts().then(() => {
      send('accounts:ghostsChanged', { accounts: core.ghostAccounts() })
      return core.history.reload()
    })
  }

  // accounts
  ipcMain.handle('accounts.list', () => core.accounts.list())
  // A new account gets Astera's own skills and the shared extensions now, not at the next app or Host start
  // (Agent Control Plane release 1 design §4.6, inventory §4). With no Host the sync waits for its next start, which
  // syncs every account: the Host is the registry's one writer.
  const syncExtensionsAfter = (what: string): void => {
    void orchCall({ cmd: 'extensions-sync', args: {}, sessionId: '' })
      .then((r) => {
        if (r.status !== 200) orchLog(`extensions sync after ${what} answered ${r.status}`)
      })
      .catch((err: unknown) => orchLog(`extensions sync after ${what} did not run: ${String(err)}`))
  }
  const afterAccountAdded = (): void => {
    installStubsForCurrentToggles()
    syncExtensionsAfter('an account was added')
  }
  ipcMain.handle('accounts.create', async (_e, input) => {
    const account = await core.accounts.create(input)
    afterAccountAdded()
    return account
  })
  ipcMain.handle('accounts.import', async (_e, input) => {
    const account = await core.accounts.import(input)
    afterAccountAdded()
    return account
  })
  // 돌아가는 세션이 쓰는 계정은 지우지 않는다 — 판단은 accountRemovalBlockers(위)에 있고, 여기는
  // 세션 목록을 건네고 결과를 렌더러가 읽을 모양으로 바꾸는 일만 한다. 렌더러에도 같은 검사를 두면
  // 두 곳이 어긋날 수 있으므로 두지 않는다: 여기가 경계다.
  ipcMain.handle('accounts.remove', async (_e, id) => {
    const blockers = accountRemovalBlockers(id, allSessions())
    if (blockers.length > 0) return { ok: false as const, titles: blockers }
    await core.accounts.remove(id)
    return { ok: true as const, titles: [] as string[] }
  })
  ipcMain.handle('accounts.loginStatus', (_e, id) => core.accounts.loginStatus(id))
  ipcMain.handle('accounts.detect', () => core.detectAccounts())
  ipcMain.handle('accounts.ghosts', () => core.ghostAccounts())
  ipcMain.handle('accounts.email', (_e, id) => core.accountEmail(id))
  ipcMain.handle('accounts.emailOfDir', (_e, dir, provider) => core.accountEmailOfDir(dir, provider))
  ipcMain.handle('accounts.logout', (_e, id) => core.accountLogout(id))
  // A Codex account that took the import is brought in line with the shared plugins by the Host, in the background:
  // the import keeps the account's own plugin tables, which may now differ from what the Host would have written.
  ipcMain.handle('accounts.syncSettings', async (_e, id) => {
    const r = await core.accountSyncSettings(id)
    if (r.ok && providerOf(core.accounts.get(id)) === 'codex') syncExtensionsAfter('a settings import')
    return r
  })

  // sessions (resolving accountId to an Account is a plain lookup)

  /** A Claude resume, pointed at where the conversation actually is: the copy it continued in after
   *  being sent to the background, and never one a background session still holds — that throws
   *  `CLAUDE_IN_BACKGROUND`, which the renderer turns into a take-over offer that comes back here with
   *  `takeOverBackground` (core/sessions/claudeBackground.ts). A chat resume names the conversation
   *  with `resumeThreadId`, which for claude is the same session id. */
  async function claudeResumeOpts(opts: any): Promise<any> {
    const asked: string | undefined = opts.resumeSessionId ?? (opts.kind === 'chat' ? opts.resumeThreadId : undefined)
    if (!asked) return opts
    let account: Account
    try {
      account = core.accounts.get(opts.accountId)
    } catch {
      return opts // the spawn below reports the missing account
    }
    if (providerOf(account) !== 'claude') return opts
    const descriptor = descriptorOf(core.descriptors, account)
    const target = await claudeResumeTarget({
      sessionId: asked,
      transcriptPath:
        typeof opts.resumeTranscriptPath === 'string' && opts.resumeTranscriptPath ? opts.resumeTranscriptPath : undefined,
      takeOver: opts.takeOverBackground === true,
      run: claudeCliRunner(
        descriptor.cliFile,
        cliEnvFor({ base: process.env, account, descriptor, homeDir: os.homedir() })
      )
    })
    if (target.sessionId === asked) return opts
    orchLog(`history resume — ${asked} continued in ${target.sessionId} (sent to the background), resuming that`)
    return {
      ...opts,
      ...(opts.resumeSessionId ? { resumeSessionId: target.sessionId } : { resumeThreadId: target.sessionId }),
      resumeTranscriptPath: target.transcriptPath
    }
  }

  /** The app-wide permission mode as an agent profile's `inherit` reads it (Agent Profiles design §5). */
  const appWideYolo = async (): Promise<boolean> => core.appSettings.getAgentPermissionMode() === 'yolo'
  /** Stamps a profile's use after a spawn started from it (`agent-profiles-touch`), through the Host. Not awaited, and
   *  any failure (no Host, a deadline) is dropped: a stamp never fails or delays a spawn. */
  const touchAgentProfile = (id: string): void => {
    void orchCall({ cmd: 'agent-profiles-touch', args: { id }, sessionId: '' }).catch(() => {})
  }
  /** Release step 7, Task 5: the continue memo of a history row (main/continueBrief.ts), in the tab-resume folder, for a
   *  new session in `cwd`: `history.continueBrief` answers it and a spawn's `continueFrom` starts from it. A Claude or
   *  Codex row is read with its account's provider and the handoff memo its session left, as a history resume reads it.
   *  The accounts are the history index's (core.ts): the registered ones and the ghosts of deleted ones, so a deleted
   *  account's row is read with its folder's provider (fix round 2); every one of their folders is named to it, so no
   *  path into one reaches the memo (fix round 1). */
  const continueBriefFor = (entryId: string, cwd: string): ReturnType<typeof continueBriefOf> =>
    continueBriefOf(entryId, cwd, {
      dir: tabResumeDir,
      entry: (id) => core.history.entry(id),
      accounts: [...core.accounts.list(), ...core.ghostAccounts()],
      agentDirs: [path.join(os.homedir(), '.gemini'), ...HOME_PRESETS.map((p) => homeOf(p, process.env, os.homedir())), ...Object.values(core.agentAccountStore.accountDirs()).flat()],
      preview: (id) => core.history.preview(id),
      homedir: os.homedir(),
      log: orchLog,
      readHandoff: (id) => handoffs.lookup(id)
    })
  async function spawnSession(opts: any): Promise<SessionInfo> {
    // Release step 7, Task 5 (ruling 8): a new session briefed by a conversation of any agent (History's 세션 이어하기
    // to another agent), taken first (continueSpawn, main/continueBrief.ts). It is a new conversation: no resume id of any
    // kind reaches the guards, the copy or the spawns below, and the memo is its first prompt (a terminal the pointer, a
    // chat the text). No memo, or a Codex pointer the argv sanitizer would garble, refuses the spawn (`NO_CONVERSATION:
    // …`, `NOT_FOUND: …`, `POINTER_MANGLED: …`), logged, before anything is recorded, copied, prepared or started.
    let continuePrompt: string | undefined
    if (opts.continueFrom !== undefined) {
      const continued = await continueSpawn(opts, {
        provider: providerOf(core.accounts.get(opts.accountId)),
        brief: continueBriefFor,
        log: orchLog
      })
      opts = continued.opts
      continuePrompt = continued.prompt
    }
    // First, so the guards below look for a live tab on the conversation that will actually be resumed.
    opts = await claudeResumeOpts(opts)
    // Reopening the conversation of an active rolling chain from history returns the existing tab info
    // instead of spawning — this prevents a fork off the old transcript that the next relay overwrite
    // would erase.
    if (opts.resumeSessionId && rolling) {
      const live = rolling.findLiveByClaudeSession(opts.resumeSessionId)
      if (live) return live
    }
    if (opts.resumeSessionId && codexRolling) {
      const live = codexRolling.findLiveByCodexSession(opts.resumeSessionId)
      if (live) return live
    }
    // The same guard for a session the Host rolls (S6 Task 14): no coordinator here holds its chain, so
    // the two indexes above do not know it — the native id its note carried when it was adopted does.
    if (opts.resumeSessionId) {
      const live = liveByAdoptedNative(opts.resumeSessionId) ?? (await liveByHostNative(opts.resumeSessionId))
      if (live) return live
    }
    // The same guard for the resume path a 대화 has of its own. The two checks above read
    // `opts.resumeSessionId`, which a chat resume never sets — it carries the protocol thread id instead
    // (App.tsx's resumeFromHistory), and only a chat resume sets that — so resuming a thread as 대화
    // walked straight past them and started a second process on the same rollout. Both indexes are
    // consulted, and the outcome is the terminal path's own: hand back the session that is already on
    // that thread so its tab is focused instead of a rival being spawned.
    // It sits here, with its two siblings and above the persist below, because handing back an existing
    // tab must write nothing: a person who ticks 스케쥴 in the resume dialog for a 대화 that is already
    // open gets that tab back with no schedule armed on it, and an entry written to scheduler.json then
    // would pre-fill the next resume dialog as though it had been on.
    if (opts.resumeThreadId) {
      const liveChat = liveChatOnThread(opts.resumeThreadId, core.chat.list())
      if (liveChat) return liveChat
      const liveTerminal =
        codexRolling?.findLiveByCodexSession(opts.resumeThreadId) ??
        liveByAdoptedNative(opts.resumeThreadId) ??
        (await liveByHostNative(opts.resumeThreadId))
      if (liveTerminal) return liveTerminal
    }
    // Resuming re-stamps updatedAt when it revives a schedule. register() already knows the sessionKey,
    // so it never goes through learning (learnKey) and persistConfig is not called — meaning a resume
    // on its own does not refresh updatedAt, and a schedule someone resumes and uses daily would still
    // get quietly swept by the 30-day TTL. Restoring is the one unambiguous signal that "this schedule
    // is still alive", so the re-stamp happens here. Stamping on every firing would write to disk far
    // too often for a one-minute schedule, and having register() do it on every spawn would leak the
    // restore-versus-new distinction into the coordinator.
    // Fire-and-forget so a write failure cannot block session creation — the same contract index.ts
    // wraps schedulerConfig.set with ("a failed schedule-config write blocks nothing").
    // What gets enabled is settled by the resume modal (it reads the stored values through
    // sessions.resumeDefaults to seed its checkboxes). This line covers both cases — for a conversation
    // that had stored values it only re-stamps updatedAt, and for one where a schedule was just enabled
    // it creates a new entry in scheduler.json (set is an upsert).
    // This path is also the only place a codex schedule is persisted: codex has no statusLine, so
    // register() cannot obtain a sessionKey through learning (learnKey) (both on scheduler.ts's SchedulerCoordinator). Without
    // writing resumeSessionId (the rollout session id) as the key here, a codex schedule would exist
    // only for the session's lifetime and could never be prefilled on the next resume.
    // A chat resume falls back to resumeThreadId: opts.resumeSessionId is never set for one (a chat
    // resume carries the protocol thread id instead, in opts.resumeThreadId), and the chat manager's
    // own key is the thread id — claude's arrives only after the resumed session's first turn, same as
    // a fresh one's. Persisting under it here is what lets a schedule on a resumed chat be prefilled
    // the next time it is resumed, the same way sessions.resumeDefaults already does for a pty.
    // The same value answers "is this a resume at all, of either kind", which is what the transcript
    // copy below asks — hence the name rather than `resumeKey`.
    const resumeId = opts.resumeSessionId ?? opts.resumeThreadId
    if (resumeId && opts.schedule) {
      void core.schedulerConfig.set(resumeId, opts.schedule).catch(() => {})
    }
    const account = core.accounts.get(opts.accountId)
    // **The sandbox comes from the profile only** (final fix pass, minor 1; permission.ts: "never a caller's"): a
    // `sandbox` in the options is dropped, whoever sent it. The app's own start of a sandboxed session's work, a Job's
    // worker or coordinator, asks for it apart (`forceSandbox`, C3), and must have it: the prepares and spawns below are
    // told so (`sandboxRequired`), and a Claude start on Windows whose shell has no route into Codex's sandbox is refused
    // there in the reason's words (claude shell sandbox design D5), rather than started without one; the renderer's
    // handler clears that one.
    const forceSandbox = opts.forceSandbox === true
    // A reviewer of work a profile's switch sandboxed allows the deny rules only where the CLI has no sandbox (Task K fix
    // rounds 1 and 2): it then starts as a sandboxed profile's session does there, rather than being refused. A reviewer
    // of a sandboxed session's work never asks (review.ts), so C3's refusal holds for it
    const forceSandboxDenyOnly = opts.forceSandboxDenyOnly === true
    {
      // A caller's `sandboxRequired` too (Task 4 review M3): only the forced paths below set it
      const { sandbox: _callerSandbox, forceSandbox: _forced, forceSandboxDenyOnly: _denyOnly, sandboxRequired: _callerRequired, ...withoutSandbox } = opts
      opts = withoutSandbox
    }
    const sandboxRequired = forceSandbox && !forceSandboxDenyOnly
    // The agent profile it names, by id or name (Agent Profiles design §5): the session keeps the profile's real id, and
    // the profile's permission decides the bypass when the caller gave none. One that is not found is logged and
    // dropped, and the session starts with the app-wide mode as a dialog spawn without a profile does (the dialog sent
    // no bypass, so dropping only the id would have left it asking); a profile store that cannot be read refuses the
    // spawn with its repair, since the profile in it may ask or sandbox. With none named, nothing here changes the options.
    // A profile that resolves also gives its sandbox switch (sandbox design §6), which the prepares and spawns below, a
    // terminal's or a chat's, read from the options.
    if (opts.agentProfileId !== undefined) {
      const { agentProfileId, ...rest } = opts
      const resolved = await appProfileSpawn({
        profileDir: app.getPath('userData'),
        agentProfileId,
        bypassPermissions: opts.bypassPermissions,
        appWideYolo,
        log: orchLog
      })
      opts = { ...rest, ...resolved }
    }
    if (forceSandbox) opts = { ...opts, sandbox: true }
    // A resume names its conversation now: the profile it resumes as is written down by it, as the schedule is above
    if (resumeId && opts.agentProfileId !== undefined) void core.profileConversations.record(resumeId, opts.agentProfileId)
    // win32: a CLI installed since this app started is not on its PATH yet; the Path Windows keeps is
    // read again first (at most every 30 s, and only when the CLI is missing: core/sessions/windowsPath.ts).
    if (account) await ensureOnWindowsPath([providerOf(account)])
    if (account) await ensureInstallDirOnPath([providerOf(account)]) // macOS and Linux: Claude Code installed since this process started (installDirPath.ts)
    // Resolves and passes the provider of every account in the roll chain — the manager rejects a mix.
    // The rollAccountIds combination the modal settled on is checked here as well.
    //
    // What is checked is only the provider mix. An id that no longer resolves keeps its place in the
    // chain — neither coordinator's register() filters unknown ids out — and where that surfaces is the
    // roll: pickAvailable sees ids only, so a chain whose only usable index is a removed account reaches
    // roll(), which cannot resolve it and gives up on that attempt. What now happens instead of going
    // quiet: that abort schedules its next attempt, so the worker stays visible as waiting and retries
    // rather than sitting idle. The worker will keep failing for as long as the id is unresolvable, and
    // the log line per retry is what tells someone to re-add the account or close the session. Adding
    // that filter is a behaviour change and its own follow-up, not a thing this line does.
    const rollProviders = opts.rollAccountIds?.map((rid: string) => {
      try {
        return providerOf(core.accounts.get(rid))
      } catch {
        return providerOf(account) // an account id that is gone — counted as the primary's so a stale id alone does not read as a mix
      }
    })
    // Resuming under a different account: copy the session file into the target account's folder, then
    // resume. The source is only read (the original account's file is untouched), and for the same
    // account src === dest so copyTranscript is a no-op. A failed copy does not block the resume —
    // worst case the session is not found and a new one starts, with no data loss. Cross-provider
    // combinations are blocked by ResumeDialog (resumeAccountOptions), so only same-provider ones
    // reach here.
    //
    // **This runs for a chat session too, which is why it sits above the fork.** The CLI reads the
    // conversation out of the account folder it is launched under whichever way it is driven — claude
    // from `--resume=<id>` argv, codex from the thread id it is asked to resume — so a chat session
    // reopened under another account needs the same copy a pty one does (spec §8.4), and the chain it
    // may register just below wants the same `resumeTranscriptDest` handed over.
    // Where the resumed session's transcript ends up. Kept beyond the copy because codexRolling needs
    // it: `codex resume` appends to this file instead of creating a new rollout, so the coordinator's
    // creation-time search can never find it and the path has to be handed over (see attachRollout).
    let resumeTranscriptDest: string | undefined
    // Whether that file was written by the account we are about to resume it under. codex rolling needs
    // it and this is the only side that can answer: the destination was built from the target account's
    // own configDir, so it equals the source exactly when the account did not change. See
    // CodexRollingCoordinator.register — a reopened conversation's own limit records may only be
    // believed for the account that produced them.
    let resumeSameAccount = false
    // Smart Resume — `SPEC §11.5` 가 `--resume` 발원지로 꼽은 셋 중 **세 번째** 자리다(앞의 둘은
    // `claudeCoordinator.ts`·`codexCoordinator.ts` 의 `roll()`). 설정이 켜져 있고 브리핑이 실제로 만들어지면 대화를
    // 복사하지도 `--resume` 하지도 않는다: 백지 세션을 띄우고 그 브리핑을 가리키는 한 줄만 싣는다.
    //
    // **복사보다 먼저 묻는다.** 브리핑은 원본 대화 파일을 읽어야 하는데(읽기만 한다), 백지로 갈지
    // 정해지기 전에 복사부터 하면 백지 재개에서 아무도 열지 않을 파일을 target 계정 폴더에 남긴다.
    // 두 코디네이터가 `roll()` 에서 브리핑을 복사 앞으로 끌어올린 것과 같은 이유다.
    //
    // **설정이 꺼져 있으면 브리핑을 아예 만들지 않는다.** `buildTabResumeText` 의 'handover' 는
    // 파일을 쓰는 부수 효과가 있다 — 쓰지도 않을 브리핑 파일을 재개할 때마다 남길 이유가 없다
    // (codexCoordinator.ts 의 `tabFallback = strategy === 'smart'` 와 같은 판단).
    //
    // **A chat resume is deliberately not offered this.** The condition stays on `opts.resumeSessionId`,
    // which only a pty resume sets — a chat resume carries `opts.resumeThreadId` instead. It is out of
    // this slice, not impossible: the cancellation the pty path relies on is dropping `resumeSessionId`
    // from what `core.sessions.spawn` turns into argv, and a chat session has no one equivalent to drop
    // (claude's resume is argv, codex's is a protocol call the adapter makes on its own), so a
    // blank-slate chat resume is its own piece of work. The copy below is not gated this way — that
    // half is shared.
    let blankSlatePrompt: string | undefined
    if (opts.resumeSessionId) {
      const strategy = core.appSettings.getResumeStrategy()
      const provider = providerOf(account)
      const briefing =
        strategy === 'smart'
          ? await buildTabResumeText(opts.resumeSessionId, 'handover', {
              cwd: opts.cwd,
              provider,
              // 원본 계정 쪽 파일이다. 아직 복사하지 않았으므로 이 경로가 유일한 대화이고, 이
              // 함수는 그것을 읽기만 한다. 모르면 null — 그러면 대화 증거가 없어 브리핑이
              // 만들어지지 않고, 아래는 기존 경로를 그대로 지난다.
              transcriptPath: opts.resumeTranscriptPath ?? null,
              log: orchLog,
              dir: tabResumeDir,
              readHandoff: (id) => handoffs.lookup(id)
            })
          : null
      const plan = historyResumePlan({ strategy, provider, briefing })
      // 뭉개짐 거부는 로그가 없으면 조용히 영구화된다 — userData 경로에 `["&|<>^%]` 가 하나 있으면
      // 이 설치본의 codex 사이드바 재개는 매번 여기서 거부되는데, 그 사실이 어디에도 남지 않는다
      // (codexCoordinator.ts 의 F6 이 같은 자리에서 고친 것과 같은 사고).
      if (plan.mangled)
        orchLog(
          `history resume — smart resume refused, the briefing pointer would be mangled by the argv sanitizer, falling back to --resume session=${opts.resumeSessionId}`
        )
      if (plan.blankSlate) {
        blankSlatePrompt = plan.initialPrompt
        orchLog(
          `history resume — blank-slate resume of ${opts.resumeSessionId} account=${account.label}`
        )
      }
    }
    // `resumeId` rather than `opts.resumeSessionId`: this half runs for both kinds, and a chat resume
    // names the conversation with `opts.resumeThreadId`. `blankSlatePrompt` can only be set on the pty
    // path, so for a chat resume the first condition is always true.
    if (
      !blankSlatePrompt &&
      resumeId &&
      typeof opts.resumeTranscriptPath === 'string' &&
      opts.resumeTranscriptPath
    ) {
      try {
        // Assembling the target path is the job of the per-provider history strategy — whoever knows
        // the disk layout builds the path. This used to pick between two mappers here.
        const dest = descriptorOf(core.descriptors, account).history.mapTargetPath(
          opts.resumeTranscriptPath,
          account.configDir
        )
        resumeTranscriptDest = dest
        resumeSameAccount = samePath(opts.resumeTranscriptPath, dest)
        await copyTranscript(opts.resumeTranscriptPath, dest)
      } catch {
        /* A failed copy is ignored */
      }
    }
    // A chat session is a line process, not a pty, and what follows this line does not apply to one:
    // no statusLine, and no orchestration env — an orchestrated worker is driven by writing to a
    // terminal, which this session does not have. So it forks here and hands back the SessionInfo its
    // own manager built. Two things used to be on that list and no longer are: the schedule (no shell
    // to send a scheduled command to), which stopped being true once delivery started going through
    // the session driver (Task 2), and rolling, which slice 4c wires in below — that is also why the
    // transcript copy above is no longer past this fork, since a chat chain rolled onto another
    // account needs the same file handed over that a pty chain does.
    // `core.chat.spawn` picks the process and adapter by the account's provider (Task 4) — a failure
    // building either one is left to propagate, and the renderer shows it in the same toast it shows
    // for any failed spawn.
    if (opts.kind === 'chat') {
      // The provider mix is rejected before anything is spawned, exactly as it is for a pty — there
      // the verdict is `core.sessions.spawn`'s, which is handed `rollProviders` above, and a chat
      // spawn does not go through that manager. Same rule, same error: the two coordinators are
      // separate implementations and a chain cannot be half of each.
      if (rollProviders && rollProviders.length > 0 && rollProviders.some((p: Provider) => p !== rollProviders[0]))
        throw new Error('ROLL_MIXED_PROVIDER: cannot roll a mix of Claude and Codex accounts')
      // design F5 fix round 1 (Important 2): read from `core.bypassSignalFor`, a synchronous cache
      // `createCore` warms once at startup — never a fresh probe here. The probe itself spawns a shell
      // (`cliLocate.ts`'s `locateCli`, up to a 15s timeout on a hung one) and this is the path
      // "왜 시작 버튼이 안 눌리나" exists to keep fast; paying that cost on every chat spawn was fix
      // round 1's own Critical finding.
      const bypassSignal = core.bypassSignalFor(providerOf(account))
      await core.capabilities.refresh(account, opts.agentProfileId)
      // The profile's sandbox: the folder's git layout read for the synchronous spawn, and on Windows the account's Codex
      // home asked whether it is set up; a refusal reaches the toast like any failed spawn (설정하기 for an account not set up)
      await core.chat.prepare({ account, cwd: opts.cwd, ...(opts.sandbox === true ? { sandbox: true } : {}), ...(sandboxRequired ? { sandboxRequired: true } : {}) })
      const chatInfo = core.chat.spawn({
        account,
        cwd: opts.cwd,
        resumeThreadId: opts.resumeThreadId,
        bypassPermissions: opts.bypassPermissions === true,
        schedule: opts.schedule,
        slackNotify: opts.slackNotify === true,
        rollAccountIds: opts.rollAccountIds,
        rollPrompt: opts.rollPrompt,
        // Chat takeover: what a Host does with a prompt nobody is there to answer. Hold unless asked.
        unattendedPermission: isUnattendedPermission(opts.unattendedPermission) ? opts.unattendedPermission : 'hold',
        bypassSignal,
        // Release step 7, Task 5: the continue memo's text, sent as its first message
        ...(continuePrompt !== undefined ? { initialPrompt: continuePrompt } : {}),
        ...(opts.agentProfileId !== undefined ? { agentProfileId: opts.agentProfileId } : {}),
        ...(opts.sandbox === true ? { sandbox: true } : {}),
        ...(sandboxRequired ? { sandboxRequired: true } : {})
      })
      if (opts.agentProfileId !== undefined) touchAgentProfile(opts.agentProfileId)
      // A claude chat resume's transcript already exists, so it is found now rather than at `ready`:
      // the conversation view asks for it the moment the tab appears, and an empty answer there reads
      // "no record yet" until its next retry, two seconds on (measured 2026-10-07). A miss changes
      // nothing — `ready` and `status` look again as they always did.
      if (providerOf(account) === 'claude' && opts.resumeThreadId)
        await findClaudeChatTranscript(chatInfo.id, account.id, opts.resumeThreadId)
      // The schedule is the one feature this slice attaches to a chat session (chat-sessions slice 4
      // design §5.2 / §6). Same call, same provider argument as the pty branch below.
      if (chatInfo.schedule) {
        try {
          scheduler?.register(chatInfo, providerOf(account))
        } catch {
          /* A failed schedule registration does not block session creation */
        }
      }
      if (slack && chatInfo.slackNotify === true) {
        try {
          slack.notifier.register(chatInfo)
        } catch {
          /* A failed Slack registration does not block session creation */
        }
      }
      // The same registration the pty path does below, with the same two arguments — a chat chain
      // rolls through the same coordinators (slice 4c), which route the respawn back to the chat
      // manager by the chain's kind (index.ts). The copy above is what `resumeTranscriptDest` names,
      // and codex needs it for the reason its own comment below gives: a resumed rollout is appended
      // to rather than created, so the coordinator can never find it by searching.
      if ((opts.rollAccountIds?.length ?? 0) >= 1) {
        try {
          if (providerOf(account) === 'codex') codexRolling?.register(chatInfo, resumeTranscriptDest, resumeSameAccount)
          else rolling?.register(chatInfo, resumeTranscriptDest)
        } catch {
          /* A failed rolling registration does not block session creation */
        }
      }
      return chatInfo
    }
    // orchEnv is decided in this one place — the user path (sessions.spawn) and the coordinator path
    // (OrchCoordinator.spawnSession) both go through this function, so passing it per call site would
    // give us two copies.
    // The folder and, on win32, Git Bash are looked for first, off this thread and within the probe
    // limit (core/sessions/pathProbe.ts): an offline drive refuses the spawn in about 1.5 s instead of
    // freezing every window for as long as the SMB redirector takes to give up.
    // A forced Claude start on Windows without its shell's route is refused here (and the chat's above), no longer up
    // front (Task 4 review M4): a forced resume refused here has already recorded its conversation under the profile and
    // copied its transcript into the account. Both are harmless: the record names the profile the conversation was asked
    // to resume as, which a later resume writes again, and the copy is the one any resume into that account makes and
    // remakes, which a resume that fails for any other reason after this point leaves just the same
    await core.sessions.prepare({ account, cwd: opts.cwd, ...(opts.agentProfileId !== undefined ? { agentProfileId: opts.agentProfileId } : {}), ...(opts.sandbox === true ? { sandbox: true } : {}), ...(sandboxRequired ? { sandboxRequired: true } : {}) })
    const info = core.sessions.spawn({
      ...opts,
      account,
      rollProviders,
      orchEnv: orchEnvOf(),
      ...(sandboxRequired ? { sandboxRequired: true } : {}),
      // 백지 재개 — `--resume` 을 부르지 않는다. `opts` 에는 아직 `resumeSessionId` 가 들어 있으므로
      // 여기서 undefined 로 덮는 것이 그 취소다. 그 결과 `info.resumeSessionId` 도 비고, 그것을
      // 읽는 아래 배선들(rolling·codexRolling 의 seed 필드, rollout 감시자)이 저절로 새 세션으로
      // 다룬다 — `roll()` 의 백지 재개가 체인의 신원 필드를 비우는 것과 같은 상태다.
      ...(blankSlatePrompt !== undefined
        ? { resumeSessionId: undefined, initialPrompt: blankSlatePrompt }
        : {}),
      // Release step 7, Task 5: the continue memo's pointer, a blank start's first prompt as above (no resume id is left)
      ...(continuePrompt !== undefined ? { initialPrompt: continuePrompt } : {})
    })
    if (opts.agentProfileId !== undefined) touchAgentProfile(opts.agentProfileId)
    // 이어받은 세션이라고 Work Unit 수집기에 알린다 (스펙 §16.1). **추측할 자리가 아니다** — 이
    // 자리가 그것이 resume 이라는 것을 아는 유일한 곳이고, 수집기는 새 세션 id 만 보므로 알리지
    // 않으면 커서 없는 새 세션으로 보아 파일을 0 부터 읽는다. `--resume` 은 이전 대화를 통째로 다시
    // 적으므로 그 0 은 곧 켜기 전의 대화 전체다. 건네는 경로는 방금 대화를 복사해 둔 그 파일이다 —
    // 이어받은 프로세스가 이어 쓰는 파일이 그것이다(codex 는 확실히 그렇고, claude 가 새 파일을
    // 쓰면 수집기가 그 세션을 처음 보는 자리에서 그 파일의 끝을 잡는다).
    // 토글이 꺼져 있으면 이 호출은 아무 일도 하지 않는다 — 부르는 쪽이 확인하지 않아도 된다.
    // **`oldSessionId` (the third argument) is deliberately not passed.** This path is the person
    // reopening a past conversation from the sidebar, not a usage-limit roll — `opts.resumeSessionId`
    // is that old session's id, but even if its task is still sitting `interrupted`, this resume
    // gives no grounds to revive it as `active`: the person never called `/astera-task` again.
    // `onSessionForked`'s doc records this decision and why (Important 3).
    // In front of a Host that writes work units, the fork goes to it as work-units-fork (appWorkUnits).
    if (resumeTranscriptDest !== undefined) appWorkUnits.fork(info.id, resumeTranscriptDest)
    // Route to the per-provider coordinator — a mix is already blocked by the guard above, so the primary account's provider decides
    if ((opts.rollAccountIds?.length ?? 0) >= 1) {
      // The rolling coordinators are separate per-provider implementations and are deliberately not
      // folded behind the descriptor. Limit detection and session identification differ enough that
      // they only share the skeleton.
      if (providerOf(account) === 'codex')
        codexRolling?.register(info, resumeTranscriptDest, resumeSameAccount)
      else rolling?.register(info, resumeTranscriptDest)
    }
    if (info.schedule) {
      try {
        // Passing the provider gates the statusline learning poll for codex sessions
        scheduler?.register(info, providerOf(account))
      } catch {
        /* A failed schedule registration does not block session creation */
      }
    }
    if (slack && opts.slackNotify === true) {
      try {
        slack.notifier.register(info)
      } catch {
        /* A failed Slack registration does not block session creation */
      }
    }
    // codex keeps both of its own signals in the rollout: turn completion (it has no hook system)
    // and the usage figures the chips draw (it has no statusLine mechanism either). So **every** codex
    // session is registered, not only the Slack ones — the chips are drawn for whichever session is
    // active — and the watcher gates the turn callback on info.slackNotify itself.
    if (providerOf(account) === 'codex') {
      try {
        // On a resume the rollout is the copy target, not a file codex is about to create (see the
        // resumeTranscriptDest comment above) — the watcher cannot find that one by searching either
        codexRollout?.register(info, resumeTranscriptDest)
      } catch {
        /* A failed codex rollout-watcher registration does not block session creation */
      }
    }
    return info
  }
  // The renderer's options never force the sandbox: only the app's own start of a sandboxed session's work does
  ipcMain.handle('sessions.spawn', async (_e, opts) => spawnSession({ ...opts, forceSandbox: undefined, forceSandboxDenyOnly: undefined }))

  // ---- agent browser (spec: docs/superpowers/specs/2026-09-06-agent-browser-design.md) ----
  // It sits here, above the orchestration startup, because `agentRuns` is read from the server deps
  // that bootOrch builds — a `const` declared after that call would be in its temporal dead zone.
  const agentBuffers = new AgentBufferStore()
  // Installed once, for every agent tab: Electron's webRequest keeps one listener per event, so a
  // per-tab registration would let the newest tab steal every other tab's network events.
  installNetworkCapture(session.fromPartition(PREVIEW_PARTITION).webRequest, (id) => agentBuffers.byWebContents(id))
  // A sandboxed session's partition (core/preview/guards.ts) is a session of its own that exists once something asks
  // for it, so it gets the same two hooks the person's preview partition got above, before its tab is requested.
  const preparedPartitions = new Set<string>([PREVIEW_PARTITION])
  const preparePartition = (partition: string): void => {
    if (preparedPartitions.has(partition)) return
    preparedPartitions.add(partition)
    guardPartition(partition)
    installNetworkCapture(session.fromPartition(partition).webRequest, (id) => agentBuffers.byWebContents(id))
  }
  ipcMain.handle('preview.registerAgentGuest', (_e, sessionId: unknown, webContentsId: unknown) => {
    if (typeof sessionId !== 'string' || typeof webContentsId !== 'number') return
    const info = core.sessions.list().find((s) => s.id === sessionId)
    if (!info) return
    agentGuests.register(sessionId, webContentsId, info.cwd)
    const guest = agentGuests.guestOf(sessionId)
    if (!guest) {
      // All or nothing. A registration with no guest behind it answers consoleErrors() with an empty
      // array for the rest of the session — a page that is on fire reported as clean.
      agentGuests.unregister(sessionId)
      return
    }
    // `set` forgets whatever this session had before, so a remounted pane cannot leave the guest it
    // registered last time holding its listeners.
    const buffers = attachBuffers(guest, { onEscape: () => send('preview:agentEscape', { sessionId }) })
    agentBuffers.set(sessionId, webContentsId, buffers)
    // The one teardown path no cleanup covers. A renderer reload or crash takes the <webview> down
    // without running React's effect cleanup, so preview.unregisterAgentGuest never arrives and the
    // session would keep a registration and two listeners on a dead WebContents for the life of the
    // app — one leaked set per agent tab per reload, and nothing ever collects them.
    guest.once('destroyed', () => {
      // Stale handler: if the pane remounted, this session was re-registered to another guest and
      // `set` already replaced these buffers with that guest's. Comparing identity rather than the
      // webContentsId answers the same question — buffers are made once per registration — and it
      // answers it without needing the newer guest to still be alive.
      if (agentBuffers.bySession(sessionId) !== buffers) return
      agentGuests.unregister(sessionId)
      agentBuffers.forget(sessionId)
    })
  })
  ipcMain.handle('preview.unregisterAgentGuest', (_e, sessionId: unknown, webContentsId: unknown) => {
    if (typeof sessionId !== 'string' || typeof webContentsId !== 'number') return
    // The same staleness check the `destroyed` handler above makes, for the same reason. After a
    // `close(); open()` in one script the old pane unmounts around the new tab's registration; an
    // unregister that knew only the session id would drop the newer guest, and the script's next
    // helper would report "no page open". Nothing orders those two messages, so this compares
    // identity instead — by the id the renderer now sends, since the old guest may already be gone.
    if (agentGuests.webContentsIdOf(sessionId) !== webContentsId) return
    agentGuests.unregister(sessionId)
    agentBuffers.forget(sessionId)
  })
  // Stop from the agent tab's context menu. The run's controller aborts; the script body that outlived
  // the race parks on its next helper (runs.ts), the busy state clears through run()'s finally, and the
  // CLI gets { error: { message: 'stopped', at: <helper> } }. False when nothing was running.
  ipcMain.handle('preview.agentStop', (_e, sessionId: unknown) => {
    if (typeof sessionId !== 'string') return false
    return agentRuns.stop(sessionId)
  })
  /** What `help()` returns inside a script. Read per run, not once: this wiring runs before
   *  `startOrch` finishes, so `orch` — and with it skillsPath — is still null here. A string captured
   *  now would be `''` for the life of the app, which is why `RunsDeps.guide` is a getter. */
  const browserGuide = (): string => {
    try {
      return orch ? readFileSync(path.join(orch.skillsPath, 'browser-guide.md'), 'utf8') : ''
    } catch {
      return ''
    }
  }
  const agentRuns = new AgentBrowserRuns({
    // Electron's WebContents does satisfy `GuestDriver & GuestLike` (checked), but the registry's
    // type parameter is **invariant** — its private waiter set holds `(g: G | null) => void` — so
    // `AgentGuestRegistry<WebContents>` still does not convert to the one runs.ts asks for. The one
    // cast lives here rather than widening either declaration for the wiring's sake, and it names
    // the target type so a later change to `RunsDeps.registry` fails here instead of compiling.
    registry: agentGuests as unknown as AgentGuestRegistry<GuestDriver & GuestLike>,
    buffersOf: (sid) => agentBuffers.bySession(sid),
    cwdOf: (sid) => core.sessions.list().find((s) => s.id === sid)?.cwd ?? null,
    requestTab: (sessionId, cwd, url, partition) => {
      preparePartition(partition)
      send('preview:agentTab', { sessionId, cwd, url, partition })
    },
    closeTab: (sessionId) => {
      // The registration goes as the event goes out, not when the renderer answers. The renderer only
      // calls preview.unregisterAgentGuest once its pane has unmounted, and until then the registry
      // still hands out the doomed guest — so a close() followed by an open() in the same script
      // would loadURL into a tab on its way out and then wait the whole wait deadline for a
      // did-finish-load that never comes. Dropped here, ensureGuest sees no guest and asks for a new
      // tab. The renderer's unregister still arrives afterwards and is a no-op: both calls are.
      agentGuests.unregister(sessionId)
      agentBuffers.forget(sessionId)
      send('preview:agentTabClose', { sessionId })
    },
    setBusy: (sessionId, busy) => send('preview:agentBusy', { sessionId, busy }),
    // `satisfies` because this shape is declared twice on purpose: helpers.ts owns `AgentPoint` rather
    // than reading the event type, so that nothing under agentBrowser/ can reach anything Electron
    // touches. This call is the only place the two declarations meet, and `send`'s payload is
    // `unknown`, so without the annotation a renamed field or a widened `kind` would compile clean
    // everywhere and break only here — at the boundary, at runtime.
    pointer: (sessionId, p) => send('preview:agentPointer', { sessionId, ...p } satisfies CoreEvents['preview:agentPointer']),
    // Which localhost port is this project's: the only ports main knows are the ones its own Run
    // started — the address the user gave the Run to preview, or failing that the one it printed. Read
    // per call: a Run can start or stop, and a preview address be set, between two scripts.
    devServersOf: (cwd) => devServersFor(core.run.listActive(), cwd, core.runConfig.get(cwd)),
    // The same folder Design Mode's captures go to, and the one a Claude session is spawned with
    // read access to — so the path screenshot() hands back opens without a permission prompt.
    shotsDir: previewShotsDir(app.getPath('userData')),
    get guide() {
      return browserGuide()
    }
  })

  // ── Starting orchestration ─────────────────────────────────────────
  // It sits directly after spawnSession above because that function is the session creation the
  // coordinator needs, and the busy verdict reads this file's busyState too. Once the server is
  // listening, sessions start receiving ASTERA_*.
  /** Whether that session is working — **tri-state**. null means "undecidable on this runtime".
   *  A codex window title is decoration that keeps streaming at 10fps and gets overwritten by child
   *  processes, which makes the busy signal meaningless — that verdict is carried by
   *  ProviderDescriptor.busyTitleReliable. Rather than building a second scanner, this returns
   *  busyState (the raw BusyScanner value) above as-is. */
  const orchIsBusy = (sessionId: string): boolean | null => {
    const s = core.sessions.list().find((x) => x.id === sessionId)
    if (!s) return null
    let account: Account
    try {
      account = core.accounts.get(s.accountId)
    } catch {
      return null // the account is gone — with no provider we cannot know how reliable the signal is
    }
    if (!descriptorOf(core.descriptors, account).busyTitleReliable) return null
    return busyState.get(sessionId) ?? false
  }

  /** resumeText 가 Dispatch 를 못 찾았을 때(탭 세션 — Job 워커가 아니다) 저하하는 자리.
   *  buildTabResumeText(core/orchestration/exec/resumePacket.ts) 자신은 cwd·provider·transcript 경로를
   *  인자로만 받는다 — 코디네이터 체인을 들여다보지 않기 위해서다(그 함수의 JSDoc). 그 값을 실제로
   *  찾는 것은 이 배선의 몫이다: cwd 는 core.sessions.list() 에서 얻는다.
   *
   *  **대화 파일 경로는 provider 마다 자리가 다르다.** claude 는 statusLine 페이로드에서 얻는다
   *  (claudeCoordinator.ts 의 refreshMeta·scheduler.ts·slack.ts 가 이미 같은 페이로드로 같은 값을 얻는 것과
   *  같은 자리). codex 는 statusLine 이 없다(usesStatusLine=false) — 그 값을 아는 유일한 쪽은
   *  rollout 파일을 파일시스템 스캔으로 찾아 둔 codexRolling 코디네이터뿐이라, 그쪽의
   *  rolloutPathFor 를 대신 묻는다. 어느 쪽도 찾지 못하면(등록되지 않은 체인, 매핑 전) null 이고,
   *  buildTabResumeText 는 git 만으로 시도한다.
   *
   *  **provider 를 못 가리면 null 로 저하한다 — 'claude'로 보지 않는다.** 예전에는 여기서 null 을
   *  "claude 로 본다"로 받았다: providerOfSession(위)이 null 을 돌리는 것은 계정이 지워진 경우뿐이고,
   *  claude 쪽 조회(statusLine 페이로드)는 애초에 계정을 보지 않으니 막힐 이유가 없다는 논리였다.
   *  그런데 이 provider 값은 조회가 아니라 **어느 파일을 읽을지** 자체를 가른다 — codex 계정이
   *  지워지면 실제 provider 는 codex 인데 'claude'로 보아 statusLine 페이로드(codex 는 절대 쓰지
   *  않는다)를 물으므로 transcriptPath 가 null 이 되고, 진짜 경로를 아는 rolloutPathFor 는 애초에
   *  불리지도 않는다. 그 결과 대화는 하나도 못 읽었는데 git 만으로 handover 가 만들어질 뻔한
   *  경로였다(fix wave 최종, F2) — formatHandover 가 이제 대화 증거 없이는 null 을 돌리므로 그
   *  최악은 막혔지만, 그렇다고 틀린 provider 로 넘어갈 이유는 없다. 판단이 안 서면 아무것도
   *  시도하지 않고 null 을 돌린다 — 부르는 쪽(resumeText 배선)은 그러면 기존 고정 문장으로
   *  저하한다. 그것이 이 자리에서 낼 수 있는 가장 안전한 결과다. */
  const tabResumeTextFor = async (
    sessionId: string,
    form: 'handover' | 'update'
  ): Promise<string | null> => {
    const sessions = core.sessions.list()
    const info = sessions.find((s) => s.id === sessionId)
    if (!info) return null
    const provider = providerOfSession(sessionId, sessions, (id) => core.accounts.get(id))
    if (!provider) return null
    const transcriptPath =
      provider === 'codex'
        ? (codexRolling?.rolloutPathFor(sessionId) ?? null)
        : extractStatusLineSession(await core.statusLinePayload(sessionId)).transcriptPath
    return buildTabResumeText(sessionId, form, {
      cwd: info.cwd,
      provider,
      transcriptPath,
      log: orchLog,
      dir: tabResumeDir,
      readHandoff: (id) => handoffs.lookup(id)
    })
  }
  // fix wave 최종, F1: handed over here, unconditionally — not inside bootOrch below, which only runs
  // once the server actually starts. index.ts keeps this apart from `orchRef` (set by `onStarted`,
  // further down) so the two rolling coordinators can reach a tab session's briefing even when the
  // server never came up.
  orchWiring?.onTabResumeReady(tabResumeTextFor)

  /**
   * Installs the discovery stubs that belong to the current state, against every known account.
   * **The orchestration stub is unconditional** — orchestration is something Astera has rather than
   * something a person switches on, so every agent session is told it can orchestrate. The other
   * three follow their own toggles.
   *
   * Pulled out of bootOrch (which used to build and install this list inline, once) into a standalone
   * function that settings.setWorkUnitTrackingEnabled, settings.setAgentBrowserEnabled,
   * settings.setResumeStrategy and settings.setJobContinuityEnabled also call directly — **not just
   * bootOrch**.
   *
   * **Why bootOrch alone is not enough**: bootOrch only runs on the transition that actually starts
   * the server (see startOrch's `if (orch || orchStarting) return`), and the server is already up
   * from app start. So a toggle turned on later reaches a running server, and bootOrch — with the
   * install inside it — never runs for that toggle. Without this function being called independently
   * its stub would never be planted, on the one transition (enabling the feature) where losing the
   * only discovery path for it matters most (see the header comment in stub.ts).
   *
   * No-ops when the server has never come up (`orch` is null — nothing has a skillsPath yet to install
   * from). Safe to call redundantly — that is the point of calling it from five places (bootOrch and
   * the four setters above): installStub already skips a write once content matches (see stub.ts),
   * so the worst repeated cost is a per-account file read, not a per-account write.
   */
  const installStubsForCurrentToggles = (): void => {
    if (!orch) return
    // The list and its gates are skillStubs' (stub.ts) — `astera skills install` builds from the same one.
    const stubs = skillStubs(orch.skillsPath, {
      workUnitTrackingEnabled: core.appSettings.getWorkUnitTrackingEnabled(),
      agentBrowserEnabled: core.appSettings.getAgentBrowserEnabled(),
      agentAppEnabled: core.appSettings.getAgentAppEnabled(),
      resumeStrategy: core.appSettings.getResumeStrategy()
    }).filter((s) => s.enabled)
    // installStub swallows per-stub and per-account failures itself and does not throw, but the
    // .catch is here so that even an unexpected failure cannot affect the caller.
    void installStub({
      stubs,
      configDirs: core.accounts.list().map((a) => a.configDir),
      log: orchLog
    })
      .then((r) =>
        orchLog(
          `stub install — ${r.written.length} written, ${r.unchanged.length} unchanged, ${r.skipped.length} skipped (no ownership marker and differs from the current stub), ${r.failed.length} failed, ${r.removed.length} legacy removed`
        )
      )
      .catch((err) => orchLog(`stub install failed: ${String(err)}`))
  }

  let orchStarting = false
  /** Starts the orchestration server. **Called at app start, unconditionally** — orchestration is
   *  something Astera has rather than something a person switches on, so there is no state in which
   *  Jobs, the `astera` command or the Host are absent by choice. `/astera-task`, `astera browser js`
   *  and `astera handoff` ride on the same CLI and the same `ASTERA_SESSION` it hands out (see
   *  `orchEnvOf`'s doc), so their toggles do not decide this either. If it is already up, this does
   *  nothing; the toggles call it again only so a start that failed can be retried.
   *  Turning one of those toggles off does not close the server — `trackingEnabled()`/
   *  `browserEnabled()`/`handoffEnabled()` are read on every request, so CLI calls after that are
   *  rejected with a 409. */
  const startOrch = async (): Promise<void> => {
    // orch is assigned last (after the port and files are ready), so re-entering in that window would
    // start two servers — the first loses its reference and keeps holding the port, and the info file
    // gets overwritten with the second token. Double-clicking the checkbox reaches this.
    if (orch || orchStarting) return
    orchStarting = true
    try {
      await bootOrch()
    } catch (err) {
      // **The Jobs view must not blame the Host for something else** (ruling F38). `bootOrch` says
      // "waiting for the Host" from the moment it commits to needing one, and it turns a real Host
      // failure into `unreachable` with the reason before it returns — so anything that reaches here
      // is a throw from the parts that have nothing to do with the Host: the `fs.mkdir` of the spec
      // directory and `writeShuttle`. Left as it was, the screen would stay on "connecting"
      // for the rest of the app's life and tell a person four features are waiting on a connection
      // that is fine. Cleared rather than given a third state: saying nothing is honest here, and the
      // failure is in the log with its real reason. The throw carries on to the caller's own catch.
      setOrchHostGate(null)
      throw err
    } finally {
      orchStarting = false
    }
  }
  /** 셔틀이 띄우는 번들. 위 주석의 두 후보를 그대로 본다 — 설치 버튼도 같은 것을
   *  가리켜야 하므로 계산을 두 군데 두지 않는다. */
  const cliEntryPath = (): string | undefined =>
    [path.join(app.getAppPath(), 'out', 'main', 'cli.js'), path.join(__dirname, 'cli.js')].find((p) =>
      existsSync(p)
    )
  /** The skills folder the CLI's help reads (the skillsPath note in bootOrch below). One definition,
   *  because the Host is started with it too (spawnHost) and the two must name the same folder. */
  const appSkillsPath = (): string =>
    app.isPackaged ? path.join(process.resourcesPath, 'skills') : path.join(app.getAppPath(), 'resources', 'skills')

  const bootOrch = async (): Promise<void> => {
    // **The one question every step below that starts work asks** (S4+S5 §4.2, D5, ruling N8): does
    // the connected Host drive Jobs? A Host that announces `dispatch` does — this app's hello yields
    // it (`HOST_YIELD_DISPATCH`) — so the app's dispatch loop, its pending-report drain, its resume
    // sweeps, its schedule fires and its coordinator nudges all stand down, and the Host does each.
    // In front of an older Host (S3, S2) or none, the app drives exactly as it did.
    //
    // **Read live at every call, never cached** (F58): the status flips in the same turn as the
    // handshake or the drop, so there is no window where both processes start work.
    const hostDrives = (): boolean => hostSpeaksDispatch(hostClient?.status() ?? { connected: false, features: [] })
    orchHostDrives = hostDrives
    // Pin down two paths first — the CLI entry point the shuttle (astera) runs, and the skills
    // directory help reads.
    //
    // entryPath: the CLI is a second electron-vite main entry point, so it bundles to out/main/cli.js.
    //   In development that is out/main/cli.js in the repo; when packaged it is the same path inside
    //   app.asar — ELECTRON_RUN_AS_NODE can run a script inside an asar and existsSync recognises asar
    //   paths, both confirmed against a win-unpacked build.
    //   There are two candidates, but in every configuration they are the same path: package.json's
    //   main is out/main/index.js, so this bundle's __dirname is always <appPath>/out/main. The
    //   __dirname side is the stronger guarantee of the two — rollup emitting both entry points (index
    //   and cli) into the same directory is structurally true. The getAppPath() candidate is kept in
    //   front in case this code later gets split into a vite chunk and __dirname becomes
    //   out/main/chunks.
    // skillsPath: extraResources in electron-builder.yml copies resources/skills to resources/skills —
    //   under process.resourcesPath when packaged, inside the repo in development. The CLI's help reads
    //   orchestration-guide.md from there (see resolveGuidePath in src/cli/run.ts).
    const entryPath = cliEntryPath()
    const skillsPath = appSkillsPath()
    // Starting with a wrong path makes every CLI call an agent issues fail with no discoverable reason — so it does not start at all
    if (!entryPath || !existsSync(skillsPath)) {
      orchLog(
        `startup cancelled — path missing: cli=${String(entryPath)} (appPath=${app.getAppPath()}, __dirname=${__dirname}), skills=${skillsPath} (${existsSync(skillsPath)})`
      )
      return
    }
    // From here on, everything below waits on the Host — and the Jobs view is the surface that says
    // so. Not before the guard above: a missing CLI bundle is not the Host's fault and pointing at
    // the Host log for it would send a person to the wrong file.
    setOrchHostGate({ state: 'waiting', logPath: orchLogFile })

    // spec files are written outside the user's repository: a spec body carries the work instructions
    // the orchestrator wrote, and keeping it inside the repo would show up in git status, get
    // committed, and leak. Files this app owns live in userData without exception —
    // statusline/<sessionId>.json is the precedent of the same shape.
    const specsDir = path.join(app.getPath('userData'), 'orch', 'specs')
    await fs.mkdir(specsDir, { recursive: true })
    // The launch prompt carries this path, so a forbidden character in it makes every worker-start fail
    // (a Windows username can contain `&` or `^`). **Startup is not blocked** — the rest of
    // orchestration works, and this beats the user finding out at the first dispatch. Same place and
    // same convention as the path validation above (the cli/skills existsSync gate).
    if (LAUNCH_FORBIDDEN.test(specsDir))
      orchLog(
        `warning — the spec directory path contains characters forbidden in a launch prompt (" & | < > ^ %): ${specsDir} — every worker-start will be rejected in this state`
      )

    /**
     * **The app stops owning `orchestration.json`** (design §6). One writer, and it is the Host — the
     * app reads its own mirror of what the Host last said, and every write goes back across the
     * socket as `state-put`.
     *
     * Shaped like the `OrchestrationStore` this replaces, so the thirty-odd `store.get()` call sites
     * below do not change: `getState()` stays synchronous, which is what several of them depend on
     * (they read it twice around an await on purpose — the run-create comment in the command layer
     * says why). That is the whole point of the mirror.
     */
    const orchFile = path.join(app.getPath('userData'), 'orchestration.json')
    const store = {
      get: (): OrchState => orchMirror.getState(),
      save: (next: OrchState): Promise<void> => orchMirror.setState(next),
      /** Copies the file aside before `reset` and `run-delete` do something destructive.
       *
       *  **Only for the commands this app answers itself** — the renderer's `orch.command`, which
       *  still runs `handleCommand` here. Anything arriving through the Host is backed up by the Host
       *  (`src/host/orchDeps.ts` classifies `backup` as OWNED since the CLI stopped going through the
       *  app), so this is no longer asked for across the socket.
       *
       *  Same path and the same `.bak` convention the store used, done directly, and best effort for
       *  the store's own reason: blocking the command because the copy failed leaves a person no way
       *  to discard a state they cannot use. What is lost with the store is the write queue this used
       *  to go through, which no longer means anything across two processes; the rename the Host
       *  writes with is atomic, so what lands here is one whole state either way, just possibly the
       *  one from a moment ago. */
      backup: async (): Promise<void> => {
        await fs.copyFile(orchFile, orchFile + '.bak').catch(() => {})
      }
    }
    if (core.appSettings.getJobContinuityEnabled()) openContinuity()
    // Reports that could not be delivered while nothing was there to take them. **Read here and
    // applied further down, after `orch` is assigned** — applying one reaches `startValidation` and
    // `startReview`, which spawn, which needs `orch` set (the same constraint the dispatch loop's boot
    // run and the recovery boot sweep are under).
    //
    // **The Host reads this same queue for its own reason**, and that half no longer happens here:
    // the cleanup that has to know which Dispatches an undelivered report speaks for now runs inside
    // the Host's `store.load` (`src/host/orch.ts`). So two processes read this folder at boot, and
    // **reading it is not read-only** — `readPendingReports` also sweeps abandoned `.json.tmp` files
    // and renames unreadable reports aside. That the two sweeps cannot destroy anything between them
    // is a property worth writing down rather than assuming:
    //
    // - The swept set and the read set are disjoint by suffix: the sweep only touches
    //   `<name>.json.tmp`, and only `.json` is ever read or applied.
    // - A `.json.tmp` is swept only after an hour of not being touched (`WORKING_FILE_TTL_MS`), so a
    //   write actually in flight in the other process is never the one swept.
    // - Both the `rm` and the `rename` pass `force`/a catch, so the loser of a race between the two
    //   sweeps does nothing rather than failing.
    //
    // **The one visible effect**, and it is cosmetic: the drain below deletes a `.json` once it has
    // applied it, and if that lands between the Host's `readdir` and its `readFile` of the same name,
    // the Host logs `setting aside … — it is not a report this app can read` about a report that
    // applied perfectly well. Nothing is lost — the file it would set aside is already gone.
    //
    // This line cannot throw: `readPendingReports` swallows its own failures, a missing folder being
    // the ordinary case rather than an error.
    const pendingReportsDir = pendingReportsDirIn(app.getPath('userData'))
    const pendingReports = await readPendingReports({ dir: pendingReportsDir, log: orchLog })

    // What the Host was still running when this app attached. **No longer the restart cleanup's
    // evidence** — the Host judges that against its own registry now, where "we asked and got no
    // answer" is not a state it can be in about itself (design §6) — but still this app's own, for
    // the two things below that are the app's: which spec files are still being read, and which
    // Dispatches a queued report is the *only* reason for. `'unknown'` therefore still means what it
    // always did here: a Host answered the address and could not be asked, so nothing is written off
    // on the strength of an empty list.
    //
    // **The ids match with nothing in between.** An adopted session keeps the id it had before the
    // restart (reattach.ts's `ReattachResult.sessions`), so a stored `Dispatch.sessionId` is
    // literally one of these strings — there is no old-id/new-id map to keep.
    //
    // **The wait is bounded, and it is the wiring's own wait rather than a second one.** Reattaching
    // starts on `ready()`, which ends at the handshake, at the client giving up, or at its own
    // timeout; the list it then asks for gives up after five seconds. A build with no
    // `out/main/host.js` waits for none of it — `startHostClient` settles this on the way out.
    // Awaited before the mirror is filled for one more reason: it is also what guarantees the Host
    // client exists to send `state-get` over.
    const aliveSessionIds = liveWorkersFor(await hostSessionsTakenBack)
    const reportedDispatchIds = reportedDispatchIdsOf(pendingReports.map((q) => q.report))

    /**
     * Fill the mirror, and take what the Host's load found.
     *
     * **This is where the app stops being the process that loads** (design §6). `state-get` makes the
     * Host read the file, run the restart cleanup against its own registry, and answer with the state
     * — so the two halves of what `store.load()` used to return arrive separately: the state, in the
     * mirror, and the findings, in `boot`.
     *
     * `boot` is null when this Host had already loaded for somebody else — an app restarting against
     * a Host that has been up for hours. That is the honest answer: nothing was lost, because the
     * Host never went away, and re-running a cleanup's consequences hours later would journal a diff
     * spanning everything since and restart validations for Tasks that have moved on.
     */
    let loaded: OrchLoadResult | null = null
    try {
      const answer = await orchCall({ cmd: 'state-get', args: { boot: true }, sessionId: '' })
      if (answer.status !== 200) throw new Error(`the Host answered state-get with ${answer.status}`)
      const body = answer.body as { state: OrchState; boot: OrchLoadResult | null; version?: number }
      // The version rides along so this app's first write can quote something the Host really issued
      // (ruling F56) — without it every write of this session would be unchecked.
      orchMirror.accept(body.state, body.version)
      loaded = body.boot
    } catch (err) {
      // **Nothing below can run without the state**, and inventing an empty one here is the single
      // most expensive mistake available in this design: every read would answer "no such Job" and
      // the first write would commit that over the real file.
      //
      // So this start is abandoned. **Returned rather than thrown**, for two reasons: `startOrch`
      // is awaited from the settings handlers, where a throw becomes an error on a checkbox that
      // did in fact get saved; and `orch` staying null is a state this app already knows how to be
      // in — every guard below asks for it before acting — so flipping a toggle later tries again
      // from the top. The person's half of this is the Jobs view's own two states.
      //
      // **The four features are named, here and on that surface** (ruling F35). `startOrch` serves
      // agent orchestration, work-unit tracking, the agent browser and Smart Resume, and before this
      // plan not one of them needed a Host — so "orchestration is not starting" reads as one feature
      // being off to someone whose /astera-task just stopped working. One line that names all four
      // beats four surfaces that each name one.
      orchLog(
        `could not read the orchestration state from the Host: ${String(err)} — agent orchestration (Jobs), work-unit tracking, the agent browser and Smart Resume are all waiting on it and none of them is starting; it will try again the next time a toggle changes or the app restarts`
      )
      setOrchHostGate({ state: 'unreachable', reason: String(err), logPath: orchLogFile })
      return
    }
    // Refills the mirror after a later handshake. A commit the Host made while the socket was down
    // was pushed to nobody, and nothing else would ever correct it. `boot` is deliberately not asked
    // for: those findings belong to the next app start, not to a reconnect.
    remirrorOrchState = () => {
      void orchCall({ cmd: 'state-get', args: {}, sessionId: '' })
        .then((r) => {
          if (r.status !== 200) throw new Error(`the Host answered state-get with ${r.status}`)
          const refill = r.body as { state: OrchState; version?: number }
          const state = refill.state
          const before = orchMirror.loaded() ? orchMirror.getState() : state
          orchMirror.accept(state, refill.version)
          // **The same hook a push pays, and for the same reason** (ruling F54, reached again through
          // this path). A refill carries every commit the Host made while the socket was down, and a
          // worker report among them leaves the next Task at `ready` unless the scheduler runs — the
          // F54 symptom exactly, met after a Host restart or a dropped connection rather than in
          // steady state. `pushOrchState` is inside the hook, so the sidebar is still told.
          //
          // `catchingUp` is the one thing that differs, and it is an argument rather than a second
          // copy of the list: the git checkpoints describe a moment that has already passed by the
          // time a refill sees it (the reason is written where the hook skips them).
          if (onOrchCommit) onOrchCommit({ prev: before, next: state, catchingUp: true })
          else pushOrchState(state)
          // **And here, on the refilled mirror, not on the one this handshake replaced.** A Host that
          // just came back may be a different Host holding the same file, and the Tasks a restart
          // left mid-validation are found in the state, not in `boot` — which this deliberately does
          // not ask for. Doing nothing until the refill has landed is the whole reason this is inside
          // the `then`.
          //
          // After the hook, not before: the sweep drives the Tasks nothing else will, and the hook's
          // scheduler drives the ones the state already makes ready. Running the sweep first would
          // have it decide against a mirror the hook is about to act on.
          if (!hostDrives()) resumeSweep?.run('the Host attached')
          else orchLog('resume sweep — the Host drives dispatch and runs its own after it attaches')
        })
        .catch((e) => orchLog(`could not refill the orchestration mirror after reconnecting: ${String(e)}`))
    }
    // **Which of two silences this boot is, said out loud.** "The Host loaded and found nothing to
    // clean up" and "the Host's findings went to an earlier app" leave exactly the same trace in the
    // state, and every line below is conditional on `loaded` — so without this, a person looking for
    // why an interrupted validation was not restarted has nothing at all to read.
    if (!loaded)
      orchLog(
        'restart cleanup — the Host was already up and had already loaded, so there was no restart for this app to clean up after'
      )
    if (aliveSessionIds === 'unknown')
      orchLog(
        `restart cleanup — the Host could not be asked what it is still running, so no spec file was cleared on the strength of an empty list, and ${store.get().dispatches.filter((d) => !d.endedAt).length} open dispatch(es) were left where they are`
      )
    else if (aliveSessionIds && aliveSessionIds.size > 0)
      orchLog(
        `restart cleanup — the Host still runs ${aliveSessionIds.size} session(s); any open Dispatch of theirs was left open`
      )
    // What the Host's own load did, when this app is the one it happened for. Counted off the state
    // it handed back rather than off the findings, so the number is Dispatches that are really open
    // now — the same thing the line above counts, for the other reason.
    else if (loaded)
      orchLog(
        `restart cleanup — the Host runs no session of ours; ${store.get().dispatches.filter((d) => !d.endedAt).length} open dispatch(es) survived it`
      )
    // Said out loud because emptying the slot is what turns the Run's safety net and its restart
    // button back on, and both are invisible until someone looks at the Jobs list. A person whose
    // Job stopped answering needs a line that says when it lost its coordinator.
    if (loaded && loaded.coordinatorsLost > 0)
      orchLog(
        `restart cleanup — ${loaded.coordinatorsLost} Run(s) lost their coordinator to the restart; the app answers their workers now and the Jobs list offers to start a new one`
      )
    // The third reason a Dispatch survives the cleanup, said in the same voice as the two Host ones
    // above. Without it a person reading the log sees a Dispatch that stayed open and no line
    // explaining why — and this is the only one of the three that is about to change the Task a
    // moment later. Counted against the loaded state rather than off the queue, so it says how
    // many Dispatches were really held rather than how many files were found.
    //
    // **The same set the drain hands back if it cannot deliver**, which is why it is
    // `dispatchesHeldOnlyByReport` and not the queue's own `reportedDispatchIds`: a Dispatch whose
    // session the Host still runs was staying open regardless, and saying the report held it would
    // be claiming the drain can close it. It cannot, and must not.
    const heldOnlyByReport = dispatchesHeldOnlyByReport({
      dispatches: store.get().dispatches,
      reported: reportedDispatchIds,
      alive: aliveSessionIds
    })
    if (heldOnlyByReport.size > 0)
      orchLog(
        `restart cleanup — ${heldOnlyByReport.size} open dispatch(es) were left open because an undelivered report speaks for them; the drain below says what became of each`
      )
    if (loaded && loaded.stuckInterruptions > 0)
      orchLog(
        `restart cleanup — ${loaded.stuckInterruptions} interrupted Task(s) were left as they were: their Dispatch is still open, so there is nothing to gate`
      )

    // Old specs are cleared at startup — the same convention statusline.ts follows — except the ones
    // something that is still running was told to read: a worker's spec while its Dispatch is open, a
    // coordinator's brief while the session managing that Run is one the Host handed back.
    // `staleSpecFiles` holds that rule, with the reasoning, and is tested. This runs *after* the
    // cleanup rather than before it because only the cleanup knows which Dispatches are still open,
    // now that a worker the Host kept running survives a restart with its Dispatch intact.
    //
    // **Two owners, never both** (Host S2 design §2.7). A Host that announces `spawn` writes specs
    // itself, so a sweep here could delete one it has just written for a worker this app has not
    // heard of yet; that Host sweeps at its own load instead (`createHostOrch`'s `specsDir`), where
    // it is the only writer. So this app sweeps only when no such Host is connected: no Host at all,
    // or an older one that spawns nothing. An older app in front of a spawning Host still sweeps
    // here, which is the accepted risk of mixing versions.
    //
    // `sweepStaleSpecFiles` never throws: a failed cleanup must never block startup, and the worst
    // outcome is a stale file nobody reads, which the next boot retries.
    if (!hostSpeaksSpawn(hostClient?.status() ?? { connected: false, features: [] }))
      await sweepStaleSpecFiles({ dir: specsDir, state: store.get(), live: aliveSessionIds })
    else orchLog('spec files — the Host sweeps them at its own load (it announces spawn)')

    // The restart cleanup is a state transition like any other: every worker it closed as
    // outcome_unknown lands as ATTEMPT_LOST, and Runs the TTL pruned lose their journal rows.
    // Job Continuity P1: and rows the journal kept for a Run that no longer exists (deleted, or pruned
    // by the TTL above) are swept. Only when this app is the writer: a Host that writes the journal
    // does both at its own load (Host journal J2).
    appJournal.bootCleanup(loaded?.before ?? null, store.get())
    if (loaded?.recovered) orchLog('failed to read or parse orchestration.json — kept the .bak and started from an empty state')
    if (
      loaded &&
      (loaded.unknownOutcomes > 0 ||
        loaded.pruned > 0 ||
        loaded.staleValidations > 0 ||
        loaded.staleReviews > 0)
    )
      orchLog(
        `restart cleanup — ${loaded.unknownOutcomes} dispatch(es) left as outcome_unknown, ` +
          `${loaded.pruned} expired Run(s), ${loaded.staleValidations} interrupted validation(s), ` +
          `${loaded.staleReviews} interrupted review(s)`
      )

    // The coordinator never reads or writes OrchState (the server owns state).
    // 워커 세션은 이제 롤링에 등록된다 — 아래 spawnSession 클로저가 o.rollAccountIds 를 그대로
    // 넘긴다. 스케줄·Slack 은 여전히 등록되지 않는다: 그 옵션들은 여기서 전달되지 않기 때문이다.
    // 롤링만 붙이는 이유는 한도에 걸린 워커가 사람 없이도 스스로 이어지게 하는 것이고, 예약 발화와
    // Slack 알림은 워커의 일이 아니다.
    //
    // **체인과 함께 훅 번들도 켜진다 — 아무도 결정하지 않았으므로 여기에 적어 둔다.**
    // SessionManager.spawn 의 wantHooks 는 `slackNotify || rollAccountIds.length >= 1` 이다
    // (core/sessions/manager.ts). 워커 세션은 그때까지 둘 다 없었으므로, 체인을 넘기는 이 배선이
    // 모든 워커에게 Stop·Notification·PreToolUse·PostToolUse 훅까지 함께 설치한다 — 훅은 체인에
    // 딸려 온다.
    //
    // 값은 statusLine.ts 의 그 훅 주석이 매겨 두었다: **write/execute 도구 호출마다 node 프로세스가
    // 하나 더 뜨고 Claude Code 는 그것이 끝날 때까지 기다린다**(matcher 는 Bash·PowerShell·Write·
    // Edit·NotebookEdit·AskUserQuestion). 그래서 이 비용은 정확히 이 앱에서 도구를 가장 많이 쓰는
    // 쪽에 떨어진다 — 하루 종일 파일을 고치고 명령을 돌리는 워커다. 읽기 도구는 matcher 밖이라
    // 그쪽 지연은 그대로다.
    //
    // 이 조합을 그대로 두던 이유였던 롤링의 idle nudge(Notification 훅을 정지 신호로 썼다)는
    // 2026-10-19 에 없어졌다 — 롤링은 이제 어떤 훅도 읽지 않는다. 워커가 이 훅에서 아직 얻는 것과,
    // 롤링 조건을 그대로 둔 사정은 core/sessions/manager.ts 의 wantToolHooks 주석에 있다.
    // **wantHooks 에 체인과 별개인 자기 입력을 주는 일은 나중으로 남긴다.**
    // Folder trust before an orchestration spawn — the reasoning lives on preTrustWorkspace in
    // core/orchestration/exec/workerStart.ts, which the Host will call (Task 9).
    const preTrustWorkspace = (accountId: string, cwd: string): Promise<void> =>
      preTrustWorkspaceFor({
        account: core.accounts.get(accountId),
        cwd,
        homeDir: app.getPath('home'),
        descriptors: core.descriptors,
        log: orchLog
      })

    /** What every fork of an Astera worktree needs (forkWorktree). */
    const forkCtx = { registry: core.worktrees, log: orchLog, remembered: () => rememberedFolders(orchMirror.getState()) }
    const coordinator = new OrchCoordinator({
      // session:created is emitted at three sites: here (this spawnSession closure), in
      // startCoordinator's own registration below, and in startHostClient's reattach adopter. All
      // three call spawnSession/adopt directly inside main rather than through the renderer's own
      // 'sessions.spawn' handler — but sitting inside main is not by itself the reason: the roll
      // respawn is main-side too and does not emit this, since it re-points an existing tab through
      // session:rolled instead of building a new one. On the user path (the 'sessions.spawn'
      // ipcMain.handle) the return value goes to the renderer and App.tsx builds the tab from it, but
      // the coordinator calls this closure directly inside main, so its return value never reaches
      // the renderer — which is why worker sessions had no tab (the visibility requirement went
      // unmet, and with no acks the PTY stalled permanently at 100KB).
      // **It is not emitted inside the shared spawnSession closure**: that would emit on the user path
      // too, where the renderer has already built a tab from the return value, placing the same session
      // twice.
      spawnSession: async (o) => {
        // 워커는 방금 만들어진 워크트리에서 뜬다 — 사람이 승인한 적 없는 폴더다(위 주석).
        await preTrustWorkspace(o.accountId, o.cwd)
        // The profile is resolved here, before the bypass below is filled in: once filled, spawnSession would take it
        // as the caller's own and the profile's permission would never be asked (Agent Profiles design §5). A profile
        // store that cannot be read throws its repair here, and the worker does not start.
        const profile = await profileSpawn({
          profileDir: app.getPath('userData'),
          agentProfileId: o.agentProfileId,
          bypassPermissions: o.bypassPermissions,
          appWideYolo,
          log: orchLog
        })
        // satisfies pins this to the coordinator's opts shape: spawnSession above takes opts: any, so a
        // misspelled field (titel and friends) would fail compilation nowhere but at this hop — the
        // defence of making title required on the coordinator side would end here. Narrowing all of
        // spawnSession is a separate job that involves typing the user path's 15 fields alongside it, so
        // it is out of scope, and this one line closes the hole on the spot.
        const info = await spawnSession({
          // A Job's worker, reviewer or repair worker is an agent's session: its tab closes when it ends (2026-10-20).
          // Outside the satisfies below, whose shape is the coordinator's options and has no such field.
          startedBy: 'agent',
          // A worker of a sandboxed session's work starts in the sandbox whatever its profile says (final fix pass, C3)
          ...(o.sandbox ? { forceSandbox: true } : {}),
          ...(o.sandboxDenyOnly ? { forceSandboxDenyOnly: true } : {}),
          ...({
            accountId: o.accountId,
            cwd: o.cwd,
            // **워커의 권한 태도는 전역 설정이 정한다**(AgentPermissionMode). `??` 인 이유는 이
            // 클로저가 값을 **만드는 자리가 아니라 메꾸는 자리**이기 때문이다 — 지금은 coordinator.ts
            // 가 이 칸을 채우지 않지만(그쪽은 앱 설정을 볼 수 없다), 언젠가 Task 하나만 다르게
            // 띄우기로 하면 그 값이 여기서 이겨야 한다. 근거는 startCoordinatorSession 의 주석에 있다.
            bypassPermissions:
              profile?.bypassPermissions ?? o.bypassPermissions ?? core.appSettings.getAgentPermissionMode() === 'yolo',
            initialPrompt: o.initialPrompt,
            title: o.title, // the worker tab title is task.title
            // 이 워커의 롤링 체인 — 첫 원소가 이 Dispatch 의 계정이고 나머지는 갈아탈 순서다
            // (Task.accountIds 에서 온다; startWorkerWithChain 이 rollChainFor 로 만든다). 지정이 없는
            // Task 에서는 그대로 한 원소다. **넘기는 것 자체가 이 세션을 롤링에 등록시킨다.**
            rollAccountIds: o.rollAccountIds,
            rollPrompt: o.rollPrompt, // 워커용 재개 문구 — 없으면 롤링이 UI 언어 기본값을 쓴다
            // Recovery's provider-native resume (OrchCoordinator.startWorker's `resume` option) — both
            // already exist on the app's spawnSession/core.sessions.spawn, this closure just has to
            // forward them instead of dropping them on the floor.
            resumeSessionId: o.resumeSessionId,
            resumePrompt: o.resumePrompt,
            ...(profile ? { agentProfileId: profile.agentProfileId } : {})
          } satisfies typeof o)
        })
        try {
          send('session:created', info)
        } catch (err) {
          // If a failed emit (a race with webContents being destroyed) failed startWorker, the session
          // would already be alive while the Dispatch got rolled back, leaving an orphaned worker. This
          // follows the "an incidental failure does not block session creation" convention of the other
          // taps — the tab gets built by the re-adoption sessions.list() performs on the next renderer
          // mount.
          orchLog(`session:created emit failed session=${info.id}: ${String(err)}`)
        }
        return info
      },
      writeToSession: (id, data) => core.sessions.write(id, data),
      lastOutputAt: (id) => core.sessions.lastOutput(id),
      asks,
      isBusy: orchIsBusy,
      isAlive: (id) => core.sessions.list().some((s) => s.id === id && s.status === 'running'),
      // A worker the Host started is not the app's until `pty-opened` has been answered, and
      // `core.sessions.kill` of a session the app does not hold does nothing — so worker-stop would
      // mark it stopped while it keeps running. `killWorkerSession` ends it in the Host instead, and
      // counts it stopped only on the Host's pty-exit or a list that no longer shows it; otherwise it
      // refuses (Task 11 review I3(c), fix round I2).
      killSession: (id) =>
        killWorkerSession(id, {
          app: { info: (sid) => core.sessions.list().find((s) => s.id === sid), kill: (sid) => core.sessions.kill(sid) },
          host:
            hostClient && hostPtyList
              ? {
                  list: hostPtyList,
                  kill: (ptyId) => hostClient?.send({ t: 'pty-kill', id: ptyId }) ?? false,
                  onExit: (ptyId, cb) =>
                    hostClient?.onMessage((m) => {
                      if (m.t === 'pty-exit' && m.id === ptyId) cb()
                    }) ?? ((): void => {})
                }
              : null,
          log: orchLog
        }),
      // Reuses the worktree creation utility the app already has (core/worktrees/create) — that also
      // registers it, so the worktree list and delete paths in settings handle a worker's worktree
      // exactly like any other. 갈라질 자리를 고르는 판단은 forkWorktree(integrateGit.ts)에 있다 —
      // Run 워크트리를 만드는 스케줄러도 같은 것을 쓴다.
      createWorktree: async (a) => ({
        path: await forkWorktree(a, forkCtx)
      }),
      mergeInto: (root, ends) => integrateWorktrees(root, ends, { reap: false }, gitCtx),
      accountProvider: (id) => {
        try {
          return providerOf(core.accounts.get(id))
        } catch {
          return null // no such account — the coordinator throws 'unknown account'
        }
      },
      // The coordinator does not decide where spec files go — not depending on the Electron app is the
      // defining property of that class, so the wiring supplies the path (the same directory created
      // and cleaned above).
      specsDir,
      log: orchLog,
      // Job Continuity's two prompt rows. Not a state transition, so it cannot come out of the
      // setState diff: only the coordinator knows when the prompt left the app. The Run comes from
      // the Task because the event carries no runId.
      onPromptWrite: (e) => appJournal.note(promptWriteEventOf(store.get(), e, new Date().toISOString()))
    })

    // performRepair/repairOnce(repair.ts)가 받는 의존 묶음. 판정이 검증에서 왔든(onSettled, 아래)
    // 검토에서 왔든(서버의 startRepair·repairOnce, 아래 deps 정의부) 같은 것을 쓴다 — repair 의
    // 부수 효과는 판정의 출처에 상관없이 한 규칙이어야 한다. **선언과 대입이 갈린다**: 서버
    // deps.startWorker(코디네이터를 직접 부르지 않는 이 앱의 래퍼)가 있어야 채울 수 있는데, 그
    // deps 는 이 validator 뒤에 정의되기 때문이다. onSettled 는 이것을 클로저로만 참조하고 지금
    // 당장 읽지 않으므로, deps 정의가 끝난 뒤 대입해도 안전하다(그 자리의 주석 참고).
    let repairDeps: RepairDeps
    // 검증 배선(러너·판정 콜백·startValidation 본문)은 core/orchestration/exec/validation.ts 한 모듈이다 —
    // Host 도 같은 것을 짓는다(설계 §5.1, R12). 여기서는 앱의 값을 한 줄짜리 어댑터로 넘기기만 한다.
    // startReview·repairDeps·deps 는 이 아래에서 정의되지만 여기의 화살표 함수는 부를 때 읽으므로
    // 순서 문제는 없다(orchTails·repairDeps 와 같은 모양).
    const validation = createTaskValidation({
      getState: () => store.get(),
      setState: (next) => deps.setState(next),
      now: () => new Date().toISOString(),
      lang: () => core.lang,
      log: orchLog,
      assertAllowedPath: (p) => assertAllowedPath(p),
      storedConfigs: (p) => core.runConfig.get(p),
      runs: {
        start: (o) => core.run.start(o),
        recentOutput: (runId) => core.run.recentOutput(runId),
        stop: (runId) => core.run.stop(runId)
      },
      isAlive: (id) => core.sessions.list().some((s) => s.id === id && s.status === 'running'),
      startReview: (a) => startReview(a),
      startRepair: (a) => performRepair(repairDeps, a),
      firstCheckpointHead: (dispatchId) => appJournal.firstCheckpointHead(dispatchId),
      diffNames: (cwd, fromHead) => changedNames((args, o) => git(args, o), cwd, fromHead),
      folderState,
      // Plugins run in the Host: the app asks it (plugin Phase 5 C8). `deps` is defined below and read at the call.
      pluginCheck: (plugin, input, opts) =>
        deps.completionChecks?.run(plugin, input, opts) ?? Promise.resolve({ name: plugin, ...unavailable('plugin checks cannot run here') }),
      // GitHub CI is the Host's (GitHub lifecycle §4): a round this app runs hands it over through the socket
      lifecycleCiBegin: (args) => orchCall({ cmd: 'lifecycle-ci-begin', args, sessionId: '' }),
      // Task K: every check starts from the app's environment without what the Credentials list hides there (Q5), and a
      // sandboxed Task's inside its workers' sandbox, as the app's session manager builds it for the attempt's account
      platform: process.platform,
      checkEnv: (cwd) => core.sessions.checkEnv(process.env, cwd),
      sandboxedCheck: async (a) => {
        const account = core.accounts.list().find((x) => x.id === a.accountId)
        if (!account) throw new Error(`account ${a.accountId} is no longer registered, so the check cannot run in the sandbox its worker ran in`)
        const l = await core.sessions.checkLaunch({ account, cwd: a.cwd, command: a.command })
        return { launch: { file: l.file, args: l.args }, env: l.env, ...(l.runner ? { runner: true as const } : {}) }
      },
      // A check's words name the account by its name (Task K fix round 2)
      accountName: (id) => core.accounts.list().find((x) => x.id === id)?.label ?? null
    })
    orchValidator = validation.validator

    /** 검토 세션 하나를 띄운다 — 본문과 그것이 실패를 넘기는 reviewGate 는 core/orchestration/exec/review.ts
     *  한 모듈이다. Host 도 같은 것을 짓는다(설계 §5.1). 여기서는 앱의 값을 한 줄짜리 어댑터로 넘기기만
     *  한다. `deps` 는 이 아래에서 정의되지만 여기의 화살표 함수는 부를 때 읽으므로 순서 문제는 없다
     *  (orchTails·repairDeps 와 같은 모양). startWorker 는 **deps.startWorker** 다 — 코디네이터를 직접
     *  부르면 체인과 tail 이 붙지 않는다(그 이유는 review.ts 의 그 호출 자리에 있다). */
    const startReview = createReviewStarter({
      getState: () => store.get(),
      setState: (next) => deps.setState(next),
      now: () => new Date().toISOString(),
      lang: () => core.lang,
      log: orchLog,
      accounts: () => core.accounts.list(),
      loginStatus: (accountId) => core.accounts.loginStatus(accountId),
      assertAllowedPath: (p) => assertAllowedPath(p),
      // `(w)` 는 일부러다 — ipcConvergenceWiring.test.ts 의 남은 가드가 첫 `startWorker: (a) =>` 에 닻을 내린다.
      startWorker: (w) => deps.startWorker(w),
      specsDir,
      rangeDiff: (cwd, base, head, o) => readRangeDiff(cwd, base, head, o),
      // Whether the folder moved past the head a review judges, and the paths that range changes (universal agents Task 13)
      headOf: (cwd) => folderHead(cwd),
      rangeFiles: (cwd, base, head) => readRangeFiles(cwd, base, head),
      // A reviewer registered in Settings runs as this process's own child (design 3.5): nodeProcFactory, never the Host's
      // registry, so it dies with the app. `handle` is the in-process door, bound late like startWorker above.
      external: {
        settings: async () => core.appSettings.getReviewerSettings(),
        handle: (cmd, args) => orchHandleCommand(deps, { sessionId: UI_CALLER }, cmd, args),
        spawn: nodeProcFactory,
        // The launch gate of the registered agents this process starts (custom agents design): no program runs before a
        // person confirmed its command, args and env
        launch: core.agentRegistrations.gate,
        // What the checks in that folder start from: the app's environment without what the Credentials list hides there
        env: (cwd) => core.sessions.checkEnv(process.env, cwd).env,
        platform: process.platform,
        clientVersion: app.getVersion(),
        ...externalReviewIo(orchLog),
        treeState: trackedTreeState
      }
    })
    // Phase 5 A1: an external agent working a Task runs as this process's own child too, beside the external reviewers,
    // through the same door; its permission requests follow the permission mode in Settings, read at each one
    const externalWorks = createExternalWorks({
      getState: () => store.get(),
      setState: (next) => deps.setState(next),
      now: () => new Date().toISOString(),
      lang: () => core.lang,
      log: orchLog,
      specsDir,
      external: {
        settings: async () => core.appSettings.getReviewerSettings(),
        handle: (cmd, args) => orchHandleCommand(deps, { sessionId: UI_CALLER }, cmd, args),
        spawn: nodeProcFactory,
        launch: core.agentRegistrations.gate,
        env: (cwd) => core.sessions.checkEnv(process.env, cwd).env,
        platform: process.platform,
        clientVersion: app.getVersion(),
        ...externalReviewIo(orchLog),
        treeState: trackedTreeState,
        headOf: (cwd) => folderHead(cwd),
        permissionMode: async () => core.appSettings.getAgentPermissionMode()
      }
    })

    /** What reapWorktree (core/orchestration/exec/integrateGit.ts) may close and ask in the app.
     *  `isPathInUse` is called through a wrapper: it is declared further down registerIpc, and is
     *  initialised by the time any reap runs. */
    const reapCtx: ReapContext = {
      registry: core.worktrees,
      sessions: {
        inTree: (p) =>
          core.sessions.list().filter((x) => x.status === 'running' && isPathWithin(p, x.cwd)),
        anyRunningIn: (p) =>
          allSessions().some((x) => x.status === 'running' && isPathWithin(p, x.cwd)),
        kill: (id) => core.sessions.kill(id)
      },
      dispatches: () => orch?.deps.getState().dispatches ?? [],
      isPathInUse: (p) => isPathInUse(p),
      // An agent session is held by the Host alone; ask it before the folder goes (hostAcpSessions is declared further down)
      beforeRemove: reapBeforeRemove(
        () => hostAcpSessions('sessions-list', { acp: true }),
        () => ({ sessions: allSessions(), runs: core.run.listActive(), agentTerminals: agentTerminalUsers() })
      ),
      log: orchLog
    }
    const reapWorktree = (p: string, onBranchKept?: (branch: string) => void): Promise<boolean> => reapWorktreeIn(p, reapCtx, onBranchKept)
    /** The three things integrateWorktrees needs from the app (core/orchestration/exec/integrateGit.ts). */
    const gitCtx: IntegrateContext = {
      log: orchLog,
      lang: () => core.lang,
      // Through appWorkUnits: in front of a work-units Host the merge is registered on the Host's
      // collector (`work-units-git-op`), which is the one watching HEAD; otherwise on this app's.
      gitOp: {
        begin: (k, cwd) => appWorkUnits.gitOpBegin(k, cwd),
        end: (id) => appWorkUnits.gitOpEnd(id)
      },
      reap: reapWorktree
    }

    // 자동 진행 — 배치 루프, 예약 발화, 잠든 코디네이터 깨우기. 본문과 그 이유는 전부
    // core/orchestration/exec/dispatchLoop.ts 에 있고(Host 가 같은 것을 짓는다), 여기 남는 것은 앱의
    // 어댑터다. **setState 뒤에 매단다**: 커밋 훅의 schedule 이 loop.run() 을 부른다(아래
    // afterOrchCommit). 띄우는 길은 orchHandleCommand 하나뿐이다 — openDispatch 나 deps.startWorker 를
    // 직접 부르면 CLI 가 지나는 검사(회로 차단, 열린 Dispatch, 실패 롤백)를 앱만 건너뛰는 두 번째 문이
    // 생긴다. `deps` 는 아래에서 정의되지만 이 화살표들은 부를 때 읽으므로 순서 문제는 없다
    // (startReview 의 `(w) => deps.startWorker(w)` 와 같은 모양).
    const loop = createDispatchLoop({
      // A scheduled fire of a Job with an Antigravity or OpenCode coordinator goes to the Host, as the window's ▶ does
      // (release step 2, loopHandle): this process cannot start one. A Host that is not running answers 409, the fire's
      // failure log records it, and the arming has moved on. Every other command, a Claude or Codex Job's fire too, stays here.
      handle: loopHandle({
        state: () => deps.getState(),
        host: hostAgentCoordinator,
        local: (cmd, args) => orchHandleCommand(deps, { sessionId: UI_CALLER }, cmd, args)
      }),
      getState: () => deps.getState(),
      accounts: () => core.accounts.list(),
      loginStatus: (accountId) => core.accounts.loginStatus(accountId),
      lang: () => core.lang,
      forkRunWorktree: (a) =>
        forkWorktree({ repoPath: a.repoPath, name: a.name, ...(a.base !== undefined ? { base: a.base } : {}) }, forkCtx),
      // A dependency folder already merged and reaped is skipped (integrateLive, G5c final review C1)
      integrate: (runRoot, merges) => integrateLive(runRoot, merges, (into, ends) => integrateWorktrees(into, ends, {}, gitCtx), { log: orchLog }),
      reap: (p) => reapWorktree(p),
      isRegisteredWorktree: (p) => core.worktrees.list().some((w) => isSamePath(w.path, p)),
      // Chats too (2026-10-13, spec E5): a Run's external coordinator can be a chat session. Every other caller asks
      // about a Dispatch's session, and no Dispatch names a chat, so their answers do not change.
      sessionAlive: (id) => liveSessionIn(allSessions(), id),
      // L1: exited with a real code. A lost-sight exit is a Host-held session still running, and a
      // session not in the list is one this app cannot tell about: neither confirms a stop.
      sessionGone: (id) =>
        core.sessions
          .list()
          .some((x) => x.id === id && x.status === 'exited' && x.exitCode !== undefined && x.exitCode !== PTY_LOST_SIGHT_EXIT_CODE),
      sessionBusy: (id) => busyState.get(id) ?? null,
      typeInto: (id, text) => core.sessions.write(id, text),
      asks,
      // An Antigravity or OpenCode coordinator (release step 2) is an agent terminal session the Host holds: its pty is the
      // terminal manager's here, never core.sessions', so busyState never reads it, the write above and the stop
      // (killWorkerSession, which asks the Host for a `session` pty) never reach it. The loop leaves it to the Host.
      coordinatorOutOfReach: (id) => isAgentTerminalId(id) || isAcpSessionId(id),
      lastOutputAt: (id) => core.sessions.lastOutput(id),
      lastPersonInputAt: (id) => personInputAt.get(id) ?? null,
      // 앱에서 "운전해도 되는가" 는 서버가 서 있고, dispatch 를 알리는 Host 가 몰지 않는가다(§4.2, N8).
      // 슬롯마다 다시 묻으므로, 한 바퀴 도중에 그런 Host 가 붙으면 그 자리에서 멈춘다.
      mayStart: () => orch !== null && !hostDrives(),
      log: orchLog,
      nowMs: () => Date.now()
    })
    orchLoop = loop

    // The state before this write, so a Run's finish can be caught as an edge (runRecord.ts) rather
    // than read as a state — outcomeOf is derived, so "finished" stays true on every round after the
    // last task lands. Local to this boot: a restart has no previous state either, the same rule a
    // fresh app start needs (see the null fallback in setState below).
    let prevOrchState: OrchState | null = null

    /**
     * Everything this app owes a commit once it has landed — **whichever process made it** (ruling
     * F54). The list, and why it is one function rather than two, is in `createOrchCommitHook`; what
     * stays here is the wiring, because every one of these depends on something local to this boot.
     */
    const afterOrchCommit = createOrchCommitHook({
      // Asked at every commit, not decided once at boot: whether this app writes follows the Host it
      // last greeted (P8), and a refill or a push from a Host that writes the journal records nothing.
      record: (prev, next) => appJournal.record(prev, next),
      checkpoint: (events, next) => appJournal.checkpoint(events, next),
      push: pushOrchState,
      // Assembling the record needs the project key and the understanding pipeline, so it stays on
      // this side; which Runs finished is the hook's judgement (justFinished), and the record's fields
      // are core's (runRecordInputOf), shared with the Host's commits. In front of a Host that writes
      // How It Works, appUnderstanding records nothing: the Host records the Run at its own commit.
      onRunFinished: ({ runId, state }) => {
        const built = runRecordInputOf(state, runId)
        if (!built) return
        void appUnderstanding.onRunFinished({ ...built, projectPath: understandingKeyOf(built.projectPath) })
      },
      previous: () => prevOrchState,
      remember: (next) => {
        prevOrchState = next
      },
      // 떠나 보내는 promise 에 **종단 .catch 가 있어야 한다**(startReview 와 같은 이유: 붙이지
      // 않으면 unhandled rejection 이 main 프로세스를 죽인다).
      schedule: () => void loop.run().catch((e) => orchLog(`scheduler failed: ${String(e)}`)),
      log: orchLog
    })
    onOrchCommit = afterOrchCommit

    const deps: OrchServerDeps = {
      getState: () => store.get(),
      // The agent profiles (Agent Profiles design §6): this app answers its own UI's run-create and task-create, so it
      // reads the store the Host writes, from the same profile folder its spawns resolve profiles from
      readAgentProfiles: () => readAgentProfiles(app.getPath('userData')),
      // The completion check plugins are the Host's (plugin Phase 5 C7, C8): this copy's early refusals and the app's
      // own checks ask it, as the app.
      completionChecks: createAppCompletionChecks({ call: (m) => orchCall(m) }),
      // An external agent's turn log, read from this profile's own review-logs folder, as the Host reads it (`tasks-output`)
      readExternalLog: async ({ taskId, dispatchId }) => {
        return await readExternalLogTail(transcriptFileOf(path.join(app.getPath('userData'), 'orch', 'specs'), taskId, dispatchId))
      },
      // A local Run's changed files and diffs (remote runtime design Phase 10), from this machine's git, as the Host
      // reads them for a remote one.
      changes: {
        read: (repo, base, head) => readChanges(repo, base, head),
        diff: (repo, base, head, f) => readFileDiff(repo, base, head, f),
        // Phase 3 Part 4: a range that is not a fast-forward is attributed to no one
        isAncestor: (repo, base, head) => isAncestorOf(repo, base, head),
        state: folderState
      },
      // The files commands (remote files design), from this machine's disk and git as the Host answers them, searching over
      // the index the editor's own search keeps
      // Server file operations design: a delete through it keeps its copy in this app's Local History, so the explorer's
      // history window lists it beside the editor's own deletes
      files: createFilesPort(fileIndex, { history: core.localHistory }),
      // The files this profile's observe audit saw a Task write (Phase 3 Part 4): "confirmed by observe audit"
      auditWrites: (a) => auditWriteTargets(app.getPath('userData'), a),
      resultFiles: createResultFiles({ probe: (real) => mediaProbe.probe(real) }),
      // Passed in a form that is definitely awaited — the caller's await contract stays. save() itself
      // now serialises writes too, but what that prevents is inversion when two flows overlap; within a
      // single flow, waiting for the previous write before re-reading is still the caller's
      // responsibility.
      // This is also where the Jobs sidebar is pushed from. Not server.ts's commit(): that helper is
      // local to handleCommand and only five of its command branches route through it — the rest call
      // deps.setState directly, and so does handleExit (a worker session dying is exactly the change
      // the sidebar has to show). setState is the one point they all share, so the push cannot be
      // missed by a command that writes state its own way. `next` is what was just committed, so no
      // re-read is needed. A command that writes twice (worker-start) pushes twice — the payload is
      // one project's Runs and the renderer replaces its copy wholesale, so a duplicate is a no-op.
      setState: async (next) => {
        // **The journal is written by the hook, after the write is accepted** — not here, ahead of it
        // (ruling F56/d). The reason the ordering changed is in `createOrchCommitHook`: a write can be
        // refused now, and a row for a transition that never happened is read by the reconciler as a
        // fact rather than as an absence.
        const prev = store.get()
        await store.save(next)
        // Everything this commit owes is the hook's, and the Host's own commits owe exactly the same
        // list (ruling F54).
        afterOrchCommit({ prev, next })
      },
      // The .bak for reset — the one documented safety net for a destructive operation
      backup: () => store.backup(),
      // `run-merge`, `run-delete --merge` and `run-delete --remove-worktrees` — the bodies and their
      // reasons are worktreeDeps in core/orchestration/exec/integrateGit.ts.
      ...worktreeDeps({
        integrate: (into, ends, opts) => integrateWorktrees(into, ends, opts, gitCtx),
        reap: reapWorktree,
        log: orchLog
      }),
      // run-start's cleanup of a fresh Run worktree whose coordinator failed to start (R25): the same
      // branch the Host takes, with reapWorktree's in-use check. Its false is "not removed", never
      // "in use", so the 400 says the folder could not be removed (C7).
      discardRunWorktree: appDiscardRunWorktree(reapWorktree),
      /** 이 Run 이 일할 워크트리를 하나 만든다 — 인계 시점에 서버가 부른다(run-start).
       *
       *  **forkWorktree 를 그대로 쓴다.** 프로젝트가 **서 있는 브랜치**에서 갈라 주는 판단이 그
       *  안에 있고, raw createWorktree 를 부르면 origin/HEAD 에서 갈라져 최종 병합이 엉뚱한 조상을
       *  끌고 온다 — 스케줄러의 게으른 생성이 같은 함수를 쓰는 이유와 같다. 그 판단은 한 곳에만
       *  있어야 한다. */
      makeRunWorktree: (a) =>
        forkWorktree({ repoPath: a.repoPath, name: a.name }, forkCtx),
      /** 이 Run 을 관리할 코디네이터 세션을 띄운다 — the body, and the reasoning for its brief file,
       *  its one-account chain and its permission mode, is startCoordinatorSession in
       *  core/orchestration/exec/workerStart.ts. What stays here is the app's spawn adapter.
       *  An Antigravity or OpenCode coordinator is refused: only the Host opens agent terminals (release step 2). */
      startCoordinator: async (a) =>
        startCoordinatorSession(
          {
            specsDir,
            preTrust: preTrustWorkspace,
            bypassPermissions: async () => core.appSettings.getAgentPermissionMode() === 'yolo',
            spawn: async ({ sandbox, ...o }) => {
              // A coordinator is an agent's session too: its tab closes when it ends (2026-10-20). One of a Job a sandboxed
              // session made starts in the sandbox (final fix pass, C3)
              const info = await spawnSession({ ...o, startedBy: 'agent', ...(sandbox ? { forceSandbox: true } : {}) })
              // **탭을 띄우는 것이 이 한 줄이다.** 공용 spawnSession 은 이 이벤트를 내지 않는다 — 사용자
              // 경로에서는 반환값이 렌더러로 가서 App.tsx 가 탭을 만들기 때문이다(그 함수 위의 주석).
              // main 안에서 직접 부르는 이 자리는 반환값이 렌더러에 닿지 않으므로, 워커 세션이 그랬던
              // 것처럼 탭 없는 세션이 된다. 코디네이터 탭은 보여야 한다는 것이 이 기능의 결정이고
              // (사람이 직접 지시할 자리가 그것이다), 탭이 없으면 그 자리가 사라진다.
              //
              // 실패는 삼킨다 — 같은 관례다(startWorker 의 emit): 부수적 실패가 세션 생성을 막지 않고,
              // 탭은 다음 렌더러 마운트의 sessions.list() 재입양이 만든다.
              try {
                send('session:created', info)
              } catch (err) {
                orchLog(`session:created emit failed session=${info.id}: ${String(err)}`)
              }
              return info
            },
            log: orchLog
          },
          accountCoordinatorStart(a)
        ),
      // A coordinator a hand-over started and cannot use: another one already holds the Run's slot
      // (Task 1 fix round 1, I2). Killed the way worker-stop kills a worker, the app's or the Host's pty.
      stopCoordinator: (sessionId) => coordinator.stopSession(sessionId),
      // Whether a coordinator is parked in `check --wait` (final round 3, I-A). Those waits are served by the
      // Host, which every CLI call reaches, so when this app drives it asks the Host; an older, absent or
      // silent Host answers unknown, and the fire then skips (coordinatorIdle.ts).
      coordinatorIdle: (runId, sessionId) =>
        askHostCoordinatorIdle({ status: () => hostClient?.status() ?? null, call: orchCall, log: orchLog }, runId, sessionId),
      // Every worker start goes through this one wrapper — the auto-dispatch loop, the CLI's
      // worker-start and review Dispatches alike. The chain rule and the tail are
      // startWorkerWithChain's (core/orchestration/exec/workerStart.ts), which the Host will call
      // (Task 9).
      startWorker: (a) =>
        startWorkerWithChain(
          {
            getState: () => store.get(),
            accounts: async () => core.accounts.list(),
            loginStatus: (id) => core.accounts.loginStatus(id),
            coordinator,
            tails: orchTails,
            log: orchLog
          },
          a
        ),
      releaseWorker: async ({ dispatchId }) => {
        // The coordinator does not know about state, so the wiring pulls the material for the "is it
        // safe to close" verdict out of state and passes it in (the computation is in release.ts, and
        // tests pin it down). worker-release is the only command that comes straight here without the
        // dispatch's existence being validated first.
        const args = releaseArgsFor(store.get().dispatches, dispatchId)
        if (!args) {
          orchLog(`worker-release: unknown dispatch ${dispatchId} — there is no session to close`)
          return
        }
        await coordinator.releaseWorker(args)
      },
      // Dispatch 가 닫혔는데 세션은 살아 있는 자리에서 서버가 부른다(server.ts 의 JSDoc). provider 를
      // 가리지 않고 둘 다 부른다 — 등록은 계정의 provider 로 갈리지만(spawnSession) 여기서 그것을
      // 다시 알아내면 판정이 두 곳으로 갈라진다. 각 unregister 는 모르는 id 에 무해하고, 이것은
      // onData/onExit 이 두 코디네이터를 함께 부르는 것과 같은 관례다.
      unregisterRolling: (sessionId) => {
        rolling?.unregister(sessionId)
        codexRolling?.unregister(sessionId)
      },
      // The Host answers from accounts.json through the same function (accountsFile.ts), so the two
      // answers cannot drift apart. `withDefault` marks each provider's default by the registry's login check.
      listAccounts: (provider, opts) =>
        orchAccountsFor(
          core.accounts.list(),
          provider,
          opts?.withDefault ? (a) => core.accounts.loginStatus(a.id) : undefined
        ),
      // limit is a line count (200 by default). The tail is returned as-is even after the session has
      // died — worker-release does not clear output. Why untracked, empty, and non-empty tails get three
      // different messages is explained in tail.ts (an empty string reads as "the worker did nothing").
      readWorker: async ({ dispatchId, limit }) => {
        if (!store.get().dispatches.some((x) => x.id === dispatchId))
          return `(unknown dispatch: ${dispatchId})`
        return orchTails.read(dispatchId, limit)
      },
      // Read on every request — turning it off at runtime has to reject the session-task-* commands
      // from then on. workUnitCollector is declared further down (around the `WorkUnitCollector`
      // construction) — referencing it here is fine because these arrows only run once a call comes
      // in, well after that declaration has run.
      trackingEnabled: () => core.appSettings.getWorkUnitTrackingEnabled(),
      // Same reasoning again, for browser-js — and `agentRuns` is built above this function so the
      // deps can name it here.
      browserEnabled: () => core.appSettings.getAgentBrowserEnabled(),
      browserRun: (sessionId, script, sandboxed) => agentRuns.run(sessionId, script, sandboxed),
      // Same reasoning again, for `handoff` — read on every request so switching Smart Resume off
      // rejects the command from then on.
      handoffEnabled: () => core.appSettings.getResumeStrategy() === 'smart',
      handoffs: {
        save: async (sessionId, body) => {
          const sessions = core.sessions.list()
          const info = sessions.find((s) => s.id === sessionId)
          const provider = providerOfSession(sessionId, sessions, (id) => core.accounts.get(id))
          if (!info || !provider)
            return { ok: false, status: 409, error: `unknown session: ${sessionId}` }
          // git is read here, at save time, so the briefing can later say whether the tree moved.
          // A folder that is not a repository stores null and the briefing makes no HEAD claim.
          const git = await readGitSummary(info.cwd).catch(() => null)
          const memo: Handoff = {
            ...body,
            version: 1,
            sessionId,
            projectPath: info.cwd,
            provider,
            createdAt: new Date().toISOString(),
            git: git ? { branch: git.branch, head: git.head } : null
          }
          try {
            await handoffs.save(memo)
          } catch (err) {
            orchLog(`handoff save failed session=${sessionId}: ${String(err)}`)
            return { ok: false, status: 500, error: 'the memo could not be written' }
          }
          return { ok: true, savedAt: memo.createdAt }
        }
      },
      sessionTasks: {
        start: (sessionId, objective) => workUnitCollector.startTask(sessionId, objective),
        complete: (sessionId, input) => workUnitCollector.completeTask(sessionId, input),
        cancel: (sessionId, reason) => workUnitCollector.cancelTask(sessionId, reason)
      },
      probeLimit: makeLimitProbe({
        // The key is the app session id (that is what StatusLineManager.read uses to find the capture file)
        statusLinePayload: (sessionId) => core.statusLinePayload(sessionId),
        configDirOf: (accountId) => {
          try {
            return core.accounts.get(accountId).configDir
          } catch {
            return null
          }
        },
        // The rollout the worker's pty note names (the Host's spawner or this app's watcher wrote it), from the Host's
        // list, which keeps an ended session's note. No Host, or no answer: null, and the folder-and-time search runs.
        rolloutPathOf: async (sessionId) => {
          const entries = await hostPtyList?.()
          return entries ? noteRolloutPath(entries, sessionId) : null
        },
        log: orchLog
      }),
      // run-create 가 --cwd 를 저장하기 전에 통과시키는 해석기. 규칙(후보의 순서, 저장소 경계,
      // 받은 cwd 로의 폴백)은 Host 와 같이 쓰는 resolveProjectRootFrom(core/files/tree.ts)에 있고,
      // 여기서는 앱의 두 후보 목록을 모아 넘긴다. 앱이 없을 때는 Host 가 제 워크트리 레지스트리와
      // 감시자 없는 기록 목록으로 같은 함수를 부른다(host/projectRoots.ts).
      resolveProjectRoot: async (cwd) =>
        resolveProjectRootFrom({
          cwd,
          repoPaths: core.worktrees.list().map((w) => w.repoPath),
          projectPaths: await core.history.accountProjectPaths(),
          repoRoot
        }),
      // 코디네이터가 --validate 에 넣을 목록. 조립은 하지 않으므로
      // loadRunConfigs 만 부른다.
      // `astera status` 가 세는 값 둘. 세션은 SessionManager 의 것이고 버전은 Electron 의
      // 것이라, 둘 다 OrchState 만 보는 층에는 없다.
      runningSessions: () => core.sessions.runningAppOwned().length,
      appVersion: () => app.getVersion(),
      listRunConfigs: async (projectPath) => {
        const { configs } = await loadRunConfigs({
          projectPath,
          stored: core.runConfig.get(projectPath),
          // 이 층의 모든 호출(run-configs, run-configs-list, tasks-add)은 상태의 Job cwd 를 넘긴다.
          // 셸에서 만든 Job 의 새 폴더도 받는다 — 앱이 닫혀 있을 때 Host 가 읽는 것과 같은 경계다.
          assertAllowedPath: allowingJobCwds(() => store.get().jobs, assertAllowedPath)
        })
        return configs.map(orchRunConfigOf)
      },
      // `astera sessions read` 의 pending — 대화 세션이 열어 둔 카드는 어댑터의 프로토콜 상태에만
      // 있다(CLI phase D4). 모르는 id 에는 null 이다. Host 가 묻고, 앱이 없으면 칸을 싣지 않는다.
      // 쥐지 않은 세션(재접속 중)은 카드를 모른다 — null(없음)이 아니라 undefined(모름)다.
      chatPending: async (sessionId) =>
        core.chat.has(sessionId) ? chatPendingOf(core.chat.state(sessionId)?.request ?? null) : undefined,
      // `astera sessions send --wait` (CLI spec §15): where a chat session this app holds is in its turn, as
      // its adapter decodes it. undefined for a session it does not hold (yet), which the Host reads as
      // "cannot say" rather than as a turn that ended.
      chatTurn: async (sessionId) => {
        if (!core.chat.has(sessionId)) return undefined
        const st = core.chat.state(sessionId)
        if (!st) return undefined
        return {
          alive: core.chat.info(sessionId)?.status === 'running',
          status: st.status,
          error: st.error,
          prompt: chatPromptsOf(sessionId, core.chat.pendingOf(sessionId))[0] ?? null
        }
      },
      // `astera sessions send` 가 대화 세션에 치는 턴. 스케줄러와 Slack 이 쓰는 그 세션 드라이버로
      // 넘겨 앱의 턴 상태가 제 것으로 남는다. 카드가 열려 있으면 치지 않고 그 카드를 돌려준다 —
      // 답은 앱에서 사람이 한다(R4.3). Slack 은 여기서 카드에 답하지만, 셸에서 온 글자를 승인이나
      // 질문의 답으로 읽는 것은 이 명령의 약속이 아니다.
      // Chat takeover C3: the open permission prompts of the chat sessions this app holds (it is their
      // writer), and an answer to one of them. The Host forwards these only to an app that yields
      // chat-takeover (Task 8). A question is answered in Astera only (P6).
      chatPrompts: async (sid) => ({
        prompts: core.chat
          .list()
          .filter((i) => !sid || i.id === sid)
          .flatMap((i) => chatPromptsOf(i.id, core.chat.pendingOf(i.id))),
        complete: true
      }),
      chatAnswer: async (sid, rid, decision) => {
        if (!core.chat.has(sid)) return { answered: false, reason: 'not-held' }
        const r = core.chat.pendingOf(sid).find((x) => x.id === rid)
        if (!r) return { answered: false, reason: 'not-open' }
        if (r.kind === 'question') return { answered: false, reason: 'question' }
        try {
          await core.chat.answer(sid, rid, { kind: 'approval', decision: decision === 'allow' ? 'accept' : 'decline' })
          return { answered: true }
        } catch (err) {
          // Final review M3: only "no open request" is not-open; an EPIPE or a refused write is not-held.
          const failed = chatAnswerFailureOf(err)
          if (failed.answered === false && failed.reason === 'not-held')
            orchLog(`chat ${sid}: answering ${rid} failed: ${String(err)}`)
          return failed
        }
      },
      chatSend: async (sessionId, text, by) => {
        // 아직 되찾지 않은 세션 — 지금 상태 때문이다. 오류(1)가 아니라 거절(6)로 돌려준다.
        if (!core.chat.has(sessionId)) return { sent: false, reason: 'not-held' }
        const pending = chatPendingOf(core.chat.state(sessionId)?.request ?? null)
        if (pending !== null) return { sent: false, pending }
        if (!orchWiring) throw new Error('orchestration is not wired in this app')
        await orchWiring.deliverChat(sessionId, text, by)
        return { sent: true }
      },
      // 큐에 넣고, 그 옆에서 완료 정책 지문과 의심 파일을 계산한다 — 본문은 validation.ts 에 있다.
      startValidation: (a) => validation.startValidation(a),
      // 검토를 시작한다. 검증과 달리 **세션을 띄운다** — 그래서 provider·계정을 고르고, 검토
      // Dispatch 를 커밋하고, deps.startWorker 를 부르는 세 걸음이다. 동기 서명이므로
      // 비동기 작업은 안에서 흘려보낸다(startValidation 이 큐에 넣기만 하는 것과 같은 이유:
      // 기다리면 worker_done 응답이 그만큼 늦어지고 워커 세션이 그 자리에서 멈춘다).
      startReview: ({ taskId }) => {
        // 떠나 보내는 promise 에 **종단 .catch 가 있어야 한다.** 안의 catch 는 gate() 를 기다리고
        // gate() 는 store.save 를 기다리는데, 그 쓰기(tmp+rename)는 거부될 수 있다 — 디스크가 찼거나
        // Windows 에서 rename 이 잠겼을 때다. 붙이지 않으면 그 거부가 main 프로세스의 unhandled
        // rejection 이 되고, Node 의 기본값은 그것으로 프로세스를 죽이는 것이다. validator 가 같은
        // 패턴(void ... .catch(log))을 쓴다. 조용히 삼키지 않고 로그를 남긴다.
        void startReview({ taskId }).catch((e) =>
          orchLog(`startReview failed task=${taskId}: ${String(e)}`)
        )
      },
      // Phase 5 A1: the run of an external agent on the Dispatch external-work-start just opened. It never throws.
      startExternalWork: (a) => externalWorks.start(a),
      // 검토 판정이 읽는 구조화된 결과(server.ts 의 send worker_done, 검토 분기). **완성된 경로를
      // 받는다** — suffix(`.review.json`)를 붙이는 자리는 그 호출부 하나뿐이다(그쪽 주석). 여기서
      // 또 붙이면 `….md.review.json.review.json` 을 찾다가 조용히 못 찾아 구조화된 판정 기능이
      // 죽은 채로 아무 신호도 내지 않는다. 없으면 null(outcome 으로 해석); 읽기 실패는 던진다 —
      // 서버가 그것을 잡아 'malformed' 로 다룬다(조용히 삼키면 "이슈 없음"이 되어 깨진 판정이
      // 통과가 된다).
      readReviewFile: async (specPath) => {
        try {
          return await fs.readFile(specPath, 'utf8')
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw e
        }
      },
      // 판정 직전의 repair 대상(repair.ts) — 마지막 구현·수리 세션이 살아 있으면 그 세션, 아니면
      // 새 워커(설계 D3). validator 의 onSettled 가 검증 판정에서 하는 것과 같은 판정을, 여기서는
      // 검토 판정을 위해 서버가 부른다.
      repairTargetFor: (taskId) =>
        repairTargetFor(store.get(), taskId, (id) =>
          core.sessions.list().some((s) => s.id === id && s.status === 'running')
        ),
      // 판정이 새로 연 repair Dispatch 의 부수 효과(repair.ts 의 performRepair). **커밋 뒤에만
      // 부른다** — server.ts 가 그 순서를 지킨다(호출부의 주석). fire-and-forget 이다:
      // OrchServerDeps.startRepair 는 void 를 돌려주고 호출자도 기다리지 않으므로, 종단 .catch 가
      // 필요하다(startReview 와 같은 이유 — 붙이지 않으면 main 프로세스가 죽는다).
      startRepair: ({ dispatchId }) =>
        void performRepair(repairDeps, { dispatchId }).catch((e) =>
          orchLog(`repair failed dispatch=${dispatchId}: ${String(e)}`)
        ),
      // 소진 Gate(kind: 'convergence-exhausted')의 retry-once 답(repair.ts 의 repairOnce). **그
      // 함수 자신의 Promise 를 그대로 돌려준다 — void·catch 로 끊지 않는다.** gate-resolve
      // (server.ts)가 이 반환을 기다려 "Dispatch 가 이미 커밋됐다"까지만 기다린다(그 호출부의
      // 주석); 여기서 끊으면 그 await 가 곧바로 풀려 응답이 Dispatch 커밋보다 먼저 나가고, 그
      // 창으로 worker-release·worker-start 가 same-session repair 가 노리는 세션에 슬쩍 들어올 수
      // 있다. repairOnce 자신이 실패를 이미 로그하므로(그 함수의 주석) 여기서 또 잡을 것이 없다.
      // The answered state too, so the Dispatch and the answer are one write (GitHub lifecycle G3c1 final review M4)
      repairOnce: (a) => repairOnce(repairDeps, a),
      // Gate 문구의 언어. 배선이 앱 언어를 넘긴다 — 이 파일의 다른 모든 lang 자리와 같다.
      lang: () => core.lang,
      log: orchLog,
      // Job Continuity P1: a worker Dispatch just closed without an outcome, so its Task is
      // stranded. Always injected — the wiring always sets this property — but a no-op whenever
      // `recovery` is null (the toggle is off, or the reconciler has not been built yet on this very
      // first call).
      onDispatchLost: (a) =>
        void (
          recovery &&
          recoveryOwner.appRecovers() &&
          recovery.reconcileOne(a.dispatchId).catch((e) => orchLog(`recovery: reconcileOne failed: ${String(e)}`))
        )
    }

    // 위에서 선언한 repairDeps 를 이제 채운다 — deps.startWorker(방금 끝난 정의)가 있어야 한다.
    // RepairDeps.startWorker 는 이 앱의 래퍼다(코디네이터를 직접 부르지 않는다 — 그 이유는
    // RepairDeps 의 JSDoc, startReview 의 주석과 같다: 래퍼가 롤링 체인과 출력 tail 을 붙인다).
    repairDeps = {
      getState: () => store.get(),
      setState: (n) => deps.setState(n),
      startWorker: (a) => deps.startWorker(a),
      // An external agent's repair runs on the driver that runs its every attempt (universal agents Task 17)
      startExternalWork: (a) => externalWorks.start(a),
      isAlive: (id) => core.sessions.list().some((s) => s.id === id && s.status === 'running'),
      knowledge: (cwd) => knowledgeIn(cwd, orchLog),
      lang: () => core.lang,
      log: orchLog,
      now: () => new Date().toISOString()
    }

    // The re-drive for the validations and reviews a restart interrupted. **Built here, well before
    // it is first run** (that is at the end of this function, once `orch` stands): the two deps above
    // tell it about every resume the ordinary path starts, and the first of those happens in the
    // pending-report drain, which is between here and there.
    resumeSweep = createResumeSweep({
      // 거울이 비어 있으면 null — 빈 상태로 판정하면 "끊긴 것이 없다" 는 거짓말이 된다. 여기까지
      // 왔다는 것은 state-get 이 성공했다는 뜻이라 실제로는 늘 차 있다.
      getState: () => (orchMirror.loaded() ? orchMirror.getState() : null),
      startValidation: (r) => deps.startValidation?.(r),
      startReview: (r) => deps.startReview?.(r),
      now: () => new Date().toISOString(),
      log: orchLog
    })

    // Job Continuity P1's reconciler needs the store and the deps above, both local to this closure —
    // openContinuity (outside bootOrch) cannot build it, so it only calls this builder. Assigned here,
    // after `deps` is complete, and invoked once below if continuity is already on; a later runtime
    // toggle-on calls it through openContinuity's own `buildRecovery?.()`.
    buildRecovery = () => {
      if (!appJournal.enabled()) return
      // Nulling `recovery` (closeContinuity, on toggle-off or will-quit) cannot cancel a sweep that
      // is already running — reconcileAll/reconcileOne hold this reconciler through their own
      // closure, so a running one would otherwise go on to call deps.startWorker seconds after the
      // person turned Job Continuity off. `mine` lets the last gate before anything is spawned ask
      // whether this reconciler is still the live one.
      let mine: RecoveryReconciler | null = null
      mine = new RecoveryReconciler({
        getState: deps.getState,
        setState: deps.setState,
        journal: appJournal.reconcilerJournal,
        readGitFacts: (cwd) => readGitFacts(cwd),
        smartResume: () => core.appSettings.getResumeStrategy() === 'smart',
        // The last gate before a worker is spawned. Turning the toggle off, or quitting, must not
        // put a worker on the disk a moment later — so this checks that `recovery === mine` (still
        // the live reconciler, not one closeContinuity already retired). The reconciler journals
        // this as RECOVERY_FAILED through its own swallow-and-log helper, which is the honest record
        // of what happened.
        execute: async (a) => {
          if (recovery !== mine)
            return { ok: false, error: 'recovery was turned off while this attempt was being decided' }
          if (!recoveryOwner.appRecovers()) return { ok: false, error: 'the Host recovers now, so this app starts nothing' }
          return executeRecovery(a, {
            getState: deps.getState,
            setState: deps.setState,
            startWorker: deps.startWorker,
            startValidation: deps.startValidation,
            readGitSummary,
            // 크래시로 재시작된 repair 가 다시 조립하는 spec 파일도 원래 repair·평범한 재배치와 같은
            // project-knowledge 절을 싣는다 — 이 seam 은 execute.ts 가 이미 갖고 있었고(Task 11),
            // 주입은 이 배선의 몫이었다. repairDeps.knowledge 와 같은 값이다(repair.ts 와 같은 이유).
            knowledge: (cwd) => knowledgeIn(cwd, orchLog),
            // Read at the moment the Gate is written, not captured here: the settings handler
            // reassigns core.lang, and a Gate opened after that should be in the new language.
            lang: () => core.lang,
            log: orchLog
          })
        },
        log: orchLog,
        now: () => new Date().toISOString()
      })
      recovery = mine
    }
    if (appJournal.enabled()) buildRecovery()

    /**
     * **The one-time pause for work the old orchestration toggle had parked** (ruling F62).
     *
     * Turning that toggle off never tore anything down — it left five guards standing still, and
     * this task removed all five and made the server start unconditionally. So a person who
     * switched orchestration off mid-flight would, on their next launch, have the scheduler
     * dispatch, the templates fire and the reconciler spawn replacements: their accounts spent and
     * commits landed on the strength of a decision they made in the other direction. `paused` is
     * what all four of those read, and one click in the Jobs list undoes it.
     *
     * **Above `orch = {…}` on purpose.** A throw here reaches `startOrch`'s catch with `orch` still
     * null, so the drain, the scheduler, the recovery sweep and the resume sweep — everything below
     * that could act on this state — do not run at all. Failing into "nothing happened" is the only
     * acceptable direction for a guard whose job is to stop unasked-for spending.
     *
     * **The marker is written last**, after the state write has landed, so a failed pause is retried
     * on the next launch rather than recorded as done.
     *
     * **And it is written even when nothing is paused** (ruling F64). The profiles that had the
     * toggle *on* have nothing to stop, but they are the ones that most need the record: the old key
     * has left `persist`, so their next ordinary settings write drops it, and a launch after that
     * would read the absence as "it was off" and pause the very Runs this exists to protect. The
     * `{ pause }` object rather than a boolean is what makes that hard to get wrong here — there is
     * one branch to be inside, and the record is the last thing in it.
     */
    const migration = core.appSettings.orchAlwaysOnMigration()
    const parkedByTheOldToggle = migration?.pause === true
    if (migration) {
      if (migration.pause) {
        const paused = pauseWorkParkedByTheToggle(store.get())
        if (paused.runs.length > 0 || paused.jobs.length > 0) {
          await deps.setState(paused.state)
          orchLog(
            `always-on migration — orchestration used to be off on this profile, so ${paused.runs.length} run(s) ` +
              `[${paused.runs.join(', ')}] and ${paused.jobs.length} schedule(s) [${paused.jobs.join(', ')}] were ` +
              `paused rather than restarted. Resume them from the Jobs list when you want them to go on.`
          )
        } else orchLog('always-on migration — nothing was parked on this profile, so nothing was paused')
      } else
        orchLog(
          'always-on migration — orchestration was already on for this profile, so nothing was paused; recorded so a later settings write cannot make this look like an off profile'
        )
      await core.appSettings.markOrchAlwaysOnMigrated()
    }

    // The same string `startHost` hashes into the Host's address (`hostAddress`), so a session told
    // this folder derives exactly this app's Host and no other.
    const profileDir = app.getPath('userData')
    const dir = path.join(profileDir, 'orch')
    // A `writeShuttle` ENOSPC on a full disk reaches the caller's catch with `orch` still null, which
    // is the truth: nothing was assigned and nothing needs unwinding. There is no listening socket to
    // close first any more — the command layer is the Host's (host control plane design §7).
    // win32: from a non-ASCII install folder outside the user folders, the session `.cmd` goes through
    // the same %LOCALAPPDATA%\astera\app junction as the public one (sessionCmdLink), made here before
    // any session starts. It is never removed from this path. When it cannot be made, the path is raw.
    const sessionLink = await sessionCmdLink(
      {
        // binDirFor directly, not cliBinDir: that const is declared further down registerIpc.
        publicDir: binDirFor({ platform: process.platform, env: process.env, home: app.getPath('home') }),
        execPath: process.execPath,
        entryPath
      },
      (w) => orchLog(`session astera shuttle: ${w.code}: ${w.detail}`)
    )
    const cliPath = await writeShuttle({ dir, execPath: process.execPath, entryPath, link: sessionLink, hfShims: true })
    orch = { deps, cliPath, skillsPath, profileDir }
    // What a person opened while this was on its way here
    await openProjects.started()
    core.chat.setOrchEnv(orchEnvOf)
    // Nobody is waiting on the Host any more, so the Jobs view goes back to meaning what it says.
    // Before `pushOrchState` below, which is what redraws it.
    setOrchHostGate(null)
    orchRollTap = new OrchRollTap(deps)
    // The exits of adopted sessions that ended while this boot was on its way here.
    const replayed = exitsBeforeTap.drainInto(orchRollTap)
    if (replayed > 0) orchLog(`replayed ${replayed} session exit(s) that arrived before orchestration started`)
    orchLog(`started — cli=${cliPath} skills=${skillsPath}`)
    // The other half of the queue read at the top of this function: the reports workers wrote down
    // while there was no server to take them.
    //
    // **Awaited, and before everything below it.** The dispatch loop's boot run and the recovery boot
    // sweep are both fired and forgotten, so the ordering only holds if this one is not: a Task these reports
    // complete must be complete before the reconciler decides whether its worker was lost, and its
    // dependents must be ready before the scheduler looks for something to dispatch. In the ordinary
    // case there is nothing in the queue and this costs one `readdir` that already happened.
    //
    // Each report goes back through `handleCommand` under the worker's own session id, so it takes
    // exactly the path a live one takes: the same ownership check, the same `applyWorkerDone`, the
    // same validation and review after it. Nothing here needs a separate copy of any of that, and a
    // copy would be the thing that drifts.
    //
    // **The standing guard is gone, and a one-time one takes its place.** It used to be guarded on
    // orchestration being on, because `bootOrch` runs for any of the toggles and `handleCommand`
    // answered every queued report with a 409 while orchestration was off — which this drain reads
    // as "the app refused it" and clears the file for, deleting a finished worker's report because
    // somebody happened to have the browser toggle on. With orchestration always on that refusal
    // cannot be produced, so the condition is no longer "is it off" but "is this the launch that
    // just paused this profile's parked work" (ruling F62, the block above).
    //
    // **Why the migrating launch skips it.** Applying a queued `worker_done` is recording work that
    // already happened, which is harmless in itself — but on a convergence Run it hands the Task to
    // the reviewer, and `startReview` spawns a session. That is spending, on a Run this launch has
    // just decided the person did not ask to continue. Skipping loses nothing: an untouched queue
    // file is read again at the next start, which is a start where they have seen the paused Runs.
    //
    // **What made the old guard necessary is still here, and it is the `ok:` line below.** Any
    // non-2xx reads as a refusal, and `applyPendingReports` deletes a refused report's file — its
    // contract is that a refusal is permanent ("that answer will be the same at every future
    // start"). A 409 that means "not now" rather than "no" would therefore destroy a finished
    // worker's only record. No such 409 is reachable for a queued report today, and this is the
    // third pass at saying so, so here it is exactly: a queued report is `send` and nothing else
    // (`isQueueableReport`), and every exit of the `send` case is `okBody`, `bad` (400), `denied`
    // (403) or `refused` — which is 404 when the report names a Dispatch, or behind it a Task, that
    // is not there (`unknown dispatch` / `unknown task` from applyWorkerDone or applyReviewResult),
    // and 400 for every other refusal. It never reaches `conflict`, and it never goes through
    // `commit`. **400, 403 and 404 are the whole set**, and all three are permanent: the same report
    // will be refused the same way at every future start, which is exactly what `applyPendingReports` deletes the file on the strength of. A new
    // `conflict(…)` reachable from `send` would have to be weighed against that before it is added.
    if (pendingReports.length > 0 && parkedByTheOldToggle)
      orchLog(
        `pending reports — ${pendingReports.length} left untouched: this launch paused work the old ` +
          `orchestration setting had parked, and applying a report can open a review on it. The next ` +
          `start takes them, or, in front of a Host that drives dispatch, that Host's next load or handover.`
      )
    else if (pendingReports.length > 0) {
      // **Not in front of a Host that drives** (§4.2): its handover drains the same queue (Task 11's
      // drainOnce), and two drains would apply one report twice. The files are left for it.
      if (!hostDrives()) {
        const drained = await applyPendingReports({
          queued: pendingReports,
          apply: async (r) => {
            const reply = await orchHandleCommand(deps, { sessionId: r.sessionId }, r.cmd, r.args)
            return {
              ok: reply.status >= 200 && reply.status < 300,
              detail: `${reply.status} ${JSON.stringify(reply.body)}`
            }
          },
          // The other half of `heldOnlyByReport` above: a Dispatch the restart cleanup left open only
          // because this report spoke for it, and the report has just turned out to be undeliverable.
          // Closing it here is putting the boot where it would have been had the report never been
          // queued — and it has to be *here*, because the recovery sweep that can then take the Task
          // runs a few lines below and `candidates` skips a Task with any open Dispatch.
          //
          // **The set is the boot's, not a fresh read.** It was computed against the state the
          // cleanup produced, so it holds the cleanup's own three reasons; asking again now would
          // catch Dispatches that earlier reports in this very drain opened.
          writeOff: async (r) => {
            const dispatchId = String(r.args.dispatchId)
            if (!heldOnlyByReport.has(dispatchId)) return
            const res = writeOffDispatch(
              deps.getState(),
              { dispatchId, lang: core.lang },
              new Date().toISOString()
            )
            if (!res.closed) return
            await deps.setState(res.state)
            orchLog(
              `pending reports — dispatch=${dispatchId} is written off: it was left open only for a report that could not be applied, and recovery can take its Task at this start` +
                (res.interrupted === 'validation' ? '. Its Task was validating and is now gated' : '') +
                (res.interrupted === 'review' ? '. Its Task was reviewing and is now gated' : '') +
                (res.stuck ? '. Its Task could not be interrupted and was left as it was' : '')
            )
          },
          log: orchLog
        })
        orchLog(
          `pending reports — ${drained.applied} applied, ${drained.rejected} refused, ${drained.kept} left for the next start, ${drained.gaveUp} given up on`
        )
      } else
        orchLog(
          `pending reports — ${pendingReports.length} left for the Host: it drives dispatch and drains them itself`
        )
    }
    // One push for the state that was just loaded off disk. Startup races the renderer's first
    // orch.list (both happen at app start) and the settings toggle boots this long after it, and in
    // both cases the renderer has already been answered with an empty snapshot — with no push it
    // would keep showing nothing until some agent happened to change state.
    pushOrchState(store.get())
    // 재시작 뒤 ready 인 Task 가 남아 있을 수 있다. 아무도 돌지 않으면 사용자가 앱을 켠 채로
    // 아무 일도 일어나지 않고, 그 이유는 화면 어디에도 없다.
    // **orch 대입 뒤에 있어야 한다** — 앞에 두면 orch 가 아직 null 이라 아무 일도 하지 않는다.
    // 앞에 dispatch 를 알리는 Host 가 있으면 돌리지 않는다 — 그 Host 가 제 load 와 넘겨받기에서 돈다.
    if (!hostDrives()) void loop.run().catch((e) => orchLog(`scheduler failed at startup: ${String(e)}`))
    else orchLog('scheduler — the Host drives dispatch, so this app does not run its loop at startup')
    // Job Continuity P1: decide what to do about every worker the restart lost. It reads the state,
    // the journal and the worktrees, and acts; a failure inside is logged per attempt and never
    // stops the boot.
    //
    // **Must be after `orch = {...}` above, for the same reason the loop's boot run is** — deps.startWorker
    // reaches spawnSession, which reads orchEnvOf(), which answers undefined while `orch` is still
    // null. A worker recovered in that window would come up with no astera CLI and no
    // ASTERA_SESSION: stranded with a spec file telling it to run commands it does not have — the
    // exact failure this feature exists to prevent.
    if (recovery && recoveryOwner.appRecovers())
      void recovery.reconcileAll().catch((e) => orchLog(`recovery: boot sweep failed: ${String(e)}`))
    else if (recovery) orchLog('recovery — the Host recovers lost workers, so this app runs no boot sweep')
    // 완료 수렴 Run 이 재시작으로 멈춘 validating·reviewing Task. 시작은 deps 가 다 갖춰지고 orch 가
    // 선 뒤인 여기다 — startValidation 은 큐에, startReview 는 세션 spawn 에 닿는다.
    //
    // **목록은 Host 의 `boot` 가 아니라 거울에서 온다(Task 7b).** `boot` 는 Host 수명마다 한 번만
    // 나가고(설계대로다: `before` 와 카운터는 그 한 번의 load 를 말한다), Host 는 앱보다 오래 산다 —
    // 그래서 살아남은 Host 에 다시 붙는 앱은 언제나 `boot: null` 을 받는다. 그 목록에만 기대면, 앱이
    // 죽어 validating 으로 남은 Task 는 다시 검증되는 일이 영원히 없다: 검증은 앱 안의 큐이고,
    // recovery 의 화해기는 잃어버린 Dispatch 만 본다. 이 계획 전에는 앱이 뜰 때마다 store.load 가
    // 그 Task 들을 다시 찾아 주었다. 이제는 sweep 이 그 자리를 대신하고, 붙을 때마다 돈다.
    //
    // 판정식은 load 와 같은 함수 하나다(core/orchestration/store.ts 의 interruptedResumes) — Run
    // 게이트(일시 중지·예약 템플릿·pendingStart)와 열린 Dispatch 를 그쪽이 거른다.
    if (!hostDrives()) resumeSweep.run('this app started')
    else orchLog('resume sweep — the Host drives dispatch and runs its own at its load and handover')
    // 예약 템플릿의 발화. **첫 바퀴는 무장만 한다**(firesDue) — 앱을 켤 때마다 한 회차가 도는
    // 것을 막는 장치가 그것이고, 그래서 여기서 즉시 한 번 부르지 않는다.
    /** 코디네이터 세션이 사라졌을 때 그 Run 의 관리자 칸을 비운다. **다시 띄우지는 않는다.**
     *
     *  사람이 탭을 닫은 것인지 크래시인지 구별할 방법이 없고(`SessionManager.kill` 은 표시를 남기지
     *  않는다), 닫은 쪽이라면 곧바로 다시 여는 것은 그 결정을 무시하는 일이다. 대신 사이드바의
     *  Run 줄에 다시 띄우는 버튼이 나온다(JobRow.coordinatorMissing) — 언제 되돌릴지는 사람이
     *  정한다. 그동안 워커의 질문은 앱의 그물이 풀어 준다(inbox.ts).
     *
     *  **앱 재시작은 이 경로가 아니다.** 그때는 세션이 프로세스와 함께 사라지고 exit 이 오지 않는다.
     *  같은 버튼이 그 경우도 받는다 — 자동 복구를 하지 않기로 한 결정과 같은 방향이다(SPEC §12.2). */
    releaseCoordinator = async (sessionId: string, exitCode: number): Promise<void> => {
      // **An exit that only says the app lost sight of the session does not empty the slot.** The
      // socket to the Host dropped; the coordinator is still running in the Host and the reconnect
      // takes it back under the same id. Emptying the slot here would put "restart the coordinator" on
      // that Run's line in the Jobs list, and one human click on it is a second coordinator in a
      // worktree the first is still working in — the failure this branch exists to prevent, arriving by
      // hand rather than automatically.
      //
      // **Nothing re-attaches the slot afterwards, and nothing can.** `detachCoordinator` deletes
      // `Run.coordinatorSessionId`, which is the only thing that records *which* Run this session
      // manages, so once it is gone an adoption has nothing to match the session against. Refusing to
      // empty it is what keeps the slot correct, not a second write on the way back — the same one
      // condition `handleExit` uses for the Dispatch.
      //
      // The cost, if the coordinator really did die with its Host: the slot stays attached to a session
      // that is gone and the restart button never appears. That is already what a plain app restart
      // leaves behind, since the slot is persisted and nothing at boot clears it.
      //
      // The rule — this lost-sight refusal, then the Run whose slot names the session — is
      // `coordinatorReleaseOf` (releaseDefer.ts), so its tests read the rule this runs.
      if (!orch) return
      const released = coordinatorReleaseOf(orch.deps.getState(), sessionId, exitCode)
      if (!released) return
      await orch.deps.setState(released.state)
      orchLog(`coordinator gone run=${released.run.id} session=${sessionId} — restart it from the Jobs list`)
    }

    orchFireTimer = setInterval(() => {
      // 서버가 서 있지 않으면 발화하지 않고 **무장을 버린다** — 그 이유는 forgetArming 에 있다
      // (core/orchestration/exec/dispatchLoop.ts). 앞에 모는 Host 가 있으면 발화도 깨우기도 그 Host 가
      // 하고, 앱은 **무장만 한다** — 사이드바의 다음 발화 시각이 그 무장에서 온다(N3, appTimerTick).
      appTimerTick(loop, { serving: orch !== null, hostDrives: hostDrives(), log: orchLog })
    }, ORCH_FIRE_TICK_MS)
    // Installing the discovery stub(s) — without one there is no path by which an agent finds the
    // matching feature. **Done for every claude and codex account**: the path is the same
    // (<configDir>/skills/<name>/SKILL.md), and there is evidence that codex also treats the skills
    // directory as a home resource (see the comments in stub.ts). AGENTS.md is left alone — it is a
    // user file.
    // Called after orch is assigned — a position where a failed install cannot affect server startup.
    // **Which stub(s) install is conditional, per toggle, and is not just done here** — see
    // installStubsForCurrentToggles's own comment for why the settings handlers call it too.
    // **A remaining limit**: an account added while everything relevant is already on does not get
    // the stub until the next app start or a toggle flip — hooking accounts.onChanged would write to
    // user files on every account edit, and that trade-off is out of scope here. `astera skills
    // install` (src/cli/skills.ts) is the way to fill that gap without a restart.
    installStubsForCurrentToggles()
    orchWiring?.onStarted({
      stop: () => {
        // The external reviewers' agents die with the app and record nothing: their Dispatches stay open for the Host.
        startReview.disposeExternal()
        // An external agent's work the same: its Dispatch stays open for the Host's orphan close, which puts it to a person
        externalWorks.dispose()
        // The journal's handle goes with the server it was opened for; reopened by the next boot.
        closeContinuity()
        // 미뤄 둔 exit 를 버린다. 남겨 두면 서버가 내려간 뒤에 setState 가 돌 수 있다.
        orchRollTap?.dispose()
        orchRollTap = null
        // 같은 이유로 창 안에 남은 코디네이터 칸 해제도 버린다(S6 R14, releaseDefer.ts).
        coordinatorReleases.cancelAll()
        if (orchFireTimer) {
          clearInterval(orchFireTimer)
          orchFireTimer = null
        }
        // Nothing to tear down beyond this: there is no socket of this app's own to close and no
        // token file to remove any more. The shuttle stays where it is — it holds no secret, and it
        // is rewritten at every boot.
      },
      onRolled: (oldSessionId, newInfo) => {
        // 롤링의 send 탭은 동기다 — 기다릴 자리가 없어 던져 놓고 간다. onRolled 는 스스로 예외를
        // 삼키므로(rollTap.ts) 여기서 catch 를 더하지 않는다.
        //
        // 재키잉된 Dispatch 가 나오면 orchTails 의 소유권도 새 세션으로 옮긴다 — 옮기지 않으면
        // worker-read --dispatch 가 롤 이전 시점에서 얼어붙은 꼬리를 계속 돌려주고, 코디네이터는
        // 그것을 보고 "워커가 멈췄다"고 잘못 판단할 수 있다(꼬리가 코디네이터의 유일한 창이다).
        void orchRollTap?.onRolled(oldSessionId, newInfo).then((dispatch) => {
          if (!dispatch) return
          orchTails.start(
            { dispatchId: dispatch.id, sessionId: newInfo.id, previousSessionId: oldSessionId },
            (id) => {
              const d = store.get().dispatches.find((x) => x.id === id)
              return d === undefined || d.endedAt !== undefined || d.outcome !== undefined
            },
            (id) => store.get().dispatches.find((x) => x.id === id)?.endedAt !== undefined
          )
        })
      },
      // 이벤트를 통째로 넘긴다 — 어떤 게시가 정지 에피소드의 시작인지 가르는 데 state 만으로는
      // 부족하고(reattach 를 봐야 한다), 리셋 시각도 이 이벤트에만 있다. 판단과 세션별 기억은
      // OrchRollTap 이 갖는다(rollTap.ts 의 onRollState).
      onRollState: (e) => orchRollTap?.onRollState(e),
      // Read by the rolling wiring. `undefined` only when **all three** of orchestration, work-unit
      // tracking and the agent browser are off (see orchEnvOf's own doc) — then the rolled session
      // comes up without a CLI as before, and there is no way for a worker to exist in that state
      // anyway.
      orchEnv: () => orchEnvOf(),
      // 두 롤링 코디네이터의 resumeText dep 구현.
      //
      // **모양이 둘이고, 고르는 자리가 여기다.** 기준은 `SPEC §11.5` — 그 재개 경로가 `--resume` 을
      // 부르는가. 부르면 프로세스가 새것이라 전체 인계가 값을 내고(buildResumePacket/
      // buildTabResumeText 의 'handover'), 부르지 않으면 같은 프로세스가 계속 도는 것이므로
      // 떨어뜨린 것이 없어 인계할 것도 없다: 기다리는 동안 무엇이 바뀌었는지 한 줄만 덧붙인다
      // (buildResumeNote/buildTabResumeText 의 'update'). 어느 경로인지 아는 쪽은 코디네이터뿐이라
      // form 을 그쪽이 넘기고, 이 배선은 그 값으로 함수만 고른다 — 어느 함수도 form 을 해석하지
      // 않는다.
      //
      // **Job 워커용 함수가 null 이면, `tabFallback` 이 참일 때만 탭 세션용으로 저하한다(Task 2,
      // fix wave 최종 F3).** Dispatch 를 못 찾으면(= 일반 탭 세션) buildResumeNote/buildResumePacket
      // 은 무조건 null 이고, tabResumeTextFor 가 그 자리를 대신 채운다. **§11.5 가 가르는 것은
      // "어느 모양인가"이지 "데이터를 줄 것인가"가 아니다** — 'update' 자리에 주는 것은 그 절이
      // 금지한 전체 인계가 아니라, 그 절이 이미 허용한 한 줄이다. Job 워커의 함수가 다른 이유(spec
      // 쓰기 실패 등)로 null 을 돌린 경우도 `tabFallback` 이 참이면 같은 이유로 이쪽으로 내려간다 —
      // 구조화된 Job 인계를 못 만들었다고 git+대화 기반의 일반 브리핑까지 포기할 이유는 없다.
      // `tabFallback` 이 거짓이면(claudeCoordinator.ts/codexCoordinator.ts 의 ordinary-path 'handover' 호출,
      // F3) 탭 세션에 대해서는 Job 과 마찬가지로 그냥 `null` 이다 — 부르는 쪽이 `chain.prompt` 로
      // 저하한다.
      resumeText: (sessionId, form, tabFallback) =>
        (form === 'update'
          ? buildResumeNote(sessionId, deps.getState(), { log: orchLog })
          : buildResumePacket(sessionId, deps.getState(), { log: orchLog })
        ).then((text) => text ?? (tabFallback ? tabResumeTextFor(sessionId, form) : null)),
      onNativeSession: (sessionId, nativeSessionId) => {
        // Bound through setState so the event derives (AGENT_NATIVE_SESSION_BOUND / _CHANGED) and the
        // checkpoint policy sees it. A session that is not a worker's has no open Dispatch: nothing.
        const st = store.get()
        const open = st.dispatches.find((d) => d.sessionId === sessionId && !d.endedAt)
        if (!open) return
        // The callers (the rolling coordinators' statusLine reader and rollout attach) are synchronous,
        // so the write is fired and forgotten — with the .catch every other fire-and-forget here has,
        // because an unhandled rejection in main is fatal and a failed save must not cost the app.
        const r = bindNativeSession(st, { dispatchId: open.id, nativeSessionId })
        if (r.ok && r.state !== st)
          void deps.setState(r.state).catch((e) => orchLog(`native session bind failed session=${sessionId}: ${String(e)}`))
      }
    })
  }
  // **Unconditional.** Orchestration is not a toggle any more, so there is no combination of
  // settings under which the server stays down: Jobs is always in the rail, `astera` always has a
  // Host to reach, and every session it starts is given the CLI. The toggles that used to be the
  // other four reasons to come here now only decide which commands are answered.
  if (orchWiring) void startOrch().catch((err) => orchLog(`startup failed: ${String(err)}`))
  ipcMain.on('sessions.write', (_e, id, data) => {
    if (typeof data === 'string' && !isOnlyTerminalReports(data)) personInputAt.set(id, Date.now())
    // The tab's own input, marked: only it takes the pty's size back from a controller (the app's other writes do not).
    core.sessions.write(id, data, typeof data === 'string' && !isOnlyTerminalReports(data) ? { typed: true } : undefined)
  })
  ipcMain.on('sessions.resize', (_e, id, cols, rows) => core.sessions.resize(id, cols, rows))
  ipcMain.on('sessions.ack', (_e, id, bytes) => core.sessions.ack(id, bytes))
  ipcMain.handle('sessions.kill', (_e, id) => {
    codexRollout?.unregister(id) // also unregister on the tab-close path, which arrives before the exit event
    chatTranscripts.delete(id) // same reason — the exit event that would otherwise drop it may not beat this
    // Closing a chat session's tab ends its line process, the same gesture on the same button — which
    // manager holds the id is not something the renderer knows or should have to ask.
    if (core.chat.has(id)) return core.chat.kill(id)
    return core.sessions.kill(id)
  })
  // Both managers' sessions, in one list: the renderer draws one row per SessionInfo and reads `kind`
  // to decide which pane goes in it (core/sessions/kind.ts), so a second call would only give it two
  // lists to merge itself.
  // The layout restore (spec W3) asks with `{ afterTakeBack: true }`: at a restart a session the Host still runs is in
  // the list only once the startup take back has settled (hostSessionsTakenBack's own note), and a session missing from
  // it would lose the place the window had kept for it. Bounded, so a Host that never answers does not hold the
  // restore; anything later still arrives as session:created.
  ipcMain.handle('sessions.list', async (_e, opts?: unknown) => {
    if (afterTakeBack(opts))
      await Promise.race([hostSessionsTakenBack, new Promise((r) => setTimeout(r, SESSIONS_TAKEN_BACK_WAIT_MS))])
    return allSessions()
  })
  // Renaming a tab. The renderer holds the sessions list it draws from, so it applies the returned
  // title itself — no broadcast, because the rename starts there and this app has one window.
  //
  // **This is the list of everything that must hear about a rename.** `SessionManager.spawn` returns
  // `{ ...info }`, so every component that was handed a SessionInfo holds a snapshot taken when the
  // session started; renaming the session alone reaches none of them. The desktop notifier is absent
  // on purpose — it looks the session up fresh on every notification, so it needs no telling. Anything
  // added later that keeps a SessionInfo belongs here too.
  ipcMain.handle('sessions.rename', (_e, id: string, title: string) => {
    if (typeof id !== 'string' || typeof title !== 'string')
      throw new Error(`INVALID_RENAME: ${String(id)}`)
    // A chat session carries none of the three things the list below tells: it has no Slack thread, and
    // neither rolling coordinator knows it. So its rename is the manager's write and nothing more.
    needs.changed()
    if (core.chat.has(id)) return core.chat.rename(id, title)
    const next = core.sessions.rename(id, title)
    if (next === null) return null
    slack?.notifier.rename(id, next) // the prefix on every later message in the thread
    rolling?.rename(id, next) // so a roll respawns under the new name
    codexRolling?.rename(id, next)
    return next
  })
  // The resume modal reads the stored rolling and schedule settings to seed its checkboxes.
  // This is read-only — nothing is restored here. What gets enabled is settled by the modal and passed
  // down as spawn opts.
  // The key is the per-provider CLI session id (claude=claudeSessionId, codex=rollout sessionId) — both
  // coordinators store under that id in the same rolling.json.
  ipcMain.handle('sessions.resumeDefaults', async (_e, sessionId: string) => ({
    // S6 R9: a chain the Host owns keeps its config in the Host's own file; this app's file first.
    roll:
      core.rollConfig.get(sessionId) ??
      (await readRollConfigKey(hostRollConfigPath(app.getPath('userData')), sessionId)),
    schedule: core.schedulerConfig.get(sessionId),
    // The agent profile it ran as, while that profile is still there (null otherwise: it resumes without one)
    agentProfileId: await core.profileConversations.profileOf(sessionId)
  }))

  // An Antigravity or OpenCode session's schedule, keyed by the session's own id. False for a config that is not valid or an
  // id that is not that kind's (`agt_` for a terminal, `acp_` for a chat). The entry starts from the state main last heard of
  // the agent (registerAgentSchedule); with none known the scheduler holds it busy until the Host says free.
  ipcMain.handle('scheduler.registerAgent', (_e, id: unknown, schedule: unknown, kind: unknown): boolean =>
    scheduler
      ? registerAgentSchedule({ scheduler, lastState: (sid, k) => (k === 'terminal' ? agentTerminalStates.stateOf(sid) : (acpScheduleFeed?.stateOf(sid) ?? null)) }, id, schedule, kind)
      : false
  )
  // Turning a schedule off — the banner button
  ipcMain.handle('scheduler.disable', (_e, sessionId: string) => scheduler?.disable(sessionId))
  // The banner's snapshot, read once per session as the renderer adopts it: session:schedState is
  // pushed on changes only, so a renderer that mounted after the schedule was registered (a reload)
  // has heard nothing about it.
  ipcMain.handle('scheduler.state', (_e, sessionId: string) => scheduler?.stateOf(sessionId) ?? null)
  // The roll banner's snapshot, read once per session as the renderer adopts it — the mirror of
  // scheduler.state. A session is in at most one coordinator; ask claude first, codex second.
  // A session the Host rolls is in neither (S6 §3.4): the last state it pushed, and failing that — a
  // renderer that mounted before this app heard any push — the Host is asked, for a session this app
  // knows is the Host's. Any failure is null.
  // `fresh`: what the Host pushed is not enough, as it may have moved on while this app was not connected (needs.ts
  // `takenBack`). Rejects where the Host could not say.
  const rollStateNow = async (sessionId: string, fresh = false): Promise<RollStateEvent | null> => {
    const known = rolling?.stateOf(sessionId) ?? codexRolling?.stateOf(sessionId) ?? (fresh ? null : hostRollView.stateOf(sessionId))
    if (known) return known
    // Only a session the Host owns by this app's knowledge (fix round 1, 4): a plain app session is
    // answered here, with no round trip to a Host that may not be answering. An agent terminal is always the Host's, and
    // its limit wait (release step 9) may be one an earlier Host left, which this app never heard told.
    if (!hostOwned.has(sessionId) && !hostRollView.knows(sessionId) && !isAgentTerminalId(sessionId)) return null
    if (!hostSpeaksRolling(hostClient?.status() ?? { connected: false, features: [] })) return null
    const r = await orchCall({ cmd: 'roll-state', args: { sessionId }, sessionId: '' })
    if (r.status !== 200) throw new Error(`the Host answered roll-state with ${r.status}`)
    return (r.body as { state?: RollStateEvent | null } | null)?.state ?? null
  }
  ipcMain.handle('rolling.state', (_e, sessionId: string) => rollStateNow(sessionId).catch(() => null))

  // history
  ipcMain.handle('history.page', (_e, req?: HistoryPageRequest) => core.history.page(req))
  // 히스토리 목록에서 **사라진 워크트리의 스크래치를 감춘다.** 예약 작업이 회차마다 워커 수만큼
  // 워크트리를 만들고 병합 뒤 그것을 지우므로, 그냥 두면 히스토리가 존재하지 않는 폴더로 채워진다.
  //
  // **hiddenPaths 에 합쳐 보낸다** — 새 필터를 만들지 않는다. projectsPage 의 그 필터는 페이지네이션
  // *앞*에서 걸러 total 까지 맞춰 주고(그쪽 주석: 렌더러에서 걸면 total 이 감춘 줄을 세어 무한
  // 스크롤이 끝나지 않는다), 이미 테스트가 붙어 있다.
  //
  // **사용자의 수동 숨김 목록은 건드리지 않는다.** 그 목록은 렌더러가 갖고 설정 화면이 보여 주는
  // 것이라, 여기서 스물여덟 줄을 밀어 넣으면 사람이 지우지도 않은 항목이 그 화면에 쌓인다.
  //
  // 판정은 core 의 goneWorktreeProjects 가 한다(루트 밑인가 + 없는가). 후보 목록은
  // knownProjectPaths 가 projectsPage 와 **같은 캐시**에서 주므로 디렉터리를 다시 훑지 않는다.
  ipcMain.handle('history.projectsPage', async (_e, req?: HistoryProjectsPageRequest) => {
    // 폴더 확인은 비동기다(worktreePresence, core/worktrees/presence.ts). 동기 existsSync 는 끊긴
    // 네트워크 공유 위의 루트에서 히스토리를 여는 것만으로 메인 스레드를 세웠다. 확인하지 못한
    // 폴더는 감추지 않는다.
    const gone = await goneWorktreeProjects(
      await core.history.knownProjectPaths(),
      core.worktrees.getRoot(),
      (p) => worktreePresence.refresh(p)
    )
    return core.history.projectsPage(
      gone.length === 0 ? req : { ...req, hiddenPaths: [...(req?.hiddenPaths ?? []), ...gone] }
    )
  })
  ipcMain.handle('history.preview', (_e, entryId) => core.history.preview(entryId))
  // Release step 7, Task 5: the continue memo of a history row for a new session of another agent in `cwd` (History's
  // 세션 이어하기): its one-line pointer (a terminal agent's firstPrompt) and its text (a chat's first prompt). The path
  // stays here; the pointer names it
  ipcMain.handle('history.continueBrief', async (_e, entryId: unknown, cwd: unknown) => {
    if (typeof entryId !== 'string' || typeof cwd !== 'string' || cwd === '') throw new Error('history.continueBrief takes a history entry id and a folder')
    const r = await continueBriefFor(entryId, cwd)
    return 'error' in r ? { error: r.error } : { pointer: r.pointer, text: r.text }
  })
  ipcMain.handle('history.refresh', () => core.history.refresh())
  // 숨긴 프로젝트의 **기록을 지운다** — 설정 화면의 정리. 지우는 것은 세션 트랜스크립트뿐이고
  // 사용자의 프로젝트 폴더에는 어떤 경로로도 닿지 않는다.
  //
  // **휴지통으로 보낸다.** 영구 삭제와 비용이 같은데, 잘못 눌렀을 때 되돌릴 수 있는 것은 이쪽뿐이다.
  //
  // 순서와 규칙은 historyDeletion.ts 가 갖는다(그쪽이 fs·shell 을 주입받는 이유는 그 파일의 주석에
  // 있다). 여기는 그 주입만 한다 — 무엇을 지워도 되는지 고르는 판정은 core 의 deletion.ts 다.
  //
  // isPathInUse 는 아래 worktrees 절에서 선언되지만, 이 콜백이 도는 것은 앱이 뜬 뒤라 초기화가 끝나 있다.
  ipcMain.handle('history.deleteProjects', async (_e, projectPaths: string[]) => {
    const result = await deleteProjectHistory(projectPaths ?? [], {
      inUse: await inUseCheck(),
      targetsOf: (p) => core.history.deletionTargets(p),
      trash: (p) => shell.trashItem(p),
      isEmptyDir: async (p) => (await fs.readdir(p)).length === 0,
      hasAgentHistory: (p) => core.history.hasAgentHistory(p)
    })
    // 목록이 지운 기록을 계속 들고 있지 않게. 아무것도 못 지웠으면 훑을 이유도 없다. AGENT_HISTORY 로 남은
    // 폴더도 그 Claude·Codex 파일은 이미 치워졌다
    if (result.deleted.length > 0 || result.skipped.some((s) => s.reason === 'AGENT_HISTORY')) await core.history.refresh()
    return result
  })

  // projects
  ipcMain.handle('projects.getDefaultAccount', (_e, p) => core.projects.getDefaultAccount(p))
  ipcMain.handle('projects.setDefaultAccount', (_e, p, id) => core.projects.setDefaultAccount(p, id))
  ipcMain.handle('projects.getDefaultAgent', (_e, p) => core.projects.getDefaultAgent(p))
  ipcMain.handle('projects.setDefaultAgent', (_e, p, v) => core.projects.setDefaultAgent(p, v))
  ipcMain.handle('projects.getDefaultModelProfile', (_e, p) => core.projects.getDefaultModelProfile(p))
  ipcMain.handle('projects.setDefaultModelProfile', (_e, p, v) => core.projects.setDefaultModelProfile(p, v))

  // The in-use verdict before a delete — settled from the sessions and run processes the app owns.
  // Used for worktrees and, in the history tab, for the project whose transcripts are being removed.
  // The reason travels as a tag plus values rather than a sentence — the renderer translates it into
  // the current language.
  // The Host's agent sessions are asked for first: only it holds them, and a Host that did not answer makes the verdict
  // UNKNOWN (kept), not "free". Agent terminals are mirrored in main.
  // The reap in main (sync) has no way to ask the Host; it sees what main holds. The Host's own reap sees its sessions.
  const isPathInUse = (p: string): string | null =>
    pathInUseVerdict(p, { sessions: allSessions(), runs: core.run.listActive(), agentTerminals: agentTerminalUsers(), acpSessions: [] })
  const inUseCheck = async (): Promise<(p: string) => string | null> => {
    const acpSessions = await acpSessionsForInUse(() => hostAcpSessions('sessions-list', { acp: true }))
    return (p) =>
      pathInUseVerdict(p, {
        sessions: allSessions(),
        runs: core.run.listActive(),
        agentTerminals: agentTerminalUsers(),
        acpSessions
      })
  }
  ipcMain.handle('worktrees.list', () => listWithStatus(core.worktrees, (p) => worktreePresence.refresh(p)))
  // Creation the new-session dialog watches: with an opId, the stage and copy progress go to the
  // renderer (throttled to about 4 a second) and worktrees.cancelCreate can stop it. Without one it is
  // the plain call it always was. createOps.ts holds the bookkeeping so it is testable without electron.
  const worktreeCreates = createWorktreeOps({
    create: createWorktree,
    send: (ev) => send('worktree:createProgress', ev)
  })
  ipcMain.handle(
    'worktrees.create',
    (_e, opts: { repoPath: string; name?: string; baseRef?: string; opId?: string }) =>
      worktreeCreates.create(
        {
          repoPath: opts.repoPath,
          name: opts.name,
          baseRef: opts.baseRef,
          // A worktree a person makes under a folder name an old attempt is remembered by would be merged and deleted as its
          taken: orchMirror.loaded() ? rememberedFolders(orchMirror.getState()) : [],
          registry: core.worktrees
        },
        opts.opId
      )
  )
  ipcMain.handle('worktrees.cancelCreate', (_e, opId: unknown) =>
    typeof opId === 'string' ? worktreeCreates.cancel(opId) : false
  )
  // Base-branch candidates for the new-session worktree picker. detected rides along so the select can
  // preselect what the automatic path would have chosen — a separate IPC would mean a second round trip.
  // branches is null when git did not answer; the dialogs say "could not check" rather than show [].
  ipcMain.handle('worktrees.listBranches', async (_e, repoPath: string) => ({
    branches: await listBranches(repoPath),
    detected: await detectBaseRef(repoPath)
  }))
  ipcMain.handle('worktrees.remove', async (_e, id: string, opts?: { force?: boolean }) =>
    removeWorktree({ id, force: opts?.force === true, registry: core.worktrees, isPathInUse: await inUseCheck() })
  )
  // Short deadline, and `unknown` rather than "not a repo" when git does not answer in time (a UNC or
  // \\wsl$ folder): the dialog keeps Start open then and only holds back the worktree option.
  ipcMain.handle('worktrees.isGitRepo', (_e, dir: string) => probeRepoRoot(dir))
  ipcMain.handle('worktrees.getRoot', () => core.worktrees.getRoot())
  ipcMain.handle('worktrees.setRoot', (_e, root: string | null) => core.worktrees.setRoot(root))
  ipcMain.handle('worktrees.pushState', (_e, repoPath: string, bases: string[]) =>
    readPushState(repoPath, Array.isArray(bases) ? bases : [])
  )
  // Opening the dialog reads the branch, not the network: the commits and the dirty count are
  // both local git. Nothing here touches gh.
  ipcMain.handle(
    'pr.draftFor',
    async (_e, opts: { worktreePath: string; branch: string; base: string }) => {
      const commits = await readCommits(opts.worktreePath, opts.base)
      const { title, body } = fillFromCommits(opts.branch, commits)
      let dirtyCount = 0
      try {
        dirtyCount = (await isCleanWorktree(opts.worktreePath)).changedCount
      } catch {
        dirtyCount = 0 // a status failure must not stop the dialog opening
      }
      // Behind is read here rather than carried in from the row's push state, because the dialog's
      // base can be changed after it opens and the count has to follow it. null is "unknown" — an
      // unresolvable base — and the dialog must not draw that as 0.
      const rev = await git(['rev-list', '--count', `HEAD..${opts.base}`], {
        cwd: opts.worktreePath
      })
      const behindCount = rev.ok && /^\d+$/.test(rev.stdout) ? Number(rev.stdout) : null
      return { title, body, commitCount: commits.length, dirtyCount, behindCount }
    }
  )
  // Its push and `gh pr create` are the app's GitHub uses, kept by the Host with every other (credentials design §6)
  const createAppPr = createAppPullRequests({
    call: (m) => orchCall(m),
    originOf: async (cwd) => {
      const r = await git(['remote', 'get-url', 'origin'], { cwd })
      return r.ok && r.stdout !== '' ? r.stdout : null
    },
    log: (m) => orchLog(m)
  })
  ipcMain.handle('pr.create', (_e, req: Parameters<typeof createPullRequest>[0]) => createAppPr(req))

  // PR snapshots for the worktree panel (design doc §4). Created here because it needs `send`;
  // start() probes gh once and announces the result — it fetches nothing until subscribed.
  registerHiggsfieldIpc(ipcMain, app.getPath('userData'), os.homedir())
  const githubPrs = createGithubPrs({
    registry: core.worktrees,
    settings: core.appSettings,
    send
  })
  void githubPrs.start()
  onNewDocument.push(() => githubPrs.stop())
  ipcMain.handle('github.status', () => githubPrs.status())
  ipcMain.handle('github.recheck', () => githubPrs.recheck())
  ipcMain.handle('github.prs', () => githubPrs.prs())
  ipcMain.handle('github.refresh', (_e, opts?: { force?: boolean }) =>
    githubPrs.refresh(opts?.force === true ? { force: true } : undefined)
  )
  ipcMain.on('github.subscribe', () => githubPrs.subscribe())
  ipcMain.on('github.unsubscribe', () => githubPrs.unsubscribe())

  // Per-account usage for the account rows (design doc §4). Created here for the same reason
  // githubPrs is — it needs `send`. It fetches nothing until a panel subscribes.
  const accountUsage = createAccountUsage({
    accounts: core.accounts,
    fetcher: core.usageFetcher,
    codexFetcher: core.codexUsageFetcher,
    store: core.accountUsage,
    send
  })
  onNewDocument.push(() => accountUsage.stop())
  ipcMain.handle('usage.accounts', () => accountUsage.usage())
  ipcMain.on('usage.subscribe', () => accountUsage.subscribe())
  ipcMain.on('usage.unsubscribe', () => accountUsage.unsubscribe())

  ipcMain.handle('settings.getGithubPolling', () => core.appSettings.getGithubPolling())
  ipcMain.handle('settings.setGithubPolling', async (_e, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error(`INVALID_GITHUB_POLLING: ${String(enabled)}`)
    await core.appSettings.setGithubPolling(enabled)
  })

  // The renderer pushes the session on screen; main cannot work it out (§7). Narrowed on arrival, and
  // narrowed again inside setActiveSession.
  ipcMain.on('notify.activeSession', (_e, p: { sessionId?: unknown } | null) => {
    const id = typeof p?.sessionId === 'string' ? p.sessionId : null
    desktop?.setActiveSession(id)
  })
  // Phase 9b: a remote session began waiting, as the renderer read its Runtime's facts.
  ipcMain.on('notify.remoteWaiting', (_e, p: { key?: unknown; title?: unknown } | null) => {
    if (typeof p?.key !== 'string' || p.key === '') return
    desktop?.remoteInputNeeded(p.key, typeof p.title === 'string' ? p.title : null)
  })
  ipcMain.handle('settings.getDesktopNotify', () => core.appSettings.getDesktopNotify())
  ipcMain.handle('settings.setDesktopNotify', async (_e, next: unknown) => {
    if (next === null || typeof next !== 'object' || Array.isArray(next))
      throw new Error(`INVALID_DESKTOP_NOTIFY: ${String(next)}`)
    const o = next as Record<string, unknown>
    for (const k of ['inputNeeded', 'limitWaiting', 'accountSwitched'])
      if (typeof o[k] !== 'boolean') throw new Error(`INVALID_DESKTOP_NOTIFY: ${k}=${String(o[k])}`)
    await core.appSettings.setDesktopNotify(next as DesktopNotifySettings)
  })
  // How the person arranged the rail's plugins, their order and those left to its More menu
  // (core/settings/pluginRail.ts), read and written whole
  ipcMain.handle('settings.getPluginRail', () => core.appSettings.getPluginRail())
  ipcMain.handle('settings.setPluginRail', async (_e, next: unknown) => {
    if (next === null || typeof next !== 'object' || Array.isArray(next))
      throw new Error(`INVALID_PLUGIN_RAIL: ${String(next)}`)
    const o = next as Record<string, unknown>
    for (const k of ['order', 'hidden'])
      if (!Array.isArray(o[k])) throw new Error(`INVALID_PLUGIN_RAIL: ${k}=${String(o[k])}`)
    await core.appSettings.setPluginRail(next)
  })
  // The Phase 1 gate's switches (core/settings/workspaceFeatures.ts), read and written as one record
  ipcMain.handle('settings.getWorkspaceFeatures', () => core.appSettings.getWorkspaceFeatures())
  ipcMain.handle('settings.setWorkspaceFeatures', async (_e, next: unknown) => {
    if (next === null || typeof next !== 'object' || Array.isArray(next))
      throw new Error(`INVALID_WORKSPACE_FEATURES: ${String(next)}`)
    const o = next as Record<string, unknown>
    for (const k of ['layoutMemory', 'problemsTab', 'contextBridge', 'testsTab', 'languageServers'])
      if (typeof o[k] !== 'boolean') throw new Error(`INVALID_WORKSPACE_FEATURES: ${k}=${String(o[k])}`)
    await core.appSettings.setWorkspaceFeatures(next as WorkspaceFeatures)
  })

  // usage — an active session's context, 5-hour and weekly %. The two CLIs keep those figures in
  // different places, so the source is picked per session: claude writes them into the statusLine
  // capture file every turn, codex records them in its rollout jsonl, which CodexRolloutWatcher tails.
  // Both answer as SessionUsage, so the renderer asks one question for every session.
  // A provider that cannot be decided (session or account gone) answers null, same as having no data.
  ipcMain.handle('usage.session', (_e, sessionId: string) => {
    const provider = providerOfSession(sessionId, allSessions(), (id) => core.accounts.get(id))
    if (provider === 'codex') return codexRollout?.usage(sessionId) ?? null
    if (provider !== 'claude') return null
    // A claude chat session has no statusLine to read, so it assembles the same three figures from what
    // it does have. Codex needs no equivalent: its chat sessions are registered with the rollout watcher
    // at `ready`, which is what already answers for them above.
    if (core.chat.state(sessionId)?.provider === 'claude') {
      const held = chatUsage.get(sessionId)
      const accountId = core.chat.info(sessionId)?.accountId
      let account: { session: RateLimitWindow | null; weekly: RateLimitWindow | null } | null = null
      if (accountId !== undefined) {
        // get() throws for an id it does not know, and an account removed under a live session is
        // exactly that case. A missing figure costs a blank chip; it must not cost the other two.
        try {
          account = core.accountUsage.get(core.accounts.get(accountId).configDir)
        } catch {
          account = null
        }
      }
      return chatSessionUsage({
        context: held?.context ?? null,
        model: core.chat.state(sessionId)?.model.model ?? null,
        limits: held?.limits ?? null,
        account
      })
    }
    return core.usageSession(sessionId)
  })

  // File explorer: only paths under a known root are accessible, which keeps arbitrary paths from being
  // exposed. The roots: a registered session's cwd, an agent terminal's, a registered worktree, a folder
  // the person opened in the explorer (main's list, which only main's folder dialog adds to), a project
  // visible in history, and an agent session the Host holds.
  // An exited session's cwd is allowed too (file tabs stay browsable after the session ends).
  // A project visible in history is allowed even with no session, for entering from history. The check
  // order is session cwd first (synchronous and cheap), and only on failure the history lookup (cheap,
  // since it is projectsCache).
  // The history lookup is projectsCache-based, but right after a watcher invalidation it may be rebuilt
  // (acceptable, as this is a user-paced call).
  const FILE_READ_MAX = 1024 * 1024 // 1MB
  // Promise<string> — returns the matched allowed root. This changed because files.remove needs that
  // root as the projectPath of the Local History snapshot. The throwing conditions and messages are
  // unchanged, so the 21 existing call sites behave identically while ignoring the return value.
  const assertAllowedPath = async (p: string): Promise<string> => {
    // An agent terminal session whose pty main holds (S5b) is a session too, shown in a tab as a Claude terminal is: its
    // folder is allowed while main holds it, so its tab's stop and resume, and a file its terminal links to, are not
    // refused there (final review, Important 1)
    const roots = [...allSessions().map((s) => s.cwd), ...core.terminal.agentCwds()]
    const sessionRoot = roots.find((r) => isPathWithin(r, p))
    if (sessionRoot) return sessionRoot
    const worktree = core.worktrees.list().find((w) => isPathWithin(w.path, p)) // a registered worktree
    if (worktree) return worktree.path
    // A folder the person opened in the explorer: allowed by the list itself, so taking it off the list takes this back
    const explorerRoot = explorerFolderRoot(core.explorerFolders.list(), p)
    if (explorerRoot) return explorerRoot
    const projects = await core.history.knownProjectPaths()
    const projectRoot = projects.find((r) => isPathWithin(r, p))
    if (projectRoot) return projectRoot
    // An agent session the Host holds, chat or terminal, live or ended: its folder is allowed as a session's is, so a
    // session started in a folder nothing above knows keeps its calls after the start and after a restart. Asked last,
    // since it is a call to the Host (hostAcpFolders, declared further down, on a short deadline)
    const acpRoot = await acpSessionRoot(p, () => hostAcpFolders('sessions-list', { acp: true }))
    if (acpRoot) return acpRoot
    throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
  }

  // Kubernetes manifests: classification, contexts and targets. The watcher batch below calls kubeService.invalidate.
  const kubeDeps = createRealKubeDeps(core.appSettings, core.kubeTargets)
  const kubeService = createKubeService(kubeDeps)
  const kubeCluster = createClusterReads({ run: kubeService.kubectl })
  const kubeWatches = createWatchRegistry({
    // Bin and env are read per spawn, as createRealKubeDeps does, so a settings change applies to the next watch.
    stream: (args, h) =>
      streamKubectl(args, {
        bin: kubectlBin(core.appSettings.getKubectlPath()),
        env: kubeEnv(core.appSettings.getKubeconfigFiles(), process.env, os.homedir()),
        ...h
      }),
    redact: redactKubectlStderr,
    emit: (m) => send('kube:watch', m),
    later: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(t) }
    }
  })
  const kubeLogs = createLogRegistry({
    stream: (args, h) =>
      streamKubectl(args, {
        bin: kubectlBin(core.appSettings.getKubectlPath()),
        env: kubeEnv(core.appSettings.getKubeconfigFiles(), process.env, os.homedir()),
        ...h
      }),
    redact: redactKubectlStderr,
    emit: (m) => send('kube:log', m),
    later: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(t) }
    }
  })
  const kubeShells = createShellRegistry({
    spawn: nodePtyFactory,
    bin: () => kubectlBin(core.appSettings.getKubectlPath()),
    env: () => kubeEnv(core.appSettings.getKubeconfigFiles(), process.env, os.homedir()),
    cwd: os.homedir(),
    redact: redactKubectlStderr,
    emit: (m) => send('kube:shell', m)
  })
  const forwardStream: Parameters<typeof createForwardRegistry>[0]['stream'] = (args, h) =>
    streamKubectl(args, {
      bin: kubectlBin(core.appSettings.getKubectlPath()),
      env: kubeEnv(core.appSettings.getKubeconfigFiles(), process.env, os.homedir()),
      ...h
    })
  const kubeForwards = createForwardRegistry({
    stream: forwardStream,
    redact: redactKubectlStderr,
    emit: (m) => send('kube:forward', m),
    probe: realPortProbe,
    watchPods: createForwardPodWatch({ get: (ref) => kubeCluster.get(ref), stream: forwardStream, now: Date.now }),
    poke: realPoke,
    now: Date.now
  })
  const kubeWrites = createLiveWrites({ run: kubeService.kubectl, counts: kubeCluster.counts, now: () => new Date() })
  registerKubeIpc(ipcMain, {
    service: kubeService,
    assertAllowedPath,
    settings: core.appSettings,
    run: kubeDeps.run,
    binPath: () => kubectlDisplayPath(core.appSettings.getKubectlPath(), process.env),
    cluster: kubeCluster,
    watches: kubeWatches,
    logs: kubeLogs,
    shells: kubeShells,
    forwards: kubeForwards,
    localPort: (p) => pickLocalPort(p, realPortProbe, realAnyFreePort),
    writes: kubeWrites,
    downloadsDir: () => app.getPath('downloads'),
    saveDialog: async (defaultPath) => {
      const r = await dialog.showSaveDialog(win, { defaultPath })
      return r.canceled || !r.filePath ? null : r.filePath
    },
    writeFile: (p, text) => fs.writeFile(p, text, 'utf8')
  })
  // Watch processes die with the document that asked for them and with the app.
  onNewDocument.push(() => kubeWatches.stopAll())
  app.once('will-quit', () => kubeWatches.stopAll())
  onNewDocument.push(() => kubeLogs.stopAll())
  app.once('will-quit', () => kubeLogs.stopAll())
  onNewDocument.push(() => kubeShells.stopAll())
  app.once('will-quit', () => kubeShells.stopAll())
  onNewDocument.push(() => kubeForwards.stopAll())
  app.once('will-quit', () => kubeForwards.stopAll())
  // A renderer that dies without a reload starts no new document: its kubectl processes would run on until quit.
  win.webContents.on('render-process-gone', () => {
    kubeWatches.stopAll()
    kubeLogs.stopAll()
    kubeShells.stopAll()
    kubeForwards.stopAll()
  })

  /** 터미널 전용 경로 검사. assertAllowedPath 가 거부하면 **홈 디렉터리 그 자체**만 추가로 허용한다
   *  — 그 아래 전부가 아니다.
   *
   *  왜 여기만 여는가: 프로젝트가 지정되지 않았을 때 셸을 하나 주는 것은 사용자가 이미 가진 권한이다
   *  (cmd 든 터미널 앱이든 직접 열 수 있다). 반면 assertAllowedPath 를 홈까지 넓히면 그 가드는
   *  '그 아래 전부'라서 같은 가드를 쓰는 files.list/files.read 가 홈 트리 전체로 열린다 —
   *  ~/.ssh, 브라우저 프로필, 이 앱 자신의 자격증명까지. 그것은 새 권한이므로 열지 않는다.
   *
   *  정확 일치인 이유도 같다: 홈 아래를 열면 위와 같은 결과가 된다. 홈에 띄운 셸에서 사용자가
   *  어디로 cd 하든 그것은 셸의 일이고, 이 앱의 파일 API 가 그 경로를 읽을 수 있게 되는 것과 다르다. */
  const assertTerminalPath = async (p: string): Promise<void> => {
    if (isSamePath(p, app.getPath('home'))) return
    await assertAllowedPath(p)
  }
  ipcMain.handle('files.list', async (_e, dirPath: string) => {
    await assertAllowedPath(dirPath)
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    return sortEntries(
      entries.map((d) => ({ name: d.name, path: path.join(dirPath, d.name), isDir: d.isDirectory() }))
    )
  })
  ipcMain.handle('files.read', async (_e, filePath: string) => {
    const root = await assertAllowedPath(filePath)
    // The check above is lexical and the read used to follow links, so a repository's
    // `notes.txt -> ~/.ssh/id_ed25519` showed the key in the editor (R0 audit 2026-12-20).
    // core/files/boundedRead.ts resolves the path for real against the matched root, as readDataUrl
    // below does for images, and reads only the regular file it checked.
    try {
      return await readWithinRoot(root, filePath, FILE_READ_MAX)
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(READ_OUTSIDE_ROOT))
        throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
      throw e
    }
  })
  const IMAGE_READ_MAX = 5 * 1024 * 1024 // 5MB
  ipcMain.handle('files.readDataUrl', async (_e, filePath: string) => {
    const root = await assertAllowedPath(filePath)
    const mime = imageMime(path.extname(filePath).slice(1))
    if (!mime) throw new Error(t(core.lang, 'files.error.unsupportedImageType'))
    // isPathWithin (inside assertAllowedPath) only resolves '..' lexically — it does not follow
    // symlinks, but fs.open below does. A hostile repo can ship an image-named symlink pointing at
    // ~/.ssh/id_rsa or /etc/passwd, so the real target is re-checked here — against the single root
    // that assertAllowedPath already matched lexically, not against every allowed root again. A
    // symlink that resolves inside that same root (e.g. a shared asset linked into a project) keeps
    // working; one that resolves into a *different* allowed root, or outside all of them, is refused
    // too. That is deliberately narrower than "allowed by any root": the lexical check above already
    // committed to one root for this path, and a resolved target landing in some other root is exactly
    // the kind of lexical/real disagreement this re-check exists to catch, so it fails closed rather
    // than asking isPathWithin a second time against the full list. The one real thing this costs is a
    // symlink that legitimately crosses two allowed roots — a git worktree, or a session cwd nested
    // below its own project root — where the read now has to go through whichever root actually owns
    // the file instead of whichever one happened to match lexically first.
    // The re-check compares two realpath'd values, not a realpath'd file against a lexical root: on
    // macOS /tmp, /var and /etc are themselves symlinks, and a relocated Windows user folder can be a
    // junction — comparing `real` against the lexical `root` would then reject every in-root image
    // under a session whose cwd sits below one of those, failing closed for a plain, non-hostile file.
    // Realpath-ing the matched root (rather than re-running assertAllowedPath, which would repeat the
    // same lexical-only comparison against the same un-resolved roots) is what actually fixes that.
    const real = await fs.realpath(filePath)
    const realRoot = await fs.realpath(root)
    if (!isPathWithin(realRoot, real)) throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
    // A single bounded read, not stat+readFile: stat.size is advisory (the file can grow between the
    // stat and the read) and reads 0 for FIFOs/character devices, so a symlink to a named pipe or
    // /dev/zero would sail past a size check and fs.readFile would then grow unbounded in the main
    // process. Reading at most IMAGE_READ_MAX + 1 bytes in one call makes the cap a hard bound no
    // matter what the path actually names — the same shape files.read uses for its truncation branch.
    const handle = await fs.open(real, 'r')
    let buf: Buffer
    try {
      const alloc = Buffer.alloc(IMAGE_READ_MAX + 1)
      const { bytesRead } = await handle.read(alloc, 0, IMAGE_READ_MAX + 1, 0)
      if (bytesRead > IMAGE_READ_MAX) throw new Error(t(core.lang, 'files.error.imageTooLarge'))
      buf = alloc.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
    return { dataUrl: `data:${mime};base64,${buf.toString('base64')}` }
  })
  ipcMain.handle('files.write', async (_e, filePath: string, content: string) => {
    const root = await assertAllowedPath(filePath)
    // The temporary file and the rename are the editor's only writes, and both used to trust the
    // lexical check above: a link a repository planted at the temporary name, or a linked directory
    // inside the root, put the write outside it (security review 2026-09-28). core/files/atomicWrite.ts
    // opens the temporary file exclusively under a name nobody can plant, and resolves the directory
    // for real against the root, the way readDataUrl does for reads.
    try {
      await writeWithinRoot(root, filePath, content)
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(OUTSIDE_ROOT))
        throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
      throw e
    }
  })

  // run.list: stored configs unioned with the auto-seeded ones, plus the project's runs for reattaching
  ipcMain.handle('run.list', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    // A server's Host may have written this file for a paired computer meanwhile (server runs design §5.4)
    await core.runConfig.refresh()
    const { configs, files, texts } = await loadRunConfigs({
      projectPath,
      stored: core.runConfig.get(projectPath),
      assertAllowedPath
    })
    const { isSpringBootProject, hasDockerfile } = await import('../core/run/config')
    const { buildRunContext } = await import('../core/run/build')
    return {
      configs,
      // Every run of this project, finished ones included, in seat order. Output is not shipped here —
      // three runs would be 600 KB on every list read — the panel asks per run through run.output.
      runs: core.run.listByProject(projectPath),
      // whether the configuration form offers the Spring profile field (optionalFieldsFor)
      isSpringBoot: isSpringBootProject(texts),
      // Whether RunTypePicker promotes 'python'/'pytest' into its "detected" group — there is no seed
      // config for them (no single entry point to key detection off of the way seedKeyOf does for the
      // other kinds), so this is threaded down separately instead.
      isPythonProject: hasPythonProject(files),
      // Same situation as isPythonProject: 'dockerfile' has no seed either, so its detection travels as
      // its own flag rather than through a seed:dockerfile:… entry or through context (buildCommand's
      // 'dockerfile' case never reads context, unlike compose's composeFile).
      hasDockerfile: hasDockerfile(files),
      // Same buildRunContext call as run.start below — the form's preview and the actual run must agree
      context: buildRunContext(files, process.platform)
    }
  })

  ipcMain.handle('run.listActive', async () => core.run.listActive())

  // The Jobs sidebar's read side — the snapshot, and the subscription it doubles as. orch.command
  // (below, past orch.runDetail) is the mutating counterpart: this is what makes false what this
  // comment used to claim ("the only orchestration channel the renderer has, and there is
  // deliberately no mutating counterpart"). That claim was never really about authorization either —
  // COORDINATOR_ONLY (the set gate-resolve and the rest belong to) only blocks *worker* sessions
  // (`isWorker && COORDINATOR_ONLY.has(cmd)` in server.ts), and UI_CALLER has never owned a Dispatch,
  // so isWorker is always false for it and every command is open to the app. What was missing before
  // orch.command existed was the IPC door itself, not permission through it.
  // The same assertAllowedPath as run.list: the path decides which Runs come back, so an arbitrary
  // one would let the renderer enumerate Runs created outside every registered project.
  // An empty snapshot before orchestration has started (toggle off, or startup still running or
  // failed) — there is no state to read yet, and bootOrch pushes once as soon as there is. **Why the
  // Host is not in it**: that is one fact about this app, not about this project, and a reply the
  // renderer only asks for with a project open cannot carry it (ruling F41). `orch.hostGate` answers
  // it instead, and is answered whether or not anything here has ever run.
  ipcMain.handle('orch.hostGate', () => orchHostGate)
  ipcMain.handle('orch.opened', (_e, projectPath: string) => openProjects.opened(projectPath))
  const orchLocalList = async (projectPath: string): Promise<OrchSnapshot> => {
    const request = ++orchRequest
    // The guard runs on the path as sent — it decides what the renderer is allowed to name, and the
    // mapping below must not be able to widen that. The mapped value never reaches the filesystem;
    // it only picks which Runs are folded.
    await assertAllowedPath(projectPath)
    // A worktree path resolves back to its repository. The renderer scopes this call by the active
    // tab's cwd, and focusing a worker dispatched with `--worktree new` makes that cwd the worktree
    // — a path outside the repo, which no Run was created with. Done here rather than in the
    // renderer because the registry is main's (core.worktrees), and applied to orchProject as well
    // so the push path folds for the same project this reply did.
    const project = repoPathOf(core.worktrees.list(), projectPath)
    // Registered here too: the window tells of it (`orch.opened`) in a call of its own, which may come after this one
    await openProjects.opened(projectPath)
    // The archived profiles as they are now, so a project opened after an archive made elsewhere shows it at once
    await archivedProfiles.refresh()
    const snapshot: OrchSnapshot = orch
      ? orchSnapshotOf(orch.deps.getState(), project)
      : { runs: [], projectFolderBusy: false }
    // Superseded while awaiting — by an unwatch, or by a later list for another project. The caller
    // still gets the project it asked for; what it does not get is the subscription, because
    // something more recent already decided what that should be.
    if (request !== orchRequest) return snapshot
    // Recorded as what the renderer now holds — the return value is exactly that, so the dedupe stays
    // correct across a project switch instead of comparing against the previous project's fold.
    orchPushes.watch(project, snapshot)
    return snapshot
  }
  // 스냅샷에 태우지 않고 따로 읽는 이유는 크기다 — Message.body 에는 검증 출력 꼬리가 실리므로
  // 프로젝트의 모든 Run 의 모든 이벤트를 매 쓰기마다 미는 것은 불가능하다. 모달이 열릴 때만 온다.
  const orchLocalRunDetail = async (projectPath: string, runId: string, opts?: { journalPages?: unknown }): Promise<RunDetail> => {
    // orch.list 와 같은 가드, 같은 이유 — 경로가 어느 Run 을 볼 수 있는지를 정한다
    await assertAllowedPath(projectPath)
    if (!orch) return { events: [], layers: [], deps: {}, cyclic: [] }
    const project = repoPathOf(core.worktrees.list(), projectPath)
    const state = orch.deps.getState()
    // **소유 판정을 복제하지 않는다.** 이 프로젝트의 Run 목록에 없는 id 는 읽지 않는다 — 규칙을
    // 다시 쓰면 orch.list 가 막는 Run 을 이 핸들러가 통과시키는 우회로가 된다.
    if (!idsOfProject(state, project, core.worktrees.list()).has(runId)) {
      orchLog(`orch.runDetail: run ${runId} does not belong to ${project}`)
      return { events: [], layers: [], deps: {}, cyclic: [] }
    }
    // 사이드바의 Job 줄은 계획의 id 를 보낸다 — 상세는 언제나 한 회차의 것이므로 가장 최근 회차로
    // 푼다(resolveRunId). 아직 돌지 않은 Job 이면 보여 줄 기록은 없지만 **그림은 있다**: 그 계획의
    // 정의 Task 다(layersOf 가 계획의 id 를 받는다). 빈 그림을 주면 "새 작업" 으로 짠 계획이 실행을
    // 누르기 전까지 빈 창으로 보인다.
    const detailRunId = resolveRunId(state, runId)
    if (detailRunId === undefined) return { events: [], ...layersOf(state, runId) }
    const known = new Set(core.sessions.list().map((s) => s.id))
    const { layers, deps, cyclic } = layersOf(state, detailRunId)
    // The journal's losses are merged in rather than derived: an attempt the restart could not find
    // leaves nothing in the projection to read it back from — only the journal remembers it happened.
    // Stage 3 T1: the newest `journalPages` pages of those rows only, and a journal the Host holds
    // locked answers at once with the rows last read (`journal.busy`); appJournal clamps the count.
    const journalPages = typeof opts?.journalPages === 'number' ? opts.journalPages : 1
    const journal = appJournal.timeline(detailRunId, state, journalPages)
    const events = [...timelineFor(state, detailRunId, (id) => known.has(id)), ...journal.events].sort((a, b) =>
      a.at.localeCompare(b.at)
    )
    return { events, layers, deps, cyclic, journal: { busy: journal.busy, older: journal.older, capped: journal.capped } }
  }
  /** 한 Task 가 왜 완료 정책을 못 넘었는가 — 화면이 블록을 펼칠 때 한 번 부른다(설계 §2.2).
   *
   *  `orch.runDetail` 과 같은 소유 가드를, 같은 이유로, 같은 함수(runsForProject)로 쓴다. 그리고
   *  **Task 가 그 Run 의 것인지 한 번 더 본다** — Run 소유만 보고 taskId 를 믿으면 이 문이 남의
   *  Run 의 Task 를 읽는 우회로가 된다. 두 판정 중 하나라도 어긋나면 null 이다: 이유를 구분해 돌려
   *  주면 그 차이가 "그 Task 는 있다" 를 알려 주는 신호가 된다. */
  const orchLocalCompletion = async (projectPath: string, runId: string, taskId: string): Promise<CompletionView | null> => {
    await assertAllowedPath(projectPath)
    if (!orch) return null
    const project = repoPathOf(core.worktrees.list(), projectPath)
    const state = orch.deps.getState()
    if (!idsOfProject(state, project, core.worktrees.list()).has(runId)) {
      orchLog(`orch.completion: run ${runId} does not belong to ${project}`)
      return null
    }
    const completionRunId = resolveRunId(state, runId)
    if (completionRunId === undefined) return null
    return completionViewOf(state, completionRunId, taskId, { now: new Date().toISOString(), folderExists: isFolder, folderState })
  }
  // The check itself is core's ownerMismatchOf (orchestration/ownerCheck.ts), its tables and their reasons with it
  const orchOwnerMismatch = (state: OrchState, project: string, cmd: string, args: Record<string, unknown>): string | null =>
    ownerMismatchOf(state, project, idsOfProject(state, project, core.worktrees.list()), cmd, args)
  // UI 가 상태를 바꾸는 **유일한** 통로. 명령별 IPC(orch.createTask, orch.startWorker, …)를 만들지
  // 않는 이유는 문이 둘이 되기 때문이다 — 전이표·회로 차단·중복 보고 방어·감사 로그가 두 벌이 되고,
  // 한쪽만 고쳐지는 날 어느 쪽이 옳은지 알 방법이 없다. UI 는 CLI 와 같은 문을 쓰는 또 하나의 손님이다.
  //
  // 이것이 `main/ipc.ts 의 오케스트레이션 IPC 는 읽기 전용이다` 를 뒤집는다 —
  // knowledge/decisions/ADR-004 에 근거가 있다.
  //
  // assertAllowedPath 는 projectPath 가 허용된 경로인지만 답한다 — args 가 나르는 Run·Task·
  // Dispatch id 가 **그 projectPath 의 것인지**는 별개의 질문이고, 여기까지는 그것을 아무도 묻지
  // 않았다. orch.runDetail(위)은 정확히 같은 질문을 runId 에 대해 이미 묻고 있고("소유 판정을
  // 복제하지 않는다"는 그 주석), 그 판정을 orchOwnerMismatch 가 그대로 재사용한다.
  // The app's GitHub commands go to the Host (GitHub lifecycle G7a, `needsHostGitHub`): this process's copy of the
  // command layer has no gh, so a lifecycle Job made here or a GitHub question's continue or rerun answered 409.
  const hostGitHub = createHostGitHubRoute({ call: (m) => orchCall(m) })
  const hostFindings = createHostRoute({
    call: (m) => orchCall(m),
    notRunning: "The Astera Host is not running, and it keeps the findings' states. Start it and try again."
  })
  const hostChecks = createHostRoute({
    call: (m) => orchCall(m),
    notRunning: 'The Astera Host is not running, and it runs the checks. Start it and try again.'
  })
  // Who may review a Task, and a Task made with its own reviewer (universal agents Task 18, `needsHostAgents`): the agents
  // are the Host's, and this process's copy of the command layer answered both 409.
  const hostAgents = createHostRoute({
    call: (m) => orchCall(m),
    notRunning: 'The Astera Host is not running, and it knows the agents that may review. Start it and try again.'
  })
  // The paired computers of a Job, and its Tasks on them (several-remotes design §9, `needsHostComputers`): the Host has the
  // links to them
  const hostComputers = createHostRoute({
    call: (m) => orchCall(m),
    timeoutMs: COMPUTERS_ROUTE_MS,
    notRunning: 'The Astera Host is not running, and other computers are reached through it. Start it and try again.'
  })
  // A Task for an external agent, and a Task or Job that names a model profile (model profiles design 3.7, fix round 1,
  // `needsHostModelProfiles`): the agents and the model profiles are the Host's, and this process's copy of the command
  // layer answered a picked profile 404 and could not tell whether an agent inherits its Job's profile.
  const hostModelProfiles = createHostRoute({
    call: (m) => orchCall(m),
    notRunning: 'The Astera Host is not running, and it keeps the agents and the model profiles. Start it and try again.'
  })
  // The ACP agent sessions (S5 Task 9, `needsHostAcpSessions`): the Host holds them, and this process's copy of the
  // command layer knows none. A start (`sessions-create --agent`) waits as long as an agent's start may take (its
  // initialize and session/new, 120 s and 60 s in core/acp/connection.ts), with room for the Host to answer; a resume
  // (S5 Task 11), native or `--checkpoint`, as long as an initialize and a session/load; every other command keeps the
  // default deadline.
  const ACP_NOT_RUNNING = 'The Astera Host is not running, and it holds the agent sessions. Start it and try again.'
  const hostAcpStart = createHostRoute({
    call: (m) => orchCall(m),
    timeoutMs: ACP_START_ROUTE_MS,
    notRunning: ACP_NOT_RUNNING
  })
  const hostAcpResume = createHostRoute({
    call: (m) => orchCall(m),
    timeoutMs: ACP_RESUME_ROUTE_MS,
    notRunning: ACP_NOT_RUNNING
  })
  const hostAcpSessions = createHostRoute({ call: (m) => orchCall(m), notRunning: ACP_NOT_RUNNING })
  // The agent sessions' rows main's folder check reads when nothing of its own matched (assertAllowedPath)
  const hostAcpFolders = createHostRoute({
    call: (m) => orchCall(m),
    timeoutMs: ACP_FOLDERS_ROUTE_MS,
    notRunning: ACP_NOT_RUNNING
  })
  orchWiring?.onAgentSendReady?.((cmd, args) => hostAcpSessions(cmd, args))
  // Who keeps an agent's account in the list: its sessions, which the Host holds, and the workers and reviews on it
  core.agentAccountUsers.use(async () => {
    const sessions = await agentUsers(() => hostAcpSessions('sessions-list', { acp: true }))
    if (sessions === 'unknown') return sessions
    const s = orch?.deps.getState()
    const working = (s?.dispatches ?? []).flatMap((x) => {
      const agent = x.externalAgent ?? x.externalReviewer
      return agent === undefined || x.endedAt !== undefined ? [] : [{ agentId: agent.id, title: s?.tasks.find((t) => t.id === x.taskId)?.title ?? agent.name }]
    })
    return [...sessions, ...working]
  }, (preset, ownFolder, before) => hostCannotRunAccount(preset, ownFolder, hostClient?.status() ?? { connected: false, features: [] }, before))
  const orchLocalCommand = async (projectPath: string, cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> => {
      // A person's agent session start in the folder they picked goes through as a Claude start does (sessions.spawn):
      // the folder may be one nothing here knows yet. Once the Host holds the session, assertAllowedPath allows its folder
      if (!startsAgentSessionIn(cmd, args ?? {}, projectPath)) await assertAllowedPath(projectPath)
      // The server is not up — a boot that failed, or one still in flight. Not 'orchestration is
      // off': there is no such state any more, and a person told that would go looking for a switch.
      if (!orch) return { status: 409, body: { error: 'orchestration is not running yet' } }
      // **범위는 렌더러가 지금 보고 있는 것이다.** 소유 판정이 답해야 하는 물음은 "이 렌더러가 남의
      // 프로젝트 Run 을 부르는가" 이고, 렌더러는 자기가 **보여 준** Run 만 이름 부른다. 무엇을
      // 보여 줬는지는 orchProject 가 알고 있다 — orch.list 가 정규화해 둔 저장소 경로다.
      //
      // 들어온 경로를 그때그때 정규화하면 판정이 흔들린다. 렌더러는 활성 탭의 cwd 로 범위를 잡고
      // 그것이 워크트리일 수 있는데, 워크트리를 저장소로 되돌리는 것은 **그 순간의 레지스트리 조회**
      // 이고(repoPathOf), 앱 자신이 그 항목을 회차마다·병합마다 만들고 지운다. 그래서 같은 삭제가
      // 순간에 따라 통과하거나 403 을 받았다 — 워크트리가 막 걷힌 창에서 그 경로는 아무 저장소로도
      // 되돌아가지 않는다. 실제로 그렇게 보고됐다.
      //
      // 구독이 없을 때만 정규화로 물러난다(렌더러가 아직 목록을 부르지 않았거나 껐다) — 그때는
      // 비교할 "보여 준 것" 이 없다. assertAllowedPath 는 위에서 **받은 경로 그대로**에 걸린다:
      // 렌더러가 어떤 경로를 부를 수 있는가는 다른 물음이고, 이 매핑이 그것을 넓혀서는 안 된다.
      const project = orchPushes.project() ?? repoPathOf(core.worktrees.list(), projectPath)
      const mismatch = orchOwnerMismatch(orch.deps.getState(), project, cmd, args ?? {})
      if (mismatch) {
        // 조용히 버려지지 않는다 — orch.runDetail 이 소유권 불일치를 거부할 때 남기는 것과 같은
        // 로그(그 옆의 orchLog 호출과 같은 이유: 있어야 할 요청이 어디서도 사라진 것처럼 보이면
        // 디버깅이 훨씬 어려워진다), 그리고 호출자가 분기할 수 있는 형태의 응답(denied()가
        // server.ts 에서 쓰는 것과 같은 403 모양) — 둘 다다.
        orchLog(`orch.command: rejected ${cmd} — ${mismatch}`)
        return { status: 403, body: { error: mismatch } }
      }
      // After the ownership check, which holds for the Host's commands as for this process's own
      if (needsHostGitHub(orch.deps.getState(), cmd, args ?? {})) return hostGitHub(cmd, args ?? {})
      if (needsHostAgents(cmd, args ?? {})) return hostAgents(cmd, args ?? {})
      if (needsHostAgentCoordinator(orch.deps.getState(), cmd, args ?? {})) return hostAgentCoordinator(cmd, args ?? {})
      if (needsHostComputers(cmd, args ?? {}) || mediaIsAway(orch.deps.getState(), cmd, args ?? {})) return hostComputers(cmd, args ?? {})
      if (needsHostModelProfiles(cmd, args ?? {})) return hostModelProfiles(cmd, args ?? {})
      // A start on a past conversation waits as long as a resume: it may open it by session/load (round 3, R10)
      if (needsHostAcpSessions(cmd, args ?? {})) return (cmd === 'sessions-resume' || opensPastConversation(cmd, args ?? {}) ? hostAcpResume : cmd === 'sessions-create' ? hostAcpStart : hostAcpSessions)(cmd, args ?? {})
      // A person's dismissals are the Host's records: written there, then pushed here (Phase 3 Part 1b)
      if (hostWritesFinding(cmd)) return hostFindings(cmd, args ?? {})
      // Finished work checked again (mobile results, design 4): the checks run in the Host
      if (cmd === 'tasks-recheck') return hostChecks(cmd, args ?? {})
      try {
        return await orchHandleCommand(orch.deps, { sessionId: UI_CALLER }, cmd, args ?? {})
      } catch (err) {
        // **A write the Host refused because the state had moved on** (ruling F56). It must not
        // vanish: this is a button the person pressed, the thing they pressed it for did not happen,
        // and the screen they decided from was already stale. Answered as a 409 so every caller's
        // existing failure branch says so out loud — the renderer's Jobs handlers all toast on
        // `status >= 400` — and logged with the versions, which is the half a toast cannot carry.
        //
        // The mirror has already been put onto the Host's current state by the time this is caught
        // (see `OrchStateConflict`), so the next thing the person does is decided from the truth.
        if (err instanceof OrchStateConflict) {
          orchLog(`orch.command: ${cmd} was refused — ${err.message}`)
          return { status: 409, body: { error: err.message, conflict: 'state-moved-on' } }
        }
        throw err
      }
  }
  // **Which Host each orchestration call goes to** (remote runtime design §2.7, D1.1): no runtimeId, or 'local', runs
  // the four bodies above exactly as before; a paired Runtime's id goes to its client in main/remote, so none of the
  // guards, fallbacks or writes above can run for it (D1.6, D1.7), and its replies never reach 'orch:state'.
  // Phase 9b: a remote session tab's output, subscribed through its Runtime's client and sent on the session bus under
  // the tab's key (remoteStreams.ts). A re-paired or removed Runtime's streams subscribe again or are reported gone.
  const remoteRuntimes = createRemoteRuntimes({
    profileDir: app.getPath('userData'),
    version: app.getVersion(),
    lang: () => core.lang,
    onClientChange: (runtimeId) => {
      void remoteStreams?.rebind(runtimeId)
      // A preview's forward rides the pairing's SSH route and its permission: it asks again (remote preview design §7.4)
      previewForwards?.runtimeChanged(runtimeId)
      void forgetRemotePreview(runtimeId)
    },
    // Disconnected on purpose (remote status design §7.8): what rides the pairing ends now, before any timer of its own
    // could dial. Its streams were reported gone by the client change above; a media read ends at its next call.
    onDisconnected: (runtimeId) => {
      previewForwards?.stopRuntime(runtimeId)
      serverDownloads.cancelRuntime(runtimeId)
    }
  })
  remoteStreams = createRemoteStreams({ clientOf: (runtimeId) => remoteRuntimes.client(runtimeId), send })
  app.once('will-quit', () => {
    remoteStreams?.close()
    remoteRuntimes.close()
  })
  // **Remote preview** (remote preview design §7.3, §7.4): a web address on a Runtime's own loopback, shown in a preview
  // tab over one `ssh -N -L` per port. The first of these calls from the app's own window is the only way a forward is
  // opened (the others let one go, put a tab on one that is up, and start one again): no CLI verb, MCP tool, Host command, plugin API or agent browser helper reaches the registry (A1), and the
  // registry asks the Runtime's gate (full control, reached over SSH) on every open and before every restart.
  const remoteGuests = remoteGuestsIn ?? createRemoteGuests()
  previewForwards = createPreviewForwards({
    gate: (runtimeId) => remoteRuntimes.previewTarget(runtimeId),
    start: (t, f) => openSshPortForward(defaultSshRunner, t, f),
    probe: realLoopbackProbe,
    anyFree: anyFreeLoopbackPort,
    ipv6: hasIpv6Loopback,
    seenHere,
    listening: isListening,
    emit: (m) => send('remote:preview', m),
    now: Date.now
  })
  remoteGuests.portsFrom((runtimeId) => previewForwards!.ports(runtimeId))
  // An ssh child dies with the document that asked for it, with a renderer that is gone, and with the app: the
  // Kubernetes forwards' three
  onNewDocument.push(() => previewForwards!.stopAll())
  app.once('will-quit', () => previewForwards!.stopAll())
  win.webContents.on('render-process-gone', () => previewForwards!.stopAll())
  /** A Runtime that is no longer paired leaves nothing of its previews behind: the storage of its partition (§7.9),
   *  when it ever had one. Asked of the registry file, so a removal by `astera runtimes remove` is cleared too. */
  const framedPartitions = new Set<string>()
  const forgetRemotePreview = async (runtimeId: string): Promise<void> => {
    const gate = await remoteRuntimes.previewTarget(runtimeId).catch(() => null)
    if (!gate || gate.ok || gate.code !== 'RUNTIME_NOT_FOUND') return
    const partition = remotePreviewPartition(runtimeId)
    const kept = path.join(app.getPath('userData'), 'Partitions', partition.slice('persist:'.length))
    if (!preparedPartitions.has(partition) && !existsSync(kept)) return
    await session
      .fromPartition(partition)
      .clearStorageData()
      .catch(() => {})
  }
  ipcMain.handle('remote.preview.open', async (_e, a: unknown) => {
    const o = (a ?? {}) as { runtimeId?: unknown; target?: unknown; port?: unknown; tabId?: unknown }
    const { runtimeId, target, port, tabId } = o
    if (typeof runtimeId !== 'string' || typeof target !== 'string' || typeof port !== 'number' || typeof tabId !== 'string' || tabId === '')
      return { ok: false, code: 'BAD_TARGET', message: 'a preview names a Runtime, a loopback target, a port and its tab' }
    const answer = await previewForwards!.open({ runtimeId, target, port, user: tabId })
    // The tab's <webview> lives in the Runtime's own partition, which is guarded and known as that Runtime's before the
    // renderer has an answer to make the tab from. Not before the gate passed: no partition for an id that is no Runtime
    const partition = remotePreviewPartition(runtimeId)
    if (answer.ok) {
      preparePartition(partition)
      const ses = session.fromPartition(partition)
      remoteGuests.note(ses, runtimeId)
      // Main's own rule on what the partition's guests load (A4), whoever starts the load: once per partition
      if (!framedPartitions.has(partition)) {
        framedPartitions.add(partition)
        guardRemoteFrames(
          ses,
          () => previewForwards!.frames(runtimeId),
          (port) => previewForwards!.nowAt(runtimeId, port)
        )
      }
    }
    return answer
  })
  ipcMain.handle('remote.preview.release', (_e, a: unknown) => {
    const o = (a ?? {}) as { forwardId?: unknown; tabId?: unknown }
    if (typeof o.tabId !== 'string' || o.tabId === '') return
    if (typeof o.forwardId === 'string') previewForwards!.release(o.forwardId, o.tabId)
    // A closed tab: every use it has, the ones the window had not heard of yet too
    else if (o.forwardId === undefined) previewForwards!.releaseUser(o.tabId)
  })
  // A tab's page turned out to be on another of the Runtime's forwards (§7.5: a page's own move, or the person's way
  // back to one): the tab is that forward's user too. The registry starts nothing for it
  ipcMain.handle('remote.preview.join', (_e, a: unknown): PreviewJoinAnswer => {
    const o = (a ?? {}) as { runtimeId?: unknown; local?: unknown; tabId?: unknown }
    return typeof o.runtimeId === 'string' && typeof o.local === 'number' && typeof o.tabId === 'string' && o.tabId !== ''
      ? previewForwards!.join({ runtimeId: o.runtimeId, local: o.local, user: o.tabId })
      : { ok: false }
  })
  ipcMain.handle('remote.preview.retry', (_e, a: unknown) => {
    const o = (a ?? {}) as { forwardId?: unknown }
    if (typeof o.forwardId === 'string') previewForwards!.retry(o.forwardId)
  })
  ipcMain.handle('remoteSessions.attach', (_e, runtimeId: unknown, sessionId: unknown, ptyId: unknown) =>
    typeof runtimeId === 'string' && typeof sessionId === 'string' && typeof ptyId === 'string' && ptyId !== ''
      ? remoteStreams!.attach(runtimeId, sessionId, ptyId)
      : false
  )
  ipcMain.handle('remoteSessions.detach', (_e, key: unknown) => {
    if (typeof key === 'string') remoteStreams!.detach(key)
  })
  const orchRouter = createOrchRouter({
    local: {
      list: (projectPath) => orchLocalList(projectPath),
      runDetail: (projectPath, runId, opts) => orchLocalRunDetail(projectPath, runId, opts),
      completion: (projectPath, runId, taskId) => orchLocalCompletion(projectPath, runId, taskId),
      command: (projectPath, cmd, args) => orchLocalCommand(projectPath, cmd, args)
    },
    remote: remoteRuntimes,
    log: orchLog
  })
  ipcMain.handle('orch.list', (_e, projectPath: string, runtimeId?: string) => orchRouter.list(projectPath, runtimeId))
  // Settings › Plugins (plugin runtime design slice 2d): the Host's plugins commands as the app, one a method. The Host
  // checks every argument; a value of the wrong type is its refusal to give.
  const plugins = createPluginsRoute({ call: (m) => orchCall(m) })
  // Settings › Extensions (Agent Control Plane release 1): the Host checks every argument; this only passes them on
  const extensions = createExtensionsRoute({ call: (m) => orchCall(m) })
  // The app's sessions reach the Host's MCP Gateway (release 2): asked before each spawn, none without a Host
  core.gateway.ask = async () => {
    const r = await orchCall({ cmd: 'extensions-gateway', args: {}, sessionId: '' })
    const port = r.status === 200 && typeof r.body === 'object' && r.body !== null ? (r.body as { port?: unknown }).port : null
    return typeof port === 'number' ? port : null
  }
  ipcMain.handle('extensions.setIsolation', (_e, id: unknown, isolation: unknown) =>
    extensions.setIsolation(id as string, isolation === 'session' ? 'session' : 'folder')
  )
  ipcMain.handle('extensions.list', () => extensions.list())
  ipcMain.handle('extensions.discover', (_e, accountId: unknown) => extensions.discover(accountId as string))
  ipcMain.handle('extensions.import', (_e, accountId: unknown, picks: unknown) =>
    extensions.import(accountId as string, picks as Parameters<typeof extensions.import>[1])
  )
  ipcMain.handle('extensions.setEnabled', (_e, id: unknown, enabled: unknown) => extensions.setEnabled(id as string, enabled === true))
  ipcMain.handle('extensions.remove', (_e, id: unknown) => extensions.remove(id as string))
  ipcMain.handle('extensions.replace', (_e, accountId: unknown, id: unknown) => extensions.replace(accountId as string, id as string))
  // The shared Claude Code plugins (R4): a change answers its job id at once, and the tab polls the list
  ipcMain.handle('extensions.pluginList', () => extensions.pluginList())
  ipcMain.handle('extensions.pluginDiscover', (_e, accountId: unknown) => extensions.pluginDiscover(typeof accountId === 'string' ? accountId : undefined))
  ipcMain.handle('extensions.pluginShare', (_e, id: unknown, acceptCommand: unknown, accountId: unknown) =>
    extensions.pluginShare(id as string, typeof acceptCommand === 'string' ? acceptCommand : undefined, typeof accountId === 'string' ? accountId : undefined)
  )
  ipcMain.handle('extensions.pluginUpdate', (_e, id: unknown, acceptCommand: unknown) =>
    extensions.pluginUpdate(id as string, typeof acceptCommand === 'string' ? acceptCommand : undefined)
  )
  ipcMain.handle('extensions.pluginCheck', () => extensions.pluginCheck())
  ipcMain.handle('extensions.pluginRemove', (_e, id: unknown) => extensions.pluginRemove(id as string))
  ipcMain.handle('extensions.pluginSetEnabled', (_e, id: unknown, on: unknown) => extensions.pluginSetEnabled(id as string, on === true))
  // Settings › Agent profiles (Agent Profiles design §8): the Host checks every argument; this only passes them on
  // A setup gives the machine's sandbox users new passwords, so this process's own readiness answers go after one too
  // A change also reads the archived profiles again, for the Jobs view's waiting line (lifecycle design §5)
  const agentProfiles = createAgentProfilesRoute({ call: (m) => orchCall(m), afterSetup: () => forgetReadiness(), afterChange: () => void archivedProfiles.refresh() })
  ipcMain.handle('agentProfiles.list', () => agentProfiles.list())
  ipcMain.handle('agentProfiles.create', (_e, fields: unknown) => agentProfiles.create(fields as Parameters<typeof agentProfiles.create>[0]))
  ipcMain.handle('agentProfiles.update', (_e, id: unknown, changes: unknown) =>
    agentProfiles.update(id as string, changes as Parameters<typeof agentProfiles.update>[1])
  )
  ipcMain.handle('agentProfiles.archive', (_e, id: unknown, reason: unknown) => agentProfiles.archive(id as string, reason as string | undefined))
  ipcMain.handle('agentProfiles.restore', (_e, id: unknown) => agentProfiles.restore(id as string))
  ipcMain.handle('agentProfiles.remove', (_e, id: unknown) => agentProfiles.remove(id as string))
  ipcMain.handle('agentProfiles.sandboxSetup', (_e, profileId: unknown, accountId: unknown) => agentProfiles.sandboxSetup(profileId as string, accountId as string))
  ipcMain.handle('agentProfiles.sandboxReadiness', (_e, profileId: unknown) => agentProfiles.sandboxReadiness(profileId as string))
  ipcMain.handle('agentProfiles.sandboxDefaultRemove', (_e, profileId: unknown, accountId: unknown) =>
    agentProfiles.sandboxDefaultRemove(profileId as string, accountId as string)
  )
  // Model profiles: the Host checks every argument; this only passes them on
  const modelProfiles = createModelProfilesRoute({ call: (m) => orchCall(m) })
  ipcMain.handle('modelProfiles.list', () => modelProfiles.list())
  ipcMain.handle('modelProfiles.create', (_e, fields: unknown) => modelProfiles.create(fields as Parameters<typeof modelProfiles.create>[0]))
  ipcMain.handle('modelProfiles.update', (_e, id: unknown, changes: unknown) =>
    modelProfiles.update(id as string, changes as Parameters<typeof modelProfiles.update>[1])
  )
  ipcMain.handle('modelProfiles.archive', (_e, id: unknown) => modelProfiles.archive(id as string))
  ipcMain.handle('modelProfiles.restore', (_e, id: unknown) => modelProfiles.restore(id as string))
  ipcMain.handle('modelProfiles.models', (_e, baseUrl: unknown) => modelProfiles.models(baseUrl as string))
  ipcMain.handle('modelProfiles.check', (_e, args: unknown) => modelProfiles.check(args as Parameters<typeof modelProfiles.check>[0]))
  ipcMain.handle('modelProfiles.setEndpoints', (_e, endpoints: unknown) => modelProfiles.setEndpoints(endpoints as string[]))
  // Settings › Security & Access and Run detail's token totals (observe mode design §11): the Host checks every
  // argument; this only passes them on
  const audit = createAuditRoute({ call: (m) => orchCall(m) })
  ipcMain.handle('audit.policies', () => audit.policies())
  ipcMain.handle('audit.setMode', (_e, mode: unknown) => audit.setMode(mode as Parameters<typeof audit.setMode>[0]))
  ipcMain.handle('audit.setOtherwise', (_e, otherwise: unknown) => audit.setOtherwise(otherwise as Parameters<typeof audit.setOtherwise>[0]))
  ipcMain.handle('audit.addRule', (_e, rule: unknown) => audit.addRule(rule as Parameters<typeof audit.addRule>[0]))
  ipcMain.handle('audit.editRule', (_e, id: unknown, changes: unknown) => audit.editRule(id as string, changes as Parameters<typeof audit.editRule>[1]))
  ipcMain.handle('audit.removeRule', (_e, id: unknown) => audit.removeRule(id as string))
  ipcMain.handle('audit.moveRule', (_e, id: unknown, to: unknown) => audit.moveRule(id as string, to as number))
  ipcMain.handle('audit.resetRules', () => audit.resetRules())
  ipcMain.handle('audit.list', (_e, q: unknown) => audit.list(q as Parameters<typeof audit.list>[0]))
  ipcMain.handle('audit.summary', (_e, q: unknown) => audit.summary(q as Parameters<typeof audit.summary>[0]))
  ipcMain.handle('audit.runTokens', (_e, runId: unknown) => audit.runTokens(runId as string))
  ipcMain.handle('audit.runReport', (_e, runId: unknown) => audit.runReport(runId as string))
  ipcMain.handle('audit.taskTokens', (_e, taskId: unknown) => audit.taskTokens(taskId as string))
  // Settings › Security & Access › Credentials (credentials design §7): the Host's list, as the app
  const credentials = createCredentialsRoute({ call: (m) => orchCall(m) })
  type Cred = typeof credentials
  ipcMain.handle('credentials.list', () => credentials.list())
  ipcMain.handle('credentials.uses', (_e, q: unknown) => credentials.uses(q as Parameters<Cred['uses']>[0]))
  ipcMain.handle('credentials.addHideOnly', (_e, e: unknown) => credentials.addHideOnly(e as Parameters<Cred['addHideOnly']>[0]))
  ipcMain.handle('credentials.editHideOnly', (_e, id: unknown, changes: unknown) => credentials.editHideOnly(id as string, changes as Parameters<Cred['editHideOnly']>[1]))
  ipcMain.handle('credentials.deleteHideOnly', (_e, id: unknown) => credentials.deleteHideOnly(id as string))
  ipcMain.handle('credentials.setHiding', (_e, id: unknown, hide: unknown) => credentials.setHiding(id as string, hide as Parameters<Cred['setHiding']>[1]))
  ipcMain.handle('credentials.reset', () => credentials.reset())
  // Settings › Security & Access › Findings and the Agent profiles mark (lifecycle design §7): the Host's findings, as
  // the app
  const findings = createFindingsRoute({ call: (m) => orchCall(m) })
  ipcMain.handle('findings.list', (_e, all: unknown) => findings.list(all === true))
  ipcMain.handle('findings.ignore', (_e, key: unknown, note: unknown) => findings.ignore(key as string, typeof note === 'string' ? note : undefined))
  ipcMain.handle('findings.unignore', (_e, key: unknown) => findings.unignore(key as string))
  // Each read of the list also gives main its list of declared agents (provider plugin SDK design §5)
  ipcMain.handle('plugins.list', async () => {
    const r = await plugins.list()
    if (r.ok) setDeclaredAgents(declaredAgentsOf(r.body))
    return r
  })
  // And a declared agent's Test or sign-in tab reads it again first, so a plugin turned off or revoked outside this app a
  // moment ago runs nothing from a list read up to PANEL_WATCH_MS before; a Host that cannot answer leaves it as it was
  core.declaredRead.use(async () => {
    const r = await plugins.list().catch(() => null)
    if (r?.ok) setDeclaredAgents(declaredAgentsOf(r.body))
  })
  // Plugin panels (ADR-008): the panel guests read the Host's plugin list, the renderer prepares a panel before its tab
  // draws the guest, and a guest's bridge is answered through the guard's guest channel, by the guest it is
  const panelGuests =
    panelGuestsIn ??
    createPanelGuests({
      fromPartition: (partition) => session.fromPartition(partition) as never,
      bridgePreload: path.join(__dirname, '../preload/pluginBridge.js'),
      fontsDir: panelFontsDir(process.env['ELECTRON_RENDERER_URL'], __dirname),
      clipboard,
      trustGuest: trustPluginGuest,
      untrustGuest: untrustPluginGuest,
      now: Date.now,
      token: () => randomBytes(16).toString('hex'),
      watchKeys: (guest) => pageKeys.watch(guest)
    })
  panelGuests.listFrom(async () => {
    const r = await plugins.list()
    // A Host that cannot answer is not a Host saying the plugin is gone (plugin panels review M3), and Safe Mode hides
    // plugins without removing them, so neither reads as an empty list here, which would wipe every panel's storage
    return r.ok ? (inSafeMode(r.body) ? 'safeMode' : pluginRowsOf(r.body)) : null
  })
  // A panel's context names the app's language (PE-F), read at each call as the settings handler reassigns core.lang
  panelGuests.langFrom(() => core.lang)
  // The plugin list, read on a timer and at once after a change made here, since the Host's list has no change event
  // (Phase 2 remaining). A difference tells the renderer, whose sidebar views, status items and themes follow it, and
  // refreshes the panel guests while anything is served or open: a plugin turned off or removed outside this app (the
  // CLI) is caught here. One timed read for both (final review M14).
  // PE-D part 2a: a plugin seen turned on and now turned off by a revocation is told once, as a desktop notification
  const revokedWatch = createRevokedWatch({ notify: (p) => desktop?.pluginRevoked(p.name, p.version) })
  // PE-D part 3: Safe Mode the Host turned on after a crash loop is told once, as a desktop notification
  // The time last told is kept with the app's settings, so opening the app again does not tell the same loop again
  const crashLoopWatch = createCrashLoopWatch({
    notify: () => desktop?.pluginsCrashLoop(),
    told: { get: () => core.appSettings.getPluginsCrashLoopToldAt(), set: (at) => void core.appSettings.setPluginsCrashLoopToldAt(at).catch(() => {}) }
  })
  const pluginListWatch = createPluginListWatch({
    list: async () => {
      const r = await plugins.list()
      if (r.ok) {
        revokedWatch.seen(r.body)
        crashLoopWatch.seen(r.body)
        setDeclaredAgents(declaredAgentsOf(r.body))
      }
      return r.ok ? pluginRowsOf(r.body) : null
    },
    send: () => {
      send('plugins:changed', null)
      if (panelGuests.active()) void panelGuests.refresh()
    }
  })
  setInterval(() => void pluginListWatch.check(), PANEL_WATCH_MS).unref()
  const afterChange = <T,>(answer: Promise<T>): Promise<T> => answer.finally(() => void pluginListWatch.check())
  ipcMain.handle('plugins.preparePanel', (_e, pluginId: unknown, panelId: unknown, projectRoot: unknown, place: unknown) =>
    typeof pluginId === 'string' && typeof panelId === 'string'
      ? panelGuests.prepare(pluginId, panelId, typeof projectRoot === 'string' && path.isAbsolute(projectRoot) ? projectRoot : null, readPanelPlace(place))
      : { ok: false, code: 'invalid', reason: 'plugins.preparePanel needs a plugin id and a panel id' }
  )
  ipcMain.handleGuest('plugin-ui.call', (e, _guest, method: unknown, payload: unknown) => panelGuests.call(e.sender.id, method, payload))
  // Plugin panel theme design: the renderer sends the theme it applied; a panel's preload asks for it before its page runs
  ipcMain.handle('plugins.setPanelTheme', (_e, vars: unknown) => panelGuests.setPanelTheme(vars))
  ipcMain.onGuest('plugin-ui.theme', (e) => {
    e.returnValue = panelGuests.themeCss()
  })
  // The panel broker (PE-B part 1): what main asks the person, on channels of its own (main never waits for a person
  // inside a Host call), and where the broker's calls go once main's own checks pass
  const panelAsker = createPanelAsker({
    send: (id, ask) => {
      if (win.isDestroyed()) return false
      send('plugins:ask', { id, ask })
      return true
    },
    token: () => randomBytes(8).toString('hex'),
    gone: (id) => send('plugins:askGone', id)
  })
  ipcMain.handle('plugins.answer', (_e, id: unknown, answer: unknown) => panelAsker.answer(id, answer))
  ipcMain.handle('plugins.askShown', (_e, id: unknown) => panelAsker.shown(id))
  const panelHost = hostSender({ call: (m) => orchCall(m) })
  panelGuests.brokerFrom({
    host: (op, args, timeoutMs) => panelHost('plugins-panel', { op, ...args }, timeoutMs !== undefined ? { timeoutMs } : false),
    grantOrigin: (a) => panelHost('plugins-grant-origin', { ...a }, true),
    ask: panelAsker.ask,
    // A panel's files: those the person picked, named or opened in it, inside a project this app knows, written as the
    // editor writes
    files: createPanelFiles({
      assertAllowedPath: (p) => assertAllowedPath(p),
      write: (root, file, text) => writeWithinRoot(root, file, text),
      ask: panelAsker.ask,
      token: () => randomBytes(16).toString('hex')
    }),
    // A source plugin's panel opening the Jobs view's window on one of its items (batch C design §1b)
    openSourceJob: (a) => send('plugins:source-job', a),
    // A panel opening a tab of its own for what the person picked in it, and that tab renaming itself
    openPanel: (a) => send('plugins:panel-open', a),
    updatePanel: (a) => send('plugins:panel-update', a),
    // A file opened in a panel whose tab, in another project, could not take it: the window says so
    openRefused: (a) => send('plugins:open-refused', a)
  })
  ipcMain.handle('plugins.openFileIn', (_e, pluginId: unknown, panelId: unknown, file: unknown) => panelGuests.openFileIn(pluginId, panelId, file))
  ipcMain.handle('plugins.inspect', (_e, source: unknown) => plugins.inspect(source as Parameters<typeof plugins.inspect>[0]))
  // Turning a plugin off, removing or replacing it closes its panels first (ADR-008 §6, plugin panels review I2)
  ipcMain.handle('plugins.install', (_e, a: unknown) => {
    const replaces = (a as { expect?: { name?: unknown } } | null)?.expect?.name
    if (typeof replaces === 'string') {
      panelGuests.forget(replaces)
      return afterChange(panelGuests.hold(replaces, plugins.install(a as Parameters<typeof plugins.install>[0])))
    }
    return afterChange(plugins.install(a as Parameters<typeof plugins.install>[0]))
  })
  ipcMain.handle('plugins.setEnabled', (_e, id: unknown, enabled: unknown, o: unknown) => {
    // Provider plugin SDK §8: a turn off the person said may end the sessions of its agents first
    const ends = typeof o === 'object' && o !== null && (o as { endSessions?: unknown }).endSessions === true ? { endSessions: true as const } : undefined
    if (typeof id !== 'string') return plugins.setEnabled(id as string, enabled === true)
    if (enabled !== true) panelGuests.forget(id)
    return afterChange(panelGuests.hold(id, plugins.setEnabled(id as string, enabled === true, ends)))
  })
  ipcMain.handle('plugins.remove', async (_e, id: unknown, o: unknown) => {
    // PE-D part 3: deleteData asks for its settings and data to go too; keptOnly is Settings' Delete of a removed plugin's
    // kept data, which touches no panel: no plugin of that id is installed, and one installed since is refused (final
    // review m9)
    const asked = typeof o === 'object' && o !== null ? (o as { deleteData?: unknown; keptOnly?: unknown; endSessions?: unknown }) : {}
    // Provider plugin SDK §8: a removal the person said may end the sessions of its agents first
    const ends = asked.endSessions === true ? { endSessions: true as const } : {}
    const opts: { keptOnly?: true; deleteData?: true; endSessions?: true } | undefined =
      asked.keptOnly === true ? { keptOnly: true } : asked.deleteData === true ? { deleteData: true, ...ends } : asked.endSessions === true ? ends : undefined
    if (typeof id !== 'string' || opts?.keptOnly === true) return plugins.remove(id as string, opts)
    panelGuests.forget(id)
    const answer = await afterChange(panelGuests.hold(id, plugins.remove(id, opts)))
    // Removed: its panel storage goes too, so the plugin installed again starts with nothing (Phase 2 gate)
    if (answer.ok) panelGuests.forget(id, { wipe: true })
    return answer
  })
  ipcMain.handle('plugins.logs', (_e, id: unknown, lines: unknown) => plugins.logs(id as string, lines as number))
  ipcMain.handle('plugins.get', (_e, id: unknown) => plugins.get(id as string))
  ipcMain.handle('plugins.doctor', (_e, id: unknown) => plugins.doctor(id as string))
  ipcMain.handle('plugins.audit', (_e, id: unknown, lines: unknown) => plugins.audit(id as string, lines as number))
  // Phase 4: the catalog and Safe Mode. A catalog install changes what is installed, as an install does: the list watch
  // reads it after
  ipcMain.handle('plugins.catalog', (_e, refresh: unknown) => afterChange(plugins.catalog(refresh === true)))
  ipcMain.handle('plugins.catalogInspect', (_e, a: unknown) => plugins.catalogInspect(a as Parameters<typeof plugins.catalogInspect>[0]))
  ipcMain.handle('plugins.catalogConfigure', (_e, a: unknown) => plugins.catalogConfigure(a as Parameters<typeof plugins.catalogConfigure>[0]))
  // PE-D part 2b: auto-update on or off; the list watch reads the row after
  ipcMain.handle('plugins.autoUpdate', (_e, id: unknown, on: unknown) => afterChange(plugins.autoUpdate(id as string, on === true)))
  // PE-E part 1: what is being installed, and a person's cancel of it
  ipcMain.handle('plugins.progress', () => plugins.progress())
  ipcMain.handle('plugins.cancel', (_e, id: unknown) => plugins.cancel(id as string))
  ipcMain.handle('plugins.catalogInstall', (_e, a: unknown) => {
    const id = (a as { id?: unknown } | null)?.id
    if (typeof id === 'string') panelGuests.forget(id)
    return afterChange(typeof id === 'string' ? panelGuests.hold(id, plugins.catalogInstall(a as Parameters<typeof plugins.catalogInstall>[0])) : plugins.catalogInstall(a as Parameters<typeof plugins.catalogInstall>[0]))
  })
  // Safe Mode's panels close by the list it changes: once the Host agreed, the list watch finds no plugin and the panel
  // guests forget every one (final review m19)
  ipcMain.handle('plugins.safeMode', (_e, on: unknown) => afterChange(plugins.safeMode(on === true)))
  ipcMain.handle('plugins.settings', (_e, id: unknown) => plugins.settings(id as string))
  ipcMain.handle('plugins.grants', (_e, id: unknown) => plugins.grants(id as string))
  ipcMain.handle('plugins.revoke', (_e, id: unknown, what: unknown) => plugins.revoke(id as string, what as Parameters<typeof plugins.revoke>[1]))
  ipcMain.handle('plugins.configure', (_e, id: unknown, set: unknown, unset: unknown) =>
    plugins.configure(id as string, set as Record<string, string | boolean>, unset as string[])
  )
  // The Jobs view's "+ From a source" (plugin Phase 4c): the Host's job sources as the app. The Host checks every
  // argument; a value of the wrong type is its refusal to give.
  const sources = createSourcesRoute({ call: (m) => orchCall(m), projectRoot: (p) => repoPathOf(core.worktrees.list(), p) })
  ipcMain.handle('sources.list', () => sources.list())
  ipcMain.handle('sources.items', (_e, a: unknown) => sources.items(a as Parameters<typeof sources.items>[0]))
  ipcMain.handle('sources.show', (_e, a: unknown) => sources.show(a as Parameters<typeof sources.show>[0]))
  ipcMain.handle('sources.create', (_e, a: unknown) => sources.create(a as Parameters<typeof sources.create>[0]))
  // Settings › Remote Runtimes and the Jobs view's selectors (remote runtime design Phase 6). A runtime id that is not a
  // string names nothing; every answer is the client's or the registry's own, never a local fallback.
  ipcMain.handle('remote.list', () => remoteRuntimes.list())
  // The connect card's request (remote workspace screens design §1.1), checked in main before the CLI sees it
  ipcMain.handle('remote.add', (_e, req: unknown) => remoteRuntimes.add(req))
  ipcMain.handle('remote.remove', (_e, runtimeId: unknown) =>
    typeof runtimeId === 'string' ? remoteRuntimes.remove(runtimeId) : { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  ipcMain.handle('remote.ping', async (_e, runtimeId: unknown) => {
    if (typeof runtimeId !== 'string') return { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
    const c = await remoteRuntimes.client(runtimeId)
    return 'code' in c ? { ok: false, code: c.code, message: c.message } : c.ping()
  })
  // R3 gap 2: "켜기", the server's Astera turned on over its SSH route; refused for a pairing without SSH or full control
  // (`remote.start` is this computer's own Remote; this one is a paired server's)
  ipcMain.handle('remote.startServer', async (_e, runtimeId: unknown) => {
    if (typeof runtimeId !== 'string') return { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
    return remoteRuntimes.start(runtimeId)
  })
  // Remote status design §7.10: "Astera 끄기", the Runtime's own shutdown run over its SSH route; refused as 켜기 is
  ipcMain.handle('remote.shutdownServer', (_e, runtimeId: unknown) =>
    typeof runtimeId === 'string' ? remoteRuntimes.shutdown(runtimeId) : { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  // A Runtime's logs and its diagnostic file (remote logs and diagnosis design §5.6, §5.7). The renderer never holds the file
  const remoteDiagnostics = createRemoteDiagnostics({
    command: (runtimeId, cmd, args) => (isLocalRuntime(runtimeId) ? Promise.resolve({ status: 404, body: { code: 'RUNTIME_NOT_FOUND', error: 'this computer is not a remote Runtime' } }) : orchRouter.command('', cmd, args, runtimeId)),
    isOff: (runtimeId) => remoteRuntimes.isOff(runtimeId),
    ssh: (runtimeId, args, o) => remoteRuntimes.askOverSsh(runtimeId, args, o)
  })
  ipcMain.handle('remote.logs', (_e, runtimeId: unknown) =>
    typeof runtimeId === 'string' ? remoteDiagnostics.logs(runtimeId) : { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  ipcMain.handle('remote.log', (_e, runtimeId: unknown, ask: unknown) => {
    const a = ask as { name?: unknown; before?: unknown; after?: unknown } | null
    if (typeof runtimeId !== 'string' || typeof a?.name !== 'string') return { ok: false, code: 'INVALID_ARGUMENTS', message: 'a log is asked for by a runtime id and a name' }
    return remoteDiagnostics.log(runtimeId, { name: a.name, ...(typeof a.before === 'string' ? { before: a.before } : {}), ...(typeof a.after === 'string' ? { after: a.after } : {}) })
  })
  ipcMain.handle('remote.saveDiagnostics', (_e, runtimeId: unknown, o: unknown) => {
    if (typeof runtimeId !== 'string') throw new Error('a runtime id is a string')
    const allLogs = (o as { allLogs?: unknown } | null)?.allLogs === true
    return serverDownloads.save({
      runtimeId,
      name: diagnosticsName(new Date()),
      make: async () => {
        const r = await remoteDiagnostics.bytes(runtimeId, { allLogs })
        if (r.ok) return r.value
        throw Object.assign(new Error(r.message), { reason: r.code === 'RUNTIME_OFFLINE' || r.code === 'REMOTE_TIMEOUT' ? 'offline' : 'failed' })
      }
    })
  })
  // Remote status design §7.8: this computer leaves a Runtime on purpose and comes back; nothing on the Runtime stops
  ipcMain.handle('remote.disconnect', (_e, runtimeId: unknown) =>
    typeof runtimeId === 'string' ? remoteRuntimes.disconnect(runtimeId) : { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  ipcMain.handle('remote.reconnect', (_e, runtimeId: unknown) =>
    typeof runtimeId === 'string' ? remoteRuntimes.reconnect(runtimeId) : { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  ipcMain.handle('remote.projects', async (_e, runtimeId: unknown) => {
    if (typeof runtimeId !== 'string') return null
    const c = await remoteRuntimes.client(runtimeId)
    return 'code' in c ? null : c.projects()
  })
  // A Runtime's report and the expected list (remote governance design §5.4, §6.1, §10.1): read when Settings asks, at
  // most every five minutes per Runtime unless refreshed. Never on a timer.
  ipcMain.handle('remote.detail', (_e, runtimeId: unknown, refresh?: unknown) =>
    typeof runtimeId === 'string' ? remoteRuntimes.detail(runtimeId, { refresh: refresh === true }) : { code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
  )
  ipcMain.handle('remote.readReports', () => remoteRuntimes.readReports())
  ipcMain.handle('remote.expect', (_e, runtimeId: unknown, add: unknown, remove: unknown) => {
    if (typeof runtimeId !== 'string') return { ok: false, code: 'RUNTIME_NOT_FOUND', message: 'a runtime id is a string' }
    const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === 'string')
    if (!ids(add) || !ids(remove)) return { ok: false, code: 'INVALID_ARGUMENTS', message: 'add and remove are lists of extension ids' }
    return remoteRuntimes.expect(runtimeId, add, remove)
  })
  // This computer as a Runtime, switched from Settings (thisMachineControl.ts): the CLI's own runtime commands, on this
  // profile's settings and identity and its Host. A person's clicks: never an agent session.
  const thisMachineDeps: ThisMachineDeps = {
    readSettings: () => readRemoteSettings(app.getPath('userData')),
    writeSettings: (p) => writeRemoteSettings(app.getPath('userData'), p),
    ensureIdentity: (san) =>
      loadOrCreateIdentity(openSecretStore({ dir: path.join(app.getPath('userData'), 'remote'), profileDir: app.getPath('userData') }), {
        displayName: os.hostname(),
        ...(san === '0.0.0.0' || san === '::' ? {} : { san })
      }),
    loadIdentity: () => loadIdentity(openSecretStore({ dir: path.join(app.getPath('userData'), 'remote'), profileDir: app.getPath('userData') })),
    call: async (cmd, args, o) => {
      const r = await orchCall({ cmd, args, sessionId: '', ...o })
      return { status: r.status, body: r.body }
    },
    interfaces: () => os.networkInterfaces(),
    hostname: () => os.hostname()
  }
  const thisMachine = createThisMachineControl(thisMachineDeps)
  ipcMain.handle('remote.addresses', () => thisMachine.addresses())
  ipcMain.handle('remote.start', (_e, listen: unknown) => thisMachine.start(listen))
  ipcMain.handle('remote.stop', () => thisMachine.stop())
  ipcMain.handle('remote.pair', (_e, o: unknown) => thisMachine.pair(o))
  ipcMain.handle('remote.revoke', (_e, id: unknown) => thisMachine.revoke(id))
  // Settings › Phones (Mobile M1 design §11), on the same settings, identity and Host. A person's clicks, as above.
  const phones = createPhonesControl(thisMachineDeps)
  ipcMain.handle('phones.shown', () => phonesShown({ env: process.env, packaged: app.isPackaged }))
  ipcMain.handle('phones.status', () => phones.status())
  ipcMain.handle('phones.on', (_e, listen?: unknown) => phones.on(listen))
  ipcMain.handle('phones.off', () => phones.off())
  ipcMain.handle('phones.offer', () => phones.offer())
  ipcMain.handle('phones.offerWait', (_e, id: unknown, seen: unknown) => phones.offerWait(id, seen))
  ipcMain.handle('phones.cancel', (_e, id: unknown) => phones.cancel(id))
  ipcMain.handle('phones.answer', (_e, a: unknown) => phones.answer(a))
  ipcMain.handle('phones.set', (_e, id: unknown, to: unknown) => phones.set(id, to))
  ipcMain.handle('phones.revoke', (_e, id: unknown) => phones.revoke(id))
  // This computer as a Runtime: the local Host's own answer (runtime-status), or null when it cannot say.
  ipcMain.handle('remote.thisMachine', async () => {
    try {
      const r = await orchCall({ cmd: 'runtime-status', args: {}, sessionId: '' })
      return r.status === 200 ? r.body : null
    } catch {
      return null
    }
  })
  ipcMain.handle('orch.runDetail', (_e, projectPath: string, runId: string, opts?: { journalPages?: unknown }, runtimeId?: string) =>
    orchRouter.runDetail(projectPath, runId, opts, runtimeId)
  )
  ipcMain.handle('orch.completion', (_e, projectPath: string, runId: string, taskId: string, runtimeId?: string) =>
    orchRouter.completion(projectPath, runId, taskId, runtimeId)
  )
  // The Problems list (spec W5): what this project's Jobs' completion found, read from the state main holds, behind the
  // files path guard; LSP, build, lint and test producers join `producers` later (main/problems.ts).
  const problems = createProblems({
    producers: [
      completionProducer({
        state: () => orch?.deps.getState() ?? null,
        runIdsOf: (p) => {
          const s = orch?.deps.getState()
          return s ? idsOfProject(s, repoPathOf(core.worktrees.list(), p), core.worktrees.list()) : new Set<string>()
        },
        stat: statMtime
      }),
      // A person's failed tests (Phase 3 Part 2), from the configurations the project still has
      testProducer({
        results: (p) => testResults.load(p, testConfigsOf(p)),
        stat: statMtime
      }),
      // The language servers' problems for the open files (Phase 3 Part 3), while their switch is on
      lspProducer({
        files: (p) => (core.appSettings.getWorkspaceFeatures().languageServers ? lspView.files(p) : []),
        servers: () => (core.appSettings.getWorkspaceFeatures().languageServers ? lspView.servers() : []),
        stat: statMtime
      })
    ],
    allowedRoot: assertAllowedPath,
    log: orchLog
  })
  ipcMain.handle('problems.list', (_e, project: unknown) => problems(project))
  ipcMain.handle('orch.command', (_e, projectPath: string, cmd: string, args: Record<string, unknown>, runtimeId?: string) =>
    orchRouter.command(projectPath, cmd, args, runtimeId)
  )
  // A Task's video or image on another computer (mobile outputs design §6), for the viewer and a download: asked of its
  // Run's Runtime, or, for a Run here whose Task ran elsewhere, of this computer's Host, which has the link there. Never a
  // file of this computer: those are the local reader's, behind its allowlist
  const taskMedia = (runtimeId: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> =>
    !isLocalRuntime(runtimeId)
      ? orchRouter.command('', 'tasks-media-chunk', args, runtimeId)
      : orch && mediaIsAway(orch.deps.getState(), 'tasks-media-chunk', args)
        ? hostComputers('tasks-media-chunk', args)
        : Promise.resolve({ status: 404, body: { code: 'FILE_NOT_FOUND', error: 'no Task of this computer has its files on another one by that name' } })
  ipcMain.handle('media.task', (_e, runtimeId: unknown, args: unknown) => {
    if (typeof runtimeId !== 'string' || typeof args !== 'object' || args === null) throw new Error('a look at a Task’s file names its Run’s computer and the file')
    return taskMedia(runtimeId, args as Record<string, unknown>)
  })
  // Server file downloads (server file operations design): main asks where, downloads in checked pieces over the
  // Runtime's link and sends the strip its rows; quitting cancels them (index.ts)
  const serverDownloads = createServerDownloads({
    call: (runtimeId, cmd, args) => (cmd === 'tasks-media-chunk' ? taskMedia(runtimeId, args) : orchRouter.command('', cmd, args, runtimeId)),
    askDest: async (p) => {
      // Linux's dialog asks before replacing only when told to; the others always ask
      const r = await dialog.showSaveDialog(win, { defaultPath: p, properties: ['showOverwriteConfirmation'] })
      return r.canceled || !r.filePath ? null : r.filePath
    },
    downloadsDir: () => app.getPath('downloads'),
    send: (r) => send('serverFiles:progress', r),
    reveal: (p) => shell.showItemInFolder(p)
  })
  registerServerDownloads(serverDownloads)
  // A remote video or image plays through the same call (remote render and outputs design §7.3): the media scheme's
  // remote reader asks the file's Runtime for pieces with `files-chunk`. Never this computer's own Host (A2): the
  // router runs a call for `local` here, and this computer's files are the local reader's, behind its allowlist.
  registerRemoteMediaCall((runtimeId, cmd, args) =>
    cmd === 'tasks-media-chunk'
      ? taskMedia(runtimeId, args)
      : isLocalRuntime(runtimeId)
        ? Promise.resolve({ status: 404, body: { code: 'RUNTIME_NOT_FOUND', error: 'this computer is not a remote Runtime' } })
        : orchRouter.command('', cmd, args, runtimeId)
  )
  ipcMain.handle('serverFiles.download', (_e, a: unknown) => serverDownloads.download(a as Parameters<typeof serverDownloads.download>[0]))
  ipcMain.handle('serverFiles.cancel', (_e, id: unknown) => {
    if (typeof id === 'string') serverDownloads.cancel(id)
  })
  ipcMain.handle('serverFiles.reveal', (_e, id: unknown) => {
    if (typeof id === 'string') serverDownloads.reveal(id)
  })
  // The way out, the same as files.unwatch and git.unwatch: the Jobs view unmounts on a rail toggle,
  // and without this main goes on folding a snapshot and sending it to nobody on every orchestration
  // write. The bump is what makes this win against a list that is still awaiting its path check —
  // otherwise that list lands afterwards and re-arms what was just turned off.
  ipcMain.handle('orch.unwatch', () => {
    orchRequest++
    orchPushes.unwatch()
  })

  // How It Works: understanding.json persistence. Unlike OrchestrationStore above (built inside
  // bootOrch, which only runs if the server comes up), this has nothing to do with agent
  // orchestration — a project's stored explanation must be readable even on a start where the server
  // failed. So it is constructed here, unconditionally, at the same scope as assertAllowedPath
  // (needed by the handler below) rather than beside OrchestrationStore.
  const understandingFile = path.join(app.getPath('userData'), 'understanding.json')
  // Write-gated: closed the moment a greeting says the Host writes How It Works (appUnderstanding below).
  const understanding = new AppUnderstandingStore(understandingFile)
  // registerIpc is synchronous, so this cannot be awaited here — the handler below awaits it instead,
  // which keeps the handler itself registered on every startup while still never serving before load
  // has actually finished.
  // The .catch is not decoration. Today load() resolves on every path and orchLog cannot throw, but
  // both are unverified invariants — and if either breaks, every later `await understandingLoaded`
  // rejects forever (the screen goes permanently blank with no explanation) and the first rejection
  // becomes an unhandled rejection in main, which nothing here listens for. Same shape as the queue
  // freeze this branch already fixed in the store: one failure must not poison everything after it.
  const understandingLoaded = understanding
    .load()
    .then((loaded) => {
      if (loaded.recovered)
        orchLog('failed to read or parse understanding.json — kept the .bak and started from an empty state')
    })
    .catch((e) => orchLog(`understanding.json load failed: ${String(e)}`))
  /** **키를 원 저장소로 접는다.** 워크트리에서 도는 세션의 "프로젝트"는 그 워크트리가 아니라
   *  원 저장소다(설계 D1) — 그렇지 않으면 Job 이 워크트리에서 한 일이 원 저장소의 설명에 닿지
   *  않고, 렌더러가 보내는 키(탭에 따라 워크트리이거나 저장소다)와 파이프라인이 저장하는 키가
   *  갈린다. orchestration 이 이미 같은 답을 쓰고 있어(orch.list) 네 번째 정규화가 아니다. */
  const understandingKeyOf = (projectPath: string): string =>
    repoPathOf(core.worktrees.list(), projectPath)
  ipcMain.handle('understanding.get', async (_e, projectPath: string) => {
    // orch.list 와 같은 검사 — 경로가 무엇이 돌아올지를 정한다
    await assertAllowedPath(projectPath)
    await understandingLoaded
    // undefined 가 아니라 null 로 넘긴다 — structured clone 에서 undefined 는 구별되는 값으로 살아남지 않는다
    return appUnderstanding.get(understandingKeyOf(projectPath))
  })

  /** 작업 단위가 닫히면 그것을 설명으로 옮기는 층. **수집기와 따로 세운다** — 수집기는 하류가
   *  무엇을 하는지 모르고, 이쪽은 수집기가 어떻게 Unit 을 찾는지 모른다. */
  const understandingPipeline = new UnderstandingPipeline({
    store: understanding,
    // The Credentials list: the agent writing a record is started in the project, so it loses what a session there would
    hiding: core.sessions.hiding,
    accountOf: (id) => {
      try {
        return core.accounts.get(id)
      } catch {
        // 계정이 지워졌다 — 고르지 않은 것과 같이 다룬다(pipeline 의 agentContext)
        return null
      }
    },
    descriptors: core.descriptors,
    generator: () => core.appSettings.getGenerator(),
    // The write-up is read next to the app's own text, so it is written in the app's language.
    // Read per record, not captured: core.lang changes when the user changes the setting.
    lang: () => core.lang,
    now: () => new Date().toISOString(),
    // Commit subjects in the unit's range — material for the write-up. readRange is the same reader
    // the collector uses for git provenance, so there is no second way to ask this question.
    // A range git could not read (null) gives no material — the record is still written, just without
    // commit subjects, which is what the pipeline already does when this reader throws.
    readCommits: async (root, from, to) => (from && to ? ((await readRange(root, from, to))?.subjects ?? []) : []),
    // 배경 재생성이 끝났다고 화면에 알린다. **접힌 키를 그대로 실어 보낸다** — 렌더러는 그 접기를
    // 모르므로(워크트리 세션이면 원 저장소의 키다) 값을 비교하지 않고 다시 읽기만 한다.
    // 그쪽 주석이 그 이유를 적고 있다.
    onChanged: (root) => send('understanding:changed', root),
    log: orchLog
  })

  /** The last greeting's answer: whether that Host writes How It Works (E1 §2). null before any greeting.
   *  Set at every handshake (hostClient.onConnect below) and kept across a dropped socket, as appJournal
   *  keeps its own (P8). */
  let hostWritesUnderstanding: boolean | null = null
  /** Who writes understanding.json: this app's store and pipeline above, or, in front of a Host that
   *  announces `understanding`, the Host, which this app then reads and hands its units and regenerates. */
  const appUnderstanding = createAppUnderstanding({
    localStore: understanding,
    localPipeline: understandingPipeline,
    hostAnnounces: () => hostWritesUnderstanding,
    orchCall: (cmd, args) => orchCall({ cmd, args, sessionId: '' }),
    // Kept while the file is unchanged (audit U-3): a reader read and parsed the whole store on every get.
    readFile: cachedByStamp(understandingFile, () => readUnderstandingFile(understandingFile)),
    notify: (root) => send('understanding:changed', root),
    log: orchLog
  })

  ipcMain.handle('understanding.regenerate', async (_e, projectPath: string, recordId: string) => {
    await assertAllowedPath(projectPath)
    if (typeof recordId !== 'string' || recordId === '')
      throw new Error(`INVALID_RECORD_ID: ${String(recordId)}`)
    await understandingLoaded
    await appUnderstanding.regenerate(understandingKeyOf(projectPath), recordId)
  })

  // Work Unit detection: workUnits.json persistence, and the collector that fills it. Built here for
  // exactly the reason the understanding store above is — this has nothing to do with agent
  // orchestration, so it must not go inside bootOrch, which only runs if the server comes up.
  // **Built unconditionally, started conditionally**: the object
  // always exists, so every trigger site (session data, session exit, history updates, the git
  // watcher) can call it on a default install, and it is start() that the work unit toggle gates.
  // Those trigger sites appear earlier in this function than this declaration and close over it;
  // registerIpc is synchronous, so none of them can run before this line has executed.
  // Write-gated, closed until this app is the writer, and loaded only then (appWorkUnits below): in
  // front of a Host that announces `work-units` the Host writes the file and this app only reads it.
  const workUnitsFile = path.join(app.getPath('userData'), 'workUnits.json')
  const workUnits = new AppWorkUnitStore(workUnitsFile)

  /** 수집기가 이번에 볼 세션들. **수집기는 세션을 스스로 찾지 않는다** — 어느 세션이 어느 파일을
   *  쓰는지는 이 파일만 아는 일이고(tabResumeTextFor 가 같은 값을 같은 방식으로 얻는다), 그것을
   *  수집기 안으로 끌고 오면 수집기가 electron 하네스 없이는 테스트되지 않는다.
   *
   *  계정이 사라진 세션은 건너뛴다 — provider 를 못 가리면 **어느 파일을 읽을지** 자체를 정할 수
   *  없고, 틀린 파일을 읽느니 그 세션을 안 보는 편이 낫다(tabResumeTextFor 의 같은 판단). */
  const workUnitSessions = async (): Promise<CollectorSession[]> => {
    const out: CollectorSession[] = []
    for (const s of core.sessions.list()) {
      if (s.status === 'exited') continue
      let account: Account
      try {
        account = core.accounts.get(s.accountId)
      } catch {
        // 이 건너뜀은 seed 의 transcriptPath-null 건너뜀과 **다르다**: 그쪽은 세션이 목록에 남아
        // startAtEnd 의 보호를 받지만, 여기서 거른 세션은 목록에서 아예 사라져 나중에 나타나면
        // 커서 없는 새 세션으로 읽힌다. 오늘은 도달 불가능하다 — 사용 중인 계정은 지울 수 없다
        // (accounts.remove 의 사용 중 검사). 이 catch 는 그 불변식이 깨지는 날을 위한 것이 아니라
        // get 이 던지는 API 라서 있다.
        continue
      }
      out.push({
        sessionId: s.id,
        projectPath: s.cwd,
        // **codex 쪽은 두 곳에 묻는다.** `codexRolling` 은 사용자가 **계정 굴리기를 켠** 세션만
        // 등록한다(spawn 의 `rollAccountIds.length >= 1` 가드) — 평범한 codex 세션은 거기 없어서
        // 경로가 null 이 되고, 그러면 수집기가 읽을 파일 자체를 못 받아 Unit 이 하나도 생기지
        // 않는다. `codexRollout` 은 **모든** codex 세션을 등록하므로(사용량 칩이 그것을 요구한다)
        // 그쪽이 기본이고, 굴리는 세션은 굴리기 쪽이 먼저 답한다 — 굴린 직후에는 그쪽이 새 파일을
        // 먼저 안다(attachRollout 이 넘겨받은 경로를 그 자리에서 채운다).
        transcriptPath:
          providerOf(account) === 'codex'
            ? (codexRolling?.rolloutPathFor(s.id) ?? codexRollout?.rolloutPathFor(s.id) ?? null)
            : extractStatusLineSession(await core.statusLinePayload(s.id)).transcriptPath,
        // 유휴 신호를 믿을 수 있는가. orchIsBusy 가 같은 값을 같은 자리에서 읽는다 — codex 는 false 이고,
        // 그 세션의 Unit 은 새 사용자 메시지나 세션 종료로만 닫힌다(설계 §6).
        idleSignalTrusted: descriptorOf(core.descriptors, account).busyTitleReliable
      })
    }
    return out
  }

  // 자기 참조다: pendingGitOps 는 workUnitCollector 자신의 등록 목록을 그대로 돌려준다
  // (beginGitOperation/endGitOperation 이 채운다). 안전한 이유는 이 화살표 함수가 생성자 안에서
  // 부르는 것이 아니라 나중에(gitRound 가 돌 때) 불리기 때문이다 — 그때는 아래 const 가 이미 잡혀 있다.
  const workUnitCollector: WorkUnitCollector = new WorkUnitCollector({
    store: workUnits,
    listSessions: workUnitSessions,
    git: { readRef: readGitRef, isAncestor: isAncestorOf, changedFiles: readChangedFiles, readRange, rangeFiles: readRangeFiles, headSteps: readHeadSteps },
    now: () => Date.now(),
    pendingGitOps: () => workUnitCollector.getPendingGitOps(),
    hostMerges: () => readHostMerges(hostMergesPathIn(app.getPath('userData'))),
    // **수집기가 자기 `.git` 감시자를 갖는다.** 아래(git.watch)의 감시자는 탐색기의 것이고,
    // 탐색기 패널이 떠 있을 때만 산다 — 렌더러의 useGitStatus 가 언마운트에서 git.unwatch 를
    // 부르므로, 사이드바를 Jobs 로 바꾸면 수집기는 git 이벤트를 하나도 받지 못했다. 트랜스크립트
    // 쪽(core.history 의 HistoryIndex)이 창이 뜬 뒤 계속 보는 것과 나란한 상시 방아쇠가 되도록,
    // 수명이 수집기의 start()/stop() 에 걸린 감시자를 프로젝트마다 하나씩 여기서 만들어 준다.
    // 무엇을 볼지·언제 닫을지는 수집기가 정한다(그쪽의 syncWatchers).
    watchGit: async (projectPath) => {
      // **아직 저장소가 아니면 null 이다.** GitWatcher 는 이 경우 던지지 않고 조용히 아무것도 보지
      // 않으므로, 그대로 자리를 잡으면 그 프로젝트에서 나중에 git init 을 해도 토글이나 앱을 다시
      // 돌리기 전까지 영영 감시되지 않는다. null 을 돌려주면 수집기가 자리를 비워 두고 다음 회차에
      // 다시 묻는다 (그쪽의 syncWatchers).
      if ((await gitDir(projectPath)) === null) return null
      const w = new GitWatcher(() => workUnitCollector.onGitChanged(), orchLog)
      await w.watch(projectPath)
      return () => w.close()
    },
    // Hands a closed unit to the explanation pipeline. **Folds the key to the origin repo** — same
    // reason as understandingKeyOf's own comment (a worktree session's "project" is the origin repo,
    // not the worktree).
    onUnitClosed: (projectPath, unit) => {
      void appUnderstanding.onUnitClosed(understandingKeyOf(projectPath), unit)
    },
    // The open-task section's redraw trigger. **Not folded** — same reason as the sessionTasks.*
    // handlers just below (their own comment has the full story): workUnits.json is keyed by the raw
    // session cwd, not the origin-repo fold understanding.json uses, so this has to name the same key
    // the renderer's own sessionTasks.list call used, unfolded, or the two would agree on nothing.
    onTasksChanged: (projectPath) => send('sessionTasks:changed', projectPath),
    // Spec §5.4 — the same question server.ts asks before accepting session-task-*: is this
    // session's work already going to be recorded by a Run, at some level, when that Run finishes?
    inRun: (sessionId) => {
      if (!orch) return false
      const st = orch.deps.getState()
      if (st.dispatches.some((d) => d.sessionId === sessionId)) return true
      return st.runs.some(
        (r) => r.coordinatorSessionId === sessionId && outcomeOf(st, r.id) === 'running'
      )
    },
    // Fire-and-forget only. This runs from inside the collector's own serial promise chain
    // (collector.ts's applyGoalSignal), so it must stay a plain, synchronous `send` — awaiting
    // anything here, or calling back into another collector declaration, would deadlock on that
    // same chain.
    onGoalIgnored: ({ projectPath, blockingUnitId }) =>
      send('sessionTasks:goalIgnored', { projectPath, blockingUnitId }),
    log: orchLog
  })
  /** Who writes workUnits.json (E2 §3, §6): this app's store and collector above, or, in front of a Host
   *  that announces `work-units`, the Host, which this app then reads and hands its presses, forks and
   *  toggle. **The collector starts only once that is decided** (a greeting, or the startup chain settling
   *  with no Host): started earlier, its seed would interrupt every unit a Host session opened. The load
   *  waits for the decision too, and the start for the load (토글이 꺼져 있으면 시작하지 않는다), so a
   *  late load never overwrites what the collector wrote. */
  const appWorkUnits = createAppWorkUnits({
    store: workUnits,
    collector: workUnitCollector,
    tracking: () => core.appSettings.getWorkUnitTrackingEnabled(),
    orchCall: (cmd, args) => orchCall({ cmd, args, sessionId: '' }),
    // Kept while the file is unchanged (audit U-3): a reader read and parsed the whole store on every list.
    readFile: cachedByStamp(workUnitsFile, () => readWorkUnitsFile(workUnitsFile)),
    notify: (root) => send('sessionTasks:changed', root),
    goalIgnored: (info) => send('sessionTasks:goalIgnored', info),
    log: orchLog
  })
  // Settles on every path out of the startup chain; null is the one where no Host ever answered. A
  // greeting before it has decided already, and this does nothing then.
  void hostSessionsTakenBack.then((taken) => appWorkUnits.onStartupSettled(taken === null))
  // 이어받기 알림을 배선에 넘긴다. **토글과 무관하게 항상 넘긴다** — `onTabResumeReady` 와
  // 같은 이유다: 꺼져 있을 때 아무 일도 하지 않는 것은 알림 자신의 계약이고, 부르는 쪽이 토글을
  // 다시 묻게 하면 그 판정이 두 곳으로 갈라진다. A roll this app made itself goes to a work-units
  // Host as work-units-fork, as a history resume does.
  onWorkUnitForkReady?.((sessionId, transcriptPath, oldSessionId, hostRoll) =>
    appWorkUnits.fork(sessionId, transcriptPath, oldSessionId, hostRoll)
  )

  // The How It Works screen's open-task section. Same shape as understanding.get: assertAllowedPath
  // first (the path decides which project's tasks come back), then the collector call.
  //
  // **Passed through, not folded.** `understanding.json` is keyed by the project folded to the
  // origin repo (understandingKeyOf, design D1) — but `workUnits.json` is not: `workUnitSessions`
  // above builds every `CollectorSession` with `projectPath: s.cwd` verbatim, and nothing in
  // collector.ts folds it afterwards (`stateOf`/`persist` store and read back whatever key they are
  // handed — collector.test.ts's `completeTaskById`/`listOpen` calls pin exactly that). So these two
  // stores live in genuinely different key spaces, and folding here would ask the *other* store's
  // key of *this* one, which holds nothing under it.
  //
  // **What this leaves imperfect:** a worktree session's open task is visible only in that
  // worktree's own tab, not under the origin repository's tab — unlike a finished record, which
  // (via the fold above) shows up under the origin repo no matter which tab produced it. That
  // asymmetry is real and already exists for work-unit state generally; it is parked for a later
  // plan (docs/2026-08-30-understanding-generation-conformance.md), not something to fix here.
  //
  // In front of a work-units Host the list is read from the file it writes and the presses go to it
  // (appWorkUnits). The row can already be gone by the time a [완료] lands — the goal-ignored toast's
  // own [완료] action (App.tsx) does not auto-dismiss, so it can outlive the row it names — and that is
  // answered as success in both modes (appWorkUnits' `completed` has the full reasoning).
  ipcMain.handle('sessionTasks.list', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    return appWorkUnits.list(projectPath)
  })
  ipcMain.handle('sessionTasks.complete', async (_e, projectPath: string, id: string) => {
    await assertAllowedPath(projectPath)
    return appWorkUnits.complete(projectPath, id)
  })
  ipcMain.handle('sessionTasks.cancel', async (_e, projectPath: string, id: string) => {
    await assertAllowedPath(projectPath)
    await appWorkUnits.cancel(projectPath, id)
  })

  // The detected JDKs. There is no path argument, so this is not subject to assertAllowedPath — the scan
  // only looks at conventional directories (Program Files and friends) and PATH.
  ipcMain.handle('run.listJdks', async () => listJdks())

  // The detected Python interpreters for this project (its venv plus whatever is on PATH). Unlike
  // listJdks this does take a path — venv candidates live inside the project — so it is subject to
  // assertAllowedPath.
  ipcMain.handle('run.listPythonInterpreters', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    return listPythonInterpreters(projectPath)
  })

  // The service names in this project's compose file, for the compose form's services field hint.
  // Takes a path (the compose file lives inside the project), so it goes through assertAllowedPath.
  ipcMain.handle('run.listComposeServices', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    return listComposeServices(projectPath)
  })

  // The .csproj/.fsproj/.sln files in this project, for the dotnet form's project Select. Takes a path
  // (they live inside the project), so it goes through assertAllowedPath like the two above.
  ipcMain.handle('run.listDotnetProjects', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    return listDotnetProjects(projectPath)
  })

  /** Plan a launch and run it. Both ▶ (run.start) and running a file from the tree (run.runFile) go
   *  through here, so a file's configuration honours a before-launch chain exactly as any other does.
   *  Resolves with the run the panel should open on — the chain's first step. */
  // `append` is added to the root configuration's own command only: a rerun of its failures (Phase 3 Part 2, tests.rerun),
  // which `onRoot` hears the root's own run of, whenever a before-launch chain gets to it (final review I1)
  const startChain = async (projectPath: string, configId: string, append = '', onRoot?: (root: RunStatus) => void): Promise<RunStatus> => {
    const tr = (key: string, params?: Record<string, string | number>): string =>
      t(core.lang, key as MessageKey, params)
    // The plan and every step's command, before anything starts: a chain with a broken step must not
    // leave the steps before it already running (core/run/prepare.ts).
    const { plan, prepared, projectName } = await prepareLaunch({
      projectPath,
      rootId: configId,
      stored: core.runConfig.get(projectPath),
      assertAllowedPath,
      t: tr
    })
    return executeLaunch(plan, {
      // What ▶ means for this configuration right now — restart its live run, or start another
      // (core/run/instances.ts). Evaluated when the step runs, not when the plan was made.
      startOne: async (stepId) => {
        const step = prepared.get(stepId)
        if (!step) throw new Error(`NO_CONFIG: ${stepId}`)
        const opts = { projectPath, projectName, config: step.config, command: stepId === configId && append !== '' ? `${step.command}${append}` : step.command }
        const decision = decideStart(core.run.listByProject(projectPath), step.config)
        const started = decision.action === 'restart' ? await core.run.restart(decision.runId, opts) : core.run.start(opts)
        if (stepId === configId) onRoot?.(started)
        return started
      },
      whenExited: (runId) => core.run.whenExited(runId),
      onFocus: (status) => send('run:focus', { runId: status.runId, projectPath: status.projectPath }),
      onFailed: (stepId, detail) =>
        send('run:launchFailed', {
          message: tr('run.start.stepFailed', { name: prepared.get(stepId)?.config.name ?? stepId, detail }),
          projectPath
        })
    })
  }

  ipcMain.handle('run.start', async (_e, projectPath: string, configId: string) => {
    await assertAllowedPath(projectPath)
    return startChain(projectPath, configId)
  })

  // A configuration run again from the Tests tab (Phase 3 Part 2): whole, or only what failed, which main works out from
  // the stored result and the configuration (core/tests/rerun.ts), never from text the renderer sends
  ipcMain.handle('tests.rerun', async (_e, projectPath: string, configId: string, failuresOnly: boolean) => {
    await assertAllowedPath(projectPath)
    const stored = core.runConfig.get(projectPath)
    const config = stored.find((c) => c.id === configId)
    if (!config) throw new Error(`NO_CONFIG: ${configId}`)
    let plan: RerunPlan = { append: '', scope: 'all' }
    let base: TestRunResult | undefined
    if (failuresOnly) {
      ;[base] = await testResults.load(projectPath, new Map([[configId, config.name]]))
      if (base) {
        const { files } = await loadRunConfigs({ projectPath, stored, assertAllowedPath })
        plan = rerunArgs(config, base, buildRunContext(files, process.platform))
      } else plan = { append: '', scope: 'all', why: 'not-narrowable' }
    }
    // The mark goes on the root configuration's own run, not on a before-launch step's (final review I1)
    const reran = plan.scope !== 'all' ? base : undefined
    const status = await startChain(projectPath, configId, plan.append, reran ? (root) => rerunBases.set(root.runId, reran) : undefined)
    return { runId: status.runId, scope: plan.scope, ...(plan.why !== undefined ? { why: plan.why } : {}) }
  })

  // Running a file straight from the tree. One call rather than a renderer-composed list: the file
  // explorer does not hold the configuration list, and run.saveConfigs replaces it wholesale, so
  // composing it there would put the reuse and eviction rules in the one place that cannot test them.
  ipcMain.handle('run.runFile', async (_e, projectPath: string, filePath: string) => {
    await assertAllowedPath(projectPath)
    const resolved = path.resolve(filePath)
    await assertAllowedPath(resolved)
    // The same rule resolveRunCwd applies to a configuration's working directory.
    if (!isPathWithin(projectPath, resolved)) throw new Error(t(core.lang, 'run.config.cwdOutsideProject'))
    const relPath = path.relative(projectPath, resolved).split(path.sep).join('/')
    const base = relPath.split('/').pop() ?? relPath

    const stored = core.runConfig.get(projectPath)
    const { configs: merged } = await loadRunConfigs({ projectPath, stored, assertAllowedPath })
    const plan = planFileRun({ merged, stored, relPath, newId: () => `user:${randomUUID()}` })
    if (!plan) throw new Error(t(core.lang, 'run.runFile.notRunnable', { name: base }))

    if (plan.configs) {
      // saveConfigsBatch, not a direct write: it is what refuses a value holding a character cmd.exe
      // interprets, which a path like `C:\my & files\seed.py` really is.
      const saved = await saveConfigsBatch({
        projectPath,
        configs: plan.configs,
        platform: process.platform,
        assertConfigCwd,
        store: core.runConfig
      })
      if (!saved.ok) {
        const first = saved.errors[0]
        // The batch validates every stored configuration, not just the new one, and `kept` comes
        // first — so the offender may be a configuration the user did not touch (a stored cwd is
        // hand-editable on disk and is only re-checked at the next save). The outer sentence names
        // the file they clicked; the detail names whatever actually failed.
        const offender = plan.configs.find((c) => c.id === first.id)?.name ?? base
        throw new Error(
          t(core.lang, 'run.runFile.refused', {
            name: base,
            detail: t(core.lang, `run.manager.reason.${first.reason}` as MessageKey, { name: offender })
          })
        )
      }
    }
    // Both facts, because the caller needs both and only this side knows the second. startChain
    // resolves with the chain's *first* step, which is the run the panel opens on — but that is the
    // configuration's before-launch task when it has one, not the configuration itself. The toolbar's
    // pill has to name what the user asked to run.
    return { run: await startChain(projectPath, plan.configId), configId: plan.configId }
  })

  ipcMain.handle('run.stop', async (_e, runId: string) => {
    // A user stopping a validation run is "could not prove it", not "the work is wrong" — leave the mark
    // so the exit that follows goes to the Gate rather than being settled as a failure
    // (TaskValidator.markStopped). While a Host that drives runs the validation, the mark is its
    // validator's: the stop goes to it as `validation-stop`, which marks and kills, and the app does
    // not kill the run as well (the rules, and the degraded path, are stopRunFromPanel's).
    await stopRunFromPanel({
      runId,
      isValidation: core.run.get(runId)?.validation === true,
      hostDrives: orchHostDrives(),
      askHost: (id) => orchCall({ cmd: 'validation-stop', args: { runId: id }, sessionId: '' }),
      markStopped: (id) => orchValidator?.markStopped(id),
      stop: (id) => core.run.stop(id),
      log: orchLog
    })
  })
  // The run list's ✕. Like run.stop this acts on a run that already exists, so there is no path guard —
  // an unknown id does nothing.
  ipcMain.handle('run.dismiss', async (_e, runId: string) => core.run.dismiss(runId))
  // A run's buffered output, for a panel that mounts after the run started. Same "existing run, no
  // guard" reasoning as run.dismiss.
  // What the batcher holds goes first (final review m2): those chunks are in the buffer handed out here already.
  ipcMain.handle('run.output', async (_e, runId: string) => {
    runBatcher.flush()
    return core.run.recentOutput(runId)
  })
  ipcMain.handle('run.replay', async (_e, runId: string) => core.run.replay(runId))
  // A console link's path, resolved against the run's own working directory and checked before the
  // renderer is told it exists (main/run/resolveLink.ts). A relative target that is not at the cwd is
  // also tried under the usual source roots. No path guard on the arguments themselves: the guard is
  // applied to the resolved path inside, and an unknown run answers null.
  ipcMain.handle('run.resolveLink', async (_e, runId: string, target: string) => {
    const cwd = core.run.cwdOf(runId)
    if (!cwd) return null
    const p = await resolveConsolePath({ cwd, target, stat: (f) => fs.stat(f), assertAllowedPath })
    // A run that writes a screenshot or a clip prints its path too; the link opens the media viewer
    // (App's openLinkedPath), which can load it only once it is on the media allowlist
    if (p && mediaKindOf(p)) mediaAllowlist.add(p)
    return p ? { path: p } : null
  })
  // A session terminal's path link, or a SendUserFile row's path, resolved against the session's (or
  // project terminal's) cwd: the absolute path when a regular file is there, null otherwise
  // (main/run/resolveLink.ts resolveExistingFile says why there is no path guard). The one files.*
  // call without assertAllowedPath — it reads nothing and answers only "a file exists here". A media
  // file it answers is admitted to the media allowlist, which is how the viewer tab may then load it
  // through astera-media://. Since this admits any absolute path the renderer names, the allowlist is
  // defence in depth (it binds content that cannot call window.api), not a boundary against the
  // renderer itself (main/media/allowlist.ts). UNC and device paths are refused before any stat —
  // this runs on hover (resolveExistingFile says why).
  // `sessionId` (a session terminal or a conversation view; absent for a project terminal) adds the
  // agent's current directory as the first base for a relative target: Claude Code prints a
  // SendUserFile path relative to wherever its Bash tool `cd`'d, which the session's statusLine
  // payload names (agentDirOf). That payload is one small JSON file per session, read on each call —
  // cheap enough for hover, and the renderer caches hits and retries misses only every few seconds (half a second for a
  // media name the pointer comes back onto, terminalLinks.ts' lateLink).
  // The id is checked for shape before it is joined into a file name.
  // A session id as this app makes them (randomUUID), checked before it becomes part of a file name
  const SESSION_ID_SHAPE = /^[A-Za-z0-9_-]{1,128}$/
  // `opts.dirs` (a terminal that opens folders, D2 2026-10-14) answers a folder too, as `{ path, dir: true }`; the
  // SendUserFile row asks without it and keeps files only.
  ipcMain.handle('files.resolveLink', async (_e, cwd: unknown, target: unknown, sessionId?: unknown, opts?: unknown) => {
    if (typeof cwd !== 'string' || typeof target !== 'string') return null
    const currentDir =
      typeof sessionId === 'string' && SESSION_ID_SHAPE.test(sessionId) && !path.isAbsolute(target)
        ? agentDirOf(await core.statusLinePayload(sessionId))
        : null
    const dirs = typeof opts === 'object' && opts !== null && (opts as { dirs?: unknown }).dirs === true
    const found = await resolveExistingPath({ cwd, currentDir, target, stat: (f) => fs.stat(f), dirs })
    if (!found) return null
    if (!found.dir && mediaKindOf(found.path)) mediaAllowlist.add(found.path)
    return found
  })
  // A folder a terminal link named, outside the current project, opened in the system file manager (D2): only a path
  // that is a directory now (folderToOpen), never a file, which shell.openPath would run.
  ipcMain.handle('files.openFolder', async (_e, p: unknown) => {
    const folder = await folderToOpen(p, (f) => fs.stat(f))
    if (folder === null) throw new Error(t(core.lang, 'files.openFolder.notFolder'))
    const err = await shell.openPath(folder)
    if (err) throw new Error(err)
  })
  // An image or a video the explorer or a Markdown preview opens (App's openProjectFile): admitted to the media
  // allowlist through the project guard, so a project on a share or in \\wsl$ opens its images too and nothing outside
  // a project is admitted (main/media/admit.ts). null leaves the file to an ordinary file tab.
  ipcMain.handle('files.admitMedia', (_e, p: unknown) =>
    admitProjectMedia(p as string, { assertAllowedPath, stat: (f) => fs.stat(f), allowlist: mediaAllowlist })
  )
  // Whether a saved file tab or a record tab's project folder can come back (spec W3): only inside an opened project,
  // never a stat of a path a stored record names elsewhere (main/projectFileExists.ts).
  ipcMain.handle('files.exists', (_e, p: unknown, kind: unknown) =>
    existsInProject(p, kind, { assertAllowedPath, stat: (f) => fs.stat(f) })
  )
  // The media viewer's own calls. Each is checked against the media allowlist rather than
  // assertAllowedPath: the file was admitted when its link resolved, and it is usually outside every
  // project (an agent's output folder), where the project guard would refuse the very file on screen.
  const assertMedia = (p: unknown): string => {
    if (typeof p !== 'string' || !mediaAllowlist.has(p)) throw new Error(t(core.lang, 'media.error.cannotOpen'))
    return p
  }
  ipcMain.handle('media.stat', async (_e, p: unknown) => {
    try {
      const st = await fs.stat(assertMedia(p))
      return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null
    } catch {
      return null // gone, or never admitted — the viewer says it cannot open the file
    }
  })
  ipcMain.handle('media.openExternal', async (_e, p: unknown) => {
    // shell.openPath answers an error string rather than throwing
    const err = await shell.openPath(assertMedia(p))
    if (err) throw new Error(err)
  })
  ipcMain.handle('media.reveal', async (_e, p: unknown) => {
    shell.showItemInFolder(assertMedia(p))
  })
  ipcMain.on('run.write', (_e, runId: string, data: string) => core.run.write(runId, data))
  ipcMain.on('run.resize', (_e, runId: string, cols: number, rows: number) => core.run.resize(runId, cols, rows))
  // 저장 시점의 cwd 검사 — 규칙과 그 근거는 core/run/prepare.ts 의 resolveRunCwd 를 보라. 그 함수는
  // prepareRun 이 id 로 구성을 찾는 일까지 하므로 저장 경로에서는 쓸 수 없어, 같은 규칙을 여기 따로 둔다.
  const assertConfigCwd = async (projectPath: string, cwd: unknown): Promise<void> => {
    if (cwd === undefined || cwd === null || cwd === '') return
    if (typeof cwd !== 'string') throw new Error(t(core.lang, 'run.config.cwdNotString'))
    const resolved = path.resolve(projectPath, cwd)
    await assertAllowedPath(resolved)
    if (!isPathWithin(projectPath, resolved))
      throw new Error(t(core.lang, 'run.config.cwdOutsideProject'))
  }

  // The Run Configurations dialog's Apply. One batch, one verdict — see core/run/saveConfigs.ts. The
  // project guard is here, as for every other run handler; the per-item checks are inside.
  ipcMain.handle('run.saveConfigs', async (_e, projectPath: string, configs: RunConfig[]) => {
    await assertAllowedPath(projectPath)
    const reporting = [...testConfigsOf(projectPath).keys()]
    const saved = await saveConfigsBatch({ projectPath, configs, platform: process.platform, assertConfigCwd, store: core.runConfig })
    // A configuration removed, or no longer naming a test report, takes its last result with it (final review M6)
    const still = testConfigsOf(projectPath)
    const gone = reporting.filter((id) => !still.has(id))
    if (gone.length > 0) {
      void Promise.all(gone.map((id) => testResults.forget(id)))
        .then(() => {
          problemsPing.touch()
          send('tests:changed', projectPath)
        })
        .catch((err: unknown) => console.error(`test results not forgotten: ${err instanceof Error ? err.message : String(err)}`))
    }
    return saved
  })

  // Project terminals. open and list take a path and so must pass assertAllowedPath — that stops a shell
  // being started at an arbitrary path. write, resize, and close take only an id and are not subject to
  // path validation, and the only valid ids are the ones open returned (anything not in the map is
  // silently ignored).
  ipcMain.handle('terminal.open', async (_e, projectPath: string, cols?: number, rows?: number) => {
    await assertTerminalPath(projectPath)
    return core.terminal.open(projectPath, cols, rows)
  })
  ipcMain.handle('terminal.list', async (_e, projectPath: string) => {
    // What the batcher holds goes first (final review m2): those chunks are in the buffers handed out here already.
    terminalBatcher.flush()
    await assertTerminalPath(projectPath)
    return core.terminal.list(projectPath)
  })
  ipcMain.on('terminal.write', (_e, id: string, data: string) => core.terminal.write(id, data))
  ipcMain.on('terminal.resize', (_e, id: string, cols: number, rows: number) =>
    core.terminal.resize(id, cols, rows)
  )
  ipcMain.handle('terminal.close', (_e, id: string) => core.terminal.close(id))
  // S5c: where agy and opencode are. `state` answers main's memory of the last search and starts none; `refresh` searches again.
  ipcMain.handle('agentAccounts.state', () => core.agentAccounts.state())
  // The entry gate's question at once (ruling R17): main's memory as it stands, not waiting for the search under way
  ipcMain.handle('agentAccounts.peek', () => core.agentAccounts.peek())
  ipcMain.handle('agentAccounts.refresh', () => core.agentAccounts.refresh())
  ipcMain.handle('agentAccounts.add', (_e, input: unknown) => core.agentAccountStore.add(agentAccountInputOf(input)))
  ipcMain.handle('agentAccounts.candidates', (_e, withRemoved: unknown) => core.agentAccountStore.candidates(withRemoved === true))
  ipcMain.handle('agentAccounts.signIn', () => core.agentAccountStore.signIn())
  ipcMain.handle('agentAccounts.remove', (_e, id: unknown, logout: unknown) => core.agentAccountStore.remove(agentIdOf(id), logout === true))
  ipcMain.handle('agentAccounts.syncSettings', (_e, id: unknown) => core.agentAccountStore.syncSettings(agentIdOf(id)))
  // A DeepSeek or Hermes account's sign-in: `dsh web` or `hermes model` in a tab of the project's terminals, so it passes
  // the terminals' folder check
  ipcMain.handle('agentAccounts.signInTerminal', async (_e, id: unknown, projectPath: string, cols?: number, rows?: number) => {
    await assertTerminalPath(projectPath)
    const s = await core.agentAccountStore.signInTerminal(agentIdOf(id))
    if (!s.ok) return s
    const terminal = await core.terminal.open(projectPath, cols, rows, { env: s.env, label: s.label, badge: s.badge, input: (shell) => programLine(shell, s.program, s.args) + '\r' })
    return { ok: true, terminal }
  })
  ipcMain.handle('agentAccounts.usage', () => readAgentUsage(app.getPath('userData')))
  // S5b Task 8: the Host's agent terminal sessions held here, with their replay buffers and last state, for a window that
  // mounts after their `agentTerminal:created` went out. Takes no path; nothing in it opens anything.
  ipcMain.handle('agentTerminal.list', () => {
    terminalBatcher.flush()
    return core.terminal.agentList().map((a) => ({ ...a, state: agentTerminalStates.stateOf(a.id) }))
  })

  // The live-update watchers: they refresh the tree and viewer through files:changedBatch — one message per batching
  // window, not one per event. The path guard is reused — watching an arbitrary path is refused.
  const onFileBatch = (batch: FileChangeBatch): void => {
    kubeService.invalidate(batch.changes)
    // Quick Open and the composer's `@` answer from the file index: a deleted file leaves it now, a new one is found on
    // the next ask (main/fileIndex.ts noteChanges).
    fileIndex.noteChanges(batch.changes)
    // A file changed under the explorer: a problem found in it may be stale now
    problemsPing.touch()
    send('files:changedBatch', batch)
  }
  // The explorer's root.
  const fileWatcher = new FileWatcher(onFileBatch)
  // The current project, while the explorer shows a folder that does not hold it (a pinned folder elsewhere): the same
  // stream keeps the project's open tabs, run seeds and Git panel up to date, so they must not go quiet when the
  // explorer's root moves away (explorer open folder, final review I1). The renderer starts and stops it with the
  // explorer's own watch.
  const projectWatcher = new FileWatcher(onFileBatch)
  // Each is started and stopped through a slot (main/watchSlot.ts): behind the path guard, and a watch whose guard
  // answers after a later unwatch or watch does nothing. What changed in the project while nothing watched it (a pull,
  // a checkout) reaches the Kustomize graph too, as a watch starts.
  /** The path guard alone, for a slot: a slot watches a root its check answers, and assertAllowedPath answers the
   *  allowed root that holds the path, not the path to watch. */
  const allowedToWatch = async (root: string): Promise<void> => {
    await assertAllowedPath(root)
  }
  const explorerWatch = createWatchSlot(fileWatcher, allowedToWatch, (root) => kubeService.forgetGraph(root))
  const projectWatch = createWatchSlot(projectWatcher, allowedToWatch, (root) => kubeService.forgetGraph(root))
  ipcMain.handle('files.watch', (_e, root: string) => explorerWatch.watch(root))
  ipcMain.handle('files.unwatch', () => explorerWatch.unwatch())
  ipcMain.handle('files.watchProject', (_e, root: string) => projectWatch.watch(root))
  ipcMain.handle('files.unwatchProject', () => projectWatch.unwatch())
  // A reload runs no cleanup in the old document: its explorer never unwatched. Nothing is watched until the new
  // document's explorer mounts and asks again (the explorer's git watcher below too).
  onNewDocument.push(() => void explorerWatch.unwatch())
  onNewDocument.push(() => void projectWatch.unwatch())
  // Quick Open (spec W2): files under the explorer's project matching what was typed, from the same index as `@`, behind
  // the same path guard as every files IPC (main/quickOpen.ts).
  const quickOpen = createQuickOpen({ index: fileIndex, allowedRoot: assertAllowedPath })
  ipcMain.handle('files.quickOpen', (_e, root: unknown, query: unknown, refresh?: unknown) => quickOpen(root, query, refresh))
  // Text search (spec W2): lines of the files that same index lists, behind the same guard; one search per renderer, which
  // a newer query or an empty one stops (main/textSearch.ts). A new document runs no cleanup and keeps its webContents id,
  // so its searches are stopped here, as the kube registries are.
  const textSearch = createTextSearch({ index: fileIndex, allowedRoot: assertAllowedPath })
  ipcMain.handle('files.searchText', (e, root: unknown, query: unknown, refresh?: unknown) => textSearch.ask(e.sender.id, root, query, refresh))
  onNewDocument.push(() => textSearch.stopAll())

  // ---- git status. A path-to-state map for inline display in the tree.
  // --no-optional-locks is required: without it, status updates .git/index, which fires GitWatcher again
  // and becomes an infinite loop. trim:false is required: a porcelain record is 'XY<space>path' at fixed
  // offsets, so trimming the leading space also eats the first character of the path.
  const GIT_STATUS_TIMEOUT_MS = 5_000
  ipcMain.handle('git.status', async (_e, root: string): Promise<Record<string, GitState> | null> => {
    await assertAllowedPath(root)
    const repo = await repoRoot(root)
    if (!repo) return {} // not a git repo — a normal situation, quietly an empty map
    const r = await git(
      ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'],
      { cwd: root, timeoutMs: GIT_STATUS_TIMEOUT_MS, trim: false }
    )
    // A timeout or failure returns null. It has to stay distinguishable from {} (an empty map): git()
    // resolves with ok=false rather than throwing on failure, so returning {} here would be
    // indistinguishable from "not a repo" and "clean", and the renderer would unconditionally overwrite
    // the state and lose its badges. null is what makes the renderer keep the previous map.
    if (!r.ok) return null
    const out: Record<string, GitState> = {}
    for (const e of parsePorcelainZ(r.stdout)) {
      const abs = path.resolve(repo, e.relPath)
      if (!isPathWithin(root, abs)) continue // outside the explorer root — not in the tree
      // Tree entry paths are built by files.list joining onto root. Reassembling with the same casing is what makes the keys match.
      out[path.join(root, path.relative(root, abs))] = e.state
    }
    return out
  })

  // Watches only the git dir's index and HEAD, narrowly, so a commit made from a session terminal still refreshes the explorer.
  // **This one belongs to the explorer**: the renderer opens it on mount and closes it on unmount, so it
  // is alive only while the sidebar shows the explorer pane. The Work Unit collector no longer depends
  // on it — it holds its own watcher, whose lifetime is its own start()/stop() (see watchGit above).
  // The nudge below stays because it costs one already-debounced round — the round is not scoped to the
  // explorer's project, it walks every session project and probes git for each, but the collector's
  // debounce coalesces this with the event its own watcher raises, and an uncoalesced second round
  // classifies as no transition and records nothing. It also reaches the collector before its own
  // watcher settles.
  const gitWatcher = new GitWatcher(() => {
    send('git:changed', undefined)
    workUnitCollector.onGitChanged()
  })
  // Through a slot, as the file watchers above: a watch whose path guard answers late does not undo a later unwatch
  const explorerGitWatch = createWatchSlot(gitWatcher, allowedToWatch)
  ipcMain.handle('git.watch', (_e, root: string) => explorerGitWatch.watch(root))
  ipcMain.handle('git.unwatch', () => explorerGitWatch.unwatch())
  onNewDocument.push(() => void explorerGitWatch.unwatch())

  // ---- The Git panel (git panel design §2). Its own watcher, which also sees refs move (the history shows every ref):
  // the explorer's above lives and dies with the explorer pane, and the panel may show another work tree than the
  // explorer's.
  const gitPanelWatcher = new GitWatcher(() => send('gitPanel:changed', undefined), undefined, { refs: true })
  /** main's folder dialog for the panels that list the folders the person opened (the Git panel and the explorer):
   *  starts where the last pick was, null when cancelled. */
  const pickDirectory = async (): Promise<string | null> => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: await dialogStart.startIn() })
    const picked = r.canceled ? undefined : r.filePaths[0]
    dialogStart.remember(picked)
    return picked ?? null
  }
  const gitPanelIpc = registerGitPanelIpc(ipcMain, {
    assertAllowedPath,
    opened: core.gitOpenedRepos,
    pickFolder: pickDirectory,
    watcher: gitPanelWatcher,
    reads: gitPanelReads,
    writes: gitPanelWrites,
    remotes: gitPanelRemotes,
    refWrites: gitPanelRefWrites,
    operations: gitPanelOperations,
    stash: gitPanelStash,
    history: gitPanelHistory,
    rebase: gitPanelRebase,
    submodules: gitPanelSubmodules,
    flow: gitPanelFlow,
    trash: (p) => shell.trashItem(p),
    onWrite: (e) => send('gitPanel:write', e),
    // Only "git could not be started" means it is missing; any answer from git, even a failure, means it is there.
    gitInstalled: async () => (await git(['--version'], { timeoutMs: 10_000 })).errorCode !== 'ENOENT',
    presence: (p) => worktreePresence.refresh(p)
  })
  // Through the panel's watch slot, so a panel watch still waiting on its root check does not land after it
  onNewDocument.push(() => void gitPanelIpc.unwatch())

  // ---- The folders the person opened in the explorer without a session: only main's folder dialog adds one.
  registerExplorerFolderIpc(ipcMain, {
    folders: core.explorerFolders,
    pickFolder: pickDirectory,
    presence: (p) => worktreePresence.refresh(p)
  })

  // ---- File operations. Validation runs a second time through the same pure module the renderer uses
  // (ops.ts) — this is a trust boundary.
  // assertAllowedPath is applied to both source and destination, blocking operations outside the project.

  /** A delete or copy that can take long (move, remove, copy, importExternal) may carry an opId; its
   *  running entry count then goes to the renderer on 'files:opProgress' under that id, about 4 a
   *  second (fileOpProgress.ts), so the explorer can show it is working rather than look frozen.
   *  Without one nothing is sent — the calls are exactly what they were. */
  const fileOpCounter = (opId: unknown): FileOpCounter | null =>
    typeof opId === 'string' && opId !== ''
      ? countFileOp((progress) => send('files:opProgress', { opId, progress }))
      : null
  /** `touched` are the paths the operation creates or removes: the explorer's watcher and the current
   *  project's are closed while it runs and report them afterwards, each those under its own root
   *  (fileWatcher.ts quietWhile — on Windows a watched bulk delete ran at a dozen files a second). */
  const withFileOp = async <T>(
    opId: unknown,
    touched: string[],
    run: (c: FileOpCounter | null) => Promise<T>
  ): Promise<T> => {
    const counter = fileOpCounter(opId)
    try {
      // fsTree's and the Local History store's ROOT_UNREACHABLE (a folder that did not answer, refused
      // before any call) in the person's language (fileOpGate.ts).
      return await fileWatcher.quietWhile(touched, () =>
        projectWatcher.quietWhile(touched, () => withUnreachableInLang(core.lang, () => run(counter)))
      )
    } finally {
      counter?.end()
    }
  }
  ipcMain.handle('files.create', async (_e, parentDirPath: string, name: string, isDir: boolean) => {
    const reason = validateName(name)
    if (reason) throw new Error(t(core.lang, reason.key, reason.params))
    await assertAllowedPath(parentDirPath)
    const target = path.join(parentDirPath, name)
    await assertAllowedPath(target)
    try {
      if (isDir) await fs.mkdir(target) // EEXIST when it already exists
      else await fs.writeFile(target, '', { flag: 'wx' }) // 'wx': fails if it exists — prevents overwriting
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(t(core.lang, 'files.error.alreadyExists', { name }))
      throw err
    }
    return target
  })

  ipcMain.handle('files.rename', async (_e, from: string, newName: string) => {
    const reason = validateName(newName)
    if (reason) throw new Error(t(core.lang, reason.key, reason.params))
    await assertAllowedPath(from)
    const to = path.join(path.dirname(from), newName)
    await assertAllowedPath(to)
    // renamePlan (core/files/tree.ts) decides: exactly the same is a no-op; a case-only change where the
    // filesystem ignores case (win32, darwin) goes via a temporary name; anything else — on linux a
    // case-only change too, since the two names are two files — hits the exists check first.
    const plan = renamePlan(from, to)
    if (plan === 'noop') return to
    const caseOnly = plan === 'viaTemp'
    if (!caseOnly) {
      try {
        await fs.access(to)
        throw new Error(t(core.lang, 'files.error.alreadyExists', { name: newName }))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      }
    }
    if (caseOnly) {
      const tmp = `${from}.cmren-${Date.now()}`
      await fs.rename(from, tmp)
      try {
        await fs.rename(tmp, to)
      } catch (err) {
        // The second step failed — put the original name back so it is not left under the temporary one
        try {
          await fs.rename(tmp, from)
        } catch {
          throw new Error(t(core.lang, 'files.error.renameStranded', { tmp }))
        }
        throw err
      }
    } else {
      await fs.rename(from, to)
    }
    return to
  })

  ipcMain.handle('files.move', async (_e, from: string, destDir: string, opId?: string) => {
    const reason = canMove(from, destDir)
    if (reason) throw new Error(t(core.lang, reason.key, reason.params))
    await assertAllowedPath(from)
    await assertAllowedPath(destDir)
    const to = path.join(destDir, path.basename(from))
    // path.basename does not normalise, so a `from` of the form '...\sub\..' can return '..' — that
    // would leak `to` out into destDir's parent, so it is checked before the existence check
    await assertAllowedPath(to)
    await gateFolders(core.lang, [from, destDir])
    try {
      await fs.access(to)
      throw new Error(t(core.lang, 'files.error.alreadyExistsInDest', { name: path.basename(from) }))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    try {
      await fs.rename(from, to)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
      // A different volume — copy, then remove the original. force:false gives the same guarantee as the
      // copy handler, so nothing is silently overwritten in the race window between the existence check
      // above and the actual copy.
      await withFileOp(opId, [from, to], async (c) => {
        await copyTree(from, to, c ? () => c.entry('copy') : undefined)
        await removeTree(from, c ? () => c.entry('delete') : undefined)
      })
    }
    return to
  })

  ipcMain.handle('files.remove', async (_e, targetPath: string, projectRoot: string, opId?: string) => {
    await assertAllowedPath(targetPath)
    // The snapshot's key (projectPath) must be **exactly** the root the restore UI (localHistory.list)
    // queries. The matched root assertAllowedPath returns is the first match in the insertion order of
    // core.sessions.list() (i.e. session creation order), so with nested cwds (say session A's cwd is
    // under session B's) it may not be the root the explorer is actually showing — using that as the key
    // would create the snapshot but leave it absent from localHistory.list(explorer root), making the
    // user's belief that "it can be restored" false. So the renderer explicitly passes the explorer root
    // it is showing (useFileOps' root), and here we check that it is an allowed root and that the target
    // really is under it.
    await assertAllowedPath(projectRoot)
    if (!isPathWithin(projectRoot, targetPath)) throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
    // The snapshot taken just before deleting, then the delete (fsTree.ts removeWithSnapshot): a skipped
    // snapshot (over the byte or entry cap) or a failed one does not block the delete — the reason comes
    // back and the renderer tells the user. Size and entry count are measured inside
    // core.localHistory.snapshot() on the same (non-dereferencing) basis as fs.cp, so they are not
    // measured again here — measuring here with dirSize (which dereferences) once made the too-large
    // verdict for a folder containing symbolic links disagree with reality.
    return withFileOp(opId, [targetPath], (c) =>
      removeWithSnapshot({
        projectRoot,
        targetPath,
        history: core.localHistory,
        onEntry: c ? (stage) => c.entry(stage) : undefined
      })
    )
  })

  ipcMain.handle('files.copy', async (_e, from: string, destDir: string, opId?: string) => {
    await assertAllowedPath(from)
    await assertAllowedPath(destDir)
    // The same rule as the renderer's (ops.ts canCopy) is applied here as well — a caller that does not
    // go through the renderer (a console, say) would otherwise get the raw English fs.cp EINVAL when
    // copying into itself.
    const copyReason = canCopy(from, destDir)
    if (copyReason) throw new Error(t(core.lang, copyReason.key, copyReason.params))
    await gateFolders(core.lang, [from, destDir])
    const existing = await fs.readdir(destDir)
    const name = uniqueName(existing, path.basename(from))
    const to = path.join(destDir, name)
    // path.basename does not normalise, so a `from` of the form '...\sub\..' can return '..' as-is —
    // that would leak `to` out into destDir's parent, so `to` is checked separately from destDir
    await assertAllowedPath(to)
    await withFileOp(opId, [to], (c) => copyTree(from, to, c ? () => c.entry('copy') : undefined))
    return to
  })

  /** The paste of something copied outside the app. Identical to files.copy but for one check: `from`
   *  is not required to be inside an allowed root, because the OS clipboard hands over paths that are
   *  outside every root by definition (Downloads, another drive, a folder on the desktop) and
   *  requiring one would refuse every external paste. The check that matters stays: destDir and the
   *  joined `to` are both verified, so this reads from anywhere but writes only into a project the
   *  app already has open.
   *  canCopy is kept for the same reason files.copy keeps it — copying a folder into itself or into
   *  its own descendant is reachable from outside too (a parent directory of the project), and it
   *  should say so in the user's language rather than surface fs.cp's EINVAL. */
  ipcMain.handle('files.importExternal', async (_e, from: string, destDir: string, opId?: string) => {
    // A relative source would be resolved against main's own working directory, which is not a place
    // this IPC has any business reading from. Everything the OS clipboard hands over is absolute, so
    // this only closes the case where the renderer sends something else.
    if (!path.isAbsolute(from)) throw new Error(t(core.lang, 'files.error.pathNotAllowed'))
    await assertAllowedPath(destDir)
    const copyReason = canCopy(from, destDir)
    if (copyReason) throw new Error(t(core.lang, copyReason.key, copyReason.params))
    await gateFolders(core.lang, [from, destDir])
    const existing = await fs.readdir(destDir)
    const name = uniqueName(existing, path.basename(from))
    const to = path.join(destDir, name)
    await assertAllowedPath(to)
    await withFileOp(opId, [to], (c) => copyTree(from, to, c ? () => c.entry('copy') : undefined))
    return to
  })

  // The clipboard for the sandboxed preload, answered synchronously: the terminal's key handler asks while a key is
  // down and needs the answer at once (preload/index.ts ClipboardApi).
  // Since Electron 44 these clipboard calls return promises, so each reply is sent once its call settles.
  ipcMain.on('clipboard.readTextSync', (e) => answerSyncWhenSettled(e, () => clipboard.readText(), ''))
  ipcMain.on('clipboard.writeTextSync', (e, text: unknown) =>
    answerSyncWhenSettled(
      e,
      async () => {
        if (typeof text === 'string') await clipboard.writeText(text)
        return true
      },
      false
    )
  )
  ipcMain.on('clipboard.hasFilesSync', (e) =>
    // Chromium maps a Windows CF_HDROP (and the mac/linux equivalent) onto this format name. It is
    // the presence that is usable, not the content: reading the format back gives an empty buffer.
    answerSyncWhenSettled(e, () => clipboard.has('text/uri-list'), false)
  )

  /** Sends the calling window a paste. The explorer's Paste **menu item** is the only caller: what the
   *  OS clipboard holds reaches the renderer through a paste event and no other way (see ClipboardApi.
   *  hasFiles), and a menu click raises none of its own. Ctrl+V does not need this — the browser
   *  raises the event for it. */
  ipcMain.handle('clipboard.requestFilePaste', (e) => {
    e.sender.paste()
  })

  /** The other half of the explorer's copy: the selection goes onto the OS clipboard as files, so
   *  Explorer's paste produces the files and not their paths in text. The renderer has already put
   *  the text there, which is why a failure comes back as a result instead of an exception — the
   *  copy is not broken, it is only less useful.
   *  Every path is checked. Without that the renderer could name any file on the machine and have it
   *  put on the clipboard, ready to be pasted anywhere the user pastes next. */
  ipcMain.handle('clipboard.writeFiles', async (_e, paths: string[]) => {
    for (const p of paths) await assertAllowedPath(p)
    return writeFilesToClipboard(paths)
  })

  ipcMain.handle('files.reveal', async (_e, targetPath: string) => {
    await assertAllowedPath(targetPath)
    shell.showItemInFolder(targetPath)
  })

  /** 마크다운 프리뷰의 외부 링크. 허용 스킴 밖은 조용히 버린다 — 렌더러가 이미 걸렀으므로 여기에
   *  도달하는 것은 버그이거나 우회 시도다. 예외를 던지지 않는 이유는 링크 클릭이 실패해도 사용자가
   *  할 수 있는 일이 없기 때문이다. 실행 콘솔의 URL 링크도 이 검사 하나에만 기대는 새 호출자다 —
   *  링크 문법이 애초에 https?:// 만 내보내므로, 이는 맞는 선택이다. */
  ipcMain.handle('system.openExternal', async (_e, url: string) => {
    const parsed = parseAllowedExternalUrl(url)
    if (!parsed) return
    await shell.openExternal(parsed.toString())
  })

  // For the "N child entries" line in the delete confirmation modal. Stops at 9999 — it is for display, so it need not be exact.
  ipcMain.handle('files.countEntries', async (_e, targetPath: string) => {
    await assertAllowedPath(targetPath)
    const CAP = 9999
    let count = 0
    const walk = async (dir: string): Promise<void> => {
      if (count >= CAP) return
      let entries
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return // an unreadable folder is not counted — this is for display
      }
      for (const e of entries) {
        if (count >= CAP) return
        count++
        if (e.isDirectory()) await walk(path.join(dir, e.name))
      }
    }
    const stat = await fs.stat(targetPath)
    if (stat.isDirectory()) await walk(targetPath)
    return count
  })

  // Local History — browsing and restoring the deletion snapshots files.remove left behind.
  ipcMain.handle('localHistory.list', async (_e, projectPath: string) => {
    await assertAllowedPath(projectPath)
    return core.localHistory.list(projectPath)
  })

  ipcMain.handle('localHistory.restore', async (_e, projectPath: string, id: string) => {
    // The source (the snapshot) lives inside userData and cannot be chosen by the user, so it is not
    // subject to checking. projectPath is both the lookup key for which project the destination (the
    // original path) belongs to and the basis for the destination verdict, so it is checked. The actual
    // destination (dest) is only settled after the store computes it from the original path's parent
    // plus uniqueName, so the validation has to be hooked as a callback right after that computation and
    // before fs.cp writes — checking here after restore() has already written would mean a file appears
    // outside the allowed root first.
    await assertAllowedPath(projectPath)
    try {
      return await core.localHistory.restore(projectPath, id, async (dest) => {
        await assertAllowedPath(dest)
      })
    } catch (err) {
      // The error store.ts (core, which knows no language) throws with the code LOCAL_HISTORY_NOT_FOUND —
      // per the layering contract, main translates it with core.lang and builds the sentence. This
      // channel has two consumers (LocalHistoryDialog and useFileOps' undo), so translating once here is
      // what keeps both consistent.
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.startsWith('LOCAL_HISTORY_NOT_FOUND')) throw new Error(t(core.lang, 'localHistory.notFound'))
      throw unreachableInLang(err, core.lang)
    }
  })

  // slack — configuration. Tokens and URLs are never written to the log.
  ipcMain.handle('slack.getConfig', () =>
    slack
      ? slack.store.load()
      : { webhookUrl: null, botToken: null, channelId: null, appToken: null, memberId: null, runReports: true }
  )
  // A partial update — passing the received object straight to store.save() would turn fields that were
  // not sent into null during normalisation, silently erasing already-stored values in a single save.
  // store.patch() merges with the existing values before saving and returns the normalised result
  // directly, so there is no need to load() again to see the effect.
  ipcMain.handle('slack.setConfig', async (_e, patch: Partial<SlackConfig>) => {
    if (!slack) return
    const normalized = await slack.store.patch(patch)
    // Applied immediately on save by whichever process owns Slack: here (the notifier, and the inbound
    // socket, which disconnects when this turns off — any of botToken, channelId, or appToken missing —
    // and reopens when the channel or token changes; with no change it does not reconnect, the dedup in
    // SlackInboxController.apply), or in the Slack-owning Host, told to read the file again with
    // slack-reload. Undecided (the startup chain has not settled): nothing, the decision reads the file.
    await slack.ownership.configChanged(normalized)
  })

  // The language setting. getLang returns both halves: `resolved` is what the renderer translates with,
  // `stored` is what the settings dropdown shows — null there means System, and the dropdown has to be
  // able to show System as selected rather than the language it happens to resolve to. One call rather
  // than two so the two values cannot disagree.
  ipcMain.handle('settings.getLang', (): LangPreference => ({
    stored: core.appSettings.getLang(),
    resolved: core.lang,
    system: pickInitialLang(app.getLocale())
  }))
  ipcMain.handle('settings.setLang', async (_e, lang: unknown) => {
    // A trust boundary — checked before writing to disk. null is System and is explicitly allowed.
    if (lang !== null && !isLang(lang)) throw new Error(`INVALID_LANG: ${String(lang)}`)
    await core.appSettings.setLang(lang)
    core.lang = lang ?? pickInitialLang(app.getLocale())
    onLangChanged?.()
  })

  /**
   * `astera` 를 보통 셸에서 부를 수 있게 만들기 (공개 CLI 설계 §10).
   *
   * **새로 만드는 것은 자리뿐이다.** 셔틀은 앱이 부팅마다 userData/orch 에 이미 쓴다. 이것은
   * 같은 파일을 사람의 PATH 에서 닿는 자리에 한 벌 더 쓰고, 그 자리가 PATH 에 있는지 말해 준다.
   *
   * **셸 프로필을 고치지 않는다**(명세 §29). 한 줄을 건네고 실행하는 것은 사람이 한다 — 사람이
   * 쓰지 않은 파일은 무언가 망가졌을 때 들여다볼 생각을 하지 않는 파일이다.
   */
  const cliBinDir = (): string =>
    binDirFor({ platform: process.platform, env: process.env, home: app.getPath('home') })

  const cliStatus = async (): Promise<CliInstallStatus> => {
    const dir = cliBinDir()
    let onPath = isOnPath({ dir, pathVar: process.env.PATH ?? '', platform: process.platform })
    let userPathTooLong = false
    // win32: this app's own PATH was read once when it started, so a folder put on the user Path since
    // (by Install, or by the person) is asked of the registry, which is what the next shell reads. It is
    // asked even when this app's PATH has the folder: a user Path too long for Windows reaches no new shell.
    if (process.platform === 'win32') {
      const user = await userPathStatus({ dir, env: process.env }).catch((err: unknown) => {
        orchLog(`the user Path could not be read: ${String(err)}`)
        return null
      })
      if (user) {
        userPathTooLong = !user.fits
        onPath = (onPath || user.has) && user.fits
      }
    }
    return {
      dir,
      installed: shuttleNames().every((n) => existsSync(path.join(dir, n))),
      onPath,
      hint: pathHintFor({ dir, platform: process.platform }),
      ...(process.platform === 'win32' ? { canEditUserPath: true as const } : {}),
      ...(userPathTooLong ? { userPathTooLong: true as const } : {})
    }
  }

  /** 공개 셔틀이 부를 대상. AppImage 면 임시 마운트가 아니라 AppImage 파일이다(appImageLaunchFor).
   *  세션 셔틀(bootOrch)은 앱이 도는 동안만 살아서 마운트를 그대로 쓴다. */
  const publicShuttleTarget = (
    entryPath: string
  ): { execPath: string; entryPath: string; appImage?: AppImageLaunch } => ({
    execPath: process.execPath,
    entryPath,
    appImage:
      process.platform === 'linux'
        ? appImageLaunchFor({ env: process.env, execPath: process.execPath, entryPath })
        : undefined
  })

  ipcMain.handle('cli.status', () => cliStatus())
  ipcMain.handle('cli.install', async (_e, opts?: { addToPath?: unknown }) => {
    const entryPath = cliEntryPath()
    // 번들을 못 찾으면 쓰지 않는다 — 잘못된 경로를 가리키는 셔틀은 없는 셔틀보다 나쁘다.
    if (!entryPath) throw new Error('CLI_ENTRY_MISSING')
    // win32: a non-ASCII install folder outside the user folders goes through a junction (installShuttle).
    // When it cannot, the shuttle is written raw as before and the reply says why.
    const { warnings } = await installShuttle({ dir: cliBinDir(), ...publicShuttleTarget(entryPath) })
    for (const w of warnings) orchLog(`public astera shuttle: ${w.code}: ${w.detail}`)
    // win32, and only when the person left the checkbox on: the folder goes on the user Path, the one
    // entry this app adds (main/userPath.ts). A failure leaves the command installed and says why; the
    // panel then shows the line to run by hand, as it always has.
    let userPath: CliInstallStatus['userPath']
    let userPathError: string | undefined
    if (process.platform === 'win32' && opts?.addToPath === true) {
      try {
        userPath = await addToUserPath({ dir: cliBinDir(), env: process.env })
      } catch (err) {
        userPathError = err instanceof Error ? err.message : String(err)
        orchLog(`the astera folder could not be put on the user Path: ${userPathError}`)
      }
    }
    return {
      ...(await cliStatus()),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(userPath ? { userPath } : {}),
      ...(userPathError ? { userPathError } : {})
    }
  })
  // 되돌리기(명세 §29). 우리가 쓴 셔틀 파일만 지우고 폴더와 이웃 파일은 남긴다(removeShuttle).
  ipcMain.handle('cli.uninstall', async () => {
    // The junction stays while this app's own session shuttle goes through it (keepFor).
    const entryPath = cliEntryPath()
    await removeShuttle({
      dir: cliBinDir(),
      keepFor: entryPath ? { execPath: process.execPath, entryPath } : undefined
    })
    // win32: the folder's entry comes off the user Path too, and nothing else on it. The folder holds
    // nothing of ours any more, so an entry for it (ours, or one the person added by the hint line)
    // only points shells at an empty place.
    let userPathError: string | undefined
    let removed = false
    if (process.platform === 'win32') {
      try {
        removed = (await removeFromUserPath({ dir: cliBinDir(), env: process.env })) === 'removed'
      } catch (err) {
        userPathError = err instanceof Error ? err.message : String(err)
        orchLog(`the astera folder could not be taken off the user Path: ${userPathError}`)
      }
    }
    return {
      ...(await cliStatus()),
      ...(removed ? { userPath: 'removed' as const } : {}),
      ...(userPathError ? { userPathError } : {})
    }
  })
  // 갱신(명세 §30). 앱이 옮겨 가면 깔아 둔 공개 셔틀은 예전 실행 파일을 가리킨다. 부팅마다 깔려 있는
  // 것만 지금의 앱으로 다시 쓴다. 깔려 있지 않으면 깔지 않고, PATH 와 셸 프로필은 건드리지 않는다.
  // 실패는 기록만 한다: 셔틀을 못 고쳤다고 앱이 서지 않을 이유는 없다.
  //
  // **설치본만 한다.** 폴더는 프로필을 가리지 않으므로(binDirFor), 개발본이 이것을 하면 사람이 설치본
  // 으로 깐 셔틀을 저장소의 electron 으로 돌려 놓는다. 개발본에서 셔틀을 바꾸는 것은 버튼뿐이다.
  if (app.isPackaged) {
    const entryPath = cliEntryPath()
    if (entryPath)
      void syncShuttle({
        dir: cliBinDir(),
        ...publicShuttleTarget(entryPath),
        onWarning: (w) => orchLog(`public astera shuttle: ${w.code}: ${w.detail}`)
      }).then(
        (plan) => {
          if (plan === 'rewrite') orchLog(`public astera shuttle in ${cliBinDir()} now points at this app`)
          else if (plan === 'foreign')
            orchLog(`public astera shuttle in ${cliBinDir()} was left alone: a file there is not one Astera wrote`)
        },
        (err: unknown) =>
          orchLog(`public astera shuttle sync failed: ${err instanceof Error ? err.message : String(err)}`)
      )
  }
  // win32: 1.4.1 put the folder on the user Path without checking its length, and a Path pushed past
  // the limit is given to no new shell, every other tool on it gone too. With the command installed, the
  // entry comes off again when it is what does that (takeOffUserPathIfItBreaks); the renderer says so once.
  const pathRepair: Promise<boolean> =
    app.isPackaged && process.platform === 'win32' && shuttleNames().every((n) => existsSync(path.join(cliBinDir(), n)))
      ? takeOffUserPathIfItBreaks({ dir: cliBinDir(), env: process.env }).then(
          (r) => {
            if (r === 'removed') orchLog(`${cliBinDir()} was taken off the user Path: with it the Path was too long for new shells`)
            return r === 'removed'
          },
          (err: unknown) => {
            orchLog(`the user Path could not be checked at start: ${err instanceof Error ? err.message : String(err)}`)
            return false
          }
        )
      : Promise.resolve(false)
  ipcMain.handle('cli.pathRepairedAtStart', () => pathRepair)

  // The Register buttons beside the MCP registration lines (main/mcpClients.ts). The argv is the one
  // the copied lines and the Cursor entry carry, for the shim in the install folder. Nothing here runs
  // unless the person presses Register; reading the status never starts the server.
  const mcpServer = () =>
    mcpServerFor({ platform: process.platform, shimPath: shimPathFor({ platform: process.platform, dir: cliBinDir() }) })
  ipcMain.handle('mcpClients.status', () => mcpClientsStatus(mcpServer(), app.getPath('home')))
  ipcMain.handle('mcpClients.register', (_e, client: unknown) => {
    if (client !== 'claude' && client !== 'codex') throw new Error(`INVALID_MCP_CLIENT: ${String(client)}`)
    return registerMcpClientNow(client, mcpServer(), app.getPath('home'))
  })

  // The work unit tracking toggle. The same trust-boundary check as setLang — the value the renderer
  // sent is validated before being written to disk. Registered unconditionally here (not inside
  // bootOrch, which only runs if the server comes up) so the checkbox works even on a start where it
  // did not, exactly like every other setting.
  ipcMain.handle('settings.getWorkUnitTrackingEnabled', () =>
    core.appSettings.getWorkUnitTrackingEnabled()
  )
  ipcMain.handle('settings.setWorkUnitTrackingEnabled', async (_e, enabled: boolean) => {
    if (typeof enabled !== 'boolean')
      throw new Error(`INVALID_WORK_UNIT_TRACKING_ENABLED: ${String(enabled)}`)
    await core.appSettings.setWorkUnitTrackingEnabled(enabled)
    // 켜면 **그 순간의 파일 끝**을 커서로 잡고(이전 커서는 버린다), 끄면 열려 있던 Unit 을 그 자리에서
    // 닫는다 — 스펙 §16.1 이다. 저장소를 다 읽기 전에 시작하지 않도록 load 를 먼저 기다린다
    // (appWorkUnits). In front of a work-units Host this sends work-units-reload instead, and before the
    // writer is decided it does nothing: the decision reads the saved toggle.
    await appWorkUnits.trackingChanged(enabled)
    // **A retry, not the reason the server exists.** It comes up at app start on its own; this only
    // covers a start where that failed, so turning the toggle on gets a second chance rather than
    // nothing. Turning it off does not close the server — see the startOrch comment.
    if (enabled && orchWiring) await startOrch()
    // The task stub has to reach every account now, and bootOrch's own install is long past — see
    // installStubsForCurrentToggles's comment.
    if (enabled) installStubsForCurrentToggles()
  })

  // The agent browser toggle. Same trust-boundary check and same registration rule as the two above.
  ipcMain.handle('settings.getAgentBrowserEnabled', () => core.appSettings.getAgentBrowserEnabled())
  ipcMain.handle('settings.setAgentBrowserEnabled', async (_e, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error(`INVALID_AGENT_BROWSER_ENABLED: ${String(enabled)}`)
    await core.appSettings.setAgentBrowserEnabled(enabled)
    // Same two lines the work-unit setter above uses, for the same two reasons. Turning it off does
    // not close the server — browserEnabled() is read per request.
    if (enabled && orchWiring) await startOrch()
    if (enabled) installStubsForCurrentToggles()
  })

  // The agent app workspace toggle. Same trust boundary check and the same two lines as the agent
  // browser's. The Host reads the file itself on every `app js` (readAgentAppEnabled), so nothing is
  // sent to it: the write below is what it will read.
  ipcMain.handle('settings.getAgentAppEnabled', () => core.appSettings.getAgentAppEnabled())
  ipcMain.handle('settings.setAgentAppEnabled', async (_e, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error(`INVALID_AGENT_APP_ENABLED: ${String(enabled)}`)
    await core.appSettings.setAgentAppEnabled(enabled)
    if (enabled && orchWiring) await startOrch()
    if (enabled) installStubsForCurrentToggles()
  })

  // 설명을 누가·무엇으로 만드는가. **셋을 함께 쓴다** — 계정을 바꾸면 그 계정에 없는 모델이
  // 남아서는 안 되기 때문이다(appSettingsStore.setGenerator 의 주석). 값의 정제는 그 setter 가
  // 하므로 여기서는 모양만 본다 — setTerminalFont 와 같은 갈래다.
  ipcMain.handle('settings.getGenerator', () => core.appSettings.getGenerator())
  ipcMain.handle('settings.setGenerator', async (_e, g: unknown) => {
    if (g === null || typeof g !== 'object' || Array.isArray(g))
      throw new Error(`INVALID_GENERATOR_SETTINGS: ${String(g)}`)
    await core.appSettings.setGenerator(readGeneratorSettings(g))
  })

  /** 그 계정이 쓸 수 있는 모델. **실패도 값으로 돌려준다** — 조회 실패는 정상 경로이고
   *  (미로그인, codex app-server 는 experimental), 그때 설정 화면은 드롭다운 대신 자유
   *  입력칸을 보여 주면서 사유를 말한다. 던지면 그 사유가 렌더러에서 사라진다.
   *
   *  **앱이 사는 동안 한 번만 묻는다.** claude 쪽 왕복이 1.6초라 설정을 열 때마다 물으면
   *  눈에 띈다. 새로 고침은 renderer 가 `refresh: true` 로 요청한다. */
  /** One account's model list, cached as above. Two callers ask for it — settings, and the
   *  conversation view's model menu — and they share the cache rather than each paying claude's
   *  1.6-second round trip. */
  const modelsForAccount = async (accountId: string, refresh: boolean): Promise<ModelListResult> => {
    if (!refresh) {
      const hit = modelCache.get(accountId)
      if (hit) return hit
    }
    let account: Account
    try {
      account = core.accounts.get(accountId)
    } catch {
      return { models: [], error: t(core.lang, 'settings.gen.listError.accountGone') }
    }
    const d = descriptorOf(core.descriptors, account)
    const lang = core.lang
    const result =
      providerOf(account) === 'codex'
        ? await listCodexModels(d.cliFile, account.configDir, lang)
        : await listClaudeModels(d.cliFile, account.configDir, lang)
    // 실패는 캐시하지 않는다 — 로그인하고 다시 열면 바로 보여야 한다
    if (!result.error) modelCache.set(accountId, result)
    return result
  }

  ipcMain.handle('settings.listModels', async (_e, accountId: unknown, refresh: unknown) => {
    if (typeof accountId !== 'string') throw new Error(`INVALID_ACCOUNT_ID: ${String(accountId)}`)
    return modelsForAccount(accountId, refresh === true)
  })

  // How a session that hits its limit gets continued. The same trust-boundary check as setLang — the
  // value the renderer sent is validated before being written to disk.
  ipcMain.handle('settings.getResumeStrategy', () => core.appSettings.getResumeStrategy())
  ipcMain.handle('settings.setResumeStrategy', async (_e, strategy: unknown) => {
    if (strategy !== 'smart' && strategy !== 'original')
      throw new Error(`INVALID_RESUME_STRATEGY: ${String(strategy)}`)
    await core.appSettings.setResumeStrategy(strategy)
    // Same two lines the other two toggles' setters use, for the same reasons: a retry for a start
    // where the server did not come up, and the astera-handoff stub has to reach every account.
    // Turning it off does not close the server — handoffEnabled() is read per request.
    if (strategy === 'smart' && orchWiring) await startOrch()
    if (strategy === 'smart') installStubsForCurrentToggles()
    // A Host that writes the journal reads the resume strategy for its checkpoints' handoff refs (P7).
    appJournal.settingsChanged()
  })

  // 에이전트 권한 모드. 값 검사만 하고 부수 효과는 없다 — 이 값은 **다음 spawn 부터** 읽히고
  // (startWorker·startCoordinator 가 그때 getAgentPermissionMode 를 부른다), 이미 떠 있는 세션의
  // 인수는 spawn 시점에 고정되므로 되돌릴 방법이 없다. 이 토글의 힌트가 그 말을 한다.
  ipcMain.handle('settings.getAgentPermissionMode', () => core.appSettings.getAgentPermissionMode())
  ipcMain.handle('settings.setAgentPermissionMode', async (_e, mode: unknown) => {
    if (mode !== 'yolo' && mode !== 'manual') throw new Error(`INVALID_AGENT_PERMISSION_MODE: ${String(mode)}`)
    await core.appSettings.setAgentPermissionMode(mode)
  })

  // External reviewers (spec 3.1). The store narrows what it is given and returns what it kept; the Host
  // reads the file when a Task is reviewed, so saving it is the whole effect. A save also tidies the secret values and
  // confirmations of the registrations it removes, and never confirms (custom agents design).
  ipcMain.handle('settings.getReviewerSettings', () => core.appSettings.getReviewerSettings())
  ipcMain.handle('settings.setReviewerSettings', (_e, next: unknown) => core.agentRegistrations.setSettings(next as ReviewerSettings))
  // The Host's agent list with each agent's state (agents-list on its public routing), for the agents tab
  ipcMain.handle('agentList.read', async (): Promise<{ ok: true; rows: AgentRow[] } | { ok: false; error: string }> => {
    return readAgentList(orchCall)
  })
  // Which registrations a person confirmed and which secret names are held (never a value); saving them with their secret
  // values and the confirms the person gave; confirming one saved registration, only as the person saw it (ruling R11). The
  // options are checked here: the ids to confirm, the secret writes and what the confirm showed, as strings within their
  // limits.
  ipcMain.handle('settings.agentStates', () => core.agentRegistrations.states())
  ipcMain.handle('settings.saveAgentRegistrations', (_e, next: unknown, o: unknown) => core.agentRegistrations.save(next as ReviewerSettings, saveOptionsOf(o)))
  ipcMain.handle('settings.confirmAgent', (_e, id: unknown, shown: unknown) => core.agentRegistrations.confirm(agentIdOf(id), confirmShownOf(shown)))
  ipcMain.handle('settings.registerDeclaredAgent', (_e, key: unknown) => core.agentRegistrations.registerDeclared(typeof key === 'string' ? key : ''))
  // "Test this reviewer" (spec section 4): the saved registration `{ id }` names, through the launch gate first (nothing
  // runs, `--version` included, before a person confirmed it); then initialize and session/new in a temporary folder, with
  // a review's own resolution and environment and the registration's values. A malformed argument, an id not saved and a
  // refusal answer without anything started.
  ipcMain.handle('settings.testExternalReviewer', (_e, reviewer: unknown): Promise<ReviewerProbe> =>
    testAgentRegistration({
      input: reviewer,
      registrations: () => core.appSettings.getReviewerSettings().reviewers,
      gate: core.agentRegistrations.gate,
      baseEnv: process.env,
      platform: process.platform,
      onAnswer: core.agentCheckRecorder.record,
      fresh: () => core.declaredRead.fresh(),
      probe: async (r, env) => {
        const cwd = await fs.mkdtemp(path.join(os.tmpdir(), PROBE_FOLDER_PREFIX.test))
        try {
          // The preset it was added from, when it names one: its version gate applies (acp/version.ts)
          return await probeReviewer({
            reviewer: r,
            cwd,
            spawn: nodeProcFactory,
            baseEnv: env,
            platform: process.platform,
            clientVersion: app.getVersion()
          })
        } finally {
          await fs.rm(cwd, { recursive: true, force: true }).catch(() => {})
        }
      }
    })
  )

  // MCP access (MCP design M5). The Host reads the file on every MCP call (readMcpAccess), so saving it
  // is the whole effect.
  ipcMain.handle('settings.getMcpAccess', () => core.appSettings.getMcpAccess())
  ipcMain.handle('settings.setMcpAccess', async (_e, v: unknown) => {
    if (v !== 'off' && v !== 'read' && v !== 'control') throw new Error(`INVALID_MCP_ACCESS: ${String(v)}`)
    await core.appSettings.setMcpAccess(v)
  })

  // Whether an MCP client may see and use sessions (MCP P1 design §5). The Host reads the file on
  // every MCP call (readMcpSessions), so saving it is the whole effect.
  ipcMain.handle('settings.getMcpSessions', () => core.appSettings.getMcpSessions())
  ipcMain.handle('settings.setMcpSessions', async (_e, v: unknown) => {
    if (typeof v !== 'boolean') throw new Error(`INVALID_MCP_SESSIONS: ${String(v)}`)
    await core.appSettings.setMcpSessions(v)
  })

  // Whether an MCP client may act on GitHub (MCP P2-B design). The Host reads the file on every MCP
  // call (readMcpGithubWrite), so saving it is the whole effect.
  ipcMain.handle('settings.getMcpGithubWrite', () => core.appSettings.getMcpGithubWrite())
  ipcMain.handle('settings.setMcpGithubWrite', async (_e, v: unknown) => {
    if (typeof v !== 'boolean') throw new Error(`INVALID_MCP_GITHUB_WRITE: ${String(v)}`)
    await core.appSettings.setMcpGithubWrite(v)
  })

  // The GitHub lifecycle's defaults (G7a, design §5.1): the Host reads the file when a lifecycle Job is made, so saving
  // it is the whole effect. A value is taken whole or not at all, as the pane's bounds say.
  ipcMain.handle('settings.getGithubLifecycle', () => core.appSettings.getGithubLifecycle())
  ipcMain.handle('settings.setGithubLifecycle', async (_e, v: unknown) => {
    const exact = exactGithubLifecycleDefaults(v)
    if (!exact) throw new Error(`INVALID_GITHUB_LIFECYCLE: ${JSON.stringify(v)}`)
    await core.appSettings.setGithubLifecycle(exact)
  })

  // MCP over HTTP (MCP HTTP design §4). Saving is followed by `mcp-http-reload`, which makes the Host
  // read the file again and apply it; the answer and the later pushes reach the window on
  // 'mcpHttp:state'. A Host that is not there (or too old) reads the file at its next app greeting.
  ipcMain.handle('settings.getMcpHttp', () => core.appSettings.getMcpHttp())
  ipcMain.handle('settings.setMcpHttp', async (_e, v: unknown) => {
    // mcpHttpOf narrows; a value it changes was not a valid setting.
    const next = mcpHttpOf(v)
    const o = (v ?? {}) as Partial<McpHttpSettings>
    if (
      next.enabled !== o.enabled ||
      next.lan !== o.lan ||
      next.port !== o.port ||
      !Array.isArray(o.hosts) ||
      next.hosts.length !== o.hosts.length
    )
      throw new Error(`INVALID_MCP_HTTP: ${JSON.stringify(v)}`)
    const hostsProblem = mcpHttpHostsProblem(next.hosts)
    if (hostsProblem) throw new Error(`INVALID_MCP_HTTP: ${hostsProblem}`)
    await core.appSettings.setMcpHttp(next)
    await hostMcpHttpView?.reload()
  })
  ipcMain.handle('mcpHttp.status', () => hostMcpHttpView?.current() ?? { host: false, reason: 'none' })
  // Ruling 3: only the Host creates the token (ensureToken before it starts the entrance); the app reads
  // the file, and writes it only on "New token". No reload follows a new token: the HTTP process re-reads
  // the file whenever its stamp changes, at the next request, so the old token stops working there.
  const mcpHttpToken = createTokenReader(tokenPath(app.getPath('userData')))
  // The window holds only the last four characters for the masked display; the token itself is asked for
  // by a Show or a Copy and dropped again there.
  const hintOf = (token: string | null): string | null => (token ? token.slice(-4) : null)
  ipcMain.handle('mcpHttp.token', () => mcpHttpToken.current())
  ipcMain.handle('mcpHttp.tokenHint', async () => hintOf(await mcpHttpToken.current()))
  ipcMain.handle('mcpHttp.newToken', async () => hintOf(await newToken(app.getPath('userData'))))

  // Job Continuity. The rule that may also turn Smart Resume on lives in the store (core/continuity/
  // settings.ts); this handler validates the value and starts the orchestration wiring the journal
  // hooks live in, the way the other toggles do, and opens or closes the recorder with the toggle.
  ipcMain.handle('settings.getJobContinuityEnabled', () => core.appSettings.getJobContinuityEnabled())
  ipcMain.handle('settings.setJobContinuityEnabled', async (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error(`INVALID_JOB_CONTINUITY: ${String(enabled)}`)
    const was = core.appSettings.getJobContinuityEnabled()
    const r = await core.appSettings.setJobContinuityEnabled(enabled)
    if (enabled && orchWiring) await startOrch()
    // Same reason the setResumeStrategy handler calls it: the store may have just turned Smart Resume
    // on, and the astera-handoff stub has to reach every account even when startOrch() was a no-op
    // because another toggle already had the server up.
    if (enabled) installStubsForCurrentToggles()
    if (enabled && !was && orch) {
      // Turned on while Runs may be active: a baseline for every open worker, no invented history (spec §3.6)
      // (here, or by the Host on journal-reload when it writes the journal, P7)
      openContinuity()
      void appJournal.turnedOn(orch.deps.getState()).catch((e) => orchLog(`continuity: enable failed: ${String(e)}`))
    }
    if (!enabled) {
      // The file stays; nothing is deleted (spec §3.4). A Host that writes the journal reads the toggle
      // only at start and on journal-reload, so it is told as well.
      closeContinuity()
      appJournal.settingsChanged()
    }
    return r
  })

  // The terminal font pair. The same trust-boundary check as setLang: the shape is validated here, and
  // the names themselves are sanitised inside setTerminalFont before they reach disk.
  ipcMain.handle('settings.getTerminalFont', () => core.appSettings.getTerminalFont())
  ipcMain.handle('settings.setTerminalFont', async (_e, font: unknown) => {
    if (font === null || typeof font !== 'object' || Array.isArray(font))
      throw new Error(`INVALID_TERMINAL_FONT: ${String(font)}`)
    const { latin, hangul } = font as { latin?: unknown; hangul?: unknown }
    await core.appSettings.setTerminalFont({
      latin: typeof latin === 'string' ? latin : null,
      hangul: typeof hangul === 'string' ? hangul : null
    })
  })

  ipcMain.handle('settings.getTheme', () => core.appSettings.getTheme())
  ipcMain.handle('settings.setTheme', async (_e, id: unknown) => {
    // 신뢰 경계는 스토어가 다시 본다. 여기서 먼저 걸러 잘못된 값이 디스크까지 가지 않게 한다.
    if (!isStoredThemeId(id)) return core.appSettings.getTheme()
    await core.appSettings.setTheme(id)
    return core.appSettings.getTheme()
  })

  // Task 10: what a new session tab opens as. Same trust-boundary check as the other enum settings
  // above — the value the renderer sent is validated before being written to disk.
  /** Whether the one first-run question has already been put to this person. See the store's own
   *  field for what tells a new install from an old one — in short, only the absence of a settings
   *  file counts. */
  ipcMain.handle('settings.getFirstRunAsked', () => core.appSettings.getFirstRunAsked())
  ipcMain.handle('settings.markFirstRunAsked', () => core.appSettings.markFirstRunAsked())
  ipcMain.handle('settings.getFirstSessionMade', () => core.appSettings.getFirstSessionMade())
  ipcMain.handle('settings.markFirstSessionMade', () => core.appSettings.markFirstSessionMade())
  /** Whether this launch recovered app-settings.json from a damaged file — answered true once. */
  ipcMain.handle('settings.takeRecoveryNotice', () => core.appSettings.takeRecoveryNotice())
  ipcMain.handle('settings.getDefaultSessionKind', () => core.appSettings.getDefaultSessionKind())
  ipcMain.handle('settings.setDefaultSessionKind', async (_e, kind: unknown) => {
    if (kind !== 'terminal' && kind !== 'chat')
      throw new Error(`INVALID_DEFAULT_SESSION_KIND: ${String(kind)}`)
    await core.appSettings.setDefaultSessionKind(kind)
  })

  /**
   * Puts the Host's own runtime in place and hands back what to spawn it with, or null to spawn the
   * way every version before this one did (docs/superpowers/specs/2026-09-14-host-runtime-design.md).
   *
   * **Why the Host needs an executable of its own, on win32 only.** It is started from
   * `process.execPath` — the app's Astera.exe run with ELECTRON_RUN_AS_NODE — and Windows locks the
   * image of a running process. A Host that outlives the app therefore pins the install directory,
   * which is what made installing 1.3.18 fail and what still costs a person their terminals on every
   * Windows update. macOS and Linux replace a running binary without complaint, so `hostRuntimeBase`
   * returns null there and nothing below runs.
   *
   * Every failure here resolves to null rather than rejecting. A Host spawned from the app executable
   * is exactly today's behaviour — worse on update day, and completely fine otherwise — so there is no
   * failure in this function worth refusing to start a Host over. It is shown, though: the status bar
   * says the runtime could not be prepared, and the next start tries again.
   *
   * **Off the main thread's sync fs, and one at a time** (stage 3 task 2). This used to run `cpSync`
   * and `rmSync` right here, and a first install after an update — 87 MB of `node.exe`, then an
   * antivirus scan — froze the window with nothing on screen. Now every call is `fs.promises`, the
   * window is told while it runs (`host:runtime-install`), and everyone who needs the runtime awaits
   * the one install in flight: `startHostClient` before anything else, and `spawnHost` before every
   * spawn, so no Host is ever started from a runtime still being written. See host/runtimeInstall.ts.
   */
  const runtimeInstaller = createRuntimeInstaller<InstalledRuntime>({
    run: async ({ installing }) => {
      const base = hostRuntimeBase({
        platform: process.platform,
        localAppData: process.env.LOCALAPPDATA,
        userData: app.getPath('userData'),
        appName: app.getName()
      })
      if (!base) return { value: null, failure: null }
      // **Packaged builds only**, unlike `skillsPath` above, which reads the same resource either way.
      // The runtime carries a *copy* of host.js taken when the payload was assembled, and in development
      // host.js is rebuilt constantly — a dev Host would silently run whatever `npm run host-runtime`
      // last produced. `npm run dev` therefore keeps spawning from the Electron binary, which is what it
      // has always done and what the packaged fallback does too.
      if (!app.isPackaged) return { value: null, failure: null }
      const r = await installHostRuntime({
        base,
        shippedRoot: path.join(process.resourcesPath, 'host-runtime'),
        appVersion: app.getVersion(),
        // Two app instances cannot share a profile (the single-instance lock), but they can share this
        // machine-wide directory — a second profile, or another user's install. The pid keeps their
        // staging directories apart; the rename decides who wins.
        stamp: String(process.pid),
        fs,
        onInstall: installing,
        log: (m) => hostWiring?.log(m)
      })
      // Claude Code's capture scripts run under this runtime's node.exe (core.ts, which named the path
      // before this answer). Said again now that it is known: no runtime means no node.exe to run them,
      // and a bare 'node' still works wherever Node.js is installed.
      core
        .useCaptureNode(r.runtime?.paths.exePath ?? 'node')
        .catch((err) => hostWiring?.log(`the hooks' node could not be written: ${String(err)}`))
      return { value: r.runtime, failure: r.failure }
    },
    onState: (s) => send('host:runtime-install', s),
    log: (m) => hostWiring?.log(m)
  })
  ipcMain.handle('host.runtimeInstall', () => runtimeInstaller.state())

  // Astera Host. Unconditional — the Host is not an orchestration feature, so this must not go inside
  // bootOrch, which only runs when that toggle is on. A missing out/main/host.js (a partial build, or
  // a packaging mistake) leaves hostClient null and the app runs exactly as it does today. Once the
  // Host answers, this also routes core.ptyRouter to it and takes back whatever sessions, runs and
  // terminals it still holds (slice 2 design §7).
  const startHostClient = async (): Promise<void> => {
    const hostLog = hostWiring?.log ?? ((): void => {})
    const profileDir = app.getPath('userData')
    // The same two candidates as the CLI shuttle's, for the same reasons — why they are the same path
    // in every configuration, why __dirname is the stronger guarantee, and why getAppPath() is kept in
    // front anyway: see the entryPath note in `bootOrch` above.
    const entry = resolveHostEntry(
      [path.join(app.getAppPath(), 'out', 'main', 'host.js'), path.join(__dirname, 'host.js')],
      existsSync
    )
    if (!entry) {
      hostLog('out/main/host.js was not found — the app runs without a Host')
      // Nothing was taken back and nothing ever will be. Said now, not left unsaid: `bootOrch` waits
      // on this before its restart cleanup, and this is the build that must start exactly as fast as
      // it did before the Host existed.
      settleSessionsTakenBack(null)
      return
    }
    // Sandbox follow-ups, item 1: the key this app proves it is the app with, made before it first talks to a Host and
    // before any session it starts is denied it. Not fatal: without it a Host serves this app as a CLI, and says so.
    await ensureAppKey(profileDir).catch((err) => hostLog(`the app key could not be made: ${String(err)}`))
    // What the Host is actually started with. Null means `process.execPath` and the asar's host.js —
    // the arrangement every version before this one used, and the one a win32 installer has to fight.
    //
    // **Reassigned before every spawn**, not settled once here. Putting the runtime in place is also
    // what repairs one that is missing files, and the moment that repair can actually happen is the
    // moment the Host holding those files has gone — which is exactly when the next spawn is about to
    // run (design F6). Kept here as well so `hostSurvivesUpdate` and the first spawn have an answer.
    //
    // **Awaited, and first.** Nothing below may spawn a Host until the install has landed; the one
    // install in flight is shared with every later `spawnHost`, and the window says "Preparing the
    // Astera Host…" while it runs rather than freezing (stage 3 task 2).
    let runtime: InstalledRuntime | null = await runtimeInstaller.ensure()
    // The app may have started quitting — an update being installed among the reasons — while that
    // install ran. `will-quit` only learns of the client through `onHostClientReady` at the end of
    // this function, so a client built from here on would spawn a Host nobody stops, behind the
    // update (review of stage 3 task 2). Nothing was taken back, and nothing will be.
    if (quittingForHost) {
      hostLog('the app is quitting — no Host is started')
      settleSessionsTakenBack(null)
      return
    }
    hostSurvivesUpdate = process.platform !== 'win32' || runtime !== null
    // An update changes the protocol, and the Host from the previous version is still there holding
    // terminals this app cannot speak to. Ask it to leave first. A restart does not come through
    // here, because the protocol has not changed and the address is the same one.
    //
    // Killing whatever answers here unconditionally — no check for a still-running app using it — is
    // safe only because no app can be running against this same profile right now. `src/main/index.ts`
    // requests a single-instance lock and quits before `createCore` (and so before this ever runs) when
    // it loses that race, and the lock is requested against the same profile (`userData`) this Host's
    // address is derived from. So the only way a Host answers an older protocol here is that the app
    // which started it has already quit — retiring it costs nobody their terminals. This reasoning
    // breaks if that lock is ever dropped, or rekeyed to something other than the profile (e.g. per
    // installation rather than per userData directory): then a second app instance could share this
    // profile with the first, and retiring an older Host would kill a terminal a still-running instance
    // is using.
    await retireOlderHosts({
      profileDir,
      platform: process.platform,
      tmpDir: os.tmpdir(),
      protocol: HOST_PROTOCOL,
      connect: (address, line) =>
        new Promise<boolean>((resolve) => {
          const sock = net.connect(address)
          const done = (v: boolean): void => {
            sock.destroy()
            resolve(v)
          }
          sock.on('connect', () => {
            // `end`, not `write` plus a guessed flush delay: it closes this side once the line is out,
            // and the server's default (no `allowHalfOpen`) echoes that close back as soon as it sees
            // it, so `'close'` below fires once the line has actually gone rather than after a fixed
            // wait — usually sooner than the 100ms this replaced, and reliably rather than a guess.
            sock.end(line)
          })
          sock.on('close', () => done(true))
          sock.on('error', () => done(false))
          setTimeout(() => done(false), 1_000).unref?.()
        }),
      // hostLog, not orchLog: this is a Host diagnostic, and it must still be recorded on a start
      // where the orchestration wiring never came up, which is exactly when orchLog is a no-op.
      log: (m) => hostLog(m)
    })
    const addr = hostAddress({ profileDir, platform: process.platform, tmpDir: os.tmpdir(), protocol: HOST_PROTOCOL })
    const client = new HostClient({
      address: addr.address,
      appVersion: app.getVersion(),
      log: hostLog,
      // Protocol 4: the Host's hello must carry the proof of this key (core/host/hostKey.ts)
      hostKey: () => readHostKey(profileDir),
      // And this app answers the Host's challenge under the app key (sandbox follow-ups, item 1): made again if it went
      // missing since, so a Host never meets an app that cannot prove itself
      appKey: () => ensureAppKey(profileDir),
      // Read at every handshake, so the notice belongs to the Host that just answered rather than to
      // whatever the runtime looked like when the app started.
      runtimeIncomplete: () => runtime?.incomplete ?? false,
      // Slack in the Host, Task 8 carry 3: a hello sent while this app holds its Slack socket leaves the
      // slack yield out, or a Slack-owning Host would open a second socket before this app hears it.
      keepsSlack: () => slack?.ownership.helloKeeps() ?? false,
      // Checked and repaired again before every spawn, not reused from startup: the old Host held its
      // `node.exe` and nothing could be replaced while it did. By the time a spawn is wanted that Host
      // is gone, which is the first moment a missing file can actually be put back (design F6). Costs a
      // handful of asynchronous existence checks on a runtime that is whole. `spawnWhenInstalled`
      // spawns only once that install has settled, and HostClient awaits it before it starts counting
      // its attempts to reach the address.
      spawnHost: spawnWhenInstalled(runtimeInstaller, (installed) => {
        runtime = installed
        // The three paths a Host needs to spawn workers itself (host S2 design §2.2). The same guard
        // bootOrch applies: with either one missing the Host is started without any of them and
        // spawns nothing, rather than being handed a path that is not there.
        const cliEntry = cliEntryPath()
        const skills = appSkillsPath()
        // A runtime reported incomplete (a Host still held it, so nothing was repaired) would start a Host that dies at
        // its first missing file; the app executable starts it instead (final review I2).
        const from = spawnableRuntime(runtime)
        const plan = hostSpawnPlan({
          execPath: from?.exePath ?? process.execPath,
          entryPath: from?.entryPath ?? entry,
          profileDir,
          logPath: path.join(profileDir, 'host', 'host.log'),
          version: app.getVersion(),
          cli: cliEntry && existsSync(skills) ? { exec: process.execPath, entry: cliEntry, skills } : undefined
        })
        // Its stderr to a file beside host.log, so a Host that dies of something it could not log leaves the reason.
        const stderr = hostStderr(path.join(profileDir, 'host', 'host-stderr.log'), fsSync)
        let child: ReturnType<typeof spawn>
        try {
          child = spawn(plan.command, plan.args, { ...plan.options, stdio: stderr.stdio })
        } finally {
          stderr.close()
        }
        // A spawn that fails arrives as an async 'error' event, not a throw, and an unhandled one is
        // an uncaught exception in the main process. The client's own retry loop reports the outcome
        // to the person; this only has to keep the failure from being fatal.
        child.on('error', (err) => hostLog(`the Host could not be started: ${String(err)}`))
        // A Host that crashes in native code or is ended from outside writes nothing itself; this app outlives it and
        // can still say which of the two it was (core/host/spawn.ts hostExitReason).
        const pid = child.pid
        child.on('exit', (code, signal) => hostLog(`the Host (pid ${pid}) ended: ${hostExitReason(code, signal, process.platform)}`))
        child.unref()
      })
    })
    hostClient = client
    // Slack in the Host (P17): the Host half of the ownership. slack-reload is an app-only orch-call the
    // app awaits; slack-event is a plain client message. Both are sent only while the Host owns Slack.
    slack?.ownership.setHost({
      reload: async () => {
        const r = await orchCall({ cmd: 'slack-reload', args: {}, sessionId: '' })
        if (r.status !== 200) throw new Error(`slack-reload answered ${r.status}`)
      },
      forward: (event) => client.send({ t: 'slack-event', event })
    })
    // Plugin Phase 3 (N3): the session signals go to this client's Host, whoever owns Slack. The client lives as long as
    // the app; its status says at each send whether a Host that takes them is there.
    hostWiring?.sessionSignals?.setHost({ status: () => client.status(), send: (m) => client.send(m) })

    // Limits L3: who drives, as a Host that announced `driver` says it, pushed to the window so its Jobs
    // sidebar can say why a parked Host starts nothing. Neither callback throws (hostDriver.ts).
    const driverView = createHostDriverView({
      status: () => client.status(),
      changed: (r) => send('host:driver', r),
      log: hostLog
    })
    hostDriverView = driverView
    client.onMessage((m) => driverView.pushed(m))
    client.onStatusChange((s) => driverView.status(s))

    // The agent app workspace mirror (agent workspace design): a Host that announced `workspace` pushes
    // its events to this app, which yields `workspace` in its hello. After each handshake the view asks
    // for the live ones. None of these callbacks throws (hostWorkspace.ts).
    const workspaceView = createHostWorkspaceView({
      status: () => client.status(),
      call: orchCall,
      changed: (e) => send('workspace:event', e),
      log: hostLog
    })
    hostWorkspaceView = workspaceView
    client.onMessage((m) => workspaceView.pushed(m))
    client.onConnect(() => void workspaceView.connected())
    client.onStatusChange((s) => workspaceView.status(s))

    // Language servers (Phase 3 Part 3): the Host's pushes, the whole open set again after each handshake, and nothing
    // kept once it goes. None of these callbacks throws (hostLsp.ts).
    client.onMessage((m) => lspView.pushed(m))
    client.onConnect(() => void lspView.connected())
    client.onStatusChange(() => lspView.status())

    // MCP over HTTP (design §4): a Host that announced `mcp-http` pushes its entrance state to every
    // greeted client; after each handshake the view asks for it, and a dropped connection reads as no
    // Host. None of these callbacks throws (hostMcpHttp.ts).
    const mcpHttpView = createHostMcpHttpView({
      status: () => client.status(),
      call: orchCall,
      changed: (v) => send('mcpHttp:state', v),
      log: hostLog
    })
    hostMcpHttpView = mcpHttpView
    client.onMessage((m) => mcpHttpView.pushed(m))
    client.onConnect(() => void mcpHttpView.connected())
    client.onStatusChange(() => mcpHttpView.status())

    // S6 D4: the block records this app's coordinators found go to a Host that speaks `blocks`, whole
    // after each handshake, and the Host's come back as `blocks` pushes. Sends nothing to an older Host.
    // Neither callback throws (blockSync.ts).
    if (hostWiring?.blocks) {
      const blockSync = createBlockSync({
        blocks: hostWiring.blocks,
        status: () => client.status(),
        send: (m) => client.send(m),
        now: () => Date.now(),
        log: hostLog
      })
      client.onMessage((m) => blockSync.pushed(m))
      client.onConnect(() => blockSync.connected())
    }

    // S6 D6: what the Host rolled while no app was attached, told once after each adoption sweep (the
    // startup chain and the reconnect handler below) and then acked. Asks nothing of a Host that does not
    // announce `roll-journal`; never rejects (offlineRolls.ts).
    const offlineRolls = createOfflineRolls({
      status: () => client.status(),
      call: orchCall,
      isLive: (id) => allSessions().some((x) => x.id === id && x.status === 'running'),
      accountLabel: (id) => {
        const info = allSessions().find((x) => x.id === id)
        return info ? core.accounts.get(info.accountId)?.label : undefined
      },
      lang: () => core.lang,
      now: () => Date.now(),
      slack: slack?.notifier,
      desktop,
      // spec §3.6: a Slack-owning Host posted its rolls as it made them.
      hostPostsSlack: () => slack?.ownership.owner() === 'host',
      log: hostLog
    })
    // Fix round 1 (I1, M1): a run whose Slack lines could not go out (slack.json not loaded yet, or a
    // failed post) is retried when Slack next has a transport. The subscription lives as long as the app.
    slack?.notifier.onTransportReady(() => void offlineRolls.slackReady())
    /** The startup chain settled without a sweep (no Host answered in time). A first handshake that lands
     *  later then runs no sweep either, so it fetches the journal itself (fix round 1, M2). */
    let startupGaveUp = false

    // Host S3: the app's worktree registry writes through the Host once it announces it owns
    // worktrees.json, and mirrors the file it pushes back (ruling R1, R3); a merge the Host runs is
    // registered as this app's own Work Unit operation the same way (ruling R7, §3.3).
    const worktreeRoute = createWorktreeRoute({ registry: core.worktrees, call: orchCall, log: (m) => hostLog(`host: ${m}`) })
    const hostGitOps = createHostGitOps(workUnitCollector)

    client.onMessage((m) => {
      // Every commit the Host made, pushed (design §5). The mirror swaps, and then this app pays the
      // commit everything it owes — **the same list as for a commit it made itself** (ruling F54).
      // Pushing the sidebar was only two of six; the missing four left a worker-driven Job that
      // dispatched its first Task and then stopped, and every Host-committed transition unjournalled.
      //
      // `prev` is read before the mirror swaps, because that is what the journal and the finished-Run
      // edge are diffed against. A mirror that holds nothing yet has no "before": `next` stands in,
      // which makes both of those empty — the same rule the first write after boot uses.
      if (m.t === 'orch-state') {
        const prev = orchMirror.loaded() ? orchMirror.getState() : m.state
        orchMirror.accept(m.state, m.version)
        // Null until orchestration has started. `pushOrchState` is inside the hook, so a push that
        // arrives before then is simply held in the mirror — which is right: `bootOrch` pushes once
        // as soon as there is anything to draw.
        if (onOrchCommit) onOrchCommit({ prev, next: m.state })
        else pushOrchState(m.state)
        return
      }
      if (m.t === 'orch-result') {
        const waiting = pendingOrchCalls.get(m.call)
        // An answer to a question nobody is waiting on any more — the deadline took it, or the
        // socket dropped and everything pending was failed. Dropped rather than logged: the message
        // is well formed and there is simply nobody left to hand it to.
        if (!waiting) return
        pendingOrchCalls.delete(m.call)
        clearTimeout(waiting.timer)
        waiting.resolve({ status: m.status, body: m.body })
        return
      }
      // A plugin's Host code posting to its panels (ctx.panels.post, PE-B part 1)
      if (m.t === 'plugin-panel-post') {
        panelGuests.deliverHostMessage(m.plugin, m.panel, m.message)
        return
      }
      // An agent's change waiting for the person in a plugin's panel, and its end (plugin agent tools design §3)
      if (m.t === 'plugin-attention' || m.t === 'plugin-attention-end') {
        send('plugins:attention', m)
        return
      }
      // A plugin's Host code changing one of its status bar items (batch C design §1a)
      if (m.t === 'plugin-status-text') {
        send('plugins:status-text', { plugin: m.plugin, item: m.item, text: m.text })
        return
      }
      if (m.t !== 'orch-act') return
      // Asked before the Host removes a worktree folder (host S3, the ruling on plan risk 3):
      // whatever this app runs itself, not through the Host, in or below the path — a local fallback
      // session, terminal, run or chat session spawned while the Host was not answering. Not an
      // `OrchServerDeps` name (protocol.ts's doc comment on HOST_ACT_PATH_IN_USE), so it is answered
      // here rather than through the table below. The aggregation itself is `appPathInUse`
      // (src/main/host/localPathInUse.ts), tested there; this is only the wiring.
      if (m.act === HOST_ACT_PATH_IN_USE) {
        const [p] = Array.isArray(m.args) ? m.args : []
        // Fix round 1, M2: a malformed ask, or `appPathInUse` throwing, answers `ok:false` rather than
        // `null` — `null` means "free", and the Host keeps the folder on anything but a clean answer
        // (askApp in src/host/worktrees.ts turns a rejection into a reason to keep it).
        if (typeof p !== 'string') {
          client.send({ t: 'orch-acted', call: m.call, ok: false, error: `${HOST_ACT_PATH_IN_USE} needs a path` })
          return
        }
        try {
          const value = appPathInUse({ sessions: core.sessions, terminal: core.terminal, run: core.run, chat: core.chat }, p)
          client.send({ t: 'orch-acted', call: m.call, ok: true, value })
        } catch (err) {
          client.send({ t: 'orch-acted', call: m.call, ok: false, error: err instanceof Error ? err.message : String(err) })
        }
        return
      }
      // Slack in the Host (P10): a Slack card answer for a chat this app writes. Not an OrchServerDeps name,
      // like the one above. answerSlackCard never rejects; the catch is the net under it.
      if (m.act === HOST_ACT_SLACK_ANSWER) {
        void answerSlackCard(core.chat, m.args)
          .then((value) => client.send({ t: 'orch-acted', call: m.call, ok: true, value }))
          .catch((err: unknown) => client.send({ t: 'orch-acted', call: m.call, ok: false, error: err instanceof Error ? err.message : String(err) }))
        return
      }
      if (m.act === HOST_ACT_CHAT_INTERRUPT) {
        void interruptChat(core.chat, m.args).then((value) => client.send({ t: 'orch-acted', call: m.call, ok: true, value }))
        return
      }
      if (m.act === HOST_ACT_CHAT_MODELS || m.act === HOST_ACT_CHAT_SET_MODEL) {
        void (m.act === HOST_ACT_CHAT_MODELS ? chatModels(core.chat, m.args) : setChatModel(core.chat, m.args)).then((value) => client.send({ t: 'orch-acted', call: m.call, ok: true, value }))
        return
      }
      // One thing the Host cannot do itself — spawn a session, touch a worktree (design §5). The
      // table it is answered from is `orch.deps`, the one this process builds for the command layer;
      // `answerOrchAct` has the reasoning, and never throws, because a rejection here would leave the
      // Host waiting for a reply that is never coming.
      // `yieldsDispatch`: the three S5 starts are not run for a Host that drives dispatch (m6 ruling,
      // answerOrchAct's comment), read at the ask like every other `hostDrives()` answer.
      void answerOrchAct({ deps: orch?.deps ?? null, act: m.act, args: m.args, yieldsDispatch: orchHostDrives() }).then((r) =>
        client.send(
          r.ok
            ? { t: 'orch-acted', call: m.call, ok: true, value: r.value }
            : { t: 'orch-acted', call: m.call, ok: false, error: r.error }
        )
      )
    })
    // Nothing is coming back on a socket that is gone. Armed before `start()` so the very first
    // connection's drop is covered too. §3.3: also closes every Work Unit operation a merge's `begin`
    // opened and whose `end` will now never come.
    client.onDisconnect(() => {
      failPendingOrchCalls('the connection to the Host dropped')
      hostGitOps.hostGone()
    })
    client.start()

    const transport = {
      send: (m: ClientMessage): boolean => hostClient?.send(m) ?? false,
      onHostMessage: (cb: (m: HostMessage) => void) => hostClient?.onMessage(cb) ?? ((): void => {}),
      onHostGone: (cb: () => void) => hostClient?.onDisconnect(cb) ?? ((): void => {}),
      // hostLog, not orchLog: this is the Host failure log every other line in startHostClient uses,
      // and the one path here (a caller's onExit throwing while ptyFactory.ts ends a refused spawn)
      // must still be recorded on a start where the orchestration wiring never came up, which is
      // exactly when orchLog is a no-op.
      log: (m: string) => hostLog(`host: ${m}`),
      // A spawn the Host never answered. **Only a Host too old for the heartbeat is judged by this.**
      // One that answers pings is already being asked the question directly and far more often, and a
      // spawn going missing there is a fault in that one spawn, not a Host that has stopped
      // answering — calling it unresponsive would be undone by the next pong a few seconds later, and
      // all it would leave behind is a banner that flickered (design F4).
      unanswered: (what: string) => {
        if (hostClient && !hostSpeaksPing(hostClient.status())) hostClient.markUnresponsive(`the Host is not answering: ${what}`)
      }
    }
    const { factory, attach } = createHostPtyFactory(transport)
    // The same transport, for line processes (chat-sessions design §6.5).
    const procFactory = createHostProcFactory(transport)

    // How long reattaching is willing to wait for the first handshake's outcome before deciding the
    // Host is not there. READY_TIMEOUT_MS is the sum of the two sequential phases `ready()` (armed
    // from `client.start()`, above) can be waiting out — HostClient has not reached a peer yet, or it
    // has and is waiting on that peer's hello — computed by client.ts itself so it cannot drift from
    // the constructor above, which overrides neither of the two constants that sum depends on. A
    // timeout smaller than that sum can expire mid-handshake — reading a merely slow Host the same as
    // no Host at all, permanently, since nothing re-checks a hello that lands after this has already
    // given up.
    //
    // Time spent installing the runtime inside `spawnHost` does not count against it (`ready`'s own
    // note), and that install is itself bounded by INSTALL_TIMEOUT_MS — so this wait, and the
    // `bootOrch` wait behind it, stay bounded while a slow first install is not read as "no Host".
    // `host.replace` below waits through the same `ready()`, so it gets the same treatment.
    const HOST_READY_MS = READY_TIMEOUT_MS

    /** One round trip: ask for the list and resolve on the reply, giving up after five seconds so a
     *  silent Host cannot hold the startup open.
     *
     *  **Giving up resolves `null`, not `[]`.** They are opposite answers: `[]` is the Host telling us
     *  it holds nothing, and `null` is the Host telling us nothing at all. Everything downstream is
     *  deciding whether a worker died, and reading the second as the first closes the Dispatch of a
     *  worker that is demonstrably still running — the pty is still there, and the late `pty-listed`
     *  lands after `off()` and is dropped, so nothing adopts it and nothing kills it either. */
    const listPtys = (t: typeof transport): Promise<PtyEntry[] | null> =>
      new Promise((resolve) => {
        const done = (entries: PtyEntry[] | null): void => {
          clearTimeout(timer)
          off()
          resolve(entries)
        }
        const off = t.onHostMessage((m) => {
          if (m.t === 'pty-listed') done(m.entries)
        })
        const timer = setTimeout(() => done(null), 5_000)
        timer.unref?.()
        // A send that does not go out is the connection having dropped between `ready()` and here.
        // Answered now rather than after five seconds of waiting for a reply to a question nobody
        // heard — and answered `null`, because a Host that was there a moment ago still has its ptys.
        if (!t.send({ t: 'pty-list' })) done(null)
      })
    // The one message that already asks the Host what it holds, handed to the `host.holdings` IPC so
    // the Info tab's row does not invent a second way to ask the same question.
    hostPtyList = () => listPtys(transport)
    // listPtys's twin for line processes.
    const listProcs = (t: typeof transport): Promise<PtyEntry[] | null> =>
      new Promise((resolve) => {
        const done = (entries: PtyEntry[] | null): void => {
          clearTimeout(timer)
          off()
          resolve(entries)
        }
        const off = t.onHostMessage((m) => {
          if (m.t === 'proc-listed') done(m.entries)
        })
        const timer = setTimeout(() => done(null), 5_000)
        timer.unref?.()
        if (!t.send({ t: 'proc-list' })) done(null)
      })
    hostProcList = () => listProcs(transport)

    /** One command, its stdout, and a deadline. `shell: false` (the default): every argument here is
     *  built in hostProcess.ts from a number, and a shell would only add a way to misread it. */
    const run = (file: string, args: string[], timeout: number): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(file, args, { timeout, windowsHide: true }, (err, stdout) => {
          if (err) reject(err)
          else resolve(String(stdout))
        })
      })

    /**
     * Ends a Host that cannot be asked to leave, and answers what happened.
     *
     * `retire` is a message, and the Host this runs for does not read its socket — that is what makes
     * it the case it is (design F5). So the pid is used instead, and because a pid is not a name, the
     * executable behind it is read back first. Anything but a match leaves the process alone: the
     * number can come from a file an earlier Host left behind, and Windows reuses pids.
     */
    const endUnresponsiveHost = async (): Promise<string | null> => {
      const status = client.status()
      // From the handshake when there was one; otherwise from what the Host wrote down at startup,
      // which is the only source for the Host that never said hello (design F3).
      let pid = status.pid
      if (pid === null) {
        try {
          const rec = parseHostPidFile(readFileSync(hostPidFilePath(profileDir), 'utf8'))
          pid = rec?.pid ?? null
        } catch {
          /* no file, or nothing readable in it — there is simply no pid to act on */
        }
      }
      if (pid === null) return 'no pid to end'
      const expectedExe = runtime?.paths.exePath ?? process.execPath
      // A Host started before the runtime's executable was renamed runs from the old name, and is ours too
      const expectedExes = runtime ? [runtime.paths.exePath, runtime.paths.legacyExePath] : [process.execPath]
      const probe = executableProbe(process.platform, pid)
      let actualExe: string | null = null
      try {
        actualExe = probe
          ? parseExecutablePath(await run(probe.file, probe.args, 5_000))
          : // linux: the kernel already knows, and reading a symlink beats spawning anything.
            await fs.readlink(`/proc/${pid}/exe`).catch(() => null)
      } catch (err) {
        hostLog(`host: could not read what pid ${pid} is: ${String(err)}`)
      }
      const plan = hostKillPlan({ platform: process.platform, expectedExes, actualExe })
      if (plan === 'skip-gone') {
        hostLog(`host: pid ${pid} is no longer running — nothing to end`)
        return null
      }
      if (plan === 'skip-mismatch') {
        // Said in a sentence the Info tab shows, because this is the one outcome a person has to act
        // on themselves: something else holds the address, and the app will not end a process it
        // cannot prove is its own.
        hostLog(`host: pid ${pid} is ${actualExe ?? 'unknown'}, not this app's Host (${expectedExe}) — left alone`)
        return `pid ${pid} is not this app's Host, so it was not ended`
      }
      const kill = killHostCommand(process.platform, pid)
      try {
        if (kill) await run(kill.file, kill.args, 10_000)
        else process.kill(pid, 'SIGKILL')
        hostLog(`host: ended the Host that was not answering (pid ${pid})`)
        return null
      } catch (err) {
        hostLog(`host: could not end pid ${pid}: ${String(err)}`)
        return `the Host (pid ${pid}) could not be ended`
      }
    }

    /** One replacement at a time. Shared by the automatic rule and the Info tab's button, which is
     *  what keeps a click during an automatic replacement from retiring the Host that was just
     *  started. */
    let replacing = false
    const replaceHost = async (why: string): Promise<HostStatus> => {
      if (replacing) return client.status()
      replacing = true
      const was = client.status()
      hostLog(`host: replacing the Host (${was.hostVersion ?? '?'}, pid ${was.pid ?? '?'}) ${why}`)
      try {
        // A Host that answers is asked to leave; one that does not is ended. Both paths then go
        // through `restart()` below, which is what puts a new Host at the address either way.
        if (was.unresponsive) {
          const killProblem = await endUnresponsiveHost()
          if (killProblem) {
            // **Nothing was ended, so there is nothing to reconnect to but the same silent process.**
            // Reconnecting anyway is what the first version of this did, and it lies twice over: the
            // peer answers the handshake, so the app reports "connected" and logs a replacement that
            // did not happen, and fifteen seconds later the heartbeat puts it back exactly where it
            // was — with no trace of why the button did nothing. Measured in the dev app against a
            // stand-in Host running from another executable, 2026-09-22.
            hostLog(`host: the replacement stopped here — ${killProblem}`)
            client.markUnresponsive(killProblem)
            return client.status()
          }
        }
        // retire() stops the client too, which is what keeps the reconnect loop from putting the
        // very same Host back the moment the socket drops (the 1.3.18 failure, in the other
        // direction). restart() brings the loop back once the retire has settled.
        // announce: the Host ends what it holds on the way out, and the app must hear that even
        // though it is the one that asked (see retire's own comment). Harmless against a Host that
        // has just been killed: the message goes nowhere and the announce is what ends the handles
        // its ptys left behind.
        await client.retire({ announce: true })
        client.restart()
        await client.ready(READY_TIMEOUT_MS)
        const now = client.status()
        // Signal 0 asks whether the pid exists, and does nothing to it; EPERM also means it does.
        const oldAlive = ((): boolean => {
          if (now.connected || was.pid === null) return false
          try {
            process.kill(was.pid, 0)
            return true
          } catch (err) {
            return (err as NodeJS.ErrnoException).code === 'EPERM'
          }
        })()
        hostLog(replacementLogLine({ now, oldPid: was.pid, oldAlive }))
        return now
      } finally {
        replacing = false
      }
    }
    hostReplace = () => replaceHost('on request')

    /** The automatic rule: a Host that should not go on running is replaced the first moment it holds
     *  nothing. Two reasons qualify — it is older than this app, or the runtime under it is missing
     *  files (design F6). Asked after every `pty-exit` the Host reports and once after the startup
     *  sweep; each ask is one `pty-list` round trip, plus one `proc-list` when the Host speaks procs,
     *  and they do not overlap. */
    let checking = false
    const replaceWorthy = (): boolean => client.status().outdated || client.status().runtimeIncomplete
    const maybeReplace = async (why: string): Promise<void> => {
      if (checking || replacing || quittingForHost || !replaceWorthy()) return
      checking = true
      try {
        const [entries, procEntries] = await Promise.all([listPtys(transport), speaksProcs() ? listProcs(transport) : Promise.resolve<PtyEntry[]>([])])
        // Unknown is not zero, for either list: a Host that should have answered and did not is not
        // replaced on a guess (hostReplaceDue's own rule).
        const holdings = entries !== null && procEntries !== null ? hostHoldings(entries, procEntries) : null
        const s = client.status()
        if (!hostReplaceDue({ outdated: s.outdated, runtimeIncomplete: s.runtimeIncomplete, holdings, inFlight: replacing, quitting: quittingForHost })) return
        await replaceHost(`${why}, and it holds nothing`)
      } catch (e) {
        hostLog(`host: the replacement check failed: ${String(e)}`)
      } finally {
        checking = false
      }
    }
    client.onMessage((m) => {
      if (m.t === 'pty-exit') void maybeReplace('after a pty exited')
      // A session the Host started for a CLI call (Host S2 design §2.3), taken back the way a restart
      // takes sessions back: its tab, rolling, attention and Slack all hang off the same adopter.
      // Through the queue, so it cannot race a sweep already walking the same entry, and through a
      // fresh `pty-list` rather than `m.entry`: an exit landing between this push and the queued
      // sweep is then already in the list, so a dead pty is never adopted as running. Its exit is
      // the Host's in that case, because nothing here sent `pty-attach` for it (R2).
      if (m.t === 'pty-opened')
        void takeSessionsBack('the Host opened a session', m.entry.id).catch((e) =>
          hostLog(`host: could not take back the session the Host opened: ${String(e)}`)
        )
      // The chat twin (`sessions create --kind chat`, CLI spec §14): one line process, sent once its start
      // settled, taken back through the same queue the way a Host chat roll's new proc is.
      if (m.t === 'proc-opened')
        void takeSessionsBack('the Host opened a chat session', undefined, m.procId).catch((e) =>
          hostLog(`host: could not take back the chat session the Host opened: ${String(e)}`)
        )
    })
    // Host S3 (R1, R7, §3.3): the file the Host just wrote, and a merge it ran. Neither throws, but
    // wrapped anyway — a listener that threw here would be an uncaught exception in the main process,
    // the same reasoning every other `onMessage` callback in this file is held to.
    client.onMessage((m) => {
      try {
        worktreeRoute.pushed(m)
        hostGitOps.pushed(m)
      } catch (err) {
        hostLog(`host: a worktrees-state or git-op push could not be applied: ${String(err)}`)
      }
    })
    // E1 §4: the Host wrote understanding.json, so the window reads it again. onHostPush never throws.
    client.onMessage((m) => {
      if (m.t === 'understanding-state') appUnderstanding.onHostPush(m.root)
    })
    // E2 §6: the Host wrote workUnits.json, or ignored a /goal. onHostPush never throws.
    client.onMessage((m) => appWorkUnits.onHostPush(m))
    // A session pty's size, to its tab: the tab shows the pty whole while a controller that typed last owns the size.
    client.onMessage((m) => {
      if (m.t === 'pty-size' && m.session !== undefined) send('session:pty-size', { sessionId: m.session, cols: m.cols, rows: m.rows, owned: m.owned })
    })

    /** One sweep: ask the Host what it is holding, hand each entry to the manager its note names,
     *  and report what that answer is worth to the restart cleanup. Run at startup, and again on a
     *  reconnect to the **same** Host — the onConnect wiring below is where that identity is judged.
     *
     *  **Sweeps queue behind each other rather than run side by side.** A drop and a reconnect while
     *  one is still waiting out its five seconds would otherwise put two `pty-list` round trips and
     *  two `reattachSessions` walks over the same entries — each adopting, and each asking the Host
     *  to replay the scrollback again. Queued rather than deduplicated: a sweep that came back with
     *  nothing is not an answer the next one can reuse. */
    let sweeps: Promise<unknown> = Promise.resolve()
    const takeSessionsBack = (why: string, only?: string, onlyProc?: string): Promise<SessionsTakenBack> => {
      const next = sweeps.then(() => sweep(why, only, onlyProc))
      // The queue must not break on a sweep that threw — the caller keeps that rejection.
      sweeps = next.catch(() => undefined)
      // IDE-04: what these sessions stood at before this app, or this connection, was there to hear it
      void next.then((back) => {
        if (back === null || back === 'unknown') return
        for (const id of back.sessions) void hostWiring?.declined?.takenBack(id)
        if (only === undefined && onlyProc === undefined) void needs.takenBack((id) => rollStateNow(id, true))
        else needs.changed()
      }, () => {})
      return next
    }
    // S6 §3.4: a Host roll's new pty is taken back through the same queue, ahead of its forwarded rekey.
    // The Host's respawn also pushed `pty-opened` (before `session-rolled`, in the same turn), so the
    // sweep that push queued usually adopts it first and this one finds it held — either way the pty is
    // adopted before the rekey goes out, and hostRollView.adopting is already true when the adopter runs.
    takeBackRolledPty = (ptyId) => takeSessionsBack('the Host rolled a session', ptyId)
    // Chat takeover: a Host chat roll's new line process, the same way, limited to that one proc.
    takeBackRolledProc = (procId) => takeSessionsBack('the Host rolled a chat session', undefined, procId)
    // The two roll pushes. `pushed` never throws.
    client.onMessage((m) => hostRollView.pushed(m))
    // S5b Task 8: an agent terminal session's state. `pushed` never throws.
    client.onMessage((m) => agentTerminalStates.pushed(m))
    // IDE-04: a Codex terminal's states, and a prompt only its screen shows. `pushed` never throws.
    client.onMessage((m) => {
      sessionAttention.pushed(m)
      needs.pushed(m)
      // A wait that now asks something else moves no verdict
      if (m.t === 'session-attention' || m.t === 'agent-terminal-state') needs.changed()
    })
    // The app's own Slack follows the agent sessions the same way the Host's does, while this app holds Slack: from the same two
    // pushes. `owns` is read per push, so a hand-over either way takes effect at the next one.
    if (slack) {
      const slackFeed = createSlackAgentFeed({
        notifier: slack.notifier,
        owns: () => slack.ownership.local(),
        lastAnswer: async (id) => {
          const r = await hostAcpSessions('sessions-read', { id, turns: 1 })
          const turns = (r.body as { turns?: unknown } | null)?.turns
          const last = Array.isArray(turns) ? (turns.at(-1) as { role?: unknown; text?: unknown } | undefined) : undefined
          return r.status === 200 && last?.role === 'assistant' && typeof last.text === 'string' && last.text.trim() !== '' ? last.text.trim() : null
        },
        // main's own environment: the one an agent terminal of this app's own Host inherits. A store that cannot be read
        // answers null and is told in the same log as the feed
        terminalAnswer: (id, c) => {
          const agentId = core.terminal.agentOf(id)?.agentId
          const registration = core.appSettings.getReviewerSettings().reviewers.find((r) => r.id === agentId)
          const ownDir = registration === undefined ? null : accountDirOf(registration)
          return agentLastAnswer(c.agentKind, c.conversationId, { env: process.env, homedir: os.homedir(), ownDir, log: (m) => hostWiring?.log(`host: ${m}`) })
        },
        log: (m) => hostWiring?.log(`host: ${m}`)
      })
      client.onMessage((m) => {
        slackFeed.agentTerminal(m)
        slackFeed.acpSession(m)
      })
    }
    // The same push is the scheduler's busy signal for an `agt_` session, its end, and its re-arm of a saved schedule.
    if (scheduler) {
      const tap = agentScheduleTap({ scheduler, savedConfig: (id) => core.schedulerConfig.get(id) })
      client.onMessage((m) => {
        const s = agentTerminalStateOf(m)
        if (s === null) return
        try {
          tap(s, 'terminal')
        } catch (err) {
          hostWiring?.log(`host: the scheduler could not take the state of ${s.id}: ${String(err)}`)
        }
      })
      // And an `acp_` chat session's, as a chat: busy and free, its end, a schedule moved to its checkpoint restart.
      const feed = createAcpScheduleFeed({
        scheduler,
        savedConfig: (id) => core.schedulerConfig.get(id),
        saveConfig: (id, c) => void core.schedulerConfig.set(id, c).catch(() => {}),
        deleteConfig: (id) => void core.schedulerConfig.delete(id).catch(() => {})
      })
      acpScheduleFeed = feed
      client.onMessage((m) => {
        try {
          feed.pushed(m)
        } catch (err) {
          hostWiring?.log(`host: the scheduler could not take an agent chat state: ${String(err)}`)
        }
      })
    }
    /** `only`: the Host id of the one pty a `pty-opened` named. Every other entry is left alone, and
     *  line processes are not asked for (`ReattachDeps.only`). `onlyProc`: the Host id of the one line
     *  process a chat roll's `session-rolled` named; the pty list is then not asked for
     *  (`ReattachDeps.onlyProc`). */
    const sweep = async (why: string, only?: string, onlyProc?: string): Promise<SessionsTakenBack> => {
      // Asked here rather than from inside reattach's `list` dep so the unanswered case can be its
      // own answer: reattach has no way to say "I was told nothing", and an empty list would have
      // it adopt nothing and report nothing adopted, which reads identically to a Host that really
      // is holding nothing.
      const entries = onlyProc !== undefined ? [] : await listPtys(transport)
      if (entries === null) {
        hostLog(
          'host: the Host did not answer the pty list — nothing was taken back, and what it is still running is unknown, so no worker is written off'
        )
        return 'unknown'
      }
      // Only a Host that announced the proc-* family is asked (protocol.ts's contract). A null answer
      // from one that did is "did not answer" — nothing is adopted, and the log says so. Hoisted once
      // for the three reads below rather than calling speaksProcs() again at each one.
      // Not asked at all for a sweep limited to one pty: a pty-opened never names a line process.
      const speaks = only === undefined && speaksProcs()
      // A Host that announced procs but wedges adds proc-list's 5 s to the pty list's 5 s; sequential
      // on purpose so the pty list's null can return first.
      const procEntries = speaks ? await listProcs(transport) : []
      if (procEntries === null) hostLog('host: the Host did not answer the proc list — no line process was taken back')
      const res = await reattachSessions({
        list: async () => entries,
        attach,
        sendAttach: (id) => transport.send({ t: 'pty-attach', id }),
        kill: (id) => transport.send({ t: 'pty-kill', id }),
        ...(speaks && procEntries !== null
          ? {
              listProcs: async () => procEntries,
              attachProc: procFactory.attach,
              sendAttachProc: (id) => transport.send({ t: 'proc-attach', id }),
              killProc: (id) => transport.send({ t: 'proc-kill', id })
            }
          : {}),
        // Asked per kind, because the id in the note is the manager's own, not the pty's. Exited does
        // not count as held: a reconnect's whole job is adopting the records the fabricated exit marked
        // exited. A terminal has no exited state to ask about — its exit deletes the entry.
        heldLive: (a) => {
          if (a.kind === 'session') return core.sessions.list().some((s) => s.id === a.id && s.status === 'running')
          if (a.kind === 'run') return core.run.get(a.id)?.status === 'running'
          if (a.kind === 'terminal') return core.terminal.holds(a.id)
          // An agent terminal session is held in the terminal manager under its session id (S5b Task 8), as a terminal is
          if (a.kind === 'agent') return core.terminal.agentOf(a.id) !== null
          if (a.kind === 'chat') return core.chat.info(a.id)?.status === 'running'
          return false
        },
        adopters: {
          session: (a) => {
            const info = core.sessions.adopt(a)
            if (!info) return false
            // The pty came back; the things the app hung off it did not. Rolling and Slack are
            // registered from the SessionInfo right after core.sessions.spawn() elsewhere in this
            // file, so registering the rebuilt one puts a recovered worker back on the same footing
            // (design §10) — including its tab: the renderer builds one from `session:created` the
            // same way it does for a freshly spawned session, since reattaching can land well after
            // the renderer has already mounted.
            // What the codex rollout watcher mapped for this session before the restart. Both blocks
            // below want it: the rolling chain cannot find it again, and neither can the watcher.
            const codexNote = codexRolloutFromNote(a.restore)
            const coordinator = rollCoordinatorForSession(info.id, core.sessions.list(), (id) => core.accounts.get(id))
            // The chain as it was registered before S6, moved into a function unchanged: a note with no
            // snapshot, or one a restore refused.
            const registerAsBefore = (): void => {
              // The `false` is `locate` (CodexRollingCoordinator.register's 4th argument): an adopted
              // session must not run the locate poll — see that parameter's own doc comment for why the
              // discovery it would run is actively harmful here, not merely useless. What it is handed
              // instead is the mapping itself, out of the same note the watcher wrote it into, so there
              // is nothing to discover and nothing to steal: the chain is mapped from registration and
              // rolls on its next limit like any other.
              //
              // A note with no mapping in it — the watcher never got to scan before the app went down —
              // registers unmapped, exactly as every adopted chain did before. Rolling is off for that
              // session, and with it this coordinator's two lookups: tabResumeTextFor, so handover and
              // update text degrade to the git-only form, and findLiveByCodexSession, the guard that
              // stops a conversation reopened from history being resumed while it is still live.
              if (coordinator === 'codexRolling')
                codexRolling?.register(
                  info,
                  codexNote?.rolloutPath,
                  false,
                  false,
                  // Absent when the mapping was handed to the watcher rather than scanned for — a roll's
                  // respawn is a `codex resume`, so the id is `info.resumeSessionId` and register reads
                  // it from there.
                  codexNote?.codexSessionId ?? undefined
                )
              else if (coordinator === 'rolling') rolling?.register(info)
            }
            // R18 (design §3A.5): who rolls this session, from its note and the Host's features, and its
            // Work Unit fork (preflight C10) — applyAdoptRolling has every decision; these are its acts.
            // `has` on the session's own coordinator (carry C-I1): a chain this app still holds is left as
            // it is — never restored over, and never registered a second time as a refused restore's
            // fallback. A coordinator of null (the account is gone) holds, restores and registers nothing.
            applyAdoptRolling(
              {
                restore: a.restore,
                hostRolls: hostSpeaksRolling(client.status()),
                rollAccounts: info.rollAccountIds?.length ?? 0,
                adopting: hostRollView.adopting(info.id),
                pendingFork: hostRollView.takePendingFork(info.id)
              },
              {
                has: () =>
                  coordinator === 'codexRolling'
                    ? (codexRolling?.has(info.id) ?? false)
                    : coordinator === 'rolling'
                      ? (rolling?.has(info.id) ?? false)
                      : false,
                restore: (snap, report) =>
                  coordinator === 'codexRolling'
                    ? (codexRolling?.restore(info, snap, { report }) ?? false)
                    : coordinator === 'rolling'
                      ? (rolling?.restore(info, snap, { report }) ?? false)
                      : false,
                registerAsBefore,
                unregister: () => {
                  rolling?.unregister(info.id)
                  codexRolling?.unregister(info.id)
                },
                // A Host roll: made locally in front of an older Host (held while a switch to writer
                // loads), never sent back to a work-units Host, which re-keyed it itself. Never throws.
                fork: (from) => appWorkUnits.fork(info.id, undefined, from, true),
                rememberForkSeen: (from) => core.sessions.remember(info.id, { forkSeen: from })
              }
            )
            // What rolling.state may ask the Host about (fix round 1, 4): a session its note says the Host rolls.
            if (a.restore.rolledBy === 'host') hostOwned.add(info.id)
            // The history guard's view of it (Task 13 wrote the native id into the note).
            if (typeof a.restore.nativeSessionId === 'string') adoptedNative.set(info.id, a.restore.nativeSessionId)
            // codexRollout is registered from the note when the note has a mapping, and left to
            // find the file itself when it does not. The distinction used to be "note or nothing",
            // and that skipped session was mute for the rest of its life: no usage chips, no turn
            // notifications, and — since the conversation view reads its transcript through
            // rolloutPathFor — an empty conversation for a session that was answering perfectly well
            // on the terminal. Measured: a codex session idle at the moment the app closed came back,
            // was asked a question, answered it, and the conversation view stayed blank.
            //
            // Why a mapping is handed over rather than searched for. The scan keys a rollout by
            // `findRollout({ since, cwd, ... })`, which for a freshly spawned session is safe because
            // since = the spawn moment: nothing else can have a newer file in the same cwd and
            // account, so "newest created after since" is this session's own file. An adopted
            // session's spawn was before the restart, and between then and the scan another session
            // can legitimately open in the same folder — "newest wins" would hand it that one and lock
            // the rightful session out through claimed().
            //
            // Why searching is nonetheless right when there is no mapping. A note with no path is a
            // session the watcher never mapped, which is a session that had written no rollout at all
            // — so there is no earlier file of its own to miss, and `since` is the moment it is taken
            // back rather than the moment it spawned. The remaining hazard, another session opening in
            // the same folder before this one says anything, is answered in the watcher itself: of the
            // entries still looking in one folder, only the one that started last may claim
            // (mayClaim). A session adopted hours ago waits until it is alone again, which is exactly
            // when the next file to appear really is its own.
            //
            // What is still lost either way: turns that completed while the app was closed are not
            // reported, and a session whose rollout was created in the last moments before the restart
            // but not yet mapped stays unmapped, because nothing created after the adoption will ever
            // be its file — codex appends to the one it already has.
            if (codexNote) {
              try {
                // The id goes in too, so `codexSessionIdFor` answers for an adopted session the way it
                // does for a scanned one — the scheduler learns its store key from it, and unlike a
                // resume there is no `info.resumeSessionId` carrying the same value.
                codexRollout?.register(info, codexNote.rolloutPath, codexNote.codexSessionId ?? undefined)
              } catch {
                /* A failed codex rollout-watcher registration does not block taking the session back */
              }
            } else if (coordinator === 'codexRolling') {
              // Codex, and nothing known about its rollout. Registered unmapped so the scan can pick
              // up the file its next turn creates — see the two paragraphs above for why that is safe
              // here and was not before. `coordinator` is what says this is codex at all: it comes
              // from the account, and keeps "the account is gone" as its own answer.
              try {
                codexRollout?.register(info)
              } catch {
                /* A failed codex rollout-watcher registration does not block taking the session back */
              }
            }
            if (info.slackNotify === true) {
              try {
                slack?.notifier.register(info, { thread: notedThreadOf(a.restore) })
              } catch {
                /* A failed Slack registration does not block taking the session back */
              }
            }
            // The schedule, on the same footing as rolling and Slack. The schedule itself is not in
            // the note — see `scheduleForAdoptedSession` for why the store is the truth — but the key
            // to read it under may be: claude's comes out of its statusLine capture file, and codex,
            // which writes no statusLine, has only the id its rollout watcher mapped and left in the
            // note. Before that id was written down, a scheduled codex session lost its schedule at
            // every restart. Fire-and-forget: the lookup reads a file, this adopter is synchronous, and
            // a session that comes back without its schedule is still a session that came back.
            void (async () => {
              const schedule = scheduleForAdoptedSession(
                info,
                extractStatusLineSession(await core.statusLinePayload(info.id)).sessionId ??
                  codexNote?.codexSessionId ??
                  null,
                (key) => core.schedulerConfig.get(key)
              )
              if (!schedule) return
              // The same two arguments spawn's own registration passes; the provider gates the
              // statusLine learning poll. `nextFireAt` runs from now, so a round that came due while
              // the app was down is not fired late — the coordinator's standing "a missed round is
              // ignored" policy.
              scheduler?.register({ ...info, schedule }, providerOf(core.accounts.get(info.accountId)))
              hostLog(`host: re-armed the schedule of session ${info.id}`)
            })().catch((err) => hostLog(`host: could not re-arm the schedule of session ${info.id}: ${String(err)}`))
            // The new half of a Host roll gets its tab from the forwarded `session:rolled`, which
            // re-points the old one (announcesAdopted); a created event here put a second tab beside it.
            try {
              if (announcesAdopted(hostRollView, info.id, (old) => core.sessions.list().some((x) => x.id === old)))
                send('session:created', info)
            } catch (err) {
              orchLog(`session:created emit failed session=${info.id}: ${String(err)}`)
            }
            return true
          },
          // Runs need no created-event of their own: RunManager.adopt's track() already fires
          // onStatus for every adopt the same as it does for a fresh start, and core.run.onStatus is
          // wired to send('run:status', ...) — the renderer's upsertRun adds a runId it has not seen
          // the same way it applies any other update.
          run: (a) => core.run.adopt(a) !== null,
          // Terminals had no such push, so a project panel already open when one was adopted showed
          // nothing until terminal.list(projectPath) was queried again — reopening the panel, or
          // reloading the project. 'terminal:created' is the terminal's 'session:created', and this
          // is the only site that emits it: both sweeps (startup and reconnect) come through here.
          //
          // **Emitted before reattach sends pty-attach**, which is what makes the tab's replay work:
          // the Host answers that attach with its ring buffer as ordinary terminal:data, and this
          // event has already put the tab on screen and its listener on the channel by the time that
          // round trip comes back.
          terminal: (a) => {
            const info = core.terminal.adopt(a)
            if (!info) return false
            try {
              send('terminal:created', info)
            } catch (err) {
              hostLog(`host: terminal:created emit failed terminal=${info.id}: ${String(err)}`)
            }
            return true
          },
          // S5b Task 8: an Antigravity or OpenCode session the Host started (note kind `agent`). Never a SessionManager
          // session (no SessionInfo, no account): the terminal manager holds its pty under the `agt_` session id (R6),
          // and the renderer hears `agentTerminal:created`, never `terminal:created`, which would put it in the bottom
          // panel. Without this adopter the sweep killed it as a note this build cannot read.
          agent: (a) => adoptAgentTerminal(a, { terminals: core.terminal, send, log: hostLog }),
          // A chat session comes back the same way a pty session does: the manager rebuilds its record
          // from the note, and `session:created` puts the tab back on screen — reattaching can land
          // well after the renderer has mounted, so without that event a session taken back
          // successfully would be invisible until the next reload.
          //
          // The rollout is registered from the note for exactly the reason the pty adopter's own is
          // (see its long comment above): an adopted session's file was created before the restart, so
          // the watcher's "newest in this cwd since now" scan would either miss it or claim another
          // session's. A note without the pair is left to that scan, which is safe here for the same
          // reason it is there — no mapping means the session had written no rollout to miss.
          chat: (a) => {
            // Asked before the adoption replaces it: a record from before (a reconnect) had its tab.
            const appHeldNew = core.chat.has(a.id)
            const info = core.chat.adopt(a)
            if (!info) return false
            // Chat takeover (Task 9): who rolls it (R8) and whether its tab is announced. `defer` is
            // already answered: reattach's `deferProc` never hands this adopter a proc the Host is
            // still starting.
            const plan = chatAdoptPlan({
              restore: a.restore,
              hostSpeaksChatTakeover: hostSpeaksChatTakeover(client.status()),
              rollAccounts: info.rollAccountIds?.length ?? 0,
              adopting: hostRollView.adopting(info.id),
              appHoldsOld: (old) => core.chat.has(old),
              rolledFrom: hostRollView.rolledFrom(info.id),
              appHeldNew
            })
            const rolloutPath = typeof a.restore.rolloutPath === 'string' ? a.restore.rolloutPath : undefined
            const threadId = typeof a.restore.threadId === 'string' ? a.restore.threadId : undefined
            // Everything but a thread-bearing note is registered here. A thread-bearing one makes
            // core.chat.adopt's adapter re-enter its ready state synchronously, and the chat
            // subscriber above already registers that case — registering it again here would be a
            // duplicate. Without a thread the subscriber never fires at all, so both remaining cases
            // belong to this line: a path is handed straight over (mapped), and a note carrying
            // neither is registered unmapped so the watcher's own scan can find the file its next turn
            // creates — the same "no mapping means nothing to miss" reasoning as the pty adopter's.
            if (threadId === undefined) {
              try {
                // A chat session's turn end is announced from the protocol (`onChatEvent`), so the
                // watcher's callback stays off here as it does in the `ready` branch.
                codexRollout?.register(info, rolloutPath, undefined, { notifyTurns: false })
              } catch (err) {
                /* A failed rollout-watcher registration does not block taking the session back */
                hostLog(`host: chat ${info.id} rollout registration failed: ${String(err)}`)
              }
            }
            // The roll chain, re-registered from the note as the pty adopter does — the chain the note
            // records is the whole of what rolling knows about this session, and without this the
            // session comes back with its accounts listed and no coordinator watching it. The codex
            // arguments are the pty adopter's own, for the reasons its long comment gives: `false` for
            // sameAccount (a reopened conversation's limit records may only be believed for the account
            // that wrote them) and `false` for locate (an adopted session's file predates the search
            // window, so the scan would either miss it or claim another session's), with the note's
            // path and thread id handed over instead. Unlike the rollout registration above, this runs
            // for a thread-bearing note as well: the synchronous `ready` it produces reaches the
            // subscriber's `attachChat`/`onChatMeta` before this line has registered anything, so those
            // calls find no chain and return. codex is handed the pair here instead; claude's arrives
            // just after, from the transcript lookup that same `ready` started — it resolves on a later
            // microtask, so it cannot run before this line.
            //
            // Chat takeover (Task 9, R8): a chain the Host marked (`rolledBy: 'host'`) in front of a Host
            // that takes chats over stays the Host's — no chain here, and one this app still held from
            // before a socket drop goes. Otherwise applyAdoptRolling decides as it does for a pty: the
            // snapshot the note carries is restored (a Host-marked one in front of an older Host too,
            // reported, since that Host ran it), and a note without one registers as before. Chat
            // sessions make no Work Unit, so the fork acts are no-ops.
            if ((info.rollAccountIds?.length ?? 0) >= 1) {
              try {
                const coordinator = rollCoordinatorForSession(info.id, core.chat.list(), (id) => core.accounts.get(id))
                const unregister = (): void => {
                  rolling?.unregister(info.id)
                  codexRolling?.unregister(info.id)
                }
                if (plan.rolling === 'host') unregister()
                else
                  applyAdoptRolling(
                    {
                      restore: a.restore,
                      hostRolls: hostSpeaksChatTakeover(client.status()),
                      rollAccounts: info.rollAccountIds?.length ?? 0,
                      adopting: hostRollView.adopting(info.id),
                      pendingFork: hostRollView.takePendingFork(info.id)
                    },
                    {
                      has: () =>
                        coordinator === 'codexRolling'
                          ? (codexRolling?.has(info.id) ?? false)
                          : coordinator === 'rolling'
                            ? (rolling?.has(info.id) ?? false)
                            : false,
                      restore: (snap, report) =>
                        coordinator === 'codexRolling'
                          ? (codexRolling?.restore(info, snap, { report }) ?? false)
                          : coordinator === 'rolling'
                            ? (rolling?.restore(info, snap, { report }) ?? false)
                            : false,
                      registerAsBefore: () => {
                        if (coordinator === 'codexRolling') codexRolling?.register(info, rolloutPath, false, false, threadId)
                        else if (coordinator === 'rolling') rolling?.register(info)
                      },
                      unregister,
                      fork: () => {},
                      rememberForkSeen: () => {}
                    }
                  )
              } catch (err) {
                /* A failed rolling registration does not block taking the session back */
                hostLog(`host: chat ${info.id} rolling registration failed: ${String(err)}`)
              }
            }
            // The schedule, re-armed as the pty adopter does (scheduleForAdoptedSession): the store is
            // the truth, and the key is the thread id the note carries. A note without one is a chat
            // session that never had a turn — nothing to re-arm; its schedule, if any, was never
            // persisted either.
            if (info.threadId) {
              const schedule = scheduleForAdoptedSession(info, info.threadId, (key) => core.schedulerConfig.get(key))
              if (schedule) {
                try {
                  scheduler?.register({ ...info, schedule }, providerOf(core.accounts.get(info.accountId)))
                  hostLog(`host: re-armed the schedule of chat session ${info.id}`)
                } catch (err) {
                  hostLog(`host: could not re-arm the schedule of chat session ${info.id}: ${String(err)}`)
                }
              }
            }
            if (info.slackNotify === true) {
              try {
                slack?.notifier.register(info, { thread: notedThreadOf(a.restore) })
              } catch {
                /* A failed Slack registration does not block taking the session back */
              }
            }
            // What rolling.state may ask the Host about, as for a pty: a chat its note says the Host rolls.
            if (plan.rolling === 'host') hostOwned.add(info.id)
            // The new half of a Host chat roll gets its tab from the forwarded `session:rolled`, which
            // re-points the old one (Review Focus 1); a created event here would put a second tab beside it.
            if (plan.announce) {
              try {
                send('session:created', info)
              } catch (err) {
                hostLog(`host: session:created emit failed chat=${info.id}: ${String(err)}`)
              }
            }
            // Fix round 1, M1: the new half of a Host roll found before its push (or with no push
            // coming) re-points the old tab now, through the view, which then forwards no second rekey.
            else if (plan.repoint !== null) hostRollView.repointed(plan.repoint, info, plan.dest)
            return true
          }
        },
        log: (m) => hostLog(`host: ${m}`),
        // P5: a chat proc the Host is still starting (its handshake and carry-on) is left to it; the
        // `session-rolled` push, which comes only after the key is cleared, takes it back.
        deferProc: (e) => e.meta?.kind === 'chat' && hostStartingDefers(e.meta.restore, hostSpeaksChatTakeover(client.status())),
        // Final review I1: the carry-on of a proc the Host rolled and could not type into (the app held
        // it when the handshake ended) goes out now that this app is its writer, once, by P4's rule.
        afterAttachProc: (e) => {
          if (e.meta?.kind === 'chat' && hostCarryOnIsOurs(e.meta.restore, hostSpeaksChatTakeover(client.status())))
            core.chat.sendCarryOn(e.meta.id)
        },
        only,
        onlyProc
      })
      // procEntries === null here means a speaking Host did not answer the proc list: chats is then
      // not a fact, the same reason a null pty list returns 'unknown' above rather than an empty list.
      if (speaks && procEntries === null) res.chatsUnknown = true
      // adopted counts every kind taken back; only chats are broken out because only they are new.
      hostLog(`host: took back ${res.adopted} (of which ${res.chats.length} chat process(es)), refused ${res.refused} (${why})`)
      // An outdated Host that came back holding nothing is replaced now rather than at the next
      // pty-exit, which for an empty Host would never come.
      void maybeReplace(`${why}, sweep done`)
      return res
    }

    /**
     * Where a new pty or line process goes: the Host, or this app's own child.
     *
     * **Driven by the status rather than by the handshake**, which is the difference that matters. A
     * handshake is one direction only, and a Host that stops answering never has another one — so the
     * routers stayed pointed at a Host that could not spawn anything, and every session started after
     * that sat pending until its deadline (2026-09-22, design F1). Now the same rule runs on every
     * transition: answering, route to it; not answering, route to the app, so a person can keep
     * working while the Info tab offers to restart it.
     *
     * Only ever changes what the *next* spawn reaches — a handle already handed out keeps the factory
     * it came from (see ptyRouter's own tests), which is what makes running this on every transition
     * safe.
     */
    const routeByStatus = (s: HostStatus | undefined): void => {
      const live = s?.connected === true && s.unresponsive === false
      core.ptyRouter.use(live ? factory : null)
      // A proc-spawn to a Host that does not speak procs gets neither proc-spawned nor proc-failed,
      // so that handle would wait out its deadline for nothing. The app's own child is the honest
      // answer until such a Host is replaced.
      core.procRouter.use(live && speaksProcs() ? procFactory.factory : null)
    }
    client.onStatusChange((s) => {
      routeByStatus(s)
      if (!s.connected) needs.hostGone()
      // Who owns Slack follows the same status (P5): a Slack-owning Host takes it at once, and one that goes
      // away hands it back after the grace.
      try {
        slack?.ownership.status(s)
      } catch (err) {
        hostLog(`host: the Slack ownership could not follow a status change: ${String(err)}`)
      }
      // Host S3 (R1, R3): the same transition this status subscription already drives ptyRouter and
      // procRouter by also decides whether worktrees.json writes go to the Host or to the file here.
      void worktreeRoute.status(s).catch((err) => hostLog(`host: worktrees status change failed: ${String(err)}`))
      // **Pushed, not left to the Info tab's poll.** That poll runs every thirty seconds, which is
      // fine for a Host that is merely outdated and wrong for one that has stopped answering: the
      // person is looking at the screen at that exact moment, because a session did not open, and
      // half a minute of a stale "연결됨" is the silence this whole change is about (measured in the
      // dev app, 2026-09-22).
      try {
        send('host:status', s)
      } catch (err) {
        hostLog(`host: could not tell the window about a status change: ${String(err)}`)
      }
    })

    /** Which Host this app's ptys belong to, as `${pid}@${startedAt}` from the last `hello`, or null
     *  before the first one. The pair is what separates the two things a reconnect can mean. */
    let heldBy: string | null = null
    hostClient.onConnect((h) => {
      const answered = `${h.pid}@${h.startedAt}`
      const previous = heldBy
      const means = hostHandshakeMeans(previous, answered)
      heldBy = answered
      // **Installed on every handshake, not only the one the boot chain acts on.** Here, and not at the
      // top of this function, for the reason it always was: a pty spawned before the handshake
      // completes has its pty-spawn silently dropped by HostClient.send and sits pending forever. What
      // changed is the other end — installing it only from the boot chain left one corner where the
      // router stayed on node-pty while the Host answered: a first handshake that lands after
      // `ready()` has given up. A later reconnect would then sweep and adopt the Host's ptys into a
      // router still pointing at node-pty, so every pty spawned after that would be marked as the
      // app's own while the Host really owned them — and the quit path would kill the very sessions
      // this branch exists to keep. (The ones adopted by that sweep are marked by `attach` and are
      // safe either way.)
      // Idempotent: `use` is one assignment of the same object, and it only changes which factory the
      // *next* spawn reaches, never a handle already handed out (see ptyRouter's own tests).
      //
      // The routing itself is now decided by the status subscription below, which covers this moment
      // and the opposite one. Left here as well because this runs first for a handshake and the two
      // agree: one assignment of the same object either way.
      routeByStatus(hostClient?.status())
      // Refill the mirror. **Every handshake, including one from a Host that just replaced the one
      // that died** — the state is on disk and its successor opens the same file (design §6), so
      // what this app holds is stale in exactly the same way either way. `remirrorOrchState` is null
      // until `bootOrch` has filled the mirror itself, which is what keeps the first handshake from
      // asking twice.
      //
      // And the journal's settings, again (final review I1): a Job Continuity setting changed while the
      // socket was down sent a journal-reload that never arrived, so every greeting of a journal Host
      // sends one. Idempotent, and cheap.
      remirrorOrchState?.()
      appJournal.greeted()
      // How It Works follows this greeting (E1 §2): the answer is kept until the next one, and a switch
      // to the Host closes this app's store at once and hands the Host what it was writing.
      hostWritesUnderstanding = hostSpeaksUnderstanding(hostClient?.status() ?? { connected: false, features: [] })
      void appUnderstanding.onGreeting(hostWritesUnderstanding)
      // Session work units follow it too (E2 §3): a work-units Host makes this app a reader at once, an
      // older one makes it the writer, which loads the file the Host wrote and only then starts.
      void appWorkUnits.onGreeting(hostSpeaksWorkUnits(hostClient?.status() ?? { connected: false, features: [] }))
      // The first handshake belongs to the chain below, which is waiting on `ready()` for exactly this
      // moment; sweeping here as well would be the same sweep twice. It also covers the one case where
      // that chain has already given up before a peer ever said hello — a handshake that outlasts its
      // deadline, fails, and succeeds on the retry.
      if (means === 'first') {
        if (startupGaveUp) void offlineRolls.attached('a first handshake after the startup chain gave up')
        return
      }
      if (means === 'other-host') {
        // The Host this app's ptys lived in really did die, and its successor's registry is empty.
        // Nothing to take back: the handles have already ended themselves through onHostGone and each
        // manager has marked its record exited, which is the path design §11 names for this case.
        hostLog(`host: a different Host answered (${answered}, was ${previous}) — the ptys the old one held are gone`)
        // Its journal is the same file, so what it (or the one before it) rolled with no app is still
        // there to tell (fix round 1, M2). Nothing was adopted: the desktop notice counts it.
        void offlineRolls.attached('a different Host answered')
        void needs.takenBack((id) => rollStateNow(id, true))
        return
      }
      // The same Host, still holding the ptys whose handles ended when the socket dropped. Take them
      // back by id: `reattachSessions` rebuilds each manager's record over the exited one and the ring
      // buffer covers the gap (design §11). The result is not reported to `hostSessionsTakenBack` —
      // that promise answers the boot cleanup's one question and has long since settled.
      void takeSessionsBack('after a reconnect')
        .then((r) => offlineRolls.swept('after a reconnect', r))
        .catch((e) => hostLog(`host: taking sessions back after a reconnect failed: ${String(e)}`))
    })

    // Reported, not merely done: `bootOrch`'s restart cleanup waits on the outcome of this to learn
    // which workers are still running — see `hostSessionsTakenBack`'s own note. Every path out of the
    // chain settles it, with one of the three answers `SessionsTakenBack` names, and which one each
    // path gives is marked at the path.
    void hostClient
      .ready(HOST_READY_MS)
      .then(async (): Promise<SessionsTakenBack> => {
        if (!hostClient?.status().connected) {
          // **Two different failures share this branch, and they are not the same answer.** Nothing
          // ever accepted a connection: there is no Host, nothing could have survived, and `null`
          // says so — the pre-Host truth. Something did accept and then never finished the handshake,
          // or handshook and dropped: a Host is there, holding ptys we cannot enumerate, and `null`
          // there would have the cleanup close a live worker's Dispatch. `sawPeer` is the difference.
          startupGaveUp = true
          if (!hostClient?.sawPeer()) {
            hostLog('host: no Host, so terminals stay in the app exactly as before')
            return null
          }
          // Still not written off, and for the same reason: what that Host is running is unknown, and
          // guessing "nothing" would close a live worker's Dispatch. What is new is that this is no
          // longer where the story ends. The client has called it unresponsive, the routers have moved
          // to the app's own factory so work can continue, and the Info tab offers to end it
          // (docs/2026-09-22-host-unresponsive-recovery-design.md F1, F5). Before that, this line was
          // the last thing that happened about it, for the rest of the app's life.
          hostLog(
            'host: a Host answered the address but never finished the handshake — what it is still running is unknown, so no worker is written off'
          )
          return 'unknown'
        }
        // The routers are already on the Host: `routeByStatus` moved them the moment the handshake
        // landed, which is what makes `status().connected` true here in the first place.
        // Not awaited: the boot cleanup waits on this answer, not on Slack.
        return takeSessionsBack('at startup').then((r) => {
          void offlineRolls.swept('at startup', r)
          return r
        })
      })
      // Settles rather than rejecting, so `bootOrch` can await this without a try and nothing from
      // the Host throws into the app. `'unknown'`, not null: a reattach that blew up cannot say which
      // sessions it managed to take back, and there is certainly a Host — it answered the list a line
      // ago. Some of its ptys may be adopted, some orphaned, and none of that is evidence a worker
      // died. `reattachSessions` contains a bad entry itself, as a refusal, so getting here at all
      // means something systemic went wrong and guessing would be guessing badly.
      .catch((e): SessionsTakenBack => {
        hostLog(`host: taking sessions back failed: ${String(e)} — no worker is written off`)
        return 'unknown'
      })
      .then(settleSessionsTakenBack)

    hostWiring?.onHostClientReady({
      stop: () => client.stop(),
      retire: () => client.retire(),
      survivesUpdate: () => hostSurvivesUpdate
    })
  }
  // **A throw in here must not be allowed to leave `hostSessionsTakenBack` pending.** The settlement
  // above covers every asynchronous path, but the body has work ahead of that chain — `retireOlderHosts`
  // (awaited), then `hostAddress`, the client, `createHostPtyFactory` — and a failure there would leave
  // the promise unsettled for the app's whole life: `bootOrch` waits on it forever, so `startOrch`'s
  // `finally` never runs, `orchStarting` stays true, and every later toggle's `startOrch()` is a silent
  // no-op — orchestration would simply never start again, with nothing to see but the missing log
  // lines. `startHostClient` is async, so a failure anywhere in it — before or after its first `await`
  // — surfaces as a rejection rather than a synchronous exception, which is what `.catch` is for here
  // rather than `try`/`catch`.
  void startHostClient().catch((err) => {
    // Settle before logging: a throwing `hostWiring.log` must not leave this pending either — the same
    // ordering hazard the old `try`/`catch` had to avoid, now on the `.catch` side of it.
    //
    // `sessionsTakenBackOnFailure(hostClient?.sawPeer() ?? false)`, not always `null`: a rejection here
    // can land after `client.start()` already began connecting (a throw in `createHostPtyFactory`, or
    // in the trailing `onHostClientReady` wiring), and by then a Host may already be holding sessions
    // this app never took back. See `sessionsTakenBackOnFailure`'s own comment for the full reasoning.
    settleSessionsTakenBack(sessionsTakenBackOnFailure(hostClient?.sawPeer() ?? false))
    hostWiring?.log(`the Host wiring failed to start: ${String(err)} — the app runs without a Host`)
  })

  /** What the two handlers below answer when the Host wiring never ran at all — a partial build, or a
   *  packaging mistake. One object rather than two copies, because every field added to HostStatus has
   *  to reach both of them and a missed copy is a status that lies about itself. */
  const noHostStatus: HostStatus = {
    connected: false,
    protocol: null,
    hostVersion: null,
    startedAt: null,
    pid: null,
    problem: 'out/main/host.js was not found',
    outdated: false,
    unresponsive: false,
    runtimeIncomplete: false,
    features: []
  }
  ipcMain.handle('host.status', () => hostClient?.status() ?? noHostStatus)
  // Limits L3: the window reads it once at mount; changes arrive on 'host:driver'.
  ipcMain.handle('host.driver', () => hostDriverView?.current() ?? null)
  // The mirror tab reads the live workspaces once at mount; changes arrive on 'workspace:event'. Stop and
  // Close go to the Host (workspace-stop, workspace-close).
  ipcMain.handle('workspace.list', () => hostWorkspaceView?.current() ?? [])
  ipcMain.handle('workspace.stop', async (_e, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error(`INVALID_SESSION_ID: ${String(sessionId)}`)
    return (await hostWorkspaceView?.stop(sessionId)) ?? false
  })
  ipcMain.handle('workspace.close', async (_e, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error(`INVALID_SESSION_ID: ${String(sessionId)}`)
    return (await hostWorkspaceView?.close(sessionId)) ?? false
  })
  // The mirror tab's size (debounced in the window), which the Host gives the app's window.
  ipcMain.handle('workspace.size', async (_e, sessionId: unknown, size: unknown) => {
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error(`INVALID_SESSION_ID: ${String(sessionId)}`)
    const clamped = size === null ? null : clampAppSize(size)
    if (size !== null && clamped === null) return false
    return (await hostWorkspaceView?.size(sessionId, clamped)) ?? false
  })
  // How many of the running sessions would still be running after this app quits — the window-close
  // confirmation's question (App.tsx's closeWindow, then `quitConfirmBody`).
  //
  // A count, not a flag, and not derived from `host.status()` either. `connected` false covers both
  // "there was never a Host" and "the connection dropped while the Host kept running the ptys", which
  // are opposite answers here; and even `connected` true is the wrong question, because a session
  // spawned in the window before the Host answered is this app's own child and really does end with
  // it. `SessionManager` counts the ptys the router marked, which is the same fact `will-quit` acts
  // on.
  // Chat sessions counted alongside the ptys: a Host-owned line process survives this app quitting
  // exactly as a Host-owned pty does, and the question the confirmation asks is about work left
  // running, not about which manager was holding it.
  ipcMain.handle(
    'host.sessionsOutlivingApp',
    () => core.sessions.runningOutlivingApp().length + core.chat.runningOutlivingApp().length
  )
  // Whether those sessions also survive the *install*, which is a different question from whether
  // they survive this app process ending. On win32 they only do once the Host runs from its own
  // runtime; the renderer asks rather than assuming, because the fallback path (no runtime shipped,
  // or it could not be installed) is real and must not be promised over.
  // Waits for an install in flight: until it lands, whether the Host can run from its own runtime is
  // not known yet, and the install confirmation must not answer from a guess.
  ipcMain.handle('host.survivesUpdate', async () => {
    await runtimeInstaller.whenSettled()
    return hostSurvivesUpdate
  })
  // What the Host is holding, for the Info tab's Host row — the connection facts on their own say
  // nothing about whether a person's work survives closing the app.
  //
  // **Null when the Host did not say, never zeros.** `listPtys` already draws that distinction for
  // the restart cleanup and for the same reason: `[]` is the Host reporting an empty registry and
  // null is no answer at all, and a row that printed "0 sessions" while a Host was busy holding
  // twelve would be telling a person their work is about to be lost. Before the Host wiring has run
  // (no out/main/host.js) `hostPtyList` is null and so is the answer.
  //
  // It never rejects: `listPtys` resolves null on a failed send and on its own timeout, and nothing
  // else here can throw.
  ipcMain.handle('host.holdings', async () => {
    const [entries, procEntries] = await Promise.all([hostPtyList?.(), speaksProcs() ? hostProcList?.() : Promise.resolve<PtyEntry[]>([])])
    return entries ? hostHoldings(entries, procEntries ?? []) : null
  })
  // The Info tab's *Restart now*: retire the Host this app is connected to and start one from this
  // app's build, whatever the old one holds — the renderer has already told the person what ends
  // (design §6). Answers the status the new connection settled at, or the current status when the
  // Host wiring never ran.
  ipcMain.handle('host.replace', async (): Promise<HostStatus> => {
    if (hostReplace) return hostReplace()
    return hostClient?.status() ?? noHostStatus
  })

  // The conversation view (main/conversation.ts). open/more answer null rather than reject on a
  // missing or unreadable transcript — see that module's own doc; there is nothing here to translate.
  ipcMain.handle('conversation.open', (_e, sessionId: string) => conversationSessions.open(sessionId))
  ipcMain.handle('conversation.more', (_e, sessionId: string, before: number) =>
    conversationSessions.more(sessionId, before)
  )
  ipcMain.handle('conversation.close', (_e, sessionId: string) => {
    conversationSessions.close(sessionId)
  })
  // A chat tab that is not showing stops its reads until it shows again (performance audit R4)
  ipcMain.handle('conversation.pause', (_e, sessionId: string, paused: boolean) => {
    conversationSessions.pause(sessionId, paused === true)
  })
  // Independent of open/more/close — a fresh session sitting on a trust prompt is `waiting` while
  // `open` still answers null, so this reads core/sessions/attention.ts directly rather than folding onto
  // conversationSessions.
  ipcMain.handle('conversation.attention', (_e, sessionId: string) => conversationAttentionOf(attention, sessionId))
  ipcMain.handle('conversation.pendingPrompt', (_e, sessionId: string) => pendingPrompt.get(sessionId))
  // Same shape of thing and the same reason as `attention` above: the conversation view has no
  // statusline of its own, so what the CLI reports about the model is read on demand. Never throws —
  // core.statusLinePayload answers null for a session that has written nothing, and the extractor
  // answers nulls for anything it cannot read.
  ipcMain.handle('conversation.model', async (_e, sessionId: string) => {
    // A chat session's own adapter already knows its model — set once on start, and again on every
    // /model change — so it answers before any file would (a fresh claude chat session has not written
    // a transcript yet, and a fresh codex one no rollout), for both providers.
    const chatState = core.chat.state(sessionId) // null for an id core.chat does not hold (a pty session)
    if (chatState) return { model: chatState.model.model, effort: chatState.model.effort, cli: chatState.provider }
    // The account says which CLI this is; what has been read does not. An earlier version asked the
    // files — no statusline and no rollout meant Claude — and so called a codex session that had not
    // had a turn yet Claude, because a rollout only exists once there has been one. The same mistake
    // tabResumeTextFor's own comment above is about: an unknown provider is not Claude.
    const sessions = allSessions()
    const cli = providerOfSession(sessionId, sessions, (id) => core.accounts.get(id))
    if (cli === 'codex') {
      // codex keeps no statusline at all, so its rollout is the only place this exists — and it is
      // written a turn at a time, so a session that has not answered anything yet reports nothing.
      const rollout = codexRollout?.rolloutPathFor(sessionId) ?? null
      const fromRollout =
        rollout === null
          ? { model: null, effort: null }
          : await codexModelFor(rollout, readFileTail)
      return { ...fromRollout, cli }
    }
    return { ...extractStatusLineModel(await core.statusLinePayload(sessionId)), cli }
  })
  /**
   * Put something dropped or pasted into the composer on disk, and answer with its path.
   *
   * The pty carries text and nothing else, so an image cannot be handed to a CLI the way it is handed
   * to a chat box — what a CLI takes is a path it can read. This writes the bytes somewhere it can,
   * and the composer types the path into the message like any other word, which is also why the
   * person can see and edit exactly what will be sent.
   *
   * Under this app's own folder rather than the project: a picture someone pastes into a sentence is
   * not a file they asked to add to their repository, and writing there would show up in their next
   * `git status`.
   */
  ipcMain.handle(
    'conversation.attach',
    async (_e, sessionId: string, name: unknown, mime: unknown, base64: unknown) => {
      if (typeof name !== 'string' || typeof mime !== 'string' || typeof base64 !== 'string')
        throw new Error('INVALID_ATTACHMENT')
      const bytes = Buffer.from(base64, 'base64')
      if (bytes.byteLength === 0) throw new Error('EMPTY_ATTACHMENT')
      if (bytes.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('ATTACHMENT_TOO_LARGE')
      // The session id comes from the renderer and is a folder name here, so it is checked rather
      // than trusted — every id this app makes is a uuid or an `acp_` id, and nothing else may name a directory.
      if (!isAttachmentSessionId(sessionId)) throw new Error('INVALID_SESSION_ID')
      const dir = path.join(app.getPath('userData'), 'attachments', sessionId)
      await fs.mkdir(dir, { recursive: true })
      const file = path.join(dir, attachmentNameOf(name, mime, new Date(), ++attachmentNonce))
      await fs.writeFile(file, bytes)
      // Forward slashes: this is typed into a prompt, where a Windows backslash reads as an escape.
      return file.replaceAll('\\', '/')
    }
  )

  // What the model menu offers. The same list settings shows and the same per-account cache — the
  // models an account can reach depend on its subscription and its organisation's policy, so the CLI
  // is the only thing that knows them, and a list kept in this repository would be a guess that goes
  // quietly stale. Answers the empty list with a reason rather than throwing, for a session whose
  // account is gone.
  ipcMain.handle('conversation.models', async (_e, sessionId: string) => {
    const info = allSessions().find((s) => s.id === sessionId)
    if (!info) return { models: [], error: 'SESSION_GONE' }
    return modelsForAccount(info.accountId, false)
  })
  // What `@` offers in a Claude or Codex chat's composer (useComposerCompletion, which an agent chat shares and fills from
  // `files.quickOpen` instead). The walk behind it is cached per project (main/fileIndex.ts), so this is one
  // in-memory filter per keystroke rather than one tree walk. While the first walk of a project is
  // still under way this answers at once with what it has found, and says it is still indexing.
  ipcMain.handle('conversation.files', async (_e, sessionId: string, query: string) => {
    const session = allSessions().find((s) => s.id === sessionId)
    if (!session) return { paths: [], indexing: false }
    const found = session.cwd
      ? await fileIndex.lookup(session.cwd, query, CONVERSATION_FILE_MATCHES)
      : { paths: [], indexing: false }
    const files = found.paths
    // A walk that failed or ran out of time (a dead share): the menu stops asking and says so
    const unavailable = found.unavailable === true ? { unavailable: true as const } : {}
    // codex asks for a skill by mentioning it, the same way it mentions a file, so both belong in
    // the one list — skills first, being far fewer and named rather than found.
    let account: { provider?: string; configDir: string } | null = null
    try {
      account = core.accounts.get(session.accountId)
    } catch {
      account = null
    }
    if (account?.provider !== 'codex') return { paths: files, indexing: found.indexing, ...unavailable }
    const skills = filterFilePaths(
      await listCodexMentions(account.configDir),
      query,
      CONVERSATION_FILE_MATCHES
    )
    return {
      paths: [...skills, ...files].slice(0, CONVERSATION_FILE_MATCHES),
      indexing: found.indexing,
      ...unavailable
    }
  })
  // The chat pane (core/chat/manager.ts). The counterpart of the conversation block above for a
  // session whose kind is 'chat': where a terminal session is driven by writing bytes into its pty,
  // this one is driven by these seven calls, and everything it says back arrives on 'chat:event'.
  //
  // None of them check whether the id is a chat session's. The manager answers an id it does not hold
  // with the harmless nothing — a resolved promise, an empty model list, a null state — which is the
  // same convention `sessions.kill` has always had, and it means a stale renderer call arriving just
  // after a session exited is not an error anybody has to handle.
  // The composer: a person's turn, written marked as a person's (observe deferred fix round 2, Important a)
  ipcMain.handle('chat.send', (_e, sessionId: string, text: string) => core.chat.send(sessionId, text, { person: true }))
  ipcMain.handle('chat.interrupt', (_e, sessionId: string) => core.chat.interrupt(sessionId))
  ipcMain.handle('chat.answer', (_e, sessionId: string, requestId: string, answer: ChatAnswer) =>
    core.chat.answer(sessionId, requestId, answer)
  )
  ipcMain.handle('chat.setModel', (_e, sessionId: string, model: string, effort: string | null) =>
    core.chat.setModel(sessionId, model, effort)
  )
  ipcMain.handle('chat.setPermissionMode', (_e, sessionId: string, mode: unknown) => {
    // The renderer can only pick a row the adapter itself handed it, so a value that is not one of the
    // three is a bug rather than a choice — refused here rather than forwarded to the CLI.
    if (!isPermissionMode(mode)) throw new Error(`INVALID_PERMISSION_MODE: ${String(mode)}`)
    return core.chat.setPermissionMode(sessionId, mode)
  })
  // Chat takeover: the session's unattended permission policy (hold, or deny after 60 s), written into
  // its note so a Host carrying it on reads it. A value that is not one of the two is a bug.
  ipcMain.handle('chat.setUnattendedPermission', (_e, sid: string, v: unknown) => {
    if (!isUnattendedPermission(v)) throw new Error(`INVALID_UNATTENDED_PERMISSION: ${String(v)}`)
    return core.chat.setUnattendedPermission(sid, v)
  })
  ipcMain.handle('chat.listPermissionModes', (_e, sessionId: string) =>
    core.chat.listPermissionModes(sessionId)
  )
  ipcMain.handle('chat.listModels', (_e, sessionId: string) => core.chat.listModels(sessionId))
  ipcMain.handle('chat.listCommands', (_e, sessionId: string) => core.chat.listCommands(sessionId))
  // What the composer names before the first turn. A chat session is launched without `--model`, so
  // Claude runs whatever its settings say, and nothing in the handshake reports which model that is:
  // the model list carries no marker for the one in use and the initialize response carries no model at
  // all. `system/init` is the first word on it and it arrives with the turn, so until then these files
  // are the only source there is. Read in Claude's own order — local, then project, then user — and
  // read fresh rather than cached, since a person changing it is exactly why they would reopen a pane.
  // Never throws: a file that is missing or malformed is simply not a source.
  ipcMain.handle('chat.configuredModel', async (_e, sessionId: string) => {
    const session = allSessions().find((x) => x.id === sessionId)
    if (!session) return null
    let account: { provider?: string; configDir: string } | null = null
    try {
      account = core.accounts.get(session.accountId)
    } catch {
      account = null
    }
    // codex keeps its model on the thread and reports it back at thread/start, so it never needs this.
    if (!account || account.provider === 'codex') return null
    // A resumed conversation runs the model it was last on, not the settings' one: its transcript's
    // last reply names it. Only the tail is read — the last reply is near the end, and a long
    // conversation's file is large.
    if (session.threadId) {
      const resumed = await core.history
        .transcriptPathById(session.accountId, session.threadId)
        .then(async (p) => {
          if (!p) return null
          const handle = await fs.open(p, 'r')
          try {
            const { size } = await handle.stat()
            const length = Math.min(size, 256 * 1024)
            const buf = Buffer.alloc(length)
            await handle.read(buf, 0, length, size - length)
            return lastClaudeModelOf(buf.toString('utf8').split('\n'))
          } finally {
            await handle.close()
          }
        })
        .catch(() => null)
      if (resumed) return resumed
    }
    // Async, each folder asked through the probe budget first (models/configuredModel.ts).
    return readConfiguredModel({ cwd: session.cwd || undefined, configDir: account.configDir })
  })
  // What the pane reads once on mount, so a tab reopened (or a renderer reloaded) mid-conversation
  // shows the state the adapter is actually in rather than waiting for the next event to arrive.
  ipcMain.handle('chat.state', (_e, sessionId: string) => core.chat.state(sessionId))
  // design F5: the person pressed the offered "skip the toolchain and retry" button and confirmed, in
  // the renderer's own dialog, what that gives up — this is the only place that ever calls it (main
  // never chooses this on its own, per S7). `false` is a no-op: the id is unknown, the offer's own
  // conditions no longer hold, or a second click raced the first. `session:created` on success puts
  // the tab back the same way a Host reconnect does — the fresh `SessionInfo` this hands back has
  // `status: 'running'` again, which is what clears the exit banner in PaneGrid.
  //
  // Fix round 1 (Critical 1): the id comes back alive, but nothing that was watching it does on its
  // own. The first exit is no longer swallowed (F1/F2 report it immediately), so by the time a person
  // finishes reading the five-part confirm dialog, `onSessionExit` has already run in full — the
  // rolling chain disposed, the scheduler entry disposed, Slack's delayed exit notice long since
  // posted and its record deleted. The automatic retry this replaces never had this problem, because
  // it swallowed the exit before any of that ran. The precedent fix is the Host-reattach path just
  // above (`chat: (a) => { … }`), which re-registers the same three for exactly the same "the same id
  // comes back alive" reason; this follows it, treating the retry as what it actually is — a fresh
  // spawn that happens to keep its old id.
  ipcMain.handle('chat.retryWithBypass', (_e, sessionId: string) => {
    const info = core.chat.retryWithBypass(sessionId)
    if (!info) return false
    let account: Account | null = null
    try {
      account = core.accounts.get(info.accountId)
    } catch {
      account = null // the account was removed while the dialog sat open — schedule/rolling need it, Slack does not
    }
    const provider = account ? providerOf(account) : null
    const need = retryRegistrationsFor(info, provider)
    if (need.schedule && provider) {
      try {
        scheduler?.register(info, provider)
      } catch {
        /* A failed schedule re-registration does not block the retry */
      }
    }
    if (need.slack) {
      try {
        // With the thread its note names, like the adopters (Slack in the Host, the Task 4 carry): the
        // retry keeps the id and the root, and the chat manager carries the thread keys into it.
        slack?.notifier.register(info, { thread: notedThreadOf(core.chat.spawnNote(info.id) ?? {}) })
      } catch {
        /* A failed Slack re-registration does not block the retry */
      }
    }
    if (need.rolling === 'codexRolling') {
      try {
        codexRolling?.register(info)
      } catch {
        /* A failed rolling re-registration does not block the retry */
      }
    } else if (need.rolling === 'rolling') {
      try {
        rolling?.register(info)
      } catch {
        /* A failed rolling re-registration does not block the retry */
      }
    }
    send('session:created', info)
    return true
  })

  // system (Electron extras)
  // defaultPath is only where the dialog opens, so it changes nothing about security — the result is
  // already validated by run.start and run.saveConfigs. Omitting it (undefined), as NewSessionDialog does,
  // opens the dialog where the last pick was (dialogStartFolder.ts).
  ipcMain.handle('system.pickFolder', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: await dialogStart.startIn(defaultPath) })
    const picked = r.canceled ? undefined : r.filePaths[0]
    dialogStart.remember(picked)
    return picked ?? null
  })
  // Same spot and contract as pickFolder above, just 'openFile' instead of 'openDirectory'. Shared by
  // the run configuration file-path fields (node's file, python's file and interpreter, compose's
  // file, dockerfile's path, dotnet's project file).
  ipcMain.handle('system.pickFile', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: await dialogStart.startIn(defaultPath) })
    const picked = r.canceled ? undefined : r.filePaths[0]
    dialogStart.remember(picked)
    return picked ?? null
  })
  ipcMain.handle('system.pathExists', async (_e, p: string) => {
    try {
      await fs.access(p)
      return true
    } catch {
      return false
    }
  })
  // Checks both CLIs in parallel. The renderer only blocks entry to the app when both are missing, and
  // then gates starting a session on the CLI that the chosen account's provider needs.
  //
  // `cwd` 를 받는 이유: 이 검사는 세션이 실제로 돌 자리에서 돌아야 한다. PATH 앞의 toolchain 관리자
  // (Volta 등)는 그 폴더의 프로젝트 manifest 를 읽어 도구 버전을 정하므로, 앱의 cwd 에서 검사하면
  // 읽을 manifest 가 없어 무조건 통과하고 세션만 죽는다(설계 D3). 실패의 첫 줄을 함께 돌려준다 —
  // "없음"과 "이 폴더에서는 안 돎"은 사람이 할 일이 다르다.
  //
  // **On win32 the CLI is spawned by where PATH says it is, never by name** (security review
  // 2026-09-28, core/sessions/windowsExecutable.ts): this ran `cmd.exe /c claude --version` in the
  // chosen folder, and cmd.exe looks a bare name up in its current directory before PATH — so a
  // repository shipping a `claude.cmd` had it run the moment its folder was picked. A CLI PATH does
  // not know is reported missing without asking the folder.
  ipcMain.handle('system.checkCli', async (_e, cwd?: string) => {
    // A CLI installed since this app started is looked for on the Path Windows keeps too (windowsPath.ts)
    await ensureOnWindowsPath(['claude', 'codex'])
    await ensureInstallDirOnPath(['claude', 'codex']) // macOS and Linux: Claude Code installed since this process started (installDirPath.ts)
    const check = async (cli: string): Promise<{ ok: boolean; version?: string; error?: string }> => {
      // Off the thread (second pass M2-2): an offline drive on PATH held the app at every folder pick.
      const found = process.platform === 'win32' ? await warmWindowsExecutable(cli) : null
      return new Promise((resolve) => {
        const spawn =
          process.platform === 'win32'
            ? found === null
              ? null
              : { ...windowsSpawn(cli, ['--version'], () => found), shell: false }
            : { file: shellLine(cli, ['--version']), args: [], shell: true }
        if (spawn === null) return resolve({ ok: false })
        execFile(
          spawn.file,
          spawn.args,
          { shell: spawn.shell, timeout: 10_000, windowsHide: true, ...(cwd ? { cwd } : {}) },
          (err, stdout, stderr) => {
            if (!err) return resolve({ ok: true, version: stdout.trim() })
            const line = String(stderr)
              .split('\n')
              .map((l) => l.trim())
              .find((l) => l.length > 0)
            resolve({ ok: false, ...(line ? { error: line.slice(0, 200) } : {}) })
          }
        )
      })
    }
    const [claude, codex] = await Promise.all([check('claude'), check('codex')])
    return { claude, codex }
  })
  /**
   * Installs one of the two CLIs with the command its own vendor documents for this platform
   * (core/install/cliInstall.ts holds the table and the reasoning).
   *
   * Reached only from the screen that appears when neither CLI is present — the app is a launcher for
   * them, so with both missing there is nothing to launch and nothing else to do. Output is streamed
   * to that screen as it arrives: an installer that runs behind a spinner and then says "failed" tells
   * nobody anything, and this is the one screen a person cannot get past.
   *
   * One at a time. Two installers writing to the same `~/.local/bin` at once is not a state worth
   * reasoning about, and nobody needs both this second.
   */
  // locateCli (design D3's own comment on it, unchanged) lives in cliLocate.ts now — createCore
  // (core.ts) needs it too, for design F5's bypass detection, well before registerIpc ever runs.

  // Whether each CLI is installed on this machine at all — independent of any folder, so the renderer
  // asks this once (on mount) instead of on every folder pick, unlike `system.checkCli` above.
  ipcMain.handle('system.checkCliInstalled', async () => {
    const [claude, codex] = await Promise.all([locateCli('claude'), locateCli('codex')])
    return { claude: claude !== null, codex: codex !== null }
  })

  /**
   * Where the machine says a CLI is now, with this process's PATH updated to match — or null when it
   * still cannot be found.
   *
   * An installer writes the new directory into the environment the operating system keeps. It cannot
   * reach into a program that is already running: this app's environment was copied when it started,
   * and **a relaunch inherits that same copy**, so restarting does not fix it either (measured — the
   * app came back and still found neither CLI). Left there, someone would install, restart, be told
   * again that nothing is installed, and have no way to tell which part had failed.
   *
   * So the machine is asked (locateCli, i.e. locateCommandFor), and what it answers is put in front of
   * this process's own PATH. That is enough for everything downstream: `system.checkCli` runs through
   * PATH, and a spawned session copies this process's environment (core/sessions/manager.ts). An
   * installer that leaves PATH alone (Claude Code on Windows) has its documented folder put on the
   * user's Path first (cliLocate.ts's findAfterInstall).
   */
  const adoptInstalledCli = async (cli: 'claude' | 'codex'): Promise<string | null> => {
    const found = await findAfterInstall(cli, {
      platform: process.platform,
      home: os.homedir(),
      shell: process.env.SHELL,
      zdotdir: process.env.ZDOTDIR,
      exists: existsSync,
      locate: locateCli,
      run: runInstallCommand,
      addToProfile
    })
    if (found === null) return null
    prependToPath(process.env as Record<string, string | undefined>, path.dirname(found))
    return found
  }

  let installingCli = false
  /** How long a CLI install may run (audit U-6). */
  const INSTALL_CLI_TIMEOUT_MS = 15 * 60_000
  ipcMain.handle('system.installCli', async (_e, cli: unknown) => {
    if (cli !== 'claude' && cli !== 'codex') throw new Error(`INVALID_CLI: ${String(cli)}`)
    const plan = installCommandFor(cli, process.platform)
    if (plan === null) return { ok: false, code: null, error: 'UNSUPPORTED_PLATFORM' }
    if (installingCli) return { ok: false, code: null, error: 'ALREADY_RUNNING' }
    installingCli = true
    send('cli:install', { cli, kind: 'start', text: `$ ${plan.display}
` })
    return await new Promise((resolve) => {
      const child = spawn(plan.command, plan.args, { windowsHide: true })
      // A time limit, and gone with the app (audit U-6): a hung installer kept `installingCli` true until a restart,
      // and ran on after the app quit.
      const limit = setTimeout(() => {
        send('cli:install', { cli, kind: 'out', text: `the installer did not finish within ${INSTALL_CLI_TIMEOUT_MS / 60_000} minutes and was stopped\n` })
        killProcessTree(child)
      }, INSTALL_CLI_TIMEOUT_MS)
      limit.unref?.()
      const onQuit = (): void => killProcessTree(child)
      app.once('will-quit', onQuit)
      const settle = (): void => {
        clearTimeout(limit)
        app.removeListener('will-quit', onQuit)
      }
      const stream = (buf: Buffer): void =>
        send('cli:install', { cli, kind: 'out', text: buf.toString() })
      child.stdout.on('data', stream)
      child.stderr.on('data', stream) // an installer says most of what matters here
      child.on('error', (err) => {
        settle()
        installingCli = false
        send('cli:install', { cli, kind: 'out', text: `${err.message}
` })
        send('cli:install', { cli, kind: 'done', code: null })
        resolve({ ok: false, code: null, error: err.message })
      })
      child.on('close', (code) => {
        settle()
        installingCli = false
        send('cli:install', { cli, kind: 'done', code })
        if (code !== 0) return resolve({ ok: false, code })
        // Found and adopted here rather than left to a restart — see adoptInstalledCli for why a
        // restart is not enough. `at` being null is not a failed install: it is an install this app
        // cannot see yet, which is the one case the restart button is still there for.
        void adoptInstalledCli(cli).then((at) => resolve({ ok: true, code, at }))
      })
    })
  })

  /** Starts the app again. The installer puts the CLI somewhere new on PATH, and a process that is
   *  already running cannot be told about it — its environment was taken at launch. The Host keeps the
   *  sessions, so this costs nothing but the window. */
  ipcMain.handle('system.relaunch', async () => {
    // Asked first: app.relaunch starts its helper at once, so a quit refused after it would restart the app at the next quit
    if (!(await quitGuard.confirm())) return
    app.relaunch()
    app.quit()
  })

  ipcMain.handle('system.appVersion', () => app.getVersion())
  // 프로젝트가 지정되지 않았을 때 아래쪽 패널의 터미널이 열릴 자리. cmd 나 셸을 직접 띄웠을 때와
  // 같은 곳이고, 세 플랫폼 모두 app.getPath('home') 이 그 값을 준다.
  ipcMain.handle('system.homeDir', () => app.getPath('home'))

  // User keybinding overrides. The renderer knows the defaults from core/keys/binding.ts, and only the
  // overrides travel through here. Validation (parseable, conflicts, dangerous keys) is done by the
  // settings screen before saving.
  ipcMain.handle('keys.get', () => core.keybindings.get())
  ipcMain.handle('keys.set', async (_e, actionId: unknown, keys: unknown) => {
    if (typeof actionId !== 'string' || !actionId.trim()) return
    if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string')) return
    await core.keybindings.set(actionId, keys as string[])
  })
  ipcMain.handle('keys.reset', async (_e, actionId: unknown) => {
    await core.keybindings.reset(typeof actionId === 'string' ? actionId : undefined)
  })
  // The app's keys in a page shown in a <webview> (main/pageKeys.ts; test matrix T17, finding A1): the renderer says which
  // keys are the app's right now, main keeps a press of one from the page and hands it back here
  ipcMain.on('keys.forPages', (_e, list: unknown) => pageKeys.set(list))
  pageKeys.to((chord) => send('keys:fromPage', chord))

  // window chrome (not core — Electron window control)
  ipcMain.on('win.minimize', () => win.minimize())
  ipcMain.on('win.maximizeToggle', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
  // win.on('close') decides what this means: hide to the tray on win32/macOS, quit for real on Linux
  ipcMain.on('win.close', () => win.close())
  ipcMain.handle('win.isMaximized', () => win.isMaximized())
  // 'Quit' in the forced-update gate. On win32/macOS win.close only minimises to the tray, so app.quit
  // is the only real exit — before-quit sets quitting=true, which lets it through the window close guard.
  ipcMain.on('app.quit', () => app.quit())
  // How many open files are not saved, this computer's and a server's: what the quit guard asks about
  ipcMain.on('app.unsaved', (_e, n: unknown) => quitGuard.setUnsaved(typeof n === 'number' ? n : 0))
  ipcMain.on('app.editing', (_e, busy: unknown) => quitGuard.setEditing(busy === true))
  // Quit *and* end what the Host is keeping. The tray's "Quit and end sessions" and the Linux close
  // confirmation's checkbox both land here (design §6). Retire first: `will-quit` skips every pty the
  // Host owns, by design, so this is the one path that reaches them. Awaited, and a failure is not
  // one — a Host that never answered has nothing to end — and quit follows either way.
  ipcMain.on('app.quitEndingSessions', () => {
    void (async () => {
      // Asked before the Host's sessions end (quitGuard.ts), not at before-quit after they already have
      if (!(await quitGuard.confirm())) return
      try {
        await hostClient?.retire()
      } catch {
        /* nothing to end */
      }
      app.quit()
    })()
  })
  win.on('maximize', () => send('win:maximized', true))
  win.on('unmaximize', () => send('win:maximized', false))

  // A rolling dev hook — forces the relay chain without a real limit (for manual end-to-end checks). Development only.
  if (!app.isPackaged)
    ipcMain.handle('rolling.forceRoll', async (_e, sessionId?: string) => {
      // A chain neither coordinator here holds is the Host's when the Host rolls (S6 §3.4): it is asked
      // to force it, and a refusal (404: not its chain either; 501: a Host too old) is thrown to the caller.
      // A chain that declined (rolling, waiting, settling or quiet) answers 200 with `forced: false`: that
      // resolves false, "nothing happened", as a local chain that declines does (S6 final review M1).
      if (
        sessionId &&
        !rolling?.has(sessionId) &&
        !codexRolling?.has(sessionId) &&
        hostSpeaksRolling(hostClient?.status() ?? { connected: false, features: [] })
      ) {
        const r = await orchCall({ cmd: 'roll-force', args: { sessionId }, sessionId: '' })
        if (r.status !== 200) throw new Error(`the Host refused roll-force (${r.status}): ${JSON.stringify(r.body)}`)
        return hostForced(r.body, sessionId, (m) => hostWiring?.log(`host: ${m}`))
      }
      // We do not know which coordinator holds that session, so try codex first and fall back to claude (dev hook)
      if (codexRolling) {
        try {
          return await codexRolling.forceRoll(sessionId)
        } catch {
          /* Not a codex chain — try claude */
        }
      }
      return (await rolling?.forceRoll(sessionId)) ?? false
    })
}

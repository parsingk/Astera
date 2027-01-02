import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PreviewFailure, PreviewOpenAnswer, Account, AgentTerminalHeld, AgentTerminalState, CliInstallStatus, CliStatus, HistoryEntry, HostDriverReport, HostHoldings, HostStatus, HostRuntimeInstallState, RollStateEvent, SchedStateEvent, ScheduleConfig, SessionInfo, SessionKind, SessionUsage, UpdateStatus, UpdateCampaignInfo, InstallOutcome, RemoteRuntimeInfo } from '../../core/types'
import type { UnattendedPermission } from '../../core/chat/types'
import type { Lang, MessageKey } from '../../core/i18n'
import { CATALOGS, LANGS } from '../../core/i18n'
import logoUrl from './assets/logo.png'
import { AccountPanel } from './components/AccountPanel'
import { AccountSettings } from './components/AccountSettings'
import { HistorySettings } from './components/HistorySettings'
import { HistoryBrowser } from './components/HistoryBrowser'
import { Select } from './components/Select'
import { type BrowserTab, type FileTab, type PluginPanelTabInfo, type RecordTab } from './components/WorkbenchTabs'
import { BrowserPane, type BrowserStatePatch } from './components/BrowserPane'
import { RemotePreviewPending } from './components/RemotePreviewNotice'
import { AppMirrorPane } from './components/AppMirrorPane'
import type { AgentPointerState } from './components/agentOverlay'
import { FileEditor, buildEditorState, liveEditorView } from './components/FileEditor'
import { PanelAsks, type EditorSaveAnswer } from './components/PanelAsks'
import { applyPanelEdit, tabForSave } from './lib/panelEdit'
import { MarkdownSplit } from './components/MarkdownSplit'
import { invalidateImageCache, invalidateImagesWhere, type PreviewImages } from './components/MarkdownPreview'
import type { EditorState, StateEffect } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { EditorStateCache } from './lib/editorStateCache'
import { createSessionSizeReporters, mirrorsFromList, newlyOpened, openSessionIds, placeAppTabs, removeAppTab, type Mirrors } from './lib/workspaceMirror'
import { flushPendingEdits, watchPendingEdits } from './lib/editCoalescer'
import { writeThrough } from './lib/writeThrough'
import { mirrorFrames, takeWorkspaceEvent } from './lib/mirrorFrames'
import { FileExplorer, type ExplorerTreeState } from './components/FileExplorer'
import type { ExplorerPicker, PickerRequest } from './components/ExplorerFolderPicker'
import { serverCaps, serverSections, servesFiles } from './lib/serverPicker'
import { serverSource } from './lib/serverSource'
import { isServerDirty, restoredServerTab, rootOfServerTab, type ServerFileTab } from './lib/serverFile'
import {
  connectedRemoteTab,
  forwardIdsOf,
  gateNotice,
  heldRefreshed,
  isOwnOrigin,
  joinedRemoteTab,
  movedRemoteTab,
  newlyDropped,
  otherPortStep,
  refusalNotice,
  refusedAs,
  reloadsOnMove,
  remoteCtxOfRoot,
  remoteCtxOfTab,
  restoredBrowserTab,
  runsToPreview,
  sameRemoteTab,
  savedBrowserOf,
  standingRefusals,
  strayHome,
  strayOf,
  type RemoteCtx
} from './lib/remotePreview'
import { useRemotePreviews } from './hooks/useRemotePreviews'
import { localUrlOf, remoteAddressOf, type RemoteAddress } from '../../core/remote/previewForward'
import { remotePreviewPartition } from '../../core/preview/guards'
import { createServerLspLoop, serverFixStep, serverLspFiles, serverProblemRows, type ServerLspAnswer, type ServerLspLoop } from './lib/serverLsp'
import { serverImageKeyPrefix, serverImages } from './lib/serverImages'
import { relOfServerPath } from './lib/serverPath'
import { createServerFileFlow, useServerFileFlow } from './lib/serverFileFlow'
import { createWatchLoop, emitWatch, setWatchActive, watchActive, watchedDirsOf, watchesTab, watchFiles, watchKeyOf } from './lib/serverWatch'
import { isSeedFile, seedsTouched } from './lib/runSeeds'
import { describeServerFailure } from './lib/serverFailure'
import { ServerConflictDialog, type ConflictChoice } from './components/ServerConflictDialog'
import { ServerExplorer } from './components/ServerExplorer'
import { downloadEndKey, listenServerDownloads, startServerDownload } from './components/ServerDownloads'
import { ServerGitPanel } from './components/git/ServerGitPanel'
import { ServerDiffTab } from './components/git/ServerDiffTab'
import type { ChangedFile } from '../../core/git/changedFile'
import { JobsView } from './components/JobsView'
import { jobsStall, jobsStallRecheckInMs } from '../../core/orchestration/jobsView'
import { UnderstandingView } from './components/UnderstandingView'
import { RecordDetailHost } from './components/RecordDetail'
import { KeyedRunDetail } from './components/RunDetail'
import { NewRunModal } from './components/NewRunModal'
import { CommandPalette } from './components/CommandPalette'
import { TitlebarSearch, titlebarSearchTarget } from './components/TitlebarSearch'
import { NeedsButton, NeedsPopover } from './components/NeedsYou'
import { askingSessions, jobsProjectOf, markNeedsSeen, readNeedsSeen, shownNeeds, waitingCount, type JobsPin, type Need } from './lib/needsYou'
import { useRemoteNeeds } from './lib/remoteNeedsWatch'
import { ContextPreview, type AttachOutcome, type ContextTarget } from './components/ContextPreview'
import { contentRevision, contextText, isUnder, relativeTo, sessionFits, type ContextRef } from '../../core/context/contextRef'
import { logContext, problemsContext, selectionContext } from './lib/contextSources'
import { problemsObjective } from './lib/problemsDraft'
import { repairAnswer, repairRequestOf, type RepairRequest } from './lib/problemsRepair'
import type { DiffFinding } from '../../core/review/types'
import { findingRow } from './lib/agentReview'
import { dismissGroups } from './lib/findingStates'
import { readRunConsole } from './lib/runConsoleText'
import { hunkAt, repairObjective } from './lib/hunks'
import { diffLines } from './lib/diffLines'
import type { Diagnostic } from '../../core/problems/diagnostic'
import type { TestRunResult } from '../../core/tests/model'
import { rerunNote } from './lib/testTree'
import { FINDING_NOTE_MAX } from '../../core/orchestration/types'
import { SourceJobModal } from './components/SourceJobModal'
import { NewSessionDialog } from './components/NewSessionDialog'
import { RemoteSessionsDialog } from './components/RemoteSessionsDialog'
import { WorktreePanel } from './components/WorktreePanel'
import { SidebarSplit } from './components/SidebarSplit'
import { RunToolbar } from './components/RunToolbar'
import { RunConfigManager } from './components/RunConfigManager'
import { BottomPanel } from './components/BottomPanel'
import { ToastHost } from './components/ToastHost'
import { InstallingNotice } from './components/InstallingNotice'
import { UpdateGate } from './components/UpdateGate'
import { ShortcutSettings } from './components/ShortcutSettings'
import { TerminalFontSettings } from './components/TerminalFontSettings'
import { ThemeSettings } from './components/ThemeSettings'
import { GeneratorSettings } from './components/GeneratorSettings'
import { CliSettings } from './components/CliSettings'
import { McpSettings } from './components/McpSettings'
import { RemoteRuntimesSettings } from './components/RemoteRuntimesSettings'
import { PhonesSettings } from './components/PhonesSettings'
import { PluginsSettings } from './components/PluginsSettings'
import { ExtensionsSettings } from './components/ExtensionsSettings'
import { AgentProfilesSettings } from './components/AgentProfilesSettings'
import { ModelProfilesSettings } from './components/ModelProfilesSettings'
import { profileOfConversation, spawnPermission } from './components/agentProfilesText'
import { SecuritySettings } from './components/SecuritySettings'
import { SECURITY_TAB, type AuditFocus } from './components/securityText'
import { pendingJobStep, targetOf } from './components/findingsText'
import type { FindingPlace } from '../../core/findings/types'
import { jobName } from './lib/jobName'
import { RuntimeSelector } from './components/RuntimeSelector'
import { createReplyGate } from './lib/replyGate'
import { LOCAL, REMOTE_JOBS_HIDDEN_POLL_MS, controlReason, detailOffScreen, detailRunGone, isRemoteRuntime, offlineNote, remoteDetailKey, remoteHold, remoteNewJobFolder, remotePollReady } from './lib/remoteJobs'
import { newWaits, nextBaseline } from './lib/needsPersonWatch'
import { startSerialPoll } from './lib/serialPoll'
import { pollWhileVisible } from './lib/visiblePoll'
import {
  heldRemoteAfter,
  mappedOrSame,
  namedNow,
  readHeldRemote,
  sameRoot,
  serverProjectOfCwd,
  stillPaired,
  workspaceRootOf,
  writeHeldRemote,
  type RemoteRoot,
  type ServerProjectRow,
  type WorkspaceRoot
} from './lib/workspaceRoot'
import { canTurnOnServer, downServers, linkUsable, noteServerList, noteServerPing, pingDue, pingServer, reconnectServer, serverLinkOf, subscribeServerLinks, useServerLink } from './lib/serverLinks'
import { serverDotClass, serverStatusParts } from './lib/serverStatus'
import { BAR_POLL_MS, nowWindowFor, overviewAsk, watchBarWarning, type BarWarning } from './lib/remoteNow'
import { startFailure } from './lib/remoteUpdate'
import { failureLine } from './components/remoteRuntimesText'
import { OVERVIEW_CAPABILITY } from '../../core/remote/overview'
import { RemoteNowPopover } from './components/RemoteNowPopover'
import { ServerLinkBanner } from './components/ServerLinkBanner'
import { dropKeys } from './lib/dropKeys'
import { draftOf, forgetDraft, forgetDrafts, keepDraft } from './components/conversation/drafts'
import { localDoor, remoteDoor, type OrchDoor } from './lib/orchDoor'
import { deleteRun, pauseRun, restartCoordinator as restartRunCoordinator, resumeRun, type ActionUi } from './lib/jobActions'
import { ResumeStrategySettings } from './components/ResumeStrategySettings'
import { ReviewerSettings } from './components/ReviewerSettings'
import { AgentListSettings } from './components/AgentListSettings'
import { GithubSettings } from './components/GithubSettings'
import { KubernetesSettings } from './components/KubernetesSettings'
import { LanguageServerSettings } from './components/LanguageServerSettings'
import { lspOpenFiles } from './lib/lspOpen'
import { CreativeHubSettings } from './components/CreativeHubSettings'
import { NotificationSettings } from './components/NotificationSettings'
import { WorkspaceFeatureSettings } from './components/WorkspaceFeatureSettings'
import { WORKSPACE_FEATURES_DEFAULTS, type WorkspaceFeatures } from '../../core/settings/workspaceFeatures'
import { ConfirmHost } from './components/ConfirmHost'
import { CliMissingScreen } from './components/CliMissingScreen'
import { CliInstallRows } from './components/CliInstallRows'
import { FirstRunDialog } from './components/FirstRunDialog'
import { FirstSessionGuide } from './components/FirstSessionGuide'
import { hasSessionTab, readGuideAgents, type GuideAgent } from './lib/firstSessionGuide'
import { hasAgentToUse, loadAgentPickData, pickableAtOnce } from './lib/sessionPick'
import { entryOf, type EntryFacts } from './lib/appEntry'
import type {
  ExplorerFolder,
  OpenSessionTask,
  OrchHostGate,
  OrchSnapshot,
  RunConfig,
  RunContext,
  // 컴포넌트 이름과 겹친다 — 이 창이 그리는 값의 타입이고, 그리는 것은 위의 RunDetail 이다
  RunDetail as RunDetailData,
  RunStatus,
  SaveConfigsResult,
  TerminalBuffer
} from '../../core/types'
// core/types.ts imports this for UnderstandingApi but does not re-export it (unlike the block above),
// so it comes from its own module — the same import UnderstandingView.tsx uses.
import type { ProjectUnderstanding, RecordStatus } from '../../core/understanding/types'
import { findRun, runDetailKey } from '../../core/orchestration/snapshot'
import { pickRunSelection, pickRunToShow } from '../../core/run/selection'
import { toolbarState, upsertRun } from '../../core/run/instances'
import { findActionForEvent, formatChord, resolveBindings, type ActionId, type Bindings } from '../../core/keys/binding'
import { ACTIONS } from './lib/actions'
import { createActionRegistry, type ActionHandler } from './lib/actionRegistry'
import { PAGE_FOCUS, keyDecision, keyFocusOf, pageChords, pageKeyAction } from './lib/keyRouting'
import { paneKeyTarget } from './lib/paneKeys'
import {
  MIN_CHECKING_MS,
  formatCheckedAt,
  isCheckResult,
  shouldNotifyDownloaded,
  showChecking
} from '../../core/update/checkFeedback'
import { installOutcomeNotice, readyToast } from '../../core/update/manualInstallNotice'
import { applyEol, classifyExternalChange, detectEol, toLf, type Eol } from '../../core/files/edit'
import { isSubPath, rebasePath } from '../../core/files/ops'
import { foldPathCase, parentDir } from '../../core/files/paths'
import { cycleViewMode, isMdViewMode, type MdViewMode } from '../../core/files/markdownView'
import type { UndoEntry } from '../../core/files/undo'
import * as sessionBus from './lib/sessionBus'
import { useServerRuns } from './hooks/useServerRuns'
import { useServerTests, useServerTestsWake } from './hooks/useServerTests'
import { serverTestRows, withTestRows } from './lib/serverTests'
import { outputsOfRun, serverApplyResult, serverRefusal, serverRunPick, serverRunShown } from './lib/serverRuns'
import { serverRunSource, serverRunSourceKey } from './lib/serverRunSource'
import type { RunConsoleSource } from './lib/runConsoleSource'
import * as sticky from './lib/stickyProject'
import * as explorerPinStore from './lib/explorerPin'
import { explorerProjectOf, explorerRootOf, pendingRunAction, revealKeepsPin, samePath, tabProjects } from './lib/explorerPin'
import { useDialogFocus } from './lib/dialogFocus'
import { dismiss, toast } from './lib/toast'
import { ATTENTION_STALE_MS } from '../../core/plugins/agentCallEntry'
import { contributionKey } from '../../core/plugins/manifest'
import { spawnNotice } from './lib/spawnNotice'
import { announceSettingsRecovery } from './lib/settingsRecoveryNotice'
import { confirmModal, confirmModalWithChoices, confirmModalWithInput, isConfirmOpen } from './lib/confirm'
import { offerCopyInstall } from './lib/copyInstallOffer'
import { quitConfirmBody, updateConfirmBody } from './lib/quitConfirm'
import { pluginKeyOf, pluginSidebarView, sidebarStateOf, toggleSidebarView, type SidebarView } from '../../core/ui/sidebar'
import { terminalsWithCreated } from './lib/terminalTabs'
import * as hiddenProjects from './lib/hiddenProjects'
import { isCancelled as isWorktreeCancelled } from './lib/worktreeErrors'
import { sandboxSetupAccountOf, sandboxSetupOutcome, spawnErrorMessage } from './lib/spawnErrors'
import { notifyCreated as notifyWorktreeCreated } from './lib/worktreeBus'
import { useI18n } from './i18n/I18nProvider'
import {
  MAX_PANES,
  activateTab,
  addTab,
  countLeaves,
  createGroup,
  firstLeaf,
  groupOfTab,
  leafOf,
  leaves,
  moveTab,
  removeTab,
  replaceTabId,
  setRatio,
  splitAndMove,
  unsplit,
  type DropZone,
  type PaneDir,
  type PaneLeaf,
  type PaneNode
} from '../../core/panes/tree'
import { browserTab, fileTab, isRemoteSessionKey, kubeTab, mediaTab, parseKubeTab, parsePluginTab, parseRemoteDiffTab, parseRemoteFileTab, parseRemoteMediaTab, parseRemoteSessionKey, parseTab, pluginTab, recordTab, remoteDiffTab, remoteGitDiffKey, remoteMediaTab, remoteSessionKey, sessionTab, type TaskFileTarget } from '../../core/panes/tabId'
import { isAcpSessionId } from '../../core/acpSessions/ids'
import { isAgentTerminalId } from '../../core/agentTerminals/ids'
import { HOST_FEATURE_ACP_SESSIONS } from '../../core/host/protocol'
import { agentCoordinatorsOffered, chatHostOffered } from './lib/coordinatorPick'
import { movedOrder, orderedViews, panelCommands, panelIconOf, panelInfo, panelsForFile, pluginRowsOf, pluginThemesOf, railViews, sidebarViewsOf, statusItemsOf, type PanelCommand } from '../../core/plugins/pluginRows'
import { readPluginRail, type PluginRail } from '../../core/settings/pluginRail'
import { PluginPanelTab } from './components/PluginPanelTab'
import { SidebarPluginHead } from './components/SidebarPluginHead'
import { changedPanelTab, openedPanelTab, savedPluginTab } from './lib/pluginTabs'
import { panelProject, panelRemoteBand, remoteOpenInItems, remoteOpenInLine, tabProject } from './lib/pluginRemote'
import type { PanelOpenMessage } from '../../core/plugins/panelTabs'
import { usePluginRows } from './lib/pluginRows'
import { noticesSeenAfter, noticesToMark, readSeenNotices, unseenNotices } from './lib/pluginNotices'
import { useTheme } from './lib/theme'
import { callErrorText, canStartSession, followAction, pollEvery, refOf, remoteCall, sameOrNext, workerRowOf, type RemoteFacts, type RemoteSessionRef, type RemoteSessionRow } from './lib/remoteSessions'
import {
  ACP_WATCH_MS,
  acpRefusalMessage,
  acpTabsToAdopt,
  acpTabOf,
  acpTabsWithRow,
  agentTabTitle,
  acpTabToOpen,
  canEndAcp,
  closeAcpSession,
  localAcpCall,
  remoteAcpCall,
  watchAcpSessions,
  type AcpCall,
  type AcpKnown,
  type AcpSessionRow,
  type AcpTabRef
} from './lib/acpSessions'
import {
  agentEndErrorsOf,
  agentTabAfterSync,
  readAgentRow,
  agentTitleAfterClear,
  agentTerminalRefusalMessage,
  agentTerminalRowsOf,
  agentTerminalTabOfHeld,
  closeAgentTerminal,
  endAgentTerminal,
  // App's own openAgentTab is an agent's preview tab (a browser tab)
  openAgentTab as openAgentTerminalTab,
  renameAgentSession,
  withAgentHeld,
  withAgentName,
  withAgentRow,
  withAgentState,
  type AgentTerminalRow,
  type AgentTerminalTab
} from './lib/agentTerminals'
import { agentColorOf } from './lib/agentAccounts'
import { agentBadgeKindOf, agentBarOf, agentChipsShown, openSessionsText, sessionCountText, sessionFactsOf, type SessionFacts } from './lib/agentStatusBar'
import {
  acpSendNow,
  agentSendAnswer,
  agentSendName,
  agentSendTargetOf,
  agentSendTargets,
  agentTerminalSendNow,
  createAgentSendHold,
  pasteWhenFree,
  withHeldText,
  type AgentSendOutcome,
  type AgentSendTarget,
  type HeldSend
} from './lib/agentSendHold'
import { AgentBadge } from './components/ProviderBadge'
import { useAgentAccounts } from './hooks/useAgentAccounts'
import { useRemoteSessionWatch } from './hooks/useRemoteSessionWatch'
import { mediaTabsUnder, placeGitBlameTab, placeGitDiffTab, placeKubeTab, placeMediaTab, placePluginTab, placeRemoteDiffTab, placeRemoteMediaTab, placeTab, placeTaskMediaTab, remoteMediaTabsUnder } from '../../core/panes/place'
import { asBottomTab, mergeTabs, restoreTree, toSaved, type SavedPanels } from '../../core/panes/savedLayout'
import { applySaved, presetPanels, presetTree, withPreset, withoutPreset, type PresetId, type SavedPreset } from '../../core/panes/presets'
import { clearLayout, readLayout, readSavedPresets, writeLayout, writeSavedPresets } from './lib/layoutStore'
import { LayoutPresetsDialog } from './components/LayoutPresetsDialog'
import { checkSavedTabs, keepSavedTab, restoredAcpTabs, restoredAgentTerminalTabs, savedAcpTabs, savedAgentTerminalTabs } from './lib/restoreLayout'
import { mediaKindOf } from '../../core/files/media'
import { SERVER_MEDIA_CAPABILITY } from '../../core/remote/outputs'
import { rebaseRel } from './lib/serverOps'
import { remoteLinkResolver } from './lib/remoteLinks'
import { openPath } from './lib/openPath'
import { folderLinkAction, type FolderReveal } from './lib/folderLink'
import { errText } from './hooks/useFileOps'
import { isKubeCandidate, useKubeKinds } from './hooks/useKubeKinds'
import { kubeRequestOf, relativeToRoot, settlePendingReloads, touchesSelection, useKubeOps } from './hooks/useKubeOps'
import { namespaceLabelOf } from './components/kube/fileNamespacePill'
import { useKubeEditor, type KubeTab } from './hooks/useKubeEditor'
import { useLiveWrites } from './hooks/useLiveWrites'
import { replicasOf } from '../../core/kube/cluster/write'
import { forwardUrl } from '../../core/kube/cluster/forward'
import { KubeEditorStrip } from './components/kube/KubeEditorStrip'
import { KustomizePreview } from './components/kube/KustomizePreview'
import { KubeConfirmDialog } from './components/kube/KubeConfirmDialog'
import { KubeWriteDialog } from './components/kube/KubeWriteDialog'
import { KubeForwardDialog } from './components/kube/forward/KubeForwardDialog'
import { KubeForwardPanel } from './components/kube/forward/KubeForwardPanel'
import { useKubeForwards } from './hooks/useKubeForwards'
import type { WriteAsk } from './components/kube/cluster/clusterMenu'
import { createKubeToastSlot, kubeToastOf, nextFailedPaths } from './components/kube/kubeLogView'
import type { KubeSegment } from './components/kube/KubeSegments'
import { KubectlMissingNotice } from './components/kube/KubectlMissingNotice'
import { ClusterView } from './components/kube/cluster/ClusterView'
import { ClusterDetail } from './components/kube/cluster/ClusterDetail'
import { KubeLogView } from './components/kube/logs/KubeLogView'
import { KubeShellView } from './components/kube/shell/KubeShellView'
import { RemoteTerminalView } from './components/RemoteTerminalView'
import { useServerShells, type ShellPlace } from './hooks/useServerShells'
import { serverShellSession, serverTerminalOff, terminalButtonDoes } from './lib/serverShellTabs'
import { useClusterView } from './hooks/useClusterView'
import type { ManifestMatch, ObjectRef } from '../../core/kube/cluster/types'
import type { GitBlameTarget, GitDiffTarget } from '../../core/git/panelTypes'
import type { K8sObject } from '../../core/kube/objects'
import { clusterSeen, kubeRailClick } from './lib/kubeRail'
import { gitRailClick } from './lib/gitRail'
import type { GitPanelAsk, GitPanelAskWanted } from './lib/gitPanelModel'
import { useProjectRepo } from './hooks/useProjectRepo'
import { GitStatusItem } from './components/git/GitStatusItem'
import { GitPanel } from './components/git/GitPanel'
import { agentsInFolder } from './lib/gitAgents'
import { kubeTabCloseNeedsAsk } from './lib/kubeEditTabs'
import { compareAtClick, type KubeTabHost } from './components/kube/cluster/KubeObjectTab'
import { closeLogTab, newLogTabId, openPodLogs, setLogTabContainer, type KubeLogTab } from './lib/kubeLogTabs'
import { bumpShellTab, closeShellTab, endShellTab, newShellTabId, openShellTab, type KubeShellTab } from './lib/kubeShellTabs'
import { shownBottomTab, tabAfterProjectChange } from './lib/bottomTab'
import { useDocumentShown } from './hooks/useDocumentShown'
import { sessionKindOf } from '../../core/sessions/kind'
import { AGENT_TAB_CLOSE_DELAY_MS, AGENT_TAB_LOST_SIGHT_CLOSE_MS, closesWhenEnded } from '../../core/sessions/agentTab'
import { PTY_LOST_SIGHT_EXIT_CODE } from '../../core/sessions/pty'
import { holdActivationFocus } from './lib/focusHold'
import { displayHostOf, isLoopbackUrl, linkDestination, normalizeUrl, previewTargetOf } from '../../core/preview/url'
import { isWaitingOnDialog } from '../../core/preview/pick/send'
import { PaneGrid } from './components/PaneGrid'
import { HeldTab } from './components/HeldTab'
import { ContextMenu, type MenuItem } from './components/ContextMenu'
import { onFileChanges } from './lib/fileChanges'
import type { FileChange } from '../../core/files/changeBatch'
import { HostRuntimeNotice } from './components/HostRuntimeNotice'
import { Ellipsis, House, PanelLeft, Settings, X } from 'lucide-react'
import { SidebarIcon } from './components/SidebarIcon'
import { deleteKey, isMac as isMacPlatform, modKey } from './lib/platformKeys'
import { backdropProps } from './lib/backdrop'
import { createTouched } from './lib/touched'
import { SlackSettings } from './components/SlackSettings'
import { needsUnderstanding } from './lib/understandingRead'
import { requestShownOf } from '../../core/understanding/requestShown'

sessionBus.init()

/** Whether this renderer has shown the astera command offer (see where it is used). Module scope,
 *  not a ref: StrictMode's dev-only remount would reset a ref and show a second toast. */
let cliOfferedThisRun = false
/** Whether this renderer has asked about the user Path repair at start, for the same StrictMode reason. */
let cliPathRepairAskedThisRun = false

/** The key a record tab's narrowed-flow-step memory (scopedNode) uses. Carries both the project and
 *  the record — a tab id (`record:<id>`) has no project in it, so two projects sharing a record id
 *  would otherwise leak each other's scoping. Kept in one place so the reader, the writer and the
 *  deleter all build the same string. */
const scopeKey = (rec: RecordTab): string => `${rec.projectRoot}::${rec.recordId}`

// The shortcut list for the settings modal. When a binding changes (the TerminalView key handler or
// the global listener in App), update this list along with it.
// group and desc are kept as MessageKeys and translated with t() at render time (the shortcuts tab of
// the settings modal) — this array is a module-level constant, so t() cannot be called here.
// keys are literal keyboard combinations (e.g. 'Ctrl+C') and are not translated. Two entries are mouse
// gestures rather than key combinations, though, and leaving them as-is would strand text in the
// wrong language — those two clear keys and render a translated label from gestureKey (a MessageKey)
// inside the <kbd> instead.
// Most of the Ctrl-labelled entries below are actually platform-dependent: terminal copy/paste,
// explorer save/select-all/cut/copy/paste/undo are all Cmd on macOS (see MOD below), so they are
// built with MOD rather than a literal 'Ctrl'. The one deliberate exception is 'Ctrl+Enter' (terminal
// newline) — TerminalView.tsx leaves that one alone on both platforms because Claude Code reads
// Ctrl+Enter as a newline regardless of OS. F2 is unchanged across platforms; delete is Cmd+Backspace
// on macOS, whose keyboard has no forward Delete without fn (lib/platformKeys.ts).
const MOD = modKey()
const SHORTCUTS: Array<{
  group: MessageKey
  items: Array<{ keys: string[]; desc: MessageKey; gestureKey?: MessageKey }>
}> = [
  {
    group: 'shortcut.group.terminal',
    items: [
      { keys: ['Ctrl+Enter'], desc: 'shortcut.terminal.newline' },
      { keys: [`${MOD}+C`], desc: 'shortcut.terminal.copyOrInterrupt' },
      { keys: [`${MOD}+V`], desc: 'shortcut.paste' }
    ]
  },
  {
    group: 'shortcut.group.sessionTab',
    items: [
      { keys: [], gestureKey: 'shortcut.gesture.tabDrag', desc: 'shortcut.sessionTab.reorder' }
    ]
  },
  {
    group: 'shortcut.group.pane',
    items: [
      { keys: [], gestureKey: 'shortcut.gesture.tabDrag', desc: 'shortcut.pane.dragSplit' }
    ]
  },
  {
    group: 'shortcut.group.explorer',
    items: [
      { keys: [`${MOD}+S`], desc: 'shortcut.explorer.saveFile' },
      { keys: ['F2'], desc: 'shortcut.explorer.rename' },
      { keys: [isMacPlatform() ? deleteKey() : 'Delete'], desc: 'shortcut.explorer.delete' },
      { keys: [`${MOD}+A`], desc: 'shortcut.explorer.selectAll' },
      { keys: [`${MOD}+X`], desc: 'shortcut.explorer.cut' },
      { keys: [`${MOD}+C`], desc: 'shortcut.explorer.copy' },
      { keys: [`${MOD}+V`], desc: 'shortcut.paste' },
      { keys: [], gestureKey: 'shortcut.gesture.itemDrag', desc: 'shortcut.explorer.move' },
      { keys: [`${MOD}+Z`], desc: 'shortcut.explorer.undo' }
    ]
  }
]

function UpdateIndicator({
  update,
  onInstall
}: {
  update: UpdateStatus | null
  /** Installing quits the app, so this goes through App's installUpdate rather than calling
   *  window.api.update.install directly: that is where the person is told what quitting costs their
   *  running sessions, and every install path has to ask the same question. */
  onInstall: () => void
}): React.JSX.Element | null {
  const { t } = useI18n()
  // 'installing' has the whole window to itself (InstallingNotice)
  if (!update || update.state === 'init' || update.state === 'uptodate' || update.state === 'installing') return null
  if (update.state === 'downloaded')
    return (
      <button className="tb-update-btn" onClick={onInstall}>
        {t('update.tb.restartInstallVersion', { version: update.version ?? '' })}
      </button>
    )
  // The same build, and the same button, but restarting will not install it — so the titlebar must
  // not say it will. Without this branch 'manual' falls through to the error text below, which is
  // both wrong and unactionable.
  if (update.state === 'manual')
    return (
      <button className="tb-update-btn" onClick={onInstall}>
        {t('update.tb.manualInstallVersion', { version: update.version ?? '' })}
      </button>
    )
  const text =
    update.state === 'checking'
      ? t('update.tb.checking')
      : update.state === 'available'
        ? t('update.tb.available', { version: update.version ?? '' })
        : update.state === 'downloading'
          ? t('update.tb.downloading', { percent: update.percent ?? 0 })
          : t('update.tb.error')
  return (
    <span
      className={update.state === 'error' ? 'tb-update tb-update-err' : 'tb-update'}
      title={update.message}
    >
      {text}
    </span>
  )
}

function Titlebar({
  isMax,
  update,
  runningCount,
  onInstall,
  runSlot,
  searchSlot,
  needsSlot
}: {
  isMax: boolean
  update: UpdateStatus | null
  /** Only the close button reads it, and only on Linux — see closeWindow below */
  runningCount: number
  /** Passed straight through to UpdateIndicator's restart button — see the prop there. */
  onInstall: () => void
  /** 타이틀바 줄에 함께 놓이는 것 — 지금은 실행 구성 툴바다. 프롭 열넷을 내려보내는 대신 슬롯으로
   *  받아, 타이틀바는 무엇이 들어오는지 모른 채 자리만 내준다 */
  runSlot?: React.ReactNode
  /** The middle of the title bar: the palette's door (components/TitlebarSearch.tsx). A slot for the same reason as
   *  runSlot; the first-run screens pass none, having no palette behind them. */
  searchSlot?: React.ReactNode
  /** What needs the person (components/NeedsYou.tsx), left of the run widget. None on the first-run screens. */
  needsSlot?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  // On macOS, window controls are handled by the OS traffic-light buttons. Drawing our own controls
  // too would put the same functionality at both ends of the window. .titlebar--mac reserves the
  // left-hand margin the traffic lights sit in.
  const isMac = window.api.platform === 'darwin'
  /** On Linux the X really quits the app (there is no tray to hide in — main/index.ts win.on('close')).
   *  What quitting costs is no longer one answer: with no Host, will-quit kills every running session,
   *  the same outcome the update install asks about; a session whose pty the Host owns keeps running
   *  instead, and the Host takes a moment to start, so at boot some of them are one and some the
   *  other. `quitConfirmBody` turns the two counts into the sentence that is true of both halves. The
   *  answer is read here rather than held in state because it changes during a run — the Host connects
   *  some milliseconds after launch. Nothing kept, on a failure, is the safe reading: it promises the
   *  person nothing comes back. On win32/macOS the window only hides, so nothing is asked. */
  const closeWindow = async (): Promise<void> => {
    if (window.api.platform === 'linux' && runningCount > 0) {
      const kept = await window.api.host.sessionsOutlivingApp().catch(() => 0)
      const body = quitConfirmBody(runningCount, kept)
      // When some sessions would be kept, the same dialog offers to end them too: the decision
      // belongs to the quit it rides on (host-replacement design §6). Taking it retires the Host
      // before quitting, which is the one path that reaches the ptys will-quit skips.
      const answer = await confirmModalWithChoices({
        title: t('common.quitConfirm.title'),
        body: t(body.key, body.params),
        confirmLabel: t('common.close'),
        choices:
          kept > 0
            ? [{ id: 'endKept', label: t('common.quitConfirm.endKept', { kept }), hint: t('common.quitConfirm.endKeptHint') }]
            : undefined
      })
      if (!answer.ok) return
      if (answer.checked.includes('endKept')) {
        window.api.app.quitEndingSessions()
        return
      }
    }
    window.api.win.close()
  }
  return (
    <div
      className={isMac ? 'titlebar titlebar--mac' : 'titlebar'}
      onDoubleClick={() => window.api.win.maximizeToggle()}
    >
      <div className="tb-brand" aria-hidden="true">
        <img className="tb-logo" src={logoUrl} alt="" />
        <span className="tb-name">Astera</span>
      </div>
      {searchSlot}
      {/* Three columns (styles.css .titlebar): the brand, the search box in the middle, and this group at the right end */}
      <div className="tb-end">
        {needsSlot}
        {runSlot}
        <UpdateIndicator update={update} onInstall={onInstall} />
        {!isMac && (
          <div className="tb-controls" onDoubleClick={(e) => e.stopPropagation()}>
            <button
              className="tb-btn"
              aria-label={t('common.minimize')}
              title={t('common.minimize')}
              onClick={() => window.api.win.minimize()}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                <line x1="1" y1="5" x2="9" y2="5" />
              </svg>
            </button>
            <button
              className="tb-btn"
              aria-label={isMax ? t('common.restore') : t('common.maximize')}
              title={isMax ? t('common.restore') : t('common.maximize')}
              onClick={() => window.api.win.maximizeToggle()}
            >
              {isMax ? (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                  <rect x="1" y="2.5" width="6" height="6" />
                  <rect x="2.5" y="1" width="6" height="6" />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                  <rect x="1" y="1" width="8" height="8" />
                </svg>
              )}
            </button>
            <button
              className="tb-btn close"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={() => void closeWindow()}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
                <line x1="1" y1="1" x2="9" y2="9" />
                <line x1="9" y1="1" x2="1" y2="9" />
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** Time left until the reset, as a relative countdown: '47m', '3h 54m', '2d 3h', '5d'.
 *  (Minutes round up; null once it has passed.) */
function formatResetHud(resetsAt: string | null | undefined): string | null {
  if (!resetsAt) return null
  const t = new Date(resetsAt).getTime()
  if (Number.isNaN(t)) return null
  const ms = t - Date.now()
  if (ms <= 0) return null
  const diffMins = Math.ceil(ms / 60_000)
  if (diffMins < 60) return `${diffMins}m`
  const hours = Math.floor(diffMins / 60)
  const mins = diffMins % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
  }
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
}

/** How often the Host's status is re-read. Slow on purpose: the only thing that changes without anyone
 *  asking is the Host replacing itself, which happens the first moment it holds nothing, and a notice
 *  that clears within half a minute of that is prompt enough for something nobody is waiting on. */
const HOST_STATUS_POLL_MS = 30_000
/** 저널이 바빠 상세가 마지막으로 읽은 줄을 받았을 때, 다시 묻기까지 기다리는 시간(stage 3 T1) */
const DETAIL_BUSY_RETRY_MS = 2_000
/** How often a paired Runtime's Jobs are asked again while its view is open: it pushes nothing to this app yet. */
const REMOTE_JOBS_POLL_MS = 5_000
/** Where a Runtime that has not yet answered starts: its Jobs in folders that are no project (review I3). */
const UNREGISTERED_PROJECT = { id: 'unregistered', name: null, path: null }

/** "7m", "2h" — a coarse uptime is all this row needs; it is a sign of life, not a metric, which is
 *  also why the unit is not translated. */
const hostUptime = (startedAt: string | null): string => {
  if (!startedAt) return '—'
  const ms = Date.now() - new Date(startedAt).getTime()
  const minutes = Math.max(0, Math.round(ms / 60_000))
  return minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`
}

/** The status bar usage chip — a mini progress bar plus n%. Colours: green below 70, yellow 70–84,
 *  red at 85 and above. With no value, an empty bar and '–'. Given resetsAt, a dim '(resets in N)'
 *  sits next to it. */
function UsageChip({
  label,
  percent,
  resetsAt,
  title
}: {
  label: string
  percent?: number
  resetsAt?: string | null
  title?: string
}): React.JSX.Element {
  const has = typeof percent === 'number'
  const pct = has ? Math.max(0, Math.min(100, percent as number)) : 0
  const level = !has ? 'na' : pct >= 85 ? 'crit' : pct >= 70 ? 'warn' : 'ok'
  const reset = has ? formatResetHud(resetsAt) : null
  return (
    <span className="status-metric" title={title}>
      <span className="metric-label">{label}</span>
      <span className="usage-bar" aria-hidden="true">
        <span className={`usage-bar-fill ${level}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="metric-pct">{has ? `${percent}%` : '–'}</span>
      {reset && <span className="metric-reset">({reset})</span>}
    </span>
  )
}

/** The value the "System" row carries. Empty string, because Select keys rows by string and null is
 *  not one — it is mapped back to null on the way out. Same convention as TerminalFontSettings. */
const SYSTEM_LANG = ''
/** Where main is told a plugin's sidebar view is drawn (core/plugins/panelTabs.ts). */
const IN_SIDEBAR = { view: 'sidebar' } as const

/** What the palette box opens with: `>` on actions, nothing on files, `%` on text in files (lib/quickOpen.ts paletteMode). */
type PaletteStart = '>' | '' | '%'
/** What a remote session's printed paths and sent files open by (remote render and outputs design §7.8). */
interface RemoteSessionLinks {
  resolvePath(target: string): Promise<string | null>
  onOpenFile(rel: string, at: { line?: number; col?: number }): void
  onOpenSentFile(file: string): void
}

export default function App(): React.JSX.Element {
  const { t, tm, lang, storedLang, systemLang, setLang } = useI18n()
  const [accounts, setAccounts] = useState<Account[]>([])
  // Unregistered config dirs, account-shaped, for history display only. Deliberately a separate state
  // from `accounts`: mixed in, NewSessionDialog would offer them as spawn targets and AccountPanel /
  // AccountSettings would present them as manageable, and every one of those actions fails on a source
  // that cannot authenticate. Only HistoryBrowser and ResumeDialog receive them.
  const [ghostAccounts, setGhostAccounts] = useState<Account[]>([])
  const [sessions, setSessionsState] = useState<SessionInfo[]>([])
  // The session rows are read from this ref the same way the tree is (closeSession, the session:created guard), so
  // they are written through it too: a close during a burst of taken-back sessions once wrote a list made from the old
  // rows over the new ones, and a tab with no row is not drawn (final review of the taken-back tabs fix, minor 1).
  const sessionsRef = useRef(sessions)
  const setSessions = useMemo(() => writeThrough(sessionsRef, setSessionsState), [])
  /** The layout the window closed with (spec W3, lib/layoutStore.ts), read once before the first paint: the sidebar and
   *  the bottom panel open as they were, and the tree is rebuilt from it once main has said which tabs can come back
   *  (the sessions.list() effect below). */
  const [savedAtStart] = useState(readLayout)
  /** Set once that rebuild has run. Until then nothing is saved: the empty tree of the first paint must not be written
   *  over the layout being restored. */
  const layoutRestoredRef = useRef(false)
  /** Restored preview and cluster object tabs (spec W3): drawn as a placeholder that reads nothing until a person
   *  selects the tab or presses its Load button (releaseTab). A restore starts no dev server request and no kubectl. */
  const [heldTabs, setHeldTabs] = useState<ReadonlySet<string>>(() => new Set())
  // The pane layout tree. It replaces the old single split-slot state — up to 4 panes.
  const [layout, setLayoutState] = useState<PaneNode | null>(null)
  const [activePaneId, setActivePaneIdState] = useState<string | null>(null)
  // The tree and the active pane are read from these refs to compute the next ones, and every write goes through
  // writeThrough (lib/writeThrough.ts), which moves the ref before React hears of it: a burst of writes before a
  // render (the Host's sessions taken back after an update) builds on each other instead of overwriting. Nothing
  // moves them at render, where a render that ran ahead of a queued write would have put back the older tree.
  const layoutRef = useRef(layout)
  const activePaneIdRef = useRef(activePaneId)
  const setLayout = useMemo(() => writeThrough(layoutRef, setLayoutState), [])
  const setActivePaneId = useMemo(() => writeThrough(activePaneIdRef, setActivePaneIdState), [])
  // A held tab that left the tree, by its × or any other removal, is forgotten: a cluster object's id is the same every
  // time it is opened, and opening it again must not show it as never loaded (final review I3)
  useEffect(() => {
    setHeldTabs((prev) => {
      if (prev.size === 0) return prev
      const inTree = new Set(layout ? leaves(layout).flatMap((l) => l.tabIds) : [])
      const next = new Set([...prev].filter((id) => inTree.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [layout])
  // The session whose tab is being dragged (for PaneGrid's drop preview)
  const [dragTabId, setDragTabId] = useState<string | null>(null)
  // Position of the tab context menu
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number } | null>(null)
  // The rail's More plugins menu, at its button
  const [railMenu, setRailMenu] = useState<{ x: number; y: number } | null>(null)
  /** The person, 2026-12-08: how the left rail's plugin views are arranged, their order and those left to its More menu
   *  (core/settings/pluginRail.ts). */
  const [pluginRail, setPluginRailState] = useState<PluginRail>({ order: [], hidden: [] })
  const pluginRailRef = useRef(pluginRail)
  const setPluginRail = useMemo(() => writeThrough(pluginRailRef, setPluginRailState), [])
  useEffect(() => {
    void window.api.settings
      .getPluginRail()
      .then((v: unknown) => setPluginRail(readPluginRail(v)))
      .catch(() => {})
  }, [setPluginRail])
  /** Saves an arrangement; when main cannot save it, the one before comes back and a toast says why. */
  const savePluginRail = (next: PluginRail): void => {
    const before = pluginRailRef.current
    setPluginRail(next)
    void window.api.settings.setPluginRail(next).catch((err: unknown) => {
      setPluginRail(before)
      toast.error(t('settings.plugins.rail.saveFailed', { detail: err instanceof Error ? err.message : String(err) }))
    })
  }
  /** Shows or hides a view on the rail. */
  const togglePluginRailView = (key: string, shown: boolean): void => {
    const { order, hidden } = pluginRailRef.current
    savePluginRail({ order, hidden: shown ? hidden.filter((k) => k !== key) : hidden.includes(key) ? hidden : [...hidden, key] })
  }
  // Phase 9b: sessions on paired Runtimes, each in the tab `session:<runtimeId>:<sessionId>` (D1.4). Never in
  // `sessions`: nothing local runs, reads or restarts for them (D1.6), and the explorer never takes their folder
  // (activeTabRoot finds no local session for the key).
  const [remoteSessions, setRemoteSessions] = useState<RemoteSessionRef[]>([])
  /** The open remote tabs, for the Jobs poll: a worker with an open tab is notified by that tab's own watch (R3 final
   *  review I4). */
  const remoteSessionsRef = useRef(remoteSessions)
  remoteSessionsRef.current = remoteSessions
  /** The Runtime the remote sessions dialog is on, or null while it is closed. */
  const [remoteDialog, setRemoteDialog] = useState<string | null>(null)
  const [remoteStatus, setRemoteStatus] = useState<Record<string, RemoteFacts['status']>>({})
  // S5 Task 11: this computer's Host's ACP agent sessions open in tabs, each `session:<acp_ id>`. Never in `sessions`:
  // the Host holds them, and nothing local runs, reads or restarts for them. A paired Runtime's stay remote sessions.
  const [acpTabs, setAcpTabs] = useState<AcpTabRef[]>([])
  // Every ACP session this window had a tab for, closed ones included: one started elsewhere gets a tab by itself only when
  // it is not here (G2, fix round 2), so none is opened twice and none the person closed comes back
  const acpTabbedRef = useRef(new Set<string>())
  const [acpStatus, setAcpStatus] = useState<Record<string, RemoteFacts['status']>>({})
  // S5b Task 9: this computer's Host's agent terminal sessions (Antigravity, OpenCode) open in tabs, each
  // `session:<agt_ id>`. Never in `sessions` either: the Host holds them, main holds their pty under the same id, and
  // nothing local runs or restarts for them. Each change goes through updateAgentTabs, which moves the ref at once, so a
  // listener or a promise that follows reads the tabs as they now are.
  const [agentTabs, setAgentTabs] = useState<AgentTerminalTab[]>([])
  const agentTabsRef = useRef(agentTabs)
  agentTabsRef.current = agentTabs
  const updateAgentTabs = (f: (prev: AgentTerminalTab[]) => AgentTerminalTab[]): void => {
    const next = f(agentTabsRef.current)
    if (next === agentTabsRef.current) return
    agentTabsRef.current = next
    setAgentTabs(next)
  }
  // Each one's terminal: the replay it starts from and which pty main holds for it (`gen`, one more for each pty main
  // takes back for it: a resume, a reconnect), by session id. Absent until read, and its terminal is not mounted until
  // then (lib/agentTerminals.ts, components/AgentTerminalPane.tsx).
  const [agentBodies, setAgentBodies] = useState<Record<string, { buffer: string; gen: number }>>({})
  // What each one's end was refused for (a close or End session the Host or main refused), said in its head row while its
  // tab is open and its session runs (final review, Important 1); and the sessions whose end is under way, so a second
  // close or End waits for the first one's answer
  const [agentEndErrors, setAgentEndErrors] = useState<Record<string, string>>({})
  const agentEnding = useRef(new Set<string>())
  useEffect(() => setAgentEndErrors((prev) => agentEndErrorsOf(prev, agentTabs)), [agentTabs])
  // The last state main pushed for each agent terminal session, a tab open for it or not: a push can come before its tab
  const agentStatesRef = useRef(new Map<string, AgentTerminalState>())
  /** Each open tab through `f`: the same list when it changes none of them, so nothing draws again. */
  const mapAgentTabs = (f: (a: AgentTerminalTab) => AgentTerminalTab): void =>
    updateAgentTabs((prev) => {
      const next = prev.map(f)
      return next.every((a, i) => a === prev[i]) ? prev : next
    })
  /** The open tabs after a state of one session. */
  const applyAgentState = (s: AgentTerminalState): void => mapAgentTabs((a) => withAgentState(a, s))
  // Release step 7: a send from the editor, the problems list or the browser to an Antigravity or OpenCode session waits
  // here while its agent is not free (the person's answer: put it in when it is done), one per session, the newest in place
  // of the one waiting, and none once its tab closes or its session ends. In memory only, so nothing outlives a quit. Its
  // delivery and its words are set where they can read the tabs (deliverAgentSend, sayAgentSend).
  const agentSendDeliverRef = useRef<(id: string, item: HeldSend, atSend: boolean) => Promise<AgentSendOutcome>>(async () => 'gone')
  const agentSendNotifyRef = useRef<(id: string, what: 'held' | 'replaced' | 'dropped' | 'sent') => void>(() => {})
  const [agentSendHold] = useState(() =>
    createAgentSendHold({
      deliver: (id, item, atSend) => agentSendDeliverRef.current(id, item, atSend),
      notify: (id, what) => agentSendNotifyRef.current(id, what)
    })
  )
  /** What a delivery said for each session, shown by the next word of the hold: which input it went into, or why the Host
   *  refused it. */
  const agentSendSaidRef = useRef(new Map<string, string>())
  /** 이름을 고치고 있는 세션 탭. 더블클릭과 우클릭 메뉴가 같은 자리를 연다 */
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null)
  /** 이름 고치기가 끝났다. title 이 null 이면 취소다.
   *
   *  main 이 정규화한 값을 돌려주므로(공백만 남기면 폴더 이름) 화면은 그 값을 받아 적는다. 이름은
   *  탭 라벨이자 Slack 메시지 접두사이자 알림 제목이라, 무엇이 저장됐는지는 main 이 정한다. */
  const endTabRename = (tabId: string, title: string | null): void => {
    setRenamingTabId(null)
    if (title === null) return
    const ref = parseTab(tabId)
    if (ref?.kind !== 'session') return
    // An Antigravity or OpenCode session's tab (release step 7): the Host keeps its name
    if (renameAgentTab(ref.id, title)) return
    void window.api.sessions.rename(ref.id, title).then((next) => {
      if (next === null) return // 그사이 세션이 사라졌다
      setSessions((prev) => prev.map((s) => (s.id === ref.id ? { ...s, title: next } : s)))
    })
  }
  // 지금 보고 있는 탭은 트리가 정한다 — 활성 페인의 활성 탭. 세 종류가 한 트리에 있으므로 별도의
  // activeTabId 상태를 두면 트리와 어긋난다(다른 페인의 탭을 클릭하거나 페인 포커스를 옮기는 순간
  // 갈라진다). 파일 탭 id는 전부터 `file:<path>` 형식이었으므로 파일 관련 코드는 그대로 쓴다
  const activeTabId = (layout && activePaneId ? leafOf(layout, activePaneId)?.activeTabId : null) ?? null
  const activeTab = activeTabId ? parseTab(activeTabId) : null
  /** 활성 탭이 파일일 때만 그 id */
  const activeFileId = activeTab?.kind === 'file' ? activeTabId : null
  const activeSessionId = activeTab?.kind === 'session' ? activeTab.id : null
  /** The active record id when the active tab is a record detail — decides which sidebar row How It
   *  Works keeps lit. Derived from the tab tree for the same reason as activeFileId: a separate piece
   *  of state would drift from the tree the moment another pane's tab is clicked or focus moves. */
  const activeRecordId = activeTab?.kind === 'record' ? activeTab.id : null
  // 활성 탭이 파일일 수 있게 되면서 "지금 보고 있는 것"과 "작업 중인 세션"이 갈라졌다. 세션에 딸린
  // 표시(상태 바, 사용량 폴링)는 마지막으로 활성이었던 세션 탭을 따른다 — 파일을 읽는 동안 상태 바가
  // 비고 컨텍스트·한도 칩이 사라지지 않게. 파일 트리 루트는 여기서 나오지 않고 활성 탭에서 나온다.
  // 렌더 중 갱신은 이 파일의 다른 ref들과 같은 관례이고, 세션이 사라졌는지는 아래 `active`의
  // sessions 조회가 판정하므로 여기서 따로 청소하지 않는다.
  const lastSessionIdRef = useRef<string | null>(null)
  // A remote tab is not a local session: the status bar and usage of the last local one stay as they were (Phase 9b).
  // Nor is an ACP agent session's tab (S5 Task 11): the Host holds it.
  // Nor an agent terminal session's (S5b Task 9).
  if (activeSessionId && !isRemoteSessionKey(activeSessionId) && !isAcpSessionId(activeSessionId) && !isAgentTerminalId(activeSessionId))
    lastSessionIdRef.current = activeSessionId
  const [showNew, setShowNew] = useState(false)
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null) // prefill for WorktreePanel's 'start session'
  // The agent and kind the New Session dialog opens on, from Settings › 에이전트 목록 (openAgentTerminalDialog), with the key
  // that mounts it afresh. For that one dialog only: a later New Session opens as before.
  const [newSessionSeed, setNewSessionSeed] = useState<{ key: number; pick: { kind: 'agent'; id: string }; kind: SessionKind } | null>(null)
  const newSessionKey = useRef(0)
  useEffect(() => {
    if (!showNew) setNewSessionSeed(null)
  }, [showNew])
  // Two different questions, deliberately kept apart (the same split session/startBlocked.ts explains
  // for the new-session dialog). `cli` is runnability — `claude --version` actually ran and printed
  // this — and it is asked with no folder, so it answers for the app's own working directory and
  // nothing else. It feeds the version lines in Settings, where that is exactly the right answer.
  // `cliInstalled` is existence, asked of the machine's PATH and independent of any folder.
  const [cli, setCli] = useState<{ claude: CliStatus; codex: CliStatus } | null>(null)
  const [cliInstalled, setCliInstalled] = useState<{ claude: boolean; codex: boolean } | null>(null)
  // The entry gate's other half (agents screen design 4.4): whether New Session has an agent to pick, read at once and
  // again after the startup search (lib/appEntry.ts says what each part means). With Claude or Codex present it decides
  // nothing, so nothing waits on it.
  const [agentEntry, setAgentEntry] = useState<Omit<EntryFacts, 'cliInstalled'>>({ pickableNow: null, searchDone: false, pickableAfter: false, paired: null, toRemote: false })
  const [appVersion, setAppVersion] = useState('')
  const [hostStatus, setHostStatus] = useState<HostStatus | null>(null)
  /** What the Host says it is holding, or null while it has not said — which is the state this
   *  starts in every time the modal opens, and the state it stays in when there is no Host, when the
   *  connection is down, and when the Host is too slow to answer. The row prints the clause only
   *  once this is filled: zeros would be a claim that nothing of the person's survives closing the
   *  app, and that is the one wrong answer worth avoiding here. */
  const [hostHolding, setHostHolding] = useState<HostHoldings | null>(null)
  // Read from the app's startup and kept current, not only while the Settings modal is open. It used
  // to be read on that open alone, on the reasoning that the Info row was the only thing that drew it
  // — true until the status bar started drawing the "Host update" notice, which is on screen the whole
  // time and would otherwise have stayed hidden until someone visited the very tab it exists to save
  // them a trip to. Polled rather than pushed because the fact changes without anyone asking: the Host
  // replaces itself the first moment it holds nothing (host-replacement design §4), and the notice has
  // to go away when it does. The call answers from inside this app — no round trip to the Host — so
  // the interval is cheap; the Host's own holdings, which are a round trip, stay where they were.
  useEffect(() => {
    let current = true
    const read = (): void => {
      void window.api.host
        .status()
        .then((s) => {
          if (current) setHostStatus((held) => sameOrNext(held, s))
        })
        .catch(() => {})
    }
    read()
    const timer = setInterval(read, HOST_STATUS_POLL_MS)
    // The poll is the floor, not the source. A Host that stops answering has to reach the screen at
    // once — the person is already looking at it, waiting for a session that is not coming — so main
    // pushes every transition and the poll is left in as a backstop for anything that never does.
    const off = window.api.host.onStatus((s) => {
      if (current) setHostStatus(s)
    })
    return () => {
      current = false
      clearInterval(timer)
      off()
    }
  }, [])
  /** Putting the Host's own runtime in place (stage 3 task 2), as main last said it. Read once at mount
   *  and then pushed; the notice it drives sits in the status bar beside the other Host notices. */
  const [hostRuntime, setHostRuntime] = useState<HostRuntimeInstallState | null>(null)
  useEffect(() => {
    let current = true
    void window.api.host
      .runtimeInstall()
      .then((s) => {
        if (current) setHostRuntime(s)
      })
      .catch(() => {})
    const off = window.api.host.onRuntimeInstall((s) => {
      if (current) setHostRuntime(s)
    })
    return () => {
      current = false
      off()
    }
  }, [])
  /** The clock the notice's elapsed seconds read, ticked once a second only while a slow install is on
   *  screen — the count moving is what tells a long antivirus scan from a hang. */
  const [hostRuntimeNow, setHostRuntimeNow] = useState(() => Date.now())
  const hostRuntimeSlow = hostRuntime?.phase === 'preparing' && hostRuntime.slow
  useEffect(() => {
    if (!hostRuntimeSlow) return
    setHostRuntimeNow(Date.now())
    const timer = setInterval(() => setHostRuntimeNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [hostRuntimeSlow])
  const [hostRestarting, setHostRestarting] = useState(false)
  /** The Info tab's *Restart now*: confirm with what ends, replace, then re-read the row. */
  const restartHost = async (): Promise<void> => {
    const h = hostHolding
    // **A Host that is not answering cannot be asked what it holds**, so `hostHolding` is null there
    // and staying silent about it would be the wrong kind of quiet — something does end. The app's own
    // count of sessions that outlive it is the honest answer: it is this app's record of what it
    // handed to that Host, which is exactly what goes away with it.
    const unresponsive = hostStatus?.unresponsive === true
    const kept = unresponsive ? await window.api.host.sessionsOutlivingApp().catch(() => 0) : 0
    const body = unresponsive
      ? kept > 0
        ? t('settings.info.hostRestartUnresponsiveConfirmBody', { kept })
        : t('settings.info.hostRestartUnresponsiveConfirmBodyNone')
      : h
        ? t('settings.info.hostRestartConfirmBody', { sessions: h.sessions, chats: h.chats, terminals: h.terminals, runs: h.runs })
        : t('settings.info.hostRestartConfirmBodyNone')
    const ok = await confirmModal({
      title: t(unresponsive ? 'settings.info.hostRestartUnresponsiveConfirmTitle' : 'settings.info.hostRestartConfirmTitle'),
      body,
      confirmLabel: t('settings.info.hostRestartNow')
    })
    if (!ok) return
    setHostRestarting(true)
    try {
      const status = await window.api.host.replace()
      setHostStatus(status)
      setHostHolding(status.connected ? await window.api.host.holdings().catch(() => null) : null)
    } finally {
      setHostRestarting(false)
    }
  }
  // The moment the check finished has to be held alongside the state so the "checked at 17:43" line
  // can carry it. Events that are not results (checking, downloading) have no time.
  const [update, setUpdate] = useState<(UpdateStatus & { checkedAt: number | null }) | null>(null)
  const [checkClickedAt, setCheckClickedAt] = useState<number | null>(null)
  // The version a toast already announced. Re-checking reuses the cache and delivers downloaded again, so each version is announced once.
  const notifiedUpdateRef = useRef<string | null>(null)
  // The install toast on screen, so 'manual' can replace the 'downloaded' one rather than stack on it.
  const readyToastRef = useRef<number | null>(null)
  /** The manual-install copy offer (lib/copyInstallOffer) is made once per run, not again on a remount. */
  const copyOfferedRef = useRef(false)
  // The update campaign. A value is present only when this app is in the target range. It is a ref
  // because the onStatus subscription — registered once at mount — has to see the latest campaign (a
  // plain state would leave the closure stale).
  const [campaign, setCampaign] = useState<UpdateCampaignInfo | null>(null)
  const campaignRef = useRef<UpdateCampaignInfo | null>(null)
  // Keybindings. The global key handler is registered once at mount so it reads through a ref, and it
  // is also held as state so the settings screen can draw the list.
  const [keyOverrides, setKeyOverrides] = useState<Record<string, string[]>>({})
  const bindingsRef = useRef<Bindings>(resolveBindings({}, ACTIONS))
  bindingsRef.current = resolveBindings(keyOverrides, ACTIONS)
  // Every UI action runs through this registry (knowledge/decisions/ADR-007): the keydown listener, the command
  // palette, and later the actions plugins contribute. What each core action does is actionImplRef, rebuilt every
  // render further down once everything it calls exists; an effect beside the keydown listener registers one
  // delegate per action that reads it from there.
  const [actionRegistry] = useState(createActionRegistry)
  const actionImplRef = useRef<Record<ActionId, ActionHandler> | null>(null)
  // The palette box, open on actions ('>'), on files ('') or on text in files ('%'); null when closed (CommandPalette).
  const [paletteOpen, setPaletteOpen] = useState<{ query: PaletteStart } | null>(null)
  /** The commands plugins contribute, as the Host last listed them (read each time the palette opens). */
  const [pluginCommands, setPluginCommands] = useState<PanelCommand[]>([])
  /** openPluginPanel as of the latest render, for the registry's plugin delegates (applyPluginCommands). */
  const openPluginPanelRef = useRef<(c: PanelCommand & { projectRoot?: string }) => void>(() => {})
  /** Disposers of the plugin commands in the registry now, one per command. */
  const pluginDisposersRef = useRef<Array<() => void>>([])
  /** Where focus was before the palette opened (openPalette), given back when it closes. */
  const paletteRestoreRef = useRef<HTMLElement | null>(null)
  /** A piece of the workbench on its way to an agent (spec W4), shown in ContextPreview until attached or dropped. A
   *  piece of a file (`ref.path`) is checked against the file on disk again as it is attached. */
  const [contextPreview, setContextPreview] = useState<{
    ref: ContextRef
    text: string
    masked: number
    cut: 'start' | 'end' | null
    stripped: number
    dirty: boolean
    mainOnly: boolean
    sessions: ContextTarget[]
  } | null>(null)
  /** 레일의 탐색기 버튼 툴팁. 사용자가 키를 바꿨으면 바꾼 키가 나와야 하므로 기본값이 아니라 해석된
   *  바인딩에서 읽는다. 그 액션의 키를 모두 지운 사용자에게는 이름만 남는다 */
  const explorerChord = bindingsRef.current['explorer.toggleMode']?.[0]
  const explorerShortcutLabel = explorerChord
    ? `${t('explorer.rail.toggle')} (${formatChord(explorerChord)})`
    : t('explorer.rail.toggle')
  /** 레일의 홈 버튼 툴팁. 탐색기와 같은 이유·같은 방식이다 — 이 화면으로 돌아오는 길이 버튼
   *  하나뿐이었으므로, 키가 있다는 사실도 그 버튼에서 알게 한다. */
  const homeChord = bindingsRef.current['sidebar.home']?.[0]
  const homeShortcutLabel = homeChord
    ? `${t('session.rail.openSessions')} (${formatChord(homeChord)})`
    : t('session.rail.openSessions')
  /** The run configuration pill's shortcut, for its title — run.selectConfig opens the pill's menu, so
   *  the hint belongs there, not on the "Manage run configurations…" footer row (that opens the
   *  manager instead). Same derivation as explorerChord: read the resolved binding, not the default,
   *  so a rebind shows up here too. Undefined when the user cleared every binding for it. */
  const runSelectConfigChord = bindingsRef.current['run.selectConfig']?.[0]
  const runSelectConfigShortcut = runSelectConfigChord ? formatChord(runSelectConfigChord) : undefined
  const [sidebarOpen, setSidebarOpen] = useState(() => savedAtStart?.panels.sidebar.open ?? true)
  const [explorerOpen, setExplorerOpen] = useState(() => savedAtStart?.panels.sidebar.view === 'explorer')
  // 키 핸들러는 []로 한 번만 등록되어 첫 렌더의 클로저를 붙잡는다. toggleExplorer 가 렌더 값을 읽으면
  // 단축키가 늘 같은 방향으로만 계산되므로, 최신 값을 이 ref 로 읽는다(이 파일의 다른 ref 들과 같은 이유)
  const explorerOpenRef = useRef(explorerOpen)
  explorerOpenRef.current = explorerOpen // the file explorer toggle
  // Read by toggleSidebar, for the reason explorerOpenRef is: the keydown listener closes over the
  // first render, and whether the sidebar is on screen decides whether a press shows a view or
  // collapses it.
  const sidebarOpenRef = useRef(sidebarOpen)
  sidebarOpenRef.current = sidebarOpen
  const [showSettings, setShowSettings] = useState(false)
  const agentAccounts = useAgentAccounts(showSettings, agentTabs)
  // Whose colours the agents' tabs, History rows and status bar draw
  const agentRegs = agentAccounts.settings?.reviewers ?? []
  // The CLI tab's install status, as CliSettings last read it, for McpSettings beside it.
  const [cliInstallStatus, setCliInstallStatus] = useState<CliInstallStatus | null>(null)
  const [settingsTab, setSettingsTab] = useState<
    | 'general'
    | 'appearance'
    | 'accounts'
    | 'creativeHub'
    | 'agentList'
    | 'agent'
    | 'cli'
    | 'hiw'
    | 'info'
    | 'shortcuts'
    | 'slack'
    | 'notifications'
    | 'github'
    | 'kubernetes'
    | 'lsp'
    | 'remote'
    | 'phones'
    | 'plugins'
    | 'extensions'
    | 'agentProfiles'
    | 'modelProfiles'
    | 'security'
    | 'worktree'
    | 'history'
  >('general') // the settings sidebar, with general and accounts added
  /** The Run (or a Job row with no Run of its own) Run detail opened Settings › Security & Access for: Audit Logs shows
   *  its calls only, until the filter is cleared or Settings closes. */
  const [auditRun, setAuditRun] = useState<AuditFocus | null>(null)
  useEffect(() => {
    if (!showSettings) setAuditRun(null)
  }, [showSettings])
  /** Whether this Astera names phones at all: a release from before the phone app does not. */
  const [phonesShown, setPhonesShown] = useState(false)
  useEffect(() => {
    void window.api.phones.shown().then(setPhonesShown, () => {})
  }, [])
  /** The profiles a finding's button opened Settings › Agent profiles for (lifecycle design §7), highlighted there until
   *  the tab changes or Settings closes. */
  const [profileFocus, setProfileFocus] = useState<string[] | null>(null)
  useEffect(() => {
    if (!showSettings || settingsTab !== 'agentProfiles') setProfileFocus(null)
  }, [showSettings, settingsTab])
  /** The paired Runtime a finding's button opened Settings › Remote Runtimes for (remote governance design §6.3), whose
   *  detail opens there, until the tab changes or Settings closes. */
  const [runtimeFocus, setRuntimeFocus] = useState<string | null>(null)
  /** The install screen's [연결] opened Settings › Remote Runtimes, to connect one (remote verification design F5). */
  const [toConnect, setToConnect] = useState(false)
  useEffect(() => {
    if (!showSettings || settingsTab !== 'remote') {
      setRuntimeFocus(null)
      setToConnect(false)
    }
  }, [showSettings, settingsTab])
  /** Settings › Plugins opened at the left rail section, from the rail's More plugins menu, until the tab changes or it
   *  closes. */
  const [railFocus, setRailFocus] = useState(false)
  useEffect(() => {
    if (!showSettings || settingsTab !== 'plugins') setRailFocus(false)
  }, [showSettings, settingsTab])
  /** Settings › Security & Access opened at Findings, from the Agent profiles mark, until the tab changes or it closes. */
  const [findingsFocus, setFindingsFocus] = useState(false)
  useEffect(() => {
    if (!showSettings || settingsTab !== 'security') setFindingsFocus(false)
  }, [showSettings, settingsTab])
  /** Settings › 에이전트 목록's + 직접 등록: a nonce that takes Settings › 에이전트 › 검토자 to its add form. Dropped once the agent
   *  tab is left, since the group mounts afresh with each visit and a nonce it still had would ask again. */
  const [reviewerAddFocus, setReviewerAddFocus] = useState(0)
  useEffect(() => {
    if (!showSettings || settingsTab !== 'agent') setReviewerAddFocus(0)
  }, [showSettings, settingsTab])
  /** Settings › 에이전트 목록's [터미널 열기] (agents screen design 3.2): New Session on that agent in the Terminal kind, which
   *  the person still starts there. The new key mounts the dialog afresh even when it was already open under Settings, so
   *  the seed applies (controller ruling R4); what was typed there goes, for an explicit action. */
  const openAgentTerminalDialog = (id: string): void => {
    setShowSettings(false)
    setNewSessionSeed({ key: ++newSessionKey.current, pick: { kind: 'agent', id }, kind: 'terminal' })
    setShowNew(true)
  }
  /** A Job or Run a finding's button asked for, opened once the Jobs view has its project's list (the effect by the
   *  detail's below). */
  const [jobToOpen, setJobToOpen] = useState<string | null>(null)
  /** Settings fields changed since the modal opened (audit UI-7). */
  const settingsTouched = useRef(createTouched())
  const [wtRoot, setWtRoot] = useState('') // the worktree root in the settings modal
  // 에이전트 권한 모드. **기본이 yolo 라 초기값도 true 다** — false 로 두면 모달이 열리는 순간
  // 꺼진 체크박스가 잠깐 보였다가 켜지고, 그 깜빡임은 사용자가 끈 것으로 읽힌다.
  const [agentYolo, setAgentYolo] = useState(true)
  const [workUnitTrackingEnabled, setWorkUnitTrackingEnabled] = useState(false) // the work unit tracking toggle
  const [agentBrowserEnabled, setAgentBrowserEnabled] = useState(false) // the agent browser toggle
  const [agentAppEnabled, setAgentAppEnabled] = useState(false) // the agent app workspace toggle
  /** Which Phase 1 workspace features are on (core/settings/workspaceFeatures.ts): null until main answers, and a
   *  surface shows only on an explicit true, so a turned off Problems tab or send button never appears for a moment. */
  const [workspaceFeatures, setWorkspaceFeaturesState] = useState<WorkspaceFeatures | null>(null)
  /** The one read of the switches, shared by this state and the layout restore so the two cannot disagree. A failed
   *  read is the defaults, every feature on, as a missing settings file is. */
  const [featuresAsked] = useState(() =>
    window.api.settings.getWorkspaceFeatures().catch(() => ({ ...WORKSPACE_FEATURES_DEFAULTS }))
  )
  const workspaceFeaturesRef = useRef(workspaceFeatures)
  const setWorkspaceFeatures = useMemo(() => writeThrough(workspaceFeaturesRef, setWorkspaceFeaturesState), [])
  /** A switch in Settings > General: applied at once, and only that switch is put back when main cannot save it (a
   *  second switch flipped meanwhile keeps its new value). */
  const toggleWorkspaceFeature = (key: keyof WorkspaceFeatures, next: boolean): void => {
    const current = workspaceFeaturesRef.current
    if (!current) return
    const updated = { ...current, [key]: next }
    setWorkspaceFeatures(updated)
    if (key === 'layoutMemory' && !next) clearLayout()
    void window.api.settings.setWorkspaceFeatures(updated).catch((err) => {
      setWorkspaceFeatures((f) => (f ? { ...f, [key]: !next } : f))
      toast.error(
        t('settings.workspace.saveFailed', {
          detail: err instanceof Error ? err.message : String(err)
        })
      )
    })
  }
  // The mirror panes' sizes, one reporter per session however many panes show it. A size the Host
  // could not take leaves the app at its own size: nothing to tell the person.
  const [mirrorSizes] = useState(() => createSessionSizeReporters((id, size) => void window.api.workspace.size(id, size).catch(() => undefined)))
  // Which kind the new-session and resume dialogs open on. Needed outside the settings modal — both
  // dialogs seed their own selection from it — so it is loaded at mount rather than only while the
  // modal is open.
  const [defaultSessionKind, setDefaultSessionKind] = useState<SessionKind>('terminal')
  /** Whether the one first-run question has been put to this person — null until main has said.
   *  False only on a machine with no settings file at all, so an update never sees the modal
   *  (main/appSettingsStore.ts's firstRunAsked carries the whole rule). */
  const [firstRunAsked, setFirstRunAsked] = useState<boolean | null>(null)
  /** Whether a session has ever been made here (main/appSettingsStore.ts's firstSessionMade): the empty screen's guide shows
   *  while it is false. null until read, so nothing flashes in front of an existing user. */
  const [firstSessionMade, setFirstSessionMade] = useState<boolean | null>(null)
  /** What the guide lists; null until the agent list has arrived (a failed read leaves it null, so no guide). */
  const [guideAgents, setGuideAgents] = useState<GuideAgent[] | null>(null)
  // Whether the Jobs sidebar view is showing — same convention as explorerOpen (toggleJobs mirrors
  // toggleExplorer below), just for the read-only orchestration view instead of the file tree.
  const [jobsOpen, setJobsOpen] = useState(() => savedAtStart?.panels.sidebar.view === 'jobs')
  // Read by toggleJobs for the same reason explorerOpenRef exists: the keydown listener is registered
  // once with [] and closes over the first render, so a toggle that reads the render value would always
  // compute the same direction from the keyboard.
  const jobsOpenRef = useRef(jobsOpen)
  jobsOpenRef.current = jobsOpen
  // Whether the How It Works sidebar view is showing — same convention as jobsOpen (toggleHiw mirrors
  // toggleJobs below), unlike Jobs there is no feature flag gating it off the rail.
  const [hiwOpen, setHiwOpen] = useState(() => savedAtStart?.panels.sidebar.view === 'understanding')
  const hiwOpenRef = useRef(hiwOpen) // see jobsOpenRef
  hiwOpenRef.current = hiwOpen
  /** The plugin sidebar view chosen, by its contribution key (Phase 2 remaining); shown only while its plugin offers it. */
  const [pluginSidebar, setPluginSidebar] = useState<string | null>(() => pluginKeyOf(savedAtStart?.panels.sidebar.view ?? ''))
  const pluginSidebarRef = useRef(pluginSidebar) // see jobsOpenRef
  pluginSidebarRef.current = pluginSidebar
  /** Whether the chosen plugin view's plugin offers it now: set where the plugin list is read below (final review M2). */
  const pluginOfferedRef = useRef(false)
  // The current project's understanding, loaded by the effect near currentProject below (it cannot sit
  // here — that effect depends on currentProject, declared much later, and a dependency array is
  // evaluated during render, so it would throw a TDZ ReferenceError this early). null covers both "no
  // project" and "never analyzed" — UnderstandingView draws the same empty state for either.
  //
  // **The root rides along with it.** The cache holds only one project's data, so the data alone
  // cannot say which project it belongs to. Without the root, every place that needs to ask "is this
  // the right project?" would ask the proxy question `rec.projectRoot !== currentProject` instead —
  // which only compares a tab record against the current project, not the cache itself. Between
  // switching projects and the IPC round trip finishing, the two are out of sync, and in that window
  // two projects sharing the same record id would attach A's status and A's explanation to B's tab.
  // With the root sitting here, the consumers below can ask directly instead of through that proxy.
  /** 이해를 다시 읽게 하는 신호. 분석이 끝났을 때 올린다 — 아래 effect 는 프로젝트가 바뀔
   *  때만 도는데, 분석은 프로젝트를 바꾸지 않으면서 그 값을 바꾼다. */
  const [understandingSeq, setUnderstandingSeq] = useState(0)
  const [understanding, setUnderstanding] = useState<{
    root: string
    data: ProjectUnderstanding | null
  } | null>(null)
  /** How It Works screen's open-task section — same shape as `understanding` just above, right down
   *  to why the root rides along with it (that comment applies here unchanged) and why a second
   *  sequence number exists (a completed/cancelled task's own IPC call does not change
   *  `currentProject`, so the loading effect would never re-run without one). */
  const [sessionTasksSeq, setSessionTasksSeq] = useState(0)
  const [openTasks, setOpenTasks] = useState<{ root: string; data: OpenSessionTask[] } | null>(null)
  const [isMax, setIsMax] = useState(false)
  const [usage, setUsage] = useState<SessionUsage | null>(null)
  // What the Host says of the Antigravity or OpenCode tab on screen (release step 7): the status bar's chips where agy's
  // statusLine fills them
  const [agentFacts, setAgentFacts] = useState<SessionFacts | null>(null)
  const [rollStates, setRollStates] = useState<Record<string, RollStateEvent>>({})
  const [schedStates, setSchedStates] = useState<Record<string, SchedStateEvent>>({}) // the schedule banner
  const [busy, setBusy] = useState<Record<string, boolean>>({}) // whether each session is working — the tab spinner
  // A session that went takes its marks with it (performance audit, renderer): the working mark, the roll and schedule
  // banners and the composer draft were kept for every session the app ever showed. Only ids that were in the list and
  // left it: a mark can arrive for a new session before the list names it.
  const shownSessionIds = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const now = new Set(sessions.map((s) => s.id))
    const gone = new Set([...shownSessionIds.current].filter((id) => !now.has(id)))
    shownSessionIds.current = now
    if (gone.size === 0) return
    setBusy((p) => dropKeys(p, gone))
    setRollStates((p) => dropKeys(p, gone))
    setSchedStates((p) => dropKeys(p, gone))
    forgetDrafts(gone)
    // Their workspace mirrors and pictures too (second pass R2-2: kept for every session that ever opened one).
    const mirrorsLeft = dropKeys(mirrorsRef.current, gone)
    if (mirrorsLeft !== mirrorsRef.current) {
      mirrorsRef.current = mirrorsLeft
      setMirrors(mirrorsLeft)
    }
    mirrorFrames.drop(gone)
  }, [sessions])
  const shownRemoteKeys = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const now = new Set(remoteSessions.map((r) => r.key))
    const gone = new Set([...shownRemoteKeys.current].filter((k) => !now.has(k)))
    shownRemoteKeys.current = now
    if (gone.size > 0) setRemoteStatus((p) => dropKeys(p, gone))
  }, [remoteSessions])
  // Every session whose roll-state / schedule push listener has decided banner state at least once. A
  // seed reply is dropped for a session already in the set: an invoke reply and a push have no order
  // between them, so a push — including an 'off'/'none' that removed the banner — is always the fresher
  // fact. This replaces the old "already in state" presence guard, which could not tell a removal from a
  // never-seeded session and so let a just-disabled banner be re-seeded. A push that decides nothing is
  // not recorded: 'stalled' is a toast and leaves the banner alone, so marking it heard would drop a
  // seed that is still the only thing that knows what the banner should say.
  const heardRollRef = useRef<Set<string>>(new Set())
  const heardSchedRef = useRef<Set<string>>(new Set())
  const [fileTabs, setFileTabs] = useState<FileTab[]>([]) // file viewer tabs
  // How It Works record detail tabs. Kept in a separate list for the same reason as file tabs — a
  // `record:<id>` tab id carries neither the project nor the title, so this tab could not be drawn,
  // and this tab's project could not be answered, from the tree string alone (see RecordTab's comment
  // in WorkbenchTabs.tsx).
  const [recordTabs, setRecordTabs] = useState<RecordTab[]>([])
  /** Media tab id → reload nonce (openMedia bumps it when a link names an already-open file) */
  const [mediaNonces, setMediaNonces] = useState<Record<string, number>>({})
  /** Preview (browser) tabs. Renderer-only, like fileTabs; the page state lives in the mounted webview */
  const [browserTabs, setBrowserTabs] = useState<BrowserTab[]>([])
  /** Plugin panel tabs (Phase 2 step 3): what each draws while held and the project its panel was opened in. The page
   *  lives in the panel's guest, which main hosts (main/plugins/panelGuests.ts). */
  const [pluginTabs, setPluginTabs] = useState<PluginPanelTabInfo[]>([])
  /** Plugin tab id → retry nonce (openPluginPanel bumps it: a tab not showing its page asks main again) */
  const [pluginNonces, setPluginNonces] = useState<Record<string, number>>({})
  const browserTabsRef = useRef(browserTabs)
  /** Which tab each preview guest belongs to, as its pane said when the guest came to be: main names a guest when its
   *  page asks for a new window or is refused a move (remote preview design §7.5). */
  const browserGuests = useRef(new Map<number, string>())
  browserTabsRef.current = browserTabs
  /** Browser tab id → loading. Chip state, not tab identity */
  const [browserLoading, setBrowserLoading] = useState<Record<string, boolean>>({})
  /** Sessions whose agent tab has a script running — the chip's ring. Keyed by session id. */
  const [agentBusy, setAgentBusy] = useState<Record<string, boolean>>({})
  /** The agent's last acted point per session, for BrowserPane's pointer. `seq` increments per event
   *  so a repeat at the same point still animates. Cleared when the session's next run starts: the
   *  point kept from the last run belongs to a page that may be gone, and a helper that outlived a
   *  Stop can add one after the run ended. */
  const [agentPointer, setAgentPointer] = useState<Record<string, AgentPointerState>>({})
  /** Browser tab id → how many times openBrowserTab reused it. BrowserPane reloads when it changes */
  const [browserNonce, setBrowserNonce] = useState<Record<string, number>>({})
  // The flow step picked on a record tab. Keyed by scopeKey — project and record together, because a
  // tab id (`record:<recordId>`) has no project in it, and keying on that alone would let two
  // projects sharing a record id leak each other's scoping. The tab record already has both, so this
  // costs nothing extra.
  // Cleared when its tab closes (closeWorkbenchTab) — left alone it would grow for the life of the
  // session, and reopening a closed tab would resurrect a scope the user never set.
  const [scopedNode, setScopedNode] = useState<Record<string, string | null>>({})
  interface FileBuffer {
    /** 항상 LF다. CodeMirror가 문서를 LF로 정규화하므로 버퍼도 같은 모양이어야 에디터 상태와 비교되고
     *  재사용된다. 디스크의 줄바꿈은 eol에 따로 들고 있다가 쓸 때 되돌린다 */
    content: string
    savedContent: string
    /** 이 파일이 디스크에서 쓰는 줄바꿈. 저장할 때 되돌려 주지 않으면 CRLF 파일이 첫 저장에 LF로 바뀌고
     *  git에는 전 줄이 변경으로 잡힌다 */
    eol: Eol
    readOnly: boolean
    loading: boolean
    error: string | null
    conflict: boolean
  }
  const [fileBuffers, setFileBuffers] = useState<Record<string, FileBuffer>>({}) // file buffers — editing, saving, external changes
  /** A server project's file tabs (remote workspace screens design §2.5) and their buffers by tab id: the server file
   *  flow keeps them (polish design M15), each change read fresh in the same turn; App wires it to the screen. */
  const serverFlowTRef = useRef(t)
  serverFlowTRef.current = t
  /** Lets go of one server project's pictures (server markdown preview): kept ones are dropped and shown ones asked again. */
  const dropServerImages = (root: Pick<RemoteRoot, 'runtimeId' | 'projectId'>): void => {
    invalidateImagesWhere((k) => k.startsWith(serverImageKeyPrefix(root)))
  }
  const serverFlow = useMemo(
    () =>
      createServerFileFlow({
        source: (root) => serverSource(root),
        permissionOf: (id) => pairedRuntimesRef.current.find((r) => r.runtimeId === id)?.permission,
        platformOf: (id) => pairedRuntimesRef.current.find((r) => r.runtimeId === id)?.platform,
        linkOf: serverLinkOf,
        askConflict: (name) => new Promise((resolve) => setServerConflict({ name, resolve })),
        confirmClose: (title) =>
          confirmModal({
            title: serverFlowTRef.current('files.unsaved.title'),
            body: title ? serverFlowTRef.current('files.unsaved.bodyWithTitle', { title }) : serverFlowTRef.current('files.unsaved.body'),
            confirmLabel: serverFlowTRef.current('common.close')
          }),
        toastError: (message) => void toast.error(message),
        toastLost: (message) => {
          const id = toast.error(message)
          return () => dismiss(id)
        },
        flush: flushPendingEdits,
        describe: (f) => describeServerFailure(f, serverFlowTRef.current),
        t: (key, p) => serverFlowTRef.current(key, p),
        onSaved: () => setServerRefreshKey((n) => n + 1),
        // A file that took the server's text may name pictures that changed with it
        onReloaded: (tab) => {
          if (isMarkdownPath(tab.rel)) dropServerImages(rootOfServerTab(tab))
        }
      }),
    []
  )
  const { tabs: serverFileTabs, buffers: serverBuffers } = useServerFileFlow(serverFlow)
  /** A server change's diff tabs (remote workspace screens design §2.7): the project and the file each shows. */
  const [serverDiffTabs, setServerDiffTabs] = useState<Array<{ id: string; root: RemoteRoot; path: string; title: string }>>([])
  /** The diff tabs as they are now, for a step that runs after an await (closeServerExplorer's unsaved-changes question) */
  const serverDiffTabsRef = useRef(serverDiffTabs)
  serverDiffTabsRef.current = serverDiffTabs
  /** Per file tab, the line a console link asked to see (Task: run console). Consumed once by
   *  FileEditor; dropped when the user clicks or edits in that tab first, or when the tab closes. */
  const [pendingReveal, setPendingReveal] = useState<Record<string, { line: number; col?: number; nonce: number }>>({})
  const revealNonceRef = useRef(0)
  const requestReveal = (tabId: string, at: { line: number; col?: number }): void => {
    revealNonceRef.current += 1
    setPendingReveal((prev) => ({ ...prev, [tabId]: { ...at, nonce: revealNonceRef.current } }))
  }
  const dropReveal = (tabId: string): void =>
    setPendingReveal((prev) => {
      if (!(tabId in prev)) return prev
      const next = { ...prev }
      delete next[tabId]
      return next
    })
  /** 파일 탭별 마크다운 뷰 모드. fileTabs·fileBuffers 와 같은 자리에 두는 이유는 탭이 닫힐 때
   *  함께 지워져야 하기 때문이다. 마지막으로 고른 모드는 localStorage 에 남아 새로 여는 .md 탭의
   *  기본값이 된다 — cm.sidebarWidth 와 같은 관례다 */
  const [mdModes, setMdModes] = useState<Record<string, MdViewMode>>({})
  const mdModesRef = useRef(mdModes)
  mdModesRef.current = mdModes
  /** 페인별 EditorView — 파일 탭별이 아니다. FileEditor 는 페인 하나당 하나이고 그 페인 안에서
   *  파일이 바뀌어도(같은 마크다운 파일 사이든, 마크다운·비-마크다운 사이든) 재사용되며, onViewChange
   *  는 그 인스턴스의 마운트·언마운트에서만 불린다 — 파일 탭 id 로 저장했다면 한 페인에서 두 번째로
   *  여는 마크다운 파일은 영원히 null 을 받았을 것이다(뷰는 그대로인데 map 의 키만 새 파일 것이길
   *  기다리므로). 뷰가 생기는 시점은 FileEditor 의 마운트라 ref 로는 렌더가 다시 돌지 않는다 —
   *  그래서 상태다. */
  const [mdViews, setMdViews] = useState<Record<string, EditorView | null>>({})
  /** The same for a pane's server file editor. Kept apart from mdViews: a pane's local editor stays mounted (hidden) while
   *  a server tab shows and tells its view only when it mounts, so a server editor leaving would take the local one's. */
  const [serverMdViews, setServerMdViews] = useState<Record<string, EditorView | null>>({})
  // 죽은 페인의 항목을 지운다 — PaneGrid 의 lastFileOfPane 이 자기 것을 정리하는 것과 같은 이유
  // (그 파일의 주석 참고)다. FileEditor 의 언마운트가 이미 onViewChange(null) 을 부르므로 이 정리가
  // 없어도 죽은 참조가 남지는 않지만(destroy() 된 EditorView 를 계속 붙잡지는 않는다), 다시 쓰이지
  // 않을 페인 id 키가 사라진 페인마다 하나씩 map 에 영원히 쌓이는 것은 그것과는 별개의 문제라 이
  // effect 로 정리한다.
  useEffect(() => {
    const livePanes = new Set(layout ? leaves(layout).map((l) => l.id) : [])
    setMdViews((prev) => {
      let changed = false
      const next: Record<string, EditorView | null> = {}
      for (const [paneId, view] of Object.entries(prev)) {
        if (livePanes.has(paneId)) next[paneId] = view
        else changed = true
      }
      return changed ? next : prev
    })
  }, [layout])
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    // 500 rather than the original 280. Account rows carry a provider badge, the label, the `default`
    // badge and a login dot, and the history and worktree panels below them hold paths, so the default
    // opens wide enough to read all three without dragging. It sits just under the 520 clamp — the user
    // can only narrow it from here, which is the cheap direction.
    // Only applies with no stored width; a width the user dragged is theirs and is never overridden.
    const v = Number(localStorage.getItem('cm.sidebarWidth'))
    return v >= 160 && v <= 520 ? v : 500
  })
  const sidebarRef = useRef<HTMLElement>(null)

  // A reference to the latest value for keyboard tab switching — the global listener registers once and reads without going stale
  // (sessionsRef is declared with its state above: it moves with every write, not here at render)
  const activeFileIdRef = useRef(activeFileId)
  activeFileIdRef.current = activeFileId
  const MD_MODE_KEY = 'cm.md.viewMode'
  const defaultMdMode = (): MdViewMode => {
    const stored = localStorage.getItem(MD_MODE_KEY)
    return isMdViewMode(stored) ? stored : 'split'
  }
  const setMdMode = (tabId: string, mode: MdViewMode): void => {
    localStorage.setItem(MD_MODE_KEY, mode)
    setMdModes((prev) => ({ ...prev, [tabId]: mode }))
  }
  const modalOpenRef = useRef(false)
  modalOpenRef.current = showNew || showSettings
  const fileTabsRef = useRef(fileTabs)
  fileTabsRef.current = fileTabs
  // 탭 순환이 쓰는 것 — 클릭과 같은 경로를 타야 종류에 상관없이 같은 일이 일어난다
  const selectWorkbenchTabRef = useRef<(tabId: string) => void>(() => {})
  /** The id of the tab Ctrl+W may close. **Sessions are excluded** — that key must not kill a
   *  process. Files and records are both lightweight, read-only tabs that open and close freely, so
   *  both belong here. Browser tabs too — closing one closes a page, not a process. A cluster object's
   *  tab too: closing it ends only its own watch, never anything in the cluster. A plugin's panel tab too: closing it ends
   *  only its guest. */
  const closableTabIdRef = useRef<string | null>(null)
  // 탭 트리에서 파생시킨다 — activeFileId 와 같은 이유다: 따로 상태를 두면 다른 페인의 탭을
  // 누르는 순간 트리와 갈라진다
  closableTabIdRef.current =
    activeTab?.kind === 'file' || activeTab?.kind === 'rfile' || activeTab?.kind === 'rdiff' || activeTab?.kind === 'record' || activeTab?.kind === 'browser' || activeTab?.kind === 'app' || activeTab?.kind === 'media' || activeTab?.kind === 'rmedia' || activeTab?.kind === 'tmedia' || activeTab?.kind === 'kube' || activeTab?.kind === 'plugin' || activeTab?.kind === 'git'
      ? activeTabId
      : null
  /** The close function itself. `closeWorkbenchTab` is recreated every render and its body reads
   *  render-time values (via closeFileTab), so a subscription registered once (an agent tab closing when its
   *  session ends) that called a captured stale closure would act on outdated tabs. */
  const closeWorkbenchTabRef = useRef<(tabId: string) => void>(() => {})
  const fileBuffersRef = useRef(fileBuffers) // keeps the external-change handler from going stale
  fileBuffersRef.current = fileBuffers
  // 파일별 에디터 상태 캐시. FileEditor보다 오래 살아야 하므로 여기서 소유한다 (editorStateCache.ts의 주석)
  const editorCacheRef = useRef(new EditorStateCache())
  // onKey is registered once at mount, so values and callbacks recreated on every render are read through refs
  const tRef = useRef(t)
  tRef.current = t

  // The astera command, offered (2026-09-30): while this app holds an account and the command is not
  // installed, a toast says sessions and Jobs can be run from a terminal too, even with the app closed,
  // and opens Settings → CLI, where Install and its PATH checkbox are. **Settled by the person, not
  // by being shown**: the mark is written when they close it or press the button (or the command turns
  // out installed), so a renderer reload right after it appeared does not lose it for good (measured in
  // the dev app). `cliOfferedThisRun` keeps StrictMode's second run from showing a second one.
  useEffect(() => {
    if (accounts.length === 0 || cliOfferedThisRun) return
    const settle = (): void => {
      try {
        localStorage.setItem('cm.cliOffered', '1')
      } catch {
        /* storage refused: it may be offered again, which is the lesser harm */
      }
    }
    try {
      if (localStorage.getItem('cm.cliOffered') === '1') return
    } catch {
      return
    }
    cliOfferedThisRun = true
    void window.api.cli
      .status()
      .then((s) => {
        if (s.installed) return settle()
        const id = toast.info(tRef.current('settings.cli.offer'), {
          onDismiss: settle,
          action: {
            label: tRef.current('settings.cli.offer.open'),
            onClick: () => {
              settle()
              dismiss(id)
              setSettingsTab('cli')
              setShowSettings(true)
            }
          }
        })
      })
      .catch(() => {
        cliOfferedThisRun = false
      })
  }, [accounts.length])
  // win32: the start took the astera folder off the user Path because it made that Path too long for
  // new shells (main/userPath.ts takeOffUserPathIfItBreaks). Said once, with the way back in Settings.
  useEffect(() => {
    if (cliPathRepairAskedThisRun) return
    cliPathRepairAskedThisRun = true
    void window.api.cli
      .pathRepairedAtStart()
      .then((removed) => {
        if (!removed) return
        const id = toast.info(tRef.current('settings.cli.pathRepaired.toast'), {
          action: {
            label: tRef.current('settings.cli.offer.open'),
            onClick: () => {
              dismiss(id)
              setSettingsTab('cli')
              setShowSettings(true)
            }
          }
        })
      })
      .catch(() => {})
  }, [])
  // The install button on the toast is pressed later — it has to see the real number of running sessions at that moment
  const runningCountRef = useRef(0)

  /** Installs the update right away. The app quits immediately, so it asks first when sessions are still running.
   *
   *  What quitting costs is counted, not assumed, for the same reason the close button counts it
   *  (closeWindow above): the Host keeps its own sessions running through the quit, and it takes a
   *  moment to start, so at boot some of the running sessions are the app's own children and some are
   *  not. `updateConfirmBody` turns the two counts into the sentence true of both halves — and, unlike
   *  the close button's, one that stops short of promising the sessions come back, since only the
   *  version being installed knows whether it retires this Host. Nothing kept, on a failure, is the
   *  safe reading here too: it promises the person nothing survives. */
  const installUpdate = async (): Promise<void> => {
    const running = runningCountRef.current
    if (running > 0) {
      const [kept, hostSurvives] = await Promise.all([
        window.api.host.sessionsOutlivingApp().catch(() => 0),
        // Nothing survives, on a failure: the safe reading here is the one that promises least.
        window.api.host.survivesUpdate().catch(() => false)
      ])
      const body = updateConfirmBody(running, kept, hostSurvives)
      const ok = await confirmModal({
        title: tRef.current('update.confirm.title'),
        body: tRef.current(body.key, body.params),
        confirmLabel: tRef.current('update.toast.installNow')
      })
      if (!ok) return
    }

    // **The outcome is read now, because on macOS the app does not always leave.** Squirrel.Mac
    // refuses a build whose signature it cannot match against the running app's, and on an
    // ad-hoc-signed release that refusal is permanent (src/main/manualInstall.ts). Before this,
    // main answered nothing and the renderer waited for a quit that never came: the button was
    // indistinguishable from a dead one. A rejection is folded into the same shape rather than
    // thrown away — an updater that failed to load never registers this handler at all.
    let outcome: InstallOutcome
    try {
      outcome = await window.api.update.install()
    } catch (e) {
      outcome = { mode: 'failed', message: (e as Error)?.message ?? String(e) }
    }
    const notice = installOutcomeNotice(outcome)
    if (!notice) return // the automatic path (the app is already on its way out), or the person kept their unsaved files

    if (outcome.mode === 'failed') {
      await confirmModal({
        title: tRef.current('update.manual.title'),
        body: tRef.current(notice.key, notice.params),
        confirmLabel: tRef.current('common.close')
      })
      return
    }
    // Quitting is confirmed rather than done: the new app is sitting in Finder, and a window that
    // vanished on its own would take the only explanation of what to do next with it.
    const move = await confirmModal({
      title: tRef.current('update.manual.title'),
      body: tRef.current(notice.key, notice.params),
      confirmLabel: tRef.current('update.manual.quit')
    })
    if (move) window.api.app.quit()
  }
  // When Ctrl+\ had no spare session and opened the new-session dialog instead, the split goes in this
  // direction once creation succeeds. Cancelling the dialog discards it, so no empty pane is left.
  const pendingSplitRef = useRef<PaneDir | null>(null)
  // Per-root tree snapshots. Toggling the explorer unmounts FileExplorer, and the tree root is about to
  // follow the active tab, so it will change far more often than it does today — a map keyed by root
  // means each project's expansion comes back with it instead of collapsing on every switch.
  const explorerTreesRef = useRef<Map<string, ExplorerTreeState>>(new Map())
  // The clipboard exists precisely to cross project boundaries, so it is not kept inside the per-root
  // map above — it is its own ref so pasting across projects keeps working.
  const explorerClipboardRef = useRef<ExplorerTreeState['clipboard']>(null)
  // The Ctrl+Z undo journal. It is deliberately not inside ExplorerTreeState — that holds a per-root
  // tree snapshot and is rightly cleared on every root change (the [root] effect in FileExplorer),
  // whereas the journal's lifetime differs (it has to survive an explorer toggle, and is cleared
  // separately on a full close — see closeExplorer below).
  const explorerUndoRef = useRef<UndoEntry[]>([])

  // showSession(sessionId)은 사라졌다 — 탭을 화면에 올리는 경로가 종류를 가리지 않는 selectWorkbenchTab
  // 하나로 합쳐졌고, 그것이 유일한 호출자였다. 세션이 없는 상태에서 새로 만드는 경로는 place()가 맡는다.

  useEffect(() => {
    void window.api.accounts.list().then(setAccounts)
    void window.api.accounts.ghosts().then(setGhostAccounts)
    void window.api.system.checkCli().then(setCli)
    void window.api.system.checkCliInstalled().then(setCliInstalled)
    void window.api.system.appVersion().then(setAppVersion)
    void window.api.settings.getAgentBrowserEnabled().then(setAgentBrowserEnabled)
    void window.api.settings.getAgentAppEnabled().then(setAgentAppEnabled)
    // Both session dialogs seed their kind from this, so it has to be loaded before either can open —
    // it cannot wait for the settings modal.
    void window.api.settings.getDefaultSessionKind().then(setDefaultSessionKind)
    // The workspace feature switches decide what the bottom panel and the run views draw
    void featuresAsked.then(setWorkspaceFeatures)
    // Read here with the rest: the modal below is drawn from it, and it must not flash in front of
    // someone who has used the app for months while an answer is in flight.
    void window.api.settings
      .getFirstRunAsked()
      .then(setFirstRunAsked)
      .catch(() => setFirstRunAsked(true)) // could not tell — the quiet answer is the right one
    void window.api.settings
      .getFirstSessionMade()
      .then(setFirstSessionMade)
      .catch(() => setFirstSessionMade(true)) // could not tell — no guide is the quiet answer
    // A damaged settings file was reset at load, with permission prompts on. An error toast, because
    // it does not auto-dismiss: the person has to see that their settings changed.
    void announceSettingsRecovery(window.api.settings.takeRecoveryNotice, (key) => toast.error(tRef.current(key)))
    // The schedule banner's one-shot read. 'session:schedState' is pushed on changes only, so a session
    // whose schedule was registered before this renderer existed — a reload, or main re-arming a
    // session while the window was still coming up — would wear no banner until its next due tick.
    // Null is the ordinary answer (no live schedule) and changes nothing.
    const seedSchedState = (sessionId: string): void => {
      void window.api.scheduler
        .state(sessionId)
        .then((ev) => {
          if (ev && !heardSchedRef.current.has(sessionId))
            setSchedStates((prev) => ({ ...prev, [sessionId]: ev }))
        })
        .catch(() => {})
    }
    // The roll banner's own one-shot read, same reasoning as the schedule seed just above.
    const seedRollState = (sessionId: string): void => {
      void window.api.rolling
        .state(sessionId)
        .then((ev) => {
          if (ev && !heardRollRef.current.has(sessionId))
            setRollStates((prev) => ({ ...prev, [sessionId]: ev }))
        })
        .catch(() => {})
    }
    // Re-adopts sessions that are still running after a renderer reload or a restart as tabs (scrollback is lost, by
    // design), in the layout the window closed with (spec W3): what main says can come back is put back where it was,
    // and nothing is started, opened anew or loaded to get there.
    //
    // First the Host hands its sessions back (sessions.list's note in main): a session it still runs then keeps its
    // saved place, and main's project guard, which the file checks go through, counts that session's folder. Then the
    // saved tabs are checked, and the list is asked last, so it is as fresh as the moment it is applied; whatever
    // reached the window meanwhile (a session, a file the person opened, an agent's preview) is merged in, never
    // replaced (final review C1, I1). StrictMode runs this effect twice in development: only the one still mounted
    // applies (restoreLive).
    //
    // With layout memory off (Settings > General) nothing saved comes back and a record still in storage goes; the
    // switch is asked beside the take back, so it adds no wait, and a failed read is the default, on. Turned off while the
    // restore waited (Settings can open before the Host has handed its sessions back), nothing comes back either.
    let restoreLive = true
    void window.api.sessions
      .list({ afterTakeBack: true })
      .catch((): SessionInfo[] => [])
      .then(() => featuresAsked)
      .then(async (features) => {
        if (!features.layoutMemory) clearLayout()
        const saved = features.layoutMemory ? savedAtStart : null
        // The paired list is asked here too: a remote media tab comes back by it (remote render and outputs design
        // §7.2), and the read at start may not have answered yet. A local file read, nothing remote
        return { saved, checked: await checkSavedTabs(saved), paired: await window.api.remote.list().catch(() => null) }
      })
      .then(({ saved, checked, paired }) =>
        window.api.sessions
          .list()
          // No list: the rest of the layout still comes back, and the sessions arrive as session:created
          .catch((): SessionInfo[] => [])
          .then((all) => ({ saved, checked, paired, all }))
      )
      .then(({ saved: savedThen, checked, paired, all }) => {
        if (!restoreLive) return
        layoutRestoredRef.current = true
        const saved = workspaceFeaturesRef.current?.layoutMemory === false ? null : savedThen
        // A record left in storage while layout memory is off (a hand-edited settings file) opened the panels its way
        // at first paint; they go back to the start, as the tree does
        if (savedAtStart && !saved) {
          applyPanels(presetPanels('default'))
          setKubeHeld(false)
        }
        // The link store hears the list before any restored tab of a Runtime is drawn: one this computer disconnected from
        // (remote status design §7.8) is asked nothing
        if (paired) noteServerList(paired)
        // An agent's session that ended closed its tab (core/sessions/agentTab.ts): a reload does not bring it back. One the
        // app lost sight of is left out too: if the Host still runs it, its hand-back places a tab again (session:created)
        const list = all.filter((s) => !closesWhenEnded(s, { afterLostSight: true }))
        // A row that arrived after the list was taken (session:created) stays
        const listed = new Set(list.map((s) => s.id))
        const arrived = sessionsRef.current.filter((s) => !listed.has(s.id))
        setSessions([...list, ...arrived])
        for (const s of list) if (s.status === 'running') { seedSchedState(s.id); seedRollState(s.id) }
        const keep = keepSavedTab(saved, checked, new Set([...listed, ...arrived.map((s) => s.id)]), new Set((paired ?? pairedRuntimesRef.current).map((r) => r.runtimeId)))
        const restored = restoreTree(saved?.tree ?? null, saved?.active ?? -1, keep)
        let root: PaneNode | null = restored?.root ?? null
        let paneId: string | null = restored?.activePaneId ?? null
        if (root && saved) {
          // Each kept tab's row, from what the layout saved beside its id; a row the window already has (a file the person
          // opened while the restore waited) is not added twice
          const kept = leaves(root).flatMap((l) => l.tabIds)
          const held: string[] = []
          const restoredServer: ServerFileTab[] = []
          for (const id of kept) {
            const kind = parseTab(id)?.kind
            const file = kind === 'file' ? saved.tabs.files[id] : undefined
            if (file && !fileTabsRef.current.some((t) => t.id === id)) loadFileTab(id, file.path, file.projectRoot)
            // A server file comes back waiting for its Runtime (remote workspace screens design §2.5)
            const server = kind === 'rfile' ? saved.tabs.remoteFiles?.[id] : undefined
            const serverTab = server ? restoredServerTab(id, server) : null
            if (serverTab) restoredServer.push(serverTab)
            if (kind === 'browser' || kind === 'kube' || kind === 'plugin') held.push(id)
          }
          const records = kept.flatMap((id) => (saved.tabs.records[id] ? [{ id, ...saved.tabs.records[id] }] : []))
          // A remote preview tab comes back held, with no forward (remote preview design §7.8)
          const browsers = kept.flatMap((id) => (saved.tabs.browsers[id] ? [restoredBrowserTab(id, saved.tabs.browsers[id])] : []))
          if (records.length > 0) setRecordTabs((prev) => [...prev, ...records.filter((r) => !prev.some((x) => x.id === r.id))])
          if (browsers.length > 0) setBrowserTabs((prev) => [...prev, ...browsers.filter((b) => !prev.some((x) => x.id === b.id))])
          const plugins = kept.flatMap((id) => {
            const ids = parsePluginTab(id.slice('plugin:'.length))
            const info = saved.tabs.plugins[id]
            return ids && info ? [{ id, ...ids, ...info }] : []
          })
          if (plugins.length > 0) setPluginTabs((prev) => [...prev, ...plugins.filter((p) => !prev.some((x) => x.id === p.id))])
          // The ACP agent session tabs the Host still lists (S5 fix round 1), each from its saved record
          const acp = restoredAcpTabs(saved, kept)
          if (acp.length > 0) setAcpTabs((prev) => [...prev, ...acp.filter((a) => !prev.some((x) => x.id === a.id))])
          for (const a of acp) acpTabbedRef.current.add(a.id)
          // The agent terminal session tabs the Host still lists (S5b Task 9), ended ones too: each from its saved record,
          // live until main's list and the Host's row say otherwise (syncAgentTerminals, once the restore is done)
          const agents = restoredAgentTerminalTabs(saved, kept)
          if (agents.length > 0) updateAgentTabs((prev) => [...prev, ...agents.filter((a) => !prev.some((x) => x.sessionId === a.sessionId))])
          // Their schedule banners: main pushes a schedule's state on changes only, so a reload would leave them bare. And an
          // agent terminal's limit banner (release step 9), which a Host restart re-arms without telling this app
          for (const a of acp) seedSchedState(a.id)
          for (const a of agents) {
            seedSchedState(a.sessionId)
            seedRollState(a.sessionId)
          }
          if (held.length > 0) setHeldTabs(new Set(held))
          // Each waits for its Runtime and is read once; an offline answer keeps it waiting (serverFlow.restore)
          if (restoredServer.length > 0) serverFlow.restore(restoredServer)
        }
        const named = new Set(root ? leaves(root).flatMap((l) => l.tabIds) : [])
        const unnamed = list.filter((s) => !named.has(sessionTab(s.id)))
        if (root) {
          // A session the layout did not name (started while the window was closed) joins the first group, behind the
          // tab that group had on top
          const first = firstLeaf(root)
          for (const s of unnamed) root = addTab(root, first.id, sessionTab(s.id))
          root = activateTab(root, first.activeTabId)?.root ?? root
        } else if (unnamed.length > 0) {
          // Nothing saved came back: every session goes into one group, as it always did, and a running session (or the
          // first one, if none) becomes the active tab
          const g = createGroup(sessionTab(unnamed[0].id))
          root = g
          for (const s of unnamed.slice(1)) root = addTab(root, g.id, sessionTab(s.id))
          const wanted = (unnamed.find((s) => s.status === 'running') ?? unnamed[0]).id
          const act = activateTab(root, sessionTab(wanted))
          if (!act) return
          root = act.root
          paneId = act.paneId
        }
        // Nothing to restore: the window keeps whatever it already shows
        if (!root || !paneId) return
        // This tree is built from scratch, so what the window drew while the restore waited goes back in behind the first
        // group's tab, a mirror tab beside its session (mergeTabs), and so do the mirror tabs a workspace.list that
        // answered first has already placed (fix round 1: they were wiped). setLayout moves the ref at once, so a list that answers after this, before the
        // render, builds on this tree.
        const withMirrors = placeAppTabs(mergeTabs(root, layoutRef.current), openSessionIds(mirrorsRef.current), paneId)
        setLayout(withMirrors)
        setActivePaneId(paneId)
      })
      // Then the agent terminal sessions main holds (taken back before this window listened) and what the Host says of
      // the restored tabs' sessions, whatever the restore brought back
      .then(() => {
        if (restoreLive) void syncAgentTerminalsRef.current()
      })
    const offAccounts = window.api.on('accounts:changed', (p) => setAccounts(p.accounts))
    const offGhosts = window.api.on('accounts:ghostsChanged', (p) => setGhostAccounts(p.accounts))
    // Clicking a desktop notification raises the window in main and lands here to activate that
    // session's tab, through the same path a click on the tab bar takes. A session with no tab (one
    // that was closed while the notification sat in the tray) finds no group and is a silent no-op —
    // the window is raised either way, which is the useful half.
    const offNotifyActivate = window.api.on('notify:activate', ({ sessionId, open }) => {
      // PE-D part 2a: a revoked plugin's notice opens Settings on the plugins tab
      if (open === 'plugins') {
        setSettingsTab('plugins')
        setShowSettings(true)
        return
      }
      goToSession(sessionId)
    })
    /** Brings a session's tab forward, for a notification and for a line of what needs the person. */
    function goToSession(sessionId: string): void {
      // An ACP agent session with no tab (closed, never opened, started from a shell) gets one: its card is waiting
      // there (S5 fix round 1)
      const acp = acpTabToOpen(sessionId, new Set(acpTabsRef.current.map((a) => a.id)), acpKnownRef.current)
      if (acp) return openAcpSessionRef.current(acp)
      // An agent terminal session with no tab (S5b Task 9): main holds it, so it gets one, in front
      if (isAgentTerminalId(sessionId) && !agentTabsRef.current.some((a) => a.sessionId === sessionId)) return void openHeldAgentTerminalRef.current(sessionId, false)
      // A remote Job worker with no tab (R3 gap 1: the Jobs poll said it waits): opened from its Runtime's list
      const remote = parseRemoteSessionKey(sessionId)
      if (remote && pairedRuntimesRef.current.some((r) => r.runtimeId === remote.runtimeId) && !(layoutRef.current && groupOfTab(layoutRef.current, sessionTab(sessionId))))
        return void openRemoteWorkerRef.current(remote.runtimeId, remote.sessionId)
      selectWorkbenchTabRef.current?.(sessionTab(sessionId))
    }
    goToSessionRef.current = goToSession
    // The looks the exit handler below has pending, cleared with the listeners
    const endedTimers = new Set<ReturnType<typeof setTimeout>>()
    const offExit = window.api.on('session:exit', ({ sessionId, exitCode }) => {
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, status: 'exited', exitCode } : s))
      )
      closeAgentTabRef.current(sessionId) // the owner is gone; the tab has nothing to report to
      // An agent's session closes its tab once it ended (core/sessions/agentTab.ts), through the close a person's ✕
      // takes. Looked at again a moment later: a roll hands the tab to the new session, and a Host the app lost sight
      // of hands the session back, and either way it is no longer an ended agent's session by then. A lost-sight exit
      // waits longer for that hand-back before it counts as an end (review M5).
      const timer = setTimeout(() => {
        endedTimers.delete(timer)
        if (!closesWhenEnded(sessionsRef.current.find((s) => s.id === sessionId), { afterLostSight: true })) return
        const tab = sessionTab(sessionId)
        // The tab a person is looking at: the one beside it becomes active, and must not take the keys they go on
        // typing (review M4)
        if (activePaneIdRef.current !== null && layoutRef.current !== null && leafOf(layoutRef.current, activePaneIdRef.current)?.activeTabId === tab)
          holdActivationFocus()
        closeWorkbenchTabRef.current(tab)
      }, exitCode === PTY_LOST_SIGHT_EXIT_CODE ? AGENT_TAB_LOST_SIGHT_CLOSE_MS : AGENT_TAB_CLOSE_DELAY_MS)
      endedTimers.add(timer)
    })
    // Receives sessions main created on its own (orchestration workers) as tabs. The user path builds a
    // tab from the return value of sessions.spawn, but the coordinator path creates the session inside
    // main so that return value never reaches here — this event is the only channel.
    // Placement uses the same place() as spawn but with background=true: placeTab drops it in as a
    // new tab of the active group (intoGroupBackground in core/panes/place.ts) without making it the
    // active tab.
    const offCreated = window.api.on('session:created', (info) => {
      // A session we already know about and still believe is running does nothing — right after a
      // reload, the sessions.list() re-adoption above can overlap with this event. **This is not the
      // guard that prevents a duplicate tab**: intoGroupBackground in place.ts filters on its first
      // line with groupOfTab and makes the second placement a no-op. What this guard buys is not
      // triggering the setSessions and setLayout re-render that comes along with that no-op.
      //
      // **A session we know about and marked exited is a different case, and it has to fall through.**
      // When the channel to the Host drops, every pty handle in main ends and session:exit marks the
      // row exited here (the tab stays, drawn as ended) — but the Host is still running the process,
      // so the reconnect takes the session back under the same id and re-emits this event. Returning
      // early there would leave a live agent drawn as ended, with an 'exited' row, until the next reload.
      const known = sessionsRef.current.find((s) => s.id === info.id)
      if (known && known.status !== 'exited') return
      setSessions((prev) =>
        prev.some((s) => s.id === info.id) ? prev.map((s) => (s.id === info.id ? info : s)) : [...prev, info]
      )
      // background=true: the tab appears but takes neither the active tab nor focus. If a worker
      // appeared while the user was typing into their own session, the keys after that would go into
      // the worker's PTY (a permission prompt in the worker's TUI would consume them as its answer).
      // So orchestration terminals open as inactive background tabs.
      place(layoutRef.current, info.id, null, null, true)
      // A session main made on its own can already carry a schedule — the reattach sweep re-arms one
      // from the stored config as it hands the session back.
      seedSchedState(info.id)
      seedRollState(info.id)
    })
    // The campaign verdict comes after the policy lookup — it can arrive later or earlier than the mount, so both paths are taken
    const offCampaign = window.api.update.onCampaign((c) => {
      campaignRef.current = c
      setCampaign(c)
    })
    // In dev the updater block is not wired, so this channel has no handler — the rejection is swallowed (there is no campaign either).
    void window.api.update
      .campaignState()
      .then((c) => {
        if (!c) return
        campaignRef.current = c
        setCampaign(c)
      })
      .catch(() => {})
    // Running from the manual install's copy in the update cache: said once per run, with the move to /Applications.
    if (!copyOfferedRef.current) {
      copyOfferedRef.current = true
      void offerCopyInstall({
        copyLocation: () => window.api.update.copyLocation(),
        installCopy: () => window.api.update.installCopy(),
        confirm: () =>
          confirmModal({
            title: tRef.current('update.copy.move'),
            body: tRef.current('update.copy.confirmBody'),
            confirmLabel: tRef.current('update.copy.confirm')
          }),
        quit: () => window.api.app.quit(),
        t: (key, params) => tRef.current(key, params),
        info: (message, options) => toast.info(message, options),
        error: (message) => void toast.error(message),
        dismiss
      })
    }
    const offUpdate = window.api.update.onStatus((s) => {
      setUpdate({ ...s, checkedAt: isCheckResult(s.state) ? Date.now() : null })
      // There are two notification points:
      //  - available: only when this app is a campaign target, "a new version is out + [Download]".
      //    With no campaign, the title bar indicator saying so is enough
      //  - downloaded: the install prompt appears regardless of campaigns
      const campaign = campaignRef.current
      if (s.state === 'available' && campaign?.mode === 'notify') {
        if (!shouldNotifyDownloaded(s.version, notifiedUpdateRef.current)) return
        notifiedUpdateRef.current = s.version ?? null
        toast.info(tRef.current('update.toast.available', { version: s.version ?? '' }), {
          action: {
            label: tRef.current('update.toast.download'),
            onClick: () => void window.api.update.download()
          },
          onDismiss: () => void window.api.update.dismissCampaign(campaign.id)
        })
        return
      }
      const ready = readyToast(s)
      if (!ready) return
      // In block mode the gate already shows the same install button — a toast would only hide behind the gate.
      if (campaign?.mode === 'block') return
      if (readyToastRef.current !== null) dismiss(readyToastRef.current)
      readyToastRef.current = toast.info(tRef.current(ready.message.key, ready.message.params), {
        action: {
          label: tRef.current(ready.action),
          onClick: () => void installUpdate()
        }
      })
    })
    return () => {
      restoreLive = false
      offAccounts()
      offGhosts()
      offNotifyActivate()
      offExit()
      for (const timer of endedTimers) clearTimeout(timer)
      offCreated()
      offUpdate()
      offCampaign()
    }
  }, [])

  // Redraws once the minimum display window ends — before that, 'Checking…' stays even if a response has arrived.
  useEffect(() => {
    if (checkClickedAt === null) return
    const id = window.setTimeout(() => setCheckClickedAt(null), MIN_CHECKING_MS)
    return () => window.clearTimeout(id)
  }, [checkClickedAt])

  useEffect(() => {
    // Loads the user's overridden shortcuts. It still works on the default bindings if this fails.
    void window.api.keys
      .get()
      .then(setKeyOverrides)
      .catch(() => {})
    void window.api.win.isMaximized().then(setIsMax)
    const off = window.api.win.onMaximizeChange(setIsMax)
    return () => off()
  }, [])

  // Blocks external (OS) drag and drop — when a file is dropped on the window, Chromium navigates to
  // that file and the app screen is gone (only a restart brings it back). Why it is registered in the
  // capture phase: React 19 attaches listeners to the #root container, and
  // SyntheticEvent.stopPropagation() also calls nativeEvent.stopPropagation(), cutting native
  // propagation at #root (so it never reaches body, document, or window). The explorer tree's
  // dropHandlers call stopPropagation unconditionally on the first line of onDragOver
  // (FileExplorer.tsx) — meaning it is not that the app's own DnD handlers "dodge" this guard, but
  // that a bubble-phase guard could never fire above them at all. Capture runs before #root, so no
  // React handler can hide this guard.
  // Why the no-drop cursor and internal drops still work: preventDefault on dragover in the capture
  // phase only makes that dragover cancellable; the tree's onDragOver, running afterwards, overwrites
  // dropEffect with the final value ('none' for an invalid or external drag, 'copy'/'move' for a valid
  // internal one), and that is what decides the actual drag operation. With dropEffect='none' the
  // no-drop cursor appears and the drop is suppressed; with 'copy'/'move' the tree's onDrop fires
  // normally — both independent of the capture-phase preventDefault.
  // Drag and drop between the OS and the app is a non-goal.
  useEffect(() => {
    const block = (e: DragEvent): void => e.preventDefault()
    window.addEventListener('dragover', block, true)
    window.addEventListener('drop', block, true)
    return () => {
      window.removeEventListener('dragover', block, true)
      window.removeEventListener('drop', block, true)
    }
  }, [])

  useEffect(() => {
    if (!showSettings) return
    // What the person changes from here on keeps their value when a read below lands after it (audit UI-7).
    settingsTouched.current.clear()
    void window.api.worktrees.getRoot().then(setWtRoot)
    // Work unit tracking. Nothing outside this modal reads it, so there is no mount-time fetch to keep
    // honest — this is the only read.
    void window.api.settings.getWorkUnitTrackingEnabled().then((v) => settingsTouched.current.unless('workUnits', () => setWorkUnitTrackingEnabled(v)))
    // 권한 모드도 같은 갈래다 — 이 모달 밖에서 읽는 곳이 없으므로 마운트 시점 읽기는 두지 않는다.
    void window.api.settings
      .getAgentPermissionMode()
      .then((m) => settingsTouched.current.unless('agentYolo', () => setAgentYolo(m === 'yolo')))
    void window.api.settings.getAgentBrowserEnabled().then((v) => settingsTouched.current.unless('agentBrowser', () => setAgentBrowserEnabled(v)))
    void window.api.settings.getAgentAppEnabled().then((v) => settingsTouched.current.unless('agentApp', () => setAgentAppEnabled(v)))
    // Re-syncs the new-session default too — the mount-time read above is what it keeps honest.
    void window.api.settings.getDefaultSessionKind().then((v) => settingsTouched.current.unless('defaultKind', () => setDefaultSessionKind(v)))
    // Re-read on open beside the effect below, which is what keeps it current the rest of the time:
    // the Info row wants the freshest answer at the moment it is drawn, and this costs nothing.
    void window.api.host.status().then(setHostStatus)
    // What it is holding is a round trip to the Host, so it is asked beside the status rather than
    // through it: the status answers from inside this app and must not be made to wait on a process
    // that can be slow or gone. Cleared first, because a re-open must not show the previous
    // opening's counts while this answer is in flight. A rejection is impossible on the main side,
    // and if one ever arrived it means the same thing as no answer.
    //
    // **The only fetch here with a cancel token, because it is the only slow one.** This round trip
    // waits up to five seconds for the Host; close and reopen the modal inside that window and the
    // first opening's reply lands into the second's row, putting counts from before on screen with
    // nothing to say they are stale. The same guard, and the same reason, as the terminal list
    // effect's `cancelled`.
    setHostHolding(null)
    let cancelled = false
    void window.api.host
      .holdings()
      .then((h) => {
        if (!cancelled) setHostHolding(h)
      })
      .catch(() => {
        if (!cancelled) setHostHolding(null)
      })
    return () => {
      cancelled = true
    }
  }, [showSettings])
  // Settings keeps the keyboard while it is open (test matrix T17, a plugin installed by keys alone): the focus goes to
  // the section shown, Tab goes round inside it, Escape closes it, and closing gives the focus back (lib/dialogFocus.ts)
  const settingsRef = useRef<HTMLDivElement | null>(null)
  useDialogFocus(settingsRef, showSettings, {
    // Opened from the rail's More plugins menu, on the Left rail tab's first checkbox (the person, 2026-12-08). Decided
    // here: this effect runs after the tab's own, so a focus the tab gave itself was moved to the section list
    first: (dialog) =>
      (railFocus ? dialog.querySelector<HTMLElement>('.plugin-rail-list input') : null) ?? dialog.querySelector<HTMLElement>('.settings-nav-item.active'),
    onClose: () => setShowSettings(false)
  })

  // The global shortcuts: one capture listener on the window, so a key works wherever focus is and is caught before
  // xterm sees it (preventDefault plus stopPropagation keep the residual sequence out of the terminal). It decides
  // only whether the key is the app's: not while a modal is open, not when the focused terminal or text field keeps
  // it (keyRouting.ts), and not when the action cannot run, unless that action keeps its key anyway
  // (ActionSpec.swallowsWhenBlocked). What an action does is its handler in the action registry (ADR-007).
  // Matching is on e.code, so it is unaffected by IME state or Shift, and a key rebound in settings arrives here too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const action = findActionForEvent(bindingsRef.current, e, ACTIONS)
      if (!action) return
      if (modalOpenRef.current || isConfirmOpen()) return
      const spec = ACTIONS.find((a) => a.id === action)
      if (!spec) return
      // pass: focus keeps the key, or the action has nothing to do and lets the key go on (Ctrl+Shift+arrow with no
      // pane that way reaches the terminal). swallow: blocked, but the action keeps its key. See keyRouting.ts.
      const decision = keyDecision(spec, keyFocusOf(document.activeElement), actionRegistry.state(action).ok)
      if (decision === 'pass') return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return // holding the key would flap a sidebar or close tabs in a chain
      if (decision === 'run') actionRegistry.run(action)
    }
    window.addEventListener('keydown', onKey, true) // capture
    return () => window.removeEventListener('keydown', onKey, true)
  }, [actionRegistry])

  // One delegate per action under the 'core' owner, registered once. Each reads this render's handler from
  // actionImplRef, so it acts on the latest state without registering again.
  useEffect(() => {
    const disposers = ACTIONS.map((a) =>
      actionRegistry.register('core', a.id, {
        blockedBy: () => (actionImplRef.current ? (actionImplRef.current[a.id].blockedBy?.() ?? null) : 'action.blocked.noHandler'),
        run: () => actionImplRef.current?.[a.id].run()
      })
    )
    return () => disposers.forEach((dispose) => dispose())
  }, [actionRegistry])

  // A key pressed in a page shown in a <webview> never reaches this document: a plugin panel's or a browser tab's page is
  // another renderer (test matrix T17, finding A1 and its browser follow-up). Main sees its real key presses first and
  // keeps from the page the keys this says are the app's right now, the ones the listener above would run or keep with the
  // focus in a text field; told again after each render, when they differ, so a key the app would pass on stays the
  // page's. A press of one comes back here and runs as from a field.
  // After the delegates above are registered, so the first list knows what can run. A confirm dialog renders nothing
  // here, so it is asked at the press only: kept in the list it could outlast the dialog.
  const pageKeysSent = useRef('')
  useEffect(() => {
    const chords = modalOpenRef.current ? [] : pageChords(bindingsRef.current, ACTIONS, (id) => actionRegistry.state(id).ok)
    const text = JSON.stringify(chords)
    if (text === pageKeysSent.current) return
    pageKeysSent.current = text
    window.api.keys.forPages(chords)
  })
  useEffect(
    () =>
      window.api.on('keys:fromPage', (chord) => {
        if (modalOpenRef.current || isConfirmOpen()) return
        const spec = pageKeyAction(bindingsRef.current, chord, ACTIONS)
        if (spec && keyDecision(spec, PAGE_FOCUS, actionRegistry.state(spec.id).ok) === 'run') actionRegistry.run(spec.id)
      }),
    [actionRegistry]
  )

  // The Host's plugin list, kept current (Phase 2 remaining): the themes, sidebar views and status items plugins offer
  const pluginRows = usePluginRows()
  // PE-D part 2a: plugin notices (an update, a revocation) not seen yet put a dot on the Settings button; the plugins tab
  // open in Settings marks what it lists as seen (another tab marks nothing)
  const [seenNotices, setSeenNotices] = useState<ReadonlySet<string>>(() => readSeenNotices())
  const unseen = useMemo(() => unseenNotices(pluginRows ?? [], seenNotices), [pluginRows, seenNotices])
  useEffect(() => {
    const mark = noticesToMark(showSettings, settingsTab, unseen)
    if (mark.length === 0) return
    // From memory: storage that refuses must not leave them unseen, which would run this again without end
    setSeenNotices((s) => noticesSeenAfter(s, mark))
  }, [showSettings, settingsTab, unseen])
  const { setPluginThemes } = useTheme()
  useEffect(() => {
    setPluginThemes(pluginRows === null ? null : pluginThemesOf(pluginRows))
  }, [pluginRows, setPluginThemes])

  // Plugin agent tools design §3: an agent's change waiting for the person in a plugin's panel. One action toast a call
  // (Open shows the plugin's panel) and a dot on the plugin's sidebar entry, both until the call ends.
  const [waitingCalls, setWaitingCalls] = useState<ReadonlyMap<string, string>>(() => new Map())
  const waitingPlugins = useMemo(() => new Set(waitingCalls.values()), [waitingCalls])
  const pluginRowsRef = useRef(pluginRows)
  pluginRowsRef.current = pluginRows
  /** Opens the panel a waiting call names (the plugin's first when it names none, or one no longer offered). */
  const openAttention = (m: { plugin: string; displayName: string; panel: string | null; project: string | null }): void => {
    const panels = (pluginRowsRef.current ?? []).find((p) => p.id === m.plugin)?.contributes?.panels ?? []
    const panel = panels.find((x) => x.id === m.panel) ?? panels[0]
    if (panel === undefined) return
    // A new tab opens in the call's project, whose connections and requests the panel shows; an open one keeps its own,
    // and takes the call's when it had none (one opened while a remote project was in view)
    openPluginPanelRef.current({ key: contributionKey(m.plugin, panel.id), pluginId: m.plugin, panelId: panel.id, title: panel.title, panelTitle: panel.title, pluginName: m.displayName, projectRoot: m.project ?? undefined })
  }
  useEffect(() => {
    const toasts = new Map<string, number>()
    // When the Host last said each call waits. It says so again every 15 seconds, so a call it stopped saying (a Host that
    // went away mid-call, whose end never comes) is let go (final review I3)
    const heard = new Map<string, number>()
    const forget = (callId: string): void => {
      const id = toasts.get(callId)
      if (id !== undefined) dismiss(id)
      toasts.delete(callId)
      heard.delete(callId)
      setWaitingCalls((w) => {
        const next = new Map(w)
        next.delete(callId)
        return next
      })
    }
    const off = window.api.on('plugins:attention', (m) => {
      if (m.t !== 'plugin-attention') return forget(m.callId)
      heard.set(m.callId, Date.now())
      if (toasts.has(m.callId)) return
      const id = toast.info(tRef.current('plugins.attention.waiting', { plugin: m.displayName }), {
        action: { label: tRef.current('plugins.attention.open'), onClick: () => openAttention(m) }
      })
      toasts.set(m.callId, id)
      setWaitingCalls((w) => new Map(w).set(m.callId, m.plugin))
    })
    const sweep = setInterval(() => {
      const now = Date.now()
      for (const [callId, at] of heard) if (now - at > ATTENTION_STALE_MS) forget(callId)
    }, 5000)
    return () => {
      off()
      clearInterval(sweep)
    }
    // openAttention reads its rows and the panel opener through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Puts the plugin commands the Host listed in the registry, under their plugin as owner and their contribution key as
   *  id (ADR-007, ADR-008), in place of the last list's: a plugin turned off or removed loses its commands. Registered
   *  before the state that draws their rows, so a row never reads the registry ahead of its handler (screen check: an
   *  effect registered them after that render, and every plugin row stayed blocked). */
  const applyPluginCommands = (cmds: PanelCommand[]): void => {
    for (const dispose of pluginDisposersRef.current) dispose()
    pluginDisposersRef.current = cmds.map((c) =>
      actionRegistry.register(c.pluginId, c.key, { run: () => openPluginPanelRef.current(c) })
    )
    setPluginCommands(cmds)
  }

  // The commands plugins contribute, read each time the palette opens (Phase 2 step 3): the Host's plugin list has no
  // change event, and the palette is where they are offered. An answer that arrives after the palette closed or opened
  // again is dropped. A list that cannot be read (the Host stopped, or did not answer) takes the commands down with it:
  // none of them could open its panel then (final review M3; spec E1, a Host that ends leaves no command behind).
  useEffect(() => {
    if (paletteOpen === null) return
    let current = true
    void window.api.plugins
      .list()
      .then((r) => {
        if (current) applyPluginCommands(r.ok ? panelCommands(pluginRowsOf(r.body)) : [])
      })
      .catch(() => {
        if (current) applyPluginCommands([])
      })
    return () => {
      current = false
    }
    // applyPluginCommands reads only refs, the registry and a state setter, all stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteOpen])

  useEffect(() => {
    // Rolling: swap the session in place in the same tab, plus the progress banner state
    const offRolled = window.api.on('session:rolled', ({ oldSessionId, info }) => {
      // The old session's tab already closed: an agent's session whose exit came first, as a Host chat roll's does — it
      // reports itself once the new process has started (review I1). The new session gets a tab of its own, placed in
      // the background as session:created places one.
      if (!sessionsRef.current.some((s) => s.id === oldSessionId)) {
        if (!sessionsRef.current.some((s) => s.id === info.id)) {
          setSessions((prev) => [...prev, info])
          place(layoutRef.current, info.id, null, null, true)
        }
        return
      }
      sessionBus.discard(oldSessionId)
      setSessions((prev) => prev.map((s) => (s.id === oldSessionId ? info : s)))
      // Swaps only the id while keeping the tab's position, order, and active state — the same function as a restart
      setLayout((cur) =>
        cur ? replaceTabId(cur, sessionTab(oldSessionId), sessionTab(info.id)) : cur
      )
      setRollStates((prev) => {
        const { [oldSessionId]: _dropped, ...rest } = prev
        return rest
      })
      // The new session after a roll is judged afresh from its own OSC — the old id's busy state is discarded
      setBusy((prev) => {
        const { [oldSessionId]: _dropped, ...rest } = prev
        return rest
      })
    })
    const offBusy = window.api.on('session:busy', ({ sessionId, busy: b }) =>
      setBusy((prev) => (prev[sessionId] === b ? prev : { ...prev, [sessionId]: b }))
    )
    const offRollState = window.api.on('session:rollState', (ev) => {
      // A failed auto-resume is announced with a toast. Why not a banner: a banner only disappears once
      // 'none' arrives, and nothing publishes that after stalled, so it would stay forever. And a
      // rolling session with Slack turned off has no record in SlackNotifier (see register in
      // slack.ts), so this is the only path that reaches a person — hook injection was widened to those
      // sessions but the notification was missing.
      // The error kind does not auto-dismiss — missing it leaves a session sitting stopped.
      if (ev.state === 'stalled') {
        // This listener registers once (deps []), so reading sessions directly would capture the empty
        // array from mount time and always stamp a UUID into the title — the latest value comes from a ref.
        // An Antigravity terminal's limit resume (release step 9) is told by its tab's name
        const agentTab = agentTabsRef.current.find((a) => a.sessionId === ev.sessionId)
        const title = sessionsRef.current.find((s) => s.id === ev.sessionId)?.title ?? (agentTab ? agentTabTitle(agentTab) : ev.sessionId)
        toast.error(t('session.toast.stalled', { title }))
        return // a momentary event, so it is not kept as banner state
      }
      // Marked heard *below* the return above: 'stalled' is momentary and touches no banner state, so
      // recording it would only make a legitimate seed for this session be dropped as stale.
      heardRollRef.current.add(ev.sessionId)
      setRollStates((prev) => {
        if (ev.state === 'none') {
          const { [ev.sessionId]: _dropped, ...rest } = prev
          return rest
        }
        return { ...prev, [ev.sessionId]: ev }
      })
    })
    const offSchedState = window.api.on('session:schedState', (ev) => {
      heardSchedRef.current.add(ev.sessionId)
      // A scheduled round that typed into an Antigravity or OpenCode tab and held its Enter back: said on that tab only (the
      // schedule banner and the Claude and Codex panes do not read it)
      const held = ev.typedHeld === true && isAgentTerminalId(ev.sessionId) ? agentTabsRef.current.find((a) => a.sessionId === ev.sessionId) : undefined
      // It names the tab as the tab bar does: with two agent tabs the person tells which input holds the text
      if (held) toast.info(tRef.current('context.preview.agentTypedHeld', { name: agentTabTitle(held) }))
      setSchedStates((prev) => {
        if (ev.state === 'off') {
          const { [ev.sessionId]: _dropped, ...rest } = prev
          return rest
        }
        return { ...prev, [ev.sessionId]: ev }
      })
    })
    return () => {
      offRolled()
      offBusy()
      offRollState()
      offSchedState()
    }
  }, [])

  // When a shell dies on its own (the user typed exit) its tab is removed — a dead shell tab is noise.
  // If it was the active tab, we go back to Run (the panel itself stays).
  // Receives terminals main took back from the Host as tabs, the way session:created is received
  // above. The user path builds its tab from what terminal.open returned, so only the reattach sweep
  // sends this; without it a panel that was already open showed nothing until the project was
  // reopened. The tab is added but not activated, on the same reasoning session:created uses for
  // background=true: nobody asked for it just now, so it must not take the keys someone is typing.
  // The root is read through the ref because this is registered once at mount (bottomRootRef, not
  // currentProjectRef — with no project those two differ, and the panel shows the home root).
  useEffect(() => {
    const off = window.api.on('terminal:exit', ({ id }) => {
      setTerminals((prev) => prev.filter((x) => x.id !== id))
      setBottomTab((cur) => (cur === id ? 'run' : cur))
    })
    const offCreated = window.api.on('terminal:created', (info) => {
      setTerminals((prev) => terminalsWithCreated(prev, info, bottomRootRef.current))
    })
    return () => {
      off()
      offCreated()
    }
  }, [])
  // S5b Task 9: main took the pty of one of the Host's agent terminal sessions (a start, a resume, a reconnect's sweep).
  // An open tab's terminal is mounted again on it, and the Host's replay that follows draws its screen; a session with no
  // tab (started from the CLI, or before this window listened) gets one in the background, as a session the Host hands
  // back does. Each state main pushes is kept by id, a tab open for it or not, and an open tab takes it.
  useEffect(() => {
    const offCreated = window.api.on('agentTerminal:created', (info) => {
      const open = agentTabsRef.current.find((a) => a.sessionId === info.id)
      if (open) {
        // It lives, whatever the restore's sync guessed
        mapAgentTabs((a) => withAgentHeld(a, info.id))
        void readAgentBody(info.id, true)
        // Its session may have been resumed from elsewhere, with other facts than its tab was drawn from
        void readAgentTabRow(info.id, open.route)
      } else void openHeldAgentTerminalRef.current(info.id, true)
    })
    const offState = window.api.on('agentTerminal:state', (s) => {
      // A push from an older Host carries no name a person gave the session (release step 7): the one an earlier push
      // carried stays
      const held = agentStatesRef.current.get(s.id)
      agentStatesRef.current.set(s.id, {
        ...s,
        ...(s.customTitle === undefined && held?.customTitle !== undefined ? { customTitle: held.customTitle } : {})
      })
      applyAgentState(s)
      // A send waiting for this session goes by what it now is: its end drops it, a free agent takes it
      if (!s.alive) agentSendHold.drop(s.id)
      else agentSendHold.state(s.id, agentTerminalSendNow(s) === 'free')
    })
    return () => {
      offCreated()
      offState()
    }
  }, [])

  /** Places a new session. Which group it goes into is decided by placeTab, a pure function in core
   *  (covering four cases: a restart swap, a reserved split, an already-open session, and the active
   *  group), and all this does is move that result into state.
   *  A null paneId leaves the active pane alone — a restart merely inherits the tab's position.
   *  StrictMode can invoke an updater twice, so nothing is computed inside the setLayout callback. */
  const place = (cur: PaneNode | null, sessionId: string, splitDir?: PaneDir | null,
    replaces?: string | null, background?: boolean): void => {
    const res = placeTab(cur, sessionTab(sessionId), {
      activePaneId: activePaneIdRef.current,
      splitDir,
      // 트리에 담기는 값이 탭 id이므로 교체 대상도 같은 형식으로 감싼다 — 날 세션 id를 넘기면
      // 트리에서 찾지 못해 조용히 일반 배치로 떨어지고, 탭이 자기 자리를 잃는다
      replaces: replaces ? sessionTab(replaces) : replaces,
      background
    })
    setLayout(res.root)
    if (res.paneId) setActivePaneId(res.paneId)
    // Only reported when a split was requested but hit the cap and landed in the active group — the
    // case where the target group's only tab makes splitting a no-op is not a failure, so it stays quiet
    if (res.splitFellBack && cur && countLeaves(cur) >= MAX_PANES)
      toast.info(t('session.pane.maxReached'))
  }

  const spawn = async (opts: {
    accountIds: string[]
    cwd: string
    saveDefault: boolean
    kind?: SessionKind
    resumeSessionId?: string
    resumeTranscriptPath?: string
    resumeThreadId?: string // chat only: resume this protocol thread instead of starting one
    takeOverBackground?: boolean // stop the Claude background session holding the conversation first
    roll?: boolean
    rollPrompt?: string
    slackNotify?: boolean
    bypassPermissions?: boolean
    /** The agent profile picked in the New Session dialog: sent instead of bypassPermissions (permissionFields). */
    agentProfileId?: string
    /** chat takeover P8: the New Session dialog's pick for a chat session, forwarded to sessions.spawn
     *  unchanged. Absent for a terminal session, which has no such policy at all. */
    unattendedPermission?: UnattendedPermission
    useWorktree?: boolean
    worktreeName?: string
    worktreeBaseRef?: string
    /** The new-session dialog's id for this creation — its progress and Cancel go by it */
    worktreeOpId?: string
    repoRoot?: string | null
    schedule?: ScheduleConfig
    /** The old session id, for when an existing tab's session id has to be swapped, as on a restart */
    replacesSessionId?: string
    /** History's 세션 이어하기 on another kind's account (release step 7, Task 6): a new session briefed by that row's
     *  continue memo, which main builds (Task 5) */
    continueFrom?: { entryId: string }
  }): Promise<void> => {
    // Once creation succeeds, the worktree is not rolled back even if a later step fails (the registry
    // is persistent by design) — kept outside the try so the catch can tell the user it is still there
    let createdWorktreeName: string | null = null
    try {
      let cwd = opts.cwd
      // Splitting off into a worktree: on a creation failure the session is not started
      if (opts.useWorktree && opts.repoRoot) {
        const created = await window.api.worktrees.create({
          repoPath: opts.repoRoot,
          name: opts.worktreeName,
          baseRef: opts.worktreeBaseRef,
          ...(opts.worktreeOpId ? { opId: opts.worktreeOpId } : {})
        })
        createdWorktreeName = created.info.name
        created.warnings.forEach((w) => toast.info(t(w.key, w.params)))
        cwd = created.info.path
        notifyWorktreeCreated() // WorktreePanel in the sidebar is subscribed — tell it now instead of waiting for the next expand or refresh
      }
      // Rolling is on when the roll flag is set (the modal always sets it for multiple accounts; for a
      // single one it is the checkbox). When on, every selected account is passed as rollAccountIds —
      // a single one (auto-resume) is [that account], multiple are [a,b,c].
      // A user-specified resume prompt (rollPrompt) travels with it — empty means main uses the default.
      const rolling = opts.roll === true
      const info = await window.api.sessions.spawn({
        accountId: opts.accountIds[0],
        cwd,
        kind: opts.kind, // default 'terminal'
        resumeSessionId: opts.resumeSessionId,
        resumeTranscriptPath: opts.resumeTranscriptPath, // the transcript copy source when resuming under a different account
        resumeThreadId: opts.resumeThreadId, // chat only: resume this protocol thread instead of starting one
        takeOverBackground: opts.takeOverBackground,
        rollAccountIds: rolling ? opts.accountIds : undefined,
        rollPrompt: rolling ? opts.rollPrompt : undefined,
        slackNotify: opts.slackNotify, // Slack progress notifications
        // Start without permission prompts, or as the session's profile says: an explicit bypass wins, so the dialog
        // sends none with a picked profile, and a restart sends the one the session already resolved
        ...spawnPermission(opts),
        unattendedPermission: opts.unattendedPermission, // chat takeover P8: hold, or deny after 60 s
        schedule: opts.schedule,
        ...(opts.continueFrom !== undefined ? { continueFrom: opts.continueFrom } : {})
      })
      // The default account mapping is keyed on the original repo — a worktree path is new every time and mappings must not pile up
      if (opts.saveDefault)
        await window.api.projects.setDefaultAccount(opts.repoRoot ?? opts.cwd, opts.accountIds[0])
      // What actually happened to the resume the modal asked for — the rolling guard focused an existing
      // tab instead (its options quietly discarded), or Smart Resume started a blank session carrying a
      // briefing. Both look wrong to the user unless we say so: one drops the chosen account, the other
      // shows an empty window where a conversation was expected. The verdict is made outside the
      // setSessions callback, through sessionsRef: a state updater has to be pure, and StrictMode may run
      // it twice, so raising a toast inside risks firing twice.
      const notice = spawnNotice({
        // A chat resume never sets resumeSessionId — it asks by resumeThreadId instead — so the two
        // are merged here for spawnNotice, which only ever sees one flat id either way.
        requestedResumeSessionId: opts.resumeSessionId ?? opts.resumeThreadId,
        returnedResumeSessionId: info.threadId ?? info.resumeSessionId,
        returnedTabAlreadyOpen: sessionsRef.current.some((s) => s.id === info.id)
      })
      setSessions((prev) => (prev.some((s) => s.id === info.id) ? prev : [...prev, info]))
      if (notice) toast.info(t(`session.spawn.${notice}`))
      const cur = layoutRef.current
      const pending = pendingSplitRef.current
      pendingSplitRef.current = null
      place(cur, info.id, pending, opts.replacesSessionId)
      setShowNew(false)
      setNewSessionCwd(null)
    } catch (err) {
      // If session creation fails while a split is pending, only the dialog closes and the layout stays
      // as it was — no empty pane is left behind
      pendingSplitRef.current = null
      // When a restart has already removed the old session from sessions and the spawn then fails, a
      // dead id would be left in the tree alone. If a group empties, removeTab promotes its sibling
      // (invariant 2) — the cleanup that took 25 lines in the old model is now one.
      const gone = opts.replacesSessionId
      if (gone) {
        const cur = layoutRef.current
        if (cur && !sessionsRef.current.some((s) => s.id === gone)) {
          const next = removeTab(cur, sessionTab(gone))
          if (next) {
            const p = activePaneIdRef.current
            setActivePaneId(p && leafOf(next, p) ? p : firstLeaf(next).id)
            setLayout(next)
          } else {
            setActivePaneId(null)
            setLayout(null)
          }
        }
      }
      const raw = err instanceof Error ? err.message : String(err)
      // Cancelled and fully rolled back: what the person asked for, said as a notice rather than a failure
      if (isWorktreeCancelled(raw)) {
        toast.info(t('worktree.error.cancelled'))
        return
      }
      const msg = spawnErrorMessage(raw)
      // A Claude background session holds the conversation: say so, and offer to take it over —
      // the same spawn again, stopping that session first.
      if (msg.key.startsWith('session.spawn.inBackground')) {
        const id = toast.error(t(msg.key, msg.params), {
          action: {
            label: t('session.spawn.inBackground.takeOver'),
            onClick: () => {
              dismiss(id)
              void spawn({ ...opts, takeOverBackground: true })
            }
          }
        })
        return
      }
      // A sandboxed Codex start on an account whose Windows sandbox is not set up: say so, and offer to set up that one
      // account (Windows' administrator prompt, once). The person starts it again afterwards; the toast after says how
      // the setup went, or what Codex said.
      const setupAccount = sandboxSetupAccountOf(raw)
      const message = t(msg.key, msg.params)
      if (setupAccount !== null && opts.agentProfileId !== undefined) {
        const profileId = opts.agentProfileId
        // A worktree made for the start stays, unrolled-back, and the toast still says so, as every other failure's does
        const id = toast.error(createdWorktreeName ? t('session.spawn.failedWorktreeKept', { message, name: createdWorktreeName }) : message, {
          action: {
            label: t('session.spawn.sandbox.setUp'),
            onClick: () => {
              dismiss(id)
              void window.api.agentProfiles.sandboxSetup(profileId, setupAccount).then((answer) => {
                const outcome = sandboxSetupOutcome(answer)
                if (outcome.ok) toast.success(t('session.spawn.sandbox.setUpDone'))
                else toast.error(outcome.line ?? t('session.spawn.sandbox.setUpFailed'))
              })
            }
          }
        })
        return
      }
      // On a failure after the worktree was created, the user is also told that it remains, unrolled-back
      toast.error(
        createdWorktreeName
          ? t('session.spawn.failedWorktreeKept', { message, name: createdWorktreeName })
          : t('session.spawn.failed', { message })
      )
    }
  }

  // Opening a file tab: clicking the same path again focuses the existing tab (VS Code's behaviour).
  // The buffer starts as loading and gets filled by files.read. `at` is a console link's line — the
  // editor moves there once the content is in (FileEditor's reveal effect). `projectRoot` is the project
  // the new tab belongs to when it is not the current one: the explorer's root, when a folder is pinned there.
  const openFile = (path: string, at?: { line: number; col?: number }, projectRoot?: string): void => {
    const id = fileTab(path)
    if (fileTabsRef.current.some((t) => t.id === id)) {
      selectWorkbenchTabRef.current(id)
      if (at) {
        requestReveal(id, at)
        // A line number is a source line; the preview has no such line, so a tab showing only the
        // preview switches to the editor. A split already shows the source — leave it, or the link
        // would collapse a view the user set up on purpose. The raw setter, not setMdMode — that one
        // also writes MD_MODE_KEY, and following a link is navigation, not a preference the user
        // expressed for every future markdown file.
        if (isMarkdownPath(path)) {
          const cur = mdModesRef.current[id] ?? defaultMdMode()
          if (cur === 'preview') setMdModes((prev) => ({ ...prev, [id]: 'editor' }))
        }
      }
      return
    }
    const root = projectRoot ?? currentProjectRef.current
    if (!root) return // 트리가 없는 상태에서는 파일을 열 수 없다 — 열 수단 자체가 트리다
    loadFileTab(id, path, root, at)
    // 파일 탭도 세션 탭과 같은 트리에 들어간다 — 활성 페인의 새 탭으로 열린다. 세션을 놓을 때와 같은
    // 함수를 쓰므로 배치 규칙이 한 벌뿐이다. StrictMode 대비로 setLayout 콜백 밖에서 계산한다
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }

  /** A file tab's row and buffer, read from disk, without placing it: openFile places the tab it opens, and the layout
   *  restore (spec W3) has placed its tabs already. */
  const loadFileTab = (id: string, path: string, projectRoot: string, at?: { line: number; col?: number }): void => {
    const title = path.split(/[\\/]/).pop() || path
    setFileTabs((prev) => [...prev, { id, path, title, projectRoot }])
    setFileBuffers((prev) => ({ ...prev, [id]: { content: '', savedContent: '', eol: '\n', readOnly: false, loading: true, error: null, conflict: false } }))
    // mdModes 를 여기서 바로 채운다 — fileBuffers 와 같은 자리(탭이 생기는 시점). 그렇지 않으면
    // 이 탭의 모드는 사용자가 그 탭에서 직접 모드를 바꾸기 전까지 mdModes 에 아예 없고, 렌더가
    // `mdModes[f.id] ?? defaultMdMode()` 로 매번 localStorage 를 다시 읽어 "마지막으로 고른 모드"를
    // 대신 쓴다 — 그러면 다른 탭에서 모드를 바꾸는 순간 이 탭도 함께 바뀐 것처럼 보인다(탭별이어야
    // 할 모드가 사실상 전역이 된다). 여기서 한 번 못박아 두면 `??` 는 이 탭이 실제로 아직 없을 때만
    // 쓰이는 안전망으로 되돌아간다.
    if (isMarkdownPath(path))
      setMdModes((prev) => ({
        ...prev,
        [id]: at ? (defaultMdMode() === 'preview' ? 'editor' : defaultMdMode()) : defaultMdMode()
      }))
    if (at) requestReveal(id, at)
    window.api.files.read(path).then(
      (d) => setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { content: toLf(d.content), savedContent: toLf(d.content), eol: detectEol(d.content), readOnly: d.truncated || d.binary, loading: false, error: d.binary ? t('files.editor.binaryUnsupported') : null, conflict: false } } : prev)),
      (err) => setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], loading: false, error: err instanceof Error ? err.message : String(err) } } : prev))
    )
  }

  /** Opens the media viewer on `path`, or focuses the tab already showing it (placeMediaTab). Needs no
   *  project, unlike openFile: the viewer reads nothing through the project guard, and an agent's
   *  output folder is rarely a project. The path must have come from files.resolveLink or
   *  run.resolveLink — that is what lets main serve it (main/media/allowlist.ts). */
  const openMedia = (path: string): void => {
    const placed = placeMediaTab(layoutRef.current, path, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
    // A second click on a link to an open file is how the person asks for the new version: its
    // viewer re-reads the stat on the bump and reloads if the file changed
    const reopened = placed.reopened
    if (reopened) setMediaNonces((prev) => ({ ...prev, [reopened]: (prev[reopened] ?? 0) + 1 }))
  }

  /** Opens a cluster object in its read-only editor tab, or focuses the tab already showing it (placeKubeTab; kube
   *  cluster view spec 4.6). The tab id is the whole record, so nothing else is kept; the layout restore brings it back
   *  held (spec W3), and opening the object is the person asking for it, so a held tab of it loads. */
  const openKubeObject = (ref: ObjectRef): void => {
    releaseTab(kubeTab(ref))
    const placed = placeKubeTab(layoutRef.current, ref, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }

  /** Opens a file's diff from the Git panel in its tab, or focuses the tab already showing it (placeGitDiffTab; git panel
   *  design §6). The tab id is the whole record, so nothing else is kept. */
  const openGitDiff = (target: GitDiffTarget): void => {
    const placed = placeGitDiffTab(layoutRef.current, target, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  /** Opens a file's blame from the Git panel in its tab, or focuses the tab already showing it (design §10). */
  const openGitBlame = (target: GitBlameTarget): void => {
    const placed = placeGitBlameTab(layoutRef.current, target, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }

  /** Opens a plugin's panel in its tab, or focuses the tab already showing it (placePluginTab; Phase 2 step 3). The
   *  tab keeps the project open now: its page may ask which project it was opened in (main/plugins/panelGuests.ts).
   *  Running the command is the person asking for it, so a held tab of it loads, a tab that says why its panel is not
   *  shown asks again, and an open tab's record takes the panel's title now and, when it had none, this project
   *  (final review I1, M4). */
  const openPluginPanel = (c: { pluginId: string; panelId: string; panelTitle: string; pluginName: string; projectRoot?: string }): void => {
    const id = pluginTab(c.pluginId, c.panelId)
    releaseTab(id)
    // The project in view, none while that is a remote one; whoever opens the tab for something of a project (a waiting
    // agent call, a file) names that project instead, and a tab that has one keeps it (lib/pluginRemote.ts tabProject)
    const inView = panelProject(currentProject, pluginRemoteView)
    setPluginTabs((prev) =>
      prev.some((x) => x.id === id)
        ? prev.map((x) => (x.id === id ? { ...x, title: c.panelTitle, pluginName: c.pluginName, projectRoot: tabProject(x.projectRoot, c.projectRoot, inView) } : x))
        : [...prev, { id, pluginId: c.pluginId, panelId: c.panelId, title: c.panelTitle, pluginName: c.pluginName, projectRoot: tabProject(undefined, c.projectRoot, inView) }]
    )
    setPluginNonces((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
    const placed = placePluginTab(layoutRef.current, c.pluginId, c.panelId, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  openPluginPanelRef.current = openPluginPanel

  /** A tab a plugin's panel asked for (`panels.open`, plugin results in tabs): opened for what the person picked in it, or
   *  brought forward. One whose page is loaded was told by main what it is for now, so it keeps the focus where the person
   *  is, in the sidebar say; any other asks main again, as for the plugin's command. */
  const openPanelTab = (m: PanelOpenMessage): void => {
    const id = pluginTab(m.pluginId, m.panelId, m.key)
    releaseTab(id)
    setPluginTabs((prev) => openedPanelTab(prev, m))
    if (!m.live) setPluginNonces((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
    const placed = placePluginTab(layoutRef.current, m.pluginId, m.panelId, { activePaneId: activePaneIdRef.current }, m.key)
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  const openPanelTabRef = useRef(openPanelTab)
  openPanelTabRef.current = openPanelTab
  useEffect(() => {
    const offs = [
      window.api.on('plugins:panel-open', (m) => openPanelTabRef.current(m)),
      window.api.on('plugins:panel-update', (m) => setPluginTabs((prev) => changedPanelTab(prev, m))),
      // "Open in <panel>" for a file the panel's tab, in another project, could not take: said, where the tab used to come
      // forward with nothing in it
      window.api.on('plugins:open-refused', (m) => toast.error(tRef.current('plugins.openIn.outside', { name: m.file.split(/[\\/]/).pop() || m.file })))
    ]
    return () => offs.forEach((off) => off())
  }, [])

  /** "Open in <panel>" for a file (PE-B part 1): main holds the file until a guest of that panel whose project holds it
   *  listens, and the panel's tab opens or comes forward as its command would bring it, in the file's own project
   *  (`projectRoot`): the view's may be none (a remote project in view) or another, and a panel is offered a file only
   *  inside its project (final review I2). */
  const openFileInPanel = (p: { pluginId: string; panelId: string; panelTitle: string; pluginName: string }, path: string, projectRoot: string | null | undefined): void => {
    void window.api.plugins.openFileIn(p.pluginId, p.panelId, path).then(
      (r) => {
        if (!r.ok) toast.error(t('plugins.openIn.failed', { reason: r.reason }))
      },
      (e: unknown) => toast.error(t('plugins.openIn.failed', { reason: e instanceof Error ? e.message : String(e) }))
    )
    openPluginPanel(projectRoot ? { ...p, projectRoot } : p)
  }
  /** The "Open in <panel>" items for a file of `projectRoot`, from the plugins that can show a panel now. */
  const openWithItems = (path: string, projectRoot: string | null | undefined): MenuItem[] =>
    panelsForFile(pluginRows ?? [], path).map((p) => ({ label: t('plugins.openIn', { panel: p.panelTitle, plugin: p.pluginName }), onSelect: () => openFileInPanel(p, path, projectRoot) }))

  /** A plugin panel's save into a file open in the editor (PE-B part 1, main/plugins/panelFiles.ts): a tab with unsaved
   *  changes refuses; a clean one takes the text as one edit, so undo reverts it, and saves it as Ctrl+S would. A file in
   *  no tab is main's to write. The path is the file's real one, compared as Windows compares paths on a drive. */
  const answerEditorSave = async (path: string, text: string): Promise<EditorSaveAnswer> => {
    const norm = (p: string): string => {
      const s = p.replace(/\\/g, '/')
      return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s
    }
    const tab = fileTabsRef.current.find((f) => norm(f.path) === norm(path))
    if (!tab) return 'absent'
    flushPendingEdits()
    const buf = fileBuffersRef.current[tab.id]
    const state = tabForSave(buf)
    if (state !== 'clean' || !buf) return state === 'dirty' ? 'dirty' : 'absent'
    const next = toLf(text)
    const cachedNow = editorCacheRef.current.get(tab.path)
    const r = applyPanelEdit({
      view: liveEditorView(tab.path),
      cached: cachedNow && cachedNow.state.doc.toString() === buf.content ? cachedNow : undefined,
      build: () => buildEditorState(tab.path, buf.content, false),
      text: next
    })
    if (r.kind === 'cached') editorCacheRef.current.save(tab.path, r.state, null)
    setBufferContent(tab.id, next)
    return (await saveFile(tab.id)) ? 'saved' : 'failed'
  }

  /** A resolved path link (a console, a terminal, a SendUserFile row): media goes to the viewer, any
   *  other file to an ordinary file tab at the line the output named. */
  const openLinkedPath = (path: string, at?: { line?: number; col?: number }): void => {
    if (mediaKindOf(path)) {
      openMedia(path)
      return
    }
    openFile(path, at?.line === undefined ? undefined : { line: at.line, col: at.col })
  }

  /** A file the explorer or a Markdown preview opens: an image or a video in the media viewer, as a link would open it,
   *  any other file in a file tab (lib/openPath.ts). Media is admitted through the project guard first
   *  (files.admitMedia), which is what lets the viewer load it. The explorer passes its own root as `projectRoot`, so a
   *  file of a pinned folder becomes a tab of that folder; a preview and the palette leave it out (the current project). */
  const openProjectFile = (path: string, projectRoot?: string): void => {
    void openPath(path, {
      resolve: (p) => window.api.files.admitMedia(p).then((r) => r?.path ?? null),
      openMedia,
      openFile: (p) => openFile(p, undefined, projectRoot)
    })
  }

  /** 에디터가 사라질 때 그 상태를 캐시에 넘겨받는다. 세션 모드로 나가면 .run-host가 통째로
   *  언마운트되므로, 이 경로가 없으면 되돌리기 이력이 거기서 끊긴다(세션 탭은 숨기기만 해서 안 끊긴다).
   *
   *  탭이 아직 열려 있을 때만 보관한다. 탭을 닫는 경로는 이미 cache.drop을 했고 그 뒤에 언마운트가
   *  오므로, 무조건 저장하면 방금 버린 항목이 되살아난다. closeExplorer도 같은 이유로 이 가드에
   *  걸린다 — 거기서는 clear() 뒤에 언마운트가 오고, 그때 fileTabs는 이미 비어 있다. */
  const retireEditorState = (
    path: string,
    state: EditorState,
    scroll: StateEffect<unknown> | null
  ): void => {
    if (!fileTabsRef.current.some((t) => t.path === path)) return
    editorCacheRef.current.save(path, state, scroll)
  }

  const setBufferContent = (id: string, content: string): void => {
    setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], content } } : prev))
    // The ref too, at once: a save or a close that flushed the editor reads it in the same turn (second pass R2-1).
    const cur = fileBuffersRef.current[id]
    if (cur) fileBuffersRef.current = { ...fileBuffersRef.current, [id]: { ...cur, content } }
  }

  /** Told of every successful save (the Kubernetes chip re-checks then, spec 4.9). Set below, where its hook is. */
  const onFileSavedRef = useRef<(path: string) => void>(() => {})
  /** Resolves false when the write failed (already toasted), true when it was written or nothing needed writing —
   *  so a caller can wait for its writes (Kubernetes C10). Callers that ignore it are unchanged. */
  const saveFile = (id: string): Promise<boolean> => {
    flushPendingEdits()
    const buf = fileBuffersRef.current[id]
    const tab = fileTabsRef.current.find((t) => t.id === id)
    if (!buf || !tab || buf.readOnly || buf.content === buf.savedContent) return Promise.resolve(true)
    // 디스크에는 그 파일 본래의 줄바꿈으로 되돌려 쓴다. savedContent는 LF 그대로 둔다 — 버퍼끼리의
    // 비교(더티 판정)는 전부 LF 기준이고, 디스크와의 비교는 읽어 올 때 toLf를 거친다
    return window.api.files.write(tab.path, applyEol(buf.content, buf.eol)).then(
      () => {
        setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], savedContent: buf.content, conflict: false } } : prev))
        onFileSavedRef.current(tab.path)
        void window.api.lsp.saved([tab.path]).catch(() => {})
        setProblemsAsk((n) => n + 1)
        return true
      },
      (err) => {
        toast.error(t('files.save.failed', { detail: err instanceof Error ? err.message : String(err) }))
        return false
      }
    )
  }

  const reloadBufferFromDisk = (id: string): void => {
    const tab = fileTabsRef.current.find((t) => t.id === id)
    if (!tab) return
    window.api.files.read(tab.path).then(
      (d) =>
        setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], content: toLf(d.content), savedContent: toLf(d.content), eol: detectEol(d.content), readOnly: d.truncated || d.binary, conflict: false, error: d.binary ? t('files.editor.binaryUnsupported') : null } } : prev)),
      (err) => toast.error(t('files.reload.failed', { detail: err instanceof Error ? err.message : String(err) }))
    )
  }

  /** 탭 하나를 트리에서 뺀다. 다음에 무엇이 활성이 되는지는 removeTab 이 정한다(세션 탭을 닫을 때와
   *  같은 규칙). 연쇄로 닫힐 때(폴더 삭제) 다음 반복이 렌더 전의 낡은 값을 읽지 않는 것은
   *  setLayout·setActivePaneId 가 ref 를 바로 옮기기 때문이다(lib/writeThrough.ts) — closeFileTab 의
   *  fileTabsRef 미러링과 같은 이유다.
   *  기능 탭이 세 번째 종류로 들어오면서 파일 탭과 이 꼬리를 그대로 나눠 쓰게 되어 함수가 되었다 —
   *  기능 탭에는 버퍼도 죽일 프로세스도 없어 닫기가 이것 하나다. */
  const dropTabFromTree = (id: string): void => {
    const cur = layoutRef.current
    if (!cur || !groupOfTab(cur, id)) return
    const nextLayout = removeTab(cur, id)
    const p = activePaneIdRef.current
    const nextPane = nextLayout ? (p && leafOf(nextLayout, p) ? p : firstLeaf(nextLayout).id) : null
    setActivePaneId(nextPane)
    setLayout(nextLayout)
  }

  const closeFileTab = async (id: string): Promise<void> => {
    // Decided outside the updater — avoids StrictMode double-invocation side effects (the existing convention)
    flushPendingEdits()
    const buf = fileBuffersRef.current[id]
    if (buf && !buf.readOnly && buf.content !== buf.savedContent) {
      const title = fileTabsRef.current.find((t) => t.id === id)?.title
      const ok = await confirmModal({
        title: t('files.unsaved.title'),
        body: title ? t('files.unsaved.bodyWithTitle', { title }) : t('files.unsaved.body'),
        confirmLabel: t('common.close')
      })
      if (!ok) return
    }
    // An await boundary was crossed, so state is read from the ref again
    const closedTab = fileTabsRef.current.find((t) => t.id === id)
    const next = fileTabsRef.current.filter((t) => t.id !== id)
    if (closedTab) editorCacheRef.current.drop(closedTab.path)
    dropReveal(id)
    // Mirrored immediately, before the render — when clean tabs close in a chain (a folder deletion),
    // await only yields a microtask and the React commit (render) does not fit in between, so this
    // stops the ref being read stale on the next iteration
    fileTabsRef.current = next
    setFileTabs(next)
    setFileBuffers((prev) => {
      const { [id]: _drop, ...rest } = prev
      return rest
    })
    setMdModes((prev) => {
      const { [id]: _drop, ...rest } = prev
      return rest
    })
    // 트리에서도 뺀다(dropTabFromTree). 그러면 activeFileId 는 파생값이므로 저절로 따라온다
    if (activeFileIdRef.current === id) activeFileIdRef.current = null
    dropTabFromTree(id)
  }

  /** Opens a remote project's video or image in the media viewer, or focuses the tab already showing it
   *  (placeRemoteMediaTab; remote render and outputs design §7.2). The tab id is the whole record. A second open is how
   *  the person asks for the new version, as openMedia's is: the viewer looks at the file again on the bump. */
  const openServerMedia = (root: RemoteRoot, rel: string): void =>
    showPlacedMedia(placeRemoteMediaTab(layoutRef.current, { runtimeId: root.runtimeId, projectId: root.projectId, path: rel }, { activePaneId: activePaneIdRef.current }))
  /** The same for a video or an image a Task made on another computer (mobile outputs design §6). */
  const openTaskMedia = (target: TaskFileTarget): void => showPlacedMedia(placeTaskMediaTab(layoutRef.current, target, { activePaneId: activePaneIdRef.current }))
  const showPlacedMedia = (placed: ReturnType<typeof placeRemoteMediaTab>): void => {
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
    const reopened = placed.reopened
    if (reopened) setMediaNonces((prev) => ({ ...prev, [reopened]: (prev[reopened] ?? 0) + 1 }))
  }
  /** Opens a server project's file in a tab, or brings its open tab forward (remote workspace screens design §2.5). */
  const openServerFile = (root: RemoteRoot, rel: string, at?: { line: number; col?: number }, o: { outside?: boolean } = {}): void => {
    // A link out of the project opens nothing (review M9): the server refuses to read through it anyway
    if (o.outside) {
      toast.info(t('workspace.server.outsideLink'))
      return
    }
    // A video or an image plays in the media viewer, from every place a remote file opens (remote render and outputs
    // design §7.2): the editor would only say it cannot show it
    if (mediaKindOf(rel) !== null) {
      openServerMedia(root, rel)
      return
    }
    const { tab, existed } = serverFlow.open(root, rel, o)
    // A line is a source line: a markdown tab showing only its preview turns to the editor (openFile's rule)
    if (at && isMarkdownPath(rel) && (mdModesRef.current[tab.id] ?? defaultMdMode()) === 'preview')
      setMdModes((prev) => ({ ...prev, [tab.id]: 'editor' }))
    if (existed) {
      selectWorkbenchTabRef.current(tab.id)
      if (at) requestReveal(tab.id, at)
      return
    }
    if (at) requestReveal(tab.id, at)
    const placed = placeTab(layoutRef.current, tab.id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  /** The latest openServerFile, for an opener that is kept across draws (remoteSessionLinks). */
  const openServerFileRef = useRef(openServerFile)
  openServerFileRef.current = openServerFile
  /** A server file editor's state into the cache while its tab is open, keyed by the tab id (retireEditorState's rule). */
  const retireServerEditorState = (id: string, state: EditorState, scroll: StateEffect<unknown> | null): void => {
    if (!serverFlow.getState().tabs.some((t) => t.id === id)) return
    editorCacheRef.current.save(id, state, scroll)
  }
  /** Closes a server file tab: the flow asks first when its text was not saved (closeFileTab's rule). */
  const closeServerFileTab = async (id: string): Promise<void> => {
    const tab = serverFlow.getState().tabs.find((x) => x.id === id)
    if (!(await serverFlow.close(id))) return
    editorCacheRef.current.drop(id)
    dropReveal(id)
    dropTabFromTree(id)
    setMdModes((prev) => {
      const { [id]: _drop, ...rest } = prev
      return rest
    })
    // Its project's pictures go once no tab of that project is left to show them
    if (tab && !serverFlow.getState().tabs.some((x) => x.runtimeId === tab.runtimeId && x.projectId === tab.projectId))
      dropServerImages(rootOfServerTab(tab))
  }
  /** A rename in the server explorer, by the person or an undo (server file operations design): the project's tabs at
   *  and under it take their new ids in place, their text, unsaved or not, and their markdown mode kept. */
  const handleServerRenamed = (root: RemoteRoot, from: string, to: string): void => {
    // A media tab at or under the path follows too, keeping its place and its reload nonce (handlePathRenamed's rule)
    const media = new Map<string, string>()
    // A name that is no longer a video's or an image's leaves the viewer nothing to show: that tab closes
    const unshown: string[] = []
    for (const oldId of remoteMediaTabsUnder(layoutRef.current, { runtimeId: root.runtimeId, projectId: root.projectId, rel: from })) {
      const target = parseRemoteMediaTab(oldId.slice('rmedia:'.length))
      const rel = target ? rebaseRel(target.path, from, to) : null
      if (!target || rel === null) continue
      if (mediaKindOf(rel) === null) unshown.push(oldId)
      else media.set(oldId, remoteMediaTab({ ...target, path: rel }))
    }
    for (const id of unshown) {
      dropTabFromTree(id)
      setMediaNonces(({ [id]: _n, ...rest }) => rest)
    }
    if (media.size > 0) {
      setLayout((cur) => {
        if (!cur) return cur
        let next = cur
        for (const [oldId, newId] of media) if (groupOfTab(next, oldId)) next = replaceTabId(next, oldId, newId)
        return next
      })
      setMediaNonces((prev) => {
        const next: typeof prev = {}
        for (const [k, v] of Object.entries(prev)) next[media.get(k) ?? k] = v
        return next
      })
    }
    const moved = serverFlow.retarget(root, from, to)
    if (moved.size === 0) return
    // The editor is drawn again from the buffer under its new id: what was kept for the old one goes
    for (const oldId of moved.keys()) {
      editorCacheRef.current.drop(oldId)
      dropReveal(oldId)
    }
    setMdModes((prev) => {
      const next: typeof prev = {}
      for (const [k, v] of Object.entries(prev)) next[moved.get(k) ?? k] = v
      return next
    })
    setLayout((cur) => {
      if (!cur) return cur
      let next = cur
      for (const [oldId, newId] of moved) if (groupOfTab(next, oldId)) next = replaceTabId(next, oldId, newId)
      return next
    })
  }
  /** A delete in the server explorer: each tab at or under it closes in turn, asking first for unsaved text (a tab kept
   *  shows the file gone at its next read). */
  const handleServerDeleted = async (root: RemoteRoot, rel: string): Promise<void> => {
    // A media tab of a deleted file goes at once: it has nothing unsaved to ask about (handlePathDeleted's rule)
    for (const id of remoteMediaTabsUnder(layoutRef.current, { runtimeId: root.runtimeId, projectId: root.projectId, rel })) {
      dropTabFromTree(id)
      setMediaNonces(({ [id]: _n, ...rest }) => rest)
    }
    for (const id of serverFlow.tabsUnder(root, rel)) await closeServerFileTab(id)
  }
  /** The Runtime's platform, from the paired list: how its paths are compared. */
  const runtimePlatformOf = (runtimeId: string): string | undefined => pairedRuntimesRef.current.find((r) => r.runtimeId === runtimeId)?.platform
  /** A server markdown tab's pictures, read from its Runtime. */
  const serverImagesOf = (f: ServerFileTab): PreviewImages =>
    serverImages(serverSource(rootOfServerTab(f)), rootOfServerTab(f), runtimePlatformOf(f.runtimeId))
  /** A link in a server markdown tab's preview: a file of the same project opens in its own server tab; anything outside
   *  the project opens nothing and says why (review M9's rule). */
  const openServerLink = (f: ServerFileTab, abs: string): void => {
    const rel = relOfServerPath(rootOfServerTab(f), abs, runtimePlatformOf(f.runtimeId))
    if (rel === null) {
      toast.info(t('workspace.server.outsideLink'))
      return
    }
    openServerFile(rootOfServerTab(f), rel)
  }
  /** Opens a server change's diff in a tab, or brings its open tab forward (remote workspace screens design §2.7). */
  /** A server diff tab, opened or focused: a change against the last commit (`files-changes`' id) or, from the Git view,
   *  one side of it (server Git writes). */
  const openServerDiffTab = (root: RemoteRoot, fileId: string, path: string): void => {
    const target = { runtimeId: root.runtimeId, projectId: root.projectId, fileId }
    const id = remoteDiffTab(target)
    const title = path.slice(path.lastIndexOf('/') + 1)
    setServerDiffTabs((prev) => (prev.some((x) => x.id === id) ? prev : [...prev, { id, root, path, title }]))
    const placed = placeRemoteDiffTab(layoutRef.current, target, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  const openServerDiff = (root: RemoteRoot, file: ChangedFile): void => openServerDiffTab(root, file.id, file.path)
  const openServerGitDiff = (root: RemoteRoot, path: string, side: 'staged' | 'working'): void => openServerDiffTab(root, remoteGitDiffKey(side, path), path)
  /** The save conflict on screen, one at a time: the tab's name and how the person's choice gets back to the save. */
  const [serverConflict, setServerConflict] = useState<{ name: string; resolve: (c: ConflictChoice) => void } | null>(null)
  // The open server tab is read again on window focus and every 10 s while the window has focus and its link is up: a
  // server pushes nothing (serverFlow.checkActive)
  const activeServerTabId = activeTab?.kind === 'rfile' ? activeTabId : null
  useEffect(() => {
    if (activeServerTabId === null) return
    const id = activeServerTabId
    const onFocus = (): void => void serverFlow.checkActive(id)
    window.addEventListener('focus', onFocus)
    // While its project's waiting watch runs, the watch reads the tab when its file changes (server file operations)
    const watchOf = (tabId: string): boolean => {
      const tab = serverFlow.getState().tabs.find((x) => x.id === tabId)
      return tab !== undefined && watchActive(watchKeyOf(tab)) && watchesTab(serverFlow.getState().buffers[tabId])
    }
    const stop = pollWhileVisible(() => {
      if (document.hasFocus() && !watchOf(id)) void serverFlow.checkActive(id)
    }, 10_000)
    return () => {
      window.removeEventListener('focus', onFocus)
      stop()
    }
  }, [activeServerTabId])
  // A link that moved locks or unlocks its Runtime's tabs and reads the waiting ones; a tab still waiting is read again
  // every 10 s: a link that went down comes back only by an answer
  useEffect(() => {
    const stopLinks = subscribeServerLinks(() => serverFlow.onLinks())
    const stopPoll = pollWhileVisible(() => serverFlow.readWaiting(), 10_000)
    return () => {
      stopLinks()
      stopPoll()
    }
  }, [])

  /** 탭 줄에서 탭을 골랐다. 종류에 상관없이 트리에서 그 탭을 활성으로 만들고 그 페인에 포커스를 준다 —
   *  다른 페인의 탭을 눌렀을 때 그 페인으로 옮겨 가는 것도 이 한 줄이 한다 */
  /** Opens a session on a paired Runtime in a tab, or brings its open tab forward. */
  const openRemoteSession = (ref: RemoteSessionRef): void => {
    setRemoteSessions((prev) => (prev.some((r) => r.key === ref.key) ? prev.map((r) => (r.key === ref.key ? ref : r)) : [...prev, ref]))
    place(layoutRef.current, ref.key)
  }
  /** Opens a remote Job worker's session in a tab, or brings its open tab forward (R3 gap 1): found in the Runtime's
   *  session list, since a Task carries only its id. One the list no longer has has ended, and is said so. */
  const openRemoteWorker = async (runtimeId: string, sessionId: string): Promise<void> => {
    let found: ReturnType<typeof workerRowOf>
    try {
      found = workerRowOf(await remoteCall(runtimeId, 'sessions-list', {}), sessionId)
    } catch (err) {
      toast.error(callErrorText(err))
      return
    }
    if (found === 'ended') toast.info(t('jobs.remoteWorker.ended'))
    // The Runtime did not answer with its list: said as that, never as a session that ended (final review I3)
    else if ('failed' in found) toast.error(t('remote.session.failed', { message: found.failed }))
    else openRemoteSession(refOf(runtimeId, found))
  }
  /** The listener's own way to a session's tab (notify:activate), for the list of what needs the person. */
  const goToSessionRef = useRef<(sessionId: string) => void>(() => {})
  const openRemoteWorkerRef = useRef(openRemoteWorker)
  openRemoteWorkerRef.current = openRemoteWorker
  /** Opens one of this computer's Host's ACP agent sessions in a tab, or brings its open tab forward (S5 Task 11). An
   *  open tab keeps the folder its calls go through. */
  /** `background`: one nobody asked for just now (G2: started from a shell or by an agent), placed as session:created places
   *  a Claude/Codex one, leaving the active tab alone. */
  const openAcpSession = (tab: AcpTabRef, splitDir?: PaneDir | null, background?: boolean): void => {
    acpTabbedRef.current.add(tab.id)
    setAcpTabs((prev) => (prev.some((a) => a.id === tab.id) ? prev.map((a) => (a.id === tab.id ? { ...tab, route: a.route } : a)) : [...prev, tab]))
    place(layoutRef.current, tab.id, splitDir, null, background)
  }
  // For the notification listener, registered once
  const openAcpSessionRef = useRef(openAcpSession)
  openAcpSessionRef.current = openAcpSession

  /** The replay an agent terminal session's terminal starts from, read from main (`agentTerminal.list`). `fresh`: main has
   *  just taken a pty back for it (`agentTerminal:created`), so its terminal is mounted again on what main holds now and
   *  the Host's replay that follows. Otherwise only a session with no terminal yet gets one, and only while main holds
   *  its pty: an ended session's tab shows its head alone until a resume. */
  const readAgentBody = async (id: string, fresh: boolean): Promise<void> => {
    const held = await window.api.agentTerminal.list().catch((): AgentTerminalHeld[] => [])
    const h = held.find((x) => x.id === id)
    if (!fresh && !h) return
    setAgentBodies((prev) =>
      fresh ? { ...prev, [id]: { buffer: h?.buffer ?? '', gen: (prev[id]?.gen ?? -1) + 1 } } : prev[id] ? prev : { ...prev, [id]: { buffer: h?.buffer ?? '', gen: 0 } }
    )
  }
  /** Opens one of this computer's Host's agent terminal sessions in a tab (S5b Task 9), or brings its open tab forward, as
   *  a session's tab is placed: the split Ctrl+\ reserved, else the active group; `background` leaves the active tab
   *  alone (one nobody asked for just now). The last state main pushed for it is its own, and an open tab keeps the
   *  folder its calls go through. */
  const openAgentTerminal = (tab: AgentTerminalTab, splitDir?: PaneDir | null, background?: boolean): void => {
    const pushed = agentStatesRef.current.get(tab.sessionId)
    const next = pushed ? withAgentState(tab, pushed) : tab
    updateAgentTabs((prev) => openAgentTerminalTab(prev, next))
    place(layoutRef.current, next.sessionId, splitDir, null, background)
    void readAgentBody(next.sessionId, false)
  }
  /** A pty main holds, opened in a tab named from its registration, through the app's project (a folder main allows) or
   *  else its own. Nothing when main does not hold it or its registration no longer opens a terminal: nothing names it. */
  const openHeldAgentTerminal = async (id: string, background: boolean, held?: AgentTerminalHeld): Promise<void> => {
    const open = agentTabsRef.current.find((a) => a.sessionId === id)
    if (open) {
      if (!background) selectWorkbenchTabRef.current?.(open.key)
      return
    }
    const h = held ?? (await window.api.agentTerminal.list().catch((): AgentTerminalHeld[] => [])).find((x) => x.id === id)
    if (!h) return
    const regs = await window.api.settings.getReviewerSettings().then((r) => r.reviewers, () => [])
    // Opened meanwhile (the dialog's reply, a notification): that tab stands
    if (agentTabsRef.current.some((a) => a.sessionId === id)) return
    const tab = agentTerminalTabOfHeld(h, regs, acpRouteRef.current ?? h.cwd)
    if (!tab) return
    if (h.state && !agentStatesRef.current.has(id)) agentStatesRef.current.set(id, h.state)
    openAgentTerminal(tab, null, background)
    void readAgentTabRow(id, tab.route)
  }
  const openHeldAgentTerminalRef = useRef(openHeldAgentTerminal)
  openHeldAgentTerminalRef.current = openHeldAgentTerminal
  /** A tab after its session's row: the Host's facts of it (a resume's answer, a list). */
  const takeAgentRow = (row: AgentTerminalRow): void => mapAgentTabs((a) => withAgentRow(a, row))
  /** The row of a tab adopted after startup (a pty main held with no tab, a session's pty that came back), read from its
   *  folder's list without holding the tab back: its facts (no permission checks, no state reported) come from the row
   *  only. A refused or failed read leaves the tab as it is, and an answer for a tab closed meanwhile is dropped. */
  const readAgentTabRow = async (id: string, route: string): Promise<void> => {
    if (route === '') return
    const row = await readAgentRow(localAcpCall(route), id)
    if (!agentTabsRef.current.some((a) => a.sessionId === id)) return
    if (row) takeAgentRow(row)
  }
  /** Once the restore is done: each agent terminal session main holds gets its tab (in the background, as a session the
   *  Host hands back does) and its terminal, and each restored tab what the Host says of its session now, asked once per
   *  folder the tabs' calls go through. */
  const syncAgentTerminals = async (): Promise<void> => {
    const held = await window.api.agentTerminal.list().catch((): AgentTerminalHeld[] => [])
    for (const h of held) {
      if (agentTabsRef.current.some((a) => a.sessionId === h.id)) {
        if (h.state && !agentStatesRef.current.has(h.id)) agentStatesRef.current.set(h.id, h.state)
        const s = agentStatesRef.current.get(h.id)
        if (s) applyAgentState(s)
        setAgentBodies((prev) => (prev[h.id] ? prev : { ...prev, [h.id]: { buffer: h.buffer, gen: 0 } }))
      } else await openHeldAgentTerminal(h.id, true, h)
    }
    // The tabs there are now, each asked of through its folder; null for a folder whose list could not be read
    const synced = new Set(agentTabsRef.current.map((a) => a.sessionId))
    const listed = new Map<string, AgentTerminalRow[] | null>()
    for (const route of new Set(agentTabsRef.current.map((a) => a.route))) {
      const r = route === '' ? null : await localAcpCall(route)('sessions-list', { acp: true }).catch(() => null)
      listed.set(route, r?.status === 200 ? agentTerminalRowsOf(r.body) : null)
    }
    // Asked again: a pty main took back while the lists were read is held
    const heldIds = new Set((await window.api.agentTerminal.list().catch((): AgentTerminalHeld[] => [])).map((h) => h.id))
    mapAgentTabs((a) => (synced.has(a.sessionId) ? agentTabAfterSync(a, heldIds.has(a.sessionId), listed.get(a.route) ?? null) : a))
  }
  const syncAgentTerminalsRef = useRef(syncAgentTerminals)
  syncAgentTerminalsRef.current = syncAgentTerminals
  /** A chat's row as its resume answered it (Task 12 real run): its tab takes it at once, the ref too, so the status bar
   *  names the profile the resume put on before the next look at the list. */
  const takeAcpRow = (row: AcpSessionRow): void => {
    acpTabsRef.current = acpTabsWithRow(acpTabsRef.current, row)
    setAcpTabs((prev) => acpTabsWithRow(prev, row))
  }
  /** A session restarted from an ACP session's record opens beside it, on the Host that holds both: through the folder
   *  the first one's calls go through, or on its Runtime. */
  const openAcpRow = (row: AcpSessionRow, runtimeId: string | null, route: string): void => {
    if (runtimeId === null) return openAcpSession(acpTabOf(row, route))
    openRemoteSession({
      runtimeId,
      sessionId: row.id,
      key: remoteSessionKey(runtimeId, row.id),
      kind: 'chat',
      title: row.title,
      accountId: null,
      cwd: row.cwd,
      alive: row.alive,
      ...(row.lifecycle ? { lifecycle: row.lifecycle } : {})
    })
  }

  /** A held tab (heldTabs) starts reading: a person selected it or pressed its Load button. */
  const releaseTab = (tabId: string): void =>
    setHeldTabs((prev) => {
      if (!prev.has(tabId)) return prev
      const next = new Set(prev)
      next.delete(tabId)
      return next
    })

  const selectWorkbenchTab = (tabId: string): void => {
    releaseTab(tabId)
    const cur = layoutRef.current
    if (!cur) return
    const act = activateTab(cur, tabId)
    if (!act) return
    setLayout(act.root)
    setActivePaneId(act.paneId)
  }
  // 탭 순환 단축키가 클릭과 같은 경로를 타도록 — 이 함수는 매 렌더 새로 만들어지지만 본문이 setter와
  // ref뿐이라 최신 상태에 대해 동작한다(toggleExplorer와 같은 관례)
  selectWorkbenchTabRef.current = selectWorkbenchTab

  /** An ACP agent session's tab, gone. */
  const dropAcpTab = (id: string, tabId: string): void => {
    setAcpTabs((prev) => prev.filter((a) => a.id !== id))
    setAcpStatus(({ [id]: _s, ...rest }) => rest)
    dropTabFromTree(tabId)
    // A send waiting for it goes with its tab (the person closed it: no toast), and so does a held text waiting as its draft
    agentSendHold.drop(id, 'closed')
    forgetDraft(id)
  }
  /** An agent terminal session's tab, gone with its terminal. */
  const dropAgentTab = (id: string, tabId: string = sessionTab(id)): void => {
    updateAgentTabs((prev) => prev.filter((a) => a.sessionId !== id))
    setAgentBodies(({ [id]: _b, ...rest }) => rest)
    dropTabFromTree(tabId)
    // A send waiting for it goes with its tab (the person closed it: no toast)
    agentSendHold.drop(id, 'closed')
  }
  /** An agent terminal session's end: its tab menu's End session and the End its head row offers after a refusal (a tab's
   *  close ends it in the background since round 3, G5: closeWorkbenchTab). Through the Host's stop, which ends the agent
   *  and its pty, never by closing the pty here. The tab stays (final review, Important 1): a refusal, or a call that
   *  failed, is said in its head row and a toast, since the agent still runs and End must be there to press again. One end
   *  at a time for a session. */
  const endAgentTab = async (agent: AgentTerminalTab): Promise<void> => {
    const id = agent.sessionId
    if (agentEnding.current.has(id)) return
    agentEnding.current.add(id)
    setAgentEndErrors(({ [id]: _e, ...rest }) => rest)
    try {
      const said = await endAgentTerminal(localAcpCall(agent.route), agent, (m) => tm(m) ?? '')
      if (said !== null) {
        // Its tab closed meanwhile (round 3 fix round, H7): nothing on screen is about it now, so it is logged as the
        // close's own stop is
        if (!agentTabsRef.current.some((a) => a.sessionId === id)) {
          console.warn('agent terminal end: the session was not ended', said)
          return
        }
        setAgentEndErrors((prev) => ({ ...prev, [id]: said }))
        toast.error(said)
      }
    } finally {
      agentEnding.current.delete(id)
    }
  }

  /** An Antigravity or OpenCode session's tab renamed (release step 7), terminal or chat, as a Claude tab is: the Host keeps
   *  the name (`agent-rename`) through the folder the tab's calls go through, and the tab takes the name it kept; blank
   *  clears it. Text left as the editor started is no rename, so a double-click and a click away change nothing, as on a
   *  Claude tab. A refusal is a toast. False for a tab that is neither, which endTabRename renames as before. */
  const renameAgentTab = (id: string, title: string): boolean => {
    const term = agentTabsRef.current.find((a) => a.sessionId === id)
    const chat = term ? undefined : acpTabs.find((a) => a.id === id)
    const tab = term ?? chat
    if (!tab) return false
    if (title.trim() === agentTabTitle(tab).trim()) return true
    const call = localAcpCall(tab.route)
    void renameAgentSession(call, id, title, { agent: term?.name ?? chat?.agentName ?? null, words: (m) => tm(m) ?? '' }).then(async (r) => {
      if ('error' in r) return void toast.error(t('session.tab.renameFailed', { error: r.error }))
      const customTitle = r.customTitle
      // A tab opened from a row that carried a name holds that name as its title too: a clear reads the session's own
      const own = customTitle === null ? await agentTitleAfterClear(call, id, tab) : undefined
      if (term) mapAgentTabs((a) => (a.sessionId === id ? withAgentName(a, customTitle, own) : a))
      else setAcpTabs((prev) => prev.map((a) => (a.id === id ? withAgentName(a, customTitle, own) : a)))
    })
    return true
  }

  /** A file tab closes through its existing path (a confirmation modal when dirty); a session tab
   *  closes through session mode's tab-close path. A record tab is nothing more than dropping it from
   *  the tree — skip that branch here and its id would be read as a session id and flow into
   *  sessions.kill. A browser tab is dropped the same way as a record tab. */
  const closeWorkbenchTab = (tabId: string): void => {
    const ref = parseTab(tabId)
    if (!ref) return
    if (ref.kind === 'file') {
      void closeFileTab(tabId)
      return
    }
    if (ref.kind === 'rfile') {
      void closeServerFileTab(tabId)
      return
    }
    if (ref.kind === 'rdiff') {
      setServerDiffTabs((prev) => prev.filter((x) => x.id !== tabId))
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'record') {
      // Drops the remembered scope along with it — same place as clearing a file tab's buffer when
      // it closes. Left alone it would grow for the life of the session, and reopening a closed tab
      // would resurrect a scope the user never set.
      const rec = recordTabs.find((x) => x.id === tabId)
      if (rec)
        setScopedNode((prev) => {
          const { [scopeKey(rec)]: _drop, ...rest } = prev
          return rest
        })
      setRecordTabs((prev) => prev.filter((x) => x.id !== tabId))
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'browser') {
      // A page, not a process: dropping the tab is the whole close. The webview unmounts with its slot.
      // A remote tab gives its forwards back, the one its page is on and the ones it came from: a forward ends with its
      // last tab (remote preview design §7.4). Main gives back every use it has under the tab's id, in one call: the
      // window may not have heard of each of them yet
      if (browserTabsRef.current.find((x) => x.id === tabId)?.remote) void window.api.remote.preview.release({ tabId })
      setRemoteRefusals(({ [tabId]: _r, ...rest }) => rest)
      const offer = portOffers.current.get(tabId)
      if (offer !== undefined) dismiss(offer)
      portOffers.current.delete(tabId)
      for (const [guest, tab] of browserGuests.current) if (tab === tabId) browserGuests.current.delete(guest)
      setBrowserTabs((prev) => prev.filter((x) => x.id !== tabId))
      setBrowserLoading(({ [tabId]: _l, ...rest }) => rest)
      setBrowserNonce(({ [tabId]: _n, ...rest }) => rest)
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'media' || ref.kind === 'rmedia' || ref.kind === 'tmedia') {
      // The tab id is the whole record (tabId's mediaTab, and remoteMediaTab for a remote file): dropping it, and its
      // reload nonce, is the whole close; the viewer's slot unmounts with it
      setMediaNonces(({ [tabId]: _n, ...rest }) => rest)
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'git') {
      // The tab id is the whole record: dropping it unmounts its slot, which stops its reads.
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'kube') {
      // The tab id is the whole record too: dropping it unmounts its slot, which stops its watch and drops any
      // revealed Secret values with it (D6). An edit not applied is asked about first.
      void (async () => {
        if (kubeTabCloseNeedsAsk(dirtyKubeTabs.current, tabId)) {
          const name = parseKubeTab(ref.id)?.name ?? ''
          const ok = await confirmModal({ title: t('kube.edit.discardTitle'), body: t('kube.edit.discardBody', { name }), confirmLabel: t('common.close') })
          if (!ok) return
        }
        dirtyKubeTabs.current.delete(tabId)
        setKubeEditAsks(({ [tabId]: _n, ...rest }) => rest)
        dropTabFromTree(tabId)
      })()
      return
    }
    if (ref.kind === 'app') {
      // A picture, not a process: dropping the tab is the whole close. The workspace itself is closed
      // only by the pane's Close button (workspace-close). The mirror entry stays, so the next frame of
      // a workspace that is still open does not put the tab back: only a workspace that opens again
      // does (newlyOpened reads a transition, not a presence). Its picture goes (second pass R2-2): a frame still
      // coming brings the next one.
      mirrorFrames.drop([ref.id])
      dropTabFromTree(tabId)
      return
    }
    if (ref.kind === 'plugin') {
      // A page in its guest, not a process: dropping the tab unmounts its webview, which ends the guest (ADR-008 §6)
      setPluginTabs((prev) => prev.filter((x) => x.id !== tabId))
      setPluginNonces(({ [tabId]: _n, ...rest }) => rest)
      dropTabFromTree(tabId)
      return
    }
    if (isRemoteSessionKey(ref.id)) {
      // Closing the tab is not ending the session: it keeps running on the Runtime (v1 Remote Session 7, 8). Its
      // view unmounts with its slot, which detaches the stream.
      setRemoteSessions((prev) => prev.filter((r) => r.key !== ref.id))
      setRemoteStatus(({ [ref.id]: _s, ...rest }) => rest)
      dropTabFromTree(tabId)
      return
    }
    if (isAcpSessionId(ref.id)) {
      // An ACP agent session's tab closes as a Claude or Codex tab closes at c102087c (closeSession; G1, fix round 2): the
      // tab goes at once and the session ends in the background. A refusal, or a Host that cannot be reached, is logged
      // and costs the tab nothing. One ending or ended already is not stopped again. The window does not open it again by
      // itself (acpTabbedRef).
      const acp = acpTabs.find((a) => a.id === ref.id)
      acpTabbedRef.current.add(ref.id)
      dropAcpTab(ref.id, tabId)
      if (acp && canEndAcp(acp.lifecycle))
        void closeAcpSession(localAcpCall(acp.route), acp.id).then((failed) => failed !== null && console.warn('ACP session close: the session was not ended', failed))
      return
    }
    if (isAgentTerminalId(ref.id)) {
      // An agent terminal session's tab closes as a Claude or Codex terminal tab closes at c102087c (closeSession; G5, round
      // 3, as G1 for a chat tab): the tab goes at once and the session ends in the background. A refusal, or a Host that
      // cannot be reached, is logged and costs the tab nothing; a session left running comes back as a background tab at
      // the next start. One ending already (its End session pressed) is not stopped again. The stop goes whatever the tab
      // last heard of the session (round 3 fix round, H8), as closeSession always kills: one the Host still holds is not
      // brought back as a background tab by its next pty (agentTerminal:created).
      const agent = agentTabsRef.current.find((a) => a.sessionId === ref.id)
      dropAgentTab(ref.id, tabId)
      if (agent && !agentEnding.current.has(ref.id))
        void closeAgentTerminal(localAcpCall(agent.route), agent).then((failed) => failed !== null && console.warn('agent terminal close: the session was not ended', failed))
      return
    }
    closeSession(ref.id)
  }
  // Ctrl+W 가 이 함수를 타도록 — 위 selectWorkbenchTabRef 와 같은 자리, 같은 이유다
  closeWorkbenchTabRef.current = closeWorkbenchTab

  // Adjusting open tabs after a file operation. A watcher event does not say 'what became what', so the
  // renderer adjusts them itself right after the operation succeeds. A tab id is literally
  // `file:${path}`, so the buffer map's key moves with it.
  const handlePathRenamed = (from: string, to: string): void => {
    // A media tab under the path follows too, as a file tab does (final review of the explorer opening media, I1). The
    // new path is admitted first, or the viewer could not load it; the tab keeps its place and its reload nonce.
    for (const old of mediaTabsUnder(layoutRef.current, from)) {
      const moved = rebasePath(old, from, to)
      // A name that is no longer a video's or an image's leaves the viewer nothing to show: that tab closes
      if (mediaKindOf(moved) === null) {
        dropTabFromTree(mediaTab(old))
        setMediaNonces(({ [mediaTab(old)]: _n, ...rest }) => rest)
        continue
      }
      void window.api.files.admitMedia(moved).then((r) => {
        const next = r?.path ?? moved
        setLayout((cur) => (cur && groupOfTab(cur, mediaTab(old)) ? replaceTabId(cur, mediaTab(old), mediaTab(next)) : cur))
        setMediaNonces((prev) => {
          if (!(mediaTab(old) in prev)) return prev
          const { [mediaTab(old)]: nonce, ...rest } = prev
          return { ...rest, [mediaTab(next)]: nonce }
        })
      })
    }
    const affected = fileTabsRef.current.filter((t) => isSubPath(from, t.path))
    if (affected.length === 0) return
    const remap = new Map(affected.map((t) => [t.id, `file:${rebasePath(t.path, from, to)}`]))
    setFileTabs((prev) =>
      prev.map((t) => {
        const nid = remap.get(t.id)
        if (!nid) return t
        const npath = nid.slice('file:'.length)
        return { id: nid, path: npath, title: npath.split(/[\\/]/).pop() || npath, projectRoot: t.projectRoot }
      })
    )
    setFileBuffers((prev) => {
      const next: typeof prev = {}
      for (const [k, v] of Object.entries(prev)) next[remap.get(k) ?? k] = v
      return next
    })
    // mdModes도 같은 모양으로 옮긴다 — 옮기지 않으면 이 탭의 모드가 사라져(openFile이 세운 "모든
    // 마크다운 탭은 mdModes 항목을 가진다"는 불변식이 깨짐) 다음 렌더가 `?? defaultMdMode()`로
    // 떨어지고, 방금까지 split/editor였던 탭이 이름만 바뀌었을 뿐인데 모드가 리셋된 것처럼 보인다
    setMdModes((prev) => {
      const next: typeof prev = {}
      for (const [k, v] of Object.entries(prev)) next[remap.get(k) ?? k] = v
      return next
    })
    // A reveal in flight for this tab (a link click's read window) must move with it too — otherwise
    // it is keyed to an id nothing will ever hold again and just sits there unfired.
    setPendingReveal((prev) => {
      const next: typeof prev = {}
      for (const [k, v] of Object.entries(prev)) next[remap.get(k) ?? k] = v
      return next
    })
    // 트리에도 같은 id가 들어 있으므로 함께 갈아끼운다 — 위치·순서·활성 여부가 그대로 유지된다
    // (계정 롤링이 세션 id를 바꿀 때 쓰는 것과 같은 함수). 세션 탭은 remap에 없으므로 건드려지지 않는다
    setLayout((cur) => {
      if (!cur) return cur
      let next = cur
      for (const [from, to] of remap) if (groupOfTab(next, from)) next = replaceTabId(next, from, to)
      return next
    })
  }

  const handlePathDeleted = (deleted: string[]): void => {
    // A media tab of a deleted file goes, as a file tab does (final review of the explorer opening media, I1); it has
    // nothing unsaved to ask about.
    for (const gone of deleted.flatMap((d) => mediaTabsUnder(layoutRef.current, d))) {
      dropTabFromTree(mediaTab(gone))
      setMediaNonces((prev) => {
        if (!(mediaTab(gone) in prev)) return prev
        const { [mediaTab(gone)]: _dropped, ...rest } = prev
        return rest
      })
    }
    // Closes that tab and anything below it. Dirty tabs are confirmed individually by closeFileTab — if
    // the user chooses to keep one, that tab stays along with a 'this file was deleted' banner (from the
    // watcher's unlink). Why they are awaited sequentially: confirmModal returns false immediately when
    // a modal is already open, so calling them in parallel would close the second and later dirty tabs
    // without asking.
    const affected = fileTabsRef.current.filter((t) =>
      deleted.some((d) => isSubPath(d, t.path))
    )
    if (affected.length === 0) return
    void (async () => {
      for (const t of affected) await closeFileTab(t.id)
    })()
  }

  // Subscribing to external changes: only change/add on the paths of open buffers are handled.
  // classifyExternalChange separates our own save (ignore), unmodified (reload), and mid-edit (a
  // conflict banner).
  // The same event also invalidates MarkdownPreview's local-image cache — unconditionally, ahead of the
  // open-buffer check below, since a referenced image is almost never itself an open file tab. A miss is
  // cheap (invalidateImageCache's own comment), so nothing here needs to guess whether c.path is actually
  // an image before calling it.
  useEffect(() => {
    const onChange = (c: FileChange): void => {
      if (c.kind === 'add' || c.kind === 'change' || c.kind === 'unlink') invalidateImageCache(c.path)
      // The language servers read the file from disk again, or hear it changed or went, open in a tab or not (Phase 3
      // Part 3; final review I3: pyright watches nothing itself)
      if (c.kind === 'add' || c.kind === 'change') void window.api.lsp.saved([c.path]).catch(() => {})
      else if (c.kind === 'unlink') void window.api.lsp.saved([], [c.path]).catch(() => {})
      const id = `file:${c.path}`
      const buf = fileBuffersRef.current[id]
      if (!buf) return
      if (c.kind === 'unlink') {
        setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], error: t('files.editor.deletedExternally') } } : prev))
        return
      }
      if (c.kind !== 'change' && c.kind !== 'add') return
      void window.api.files.read(c.path).then(
        (d) => {
          // What is typed but not yet sent counts as edited: a reload must not take it (second pass R2-1).
          flushPendingEdits()
          const b = fileBuffersRef.current[id]
          if (!b) return
          const verdict = classifyExternalChange(toLf(d.content), b.savedContent, b.content !== b.savedContent && !b.readOnly)
          if (verdict === 'ignore') {
            // Clears a lingering 'deleted' notice when the file was deleted and recreated (disk === savedContent)
            if (b.error) setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], error: null } } : prev))
            return
          }
          if (verdict === 'reload')
            setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], content: toLf(d.content), savedContent: toLf(d.content), eol: detectEol(d.content), readOnly: d.truncated || d.binary, conflict: false, error: d.binary ? t('files.editor.binaryUnsupported') : null } } : prev))
          else setFileBuffers((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], conflict: true, error: null } } : prev))
        },
        () => {
          // A failed re-read (permissions, a race) is quietly ignored — the next event retries
        }
      )
    }
    // One message per watcher window; each path appears once in it, with its latest kind (core/files/changeBatch.ts)
    const off = onFileChanges((batch) => {
      for (const c of batch.changes) onChange(c)
    })
    return off
  }, [])

  // Fully closing the explorer: the header ✕. Returns to session mode, clearing the file tabs, and
  // unpins the explorer's folder so it follows the tab again when it opens (the rail's toggle keeps the pin)
  const closeExplorer = async (): Promise<void> => {
    // The header ✕ means a full close. With dirty tabs, confirm once and then clear the file tabs and buffers too
    flushPendingEdits()
    const hasDirty = fileTabsRef.current.some((t) => {
      const b = fileBuffersRef.current[t.id]
      return b && !b.readOnly && b.content !== b.savedContent
    })
    if (
      hasDirty &&
      !(await confirmModal({
        title: t('files.unsaved.title'),
        body: t('explorer.closeConfirm.body'),
        confirmLabel: t('common.close')
      }))
    )
      return
    setExplorerOpen(false)
    // 탐색기의 상태를 다 버리는 곳이라 고정도 푼다(저장소와 함께). 확인을 기다리던 메뉴 선택도 버린다 — 닫은 뒤에 늦게 온
    // 답이 다시 고정하지 않도록
    dropExplorerCheck()
    followExplorerTab()
    // 트리에 들어 있는 파일 탭도 함께 뺀다 — 남겨 두면 파일이 없는데 탭만 남는다. 하나씩 빼는 것은
    // removeTab이 빈 그룹 정리와 다음 활성 탭 선택까지 맡고 있기 때문이다
    let nextLayout = layoutRef.current
    for (const tab of fileTabsRef.current)
      if (nextLayout && groupOfTab(nextLayout, tab.id)) nextLayout = removeTab(nextLayout, tab.id)
    const p = activePaneIdRef.current
    const nextPane = nextLayout ? (p && leafOf(nextLayout, p) ? p : firstLeaf(nextLayout).id) : null
    setActivePaneId(nextPane)
    setLayout(nextLayout)
    fileTabsRef.current = []
    setFileTabs([])
    setFileBuffers({})
    setMdModes({})
    setPendingReveal({})
    explorerTreesRef.current.clear()
    explorerClipboardRef.current = null
    // This is the point where the explorer is abandoned entirely, so the undo journal and the per-file
    // EditorState cache are cleared as well — unlike the tree snapshot, no screen remains to reuse them
    // (that is the difference from a plain toggleExplorer). Left behind, the journal would let Ctrl+Z
    // undo operations that are not on screen the next time the explorer opens (possibly on a different
    // project), and the cache would hold every document and undo history of every file ever opened for
    // the lifetime of the process (drop is per file tab, and no tab is left to close).
    explorerUndoRef.current = []
    editorCacheRef.current.clear()
  }

  // 탐색기 토글 — 파일 탭과 루트별 펼침 상태는 그대로 유지된다
  /** 탐색기를 켤 때는 사이드바도 함께 편다. 레일의 탐색기 버튼과 같은 규칙이다 — 켰는데 사이드바가
   *  접혀 있으면 파일 트리가 어디에도 나타나지 않는다.
   *
   *  사이드바의 표시 여부는 sidebarOpen 하나가 정한다. 예전에는 sidebarOpen || explorerOpen 이라
   *  탐색기가 켜져 있는 동안 사이드바 토글이 아무 반응도 없었다 — OR 가 언제나 참이었기 때문이다. */
  /** The rail's three view toggles, all one rule now (core/ui/sidebar.ts). Pressing the view that is
   *  showing collapses the sidebar with it; pressing any other shows that one instead, unfolding the
   *  sidebar if it was collapsed.
   *
   *  **Why the flags are read from refs, not from the render values.** These run from the keydown
   *  listener, which is registered once and closes over the first render — reading `explorerOpen`
   *  there would compute the next state from a value frozen at mount, so a shortcut would only ever
   *  open a view and never close it.
   *
   *  The next state is computed once, outside every updater: a setState updater can be invoked twice
   *  under StrictMode, and this file's rule is that no updater calls another setState. */
  const toggleSidebar = (view: SidebarView): void => {
    const next = toggleSidebarView(
      {
        open: sidebarOpenRef.current,
        explorer: explorerOpenRef.current,
        jobs: jobsOpenRef.current,
        understanding: hiwOpenRef.current,
        plugin: pluginSidebarRef.current,
        pluginOffered: pluginOfferedRef.current
      },
      view
    )
    setSidebarOpen(next.open)
    setExplorerOpen(next.explorer)
    setJobsOpen(next.jobs)
    setHiwOpen(next.understanding)
    setPluginSidebar(next.plugin ?? null)
  }
  /** Shows the explorer whatever the sidebar showed: a folder link's reveal needs it open, never toggled shut. */
  const showExplorer = (): void => {
    setSidebarOpen(true)
    setExplorerOpen(true)
    setJobsOpen(false)
    setHiwOpen(false)
    setPluginSidebar(null)
  }
  /** Shows the Jobs view whatever the sidebar showed: a finding's Job or Run opens there, never toggled shut. */
  const showJobs = (): void => {
    setSidebarOpen(true)
    setExplorerOpen(false)
    setJobsOpen(true)
    setHiwOpen(false)
    setPluginSidebar(null)
  }
  const toggleSessions = (): void => toggleSidebar('sessions')
  const toggleExplorer = (): void => toggleSidebar('explorer')
  const toggleJobs = (): void => toggleSidebar('jobs')
  const toggleHiw = (): void => toggleSidebar('understanding')

  // A setState updater can be invoked twice under StrictMode (in development), so setActivePaneId and
  // createGroup are never called inside the setLayout callback — the current values are read from refs
  // to compute the next ones, then setLayout and setActivePaneId are each called once.
  const closeSession = (id: string): void => {
    // State cleanup runs synchronously first — with no await boundary there is no stale closure
    sessionBus.discard(id)
    const rest = sessionsRef.current.filter((s) => s.id !== id)
    setSessions(rest)
    const cur = layoutRef.current
    if (cur) {
      // The session's mirror tab goes with it (fix round 1): left behind, it would name a gone session.
      const next = removeAppTab(removeTab(cur, sessionTab(id)), id)
      if (next) {
        // If the active group is gone, focus moves to the first remaining group
        const p = activePaneIdRef.current
        setActivePaneId(p && leafOf(next, p) ? p : firstLeaf(next).id)
        setLayout(next)
      } else {
        // Under invariant 1, null means "not a single tab is left in the tree" — that is, there are no
        // sessions. The old model had "sessions outside a pane" and needed a fallback group.
        setActivePaneId(null)
        setLayout(null)
      }
    }
    // kill is best-effort in the background — the tab cleanup is already done even if it fails (the same trade-off as before)
    void window.api.sessions.kill(id).catch(() => {})
  }

  /** Splits the active group and moves tabId into the new one. Past the cap, only a toast.
   *  The tab id goes straight to the tree, so a file tab splits exactly as a session tab does. */
  const splitActive = (dir: PaneDir, placeBefore: boolean, tabId: string): void => {
    const cur = layoutRef.current
    if (!cur) {
      const g = createGroup(tabId)
      setLayout(g)
      setActivePaneId(g.id)
      return
    }
    if (countLeaves(cur) >= MAX_PANES) {
      toast.info(t('session.pane.maxReached'))
      return
    }
    const target = (activePaneIdRef.current && leafOf(cur, activePaneIdRef.current)) || firstLeaf(cur)
    const res = splitAndMove(cur, tabId, target.id, dir, placeBefore)
    // null means the group had only one tab — splitting would change nothing. Not a failure, so no toast either
    if (!res) return
    setLayout(res.root)
    setActivePaneId(res.paneId)
  }

  /** A drop aimed at a specific group's body (coming from PaneGrid). The tab id arrives as it is and goes
   *  straight to the tree, so which kind it is does not matter here.
   *  An edge means Split and Move; the centre means Move To Group. */
  const dropOnPane = (paneId: string, zone: DropZone, tabId: string): void => {
    const cur = layoutRef.current
    if (!cur) return
    if (zone === 'center') {
      // Already in that group means nothing happens — moving onto itself is meaningless rather than a failure
      if (groupOfTab(cur, tabId)?.id === paneId) {
        setActivePaneId(paneId)
        return
      }
      const next = moveTab(cur, tabId, paneId)
      if (!next) return
      setLayout(next)
      setActivePaneId(paneId)
      return
    }
    if (countLeaves(cur) >= MAX_PANES) {
      toast.info(t('session.pane.maxReached'))
      return
    }
    const dir: PaneDir = zone === 'left' || zone === 'right' ? 'row' : 'col'
    const before = zone === 'left' || zone === 'up'
    const res = splitAndMove(cur, tabId, paneId, dir, before)
    if (!res) return
    setLayout(res.root)
    setActivePaneId(res.paneId)
  }

  // Either CLI is enough to work with the app — someone who only uses Codex has no reason to install
  // Claude Code. Which of the two an individual session needs depends on its account's provider, and
  // that call belongs to the new-session dialog, which knows the account.
  //
  // Installation, not runnability. This used to read `cli` (a `--version` run in the app's own working
  // directory), which made a CLI that a toolchain manager refuses to run *there* look like a CLI that
  // is not on the machine: the + button went dead and no folder could be picked to prove otherwise.
  // That is the same mistake the new-session dialog's Start gate was caught making, one screen up.
  const anyCliInstalled = cliInstalled?.claude === true || cliInstalled?.codex === true
  // Whether a registration New Session can pick is there, asked at once and beside the machine's Claude and Codex answer, so
  // a person whose only agent is Antigravity or OpenCode is let in without waiting for the startup search (agents screen
  // design 4.4). pickableAtOnce asks main's memory as it stands (agentAccounts.peek, ruling R17), not loadAgentPickData,
  // which first awaits agentAccounts.state() and so that search: an absolute command answers by its file, and a bare preset
  // name, not found until the search found it, leaves the answer to the search.
  useEffect(() => {
    let alive = true
    void pickableAtOnce(window.api).then((now) => {
      if (alive) setAgentEntry((e) => ({ ...e, pickableNow: now }))
    })
    return () => {
      alive = false
    }
  }, [])
  // Whether a remote is paired: its agents are the ones a person with none here works with (remote verification design F5).
  // Read once, from this computer's own list; nothing is asked of a remote
  useEffect(() => {
    let alive = true
    void window.api.remote.list().then(
      (list) => {
        if (alive) setAgentEntry((e) => ({ ...e, paired: list.length > 0 }))
      },
      () => {
        if (alive) setAgentEntry((e) => ({ ...e, paired: false }))
      }
    )
    return () => {
      alive = false
    }
  }, [])
  // Claude and Codex both missing and nothing to pick at once: wait for the startup search, which finds Antigravity and
  // registers OpenCode when it finds it, and read again. loadAgentPickData awaits agentAccounts.state(), which awaits that
  // search, before it reads the registrations. Meanwhile the gate draws one line, not a screen the answer could take away.
  useEffect(() => {
    if (!cliInstalled || cliInstalled.claude || cliInstalled.codex || agentEntry.pickableNow !== false || agentEntry.searchDone) return
    let alive = true
    void loadAgentPickData(window.api).then(
      (d) => {
        if (alive) setAgentEntry((e) => ({ ...e, searchDone: true, pickableAfter: hasAgentToUse(d.regs, d.detection) }))
      },
      () => {
        if (alive) setAgentEntry((e) => ({ ...e, searchDone: true }))
      }
    )
    return () => {
      alive = false
    }
  }, [cliInstalled, agentEntry.pickableNow, agentEntry.searchDone])
  // The gate's answer opens New Session too: the + button and the empty pane's start, for a person with no Claude or Codex
  const agentsPickable = agentEntry.pickableNow === true || agentEntry.pickableAfter

  // The first time the workbench has a session tab while the flag says none was ever made: every way a session tab appears
  // lands here (hasSessionTab), and a file, preview or git tab opened first does not end the guide. Never written when the
  // flag is already true. A failed write is left: the next start reads the flag still false and shows the guide again.
  useEffect(() => {
    if (firstSessionMade !== false || !hasSessionTab(layout)) return
    setFirstSessionMade(true)
    void window.api.settings.markFirstSessionMade().catch(() => {})
  }, [firstSessionMade, layout])
  // The guide's agents, read while the guide can show and the Host is connected, again when Settings closes (an account or
  // agent may have been added) and each time the Host connects. On a new install's first start the Host is still starting,
  // so a read then would fail with nothing to run it again; a read that fails is retried at the next connect.
  // readGuideAgents reads main's data before the Host's list (its comment says why).
  const hostConnected = hostStatus?.connected === true
  useEffect(() => {
    if (firstSessionMade !== false || layout || showSettings || !hostConnected) return
    let alive = true
    void readGuideAgents(window.api).then((agents) => {
      if (alive && agents !== null) setGuideAgents(agents)
    })
    return () => {
      alive = false
    }
  }, [firstSessionMade, layout, showSettings, hostConnected])

  /** A group's + button — moves the active group there first so the new session becomes that group's tab.
   *  spawn's placement reads activePaneIdRef, so this one line is enough. */
  // ... or a paired Runtime to start one on: a controller with no CLI of its own still starts remote sessions. Read at
  // the call: the paired list is state declared further down.
  const canStart = (): boolean => canStartSession({ cliInstalled: anyCliInstalled, pairedRuntimes: pairedRuntimes.length, agents: agentsPickable })
  const newInGroup = (paneId: string): void => {
    setActivePaneId(paneId)
    if (canStart()) setShowNew(true)
  }

  /** A drop on the tab bar — reorder within the same group, or move to that position in another group */
  const dropTabInGroup = (paneId: string, tabId: string, insertBefore: number): void => {
    const cur = layoutRef.current
    if (!cur) return
    const next = moveTab(cur, tabId, paneId, insertBefore)
    if (!next) return
    setActivePaneId(paneId)
    setLayout(next)
  }

  /** Removes that group and merges its tabs into a sibling (IntelliJ's Unsplit). Sessions are not killed.
   *  As with closeSession, it computes from refs without side effects and then calls the two setStates separately. */
  const unsplitPane = (paneId: string): void => {
    const cur = layoutRef.current
    if (!cur) return
    // The group is captured before it is removed — once gone, g.activeTabId is the only way to
    // trace where its tabs were absorbed
    const g = leafOf(cur, paneId)
    const next = unsplit(cur, paneId)
    if (next === cur) return // unsplit — there is no sibling to merge into
    // firstLeaf(next) is the first group of the *whole* tree — unlike closeSession (where the vanished
    // group itself is gone and any group will do), here we have to land on the sibling that absorbed
    // g's tabs. Otherwise, unsplitting G1 in G0 | (G1 / G2) bounces focus to G0 on the left instead of
    // to G2, which absorbed them.
    setActivePaneId((g && groupOfTab(next, g.activeTabId)?.id) ?? firstLeaf(next).id)
    setLayout(next)
  }

  const restart = (old: SessionInfo): void => {
    // A restarted session inherits the tab position the old one held — it neither steals the active
    // group nor leaves a tab pointing at a dead session id
    setSessions((prev) => prev.filter((s) => s.id !== old.id))
    // Task 7 review carry-over: without `kind`, a restarted chat session spawned as a plain terminal
    // one instead — `spawn`'s default. `resumeThreadId` is the thread to pick the conversation back
    // up on; it is omitted (not sent as undefined-but-present) for a session that never reached
    // `ready` and so never got one, the same as any other resume path in this file.
    void spawn({
      accountIds: [old.accountId],
      cwd: old.cwd,
      saveDefault: false,
      slackNotify: old.slackNotify,
      bypassPermissions: old.bypassPermissions,
      // The session's agent profile: its MCP servers again; the bypass above is what the profile resolved to and wins
      ...(old.agentProfileId !== undefined ? { agentProfileId: old.agentProfileId } : {}),
      replacesSessionId: old.id,
      kind: old.kind,
      ...(sessionKindOf(old) === 'chat' && old.threadId !== undefined ? { resumeThreadId: old.threadId } : {})
    })
  }

  const resumeFromHistory = (
    entry: HistoryEntry,
    cwd: string,
    opts: {
      accountIds: string[]
      // Optional (rather than mirroring ResumeDialog's own required onConfirm field) so this keeps
      // typechecking as HistoryBrowser's own onResume prop — untouched by this task — is still declared
      // without it; the dialog always sends one in practice.
      kind?: SessionKind
      roll: boolean
      rollPrompt?: string
      slackNotify: boolean
      /** Left out when the resume carries a profile, which then decides it (spawnPermission) */
      bypassPermissions?: boolean
      schedule?: ScheduleConfig
      /** The profile the resume carries, decided once by ResumeDialog (an open tab's, else the recorded one): its MCP
       *  servers come back and its permission decides */
      agentProfileId?: string
      /** Another kind's account picked (release step 7, Task 6): the conversation is continued, not resumed */
      continueFrom?: { entryId: string }
    }
  ): void => {
    // Another kind's account (ruling 7): a new conversation briefed by this one's continue memo, so neither the transcript
    // nor a resume id goes with it (main's continueSpawn would drop them anyway)
    if (opts.continueFrom !== undefined) {
      void spawn({
        accountIds: opts.accountIds,
        cwd,
        saveDefault: false,
        kind: opts.kind,
        continueFrom: opts.continueFrom,
        roll: opts.roll,
        rollPrompt: opts.rollPrompt,
        slackNotify: opts.slackNotify,
        bypassPermissions: opts.bypassPermissions,
        ...(opts.agentProfileId !== undefined ? { agentProfileId: opts.agentProfileId } : {}),
        schedule: opts.schedule
      })
      return
    }
    void spawn({
      // Resume under the selected account — the original account resumes as-is, a different one has the
      // transcript copied by ipc. With rolling on, the chain the modal computed follows [0].
      accountIds: opts.accountIds,
      cwd,
      saveDefault: false,
      kind: opts.kind,
      // The file goes with either kind: resuming under another account copies it into that account's
      // folder first, and the CLI reads the conversation from there whichever way it is driven
      // (spec §8.4). Only the name of the conversation differs — a chat resume gives the protocol
      // thread id the history entry carries as sessionId (chat-sessions design §6.5), a terminal one
      // the pty session id.
      resumeTranscriptPath: entry.filePath,
      ...(opts.kind === 'chat'
        ? { resumeThreadId: entry.sessionId }
        : { resumeSessionId: entry.sessionId }),
      roll: opts.roll,
      rollPrompt: opts.rollPrompt,
      slackNotify: opts.slackNotify,
      bypassPermissions: opts.bypassPermissions,
      ...(opts.agentProfileId !== undefined ? { agentProfileId: opts.agentProfileId } : {}),
      schedule: opts.schedule
    })
  }

  // 마지막으로 활성이었던 세션. 그 세션이 이미 닫혔으면 find가 못 찾아 null이 되므로 별도의 청소가 없다
  const active = sessions.find((s) => s.id === (activeSessionId ?? lastSessionIdRef.current)) ?? null
  const runningCount = sessions.filter((s) => s.status === 'running').length
  runningCountRef.current = runningCount // the toast's install button has to see the value at click time
  // A check round trip is around 350ms, so watching only the real state would make 'Checking…' invisible
  const updateChecking = showChecking(update?.state, checkClickedAt, Date.now())

  const dirtyIds = new Set(
    fileTabs.filter((t) => { const b = fileBuffers[t.id]; return b && !b.readOnly && b.content !== b.savedContent }).map((t) => t.id)
  )
  // What main asks about before the app quits (main/quitGuard.ts): this computer's files and a server's, not saved, and
  // whether an editor still holds typed text back (it reaches the buffers up to a second late: final review m3). Both go
  // after the same render, the count first, so "no longer editing" never reaches main ahead of the count it ended in.
  const unsavedCount =
    dirtyIds.size + serverFileTabs.filter((f) => serverBuffers[f.id] !== undefined && isServerDirty(serverBuffers[f.id])).length
  const [editsPending, setEditsPending] = useState(false)
  useEffect(() => watchPendingEdits(setEditsPending), [])
  useEffect(() => {
    window.api.app.setUnsaved(unsavedCount)
    window.api.app.setEditing(editsPending)
  }, [unsavedCount, editsPending])

  // Project Run/Stop: run configurations, the active run, the list of all active runs, and whether the panel is open
  const [runConfigs, setRunConfigs] = useState<RunConfig[]>([])
  // Read by the run:status subscription, which is registered once — same reason as closeWorkbenchTabRef
  // Runs whose address has already been offered — the toast is a one-time hint, not a repeat on
  // every status change the run goes through.
  const previewOfferedRef = useRef(new Set<string>())
  const runConfigsRef = useRef(runConfigs)
  runConfigsRef.current = runConfigs
  const [runSelectedId, setRunSelectedId] = useState<string | null>(null)
  /** 프로젝트 경로 → 그 프로젝트에서 고른 실행 구성. 선택은 프로젝트마다 따로 기억해야 한다.
   *
   *  씨앗 구성의 id 는 스크립트 이름에서 만들어져(`seed:npm:dev`) 프로젝트를 담지 않는다. 그래서
   *  "이전 선택이 새 목록에도 있으면 유지" 로는 프로젝트가 바뀐 것을 아예 감지하지 못한다 — A 에서
   *  고른 `seed:npm:dev` 는 dev 스크립트가 있는 B 에서도 멀쩡히 유효해서, B 가 조용히 A 의 선택을
   *  물려받는다. npm 프로젝트끼리 dev·build·start·test 가 겹치는 것은 예외가 아니라 보통이다.
   *
   *  state 가 아니라 ref 인 이유: 이 값이 바뀐다고 다시 그릴 것이 없다. 화면에 나가는 것은
   *  runSelectedId 이고, 이건 그 값을 프로젝트별로 되찾기 위한 기억일 뿐이다. state 로 두면 아래
   *  프로젝트 전환 효과의 의존성에 들어가 선택할 때마다 목록을 다시 불러오게 된다. */
  const runSelectedByProject = useRef<Record<string, string>>({})
  /** 선택을 화면과 기억에 함께 적는다. 한쪽만 적으면 다음에 그 프로젝트로 돌아왔을 때 어긋난다. */
  const applyRunSelection = (projectPath: string | null, id: string | null): void => {
    setRunSelectedId(id)
    if (!projectPath) return
    if (id) runSelectedByProject.current[projectPath] = id
    else delete runSelectedByProject.current[projectPath]
  }
  /** The current project's runs, finished ones included, in seat order — the Run tab's list. Kept in step
   *  by run:status events through upsertRun (core/run/instances.ts), and reloaded whole from run.list on
   *  a project switch. */
  const [runs, setRuns] = useState<RunStatus[]>([])
  /** The run whose console the Run tab shows. Starting a run selects it. */
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [activeRuns, setActiveRuns] = useState<RunStatus[]>([])
  const [runPanelOpen, setRunPanelOpen] = useState(() => savedAtStart?.panels.bottom.open ?? false)
  // Project terminals. They share the bottom panel with the Run tab.
  const [terminals, setTerminals] = useState<TerminalBuffer[]>([])
  const [bottomTab, setBottomTab] = useState<string>(() => savedAtStart?.panels.bottom.tab ?? 'run') // 'run' | 'kube' | 'problems' | terminalId | log tab id
  /** The cluster view restored on screen at start (spec W3, final review I5): like a held cluster object tab, it reads
   *  nothing (no kubectl, no credential plugin) until the person asks for it: its Load button, the Kubernetes tab, the
   *  rail icon, or a preset that shows it. */
  const [kubeHeld, setKubeHeld] = useState(() => savedAtStart?.panels.bottom.open === true && savedAtStart.panels.bottom.tab === 'kube')
  /** The window's layout as a record (spec W3, core/panes/savedLayout.ts), from this render's values. An agent's
   *  preview tab is left without its info, so it does not come back: it belongs to its session. */
  const layoutRecordRef = useRef(() => toSaved(null, null, { sidebar: { open: true, view: 'sessions' }, bottom: { open: false, tab: 'run' } }, { files: {}, records: {}, browsers: {}, plugins: {} }))
  layoutRecordRef.current = () =>
    toSaved(
      layoutRef.current,
      activePaneIdRef.current,
      {
        sidebar: {
          open: sidebarOpen,
          view: explorerOpen ? 'explorer' : jobsOpen ? 'jobs' : hiwOpen ? 'understanding' : pluginSidebar !== null ? pluginSidebarView(pluginSidebar) : 'sessions'
        },
        bottom: { open: runPanelOpen, tab: asBottomTab(bottomTab) }
      },
      {
        files: Object.fromEntries(fileTabs.map((f) => [f.id, { path: f.path, projectRoot: f.projectRoot }])),
        records: Object.fromEntries(recordTabs.map((r) => [r.id, { recordId: r.recordId, title: r.title, projectRoot: r.projectRoot }])),
        browsers: Object.fromEntries(
          browserTabs
            .filter((b) => !b.agentSessionId)
            .map((b) => [b.id, savedBrowserOf(b)])
        ),
        plugins: Object.fromEntries(pluginTabs.map((p) => [p.id, savedPluginTab(p)])),
        remoteFiles: Object.fromEntries(serverFileTabs.map((f) => [f.id, { runtimeName: f.runtimeName, projectName: f.projectName, serverPath: f.serverPath }])),
        acp: savedAcpTabs(acpTabs),
        agentTerminals: savedAgentTerminalTabs(agentTabs)
      }
    )
  // What the layout records of the agent tabs, apart from their state (which changes with every push and is not recorded):
  // the terminal tabs', and the ACP chat tabs' too, so a name given one (release step 7) is written as a terminal tab's is
  const savedAgentKey = JSON.stringify(savedAgentTerminalTabs(agentTabs)) + JSON.stringify(savedAcpTabs(acpTabs))
  // Written a moment after the last change, only once the restore has run (layoutRestoredRef) and only while layout
  // memory is on. Turning it on saves the screen as it is then.
  useEffect(() => {
    if (!layoutRestoredRef.current || workspaceFeaturesRef.current?.layoutMemory !== true) return
    const timer = setTimeout(() => {
      if (workspaceFeaturesRef.current?.layoutMemory === true) writeLayout(layoutRecordRef.current())
    }, 300)
    return () => clearTimeout(timer)
  }, [workspaceFeatures?.layoutMemory, layout, activePaneId, sidebarOpen, explorerOpen, jobsOpen, hiwOpen, pluginSidebar, runPanelOpen, bottomTab, fileTabs, serverFileTabs, recordTabs, browserTabs, pluginTabs, savedAgentKey])
  // ...and at once when the window goes, so a change in the last 300 ms is not lost
  useEffect(() => {
    const flush = (): void => {
      if (layoutRestoredRef.current && workspaceFeaturesRef.current?.layoutMemory === true) writeLayout(layoutRecordRef.current())
    }
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])
  /** Pods' logs tabs in the bottom panel (spec 4.8), opened from the cluster view. */
  const [logTabs, setLogTabs] = useState<KubeLogTab[]>([])
  /** Each logs tab's own element, which its view renders into for the tab's life (see the portals after BottomPanel):
   *  made the first time the tab is drawn, dropped when it closes. */
  const logHosts = useRef(new Map<string, HTMLElement>())
  const logHostOf = (id: string): HTMLElement => {
    let host = logHosts.current.get(id)
    if (host === undefined) {
      host = document.createElement('div')
      host.className = 'kube-logs-host'
      logHosts.current.set(id, host)
    }
    return host
  }
  /** Shells into containers, after the logs tabs (spec 4.8), opened from the cluster view. */
  const [shellTabs, setShellTabs] = useState<KubeShellTab[]>([])
  /** Each shell tab's own element, as `logHosts` is for the logs tabs. */
  const shellHosts = useRef(new Map<string, HTMLElement>())
  const shellHostOf = (id: string): HTMLElement => {
    let host = shellHosts.current.get(id)
    if (host === undefined) {
      host = document.createElement('div')
      host.className = 'kube-shell-host'
      shellHosts.current.set(id, host)
    }
    return host
  }
  /** The Kubernetes tab's segment: the cluster view or the operation log (spec D4). */
  const [kubeSegment, setKubeSegment] = useState<KubeSegment>('cluster')
  const [runPanelHeight, setRunPanelHeight] = useState<number>(() => {
    const v = Number(localStorage.getItem('cm.runPanelHeight'))
    return v >= 120 && v <= 800 ? v : 220
  })
  // Whether to show the Spring profile field — run.list decides from the build file bodies and sends it down
  const [runIsSpringBoot, setRunIsSpringBoot] = useState(false)
  // Whether RunTypePicker should show 'python'/'pytest' as detected — run.list decides this from the
  // project root's file list (hasPythonProject) and sends it down the same way as isSpringBoot
  const [runIsPythonProject, setRunIsPythonProject] = useState(false)
  // Whether RunTypePicker should show 'dockerfile' as detected — run.list decides this from the project
  // root's file list (hasDockerfile) and sends it down the same way as isPythonProject
  const [runHasDockerfile, setRunHasDockerfile] = useState(false)
  // The two-pane run configuration manager (Task 6). context is the assembly context run.list also
  // sends down — the manager's preview calls buildCommand(config, context) so it shows exactly what
  // run.start would run, and it starts null until the first run.list response arrives.
  const [runContext, setRunContext] = useState<RunContext | null>(null)
  /** What the Run Configurations dialog was opened against, captured once. The dialog must not follow
   *  currentProject: the active tab can change under an open modal (a desktop notification click
   *  activates that session's tab), and Apply replaces a project's whole stored list — so a dialog that
   *  read the live project could write one project's draft over another's configurations. Capturing the
   *  context too keeps a run.list failure from unmounting the dialog and discarding the draft without
   *  the confirmation the user is owed. */
  const [managerFor, setManagerFor] = useState<{
    projectPath: string
    configs: RunConfig[]
    context: RunContext
    isSpringBoot: boolean
    isPythonProject: boolean
    hasDockerfile: boolean
  } | null>(null)
  /** Which configuration the manager should open on — the toolbar menu's "Edit '<name>'…" sets this
   *  right before opening; absent, the manager falls back to its own default (the first configuration). */
  const [managerInitialSelectedId, setManagerInitialSelectedId] = useState<string | undefined>(undefined)
  /** Whether the toolbar's configuration menu (RunConfigMenu) is open. Lifted here, not local to
   *  RunToolbar, because Task 9's run.selectConfig shortcut opens it from outside the component tree. */
  const [runMenuOpen, setRunMenuOpen] = useState(false)
  // The Jobs sidebar snapshot for the open project — orch.list's initial payload, then every
  // 'orch:state' push after it (see the subscription effect below). null until orch.list first resolves.
  const [orchSnapshot, setOrchSnapshot] = useState<OrchSnapshot | null>(null)
  const orchSnapshotRef = useRef(orchSnapshot)
  orchSnapshotRef.current = orchSnapshot
  /** The project that snapshot is of, and below the Runtime and project of the remote one: for a commit after another was
   *  chosen, the last one's is still in the state. */
  const orchSnapshotFor = useRef<string | null>(null)
  // **A paired Runtime in the Jobs view** (remote runtime design Phase 6, D1.4, D1.5). Every value here is its own:
  // the remote project never becomes `currentProject`, and the remote snapshot never mixes with `orchSnapshot`, so
  // with "This computer" selected every local path, call and push is what it was.
  const [jobsRuntime, setJobsRuntime] = useState<string>(LOCAL)
  const [pairedRuntimes, setPairedRuntimes] = useState<RemoteRuntimeInfo[]>([])
  const pairedRuntimesRef = useRef(pairedRuntimes)
  pairedRuntimesRef.current = pairedRuntimes
  /** Bumped when Settings pairs or removes a Runtime: the paired list is read again (review minor). */
  const [pairedChanged, setPairedChanged] = useState(0)
  /** The Runtimes of the last paired list that was read (takeWorkspacePaired), null before one: a Runtime it lacks is
   *  gone (review M7), so its diff tabs say so and none of its records is a workspace root. A failed read changes nothing. */
  const [pairedReadIds, setPairedReadIds] = useState<ReadonlySet<string> | null>(null)
  const runtimeGone = (runtimeId: string): boolean => pairedReadIds !== null && !pairedReadIds.has(runtimeId)
  /** Which Runtime `remoteProject` is a project of: the poll never asks one Runtime for another's (review minor). */
  const [remoteProjectFor, setRemoteProjectFor] = useState<string | null>(null)
  const [remoteProjects, setRemoteProjects] = useState<Array<{ id: string; name: string | null; path: string | null }> | null>(null)
  const [remoteProject, setRemoteProject] = useState<string | null>(null)
  const [remoteSnapshot, setRemoteSnapshot] = useState<OrchSnapshot | null>(null)
  const remoteSnapshotFor = useRef<string | null>(null)
  /** What that Runtime says of work it holds back (short resources design §6), read as another computer's words. */
  const remoteHeld = useMemo(() => remoteHold(remoteSnapshot), [remoteSnapshot])
  /** Drops a remote reply whose Runtime is no longer selected, or that a newer one overtook (X1-11). */
  const replyGate = useRef(createReplyGate()).current
  const jobsRuntimeRef = useRef(jobsRuntime)
  jobsRuntimeRef.current = jobsRuntime
  /** Why the Jobs sidebar has nothing to draw, when the Host is the reason — null in the ordinary
   *  case. **Kept apart from the snapshot above, and that separation is the fix for ruling F41.** The
   *  snapshot is per project and this state deliberately substitutes an empty one whenever there is
   *  none open; a gate carried inside it was therefore erased in exactly the window that needs it —
   *  a fresh install, or any window before its first session. */
  const [orchHostGate, setOrchHostGate] = useState<OrchHostGate | null>(null)
  /** Who drives Jobs, as the Host last said it (limits L3) — null when nothing is known. With
   *  `hostStatus` it tells the Jobs sidebar why nothing moves (jobsStall). One fact about the app's
   *  Host, like the gate above, so it is not carried in the snapshot either. */
  const [hostDriver, setHostDriver] = useState<HostDriverReport | null>(null)
  /** When this window first saw the Host parked with no gate read yet (S6-11), null otherwise. A first
   *  settings read that hangs past JOBS_STALL_READING_MS then shows as "still reading" (jobsStall). */
  const [parkedSinceMs, setParkedSinceMs] = useState<number | null>(null)
  /** Bumped when that threshold comes due, so the sidebar draws again with no other change. */
  const [, setStallTick] = useState(0)
  /** 상세 창이 열려 있는 Run. null 이면 닫혀 있다.
   *
   *  **runId 만 들지 않고 프로젝트를 함께 든다.** 프로젝트가 바뀌는 커밋에서는 리셋 효과의
   *  setOpenRun(null) 이 그 렌더의 값을 바꾸지 못하므로(효과 단계다) 재조회는 옛 runId 로 한 번
   *  발사되고, 그러면 main 이 `run X does not belong to Y` 를 orchLog 에 쓴다 — 진짜 크로스 프로젝트
   *  접근 시도가 남기는 줄과 한 글자도 다르지 않아 그 로그를 감사에 쓸 수 없게 된다. 짝을 한 값으로
   *  들면 재조회가 발사 지점에서 스스로 거를 수 있다(효과 선언 순서를 바꾸는 것으로는 고쳐지지 않는다). */
  /** `runtimeId` for a paired Runtime's Run (Phase 6): `projectPath` is then that Runtime's project key, never a path here. */
  const [openRun, setOpenRun] = useState<{ projectPath: string; runId: string; runtimeId?: string } | null>(null)
  /** 그 Run 의 이벤트와 의존 그래프. null 은 아직 도착하지 않았다는 뜻이고 빈 배열과 다르다 — 모달은
   *  전자에 아무것도 그리지 않고 후자에만 빈 상태를 그린다. 읽는 효과는 currentProject 선언 아래에 있다. */
  const [detail, setDetail] = useState<RunDetailData | null>(null)
  /** 상세 창이 저널 줄을 몇 쪽까지 읽는가(stage 3 T1) — "이전 저널 기록 더 보기" 가 한 쪽씩 늘린다.
   *  runId 와 함께 든다: 다른 Run 을 열면 따로 되돌리지 않아도 1 쪽에서 시작한다. */
  const [journalPagesFor, setJournalPagesFor] = useState<{ runId: string; pages: number } | null>(null)
  /** 저널이 바빠 마지막으로 읽은 줄을 받았을 때 다시 묻는 횟수 — 바뀔 때마다 아래 효과가 상세를 다시
   *  부른다. 스냅샷이 움직이지 않는 Run 이면 그것 말고는 다시 물을 계기가 없다. */
  const [detailRetry, setDetailRetry] = useState(0)
  /** 홈 디렉터리 — 프로젝트가 없을 때 아래쪽 패널의 터미널이 열릴 자리. 프로세스 수명 동안 바뀌지
   *  않으므로 한 번만 읽는다. 도착하기 전에는 null 이고, 그동안 패널은 그려지지 않는다. */
  const [homeDir, setHomeDir] = useState<string | null>(null)
  useEffect(() => {
    void window.api.system.homeDir().then(setHomeDir, () => setHomeDir(null))
  }, [])

  /** Run 콘솔의 자리. 리사이저가 --run-panel-h 를 이 노드에 직접 쓴다 */
  const runHostRef = useRef<HTMLDivElement>(null)
  /** The bottom panel's height as drawn, which the stylesheet keeps inside the window (styles.css .run-panel), or the
   *  stored one while the panel is closed. */
  const drawnPanelHeight = (): number => {
    const panel = runHostRef.current?.querySelector('.run-panel')
    return panel ? Math.round(panel.getBoundingClientRect().height) : runPanelHeight
  }

  /** 예약을 세운다. **한 곳에 둔다** — 사이드바의 아이콘과 상세 창의 아이콘이 같은 동작이므로 확인
   *  문구도 409 의 갈래도 같아야 한다. 두 벌로 두면 한쪽만 고쳐지는 날 같은 버튼이 다른 말을 한다.
   *
   *  묻는 이유: 지금 일하는 워커가 멈추고, 멈춘 회차는 이어지지 않는다(다시 실행하면 다음 예약
   *  시각의 새 회차다). 되돌릴 수 없는 쪽은 아니지만 잃는 것이 있다.
   *
   *  409 를 문구로 가른다 — 붙잡아 둔 세션에는 "다시 해 보세요" 가 틀린 안내다(놓아 주는 것이
   *  답이다). 삭제 흐름이 같은 자리에서 같은 방식으로 가른다. */
  /** What the Job actions (lib/jobActions.ts) ask and show through. `hide` is this computer's history list, so only
   *  a local door gets it (remoteActionUi leaves it out). */
  const actionUi: ActionUi = {
    t: (key, params) => (t as (k: string, p?: Record<string, string | number>) => string)(key, params),
    confirm: (o) => confirmModal(o),
    confirmChoices: (o) => confirmModalWithChoices(o),
    error: (m) => void toast.error(m),
    hide: (paths) => {
      for (const p of paths) hiddenProjects.hide(p)
    }
  }
  const remoteActionUi: ActionUi = { t: actionUi.t, confirm: actionUi.confirm, confirmChoices: actionUi.confirmChoices, error: actionUi.error }
  const pauseScheduleRun = (runId: string): void => {
    if (jobsProject) void pauseRun(localDoor(window.api, jobsProject), runId, actionUi)
  }

  /** 세워 둔 예약을 다시 돌린다 — 칸을 걷는 것뿐이라 묻지 않는다(잃는 것이 없다). 무장은 이 순간부터
   *  다시 잡히므로 첫 회차는 **다음 예약 시각**이다(firesDue).
   *
   *  run-start 가 아니라 run-resume 다. 그쪽은 "아직 시작하지 않았다" 를 걷고 이쪽은 "세워 뒀다" 를
   *  걷는다 — 상세 창의 '실행' 과 이 '▶' 는 다른 버튼이다(Run.paused 의 주석). */
  const resumeScheduleRun = (runId: string): void => {
    if (jobsProject) void resumeRun(localDoor(window.api, jobsProject), runId, actionUi)
  }

  /** 관리자가 사라진 Run 에 코디네이터를 다시 붙인다. **`run-start` 를 다시 부른다** — 그 명령의
   *  뜻이 "이 Run 에 관리자가 있게 하라" 이고, 이미 붙어 있으면 아무것도 하지 않는다(command.ts).
   *  그래서 새 명령을 만들지 않았다.
   *
   *  `runId` 는 그 줄의 id 다: 펼치지 않은 Job 줄이면 Job 의 id(그 최신 회차를 뜻한다), 펼쳐진 회차
   *  줄이면 회차의 id 다(view.ts 의 rowFor). run-start 는 둘 다 받는다 — 한때 Job id 만 받아서
   *  예약 회차 줄과, 회차가 둘 이상인 Job 의 회차 줄에서 이 버튼이 언제나 실패했다.
   *
   *  앱이 스스로 되띄우지 않는 이유는 Run.coordinatorSessionId 의 주석에 있다 — 탭을 닫는 것은
   *  사람의 결정이고, 곧바로 다시 여는 것은 그 결정을 무시하는 일이다. 그래서 되돌리는 자리가
   *  사람의 손에 있다. */
  const restartCoordinator = (runId: string): void => {
    if (jobsProject) void restartRunCoordinator(localDoor(window.api, jobsProject), runId, actionUi)
  }

  /** 활성 탭이 말하는 루트 — 파일 탭이면 그 파일의 프로젝트, 기능 탭이면 그 기능의 프로젝트,
   *  세션 탭이면 그 세션의 cwd.
   *  탭이 없으면 null이고, 그 자리는 아래에서 stickyRoot 가 채운다.
   *
   *  히스토리와 worktree 목록에 있던 '탐색기에서 열기'는 이 규칙과 양립하지 않아 없앴다. 그 버튼들은
   *  루트를 핀으로 고정하려 했는데, 활성 탭이 언제나 이기므로 다른 프로젝트를 지정해도 화면은 보고
   *  있던 프로젝트를 계속 보여줬다 — 아무 일도 하지 않는 버튼이었다. **그 규칙은 그대로다** —
   *  stickyRoot 는 활성 탭을 이기지 않고 빈 자리만 채우므로 같은 모순이 생기지 않는다. */
  const activeTabRoot =
    (activeTab?.kind === 'file'
      ? fileTabs.find((t) => t.id === activeTabId)?.projectRoot
      : activeTab?.kind === 'record'
        ? // A record tab names its own project too. Without this branch the session lookup below
          // would search for a session by the record id and come up empty, and currentProject would
          // silently fall back to stickyRoot — so viewing A's record tab and then clicking B's session
          // tab would drop this tab from the list, with no way left to close it.
          recordTabs.find((t) => t.id === activeTabId)?.projectRoot
        : activeTab?.kind === 'browser'
          ? // A browser tab names its project the same way a file tab does. A remote preview tab names none of this
            // computer's (its projectRoot is empty): the last folder stays, and with it the panel under the page
            browserTabs.find((t) => t.id === activeTabId)?.projectRoot || undefined
          : // A plugin's panel names the project it was opened in, and none when it was opened without one
            activeTab?.kind === 'plugin'
            ? pluginTabs.find((t) => t.id === activeTabId)?.projectRoot || undefined
            : activeTab?.kind === 'app' || activeTab?.kind === 'session'
              ? // An ACP agent session's tab names its folder as a chat's does (S5 Task 11)
                (sessions.find((s) => s.id === activeTab.id)?.cwd ??
                // (the folder its calls go through, one main allows, never the session's own from its row)
                (activeTab.kind === 'session' ? acpTabs.find((a) => a.id === activeTab.id)?.route : undefined) ??
                // An agent terminal session's tab the same way (S5b Task 9)
                (activeTab.kind === 'session' ? agentTabs.find((a) => a.sessionId === activeTab.id)?.route : undefined))
              : undefined) ?? null

  /** 탭이 하나도 없을 때의 현재 프로젝트. 마운트에서 한 번 복원하고, 그 뒤로는 활성 탭이 갱신한다.
   *  영속 규칙은 lib/stickyProject.ts 에 있다(렌더러에 테스트가 없어 App.tsx 안에서는 확인할 수 없다). */
  const [stickyRoot, setStickyRoot] = useState<string | null>(null)
  useEffect(() => {
    // 저장된 값을 그대로 채택하지 않는다. 폴더가 사라졌거나 이름이 바뀌었을 수 있고, main 의 경로
    // 가드가 더는 허용하지 않을 수도 있다 — 메시지를 하나도 남기지 않은 세션의 프로젝트는
    // provider 의 JSONL 이 없어 history 에 없고, 따라서 knownProjectPaths() 에도 없다. files.list 는
    // 탐색기가 이 루트로 어차피 부르는 호출이라, 존재와 허용을 한 번에 답한다. 거부되면 키를 버린다
    // — 그러지 않으면 사이드바의 네 가지가 켤 때마다 '허용되지 않은 경로입니다'를 받는다.
    // 같은 값의 확인이 아직 나가 있으면 포커스가 또 묻지 않는다. 잠든 공유 폴더의 readdir 는 OS 가 포기할 때까지(수십 초)
    // 답하지 않고, 포커스마다 하나씩 쌓이면 main 의 파일 입출력 스레드를 다 잡아 앱의 모든 파일 호출이 멈춘다
    const probing = new Set<string>()
    const probe = (): void => {
      const stored = sticky.read()
      if (!stored || probing.has(stored)) return
      probing.add(stored)
      void window.api.files.list(stored).then(
        // 복원이 도착하기 전에 활성 탭이 정한 값이 있으면 그쪽이 이긴다 (탭이 있는 채로 시작한 경우)
        () => {
          probing.delete(stored)
          setStickyRoot((prev) => prev ?? stored)
        },
        () => {
          probing.delete(stored)
          // **메모리의 값도 함께 버린다.** 마운트에서만 확인하던 동안, 앱이 켜져 있는 사이에 폴더가
          // 사라지면 stickyRoot 는 낡은 채로 남았고 currentProject 가 그것을 가리켰다 — 그 상태에서
          // 만든 Run 은 cwd 가 없는 폴더라 워커를 띄울 때마다 실패했다(실제로 그렇게 보고됐다).
          sticky.clear()
          setStickyRoot((prev) => (prev === stored ? null : prev))
        }
      )
    }
    probe()
    // **포커스에서 다시 묻는다.** 폴더를 앱 밖에서 지우고 앱으로 돌아오는 순간이 그 계기고, IPC
    // 한 번이라 값이 싸다. 활성 탭이 루트를 말하는 동안에는 그쪽이 이기므로(currentProject) 이
    // 확인이 정하는 것은 탭이 없을 때의 기억뿐이다.
    window.addEventListener('focus', probe)
    return () => window.removeEventListener('focus', probe)
  }, [])
  // 활성 탭이 루트를 말할 때마다 그것이 다음의 기억이 된다. 탭이 사라져도(null) 지우지 않는 것이
  // 이 슬라이스의 전부다
  useEffect(() => {
    if (!activeTabRoot) return
    setStickyRoot(activeTabRoot)
    sticky.write(activeTabRoot)
  }, [activeTabRoot])

  /** 사이드바와 실행 구성이 '어느 프로젝트인가'로 읽는 값 — 활성 탭이 이기고, 없으면 마지막 기억. */
  const currentProject = activeTabRoot ?? stickyRoot
  /** The project the Jobs view shows: the open one, or another one a line of what needs the person was chosen from
   *  (IDE-04). The view, its detail and every action of theirs read this one; the tabs, the explorer, the terminals and
   *  Git stay on currentProject. It ends as the view leaves the screen or another project's tab comes to the front. */
  const [jobsPin, setJobsPin] = useState<JobsPin | null>(null)
  const jobsProject = jobsProjectOf(jobsPin, currentProject)
  useEffect(() => {
    setJobsPin((pin) => (pin !== null && (!jobsOpen || !sidebarOpen || pin.over !== currentProject) ? null : pin))
  }, [jobsOpen, sidebarOpen, currentProject])
  // Registers it, whatever view is open: a phone is offered the registered projects, and a person may never use Jobs
  useEffect(() => {
    if (currentProject) void window.api.orch.opened(currentProject).catch(() => {})
  }, [currentProject])

  /** 탐색기에 고정한 폴더(탭을 바꿔도 이 폴더를 보여준다). null 이면 탐색기는 지금 탭의 프로젝트를 따라간다.
   *  탐색기와 거기서 시작한 동작만 explorerRoot 를 읽는다 — 실행 구성·Jobs·터미널·Git 패널은 currentProject 그대로다.
   *  고정은 사람만 푼다: 지금 탭의 프로젝트와 같아져도 그대로 둔다. */
  const [explorerPin, setExplorerPin] = useState<string | null>(null)
  const explorerRoot = explorerRootOf(explorerPin, currentProject)
  const explorerRootRef = useRef(explorerRoot)
  explorerRootRef.current = explorerRoot
  /** The explorer pinned to a server project (remote workspace screens design §2.2), beside a local pin and never with
   *  one: pinning either clears the other. Read at once, since a server project is not probed on this computer. */
  const [explorerPinRemote, setExplorerPinRemote] = useState<RemoteRoot | null>(() => explorerPinStore.readRemote())

  // **The workspace root** (remote workspace screens design §2.2): what the views that read files show, a folder here or
  // a project on a paired Runtime. currentProject above stays this computer's: sessions, Jobs, agents and run seeds read it.
  /** Each paired Runtime's projects as `remote.projects` gave them: a server session tab's folder is matched against them. */
  const [serverProjects, setServerProjects] = useState<Record<string, ServerProjectRow[]>>({})
  /** The last server root a tab gave, kept while no tab gives one, across restarts, until a local tab becomes active. */
  const [heldRemote, setHeldRemote] = useState<RemoteRoot | null>(() => readHeldRemote())
  const activeRemoteSession = activeTab?.kind === 'session' ? remoteSessions.find((r) => r.key === activeTab.id) : undefined
  /** The root of a server project this app already knows by its ids: held, pinned, or in its Runtime's project list. */
  const knownRemoteRoot = (runtimeId: string, projectId: string): RemoteRoot | null => {
    if (runtimeGone(runtimeId)) return null
    const held = [heldRemote, explorerPinRemote].find((r) => r !== null && r.runtimeId === runtimeId && r.projectId === projectId)
    if (held) return held
    const row = serverProjects[runtimeId]?.find((p) => p.id === projectId)
    if (!row || row.path === null) {
      // A server file tab knows its project too, a restored one before the project list is read
      const tab = serverFileTabs.find((t) => t.runtimeId === runtimeId && t.projectId === projectId)
      if (tab) return rootOfServerTab(tab)
      const diff = serverDiffTabs.find((d) => d.root.runtimeId === runtimeId && d.root.projectId === projectId)?.root
      if (diff) return diff
      // A remote preview tab knows the project it was opened from too (remote preview design §7.2)
      const preview = browserTabs.find((b) => b.remote?.runtimeId === runtimeId && b.remote.root?.projectId === projectId)?.remote
      return preview?.root ? { kind: 'remote', runtimeId, runtimeName: preview.runtimeName, ...preview.root } : null
    }
    const runtimeName = pairedRuntimes.find((r) => r.runtimeId === runtimeId)?.name ?? runtimeId
    return { kind: 'remote', runtimeId, runtimeName, projectId, projectName: row.name ?? row.id, path: row.path }
  }
  /** The active tab's root: a local tab's as activeTabRoot gives it, a server file or diff tab's project, and a server
   *  session tab's project by its folder (none when no project holds it). */
  const activeWorkspaceRoot: WorkspaceRoot | null = (() => {
    if (activeTabRoot) return { kind: 'local', path: activeTabRoot }
    if (activeTab?.kind === 'rfile' || activeTab?.kind === 'rdiff') {
      const t = activeTab.kind === 'rfile' ? parseRemoteFileTab(activeTab.id) : parseRemoteDiffTab(activeTab.id)
      return t ? knownRemoteRoot(t.runtimeId, t.projectId) : null
    }
    // A remote video's or image's tab brings its project into view too (remote render and outputs design §7.2)
    if (activeTab?.kind === 'rmedia') {
      const m = parseRemoteMediaTab(activeTab.id)
      return m ? knownRemoteRoot(m.runtimeId, m.projectId) : null
    }
    // A remote preview tab opened from a remote project brings that project into view (remote preview design §7.2)
    if (activeTab?.kind === 'browser') {
      const remote = browserTabs.find((b) => b.id === activeTab.id)?.remote
      if (remote?.root) return knownRemoteRoot(remote.runtimeId, remote.root.projectId)
    }
    if (activeRemoteSession?.cwd) {
      const { runtimeId, cwd } = activeRemoteSession
      const runtime = pairedRuntimes.find((r) => r.runtimeId === runtimeId)
      // An older Runtime serves no files: its session keeps the workspace where it was
      if (!servesFiles(runtime)) return null
      const p = serverProjectOfCwd(cwd, serverProjects[runtimeId] ?? [], runtime?.platform)
      return p ? { kind: 'remote', runtimeId, runtimeName: runtime?.name ?? runtimeId, projectId: p.id, projectName: p.name, path: p.path } : null
    }
    return null
  })()
  const activeRootKey = activeWorkspaceRoot ? JSON.stringify(activeWorkspaceRoot) : ''
  useEffect(() => {
    const next = heldRemoteAfter(heldRemote, activeWorkspaceRoot)
    if (JSON.stringify(next) === JSON.stringify(heldRemote)) return
    writeHeldRemote(next)
    setHeldRemote(next)
    // Keyed on the root's content: the object is made again every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRootKey])
  /** A Runtime's projects, asked and kept; null when it cannot be asked now. */
  const readServerProjects = async (runtimeId: string): Promise<ServerProjectRow[] | null> => {
    const list = await window.api.remote.projects(runtimeId).catch(() => null)
    if (list) setServerProjects((m) => (JSON.stringify(m[runtimeId]) === JSON.stringify(list) ? m : { ...m, [runtimeId]: list }))
    return list
  }
  const remoteSessionRuntime = activeRemoteSession?.cwd ? activeRemoteSession.runtimeId : null
  useEffect(() => {
    if (remoteSessionRuntime !== null && serverProjects[remoteSessionRuntime] === undefined) void readServerProjects(remoteSessionRuntime)
    // readServerProjects is an IPC call and a setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteSessionRuntime])
  // A remote session's printed paths open as files of the project that holds its folder (remote render and outputs
  // design §7.8), so every Runtime with such a session has its projects read once, not only the active tab's: a session
  // in a pane beside the active one prints paths too
  const remoteSessionRuntimes = [...new Set(remoteSessions.filter((r) => r.cwd).map((r) => r.runtimeId))].sort().join('\n')
  useEffect(() => {
    for (const id of remoteSessionRuntimes === '' ? [] : remoteSessionRuntimes.split('\n')) if (serverProjects[id] === undefined) void readServerProjects(id)
    // readServerProjects is an IPC call and a setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteSessionRuntimes])
  // A remote media tab knows its project only by the ids in its tab id (a restored one has nothing else): its Runtime's
  // projects are read once, so the tab can bring the project into view
  const remoteMediaRuntime = activeTab?.kind === 'rmedia' ? (parseRemoteMediaTab(activeTab.id)?.runtimeId ?? null) : null
  useEffect(() => {
    if (remoteMediaRuntime !== null && serverProjects[remoteMediaRuntime] === undefined) void readServerProjects(remoteMediaRuntime)
    // readServerProjects is an IPC call and a setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteMediaRuntime])
  const workspaceRoot = workspaceRootOf(activeWorkspaceRoot, heldRemote, stickyRoot)
  /** What the explorer shows: its pin, local or a server project, else the workspace root. */
  const explorerWorkspaceRoot: WorkspaceRoot | null =
    explorerPin !== null ? { kind: 'local', path: explorerPin } : (explorerPinRemote ?? workspaceRoot)
  /** The explorer's server project and its source, made again only when the project changes. */
  const explorerServerRoot = explorerWorkspaceRoot?.kind === 'remote' ? explorerWorkspaceRoot : null
  const explorerServerKey = explorerServerRoot ? JSON.stringify(explorerServerRoot) : ''
  const explorerServerSource = useMemo(
    () => (explorerServerRoot ? serverSource(explorerServerRoot) : null),
    // Keyed on the root's content: the object is made again every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [explorerServerKey]
  )
  /** The workspace root's server project and its source, for quick open and text search (remote workspace screens
   *  design §2.6), made again only when the project changes. */
  const workspaceServerRoot = workspaceRoot?.kind === 'remote' ? workspaceRoot : null
  const workspaceServerKey = workspaceServerRoot ? JSON.stringify(workspaceServerRoot) : ''
  const workspaceServerSource = useMemo(
    () => (workspaceServerRoot ? serverSource(workspaceServerRoot) : null),
    // Keyed on the root's content: the object is made again every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceServerKey]
  )
  /** The workspace server's link, for the banner and the status bar (remote workspace screens design §2.8). While it is
   *  down the Runtime is asked every 10 s, so "다시 연결하는 중" is what happens: a link comes back only by an answer. */
  const workspaceServerLink = useServerLink(workspaceServerRoot?.runtimeId ?? null)
  // The status bar's warning (remote status design §7.12): while a remote project is the root, its link is usable and
  // its Astera has the overview, the Runtime is read once a minute for a disk or a memory nearly gone
  const [barWarning, setBarWarning] = useState<BarWarning | null>(null)
  const barRuntime = workspaceServerRoot?.runtimeId ?? null
  const barUsable = linkUsable(workspaceServerLink)
  const barCapable = pairedRuntimes.find((r) => r.runtimeId === barRuntime)?.capabilities?.includes(OVERVIEW_CAPABILITY) === true
  useEffect(() => {
    setBarWarning(null)
    if (barRuntime === null || !barUsable || !barCapable) return
    return watchBarWarning({
      read: () => remoteCall(barRuntime, 'runtime-overview', overviewAsk({})),
      onWarning: setBarWarning,
      hidden: () => document.hidden,
      everyMs: BAR_POLL_MS
    })
  }, [barRuntime, barUsable, barCapable])
  /** The small window over the status bar's Runtime name (§7.6): which Runtime it is open for and where its button was. */
  const [remoteNow, setRemoteNow] = useState<{ runtimeId: string; anchor: DOMRect } | null>(null)
  const remoteNowButton = useRef<HTMLButtonElement | null>(null)
  // It is over the name of the Runtime that is the root: when another root comes to the front it is closed, so it never
  // comes back by itself, at the old place, when that Runtime is the root again
  useEffect(() => {
    setRemoteNow((cur) => nowWindowFor(cur, barRuntime))
  }, [barRuntime])
  const workspaceServerDown = workspaceServerRoot !== null && workspaceServerLink.down
  /** Terminals on paired servers, in the bottom panel after the Kubernetes shells (server terminal design 1.3). */
  const serverShells = useServerShells({
    paired: pairedRuntimes,
    pairedRead: pairedReadIds !== null,
    t: (key, params) => t(key as Parameters<typeof t>[0], params),
    onShow: (key) => {
      setBottomTab(key)
      setRunPanelOpen(true)
    },
    onClosed: (key) => setBottomTab((cur) => (cur === key ? 'run' : cur))
  })
  /** The server project in view, where a new terminal opens: the explorer's (a project opened from its list is pinned
   *  there), else the workspace root's (real check, scene 1). */
  const shellServerRoot = explorerServerRoot ?? workspaceServerRoot
  const shellServerLink = useServerLink(shellServerRoot?.runtimeId ?? null)
  /** The server project whose runs the Run tab and ▶ are: the tab in front's project wins, as currentProject's does for
   *  this computer's runs, so a server project pinned in the explorer never takes ▶ from the local file being edited.
   *  With no tab naming a project, the server project in view (the explorer's, else the one held). */
  const runServerRoot = activeWorkspaceRoot === null ? shellServerRoot : workspaceServerRoot
  /** A remote project is in view, by that same rule, so the Run tab and a plugin's panel never disagree on one screen:
   *  a panel is handed no project then, never this computer's (lib/pluginRemote.ts, remote workspace spec RW-43). */
  const pluginRemoteView = runServerRoot !== null
  /** That server project runs its own configurations when its Runtime has `remote.run` (server runs design §5.8): the
   *  Run tab and the title bar's toolbar are its then. An older Host's project has neither, as before. */
  const serverRunRuntime = runServerRoot === null ? undefined : pairedRuntimes.find((r) => r.runtimeId === runServerRoot.runtimeId)
  const serverRunRoot = runServerRoot !== null && serverCaps(serverRunRuntime).run ? runServerRoot : null
  const serverRuns = useServerRuns(serverRunRoot, { enabled: serverRunRoot !== null })
  const serverRunLink = useServerLink(serverRunRoot?.runtimeId ?? null)
  /** Its configurations read again: when the watch names a file they are found from, as this computer's own are, and as
   *  the menu opens, since the watch does not follow a file that is in no tab. */
  const serverSeedsRef = useRef<{ key: string | null; read(): void }>({ key: null, read: () => {} })
  serverSeedsRef.current = { key: serverRunRoot === null ? null : watchKeyOf(serverRunRoot), read: () => void serverRuns.reloadConfigs() }
  useEffect(() => {
    if (runMenuOpen) serverSeedsRef.current.read()
  }, [runMenuOpen])
  const serverRunRows = useRef(serverRuns.rows)
  serverRunRows.current = serverRuns.rows
  /** That server project's Tests tab is its own when its Runtime also keeps test results, `remote.tests` (server runs
   *  design §5.10); a Host that runs configurations but keeps none shows no Tests tab for it. */
  const serverTestsRoot = serverRunRoot !== null && serverCaps(serverRunRuntime).tests ? serverRunRoot : null
  const serverRunReadOnly = serverRunRuntime?.permission !== 'full-control'
  /** Why ▶, stop and ✕ are off for the server's runs: the server out of reach first, then a read-only pairing. */
  const serverRunActionsOff = serverRunRoot === null ? null : serverRuns.offline ? t('serverRun.offline') : serverRunReadOnly ? t('serverRun.readOnly') : null
  const serverRunConfigs = useMemo(() => serverRuns.configs?.configs ?? [], [serverRuns.configs])
  /** The toolbar's configuration for the server project in view, remembered per server project as runSelectedByProject
   *  remembers this computer's. */
  const [serverRunSelectedId, setServerRunSelectedId] = useState<string | null>(null)
  const serverRunSelectedBy = useRef<Record<string, string>>({})
  const serverRunKey = serverRunRoot === null ? null : `${serverRunRoot.runtimeId}\n${serverRunRoot.projectId}`
  /** The configuration of a run still going on the server, which the toolbar takes when nothing was picked, as locally. */
  const serverRunLiveConfig = serverRuns.rows.find((r) => r.status !== 'exited')?.configId
  useEffect(() => {
    if (serverRunKey === null) {
      setServerRunSelectedId(null)
      return
    }
    const remembered = serverRunSelectedBy.current[serverRunKey]
    const p = serverRunPick(serverRunConfigs, remembered, serverRunLiveConfig)
    setServerRunSelectedId(p.id)
    if (p.remember) serverRunSelectedBy.current[serverRunKey] = p.id!
  }, [serverRunKey, serverRunConfigs, serverRunLiveConfig])
  const applyServerRunSelection = (id: string | null): void => {
    setServerRunSelectedId(id)
    if (serverRunKey === null) return
    if (id) serverRunSelectedBy.current[serverRunKey] = id
    else delete serverRunSelectedBy.current[serverRunKey]
  }
  /** The run whose console the Run tab shows: the one picked or started, else the one shown last while it is listed (a run
   *  that ends stays on screen, as locally), else the first live one. */
  const serverRunLastShown = useRef<string | null>(null)
  const serverRunShownId = serverRunShown(serverRuns.runs, serverRuns.selected, serverRunLastShown.current)
  serverRunLastShown.current = serverRunShownId
  /** ▶ on the server: the Run tab opens on it, and the run the server starts is selected when its answer comes. */
  const serverRunStart = (configId: string | null = serverRunSelectedId): void => {
    if (serverRunRoot === null || !configId || serverRunActionsOff !== null) return
    setBottomTab('run')
    setRunPanelOpen(true)
    void serverRuns.start(configId)
  }
  /** The configuration editor open on the server project in view (its key), and the configuration it opened on. It
   *  shows only while that project stays in view and its list is read. */
  const [serverManagerFor, setServerManagerFor] = useState<{ key: string; initialSelectedId?: string } | null>(null)
  const serverManagerShown = serverManagerFor !== null && serverManagerFor.key === serverRunKey && serverRuns.configs !== null
  /** The editor's Apply for a server project: a refusal whole is said in a toast (the editor names refused items only),
   *  and the list is read again when the server's state may have moved (its app attached, a Docker kind refused). */
  const serverManagerApply = async (list: RunConfig[]): Promise<SaveConfigsResult & { changed?: true }> => {
    const r = await serverRuns.saveConfigs(list)
    if (typeof r === 'object' && 'refused' in r) {
      toast.error(serverRefusal(r.refused, t) ?? t('run.config.saveFailed', { detail: r.refused }))
      if (r.refused !== 'OFFLINE') void serverRuns.reloadConfigs()
    }
    return serverApplyResult(r, list)
  }
  /** One console source per server run, kept while its pty and the pairing's reach stay (a new one connects again). */
  const serverRunSources = useRef(new Map<string, RunConsoleSource>())
  useEffect(() => {
    for (const id of [...serverRunSources.current.keys()]) if (!serverRuns.rows.some((r) => r.runId === id)) serverRunSources.current.delete(id)
  }, [serverRuns.rows])
  /** Why a terminal cannot open on that server, or null when it can (or there is none in view). */
  const shellServerOff =
    shellServerRoot === null ? null : serverTerminalOff(pairedRuntimes.find((r) => r.runtimeId === shellServerRoot.runtimeId), shellServerLink.down)
  /** The same, said. */
  const workspaceShellOff = ((): string | null => {
    if (shellServerRoot === null) return null
    // Disconnected on this computer (remote status design §7.8): said as that, not as a server that cannot be reached
    if (shellServerLink.disconnected) return t('settings.remote.now.disconnected.state')
    const off = shellServerOff
    return off === null ? null : t(off === 'readOnly' ? 'serverTerminal.off.readOnly' : off === 'down' ? 'serverTerminal.off.down' : 'serverTerminal.off.update')
  })()
  const workspaceShellPlace = (root: RemoteRoot): ShellPlace => ({ runtimeId: root.runtimeId, serverName: root.runtimeName, projectId: root.projectId })
  /** The server project the Git view shows in the local panel's place: the one in view, as for a terminal (a project
   *  opened from the explorer's list is pinned there, else the workspace root's; real check, server Git writes). */
  const serverGitRoot = shellServerRoot
  const serverGitSource = explorerServerRoot !== null ? explorerServerSource : workspaceServerSource
  /** Its view (server Git writes, design Part 2): all of it on a full-control pairing whose Runtime serves git-*, lists
   *  and diffs on a read-only one, and the read-only list it had on an older Runtime. */
  const serverGitMode = ((): 'write' | 'read' | 'old' | 'old-read' => {
    const r = serverGitRoot === null ? undefined : pairedRuntimes.find((x) => x.runtimeId === serverGitRoot.runtimeId)
    const full = r?.permission === 'full-control'
    if (!serverCaps(r).gitWrite) return full ? 'old' : 'old-read'
    return full ? 'write' : 'read'
  })()
  /** The Git view's terminal link: shows the project's live server terminal, else opens one there; null (no link) where
   *  none can open, as the rail terminal button decides. */
  const serverGitTerminal = ((): (() => void) | null => {
    const root = serverGitRoot
    if (root === null || workspaceShellOff !== null) return null
    return () => {
      const live = serverShells.tabs.find((x) => x.runtimeId === root.runtimeId && x.projectId === root.projectId && x.ended === null)
      if (live !== undefined) {
        setBottomTab(live.key)
        setRunPanelOpen(true)
        return
      }
      void serverShells.open(workspaceShellPlace(root))
    }
  })()
  // A server with a terminal closed while it was down is asked every 10 s while it stays down, as the workspace server
  // is, so its shell is ended once it answers: nothing else may be asking it (real check)
  const shellsWaitingKey = serverShells.waiting.join(' ')
  useEffect(() => {
    const stops = serverShells.waiting.map((id) =>
      pollWhileVisible(() => {
        if (pingDue(serverLinkOf(id))) void pingServer(id)
      }, 10_000)
    )
    return () => stops.forEach((stop) => stop())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the list's content
  }, [shellsWaitingKey])
  /** The server whose Astera the banner is turning on (R3 gap 2), one at a time. */
  const [turningOnServer, setTurningOnServer] = useState<string | null>(null)
  /** "켜기": the server's Astera turned on over its SSH route, then what it answered noted for every screen on it. Only
   *  when the person presses it: starting its Host resumes the workers a restart interrupted. */
  const turnOnServer = async (runtimeId: string): Promise<void> => {
    if (turningOnServer !== null) return
    setTurningOnServer(runtimeId)
    try {
      const r = await window.api.remote.startServer(runtimeId)
      if (r.ok) noteServerPing(runtimeId, r.ping)
      else toast.error(startFailure(r, pairedRuntimes.find((x) => x.runtimeId === runtimeId)?.name ?? runtimeId, t as never))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setTurningOnServer(null)
    }
  }
  /** The servers in view whose link is down, the workspace root's and the explorer's, each asked every 10 s while it
   *  stays down (real check, server runs): the explorer's server project is not the workspace root, and its Run tab and
   *  terminals said the server was out of reach long after the link was back, until something in the explorer asked. */
  // The Runtimes of open remote preview tabs too: their forwards start again only once the link is known to be back
  const remoteTabRuntimes = browserTabs.flatMap((b) => (b.remote?.forwardId ? [b.remote.runtimeId] : []))
  const downInViewKey = downServers([workspaceServerRoot?.runtimeId ?? null, shellServerRoot?.runtimeId ?? null, ...remoteTabRuntimes]).join(' ')
  useEffect(() => {
    if (downInViewKey === '') return
    const stops = downInViewKey.split(' ').map((id) =>
      pollWhileVisible(() => {
        if (pingDue(serverLinkOf(id))) void pingServer(id)
      }, 10_000)
    )
    return () => stops.forEach((stop) => stop())
  }, [downInViewKey])
  /** The workspace server project's branch for the status bar, read when the project changes and after a save. */
  const [workspaceServerBranch, setWorkspaceServerBranch] = useState<string | null>(null)
  /** Moved after the person's own save to a server file: the server explorer and Git view read again. */
  const [serverRefreshKey, setServerRefreshKey] = useState(0)
  const workspaceServerSourceRef = useRef(workspaceServerSource)
  workspaceServerSourceRef.current = workspaceServerSource
  useEffect(() => {
    setWorkspaceServerBranch(null)
    if (workspaceServerSource === null) return
    const asked = workspaceServerSource
    void asked.changes().then((a) => {
      if (asked === workspaceServerSourceRef.current && a.ok) setWorkspaceServerBranch(a.value.git?.branch ?? null)
    })
  }, [workspaceServerSource, serverRefreshKey])
  /** The paired list as the server views read it: each Runtime's reach for the link store, and a held root or a pin
   *  whose Runtime is gone dropped. Only a list that was read does this: a failed read drops nothing. */
  const takeWorkspacePaired = (list: RemoteRuntimeInfo[]): void => {
    setPairedRuntimes((prev) => sameOrNext(prev, list))
    setPairedReadIds((prev) => {
      const ids = new Set(list.map((r) => r.runtimeId))
      return prev !== null && prev.size === ids.size && [...ids].every((id) => prev.has(id)) ? prev : ids
    })
    noteServerList(list)
    // The server file tabs follow it: gone, back, and each permission's lock (review M7, M8)
    serverFlow.takePaired(list)
    // A Runtime paired again under another name keeps its id: whatever names it says the name it has now (real check 12-24)
    setHeldRemote((h) => {
      const kept = stillPaired(h, list)
      const next = kept && namedNow(kept, list)
      if (next !== h) writeHeldRemote(next)
      return next
    })
    setExplorerPinRemote((p) => {
      const kept = stillPaired(p, list)
      const next = kept && namedNow(kept, list)
      if (next === null) {
        if (p !== null) explorerPinStore.clear()
      } else if (next !== p) explorerPinStore.write(next)
      return next
    })
    setServerDiffTabs((prev) => mappedOrSame(prev, (d) => {
      const root = namedNow(d.root, list)
      return root === d.root ? d : { ...d, root }
    }))
    setBrowserTabs((prev) => mappedOrSame(prev, (b) => {
      const remote = b.remote && namedNow(b.remote, list)
      return remote === b.remote ? b : { ...b, remote }
    }))
    // A preview tab the gate refused asks again by itself once its Runtime has what a preview needs: paired again with
    // full control, or over SSH
    setRemoteRefusals((m) => standingRefusals(m, browserTabsRef.current, list))
  }
  // A diff tab counts too: its gone mark comes from this list, and with no other server root open it would never clear.
  // So do a remote preview tab and a remote terminal: each says its Runtime's name, which only this list brings
  const anyServerRoot =
    heldRemote !== null ||
    explorerPinRemote !== null ||
    activeWorkspaceRoot?.kind === 'remote' ||
    serverFileTabs.length > 0 ||
    serverDiffTabs.length > 0 ||
    browserTabs.some((b) => b.remote !== undefined) ||
    serverShells.tabs.length > 0
  useEffect(() => {
    if (!anyServerRoot) return
    // Every 10 s while a server root is in use and the window is shown: a Runtime pushes nothing to this app
    // A pairing removed or made in Settings is read at once, not at the next turn (review M7)
    return pollWhileVisible(() => void window.api.remote.list().then(takeWorkspacePaired, () => {}), 10_000)
    // takeWorkspacePaired holds only setters and the flow
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyServerRoot, pairedChanged])
  /** 탐색기 메뉴의 '예전에 연 폴더'(main 의 목록과 지금 있는지). 탐색기가 보일 때, 메뉴를 열 때, 목록을 바꾼 뒤에만
   *  읽는다 — 있는지 묻는 일이 잠든 공유 폴더에서는 느릴 수 있어 주기적으로 묻지 않는다. */
  const [explorerOpened, setExplorerOpened] = useState<ExplorerFolder[]>([])
  /** 마지막으로 보낸 목록 요청의 번호. 늦게 온 옛 답(× 바로 뒤에 메뉴를 다시 연 경우처럼)이 새 답을 덮지 않게 한다. */
  const explorerOpenedSeqRef = useRef(0)
  const loadExplorerOpened = (): void => {
    const seq = ++explorerOpenedSeqRef.current
    void window.api.explorer.folders().then(
      (list) => {
        if (seq === explorerOpenedSeqRef.current) setExplorerOpened(list)
      },
      (err: unknown) => {
        if (seq === explorerOpenedSeqRef.current) toast.error(errText(err))
      }
    )
  }
  /** The paired Runtimes and the projects of each that can open them, for the picker's server sections (remote workspace
   *  screens design §2.3): read when the explorer shows and when its menu opens. */
  const readPickerServers = async (): Promise<void> => {
    const list = await window.api.remote.list().catch(() => null)
    if (!list) return
    takeWorkspacePaired(list)
    await Promise.all(serverSections(list, {}).filter((s) => s.note === null).map((s) => readServerProjects(s.runtimeId)))
  }
  /** 프로젝트 열기 after connecting: the explorer's picker opens at that Runtime (FileExplorer pickerRequest). */
  const [explorerPickerRequest, setExplorerPickerRequest] = useState<PickerRequest | null>(null)
  const openServerProjects = (runtimeId: string): void => {
    setShowSettings(false)
    showExplorer()
    void readPickerServers()
    setExplorerPickerRequest((r) => ({ runtimeId, n: (r?.n ?? 0) + 1 }))
  }
  const explorerShown = sidebarOpen && explorerOpen
  useEffect(() => {
    if (explorerShown) loadExplorerOpened()
    // loadExplorerOpened 는 렌더의 값을 읽지 않는다: IPC 와 상태 setter 뿐이다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [explorerShown])
  // The picker's server sections are read when the explorer shows, as the opened folders are
  useEffect(() => {
    if (explorerShown) void readPickerServers()
    // readPickerServers holds IPC calls and setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [explorerShown])
  /** 고정과 풀기는 상태와 저장소를 언제나 함께 바꾼다 — 한쪽만 바뀌면 다시 켰을 때 다른 폴더가 나온다. */
  const pinExplorer = (path: string): void => {
    explorerPinStore.write(path)
    setExplorerPin(path)
    setExplorerPinRemote(null)
  }
  const followExplorerTab = (): void => {
    explorerPinStore.clear()
    setExplorerPin(null)
    setExplorerPinRemote(null)
  }
  /** Pins the explorer to a server project (remote workspace screens design §2.3); a local pin goes. */
  const pinServerProject = (root: RemoteRoot): void => {
    followExplorerTab()
    explorerPinStore.write(root)
    setExplorerPinRemote(root)
  }
  /** The server explorer's ✕ (review M12): the local ✕ for the server project it shows. The panel closes, that project
   *  stops being held or pinned, and its file and diff tabs close, asked once when one has unsaved text. Agent session
   *  tabs (closing one ends work) and this computer's tabs are left alone. */
  const closeServerExplorer = async (root: RemoteRoot): Promise<void> => {
    const closed = await serverFlow.closeProject(root)
    if (closed === null) return
    for (const id of closed.closed) {
      editorCacheRef.current.drop(id)
      dropReveal(id)
      dropTabFromTree(id)
    }
    setMdModes((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !closed.closed.includes(id))))
    dropServerImages(root)
    // The question above can stay open a while: what follows reads the state as it is now, not as the click saw it
    for (const d of serverDiffTabsRef.current) if (sameRoot(d.root, root)) dropTabFromTree(d.id)
    // Its media tabs go too (remote render and outputs design §7.2): one left would bring the project back into view
    for (const id of remoteMediaTabsUnder(layoutRef.current, { runtimeId: root.runtimeId, projectId: root.projectId, rel: '' })) {
      dropTabFromTree(id)
      setMediaNonces(({ [id]: _n, ...rest }) => rest)
    }
    setServerDiffTabs((prev) => prev.filter((d) => !sameRoot(d.root, root)))
    setExplorerOpen(false)
    dropExplorerCheck()
    setHeldRemote((h) => {
      if (!sameRoot(h, root)) return h
      writeHeldRemote(null)
      return null
    })
    setExplorerPinRemote((p) => {
      if (!sameRoot(p, root)) return p
      explorerPinStore.clear()
      return null
    })
  }
  /** 메뉴에서 고른 마지막 선택의 번호. 고른 폴더를 확인하는 사이(잠든 공유 폴더는 몇 초 걸린다) 다른 것을 고르면 늦게 온
   *  옛 확인의 답은 버린다 — 사람의 마지막 선택이 이긴다. 그 폴더를 목록에서 빼는 것(×)도 기다리던 확인을 버린다. */
  const explorerChooseSeqRef = useRef(0)
  /** 고정하기 전에 확인하고 있는 폴더, 없으면 null. ×는 이 폴더를 뺄 때만 확인을 버린다: 다른 폴더를 빼는 것은 기다리던
   *  선택과 상관이 없다 */
  const [explorerChecking, setExplorerChecking] = useState<string | null>(null)
  /** 기다리던 확인을 버린다: 늦게 온 답은 무시되고, 기다리는 확인은 더 없다 */
  const dropExplorerCheck = (): void => {
    explorerChooseSeqRef.current += 1
    setExplorerChecking(null)
  }
  // 고정은 다시 켜도 남는다. stickyRoot 와 같은 확인(files.list 한 번)을 마운트와 창 포커스에서 하고, 답이 온 뒤에야
  // 되살린다 — 앱 밖에서 지워지거나 이름이 바뀐 폴더, 잠든 공유 폴더는 거부되고, 그때 고정을 풀고 한 번 알린다.
  // 저장소를 그 자리에서 비우므로 다음 포커스에는 확인할 것이 없어 같은 알림이 되풀이되지 않는다.
  useEffect(() => {
    // 같은 값의 확인이 아직 나가 있으면 포커스가 또 묻지 않는다(위 stickyRoot 의 확인과 같은 이유: 잠든 공유 폴더)
    const probing = new Set<string>()
    const probePin = (): void => {
      const stored = explorerPinStore.read()
      if (!stored || probing.has(stored)) return
      probing.add(stored)
      void window.api.files.list(stored).then(
        () => {
          probing.delete(stored)
          if (explorerPinStore.read() === stored) pinExplorer(stored)
        },
        () => {
          probing.delete(stored)
          // 저장소가 지금의 고정이다(상태와 언제나 함께 바뀐다). 답을 기다리는 사이 사람이 고른 다른 폴더나 풀어 둔 고정은 건드리지 않는다
          if (explorerPinStore.read() !== stored) return
          followExplorerTab()
          toast.info(tRef.current('explorer.pinLost'))
        }
      )
    }
    probePin()
    window.addEventListener('focus', probePin)
    return () => window.removeEventListener('focus', probePin)
    // 마운트에서 한 번 등록하므로 t 는 tRef 로 읽는다(언어를 바꾼 뒤에도 지금 언어로 알린다). pinExplorer·followExplorerTab 은
    // 저장소와 상태 setter 뿐이라 마운트 때의 것으로 충분하다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const explorerPicker: ExplorerPicker = {
    following: currentProject,
    pin: explorerPin,
    checking: explorerChecking !== null,
    // activeTabRoot 가 읽는 곳과 같은 출처 — 모두 이 컴퓨터의 폴더다(원격 Runtime 폴더는 없다). main 이 허용한다고 여기지는
    // 않는다: 목록에서 뺀 폴더도 그 폴더의 파일 탭이 남아 있으면 여기 보인다. 고를 때 onChoose 가 확인한다
    tabProjects: tabProjects(
      [
        ...sessions.map((s) => s.cwd),
        ...fileTabs.map((t) => t.projectRoot),
        ...recordTabs.map((t) => t.projectRoot),
        ...browserTabs.map((t) => t.projectRoot),
        ...pluginTabs.map((t) => t.projectRoot),
        ...acpTabs.map((a) => a.route),
        ...agentTabs.map((a) => a.route)
      ],
      currentProject,
      window.api.platform
    ),
    opened: explorerOpened,
    onFollow: () => {
      // 확인을 기다리던 선택보다 이 선택이 이긴다
      dropExplorerCheck()
      followExplorerTab()
    },
    onChoose: (path) => {
      // 확인을 기다리는 폴더를 다시 고르면 아무것도 새로 하지 않는다: 나가 있는 확인이 답하면 고정하고, 읽는 중 표시도 이미
      // 떠 있다. 번호를 올리기 전에 돌아가야 그 확인의 답이 버려지지 않는다. 두 번째 files.list 는 잠든 공유 폴더에서 main 의
      // 파일 입출력 스레드를 하나 더 잡을 뿐이다
      if (samePath(path, explorerChecking, window.api.platform)) return
      const seq = ++explorerChooseSeqRef.current
      // 메뉴가 열릴 때 있다고 확인한 예전에 연 폴더(그런 줄만 고를 수 있다)는 main 이 목록에 두어 허용하는 폴더다: 확인하지
      // 않고 곧바로 고정하고 목록 맨 위로 올린다. 그 사이 사라졌다면 탐색기가 자기 읽기 실패를 보인다
      if (explorerOpened.some((o) => !o.missing && !o.unreachable && samePath(o.path, path, window.api.platform))) {
        setExplorerChecking(null)
        pinExplorer(path)
        void window.api.explorer.useFolder(path).then(loadExplorerOpened, (err: unknown) => void toast.error(errText(err)))
        return
      }
      // 열린 탭의 프로젝트는 고정하기 전에 다시 켤 때의 확인과 같은 files.list 로 묻는다 — 목록에서 뺀 폴더는 main 이 더는
      // 허용하지 않는데도 그 폴더의 파일 탭이 남아 있으면 메뉴에 남을 수 있고, 고정하면 탐색기가 읽기 실패를 띄운 채 고정된다.
      // 확인이 ROOT_SLOW_MS 를 넘기면 탐색기가 '폴더를 읽는 중…' 을 보인다(checking)
      setExplorerChecking(path)
      void window.api.files.list(path).then(
        () => {
          if (seq !== explorerChooseSeqRef.current) return
          setExplorerChecking(null)
          pinExplorer(path)
          // 메뉴가 흐리게 보인 예전에 연 폴더(탭의 줄이 대신 섰다)였다면 목록 맨 위로 올린다. 열린 탭의 프로젝트는 목록에
          // 넣지 않는다 — 넣는 길은 대화상자 하나다
          if (explorerOpened.some((o) => samePath(o.path, path, window.api.platform)))
            void window.api.explorer.useFolder(path).then(loadExplorerOpened, (err: unknown) => void toast.error(errText(err)))
        },
        () => {
          // 거부되면 탭을 따라가게 한 뒤 알린다 — 다른 폴더에 고정돼 있었어도 '지금 탭의 프로젝트를 보여줍니다' 가 맞도록
          if (seq !== explorerChooseSeqRef.current) return
          setExplorerChecking(null)
          followExplorerTab()
          toast.info(t('explorer.pinLost'))
          loadExplorerOpened()
        }
      )
    },
    onForget: (path) => {
      // 이 폴더의 확인을 기다리고 있었다면 버린다 — 빼고 나면 main 이 허용하지 않는 폴더를, 그 전에 나간 확인의 늦은 답이
      // 고정하지 않도록. 다른 폴더의 확인은 그대로 둔다
      if (samePath(path, explorerChecking, window.api.platform)) dropExplorerCheck()
      // 고정한 폴더를 목록에서 빼면 고정도 곧바로 푼다 — 빼고 나면 main 이 그 폴더를 더는 허용하지 않는다
      if (samePath(path, explorerPin, window.api.platform)) followExplorerTab()
      // 거절돼도 목록을 다시 읽는다 — 메뉴가 main 이 가진 목록을 그대로 보여주도록
      void window.api.explorer.forgetFolder(path).then(loadExplorerOpened, (err: unknown) => {
        toast.error(errText(err))
        loadExplorerOpened()
      })
    },
    onOpenOther: () => {
      void window.api.explorer.openFolder().then(
        (path) => {
          if (path === null) return // 취소: 아무것도 바꾸지 않는다
          // 대화상자가 방금 허용한 폴더라 확인하지 않는다. 확인을 기다리던 선택보다 이 선택이 이긴다
          dropExplorerCheck()
          pinExplorer(path)
          loadExplorerOpened()
        },
        (err: unknown) => void toast.error(errText(err))
      )
    },
    onMenuOpen: () => {
      loadExplorerOpened()
      void readPickerServers()
      // A 프로젝트 열기 request is spent once the menu is open: the explorer drawn after a choice (a server project's,
      // a new component) must not see it and open its menu again
      setExplorerPickerRequest(null)
    },
    servers: serverSections(pairedRuntimes, serverProjects),
    pinRemote: explorerPinRemote,
    onChooseServer: (root) => {
      // 확인을 기다리던 선택보다 이 선택이 이긴다
      dropExplorerCheck()
      pinServerProject(root)
    }
  }

  /** Kubernetes kind of the open file tabs (tab icons now, the editor toolbar later). One instance here,
   *  fed a memoised path list so the hook does not ask again on every render. */
  const openFilePaths = useMemo(
    () => fileTabs.filter((t) => t.projectRoot === currentProject).map((t) => t.path),
    [fileTabs, currentProject]
  )
  const kubeKinds = useKubeKinds(currentProject, openFilePaths)
  /** A reloaded object into an open, loaded buffer: through the editor when it shows the file, so it is one undoable
   *  edit, else straight into the buffer. */
  const applyKubeReload = (id: string, text: string): void => {
    const pane = layoutRef.current ? leaves(layoutRef.current).find((l) => l.activeTabId === id) : undefined
    const view = pane ? mdViews[pane.id] : null
    if (view) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    else setBufferContent(id, text)
  }
  /** Reloads that came back for a file still opening (an explorer reload opens it), by path: applied once its buffer
   *  has loaded, dropped with a toast when the read failed or the tab closed first. */
  const [pendingKubeReloads, setPendingKubeReloads] = useState<Record<string, string>>({})
  useEffect(() => {
    if (Object.keys(pendingKubeReloads).length === 0) return
    const { apply, drop, keep } = settlePendingReloads(pendingKubeReloads, fileTabs, fileBuffers)
    if (apply.length === 0 && drop.length === 0) return
    for (const r of apply) applyKubeReload(r.id, r.text)
    for (const path of drop) toast.error(t('kube.ops.reloadDropped', { path }))
    setPendingKubeReloads(keep)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKubeReloads, fileTabs, fileBuffers])
  /** Compare, apply, delete and reload (hooks/useKubeOps.ts). Before one starts, the open buffers it covers are saved
   *  and waited for (C10). */
  const kubeOps = useKubeOps({
    save: async (paths) => {
      const ids = fileTabsRef.current.filter((t) => touchesSelection(t.path, paths)).map((t) => t.id)
      return (await Promise.all(ids.map((id) => saveFile(id)))).every(Boolean)
    },
    setBuffer: (path, text) => {
      const tab = fileTabsRef.current.find((t) => t.path === path)
      const buf = tab ? fileBuffersRef.current[tab.id] : undefined
      if (tab && buf && !buf.loading && !buf.error) applyKubeReload(tab.id, text)
      else setPendingKubeReloads((prev) => ({ ...prev, [path]: text }))
    }
  })
  const kubeTabs = useMemo(
    () => fileTabs.flatMap((t): KubeTab[] => (kubeKinds[t.path] ? [{ path: t.path, projectRoot: t.projectRoot, kind: kubeKinds[t.path] }] : [])),
    [fileTabs, kubeKinds]
  )
  const allFilePaths = useMemo(() => fileTabs.map((t) => t.path), [fileTabs])
  const kubeEditor = useKubeEditor(kubeTabs, allFilePaths, kubeOps)
  onFileSavedRef.current = kubeEditor.onSaved
  /** Writes to objects already in the cluster, from the cluster view's menus (hooks/useLiveWrites.ts). */
  const liveWrites = useLiveWrites(kubeOps)
  /** Port forwards live here so a collapsed panel keeps them running. */
  const forwards = useKubeForwards()
  const [forwardDialog, setForwardDialog] = useState<{ target: ObjectRef; object: K8sObject } | null>(null)
  const startForwardDialog = (target: ObjectRef, object: K8sObject): void => {
    kubeToastSlot.clear()
    setForwardDialog({ target, object })
  }
  /** Edit asks per kube tab id (the cluster view's menu bumps one), and the kube tabs whose edit holds unapplied text. */
  const [kubeEditAsks, setKubeEditAsks] = useState<Record<string, number>>({})
  const dirtyKubeTabs = useRef(new Set<string>())
  // The write starter is new at every render, so the host reads it through a ref and changes only with the asks.
  const liveWritesRef = useRef(liveWrites)
  liveWritesRef.current = liveWrites
  // The contexts the editor listed, read when a compare starts (the host never changes for them).
  const kubeEditorRef = useRef(kubeEditor)
  kubeEditorRef.current = kubeEditor
  const kubeOpsRef = useRef(kubeOps)
  kubeOpsRef.current = kubeOps
  const kubeHost = useMemo<KubeTabHost>(
    () => ({
      startWrite: (op, onWritten) => liveWritesRef.current.start(op, onWritten),
      setDirty: (tabId, dirty) => {
        if (dirty) dirtyKubeTabs.current.add(tabId)
        else dirtyKubeTabs.current.delete(tabId)
      },
      editAsks: kubeEditAsks,
      compareKey: currentProject ?? '',
      compareTarget: async (ref) => {
        const root = currentProjectRef.current
        if (!root) return { state: 'none' }
        const m = await window.api.kube.cluster.manifestFor(root, ref)
        // The tooltip names the file by its path in the project.
        return m.state === 'other' ? { ...m, file: relativeToRoot(root, m.file) ?? m.file } : m
      },
      startCompare: async (ref, file) => {
        const root = currentProjectRef.current
        if (!root) return { state: 'none' }
        // The folder's target may have changed since the button was drawn: ask again, open only for the same file.
        const fresh = await window.api.kube.cluster.manifestFor(root, ref)
        const shownFresh: ManifestMatch = fresh.state === 'other' ? { ...fresh, file: relativeToRoot(root, fresh.file) ?? fresh.file } : fresh
        if (!compareAtClick(fresh, file).open) return shownFresh
        void window.api.kube.target(file, root).then((view) => {
          const req = kubeRequestOf([file], root, view, undefined, kubeEditorRef.current.contexts)
          if (!req) return void toast.info(tRef.current('kube.ops.chooseCluster'))
          kubeOpsRef.current.startCompare(req, namespaceLabelOf(view, req.pill))
        }, (err: unknown) => void toast.error(errText(err)))
        return shownFresh
      }
    }),
    [kubeEditAsks, currentProject]
  )
  const writeKubeObject = (ask: WriteAsk): void => {
    // Editing starts in the object's editor tab, which the bumped count tells to begin (a tab opened now reads it on mount).
    if (ask.verb === 'edit') {
      openKubeObject(ask.ref)
      const id = kubeTab(ask.ref)
      setKubeEditAsks((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
      return
    }
    const { ref, object } = ask
    if (ask.verb === 'delete') return liveWrites.start({ verb: 'delete', ref })
    if (ask.verb === 'restart') return liveWrites.start({ verb: 'restart', ref })
    // The field starts at the count the object has; with none known nothing is previewed until one is typed.
    const known = object?.spec && typeof object.spec === 'object' ? (object.spec as { replicas?: unknown }).replicas : undefined
    const count = typeof known === 'number' && replicasOf(String(known)) !== null ? known : null
    liveWrites.start({ verb: 'scale', ref, replicas: count ?? 0 }, undefined, count === null ? '' : String(count))
  }

  /** Files whose last Kubernetes operation failed (the explorer's warning mark), and the finished entries already
   *  accounted for, so a log that re-renders never toasts or marks twice. */
  const [failedKubePaths, setFailedKubePaths] = useState<ReadonlySet<string>>(() => new Set())
  const kubeSeenRef = useRef(new Set<string>())
  /** Only the newest Kubernetes result toast stays, and opening a confirmation dialog drops it. */
  const kubeToastSlot = useRef(
    createKubeToastSlot(
      (kind: 'success' | 'error', message: string, options?: Parameters<typeof toast.success>[1]) =>
        (kind === 'success' ? toast.success : toast.error)(message, options),
      dismiss
    )
  ).current
  useEffect(() => {
    if (kubeOps.dialog || liveWrites.dialog) kubeToastSlot.clear()
  }, [!!kubeOps.dialog, !!liveWrites.dialog])
  useEffect(() => {
    for (const e of kubeOps.log) {
      if (e.state !== 'done' || !e.result || kubeSeenRef.current.has(e.id)) continue
      kubeSeenRef.current.add(e.id)
      const result = e.result
      // A live write has no files: nothing to mark or refresh.
      if (result.verb !== 'reload' && e.req) {
        setFailedKubePaths((prev) => nextFailedPaths(prev, result, e.req))
        kubeEditor.refreshAfterRun(e.req, result.commandLines)
      }
      const note = kubeToastOf(result, t as never)
      if (!note) continue
      if (!note.showLog) kubeToastSlot.show(note.kind, note.message)
      else {
        const id = kubeToastSlot.show(note.kind, note.message, {
          action: {
            label: t('kube.toast.showLog'),
            onClick: () => {
              dismiss(id)
              setRunPanelOpen(true)
              setBottomTab('kube')
              setKubeSegment('log')
            }
          }
        })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kubeOps.log])
  /** The Kubernetes log's rerun: the same operation's preview opens again, never a run without one (C1). */
  const kubeRerun = (id: string): void => {
    const e = kubeOps.log.find((x) => x.id === id)
    if (!e) return
    // A live write reopens its own dialog (an edit has none); never a run without a preview.
    if (!e.req) {
      if (e.live?.rerun) liveWrites.start(e.live.rerun)
      return
    }
    if (e.verb === 'reload') kubeOps.startReload(e.req.selection[0], e.req.context, e.req.pill)
    else if (e.verb === 'compare') kubeOps.startCompare(e.req, e.namespaceLabel, e.involved)
    else if (e.verb === 'apply') kubeOps.startApply(e.req, e.namespaceLabel, e.involved)
    else kubeOps.startDelete(e.req, e.namespaceLabel, e.involved)
  }
  /** kubectl answers (K1): the rail's Kubernetes icon and the cluster view are there only then. Asked at mount and again
   *  when the settings modal closes, where kubectl's path and the kubeconfig files are set. A rejected ask counts as not
   *  found, like ENOENT. */
  const [kubectlFound, setKubectlFound] = useState(false)
  useEffect(() => {
    if (showSettings) return
    let alive = true
    window.api.kube.contexts().then(
      (c) => {
        if (alive) setKubectlFound(c.error?.errorCode !== 'ENOENT')
      },
      () => {
        if (alive) setKubectlFound(false)
      }
    )
    return () => {
      alive = false
    }
  }, [showSettings])
  /** git answers (git panel design §2): the rail's Git button, the Git tab and its palette action are there only then.
   *  Asked once at mount; a rejected ask counts as not installed. */
  const [gitInstalled, setGitInstalled] = useState(false)
  useEffect(() => {
    let alive = true
    window.api.gitPanel.probe().then(
      (r) => {
        if (alive) setGitInstalled(r.installed)
      },
      () => {
        if (alive) setGitInstalled(false)
      }
    )
    return () => {
      alive = false
    }
  }, [])
  /** The project's repository, for the status bar's branch item and the Git panel's default. */
  const projectRepo = useProjectRepo(currentProject)
  /** The repository the Git panel shows, as it reports it (the watcher follows it while the Git tab shows); dropped
   *  when the project changes (the panel goes back to the project's own work tree then). */
  const [gitPanelRoot, setGitPanelRoot] = useState<string | null>(null)
  /** A blame tab's ask, held until the Git panel answers it (it may mount, or switch repository, first). */
  const [gitAsk, setGitAsk] = useState<GitPanelAsk | null>(null)
  // Not at mount: a panel drawn at startup may already have reported its repository (child effects run first)
  const gitPanelProject = useRef(currentProject)
  useEffect(() => {
    if (gitPanelProject.current === currentProject) return
    gitPanelProject.current = currentProject
    setGitPanelRoot(null)
  }, [currentProject])

  /** NewRunModal 이 열려 있으면 그 작업을 만들 프로젝트, 아니면 null. 연 순간의 프로젝트를 쥐고 있으므로 Jobs 화면이
   *  보는 프로젝트(jobsProject)가 그 뒤에 바뀌어도 만들 곳은 그대로다. sourceJobOpen 과 같은 방식이다.
   *  **프로젝트가 없으면 세우지 않는다** — 그릴 모달 없이 값만 남으면 modalOpenRef 체인에 걸려 전역 단축키가 아무
   *  안내 없이 전부 죽는다. 새로 설치한 상태(stickyRoot 가 비어 있다)의 "+ 새 작업" 이 실제로 그랬다. */
  const [newRunOpen, setNewRunOpen] = useState<string | null>(null)
  /** What the new Job form's objective starts as: a repair Job drafted from a diff hunk (spec W4), null for an empty form. */
  const [newRunDraft, setNewRunDraft] = useState<string | null>(null)
  /** The "+ From a source" window (plugin Phase 4 J20): the project it was opened in, this machine's only, or null.
   *  The project is kept rather than read live, so a tab change while it is open does not move the Job elsewhere (4c
   *  final review M17). */
  const [sourceJobOpen, setSourceJobOpen] = useState<string | null>(null)
  // The source and item a plugin's panel opened that window on (batch C design §1b). A second request while the window is
  // open is turned away, saying so: replacing the window would drop what the person picked and a make under way
  const [sourceJobStart, setSourceJobStart] = useState<{ source: string; item: string } | undefined>(undefined)
  const sourceJobOpenRef = useRef<string | null>(null)
  sourceJobOpenRef.current = sourceJobOpen
  useEffect(
    () =>
      window.api.on('plugins:source-job', (m) => {
        if (sourceJobOpenRef.current !== null) {
          toast.info(tRef.current('jobs.source.alreadyOpen'))
          return
        }
        setSourceJobStart({ source: m.source, item: m.item })
        setSourceJobOpen(m.projectPath)
      }),
    []
  )

  // A remote Run's detail: read from the latest remote snapshot, asked again only when its key changes.
  const remoteSnapshotRef = useRef(remoteSnapshot)
  remoteSnapshotRef.current = remoteSnapshot
  const remoteRowKey = openRun?.runtimeId ? remoteDetailKey(remoteSnapshot, openRun.runId) : ''
  const localRowKey =
    openRun && !openRun.runtimeId ? runDetailKey(orchSnapshot, openRun.runId, sessions.map((s) => s.id)) : ''
  /** A paired Runtime's permission as this app was told at pairing; an unknown one is read only (controllerGate). */
  const permissionOf = (runtimeId: string): string => pairedRuntimes.find((r) => r.runtimeId === runtimeId)?.permission ?? 'read-only'
  const readOnlyReason = t('jobs.runtime.readOnlyReason')
  const runtimeName = (runtimeId: string): string => pairedRuntimes.find((r) => r.runtimeId === runtimeId)?.name ?? runtimeId
  const remoteReadOnly = (runtimeId: string): boolean => permissionOf(runtimeId) !== 'full-control'
  /** A remote tab's own name, as its tab and its notification show it. */
  const remoteTitleOf = (r: RemoteSessionRef): string => `${r.title ?? r.sessionId} · ${runtimeName(r.runtimeId)}`
  // The paired Runtimes, for a remote tab's name and permission: read when the first remote tab opens.
  const anyRemoteTab = remoteSessions.length > 0
  // ... when the new session dialog opens, for its choice of where the session runs; and once at start, so a
  // controller with no CLI of its own can open that dialog at all (canStart). A local file read, nothing remote.
  useEffect(() => {
    void window.api.remote.list().then(
      (list) => {
        // The link store too: a Runtime this computer disconnected from is asked nothing by any tab
        noteServerList(list)
        setPairedRuntimes(list)
      },
      () => {}
    )
  }, [anyRemoteTab, showNew, pairedChanged])
  useRemoteSessionWatch({
    refs: remoteSessions,
    onUpdate: (next) => setRemoteSessions((prev) => prev.map((r) => (r.key === next.key ? next : r))),
    // A roll replaced the session while this tab watched it, or while the link was down (X1-11): the tab moves to
    // the new session in its place, and its view starts again from the new pty's checkpoint.
    onFollow: (fromKey, to) => {
      // The new session already has a tab of its own (opened meanwhile): the old tab goes rather than becoming a second
      // tab of it (review M4).
      if (followAction(remoteSessions.map((r) => r.key), fromKey, to.key) === 'drop') {
        setRemoteSessions((prev) => prev.filter((r) => r.key !== fromKey))
        dropTabFromTree(sessionTab(fromKey))
        return
      }
      setRemoteSessions((prev) => prev.map((r) => (r.key === fromKey ? to : r)))
      setLayout((cur) => (cur ? replaceTabId(cur, sessionTab(fromKey), sessionTab(to.key)) : cur))
    },
    onStatus: (key, status) => setRemoteStatus((prev) => (prev[key] === status ? prev : { ...prev, [key]: status })),
    onWaiting: (ref) => window.api.notify.remoteWaiting({ key: ref.key, title: remoteTitleOf(ref) })
  })
  // S5 Task 11, fix round 1: every ACP session this computer's Host holds is looked at while it holds them, a tab open
  // for it or not (lib/acpSessions.ts watchAcpSessions): the open tabs' rows and status, and a notification when any
  // session begins waiting on a card. While the app is attached the Host's unattended policy never acts, so this is how a
  // card on a session with no tab (closed, never opened, started from a shell or by an agent) is seen; its click opens a
  // tab (notify:activate above). Listed through each tab's folder and the app's project, folders main allows.
  const acpHostOn = hostStatus?.connected === true && hostStatus.features.includes(HOST_FEATURE_ACP_SESSIONS)
  // New Run and the source-Job window list Antigravity and OpenCode as coordinators only to a Host that announces it
  const agentCoordinators = agentCoordinatorsOffered({ remote: false, agentSessions: acpHostOn, hostFeatures: hostStatus?.connected ? hostStatus.features : null })
  const chatCoordinators = chatHostOffered({ agentsOffered: agentCoordinators, hostFeatures: hostStatus?.connected ? hostStatus.features : null })
  const acpWatchOn = acpHostOn || acpTabs.length > 0
  const acpTabsRef = useRef(acpTabs)
  acpTabsRef.current = acpTabs
  const acpRouteRef = useRef(currentProject)
  acpRouteRef.current = currentProject
  const acpSeenRef = useRef(new Map<string, string>())
  const acpKnownRef = useRef<AcpKnown>(new Map())
  useEffect(() => {
    if (!acpWatchOn) return
    let stopped = false
    const stop = pollEvery(async () => {
      const known = await watchAcpSessions({
        tabs: acpTabsRef.current,
        routes: [acpRouteRef.current ?? ''],
        seen: acpSeenRef.current,
        callOf: localAcpCall,
        stopped: () => stopped,
        onUpdate: (next) => {
          // The ref at once too, so a send waiting for a chat goes by this look (below) and its delivery reads it
          acpTabsRef.current = acpTabsRef.current.map((a) => (a.id === next.id ? next : a))
          setAcpTabs((prev) => prev.map((a) => (a.id === next.id ? next : a)))
        },
        onStatus: (id, status) => setAcpStatus((prev) => (prev[id] === status ? prev : { ...prev, [id]: status })),
        onWaiting: (row, route) => window.api.notify.remoteWaiting({ key: row.id, title: agentTabTitle(acpTabOf(row, route)) })
      })
      if (!stopped && known.size > 0) acpKnownRef.current = known
      // A send waiting for a chat goes by this look (release step 7): one that ended drops it, one ready takes it, and one
      // this look did not list is not known to be free
      if (!stopped)
        for (const tab of acpTabsRef.current) {
          const now = known.has(tab.id) ? acpSendNow(tab) : 'busy'
          if (now === 'gone') agentSendHold.drop(tab.id)
          else agentSendHold.state(tab.id, now === 'free')
        }
      // G2: a session started from a shell or by an agent, running and never tabbed here, gets a tab in the background, as a
      // Claude/Codex one does through session:created; only once the restore said which tabs come back
      if (!stopped && layoutRestoredRef.current) for (const tab of acpTabsToAdopt(known, acpTabbedRef.current)) openAcpSessionRef.current(tab, null, true)
    }, ACP_WATCH_MS)
    return () => {
      stopped = true
      stop()
    }
  }, [acpWatchOn])
  /** An ACP agent session's end from its tab's menu (`sessions-stop`), on its route; a refusal in the app's words. */
  const endAcpSession = async (id: string, call: AcpCall, agent: string | null): Promise<void> => {
    const ok = await confirmModal({ title: t('acp.session.end'), body: t('acp.session.endBody'), confirmLabel: t('acp.session.end') })
    if (!ok) return
    try {
      const r = await call('sessions-stop', { id })
      if (r.status !== 200) toast.error(tm(acpRefusalMessage(r, { agent })) ?? '')
    } catch (err) {
      toast.error(callErrorText(err))
    }
  }
  const stopRemoteSession = async (ref: RemoteSessionRef): Promise<void> => {
    const ok = await confirmModal({ title: t('remote.session.stopTitle'), body: t('remote.session.stopBody'), confirmLabel: t('remote.session.stop') })
    if (!ok) return
    const r = await remoteCall(ref.runtimeId, 'sessions-stop', { id: ref.sessionId })
    if (r.status !== 200) toast.error(t('remote.session.failed', { message: String((r.body as { error?: unknown } | null)?.error ?? r.status) }))
  }
  /** Bumped when a change on a paired Runtime went through: the remote list is read again now (it is not pushed). */
  const [remoteRefresh, setRemoteRefresh] = useState(0)
  const onRemoteChanged = useRef(() => setRemoteRefresh((n) => n + 1)).current
  /** Where the open detail's commands, accounts and run configurations go (lib/orchDoor.ts, Phase 7). */
  const detailPermission = openRun?.runtimeId ? permissionOf(openRun.runtimeId) : ''
  const detailDoor = useMemo<OrchDoor | null>(() => {
    if (!openRun) return null
    if (!openRun.runtimeId) return localDoor(window.api, openRun.projectPath)
    return remoteDoor(window.api, { runtimeId: openRun.runtimeId, projectKey: openRun.projectPath, permission: detailPermission, readOnlyReason, onChanged: onRemoteChanged })
  }, [openRun?.runtimeId, openRun?.projectPath, detailPermission, readOnlyReason])
  /** The remote Jobs view's door: the selected Runtime and its project (Phase 7). */
  const remoteViewPermission = isRemoteRuntime(jobsRuntime) ? permissionOf(jobsRuntime) : ''
  const remoteViewDoor = useMemo<OrchDoor | null>(
    () =>
      isRemoteRuntime(jobsRuntime) && remoteProject !== null
        ? remoteDoor(window.api, { runtimeId: jobsRuntime, projectKey: remoteProject, permission: remoteViewPermission, readOnlyReason, onChanged: onRemoteChanged })
        : null,
    [jobsRuntime, remoteProject, remoteViewPermission, readOnlyReason]
  )
  /** A new Job on a paired Runtime: its form is open, and the Runtime's accounts once they came. */
  const [remoteNewRunOpen, setRemoteNewRunOpen] = useState(false)
  const [remoteAccounts, setRemoteAccounts] = useState<Account[] | null>(null)
  useEffect(() => {
    if (!remoteNewRunOpen || !remoteViewDoor) return
    let alive = true
    setRemoteAccounts(null)
    void remoteViewDoor.accounts().then((list) => {
      if (alive) setRemoteAccounts(list)
    })
    return () => {
      alive = false
    }
  }, [remoteNewRunOpen, remoteViewDoor])
  // Another Runtime or project is not the one the form was opened for.
  useEffect(() => setRemoteNewRunOpen(false), [jobsRuntime, remoteProject])
  // 기록 모달이 열려 있는 동안 이벤트를 다시 읽는다. **이 자리에 있어야 한다** — 의존성 배열은
  // 렌더 중에 평가되므로, currentProject 선언보다 위에 두면 TDZ ReferenceError 로 죽는다(타입체크는
  // 잡지 못한다).
  //
  // orchSnapshot 을 의존성에 두는 것이 요점이다: 그 값이 바뀌는 것이 곧 "이 프로젝트의 오케스트레이션
  // 상태가 움직였다"이고, JobRow.eventCount 가 스냅샷에 실려 있으므로 Task 상태를 하나도 옮기지 않는
  // 메시지도 그 신호에 포함된다. 폴링을 두지 않는 이유가 그것이다.
  useEffect(() => {
    // 짝이 맞지 않으면 부르지 않는다 — 프로젝트 A→B 커밋에서 이 효과는 아직 A 의 runId 를 들고
    // 돌지만, 그 조합은 main 이 거부할 조합이다. 여기서 거르면 orchLog 에 접근 위반과 똑같이 생긴
    // 줄이 남지 않는다. 모달을 닫는 것은 아래의 리셋 효과다(이 가드는 로그만 지킨다).
    if (!openRun) return
    // A paired Runtime's Run is read from that Runtime and its own snapshot; a local one keeps its project guard.
    const detailSnapshot = openRun.runtimeId ? remoteSnapshotRef.current : orchSnapshotRef.current
    if (!openRun.runtimeId && openRun.projectPath !== jobsProject) return
    // 스냅샷에 없는 Run 도 부르지 않는다 — worktree 제거나 astera reset 으로 Run 이 사라지면
    // 프로젝트는 그대로인데 main 은 접근 위반과 똑같이 생긴 `run X does not belong to Y` 를 로그에
    // 남긴다. orchSnapshot 이 아직 null 이면(안 왔다) 없다고 단정하지 않는다 — 그때는 부르는 쪽이
    // 맞다. Run 이 사라진 뒤에 창을 닫는 것은 아래의 새 효과다.
    // **findRun 이어야 한다**(snapshot.ts): 예약 회차는 최상위 runs 에서 빠져 children 에 있으므로
    // `runs.some` 은 회차를 늘 "없다"고 답하고, 그러면 상세 창이 영원히 비어 있다.
    if (detailSnapshot !== null && !findRun(detailSnapshot, openRun.runId)) return
    let cancelled = false
    // 거부 팔을 반드시 둔다 — 위의 가드가 걸러도 main 은 저장소를 읽다 던질 수 있고, 그러면
    // DevTools 에 Uncaught (in promise) 가 뜬다. 빈 모양으로 접으면 모달은 빈 상태를 그린다.
    const journalPages = journalPagesFor?.runId === openRun.runId ? journalPagesFor.pages : 1
    void window.api.orch.runDetail(openRun.projectPath, openRun.runId, { journalPages }, openRun.runtimeId).then(
      (d) => {
        if (!cancelled) setDetail(d)
      },
      () => {
        if (!cancelled) setDetail({ events: [], layers: [], deps: {}, cyclic: [] })
      }
    )
    return () => {
      cancelled = true
    }
    // A remote Run's detail is asked again on its own row and the Runtime's reach (remoteDetailKey), not on each poll; a
    // local one on its own row (runDetailKey), not on every push of the project's snapshot (performance audit R5).
  }, [openRun, jobsProject, localRowKey, remoteRowKey, journalPagesFor, detailRetry])
  // 저널이 바빴다(stage 3 T1) — main 은 기다리지 않고 마지막으로 읽은 줄을 줬다. 잠시 뒤에 다시 묻는다.
  // 답이 여전히 바쁘면 다음 답이 또 한 번을 잡는다. 창을 닫거나 답이 바뀌면 타이머를 걷는다.
  useEffect(() => {
    if (!detail?.journal?.busy) return
    const timer = setTimeout(() => setDetailRetry((n) => n + 1), DETAIL_BUSY_RETRY_MS)
    return () => clearTimeout(timer)
  }, [detail])
  // 프로젝트가 바뀌면 닫는다 — 다른 프로젝트의 Run 을 열어 둔 채로 둘 이유가 없다
  useEffect(() => {
    setOpenRun(null)
    setDetail(null)
  }, [jobsProject])
  // Run 이 스냅샷에서 사라지면 닫는다 — 프로젝트는 그대로인데 Run 만 사라지면(worktree 제거,
  // astera reset) 위의 효과는 반응하지 않고, 창은 제목 없이 열린 채 "아직 아무 일도 없었습니다"를
  // 그린다(App.tsx 의 openRun 렌더가 orchSnapshot 에 없는 Run 을 undefined 로 넘긴다). 이 자리에
  // 두는 이유는 openRun·orchSnapshot 선언보다 아래여야 하기 때문이다 — 위로 옮기면 TDZ
  // ReferenceError 로 죽는다(타입체크는 못 잡는다). 여기서도 orchSnapshot === null 은 "없다"가
  // 아니다 — 아직 첫 조회가 오지 않았을 뿐이면 닫지 않는다.
  // Whether the open detail's Run has been in its list since it opened (detailRunGone).
  const openRunSeen = useRef(false)
  useEffect(() => {
    openRunSeen.current = false
  }, [openRun?.runId, openRun?.runtimeId])
  useEffect(() => {
    if (!openRun) return
    // The Jobs view left the screen and its snapshot with it: a null snapshot below would keep the detail open on nothing
    if (detailOffScreen({ jobsOpen, sidebarOpen })) {
      setOpenRun(null)
      return
    }
    const snap = openRun.runtimeId ? remoteSnapshot : orchSnapshot
    if ((!openRun.runtimeId && openRun.projectPath !== jobsProject) || snap === null) return
    // 위와 같은 이유로 findRun 이다 — `runs.some` 이면 회차의 상세 창이 열린 다음 프레임에 닫힌다.
    const found = findRun(snap, openRun.runId) !== undefined
    if (found) openRunSeen.current = true
    // A paired Runtime's Run just made there is not in the list until the next read: not closed for that.
    if (detailRunGone({ remote: !!openRun.runtimeId, found, seen: openRunSeen.current })) setOpenRun(null)
  }, [openRun, jobsProject, orchSnapshot, remoteSnapshot, jobsOpen, sidebarOpen])

  /** Opens a row of this computer's Jobs view in its detail, as a click on the row does: the Jobs view's own onOpenRun and
   *  a finding's Job or Run both come here. */
  const openLocalRun = (runId: string): void => {
    setDetail(null) // 이전 Run 의 상세가 한 프레임 보이지 않게 한다
    // 여는 시점의 프로젝트를 runId 와 함께 든다 — 이 스냅샷을 준 프로젝트가 그것이다
    if (jobsProject) setOpenRun({ projectPath: jobsProject, runId })
  }
  /** Where a finding's button takes the person (lifecycle design §7): it opens the place, it never acts. Policies and
   *  Credentials are Security & Access's own sections, scrolled to there; a Job or Run opens as its row in the Jobs view
   *  does, once that view has the open project's list (below). */
  const openFindingPlace = (p: FindingPlace): void => {
    const to = targetOf(p)
    if (to === null || 'section' in to) return
    if ('jobs' in to) {
      setShowSettings(false)
      // This computer's findings: its own Jobs, never a paired Runtime's
      setJobsRuntime(LOCAL)
      // And of the open project, which the view may not show (a line of the list of what needs you took it to another)
      setJobsPin(null)
      showJobs()
      setJobToOpen(to.jobs)
      return
    }
    if (to.tab === 'agentProfiles') setProfileFocus(to.profileIds)
    if (to.tab === 'remote' && to.runtimeId !== undefined) setRuntimeFocus(to.runtimeId)
    setSettingsTab(to.tab)
  }
  // The Job or Run a finding's button asked for (pendingJobStep): opened as a click on its row in the Jobs view opens it,
  // once the open project's list is there; dropped when the Jobs view left or Settings came back before that.
  useEffect(() => {
    if (jobToOpen === null) return
    const step = pendingJobStep({ id: jobToOpen, jobsShown: jobsOpen && sidebarOpen, settingsShown: showSettings, snapshot: orchSnapshot })
    if (step.do === 'wait') return
    setJobToOpen(null)
    if (step.do === 'notHere') toast.info(t('findings.open.notHere'))
    else if (step.do === 'open') openLocalRun(step.row)
  }, [jobToOpen, orchSnapshot, jobsOpen, sidebarOpen, showSettings])

  // **What needs the person** (IDE-04): this computer's lines as main keeps them (main/needs.ts), the paired Runtimes'
  // (lib/remoteNeedsWatch.ts), and which ends were seen here.
  const [localNeeds, setLocalNeeds] = useState<Need[]>([])
  useEffect(() => {
    // A push that comes before the first answer is the newer one
    let pushed = false
    const off = window.api.on('needs:changed', (items) => {
      pushed = true
      setLocalNeeds(items)
    })
    void window.api.needs.list().then(
      (items) => {
        if (!pushed) setLocalNeeds(items)
      },
      () => {}
    )
    return off
  }, [])
  /** The button's box while the list is open. */
  const [needsAnchor, setNeedsAnchor] = useState<{ right: number; bottom: number } | null>(null)
  const remoteNeeds = useRemoteNeeds(needsAnchor !== null, t('jobs.runtime.unregistered'))
  const [needsSeen, setNeedsSeen] = useState(() => readNeedsSeen(Date.now()))
  const allNeeds = useMemo<Need[]>(() => [...localNeeds, ...remoteNeeds.flatMap((r) => r.items)], [localNeeds, remoteNeeds])
  const needs = useMemo(() => shownNeeds(allNeeds, needsSeen), [allNeeds, needsSeen])
  const asking = useMemo(() => askingSessions(allNeeds), [allNeeds])
  const toggleNeeds = (): void => {
    const button = document.querySelector('.tb-needs')?.getBoundingClientRect()
    setNeedsAnchor((open) => (open !== null || button === undefined ? null : { right: button.right, bottom: button.bottom }))
  }
  // A finished Job whose detail is open was seen, from wherever it was opened
  useEffect(() => {
    if (!openRun) return
    const snap = openRun.runtimeId ? remoteSnapshot : orchSnapshot
    const row = snap ? findRun(snap, openRun.runId) : undefined
    const runs = [openRun.runId, row?.foldedRunId, row?.children?.[0]?.id]
    const seen = allNeeds.filter((n) => n.kind === 'done' && n.runtime?.id === openRun.runtimeId && 'runId' in n.open && runs.includes(n.open.runId))
    setNeedsSeen((prev) => markNeedsSeen(prev, seen, allNeeds))
  }, [openRun, allNeeds, orchSnapshot, remoteSnapshot])
  /** A line's Job, held until the Jobs view has its project's list: the view may have to go to another project, or to a
   *  paired Runtime's, first. */
  const [needToOpen, setNeedToOpen] = useState<{ project: string; runId: string; runtimeId?: string } | null>(null)
  const openNeedJob = async (project: string, runId: string, runtimeId?: string): Promise<void> => {
    if (runtimeId === undefined) {
      const same = (p: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''), window.api.platform)
      // A worktree's tab is its repository's project (main/ipc.ts orch.list): the view has that list with no other project
      const trees = await window.api.worktrees.list().catch(() => [])
      const open = currentProjectRef.current
      const here = open !== null && same(trees.find((w) => same(w.path) === same(open))?.repoPath ?? open) === same(project)
      setJobsRuntime(LOCAL)
      setJobsPin(here ? null : { project, over: open })
      setNeedToOpen({ project: here ? open : project, runId })
    } else {
      // Read first: the Jobs view goes back to this computer from a Runtime its list lacks
      const list = await window.api.remote.list().catch(() => null)
      if (!list?.some((r) => r.runtimeId === runtimeId)) return void toast.info(t('needs.gone'))
      noteServerList(list)
      setPairedRuntimes(list)
      setJobsRuntime(runtimeId)
      setNeedToOpen({ project, runId, runtimeId })
    }
    showJobs()
  }
  useEffect(() => {
    if (needToOpen === null) return
    const { project, runId, runtimeId } = needToOpen
    // The person went to another Runtime, or to another project, before it came
    if (jobsRuntime !== (runtimeId ?? LOCAL) || (runtimeId === undefined && jobsProject !== project)) return setNeedToOpen(null)
    let snapshot: OrchSnapshot | null = null
    if (runtimeId === undefined) {
      if (orchSnapshotFor.current === project) snapshot = orchSnapshot
    } else if (remoteProjectFor === runtimeId && remoteProjects !== null) {
      if (remoteProject !== project) {
        if (remoteProjects.some((p) => p.id === project)) return setRemoteProject(project)
        // Not its project any more; or the Runtime did not answer, and the view says that itself
        if (remoteProjects[0] !== UNREGISTERED_PROJECT) toast.info(t('needs.gone'))
        return setNeedToOpen(null)
      }
      if (remoteSnapshotFor.current === `${runtimeId}|${project}`) snapshot = remoteSnapshot
    }
    const step = pendingJobStep({ id: runId, jobsShown: jobsOpen && sidebarOpen, settingsShown: showSettings, snapshot })
    if (step.do === 'wait') return
    setNeedToOpen(null)
    if (step.do === 'notHere') toast.info(t('needs.gone'))
    else if (step.do === 'open') {
      setDetail(null)
      setOpenRun({ projectPath: project, runId: step.row, ...(runtimeId !== undefined ? { runtimeId } : {}) })
    }
  }, [needToOpen, jobsProject, orchSnapshot, jobsRuntime, remoteProjectFor, remoteProjects, remoteProject, remoteSnapshot, jobsOpen, sidebarOpen, showSettings])
  /** Where a line takes the person: its session's tab, or its Job's detail in the Jobs view. Nothing is answered here. */
  const openNeed = (n: Need): void => {
    setNeedsAnchor(null)
    setShowSettings(false)
    if ('runId' in n.open) return void openNeedJob(n.project.path, n.open.runId, n.runtime?.id)
    const { sessionId } = n.open
    if (n.runtime) {
      const key = remoteSessionKey(n.runtime.id, sessionId)
      const tabbed = remoteSessionsRef.current.find((r) => r.key === key)
      if (tabbed) return openRemoteSession(tabbed)
      if (n.unsure) return void toast.error(t('needs.remote.down', { name: n.runtime.name }))
      return void openRemoteWorker(n.runtime.id, sessionId)
    }
    // A session that ended, its tab with it, since the line was drawn. An agent's own opens with no tab too
    const tab = layoutRef.current && groupOfTab(layoutRef.current, sessionTab(sessionId))
    if (!tab && !isAcpSessionId(sessionId) && !isAgentTerminalId(sessionId)) return void toast.info(t('needs.gone'))
    goToSessionRef.current(sessionId)
  }
  /** The mark of an agent that is neither Claude nor Codex, as its tab draws it. */
  const needMark = (n: Need): React.ReactNode | null => {
    if (!('sessionId' in n.open) || n.runtime || n.agent?.id) return null
    const { sessionId } = n.open
    const g = agentTabs.find((a) => a.sessionId === sessionId)
    if (g) return <AgentBadge kind={g.preset} agentId={g.plugin} />
    const a = acpTabs.find((x) => x.id === sessionId)
    return a ? <AgentBadge kind={agentBadgeKindOf(a.agentId) ?? 'custom'} agentId={a.agentId} /> : null
  }

  // Whether RunConfigManager is actually on screen — gates both its render below and the shortcut
  // suppression right after it. The dialog is pinned to the project (and context) it was opened
  // with, not the live currentProject, so this is just "was it opened" — managerFor going null on
  // close drops the suppression in the same render as the unmount.
  const runManagerVisible = managerFor !== null || serverManagerShown
  // OR-ed onto the value the other modals already set above — runManagerVisible depends on
  // currentProject, which is not computed yet at that point in the component. The history modal joins
  // the same chain: while it is open the shortcuts must not reach the workbench behind it.
  // newRunOpen joins for the same reason — it has a text input (objective), and without this a global
  // shortcut key would reach the workbench behind the modal while that field has focus.
  modalOpenRef.current = modalOpenRef.current || paletteOpen !== null || contextPreview !== null || runManagerVisible || openRun !== null || newRunOpen !== null || remoteNewRunOpen || sourceJobOpen !== null || kubeOps.dialog !== null || liveWrites.dialog !== null || forwardDialog !== null
  // Three more dialogs with a backdrop, under the conditions they are drawn on below: the remote sessions dialog, a
  // block-mode update campaign's gate, and the first-run question. Without them a shortcut or the palette acted on
  // the workbench behind them, and Escape in the palette also dismissed the first-run question for good.
  modalOpenRef.current = modalOpenRef.current || remoteDialog !== null || campaign?.mode === 'block' || (firstRunAsked === false && accounts.length > 0)

  // Mirrors currentProject into a ref — avoids a stale closure in the run:status subscription effect
  const currentProjectRef = useRef(currentProject)
  currentProjectRef.current = currentProject

  /** A folder a terminal link named (D2, 2026-10-14). The explorer shows its folder (the pinned one, else the current
   *  project), so a folder under it is revealed there; any other opens in the system file manager (files.openFolder,
   *  which opens folders only). A folder inside the pinned folder keeps the pin. One outside it but under the current
   *  project clears the pin, so the explorer follows the tab again and reveals it as before the pin. One under neither
   *  keeps the pin: the explorer would show nothing either way (explorer open folder design). */
  const [explorerReveal, setExplorerReveal] = useState<FolderReveal | null>(null)
  const revealSeqRef = useRef(0)
  const openLinkedFolder = (folder: string): void => {
    const keepPin = explorerPin !== null && revealKeepsPin(explorerPin, folder)
    const root = keepPin ? explorerPin : currentProjectRef.current
    const action = folderLinkAction(folder, root)
    if (action.kind === 'explorer' && root) {
      if (explorerPin !== null && !keepPin) followExplorerTab()
      showExplorer()
      revealSeqRef.current += 1
      setExplorerReveal({ root, segments: action.segments, seq: revealSeqRef.current })
      return
    }
    void window.api.files.openFolder(folder).catch((err: unknown) => toast.error(errText(err)))
  }

  /** bottomRoot 를 ref 로 비춘다 — 비동기 흐름 중에 루트가 바뀌었는지 보는 데 쓴다(openTerminal).
   *  currentProjectRef 로는 안 된다: 프로젝트가 없을 때 그쪽은 null 이고 bottomRoot 는 홈이다. */
  const bottomRootRef = useRef<string | null>(null)

  // 탭 줄은 이제 페인마다 있고 그 내용은 트리(leaf.tabIds)가 정한다 — 전역 한 줄과 그 폴백은 사라졌다.
  // 어떤 프로젝트의 세션인지로 거르지도 않는다: 페인에 담긴 것이 곧 그 페인이 보여주는 것이다.

  /** 페인 하나의 에디터 본문. PaneGrid가 페인마다 슬롯을 잡고 그 안에 이것을 그린다.
   *
   *  에디터는 페인당 하나다 — 같은 페인에서 파일 탭을 오갈 때 이 FileEditor가 재사용되고, path만
   *  바뀐다. 되돌리기와 스크롤을 이어 주는 EditorStateCache는 App이 계속 소유하므로 페인이 여럿이어도
   *  캐시는 하나다.
   *
   *  FileEditor는 로딩·오류 중에도 언마운트되면 안 된다 — 언마운트는 EditorView를 destroy하고 되돌리기
   *  이력을 지운다. 그래서 오버레이는 위에 덮을 뿐이고, 활성 탭이 세션으로 바뀔 때도 슬롯이 display로만
   *  숨는다(PaneGrid의 lastFileOfPane). */
  /** 마크다운으로 다룰 확장자. edit.ts 의 LANG_BY_EXT 가 markdown 으로 잡는 둘과 같다 */
  const isMarkdownPath = (p: string): boolean => /\.(md|markdown)$/i.test(p)
  /** paneId 를 쓰는 이유: FileEditor 는 파일 탭이 아니라 페인 하나당 하나이고(위 주석), path 만
   *  바뀌며 그 페인 안에서 재사용된다 — onViewChange 는 그 인스턴스의 마운트·언마운트에서만 불리고
   *  파일이 바뀔 때는 다시 불리지 않는다. 그래서 이 뷰를 파일 탭 id 로 저장하면(예전 코드) 한 페인에서
   *  두 번째로 여는 마크다운 파일은 영원히 null 을 받는다 — 뷰는 첫 파일에서 그대로인데 map 의 키는
   *  새 파일 것이길 기대하기 때문이다. 페인 id 로 저장하면 "이 페인의 지금 뷰"가 항상 맞다.
   */
  const renderEditor = (paneId: string, fileTabId: string, focused: boolean): React.ReactNode => {
    const f = fileTabs.find((t) => t.id === fileTabId)
    const buf = fileBuffers[fileTabId]
    if (!f || !buf) return null
    /** The overlay the rendered view shows: the toolbar's eye is on and the file has an overlay to apply through. */
    const renderOverlay = kubeEditor.renderOpen(f.path) ? (kubeEditor.entries[f.path]?.view?.overlay ?? null) : null
    const editor = (
      <FileEditor
        path={f.path}
        content={buf.content}
        readOnly={buf.readOnly}
        cache={editorCacheRef.current}
        focused={focused}
        onRetire={retireEditorState}
        onViewChange={(view) => setMdViews((prev) => ({ ...prev, [paneId]: view }))}
        // Taken by its path, whatever the pane shows by now (second pass R2-1, final review m1): the editor sends its text
        // a moment after the keys, and reads the text and its path together, so the pair is always one file's.
        onChange={(fromPath, next) => {
          const target = fileTabsRef.current.find((t) => t.path === fromPath)
          if (!target) return
          dropReveal(target.id)
          setBufferContent(target.id, next)
        }}
        onSave={(fromPath) => {
          const target = fileTabsRef.current.find((t) => t.path === fromPath)
          if (target) saveFile(target.id)
        }}
        // Only once the buffer has loaded successfully — a request for a file still being read waits
        // here, and one whose read failed has no content to reveal into
        reveal={buf.loading || buf.error ? undefined : pendingReveal[f.id]}
        onRevealed={() => dropReveal(f.id)}
        onInteract={() => dropReveal(f.id)}
      />
    )
    return (
      <div className="workbench-body">
        <div className="file-editor-wrap">
          {buf.readOnly && !buf.loading && !buf.error && (
            <div className="file-truncated">{t('files.editor.readOnlyReason')}</div>
          )}
          {buf.conflict && (
            <div className="file-conflict">
              {t('files.editor.conflictChanged')}
              <button onClick={() => reloadBufferFromDisk(f.id)}>{t('files.editor.reload')}</button>
              <button onClick={() => setFileBuffers((prev) => (prev[f.id] ? { ...prev, [f.id]: { ...prev[f.id], conflict: false } } : prev))}>{t('files.editor.keepMine')}</button>
            </div>
          )}
          {/* A stable slot beside the banners: the editor's parent chain below never changes element type. */}
          {kubeKinds[f.path] !== undefined && kubeKinds[f.path] !== 'plain' && (
            <KubeEditorStrip
              path={f.path}
              kind={kubeKinds[f.path]}
              projectRoot={f.projectRoot}
              editor={kubeEditor}
              busy={kubeOps.busy}
              onOpenSettings={() => {
                setSettingsTab('kubernetes')
                setShowSettings(true)
              }}
            />
          )}
          {/* markdown=false 여도 MarkdownSplit 은 항상 렌더된다 — {md ? <MarkdownSplit/> : editor}
              삼항연산자였을 때는 이 자리의 엘리먼트 타입이 파일을 오갈 때마다 MarkdownSplit↔FileEditor
              로 바뀌어, 같은 페인에서 .md 파일과 비-.md 파일 사이를 전환하기만 해도 리액트가 FileEditor
              를 언마운트·재마운트해 되돌리기 이력을 지웠다(MarkdownSplit.tsx 상단 주석 참고). 이제
              이 위치는 항상 <MarkdownSplit> 이고, 툴바·리사이저·프리뷰를 그리는지는 그 컴포넌트 내부의
              markdown 프롭이 결정한다. */}
          <MarkdownSplit
            markdown={isMarkdownPath(f.path)}
            mode={mdModes[f.id] ?? defaultMdMode()}
            onModeChange={(mode) => setMdMode(f.id, mode)}
            text={buf.content}
            docPath={f.path}
            rootPath={isUnder(f.projectRoot, f.path) ? f.projectRoot : undefined}
            onOpenFile={openProjectFile}
            onSave={() => saveFile(f.id)}
            editor={editor}
            editorView={mdViews[paneId] ?? null}
            asideOpen={renderOverlay !== null}
            aside={renderOverlay !== null && <KustomizePreview overlayDir={renderOverlay} patchText={buf.content} refreshKey={buf.savedContent} />}
          />
          {buf.loading && <div className="file-overlay">{t('files.editor.loading')}</div>}
          {!buf.loading && buf.error && <div className="file-overlay">{buf.error}</div>}
        </div>
      </div>
    )
  }

  /** A server file tab's body (remote workspace screens design §2.5): where it is, why it is read-only when it is, and
   *  the editor, keyed by the tab id so its language comes from the extension and its cache never meets a local path. */
  const renderServerFile = (paneId: string, tabId: string, focused: boolean): React.ReactNode => {
    const f = serverFileTabs.find((x) => x.id === tabId)
    const buf = serverBuffers[tabId]
    if (!f || !buf) return null
    const lockLine =
      buf.lock === 'pairing'
        ? t('workspace.server.file.readOnlyPairing')
        : buf.lock === 'binary'
          ? t('files.editor.binaryUnsupported')
          : buf.lock === 'large'
            ? t('files.editor.readOnlyReason')
            : buf.lock === 'outside'
              ? t('workspace.server.file.outside')
              : buf.lock === 'offline'
                ? t(serverLinkOf(f.runtimeId).refused?.title ?? 'workspace.server.link.stale')
                : buf.lock === 'gone'
                  ? t('workspace.server.file.gone')
                  : null
    return (
      <div className="workbench-body" data-pane={paneId}>
        <div className="file-editor-wrap">
          <div className="server-crumb" title={f.serverPath}>
            <span>{f.runtimeName}</span>
            <span className="server-crumb-sep">›</span>
            <span>{f.projectName}</span>
            <span className="server-crumb-sep">›</span>
            <span className="server-crumb-path">{f.rel}</span>
          </div>
          {lockLine !== null && !buf.loading && (
            <div className="file-truncated">
              {lockLine}
              {(buf.lock === 'large' || buf.lock === 'binary') && serverCaps(pairedRuntimes.find((r) => r.runtimeId === f.runtimeId)).chunk && (
                <button type="button" className="file-truncated-action" onClick={() => void startServerDownload(f, f.rel, t('workspace.server.download.failed'))}>
                  {t('workspace.server.download.start')}
                </button>
              )}
            </div>
          )}
          {buf.changedOnServer && <div className="file-conflict">{t('workspace.server.file.changed')}</div>}
          {/* Always the split, whatever the file (renderEditor's rule): the editor's place never changes element type */}
          <MarkdownSplit
            markdown={isMarkdownPath(f.rel)}
            mode={mdModes[f.id] ?? defaultMdMode()}
            onModeChange={(mode) => setMdMode(f.id, mode)}
            text={buf.content}
            docPath={f.serverPath}
            rootPath={rootOfServerTab(f).path}
            onOpenFile={(abs) => openServerLink(f, abs)}
            onExternal={(url) => {
              if (!isLoopbackUrl(url)) return false
              openRemoteUrl(remoteCtxOfRoot(rootOfServerTab(f)), url)
              return true
            }}
            onSave={() => void serverFlow.save(f.id)}
            editorView={serverMdViews[paneId] ?? null}
            images={serverImagesOf(f)}
            editor={
              <FileEditor
                path={f.id}
                content={buf.content}
                readOnly={buf.lock !== null || buf.loading || buf.error !== null}
                cache={editorCacheRef.current}
                focused={focused}
                onRetire={retireServerEditorState}
                onViewChange={(view) => setServerMdViews((prev) => ({ ...prev, [paneId]: view }))}
                onChange={(fromId, next) => {
                  dropReveal(fromId)
                  serverFlow.setContent(fromId, next)
                }}
                onSave={(fromId) => void serverFlow.save(fromId)}
                reveal={buf.loading || buf.error ? undefined : pendingReveal[f.id]}
                onRevealed={() => dropReveal(f.id)}
                onInteract={() => dropReveal(f.id)}
              />
            }
          />
          {buf.loading && <div className="file-overlay">{buf.lock === 'waiting' ? t('workspace.server.file.waiting') : t('files.editor.loading')}</div>}
          {!buf.loading && buf.error && buf.lock !== 'gone' && <div className="file-overlay">{buf.error}</div>}
        </div>
      </div>
    )
  }

  /** Picked a record from the How It Works sidebar. If it is already open, activates that tab; if
   *  not, opens it as a new tab in the active pane — the two cases are not split here because
   *  placeTab's intoGroup already does "activate it if it's in the tree, don't reinsert it" itself.
   *
   *  **Builds a tab record along with it** — same place, same reason as openFile building a FileTab.
   *  The title and the project are pinned into that record, so moving to another project does not
   *  cost this tab its name or its ×, and clicking it again returns to its own project.
   *
   *  **Why the declaration sits here**: the body reads currentProject. This file has a history of
   *  that reference dying to a TDZ error when declared above that const (see the comment on the two
   *  effects above), so everything that reads it stays below. */
  const openRecordTab = (recordId: string): void => {
    // Only looked up in the current project's understanding. If the project was just switched and the
    // cache is still the previous one, this would pick up A's record and produce a tab whose
    // projectRoot is B alone — a tab no cached understanding would ever draw
    const record =
      understanding?.root === currentProject
        ? understanding.data?.records.find((r) => r.id === recordId)
        : undefined
    // Reached from a sidebar row's click, so in the normal path both exist. Without either this would
    // be a tab with no name and no project, so do nothing — the same choice openFile makes when it
    // has no root
    if (!currentProject || !record) return
    const id = recordTab(recordId)
    // Named as How It Works names it: a Job made from a ticket by the sentence that names the ticket (G8 demo)
    const tab: RecordTab = { id, recordId, title: requestShownOf(record.request), projectRoot: currentProject }
    // Reopening the same tab id replaces it. `record:<id>` carries no project, so two projects
    // sharing a record id would share one tab — keeping the earlier record would let a tab just
    // opened from B draw A's explanation. The one just pressed wins.
    setRecordTabs((prev) =>
      prev.some((x) => x.id === id) ? prev.map((x) => (x.id === id ? tab : x)) : [...prev, tab]
    )
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }

  /** Opens a preview tab on `url` in the current project, or reuses the one already showing it.
   *
   *  Reuse navigates: a second click on the console link after a dev server restart should show a
   *  fresh page, not a second tab and not a dead one. The address is compared normalised (the
   *  preview design, decision 8). `awaitRunId` marks the run whose server the page waits for (§4);
   *  a reuse without one clears it — a manual click must not keep waiting on an old run. */
  const openBrowserTab = (url: string, opts?: { awaitRunId?: string }): void => {
    const root = currentProjectRef.current
    if (!root) return
    const target = normalizeUrl(url)
    if (!target) return
    // Never a remote preview tab: its address is this computer's only by a forward, and it belongs to its Runtime
    // (remote preview design §7.5)
    const existing = browserTabsRef.current.find(
      (b) => !b.remote && b.projectRoot === root && normalizeUrl(b.url) === target
    )
    if (existing) {
      setBrowserTabs((prev) =>
        prev.map((b) => (b.id === existing.id ? { ...b, url: target, awaitRunId: opts?.awaitRunId } : b))
      )
      setBrowserNonce((prev) => ({ ...prev, [existing.id]: (prev[existing.id] ?? 0) + 1 }))
      selectWorkbenchTab(existing.id)
      return
    }
    const id = browserTab(crypto.randomUUID())
    setBrowserTabs((prev) => [...prev, { id, url: target, title: '', projectRoot: root, awaitRunId: opts?.awaitRunId }])
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  // The run:status subscription (registered once) opens previews through this — same reason as closeWorkbenchTabRef
  const openBrowserTabRef = useRef(openBrowserTab)
  openBrowserTabRef.current = openBrowserTab

  /** Remote tabs whose ask for a forward main refused (remote preview design §7.6): what each says until Retry. */
  const [remoteRefusals, setRemoteRefusals] = useState<Record<string, PreviewFailure>>({})
  /** Remote tabs whose ask is in flight, each with that ask, and addresses being opened: a second selection or click
   *  opens nothing more, and waits for the same answer. */
  const remoteConnecting = useRef(new Map<string, Promise<void>>())
  const remoteOpening = useRef(new Set<string>())
  /** Asks main for the forward of a remote address, as `tabId`'s: the one place this window asks (remote preview
   *  design §7.3). A call that itself failed is a refusal with no code of main's. */
  const askRemoteForward = (runtimeId: string, to: RemoteAddress, tabId: string): Promise<PreviewOpenAnswer | { ok: false; code: 'FAILED'; message: string }> =>
    window.api.remote.preview.open({ runtimeId, target: to.target, port: to.port, tabId }).catch(() => ({ ok: false as const, code: 'FAILED' as const, message: '' }))
  /** The one entry every surface that shows a remote's own address calls (remote preview design §7.2, §7.3, §7.5): the
   *  gate's notice, the forward, then the tab by the reuse rule. A person's act alone reaches it (a link pressed, the
   *  tab's address field, the Open of an offer, a run this window started): what a page asks for is taken to a forward
   *  that stands, or offered (openOnStandingForward). */
  const openRemoteAddress = async (a: RemoteCtx & { url: string; awaitRunId?: string }): Promise<void> => {
    const to = remoteAddressOf(a.url)
    if (!to) {
      // The remote's loopback, but nothing a forward can lead to (a port no listener has, a sign-in in the address):
      // said, and never left to this computer, where the same address is another program's
      const said = refusalNotice('BAD_TARGET', a.url)
      toast.info(t(said.key, said.params))
      return
    }
    // Said at once. A Runtime the list has not brought yet is not refused here: main is asked, and its answer is said
    const notice = gateNotice(pairedRuntimesRef.current.find((r) => r.runtimeId === a.runtimeId))
    if (notice) {
      toast.info(t(notice))
      return
    }
    const opening = JSON.stringify([a.runtimeId, a.root?.projectId ?? null, a.url])
    if (remoteOpening.current.has(opening)) return
    remoteOpening.current.add(opening)
    const id = browserTab(crypto.randomUUID())
    const answer = await askRemoteForward(a.runtimeId, to, id)
    remoteOpening.current.delete(opening)
    if (!answer.ok) {
      const said = refusalNotice(answer.code, a.url)
      toast.info(t(said.key, said.params))
      return
    }
    const localUrl = localUrlOf(a.url, answer.local, { ipv6: answer.ipv6 })
    const existing = browserTabsRef.current.find((b) => sameRemoteTab(b, { runtimeId: a.runtimeId, projectId: a.root?.projectId ?? null, localUrl }))
    if (existing) {
      // The tab that is there uses the forward as itself, so the use asked for under the new id is given back. One that
      // has no forward yet (restored, or refused before) has its own first: given back before that, the forward would
      // be without a user for a moment, end, and start over
      if (existing.remote?.forwardId === null) await connectRemoteTabRef.current(existing.id)
      void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId: id })
      setBrowserTabs((prev) => prev.map((b) => (b.id === existing.id ? { ...b, url: localUrl, awaitRunId: a.awaitRunId } : b)))
      setBrowserNonce((prev) => ({ ...prev, [existing.id]: (prev[existing.id] ?? 0) + 1 }))
      selectWorkbenchTab(existing.id)
      return
    }
    const root = a.root ? { projectId: a.root.projectId, projectName: a.root.projectName, path: a.root.path } : undefined
    const remote = { runtimeId: a.runtimeId, runtimeName: a.runtimeName, ...(root ? { root } : {}), target: to.target, port: to.port, forwardId: answer.forwardId, local: answer.local, ipv6: answer.ipv6 }
    setBrowserTabs((prev) => [...prev, { id, url: localUrl, title: '', projectRoot: '', awaitRunId: a.awaitRunId, partition: remotePreviewPartition(a.runtimeId), remote }])
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  const openRemoteAddressRef = useRef(openRemoteAddress)
  openRemoteAddressRef.current = openRemoteAddress
  /** The remote runs whose preview was opened, or refused, already: once per run. */
  const previewOffered = useRef(new Set<string>())
  useEffect(() => {
    // A remote run this window started is running: its configuration's preview address, when it is the remote's own,
    // opens as a remote preview with that run as the one the tab waits for (remote preview design §7.7). Once per run,
    // so a Runtime that may not have a preview says so once
    const root = serverRunRoot
    if (!root) return
    for (const p of runsToPreview({ rows: serverRuns.rows, ownLaunches: serverRuns.ownLaunches, configs: serverRunConfigs, offered: previewOffered.current })) {
      previewOffered.current.add(p.runId)
      void openRemoteAddressRef.current({ ...remoteCtxOfRoot(root), url: p.url, awaitRunId: p.runId })
    }
  }, [serverRuns.rows, serverRuns.ownLaunches, serverRunConfigs])
  /** A remote tab without a forward asks for one as itself (remote preview design §7.8): a restored tab once the
   *  person selects it, a refused one on Retry. Nothing of the tab is loaded before it has one. */
  const connectRemoteTab = (tabId: string): Promise<void> => {
    const going = remoteConnecting.current.get(tabId)
    if (going) return going
    const r = browserTabsRef.current.find((b) => b.id === tabId)?.remote
    if (!r || r.forwardId !== null) return Promise.resolve()
    const ask = (async (): Promise<void> => {
      setRemoteRefusals(({ [tabId]: _was, ...rest }) => rest)
      const answer = await askRemoteForward(r.runtimeId, { target: r.target, port: r.port }, tabId)
      remoteConnecting.current.delete(tabId)
      // Closed while main was asked: the use it was given is given back
      if (!browserTabsRef.current.some((b) => b.id === tabId)) {
        if (answer.ok) void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId })
        return
      }
      if (!answer.ok) {
        setRemoteRefusals((m) => ({ ...m, [tabId]: refusedAs(answer.code) }))
        return
      }
      setBrowserTabs((prev) => prev.map((b) => (b.id === tabId ? connectedRemoteTab(b, answer) : b)))
    })()
    remoteConnecting.current.set(tabId, ask)
    return ask
  }
  const connectRemoteTabRef = useRef(connectRemoteTab)
  connectRemoteTabRef.current = connectRemoteTab
  // A restored remote tab the person selected is no longer held: it asks for its forward, as a local tab then loads.
  // One main refused waits for Retry
  const remoteTabsToConnect = browserTabs.filter((b) => b.remote && b.remote.forwardId === null && !heldTabs.has(b.id) && remoteRefusals[b.id] === undefined)
  const remoteTabsToConnectKey = remoteTabsToConnect.map((b) => b.id).join('\n')
  useEffect(() => {
    for (const id of remoteTabsToConnectKey.split('\n')) if (id) void connectRemoteTabRef.current(id)
  }, [remoteTabsToConnectKey])
  /** Every forward main told this window about, by its id (remote preview design §7.4). */
  const remotePreviews = useRemotePreviews()
  useEffect(() => {
    // A forward that came up on another local port (the first was taken here): its tabs' own pages go with it
    const moved = browserTabsRef.current.filter((b) => {
      const f = b.remote?.forwardId ? remotePreviews[b.remote.forwardId] : undefined
      return f !== undefined && b.remote?.local !== f.local
    })
    if (moved.length === 0) return
    const ids = new Set(moved.map((b) => b.id))
    // Only a tab whose page is on the forward loads again: a page elsewhere is left as it is
    const reload = moved.filter((b) => {
      const f = b.remote?.forwardId ? remotePreviews[b.remote.forwardId] : undefined
      return f !== undefined && reloadsOnMove(b, f.local)
    })
    setBrowserTabs((prev) =>
      prev.map((b) => {
        const f = b.remote?.forwardId ? remotePreviews[b.remote.forwardId] : undefined
        return f !== undefined && ids.has(b.id) ? movedRemoteTab(b, f.local) : b
      })
    )
    if (reload.length > 0) setBrowserNonce((prev) => ({ ...prev, ...Object.fromEntries(reload.map((b) => [b.id, (prev[b.id] ?? 0) + 1])) }))
  }, [remotePreviews])
  useEffect(() => {
    // A forward a tab came from that listens on another port now: the tab knows it by the new one, so a page's link
    // back to that port is turned into the number it has here. Nothing is loaded again: the page is on another forward
    if (browserTabsRef.current.some((b) => heldRefreshed(b, remotePreviews) !== b)) setBrowserTabs((prev) => prev.map((b) => heldRefreshed(b, remotePreviews)))
  }, [remotePreviews])
  /** The forwards already known dropped, so each drop asks about its Runtime's link once. */
  const droppedForwards = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    // A forward that just dropped: main's restarts wait while the Runtime's link is down, and what this app knows of
    // a link moves only when something asks, so the link is asked about now; while it stays down the poll of the
    // servers in view keeps asking, and main starts the forward again once it is back
    const now = newlyDropped(browserTabsRef.current, remotePreviews, droppedForwards.current)
    droppedForwards.current = now.dropped
    for (const id of now.runtimes) void pingServer(id)
  }, [remotePreviews])

  /** Main asks for a session's agent tab on its first open(). One per session, found by session; a
   *  request for a session that already has one is a no-op. Placed in the background: the agent
   *  appearing must not take the tab or the focus the user is on. */
  const openAgentTab = (sessionId: string, cwd: string, url: string, partition: string): void => {
    if (browserTabsRef.current.some((b) => b.agentSessionId === sessionId)) return
    const id = browserTab(crypto.randomUUID())
    setBrowserTabs((prev) => [...prev, { id, url, title: '', projectRoot: cwd, agentSessionId: sessionId, partition }])
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current, background: true })
    setLayout(placed.root)
  }
  const openAgentTabRef = useRef(openAgentTab)
  openAgentTabRef.current = openAgentTab
  const [mirrors, setMirrors] = useState<Mirrors>({})
  const mirrorsRef = useRef<Mirrors>({})
  /** The Host showed workspaces for these sessions: their mirror tabs, placed once and in the
   *  background, the openAgentTab rule (the agent's work must not take the tab the person is on). The
   *  ref moves with the tree (setLayout is write-through), so two workspaces that open before a render
   *  both keep their tab (fix round 1: the second placement overwrote the first). */
  const openAppTabs = (sessionIds: string[]): void => {
    const root = placeAppTabs(layoutRef.current, sessionIds, activePaneIdRef.current)
    if (root === layoutRef.current) return
    setLayout(root)
  }
  const openAppTabsRef = useRef(openAppTabs)
  openAppTabsRef.current = openAppTabs
  const takeMirrors = (next: Mirrors, prev: Mirrors): void => {
    // A frame for an open workspace changes nothing here: it went to mirrorFrames (second pass R2-3).
    if (next === prev) return
    mirrorsRef.current = next
    setMirrors(next)
    const opened = newlyOpened(prev, next)
    if (opened.length > 0) openAppTabsRef.current(opened)
  }
  const closeAgentTab = (sessionId: string): void => {
    const b = browserTabsRef.current.find((x) => x.agentSessionId === sessionId)
    if (b) closeWorkbenchTab(b.id)
  }
  const closeAgentTabRef = useRef(closeAgentTab)
  closeAgentTabRef.current = closeAgentTab

  /** The one link rule (core/preview/url.ts): a loopback address opens in a preview tab, anything else
   *  in the system browser, and Ctrl (Cmd on macOS) inverts; with no project open everything goes to the system
   *  browser. Every xterm's URL link of this computer, a local preview's popups and a port forward's Open land here;
   *  what a paired Runtime printed goes through openRemoteUrl first. */
  const openUrl = (url: string, ev?: { ctrlKey: boolean; metaKey: boolean }): void => {
    const modifier = !!ev && (ev.ctrlKey || ev.metaKey)
    if (linkDestination(url, { modifier, hasProject: currentProjectRef.current !== null }) === 'preview') openBrowserTab(previewTargetOf(url))
    else void window.api.system.openExternal(url)
  }
  /** The link rule of every surface that shows what a paired Runtime printed (remote preview design §7.2): an address
   *  on the remote's loopback is the remote's own, never this computer's port of that number, so it opens its remote
   *  preview, whatever the modifier (the system browser could not reach it); any other goes the ordinary way. */
  const openRemoteUrl = (ctx: RemoteCtx, url: string, ev?: { ctrlKey: boolean; metaKey: boolean }): void => {
    if (isLoopbackUrl(url)) {
      void openRemoteAddress({ ...ctx, url })
      return
    }
    openUrl(url, ev)
  }
  /** A link in a remote run's console: the run's Runtime and project. */
  const openServerRunUrl = (url: string, ev?: { ctrlKey: boolean; metaKey: boolean }): void => {
    if (serverRunRoot) openRemoteUrl(remoteCtxOfRoot(serverRunRoot), url, ev)
    else openUrl(url, ev)
  }
  /** A link in a paired Runtime's session, its terminal or its chat: the session's Runtime, and the registered project
   *  that holds the session's folder when there is one. */
  const openRemoteSessionUrl = (session: RemoteSessionRef, url: string, ev?: { ctrlKey: boolean; metaKey: boolean }): void => {
    const { runtimeId } = session
    const name = runtimeName(runtimeId)
    const p = session.cwd ? serverProjectOfCwd(session.cwd, serverProjects[runtimeId] ?? [], pairedRuntimesRef.current.find((r) => r.runtimeId === runtimeId)?.platform) : null
    const root: RemoteRoot | null = p ? { kind: 'remote', runtimeId, runtimeName: name, projectId: p.id, projectName: p.name, path: p.path } : null
    openRemoteUrl({ runtimeId, runtimeName: name, root }, url, ev)
  }
  /** What a remote session's printed paths and sent files open by (remote render and outputs design §7.8): the Runtime
   *  resolves them against the registered project that holds the session's folder, and what it names opens as that
   *  project's file. None for a session outside every project, and for a Runtime that resolves no links. */
  const remoteLinksHeld = useRef(new Map<string, { sig: string; links: RemoteSessionLinks }>())
  // What was kept for a session that is no longer open is let go
  useEffect(() => {
    const open = new Set(remoteSessions.map((r) => r.key))
    for (const key of [...remoteLinksHeld.current.keys()]) if (!open.has(key)) remoteLinksHeld.current.delete(key)
  }, [remoteSessions])
  const remoteSessionLinks = (session: RemoteSessionRef): RemoteSessionLinks | null => {
    const { runtimeId } = session
    const runtime = pairedRuntimesRef.current.find((r) => r.runtimeId === runtimeId)
    const p = session.cwd ? serverProjectOfCwd(session.cwd, serverProjects[runtimeId] ?? [], runtime?.platform) : null
    const resolvePath = remoteLinkResolver({ runtimeId, capabilities: runtime?.capabilities, projectId: p?.id ?? null, cwd: session.cwd })
    if (!p || resolvePath === null) return null
    const root: RemoteRoot = { kind: 'remote', runtimeId, runtimeName: runtimeName(runtimeId), projectId: p.id, projectName: p.name, path: p.path }
    // The same object while nothing it is made of changed: a chat's rows read the opener from a context, and a new one
    // every draw would draw every row again
    const sig = JSON.stringify([root, session.cwd])
    const held = remoteLinksHeld.current.get(session.key)
    if (held?.sig === sig) return held.links
    const links: RemoteSessionLinks = {
      resolvePath,
      onOpenFile: (rel, at) => openServerFileRef.current(root, rel, at.line !== undefined ? { line: at.line, ...(at.col !== undefined ? { col: at.col } : {}) } : undefined),
      onOpenSentFile: (file) =>
        void resolvePath(file).then((rel) => (rel === null ? toast.error(tRef.current('media.error.cannotOpen')) : openServerFileRef.current(root, rel)))
    }
    remoteLinksHeld.current.set(session.key, { sig, links })
    return links
  }
  const serverRunSourceOf = (runId: string): RunConsoleSource => {
    const root = serverRunRoot!
    const row = serverRuns.rows.find((r) => r.runId === runId)
    const a = { runtimeId: root.runtimeId, runId, ptyId: row?.ptyId ?? null, readOnly: serverRunReadOnly }
    const want = serverRunSourceKey(a)
    const held = serverRunSources.current.get(runId)
    if (held?.key === want) return held
    // A run the Host took along is ended here with no exit code (serverRuns.ts, endedWithHost)
    const endedItself = (): boolean => {
      const now = serverRunRows.current.find((r) => r.runId === runId)
      return now?.status === 'exited' && (now.exitCode !== undefined || now.stopped === true)
    }
    const made = serverRunSource({ ...a, endedItself, call: remoteCall, bus: sessionBus, api: window.api.remoteSessions, on: window.api.on, t: (key) => t(key) })
    serverRunSources.current.set(runId, made)
    return made
  }
  /** The tab a preview guest is in: main names the guest whose page asked. */
  const tabOfGuest = (guestId: number): BrowserTab | undefined => {
    const id = browserGuests.current.get(guestId)
    return id === undefined ? undefined : browserTabsRef.current.find((b) => b.id === id)
  }
  const tabOfGuestRef = useRef(tabOfGuest)
  tabOfGuestRef.current = tabOfGuest
  /** Loads another address into a browser tab, in place. */
  const moveBrowserTab = (tabId: string, url: string): void => {
    setBrowserTabs((prev) => prev.map((b) => (b.id === tabId ? { ...b, url } : b)))
    setBrowserNonce((prev) => ({ ...prev, [tabId]: (prev[tabId] ?? 0) + 1 }))
  }
  /** The remote tabs whose page is on a loopback port that is not their forward's, each with that port (remote preview
   *  design §7.5). */
  const strayTabs = browserTabs.flatMap((b) => {
    const port = strayOf(b)
    return port === null ? [] : [`${b.id}\n${port}`]
  })
  const strayTabsKey = strayTabs.join('\n\n')
  const remoteJoining = useRef(new Set<string>())
  /** A remote tab's page is on another loopback port than its forward's: a page's own move to a port the Runtime has
   *  open, which stays in the tab, or the person's way back in the tab's history. Main says whether that port is one of
   *  the Runtime's forwards. It is: the tab is on that forward now and uses it, so the forward does not end under the
   *  page when the tab it was opened for closes. It is not: main's own rule lets no port of this computer load in the
   *  tab (main/preview/remoteFrames.ts), so this is a forward that is not up yet, and the tab goes to the same page on
   *  its own forward, keeping its place. Nothing here opens a forward. */
  const settleStrayTab = async (tabId: string, port: number): Promise<void> => {
    const key = `${tabId}\n${port}`
    const r = browserTabsRef.current.find((b) => b.id === tabId)?.remote
    if (!r || remoteJoining.current.has(key)) return
    remoteJoining.current.add(key)
    const answer = await window.api.remote.preview
      .join({ runtimeId: r.runtimeId, local: port, tabId })
      .catch(() => ({ ok: false as const }))
    remoteJoining.current.delete(key)
    const tab = browserTabsRef.current.find((b) => b.id === tabId)
    // Closed, or on another page by now: a use the tab does not keep is given back
    if (!tab?.remote || strayOf(tab) !== port) {
      if (answer.ok && !(tab && forwardIdsOf(tab).includes(answer.forwardId))) void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId })
      return
    }
    if (answer.ok) setBrowserTabs((prev) => prev.map((b) => (b.id === tabId ? joinedRemoteTab(b, answer) : b)))
    else {
      const home = strayHome(tab)
      if (home !== null) moveBrowserTab(tabId, home)
    }
  }
  const settleStrayTabRef = useRef(settleStrayTab)
  settleStrayTabRef.current = settleStrayTab
  useEffect(() => {
    for (const key of strayTabsKey.split('\n\n')) {
      const [tabId, port] = key.split('\n')
      if (tabId) void settleStrayTabRef.current(tabId, Number(port))
    }
  }, [strayTabsKey])
  /** The offer to open a port that stands now, by tab: a page that keeps asking, for one port or for many, has one. */
  const portOffers = useRef(new Map<string, number>())
  /** Tells the person a page asked for a port of the remote that is not open, with its Open (remote preview design
   *  §7.5): pressing it is the person's own act, the only way from a page's ask to a forward. */
  const offerPort = (tab: BrowserTab, port: number, url: string): void => {
    if (!tab.remote) return
    const ctx = remoteCtxOfTab(tab.remote)
    const was = portOffers.current.get(tab.id)
    if (was !== undefined) dismiss(was)
    const id = toast.info(t('preview.remote.notOpen', { port }), {
      action: {
        label: t('preview.remote.open'),
        onClick: () => {
          dismiss(id)
          void openRemoteAddressRef.current({ ...ctx, url })
        }
      }
    })
    portOffers.current.set(tab.id, id)
  }
  /** A page's new window to an address on a forward the window knows as open: another remote tab on that forward, by
   *  the reuse rule (remote preview design §7.5). The page opens no forward (N4): main is asked only whether the
   *  forward stands (`join`, which starts nothing), and when it does not the person is told and may open the port. */
  const openOnStandingForward = async (tab: BrowserTab, url: string, f: { local: number; ipv6: boolean; port: number }): Promise<void> => {
    if (!tab.remote) return
    const ctx = remoteCtxOfTab(tab.remote)
    const localUrl = localUrlOf(url, f.local, { ipv6: f.ipv6 })
    const existing = browserTabsRef.current.find((b) => sameRemoteTab(b, { runtimeId: ctx.runtimeId, projectId: ctx.root?.projectId ?? null, localUrl }))
    if (existing && existing.remote?.forwardId !== null) {
      moveBrowserTab(existing.id, localUrl)
      selectWorkbenchTab(existing.id)
      return
    }
    // A tab on that address that has no forward yet (restored, or refused before) gets this one, as itself
    const id = existing?.id ?? browserTab(crypto.randomUUID())
    const answer = await window.api.remote.preview
      .join({ runtimeId: ctx.runtimeId, local: f.local, tabId: id })
      .catch(() => ({ ok: false as const }))
    if (!answer.ok) {
      offerPort(tab, f.port, url)
      return
    }
    if (existing) {
      // Closed while main was asked: the use it was given is given back
      if (!browserTabsRef.current.some((b) => b.id === id)) {
        void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId: id })
        return
      }
      setRemoteRefusals(({ [id]: _was, ...rest }) => rest)
      setBrowserTabs((prev) => prev.map((b) => (b.id === id && b.remote?.forwardId === null ? connectedRemoteTab(b, answer) : b)))
      selectWorkbenchTab(id)
      return
    }
    const root = ctx.root ? { projectId: ctx.root.projectId, projectName: ctx.root.projectName, path: ctx.root.path } : undefined
    const remote = { runtimeId: ctx.runtimeId, runtimeName: ctx.runtimeName, ...(root ? { root } : {}), target: answer.target, port: answer.port, forwardId: answer.forwardId, local: answer.local, ipv6: answer.ipv6 }
    setBrowserTabs((prev) => [...prev, { id, url: localUrlOf(url, answer.local, { ipv6: answer.ipv6 }), title: '', projectRoot: '', partition: remotePreviewPartition(ctx.runtimeId), remote }])
    const placed = placeTab(layoutRef.current, id, { activePaneId: activePaneIdRef.current })
    setLayout(placed.root)
    if (placed.paneId) setActivePaneId(placed.paneId)
  }
  /** A page's move of its whole tab to a port the window knows as open under another number than the remote's: it
   *  goes on in the tab, at the number the forward has here, once main said that forward stands. The tab uses it from
   *  then, as it would once its page is there (settleStrayTab). */
  const moveToStandingForward = async (tab: BrowserTab, url: string, step: { url: string; local: number; port: number }): Promise<void> => {
    const remote = tab.remote
    if (!remote) return
    const answer = await window.api.remote.preview
      .join({ runtimeId: remote.runtimeId, local: step.local, tabId: tab.id })
      .catch(() => ({ ok: false as const }))
    if (!answer.ok) {
      offerPort(tab, step.port, url)
      return
    }
    // Closed while main was asked: the use it was given is given back
    if (!browserTabsRef.current.some((b) => b.id === tab.id)) {
      void window.api.remote.preview.release({ forwardId: answer.forwardId, tabId: tab.id })
      return
    }
    moveBrowserTab(tab.id, step.url)
  }
  /** A remote tab's page asked for a loopback address on another port: a new window, or a move of the whole tab that
   *  main refused (remote preview design §7.5). The page never opens a forward: it is taken to one a person opened,
   *  whatever number this computer gave it, or the person is told and may open the port. */
  const askOtherPort = (tab: BrowserTab, url: string, how: 'window' | 'move'): void => {
    const remote = tab.remote
    if (!remote) return
    const step = otherPortStep(browserTabsRef.current, tab, url, how)
    if (step === null) return
    if (step.kind === 'own') {
      if (how === 'window' && remote.local !== null) void openOnStandingForward(tab, url, { local: remote.local, ipv6: remote.ipv6, port: remote.port })
      else moveBrowserTab(tab.id, step.url)
      return
    }
    if (step.kind === 'open') {
      void openOnStandingForward(tab, url, step)
      return
    }
    if (step.kind === 'there') {
      void moveToStandingForward(tab, url, step)
      return
    }
    offerPort(tab, step.port, url)
  }
  const askOtherPortRef = useRef(askOtherPort)
  askOtherPortRef.current = askOtherPort
  /** A preview page asked for a new window (the guest opens none itself). A local tab's goes by the ordinary link rule.
   *  A remote tab's: an address on the tab's own port is another remote tab on the same forward, in the same
   *  partition; any other loopback port is askOtherPort's; anything else goes the ordinary way. */
  const openGuestUrl = (url: string, guestId: number, remoteGuest: boolean): void => {
    const tab = tabOfGuest(guestId)
    const remote = tab?.remote
    if (!tab || !remote) {
      // A remote preview's guest whose tab is gone (it was just closed): its loopback address is the remote's, with no
      // tab left to say whose. Dropped, never opened as this computer's port of that number
      if (remoteGuest && isLoopbackUrl(url)) return
      openUrl(url)
      return
    }
    if (!isLoopbackUrl(url)) {
      openUrl(url)
      return
    }
    if (isOwnOrigin(tab, url) && remote.local !== null) {
      void openOnStandingForward(tab, url, { local: remote.local, ipv6: remote.ipv6, port: remote.port })
      return
    }
    askOtherPort(tab, url, 'window')
  }
  const openGuestUrlRef = useRef(openGuestUrl)
  openGuestUrlRef.current = openGuestUrl

  /** What BrowserPane reports. Split across the two states so a page title update does not touch the
   *  loading map and vice versa. */
  const onBrowserState = (tabId: string, patch: BrowserStatePatch): void => {
    if (patch.guestId !== undefined) browserGuests.current.set(patch.guestId, tabId)
    if (patch.loading !== undefined) {
      const loading = patch.loading
      setBrowserLoading((prev) => (prev[tabId] === loading ? prev : { ...prev, [tabId]: loading }))
    }
    if (patch.url !== undefined || patch.title !== undefined || patch.clearAwait) {
      setBrowserTabs((prev) =>
        prev.map((b) => {
          if (b.id !== tabId) return b
          const next: BrowserTab = { ...b }
          if (patch.url !== undefined) next.url = patch.url
          if (patch.title !== undefined) next.title = patch.title
          if (patch.clearAwait) delete next.awaitRunId
          return next
        })
      )
    }
  }

  /** Asks for one record's explanation to be written again — the sidebar row's and the pane head's
   *  [Write it up again].
   *
   *  **Does not wait.** The result comes back through the store and then 'understanding:changed'
   *  (subscribed below), and until then the row's status simply reads "Writing up". What is caught
   *  here is the IPC call itself being rejected — an out-of-allowlist path, say — swallowing that
   *  would leave a button that does nothing when pressed. */
  const regenerateRecord = (projectRoot: string, recordId: string): void => {
    void window.api.understanding
      .regenerate(projectRoot, recordId)
      .catch((err) =>
        toast.error(
          t('hiw.record.regenerateFailed', { detail: err instanceof Error ? err.message : String(err) })
        )
      )
  }

  /** [완료] on an open-task row — closes it with `source: 'user'`, active or interrupted either way.
   *  The write-up starts on main's side of this call, not before: nothing here creates it directly.
   *  Does not wait for the redraw — 'sessionTasks:changed' (subscribed above) does that once main's
   *  onTasksChanged fires, the same shape as [Write it up again] above.
   *
   *  **`recorded: false` is not an error.** `finish` (collector.ts) drops a unit with no write
   *  evidence or no changed files instead of turning it into a record (spec §12) — the row still
   *  disappears, but silently that reads as a bug: the person pressed a button on a row that had
   *  been waiting for them and it vanished with no explanation. `hiw.open.completeEmpty` says what
   *  happened without reading as a failure, since dropping empty work is the correct outcome. */
  const completeOpenTask = (projectRoot: string, id: string): void => {
    void window.api.sessionTasks
      .complete(projectRoot, id)
      .then((r) => {
        if (!r.recorded) toast.info(t('hiw.open.completeEmpty'))
      })
      .catch((err) =>
        toast.error(
          t('hiw.open.completeFailed', { detail: err instanceof Error ? err.message : String(err) })
        )
      )
  }

  /** [취소] on an open-task row — closes it with nothing written up; the row simply disappears. */
  const cancelOpenTask = (projectRoot: string, id: string): void => {
    void window.api.sessionTasks
      .cancel(projectRoot, id)
      .catch((err) =>
        toast.error(t('hiw.open.cancelFailed', { detail: err instanceof Error ? err.message : String(err) }))
      )
  }

  /** Clicked an implementation reference. Its path is repository-relative (understanding/types.ts),
   *  so it is joined onto the current project into an absolute path and opened through the usual file
   *  tab — putting the source beside the explanation is what this screen is for. The separator
   *  follows the root's own (the same convention as core/files/paths.ts's resolveRelative). */
  const openRecordPath = (relPath: string): void => {
    const root = currentProjectRef.current
    if (!root) return
    const sep = root.includes('\\') ? '\\' : '/'
    // Also filters out `..` — main's assertAllowedPath already resolves paths lexically and rejects
    // an escape from the project today, but this path string will soon come from the model, and
    // filtering before joining is cheaper than after
    const parts = relPath.split(/[/\\]/).filter((p) => p !== '' && p !== '.' && p !== '..')
    if (parts.length === 0) return
    openFile(`${root}${sep}${parts.join(sep)}`)
  }

  /** Record tab id → that record's current status. The tab bar's glyph reads this — status is a live
   *  value, so it is not pinned into the tab record (pinning it would leave the glyph stale after a
   *  fresh regeneration).
   *
   *  **Only entered when the understanding held right now belongs to that tab's project.** A record
   *  id can repeat across projects, so without this check B's tab could pick up A's status. The cache
   *  carries its own root, so this asks it directly — comparing against currentProject instead would
   *  be out of sync between switching projects and the IPC round trip finishing. A tab left out of
   *  this map still draws with a name and no glyph (see the comment on the record slot in PaneGrid) —
   *  better than disappearing.
   *  Same split as dirtyIds: the judgment is made here, the grid only looks it up. */
  const recordStatuses: Record<string, RecordStatus> = {}
  for (const rec of recordTabs) {
    if (!understanding || rec.projectRoot !== understanding.root) continue
    const r = understanding.data?.records.find((x) => x.id === rec.recordId)
    if (r) recordStatuses[rec.id] = r.status
  }

  /** A record tab's body. Same split as renderEditor — the pane grid only claims a slot, App builds
   *  what goes in it.
   *
   *  **Only drawn when the understanding held right now belongs to this tab's project.** A record id
   *  can repeat across projects, so without this check the tab just activated for A could flash B's
   *  still-lingering explanation for one frame. The cache carries its own root, so this asks it
   *  directly (see the comment on the understanding declaration).
   *
   *  **A mismatch draws a reason, not a blank.** In a split view, another project's record tab can be
   *  the active tab of an unfocused pane — its slot still claims its place, and returning null there
   *  would cover the pane body with an unexplained blank that reads as broken. The cache is one per
   *  project, so this state can persist for as long as that pane stays alive (unlike the one frame
   *  during a project switch). No explanation yet just means `explanation` is undefined, and
   *  RecordDetail draws that guidance on its own. */
  const renderRecord = (recordTabId: string): React.ReactNode => {
    const rec = recordTabs.find((x) => x.id === recordTabId)
    if (!rec) return null
    const u = understanding && rec.projectRoot === understanding.root ? understanding.data : null
    const r = u ? u.records.find((x) => x.id === rec.recordId) : undefined
    // Wrapped once in .workbench-body — the same class RecordDetailHost wraps its own body in. The
    // pane slot is a flex box, so without this the guidance would not fill the pane, only as wide as
    // its own text
    if (!u || !r)
      return (
        <div className="workbench-body">
          <div className="hiw-pane hiw-pane-empty">{t('hiw.pane.notInProject')}</div>
        </div>
      )
    // The scoping memory's key — carries the project and the record together (scopeKey's comment)
    const key = scopeKey(rec)
    return (
      <RecordDetailHost
        record={r}
        scopedNodeId={scopedNode[key] ?? null}
        onPickStep={(id) => setScopedNode((m) => ({ ...m, [key]: id }))}
        onOpenPath={openRecordPath}
        onRegenerate={() => regenerateRecord(rec.projectRoot, rec.recordId)}
      />
    )
  }

  /** An app mirror tab's body (AppMirrorPane). The session's title names it; Stop and Close go to the
   *  Host through main. */
  const renderApp = (appTabId: string): React.ReactNode => {
    const ref = parseTab(appTabId)
    if (ref?.kind !== 'app') return null
    const s = sessions.find((x) => x.id === ref.id)
    const fail = (err: unknown): void => {
      toast.error(t('workspace.pane.failed', { detail: err instanceof Error ? err.message : String(err) }))
    }
    return (
      <AppMirrorPane
        sessionTitle={s?.title ?? ref.id}
        mirror={mirrors[ref.id] ?? null}
        onStop={() =>
          void window.api.workspace
            .stop(ref.id)
            .then((stopped) => {
              if (!stopped) toast.info(t('workspace.pane.nothingToStop'))
            })
            .catch(fail)
        }
        onClose={() =>
          void window.api.workspace
            .close(ref.id)
            .then((closed) => {
              if (!closed) toast.info(t('workspace.pane.nothingToClose'))
            })
            .catch(fail)
        }
        sessionId={ref.id}
        sizes={mirrorSizes}
      />
    )
  }
  const appTabInfo = (sessionId: string): { title: string; running: boolean; open: boolean } | null => {
    const s = sessions.find((x) => x.id === sessionId)
    const m = mirrors[sessionId]
    if (!s && !m) return null
    return { title: s?.title ?? sessionId, running: m?.running === true, open: m?.open === true }
  }

  /** A browser tab's body. `serverPending` is derived from this project's runs — the tab's run is
   *  still alive — so the pane knows whether a refused connection means "not up yet" or "gone". */
  const renderBrowser = (browserTabId: string): React.ReactNode => {
    const b = browserTabs.find((x) => x.id === browserTabId)
    if (!b) return null
    // A remote tab has no page before it has a forward (remote preview design §7.5): no guest is made for it, so
    // nothing of it can load this computer's port of the same number
    if (b.remote && b.remote.forwardId === null)
      return <RemotePreviewPending remote={b.remote} url={b.url} failure={remoteRefusals[b.id]} onRetry={() => void connectRemoteTab(b.id)} />
    // The run the tab waits for is alive: a run of this computer, or a remote run of the project in view
    const serverPending =
      b.awaitRunId !== undefined &&
      (runs.some((r) => r.runId === b.awaitRunId && r.status !== 'exited') || serverRuns.rows.some((r) => r.runId === b.awaitRunId && r.status !== 'exited'))
    // Esc cancels the agent only on the tab the user is looking at: the agent's tab is drawn behind
    // other tabs while a script runs, and a key pressed there is theirs.
    const group = layout ? groupOfTab(layout, b.id) : null
    const agentTabFocused = group !== null && group.activeTabId === b.id && group.id === activePaneId
    return (
      <BrowserPane
        tab={b}
        serverPending={serverPending}
        navigateNonce={browserNonce[b.id] ?? 0}
        forward={b.remote?.forwardId ? remotePreviews[b.remote.forwardId]?.state : undefined}
        onRetryForward={() => {
          if (b.remote?.forwardId) void window.api.remote.preview.retry({ forwardId: b.remote.forwardId })
        }}
        onOpenRemote={(url) => {
          if (b.remote) void openRemoteAddress({ ...remoteCtxOfTab(b.remote), url })
        }}
        agentRunning={b.agentSessionId !== undefined && agentBusy[b.agentSessionId] === true}
        agentTabFocused={agentTabFocused}
        pointer={b.agentSessionId !== undefined ? agentPointer[b.agentSessionId] : undefined}
        onState={(patch) => onBrowserState(b.id, patch)}
        onFocusPane={() => {
          const cur = layoutRef.current
          const pane = cur ? groupOfTab(cur, b.id) : null
          if (pane) setActivePaneId(pane.id)
        }}
        onOpenExternal={(url) => void window.api.system.openExternal(url)}
        sessions={[
          ...sessions
            .filter((s) => s.cwd === b.projectRoot && s.status !== 'exited')
            .map((s) => ({ id: s.id, title: s.title, busy: busy[s.id] === true })),
          // An Antigravity or OpenCode session's tab in this project (release step 7), after them, in their form: its name, else
          // its title, else its registration label
          ...agentSendTargets({ terminals: agentTabs, chats: acpTabs, status: acpStatus, t })
            .filter((a) => a.cwd === b.projectRoot)
            .map((a) => ({ id: a.id, title: agentSendName(a), busy: a.busy, prompt: a.now === 'prompt' }))
        ]}
        onSendToSession={(sessionId, text) => {
          // An Antigravity or OpenCode session (release step 7): never while it shows a prompt; else through the hold, which
          // submits it by the Host's agent-send now when the agent is free and else once it is, and says which
          if (isAgentTerminalId(sessionId) || isAcpSessionId(sessionId)) {
            const target = agentSendTargetNow(sessionId)
            if (target === null || target.now === 'gone') return 'no-terminal'
            if (target.now === 'prompt') return 'waiting'
            agentSendHold.send(sessionId, { text, submit: true }, target.now === 'free' || target.now === 'none')
            return 'handed'
          }
          // A session showing a dialog swallows the paste and answers the dialog with the Enter that
          // follows it, leaving no sign the batch was ever sent. Checked before anything is written.
          const screen = sessionBus.screenOf(sessionId)
          if (screen !== null && isWaitingOnDialog(screen)) return 'waiting'
          // Through the terminal's own paste, never sessions.write — see sessionBus.registerPaste. The Enter waits
          // for the session to have drawn the paste and gone quiet (sessionBus.pasteAndSubmit)
          if (!sessionBus.pasteAndSubmit(sessionId, text)) return 'no-terminal'
          selectWorkbenchTab(sessionTab(sessionId))
          return 'sent'
        }}
      />
    )
  }

  // 사이드바에 그릴 뷰 하나 — 네 갈래 삼항보다 이 값 하나가 어느 뷰가 열려 있는지를 더 분명히 읽힌다.
  // 탐색기·Jobs·How It Works는 서로 배타적이다(toggleExplorer/toggleJobs/toggleHiw가 나머지를 끈다).
  //
  // **아래 효과들과 Run 콘솔의 렌더가 이 값을 공유한다.** 그래서 선언이 렌더 본문 끝이 아니라 여기에
  // 있다 — 효과의 의존성 배열은 렌더 중에 평가되므로 선언이 그보다 아래면 TDZ 로 터진다.
  // 세 자리에 `explorerOpen || jobsOpen || hiwOpen` 을 각각 쓰면 사이드바가 실제로 보여주는 것과
  // 어긋날 수 있다.
  // A plugin's view shows only while its plugin offers it (Phase 2 remaining): one turned off or removed falls back to the
  // session list, its choice kept for when it is back
  const sidebarViews = useMemo(() => (pluginRows === null ? [] : sidebarViewsOf(pluginRows)), [pluginRows])
  // The person, 2026-12-08: the rail draws the views chosen for it, as many as its plugin area holds, and the More menu
  // the rest. styles.css draws a 30px button, a 4px gap and 2px above and below for the focus ring, so n buttons need
  // 34n - 4 + 4 pixels: n = floor(height / 34)
  const railPluginsRef = useRef<HTMLDivElement>(null)
  const [railCapacity, setRailCapacity] = useState(Infinity)
  useEffect(() => {
    const el = railPluginsRef.current
    if (!el) return
    const measure = (): void => setRailCapacity(Math.floor(el.clientHeight / 34))
    measure()
    const railObserver = new ResizeObserver(measure)
    railObserver.observe(el)
    return () => railObserver.disconnect()
  }, [])
  // The person, 2026-12-08: in the order they dragged the views to, here or in Settings
  const railOrdered = useMemo(() => orderedViews(sidebarViews, pluginRail.order), [sidebarViews, pluginRail.order])
  const railLayout = useMemo(() => railViews(railOrdered, pluginRail.hidden, railCapacity), [railOrdered, pluginRail.hidden, railCapacity])
  /** Moves a view in front of a place, both counted in railOrdered; its own place changes nothing. */
  const movePluginRailView = (from: number, insertBefore: number): void => {
    if (insertBefore === from || insertBefore === from + 1) return
    const { order, hidden } = pluginRailRef.current
    savePluginRail({ order: movedOrder(sidebarViews, order, from, insertBefore), hidden })
  }
  // A rail button being dragged, and where it would land, counted in railOrdered: plain values, so a dragover that finds
  // the same place renders nothing (the tab strip's vocabulary, WorkbenchTabs.tsx)
  const [railDrag, setRailDrag] = useState<string | null>(null)
  const [railDropAt, setRailDropAt] = useState<number | null>(null)
  const endRailDrag = (): void => {
    setRailDrag(null)
    setRailDropAt(null)
  }
  const dropOnRail = (e: React.DragEvent): void => {
    e.preventDefault()
    const from = railOrdered.findIndex((v) => v.key === railDrag)
    const at = railDropAt
    endRailDrag()
    if (from >= 0 && at !== null) movePluginRailView(from, at)
  }
  // Plugin rail icons: each panel tab wears its plugin's icon, found from the plugin list as it is drawn (never saved)
  const pluginTabsShown = useMemo(
    () =>
      pluginTabs.map((p) => {
        const icon = pluginRows === null ? undefined : panelIconOf(pluginRows, p.pluginId, p.panelId)
        // A tab with no project, seen while a remote project is in view, says its plugin does not work there
        const remoteBand = panelRemoteBand(pluginRows, p.pluginId, p.projectRoot, pluginRemoteView)
        return icon || remoteBand ? { ...p, ...(icon ? { icon } : {}), ...(remoteBand ? { remoteBand } : {}) } : p
      }),
    [pluginTabs, pluginRows, pluginRemoteView]
  )
  // What plugins' Host code set in their status items since the list was read (batch C design §1a), by item key. A plugin
  // gone from the list, or no longer running, keeps none: its process ending sets each back anyway
  const [liveStatusText, setLiveStatusText] = useState<ReadonlyMap<string, string>>(new Map())
  useEffect(
    () =>
      window.api.on('plugins:status-text', (m) => {
        setLiveStatusText((was) => new Map(was).set(contributionKey(m.plugin, m.item), m.text))
      }),
    []
  )
  // A new list carries the Host's current texts, and a text change makes main read the list again within its poll, so the
  // live ones start over: one heard before a Host restart, or missed while the connection was down, never outlives it
  useEffect(() => {
    setLiveStatusText(new Map())
  }, [pluginRows])
  // A plugin's status items (Phase 2 remaining): text that runs one of its commands, at most six in all
  const statusItems = useMemo(() => (pluginRows === null ? [] : statusItemsOf(pluginRows, liveStatusText)), [pluginRows, liveStatusText])
  const shownPluginView = pluginSidebar === null ? undefined : sidebarViews.find((v) => v.key === pluginSidebar)
  /** The project the sidebar's panel is prepared with: none while a remote project is in view. */
  const sidebarPanelProject = panelProject(currentProject, pluginRemoteView)
  pluginOfferedRef.current = shownPluginView !== undefined
  const sidebarPane: 'explorer' | 'jobs' | 'understanding' | 'plugin' | 'sessions' = explorerOpen
    ? 'explorer'
    : jobsOpen
      ? 'jobs'
      : hiwOpen
        ? 'understanding'
        : shownPluginView
          ? 'plugin'
          : 'sessions'
  // Server file operations design: one waiting watch per server project the explorer shows or a tab is open in, on a
  // Runtime whose hello says it serves the watch. Its answers read the folders they name again (the explorer hears
  // them) and the tabs of the files they name (checkActive)
  const watchIdBase = useRef(`w-${Math.random().toString(36).slice(2)}`)
  // Main's download rows, heard from the start (final review): a download begun from a tab before any server explorer
  // showed keeps its rows for the strip. One that ends while no strip is on screen (a media tab's or a run's outputs'
  // download, with the sidebar closed or on another view) says so in a toast, in the strip's own words
  useEffect(() => {
    listenServerDownloads((row) => (row.state === 'done' ? toast.success : toast.error)(`${row.name}: ${tRef.current(downloadEndKey(row))}`))
  }, [])
  const watchRoots = useMemo(() => {
    const roots = new Map<string, RemoteRoot>()
    if (sidebarPane === 'explorer' && explorerServerRoot) roots.set(watchKeyOf(explorerServerRoot), explorerServerRoot)
    for (const tab of serverFileTabs) if (!roots.has(watchKeyOf(tab))) roots.set(watchKeyOf(tab), rootOfServerTab(tab))
    return [...roots.values()].filter((r) => serverCaps(pairedRuntimes.find((p) => p.runtimeId === r.runtimeId)).watch)
  }, [sidebarPane, explorerServerKey, serverFileTabs, pairedRuntimes])
  const watchRootsKey = watchRoots.map((r) => JSON.stringify(r)).join('\n')
  useEffect(() => {
    const loops = watchRoots.map((root) => {
      const key = watchKeyOf(root)
      const source = serverSource(root)
      return createWatchLoop({
        id: `${watchIdBase.current}:${key}`,
        watch: (a) => source.watch(a),
        targets: () => ({ dirs: watchedDirsOf(key), files: watchFiles(serverFlow.getState().tabs.filter((x) => watchKeyOf(x) === key), serverFlow.getState().buffers) }),
        onChanged: (c) => {
          emitWatch(key, c.dirs)
          for (const tab of serverFlow.getState().tabs) if (watchKeyOf(tab) === key && c.files.includes(tab.rel)) void serverFlow.checkActive(tab.id)
          if (seedsTouched(c) && serverSeedsRef.current.key === key) serverSeedsRef.current.read()
        },
        linkUp: () => linkUsable(serverLinkOf(root.runtimeId)),
        paused: () => document.hidden,
        onActive: (on) => setWatchActive(key, on),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => Date.now()
      })
    })
    return () => {
      for (const l of loops) l.stop()
    }
    // Keyed on the roots' content: the array is made again whenever a tab or the paired list moves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchRootsKey])
  /** 아래쪽 패널이 쓰는 경로. 프로젝트가 없으면 홈으로 떨어진다 — 셸을 직접 띄웠을 때와 같은 곳이고,
   *  그래야 탭이 하나도 없을 때도 터미널을 열 수 있다. 홈에서는 Run 탭이 없다(runAvailable):
   *  실행 구성은 프로젝트 단위이고, 홈의 파일 목록으로 시드를 감지하면 남의 홈 package.json 스크립트를
   *  실행 구성으로 제안하게 된다. main 의 경로 가드도 터미널에만 홈을 열어 준다(assertTerminalPath). */
  const bottomRoot = currentProject ?? homeDir
  bottomRootRef.current = bottomRoot
  // The Run tab is there for as long as a project is. Rows are closed one by one in the list; with none
  // left the tab shows where to start one rather than disappearing.
  const runAvailable = currentProject !== null || serverRunRoot !== null
  // The Kubernetes tab is there while kubectl is found, its log has entries or a port forward is listed.
  const kubeAvailable = kubectlFound || kubeOps.log.length > 0 || forwards.forwards.length > 0
  /** 아래쪽 패널에 실제로 넘길 탭. 여러 자리(closeTerminal, 터미널 목록 효과, 초기값)가 'run' 을
   *  기본 폴백으로 쓰고 있어 그 하나하나를 고치는 대신 내려보내는 값에서 한 번에 바로잡는다. 없는 탭을
   *  어디로 떨어뜨리는지는 shownBottomTab(lib/bottomTab.ts)이 정한다. */
  const bottomTabShown = shownBottomTab({
    wanted: bottomTab,
    runAvailable,
    kubeAvailable,
    gitAvailable: gitInstalled,
    problemsAvailable: workspaceFeatures?.problemsTab === true,
    serverProject: shellServerRoot !== null,
    testsAvailable: workspaceFeatures?.testsTab === true && (serverRunRoot === null || serverTestsRoot !== null),
    terminalIds: terminals.map((x) => x.id)
  })
  /** One git watcher for the panel and the status bar (git panel design §12): the panel's repository while the Git tab
   *  shows, else the project's, so the branch item and open working diff tabs follow the work tree with the panel shut. */
  const gitTabShown = runPanelOpen && bottomTabShown === 'git'
  /** The Git panel's own element, which the panel renders into (the portal after BottomPanel), as `logHosts` are for the
   *  logs views. The panel is drawn from the first time its tab shows and stays mounted, so a tab switch or a collapse
   *  keeps its selection, scroll and the history pages it has read. */
  const gitHost = useRef<HTMLElement | null>(null)
  const gitHostEl = (): HTMLElement => {
    if (gitHost.current === null) {
      gitHost.current = document.createElement('div')
      gitHost.current.className = 'git-host'
    }
    return gitHost.current
  }
  const [gitShownOnce, setGitShownOnce] = useState(false)
  // The local Git panel stands aside while a server project is in view (ServerGitPanel takes its place)
  const gitServerShown = serverGitRoot !== null
  useEffect(() => {
    gitHostEl().classList.toggle('is-server', gitServerShown)
    // gitHostEl only makes the element once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gitServerShown])
  const gitMounted = gitShownOnce || gitTabShown
  useEffect(() => {
    if (gitTabShown) setGitShownOnce(true)
  }, [gitTabShown])
  const gitWatchRoot = !gitInstalled
    ? null
    : gitTabShown && gitPanelRoot !== null
      ? gitPanelRoot
      : projectRepo !== null && 'root' in projectRepo
        ? projectRepo.root
        : null
  useEffect(() => {
    if (gitWatchRoot === null) void window.api.gitPanel.unwatch().catch(() => undefined)
    else void window.api.gitPanel.watch(gitWatchRoot).catch(() => undefined)
  }, [gitWatchRoot])
  const windowShown = useDocumentShown()
  /** The cluster view follows the cluster only while it is seen (K4). */
  const clusterVisible = clusterSeen({
    hasRoot: bottomRoot !== null,
    panelOpen: runPanelOpen,
    kubectlFound,
    shownTab: bottomTabShown,
    segment: kubeSegment,
    windowShown
  }) && !kubeHeld
  const cluster = useClusterView(bottomRoot ?? '', clusterVisible)
  /** The explorer's project's problems (spec W5, main/problems.ts): null when they could not be read, undefined while
   *  they are not known yet for this project. Asked again when main says they may differ (an orchestration write that
   *  moved them, a file batch under the explorer), when the Jobs snapshot changes, after a save in the editor, when the
   *  window comes back, and on the tab's refresh; a quarter second after the last of them. */
  const [problems, setProblems] = useState<Diagnostic[] | null | undefined>(undefined)
  const [problemsAsk, setProblemsAsk] = useState(0)
  /** The Problems tab is turned on in Settings > General (Phase 1 gate). Off, or not known yet: no tab and nothing asked. */
  const problemsOn = workspaceFeatures?.problemsTab === true
  /** Sending to an agent is turned on (Phase 1 gate). Off, or not known yet: no rail button and no diff hunk button. */
  const contextOn = workspaceFeatures?.contextBridge === true
  // A project just opened shows no other project's list while its own is asked for
  useEffect(() => {
    setProblems(undefined)
  }, [currentProject])
  useEffect(() => {
    if (!problemsOn) return
    if (!currentProject) {
      setProblems([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      void window.api.problems
        .list(currentProject)
        .then(
          (list) => {
            if (!cancelled) setProblems(list)
          },
          () => {
            if (!cancelled) setProblems(null)
          }
        )
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [problemsOn, currentProject, orchSnapshot, problemsAsk])
  // A bottom panel on the Problems tab (saved so, or showing it when the switch went off) moves to Run
  useEffect(() => {
    if (workspaceFeatures?.problemsTab === false) setBottomTab((cur) => (cur === 'problems' ? 'run' : cur))
  }, [workspaceFeatures?.problemsTab])
  useEffect(() => {
    const again = (): void => setProblemsAsk((n) => n + 1)
    window.addEventListener('focus', again)
    const off = window.api.on('problems:changed', again)
    return () => {
      window.removeEventListener('focus', again)
      off()
    }
  }, [])

  // Language servers (Phase 3 Part 3): the editor's TS/JS and Python files go to the Host whole each time the tabs change,
  // and none while the switch is off (main forwards them, the Host diffs them)
  const lspOpen = useMemo(() => (workspaceFeatures?.languageServers === true ? lspOpenFiles(fileTabs) : []), [workspaceFeatures?.languageServers, fileTabs])
  useEffect(() => {
    void window.api.lsp.setOpen(lspOpen).catch(() => {})
  }, [lspOpen])

  // Server language servers (design §5.4): the server files open in the editor (TS/JS and Python tabs, each once) go to
  // their server's language servers, and one waiting request per server reads the problems back. Only while the switch
  // is on and the server's hello offers them
  const serverLspSets = useMemo(() => serverLspFiles(serverFileTabs), [serverFileTabs])
  const serverLspSetsKey = JSON.stringify([...serverLspSets.entries()])
  const serverLspRuntimes = useMemo(() => {
    if (workspaceFeatures?.languageServers !== true) return []
    return [...serverLspSets.keys()].filter((id) => serverCaps(pairedRuntimes.find((r) => r.runtimeId === id)).lsp).sort()
  }, [workspaceFeatures?.languageServers, serverLspSets, pairedRuntimes])
  const serverLspRuntimesKey = serverLspRuntimes.join('\n')
  /** Each server's latest answer; a server whose loop stopped has none. */
  const [serverLspAnswers, setServerLspAnswers] = useState<Readonly<Record<string, ServerLspAnswer>>>({})
  const serverLspLoops = useRef(new Map<string, ServerLspLoop>())
  useEffect(() => {
    // Server language servers: a loop per server, started when it gains a language file and stopped when it has none
    const want = new Set(serverLspRuntimes)
    for (const [id, loop] of serverLspLoops.current) {
      if (want.has(id)) continue
      loop.stop()
      serverLspLoops.current.delete(id)
      // Its set goes empty once, so the server lets the files go now rather than after the lapse
      if (linkUsable(serverLinkOf(id))) void remoteCall(id, 'lsp-open', { files: [] }).catch(() => {})
      setServerLspAnswers((prev) => {
        const { [id]: _gone, ...rest } = prev
        return rest
      })
    }
    for (const runtimeId of want) {
      if (serverLspLoops.current.has(runtimeId)) continue
      serverLspLoops.current.set(
        runtimeId,
        createServerLspLoop({
          open: async (files) => (await remoteCall(runtimeId, 'lsp-open', { files }).catch(() => null))?.status === 200,
          problems: async (cursor) => {
            const r = await remoteCall(runtimeId, 'lsp-problems', { ...(cursor !== undefined ? { cursor } : {}), wait: 25_000 }).catch(() => null)
            return r?.status === 200 ? (r.body as ServerLspAnswer) : null
          },
          files: () => serverLspFiles(serverFlow.getState().tabs).get(runtimeId) ?? [],
          linkUp: () => linkUsable(serverLinkOf(runtimeId)),
          paused: () => document.hidden,
          onAnswer: (a) =>
            setServerLspAnswers((prev) => {
              if (a !== null) return { ...prev, [runtimeId]: a }
              const { [runtimeId]: _gone, ...rest } = prev
              return rest
            }),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          now: () => Date.now()
        })
      )
    }
    // Keyed on the list's content: the array is made again whenever a tab or the paired list moves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverLspRuntimesKey])
  useEffect(
    () => () => {
      for (const loop of serverLspLoops.current.values()) loop.stop()
      serverLspLoops.current.clear()
    },
    []
  )
  // A tab opened or closed: each server's set goes now, not after the waiting request
  useEffect(() => {
    for (const loop of serverLspLoops.current.values()) loop.changed()
  }, [serverLspSetsKey])
  /** The Tests tab's server project's results (server runs design §5.10), read again when the runs' watch names a new
   *  count; also the Problems list's when it is the same project. */
  const serverTests = useServerTests(serverTestsRoot, { enabled: serverTestsRoot !== null && (workspaceFeatures?.testsTab === true || problemsOn), seq: serverRuns.testsSeq, revision: serverRuns.configsRevision })
  /** The Problems list follows the server project in view (explorer first, design §5.5): when it is not the Run tab's,
   *  its results are read apart, on project change, when its own watch names a new count or list, and on the Problems
   *  refresh (design §5.11). */
  const problemsTestsRuntime = shellServerRoot === null ? undefined : pairedRuntimes.find((r) => r.runtimeId === shellServerRoot.runtimeId)
  const problemsTestsRoot = shellServerRoot !== null && serverCaps(problemsTestsRuntime).tests ? shellServerRoot : null
  const problemsTestsShared =
    problemsTestsRoot !== null && serverTestsRoot !== null && problemsTestsRoot.runtimeId === serverTestsRoot.runtimeId && problemsTestsRoot.projectId === serverTestsRoot.projectId
  const problemsTestsApartOn = problemsOn && !problemsTestsShared && problemsTestsRoot !== null
  const problemsTestsWake = useServerTestsWake(problemsTestsShared ? null : problemsTestsRoot, problemsTestsApartOn)
  const problemsTestsApart = useServerTests(problemsTestsShared ? null : problemsTestsRoot, { enabled: problemsTestsApartOn, seq: problemsTestsWake.seq, revision: problemsTestsWake.revision })
  const problemsTestResults = problemsTestsRoot === null ? undefined : problemsTestsShared ? serverTests.results : problemsTestsApart.results
  /** The server project in view's language server rows (design §5.5): undefined while its first answer is coming, null
   *  when its server cannot be reached and nothing came, empty when no file of it is open. */
  const serverLspProblems = useMemo<Diagnostic[] | null | undefined>(() => {
    if (shellServerRoot === null) return undefined
    const answer = serverLspAnswers[shellServerRoot.runtimeId]
    if (answer !== undefined) return serverProblemRows(answer, { id: shellServerRoot.projectId, path: shellServerRoot.path })
    if (!(serverLspSets.get(shellServerRoot.runtimeId) ?? []).some((f) => f.project === shellServerRoot.projectId)) return []
    return shellServerLink.down ? null : undefined
  }, [shellServerRoot, serverLspAnswers, serverLspSets, shellServerLink.down])
  /** With its failed tests (design §5.11): they stand alone while the language servers show nothing. */
  const serverProblems = useMemo(() => withTestRows(serverLspProblems, serverTestRows(problemsTestResults)), [serverLspProblems, problemsTestResults])
  /** Why the server project in view shows no rows: the switch is off, or its server's Astera is too old to answer. */
  const serverProblemsNotice = ((): string | null => {
    if (shellServerRoot === null) return null
    if (workspaceFeatures?.languageServers !== true) return t('problems.server.off')
    const runtime = pairedRuntimes.find((r) => r.runtimeId === shellServerRoot.runtimeId)
    if (runtime !== undefined && runtime.offline !== true && !serverCaps(runtime).lsp) return t('problems.server.update')
    return null
  })()
  /** "고치기" on server rows (design §5.5): a new Job on that server and project, the problems as its objective. The
   *  Jobs view is pointed there first; the form opens once it holds them (choosing a Runtime or project closes a form). */
  const [remoteFix, setRemoteFix] = useState<{ runtimeId: string; projectId: string; objective: string; cwd: string } | null>(null)
  const [remoteNewRunDraft, setRemoteNewRunDraft] = useState<{ objective: string; cwd: string } | null>(null)
  /** Whether the server project in view is paired with full control: a read-only pairing makes no Job there. */
  const shellServerFull = shellServerRoot !== null && pairedRuntimes.find((r) => r.runtimeId === shellServerRoot.runtimeId)?.permission === 'full-control'
  const fixServerProblems = (rows: Diagnostic[]): void => {
    const root = shellServerRoot
    if (root === null) return
    setRemoteFix({ runtimeId: root.runtimeId, projectId: root.projectId, objective: problemsObjective(rows, root.path), cwd: root.path })
    // Shown, so the view asks the server for its projects (it does not while hidden), and the Job lands in sight
    showJobs()
    setJobsRuntime(root.runtimeId)
    setRemoteProject(root.projectId)
  }
  useEffect(() => {
    // A server problems draft opens once the Jobs view holds its server's projects and the project
    if (remoteFix === null) return
    const step = serverFixStep(remoteFix, {
      runtime: jobsRuntime,
      project: remoteProject,
      projectFor: remoteProjectFor,
      projects: remoteProjects?.map((p) => p.id) ?? null,
      reached: remoteProjects?.[0] !== UNREGISTERED_PROJECT
    })
    if (step === 'wait') return
    if (step === 'pick') {
      setRemoteProject(remoteFix.projectId)
      return
    }
    setRemoteFix(null)
    if (step === 'unreachable') {
      toast.error(t('lsp.fix.unreachable', { server: pairedRuntimes.find((r) => r.runtimeId === remoteFix.runtimeId)?.name ?? remoteFix.runtimeId }))
      return
    }
    if (step === 'drop') return
    setRemoteNewRunDraft({ objective: remoteFix.objective, cwd: remoteFix.cwd })
    setRemoteNewRunOpen(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteFix, jobsRuntime, remoteProject, remoteProjectFor, remoteProjects])
  /** The explorer's project's test results (Phase 3 Part 2, core/tests/results.ts): undefined while asked for. Asked again
   *  when main says a run left a result (tests:changed) and when the switch or the project changes; not asked while the
   *  Tests tab shows a server project's (design §5.10), and asked again when it is back. */
  const testsOn = workspaceFeatures?.testsTab === true
  const localTestsOn = testsOn && serverRunRoot === null
  const [testResults, setTestResults] = useState<TestRunResult[] | undefined>(undefined)
  const [testsAsk, setTestsAsk] = useState(0)
  useEffect(() => {
    setTestResults(undefined)
  }, [currentProject])
  useEffect(() => {
    if (!localTestsOn) return
    if (!currentProject) {
      setTestResults([])
      return
    }
    let cancelled = false
    void window.api.tests.list(currentProject).then(
      (list) => {
        if (!cancelled) setTestResults(list)
      },
      () => {
        if (!cancelled) setTestResults([])
      }
    )
    return () => {
      cancelled = true
    }
  }, [localTestsOn, currentProject, testsAsk])
  useEffect(() => window.api.on('tests:changed', () => setTestsAsk((n) => n + 1)), [])
  // A bottom panel on the Tests tab when its switch goes off moves to Run, as the Problems tab's does
  useEffect(() => {
    if (workspaceFeatures?.testsTab === false) setBottomTab((cur) => (cur === 'tests' ? 'run' : cur))
  }, [workspaceFeatures?.testsTab])
  /** A server case opens in the server file at its line (design §5.10); a path outside the project opens nothing. */
  const openServerTest = (file: string, line?: number): void => {
    const root = serverRunRoot
    if (root === null) return
    const rel = relOfServerPath(root, file, runtimePlatformOf(root.runtimeId))
    if (rel !== null) openServerFile(root, rel, line !== undefined ? { line } : undefined)
  }
  /** A configuration run again from the Tests tab: main works out how far it narrows, and the toast says when less. */
  const rerunTests = (configId: string, failuresOnly: boolean): void => {
    if (!currentProject) return
    void window.api.tests
      .rerun(currentProject, configId, failuresOnly)
      .then(
        (r) => {
          const note = failuresOnly ? rerunNote(r.scope, r.why) : null
          if (note !== null) toast.info(t(note))
        },
        (e: unknown) => toast.error(t('tests.rerunFailed', { error: e instanceof Error ? e.message : String(e) }))
      )
  }

  /** The rail's Kubernetes icon: opens the panel on the Kubernetes tab, or collapses it while that tab shows. */
  const kubeRail = (): void => {
    setKubeHeld(false)
    const next = kubeRailClick({ panelOpen: runPanelOpen, shownTab: bottomTabShown, height: drawnPanelHeight() })
    setRunPanelOpen(next.panelOpen)
    if (next.tab !== null) setBottomTab(next.tab)
    if (next.segment !== null) setKubeSegment(next.segment)
    // Room for this opening only (K3): cm.runPanelHeight keeps the height the person last dragged.
    if (next.height !== null) setRunPanelHeight(next.height)
  }

  /** The rail's Git button: opens the panel on the Git tab, or collapses it while that tab shows. */
  const gitRail = (): void => {
    const next = gitRailClick({ panelOpen: runPanelOpen, shownTab: bottomTabShown, height: drawnPanelHeight() })
    setRunPanelOpen(next.panelOpen)
    if (next.tab !== null) setBottomTab(next.tab)
    // Room for this opening only, as the Kubernetes button gives
    if (next.height !== null) setRunPanelHeight(next.height)
  }
  /** The status bar's branch item: opens the panel on the Git tab and never collapses it. */
  const openGitTab = (): void => {
    const next = gitRailClick({ panelOpen: false, shownTab: bottomTabShown, height: drawnPanelHeight() })
    setRunPanelOpen(true)
    setBottomTab('git')
    if (next.height !== null) setRunPanelHeight(next.height)
  }
  /** A blame tab's line or 파일 기록 (design §10): the Git tab opens and the panel shows what was asked. */
  const askGitPanel = (a: GitPanelAskWanted): void => {
    openGitTab()
    setGitAsk((cur) => ({ ...a, n: (cur?.n ?? 0) + 1 }))
  }

  // Loads that project's run configurations and active run whenever the host pane or the root changes
  useEffect(() => {
    // 여기는 currentProject 그대로다 — 실행 구성은 프로젝트 단위이므로 홈에서는 읽을 것이 없다.
    if (!currentProject) return
    let cancelled = false
    // 거부를 삼키지 않고 상태를 비운다. 이 호출은 예전에 탐색기가 열려 있을 때만 돌았고 지금은
    // 프로젝트가 있으면 항상 돈다 — 그래서 가드가 거부하는 루트(사라진 워크트리의 파일 탭 등)가
    // 처리되지 않은 거부로 콘솔에 튀어나왔다. 실패하면 이전 프로젝트의 구성이 남는 것이 더 나쁘므로
    // 비운다: 남겨 두면 그 목록의 ▶ 가 다른 프로젝트를 실행한다.
    void window.api.run.list(currentProject).then((r) => {
      if (cancelled) return
      setRunConfigs(r.configs)
      setRuns(r.runs)
      // Follow a live run if there is one, else the first row, else nothing
      setSelectedRunId(pickRunToShow(r.runs))
      setRunIsSpringBoot(r.isSpringBoot)
      setRunIsPythonProject(r.isPythonProject)
      setRunHasDockerfile(r.hasDockerfile)
      setRunContext(r.context)
      // 프로젝트가 바뀌는 유일한 자리다. 직전 선택이 아니라 **이 프로젝트에 기억된** 선택을
      // 물어본다 — 씨앗 id 는 프로젝트를 담지 않아서, 직전 선택을 들고 오면 이름이 같은
      // 스크립트가 있는 프로젝트마다 그 선택이 따라다닌다(runSelectedByProject 주석).
      applyRunSelection(
        currentProject,
        pickRunSelection(
          r.configs,
          runSelectedByProject.current[currentProject],
          r.runs.find((x) => x.status !== 'exited')?.configId
        )
      )
      if (r.runs.some((x) => x.status === 'running')) setRunPanelOpen(true)
    }, () => {
      if (cancelled) return
      setRunConfigs([])
      setRuns([])
      setSelectedRunId(null)
      applyRunSelection(currentProject, null)
      setRunContext(null)
    })
    return () => { cancelled = true }
  }, [currentProject])

  // Loads that project's How It Works understanding whenever the project changes — same shape as
  // run.list just above. **This must sit here, after currentProject is declared** — its dependency
  // array is evaluated during render, and placing it up near hiwOpen (where the brief for this task
  // first sketched it) would read currentProject before that `const` runs and crash with a TDZ
  // ReferenceError (this file has hit that exact mistake before; see the newRunOpen and openRun
  // effects above). A project that has never been analyzed resolves to null — UnderstandingView's
  // empty state draws that, the same as no project at all.
  //
  // **거부 갈래도 run.list 와 같은 모양이다.** understanding.get 은 assertAllowedPath 를 부르고 그것은
  // 던지므로(ipc.ts), 허용 목록에서 밀려난 루트(사라진 워크트리 등)는 처리되지 않은 거부로 콘솔에
  // 튀어나온다. 그리고 실패했을 때 이전 프로젝트의 이해가 남는 것이 더 나쁘다 — 그 목록에서 줄을
  // 누르면 새 프로젝트 이름 아래에서 이전 프로젝트의 기능이 열린다. 두 갈래 모두 루트를 함께 실어
  // 그 값이 어느 프로젝트의 것인지를 캐시가 스스로 말하게 한다.
  // Read while it is shown (audit UI-12); a change pushed meanwhile is read when it is next shown.
  const wantUnderstanding = needsUnderstanding({ hiwOpen, activeKind: activeTab?.kind, recordTabs: recordTabs.length })
  useEffect(() => {
    if (!currentProject) return setUnderstanding(null)
    if (!wantUnderstanding) return
    const root = currentProject
    let alive = true
    void window.api.understanding.get(root).then(
      (u) => {
        if (alive) setUnderstanding({ root, data: u })
      },
      () => {
        if (alive) setUnderstanding({ root, data: null })
      }
    )
    return () => {
      alive = false
    }
  }, [currentProject, understandingSeq, wantUnderstanding])

  // The open-task section's own load — same shape as the understanding effect just above, including
  // the root travelling with the data and the two failure/success branches resolving to the same
  // project key. **Unlike `understanding.get`, main does not fold this path** — workUnits.json is
  // keyed by the raw session cwd, a different key space from understanding.json's origin-repo fold
  // (ipc.ts's sessionTasks.* handlers explain why) — so this passes `currentProject` straight
  // through, same as main does on its end.
  useEffect(() => {
    if (!currentProject) return setOpenTasks(null)
    const root = currentProject
    let alive = true
    void window.api.sessionTasks.list(root).then(
      (tasks) => {
        if (alive) setOpenTasks({ root, data: tasks })
      },
      () => {
        if (alive) setOpenTasks({ root, data: [] })
      }
    )
    return () => {
      alive = false
    }
  }, [currentProject, sessionTasksSeq])

  // The Host gate, read once and then listened for. **Its own effect with no dependencies**, because
  // it is one fact about the app rather than about a project (ruling F41): tying it to jobsOpen or to
  // currentProject is what hid it, and the read is what covers a window that mounts after main had
  // already given up on the Host. It costs one IPC call per window.
  useEffect(() => {
    let cancelled = false
    void window.api.orch
      .hostGate()
      .then((gate) => {
        if (!cancelled) setOrchHostGate(gate)
      })
      .catch(() => {})
    const off = window.api.on('orch:host', (gate) => {
      if (!cancelled) setOrchHostGate(gate)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  // S6-11: time a parked Host with no gate read yet, and draw again when it has lasted long enough to name.
  const parkedUnread = hostDriver?.driver === 'parked' && hostDriver.gate === null
  useEffect(() => {
    setParkedSinceMs(parkedUnread ? Date.now() : null)
  }, [parkedUnread])
  useEffect(() => {
    const wait = jobsStallRecheckInMs({ driver: hostDriver, parkedSinceMs, nowMs: Date.now() })
    if (wait === null) return
    // A little past the threshold, so a timer that fires a millisecond early still finds it crossed.
    const timer = setTimeout(() => setStallTick((n) => n + 1), wait + 50)
    return () => clearTimeout(timer)
  }, [hostDriver, parkedSinceMs])

  // Who drives Jobs (limits L3): read once, then listened for, the same shape and the same reason as
  // the gate above.
  useEffect(() => {
    let cancelled = false
    void window.api.host
      .driver()
      .then((r) => {
        if (!cancelled) setHostDriver(r)
      })
      .catch(() => {})
    const off = window.api.on('host:driver', (r) => {
      if (!cancelled) setHostDriver(r)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  // Loads the Jobs sidebar snapshot and subscribes to further changes, the same shape as the run.list
  // effect above. orch.list doubles as the subscription (OrchApi's doc comment): its return value is
  // the initial payload and must be rendered here, because 'orch:state' only carries changes after it —
  // a caller that only awaits list to arm the subscription and discards the result never sees that first
  // state. orch.unwatch on cleanup is the way out, the same pair as files.watch/unwatch and
  // git.watch/unwatch — without it main keeps folding and pushing a snapshot after this view is gone.
  useEffect(() => {
    // Clearing before arming, the shape useGitStatus already uses (hooks/useGitStatus.ts: it clears on
    // a null root and clears again on every root change). Without it orchSnapshot is only ever written
    // and never reset, which shows up twice: on a project switch the previous project's Runs stay on
    // screen for the whole round trip — the flash JobsView's own comment says it avoids is a flash of
    // another project's objectives, which is worse than the "no jobs" frame it was avoiding — and with
    // no active tab nothing ever arrives at all.
    //
    // The two cases want different values. A root change means "not known yet", so null, which is what
    // JobsView's null guard draws nothing for while the request is in flight. A null root means there
    // is no project to ask about and no response is coming, so an empty snapshot goes in instead —
    // that reaches the empty state, where null would leave an unexplained blank sidebar for as long as
    // the view stays open.
    setOrchSnapshot(jobsProject === null ? { runs: [], projectFolderBusy: false } : null)
    // sidebarOpen belongs in this guard as much as jobsOpen does: collapsing the sidebar unmounts the
    // whole <aside> and JobsView with it, but jobsOpen stays true, so without this no unwatch is sent
    // and main goes on folding a snapshot on every orchestration write — inside the awaited setState,
    // i.e. in the CLI request's critical path — and pushing it to a component that is not mounted.
    // The third teardown trigger, after unmount and orch.unwatch.
    if (!jobsOpen || !sidebarOpen || !jobsProject) return
    let cancelled = false
    const asked = jobsProject
    void window.api.orch.list(asked).then(
      (snapshot) => {
        if (cancelled) return
        orchSnapshotFor.current = asked
        setOrchSnapshot(snapshot)
      },
      () => {
        // A project this app was never opened on is not its to list: said, and the open project's Jobs come back
        if (cancelled || asked === currentProjectRef.current) return
        setNeedToOpen(null)
        setJobsPin(null)
        toast.error(t('run.jump.notAllowed'))
      }
    )
    // An unchanged snapshot keeps the one held (audit UI-1): each push drew the whole app though nothing in it changed.
    const off = window.api.on('orch:state', (snapshot) => {
      if (!cancelled) setOrchSnapshot((prev) => sameOrNext(prev, snapshot))
    })
    return () => {
      cancelled = true
      off()
      void window.api.orch.unwatch()
    }
  }, [jobsOpen, sidebarOpen, jobsProject])

  // **The paired Runtimes, read each time the Jobs view opens** (Phase 6): Settings may have paired or removed one.
  useEffect(() => {
    if (!jobsOpen || !sidebarOpen) return
    void window.api.remote.list().then(
      (list) => {
        noteServerList(list)
        setPairedRuntimes(list)
      },
      () => setPairedRuntimes([])
    )
  }, [jobsOpen, sidebarOpen, pairedChanged])
  /** Whether this computer disconnected from the Jobs panel's Runtime (remote status design §7.8): nothing of it is polled
   *  then, and the view says so over what it last showed. */
  const jobsDisconnected = useServerLink(isRemoteRuntime(jobsRuntime) ? jobsRuntime : null).disconnected
  // A Runtime removed in Settings falls back to this computer.
  useEffect(() => {
    if (isRemoteRuntime(jobsRuntime) && !pairedRuntimes.some((r) => r.runtimeId === jobsRuntime)) setJobsRuntime(LOCAL)
  }, [pairedRuntimes, jobsRuntime])
  // The selected Runtime's projects; its first one is shown until the person picks another. A remote detail open
  // from the Runtime before closes: it was that Runtime's.
  useEffect(() => {
    setRemoteProjects(null)
    setRemoteProject(null)
    setRemoteProjectFor(null)
    setRemoteSnapshot(null)
    setOpenRun((o) => (o?.runtimeId ? null : o))
    if (!isRemoteRuntime(jobsRuntime)) return
    let alive = true
    let stop: () => void = () => {}
    // An unreachable Runtime has no answer, not an empty list (review I3): until it answers, the view asks for its
    // unregistered Jobs, which main answers with the last list it had, marked offline, and asks again later.
    stop = startSerialPoll(async () => {
      const list = await window.api.remote.projects(jobsRuntime).catch(() => null)
      if (!alive) return
      if (list === null) {
        setRemoteProjects((p) => p ?? [UNREGISTERED_PROJECT])
        setRemoteProject((p) => p ?? UNREGISTERED_PROJECT.id)
        setRemoteProjectFor(jobsRuntime)
        return
      }
      stop()
      setRemoteProjects(list)
      setRemoteProject((p) => (p !== null && list.some((x) => x.id === p) ? p : (list[0]?.id ?? null)))
      setRemoteProjectFor(jobsRuntime)
    }, REMOTE_JOBS_POLL_MS, {
      // Not asked while nobody sees it (performance audit, small): a hidden window, or the Jobs view closed. Nor while
      // this computer is disconnected from the Runtime
      paused: () => document.hidden || !jobsOpenRef.current || !sidebarOpenRef.current || serverLinkOf(jobsRuntime).disconnected
    })
    return () => {
      alive = false
      stop()
    }
  }, [jobsRuntime])
  // Another project's Jobs are not this one's: nothing of the last one is drawn while the new one is asked.
  useEffect(() => {
    setRemoteSnapshot(null)
  }, [remoteProject])
  // **The remote list**: asked now and every few seconds, since a Runtime pushes nothing to this app yet, and drawn
  // only through the reply gate. An unreachable Runtime answers with its last list marked offline (main keeps it).
  useEffect(() => {
    // R3 gap 1: while a remote Runtime is the Jobs panel's choice, the view or sidebar open or not: a person who goes to a
    // worker's tab to answer often closes them, and a wait is still to be heard
    if (!remotePollReady({ runtimeId: jobsRuntime, project: remoteProject, projectFor: remoteProjectFor, disconnected: jobsDisconnected })) return
    const project = remoteProject as string
    let alive = true
    // The last answered reply, to hear which workers start waiting on a person (R3 gap 1). Afresh for each Runtime and
    // project: the first reply is a baseline, so the waits already there do not all notify at once.
    let baseline: OrchSnapshot | null = null
    // One request at a time (review C1): a Runtime slower than the interval still has its offline answer drawn.
    // Hidden, it asks every 15 s instead of stopping (R3 gap 1), so a worker that waits is heard when it matters most.
    const stop = startSerialPoll(
      async () => {
        const token = replyGate.begin('jobs', jobsRuntime)
        const snapshot = await window.api.orch.list(project, jobsRuntime)
        if (!alive) return
        for (const w of newWaits(baseline, snapshot)) {
          const key = remoteSessionKey(jobsRuntime, w.sessionId)
          // An open tab's own watch notifies its wait (factsTransition): said once, not twice (final review I4)
          if (remoteSessionsRef.current.some((s) => s.key === key)) continue
          window.api.notify.remoteWaiting({ key, title: w.title })
        }
        baseline = nextBaseline(baseline, snapshot)
        // An unchanged answer keeps the object App holds (second pass R2-4), so nothing below draws again for it.
        if (replyGate.accept('jobs', jobsRuntime, token, jobsRuntimeRef.current)) {
          remoteSnapshotFor.current = `${jobsRuntime}|${project}`
          setRemoteSnapshot((prev) => sameOrNext(prev, snapshot))
        }
        // The paired list too: a Runtime's reach and last answer for the choice, and one removed elsewhere.
        const paired = await window.api.remote.list().catch(() => null)
        if (alive && paired) {
          noteServerList(paired)
          setPairedRuntimes((prev) => sameOrNext(prev, paired))
        }
      },
      () => (document.hidden ? REMOTE_JOBS_HIDDEN_POLL_MS : REMOTE_JOBS_POLL_MS)
    )
    return () => {
      alive = false
      stop()
    }
  }, [jobsRuntime, remoteProject, remoteProjectFor, replyGate, remoteRefresh, jobsDisconnected])

  // 배경 재생성이 끝나면 main 이 밀어 준다 — 그 결과가 화면에 닿는 유일한 길이다. 재생성은
  // 작업 단위가 닫힐 때 저절로 돌고 수십 초가 걸리므로, 이것이 없으면 새 설명은 사용자가 프로젝트를
  // 바꿨다 돌아올 때까지 화면에 없다.
  //
  // **실린 값을 비교하지 않는다.** main 은 프로젝트 키를 원 저장소로 접어 쓰는데(설계 D1) 렌더러는
  // 그 접기를 모른다 — 워크트리를 열고 있으면 밀려 오는 키는 이 창의 currentProject 와 다르다.
  // 그래서 어느 프로젝트의 것이든 다시 읽기만 한다: 접기를 아는 쪽(understanding.get)이 답한다.
  useEffect(() => {
    return window.api.on('understanding:changed', () => setUnderstandingSeq((n) => n + 1))
  }, [])

  // A task started, was completed/cancelled, or was interrupted — the collector's onTasksChanged
  // fires for all of these (collector.ts). Same shape as the listener just above — still not
  // comparing the pushed key against currentProject, even though this one is never folded (unlike
  // 'understanding:changed''s payload): it is just a "read again" signal, so the value carried does
  // not need to be checked before triggering the same unconditional re-read through sessionTasks.list.
  useEffect(() => {
    return window.api.on('sessionTasks:changed', () => setSessionTasksSeq((n) => n + 1))
  }, [])

  // The person typed /goal while a unit was already open on that session, so it opened nothing.
  // Silence would read as the feature being broken, and the toast carries a button that closes
  // the unit in the way — reusing completeOpenTask, the same call the row's own [완료] does.
  useEffect(
    () =>
      window.api.on('sessionTasks:goalIgnored', ({ projectPath, blockingUnitId }) => {
        // Dismissed the instant the button is pressed, not once completeOpenTask resolves — that is
        // what tells the person the press was accepted. Any outcome (hiw.open.completeEmpty, or an
        // error) arrives as its own toast afterwards.
        const id = toast.info(t('hiw.goal.ignored'), {
          action: {
            label: t('hiw.open.complete'), // same label as the row's own [완료] — same action, one key
            onClick: () => {
              dismiss(id)
              completeOpenTask(projectPath, blockingUnitId)
            }
          }
        })
      }),
    [t]
  )

  // When the project changes, that project's terminal list is read again — main holds them per project,
  // so another project's terminals stay alive and are simply not shown here
  useEffect(() => {
    // bottomRoot 로 읽는다 — 프로젝트가 없으면 홈의 터미널 목록이다. currentProject 로 걸러 두면
    // 프로젝트 없이 연 터미널이 목록에 잡히지 않아 탭이 빈 껍데기가 된다.
    if (!bottomRoot) {
      setTerminals([])
      return
    }
    let cancelled = false
    void window.api.terminal.list(bottomRoot).then(
      (list) => {
        if (cancelled) return
        setTerminals(list)
        // If another project's terminal is still active, fall back to Run (tabAfterProjectChange says which tabs
        // belong to no project).
        setBottomTab((cur) => tabAfterProjectChange(cur, list.map((x) => x.id)))
      },
      () => {
        if (!cancelled) setTerminals([])
      }
    )
    return () => {
      cancelled = true
    }
  }, [bottomRoot])

  // An event subscription (refreshed by run:status) plus one initial query, instead of polling all active runs
  useEffect(() => {
    void window.api.run.listActive().then(setActiveRuns)
    const off = window.api.on('run:status', (s) => {
      void window.api.run.listActive().then(setActiveRuns)
      // If the run belongs to the current workbench project, the local list is updated too — by runId,
      // and evicting whatever else holds that seat (a restart's replacement arrives on the old seat)
      if (currentProjectRef.current && s.projectPath === currentProjectRef.current) setRuns((prev) => upsertRun(prev, s))
      // Auto-open (the frontend preview design, §4). RunManager reports a start as one 'running' status
      // event, so this is a start, not a later change. Only the project on screen — a preview must not
      // pop over another project — and never a validation run, which nobody pressed ▶ on.
      if (s.status === 'running' && !s.validation && s.projectPath === currentProjectRef.current) {
        const cfg = runConfigsRef.current.find((c) => c.id === s.configId)
        if (cfg && cfg.type !== 'compound' && cfg.previewUrl)
          openBrowserTabRef.current(previewTargetOf(cfg.previewUrl), { awaitRunId: s.runId })
      }
      // The address a run printed, offered once. The run's tab keeps a button for it afterwards, so
      // this is only here to say the preview exists at all — the thing nobody finds on their own.
      // Not for a configured previewUrl, which has already opened itself, and not for a validation run.
      if (
        s.detectedUrl !== undefined &&
        s.status === 'running' &&
        !s.validation &&
        s.projectPath === currentProjectRef.current &&
        !previewOfferedRef.current.has(s.runId)
      ) {
        previewOfferedRef.current.add(s.runId)
        const cfg = runConfigsRef.current.find((c) => c.id === s.configId)
        const url = s.detectedUrl
        if (!(cfg && cfg.type !== 'compound' && cfg.previewUrl))
          toast.info(t('run.panel.previewFound', { url: displayHostOf(url) }), {
            action: { label: t('run.panel.previewOpen'), onClick: () => openBrowserTabRef.current(previewTargetOf(url)) }
          })
      }
    })
    return off
  }, [])

  // The console follows a chain: run.start returns the chain's first run (which runStart selects and
  // opens the panel on), and this arrives when the configuration the user actually pressed ▶ on
  // starts. The project check is the same one the run:status subscription makes, and for the same
  // reason — a run from a project the user has since switched away from must not take the selection.
  // run:launchFailed carries the same guard, for the same reason: a chain that fails in a project the
  // user is no longer looking at must not toast over whatever project they switched to.
  // The effect has no dependencies, so the open project is read through the ref, not the closure.
  useEffect(() => {
    const offFocus = window.api.on('run:focus', ({ runId, projectPath }) => {
      if (currentProjectRef.current === projectPath) setSelectedRunId(runId)
    })
    const offFailed = window.api.on('run:launchFailed', ({ message, projectPath }) => {
      if (currentProjectRef.current === projectPath) toast.error(message)
    })
    return () => {
      offFocus()
      offFailed()
    }
  }, [])

  // A preview page asked for a window. Main denied it and sent the address; the link rule routes it.
  useEffect(() => window.api.on('preview:popup', ({ url, guestId, remote }) => openGuestUrlRef.current(url, guestId, remote)), [])
  // A remote tab's page tried to move the whole tab to a loopback port that is not its Runtime's here: main refused
  useEffect(
    () =>
      window.api.on('preview:otherPort', ({ url, guestId }) => {
        const tab = tabOfGuestRef.current(guestId)
        if (tab) askOtherPortRef.current(tab, url, 'move')
      }),
    []
  )

  // The agent browser: main asks for a session's tab, asks it closed, and reports whether a script is
  // running in it — see CoreEvents' preview:agentTab / preview:agentTabClose / preview:agentBusy.
  useEffect(() => window.api.on('preview:agentTab', ({ sessionId, cwd, url, partition }) => openAgentTabRef.current(sessionId, cwd, url, partition)), [])
  // The agent app workspaces (agent workspace design): the live ones once at mount, then every change.
  useEffect(() => {
    void window.api.workspace.list().then((list) => {
      const listed = mirrorsFromList(list)
      // The frames go to their store, not into the state (second pass R2-3).
      for (const [id, m] of Object.entries(listed)) {
        if (m.frame) mirrorFrames.set(id, m.frame)
        listed[id] = { ...m, frame: null }
      }
      takeMirrors({ ...mirrorsRef.current, ...listed }, mirrorsRef.current)
    })
  }, [])
  useEffect(() => window.api.on('workspace:event', (e) => takeMirrors(takeWorkspaceEvent(mirrorsRef.current, e, mirrorFrames), mirrorsRef.current)), [])
  useEffect(() => window.api.on('preview:agentTabClose', ({ sessionId }) => closeAgentTabRef.current(sessionId)), [])
  useEffect(() => window.api.on('preview:agentBusy', ({ sessionId, busy }) => {
    setAgentBusy((prev) => (busy ? { ...prev, [sessionId]: true } : (({ [sessionId]: _b, ...rest }) => rest)(prev)))
    // A run starts with no arrow: see agentPointer's comment. setBusy(true) is sent before the script
    // runs, over the same ordered channel, so this cannot race the new run's first point.
    if (busy) setAgentPointer((prev) => (({ [sessionId]: _p, ...rest }) => rest)(prev))
  }), [])
  useEffect(() => window.api.on('preview:agentPointer', ({ sessionId, x, y, w, h, kind }) => setAgentPointer((prev) => ({ ...prev, [sessionId]: { x, y, w, h, kind, seq: (prev[sessionId]?.seq ?? 0) + 1 } }))), [])

  // The selection must never name a run the list no longer holds — with nothing to draw, the Run tab
  // shows an empty console and no row highlighted. runStart and runDismiss keep it right for what the
  // user does here, but a seat can also be taken over by a run this renderer did not ask for: an
  // orchestration validation run (ipc.ts, validation: true) reuses the earliest finished row's seat of
  // its configuration, and upsertRun then evicts the run that held it.
  useEffect(() => {
    if (runs.some((r) => r.runId === selectedRunId)) return
    const next = pickRunToShow(runs)
    if (next !== selectedRunId) setSelectedRunId(next)
  }, [runs, selectedRunId])

  // Re-detects run configurations when a seed source at the project root changes.
  // Which files those are: lib/runSeeds.ts.
  useEffect(() => {
    const norm = (p: string): string => foldPathCase(p.replace(/\\/g, '/'), window.api.platform)
    // A batch is one watcher window — seed files touched together (a git checkout) re-read the run list once
    const off = onFileChanges((batch) => {
      const root = currentProjectRef.current
      if (!root) return
      const touchesSeed = batch.changes.some((c) => {
        const base = c.path.split(/[\\/]/).pop() ?? ''
        return isSeedFile(base) && norm(parentDir(c.path)) === norm(root)
      })
      if (!touchesSeed) return
      void window.api.run.list(root).then((r) => {
        setRunConfigs(r.configs)
        setRunIsSpringBoot(r.isSpringBoot)
        setRunIsPythonProject(r.isPythonProject)
        setRunHasDockerfile(r.hasDockerfile)
        setRunContext(r.context)
        // 이 효과는 의존성이 [] 라 클로저의 currentProject 가 낡는다 — 위에서 ref 로 읽어 둔
        // root 가 지금 열린 프로젝트다. 기억을 그 키로 읽고 써야 다른 프로젝트 것을 건드리지 않는다.
        applyRunSelection(
          root,
          pickRunSelection(r.configs, runSelectedByProject.current[root], r.runs.find((x) => x.status !== 'exited')?.configId)
        )
      }).catch((err: unknown) => console.warn('Run config refresh after a seed file change failed', err))
    })
    return off
  }, [])

  /** What a freshly started run does to the screen: merged into the list, selected, its project's
   *  terminal tabs refreshed, and the panel opened. Shared by ▶ (runStart) and the explorer's "Run
   *  'x'" (runFile) — from the moment main hands back a RunStatus, the two paths are identical. Callers
   *  check currentProjectRef against `root` before calling this (the project may have changed while
   *  the IPC was in flight); merging first would inject another project's run into this list — and
   *  nothing would ever evict it: upsertRun evicts only on a seat match within the same project, and
   *  the run:status subscription filters foreign events. The row would sit there frozen at 'running',
   *  with its ⏹ and ✕ acting on another project's process. */
  const showStartedRun = async (root: string, st: RunStatus): Promise<void> => {
    setRuns((prev) => upsertRun(prev, st))
    setSelectedRunId(st.runId)
    // Starting a Run may be what opens the panel for the first time — and that also mounts this
    // project's existing terminal tabs (in a hidden state). TerminalBody replays initialBuffer only
    // once, at mount, and ignores later updates, so the latest buffer has to be read *before* the
    // setRunPanelOpen(true) that causes the mount — the same reason as in openTerminal.
    if (terminals.length > 0) {
      const list = await window.api.terminal.list(root).catch(() => terminals)
      // The same check again after the await — the project can change during this call too. Without
      // discarding, the screen shows the new project while the panel holds the previous project's
      // terminal tabs, and input goes to that shell.
      if (currentProjectRef.current !== root) return
      setTerminals(list)
    }
    setRunPanelOpen(true)
  }
  /** ▶, and the list's ↻. `configId` defaults to the toolbar's selection; the list passes its row's. Main
   *  decides whether this starts a new run or restarts a live one (decideStart) and returns the run either
   *  way — that run is merged into the list and selected, so the console follows what was just started. */
  const runStart = (configId: string | null = runSelectedId): void => {
    if (!currentProject || !configId) return
    const root = currentProject
    void window.api.run.start(root, configId).then(
      async (st) => {
        if (currentProjectRef.current !== root) return
        await showStartedRun(root, st)
      },
      (err) => toast.error(t('run.start.failed', { detail: err instanceof Error ? err.message : String(err) }))
    )
  }
  /** The explorer's "Run 'x'" item. Main creates or reuses the configuration and starts it; from here
   *  on it is a started run like any other, so it goes through the same path ▶ does. */
  const runFile = (filePath: string): void => {
    if (!currentProject) return
    const root = currentProject
    void window.api.run.runFile(root, filePath).then(
      async ({ run, configId }) => {
        if (currentProjectRef.current !== root) return
        await showStartedRun(root, run)
        // Main may have created a configuration for this file, or evicted the oldest temporary one to
        // make room. Neither reaches the renderer any other way — run.list is refetched on load, on a
        // root seed-file change and on the manager's Apply, and none of those fires here. Without this
        // the new configuration is missing from the pill's menu and the console's ↻ reports it as
        // deleted.
        const r = await window.api.run.list(root)
        if (currentProjectRef.current !== root) return
        setRunConfigs(r.configs)
        // The same rule the menu's inline ▶ follows: the pill must name what is running. `configId`
        // rather than the started run's, because a configuration with a before-launch task starts its
        // task first — the pill would otherwise name the prerequisite and stay there, and the next ▶
        // would restart that instead of the file.
        applyRunSelection(root, configId)
      },
      (err) => toast.error(t('run.start.failed', { detail: err instanceof Error ? err.message : String(err) }))
    )
  }
  /** A run the explorer asked for on a file of a pinned folder outside the current project, waiting for that file's tab
   *  to become active. The run list, its toasts and errors are filtered by the current project, so the file is first
   *  opened as a tab of the pin (which makes the pin the current project) and runs once that tab is active. */
  const pendingRunRef = useRef<{ tabId: string; filePath: string } | null>(null)
  /** The explorer's "Run 'x'". With no pin, a file within the current project (the pin inside the project, the
   *  project inside the pin, or the two the same), or the file's tab already active, it runs at once as before;
   *  otherwise it opens the file as a tab of the pin, which openFile places and activates at once, and the effect
   *  below runs it. */
  const runExplorerFile = (filePath: string): void => {
    const project = explorerProjectOf([filePath], explorerRoot, currentProject)
    if (explorerPin === null || samePath(project, currentProject, window.api.platform) || activeTabId === fileTab(filePath)) {
      runFile(filePath)
      return
    }
    pendingRunRef.current = { tabId: fileTab(filePath), filePath }
    openFile(filePath, undefined, explorerPin)
  }
  useEffect(() => {
    const pending = pendingRunRef.current
    const action = pendingRunAction(pending, activeTabId)
    if (action === 'wait') return
    pendingRunRef.current = null
    if (action === 'run' && pending) runFile(pending.filePath)
    // runFile reads this render's currentProject, which is the now active file tab's project: the tab is what decides
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId])
  const runStop = (runId: string): void => {
    void window.api.run.stop(runId)
  }
  /** Why the rail's ↻ would rerun nothing now: no run selected, or its configuration is gone (a run outlives its
   *  configuration when the manager deletes it or the temporary cap evicts it), which the rail says in the same
   *  words (rerunGone). Sending the dead id would show the person a raw NO_CONFIG. */
  const rerunBlocked = (): MessageKey | null => {
    if (serverRunRoot !== null) {
      if (serverRunActionsOff !== null) return serverRuns.offline ? 'serverRun.offline' : 'serverRun.readOnly'
      const run = serverRunShownId ? serverRuns.runs.find((r) => r.runId === serverRunShownId) : undefined
      if (!run) return 'action.blocked.noSelectedRun'
      return serverRunConfigs.some((c) => c.id === run.configId) ? null : 'run.rail.rerunGone'
    }
    const run = selectedRunId ? runs.find((r) => r.runId === selectedRunId) : undefined
    if (!run) return 'action.blocked.noSelectedRun'
    return runConfigs.some((c) => c.id === run.configId) ? null : 'run.rail.rerunGone'
  }
  /** The tab and pane keys (paneKeys.ts): cycle the active group's tabs or move to the neighbouring group. */
  const paneKeyAction = (id: ActionId): ActionHandler => ({
    blockedBy: () => (paneKeyTarget(id, layoutRef.current, activePaneIdRef.current) ? null : 'action.blocked.noTarget'),
    run: () => {
      const target = paneKeyTarget(id, layoutRef.current, activePaneIdRef.current)
      if (target?.kind === 'pane') setActivePaneId(target.paneId)
      // The path a click takes (selectWorkbenchTab), so passing a session tab also makes it the active session.
      else if (target) selectWorkbenchTabRef.current(target.tabId)
    }
  })
  /** Pane splitting, by default Ctrl+\ to the right and Ctrl+Shift+\ below, where VS Code puts them. Neither the
   *  Claude Code nor the Codex TUI uses Ctrl+\. */
  const splitAction = (dir: PaneDir): ActionHandler => {
    const target = (): PaneLeaf | null => {
      const cur = layoutRef.current
      return cur && ((activePaneIdRef.current && leafOf(cur, activePaneIdRef.current)) || firstLeaf(cur))
    }
    const cliReady = (): boolean => cli?.claude.ok === true || cli?.codex.ok === true
    const full = (): boolean => !!layoutRef.current && countLeaves(layoutRef.current) >= MAX_PANES
    return {
      // A full grid is not blocked: running it says so in a toast, as it always has.
      // The CLI that runs here, not a paired Runtime: the new session it opens is a local one.
      blockedBy: () => (full() || (target()?.tabIds.length ?? 0) >= 2 || cliReady() ? null : 'action.blocked.noLocalCli'),
      run: () => {
        if (full()) {
          toast.info(tRef.current('session.pane.maxReached'))
          return
        }
        // With 2 or more tabs in the active group, the active tab moves into a new group, whichever kind it is. A
        // file on one side and a session on the other is the arrangement this exists for.
        const group = target()
        if (group && group.tabIds.length >= 2) {
          splitActive(dir, false, group.activeTabId)
          return
        }
        // With only one tab, splitting would change nothing, so a new session is created first; cancelling leaves
        // the layout untouched. pendingSplitRef is set only when the dialog actually opens: if it does not, no
        // cleanup path runs, the value lingers, and some later unrelated session picks it up and splits.
        if (cliReady()) {
          pendingSplitRef.current = dir
          setShowNew(true)
        }
      }
    }
  }
  /** The active tab when it is a Markdown file, the only tab the preview cycle means anything on. */
  const markdownTabId = (): string | null => {
    const id = activeFileIdRef.current
    const tab = id ? fileTabsRef.current.find((tb) => tb.id === id) : undefined
    return tab && isMarkdownPath(tab.path) ? tab.id : null
  }
  /** The active pane's editor and its file tab, when the editor holds a selection (W4's attach). The pane's one editor
   *  (mdViews, by pane) shows the pane's active tab, so the two belong together whenever that tab is a file. */
  const activeEditorSelection = (): { tab: (typeof fileTabs)[number]; view: EditorView } | null => {
    const id = activeFileIdRef.current
    const tab = id ? fileTabsRef.current.find((f) => f.id === id) : undefined
    const paneId = activePaneIdRef.current
    const view = paneId ? mdViews[paneId] : undefined
    if (!tab || !view || view.state.selection.main.empty) return null
    return { tab, view }
  }
  /** Opens the preview for a piece of context, offering the sessions that may receive it (sessionFits: local, alive,
   *  in the piece's folder and holding its file). None: said, and nothing opens. */
  const openContextPreview = (
    ref: ContextRef,
    made: { text: string; masked: number; cut: boolean; stripped: number },
    more: { keepEnd?: boolean; dirty?: boolean; mainOnly?: boolean } = {}
  ): void => {
    const fitting = sessionsRef.current
      .filter((s) => sessionFits(ref, { cwd: s.cwd, alive: s.status !== 'exited' }))
      // A session an agent or Astera started (a Job's coordinator, a worker) is typed into and submitted by Astera, which
      // would send the pasted context with its own message: offered last, marked, never the default
      .sort((a, b) => Number(a.startedBy === 'agent') - Number(b.startedBy === 'agent'))
    // An Antigravity or OpenCode session's tab in the piece's folder (release step 7), offered after them; none open, the
    // list is what it was
    const agents = agentSendTargets({ terminals: agentTabsRef.current, chats: acpTabsRef.current, status: acpStatus, t }).filter((a) =>
      sessionFits(ref, { cwd: a.cwd, alive: true })
    )
    if (fitting.length === 0 && agents.length === 0) {
      // A row of a Job's worker folder fits only a session working there: say which folder (final review I3)
      toast.info(currentProject && isUnder(currentProject, ref.root) ? t('context.noSession') : t('context.noSessionIn', { folder: ref.root }))
      return
    }
    setContextPreview({
      ref,
      text: made.text,
      masked: made.masked,
      cut: made.cut ? (more.keepEnd ? 'end' : 'start') : null,
      stripped: made.stripped,
      dirty: more.dirty === true,
      mainOnly: more.mainOnly === true,
      sessions: [
        ...fitting.map((s) => ({
          id: s.id,
          title: s.title,
          account: accounts.find((a) => a.id === s.accountId)?.label ?? s.accountId,
          chat: sessionKindOf(s) === 'chat',
          agent: s.startedBy === 'agent'
        })),
        ...agents.map((a) => ({ id: a.id, title: a.title, account: a.account, chat: a.chat, agent: false, agentTab: { prompt: a.now === 'prompt' } }))
      ]
    })
  }
  const openSelectionContext = (): void => {
    const sel = activeEditorSelection()
    if (!sel) return
    const { from, to } = sel.view.state.selection.main
    const made = selectionContext({
      path: sel.tab.path,
      root: sel.tab.projectRoot,
      doc: sel.view.state.doc.toString(),
      saved: fileBuffersRef.current[sel.tab.id]?.savedContent ?? '',
      from,
      to
    })
    if (!made.ok) {
      toast.info(t(made.reason === 'credential' ? 'context.credential' : 'action.blocked.noSelection'))
      return
    }
    openContextPreview(made.ref, contextText(made.ref, made.excerpt, made.language, { dirty: made.dirty }), {
      dirty: made.dirty,
      mainOnly: sel.view.state.selection.ranges.length > 1
    })
  }
  /** Puts the previewed text in a session's input, never submitting it (spec W4: attach by default). Checked first, in
   *  this order: the file it came from still holds what it held when taken, read from disk now (neither the buffer nor
   *  the watcher can say so: a dirty buffer keeps its saved text through a change, and the watcher follows only the
   *  explorer's project), the session still fits, it is not holding a dialog (a paste would answer it, as Design Mode
   *  found), and it takes this paste (a terminal without bracketed paste takes no line breaks). Its tab comes forward
   *  first, since a chat composer cannot take focus while hidden, and what is said afterwards is what happened. */
  const attachContext = async (sessionId: string): Promise<AttachOutcome> => {
    const p = contextPreview
    if (!p) return 'notReady'
    if (p.ref.path !== undefined && p.ref.revision !== undefined) {
      try {
        const disk = await window.api.files.read(p.ref.path)
        if (disk.binary || contentRevision(toLf(disk.content)) !== p.ref.revision) return 'changed'
      } catch {
        return 'changed' // gone, or no longer readable: it is not what was taken
      }
    }
    // An Antigravity or OpenCode session's tab (release step 7): the same checks, then through the hold, which puts the text
    // in its input now when the agent is free and else once it is, never submitted
    if (isAgentTerminalId(sessionId) || isAcpSessionId(sessionId)) {
      const target = agentSendTargetNow(sessionId)
      if (target === null || target.now === 'gone' || !sessionFits(p.ref, { cwd: target.cwd, alive: true })) return 'notReady'
      if (target.now === 'prompt') return 'waiting'
      // A terminal's paste is asked now, as a Claude terminal's is; a chat's composer is there only while its tab shows
      if (!target.chat && !sessionBus.canPaste(sessionId, p.text)) return 'notReady'
      agentSendHold.send(sessionId, { text: p.text, submit: false }, target.now === 'free' || target.now === 'none')
      setContextPreview(null)
      return 'sent'
    }
    const s = sessionsRef.current.find((x) => x.id === sessionId)
    if (!s || !sessionFits(p.ref, { cwd: s.cwd, alive: s.status !== 'exited' })) return 'notReady'
    const screen = sessionBus.screenOf(sessionId)
    if (screen !== null && isWaitingOnDialog(screen)) return 'waiting'
    if (!sessionBus.canPaste(sessionId, p.text)) return 'notReady'
    selectWorkbenchTab(sessionTab(sessionId))
    requestAnimationFrame(() => {
      const landed = sessionBus.pasteInto(sessionId, p.text)
      toast.info(t(landed ? 'context.preview.attached' : 'context.preview.notPasted', { name: s.title }))
    })
    setContextPreview(null)
    return 'sent'
  }
  /** An open Antigravity or OpenCode tab as a send reads it now (lib/agentSendHold.ts), or null when none is open for it. */
  const agentSendTargetNow = (id: string): AgentSendTarget | null => {
    const terminal = agentTabsRef.current.find((a) => a.sessionId === id)
    if (terminal) return agentSendTargetOf({ terminal }, t)
    const chat = acpTabsRef.current.find((a) => a.id === id)
    return chat ? agentSendTargetOf({ chat }, t) : null
  }
  /** A send the hold puts in (lib/agentSendHold.ts), the session read again now, at the moment it goes (spec §2: never while
   *  it is not free or shows a prompt). Only at the person's own send (`atSend`) does its tab come forward, where a Claude
   *  session's does: the editor's first, the browser's once sent. A held send that goes in later moves neither the view
   *  nor the keyboard (fix round 1). The editor's and the problems list's text goes into the tab's input, never submitted:
   *  a terminal's xterm paste, which takes it hidden or not, or a chat's composer, read again before each paste; a chat's
   *  held text that goes in later waits as its draft, which its pane puts in once the person is in its composer. The
   *  browser's is submitted by the Host's `agent-send` as the person's, which types only while the agent is free and holds
   *  the Enter back when a prompt opens meanwhile. */
  const deliverAgentSend = async (id: string, item: HeldSend, atSend: boolean): Promise<AgentSendOutcome> => {
    const target = agentSendTargetNow(id)
    if (target === null) return 'gone'
    // A session whose state is never reported is never free: refused at once, said in its own words, never held
    if (target.now === 'none') {
      agentSendSaidRef.current.set(id, t('context.preview.agentNoStatus'))
      return 'gone'
    }
    if (target.now !== 'free') return target.now
    const name = agentSendName(target)
    if (!item.submit) {
      if (!atSend && target.chat) {
        // Its composer is there only while its tab shows, and takes text only with the focus: the text waits as its draft
        keepDraft(id, withHeldText(draftOf(id), item.text))
        agentSendSaidRef.current.set(id, t('context.preview.attached', { name }))
        return 'sent'
      }
      // At the send, its tab first, as a Claude session's; a chat's composer mounts with its tab and opens once its facts
      // are read: tried again until it is there
      if (atSend) selectWorkbenchTabRef.current(sessionTab(id))
      const outcome = await pasteWhenFree({
        now: () => agentSendTargetNow(id)?.now ?? 'gone',
        paste: () => sessionBus.pasteInto(id, item.text),
        wait: () => new Promise((resolve) => setTimeout(resolve, 50)),
        tries: 60
      })
      if (outcome === 'sent') agentSendSaidRef.current.set(id, t('context.preview.attached', { name }))
      return outcome
    }
    let r: { status: number; body: unknown }
    try {
      r = await localAcpCall(target.route)('agent-send', { id, text: item.text, by: 'person' })
    } catch (err) {
      // No Host answered: said in its own words
      agentSendSaidRef.current.set(id, callErrorText(err))
      return 'gone'
    }
    const answer = agentSendAnswer(r)
    if (answer === null) {
      agentSendSaidRef.current.set(id, tm(agentTerminalRefusalMessage(r, { agent: target.agent })) ?? '')
      return 'gone'
    }
    if (answer.outcome === 'sent') {
      // At the send, its tab once sent, as a Claude session's
      if (atSend) selectWorkbenchTabRef.current(sessionTab(id))
      // Typed with its Enter held back (a prompt opened while it was drawn): it is in the input, not sent
      agentSendSaidRef.current.set(id, t(answer.typed ? 'context.preview.attached' : 'preview.design.sent', { name }))
    }
    return answer.outcome
  }
  agentSendDeliverRef.current = deliverAgentSend
  /** What the hold says of a send: it waits for the agent to be free, it replaced the one waiting, it went in, or it could
   *  not; a delivery's own words first when it had some (which input it went into, or why the Host refused it). */
  const sayAgentSend = (id: string, what: 'held' | 'replaced' | 'dropped' | 'sent'): void => {
    const said = agentSendSaidRef.current.get(id)
    agentSendSaidRef.current.delete(id)
    if (what === 'held') toast.info(t('context.preview.heldUntilFree'))
    else if (what === 'replaced') toast.info(t('context.preview.heldReplaced'))
    else if (what === 'dropped') toast.error(said ?? t('context.preview.heldDropped'))
    else if (said !== undefined) toast.info(said)
  }
  agentSendNotifyRef.current = sayAgentSend
  /** A hunk of a Job's diff to a repair Job draft (spec W4): the detail closes and the new Job form opens with the
   *  objective filled in; nothing is created until the person presses Create there. The form makes a Job in the
   *  explorer's project, so a Run of another project drafts nothing and says to open that project first. */
  const openRepairDraft = (run: { projectPath: string; runId: string }, file: string, diff: string, rowIndex: number): void => {
    const hunk = hunkAt(diffLines(diff), rowIndex)
    if (!hunk) return
    if (!jobsProject || !isUnder(jobsProject, run.projectPath) || !isUnder(run.projectPath, jobsProject)) {
      toast.info(t('context.diff.otherProject'))
      return
    }
    setOpenRun(null)
    setNewRunDraft(repairObjective({ file, hunk, projectPath: run.projectPath, runId: run.runId }))
    setNewRunOpen(jobsProject)
  }
  /** Problems rows to an agent session (Phase 3 Part 1): the files they name are read from disk now, so the lines around
   *  each problem are what the agent will find, then the same preview and paste as a selection. A file that cannot be
   *  read is left out of the lines; its problem still goes by its words. */
  const sendProblems = async (rows: Diagnostic[]): Promise<void> => {
    const root = currentProject
    if (!root || rows.length === 0) return
    const files: Record<string, string> = {}
    for (const p of new Set(rows.flatMap((d) => (d.path !== undefined && d.line !== undefined ? [d.path] : [])))) {
      try {
        const read = await window.api.files.read(p)
        if (!read.binary) files[p] = toLf(read.content)
      } catch {
        // gone or unreadable: the problem goes by its words
      }
    }
    const made = problemsContext({ rows, root, files })
    if (!made.ok) {
      if (made.reason === 'folders') toast.info(t('problems.send.folders'))
      return
    }
    openContextPreview(made.ref, contextText(made.ref, made.excerpt, made.language))
  }
  /** Problems with no Task that can take a repair, as a new Job draft (the hunk's way, openRepairDraft). */
  const openProblemsDraft = (rows: Diagnostic[]): void => {
    const root = currentProject
    if (!root) return
    setNewRunDraft(problemsObjective(rows, root))
    setNewRunOpen(root)
  }
  /** Has an agent fix the chosen problems (Phase 3 Part 1). Rows of one Task go to that Task as a repair request: the
   *  Host is asked first whether the Task takes one (a dry run, which changes nothing), then the person confirms with
   *  the Job and Task named and, past the bound, how many go; a refusal, from the dry run or from the real call after
   *  the state moved, says why and offers a new Job draft instead (final review M10). Rows of no Task, or of several,
   *  go to the draft directly. */
  const fixProblems = async (rows: Diagnostic[]): Promise<void> => {
    const root = currentProject
    if (!root || rows.length === 0) return
    const request = repairRequestOf(rows, root)
    const origin = rows[0].origin
    if (!request || !origin) return openProblemsDraft(rows)
    const offerDraft = async (key: MessageKey): Promise<void> => {
      const ok = await confirmModal({ title: t('problems.fix.cannotTitle'), body: `${t(key)} ${t('problems.fix.offerDraft')}`, confirmLabel: t('problems.fix.draft') })
      if (ok) openProblemsDraft(rows)
    }
    await requestRepair(root, request, { job: origin.job ?? origin.runId, task: origin.task, count: rows.length }, offerDraft)
  }
  /** A repair request to one Task (Phase 3 Part 1; the diff's review findings use it too, Part 4): the Host is asked
   *  first whether the Task takes one (a dry run, which changes nothing), then the person confirms with the Job and Task
   *  named and, past the bound, how many go, then the request goes. A refusal, from the dry run or from the real call
   *  after the state moved, goes to `onRefused` in its own words (final review M10). */
  const requestRepair = async (root: string, request: RepairRequest, names: { job: string; task: string; count: number }, onRefused: (key: MessageKey) => Promise<void>): Promise<void> => {
    /** A failed call is an answer like any other, said as one. */
    const failedCall = (e: unknown): { status: number; body: unknown } => ({ status: 0, body: { error: e instanceof Error ? e.message : String(e) } })
    const call = (args: Record<string, unknown>) => window.api.orch.command(root, 'tasks-repair', args).catch(failedCall)
    const dry = repairAnswer(await call({ ...request, dryRun: true }))
    if (dry.kind === 'refused') return onRefused(dry.key)
    if (dry.kind === 'failed') {
      toast.error(t('problems.fix.failed', { error: dry.error }))
      return
    }
    // At most ASKED_FINDINGS_MAX ride; the dry run says how many will (final review M11)
    const capped = dry.asked !== undefined && dry.asked < request.finding.length ? ` ${t('problems.fix.capped', { kept: dry.asked })}` : ''
    const ok = await confirmModal({
      title: t('problems.fix.title'),
      body: `${t('problems.fix.body', { job: names.job, task: names.task, count: names.count })}${capped}`,
      confirmLabel: t('problems.fix.confirm')
    })
    if (!ok) return
    const asked = repairAnswer(await call(request))
    if (asked.kind === 'ok') toast.info(t('problems.fix.asked', { task: names.task }))
    else if (asked.kind === 'refused') await onRefused(asked.key)
    else toast.error(t('problems.fix.failed', { error: asked.error }))
  }
  /** One dismissal command per Task (Phase 3 Part 1b), then one line for all of them: how many changed, or the first
   *  refusal in its own words. */
  const changeFindings = async (root: string, cmd: 'tasks-dismiss' | 'tasks-undismiss', groups: Array<{ task: string; finding: string[] }>, note?: string): Promise<void> => {
    let changed = 0
    let error: string | null = null
    for (const g of groups) {
      const r = await window.api.orch
        .command(root, cmd, { task: g.task, finding: g.finding, ...(note !== undefined ? { note } : {}) })
        .catch((e: unknown) => ({ status: 0, body: { error: e instanceof Error ? e.message : String(e) } }))
      const body = (r.body ?? {}) as { dismissed?: unknown; undismissed?: unknown; error?: unknown }
      if (r.status === 200) changed += Number(body.dismissed ?? body.undismissed ?? 0)
      else error ??= typeof body.error === 'string' ? body.error : String(r.status)
    }
    if (error !== null) toast.error(t('problems.dismiss.failed', { error }))
    else toast.info(t(cmd === 'tasks-dismiss' ? 'problems.dismiss.done' : 'problems.undismiss.done', { count: changed }))
  }
  /** Sets the chosen findings aside with a person's note (Phase 3 Part 1b). They stay listed, dimmed, and no verdict
   *  changes; the note is asked in the confirmation itself. */
  const dismissProblems = async (rows: Diagnostic[]): Promise<void> => {
    const root = currentProject
    const groups = dismissGroups(rows)
    if (!root || !groups) return
    const note = await confirmModalWithInput({
      title: t('problems.dismiss.title'),
      body: t('problems.dismiss.body', { count: rows.length }),
      confirmLabel: t('problems.dismiss.confirm'),
      input: { label: t('problems.dismiss.note'), maxLength: FINDING_NOTE_MAX }
    })
    if (note === null) return
    await changeFindings(root, 'tasks-dismiss', groups, note)
  }
  /** Takes the dismissal of the chosen findings back, each to where it was; nothing is lost, so nothing is asked. */
  const undismissProblems = async (rows: Diagnostic[]): Promise<void> => {
    const root = currentProject
    const groups = dismissGroups(rows)
    if (!root || !groups) return
    await changeFindings(root, 'tasks-undismiss', groups)
  }
  /** Opens the palette box on actions, on files or on text in files. A menu left open (a tab's menu draws above the palette's backdrop)
   *  would stay on screen and keep acting on the workbench behind it, so the two the keyboard can open are closed. */
  const openPalette = (query: PaletteStart): void => {
    // Where focus goes back on closing, read here, before the box takes it, and only from closed: an action chosen in
    // the box that reopens it on the other list (going to a file) keeps the element focused before the first opening.
    if (paletteOpen === null) paletteRestoreRef.current = document.activeElement as HTMLElement | null
    setTabMenu(null)
    setRunMenuOpen(false)
    setPaletteOpen({ query })
  }
  /** Shows the panels a layout asks for (spec W3): one sidebar view, as the rail shows one, and the bottom panel on its
   *  tab (shownBottomTab falls back while that tab is not available). */
  const applyPanels = (p: SavedPanels): void => {
    const s = sidebarStateOf(p.sidebar.open, p.sidebar.view)
    setSidebarOpen(s.open)
    setExplorerOpen(s.explorer)
    setJobsOpen(s.jobs)
    setHiwOpen(s.understanding)
    setPluginSidebar(s.plugin ?? null)
    setRunPanelOpen(p.bottom.open)
    setBottomTab(p.bottom.tab)
    // A preset that shows the cluster view is the person asking for it
    if (p.bottom.open && p.bottom.tab === 'kube') setKubeHeld(false)
  }
  /** The two sizes, as their resizers keep them (the same keys and bounds). */
  const setSidebarSize = (w: number): void => {
    const width = Math.min(520, Math.max(160, Math.round(w)))
    setSidebarWidth(width)
    try {
      localStorage.setItem('cm.sidebarWidth', String(width))
    } catch {
      // Storage off: the width holds for this run
    }
  }
  const setPanelHeight = (h: number): void => {
    const height = Math.min(800, Math.max(120, Math.round(h)))
    setRunPanelHeight(height)
    try {
      localStorage.setItem('cm.runPanelHeight', String(height))
    } catch {
      // Storage off: the height holds for this run
    }
  }
  /** Every open tab in leaf order, and the one the active pane shows: what a preset arranges. */
  const openTabsNow = (): { tabIds: string[]; active: string | null } => {
    const cur = layoutRef.current
    if (!cur) return { tabIds: [], active: null }
    const pane = activePaneIdRef.current !== null ? leafOf(cur, activePaneIdRef.current) : null
    return { tabIds: leaves(cur).flatMap((l) => l.tabIds), active: pane?.activeTabId ?? null }
  }
  const applyTree = (placed: { root: PaneNode; activePaneId: string } | null): void => {
    if (!placed) return
    setLayout(placed.root)
    setActivePaneId(placed.activePaneId)
  }
  /** A built-in preset (core/panes/presets.ts): the open tabs rearranged and the preset's panels shown. Nothing is
   *  opened or started; with no tab open only the panels change. */
  const applyPreset = (id: PresetId): void => {
    const { tabIds, active } = openTabsNow()
    applyTree(presetTree(id, tabIds, active))
    const p = presetPanels(id)
    applyPanels(p)
    // Room for this opening only, like the rail's (K3): the height the person dragged stays theirs
    if (p.bottomHeight === 'tall') setRunPanelHeight(Math.min(800, Math.max(runPanelHeight, Math.round(window.innerHeight * 0.45))))
    if (id === 'default') {
      setSidebarSize(500)
      setPanelHeight(220)
    }
  }
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [savedPresets, setSavedPresets] = useState(readSavedPresets)
  /** Keeps the window's layout as a saved preset under `name` (a same name is replaced where it stood). */
  const savePreset = (name: string): 'saved' | 'full' => {
    const now = layoutRecordRef.current()
    const next = withPreset(savedPresets, { name, tree: now.tree, panels: now.panels, sidebarWidth, bottomHeight: runPanelHeight })
    if (next === 'full') return 'full'
    setSavedPresets(next)
    writeSavedPresets(next)
    return 'saved'
  }
  const deletePreset = (name: string): void => {
    const next = withoutPreset(savedPresets, name)
    setSavedPresets(next)
    writeSavedPresets(next)
  }
  const applySavedPreset = (p: SavedPreset): void => {
    const { tabIds, active } = openTabsNow()
    applyTree(applySaved(p, tabIds, active))
    applyPanels(p.panels)
    setSidebarSize(p.sidebarWidth)
    setPanelHeight(p.bottomHeight)
    setPresetsOpen(false)
  }
  // What each action does, and when it cannot (ADR-007). Rebuilt every render, so a handler reads this render's
  // state; the registry's delegates read it from here. A Record over ActionId: an action added to ACTIONS without a
  // handler here does not compile.
  actionImplRef.current = {
    'explorer.toggleMode': { run: toggleExplorer },
    // Ctrl+W, like closing a browser tab: only a tab that opens and closes freely (closableTabIdRef). A session is
    // not one, since closing it kills a process; the tab strip's × still closes it.
    'explorer.closeFileTab': {
      blockedBy: () => (closableTabIdRef.current ? null : 'action.blocked.noClosableTab'),
      run: () => {
        const id = closableTabIdRef.current
        // The shared closer, so a dirty file still asks first and a record tab takes its own branch.
        if (id) closeWorkbenchTabRef.current(id)
      }
    },
    // Cycles the Markdown preview mode. The toolbar's buttons set a mode directly; only this cycles.
    'explorer.cyclePreview': {
      blockedBy: () => (markdownTabId() ? null : 'action.blocked.notMarkdown'),
      run: () => {
        const id = markdownTabId()
        if (id) setMdMode(id, cycleViewMode(mdModesRef.current[id] ?? defaultMdMode()))
      }
    },
    // The rail's sidebar buttons: pressed again they close the view, which is what the button does.
    'sidebar.home': { run: toggleSessions },
    'sidebar.jobs': { run: toggleJobs },
    'sidebar.howItWorks': { run: toggleHiw },
    'sessionTab.prev': paneKeyAction('sessionTab.prev'),
    'sessionTab.next': paneKeyAction('sessionTab.next'),
    'pane.splitRight': splitAction('row'),
    'pane.splitDown': splitAction('col'),
    'pane.focusLeft': paneKeyAction('pane.focusLeft'),
    'pane.focusRight': paneKeyAction('pane.focusRight'),
    'pane.focusUp': paneKeyAction('pane.focusUp'),
    'pane.focusDown': paneKeyAction('pane.focusDown'),
    // ▶ for the toolbar's selection.
    'run.run': {
      blockedBy: () =>
        serverRunRoot !== null
          ? serverRuns.offline
            ? 'serverRun.offline'
            : serverRunReadOnly
              ? 'serverRun.readOnly'
              : !serverRunSelectedId
                ? 'action.blocked.noRunConfig'
                : null
          : !currentProject
            ? 'action.blocked.noProject'
            : !runSelectedId
              ? 'action.blocked.noRunConfig'
              : null,
      run: () => (serverRunRoot !== null ? serverRunStart() : runStart())
    },
    // The expansion the toolbar's ⏹ makes (toolbarState.stopTargets), so a compound stops every live member.
    'run.stop': {
      blockedBy: () =>
        serverRunRoot !== null && serverRunActionsOff !== null
          ? serverRuns.offline
            ? 'serverRun.offline'
            : 'serverRun.readOnly'
          : (serverRunRoot !== null ? toolbarState(serverRuns.runs, serverRunSelectedId, serverRunConfigs) : toolbarState(runs, runSelectedId, runConfigs)).stopTargets.length > 0
            ? null
            : 'action.blocked.nothingRunning',
      run: () =>
        serverRunRoot !== null
          ? toolbarState(serverRuns.runs, serverRunSelectedId, serverRunConfigs).stopTargets.forEach(serverRuns.stop)
          : toolbarState(runs, runSelectedId, runConfigs).stopTargets.forEach(runStop)
    },
    // What the run list's ↻ does: restart the selected run's own configuration.
    'run.rerun': {
      blockedBy: rerunBlocked,
      run: () => {
        if (rerunBlocked() !== null) return
        if (serverRunRoot !== null) {
          const configId = serverRuns.runs.find((r) => r.runId === serverRunShownId)?.configId
          if (configId) serverRunStart(configId)
          return
        }
        const configId = runs.find((r) => r.runId === selectedRunId)?.configId
        if (configId) runStart(configId)
      }
    },
    // The toolbar and its menu exist only for an open project. Forcing the menu open with none would arm it to
    // spring open by itself the next time a project opens, since RunConfigMenu is controlled and mounts open.
    'run.selectConfig': {
      blockedBy: () => (currentProjectRef.current || serverRunRoot !== null ? null : 'action.blocked.noProject'),
      run: () => setRunMenuOpen((v) => !v)
    },
    // The placeholder's and a group's + button: the same gate (canStart), then the new-session dialog.
    'session.new': { blockedBy: () => (canStart() ? null : 'action.blocked.noCli'), run: () => setShowNew(true) },
    // The Jobs sidebar's New Job, with its guard: without a project newRunOpen must never become true.
    'job.new': { blockedBy: () => (jobsProject ? null : 'action.blocked.noProject'), run: () => setNewRunOpen(jobsProject) },
    // The rail's Kubernetes icon, shown under the same condition.
    'kube.open': { blockedBy: () => (kubectlFound && bottomRoot ? null : 'action.blocked.noKubectl'), run: kubeRail },
    // The rail's Git button, shown under the same condition.
    'git.open': { blockedBy: () => (gitInstalled ? null : 'action.blocked.noGit'), run: gitRail },
    'palette.open': { run: () => openPalette('>') },
    'needsYou.open': { run: toggleNeeds },
    // The layout presets (spec W3): never blocked, since with no tab open the panels still change
    'layout.coding': { run: () => applyPreset('coding') },
    'layout.review': { run: () => applyPreset('review') },
    'layout.agents': { run: () => applyPreset('agents') },
    'layout.devops': { run: () => applyPreset('devops') },
    'layout.reset': { run: () => applyPreset('default') },
    'layout.presets': { run: () => setPresetsOpen(true) },
    // The same box on files (spec W2), over the explorer's project. With no project it still opens: the box says why it is
    // empty, where a key that did nothing would explain nothing.
    'file.quickOpen': { run: () => openPalette('') },
    // The same box on text in the project's files (spec W2), with or without a project for the same reason.
    'search.text': { run: () => openPalette('%') },
    // The bottom panel on the Problems tab (spec W5); there is no tab without a project
    'problems.open': {
      blockedBy: () =>
        workspaceFeaturesRef.current?.problemsTab !== true ? 'action.blocked.featureOff' : currentProject || shellServerRoot ? null : 'action.blocked.noProject',
      run: () => {
        setRunPanelOpen(true)
        setBottomTab('problems')
      }
    },
    // The editor selection to an agent, after a preview (spec W4).
    'context.attachSelection': {
      blockedBy: () =>
        workspaceFeaturesRef.current?.contextBridge !== true ? 'action.blocked.featureOff' : activeEditorSelection() ? null : 'action.blocked.noSelection',
      run: () => openSelectionContext()
    }
  }
  /** The list's ✕ on a finished run. main drops it (its exitCode and output with it — otherwise a run.list
   *  re-read brings the row back) and the local list follows without waiting. Selection moves to the
   *  nearest remaining row. With no runs and no terminals left the panel collapses: a panel with nothing
   *  but ＋ in it is worse than a collapsed one. An open logs tab keeps it open: it is something to see. */
  const runDismiss = (runId: string): void => {
    void window.api.run.dismiss(runId)
    const remaining = runs.filter((r) => r.runId !== runId)
    setRuns(remaining)
    if (selectedRunId === runId) setSelectedRunId(pickRunToShow(remaining))
    if (remaining.length === 0 && terminals.length === 0 && logTabs.length === 0 && shellTabs.length === 0 && serverShells.tabs.length === 0) setRunPanelOpen(false)
  }
  /** Opens the two-pane manager, snapshotting the current project the way managerFor's own comment
   *  explains. Shared by the toolbar's ⋮ item and the configuration menu's "Edit '<name>'…" row — the
   *  only difference between them is which configuration the dialog opens on. */
  const openRunManager = (initialSelectedId?: string): void => {
    // A server project's configurations are the server's (server runs design §5.8): the editor opens on its list, once read
    if (serverRunRoot !== null) {
      if (serverRuns.configs === null) {
        // Said why (offline, a damaged file on the server), and asked for again: the next press may find it
        const why = serverRuns.offline ? 'OFFLINE' : serverRuns.configsRefused
        if (why !== null) toast.error(serverRefusal(why, t) ?? t('serverRun.config.readFailed', { detail: why }))
        void serverRuns.reloadConfigs()
        return
      }
      // Read again as it opens: the server's own app may have attached or let go since the list was read, and the lock
      // follows the answer before anything is typed
      void serverRuns.reloadConfigs()
      setServerManagerFor({ key: `${serverRunRoot.runtimeId}\n${serverRunRoot.projectId}`, ...(initialSelectedId !== undefined ? { initialSelectedId } : {}) })
      return
    }
    if (!currentProject || !runContext) return
    setManagerFor({
      projectPath: currentProject,
      configs: runConfigs,
      context: runContext,
      isSpringBoot: runIsSpringBoot,
      isPythonProject: runIsPythonProject,
      hasDockerfile: runHasDockerfile
    })
    setManagerInitialSelectedId(initialSelectedId)
  }
  /** RunConfigManager's Apply. On success the toolbar's list is refetched the same way the old
   *  per-item save did — promoting a seed *removes* an id (mergeConfigs stops emitting seed:npm:dev the
   *  moment a stored config shares its seedKeyOf), so the selection has to be reconciled or ▶ keeps a
   *  seed id that no longer resolves. On refusal nothing was stored; the dialog shows the reasons. A
   *  throw (the save itself failing, not a refused item) becomes a toast and an empty-error refusal.
   *
   *  Takes the project explicitly instead of reading currentProject — the dialog is pinned to the
   *  project it opened with (see managerFor), and that can differ from whatever the toolbar shows by
   *  the time Apply fires. */
  const runManagerApply = async (projectPath: string, configs: RunConfig[]): Promise<SaveConfigsResult> => {
    try {
      const result = await window.api.run.saveConfigs(projectPath, configs)
      // The toolbar only follows when it is still showing the project that was applied — the dialog is
      // pinned to the project it opened with, so those two can differ.
      if (result.ok && currentProjectRef.current === projectPath) {
        const r = await window.api.run.list(projectPath)
        setRunConfigs(r.configs)
        setRunContext(r.context)
        applyRunSelection(projectPath, pickRunSelection(r.configs, runSelectedByProject.current[projectPath]))
      }
      return result
    } catch (err) {
      // A refused *item* comes back as ok:false with reasons the dialog paints; a throw is the save
      // itself failing (the disk, a permission) and has no item to name — so it takes the toast the
      // single-item save used to, and the dialog keeps the draft with nothing marked.
      toast.error(t('run.config.saveFailed', { detail: err instanceof Error ? err.message : String(err) }))
      return { ok: false, errors: [] }
    }
  }
  /** 실행 중 목록에서 다른 프로젝트로 점프. 트리 루트는 활성 탭이 정하므로, 그 프로젝트에 속한 탭을
   *  활성으로 만드는 것이 곧 '그리로 간다'는 뜻이다. 세션을 먼저 찾고 없으면 그 프로젝트의 파일 탭을
   *  쓴다.
   *
   *  **둘 다 없으면 sticky 루트를 그 프로젝트로 옮긴다.** 이 폴백은 탭이 하나도 없는 상태에서만
   *  무언가를 한다 — runSlot 이 explorerRoot 에서 currentProject 로 옮겨 오면서 처음 생긴 상태이고,
   *  그 상태에서는 이 툴바가 그려지는데도(전역 실행 목록이 거기 있다) 활성화할 탭이 없어 점프 버튼이
   *  조용히 아무 일도 하지 않았다.
   *
   *  이것이 없앤 '탐색기에서 열기' 버튼들의 모순을 되살리지 않는 이유: 그 버튼들은 **탭이 있는
   *  상태에서** 루트를 핀으로 바꾸려 했고, activeTabRoot 가 언제나 stickyRoot 를 이기므로
   *  (currentProject 참고) 화면이 움직이지 않아 무력했다. 여기서는 탭이 있으면 위의 두 분기가 먼저
   *  탭 활성화로 끝나므로 이 줄에 도달하지 않는다 — 즉 이기지 못하는 자리에서 이기려 하지 않는다.
   *  경로는 run.listActive 가 준 것이라 main 의 가드가 이미 허용한 값이다. */
  const runJump = (projectPath: string): void => {
    const norm = (p: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''), window.api.platform)
    const target = norm(projectPath)
    const session = sessionsRef.current.find((s) => norm(s.cwd) === target)
    if (session) {
      selectWorkbenchTabRef.current(sessionTab(session.id))
      return
    }
    const file = fileTabsRef.current.find((t) => norm(t.projectRoot) === target)
    if (file) {
      selectWorkbenchTabRef.current(file.id)
      return
    }
    // 탭이 하나도 없다 — 기억을 옮기면 화면이 실제로 움직인다. 다만 **복원과 같은 확인을 거친다.**
    // 검증 없이 채택하면 경로 가드가 허용하지 않는 프로젝트가 currentProject 가 되고, 그것을 읽는
    // 네 소비자(탐색기·실행 구성·Jobs·터미널)가 전부 거부를 받는다 — 그리고 그 값이 localStorage 에
    // 남아 다음 실행까지 간다. files.list 를 쓰는 이유도 복원과 같다: 탐색기가 이 루트로 어차피 부르는
    // 호출이라 존재와 허용을 한 번에 답한다.
    void window.api.files.list(projectPath).then(
      () => {
        setStickyRoot(projectPath)
        sticky.write(projectPath)
      },
      // 조용히 아무 일도 하지 않으면 이 버튼이 다시 '눌리는데 안 되는' 컨트롤이 된다 — 그것을 없애려고
      // 이 폴백을 만들었으므로, 갈 수 없는 이유를 말한다
      () => toast.error(t('run.jump.notAllowed'))
    )
  }

  // openTerminal calls newTerminal below, so it is declared first to match reading order — an arrow
  // function is not hoisted, but this is only definition order rather than execution, so no order can
  // produce a runtime reference error (both are created when the component body runs, and the actual
  // call happens later on a click, by which time openTerminal's closure over newTerminal is initialised).
  const newTerminal = async (): Promise<void> => {
    // bottomRoot — openTerminal 과 같은 경로여야 한다. currentProject 로 두면 프로젝트가 없을 때
    // 여기서 조용히 빠지고, 패널만 열린 채 터미널이 만들어지지 않는다.
    if (!bottomRoot) return
    try {
      const info = await window.api.terminal.open(bottomRoot)
      setTerminals((prev) => [...prev, { id: info.id, buffer: '' }])
      setBottomTab(info.id)
      setRunPanelOpen(true)
    } catch (err) {
      toast.error(
        t('terminal.open.failed', { detail: err instanceof Error ? err.message : String(err) })
      )
    }
  }

  // The rail terminal button: opens the panel, creates a terminal if this project has none, and otherwise just focuses
  const openTerminal = async (): Promise<void> => {
    // A server project in view (server terminal design 1.3; the explorer's, else the workspace root's): its live server
    // terminal is shown, else one is opened there. Out of reach, nothing opens and the button says why; where the server
    // gives no terminal at all (a read-only pairing, an older server) a local one opens, as it always has
    if (shellServerRoot !== null) {
      const root = shellServerRoot
      const live = serverShells.tabs.find((x) => x.runtimeId === root.runtimeId && x.projectId === root.projectId && x.ended === null)
      const does = terminalButtonDoes(live !== undefined, shellServerOff)
      if (live !== undefined) {
        setBottomTab(live.key)
        setRunPanelOpen(true)
        return
      }
      if (does === 'say') {
        toast.info(t('serverTerminal.off.down'))
        return
      }
      if (does === 'server') {
        await serverShells.open(workspaceShellPlace(root))
        return
      }
    }
    // bottomRoot — 프로젝트가 없으면 홈에서 연다
    if (!bottomRoot) return
    const root = bottomRoot
    if (terminals.length > 0) {
      // Collapsing unmounts BottomPanel and every TerminalBody inside it (the runPanelOpen gate).
      // TerminalBody replays initialBuffer only once, at mount, and ignores later updates, so the latest
      // buffer has to be read *before* the setRunPanelOpen(true) that causes the remount — updating
      // terminals after the mount does not reach an xterm that is already mounted.
      const list = await window.api.terminal.list(root).catch(() => terminals)
      // If the root changes while this is in flight, the result is discarded — the list effect has
      // already set the new root's list, so overwriting with the old result would leave the screen on
      // the new root while the active tab is the previous one's terminal, sending input to that shell.
      // bottomRootRef, not currentProjectRef: with no project those two differ (null vs the home
      // directory), so comparing against the project ref bailed on every call.
      if (bottomRootRef.current !== root) return
      setTerminals(list)
      if (list.length === 0) {
        // If a missed terminal:exit means the re-query really does come back empty, create one instead
        // of merely opening the Run tab — that is what this rail terminal button is for
        setRunPanelOpen(true)
        await newTerminal()
        return
      }
      setBottomTab(list[0].id)
      setRunPanelOpen(true)
      return
    }
    setRunPanelOpen(true)
    await newTerminal()
  }

  /** A DeepSeek or Hermes account's sign-in (as Orca's): a terminal of the bottom panel with that account's variables, `dsh
   *  web` or `hermes model` typed in it (main's agentAccounts.signInTerminal). The person signs in in the browser dsh web
   *  opens, or picks a provider and a model in the tab, and closes the tab. */
  const signInAccount = async (id: string): Promise<void> => {
    const root = bottomRoot
    if (!root) return
    try {
      const r = await window.api.agentAccounts.signInTerminal(id, root)
      if (!r.ok) {
        toast.error(tm(r.message) ?? '')
        return
      }
      setTerminals((prev) => [...prev, { id: r.terminal.id, buffer: '', ...(r.terminal.label !== undefined ? { label: r.terminal.label } : {}), ...(r.terminal.badge !== undefined ? { badge: r.terminal.badge } : {}) }])
      setBottomTab(r.terminal.id)
      setRunPanelOpen(true)
    } catch (err) {
      toast.error(t('terminal.open.failed', { detail: err instanceof Error ? err.message : String(err) }))
    }
  }

  const closeTerminal = (id: string): void => {
    void window.api.terminal.close(id).catch(() => {})
    setTerminals((prev) => prev.filter((x) => x.id !== id))
    setBottomTab((cur) => (cur === id ? 'run' : cur))
  }

  /** A Pod's logs from the cluster view (spec 4.7): their own tab, or the one already showing that Pod and container,
   *  is shown. `previous`: previous logs were asked. */
  const showPodLogs = (ref: ObjectRef, pod: K8sObject, previous: boolean): void => {
    const opened = openPodLogs(logTabs, ref, pod, previous, newLogTabId)
    if (opened === null) return
    setLogTabs(opened.tabs)
    setBottomTab(opened.focus)
  }
  /** A logs tab's ✕: its view unmounts, which stops its kubectl; the shown tab falls back as a closed terminal does. */
  const closeLogs = (id: string): void => {
    logHosts.current.delete(id)
    setLogTabs((prev) => closeLogTab(prev, id))
    setBottomTab((cur) => (cur === id ? 'run' : cur))
  }
  /** A shell into a Pod's container from the cluster view (spec 4.8): its own tab, or the one whose shell still runs
   *  in that container, is shown. */
  const showPodShell = (ref: ObjectRef, container: string): void => {
    const opened = openShellTab(shellTabs, ref, container, newShellTabId)
    setShellTabs(opened.tabs)
    setBottomTab(opened.focus)
  }
  /** A shell tab's ✕: its view unmounts, which ends the shell; the shown tab falls back as a closed logs tab does. */
  const closeShell = (id: string): void => {
    shellHosts.current.delete(id)
    setShellTabs((prev) => closeShellTab(prev, id))
    setBottomTab((cur) => (cur === id ? 'run' : cur))
  }

  // Usage for the active session (context, 5-hour, weekly). One question for both providers — main
  // picks the source (claude: statusLine capture file, codex: rollout tail). Either way it is a value
  // that only changes when a turn completes, so it is re-queried periodically (cheap, no CLI or
  // network involved) and immediately on a session switch.
  // (Separate from the activeSessionId state — only an id whose session existence was confirmed by
  // active is used.)
  const usageSessionId = active?.id
  const activeRemote = activeSessionId ? remoteSessions.find((r) => r.key === activeSessionId) ?? null : null
  const activeRemoteKey = activeRemote?.key ?? null
  // An agent terminal session's tab on screen (S5b Task 9): its notification is held back as a session's is
  const activeAgentId = activeSessionId && isAgentTerminalId(activeSessionId) ? activeSessionId : null
  // An ACP chat session's tab on screen (release step 7): the same, for the notification the 3 s look sends of its card
  const activeAcpId = activeSessionId && isAcpSessionId(activeSessionId) ? activeSessionId : null
  useEffect(() => {
    if (!usageSessionId) {
      setUsage(null)
      return
    }
    let cancelled = false
    const load = (): void => {
      void window.api.usage
        .session(usageSessionId)
        .then((u) => {
          // The same figures keep the held state (performance audit R2): a new object every 3 s re-rendered the app.
          if (!cancelled) setUsage((held) => sameOrNext(held, u))
        })
        .catch(() => {})
    }
    // Nothing asked while the window is hidden; asked again as it shows (pollWhileVisible).
    const stop = pollWhileVisible(load, 3_000)
    const onFocus = (): void => load()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      stop()
      window.removeEventListener('focus', onFocus)
    }
  }, [usageSessionId])

  // An Antigravity or OpenCode tab on screen, terminal or chat (release step 7): the status bar shows it as it shows a
  // Claude tab
  const agentBarTerminal = activeAgentId ? (agentTabs.find((a) => a.sessionId === activeAgentId) ?? null) : null
  const agentBarChat = activeAcpId ? (acpTabs.find((a) => a.id === activeAcpId) ?? null) : null
  const agentBarId = agentBarTerminal !== null ? agentBarTerminal.sessionId : (agentBarChat?.id ?? null)
  const agentBarRoute = agentBarTerminal !== null ? agentBarTerminal.route : (agentBarChat?.route ?? null)
  // Facts read for another tab are not this one's: the frame drawn before the poll below starts again for this tab
  const agentBarFacts = agentFacts?.id === agentBarId ? agentFacts : null
  // An OpenCode tab's facts also give the model it runs on and its tokens (model profiles design 3.6, 3.9)
  const agentBar = agentBarOf({ terminal: agentBarTerminal, chat: agentBarChat, facts: agentBarFacts }, t)
  // The facts of the Antigravity or OpenCode tab on screen, for its chips: asked as the Claude usage above is, every 3 s
  // while the window shows and again as it takes focus, through the folder the tab's calls go through, and only while
  // that tab is the one shown
  useEffect(() => {
    if (agentBarId === null || agentBarRoute === null) {
      setAgentFacts(null)
      return
    }
    let cancelled = false
    const call = localAcpCall(agentBarRoute)
    const load = (): void => {
      void call('sessions-facts', { id: agentBarId })
        .then((r) => {
          if (!cancelled) setAgentFacts((held) => sameOrNext(held, sessionFactsOf(r)))
        })
        .catch(() => {})
    }
    const stop = pollWhileVisible(load, 3_000)
    const onFocus = (): void => load()
    window.addEventListener('focus', onFocus)
    return () => {
      cancelled = true
      stop()
      window.removeEventListener('focus', onFocus)
    }
  }, [agentBarId, agentBarRoute])

  // Main needs the session on screen to suppress a notification for it, and the renderer is the only
  // place that can answer — panes and tabs are its structure (design doc §7). null covers a file tab
  // being focused, no pane having a session, and the panes being empty.
  useEffect(() => {
    window.api.notify.activeSession({ sessionId: activeRemoteKey ?? activeAgentId ?? activeAcpId ?? usageSessionId ?? null })
  }, [usageSessionId, activeRemoteKey, activeAgentId, activeAcpId])

  // Only when neither CLI is present, and no registered agent can be picked either, is there nothing to
  // launch. With one of the two installed the app opens as usual, and the new-session dialog blocks the
  // accounts whose CLI is missing.
  //
  // "Present" means installed, which is why this reads `cliInstalled` and not `cli`. A CLI a toolchain
  // manager refuses to run in the app's own working directory is installed; answering "neither CLI is
  // here" to that locks a person out of the entire app over a file in a folder they never chose, and
  // the install button this screen offers cannot fix it because nothing is missing. Asked of the
  // machine's PATH instead, that person gets the workbench, and the per-folder truth is told where it
  // belongs — in the new-session dialog, about the folder they actually picked.
  //
  // The screen itself — what it offers, how it installs, and why it carries its own language switch
  // — lives in CliMissingScreen.tsx. (That line used to say "why it is English-only", which the
  // screen has not been for some time: it follows the stored language and offers a switch, because
  // the rail that normally holds one is not drawn here.)
  //
  // The agents (agents screen design 4.4): a person whose only agents are Antigravity or OpenCode has
  // something to launch too, so with both CLIs missing the screen covers the app only while New
  // Session has no agent to pick (hasAgentToUse, by the rule its list marks `missing` by, so getting
  // past this screen never leads to a + with nothing to pick). A registration whose command main
  // already knows is there lets the person in at once. Without one, the startup search may still
  // register one or find its program, so until it answers the title bar and one line are drawn
  // instead of either screen: the install screen shown and taken away when the search finds
  // Antigravity, or the workbench shown and taken away when it finds nothing, is the flash this
  // avoids. Which of the three is drawn is entryOf's (lib/appEntry.ts).
  // Before the machine answers about Claude and Codex the workbench is drawn, as it always was, so a
  // person who has either one waits for nothing.
  //
  // A paired remote lets the person in too, and [연결] on the install screen goes to Settings › Remote to pair one (remote
  // verification design F5): someone whose agents are all on another computer has nothing to install here.
  //
  // [다시 찾기] on the install screen, after main's search ran again: the agents read again, and Claude
  // and Codex asked of the machine's PATH again and handed back as onFound hands an install back (a
  // program installed by hand from the shown command is found the same way). Either one found takes
  // the screen away. Unlike onFound it leaves `cli` as it is: that is a `claude --version` run, and
  // [다시 찾기] runs no agent program (ruling R16).
  const searchAgainOnInstallScreen = async (): Promise<boolean> => {
    const [d, installed] = await Promise.all([
      loadAgentPickData(window.api).catch(() => null),
      window.api.system.checkCliInstalled().catch(() => null)
    ])
    const agents = d !== null && hasAgentToUse(d.regs, d.detection)
    if (agents) setAgentEntry((e) => ({ ...e, searchDone: true, pickableAfter: true }))
    const cliFound = installed !== null && (installed.claude || installed.codex)
    if (cliFound) setCliInstalled(installed)
    return agents || cliFound
  }
  const entry = entryOf({ cliInstalled, ...agentEntry })
  if (entry !== 'workbench') {
    return (
      <div className="app">
        {/* 0, not runningCount: neither view renders a ConfirmHost, so a close confirmation would
            never be answered and the close button would stop working entirely. */}
        <Titlebar isMax={isMax} update={update} runningCount={0} onInstall={() => void installUpdate()} />
        {/* The gate above reads `cliInstalled`, so that is what the screen hands back. `cli` is
            refreshed alongside it: Settings reads the version strings off it, and leaving it on the
            pre-install answer would have it still saying "not detected" for a CLI now installed. */}
        {entry === 'searching' ? (
          <div className="cli-missing">
            <p>{t('agentSearch.searching')}</p>
          </div>
        ) : (
          <CliMissingScreen
            onFound={(installed) => {
              setCliInstalled(installed)
              void window.api.system.checkCli().then(setCli)
            }}
            onSearchAgain={searchAgainOnInstallScreen}
            onRemote={() => {
              setAgentEntry((e) => ({ ...e, toRemote: true }))
              setSettingsTab('remote')
              setShowSettings(true)
              setToConnect(true)
            }}
          />
        )}
      </div>
    )
  }

  /** The first chord bound to an action, formatted for a hint; undefined when the person took its keys away. */
  const paletteChord = (id: ActionId): string | undefined => {
    const chord = bindingsRef.current[id]?.[0]
    return chord ? formatChord(chord) : undefined
  }
  // The title bar's search box (components/TitlebarSearch.tsx): the list its key would open, named with that key
  const searchTarget = titlebarSearchTarget(currentProject !== null || workspaceServerRoot !== null)
  // A server project names itself and its Runtime (remote workspace screens design §2.6, artboard 5)
  const searchLabel = workspaceServerRoot !== null ? `${workspaceServerRoot.projectName} · ${workspaceServerRoot.runtimeName}` : t(searchTarget.labelKey)
  const searchChord = bindingsRef.current[searchTarget.action]?.[0]
  /** The box opens the palette as its key does: through the registry, and not while a dialog is open. A modal's backdrop
   *  covers the title bar anyway, but a confirm dialog is asked for rather than drawn here, as the key's guard knows. */
  const openFromTitlebar = (): void => {
    if (modalOpenRef.current || isConfirmOpen()) return
    actionRegistry.run(searchTarget.action)
  }

  return (
    <div className="app">
      {/* 실행 구성은 타이틀바 줄에 놓인다(IntelliJ와 같은 자리). 별도의 띠를 두면 탐색기를 여닫을
          때마다 그 띠가 생겼다 사라지며 아래 페인이 위아래로 튄다. 프로젝트가 정해졌을 때만 그리므로
          Ctrl/Cmd+Shift+E 와는 무관하다 */}
      <Titlebar
        isMax={isMax}
        update={update}
        runningCount={runningCount}
        onInstall={() => void installUpdate()}
        // The block-mode update gate covers the workbench but not the title bar (styles.css .update-gate), and leaves
        // nothing to search: the box is not drawn under it
        searchSlot={
          campaign?.mode === 'block' ? null : (
            <TitlebarSearch
              label={searchLabel}
              chord={searchChord ? formatChord(searchChord) : undefined}
              onOpen={openFromTitlebar}
            />
          )
        }
        needsSlot={
          campaign?.mode === 'block' ? null : (
            <NeedsButton count={waitingCount(needs)} chord={paletteChord('needsYou.open')} open={needsAnchor !== null} onPress={toggleNeeds} />
          )
        }
        runSlot={
          currentProject || serverRunRoot !== null ? (
            // The title bar toggles maximize on a double-click, and that is a React handler, so it
            // reaches anything inside it. `-webkit-app-region: no-drag` on .tb-run does not help —
            // that only stops the window being dragged by this widget, which is a different gesture.
            // Double-clicking a configuration name or ▶ has to leave the window where it is, so the
            // event stops here, the same way .tb-controls stops it for the window buttons.
            <div className="tb-run" onDoubleClick={(e) => e.stopPropagation()}>
              <RunToolbar
                configs={serverRunRoot !== null ? serverRunConfigs : runConfigs}
                selectedId={serverRunRoot !== null ? serverRunSelectedId : runSelectedId}
                onSelect={(id) => (serverRunRoot !== null ? applyServerRunSelection(id) : applyRunSelection(currentProject, id))}
                runs={serverRunRoot !== null ? serverRuns.runs : runs}
                onRun={() => (serverRunRoot !== null ? serverRunStart() : runStart())}
                onRunConfig={(id) => {
                  if (serverRunRoot !== null) {
                    applyServerRunSelection(id)
                    serverRunStart(id)
                    return
                  }
                  applyRunSelection(currentProject, id)
                  runStart(id)
                }}
                onStop={serverRunRoot !== null ? serverRuns.stop : runStop}
                onOpenManager={() => openRunManager()}
                onEditConfig={(id) => openRunManager(id)}
                activeRuns={activeRuns}
                onJump={runJump}
                onStopRun={runStop}
                menuOpen={runMenuOpen}
                onMenuOpenChange={setRunMenuOpen}
                shortcut={runSelectConfigShortcut}
                actionsOff={serverRunActionsOff}
              />
            </div>
          ) : null
        }
      />
      {/* Only a block-mode campaign covers the workbench. notify is announced with a toast */}
      {campaign?.mode === 'block' && (
        <UpdateGate
          update={update}
          onDownload={() => void window.api.update.download()}
          onInstall={() => void installUpdate()}
          onRetry={() => void window.api.update.check()}
        />
      )}
      {update?.state === 'installing' && <InstallingNotice version={update.version ?? ''} />}
      <div className="workbench">
        <nav className="rail">
          <button
            className={sidebarOpen ? 'rail-btn on' : 'rail-btn'}
            aria-label={t('session.rail.toggleSidebar')}
            title={t('session.rail.toggleSidebar')}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <PanelLeft size={16} />
          </button>
          {/* 계정·히스토리 토글. 다른 셋과 달리 "아무 뷰도 안 켠 상태" 라 버튼이 없었고, 그래서 탐색기나
              Jobs 를 한 번 열면 한 번의 누름으로는 돌아올 수 없었다 — 그 뷰를 끄면 사이드바가 함께
              접히므로(core/ui/sidebar.ts), 펴기 버튼을 한 번 더 눌러야 비로소 이 화면이었다.
              자리는 탐색기 위다: 이것이 사이드바의 기본 화면이고, 레일은 위에서부터 기본을 먼저 둔다 */}
          <button
            className={sidebarOpen && sidebarPane === 'sessions' ? 'rail-btn on' : 'rail-btn'}
            aria-label={homeShortcutLabel}
            title={homeShortcutLabel}
            onClick={toggleSessions}
          >
            <House size={16} />
          </button>
          {/* 탐색기 토글. 폴더 아이콘과 컨텍스트 메뉴 항목을 걷어내면서 탐색기로 들어가는 길이 단축키
              하나만 남았는데, 처음 쓰는 사람은 그 키를 알 수 없다. 툴팁에 실제 바인딩을 함께 띄우므로
              한 번 눌러 본 사람은 다음부터 키를 쓴다 — 발견과 학습이 같은 자리에서 끝난다.
              사이드바가 접혀 있으면 함께 편다. 안 그러면 눌러도 아무것도 나타나지 않는다 */}
          <button
            className={explorerOpen ? 'rail-btn on' : 'rail-btn'}
            aria-label={explorerShortcutLabel}
            title={explorerShortcutLabel}
            onClick={toggleExplorer}
          >
            {/* 파일 트리 — 폴더 하나와 그 안의 줄 둘. 앱의 SVG 관례대로 16 viewBox 에 currentColor 하나 */}
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            >
              <path d="M1.8 4.1a1 1 0 0 1 1-1h3.1l1.4 1.6h5.9a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" />
              <g strokeWidth="1.2" strokeLinecap="round">
                <line x1="5" y1="8.2" x2="11" y2="8.2" />
                <line x1="5" y1="10.6" x2="9" y2="10.6" />
              </g>
            </svg>
          </button>
          {/* Jobs 사이드바 토글. 오케스트레이션은 Astera 가 늘 갖고 있는 것이므로 조건 없이 그린다. */}
          <button
            className={jobsOpen ? 'rail-btn on' : 'rail-btn'}
            aria-label={t('jobs.rail.open')}
            title={t('jobs.rail.open')}
            onClick={toggleJobs}
          >
            {/* Jobs — 체크리스트. 앱의 SVG 관례대로 16 viewBox 에 currentColor 하나, 바깥 사각형은
                1.4, 안쪽 체크와 줄은 1.2 */}
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            >
              <rect x="2.6" y="1.8" width="10.8" height="12.4" rx="1.4" />
              <g strokeWidth="1.2" strokeLinecap="round">
                <path d="M4.8 5.2 5.7 6.1 7.3 4.3" />
                <line x1="9" y1="5.4" x2="11.4" y2="5.4" />
                <path d="M4.8 9.6 5.7 10.5 7.3 8.7" />
                <line x1="9" y1="9.8" x2="11.4" y2="9.8" />
              </g>
            </svg>
          </button>
          {/* How It Works 사이드바 토글. */}
          <button
            className={hiwOpen ? 'rail-btn on' : 'rail-btn'}
            aria-label={t('hiw.rail.open')}
            title={t('hiw.rail.open')}
            onClick={toggleHiw}
          >
            {/* 지도 — 흐름을 읽는다는 뜻. 앱의 SVG 관례대로 16 viewBox 에 currentColor 하나, 바깥
                사각형은 1.4, 안쪽 갈래는 1.2 */}
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            >
              <rect x="2" y="2.4" width="12" height="11.2" rx="1.4" />
              <g strokeWidth="1.2" strokeLinecap="round">
                <path d="M8 4.6 v2.2" />
                <path d="M5.2 11.4 v-1.6 h5.6 v1.6" />
                <path d="M8 6.8 v3" />
              </g>
            </svg>
          </button>
          {/* A plugin's sidebar views (Phase 2 remaining): the icon the view names from Astera's own set (plugin rail
              icons), the puzzle otherwise, never the plugin's own art, named by the view and its plugin. The person,
              2026-12-08: only the views chosen for the rail, as many as fit; the rest, and the hidden ones, open from
              More plugins, which carries the dot when a call waits on one of them and shows on while one is open. A
              button is dragged to another place among them, the order Settings › Plugins › Left rail shows too */}
          <div
            className="rail-plugins"
            ref={railPluginsRef}
            onDragOver={(e) => {
              if (railDrag === null) return
              e.preventDefault()
              // The buttons say where themselves; the empty space under the last one is after it
              if (e.target === e.currentTarget && railLayout.rail.length > 0) setRailDropAt(railOrdered.indexOf(railLayout.rail[railLayout.rail.length - 1]) + 1)
            }}
            onDrop={dropOnRail}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setRailDropAt(null)
            }}
          >
            {railLayout.rail.map((v) => {
              const at = railOrdered.indexOf(v)
              return (
                <button
                  key={v.key}
                  className={
                    'rail-btn' +
                    (sidebarOpen && sidebarPane === 'plugin' && pluginSidebar === v.key ? ' on' : '') +
                    (railDrag === v.key ? ' dragging' : '') +
                    (railDropAt === at ? ' drop-before' : '') +
                    (railDropAt === at + 1 ? ' drop-after' : '')
                  }
                  aria-label={t('plugin.sidebar.rail', { title: v.title, plugin: v.pluginName })}
                  title={t('plugin.sidebar.rail', { title: v.title, plugin: v.pluginName })}
                  onClick={() => toggleSidebar(pluginSidebarView(v.key))}
                  draggable
                  onDragStart={(e) => {
                    setRailDrag(v.key)
                    setRailDropAt(null)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', v.key)
                  }}
                  onDragOver={(e) => {
                    if (railDrag === null) return
                    e.preventDefault()
                    const r = e.currentTarget.getBoundingClientRect()
                    setRailDropAt(e.clientY > r.top + r.height / 2 ? at + 1 : at)
                  }}
                  // No onDrop here: a drop on a button bubbles up to the area's, which moves the view once
                  onDragEnd={endRailDrag}
                >
                  <SidebarIcon name={v.icon} size={16} />
                  {waitingPlugins.has(v.pluginId) && <span className="rail-dot" aria-hidden="true" />}
                </button>
              )
            })}
            {railLayout.more.length > 0 && (
              <button
                className={sidebarOpen && sidebarPane === 'plugin' && railLayout.more.some((v) => v.key === pluginSidebar) ? 'rail-btn on' : 'rail-btn'}
                aria-label={t('plugin.rail.more')}
                title={t('plugin.rail.more')}
                aria-haspopup="menu"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setRailMenu({ x: r.right + 4, y: r.top })
                }}
              >
                <Ellipsis size={16} />
                {railLayout.more.some((v) => waitingPlugins.has(v.pluginId)) && <span className="rail-dot" aria-hidden="true" />}
              </button>
            )}
          </div>
          {/* 아래쪽 패널을 여는 입구. 페인을 가리지 않는다 — 프로젝트가 없으면 홈에서 열리므로 어느
              화면에서든 셸을 하나 띄울 수 있다. 예전에는 explorerOpen 이었고 주석도 "파일·에디터 모드
              전용"이라고 적혀 있었는데, 이 패널이 탐색기의 것이 아니게 된 뒤로는 둘 다 거짓이 됐다.
              터미널과 ⚙ 은 .rail-bottom 으로 감싸고 그 wrapper 가 margin-top:auto 를 지므로 둘이 함께
              아래에 붙는다 — 터미널 버튼에 따로 auto 마진을 주면(auto 형제가 둘) 남은 공간이 균등
              분배되어 버튼들이 벌어진다. */}
          <span className="rail-bottom">
            {kubectlFound && bottomRoot && (
              <button
                className={runPanelOpen && bottomTabShown === 'kube' ? 'rail-btn on' : 'rail-btn'}
                aria-label={t('kube.cluster.rail')}
                title={t('kube.cluster.rail')}
                onClick={kubeRail}
              >
                {/* The Kubernetes mark as the explorer's file icon draws it (FileIcon's kubernetes: a heptagon around a
                    seven-spoke wheel), in the app's SVG convention: a 16 viewBox in a single currentColor, the outline
                    at 1.4 and the wheel inside it at 1.2, so the spokes stay apart on a 30px button. */}
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                >
                  <path d="M8 1.4 13.2 3.9 14.5 9.5 10.9 14H5.1L1.5 9.5 2.8 3.9Z" />
                  <g strokeWidth="1.2" strokeLinecap="round">
                    <circle cx="8" cy="8.3" r="2.9" />
                    <path d="M8.0 7.2L8.0 4.1M8.86 7.61L11.28 5.68M9.07 8.54L12.09 9.23M8.48 9.29L9.82 12.08M7.52 9.29L6.18 12.08M6.93 8.54L3.91 9.23M7.14 7.61L4.72 5.68" />
                  </g>
                </svg>
              </button>
            )}
            {gitInstalled && (
              <button
                className={runPanelOpen && bottomTabShown === 'git' ? 'rail-btn on' : 'rail-btn'}
                aria-label={t('git.rail')}
                title={t('git.rail')}
                onClick={gitRail}
              >
                {/* A branch mark in the app's SVG convention: a 16 viewBox in a single currentColor at 1.4, two commits
                    on a line and a branch leaving it for a third. */}
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                  <circle cx="4.5" cy="3.5" r="1.6" />
                  <circle cx="4.5" cy="12.5" r="1.6" />
                  <circle cx="11.5" cy="5.5" r="1.6" />
                  <path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-2.5 3-5.6 4.4" />
                </svg>
              </button>
            )}
            {bottomRoot && (
              <button
                className="rail-btn"
                aria-label={t('terminal.rail.open')}
                title={t('terminal.rail.open')}
                onClick={() => void openTerminal()}
              >
                {/* The same window-plus-prompt shape as IntelliJ's terminal icon. Per the app's SVG
                    convention it is a 16 viewBox in a single currentColor, with only the inner >_
                    dropped to stroke 1.2 — two elements sit inside a 12.8×10.8 window, and at the same
                    1.4 as the outline the ink merges on a 30px button. */}
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                >
                  <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.6" />
                  <g strokeWidth="1.2" strokeLinecap="round">
                    <path d="M4.5 7.2 6.1 8.8 4.5 10.4" />
                    <line x1="7.8" y1="10.5" x2="11.4" y2="10.5" />
                  </g>
                </svg>
              </button>
            )}
            <button
              className="rail-btn rail-settings"
              aria-label={unseen.length > 0 ? `${t('settings.title')} · ${t('settings.plugins.notices')}` : t('settings.title')}
              title={unseen.length > 0 ? `${t('settings.title')} · ${t('settings.plugins.notices')}` : t('settings.title')}
              onClick={() => setShowSettings(true)}
            >
              <Settings size={16} />
              {unseen.length > 0 && <span className="rail-dot" aria-hidden="true" />}
            </button>
          </span>
        </nav>
        {sidebarOpen && (
          <aside className="sidebar" ref={sidebarRef} style={{ width: sidebarWidth }}>
            {sidebarPane === 'explorer' && explorerServerRoot !== null && explorerServerSource !== null ? (
              <ServerExplorer
                root={explorerServerRoot}
                source={explorerServerSource}
                platform={pairedRuntimes.find((r) => r.runtimeId === explorerServerRoot.runtimeId)?.platform}
                picker={explorerPicker}
                pickerRequest={explorerPickerRequest}
                refreshKey={serverRefreshKey}
                onOpenFile={(rel, o) => openServerFile(explorerServerRoot, rel, undefined, o)}
                onClose={() => void closeServerExplorer(explorerServerRoot)}
                onChanges={(c) => {
                  if (sameRoot(explorerServerRoot, workspaceServerRoot)) setWorkspaceServerBranch(c.git?.branch ?? null)
                }}
                onOutside={() => toast.info(t('workspace.server.outsideLink'))}
                openWith={(rel) => remoteOpenInItems(pluginRows, rel, t)}
                caps={serverCaps(pairedRuntimes.find((r) => r.runtimeId === explorerServerRoot.runtimeId))}
                permission={pairedRuntimes.find((r) => r.runtimeId === explorerServerRoot.runtimeId)?.permission}
                onRenamed={(from, to) => handleServerRenamed(explorerServerRoot, from, to)}
                onDeleted={(rel) => void handleServerDeleted(explorerServerRoot, rel)}
                onCreatedFile={(rel) => openServerFile(explorerServerRoot, rel)}
                onDownload={(rel) => void startServerDownload(explorerServerRoot, rel, t('workspace.server.download.failed'))}
              />
            ) : sidebarPane === 'explorer' ? (
              <FileExplorer
                root={explorerRoot}
                project={currentProject}
                onOpenFile={(path) => openProjectFile(path, explorerProjectOf([path], explorerRootRef.current, currentProjectRef.current) ?? undefined)}
                onClose={() => void closeExplorer()}
                stateRef={explorerTreesRef}
                clipboardRef={explorerClipboardRef}
                undoRef={explorerUndoRef}
                onPathRenamed={handlePathRenamed}
                onPathDeleted={handlePathDeleted}
                onRunFile={runExplorerFile}
                openWith={(path) => openWithItems(path, explorerProjectOf([path], explorerRoot, currentProject))}
                onKube={(verb, selection) => {
                  // A selection within the current project acts under it, as before the pin; one outside it under the
                  // explorer's root (a pinned folder's files)
                  const project = explorerProjectOf(selection, explorerRoot, currentProject)
                  if (!project) return
                  // Outside the current project: its file is opened first, so the person sees what was acted on and
                  // the tab carries the folder. Unlike a run it does not wait for that tab: explorerAction takes its
                  // project explicitly and its results are not filtered by the current project.
                  if (!samePath(project, currentProject, window.api.platform)) {
                    const file = selection.find(isKubeCandidate)
                    if (file) openFile(file, undefined, project)
                  }
                  void kubeEditor.explorerAction(verb, selection, project, (p) => openFile(p, undefined, project))
                }}
                resolveKube={(selection, folders) => {
                  // The project the action will take (onKube above), so the menu's heading names its target
                  const project = explorerProjectOf(selection, explorerRoot, currentProject)
                  return project
                    ? kubeEditor.resolveMenu(selection, folders, project)
                    : Promise.resolve({ target: null, chartFolders: [] })
                }}
                kubeFailed={failedKubePaths}
                revealFolder={explorerReveal}
                onRevealDone={(seq) => setExplorerReveal((r) => (r !== null && r.seq === seq ? null : r))}
                picker={explorerPicker}
                pickerRequest={explorerPickerRequest}
              />
            ) : sidebarPane === 'jobs' ? (
              <>
              {/* Only when a Runtime is paired: with none, the Jobs view is exactly what it was (Phase 6). */}
              {pairedRuntimes.length > 0 && (
                <RuntimeSelector
                  readOnlyReason={controlReason(remoteViewPermission, t as never)}
                  paired={pairedRuntimes}
                  runtimeId={jobsRuntime}
                  onRuntime={setJobsRuntime}
                  projects={remoteProjects}
                  project={remoteProject}
                  onProject={setRemoteProject}
                  offline={offlineNote(
                    remoteSnapshot?.runtime,
                    pairedRuntimes.find((r) => r.runtimeId === jobsRuntime)?.name ?? jobsRuntime,
                    // The last answer this app had (review I4); the pairing time only before any answer.
                    remoteSnapshot?.runtime?.lastSeenAt ??
                      pairedRuntimes.find((r) => r.runtimeId === jobsRuntime)?.lastSeenAt ??
                      null,
                    t as never,
                    (iso) => new Date(iso).toLocaleString(),
                    jobsDisconnected
                  )}
                />
              )}
              {isRemoteRuntime(jobsRuntime) ? (
                // A paired Runtime's Jobs, acted on there through its door (Phase 7): every action is an orch-call
                // to that Runtime, disabled with the reason for a read-only pairing. No session to jump to (remote
                // session tabs are Phase 9).
                <JobsView
                  snapshot={remoteSnapshot}
                  hostGate={null}
                  stall={null}
                  hasProject={remoteProject !== null}
                  remote
                  disabledReason={controlReason(remoteViewPermission, t as never) ?? undefined}
                  // The Runtime holds new work back: its line at the top, each Job's count, and the way to its detail
                  hold={remoteHeld.hold}
                  held={remoteHeld.held}
                  awayRuns={remoteHeld.away}
                  holdName={runtimeName(jobsRuntime)}
                  onHoldDetails={() => {
                    setRuntimeFocus(jobsRuntime)
                    setSettingsTab('remote')
                    setShowSettings(true)
                  }}
                  canOpenSession={() => true}
                  onOpenSession={(sessionId) => void openRemoteWorker(jobsRuntime, sessionId)}
                  onOpenRun={(runId) => {
                    setDetail(null)
                    if (remoteProject) setOpenRun({ projectPath: remoteProject, runId, runtimeId: jobsRuntime })
                  }}
                  onNewRun={() => {
                    if (remoteViewDoor) {
                      setRemoteNewRunDraft(null)
                      setRemoteNewRunOpen(true)
                    }
                  }}
                  onPauseRun={(runId) => {
                    if (remoteViewDoor) void pauseRun(remoteViewDoor, runId, remoteActionUi)
                  }}
                  onResumeRun={(runId) => {
                    if (remoteViewDoor) void resumeRun(remoteViewDoor, runId, remoteActionUi)
                  }}
                  onDeleteRun={(runId) => {
                    if (remoteViewDoor) void deleteRun(remoteViewDoor, remoteSnapshot, runId, remoteActionUi)
                  }}
                  onRestartCoordinator={(runId) => {
                    if (remoteViewDoor) void restartRunCoordinator(remoteViewDoor, runId, remoteActionUi)
                  }}
                />
              ) : (
              <>
              {jobsProject !== null && jobsProject !== currentProject && (
                <div className="jobs-pin">
                  <span title={jobsProject}>{t('jobs.pin.of', { name: jobsProject.split(/[\\/]/).filter(Boolean).at(-1) ?? jobsProject })}</span>
                  {currentProject && <button onClick={() => setJobsPin(null)}>{t('jobs.pin.back')}</button>}
                </div>
              )}
              <JobsView
                snapshot={orchSnapshot}
                hostGate={orchHostGate}
                // 아무것도 움직이지 않을 때 그 까닭(한도 L3): 멈춰 둔 Host, 응답하지 않는 Host.
                stall={jobsStall({ hostStatus, driver: hostDriver, parkedSinceMs, nowMs: Date.now() })}
                // This computer used as a remote and short of disk or memory (short resources design §5.9): the same
                // line and counts, as "this computer" and with no way to a detail.
                hold={hostDriver?.hold ?? null}
                held={hostDriver?.held}
                awayRuns={hostDriver?.away}
                onOpenRemote={(runtimeId, sessionId) => void openRemoteWorker(runtimeId, sessionId)}
                // 빈 상태의 "+ 새 작업" 버튼을 가리는 신호 — snapshot 만으로는 프로젝트가 없는
                // 경우와 프로젝트가 있는데 Run 이 없는 경우를 구별할 수 없다(JobsView 의
                // hasProject 주석). onNewRun 의 가드(아래)와 함께 newRunOpen 이 프로젝트 없이
                // true 가 되는 두 갈래를 모두 막는다.
                hasProject={!!jobsProject}
                // JobTask.sessionId only says main still has the session record, and main never drops
                // one — SessionManager.kill flips the status and list() keeps exited sessions on
                // purpose. closeSession, on the other hand, takes the tab out of this tree. So after a
                // user closes a finished worker's tab the row would keep full opacity and its click
                // would reach activateTab, find no group, and return null: a silent no-op that only
                // heals on a window reload. The tree is the renderer's, so this is the one condition
                // the fold in main cannot make, and it is exactly what selectWorkbenchTab needs.
                canOpenSession={(sessionId) => !!layout && !!groupOfTab(layout, sessionTab(sessionId))}
                onOpenSession={(sessionId) => selectWorkbenchTab(sessionTab(sessionId))}
                onOpenRun={openLocalRun}
                // currentProject 가 없으면 세우지 않는다 — hasProject 가 버튼 자체를 지우므로
                // 정상 클릭으로는 이 가드에 닿지 않지만, 그 버튼을 세운 것이 바로 이 값을
                // 가드 없이 세우는 사고였다(newRunOpen 선언부의 주석) — 그 원인을 한 군데(버튼)
                // 가 아니라 값이 세워지는 자리에서도 막아, 나중에 이 콜백을 다른 데서 새로
                // 부르더라도 같은 사고가 되풀이되지 않게 한다.
                onNewRun={() => {
                  if (jobsProject) setNewRunOpen(jobsProject)
                }}
                onNewFromSource={() => {
                  if (jobsProject) {
                    setSourceJobStart(undefined)
                    setSourceJobOpen(jobsProject)
                  }
                }}
                // Run 을 물러나게 한다. **확인을 여기서 받는다** — 되돌릴 수 없고, 지워지는 것을
                // 세어 보여 줄 수 있는 곳이 스냅숏을 든 이 자리다. 워크트리는 건드리지 않으므로
                // (사용자의 git 저장소다) 몇 개가 남는지도 함께 말한다: 조용히 고아로 두지 않는다.
                // 거절(도는 워커가 있다)은 토스트로 — 폼이 없는 단발 액션의 실패 관례다.
                onPauseRun={pauseScheduleRun}
                onResumeRun={resumeScheduleRun}
                onRestartCoordinator={restartCoordinator}
                onDeleteRun={(runId) => {
                  if (jobsProject) void deleteRun(localDoor(window.api, jobsProject), orchSnapshot, runId, actionUi)
                }}
              />
              </>
              )}
              </>
            ) : sidebarPane === 'understanding' ? (
              <UnderstandingView
                // Passed only when it belongs to the current project. Between switching projects and
                // the IPC round trip finishing, the cache still holds the previous project's data, and
                // passing it through as-is would stand the previous project's record list under the
                // new project's name — clicking a row would then open a tab that draws nothing. Until
                // then this is the same empty state as before any work was recorded (the same gap a
                // run configuration shows while waiting on run.list).
                understanding={understanding?.root === currentProject ? understanding.data : null}
                // Which row stays lit is decided by the tab tree — whichever record the active pane's
                // active tab holds, if any
                selectedRecordId={activeRecordId}
                onOpenRecord={openRecordTab}
                // [Write it up again] — does not wait. The row's status becomes "Writing up" and,
                // once it finishes, 'understanding:changed' makes this screen read itself again
                onRegenerate={(id) => currentProject && regenerateRecord(currentProject, id)}
                // Same "only when it belongs to the current project" guard as `understanding` above,
                // for the same reason.
                openTasks={openTasks?.root === currentProject ? openTasks.data : []}
                onCompleteTask={(id) => currentProject && completeOpenTask(currentProject, id)}
                onCancelTask={(id) => currentProject && cancelOpenTask(currentProject, id)}
              />
            ) : sidebarPane === 'plugin' && shownPluginView ? (
              // The same guest a panel tab draws: main decides what it may show (ADR-008)
              <div className="sidebar-plugin">
                <SidebarPluginHead
                  title={shownPluginView.title}
                  pluginName={shownPluginView.pluginName}
                  onOpenTab={() => openPluginPanel({ ...shownPluginView, panelTitle: panelInfo(pluginRows ?? [], shownPluginView.pluginId, shownPluginView.panelId)?.title ?? shownPluginView.title })}
                />
                <PluginPanelTab
                  key={`${shownPluginView.key}|${sidebarPanelProject}`}
                  pluginId={shownPluginView.pluginId}
                  panelId={shownPluginView.panelId}
                  projectRoot={sidebarPanelProject}
                  remoteBand={panelRemoteBand(pluginRows, shownPluginView.pluginId, sidebarPanelProject, pluginRemoteView)}
                  place={IN_SIDEBAR}
                  title={shownPluginView.title}
                  nonce={0}
                  onFocus={() => {}}
                />
              </div>
            ) : (
              // Accounts and worktrees above an edge the person can drag, history below it: a long list above no longer
              // squeezes history to nothing (SidebarSplit)
              <SidebarSplit
                top={
                  <>
                    <AccountPanel accounts={accounts} agents={agentAccounts} />
                    <WorktreePanel
                      onStartSession={(p) => {
                        setNewSessionCwd(p)
                        setShowNew(true)
                      }}
                    />
                  </>
                }
              >
                <HistoryBrowser
                  accounts={accounts}
                  ghostAccounts={ghostAccounts}
                  agentRegistrations={agentRegs}
                  defaultSessionKind={defaultSessionKind}
                  tabProfileOf={(id) => profileOfConversation(sessionsRef.current, id)}
                  onResume={resumeFromHistory}
                  // 이어서 열기 of an Antigravity or OpenCode conversation: its tab opens where a New Session's does, in the active group
                  onOpenAgentTerminal={(tab) => openAgentTerminal(tab, null)}
                  // Its 대화 (round 3, R10), offered as New Session's agent chat is
                  agentSessions={acpHostOn}
                  onOpenAgentSession={(tab) => openAcpSession(tab, null)}
                />
              </SidebarSplit>
            )}
          </aside>
        )}
        {sidebarOpen && (
          <div
            className="resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('common.resizeSidebar')}
            onPointerDown={(e) => {
              e.preventDefault()
              const startId = e.pointerId
              const startX = e.clientX
              const startW = sidebarRef.current?.getBoundingClientRect().width ?? sidebarWidth
              let latestX = startX
              let rafId = 0
              const clamp = (x: number): number => Math.min(520, Math.max(160, startW + x - startX))
              const apply = (): void => {
                rafId = 0
                if (sidebarRef.current) sidebarRef.current.style.width = `${clamp(latestX)}px`
              }
              // MarkdownSplit 의 md-resizer 와 같은 이유로 pointerId 를 확인한다 — window 리스너는
              // 이 드래그를 시작한 포인터가 아닌 다른 포인터(예: 화면 다른 곳의 두 번째 터치 접점)의
              // pointermove/pointerup/pointercancel 도 그냥 받는다. 그 이벤트를 걸러내지 않으면 무관한
              // 포인터가 드래그를 조기에 끝내거나(onUp) 폭을 엉뚱한 좌표로 끌고 간다(onMove).
              // 버튼이 눌려 있지 않은 이동은 놓기를 놓친 것이다 — 그 자리에서 드래그를 끝낸다. 앱 탭이나
              // 에이전트 탭을 보는 중에는 놓기가 window 에 오지 않을 때가 있고, 그러면 손을 뗀 뒤에도
              // 폭이 커서를 따라간다(2026-11-10 사용자 보고, 왜 오지 않는지는 아직 모른다).
              const onMove = (ev: PointerEvent): void => {
                if (ev.pointerId !== startId) return
                if ((ev.buttons & 1) === 0) return onUp(ev)
                latestX = ev.clientX
                if (!rafId) rafId = requestAnimationFrame(apply)
              }
              const onUp = (ev: PointerEvent): void => {
                if (ev.pointerId !== startId) return
                if (rafId) cancelAnimationFrame(rafId)
                window.removeEventListener('pointermove', onMove)
                window.removeEventListener('pointerup', onUp)
                window.removeEventListener('pointercancel', onUp)
                document.body.classList.remove('resizing')
                const w = clamp(latestX)
                setSidebarWidth(w) // React state is synchronised here, once only
                localStorage.setItem('cm.sidebarWidth', String(w))
              }
              document.body.classList.add('resizing')
              window.addEventListener('pointermove', onMove)
              window.addEventListener('pointerup', onUp)
              window.addEventListener('pointercancel', onUp)
            }}
          />
        )}
        <main className="content">
          {workspaceServerDown && workspaceServerRoot !== null && (
            <ServerLinkBanner
              name={workspaceServerRoot.runtimeName}
              // Disconnected on this computer (remote status design §7.8): the band says that, and its button reconnects
              disconnected={workspaceServerLink.disconnected}
              onReconnect={() => void (workspaceServerLink.disconnected ? reconnectServer(workspaceServerRoot.runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never))) : pingServer(workspaceServerRoot.runtimeId))}
              // R3 gap 2: the server's Astera is off; turned on only by a pairing with full control over SSH
              refused={workspaceServerLink.refused}
              hostOff={workspaceServerLink.hostOff}
              canTurnOn={canTurnOnServer(pairedRuntimes.find((r) => r.runtimeId === workspaceServerRoot.runtimeId))}
              turningOn={turningOnServer === workspaceServerRoot.runtimeId}
              onTurnOn={() => void turnOnServer(workspaceServerRoot.runtimeId)}
            />
          )}
          {/* The container everything shares. Always mounted — .session-view must live inside it so
              opening or closing the explorer does not remount it (same rule as PaneGrid's slots).
              Named .surfaces, not .workbench: the app shell above already uses that class, and giving
              this one the same name silently overrode the shell's flex direction. */}
          <div className="surfaces">
            {/* 페인 격자. 이제 파일 탭과 세션 탭을 함께 담으므로 탐색기를 켜도 물러나지 않는다 —
                에디터는 이 안의 페인 슬롯에 있다 */}
            <div className="session-view">
              <PaneGrid
                remoteSessions={remoteSessions}
                remoteStatus={remoteStatus}
                remoteReadOnly={remoteReadOnly}
                runtimeName={runtimeName}
                acpSessions={acpTabs}
                acpStatus={acpStatus}
                asking={asking}
                onOpenAcp={openAcpRow}
                onOpenRemoteUrl={openRemoteSessionUrl}
                remoteSessionLinks={remoteSessionLinks}
                onAcpRow={takeAcpRow}
                onSignInAccount={(id) => void signInAccount(id)}
                agentTerminals={agentTabs}
                agentRegistrations={agentRegs}
                agentBodies={agentBodies}
                onAgentRow={takeAgentRow}
                agentEndErrors={agentEndErrors}
                onAgentEnd={(a) => void endAgentTab(a)}
                renamingTabId={renamingTabId}
                onRenameStart={setRenamingTabId}
                onRenameEnd={endTabRename}
                layout={layout}
                activePaneId={activePaneId}
                sessions={sessions}
                accounts={accounts}
                fileTabs={fileTabs}
                dirtyFileIds={dirtyIds}
                kubeKinds={kubeKinds}
                kubeHost={kubeHost}
                gitAgentsIn={(root) => agentsInFolder(root, sessions, accounts, busy)}
                onGitAsk={askGitPanel}
                recordTabs={recordTabs}
                recordStatuses={recordStatuses}
                browserTabs={browserTabs}
                pluginTabs={pluginTabsShown}
                pluginNonces={pluginNonces}
                browserLoading={browserLoading}
                agentBusy={agentBusy}
                renderEditor={renderEditor}
                serverFileTabs={serverFileTabs.map((f) => ({
                  id: f.id,
                  title: f.title,
                  serverPath: f.serverPath,
                  runtimeName: f.runtimeName,
                  dirty: serverBuffers[f.id] !== undefined && isServerDirty(serverBuffers[f.id])
                }))}
                renderServerFile={renderServerFile}
                serverDiffTabs={serverDiffTabs.map((d) => ({ id: d.id, title: d.title, path: d.path, runtimeName: d.root.runtimeName }))}
                renderServerDiff={(_paneId, tabId, visible) => {
                  const d = serverDiffTabs.find((x) => x.id === tabId)
                  const target = parseRemoteDiffTab(tabId.slice('rdiff:'.length))
                  return d && target ? <ServerDiffTab target={target} source={serverSource(d.root)} visible={visible} gone={runtimeGone(d.root.runtimeId)} /> : null
                }}
                renderRecord={renderRecord}
                renderBrowser={renderBrowser}
                held={heldTabs}
                onRelease={releaseTab}
                appTabInfo={appTabInfo}
                renderApp={renderApp}
                rollStates={rollStates}
                schedStates={schedStates}
                busy={busy}
                draggingTabId={dragTabId}
                newDisabled={!canStart()}
                onFocusPane={setActivePaneId}
                onSetRatio={(splitId, ratio) =>
                  setLayout((cur) => (cur ? setRatio(cur, splitId, ratio) : cur))
                }
                onDropTabIntoPane={dropOnPane}
                onRestart={restart}
                onSelectTab={selectWorkbenchTab}
                onCloseTab={closeWorkbenchTab}
                onNewInGroup={newInGroup}
                onTabContextMenu={(tabId, x, y) => setTabMenu({ tabId, x, y })}
                onDragTabChange={setDragTabId}
                onDropTabInBar={dropTabInGroup}
                onOpenUrl={openUrl}
                onOpenPath={openLinkedPath}
                onOpenFolder={openLinkedFolder}
                mediaNonces={mediaNonces}
                remoteMedia={{ runtimeName, canProbe: (id) => pairedRuntimes.find((r) => r.runtimeId === id)?.capabilities?.includes(SERVER_MEDIA_CAPABILITY) === true }}
              />
              {/* When the layout is empty (not one group in the tree) there is no group tab bar, so there
                  is no '+' anywhere on screen — this placeholder becomes the sole entry point in its
                  place. Same guard as a group's '+' (newInGroup): with no CLI, pressing it does not open
                  the dialog */}
              {!layout && (
                <div className="session-empty">
                  {firstSessionMade === false && (
                    <FirstSessionGuide
                      agents={guideAgents ?? []}
                      onOpenAgentList={() => {
                        setSettingsTab('agentList')
                        setShowSettings(true)
                      }}
                      onOpenAccounts={() => {
                        setSettingsTab('accounts')
                        setShowSettings(true)
                      }}
                    />
                  )}
                  <button
                    className="placeholder primary"
                    disabled={!canStart()}
                    onClick={() => {
                      if (canStart()) setShowNew(true)
                    }}
                  >
                    {t('session.placeholder.start')}
                  </button>
                </div>
              )}
            </div>
            {/* 아래쪽 패널의 자리. 예전에는 탐색기 페인 안에 있었고 이름도 그랬지만, 이 패널은 탐색기의
                것이 아니다 — Jobs 를 보면서도 빌드를 돌려야 하고, 프로젝트가 아예 없을 때도 셸은 필요하다.
                그래서 페인을 가리지 않고, 경로는 bottomRoot(프로젝트가 없으면 홈)를 쓴다.
                (.run-host 가 flex:none 인 이유는 styles.css 에 있다) */}
            {bottomRoot && (
              <div
                className="run-host"
                ref={runHostRef}
                style={
                  {
                    // Run 콘솔이 이 화면 안에 있으므로 --run-panel-h 는 계속 여기에 둔다(run-resizer가
                    // runHostRef로 이 값을 직접 갱신한다).
                    ['--run-panel-h']: `${runPanelHeight}px`
                  } as React.CSSProperties
                }
              >
                {runPanelOpen && (
                  <div
                    className="run-resizer"
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label={t('run.resizeConsole')}
                    onPointerDown={(e) => {
                      e.preventDefault()
                      const startY = e.clientY
                      // From the height on screen, inside the window's bound (styles.css .run-panel caps the stored one),
                      // so a drag after the window got smaller moves the edge at once (final review I4)
                      const startH = drawnPanelHeight()
                      let latestY = startY
                      let rafId = 0
                      const clamp = (y: number): number => Math.min(800, window.innerHeight - 200, Math.max(120, startH + (startY - y)))
                      const apply = (): void => {
                        rafId = 0
                        runHostRef.current?.style.setProperty('--run-panel-h', `${clamp(latestY)}px`)
                      }
                      const onMove = (ev: PointerEvent): void => {
                        // 놓기를 놓친 이동은 드래그를 끝낸다(사이드바 리사이저와 같은 이유)
                        if ((ev.buttons & 1) === 0) return onUp()
                        latestY = ev.clientY
                        if (!rafId) rafId = requestAnimationFrame(apply)
                      }
                      const onUp = (): void => {
                        if (rafId) cancelAnimationFrame(rafId)
                        window.removeEventListener('pointermove', onMove)
                        window.removeEventListener('pointerup', onUp)
                        window.removeEventListener('pointercancel', onUp)
                        document.body.classList.remove('resizing-row')
                        const h = clamp(latestY)
                        setRunPanelHeight(h) // React state is synchronised here, once only
                        localStorage.setItem('cm.runPanelHeight', String(h))
                      }
                      document.body.classList.add('resizing-row')
                      window.addEventListener('pointermove', onMove)
                      window.addEventListener('pointerup', onUp)
                      window.addEventListener('pointercancel', onUp)
                    }}
                  />
                )}
                {runPanelOpen && (
                  <BottomPanel
                    runAvailable={runAvailable}
                    runs={serverRunRoot !== null ? serverRuns.runs : runs}
                    configIds={(serverRunRoot !== null ? serverRunConfigs : runConfigs).map((c) => c.id)}
                    selectedRunId={serverRunRoot !== null ? serverRunShownId : selectedRunId}
                    onSelectRun={serverRunRoot !== null ? serverRuns.select : setSelectedRunId}
                    onStopRun={serverRunRoot !== null ? serverRuns.stop : runStop}
                    onRerun={(configId) => (serverRunRoot !== null ? serverRunStart(configId) : runStart(configId))}
                    onDismissRun={serverRunRoot !== null ? serverRuns.dismiss : runDismiss}
                    serverRun={
                      serverRunRoot === null
                        ? undefined
                        : {
                            source: serverRunSourceOf,
                            byOther: (id) => serverRuns.rows.some((r) => r.runId === id && r.byOther),
                            offline: serverRuns.offline,
                            lost: !serverRunLink.down ? null : serverRunLink.disconnected ? { kind: 'disconnected', name: serverRunRoot.runtimeName } : { kind: 'down', hostOff: serverRunLink.hostOff, run: true },
                            onReconnect: () => void (serverRunLink.disconnected ? reconnectServer(serverRunRoot.runtimeId, (why) => toast.error(failureLine({ ok: false, ...why }, t as never))) : pingServer(serverRunRoot.runtimeId)),
                            readOnly: serverRunReadOnly,
                            onOpenFile: (rel, at) => openServerFile(serverRunRoot, rel, at.line !== undefined ? { line: at.line, ...(at.col !== undefined ? { col: at.col } : {}) } : undefined),
                            onOpenUrl: openServerRunUrl,
                            // A finished run's videos and images (remote render and outputs design §7.4): open is the
                            // remote file's open, which plays them in a tab; download is the explorer's
                            outputs: (id) => outputsOfRun(serverRuns.rows.find((r) => r.runId === id)),
                            onOpenOutput: (rel) => openServerFile(serverRunRoot, rel),
                            onDownloadOutput: (rel) => void startServerDownload(serverRunRoot, rel, t('workspace.server.download.failed'))
                          }
                    }
                    onOpenFile={openLinkedPath}
                    onOpenFolder={openLinkedFolder}
                    onOpenUrl={openUrl}
                    onOpenPreview={(url) => openBrowserTab(previewTargetOf(url))}
                    problemsEnabled={problemsOn}
                    problemsRoot={shellServerRoot ? shellServerRoot.path : currentProject}
                    problems={shellServerRoot ? serverProblems : problems}
                    problemsServer={
                      shellServerRoot
                        ? // A notice stands in place of the rows: shown only while there is none (a test row is one)
                          { name: shellServerRoot.runtimeName, project: shellServerRoot.projectName, notice: (serverProblems?.length ?? 0) > 0 ? null : serverProblemsNotice, tests: problemsTestsRoot !== null }
                        : undefined
                    }
                    problemsLanguageServers={workspaceFeatures?.languageServers === true}
                    onOpenProblem={(file, line, column) =>
                      shellServerRoot
                        ? openServerFile(shellServerRoot, relativeTo(shellServerRoot.path, file), line !== undefined ? { line, ...(column !== undefined ? { col: column } : {}) } : undefined)
                        : openFile(file, line !== undefined ? { line, ...(column !== undefined ? { col: column } : {}) } : undefined)
                    }
                    problemActions={contextOn ? (shellServerRoot ? (shellServerFull ? { fix: fixServerProblems } : undefined) : { send: sendProblems, fix: fixProblems, dismiss: dismissProblems, undismiss: undismissProblems }) : undefined}
                    onRefreshProblems={() => {
                      if (!shellServerRoot) {
                        setProblemsAsk((n) => n + 1)
                        return
                      }
                      serverLspLoops.current.get(shellServerRoot.runtimeId)?.refresh()
                      ;(problemsTestsShared ? serverTests : problemsTestsApart).refresh()
                    }}
                    testsEnabled={testsOn && (serverRunRoot === null || serverTestsRoot !== null)}
                    testResults={serverRunRoot !== null ? serverTests.results : testResults}
                    onOpenTest={(file, line) => (serverRunRoot !== null ? openServerTest(file, line) : openFile(file, line !== undefined ? { line } : undefined))}
                    onRerunTests={serverRunRoot !== null ? (id, failuresOnly) => void serverRuns.rerunTests(id, failuresOnly) : rerunTests}
                    testsRerunOff={serverRunRoot !== null ? serverRunActionsOff : null}
                    onSendRunLog={(runId) => {
                      // A run's log to an agent (spec W4): what its console holds, through the same preview as a selection
                      const run = runs.find((r) => r.runId === runId)
                      const read = readRunConsole(runId)
                      if (!run || !read) {
                        toast.info(t('context.run.empty'))
                        return
                      }
                      const made = logContext({ run, selection: read.selection, tail: read.tail })
                      if (!made.ok) {
                        toast.info(t('context.run.empty'))
                        return
                      }
                      // A tail keeps its end when it has to be cut: the failure is on the last lines
                      openContextPreview(made.ref, contextText(made.ref, made.excerpt, '', { keepEnd: made.fromTail }), { keepEnd: made.fromTail })
                    }}
                    contextEnabled={contextOn}
                    terminals={terminals}
                    terminalCwd={bottomRoot}
                    activeTab={bottomTabShown}
                    onSelectTab={(tab) => {
                      if (tab === 'kube') setKubeHeld(false)
                      setBottomTab(tab)
                    }}
                    onNewTerminal={() => void newTerminal()}
                    onCloseTerminal={closeTerminal}
                    onCollapse={() => setRunPanelOpen(false)}
                    kubeLog={kubeOps.log}
                    onKubeRerun={kubeRerun}
                    onKubeCancel={(id) => (kubeOps.log.find((x) => x.id === id)?.live ? liveWrites.cancelRun(id) : kubeOps.cancel(id))}
                    onKubeClear={kubeOps.clear}
                    kubeAvailable={kubeAvailable}
                    kubeSegment={kubeSegment}
                    onKubeSegment={setKubeSegment}
                    gitAvailable={gitInstalled}
                    gitHost={gitHostEl()}
                    kubeForwardCount={forwards.forwards.length}
                    kubeForward={(switcher) => (
                      <KubeForwardPanel
                        switcher={switcher}
                        forwards={forwards.forwards}
                        onOpen={(f, ev) => openUrl(forwardUrl(f.spec), ev)}
                        onStop={forwards.stop}
                        onStopAll={forwards.stopAll}
                        onReconnect={forwards.reconnect}
                        onRemove={forwards.remove}
                      />
                    )}
                    kubeCluster={(switcher) =>
                      kubectlFound ? (
                        kubeHeld ? (
                          <div className="kube-cluster">
                            <div className="kube-segment-bar">{switcher}</div>
                            <HeldTab name={t('kube.log.tab')} onLoad={() => setKubeHeld(false)} />
                          </div>
                        ) : (
                          <ClusterView
                            model={cluster}
                            detail={<ClusterDetail model={cluster} onOpenInEditor={openKubeObject} onOpenLogs={showPodLogs} onOpenShell={showPodShell} onWrite={writeKubeObject} onForward={startForwardDialog} />}
                            onOpenInEditor={openKubeObject}
                            onOpenLogs={showPodLogs}
                            onOpenShell={showPodShell}
                            onWrite={writeKubeObject}
                            onForward={startForwardDialog}
                            toolbarStart={switcher}
                          />
                        )
                      ) : (
                        // The tab is there for its log while kubectl is missing (spec 4.12): the manifests strip's
                        // notice, with its link to the setting, after the switch in the log row's frame, so the switch
                        // sits where it does in the log.
                        <div className="kube-cluster">
                          <div className="kube-segment-bar">
                            {switcher}
                            <KubectlMissingNotice
                              onOpenSettings={() => {
                                setSettingsTab('kubernetes')
                                setShowSettings(true)
                              }}
                            />
                          </div>
                        </div>
                      )
                    }
                    logTabs={logTabs}
                    onCloseLogTab={closeLogs}
                    logHost={logHostOf}
                    shellTabs={shellTabs}
                    onCloseShellTab={closeShell}
                    shellHost={shellHostOf}
                    onShellAction={(id, what) => setShellTabs((prev) => bumpShellTab(prev, id, what))}
                    serverShellTabs={serverShells.tabs}
                    serverShellHost={serverShells.hostOf}
                    onCloseServerShellTab={serverShells.close}
                    newTerminalMenu={
                      shellServerRoot === null
                        ? null
                        : {
                            serverLabel: t('serverTerminal.menu.server', { server: shellServerRoot.runtimeName }),
                            serverSub: t('serverTerminal.menu.serverSub', { project: shellServerRoot.projectName }),
                            off: workspaceShellOff,
                            onServer: () => void serverShells.open(workspaceShellPlace(shellServerRoot)),
                            onLocal: () => void newTerminal()
                          }
                    }
                  />
                )}
                {/* The logs views live here, outside the panel's mount: collapsing the panel unmounts it, and a view's
                    kubectl, lines and settings last as long as its tab (spec 4.8). Each renders into its tab's own
                    element, which the tab's body holds while the panel is open. After the panel in the tree, so the
                    body holds the element before the view's layout effects run. The view reads the Pod itself, so
                    the tab carries only where it lives. */}
                {logTabs.map((tab) =>
                  createPortal(
                    <KubeLogView
                      pod={null}
                      target={tab.ref}
                      initial={{ container: tab.container, previous: tab.previous, request: tab.request }}
                      visible={runPanelOpen && bottomTabShown === tab.id}
                      onContainer={(name) => setLogTabs((prev) => setLogTabContainer(prev, tab.id, name))}
                    />,
                    logHostOf(tab.id),
                    tab.id
                  )
                )}
                {/* The Git panel lives here for the same reason: from the first time its tab shows, it lasts as long as
                    the app. */}
                {gitInstalled && gitMounted &&
                  createPortal(
                    <GitPanel
                      projectRoot={currentProject}
                      projectRepo={projectRepo}
                      visible={gitTabShown}
                      onOpenDiff={openGitDiff}
                      onOpenBlame={openGitBlame}
                      panelAsk={gitAsk}
                      onAskDone={(n) => setGitAsk((cur) => (cur?.n === n ? null : cur))}
                      onRoot={setGitPanelRoot}
                      agents={gitPanelRoot === null ? [] : agentsInFolder(gitPanelRoot, sessions, accounts, busy)}
                      onOpenSession={(id) => selectWorkbenchTab(sessionTab(id))}
                      onOpenFile={openFile}
                    />,
                    gitHostEl(),
                    'git-panel'
                  )}
                {/* A server project in view (the explorer's, else the workspace root's): its own Git view in the same place, the local panel kept mounted
                    and hidden (the host's is-server class) so its selection and pages survive (remote workspace screens
                    design §2.7) */}
                {gitInstalled && gitMounted && serverGitRoot !== null && serverGitSource !== null &&
                  createPortal(
                    <ServerGitPanel
                      root={serverGitRoot}
                      source={serverGitSource}
                      refreshKey={serverRefreshKey}
                      mode={serverGitMode}
                      onOpenDiff={(f) => openServerDiff(serverGitRoot, f)}
                      onOpenGitDiff={(path, side) => openServerGitDiff(serverGitRoot, path, side)}
                      onOpenTerminal={serverGitTerminal}
                    />,
                    gitHostEl(),
                    'server-git-panel'
                  )}
                {/* The shell views live here for the same reason; each shell lasts as long as its tab. */}
                {shellTabs.map((tab) =>
                  createPortal(
                    <KubeShellView
                      spec={{ ref: tab.ref, container: tab.container }}
                      visible={runPanelOpen && bottomTabShown === tab.id}
                      clear={tab.clear}
                      find={tab.find}
                      onEnded={() => setShellTabs((prev) => endShellTab(prev, tab.id))}
                      onOpenUrl={openUrl}
                    />,
                    shellHostOf(tab.id),
                    tab.id
                  )
                )}
                {/* The server terminals live here for the same reason: each shell's stream lasts as long as its tab, and
                    the shell itself runs on its server until the tab is closed. */}
                {serverShells.tabs.map((tab) =>
                  createPortal(
                    <RemoteTerminalView
                      session={serverShellSession(tab)}
                      readOnly={false}
                      active={runPanelOpen && bottomTabShown === tab.key}
                      onOpenUrl={(url, ev) => openRemoteUrl({ runtimeId: tab.runtimeId, runtimeName: tab.serverName, root: knownRemoteRoot(tab.runtimeId, tab.projectId) }, url, ev)}
                      shell={{
                        serverName: tab.serverName,
                        ended: tab.ended,
                        onEnded: (end) => serverShells.end(tab.key, end),
                        onReopen: () => void serverShells.open({ runtimeId: tab.runtimeId, serverName: tab.serverName, projectId: tab.projectId }, tab.key)
                      }}
                      // A path printed here is read from the project's root (remote render and outputs design §7.8)
                      resolvePath={remoteLinkResolver({ runtimeId: tab.runtimeId, capabilities: pairedRuntimes.find((r) => r.runtimeId === tab.runtimeId)?.capabilities, projectId: tab.projectId, cwd: null }) ?? undefined}
                      onOpenFile={(rel, at) => {
                        const root = knownRemoteRoot(tab.runtimeId, tab.projectId)
                        if (root) openServerFile(root, rel, at.line !== undefined ? { line: at.line, ...(at.col !== undefined ? { col: at.col } : {}) } : undefined)
                      }}
                    />,
                    serverShells.hostOf(tab.key),
                    tab.key
                  )
                )}
              </div>
            )}
          </div>
        </main>
      </div>
      <div className="statusbar">
        {workspaceServerRoot !== null ? (
          // A server project as the workspace root: the server line in the Git item's place (remote workspace screens §2.8)
          (() => {
            const runtimeId = workspaceServerRoot.runtimeId
            const info = pairedRuntimes.find((r) => r.runtimeId === runtimeId)
            const parts = serverStatusParts({
              runtimeName: workspaceServerRoot.runtimeName,
              ssh: info?.ssh !== undefined,
              link: workspaceServerLink,
              permission: info?.permission ?? 'read-only',
              branch: workspaceServerBranch,
              now: new Date(),
              warning: barWarning
            })
            const remoteNowOpen = remoteNow !== null && remoteNow.runtimeId === runtimeId
            return (
              <>
                {/* The Runtime's name opens the small window over it (remote status design §7.6), and closes it */}
                <button
                  type="button"
                  ref={remoteNowButton}
                  className="status-item server-status status-remote-now"
                  title={workspaceServerRoot.path}
                  aria-haspopup="dialog"
                  aria-expanded={remoteNowOpen}
                  onClick={(e) => {
                    const anchor = e.currentTarget.getBoundingClientRect()
                    setRemoteNow((cur) => (cur !== null && cur.runtimeId === runtimeId ? null : { runtimeId, anchor }))
                  }}
                >
                  <span className={serverDotClass(parts)} aria-hidden="true" />
                  {parts.name}
                </button>
                {remoteNowOpen && info !== undefined && (
                  <RemoteNowPopover
                    runtime={info}
                    anchor={remoteNow.anchor}
                    previews={browserTabs.filter((b) => b.remote?.runtimeId === runtimeId).length}
                    onClose={() => {
                      setRemoteNow(null)
                      remoteNowButton.current?.focus()
                    }}
                    onDetails={() => {
                      setRemoteNow(null)
                      setRuntimeFocus(runtimeId)
                      setSettingsTab('remote')
                      setShowSettings(true)
                    }}
                  />
                )}
                <span className="status-item">{t(parts.method === 'ssh' ? 'workspace.server.method.ssh' : 'workspace.server.method.direct')}</span>
                <span className="status-item">
                  {t(
                    parts.state === 'up'
                      ? 'workspace.server.status.up'
                      : parts.state === 'disconnected'
                        ? 'settings.remote.now.disconnected.state'
                        : parts.state === 'host-off'
                          ? 'workspace.server.status.hostOff'
                          : parts.state === 'refused'
                            ? 'settings.info.hostNotConnected'
                            : 'workspace.server.status.down'
                  )}
                  {parts.lastRead !== null && ` · ${t('workspace.server.status.lastRead', { time: parts.lastRead })}`}
                </span>
                {/* Its disk or its memory nearly gone (§7.12), in the danger colour */}
                {parts.warning !== undefined && <span className="status-item status-remote-danger">{t(parts.warning.key, { free: parts.warning.free })}</span>}
                <span className="status-item">{t(parts.permission === 'read-only' ? 'settings.remote.connect.readOnly' : 'settings.remote.connect.fullControl')}</span>
                {parts.branch !== null && <span className="status-item">{parts.branch}</span>}
              </>
            )
          })()
        ) : (
          <GitStatusItem repo={projectRepo} onOpen={openGitTab} />
        )}
        {activeRemote ? (
          <>
            <span className="status-item">{activeRemote.title ?? activeRemote.sessionId}</span>
            <span className="status-item">{runtimeName(activeRemote.runtimeId)}</span>
            <span className="status-item status-path">{activeRemote.cwd}</span>
            <span className="status-item">{t(`remote.session.status.${remoteStatus[activeRemote.key] ?? 'unknown'}` as never)}</span>
          </>
        ) : active ? (
          <>
            <span className="status-account">
              <span
                className="status-dot"
                style={{ background: accounts.find((a) => a.id === active.accountId)?.color ?? '#888' }}
              />
              {accounts.find((a) => a.id === active.accountId)?.label}
            </span>
            <span className="status-item">{active.title}</span>
            <span className="status-item status-path">{active.cwd}</span>
            <span className="status-metrics">
              <UsageChip
                label="Context"
                percent={usage?.context?.usedPercent}
                title={
                  usage?.context
                    ? usage.context.usedTokens != null && usage.context.windowSize != null
                      ? t('session.usage.contextTitleWithTokens', {
                          used: usage.context.usedTokens.toLocaleString(),
                          window: usage.context.windowSize.toLocaleString()
                        })
                      : t('session.usage.contextTitle')
                    : t('session.usage.contextEmpty')
                }
              />
              <UsageChip
                label={t('session.usage.fiveHourLabel')}
                percent={usage?.session?.usedPercent}
                resetsAt={usage?.session?.resetsAt}
                title={t('session.usage.fiveHourTitle')}
              />
              <UsageChip
                label={t('session.usage.weekly')}
                percent={usage?.weekly?.usedPercent}
                resetsAt={usage?.weekly?.resetsAt}
                title={t('session.usage.weekly')}
              />
            </span>
            <span className="sp">{sessionCountText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>
          </>
        ) : agentBar ? (
          <>
            <span className="status-account">
              <span className="status-dot" style={{ background: agentColorOf(agentRegs, agentBar.registration) ?? '#888' }} />
              {agentBar.badge && <AgentBadge kind={agentBar.badge} agentId={agentBar.agentId} />}
              {agentBar.account}
            </span>
            <span className="status-item">{agentBar.title}</span>
            <span className="status-item status-path">{agentBar.cwd}</span>
            {agentBar.model !== undefined && <span className="status-item">{agentBar.model}</span>}
            {agentBar.tokens !== undefined && <span className="status-item">{t('modelProfiles.bar.tokens', { n: agentBar.tokens.toLocaleString() })}</span>}
            {agentBar.skipsChecks === true && <span className="status-item">{t('session.usage.agentSkipsChecks')}</span>}
            {/* Only the chips the agent fills (Antigravity: no 5-hour bucket); none for OpenCode or a chat */}
            {agentChipsShown(agentBarFacts) && (
              <span className="status-metrics">
                <UsageChip
                  label="Context"
                  percent={agentBarFacts?.usage?.context?.usedPercent}
                  title={
                    agentBarFacts?.usage?.context
                      ? agentBarFacts.usage.context.usedTokens != null && agentBarFacts.usage.context.windowSize != null
                        ? t('session.usage.contextTitleWithTokens', {
                            used: agentBarFacts.usage.context.usedTokens.toLocaleString(),
                            window: agentBarFacts.usage.context.windowSize.toLocaleString()
                          })
                        : t('session.usage.contextTitle')
                      : t('session.usage.contextEmpty')
                  }
                />
                <UsageChip
                  label={t('session.usage.weekly')}
                  percent={agentBarFacts?.usage?.weekly?.usedPercent}
                  resetsAt={agentBarFacts?.usage?.weekly?.resetsAt}
                  title={t('session.usage.weekly')}
                />
              </span>
            )}
            <span className="sp">{sessionCountText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>
          </>
        ) : (
          <>
            <span>{openSessionsText(t, sessions.length, agentTabs.length + acpTabs.length)}</span>
            <span className="sp">{t('session.statusbar.accountCount', { count: accounts.length + agentAccounts.count })}</span>
          </>
        )}
        {/* Plugins' status items (Phase 2 remaining): beyond the session count, before the Host's notices. Text only;
            clicking runs the plugin's command, which opens its panel as the palette does */}
        {statusItems.map((item) => (
          <button
            key={item.key}
            type="button"
            className="status-plugin"
            title={t('plugin.status.title', { command: item.command.title, plugin: item.pluginName })}
            onClick={() => openPluginPanelRef.current(item.command)}
          >
            {item.text}
          </button>
        ))}
        {/* The Host outlived an update and still runs the previous build. It replaces itself the first
            moment it holds nothing (host-replacement design §4), which for someone who keeps sessions
            open never comes — and until then 대화 sessions cannot be started at all, because the old
            Host does not speak proc-*. That was only ever said in Settings > Info, a place nobody
            visits to find out why a feature they were not told about is missing.

            Outside the `active` branches above on purpose: the Host's state is the same fact whether or
            not a session is showing, and the two branches would otherwise each need their own copy. */}
        {/* The Host's own runtime being put in place after an update (stage 3 task 2): the copy used to
            freeze the window with nothing on screen. Beside the other Host notices, for the same reason
            they are outside the session branches. */}
        <HostRuntimeNotice state={hostRuntime} nowMs={hostRuntimeNow} />
        {hostStatus?.connected && hostStatus.outdated && (
          <button
            type="button"
            className="status-host-outdated"
            disabled={hostRestarting}
            onClick={() => void restartHost()}
            title={t('status.hostOutdatedTitle', {
              host: hostStatus.hostVersion ?? '?',
              app: appVersion
            })}
          >
            {hostRestarting ? t('settings.info.hostRestarting') : t('status.hostOutdated')}
          </button>
        )}
        {/* The Host stopped answering. The same place and the same amber as the notice above, because
            it is the same kind of fact and a person should not have to learn two — but it is the more
            urgent of the two: sessions started from here on end with the app, and the only way back is
            this button (docs/2026-09-22-host-unresponsive-recovery-design.md F5). Before this, the one
            place that said anything was Settings > Info, and what it said was "연결 안 됨". */}
        {hostStatus?.unresponsive && (
          <button
            type="button"
            className="status-host-outdated"
            disabled={hostRestarting}
            onClick={() => void restartHost()}
            title={t('status.hostUnresponsiveTitle')}
          >
            {hostRestarting ? t('settings.info.hostRestarting') : t('status.hostUnresponsive')}
          </button>
        )}
      </div>
      {showNew && (
        <NewSessionDialog
          key={newSessionSeed?.key ?? 0}
          accounts={accounts}
          defaultSessionKind={defaultSessionKind}
          initialPick={newSessionSeed?.pick}
          initialKind={newSessionSeed?.kind}
          runningCount={runningCount}
          initialCwd={newSessionCwd}
          // The promise is passed straight through — the dialog awaits it to show a start-pending state
          // (discarding it with void would make the wait look instantly over)
          onSpawn={spawn}
          runtimes={pairedRuntimes}
          onRemote={(runtimeId) => {
            pendingSplitRef.current = null
            setShowNew(false)
            setNewSessionCwd(null)
            setRemoteDialog(runtimeId)
          }}
          // S5 Task 11: the Agent kind, offered while this computer's Host holds ACP agent sessions
          agentSessions={hostStatus?.connected === true && hostStatus.features.includes(HOST_FEATURE_ACP_SESSIONS)}
          onAgentSession={(tab) => {
            // Where a spawn would have gone: the split Ctrl+\ reserved, else the active group
            const pending = pendingSplitRef.current
            pendingSplitRef.current = null
            setShowNew(false)
            setNewSessionCwd(null)
            openAcpSession(tab, pending)
          }}
          // S5b Task 9: New Session › Terminal's agents (Antigravity, OpenCode), opened as a session tab is
          onAgentTerminal={(tab) => {
            const pending = pendingSplitRef.current
            pendingSplitRef.current = null
            setShowNew(false)
            setNewSessionCwd(null)
            openAgentTerminal(tab, pending)
          }}
          // The picker's last row: Settings › 에이전트 목록 above this dialog, which stays open under it. Settings is drawn
          // after this dialog with the same backdrop layer, so it is on top; closing it hands the keys back here
          onOpenAgentList={() => {
            setSettingsTab('agentList')
            setShowSettings(true)
          }}
          settingsOpen={showSettings}
          onCancel={() => {
            // Cancels the split Ctrl+\ reserved — closing the dialog leaves no empty pane
            pendingSplitRef.current = null
            setShowNew(false)
            setNewSessionCwd(null)
          }}
        />
      )}
      {presetsOpen && (
        <LayoutPresetsDialog
          presets={savedPresets}
          onSave={savePreset}
          onApply={applySavedPreset}
          onDelete={deletePreset}
          onClose={() => setPresetsOpen(false)}
        />
      )}
      {remoteDialog !== null && (
        <RemoteSessionsDialog
          runtimes={pairedRuntimes}
          runtimeId={remoteDialog}
          readOnly={remoteReadOnly(remoteDialog)}
          onRuntime={setRemoteDialog}
          onLocal={() => {
            setRemoteDialog(null)
            setShowNew(true)
          }}
          onOpen={(ref) => {
            setRemoteDialog(null)
            openRemoteSession(ref)
          }}
          onCancel={() => setRemoteDialog(null)}
        />
      )}
      {kubeOps.dialog && (
        <KubeConfirmDialog
          verb={kubeOps.dialog.verb}
          context={kubeOps.dialog.req.context}
          namespaceLabel={kubeOps.dialog.namespaceLabel}
          preview={kubeOps.dialog.preview}
          keepServerFields={kubeOps.dialog.keepServerFields}
          onToggleServerFields={kubeOps.toggleServerFields}
          onConfirm={kubeOps.confirm}
          onCancel={kubeOps.close}
          stale={kubeOps.dialog.stale}
          running={kubeOps.dialog.phase === 'running'}
          cancelling={kubeOps.dialog.cancelling}
          onAbort={kubeOps.abort}
          onApplyFirst={kubeOps.applyFirst}
        />
      )}
      {liveWrites.dialog && (
        <KubeWriteDialog
          op={liveWrites.dialog.op}
          preview={liveWrites.dialog.preview}
          dependents={liveWrites.dialog.dependents}
          keepServerFields={liveWrites.dialog.keepServerFields}
          onToggleServerFields={liveWrites.toggleServerFields}
          showValues={liveWrites.dialog.showValues}
          onToggleValues={liveWrites.toggleValues}
          replicas={liveWrites.dialog.replicas}
          onReplicas={liveWrites.setReplicas}
          typed={liveWrites.dialog.typed}
          onTyped={liveWrites.setTyped}
          stale={liveWrites.dialog.stale}
          running={liveWrites.dialog.phase === 'running'}
          cancelling={liveWrites.dialog.cancelling}
          onConfirm={liveWrites.confirm}
          onCancel={liveWrites.close}
          onAbort={liveWrites.abort}
        />
      )}
      {forwardDialog && (
        <KubeForwardDialog
          key={`${forwardDialog.target.kind}/${forwardDialog.target.namespace}/${forwardDialog.target.name}`}
          target={forwardDialog.target}
          object={forwardDialog.object}
          onStart={(spec) => {
            forwards.start(spec)
            setForwardDialog(null)
            setKubeSegment('forward')
          }}
          onCancel={() => setForwardDialog(null)}
        />
      )}
      {showSettings && (
        <div className="modal-backdrop" {...backdropProps(() => setShowSettings(false))}>
          <div
            ref={settingsRef}
            className="modal settings"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="settings-header">
              <h2 id="settings-title">{t('settings.title')}</h2>
              <button
                className="settings-close"
                aria-label={t('common.close')}
                title={t('common.close')}
                onClick={() => setShowSettings(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="settings-body">
              <nav className="settings-nav">
                {(
                  [
                    ['general', t('settings.tab.general')],
                    ['appearance', t('settings.tab.appearance')],
                    ['accounts', t('settings.tab.accounts')],
                    ['creativeHub', t('settings.tab.creativeHub')],
                    // Every agent Astera knows, with its state and next step (agents screen design 4.1), right before the
                    // agent tab whose 검토자 group holds the registrations it acts on.
                    ['agentList', t('settings.tab.agentList')],
                    // 에이전트와 How It Works — 둘 다 일반에서 갈라져 나왔고, 계정 바로 뒤가
                    // 제자리다: 어느 계정으로 무엇을 띄울지 정한 다음에 오는 이야기다.
                    // How It Works 의 이름은 사이드바·탭과 같은 키를 쓴다(새 문구를 만들지 않는다).
                    ['agent', t('settings.tab.agent')],
                    // The astera command has a tab of its own (2026-09-30): it is for a person's own
                    // terminal, not a setting of the agents the app runs. A name like GitHub's, untranslated.
                    ['cli', 'CLI'],
                    // Remote Runtimes (remote runtime design Phase 6): pairing with another computer, and this one as a Runtime.
                    ['remote', t('settings.tab.remote')],
                    // Phones (Mobile M1 design §11), once there is an app for them (core/remote/phonesReleased.ts).
                    ...(phonesShown ? ([['phones', t('settings.tab.phones')]] as const) : []),
                    // Plugins (plugin runtime design slice 2d, spec §30): beside the other ways in to the Host.
                    ['plugins', t('settings.tab.plugins')],
                    // Shared extensions (Agent Control Plane release 1): what every account gets, next to the plugins.
                    ['extensions', t('settings.tab.extensions')],
                    // Agent profiles (Agent Profiles design §8): accounts, MCP servers and permission under one name,
                    // right after the MCP servers they choose from.
                    ['agentProfiles', t('settings.tab.agentProfiles')],
                    // Model profiles: a named Ollama model an OpenCode session can run on.
                    ['modelProfiles', t('settings.tab.modelProfiles')],
                    // Security & Access (observe mode design §11): the rules agents' calls are judged by and the record of
                    // those calls, after the profiles they are made as. Its name is English in every language.
                    ['security', SECURITY_TAB],
                    ['hiw', t('hiw.title')],
                    ['shortcuts', t('settings.tab.shortcuts')],
                    ['slack', 'Slack'],
                    ['notifications', t('settings.tab.notifications')],
                    ['github', 'GitHub'],
                    ['kubernetes', 'Kubernetes'],
                    // Language servers (Phase 3 Part 3), beside the other tools Astera runs for a project
                    ['lsp', t('settings.tab.lsp')],
                    ['worktree', 'Worktree'],
                    ['history', t('settings.tab.history')],
                    ['info', t('settings.tab.info')]
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    className={`settings-nav-item ${settingsTab === key ? 'active' : ''}`}
                    aria-current={settingsTab === key ? 'page' : undefined}
                    onClick={() => setSettingsTab(key)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
              <div className="settings-content">
                {settingsTab === 'general' && (
                  // .settings-stack 은 '기능 하나 = 굵은 제목 + 바로 아래 설명' 으로 읽히게 하는
                  // 배치다. 일반·에이전트·How It Works 세 탭이 같이 쓴다 — 셋 다 토글과 설명이
                  // 번갈아 오는 모양이라서다. 제목과 설명은 .settings-group 으로 붙인다.
                  <div className="settings-stack">
                    <div className="settings-row">
                      <span>{t('settings.general.language')}</span>
                      <Select
                        className="settings-lang-select"
                        items={[
                          {
                            value: SYSTEM_LANG,
                            label: t('settings.general.language.system', {
                              lang: CATALOGS[systemLang].nativeName
                            })
                          },
                          // Each language is written in its own language, so it can be found without
                          // knowing the current one. Not a translation target.
                          ...LANGS.map((l) => ({ value: l, label: CATALOGS[l].nativeName }))
                        ]}
                        value={storedLang ?? SYSTEM_LANG}
                        onChange={(v) => setLang(v === SYSTEM_LANG ? null : (v as Lang))}
                        ariaLabel={t('settings.general.language')}
                      />
                    </div>
                    {/* Which kind the two session dialogs open on. A plain enum with nothing coupled
                        to it, so — unlike the resume-strategy pair below, which earns its own
                        component exactly because setting one can flip the other — a settings-row
                        beside the language row is all this needs. It seeds each dialog's own
                        selection and nothing else: picking the other kind inside the dialog belongs
                        to that session and is not written back here. */}
                    <div className="settings-row">
                      <span>{t('settings.defaultKind.title')}</span>
                      <Select
                        items={[
                          { value: 'terminal', label: t('settings.defaultKind.terminal') },
                          { value: 'chat', label: t('settings.defaultKind.chat') }
                        ]}
                        value={defaultSessionKind}
                        onChange={(v) => {
                          const next = v as SessionKind
                          const prev = defaultSessionKind
                          settingsTouched.current.touch('defaultKind')
                          setDefaultSessionKind(next) // an optimistic update — reverted below on failure
                          void window.api.settings.setDefaultSessionKind(next).catch((err) => {
                            setDefaultSessionKind(prev)
                            toast.error(
                              t('settings.defaultKind.saveFailed', {
                                detail: err instanceof Error ? err.message : String(err)
                              })
                            )
                          })
                        }}
                        ariaLabel={t('settings.defaultKind.title')}
                      />
                    </div>
                    <p className="settings-hint">{t('settings.defaultKind.hint')}</p>
                    {/* The Phase 1 workspace features that act without a key (the spec's Phase 1 gate) */}
                    <WorkspaceFeatureSettings value={workspaceFeatures} onToggle={toggleWorkspaceFeature} />
                  </div>
                )}
                {settingsTab === 'cli' && (
                  <div className="settings-stack">
                    {/* The astera command: installing it, and on Windows the user PATH (CliSettings).
                        Its status also decides the MCP registration lines (McpSettings). */}
                    <CliSettings onStatus={setCliInstallStatus} />
                    <McpSettings cliStatus={cliInstallStatus} />
                  </div>
                )}
                {settingsTab === 'agentList' && (
                  <AgentListSettings
                    onOpenAccounts={() => setSettingsTab('accounts')}
                    onAddCustom={() => {
                      setSettingsTab('agent')
                      setReviewerAddFocus((n) => n + 1)
                    }}
                    onOpenTerminal={openAgentTerminalDialog}
                    onOpenPlugins={() => setSettingsTab('plugins')}
                  />
                )}
                {settingsTab === 'agent' && (
                  <div className="settings-stack">
                    {/* 권한 모드 — 이 탭의 첫 칸이다. 이 토글이 정하는 것은 Job 워커가 승인을
                        묻는가이다. 같은 optimistic-update-then-revert 관례를 쓴다. 명령줄 도구는
                        CLI 탭으로 옮겼다. */}
                    <div className="settings-group">
                      <label className="settings-row">
                        <span>{t('settings.agentPermission.label')}</span>
                        <input
                          type="checkbox"
                          checked={agentYolo}
                          onChange={(e) => {
                            const next = e.target.checked
                            settingsTouched.current.touch('agentYolo')
                            setAgentYolo(next)
                            void window.api.settings
                              .setAgentPermissionMode(next ? 'yolo' : 'manual')
                              .catch((err) => {
                                setAgentYolo(!next)
                                toast.error(
                                  t('settings.agentPermission.saveFailed', {
                                    detail: err instanceof Error ? err.message : String(err)
                                  })
                                )
                              })
                          }}
                        />
                      </label>
                      <span className="settings-hint">{t('settings.agentPermission.hint')}</span>
                    </div>
                    {/* 작업 이어가기와 재개 전략 — 권한 모드 바로 아래에 둔다. 이어가기는 Job 이
                        재시작을 건너 살아남게 하는 것이라 위 칸과 한 갈래이고, 재개 전략은 그것이
                        켜질 때 함께 움직인다(spec §3). 그 둘이 한 컴포넌트인 이유는 그 파일에 있다. */}
                    <ResumeStrategySettings />
                    {/* 검토자 — 검토를 요청한 Task 를 누가 검토하는가. 자동(상대 쪽 모델) 또는 등록한 외부 검토자 */}
                    <ReviewerSettings focusAdd={reviewerAddFocus} />
                    {/* Agent browser — same settings-row/settings-hint/label shape and the same
                        optimistic-update-then-revert as the two above. Off by default: it installs a
                        skill into every account and starts the local server. */}
                    <div className="settings-group">
                      <label className="settings-row">
                        <span>{t('settings.agentBrowser.label')}</span>
                        <input
                          type="checkbox"
                          checked={agentBrowserEnabled}
                          onChange={(e) => {
                            const next = e.target.checked
                            settingsTouched.current.touch('agentBrowser')
                            setAgentBrowserEnabled(next)
                            void window.api.settings.setAgentBrowserEnabled(next).catch((err) => {
                              setAgentBrowserEnabled(!next)
                              toast.error(
                                t('settings.agentBrowser.saveFailed', {
                                  detail: err instanceof Error ? err.message : String(err)
                                })
                              )
                            })
                          }}
                        />
                      </label>
                      <span className="settings-hint">{t('settings.agentBrowser.hint')}</span>
                    </div>
                    {/* Agent app workspace: the same shape and the same optimistic update as the
                        agent browser above. Off by default: it installs a skill into every account
                        and lets the agent launch this project's app on a hidden desktop. */}
                    <div className="settings-group">
                      <label className="settings-row">
                        <span>{t('settings.agentApp.label')}</span>
                        <input
                          type="checkbox"
                          checked={agentAppEnabled}
                          onChange={(e) => {
                            const next = e.target.checked
                            settingsTouched.current.touch('agentApp')
                            setAgentAppEnabled(next)
                            void window.api.settings.setAgentAppEnabled(next).catch((err) => {
                              setAgentAppEnabled(!next)
                              toast.error(
                                t('settings.agentApp.saveFailed', {
                                  detail: err instanceof Error ? err.message : String(err)
                                })
                              )
                            })
                          }}
                        />
                      </label>
                      <span className="settings-hint">{t('settings.agentApp.hint')}</span>
                    </div>
                  </div>
                )}
                {/* How It Works — 추적과 설명 생성은 한 기능의 두 손잡이다(README 도 그렇게 묶어
                    설명한다). 탭 이름이 곧 기능 이름이라 안에 제목을 또 세우지 않는다 — 다른 어느
                    탭도 그러지 않는다. 추적이 먼저다: 그것이 모으는 것이 설명 생성의 입력이다. */}
                {settingsTab === 'hiw' && (
                  <div className="settings-stack">
                    {/* Work unit tracking — same settings-row/settings-hint/label shape as the toggles
                        in the agent tab, and the same optimistic-update-then-revert-on-failure
                        behaviour. Off by default: nothing is read from before the moment this is
                        turned on. */}
                    <div className="settings-group">
                      <label className="settings-row">
                        <span>{t('settings.workUnit.label')}</span>
                        <input
                          type="checkbox"
                          checked={workUnitTrackingEnabled}
                          onChange={(e) => {
                            const next = e.target.checked
                            settingsTouched.current.touch('workUnits')
                            setWorkUnitTrackingEnabled(next) // an optimistic update — reverted below on failure
                            void window.api.settings.setWorkUnitTrackingEnabled(next).catch((err) => {
                              setWorkUnitTrackingEnabled(!next)
                              toast.error(
                                t('settings.workUnit.saveFailed', {
                                  detail: err instanceof Error ? err.message : String(err)
                                })
                              )
                            })
                          }}
                        />
                      </label>
                      <span className="settings-hint">{t('settings.workUnit.hint')}</span>
                    </div>
                    <GeneratorSettings />
                  </div>
                )}
                {settingsTab === 'appearance' && (
                  <>
                    <ThemeSettings />
                    <TerminalFontSettings />
                  </>
                )}
                {settingsTab === 'accounts' && (
                  <AccountSettings accounts={accounts} onSignIn={(id) => {
                    setShowSettings(false)
                    void signInAccount(id)
                  }} />
                )}
                {settingsTab === 'creativeHub' && <CreativeHubSettings />}
                {settingsTab === 'info' && (
                  <>
                    <div className="settings-row">
                      <span>{t('settings.info.appName')}</span>
                      <span>Astera</span>
                    </div>
                    <div className="settings-row">
                      <span>{t('settings.info.version')}</span>
                      <span>{appVersion || '…'}</span>
                    </div>
                    {/* The two CLI rows, now with an install button each. Both answers are refreshed
                        after one succeeds: the entry gate above reads existence, these rows read the
                        version off the runnability check. */}
                    <CliInstallRows
                      cli={cli}
                      onInstalled={(installed) => {
                        setCliInstalled(installed)
                        void window.api.system.checkCli().then(setCli)
                      }}
                    />
                    <div className="settings-row">
                      <span>{t('settings.info.host')}</span>
                      {/* Three separate lines rather than one string joined with separators. Each of
                          them varies in length on its own, and while they were one run of text the
                          restart button sat at the end of it — so where the button appeared depended on
                          how much the Host happened to be holding, which is not something a person
                          should have to read past to find it. */}
                      <span className="host-row-detail">
                        {hostStatus?.connected ? (
                          <>
                            <span>
                              {t('settings.info.hostConnected', {
                                protocol: hostStatus.protocol ?? 0,
                                uptime: hostUptime(hostStatus.startedAt)
                              })}
                            </span>
                            {/* The Host outlived an update and still runs the previous version. Said
                                here because this row is the one place its version is on screen, and
                                the automatic replacement (host-replacement design §4) is otherwise
                                invisible until it happens. The same amber the status bar's own notice
                                uses, so the two read as one fact rather than two. */}
                            {hostStatus.outdated && (
                              <span className="host-row-outdated">
                                {t('settings.info.hostOutdated', {
                                  host: hostStatus.hostVersion ?? '?',
                                  app: appVersion
                                })}
                              </span>
                            )}
                            {/* The files this Host runs from are missing some of what it needs. It is
                                running now and will stall at its next spawn, which is a state nobody
                                could see before (2026-09-22) — so it is said here, in the same amber,
                                beside the version it belongs to. */}
                            {hostStatus.runtimeIncomplete && (
                              <span className="host-row-outdated">{t('settings.info.hostRuntimeIncomplete')}</span>
                            )}
                            {/* Drawn only once the Host has answered. Until then the row is the
                                connection facts alone, which is the whole truth it has: a count here
                                before the answer would be an invented one. */}
                            {hostHolding && (
                              <span>
                                {t('settings.info.hostHolding', {
                                  sessions: hostHolding.sessions,
                                  chats: hostHolding.chats,
                                  terminals: hostHolding.terminals,
                                  runs: hostHolding.runs
                                })}
                              </span>
                            )}
                          </>
                        ) : hostStatus?.unresponsive ? (
                          <>
                            {/* Two sentences, not one. The first is what is wrong and the second is
                                what is happening about it — work is continuing inside the app, and it
                                ends with the app. A person reading only "응답 없음" would not know
                                either half, which is what the 2026-09-22 morning looked like. */}
                            <span className="host-row-outdated">
                              {t('settings.info.hostUnresponsive', { detail: hostStatus.problem ?? '' })}
                            </span>
                            <span>{t('settings.info.hostUnresponsiveWhat')}</span>
                          </>
                        ) : (
                          <span>
                            {hostStatus?.problem
                              ? t('settings.info.hostNotConnectedWhy', { detail: hostStatus.problem })
                              : t('settings.info.hostNotConnected')}
                          </span>
                        )}
                      </span>
                      {/* A sibling of the text, not its tail — .settings-row's space-between then keeps
                          it at the row's right edge whether the text above it runs to one line or
                          three. Not waiting for the automatic replacement; confirms with the holdings,
                          because the count is the only honest part of the offer.

                          Three reasons to offer it now, and the third is the one that cannot wait:
                          an unresponsive Host has no automatic replacement behind it, because every
                          rule that would replace one needs the Host to answer what it is holding
                          first (design F5). */}
                      {((hostStatus?.connected && (hostStatus.outdated || hostStatus.runtimeIncomplete)) || hostStatus?.unresponsive) && (
                        <button type="button" disabled={hostRestarting} onClick={() => void restartHost()}>
                          {hostRestarting ? t('settings.info.hostRestarting') : t('settings.info.hostRestartNow')}
                        </button>
                      )}
                    </div>
                    <div className="settings-row">
                      <span>{t('settings.info.registeredAccounts')}</span>
                      <span>{accounts.length}</span>
                    </div>
                    <div className="settings-row">
                      {/* When the check time widens the cell, the label used to break across lines in a narrow modal */}
                      <span className="update-label">{t('settings.info.update')}</span>
                      <span className="update-cell">
                        {update?.state === 'downloading' ? (
                          <span className="update-note">{t('update.info.downloading', { percent: update.percent ?? 0 })}</span>
                        ) : (
                          <>
                            {/* The check button stays even with a version already downloaded — when a
                                newer one appears you have to be able to skip the staged build and go to
                                that instead. If a re-check finds a newer version, autoDownload replaces
                                the staged file and this button's version changes with it. */}
                            {/* Through installUpdate, like every other install path: it quits the
                                app, so the person is told what that costs their running sessions
                                first. */}
                            {update?.state === 'downloaded' && (
                              <button onClick={() => void installUpdate()}>
                                {t('update.info.restartInstallVersion', { version: update.version ?? '' })}
                              </button>
                            )}
                            {/* 'manual' follows 'downloaded' on macOS when Squirrel turns the build
                                down. The label has to change with it: offering "restart and install"
                                for something restarting cannot install is what made this look broken
                                — and the reason goes next to it, because a button that quietly does
                                something else than it says is no better than one that does nothing. */}
                            {update?.state === 'manual' && (
                              <>
                                <button onClick={() => void installUpdate()}>
                                  {t('update.info.manualInstallVersion', { version: update.version ?? '' })}
                                </button>
                                <span className="update-note">{t('update.info.manualWhy')}</span>
                              </>
                            )}
                            <button
                              disabled={updateChecking}
                              onClick={() => {
                                setCheckClickedAt(Date.now())
                                void window.api.update.check()
                              }}
                            >
                              {updateChecking ? t('update.info.checking') : t('update.info.checkButton')}
                            </button>
                            {/* The result text is hidden while checking — 'Checking…' and the previous
                                result showing at once contradict each other. Even when the result is
                                always the same because it is up to date, the check time changes, so the
                                press is visible. */}
                            {!updateChecking && update?.state === 'uptodate' && update.checkedAt !== null && (
                              <span className="update-note">
                                {t('update.info.upToDateAt', { time: formatCheckedAt(update.checkedAt) })}
                              </span>
                            )}
                            {/* autoDownload normally carries 'available' straight on to 'downloading',
                                so this button covers the window before that starts and a download that
                                failed. It is the only such trigger that does not depend on a campaign —
                                the other two callers of update.download(), the toast and UpdateGate,
                                open only when policy.json carries one. */}
                            {!updateChecking && update?.state === 'available' && (
                              <>
                                <button onClick={() => void window.api.update.download()}>
                                  {t('update.info.downloadVersion', { version: update.version ?? '' })}
                                </button>
                                <span className="update-note">{t('update.info.available', { version: update.version ?? '' })}</span>
                              </>
                            )}
                            {!updateChecking && update?.state === 'error' && (
                              <span className="update-note update-err" title={update.message}>
                                {t('update.info.checkFailed')}
                              </span>
                            )}
                          </>
                        )}
                      </span>
                    </div>
                  </>
                )}
                {settingsTab === 'shortcuts' && (
                  <ShortcutSettings overrides={keyOverrides} onChanged={setKeyOverrides} />
                )}
                {settingsTab === 'shortcuts' &&
                  SHORTCUTS.map((g) => (
                    <div className="shortcut-group" key={g.group}>
                      <div className="shortcut-group-title">{t(g.group)}</div>
                      {g.items.map((it) => (
                        <div className="shortcut-row" key={it.desc}>
                          <span className="shortcut-keys">
                            {it.gestureKey ? (
                              <kbd>{t(it.gestureKey)}</kbd>
                            ) : (
                              it.keys.map((k, i) => (
                                <span key={k}>
                                  {i > 0 && <span className="shortcut-or">{t('common.or')}</span>}
                                  <kbd>{k}</kbd>
                                </span>
                              ))
                            )}
                          </span>
                          <span className="shortcut-desc">{t(it.desc, { mod: MOD })}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                {/* Kept while Settings is open (final review M-6): switching tabs unmounted it and dropped what was typed. */}
                <div hidden={settingsTab !== 'slack'}>
                  <SlackSettings />
                </div>
                {settingsTab === 'notifications' && <NotificationSettings />}
                {settingsTab === 'github' && <GithubSettings />}
                {settingsTab === 'kubernetes' && <KubernetesSettings />}
                {settingsTab === 'lsp' && (
                  <LanguageServerSettings
                    project={currentProject}
                    serverProject={shellServerRoot ? { runtimeId: shellServerRoot.runtimeId, projectId: shellServerRoot.projectId } : null}
                    machines={pairedRuntimes.map((r) => ({ id: r.runtimeId, name: r.name, permission: r.permission, lsp: serverCaps(r).lsp }))}
                  />
                )}
                {settingsTab === 'remote' && (
                  <RemoteRuntimesSettings
                    onChanged={() => setPairedChanged((n) => n + 1)}
                    onOpenProjects={openServerProjects}
                    // Remote status design §7.7: "지금" lists this app's own previews of the Runtime, named by the address
                    // there, and closes one as its tab's own button does
                    previewsOf={(runtimeId) =>
                      browserTabs.flatMap((b) => (b.remote?.runtimeId === runtimeId ? [{ tabId: b.id, title: `${b.remote.target}:${b.remote.port}` }] : []))
                    }
                    onClosePreview={closeWorkbenchTab}
                    {...(runtimeFocus !== null ? { focusRuntimeId: runtimeFocus } : {})}
                    {...(toConnect ? { toConnect: true } : {})}
                  />
                )}
                {settingsTab === 'phones' && <PhonesSettings />}
                {settingsTab === 'plugins' && <PluginsSettings hasRemote={pairedRuntimes.length > 0} rail={{ views: railOrdered, hidden: pluginRail.hidden, onToggle: togglePluginRailView, onMove: movePluginRailView, focus: railFocus }} />}
                {settingsTab === 'extensions' && <ExtensionsSettings accounts={accounts} />}
                {settingsTab === 'agentProfiles' && (
                  <AgentProfilesSettings
                    accounts={accounts}
                    {...(profileFocus !== null ? { focusProfileIds: profileFocus } : {})}
                    // The mark beside a profile with open findings (lifecycle design §7) opens them
                    onOpenFindings={() => {
                      setFindingsFocus(true)
                      setSettingsTab('security')
                    }}
                  />
                )}
                {settingsTab === 'modelProfiles' && <ModelProfilesSettings />}
                {settingsTab === 'security' && (
                  <SecuritySettings
                    {...(auditRun !== null ? { focus: auditRun } : {})}
                    onClearFocus={() => setAuditRun(null)}
                    showFindings={findingsFocus}
                    onOpenPlace={openFindingPlace}
                    sessionTitle={(id) => sessions.find((s) => s.id === id)?.title}
                    runName={(id) => {
                      const row = orchSnapshot ? findRun(orchSnapshot, id) : undefined
                      return row ? jobName(row) : undefined
                    }}
                  />
                )}
                {settingsTab === 'worktree' && (
                  <div className="settings-worktree">
                    <label className="settings-field-label">{t('settings.worktree.createLocation')}</label>
                    <div className="worktree-root-cell">
                      <span className="worktree-root-path" title={wtRoot}>
                        {wtRoot || '…'}
                      </span>
                      <button
                        onClick={() =>
                          void window.api.system.pickFolder().then(async (dir) => {
                            if (!dir) return
                            // Said when it fails, not left unhandled (audit UI-14).
                            try {
                              await window.api.worktrees.setRoot(dir)
                              setWtRoot(dir)
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : String(err))
                            }
                          })
                        }
                      >
                        {t('settings.worktree.change')}
                      </button>
                    </div>
                    <span className="settings-hint">
                      {t('settings.worktree.hint')}
                    </span>
                  </div>
                )}
                {settingsTab === 'history' && <HistorySettings />}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* The pane tab context menu — the entry point for split and unsplit. It serves every kind of tab:
          the id goes to the tree unread, and Close takes the same path the tab's × does (a dirty file
          still asks for confirmation, a session is still ended). What gets split is the group the
          right-clicked tab belongs to, not the active pane — so right-clicking a tab in another group
          does not split the wrong one (the same as IntelliJ). */}
      {railMenu && (
        <ContextMenu
          x={railMenu.x}
          y={railMenu.y}
          onClose={() => setRailMenu(null)}
          items={[
            ...railLayout.more.map(
              (v): MenuItem => ({
                label: t('plugin.sidebar.rail', { title: v.title, plugin: v.pluginName }),
                icon: <SidebarIcon name={v.icon} size={14} />,
                onSelect: () => toggleSidebar(pluginSidebarView(v.key))
              })
            ),
            'separator',
            {
              label: t('plugin.rail.choose'),
              icon: <Settings size={14} />,
              onSelect: () => {
                setRailFocus(true)
                setSettingsTab('plugins')
                setShowSettings(true)
              }
            }
          ]}
        />
      )}
      {tabMenu && (
        <ContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
          items={((): MenuItem[] => {
            const cur = layout
            const tid = tabMenu.tabId
            const group = cur ? groupOfTab(cur, tid) : null
            const atMax = cur != null && countLeaves(cur) >= MAX_PANES
            // With only one tab in the group, splitting changes nothing (splitAndMove returns null) — shown as disabled
            const cantSplit = !group || atMax || group.tabIds.length < 2
            const split = (dir: PaneDir): void => {
              // The tree as written, not the copy this menu was rendered from: a tab placed in the background
              // since that render (a session taken back, an agent's tab) would be dropped by a split made from it
              // (final review of the taken-back tabs fix, minor 2).
              const now = layoutRef.current
              const from = now ? groupOfTab(now, tid) : null
              if (!now || !from) return
              const res = splitAndMove(now, tid, from.id, dir, false)
              if (!res) return
              setLayout(res.root)
              setActivePaneId(res.paneId)
            }
            const tabRef = parseTab(tid)
            const remote = tabRef?.kind === 'session' ? remoteSessions.find((r) => r.key === tabRef.id) : undefined
            // An ACP agent session's tab (S5 Task 11), this computer's or a Runtime's: its end is the Host's sessions-stop
            const acpTab = tabRef?.kind === 'session' ? acpTabs.find((a) => a.id === tabRef.id) : undefined
            const remoteAcp = remote && isAcpSessionId(remote.sessionId) ? remote : undefined
            // An agent terminal session's tab (S5b Task 9): its title is the agent's, and its end the Host's sessions-stop
            const agentTerm = tabRef?.kind === 'session' ? agentTabs.find((a) => a.sessionId === tabRef.id) : undefined
            const isSession = tabRef?.kind === 'session' && !remote && !acpTab && !agentTerm
            // An agent's tab while its script runs: the one way to end it from the UI. Main aborts the
            // run and tells the CLI; nothing here waits for it.
            const agentTab = parseTab(tid)?.kind === 'browser' ? browserTabsRef.current.find((b) => b.id === tid && b.agentSessionId !== undefined) : undefined
            const agentSid = agentTab?.agentSessionId
            const agentRunning = agentSid !== undefined && agentBusy[agentSid] === true
            // A file tab's file in a plugin panel that opens its type (PE-B part 1); a remote file's tab says plugins cannot
            // open it, as the remote explorer does for the same file (plugin "remote unsupported" marks)
            const fileTab = tabRef?.kind === 'file' ? fileTabsRef.current.find((f) => f.id === tid) : undefined
            const serverTab = tabRef?.kind === 'rfile' ? serverFileTabs.find((f) => f.id === tid) : undefined
            const openWith = fileTab ? openWithItems(fileTab.path, fileTab.projectRoot) : serverTab ? remoteOpenInLine(pluginRows, serverTab.serverPath, t) : []
            return [
              ...(openWith.length > 0 ? ([...openWith, 'separator'] as MenuItem[]) : []),
              // 세션 탭에만. 파일 탭의 라벨은 파일 이름이라 여기서 바꿀 것이 아니고, 기록 탭의
              // 라벨은 그 기록의 요청문이다. 더블클릭과 같은 자리를 연다. An Antigravity or OpenCode session's tab has
              // it in the same place (release step 7); a Runtime's session does not.
              ...(isSession || acpTab || agentTerm
                ? ([
                    {
                      label: t('session.tab.rename'),
                      onSelect: () => setRenamingTabId(tid)
                    },
                    'separator'
                  ] as MenuItem[])
                : []),
              ...(acpTab
                ? ([
                    {
                      label: t('acp.session.end'),
                      danger: true,
                      disabled: !canEndAcp(acpTab.lifecycle),
                      onSelect: () => void endAcpSession(acpTab.id, localAcpCall(acpTab.route), acpTab.agentName)
                    },
                    'separator'
                  ] as MenuItem[])
                : []),
              ...(agentTerm
                ? ([
                    {
                      label: t('agentTerminal.end'),
                      danger: true,
                      disabled: !agentTerm.alive,
                      onSelect: () => void endAgentTab(agentTerm)
                    },
                    'separator'
                  ] as MenuItem[])
                : []),
              ...(remote
                ? ([
                    remoteAcp
                      ? {
                          label: t('acp.session.end'),
                          danger: true,
                          disabled: !canEndAcp(remoteAcp.lifecycle) || remoteReadOnly(remoteAcp.runtimeId),
                          onSelect: () => void endAcpSession(remoteAcp.sessionId, remoteAcpCall(remoteAcp.runtimeId), null)
                        }
                      : {
                          label: t('remote.session.stop'),
                          danger: true,
                          disabled: !remote.alive || remoteReadOnly(remote.runtimeId),
                          onSelect: () => void stopRemoteSession(remote)
                        },
                    'separator'
                  ] as MenuItem[])
                : []),
              ...(agentSid !== undefined
                ? ([
                    {
                      label: t('preview.agent.stop'),
                      disabled: !agentRunning,
                      onSelect: () => {
                        void window.api.preview.agentStop(agentSid).then((stopped) => {
                          if (stopped) toast.info(t('preview.agent.stopped'))
                        })
                      }
                    },
                    'separator'
                  ] as MenuItem[])
                : []),
              {
                label: t('session.pane.splitRight'),
                disabled: cantSplit,
                onSelect: () => split('row')
              },
              {
                label: t('session.pane.splitDown'),
                disabled: cantSplit,
                onSelect: () => split('col')
              },
              {
                label: t('session.pane.unsplit'),
                disabled: cur == null || countLeaves(cur) < 2,
                onSelect: () => group && unsplitPane(group.id)
              },
              'separator',
              { label: t('common.close'), danger: true, onSelect: () => closeWorkbenchTab(tid) }
            ]
          })()}
        />
      )}
      {/* Renders from the snapshot the dialog was opened with (managerFor), not the live
          currentProject/runContext — see managerFor's comment for why. */}
      {managerFor && (
        <RunConfigManager
          configs={managerFor.configs}
          context={managerFor.context}
          isSpringBoot={managerFor.isSpringBoot}
          isPythonProject={managerFor.isPythonProject}
          hasDockerfile={managerFor.hasDockerfile}
          projectPath={managerFor.projectPath}
          initialSelectedId={managerInitialSelectedId}
          onApply={(configs) => runManagerApply(managerFor.projectPath, configs)}
          onClose={() => {
            setManagerFor(null)
            setManagerInitialSelectedId(undefined)
          }}
        />
      )}
      {serverManagerShown && serverRunRoot !== null && serverRuns.configs !== null && (
        <RunConfigManager
          key={serverManagerFor!.key}
          configs={serverRuns.configs.configs}
          context={serverRuns.configs.context}
          isSpringBoot={serverRuns.configs.isSpringBoot}
          isPythonProject={serverRuns.configs.isPythonProject}
          hasDockerfile={serverRuns.configs.hasDockerfile}
          projectPath={serverRunRoot.path}
          initialSelectedId={serverManagerFor!.initialSelectedId}
          server={{
            helpers: serverRuns.helpers,
            readOnlyIds: serverRuns.configs.readOnlyIds,
            lock: serverRunReadOnly ? 'readOnly' : serverRuns.configs.appAttached ? 'appAttached' : null,
            reload: async () => (await serverRuns.reloadConfigs())?.configs ?? null
          }}
          onApply={serverManagerApply}
          onClose={() => setServerManagerFor(null)}
        />
      )}
      {openRun && detailDoor && (
        <KeyedRunDetail
          open={openRun}
          door={detailDoor}
          // Who changed each file and one attempt's range (Phase 3 Part 4), while its switch is on
          reviewOn={workspaceFeatures?.agentReview === true}
          // 그래프의 노드는 제목·상태·세션을 스냅샷에서 읽는다(detail 의 layers 는 id 뿐이다).
          // 그 Run 이 스냅샷에서 사라졌으면(다른 프로젝트로 갔거나 지워졌다) undefined 다.
          // findRun 인 이유는 위 두 효과와 같다 — 예약 회차는 children 안에 있다(snapshot.ts).
          run={(() => {
            const snap = openRun.runtimeId ? remoteSnapshot : orchSnapshot
            return snap ? findRun(snap, openRun.runId) : undefined
          })()}
          runtimeId={openRun.runtimeId}
          detail={detail}
          // Task 짓기(task-create)와 검증 구성 조회(run.list)가 쓴다 — run 이 undefined 인 동안에도
          // openRun 이 이 짝을 그대로 들고 있으므로 run?.id 를 대신 넘길 이유가 없다.
          projectPath={openRun.projectPath}
          runId={openRun.runId}
          // Verbatim the pair JobsView is handed above, and for the reason its comment there records:
          // the tab tree is the only place that knows whether the worker's tab is still open, so a
          // sessions.some(...) check would keep saying yes after the user closed it and the ↗ would
          // silently do nothing.
          // A remote worker is opened from its Runtime's list (R3 gap 1): any Task with a session can be
          canOpenSession={(sessionId) => (openRun.runtimeId ? true : !!layout && !!groupOfTab(layout, sessionTab(sessionId)))}
          onOpenSession={(sessionId) => {
            setOpenRun(null) // 탭으로 가면서 닫는다
            if (openRun.runtimeId) void openRemoteWorker(openRun.runtimeId, sessionId)
            else selectWorkbenchTab(sessionTab(sessionId))
          }}
          {...(openRun.runtimeId === undefined
            ? {
                onOpenRemote: (runtimeId: string, sessionId: string) => {
                  setOpenRun(null)
                  void openRemoteWorker(runtimeId, sessionId)
                }
              }
            : {})}
          // A video or an image opens in a tab, under this window: it closes, as for a session
          onOpenMedia={(path) => {
            setOpenRun(null)
            openMedia(path)
          }}
          onOpenTaskMedia={(target) => {
            setOpenRun(null)
            openTaskMedia(target)
          }}
          {...(openRun.runtimeId !== undefined ? { runtimeName: runtimeName(openRun.runtimeId) } : {})}
          onShowOlderJournal={() =>
            setJournalPagesFor((prev) => ({
              runId: openRun.runId,
              pages: (prev?.runId === openRun.runId ? prev.pages : 1) + 1
            }))
          }
          onClose={() => setOpenRun(null)}
          paired={pairedRuntimes.length > 0}
          // Audit Logs filtered to this Run (observe mode design §11): this computer's Runs only, whose records are here
          {...(openRun.runtimeId === undefined
            ? {
                onOpenAuditLogs: (focus: AuditFocus) => {
                  setOpenRun(null) // Settings opens in its place
                  setAuditRun(focus)
                  setSettingsTab('security')
                  setShowSettings(true)
                },
                // A hunk of its diff to a repair Job draft (spec W4): this computer's Runs only, as the form is local, and
                // only while sending to an agent is on (Phase 1 gate)
                ...(contextOn
                  ? {
                      onDraftRepair: (file: string, diff: string, rowIndex: number) => openRepairDraft(openRun, file, diff, rowIndex)
                    }
                  : {}),
                // A review finding on the diff fixed through its Task's repair request (Phase 3 Part 4), with sending to an
                // agent on as well; a refusal says why and offers a new Job draft, as Part 1's flow does (final review M8)
                ...(contextOn && workspaceFeatures?.agentReview === true
                  ? {
                      onFixFinding: (f: DiffFinding, path: string, names: { job: string; task: string }) =>
                        void requestRepair(
                          openRun.projectPath,
                          { task: f.taskId, finding: [f.ref], texts: { [f.ref]: f.text } },
                          { ...names, count: 1 },
                          async (key) => {
                            const ok = await confirmModal({ title: t('problems.fix.cannotTitle'), body: `${t(key)} ${t('problems.fix.offerDraft')}`, confirmLabel: t('problems.fix.draft') })
                            if (!ok) return
                            setNewRunDraft(problemsObjective([findingRow(f, openRun.projectPath, path)], openRun.projectPath))
                            setNewRunOpen(openRun.projectPath)
                          }
                        )
                    }
                  : {})
              }
            : {})}
        />
      )}
      {remoteNewRunOpen && remoteViewDoor && (
        // A new Job on the paired Runtime, in its project's own folder there (never a path on this computer); none
        // under "Unregistered folders" (remoteNewJobFolder).
        <NewRunModal
          door={remoteViewDoor}
          cwd={remoteNewRunDraft?.cwd ?? remoteNewJobFolder(remoteProjects, remoteProject)}
          initialObjective={remoteNewRunDraft?.objective}
          projectFolderBusy={remoteSnapshot?.projectFolderBusy ?? false}
          accounts={remoteAccounts}
          agentCoordinators={false}
          chatCoordinators={false}
          onClose={() => {
            setRemoteNewRunOpen(false)
            setRemoteNewRunDraft(null)
          }}
          onCreated={(runId) => {
            setRemoteNewRunOpen(false)
            setRemoteNewRunDraft(null)
            if (remoteProject) setOpenRun({ projectPath: remoteProject, runId, runtimeId: jobsRuntime })
          }}
        />
      )}
      {newRunOpen !== null && (
        <NewRunModal
          door={localDoor(window.api, newRunOpen)}
          cwd={newRunOpen}
          // 스냅숏이 이미 프로젝트별로 접혀 오므로 폴더 사실이 앉을 자리가 그것이다(view.ts).
          // 아직 안 왔으면 거짓 — 없는 것을 경고하는 것보다 낫다
          // The list is the shown project's, and the view may have gone to another since the form was opened
          projectFolderBusy={(newRunOpen === jobsProject && orchSnapshot?.projectFolderBusy) || false}
          accounts={accounts}
          agentCoordinators={agentCoordinators}
          chatCoordinators={chatCoordinators}
          initialObjective={newRunDraft ?? undefined}
          onClose={() => {
            setNewRunOpen(null)
            setNewRunDraft(null)
          }}
          onCreated={(runId) => {
            setNewRunOpen(null)
            setNewRunDraft(null)
            // 만들자마자 상세 창을 열어 Task 를 짤 수 있게 한다 — onOpenRun 이 하는 것과 같은 짝
            if (newRunOpen === jobsProject) setOpenRun({ projectPath: newRunOpen, runId })
            // The Jobs view stands on another project (jobsPin): back to this one's first
            else {
              setJobsPin(null)
              setNeedToOpen({ project: newRunOpen, runId })
            }
          }}
        />
      )}
      {paletteOpen !== null && (
        // Every action but itself, with its first chord and whether it can run now, read from the registry as this
        // render sees it. It closes before the action runs, so the action is not run behind a modal guard. The key
        // remounts the box when an action reopens it on the other list (going to a file, chosen from the actions).
        <CommandPalette
          key={paletteOpen.query}
          initialQuery={paletteOpen.query}
          projectRoot={currentProject}
          restoreTo={paletteRestoreRef.current}
          actionsChord={paletteChord('palette.open')}
          textChord={paletteChord('search.text')}
          actionIds={[...ACTIONS.map((a) => a.id), ...pluginCommands.map((c) => c.key)]}
          entries={[
            ...ACTIONS.filter((a) => a.id !== 'palette.open').flatMap((a) => {
              const state = actionRegistry.state(a.id)
              // A feature turned off in Settings > General (Phase 1 gate) is not offered, rather than offered as blocked
              if (!state.ok && state.reason === 'action.blocked.featureOff') return []
              const chord = bindingsRef.current[a.id]?.[0]
              return [{ id: a.id, title: t(a.descKey as MessageKey), chord: chord ? formatChord(chord) : undefined, blocked: state.ok ? null : state.reason }]
            }),
            // The plugins' commands, after the core actions and named by their plugin (Phase 2 step 3)
            ...pluginCommands.map((c) => {
              const state = actionRegistry.state(c.key)
              return { id: c.key, title: c.title, source: c.pluginName, blocked: state.ok ? null : state.reason }
            })
          ]}
          onRun={(id) => {
            setPaletteOpen(null)
            actionRegistry.run(id)
          }}
          onOpenFile={(path) => {
            setPaletteOpen(null)
            // The explorer's opener: an image or a video goes to the media viewer, the rest to the editor
            openProjectFile(path)
          }}
          onOpenAt={(path, at) => {
            setPaletteOpen(null)
            // A line that matched: the editor at the match, an SVG too, since its text is what matched
            openFile(path, at)
          }}
          {...(workspaceServerRoot !== null && workspaceServerSource !== null
            ? {
                // A server project as the workspace root: its Runtime finds and searches, and a row opens a server tab
                server: {
                  label: `${workspaceServerRoot.projectName} · ${workspaceServerRoot.runtimeName}`,
                  source: workspaceServerSource,
                  onOpen: (rel: string) => {
                    setPaletteOpen(null)
                    openServerFile(workspaceServerRoot, rel)
                  },
                  onOpenAt: (rel: string, at: { line: number; col: number }) => {
                    setPaletteOpen(null)
                    openServerFile(workspaceServerRoot, rel, at)
                  }
                }
              }
            : {})}
          onClose={() => setPaletteOpen(null)}
        />
      )}
      {contextPreview !== null && (
        <ContextPreview
          label={contextPreview.ref.label}
          text={contextPreview.text}
          masked={contextPreview.masked}
          cut={contextPreview.cut}
          stripped={contextPreview.stripped}
          dirty={contextPreview.dirty}
          mainOnly={contextPreview.mainOnly}
          // An agent tab's row is disabled while it shows a prompt, read as it is now (release step 7)
          sessions={contextPreview.sessions.map((s) => (s.agentTab ? { ...s, agentTab: { prompt: agentSendTargetNow(s.id)?.now === 'prompt' } } : s))}
          onAttach={attachContext}
          onClose={() => setContextPreview(null)}
        />
      )}
      {sourceJobOpen !== null && (
        <SourceJobModal
          key={sourceJobStart ? `${sourceJobOpen}|${sourceJobStart.source}|${sourceJobStart.item}` : 'jobs'}
          projectPath={sourceJobOpen}
          accounts={accounts}
          agentCoordinators={agentCoordinators}
          chatCoordinators={chatCoordinators}
          {...(sourceJobStart ? { start: sourceJobStart } : {})}
          onClose={() => {
            setSourceJobOpen(null)
            setSourceJobStart(undefined)
          }}
          onCreated={(jobId) => {
            const project = sourceJobOpen
            setSourceJobOpen(null)
            setSourceJobStart(undefined)
            // As NewRunModal's: the Job made opens at once (plan P5)
            setOpenRun({ projectPath: project, runId: jobId })
          }}
          onOpenJob={(jobId) => {
            // Only a Job the Jobs view shows can open: one it does not would close its detail at once and take the
            // window with it (4c final review I2). The Host lists the project's own Jobs; this is the second guard.
            if (orchSnapshot === null || !findRun(orchSnapshot, jobId)) return
            const project = sourceJobOpen
            setSourceJobOpen(null)
            setSourceJobStart(undefined)
            setOpenRun({ projectPath: project, runId: jobId })
          }}
        />
      )}
      {needsAnchor !== null && (
        <NeedsPopover
          items={needs}
          remotes={remoteNeeds}
          // What is listed of this computer comes through its Host: while that does not answer, it may be old
          notice={
            orchHostGate !== null
              ? t(orchHostGate.state === 'waiting' ? 'jobs.host.waiting' : 'jobs.host.unreachable')
              : hostStatus?.unresponsive
                ? t('jobs.stall.unresponsive')
                : null
          }
          anchor={needsAnchor}
          markOf={needMark}
          onOpen={openNeed}
          onMarkAll={(items) => setNeedsSeen((prev) => markNeedsSeen(prev, items, allNeeds))}
          onClose={() => setNeedsAnchor(null)}
        />
      )}
      <ConfirmHost />
      {serverConflict && (
        <ServerConflictDialog
          name={serverConflict.name}
          onChoose={(c) => {
            serverConflict.resolve(c)
            setServerConflict(null)
          }}
        />
      )}
      <PanelAsks onEditorSave={answerEditorSave} />
      {/* The first-run question. Two things gate it, and the second was measured rather than guessed:
          it sits below the CLI-missing branch above, which returns early, and it waits for an account
          to exist. A genuinely fresh profile opens with the detected-accounts modal already up, and
          this one stacked straight on top of it — two modals on the very first screen. Waiting is also
          the better question: before there is an account there are no sessions to have a default view
          for. Answering and dismissing settle it the same way — it asks once.

          A chat tab is the third gate, and the reason is that the question does not apply to one: a
          chat session has one view and no terminal to default to, so asking "터미널 or 대화?" over it
          would settle a preference the tab underneath cannot honour — and dismissing is permanent, so
          it would burn the one asking. Deferred, not dismissed: the next time a terminal tab is
          active, the question is still waiting. */}
      {firstRunAsked === false && accounts.length > 0 && (
        <FirstRunDialog
          onPick={(kind) => {
            setFirstRunAsked(true)
            setDefaultSessionKind(kind)
            void window.api.settings.setDefaultSessionKind(kind)
            void window.api.settings.markFirstRunAsked()
          }}
          onDismiss={() => {
            setFirstRunAsked(true)
            void window.api.settings.markFirstRunAsked()
          }}
        />
      )}
      <ToastHost />
    </div>
  )
}

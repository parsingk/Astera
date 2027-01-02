import { useRef, useState, type CSSProperties } from 'react'
import type { Account, RollStateEvent, SchedStateEvent, SessionInfo } from '../../../core/types'
import {
  MAX_PANES,
  clampRatio,
  computeRects,
  countLeaves,
  dropZoneOf,
  leaves,
  setRatio,
  splitBoundaries,
  type DropZone,
  type PaneLeaf,
  type PaneNode,
  type Rect
} from '../../../core/panes/tree'
import { parseGitBlameTab, parseGitDiffTab, parseKubeTab, parseRemoteMediaTab, parseTab, parseTaskMediaTab, sessionTab } from '../../../core/panes/tabId'
import { isSandboxPartition } from '../../../core/preview/guards'
import { remoteChip, remoteChipTitle } from '../lib/remotePreview'
import { mediaKindOf } from '../../../core/files/media'
import { MediaViewer } from './MediaViewer'
import { RemoteMediaViewer, TaskMediaViewer } from './RemoteMediaViewer'
import { localMediaSource } from '../lib/mediaSource'
import { KubeObjectTab, type KubeTabHost } from './kube/cluster/KubeObjectTab'
import { GitDiffTab, gitDiffTitle } from './git/GitDiffTab'
import { GitBlameTab, gitBlameTitle } from './git/GitBlameTab'
import type { GitPanelAskWanted } from '../lib/gitPanelModel'
import type { GitAgent } from '../lib/gitAgents'
import { HeldTab } from './HeldTab'
import { PluginPanelTab } from './PluginPanelTab'
import { placeOfPluginTab } from '../lib/pluginTabs'
import { useDocumentShown } from '../hooks/useDocumentShown'
import { tabLabels } from '../../../core/files/tabLabel'
import { sessionKindOf } from '../../../core/sessions/kind'
import type { RecordStatus } from '../../../core/understanding/types'
import { displayHostOf } from '../../../core/preview/url'
import { browserSlotDraw } from './browserSlot'
import type { KubeFileKind } from '../../../core/kube/types'
import { useI18n } from '../i18n/I18nProvider'
import { useAgentProfilesNaming } from '../lib/agentProfiles'
import { profileNameOf } from './agentProfilesText'
import { TerminalView } from './TerminalView'
import { SandboxWarningLine } from './SandboxWarningLine'
import { ConversationPane } from './conversation/ConversationPane'
import { RemoteTerminalView } from './RemoteTerminalView'
import { RemoteConversationPane } from './conversation/RemoteConversationPane'
import { AcpConversationPane } from './conversation/AcpConversationPane'
import type { RemoteFacts, RemoteSessionRef } from '../lib/remoteSessions'
import { acpTabEnded, acpTabNeedsYou, agentTabTitle, localAcpCall, remoteAcpCall, type AcpSessionRow, type AcpTabRef } from '../lib/acpSessions'
import { isAcpSessionId } from '../../../core/acpSessions/ids'
import type { ExternalReviewer } from '../../../core/settings/externalReviewers'
import { agentColorOf, chatSignInOf } from '../lib/agentAccounts'
import { agentBadgeKindOf } from '../lib/agentStatusBar'
import { agentTabDraw, type AgentTerminalRow, type AgentTerminalTab } from '../lib/agentTerminals'
import { AgentTerminalPane } from './AgentTerminalPane'
import { RECORD_GLYPH, RECORD_GLYPH_COLOR } from './UnderstandingIcons'
import {
  WorkbenchTabs,
  type BrowserTab,
  type PluginPanelTabInfo,
  type RecordTab,
  type FileTab,
  type WorkbenchTab
} from './WorkbenchTabs'

/** Pane grid.
 *
 *  The tree is not rendered as nested DOM — the slots are placed absolute inside the % rectangles
 *  computeRects produces, because changing a slot's DOM parent makes React unmount→remount it, which
 *  destroys the xterm instance and its scrollback. Sessions that are off screen stay mounted and are
 *  only hidden with display (existing behavior).
 *
 *  A pane holds all three kinds of tab, so each pane has an editor slot and a record slot beside the
 *  session slots. There is **one editor per pane, not one per open file** — twenty open files would
 *  otherwise mean twenty CodeMirror instances, while a pane switching between its own file tabs reuses
 *  the one editor and lets App's EditorStateCache carry undo and scroll across. */
/** A remote session tab's underline: no local account colours it, since its account is the Runtime's. An agent session's
 *  too while its registration is not known, or is gone. */
const REMOTE_TAB_COLOR = '#8a8f98'

const NONE_ASK: Record<string, 'permission' | 'question'> = {}

export function PaneGrid({
  layout,
  activePaneId,
  sessions,
  accounts,
  fileTabs,
  dirtyFileIds,
  kubeKinds,
  kubeHost,
  gitAgentsIn,
  onGitAsk,
  held,
  onRelease,
  recordTabs,
  recordStatuses,
  browserTabs,
  pluginTabs,
  pluginNonces,
  browserLoading,
  agentBusy,
  rollStates,
  schedStates,
  busy,
  draggingTabId,
  newDisabled,
  onFocusPane,
  onSetRatio,
  onDropTabIntoPane,
  onRestart,
  onOpenUrl,
  onOpenPath,
  onOpenFolder,
  mediaNonces,
  remoteMedia,
  onSelectTab,
  onCloseTab,
  onNewInGroup,
  onTabContextMenu,
  onDragTabChange,
  onDropTabInBar,
  renamingTabId,
  onRenameStart,
  onRenameEnd,
  renderEditor,
  serverFileTabs = [],
  renderServerFile = () => null,
  serverDiffTabs = [],
  renderServerDiff = () => null,
  renderRecord,
  renderBrowser,
  appTabInfo,
  renderApp,
  remoteSessions = [],
  remoteStatus = {},
  remoteReadOnly = () => false,
  runtimeName = (id) => id,
  acpSessions = [],
  acpStatus = {},
  asking = NONE_ASK,
  onOpenAcp,
  onOpenRemoteUrl,
  remoteSessionLinks,
  onAcpRow,
  onSignInAccount,
  agentTerminals = [],
  agentRegistrations = [],
  agentBodies = {},
  onAgentRow,
  agentEndErrors = {},
  onAgentEnd
}: {
  /** This computer's Host's agent terminal sessions open in tabs (S5b Task 9), each in the tab `tab.key`. */
  agentTerminals?: AgentTerminalTab[]
  /** The registered agents, for the colour of a tab that runs one. */
  agentRegistrations?: readonly ExternalReviewer[]
  /** Each one's replay and which pty main holds for it, by session id; absent until read, and nothing is mounted until
   *  then. */
  agentBodies?: Record<string, { buffer: string; gen: number }>
  /** A session's row after a resume from its tab. */
  onAgentRow?: (row: AgentTerminalRow) => void
  /** What a session's end was refused for, by session id, said in its head row while it runs (final review, Important 1). */
  agentEndErrors?: Record<string, string>
  /** End session pressed in a session's head row, after its end was refused. */
  onAgentEnd?: (tab: AgentTerminalTab) => void
  /** This computer's Host's ACP agent sessions open in tabs (S5 Task 11), each in the tab `sessionTab(ref.id)`. */
  acpSessions?: AcpTabRef[]
  /** An ACP session's status by id, from its facts; absent is unknown. */
  acpStatus?: Record<string, RemoteFacts['status']>
  /** What each session at a prompt asks, by its tab's session id (lib/needsYou.ts): its tab is marked. An agent's own
   *  terminal and chat say so themselves. */
  asking?: Record<string, 'permission' | 'question'>
  /** A session restarted from an ACP session's record, to open: on this computer's Host (null), through the folder the
   *  first one's calls go through, or on a Runtime. */
  onOpenAcp?: (row: AcpSessionRow, runtimeId: string | null, route: string) => void
  /** A web address in a paired Runtime's session, its terminal or its chat (remote preview design §7.2). */
  onOpenRemoteUrl?: (session: RemoteSessionRef, url: string, ev?: { ctrlKey: boolean; metaKey: boolean }) => void
  /** What a remote session's printed paths and sent files open by (remote render and outputs design §7.8): a resolver
   *  the Runtime answers and the openers of what it names; null for a session no registered project holds, and for a
   *  Runtime that resolves no links. An ACP agent's pane is given none. */
  remoteSessionLinks?: (session: RemoteSessionRef) => {
    resolvePath(target: string): Promise<string | null>
    onOpenFile(rel: string, at: { line?: number; col?: number }): void
    onOpenSentFile(file: string): void
  } | null
  /** A session's row after a resume from its tab, on this computer's Host. */
  onAcpRow?: (row: AcpSessionRow) => void
  /** A DeepSeek or Hermes account's sign-in tab, for the registration id a chat of it runs */
  onSignInAccount?: (registration: string) => void
  /** Sessions on paired Runtimes (Phase 9b), each in the tab `sessionTab(ref.key)`. */
  remoteSessions?: RemoteSessionRef[]
  /** A remote session's status by key, from its Runtime's facts; absent is unknown. */
  remoteStatus?: Record<string, RemoteFacts['status']>
  /** Whether this app's pairing with that Runtime is read-only. */
  remoteReadOnly?: (runtimeId: string) => boolean
  runtimeName?: (runtimeId: string) => string
  layout: PaneNode | null
  activePaneId: string | null
  sessions: SessionInfo[]
  accounts: Account[]
  /** Every open file tab, whichever pane holds it. The name hint is computed over all of them at once */
  fileTabs: FileTab[]
  dirtyFileIds: Set<string>
  /** Kubernetes kind per open file path (App's one useKubeKinds); a path with no entry is not a manifest */
  kubeKinds?: Record<string, KubeFileKind>
  /** What every cluster object tab asks of the app: its write dialog, its dirty flag and the edit asks. */
  kubeHost: KubeTabHost
  /** The agent sessions working in a Git diff tab's folder, named by its discard question (git panel design §11.2). */
  gitAgentsIn: (root: string) => GitAgent[]
  /** A blame tab's line or 파일 기록 asks the Git panel to show a commit, the uncommitted changes or a file history. */
  onGitAsk: (a: GitPanelAskWanted) => void
  /** Restored preview and cluster object tabs that have read nothing yet (spec W3): drawn as a placeholder instead of
   *  their page or their object, until onRelease. */
  held: ReadonlySet<string>
  onRelease: (tabId: string) => void
  /** Every open record tab, whichever pane holds it — same place, same reason as fileTabs. The title
   *  and the project come from this record, so a record tab from another project keeps its name and
   *  its × too. */
  recordTabs: RecordTab[]
  /** Record tab id → its current status. **Only tabs of the currently open project are in here** —
   *  that check (the tab's projectRoot against currentProject) is App's job. Same split as
   *  dirtyFileIds: the grid only looks it up. */
  recordStatuses: Record<string, RecordStatus>
  /** Every open browser (preview) tab, whichever pane holds it — same place, same reason as fileTabs. */
  browserTabs: BrowserTab[]
  /** Every open plugin panel tab (Phase 2 step 3), whichever pane holds it: its title and project come from here. */
  pluginTabs: readonly PluginPanelTabInfo[]
  /** Plugin tab id → how many times its command ran again: a tab not showing its page asks main again on a bump. */
  pluginNonces: Record<string, number>
  /** Browser tab id → the page is loading. Chip state, kept beside the tabs rather than in them. */
  browserLoading: Record<string, boolean>
  /** Session id → a script is running in its agent tab. Same shape and reason as browserLoading. */
  agentBusy: Record<string, boolean>
  rollStates: Record<string, RollStateEvent>
  schedStates: Record<string, SchedStateEvent>
  busy: Record<string, boolean>
  /** The tab id being dragged (any kind), or null. App owns it so a drag started in one pane's bar is
   *  visible to every other pane */
  draggingTabId: string | null
  newDisabled: boolean
  onFocusPane: (paneId: string) => void
  onSetRatio: (splitId: string, ratio: number) => void
  /** Dropped on a pane's body — an edge zone splits, the centre moves into that pane */
  onDropTabIntoPane: (paneId: string, zone: DropZone, tabId: string) => void
  onRestart: (s: SessionInfo) => void
  /** A URL link in a session terminal was activated — App's link rule routes it. */
  onOpenUrl: (url: string, ev: MouseEvent) => void
  /** A path a session resolved to a real file was activated — a terminal link, or a file a
   *  SendUserFile row names. App opens media in the viewer and anything else as a file tab. */
  onOpenPath: (path: string, at?: { line?: number; col?: number }) => void
  /** A folder a session terminal's link named (D2, 2026-10-14): App reveals it in its explorer or opens the system
   *  file manager. */
  onOpenFolder?: (path: string) => void
  /** Media tab id -> how many times a link to that already-open file was clicked again. A change
   *  tells its viewer to look at the file again (MediaViewer). */
  mediaNonces: Record<string, number>
  /** What a remote media tab needs of its Runtime (remote render and outputs design §7.2): its name, for the chip, and
   *  whether it can be asked for a file's facts (`remote.media-probe`). */
  remoteMedia?: { runtimeName(runtimeId: string): string; canProbe(runtimeId: string): boolean }
  /** A tab was clicked — of any kind. App activates it in the tree, which also moves the focus there */
  onSelectTab: (tabId: string) => void
  onCloseTab: (tabId: string) => void
  onNewInGroup: (paneId: string) => void
  /** Right-click on a tab — the screen coordinates are passed through as-is. App is what shows the menu */
  onTabContextMenu: (tabId: string, x: number, y: number) => void
  onDragTabChange: (tabId: string | null) => void
  /** Dropped onto a group's tab bar. insertBefore is 0..length in terms of the original indexing */
  onDropTabInBar: (paneId: string, tabId: string, insertBefore: number) => void
  /** 이름을 고치는 중인 탭 — 그대로 탭 줄로 흘려보낸다 */
  renamingTabId: string | null
  onRenameStart: (tabId: string) => void
  onRenameEnd: (tabId: string, title: string | null) => void
  /** The editor body for a pane. App owns it (and the state cache), the grid only places it */
  /** focused = 이 페인이 활성이고 그 활성 탭이 이 파일일 때. 에디터가 커서를 가져갈 시점을 정한다 —
   *  TerminalView 가 active 프롭으로 같은 일을 한다 */
  renderEditor: (paneId: string, fileTabId: string, focused: boolean) => React.ReactNode
  /** Every open server file tab (remote workspace screens design §2.5): its row's name, Runtime chip and dirty dot. */
  serverFileTabs?: ReadonlyArray<{ id: string; title: string; serverPath: string; runtimeName: string; dirty: boolean }>
  /** A server file tab's body, drawn only while active, as a record's: its editor keeps its undo history in App's
   *  editor cache, keyed by the tab id. */
  renderServerFile?: (paneId: string, tabId: string, focused: boolean) => React.ReactNode
  /** Every open server diff tab (remote workspace screens design §2.7): the file's name and path and its Runtime. */
  serverDiffTabs?: ReadonlyArray<{ id: string; title: string; path: string; runtimeName: string }>
  /** A server diff tab's body, kept mounted as a git diff tab's is; `visible` while it is the shown tab. */
  renderServerDiff?: (paneId: string, tabId: string, visible: boolean) => React.ReactNode
  /** A record tab's body. Same split as renderEditor — App builds it, the grid only places it.
   *  It is handed the **tab id**, not the record id — which project's record it is is known by the
   *  tab record, and the tab id is the key that finds it. It does not take paneId because, unlike the
   *  editor, there is no instance to keep alive per pane — there is no document state to preserve, so
   *  it is only drawn while active (see the comment on the record slot below). */
  renderRecord: (recordTabId: string) => React.ReactNode
  /** A browser tab's body. App builds it, the grid only places it. Unlike renderRecord it is drawn
   *  for every browser tab, active or not — the page inside has state to keep, so the slot follows
   *  the session-slot rule (mounted for life, hidden with display:none). */
  renderBrowser: (browserTabId: string) => React.ReactNode
  /** An app mirror tab's chip data by session, or null when neither a session nor a workspace is known
   *  for it (the tab is then skipped, as a gone session's is). */
  appTabInfo: (sessionId: string) => { title: string; running: boolean; open: boolean } | null
  /** An app mirror tab's body. Drawn only while active, the record slot rule: a JPEG keeps no state. */
  renderApp: (appTabId: string) => React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  /** A kube tab follows its object only while the window is shown too (K4): a window hidden to the tray is not seen. */
  const windowShown = useDocumentShown()
  const hostRef = useRef<HTMLDivElement>(null)
  // Preview while dragging — which zone of which pane it would land in
  const [hover, setHover] = useState<{ paneId: string; zone: DropZone } | null>(null)
  // The file tab each pane last showed. Kept across a switch to a session tab so the editor is hidden
  // rather than unmounted — remounting rebuilds the document that many times over
  const lastFileOfPane = useRef<Map<string, string>>(new Map())

  // Task 10: which of the terminal or the conversation each session tab is showing, remembered per
  // tab (core/panes/sessionView.ts holds the reducers; this owns the actual record). It lives here
  // rather than in App — the only thing it needs from outside is `lastRoll` below, and everything
  // else about the choice is local to how a session slot draws itself, the same reason
  // lastFileOfPane above is a local ref rather than App state.
  //
  // A tab starts on the terminal. There is no setting for that any more: the one that used to seed it
  // shared its two words with the session kind, and people reached for it meaning "open new sessions
  // as 대화" — so it became the default *kind* instead, and this choice is the tab bar's toggle alone.
  // A divider being dragged moves here, frame by frame, and reaches App once at the release (audit UI-1): each frame went
  // to App's setLayout, and the whole app was drawn again sixty times a second for as long as the drag lasted.
  const [dragRatio, setDragRatio] = useState<{ splitId: string; ratio: number } | null>(null)
  const shown = layout && dragRatio ? setRatio(layout, dragRatio.splitId, dragRatio.ratio) : layout
  const paneLeaves = shown ? leaves(shown) : []
  const rects: Map<string, Rect> = shown ? computeRects(shown) : new Map()
  const bounds = shown ? splitBoundaries(shown) : []
  const full = layout ? countLeaves(layout) >= MAX_PANES : false
  // Session → the group holding that session (absent means it is off screen). The tree holds tab ids,
  // so each one is read back through parseTab and only the session tabs are kept
  const paneOfSession = new Map<string, PaneLeaf>()
  const paneOfBrowser = new Map<string, PaneLeaf>()
  // Media tab id → its pane. The tree is the only list of media tabs (the id is the whole record)
  const paneOfMedia = new Map<string, PaneLeaf>()
  // Remote media tab id → its pane. The same: the id names the Runtime, the project and the file
  const paneOfRemoteMedia = new Map<string, PaneLeaf>()
  // Kube tab id → its pane. Same as media: the id names the cluster object, so the tree is the only list
  const paneOfKube = new Map<string, PaneLeaf>()
  // Plugin panel tab id → its pane. Its record (title, project) is pluginTabOf's
  const paneOfPlugin = new Map<string, PaneLeaf>()
  // Git diff tab id → its pane. Same as kube: the id names the diff, so the tree is the only list
  const paneOfGit = new Map<string, PaneLeaf>()
  const paneOfServerDiff = new Map<string, PaneLeaf>()
  for (const l of paneLeaves)
    for (const tabId of l.tabIds) {
      const ref = parseTab(tabId)
      if (ref?.kind === 'session') paneOfSession.set(ref.id, l)
      else if (ref?.kind === 'browser') paneOfBrowser.set(tabId, l)
      else if (ref?.kind === 'media') paneOfMedia.set(tabId, l)
      else if (ref?.kind === 'rmedia' || ref?.kind === 'tmedia') paneOfRemoteMedia.set(tabId, l)
      else if (ref?.kind === 'kube') paneOfKube.set(tabId, l)
      else if (ref?.kind === 'plugin') paneOfPlugin.set(tabId, l)
      else if (ref?.kind === 'git') paneOfGit.set(tabId, l)
      else if (ref?.kind === 'rdiff') paneOfServerDiff.set(tabId, l)
    }
  // Session id → session info, file tab id → file tab. Used when a group's tab ids are turned into tabs
  const sessionOf = new Map(sessions.map((s) => [s.id, s]))
  // A session started from an agent profile names it in its tab's tooltip (Agent Profiles design §8)
  const profiles = useAgentProfilesNaming(sessions.flatMap((s) => (s.agentProfileId !== undefined ? [s.agentProfileId] : [])))
  const remoteOf = new Map(remoteSessions.map((r) => [r.key, r]))
  const acpOf = new Map(acpSessions.map((a) => [a.id, a]))
  const agentOf = new Map(agentTerminals.map((a) => [a.sessionId, a]))
  const fileTabOf = new Map(fileTabs.map((f) => [f.id, f]))
  const serverFileOf = new Map(serverFileTabs.map((f) => [f.id, f]))
  const serverDiffOf = new Map(serverDiffTabs.map((f) => [f.id, f]))
  // Record tab id → that tab's record. Same shape as fileTabOf
  const recordTabOf = new Map(recordTabs.map((r) => [r.id, r]))
  // Browser tab id → that tab. Same shape as fileTabOf
  const browserTabOf = new Map(browserTabs.map((b) => [b.id, b]))
  // Plugin panel tab id → its record. Same shape as fileTabOf
  const pluginTabOf = new Map(pluginTabs.map((p) => [p.id, p]))
  // The name hint is computed **over every open file tab at once**, not per pane — two files with the
  // same name in different panes still have to be told apart
  const labels = tabLabels(fileTabs.map((f) => f.path))
  const colorOf = (accountId: string): string =>
    accounts.find((a) => a.id === accountId)?.color ?? '#888'

  // The last file of each pane, refreshed while rendering: a pane whose active tab is a file records it,
  // a pane showing a session keeps what it had. A pane that is gone, or that no longer holds that file
  // (it was closed or dragged elsewhere), forgets it — otherwise the editor would draw a closed file
  const livePanes = new Set(paneLeaves.map((l) => l.id))
  for (const paneId of [...lastFileOfPane.current.keys()])
    if (!livePanes.has(paneId)) lastFileOfPane.current.delete(paneId)
  for (const l of paneLeaves) {
    const active = parseTab(l.activeTabId)
    if (active?.kind === 'file' && fileTabOf.has(l.activeTabId)) {
      lastFileOfPane.current.set(l.id, l.activeTabId)
      continue
    }
    const kept = lastFileOfPane.current.get(l.id)
    if (kept && (!l.tabIds.includes(kept) || !fileTabOf.has(kept)))
      lastFileOfPane.current.delete(l.id)
  }

  // Clears App's draggingTabId as well as hover — if a split or a center move makes the drag
  // source's tab DOM disappear during the drop handling state flush, that tab's onDragEnd (on a
  // detached node) never reaches the delegated listener, so endDrag is not called. Left uncleared, the
  // value lingers and an external drag from outside the tab bar (an Explorer file, etc.) silently falls
  // back to this stale id when getData fails
  const endDrag = (): void => {
    setHover(null)
    onDragTabChange(null)
  }

  /** Picks the drop zone from the pointer's relative position inside the pane. At 4 panes the edge
   *  zones are not used and only center (replace) is allowed. */
  const zoneAt = (e: React.DragEvent): DropZone => {
    const r = e.currentTarget.getBoundingClientRect()
    if (full) return 'center'
    return dropZoneOf((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
  }

  return (
    <div className="panes pane-grid" ref={hostRef}>
      {/* Session slots — the same rule the browser slots' own comment below states: one per tab for
          the tab's whole life, display:none unless active, so the thing inside keeps its state
          across a tab switch. Task 10 splits that rule in two within a session's own slot, and the
          split is deliberate — do not "fix" the asymmetry into matching in either direction, both
          are wrong:
          **The terminal is always mounted, for the tab's whole life, exactly as before.** An
          unmounted xterm loses its scrollback and its size, and this feature must cost the terminal
          nothing, so it is only ever hidden by the inner .session-view wrapper's display:none, never
          unmounted — TerminalView itself is untouched.
          **The conversation pane mounts only while it is showing.** It has no scrollback to lose,
          re-opening re-reads the window it would have shown anyway, and main only follows a
          session's transcript between conversation.open and .close — mounting one ConversationPane
          per session for the tab's whole life would have every session polling its transcript once a
          second whether or not anyone ever looked.
          A chat session's slot has no terminal at all — this whole split is a terminal session's
          rule. A chat session mounts only the conversation pane. */}
      {sessions.map((s) => {
        const pane = paneOfSession.get(s.id)
        const visible = pane != null && pane.activeTabId === sessionTab(s.id)
        const rect = pane ? rects.get(pane.id) : undefined
        // A session's kind decides its pane outright, and nothing switches it afterwards: a chat
        // session is the conversation, a terminal session is the terminal. A terminal session used to
        // offer the conversation pane too, but that view had no protocol behind it — it read the
        // CLI's screen and rebuilt the questions, the choices and the model menu from the text — so
        // the same feature behaved differently depending on which way the session had been opened.
        const chat = sessionKindOf(s) === 'chat'
        return (
          <div
            key={s.id}
            className="terminal-slot"
            style={
              visible && rect
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    // The tab bar takes the top of the group rect — the slot moves down and shortens by that much
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => pane && onFocusPane(pane.id)}
          >
            {chat ? (
              <div className="session-slot-view" style={{ display: 'flex' }}>
                <ConversationPane
                  sessionId={s.id}
                  sandboxWarnings={s.sandboxed === true ? s.sandboxWarnings : undefined}
                  visible={visible}
                  exited={s.status === 'exited'}
                  active={visible && pane != null && pane.id === activePaneId}
                  rollState={rollStates[s.id] ?? null}
                  schedState={schedStates[s.id] ?? null}
                  cwd={s.cwd}
                  accountLabel={accounts.find((a) => a.id === s.accountId)?.label}
                  onOpenPath={onOpenPath}
                />
              </div>
            ) : (
              <div className="session-slot-view" style={{ display: 'flex' }}>
                <SandboxWarningLine sessionId={s.id} warnings={s.sandboxed === true ? s.sandboxWarnings : undefined} />
                <TerminalView
                  session={s}
                  onRestart={onRestart}
                  rollState={rollStates[s.id] ?? null}
                  schedState={schedStates[s.id] ?? null}
                  active={visible && pane != null && pane.id === activePaneId}
                  onOpenUrl={onOpenUrl}
                  onOpenFile={onOpenPath}
                  onOpenFolder={onOpenFolder}
                />
              </div>
            )}
          </div>
        )
      })}
      {/* Remote session slots (Phase 9b), by the session-slot rule above: a terminal stays mounted for the tab's
          whole life (its xterm holds what the stream drew), a chat mounts only while it shows (it reads its
          conversation from the Runtime on a timer, which nobody needs while it is hidden). */}
      {remoteSessions.map((r) => {
        const pane = paneOfSession.get(r.key)
        const visible = pane != null && pane.activeTabId === sessionTab(r.key)
        const rect = pane ? rects.get(pane.id) : undefined
        const readOnly = remoteReadOnly(r.runtimeId)
        const links = remoteSessionLinks?.(r) ?? null
        return (
          <div
            key={r.key}
            className="terminal-slot"
            style={
              visible && rect
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => pane && onFocusPane(pane.id)}
          >
            <div className="session-slot-view" style={{ display: 'flex' }}>
              {r.kind === 'chat' && isAcpSessionId(r.sessionId) ? (
                // A Runtime's ACP agent session: the same pane and header as one of this computer's, on its route
                visible && (
                  <AcpConversationPane
                    sessionId={r.sessionId}
                    sessionKey={r.key}
                    call={remoteAcpCall(r.runtimeId)}
                    readOnly={readOnly}
                    remote
                    onOpen={(row) => onOpenAcp?.(row, r.runtimeId, '')}
                    onOpenRemoteUrl={(url) => onOpenRemoteUrl?.(r, url)}
                  />
                )
              ) : r.kind === 'chat' ? (
                visible && <RemoteConversationPane session={r} readOnly={readOnly} onOpenRemoteUrl={(url) => onOpenRemoteUrl?.(r, url)} onOpenSentFile={links?.onOpenSentFile} />
              ) : (
                <RemoteTerminalView session={r} readOnly={readOnly} active={visible && pane != null && pane.id === activePaneId} onOpenUrl={(url, ev) => onOpenRemoteUrl?.(r, url, ev)} resolvePath={links?.resolvePath} onOpenFile={links?.onOpenFile} />
              )}
            </div>
          </div>
        )
      })}
      {/* This computer's Host's ACP agent sessions (S5 Task 11): a chat's slot rule, mounted only while it shows. Its
          commands go to the Host through main's router, checked against the folder the tab was opened through. */}
      {acpSessions.map((a) => {
        const pane = paneOfSession.get(a.id)
        const visible = pane != null && pane.activeTabId === sessionTab(a.id)
        const rect = pane ? rects.get(pane.id) : undefined
        return (
          <div
            key={a.id}
            className="terminal-slot"
            style={
              visible && rect
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => pane && onFocusPane(pane.id)}
          >
            <div className="session-slot-view" style={{ display: 'flex' }}>
              {visible && (
                <AcpConversationPane
                  sessionId={a.id}
                  call={localAcpCall(a.route)}
                  route={a.route}
                  agentName={a.agentName}
                  agentId={a.agentId}
                  schedState={schedStates[a.id] ?? null}
                  onOpen={(row) => onOpenAcp?.(row, null, a.route)}
                  onRow={onAcpRow}
                  onSignIn={chatSignInOf(a.agentId) !== null && a.registration !== undefined && onSignInAccount ? () => onSignInAccount(a.registration!) : undefined}
                />
              )}
            </div>
          </div>
        )
      })}
      {/* This computer's Host's agent terminal sessions (S5b Task 9): a terminal's slot rule, mounted for the tab's whole
          life (its xterm holds what the agent drew) once its replay was read. */}
      {agentTerminals.map((a) => {
        const pane = paneOfSession.get(a.sessionId)
        const visible = pane != null && pane.activeTabId === a.key
        const rect = pane ? rects.get(pane.id) : undefined
        return (
          <div
            key={a.key}
            className="terminal-slot"
            style={
              visible && rect
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => pane && onFocusPane(pane.id)}
          >
            <div className="session-slot-view" style={{ display: 'flex' }}>
              <AgentTerminalPane
                tab={a}
                body={agentBodies[a.sessionId]}
                active={visible && pane != null && pane.id === activePaneId}
                onOpenUrl={onOpenUrl}
                onOpenFile={onOpenPath}
                onOpenFolder={onOpenFolder}
                onRow={onAgentRow}
                endError={agentEndErrors[a.sessionId] ?? null}
                schedState={schedStates[a.sessionId] ?? null}
                rollState={rollStates[a.sessionId] ?? null}
                onEnd={onAgentEnd ? () => onAgentEnd(a) : undefined}
              />
            </div>
          </div>
        )
      })}
      {/* Browser slots — the session-slot rule: one per tab for the tab's whole life, display:none unless
          active. The page inside keeps its scroll and its state across a tab switch that way.
          The exception is the agent's tab while its script runs: it is placed and drawn like the shown
          one but made invisible, because a page Chromium is not drawing cannot be screenshotted — see
          browserSlot.ts for the whole reason */}
      {browserTabs.map((b) => {
        const pane = paneOfBrowser.get(b.id)
        const visible = pane != null && pane.activeTabId === b.id
        const rect = pane ? rects.get(pane.id) : undefined
        const draw = browserSlotDraw(b, visible, agentBusy)
        const place: CSSProperties | undefined = rect
          ? {
              display: 'flex',
              left: `${rect.x}%`,
              width: `${rect.w}%`,
              top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
              height: `calc(${rect.h}% - var(--pane-tabbar-h))`
            }
          : undefined
        return (
          <div
            key={b.id}
            className="terminal-slot"
            style={
              place && draw === 'shown'
                ? place
                : place && draw === 'drawn'
                  ? // Placed and drawn, but invisible and click-through: the tab the user is looking
                    // at is underneath and keeps every event, so nothing about their pane changes
                    // while the agent works.
                    { ...place, opacity: 0, pointerEvents: 'none' }
                  : { display: 'none' }
            }
            // pointer-events covers the mouse and nothing else. An opacity:0 <webview> is still in
            // the sequential focus order with a focusable document inside it, and BrowserPane turns a
            // focus event on the view into a pane switch — so a Tab that walked into the invisible
            // guest moved the user's pane and routed their typing into a page they cannot see. inert
            // removes hit testing, focus and the accessibility tree together, and does not affect
            // painting, so the capture still gets its frames. pointer-events stays beside it because
            // Chromium's hit testing for an out-of-process frame is not the part to rely on alone.
            inert={draw === 'drawn'}
            onMouseDown={() => pane && onFocusPane(pane.id)}
          >
            {held.has(b.id) ? <HeldTab name={b.url} onLoad={() => onRelease(b.id)} /> : renderBrowser(b.id)}
          </div>
        )
      })}
      {/* The editor slots — one per pane, siblings of the session slots and placed by the same rect
          calculation. .terminal-slot is reused deliberately: the class name says terminal but its job is
          to claim a place in the grid, and duplicating that placement under a second name would let the
          two drift apart (see the comment on the rule in styles.css) */}
      {paneLeaves.map((l) => {
        const rect = rects.get(l.id)
        const fileTabId = lastFileOfPane.current.get(l.id)
        if (!rect || !fileTabId) return null
        const visible = l.activeTabId === fileTabId
        return (
          <div
            key={`editor-${l.id}`}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(l.id)}
          >
            {renderEditor(l.id, fileTabId, l.id === activePaneId && l.activeTabId === fileTabId)}
          </div>
        )
      })}
      {/* The record detail slot — one per pane, placed by the same rect calculation as the session and
          editor slots. **Unlike the editor, this is only drawn while active.** The editor is only
          hidden, not unmounted, because unmounting would erase the CodeMirror instance and its undo
          history (lastFileOfPane) — a record detail has no state to preserve that way: the picked flow
          step is kept per-tab by App rather than by the component, so it comes right back on a fresh
          render. That is why no lastFileOfPane-style memory is kept for it. */}
      {paneLeaves.map((l) => {
        const rect = rects.get(l.id)
        // 기록이 없는 탭에는 슬롯도 두지 않는다 — 에디터 슬롯이 fileTabOf 로 거르는 것과 같다.
        // 두면 아무것도 안 든 div 가 페인 본문을 덮어 드롭 대상이 가려진다
        if (!rect || !recordTabOf.has(l.activeTabId)) return null
        return (
          <div
            key={`record-${l.id}`}
            className="terminal-slot"
            style={{
              display: 'flex',
              left: `${rect.x}%`,
              width: `${rect.w}%`,
              top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
              height: `calc(${rect.h}% - var(--pane-tabbar-h))`
            }}
            onMouseDown={() => onFocusPane(l.id)}
          >
            {renderRecord(l.activeTabId)}
          </div>
        )
      })}
      {/* A server file's slot: the record slot's rule, drawn only while active (remote workspace screens design §2.5) */}
      {paneLeaves.map((l) => {
        const rect = rects.get(l.id)
        if (!rect || !serverFileOf.has(l.activeTabId)) return null
        return (
          <div
            key={`rfile-${l.id}`}
            className="terminal-slot"
            style={{
              display: 'flex',
              left: `${rect.x}%`,
              width: `${rect.w}%`,
              top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
              height: `calc(${rect.h}% - var(--pane-tabbar-h))`
            }}
            onMouseDown={() => onFocusPane(l.id)}
          >
            {renderServerFile(l.id, l.activeTabId, l.id === activePaneId)}
          </div>
        )
      })}
      {/* The app mirror slot: the record slot's rule, drawn only while active. */}
      {paneLeaves.map((l) => {
        const rect = rects.get(l.id)
        if (!rect || parseTab(l.activeTabId)?.kind !== 'app') return null
        return (
          <div
            key={`app-${l.id}`}
            className="terminal-slot"
            style={{
              display: 'flex',
              left: `${rect.x}%`,
              width: `${rect.w}%`,
              top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
              height: `calc(${rect.h}% - var(--pane-tabbar-h))`
            }}
            onMouseDown={() => onFocusPane(l.id)}
          >
            {renderApp(l.activeTabId)}
          </div>
        )
      })}
      {/* Media viewer slots — the browser slots' rule: one per open media tab for the tab's whole
          life, display:none unless it is its pane's active tab, so a video keeps its element and its
          place across a tab switch (MediaViewer pauses it while hidden). Closing the tab drops it from
          the tree and so unmounts the slot. Rendered in tab-id order rather than pane order: dragging
          a tab to another pane must not move its node in the DOM, which would detach the <video> and
          stop it. The tab id is the whole record (tabId's mediaTab). */}
      {[...paneOfMedia.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        const path = tabId.slice('media:'.length)
        return (
          <div
            key={tabId}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            <MediaViewer source={localMediaSource(path)} active={visible} nonce={mediaNonces[tabId] ?? 0} />
          </div>
        )
      })}
      {/* Remote media slots (remote render and outputs design §7.2) — the media slots' rule: one per open tab for the
          tab's whole life, display:none unless it is its pane's active tab, in tab-id order so a drag to another pane
          does not move its node and stop the video. The tab id is the whole record (tabId's remoteMediaTab). */}
      {[...paneOfRemoteMedia.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        const target = tabId.startsWith('rmedia:') ? parseRemoteMediaTab(tabId.slice('rmedia:'.length)) : null
        // A Task's file on another computer (mobile outputs design §6)
        const task = target === null ? parseTaskMediaTab(tabId.slice('tmedia:'.length)) : null
        if (!target && !task) return null
        return (
          <div
            key={tabId}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            {target ? (
              <RemoteMediaViewer
                target={target}
                runtimeName={remoteMedia?.runtimeName(target.runtimeId) ?? target.runtimeId}
                canProbe={remoteMedia?.canProbe(target.runtimeId) === true}
                active={visible}
                nonce={mediaNonces[tabId] ?? 0}
              />
            ) : task ? (
              <TaskMediaViewer target={task} runtimeName={remoteMedia?.runtimeName(task.computer) ?? task.computer} active={visible} nonce={mediaNonces[tabId] ?? 0} />
            ) : null}
          </div>
        )
      })}
      {/* Cluster object slots (kube cluster view spec 4.6) — the media slots' rule: one per open kube tab for the tab's
          whole life, display:none unless it is its pane's active tab, in tab-id order so a drag to another pane does
          not move its node. The tab keeps what it read and its view across a switch; it watches the cluster only while
          `visible` in a shown window (K4). Closing the tab drops it from the tree, which unmounts the slot and stops its watch. */}
      {[...paneOfKube.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        const target = parseKubeTab(tabId.slice('kube:'.length))
        if (!target) return null
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        return (
          <div
            key={tabId}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            {held.has(tabId) ? (
              <HeldTab name={`${target.kind} ${target.name}`} onLoad={() => onRelease(tabId)} />
            ) : (
              <KubeObjectTab target={target} visible={visible && windowShown} tabId={tabId} host={kubeHost} />
            )}
          </div>
        )
      })}
      {/* Git diff slots (git panel design §6), the kube slots' rule: one per open git tab for the tab's whole life,
          display:none unless it is its pane's active tab, in tab-id order so a drag to another pane does not move its node.
          Not restored after a restart, so never held. */}
      {/* A server change's diff: the git diff slot's rule, kept mounted and shown while active */}
      {[...paneOfServerDiff.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        if (!serverDiffOf.has(tabId)) return null
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        return (
          <div
            key={tabId}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            {renderServerDiff(pane.id, tabId, visible && windowShown)}
          </div>
        )
      })}
      {[...paneOfGit.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        const target = parseGitDiffTab(tabId.slice('git:'.length))
        const blame = target ? null : parseGitBlameTab(tabId.slice('git:'.length))
        if (!target && !blame) return null
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        return (
          <div
            key={tabId}
            className="terminal-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            {target ? (
              <GitDiffTab target={target} visible={visible && windowShown} agents={gitAgentsIn(target.root)} />
            ) : blame ? (
              <GitBlameTab
                target={blame}
                visible={visible && windowShown}
                onCommit={(hash) => onGitAsk({ root: blame.root, kind: 'commit', hash })}
                onWorking={() => onGitAsk({ root: blame.root, kind: 'working' })}
                onHistory={() => onGitAsk({ root: blame.root, kind: 'history', path: blame.path })}
              />
            ) : null}
          </div>
        )
      })}
      {/* Plugin panel slots (Phase 2 step 3) — the kube slots' rule: one per open plugin tab for the tab's whole life,
          display:none unless it is its pane's active tab, in tab-id order so a drag to another pane does not move its node
          (a <webview> moved in the DOM reattaches, and a used token admits no second guest). The guest keeps its page
          across a switch; closing the tab unmounts the slot, which ends the guest (ADR-008 §6). */}
      {[...paneOfPlugin.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tabId, pane]) => {
        const info = pluginTabOf.get(tabId)
        if (!info) return null
        const rect = rects.get(pane.id)
        const visible = rect != null && pane.activeTabId === tabId
        return (
          <div
            key={tabId}
            className="terminal-slot plugin-slot"
            style={
              visible
                ? {
                    display: 'flex',
                    left: `${rect.x}%`,
                    width: `${rect.w}%`,
                    top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                    height: `calc(${rect.h}% - var(--pane-tabbar-h))`
                  }
                : { display: 'none' }
            }
            onMouseDown={() => onFocusPane(pane.id)}
          >
            {held.has(tabId) ? (
              <HeldTab name={info.title} onLoad={() => onRelease(tabId)} />
            ) : (
              <PluginPanelTab
                pluginId={info.pluginId}
                panelId={info.panelId}
                projectRoot={info.projectRoot}
                place={placeOfPluginTab(info)}
                title={info.title}
                nonce={pluginNonces[tabId] ?? 0}
                active={visible && pane.id === activePaneId}
                remoteBand={info.remoteBand === true}
                onFocus={() => onFocusPane(pane.id)}
              />
            )}
          </div>
        )
      })}
      {/* The pane bodies' drop targets — one per pane, whichever kind of tab that pane is showing. They
          cannot live on the slots: a session slot is display:none unless it is the active tab, so a pane
          showing a file had no target, and putting them on the editor slot as well would give one pane two
          overlapping targets. Rendered only during a drag, so nothing covers the terminal otherwise */}
      {draggingTabId != null &&
        paneLeaves.map((l) => {
          const rect = rects.get(l.id)
          if (!rect) return null
          return (
            <div
              key={`drop-${l.id}`}
              className="pane-droplayer"
              style={{
                left: `${rect.x}%`,
                width: `${rect.w}%`,
                top: `calc(${rect.y}% + var(--pane-tabbar-h))`,
                height: `calc(${rect.h}% - var(--pane-tabbar-h))`
              }}
              onDragOver={(e) => {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setHover({ paneId: l.id, zone: zoneAt(e) })
              }}
              onDragLeave={(e) => {
                // Moving into a child is not a leave
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
                setHover((cur) => (cur && cur.paneId === l.id ? null : cur))
              }}
              onDrop={(e) => {
                e.preventDefault()
                const tabId = e.dataTransfer.getData('text/plain') || draggingTabId
                const zone = zoneAt(e)
                endDrag()
                if (tabId) onDropTabIntoPane(l.id, zone, tabId)
              }}
            >
              {hover?.paneId === l.id && <div className={`pane-dropzone zone-${hover.zone}`} />}
            </div>
          )
        })}
      {/* Group tab bars — a sibling layer, not the slots' parent. Each one occupies the top
          --pane-tabbar-h of the rect and the slots are pushed down by that much (the calc above). The
          focus indication is done by the focused prop, not a CSS class — it puts the account-colored
          underline only on that group's active tab */}
      {paneLeaves.map((l) => {
        const rect = rects.get(l.id)
        if (!rect) return null
        // A pane's tab ids in order, each resolved to what it needs to draw. An id whose session or file
        // tab is gone is skipped rather than drawn empty
        const tabs = l.tabIds
          .map((tabId): WorkbenchTab | null => {
            const ref = parseTab(tabId)
            if (ref?.kind === 'session') {
              const s = sessionOf.get(ref.id)
              const g = s ? undefined : agentOf.get(ref.id)
              if (g)
                return {
                  tabId,
                  kind: 'session',
                  sessionId: g.sessionId,
                  // Named as a Claude tab is, with its agent's logo, its spinner, and a mark while it waits on the person
                  ...agentTabDraw(g),
                  color: agentColorOf(agentRegistrations, g.registration) ?? REMOTE_TAB_COLOR,
                  profileTooltip: null,
                  sandboxKind: undefined,
                  rollTooltip: null,
                  // Renamed as a Claude tab is (release step 7): the Host keeps the name
                  renamable: true
                }
              const a = s ? undefined : acpOf.get(ref.id)
              if (a)
                return {
                  tabId,
                  kind: 'session',
                  sessionId: a.id,
                  title: agentTabTitle(a),
                  logo: agentBadgeKindOf(a.agentId),
                  ...(agentBadgeKindOf(a.agentId) === 'plugin' ? { logoAgentId: a.agentId as string } : {}),
                  color: agentColorOf(agentRegistrations, a.registration) ?? REMOTE_TAB_COLOR,
                  busy: acpStatus[a.id] === 'working',
                  // Struck through only once ended: a starting session has no live agent yet
                  exited: acpTabEnded(a.lifecycle, a.alive),
                  // A card waiting on the person marks it, as an agent terminal's prompt does (release step 7)
                  needsYou: acpTabNeedsYou(a, acpStatus[a.id]),
                  profileTooltip: null,
                  sandboxKind: undefined,
                  rollTooltip: null,
                  // Renamed as a Claude tab is (release step 7): the Host keeps the name
                  renamable: true
                }
              const r = s ? undefined : remoteOf.get(ref.id)
              if (r)
                return {
                  tabId,
                  kind: 'session',
                  sessionId: r.key,
                  title: `${r.title ?? r.sessionId} · ${runtimeName(r.runtimeId)}`,
                  color: REMOTE_TAB_COLOR,
                  busy: remoteStatus[r.key] === 'working',
                  needsYou: asking[r.key] ?? null,
                  exited: isAcpSessionId(r.sessionId) ? acpTabEnded(r.lifecycle, r.alive) : !r.alive,
                  profileTooltip: null,
                  // The marker a local tab draws, from what the session's Runtime says of it (its row, refOf)
                  sandboxKind: r.sandboxed === true ? r.sandboxKind : undefined,
                  rollTooltip: null,
                  remote: true
                }
              if (!s) return null
              return {
                tabId,
                kind: 'session',
                sessionId: s.id,
                title: s.title,
                renamable: true,
                color: colorOf(s.accountId),
                busy: busy[s.id] === true,
                needsYou: asking[s.id] ?? null,
                exited: s.status === 'exited',
                profileTooltip: s.agentProfileId !== undefined ? t('agentProfiles.shown', { name: profileNameOf(profiles, s.agentProfileId) }) : null,
                sandboxKind: s.sandboxed === true ? s.sandboxKind : undefined,
                rollTooltip:
                  s.rollAccountIds && s.rollAccountIds.length > 0
                    ? t('session.tab.rollTooltip', {
                        chain: s.rollAccountIds
                          .map((id) => accounts.find((a) => a.id === id)?.label ?? id.slice(0, 6))
                          .join(' → ')
                      })
                    : null
              }
            }
            if (ref?.kind === 'record') {
              const rec = recordTabOf.get(tabId)
              if (!rec) return null
              // 상태는 살아 있는 값이라 기록에 담지 않는다. 다른 프로젝트의 탭이면 그 값이 없고,
              // 그때는 글리프 없이 이름만 그린다 — 탭이 사라지는 것보다 낫다
              const status = recordStatuses[tabId]
              return {
                tabId,
                kind: 'record',
                recordId: rec.recordId,
                title: rec.title,
                glyph: status ? RECORD_GLYPH[status] : null,
                // Spins on the tab bar too — leaving a record's tab open while waiting is a common
                // place to be. The one place that decides this is UnderstandingIcons' RECORD_GLYPH,
                // by whether the status is `generating`.
                glyphSpins: status === 'generating',
                // The colour comes from the same table too — picking it by a "needs review" set
                // would leave `failed`, which is not in that set, drawn green
                // (UnderstandingIcons' RECORD_GLYPH_COLOR)
                glyphColor: status ? RECORD_GLYPH_COLOR[status] : null
              }
            }
            if (ref?.kind === 'media') {
              const title = ref.id.split(/[\\/]/).pop() || t('media.tab.untitled')
              return { tabId, kind: 'media', path: ref.id, title, video: mediaKindOf(ref.id) === 'video' }
            }
            if (ref?.kind === 'rmedia') {
              const m = parseRemoteMediaTab(ref.id)
              if (!m) return null
              const title = m.path.split('/').pop() || t('media.tab.untitled')
              return { tabId, kind: 'media', path: m.path, title, video: mediaKindOf(m.path) === 'video', server: remoteMedia?.runtimeName(m.runtimeId) ?? m.runtimeId }
            }
            if (ref?.kind === 'tmedia') {
              const m = parseTaskMediaTab(ref.id)
              if (!m) return null
              const title = m.file.split('/').pop() || t('media.tab.untitled')
              return { tabId, kind: 'media', path: m.file, title, video: mediaKindOf(m.file) === 'video', server: remoteMedia?.runtimeName(m.computer) ?? m.computer }
            }
            if (ref?.kind === 'kube') {
              const obj = parseKubeTab(ref.id)
              if (!obj) return null
              return { tabId, kind: 'kube', title: `${obj.kind} ${obj.name}`, context: obj.context }
            }
            if (ref?.kind === 'git') {
              const target = parseGitDiffTab(ref.id)
              if (!target) {
                const blame = parseGitBlameTab(ref.id)
                if (!blame) return null
                const title = gitBlameTitle(blame, t)
                return { tabId, kind: 'git', title: title.name, side: title.side, path: blame.path, blame: true }
              }
              const title = gitDiffTitle(target, t)
              return { tabId, kind: 'git', title: title.name, side: title.side, path: target.path }
            }
            if (ref?.kind === 'plugin') {
              const info = pluginTabOf.get(tabId)
              if (!info) return null
              return { tabId, kind: 'plugin', title: info.title, pluginName: info.pluginName, ...(info.hint ? { hint: info.hint } : {}), ...(info.icon ? { icon: info.icon } : {}) }
            }
            if (ref?.kind === 'app') {
              const info = appTabInfo(ref.id)
              if (!info) return null
              return { tabId, kind: 'app', sessionId: ref.id, title: info.title, running: info.running, open: info.open }
            }
            if (ref?.kind === 'browser') {
              const b = browserTabOf.get(tabId)
              if (!b) return null
              // Passed on its own as well as folded into `loading`: an agent tab loading a page
              // ordinarily is also `loading`, and the spinner's tooltip says the agent is driving.
              const agentRunning = b.agentSessionId !== undefined && agentBusy[b.agentSessionId] === true
              return {
                tabId,
                kind: 'browser',
                url: b.url,
                title: b.title || displayHostOf(b.url) || t('preview.tab.untitled'),
                loading: browserLoading[tabId] === true || agentRunning,
                agentRunning,
                agentSessionId: b.agentSessionId,
                agentSandboxed: isSandboxPartition(b.partition),
                ...(b.remote ? { server: remoteChip(b.remote).label, serverTitle: remoteChipTitle(b.remote, t) } : {})
              }
            }
            const sd = ref?.kind === 'rdiff' ? serverDiffOf.get(tabId) : undefined
            if (sd) return { tabId, kind: 'git', title: sd.title, side: t('git.diff.side.working'), path: sd.path, server: sd.runtimeName }
            const sf = ref?.kind === 'rfile' ? serverFileOf.get(tabId) : undefined
            if (sf)
              return { tabId, kind: 'file', path: sf.serverPath, title: sf.title, hint: null, dirty: sf.dirty, server: sf.runtimeName }
            const f = ref?.kind === 'file' ? fileTabOf.get(tabId) : undefined
            if (!f) return null
            return {
              tabId,
              kind: 'file',
              path: f.path,
              title: labels.get(f.path)?.name ?? f.title,
              hint: labels.get(f.path)?.hint ?? null,
              dirty: dirtyFileIds.has(f.id),
              kubeKind: kubeKinds?.[f.path]
            }
          })
          .filter((x): x is WorkbenchTab => x != null)
        // The kind badge's own data — present only when this pane's active tab is a session, which is
        // what keeps it off a file, browser, or record tab. Computed here rather than left for
        // WorkbenchTabs to work out because parseTab is this component's own — WorkbenchTabs only
        // draws what it is handed, the same split every other per-tab field above (busy, exited,
        // rollTooltip) already follows.
        const activeSessionRef = parseTab(l.activeTabId)
        const activeSession =
          activeSessionRef?.kind === 'session'
            ? {
                kind: acpOf.has(activeSessionRef.id)
                  ? ('chat' as const)
                  : agentOf.has(activeSessionRef.id)
                    ? ('terminal' as const)
                    : (remoteOf.get(activeSessionRef.id)?.kind ?? sessionKindOf(sessionOf.get(activeSessionRef.id) ?? {}))
              }
            : null
        return (
          <div
            key={`tabbar-${l.id}`}
            className="pane-tabbar"
            style={{ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.w}%` }}
            onMouseDown={() => onFocusPane(l.id)}
          >
            <WorkbenchTabs
              tabs={tabs}
              activeTabId={l.activeTabId}
              focused={l.id === activePaneId}
              newDisabled={newDisabled}
              onSelect={onSelectTab}
              onClose={onCloseTab}
              onNew={() => onNewInGroup(l.id)}
              onContextMenu={onTabContextMenu}
              onDragTabChange={onDragTabChange}
              draggingTabId={draggingTabId}
              onDropTabInBar={(tabId, insertBefore) => onDropTabInBar(l.id, tabId, insertBefore)}
              renamingTabId={renamingTabId}
              onRenameStart={onRenameStart}
              onRenameEnd={onRenameEnd}
              activeSession={activeSession}
            />
          </div>
        )
      })}
      {bounds.map((b) => (
          <div
            key={b.splitId}
            className={`pane-resizer ${b.dir}`}
            role="separator"
            aria-orientation={b.dir === 'row' ? 'vertical' : 'horizontal'}
            style={
              b.dir === 'row'
                ? { left: `${b.rect.x}%`, top: `${b.rect.y}%`, height: `${b.rect.h}%` }
                : { top: `${b.rect.y}%`, left: `${b.rect.x}%`, width: `${b.rect.w}%` }
            }
            onPointerDown={(e) => {
              e.preventDefault()
              const host = hostRef.current
              if (!host) return
              // Only this pointer moves and ends the drag (audit UI-4), as the sidebar's resizer does.
              const startId = e.pointerId
              const hostRect = host.getBoundingClientRect()
              // Converts the sub-area this split divides (area, in %) into px so the ratio is taken within
              // that area. A nested split divides only the area its parent gave it, not the whole screen
              const areaPx =
                b.dir === 'row'
                  ? {
                      start: hostRect.left + (hostRect.width * b.area.x) / 100,
                      size: (hostRect.width * b.area.w) / 100
                    }
                  : {
                      start: hostRect.top + (hostRect.height * b.area.y) / 100,
                      size: (hostRect.height * b.area.h) / 100
                    }
              let rafId = 0
              let latest = 0
              let moved = false
              const ratioNow = (): number => clampRatio((latest - areaPx.start) / areaPx.size, areaPx.size)
              const apply = (): void => {
                rafId = 0
                moved = true
                setDragRatio({ splitId: b.splitId, ratio: ratioNow() })
              }
              const onMove = (ev: PointerEvent): void => {
                if (ev.pointerId !== startId) return
                // A move with no button held means the release never arrived (it can go missing while an app
                // or agent tab is on screen): the drag ends there, as the sidebar's resizer does.
                if ((ev.buttons & 1) === 0) return onUp(ev)
                latest = b.dir === 'row' ? ev.clientX : ev.clientY
                if (!rafId) rafId = requestAnimationFrame(apply)
              }
              const onUp = (ev: PointerEvent): void => {
                if (ev.pointerId !== startId) return
                // The last move is applied, not dropped (audit UI-4): the drag ends where it was let go, and App hears it once.
                if (rafId) cancelAnimationFrame(rafId)
                if (moved || rafId) onSetRatio(b.splitId, ratioNow())
                rafId = 0
                setDragRatio(null)
                window.removeEventListener('pointermove', onMove)
                window.removeEventListener('pointerup', onUp)
                window.removeEventListener('pointercancel', onUp)
                document.body.classList.remove('resizing')
              }
              document.body.classList.add('resizing')
              window.addEventListener('pointermove', onMove)
              window.addEventListener('pointerup', onUp)
              window.addEventListener('pointercancel', onUp)
            }}
          />
        ))}
    </div>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RunStatus, TerminalBuffer } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { RunPanel } from './RunPanel'
import { RunOutputs } from './RunOutputs'
import type { RunOutputs as RunOutputFiles } from '../../../core/remote/outputs'
import { RunTabStrip } from './RunTabStrip'
import { RunToolRail } from './RunToolRail'
import { TerminalBody } from './TerminalBody'
import { ProblemsPanel } from './ProblemsPanel'
import { TestsPanel } from './TestsPanel'
import type { TestRunResult } from '../../../core/tests/model'
import { problemCounts, type Diagnostic } from '../../../core/problems/diagnostic'
import { FileIcon } from './FileIcon'
import { KubeLogPanel } from './kube/KubeLogPanel'
import { KubeSegments, type KubeSegment } from './kube/KubeSegments'
import { kubeCommandText, kubeFailureCount } from './kube/kubeLogView'
import type { KubeLogEntry } from '../hooks/useKubeOps'
import { logTabShowsContainer, type KubeLogTab } from '../lib/kubeLogTabs'
import { shellTabShowsContainer, type KubeShellTab } from '../lib/kubeShellTabs'
import { serverShellLabel, type ServerShellTab } from '../lib/serverShellTabs'
import { useServerLink } from '../lib/serverLinks'
import { ChevronDown, Delete, Plus, Search, X } from 'lucide-react'
import { AgentBadge } from './ProviderBadge'
import { isTerminalPreset } from '../../../core/agents/detect'
import { DECLARED_AGENT_KEY } from '../../../core/agents/declaredKey'
import { localRunSource, type RunConsoleSource } from '../lib/runConsoleSource'
import { ServerShellBanner, type ServerShellBannerState } from './ServerShellBanner'


/**
 * Bottom panel. The Run tab and the project terminals share this one panel through tabs.
 * The tab strip, collapse and clear chrome are owned only here; the bodies (RunPanel,
 * TerminalBody) draw nothing but xterm.
 * The Run tab's body is a tool rail on the left and, to its right, a strip of run tabs over the selected
 * run's console. Every run has its own RunPanel, and the ones not selected stay mounted under
 * display:none — the same approach as the session tabs (TerminalView) and the terminal tabs below — so
 * their scrollback and their find state survive switching tabs.
 */
export function BottomPanel({
  runAvailable = true,
  runs,
  configIds,
  selectedRunId,
  onSelectRun,
  onStopRun,
  onRerun,
  onDismissRun,
  onOpenFile,
  onOpenFolder,
  onOpenUrl,
  serverRun,
  onOpenPreview,
  onSendRunLog,
  contextEnabled,
  problemsEnabled,
  problemsRoot,
  problems,
  onOpenProblem,
  problemActions,
  problemsServer,
  problemsLanguageServers,
  onRefreshProblems,
  testsEnabled,
  testResults,
  onOpenTest,
  onRerunTests,
  testsRerunOff,
  terminals,
  terminalCwd,
  activeTab,
  onSelectTab,
  onNewTerminal,
  onCloseTerminal,
  onCollapse,
  kubeLog = [],
  onKubeRerun,
  onKubeCancel,
  onKubeClear,
  kubeAvailable,
  kubeSegment,
  onKubeSegment,
  kubeCluster,
  kubeForwardCount,
  kubeForward,
  gitAvailable,
  gitHost,
  logTabs,
  onCloseLogTab,
  logHost,
  shellTabs,
  onCloseShellTab,
  shellHost,
  onShellAction,
  serverShellTabs = [],
  serverShellHost,
  onCloseServerShellTab,
  newTerminalMenu = null
}: {
  /** Whether to draw the Run tab. false when no project is set (the panel opened from home) — run
   *  configurations are per project, there is nothing to run at home, and an empty Run tab looks broken.
   *  Defaults to true so existing callers with a project are unchanged. */
  runAvailable?: boolean
  /** This project's runs, finished ones included, in seat order */
  runs: RunStatus[]
  /** ids of the project's configurations as the toolbar knows them — the rail disables ↻ for a run whose
   *  id is not among them */
  configIds: readonly string[]
  selectedRunId: string | null
  onSelectRun: (runId: string) => void
  onStopRun: (runId: string) => void
  /** Start that configuration again — the rail's ↻ */
  onRerun: (configId: string) => void
  /** Drop a finished run — the tab's ✕. Only ever offered on a finished run, so a live run cannot be lost here. */
  onDismissRun: (runId: string) => void
  /** A path link in a console or a terminal was activated — App opens the file at that line, or a
   *  media file in the viewer */
  onOpenFile: (path: string, at: { line?: number; col?: number }) => void
  /** A folder a project terminal's link named (D2, 2026-10-14); the run console links files only. */
  onOpenFolder?: (path: string) => void
  /** A URL link in a console or a terminal was activated — App's link rule routes it. */
  onOpenUrl: (url: string, ev: MouseEvent) => void
  /** The Run tab shows a server project's runs (server runs design §5.8): each console reads its run through `source`,
   *  a run another computer started is marked, and a read-only pairing or a server out of reach turns the actions off
   *  with the line that says why. Absent, the runs are this computer's. */
  serverRun?: {
    source(runId: string): RunConsoleSource
    byOther(runId: string): boolean
    offline: boolean
    /** What the console of a run at work says while the server is out of reach: what it shows is what was heard last. */
    lost: ServerShellBannerState | null
    onReconnect: () => void
    readOnly: boolean
    /** A path link in a server run's console, relative to its project root (a terminal's links stay `onOpenFile`). */
    onOpenFile: (rel: string, at: { line?: number; col?: number }) => void
    /** A URL link in a server run's console. */
    onOpenUrl: (url: string, ev: MouseEvent) => void
    /** The videos and images a finished run made, and whether they may be unfinished (remote render and outputs
     *  design §7.4); null while it runs and when it made none. Listed under its console. */
    outputs(runId: string): { outputs: RunOutputFiles; incomplete: boolean } | null
    /** Open one of them in a tab, and download one: the file's path from the project's root. */
    onOpenOutput: (rel: string) => void
    onDownloadOutput: (rel: string) => void
  }
  /** Open a running server's address in a preview tab — the run tab's globe button. */
  onOpenPreview: (url: string) => void
  /** The rail's send-to-agent for a run (spec W4): App opens the context preview from what its console holds. */
  onSendRunLog: (runId: string) => void
  /** Sending to an agent is turned on in Settings > General (Phase 1 gate); off, the rail has no send button. */
  contextEnabled: boolean
  /** The Problems tab (spec W5): whether it is turned on in Settings > General, the explorer's project, its problems
   *  (null when they could not be read), and what a row and the refresh button do. */
  problemsEnabled: boolean
  problemsRoot: string | null
  problems: Diagnostic[] | null | undefined
  onOpenProblem: (path: string, line?: number, column?: number) => void
  onRefreshProblems: () => void
  /** Sending chosen problems to an agent and fixing them (Phase 3 Part 1); absent with the bridge off. */
  problemActions?: React.ComponentProps<typeof ProblemsPanel>['actions']
  /** A server project's problems (server language servers design §5.5): whose they are, and why there are none. */
  problemsServer?: React.ComponentProps<typeof ProblemsPanel>['server']
  /** This computer's language servers' switch, for the Problems tab's line. */
  problemsLanguageServers?: boolean
  /** The Tests tab (Phase 3 Part 2): turned on in Settings > General, the project's results (undefined while asked),
   *  where a case opens, and a rerun of a configuration, whole or only its failures. */
  testsEnabled: boolean
  testResults: TestRunResult[] | undefined
  onOpenTest: (path: string, line?: number) => void
  onRerunTests: (configId: string, failuresOnly: boolean) => void
  /** Why the Tests tab's reruns are off (a server project paired read-only, or out of reach); null when they are on. */
  testsRerunOff?: string | null
  terminals: TerminalBuffer[]
  /** The folder the terminals were opened in — a relative path link in one resolves against it */
  terminalCwd: string | null
  activeTab: string
  onSelectTab: (tab: string) => void
  onNewTerminal: () => void
  onCloseTerminal: (id: string) => void
  onCollapse: () => void
  /** The session's Kubernetes operations, shown in the Kubernetes tab's Operation log segment. */
  kubeLog?: KubeLogEntry[]
  onKubeRerun?: (id: string) => void
  onKubeCancel?: (id: string) => void
  onKubeClear?: () => void
  /** Whether to draw the Kubernetes tab: kubectl is found, or the log has entries to show (spec 4.1, 4.12). */
  kubeAvailable: boolean
  /** The Kubernetes tab's segment: the cluster view, the port forwards or the operation log. */
  kubeSegment: KubeSegment
  onKubeSegment: (s: KubeSegment) => void
  /** The Cluster segment's body, given the segmented switch to put first in its toolbar row (spec 4.2). App owns the
   *  view's state, so it builds this (or the kubectl-missing notice). */
  kubeCluster: (switcher: React.ReactNode) => React.ReactNode
  /** The Port forwarding segment's count and body, built by App, which owns the forwards. */
  kubeForwardCount: number
  kubeForward: (switcher: React.ReactNode) => React.ReactNode
  /** Whether to draw the Git tab: git is installed (git panel design §2). */
  gitAvailable: boolean
  /** The Git panel's own element: App renders the panel into it (a portal), so a tab switch or a collapse keeps its
   *  selection, scroll and history pages; the body only holds it while drawn. */
  gitHost: HTMLElement
  /** Pods' logs tabs, after the Kubernetes tab (spec 4.8). App keeps each one's view mounted in an element of its own
   *  (`logHost`) for the tab's life, so collapsing this panel does not stop its kubectl; the tab's body holds that
   *  element while the panel is open. */
  logTabs: KubeLogTab[]
  onCloseLogTab: (id: string) => void
  logHost: (id: string) => HTMLElement
  /** Shells into containers, after the logs tabs (spec 4.8), kept the same way: App holds each KubeShellView in the
   *  element `shellHost` gives. `onShellAction` is the header's find and clear for the shown shell tab. */
  shellTabs: KubeShellTab[]
  onCloseShellTab: (id: string) => void
  shellHost: (id: string) => HTMLElement
  onShellAction: (id: string, what: 'clear' | 'find') => void
  /** Terminals on paired servers (server terminal design 1.3), after the Kubernetes shells, kept the same way: App holds
   *  each one's view in the element `serverShellHost` gives. */
  serverShellTabs?: ServerShellTab[]
  serverShellHost?: (key: string) => HTMLElement
  onCloseServerShellTab?: (key: string) => void
  /** With a server project in view, + opens this menu: the server first (disabled with `off`, why it cannot open), then
   *  this computer. Null: + opens a local terminal at once, as it always has. */
  newTerminalMenu?: NewTerminalMenu | null
}): React.JSX.Element {
  const { t } = useI18n()
  /** Why a server run's ▶, stop and ✕ are off: the server out of reach first (it is why nothing answers now), then a
   *  read-only pairing. */
  const runActionsOff = serverRun === undefined ? null : serverRun.offline ? t('serverRun.offline') : serverRun.readOnly ? t('serverRun.readOnly') : null
  /** Where the + menu is open, under the button: fixed, as the tab list scrolls sideways and would clip it. */
  const [menuAt, setMenuAt] = useState<{ left: number; top: number } | null>(null)
  const menuOpen = menuAt !== null
  const setMenuOpen = (open: boolean): void => {
    const r = open ? menuRef.current?.getBoundingClientRect() : undefined
    setMenuAt(r === undefined ? null : { left: r.left, top: r.bottom + 4 })
  }
  const menuRef = useRef<HTMLSpanElement>(null)
  // The menu closes on a click outside it or Escape
  useEffect(() => {
    if (!menuOpen) return
    const away = (e: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [menuOpen])
  useEffect(() => {
    if (newTerminalMenu === null) setMenuOpen(false)
  }, [newTerminalMenu === null])
  // Clear means emptying a body's xterm — bump a per-body counter (a runId or a terminal id) and let the
  // body clear itself. Scroll-to-end works the same way for runs.
  const [clearNonces, setClearNonces] = useState<Record<string, number>>({})
  const [scrollNonces, setScrollNonces] = useState<Record<string, number>>({})
  const bump = (set: typeof setClearNonces, key: string): void =>
    set((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }))
  // The find bar is per run, so switching tabs shows that run's search
  const [findOpen, setFindOpen] = useState<Record<string, boolean>>({})

  // One clock for the whole panel, ticking only while something is still alive. Finished runs are
  // computed from their own exitedAt, so the tick never changes their text.
  const anyRunning = runs.some((r) => r.status !== 'exited')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!anyRunning) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [anyRunning])

  // A tab focused off the end of the strip (the strip scrolls sideways) would stay out of sight: bring the shown one in.
  const tabListRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    tabListRef.current?.querySelector(`[data-tab-id="${CSS.escape(activeTab)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeTab])

  const kubeFailures = kubeFailureCount(kubeLog)
  /** The Problems tab counts what needs a look: errors and warnings, not notes. */
  const problemTally = problemCounts(problems ?? [])
  const problemsShown = problemTally.error + problemTally.warning
  /** Failing cases of this run's own results, for the Tests tab's badge: a stale or unread one counts none. */
  const testsFailing = (testResults ?? []).reduce((n, r) => (r.stale || (r.outcome !== 'failed' && r.outcome !== 'passed') ? n : n + r.counts.failed + r.counts.errored), 0)
  const selectedRun = runs.find((r) => r.runId === selectedRunId) ?? null
  // The tab's own Enter/Space. A tab that holds a ✕ cannot be a <button> (no button inside a button),
  // so it is a span and keyboard access is wired by hand. A key that bubbled up from the nested ✕ has
  // already been handled by that button and is left alone — otherwise Space on a focused ✕ would both
  // select and close.
  const tabKeyDown =
    (tab: string) =>
    (e: React.KeyboardEvent): void => {
      if (e.target !== e.currentTarget) return
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onSelectTab(tab)
    }
  return (
    <div className="run-panel">
      <div className="bottom-tabs">
        <span className="bottom-tab-list" ref={tabListRef}>
          {runAvailable && (
            <span
              role="tab"
              data-tab-id="run"
              aria-selected={activeTab === 'run'}
              tabIndex={0}
              className={activeTab === 'run' ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab('run')}
              onKeyDown={tabKeyDown('run')}
            >
              {anyRunning && <span className="run-live-dot" />}
              {t('run.panel.tab')}
            </span>
          )}
          {(runAvailable || problemsServer !== undefined) && problemsEnabled && (
            // The project's problems (spec W5), beside its runs: both are the project's, and both need one
            <span
              role="tab"
              data-tab-id="problems"
              aria-selected={activeTab === 'problems'}
              tabIndex={0}
              className={activeTab === 'problems' ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab('problems')}
              onKeyDown={tabKeyDown('problems')}
            >
              {t('problems.tab')}
              {problemsShown > 0 && (
                <span
                  className={`bottom-tab-badge${problemTally.error === 0 ? ' quiet' : ''}`}
                  title={t('problems.tabCount', { errors: problemTally.error, warnings: problemTally.warning })}
                  aria-label={t('problems.tabCount', { errors: problemTally.error, warnings: problemTally.warning })}
                >
                  {problemsShown}
                </span>
              )}
            </span>
          )}
          {runAvailable && testsEnabled && (
            // The project's tests (Phase 3 Part 2), beside its problems: both read its runs
            <span
              role="tab"
              data-tab-id="tests"
              aria-selected={activeTab === 'tests'}
              tabIndex={0}
              className={activeTab === 'tests' ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab('tests')}
              onKeyDown={tabKeyDown('tests')}
            >
              {t('tests.tab')}
              {testsFailing > 0 && <span className="bottom-tab-badge">{testsFailing}</span>}
            </span>
          )}
          {kubeAvailable && (
            <span
              role="tab"
              data-tab-id="kube"
              aria-selected={activeTab === 'kube'}
              tabIndex={0}
              className={activeTab === 'kube' ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab('kube')}
              onKeyDown={tabKeyDown('kube')}
            >
              <FileIcon id="kubernetes" tone="blue" />
              {t('kube.log.tab')}
              {kubeFailures > 0 && (
                <span className="bottom-tab-badge" title={t('kube.log.tabFailures', { count: kubeFailures })} aria-label={t('kube.log.tabFailures', { count: kubeFailures })}>
                  {kubeFailures}
                </span>
              )}
            </span>
          )}
          {gitAvailable && (
            <span
              role="tab"
              data-tab-id="git"
              aria-selected={activeTab === 'git'}
              tabIndex={0}
              className={activeTab === 'git' ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab('git')}
              onKeyDown={tabKeyDown('git')}
            >
              {t('git.tab')}
            </span>
          )}
          {logTabs.map((tab) => (
            <span
              key={tab.id}
              role="tab"
              data-tab-id={tab.id}
              aria-selected={activeTab === tab.id}
              tabIndex={0}
              className={activeTab === tab.id ? 'bottom-tab on' : 'bottom-tab'}
              // Two tabs of one Pod read the same: where each reads from tells them apart.
              title={`${[tab.ref.context, tab.ref.namespace].filter((s) => s !== null).join(' / ')} · ${t('kube.logs.container')} ${tab.container}`}
              onClick={() => onSelectTab(tab.id)}
              onKeyDown={tabKeyDown(tab.id)}
            >
              {logTabShowsContainer(logTabs, tab)
                ? t('kube.logs.tabContainer', { pod: tab.ref.name, container: tab.container })
                : t('kube.logs.tab', { pod: tab.ref.name })}
              <button
                className="bottom-tab-close"
                aria-label={t('kube.logs.closeTab')}
                title={t('kube.logs.closeTab')}
                onClick={(e) => {
                  e.stopPropagation() // keeps close from also selecting the tab it closes
                  onCloseLogTab(tab.id)
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {shellTabs.map((tab) => (
            <span
              key={tab.id}
              role="tab"
              data-tab-id={tab.id}
              aria-selected={activeTab === tab.id}
              tabIndex={0}
              className={'bottom-tab' + (activeTab === tab.id ? ' on' : '') + (tab.ended ? ' ended' : '')}
              // Two tabs of one Pod read the same: where each reads from tells them apart.
              title={`${[tab.ref.context, tab.ref.namespace].filter((s) => s !== null).join(' / ')} · ${t('kube.logs.container')} ${tab.container}`}
              onClick={() => onSelectTab(tab.id)}
              onKeyDown={tabKeyDown(tab.id)}
            >
              {shellTabShowsContainer(shellTabs, tab)
                ? t('kube.shell.tabContainer', { pod: tab.ref.name, container: tab.container })
                : t('kube.shell.tab', { pod: tab.ref.name })}
              <button
                className="bottom-tab-close"
                aria-label={t('kube.shell.closeTab')}
                title={t('kube.shell.closeTab')}
                onClick={(e) => {
                  e.stopPropagation() // keeps close from also selecting the tab it closes
                  onCloseShellTab(tab.id)
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {terminals.map((term, i) => (
            <span
              key={term.id}
              role="tab"
              data-tab-id={term.id}
              aria-selected={activeTab === term.id}
              tabIndex={0}
              className={activeTab === term.id ? 'bottom-tab on' : 'bottom-tab'}
              onClick={() => onSelectTab(term.id)}
              onKeyDown={tabKeyDown(term.id)}
            >
              {/* The number in the label is the display order in the current list — creation order is not remembered. A
                  labelled one is a DeepSeek or Hermes account's sign-in tab (agentAccounts.signInTerminal, the only one that
                  names a terminal), named after the account, with the logo of the agent it is badged with: a preset's, or a
                  declared agent's by its key */}
              {term.label !== undefined ? (
                <>
                  {isTerminalPreset(term.badge) ? (
                    <AgentBadge kind={term.badge} />
                  ) : (
                    term.badge !== undefined && DECLARED_AGENT_KEY.test(term.badge) && <AgentBadge kind="plugin" agentId={term.badge} />
                  )}
                  {t('terminal.signInTab', { account: term.label })}
                </>
              ) : (
                t('terminal.tab.label', { n: i + 1 })
              )}
              <button
                className="bottom-tab-close"
                aria-label={t('terminal.tab.close')}
                title={t('terminal.tab.close')}
                onClick={(e) => {
                  e.stopPropagation() // keeps close from misfiring the tab selection
                  onCloseTerminal(term.id)
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {serverShellTabs.map((tab) => (
            <span
              key={tab.key}
              role="tab"
              data-tab-id={tab.key}
              aria-selected={activeTab === tab.key}
              tabIndex={0}
              className={'bottom-tab server-shell-tab' + (activeTab === tab.key ? ' on' : '') + (tab.ended !== null ? ' ended' : '')}
              onClick={() => onSelectTab(tab.key)}
              onKeyDown={tabKeyDown(tab.key)}
            >
              <ServerShellDot runtimeId={tab.runtimeId} ended={tab.ended !== null} />
              {serverShellLabel(serverShellTabs, tab)}
              <span className="server-shell-chip">{tab.serverName}</span>
              {tab.ended !== null && <span className="server-shell-ended">· {t('serverTerminal.tab.ended')}</span>}
              <button
                className="bottom-tab-close"
                aria-label={t('terminal.tab.close')}
                title={t('terminal.tab.close')}
                onClick={(e) => {
                  e.stopPropagation() // keeps close from also selecting the tab it closes
                  onCloseServerShellTab?.(tab.key)
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          {newTerminalMenu === null ? (
            <button
              className="bottom-tab-new"
              aria-label={t('terminal.tab.new')}
              title={t('terminal.tab.new')}
              onClick={onNewTerminal}
            >
              <Plus size={13} />
            </button>
          ) : (
            <span className="new-terminal-menu-anchor" ref={menuRef}>
              <button
                className="bottom-tab-new"
                aria-label={t('terminal.tab.new')}
                title={t('terminal.tab.new')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(!menuOpen)}
              >
                <Plus size={13} />
              </button>
              <span className="new-terminal-menu" role="menu" hidden={!menuOpen} style={menuAt ?? undefined}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={newTerminalMenu.off !== null}
                  onClick={() => {
                    setMenuOpen(false)
                    newTerminalMenu.onServer()
                  }}
                >
                  {newTerminalMenu.serverLabel}
                  <span className="new-terminal-menu-sub">{newTerminalMenu.off ?? newTerminalMenu.serverSub}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    newTerminalMenu.onLocal()
                  }}
                >
                  {t('serverTerminal.menu.local')}
                </button>
              </span>
            </span>
          )}
        </span>
        <span className="run-panel-actions">
          {/* On the Run tab, stop and clear live in the rail beside the console; the header keeps them
              for terminal tabs, which have no rail. A logs tab clears from its own toolbar. */}
          {terminals.some((term) => term.id === activeTab) && (
            <button className="run-panel-btn" title={t('run.panel.clear')} onClick={() => bump(setClearNonces, activeTab)}>
              <Delete size={12} />
            </button>
          )}
          {shellTabs.some((tab) => tab.id === activeTab) && (
            <>
              <button className="run-panel-btn" title={t('kube.shell.find')} aria-label={t('kube.shell.find')} onClick={() => onShellAction(activeTab, 'find')}>
                <Search size={12} />
              </button>
              <button className="run-panel-btn" title={t('run.panel.clear')} aria-label={t('run.panel.clear')} onClick={() => onShellAction(activeTab, 'clear')}>
                <Delete size={12} />
              </button>
            </>
          )}
          <button className="run-panel-btn" title={t('run.panel.collapse')} onClick={onCollapse}>
            <ChevronDown size={12} />
          </button>
        </span>
      </div>
      <div className="bottom-bodies">
        {/* runAvailable gates the **mount itself**. Hidden tabs are kept alive with display:none elsewhere
            in this panel (below), but every RunPanel calls run.output for its run on mount, and with no
            project there is no run to ask about. */}
        {runAvailable && (
          <div className="bottom-body run-body" style={{ display: activeTab === 'run' ? 'flex' : 'none' }}>
            <RunToolRail
              run={selectedRun}
              rerunGone={!!selectedRun && !configIds.includes(selectedRun.configId)}
              findOpen={!!(selectedRunId && findOpen[selectedRunId])}
              onRerun={onRerun}
              onStop={onStopRun}
              onScrollToEnd={() => selectedRunId && bump(setScrollNonces, selectedRunId)}
              onClear={() => selectedRunId && bump(setClearNonces, selectedRunId)}
              onToggleFind={() => selectedRunId && setFindOpen((prev) => ({ ...prev, [selectedRunId]: !prev[selectedRunId] }))}
              onSendToAgent={contextEnabled && serverRun === undefined ? onSendRunLog : undefined}
              actionsOff={runActionsOff}
            />
            <div className="run-main">
              <RunTabStrip
                runs={runs}
                selectedId={selectedRunId}
                now={now}
                onSelect={onSelectRun}
                onDismiss={onDismissRun}
                onOpenPreview={onOpenPreview}
                {...(serverRun !== undefined ? { byOther: serverRun.byOther, actionsOff: runActionsOff } : {})}
              />
              <div className="run-consoles">
                {runs.map((r) => (
                  <div
                    key={r.runId}
                    className="run-console"
                    style={{ display: r.runId === selectedRunId ? 'flex' : 'none' }}
                  >
                    <RunPanel
                      runId={r.runId}
                      source={serverRun !== undefined ? serverRun.source(r.runId) : localRunSource(r.runId)}
                      clearNonce={clearNonces[r.runId] ?? 0}
                      scrollToEndNonce={scrollNonces[r.runId] ?? 0}
                      findOpen={!!findOpen[r.runId]}
                      onFindOpenChange={(open) => setFindOpen((prev) => ({ ...prev, [r.runId]: open }))}
                      onOpenFile={serverRun?.onOpenFile ?? onOpenFile}
                      onOpenUrl={serverRun?.onOpenUrl ?? onOpenUrl}
                    />
                    {serverRun !== undefined && (() => {
                      // What a finished remote run made, under its console (remote render and outputs design §7.4)
                      const o = serverRun.outputs(r.runId)
                      return o === null ? null : <RunOutputs outputs={o.outputs} incomplete={o.incomplete} onOpen={serverRun.onOpenOutput} onDownload={serverRun.onDownloadOutput} />
                    })()}
                    {serverRun !== undefined && serverRun.lost !== null && r.status !== 'exited' && (
                      <div className="remote-session-banners">
                        <ServerShellBanner state={serverRun.lost} onReconnect={serverRun.onReconnect} onReopen={serverRun.onReconnect} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {/* Inactive tabs stay mounted with display:none (see the comment above) — as a result, when a
            terminal tab is first mounted while inactive, TerminalBody's initial fit.fit() runs against a
            0×0 host and xterm stays at the default 80×24 (the PTY is 120×30). Output that arrives while
            hidden wraps at that width, but opening the tab makes the ResizeObserver refit and corrects it
            — cosmetic and self-correcting. The same applies to a RunPanel mounted for a tab that is not
            selected. */}
        {(runAvailable || problemsServer !== undefined) && problemsEnabled && (
          <div className="bottom-body problems-body" style={{ display: activeTab === 'problems' ? 'flex' : 'none' }}>
            <ProblemsPanel
              projectRoot={problemsRoot}
              problems={problems}
              onOpen={onOpenProblem}
              onRefresh={onRefreshProblems}
              actions={problemActions}
              server={problemsServer}
              languageServers={problemsLanguageServers}
            />
          </div>
        )}
        {runAvailable && testsEnabled && (
          <div className="bottom-body tests-body" style={{ display: activeTab === 'tests' ? 'flex' : 'none' }}>
            <TestsPanel results={testResults} onOpen={onOpenTest} onRerun={onRerunTests} rerunOff={testsRerunOff} />
          </div>
        )}
        {kubeAvailable && (
          <div className="bottom-body kube-body" style={{ display: activeTab === 'kube' ? 'flex' : 'none' }}>
            <KubeSegments
              segment={kubeSegment}
              onSegment={onKubeSegment}
              logCount={kubeLog.length}
              cluster={kubeCluster}
              forwardCount={kubeForwardCount}
              forward={kubeForward}
              log={
                <KubeLogPanel
                  log={kubeLog}
                  onRerun={(id) => onKubeRerun?.(id)}
                  onCancel={(id) => onKubeCancel?.(id)}
                  onCopy={(id) => {
                    const e = kubeLog.find((x) => x.id === id)
                    if (e) window.api.clipboard.writeText(e.commandLines.map((a) => kubeCommandText(a, window.api.platform)).join(String.fromCharCode(10)))
                  }}
                  onClear={() => onKubeClear?.()}
                  onOpenFile={(path) => onOpenFile(path, {})}
                />
              }
            />
          </div>
        )}
        {gitAvailable && <HostedBody host={gitHost} shown={activeTab === 'git'} className="git-body" />}
        {logTabs.map((tab) => (
          <HostedBody key={tab.id} host={logHost(tab.id)} shown={activeTab === tab.id} />
        ))}
        {shellTabs.map((tab) => (
          <HostedBody key={tab.id} host={shellHost(tab.id)} shown={activeTab === tab.id} />
        ))}
        {serverShellHost !== undefined &&
          serverShellTabs.map((tab) => <HostedBody key={tab.key} host={serverShellHost(tab.key)} shown={activeTab === tab.key} />)}
        {terminals.map((term) => (
          <div
            key={term.id}
            className="bottom-body"
            style={{ display: activeTab === term.id ? 'flex' : 'none' }}
          >
            <TerminalBody
              id={term.id}
              initialBuffer={term.buffer}
              clearNonce={clearNonces[term.id] ?? 0}
              active={activeTab === term.id}
              cwd={terminalCwd}
              onOpenUrl={onOpenUrl}
              onOpenFile={onOpenFile}
              onOpenFolder={onOpenFolder}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Puts a logs view's element in its tab's body unless it is there already: an element moved out and back loses its
 *  scroll position, so a body drawn again must leave it where it is. A body going away (null) lets go of it, or the
 *  element would keep the removed panel's DOM in memory until the panel opened again. */
export function holdHost(body: Node | null, host: Node): void {
  if (body === null) host.parentNode?.removeChild(host)
  else if (host.parentNode !== body) body.appendChild(host)
}

/** A logs, shell or Git tab's body. The view is not mounted here: App keeps it in `host`, so the panel's own mount and
 *  unmount (a collapse) leave its kubectl or shell and lines alone, and the body only holds that element while it is
 *  drawn. */
/** The + menu while a server project is in view (server terminal design 1.3). */
export interface NewTerminalMenu {
  serverLabel: string
  serverSub: string
  off: string | null
  onServer: () => void
  onLocal: () => void
}

/** A server terminal tab's state: grey once ended, amber while its server cannot be reached, green otherwise. */
function ServerShellDot({ runtimeId, ended }: { runtimeId: string; ended: boolean }): React.JSX.Element {
  const link = useServerLink(runtimeId)
  return <span className={'server-shell-dot ' + (ended ? 'is-ended' : link.down ? 'is-down' : 'is-live')} aria-hidden="true" />
}

function HostedBody({ host, shown, className }: { host: HTMLElement; shown: boolean; className?: string }): React.JSX.Element {
  const hold = useCallback((el: HTMLDivElement | null) => holdHost(el, host), [host])
  return <div ref={hold} className={className ? `bottom-body ${className}` : 'bottom-body'} style={{ display: shown ? 'flex' : 'none' }} />
}

// Which tab the bottom panel shows for the one App holds (bottomTab). Several places fall back to 'run' (closing a
// terminal or a logs tab, the terminal list effect, the first value), so the value handed down is corrected here once.
import { isLogTabId } from './kubeLogTabs'
import { isShellTabId } from './kubeShellTabs'
import { isServerShellTabKey } from './serverShellTabs'

/** `wanted`: App's bottomTab. The Kubernetes tab gone (no kubectl, no log entries) falls back like a closed terminal, and
 *  so do the Git tab without git and the Problems tab while it is turned off in Settings (a preset or a saved layout can
 *  still ask for it). The Kubernetes, Git, logs and shell tabs, and the server terminal tabs, belong to no project and show as they are. Without a project there is no Run tab: Run
 *  or a terminal no longer there falls to the first terminal, else to the Kubernetes tab (closing the shown logs or shell tab
 *  would otherwise leave the panel empty), else to Run, which draws nothing. */
export function shownBottomTab(s: {
  wanted: string
  runAvailable: boolean
  kubeAvailable: boolean
  /** git is installed (git panel design §2). */
  gitAvailable: boolean
  problemsAvailable: boolean
  /** A server project is in view (server language servers design §5.5): its Problems tab stands without a project here,
   *  as the Git tab does. Its Run tab stands through `runAvailable`, which App sets for a server project whose Host runs
   *  configurations (server runs design §5.8): an older Host's project has none, and falls back as before. */
  serverProject?: boolean
  /** The Tests tab is turned on (Phase 3 Part 2); off, it falls back as the Problems tab does. */
  testsAvailable: boolean
  terminalIds: readonly string[]
}): string {
  const wanted =
    (s.wanted === 'kube' && !s.kubeAvailable) ||
    (s.wanted === 'git' && !s.gitAvailable) ||
    (s.wanted === 'problems' && !s.problemsAvailable) ||
    (s.wanted === 'tests' && !s.testsAvailable)
      ? 'run'
      : s.wanted
  if (wanted === 'kube' || wanted === 'git' || (wanted === 'problems' && s.serverProject === true) || isLogTabId(wanted) || isShellTabId(wanted) || isServerShellTabKey(wanted) || s.runAvailable) return wanted
  return s.terminalIds.find((id) => id === wanted) ?? s.terminalIds[0] ?? (s.kubeAvailable ? 'kube' : 'run')
}

/** The tab to keep when the project changes and its terminals are read (App's terminal list effect): a terminal of
 *  another project falls back to Run; Run, the Kubernetes, Git, Problems and Tests tabs and the logs and shell tabs
 *  belong to no project and stay. */
export function tabAfterProjectChange(cur: string, terminalIds: readonly string[]): string {
  const kept =
    cur === 'run' || cur === 'kube' || cur === 'git' || cur === 'problems' || cur === 'tests' || isLogTabId(cur) || isShellTabId(cur) || isServerShellTabKey(cur)
  return kept || terminalIds.includes(cur) ? cur : 'run'
}

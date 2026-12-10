// The rail's Git button (git panel design §2): it opens the bottom panel on the Git tab, and closes it again while that
// tab is what shows, like the Kubernetes button (kubeRail.ts).

/** The bottom panel's height when opened from the rail: the sidebar, graph and details need more than the 220px default. */
export const GIT_MIN_PANEL_H = 360

/** What a click on the button does. `height` is null when the panel keeps its height: a height the person dragged that is
 *  already tall enough stays, and the bump is for this opening only (the caller does not store it). */
export function gitRailClick(s: { panelOpen: boolean; shownTab: string; height: number }): {
  panelOpen: boolean
  tab: 'git' | null
  height: number | null
} {
  if (s.panelOpen && s.shownTab === 'git') return { panelOpen: false, tab: null, height: null }
  return { panelOpen: true, tab: 'git', height: s.height < GIT_MIN_PANEL_H ? GIT_MIN_PANEL_H : null }
}

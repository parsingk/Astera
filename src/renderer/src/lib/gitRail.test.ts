import { describe, it, expect } from 'vitest'
import { GIT_MIN_PANEL_H, gitRailClick } from './gitRail'

// Git panel design §2: the rail's Git button opens the bottom panel on the Git tab with room for the panel, and shuts it
// again while that tab is what shows, as the Kubernetes button does.
describe('gitRailClick', () => {
  it('opens and gives room, keeping a panel already tall enough', () => {
    expect(gitRailClick({ panelOpen: false, shownTab: 'run', height: 220 })).toEqual({ panelOpen: true, tab: 'git', height: GIT_MIN_PANEL_H })
    expect(gitRailClick({ panelOpen: true, shownTab: 'run', height: 500 })).toEqual({ panelOpen: true, tab: 'git', height: null })
  })

  it('collapses when the Git tab already shows', () => {
    expect(gitRailClick({ panelOpen: true, shownTab: 'git', height: 400 })).toEqual({ panelOpen: false, tab: null, height: null })
  })

  it('switches to the Git tab while another tab shows', () => {
    expect(gitRailClick({ panelOpen: true, shownTab: 'kube', height: 400 })).toEqual({ panelOpen: true, tab: 'git', height: null })
  })

  it('opens a closed panel that was left on the Git tab', () => {
    expect(gitRailClick({ panelOpen: false, shownTab: 'git', height: 360 })).toEqual({ panelOpen: true, tab: 'git', height: null })
  })
})

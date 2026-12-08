import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { BottomPanel } from './BottomPanel'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const render = (gitAvailable: boolean, activeTab = 'git'): string =>
  renderToStaticMarkup(
    React.createElement(BottomPanel, {
      runAvailable: false,
      runs: [],
      configIds: [],
      selectedRunId: null,
      onSelectRun: noop,
      onStopRun: noop,
      onRerun: noop,
      onDismissRun: noop,
      onOpenFile: noop,
      onOpenUrl: noop,
      onOpenPreview: noop,
      onSendRunLog: noop,
      contextEnabled: true,
      problemsEnabled: false,
      problemsRoot: null,
      problems: [],
      onOpenProblem: noop,
      onRefreshProblems: noop,
      testsEnabled: false,
      testResults: [],
      onOpenTest: noop,
      onRerunTests: noop,
      terminals: [],
      terminalCwd: null,
      activeTab,
      onSelectTab: noop,
      onNewTerminal: noop,
      onCloseTerminal: noop,
      onCollapse: noop,
      kubeAvailable: false,
      kubeSegment: 'cluster',
      onKubeSegment: noop,
      kubeCluster: () => null,
      kubeForwardCount: 0,
      kubeForward: () => null,
      gitAvailable,
      gitPanel: () => React.createElement('div', { className: 'git-panel-marker' }),
      logTabs: [],
      onCloseLogTab: noop,
      logHost: (id: string) => ({ id }) as unknown as HTMLElement,
      shellTabs: [],
      onCloseShellTab: noop,
      shellHost: (id: string) => ({ id }) as unknown as HTMLElement,
      onShellAction: noop
    })
  )

describe('BottomPanel Git tab', () => {
  it('the Git tab shows only when git is available', () => {
    expect(render(true)).toContain('data-tab-id="git"')
    expect(render(false)).not.toContain('data-tab-id="git"')
    expect(render(false)).not.toContain('git-panel-marker')
  })

  it('draws the panel only while the Git tab is shown', () => {
    expect(render(true, 'git')).toContain('git-panel-marker')
    expect(render(true, 'run')).not.toContain('git-panel-marker')
  })
})

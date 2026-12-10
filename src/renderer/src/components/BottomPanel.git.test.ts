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
      gitHost: { id: 'git-host' } as unknown as HTMLElement,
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
    expect(render(false)).not.toContain('git-body')
  })

  it('keeps the Git body while another tab shows, hidden, so the panel keeps its selection and scroll', () => {
    expect(render(true, 'git')).toMatch(/class="bottom-body git-body" style="display:flex"/)
    expect(render(true, 'run')).toMatch(/class="bottom-body git-body" style="display:none"/)
  })
})

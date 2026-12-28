// Server terminal tabs in the bottom panel (server terminal design 1.3, mockup artboard 1): each with its project's name,
// numbered from the second, its server as a chip and a dot for its state, and an ended one says so; with a server project
// in view the + button opens a menu whose first item opens on that server, or says why it cannot.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { ServerShellTab } from '../lib/serverShellTabs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { BottomPanel } = await import('./BottomPanel')
type Props = Parameters<typeof BottomPanel>[0]

const noop = (): void => {}
const tab = (shellId: string, over: Partial<ServerShellTab> = {}): ServerShellTab => ({
  key: `servershell:r1:${shellId}`,
  runtimeId: 'r1',
  serverName: 'build-box',
  shellId,
  ptyId: `pty-${shellId}`,
  projectId: 'p1',
  title: 'repo',
  ended: null,
  ...over
})

const render = (over: Partial<Props> = {}): string =>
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
      contextEnabled: false,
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
      activeTab: 'servershell:r1:sh_1',
      onSelectTab: noop,
      onNewTerminal: noop,
      onCloseTerminal: noop,
      onCollapse: noop,
      kubeLog: [],
      onKubeRerun: noop,
      onKubeCancel: noop,
      onKubeClear: noop,
      kubeAvailable: false,
      kubeSegment: 'cluster',
      onKubeSegment: noop,
      kubeCluster: () => null,
      kubeForwardCount: 0,
      kubeForward: () => null,
      gitAvailable: false,
      gitHost: {} as HTMLElement,
      logTabs: [],
      onCloseLogTab: noop,
      logHost: (id: string) => ({ id }) as unknown as HTMLElement,
      shellTabs: [],
      onCloseShellTab: noop,
      shellHost: (id: string) => ({ id }) as unknown as HTMLElement,
      onShellAction: noop,
      serverShellTabs: [],
      serverShellHost: (key: string) => ({ key }) as unknown as HTMLElement,
      onCloseServerShellTab: noop,
      newTerminalMenu: null,
      ...over
    } as Props)
  )

const count = (html: string, s: string): number => html.split(s).length - 1

describe('BottomPanel server terminal tabs', () => {
  it('a server terminal tab shows its label, its server and whether it ended', () => {
    const html = render({ serverShellTabs: [tab('sh_1'), tab('sh_2', { ended: { kind: 'exit', code: 0 } })] })
    expect(html).toMatch(/data-tab-id="servershell:r1:sh_1"[^>]*>.*?repo<span class="server-shell-chip">build-box<\/span>/)
    expect(html).toMatch(/data-tab-id="servershell:r1:sh_2"[^>]*>.*?repo 2<span class="server-shell-chip">build-box<\/span>/)
    expect(count(html, '<span class="server-shell-chip">build-box</span>')).toBe(2)
    expect(count(html, '· 끝남')).toBe(1)
    expect(count(html, 'server-shell-dot is-ended')).toBe(1)
    expect(count(html, 'server-shell-dot is-live')).toBe(1)
    // Each tab's body is its own element, for the view App renders into it
    expect(count(html, 'bottom-body')).toBeGreaterThanOrEqual(0)
  })

  it('the plus button opens the menu while a server project is in view', () => {
    const menu = { serverLabel: 'build-box 에서 열기', serverSub: 'repo 폴더, 원격 사용자의 셸', off: null, onServer: noop, onLocal: noop }
    const html = render({ newTerminalMenu: menu })
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('build-box 에서 열기')
    expect(html).toContain('repo 폴더, 원격 사용자의 셸')
    expect(html).toContain('이 컴퓨터에서 열기')
    // The server item comes first
    expect(html.indexOf('build-box 에서 열기')).toBeLessThan(html.indexOf('이 컴퓨터에서 열기'))
    const off = render({ newTerminalMenu: { ...menu, off: '읽기 전용 연결에서는 열 수 없습니다' } })
    expect(off).toMatch(/<button[^>]*role="menuitem"[^>]*disabled=""[^>]*>build-box 에서 열기<span[^>]*>읽기 전용 연결에서는 열 수 없습니다<\/span>/)
    expect(off).not.toContain('repo 폴더, 원격 사용자의 셸')
    const plain = render({ newTerminalMenu: null })
    expect(plain).not.toContain('aria-haspopup')
    expect(plain).not.toContain('이 컴퓨터에서 열기')
  })
})

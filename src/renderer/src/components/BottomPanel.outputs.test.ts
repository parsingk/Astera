// Remote render and outputs design §7.4: the strip is drawn under the console of a remote run that has outputs, and
// nowhere else. The panel is held by its text, and by a draw of it with one such run.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const panel = readFileSync(path.join(__dirname, 'BottomPanel.tsx'), 'utf8')
const css = readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8')

describe('BottomPanel, a remote run\'s outputs', () => {
  it('draws the strip under the console of a remote run that has one, and nowhere else', () => {
    expect(panel).toMatch(/<RunPanel[\s\S]{0,900}\/>\s*\{serverRun !== undefined && \(\(\) => \{[\s\S]{0,400}serverRun\.outputs\(r\.runId\)[\s\S]{0,500}<RunOutputs/)
    expect(panel.match(/<RunOutputs/g)).toHaveLength(1)
  })
  it('hands the strip the run\'s open and download', () =>
    expect(panel).toMatch(/<RunOutputs outputs=\{o\.outputs\} incomplete=\{o\.incomplete\} onOpen=\{serverRun\.onOpenOutput\} onDownload=\{serverRun\.onDownloadOutput\} \/>/))
  // The console gives the strip its room: a column, the console taking what is left, the strip at most a third
  it('stacks the console over the strip', () => {
    expect(css).toMatch(/\.run-console \{[^}]*flex-direction: column/)
    expect(css).toMatch(/\.run-console > \.run-panel-body \{[^}]*flex: 1;[^}]*height: auto;[^}]*min-height: 0/)
    // A third of the panel, and never less than its head and two rows (29 + 28 + 28 px, found in the real check: at
    // the panel's default height a third is 53 px, the head and one row, so a run's second output was out of sight)
    expect(css).toMatch(/\.run-outputs \{[^}]*flex: none;[^}]*max-height: max\(33%, 88px\);[^}]*overflow-y: auto;[^}]*border-top: 1px solid var\(--line-soft\)/)
    expect(css).toMatch(/\.run-outputs-warn \{[^}]*color: var\(--warn-ink\)/)
  })
})

// The panel drawn with two finished remote runs, one of which made something
describe('BottomPanel drawn with a remote run\'s outputs', async () => {
  const { BottomPanel } = await import('./BottomPanel')
  type Props = Parameters<typeof BottomPanel>[0]
  const noop = (): void => {}
  const run = (runId: string): Props['runs'][number] =>
    ({ runId, projectPath: '/srv/app', projectName: 'app', configId: 'c1', configName: 'render', command: 'npx remotion render', seq: 1, status: 'exited', exitCode: 0, startedAt: 1, exitedAt: 2 }) as Props['runs'][number]
  const outputs = { total: 1, cut: false, files: [{ rel: 'out/launch.mp4', kind: 'video' as const, size: 13_002_342, mtimeMs: 1 }] }
  const draw = (serverRun: Props['serverRun'], live: Partial<Props['runs'][number]> = {}): string =>
    renderToStaticMarkup(
      React.createElement(BottomPanel, {
        runAvailable: true,
        runs: [{ ...run('r1'), ...live }, run('r2')],
        configIds: ['c1'],
        selectedRunId: 'r1',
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
        activeTab: 'run',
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
        serverRun
      } as unknown as Props)
    )
  const source = { read: async () => null, write: noop, resize: noop, onData: () => noop } as never
  const serverRun = (of: Record<string, typeof outputs>): NonNullable<Props['serverRun']> => ({
    source: () => source,
    byOther: () => false,
    offline: false,
    lost: null,
    onReconnect: noop,
    readOnly: false,
    onOpenFile: noop,
    onOpenUrl: noop,
    outputs: (id) => (of[id] ? { outputs: of[id], incomplete: false } : null),
    onOpenOutput: noop,
    onDownloadOutput: noop
  })

  it('the run that made something has the strip inside its console, after the console itself', () => {
    const html = draw(serverRun({ r1: outputs }))
    expect(html.split('class="run-outputs"').length - 1).toBe(1)
    expect(html).toMatch(/run-outputs-name[^>]*>launch\.mp4</)
    const first = html.indexOf('class="run-console"')
    const second = html.indexOf('class="run-console"', first + 1)
    const strip = html.indexOf('class="run-outputs"')
    expect(first).toBeGreaterThan(-1)
    expect(second).toBeGreaterThan(first)
    // inside the first run's console, and after its console body
    expect(strip).toBeGreaterThan(html.indexOf('run-panel-body', first))
    expect(strip).toBeLessThan(second)
  })
  // (a run of this computer is never asked: the text above holds `serverRun !== undefined &&`)
  it('a remote run that made nothing has none', () => expect(draw(serverRun({}))).not.toContain('run-outputs'))
  // Remote verification: what is on the console is what was heard last, and says so only while more could be heard
  it('while the remote is out of reach, the console of a run at work says so, and that of an ended one does not', () => {
    const lost = { ...serverRun({}), offline: true, lost: { kind: 'down' as const, hostOff: false, run: true as const } }
    const html = draw(lost, { status: 'running', exitCode: null, exitedAt: null } as never)
    expect(html.match(/remote-session-banner has-action/g)).toHaveLength(1)
    expect(html.indexOf('remote-session-banner has-action')).toBeLessThan(html.indexOf('class="run-console"', html.indexOf('class="run-console"') + 1))
    expect(draw(lost)).not.toContain('remote-session-banner')
    expect(draw(serverRun({}), { status: 'running' } as never)).not.toContain('remote-session-banner')
    expect(css).toMatch(/\.run-console \{[^}]*position: relative/)
  })
  it('the strip belongs to its run: another run\'s console does not get it', () => {
    const html = draw(serverRun({ r2: outputs }))
    const second = html.indexOf('class="run-console"', html.indexOf('class="run-console"') + 1)
    expect(html.indexOf('class="run-outputs"')).toBeGreaterThan(second)
  })
})

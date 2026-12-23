// A server project's Run tab and toolbar (server runs design §5.8): a run another computer started carries a mark, and
// a read-only pairing or a server out of reach turns the actions off with the one line that says why.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { RunConfig, RunStatus } from '../../../core/types'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { RunTabStrip } = await import('./RunTabStrip')
const { RunToolRail } = await import('./RunToolRail')
const { RunToolbar } = await import('./RunToolbar')

const run = (o: Partial<RunStatus>): RunStatus => ({
  runId: 'r1',
  projectPath: '/srv/app',
  projectName: 'app',
  configId: 'c1',
  configName: 'dev',
  command: 'npm run dev',
  seq: 1,
  status: 'running',
  startedAt: 1,
  ...o
})
const config: RunConfig = { id: 'c1', name: 'dev', type: 'npm', script: 'dev', cwd: '' } as unknown as RunConfig
const ko = (key: string): string => translate('ko', key as never)
const toolbar = (o: { actionsOff?: string | null; runs?: RunStatus[] }): string =>
  renderToStaticMarkup(
    React.createElement(RunToolbar, {
      configs: [config],
      selectedId: 'c1',
      onSelect: () => {},
      runs: o.runs ?? [],
      onRun: () => {},
      onRunConfig: () => {},
      onStop: () => {},
      onOpenManager: () => {},
      onEditConfig: () => {},
      activeRuns: [],
      onJump: () => {},
      onStopRun: () => {},
      menuOpen: false,
      onMenuOpenChange: () => {},
      ...(o.actionsOff !== undefined ? { actionsOff: o.actionsOff } : {})
    })
  )

describe('a server project in the Run tab', () => {
  it('marks a run another computer started', () => {
    const html = renderToStaticMarkup(
      React.createElement(RunTabStrip, {
        runs: [run({ runId: 'r1' }), run({ runId: 'r2', seq: 2 })],
        selectedId: 'r1',
        now: 2,
        onSelect: () => {},
        onDismiss: () => {},
        onOpenPreview: () => {},
        byOther: (id: string) => id === 'r2'
      })
    )
    expect(html.split(ko('serverRun.byOther')).length - 1).toBe(1)
    // Without byOther (this computer's own runs) no tab carries it
    const local = renderToStaticMarkup(
      React.createElement(RunTabStrip, { runs: [run({})], selectedId: 'r1', now: 2, onSelect: () => {}, onDismiss: () => {}, onOpenPreview: () => {} })
    )
    expect(local).not.toContain(ko('serverRun.byOther'))
  })

  it('turns ▶, stop and dismiss off with the read-only line for a read-only pairing', () => {
    const line = ko('serverRun.readOnly')
    const bar = toolbar({ actionsOff: line, runs: [run({})] })
    expect(bar).toMatch(new RegExp(`class="run-btn play" title="${line}" disabled=""`))
    expect(bar).toMatch(new RegExp(`class="run-btn stop" title="${line}" disabled=""`))
    const rail = renderToStaticMarkup(
      React.createElement(RunToolRail, {
        run: run({}),
        rerunGone: false,
        findOpen: false,
        onRerun: () => {},
        onStop: () => {},
        onScrollToEnd: () => {},
        onClear: () => {},
        onToggleFind: () => {},
        actionsOff: line
      })
    )
    expect(rail).toMatch(new RegExp(`class="run-rail-btn rerun" title="${line}" aria-label="[^"]*" disabled=""`))
    expect(rail).toMatch(new RegExp(`class="run-rail-btn stop" title="${line}" aria-label="[^"]*" disabled=""`))
    // Reading stays: scroll, clear and find are on
    expect(rail).toMatch(new RegExp(`title="${ko('run.rail.find')}" aria-label="[^"]*" aria-pressed="false"(?! disabled)`))
    const strip = renderToStaticMarkup(
      React.createElement(RunTabStrip, {
        runs: [run({ status: 'exited', exitCode: 0, exitedAt: 2 })],
        selectedId: 'r1',
        now: 3,
        onSelect: () => {},
        onDismiss: () => {},
        onOpenPreview: () => {},
        actionsOff: line
      })
    )
    expect(strip).toMatch(new RegExp(`class="run-tab-close" title="${line}" aria-label="[^"]*" disabled=""`))
  })

  it('turns every action off with the offline line while the server is out of reach', () => {
    const line = ko('serverRun.offline')
    const bar = toolbar({ actionsOff: line, runs: [run({})] })
    expect(bar).toMatch(new RegExp(`class="run-btn play" title="${line}" disabled=""`))
    expect(bar).toMatch(new RegExp(`class="run-btn stop" title="${line}" disabled=""`))
    // With nothing off the toolbar is as it was
    const on = toolbar({ runs: [run({})] })
    expect(on).not.toContain('disabled=""')
  })
})

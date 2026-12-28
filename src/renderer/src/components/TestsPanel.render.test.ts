// The Tests tab of a server project (server runs design §5.10): a read-only pairing or a server out of reach still lists
// the results, and its rerun buttons are off with the Run tab's line.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { TestRunResult } from '../../../core/tests/model'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { TestsPanel } = await import('./TestsPanel')

const result: TestRunResult = {
  schemaVersion: 1,
  projectPath: '/srv/web',
  cwd: '/srv/web',
  configId: 'user:t',
  configName: 'test',
  format: 'junit-xml',
  runId: 'r1',
  startedAt: '2026-12-23T08:00:00.000Z',
  endedAt: '2026-12-23T08:01:00.000Z',
  outcome: 'failed',
  cases: [{ id: 'c1', file: 'src/a.test.ts', suite: [], name: 'case', status: 'failed' }],
  counts: { passed: 0, failed: 1, skipped: 0, errored: 0 }
}
const draw = (rerunOff?: string | null): string =>
  renderToStaticMarkup(React.createElement(TestsPanel, { results: [result], onOpen: () => {}, onRerun: () => {}, ...(rerunOff !== undefined ? { rerunOff } : {}) }))
const buttons = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].filter((m) => m[1] === translate('ko', 'tests.rerun') || m[1] === translate('ko', 'tests.rerunFailures')).map((m) => m[0])

describe('TestsPanel rerunOff', () => {
  it('turns both rerun buttons off with the line it is given', () => {
    const off = buttons(draw('읽기 전용'))
    expect(off).toHaveLength(2)
    for (const b of off) {
      expect(b).toContain('disabled=""')
      expect(b).toContain('title="읽기 전용"')
    }
  })
  it('leaves them on without one', () => {
    const on = buttons(draw(null))
    expect(on).toHaveLength(2)
    for (const b of on) expect(b).not.toContain('disabled')
  })
})

// Plugin results in tabs: where the page is drawn, and the test the result's tab is told of and keeps.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { tabs } = loadUi(['lib/tabs.js']) as unknown as {
  tabs: {
    KEY: string
    testOf(n: Record<string, unknown>, at: Record<string, unknown>): Record<string, unknown>
    readTest(d: unknown): Record<string, unknown> | null
    placeOf(ctx: unknown): { view: string; test: Record<string, unknown> | null }
  }
}
const node = { kind: 'test', id: 'n1', key: 'k1', path: 'checkout › coupon', title: 'coupon', file: 'checkout.spec.ts', line: 6, status: 'failed', durationMs: 5300 }
const test1 = tabs.testOf(node, { dir: 'web', file: 'tests/checkout.spec.ts', runId: 'r1' })

describe('where Playwright Testing’s page is drawn', () => {
  it('tells the tab of a test with its place in the project and the run its result is of', () => {
    expect(test1).toEqual({ dir: 'web', runId: 'r1', key: 'k1', path: 'checkout › coupon', title: 'coupon', file: 'tests/checkout.spec.ts', line: 6, status: 'failed', durationMs: 5300 })
    expect(tabs.testOf({ ...node, project: 'chromium', durationMs: undefined }, { dir: '', file: 'a.ts', runId: null })).toMatchObject({ project: 'chromium', durationMs: null, runId: null })
  })

  it('reads a test back as it was told, and nothing else', () => {
    expect(tabs.readTest(JSON.parse(JSON.stringify(test1)))).toEqual(test1)
    expect(tabs.readTest({ ...test1, project: 'chromium', extra: 1 })).toEqual({ ...test1, project: 'chromium' })
    for (const bad of [null, undefined, 'x', {}, { ...test1, key: '' }, { ...test1, status: 'maybe' }, { ...test1, runId: undefined }, { ...test1, line: '6' }]) expect(tabs.readTest(bad), JSON.stringify(bad)).toBeNull()
  })

  it('reads the sidebar, the result’s tab, and the whole panel', () => {
    expect(tabs.placeOf({ view: 'sidebar' })).toEqual({ view: 'side', test: null })
    expect(tabs.placeOf({ view: 'tab', tab: { key: tabs.KEY, data: test1 } })).toEqual({ view: 'tab', test: test1 })
    for (const ctx of [null, undefined, {}, { view: 'tab' }, { view: 'tab', tab: { key: tabs.KEY } }]) expect(tabs.placeOf(ctx), JSON.stringify(ctx)).toEqual({ view: 'both', test: null })
  })
})

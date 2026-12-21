// Server file operations design, Download: the strip at the bottom of the server explorer, one row per download.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { DownloadRow } from '../../../core/types'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const row = (o: Partial<DownloadRow>): DownloadRow => ({ id: 'd1', name: 'big.log', done: 0, total: 0, state: 'running', ...o })

describe('ServerDownloads', () => {
  it('a running row shows its percentage and a cancel button; a done row offers 폴더 열기', async () => {
    const { ServerDownloads } = await import('./ServerDownloads')
    const html = renderToStaticMarkup(
      React.createElement(ServerDownloads, {
        rows: [row({ done: 42, total: 100 }), row({ id: 'd2', name: 'done.bin', done: 5, total: 5, state: 'done', dest: '/x/done.bin' })],
        onCancel: () => {},
        onDismiss: () => {},
        onOpenFolder: () => {}
      })
    )
    expect(html).toContain('big.log')
    expect(html).toContain('42%')
    expect(html).toContain('aria-label="common.cancel"')
    expect(html).toContain('workspace.server.download.done')
    expect(html).toContain('workspace.server.download.openFolder')
    expect(html).toContain('aria-label="common.close"')
  })

  it('a failed row says why in one line, and no rows draw nothing', async () => {
    const { ServerDownloads } = await import('./ServerDownloads')
    const one = (r: DownloadRow): string => renderToStaticMarkup(React.createElement(ServerDownloads, { rows: [r], onCancel: () => {}, onDismiss: () => {}, onOpenFolder: () => {} }))
    expect(one(row({ state: 'failed', reason: 'changed' }))).toContain('workspace.server.download.changed')
    expect(one(row({ state: 'failed', reason: 'offline' }))).toContain('workspace.server.download.offline')
    expect(one(row({ state: 'failed', reason: 'failed', message: 'disk full' }))).toMatch(/workspace\.server\.download\.failed[\s\S]*title="disk full"|title="disk full"[\s\S]*workspace\.server\.download\.failed/)
    expect(renderToStaticMarkup(React.createElement(ServerDownloads, { rows: [], onCancel: () => {}, onDismiss: () => {}, onOpenFolder: () => {} }))).toBe('')
  })

  it('keeps one row per id, drops a cancelled one, and dismisses', async () => {
    const { withDownloadRow, withoutDownloadRow } = await import('./ServerDownloads')
    let rows: DownloadRow[] = []
    rows = withDownloadRow(rows, row({}))
    rows = withDownloadRow(rows, row({ id: 'd2' }))
    rows = withDownloadRow(rows, row({ done: 5, total: 10 }))
    expect(rows.map((r) => [r.id, r.done])).toEqual([
      ['d1', 5],
      ['d2', 0]
    ])
    rows = withDownloadRow(rows, row({ id: 'd2', state: 'cancelled' }))
    expect(rows.map((r) => r.id)).toEqual(['d1'])
    expect(withoutDownloadRow(rows, 'd1')).toEqual([])
  })
})

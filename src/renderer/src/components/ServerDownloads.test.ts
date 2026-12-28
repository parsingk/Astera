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

  it('rows heard before any strip mounted are on the strip when it mounts, and the app listens once (final review)', async () => {
    let heard: (row: DownloadRow) => void = () => {}
    const onProgress = vi.fn((fn: (row: DownloadRow) => void) => {
      heard = fn
      return () => {}
    })
    vi.stubGlobal('window', { api: { serverFiles: { onProgress, cancel: vi.fn(), reveal: vi.fn(), download: vi.fn() } } })
    vi.resetModules()
    const m = await import('./ServerDownloads')
    m.listenServerDownloads()
    m.listenServerDownloads()
    expect(onProgress).toHaveBeenCalledTimes(1)
    heard(row({ id: 'early', name: 'early.log', state: 'done', done: 3, total: 3 }))
    const html = renderToStaticMarkup(React.createElement(m.ServerDownloadsStrip))
    expect(html).toContain('early.log')
    expect(html).toContain('workspace.server.download.done')
    vi.unstubAllGlobals()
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

// Final review, set aside: the strip is the remote explorer's, so a download started from a media tab or a run's
// outputs with the sidebar closed, or on another view, showed nothing after the save dialog
describe('a download that ends with no strip on screen', () => {
  it('is said once, when it is done or has failed and nothing shows the strip', async () => {
    const { unseenEnd } = await import('./ServerDownloads')
    expect(unseenEnd(row({ state: 'done' }), 0)).toBe(true)
    expect(unseenEnd(row({ state: 'failed', reason: 'offline' }), 0)).toBe(true)
    expect(unseenEnd(row({ state: 'running' }), 0)).toBe(false)
    // the person cancelled it: they know
    expect(unseenEnd(row({ state: 'cancelled' }), 0)).toBe(false)
    expect(unseenEnd(row({ state: 'done' }), 1)).toBe(false)
  })
  it('says what the strip would: the done line, or the reason', async () => {
    const { downloadEndKey } = await import('./ServerDownloads')
    expect(downloadEndKey(row({ state: 'done' }))).toBe('workspace.server.download.done')
    expect(downloadEndKey(row({ state: 'failed', reason: 'offline' }))).toBe('workspace.server.download.offline')
    expect(downloadEndKey(row({ state: 'failed', reason: 'changed' }))).toBe('workspace.server.download.changed')
    // Ended by a disconnect (remote status design §7.8): the remote is not connected, which the offline line says
    expect(downloadEndKey(row({ state: 'failed', reason: 'RUNTIME_DISCONNECTED' }))).toBe('workspace.server.download.offline')
    expect(downloadEndKey(row({ state: 'failed', reason: 'busy' }))).toBe('workspace.server.download.busy')
    expect(downloadEndKey(row({ state: 'failed' }))).toBe('workspace.server.download.failed')
    expect(downloadEndKey(row({ state: 'failed', reason: 'who-knows' }))).toBe('workspace.server.download.failed')
  })
  it('the strip words its rows by the same key, and the app is told of an end nobody saw', async () => {
    const { readFileSync } = await import('node:fs')
    const nodePath = await import('node:path')
    const src = readFileSync(nodePath.join(__dirname, 'ServerDownloads.tsx'), 'utf8')
    expect(src).toMatch(/: t\(downloadEndKey\(r\)\)/)
    expect(src).toMatch(/publish\(withDownloadRow\(shared, row\)\)\s*if \(unseenEnd\(row, stripsFor\(row\)\)\) onUnseenEnd\?\.\(row\)/)
    const app = readFileSync(nodePath.join(__dirname, '..', 'App.tsx'), 'utf8')
    expect(app).toMatch(/listenServerDownloads\(\(row\) => \(row\.state === 'done' \? toast\.success : toast\.error\)\(`\$\{row\.name\}: \$\{tRef\.current\(downloadEndKey\(row\)\)\}`\)\)/)
  })
})

// Remote logs and diagnosis design §5.6: a remote's diagnostic file has the same row, under that remote in Settings
describe('a row about a remote', () => {
  it('is shown where its remote is and not in the explorer, and a project\u2019s file the other way round', async () => {
    const { rowsAbout } = await import('./ServerDownloads')
    const rows = [row({ id: 'file' }), row({ id: 'a', about: 'rt_a' }), row({ id: 'b', about: 'rt_b' })]
    expect(rowsAbout(rows, undefined).map((r) => r.id)).toEqual(['file'])
    expect(rowsAbout(rows, 'rt_a').map((r) => r.id)).toEqual(['a'])
    expect(rowsAbout(rows, 'rt_c')).toEqual([])
  })
  it('says it is reading while the remote makes the file, with no bar that stands at nothing', async () => {
    const { ServerDownloads } = await import('./ServerDownloads')
    const draw = (r: DownloadRow): string => renderToStaticMarkup(React.createElement(ServerDownloads, { rows: [r], onCancel: () => {}, onDismiss: () => {}, onOpenFolder: () => {} }))
    const making = draw(row({ about: 'rt_a', done: 0, total: 0 }))
    expect(making).toContain('settings.remote.logs.reading')
    expect(making).not.toContain('server-download-bar')
    expect(making).not.toContain('0%')
    expect(draw(row({ done: 0, total: 0 }))).toContain('0%')
  })
})

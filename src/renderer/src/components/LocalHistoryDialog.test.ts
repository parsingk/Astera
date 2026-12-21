// The deleted items window (server file operations design): the local Local History by default, or a server project's
// history given as a source, whose restore is disabled for a pairing that cannot change the server.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

describe('LocalHistoryDialog', () => {
  it('renders a source\'s entries and disables restore when the source cannot restore', async () => {
    vi.stubGlobal('window', { api: { platform: 'linux' } })
    const { LocalHistoryDialog } = await import('./LocalHistoryDialog')
    const entries = [{ id: 'h1', originalPath: '/srv/repo/src/a.ts', deletedAt: 1, size: 3, isDir: false }]
    const source = { list: async () => entries, restore: async () => '/srv/repo/src/a.ts', canRestore: false }
    const html = renderToStaticMarkup(
      React.createElement(LocalHistoryDialog, { projectPath: '/srv/repo', source, title: 'workspace.server.menu.history', onRestored: () => {}, onClose: () => {}, initial: entries })
    )
    expect(html).toContain('workspace.server.menu.history')
    expect(html).toContain('a.ts')
    expect(html).toContain('src/a.ts')
    expect(html).toMatch(/<button[^>]*class="primary"[^>]*disabled=""/)
    expect(html).toContain('title="workspace.server.history.readOnly"')
  })
})

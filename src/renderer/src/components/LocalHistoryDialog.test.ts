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
  // Real check (R2b Part 2): restore waits for a row to be chosen, and the rows took only a click, so the keyboard and
  // a screen reader could never reach restore
  it('offers its rows as a list of options the keyboard can reach', async () => {
    vi.stubGlobal('window', { api: { platform: 'linux' } })
    const { LocalHistoryDialog } = await import('./LocalHistoryDialog')
    const entries = [
      { id: 'h1', originalPath: '/srv/repo/a.ts', deletedAt: 1, size: 3, isDir: false },
      { id: 'h2', originalPath: '/srv/repo/b.ts', deletedAt: 2, size: 3, isDir: false }
    ]
    const source = { list: async () => entries, restore: async () => '/srv/repo/a.ts', canRestore: true }
    const html = renderToStaticMarkup(
      React.createElement(LocalHistoryDialog, { projectPath: '/srv/repo', source, title: 'History', onRestored: () => {}, onClose: () => {}, initial: entries })
    )
    expect(html).toMatch(/<ul class="lh-list" role="listbox" aria-label="History">/)
    // Final review (Minor): one tab stop for the list, as a listbox has, not one per row
    expect(html.match(/<li class="lh-row" role="option" aria-selected="false" tabindex="0">/g)).toHaveLength(1)
    expect(html.match(/<li class="lh-row" role="option" aria-selected="false" tabindex="-1">/g)).toHaveLength(1)
  })
  it('moves along the rows with the arrows, Home and End', async () => {
    const { rowKeyMoves } = await import('./LocalHistoryDialog')
    expect(rowKeyMoves('ArrowDown', 0, 3)).toBe(1)
    expect(rowKeyMoves('ArrowDown', 2, 3)).toBe(2)
    expect(rowKeyMoves('ArrowUp', 1, 3)).toBe(0)
    expect(rowKeyMoves('ArrowUp', 0, 3)).toBe(0)
    expect(rowKeyMoves('Home', 2, 3)).toBe(0)
    expect(rowKeyMoves('End', 0, 3)).toBe(2)
    expect(rowKeyMoves('a', 0, 3)).toBeNull()
  })
  it('chooses a row with Enter or Space', async () => {
    const { rowKeyChooses } = await import('./LocalHistoryDialog')
    expect(rowKeyChooses('Enter')).toBe(true)
    expect(rowKeyChooses(' ')).toBe(true)
    expect(rowKeyChooses('a')).toBe(false)
  })
})


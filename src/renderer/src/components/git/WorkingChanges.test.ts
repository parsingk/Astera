import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GitStatusEntry, GitStatusSummary } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))
const { WorkingChanges } = await import('./WorkingChanges')

const noop = (): void => {}
const summary = (entries: GitStatusEntry[]): GitStatusSummary => ({ branch: 'main', head: 'abc', upstream: null, ahead: null, behind: null, entries, total: entries.length })
const render = (entries: GitStatusEntry[], writing = false): string =>
  renderToStaticMarkup(React.createElement(WorkingChanges, { status: summary(entries), writing, onOpen: noop, onStage: noop, onUnstage: noop, onDiscard: noop }))
/** The markup of the row holding `name`, from its root to the next row. */
const rowOf = (html: string, name: string): string => {
  const at = html.indexOf(`>${name}<`)
  const start = html.lastIndexOf('<div class="git-file-row', at)
  const end = html.indexOf('<div class="git-file-row', at)
  return html.slice(start, end < 0 ? undefined : end)
}

describe('WorkingChanges', () => {
  const staged: GitStatusEntry = { path: 'src/s.ts', index: 'modified', worktree: null }
  const loose: GitStatusEntry = { path: 'src/u.ts', index: null, worktree: 'modified' }
  const clash: GitStatusEntry = { path: 'src/c.ts', index: 'conflicted', worktree: 'conflicted' }

  it('gives an unstaged row stage and discard, a staged row unstage, a conflicted row nothing', () => {
    const html = render([staged, loose, clash])
    const u = rowOf(html, 'u.ts')
    expect(u).toContain('git.file.stage')
    expect(u).toContain('git.file.discard')
    expect(u).not.toContain('git.file.unstage')
    const s = rowOf(html, 's.ts')
    expect(s).toContain('git.file.unstage')
    expect(s).not.toContain('git.file.discard')
    expect(rowOf(html, 'c.ts')).not.toContain('git.file.')
  })

  it('puts 모두 스테이징 and 모두 빼기 in the list headers', () => {
    const html = render([staged, loose])
    expect(html).toContain('git.working.stageAll')
    expect(html).toContain('git.working.unstageAll')
  })

  it('turns every action button off while a write runs', () => {
    const html = render([staged, loose], true)
    const actions = html.match(/<button[^>]*class="git-act[^"]*"[^>]*>/g) ?? []
    expect(actions.length).toBeGreaterThanOrEqual(5)
    for (const b of actions) expect(b).toContain('disabled')
  })

  it('says there is nothing to commit with no entries', () => {
    expect(render([])).toContain('git.working.none')
  })

  it('never puts a button inside a button', () => {
    const html = render([staged, loose, clash])
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s)
  })
})

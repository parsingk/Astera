import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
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

  it('gives a conflicted row 내 것으로, 저쪽 것으로 and 해결됨으로 표시', () => {
    const other: GitStatusEntry = { path: 'src/d.ts', index: 'conflicted', worktree: 'conflicted' }
    const html = renderToStaticMarkup(
      React.createElement(WorkingChanges, { status: summary([clash, other]), writing: false, onOpen: noop, onStage: noop, onUnstage: noop, onDiscard: noop, onResolve: noop })
    )
    for (const name of ['c.ts', 'd.ts']) {
      const r = rowOf(html, name)
      expect(r).toContain('git.conflict.mine')
      expect(r).toContain('git.conflict.other')
      expect(r).toContain('git.conflict.done')
      expect(r).not.toContain('git.conflict.edit')
    }
    const busy = renderToStaticMarkup(
      React.createElement(WorkingChanges, { status: summary([clash]), writing: true, onOpen: noop, onStage: noop, onUnstage: noop, onDiscard: noop, onResolve: noop })
    )
    for (const b of busy.match(/<button[^>]*class="git-act[^"]*"[^>]*>/g) ?? []) expect(b).toContain('disabled')
  })

  it('lists the conflicts first, above the staged and unstaged files, so a stop shows them without scrolling', () => {
    const html = render([staged, loose, clash])
    const conflicts = html.indexOf('git.working.conflicted')
    expect(conflicts).toBeGreaterThan(-1)
    expect(conflicts).toBeLessThan(html.indexOf('git.working.staged'))
    expect(conflicts).toBeLessThan(html.indexOf('git.working.unstaged'))
  })

  it('offers 편집기로 열기 only for a file the editor can open', () => {
    const a: GitStatusEntry = { path: 'a.txt', index: 'conflicted', worktree: 'conflicted' }
    const b: GitStatusEntry = { path: 'b.txt', index: 'conflicted', worktree: 'conflicted' }
    const html = renderToStaticMarkup(
      React.createElement(WorkingChanges, {
        status: summary([a, b]),
        writing: false,
        onOpen: noop,
        onStage: noop,
        onUnstage: noop,
        onDiscard: noop,
        onResolve: noop,
        onEdit: noop,
        canEdit: (p: string) => p === 'a.txt'
      })
    )
    expect(html.match(/git\.conflict\.edit/g)?.length).toBe(2)
    expect(rowOf(html, 'a.txt')).toContain('git.conflict.edit')
    expect(rowOf(html, 'b.txt')).not.toContain('git.conflict.edit')
  })

  it('never puts a button inside a button', () => {
    const html = render([staged, loose, clash])
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s)
  })
})

describe('WorkingChanges file menu', () => {
  it('passes a right click on a file to the file menu with its side, conflicted files too', () => {
    const src = readFileSync(path.join(__dirname, 'WorkingChanges.tsx'), 'utf8')
    expect(src).toMatch(/onMenu=\{onFileMenu \? \(x, y\) => onFileMenu\(e, side, x, y\) : undefined\}/)
    expect(src).toMatch(/onMenu=\{onFileMenu \? \(x, y\) => onFileMenu\(e, 'working', x, y\) : undefined\}/)
  })
})

// Server Git writes (design Part 2): on a read-only pairing the server Git view lists and opens diffs, with no button
describe('WorkingChanges read only', () => {
  it('draws the rows and their diffs with no button, all-at-once ones included', () => {
    const html = renderToStaticMarkup(
      React.createElement(WorkingChanges, {
        status: summary([
          { path: 'a.ts', index: 'modified', worktree: null },
          { path: 'b.ts', index: null, worktree: 'modified' }
        ]),
        writing: false,
        readOnly: true,
        onOpen: noop,
        onStage: noop,
        onUnstage: noop,
        onDiscard: noop
      })
    )
    expect(html).toContain('a.ts')
    expect(html).toContain('b.ts')
    // The row is itself a button (it opens the diff); no other is drawn
    expect(html).not.toContain('git-act')
    expect(html).not.toContain('git-file-actions')
    expect(html.match(/<button/g)).toHaveLength(2)
  })
})


// The interactive rebase dialog (git panel design §10, board G5d 1): rows to reorder by drag, arrows or Alt+arrow keys,
// an action each from the app's own menu, a reword edited in place, the pushed-commits warning, and notes for a range
// it cannot rebase.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RebaseRow } from '../../lib/gitRebaseRows'
import { RebaseList } from './GitRebaseDialog'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const H = (c: string): string => c.repeat(40)
const rows: RebaseRow[] = [
  { hash: H('a'), action: 'pick', message: 'msg a\n\nbody a' },
  { hash: H('b'), action: 'reword', message: 'new b\nsecond line' },
  { hash: H('c'), action: 'squash', message: 'msg c' },
  { hash: H('d'), action: 'drop', message: 'msg d' }
]
const noop = (): void => {}
const html = renderToStaticMarkup(React.createElement(RebaseList, { rows, onActionMenu: noop, onMove: noop, onMessage: noop }))
const parts = html.split('<div class="git-rebase-row').slice(1)
const src = readFileSync(path.join(__dirname, 'GitRebaseDialog.tsx'), 'utf8')

describe('RebaseList', () => {
  it('draws a row per commit with its action, short hash and first line', () => {
    expect(parts).toHaveLength(4)
    expect(parts[0]).toContain('git.irebase.action.pick')
    expect(parts[0]).toContain(H('a').slice(0, 8))
    expect(parts[0]).toContain('msg a')
    expect(parts[0]).not.toContain('body a</span>')
    expect(parts[2]).toContain('git.irebase.action.squash')
  })

  it('edits a reword in place, the whole message, as many rows as it has lines', () => {
    expect(parts[1]).toMatch(/<textarea[^>]*class="git-rebase-edit"[^>]*rows="2"/)
    expect(parts[1]).toContain('new b\nsecond line</textarea>')
  })

  it('strikes a dropped row through', () => {
    expect(parts[3]).toMatch(/^ drop"/)
  })

  it('turns off up on the first row and down on the last', () => {
    expect(parts[0]).toMatch(/aria-label="git\.irebase\.up" disabled=""/)
    expect(parts[1]).not.toMatch(/aria-label="git\.irebase\.up" disabled=""/)
    expect(parts[3]).toMatch(/aria-label="git\.irebase\.down" disabled=""/)
  })
})

describe('GitRebaseDialog', () => {
  it('reads the plan, and says why when there is nothing it can rebase', () => {
    expect(src).toContain('window.api.gitPanel.rebasePlan(root, { base })')
    for (const k of ['reading', 'failed', 'merges', 'tooMany', 'notAncestor', 'detached', 'empty']) expect(src).toContain(`'git.irebase.${k}'`)
  })

  it('moves a row by drag, by its arrows, and by Alt+arrow keys keeping focus on its action', () => {
    expect(src).toContain('draggable')
    expect(src).toMatch(/e\.altKey && \(e\.key === 'ArrowUp' \|\| e\.key === 'ArrowDown'\)/)
    expect(src).toMatch(/\.git-rebase-action`\)\?\.focus\(\)/)
  })

  it('picks an action from the app menu, the two folds off with no kept row above', () => {
    expect(src).toContain('<ContextMenu')
    expect(src).toMatch(/disabled: \(a === 'squash' \|\| a === 'fixup'\) && !canFold\(rows, i\)/)
  })

  it('warns when pushed commits change, naming the upstream when there is one', () => {
    expect(src).toMatch(/plan\.upstream !== null \? t\('git\.irebase\.pushedUpstream', \{ upstream: plan\.upstream, count: pushed \}\) : t\('git\.irebase\.pushedRemote', \{ count: pushed \}\)/)
  })

  it('starts only with steps git takes, saying why not under the list', () => {
    for (const k of ['emptyMessage', 'orphanFold', 'allDropped']) expect(src).toContain(`'git.irebase.${k}'`)
    expect(src).toMatch(/disabled=\{busy \|\| check === null \|\| !check\.ok\}/)
    expect(src).toMatch(/onSubmit\(\{ base: plan\.base, head: plan\.head, branch: plan\.branch, steps: check\.steps \}\)/)
  })

  it('names the agent sessions in the folder, keeps focus inside, and has its styles', () => {
    expect(src).toContain('discardFooter(agents, t)')
    expect(src).toMatch(/useDialogFocus\(box, true/)
    const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
    for (const c of ['.git-rebase-dialog {', '.git-rebase-list {', '.git-rebase-row {', '.git-rebase-row.drop', '.git-rebase-row.over {', '.git-rebase-action {', '.git-rebase-edit {', '.git-rebase-warn {'])
      expect(css, c).toContain(c)
  })

  it('keeps the action menu on the commit it opened for, and leaves a key the menu took alone', () => {
    expect(src).toMatch(/setMenu\(\{ x: at\.left, y: at\.bottom \+ 2, hash: rows\[i\]\.hash \}\)/)
    expect(src).toMatch(/const menuAt = menu === null \? -1 : rows\.findIndex\(\(r\) => r\.hash === menu\.hash\)/)
    expect(src).toMatch(/menu && menuAt >= 0 && <ContextMenu x=\{menu\.x\} y=\{menu\.y\} items=\{menuItems\(menuAt\)\}/)
    expect(src).toMatch(/if \(e\.defaultPrevented \|\| !\(e\.altKey/)
  })

  it('after the repository moved, reads the commits again and keeps what the person changed on the ones still there', () => {
    expect(src).toMatch(/\[root, base, moved\]/)
    expect(src).toMatch(/setRows\(\(prev\) => \(moved > 0 \? mergeRows\(prev, plan\.commits\) : initialRows\(plan\.commits\)\)\)/)
    expect(src).toContain("moved > 0 && <p className=\"git-rebase-refusal\">{t('git.irebase.moved')}</p>")
  })
})

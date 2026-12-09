import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { GitOperation } from '../../../../core/git/panelTypes'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitOperationBar } = await import('./GitOperationBar')

const noop = (): void => {}
const render = (operation: GitOperation, conflicts = 0, writing = false): string =>
  renderToStaticMarkup(React.createElement(GitOperationBar, { operation, conflicts, writing, onContinue: noop, onAbort: noop, onSkip: noop }))
/** The opening tag of the button whose text is `label`. */
const button = (html: string, label: string): string => {
  const at = html.indexOf(`>${label}</button>`)
  return at < 0 ? '' : html.slice(html.lastIndexOf('<button', at), at + 1)
}

const PICK: GitOperation = { kind: 'cherryPick', commit: 'a'.repeat(40), empty: false }

describe('GitOperationBar', () => {
  it('names a rebase with its branch and step, and says which side is mine', () => {
    const html = render({ kind: 'rebase', branch: 'feature', step: 2, total: 5 })
    expect(html).toContain('git.op.rebaseStep{&quot;branch&quot;:&quot;feature&quot;,&quot;step&quot;:2,&quot;total&quot;:5}')
    expect(html).toContain('git.op.rebaseSides')
    expect(render({ kind: 'rebase', branch: null, step: null, total: null })).toContain('git.op.rebase<')
    expect(render({ kind: 'rebase', branch: null, step: 2, total: 5 })).toContain('git.op.rebaseStepDetached{&quot;step&quot;:2,&quot;total&quot;:5}')
    expect(render({ kind: 'merge' })).not.toContain('git.op.rebaseSides')
    expect(render({ kind: 'merge' })).toContain('git.op.merge')
  })

  it('turns 계속 off while a file is conflicted and says how many', () => {
    const two = render({ kind: 'merge' }, 2)
    expect(button(two, 'git.op.continue')).toContain('disabled')
    expect(two).toContain('git.op.conflicts{&quot;count&quot;:2}')
    const none = render({ kind: 'merge' }, 0)
    expect(button(none, 'git.op.continue')).not.toBe('')
    expect(button(none, 'git.op.continue')).not.toContain('disabled')
    expect(none).toContain('git.op.noConflicts')
  })

  it('offers 건너뛰기 for a rebase, cherry-pick or revert, never for a merge', () => {
    expect(render({ kind: 'merge' })).not.toContain('git.op.skip')
    for (const op of [{ kind: 'rebase', branch: 'f', step: 1, total: 1 }, PICK, { ...PICK, kind: 'revert' }] as GitOperation[]) {
      expect(button(render(op), 'git.op.skip')).not.toBe('')
    }
  })

  it('says a pick left with nothing to commit can only be skipped or aborted, with 계속 off', () => {
    const html = render({ ...PICK, empty: true }, 0)
    expect(html).toContain('git.op.empty')
    expect(html).not.toContain('git.op.noConflicts')
    expect(button(html, 'git.op.continue')).toContain('disabled')
    expect(button(html, 'git.op.skip')).not.toContain('disabled')
  })

  it('turns every button off while a write runs', () => {
    const html = render(PICK, 0, true)
    const buttons = html.match(/<button[^>]*>/g) ?? []
    expect(buttons).toHaveLength(3)
    for (const b of buttons) expect(b).toContain('disabled')
  })
})

describe('the bar and reset styles', () => {
  const css = readFileSync(fileURLToPath(new URL('../../styles.css', import.meta.url)), 'utf8')
  it('draws 중단 in the danger colour, as a plain danger class has no style of its own', () => {
    expect(css).toMatch(/\.git-op-row button\.danger \{ color: var\(--danger\); border-color: var\(--danger\); \}/)
  })
  it('fills the reset dialog 리셋 red once Hard is picked', () => {
    const src = readFileSync(fileURLToPath(new URL('./GitResetDialog.tsx', import.meta.url)), 'utf8')
    expect(src).toContain("className={mode === 'hard' ? 'primary danger' : 'primary'}")
    expect(css).toMatch(/button\.primary\.danger \{ background: var\(--danger\);/)
  })
})

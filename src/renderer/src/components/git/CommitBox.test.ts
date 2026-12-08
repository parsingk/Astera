import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setDraft } from '../../lib/commitDraft'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))
const { CommitBox, canCommit } = await import('./CommitBox')

describe('canCommit', () => {
  const base = { message: 'feat: a', amend: false, staged: 1, running: false }
  it('needs a message that is not blank', () => {
    expect(canCommit(base)).toBe(true)
    expect(canCommit({ ...base, message: '' })).toBe(false)
    expect(canCommit({ ...base, message: '  \n\t' })).toBe(false)
  })
  it('needs something staged, unless the last commit is being amended', () => {
    expect(canCommit({ ...base, staged: 0 })).toBe(false)
    expect(canCommit({ ...base, staged: 0, amend: true })).toBe(true)
  })
  it('is off while a write runs', () => {
    expect(canCommit({ ...base, running: true })).toBe(false)
  })
})

describe('CommitBox', () => {
  const render = (p: { root: string; staged: number; headless: boolean; running?: boolean }): string =>
    renderToStaticMarkup(React.createElement(CommitBox, { running: false, focusAsk: 0, onCommitted: () => {}, ...p }))
  const button = (html: string): string => html.match(/<button[^>]*class="primary git-commit-btn"[^>]*>/)?.[0] ?? ''
  const checkbox = (html: string): string => html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? ''

  it('turns amend off before the first commit', () => {
    expect(checkbox(render({ root: '/a', staged: 1, headless: true }))).toContain('disabled')
    expect(checkbox(render({ root: '/a', staged: 1, headless: false }))).not.toContain('disabled')
  })

  it('turns the button off when there is nothing it could commit', () => {
    expect(button(render({ root: '/empty', staged: 1, headless: false }))).toContain('disabled')
    setDraft('/drafted', 'feat: kept')
    expect(button(render({ root: '/drafted', staged: 1, headless: false }))).not.toContain('disabled')
    expect(button(render({ root: '/drafted', staged: 0, headless: false }))).toContain('disabled')
    expect(button(render({ root: '/drafted', staged: 1, headless: false, running: true }))).toContain('disabled')
  })

  it('starts from the work tree draft', () => {
    setDraft('/drafted2', 'fix: from before')
    expect(render({ root: '/drafted2', staged: 1, headless: false })).toContain('fix: from before')
  })
})

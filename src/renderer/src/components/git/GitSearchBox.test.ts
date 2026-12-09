import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { GitSearchBox } from './GitSearchBox'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string) => key, tm: (m: unknown) => String(m) })
}))

const noop = (): void => {}
const render = (text: string, content: boolean, disabled = false): string =>
  renderToStaticMarkup(React.createElement(GitSearchBox, { text, content, disabled, onText: noop, onContent: noop }))

describe('GitSearchBox', () => {
  it('says what it searches when empty, with no clear button', () => {
    const html = render('', false)
    expect(html).toContain('placeholder="git.search.placeholder"')
    expect(html).toContain('aria-label="git.search.label"')
    expect(html).not.toContain('git.search.clearBox')
  })

  it('offers a clear button once something is typed', () => {
    expect(render('catalog', false)).toContain('aria-label="git.search.clearBox"')
  })

  it('draws 내용 포함 as a toggle that says whether it is on', () => {
    expect(render('', false)).toMatch(/<button[^>]*class="git-search-content"[^>]*aria-pressed="false"[^>]*>git\.search\.content<\/button>/)
    expect(render('', true)).toMatch(/<button[^>]*class="git-search-content on"[^>]*aria-pressed="true"/)
  })

  it('turns the box and the toggle off with no repository or no commit', () => {
    const html = render('', false, true)
    expect(html).toMatch(/<input[^>]*disabled=""/)
    expect(html).toMatch(/<button[^>]*class="git-search-content"[^>]*disabled=""/)
  })

  it('caps the text at 200 characters and clears it on Escape, without closing what holds the panel', () => {
    const src = readFileSync(path.join(__dirname, 'GitSearchBox.tsx'), 'utf8')
    expect(src).toContain('maxLength={200}')
    expect(src).toMatch(/e\.key === 'Escape' && text !== ''\) \{\s*e\.preventDefault\(\)\s*e\.stopPropagation\(\)\s*onText\(''\)/)
  })

  it('sits at the right of the toolbar, and the result bar is styled', () => {
    const css = readFileSync(path.join(__dirname, '../../styles.css'), 'utf8')
    expect(css).toMatch(/\.git-search \{[^}]*margin-left: auto/)
    expect(css).toMatch(/\.git-search-content\.on \{/)
    expect(css).toMatch(/\.git-result-bar \{[^}]*display: flex/)
  })
})

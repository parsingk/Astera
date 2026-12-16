import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { GitPickerMenu } from './GitPicker'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))

const noop = (): void => {}
const html = renderToStaticMarkup(
  React.createElement(GitPickerMenu, {
    current: '/work/astera',
    workTrees: [
      { path: '/work/astera', branch: 'main', main: true },
      { path: '/work/astera-wt', branch: 'feat/git', main: false }
    ],
    opened: [
      { root: '/elsewhere/tools', missing: false, unreachable: false },
      { root: '/elsewhere/gone', missing: true, unreachable: false },
      { root: '/elsewhere/nas', missing: false, unreachable: true }
    ],
    onChoose: noop,
    onForget: noop,
    onOpenOther: noop
  })
)

describe('GitPickerMenu', () => {
  it('lists the work trees, then the opened repositories with a forget button each, then opening another last', () => {
    for (const s of ['astera-wt', 'feat/git', 'tools']) expect(html).toContain(s)
    expect((html.match(/git\.picker\.forget/g) ?? []).length).toBe(3 * 2) // title and aria-label on each
    expect(html.lastIndexOf('git.picker.openOther')).toBeGreaterThan(html.lastIndexOf('gone'))
    expect(html.indexOf('astera-wt')).toBeLessThan(html.indexOf('tools'))
  })

  it('dims an opened repository that cannot be reached now and says so', () => {
    expect(html).toContain('git.picker.unreachable')
  })

  it('dims a missing opened repository and says its folder is gone', () => {
    expect(html).toContain('git.picker.missing')
  })
})

// GitPicker keeps its open state in hooks and the tests run without a DOM, so its keyboard wiring is pinned by text
describe('GitPicker', () => {
  const src = readFileSync(path.join(__dirname, 'GitPicker.tsx'), 'utf8')

  it('returns the keyboard to the picker button when Escape closes the menu', () => {
    expect(src).toMatch(/if \(e\.key === 'Escape'\) \{\s*setOpen\(false\)\s*buttonRef\.current\?\.focus\(\)/)
    expect(src).toMatch(/<button ref=\{buttonRef\} type="button" className="git-picker-btn"/)
  })
})

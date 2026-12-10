import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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

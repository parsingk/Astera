import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? key + JSON.stringify(p) : key) })
}))
const { GitTagDialog } = await import('./GitTagDialog')

const html = renderToStaticMarkup(React.createElement(GitTagDialog, { at: { hash: 'HEAD', label: 'HEAD (main)' }, onSubmit: () => {}, onCancel: () => {} }))

describe('GitTagDialog', () => {
  it('says where the tag goes and what kind a message makes', () => {
    expect(html).toContain('git.tag.at{&quot;label&quot;:&quot;HEAD (main)&quot;}')
    expect(html).toContain('git.tag.kindHint')
    expect(html).toContain('<textarea')
  })

  it('keeps the confirm off with no name', () => {
    expect(html.slice(html.lastIndexOf('<button'))).toContain('disabled')
  })
})

describe('GitTagDialog keyboard', () => {
  const SRC = readFileSync(fileURLToPath(new URL('./GitTagDialog.tsx', import.meta.url)), 'utf8')
  it('keeps Tab inside, closes on Escape and gives the focus back, as the app dialogs do', () => {
    expect(SRC).toMatch(/useDialogFocus\(box, true, \{/)
    expect(SRC).toMatch(/<div ref=\{box\} className="modal [^"]*" role="dialog" aria-modal="true" tabIndex=\{-1\}/)
  })
})

describe('GitTagDialog name field', () => {
  const SRC = readFileSync(fileURLToPath(new URL('./GitTagDialog.tsx', import.meta.url)), 'utf8')
  it('closes on Escape typed in the name, as the branch name question does', () => {
    expect(SRC).toMatch(/if \(e\.key === 'Escape'\) \{\s*e\.preventDefault\(\)\s*onCancel\(\)/)
  })
})

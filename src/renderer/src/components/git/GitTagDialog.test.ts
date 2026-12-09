import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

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

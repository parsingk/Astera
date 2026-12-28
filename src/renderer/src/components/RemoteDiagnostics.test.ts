// 로그와 진단: the block in a remote's detail, the two buttons on the row of one that is off, and the question before a file is
// saved (remote logs and diagnosis design §5.6, §5.7).
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

import { RemoteDiagnostics } from './RemoteDiagnostics'
import { RemoteDiagnoseDialog } from './RemoteDiagnoseDialog'

const D = 'settings.remote.diagnose.'
const L = 'settings.remote.logs.'

describe('RemoteDiagnostics', () => {
  const draw = (p: Partial<Parameters<typeof RemoteDiagnostics>[0]> = {}): string =>
    renderToStaticMarkup(React.createElement(RemoteDiagnostics, { place: 'detail', bytes: 18_874_368, onOpen: () => {}, ...p }))
  it('in the detail: a title with the size, and each button with its line', () => {
    const html = draw()
    for (const key of [`${L}title`, `${L}open`, `${L}openLine`, `${D}save`, `${D}saveLine`]) expect(html, key).toContain(key)
    expect(html).toContain('18.0 MB')
  })
  it('on a row: the two buttons and nothing more', () => {
    const html = draw({ place: 'row', bytes: null })
    expect(html).toContain(`${L}open`)
    expect(html).toContain(`${D}save`)
    for (const key of [`${L}title`, `${L}openLine`, `${D}saveLine`]) expect(html, key).not.toContain(key)
  })
})

describe('RemoteDiagnoseDialog', () => {
  const html = renderToStaticMarkup(React.createElement(RemoteDiagnoseDialog, { name: 'build-box', onSave: () => {}, onClose: () => {} }))
  it('says what goes in, what is left out, what is hidden and what stays', () => {
    expect(html).toContain(`${D}title{&quot;name&quot;:&quot;build-box&quot;}`)
    for (const key of ['in', 'out', 'hidden', 'stays']) {
      expect(html).toContain(`>${D}${key}<`)
      expect(html).toContain(`>${D}${key}.list<`)
    }
  })
  it('the box for what other programs wrote is off, with its warning', () => {
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/)
    expect(html).toContain(`${D}allHint`)
    expect(html).toContain('common.cancel')
    expect(html).toContain(`${D}confirm`)
  })
})

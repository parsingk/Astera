import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))
const { PluginAccessView } = await import('./PluginAccess')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

const GRANTS = {
  id: 'http-client',
  origins: [
    { origin: 'https://api.example.com', access: 'send', private: false, at: 1, by: 'install' },
    { origin: 'http://localhost:3000', access: 'read', private: true, at: 2, by: 'prompt' }
  ],
  secrets: [{ name: 'token', origins: ['https://api.example.com'] }],
  storageBytes: 2048
}

const noop = (): void => {}
const view = (data: unknown, readOnly = false): string =>
  renderToStaticMarkup(
    React.createElement(PluginAccessView, { data: data as never, busy: false, readOnly, onRemoveOrigin: noop, onDeleteSecret: noop, onClear: noop })
  )

describe('what a plugin’s panels were allowed (PE-B part 1)', () => {
  it('lists each origin with its access, a local mark and how it was allowed, each with Remove', () => {
    const html = view(GRANTS)
    expect(html).toContain('https://api.example.com')
    expect(html).toContain(en('settings.plugins.access.send'))
    expect(html).toContain(en('settings.plugins.access.byInstall'))
    expect(html).toContain('http://localhost:3000')
    expect(html).toContain(en('settings.plugins.access.private'))
    expect(html).toContain(en('settings.plugins.access.byPrompt'))
    expect(html.split(`>${en('settings.plugins.access.remove')}<`).length - 1).toBe(3)
  })

  it('lists the panel secrets by name and origins, never a value, and the stored size with Clear', () => {
    const html = view(GRANTS)
    expect(html).toContain('token')
    expect(html).toContain(en('settings.plugins.access.secretTo', { list: 'https://api.example.com' }))
    expect(html).toContain(en('settings.plugins.access.storage', { size: '2.0KB' }))
    expect(html).toContain(`>${en('settings.plugins.access.clear')}<`)
  })

  it('says none for what there is none of, and offers no button when read only', () => {
    const empty = view({ id: 'x', origins: [], secrets: [], storageBytes: 2 })
    expect(empty).toContain(en('settings.plugins.access.none'))
    expect(empty).not.toContain(`>${en('settings.plugins.access.clear')}<`)
    const ro = view(GRANTS, true)
    expect(ro).not.toContain(`>${en('settings.plugins.access.remove')}<`)
    expect(ro).toContain('https://api.example.com')
  })
})

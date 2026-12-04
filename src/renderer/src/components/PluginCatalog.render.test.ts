import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))
const { PluginCatalogView, filterCatalog, installedKey } = await import('./PluginCatalog')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

const HELLO = {
  id: 'astera-hello-panel',
  publisher: 'example',
  name: 'Hello Panel',
  category: 'development',
  trustLevel: 'restricted-ui',
  license: 'Apache-2.0',
  sourceUrl: 'https://example.invalid/hello',
  issuesUrl: 'https://example.invalid/hello/issues',
  latest: { version: '0.2.0', permissions: ['commands.register', 'panels.register'], releaseNotes: 'A sidebar view' },
  installed: { version: '0.1.0', enabled: true, fromCatalog: true },
  newPermissions: ['workspace.read']
}
const DUSK = { id: 'astera-dusk-theme', publisher: 'example', name: 'Dusk', category: 'themes', trustLevel: 'declarative', latest: null, installed: null }
const noop = (): void => {}
const render = (catalog: Record<string, unknown> | null, over: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(React.createElement(PluginCatalogView, { catalog, query: '', category: '', busy: null, onQuery: noop, onCategory: noop, onRefresh: noop, onInstall: noop, onConfigure: noop, onClear: noop, ...over }))

// Found by the PE-D part 3 real run: the catalog was read once when the tab opened, so a plugin removed in the tab (or by
// the CLI) still read as installed there, and its Install was hidden; it is read again when what is installed changes
describe('installedKey', () => {
  it('changes when a plugin is removed, added or changes version, and not when the list is read again unchanged', () => {
    const a = [{ id: 'astera-hello-panel', version: '0.3.0', status: 'ready' }]
    expect(installedKey(a)).toBe(installedKey([{ id: 'astera-hello-panel', version: '0.3.0', status: 'running' }]))
    expect(installedKey([])).not.toBe(installedKey(a))
    expect(installedKey([{ id: 'astera-hello-panel', version: '0.2.0' }])).not.toBe(installedKey(a))
    expect(installedKey([...a, { id: 'b', version: '1.0.0' }])).not.toBe(installedKey(a))
    expect(installedKey(null)).toBe(installedKey(null))
  })
})

// Phase 4 (spec M3): the catalog in Settings, Plugins
describe('PluginCatalogView', () => {
  // PE-C: the official catalog is shown with no setup, and the form for one's own catalog stays reachable
  it('names the official catalog and keeps the form for one’s own catalog reachable', () => {
    const html = render({ configured: true, official: true, url: 'https://o.invalid/index.json', sequence: 1, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.official'))
    expect(html).toContain(en('settings.plugins.catalog.useOwn'))
    expect(html).toContain(`aria-label="${en('settings.plugins.catalog.url')}"`)
    expect(html).toContain(en('settings.plugins.catalog.save'))
    expect(html).not.toContain(en('settings.plugins.catalog.backToOfficial'))
  })

  it('offers to go back to the official catalog while one’s own is in use', () => {
    const html = render({ configured: true, official: false, url: 'https://x.invalid/index.json', sequence: 1, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.backToOfficial'))
    expect(html).not.toContain(en('settings.plugins.catalog.useOwn'))
    expect(html).not.toContain(en('settings.plugins.catalog.official'))
  })

  it('marks an official plugin and counts entries that need a newer Astera', () => {
    const html = render({
      configured: true,
      official: true,
      url: 'u',
      sequence: 1,
      plugins: [{ ...HELLO, official: true }, DUSK],
      unavailable: [{ id: 'x', reason: 'r' }, { id: 'y', version: '1.0.0', reason: 'r' }]
    })
    expect(html.split(`>${en('settings.plugins.catalog.officialBadge')}<`).length - 1).toBe(1)
    expect(html).toContain(en('settings.plugins.catalog.unavailable', { count: 2 }))
  })

  it('shows where the index is from, each plugin’s versions, trust, publisher, license, source and report address', () => {
    const html = render({ configured: true, url: 'https://x.invalid/index.json', sequence: 3, fetchedAt: Date.UTC(2026, 10, 27), expired: false, plugins: [HELLO, DUSK] })
    expect(html).toContain('https://x.invalid/index.json')
    expect(html).toContain(en('settings.plugins.catalog.latest', { version: '0.2.0' }))
    expect(html).toContain(en('settings.plugins.catalog.installedVersion', { version: '0.1.0' }))
    expect(html).toContain(en('settings.plugins.trust.restrictedUi'))
    expect(html).toContain(en('settings.plugins.catalog.publisher', { publisher: 'example' }))
    expect(html).toContain('Apache-2.0')
    expect(html).toContain('https://example.invalid/hello/issues')
    expect(html).toContain('A sidebar view')
    expect(html).toContain(en('settings.plugins.catalog.update', { version: '0.2.0' }))
    expect(html).toContain(en('settings.plugins.catalog.newPermissions', { list: en('settings.plugins.perm.workspace.read') }))
    expect(html).toContain(en('settings.plugins.catalog.noVersion'))
  })

  it('shows no download count or rating', () => {
    expect(render({ configured: true, url: 'u', sequence: 1, plugins: [HELLO] })).not.toMatch(/downloads|rating|★/i)
  })

  it('warns when the index expired and when the last refresh failed, and marks a revoked install', () => {
    const html = render({ configured: true, url: 'u', sequence: 1, expired: true, problem: 'the index is not a file', plugins: [{ ...HELLO, installedRevoked: 'leaks a token' }] })
    expect(html).toContain(en('settings.plugins.catalog.expired'))
    expect(html).toContain(en('settings.plugins.catalog.problem', { problem: 'the index is not a file' }))
    expect(html).toContain(en('settings.plugins.catalog.revoked', { reason: 'leaks a token' }))
  })

  it('offers no install from an expired index', () => {
    expect(render({ configured: true, url: 'u', sequence: 1, expired: true, plugins: [HELLO] })).not.toContain(en('settings.plugins.catalog.update', { version: '0.2.0' }))
  })
})

describe('filterCatalog', () => {
  it('finds by id, name or publisher, and by category', () => {
    expect(filterCatalog([HELLO, DUSK], 'dusk', '').map((p) => p.id)).toEqual(['astera-dusk-theme'])
    expect(filterCatalog([HELLO, DUSK], 'EXAMPLE', '').map((p) => p.id)).toEqual(['astera-hello-panel', 'astera-dusk-theme'])
    expect(filterCatalog([HELLO, DUSK], '', 'themes').map((p) => p.id)).toEqual(['astera-dusk-theme'])
  })
})

// Phase 4 final review I5, m14 and the index's own expiry
describe('PluginCatalogView, final review fixes', () => {
  it('says why the catalog could not be read and offers to read it again, instead of reading for ever (I5)', () => {
    const html = render(null, { failure: 'The Host is not running.' })
    expect(html).toContain('The Host is not running.')
    expect(html).toContain(en('settings.plugins.catalog.retry'))
    expect(html).not.toContain(en('settings.plugins.catalog.reading'))
  })

  it('offers no update to an older version than the one installed (m14)', () => {
    const html = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, latest: { version: '1.0.0', permissions: [] }, installed: { version: '2.0.0', enabled: true, fromCatalog: false }, newPermissions: [] }] })
    expect(html).not.toContain(en('settings.plugins.catalog.update', { version: '1.0.0' }))
    expect(html).toContain(en('settings.plugins.catalog.newerInstalled'))
  })

  // PE-D part 2a: the Host's automatic check, and what to install instead of a revoked version
  it('shows the automatic check switch, says when it is off, and what to install instead of a revoked version', () => {
    const on = render({ configured: true, url: 'u', sequence: 1, plugins: [], autoCheck: true })
    expect(on).toContain(en('settings.plugins.catalog.autoCheck'))
    expect(on).not.toContain(en('settings.plugins.catalog.autoCheckOff'))
    expect(render({ configured: true, url: 'u', sequence: 1, plugins: [], autoCheck: false })).toContain(en('settings.plugins.catalog.autoCheckOff'))
    const revoked = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installedRevoked: 'leaks a token' }] })
    expect(revoked).toContain(en('settings.plugins.replacement', { version: '0.2.0' }))
    // Final review minor 15: an install from elsewhere gets the softer warning, and no advice to install instead
    const elsewhere = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installedCatalogRevoked: 'leaks a token' }] })
    expect(elsewhere).toContain(en('settings.plugins.catalogRevoked', { reason: 'leaks a token' }))
    expect(elsewhere).not.toContain(en('settings.plugins.replacement', { version: '0.2.0' }))
  })

  it('shows when the index stops being good to install from', () => {
    const html = render({ configured: true, url: 'u', sequence: 1, fetchedAt: Date.UTC(2026, 10, 27), expires: Date.UTC(2027, 0, 1), plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.expires', { when: new Date(Date.UTC(2027, 0, 1)).toLocaleDateString() }))
  })
})

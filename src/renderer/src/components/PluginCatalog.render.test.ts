import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))
const { CatalogSourceView, PluginCatalogView, CatalogPluginDialog, cardPressOpens, filterCatalog, installedKey, replacementFilter, catalogPage, CATALOG_PAGE_SIZE, needsFirstRead } = await import(
  './PluginCatalog'
)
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
/** Every plugin, whatever runs here: the tests before PE-E read the whole list. */
const ALL = { query: '', category: '', source: 'all', trust: '', shows: 'all' } as const
const render = (catalog: Record<string, unknown> | null, over: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(
    React.createElement(PluginCatalogView, { catalog, filter: ALL, onFilter: noop, progress: [], onCancel: noop, busy: null, onRefresh: noop, onInstall: noop, ...over })
  )
/** A plugin's dialog, as its card opens it (the person, 2026-12-08). */
const dialog = (entry: Record<string, unknown>, over: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(
    React.createElement(CatalogPluginDialog, {
      entry,
      plugins: [entry],
      expired: false,
      sequence: 1,
      verifiedAt: null,
      busy: null,
      onInstall: noop,
      onCancel: noop,
      onShowReplacement: noop,
      onClose: noop,
      ...over
    })
  )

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
  // PE-C: the official catalog is shown with no setup; one's own is named by its address. The form for one's own catalog
  // and the automatic check are on the Advanced tab since the person chose the B mockup (2026-12-08)
  it('names the official catalog, or one’s own by its address, with no settings of the catalog on this tab', () => {
    const html = render({ configured: true, official: true, url: 'https://o.invalid/index.json', sequence: 1, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.official'))
    const own = render({ configured: true, official: false, url: 'https://x.invalid/index.json', sequence: 1, plugins: [] })
    expect(own).not.toContain(en('settings.plugins.catalog.official'))
    expect(own).toContain('https://x.invalid/index.json')
    for (const html2 of [html, own])
      for (const key of ['settings.plugins.catalog.useOwn', 'settings.plugins.catalog.backToOfficial', 'settings.plugins.catalog.autoCheck'] as const) expect(html2, key).not.toContain(en(key))
  })

  it('draws each card with its rail icon when the plugin is installed and has one, the puzzle otherwise', () => {
    const html = render({ configured: true, url: 'u', sequence: 1, plugins: [HELLO, DUSK] }, { iconOf: (id: string) => (id === HELLO.id ? 'database' : undefined) })
    expect(html.match(/class="plugin-tile"/g)).toHaveLength(2)
    expect(html).toContain('lucide-database')
    expect(html).toContain('lucide-puzzle')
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

  it('shows where the index is from, and each plugin’s versions and trust on its card', () => {
    const html = render({ configured: true, url: 'https://x.invalid/index.json', sequence: 3, fetchedAt: Date.UTC(2026, 10, 27), expired: false, plugins: [HELLO, DUSK] })
    expect(html).toContain('https://x.invalid/index.json')
    expect(html).toContain(en('settings.plugins.catalog.latest', { version: '0.2.0' }))
    expect(html).toContain(en('settings.plugins.catalog.installedVersion', { version: '0.1.0' }))
    expect(html).toContain(en('settings.plugins.trust.restrictedUi'))
    expect(html).toContain(en('settings.plugins.catalog.update', { version: '0.2.0' }))
    expect(html).toContain(en('settings.plugins.catalog.noVersion'))
  })

  it('shows a plugin’s publisher, license, id, source and report address in its dialog’s overview, its permissions and notes in their tabs', () => {
    const html = dialog({ ...HELLO, versions: [{ version: '0.2.0', releaseNotes: 'A sidebar view' }] })
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.publisher')}</dt><dd>example</dd>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.license')}</dt><dd>Apache-2.0</dd>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.id')}</dt><dd><span class="plugin-catalog-id">astera-hello-panel</span></dd>`)
    // An address is shown without its https://, whole on hover
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.source')}</dt><dd><span class="plugin-catalog-value" title="https://example.invalid/hello">example.invalid/hello</span>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.report')}</dt><dd><span class="plugin-catalog-value" title="https://example.invalid/hello/issues">example.invalid/hello/issues</span>`)
    expect(html).toContain('A sidebar view')
    for (const p of ['commands.register', 'panels.register'] as const) expect(html).toContain(`<li class="plugin-catalog-perm">${en(`settings.plugins.perm.${p}`)}</li>`)
    expect(html).toContain(en('settings.plugins.catalog.newPermissions', { list: en('settings.plugins.perm.workspace.read') }))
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
    expect(filterCatalog([HELLO, DUSK], { ...ALL, query: 'dusk' }).map((p) => p.id)).toEqual(['astera-dusk-theme'])
    expect(filterCatalog([HELLO, DUSK], { ...ALL, query: 'EXAMPLE' }).map((p) => p.id)).toEqual(['astera-hello-panel', 'astera-dusk-theme'])
    expect(filterCatalog([HELLO, DUSK], { ...ALL, category: 'themes' }).map((p) => p.id)).toEqual(['astera-dusk-theme'])
  })

  // PE-E part 1 (spec §6.1 Discover): by description and tags, by source and trust level, and what runs here
  it('filters by source, trust and what runs here, and finds by description and tags', () => {
    const LINT = { id: 'astera-lint', publisher: 'acme', name: 'Lint', category: 'quality', trustLevel: 'trusted', description: 'Checks the code style', tags: ['eslint'], latest: { version: '1.0.0' }, installed: null }
    const plugins = [{ ...HELLO, official: true }, DUSK, LINT]
    const ids = (f: Record<string, unknown>): unknown[] => filterCatalog(plugins, { ...ALL, ...f }).map((p) => p.id)
    expect(ids({ query: 'code style' })).toEqual(['astera-lint'])
    expect(ids({ query: 'ESLINT' })).toEqual(['astera-lint'])
    expect(ids({ source: 'official' })).toEqual(['astera-hello-panel'])
    expect(ids({ source: 'community' })).toEqual(['astera-dusk-theme', 'astera-lint'])
    expect(ids({ trust: 'trusted' })).toEqual(['astera-lint'])
    expect(ids({ trust: 'declarative' })).toEqual(['astera-dusk-theme'])
    // Dusk has no version this Astera runs and is not installed
    expect(ids({ shows: 'runs' })).toEqual(['astera-hello-panel', 'astera-lint'])
  })
})

// PE-E part 1: finding a plugin, judging it, and seeing and stopping its install
describe('PluginCatalogView, discover and details', () => {
  const RUNS = { ...ALL, shows: 'runs' }
  it('says the official catalog has no plugins yet', () => {
    const html = render({ configured: true, official: true, url: 'u', sequence: 2, plugins: [] }, { filter: RUNS })
    expect(html).toContain(en('settings.plugins.catalog.officialEmpty'))
    expect(html).not.toContain(en('settings.plugins.catalog.empty'))
    // One's own catalog with nothing that matches still says nothing was found
    expect(render({ configured: true, url: 'u', sequence: 2, plugins: [DUSK] }, { filter: RUNS })).toContain(en('settings.plugins.catalog.empty'))
    // Found by the PE-E part 1 real run: an official index never read is not known to be empty; the head says it was not
    // read, and no line claims what it lists
    const unread = render({ configured: true, official: true, url: 'u', plugins: [] }, { filter: RUNS })
    expect(unread).toContain(en('settings.plugins.catalog.notRead'))
    expect(unread).not.toContain(en('settings.plugins.catalog.officialEmpty'))
    expect(unread).not.toContain(en('settings.plugins.catalog.empty'))
    // Final review minor 4: entries a newer Astera can read are not "no plugins yet"
    const newer = render({ configured: true, official: true, url: 'u', sequence: 3, plugins: [], unavailable: [{ id: 'x', reason: 'r' }] }, { filter: RUNS })
    expect(newer).not.toContain(en('settings.plugins.catalog.officialEmpty'))
    expect(newer).toContain(en('settings.plugins.catalog.empty'))
  })

  // Final review I2: under "all", an entry with no version for this Astera says why
  it('a card with no version for this Astera says why its newest cannot be used', () => {
    const entry = (needs: string, extra: Record<string, unknown>) => ({
      ...DUSK,
      unusable: { '2.0.0': needs, '1.0.0': needs },
      versions: [{ version: '1.0.0', asteraRange: '>=8.0.0' }, { version: '2.0.0', asteraRange: '>=9.0.0', ...extra }]
    })
    const astera = render({ configured: true, url: 'u', sequence: 1, plugins: [entry('astera', {})] })
    expect(astera).toContain(en('settings.plugins.catalog.noVersion'))
    expect(astera).toContain(en('settings.plugins.catalog.needsAstera', { range: '&gt;=9.0.0' }))
    const platform = render({ configured: true, url: 'u', sequence: 1, plugins: [entry('platform', { platforms: [{ os: 'linux', arch: 'x64' }] })] })
    expect(platform).toContain(en('settings.plugins.catalog.notThisPlatform'))
  })

  it('lists what needs a newer Astera under all, with no install', () => {
    const catalog = { configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installed: null }], unavailable: [{ id: 'astera-next', reason: 'needs a newer Astera (category games)' }] }
    expect(render(catalog, { filter: RUNS })).not.toContain('astera-next')
    const html = render(catalog, { filter: ALL })
    expect(html).toContain(en('settings.plugins.catalog.unavailableRow', { id: 'astera-next', reason: 'needs a newer Astera (category games)' }))
    // The one install button is Hello's: an unavailable row has none
    expect(html.split(`>${en('settings.plugins.catalog.install')}<`).length - 1).toBe(1)
    // Found by the PE-E part 1 real run: the row stayed under a filter that found nothing. It names no category, source
    // or trust level, so it shows only while none is chosen, and only when the search matches its id
    const row = en('settings.plugins.catalog.unavailableRow', { id: 'astera-next', reason: 'needs a newer Astera (category games)' })
    expect(render(catalog, { filter: { ...ALL, query: 'NEXT' } })).toContain(row)
    for (const f of [{ query: 'hello' }, { source: 'official' }, { source: 'community' }, { trust: 'trusted' }, { category: 'themes' }])
      expect(render(catalog, { filter: { ...ALL, ...f } }), JSON.stringify(f)).not.toContain(row)
  })

  it('the dialog shows verification, what it runs on, docs and the changelog with a revoked version marked', () => {
    const sha = 'ab'.repeat(32)
    const entry = {
      ...HELLO,
      publisherName: 'Example Org',
      docsUrl: 'https://example.invalid/hello/docs',
      revokedVersions: { '0.0.9': 'leaks a token' },
      unusable: { '0.3.0': 'platform' },
      latest: { version: '0.2.0', asteraRange: '>=1.5.0', apiVersion: '2', platforms: [{ os: 'win32', arch: 'x64' }, { os: 'darwin', arch: 'arm64' }], sha256: sha, permissions: [], releaseNotes: 'A sidebar view' },
      versions: [
        { version: '0.0.9', releaseNotes: 'Old' },
        { version: '0.2.0', releaseNotes: 'A sidebar view' },
        { version: '0.1.0', releaseNotes: 'First' },
        { version: '0.3.0', releaseNotes: 'Linux only', platforms: [{ os: 'linux', arch: 'x64' }] }
      ]
    }
    const fetchedAt = Date.UTC(2026, 11, 4)
    const when = new Date(fetchedAt).toLocaleString()
    const html = dialog(entry, { sequence: 7, verifiedAt: when })
    // The name first, the id after it in the labels' colour (the C mockup, the person 2026-12-08)
    expect(html).toContain(`<dd>Example Org <span class="plugin-catalog-dim">(example)</span></dd>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.signature')}</dt><dd>`)
    expect(html).toContain(en('settings.plugins.catalog.signedIndex', { sequence: 7, when }))
    // The sha256 shortened to its ends, whole on hover
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.package')}</dt><dd><span class="plugin-catalog-value plugin-catalog-sha" title="${sha}">sha256 ${'ab'.repeat(4)}…${'ab'.repeat(4)}</span>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.runsOn')}</dt><dd>Astera &gt;=1.5.0 · win32/x64, darwin/arm64</dd>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.apiVersion')}</dt><dd>2</dd>`)
    expect(html).toContain(`<dt>${en('settings.plugins.catalog.field.docs')}</dt><dd><span class="plugin-catalog-value" title="https://example.invalid/hello/docs">example.invalid/hello/docs</span>`)
    expect(html).toContain(`>${en('settings.plugins.catalog.changelog')}<`)
    expect(html).toContain(en('settings.plugins.catalog.revokedVersion', { version: '0.0.9', reason: 'leaks a token' }))
    // A version for another platform says where it runs (PE-E part 1 real run); the latest is marked
    expect(html).toContain(`>0.3.0</span><span class="plugin-inspector-dim">linux/x64</span>`)
    expect(html).toContain(`>0.2.0</span><span class="plugin-catalog-latest">${en('settings.plugins.catalog.latestTag')}</span>`)
    expect(html.split('plugin-catalog-latest').length - 1).toBe(1)
    expect(html).toContain(en('settings.plugins.catalog.notThisPlatform'))
    const order = ['0.3.0', '0.2.0', '0.1.0', '0.0.9'].map((v) => html.indexOf(`>${v}<`))
    expect(order.every((i) => i > 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    const anywhere = dialog({ ...entry, latest: { ...entry.latest, platforms: undefined } })
    expect(anywhere).toContain(`<dd>Astera &gt;=1.5.0 · ${en('settings.plugins.catalog.everyPlatform')}</dd>`)
  })

  it('a card being installed shows its stage and Cancel, and no Cancel once it is placing', () => {
    const catalog = { configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installed: null }] }
    const cancel = `>${en('settings.plugins.progress.cancel')}<`
    const downloading = render(catalog, { busy: 'astera-hello-panel', progress: [{ id: 'astera-hello-panel', stage: 'downloading', bytes: 1024, total: 2048, startedAt: 1, cancellable: true }] })
    expect(downloading).toContain(en('settings.plugins.progress.downloading', { got: '1.0KB', total: '2.0KB' }))
    expect(downloading).toContain(cancel)
    // Cancel works while every other button waits on the install
    expect(downloading).toMatch(new RegExp(`<button(?![^>]*disabled)[^>]*${cancel}`))
    const placing = render(catalog, { busy: 'astera-hello-panel', progress: [{ id: 'astera-hello-panel', stage: 'committing', startedAt: 1, cancellable: false }] })
    expect(placing).toContain(en('settings.plugins.progress.committing'))
    expect(placing).not.toContain(cancel)
    // Another plugin's install shows nothing on this card
    expect(render(catalog, { progress: [{ id: 'other', stage: 'copying', startedAt: 1, cancellable: true }] })).not.toContain(cancel)
    // Final review minor 2: a cancel taken says so, with no Cancel to press again
    const cancelling = render(catalog, { busy: 'astera-hello-panel', progress: [{ id: 'astera-hello-panel', stage: 'copying', startedAt: 1, cancellable: false, cancelling: true }] })
    expect(cancelling).toContain(en('settings.plugins.progress.cancelling'))
    expect(cancelling).not.toContain(cancel)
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
    const entry = { ...HELLO, latest: { version: '1.0.0', permissions: [] }, installed: { version: '2.0.0', enabled: true, fromCatalog: false }, newPermissions: [] }
    expect(render({ configured: true, url: 'u', sequence: 1, plugins: [entry] })).not.toContain(en('settings.plugins.catalog.update', { version: '1.0.0' }))
    const html = dialog(entry)
    expect(html).not.toContain(en('settings.plugins.catalog.update', { version: '1.0.0' }))
    expect(html).toContain(en('settings.plugins.catalog.newerInstalled'))
  })

  // PE-D part 2a: what to install instead of a revoked version
  it('says what to install instead of a revoked version', () => {
    const revoked = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installedRevoked: 'leaks a token' }] })
    expect(revoked).toContain(en('settings.plugins.replacement', { version: '0.2.0' }))
    // Final review minor 15: an install from elsewhere gets the softer warning, and no advice to install instead
    const elsewhere = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installedCatalogRevoked: 'leaks a token' }] })
    expect(elsewhere).toContain(en('settings.plugins.catalogRevoked', { reason: 'leaks a token' }))
    expect(elsewhere).not.toContain(en('settings.plugins.replacement', { version: '0.2.0' }))
  })

  // PE-J design §2: a deprecated plugin is marked, said why, listed after the others and still installable
  describe('a deprecated plugin', () => {
    const OLD = { ...HELLO, id: 'astera-old', name: 'Old', installed: null, newPermissions: undefined, deprecated: { reason: 'Moved to Next', replacement: 'astera-next' } }
    const NEXT = { ...HELLO, id: 'astera-next', name: 'Next Panel', installed: null, newPermissions: undefined }
    const GONE = { ...HELLO, id: 'astera-gone', name: 'Gone', installed: null, newPermissions: undefined, deprecated: { reason: 'Unmaintained' } }

    it('puts deprecated plugins after the others it finds, keeping each group’s order', () => {
      expect(filterCatalog([OLD, NEXT, GONE, DUSK], ALL).map((p) => p.id)).toEqual(['astera-next', 'astera-dusk-theme', 'astera-old', 'astera-gone'])
      expect(filterCatalog([OLD, NEXT, GONE], { ...ALL, query: 'old' }).map((p) => p.id)).toEqual(['astera-old'])
    })

    it('shows a deprecated plugin’s badge and reason, and a button that finds its replacement', () => {
      const html = render({ configured: true, url: 'u', sequence: 1, plugins: [OLD, NEXT, GONE] })
      expect(html).toContain('plugin-trust is-deprecated')
      expect(html).toContain(en('settings.plugins.catalog.deprecatedBadge'))
      expect(html).toContain(en('settings.plugins.deprecated', { reason: 'Moved to Next' }))
      expect(html).toContain(en('settings.plugins.catalog.showReplacement', { name: 'Next Panel' }))
      expect(html).toContain(en('settings.plugins.deprecated', { reason: 'Unmaintained' }))
      // One button: the plugin with no replacement has none
      expect(html.split('plugin-catalog-replacement').length).toBe(2)
      expect(replacementFilter('astera-next')).toEqual({ ...ALL, category: '', source: 'all', trust: '', shows: 'all', query: 'astera-next' })
    })

    it('still offers to install a deprecated plugin', () => {
      const html = render({ configured: true, url: 'u', sequence: 1, plugins: [GONE] })
      expect(html).toContain(en('settings.plugins.catalog.install'))
    })
  })

  // The person, 2026-12-08: the index's address, number, read time and expiry were not needed in the head; it names the
  // catalog and has Refresh. The expired and problem warnings stay, and a plugin's details still name the index it was
  // verified in
  it('names the catalog and offers Refresh, with no address, number, read time or expiry in the head', () => {
    const fetchedAt = Date.UTC(2026, 10, 27)
    const expires = Date.UTC(2027, 2, 8)
    const html = render({ configured: true, official: true, url: 'https://o.invalid/index.json', sequence: 4, fetchedAt, expires, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.official'))
    expect(html).toContain(en('settings.plugins.catalog.refresh'))
    expect(html).not.toContain('https://o.invalid/index.json')
    expect(html).not.toContain(new Date(fetchedAt).toLocaleString())
    expect(html).not.toContain(new Date(expires).toLocaleDateString())
    expect(html).not.toContain('plugin-catalog-from')
  })

  // The person, 2026-12-08: Refresh is the refresh icon, named for a screen reader and on hover; its icon turns while it
  // reads
  it('offers Refresh as the refresh icon, turning and waiting while the catalog is read again', () => {
    const catalog = { configured: true, official: true, url: 'u', sequence: 4, plugins: [] }
    const head = (html: string): string => html.slice(html.indexOf('plugin-catalog-head'), html.indexOf('plugin-catalog-filter'))
    const idle = head(render(catalog))
    expect(idle).toMatch(new RegExp(`<button class="plugin-icon-btn" aria-label="${en('settings.plugins.catalog.refresh')}" title="${en('settings.plugins.catalog.refresh')}"><svg[^>]*lucide-refresh-cw`))
    expect(idle).not.toContain(`>${en('settings.plugins.catalog.refresh')}<`)
    const reading = head(render(catalog, { busy: 'refresh' }))
    expect(reading).toMatch(new RegExp(`<button class="plugin-icon-btn" aria-label="${en('settings.plugins.catalog.refreshing')}" title="${en('settings.plugins.catalog.refreshing')}" disabled=""><svg[^>]*class="[^"]*plugin-catalog-refreshing`))
  })
})

// The person, 2026-12-08: the catalog shows a beat late as its tab opens, and Docker Explorer's card was smaller than the
// others; a reading line with the app's spinner, and every card one size whatever it says and however many there are
describe('the catalog while it is read, and its cards', () => {
  it('says it is reading with the app’s spinner, in the list area, while the catalog is read', () => {
    const html = render(null)
    expect(html).toMatch(/class="plugin-catalog-list is-empty"><p class="settings-hint plugin-catalog-reading" role="status"><span class="loading-spinner small" aria-hidden="true"><\/span>/)
    expect(html).toContain(en('settings.plugins.catalog.reading'))
    // An official index the Host never read, read as the tab opens
    const first = render({ official: true, url: 'u', plugins: [] }, { busy: 'refresh' })
    expect(first).toMatch(/<p class="settings-hint plugin-catalog-reading" role="status"><span class="loading-spinner small" aria-hidden="true"><\/span>/)
    expect(first).toContain(en('settings.plugins.catalog.refreshing'))
    // Not being read, it says so with no spinner
    expect(render({ official: true, url: 'u', plugins: [] })).not.toContain('loading-spinner')
  })

  it('draws a plugin not installed with the icon its catalog entry names; an installed one’s own rail icon wins', () => {
    const html = render(
      { configured: true, url: 'u', sequence: 1, plugins: [{ ...DUSK, icon: 'palette' }, { ...HELLO, icon: 'database' }, { ...HELLO, id: 'astera-x', icon: 'not-an-icon' }] },
      { iconOf: (id: string) => (id === HELLO.id ? 'server' : undefined) }
    )
    expect(html).toContain('lucide-palette')
    expect(html).toContain('lucide-server')
    expect(html).not.toContain('lucide-database')
    expect(html).toContain('lucide-puzzle')
  })

  it('lays out every card in the same parts: title, badges, a body with the notices before the description, and the foot', () => {
    const OLD = { ...HELLO, id: 'astera-old', name: 'Old', installed: null, newPermissions: undefined, description: 'The old one', deprecated: { reason: 'Moved to Next', replacement: 'astera-next' } }
    const NEXT = { ...HELLO, id: 'astera-next', name: 'Next Panel', installed: null, newPermissions: undefined }
    const html = render({ configured: true, url: 'u', sequence: 1, plugins: [OLD, NEXT, DUSK] })
    for (const part of ['plugin-catalog-title', 'plugin-catalog-badges', 'plugin-catalog-body', 'plugin-catalog-foot']) expect(html.match(new RegExp(`class="${part}"`, 'g')), part).toHaveLength(3)
    // The badges have a row of their own, so a long name never pushes them onto a second line
    expect(html).not.toMatch(/class="plugin-catalog-title">(?:(?!class="plugin-catalog-badges").)*class="plugin-trust/)
    // A deprecated plugin is listed last
    const old = html.slice(html.lastIndexOf('class="plugin-catalog-card"'))
    expect(old).toContain('<strong title="Old">Old</strong>')
    const notice = en('settings.plugins.deprecated', { reason: 'Moved to Next' })
    // A notice is one line, cut short with its whole text on hover and in full in the plugin's dialog
    expect(old).toContain(`title="${notice}"`)
    expect(old.indexOf(notice)).toBeLessThan(old.indexOf('The old one'))
    // The replacement is a line of the body under its notice, leaving the foot to the versions and Install; the two lines
    // leave no room for the description on the card, which the plugin's dialog shows
    expect(old).toMatch(/class="plugin-catalog-body">(?:(?!class="plugin-catalog-foot").)*plugin-catalog-replacement(?:(?!class="plugin-catalog-foot").)*class="plugin-catalog-desc is-folded"/)
    expect(old.indexOf(notice)).toBeLessThan(old.indexOf('plugin-catalog-replacement'))
  })

  it('gives the description the lines the notices leave: two, one beside a notice, none beside two', () => {
    const desc = (over: Record<string, unknown>): string => {
      const html = render({ configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, description: 'What it does', ...over }] })
      return /class="(plugin-catalog-desc[^"]*)"/.exec(html)?.[1] ?? ''
    }
    expect(desc({})).toBe('plugin-catalog-desc')
    expect(desc({ installedCatalogRevoked: 'leaks a token' })).toBe('plugin-catalog-desc is-one-line')
    expect(desc({ installedCatalogRevoked: 'leaks a token', deprecated: { reason: 'Unmaintained' } })).toBe('plugin-catalog-desc is-folded')
  })

  it('a card being installed shows its stage inside its body, keeping its size', () => {
    const catalog = { configured: true, url: 'u', sequence: 1, plugins: [{ ...HELLO, installed: null }] }
    const html = render(catalog, { busy: 'astera-hello-panel', progress: [{ id: 'astera-hello-panel', stage: 'copying', startedAt: 1, cancellable: true }] })
    expect(html).toMatch(/class="plugin-catalog-body">(?:(?!class="plugin-catalog-foot").)*plugin-progress/)
  })

  it('holds a card to one height, gives the body what is left, and shows the card can be pressed', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    // The rule whose selector starts its line: `.x {`, never the `.y .x {` of another
    const rule = (selector: string): string => {
      const at = css.indexOf(`\n${selector} {`)
      expect(at, selector).toBeGreaterThan(-1)
      return css.slice(at, css.indexOf('}', at))
    }
    const card = rule('.plugin-catalog-card')
    expect(card).toMatch(/(?:^|[;{\s])height:\s*\d+px/)
    expect(card).toMatch(/cursor:\s*pointer/)
    // The card has no details of its own to open any more: its plugin's dialog shows them (the person, 2026-12-08)
    expect(css).not.toContain('plugin-catalog-details')
    // Under the pointer its border stands out, and the keyboard's place on its name rings the whole card
    // The colour the filter row's lists take under the pointer: --line is --line-soft in Umbra, and showed nothing (found on
    // screen, 2026-12-08)
    expect(rule('.plugin-catalog-card:hover')).toMatch(/border-color:\s*var\(--text-faint\)/)
    expect(rule('.plugin-catalog-card:has(.plugin-catalog-open:focus-visible)')).toMatch(/box-shadow:\s*0 0 0 2px var\(--ring\)/)
    // One ring: the name itself draws none of every button's (found on screen, 2026-12-08)
    const name = rule('.plugin-catalog-open:focus-visible')
    expect(name).toMatch(/outline:\s*none/)
    expect(name).toMatch(/box-shadow:\s*none/)
    // The dialog scrolls inside itself when what it says is taller than the window
    const box = rule('.modal.plugin-catalog-dialog')
    expect(box).toMatch(/max-height:\s*calc\(100vh - \d+px\)/)
    expect(box).toMatch(/overflow-y:\s*auto/)
    // Opened, the focus is on the dialog itself, which draws no ring: a press with the mouse ringed its Close (found on
    // screen, 2026-12-08)
    expect(rule('.modal.plugin-catalog-dialog:focus')).toMatch(/outline:\s*none/)
    const body = rule('.plugin-catalog-body')
    expect(body).toMatch(/flex:\s*1 1 0/)
    expect(body).toMatch(/min-height:\s*0/)
    expect(body).toMatch(/overflow:\s*hidden/)
    expect(rule('.plugin-catalog-badges')).toMatch(/white-space:\s*nowrap/)
    expect(rule('.plugin-catalog-title strong')).toMatch(/text-overflow:\s*ellipsis/)
    // The foot is as tall with a button as without, so the versions line sits in one place on every card
    expect(rule('.plugin-catalog-foot')).toMatch(/(?:^|[;{\s])height:\s*\d+px/)
    expect(rule('.plugin-catalog-desc.is-one-line')).toMatch(/-webkit-line-clamp:\s*1/)
    expect(rule('.plugin-catalog-desc.is-folded')).toMatch(/display:\s*none/)
  })
})

// The person, 2026-12-08: a card is pressed as a whole, not a details line in it, and opens its plugin in a dialog that
// says everything, from its icon and name down
describe('a card opens its plugin in a dialog', () => {
  it('has no details line; its name is the button a keyboard reaches, saying it opens a dialog', () => {
    const html = render({ configured: true, url: 'u', sequence: 1, plugins: [HELLO] })
    expect(html).not.toContain('<details class="plugin-catalog-details"')
    expect(html).not.toContain('<summary')
    expect(html).toMatch(/<button class="plugin-catalog-open" aria-haspopup="dialog"><strong title="Hello Panel">Hello Panel<\/strong><\/button>/)
    // Nothing of the dialog is drawn until a card is pressed
    expect(html).not.toContain('role="dialog"')
    expect(html).not.toContain('plugin-catalog-dialog-panels')
  })

  it('opens for a press anywhere on the card but its install button and its replacement link', () => {
    const at = (pressed: { className: string } | null) => ({ closest: () => (pressed === null ? null : { classList: { contains: (c: string) => pressed.className.split(' ').includes(c) } }) })
    expect(cardPressOpens(at(null))).toBe(true)
    expect(cardPressOpens(at({ className: 'plugin-catalog-open' }))).toBe(true)
    expect(cardPressOpens(at({ className: 'primary' }))).toBe(false)
    expect(cardPressOpens(at({ className: 'plugin-catalog-replacement' }))).toBe(false)
  })

  it('is a modal dialog named by the plugin, its icon and name first, then badges, notices in full, description, versions and Install', () => {
    const OLD = { ...HELLO, official: true, installed: null, newPermissions: undefined, description: 'What it does', icon: 'database', deprecated: { reason: 'Moved to Next', replacement: 'astera-next' } }
    const NEXT = { ...HELLO, id: 'astera-next', name: 'Next Panel', installed: null }
    const html = dialog(OLD, { plugins: [OLD, NEXT] })
    expect(html).toMatch(/^<div class="modal-backdrop"><div class="modal plugin-catalog-dialog" role="dialog" aria-modal="true" aria-labelledby="([^"]+)" tabindex="-1">/)
    const labelled = /aria-labelledby="([^"]+)"/.exec(html)?.[1]
    expect(html).toContain(`<h2 id="${labelled}">Hello Panel</h2>`)
    expect(html).toContain('lucide-database')
    expect(html).toMatch(new RegExp(`<button class="plugin-icon-btn" aria-label="${en('common.close')}" title="${en('common.close')}"`))
    const notice = en('settings.plugins.deprecated', { reason: 'Moved to Next' })
    const order = ['lucide-database', '<h2', en('settings.plugins.catalog.officialBadge'), notice, en('settings.plugins.catalog.showReplacement', { name: 'Next Panel' }), 'What it does', en('settings.plugins.catalog.latest', { version: '0.2.0' }), `>${en('settings.plugins.catalog.install')}<`, 'role="tablist"', `<dt>${en('settings.plugins.catalog.field.publisher')}</dt>`, 'astera-hello-panel</span>'].map((s) => html.indexOf(s))
    expect(order.every((i) => i > 0), JSON.stringify(order)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // A notice is not cut short in the dialog
    expect(html).not.toContain('plugin-catalog-notice')
  })

  it('draws an installed plugin with its own rail icon, and offers going back to an older version', () => {
    const html = dialog({ ...HELLO, icon: 'database', older: ['0.0.9'] }, { iconOf: () => 'server' })
    expect(html).toContain('lucide-server')
    expect(html).not.toContain('lucide-database')
    expect(html).toContain(en('settings.plugins.catalog.goBack'))
    // An expired index offers neither Update nor going back
    const expired = dialog({ ...HELLO, older: ['0.0.9'] }, { expired: true })
    expect(expired).not.toContain(en('settings.plugins.catalog.update', { version: '0.2.0' }))
    expect(expired).not.toContain(en('settings.plugins.catalog.goBack'))
  })

  it('shows the install under way with its Cancel, and the buttons waiting on it', () => {
    const html = dialog({ ...HELLO, installed: null }, { busy: 'astera-hello-panel', progress: { id: 'astera-hello-panel', stage: 'copying', startedAt: 1, cancellable: true } })
    expect(html).toContain('plugin-progress')
    expect(html).toContain(`>${en('settings.plugins.progress.cancel')}<`)
    expect(html).toMatch(new RegExp(`<button class="primary" disabled="">${en('settings.plugins.installing')}<`))
  })
})

// The person, 2026-12-08: the dialog's details were lines of every size one under another; they chose the C mockup, the
// details in tabs under the description and Install
describe('a plugin’s dialog keeps its details in tabs', () => {
  const sha = 'cd'.repeat(32)
  const FULL = { ...HELLO, docsUrl: 'https://example.invalid/hello/docs', latest: { ...HELLO.latest, sha256: sha }, versions: [{ version: '0.2.0' }, { version: '0.1.0' }] }
  const tabsOf = (html: string) =>
    [...html.matchAll(/<button id="([^"]+)" type="button" role="tab" aria-selected="(true|false)" aria-controls="([^"]+)" tabindex="(0|-1)" class="([^"]+)">(.*?)<\/button>/g)].map((m) => ({
      id: m[1],
      selected: m[2] === 'true',
      panel: m[3],
      tabindex: m[4],
      className: m[5],
      text: m[6].replace(/<[^>]+>/g, '|')
    }))

  it('in ARIA’s tabs pattern: the overview shown, the permissions and the changelog counted, every other panel drawn but hidden', () => {
    const html = dialog(FULL, { sequence: 7, verifiedAt: 'then' })
    expect(html).toContain(`<div class="plugins-tabs" role="tablist" aria-label="${en('settings.plugins.catalog.detailTabs')}">`)
    const tabs = tabsOf(html)
    expect(tabs.map((x) => x.text)).toEqual([
      en('settings.plugins.catalog.tab.overview'),
      `${en('settings.plugins.catalog.tab.permissions')}|2|`,
      en('settings.plugins.catalog.tab.verification'),
      `${en('settings.plugins.catalog.changelog')}|2|`
    ])
    expect(tabs.map((x) => x.selected)).toEqual([true, false, false, false])
    expect(tabs.map((x) => x.tabindex)).toEqual(['0', '-1', '-1', '-1'])
    expect(tabs.map((x) => x.className)).toEqual(['plugins-tab active', 'plugins-tab', 'plugins-tab', 'plugins-tab'])
    for (const tab of tabs) {
      const panel = `<div id="${tab.panel}" role="tabpanel" aria-labelledby="${tab.id}"`
      expect(html, tab.text).toContain(tab.selected ? `${panel}>` : `${panel} hidden="">`)
    }
  })

  it('leaves out a tab with nothing in it; the overview is always there', () => {
    const bare = { id: 'x', publisher: 'p', name: 'X', trustLevel: 'declarative', latest: { version: '1.0.0', permissions: [] }, installed: null }
    expect(tabsOf(dialog(bare, { sequence: null })).map((x) => x.text)).toEqual([en('settings.plugins.catalog.tab.overview')])
    // The signed index alone is something to verify by
    expect(tabsOf(dialog(bare, { sequence: 3, verifiedAt: 'then' })).map((x) => x.text)).toEqual([en('settings.plugins.catalog.tab.overview'), en('settings.plugins.catalog.tab.verification')])
  })

  it('marks the permissions an update newly asks for, and names them in words too', () => {
    const html = dialog({ ...HELLO, latest: { ...HELLO.latest, permissions: ['commands.register', 'workspace.read'] }, newPermissions: ['workspace.read'] })
    expect(html).toContain(`<li class="plugin-catalog-perm">${en('settings.plugins.perm.commands.register')}</li>`)
    expect(html).toContain(`<li class="plugin-catalog-perm is-new">${en('settings.plugins.perm.workspace.read')}</li>`)
    expect(html).toContain(en('settings.plugins.catalog.newPermissions', { list: en('settings.plugins.perm.workspace.read') }))
  })

  it('offers to copy each address and the package sha256, each button named for what it copies; an address not https keeps its scheme', () => {
    const html = dialog({ ...FULL, issuesUrl: 'http://example.invalid/issues' }, { sequence: 7, verifiedAt: 'then' })
    for (const field of ['source', 'report', 'docs', 'package'] as const)
      expect(html, field).toContain(`aria-label="${en('settings.plugins.catalog.copy', { name: en(`settings.plugins.catalog.field.${field}`) })}"`)
    expect(html.match(/class="plugin-icon-btn plugin-catalog-copy"/g)).toHaveLength(4)
    expect(html).toContain('title="http://example.invalid/issues">http://example.invalid/issues<')
    // A sha256 too short to shorten is shown whole
    expect(dialog({ ...FULL, latest: { ...FULL.latest, sha256: 'abc' } }, { sequence: 7, verifiedAt: 'then' })).toContain('title="abc">sha256 abc<')
  })

  it('holds the dialog to the height of its tallest tab, so a tab chosen never moves the tabs; long values end in an ellipsis', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    const rule = (selector: string): string => {
      const at = css.indexOf(`\n${selector} {`)
      expect(at, selector).toBeGreaterThan(-1)
      return css.slice(at, css.indexOf('}', at))
    }
    expect(rule('.plugin-catalog-dialog-panels')).toMatch(/display:\s*grid/)
    expect(rule('.plugin-catalog-dialog-panels > [role="tabpanel"]')).toMatch(/grid-area:\s*1 \/ 1/)
    // A hidden panel keeps the layout it has when shown, so its height is the same either way
    expect(rule('.plugin-catalog-dialog-panels > [role="tabpanel"]')).toMatch(/display:\s*flex/)
    const hidden = rule('.plugin-catalog-dialog-panels > [hidden]')
    expect(hidden).toMatch(/display:\s*flex/)
    expect(hidden).toMatch(/visibility:\s*hidden/)
    const value = rule('.plugin-catalog-value')
    expect(value).toMatch(/text-overflow:\s*ellipsis/)
    expect(value).toMatch(/white-space:\s*nowrap/)
    // A hint in the dialog is the labels' size, not the 13px the plugins page gives its own (found on screen, 2026-12-08)
    expect(rule('.modal.plugin-catalog-dialog .settings-hint')).toMatch(/font-size:\s*12px/)
    expect(rule('.plugin-catalog-dim')).toMatch(/color:\s*var\(--text-dim\)/)
  })
})

// The Advanced tab's catalog settings (the person, 2026-12-08, the B mockup): the Host's automatic check (PE-D part 2a),
// and one's own catalog in place of the official one (PE-C)
describe('CatalogSourceView', () => {
  const source = (catalog: Record<string, unknown> | null): string =>
    renderToStaticMarkup(React.createElement(CatalogSourceView, { catalog, busy: false, onAutoCheck: noop, onConfigure: noop, onClear: noop }))

  it('shows the automatic check switch, and says when it is off', () => {
    const on = source({ official: true, url: 'u', sequence: 1, plugins: [], autoCheck: true })
    expect(on).toContain(en('settings.plugins.catalog.autoCheck'))
    expect(on).toMatch(/<input type="checkbox"[^>]*checked=""/)
    expect(on).not.toContain(en('settings.plugins.catalog.autoCheckOff'))
    expect(source({ official: true, url: 'u', sequence: 1, plugins: [], autoCheck: false })).toContain(en('settings.plugins.catalog.autoCheckOff'))
  })

  it('keeps the form for one’s own catalog reachable while the official one is in use', () => {
    const html = source({ configured: true, official: true, url: 'https://o.invalid/index.json', sequence: 1, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.ownTitle'))
    expect(html).toContain(en('settings.plugins.catalog.useOwn'))
    expect(html).toContain(`aria-label="${en('settings.plugins.catalog.url')}"`)
    expect(html).toContain(en('settings.plugins.catalog.save'))
    expect(html).not.toContain(en('settings.plugins.catalog.backToOfficial'))
  })

  it('names one’s own catalog and offers to go back to the official one while it is in use', () => {
    const html = source({ configured: true, official: false, url: 'https://x.invalid/index.json', sequence: 1, plugins: [] })
    expect(html).toContain(en('settings.plugins.catalog.ownInUse', { url: 'https://x.invalid/index.json' }))
    expect(html).toContain(en('settings.plugins.catalog.backToOfficial'))
    expect(html).not.toContain(en('settings.plugins.catalog.useOwn'))
  })

  it('draws nothing until the catalog is read, and says why when it could not be', () => {
    expect(source(null)).toBe('')
    expect(renderToStaticMarkup(React.createElement(CatalogSourceView, { catalog: null, failure: 'The Host is not running.', busy: false, onAutoCheck: noop, onConfigure: noop, onClear: noop }))).toContain('The Host is not running.')
  })
})

// The person, after installing 1.5.7 (2026-12-08): the official catalog shows its plugins without pressing Refresh, the
// official ones first, in a list area of its own, 10 to a page
describe('the catalog as it first opens', () => {
  const many = Array.from({ length: 23 }, (_, i) => ({ ...HELLO, id: `astera-p${String(i).padStart(2, '0')}`, name: `Plugin ${i}`, installed: null, newPermissions: undefined }))
  const page = { official: true, url: 'u', sequence: 4, fetchedAt: 1, plugins: many }

  it('lists the official plugins first, then the others, then the deprecated ones, each group in its order', () => {
    const community = { ...HELLO, id: 'astera-community', official: undefined }
    const first = { ...HELLO, id: 'astera-first', official: true }
    const old = { ...HELLO, id: 'astera-old', official: true, deprecated: { reason: 'Moved' } }
    const second = { ...HELLO, id: 'astera-second', official: true }
    expect(filterCatalog([community, first, old, second], ALL).map((p) => p.id)).toEqual(['astera-first', 'astera-second', 'astera-community', 'astera-old'])
  })

  it('is how the tab decides to read the catalog as it opens, once', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./PluginCatalog.tsx', import.meta.url), 'utf8')
    expect(src).toMatch(/if \(readOnOpen\.current \|\| busy !== null \|\| !needsFirstRead\(catalog\)\) return\s+readOnOpen\.current = true\s+setBusy\('refresh'\)\s+void read\(true\)/)
  })

  it('reads the catalog on its own when the Host holds no verified index, or one past its date, and not otherwise', () => {
    expect(needsFirstRead({ official: true, url: 'u', plugins: [] })).toBe(true)
    expect(needsFirstRead({ official: true, url: 'u', sequence: 4, plugins: [], expired: true })).toBe(true)
    expect(needsFirstRead({ official: true, url: 'u', sequence: 4, plugins: [] })).toBe(false)
    expect(needsFirstRead(null)).toBe(false)
  })

  it('cuts the list into pages of 10 and says which rows a page shows', () => {
    expect(CATALOG_PAGE_SIZE).toBe(10)
    expect(catalogPage(many, 0)).toMatchObject({ page: 0, pages: 3, from: 1, to: 10, total: 23 })
    expect(catalogPage(many, 0).rows.map((r) => r.id)).toEqual(many.slice(0, 10).map((r) => r.id))
    expect(catalogPage(many, 2)).toMatchObject({ page: 2, from: 21, to: 23 })
    expect(catalogPage(many, 2).rows).toHaveLength(3)
  })

  it('keeps the page in range when the list shrinks, and has one empty page for no rows', () => {
    expect(catalogPage(many.slice(0, 5), 2)).toMatchObject({ page: 0, pages: 1, from: 1, to: 5, total: 5 })
    expect(catalogPage([], 0)).toMatchObject({ page: 0, pages: 1, from: 0, to: 0, total: 0, rows: [] })
  })

  it('shows the first 10 in the list area, with which they are and the way to the next page', () => {
    const html = render(page)
    expect(html).toContain('class="plugin-catalog-list"')
    expect(html.match(/class="plugin-catalog-card"/g)).toHaveLength(10)
    expect(html).toContain(en('settings.plugins.catalog.pageRange', { from: 1, to: 10, total: 23 }))
    expect(html).toContain(en('settings.plugins.catalog.nextPage'))
    expect(html).toContain(en('settings.plugins.catalog.previousPage'))
  })

  it('shows no page row for 10 or fewer, and keeps the list area while the catalog is read', () => {
    expect(render({ ...page, plugins: many.slice(0, 10) })).not.toContain(en('settings.plugins.catalog.nextPage'))
    expect(render(null)).toContain('class="plugin-catalog-list is-empty"')
    const reading = render({ official: true, url: 'u', plugins: [] }, { busy: 'refresh' })
    expect(reading).toContain('class="plugin-catalog-list is-empty"')
    expect(reading).toContain(en('settings.plugins.catalog.refreshing'))
  })
})

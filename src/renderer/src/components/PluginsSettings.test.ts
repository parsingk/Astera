import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { SettingField } from '../../../core/plugins/settings'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))

const { InstalledRow, KeptDataList, NewInstalls, PluginLogs, PluginSettingsForm, PluginsSettings, ProgressAnnouncer, installedMenu } = await import('./PluginsSettings')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

const PLUGIN = {
  id: '@acme/astera-jira',
  name: '@acme/astera-jira',
  displayName: 'Jira',
  description: 'Jira issues as Job proposals',
  version: '1.0.0',
  enabled: true,
  status: 'running',
  trust: 'trusted',
  capabilities: [],
  permissions: ['jobs.read', 'jobs.create'],
  requested: ['jobs.read', 'jobs.create', 'events.subscribe']
}
const noop = (): void => {}
const row = (plugin: Record<string, unknown>, over: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(React.createElement(InstalledRow, { plugin, busy: false, onConfigure: noop, onToggle: noop, onStartAgain: noop, onRemove: noop, onLogs: noop, ...over }))
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])
const tag = (html: string, marker: string): string => {
  const at = html.indexOf(marker)
  expect(at, marker).toBeGreaterThan(-1)
  return html.slice(html.lastIndexOf('<', at), html.indexOf('>', at) + 1)
}

// The person, 2026-12-08: Settings › Plugins split into four tabs, as the B mockup they chose drew it
describe('PluginsSettings tabs', () => {
  const rail = { views: [{ key: 'db:side' as const, pluginId: 'db', viewId: 'side', panelId: 'main', title: 'Database', pluginName: 'Database Explorer', icon: 'database' as const }], hidden: [], onToggle: noop, onMove: noop }
  const tabs = (html: string): string[] => [...html.matchAll(/<button[^>]*role="tab"[^>]*aria-selected="(true|false)"[^>]*>(.*?)<\/button>/g)].map((m) => `${m[2].replace(/<[^>]+>/g, '')}${m[1] === 'true' ? '*' : ''}`)

  it('opens on Installed, under a one line intro, with the four tabs and the Add plugin button', () => {
    const html = renderToStaticMarkup(React.createElement(PluginsSettings, { rail }))
    expect(html).toContain('role="tablist"')
    expect(tabs(html)).toEqual(['Installed*', 'Catalog', 'Left rail', 'Advanced'])
    expect(html).toContain(en('settings.plugins.intro'))
    // The long text about the kinds is folded under its link, not spread over the top of the tab
    expect(html).toMatch(/<details class="plugins-kinds"><summary>About the kinds<\/summary>/)
    expect(html).toMatch(/<button[^>]*class="primary plugins-add"[^>]*aria-haspopup="menu"[^>]*>(?:(?!<\/button>).)*Add plugin/)
    // The rail list is on its own tab
    expect(html).not.toContain(en('settings.plugins.rail.hint'))
  })

  it('opens on Left rail when the rail’s More plugins menu sent the person there', () => {
    const html = renderToStaticMarkup(React.createElement(PluginsSettings, { rail: { ...rail, focus: true } }))
    expect(tabs(html)).toEqual(['Installed', 'Catalog', 'Left rail*', 'Advanced'])
    expect(html).toContain(en('settings.plugins.rail.hint'))
    expect(html).not.toContain('>Add plugin')
  })
})

describe('InstalledRow (the Installed tab)', () => {
  it('shows the icon, name, description, status and version on one row, with its switch, Configure and More', () => {
    const html = row(PLUGIN, { icon: 'database' })
    for (const text of ['Jira', 'Jira issues as Job proposals', 'Running', '>1.0.0<']) expect(html, text).toContain(text)
    expect(html).toContain('lucide-database')
    expect(row(PLUGIN)).toContain('lucide-puzzle')
    const sw = tag(html, 'role="switch"')
    expect(sw).toContain('type="checkbox"')
    expect(sw).toContain('aria-label="Jira on"')
    expect(sw).toContain('checked=""')
    expect(tag(html, 'aria-label="Configure Jira"')).toContain('<button')
    expect(tag(html, 'aria-label="More for Jira"')).toContain('aria-haspopup="menu"')
    // The permissions, trust level and id are in Inspect, so the row reads at a glance
    for (const text of ['Read Jobs', 'Trusted code', 'Capabilities']) expect(html, text).not.toContain(text)
    expect(buttons(html)).toEqual([])
  })

  it('shows the switch off for a disabled plugin, and Start again for a failed one with why', () => {
    expect(tag(row({ ...PLUGIN, enabled: false, status: 'disabled' }), 'role="switch"')).not.toContain('checked')
    const failed = row({ ...PLUGIN, status: 'failed', reason: 'activate threw: x' })
    expect(buttons(failed)).toEqual(['Start again'])
    expect(failed).toContain('is-warning')
  })

  it('says why a plugin does not run', () => {
    const html = row({ ...PLUGIN, status: 'stopped', reason: 'needs settings: token; set them with astera plugins configure --id x' })
    expect(html).toContain('Stopped')
    expect(html).toContain('Needs settings: token. Set them with Configure.')
  })

  // 2d final review I1: while a change runs (an install included), every control of the row waits: a read would wait
  // behind the change in the Host
  it('makes every control wait while a change is in flight', () => {
    const html = row({ ...PLUGIN, status: 'failed', reason: 'x' }, { busy: true })
    expect(tag(html, 'role="switch"')).toContain('disabled=""')
    const all = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0])
    expect(all).toHaveLength(3)
    for (const b of all) expect(b).toContain('disabled=""')
  })

  it('a row with an update shows Update to, and what auto-update did, with no switch of its own for it', () => {
    const html = row({ ...PLUGIN, update: { version: '1.1.0' }, autoUpdate: false, autoUpdated: { from: '0.9.0', to: '1.0.0', at: 1 } }, { onUpdate: noop, onAutoUpdate: noop })
    expect(buttons(html)).toContain('Update to 1.1.0')
    expect(html).toContain('Updated by itself from 0.9.0 to 1.0.0')
    expect(html).not.toContain('Update by itself')
    expect(buttons(row(PLUGIN)).some((b) => b.startsWith('Update to'))).toBe(false)
  })

  // PE-E part 1: an update or auto-update in flight shows on its row, with Cancel until it is being placed
  it('a row being installed shows its stage and Cancel', () => {
    const being = (progress: Record<string, unknown> | undefined): string => row(PLUGIN, { busy: true, progress, onCancel: noop })
    const copying = being({ id: PLUGIN.id, stage: 'copying', startedAt: 1, cancellable: true })
    expect(copying).toContain('Copying')
    expect(buttons(copying)).toContain('Cancel')
    // Cancel is the one button that does not wait on the change
    expect(copying).toMatch(/<button(?![^>]*disabled)[^>]*>Cancel</)
    const placing = being({ id: PLUGIN.id, stage: 'committing', startedAt: 1, cancellable: false })
    expect(placing).toContain('Placing it, can no longer be cancelled')
    expect(buttons(placing)).not.toContain('Cancel')
    expect(buttons(being(undefined))).not.toContain('Cancel')
  })

  // PE-J design §2 (found on screen): an installed plugin its catalog deprecated carries the badge, not only the lines
  it('a deprecated row carries the badge beside its name, and the reason', () => {
    const html = row({ ...PLUGIN, deprecated: { reason: 'Moved', replacement: 'next', replacementName: 'Next' } })
    expect(html).toContain(`<span class="plugin-trust is-deprecated">${en('settings.plugins.catalog.deprecatedBadge')}</span>`)
    expect(html).toContain(en('settings.plugins.deprecated', { reason: 'Moved' }))
    expect(row(PLUGIN)).not.toContain('is-deprecated')
    // PE-J final review M6: the same rule as the notices and Discover, a reason that is text
    expect(row({ ...PLUGIN, deprecated: {} })).not.toContain('is-deprecated')
  })

  // PE-B part 3: an install plugins dev made is shown as in development, with the folder it comes from
  it('shows the in development badge and the folder for a dev install', () => {
    const html = row({ ...PLUGIN, dev: true, source: { kind: 'folder', path: 'F:\\work\\jira' } })
    expect(html).toContain('In development')
    expect(html).toContain('Installed by astera plugins dev from F:\\work\\jira')
    expect(html).toMatch(/class="plugin-trust plugin-dev"/)
    for (const other of [PLUGIN, { ...PLUGIN, dev: 'yes' }, { ...PLUGIN, source: { kind: 'folder', path: 'F:\\work\\jira' } }]) expect(row(other)).not.toContain('In development')
  })

  // Phase 4 final review I6: whether the catalog revoked the installed version
  it('warns of a version the catalog revoked, with its reason', () => {
    expect(row({ ...PLUGIN, revoked: 'leaks a token' })).toContain('The catalog revoked the installed version: leaks a token. Update or remove it.')
  })

  it('says a UI-only plugin is ready', () => {
    expect(row({ ...PLUGIN, status: 'ready', trust: 'restricted-ui' })).toContain('Ready')
  })
})

describe('installedMenu (a row’s More)', () => {
  const labels = (items: ReturnType<typeof installedMenu>): string[] => items.map((it) => (it === 'separator' ? '|' : 'label' in it ? it.label : ''))
  const t = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

  it('lists Logs, Inspect and Access for a plugin with panels, then Remove apart and marked', () => {
    const items = installedMenu(PLUGIN, { onLogs: noop, onRemove: noop, onInspect: noop, onAccess: noop }, t)
    expect(labels(items)).toEqual(['Logs', 'Inspect', 'Access', '|', 'Remove'])
    const remove = items[items.length - 1]
    expect(remove !== 'separator' && 'danger' in remove && remove.danger).toBe(true)
    expect(labels(installedMenu(PLUGIN, { onLogs: noop, onRemove: noop }, t))).toEqual(['Logs', '|', 'Remove'])
  })

  it('turns auto-update on or off for a row that can have it', () => {
    const turned: boolean[] = []
    const onAutoUpdate = (on: boolean): void => void turned.push(on)
    const off = installedMenu({ ...PLUGIN, autoUpdate: false }, { onLogs: noop, onRemove: noop, onAutoUpdate }, t)
    expect(labels(off)).toEqual(['Logs', 'Turn on auto-update', '|', 'Remove'])
    const on = installedMenu({ ...PLUGIN, autoUpdate: true }, { onLogs: noop, onRemove: noop, onAutoUpdate }, t)
    expect(labels(on)).toEqual(['Logs', 'Turn off auto-update', '|', 'Remove'])
    for (const items of [off, on]) {
      const it = items[1]
      if (it !== 'separator' && 'onSelect' in it) it.onSelect()
    }
    expect(turned).toEqual([true, false])
    // Not from the catalog that is set: nothing to turn
    expect(labels(installedMenu(PLUGIN, { onLogs: noop, onRemove: noop, onAutoUpdate }, t))).toEqual(['Logs', '|', 'Remove'])
  })
})

// PE-D part 3: the kept data of removed plugins, on the Advanced tab
describe('KeptDataList', () => {
  it('the kept data list shows each removed plugin with Delete, and says when nothing is kept', () => {
    const at = new Date(2026, 11, 4, 9, 30).getTime()
    const kept = [
      { id: 'gone', keptAt: at, settings: 3, storageBytes: 2048, backups: 2, from: null },
      { id: 'old', keptAt: at, settings: 0, storageBytes: 0, backups: 1, from: { kind: 'npm' } }
    ]
    const html = renderToStaticMarkup(React.createElement(KeptDataList, { kept, busy: false, onDelete: noop }))
    expect(html).toContain('Kept data of removed plugins')
    expect(html).toContain(`gone: kept on ${new Date(at).toLocaleDateString()} (settings: 3, panel data: 2.0KB, backups: 2)`)
    expect(html).toContain('old: kept on')
    expect(buttons(html)).toEqual(['Delete', 'Delete'])
    expect(renderToStaticMarkup(React.createElement(KeptDataList, { kept, busy: true, onDelete: noop }))).toContain('disabled')
    const none = renderToStaticMarkup(React.createElement(KeptDataList, { kept: [], busy: false, onDelete: noop }))
    expect(none).toContain('Kept data of removed plugins')
    expect(none).toContain(en('settings.plugins.kept.none'))
  })
})

describe('installs in flight', () => {
  // Final review I3: a new install from npm, a folder or a package file (or one the CLI started) has no row yet, so it
  // shows under the install buttons, with Cancel
  it('a new install with no row yet shows its stage and Cancel under the install buttons', () => {
    const progress = [
      { id: 'astera-new', stage: 'installing-dependencies', startedAt: 1, cancellable: true },
      { id: PLUGIN.id, stage: 'copying', startedAt: 1, cancellable: true }
    ]
    const html = renderToStaticMarkup(React.createElement(NewInstalls, { progress, installed: [PLUGIN], onCancel: noop }))
    expect(html).toContain('astera-new: Installing dependencies')
    expect(buttons(html)).toEqual(['Cancel'])
    // The installed plugin's update shows on its row instead
    expect(html).not.toContain(PLUGIN.id)
    expect(renderToStaticMarkup(React.createElement(NewInstalls, { progress: [], installed: [PLUGIN], onCancel: noop }))).toBe('')
  })

  // PE-E part 1: a screen reader hears each stage once, not every byte, and a failed install at once
  it('the announcer says each install stage politely and a failure as an alert', () => {
    const html = renderToStaticMarkup(
      React.createElement(ProgressAnnouncer, {
        progress: [
          { id: 'a', stage: 'downloading', bytes: 10, total: 100, startedAt: 1, cancellable: true },
          { id: 'b', stage: 'copying', startedAt: 1, cancellable: true }
        ],
        alert: 'Could not install a: the package is altered'
      })
    )
    expect(html).toMatch(/<p class="sr-only" aria-live="polite">a: Downloading\. b: Copying<\/p>/)
    expect(html).toMatch(/<p class="sr-only" role="alert">Could not install a: the package is altered<\/p>/)
    // The byte count is not part of what is said, so the text changes only with the stage
    expect(html).not.toContain('100B')
  })
})

describe('PluginSettingsForm (spec §23, §24)', () => {
  const fields: SettingField[] = [
    { key: 'baseUrl', type: 'string', title: 'Base URL', description: 'Where Jira answers', required: true },
    { key: 'dryRun', type: 'boolean', default: false, required: false },
    { key: 'pageSize', type: 'integer', default: 50, enum: [25, 50, 100], required: false },
    { key: 'token', type: 'string', secret: true, required: true },
    { key: 'spare', type: 'string', secret: true, required: false }
  ]
  const form = (over: Record<string, unknown> = {}): string =>
    renderToStaticMarkup(
      React.createElement(PluginSettingsForm, {
        fields,
        values: { baseUrl: 'https://a.example.com', dryRun: true },
        secrets: { token: 'set', spare: 'unset' },
        draft: {},
        clear: new Set<string>(),
        onDraft: noop,
        onClear: noop,
        onSave: noop,
        saving: false,
        changed: false,
        ...over
      })
    )

  it('shows each plain value, its title and description, and which are required', () => {
    const html = form()
    expect(html).toContain('Base URL')
    expect(html).toContain('Where Jira answers')
    expect(html).toContain('value="https://a.example.com"')
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/)
    expect(html.match(/required/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('shows a secret only as set or not set, in an empty password box, with Clear only when it is set', () => {
    const html = form()
    const secretBoxes = [...html.matchAll(/<input[^>]*type="password"[^>]*>/g)].map((m) => m[0])
    expect(secretBoxes).toHaveLength(2)
    for (const box of secretBoxes) expect(box).not.toMatch(/value="[^"]+"/)
    expect(html).toContain('>set<')
    expect(html).toContain('>not set<')
    expect(html.match(/Clear/g)).toHaveLength(1)
  })

  // Found on the dev app: an empty box for a secret not set yet said "to change it".
  it('asks for a secret not set yet, and for a new value of one that is', () => {
    const html = form()
    expect(html).toContain('placeholder="Type a new value to change it"')
    expect(html).toContain('placeholder="Type the value"')
  })

  it('shows what the person typed over what is stored, and saves only when something changed', () => {
    const html = form({ draft: { baseUrl: 'https://b.example.com' }, changed: true })
    expect(html).toContain('value="https://b.example.com"')
    expect(html).toMatch(/<button[^>]*>Save<\/button>/)
    expect(form()).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/)
  })

  // 2d final review M2: a save restarts a running plugin, and what is typed meanwhile would be lost with its answer.
  it('holds every field while it saves', () => {
    expect(form({ saving: true })).toMatch(/<fieldset[^>]*disabled=""/)
    expect(form()).not.toMatch(/<fieldset[^>]*disabled=""/)
  })

  // 2d final review M6: choosing no value for a choice that has a default leaves the default, and says so.
  it('names the empty choice by the default it leaves', () => {
    expect(form({ draft: { pageSize: '' } })).toContain('default 50')
  })

  it('says a plugin has no settings', () => {
    expect(renderToStaticMarkup(React.createElement(PluginSettingsForm, { ...{ fields: [], values: {}, secrets: {}, draft: {}, clear: new Set<string>(), onDraft: noop, onClear: noop, onSave: noop, saving: false, changed: false } }))).toContain(
      'This plugin has no settings.'
    )
  })
})

describe('PluginLogs', () => {
  it('shows the lines in order, and says when there is none', () => {
    const html = renderToStaticMarkup(React.createElement(PluginLogs, { lines: ['first line', 'second <line>'], onRefresh: noop }))
    expect(html.indexOf('first line')).toBeLessThan(html.indexOf('second &lt;line&gt;'))
    expect(renderToStaticMarkup(React.createElement(PluginLogs, { lines: [], onRefresh: noop }))).toContain('No log yet.')
  })
})

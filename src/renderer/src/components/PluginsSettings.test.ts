import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { SettingField } from '../../../core/plugins/settings'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))

const { KeptDataList, NewInstalls, PluginCard, PluginLogs, PluginSettingsForm, ProgressAnnouncer } = await import('./PluginsSettings')

const PLUGIN = {
  id: '@acme/astera-jira',
  name: '@acme/astera-jira',
  displayName: 'Jira',
  version: '1.0.0',
  enabled: true,
  status: 'running',
  capabilities: [],
  permissions: ['jobs.read', 'jobs.create'],
  requested: ['jobs.read', 'jobs.create', 'events.subscribe']
}
const noop = (): void => {}
const card = (plugin: Record<string, unknown>): string =>
  renderToStaticMarkup(
    React.createElement(PluginCard, { plugin, busy: false, onConfigure: noop, onToggle: noop, onStartAgain: noop, onRemove: noop, onLogs: noop })
  )
const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1])

// PE-D part 3: the kept data of removed plugins, under the installed ones
describe('KeptDataList', () => {
  it('the kept data list shows each removed plugin with Delete', () => {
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
    expect(renderToStaticMarkup(React.createElement(KeptDataList, { kept: [], busy: false, onDelete: noop }))).toBe('')
  })
})

// PE-D part 2b: an update from the row, and the auto-update switch for an install from the catalog that is set
describe('PluginCard and updates', () => {
  // PE-J design §2 (found on screen): an installed plugin its catalog deprecated carries the badge, not only the lines
  it('a deprecated row carries the badge beside its trust level, and the reason', () => {
    const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)
    const html = card({ ...PLUGIN, deprecated: { reason: 'Moved', replacement: 'next', replacementName: 'Next' } })
    expect(html).toContain(`<span class="plugin-trust is-deprecated">${en('settings.plugins.catalog.deprecatedBadge')}</span>`)
    expect(html).toContain(en('settings.plugins.deprecated', { reason: 'Moved' }))
    expect(card(PLUGIN)).not.toContain('is-deprecated')
    // PE-J final review M6: the same rule as the notices and Discover, a reason that is text
    expect(card({ ...PLUGIN, deprecated: {} })).not.toContain('is-deprecated')
  })

  it('a row with an update shows Update to, and a catalog row shows the auto-update switch', () => {
    const html = renderToStaticMarkup(
      React.createElement(PluginCard, {
        plugin: { ...PLUGIN, update: { version: '1.1.0' }, autoUpdate: false, autoUpdated: { from: '0.9.0', to: '1.0.0', at: 1 } },
        busy: false,
        onConfigure: noop,
        onToggle: noop,
        onStartAgain: noop,
        onRemove: noop,
        onLogs: noop,
        onUpdate: noop,
        onAutoUpdate: noop
      })
    )
    expect(buttons(html)).toContain('Update to 1.1.0')
    expect(html).toContain('Update by itself')
    expect(html).toMatch(/<input type="checkbox"/)
    expect(html).toContain('Updated by itself from 0.9.0 to 1.0.0')
    // A row with no switch to offer (not from the catalog that is set) has none, and no update button
    const plain = card(PLUGIN)
    expect(plain).not.toContain('Update by itself')
    expect(buttons(plain).some((b) => b.startsWith('Update to'))).toBe(false)
  })

  // PE-E part 1: an update or auto-update in flight shows on its row, with Cancel until it is being placed
  it('a row being installed shows its stage and Cancel', () => {
    const row = (progress: Record<string, unknown> | undefined): string =>
      renderToStaticMarkup(
        React.createElement(PluginCard, { plugin: PLUGIN, busy: true, onConfigure: noop, onToggle: noop, onStartAgain: noop, onRemove: noop, onLogs: noop, progress, onCancel: noop })
      )
    const copying = row({ id: PLUGIN.id, stage: 'copying', startedAt: 1, cancellable: true })
    expect(copying).toContain('Copying')
    expect(buttons(copying)).toContain('Cancel')
    // Cancel is the one button that does not wait on the change
    expect(copying).toMatch(/<button(?![^>]*disabled)[^>]*>Cancel</)
    const placing = row({ id: PLUGIN.id, stage: 'committing', startedAt: 1, cancellable: false })
    expect(placing).toContain('Placing it, can no longer be cancelled')
    expect(buttons(placing)).not.toContain('Cancel')
    expect(buttons(row(undefined))).not.toContain('Cancel')
  })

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

describe('PluginCard (spec §30)', () => {
  it('shows the name, status, id and version, and the permissions granted in words', () => {
    const html = card(PLUGIN)
    for (const text of ['Jira', 'Running', '@acme/astera-jira', 'Version 1.0.0', 'Read Jobs', 'Create Jobs']) expect(html, text).toContain(text)
    // What the manifest asked for and was not granted is not listed as granted.
    expect(html).not.toContain('Subscribe to events')
    expect(html).not.toContain('Capabilities')
    expect(buttons(html)).toEqual(['Configure', 'Disable', 'Logs', 'Remove'])
  })

  it('says why a plugin does not run, and what it serves', () => {
    const html = card({ ...PLUGIN, status: 'stopped', reason: 'needs settings: token; set them with astera plugins configure --id x', capabilities: ['job-source'] })
    expect(html).toContain('Stopped')
    expect(html).toContain('Needs settings: token. Set them with Configure.')
    expect(html).toContain('Capabilities')
    expect(html).toContain('job-source')
  })

  it('offers Enable for a disabled plugin, and Start again for a failed one', () => {
    expect(buttons(card({ ...PLUGIN, enabled: false, status: 'disabled' }))).toEqual(['Configure', 'Enable', 'Logs', 'Remove'])
    expect(buttons(card({ ...PLUGIN, status: 'failed', reason: 'activate threw: x' }))).toEqual(['Configure', 'Start again', 'Disable', 'Logs', 'Remove'])
  })

  // 2d final review I1: while a change runs (an install included), every button of the card waits, Logs too: its read
  // would wait behind the change in the Host.
  it('makes every button wait while a change is in flight', () => {
    const html = renderToStaticMarkup(
      React.createElement(PluginCard, { plugin: PLUGIN, busy: true, onConfigure: noop, onToggle: noop, onStartAgain: noop, onRemove: noop, onLogs: noop })
    )
    const all = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0])
    expect(all).toHaveLength(4)
    for (const b of all) expect(b).toContain('disabled=""')
  })

  it('says a plugin was granted nothing', () => {
    expect(card({ ...PLUGIN, permissions: [] })).toContain('No permissions')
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

// Phase 4 final review I6: an installed plugin says where it came from and whether the catalog revoked it
describe('PluginCard and the catalog', () => {
  it('marks a catalog install, and a revoked version with its reason', () => {
    const fromCatalog = card({ ...PLUGIN, source: { kind: 'catalog', id: 'x', version: '1.0.0', sha256: 'a', url: 'u' } })
    expect(fromCatalog).toContain('From the catalog')
    expect(card(PLUGIN)).not.toContain('From the catalog')
    expect(card({ ...PLUGIN, revoked: 'leaks a token' })).toContain('The catalog revoked the installed version: leaks a token. Update or remove it.')
  })
})

// PE-B part 3: an install plugins dev made is shown as in development, with the folder it comes from
describe('PluginCard and plugins dev', () => {
  it('shows the in development badge and the folder for a dev install', () => {
    const html = card({ ...PLUGIN, dev: true, source: { kind: 'folder', path: 'F:\\work\\jira' } })
    expect(html).toContain('In development')
    expect(html).toContain('Installed by astera plugins dev from F:\\work\\jira')
    expect(html).toMatch(/class="plugin-trust plugin-dev"/)
    for (const other of [PLUGIN, { ...PLUGIN, dev: 'yes' }, { ...PLUGIN, source: { kind: 'folder', path: 'F:\\work\\jira' } }]) expect(card(other)).not.toContain('In development')
  })
})

describe('PluginCard trust level (ADR-008)', () => {
  it('says a UI-only plugin is restricted UI, ready, and a plugin with code is trusted code', () => {
    const ui = card({ ...PLUGIN, status: 'ready', trust: 'restricted-ui' })
    expect(ui).toContain('Restricted UI')
    expect(ui).toContain('Ready')
    expect(ui).toContain('plugin-trust is-restricted-ui')
    expect(card({ ...PLUGIN, trust: 'trusted' })).toContain('Trusted code')
    expect(card(PLUGIN)).toContain('Trusted code')
    const themes = card({ ...PLUGIN, status: 'ready', trust: 'declarative' })
    expect(themes).toContain('Themes only')
    expect(themes).toContain('plugin-trust is-declarative')
  })
})

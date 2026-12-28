import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import { AUDIT_EVENTS } from '../../../core/plugins/auditEvents'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))
const { PluginInspectorView } = await import('./PluginInspector')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

const GET = {
  id: 'hello-panel',
  version: '0.2.0',
  status: 'running',
  trust: 'trusted',
  pid: 4242,
  installedAt: Date.UTC(2026, 10, 27, 9, 0, 0),
  permissions: ['jobs.read', 'commands.register'],
  requested: ['jobs.read', 'jobs.create', 'commands.register'],
  contributes: {
    commands: [{ id: 'open', title: 'Open Hello', panel: 'main' }],
    panels: [{ id: 'main', title: 'Hello' }],
    sidebar: [{ id: 'side', title: 'Hello side', panel: 'main' }],
    statusBar: [{ id: 'hi', text: 'Hi', command: 'open' }]
  },
  calls: { 'jobs-list': { ok: 3, refused: 0 }, 'jobs-create': { ok: 0, refused: 2 } },
  // A setting's value never reaches the Inspector: the Host's get carries none, and nothing here reads one
  settings: { token: 'sk-should-never-show' }
}
const DOCTOR = { ok: false, checks: [{ name: 'manifest', ok: true, detail: 'hello 0.2.0, Plugin API 2' }, { name: 'entry', ok: false, detail: 'dist/host.js is not a file in the installed copy' }] }
const AUDIT = [{ at: Date.UTC(2026, 10, 27, 9, 1, 0), plugin: 'hello-panel', event: 'call-refused' as const, detail: 'jobs-create needs the jobs.create permission', repeated: 4 }]

const render = (over: Partial<{ get: unknown; doctor: unknown; audit: unknown; error: string }> = {}): string =>
  renderToStaticMarkup(React.createElement(PluginInspectorView, { data: { get: GET, doctor: DOCTOR, audit: AUDIT, ...over } }))

// PE-D part 1: the state says a copy is under its check, and the last rollback
describe('PluginInspectorView and the health check', () => {
  it('shows checking beside the state, and the rollback line', () => {
    const rolledBack = { from: '0.3.0', to: '0.2.0', reason: 'activate threw: boom', at: 1 }
    expect(render({ get: { ...GET, checking: true } })).toContain(en('settings.plugins.status.checking'))
    expect(render({ get: { ...GET, rolledBack } })).toContain(en('settings.plugins.rolledBack', { from: '0.3.0', to: '0.2.0', reason: 'activate threw: boom' }))
    expect(render()).not.toContain(en('settings.plugins.status.checking'))
    expect(render()).not.toContain('0.3.0')
  })
})

// PE-B part 3: the Inspector says an install is plugins dev's, and from which folder
describe('PluginInspectorView and plugins dev', () => {
  it('shows the in development badge and the folder for a dev install', () => {
    const html = render({ get: { ...GET, dev: true, source: { kind: 'folder', path: '/w/hello' } } })
    expect(html).toContain(en('settings.plugins.dev'))
    expect(html).toContain(en('settings.plugins.devFrom', { path: '/w/hello' }))
    expect(render()).not.toContain(en('settings.plugins.dev'))
  })
})

// Phase 2 remaining, spec E4: the Plugin Inspector
describe('PluginInspectorView', () => {
  it('shows the state, version, trust level and process', () => {
    const html = render()
    expect(html).toContain('0.2.0')
    expect(html).toContain(en('settings.plugins.status.running'))
    expect(html).toContain(en('settings.plugins.trust.trusted'))
    expect(html).toContain('4242')
  })

  it('shows what was granted and what was asked for but not granted', () => {
    const html = render()
    expect(html).toContain(en('settings.plugins.perm.jobs.read'))
    expect(html).toContain(en('settings.plugins.inspector.notGranted'))
    expect(html).toContain(en('settings.plugins.perm.jobs.create'))
  })

  it('counts each kind of contribution', () => {
    const html = render()
    expect(html).toContain(en('settings.plugins.inspector.contrib.commands', { count: 1 }))
    expect(html).toContain(en('settings.plugins.inspector.contrib.sidebar', { count: 1 }))
    expect(html).toContain(en('settings.plugins.inspector.contrib.statusBar', { count: 1 }))
  })

  it('lists the Host calls by command with their refusals', () => {
    const html = render()
    expect(html).toContain(en('settings.plugins.inspector.callRow', { method: 'jobs-create', ok: 0, refused: 2 }))
    expect(html).toContain(en('settings.plugins.inspector.callRow', { method: 'jobs-list', ok: 3, refused: 0 }))
    expect(render({ get: { ...GET, calls: {} } })).toContain(en('settings.plugins.inspector.callsNone'))
  })

  it('shows each check, and the recent records with how many more came', () => {
    const html = render()
    expect(html).toContain('dist/host.js is not a file in the installed copy')
    expect(html).toContain(en('settings.plugins.inspector.event.call-refused'))
    expect(html).toContain(en('settings.plugins.inspector.repeated', { count: 4 }))
    expect(render({ audit: [] })).toContain(en('settings.plugins.inspector.auditNone'))
  })

  it('never shows a setting value, whatever an answer carried', () => {
    expect(render()).not.toContain('sk-should-never-show')
  })

  // Final review M8: the reason in the tab's own words, as the card says it
  it('says a plugin waiting for its settings in the app’s words', () => {
    expect(render({ get: { ...GET, status: 'stopped', reason: 'needs settings: token; set them with astera plugins configure --id hello-panel' } })).toContain(en('settings.plugins.needsSettings', { keys: 'token' }))
  })

  it('says why it could not read the plugin', () => {
    expect(render({ get: null, error: 'the Host is not running' })).toContain('the Host is not running')
  })

  it('has words for every audit event in every language', () => {
    for (const lang of ['ko', 'en', 'ja', 'es'] as const)
      for (const e of AUDIT_EVENTS) {
        // A key no catalog has answers undefined, which is not the key either (final review I1 of the panel theme work)
        const words: unknown = translate(lang, `settings.plugins.inspector.event.${e}` as MessageKey)
        expect(typeof words, `${lang} ${e}`).toBe('string')
        expect(words, `${lang} ${e}`).not.toBe(`settings.plugins.inspector.event.${e}`)
        expect(String(words).trim(), `${lang} ${e}`).not.toBe('')
      }
  })
})

// Plugin "remote unsupported" marks (design 2026-12-23): a plugin that reads the open project or opens files does not work
// with a remote project, and the Inspector says so once a remote computer is paired
describe('PluginInspectorView and remote projects', () => {
  const view = (permissions: string[], hasRemote?: boolean, capabilities?: string[]): string =>
    renderToStaticMarkup(
      React.createElement(PluginInspectorView, {
        data: { get: { ...GET, permissions, ...(capabilities ? { capabilities } : {}) }, doctor: DOCTOR, audit: AUDIT },
        ...(hasRemote === undefined ? {} : { hasRemote })
      })
    )
  const line = `<p class="plugin-inspector-remote">${en('settings.plugins.inspector.remote')}</p>`

  it('says a plugin that reads the open project does not work with remote projects, while a remote computer is paired', () => {
    expect(view(['panels.register', 'workspace.read'], true)).toContain(line)
    expect(view(['panels.register', 'files.read'], true)).toContain(line)
  })

  // The band's rule, not one of its own: a plugin whose panel breaks with no project is marked in both places
  // (final review I1)
  it('says so for a plugin that writes the project’s files, or serves agents or Jobs there', () => {
    expect(view(['panels.register', 'files.write'], true)).toContain(line)
    expect(view(['panels.register'], true, ['agent-tool'])).toContain(line)
    expect(view(['panels.register'], true, ['job-source'])).toContain(line)
  })

  it('says nothing with no remote computer paired', () => {
    expect(view(['panels.register', 'workspace.read'], false)).not.toContain('plugin-inspector-remote')
    expect(view(['panels.register', 'workspace.read'])).not.toContain('plugin-inspector-remote')
  })

  it('says nothing for a plugin that never touches the project', () => {
    expect(view(['jobs.read', 'commands.register'], true)).not.toContain('plugin-inspector-remote')
    expect(view(['panels.register'], true, ['event', 'notification'])).not.toContain('plugin-inspector-remote')
  })

  it('is told by Settings, which the App tells whether a remote computer is paired', () => {
    const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8')
    expect(read('PluginsSettings.tsx')).toContain('<PluginInspector id={id} nonce={inspectNonce} hasRemote={hasRemote} />')
    expect(read('../App.tsx')).toMatch(/<PluginsSettings hasRemote=\{pairedRuntimes\.length > 0\} rail=\{/)
  })
})

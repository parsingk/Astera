import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate, type MessageKey, type MessageParams } from '../../../core/i18n'
import type { LspInstalled, LspServerStatus } from '../../../core/lsp/model'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: MessageKey, params?: MessageParams) => translate('en', key, params), tm: (m: unknown) => String(m) })
}))

const { LanguageServerSettings, ServerRow, installConfirmBody, machineItems, machineState } = await import('./LanguageServerSettings')
const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'LanguageServerSettings.tsx'), 'utf8')
const en = (key: MessageKey, params?: MessageParams): string => translate('en', key, params)

// Phase 3 Part 3: Settings › language servers
const pyright: LspInstalled = {
  server: 'python',
  available: true,
  installed: false,
  folder: 'C:\\prof\\language-servers',
  packages: [{ name: 'pyright', version: '1.1.414', integrity: 'sha512-x', licence: 'MIT', bytes: 19457120 }]
}
const noop = (): void => {}
const row = (installed: LspInstalled, statuses: LspServerStatus[] = [], busy = false): string =>
  renderToStaticMarkup(React.createElement(ServerRow, { installed, statuses, busy, onInstall: noop, onRemove: noop, onLog: noop, onRestart: noop, logs: {} }))

describe('LanguageServerSettings', () => {
  it('asks before an install, naming each package’s name, version, licence, size and folder', () => {
    const body = installConfirmBody(en, pyright)
    for (const part of ['pyright', '1.1.414', 'MIT', '18.6 MB', 'C:\\prof\\language-servers']) expect(body, part).toContain(part)
  })

  it('offers Install when not installed, Remove when installed, and neither where it cannot run', () => {
    expect(row(pyright)).toContain(en('lsp.install'))
    expect(row(pyright)).toContain(en('lsp.notInstalled'))
    const installed = row({ ...pyright, installed: true })
    expect(installed).toContain(en('lsp.remove'))
    expect(installed).toContain('1.1.414')
    const unavailable = row({ ...pyright, server: 'typescript', available: false, packages: [] })
    expect(unavailable).toContain(en('lsp.unavailable'))
    expect(unavailable).not.toContain(en('lsp.install'))
  })

  it('shows each root a server runs for, with its state, why it stopped and its notes', () => {
    const html = row({ ...pyright, installed: true }, [
      { server: 'python', root: 'C:\\proj', status: 'running', pid: 4 },
      { server: 'python', root: 'C:\\other', status: 'failed', why: 'crashed', reason: 'it exited on its own (code 3)' },
      { server: 'python', root: 'C:\\third', status: 'stopped', why: 'room', notes: ['older-typescript'] }
    ])
    expect(html).toContain('C:\\proj')
    expect(html).toContain(en('lsp.status.running'))
    expect(html).toContain(en('lsp.why.crashed'))
    expect(html).toContain('it exited on its own (code 3)')
    expect(html).toContain(en('lsp.why.room'))
    expect(html).toContain(en('lsp.note.older-typescript'))
  })

  // Final review I4: a failed root, or one stopped to make room, has a way back; a running one does not need it
  it('offers Restart for a root that crashed or was stopped to make room, and says how each comes back', () => {
    const html = row({ ...pyright, installed: true }, [
      { server: 'python', root: 'C:\\proj', status: 'running', pid: 4 },
      { server: 'python', root: 'C:\\other', status: 'failed', why: 'crashed' },
      { server: 'python', root: 'C:\\third', status: 'stopped', why: 'room' }
    ])
    expect(html.match(new RegExp(`<button[^>]*>${en('lsp.restart')}</button>`, 'g'))).toHaveLength(2)
    expect(en('lsp.why.crashed')).toMatch(/Restart/)
    expect(en('lsp.why.room')).toMatch(/sav/i)
    // Found on screen: a changed path restarts the server at once (refresh), it does not wait for the next start
    expect(en('lsp.path.hint')).toMatch(/restarts/)
    // Through the machine chosen (lib/lspTarget.ts: this PC's goes to window.api.lsp.restart with the root)
    expect(src).toMatch(/await target\.restart\(server, rowOf\(server, root\)\)/)
  })

  it('installs and removes through the Host, and keeps a project’s venv choice in venvProjects', () => {
    // Through the machine chosen; this PC's keeps the venv choice in venvProjects (lspTarget.test.ts)
    expect(src).toMatch(/await target\.install\(row\.server\)/)
    expect(src).toMatch(/await target\.remove\(row\.server\)/)
    expect(src).toMatch(/confirmModal\(\{ title: t\('lsp\.installConfirm\.title'/)
    expect(src).toMatch(/void save\(settings, \{ project: venvProject, allow: use \}\)/)
    expect(src).toMatch(/window\.api\.on\('lsp:state'/)
  })

  it('keeps what a save wrote, and drops a save or a log another machine was chosen during (final review I1, M5)', () => {
    // The settings kept are the ones written, the venv list as changed: the next save does not undo the choice
    expect(src).toMatch(/const written = await asked\.save\(next, venvChange\)\n\s+if \(asked !== targetRef\.current\) return\n\s+setSettings\(written\)/)
    expect(src).not.toMatch(/setSettings\(next\)/)
    expect(src).toMatch(/const lines = await asked\.log\(server, rowOf\(server, root\)\)\n\s+if \(asked !== targetRef\.current\) return/)
    // An install on one machine shows as installing on that machine only
    expect(src).toMatch(/busy=\{busy\.has\(busyKey\(machine, row\.server\)\)\}/)
  })
})

// Server language servers (design §5.5): a machine choice at the top, this PC and each paired server, and the same rows
// for the machine chosen
describe('LanguageServerSettings for a paired server', () => {
  const machines = [
    { id: 'rt1', name: 'dev-box', permission: 'full-control', lsp: true },
    { id: 'rt_ro', name: 'shared', permission: 'read-only', lsp: true },
    { id: 'rt_old', name: 'old-box', permission: 'full-control', lsp: false }
  ]
  const draw = (serverProject: { runtimeId: string; projectId: string } | null): string =>
    renderToStaticMarkup(React.createElement(LanguageServerSettings, { project: null, serverProject, machines }))

  it('offers 이 PC and each paired server', () => {
    expect(machineItems(en, machines)).toEqual([
      { value: 'local', label: en('lsp.machine.local') },
      { value: 'rt1', label: 'dev-box' },
      { value: 'rt_ro', label: 'shared' },
      { value: 'rt_old', label: 'old-box' }
    ])
    const html = draw(null)
    expect(html).toContain(en('lsp.machine.label'))
    expect(html).toContain(en('lsp.machine.local'))
    // The server of the server project in view is chosen first
    expect(draw({ runtimeId: 'rt1', projectId: 'p1' })).toContain('dev-box')
  })

  it('on a read-only pairing the controls are off with the read-only line', () => {
    expect(machineState(machines[1], false)).toEqual({ line: 'lsp.server.readOnly', controls: false, fields: false, rows: true })
    expect(draw({ runtimeId: 'rt_ro', projectId: 'p1' })).toContain(en('lsp.server.readOnly'))
    expect(renderToStaticMarkup(React.createElement(ServerRow, { installed: pyright, statuses: [], busy: false, disabled: true, onInstall: noop, onRemove: noop, onLog: noop, onRestart: noop, logs: {} }))).toMatch(/<button type="button" disabled="">/)
  })

  it('on an older Runtime the update line and no rows', () => {
    expect(machineState(machines[2], false)).toEqual({ line: 'lsp.server.update', controls: false, fields: false, rows: false })
    expect(draw({ runtimeId: 'rt_old', projectId: 'p1' })).toContain(en('lsp.server.update'))
  })

  it('says the chosen server runs them and finds the interpreter there, not this computer (real check)', () => {
    const html = draw({ runtimeId: 'rt1', projectId: 'p1' })
    expect(html).toContain(en('lsp.hint.server', { server: 'dev-box' }))
    expect(html).not.toContain(en('lsp.hint').replace(/'/g, '&#x27;'))
    expect(src).toMatch(/chosen === null \? t\('lsp\.interpreter\.hint'\) : t\('lsp\.interpreter\.hint\.server', \{ server: chosen\.name \}\)/)
    expect(draw(null)).toContain(en('lsp.hint').replace(/'/g, '&#x27;'))
  })

  it("while the server's app is attached the setting fields are off with its line", () => {
    expect(machineState(machines[0], true)).toEqual({ line: 'lsp.server.appAttached', controls: true, fields: false, rows: true })
    expect(machineState(null, false)).toEqual({ line: null, controls: true, fields: true, rows: true })
    expect(machineState(machines[0], false)).toEqual({ line: null, controls: true, fields: true, rows: true })
  })

  it('reads a server again after each action and every 5 s, and hears lsp:state for this PC only', () => {
    expect(src).toMatch(/if \(machine !== LOCAL_MACHINE\) \{\s*const timer = setInterval\(\(\) => void refresh\(\), 5_000\)/)
    expect(src).toMatch(/window\.api\.on\('lsp:state', \(s\) => \{\s*if \(machineRef\.current === LOCAL_MACHINE\) setServers\(s\)/)
    expect(src).toMatch(/const offline = machine !== LOCAL_MACHINE \? installFailureKey\(\(e as \{ code\?: string \}\)\.code, errorOf\(e\), row\.server\) : null/)
  })
})


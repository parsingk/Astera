// The configuration editor for a server project (server runs design §5.4, §5.8): the server's kinds, helpers and
// locks, and the reload offer when another computer changed the configurations. Rendered with renderToStaticMarkup
// (no effects run), and pinned by its text where a click would be needed.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { t as translate } from '../../../core/i18n'
import type { RunConfig } from '../../../core/types'
import type { RunContext } from '../../../core/run/build'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, params?: Record<string, string | number>) => translate('ko', key as never, params), tm: (m: unknown) => String(m) })
}))

const { RunConfigManager } = await import('./RunConfigManager')
const { RunConfigForm } = await import('./RunConfigForm')
const { RunTypePicker } = await import('./RunTypePicker')
const { SERVER_DOCKER_KINDS } = await import('../../../core/remote/serverRuns')
const { serverApplyResult } = await import('../lib/serverRuns')

const here = path.dirname(fileURLToPath(import.meta.url))
const managerSrc = readFileSync(path.join(here, 'RunConfigManager.tsx'), 'utf8')
const ko = (key: string): string => translate('ko', key as never)
const context = { platform: 'linux', composeFile: undefined } as unknown as RunContext
const node: RunConfig = { id: 'user:n', name: 'app', type: 'node', file: 'src/a.js', cwd: 'src' } as unknown as RunConfig
const compose: RunConfig = { id: 'user:c', name: 'stack', type: 'compose' } as unknown as RunConfig
const server = (o: { lock?: 'readOnly' | 'appAttached' | null; readOnlyIds?: string[] } = {}) => ({
  helpers: async () => ({ jdks: [], pythonInterpreters: [], dotnetProjects: [] }),
  readOnlyIds: o.readOnlyIds ?? [],
  lock: o.lock ?? null,
  reload: async () => null
})
const manager = (o: { server?: ReturnType<typeof server>; selected?: string; configs?: RunConfig[] }): string =>
  renderToStaticMarkup(
    React.createElement(RunConfigManager, {
      configs: o.configs ?? [node, compose],
      context,
      isSpringBoot: false,
      isPythonProject: false,
      hasDockerfile: true,
      projectPath: '/srv/app',
      ...(o.selected !== undefined ? { initialSelectedId: o.selected } : {}),
      ...(o.server !== undefined ? { server: o.server } : {}),
      onApply: async () => ({ ok: true as const, configs: [] }),
      onClose: () => {}
    })
  )
const picker = (without?: readonly string[]): string =>
  renderToStaticMarkup(
    React.createElement(RunTypePicker, { detected: [], onPick: () => {}, onClose: () => {}, ...(without !== undefined ? { without: without as never } : {}) })
  )
const form = (o: { server?: boolean; locked?: boolean }): string =>
  renderToStaticMarkup(
    React.createElement(RunConfigForm, {
      config: node,
      all: [node],
      context,
      isSpringBoot: false,
      jdks: [],
      pythonInterpreters: [],
      composeServices: [],
      dotnetProjects: [],
      npmScripts: [],
      projectPath: '/srv/app',
      onChange: () => {},
      folders: [],
      onFolderChange: () => {},
      ...(o.server !== undefined ? { server: o.server } : {}),
      ...(o.locked !== undefined ? { locked: o.locked } : {})
    })
  )

describe('the configuration editor for a server project', () => {
  it('offers no Docker kind for a server project and shows a stored one read-only', () => {
    expect(SERVER_DOCKER_KINDS).toEqual(['compose', 'dockerfile'])
    const kinds = picker(SERVER_DOCKER_KINDS)
    expect(kinds).not.toContain(ko('run.type.compose'))
    expect(kinds).not.toContain(ko('run.type.dockerfile'))
    expect(kinds).toContain(ko('run.type.node'))
    expect(managerSrc).toMatch(/without=\{server !== undefined \? SERVER_DOCKER_KINDS : undefined\}/)
    // The stored compose configuration: its line over the form, its fields off, and it cannot be removed or copied
    const html = manager({ server: server({ readOnlyIds: ['user:c'] }), selected: 'user:c' })
    expect(html).toContain(ko('serverRun.config.dockerReadOnly'))
    expect(html).toMatch(/<fieldset class="rcm-fieldset" disabled="">/)
    expect(html).toMatch(new RegExp(`title="${ko('run.manager.remove')}" disabled=""`))
    expect(html).toMatch(new RegExp(`title="${ko('run.manager.duplicate')}" disabled=""`))
    // Another configuration of the same server stays editable
    const other = manager({ server: server({ readOnlyIds: ['user:c'] }), selected: 'user:n' })
    expect(other).not.toContain(ko('serverRun.config.dockerReadOnly'))
    expect(other).toMatch(/<fieldset class="rcm-fieldset">/)
  })

  it('hides the folder and file pickers for a server project', () => {
    const html = form({ server: true })
    expect(html).not.toContain(ko('run.form.fileBrowse'))
    expect(html).not.toContain(ko('run.form.cwdBrowse'))
  })

  it('disables editing with the app-attached line', () => {
    const html = manager({ server: server({ lock: 'appAttached' }), selected: 'user:n' })
    expect(html).toContain(ko('serverRun.config.appAttached'))
    expect(html).toMatch(/<fieldset class="rcm-fieldset" disabled="">/)
    expect(html).toMatch(new RegExp(`title="${ko('run.manager.add')}" disabled=""`))
    expect(html).toMatch(new RegExp(`title="${ko('run.manager.remove')}" disabled=""`))
  })

  it('disables editing with the read-only line for a read-only pairing', () => {
    const html = manager({ server: server({ lock: 'readOnly' }), selected: 'user:n' })
    expect(html).toContain(ko('serverRun.readOnly'))
    expect(html).toMatch(/<fieldset class="rcm-fieldset" disabled="">/)
    expect(html).toMatch(new RegExp(`title="${ko('run.manager.add')}" disabled=""`))
  })

  // Real check (server runs): a locked form's fields took no typing yet looked as editable as an open one
  it('dims the fields of a locked form, so they do not look editable', () => {
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8')
    const rule = css.match(/\.rcm-fieldset:disabled input,[^{]*\{[^}]*\}/)
    expect(rule?.[0]).toMatch(/\.rcm-fieldset:disabled button/)
    expect(rule?.[0]).toMatch(/\.rcm-fieldset:disabled textarea/)
    expect(rule?.[0]).toMatch(/opacity: 0\.5/)
    expect(rule?.[0]).toMatch(/cursor: not-allowed/)
  })

  it('offers to reload when another computer changed the configurations', () => {
    // App reads the server's answer as the dialog's: a changed revision is its own outcome
    expect(serverApplyResult('changed', [node])).toEqual({ ok: false, errors: [], changed: true })
    expect(serverApplyResult('ok', [node])).toEqual({ ok: true, configs: [node] })
    expect(serverApplyResult({ errors: [{ id: 'user:n', reason: 'INVALID_CWD' }] }, [node])).toEqual({ ok: false, errors: [{ id: 'user:n', reason: 'INVALID_CWD' }] })
    expect(serverApplyResult({ refused: 'OFFLINE' }, [node])).toEqual({ ok: false, errors: [] })
    // The dialog then says so in its footer, with the button that reads the server's list again into the draft
    expect(managerSrc).toMatch(/if \(result\.changed === true\) \{\s*setChanged\(true\)/)
    expect(managerSrc).toMatch(/\{changed && \(\s*<button type="button" onClick=\{\(\) => void reload\(\)\}>\s*\{t\('serverRun\.config\.reload'\)\}/)
    expect(managerSrc).toMatch(/changed \? t\('serverRun\.config\.changed'\)/)
    expect(managerSrc).toMatch(/const list = await server\.reload\(\)/)
  })

  it('a local project keeps its pickers, its kinds and its helpers as before', () => {
    const html = form({})
    expect(html).toContain(ko('run.form.fileBrowse'))
    expect(html).toContain(ko('run.form.cwdBrowse'))
    expect(html).toMatch(/<fieldset class="rcm-fieldset">/)
    const kinds = picker()
    expect(kinds).toContain(ko('run.type.compose'))
    expect(kinds).toContain(ko('run.type.dockerfile'))
    const local = manager({ selected: 'user:n' })
    expect(local).not.toMatch(/disabled=""[^>]*title="/)
    expect(local).toContain(ko('run.manager.seedHint'))
    // The helpers come from this computer unless the server gives them
    expect(managerSrc).toMatch(/if \(server !== undefined\) return\s*let cancelled = false\s*window\.api\.run\s*\.listJdks\(\)/)
    expect(managerSrc).toMatch(/void serverHelpers\(\)/)
  })
})

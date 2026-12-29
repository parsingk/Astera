import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { vi } from 'vitest'
import { t as translate } from '../../../../core/i18n'
import { ModelControl } from './ModelControl'
import { headShowsModel, acpPickOutcome } from '../../lib/acpModelControl'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (k: string, p?: Record<string, string>) => translate('en', k as never, p), tm: (m: unknown) => String(m) })
}))

const here = path.dirname(fileURLToPath(import.meta.url))
const source = (name: string): string => readFileSync(path.join(here, name), 'utf8')

const pill = (mode: string, extra: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(
    React.createElement(ModelControl, {
      line: 'm',
      cli: extra.cli === 'acp' ? 'acp' : 'claude',
      choices: [],
      onPickModel: () => undefined,
      effortChoices: [],
      onPickEffort: () => undefined,
      permissionMode: mode,
      permissionModes: [
        { key: 'default', label: 'Default' },
        { key: 'plan', label: 'Plan' }
      ],
      onPickPermissionMode: () => undefined,
      ...extra
    } as never)
  )
const pressed = (html: string): string | null => /aria-pressed="(true|false)"/.exec(html)?.[1] ?? null

describe("ModelControl's mode pill", () => {
  it("Claude's mode pill is unchanged: lit for any mode but default", () => {
    expect(pressed(pill('default'))).toBe('false')
    expect(pressed(pill('plan'))).toBe('true')
    expect(pressed(pill('acceptEdits'))).toBe('true')
  })

  it('names a mode its menu does not offer, and offers it no more for that', () => {
    const html = pill('bypassPermissions', { permissionModeName: 'No permission checks' })
    expect(html).toContain('No permission checks')
    expect(pressed(html)).toBe('true')
    expect(pill('plan', { permissionModeName: 'No permission checks' })).toContain('Plan')
  })

  it('modeLit, when given, decides aria-pressed instead', () => {
    expect(pressed(pill('build', { modeLit: false }))).toBe('false')
    expect(pressed(pill('default', { modeLit: true }))).toBe('true')
  })
})

describe('the agent pane wiring', () => {
  const remote = source('RemoteConversationPane.tsx')
  const acp = source('AcpConversationPane.tsx')

  it('draws the control in the composer slot and sends a held pick as sessions-option', () => {
    expect(remote).toContain('ComposerExtras: ModelSlot')
    expect(remote).toContain('"sessions-option"')
    for (const fn of ['acpModelControlOf(', 'nextAcpPick(', 'settledAcpPicks(', 'acpPickOutcome(', 'holdAcpOption(']) expect(remote, fn).toContain(fn)
  })

  it('both head rows drop the model while the control shows', () => {
    expect(remote).toContain('headShowsModel(')
    expect(acp).toContain('headShowsModel(')
    expect(remote).toMatch(/headModel && facts\?\.model/)
    expect(acp).toMatch(/headModel && facts\?\.model/)
  })
})

describe('the head row and a refused pick', () => {
  const opts = [{ id: 'model', name: 'Model', category: 'model', type: 'select' as const, currentValue: 'a', options: [{ value: 'a', name: 'A' }] }]
  it('the head row shows no model while the control does', () => {
    expect(headShowsModel(opts, false)).toBe(false)
    expect(headShowsModel([], false)).toBe(true)
    expect(headShowsModel(undefined, false)).toBe(true)
    // a read-only pairing has no button to change it with: the head row keeps saying it
    expect(headShowsModel(opts, true)).toBe(true)
  })

  it('BUSY keeps the pick held, any other refusal lets it go', () => {
    const pick = { config: 'mode', value: 'plan' }
    const confirmed = (v: string) => ({ configOptions: [{ id: 'mode', name: 'Mode', type: 'select', currentValue: v }] })
    expect(acpPickOutcome({ status: 200, body: confirmed('plan') }, pick)).toBe('sent')
    expect(acpPickOutcome({ status: 200, body: {} }, pick)).toBe('sent')
    // the agent confirmed something else: the pick is let go
    expect(acpPickOutcome({ status: 200, body: confirmed('auto') }, pick)).toBe('differs')
    // by the Host's code, however old the polled lifecycle is
    expect(acpPickOutcome({ status: 409, body: { error: 'x', code: 'BUSY' } }, pick)).toBe('keep')
    expect(acpPickOutcome({ status: 409, body: { error: 'the agent refused' } }, pick)).toBe('refused')
    expect(acpPickOutcome({ status: 404, body: null }, pick)).toBe('refused')
    expect(acpPickOutcome({ status: 400, body: { error: 'x' } }, pick)).toBe('refused')
  })
})

describe('review fix wave: hideModel and the held pick retry', () => {
  it('hideModel leaves the model button out and the mode pill in', () => {
    const html = renderToStaticMarkup(
      React.createElement(ModelControl, {
        line: null, cli: 'acp', choices: [], onPickModel: () => undefined, effortChoices: [], onPickEffort: () => undefined,
        permissionMode: 'build', permissionModes: [{ key: 'build', label: 'Build' }], onPickPermissionMode: () => undefined, hideModel: true
      })
    )
    expect(html).not.toContain(translate('en', 'conversation.model.unknown'))
    expect(html).toContain('Build')
  })

  it('a BUSY pick is tried again at the poll interval', () => {
    const src = source('RemoteConversationPane.tsx')
    expect(src).toMatch(/outcome === "keep"\) \{[\s\S]*setTimeout\(\(\) => setSendRev\(\(n\) => n \+ 1\), REMOTE_CHAT_POLL_MS\)/)
  })
})

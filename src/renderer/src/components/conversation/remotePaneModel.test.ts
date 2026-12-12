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
    expect(acpPickOutcome(200, 'ready')).toBe('sent')
    expect(acpPickOutcome(409, 'running')).toBe('keep')
    expect(acpPickOutcome(409, 'awaitingApproval')).toBe('keep')
    expect(acpPickOutcome(409, 'ready')).toBe('refused')
    expect(acpPickOutcome(404, 'running')).toBe('refused')
    expect(acpPickOutcome(400, 'ready')).toBe('refused')
  })
})

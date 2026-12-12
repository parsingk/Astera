// The coordinator field of the New Run and source-Job windows. With no Antigravity/OpenCode coordinator to offer it is the
// field as c102087c drew it (the person's rule, 2026-12-12); the grouped list comes with an agent. Static markup: no DOM.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CATALOGS, LANGS } from '../../../core/i18n'
import type { Account } from '../../../core/types'
import { sessionPickGroups } from '../lib/sessionPick'
import { AccountSelect } from './AccountSelect'
import { CoordinatorField, coordinatorLimitOffered, coordinatorListsAgents } from './CoordinatorField'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) })
}))

const accounts = [{ id: 'acc_1', label: 'one', provider: 'claude', configDir: '', color: '', createdAt: '' }] as Account[]
const door = { command: async () => ({ status: 200, body: [] }), runtimeId: undefined, projectKey: undefined } as never
const field = (over: Partial<React.ComponentProps<typeof CoordinatorField>> = {}): string =>
  renderToStaticMarkup(
    React.createElement(CoordinatorField, {
      accounts,
      agentsOffered: true,
      value: { kind: 'account', id: 'acc_1' },
      onChange: () => {},
      workerAccountId: null,
      onWorkerAccount: () => {},
      door,
      children: React.createElement('p', { className: 'warn-text' }, 'note'),
      ...over
    })
  )
/** c102087c's field (the coordinator field of SourceJobModal there): label, AccountSelect with its "pick an account" row, the hint. */
const asBefore = (value: string): string =>
  '<div class="field"><label>jobs.new.coordinator</label>' +
  renderToStaticMarkup(React.createElement(AccountSelect, { accounts, value, onChange: () => {}, allLabel: 'jobs.new.coordinatorPick' })) +
  '<p class="modal-hint">jobs.new.coordinatorHint</p><p class="warn-text">note</p></div>'

describe('CoordinatorField', () => {
  it('is the c102087c field when no agent coordinator can be offered, whether or not the Host offers agents', () => {
    expect(field()).toBe(asBefore('acc_1'))
    expect(field({ value: null })).toBe(asBefore(''))
    expect(field({ agentsOffered: false })).toBe(asBefore('acc_1'))
  })

  it('keeps the grouped list and its hint for an agent coordinator, under the same label', () => {
    const html = field({ value: { kind: 'agent', id: 'ext_0000000a' } })
    expect(html).toContain('<label>jobs.new.coordinator</label>')
    expect(html).toContain('session-pick')
    expect(html).toContain('jobs.new.coordinatorAgentsHint')
  })

  it('lists agents only when the Host offers them and an agent is in the list (or picked)', () => {
    const regs = [{ id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: [], preset: 'antigravity' as const }]
    const g = (r: typeof regs | []) => sessionPickGroups({ sessionKind: 'terminal', accounts, regs: r, commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: false, chatAgents: false })
    expect(coordinatorListsAgents(true, g(regs), null)).toBe(true)
    expect(coordinatorListsAgents(true, g([]), null)).toBe(false)
    expect(coordinatorListsAgents(true, g([]), { kind: 'account', id: 'acc_1' })).toBe(false)
    expect(coordinatorListsAgents(true, g([]), { kind: 'agent', id: 'ext_0000000a' })).toBe(true)
    expect(coordinatorListsAgents(false, g(regs), null)).toBe(false)
  })

  it('CoordinatorField shows the limit row for an Antigravity pick only', () => {
    const regs = [
      { id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: [], preset: 'antigravity' as const },
      { id: 'ext_0000000b', name: 'OpenCode', command: 'opencode', args: [], preset: 'opencode' as const }
    ]
    const g = sessionPickGroups({ sessionKind: 'terminal', accounts, regs, commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: false, chatAgents: false })
    expect(coordinatorLimitOffered(true, g, { kind: 'agent', id: 'ext_0000000a' })).toBe(true)
    expect(coordinatorLimitOffered(true, g, { kind: 'agent', id: 'ext_0000000b' })).toBe(false)
    expect(coordinatorLimitOffered(true, g, { kind: 'account', id: 'acc_1' })).toBe(false)
    expect(coordinatorLimitOffered(true, g, null)).toBe(false)
    // Where agents are not offered (a remote runtime) there is no row
    expect(coordinatorLimitOffered(false, g, { kind: 'agent', id: 'ext_0000000a' })).toBe(false)
    // An account pick, or an agent not yet read, draws none, and the field without `limit` is as before
    const limit = { on: true, onOn: () => {}, prompt: '', onPrompt: () => {} }
    expect(field({ limit })).toBe(field())
    expect(field({ value: { kind: 'agent', id: 'ext_0000000a' }, limit })).not.toContain('session.new.rollLabel')
  })

  it('reads its label as c102087c did in every language', () => {
    expect(Object.fromEntries(LANGS.map((l) => [l, CATALOGS[l].messages['jobs.new.coordinator']]))).toEqual({
      ko: '코디네이터 계정',
      en: 'Coordinator account',
      ja: 'コーディネーターのアカウント',
      es: 'Cuenta del coordinador'
    })
  })
})

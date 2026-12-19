// The coordinator field of the New Run and source-Job windows. With no Antigravity/OpenCode coordinator to offer it is the
// field as c102087c drew it (the person's rule, 2026-12-12); the grouped list comes with an agent. Static markup: no DOM.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CATALOGS, LANGS } from '../../../core/i18n'
import type { Account } from '../../../core/types'
import { sessionPickGroups } from '../lib/sessionPick'
import { coordinatorKindOf } from '../lib/coordinatorPick'
import { AccountSelect } from './AccountSelect'
import { CoordinatorField, CoordinatorKindToggle, CoordinatorLimit, coordinatorGroups, coordinatorLimitOffered, coordinatorListsAgents, resetLimitUnlessOffered } from './CoordinatorField'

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
      chatHost: false,
      kind: 'terminal' as const,
      onKind: () => {},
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

  describe('the limit row, drawn with the registrations the field reads', () => {
    const regs = [
      { id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: [], preset: 'antigravity' as const },
      { id: 'ext_0000000b', name: 'OpenCode', command: 'opencode', args: [], preset: 'opencode' as const }
    ]
    const g = sessionPickGroups({ sessionKind: 'terminal', accounts, regs, commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: false, chatAgents: false })
    const limit = { on: false, onOn: () => {}, prompt: '', onPrompt: () => {} }
    const row = (value: React.ComponentProps<typeof CoordinatorLimit>['value'], agentsOffered = true, over = limit): string =>
      renderToStaticMarkup(React.createElement(CoordinatorLimit, { agentsOffered, groups: g, value, limit: over }))
    it('an Antigravity pick draws the row, unticked and with the preview mark, and no text input', () => {
      const html = row({ kind: 'agent', id: 'ext_0000000a' })
      expect(html).toContain('session.new.rollLabel')
      expect(html).toContain('session.new.previewMark')
      expect(html).toContain('type="checkbox"')
      expect(html).not.toContain('checked')
      expect(html).not.toContain('roll-prompt-input')
      expect(row({ kind: 'agent', id: 'ext_0000000a' }, true, { ...limit, on: true, prompt: 'go on' })).toContain('value="go on"')
    })
    it('an OpenCode, Claude or Codex (account) pick, no pick, and a remote runtime draw none', () => {
      expect(row({ kind: 'agent', id: 'ext_0000000b' })).toBe('')
      expect(row({ kind: 'account', id: 'acc_1' })).toBe('')
      expect(row(null)).toBe('')
      // A remote runtime offers no agents (agentCoordinatorsOffered), so even an Antigravity pick draws none
      expect(row({ kind: 'agent', id: 'ext_0000000a' }, false)).toBe('')
    })
    it('the pick changing away clears the tick and the text; an Antigravity pick keeps them', () => {
      const clear = () => ({ on: true, onOn: vi.fn(), prompt: 'go on', onPrompt: vi.fn() })
      const gone = clear()
      resetLimitUnlessOffered(false, gone)
      expect(gone.onOn).toHaveBeenCalledWith(false)
      expect(gone.onPrompt).toHaveBeenCalledWith('')
      const kept = clear()
      resetLimitUnlessOffered(true, kept)
      expect(kept.onOn).not.toHaveBeenCalled()
      expect(kept.onPrompt).not.toHaveBeenCalled()
      // Text left without a tick is cleared too, and an untouched row is not written to
      const text = { on: false, onOn: vi.fn(), prompt: 'x', onPrompt: vi.fn() }
      resetLimitUnlessOffered(false, text)
      expect(text.onPrompt).toHaveBeenCalledWith('')
      const idle = { on: false, onOn: vi.fn(), prompt: '', onPrompt: vi.fn() }
      resetLimitUnlessOffered(false, idle)
      expect(idle.onOn).not.toHaveBeenCalled()
      expect(idle.onPrompt).not.toHaveBeenCalled()
    })
  })

  it('draws the session kind toggle as New Session draws it', () => {
    const html = renderToStaticMarkup(React.createElement(CoordinatorKindToggle, { shown: true, kind: 'chat', onKind: () => {} }))
    expect(html).toContain('kind-segmented')
    // Its own class, so the field can space it under the picker without touching the other kind toggles
    expect(html).toContain('class="kind-segmented coordinator-kind"')
    expect(html.match(/class="segmented/g)).toHaveLength(2)
    expect(html).toContain('>session.kind.terminal<')
    expect(html).toContain('segmented active">session.kind.chat<')
    expect(html).toContain('aria-label="jobs.new.coordinatorKind"')
    expect(renderToStaticMarkup(React.createElement(CoordinatorKindToggle, { shown: false, kind: 'chat', onKind: () => {} }))).toBe('')
  })

  it('lists chat only agents only when chat is offered', () => {
    const data = { regs: [{ id: 'ext_0000000f', name: 'Mine', command: 'mine', args: [] }, { id: 'ext_0000000b', name: 'OpenCode', command: 'opencode', args: [], preset: 'opencode' as const }], commandExists: {}, usage: {} }
    const unverified = { terminal: new Set<string>(), chat: new Set(['ext_0000000f']) }
    const ids = (chatOffered: boolean): string[] => coordinatorGroups({ agentsOffered: true, chatOffered, kind: 'terminal', accounts, data, unverified, now: 0 }).flatMap((g) => g.items.map((i) => i.pick.id))
    expect(ids(true)).toContain('ext_0000000f')
    expect(ids(true)).toContain('acc_1')
    expect(ids(false)).not.toContain('ext_0000000f')
    expect(ids(false)).toContain('ext_0000000b')
    const mine = coordinatorGroups({ agentsOffered: true, chatOffered: true, kind: 'terminal', accounts, data, unverified, now: 0 }).flatMap((g) => g.items).find((i) => i.pick.id === 'ext_0000000f')
    expect(mine?.unverified).toBe(true)
    // Without chat the field draws no toggle
    expect(field({ value: { kind: 'agent', id: 'ext_0000000b' } })).not.toContain('kind-segmented')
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

// Provider plugin SDK §7: a plugin's agent coordinates only as its plugin claims, from a chat side, or from a terminal side
// whose working and waiting Astera reads (osc7501); the list New Session shares offers no other
describe('a plugin\u2019s agent as a coordinator', () => {
  const agent = (id: string, roles: string[], more: Record<string, unknown> = {}) => ({ id, name: `${id} agent`, publisher: 'Acme', command: id, roles, ...more })
  const ACP = { acp: { args: ['acp'] } }
  const term = (status: string) => ({ terminal: { args: [], prompt: { args: ['{prompt}'] }, status } })
  afterEach(() => setDeclaredAgents({ agents: [], plugins: [], read: false }))
  it('is offered by the side the list is of, only with the coordinator claim, and coordinates from that side', () => {
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/a', displayName: 'A', enabled: true, status: 'ready', dir: '/p/a', permissions: ['agents.register'], contributes: { agents: [
      agent('lead', ['interactive', 'coordinator'], { ...ACP, ...term('osc7501') }),
      agent('chatlead', ['interactive', 'coordinator'], ACP),
      agent('blind', ['interactive', 'coordinator'], term('none')),
      agent('plain', ['interactive'], { ...ACP, ...term('osc7501') })
    ] } }] }))
    const regs = ['lead', 'chatlead', 'blind', 'plain'].map((id, i) => ({ id: `ext_0000002${i}`, name: id, command: '', args: [], plugin: `@acme/a:${id}` }))
    const data = { regs, commandExists: {}, usage: {} }
    const unverified = { terminal: new Set<string>(), chat: new Set<string>() }
    const items = (chatOffered: boolean) => coordinatorGroups({ agentsOffered: true, chatOffered, kind: 'terminal', accounts, data, unverified, now: 0 }).flatMap((g) => g.items).filter((i) => i.pick.kind === 'agent')
    expect(items(true).map((i) => i.pick.id)).toEqual(['ext_00000020', 'ext_00000021'])
    expect(items(false).map((i) => i.pick.id)).toEqual(['ext_00000020'])
    expect(coordinatorKindOf(items(true)[0], 'terminal', true)).toBe('chat')
    expect(coordinatorKindOf(items(false)[0], 'terminal', false)).toBe('terminal')
  })
})

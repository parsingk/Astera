// The last picker row (agents screen Task 9) is New Session's alone: SessionAccountSelect and AccountSelect pass a given
// footer to the Select unchanged, in both of its lists, and every other user of them gives none.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { sessionPickGroups } from '../lib/sessionPick'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (k: string) => k }) }))

const { SessionAccountSelect } = await import('./SessionAccountSelect')
const { AccountSelect } = await import('./AccountSelect')
const { Select } = await import('./Select')

type El = { type: unknown; props: Record<string, unknown> }
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
const footer = { label: 'FOOT', onSelect: vi.fn() }
const accounts = [{ id: 'a1', label: 'Work', provider: 'claude' }] as never
const agentGroups = sessionPickGroups({
  sessionKind: 'terminal', accounts,
  regs: [{ id: 'ext_0000000a', name: 'Antigravity', command: 'agy', args: ['acp'], preset: 'antigravity' }],
  commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: false
})
const plainGroups = sessionPickGroups({ sessionKind: 'terminal', accounts, regs: [], commandExists: {}, usage: {}, now: 0, terminalAgents: true, chatAccounts: true, chatAgents: false })
const value = { kind: 'account' as const, id: 'a1' }

describe('footer pass-through', () => {
  it('the grouped list hands it to its Select', () => {
    const tree = SessionAccountSelect({ groups: agentGroups, value, onChange: () => {}, plainAccounts: accounts, footer })
    expect(elements(tree).find((e) => e.type === Select)?.props.footer).toBe(footer)
  })
  it('the accounts only list hands it to AccountSelect, which hands it to its Select', () => {
    const tree = SessionAccountSelect({ groups: plainGroups, value, onChange: () => {}, plainAccounts: accounts, footer })
    expect((tree as unknown as El).type).toBe(AccountSelect)
    expect((tree as unknown as El).props.footer).toBe(footer)
    const inner = AccountSelect({ accounts, value: 'a1', onChange: () => {}, footer })
    expect((inner as unknown as El).props.footer).toBe(footer)
  })
  it('without one, none is passed', () => {
    const tree = SessionAccountSelect({ groups: agentGroups, value, onChange: () => {}, plainAccounts: accounts })
    expect(elements(tree).find((e) => e.type === Select)?.props.footer).toBeUndefined()
    expect((AccountSelect({ accounts, value: 'a1', onChange: () => {} }) as unknown as El).props.footer).toBeUndefined()
  })
})

describe('the other users of the pickers show no footer', () => {
  const dir = new URL('./', import.meta.url)
  const users = ['ResumeDialog.tsx', 'CoordinatorField.tsx', 'HistoryBrowser.tsx', 'NewTaskModal.tsx']
  it('none of them gives a footer or names the agent list text', () => {
    for (const f of users) {
      let src: string
      try { src = readFileSync(new URL(f, dir), 'utf8') } catch { continue }
      expect(src, f).not.toMatch(/footer=/)
      expect(src, f).not.toContain('session.pick.agentList')
    }
  })
  it('NewSessionDialog alone passes it, to the slot 0 picker', () => {
    const src = readFileSync(new URL('NewSessionDialog.tsx', dir), 'utf8')
    expect(src.match(/footer=/g)).toHaveLength(1)
    expect(src).toContain("t('session.pick.agentList')")
  })
})

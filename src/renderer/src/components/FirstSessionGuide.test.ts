import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }))
const { FirstSessionGuide } = await import('./FirstSessionGuide')
const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'styles.css'), 'utf8')

const agents = [
  { name: 'Claude Code', noAccount: true, agentId: 'claude', native: true },
  { name: 'Codex', noAccount: false, agentId: 'codex', native: true },
  { name: 'Qwen Code', noAccount: false, agentId: 'custom.ext_1', native: false }
]
const draw = (a = agents): string => renderToStaticMarkup(FirstSessionGuide({ agents: a, onOpenAgentList: () => {}, onOpenAccounts: () => {} }))

// The approved mockup "A. 정돈" (12-22): three numbered steps in one grid, each agent a dot, its mark and its name
describe('FirstSessionGuide', () => {
  it('draws three numbered steps in one grid, step 3 without a hint', () => {
    const html = draw()
    expect(html).toMatch(/^<div class="first-session-guide">/)
    expect(html.match(/class="first-session-step[^"]*">[123]</g)).toHaveLength(3)
    for (const k of ['firstSession.installed', 'firstSession.agentList', 'firstSession.signIn', 'firstSession.signInText', 'firstSession.firstChat']) expect(html).toContain(k)
    expect(html).not.toContain('firstSession.firstChatText')
    expect(html).not.toContain('settings-')
  })

  it('gives each agent a dot, its mark and its name, and Add account only to the one that needs an account', () => {
    const html = draw()
    expect(html.match(/first-session-dot need/g)).toHaveLength(1)
    expect(html.match(/first-session-dot ready/g)).toHaveLength(2)
    expect(html).toContain('provider-badge claude')
    expect(html).toContain('provider-badge codex')
    expect(html).toContain('provider-badge custom')
    expect(html.match(/firstSession\.addAccount/g)).toHaveLength(1)
    expect(html).not.toContain('agentList.state.no-account')
    expect(html).not.toContain('agentList.action.accounts')
  })

  it('draws no agent line when nothing was found', () => {
    const html = draw([])
    expect(html).toMatch(/^<div class="first-session-guide">/)
    expect(html.match(/class="first-session-step[^"]*">[123]</g)).toHaveLength(3)
    expect(html).not.toContain('first-session-agent')
    expect(html).toContain('firstSession.agentList')
  })

  it('styles the guide from theme colours only, and the start button only when it follows the guide', () => {
    const rules = css.split('\n').filter((l) => l.startsWith('.first-session-'))
    expect(rules.length).toBeGreaterThan(5)
    for (const r of rules) expect(r).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(css).toMatch(/\.first-session-dot \{[^}]*background: var\(--ok\)/)
    expect(css).toMatch(/\.first-session-dot\.need \{[^}]*background: var\(--warn\)/)
    expect(css).toMatch(/\.first-session-guide \+ \.placeholder\.primary \{[^}]*margin: 0 0 0 34px[^}]*height: 40px/)
    expect(css).toContain('.placeholder { margin: auto; color: var(--text-faint); font-size: 13px; }')
  })

  // Task 3's look in the app: the empty pane grid takes the free height (.panes is flex: 1), so the guide and its start
  // button sat at the bottom edge. Final review: keyed on the guide itself, the start button sat at the bottom edge until
  // the guide's agents arrived (seconds on a new install) and then jumped to the middle; keyed on the new install's empty
  // screen (App's first-session-empty), it stands in the middle from the start
  it('lets the guide and its start button stand in the middle of the empty screen from the start, not at its bottom edge', () => {
    expect(css).toMatch(/\.session-view:has\(> \.first-session-empty\) > \.panes \{[^}]*flex: none;[^}]*height: 0;/)
    expect(css).not.toContain('.session-view:has(.first-session-guide)')
  })
})

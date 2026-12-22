import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: { name?: string }) => (p?.name ? `${key}(${p.name})` : key) })
}))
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
    expect(html.match(/>firstSession\.addAccount</g)).toHaveLength(1)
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
    // the mockup's 20px between the guide and the start button: the empty screen's 16px gap and 4px of the button's own
    expect(css).toMatch(/\.first-session-guide \+ \.placeholder\.primary \{[^}]*margin: 4px 0 0 34px[^}]*height: 40px/)
    expect(css).toContain('.placeholder { margin: auto; color: var(--text-faint); font-size: 13px; }')
  })

  // The empty pane grid takes the free height (.panes is flex: 1), which put the start button at the bottom edge of every
  // empty screen. App marks its empty screen session-empty (with or without the guide), and the grid then takes none
  it('stands every empty screen in the middle, with or without the guide, not at its bottom edge', () => {
    expect(css).toMatch(/\.session-view:has\(> \.session-empty\) > \.panes \{[^}]*flex: none;[^}]*height: 0;/)
    expect(css).not.toContain('first-session-empty')
    expect(css).not.toContain('.session-view:has(.first-session-guide)')
  })

  // Review: in a session area narrower than the guide it spilled past the area; with many agents in a short window the start
  // button was cut off. The empty screen keeps to the area's width and scrolls, with room for a focused button's ring
  it('keeps the empty screen inside a narrow or short session area, scrolling when it is taller', () => {
    const rule = css.match(/\n\.session-empty \{([^}]*)\}/)?.[1] ?? ''
    for (const d of ['margin: auto;', 'display: flex;', 'flex-direction: column;', 'align-items: center;', 'gap: 16px;', 'max-width: 100%;', 'overflow-y: auto;', 'padding: 4px;'])
      expect(rule).toContain(d)
    // the look in the app: in a short area the column squeezed the start button (40px to 30px) instead of scrolling
    expect(css).toMatch(/\n\.session-empty > \* \{ flex: none; \}/)
  })

  // Review: a name with no break point (a custom agent's id-like name) ran under the Add account button
  it('wraps an agent name with no break point inside its cell', () => {
    const html = draw([{ name: 'my_company_internal_coding_agent', noAccount: true, agentId: 'custom.x', native: false }])
    expect(html).toContain('<span class="first-session-name">my_company_internal_coding_agent</span>')
    expect(css).toMatch(/\.first-session-name \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/)
  })

  // Review: a screen reader heard "Add account" once per agent, never whose
  it('names the agent in each Add account button for a screen reader', () => {
    const html = draw()
    expect(html).toContain('aria-label="firstSession.addAccountFor(Claude Code)"')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (key: string) => key }) }))
const { FirstSessionGuide } = await import('./FirstSessionGuide')

describe('FirstSessionGuide', () => {
  it('shows the three steps, with an accounts button only for an agent without an account', () => {
    const html = renderToStaticMarkup(
      FirstSessionGuide({ agents: [{ name: 'Claude Code', noAccount: true, agentId: 'claude', native: true }, { name: 'Codex', noAccount: false, agentId: 'codex', native: true }], onOpenAgentList: () => {}, onOpenAccounts: () => {} })
    )
    expect(html).toContain('firstSession.installed')
    expect(html).toContain('firstSession.agentList')
    expect(html).toContain('firstSession.signInText')
    expect(html).toContain('firstSession.firstChat')
    expect(html.match(/agentList\.action\.accounts/g)).toHaveLength(1)
    expect(html).toContain('Claude Code')
    expect(html).not.toMatch(/\bCLI\b/)
  })
})

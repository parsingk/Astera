import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../../i18n/I18nProvider', () => ({
  useI18n: () => ({
    lang: 'ko',
    t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key),
    tm: (m: unknown) => String(m)
  })
}))
const { GitAgentBar } = await import('./GitAgentBar')

const render = (agents: { id: string; name: string; working: boolean }[]): string => renderToStaticMarkup(React.createElement(GitAgentBar, { agents, onOpen: () => {} }))

describe('GitAgentBar', () => {
  it('draws nothing with no agent session in the folder', () => {
    expect(render([])).toBe('')
  })

  it('says which session is working and which is only open, each with a button to open it', () => {
    const html = render([
      { id: 'a', name: 'wide', working: true },
      { id: 'b', name: 'Codex', working: false }
    ])
    expect(html).toContain('git.agent.working{&quot;name&quot;:&quot;wide&quot;}')
    expect(html).toContain('git.agent.open{&quot;name&quot;:&quot;Codex&quot;}')
    expect(html.match(/<button[^>]*>git\.agent\.openSession<\/button>/g)).toHaveLength(2)
  })
})

// Settings › Credentials lists an agent entry after the MCP rows: its variable names, "{agent} 전용", its last use, and no
// switch, edit or delete (it is managed in Settings › 에이전트 › 검토자 › 자세히). The row is a function of its entry and
// the text function, so it is called directly, as the other renderer component tests do.
import { describe, it, expect, vi } from 'vitest'
import type React from 'react'
import type { AgentSecretEntry } from '../../../core/credentials/types'

vi.mock('../i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', t: (k: string) => k }) }))
const { AgentCredentialRow } = await import('./CredentialsSection')

type El = React.ReactElement<Record<string, unknown>>
function elements(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (node === null || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [el, ...elements(el.props.children)]
}
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object' || !('props' in node)) return ''
  return textOf((node as El).props.children)
}
const E: AgentSecretEntry = { kind: 'agent-secret', id: 'agent:ext_0000000a', registrationId: 'ext_0000000a', agentName: 'My Agent', envNames: ['MY_API_KEY', 'MY_TOKEN'], lastUsedAt: '2026-12-14T00:00:00Z' }
const t = (k: string, p?: Record<string, unknown>): string => (p ? `${k}|${Object.values(p).join('|')}` : k)

describe('AgentCredentialRow', () => {
  it('shows the names, the owner and the last use, and no switch or button', () => {
    const row = AgentCredentialRow({ entry: E, t: t as never })
    const text = textOf(row)
    expect(text).toContain('MY_API_KEY, MY_TOKEN')
    expect(text).toContain('settings.credentials.agent.only|My Agent')
    expect(text).toContain('settings.credentials.lastUsed')
    const els = elements(row)
    expect(els.some((e) => e.type === 'input' || e.type === 'button')).toBe(false)
  })
  it('is a flat row of existing non-interactive classes, not the clickable head', () => {
    const row = AgentCredentialRow({ entry: E, t: t as never }) as El
    expect(row.props.className).toBe('ext-row security-rule')
    expect(elements(row).some((e) => String(e.props.className ?? '').includes('ext-row-head'))).toBe(false)
  })
  it('omits the last use when there is none', () => {
    expect(textOf(AgentCredentialRow({ entry: { ...E, lastUsedAt: undefined }, t: t as never }))).not.toContain('lastUsed')
  })
})

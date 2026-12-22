import { describe, it, expect } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProviderBadge, AgentBadge, agentMarkOf } from './ProviderBadge'
import { declaredAgentsOf, setDeclaredAgents } from '../../../core/agents/declared'

describe('ProviderBadge and AgentBadge', () => {
  it('Claude and Codex badges draw as before', () => {
    expect(renderToStaticMarkup(React.createElement(ProviderBadge, { provider: 'claude' }))).toBe('<span class="provider-badge claude" title="Claude">✳</span>')
    expect(renderToStaticMarkup(React.createElement(ProviderBadge, { provider: 'codex' }))).toMatch(/^<span class="provider-badge codex" title="Codex"><svg width="12" height="12" viewBox="0 0 24 24"/)
  })
  it("Antigravity draws the installed app's mark", () => {
    const html = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'antigravity' }))
    expect(html).toContain('title="Antigravity(Gemini)"')
    expect(html).toContain('viewBox="0 0 180 180"')
    expect(html).toContain('d="M144.248 149.062c7.5 5.626 18.75 1.876 8.437-8.437-30.937-30-24.375-112.5-62.812-112.5-38.438 0-31.875 82.5-62.813 112.5-11.25 11.25.938 14.063 8.438 8.437 29.062-19.687 27.187-54.375 54.375-54.375 27.187 0 25.312 34.688 54.375 54.375Z"')
  })
  it("Copilot draws its installed program's mark", () => {
    const html = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'copilot' }))
    for (const s of ['class="provider-badge copilot"', 'title="Copilot"', 'viewBox="103 103 618 618"', 'd="M662.29 384.036L659.741 382.761', 'fill="currentColor"']) expect(html).toContain(s)
  })
  it('Grok Build, Kimi Code, Qwen Code and Pi each draw their own mark', () => {
    for (const [kind, title, viewBox, d] of [
      ['grok', 'Grok Build', '0 0 16 16', 'M0.58392448,14.9254204'],
      ['kimi', 'Kimi Code', '0 0 24 24', 'M19.514 7.342'],
      ['qwen', 'Qwen Code', '0 0 141.38 140', 'm140.93 85-16.35-28.33'],
      ['pi', 'Pi', '1 1 14 14', 'M1 1H11.7692']
    ] as const) {
      const html = renderToStaticMarkup(React.createElement(AgentBadge, { kind }))
      for (const s of [`class="provider-badge ${kind}"`, `title="${title}"`, `viewBox="${viewBox}"`, `d="${d}`, 'fill="currentColor"']) expect(html, kind).toContain(s)
    }
  })
  it('an agent of another program draws a bot', () => {
    expect(renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'custom' }))).toContain('class="provider-badge custom"')
  })
  // Provider plugin SDK §11: the icon a plugin declares, drawn as the built-in marks are; a bot for one without; a puzzle
  // once the list no longer holds the agent (its plugin gone), as the logo was in the plugin
  it('a declared agent draws its plugin\u2019s icon, a bot without one, and a puzzle once the plugin is gone', () => {
    const agent = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, publisher: 'Acme', command: `${id}-agent`, roles: ['interactive'], acp: { args: ['acp'] }, ...more })
    setDeclaredAgents(declaredAgentsOf({ plugins: [{ id: '@acme/mock-agents', displayName: 'Mock Agents', enabled: true, status: 'ready', dir: '/p/m', permissions: ['agents.register'],
      contributes: { agents: [agent('mock', 'Mock Agent', { icon: { viewBox: '0 0 24 24', d: 'M2 2h20v20H2z' } }), agent('echo', 'Echo Adapter')] } }] }))
    try {
      const icon = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'plugin', agentId: '@acme/mock-agents:mock' }))
      for (const s of ['class="provider-badge plugin"', 'title="Mock Agent"', 'viewBox="0 0 24 24"', 'd="M2 2h20v20H2z"', 'fill="currentColor"']) expect(icon).toContain(s)
      const bot = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'plugin', agentId: '@acme/mock-agents:echo' }))
      for (const s of ['class="provider-badge plugin"', 'title="Echo Adapter"', 'lucide-bot']) expect(bot).toContain(s)
      const gone = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'plugin', agentId: '@acme/gone:mock' }))
      for (const s of ['class="provider-badge plugin"', 'lucide-puzzle']) expect(gone).toContain(s)
    } finally {
      setDeclaredAgents({ agents: [], plugins: [], read: false })
    }
  })
  it('OpenCode draws its logo-mark, the outer O evenodd and the inner shade', () => {
    const html = renderToStaticMarkup(React.createElement(AgentBadge, { kind: 'opencode' }))
    for (const s of ['title="OpenCode"', 'viewBox="0 0 16 20"', 'd="M12 4H4V16H12V4ZM16 20H0V0H16V20Z"', 'fill-rule="evenodd"', 'd="M12 16H4V8H12V16Z"']) expect(html).toContain(s)
  })
})

// One rule for an agent's mark, read by the agent list's tiles and the empty screen's first-session guide
describe('agentMarkOf', () => {
  it('draws Claude and Codex as their accounts show them', () => {
    expect([agentMarkOf('claude', true).type, agentMarkOf('claude', true).props]).toEqual([ProviderBadge, { provider: 'claude' }])
    expect([agentMarkOf('codex', true).type, agentMarkOf('codex', true).props]).toEqual([ProviderBadge, { provider: 'codex' }])
  })
  it('draws any other agent by its catalog id: its own mark, a plugin’s, or a bot', () => {
    expect([agentMarkOf('github-copilot-cli', false).type, agentMarkOf('github-copilot-cli', false).props]).toEqual([AgentBadge, { kind: 'copilot', agentId: 'github-copilot-cli' }])
    expect(agentMarkOf('acme-tools:helper', false).props).toEqual({ kind: 'plugin', agentId: 'acme-tools:helper' })
    expect(agentMarkOf('custom.ext_1', false).props).toEqual({ kind: 'custom', agentId: 'custom.ext_1' })
  })
})

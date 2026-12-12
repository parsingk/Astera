// Release step 9 Task 4: an agent terminal pane draws Claude's waiting banner from the roll state the Host publishes for its
// session (rollStates in App.tsx, keyed by the agt_ id), and PaneGrid hands it that state.
import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { AgentTerminalTab } from '../lib/agentTerminals'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'en', t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))

const { AgentTerminalPane } = await import('./AgentTerminalPane')
const here = path.dirname(fileURLToPath(import.meta.url))
const grid = readFileSync(path.join(here, 'PaneGrid.tsx'), 'utf8')

const tab: AgentTerminalTab = {
  key: 'session:agt_x', sessionId: 'agt_x', termId: 'agt_x', name: 'Antigravity', preset: 'antigravity', cwd: 'D:/w', title: null,
  alive: true, state: 'working', prompt: null, route: 'D:/w'
}
const draw = (rollState: unknown): string =>
  renderToStaticMarkup(React.createElement(AgentTerminalPane, { tab, body: undefined, active: true, onOpenUrl: () => {}, onOpenFile: () => {}, rollState } as never))

describe('an agent terminal pane’s waiting banner', () => {
  it('an agent terminal pane draws the waiting banner from rollStates', () => {
    const html = draw({ sessionId: 'agt_x', state: 'waiting', scope: 'weekly', nextRetryAt: Date.UTC(2026, 11, 20, 3, 0) })
    expect(html).toContain('class="roll-banner"')
    expect(html).toContain('session.terminal.weeklyLimitWaiting')
  })

  it('draws no banner without a roll state', () => {
    expect(draw(null)).not.toContain('roll-banner')
  })

  it('PaneGrid hands each agent terminal pane the state kept under its session id', () => {
    expect(grid).toMatch(/schedState=\{schedStates\[a\.sessionId\] \?\? null\}\s+rollState=\{rollStates\[a\.sessionId\] \?\? null\}/)
  })
})

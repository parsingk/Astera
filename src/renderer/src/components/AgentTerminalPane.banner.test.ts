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

  // The absolute banners sit over the top of the pane: an ended session's head ("이어서 하기") is moved below them
  it('an ended session’s head sits below the roll banner, and not without one', () => {
    const ended = { ...tab, alive: false, state: 'unknown' as const }
    const drawEnded = (rollState: unknown, schedState: unknown = null): string =>
      renderToStaticMarkup(React.createElement(AgentTerminalPane, { tab: ended, body: undefined, active: true, onOpenUrl: () => {}, onOpenFile: () => {}, rollState, schedState } as never))
    const waiting = { sessionId: 'agt_x', state: 'waiting', scope: 'weekly', nextRetryAt: Date.UTC(2026, 11, 20, 3, 0) }
    expect(drawEnded(waiting)).toMatch(/class="remote-chat-head agent-terminal-head" style="margin-top:25px"/)
    expect(drawEnded(waiting, { sessionId: 'agt_x', state: 'active' })).toContain('style="margin-top:50px"')
    const bare = drawEnded(null)
    expect(bare).toContain('class="remote-chat-head agent-terminal-head"')
    expect(bare).not.toContain('margin-top')
    // A banner that is not drawn (none, nudged, stalled) reserves nothing
    expect(drawEnded({ sessionId: 'agt_x', state: 'none' })).not.toContain('margin-top')
  })

  it('PaneGrid hands each agent terminal pane the state kept under its session id', () => {
    expect(grid).toMatch(/schedState=\{schedStates\[a\.sessionId\] \?\? null\}\s+rollState=\{rollStates\[a\.sessionId\] \?\? null\}/)
  })
})

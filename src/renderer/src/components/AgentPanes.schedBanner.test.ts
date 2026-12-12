// Release step 5 Task 7: an Antigravity or OpenCode tab wears the schedule banner a Claude tab wears, keyed by its own id
// (`agt_` terminal, `acp_` chat). The panes draw xterm and a polled thread, so their wiring is pinned by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (f: string): string => readFileSync(path.join(here, f), 'utf8')

describe('agent tabs › the schedule banner', () => {
  it('the terminal pane draws SessionStateBanners for its session id', () => {
    const src = read('AgentTerminalPane.tsx')
    expect(src).toContain('<SessionStateBanners sessionId={tab.sessionId} rollState={rollState} schedState={schedState} />')
  })

  it('the chat pane draws it in a strip of its own above the thread, with the pane always under one wrapper', () => {
    const src = read('conversation/AcpConversationPane.tsx')
    expect(src).toContain('const bannerHeight = stateBannerHeight(null, schedState);')
    expect(src).toContain('<SessionStateBanners sessionId={sessionId} rollState={null} schedState={schedState} />')
    expect(src).toContain('{bannerHeight > 0 && (')
  })

  it('PaneGrid hands each its schedule state by its id', () => {
    const src = read('PaneGrid.tsx')
    expect(src).toContain('schedState={schedStates[a.id] ?? null}')
    expect(src).toContain('schedState={schedStates[a.sessionId] ?? null}')
  })
})

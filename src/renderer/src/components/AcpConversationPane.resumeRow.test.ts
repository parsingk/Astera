// Task 12 real run, check 3: a chat resumed after a change of its model profile was accepted showed the old profile in the
// status bar until the next look at the list, because the chat pane dropped what its resume answered. The terminal pane
// hands its resume's row up (onAgentRow); the chat pane now does the same, and the app takes it into the tab at once. The
// pane draws a polled thread, so its wiring is pinned by its text, as AgentPanes.schedBanner.test.ts pins the banner's.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (f: string): string => readFileSync(path.join(here, f), 'utf8')

describe("a chat's resume answers its tab", () => {
  it("the chat pane hands the row its native resume answered up, for this session alone", () => {
    const src = read('conversation/AcpConversationPane.tsx')
    expect(src).toContain('onRow?: (row: AcpSessionRow) => void;')
    expect(src).toMatch(/const resumed = r === null \|\| r === "canceled" \? undefined : acpRowsOf\(\[r\.body\]\)\[0\];\s+if \(resumed\?\.id === sessionId\) onRow\?\.\(resumed\);/)
  })

  it("PaneGrid hands a local chat's row to the app, and the app takes it into the tab", () => {
    expect(read('PaneGrid.tsx')).toContain('onRow={onAcpRow}')
    const app = read('../App.tsx')
    expect(app).toContain('onAcpRow={takeAcpRow}')
    expect(app).toContain('acpTabsWithRow(')
  })
})

// Remote render and outputs design §7.8: a file an agent sent in a remote chat opens only when the pane was given an
// opener, which resolves the path on the Runtime. The pane is held by its text.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const src = readFileSync(path.join(__dirname, 'RemoteConversationPane.tsx'), 'utf8')
const grid = readFileSync(path.join(__dirname, '..', 'PaneGrid.tsx'), 'utf8')

describe('RemoteConversationPane, sent files', () => {
  it('a sent file can be pressed only when an opener was given', () =>
    expect(src).toMatch(/<SentFileOpenContext\.Provider value=\{onOpenSentFile \?\? null\}>/))
  it('takes the opener as a prop', () => expect(src).toMatch(/onOpenSentFile\?: \(file: string\) => void/))
  it('the grid gives a remote chat the opener of its session\'s links', () =>
    expect(grid).toMatch(/<RemoteConversationPane session=\{r\} readOnly=\{readOnly\} onOpenRemoteUrl=\{[^\n]*\} onOpenSentFile=\{links\?\.onOpenSentFile\} \/>/))
  it('an ACP pane is given no sent-file opener', () => {
    expect(grid).toMatch(/<AcpConversationPane(?:(?!onOpenSentFile)[\s\S]){0,600}\/>/)
    // every ACP pane the grid draws, not only the first
    for (const m of grid.matchAll(/<AcpConversationPane[\s\S]*?\/>/g)) expect(m[0]).not.toContain('onOpenSentFile')
  })
})

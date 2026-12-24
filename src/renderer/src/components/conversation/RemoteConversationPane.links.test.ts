// Remote preview design §7.2: a link to the remote's own address in a remote chat opens its remote preview. The pane
// cannot be drawn under vitest's node environment (it reads a session over IPC), so the handler is pinned by its text.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const pane = readFileSync(path.join(dir, 'RemoteConversationPane.tsx'), 'utf8')
const acp = readFileSync(path.join(dir, 'AcpConversationPane.tsx'), 'utf8')
const handler = pane.slice(pane.indexOf('const onRemoteAnchor = '), pane.indexOf('const onRemoteAnchor = ') + 900)

describe('RemoteConversationPane: a link to the remote’s own address', () => {
  it('does nothing when it was not told where such a link goes: a local ACP session keeps today’s path', () => {
    expect(handler).toMatch(/^const onRemoteAnchor = \(e: ReactMouseEvent\): void => \{\s*if \(!onOpenRemoteUrl\) return/)
  })
  it('takes only an anchor whose address is a remote one, and takes it before anything else can open it', () => {
    expect(handler).toMatch(/const anchor = \(e\.target as Element \| null\)\?\.closest\?\.\("a\[href\]"\)/)
    expect(handler).toMatch(/const url = remoteHrefOf\(anchor\?\.getAttribute\("href"\)\);\s*if \(url === null\) return/)
    expect(handler.indexOf('remoteHrefOf(')).toBeLessThan(handler.indexOf('e.preventDefault()'))
    expect(handler.indexOf('e.preventDefault()')).toBeLessThan(handler.indexOf('onOpenRemoteUrl(url)'))
    expect(handler).toContain('e.stopPropagation()')
  })
  it('hears a click and a middle click, in the capture phase, on its root', () => {
    const root = pane.slice(pane.indexOf('data-slot="remote-conversation-pane"'), pane.indexOf('data-slot="remote-conversation-pane"') + 400)
    expect(root).toContain('onClickCapture={onRemoteAnchor}')
    expect(root).toContain('onAuxClickCapture={onRemoteAnchor}')
  })
  it('a middle click is the only other button it takes', () => {
    expect(handler).toMatch(/if \(e\.type === "auxclick" && e\.button !== 1\) return/)
  })
  it('an ACP session’s pane passes it on only when it is a remote one', () => {
    expect(acp).toMatch(/onOpenRemoteUrl=\{remote \? onOpenRemoteUrl : undefined\}/)
  })
})

// Remote render and outputs design §7.8: a file an agent sent in a remote chat opens only when the pane was given an
// opener, which resolves the path on the Runtime
describe('RemoteConversationPane: a file sent in a remote chat', () => {
  const grid = readFileSync(path.join(dir, '..', 'PaneGrid.tsx'), 'utf8')
  it('a sent file can be pressed only when an opener was given', () =>
    expect(pane).toMatch(/<SentFileOpenContext\.Provider value=\{onOpenSentFile \?\? null\}>/))
  it('takes the opener as a prop', () => expect(pane).toMatch(/onOpenSentFile\?: \(file: string\) => void/))
  it('the grid gives a remote chat the opener of its session’s links', () =>
    expect(grid).toMatch(/<RemoteConversationPane session=\{r\} readOnly=\{readOnly\} onOpenRemoteUrl=\{[^\n]*\} onOpenSentFile=\{links\?\.onOpenSentFile\} \/>/))
  it('an ACP pane is given no sent-file opener', () => {
    const all = [...grid.matchAll(/<AcpConversationPane[\s\S]*?\/>/g)]
    expect(all.length).toBeGreaterThan(0)
    for (const m of all) expect(m[0]).not.toContain('onOpenSentFile')
  })
})

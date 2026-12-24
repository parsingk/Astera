// What Back can reach in a preview tab. The pane holds an Electron <webview>, which cannot be drawn under vitest's node
// environment, so this is pinned by its text. Measured in the running app (remote preview check, 12-24): the guest is
// brought into existence on about:blank, which stayed the first entry of its history, so Back was offered on the first
// page a tab showed and led to an empty pane under the tab's address.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pane = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'BrowserPane.tsx'), 'utf8')

describe('BrowserPane: the blank page a guest starts on', () => {
  const stop = pane.slice(pane.indexOf('const onStop = (): void => {'), pane.indexOf('const onFinish = (): void => {'))
  it('is dropped from the history the first time the guest is on anything else', () => {
    expect(stop).toMatch(/if \(!blankDropped\.current && view\.getURL\(\) !== 'about:blank'\) \{\s*view\.clearHistory\(\)/)
  })
  it('is tried again when the history could not be cut then, and not once it is gone', () => {
    expect(stop).toMatch(/view\.clearHistory\(\)\s*blankDropped\.current = !view\.canGoBack\(\)\s*\}/)
    expect(pane).toMatch(/const blankDropped = useRef\(false\)/)
  })
  it('is decided before Back is offered', () => {
    expect(stop.indexOf('view.clearHistory()')).toBeGreaterThan(-1)
    expect(stop.indexOf('view.clearHistory()')).toBeLessThan(stop.indexOf('setCanBack(view.canGoBack())'))
  })
})

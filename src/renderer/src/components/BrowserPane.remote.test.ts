// A remote preview tab's page (remote preview design §7.5 load order, §7.6). The pane holds an Electron <webview>, which
// cannot be drawn under vitest's node environment, so how it treats a remote tab is pinned by its text.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pane = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'BrowserPane.tsx'), 'utf8')
const between = (from: string, to: string): string => {
  const i = pane.indexOf(from)
  expect(i, from).toBeGreaterThan(-1)
  const j = pane.indexOf(to, i + from.length)
  expect(j, to).toBeGreaterThan(i)
  return pane.slice(i, j)
}

describe('BrowserPane: a remote tab’s first load', () => {
  it('waits for the forward: on dom-ready a remote tab whose forward is not up loads nothing', () => {
    const ready = between('const onDomReady = (): void => {', "view.addEventListener('dom-ready', onDomReady)")
    expect(ready).toContain('onStateRef.current({ guestId: view.getWebContentsId() })')
    expect(ready).toMatch(/guestReady\.current = true\s*if \(tab\.remote && !forwardUpRef\.current\) return\s*firstLoad\.current = true\s*load\(tab\.remote \? urlRef\.current : initialUrl\.current\)/)
  })
  it('loads the tab’s address the first time the forward is up, wherever the forward has moved it', () => {
    const up = between('// The forward came up', '}, [forwardUp])')
    expect(pane).toMatch(/const forwardUp = forward\?\.kind === 'up'/)
    expect(up).toMatch(/if \(!tab\.remote \|\| !forwardUp \|\| !guestReady\.current\) return\s*if \(!firstLoad\.current\) \{\s*firstLoad\.current = true\s*load\(urlRef\.current\)\s*return\s*\}/)
  })
  it('a tab that showed an error loads again when the forward is back, and a tab showing a page is left alone', () => {
    const up = between('// The forward came up', '}, [forwardUp])')
    expect(up).toMatch(/const failed = errorRef\.current\s*if \(failed\) load\(failed\.kind === 'crashed' \? urlRef\.current : failed\.url\)/)
  })
  it('a reuse or a moved port before the first load loads nothing early', () => {
    expect(pane).toMatch(/if \(navigateNonce > 0 && \(!tab\.remote \|\| firstLoad\.current\)\) load\(urlRef\.current\)/)
  })
})

describe('BrowserPane: what a remote tab says', () => {
  it('every failed load of its own origin but an aborted one means the port is not answering', () => {
    const fail = between('const onFail = (e: Electron.DidFailLoadEvent): void => {', 'const onGone')
    expect(fail).toMatch(/const code = loadErrorKind\(e\.errorCode\)\s*const kind = code !== 'ignored' && isOwnOrigin\(tabRef\.current, at\) \? 'unreachable' : code/)
  })
  it('reads its state from the one rule, and draws the notice in place of the generic overlay', () => {
    expect(pane).toMatch(/const remoteView = tab\.remote\s*\? remoteViewOf\(\{ state: forward, loadFailed: error\?\.kind === 'unreachable' && isOwnOrigin\(tab, error\.url\), pageShown: shown && error === null, pending: serverPending, gaveUp \}\)\s*: null/)
    expect(pane).toMatch(/\{remoteView \? \(\s*<RemotePreviewNotice/)
    expect(pane).toContain('onRetryForward={() => onRetryForward?.()}')
    // The generic overlay only when the remote rule has nothing to say
    expect(pane).toMatch(/\) : \(\s*error && \(/)
  })
  it('dims the page under the dropped band', () => {
    expect(pane).toMatch(/className=\{`bp-stage\$\{frame \? ' fixed' : ''\}\$\{remoteView\?\.kind === 'dropped' && remoteView\.overPage \? ' remote-dropped' : ''\}`\}/)
  })
  it('knows a page is showing only after a load that did not fail', () => {
    const finish = between('const onFinish = (): void => {', 'const onNavigate')
    expect(finish).toContain('setShown(true)')
    expect(finish.indexOf('if (failedThisLoad.current) return')).toBeLessThan(finish.indexOf('setShown(true)'))
  })
})

// Final review 1 (A4), as measured on the real app: a load main cancelled (main/preview/remoteFrames.ts) fires no
// did-fail-load in the guest and leaves the page it had, so there is nothing for the pane to read: main tells the
// window, and App takes the tab on (App.remotePreview.test.ts)
describe('BrowserPane: a load main cancelled', () => {
  it('is not the pane’s to handle', () => {
    expect(pane).not.toContain('afterRefusedLoad')
    expect(pane).not.toContain('refusedByMain')
  })
})

// Remote workspace screens design §2.5: a server file's tab names its Runtime in a chip, and its tooltip gives the
// Runtime and the server path.
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WorkbenchTabs } from './WorkbenchTabs'

vi.mock('../i18n/I18nProvider', () => ({
  useI18n: () => ({ lang: 'ko', t: (key: string, p?: Record<string, unknown>) => (p ? `${key}${JSON.stringify(p)}` : key), tm: (m: unknown) => String(m) })
}))
const noop = (): void => {}
const draw = (tabs: unknown[]): string =>
  renderToStaticMarkup(
    React.createElement(WorkbenchTabs, {
      tabs: tabs as never,
      activeTabId: 'x',
      focused: true,
      onSelect: noop,
      onClose: noop,
      onNew: noop,
      onContextMenu: noop,
      onDragTabChange: noop,
      draggingTabId: null,
      onDropTabInBar: noop,
      renamingTabId: null,
      onRenameStart: noop,
      onRenameEnd: noop,
      activeSession: null
    })
  )

describe('WorkbenchTabs server file tab', () => {
  it("draws the file's name and its Runtime in a chip", () => {
    const html = draw([{ tabId: 'rfile:rt:p1:src/a.ts', kind: 'file', path: '/srv/repo/src/a.ts', title: 'a.ts', hint: null, dirty: true, server: 'build-box' }])
    expect(html).toContain('<span class="tab-title">a.ts</span>')
    expect(html).toMatch(/<span class="tab-server"[^>]*>build-box<\/span>/)
    expect(html).toContain('title="build-box\n/srv/repo/src/a.ts"')
    expect(html).toContain('tab-dirty')
  })
  it('a local file tab has no chip', () => {
    expect(draw([{ tabId: 'file:/a.ts', kind: 'file', path: '/a.ts', title: 'a.ts', hint: null, dirty: false }])).not.toContain('tab-server')
  })
  it("a server change's diff tab carries the Runtime chip too", () => {
    const html = draw([{ tabId: 'rdiff:rt:p1:f1', kind: 'git', title: 'a.ts', side: 'work', path: 'src/a.ts', server: 'build-box' }])
    expect(html).toMatch(/<span class="tab-server"[^>]*>build-box<\/span>/)
  })

  // Remote render and outputs design §7.2: a remote video's or image's tab names its Runtime the same way
  it('a remote media tab shows its Runtime chip beside the film glyph', () => {
    const html = draw([{ kind: 'media', tabId: 'rmedia:rt:p1:out/a.mp4', path: 'out/a.mp4', title: 'a.mp4', video: true, server: 'build-box' }])
    expect(html).toContain('<span class="tab-title">a.mp4</span>')
    expect(html).toMatch(/<span class="tab-server"[^>]*>build-box<\/span>/)
    expect(html).toContain('title="build-box\nout/a.mp4"')
    expect(html).toContain('tab-glyph')
  })
  it('a media tab of this computer has no chip, and its tooltip is its path alone', () => {
    const html = draw([{ kind: 'media', tabId: 'media:/clips/a.mp4', path: '/clips/a.mp4', title: 'a.mp4', video: true }])
    expect(html).not.toContain('tab-server')
    expect(html).toContain('title="/clips/a.mp4"')
  })

  // Remote preview design §7.5: a remote preview tab names its Runtime the same way
  it('a remote preview tab carries the Runtime chip, and its tooltip says whose address it is', () => {
    const html = draw([
      { tabId: 'browser:1', kind: 'browser', url: 'http://localhost:5174/', title: 'Shop', loading: false, agentRunning: false, server: 'build-box :5173', serverTitle: 'build-box 의 localhost:5173' }
    ])
    expect(html).toContain('<span class="tab-title">Shop</span>')
    expect(html).toMatch(/<span class="tab-server"[^>]*>build-box :5173<\/span>/)
    expect(html).toContain('title="build-box 의 localhost:5173\nhttp://localhost:5174/"')
  })
  it('a local preview tab has no chip, and its tooltip is its address', () => {
    const html = draw([{ tabId: 'browser:1', kind: 'browser', url: 'http://localhost:5173/', title: 'Shop', loading: false, agentRunning: false }])
    expect(html).not.toContain('tab-server')
    expect(html).toContain('title="http://localhost:5173/"')
  })
})

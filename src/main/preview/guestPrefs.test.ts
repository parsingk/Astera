// RW-36 (docs/remote-checks.md): what a page in a preview tab may do. The tag that makes the guest can carry any
// attribute, so what it asks for is taken away when it attaches, here in the handler Electron calls.
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { on: vi.fn(), whenReady: () => Promise.resolve() },
  session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setCertificateVerifyProc: vi.fn(), on: vi.fn(), webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() } }) }
}))

const { installPreviewGuards } = await import('./guest')
const { PREVIEW_PARTITION, remotePreviewPartition } = await import('../../core/preview/guards')

type Attach = (e: { preventDefault(): void }, prefs: Record<string, unknown>, params: Record<string, string>) => void
let attach: Attach
beforeEach(() => {
  const on = vi.fn()
  installPreviewGuards({ webContents: { on, send: vi.fn(), isDestroyed: () => false }, isDestroyed: () => false } as never, () => false)
  attach = on.mock.calls.find(([name]) => name === 'will-attach-webview')![1] as Attach
})

/** Everything a hostile or careless tag could ask for. */
const everything = (): Record<string, unknown> => ({
  preload: 'file:///evil.js',
  enableBlinkFeatures: 'ExecCommandInJavaScript',
  nodeIntegration: true,
  nodeIntegrationInSubFrames: true,
  contextIsolation: false,
  sandbox: false,
  webSecurity: false,
  webviewTag: true,
  allowRunningInsecureContent: true,
  experimentalFeatures: true
})

describe('the rights of a page in a preview tab', () => {
  for (const [what, partition] of [['this computer’s dev server', PREVIEW_PARTITION], ['a remote’s dev server', remotePreviewPartition('rt_1')]])
    it(`are none of the app’s, whatever the tag asks for: ${what}`, () => {
      const prefs = everything()
      const e = { preventDefault: vi.fn() }
      attach(e, prefs, { src: 'http://localhost:5173/', partition })
      expect(e.preventDefault).not.toHaveBeenCalled()
      expect(prefs).toMatchObject({
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
        experimentalFeatures: false
      })
      expect(prefs).not.toHaveProperty('preload')
      expect(prefs).not.toHaveProperty('enableBlinkFeatures')
    })

  it('a file, and a tag whose preferences name another partition than its own, are not attached', () => {
    const refused = (prefs: Record<string, unknown>, params: Record<string, string>): boolean => {
      const e = { preventDefault: vi.fn() }
      attach(e, prefs, params)
      return e.preventDefault.mock.calls.length > 0
    }
    expect(refused({}, { src: 'file:///C:/x', partition: PREVIEW_PARTITION })).toBe(true)
    expect(refused({ partition: '' }, { src: 'http://localhost:5173/', partition: PREVIEW_PARTITION })).toBe(true)
    expect(refused({}, { src: 'http://localhost:5173/', partition: 'persist:else' })).toBe(true)
  })
})

// When TerminalBody takes the keyboard (S5b Task 9 review, Important 1). The bottom panel's shells take it as they mount,
// as they always have. An agent terminal's body is mounted again on events the person did not cause (a reconnect's
// sweep, a resume from elsewhere), so it can be told not to: then it takes it only once its tab is activated later.
//
// There is no DOM here, so the component is run as a function with React's two hooks it uses standing in (each effect
// runs at once, a ref is a plain box) and xterm replaced by a terminal that counts its focus() calls.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const focus = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    useEffect: (f: () => void) => {
      f()
    },
    useRef: <T,>(v: T) => ({ current: v })
  }
})
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown> = {}
    cols = 80
    rows = 24
    loadAddon(): void {}
    open(): void {}
    focus(): void {
      focus()
    }
    write(): void {}
    clear(): void {}
    onData(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    attachCustomKeyEventHandler(): void {}
    dispose(): void {}
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('../../../core/theme/apply', () => ({ xtermThemeOf: () => ({}) }))
vi.mock('../lib/cursorBlink', () => ({ pinCursorBlinkOff: () => ({ dispose: () => {} }) }))
vi.mock('../lib/terminalFont', () => ({ useTerminalFont: () => ({ family: 'monospace' }) }))
vi.mock('../lib/theme', () => ({ useTheme: () => ({ theme: {} }) }))
vi.mock('../terminalLinks', () => ({ attachConsoleLinks: () => () => {} }))
vi.mock('../lib/terminalCopy', () => ({ selectionCopy: () => ({ key: () => true, dispose: () => {} }) }))
vi.mock('../lib/terminalFilePaste', () => ({ attachFilePaste: () => () => {}, isFilePasteKey: () => false }))

const { TerminalBody } = await import('./TerminalBody')

const props = (over: Record<string, unknown> = {}) => ({
  id: 'agt_0123456789ab',
  clearNonce: 0,
  active: false,
  cwd: null,
  onOpenUrl: () => {},
  onOpenFile: () => {},
  ...over
})

beforeEach(() => {
  focus.mockClear()
  vi.stubGlobal('window', {
    api: { platform: 'win32', on: () => () => {}, terminal: { write: () => {}, resize: () => {} }, files: {}, clipboard: {} }
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    }
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TerminalBody taking the keyboard', () => {
  it('a bottom panel shell takes it as it mounts, as it always did, and again as an active tab', () => {
    TerminalBody(props({ id: 't1' }))
    expect(focus).toHaveBeenCalledTimes(1)
    focus.mockClear()
    TerminalBody(props({ id: 't1', active: true }))
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('a remount of the agent pane’s body while the pane is not active does not take it', () => {
    TerminalBody(props({ focusOnMount: false, active: false }))
    expect(focus).not.toHaveBeenCalled()
  })

  it('one told not to take it as it mounts does not, even on a tab that is active then', () => {
    TerminalBody(props({ focusOnMount: false, active: true }))
    expect(focus).not.toHaveBeenCalled()
  })
})

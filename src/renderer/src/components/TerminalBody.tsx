import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FORCED_SELECTION_OPTIONS } from '../../../core/terminal/forcedSelection'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { xtermThemeOf } from '../../../core/theme/apply'
import { pinCursorBlinkOff } from '../lib/cursorBlink'
import { useTerminalFont } from '../lib/terminalFont'
import { useTheme } from '../lib/theme'
import { attachConsoleLinks } from '../terminalLinks'
import { activationFocusHeld } from '../lib/focusHold'
import { selectionCopy } from '../lib/terminalCopy'
import { attachFilePaste, isFilePasteKey } from '../lib/terminalFilePaste'
import * as sessionBus from '../lib/sessionBus'
import { stripControls } from '../../../core/context/contextRef'

/**
 * Project terminal body. Subscribes to terminal:data, and input goes to the PTY via terminal.write.
 * The xterm wiring is duplicated with RunPanel and TerminalView, and that is deliberate — TerminalView
 * carries concerns specific to claude's TUI (bracketed paste, the resize spam guard), so
 * folding all three into a shared hook would get messy. If the three copies actually drift apart and
 * cause a bug, that is when it gets extracted — the focus wiring (below) is the first such case, and
 * the copy key (lib/terminalCopy.ts, missing here until 2026-11-19) the second.
 * URL links come from the shared provider (terminalLinks.ts), and a paste of copied files from the one
 * TerminalView also uses (lib/terminalFilePaste.ts) — the pieces of xterm wiring that are not duplicated.
 * initialBuffer: recent output the parent passes in for replay — the body does not know projectPath, so
 * it cannot call list itself.
 * clearNonce: a counter the parent's (BottomPanel's) clear button increments — it clears without holding
 * a direct reference to term.
 * active: whether this tab is currently active — used for the focus wiring, following TerminalView's
 * precedent.
 * focusOnMount: whether it takes the keyboard as it mounts (default true, the bottom panel's shells). An agent terminal's
 * tab (S5b) mounts it again on events the person did not cause, a reconnect or a resume from elsewhere, and passes false
 * then: it takes the keyboard only when its tab is activated later.
 * pasteId: an agent terminal's session id (release step 7): text the editor or the problems list sends to that session is
 * pasted here, as a Claude terminal's is (TerminalView). Absent for the bottom panel's shells, which take no such send.
 */
export function TerminalBody({
  id,
  initialBuffer,
  clearNonce,
  active,
  cwd,
  onOpenUrl,
  onOpenFile,
  onOpenFolder,
  focusOnMount = true,
  pasteId
}: {
  id: string
  initialBuffer?: string
  clearNonce: number
  active: boolean
  /** Where the shell was opened (the bottom panel's root) — what a relative path link resolves
   *  against. null leaves only absolute paths as links. */
  cwd: string | null
  onOpenUrl: (url: string, ev: MouseEvent) => void
  /** A path link was activated — the path main resolved, and the line/column the output named */
  onOpenFile: (path: string, at: { line?: number; col?: number }) => void
  /** A folder link's click (D2, 2026-10-14), as in a session terminal. */
  onOpenFolder?: (path: string) => void
  /** Whether it takes the keyboard as it mounts; absent is yes. */
  focusOnMount?: boolean
  /** The agent session whose sends paste here (release step 7); absent for a shell. */
  pasteId?: string
}): React.JSX.Element {
  const { family } = useTerminalFont()
  const { theme } = useTheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const onOpenFileRef = useRef(onOpenFile)
  onOpenFileRef.current = onOpenFile
  const onOpenFolderRef = useRef(onOpenFolder)
  onOpenFolderRef.current = onOpenFolder
  // Read through a ref by the link provider, which the construction effect builds once per id
  const cwdRef = useRef(cwd)
  cwdRef.current = cwd

  // deps is [id] only — initialBuffer is for a single replay at mount and is deliberately left out (with
  // it in, every time the buffer grows xterm gets recreated and the screen is wiped). Output after that
  // is handled by the terminal:data subscription.
  useEffect(() => {
    const host = hostRef.current!
    const term = new Terminal({
      fontSize: 13,
      fontFamily: family,
      scrollback: 5000,
      theme: xtermThemeOf(theme),
      // Option-drag selects over a program that takes the mouse (core/terminal/forcedSelection.ts)
      ...FORCED_SELECTION_OPTIONS
    })
    // If a program run from the shell changes the cursor style and does not restore it, the cursor blinks (the same reason as in TerminalView)
    const blinkGuard = pinCursorBlinkOff(term)
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    // URLs and paths in the output are links; a path is a link only when main finds a regular file
    // there (files.resolveLink), relative ones against the folder the shell was opened in — the same
    // rule as a session terminal (TerminalView), with the same blind spot after a `cd`
    const disposeLinks = attachConsoleLinks(term, {
      onUrl: (url, ev) => onOpenUrlRef.current(url, ev),
      resolvePath: (target) => window.api.files.resolveLink(cwdRef.current ?? '', target, undefined, { dirs: true }).catch(() => null),
      onOpenFile: (path, at) => onOpenFileRef.current(path, at),
      onOpenFolder: (path) => onOpenFolderRef.current?.(path)
    })
    // Ctrl+C (Cmd+C on macOS) over a selection copies it, as in the other terminals; without this it reached the shell
    // as an interrupt and nothing was copied
    const isMac = window.api.platform === 'darwin'
    const copy = selectionCopy(term, {
      isMac,
      writeText: (text) => window.api.clipboard.writeText(text)
    })
    // Files copied outside the app type their paths: with files on the clipboard the paste key goes unprevented and
    // attachFilePaste takes the browser's paste event; otherwise Ctrl+V reaches the shell as before (PowerShell pastes)
    const detachFilePaste = attachFilePaste(host, term, (f) => window.api.files.pathForFile(f))
    term.attachCustomKeyEventHandler((e) =>
      isFilePasteKey(e, { isMac, hasFiles: () => window.api.clipboard.hasFiles() }) ? false : copy.key(e)
    )
    fit.fit()
    termRef.current = term
    fitRef.current = fit
    // so typing works immediately once the terminal opens — follows TerminalView's precedent; unless told not to
    if (focusOnMount) term.focus()
    if (initialBuffer) term.write(initialBuffer) // replay the previous output on re-entry
    const off = window.api.on('terminal:data', (e) => {
      if (e.id === id) term.write(e.data)
    })
    const input = term.onData((d) => window.api.terminal.write(id, d))
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (host.clientWidth === 0 || host.clientHeight === 0) return
        fit.fit()
        window.api.terminal.resize(id, term.cols, term.rows)
      }, 60)
    })
    observer.observe(host)
    return () => {
      disposeLinks()
      copy.dispose()
      detachFilePaste()
      off()
      blinkGuard.dispose()
      input.dispose()
      observer.disconnect()
      clearTimeout(resizeTimer)
      termRef.current = null
      fitRef.current = null
      term.dispose()
    }
  }, [id])

  // An agent session's text from the editor or the problems list (release step 7) comes in through xterm's own paste, as a
  // Claude terminal's does (TerminalView): bracketed and unsubmitted, with its line breaks. Never a control character (an
  // ESC[201~ in a pasted file would end bracketed paste early and the next line break would be an Enter), never several
  // lines while bracketed paste is off, when each line break is an Enter, and never an Enter of its own (`submits: false`:
  // the browser's send submits through the Host instead). After the effect above, so the terminal is there.
  useEffect(() => {
    if (pasteId === undefined) return
    return sessionBus.registerPaste(
      pasteId,
      (text) => {
        const term = termRef.current
        if (!term) return false
        term.paste(stripControls(text).text)
      },
      { accepts: (text) => !/[\r\n]/.test(text) || termRef.current?.modes.bracketedPasteMode === true, submits: false }
    )
  }, [pasteId, id])

  // Same rationale as TerminalView's font effect: mutate options rather than widen the construction
  // effect's deps, then refit. This file has no onResize wiring — the ResizeObserver above sends the
  // resize directly, so the same call is made here.
  useEffect(() => {
    const term = termRef.current
    const host = hostRef.current
    if (!term || !host) return
    term.options.fontFamily = family
    // Same guard as the ResizeObserver above: a hidden inactive tab has clientWidth/clientHeight 0,
    // and fit() would be a no-op, but the resize call below would still send a same-size resize to
    // the PTY on every font change and every mount.
    if (host.clientWidth === 0 || host.clientHeight === 0) return
    fitRef.current?.fit()
    window.api.terminal.resize(id, term.cols, term.rows)
  }, [family, id])

  // Recolour only when the theme changes. Recreating would wipe the scrollback — this file's convention.
  useEffect(() => {
    const term = termRef.current
    if (term) term.options.theme = xtermThemeOf(theme)
  }, [theme])

  // Focus when this tab becomes active (a tab click) — the same shape as TerminalView's active effect.
  // Unlike a session, a terminal has no state such as 'exited', so active is all that has to be checked
  // Told not to take the keyboard as it mounts, it starts from the `active` it mounted with, so only a later change takes
  // it (and StrictMode's second run of this effect is no change either).
  const lastActive = useRef<boolean | null>(focusOnMount ? null : active)
  useEffect(() => {
    if (lastActive.current === active) return
    lastActive.current = active
    if (active && !activationFocusHeld()) termRef.current?.focus()
  }, [active])

  // Clear — does nothing on the initial render (nonce 0)
  useEffect(() => {
    if (clearNonce > 0) termRef.current?.clear()
  }, [clearNonce])

  return <div className="run-panel-host" ref={hostRef} />
}

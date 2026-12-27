// A terminal session on a paired Runtime (remote runtime design Phase 9b, N13, N17). Its output is the Runtime's pty
// stream, carried by main under the tab's key (main/remote/remoteStreams.ts): a checkpoint resets the view, output
// follows it. Input and resize are Host commands on that Runtime. Nothing here resolves a path or reads a local file
// (D8.2): the Runtime's paths are not this machine's. A path printed here is a link only when the Runtime itself says
// it names a file of the session's project (remote render and outputs design §7.8).
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FORCED_SELECTION_OPTIONS } from '../../../core/terminal/forcedSelection'
import '@xterm/xterm/css/xterm.css'
import { nextResize, type Dims } from '../../../core/terminal/resize'
import { xtermThemeOf } from '../../../core/theme/apply'
import { NOTE_RESERVE_PX, PaneSize, showOwn, showPty, wantedOf } from '../lib/terminalScale'
import { pinCursorBlinkOff } from '../lib/cursorBlink'
import * as sessionBus from '../lib/sessionBus'
import { useI18n } from '../i18n/I18nProvider'
import { noteServerAnswer, noteServerCode, pingServer, reconnectServer, reconnectingKey, serverLinkOf, useServerLink } from '../lib/serverLinks'
import { useTerminalFont } from '../lib/terminalFont'
import { useTheme } from '../lib/theme'
import { copyTextFor } from '../../../core/terminal/copy'
import { goneOutcome, InputCoalescer, remoteCall, type RemoteSessionRef } from '../lib/remoteSessions'
import { activationFocusHeld } from '../lib/focusHold'
import { ServerShellBanner } from './ServerShellBanner'
import { linkLine } from './remoteRuntimesText'
import { attachConsoleLinks } from '../terminalLinks'
import { shellGoneByRestart, type ShellEnd } from '../lib/serverShellTabs'

const RETRY_MS = 5_000

/** `shellGone`: a server shell its server no longer has (its Astera restarted). */
/** `shellEnded`: a server shell tab that already knows how its shell ended, before any stream says it (final review I4). */
type Banner =
  | { kind: 'reconnecting' }
  | { kind: 'gone'; message: string }
  | { kind: 'ended'; code: number }
  | { kind: 'shellGone' }
  | { kind: 'shellEnded'; end: ShellEnd }
  | null

/** What a shell tab shows from its own end: a restored tab whose shell ended long ago has no stream left to say it. */
function bannerOfEnd(end: ShellEnd | null): Banner {
  return end === null ? null : { kind: 'shellEnded', end }
}

/** What a tab types and sizes with: a session's commands, or a server shell's (server terminal design 1.3). */
const SESSION_COMMANDS = { input: 'sessions-input', resize: 'sessions-resize' } as const
const SHELL_COMMANDS = { input: 'terminals-input', resize: 'terminals-resize' } as const

/** A server shell's tab (server terminal design 1.3): told how its shell ended, and asked for a new one in its project. */
export interface ServerShellHooks {
  /** The server's name as it is now, for the band a disconnect draws (remote status design §7.8). */
  serverName: string
  /** How the tab's shell ended, when it already knows. */
  ended?: ShellEnd | null
  onEnded: (end: ShellEnd) => void
  onReopen: () => void
}

export function RemoteTerminalView({
  session,
  readOnly,
  active = false,
  shell,
  onOpenUrl,
  resolvePath,
  onOpenFile
}: {
  session: RemoteSessionRef
  readOnly: boolean
  active?: boolean
  /** A server shell rather than an agent session: it types and sizes through the terminals commands, drops what is typed
   *  while its link is down, and says how it ended with a way to open another. */
  shell?: ServerShellHooks
  /** Where a web address printed here goes (remote preview design §7.2). Given, every web address is a link. Absent,
   *  nothing here is a link. */
  onOpenUrl?: (url: string, ev: MouseEvent) => void
  /** A printed path, asked of the Runtime (remote render and outputs design §7.8): the file's path from its project's
   *  root, or null when it names none. Without it a path stays plain text: it is the Runtime's (D8.2). */
  resolvePath?: (target: string) => Promise<string | null>
  /** Opens the file a resolved path names, at the line printed with it. A folder is never a link here. */
  onOpenFile?: (rel: string, at: { line?: number; col?: number }) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const { family } = useTerminalFont()
  const { theme } = useTheme()
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const [banner, setBanner] = useState<Banner>(() => bannerOfEnd(shell?.ended ?? null))
  const shellRef = useRef(shell)
  shellRef.current = shell
  const onOpenUrlRef = useRef(onOpenUrl)
  onOpenUrlRef.current = onOpenUrl
  const resolvePathRef = useRef(resolvePath)
  resolvePathRef.current = resolvePath
  const onOpenFileRef = useRef(onOpenFile)
  onOpenFileRef.current = onOpenFile
  /** Whether the tab says it is reconnecting: a server shell's keys are dropped meanwhile, never sent later. */
  const reconnectingRef = useRef(false)
  reconnectingRef.current = banner?.kind === 'reconnecting'
  /** 지금 다시 연결: set by the stream's effect, which holds the attach. */
  const reconnectRef = useRef<() => void>(() => {})
  /** Attaches the stream again from the start: set by the stream's effect, called when a disconnect is undone. */
  const reattachRef = useRef<() => void>(() => {})
  /** The stream's input queue, while its effect holds it. */
  const inputRef = useRef<InputCoalescer | null>(null)
  // A server shell's queued keys are dropped once its link drops or it ends: sent after the reconnect, they would run late
  // (the spec's late Enter, final review I1)
  useEffect(() => {
    if (shellRef.current !== undefined && (banner?.kind === 'reconnecting' || banner?.kind === 'gone' || banner?.kind === 'shellGone' || banner?.kind === 'ended')) inputRef.current?.clear()
  }, [banner?.kind])
  /** The note shown while the pty is at another computer's size (terminalScale.ts), or null: the Runtime's own app typed
   *  last, another controller did, or the Runtime is older and keeps the size where it is whoever types. */
  const [sizeNote, setSizeNote] = useState<'remote.session.sizedHost' | 'remote.session.sizedOther' | 'remote.session.sizedHostFixed' | null>(null)
  /** The last input did not reach the Runtime (review I1): said until one does. */
  const [inputLost, setInputLost] = useState(false)
  const aliveRef = useRef(session.alive)
  aliveRef.current = session.alive
  const { key, runtimeId, sessionId, ptyId } = session
  // Whether the server's Astera is off, for the reconnecting note (R3 re-check)
  const serverLink = useServerLink(runtimeId)
  // Disconnected on this computer (remote status design §7.8): the stream was given up and nothing tries again. Once the
  // person reconnects, the tab attaches again: the session, or a terminal's shell, went on there meanwhile
  const wasDisconnected = useRef(serverLink.disconnected)
  useEffect(() => {
    if (wasDisconnected.current && !serverLink.disconnected) reattachRef.current()
    wasDisconnected.current = serverLink.disconnected
  }, [serverLink.disconnected])
  /** A server shell's stream is its server's link (server terminal design 1.3): its drop marks the link down, and its
   *  return from a drop marks it up, so the tab's dot, a close held meanwhile and a failed restore follow it. A session
   *  tab tells nobody, as before. */
  const wasReconnecting = useRef(false)
  useEffect(() => {
    if (shellRef.current === undefined) return
    const now = banner?.kind === 'reconnecting'
    if (now && !wasReconnecting.current) noteServerAnswer(runtimeId, true)
    // A stream that was given up is not one that came back: the link store was told why where it ended
    if (!now && wasReconnecting.current && banner?.kind !== 'gone') noteServerAnswer(runtimeId, false)
    wasReconnecting.current = now
  }, [banner?.kind, runtimeId])

  useEffect(() => {
    if (!ptyId) {
      setBanner({ kind: 'gone', message: t('remote.session.noPty') })
      return
    }
    const host = hostRef.current!
    // An OSC 8 hyperlink opens nothing either: without a handler xterm would ask with a blocking confirm() and try
    // window.open() (terminalLinks.ts, 2026-11-19)
    // Option-drag selects over a program that takes the mouse (core/terminal/forcedSelection.ts)
    const term = new Terminal({ fontSize: 14, fontFamily: family, scrollback: 5000, theme: xtermThemeOf(theme), linkHandler: { activate: () => {} }, ...FORCED_SELECTION_OPTIONS })
    const blinkGuard = pinCursorBlinkOff(term)
    term.open(host)
    termRef.current = term
    // Web addresses, and the paths the Runtime resolves into the session's project (design §7.8). The provider is
    // attached once: what resolves and what opens are read when a path is asked about, so a resolver that arrives later
    // (the Runtime's projects were not read yet) still makes the paths links. With none, every path is a miss and stays
    // plain text
    const unlink = onOpenUrlRef.current
      ? attachConsoleLinks(term, {
          onUrl: (url, ev) => onOpenUrlRef.current?.(url, ev),
          resolvePath: (target) => resolvePathRef.current?.(target) ?? Promise.resolve(null),
          onOpenFile: (rel, at) => onOpenFileRef.current?.(rel, at)
        })
      : null
    let disposed = false

    /** The pty's size on the Runtime (checkpoints and resize events) and whether this tab owns it: the size follows the
     *  side that typed last (the Runtime's registry `sizeOwner`). A tab that does not own it shows the pty whole at a
     *  smaller font instead of cutting rows off, and says so. */
    const pane = new PaneSize()
    let lastSent: Dims | null = null
    const commands = shellRef.current !== undefined ? SHELL_COMMANDS : SESSION_COMMANDS
    /** What is typed goes in: not on a read-only pairing, and not into a server shell while its link is down. */
    const accepts = (): boolean => !readOnlyRef.current && !(shellRef.current !== undefined && reconnectingRef.current)
    const input = new InputCoalescer((data) => remoteCall(runtimeId, commands.input, { id: sessionId, data }), {
      onDelivery: (ok) => !disposed && setInputLost(!ok),
      // A shell runs what it is sent: the tail of a paste whose head was lost must not run (final review I1)
      dropAfterFailure: shellRef.current !== undefined
    })
    inputRef.current = input
    /** The session ended: a stream given up after that is not a reason to reconnect (review M1). */
    let ended = false

    /** Draws this tab's own grid or the pty's size, whichever it owns. A read-only pairing never resizes the pty, so it
     *  always shows it at its size. */
    const show = (): void => {
      const wanted = wantedOf(term, host)
      if (!wanted) return
      const note = !readOnlyRef.current && pane.note(wanted)
      const shows = readOnlyRef.current ? (pane.pty ?? 'own') : pane.shows()
      if (shows === 'own') showOwn(term, host)
      else showPty(term, host, shows, note ? NOTE_RESERVE_PX : 0)
      setSizeNote(!note ? null : pane.reason === 'other' ? 'remote.session.sizedOther' : pane.latest ? 'remote.session.sizedHost' : 'remote.session.sizedHostFixed')
    }
    const fit = (): void => {
      const wanted = wantedOf(term, host)
      if (!wanted) return
      const d = readOnlyRef.current ? null : nextResize(lastSent, wanted.cols, wanted.rows)
      if (d) {
        lastSent = d
        pane.sent(d)
        void remoteCall(runtimeId, commands.resize, { id: sessionId, cols: d.cols, rows: d.rows }).then((r) => {
          if (disposed || r.status !== 200) return
          // Not applied: the Runtime keeps the size for when this tab types; someone else typed last.
          const b = (r.body ?? {}) as { applied?: unknown; reason?: unknown; latest?: unknown }
          pane.answered(d, { applied: b.applied === true, ...(typeof b.reason === 'string' ? { reason: b.reason } : {}), latest: b.latest === true })
          show()
        })
      }
      show()
    }
    fitRef.current = fit

    // Registered before the output, so a checkpoint held for this tab is drawn ahead of what followed it.
    const offReset = sessionBus.onReset(key, (c) => {
      // The pty's size, read against the size this tab asked for last; the resize asked again below says for sure (a
      // reconnect after someone else typed meanwhile, final review I6).
      pane.reset({ cols: c.cols, rows: c.rows })
      lastSent = null
      term.reset()
      term.resize(c.cols, c.rows)
      term.write(c.state)
      term.write(c.pending)
      ended = c.exitCode !== undefined
      setBanner(c.exitCode !== undefined ? { kind: 'ended', code: c.exitCode } : null)
      if (c.exitCode !== undefined) shellRef.current?.onEnded({ kind: 'exit', code: c.exitCode })
      // Drawn at the pty's size; now fitted to this pane, unless the Runtime's side owns the size.
      fit()
    })
    const detachOutput = sessionBus.attach(key, (data) => {
      // Output that was on its way when this computer disconnected does not take the band away: the stream is gone
      setBanner((b) => (b?.kind === 'reconnecting' && !serverLinkOf(runtimeId).disconnected ? null : b))
      term.write(data)
    })
    const offSize = window.api.on('session:remote-size', (e) => {
      if (e.sessionId !== key) return
      const owned = pane.owned
      pane.heard({ cols: e.cols, rows: e.rows })
      // Someone else took the size: asking again with this tab's size says who (the note names them).
      if (owned && !pane.owned && !readOnlyRef.current) {
        lastSent = null
        fit()
      } else show()
    })
    const offExit = window.api.on('session:remote-exit', (e) => {
      if (e.sessionId !== key) return
      ended = true
      setBanner({ kind: 'ended', code: e.code })
      shellRef.current?.onEnded({ kind: 'exit', code: e.code })
    })
    // The connection dropped while the stream lives on: the link reconnects it, and the tab says so meanwhile (I1).
    const offLink = window.api.on('session:remote-link', (e) => {
      if (e.sessionId !== key) return
      if (e.state === 'down') setBanner((b) => (b === null || b.kind === 'reconnecting' ? { kind: 'reconnecting' } : b))
      else setBanner((b) => (b?.kind === 'reconnecting' ? null : b))
    })
    let retry: ReturnType<typeof setTimeout> | undefined
    const attach = (): void => {
      void window.api.remoteSessions.attach(runtimeId, sessionId, ptyId)
    }
    const offGone = window.api.on('session:remote-gone', (e) => {
      if (e.sessionId !== key) return
      const outcome = goneOutcome(e.code, { ended: ended || !aliveRef.current })
      if (outcome === 'ended') return
      if (outcome === 'disconnected') {
        // This computer disconnected from the Runtime (remote status design §7.8): the link store hears it, and no timer
        // is set. The tab says so and waits for the reconnect, which attaches it again (the effect on the link above)
        noteServerCode(runtimeId, e.code)
        clearTimeout(retry)
        setBanner({ kind: 'reconnecting' })
        return
      }
      if (outcome === 'final') {
        noteServerCode(runtimeId, e.code, e.reason)
        const goneWhy = linkLine(e.code, t as never, e.reason) ?? e.message
        // A server shell its server no longer has ended with it: its Astera restarted (server terminal design 1.3). One whose
        // pairing was refused ended too (removing a pairing ends its shells), and says why as a session's tab does
        if (shellRef.current !== undefined) {
          ended = true
          if (shellGoneByRestart(e.code)) setBanner({ kind: 'shellGone' })
          else setBanner({ kind: 'gone', message: goneWhy })
          shellRef.current?.onEnded({ kind: 'gone' })
          return
        }
        setBanner({ kind: 'gone', message: goneWhy })
        return
      }
      // The Runtime cannot be reached, or the pty is not there yet: try again, while the tab is open.
      setBanner({ kind: 'reconnecting' })
      clearTimeout(retry)
      retry = setTimeout(() => {
        void window.api.remoteSessions.detach(key).then(() => !disposed && attach())
      }, RETRY_MS)
    })
    attach()
    reattachRef.current = () => {
      clearTimeout(retry)
      void window.api.remoteSessions.detach(key).then(() => !disposed && attach())
    }
    reconnectRef.current = () => {
      void pingServer(runtimeId).then((up) => {
        if (!up || disposed) return
        clearTimeout(retry)
        void window.api.remoteSessions.detach(key).then(() => !disposed && attach())
      })
    }

    const isMac = window.api.platform === 'darwin'
    let latchedSelection = ''
    const selectionLatch = term.onSelectionChange(() => {
      latchedSelection = term.getSelection()
    })
    const clipMod = (e: KeyboardEvent): boolean => (isMac ? e.metaKey : e.ctrlKey)
    const otherMod = (e: KeyboardEvent): boolean => (isMac ? e.ctrlKey : e.metaKey)
    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.key === 'Enter' && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        if (accepts()) input.push('\x1b\r')
        return false
      }
      if (e.type === 'keydown' && (e.key === 'c' || e.key === 'C') && clipMod(e) && !e.altKey && !otherMod(e) && !e.shiftKey) {
        const text = copyTextFor(latchedSelection, term.getSelection())
        if (text !== null) {
          window.api.clipboard.writeText(text)
          term.clearSelection()
          latchedSelection = ''
          return false
        }
        return true
      }
      // Text from the clipboard goes in as text, bracketed like a paste; a copied file is never turned into a path here.
      if (e.type === 'keydown' && (e.key === 'v' || e.key === 'V') && clipMod(e) && !e.altKey && !otherMod(e)) {
        e.preventDefault()
        const text = window.api.clipboard.readText()
        if (text && accepts()) term.paste(text)
        return false
      }
      return true
    })
    const typed = term.onData((d) => {
      if (accepts()) input.push(d)
    })

    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(fit, 60)
    })
    observer.observe(host)

    return () => {
      disposed = true
      clearTimeout(retry)
      clearTimeout(resizeTimer)
      observer.disconnect()
      input.dispose()
      inputRef.current = null
      typed.dispose()
      selectionLatch.dispose()
      offReset()
      detachOutput()
      offSize()
      offExit()
      offGone()
      offLink()
      void window.api.remoteSessions.detach(key)
      sessionBus.discard(key)
      blinkGuard.dispose()
      termRef.current = null
      fitRef.current = null
      unlink?.()
      term.dispose()
      reattachRef.current = () => {}
    }
    // A roll gives the tab a new pty: the view starts again from its checkpoint.
  }, [key, ptyId])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontFamily = family
    fitRef.current?.()
  }, [family])

  useEffect(() => {
    const term = termRef.current
    if (term) term.options.theme = xtermThemeOf(theme)
  }, [theme])

  useEffect(() => {
    if (active && !activationFocusHeld()) termRef.current?.focus()
  }, [active])

  return (
    <div className="terminal-wrap">
      <div className="terminal-host" ref={hostRef} />
      {(readOnly || sizeNote || banner || inputLost) && (
        <div className="remote-session-banners">
          {banner?.kind === 'reconnecting' && shell !== undefined && (
            <ServerShellBanner
              state={serverLink.disconnected ? { kind: 'disconnected', name: shell.serverName } : { kind: 'down', hostOff: serverLink.hostOff }}
              onReconnect={() => (serverLink.disconnected ? void reconnectServer(runtimeId) : reconnectRef.current())}
              onReopen={shell.onReopen}
            />
          )}
          {banner?.kind === 'reconnecting' && shell === undefined && <div className="remote-session-banner">{t(reconnectingKey(serverLink))}</div>}
          {banner?.kind === 'gone' && <div className="remote-session-banner is-error">{t('remote.session.gone', { message: banner.message })}</div>}
          {readOnly && <div className="remote-session-banner">{t('remote.session.readOnly')}</div>}
          {sizeNote && <div className="remote-session-banner">{t(sizeNote)}</div>}
          {inputLost && !readOnly && <div className="remote-session-banner is-error">{t('remote.session.inputLost')}</div>}
        </div>
      )}
      {banner?.kind === 'ended' && shell === undefined && (
        <div className="exit-overlay">
          <p>{t('remote.session.ended', { code: banner.code })}</p>
        </div>
      )}
      {(banner?.kind === 'ended' || banner?.kind === 'shellGone' || banner?.kind === 'shellEnded') && shell !== undefined && (
        <ServerShellBanner
          state={{
            kind: 'ended',
            end: banner.kind === 'shellEnded' ? banner.end : banner.kind === 'ended' ? { kind: 'exit', code: banner.code } : { kind: 'gone' }
          }}
          onReconnect={() => reconnectRef.current()}
          onReopen={shell.onReopen}
        />
      )}
    </div>
  )
}

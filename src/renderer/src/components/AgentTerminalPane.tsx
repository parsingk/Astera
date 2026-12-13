// An agent terminal session's tab (S5b Task 9): an Antigravity or OpenCode TUI the Host runs, drawn by the same terminal
// body as a bottom panel shell, typed into and read by the session id (main holds its pty under it, ruling R6). The
// terminal is mounted for the tab's whole life once its replay was read (`body`), and again for each new pty main takes
// back for it (a resume, a reconnect: `body.gen`), so the screen is the Host's replay and the new pty gets this tab's size.
// While the session lives nothing else is drawn: the agent's own screen is the tab, as a Claude terminal's is, unless its
// end was refused (a close or End session the Host or main refused): a head row then says why and offers End again,
// since the agent still runs. Once it ended, a head row names it and offers Resume, which starts it again on its own
// conversation; a refusal is said there, in the app's words.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { TerminalBody } from './TerminalBody'
import { SessionStateBanners, stateBannerHeight } from './SessionStateBanners'
import type { RollStateEvent, SchedStateEvent } from '../../../core/types'
import { localAcpCall } from '../lib/acpSessions'
import { callErrorText } from '../lib/remoteSessions'
import { activationFocusHeld } from '../lib/focusHold'
import { agentBodyFocusesOnMount, resumeAgentTerminal, type AgentTerminalRow, type AgentTerminalTab } from '../lib/agentTerminals'
import { confirmModelChange } from '../lib/modelProfileChange'

/** The head row of an ended session (or of one whose resume was refused): its agent, that it ended, why a resume did not
 *  happen, and Resume. Of a running session whose end was refused: why, and End (`onEnd`) to try again. */
export function AgentTerminalHead({
  tab,
  resuming,
  error,
  onResume,
  onEnd,
  offsetTop = 0
}: {
  tab: AgentTerminalTab
  resuming: boolean
  error: string | null
  onResume: () => void
  onEnd?: () => void
  /** The height of the state banners drawn over the top of the pane (`stateBannerHeight`), so the head sits below them. */
  offsetTop?: number
}): ReactNode {
  const { t } = useI18n()
  return (
    <div className="remote-chat-head agent-terminal-head" {...(offsetTop > 0 ? { style: { marginTop: offsetTop } } : {})}>
      <span className="remote-session-name">{tab.name}</span>
      {!tab.alive && <span className="remote-chat-status">{t('agentTerminal.ended')}</span>}
      {error !== null && (
        <span className="remote-chat-note agent-terminal-error" role="alert">
          {error}
        </span>
      )}
      <span className="remote-chat-spacer" />
      {tab.alive && onEnd && (
        <button type="button" className="remote-chat-button" onClick={onEnd}>
          {t('agentTerminal.end')}
        </button>
      )}
      {!tab.alive && (
        <button type="button" className="remote-chat-button" disabled={resuming} onClick={onResume}>
          {t(resuming ? 'agentTerminal.resuming' : 'agentTerminal.resume')}
        </button>
      )}
    </div>
  )
}

export function AgentTerminalPane({
  tab,
  body,
  active,
  onOpenUrl,
  onOpenFile,
  onOpenFolder,
  onRow,
  endError = null,
  onEnd,
  schedState = null,
  rollState = null
}: {
  tab: AgentTerminalTab
  /** The replay its terminal starts from and which pty main holds for it (a new one: a new terminal); undefined until
   *  read, and nothing is mounted until then. */
  body: { buffer: string; gen: number } | undefined
  active: boolean
  onOpenUrl: (url: string, ev: MouseEvent) => void
  onOpenFile: (path: string, at: { line?: number; col?: number }) => void
  onOpenFolder?: (path: string) => void
  /** The session's row after a resume the Host did: the tab takes it at once, before main's push says the same. */
  onRow?: (row: AgentTerminalRow) => void
  /** What its end was refused for (final review, Important 1): said, with End, while the session runs. */
  endError?: string | null
  /** End session, pressed again in the head row after a refusal. */
  onEnd?: () => void
  /** The session's schedule, when it has a live one (release step 5): the same banner a Claude terminal wears. */
  schedState?: SchedStateEvent | null
  /** The Host's wait for an Antigravity limit (release step 9, preview), drawn as the Claude terminal's waiting banner. */
  rollState?: RollStateEvent | null
}): ReactNode {
  const { t, tm } = useI18n()
  const [resuming, setResuming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A Resume pressed here: the terminal main's new pty brings takes the keyboard, as no other remount does
  const [resumedHere, setResumedHere] = useState(false)
  const gen = body?.gen
  const genRef = useRef(gen)
  genRef.current = gen
  useEffect(() => {
    setResumedHere(false)
  }, [gen])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Live again (a resume from here, the CLI or another window): what a resume was refused for is no longer so
  useEffect(() => {
    if (tab.alive) setError(null)
  }, [tab.alive])

  const resume = async (): Promise<void> => {
    if (resuming) return
    setResuming(true)
    setError(null)
    const genBefore = genRef.current
    try {
      // Through the folder the tab was opened through, which main allows. A model profile that changed since the session
      // started is put to the person first (model profiles design 3.5)
      const r = await resumeAgentTerminal(localAcpCall(tab.route), tab, (d) => confirmModelChange(d, t))
      if (!mounted.current) return
      if ('row' in r) {
        // Only for a terminal still to come: one main's new pty already brought is not taken over now
        if (genRef.current === genBefore) setResumedHere(true)
        onRow?.(r.row)
      } else if ('refusal' in r) setError(tm(r.refusal))
      // Canceled: the person kept the session as it is, and nothing more is said
    } catch (err) {
      // A call that failed before any Host answered: its own words
      if (mounted.current) setError(callErrorText(err))
    } finally {
      if (mounted.current) setResuming(false)
    }
  }

  // An end refused is said only while the session runs: once it ended there is nothing left to end
  const endSaid = tab.alive ? endError : null
  const said = error ?? endSaid
  return (
    <>
      <SessionStateBanners sessionId={tab.sessionId} rollState={rollState} schedState={schedState} />
      {(!tab.alive || said !== null) && (
        <AgentTerminalHead
          tab={tab}
          resuming={resuming}
          error={said}
          onResume={() => void resume()}
          offsetTop={stateBannerHeight(rollState, schedState)}
          {...(endSaid !== null && onEnd ? { onEnd } : {})}
        />
      )}
      {body && (
        <TerminalBody
          key={`${tab.termId}:${body.gen}`}
          id={tab.termId}
          initialBuffer={body.buffer}
          clearNonce={0}
          active={active}
          // Mounted again on a reconnect or a resume from elsewhere: it must not take the keys typed in another pane
          focusOnMount={agentBodyFocusesOnMount({ active, held: activationFocusHeld(), gen: body.gen, resumedHere })}
          cwd={tab.cwd}
          onOpenUrl={onOpenUrl}
          onOpenFile={onOpenFile}
          onOpenFolder={onOpenFolder}
          // The editor's and the problems list's text for this session pastes here (release step 7, lib/agentSendHold.ts)
          pasteId={tab.sessionId}
        />
      )}
    </>
  )
}

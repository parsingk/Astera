// An agent terminal session's tab (S5b Task 9): an Antigravity or OpenCode TUI the Host runs, drawn by the same terminal
// body as a bottom panel shell, typed into and read by the session id (main holds its pty under it, ruling R6). The
// terminal is mounted for the tab's whole life once its replay was read (`body`), and again for each new pty main takes
// back for it (a resume, a reconnect: `body.gen`), so the screen is the Host's replay and the new pty gets this tab's size.
// While the session lives nothing else is drawn: the agent's own screen is the tab, as a Claude terminal's is. Once it
// ended, a head row names it and offers Resume, which starts it again on its own conversation; a refusal is said there,
// in the app's words.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { TerminalBody } from './TerminalBody'
import { localAcpCall } from '../lib/acpSessions'
import { callErrorText } from '../lib/remoteSessions'
import { resumeAgentTerminal, type AgentTerminalRow, type AgentTerminalTab } from '../lib/agentTerminals'

/** The head row of an ended session (or of one whose resume was refused): its agent, that it ended, why a resume did not
 *  happen, and Resume. */
export function AgentTerminalHead({
  tab,
  resuming,
  error,
  onResume
}: {
  tab: AgentTerminalTab
  resuming: boolean
  error: string | null
  onResume: () => void
}): ReactNode {
  const { t } = useI18n()
  return (
    <div className="remote-chat-head agent-terminal-head">
      <span className="remote-session-name">{tab.name}</span>
      {!tab.alive && <span className="remote-chat-status">{t('agentTerminal.ended')}</span>}
      {error !== null && (
        <span className="remote-chat-note agent-terminal-error" role="alert">
          {error}
        </span>
      )}
      <span className="remote-chat-spacer" />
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
  onRow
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
}): ReactNode {
  const { tm } = useI18n()
  const [resuming, setResuming] = useState(false)
  const [error, setError] = useState<string | null>(null)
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
    try {
      // Through the folder the tab was opened through, which main allows
      const r = await resumeAgentTerminal(localAcpCall(tab.route), tab)
      if (!mounted.current) return
      if ('row' in r) onRow?.(r.row)
      else setError(tm(r.refusal))
    } catch (err) {
      // A call that failed before any Host answered: its own words
      if (mounted.current) setError(callErrorText(err))
    } finally {
      if (mounted.current) setResuming(false)
    }
  }

  return (
    <>
      {(!tab.alive || error !== null) && <AgentTerminalHead tab={tab} resuming={resuming} error={error} onResume={() => void resume()} />}
      {body && (
        <TerminalBody
          key={`${tab.termId}:${body.gen}`}
          id={tab.termId}
          initialBuffer={body.buffer}
          clearNonce={0}
          active={active}
          cwd={tab.cwd}
          onOpenUrl={onOpenUrl}
          onOpenFile={onOpenFile}
          onOpenFolder={onOpenFolder}
        />
      )}
    </>
  )
}

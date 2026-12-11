import { useEffect, useRef, useState } from 'react'
import type { HistoryEntry } from '../../../core/types'
import { presetOf } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { localAcpCall } from '../lib/acpSessions'
import { agentChoices, assistantLabel, continueConversation, continueDialogState } from '../lib/agentHistory'
import type { AgentTerminalTab } from '../lib/agentTerminals'
import { callErrorText } from '../lib/remoteSessions'
import { Select } from './Select'

/** "이어서 열기" for an Antigravity or OpenCode conversation (release step 6): which registration of that agent opens it and
 *  whether it asks before running, then a new terminal tab on the conversation in its own folder. Never a folder picker: a
 *  folder that is gone is said, and nothing starts. */
export function AgentResumeDialog({
  entry,
  onOpen,
  onCancel
}: {
  entry: HistoryEntry
  /** The new session's tab, opened as New Session opens an agent terminal's. */
  onOpen: (tab: AgentTerminalTab) => void
  onCancel: () => void
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const [choices, setChoices] = useState<{ id: string; name: string; preset?: string }[] | null>(null)
  const [agentId, setAgentId] = useState('')
  // R6-6: the dialog asks before running unless it is told not to, whatever the app-wide mode says
  const [skipAsk, setSkipAsk] = useState(false)
  const [folderOk, setFolderOk] = useState<boolean | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The registrations could not be read: said as that, never as "none registered"
  const [loadError, setLoadError] = useState<string | null>(null)
  const mounted = useRef(true)
  // State is stale for a second click in the same tick, so the guard is a ref as well
  const startingRef = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    void window.api.system.pathExists(entry.projectPath).then(
      (ok) => !cancelled && setFolderOk(ok),
      () => !cancelled && setFolderOk(false)
    )
    // The settings read itself, not loadAgentPickData, which answers a failed read as an empty list
    void window.api.settings
      .getReviewerSettings()
      .then((s) => {
        if (cancelled) return
        const regs = s.reviewers.filter((r) => r.hidden !== true).map((r) => ({ id: r.id, name: r.name, preset: presetOf(r) ?? undefined }))
        const own = agentChoices(entry, regs)
        setLoadError(null)
        setChoices(own)
        setAgentId((cur) => cur || own[0]?.id || '')
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setLoadError(callErrorText(err))
        setChoices([])
      })
    return () => {
      cancelled = true
    }
  }, [entry])

  const agent = assistantLabel(entry, undefined)
  const chosen = choices?.find((c) => c.id === agentId)
  const { notice, canOpen } = continueDialogState(
    { folderExists: folderOk, choices, chosenId: agentId, starting, refusal: error, loadError },
    (key) => t(key, { folder: entry.projectPath, agent, error: loadError ?? '' })
  )

  const open = async (): Promise<void> => {
    if (!chosen || startingRef.current) return
    startingRef.current = true
    setStarting(true)
    setError(null)
    try {
      // The folder may have gone while the dialog was open
      if (!(await window.api.system.pathExists(entry.projectPath))) {
        if (mounted.current) setFolderOk(false)
        return
      }
      const r = await continueConversation(localAcpCall(entry.projectPath), entry, { agentId: chosen.id, agentName: chosen.name, bypassPermissions: skipAsk })
      if (!mounted.current) return
      if ('tab' in r) return onOpen(r.tab)
      setError(tm(r.refusal) ?? '')
    } catch (err) {
      if (mounted.current) setError(callErrorText(err))
    } finally {
      startingRef.current = false
      if (mounted.current) setStarting(false)
    }
  }

  return (
    <div className="modal-backdrop" {...backdropProps(() => {
        // A start in flight opens its tab when it lands, so the dialog stays until then
        if (!startingRef.current) onCancel()
      })}>
      <div className="modal resume" onClick={(e) => e.stopPropagation()}>
        <h2>{t('history.agent.continue')}</h2>
        <div className="field">
          <label>{t('history.agent.agent')}</label>
          <Select items={(choices ?? []).map((c) => ({ value: c.id, label: c.name }))} value={agentId} onChange={setAgentId} noCheck />
        </div>
        <div className="field">
          <label>{t('history.agent.permission')}</label>
          <Select
            items={[
              { value: 'ask', label: t('history.agent.permAsk') },
              { value: 'skip', label: t('history.agent.permSkip') }
            ]}
            value={skipAsk ? 'skip' : 'ask'}
            onChange={(v) => setSkipAsk(v === 'skip')}
            noCheck
          />
        </div>
        <p className="modal-hint">{t('history.agent.where', { folder: entry.projectPath, agent: chosen?.name ?? agent })}</p>
        {notice !== null && <p className="warn">{notice}</p>}
        <div className="row right">
          <button disabled={starting} onClick={onCancel}>{t('common.cancel')}</button>
          <button className="primary" disabled={!canOpen} onClick={() => void open()}>
            {t('history.agent.open')}
          </button>
        </div>
      </div>
    </div>
  )
}

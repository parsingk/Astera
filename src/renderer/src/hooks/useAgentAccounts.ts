import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import { useI18n } from '../i18n/I18nProvider'
import { agentLoadOutcome, foundAgentRows, withAgentHidden, writeAgentSettings } from '../lib/agentAccounts'
import { sameOrNext } from '../lib/remoteSessions'
import { loadAgentPickData } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { pollWhileVisible } from '../lib/visiblePoll'

/** How often Antigravity's usage is read again: the Host writes it at most once a minute, while a terminal of it runs. */
const USAGE_POLL_MS = 30_000

/** What an account list draws its Antigravity and OpenCode rows from, and how many rows those are. */
export interface AgentAccounts {
  settings: ReviewerSettings | null
  det: AgentDetection | null
  usage: AgentUsageStore
  count: number
}

/** The registrations, the detection and the usage behind the Antigravity and OpenCode rows of the sidebar's account list
 *  (read in App, whose status bar counts them) and of Settings > 계정. `held` reads nothing while true and reads again once
 *  it is not: the sidebar stays on screen under Settings, where an agent is found, added or taken out. */
export function useAgentAccounts(held = false): AgentAccounts & {
  /** The settings the rows show, as they are when a removal is confirmed */
  settingsRef: React.RefObject<ReviewerSettings | null>
  hide(id: string): void
} {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ReviewerSettings | null>(null)
  const [det, setDet] = useState<AgentDetection | null>(null)
  const [usage, setUsage] = useState<AgentUsageStore>({})
  const alive = useRef(true)
  // The settings the rows show, for a load that failed to keep them
  const settingsRef = useRef<ReviewerSettings | null>(null)
  const putSettings = useCallback((s: ReviewerSettings | null): void => {
    settingsRef.current = s
    setSettings(s)
  }, [])

  // The settings a save writes back are read after the search under way, as loadAgentPickData reads them: read beside it,
  // they could be the list from before the start-up search, and a save would drop the registration it made. A failed
  // read keeps the rows as they were.
  const load = useCallback(async (): Promise<void> => {
    let data: Awaited<ReturnType<typeof loadAgentPickData>>
    try {
      data = await loadAgentPickData(window.api)
    } catch {
      return
    }
    if (!alive.current) return
    setDet(data.detection)
    setUsage(data.usage)
    putSettings(agentLoadOutcome(data, settingsRef.current).settings)
  }, [putSettings])

  useEffect(() => {
    if (held) return
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load, held])

  useEffect(
    () =>
      pollWhileVisible(() => {
        window.api.agentAccounts.usage().then(
          (u) => {
            if (alive.current) setUsage((held) => sameOrNext(held, u))
          },
          () => {}
        )
      }, USAGE_POLL_MS),
    []
  )

  /** Optimistic: the row goes at once, and comes back with a toast when the write fails. The registration is kept,
   *  hidden, so the next search does not add it again. The list as it is when the window is confirmed. */
  const hide = (id: string): void => {
    const settings = settingsRef.current
    if (!settings) return
    void writeAgentSettings(withAgentHidden(settings, id, true), settings, (v) => window.api.settings.setReviewerSettings(v), (s) => alive.current && putSettings(s)).then((ok) => {
      if (!ok && alive.current) toast.error(t('settings.reviewer.saveFailed'))
    })
  }

  return { settings, det, usage, count: foundAgentRows(settings?.reviewers ?? [], det).length, settingsRef, hide }
}

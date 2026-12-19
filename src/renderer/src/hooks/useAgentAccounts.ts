import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AgentSignIn } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { agentLoadOutcome, foundAgentRows, hasSignInToRead, signInWatch, withAgentHidden, writeAgentSettings } from '../lib/agentAccounts'
import type { AgentTerminalTab } from '../lib/agentTerminals'
import { sameOrNext } from '../lib/remoteSessions'
import { useDeclaredAgentList } from '../lib/pluginRows'
import { loadAgentPickData } from '../lib/sessionPick'
import { toast } from '../lib/toast'
import { pollWhileVisible } from '../lib/visiblePoll'
import { createRereadThrottle } from './useClusterView'

/** How often Antigravity's usage is read again: the Host writes it at most once a minute, while a terminal of it runs. */
const USAGE_POLL_MS = 30_000
/** At most this often the sign-ins are asked again as the window gets the focus: each time runs agy once per account. */
const SIGN_IN_REREAD_MS = 10_000

/** What an account list draws its agents' rows from, and how many rows those are. */
export interface AgentAccounts {
  settings: ReviewerSettings | null
  det: AgentDetection | null
  usage: AgentUsageStore
  count: number
  /** Who is signed in to each account; one not in it could not be asked. */
  signIn: Record<string, AgentSignIn>
  /** Reads the list and the sign-ins again, after an account was added or removed. */
  reload(): Promise<void>
}

/** The registrations, the detection and the usage behind the agents' rows of the sidebar's account list
 *  (read in App, whose status bar counts them) and of Settings > 계정. `held` reads nothing while true and reads again once
 *  it is not: the sidebar stays on screen under Settings, where an agent is found, added or taken out. `tabs`: the open
 *  agent terminals, in one of which a person signs in. */
export function useAgentAccounts(held = false, tabs: readonly AgentTerminalTab[] = []): AgentAccounts & {
  hide(id: string): void
} {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ReviewerSettings | null>(null)
  const [det, setDet] = useState<AgentDetection | null>(null)
  const [usage, setUsage] = useState<AgentUsageStore>({})
  const [signIn, setSignIn] = useState<Record<string, AgentSignIn>>({})
  const alive = useRef(true)
  const rereadRef = useRef<ReturnType<typeof createRereadThrottle> | null>(null)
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

  // Only with an account in the list (hasSignInToRead). Main gives one still named as the start-up search once named it
  // who is signed in (agentAccount.ts namedBySignIn), and the list is then read again.
  const readSignIn = useCallback(async (): Promise<void> => {
    if (!hasSignInToRead(settingsRef.current?.reviewers ?? [])) return
    const r = await window.api.agentAccounts.signIn().catch(() => null)
    if (r === null || !alive.current) return
    setSignIn((held) => sameOrNext(held, r.states))
    if (r.renamed) await load()
  }, [load])

  useEffect(() => {
    if (held) return
    alive.current = true
    void load().then(readSignIn)
    // As useAccountStatus: a sign-in ends in the browser, and coming back to the window reads it
    const reread = createRereadThrottle({
      ms: SIGN_IN_REREAD_MS,
      now: Date.now,
      later: (fn, ms) => {
        const timer = setTimeout(fn, ms)
        return () => clearTimeout(timer)
      },
      reread: () => void readSignIn()
    })
    rereadRef.current = reread
    const onFocus = (): void => reread.changed()
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      reread.stop()
      rereadRef.current = null
      window.removeEventListener('focus', onFocus)
    }
  }, [load, readSignIn, held])

  const watch = signInWatch(tabs, signIn)
  useEffect(() => {
    if (watch !== '') rereadRef.current?.changed()
  }, [watch])

  // A declared agent's account is signed in by the files its plugin names, which main knows once it has read the plugins:
  // as the window opens that is after this list is read, and main reads them before it answers the window's read
  const declared = useDeclaredAgentList()
  useEffect(() => {
    if (declared.read) rereadRef.current?.changed()
  }, [declared])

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

  /** For OpenCode, whose registration is kept, hidden, so the next search does not add it again. Optimistic: the row goes at
   *  once, and comes back with a toast when the write fails. The list as it is when the window is confirmed. */
  const hide = (id: string): void => {
    const settings = settingsRef.current
    if (!settings) return
    void writeAgentSettings(withAgentHidden(settings, id, true), settings, (v) => window.api.settings.setReviewerSettings(v), (s) => alive.current && putSettings(s)).then((ok) => {
      if (!ok && alive.current) toast.error(t('settings.reviewer.saveFailed'))
    })
  }

  const reload = async (): Promise<void> => {
    await load()
    void readSignIn()
  }

  return { settings, det, usage, count: foundAgentRows(settings?.reviewers ?? [], det).length, signIn, reload, hide }
}

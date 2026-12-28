import { useEffect, useRef, useState } from 'react'
import type { ExternalReviewer, ReviewerSettings } from '../../../core/settings/externalReviewers'
import { canonicalOf, type AgentSecretWrite, type AgentStates } from '../../../core/agents/trustView'
import { useI18n } from '../i18n/I18nProvider'
import { addedReviewerOf, probeText, withChoiceKept, withReviewerAdded, withReviewerEdited, withSearchJoined, withoutKey } from '../lib/reviewerSettingsView'
import { toast } from '../lib/toast'
import { confirmModal } from '../lib/confirm'
import { trustPromptOf } from '../lib/agentTrustText'

export type RegisterResult = 'saved' | 'cancelled' | 'limit' | 'invalid'

/** The registered agents of main and what a person does to them: save, confirm (확인), 자세히 save, Test and register.
 *  Settings › 에이전트 › 검토자 and the agents tab both use it, so the two screens ask and save the same way. Loads the
 *  settings and the confirmations itself. No registered agent's program runs until a person allowed its command and
 *  variables (custom agents design 4.1): a confirm is asked first (trustPromptOf), and a cancel saves and runs nothing. */
export function useAgentRegistrations(): {
  settings: ReviewerSettings | null
  states: AgentStates | null
  unconfirmed(r: ExternalReviewer): boolean
  save(wanted: ReviewerSettings, agents?: { confirm: string[]; secrets: AgentSecretWrite[] }, ended?: boolean): Promise<boolean>
  allows(r: ExternalReviewer): Promise<boolean>
  confirmRow(r: ExternalReviewer): Promise<void>
  saveDetails(next: ExternalReviewer, secrets: AgentSecretWrite[], needsConfirm: boolean): Promise<boolean>
  test(id: string, name: string): Promise<void>
  testing: Record<string, true>
  results: Record<string, { ok: boolean; text: string }>
  dropResult(id: string): void
  register(r: Omit<ExternalReviewer, 'id'>, onAllowed?: () => void): Promise<RegisterResult>
  reload(): void
  /** Whether the start-up agent search had ended when this was read: a list made now is whole (see `save`'s `ended`). */
  searchEnded(): boolean
} {
  const { t } = useI18n()
  const [settings, setSettings] = useState<ReviewerSettings | null>(null)
  const [testing, setTesting] = useState<Record<string, true>>({})
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({})
  // Which registrations a person confirmed and which secret names are stored (never a value); null until read
  const [states, setStates] = useState<AgentStates | null>(null)
  // An answer that arrives after the screen is gone sets nothing
  const alive = useRef(true)
  // The start-up agent search under way (S5c): the list read at once (`before`) and the one read once it ended (`after`,
  // null when that read failed), and whether that list has joined the screen's
  const search = useRef<Promise<{ before: ReviewerSettings | null; after: ReviewerSettings | null }> | null>(null)
  const joined = useRef(false)
  useEffect(() => {
    alive.current = true
    // At once, as before the agents came: the list as it is now
    const first = window.api.settings.getReviewerSettings().then(
      (s): ReviewerSettings | null => s,
      () => null
    )
    void first.then((s) => {
      // Unreadable settings: show the group as it would be with none registered, so it can still be used
      if (alive.current) setSettings((cur) => cur ?? s ?? { reviewers: [], reviewBy: null })
    })
    // Again once the start-up agent search under way ended (its failure does not matter here): the registration it made
    // joins the list. A save here writes the whole list back, so a list read before the search must not drop it.
    search.current = window.api.agentAccounts
      .state()
      .catch(() => undefined)
      .then(async () => ({ before: await first, after: await window.api.settings.getReviewerSettings().catch((): ReviewerSettings | null => null) }))
    void search.current.then(({ before, after }) => {
      joined.current = true
      if (alive.current && after !== null) setSettings((cur) => withSearchJoined(cur ?? after, before, after))
      // What the search registered it confirmed itself: read again, so its rows are not shown as needing a confirm
      loadStates()
    })
    loadStates()
    return () => {
      alive.current = false
    }
  }, [])

  /** Which registrations are confirmed and which secret names are stored, read on mount and after every save. No answer
   *  reads as the confirmations unreadable: no row is said to be confirmed, and the problem line says so. */
  const loadStates = (): void => {
    window.api.settings.agentStates().then(
      (s) => {
        if (alive.current) setStates(s)
      },
      () => {
        if (alive.current) setStates({ trusted: [], stored: {}, problem: 'failed' })
      }
    )
  }

  /** The settings and the states read again, for a screen that learns main's registrations changed. */
  const reload = (): void => {
    window.api.settings.getReviewerSettings().then(
      (s) => {
        if (alive.current) setSettings(s)
      },
      () => {}
    )
    loadStates()
  }

  /** Whether `r` needs a person's confirm before it runs. Never while the states are unread or unreadable: nobody knows
   *  then (ruling R7), and every start is refused anyway. */
  const unconfirmed = (r: ExternalReviewer): boolean => states !== null && states.problem === undefined && !states.trusted.includes(r.id)

  /** Optimistic: shown at once, put back with a toast when the save fails. One made before the agent search ended waits
   *  for it, so the list it writes back keeps what the search registered. `agents`: the confirms the person gave and the
   *  secret values typed, saved with it (saveAgentRegistrations); without, the settings alone, as before. `ended`: whether
   *  the search had ended when `wanted` was made, which a confirm awaited in between can have changed. Answers whether it
   *  saved; the states are read again either way. */
  const save = (wanted: ReviewerSettings, agents?: { confirm: string[]; secrets: AgentSecretWrite[] }, ended = joined.current): Promise<boolean> => {
    const prev = settings
    // A reviewer chosen again drops the model profile picked for the one before (model profiles design 3.7)
    const next = withChoiceKept(prev, wanted)
    setSettings(next)
    const ready =
      ended || search.current === null
        ? Promise.resolve(next)
        : search.current.then(({ before, after }) => (after === null ? next : withSearchJoined(next, before, after)))
    return ready
      .then(async (v) =>
        agents === undefined ? { settings: await window.api.settings.setReviewerSettings(v), states: null } : window.api.settings.saveAgentRegistrations(v, agents)
      )
      .then((saved) => {
        if (!alive.current) return true
        setSettings(saved.settings)
        if (saved.states !== null) setStates(saved.states)
        else loadStates()
        return true
      })
      .catch((e) => {
        if (!alive.current) return false
        setSettings(prev)
        // The Host running is too old for an agent this adds (agentRegistrations.ts); the message names the agent
        const agent = /AGENT_HOST_OLD: (.*)/.exec(e instanceof Error ? e.message : String(e))?.[1]
        toast.error(agent === undefined ? t('settings.reviewer.saveFailed') : t('account.agent.hostOld', { agent }))
        loadStates()
        return false
      })
  }

  /** The person's confirm of `r` (trustPromptOf): true once they allowed it to run. */
  const allows = (r: ExternalReviewer): Promise<boolean> => confirmModal(trustPromptOf(r, t))

  /** Main's signature of the saved `r`, given only for the content the confirm showed (ruling R11): true once signed. When
   *  main's registration is another (the agent search moved it since the screen read it), nothing is signed: the screen
   *  reads the registrations again, as it first read them, and says so. */
  const confirmShown = (r: ExternalReviewer): Promise<boolean> =>
    window.api.settings.confirmAgent(r.id, canonicalOf(r)).then((a) => {
      if (!alive.current) return a.ok
      setStates(a.states)
      if (!a.ok) {
        window.api.settings.getReviewerSettings().then(
          (s) => {
            if (alive.current) setSettings(s)
          },
          () => {}
        )
        toast.info(t('agents.trust.changed'))
      }
      return a.ok
    })

  /** [확인] of an unconfirmed row: confirmed on 실행 허용, left as it is on cancel. Settles once main answered, so a screen
   *  can read its list again after it (the agents tab). */
  const confirmRow = async (r: ExternalReviewer): Promise<void> => {
    if (!(await allows(r))) return
    await confirmShown(r).catch(() => {
      if (!alive.current) return
      toast.error(t('settings.reviewer.saveFailed'))
      loadStates()
    })
  }

  // A 자세히 save: asked first when what a confirm covers changed, then saved with its secret values, which go nowhere else
  const saveDetails = async (next: ExternalReviewer, secrets: AgentSecretWrite[], needsConfirm: boolean): Promise<boolean> => {
    if (!settings) return false
    const ended = joined.current
    if (needsConfirm && !(await allows(next))) return false
    const edited = withReviewerEdited(settings, next)
    if ('error' in edited) return false
    // The Test result shown described the variables before this save
    if (needsConfirm) setResults((r) => withoutKey(r, next.id))
    return save(edited, { confirm: needsConfirm ? [next.id] : [], secrets }, ended)
  }

  // Main tests the saved registration `id` names, through the launch gate; a refusal names the agent by `name`. An
  // unconfirmed one is asked about first, and nothing runs on a cancel. Settles once the Test ended, so a screen can read
  // its list again after it (the agents tab: the Host has recorded the result by then).
  const test = async (id: string, name: string): Promise<void> => {
    const reg = settings?.reviewers.find((x) => x.id === id)
    const asks = reg !== undefined && unconfirmed(reg)
    if (asks && !(await allows(reg))) return
    setTesting((s) => ({ ...s, [id]: true }))
    setResults((r) => {
      const { [id]: _gone, ...rest } = r
      return rest
    })
    // Nothing runs unless main signed what the person saw
    const confirmed = asks ? confirmShown(reg) : Promise.resolve(true)
    await confirmed
      .then((signed) => (signed ? window.api.settings.testExternalReviewer({ id }) : null))
      .then((p) => {
        if (p !== null && alive.current) setResults((r) => ({ ...r, [id]: { ok: p.ok, text: probeText(p, t, name) } }))
      })
      .catch((err) => {
        if (alive.current)
          setResults((r) => ({
            ...r,
            [id]: { ok: false, text: t('settings.reviewer.test.failed', { message: err instanceof Error ? err.message : String(err) }) }
          }))
      })
      .finally(() => {
        if (!alive.current) return
        setTesting((s) => {
          const { [id]: _done, ...rest } = s
          return rest
        })
      })
  }

  /** A Test result that no longer describes the registration (a saved edit). */
  const dropResult = (id: string): void => setResults((r) => withoutKey(r, id))

  /** Registers `r`: asks the confirm of what it registers first, then saves it with that confirm and no secret value. A
   *  cancel saves nothing. `onAllowed` runs once the person allowed it, before the save (a form clears what was typed). */
  const register = async (r: Omit<ExternalReviewer, 'id'>, onAllowed?: () => void): Promise<RegisterResult> => {
    if (!settings) return 'invalid'
    const next = withReviewerAdded(settings, r)
    if ('error' in next) return next.error === 'limit' ? 'limit' : 'invalid'
    const ended = joined.current
    const added = addedReviewerOf(settings, next)
    if (added === undefined) return 'invalid'
    if (!(await allows(added))) return 'cancelled'
    onAllowed?.()
    // A failed save is put back and said by `save`; nothing was saved
    return (await save(next, { confirm: [added.id], secrets: [] }, ended)) ? 'saved' : 'cancelled'
  }

  return { settings, states, unconfirmed, save, allows, confirmRow, saveDetails, test, testing, results, dropResult, register, reload, searchEnded: () => joined.current }
}

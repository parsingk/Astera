import { useEffect, useRef, useState } from 'react'
import {
  chosenReviewer,
  MAX_EXTERNAL_REVIEWERS,
  OPENCODE_MIN_VERSION,
  presetOf,
  REVIEWER_PRESETS,
  type ExternalReviewer,
  type ReviewerSettings as Settings
} from '../../../core/settings/externalReviewers'
import { canonicalOf, type AgentSecretWrite, type AgentStates } from '../../../core/agents/trustView'
import { capabilityGaps, EXTERNAL_AGENT_CAPABILITIES } from '../../../core/providers/capabilities'
import type { MessageKey } from '../../../core/i18n'
import { useI18n } from '../i18n/I18nProvider'
import {
  addedReviewerOf,
  fieldsOfLine,
  lineOfReviewer,
  probeText,
  showsOpencodeHint,
  withChoiceKept,
  withRequireDifferentModel,
  withReviewByModel,
  withReviewerAdded,
  withReviewerEdited,
  withReviewerRemoved,
  withSearchJoined,
  withoutKey
} from '../lib/reviewerSettingsView'
import { toast } from '../lib/toast'
import { confirmModal } from '../lib/confirm'
import { trustPromptOf } from '../lib/agentTrustText'
import { Select } from './Select'
import { ModelProfileField } from './ModelProfileField'
import { AgentDetailsDialog } from './AgentDetailsDialog'

const CUSTOM = 'custom'
type FieldError = 'limit' | 'name' | 'command'

/** The preset of the reviewer chosen in the 검토자 select, undefined for automatic or a custom agent. */
const presetOfChoice = (s: Settings): string | undefined => {
  const chosen = chosenReviewer(s)
  return chosen === null ? undefined : (presetOf(chosen) ?? undefined)
}

/** The Reviewer group of Settings > Agent: who reviews a Task that asks for a review (automatic, or one registered
 *  external reviewer), and the registered reviewers with add, edit, details, remove and Test. Loads and saves the settings
 *  itself; every decision (limits, trimming, the command line) is in lib/reviewerSettingsView.ts. No registered agent's
 *  program runs until a person allowed its command and variables here (custom agents design 4.1): an add, a command line
 *  edited, a 자세히 save that changes what a confirm covers and a Test of an unconfirmed row ask first (trustPromptOf). */
export function ReviewerSettings(): React.JSX.Element {
  const { t } = useI18n()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editLine, setEditLine] = useState('')
  const [preset, setPreset] = useState(CUSTOM)
  const [addName, setAddName] = useState('')
  const [addLine, setAddLine] = useState('')
  const [error, setError] = useState<FieldError | null>(null)
  const [testing, setTesting] = useState<Record<string, true>>({})
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string }>>({})
  // Which registrations a person confirmed and which secret names are stored (never a value); null until read
  const [states, setStates] = useState<AgentStates | null>(null)
  // The registration whose 자세히 dialog is open
  const [details, setDetails] = useState<string | null>(null)
  // An answer that arrives after the screen is gone sets nothing
  const alive = useRef(true)
  // The start-up agent search under way (S5c): the list read at once (`before`) and the one read once it ended (`after`,
  // null when that read failed), and whether that list has joined the screen's
  const search = useRef<Promise<{ before: Settings | null; after: Settings | null }> | null>(null)
  const joined = useRef(false)
  useEffect(() => {
    alive.current = true
    // At once, as before the agents came: the list as it is now
    const first = window.api.settings.getReviewerSettings().then(
      (s): Settings | null => s,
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
      .then(async () => ({ before: await first, after: await window.api.settings.getReviewerSettings().catch((): Settings | null => null) }))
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

  /** Whether `r` needs a person's confirm before it runs. Never while the states are unread or unreadable: nobody knows
   *  then (ruling R7), and every start is refused anyway. */
  const unconfirmed = (r: ExternalReviewer): boolean => states !== null && states.problem === undefined && !states.trusted.includes(r.id)

  /** Optimistic: shown at once, put back with a toast when the save fails. One made before the agent search ended waits
   *  for it, so the list it writes back keeps what the search registered. `agents`: the confirms the person gave and the
   *  secret values typed, saved with it (saveAgentRegistrations); without, the settings alone, as before. `ended`: whether
   *  the search had ended when `wanted` was made, which a confirm awaited in between can have changed. Answers whether it
   *  saved; the states are read again either way. */
  const save = (wanted: Settings, agents?: { confirm: string[]; secrets: AgentSecretWrite[] }, ended = joined.current): Promise<boolean> => {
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
      .catch(() => {
        if (!alive.current) return false
        setSettings(prev)
        toast.error(t('settings.reviewer.saveFailed'))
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

  /** [확인] of an unconfirmed row: confirmed on 실행 허용, left as it is on cancel. */
  const confirmRow = async (r: ExternalReviewer): Promise<void> => {
    if (!(await allows(r))) return
    confirmShown(r).catch(() => {
      if (!alive.current) return
      toast.error(t('settings.reviewer.saveFailed'))
      loadStates()
    })
  }

  const errorText = (e: FieldError): string =>
    e === 'limit'
      ? t('settings.reviewer.limit', { max: MAX_EXTERNAL_REVIEWERS })
      : t(e === 'name' ? 'settings.reviewer.invalidName' : 'settings.reviewer.invalidCommand')

  const pickPreset = (key: string): void => {
    setPreset(key)
    const p = REVIEWER_PRESETS.find((x) => x.key === key)
    if (p) {
      setAddName(p.name)
      setAddLine(lineOfReviewer(p))
    }
    setError(null)
  }

  // An add asks for the confirm of what it registers first; a cancel saves nothing and keeps what was typed
  const add = async (): Promise<void> => {
    if (!settings) return
    // Added from a preset: the record keeps its key, so its version gate applies (acp/version.ts)
    const key = REVIEWER_PRESETS.find((p) => p.key === preset)?.key
    const next = withReviewerAdded(settings, { ...fieldsOfLine(addName, addLine), ...(key ? { preset: key } : {}) })
    if ('error' in next) return setError(next.error)
    setError(null)
    const ended = joined.current
    const added = addedReviewerOf(settings, next)
    if (added === undefined || !(await allows(added))) return
    setAddName('')
    setAddLine('')
    setPreset(CUSTOM)
    void save(next, { confirm: [added.id], secrets: [] }, ended)
  }

  // An edit that changes the command line asks for the confirm first, and a cancel keeps the row in edit; a name edit
  // saves as before
  const saveEdit = async (id: string): Promise<void> => {
    if (!settings) return
    const next = withReviewerEdited(settings, { id, ...fieldsOfLine(editName, editLine) })
    if ('error' in next) return setError(next.error)
    setError(null)
    const ended = joined.current
    const was = settings.reviewers.find((r) => r.id === id)
    const now = next.reviewers.find((r) => r.id === id)
    const asks = was !== undefined && now !== undefined && canonicalOf(was) !== canonicalOf(now)
    if (asks && !(await allows(now))) return
    setEditing(null)
    // The Test result shown described the command before this edit
    setResults((r) => withoutKey(r, id))
    void save(next, asks ? { confirm: [id], secrets: [] } : undefined, ended)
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
  // unconfirmed one is asked about first, and nothing runs on a cancel.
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
    confirmed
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

  const detailsOf = details === null ? undefined : settings?.reviewers.find((r) => r.id === details)

  const items = [
    { value: '', label: t('settings.reviewer.auto') },
    ...(settings?.reviewers ?? []).map((r) => ({ value: r.id, label: r.name }))
  ]

  return (
    <div className="settings-group">
      <div className="settings-row">
        <span>{t('settings.reviewer.title')}</span>
        <Select
          className="settings-gen-select"
          ariaLabel={t('settings.reviewer.title')}
          items={items}
          value={settings?.reviewBy ?? ''}
          disabled={settings === null}
          onChange={(v) => settings && save({ ...settings, reviewBy: v === '' ? null : v })}
        />
      </div>
      {/* The model profile an OpenCode reviewer reviews on (model profiles design 3.7): the field draws itself only for an
          OpenCode choice with a profile to pick or one stored, so every other choice shows this group as before */}
      {settings !== null && (
        <ModelProfileField
          preset={presetOfChoice(settings)}
          value={settings.reviewByModelProfile ?? ''}
          onChange={(id) => save(withReviewByModel(settings, id))}
          // A stored profile archived or deleted since stays shown, so the person sees why the reviews fail (fix round 1)
          keepUnusable
        />
      )}
      {/* 다른 모델 요구 (model profiles design 3.11, controller ruling 19): every review must be by another model than the
          work, whoever reviews it, so it is shown for every choice; a reviewer on the same or an unknown model is refused */}
      <label className="check-small">
        <input
          type="checkbox"
          checked={settings?.reviewRequireDifferentModel === true}
          disabled={settings === null}
          onChange={(e) => settings && save(withRequireDifferentModel(settings, e.target.checked))}
        />
        <span>{t('modelProfiles.review.requireDifferent')}</span>
      </label>
      <span className="settings-hint">{t('settings.reviewer.hint')}</span>
      <span className="settings-hint">{t('settings.reviewer.externalHint')}</span>
      {/* Phase 5 A1: the same agents can work a Task, and what such a worker does not have is said from the contract,
          never guessed (core/providers/capabilities.ts) */}
      <span className="settings-hint">
        {t('settings.reviewer.workerHint', {
          missing: capabilityGaps(EXTERNAL_AGENT_CAPABILITIES)
            .map((g) => t(`settings.reviewer.gap.${g}` as MessageKey))
            .join(', ')
        })}
      </span>
      {showsOpencodeHint(settings, preset) && (
        <span className="settings-hint">{t('settings.reviewer.opencodeHint', { min: OPENCODE_MIN_VERSION })}</span>
      )}
      <div className="settings-reviewer-list">
        {(settings?.reviewers ?? []).map((r) =>
          editing === r.id ? (
            <div key={r.id} className="settings-reviewer-row">
              <input
                className="settings-gen-input"
                aria-label={t('settings.reviewer.name')}
                placeholder={t('settings.reviewer.name')}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
              <input
                className="settings-gen-input settings-reviewer-line"
                aria-label={t('settings.reviewer.command')}
                placeholder={t('settings.reviewer.command')}
                value={editLine}
                onChange={(e) => setEditLine(e.target.value)}
              />
              <span className="settings-reviewer-actions">
                <button onClick={() => saveEdit(r.id)}>{t('settings.reviewer.save')}</button>
                <button
                  onClick={() => {
                    setEditing(null)
                    setError(null)
                  }}
                >
                  {t('settings.reviewer.cancel')}
                </button>
              </span>
            </div>
          ) : (
            <div key={r.id} className="settings-reviewer-row">
              <span className="settings-reviewer-name" title={r.name}>
                {r.name}
              </span>
              {unconfirmed(r) && <span className="settings-hint is-warning">{t('agents.trust.needed')}</span>}
              <code className="settings-reviewer-line" title={lineOfReviewer(r)}>
                {lineOfReviewer(r)}
              </code>
              <span className="settings-reviewer-actions">
                {unconfirmed(r) && <button onClick={() => void confirmRow(r)}>{t('agents.trust.confirm')}</button>}
                <button
                  onClick={() => {
                    setEditing(r.id)
                    setEditName(r.name)
                    setEditLine(lineOfReviewer(r))
                    setError(null)
                  }}
                >
                  {t('settings.reviewer.edit')}
                </button>
                <button onClick={() => setDetails(r.id)}>{t('agents.details.open')}</button>
                <button disabled={testing[r.id] === true} onClick={() => test(r.id, r.name)}>
                  {t('settings.reviewer.test')}
                </button>
                <button
                  className="ghost danger"
                  onClick={() => {
                    if (settings) save(withReviewerRemoved(settings, r.id))
                  }}
                >
                  {t('settings.reviewer.remove')}
                </button>
              </span>
              {testing[r.id] === true && (
                <span className="settings-hint settings-reviewer-result">
                  <span className="loading-spinner" /> {t('settings.reviewer.testing')}
                </span>
              )}
              {testing[r.id] !== true && results[r.id] && (
                <span className={`settings-hint settings-reviewer-result${results[r.id].ok ? '' : ' is-warning'}`}>{results[r.id].text}</span>
              )}
            </div>
          )
        )}
      </div>
      {/* The confirmations cannot be read: every start of a registered agent is refused, and this line says why */}
      {states?.problem !== undefined && <span className="settings-hint is-warning">{t('agents.trust.problem')}</span>}
      <div className="settings-reviewer-row">
        <Select
          className="settings-gen-select"
          ariaLabel={t('settings.reviewer.add')}
          items={[
            ...REVIEWER_PRESETS.map((p) => ({ value: p.key, label: p.name })),
            { value: CUSTOM, label: t('settings.reviewer.preset.custom') }
          ]}
          value={preset}
          onChange={pickPreset}
        />
        <input
          className="settings-gen-input"
          aria-label={t('settings.reviewer.name')}
          placeholder={t('settings.reviewer.name')}
          value={addName}
          onChange={(e) => setAddName(e.target.value)}
        />
        <input
          className="settings-gen-input settings-reviewer-line"
          aria-label={t('settings.reviewer.command')}
          placeholder={t('settings.reviewer.command')}
          value={addLine}
          onChange={(e) => setAddLine(e.target.value)}
        />
        <button disabled={settings === null} onClick={add}>
          {t('settings.reviewer.add')}
        </button>
      </div>
      {error && <span className="settings-hint is-warning">{errorText(error)}</span>}
      {detailsOf !== undefined && (
        <AgentDetailsDialog
          registration={detailsOf}
          stored={states?.stored[detailsOf.id] ?? []}
          onClose={() => setDetails(null)}
          onSave={saveDetails}
        />
      )}
    </div>
  )
}

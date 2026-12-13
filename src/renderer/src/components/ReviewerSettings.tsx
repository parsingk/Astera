import { useEffect, useRef, useState } from 'react'
import {
  chosenReviewer,
  MAX_EXTERNAL_REVIEWERS,
  OPENCODE_MIN_VERSION,
  presetOf,
  REVIEWER_PRESETS,
  type PresetKey,
  type ReviewerSettings as Settings
} from '../../../core/settings/externalReviewers'
import { capabilityGaps, EXTERNAL_AGENT_CAPABILITIES } from '../../../core/providers/capabilities'
import type { MessageKey } from '../../../core/i18n'
import { useI18n } from '../i18n/I18nProvider'
import {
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
import { Select } from './Select'
import { ModelProfileField } from './ModelProfileField'

const CUSTOM = 'custom'
type FieldError = 'limit' | 'name' | 'command'

/** The preset of the reviewer chosen in the 검토자 select, undefined for automatic or a custom agent. */
const presetOfChoice = (s: Settings): string | undefined => {
  const chosen = chosenReviewer(s)
  return chosen === null ? undefined : (presetOf(chosen) ?? undefined)
}

/** The Reviewer group of Settings > Agent: who reviews a Task that asks for a review (automatic, or one registered
 *  external reviewer), and the registered reviewers with add, edit, remove and Test. Loads and saves the settings
 *  itself; every decision (limits, trimming, the command line) is in lib/reviewerSettingsView.ts. */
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
    })
    return () => {
      alive.current = false
    }
  }, [])

  /** Optimistic: shown at once, put back with a toast when the save fails. One made before the agent search ended waits
   *  for it, so the list it writes back keeps what the search registered. */
  const save = (wanted: Settings): void => {
    const prev = settings
    // A reviewer chosen again drops the model profile picked for the one before (model profiles design 3.7)
    const next = withChoiceKept(prev, wanted)
    setSettings(next)
    const ready =
      joined.current || search.current === null
        ? Promise.resolve(next)
        : search.current.then(({ before, after }) => (after === null ? next : withSearchJoined(next, before, after)))
    ready
      .then((v) => window.api.settings.setReviewerSettings(v))
      .then((saved) => {
        if (alive.current) setSettings(saved)
      })
      .catch(() => {
        if (!alive.current) return
        setSettings(prev)
        toast.error(t('settings.reviewer.saveFailed'))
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

  const add = (): void => {
    if (!settings) return
    // Added from a preset: the record keeps its key, so its version gate applies (acp/version.ts)
    const key = REVIEWER_PRESETS.find((p) => p.key === preset)?.key
    const next = withReviewerAdded(settings, { ...fieldsOfLine(addName, addLine), ...(key ? { preset: key } : {}) })
    if ('error' in next) return setError(next.error)
    setError(null)
    setAddName('')
    setAddLine('')
    setPreset(CUSTOM)
    save(next)
  }

  const saveEdit = (id: string): void => {
    if (!settings) return
    const next = withReviewerEdited(settings, { id, ...fieldsOfLine(editName, editLine) })
    if ('error' in next) return setError(next.error)
    setError(null)
    setEditing(null)
    // The Test result shown described the command before this edit
    setResults((r) => withoutKey(r, id))
    save(next)
  }

  const test = (id: string, command: string, args: string[], presetKey?: PresetKey): void => {
    setTesting((s) => ({ ...s, [id]: true }))
    setResults((r) => {
      const { [id]: _gone, ...rest } = r
      return rest
    })
    window.api.settings
      .testExternalReviewer({ command, args, ...(presetKey ? { preset: presetKey } : {}) })
      .then((p) => {
        if (alive.current) setResults((r) => ({ ...r, [id]: { ok: p.ok, text: probeText(p, t) } }))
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
              <code className="settings-reviewer-line" title={lineOfReviewer(r)}>
                {lineOfReviewer(r)}
              </code>
              <span className="settings-reviewer-actions">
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
                <button disabled={testing[r.id] === true} onClick={() => test(r.id, r.command, r.args, r.preset)}>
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
    </div>
  )
}

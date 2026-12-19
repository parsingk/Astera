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
import { isAccountPreset } from '../../../core/agents/agentAccount'
import { canonicalOf } from '../../../core/agents/trustView'
import { capabilityGaps, EXTERNAL_AGENT_CAPABILITIES } from '../../../core/providers/capabilities'
import type { MessageKey } from '../../../core/i18n'
import { useI18n } from '../i18n/I18nProvider'
import {
  declaredLineOf,
  fieldsOfLine,
  lineOfReviewer,
  reviewerChoicesOf,
  showsOpencodeHint,
  withRequireDifferentModel,
  withReviewByModel,
  withReviewerAdded,
  withReviewerEdited,
  withReviewerRemoved
} from '../lib/reviewerSettingsView'
import { agentInUseText } from '../lib/agentAccounts'
import { toast } from '../lib/toast'
import { useAgentRegistrations } from '../hooks/useAgentRegistrations'
import { Select } from './Select'
import { ModelProfileField } from './ModelProfileField'
import { AgentDetailsDialog } from './AgentDetailsDialog'
import { AgentBadge } from './ProviderBadge'
import { agentBadgeKindOf } from '../lib/agentStatusBar'
import { catalogIdOf } from '../../../core/agents/catalog'

const CUSTOM = 'custom'
type FieldError = 'limit' | 'name' | 'command'

/** The preset of the reviewer chosen in the 검토자 select, undefined for automatic or a custom agent. */
const presetOfChoice = (s: Settings): string | undefined => {
  const chosen = chosenReviewer(s)
  return chosen === null ? undefined : (presetOf(chosen) ?? undefined)
}

/** The Reviewer group of Settings > Agent: who reviews a Task that asks for a review (automatic, or one registered
 *  external reviewer), and the registered reviewers with add, edit, details, remove and Test. The registrations and what is
 *  done to them (save, confirm, 자세히 save, Test, register) are useAgentRegistrations's; every decision (limits, trimming, the command line) is in lib/reviewerSettingsView.ts. No registered agent's
 *  program runs until a person allowed its command and variables here (custom agents design 4.1): an add, a command line
 *  edited, a 자세히 save that changes what a confirm covers and a Test of an unconfirmed row ask first (trustPromptOf).
 *  `focusAdd`: a nonce; when it changes, the add form is scrolled into view with its name field focused, as a custom add. */
export function ReviewerSettings({ focusAdd }: { focusAdd?: number } = {}): React.JSX.Element {
  const { t } = useI18n()
  const { settings, states, unconfirmed, save, allows, confirmRow, saveDetails, test, testing, results, dropResult, register, reload, searchEnded } =
    useAgentRegistrations()
  const [editing, setEditing] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editLine, setEditLine] = useState('')
  const [preset, setPreset] = useState(CUSTOM)
  const [addName, setAddName] = useState('')
  const [addLine, setAddLine] = useState('')
  const [error, setError] = useState<FieldError | null>(null)
  // The registration whose 자세히 dialog is open
  const [details, setDetails] = useState<string | null>(null)
  const addForm = useRef<HTMLDivElement | null>(null)
  const addNameField = useRef<HTMLInputElement | null>(null)
  // 0 and absent ask nothing: only a nonce that changed does
  useEffect(() => {
    if (focusAdd === undefined || focusAdd === 0) return
    setPreset(CUSTOM)
    addForm.current?.scrollIntoView?.({ block: 'nearest' })
    addNameField.current?.focus()
  }, [focusAdd])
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
    const fields = { ...fieldsOfLine(addName, addLine), ...(key ? { preset: key } : {}) }
    const next = withReviewerAdded(settings, fields)
    if ('error' in next) return setError(next.error)
    setError(null)
    void register(fields, () => {
      setAddName('')
      setAddLine('')
      setPreset(CUSTOM)
    })
  }

  // An edit that changes the command line asks for the confirm first, and a cancel keeps the row in edit; a name edit
  // saves as before
  const saveEdit = async (id: string): Promise<void> => {
    if (!settings) return
    const next = withReviewerEdited(settings, { id, ...fieldsOfLine(editName, editLine) })
    if ('error' in next) return setError(next.error)
    setError(null)
    const ended = searchEnded()
    const was = settings.reviewers.find((r) => r.id === id)
    const now = next.reviewers.find((r) => r.id === id)
    const asks = was !== undefined && now !== undefined && canonicalOf(was) !== canonicalOf(now)
    if (asks && !(await allows(now))) return
    setEditing(null)
    // The Test result shown described the command before this edit
    dropResult(id)
    void save(next, asks ? { confirm: [id], secrets: [] } : undefined, ended)
  }

  // An agent with accounts of its own is an account Settings > 계정 lists too, and so is a plugin's agent: main takes it out,
  // and refuses while a session runs on it
  const remove = async (r: ExternalReviewer): Promise<void> => {
    if (!isAccountPreset(presetOf(r)) && r.plugin === undefined) {
      if (settings) void save(withReviewerRemoved(settings, r.id))
      return
    }
    try {
      const out = await window.api.agentAccounts.remove(r.id, false)
      if (!out.ok) toast.error(agentInUseText(out.titles, t))
      reload()
    } catch {
      toast.error(t('settings.reviewer.saveFailed'))
    }
  }

  const detailsOf = details === null ? undefined : settings?.reviewers.find((r) => r.id === details)

  const items = [
    { value: '', label: t('settings.reviewer.auto') },
    ...reviewerChoicesOf(settings).map((r) => ({ value: r.id, label: r.name, icon: <AgentBadge kind={agentBadgeKindOf(catalogIdOf(r)) ?? 'custom'} agentId={catalogIdOf(r)} /> }))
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
              {/* A plugin's agent runs the lines its plugin declares, which are not edited here */}
              <code className="settings-reviewer-line" title={r.plugin !== undefined ? declaredLineOf(r.plugin, t) : lineOfReviewer(r)}>
                {r.plugin !== undefined ? declaredLineOf(r.plugin, t) : lineOfReviewer(r)}
              </code>
              <span className="settings-reviewer-actions">
                {unconfirmed(r) && <button onClick={() => void confirmRow(r)}>{t('agents.trust.confirm')}</button>}
                {r.plugin === undefined && (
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
                )}
                <button onClick={() => setDetails(r.id)}>{t('agents.details.open')}</button>
                <button disabled={testing[r.id] === true} onClick={() => test(r.id, r.name)}>
                  {t('settings.reviewer.test')}
                </button>
                <button
                  className="ghost danger"
                  onClick={() => void remove(r)}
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
      <div className="settings-reviewer-row" ref={addForm}>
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
          ref={addNameField}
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

import { useEffect, useState } from 'react'
import type { ModelProfile } from '../../../core/modelProfiles/types'
import { useI18n } from '../i18n/I18nProvider'
import { useModelProfiles } from '../lib/modelProfiles'
import { providerName, whereOf } from '../lib/modelProfilesText'
import { Select, type SelectOption } from './Select'

/** The profiles a session form offers: the active ones of OpenCode. */
export const activeModelProfiles = (profiles: readonly ModelProfile[]): ModelProfile[] => profiles.filter((p) => p.status === 'active' && p.agentProviderId === 'opencode')

/** What an OpenCode form's start sends of its choice: `modelProfile` only for OpenCode and a profile, so every other form
 *  and "OpenCode 설정 그대로" start with the args they always had. */
export const modelProfileFields = (preset: string | undefined, id: string): { modelProfile?: string } => (preset === 'opencode' && id !== '' ? { modelProfile: id } : {})

/** The profile id a form uses: what the person picked (`''` is a pick too, OpenCode's own settings) beats the one remembered
 *  for the folder, which counts only while it is still an active profile; anything else is ''. */
export function resolveModelProfile(chosen: string | undefined, remembered: string | null, active: readonly ModelProfile[]): string {
  if (chosen !== undefined) return chosen
  return remembered !== null && activeModelProfiles(active).some((p) => p.id === remembered) ? remembered : ''
}

/** What a form holds of its choice, for one preset and folder (`key`). */
export interface ModelProfileChoiceState {
  key: string
  chosen: string | undefined
  saved: string | null
}

export const modelProfileChoiceKey = (preset: string | undefined, rememberAt: string | null): string => `${preset ?? ''}|${rememberAt ?? ''}`

/** The state for `key`: the held one while the preset and folder are the same, else a fresh one, so another agent's or
 *  another folder's pick and remembered id never carry over. */
export const choiceStateFor = (held: ModelProfileChoiceState, key: string): ModelProfileChoiceState => (held.key === key ? held : { key, chosen: undefined, saved: null })

/** An OpenCode form's choice: see resolveModelProfile. The remembered id is read for OpenCode with a folder only. */
export function useModelProfileChoice(preset: string | undefined, rememberAt: string | null): { value: string; setValue: (id: string) => void; modelId: string | undefined } {
  const { profiles } = useModelProfiles()
  const key = modelProfileChoiceKey(preset, rememberAt)
  const [held, setHeld] = useState<ModelProfileChoiceState>({ key, chosen: undefined, saved: null })
  useEffect(() => {
    if (preset !== 'opencode' || rememberAt === null) return
    let cancelled = false
    void window.api.projects.getDefaultModelProfile(rememberAt).then(
      (id) => {
        if (!cancelled) setHeld((h) => ({ ...choiceStateFor(h, key), saved: id }))
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [preset, rememberAt, key])
  const cur = choiceStateFor(held, key)
  const active = activeModelProfiles(profiles)
  const value = resolveModelProfile(cur.chosen, cur.saved, active)
  return { value, setValue: (id) => setHeld((h) => ({ ...choiceStateFor(h, key), chosen: id })), modelId: active.find((p) => p.id === value)?.modelId }
}

/** The "모델 프로필" picker an OpenCode session form shows right under its account field (design 3.2): "OpenCode 설정 그대로"
 *  first, which starts the session as it always was, then every active profile. Only OpenCode has it: any other preset gets
 *  nothing, so the Claude, Codex and other agent forms draw exactly what they did. A line under it says what the profile
 *  decides, only while one is picked. In a Job with a model profile the empty choice follows it by name (`followName`). A
 *  form may say what its field decides (`hint`, the New Job form's), under the Select, before that line. A stored pick that
 *  is no longer an active profile reads as the empty choice, unless the form keeps it (`keepUnusable`, Settings › 검토자,
 *  whose reviews then fail on it): selected, by its name marked archived, or by its id marked deleted, once the list has
 *  been read (`loaded`), so a pick is never called deleted before anything is known. */
export function ModelProfileField({
  preset,
  value,
  onChange,
  label,
  followName,
  hint,
  keepUnusable
}: {
  preset: string | undefined
  /** The picked profile's id, '' for OpenCode's own settings. */
  value: string
  onChange: (id: string) => void
  label?: string
  followName?: string
  hint?: string
  keepUnusable?: boolean
}): React.JSX.Element | null {
  const { t } = useI18n()
  const { profiles, loaded } = useModelProfiles()
  if (preset !== 'opencode') return null
  const active = activeModelProfiles(profiles)
  const picked = active.find((p) => p.id === value)
  // A kept pick that can no longer be used (archived or deleted since): shown as it is, so the form says why it fails
  const unusable = keepUnusable === true && loaded && value !== '' && picked === undefined
  const kept = unusable ? profiles.find((p) => p.id === value) : undefined
  // No profile to pick (or none read yet): the form looks exactly as it did before profiles, unless it follows a Job's
  if (active.length === 0 && followName === undefined && !unusable) return null
  const name = label ?? t('modelProfiles.pick.label')
  const items: SelectOption[] = [
    { value: '', label: followName !== undefined ? t('modelProfiles.pick.followJob', { name: followName }) : t('modelProfiles.pick.none') },
    ...(unusable
      ? [kept ? { value, label: kept.name, triggerMeta: t('settings.modelProfiles.status.archived') } : { value, label: value, triggerMeta: t('modelProfiles.pick.deleted') }]
      : []),
    ...active.map((p) => ({ value: p.id, label: p.name, triggerMeta: t('modelProfiles.billing.local') }))
  ]
  return (
    <div className="field">
      <label>{name}</label>
      <Select items={items} value={picked || unusable ? value : ''} ariaLabel={name} onChange={onChange} />
      {hint !== undefined && <p className="modal-hint">{hint}</p>}
      {picked && (
        <p className="modal-hint">
          {t('modelProfiles.pick.hint', { provider: providerName(picked.modelProviderId), where: whereOf(picked.endpoint.baseUrl, t), auth: t('settings.modelProfiles.auth') })}
        </p>
      )}
    </div>
  )
}

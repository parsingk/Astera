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

/** An OpenCode form's choice: what the person picked, else the one remembered for the folder (`rememberAt`) while it is still
 *  an active profile, else '' (OpenCode's own settings). A remembered profile that was archived or deleted reads as ''. */
export function useModelProfileChoice(preset: string | undefined, rememberAt: string | null): { value: string; setValue: (id: string) => void; modelId: string | undefined } {
  const { profiles } = useModelProfiles()
  const [chosen, setChosen] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  useEffect(() => {
    setChosen(null)
    setSaved(null)
    if (preset !== 'opencode' || rememberAt === null) return
    let cancelled = false
    void window.api.projects.getDefaultModelProfile(rememberAt).then(
      (id) => {
        if (!cancelled) setSaved(id)
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [preset, rememberAt])
  const active = activeModelProfiles(profiles)
  const value = chosen ?? (saved !== null && active.some((p) => p.id === saved) ? saved : '')
  return { value, setValue: setChosen, modelId: active.find((p) => p.id === value)?.modelId }
}

/** The "모델 프로필" picker an OpenCode session form shows right under its account field (design 3.2): "OpenCode 설정 그대로"
 *  first, which starts the session as it always was, then every active profile. Only OpenCode has it: any other preset gets
 *  nothing, so the Claude, Codex and other agent forms draw exactly what they did. A line under it says what the profile
 *  decides, only while one is picked. In a Job with a model profile the empty choice follows it by name (`followName`). */
export function ModelProfileField({
  preset,
  value,
  onChange,
  label,
  followName
}: {
  preset: string | undefined
  /** The picked profile's id, '' for OpenCode's own settings. */
  value: string
  onChange: (id: string) => void
  label?: string
  followName?: string
}): React.JSX.Element | null {
  const { t } = useI18n()
  const { profiles } = useModelProfiles()
  if (preset !== 'opencode') return null
  const active = activeModelProfiles(profiles)
  const picked = active.find((p) => p.id === value)
  const name = label ?? t('modelProfiles.pick.label')
  const items: SelectOption[] = [
    { value: '', label: followName !== undefined ? t('modelProfiles.pick.followJob', { name: followName }) : t('modelProfiles.pick.none') },
    ...active.map((p) => ({ value: p.id, label: p.name, triggerMeta: t('modelProfiles.billing.local') }))
  ]
  return (
    <div className="field">
      <label>{name}</label>
      <Select items={items} value={picked ? value : ''} ariaLabel={name} onChange={onChange} />
      {picked && (
        <p className="modal-hint">
          {t('modelProfiles.pick.hint', { provider: providerName(picked.modelProviderId), where: whereOf(picked.endpoint.baseUrl, t), auth: t('settings.modelProfiles.auth') })}
        </p>
      )}
    </div>
  )
}

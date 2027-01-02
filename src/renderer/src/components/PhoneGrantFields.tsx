// What a phone may do and see (Mobile M1 design §8), as switches and boxes: in the pairing window, and for a paired phone.
// Each change is handed up as the whole list it then is.
import { Check, EyeOff, MessageSquare, Pause, Plus, type LucideIcon } from 'lucide-react'
import type { MessageKey } from '../../../core/i18n'
import { PHONE_ACTIONS, type PhoneAction } from '../../../core/remote/phoneGrant'
import type { PhoneProject } from '../../../core/remote/phoneStatus'
import { useI18n } from '../i18n/I18nProvider'

const ACTIONS: Record<PhoneAction, { icon: LucideIcon; label: MessageKey; hint?: MessageKey }> = {
  reply: { icon: MessageSquare, label: 'settings.phones.action.reply' },
  approve: { icon: Check, label: 'settings.phones.action.approve', hint: 'settings.phones.action.approve.hint' },
  control: { icon: Pause, label: 'settings.phones.action.control' },
  start: { icon: Plus, label: 'settings.phones.action.start' }
}

/** One switch with its words, all of it to press. */
const switchRow = (r: { key: string; icon: LucideIcon; label: string; hint?: string; on: boolean; onChange(on: boolean): void }): React.JSX.Element => (
  <label key={r.key} className="phone-switch">
    <r.icon size={16} aria-hidden="true" />
    <span className="phone-switch-text">
      {r.label}
      {r.hint !== undefined && <span className="settings-hint">{r.hint}</span>}
    </span>
    <input type="checkbox" role="switch" className="plugin-switch" checked={r.on} onChange={(e) => r.onChange(e.target.checked)} />
  </label>
)

export function PhoneActions({ actions, onChange }: { actions: PhoneAction[]; onChange(actions: PhoneAction[]): void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="phone-switches">
      {PHONE_ACTIONS.map((a) => {
        const { icon, label, hint } = ACTIONS[a]
        return switchRow({
          key: a,
          icon,
          label: t(label),
          ...(hint ? { hint: t(hint) } : {}),
          on: actions.includes(a),
          onChange: (on) => onChange(PHONE_ACTIONS.filter((x) => (x === a ? on : actions.includes(x))))
        })
      })}
    </div>
  )
}

export function PhoneNamesOnly({ on, onChange }: { on: boolean; onChange(on: boolean): void }): React.JSX.Element {
  const { t } = useI18n()
  return <div className="phone-switches">{switchRow({ key: 'names', icon: EyeOff, label: t('settings.phones.names'), hint: t('settings.phones.names.hint'), on, onChange })}</div>
}

export function PhoneProjects({
  projects,
  chosen,
  keepOne = false,
  onChange
}: {
  projects: readonly PhoneProject[]
  chosen: string[]
  /** A paired phone sees at least one: to see none it is removed. */
  keepOne?: boolean
  onChange(projects: string[]): void
}): React.JSX.Element {
  const { t } = useI18n()
  const last = keepOne && projects.filter((p) => chosen.includes(p.id)).length === 1
  if (projects.length === 0) return <p className="settings-hint">{t('settings.phones.see.empty')}</p>
  return (
    <div className="phone-projects">
      {projects.map((p) => {
        const on = chosen.includes(p.id)
        const kept = on && last
        return (
          <label key={p.id} className="phone-project" title={kept ? t('settings.phones.see.last') : p.name}>
            <input type="checkbox" checked={on} disabled={kept || (p.gone === true && !on)} onChange={(e) => onChange(e.target.checked ? [...chosen, p.id] : chosen.filter((id) => id !== p.id))} />
            <span>{p.name}</span>
            {p.gone && <span className="settings-hint">{t('settings.phones.see.gone')}</span>}
          </label>
        )
      })}
    </div>
  )
}

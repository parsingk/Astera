import type { MessageKey, MessageParams } from '../../../core/i18n'
import { PICK_KIND_LABEL, pickOfValue, pickUsageSummary, pickValue, type PickGroup, type SessionPick } from '../lib/sessionPick'
import { useI18n } from '../i18n/I18nProvider'
import { AgentBadge, ProviderBadge } from './ProviderBadge'
import { Select, type SelectOption } from './Select'

type T = (key: MessageKey, params?: MessageParams) => string

function groupLabel(kind: PickGroup['kind'], t: T): string {
  return kind === 'custom' ? t('session.pick.group.custom') : PICK_KIND_LABEL[kind]
}

/** The grouped list of New Session's picker: accounts under Claude and Codex, agents under their kind. */
export function sessionPickOptions(groups: readonly PickGroup[], t: T): SelectOption[] {
  const out: SelectOption[] = []
  for (const g of groups) {
    for (const it of g.items) {
      const value = pickValue(it.pick)
      if (it.pick.kind === 'account') {
        out.push({ value, label: it.name, icon: <ProviderBadge provider={it.kind === 'codex' ? 'codex' : 'claude'} />, group: PICK_KIND_LABEL[g.kind as 'claude' | 'codex'] })
        continue
      }
      const usage = pickUsageSummary(it.usage)
      out.push({
        value,
        label: t('session.pick.agentAccount', { name: it.name }),
        icon: <AgentBadge kind={g.kind as 'antigravity' | 'opencode' | 'custom'} />,
        group: groupLabel(g.kind, t),
        meta: it.missing ? t('session.pick.missing') : it.unverified === true ? t('session.pick.unverified') : usage ? t(usage.key, usage.params) : undefined,
        disabled: it.disabled,
        triggerMeta: g.kind === 'antigravity' ? t('session.pick.signin.antigravity') : g.kind === 'opencode' ? t('session.pick.signin.opencode') : t('session.pick.group.custom')
      })
    }
  }
  return out
}

export function SessionAccountSelect({ groups, value, onChange, disabled, placeholder, ariaLabel }: {
  groups: readonly PickGroup[]
  value: SessionPick | null
  onChange: (p: SessionPick) => void
  disabled?: boolean
  /** What the closed list says while nothing is picked (default: the select's own). */
  placeholder?: string
  /** The closed list's accessible name (default: the account label of New Session). */
  ariaLabel?: string
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="session-pick">
      <Select
        className="session-pick-select"
        items={sessionPickOptions(groups, t)}
        value={value ? pickValue(value) : ''}
        onChange={(v) => { const p = pickOfValue(v); if (p) onChange(p) }}
        ariaLabel={ariaLabel ?? t('session.field.account')}
        disabled={disabled}
        placeholder={placeholder}
        noCheck
      />
    </div>
  )
}

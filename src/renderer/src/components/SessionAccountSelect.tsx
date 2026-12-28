import type { MessageKey, MessageParams } from '../../../core/i18n'
import type { Account } from '../../../core/types'
import { PICK_KIND_LABEL, pickOfValue, pickUsageSummary, pickValue, type PickGroup, type SessionPick } from '../lib/sessionPick'
import { useI18n } from '../i18n/I18nProvider'
import { AccountSelect } from './AccountSelect'
import type { AgentBadgeKind } from '../lib/agentStatusBar'
import { AgentBadge, ProviderBadge } from './ProviderBadge'
import { Select, type SelectOption } from './Select'

type T = (key: MessageKey, params?: MessageParams) => string

function groupLabel(g: PickGroup, t: T): string {
  return g.kind === 'custom' ? t('session.pick.group.custom') : g.kind === 'plugin' ? (g.name ?? '') : PICK_KIND_LABEL[g.kind]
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
        label: it.name,
        icon: <AgentBadge kind={g.kind as AgentBadgeKind} agentId={it.agentId} />,
        group: groupLabel(g, t),
        meta: it.missing
          ? t('session.pick.missing')
          : it.untrusted === true
            ? t('agents.trust.needed')
            : it.unverified === true
              ? t('session.pick.unverified')
              : usage
                ? t(usage.key, usage.params)
                : it.pcLogin === true
                  ? t('session.pick.pcLogin')
                  : undefined,
        disabled: it.disabled,
        triggerMeta: g.kind === 'custom' ? t('session.pick.group.custom') : undefined
      })
    }
  }
  return out
}

/** Whether the list holds Claude and Codex accounts alone: no agent registered, or none this list offers. */
export const accountsOnly = (groups: readonly PickGroup[]): boolean => groups.every((g) => g.kind === 'claude' || g.kind === 'codex')

/** New Session's account picker: accounts under Claude and Codex and agents under their kind. Given `plainAccounts` (the
 *  accounts in the order the dialog lists them), a list with no agent group in it is the AccountSelect it was before the
 *  agents came, those accounts as they were: no group headings, no wrapper. */
export function SessionAccountSelect({ groups, value, onChange, disabled, placeholder, ariaLabel, plainAccounts, footer }: {
  groups: readonly PickGroup[]
  value: SessionPick | null
  onChange: (p: SessionPick) => void
  disabled?: boolean
  /** What the closed list says while nothing is picked (default: the select's own). */
  placeholder?: string
  /** The closed list's accessible name (default: the account label of New Session). */
  ariaLabel?: string
  /** The accounts the plain list shows while no agent is in the list. */
  plainAccounts?: Account[]
  /** A last row that is a link (New Session's 에이전트 목록…), in both lists, passed to the select unchanged. */
  footer?: { label: string; onSelect: () => void }
}): React.JSX.Element {
  const { t } = useI18n()
  if (plainAccounts !== undefined && accountsOnly(groups)) {
    return <AccountSelect accounts={plainAccounts} value={value?.kind === 'account' ? value.id : ''} onChange={(id) => onChange({ kind: 'account', id })} footer={footer} />
  }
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
        footer={footer}
      />
    </div>
  )
}

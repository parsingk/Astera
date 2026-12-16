import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AccountUsage } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { useAgentAccounts } from '../hooks/useAgentAccounts'
import { agentAccountUsage, foundAgentRows, type AgentAccountRowView } from '../lib/agentAccounts'
import { AccountUsageDetail, AccountUsageMeter, hasUsage } from './AccountUsageMeter'
import { AgentBadge } from './ProviderBadge'

interface RowProps {
  row: AgentAccountRowView
  usage: AccountUsage | undefined
  expanded: boolean
  onToggle: () => void
  /** Absent in the sidebar, where no row has a button: an account is taken out of the list in Settings */
  onRemove?: () => void
}

/** A found Antigravity or OpenCode in an account list (Settings > Accounts, the sidebar), drawn as AccountRow draws a Claude/Codex account, with only what
 *  applies to it (R9): no colour of its own and no sign-in, so those two dots keep their place with nothing drawn; its
 *  path is the row's tooltip, as an account's folder is; Antigravity's usage is the row's meter and its detail; and the
 *  remove button asks, as an account's does, before it takes it out of the list. */
export function AgentAccountRow({ row, usage, expanded, onToggle, onRemove }: RowProps): React.JSX.Element {
  const { t } = useI18n()
  const name = row.reg?.name ?? ''
  const openable = hasUsage(usage)
  const toggle = openable ? onToggle : undefined
  return (
    <li
      className={expanded && openable ? 'account-row expanded' : 'account-row'}
      title={row.path ?? undefined}
      onClick={toggle}
      tabIndex={toggle ? 0 : undefined}
      aria-expanded={toggle ? expanded : undefined}
      onKeyDown={
        toggle
          ? (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              toggle()
            }
          : undefined
      }
    >
      <span className="color-dot" style={{ background: row.reg?.color ?? '#888' }} />
      <AgentBadge kind={row.preset} />
      <span className="account-label">{t('session.pick.agentAccount', { name })}</span>
      <AccountUsageMeter usage={usage} />
      <span className="login-dot" style={{ visibility: 'hidden' }} />
      {onRemove && (
        <span className="account-row-actions" onClick={(e) => e.stopPropagation()}>
          <button className="ghost danger" aria-label={t('settings.agentAccounts.hide')} title={t('settings.agentAccounts.hide')} onClick={onRemove}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </span>
      )}
      {expanded && openable && <AccountUsageDetail usage={usage} />}
    </li>
  )
}

interface ListProps {
  settings: ReviewerSettings | null
  det: AgentDetection | null
  usage: AgentUsageStore
  now: number
  /** The row of the account list whose usage detail is open: one at a time, across the Claude/Codex rows and these */
  expandedId: string | null
  onToggle: (id: string) => void
  onRemove?: (id: string) => void
}

/** The rows of the registrations found on this PC; nothing at all when none is, so the list is as it was before the
 *  agents came. */
export function AgentAccountRowList({ settings, det, usage, now, expandedId, onToggle, onRemove }: ListProps): React.JSX.Element {
  return (
    <>
      {foundAgentRows(settings?.reviewers ?? [], det).map((row) => (
        <AgentAccountRow
          key={row.key}
          row={row}
          usage={row.preset === 'antigravity' ? agentAccountUsage(usage[row.reg.id], now) : undefined}
          expanded={expandedId === row.reg.id}
          onToggle={() => onToggle(row.reg.id)}
          onRemove={onRemove && (() => onRemove(row.reg.id))}
        />
      ))}
    </>
  )
}

/** A row whose × was pressed: its name, for the 등록 해제 window, and the hide its confirm runs. */
export interface AgentRemoveTarget {
  label: string
  hide: () => void
}

/** The agent rows of Settings > Accounts, each removed once the 등록 해제 window AccountSettings draws for `onRemove` is
 *  confirmed. */
export function AgentAccountRows({
  expandedId,
  onToggle,
  onRemove
}: {
  expandedId: string | null
  onToggle: (id: string) => void
  onRemove: (target: AgentRemoveTarget) => void
}): React.JSX.Element {
  const { settings, det, usage, settingsRef, hide } = useAgentAccounts()
  return (
    <AgentAccountRowList
      settings={settings}
      det={det}
      usage={usage}
      now={Date.now()}
      expandedId={expandedId}
      onToggle={onToggle}
      onRemove={(id) => {
        const reg = settingsRef.current?.reviewers.find((r) => r.id === id)
        if (reg) onRemove({ label: reg.name, hide: () => hide(id) })
      }}
    />
  )
}

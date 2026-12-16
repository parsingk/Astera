import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ExternalReviewer, ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AccountUsage, AgySignIn } from '../../../core/types'
import { agyAccountDirOf } from '../../../core/agents/agyAccount'
import { useI18n } from '../i18n/I18nProvider'
import { agentAccountUsage, foundAgentRows, type AgentAccountRowView } from '../lib/agentAccounts'
import { AccountUsageDetail, AccountUsageMeter, hasUsage } from './AccountUsageMeter'
import { AgentBadge } from './ProviderBadge'

interface RowProps {
  row: AgentAccountRowView
  usage: AccountUsage | undefined
  expanded: boolean
  onToggle: () => void
  /** Who is signed in to this Antigravity account. Absent for OpenCode, which needs no account, and for one that could not
   *  be asked: nothing is said then. */
  signIn?: AgySignIn
  /** Both absent in the sidebar, where no row has a button: an account is changed in Settings */
  onSync?: () => void
  onRemove?: () => void
}

/** An Antigravity account or a found OpenCode in an account list (Settings > Accounts, the sidebar), drawn as AccountRow
 *  draws a Claude/Codex account. An Antigravity account's sign-in, email, `default` badge (the PC's own, which settings are
 *  imported from) and settings import are as a Claude account's. OpenCode needs no sign-in, so its login dot keeps its
 *  place with nothing drawn, and its remove button takes it out of the list. */
export function AgentAccountRow({ row, usage: reading, expanded, onToggle, signIn, onSync, onRemove }: RowProps): React.JSX.Element {
  const { t } = useI18n()
  const name = row.reg?.name ?? ''
  const agy = row.preset === 'antigravity'
  const own = row.reg && agyAccountDirOf(row.reg)
  const usage = signIn?.loggedIn === false ? undefined : reading
  const removeLabel = t(agy ? 'account.remove.button' : 'settings.agentAccounts.hide')
  const openable = hasUsage(usage)
  const toggle = openable ? onToggle : undefined
  return (
    <li
      className={expanded && openable ? 'account-row expanded' : 'account-row'}
      title={signIn?.email ? `${name} · ${signIn.email}` : (own ?? row.path ?? undefined)}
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
      <span className="account-label">{name}</span>
      {agy && own === null && signIn?.loggedIn && <span className="badge">default</span>}
      <AccountUsageMeter usage={usage} />
      {signIn ? (
        <span className={signIn.loggedIn ? 'login-dot on' : 'login-dot'} title={t(signIn.loggedIn ? 'account.status.loggedIn' : 'account.status.notLoggedIn')} />
      ) : (
        <span className="login-dot" style={{ visibility: 'hidden' }} />
      )}
      {onRemove && (
        <span className="account-row-actions" onClick={(e) => e.stopPropagation()}>
          {onSync && own !== null && <SettingsImportButton onClick={onSync} />}
          <button className="ghost danger" aria-label={removeLabel} title={removeLabel} onClick={onRemove}>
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

/** The ⤓ of an account row: the import of the default account's settings. */
export function SettingsImportButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <button className="ghost" aria-label={t('account.sync.title')} title={t('account.sync.title')} onClick={onClick}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M8 2v7.5" />
        <path d="M5 6.5 8 9.5l3-3" />
        <path d="M3 12.5h10" />
      </svg>
    </button>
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
  signIn?: Record<string, AgySignIn>
  onSync?: (reg: ExternalReviewer) => void
  onRemove?: (reg: ExternalReviewer) => void
}

/** The rows of foundAgentRows; nothing at all when there is none, so the list is as it was before the agents came. */
export function AgentAccountRowList({ settings, det, usage, now, expandedId, onToggle, signIn, onSync, onRemove }: ListProps): React.JSX.Element {
  return (
    <>
      {foundAgentRows(settings?.reviewers ?? [], det).map((row) => (
        <AgentAccountRow
          key={row.key}
          row={row}
          usage={row.preset === 'antigravity' ? agentAccountUsage(usage[row.reg.id], now) : undefined}
          expanded={expandedId === row.reg.id}
          onToggle={() => onToggle(row.reg.id)}
          signIn={row.preset === 'antigravity' ? signIn?.[row.reg.id] : undefined}
          onSync={onSync && (() => onSync(row.reg))}
          onRemove={onRemove && (() => onRemove(row.reg))}
        />
      ))}
    </>
  )
}

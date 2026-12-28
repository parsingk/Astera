import type { AgentUsageStore } from '../../../core/agentTerminals/usage'
import type { AgentDetection } from '../../../core/agents/detect'
import type { ExternalReviewer, ReviewerSettings } from '../../../core/settings/externalReviewers'
import type { AccountUsage, AgentSignIn } from '../../../core/types'
import { accountDirOf, declaredSignInCommandOf, isAccountPreset, signsInByTerminal } from '../../../core/agents/agentAccount'
import { declaredAgentOf } from '../../../core/agents/declared'
import { useI18n } from '../i18n/I18nProvider'
import { agentAccountUsage, foundAgentRows, SIGN_IN_TAB, type AgentAccountRowView } from '../lib/agentAccounts'
import { AccountUsageDetail, AccountUsageMeter, hasUsage } from './AccountUsageMeter'
import { AgentBadge } from './ProviderBadge'
import { LogIn } from 'lucide-react'
import type { MessageKey, MessageParams } from '../../../core/i18n'

/** The sign-in tab's button of a row, by the agent that signs in there: DeepSeek's or Hermes's words, or the command a
 *  plugin declares. Null for a row that signs in no such way. */
function signInButtonOf(row: AgentAccountRowView): { key: MessageKey; params?: MessageParams } | null {
  if (row.plugin !== undefined) {
    const command = declaredSignInCommandOf(row.plugin)
    return command !== null ? { key: 'account.signIn.plugin', params: { command } } : null
  }
  return row.preset !== 'plugin' && signsInByTerminal(row.preset) ? { key: SIGN_IN_TAB[row.preset === 'hermes' ? 'hermes' : 'deepseek-harness'].button } : null
}

interface RowProps {
  row: AgentAccountRowView
  usage: AccountUsage | undefined
  expanded: boolean
  onToggle: () => void
  /** Who is signed in to this account. Absent for OpenCode, which needs none, and for one that could not be asked: nothing
   *  is said then. */
  signIn?: AgentSignIn
  /** Both absent in the sidebar, where no row has a button: an account is changed in Settings */
  onSync?: () => void
  onRemove?: () => void
  /** A DeepSeek or Hermes account's sign-in: the tab that runs `dsh web` or `hermes model` for it
   *  (agentAccounts.signInTerminal). Settings only. */
  onSignIn?: () => void
}

/** An agent's account or a found OpenCode in an account list (Settings > Accounts, the sidebar), drawn as
 *  AccountRow draws a Claude/Codex account. An account's sign-in, who it is, `default` badge (the PC's own, which settings are
 *  imported from) and settings import are as a Claude account's. OpenCode needs no sign-in, so its login dot keeps its
 *  place with nothing drawn, and its remove button takes it out of the list. */
export function AgentAccountRow({ row, usage: reading, expanded, onToggle, signIn, onSync, onRemove, onSignIn }: RowProps): React.JSX.Element {
  const { t } = useI18n()
  const name = row.reg?.name ?? ''
  const own = row.reg && accountDirOf(row.reg)
  // A declared agent's registration is an account when its plugin gives it accounts, or it has a folder of its own
  const account = isAccountPreset(row.preset) || (row.plugin !== undefined && (declaredAgentOf(row.plugin)?.account !== undefined || own !== null))
  const signInButton = signInButtonOf(row)
  const usage = signIn?.loggedIn === false ? undefined : reading
  const removeLabel = t(account ? 'account.remove.button' : 'settings.agentAccounts.hide')
  const openable = hasUsage(usage)
  const toggle = openable ? onToggle : undefined
  return (
    <li
      className={`account-row${expanded && openable ? ' expanded' : ''}${row.dormant !== undefined ? ' dormant' : ''}`}
      title={signIn?.who ? `${name} · ${signIn.who}` : (own ?? row.path ?? undefined)}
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
      <AgentBadge kind={row.preset} agentId={row.plugin} />
      <span className="account-label">{name}</span>
      {row.dormant === 'gone' && <span className="account-gone">{t('account.agent.pluginGone')}</span>}
      {account && own === null && signIn?.loggedIn && <span className="badge">default</span>}
      <AccountUsageMeter usage={usage} />
      {signIn ? (
        <span className={signIn.loggedIn ? 'login-dot on' : 'login-dot'} title={t(signIn.loggedIn ? 'account.status.loggedIn' : 'account.status.notLoggedIn')} />
      ) : (
        <span className="login-dot" style={{ visibility: 'hidden' }} />
      )}
      {onRemove && (
        <span className="account-row-actions" onClick={(e) => e.stopPropagation()}>
          {onSignIn && signInButton !== null && (
            <button className="ghost" aria-label={t(signInButton.key, signInButton.params)} title={t(signInButton.key, signInButton.params)} onClick={onSignIn}>
              <LogIn size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          {/* A plugin's agent has no settings Astera knows to import */}
          {onSync && own !== null && row.plugin === undefined && <SettingsImportButton onClick={onSync} />}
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
  signIn?: Record<string, AgentSignIn>
  onSync?: (reg: ExternalReviewer) => void
  onRemove?: (reg: ExternalReviewer) => void
  /** Offered on a DeepSeek or Hermes account's row, and a plugin's agent's that signs in from a terminal tab */
  onSignIn?: (reg: ExternalReviewer) => void
}

/** The rows of foundAgentRows; nothing at all when there is none, so the list is as it was before the agents came. */
export function AgentAccountRowList({ settings, det, usage, now, expandedId, onToggle, signIn, onSync, onRemove, onSignIn }: ListProps): React.JSX.Element {
  return (
    <>
      {foundAgentRows(settings?.reviewers ?? [], det).map((row) => (
        <AgentAccountRow
          key={row.key}
          row={row}
          usage={row.preset === 'antigravity' ? agentAccountUsage(usage[row.reg.id], now) : undefined}
          expanded={expandedId === row.reg.id}
          onToggle={() => onToggle(row.reg.id)}
          signIn={signIn?.[row.reg.id]}
          onSync={onSync && (() => onSync(row.reg))}
          onRemove={onRemove && (() => onRemove(row.reg))}
          onSignIn={onSignIn && signInButtonOf(row) !== null ? () => onSignIn(row.reg) : undefined}
        />
      ))}
    </>
  )
}

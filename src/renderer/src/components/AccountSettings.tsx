import { useState } from 'react'
import type { Account } from '../../../core/types'
import { accountDirOf, isAccountPreset, isPcLogin, type AccountPreset } from '../../../core/agents/agentAccount'
import { DETECTED_NAME } from '../../../core/agents/detect'
import type { MessageKey } from '../../../core/i18n'
import { providerOf } from '../../../core/providers/meta'
import { presetOf, type ExternalReviewer } from '../../../core/settings/externalReviewers'
import { useAccountStatus } from '../hooks/useAccountStatus'
import { useAccountUsage } from '../hooks/useAccountUsage'
import { useAgentAccounts } from '../hooks/useAgentAccounts'
import { AccountRow } from './AccountRow'
import { AgentAccountRowList, SettingsImportButton } from './AgentAccountRows'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { agentInUseText, agentSignOutNote } from '../lib/agentAccounts'
import { backdropProps } from '../lib/backdrop'

/** What the settings import of an agent's account merges. */
const MERGE_NOTE: Record<AccountPreset, MessageKey> = {
  antigravity: 'account.agy.mergeNote',
  copilot: 'account.copilot.mergeNote',
  grok: 'account.agent.mergeNote',
  kimi: 'account.agent.mergeNote',
  qwen: 'account.agent.mergeNote',
  pi: 'account.agent.mergeNote',
  'deepseek-harness': 'account.dsh.mergeNote',
  hermes: 'account.hermes.mergeNote'
}

/** The 등록 해제 window a row's × opens, as c102087c drew it: a Claude/Codex or Antigravity account's with its log-out box
 *  (`logout`, whose `warning` says what the log-out reaches when it is not Claude's and Codex's), another agent's account's with
 *  `note` in its place, and OpenCode's (review I2, the person's answer "확인 후 숨기기") with neither, since it has no account. The backdrop and 취소 close it
 *  unless a removal is under way. Exported for the tests. */
export function RemoveAccountConfirm({
  label,
  removing,
  logout,
  note,
  onCancel,
  onConfirm
}: {
  label: string
  removing: boolean
  logout?: { checked: boolean; onChange: (v: boolean) => void; warning?: string }
  note?: string
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const logoutToo = logout?.checked === true
  return (
    <div className="modal-backdrop" {...backdropProps(() => !removing && onCancel())}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{t('account.remove.title')}</h2>
        <p className="confirm-text">
          {t('account.remove.confirm', { label })}
        </p>
        {logout && (
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={logout.checked}
              onChange={(e) => logout.onChange(e.target.checked)}
            />
            <span>{t('account.remove.logoutToo')}</span>
          </label>
        )}
        {note && <p className="modal-hint">{note}</p>}
        {logoutToo && <p className="warn-text">{logout.warning ?? t('account.remove.logoutWarning')}</p>}
        <div className="row right">
          <button type="button" disabled={removing} onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            className="primary"
            type="button"
            disabled={removing}
            onClick={onConfirm}
          >
            {removing
              ? t('account.remove.processing')
              : logoutToo
                ? t('account.remove.confirmWithLogout')
                : t('account.remove.button')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The Accounts tab of the settings modal. It holds the delete and import-settings flows moved over from
 *  the sidebar. The sidebar (AccountPanel) is left with only listing and adding accounts. */
export function AccountSettings({
  accounts,
  onSignIn
}: {
  accounts: Account[]
  /** A DeepSeek account's sign-in tab is opened for the registration `id` (App closes Settings so it is seen). */
  onSignIn?: (id: string) => void
}): React.JSX.Element {
  const { t, tm } = useI18n()
  const { loginMap, emailMap, defaultIdByProvider } = useAccountStatus(accounts)
  const usage = useAccountUsage()
  // Which row has its usage detail open — the same one-at-a-time rule as the sidebar panel.
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Account | null>(null)
  const [logoutToo, setLogoutToo] = useState(false)
  const [removing, setRemoving] = useState(false)
  // The agents' accounts and OpenCode, each a registration (agentAccount.ts): the one whose × or ⤓ was pressed
  const agents = useAgentAccounts()
  const [agentRemove, setAgentRemove] = useState<ExternalReviewer | null>(null)
  const [agentSync, setAgentSync] = useState<ExternalReviewer | null>(null)
  const [syncTarget, setSyncTarget] = useState<Account | null>(null)
  const [syncing, setSyncing] = useState(false)

  const openRemove = (account: Account): void => {
    setLogoutToo(false)
    setRemoveTarget(account)
  }

  const confirmRemove = async (): Promise<void> => {
    if (!removeTarget || removing) return
    setRemoving(true)
    try {
      if (logoutToo) {
        const r = await window.api.accounts.logout(removeTarget.id)
        if (!r.ok) {
          toast.error(t('account.logout.failed', { detail: tm(r.message ?? null) ?? '' }))
        }
      }
      // 돌아가는 세션이 그 계정을 쓰고 있으면 main 이 거부한다(ipc.ts 의 accountRemovalBlockers).
      // 거부는 실패가 아니라 사용자가 몰랐던 사실을 알리는 것이므로, 어느 세션이 막고 있는지 이름을
      // 말한다 — 이름 없이 "쓰이는 중"만 말하면 사용자가 무엇을 닫아야 할지 알 수 없다.
      const r = await window.api.accounts.remove(removeTarget.id)
      if (r && !r.ok) {
        toast.error(t('account.remove.inUse', { titles: r.titles.join(', ') }))
        return
      }
    } finally {
      setRemoving(false)
      setRemoveTarget(null)
      setLogoutToo(false)
    }
  }

  // An agent's account is taken out by main, log-out included, which refuses it while a session runs on it, and so is a
  // plugin's agent. OpenCode is only hidden: the start-up search would register it again.
  const confirmAgentRemove = async (): Promise<void> => {
    if (!agentRemove || removing) return
    if (!isAccountPreset(presetOf(agentRemove)) && agentRemove.plugin === undefined) {
      agents.hide(agentRemove.id)
      setAgentRemove(null)
      return
    }
    setRemoving(true)
    try {
      const r = await window.api.agentAccounts.remove(agentRemove.id, logoutToo)
      if (!r.ok) {
        toast.error(agentInUseText(r.titles, t))
        return
      }
      if (r.logoutFailed) toast.error(t('account.logout.failed', { detail: tm(r.logoutFailed) ?? '' }))
      await agents.reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setRemoving(false)
      setAgentRemove(null)
      setLogoutToo(false)
    }
  }

  const closeSync = (): void => {
    setSyncing(false)
    setSyncTarget(null)
    setAgentSync(null)
  }

  const confirmSync = async (): Promise<void> => {
    if ((!syncTarget && !agentSync) || syncing) return
    setSyncing(true)
    try {
      const r = agentSync ? await window.api.agentAccounts.syncSettings(agentSync.id) : await window.api.accounts.syncSettings(syncTarget!.id)
      if (!r.ok) toast.error(t('account.sync.failed', { detail: tm(r.message ?? null) ?? '' }))
      else if (r.message) toast.info(t(r.message.key, r.message.params))
      else toast.success(t('account.sync.done'))
    } finally {
      closeSync()
    }
  }

  // An agent's settings come from its PC login, as a Claude account's come from the default one
  const syncPreset = agentSync && presetOf(agentSync)
  const pcAccountName =
    agents.settings?.reviewers.find((r) => isPcLogin(r) && presetOf(r) === syncPreset && r.hidden !== true)?.name ??
    t('account.agent.pcLogin', { agent: isAccountPreset(syncPreset) ? DETECTED_NAME[syncPreset] : '' })

  return (
    <div className="settings-accounts">
      <span className="settings-hint">{t('settings.accounts.hint')}</span>
      <ul>
        {accounts.map((a) => {
          const defaultId = defaultIdByProvider[providerOf(a)]
          return (
          <AccountRow
            key={a.id}
            account={a}
            loggedIn={loginMap[a.id]}
            email={emailMap[a.id]}
            isDefault={defaultId === a.id}
            usage={usage[a.configDir]}
            expanded={expandedId === a.id}
            onToggle={() => setExpandedId((cur) => (cur === a.id ? null : a.id))}
          >
            {/* ⤓ needs a source, and that source is this provider's default account. Hidden on the default
                itself (it would be copying onto itself) and when the provider has no default yet, which
                means nothing of that CLI is logged in. */}
            {defaultId !== null && defaultId !== a.id && (
              <SettingsImportButton onClick={() => setSyncTarget(a)} />
            )}
            <button
              className="ghost danger"
              aria-label={t('account.remove.button')}
              title={t('account.remove.button')}
              onClick={() => openRemove(a)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <line x1="4" y1="4" x2="12" y2="12" />
                <line x1="12" y1="4" x2="4" y2="12" />
              </svg>
            </button>
          </AccountRow>
          )
        })}
        {accounts.length + agents.count === 0 && <li className="empty">{t('account.panel.empty')}</li>}
        <AgentAccountRowList
          settings={agents.settings}
          det={agents.det}
          usage={agents.usage}
          now={Date.now()}
          expandedId={expandedId}
          onToggle={(id) => setExpandedId((cur) => (cur === id ? null : id))}
          signIn={agents.signIn}
          onSignIn={onSignIn && ((reg) => onSignIn(reg.id))}
          onSync={setAgentSync}
          onRemove={(reg) => {
            setLogoutToo(false)
            setAgentRemove(reg)
          }}
        />
      </ul>
      {removeTarget && (
        <RemoveAccountConfirm
          label={removeTarget.label}
          removing={removing}
          logout={{ checked: logoutToo, onChange: setLogoutToo }}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => void confirmRemove()}
        />
      )}
      {agentRemove && (
        <RemoveAccountConfirm
          label={agentRemove.name}
          removing={removing}
          logout={
            presetOf(agentRemove) === 'antigravity'
              ? {
                  checked: logoutToo,
                  onChange: setLogoutToo,
                  warning: t(accountDirOf(agentRemove) === null ? 'account.agy.logoutWarningPc' : 'account.agy.logoutWarning')
                }
              : undefined
          }
          note={agentSignOutNote(agentRemove, t)}
          onCancel={() => setAgentRemove(null)}
          onConfirm={() => void confirmAgentRemove()}
        />
      )}
      {(syncTarget || agentSync) && (
        <div className="modal-backdrop" {...backdropProps(() => !syncing && closeSync())}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t('account.sync.title')}</h2>
            <p className="confirm-text">
              {t('account.sync.confirmBody', {
                source: syncTarget
                  ? (accounts.find((a) => a.id === defaultIdByProvider[providerOf(syncTarget)])?.label ?? '')
                  : pcAccountName,
                label: syncTarget?.label ?? agentSync?.name ?? ''
              })}
            </p>
            {/* Both CLIs merge now; codex keeps the account's own trusted folders and hook approvals, so it gets
                its own sentence. An agent's files are its own, and nothing is shared into them. */}
            <p className="confirm-text">
              {syncTarget
                ? t(providerOf(syncTarget) === 'codex' ? 'account.sync.codexMergeNote' : 'account.sync.mergeNote')
                : isAccountPreset(syncPreset) && t(MERGE_NOTE[syncPreset])}
            </p>
            {syncTarget && <p className="confirm-text">{t('account.sync.extensionsNote')}</p>}
            {syncTarget && providerOf(syncTarget) !== 'codex' && <p className="confirm-text">{t('account.sync.pluginsNote')}</p>}
            <p className="warn-text">{t('account.sync.appliesNextSession')}</p>
            <div className="row right">
              <button type="button" disabled={syncing} onClick={closeSync}>
                {t('common.cancel')}
              </button>
              <button
                className="primary"
                type="button"
                disabled={syncing}
                onClick={() => void confirmSync()}
              >
                {syncing ? t('account.sync.confirming') : t('account.sync.confirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

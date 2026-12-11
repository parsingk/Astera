import { useState } from 'react'
import type { Account } from '../../../core/types'
import { providerOf } from '../../../core/providers/meta'
import { useAccountStatus } from '../hooks/useAccountStatus'
import { useAccountUsage } from '../hooks/useAccountUsage'
import { AccountRow } from './AccountRow'
import { AgentAccountRows, type AgentRemoveTarget } from './AgentAccountRows'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { backdropProps } from '../lib/backdrop'

/** The 등록 해제 window a row's × opens, as c102087c drew it: a Claude/Codex account's with its log-out box (`logout`), and a
 *  found Antigravity or OpenCode's (review I2, the person's answer "확인 후 숨기기") the same with the agent's name, and no
 *  log-out box, since Astera signs no agent in or out. The backdrop and 취소 close it unless a removal is under way.
 *  Exported for the tests. */
export function RemoveAccountConfirm({
  label,
  removing,
  logout,
  onCancel,
  onConfirm
}: {
  label: string
  removing: boolean
  logout?: { checked: boolean; onChange: (v: boolean) => void }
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
        {logoutToo && <p className="warn-text">{t('account.remove.logoutWarning')}</p>}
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
export function AccountSettings({ accounts }: { accounts: Account[] }): React.JSX.Element {
  const { t, tm } = useI18n()
  const { loginMap, emailMap, defaultIdByProvider } = useAccountStatus(accounts)
  const usage = useAccountUsage()
  // Which row has its usage detail open — the same one-at-a-time rule as the sidebar panel.
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Account | null>(null)
  const [logoutToo, setLogoutToo] = useState(false)
  const [removing, setRemoving] = useState(false)
  // A found Antigravity or OpenCode whose × was pressed: the row's name and the hide its 등록 해제 confirms
  const [agentRemoveTarget, setAgentRemoveTarget] = useState<AgentRemoveTarget | null>(null)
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

  const confirmSync = async (): Promise<void> => {
    if (!syncTarget || syncing) return
    setSyncing(true)
    try {
      const r = await window.api.accounts.syncSettings(syncTarget.id)
      if (!r.ok) toast.error(t('account.sync.failed', { detail: tm(r.message ?? null) ?? '' }))
      else if (r.message) toast.info(t(r.message.key, r.message.params))
      else toast.success(t('account.sync.done'))
    } finally {
      setSyncing(false)
      setSyncTarget(null)
    }
  }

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
              <button
                className="ghost"
                aria-label={t('account.sync.title')}
                title={t('account.sync.title')}
                onClick={() => setSyncTarget(a)}
              >
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 2v7.5" />
                  <path d="M5 6.5 8 9.5l3-3" />
                  <path d="M3 12.5h10" />
                </svg>
              </button>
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
        {accounts.length === 0 && <li className="empty">{t('account.panel.empty')}</li>}
        <AgentAccountRows expandedId={expandedId} onToggle={(id) => setExpandedId((cur) => (cur === id ? null : id))} onRemove={setAgentRemoveTarget} />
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
      {agentRemoveTarget && (
        <RemoveAccountConfirm
          label={agentRemoveTarget.label}
          removing={false}
          onCancel={() => setAgentRemoveTarget(null)}
          onConfirm={() => {
            agentRemoveTarget.hide()
            setAgentRemoveTarget(null)
          }}
        />
      )}
      {syncTarget && (
        <div className="modal-backdrop" {...backdropProps(() => !syncing && setSyncTarget(null))}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t('account.sync.title')}</h2>
            <p className="confirm-text">
              {t('account.sync.confirmBody', {
                source:
                  accounts.find((a) => a.id === defaultIdByProvider[providerOf(syncTarget)])?.label ??
                  '',
                label: syncTarget.label
              })}
            </p>
            {/* Both CLIs merge now; codex keeps the account's own trusted folders and hook approvals, so it gets
                its own sentence. */}
            {providerOf(syncTarget) === 'codex' ? (
              <p className="confirm-text">{t('account.sync.codexMergeNote')}</p>
            ) : (
              <p className="confirm-text">{t('account.sync.mergeNote')}</p>
            )}
            <p className="confirm-text">{t('account.sync.extensionsNote')}</p>
            {providerOf(syncTarget) !== 'codex' && <p className="confirm-text">{t('account.sync.pluginsNote')}</p>}
            <p className="warn-text">{t('account.sync.appliesNextSession')}</p>
            <div className="row right">
              <button type="button" disabled={syncing} onClick={() => setSyncTarget(null)}>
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

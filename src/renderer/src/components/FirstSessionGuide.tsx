// The empty screen's three steps on a new install: installed agents, signing in at the first session, the first chat.
// The third step is the existing start button drawn below this, so it is only named here.
import type React from 'react'
import { useI18n } from '../i18n/I18nProvider'
import type { GuideAgent } from '../lib/firstSessionGuide'

export function FirstSessionGuide(p: { agents: GuideAgent[]; onOpenAgentList(): void; onOpenAccounts(): void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="settings-section">
      <div className="settings-reviewer-row">
        <strong>{`1. ${t('firstSession.installed')}`}</strong>
        <button onClick={p.onOpenAgentList}>{t('firstSession.agentList')}</button>
      </div>
      {p.agents.map((a) => (
        <div className="settings-reviewer-row" key={a.name}>
          <span>{a.name}</span>
          {a.noAccount && (
            <>
              <span className="settings-hint">{t('agentList.state.no-account')}</span>
              <button onClick={p.onOpenAccounts}>{t('agentList.action.accounts')}</button>
            </>
          )}
        </div>
      ))}
      <div className="settings-reviewer-row">
        <strong>{`2. ${t('firstSession.signIn')}`}</strong>
        <span className="settings-hint">{t('firstSession.signInText')}</span>
      </div>
      <div className="settings-reviewer-row">
        <strong>{`3. ${t('firstSession.firstChat')}`}</strong>
        <span className="settings-hint">{t('firstSession.firstChatText')}</span>
      </div>
    </div>
  )
}

// The empty screen's three steps on a new install: installed agents, signing in at the first session, the first chat.
// The third step is the existing start button drawn below this, so it is only named here. Drawn as the approved mockup
// "A. 정돈" (12-22): one grid of a step number column, the text, and the buttons; each agent a dot (orange when it still
// needs an account, green when it can start), its own mark and its name, with Add account only where one is needed.
// App draws it as soon as the flag reads false, with no agent lines until they arrive, so the start button below does
// not move when they do; each Add account names its agent for a screen reader.
import { Fragment } from 'react'
import type React from 'react'
import { useI18n } from '../i18n/I18nProvider'
import type { GuideAgent } from '../lib/firstSessionGuide'
import { agentMarkOf } from './ProviderBadge'

export function FirstSessionGuide(p: { agents: GuideAgent[]; onOpenAgentList(): void; onOpenAccounts(): void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="first-session-guide">
      <span className="first-session-step">1</span>
      <strong className="first-session-title">{t('firstSession.installed')}</strong>
      <button onClick={p.onOpenAgentList}>{t('firstSession.agentList')}</button>
      {p.agents.map((a) => (
        <Fragment key={a.agentId}>
          <span />
          <span className="first-session-agent">
            <span className={`first-session-dot ${a.noAccount ? 'need' : 'ready'}`} aria-hidden="true" />
            {agentMarkOf(a.agentId, a.native)}
            <span className="first-session-name">{a.name}</span>
          </span>
          {a.noAccount ? (
            <button onClick={p.onOpenAccounts} aria-label={t('firstSession.addAccountFor', { name: a.name })}>
              {t('firstSession.addAccount')}
            </button>
          ) : (
            <span />
          )}
        </Fragment>
      ))}
      <span className="first-session-step next">2</span>
      <strong className="first-session-title next">{t('firstSession.signIn')}</strong>
      <span />
      <span className="first-session-hint">{t('firstSession.signInText')}</span>
      <span className="first-session-step next">3</span>
      <strong className="first-session-title next">{t('firstSession.firstChat')}</strong>
      <span />
    </div>
  )
}

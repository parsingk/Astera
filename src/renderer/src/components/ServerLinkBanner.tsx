import { useI18n } from '../i18n/I18nProvider'
import type { LinkFailure } from '../../../core/remote/linkFailures'

/** A server project's link is down (remote workspace screens design §2.8). `hostOff`: SSH reached the server and its
 *  Astera is off (R3 gap 2); a pairing with full control over SSH may turn it on (`canTurnOn`), anyone else is told what
 *  to run there. Turning it on resumes the workers a restart interrupted, so it happens only when the person presses it.
 *  `disconnected`: this computer disconnected from the server on purpose (remote status design §7.8). The band says that,
 *  grey rather than red, and its one button reconnects (`onReconnect`): neither a ping nor a turn-on is offered.
 *  `refused`: what answered there is not it, or no longer takes this pairing; the band says which and what to do. */
export function ServerLinkBanner({
  name,
  onReconnect,
  disconnected = false,
  refused,
  hostOff = false,
  canTurnOn = false,
  turningOn = false,
  onTurnOn
}: {
  name: string
  onReconnect(): void
  disconnected?: boolean
  refused?: LinkFailure
  hostOff?: boolean
  canTurnOn?: boolean
  turningOn?: boolean
  onTurnOn?(): void
}): React.JSX.Element {
  const { t } = useI18n()
  if (disconnected) {
    return (
      <div className="server-link-banner" role="status">
        <span className="server-dot" aria-hidden="true" />
        <div className="server-link-text">
          <span className="server-link-lost">{t('settings.remote.now.disconnected.band', { name })}</span>
        </div>
        <button type="button" onClick={onReconnect}>{t('settings.remote.now.reconnect')}</button>
      </div>
    )
  }
  return (
    <div className="server-link-banner" role="status">
      <span className="server-dot is-down" aria-hidden="true" />
      <div className="server-link-text">
        <span className="server-link-lost">
          {refused !== undefined ? `${name}: ${t(refused.title)}` : hostOff ? t('workspace.server.link.hostOff', { name }) : t('workspace.server.link.lost', { name })}
        </span>
        {refused === undefined ? (
          <span className="server-link-stale">{hostOff && !canTurnOn ? t('workspace.server.link.hostOffHelp') : t('workspace.server.link.stale')}</span>
        ) : (
          refused.body !== undefined && <span className="server-link-stale">{t(refused.body)}</span>
        )}
      </div>
      {hostOff && canTurnOn && onTurnOn && (
        <button type="button" disabled={turningOn} onClick={onTurnOn}>
          {turningOn ? t('workspace.server.link.turningOn') : t('workspace.server.link.turnOn')}
        </button>
      )}
      <button type="button" onClick={onReconnect}>{t('workspace.server.link.reconnect')}</button>
    </div>
  )
}

import { useI18n } from '../i18n/I18nProvider'

/** A server project's link is down (remote workspace screens design §2.8). `hostOff`: SSH reached the server and its
 *  Astera is off (R3 gap 2); a pairing with full control over SSH may turn it on (`canTurnOn`), anyone else is told what
 *  to run there. Turning it on resumes the workers a restart interrupted, so it happens only when the person presses it. */
export function ServerLinkBanner({
  name,
  onReconnect,
  hostOff = false,
  canTurnOn = false,
  turningOn = false,
  onTurnOn
}: {
  name: string
  onReconnect(): void
  hostOff?: boolean
  canTurnOn?: boolean
  turningOn?: boolean
  onTurnOn?(): void
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="server-link-banner" role="status">
      <span className="server-dot is-down" aria-hidden="true" />
      <div className="server-link-text">
        <span className="server-link-lost">{hostOff ? t('workspace.server.link.hostOff', { name }) : t('workspace.server.link.lost', { name })}</span>
        <span className="server-link-stale">{hostOff && !canTurnOn ? t('workspace.server.link.hostOffHelp') : t('workspace.server.link.stale')}</span>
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

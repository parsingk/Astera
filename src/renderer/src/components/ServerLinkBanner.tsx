// A dropped link to the workspace's server (remote workspace screens design §2.8): what is on screen is the last read,
// edits wait until it is back, and one button asks the Runtime now.
import { useI18n } from '../i18n/I18nProvider'

export function ServerLinkBanner({ name, onReconnect }: { name: string; onReconnect(): void }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="server-link-banner" role="status">
      <span className="server-dot is-down" aria-hidden="true" />
      <div className="server-link-text">
        <span className="server-link-lost">{t('workspace.server.link.lost', { name })}</span>
        <span className="server-link-stale">{t('workspace.server.link.stale')}</span>
      </div>
      <button type="button" onClick={onReconnect}>{t('workspace.server.link.reconnect')}</button>
    </div>
  )
}

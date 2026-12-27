// What a server terminal tab says (server terminal design 1.3, mockup artboard 4): while its link is down, that the shell
// goes on on the server, with a reconnect (or that the server's Astera is off); once its shell ended, how, with a way to
// open a new one in the same project. One line and one action each. A server this computer disconnected from (remote status
// design §7.8) says so by name, with the way back: its shell goes on there too. The console of a run at work on a remote
// has the same line (`run`), in the words its ▶ gives for being off.
import type React from 'react'
import { useI18n } from '../i18n/I18nProvider'
import type { ShellEnd } from '../lib/serverShellTabs'

export type ServerShellBannerState = { kind: 'down'; hostOff: boolean; run?: true } | { kind: 'disconnected'; name: string } | { kind: 'ended'; end: ShellEnd }

export function ServerShellBanner({
  state,
  onReconnect,
  onReopen
}: {
  state: ServerShellBannerState
  onReconnect: () => void
  onReopen: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  if (state.kind === 'disconnected') {
    return (
      <div className="remote-session-banner has-action">
        <span>{t('settings.remote.now.disconnected.band', { name: state.name })}</span>
        <button type="button" onClick={onReconnect}>{t('settings.remote.now.reconnect')}</button>
      </div>
    )
  }
  if (state.kind === 'down') {
    if (state.hostOff) return <div className="remote-session-banner">{t(state.run ? 'serverRun.offline' : 'serverTerminal.hostOff')}</div>
    return (
      <div className="remote-session-banner has-action">
        <span>{t(state.run ? 'serverRun.offline' : 'serverTerminal.down')}</span>
        <button type="button" onClick={onReconnect}>{t('serverTerminal.reconnect')}</button>
      </div>
    )
  }
  const end = state.end
  const line = end.kind === 'gone' ? t('serverTerminal.gone') : end.code === null ? t('serverTerminal.endedNoCode') : t('serverTerminal.ended', { code: end.code })
  return (
    <div className="exit-overlay">
      <p>{line}</p>
      <button type="button" onClick={onReopen}>{t('serverTerminal.reopen')}</button>
    </div>
  )
}

// 로그와 진단 (remote logs and diagnosis design §5.4, §5.6, §5.7): 로그 보기 and 진단 파일 저장, as a block in a remote's detail and,
// while its Astera is off, as two buttons on its row. What they open is held apart from both (`RemoteDiagnosticsWindows`):
// the block goes when the remote stops answering, and that is no time to close its log.
import { sizeText } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import { RemoteDiagnoseDialog } from './RemoteDiagnoseDialog'
import { RemoteLogsDialog } from './RemoteLogsDialog'
import { RemoteNowAction } from './RemoteNowAction'

export type RemoteDiagnosticsOpen = { what: 'logs' | 'diagnose'; runtimeId: string; name: string }

export function RemoteDiagnostics(p: {
  place: 'detail' | 'row'
  /** What the logs take, where the remote said it. */
  bytes: number | null
  onOpen(what: RemoteDiagnosticsOpen['what']): void
}): React.JSX.Element {
  const { t } = useI18n()
  if (p.place === 'row')
    return (
      <>
        <button className="settings-gen-refresh" onClick={() => p.onOpen('logs')}>
          {t('settings.remote.logs.open')}
        </button>{' '}
        <button className="settings-gen-refresh" onClick={() => p.onOpen('diagnose')}>
          {t('settings.remote.diagnose.save')}
        </button>{' '}
      </>
    )
  return (
    <div className="remote-now-block">
      <div className="remote-now-head">
        <h3 className="remote-now-title">{t('settings.remote.logs.title')}</h3>
        {p.bytes !== null && <span className="remote-now-sub">{t('settings.remote.logs.size', { size: sizeText(p.bytes) })}</span>}
      </div>
      <RemoteNowAction label={t('settings.remote.logs.open')} line={t('settings.remote.logs.openLine')} disabled={false} onClick={() => p.onOpen('logs')} />
      <RemoteNowAction label={t('settings.remote.diagnose.save')} line={t('settings.remote.diagnose.saveLine')} disabled={false} onClick={() => p.onOpen('diagnose')} />
    </div>
  )
}

export function RemoteDiagnosticsWindows(p: { open: RemoteDiagnosticsOpen; /** The remote's Astera is off. */ off: boolean; onClose(): void }): React.JSX.Element {
  const { t } = useI18n()
  const { open } = p
  if (open.what === 'logs') return <RemoteLogsDialog runtimeId={open.runtimeId} name={open.name} off={p.off} onClose={p.onClose} />
  return (
    <RemoteDiagnoseDialog
      name={open.name}
      onClose={p.onClose}
      onSave={(o) => {
        p.onClose()
        // The dialog that asks where is main's, and how it goes is the download row under the remote
        window.api.remote.saveDiagnostics(open.runtimeId, o).catch(() => toast.error(t('workspace.server.download.failed')))
      }}
    />
  )
}

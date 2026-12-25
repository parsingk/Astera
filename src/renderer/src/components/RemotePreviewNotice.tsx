import { useI18n } from '../i18n/I18nProvider'
import type { PreviewFailure } from '../../../core/types'
import { remoteChip, remoteChipTitle, remoteViewOf, type RemoteView } from '../lib/remotePreview'
import type { RemoteTabPart } from './WorkbenchTabs'

/** The chip at the left of a remote preview tab's address field (remote preview design §7.5): the Runtime's name in
 *  the look a remote file tab's chip has, so the address beside it, which is this computer's, is never read as a
 *  program of this computer. Its tooltip names the remote address, or says the port moved. */
export function RemotePreviewChip({ remote }: { remote: RemoteTabPart }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <span className="tab-server bp-remote-chip" title={remoteChipTitle(remote, t)}>
      {remoteChip(remote).label}
    </span>
  )
}

/** What a remote preview tab says over or in place of its page (remote preview design §7.6), drawn from the one rule
 *  (lib/remotePreview.ts remoteViewOf). A drop while a page is showing is a band over it, so the page stays readable;
 *  everything else stands where the page would. `onReload` loads the page again; `onRetryForward` asks for the
 *  forward again, which is what a dropped, blocked or failed one needs: a reload would meet the same closed tunnel.
 *  A dropped one is being started again by itself; its Retry starts it now, without waiting its turn. */
export function RemotePreviewNotice({
  view,
  port,
  onReload,
  onRetryForward
}: {
  view: RemoteView
  port: number
  onReload(): void
  onRetryForward(): void
}): React.JSX.Element | null {
  const { t } = useI18n()
  if (view === null) return null
  if (view.kind === 'dropped' && view.overPage)
    return (
      <div className="bp-remote-band">
        <span role="status">{t('preview.remote.dropped')}</span>
        <button type="button" onClick={onRetryForward}>
          {t('preview.error.retry')}
        </button>
      </div>
    )
  return (
    <div className="bp-overlay">
      {view.kind === 'connecting' && (
        <>
          <span className="bp-spinner" />
          <div>{t('preview.remote.connecting')}</div>
        </>
      )}
      {view.kind === 'waiting' && (
        <>
          <span className="bp-spinner" />
          <div>{t('preview.remote.waiting', { port })}</div>
        </>
      )}
      {view.kind === 'dropped' && (
        <>
          <span className="bp-spinner" />
          <div>{t('preview.remote.dropped')}</div>
          <button type="button" onClick={onRetryForward}>
            {t('preview.error.retry')}
          </button>
        </>
      )}
      {view.kind === 'empty' && (
        <>
          <div>{t('preview.remote.empty', { port })}</div>
          <button type="button" onClick={onReload}>
            {t('preview.error.retry')}
          </button>
        </>
      )}
      {view.kind === 'blocked' && (
        <>
          <div>{t('settings.remote.connect.fail.ssh-forwarding-refused.title')}</div>
          <div className="bp-remote-hint">{t('preview.remote.blockedHint')}</div>
          <button type="button" onClick={onRetryForward}>
            {t('preview.error.retry')}
          </button>
        </>
      )}
      {/* failed: the reason's own title, and Retry only where another try can change it */}
      {view.kind === 'failed' && (
        <>
          <div>{t(view.titleKey)}</div>
          {view.retry && (
            <button type="button" onClick={onRetryForward}>
              {t('preview.error.retry')}
            </button>
          )}
        </>
      )}
    </div>
  )
}

/** A remote preview tab that has no forward yet (remote preview design §7.5, §7.8): a restored tab the person just
 *  selected, or one main refused. It names its Runtime and its address and has no page at all: no guest is made
 *  for it, so nothing of it can load this computer's port of the same number. */
export function RemotePreviewPending({
  remote,
  url,
  failure,
  onRetry
}: {
  remote: RemoteTabPart
  url: string
  /** Main's refusal, when it refused. */
  failure?: PreviewFailure
  onRetry(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const view = remoteViewOf({ state: failure ? { kind: 'failed', reason: failure } : undefined, loadFailed: false, pageShown: false, pending: false, gaveUp: false })
  return (
    <div className="bp-host">
      <div className="bp-toolbar">
        <RemotePreviewChip remote={remote} />
        <input className="bp-address" readOnly value={url} spellCheck={false} aria-label={t('preview.toolbar.address')} />
      </div>
      <div className="bp-stage">
        <RemotePreviewNotice view={view} port={remote.port} onReload={onRetry} onRetryForward={onRetry} />
      </div>
    </div>
  )
}

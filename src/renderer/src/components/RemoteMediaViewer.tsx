// A remote video's or image's viewer tab (remote render and outputs design §7.2): the one media viewer, given a file of
// a paired Runtime's project. This puts around it what only a remote file has: the Runtime's link, whose drop the
// viewer says in a band, the facts the remote's ffprobe reads, and the download a remote file is taken out by.
import { useCallback, useMemo, useRef, useState } from 'react'
import type { RemoteFileTarget } from '../../../core/panes/tabId'
import type { MediaFacts } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'
import { probeFactsOf, remoteMediaSource } from '../lib/mediaSource'
import { remoteCall } from '../lib/remoteSessions'
import { useServerLink } from '../lib/serverLinks'
import { MediaViewer } from './MediaViewer'
import { startServerDownload } from './ServerDownloads'

/** `canProbe`: the Runtime's hello names `remote.media-probe`. Without it nothing is asked, and the bar shows what the
 *  player itself reports (length and resolution, no codec). */
export function RemoteMediaViewer({
  target,
  runtimeName,
  canProbe,
  active,
  nonce
}: {
  target: RemoteFileTarget
  runtimeName: string
  canProbe: boolean
  active: boolean
  nonce: number
}): React.JSX.Element {
  const { t } = useI18n()
  const link = useServerLink(target.runtimeId)
  const source = useMemo(() => remoteMediaSource(target), [target.runtimeId, target.projectId, target.path])
  const [facts, setFacts] = useState<MediaFacts | null>(null)
  const askedRef = useRef(0)
  // Each version the viewer loads is asked about once: the facts of the file before are not this one's
  const onLoaded = useCallback((): void => {
    const asked = ++askedRef.current
    setFacts(null)
    if (!canProbe) return
    void remoteCall(target.runtimeId, 'media-probe', { root: target.projectId, path: target.path }).then(
      (r) => {
        if (asked === askedRef.current) setFacts(probeFactsOf(r))
      },
      () => {}
    )
  }, [canProbe, target.runtimeId, target.projectId, target.path])
  return (
    <MediaViewer
      source={source}
      active={active}
      nonce={nonce}
      onLoaded={onLoaded}
      remote={{
        chip: { label: runtimeName, title: runtimeName },
        linkDown: link.down,
        facts,
        onDownload: () => void startServerDownload(target, target.path, t('workspace.server.download.failed'))
      }}
    />
  )
}

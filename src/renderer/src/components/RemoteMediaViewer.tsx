// A remote video's or image's viewer tab (remote render and outputs design §7.2): the one media viewer, given a file of
// a paired Runtime's project. This puts around it what only a remote file has: the Runtime's link, whose drop the
// viewer says in a band, the facts the remote's ffprobe reads, and the download a remote file is taken out by.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RemoteFileTarget, TaskFileTarget } from '../../../core/panes/tabId'
import type { MediaFacts } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'
import { probeDropped, probeDue, probeFactsOf, remoteMediaSource, taskMediaSource, type ProbeAsk } from '../lib/mediaSource'
import { remoteCall } from '../lib/remoteSessions'
import { useServerLink } from '../lib/serverLinks'
import { MediaViewer } from './MediaViewer'
import { startServerDownload, startTaskDownload } from './ServerDownloads'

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
  // How many versions the viewer has loaded: the facts of the file before are not this one's
  const [version, setVersion] = useState(0)
  const askRef = useRef<ProbeAsk | null>(null)
  const onLoaded = useCallback((): void => {
    setFacts(null)
    setVersion((n) => n + 1)
  }, [])
  // Each loaded version is asked about once, when the Runtime has the command and its link is up (probeDue): at the
  // load, or later when the command appears or the link is back after a call it dropped
  useEffect(() => {
    if (!probeDue(askRef.current, { version, canProbe, linkDown: link.down })) return
    const ask: ProbeAsk = { version, state: 'asking' }
    askRef.current = ask
    void remoteCall(target.runtimeId, 'media-probe', { root: target.projectId, path: target.path })
      .catch(() => 'failed' as const)
      .then((r) => {
        // A newer version, or a newer ask of this one, took its place: a late answer is dropped
        if (askRef.current !== ask) return
        if (probeDropped(r)) {
          ask.state = 'failed'
          return
        }
        ask.state = 'answered'
        setFacts(probeFactsOf(r))
      })
  }, [version, canProbe, link.down, target.runtimeId, target.projectId, target.path])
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

/** A Task's video or image on another computer (mobile outputs design §6). Whether that computer can be reached is what
 *  the viewer's own last look at the file says: a Run of this computer asks through its Host, whose links are not the
 *  app's. */
export function TaskMediaViewer({ target, runtimeName, active, nonce }: { target: TaskFileTarget; runtimeName: string; active: boolean; nonce: number }): React.JSX.Element {
  const { t } = useI18n()
  const [linkDown, setLinkDown] = useState(false)
  const source = useMemo(() => {
    const s = taskMediaSource(target)
    return { ...s, stat: () => s.stat().then((look) => (setLinkDown(look === 'unknown'), look)) }
  }, [target.runtimeId, target.computer, target.taskId, target.file])
  return (
    <MediaViewer
      source={source}
      active={active}
      nonce={nonce}
      remote={{
        chip: { label: runtimeName, title: runtimeName },
        linkDown,
        facts: null,
        onDownload: () => void startTaskDownload(target, t('workspace.server.download.failed'))
      }}
    />
  )
}

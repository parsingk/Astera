// The media viewer tab: a video an agent rendered or an image it made, played or shown where the
// session is, instead of in File Explorer. A file of this computer comes through astera-media://file
// (main/media/protocol.ts), which serves only files a link resolved for (main/media/allowlist.ts); a
// file of a paired Runtime's project comes through astera-media://remote (main/media/
// remoteProtocol.ts), read over its link a piece at a time. Both with Range, so the <video> can seek.
// The bar names the file and its folder; for a local file it offers the two ways out of the app, for
// a remote one its Runtime, its facts and a download (remote render and outputs design §7.2).
import { useEffect, useRef, useState } from 'react'
import { lookStep, mediaKindOf, mediaVersion, outageStep, resumeAt, type MediaLook, type MediaStat, type OutageState, type ReloadState } from '../../../core/files/media'
import { factsLine, type MediaFacts } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'
import { toast } from '../lib/toast'
import type { MediaSource } from '../lib/mediaSource'

/** How often a viewer on screen re-reads the file's stat. An agent rewriting a clip while the person
 *  watches it in a split is the case this is for; one stat every few seconds is nothing next to a
 *  video decode, and it stops the moment the viewer is hidden. */
const POLL_MS = 3000

/** What a remote file's bar and stage add (remote render and outputs design §7.2). */
export interface RemoteMediaBar {
  /** The Runtime's name, as a remote file tab's chip shows it. */
  chip: { label: string; title: string }
  /** The Runtime's link is down: a band says so and the stage is dimmed; what is on it stays. */
  linkDown: boolean
  /** What the remote's ffprobe read; null (or empty) when it has none or has not answered. */
  facts: MediaFacts | null
  onDownload(): void
}

/** The viewer stays mounted for its tab's life (PaneGrid keeps one slot per media tab, hidden while
 *  inactive), so a video keeps its element and its place across tab switches. `active` is whether it
 *  is on screen: turning false pauses the video, so a hidden tab makes no sound.
 *
 *  A file regenerated under the same name reloads. The stat is re-read on mount, when the tab comes
 *  back on screen, when the window regains focus, when the person clicks a link to the same file
 *  again (`nonce`, bumped by App's openMedia), and every POLL_MS while on screen. A new mtime or
 *  size is loaded once two checks in a row agree on it (reloadStep) — a clip rewritten in place is
 *  not shown half-written — and then gives the URL a new version, so the element loads the new
 *  bytes instead of the cached ones; the play position is carried over when the new file still runs
 *  that long. Every trigger goes through the same rule, so a second click on a link to a file that
 *  just changed reloads on the next check, about POLL_MS later.
 *
 *  `source` is where the file is (lib/mediaSource.ts): a new object on every draw, so the viewer
 *  follows it by its `key`. `onLoaded` is told each stat the viewer loads, the first and every
 *  reload. `remote` is given for a file of a paired Runtime: a look its Runtime could not answer
 *  changes nothing (lookStep), and an element that fails while the link is down is not called
 *  broken but loaded again when the link is back (outageStep). */
export function MediaViewer({
  source,
  active,
  nonce,
  remote,
  onLoaded
}: {
  source: MediaSource
  active: boolean
  nonce: number
  remote?: RemoteMediaBar
  onLoaded?: (stat: MediaStat) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const kind = mediaKindOf(source.path)
  // undefined while the first stat is in flight, null when the file cannot be opened
  const [stat, setStat] = useState<MediaStat | null | undefined>(undefined)
  // The element itself failed (a codec Chromium cannot play, a truncated file) — distinct from a
  // stat failure, but said the same way: the person can still open it in the default app.
  const [broken, setBroken] = useState(false)
  // Past zero after an outage the element did not survive: the same version under a new address
  const [retry, setRetry] = useState(0)
  // What the element itself reported once it had it: the length and size of the picture
  const [seen, setSeen] = useState<MediaFacts | null>(null)
  // What is loaded, what change is waiting for a second look, and the newest answer applied
  // (reloadStep in core/files/media.ts has the rules)
  const reloadRef = useRef<ReloadState>({ loaded: undefined, pending: undefined, lastSeq: 0 })
  const outageRef = useRef<OutageState>({ down: false, errored: false })
  const seqRef = useRef(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  // Where the old element was when a reload replaced it, applied once the new one knows its duration.
  // Taken from the element that was on screen through the whole rewrite — a change is not loaded until
  // it is stable, so no half-written clip ever stands in between — and kept across a "gone" spell, so
  // a file deleted and written again still resumes where it was.
  const resumeRef = useRef<{ time: number; playing: boolean } | null>(null)

  const activeRef = useRef(active)
  activeRef.current = active
  const sourceRef = useRef(source)
  sourceRef.current = source
  const onLoadedRef = useRef(onLoaded)
  onLoadedRef.current = onLoaded
  const checkRef = useRef<() => void>(() => {})
  checkRef.current = () => {
    const seq = ++seqRef.current
    const apply = (look: MediaLook): void => {
      const r = lookStep(reloadRef.current, seq, look)
      reloadRef.current = r.state
      if (r.action === 'none' || look === 'unknown') return
      const v = videoRef.current
      if (v) resumeRef.current = { time: v.currentTime, playing: !v.paused }
      if (r.action === 'gone' || look === null) {
        setStat(null)
        return
      }
      outageRef.current = outageStep(outageRef.current, 'loaded').state
      setBroken(false)
      setStat(look)
      setSeen(null)
      onLoadedRef.current?.(look)
    }
    void sourceRef.current.stat().then(apply, () => apply(null))
  }

  // Mount, a second click on the same link, and coming back on screen. A second open of a file whose element gave up
  // is the person asking for it again: the same version is loaded anew (outageStep), as nothing else would
  const nonceRef = useRef(nonce)
  useEffect(() => {
    if (nonceRef.current !== nonce) {
      nonceRef.current = nonce
      const r = outageStep(outageRef.current, 'reopen')
      outageRef.current = r.state
      if (r.retry) {
        setBroken(false)
        setRetry((n) => n + 1)
      }
    }
    if (active) checkRef.current()
  }, [source.key, nonce, active])

  // On screen: poll, and re-check when the window comes back to the front. Hidden: pause and stop.
  useEffect(() => {
    if (!active) {
      videoRef.current?.pause()
      return
    }
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') checkRef.current()
    }, POLL_MS)
    const onFocus = (): void => checkRef.current()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [active])

  // The Runtime's link going down and coming back (a local file's never does). Down: an error shown
  // before anything said so is the outage's, and the band says it. Back up: one look at once, and an
  // element that gave up is loaded again where it was, whether or not its error was shown
  // (outageStep). At mount the link is only said to be up, and the mount's own look is the one made.
  const linkDown = remote?.linkDown === true
  useEffect(() => {
    const r = outageStep(outageRef.current, linkDown ? 'down' : 'up')
    outageRef.current = r.state
    if (linkDown) {
      setBroken(false)
      return
    }
    if (r.retry) {
      setBroken(false)
      setRetry((n) => n + 1)
    }
    if (r.look && activeRef.current) checkRef.current()
  }, [linkDown])

  // The element failed. With the link up that is said; with it down it is the stream giving up, kept
  // quietly until the link is back. Either way where it was is kept, so the next load (the file
  // written again, or the retry) goes on from there.
  const onMediaError = (el: HTMLVideoElement | HTMLImageElement): void => {
    if (el instanceof HTMLVideoElement && resumeRef.current === null) resumeRef.current = { time: el.currentTime, playing: !el.paused && !el.ended }
    const r = outageStep(outageRef.current, 'error')
    outageRef.current = r.state
    if (r.broken) setBroken(true)
  }

  const name = source.title || t('media.tab.untitled')
  // Our own words rather than the rejection's: an IPC error arrives wrapped in "Error invoking remote
  // method ...", which tells the person nothing they can act on
  const fail = (): void => {
    toast.error(t('media.error.cannotOpen'))
  }
  const src = stat ? source.url(mediaVersion(stat), retry) : null
  // The remote's ffprobe when it answered with anything, else what the element reported; the size from the stat
  const probed = remote?.facts && Object.keys(remote.facts).length > 0 ? remote.facts : seen
  const positive = (n: number): boolean => Number.isFinite(n) && n > 0

  return (
    <div className="media-viewer">
      <div className="media-viewer-bar">
        {remote && (
          <span className="tab-server media-viewer-chip" title={remote.chip.title}>
            {remote.chip.label}
          </span>
        )}
        <span className="media-viewer-title" title={source.path}>
          {name}
        </span>
        <span className="media-viewer-folder" title={source.folder}>
          {source.folder}
        </span>
        {remote ? (
          <>
            <span className="media-viewer-facts">{kind === null ? '' : factsLine({ kind, size: stat?.size, facts: probed })}</span>
            <button type="button" className="media-viewer-btn" onClick={remote.onDownload}>
              {t('workspace.server.download.start')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="media-viewer-btn" onClick={() => window.api.media.openExternal(source.path).catch(fail)}>
              {t('media.action.openExternal')}
            </button>
            <button type="button" className="media-viewer-btn" onClick={() => window.api.media.reveal(source.path).catch(fail)}>
              {t('media.action.reveal')}
            </button>
          </>
        )}
      </div>
      {linkDown && (
        <div className="media-viewer-band" role="status">
          {t('preview.remote.dropped')}
        </div>
      )}
      <div className={linkDown ? 'media-viewer-stage dim' : 'media-viewer-stage'}>
        {stat === null || broken || kind === null ? (
          <div className="media-viewer-empty">{t('media.error.cannotOpen')}</div>
        ) : src === null ? null : kind === 'video' ? (
          // key: a new version is a new element, so playback starts clean rather than seeking a
          // half-loaded old stream; the old position is carried over on loadedmetadata
          <video
            key={src}
            ref={videoRef}
            className="media-viewer-media"
            src={src}
            controls
            onLoadedMetadata={(e) => {
              const el = e.currentTarget
              setSeen({
                ...(positive(el.duration) ? { durationMs: Math.round(el.duration * 1000) } : {}),
                ...(positive(el.videoWidth) && positive(el.videoHeight) ? { width: el.videoWidth, height: el.videoHeight } : {})
              })
              const r = resumeRef.current
              resumeRef.current = null
              if (!r) return
              el.currentTime = resumeAt(r.time, el.duration)
              if (r.playing && activeRef.current) void el.play().catch(() => {})
            }}
            onError={(e) => onMediaError(e.currentTarget)}
          />
        ) : (
          <img
            key={src}
            className="media-viewer-media"
            src={src}
            alt={name}
            draggable={false}
            onLoad={(e) => {
              const el = e.currentTarget
              if (positive(el.naturalWidth) && positive(el.naturalHeight)) setSeen({ width: el.naturalWidth, height: el.naturalHeight })
            }}
            onError={(e) => onMediaError(e.currentTarget)}
          />
        )}
      </div>
    </div>
  )
}

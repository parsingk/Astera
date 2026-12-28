import { useEffect, useRef } from 'react'
import type { RunStatus } from '../../../core/types'
import { labelRuns } from '../../../core/run/instances'
import { formatRunDuration } from '../../../core/run/duration'
import { useI18n } from '../i18n/I18nProvider'
import { Globe, X } from 'lucide-react'
import { wheelShift } from './tabStrip'

/** The tab strip above the console: one tab per run of the current project, in seat order — state dot,
 *  label (repeats of a configuration are numbered by labelRuns), exit code once finished, the Validation
 *  tag, and ✕ on a finished run (a live run is stopped from the rail, not closed). At the right end, the
 *  selected run's command and its duration; `now` is BottomPanel's one-second clock. With no runs the
 *  strip carries the "press ▶" line. */
export function RunTabStrip({
  runs,
  selectedId,
  now,
  onSelect,
  onDismiss,
  onOpenPreview,
  byOther,
  actionsOff
}: {
  runs: RunStatus[]
  selectedId: string | null
  now: number
  onSelect: (runId: string) => void
  onDismiss: (runId: string) => void
  /** Open a running server's page in a preview tab. Offered only on runs that printed an address. */
  onOpenPreview: (url: string) => void
  /** A server project's run another computer started (server runs design §5.8): its tab carries a small mark. */
  byOther?: (runId: string) => boolean
  /** The line saying why a server run's ✕ is off (a read-only pairing, the server out of reach); null or absent, on. */
  actionsOff?: string | null
}): React.JSX.Element {
  const { t } = useI18n()
  // The strip scrolls sideways with no scrollbar shown: the shown run's tab is brought into sight when the console moves
  // to it, and a mouse wheel scrolls it sideways, as the editor tabs do
  const tabsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabsRef.current?.querySelector(':scope > .run-tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selectedId, runs.length])
  const empty = runs.length === 0
  // Not React's onWheel: React adds wheel as passive, where preventDefault is not heard
  useEffect(() => {
    const strip = tabsRef.current
    if (!strip) return
    const onWheel = (e: WheelEvent): void => {
      const shift = wheelShift(e.deltaX, e.deltaY, strip.scrollWidth > strip.clientWidth)
      if (shift === null) return
      e.preventDefault()
      strip.scrollLeft += shift
    }
    strip.addEventListener('wheel', onWheel, { passive: false })
    return () => strip.removeEventListener('wheel', onWheel)
  }, [empty])
  if (runs.length === 0) return <div className="run-tabstrip run-tabstrip-empty" role="note" aria-label={t('run.panel.tab')}>{t('run.panel.empty')}</div>
  const labels = new Map(labelRuns(runs).map((l) => [l.runId, l.label]))
  const selected = runs.find((r) => r.runId === selectedId) ?? null
  // A tab holds a button, so it is a span with role=tab (no button inside a button) — the same reason
  // the bottom tabs are spans. Enter/Space select; a key from the nested ✕ is left to that button.
  const tabKeyDown =
    (runId: string) =>
    (e: React.KeyboardEvent): void => {
      if (e.target !== e.currentTarget) return
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onSelect(runId)
    }
  return (
    <div className="run-tabstrip">
      <div ref={tabsRef} className="run-tabs" role="tablist" aria-label={t('run.panel.tab')}>
        {runs.map((r) => (
          <span
            key={r.runId}
            role="tab"
            aria-selected={r.runId === selectedId}
            tabIndex={0}
            className={`run-tab${r.runId === selectedId ? ' on' : ''}`}
            onClick={() => onSelect(r.runId)}
            onKeyDown={tabKeyDown(r.runId)}
          >
            <span className={`run-tab-dot ${r.status}`} title={r.status === 'stopping' ? t('run.panel.stopping') : undefined} />
            <span className="run-tab-label">{labels.get(r.runId)}</span>
            {byOther?.(r.runId) === true && <span className="run-tag run-tag-other">{t('serverRun.byOther')}</span>}
            {r.validation === true && (
              <span className="run-tag" title={t('run.validation.tag')}>
                {t('run.validation.tag')}
              </span>
            )}
            {r.status === 'running' && r.detectedUrl !== undefined && (
              // The one place the preview is offered without knowing it exists: the address the run
              // printed, one click from the tab the user is already looking at after pressing ▶.
              <button
                type="button"
                className="run-tab-preview"
                title={t('run.panel.openPreview', { url: r.detectedUrl })}
                aria-label={t('run.panel.openPreview', { url: r.detectedUrl })}
                onClick={(e) => {
                  e.stopPropagation() // opening the preview must not also change the selected run
                  onOpenPreview(r.detectedUrl as string)
                }}
              >
                <Globe size={11} />
              </button>
            )}
            {r.status === 'exited' && (
              <span className={`run-tab-exit${r.exitCode === 0 ? '' : ' fail'}`}>
                {t('run.panel.exitCode', { code: r.exitCode ?? '?' })}
              </span>
            )}
            {r.status === 'exited' && (
              <button
                type="button"
                className="run-tab-close"
                title={actionsOff ?? t('run.panel.close')}
                aria-label={t('run.panel.close')}
                disabled={!!actionsOff}
                onClick={(e) => {
                  e.stopPropagation() // keeps close from also selecting the tab
                  onDismiss(r.runId)
                }}
              >
                <X size={10} />
              </button>
            )}
          </span>
        ))}
      </div>
      {selected && (
        <span className="run-tabstrip-meta">
          <span className="run-tabstrip-cmd" title={selected.command}>{selected.command}</span>
          <span className="run-tabstrip-time">{formatRunDuration(selected, now)}</span>
        </span>
      )}
    </div>
  )
}

import type { RunStatus } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { ChevronsDown, Eraser, MessageSquareShare, RotateCw, Search, Square } from 'lucide-react'

/** The vertical tool rail on the console's left, acting on the selected run: rerun · stop, then
 *  scroll-to-end · clear, then find, then send to an agent (spec W4: the selection, or the end of the log, through the
 *  context preview). Rerun starts the run's configuration again (main decides whether
 *  that restarts a live instance or adds one — the same call the toolbar's ▶ makes); stop is enabled
 *  only while the run is running. Everything is disabled with no run selected. */
export function RunToolRail({
  run,
  rerunGone,
  findOpen,
  onRerun,
  onStop,
  onScrollToEnd,
  onClear,
  onToggleFind,
  onSendToAgent,
  actionsOff
}: {
  run: RunStatus | null
  /** The run's configuration was deleted since it started: ↻ has nowhere to go, so it is disabled with
   *  the reason as its tooltip. Before this, run.start failed with NO_CONFIG behind a button that
   *  appeared to do nothing. */
  rerunGone: boolean
  findOpen: boolean
  onRerun: (configId: string) => void
  onStop: (runId: string) => void
  onScrollToEnd: () => void
  onClear: () => void
  onToggleFind: () => void
  /** Omitted while sending to an agent is turned off in Settings > General (Phase 1 gate): no button then. */
  onSendToAgent?: (runId: string) => void
  /** The line saying why ↻ and stop are off for a server run (a read-only pairing, the server out of reach, server
   *  runs design §5.8); reading the console stays on. Null or absent, on. */
  actionsOff?: string | null
}): React.JSX.Element {
  const { t } = useI18n()
  const none = run === null
  return (
    <div className="run-rail" role="toolbar" aria-orientation="vertical" aria-label={t('run.panel.tab')}>
      <button
        type="button"
        className="run-rail-btn rerun"
        title={actionsOff ? actionsOff : rerunGone ? t('run.rail.rerunGone') : t('run.action.rerun')}
        aria-label={t('run.action.rerun')}
        disabled={none || rerunGone || !!actionsOff}
        onClick={() => run && onRerun(run.configId)}
      >
        <RotateCw size={14} />
      </button>
      <button type="button" className="run-rail-btn stop" title={actionsOff ?? t('run.action.stop')} aria-label={t('run.action.stop')} disabled={run?.status !== 'running' || !!actionsOff} onClick={() => run && onStop(run.runId)}>
        <Square size={12} fill="currentColor" strokeWidth={0} />
      </button>
      <span className="run-rail-sep" />
      <button type="button" className="run-rail-btn" title={t('run.rail.scrollToEnd')} aria-label={t('run.rail.scrollToEnd')} disabled={none} onClick={onScrollToEnd}>
        <ChevronsDown size={14} />
      </button>
      <button type="button" className="run-rail-btn" title={t('run.panel.clear')} aria-label={t('run.panel.clear')} disabled={none} onClick={onClear}>
        <Eraser size={14} />
      </button>
      <span className="run-rail-sep" />
      <button type="button" className={`run-rail-btn${findOpen ? ' on' : ''}`} title={t('run.rail.find')} aria-label={t('run.rail.find')} aria-pressed={findOpen} disabled={none} onClick={onToggleFind}>
        <Search size={14} />
      </button>
      {onSendToAgent && (
        <button type="button" className="run-rail-btn" title={t('context.run.send')} aria-label={t('context.run.send')} disabled={none} onClick={() => run && onSendToAgent(run.runId)}>
          <MessageSquareShare size={14} />
        </button>
      )}
    </div>
  )
}

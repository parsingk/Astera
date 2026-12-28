// In a Run's detail, a chosen Task's computer (several-remotes design §17): which it is and the agent there, and, while it
// does not answer, what happens by itself and the way to start the Task over on another one.
import type { JobTask } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import type { Translate } from './checkText'
import { agentOn, computerName, lostNotice } from './computerText'

export function LostTaskNotice({
  task,
  nowMs,
  onMove,
  disabledReason
}: {
  task: JobTask
  nowMs: number
  /** Absent: no button, for a Run of a paired Runtime, whose Tasks are moved there. */
  onMove?: () => void
  disabledReason?: string
}): React.JSX.Element | null {
  const { t } = useI18n()
  const notice = lostNotice(task.computer, nowMs, t as Translate)
  if (!notice) return null
  return (
    <div className="detail-lost" role="status">
      <span>
        {notice.text}
        {notice.seen !== undefined && <span className="detail-lost-seen"> {notice.seen}</span>}
      </span>
      {onMove && (
        <button disabled={disabledReason !== undefined} title={disabledReason} onClick={onMove}>
          {t('jobs.remote.move')}
        </button>
      )}
    </div>
  )
}

/** Its computer and the agent there, beside the title of the chosen Task. */
export function TaskComputerChips({ task }: { task: JobTask }): React.JSX.Element | null {
  const { t } = useI18n()
  if (!task.computer) return null
  const agent = agentOn(task.computer)
  return (
    <>
      <span className="detail-chip">{computerName(task.computer, t as Translate)}</span>
      {agent !== undefined && <span className="detail-chip">{agent}</span>}
    </>
  )
}

// The computers a Job's Tasks may run on, changed after it was made (several-remotes design §17): the field its own window has,
// filled with the ones it has. One that still has Tasks of the Job to run stays, and is named.
import { useRef, useState } from 'react'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { HERE, useJobComputers } from '../lib/jobComputers'
import { formFailure, type OrchDoor } from '../lib/orchDoor'
import { ComputersField } from './ComputersField'
import { TaskComputersRefused } from './TaskComputerField'

export function JobComputersDialog({ door, jobId, onClose }: { door: OrchDoor; jobId: string; onClose(): void }): React.JSX.Element {
  const { t } = useI18n()
  const computers = useJobComputers(door, { job: jobId })
  const has = computers === null ? [] : [...(computers.here ? [HERE] : []), ...computers.rows.filter((r) => r.chosen).map((r) => r.runtimeId)]
  const [changed, setChanged] = useState<string[] | null>(null)
  const picked = changed ?? has
  const same = picked.length === has.length && picked.every((id) => has.includes(id))
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; lock: boolean } | null>(null)

  const save = async (): Promise<void> => {
    if (picked.length === 0 || same || busy) return
    setBusy(true)
    setFailure(null)
    try {
      const reply = await door.command('jobs-computers', { job: jobId, set: picked.join(',') })
      if (reply.status === 200) return onClose()
      const kept = (reply.body as { computer?: unknown } | null)?.computer
      setFailure(
        typeof kept === 'string'
          ? { message: t('jobs.computers.inUse', { name: computers?.rows.find((r) => r.runtimeId === kept)?.name ?? t('jobs.runtime.local') }), lock: false }
          : formFailure(reply, t as never, 'jobs.node.failed', { reason: true })
      )
    } catch {
      setFailure({ message: t('jobs.node.failed'), lock: false })
    }
    setBusy(false)
  }

  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.row.right button'), onClose })
  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-label={t('jobs.computers.title')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        {computers === null ? (
          <p className="modal-hint job-computer-reading">
            <span className="loading-spinner small" aria-hidden="true" />
            {t('jobs.computers.reading')}
          </p>
        ) : computers.refused ? (
          <TaskComputersRefused reply={computers.refused} />
        ) : (
          <ComputersField computers={computers} picked={picked} onPick={setChanged} />
        )}
        {failure && <p className="warn-text">{failure.message}</p>}
        <div className="row right">
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="primary" disabled={busy || failure?.lock === true || same || picked.length === 0} onClick={() => void save()}>
            {t('jobs.computers.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

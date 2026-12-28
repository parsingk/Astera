// The question before a Task is started over on another computer of its Job (several-remotes design §12, §17): what that means
// for the work so far, then the computer, and who works it and what checks it there. The checks it had are filled in where the
// new computer has them by name; one it has not is said, for the person to pick another in its place or go without.
import { useEffect, useRef, useState } from 'react'
import type { Account, JobTask } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { HERE, accountsOn, checksOn, useJobComputers } from '../lib/jobComputers'
import { formFailure, type OrchDoor } from '../lib/orchDoor'
import { TaskComputerField, placesOf } from './TaskComputerField'
import { TaskAccountsField, TaskChecksField } from './TaskFields'

/** What `tasks-get` says of the checks of a Task that runs here. */
type Checked = { validation?: { checks?: { configId: string }[] } }

export function MoveTaskDialog({
  door,
  jobId,
  task,
  accounts,
  runConfigs,
  onClose
}: {
  door: OrchDoor
  jobId: string
  task: JobTask
  /** This computer's, for a Task that comes here. Null while they are read. */
  accounts: Account[] | null
  runConfigs: { id: string; name: string }[] | null
  onClose(): void
}): React.JSX.Element {
  const { t } = useI18n()
  const from = task.computer?.runtimeId ?? HERE
  const computers = useJobComputers(door, { job: jobId }, true)
  const [picked, setPicked] = useState<string>()
  const at = picked ?? (computers === null || computers.refused ? undefined : placesOf(computers, from)[0])
  const far = computers?.rows.find((r) => r.runtimeId === at)
  const takes = at === HERE ? accounts : far?.offers?.state === 'ready' ? accountsOn(far.offers) : null
  const configs = at === HERE ? runConfigs : far?.offers?.state === 'ready' ? checksOn(far.offers) : null
  const name = far?.name ?? t('jobs.runtime.local')

  /** The checks it has, by their names on the computer it is on. Only their ids are known of one that is on this computer.
   *  `unread`: they could not be asked for, so they are not shown, and are left to go with it by name. */
  const [ids, setIds] = useState<string[] | 'unread' | null>(null)
  useEffect(() => {
    if (from !== HERE) return
    let open = true
    void door.command('tasks-get', { id: task.id }).then(
      (r) => {
        if (open) setIds(r.status === 200 ? ((r.body as Checked).validation?.checks ?? []).map((c) => c.configId) : 'unread')
      },
      () => {
        if (open) setIds('unread')
      }
    )
    return () => {
      open = false
    }
  }, [from, task.id])
  const had = from !== HERE ? (task.computer?.checks ?? []) : ids === null || ids === 'unread' || runConfigs === null ? null : ids.map((id) => runConfigs.find((c) => c.id === id)?.name ?? id)

  const [accountIds, setAccountIds] = useState<string[]>([])
  /** Null until the person changes them: the ones it had, where this computer has them. */
  const [checks, setChecks] = useState<string[] | null>(null)
  const kept = configs === null || had === null ? null : had.map((n) => configs.find((c) => c.name === n)?.id)
  const lacking = kept === null ? [] : had!.filter((_, i) => kept[i] === undefined)
  const asked = checks ?? (kept?.filter((id) => id !== undefined) as string[] | undefined)

  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; lock: boolean } | null>(null)
  const ready = at !== undefined && accountIds.length > 0 && (asked !== undefined || (ids === 'unread' && takes !== null))
  const start = async (): Promise<void> => {
    if (!ready || busy) return
    setBusy(true)
    setFailure(null)
    try {
      const reply = await door.command('tasks-move', { task: task.id, on: at, account: accountIds.join(','), ...(asked ? { validate: asked.length > 0 ? asked.join(',') : 'none' } : {}) })
      if (reply.status === 200) return onClose()
      setFailure(formFailure(reply, t as never, 'jobs.node.failed', { reason: true }))
    } catch {
      setFailure({ message: t('jobs.node.failed'), lock: false })
    }
    setBusy(false)
  }

  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('.row.right button'), onClose })
  return (
    <div className="modal-backdrop" {...backdropProps(onClose)}>
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby="move-task-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <h2 id="move-task-title">{t('jobs.move.title')}</h2>
        <p className="job-move-body">
          {t('jobs.move.body')}
          {task.computer?.lost && !task.computer.lost.unsent && ` ${t('jobs.move.lost', { name: task.computer.name ?? '' })}`}
        </p>
        <TaskComputerField
          computers={computers}
          value={at}
          without={from}
          onChange={(id) => {
            setPicked(id)
            setAccountIds([])
            setChecks(null)
          }}
        />
        {takes !== null && <TaskAccountsField accounts={takes} value={accountIds} onChange={setAccountIds} {...(far ? { on: far.name } : {})} />}
        {configs !== null && asked !== undefined && (
          <TaskChecksField configs={configs} value={asked} onChange={setChecks} {...(far ? { on: far.name } : {})}>
            {lacking.map((check) => (
              <p key={check} className="warn-text">
                {t('jobs.move.noCheck', { name, check })}
              </p>
            ))}
          </TaskChecksField>
        )}
        {failure && <p className="warn-text">{failure.message}</p>}
        <div className="row right">
          <button type="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="primary" disabled={busy || failure?.lock === true || !ready} onClick={() => void start()}>
            {t('jobs.move.start')}
          </button>
        </div>
      </div>
    </div>
  )
}

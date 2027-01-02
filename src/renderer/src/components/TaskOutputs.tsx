// The videos and images the chosen Task made (mobile outputs design §6), beside its changed files: from the machine it ran
// on, looked for each time they are asked about. One of this computer opens in the media viewer or shows in its folder; one
// of another opens through the Task. Nothing is drawn for a Task that made none.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Film, Image as ImageIcon } from 'lucide-react'
import type { TaskFileTarget } from '../../../core/panes/tabId'
import { factsLine, type TaskMedia, type TaskMediaFile } from '../../../core/remote/outputs'
import type { JobTask } from '../../../core/types'
import { useI18n } from '../i18n/I18nProvider'
import { UNDER_WAY } from '../lib/changesView'
import type { OrchDoor } from '../lib/orchDoor'
import { openTaskFile, taskOutputsOf } from '../lib/taskOutputs'
import { toast } from '../lib/toast'

const AGAIN_MS = 30_000
/** Another computer may take a while to answer: past this the block says it is being read. */
const SLOW_MS = 700

export function TaskOutputs({
  door,
  task,
  runtimeName,
  onOpenMedia,
  onOpenTaskMedia
}: {
  door: OrchDoor
  task: JobTask
  /** The paired Runtime whose Run it is; absent for this computer's. */
  runtimeName?: string
  onOpenMedia(path: string): void
  onOpenTaskMedia(target: TaskFileTarget): void
}): React.JSX.Element | null {
  const { t } = useI18n()
  const [view, setView] = useState<ReturnType<typeof taskOutputsOf> | 'reading'>(null)
  // Read through the latest door and words: neither is a reason to read again
  const now = useRef({ door, t, runtimeName })
  now.current = { door, t, runtimeName }
  const [turn, setTurn] = useState(0)
  const again = useCallback(() => setTurn((n) => n + 1), [])

  useEffect(() => setView(null), [task.id, door.runtimeId, door.projectKey])
  useEffect(() => {
    let alive = true
    const slow = setTimeout(() => alive && setView((v) => v ?? 'reading'), SLOW_MS)
    const show = (r: Parameters<typeof taskOutputsOf>[0]): void => {
      clearTimeout(slow)
      if (alive) setView(taskOutputsOf(r, now.current.t as Parameters<typeof taskOutputsOf>[1], now.current.runtimeName))
    }
    void now.current.door.command('tasks-media', { id: task.id }).then(show, () => show({ status: 500, body: null }))
    return () => {
      alive = false
      clearTimeout(slow)
    }
  }, [task.id, task.status, door.runtimeId, door.projectKey, turn])
  // Looked for again while more may come: from a Task under way, or a computer that could not be asked
  const waiting = UNDER_WAY.has(task.status) || (view !== null && view !== 'reading' && 'said' in view)
  useEffect(() => {
    if (!waiting) return
    const next = setInterval(again, AGAIN_MS)
    return () => clearInterval(next)
  }, [waiting, again])

  const at = { runtimeId: door.runtimeId ?? 'local', computer: door.runtimeId ?? task.computer?.runtimeId ?? 'local', taskId: task.id }
  const act = (f: TaskMediaFile, then: (path: string) => void): void =>
    void openTaskFile(f, at, window.api.files).then(
      (o) => {
        if (o === null) {
          toast.error(t('media.error.cannotOpen'))
          again()
        } else if ('path' in o) then(o.path)
        else onOpenTaskMedia(o.target)
      },
      () => toast.error(t('media.error.cannotOpen'))
    )
  if (view === null) return null
  return (
    <TaskOutputsView
      view={view}
      {...(door.runtimeId === undefined && task.computer?.name !== undefined ? { computer: task.computer.name } : {})}
      onOpen={(f) => act(f, onOpenMedia)}
      onReveal={(f) => act(f, (path) => void window.api.media.reveal(path).catch(() => toast.error(t('media.error.cannotOpen'))))}
    />
  )
}

/** `computer`: the other computer the Task ran on. */
export function TaskOutputsView({
  view,
  computer,
  onOpen,
  onReveal
}: {
  view: { media: TaskMedia } | { said: string } | 'reading'
  computer?: string
  onOpen(f: TaskMediaFile): void
  onReveal(f: TaskMediaFile): void
}): React.JSX.Element | null {
  const { t } = useI18n()
  const media = typeof view === 'object' && 'media' in view ? view.media : null
  if (media !== null && media.total === 0 && media.left === undefined) return null
  const more = media === null ? 0 : media.total - media.files.length
  return (
    <div className="run-outputs task-outputs" role="group" aria-label={t('jobs.outputs.title')}>
      <div className="run-outputs-head">
        <span className="run-outputs-title">{t('jobs.outputs.title')}</span>
        <span className="run-outputs-folder">{computer ?? (media !== null && media.total > 0 ? media.total : '')}</span>
      </div>
      {view === 'reading' && <p className="run-outputs-more">{t('files.editor.loading')}</p>}
      {typeof view === 'object' && 'said' in view && <p className="run-outputs-more">{view.said}</p>}
      {media?.files.map((f) => {
        const slash = f.rel.lastIndexOf('/')
        return (
          <div key={f.rel} className="run-outputs-row">
            <span className="run-outputs-glyph" aria-hidden="true">
              {f.kind === 'video' ? <Film size={13} /> : <ImageIcon size={13} />}
            </span>
            <span className="run-outputs-name" title={f.rel}>
              {f.rel.slice(slash + 1)}
            </span>
            <span className="run-outputs-folder">{slash < 0 ? '' : f.rel.slice(0, slash)}</span>
            <span className="run-outputs-facts">{factsLine({ kind: f.kind, size: f.size, facts: f.facts })}</span>
            <span className="run-outputs-actions">
              <button type="button" className="run-outputs-btn" onClick={() => onOpen(f)}>
                {t('workspace.server.menu.open')}
              </button>
              {f.dir !== undefined && (
                <button type="button" className="run-outputs-btn" onClick={() => onReveal(f)}>
                  {t('workspace.server.download.openFolder')}
                </button>
              )}
            </span>
          </div>
        )
      })}
      {more > 0 && <p className="run-outputs-more">{t('run.outputs.more', { count: more })}</p>}
      {media?.left !== undefined && media.left > 0 && <p className="run-outputs-more">{t('jobs.outputs.left', { count: media.left })}</p>}
      {media?.files.some((f) => f.kept === true) && <p className="run-outputs-more">{t('jobs.outputs.kept')}</p>}
    </div>
  )
}

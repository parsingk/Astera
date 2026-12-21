// One server change's diff as a work-area tab (remote workspace screens design §2.7): the work tree against the last
// commit, as the Runtime's git printed it, read when the tab is shown. Not kept across a restart (Task 3: saves() drops
// it): a diff is read fresh from the server each time.
import { useEffect, useRef, useState } from 'react'
import type { RemoteDiffTarget } from '../../../../core/panes/tabId'
import { useI18n } from '../../i18n/I18nProvider'
import type { ServerAnswer, ServerDiff, ServerSource } from '../../lib/serverSource'
import { DiffView } from '../DiffView'

export function ServerDiffTab({
  target,
  source,
  visible,
  initial,
  gone = false
}: {
  target: RemoteDiffTarget
  /** The tab's project's source; null until the project is known again. */
  source: ServerSource | null
  visible: boolean
  /** The answer drawn before asking (the markup test's). */
  initial?: ServerAnswer<ServerDiff>
  /** Its Runtime is no longer paired (review M7): the tab says so and asks nothing. */
  gone?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [answer, setAnswer] = useState<ServerAnswer<ServerDiff> | null>(initial ?? null)
  const asked = useRef(0)
  // Read through a ref: the source object may be made again on any render, and only showing the tab asks again
  const sourceRef = useRef(source)
  sourceRef.current = source
  useEffect(() => {
    const s = sourceRef.current
    if (!visible || s === null || initial || gone) return
    const n = ++asked.current
    void s.diff(target.fileId).then((a) => {
      if (n === asked.current) setAnswer(a)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, source === null, target.fileId, gone])
  if (gone) return <div className="file-overlay">{t('workspace.server.file.gone')}</div>
  if (answer === null) return <div className="file-overlay">{t('files.editor.loading')}</div>
  if (!answer.ok)
    return <div className="file-overlay">{answer.failure.offline ? t('workspace.server.picker.offline') : answer.failure.message || answer.failure.code}</div>
  const { diff, truncated, file } = answer.value
  return (
    <div className="workbench-body server-diff">
      <DiffView diff={diff} truncated={truncated} binary={file.binary === true} />
    </div>
  )
}

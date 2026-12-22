// One server change's diff as a work-area tab (remote workspace screens design §2.7): the work tree against the last
// commit, as the Runtime's git printed it, read when the tab is shown. Not kept across a restart (Task 3: saves() drops
// it): a diff is read fresh from the server each time. Opened from the Git view (server Git writes, design Part 2), its
// file id is a side and a path, and it reads that side's diff (git-diff) under a line naming the side.
import { useEffect, useRef, useState } from 'react'
import { parseRemoteGitDiffKey, type RemoteDiffTarget } from '../../../../core/panes/tabId'
import type { GitDiffReply } from '../../../../core/git/panelTypes'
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
  initial?: ServerAnswer<ServerDiff | GitDiffReply>
  /** Its Runtime is no longer paired (review M7): the tab says so and asks nothing. */
  gone?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const [answer, setAnswer] = useState<ServerAnswer<ServerDiff | GitDiffReply> | null>(initial ?? null)
  const side = parseRemoteGitDiffKey(target.fileId)
  const asked = useRef(0)
  // Read through a ref: the source object may be made again on any render, and only showing the tab asks again
  const sourceRef = useRef(source)
  sourceRef.current = source
  useEffect(() => {
    const s = sourceRef.current
    if (!visible || s === null || initial || gone) return
    const n = ++asked.current
    const read: Promise<ServerAnswer<ServerDiff | GitDiffReply>> = side ? s.gitDiff(side.path, side.side) : s.diff(target.fileId)
    void read.then((a) => {
      if (n === asked.current) setAnswer(a)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, source === null, target.fileId, gone])
  if (gone) return <div className="file-overlay">{t('workspace.server.file.gone')}</div>
  if (answer === null) return <div className="file-overlay">{t('files.editor.loading')}</div>
  if (!answer.ok)
    return <div className="file-overlay">{answer.failure.offline ? t('workspace.server.picker.offline') : answer.failure.message || answer.failure.code}</div>
  const v = answer.value
  const binary = 'file' in v ? v.file.binary === true : v.binary
  return (
    <div className="workbench-body server-diff">
      {side && (
        <div className="server-diff-side">
          {side.path} · {t(side.side === 'staged' ? 'serverGit.diff.staged' : 'serverGit.diff.working')}
        </div>
      )}
      <DiffView diff={v.diff} truncated={v.truncated} binary={binary} />
    </div>
  )
}

// The status bar's branch item (git panel design §2): the project's branch, how far it is from its upstream and how
// many changes are not committed. A click opens the bottom panel on the Git tab.
import { useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import type { GitStatusSummary } from '../../../../core/git/panelTypes'
import type { MessageKey, MessageParams } from '../../../../core/i18n'
import type { ProjectRepo } from '../../hooks/useProjectRepo'
import { useI18n } from '../../i18n/I18nProvider'
import { onFileChanges } from '../../lib/fileChanges'
import { batchTouches } from '../../lib/gitPanelModel'

/** A burst of file events reads once. */
const REREAD_DELAY = 200

type TFn = (key: MessageKey, params?: MessageParams) => string

/** '{branch} ↑{ahead} ↓{behind}', the arrows only with an upstream; a detached HEAD by its short hash; then the
 *  uncommitted changes when there are any. */
export function branchStatusText(s: GitStatusSummary, t: TFn): string {
  const head =
    s.branch === null
      ? t('git.status.detached', { sha: (s.head ?? '').slice(0, 7) })
      : s.upstream !== null && s.ahead !== null && s.behind !== null
        ? t('git.status.branch', { branch: s.branch, ahead: s.ahead, behind: s.behind })
        : s.branch
  if (s.total === 0) return head
  return `${head} · ${s.total === 1 ? t('git.status.changesOne') : t('git.status.changes', { count: s.total })}`
}

/** Nothing unless the project is in a repository. Reads again when the work tree changes and on window focus. */
export function GitStatusItem({ repo, onOpen }: { repo: ProjectRepo; onOpen: () => void }): React.JSX.Element | null {
  const { t } = useI18n()
  const root = repo !== null && 'root' in repo ? repo.root : null
  const [summary, setSummary] = useState<GitStatusSummary | null>(null)
  useEffect(() => {
    setSummary(null)
    if (root === null) return
    let live = true
    let asked = 0
    const read = (): void => {
      // Only the latest ask lands: a slow reply must not put back an older state
      const n = ++asked
      void window.api.gitPanel.status(root).then(
        (s) => {
          if (live && n === asked) setSummary(s)
        },
        () => {
          if (live && n === asked) setSummary(null)
        }
      )
    }
    read()
    const offPanel = window.api.on('gitPanel:changed', read)
    const offGit = window.api.on('git:changed', read)
    // An agent's edits to the work tree come through the file watcher, in bursts: one read after a burst
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = (): void => {
      clearTimeout(timer)
      timer = setTimeout(read, REREAD_DELAY)
    }
    const offFiles = onFileChanges((b) => {
      if (batchTouches(root, b)) soon()
    })
    window.addEventListener('focus', read)
    return () => {
      live = false
      clearTimeout(timer)
      offPanel()
      offGit()
      offFiles()
      window.removeEventListener('focus', read)
    }
  }, [root])
  if (root === null || summary === null) return null
  const text = branchStatusText(summary, t)
  return (
    <button type="button" className="status-git" title={`${root}\n${text}`} onClick={onOpen}>
      <GitBranch size={12} aria-hidden="true" />
      {text}
    </button>
  )
}

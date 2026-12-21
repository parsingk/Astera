// A server project's Git view (remote workspace screens design §2.7): its branch, its head and what changed against the
// last commit, each change opening its diff in a tab. It reads; it never stages, commits or walks the history: the
// server's terminal or an agent does that.
import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ChangedFile } from '../../../../core/git/changedFile'
import { useI18n } from '../../i18n/I18nProvider'
import type { ServerAnswer, ServerChanges, ServerSource } from '../../lib/serverSource'
import type { RemoteRoot } from '../../lib/workspaceRoot'
import { splitPath } from './fileRow'

const LETTER: Record<ChangedFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' }
const LETTER_CLASS: Record<ChangedFile['status'], string> = { added: 'git-new', modified: 'git-modified', deleted: 'git-deleted', renamed: 'git-modified' }

export function ServerGitPanel({
  root,
  source,
  refreshKey,
  onOpenDiff,
  initial
}: {
  root: RemoteRoot
  source: ServerSource
  /** Moved after the person's own save to a server file: read again. */
  refreshKey: number
  onOpenDiff(file: ChangedFile): void
  /** The first answer drawn before asking (the markup test's). */
  initial?: ServerAnswer<ServerChanges>
}): React.JSX.Element {
  const { t } = useI18n()
  const [answer, setAnswer] = useState<ServerAnswer<ServerChanges> | null>(initial ?? null)
  const [busy, setBusy] = useState(false)
  const rootKey = `${root.runtimeId}:${root.projectId}`
  const current = useRef(rootKey)
  current.current = rootKey
  const read = async (): Promise<void> => {
    const asked = rootKey
    setBusy(true)
    const a = await source.changes()
    if (current.current !== asked) return
    setAnswer(a)
    setBusy(false)
  }
  const readRef = useRef(read)
  readRef.current = read
  useEffect(() => {
    if (initial) return
    setAnswer(null)
    void readRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey])
  useEffect(() => {
    if (refreshKey > 0) void readRef.current()
  }, [refreshKey])
  useEffect(() => {
    const onFocus = (): void => void readRef.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const git = answer?.ok ? answer.value.git : null
  const why =
    answer === null
      ? null
      : !answer.ok
        ? answer.failure.offline
          ? t('workspace.server.picker.offline')
          : answer.failure.message || answer.failure.code
        : answer.value.git === null
          ? answer.value.reason === 'not-a-repository'
            ? t('workspace.server.git.notRepo')
            : t('workspace.server.git.failed')
          : null
  return (
    <div className="server-git">
      <header className="server-git-head">
        <span className="server-git-repo" title={root.path}>
          {root.projectName}
        </span>
        <span className="server-chip">{root.runtimeName}</span>
        {git && (
          <span className="server-git-branch">
            {git.branch ?? ''}
            {git.head && <span className="server-git-sha">{git.head.slice(0, 7)}</span>}
          </span>
        )}
        <button className="icon-btn" aria-label={t('explorer.refresh')} title={t('explorer.refresh')} onClick={() => void read()}>
          <RefreshCw size={14} className={busy ? 'fx-refreshing' : undefined} />
        </button>
      </header>
      <p className="server-git-note">{t('workspace.server.git.note')}</p>
      {why !== null && <div className="fx-note" role="status">{why}</div>}
      {git && (
        <ul className="server-git-files">
          {git.files.map((f) => {
            const { name, dir } = splitPath(f.path)
            return (
              <li key={f.id} className="server-git-file" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path} onClick={() => onOpenDiff(f)}>
                <span className="server-git-name">{name}</span>
                {/* Drawn when empty too: it is the cell that pushes the counts and the letter to the right */}
                <span className="server-git-dir">{dir}</span>
                {f.additions !== undefined && <span className="server-git-add">+{f.additions}</span>}
                {f.deletions !== undefined && <span className="server-git-del">−{f.deletions}</span>}
                <span className={`fx-git-mark ${LETTER_CLASS[f.status]}`}>{LETTER[f.status]}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

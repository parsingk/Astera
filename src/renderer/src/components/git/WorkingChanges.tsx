// The Git panel's right column for the uncommitted row (git panel design §7, read only in G1): the staged files, the
// files not staged and the conflicts, each opening its diff tab against the index or the work tree. No buttons yet:
// staging comes with G2.
import type { GitFileState, GitStatusEntry, GitStatusSummary } from '../../../../core/git/panelTypes'
import { useI18n } from '../../i18n/I18nProvider'
import { FileRow, type FileLetter } from './fileRow'

const LETTER: Record<GitFileState, FileLetter> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
  untracked: '?',
  conflicted: 'U'
}

export function WorkingChanges({
  status,
  onOpen
}: {
  status: GitStatusSummary
  onOpen: (e: GitStatusEntry, side: 'staged' | 'working') => void
}): React.JSX.Element {
  const { t } = useI18n()
  const conflicted = status.entries.filter((e) => e.index === 'conflicted' || e.worktree === 'conflicted')
  const rest = status.entries.filter((e) => !conflicted.includes(e))
  const staged = rest.filter((e) => e.index !== null)
  const unstaged = rest.filter((e) => e.worktree !== null)
  const group = (key: 'git.working.staged' | 'git.working.unstaged' | 'git.working.conflicted', list: GitStatusEntry[], side: 'staged' | 'working', state: (e: GitStatusEntry) => GitFileState) =>
    list.length > 0 && (
      <section className="git-working-group">
        <div className="git-files-head">{t(key, { count: list.length })}</div>
        {list.map((e) => (
          <FileRow key={`${side}:${e.path}`} letter={LETTER[state(e)]} path={e.path} oldPath={e.oldPath} onOpen={() => onOpen(e, side)} />
        ))}
      </section>
    )
  return (
    <div className="git-details">
      <div className="git-files">
        {group('git.working.staged', staged, 'staged', (e) => e.index ?? 'modified')}
        {group('git.working.unstaged', unstaged, 'working', (e) => e.worktree ?? 'modified')}
        {group('git.working.conflicted', conflicted, 'working', () => 'conflicted')}
        {status.total > status.entries.length && <p className="git-note">{t('git.details.more', { count: status.total - status.entries.length })}</p>}
      </div>
      <div className="git-hint">{t('git.details.hint')}</div>
    </div>
  )
}

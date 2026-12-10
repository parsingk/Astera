// The Git panel's right column for a commit (git panel design §5, board 1): the hash (a click copies it), author and
// date, each parent as a button that selects it, the whole message, then the files against the first parent and the
// hint that a file opens its diff in the work area above.
import type { ChangedFile } from '../../../../core/git/changedFile'
import type { GitCommitDetail } from '../../../../core/git/panelTypes'
import { useI18n } from '../../i18n/I18nProvider'
import { FileRow, moreFiles, type FileLetter } from './fileRow'

const LETTER: Record<ChangedFile['status'], FileLetter> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }
const two = (n: number): string => String(n).padStart(2, '0')
const fullDate = (time: number): string => {
  const d = new Date(time * 1000)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export function CommitDetails({
  detail,
  onSelectParent,
  onOpenFile,
  onCopy,
  onFileMenu,
  mark
}: {
  detail: GitCommitDetail
  onSelectParent: (hash: string) => void
  onOpenFile: (f: ChangedFile) => void
  onCopy: () => void
  /** A right click on a file, at the pointer: the file menu (design §10). */
  onFileMenu?: (f: ChangedFile, x: number, y: number) => void
  /** The path a file history is about, as it was in this commit: its row is marked. */
  mark?: string
}): React.JSX.Element {
  const { t } = useI18n()
  const added = detail.files.reduce((n, f) => n + (f.additions ?? 0), 0)
  const removed = detail.files.reduce((n, f) => n + (f.deletions ?? 0), 0)
  return (
    <div className="git-details">
      <div className="git-details-head">
        <div className="git-details-line">
          <button type="button" className="git-hash" title={t('git.details.copy')} aria-label={t('git.details.copy')} onClick={onCopy}>
            {detail.hash.slice(0, 8)}
          </button>
          <span className="git-dim" title={detail.email}>
            {detail.author} · {fullDate(detail.time)}
          </span>
        </div>
        <div className="git-message">{detail.message}</div>
        {detail.parents.length > 0 && (
          <div className="git-details-line git-parents">
            <span className="git-faint">{t('git.details.parents')}</span>
            {detail.parents.map((p) => (
              <button type="button" key={p} className="git-parent" title={p} onClick={() => onSelectParent(p)}>
                {p.slice(0, 8)}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="git-files-head">
        <span>{t('git.details.files')}</span>
        <span className="git-faint">{detail.total}</span>
        <span className="git-spacer" />
        <span className="git-add">+{added}</span>
        <span className="git-del">−{removed}</span>
      </div>
      <div className="git-files">
        {detail.files.map((f) => (
          <FileRow
            key={f.id}
            letter={LETTER[f.status]}
            path={f.path}
            oldPath={f.oldPath}
            additions={f.binary ? undefined : f.additions}
            deletions={f.binary ? undefined : f.deletions}
            onOpen={() => onOpenFile(f)}
            marked={f.path === mark}
            onMenu={onFileMenu ? (x, y) => onFileMenu(f, x, y) : undefined}
          />
        ))}
        {detail.total > detail.files.length && <p className="git-note">{moreFiles(detail.total - detail.files.length, t)}</p>}
      </div>
      <div className="git-hint">{t('git.details.hint')}</div>
    </div>
  )
}

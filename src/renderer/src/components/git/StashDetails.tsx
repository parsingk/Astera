// The Git panel's right column for a stash (git panel design §10, board G5a 2): its ref, who made it and when, the
// message, the commit it was made on (a click selects it), 적용… and 삭제…, then the tracked files against that commit
// and the untracked files it took, apart. A file opens its diff in the work area above.
import type { ChangedFile } from '../../../../core/git/changedFile'
import type { GitStash, GitStashDetail } from '../../../../core/git/panelTypes'
import { useI18n } from '../../i18n/I18nProvider'
import { FileRow, moreFiles, type FileLetter } from './fileRow'

const LETTER: Record<ChangedFile['status'], FileLetter> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }
const two = (n: number): string => String(n).padStart(2, '0')
const fullDate = (time: number): string => {
  const d = new Date(time * 1000)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export function StashDetails({
  stash,
  detail,
  busy,
  onApply,
  onDrop,
  onSelectBase,
  onOpenFile,
  onFileMenu
}: {
  stash: GitStash
  detail: GitStashDetail
  /** A write runs or an operation is in progress: applying, which rewrites working files, waits. */
  busy: boolean
  onApply(): void
  onDrop(): void
  onSelectBase(hash: string): void
  /** `commit`: the stash commit for a tracked file, the untracked files' own commit for one of those. */
  onOpenFile(f: ChangedFile, commit: string): void
  /** A right click on a file, at the pointer, with the commit it is in (the stash's, or its untracked files'). */
  onFileMenu?(f: ChangedFile, commit: string, x: number, y: number): void
}): React.JSX.Element {
  const { t } = useI18n()
  const row = (f: ChangedFile, letter: FileLetter, commit: string): React.JSX.Element => (
    <FileRow
      key={f.id}
      letter={letter}
      path={f.path}
      oldPath={f.oldPath}
      additions={f.binary ? undefined : f.additions}
      deletions={f.binary ? undefined : f.deletions}
      onOpen={() => onOpenFile(f, commit)}
      onMenu={onFileMenu ? (x, y) => onFileMenu(f, commit, x, y) : undefined}
    />
  )
  const loose = detail.untracked
  return (
    <div className="git-details">
      <div className="git-details-head">
        <div className="git-details-line">
          <span className="git-stash-ref">{stash.ref}</span>
          <span className="git-dim" title={detail.email}>
            {detail.author} · {fullDate(detail.time)}
          </span>
        </div>
        <div className="git-message">{detail.message}</div>
        <div className="git-details-line git-parents">
          <span className="git-faint">{t('git.stash.base')}</span>
          <button type="button" className="git-parent" title={detail.base} onClick={() => onSelectBase(detail.base)}>
            {detail.base.slice(0, 8)}
          </button>
        </div>
        <div className="git-stash-actions">
          <button type="button" disabled={busy} onClick={onApply}>
            {t('git.menu.applyStash')}
          </button>
          <button type="button" onClick={onDrop}>
            {t('git.menu.dropStash')}
          </button>
        </div>
      </div>
      <div className="git-files-head">
        <span>{t('git.details.files')}</span>
        <span className="git-faint">{detail.total}</span>
      </div>
      <div className="git-files">
        {detail.files.map((f) => row(f, LETTER[f.status], detail.hash))}
        {detail.total > detail.files.length && <p className="git-note">{moreFiles(detail.total - detail.files.length, t)}</p>}
        {loose && (
          <>
            <div className="git-files-sub">
              <span>{t('git.stash.untrackedFiles')}</span>
              <span className="git-faint">{loose.total}</span>
            </div>
            {loose.files.map((f) => row(f, '?', loose.commit))}
            {loose.total > loose.files.length && <p className="git-note">{moreFiles(loose.total - loose.files.length, t)}</p>}
          </>
        )}
      </div>
      <div className="git-hint">{t('git.details.hint')}</div>
    </div>
  )
}

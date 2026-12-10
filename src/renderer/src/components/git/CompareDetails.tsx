// The Git panel's right column for two commits compared (git panel design §10, board G5b 3): the older and the newer
// hash, each a button that selects that commit alone, what changed from one to the other, the files, and the hint that
// Ctrl and a click compare and a file opens the diff between the two.
import type { ChangedFile } from '../../../../core/git/changedFile'
import type { GitCompare } from '../../../../core/git/panelTypes'
import { useI18n } from '../../i18n/I18nProvider'
import { FileRow, moreFiles, type FileLetter } from './fileRow'

const LETTER: Record<ChangedFile['status'], FileLetter> = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }

export function CompareDetails({
  compare,
  onSelect,
  onOpenFile,
  onFileMenu
}: {
  compare: GitCompare
  /** One of the two hashes: that commit alone. */
  onSelect: (hash: string) => void
  onOpenFile: (f: ChangedFile) => void
  onFileMenu?: (f: ChangedFile, x: number, y: number) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const added = compare.files.reduce((n, f) => n + (f.additions ?? 0), 0)
  const removed = compare.files.reduce((n, f) => n + (f.deletions ?? 0), 0)
  return (
    <div className="git-details">
      <div className="git-details-head">
        <div className="git-compare-title">{t('git.compare.title')}</div>
        <div className="git-details-line git-compare-hashes">
          <button type="button" className="git-parent" title={compare.from} onClick={() => onSelect(compare.from)}>
            {compare.from.slice(0, 8)}
          </button>
          <span className="git-faint">→</span>
          <button type="button" className="git-parent" title={compare.to} onClick={() => onSelect(compare.to)}>
            {compare.to.slice(0, 8)}
          </button>
        </div>
      </div>
      <div className="git-files-head">
        <span>{t('git.compare.summary', { count: compare.total })}</span>
        <span className="git-spacer" />
        <span className="git-add">+{added}</span>
        <span className="git-del">−{removed}</span>
      </div>
      <div className="git-files">
        {compare.files.map((f) => (
          <FileRow
            key={f.id}
            letter={LETTER[f.status]}
            path={f.path}
            oldPath={f.oldPath}
            additions={f.binary ? undefined : f.additions}
            deletions={f.binary ? undefined : f.deletions}
            onOpen={() => onOpenFile(f)}
            onMenu={onFileMenu ? (x, y) => onFileMenu(f, x, y) : undefined}
          />
        ))}
        {compare.total > compare.files.length && <p className="git-note">{moreFiles(compare.total - compare.files.length, t)}</p>}
      </div>
      <div className="git-hint">{t('git.compare.hint')}</div>
    </div>
  )
}

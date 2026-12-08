// One file in the Git panel's right column (git panel design §5): a coloured status letter, the name, its folder dim
// after it, and the line counts at the right. A button: Enter or a click opens its diff tab.
import type { MessageKey, MessageParams } from '../../../../core/i18n'

export type FileLetter = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '?'

/** The line under a cut file list: how many files it leaves out, "1 more file" in the singular. */
export const moreFiles = (n: number, t: (key: MessageKey, params?: MessageParams) => string): string =>
  n === 1 ? t('git.details.moreOne') : t('git.details.more', { count: n })

/** A file's name and its folder. A folder git lists whole (`nested/`, a repository inside the work tree) keeps its
 *  slash in the name. */
export function splitPath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf('/', path.length - 2)
  return slash < 0 ? { name: path, dir: '' } : { name: path.slice(slash + 1), dir: path.slice(0, slash + 1) }
}

export function FileRow({
  letter,
  path,
  oldPath,
  additions,
  deletions,
  onOpen
}: {
  letter: FileLetter
  path: string
  oldPath?: string
  additions?: number
  deletions?: number
  onOpen: () => void
}): React.JSX.Element {
  const { name, dir } = splitPath(path)
  return (
    <button type="button" className="git-file" title={oldPath ? `${oldPath} → ${path}` : path} onClick={onOpen}>
      <span className={`git-st st-${letter === '?' ? 'Q' : letter}`}>{letter}</span>
      <span className="git-file-name">{name}</span>
      <span className="git-file-dir">{dir}</span>
      {(additions !== undefined || deletions !== undefined) && (
        <span className="git-file-counts">
          <span className="git-add">+{additions ?? 0}</span> <span className="git-del">−{deletions ?? 0}</span>
        </span>
      )}
    </button>
  )
}

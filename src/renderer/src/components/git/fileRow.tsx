// One file in the Git panel's right column (git panel design §5): a coloured status letter, the name, its folder dim
// after it, and the line counts at the right. A button: Enter or a click opens its diff tab. In the uncommitted lists
// (G2, §7) Ctrl or Cmd click picks it, Shift click picks the run from the last pick, and its stage, unstage or discard
// buttons sit after it in the row, so no button is inside another. A right click opens the file menu (diff 열기, 파일
// 기록; G5b) where one is given, and a file history marks the file it is about.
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
  onOpen,
  picked,
  onPick,
  actions,
  marked,
  onMenu
}: {
  letter: FileLetter
  path: string
  oldPath?: string
  additions?: number
  deletions?: number
  onOpen: () => void
  picked?: boolean
  /** With it, Ctrl or Cmd click toggles the row and Shift click picks the run; a plain click still opens. */
  onPick?: (mode: 'toggle' | 'range') => void
  actions?: React.ReactNode
  /** The file a file history is about (design §10). */
  marked?: boolean
  /** A right click, at the pointer. */
  onMenu?: (x: number, y: number) => void
}): React.JSX.Element {
  const { name, dir } = splitPath(path)
  const click = (e: React.MouseEvent): void => {
    if (onPick && (e.ctrlKey || e.metaKey)) onPick('toggle')
    else if (onPick && e.shiftKey) onPick('range')
    else onOpen()
  }
  return (
    <div
      className={picked ? 'git-file-row picked' : marked ? 'git-file-row marked' : 'git-file-row'}
      onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(e.clientX, e.clientY) } : undefined}
    >
      <button type="button" className="git-file" title={oldPath ? `${oldPath} → ${path}` : path} onClick={click}>
        <span className={`git-st st-${letter === '?' ? 'Q' : letter}`}>{letter}</span>
        <span className="git-file-name">{name}</span>
        <span className="git-file-dir">{dir}</span>
        {(additions !== undefined || deletions !== undefined) && (
          <span className="git-file-counts">
            <span className="git-add">+{additions ?? 0}</span> <span className="git-del">−{deletions ?? 0}</span>
          </span>
        )}
      </button>
      {actions}
    </div>
  )
}

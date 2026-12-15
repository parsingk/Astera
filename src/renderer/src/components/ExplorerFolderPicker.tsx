// The explorer's folder picker (explorer open folder design, "What the person sees"): the header's folder name opens a
// menu with 지금 탭 따라가기, the other open tabs' projects, the folders opened before with a button each to take it
// off the list, then 다른 폴더 열기…, which opens main's folder dialog (the only way a folder is added). Built the way the
// Git panel's picker is (git/GitPicker.tsx) and dressed in its classes; the two keep separate lists.
import { Fragment, useEffect, useRef, useState } from 'react'
import { Pin, X } from 'lucide-react'
import type { ExplorerFolder } from '../../../core/types'
import { resolveFolderIcon } from '../../../core/files/icons'
import { FileIcon } from './FileIcon'
import { samePath } from '../lib/explorerPin'
import { useI18n } from '../i18n/I18nProvider'

/** What the App gives the picker: what the explorer could show, and what each choice does. */
export interface ExplorerPicker {
  /** The current tab's project, which the explorer shows while nothing is pinned. */
  following: string | null
  /** The folder the explorer stays on when tabs change, or null while it follows the tab. */
  pin: string | null
  /** The other open tabs' projects, each once, never the current one. */
  tabProjects: string[]
  /** The folders opened before, most recent first, with whether each is there now. */
  opened: ExplorerFolder[]
  onFollow(): void
  onChoose(path: string): void
  onForget(path: string): void
  onOpenOther(): void
}

/** A folder's last name, as the header has always shown the root. */
const folderName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p

/** The Git picker's row icon (GitPicker.tsx keeps its own unexported). */
const Folder = (): React.JSX.Element => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M2 3.5h4l1.5 1.5H14v7.5H2z" />
  </svg>
)

export function ExplorerFolderMenu({
  picker,
  follow,
  openOther
}: {
  picker: ExplorerPicker
  /** The 지금 탭 따라가기 row; the empty explorer has no tab to follow. */
  follow: boolean
  /** The 다른 폴더 열기… row; the empty explorer has its own button instead. */
  openOther: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  const same = (a: string, b: string | null): boolean => samePath(a, b, window.api.platform)
  // A tab's project that is also on the opened list shows once, in the list, where it has its × and its presence
  const others = picker.tabProjects.filter((p) => !picker.opened.some((o) => same(o.path, p)))
  // The pin stays when it comes to equal the current tab's project, which tabProjects leaves out: its row stays too,
  // so the menu shows following unchecked and the pinned folder checked
  const pin = picker.pin
  const tabRows = pin !== null && !others.some((p) => same(p, pin)) && !picker.opened.some((o) => same(o.path, pin)) ? [pin, ...others] : others
  const groups: React.JSX.Element[][] = [
    follow && picker.following !== null
      ? [
          <li key="follow" role="none" className="git-picker-row">
            <button type="button" role="menuitemradio" aria-checked={picker.pin === null} className="git-picker-item" title={picker.following} onClick={picker.onFollow}>
              <Folder />
              <span className="git-picker-name">{t('explorer.picker.follow')}</span>
              <span className="git-picker-meta">{folderName(picker.following)}</span>
            </button>
          </li>
        ]
      : [],
    tabRows.map((p) => (
      <li key={`tab:${p}`} role="none" className="git-picker-row">
        <button type="button" role="menuitemradio" aria-checked={same(p, picker.pin)} className="git-picker-item" title={p} onClick={() => picker.onChoose(p)}>
          <Folder />
          <span className="git-picker-name">{folderName(p)}</span>
          <span className="git-picker-meta">{p}</span>
        </button>
      </li>
    )),
    picker.opened.map((o) => {
      // A gone folder, or one that does not answer now (a sleeping network share), cannot be chosen
      const why = o.missing ? t('explorer.picker.missing') : o.unreachable ? t('explorer.picker.unreachable') : null
      return (
        <li key={`opened:${o.path}`} role="none" className={why !== null ? 'git-picker-row missing' : 'git-picker-row'}>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={same(o.path, picker.pin)}
            className="git-picker-item"
            disabled={why !== null}
            title={why !== null ? `${o.path}\n${why}` : o.path}
            onClick={() => picker.onChoose(o.path)}
          >
            <Folder />
            <span className="git-picker-name">{folderName(o.path)}</span>
            <span className="git-picker-meta">{why ?? o.path}</span>
          </button>
          <button type="button" className="git-picker-forget" title={t('explorer.picker.forget')} aria-label={t('explorer.picker.forget')} onClick={() => picker.onForget(o.path)}>
            <X size={12} />
          </button>
        </li>
      )
    }),
    openOther
      ? [
          <li key="openOther" role="none" className="git-picker-row">
            <button type="button" role="menuitem" className="git-picker-item" onClick={picker.onOpenOther}>
              <span className="git-picker-name">{t('explorer.picker.openOther')}</span>
            </button>
          </li>
        ]
      : []
  ].filter((g) => g.length > 0)
  return (
    <ul className="git-picker-menu" role="menu">
      {groups.map((g, i) => (
        <Fragment key={i}>
          {i > 0 && <li role="separator" className="git-picker-sep" />}
          {g}
        </Fragment>
      ))}
    </ul>
  )
}

/** The header's root: its name as a button that opens the menu, and the pin while the explorer stays on a folder. */
export function ExplorerFolderPicker({ root, picker }: { root: string; picker: ExplorerPicker }): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const rowRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rowRef.current && !rowRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const close = <A extends unknown[]>(f: (...a: A) => void) => (...a: A): void => {
    setOpen(false)
    f(...a)
  }
  const name = folderName(root)
  return (
    // Inside the h2 so the button keeps the header's type; the menu undoes it (styles.css, .fx-head-row .git-picker-pop)
    <h2>
      <span className="fx-head-row" ref={rowRef}>
        <button type="button" className="fx-root-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t('explorer.picker.label')} title={root} onClick={() => setOpen((v) => !v)}>
          {/* The same folder icon as the tree rows: CSS shrinks it to 12px to match the header type scale (10.5px) */}
          <FileIcon {...resolveFolderIcon(name, true)} />
          <span className="fx-root-name">{name}</span>
          <span className="fx-root-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        {picker.pin !== null && (
          <button type="button" className="fx-pin" title={t('explorer.pin')} aria-label={t('explorer.pin')} onClick={close(picker.onFollow)}>
            <Pin size={12} />
          </button>
        )}
        {open && (
          <div className="git-picker-pop">
            <ExplorerFolderMenu
              picker={{ ...picker, onFollow: close(picker.onFollow), onChoose: close(picker.onChoose), onOpenOther: close(picker.onOpenOther) }}
              follow
              openOther
            />
          </div>
        )}
      </span>
    </h2>
  )
}

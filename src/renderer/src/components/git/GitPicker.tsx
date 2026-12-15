// The Git panel's repository picker (git panel design §2): at the toolbar's left, the project repository's work trees,
// then the opened repositories with a button each to take it off the list, then 다른 저장소 열기…, which opens main's
// folder dialog (the only way a repository is added).
import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { GitWorkTree, OpenedRepo } from '../../../../core/git/panelTypes'
import { foldPathCase } from '../../../../core/files/paths'
import { useI18n } from '../../i18n/I18nProvider'

const norm = (p: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''))
export const sameRoot = (a: string | null, b: string | null): boolean => a !== null && b !== null && norm(a) === norm(b)
/** A folder's last name, for the picker's rows and its button. */
export const repoName = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || p

const Folder = (): React.JSX.Element => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <path d="M2 3.5h4l1.5 1.5H14v7.5H2z" />
  </svg>
)

export function GitPickerMenu({
  current,
  workTrees,
  opened,
  onChoose,
  onForget,
  onOpenOther,
  openOther = true
}: {
  current: string | null
  workTrees: GitWorkTree[]
  opened: OpenedRepo[]
  onChoose: (root: string, source: 'project' | 'opened') => void
  onForget: (root: string) => void
  onOpenOther: () => void
  /** The 다른 저장소 열기… row; the empty panel has its own button instead. */
  openOther?: boolean
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <ul className="git-picker-menu" role="menu">
      {workTrees.map((w) => (
        <li key={w.path} role="none" className="git-picker-row">
          <button type="button" role="menuitemradio" aria-checked={sameRoot(w.path, current)} className="git-picker-item" title={w.path} onClick={() => onChoose(w.path, 'project')}>
            <Folder />
            <span className="git-picker-name">{repoName(w.path)}</span>
            {w.branch !== null && <span className="git-picker-meta">{w.branch}</span>}
          </button>
        </li>
      ))}
      {workTrees.length > 0 && opened.length > 0 && <li role="separator" className="git-picker-sep" />}
      {opened.map((o) => {
        // A gone folder, or one that does not answer now (a sleeping network share), cannot be chosen
        const why = o.missing ? t('git.picker.missing') : o.unreachable ? t('git.picker.unreachable') : null
        return (
          <li key={o.root} role="none" className={why !== null ? 'git-picker-row missing' : 'git-picker-row'}>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={sameRoot(o.root, current)}
              className="git-picker-item"
              disabled={why !== null}
              title={why !== null ? `${o.root}\n${why}` : o.root}
              onClick={() => onChoose(o.root, 'opened')}
            >
              <Folder />
              <span className="git-picker-name">{repoName(o.root)}</span>
              <span className="git-picker-meta">{why ?? o.root}</span>
            </button>
            <button type="button" className="git-picker-forget" title={t('git.picker.forget')} aria-label={t('git.picker.forget')} onClick={() => onForget(o.root)}>
              <X size={12} />
            </button>
          </li>
        )
      })}
      {openOther && <li role="separator" className="git-picker-sep" />}
      {openOther && (
        <li role="none" className="git-picker-row">
          <button type="button" role="menuitem" className="git-picker-item" onClick={onOpenOther}>
            <span className="git-picker-name">{t('git.picker.openOther')}</span>
          </button>
        </li>
      )}
    </ul>
  )
}

/** The toolbar's button with the shown repository's name, and the menu under it. */
export function GitPicker(p: {
  current: string | null
  workTrees: GitWorkTree[]
  opened: OpenedRepo[]
  onChoose: (root: string, source: 'project' | 'opened') => void
  onForget: (root: string) => void
  onOpenOther: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      // Back to the button that opened it, so the keyboard is not left on a row that is gone
      if (e.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
      }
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
  return (
    <div className="git-picker" ref={rootRef}>
      <button ref={buttonRef} type="button" className="git-picker-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t('git.picker.label')} title={p.current ?? t('git.picker.label')} onClick={() => setOpen((v) => !v)}>
        <Folder />
        <span className="git-picker-name">{p.current !== null ? repoName(p.current) : t('git.picker.label')}</span>
        <span className="git-picker-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="git-picker-pop">
          <GitPickerMenu
            current={p.current}
            workTrees={p.workTrees}
            opened={p.opened}
            onChoose={close(p.onChoose)}
            onForget={p.onForget}
            onOpenOther={close(p.onOpenOther)}
          />
        </div>
      )}
    </div>
  )
}

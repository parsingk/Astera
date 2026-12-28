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
import type { ServerPickerSection } from '../lib/serverPicker'
import type { RemoteRoot } from '../lib/workspaceRoot'
import { useI18n } from '../i18n/I18nProvider'

/** What the App gives the picker: what the explorer could show, and what each choice does. */
export interface ExplorerPicker {
  /** The current tab's project, which the explorer shows while nothing is pinned. */
  following: string | null
  /** The folder the explorer stays on when tabs change, or null while it follows the tab. */
  pin: string | null
  /** A chosen folder is being checked before it is pinned (a tab's project, which main may no longer allow): the
   *  explorer shows its reading indicator once that takes longer than ROOT_SLOW_MS. */
  checking: boolean
  /** The other open tabs' projects, each once, never the current one. */
  tabProjects: string[]
  /** The folders opened before, most recent first, with whether each is there now. */
  opened: ExplorerFolder[]
  onFollow(): void
  onChoose(path: string): void
  onForget(path: string): void
  onOpenOther(): void
  /** The menu is opening: the App reads the opened folders again, since whether each is there changes while the
   *  explorer stays open (a share going to sleep). */
  onMenuOpen(): void
  /** One section per paired Runtime, after this computer's folders (remote workspace screens design §2.3). */
  servers: ServerPickerSection[]
  /** The server project the explorer is pinned to, or null. */
  pinRemote: RemoteRoot | null
  /** A server project was chosen: the explorer is pinned to it. */
  onChooseServer(root: RemoteRoot): void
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
  // A tab's project that is also on the opened list shows once, in the list, where it has its × and its presence. Not
  // when that entry is dimmed (gone, or not answering now): it cannot be chosen there, and the tab's row still can.
  const usable = (o: ExplorerFolder): boolean => !o.missing && !o.unreachable
  const others = picker.tabProjects.filter((p) => !picker.opened.some((o) => usable(o) && same(o.path, p)))
  // The pin stays when it comes to equal the current tab's project, which tabProjects leaves out: its row stays too,
  // so the menu shows following unchecked and the pinned folder checked
  const pin = picker.pin
  const tabRows = pin !== null && !others.some((p) => same(p, pin)) && !picker.opened.some((o) => same(o.path, pin)) ? [pin, ...others] : others
  const groups: React.JSX.Element[][] = [
    follow && picker.following !== null
      ? [
          <li key="follow" role="none" className="git-picker-row">
            <button type="button" role="menuitemradio" aria-checked={picker.pin === null && picker.pinRemote === null} className="git-picker-item" title={picker.following} onClick={picker.onFollow}>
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
            // The tab's row above carries the check when it stands in for this dimmed entry
            aria-checked={same(o.path, picker.pin) && (usable(o) || !others.some((p) => same(p, o.path)))}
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
    // A paired Runtime's projects. A section with a note (offline, disconnected here, or a Runtime to update) lists none
    ...picker.servers.map((s) => [
      <li key={`server:${s.runtimeId}`} role="none" data-runtime={s.runtimeId} className={s.state === 'down' ? 'git-picker-row server-head missing' : 'git-picker-row server-head'}>
        <span className="git-picker-item">
          <span className={s.note === 'disconnected' ? 'server-dot' : `server-dot is-${s.state}`} aria-hidden="true" />
          <span className="git-picker-name">{s.name}</span>
          <span className="git-picker-meta">{t(s.method === 'ssh' ? 'workspace.server.method.ssh' : 'workspace.server.method.direct')}</span>
        </span>
      </li>,
      ...(s.note !== null
        ? [
            <li key={`server:${s.runtimeId}:note`} role="none" className="git-picker-row missing">
              <span className="git-picker-item">
                <span className="git-picker-meta">{t(s.note === 'disconnected' ? 'settings.remote.now.disconnected.state' : s.note === 'offline' ? 'workspace.server.picker.offline' : 'workspace.server.picker.update')}</span>
              </span>
            </li>
          ]
        : s.projects.map((p) => {
            const root: RemoteRoot = { kind: 'remote', runtimeId: s.runtimeId, runtimeName: s.name, projectId: p.id, projectName: p.name, path: p.path }
            const pinned = picker.pinRemote !== null && picker.pinRemote.runtimeId === s.runtimeId && picker.pinRemote.projectId === p.id
            return (
              <li key={`server:${s.runtimeId}:${p.id}`} role="none" className="git-picker-row">
                <button type="button" role="menuitemradio" aria-checked={pinned} className="git-picker-item" title={p.path} onClick={() => picker.onChooseServer(root)}>
                  <Folder />
                  <span className="git-picker-name">{p.name}</span>
                  <span className="git-picker-meta">{p.path}</span>
                </button>
              </li>
            )
          }))
    ]),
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

/** Asks the picker to open at a paired Runtime's section (프로젝트 열기 after connecting): a new `n` opens it again. */
export type PickerRequest = { runtimeId: string; n: number }

/** The header's root: its name as a button that opens the menu, and the pin while the explorer stays on a folder.
 *  `label` is shown in place of the root's last name: a server project's name, never split by this computer's rules. */
export function ExplorerFolderPicker({
  root,
  picker,
  label,
  request
}: {
  root: string
  picker: ExplorerPicker
  label?: string
  request?: PickerRequest | null
}): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  // 프로젝트 열기 (remote workspace screens design §2.3): the menu opens scrolled to that Runtime's section
  const scrollTo = useRef<string | null>(null)
  useEffect(() => {
    if (!request) return
    scrollTo.current = request.runtimeId
    picker.onMenuOpen()
    setOpen(true)
    // A new request number is a new ask; the picker's handlers are the App's
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n])
  useEffect(() => {
    if (!open || scrollTo.current === null) return
    const id = scrollTo.current
    scrollTo.current = null
    const row = [...(popRef.current?.querySelectorAll<HTMLElement>('[data-runtime]') ?? [])].find((e) => e.dataset.runtime === id)
    row?.scrollIntoView({ block: 'start' })
  })
  const rowRef = useRef<HTMLSpanElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (!rowRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false)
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
  const toggle = (): void => {
    if (!open) picker.onMenuOpen()
    setOpen(!open)
  }
  const name = label ?? folderName(root)
  return (
    <>
      {/* The button sits in the h2 to keep the header's type. The menu is the h2's sibling in the header, so the
          heading holds only the root's name (styles.css, .file-explorer .panel-header > .git-picker-pop) */}
      <h2>
        <span className="fx-head-row" ref={rowRef}>
          <button
            ref={buttonRef}
            type="button"
            className="fx-root-btn"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={t('explorer.picker.label')}
            title={root}
            onClick={toggle}
          >
            {/* The same folder icon as the tree rows: CSS shrinks it to 12px to match the header type scale (10.5px) */}
            <FileIcon {...resolveFolderIcon(name, true)} />
            <span className="fx-root-name">{name}</span>
            <span className="fx-root-caret" aria-hidden="true">
              ▾
            </span>
          </button>
          {(picker.pin !== null || picker.pinRemote !== null) && (
            <button type="button" className="fx-pin" title={t('explorer.pin')} aria-label={t('explorer.pin')} onClick={close(picker.onFollow)}>
              <Pin size={12} />
            </button>
          )}
        </span>
      </h2>
      {open && (
        <div className="git-picker-pop" ref={popRef}>
          <ExplorerFolderMenu
            picker={{
              ...picker,
              onFollow: close(picker.onFollow),
              onChoose: close(picker.onChoose),
              onOpenOther: close(picker.onOpenOther),
              onChooseServer: close(picker.onChooseServer)
            }}
            follow
            openOther
          />
        </div>
      )}
    </>
  )
}

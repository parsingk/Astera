// The Git panel's sidebar (git panel design §3, board 1), read only in G1: the workspace (file status and history),
// branches, tags folded under their count, each remote folded with its branches, and the stashes. A branch, tag or
// remote branch selects its tip in the graph; G3 (design §8) adds a double click to check a branch out and a right
// click for its menu. A stash (design §10) shows its changes on the right, applies on a double click and has a menu.
// G5e adds a + to add a remote, a remote's menu, and the submodules with a chip for each one's state.
import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { GitSidebarRefs, GitStash, GitSubmodule } from '../../../../core/git/panelTypes'
import type { GitSideItem } from '../../lib/gitMenus'
import { useI18n } from '../../i18n/I18nProvider'

export function GitSidebar({
  statusTotal,
  refs,
  view,
  selectedStash,
  onFileStatus,
  onHistory,
  onTip,
  onStash,
  onActivate,
  onMenu,
  onAddRemote,
  submodules,
  onOpenSubmodule
}: {
  statusTotal: number
  refs: GitSidebarRefs | null
  /** Which entry reads as chosen: the uncommitted row is selected, the history, or a stash (selectedStash). */
  view: 'working' | 'history' | 'stash'
  /** The selected stash's hash: stash@{n} shifts, the hash does not. */
  selectedStash: string | null
  onFileStatus: () => void
  onHistory: () => void
  onTip: (hash: string) => void
  /** A click on a stash: shows it in the right column (design §10). */
  onStash: (s: GitStash) => void
  /** A double click: checks a branch or remote branch out (the current branch does nothing), applies a stash. */
  onActivate: (item: GitSideItem) => void
  /** A right click, at the pointer. */
  onMenu: (item: GitSideItem, x: number, y: number) => void
  /** The + on the 원격 heading (design §10). */
  onAddRemote: () => void
  /** The submodules the index records; the section shows only when there are some (design §10, board G5e 2). */
  submodules: GitSubmodule[]
  /** A double click on a submodule with a checkout: opens it in the panel. */
  onOpenSubmodule: (s: GitSubmodule) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const menu = (e: React.MouseEvent, item: GitSideItem): void => {
    e.preventDefault()
    onMenu(item, e.clientX, e.clientY)
  }
  const [tagsOpen, setTagsOpen] = useState(false)
  const [remotesOpen, setRemotesOpen] = useState<ReadonlySet<string>>(new Set())
  const toggleRemote = (name: string): void =>
    setRemotesOpen((cur) => {
      const next = new Set(cur)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })

  return (
    <nav className="git-sidebar" aria-label={t('git.sidebar.label')}>
      <div className="git-side-head">{t('git.sidebar.workspace')}</div>
      <button type="button" className={view === 'working' ? 'git-side-item on' : 'git-side-item'} onClick={onFileStatus}>
        {t('git.sidebar.fileStatus')}
        {statusTotal > 0 && <span className="git-side-count">{statusTotal}</span>}
      </button>
      <button type="button" className={view === 'history' ? 'git-side-item on' : 'git-side-item'} onClick={onHistory}>
        {t('git.sidebar.history')}
      </button>

      <div className="git-side-head">{t('git.sidebar.branches')}</div>
      {refs?.branches.map((b) => (
        <button
          type="button"
          key={b.name}
          className={b.current ? 'git-side-item current' : 'git-side-item'}
          title={b.upstream ? `${b.name} → ${b.upstream}` : b.name}
          onClick={() => onTip(b.tip)}
          onDoubleClick={() => onActivate({ kind: 'branch', row: b })}
          onContextMenu={(e) => menu(e, { kind: 'branch', row: b })}
        >
          <span className="git-side-name">{b.current ? `● ${b.name}` : b.name}</span>
          {b.ahead !== null && b.ahead > 0 && <span className="git-side-ahead">↑{b.ahead}</span>}
          {b.behind !== null && b.behind > 0 && <span className="git-side-behind">↓{b.behind}</span>}
        </button>
      ))}

      <div className="git-side-head">{t('git.sidebar.tags')}</div>
      {refs && refs.tags.length > 0 && (
        <button type="button" className="git-side-item" aria-expanded={tagsOpen} onClick={() => setTagsOpen((v) => !v)}>
          <span className="git-side-caret" aria-hidden="true">
            {tagsOpen ? '▾' : '▸'}
          </span>
          {refs.tags.length === 1 ? t('git.sidebar.tagCountOne') : t('git.sidebar.tagCount', { count: refs.tags.length })}
        </button>
      )}
      {tagsOpen &&
        refs?.tags.map((tag) => (
          <button type="button" key={tag.name} className="git-side-item nested" title={tag.name} onClick={() => onTip(tag.tip)} onContextMenu={(e) => menu(e, { kind: 'tag', name: tag.name })}>
            <span className="git-side-name">{tag.name}</span>
          </button>
        ))}

      <div className="git-side-head with-action">
        {t('git.sidebar.remotes')}
        <button type="button" className="git-side-add" aria-label={t('git.remote.add')} title={t('git.remote.add')} onClick={onAddRemote}>
          <Plus size={12} />
        </button>
      </div>
      {refs?.remotes.map((r) => (
        <div key={r.name}>
          <button
            type="button"
            className="git-side-item"
            aria-expanded={remotesOpen.has(r.name)}
            title={r.url ?? r.name}
            onClick={() => toggleRemote(r.name)}
            onContextMenu={(e) => menu(e, { kind: 'remote', name: r.name })}
          >
            <span className="git-side-caret" aria-hidden="true">
              {remotesOpen.has(r.name) ? '▾' : '▸'}
            </span>
            {r.name}
          </button>
          {remotesOpen.has(r.name) &&
            r.branches.map((b) => (
              <button
                type="button"
                key={b.name}
                className="git-side-item nested"
                title={`${r.name}/${b.name}`}
                onClick={() => onTip(b.tip)}
                onDoubleClick={() => onActivate({ kind: 'remoteBranch', remote: r.name, name: b.name })}
                onContextMenu={(e) => menu(e, { kind: 'remoteBranch', remote: r.name, name: b.name })}
              >
                <span className="git-side-name">{b.name}</span>
              </button>
            ))}
        </div>
      ))}

      <div className="git-side-head">{t('git.sidebar.stashes')}</div>
      {refs?.stashes.map((s) => (
        <button
          type="button"
          key={s.hash}
          className={view === 'stash' && s.hash === selectedStash ? 'git-side-item on' : 'git-side-item'}
          title={`${s.ref}: ${s.message}`}
          onClick={() => onStash(s)}
          onDoubleClick={() => onActivate({ kind: 'stash', stash: s })}
          onContextMenu={(e) => menu(e, { kind: 'stash', stash: s })}
        >
          <span className="git-side-name">{s.message}</span>
        </button>
      ))}

      {submodules.length > 0 && <div className="git-side-head">{t('git.sidebar.submodules')}</div>}
      {submodules.map((s) => (
        <button
          type="button"
          key={s.path}
          className="git-side-item"
          title={s.path}
          onDoubleClick={() => {
            if (s.state !== 'uninitialized') onOpenSubmodule(s)
          }}
          onContextMenu={(e) => menu(e, { kind: 'submodule', sub: s })}
        >
          <span className="git-side-name">{s.path}</span>
          {s.state !== 'ok' && <span className={`git-side-chip ${s.state}`}>{t(`git.submodule.state.${s.state}`)}</span>}
        </button>
      ))}
    </nav>
  )
}

// The Git panel's sidebar (git panel design §3, board 1), read only in G1: the workspace (file status and history),
// branches, tags folded under their count, each remote folded with its branches, and the stashes. A branch, tag or
// remote branch selects its tip in the graph.
import { useState } from 'react'
import type { GitSidebarRefs } from '../../../../core/git/panelTypes'
import { useI18n } from '../../i18n/I18nProvider'

export function GitSidebar({
  statusTotal,
  refs,
  view,
  onFileStatus,
  onHistory,
  onTip
}: {
  statusTotal: number
  refs: GitSidebarRefs | null
  /** Which workspace entry reads as chosen: the uncommitted row is selected, or the history. */
  view: 'working' | 'history'
  onFileStatus: () => void
  onHistory: () => void
  onTip: (hash: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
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
          <button type="button" key={tag.name} className="git-side-item nested" title={tag.name} onClick={() => onTip(tag.tip)}>
            <span className="git-side-name">{tag.name}</span>
          </button>
        ))}

      <div className="git-side-head">{t('git.sidebar.remotes')}</div>
      {refs?.remotes.map((r) => (
        <div key={r.name}>
          <button type="button" className="git-side-item" aria-expanded={remotesOpen.has(r.name)} onClick={() => toggleRemote(r.name)}>
            <span className="git-side-caret" aria-hidden="true">
              {remotesOpen.has(r.name) ? '▾' : '▸'}
            </span>
            {r.name}
          </button>
          {remotesOpen.has(r.name) &&
            r.branches.map((b) => (
              <button type="button" key={b.name} className="git-side-item nested" title={`${r.name}/${b.name}`} onClick={() => onTip(b.tip)}>
                <span className="git-side-name">{b.name}</span>
              </button>
            ))}
        </div>
      ))}

      <div className="git-side-head">{t('git.sidebar.stashes')}</div>
      {refs?.stashes.map((s) => (
        <div key={s.ref} className="git-side-item static" title={`${s.ref}: ${s.message}`}>
          <span className="git-side-name">{s.message}</span>
        </div>
      ))}
    </nav>
  )
}

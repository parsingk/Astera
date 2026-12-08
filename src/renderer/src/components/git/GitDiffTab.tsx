// One file's diff from the Git panel, as a work-area tab (git panel design §6): a commit against its first parent, the
// index against HEAD, or the work tree against the index. A commit's diff never changes; the other two read again when
// the work tree changes and when the tab is shown again, keeping the scroll where they can. Read only in G1.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { GitDiffReply, GitDiffTarget } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { DIFF_ROWS_STEP, diffLines } from '../../lib/diffLines'
import { gitSideBySideRows } from '../../lib/gitSideBySide'
import { DiffView } from '../DiffView'
import { onFileChanges } from '../../lib/fileChanges'
import { batchTouches } from '../../lib/gitPanelModel'
import { useI18n } from '../../i18n/I18nProvider'

const VIEW_KEY = 'astera.git.diffView'
/** A burst of repository or file events reads once. */
const REREAD_DELAY = 200
type View = 'unified' | 'split'

const savedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'split' ? 'split' : 'unified'
  } catch {
    return 'unified'
  }
}

/** The tab's title: the file name, and the side dimmed after it (a commit's short hash, 작업 중 or 스테이징됨). */
export function gitDiffTitle(t: GitDiffTarget, tr: (key: MessageKey) => string): { name: string; side: string } {
  const name = t.path.split('/').pop() || t.path
  const side = typeof t.side === 'object' ? t.side.commit.slice(0, 8) : tr(t.side === 'working' ? 'git.diff.side.working' : 'git.diff.side.staged')
  return { name, side }
}

/** Where the next (or previous) change starts from scroll position `top`, among the changes' `tops`; null for none. */
export function nextHunkTop(tops: number[], top: number, dir: 'next' | 'prev'): number | null {
  if (dir === 'next') return tops.find((y) => y > top + 1) ?? null
  for (let i = tops.length - 1; i >= 0; i--) if (tops[i] < top - 1) return tops[i]
  return null
}

type Read = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; reply: GitDiffReply }

export function GitDiffTab({ target, visible }: { target: GitDiffTarget; visible: boolean }): React.JSX.Element {
  const { t } = useI18n()
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [view, setView] = useState<View>(savedView)
  const [shown, setShown] = useState(DIFF_ROWS_STEP)
  const bodyRef = useRef<HTMLDivElement>(null)
  const live = typeof target.side !== 'object'
  const key = JSON.stringify(target)

  // Only the latest read lands: an older reply arriving last must not put back an older diff
  const asked = useRef(0)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const load = useCallback(async (): Promise<void> => {
    const n = ++asked.current
    const top = bodyRef.current?.scrollTop ?? 0
    const reply = await window.api.gitPanel.diff(target).catch(() => null)
    if (n !== asked.current) return
    setRead(reply ? { kind: 'ready', reply } : { kind: 'failed' })
    requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = top
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!live) return
    let timer: ReturnType<typeof setTimeout> | undefined
    // A hidden tab reads nothing now: it reads every time it is shown again (below)
    const soon = (): void => {
      if (!visibleRef.current) return
      clearTimeout(timer)
      timer = setTimeout(() => void load(), REREAD_DELAY)
    }
    const offPanel = window.api.on('gitPanel:changed', soon)
    // The work tree's own edits (an agent's) come through the file watcher, not the git watcher
    const offFiles = onFileChanges((b) => {
      if (batchTouches(target.root, b)) soon()
    })
    return () => {
      clearTimeout(timer)
      offPanel()
      offFiles()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, load])
  const wasVisible = useRef(visible)
  useEffect(() => {
    if (visible && !wasVisible.current && live) void load()
    wasVisible.current = visible
  }, [visible, live, load])

  const rows = useMemo(() => (read.kind === 'ready' ? diffLines(read.reply.diff) : []), [read])
  const split = useMemo(() => (view === 'split' ? gitSideBySideRows(rows) : []), [rows, view])
  const added = rows.filter((r) => r.kind === 'add').length
  const removed = rows.filter((r) => r.kind === 'del').length
  const { name } = gitDiffTitle(target, t)
  const slash = target.path.lastIndexOf('/')
  const dir = slash < 0 ? '' : target.path.slice(0, slash + 1)
  const side = gitDiffTitle(target, t).side

  const choose = (v: View): void => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // the view just is not remembered
    }
  }
  const jump = (dir: 'next' | 'prev'): void => {
    const body = bodyRef.current
    if (!body) return
    const base = body.getBoundingClientRect().top - body.scrollTop
    const tops = [...body.querySelectorAll<HTMLElement>('.diff-hunk')].map((el) => el.getBoundingClientRect().top - base)
    const to = nextHunkTop(tops, body.scrollTop, dir)
    if (to !== null) body.scrollTop = to
  }

  const reply = read.kind === 'ready' ? read.reply : null
  return (
    <div className="git-diff-tab">
      <div className="git-diff-head">
        <span className="git-diff-path" title={target.path}>
          <span className="git-diff-dir">{dir}</span>
          <span className="git-diff-name">{name}</span>
        </span>
        <span className="git-diff-side">{side}</span>
        {reply && !reply.binary && (
          <span className="git-diff-counts">
            <span className="git-add">+{added}</span>
            <span className="git-del">−{removed}</span>
          </span>
        )}
        <span className="git-spacer" />
        <span className="git-seg" role="group">
          <button type="button" className={view === 'unified' ? 'git-seg-btn on' : 'git-seg-btn'} aria-pressed={view === 'unified'} onClick={() => choose('unified')}>
            {t('git.diff.unified')}
          </button>
          <button type="button" className={view === 'split' ? 'git-seg-btn on' : 'git-seg-btn'} aria-pressed={view === 'split'} onClick={() => choose('split')}>
            {t('git.diff.split')}
          </button>
        </span>
        <button type="button" className="icon-btn" title={t('git.diff.prev')} aria-label={t('git.diff.prev')} onClick={() => jump('prev')}>
          <ChevronUp size={14} />
        </button>
        <button type="button" className="icon-btn" title={t('git.diff.next')} aria-label={t('git.diff.next')} onClick={() => jump('next')}>
          <ChevronDown size={14} />
        </button>
      </div>
      <div className="git-diff-body" ref={bodyRef}>
        {read.kind === 'loading' && <p className="git-note">{t('git.diff.loading')}</p>}
        {read.kind === 'failed' && <p className="git-note">{t('git.diff.failed')}</p>}
        {reply && reply.diff === '' && !reply.binary && <p className="git-note">{reply.folder ? t('git.diff.folder') : t('git.diff.gone')}</p>}
        {reply && (reply.diff !== '' || reply.binary) && (view === 'unified' || reply.binary ? (
          <DiffView diff={reply.diff} truncated={reply.truncated} binary={reply.binary} />
        ) : (
          <div className="diff-view">
            {reply.truncated && <p className="modal-hint">{t('jobs.changes.truncated')}</p>}
            <table className="diff-table git-diff-split">
              <tbody>
                {split.slice(0, shown).map((r, i) =>
                  'hunk' in r ? (
                    <tr key={i} className="diff-row diff-hunk">
                      <td colSpan={4} className="diff-text">{r.hunk}</td>
                    </tr>
                  ) : (
                    <tr key={i} className="diff-row">
                      <td className="diff-no">{r.left.kind === 'empty' ? '' : r.left.no}</td>
                      <td className={`diff-text diff-${r.left.kind}`}>{r.left.text.slice(1)}</td>
                      <td className="diff-no">{r.right.kind === 'empty' ? '' : r.right.no}</td>
                      <td className={`diff-text diff-${r.right.kind}`}>{r.right.text.slice(1)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
            {split.length > shown && (
              <button type="button" className="detail-completion-head diff-more" onClick={() => setShown((n) => n + DIFF_ROWS_STEP)}>
                {t('jobs.changes.moreRows', { count: Math.min(DIFF_ROWS_STEP, split.length - shown), left: split.length - shown })}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

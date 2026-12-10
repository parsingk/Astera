// A file's blame in the upper work area (git panel design §10, board G5c 1): the commit, author and date written once
// per run of lines from one commit, lines not committed yet as 커밋 안 됨, a click picks the line's commit in the Git
// panel below, and 파일 기록 opens the file's history there. At a commit it never changes; on the work tree it reads
// again as the files change, as a working diff tab does.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GitBlame, GitBlameCommit, GitBlameTarget } from '../../../../core/git/panelTypes'
import type { MessageKey } from '../../../../core/i18n'
import { onFileChanges } from '../../lib/fileChanges'
import { batchHasFile, blameRows, commitDate, visibleRange } from '../../lib/gitPanelModel'
import { useI18n } from '../../i18n/I18nProvider'
import { splitPath } from './fileRow'

const REREAD_DELAY = 200
/** One blame line, px: shorter than a graph row, as code reads in runs. */
const BLAME_ROW_H = 20

type Row = ReturnType<typeof blameRows>[number]
type Read = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; blame: GitBlame }

/** The tab's name: the file's, with Blame and what it blames (작업 트리, or the commit's short hash) beside it where a
 *  diff tab shows its side, so two blames of one file tell apart. */
export function gitBlameTitle(t: GitBlameTarget, tr: (key: MessageKey) => string): { name: string; side: string } {
  return { name: splitPath(t.path).name, side: `${tr('git.blame.tab')} · ${t.rev === 'working' ? tr('git.blame.sideWorking') : t.rev.slice(0, 7)}` }
}

/** The folder and name, what is blamed (the work tree or a commit) and how many commits, and 파일 기록. */
export function BlameHead({ target, commits, onHistory }: { target: GitBlameTarget; commits: number | null; onHistory: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const { dir, name } = splitPath(target.path)
  return (
    <div className="git-diff-head">
      <span className="git-diff-path" title={target.path}>
        <span className="git-diff-dir">{dir}</span>
        <span className="git-diff-name">{name}</span>
      </span>
      <span className="git-faint">
        {target.rev === 'working' ? t('git.blame.atWorking') : t('git.blame.atCommit', { hash: target.rev.slice(0, 8) })}
        {commits !== null && ` · ${t('git.blame.commits', { count: commits })}`}
      </span>
      <span className="git-spacer" />
      <button type="button" className="git-blame-history" onClick={onHistory}>
        {t('git.blame.history')}
      </button>
    </div>
  )
}

/** Rows start to end (the ones in view). selected: the commit picked, null for the lines not committed yet. */
export function BlameLines({
  rows,
  commits,
  selected,
  start,
  end,
  onPick
}: {
  rows: Row[]
  commits: Record<string, GitBlameCommit>
  selected: string | null | undefined
  start: number
  end: number
  onPick: (hash: string | null) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const now = Date.now()
  const out: React.JSX.Element[] = []
  for (let i = start; i < end; i++) {
    const r = rows[i]
    const c = r.hash !== null ? commits[r.hash] : undefined
    const when = c ? commitDate(c.time, now) : ''
    const title = r.hash === null ? t('git.blame.uncommitted') : `${r.hash.slice(0, 8)} · ${c?.author ?? ''} · ${when}\n${c?.summary ?? ''}`
    out.push(
      <div key={i} className={'git-blame-row' + (r.first ? ' first' : '') + (selected !== undefined && r.hash === selected ? ' on' : '')} onClick={() => onPick(r.hash)}>
        <span className="git-blame-gutter" title={title}>
          {r.first &&
            (r.hash === null ? (
              <span className="git-blame-uncommitted">{t('git.blame.uncommitted')}</span>
            ) : (
              <>
                <span className="git-blame-hash">{r.hash.slice(0, 7)}</span>
                <span className="git-blame-author">{c?.author ?? ''}</span>
                <span className="git-blame-date">{when}</span>
              </>
            ))}
        </span>
        <span className="git-blame-num">{i + 1}</span>
        <span className="git-blame-text">{r.text}</span>
      </div>
    )
  }
  return <>{out}</>
}

export function GitBlameTab({
  target,
  visible,
  onCommit,
  onWorking,
  onHistory
}: {
  target: GitBlameTarget
  visible: boolean
  /** A committed line was clicked: the Git panel picks that commit. */
  onCommit: (hash: string) => void
  /** A line not committed yet was clicked: the Git panel shows the uncommitted changes. */
  onWorking: () => void
  onHistory: () => void
}): React.JSX.Element {
  const { t } = useI18n()
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [selected, setSelected] = useState<string | null | undefined>(undefined)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(400)
  const bodyRef = useRef<HTMLDivElement>(null)
  const live = target.rev === 'working'
  const key = JSON.stringify(target)

  // Only the latest read lands: an older reply arriving last must not put back an older blame
  const asked = useRef(0)
  // One blame at a time (a long history takes seconds, and git keeps running after its reply is ignored): a change
  // during a read marks it stale, and it reads once more after
  const running = useRef(false)
  const stale = useRef(false)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const load = useCallback(async (): Promise<void> => {
    if (running.current) {
      stale.current = true
      return
    }
    running.current = true
    try {
      do {
        stale.current = false
        const n = ++asked.current
        const blame = await window.api.gitPanel.blame(target.root, { rev: target.rev, path: target.path }).catch(() => null)
        if (n !== asked.current) return
        const top = bodyRef.current?.scrollTop ?? 0
        setRead(blame ? { kind: 'ready', blame } : { kind: 'failed' })
        requestAnimationFrame(() => {
          if (bodyRef.current) bodyRef.current.scrollTop = top
        })
      } while (stale.current)
    } finally {
      running.current = false
    }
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
    // The file's own edits (an agent's) come through the file watcher, not the git watcher
    const offFiles = onFileChanges((b) => {
      if (batchHasFile(target.root, target.path, b)) soon()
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

  const lines = read.kind === 'ready' && read.blame.kind === 'lines' ? read.blame : null
  const rows = useMemo(() => (lines ? blameRows(lines.lines) : []), [lines])
  const commits = useMemo(() => (lines ? new Set(lines.lines.flatMap((l) => (l.hash !== null ? [l.hash] : []))).size : null), [lines])
  const range = visibleRange(scrollTop, viewH, rows.length, 20, BLAME_ROW_H)

  // A hidden slot loses its scroll position: the last one the person made comes back when shown
  const lastTop = useRef(0)
  const drawn = lines !== null
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (visible && body) body.scrollTop = lastTop.current
  }, [visible, drawn])
  useEffect(() => {
    const body = bodyRef.current
    if (!body || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewH(body.clientHeight))
    ro.observe(body)
    return () => ro.disconnect()
  }, [drawn])

  let note: string | null = null
  if (read.kind === 'loading') note = t('git.blame.reading')
  else if (read.kind === 'failed') note = t('git.blame.failed')
  else if (read.blame.kind === 'tooBig') note = t('git.blame.tooBig')
  else if (read.blame.kind === 'binary') note = t('git.blame.binary')
  else if (read.blame.kind === 'ignoreRevs') note = t('git.blame.ignoreRevs', { file: read.blame.file })

  return (
    <div className="git-diff-tab git-blame-tab">
      <BlameHead target={target} commits={commits} onHistory={onHistory} />
      {note !== null || lines === null ? (
        <p className="git-note">{note ?? t('git.blame.failed')}</p>
      ) : (
        <div
          className="git-blame-body"
          ref={bodyRef}
          onScroll={(e) => {
            // A hidden tab's scroll is the browser's doing, not the person's: keep the last one they made
            if (!visible) return
            lastTop.current = e.currentTarget.scrollTop
            setScrollTop(e.currentTarget.scrollTop)
          }}
        >
          <div style={{ height: range.start * BLAME_ROW_H }} />
          <BlameLines
            rows={rows}
            commits={lines.commits}
            selected={selected}
            start={range.start}
            end={range.end}
            onPick={(hash) => {
              setSelected(hash)
              if (hash === null) onWorking()
              else onCommit(hash)
            }}
          />
          <div style={{ height: (rows.length - range.end) * BLAME_ROW_H }} />
        </div>
      )}
    </div>
  )
}

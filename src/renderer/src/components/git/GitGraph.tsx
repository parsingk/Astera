// The Git panel's history table (git panel design §4): graph, description with ref chips, date, author and short hash,
// 26px rows drawn only while in view, the uncommitted row first when the work tree has changes, and the next page read
// as the person nears the end. Each row draws its own graph cell, so no single drawing grows with the history.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GraphRow } from '../../../../core/git/graph'
import { laneColor } from '../../../../core/git/laneColors'
import type { GitCommitRow, GitRefChip } from '../../../../core/git/panelTypes'
import { GIT_ROW_H, GRAPH_W, clickSelection, commitDate, graphColumnWidth, scrollToShow, visibleRange, workingLane, type GitSelection } from '../../lib/gitPanelModel'
import { useI18n } from '../../i18n/I18nProvider'
import { Select } from '../Select'
import { dragWidth } from './ResizableColumn'

const LANE_W = 12
const MID = GIT_ROW_H / 2
const laneX = (lane: number): number => 8 + lane * LANE_W
/** The next page is asked for this many rows before the end. */
const NEAR_END = 50
/** The graph column's width as the person dragged it; none until they do (it fits its lanes then). */
const GRAPH_W_KEY = 'astera.git.graphW'
const RESIZE_STEP = 16
const savedGraphW = (): number | null => {
  try {
    const v = localStorage.getItem(GRAPH_W_KEY)
    return v !== null && Number.isFinite(Number(v)) ? Number(v) : null
  } catch {
    return null
  }
}

/** A line from lane `a` at height `y1` to lane `b` at `y2`: straight in one lane, a curve between two. */
const seg = (a: number, y1: number, b: number, y2: number): string => {
  const x1 = laneX(a)
  const x2 = laneX(b)
  if (a === b) return `M${x1} ${y1}V${y2}`
  const ym = (y1 + y2) / 2
  return `M${x1} ${y1}C${x1} ${ym} ${x2} ${ym} ${x2} ${y2}`
}

/** The dashed line from the uncommitted row to HEAD, as each row draws its part: the node itself, a line passing
 *  through, or the end joining HEAD's node. */
type WorkingMark = { node: number; down: boolean } | { pass: number } | { join: number; to: number } | null

function GraphCell({ g, width, mark, merge }: { g: GraphRow | null; width: number; mark: WorkingMark; merge: boolean }): React.JSX.Element {
  return (
    <svg className="git-graph-cell" width={width} height={GIT_ROW_H} aria-hidden="true">
      {g?.up.map((e, i) => <path key={`u${i}`} d={seg(e.from, 0, e.to, MID)} stroke={laneColor(e.color)} />)}
      {g?.down.map((e, i) => <path key={`d${i}`} d={seg(e.from, MID, e.to, GIT_ROW_H)} stroke={laneColor(e.color)} />)}
      {mark && 'pass' in mark && <path className="git-working-line" d={seg(mark.pass, 0, mark.pass, GIT_ROW_H)} />}
      {mark && 'join' in mark && <path className="git-working-line" d={seg(mark.join, 0, mark.to, MID)} />}
      {mark && 'node' in mark && mark.down && <path className="git-working-line" d={seg(mark.node, MID, mark.node, GIT_ROW_H)} />}
      {mark && 'node' in mark && <circle className="git-working-node" cx={laneX(mark.node)} cy={MID} r={4} />}
      {g &&
        (merge ? (
          <circle cx={laneX(g.lane)} cy={MID} r={4} fill="var(--panel)" stroke={laneColor(g.color)} strokeWidth={2} />
        ) : (
          <circle cx={laneX(g.lane)} cy={MID} r={4} fill={laneColor(g.color)} />
        ))}
    </svg>
  )
}

/** `text` with each place it holds `needle` marked, case ignored (a search's match, design §10). */
function hit(text: string, needle: string | undefined): React.ReactNode {
  if (!needle) return text
  const lower = text.toLowerCase()
  const n = needle.toLowerCase()
  // A letter whose lower case is longer (İ) would put the marks in the wrong place
  if (lower.length !== text.length) return text
  const out: React.ReactNode[] = []
  let from = 0
  for (let at = lower.indexOf(n); at >= 0; at = lower.indexOf(n, from)) {
    if (at > from) out.push(text.slice(from, at))
    out.push(
      <mark key={at} className="git-hit">
        {text.slice(at, at + n.length)}
      </mark>
    )
    from = at + n.length
  }
  if (from === 0) return text
  out.push(text.slice(from))
  return out
}

/** The short hash, its start marked when the hash starts with `needle`, as a search finds a hash. */
function hashHit(hash: string, needle: string | undefined): React.ReactNode {
  const short = hash.slice(0, 8)
  if (!needle || !hash.startsWith(needle.toLowerCase())) return short
  const k = Math.min(8, needle.length)
  return (
    <>
      <mark className="git-hit">{short.slice(0, k)}</mark>
      {short.slice(k)}
    </>
  )
}

function Chip({ chip }: { chip: GitRefChip }): React.JSX.Element {
  if (chip.kind === 'head') return <span className="git-chip head">HEAD</span>
  return (
    <span className={chip.current ? `git-chip ${chip.kind} current` : `git-chip ${chip.kind}`} title={chip.name}>
      {chip.current ? `● ${chip.name}` : chip.name}
    </span>
  )
}

export function GitGraph({
  rows,
  graph,
  head,
  statusTotal,
  selected,
  onSelect,
  loading,
  more,
  onNearEnd,
  reveal,
  shown,
  scope,
  onScope,
  onRowMenu,
  plain = false,
  highlight,
  notes,
  bar
}: {
  rows: GitCommitRow[]
  graph: GraphRow[]
  /** HEAD's hash; null with no commit yet. */
  head: string | null
  /** The work tree's changes: the uncommitted row shows above 0. */
  statusTotal: number
  selected: GitSelection | null
  onSelect: (s: GitSelection) => void
  loading: boolean
  more: boolean
  onNearEnd: () => void
  /** Scroll the commit at `index` into view; `n` changes for each ask. */
  reveal: { index: number; n: number } | null
  /** The panel shows: the list goes back to where it was (a body moved out of the page and back loses its scroll). */
  shown: boolean
  scope: 'all' | 'current'
  onScope: (s: 'all' | 'current') => void
  /** A right click on a commit row, at the pointer: the row is selected first. compareWith: the commit selected before,
   *  which 두 커밋 비교에 추가 compares it with. */
  onRowMenu: (hash: string, x: number, y: number, compareWith: string | null) => void
  /** Rows that are not one history (a search's matches, a file's commits): dots with no lines, no uncommitted row. */
  plain?: boolean
  /** A search's text, marked where the subject, the author or the hash's start holds it. */
  highlight?: string
  /** A chip after a row's ref chips, by hash (a file history's rename). */
  notes?: Record<string, string>
  /** Above the headings: what the rows are (a search's or a file history's result bar). */
  bar?: React.ReactNode
}): React.JSX.Element {
  const { t } = useI18n()
  const bodyRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const lastTop = useRef(0)
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (shown && body) body.scrollTop = lastTop.current
  }, [shown])
  const [viewH, setViewH] = useState(400)
  useEffect(() => {
    const body = bodyRef.current
    if (!body || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewH(body.clientHeight))
    ro.observe(body)
    return () => ro.disconnect()
  }, [])

  const offset = !plain && statusTotal > 0 ? 1 : 0
  const total = offset + rows.length + (loading ? 1 : 0)
  const range = visibleRange(scrollTop, viewH, total)
  const headIndex = head === null ? -1 : rows.findIndex((r) => r.hash === head)
  const wLane = workingLane(graph, headIndex)
  // One width for the whole column, so the description does not move as rows scroll by: what the lanes need, unless
  // the person dragged the heading's edge
  const needed = useMemo(() => {
    let lanes = offset > 0 ? wLane + 1 : 1
    for (const g of graph) lanes = Math.max(lanes, g.width)
    return laneX(lanes - 1) + 10
  }, [graph, offset, wLane])
  const [chosenW, setChosenW] = useState<number | null>(savedGraphW)
  const width = graphColumnWidth(needed, chosenW)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])
  const chooseWidth = (w: number): void => {
    setChosenW(w)
    try {
      localStorage.setItem(GRAPH_W_KEY, String(w))
    } catch {
      // the width just is not remembered
    }
  }
  const onResizeDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    if (dragCleanup.current) return
    dragCleanup.current = dragWidth(e, {
      startW: width,
      sign: 1,
      min: GRAPH_W.min,
      max: GRAPH_W.max,
      onWidth: setChosenW,
      onEnd: (w) => {
        dragCleanup.current = null
        chooseWidth(w)
      }
    })
  }
  const onResizeKey = (e: React.KeyboardEvent): void => {
    const delta = e.key === 'ArrowLeft' ? -RESIZE_STEP : e.key === 'ArrowRight' ? RESIZE_STEP : 0
    if (delta === 0) return
    e.preventDefault()
    chooseWidth(graphColumnWidth(needed, width + delta))
  }

  useEffect(() => {
    if (more && !loading && range.end >= offset + rows.length - NEAR_END) onNearEnd()
  }, [range.end, rows.length, offset, more, loading, onNearEnd])

  const show = (index: number, mode: 'nearest' | 'center' = 'nearest'): void => {
    const body = bodyRef.current
    if (!body) return
    body.scrollTop = scrollToShow(index, body.scrollTop, body.clientHeight, mode)
  }
  // Each reveal once: the panel hands back an old one when a search or file history closes, and its index may have moved
  const revealed = useRef<number | null>(null)
  useEffect(() => {
    if (!reveal || reveal.n === revealed.current) return
    revealed.current = reveal.n
    show(offset + reveal.index, 'center')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.n])

  // A compare marks both rows; the arrow keys go on from its newer one
  const selectedIndex =
    selected === null || selected.kind === 'stash' ? -1 : selected.kind === 'working' ? (offset > 0 ? 0 : -1) : (() => {
      const want = selected.kind === 'compare' ? selected.to : selected.hash
      const i = rows.findIndex((r) => r.hash === want)
      return i < 0 ? -1 : offset + i
    })()
  const compared = selected?.kind === 'compare' ? selected : null
  const selectAt = (index: number, mod = false): void => {
    if (index < offset) onSelect({ kind: 'working' })
    else if (index - offset < rows.length) onSelect(clickSelection(selected, rows[index - offset].hash, rows, mod))
    show(index)
  }
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const last = offset + rows.length - 1
    if (last < 0) return
    const next = selectedIndex < 0 ? 0 : Math.max(0, Math.min(last, selectedIndex + (e.key === 'ArrowDown' ? 1 : -1)))
    selectAt(next)
  }

  const now = Date.now()
  const drawn: React.ReactNode[] = []
  for (let i = range.start; i < range.end; i++) {
    const on = i === selectedIndex
    if (i < offset) {
      drawn.push(
        <div key="working" className={on ? 'git-row working on' : 'git-row working'} role="option" aria-selected={on} onClick={() => selectAt(i)}>
          <span className="git-cell-graph" style={{ width }}>
            <GraphCell g={null} width={width} mark={{ node: wLane, down: headIndex >= 0 }} merge={false} />
          </span>
          <span className="git-cell-desc">{t('git.graph.uncommitted', { count: statusTotal })}</span>
          <span className="git-cell-date" />
          <span className="git-cell-author" />
          <span className="git-cell-hash" />
        </div>
      )
      continue
    }
    const k = i - offset
    if (k >= rows.length) {
      drawn.push(
        <div key="loading" className="git-row loading" role="option" aria-selected={false}>
          <span className="git-cell-graph" style={{ width }} />
          <span className="git-cell-desc">{t('git.graph.loading')}</span>
        </div>
      )
      continue
    }
    const r = rows[k]
    const mark: WorkingMark =
      offset === 0 || headIndex < 0 ? null : k < headIndex ? { pass: wLane } : k === headIndex ? { join: wLane, to: graph[k].lane } : null
    const rowOn = compared ? r.hash === compared.from || r.hash === compared.to : on
    const note = notes?.[r.hash]
    const before = selected?.kind === 'commit' && selected.hash !== r.hash ? selected.hash : null
    drawn.push(
      <div key={r.hash} className={rowOn ? 'git-row on' : 'git-row'} role="option" aria-selected={rowOn} onClick={(e) => selectAt(i, e.ctrlKey || e.metaKey)} onContextMenu={(e) => { e.preventDefault(); selectAt(i); onRowMenu(r.hash, e.clientX, e.clientY, before) }}>
        <span className="git-cell-graph" style={{ width }}>
          <GraphCell g={graph[k] ?? null} width={width} mark={mark} merge={r.parents.length > 1} />
        </span>
        <span className="git-cell-desc">
          {r.refs.map((c) => (
            <Chip key={`${c.kind}:${c.name}`} chip={c} />
          ))}
          {note !== undefined && (
            <span className="git-chip note" title={note}>
              {note}
            </span>
          )}
          <span className="git-subject" title={r.subject}>
            {hit(r.subject, highlight)}
          </span>
        </span>
        <span className="git-cell-date">{commitDate(r.time, now)}</span>
        <span className="git-cell-author" title={r.email}>
          {hit(r.author, highlight)}
        </span>
        <span className="git-cell-hash">{hashHit(r.hash, highlight)}</span>
      </div>
    )
  }

  return (
    <div className="git-graph">
      {bar}
      <div className="git-graph-head">
        <span className="git-cell-graph" style={{ width }}>
          {t('git.graph.col.graph')}
          <span
            className="git-col-resizer right"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('git.resizeGraph')}
            aria-valuemin={GRAPH_W.min}
            aria-valuemax={GRAPH_W.max}
            aria-valuenow={width}
            tabIndex={0}
            onPointerDown={onResizeDown}
            onKeyDown={onResizeKey}
          />
        </span>
        {/* The scope sits at the description heading's end: it takes room from that column only, so the headings
            after it stay over their cells */}
        <span className="git-cell-desc">
          {t('git.graph.col.description')}
          <span className="git-graph-scope">
            <Select
              className="dense git-scope"
              ariaLabel={t('git.graph.scope')}
              items={[
                { value: 'all', label: t('git.graph.scope.all') },
                { value: 'current', label: t('git.graph.scope.current') }
              ]}
              value={scope}
              onChange={(v) => onScope(v === 'current' ? 'current' : 'all')}
              noCheck
            />
          </span>
        </span>
        <span className="git-cell-date">{t('git.graph.col.date')}</span>
        <span className="git-cell-author">{t('git.graph.col.author')}</span>
        <span className="git-cell-hash">{t('git.graph.col.commit')}</span>
      </div>
      <div
        className="git-graph-body"
        ref={bodyRef}
        role="listbox"
        aria-label={t('git.graph.label')}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          // A hidden list's scroll is the browser's doing, not the person's: keep the last one they made
          if (!shown) return
          lastTop.current = e.currentTarget.scrollTop
          setScrollTop(e.currentTarget.scrollTop)
        }}
      >
        <div style={{ height: range.start * GIT_ROW_H }} />
        {drawn}
        <div style={{ height: (total - range.end) * GIT_ROW_H }} />
      </div>
    </div>
  )
}

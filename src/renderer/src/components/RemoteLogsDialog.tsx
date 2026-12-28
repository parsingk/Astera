// The window of a remote's logs (remote logs and diagnosis design §5.4): its logs on the left, the one picked on the right,
// newest at the bottom, with new lines as they come. The view is pure; what it reads is lib/remoteLogs.ts, over the link or,
// while the remote's Astera is off, over SSH (main decides).
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { MessageKey } from '../../../core/i18n'
import type { LogEntry, LogGroup } from '../../../core/diagnostics/types'
import { sizeText } from '../../../core/remote/outputs'
import { useI18n } from '../i18n/I18nProvider'
import { backdropProps } from '../lib/backdrop'
import { useDialogFocus } from '../lib/dialogFocus'
import { GAP, LOG_FOLLOW_MS, agoText, createFinder, createLogView, shownBlocks, textOf, type Found, type LogBlock, type LogHit, type LogViewState } from '../lib/remoteLogs'
import { toast } from '../lib/toast'
import { failureLine } from './remoteRuntimesText'

type T = (key: MessageKey, params?: Record<string, string | number>) => string
type Refusal = { code: string; message: string }

const GROUPS: readonly LogGroup[] = ['astera', 'plugin', 'lsp']
/** Astera's own logs this version has a name for. A later remote's others go by the name they are asked for by. */
const NAMED: ReadonlySet<string> = new Set(['host', 'host-stderr', 'gateway', 'mcp-http', 'rolling', 'slack'])
/** This close to the end still counts as the bottom: a zoomed page scrolls in fractions of a pixel. */
const BOTTOM_SLACK = 4
/** How long after the last key a search runs: it may read the rest of the log first. */
const SEARCH_AFTER_MS = 250
/** How long after a list that could not be read it is asked for again, at first and at most. */
const LIST_AGAIN_MS = 5_000
const LIST_AGAIN_MAX_MS = 60_000

const labelOf = (l: LogEntry, t: T): string => l.label ?? (NAMED.has(l.name) ? t(`settings.remote.logs.name.${l.name}` as MessageKey) : l.name)

/** What a search found, with the length of what it looked for; `reading` while the log is still read for it. */
export type LogSearch = (Found & { length: number }) | 'reading' | null
const NONE: readonly LogHit[] = []
/** The search as it stands. It is over the whole log, so it says nothing of a part: only once the log is read to its
 *  start, or as far as it can be had, and only of the words that are in the field now. */
export function searchOf(a: { typed: string; query: string; view: LogViewState | null; blocks: readonly LogBlock[]; find: ReturnType<typeof createFinder> }): LogSearch {
  if (a.typed === '') return null
  const whole = a.view !== null && a.view.phase !== 'reading' && !a.view.loading && (a.view.atStart || a.view.error !== null)
  return a.typed !== a.query || !whole ? 'reading' : { ...a.find(a.blocks, a.query), length: a.query.length }
}
export const copyText = (selected: string, view: Pick<LogViewState, 'blocks' | 'tail'>): string => (selected !== '' ? selected : textOf(view))
/** Whether the view goes on following the end of the log after it scrolled, from `before` to where it is now: at the end,
 *  or not moved up from it. What is under it may have grown meanwhile, which is nobody's scrolling. */
export const stillPinned = (pinned: boolean, before: number, now: { top: number; height: number; all: number }): boolean =>
  now.top + now.height >= now.all - BOTTOM_SLACK || (pinned && now.top >= before)
/** What is selected in the log itself: a selection that goes on outside it is not of the log. */
const selectedIn = (body: Element | null | undefined): string => {
  const s = window.getSelection()
  return body && s && s.rangeCount > 0 && body.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString() : ''
}

function LineText({ text, hits, length, current }: { text: string; hits: readonly LogHit[]; length: number; current: LogHit | null }): React.JSX.Element {
  if (hits.length === 0) return <>{text}</>
  const out: React.ReactNode[] = []
  let from = 0
  for (const h of hits) {
    if (h.at > from) out.push(text.slice(from, h.at))
    out.push(
      <mark key={h.at} {...(h === current ? { className: 'is-current' } : {})}>
        {text.slice(h.at, h.at + length)}
      </mark>
    )
    from = h.at + length
  }
  out.push(text.slice(from))
  return <>{out}</>
}

/** Some lines of the log. Out of view the browser keeps only their place (`content-visibility`), and a block that did not
 *  change is not drawn again. `current`: the hit the search is at, when it is in here. */
const Block = memo(function Block({ block, hits, length, current }: { block: LogBlock; hits: readonly LogHit[]; length: number; current: LogHit | null }): React.JSX.Element {
  return (
    <div className="remote-log-block" data-block={block.id} style={{ containIntrinsicSize: `auto ${block.lines.length * 20}px` }}>
      {block.gap && <div className="remote-log-gap">{GAP}</div>}
      {block.lines.map((l, i) => (
        <div key={i} className="remote-log-line">
          <span className="remote-log-time">{l.time === null ? '' : `${l.time} `}</span>
          <span className="remote-log-text">
            <LineText text={l.text} hits={hits === NONE ? NONE : hits.filter((h) => h.line === i)} length={length} current={current} />
          </span>
        </div>
      ))}
    </div>
  )
})

/** The lines, kept to the bottom while they are there, and where they are when lines come in before them. */
function Lines(p: { view: LogViewState; found: (Found & { length: number }) | null; hit: number; older: React.ReactNode }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const top = useRef(0)
  /** The block that was first, and where it was: what the view is held by as others are put before it. */
  const held = useRef<{ id: number; top: number } | null>(null)
  const { found } = p
  const current = found?.hits[p.hit] ?? null
  const { name } = p.view
  const blocks = useMemo(() => shownBlocks(p.view), [p.view.blocks, p.view.tail])

  useLayoutEffect(() => {
    pinned.current = true
    held.current = null
  }, [name])
  useLayoutEffect(() => {
    const el = box.current
    if (el === null) return
    const first = el.querySelector<HTMLElement>('.remote-log-block')
    const before = held.current
    if (pinned.current) el.scrollTop = el.scrollHeight
    else if (before !== null && blocks[0]?.id !== before.id) {
      const same = el.querySelector<HTMLElement>(`.remote-log-block[data-block="${before.id}"]`)
      if (same) el.scrollTop += same.offsetTop - before.top
    }
    held.current = first === null ? null : { id: Number(first.dataset.block), top: first.offsetTop }
  }, [blocks, name])
  // A block drawn for the first time is taller than the place kept for it: at the end, the end is gone to again
  useEffect(() => {
    if (inner.current === null) return
    const seen = new ResizeObserver(() => {
      const el = box.current
      if (el !== null && pinned.current) el.scrollTop = el.scrollHeight
    })
    seen.observe(inner.current)
    return () => seen.disconnect()
  }, [])
  useEffect(() => {
    if (current === null) return
    pinned.current = false
    box.current?.querySelector('mark.is-current')?.scrollIntoView({ block: 'center' })
    // By its place, not by the object: new lines find it again, and whoever reads on below is not taken back to it
  }, [current?.block, current?.line, current?.at])

  return (
    <div
      ref={box}
      className="remote-log-body"
      role="log"
      // A log is a live region by default: a busy one would have a screen reader read out every line
      aria-live="off"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget
        pinned.current = stillPinned(pinned.current, top.current, { top: el.scrollTop, height: el.clientHeight, all: el.scrollHeight })
        top.current = el.scrollTop
      }}
    >
      <div ref={inner}>
        {p.older}
        {blocks.map((b) => {
          const hits = found?.of(b.id) ?? NONE
          return <Block key={b.id} block={b} hits={hits} length={found?.length ?? 0} current={current !== null && current.block === b.id ? current : null} />
        })}
      </div>
    </div>
  )
}

export function RemoteLogsView(p: {
  name: string
  /** Null until they are read. */
  logs: readonly LogEntry[] | null
  listError: Refusal | null
  now: number
  view: LogViewState | null
  query: string
  search: LogSearch
  /** Which of the search's hits it is at. */
  hit: number
  box?: React.RefObject<HTMLDivElement | null>
  onPick(name: string): void
  onQuery(q: string): void
  onStep(by: 1 | -1): void
  onCopy(): void
  onOlder(): void
  onClose(): void
}): React.JSX.Element {
  const { t: translate, lang } = useI18n()
  const t = translate as unknown as T
  const { view } = p
  const error = view?.error ?? (p.logs === null ? p.listError : null)
  const empty = p.logs !== null && (p.logs.length === 0 || (view?.phase === 'ready' && view.blocks.length === 0 && view.tail === undefined))
  const reading = error === null && !empty && (view === null || view.phase === 'reading')
  const found = p.search === 'reading' ? null : p.search
  const n = found?.hits.length ?? 0
  const says = p.search === null ? '' : found === null ? t('settings.remote.logs.reading') : n > 0 ? t('settings.remote.logs.hits', { n: found.more ? `${n}+` : n, i: p.hit + 1 }) : t('settings.remote.logs.noHits')
  const older =
    view?.loading === true ? (
      <div className="remote-log-older">{t('settings.remote.logs.reading')}</div>
    ) : view?.phase === 'ready' && !view.atStart ? (
      <div className="remote-log-older">
        <button type="button" className="remote-now-row-act" onClick={p.onOlder}>
          {t('settings.remote.logs.older')}
        </button>
      </div>
    ) : null
  return (
    <div className="modal-backdrop" {...backdropProps(p.onClose)}>
      <div ref={p.box} className="modal remote-logs" role="dialog" aria-modal="true" aria-labelledby="remote-logs-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="remote-logs-head">
          <h2 id="remote-logs-title">{t('settings.remote.logs.window', { name: p.name })}</h2>
          <button type="button" className="icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={p.onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="remote-logs-main">
          <nav className="remote-logs-list" aria-label={t('settings.remote.logs.title')}>
            {GROUPS.map((group) => {
              const logs = (p.logs ?? []).filter((l) => l.group === group)
              if (logs.length === 0) return null
              return (
                <div key={group}>
                  <h3>{t(`settings.remote.logs.group.${group}`)}</h3>
                  {logs.map((l) => (
                    <button key={l.name} type="button" className="remote-logs-item" {...(view?.name === l.name ? { 'aria-current': 'true' as const } : {})} onClick={() => p.onPick(l.name)}>
                      <span className="remote-logs-name">{labelOf(l, t)}</span>
                      <span className="remote-logs-meta">{[sizeText(l.size), agoText(l.at, p.now, lang)].filter((x) => x !== '').join(' · ')}</span>
                    </button>
                  ))}
                </div>
              )
            })}
          </nav>
          <div className="remote-logs-one">
            <div className="remote-logs-bar">
              <input
                type="search"
                className="settings-gen-input remote-logs-search"
                aria-label={t('settings.remote.logs.search')}
                placeholder={t('settings.remote.logs.search')}
                spellCheck={false}
                value={p.query}
                onChange={(e) => p.onQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    p.onStep(e.shiftKey ? -1 : 1)
                  } else if (e.key === 'Escape') {
                    // The first Escape clears the search, the next one closes the window: a dialog leaves the Escape of a
                    // field to the field (lib/dialogFocus.ts), and this one has the focus as the window opens
                    e.preventDefault()
                    if (p.query !== '') p.onQuery('')
                    else p.onClose()
                  }
                }}
              />
              <span className="remote-now-sub" role="status">
                {says}
              </span>
              <button type="button" className="icon-btn" disabled={n === 0} aria-label={t('settings.remote.logs.prev')} title={t('settings.remote.logs.prev')} onClick={() => p.onStep(-1)}>
                <ChevronUp size={14} />
              </button>
              <button type="button" className="icon-btn" disabled={n === 0} aria-label={t('settings.remote.logs.next')} title={t('settings.remote.logs.next')} onClick={() => p.onStep(1)}>
                <ChevronDown size={14} />
              </button>
              <button type="button" className="remote-now-row-act is-end" disabled={view === null || (view.blocks.length === 0 && view.tail === undefined)} onClick={p.onCopy}>
                {t('settings.remote.logs.copy')}
              </button>
            </div>
            {error !== null && <p className="settings-hint is-warning remote-logs-note">{failureLine({ ok: false, ...error }, translate as never)}</p>}
            {reading && <p className="settings-hint remote-logs-note">{t('settings.remote.logs.reading')}</p>}
            {empty && <p className="settings-hint remote-logs-note">{t('settings.remote.logs.empty')}</p>}
            {view !== null && <Lines view={view} found={found} hit={p.hit} older={older} />}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Where the search is among the hits as lines come in before and after them: at the same place, found again. */
const placeOf = (hits: readonly LogHit[], at: LogHit | null): number =>
  at === null ? 0 : Math.max(0, hits.findIndex((h) => h.block === at.block && h.line === at.line && h.at === at.at))

export function RemoteLogsDialog(p: { runtimeId: string; name: string; /** The remote's Astera is off. */ off: boolean; onClose(): void }): React.JSX.Element {
  const { t } = useI18n()
  const { runtimeId, off } = p
  const [logs, setLogs] = useState<LogEntry[] | null>(null)
  const [listError, setListError] = useState<Refusal | null>(null)
  const [view, setView] = useState<LogViewState | null>(null)
  const [typed, setTyped] = useState('')
  const [query, setQuery] = useState('')
  const [at, setAt] = useState<LogHit | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const box = useRef<HTMLDivElement>(null)
  useDialogFocus(box, true, { first: (d) => d.querySelector<HTMLElement>('input'), onClose: p.onClose })

  const find = useRef(createFinder()).current
  const reader = useRef<ReturnType<typeof createLogView> | null>(null)
  const list = useRef<() => void>(() => {})
  useEffect(() => {
    let alive = true
    const made = createLogView({
      read: ({ name, ...ask }) => window.api.remote.log(runtimeId, { name, ...ask }),
      onState: (s) => alive && setView(s),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      paused: () => document.hidden,
      everyMs: LOG_FOLLOW_MS
    })
    reader.current = made
    let picked = false
    let failures = 0
    let again: ReturnType<typeof setTimeout> | undefined
    list.current = () => {
      clearTimeout(again)
      void window.api.remote
        .logs(runtimeId)
        .catch((e: unknown) => ({ ok: false as const, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }))
        .then((r) => {
          if (!alive) return
          setNow(Date.now())
          if (!r.ok) {
            // Nothing else asks for it again while no log is open
            if (!picked) again = setTimeout(() => list.current(), Math.min(LIST_AGAIN_MAX_MS, LIST_AGAIN_MS * 2 ** failures++))
            return setListError({ code: r.code, message: r.message })
          }
          failures = 0
          setListError(null)
          setLogs(r.value.logs)
          const first = r.value.logs.find((l) => l.name === 'host') ?? r.value.logs[0]
          if (!picked && first) {
            picked = true
            made.open(first.name)
          }
        })
    }
    list.current()
    return () => {
      alive = false
      clearTimeout(again)
      made.stop()
      reader.current = null
    }
  }, [runtimeId])

  // Turned on again while the window is open: what was read over SSH goes on over the link
  const wasOff = useRef(off)
  useEffect(() => {
    if (wasOff.current && !off) {
      list.current()
      reader.current?.wake()
    }
    wasOff.current = off
  }, [off])

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), typed === '' ? 0 : SEARCH_AFTER_MS)
    return () => clearTimeout(timer)
  }, [typed])
  useEffect(() => setAt(null), [query, view?.name])
  // A search is over the whole log: what is not read yet is read for it, once the log is open, and again after a failure
  const readable = view?.phase === 'ready' && view.error === null
  useEffect(() => {
    if (query !== '' && readable) void reader.current?.all()
  }, [query, view?.name, readable])
  const blocks = useMemo(() => (view === null ? [] : shownBlocks(view)), [view?.blocks, view?.tail])
  const search = useMemo(() => searchOf({ typed, query, view, blocks, find }), [typed, query, view, blocks, find])
  const hits = search === null || search === 'reading' ? NONE : search.hits
  const hit = placeOf(hits, at)

  return (
    <RemoteLogsView
      name={p.name}
      logs={logs}
      listError={listError}
      now={now}
      view={view}
      query={typed}
      search={search}
      hit={hit}
      box={box}
      onPick={(name) => {
        reader.current?.open(name)
        list.current()
      }}
      onQuery={setTyped}
      onStep={(by) => {
        if (hits.length > 0) setAt(hits[at === null && by === 1 && hits.length > 1 ? 1 : (hit + by + hits.length) % hits.length])
      }}
      onCopy={() => {
        if (view === null) return
        window.api.clipboard.writeText(copyText(selectedIn(box.current?.querySelector('.remote-log-body')), view))
        toast.success(t('settings.remote.newPair.copied'))
      }}
      onOlder={() => void reader.current?.older()}
      onClose={p.onClose}
    />
  )
}

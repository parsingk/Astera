// The title bar's button and the list it opens: every session and Job that needs the person, of every project and every
// paired Runtime (IDE-04). It shows and goes there; an answer and an approval are given where they always were. The
// view is pure; the window over it closes on Escape, a press outside it, or a resize, as the status bar's does.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react'
import { Bell, ListChecks } from 'lucide-react'
import type { Lang, MessageKey } from '../../../core/i18n'
import { coarseDuration } from '../../../core/usage/relativeTime'
import { useI18n } from '../i18n/I18nProvider'
import { needSections, projectChoices, unsureNeeds, type Need, type NeedKind } from '../lib/needsYou'
import { spanText } from '../lib/remoteNow'
import type { RemoteNeeds } from '../lib/remoteNeedsWatch'
import { agentMarkOf } from './ProviderBadge'
import { Select } from './Select'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

const ASK: Record<NonNullable<Need['ask']>, MessageKey> = {
  permission: 'jobs.needsPerson.permission',
  question: 'jobs.needsPerson.question',
  input: 'jobs.needsPerson.input'
}

/** Why it is on the list: `lead` stands out in its kind's colour (not where `plain`), `rest` says what of. */
export function whyText(n: Need, now: number, t: T): { lead: string; rest?: string; plain?: true } {
  const of = (lead: string, rest?: string): { lead: string; rest?: string } => ({ lead, ...(rest ? { rest: rest.replace(/\s+/g, ' ').trim() } : {}) })
  const broken = n.checks?.failed ?? []
  switch (n.kind) {
    case 'waiting':
      return of(t(ASK[n.ask ?? 'input']), n.detail)
    case 'limit':
      if (n.manual) return of(t('needs.limit.stuck'), t('needs.limit.manual'))
      return of(n.resetsAt !== undefined && n.resetsAt > now ? t('jobs.task.waitingReset', { left: spanText(n.resetsAt - now, t, 2) }) : t('jobs.task.waitingNoTime'))
    case 'failed':
      return broken.length > 0 ? of(t('needs.checks.failed'), broken.join(', ')) : of(t('needs.failed'), n.detail === n.title ? undefined : n.detail)
    case 'done': {
      // A person may take a result whose checks did not pass: it is done, and not said to have passed
      if (broken.length > 0) return { ...of(t('needs.checks.failed'), broken.join(', ')), plain: true }
      if (!n.checks) return { lead: t('needs.checks.none'), plain: true }
      const { passed, total } = n.checks
      return { lead: t('needs.checks.passed', { passed, total }), ...(passed < total ? { plain: true } : {}) }
    }
  }
}

const clock = (at: number, now: number, lang: Lang): string =>
  new Intl.DateTimeFormat(lang, {
    ...(new Date(at).toDateString() === new Date(now).toDateString() ? {} : { month: 'numeric', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit'
  }).format(at)

/** Since when it waits, when it resets, or how long ago it ended; nothing where that is not known. */
export function whenText(n: Need, now: number, lang: Lang, t: T): string {
  if (n.unsure) return t('needs.time.unsure')
  if (n.kind === 'limit') return n.manual || n.resetsAt === undefined || n.resetsAt <= now ? '' : clock(n.resetsAt, now, lang)
  if (n.at === undefined) return ''
  const time = coarseDuration(now - n.at, lang)
  return t(n.kind === 'waiting' ? 'needs.time.waiting' : n.kind === 'failed' ? 'needs.time.ago' : 'needs.time.ended', { time })
}

export const whereText = (n: Need, t: T): string =>
  [n.project.name, n.runtime?.name, 'runId' in n.open ? t('needs.job') : n.agent?.name].filter((x) => x !== undefined && x !== '').join(' · ')

export function NeedsButton(p: { count: number; /** The key that opens it; absent when the person took it away. */ chord?: string; open: boolean; onPress(): void }): React.JSX.Element {
  const { t } = useI18n()
  const withKey = (name: string): string => (p.chord ? `${name} (${p.chord})` : name)
  return (
    <>
      <button
        type="button"
        className={p.count > 0 ? 'tb-needs' : 'tb-needs is-none'}
        aria-haspopup="dialog"
        aria-expanded={p.open}
        aria-label={withKey(p.count > 0 ? t('needs.button', { n: p.count }) : t('needs.title'))}
        title={withKey(t('needs.title'))}
        // As the search box beside it: a press leaves the focus where it was, and a double-click is no double-click of the bar
        onMouseDown={(e) => e.preventDefault()}
        onClick={p.onPress}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {p.count > 0 ? (
          <>
            <span className="tb-needs-dot" aria-hidden="true" />
            <span className="tb-needs-label">{t('needs.filter.waiting')}</span>
            <b>{p.count}</b>
          </>
        ) : (
          <Bell size={14} aria-hidden="true" />
        )}
      </button>
      {/* Outside the button, whose name has the number too: a name that changes is not read out by itself */}
      <span className="sr-only" aria-live="polite">
        {p.count > 0 ? t('needs.section.waiting', { n: p.count }) : ''}
      </span>
    </>
  )
}

export interface NeedsFilter {
  kind: 'all' | NeedKind
  project: string | null
}
const FILTERS: ReadonlyArray<[NeedsFilter['kind'], MessageKey]> = [
  ['all', 'needs.filter.all'],
  ['waiting', 'needs.filter.waiting'],
  ['limit', 'needs.filter.limit'],
  ['failed', 'needs.filter.failed'],
  ['done', 'needs.filter.done']
]
const SECTION: Record<NeedKind, MessageKey> = {
  waiting: 'needs.section.waiting',
  limit: 'needs.section.limit',
  failed: 'needs.section.failed',
  done: 'needs.section.done'
}

interface ViewProps {
  items: Need[]
  remotes: RemoteNeeds[]
  /** Why what is listed of this computer may be old; null where it is not. */
  notice: string | null
  now: number
  filter: NeedsFilter
  onFilter(f: NeedsFilter): void
  onOpen(n: Need): void
  onMarkAll(items: Need[]): void
  /** The agent's own mark as its tab draws it, for an agent that `agent.id` does not name. */
  markOf(n: Need): React.ReactNode | null
  dialogRef?: Ref<HTMLDivElement>
}

export function NeedsPopoverView(p: ViewProps): React.JSX.Element {
  const { t, lang } = useI18n()
  const projects = projectChoices(p.items)
  // A project whose last line went is no choice any more: everything shows, not an empty list
  const project = projects.some((x) => x.key === p.filter.project) ? p.filter.project : null
  const sections = needSections(p.items, { kind: p.filter.kind, project })
  const unsure = unsureNeeds(p.items, { kind: p.filter.kind, project })
  const rows = (items: Need[]): React.JSX.Element => (
    <ul>
      {items.map((n) => (
        <li key={n.key}>
          <Item n={n} now={p.now} mark={p.markOf(n)} onOpen={() => p.onOpen(n)} />
        </li>
      ))}
    </ul>
  )
  return (
    <div className="needs" role="dialog" aria-label={t('needs.title')} tabIndex={-1} ref={p.dialogRef} onKeyDown={moveAmongItems}>
      <div className="needs-bar">
        {FILTERS.map(([kind, label]) => (
          <button key={kind} type="button" className="needs-chip" aria-pressed={p.filter.kind === kind} onClick={() => p.onFilter({ kind, project })}>
            {t(label)}
          </button>
        ))}
        <Select
          className="needs-project"
          ariaLabel={t('needs.filter.project')}
          items={[{ value: '', label: t('needs.filter.allProjects') }, ...projects.map((x) => ({ value: x.key, label: x.name, ...(x.runtime !== undefined ? { meta: x.runtime, triggerMeta: x.runtime } : {}) }))]}
          value={project ?? ''}
          onChange={(v) => p.onFilter({ kind: p.filter.kind, project: v || null })}
        />
      </div>
      <div className="needs-list">
        {p.notice !== null && <p className="needs-note">{p.notice}</p>}
        {sections.map((s) => (
          <section key={s.kind}>
            <div className="needs-head">
              <h3>{t(SECTION[s.kind], { n: s.items.length })}</h3>
              {(s.kind === 'done' || s.kind === 'failed') && (
                <button type="button" className="needs-mark" onClick={() => p.onMarkAll(s.items)}>
                  {t('needs.markAll')}
                </button>
              )}
            </div>
            {rows(s.items)}
          </section>
        ))}
        {/* With the Host away nothing is known to wait, which is not that nothing does */}
        {sections.length === 0 && unsure.length === 0 && (p.items.length > 0 || p.notice === null) && <p className="needs-empty">{t(p.items.length === 0 ? 'needs.empty' : 'needs.emptyFilter')}</p>}
        {p.remotes.map((r) =>
          r.state === 'down' ? (
            <section key={r.runtime.id}>
              <p className="needs-note">
                {t('needs.remote.down', { name: r.runtime.name })}
                {r.readAt !== null && ` ${t('needs.remote.lastRead', { time: clock(r.readAt, p.now, lang) })}`}
              </p>
              {unsure.some((n) => n.runtime?.id === r.runtime.id) && rows(unsure.filter((n) => n.runtime?.id === r.runtime.id))}
            </section>
          ) : r.state === 'reading' ? (
            <p key={r.runtime.id} className="needs-reading">
              {t('needs.remote.reading', { name: r.runtime.name })}
            </p>
          ) : null
        )}
      </div>
    </div>
  )
}

function Item({ n, now, mark, onOpen }: { n: Need; now: number; mark: React.ReactNode | null; onOpen(): void }): React.JSX.Element {
  const { t, lang } = useI18n()
  const why = whyText(n, now, t)
  const line = why.rest === undefined ? why.lead : `${why.lead} · ${why.rest}`
  return (
    <button type="button" className={`needs-item${n.unsure ? ' is-unsure' : ''}`} onClick={onOpen}>
      <span className="needs-item-mark" aria-hidden="true">
        {'runId' in n.open ? <ListChecks size={14} /> : (mark ?? agentMarkOf(n.agent?.id ?? '', n.agent?.id !== undefined))}
      </span>
      <span className="needs-item-title" title={n.title}>
        {n.title}
      </span>
      <span className="needs-item-when">{whenText(n, now, lang, t)}</span>
      <span className={why.plain ? 'needs-item-why' : `needs-item-why is-${n.kind}`} title={line}>
        <b>{why.lead}</b>
        {why.rest !== undefined && ` · ${why.rest}`}
      </span>
      <span className="needs-item-where">{whereText(n, t)}</span>
    </button>
  )
}

/** The arrows walk the lines, whatever stands between them; Tab still reaches everything. */
function moveAmongItems(e: ReactKeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || (e.target as Element).closest('.sel') !== null) return
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.needs-item')]
  if (items.length === 0) return
  e.preventDefault()
  const at = items.indexOf(document.activeElement as HTMLButtonElement)
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : Math.max(at - 1, 0)
  items[to].focus()
}

const MARGIN = 8
const GAP = 6
const WIDTH = 420

/** Under the button, by its right edge, and moved right as far as it takes to stay inside the window. */
export function needsPlace(anchor: { right: number; bottom: number }, size: { width: number }, view: { width: number; height: number }): { right: number; top: number; maxHeight: number } {
  const top = anchor.bottom + GAP
  return { right: Math.max(MARGIN, Math.min(view.width - anchor.right, view.width - size.width - MARGIN)), top, maxHeight: view.height - top - MARGIN }
}

/** How often the times on it are said again. */
const TICK_MS = 15_000

export function NeedsPopover(p: Pick<ViewProps, 'items' | 'remotes' | 'notice' | 'onMarkAll' | 'markOf' | 'onOpen'> & { /** The button's box. */ anchor: { right: number; bottom: number }; onClose(): void }): React.JSX.Element {
  const [filter, setFilter] = useState<NeedsFilter>({ kind: 'all', project: null })
  const [now, setNow] = useState(Date.now)
  const dialog = useRef<HTMLDivElement | null>(null)
  const close = useRef(p.onClose)
  close.current = p.onClose
  /** Closed by going somewhere: that place has the focus. */
  const elsewhere = useRef(false)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  // A line that came since the last tick is not older than now
  useEffect(() => setNow(Date.now()), [p.items])

  useEffect(() => {
    const before = document.activeElement
    ;(dialog.current?.querySelector<HTMLElement>('.needs-item') ?? dialog.current)?.focus()
    const onKey = (e: KeyboardEvent): void => {
      // The project choice, open, takes its own Escape first
      if (e.key !== 'Escape' || dialog.current?.querySelector('.sel[data-open="true"]')) return
      e.stopPropagation()
      close.current()
    }
    const onDown = (e: MouseEvent): void => {
      const el = e.target instanceof Element ? e.target : null
      // The button closes it by its own handler: closing here too would open it again
      if (el !== null && (dialog.current?.contains(el) || el.closest('.tb-needs') !== null)) return
      elsewhere.current = true
      close.current()
    }
    const onResize = (): void => close.current()
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('resize', onResize)
      // Back to the terminal or the editor the person was in
      if (!elsewhere.current && before instanceof HTMLElement) before.focus()
    }
  }, [])
  // The line that held the focus went: the keys still belong to the list
  useEffect(() => {
    if (document.activeElement === document.body) dialog.current?.focus()
  })

  const { onClose: _close, onOpen, anchor, ...view } = p
  const open = (n: Need): void => {
    elsewhere.current = true
    onOpen(n)
  }
  return (
    <div className="needs-place" style={needsPlace(anchor, { width: WIDTH }, { width: window.innerWidth, height: window.innerHeight })}>
      <NeedsPopoverView {...view} onOpen={open} now={now} filter={filter} onFilter={setFilter} dialogRef={dialog} />
    </div>
  )
}

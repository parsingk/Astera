// What the window of a remote's logs holds and shows (remote logs and diagnosis design §5.4): one log at a time, its last
// page first, the ones before it as they are asked for, and what is written meanwhile every few seconds. Pure but for its
// clock and its reads, which are handed in.
import { visibleText } from '../../../core/kube/cluster/logs'
import type { DiagnosticsReply, LogAsk, LogPage } from '../../../core/diagnostics/types'

/** How often new lines are asked for while the window is open. */
export const LOG_FOLLOW_MS = 5_000
/** The lines are kept, and drawn, in blocks of this many. */
export const BLOCK_LINES = 200
/** While a remote is read over SSH every read is a connection and a login: one of so many turns. */
const SSH_TURNS = 4
/** The most turns between two tries of a read that keeps failing. */
const FAILED_TURNS_MAX = 6
/** The most places a search marks: more would hold the whole app up, and nobody steps through them. */
const HITS_MAX = 10_000

export interface ShownLine {
  /** `12-26 14:03:21` in this computer's zone, or null for a line that goes on with the one before it. */
  time: string | null
  text: string
}
export interface LogBlock {
  id: number
  lines: readonly ShownLine[]
  /** The log started again before it: what was written between is not here. */
  gap?: true
}
export interface LogViewState {
  name: string
  /** `failed`: nothing could be read yet. */
  phase: 'reading' | 'ready' | 'failed'
  blocks: readonly LogBlock[]
  /** A last line still being written. */
  tail?: ShownLine
  atStart: boolean
  /** Earlier lines are on their way. */
  loading: boolean
  /** Why the last read failed; what was read before stands. */
  error: { code: string; message: string } | null
}

const TIMED = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) /
const clocks = new Map<string, Intl.DateTimeFormat>()
const clockOf = (timeZone: string | undefined): Intl.DateTimeFormat => {
  const key = timeZone ?? ''
  let f = clocks.get(key)
  if (!f) clocks.set(key, (f = new Intl.DateTimeFormat('en-CA', { ...(timeZone !== undefined ? { timeZone } : {}), month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })))
  return f
}

/** A line as it is shown: its time in this computer's zone (`timeZone` for a test), and its text without colours and
 *  control characters. Everything else is text, whatever it looks like. */
export function logLineParts(line: string, timeZone?: string): ShownLine {
  const m = TIMED.exec(line)
  const at = m ? Date.parse(m[1]) : NaN
  // eslint-disable-next-line no-control-regex
  const plain = (s: string): string => visibleText(s).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  if (!m || !Number.isFinite(at)) return { time: null, text: plain(line) }
  const p = Object.fromEntries(clockOf(timeZone).formatToParts(at).map((x) => [x.type, x.value]))
  return { time: `${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`, text: plain(line.slice(m[0].length)) }
}

const linesOf = (text: string): ShownLine[] => (text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').map((l) => logLineParts(l)))

/** What stands where a log started again. */
export const GAP = '⋯'
/** The lines and the one still being written, which is searched, copied and drawn as they are. Its block has the id no
 *  other has. */
export const shownBlocks = (s: Pick<LogViewState, 'blocks' | 'tail'>): readonly LogBlock[] => (s.tail === undefined ? s.blocks : [...s.blocks, { id: 0, lines: [s.tail] }])
/** Everything read, as text: what 복사 takes with nothing selected. */
export const textOf = (s: Pick<LogViewState, 'blocks' | 'tail'>): string =>
  shownBlocks(s)
    .map((b) => `${b.gap ? `${GAP}\n` : ''}${b.lines.map((l) => `${l.time === null ? '' : `${l.time} `}${l.text}\n`).join('')}`)
    .join('')

export interface LogHit {
  /** The block's id, the line in it and the place in the line's text. */
  block: number
  line: number
  at: number
}
export interface Found {
  hits: readonly LogHit[]
  /** There are more than `hits`. */
  more: boolean
  /** The hits of one block. */
  of(block: number): readonly LogHit[]
}
const NONE: readonly LogHit[] = []
function placesIn(b: LogBlock, q: string): readonly LogHit[] {
  const hits: LogHit[] = []
  b.lines.forEach((l, line) => {
    const text = l.text.toLowerCase()
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) hits.push({ block: b.id, line, at })
  })
  return hits.length > 0 ? hits : NONE
}
/** Finds every place a search stands in the lines, in their order, whatever the case, up to `max` of them. A block that
 *  did not change since the last time keeps its list, and one with none always has the same empty one, so that what is
 *  drawn again as lines come in is only what is new. */
export function createFinder(max: number = HITS_MAX): (blocks: readonly LogBlock[], query: string) => Found {
  let last = ''
  let known = new WeakMap<LogBlock, readonly LogHit[]>()
  return (blocks, query) => {
    const q = query.toLowerCase()
    if (q !== last) known = new WeakMap()
    last = q
    const by = new Map<number, readonly LogHit[]>()
    let n = 0
    let more = false
    for (const b of q === '' ? [] : blocks) {
      let own = known.get(b)
      if (own === undefined) known.set(b, (own = placesIn(b, q)))
      if (own.length === 0) continue
      if (n + own.length > max) {
        more = true
        own = own.slice(0, max - n)
      }
      if (own.length > 0) by.set(b.id, own)
      n += own.length
      if (more) break
    }
    return { hits: [...by.values()].flat(), more, of: (block) => by.get(block) ?? NONE }
  }
}

/** How long ago `iso` was, in the language's own words. A remote's clock may be ahead of this one: that is now. */
export function agoText(iso: string, now: number, lang: string): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const min = Math.max(0, Math.floor((now - at) / 60_000))
  const say = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' })
  if (min < 1) return say.format(0, 'second')
  if (min < 60) return say.format(-min, 'minute')
  return min < 24 * 60 ? say.format(-Math.floor(min / 60), 'hour') : say.format(-Math.floor(min / (24 * 60)), 'day')
}

export function createLogView(d: {
  read(ask: LogAsk & { name: string }): Promise<DiagnosticsReply<LogPage>>
  onState(s: LogViewState): void
  sleep(ms: number): Promise<void>
  /** The window is hidden: nothing is asked for meanwhile. */
  paused(): boolean
  everyMs: number
}): { open(name: string): void; older(): Promise<void>; all(): Promise<void>; wake(): void; stop(): void } {
  /** Which opening is current: an answer to an older one is dropped. 0: closed. */
  let turn = 0
  let opened = 0
  let nextId = 1
  let state: LogViewState | null = null
  let start = ''
  let end: string | null = null
  /** How many turns go by before the next read, and how many reads in a row failed. */
  let rest = 0
  let failures = 0
  /** One read of new lines at a time, and one walk back. */
  let following: Promise<void> | null = null
  let walking: Promise<void> | null = null

  const put = (patch: Partial<LogViewState>): void => {
    if (!state) return
    state = { ...state, ...patch }
    d.onState(state)
  }
  const blocksOf = (lines: readonly ShownLine[]): LogBlock[] => {
    const out: LogBlock[] = []
    for (let i = 0; i < lines.length; i += BLOCK_LINES) out.push({ id: nextId++, lines: lines.slice(i, i + BLOCK_LINES) })
    return out
  }
  /** The blocks with `lines` at their end: only the last block changes, while it has room. */
  const appended = (blocks: readonly LogBlock[], lines: readonly ShownLine[]): readonly LogBlock[] => {
    const last = blocks[blocks.length - 1]
    if (lines.length === 0) return blocks
    if (!last || last.lines.length >= BLOCK_LINES) return [...blocks, ...blocksOf(lines)]
    const room = BLOCK_LINES - last.lines.length
    return [...blocks.slice(0, -1), { ...last, lines: [...last.lines, ...lines.slice(0, room)] }, ...blocksOf(lines.slice(room))]
  }
  const tailOf = (p: LogPage): ShownLine | undefined => (p.tail === undefined ? undefined : logLineParts(p.tail))
  /** The first page, or the last of a log that started again. What was read of that one before stays above it, and is all
   *  there is to be had: where it began is gone. */
  const begin = (p: LogPage): void => {
    start = p.start
    end = p.end
    const old = state?.blocks ?? []
    const fresh = blocksOf(linesOf(p.text))
    if (old.length > 0) fresh[0] = { ...(fresh[0] ?? { id: nextId++, lines: [] }), gap: true }
    put({ phase: 'ready', blocks: [...old, ...fresh], tail: tailOf(p), atStart: old.length > 0 || p.atStart, loading: false, error: null })
  }

  const readNew = async (mine: number): Promise<void> => {
    for (;;) {
      const r = await d.read({ name: state?.name ?? '', ...(end !== null ? { after: end } : {}) }).catch((e: unknown): DiagnosticsReply<LogPage> => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }))
      if (mine !== turn || !state) return
      if (!r.ok) {
        rest = Math.min(FAILED_TURNS_MAX, 2 ** failures++) - 1
        return put({ phase: end === null ? 'failed' : 'ready', error: { code: r.code, message: r.message } })
      }
      failures = 0
      rest = r.over === 'ssh' ? SSH_TURNS - 1 : 0
      const p = r.value
      if (end === null || p.reset) return begin(p)
      end = p.end
      const tail = tailOf(p)
      if (p.text !== '' || tail?.text !== state.tail?.text || tail?.time !== state.tail?.time || state.error !== null) put({ blocks: appended(state.blocks, linesOf(p.text)), tail, error: null })
      // More than a page was written since: the rest at once
      if (p.atEnd) return
    }
  }
  const follow = (mine: number): Promise<void> => {
    if (following) return following
    const one: Promise<void> = readNew(mine).finally(() => {
      // Another log opened meanwhile has a read of its own there
      if (following === one) following = null
    })
    return (following = one)
  }

  /** One page further back. False when there is none, or it could not be had. */
  const back = async (mine: number): Promise<boolean> => {
    if (!state || state.atStart || state.phase !== 'ready') return false
    const asked = start
    const r = await d.read({ name: state.name, before: asked }).catch((e: unknown): DiagnosticsReply<LogPage> => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }))
    if (mine !== turn || !state) return false
    // The log started again meanwhile: what stood before the old lines has no place in front of the new
    if (start !== asked) return !state.atStart
    if (!r.ok) return put({ error: { code: r.code, message: r.message } }), false
    // Rotated away since: what is shown is what is left of it
    if (r.value.reset) return put({ atStart: true, error: null }), false
    start = r.value.start
    put({ blocks: [...blocksOf(linesOf(r.value.text)), ...state.blocks], atStart: r.value.atStart, error: null })
    return !r.value.atStart
  }
  const walk = (whole: boolean): Promise<void> => {
    if (!state || state.atStart || state.phase !== 'ready') return walking ?? Promise.resolve()
    const mine = turn
    const go = async (): Promise<void> => {
      put({ loading: true })
      while ((await back(mine)) && whole);
      if (mine === turn) put({ loading: false })
    }
    // A search that comes while one page is on its way waits for it and goes on from there
    const one: Promise<void> = (walking ?? Promise.resolve())
      .then(() => (mine === turn && state && !state.atStart ? go() : undefined))
      .finally(() => {
        if (walking === one) walking = null
      })
    walking = one
    if (!state.loading) put({ loading: true })
    return one
  }

  return {
    open(name) {
      const mine = (turn = ++opened)
      state = { name, phase: 'reading', blocks: [], atStart: false, loading: false, error: null }
      start = ''
      end = null
      rest = 0
      failures = 0
      following = null
      walking = null
      d.onState(state)
      void (async () => {
        await follow(mine)
        for (;;) {
          await d.sleep(d.everyMs)
          if (mine !== turn) return
          if (d.paused()) continue
          if (rest > 0) rest--
          else await follow(mine)
          if (mine !== turn) return
        }
      })()
    },
    older: () => walk(false),
    all: () => walk(true),
    wake() {
      if (!state) return
      rest = 0
      void follow(turn)
    },
    stop() {
      turn = 0
      state = null
    }
  }
}

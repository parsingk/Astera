// What the window of a remote's logs holds and shows (remote logs and diagnosis design §5.4): one log at a time, its last
// page first, the ones before it as they are asked for, and what is written meanwhile every few seconds. Pure but for its
// clock and its reads, which are handed in.
import { visibleText } from '../../../core/kube/cluster/logs'
import type { DiagnosticsReply, LogAsk, LogPage } from '../../../core/diagnostics/types'

/** How often new lines are asked for while the window is open. */
export const LOG_FOLLOW_MS = 5_000
/** The lines are kept, and drawn, in blocks of this many. */
export const BLOCK_LINES = 200

export interface ShownLine {
  /** `12-26 14:03:21` in this computer's zone, or null for a line that goes on with the one before it. */
  time: string | null
  text: string
}
export interface LogBlock {
  id: number
  lines: readonly ShownLine[]
}
export interface LogViewState {
  name: string
  /** `failed`: nothing could be read yet. */
  phase: 'reading' | 'ready' | 'failed'
  blocks: readonly LogBlock[]
  /** A last line still being written. */
  tail?: string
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

/** Everything read, as text: what 복사 takes with nothing selected. */
export const textOf = (s: Pick<LogViewState, 'blocks'>): string => s.blocks.map((b) => b.lines.map((l) => `${l.time === null ? '' : `${l.time} `}${l.text}\n`).join('')).join('')

export interface LogHit {
  /** The block's id, the line in it and the place in the line's text. */
  block: number
  line: number
  at: number
}
/** Every place `query` stands in the lines, in their order, whatever the case. */
export function findIn(blocks: readonly LogBlock[], query: string): LogHit[] {
  const q = query.toLowerCase()
  const hits: LogHit[] = []
  if (q === '') return hits
  for (const b of blocks)
    b.lines.forEach((l, line) => {
      const text = l.text.toLowerCase()
      for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) hits.push({ block: b.id, line, at })
    })
  return hits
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
  /** Read over SSH: the remote's Astera is off, so nobody writes and nothing is asked again until it is on. */
  let still = false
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
    return [...blocks.slice(0, -1), { id: last.id, lines: [...last.lines, ...lines.slice(0, room)] }, ...blocksOf(lines.slice(room))]
  }
  /** A page that stands for the whole view: the first one, or the last of a log that started again. */
  const begin = (p: LogPage): void => {
    start = p.start
    end = p.end
    put({ phase: 'ready', blocks: blocksOf(linesOf(p.text)), tail: p.tail === undefined ? undefined : logLineParts(p.tail).text, atStart: p.atStart, loading: false, error: null })
  }

  const readNew = async (mine: number): Promise<void> => {
    for (;;) {
      const r = await d.read({ name: state?.name ?? '', ...(end !== null ? { after: end } : {}) }).catch((e: unknown): DiagnosticsReply<LogPage> => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }))
      if (mine !== turn || !state) return
      if (!r.ok) return put({ phase: end === null ? 'failed' : 'ready', error: { code: r.code, message: r.message } })
      still = r.over === 'ssh'
      const p = r.value
      if (end === null || p.reset) return begin(p)
      end = p.end
      const tail = p.tail === undefined ? undefined : logLineParts(p.tail).text
      if (p.text !== '' || tail !== state.tail || state.error !== null) put({ blocks: appended(state.blocks, linesOf(p.text)), tail, error: null })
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
    const r = await d.read({ name: state.name, before: start }).catch((e: unknown): DiagnosticsReply<LogPage> => ({ ok: false, code: 'FAILED', message: e instanceof Error ? e.message : String(e) }))
    if (mine !== turn || !state) return false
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
      still = false
      following = null
      walking = null
      d.onState(state)
      void (async () => {
        await follow(mine)
        for (;;) {
          await d.sleep(d.everyMs)
          if (mine !== turn) return
          if (!d.paused() && !still) await follow(mine)
          if (mine !== turn) return
        }
      })()
    },
    older: () => walk(false),
    all: () => walk(true),
    wake() {
      if (!state) return
      still = false
      void follow(turn)
    },
    stop() {
      turn = 0
      state = null
    }
  }
}

// @ts-check
// Runs (PE-06, design "Common to the three"). Listing, a test run and the browser install can outlast a panel call (15
// seconds), so each is a run: started by one message, reported by posts. Astera takes at most 64 KiB a post and 20 posts
// a second from a plugin; runs keep to 10 a second in all and to POST_TEXT_MAX of text as JSON a post, and hold at most
// RUN_BUFFER_MAX of waiting text a run (the oldest goes, and the next post says how much). Unlike Docker Explorer's log
// follow, a run is not tied to the panel view that started it (planning ruling 3): it has an end, a time limit and
// Cancel, and its results are worth having after the panel was closed. A post with no panel open is accepted and
// dropped by Astera, so a run ends and leaves here whether anyone watches or not; a reopened panel reads its progress
// and output tail, and its results once it ended.

export const FLUSH_MS = 250
export const POSTS_PER_SECOND = 10
/** Text a post carries, measured as JSON writes it (a control character takes 6 bytes there). */
export const POST_TEXT_MAX = 49_152
export const RUN_BUFFER_MAX = 1_048_576
/** A whole post, as JSON: under Astera's 64 KiB. */
export const POST_MAX = 60_000
/** Output is kept in pieces of at most this many UTF-16 units: at most 6 bytes each as JSON, so a piece always fits a post. */
const PIECE_UNITS = 8192
/** How many ended runs keep their output tail and progress for a panel that asks later. */
const ENDED_KEPT = 10
/** Playwright's line reporter starts each test's line with `[n/total]`. */
const PROGRESS = /(?:^|\n)\[(\d+)\/(\d+)\]/g
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g

/** @typedef {import('./process.mjs').RunResult} RunResult */
/** @typedef {{ done: Promise<RunResult>, stop(): void, tail(): string }} Handle */
/** @typedef {'list' | 'test' | 'install'} Kind */
/**
 * @typedef {object} Run
 * @property {string} id
 * @property {Kind} kind
 * @property {Handle | null} handle
 * @property {Array<{ text: string, bytes: number, json: number }>} pieces text waiting to be posted
 * @property {number} bytes the UTF-8 bytes waiting
 * @property {number} dropped bytes dropped since the last post that went
 * @property {boolean} inflight a post of this run's is on its way
 * @property {boolean} cancelled
 * @property {string} carry the line output ended in, not yet ended, for progress
 * @property {{ done: number, total: number } | null} progress
 * @property {string | null} progressSent the progress last posted, as `done/total`
 * @property {object | null} summary what onEnd answered, once the run and onEnd ended
 */

/** Splits text into pieces of at most PIECE_UNITS units, never between the two halves of a surrogate pair. */
/** @param {string} text */
function piecesOf(text) {
  /** @type {Array<{ text: string, bytes: number, json: number }>} */
  const out = []
  let at = 0
  while (at < text.length) {
    let end = Math.min(at + PIECE_UNITS, text.length)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    const t = text.slice(at, end)
    out.push({ text: t, bytes: Buffer.byteLength(t), json: Buffer.byteLength(JSON.stringify(t)) - 2 })
    at = end
  }
  return out
}

/** @param {unknown} e */
const messageOf = (e) => (e instanceof Error ? e.message : String(e))

/**
 * @param {{ post(message: object): Promise<void>, now(): number, newId(): string, setInterval: typeof setInterval, clearInterval: typeof clearInterval }} deps
 */
export function createRuns(deps) {
  /** @type {Map<string, Run>} */
  const runs = new Map()
  /** @type {Map<string, { tail: string, progress: { done: number, total: number } | null }>} */
  const ended = new Map()
  /** @type {number[]} when the posts of the last second were sent */
  let sent = []
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null
  let turn = 0

  const budget = () => {
    const t = deps.now()
    sent = sent.filter((x) => t - x < 1000)
    return POSTS_PER_SECOND - sent.length
  }

  /**
   * Posts one message for a run, putting it back when Astera refuses it.
   * @param {Run} run
   * @param {object} message
   * @param {() => void} onSent
   * @param {() => void} onRefused
   */
  const send = (run, message, onSent, onRefused) => {
    run.inflight = true
    sent.push(deps.now())
    deps.post(message).then(
      () => {
        run.inflight = false
        onSent()
      },
      () => {
        run.inflight = false
        onRefused()
      }
    )
  }

  /** @param {Run} run */
  const keepEnded = (run) => {
    ended.set(run.id, { tail: (run.handle?.tail() ?? '').replace(ANSI, ''), progress: run.progress })
    while (ended.size > ENDED_KEPT) ended.delete(/** @type {string} */ (ended.keys().next().value))
  }

  /** @param {Run} run */
  const flushRun = (run) => {
    if (run.inflight || budget() <= 0) return
    const p = run.progress
    const key = p === null ? null : `${p.done}/${p.total}`
    if (p !== null && key !== run.progressSent) {
      const before = run.progressSent
      run.progressSent = key
      send(run, { v: 1, type: 'run.progress', runId: run.id, done: p.done, total: p.total }, () => {}, () => {
        if (run.progressSent === key) run.progressSent = before
      })
      return
    }
    if (run.pieces.length > 0) {
      /** @type {typeof run.pieces} */
      const taken = []
      let json = 0
      while (run.pieces.length > 0 && (taken.length === 0 || json + run.pieces[0].json <= POST_TEXT_MAX)) {
        const piece = /** @type {(typeof run.pieces)[number]} */ (run.pieces.shift())
        json += piece.json
        taken.push(piece)
      }
      const dropped = run.dropped
      run.dropped = 0
      const bytes = taken.reduce((n, x) => n + x.bytes, 0)
      run.bytes -= bytes
      const message = { v: 1, type: 'run.output', runId: run.id, text: taken.map((x) => x.text).join(''), ...(dropped > 0 ? { dropped } : {}) }
      send(
        run,
        message,
        () => {},
        () => {
          // Back at the front, as it was, for the next flush
          run.pieces.unshift(...taken)
          run.bytes += bytes
          run.dropped += dropped
        }
      )
      return
    }
    if (run.summary !== null) {
      // Astera refuses a post past 64 KiB, and a refused end would be tried again forever: one too large says so instead
      let end = { v: 1, type: 'run.end', runId: run.id, kind: run.kind, summary: run.summary }
      if (Buffer.byteLength(JSON.stringify(end)) > POST_MAX) end = { ...end, summary: { ok: false, problem: 'too-large', detail: 'the run’s summary was too large to send' } }
      send(
        run,
        end,
        () => {
          runs.delete(run.id)
          if (runs.size === 0) idle()
        },
        () => {}
      )
    }
  }

  const flush = () => {
    const list = [...runs.values()]
    if (list.length === 0) return
    // Each flush starts with the next run, so one run's flood never starves another's
    turn = (turn + 1) % list.length
    for (let i = 0; i < list.length; i++) flushRun(list[(turn + i) % list.length])
  }

  const idle = () => {
    if (timer !== null) deps.clearInterval(timer)
    timer = null
  }

  /**
   * Ends a run with onEnd's answer, which is posted as its end's summary.
   * @param {Run} run
   * @param {(r: RunResult) => Promise<object> | object} onEnd
   * @param {RunResult} r
   */
  const finish = async (run, onEnd, r) => {
    /** @type {object} */
    let summary
    try {
      summary = await onEnd(r)
    } catch (e) {
      summary = { ok: false, problem: 'failed', detail: messageOf(e) }
    }
    keepEnded(run)
    run.summary = summary
  }

  return {
    /**
     * Starts a run: `begin` starts its process, handing its output to the function it is given; `onEnd` answers the
     * summary its end is posted with. `id` is given for a run whose folder was made before it started.
     * @param {{ id?: string, kind: Kind, begin(onOutput: (text: string) => void): Handle, onEnd(r: RunResult): Promise<object> | object }} o
     * @returns {string}
     */
    start(o) {
      // A new id each time: one that repeats after a plugin restart would let an old view's Cancel stop another run
      const id = o.id ?? deps.newId()
      /** @type {Run} */
      const run = { id, kind: o.kind, handle: null, pieces: [], bytes: 0, dropped: 0, inflight: false, cancelled: false, carry: '', progress: null, progressSent: null, summary: null }
      runs.set(id, run)
      if (timer === null) timer = deps.setInterval(flush, FLUSH_MS)
      /** @param {string} raw */
      const onOutput = (raw) => {
        if (run.summary !== null || typeof raw !== 'string' || raw === '') return
        // Playwright's colour codes never reach the panel (the real run showed them as text in the install's output)
        const text = raw.replace(ANSI, '')
        if (text === '') return
        for (const piece of piecesOf(text)) {
          run.pieces.push(piece)
          run.bytes += piece.bytes
        }
        while (run.bytes > RUN_BUFFER_MAX && run.pieces.length > 0) {
          const old = /** @type {(typeof run.pieces)[number]} */ (run.pieces.shift())
          run.bytes -= old.bytes
          run.dropped += old.bytes
        }
        const seen = run.carry + text
        let last = null
        for (const m of seen.matchAll(PROGRESS)) last = m
        if (last !== null) run.progress = { done: Number(last[1]), total: Number(last[2]) }
        run.carry = seen.slice(seen.lastIndexOf('\n') + 1).slice(-200)
      }
      try {
        run.handle = o.begin(onOutput)
      } catch (e) {
        void finish(run, o.onEnd, { code: null, stdout: '', stderr: '', failure: 'spawn', detail: messageOf(e) })
        return id
      }
      run.handle.done.then(
        (r) => finish(run, o.onEnd, run.cancelled ? { ...r, code: null, failure: 'cancelled' } : r),
        (e) => finish(run, o.onEnd, { code: null, stdout: '', stderr: '', failure: 'spawn', detail: messageOf(e) })
      )
      return id
    },

    /**
     * @param {string} runId
     * @returns {boolean} whether a running run was stopped
     */
    cancel(runId) {
      const run = runs.get(runId)
      if (run === undefined || run.summary !== null || run.cancelled) return false
      run.cancelled = true
      run.handle?.stop()
      return true
    },

    /**
     * The test or install run that has not ended, if any: one at a time, since two would fight over the config's web
     * server and its port.
     * @returns {{ runId: string, kind: Kind } | null}
     */
    active() {
      for (const run of runs.values()) if (run.kind !== 'list' && run.summary === null) return { runId: run.id, kind: run.kind }
      return null
    },

    /**
     * @param {string} runId
     * @returns {{ done: number, total: number } | null}
     */
    progress(runId) {
      return runs.get(runId)?.progress ?? ended.get(runId)?.progress ?? null
    },

    /**
     * The end of a run's output, for a panel that opened after it began.
     * @param {string} runId
     */
    tail(runId) {
      const run = runs.get(runId)
      if (run !== undefined && run.summary === null) return (run.handle?.tail() ?? '').replace(ANSI, '')
      return ended.get(runId)?.tail ?? ''
    },

    /** Stops every run, for the plugin stopping: nothing more is posted. */
    stopAll() {
      for (const run of runs.values()) {
        if (run.summary === null && !run.cancelled) {
          run.cancelled = true
          run.handle?.stop()
        }
      }
      runs.clear()
      idle()
    }
  }
}

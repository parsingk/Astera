// @ts-check
// Runs (PE-04, design "Common to the three"). A log follow or an action can outlast a panel call (15 seconds), so it is a
// run: started by one message, reported by posts. Astera takes at most 64 KiB a post and 20 posts a second from a plugin;
// runs keep to 10 a second in all and to POST_TEXT_MAX of text as JSON a post, and hold at most RUN_BUFFER_MAX of
// waiting text a run (the oldest goes, and the next post says how much). Host code is not told when a panel closes, and
// two views of one panel share its id, so each run belongs to the panel view that started it, which renews it; a log
// run not renewed for LEASE_MS is stopped, or LEASE_HIDDEN_MS when its view said with its last renewal that it is
// hidden: Chromium wakes the timers of a page hidden for 5 minutes once a minute, so a hidden view's renewals can come a
// minute apart while it is still open. An approved action is never stopped for its view (final review I3): a half-done
// Compose up is worse than a finished one, and it has its own time limit and Cancel.

export const LEASE_MS = 30_000
export const LEASE_HIDDEN_MS = 150_000
export const FLUSH_MS = 250
export const POSTS_PER_SECOND = 10
/** Text a post carries, measured as JSON writes it (a control character takes 6 bytes there). */
export const POST_TEXT_MAX = 49_152
export const RUN_BUFFER_MAX = 1_048_576
/** Output is kept in pieces of at most this many UTF-16 units: at most 6 bytes each as JSON, so a piece always fits a post. */
const PIECE_UNITS = 8192

/** @typedef {import('./process.mjs').RunResult} RunResult */
/** @typedef {{ done: Promise<RunResult>, stop(): void }} Handle */
/**
 * @typedef {object} Run
 * @property {string} id
 * @property {string} view
 * @property {'logs' | 'action'} kind
 * @property {Handle | null} handle
 * @property {Array<{ text: string, bytes: number, json: number }>} pieces text waiting to be posted
 * @property {number} bytes the UTF-8 bytes waiting
 * @property {number} dropped bytes dropped since the last post that went
 * @property {boolean} inflight a post of this run's is on its way
 * @property {number} renewedAt
 * @property {number} leaseMs LEASE_MS, or LEASE_HIDDEN_MS after a renewal from a hidden view
 * @property {'lease' | 'cancel' | null} stoppedFor
 * @property {{ code: number | null, failure?: string, detail?: string } | null} ended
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

/**
 * @param {{ post(message: object): Promise<void>, now(): number, newId(): string, setInterval: typeof setInterval, clearInterval: typeof clearInterval }} deps
 */
export function createRuns(deps) {
  /** @type {Map<string, Run>} */
  const runs = new Map()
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
  const flushRun = (run) => {
    if (run.inflight || budget() <= 0) return
    if (run.pieces.length > 0) {
      /** @type {typeof run.pieces} */
      const taken = []
      let json = 0
      while (run.pieces.length > 0 && (taken.length === 0 || json + run.pieces[0].json <= POST_TEXT_MAX)) {
        const p = /** @type {(typeof run.pieces)[number]} */ (run.pieces.shift())
        json += p.json
        taken.push(p)
      }
      const dropped = run.dropped
      run.dropped = 0
      const bytes = taken.reduce((n, p) => n + p.bytes, 0)
      run.bytes -= bytes
      const message = { v: 1, type: 'run.output', runId: run.id, text: taken.map((p) => p.text).join(''), ...(dropped > 0 ? { dropped } : {}) }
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
    if (run.ended !== null) {
      const message = { v: 1, type: 'run.end', runId: run.id, ...run.ended }
      send(
        run,
        message,
        () => {
          runs.delete(run.id)
          if (runs.size === 0) idle()
        },
        () => {}
      )
    }
  }

  const flush = () => {
    const t = deps.now()
    const list = [...runs.values()]
    for (const run of list)
      if (run.kind === 'logs' && run.ended === null && run.stoppedFor === null && t - run.renewedAt > run.leaseMs) {
        run.stoppedFor = 'lease'
        run.handle?.stop()
      }
    if (list.length === 0) return
    // Each flush starts with the next run, so one run's flood never starves another's
    turn = (turn + 1) % list.length
    for (let i = 0; i < list.length; i++) flushRun(list[(turn + i) % list.length])
  }

  const idle = () => {
    if (timer !== null) deps.clearInterval(timer)
    timer = null
  }

  return {
    /**
     * Starts a run: `begin` starts its process, handing its output to the function it is given.
     * @param {{ view: string, kind: 'logs' | 'action', begin(onOutput: (text: string) => void): Handle }} o
     * @returns {string}
     */
    start(o) {
      // A new id each time: one that repeats after a plugin restart would let an old view's Cancel stop another run
      const id = deps.newId()
      /** @type {Run} */
      const run = { id, view: o.view, kind: o.kind, handle: null, pieces: [], bytes: 0, dropped: 0, inflight: false, renewedAt: deps.now(), leaseMs: LEASE_MS, stoppedFor: null, ended: null }
      runs.set(id, run)
      if (timer === null) timer = deps.setInterval(flush, FLUSH_MS)
      /** @param {string} text */
      const onOutput = (text) => {
        if (run.ended !== null || typeof text !== 'string' || text === '') return
        for (const p of piecesOf(text)) {
          run.pieces.push(p)
          run.bytes += p.bytes
        }
        while (run.bytes > RUN_BUFFER_MAX && run.pieces.length > 0) {
          const old = /** @type {(typeof run.pieces)[number]} */ (run.pieces.shift())
          run.bytes -= old.bytes
          run.dropped += old.bytes
        }
      }
      try {
        run.handle = o.begin(onOutput)
      } catch (e) {
        run.ended = { code: null, failure: 'spawn', detail: e instanceof Error ? e.message : String(e) }
        return id
      }
      run.handle.done.then(
        (r) => {
          if (run.stoppedFor === 'lease') run.ended = { code: null, failure: 'cancelled', detail: 'lease' }
          else if (run.stoppedFor === 'cancel') run.ended = { code: null, failure: 'cancelled' }
          else run.ended = { code: r.code, ...(r.failure !== undefined ? { failure: r.failure } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) }
        },
        (e) => {
          run.ended = { code: null, failure: 'spawn', detail: e instanceof Error ? e.message : String(e) }
        }
      )
      return id
    },

    /**
     * Renews the runs `view` started, for LEASE_HIDDEN_MS when it says it is hidden; answers the ones still running.
     * @param {string} view
     * @param {string[]} runIds
     * @param {boolean} hidden
     * @returns {string[]}
     */
    renew(view, runIds, hidden) {
      const t = deps.now()
      /** @type {string[]} */
      const alive = []
      for (const id of runIds) {
        const run = runs.get(id)
        if (run === undefined || run.view !== view || run.ended !== null || run.stoppedFor !== null) continue
        run.renewedAt = t
        run.leaseMs = hidden ? LEASE_HIDDEN_MS : LEASE_MS
        alive.push(id)
      }
      return alive
    },

    /**
     * @param {string} runId
     * @returns {boolean} whether a running run was stopped
     */
    cancel(runId) {
      const run = runs.get(runId)
      if (run === undefined || run.ended !== null || run.stoppedFor !== null) return false
      run.stoppedFor = 'cancel'
      run.handle?.stop()
      return true
    },

    /** Stops every run, for the plugin stopping: nothing more is posted. */
    stopAll() {
      for (const run of runs.values()) {
        if (run.ended === null && run.stoppedFor === null) {
          run.stoppedFor = 'cancel'
          run.handle?.stop()
        }
      }
      runs.clear()
      idle()
    }
  }
}

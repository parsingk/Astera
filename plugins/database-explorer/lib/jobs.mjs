// @ts-check
// Jobs (PE-05, design "Common to the three"). A running statement or an open write transaction can outlast a panel
// call (15 seconds), so it is a job: started by one message, its end posted as `{ v: 1, type: 'job.end', jobId, ... }`.
// Host code is not told when a panel closes, and two views of one panel share its id, so each job belongs to the panel
// view that started it, which renews it every 10 seconds; one not renewed for LEASE_MS (or LEASE_HIDDEN_MS after a
// renewal that said the view is hidden: Chromium then wakes its timers once a minute) is stopped: a statement
// cancelled, a transaction rolled back. A job's end is posted once; one Astera refused is tried again on the next sweep,
// at most POSTS_PER_SECOND a second, as a short failure after SHORT_AFTER refusals (an end too large to send), and given
// up after GIVE_UP. Until its end is delivered a job is still going for its view's renewals.

export const LEASE_MS = 30_000
export const LEASE_HIDDEN_MS = 150_000
export const SWEEP_MS = 1000
const POSTS_PER_SECOND = 10
const SHORT_AFTER = 5
const GIVE_UP = 10

/**
 * @typedef {object} Job
 * @property {string} id
 * @property {string} view
 * @property {'statement' | 'transaction' | 'export' | 'import' | 'structure'} kind an import and a change of structure are
 *   never stopped by their lease (schema export and import design: a half-applied MySQL structure is worse than a finished
 *   one); each has its own time limit
 * @property {() => Promise<void> | void} stop
 * @property {number} renewedAt
 * @property {number} leaseMs
 * @property {'lease' | 'cancel' | null} stoppedFor
 * @property {object | null} ended what its end says, once it has one
 * @property {boolean} inflight its end's post is on its way
 * @property {number} tries how many times Astera refused its end
 */

/**
 * @param {{ post(message: object): Promise<void>, now(): number, newId(): string, setInterval: typeof setInterval, clearInterval: typeof clearInterval }} deps
 */
export function createJobs(deps) {
  /** @type {Map<string, Job>} */
  const jobs = new Map()
  /** @type {number[]} */
  let sent = []
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null

  const idle = () => {
    if (timer !== null) deps.clearInterval(timer)
    timer = null
  }

  /** @param {Job} job */
  const postEnd = (job) => {
    if (job.ended === null || job.inflight) return
    const t = deps.now()
    sent = sent.filter((x) => t - x < 1000)
    if (sent.length >= POSTS_PER_SECOND) return
    sent.push(t)
    job.inflight = true
    deps.post({ v: 1, type: 'job.end', jobId: job.id, ...job.ended }).then(
      () => {
        jobs.delete(job.id)
        if (jobs.size === 0) idle()
      },
      () => {
        job.inflight = false
        job.tries++
        if (job.tries === SHORT_AFTER) job.ended = { failure: 'failed', detail: 'its end could not be sent to the panel' }
        if (job.tries >= GIVE_UP) {
          jobs.delete(job.id)
          if (jobs.size === 0) idle()
        }
      }
    )
  }

  /**
   * Ends a job by Astera's side (a lease run out, a cancel): its stop, then its end, whatever its own work says later.
   * @param {Job} job
   * @param {'lease' | 'cancel'} why
   */
  const stopJob = (job, why) => {
    job.stoppedFor = why
    const end = why === 'lease' ? { failure: 'cancelled', detail: 'lease' } : { failure: 'cancelled' }
    Promise.resolve()
      .then(() => job.stop())
      .catch(() => {})
      .then(() => {
        job.ended = end
        postEnd(job)
      })
  }

  const sweep = () => {
    const t = deps.now()
    for (const job of [...jobs.values()]) {
      if (job.kind !== 'import' && job.kind !== 'structure' && job.ended === null && job.stoppedFor === null && t - job.renewedAt > job.leaseMs) stopJob(job, 'lease')
      else postEnd(job)
    }
  }

  return {
    /**
     * @param {{ view: string, kind: Job['kind'], stop(): Promise<void> | void }} o
     * @returns {string}
     */
    start(o) {
      const id = deps.newId()
      jobs.set(id, { id, view: o.view, kind: o.kind, stop: o.stop, renewedAt: deps.now(), leaseMs: LEASE_MS, stoppedFor: null, ended: null, inflight: false, tries: 0 })
      if (timer === null) timer = deps.setInterval(sweep, SWEEP_MS)
      return id
    },

    /**
     * The job's own end (its statement answered or failed, its transaction committed or rolled back), posted once;
     * ignored after Astera's side ended it.
     * @param {string} id
     * @param {object} end
     */
    finish(id, end) {
      const job = jobs.get(id)
      if (job === undefined || job.ended !== null || job.stoppedFor !== null) return
      job.ended = end
      postEnd(job)
    },

    /**
     * Renews the jobs `view` started, for LEASE_HIDDEN_MS when it says it is hidden; answers the ones still going (an end
     * not yet delivered, and a structure change another view started, included).
     * @param {string} view
     * @param {string[]} ids
     * @param {boolean} hidden
     * @returns {string[]}
     */
    renew(view, ids, hidden) {
      const t = deps.now()
      /** @type {string[]} */
      const alive = []
      for (const id of ids) {
        const job = jobs.get(id)
        // A structure change is held by no view: one that opens after it started follows it too
        if (job === undefined || (job.view !== view && job.kind !== 'structure')) continue
        // One whose end is decided and not yet delivered is still going: the panel waits for its end
        if (job.ended === null && job.stoppedFor === null) {
          job.renewedAt = t
          job.leaseMs = hidden ? LEASE_HIDDEN_MS : LEASE_MS
        }
        alive.push(id)
      }
      return alive
    },

    /**
     * @param {string} id
     * @returns {boolean} whether a job still going was stopped
     */
    cancel(id) {
      const job = jobs.get(id)
      if (job === undefined || job.ended !== null || job.stoppedFor !== null) return false
      stopJob(job, 'cancel')
      return true
    },

    /** @param {string} id */
    get(id) {
      return jobs.get(id)
    },

    /** Stops every job, for the plugin stopping: nothing more is posted. */
    stopAll() {
      for (const job of jobs.values())
        if (job.ended === null && job.stoppedFor === null) {
          job.stoppedFor = 'cancel'
          Promise.resolve()
            .then(() => job.stop())
            .catch(() => {})
        }
      jobs.clear()
      idle()
    }
  }
}

// @ts-check
// Changes agents asked for, waiting for the person (plugin agent tools design §3). Each is posted to the panels
// (`agent.request`), which show it on a card in its project; a panel opened later asks for the ones still waiting
// (`pending`). The person's Run claims it, once, and the run settles it; their Decline, or Astera's approval ending
// (`expiresAt`, from the call's approveBy), ends it at once. A claimed write that never starts (the panel gone between
// Run and the write) ends CLAIM_MS later (the final review). A request leaves the panels' lists once
// (`agent.request-end`), whatever took it out.

/** How long a claimed request waits for its write to start: a plan lives 2 minutes (write.mjs PLAN_LIFETIME_MS). */
export const CLAIM_MS = 125_000

/**
 * @typedef {{ kind: 'write', profileId: string, profileName: string, database: string | number, sql: string, autoCommits: boolean,
 *   agent: { name: string, vendor: string } | null, project: string, projectName: string | null, root: string | null, expiresAt: number,
 *   fingerprint: string }} RequestInput
 * @typedef {RequestInput & { id: string }} Request
 * An outcome: committed; or nothing changed (rolled back, declined, not approved in time, not allowed, not run); or `failed`,
 * a write that ran and failed or may have run (the agent hears a failure, never "refused").
 * @typedef {{ state: 'committed', affectedRows?: number | null, autoCommitted?: boolean } | { state: 'rolled-back' | 'declined' | 'not-approved' | 'not-allowed' | 'not-run' | 'failed', detail: string }} Outcome
 * @typedef {{ request: Request, resolve(o: Outcome): void, timer: ReturnType<typeof setTimeout> | null, claimed: boolean, claimTimer: ReturnType<typeof setTimeout> | null }} Open
 */

/**
 * @param {{ post(m: object): Promise<void>, now(): number, newId(): string, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 */
export function createAgentRequests(deps) {
  /** @type {Map<string, Open>} */
  const open = new Map()

  /** What a panel is shown: everything but the project's folder and the connection's fingerprint. @param {Request} r */
  const shown = (r) => {
    const { root: _root, fingerprint: _fingerprint, ...rest } = r
    return rest
  }
  /** Out of the panels' lists. @param {Open} o */
  const leave = (o) => {
    if (o.timer !== null) deps.clearTimeout(o.timer)
    o.timer = null
    void deps.post({ v: 1, type: 'agent.request-end', id: o.request.id }).catch(() => {})
  }
  /** Ends a request with its outcome. @param {string} id @param {Outcome} outcome */
  const end = (id, outcome) => {
    const o = open.get(id)
    if (o === undefined) return
    open.delete(id)
    if (o.claimTimer !== null) deps.clearTimeout(o.claimTimer)
    if (!o.claimed) leave(o)
    o.resolve(outcome)
  }

  return {
    /**
     * @param {RequestInput} input
     * @returns {Promise<Outcome>}
     */
    add(input) {
      /** @type {Request} */
      const request = { id: deps.newId(), ...input }
      return new Promise((resolve) => {
        /** @type {Open} */
        const o = { request, resolve, timer: null, claimed: false, claimTimer: null }
        open.set(request.id, o)
        o.timer = deps.setTimeout(() => {
          if (!o.claimed) end(request.id, { state: 'not-approved', detail: 'nobody approved it in Database Explorer in time' })
        }, Math.max(0, input.expiresAt - deps.now()))
        void deps.post({ v: 1, type: 'agent.request', request: shown(request) }).catch(() => {})
      })
    },

    /** The requests waiting in a project (its projectKey), oldest first. @param {string} project */
    pending(project) {
      return [...open.values()].filter((o) => !o.claimed && o.request.project === project).map((o) => shown(o.request))
    },

    /** How many wait in other projects. @param {string} project */
    elsewhere(project) {
      return [...open.values()].filter((o) => !o.claimed && o.request.project !== project).length
    },

    /** The person's Run: the request, once, or null when it is no longer waiting. @param {unknown} id @returns {Request | null} */
    claim(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (o === undefined || o.claimed) return null
      o.claimed = true
      leave(o)
      const rid = o.request.id
      o.claimTimer = deps.setTimeout(() => end(rid, { state: 'not-run', detail: 'Run was pressed in Database Explorer, but the write never started' }), CLAIM_MS)
      return o.request
    },

    /** The claimed request's write started: its run settles it now. @param {unknown} id */
    started(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (o === undefined || o.claimTimer === null) return
      deps.clearTimeout(o.claimTimer)
      o.claimTimer = null
    },

    /** @param {unknown} id @param {Outcome} outcome */
    settle(id, outcome) {
      if (typeof id === 'string') end(id, outcome)
    },

    /** The person's Decline: whether a waiting request was declined. @param {unknown} id */
    decline(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (o === undefined || o.claimed) return false
      end(o.request.id, { state: 'declined', detail: 'the person declined it in Database Explorer' })
      return true
    },

    /** The plugin stopping: every request still waiting ends. A claimed one is its run's to settle (a transaction the stop
     *  rolls back); when the plugin's process ends with it, Astera ends the call. */
    stopAll() {
      for (const [id, o] of [...open]) if (!o.claimed) end(id, { state: 'not-run', detail: 'Database Explorer stopped before it ran' })
    }
  }
}

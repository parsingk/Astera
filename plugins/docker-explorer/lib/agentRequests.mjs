// @ts-check
// Actions agents asked for, waiting for the person (plugin agent tools design §3, §7). Each is posted to the panels
// (`agent.request`), which show it on a card; a panel opened later asks for the ones still waiting (`pending`). Docker's
// contexts are this computer's, not a project's, so every panel shows every request. The person's Run claims it, once,
// and its run settles it; their Decline, or Astera's approval ending (`expiresAt`, from the call's approveBy), ends it at
// once. A claimed action that never starts (its Run could not plan it, or the panel was gone before it acted) ends
// CLAIM_MS later (the final review). A request leaves the panels' lists once (`agent.request-end`), whatever took it out.

/** How long a claimed request waits for its action to start: a plan lives 2 minutes (actions.mjs PLAN_LIFETIME_MS). */
export const CLAIM_MS = 125_000

/**
 * @typedef {{ kind: 'action', action: string, target: string, command: string, context: string, endpoint: string, remote: boolean,
 *   agent: { name: string, vendor: string } | null, projectName: string | null, root: string | null, input: { action: string, container?: string, project?: string },
 *   expiresAt: number }} RequestInput
 * @typedef {RequestInput & { id: string }} Request
 * An outcome: done; or nothing ran (declined, not approved in time, not allowed, not run); or `failed`, an action that ran
 * and failed or may have run part way (the agent hears a failure, never "refused").
 * @typedef {{ state: 'done', output: string } | { state: 'declined' | 'not-approved' | 'not-allowed' | 'not-run' | 'failed', detail: string }} Outcome
 * @typedef {{ request: Request, resolve(o: Outcome): void, timer: ReturnType<typeof setTimeout> | null, claimed: boolean, claimTimer: ReturnType<typeof setTimeout> | null }} Open
 */

/**
 * @param {{ post(m: object): Promise<void>, now(): number, newId(): string, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 */
export function createAgentRequests(deps) {
  /** @type {Map<string, Open>} */
  const open = new Map()

  /** What a panel is shown: everything but the project's folder and the call's own input. @param {Request} r */
  const shown = (r) => {
    const { root: _root, input: _input, ...rest } = r
    return rest
  }
  /** Out of the panels' lists. @param {Open} o */
  const leave = (o) => {
    if (o.timer !== null) deps.clearTimeout(o.timer)
    o.timer = null
    void deps.post({ v: 1, type: 'agent.request-end', id: o.request.id }).catch(() => {})
  }
  /** @param {string} id @param {Outcome} outcome */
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
          if (!o.claimed) end(request.id, { state: 'not-approved', detail: 'nobody approved it in Docker Explorer in time' })
        }, Math.max(0, input.expiresAt - deps.now()))
        void deps.post({ v: 1, type: 'agent.request', request: shown(request) }).catch(() => {})
      })
    },

    /** The requests waiting, oldest first. */
    pending() {
      return [...open.values()].filter((o) => !o.claimed).map((o) => shown(o.request))
    },

    /** The person's Run: the request, once, or null when it is no longer waiting. @param {unknown} id @returns {Request | null} */
    claim(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (o === undefined || o.claimed) return null
      o.claimed = true
      leave(o)
      const rid = o.request.id
      o.claimTimer = deps.setTimeout(() => end(rid, { state: 'not-run', detail: 'Run was pressed in Docker Explorer, but the action never started' }), CLAIM_MS)
      return o.request
    },

    /** The claimed request's action started: its run settles it now. @param {unknown} id */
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
      end(o.request.id, { state: 'declined', detail: 'the person declined it in Docker Explorer' })
      return true
    },

    /** The plugin stopping: every request still waiting ends. A claimed one is its run's to settle. */
    stopAll() {
      for (const [id, o] of [...open]) if (!o.claimed) end(id, { state: 'not-run', detail: 'Docker Explorer stopped before it ran' })
    }
  }
}

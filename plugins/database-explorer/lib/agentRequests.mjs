// @ts-check
// Changes agents asked for, waiting for the person (plugin agent tools design §3). Each is posted to the panels
// (`agent.request`), which show it on a card in its project; a panel opened later asks for the ones still waiting
// (`pending`). The person's Run claims it, once, and the run settles it; their Decline, or Astera's approval ending
// (`expiresAt`, from the call's approveBy), ends it at once. A request leaves the panels' lists once
// (`agent.request-end`), whatever took it out.

/**
 * @typedef {{ kind: 'write', profileId: string, profileName: string, database: string | number, sql: string, autoCommits: boolean,
 *   agent: { name: string, vendor: string } | null, project: string, projectName: string | null, root: string | null, expiresAt: number }} RequestInput
 * @typedef {RequestInput & { id: string }} Request
 * @typedef {{ state: 'committed', affectedRows?: number | null, autoCommitted?: boolean } | { state: 'rolled-back' | 'declined' | 'not-approved' | 'not-allowed' | 'failed', detail: string }} Outcome
 * @typedef {{ request: Request, resolve(o: Outcome): void, timer: ReturnType<typeof setTimeout> | null, claimed: boolean }} Open
 */

/**
 * @param {{ post(m: object): Promise<void>, now(): number, newId(): string, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 */
export function createAgentRequests(deps) {
  /** @type {Map<string, Open>} */
  const open = new Map()

  /** What a panel is shown: everything but the project's folder. @param {Request} r */
  const shown = (r) => {
    const { root: _root, ...rest } = r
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
        const o = { request, resolve, timer: null, claimed: false }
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
      return o.request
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
      for (const [id, o] of [...open]) if (!o.claimed) end(id, { state: 'failed', detail: 'Database Explorer stopped before it ran' })
    }
  }
}

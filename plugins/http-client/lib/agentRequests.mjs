// @ts-check
// Requests agents asked HTTP API Client to send, waiting for the person (HTTP Client agent tools design §5). Each is
// posted to the panels (`agent.request`), which show it on a card; a panel opened later asks for the ones still waiting
// (`agent.pending`). The origins agents may reach are the plugin's, not a project's, so every panel shows every request,
// with its project's name. The person's Send claims it, once, and the Host code sends it at once: the broker's own time
// limit ends that send, so no other timer waits on it. Their Decline, or Astera's approval ending (`expiresAt`, from the
// call's approveBy), ends it at once. A request leaves the panels' lists once (`agent.request-end`), whatever took it out.

/**
 * @typedef {{ method: string, url: string, headers: Record<string, string>, body?: string, bodyKind: string, origin: string,
 *   environment: string | null, saved: string | null, agent: { name: string, vendor: string } | null, projectName: string | null,
 *   req: import('./agentTools.mjs').Req, expiresAt: number }} RequestInput
 * @typedef {RequestInput & { id: string }} Request
 * An outcome: done, with the agent's answer; nothing went out (declined, not approved in time, not allowed, not run); or
 * `failed`, a request that may have reached the server (the agent hears a failure, never "refused").
 * @typedef {{ state: 'done', answer: { summary: string, data: unknown } } | { state: 'declined' | 'not-approved' | 'not-allowed' | 'not-run' | 'failed', detail: string }} Outcome
 * @typedef {{ request: Request, resolve(o: Outcome): void, timer: ReturnType<typeof setTimeout> | null, claimed: boolean }} Open
 */

/**
 * @param {{ post(m: object): Promise<void>, now(): number, newId(): string, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 */
export function createAgentRequests(deps) {
  /** @type {Map<string, Open>} */
  const open = new Map()

  /** What a panel is shown: everything but what only the Host code sends. @param {Request} r */
  const shown = (r) => {
    const { req: _req, ...rest } = r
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
    if (!o.claimed) leave(o)
    o.resolve(outcome)
  }

  return {
    /** @param {RequestInput} input @returns {Promise<Outcome>} */
    add(input) {
      /** @type {Request} */
      const request = { id: deps.newId(), ...input }
      return new Promise((resolve) => {
        /** @type {Open} */
        const o = { request, resolve, timer: null, claimed: false }
        open.set(request.id, o)
        o.timer = deps.setTimeout(() => {
          if (!o.claimed) end(request.id, { state: 'not-approved', detail: 'nobody sent it in HTTP API Client in time' })
        }, Math.max(0, input.expiresAt - deps.now()))
        void deps.post({ v: 1, type: 'agent.request', request: shown(request) }).catch(() => {})
      })
    },

    /** The requests waiting, oldest first. */
    pending() {
      return [...open.values()].filter((o) => !o.claimed).map((o) => shown(o.request))
    },

    /** The person's Send: the request, once, or null when it is no longer waiting. @param {unknown} id @returns {Request | null} */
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
      end(o.request.id, { state: 'declined', detail: 'the person declined it in HTTP API Client' })
      return true
    },

    /** The plugin stopping: every request still waiting ends. One being sent is its send's to settle. */
    stopAll() {
      for (const [id, o] of [...open]) if (!o.claimed) end(id, { state: 'not-run', detail: 'HTTP API Client stopped before it was sent' })
    }
  }
}

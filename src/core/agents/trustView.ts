// What a person's confirmation of an agent registration covers, as a pure string the Host hashes (trust.ts) and the
// renderer can import. No node imports here.
import type { ExternalReviewer } from '../settings/externalReviewers'

export type TrustProblem = 'unsafe' | 'busy' | 'failed'
/** `trusted`: the ids confirmed; `stored`: per id, the names of secret values held; `problem`: the store could not be read. */
export interface AgentStates { trusted: string[]; stored: Record<string, string[]>; problem?: TrustProblem }
export type AgentSecretWrite = { id: string; name: string; value: string }
/** A person's confirm of one saved registration (settings.confirmAgent): signed, or `changed` when the saved registration is
 *  not the content the confirm showed (ruling R11), and nothing was signed. Either way the states after it. */
export type AgentConfirmAnswer = { ok: true; states: AgentStates } | { ok: false; changed: true; states: AgentStates }
export type LaunchRefusalCode = 'AGENT_UNTRUSTED' | 'AGENT_SECRET_MISSING' | 'AGENT_TRUST_UNAVAILABLE'

/** The content a confirmation covers: id, command, args in order, and each env item's name, kind and plain value (env by
 *  name, so reordering rows changes nothing). Not the display name, preset, source, hidden flag or any secret value. */
export function canonicalOf(r: Pick<ExternalReviewer, 'id' | 'command' | 'args' | 'env'>): string {
  return JSON.stringify({
    v: 1, id: r.id, command: r.command, args: r.args,
    env: [...(r.env ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((e) => (e.secret ? [e.name, 1] : [e.name, 0, e.value]))
  })
}

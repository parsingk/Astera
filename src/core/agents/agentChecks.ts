// What the Host keeps of each custom agent registration's last Test (universal agents Task 3): the one line the Agents
// screen shows ("ready, 12:30", "error"). It holds no env value and no secret value: the message is redacted and cut.
// node:crypto is used for the hash, so only the Host and main import this at runtime; the renderer takes the type alone
// (`import type`, controller ruling R1).
import { createHash } from 'node:crypto'
import { canonicalOf } from './trustView'
import { agentErrorOf } from './errors'
import { redactSecrets } from '../remote/redact'
import type { ReviewerProbe } from '../acp/probeTypes'
import type { ExternalReviewer } from '../settings/externalReviewers'

export interface AgentCheck {
  at: string
  ok: boolean
  kind: string
  code?: string
  version?: string
  message?: string
  /** The registration content that was tested (contentHashOf): a record is read only while it still matches. */
  contentHash: string
}

export const CHECK_MESSAGE_MAX = 300

/** sha256 of the content a confirmation covers (canonicalOf), hex: an edit to the command, the args or an env item makes
 *  an older record stale. */
export function contentHashOf(r: ExternalReviewer): string {
  return createHash('sha256').update(canonicalOf(r)).digest('hex')
}

/** The record for a Test's answer; null for a refusal, which started nothing and says nothing about the agent. */
export function checkOf(p: ReviewerProbe, contentHash: string, at: string): AgentCheck | null {
  if (p.ok) {
    const version = p.cliVersion ?? p.agent.version
    return { at, ok: true, kind: 'ok', ...(version !== undefined ? { version } : {}), contentHash }
  }
  if (p.kind === 'refused') return null
  return {
    at,
    ok: false,
    kind: p.kind,
    code: agentErrorOf(p).code,
    ...(p.kind === 'too-old' ? { version: p.version } : {}),
    message: redactSecrets(p.message).slice(0, CHECK_MESSAGE_MAX),
    contentHash
  }
}

/** The record of this registration, only when it was made for the content it has now. */
export function currentCheck(checks: Record<string, AgentCheck>, r: ExternalReviewer): AgentCheck | undefined {
  const c = Object.hasOwn(checks, r.id) ? checks[r.id] : undefined
  return c !== undefined && c.contentHash === contentHashOf(r) ? c : undefined
}

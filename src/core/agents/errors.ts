import type { AcpFailureKind } from '../acp/shared'

// One normalized code for every agent failure, so the CLI, MCP and the UI say it the same way. The code comes from the
// kind of failure alone: no message or stderr text is read, so a rate limit, a sign-in or a billing error is never
// guessed from words an agent wrote (spec 3.5). `retryable` only classifies; nothing here retries anything.

export type AgentErrorCode =
  | 'NOT_INSTALLED'
  | 'UNSUPPORTED_VERSION'
  | 'AUTH_REQUIRED'
  | 'ENTITLEMENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'PERMISSION_DENIED'
  | 'UNSUPPORTED_CAPABILITY'
  | 'TRANSPORT_LOST'
  | 'PROVIDER_CRASH'
  | 'PROTOCOL_ERROR'
  | 'TIMEOUT'
  | 'CANCELED'
  | 'OUTCOME_UNKNOWN'
  | 'UNKNOWN'

export type AgentError = { code: AgentErrorCode; retryable: boolean; userAction: boolean }

/** An error that needs the person is never repeated automatically. */
const NEEDS_PERSON: ReadonlySet<AgentErrorCode> = new Set(['NOT_INSTALLED', 'UNSUPPORTED_VERSION', 'AUTH_REQUIRED', 'ENTITLEMENT_REQUIRED', 'PERMISSION_DENIED'])
const RETRYABLE: ReadonlySet<AgentErrorCode> = new Set(['TIMEOUT', 'PROVIDER_CRASH', 'TRANSPORT_LOST'])

const CODE_OF: Record<AcpFailureKind | 'not-found' | 'too-old', AgentErrorCode> = {
  'not-found': 'NOT_INSTALLED',
  'too-old': 'UNSUPPORTED_VERSION',
  'unsupported-version': 'UNSUPPORTED_VERSION',
  'sign-in': 'AUTH_REQUIRED',
  timeout: 'TIMEOUT',
  exited: 'PROVIDER_CRASH',
  violation: 'PERMISSION_DENIED',
  protocol: 'PROTOCOL_ERROR',
  'unsupported-capability': 'UNSUPPORTED_CAPABILITY',
  // An agent's error answer: its code and words are kept, but no rate limit, sign-in or billing is inferred from them (spec 3.5)
  'agent-error': 'UNKNOWN',
}

export function agentErrorOf(f: { kind: AcpFailureKind | 'not-found' | 'too-old' }): AgentError {
  const code: AgentErrorCode = Object.prototype.hasOwnProperty.call(CODE_OF, f.kind) ? CODE_OF[f.kind] : 'UNKNOWN'
  return { code, retryable: RETRYABLE.has(code), userAction: NEEDS_PERSON.has(code) }
}

/** The trailing text a Gate reason carries so the failure reads the same everywhere. */
export const codeSuffix = (f: { kind: AcpFailureKind | 'not-found' | 'too-old' }): string => ` (code ${agentErrorOf(f).code})`

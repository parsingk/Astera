// The evidence records the catalog's statuses come from (provider-capability-baseline.json, measured 2026-12-09). Only
// real-account records make a status supported; the ACP agents have none yet, so their work roles stay unverified.
import type { AgentCapabilities, Capability, Evidence, Role } from './types'

export interface EvidenceRecord {
  agentId: string
  capability: keyof AgentCapabilities | `role:${Role}`
  evidence: Evidence
}

const real = (ref: string): Evidence => ({ kind: 'real-account', ref, date: '2026-12-09', platform: 'win32', note: 'baseline measurement' })

const contract = (ref: string): Evidence => ({ kind: 'contract', ref, date: '2026-12-09', note: 'generic fake ACP agent; no vendor code on the path' })

type Cap = EvidenceRecord['capability']
const NATIVE = ['claude', 'codex'] as const
const ACP_IDS = ['google-antigravity', 'deepseek-harness', 'opencode', 'gemini-cli', 'github-copilot-cli'] as const

// Shipped native features the baseline's capabilities block marks present (usageMeter only for claude).
const NATIVE_FEATURES: [Cap, string][] = [
  ['structuredChat', 'src/core/chat (structured stream, shipped)'],
  ['streaming', 'src/core/chat (structured stream, shipped)'],
  ['toolCalls', 'src/core/chat (structured stream, shipped)'],
  ['permission', 'interactive tool approval in the CLI session (shipped)'],
  ['resume', 'CLI resume (shipped)'],
  ['accountRolling', 'src/core/rolling (account rolling, shipped)'],
  ['cancel', 'session process end (shipped)'],
  ['modelSelection', 'model choice per session (shipped)'],
  ['filesystemIsolation', "the CLI's own sandbox (sandbox design 6, shipped)"],
]

/** What the generic fake ACP agent's contract tests show for any ACP agent; a registered custom agent shares it. */
export const ACP_CONTRACT: readonly { capability: Cap; evidence: Evidence }[] = [
  { capability: 'role:worker', evidence: contract('src/core/orchestration/exec/externalWork.test.ts') },
  { capability: 'role:reviewer', evidence: contract('src/core/orchestration/exec/externalReview.test.ts') },
  { capability: 'cancel', evidence: contract('src/core/acp/client.test.ts') },
]

/** A run of one collaboration (universal agents Task 19): a coordinator handing a Task to a worker and reading what it came
 *  to, and, with `reviewer`, that reviewer reviewing the worker's revision. Catalog agent ids. Only such a record shows a
 *  pair or triple ran: what each agent showed in its own role (the records above) never does. */
export interface CollaborationRecord {
  coordinator: string
  worker: string
  reviewer?: string
  kind: 'real-account' | 'contract'
  ref: string
}

const RECORDS: readonly EvidenceRecord[] = [
  { agentId: 'claude', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'claude', capability: 'role:coordinator', evidence: real('coordinator.ts, astera-orchestration skill, external coordinator design 2026-10-13') },
  { agentId: 'claude', capability: 'role:worker', evidence: real('dispatchLoop.ts, workerStart.ts') },
  { agentId: 'claude', capability: 'role:reviewer', evidence: real('exec/review.ts (opposite provider)') },
  { agentId: 'codex', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'codex', capability: 'role:coordinator', evidence: real('coordinator.ts') },
  { agentId: 'codex', capability: 'role:worker', evidence: real('dispatchLoop.ts') },
  { agentId: 'codex', capability: 'role:reviewer', evidence: real('exec/review.ts') },
  ...NATIVE.flatMap(agentId => NATIVE_FEATURES.map(([capability, ref]) => ({ agentId, capability, evidence: real(ref) }))),
  { agentId: 'claude', capability: 'usage', evidence: real('src/core/usage (usage meter, shipped)') },
  ...ACP_IDS.flatMap(agentId => ACP_CONTRACT.map(r => ({ agentId, ...r }))),
  // A real OpenCode cancelled mid turn; it never ran a Task with a real model, so nothing real on worker or reviewer.
  { agentId: 'opencode', capability: 'cancel', evidence: { kind: 'real-account', ref: 'OpenCode 1.19.6 real cancel mid turn', date: '2026-12-07', version: '1.19.6', platform: 'win32' } },
]

/** No pair or triple has run yet, with real accounts or in a contract test that drives that pair end to end. */
const COLLABORATIONS: readonly CollaborationRecord[] = []

/** The per-agent records, with the collaboration records beside them as `collaborations`. */
export const EVIDENCE: readonly EvidenceRecord[] & { readonly collaborations: readonly CollaborationRecord[] } = Object.assign([...RECORDS], {
  collaborations: COLLABORATIONS
})

/** A status from what is built and what was shown: nothing built is unsupported; a real-account record is supported;
 *  otherwise unverified, saying whether only contract tests ran or nothing did. */
export function statusFrom(implemented: boolean, records: Evidence[]): Capability {
  if (!implemented) return { status: 'unsupported' }
  if (records.some(r => r.kind === 'real-account')) return { status: 'supported', evidence: records }
  if (records.length > 0) return { status: 'unverified', reason: 'contract tests only', evidence: records }
  return { status: 'unverified', reason: 'not run' }
}

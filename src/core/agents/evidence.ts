// The evidence records the catalog's statuses come from (provider-capability-baseline.json, measured 2026-12-09). Only
// real-account records make a status supported; the ACP agents have none yet, so their work roles stay unverified.
import type { AgentCapabilities, Capability, Evidence, Role } from './types'

export interface EvidenceRecord {
  agentId: string
  capability: keyof AgentCapabilities | `role:${Role}`
  evidence: Evidence
}

const real = (ref: string): Evidence => ({ kind: 'real-account', ref, date: '2026-12-09', platform: 'win32', note: 'baseline measurement' })

export const EVIDENCE: readonly EvidenceRecord[] = [
  { agentId: 'claude', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'claude', capability: 'role:coordinator', evidence: real('coordinator.ts, astera-orchestration skill, external coordinator design 2026-10-13') },
  { agentId: 'claude', capability: 'role:worker', evidence: real('dispatchLoop.ts, workerStart.ts') },
  { agentId: 'claude', capability: 'role:reviewer', evidence: real('exec/review.ts (opposite provider)') },
  { agentId: 'codex', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'codex', capability: 'role:coordinator', evidence: real('coordinator.ts') },
  { agentId: 'codex', capability: 'role:worker', evidence: real('dispatchLoop.ts') },
  { agentId: 'codex', capability: 'role:reviewer', evidence: real('exec/review.ts') },
]

/** A status from what is built and what was shown: nothing built is unsupported; a real-account record is supported;
 *  otherwise unverified, saying whether only contract tests ran or nothing did. */
export function statusFrom(implemented: boolean, records: Evidence[]): Capability {
  if (!implemented) return { status: 'unsupported' }
  if (records.some(r => r.kind === 'real-account')) return { status: 'supported', evidence: records }
  if (records.length > 0) return { status: 'unverified', reason: 'contract tests only', evidence: records }
  return { status: 'unverified', reason: 'not run' }
}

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

/** The records a capability of an agent rests on: its own, or, for a registered custom agent, which has none of its own,
 *  the generic ACP contract's, which cover it like any ACP agent. The catalog's statuses and the matrix's role tallies
 *  both read them this way. */
export function recordsOf(records: readonly EvidenceRecord[], agentId: string, capability: Cap): Evidence[] {
  if (agentId.startsWith('custom.')) return ACP_CONTRACT.filter(r => r.capability === capability).map(r => r.evidence)
  return records.filter(r => r.agentId === agentId && r.capability === capability).map(r => r.evidence)
}

interface CollaborationRun {
  /** Catalog agent ids. */
  coordinator: string
  worker: string
  reviewer?: string
  ref: string
  /** The day it ran, ISO (YYYY-MM-DD). */
  date: string
  platform?: NodeJS.Platform
  note?: string
}

/**
 * A run of one collaboration (universal agents Task 19): only such a record shows a pair or a triple ran, and what each
 * agent showed in its own role (the records below) never does. It counts only when the whole loop ran through the
 * common tools (spec §10.4 Gate, UA-54): the coordinator delegated a Task to the worker, read the result it reported,
 * and sent a follow-up revision that the worker worked; with `reviewer`, that reviewer also reviewed the worker's
 * revision. A session that ran without the report being read back and followed up is no record.
 *
 * A real-account record names the version of every agent it involved (`version`, by catalog id), and it is stale once
 * any of them changes (UA-64): the pair is then to be shown as needing a new run, not as verified.
 * TODO(universal agents): show that staleness. The matrix starts nothing and so knows no installed version (only
 * `agents doctor` asks a program for it, afresh), so `agents matrix` reads every record as current for now.
 */
export type CollaborationRecord =
  | (CollaborationRun & { kind: 'contract'; version?: Readonly<Record<string, string>> })
  | (CollaborationRun & { kind: 'real-account'; version: Readonly<Record<string, string>> })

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

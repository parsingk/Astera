// The evidence records the catalog's statuses come from (provider-capability-baseline.json, measured 2026-12-09). Only
// real-account records make a status supported; of the ACP agents only Antigravity has any (its worker role from PoC-A, and seven conversation-session capabilities from the S5 real run, and its terminal session from the S5b real run), plus OpenCode's cancel and its terminal session (S5b real run), so every other ACP status stays unverified. The S5c real run added records for both agents' terminal sessions and Antigravity's conversation, each opened from New Session's account list.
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
  { capability: 'role:interactive', evidence: contract('src/host/acpSessions.test.ts') },
  { capability: 'structuredChat', evidence: contract('src/core/acpSessions/conversation.test.ts') },
  { capability: 'configOptions', evidence: contract('src/core/acp/connection.test.ts') },
  { capability: 'resume', evidence: contract('src/host/acpResume.test.ts') },
]

/** The records a capability of an agent rests on: its own, or, for a registered custom agent, which has none of its own,
 *  the generic ACP contract's, which cover it like any ACP agent. The catalog's statuses and the matrix's role tallies
 *  both read them this way. */
export function recordsOf(records: readonly EvidenceRecord[], agentId: string, capability: Cap): Evidence[] {
  if (agentId.startsWith('custom.')) return ACP_CONTRACT.filter(r => r.capability === capability).map(r => r.evidence)
  return records.filter(r => r.agentId === agentId && r.capability === capability).map(r => r.evidence)
}

/** The class a collaboration record names an ACP agent by when a contract test drove it with the generic fake ACP agent:
 *  it stands for every agent whose integration is ACP (a built-in ACP entry, or a registered custom agent), since each of
 *  them takes the one shared ACP path, and for no other (matrix.ts). Only a real-account record, which names the agent
 *  itself, verifies a named product. */
export const ACP_CLASS = 'acp'

interface CollaborationRun {
  /** Catalog agent ids, or `acp` (ACP_CLASS) for every ACP agent at once. */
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

/** The S5 real-account run of Antigravity's conversation session: one record per capability it showed. */
const s5Run = (note: string): Evidence => ({ kind: 'real-account', ref: 'S5 real run 2026-12-10, acp_d3fdebad10f8', date: '2026-12-10', version: '1.5.27', platform: 'win32', note })

/** The contract tests of the terminal sessions (S5b): the launch builders, the status channels, the Host's pty ownership and the app's tabs. The 2026-12-11 real run is recorded for Antigravity and OpenCode (below). */
const TERMINAL_CONTRACT = [
  'src/core/agentTerminals/launch.test.ts',
  'src/core/agentTerminals/status.test.ts',
  'src/core/agentTerminals/opencodePlugin.test.ts',
  'src/host/agentTerminals.test.ts',
  'src/renderer/src/lib/agentTerminals.test.ts',
]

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
  // Antigravity worked two delegated attempts with its own sign-in (PoC-A). It was not run as a reviewer, and its cancel was not exercised.
  // The S5 real run (2026-12-10) held a conversation with it in an Astera agent session: edit and execute turns, a permission
  // request answered from the app's card in manual mode, config options, and a resume after its process was killed. Its cancel,
  // reviewer role and fork were not exercised by it.
  { agentId: 'google-antigravity', capability: 'role:worker', evidence: { kind: 'real-account', ref: 'PoC-A 2026-12-10, dsp_43156e482407d995, dsp_4323c04284700ee0', date: '2026-12-10', version: '1.5.27', platform: 'win32', note: 'permissions were answered in yolo mode' } },
  // A terminal agent session's own CLI starts a Run and keeps it with check --run, which makes it the Run's external coordinator.
  // Contract only: no real agent has coordinated a Run yet.
  ...(['google-antigravity', 'opencode'] as const).map((agentId): EvidenceRecord => ({
    agentId, capability: 'role:coordinator', evidence: { kind: 'contract', ref: 'src/host/agentTerminals.commands.test.ts', date: '2026-12-11', note: 'fake pty; the Host command layer called as the agt_ session, opened as this agent in the test; the command-layer path does not depend on the preset; no real agent or account' }
  })),
  ...(['google-antigravity', 'opencode'] as const).flatMap(agentId => TERMINAL_CONTRACT.map((ref): EvidenceRecord => ({
    agentId, capability: 'terminalSession', evidence: { kind: 'contract', ref, date: '2026-12-10', note: 'fake agent program and fake status channel; no real agent or account' }
  }))),
  // The S5b real run (2026-12-11) opened Antigravity as a terminal session tab and saw the whole path.
  { agentId: 'google-antigravity', capability: 'terminalSession', evidence: { kind: 'real-account', ref: 'S5b real run 2026-12-11, agt_beb2ddbce382, agt_3643a3510b2e', date: '2026-12-11', version: '1.5.28', platform: 'win32', note: 'session tab from New Session › Terminal; OSC 7501 spinner; Default mode asked before a command, needs-you mark and desktop notification; app reopen kept the tab; Host restart gave Ended with Resume; stop then resume on the same conversation' } },
  // OpenCode 1.19.6 saw the whole path too, with qwen3:4b on Ollama 0.40.21 (llama3.2 and qwen2.5-coder could not call tools, and qwen3 hit a parse error on the older Ollama 0.9.0).
  { agentId: 'opencode', capability: 'terminalSession', evidence: { kind: 'real-account', ref: 'S5b real run 2026-12-11, agt_4c7fea8f3af5, agt_87f47cdef06e', date: '2026-12-11', version: '1.19.6', platform: 'win32', note: 'session tab from New Session › Terminal; status plugin spinner and done; it asked before a shell command, with the needs-you mark in front and in the background and a desktop notification; allowed, it ran; stop then resume reopened the same session; local model qwen3:4b on Ollama 0.40.21' } },
  // The S5c real run (2026-12-11) started both from New Session's account list in a profile with no registration: Astera
  // found agy by itself, and OpenCode's path was typed in Settings › Accounts. Recorded: both terminal sessions and
  // Antigravity's conversation, each answering one short question. Nothing else was exercised.
  { agentId: 'google-antigravity', capability: 'terminalSession', evidence: { kind: 'real-account', ref: 'S5c real run 2026-12-11, opened from the account list, agt_3819206b0376', date: '2026-12-11', version: '1.5.28', platform: 'win32', note: "picked as Antigravity 계정 in New Session › Terminal, auto-registered from the start-up search; the tab took the item's name; agy answered one question; its statusLine quota showed in the list and in Settings › Accounts" } },
  { agentId: 'opencode', capability: 'terminalSession', evidence: { kind: 'real-account', ref: 'S5c real run 2026-12-11, opened from the account list, agt_1bc13b71c4e4', date: '2026-12-11', version: '1.19.6', platform: 'win32', note: "picked as OpenCode 계정 in New Session › Terminal, registered by a typed path; the tab took the item's name; status plugin working then waiting; one question answered; local model qwen3-4b-16k on Ollama 0.40.21" } },
  { agentId: 'google-antigravity', capability: 'role:interactive', evidence: { kind: 'real-account', ref: 'S5c real run 2026-12-11, opened from the account list, acp_b2cbf3a26081', date: '2026-12-11', version: '1.5.28', platform: 'win32', note: 'picked as Antigravity 계정 in New Session › Chat; the conversation opened ready and answered one question' } },
  ...([
    ['role:interactive', 'a person held a conversation with it in an Astera agent session (edit and command turns, then end)'],
    ['structuredChat', 'turns, messages and tool cards showed in the conversation view'],
    ['streaming', 'message.delta events were in the journal'],
    ['toolCalls', 'tool.requested and tool.result for an edit, and an execute call, showed as tool cards'],
    ['permission', 'manual mode; a person allowed an execute request from the app card (a real session/request_permission)'],
    ['configOptions', 'thought_level set high, low, high; a bad value was refused naming the offered values'],
    ['resume', 'agy process killed; the same provider session reopened (reason resumed) and recalled the earlier turn'],
  ] as [Cap, string][]).map(([capability, note]): EvidenceRecord => ({ agentId: 'google-antigravity', capability, evidence: s5Run(note) })),
]

const CONTRACT_SUITE = 'src/core/orchestration/collabContract.test.ts'
/** A direction the contract suite drove to the end, reviewed by `reviewer`. */
const driven = (coordinator: string, worker: string, reviewer: string): CollaborationRecord => ({
  kind: 'contract',
  coordinator,
  worker,
  reviewer,
  ref: CONTRACT_SUITE,
  date: '2026-12-10',
  platform: 'win32',
  note: [coordinator, worker, reviewer].includes(ACP_CLASS)
    ? 'driven with a fake ACP agent on the shared ACP path, and fake Claude and Codex worker sessions; no real agent program or account'
    : 'driven with fake Claude and Codex worker sessions; no real agent program or account'
})

/** What the contract suite (universal agents Task 20) drove end to end through the common tools: every eligible pair of
 *  its registry, reviewed by its first independent reviewer, and the core triples, each a contract record, then the one
 *  record of a run with real accounts (PoC-A: Claude, Antigravity, Codex). Every other pair or triple has a contract
 *  record only. The suite checks that its contract records are exactly the directions it drove. */
const COLLABORATIONS: readonly CollaborationRecord[] = [
  driven('claude', 'claude', 'codex'),
  driven('claude', 'codex', 'claude'),
  driven('claude', ACP_CLASS, 'claude'),
  driven('claude', ACP_CLASS, 'codex'),
  driven('claude', 'codex', ACP_CLASS),
  driven('codex', 'claude', 'codex'),
  driven('codex', 'codex', 'claude'),
  driven('codex', ACP_CLASS, 'claude'),
  // The first run with real accounts: Claude delegated to Antigravity, read both revisions, revised once, and Codex reviewed the revision.
  {
    kind: 'real-account',
    coordinator: 'claude',
    worker: 'google-antigravity',
    reviewer: 'codex',
    ref: 'PoC-A 2026-12-10, run_548ca9398c113e94',
    date: '2026-12-10',
    platform: 'win32',
    version: { claude: '2.1.341', 'google-antigravity': '1.5.27', codex: '0.172.0' },
    note: 'scratch Host at 8f599031; Claude delegated tsk_d0e339396d408b12 to agy acp, read revisions 1 and 2 with tasks result, revised once; the coordinator also asked it to commit; agy committed both in the project folder (seed:npm:test exit 0 each); Codex reviewed revision 2, cross-agent, approved'
  }
]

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

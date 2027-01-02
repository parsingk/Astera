// The evidence records the catalog's statuses come from (provider-capability-baseline.json, measured 2026-12-09). Only
// real-account records make a status supported. Of the ACP agents, Antigravity has real-account records for its worker role (PoC-A), seven conversation-session capabilities (S5 real run) and its terminal session (S5b real run). OpenCode has them for cancel, its terminal session (S5b), and, from release step 3's real role runs, its worker, reviewer, coordinator and interactive roles, structured chat, streaming and tool calls. Copilot has them for its conversation, terminal session, permission asks, Astera tools and accounts (real run 2026-12-17). Every other ACP status stays unverified. The S5c real run added records for both agents' terminal sessions and Antigravity's conversation, each opened from New Session's account list. Release step 3 (2026-12-11) ran real role runs B, A', C, D and F' on a scratch Host (coordinator, worker and reviewer, and an OpenCode chat); Antigravity's run E stopped on its weekly quota and was done on 2027-01-02 (below). Release step 8 (2026-12-12) built the model, thought level and mode pickers and attachments of the agent chat, shown as contract records for every ACP agent; its real check on a scratch Host adds real-account records for Antigravity's thought level and mode and OpenCode's model and mode, and none for attachments, since nothing was sent. Release step 9 (2026-12-12) built the limit auto-resume of Antigravity's terminal sessions (limitResume), shown as a contract record only: no resume through a real reset was observed. The model profiles real runs (2026-12-13, Runs 1-4, Ruling 31) add real-account records for OpenCode's model profiles and usage. The chat coordinator real run (T13, 2026-12-15) adds one for OpenCode's MCP: a real chat got the Astera tools and called them. Its chat coordinator stays a contract record, as that run's worker was a fake account with no reviewer, and its resume record waits for a check that the reopened conversation recalls an earlier turn. The Antigravity real run (2027-01-02) adds records for its coordinator role, from a terminal and from a chat, its reviewer role, its Astera tools, attachments, cancel and model choice.
import type { AgentCapabilities, Capability, Evidence, Role } from './types'

export interface EvidenceRecord {
  agentId: string
  capability: keyof AgentCapabilities | `role:${Role}`
  evidence: Evidence
}

const real = (ref: string, note = 'baseline measurement'): Evidence => ({ kind: 'real-account', ref, date: '2026-12-09', platform: 'win32', note })
/** The note of a native feature the 2026-12-09 baseline did not measure. */
const NOT_IN_BASELINE = 'shipped feature, not in the 2026-12-09 baseline'

const contract = (ref: string): Evidence => ({ kind: 'contract', ref, date: '2026-12-09', note: 'generic fake ACP agent; no vendor code on the path' })

type Cap = EvidenceRecord['capability']
const NATIVE = ['claude', 'codex'] as const
const ACP_IDS = ['google-antigravity', 'deepseek-harness', 'opencode', 'gemini-cli', 'github-copilot-cli', 'grok-build', 'kimi-code', 'qwen-code', 'pi'] as const

// Shipped native features the baseline's capabilities block marks present (usageMeter only for claude), and two long-standing Astera
// features the baseline did not measure: the account chosen per session and the MCP servers shared with the sessions; and sessions on a paired Runtime (Remote Runtime).
const NATIVE_FEATURES: [Cap, string, string?][] = [
  ['structuredChat', 'src/core/chat (structured stream, shipped)'],
  ['streaming', 'src/core/chat (structured stream, shipped)'],
  ['toolCalls', 'src/core/chat (structured stream, shipped)'],
  ['permission', 'interactive tool approval in the CLI session (shipped)'],
  ['resume', 'CLI resume (shipped)'],
  ['accountRolling', 'src/core/rolling (account rolling, shipped)'],
  ['limitResume', 'src/core/rolling (account rolling, shipped)'],
  ['cancel', 'session process end (shipped)'],
  ['modelSelection', 'model choice per session (shipped)'],
  ['accountSelection', 'account choice per session (shipped)', NOT_IN_BASELINE],
  ['mcp', 'MCP servers shared with Claude Code and Codex sessions (shipped; Settings > MCP & Skills)', NOT_IN_BASELINE],
  ['remote', 'sessions on a paired Runtime (remote runtime design, shipped)', NOT_IN_BASELINE],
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
  // Step 8: the chat's model, thought level and mode come from the config options (acpModelControlOf, the Host's sessions-option and its BUSY hold); files go as resource_link and an image as an image block (prompt blocks, app-only attachments).
  { capability: 'modelSelection', evidence: contract('src/renderer/src/lib/acpModelControl.test.ts') },
  { capability: 'modelSelection', evidence: contract('src/host/remoteSessions.acp.test.ts') },
  { capability: 'reasoningSelection', evidence: contract('src/renderer/src/lib/acpModelControl.test.ts') },
  { capability: 'attachments', evidence: contract('src/core/acp/connection.test.ts') },
  { capability: 'attachments', evidence: contract('src/host/acpSessions.test.ts') },
  { capability: 'attachments', evidence: contract('src/core/orchestration/command.acpSessions.test.ts') },
  // A fake ACP agent coordinates a Run from a chat through the stdio Astera tools it was handed (collabContract.test.ts)
  { capability: 'chatCoordinator', evidence: contract('src/core/orchestration/collabContract.test.ts') },
  { capability: 'mcp', evidence: contract('src/core/orchestration/collabContract.test.ts') },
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

/** The release step 8 real check's records: one per picker the agent confirmed. */
const r8Run = (session: string, version: string, note: string): Evidence => ({ kind: 'real-account', ref: `R8 real run 2026-12-12, ${session}`, date: '2026-12-12', version, platform: 'win32', note })

/** The model profiles real runs (task 12, 2026-12-13, task-12-run-report.md): `run` names the run and its sessions. */
const mpRun = (run: string, version: string, note: string): Evidence => ({ kind: 'real-account', ref: `Model profiles real run 2026-12-13, ${run}`, date: '2026-12-13', version, platform: 'win32', note })

/** The real run of Antigravity 1.6.7 with a Google account (2027-01-02), on a scratch Host in yolo unless the note says otherwise: `session` names what showed it. */
const agyRun = (session: string, note: string): Evidence => ({ kind: 'real-account', ref: `Antigravity real run 2027-01-02, ${session}`, date: '2027-01-02', version: '1.6.7', platform: 'win32', note })

/** The real check of Copilot with a GitHub account on Copilot Free (2026-12-17), on a scratch Host: `session` names what showed it. */
const copilotRun = (session: string, note: string): Evidence => ({ kind: 'real-account', ref: `Copilot real run 2026-12-17, ${session}`, date: '2026-12-17', version: '1.0.128', platform: 'win32', note })

const RECORDS: readonly EvidenceRecord[] = [
  { agentId: 'claude', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'claude', capability: 'role:coordinator', evidence: real('coordinator.ts, astera-orchestration skill, external coordinator design 2026-10-13') },
  { agentId: 'claude', capability: 'role:worker', evidence: real('dispatchLoop.ts, workerStart.ts') },
  { agentId: 'claude', capability: 'role:reviewer', evidence: real('exec/review.ts (opposite provider)') },
  { agentId: 'codex', capability: 'role:interactive', evidence: real('existing terminal and chat sessions') },
  { agentId: 'codex', capability: 'role:coordinator', evidence: real('coordinator.ts') },
  { agentId: 'codex', capability: 'role:worker', evidence: real('dispatchLoop.ts') },
  { agentId: 'codex', capability: 'role:reviewer', evidence: real('exec/review.ts') },
  ...NATIVE.flatMap(agentId => NATIVE_FEATURES.map(([capability, ref, note]) => ({ agentId, capability, evidence: real(ref, note) }))),
  { agentId: 'claude', capability: 'usage', evidence: real('src/core/usage (usage meter, shipped)') },
  ...ACP_IDS.flatMap(agentId => ACP_CONTRACT.map(r => ({ agentId, ...r }))),
  // A real OpenCode cancelled mid turn (2026-12-07). Its worker, reviewer, coordinator and interactive records come later, from release step 3's runs with a local model (below).
  { agentId: 'opencode', capability: 'cancel', evidence: { kind: 'real-account', ref: 'OpenCode 1.19.6 real cancel mid turn', date: '2026-12-07', version: '1.19.6', platform: 'win32' } },
  // Antigravity worked two delegated attempts with its own sign-in (PoC-A). It was not run as a reviewer, and its cancel was not exercised.
  // The S5 real run (2026-12-10) held a conversation with it in an Astera agent session: edit and execute turns, a permission
  // request answered from the app's card in manual mode, config options, and a resume after its process was killed. Its cancel,
  // reviewer role and fork were not exercised by it.
  { agentId: 'google-antigravity', capability: 'role:worker', evidence: { kind: 'real-account', ref: 'PoC-A 2026-12-10, dsp_43156e482407d995, dsp_4323c04284700ee0', date: '2026-12-10', version: '1.5.27', platform: 'win32', note: 'permissions were answered in yolo mode' } },
  // A terminal agent session's own CLI starts a Run and keeps it with check --run, which makes it the Run's external coordinator.
  // Contract records for both agents (below); release step 3 (2026-12-11) added real ones: Antigravity coordinated from its own session (run B), OpenCode when Astera started it (run C) and from its own session (run F').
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
  // Release step 3 real role runs (2026-12-11, scratch Host, permission mode yolo, no hand nudges).
  // Antigravity's per-agent role:coordinator record waited for the app-started path (spec 4.3): run B passed from agy's own session on
  // 2026-12-11 (run_b1bad5c82ad2c7ef, agt_ec4c19469cdc), and run E, started by Astera, stopped on agy's weekly quota. It was run again on
  // 2027-01-02, from a terminal and from a chat. In both, OpenCode's own program did the work on a stand-in model: every edit, test run and
  // commit was real, its judgement was not. So they are records of Antigravity as coordinator and reviewer, with no collaboration record below
  // and nothing for OpenCode. (T13's chat coordinator run was not one: its worker was a fake account, and nothing was reviewed.)
  ...([
    ['role:coordinator', 'run_d5b1084634c290d3, agt_c1b4d96c2ef2', 'started by Astera as the Run\'s coordinator in a terminal session; it delegated tsk_eb49f6d2407b16aa to OpenCode (dsp_a571b5ec031371dd), read the result, sent tasks revise (dsp_c54a3fd997a4a545), read revision 2, asked for the review and read the verdict, editing no file itself; no hand nudges; the worker answered from a stand-in model'],
    ['chatCoordinator', 'run_b38d4158c06528d6, acp_cc3b46a18b32', 'started by Astera as the Run\'s coordinator in a chat; with the Astera tools it was handed it delegated tsk_15c9de6de7654a58 to OpenCode (dsp_f5b69b8ec63d8be9), read the result, asked for a revision (dsp_ea62c397e3d5f77a) and a review, each time woken by the Run\'s news; no hand nudges; the worker answered from a stand-in model'],
    ['role:reviewer', 'dsp_cebb5a8463c57fc8, dsp_d546cee1334de310', 'reviewed revision 2 of both Runs over ACP, cross-agent; it read the changed files, approved with notes that no check had run, and both Tasks settled'],
    ['mcp', 'acp_cc3b46a18b32', 'the chat called list_tasks, list_questions, list_eligible_agents, list_run_configs, delegate_task, get_task_result, request_revision, request_review and get_task of the Astera tools; none of the person\'s own MCP servers'],
    ['attachments', 'acp_40672d320247, acp_fea2eaeaaf09', 'a picture and a text file dropped on the chat went as links: in manual mode it asked before reading each, and answered with what both held; a picture pasted went as an image and was answered from with no tool call'],
    ['cancel', 'acp_fea2eaeaaf09', 'sessions cancel during a 90 second command: confirmed within a second, and the chat was ready for the next message'],
    ['modelSelection', 'acp_fea2eaeaaf09', 'gemini-4-hydrogen picked with sessions option and gemini-helium put back; the agent confirmed each and the chat\'s model button followed; no message was sent on the second model'],
  ] as const).map(([capability, session, note]): EvidenceRecord => ({ agentId: 'google-antigravity', capability, evidence: agyRun(session, note) })),
  { agentId: 'opencode', capability: 'role:reviewer', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, run_b1bad5c82ad2c7ef, agt_ec4c19469cdc', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'reviewed Codex\'s revision 2 over ACP (dsp_32ca0ea560ee2ab1), asked by an Antigravity coordinator, and approved; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'role:worker', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, run_68b23904bcbbad88, 01ffb339-0b84-496a-b6f9-087e4009fd23', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'worked two revisions over ACP for a Claude coordinator (dsp_31ca6034c00821d1, dsp_2c64f473fc5ffa6e); Codex reviewed revision 2 and approved; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'role:coordinator', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, run_c7709459e8372639, agt_078037eaa1c0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'started by Astera as the Run\'s coordinator (run-create --coordinator-agent, run-start); the brief path was typed by the app and the app nudged it once after the verdict; it made the Task, started the Claude worker account, sent tasks revise; the review path was asked for from outside the Run (task-create gave no default review), Codex reviewed and approved; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'terminalSession', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, run_c7709459e8372639, agt_078037eaa1c0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'the coordinator terminal Astera started, OpenCode TUI; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'role:coordinator', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, run_b9fb6de1fd7dbcac, agt_eb30d3192db6', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'coordinated from its own terminal session (sessions create --agent, prompt typed): run-create, tasks delegate to Codex, tasks revise, asked Claude for the review, approved; yolo; the model edited files itself twice despite delegating (committed the fix before delegating, wrote the test file after revision 1); model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'role:interactive', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, acp_92d9897af8f0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'a conversation in an Astera agent session, three turns (read a file; change sum.js and sum.test.js; run node --test, 2 pass), seen in sessions read; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'structuredChat', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, acp_92d9897af8f0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'turns, messages and tool cards showed in sessions read; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'streaming', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, acp_92d9897af8f0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'message.delta events (100) were in the journal; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  { agentId: 'opencode', capability: 'toolCalls', evidence: { kind: 'real-account', ref: 'R3 real run 2026-12-11, acp_92d9897af8f0', date: '2026-12-11', version: '2.5.1', platform: 'win32', note: 'tool.requested and tool.result (9 each) for read, edit and execute; yolo; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21' } },
  // Release step 8 real check (2026-12-12, scratch Host): the chat's pickers, each landing on the agent while ready. No prompt was sent, so attachments have no real record.
  { agentId: 'google-antigravity', capability: 'reasoningSelection', evidence: r8Run('acp_35ff47e1e032', '1.5.29', 'thought level Medium picked in the chat\'s model control while ready; the agent confirmed (journal thought_level high, medium, high)') },
  { agentId: 'google-antigravity', capability: 'configOptions', evidence: r8Run('acp_35ff47e1e032', '1.5.29', 'mode Plan, then Default, picked from the chat\'s mode button while ready; the agent confirmed') },
  { agentId: 'opencode', capability: 'modelSelection', evidence: r8Run('acp_6680e2f9733f', '2.5.1', 'gpt-oss:20b picked in the chat\'s model control and back; the agent confirmed; local Ollama models; no prompt sent') },
  { agentId: 'opencode', capability: 'configOptions', evidence: r8Run('acp_6680e2f9733f', '2.5.1', 'mode Build, Plan, Build picked from the chat\'s mode button; the agent confirmed') },
  // Model profiles (Ollama) for OpenCode: the Model Profile Gate passed in the 2026-12-13 real Runs 1-4 (task 12, scratch Host, OpenCode 2.5.1, and 1.19.6 in Run 1; Ollama 0.40.21 with local models), one record per run below: a terminal and a chat on a profile answering from Ollama with the observed model matching, the start-time Ollama check refusing a model without tools, Settings refusing it and a missing one, a Job attempt with its usage by model (Run 1); two profiles at once and `sessions read` usage by model (Run 2); a chat reopened after its profile's model changed answering on the new model (Run 4, after Ruling 29). The contract rows (fakes only) stay beside them.
  { agentId: 'opencode', capability: 'modelProfiles', evidence: mpRun('Run 1, agt_9f2cabbe87d1, acp_8ee132c54c08, job_4b0f14bf8dc506ff', '2.5.1', 'a terminal and a chat on profile MP-A answered from Ollama (timHan/llama3.2korean3B4QKM:latest), the observed model matching the profile; the start-time Ollama check refused a profile on a model without tools (MODEL_PROFILE_CHECK_FAILED, nothing started); Settings › 모델 프로필 refused a model without tools and a missing one; after the profile\'s model changed, a reopen asked first (MODEL_PROFILE_CHANGED) and the terminal went on as its dialog said; a Job Task on the profile ran on it') },
  { agentId: 'opencode', capability: 'modelProfiles', evidence: mpRun('Run 1, agt_1cd7dde839aa, acp_39f16b13712a', '1.19.6', 'a terminal and a chat on profile MP-A answered from Ollama, OpenCode\'s store naming the profile\'s model; after the profile\'s model changed, both reopens were refused MODEL_PROFILE_CHANGED and, accepted, answered on the new model') },
  { agentId: 'opencode', capability: 'modelProfiles', evidence: mpRun('Run 2, acp_1e59235aa853, acp_e9dbdd21813e, agt_563e21688614', '2.5.1', 'two chats on two profiles at once (timHan/llama3.2korean3B4QKM:latest and llama3.2:1b), both models loaded and each answer recorded under its own model; a terminal on profile MP-C; the status bar named Ollama and the model, with no token count for local billing') },
  { agentId: 'opencode', capability: 'modelProfiles', evidence: mpRun('Run 4, acp_7655940addbb', '2.5.1', 'a chat on profile MP-C reopened after the profile\'s model changed (llama3.2:1b to timHan/llama3.2korean3B4QKM:latest), the change accepted: the next answer came from the new model (OpenCode\'s store and ollama ps), as Ruling 29 sets it') },
  { agentId: 'opencode', capability: 'usage', evidence: mpRun('Run 1, job_4b0f14bf8dc506ff, run_79e8e53c16efa709, agt_9f2cabbe87d1, acp_8ee132c54c08', '2.5.1', 'runs get gave the attempt\'s usage by model under its profile, billing local (input 2046, output 25); the status bar counted the terminal\'s and the chat\'s tokens from OpenCode\'s own reports') },
  { agentId: 'opencode', capability: 'usage', evidence: mpRun('Run 2, acp_1e59235aa853, acp_e9dbdd21813e, agt_563e21688614', '2.5.1', 'sessions read carried modelUsage for two chats and a terminal, one row each under its own model and profile, billing local (the terminal: total 2052 = input 2046 + output 2 + cache read 4)') },
  { agentId: 'opencode', capability: 'usage', evidence: mpRun('Run 4, acp_7655940addbb', '2.5.1', 'modelUsage held the first answer under llama3.2:1b and the answer after the reopen under timHan/llama3.2korean3B4QKM:latest, both under profile MP-C, as OpenCode\'s store recorded them') },
  ...([
    'src/core/modelProfiles/store.test.ts', 'src/core/modelProfiles/endpoint.test.ts', 'src/core/modelProfiles/ollama.test.ts', 'src/core/modelProfiles/opencodeConfig.test.ts',
    'src/core/modelProfiles/start.test.ts', 'src/host/agentTerminals.test.ts', 'src/host/acpSessions.test.ts', 'src/core/orchestration/command.modelProfileTasks.test.ts',
    'src/core/orchestration/exec/externalWork.test.ts', 'src/core/orchestration/exec/externalReview.test.ts',
  ] as const).map((ref): EvidenceRecord => ({
    agentId: 'opencode', capability: 'modelProfiles', evidence: { kind: 'contract', ref, date: '2026-12-13', note: 'fake Ollama and fake OpenCode; no real model run' }
  })),
  // OpenCode's usage comes from its own reports (ACP prompt results) and its store (terminals), read from fixtures.
  ...(['src/core/modelProfiles/usage.test.ts', 'src/core/agentHistory/opencodeUsage.test.ts'] as const).map((ref): EvidenceRecord => ({
    agentId: 'opencode', capability: 'usage', evidence: { kind: 'contract', ref, date: '2026-12-13', note: 'fixture reports and a fixture store; no real OpenCode run' }
  })),
  // The chat coordinator real run (T13, 2026-12-15, scratch Host): a chat agent's MCP cell covers the Astera tools it is handed, and a real
  // OpenCode chat got them and called them. Not a resume record: the reopened conversation was not asked to recall an earlier turn.
  { agentId: 'opencode', capability: 'mcp', evidence: { kind: 'real-account', ref: 'Chat coordinator real run (T13) 2026-12-15, acp_2ffbb78430eb, acp_e1a4def85541', date: '2026-12-15', version: '2.5.1', platform: 'win32', note: "a chat from New Session › Chat got the Astera stdio server at session/new (OpenCode log: mcp connected server=astera tools=56) and called list_tasks with the scratch Run's id, which completed with the right answer; a Run's chat coordinator called start_worker, and after a Host crash and Resume its tools connected again; only the Astera tools were handed, none of the person's MCP servers; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21" } },
  // Release step 9: the limit wait's pure logic and the Host's timers and sends, driven with fakes; no real agent, account or reset.
  ...(['src/core/agentTerminals/limitResume.test.ts', 'src/host/agentLimitResume.test.ts'] as const).map((ref): EvidenceRecord => ({
    agentId: 'google-antigravity', capability: 'limitResume', evidence: { kind: 'contract', ref, date: '2026-12-12', note: 'fake terminal and fake clock; no real agent or account, and no real limit reset' }
  })),
  // Copilot (2026-12-16): its terminal session, and a Run coordinated from one. Both were measured by hand too, with a local Ollama model and no GitHub account, which is no real-account record.
  ...([
    ['role:coordinator', 'src/host/agentTerminals.commands.test.ts'],
    ['terminalSession', 'src/core/agentTerminals/launch.test.ts'],
    ['terminalSession', 'src/host/agentTerminals.test.ts'],
    ['terminalSession', 'src/renderer/src/lib/agentTerminals.test.ts'],
  ] as const).map(([capability, ref]): EvidenceRecord => ({
    agentId: 'github-copilot-cli', capability, evidence: { kind: 'contract', ref, date: '2026-12-16', note: 'fake pty and fake status channel; no real agent or account' }
  })),
  ...([
    ['role:interactive', 'acp_9dc2b18fa1c9, acp_94d1720938c8', 'conversations from New Session › Chat; each answered, with the model left on Auto'],
    ['structuredChat', 'acp_9dc2b18fa1c9, acp_94d1720938c8', 'turns, messages and tool rows showed in the chat'],
    ['toolCalls', 'acp_9dc2b18fa1c9, acp_94d1720938c8', 'a shell command and an Astera tool call showed as rows, with their outcome'],
    ['permission', 'acp_9dc2b18fa1c9, acp_94d1720938c8', 'asked before a command that writes a file and before each Astera tool; nothing was written until it was allowed; two asks in one turn were answered one after the other. A refusal was not tried'],
    ['mcp', 'acp_9dc2b18fa1c9, acp_94d1720938c8', 'list_accounts answered with the accounts of the scratch profile; list_sessions was refused, as the setting for it was off'],
    ['terminalSession', 'agt_0576f91ea5af', 'session tab from New Session › Terminal; it asked before a command that writes a file, with the needs-you mark on the tab, and ran it once allowed; stop and resume were not tried with this account'],
    ['accountSelection', 'agt_66b654788337, acp_9dc2b18fa1c9', 'two accounts added; signed in to one from its terminal with a device code, the other stayed signed out; /logout left no sign-in behind and the account list said so'],
  ] as const).map(([capability, session, note]): EvidenceRecord => ({ agentId: 'github-copilot-cli', capability, evidence: copilotRun(session, note) })),
  // Grok Build, Kimi Code, Qwen Code and Pi (2026-12-17), as Copilot's above: their own programs were run by hand on a local model, with no vendor account. On 2026-12-18 these four and Copilot each did a Task, reviewed one, coordinated a Run, were handed files and a picture, and resumed a lost conversation that way.
  ...(['grok-build', 'kimi-code', 'qwen-code', 'pi'] as const).flatMap((agentId) => [
    ...([
      ['role:coordinator', 'src/host/agentTerminals.commands.test.ts'],
      ['terminalSession', 'src/core/agentTerminals/launch.test.ts'],
      ['terminalSession', 'src/host/agentTerminals.test.ts'],
      ['terminalSession', 'src/renderer/src/lib/agentTerminals.test.ts'],
    ] as const).map(([capability, ref]): EvidenceRecord => ({ agentId, capability, evidence: { kind: 'contract', ref, date: '2026-12-17', note: 'fake pty and fake status channel; no real agent or account' } })),
    ...(['src/main/agentAccounts.test.ts', 'src/core/agents/homeSignIn.test.ts'] as const).map((ref): EvidenceRecord => ({ agentId, capability: 'accountSelection', evidence: { kind: 'contract', ref, date: '2026-12-17', note: 'sign-in files written by the test; no real sign-in in an account folder' } })),
  ]),
  // DeepSeek Harness accounts (2026-12-18), as the four's above: its own program run in a scratch folder on a stand-in model, with no DeepSeek account.
  // Its terminal is the community dsh-tui, where the person installed it beside dsh (0.21.3 measured the same way).
  ...([
    ['role:coordinator', 'src/host/agentTerminals.commands.test.ts'],
    ['terminalSession', 'src/core/agentTerminals/launch.test.ts'],
    ['terminalSession', 'src/host/agentTerminals.test.ts'],
  ] as const).map(([capability, ref]): EvidenceRecord => ({ agentId: 'deepseek-harness', capability, evidence: { kind: 'contract', ref, date: '2026-12-18', note: 'fake pty and fake status channel; no real agent or account' } })),
  ...(['src/main/agentAccounts.test.ts', 'src/core/agents/homeSignIn.test.ts'] as const).map((ref): EvidenceRecord => ({ agentId: 'deepseek-harness', capability: 'accountSelection', evidence: { kind: 'contract', ref, date: '2026-12-18', note: 'sign-in files written by the test; no real sign-in in an account folder' } })),
  // Hermes Agent accounts (2026-12-19): profiles of a Hermes root and their config.yaml written by the test, as Hermes 1.0.7
  // run in a scratch folder on a stand-in model lays them out; no provider account
  ...(['src/main/agentAccounts.test.ts', 'src/core/agents/homeSignIn.test.ts'] as const).map((ref): EvidenceRecord => ({ agentId: 'hermes-agent', capability: 'accountSelection', evidence: { kind: 'contract', ref, date: '2026-12-19', note: 'profiles and config.yaml written by the test; no real sign-in in an account folder' } })),
  // What an agent says it used in a turn: Copilot and Grok Build tokens, Qwen Code and Pi how much of the context is full. Kimi Code says nothing (measured 2026-12-18 on a local model, with no vendor account).
  ...(['github-copilot-cli', 'grok-build', 'qwen-code', 'pi'] as const).map((agentId): EvidenceRecord => ({ agentId, capability: 'usage', evidence: { kind: 'contract', ref: 'src/core/acp/client.test.ts', date: '2026-12-18', note: 'the reports as the agents sent them, replayed; no vendor account' } })),
  // Antigravity and Copilot accounts (2026-12-16): added, asked who is signed in, picked and removed with a stand-in program or folder; no Google or GitHub account signed in.
  ...([['google-antigravity', 'fake agy; no real Google sign-in in an account folder'], ['github-copilot-cli', 'a config.json written by the test; no real GitHub sign-in in an account folder']] as const).flatMap(([agentId, note]) =>
    ['src/main/agentAccounts.test.ts', 'src/core/agentTerminals/launch.test.ts'].map((ref): EvidenceRecord => ({ agentId, capability: 'accountSelection', evidence: { kind: 'contract', ref, date: '2026-12-16', note } }))),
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
 *  its registry, reviewed by its first independent reviewer, and the core triples, each a contract record, then the records of runs with real accounts (PoC-A: Claude, Antigravity, Codex; release step 3: four triples). Every other pair or triple has a contract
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
  },
  {
    kind: 'real-account',
    coordinator: 'google-antigravity',
    worker: 'codex',
    reviewer: 'opencode',
    ref: 'R3 real run 2026-12-11, run_b1bad5c82ad2c7ef, agt_ec4c19469cdc',
    date: '2026-12-11',
    platform: 'win32',
    version: { 'google-antigravity': '1.5.29', codex: '0.172.0', opencode: '2.5.1' },
    note: 'scratch Host, yolo, no hand nudges (agy\'s terminal stays in its own auto mode and asked before astera commands; the harness answered run once, which is not a nudge); Antigravity coordinated from its own terminal session, delegated to Codex, which worked revisions 1 (67d08c5) and 2 (3cfda2a) after tasks revise; OpenCode reviewed revision 2 over ACP (dsp_32ca0ea560ee2ab1), cross-agent, approved; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21'
  },
  {
    kind: 'real-account',
    coordinator: 'claude',
    worker: 'opencode',
    reviewer: 'codex',
    ref: 'R3 real run 2026-12-11, run_68b23904bcbbad88, 01ffb339-0b84-496a-b6f9-087e4009fd23',
    date: '2026-12-11',
    platform: 'win32',
    version: { claude: '2.1.345', opencode: '2.5.1', codex: '0.172.0' },
    note: 'scratch Host, yolo, no hand nudges; a Claude terminal session coordinated (bypass permissions), delegated to OpenCode, which worked revision 1 (dsp_31ca6034c00821d1, 86581e7) and revision 2 (dsp_2c64f473fc5ffa6e, 9ec6b0c) after tasks revise; Codex reviewed revision 2 (dsp_d0c53a80404579b8), cross-agent, approved; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21'
  },
  {
    kind: 'real-account',
    coordinator: 'opencode',
    worker: 'claude',
    reviewer: 'codex',
    ref: 'R3 real run 2026-12-11, run_c7709459e8372639, agt_078037eaa1c0',
    date: '2026-12-11',
    platform: 'win32',
    version: { opencode: '2.5.1', claude: '2.1.345', codex: '0.172.0' },
    note: 'scratch Host, yolo, no hand nudges by the person; Astera started OpenCode as coordinator (the app typed the brief path and nudged it once after the verdict); Claude worker account worked revision 1 (dsp_faf065d193599377, 8cb6696) and revision 2 (dsp_e205799851cbe6da, 483bd25 + 58f6e12, from a new worktree); review path: task-create gave no default review, so tasks review --reviewer Codex was asked from outside the Run; Codex reviewed (dsp_97e6fcafc2e28e9d), cross-agent, approved; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21'
  },
  {
    kind: 'real-account',
    coordinator: 'opencode',
    worker: 'codex',
    reviewer: 'claude',
    ref: 'R3 real run 2026-12-11, run_b9fb6de1fd7dbcac, agt_eb30d3192db6',
    date: '2026-12-11',
    platform: 'win32',
    version: { opencode: '2.5.1', codex: '0.172.0', claude: '2.1.345' },
    note: 'scratch Host at 5f286f182, yolo, no hand nudges; OpenCode coordinated from its own terminal session, delegated to Codex, which worked revision 1 (dsp_3ff80b4ab9fca9a6, 12fd306) and revision 2 (dsp_680a80198d7f45bd, b5f9519) after tasks revise; Claude reviewed revision 2 (dsp_f85a33d50ce5859a), cross-agent, approved; the model edited files itself twice despite delegating; model: ollama gpt-oss-20b-32k (gpt-oss:20b, num_ctx 32768), Ollama 0.40.21'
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

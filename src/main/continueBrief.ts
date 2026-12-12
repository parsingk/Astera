// The continue memo (release step 7, Task 5; rulings 7 and 8): a conversation of any agent, Claude, Codex, Antigravity
// or OpenCode, briefs a new session of another agent. The memo is the tab-resume handover memo (buildTabResumeText's,
// core/orchestration/exec/resumePacket.ts) plus a SOURCE CONVERSATION line, the reference spec §10.2 asks for; written
// to the tab-resume folder under a fresh name, and handed on as the one-line pointer (tabResumeLine) or, to a chat, as
// its text.
//
// Spec §10.2: the memo carries the task, the changed files, the unfinished work and the recent conversation, and never
// the whole conversation or a credential. So an agent's conversation gives what a transcript gives, cut by the same
// formatter (the last 5 requests and 6 messages, each at most 500 characters, credentials redacted), and nothing of an
// account is read: no label, no e-mail. Acceptance criteria and test results are in no source, so none are written.
import { randomUUID } from 'node:crypto'
import { buildTabResumeBriefing, tabResumeLine, type TabResumeDeps } from '../core/orchestration/exec/resumePacket'
import { sanitize } from '../core/orchestration/checkpoint'
import { sanitizeResumePrompt } from '../core/sessions/commands'
import type { HistoryEntry, Provider } from '../core/types'
import type { AgentTranscript } from '../core/agentHistory/types'
import type { HandoffLookup } from '../core/handoff/types'

/** What a continue memo is: the file it was written to, the one line that points at it, and its text. */
export interface ContinueBrief {
  path: string
  /** tabResumeLine(path): one line, for a terminal's first prompt. */
  pointer: string
  text: string
}

/** Why there is no memo: the entry is not known (or its account is gone), or nothing of its conversation was read. */
export type ContinueBriefError = 'NO_CONVERSATION' | 'NOT_FOUND'

export interface ContinueBriefDeps {
  /** The tab-resume folder (main/ipc.ts's tabResumeDir): wiped at the app's start, as the tab-resume memos are. */
  dir: string
  /** The folder the new session starts in: its git state is the memo's CURRENT STATE and its changed files. */
  cwd: string
  /** The history index's preview of an agent entry (a copy of the agent's store, read by step 6's readers); null when
   *  there is none. Not read for a Claude or Codex entry. */
  preview(entryId: string): Promise<AgentTranscript | null>
  /** The provider of a Claude or Codex entry's account: which parser reads its transcript. Not read for an agent entry. */
  provider?: Provider
  git?: TabResumeDeps['git']
  log?(message: string): void
  /** The handoff memo a Claude or Codex conversation's session left, by its id (main's HandoffStore), as a history
   *  resume reads it. Never asked for an agent's conversation, whose id the store is not keyed by. */
  readHandoff?(sessionId: string): HandoffLookup
  /** Test seams, as TabResumeDeps's. */
  readTranscript?: TabResumeDeps['readTranscript']
  writeFile?: TabResumeDeps['writeFile']
}

/** The most an agent conversation's title carries: one message's length (tabResume.ts's MESSAGE_CHARS_MAX). agy's title
 *  falls back to the conversation's preview text, which can be a whole first prompt. */
const TITLE_CHARS_MAX = 500
/** The tail an agent conversation gives: the formatter keeps no more (tabResume.ts's TAIL_MESSAGES_MAX). */
const TAIL_MESSAGES = 6

const AGENT_NAMES = { antigravity: 'Antigravity', opencode: 'OpenCode' } as const
const PROVIDER_NAMES = { claude: 'Claude', codex: 'Codex' } as const

function titleOf(title: string): string {
  const t = sanitize(title).trim()
  return t.length > TITLE_CHARS_MAX ? t.slice(0, TITLE_CHARS_MAX) + '…' : t
}

/**
 * The continue memo of a history entry, written to `d.dir` under a fresh name (`continue-<uuid>.md`): a second brief of
 * the same conversation is a second file, and never the tab-resume memo of a session (`<sessionId>.md`).
 *
 * - An Antigravity or OpenCode entry: its preview's messages are the material, `{title, requests: its user texts, tail:
 *   its last 6 messages, editedFiles: [], lastCommand: null}`, so the files come from git as for a transcript without
 *   file records. Source `"<Antigravity|OpenCode> conversation <id> (<store>)"`.
 * - A Claude or Codex entry: its transcript, read as buildTabResumeText reads it, with the handoff memo its session
 *   left; the memo is the one a history resume writes today plus the source line. Source
 *   `"<Claude|Codex> transcript <filePath>"`.
 *
 * Null, logged, when there is no conversation evidence (an empty or missing preview, a transcript with no request,
 * message or command in it), when the preview cannot be read, and when the memo cannot be written. Never rejects.
 */
export async function buildContinueBrief(entry: HistoryEntry, d: ContinueBriefDeps): Promise<ContinueBrief | null> {
  const name = `continue-${randomUUID()}`
  const common = { cwd: d.cwd, dir: d.dir, ...(d.git ? { git: d.git } : {}), ...(d.log ? { log: d.log } : {}), ...(d.writeFile ? { writeFile: d.writeFile } : {}) }
  let r: { path: string; text: string } | null
  if (entry.agent) {
    let read: AgentTranscript | null
    try {
      read = await d.preview(entry.id)
    } catch (err) {
      d.log?.(`continue brief: ${entry.id} could not be read: ${String(err)}`)
      return null
    }
    if (read === null || read.messages.length === 0) {
      d.log?.(`continue brief: ${entry.id} has no messages to brief from`)
      return null
    }
    r = await buildTabResumeBriefing(name, {
      ...common,
      // Not read: the material is given, so no transcript is parsed
      provider: 'claude',
      transcriptPath: null,
      material: {
        title: titleOf(entry.title),
        requests: read.messages.filter((m) => m.role === 'user').map((m) => m.text),
        tail: read.messages.slice(-TAIL_MESSAGES),
        editedFiles: [],
        lastCommand: null
      },
      source: `${AGENT_NAMES[entry.agent.kind]} conversation ${entry.sessionId} (${entry.agent.store})`
    })
  } else {
    if (d.provider === undefined) {
      d.log?.(`continue brief: ${entry.id} has no provider to read its transcript with`)
      return null
    }
    const readHandoff = d.readHandoff
    r = await buildTabResumeBriefing(name, {
      ...common,
      provider: d.provider,
      transcriptPath: entry.filePath || null,
      ...(d.readTranscript ? { readTranscript: d.readTranscript } : {}),
      ...(readHandoff ? { readHandoff: () => readHandoff(entry.sessionId) } : {}),
      source: `${PROVIDER_NAMES[d.provider]} transcript ${entry.filePath}`
    })
  }
  if (r === null) return null
  return { path: r.path, pointer: tabResumeLine(r.path), text: r.text }
}

/**
 * What `history.continueBrief(entryId, cwd)` answers, and what a spawn's `continueFrom` is built from: the entry looked
 * up in the history index, a Claude or Codex one's provider read from its account, then buildContinueBrief.
 * `NOT_FOUND`: the index does not know the entry (or could not look it up), or its account is gone. `NO_CONVERSATION`:
 * nothing of the conversation could be read, so there is no memo, and nothing is to be started (ruling 7).
 */
export async function continueBriefOf(
  entryId: string,
  cwd: string,
  d: Omit<ContinueBriefDeps, 'cwd' | 'provider'> & {
    entry(entryId: string): Promise<HistoryEntry | null>
    /** The provider of an account; null when there is no such account. */
    providerOf(accountId: string): Provider | null
  }
): Promise<ContinueBrief | { error: ContinueBriefError }> {
  let entry: HistoryEntry | null
  try {
    entry = await d.entry(entryId)
  } catch (err) {
    d.log?.(`continue brief: ${entryId} could not be looked up: ${String(err)}`)
    entry = null
  }
  if (entry === null) return { error: 'NOT_FOUND' }
  let provider: Provider | undefined
  if (!entry.agent) {
    const p = d.providerOf(entry.accountId)
    if (p === null) return { error: 'NOT_FOUND' }
    provider = p
  }
  const { entry: _entry, providerOf: _providerOf, ...deps } = d
  const brief = await buildContinueBrief(entry, { ...deps, cwd, ...(provider !== undefined ? { provider } : {}) })
  return brief ?? { error: 'NO_CONVERSATION' }
}

/**
 * The first prompt a spawn with `continueFrom` gives its new Claude or Codex session (ruling 8): a terminal the pointer,
 * as a history resume's blank start gives it (Codex's through sanitizeResumePrompt, since it goes on Codex's command
 * line); a chat the memo's text, which it is sent as its first message. No memo throws `<code>: …`, the spawn's refusal:
 * nothing is started.
 */
export function continuePromptOf(
  brief: ContinueBrief | { error: ContinueBriefError },
  target: { provider: Provider; kind: 'terminal' | 'chat' }
): string {
  if ('error' in brief) {
    throw new Error(
      brief.error === 'NOT_FOUND'
        ? 'NOT_FOUND: that conversation is no longer in the history, so nothing was started'
        : 'NO_CONVERSATION: nothing of that conversation could be read, so nothing was started'
    )
  }
  if (target.kind === 'chat') return brief.text
  return target.provider === 'codex' ? sanitizeResumePrompt(brief.pointer) : brief.pointer
}

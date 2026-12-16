// The continue memo (release step 7, Task 5; rulings 7 and 8): a conversation of any agent, Claude, Codex, Antigravity
// or OpenCode, briefs a new session of another agent. The memo is the tab-resume handover memo (buildTabResumeText's,
// core/orchestration/exec/resumePacket.ts) plus a SOURCE CONVERSATION line, the reference spec §10.2 asks for; written
// to the tab-resume folder under a fresh name, and handed on as the one-line pointer (tabResumeLine) or, to a chat, as
// its text.
//
// Spec §10.2: the memo carries the task, the changed files, the unfinished work and the recent conversation, and never
// "provider 대화 전체나 credentials". So an agent's conversation gives what a transcript gives, cut by the same formatter
// (the last 5 requests and 6 messages, each at most 500 characters, credentials redacted), and no part of the memo names
// a path into an account's folder (fix round 1, controller ruling): such a path is one file read away from the whole
// unredacted conversation, and the folder's name is made from the account's label. The source line names a Claude or
// Codex conversation by its session id, and a path into an account folder written anywhere in the material is replaced
// (accountFolderScrub). Acceptance criteria and test results are in no source, so none are written.
import { randomUUID } from 'node:crypto'
import { buildTabResumeBriefing, tabResumeLine, type TabResumeDeps } from '../core/orchestration/exec/resumePacket'
import { sanitize } from '../core/orchestration/checkpoint'
import { argvSafePointer } from '../core/sessions/commands'
import { parseTranscriptForResume, type TranscriptResumeMaterial } from '../core/history/parser'
import { parseCodexForResume } from '../core/history/codexParser'
import { providerOf } from '../core/providers/meta'
import type { Account, HistoryEntry, Provider } from '../core/types'
import type { AgentTranscript } from '../core/agentHistory/types'
import type { HandoffLookup } from '../core/handoff/types'

/** What a continue memo is: the file it was written to, the one line that points at it, and its text. */
export interface ContinueBrief {
  path: string
  /** tabResumeLine(path): one line, for a terminal's first prompt. */
  pointer: string
  text: string
}

/** Why there is no memo: the entry is not known, nothing of its conversation was read, or (a Claude or Codex entry) its
 *  account is neither registered nor left on disk, so whether it is Claude's or Codex's is not known (fix round 2). */
export type ContinueBriefError = 'NO_CONVERSATION' | 'NOT_FOUND' | 'PROVIDER_UNKNOWN'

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
  /** Every account's folder (Account.configDir: Claude's config folders, Codex's homes). A path into one, in either slash
   *  style or from the home folder, is replaced wherever the material carries it. Absent, nothing is replaced. */
  accountDirs?: readonly string[]
  /** The person's home folder, for the `~`, `$HOME` and `%USERPROFILE%` spellings of an account folder under it. */
  homedir?: string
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

/** What a path into an account folder is replaced with. */
export const ACCOUNT_FOLDER = '[account folder]'
/** One or more separators, either slash: a path written by Windows, by POSIX, or escaped in JSON (`\\`). */
const SEP = '[\\\\/]+'
/** The home folder as a shell or a person writes it. */
const HOME_SPELLINGS = '(?:~|\\$HOME|\\$\\{HOME\\}|%USERPROFILE%)'
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const segmentsOf = (p: string): string[] => p.split(/[\\/]+/).filter((x) => x !== '')

/**
 * Replaces each path into one of `dirs` with ACCOUNT_FOLDER: the folder itself and the rest of the path after it, up to a
 * space or a quote, in either slash style and any case, and, for a folder under `homedir`, from `~`, `$HOME`, `${HOME}`
 * or `%USERPROFILE%`. A folder whose name only begins with one's (`.codex-old` beside `.codex`) is not one. A root, a bare
 * name and the home folder itself are never matched: they would take every path with them.
 */
export function accountFolderScrub(dirs: readonly string[], homedir?: string): (text: string) => string {
  const home = homedir ? segmentsOf(homedir).map((s) => s.toLowerCase()) : null
  const alternatives: string[] = []
  for (const dir of dirs) {
    const segs = segmentsOf(dir)
    if (segs.length < 2) continue
    const lower = segs.map((s) => s.toLowerCase())
    const underHome = home !== null && lower.length >= home.length && home.every((h, i) => lower[i] === h)
    if (underHome && lower.length === home!.length) continue
    alternatives.push((/^[\\/]/.test(dir) ? SEP : '') + segs.map(escapeRegExp).join(SEP))
    if (underHome) alternatives.push(HOME_SPELLINGS + SEP + segs.slice(home!.length).map(escapeRegExp).join(SEP))
  }
  if (alternatives.length === 0) return (text) => text
  alternatives.sort((a, b) => b.length - a.length)
  // Not a longer name (a letter, a digit, `_`, `-`, or `.` and one of them), then the rest of the path, if any
  const re = new RegExp(`(?:${alternatives.join('|')})(?![\\w-]|\\.[\\w-])(?:[\\\\/][^\\s"'\`<>|]*)?`, 'gi')
  return (text) => text.replace(re, ACCOUNT_FOLDER)
}

/** Every string in a value (a handoff memo), through `f`. */
function mapStrings<T>(v: T, f: (s: string) => string): T {
  if (typeof v === 'string') return f(v) as T
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f)) as T
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)])) as T
  return v
}

/**
 * The material with every path into an account folder replaced, and the two things the formatter leaves as written
 * redacted as well: the title and the last command. The formatter redacts the requests, the tail and the command's
 * output, and keeps the command and the title for a tab resume, whose memo goes back to the same vendor; a continue memo
 * can go to another vendor, which gets no credential (spec §10.2). Redacted before the formatter cuts the command, so a
 * cut never leaves half of a credential. Only this memo passes here: the tab-resume memo stays as it was.
 */
function scrubMaterial(m: TranscriptResumeMaterial, scrub: (s: string) => string): TranscriptResumeMaterial {
  return {
    title: m.title === null ? null : sanitize(scrub(m.title)),
    requests: m.requests.map(scrub),
    editedFiles: m.editedFiles.map(scrub),
    tail: m.tail.map((t) => ({ ...t, text: scrub(t.text) })),
    lastCommand: m.lastCommand === null ? null : { ...m.lastCommand, command: sanitize(scrub(m.lastCommand.command)), excerpt: scrub(m.lastCommand.excerpt) }
  }
}

/** Replaced first, so a cut never leaves half of a path; then redacted and cut to one message's length. */
function titleOf(title: string, scrub: (s: string) => string): string {
  const t = sanitize(scrub(title)).trim()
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
 *   `"<Claude|Codex> transcript <sessionId>"`: never the transcript's path (fix round 1).
 *
 * The material and the handoff memo pass accountFolderScrub before the formatter cuts them. The working folder and git's
 * values are the new session's own and are left as they are.
 *
 * Null, logged, when there is no conversation evidence (an empty or missing preview, a transcript with no request,
 * message or command in it), when the preview cannot be read, and when the memo cannot be written. Never rejects.
 */
export async function buildContinueBrief(entry: HistoryEntry, d: ContinueBriefDeps): Promise<ContinueBrief | null> {
  const name = `continue-${randomUUID()}`
  const scrub = accountFolderScrub(d.accountDirs ?? [], d.homedir)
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
      material: scrubMaterial(
        {
          title: titleOf(entry.title, scrub),
          requests: read.messages.filter((m) => m.role === 'user').map((m) => m.text),
          tail: read.messages.slice(-TAIL_MESSAGES),
          editedFiles: [],
          lastCommand: null
        },
        scrub
      ),
      source: `${AGENT_NAMES[entry.agent.kind]} conversation ${entry.sessionId} (${entry.agent.store})`
    })
  } else {
    const provider = d.provider
    if (provider === undefined) {
      d.log?.(`continue brief: ${entry.id} has no provider to read its transcript with`)
      return null
    }
    const read = d.readTranscript ?? (provider === 'codex' ? parseCodexForResume : parseTranscriptForResume)
    const readHandoff = d.readHandoff
    r = await buildTabResumeBriefing(name, {
      ...common,
      provider,
      transcriptPath: entry.filePath || null,
      readTranscript: async (p) => scrubMaterial(await read(p), scrub),
      ...(readHandoff ? { readHandoff: () => mapStrings(readHandoff(entry.sessionId), scrub) } : {}),
      source: `${PROVIDER_NAMES[provider]} transcript ${entry.sessionId}`
    })
  }
  if (r === null) return null
  return { path: r.path, pointer: tabResumeLine(r.path), text: r.text }
}

/**
 * What `history.continueBrief(entryId, cwd)` answers, and what a spawn's `continueFrom` is built from: the entry looked
 * up in the history index, a Claude or Codex one's provider read from its account among `d.accounts`, then
 * buildContinueBrief, told every one of their folders (accountDirs).
 *
 * `d.accounts` are the history index's accounts (core.ts): the registered ones and the ghosts of deleted ones, whose
 * folders are left on disk and still list their conversations (fix round 2). A deleted account's row is read with its
 * ghost's provider, detection's verdict on the folder, as the index reads its preview and ResumeDialog names its owner.
 *
 * `NOT_FOUND`: the index does not know the entry (or could not look it up). `PROVIDER_UNKNOWN`: a Claude or Codex
 * entry whose account is in neither list, so which parser reads its transcript is not known; never guessed (`claude`
 * read on a Codex rollout gives nothing), and the conversation is not said to be gone. `NO_CONVERSATION`: nothing of
 * the conversation could be read. No memo in each case, and nothing is to be started (ruling 7).
 */
export async function continueBriefOf(
  entryId: string,
  cwd: string,
  d: Omit<ContinueBriefDeps, 'cwd' | 'provider' | 'accountDirs'> & {
    entry(entryId: string): Promise<HistoryEntry | null>
    /** The history index's accounts: the registered ones and the deleted ones' ghosts. */
    accounts: readonly Account[]
    /** The Antigravity accounts' folders, which are no Account's (agyAccounts.ts historyDirs), and the PC login's. */
    agentDirs?: readonly string[]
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
    const account = d.accounts.find((a) => a.id === entry.accountId)
    if (account === undefined) {
      d.log?.(`continue brief: ${entry.id} belongs to no registered account and no account folder left on disk, so its kind is not known`)
      return { error: 'PROVIDER_UNKNOWN' }
    }
    provider = providerOf(account)
  }
  const { entry: _entry, accounts, agentDirs, ...deps } = d
  const accountDirs = [...accounts.map((a) => a.configDir), ...(agentDirs ?? [])]
  const brief = await buildContinueBrief(entry, { ...deps, cwd, accountDirs, ...(provider !== undefined ? { provider } : {}) })
  return brief ?? { error: 'NO_CONVERSATION' }
}

/** A spawn's refusal for no memo: the code the renderer reads (spawnErrors.ts), then the reason in English for the log. */
const BRIEF_REFUSALS: Record<ContinueBriefError, string> = {
  NOT_FOUND: 'NOT_FOUND: that conversation is no longer in the history, so nothing was started',
  NO_CONVERSATION: 'NO_CONVERSATION: nothing of that conversation could be read, so nothing was started',
  PROVIDER_UNKNOWN:
    "PROVIDER_UNKNOWN: it is not known whether that conversation is Claude's or Codex's (its account is neither registered nor left on disk), so nothing was started"
}

/**
 * The first prompt a spawn with `continueFrom` gives its new Claude or Codex session (ruling 8): a terminal the pointer,
 * as a history resume's blank start gives it; a chat the memo's text, which it is sent as its first message.
 *
 * Throws `<code>: …`, the spawn's refusal, and nothing is started:
 * - `NO_CONVERSATION` / `NOT_FOUND` / `PROVIDER_UNKNOWN`: there is no memo (continueBriefOf's reasons).
 * - `POINTER_MANGLED` (fix round 1): a Codex terminal, whose pointer goes on its command line through the resume
 *   sanitizer, when the sanitizer would change it (the tab-resume folder's path holds `"&|<>^%` or a double space): it
 *   would name a file that is not there. The same check (argvSafePointer) and words as a history resume's refusal in that
 *   state (historyResumePlan's `mangled`, and the warning ipc.ts logs at start); a continue has no `--resume` to fall
 *   back on. A Claude terminal and a chat do not pass the sanitizer, so they go on, as a history resume's do.
 */
export function continuePromptOf(
  brief: ContinueBrief | { error: ContinueBriefError },
  target: { provider: Provider; kind: 'terminal' | 'chat' }
): string {
  if ('error' in brief) throw new Error(BRIEF_REFUSALS[brief.error])
  if (target.kind === 'chat') return brief.text
  if (target.provider !== 'codex') return brief.pointer
  const safe = argvSafePointer(brief.pointer)
  if (safe === null)
    throw new Error(
      'POINTER_MANGLED: refused, the briefing pointer would be mangled by the argv sanitizer (the tab-resume folder path contains " & | < > ^ % or a double space), so nothing was started'
    )
  return safe
}

/**
 * spawnSession's `continueFrom` step (main/ipc.ts), taken before any guard, copy, prepare or spawn: the options without
 * `continueFrom`, any resume id (`resumeSessionId`, `resumeThreadId`, `resumeTranscriptPath`, `takeOverBackground`) or
 * the caller's `initialPrompt`, so the session is a new conversation; and its first prompt, continuePromptOf's for the
 * memo `d.brief` builds in the session's folder (a chat when `kind` is 'chat', else a terminal). Rejects, logged, with
 * continuePromptOf's refusals, and for a `continueFrom` that names no entry before any memo is asked for.
 */
export async function continueSpawn(
  opts: Record<string, any>,
  d: {
    provider: Provider
    brief(entryId: string, cwd: string): Promise<ContinueBrief | { error: ContinueBriefError }>
    log?(message: string): void
  }
): Promise<{ opts: Record<string, any>; prompt: string }> {
  const from: unknown = opts.continueFrom
  const entryId = typeof from === 'object' && from !== null ? (from as { entryId?: unknown }).entryId : undefined
  if (typeof entryId !== 'string' || entryId === '') throw new Error('continueFrom needs the history entry it continues: { entryId }')
  const {
    continueFrom: _from,
    resumeSessionId: _session,
    resumeThreadId: _thread,
    resumeTranscriptPath: _transcript,
    takeOverBackground: _takeOver,
    initialPrompt: _prompt,
    ...fresh
  } = opts
  const kind = fresh.kind === 'chat' ? 'chat' : 'terminal'
  let prompt: string
  try {
    prompt = continuePromptOf(await d.brief(entryId, fresh.cwd), { provider: d.provider, kind })
  } catch (err) {
    d.log?.(`continue — nothing started from history entry ${entryId}: ${err instanceof Error ? err.message : String(err)}`)
    throw err
  }
  d.log?.(`continue — a new ${d.provider} ${kind} session briefed from history entry ${entryId}`)
  return { opts: fresh, prompt }
}

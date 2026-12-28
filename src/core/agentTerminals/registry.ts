// The agent terminal session registry (S5b): <profile>/agent-terminals/registry.json as { schemaVersion: 1, sessions: [...] }.
// Written by the Host alone, one change at a time, each through a temp file of its own and a rename. A record's unknown
// fields are carried through untouched.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { profilePaths } from '../profile/paths'
import { hasKeptCopy, keepDamaged, readStoreFile, StoreUnread } from '../storeFile'
import { oneAtATime, writeThroughTmp } from '../accounts/fileQueue'
import type { PresetKey } from '../settings/externalReviewers'
import type { TerminalLaunch } from './launch'
import type { NotedThread } from '../slack/threadNote'
import type { AgentLimitChoice, AgentLimitWait } from './limitChoice'
import type { ModelBinding } from '../modelProfiles/types'

export type { AgentLimitChoice, AgentLimitWait } from './limitChoice'

/** One agent terminal session. `agentId`, `name`, `preset` and `command` are its registration's as it was started.
 *  `ask`: it asks before acting, as it was last started (by its own choice, else Astera's permission mode). `status`:
 *  where its status comes from, as the launch found it (`none` with `statusReason` when it could not be wired).
 *  `conversationId`: the agent's own conversation, once it reports one. */
export interface AgentTerminalRecord {
  id: string
  agentId: string
  name: string
  /** `plugin` for a declared agent's (provider plugin SDK §7), whose key is `plugin`: an earlier Host reads it as a string. */
  preset: PresetKey | 'plugin'
  plugin?: string
  command: string
  cwd: string
  title: string | null
  createdAt: string
  createdBy?: string
  startedBy?: 'agent'
  conversationId?: string
  /** The name a person gave the session (release step 7, `agent-rename`), as agentSessionTitle leaves it; absent for none.
   *  `title` stays the one it was started with. */
  customTitle?: string
  /** The session posts its progress to Slack (release step 5), and the thread it owns there, once it has one. */
  slack?: boolean
  slackThread?: NotedThread | null
  /** The session's own choice of running without permission checks (release step 5, Task 7a: the start form's box),
   *  which every resume takes again. Absent for a session started without one (by the Host, the CLI, a Run): each of its
   *  starts reads Astera's permission mode. */
  bypass?: boolean
  /** The session's limit-resume choice (release step 9, Antigravity only), which every resume keeps; absent for off. */
  limitResume?: AgentLimitChoice
  /** The limit the session is waiting out, while it waits (release step 9); absent for none. */
  limitWait?: AgentLimitWait
  /** The session's last start gave the agent its skip flag (release step 11: the tab's status bar says so); absent for
   *  none. Written at the start and at each resume from what that start did, so a resume under a changed setting rewrites it. */
  skipsChecks?: true
  /** The model profile an OpenCode session was started on (model profiles design 3.10), as it was then; absent for one
   *  started on OpenCode's own settings. */
  modelBinding?: ModelBinding
  /** The earlier models its conversation may still be on (design 3.5): an OpenCode 2.x terminal goes on with the
   *  conversation's last model, so a profile change it accepted keeps the model it left, listed after the profile's at
   *  each start. Never the binding's own model; beside `modelBinding`, never in it. Absent for none. */
  modelKept?: string[]
  /** The bindings it held before `modelBinding`, oldest first (final review I1): a model change it accepted on reopen, or
   *  a profile gone and accepted, leaves the binding it was on here, so the answers its conversation gave on that model
   *  stay counted under that profile and its billing (readOpencodeUsage). Host-internal: no row or answer carries it.
   *  Absent for none, and in a record from before it, which reads as having held only `modelBinding`. */
  modelHeld?: ModelBinding[]
  /** When it was last started: its create, then each resume (design 3.5: a new session on its conversation is compared
   *  against the one started last). Absent in a record from before it; `createdAt` stands for it then. */
  startedAt?: string
  ask: boolean
  status: TerminalLaunch['status']
  statusReason?: string
}

/** The longest name a person can give an agent session, in characters. */
const AGENT_SESSION_TITLE_MAX = 100

/**
 * The name a person gives an agent session (`agt_` or `acp_`, release step 7) as its record keeps it: control characters
 * dropped (a tab or a line break is a space), every run of spaces one, no space at either end, and at most 100 characters,
 * never half of one. Null for a blank name, which clears it, and for anything that is not text.
 */
export function agentSessionTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw
    .replace(/[\t\n\v\f\r]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(text)
  const cut = chars.length > AGENT_SESSION_TITLE_MAX ? chars.slice(0, AGENT_SESSION_TITLE_MAX).join('').trimEnd() : text
  return cut === '' ? null : cut
}

const registryFile = (profileDir: string): string => path.join(profilePaths(profileDir).agentTerminals, 'registry.json')

const hasId = (s: unknown): s is AgentTerminalRecord => s !== null && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string'

/** Keeps the text as a .bak unless an identical copy is already there, so repeated reads leave one. */
async function keepOnce(file: string, text: string): Promise<void> {
  if (!(await hasKeptCopy(file, text))) await keepDamaged(file, text)
}

async function readRegistryFile(file: string): Promise<AgentTerminalRecord[]> {
  const r = await readStoreFile(file)
  if (r.kind === 'missing') return []
  if (r.kind === 'unreadable') throw new StoreUnread(file, r.error)
  try {
    const sessions = (JSON.parse(r.text) as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) throw new Error('no sessions list')
    const kept = sessions.filter(hasId)
    if (kept.length !== sessions.length) await keepOnce(file, r.text) // an entry dropped is data kept, not lost
    return kept
  } catch {
    await keepOnce(file, r.text)
    return []
  }
}

/** The records; a missing file is empty, a damaged one (or an entry without an id) is kept as .bak. A file that could not
 *  be read at all throws StoreUnread: nothing read, nothing healed. */
export async function readAgentTerminalRegistry(profileDir: string): Promise<AgentTerminalRecord[]> {
  return readRegistryFile(registryFile(profileDir))
}

/** Read, change and write inside the file's one queue, so two callers' changes both land. `fn` returns the new list. */
export async function updateAgentTerminalRegistry(
  profileDir: string,
  fn: (records: AgentTerminalRecord[]) => AgentTerminalRecord[]
): Promise<AgentTerminalRecord[]> {
  const file = registryFile(profileDir)
  let out: AgentTerminalRecord[] = []
  await oneAtATime(file, async () => {
    out = fn(await readRegistryFile(file))
    await fs.mkdir(path.dirname(file), { recursive: true })
    await writeThroughTmp(file, JSON.stringify({ schemaVersion: 1, sessions: out }, null, 2))
  })
  return out
}

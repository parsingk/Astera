// The agents whose conversations the history list shows beside Claude's and Codex's. A source is not an
// account: it has no config folder to scan and nothing in it can be deleted, so the index keeps it apart
// from accounts (an id here is never an account id).
import * as path from 'node:path'
import type { HistoryEntry, ProjectSummary } from '../types'
import { agyHome, listAgyConversations, readAgyTranscript } from './agyStore'
import { listOpencodeSessions, opencodeDbPath, readOpencodeSession } from './opencodeStore'
import type { AgentConversation, AgentHistoryKind, AgentTranscript } from './types'

export const AGENT_SOURCE_IDS = { antigravity: 'agent:antigravity', opencode: 'agent:opencode' } as const

/** The preview asks for this many messages and the index keeps the last PREVIEW_TURNS turns of them. */
const PREVIEW_MESSAGES = 200

export interface AgentHistorySource {
  id: (typeof AGENT_SOURCE_IDS)[AgentHistoryKind]
  kind: AgentHistoryKind
  /** Rejects when the store is there but cannot be read: never answered as no conversations. */
  list(): Promise<AgentConversation[]>
  preview(conversationId: string): Promise<AgentTranscript>
  /** Folders to watch (not recursive) and the file names in them whose change means a new list. */
  watch(): { dir: string; names: RegExp }[]
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function agentHistorySources(o: {
  env: Record<string, string | undefined>
  homedir: string
  platform: NodeJS.Platform
  log?: (m: string) => void
}): AgentHistorySource[] {
  const home = agyHome(o.homedir)
  const dbPath = opencodeDbPath(o.env, o.homedir)
  return [
    {
      id: AGENT_SOURCE_IDS.antigravity,
      kind: 'antigravity',
      list: () => listAgyConversations(home, { platform: o.platform, log: o.log }),
      preview: (id) => readAgyTranscript(home, id, PREVIEW_MESSAGES, { log: o.log }),
      watch: () => [{ dir: home, names: /^conversation_summaries\.db(-wal)?$/ }]
    },
    {
      id: AGENT_SOURCE_IDS.opencode,
      kind: 'opencode',
      list: () => listOpencodeSessions(dbPath, { platform: o.platform, log: o.log }),
      preview: (id) => readOpencodeSession(dbPath, id, PREVIEW_MESSAGES, { log: o.log }),
      // The database file and its write-ahead log: a session written to OpenCode shows in the -wal first.
      watch: () => [{ dir: path.dirname(dbPath), names: new RegExp(`^${escapeRegExp(path.basename(dbPath))}(-wal)?$`) }]
    }
  ]
}

/** One conversation as a row of the history list. filePath is empty: there is no transcript file to open or delete. */
export function agentEntryOf(source: AgentHistorySource, c: AgentConversation): HistoryEntry {
  return {
    id: `${source.id}:${c.id}`,
    accountId: source.id,
    sessionId: c.id,
    projectPath: c.folder,
    title: c.title,
    updatedAt: c.updatedAt,
    filePath: '',
    awaitingReply: false,
    rootUuid: null,
    agent: { kind: c.kind, store: c.store, steps: c.steps }
  }
}

/** One project row per folder, dated by its newest conversation. */
export function agentProjectsOf(source: AgentHistorySource, list: AgentConversation[]): ProjectSummary[] {
  const byFolder = new Map<string, ProjectSummary>()
  for (const c of list) {
    if (!c.folder) continue
    const cur = byFolder.get(c.folder)
    if (!cur) byFolder.set(c.folder, { accountId: source.id, projectPath: c.folder, name: path.basename(c.folder) || c.folder, updatedAt: c.updatedAt })
    else if (c.updatedAt > cur.updatedAt) cur.updatedAt = c.updatedAt
  }
  return [...byFolder.values()]
}

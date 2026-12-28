// The agents whose conversations the history list shows beside Claude's and Codex's. A source is not an
// account: it has no config folder to scan and nothing in it can be deleted, so the index keeps it apart
// from accounts (an id here is never an account id).
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { isProbeFolder } from '../acp/probeFolders'
import type { AccountPreset } from '../agents/agentAccount'
import { HOME_PRESETS, type HomePreset } from '../agents/homeAgents'
import { homeOf } from '../agents/homeSignIn'
import type { HistoryEntry, ProjectSummary } from '../types'
import { agyHome, listAgyConversations, readAgyTranscript } from './agyStore'
import { HOME_STORES, readHomeTranscript } from './homeStores'
import { listOpencodeSessions, opencodeDbPath, readOpencodeSession } from './opencodeStore'
import { AGENT_HISTORY_KINDS, type AgentConversation, type AgentHistoryKind, type AgentTranscript } from './types'

export const AGENT_SOURCE_IDS = Object.fromEntries(AGENT_HISTORY_KINDS.map((k) => [k, `agent:${k}`])) as { readonly [K in AgentHistoryKind]: `agent:${K}` }

/** The preview asks for this many messages and the index keeps the last PREVIEW_TURNS turns of them. */
const PREVIEW_MESSAGES = 200

export interface WatchedFolder {
  dir: string
  names: RegExp
  recursive?: true
}

export interface AgentHistorySource {
  id: string
  kind: AgentHistoryKind
  /** The folder of the account whose conversations these are; absent for the PC's own and for OpenCode. */
  home?: string
  /** Rejects when the store is there but cannot be read: never answered as no conversations. */
  list(): Promise<AgentConversation[]>
  preview(conversationId: string): Promise<AgentTranscript>
  /** Folders to watch and the file names in them whose change means a new list; `recursive`: of every folder below too,
   *  each named by its path from `dir`. */
  watch(): WatchedFolder[]
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The temporary folder as os.tmpdir() spells it, and its real path when that differs (macOS: /var and /private/var). */
function tmpdirSpellings(): string[] {
  const tmp = os.tmpdir()
  let real = tmp
  try {
    real = fs.realpathSync(tmp)
  } catch {
    /* no real path: the one spelling is all there is */
  }
  return real === tmp ? [tmp] : [tmp, real]
}

export function agentHistorySources(o: {
  env: Record<string, string | undefined>
  homedir: string
  platform: NodeJS.Platform
  log?: (m: string) => void
  /** The folders of the accounts of their own, each a source beside the PC's. */
  accountDirs?: Partial<Record<AccountPreset, readonly string[]>>
  /** The temporary folder's spellings, for telling a probe's session (acp/probeFolders.ts); os.tmpdir()'s by default. */
  tmpdirs?: readonly string[]
}): AgentHistorySource[] {
  const dbPath = opencodeDbPath(o.env, o.homedir)
  const tmpdirs = o.tmpdirs ?? tmpdirSpellings()
  // A probe's session (Settings' Test, `agents doctor --probe`) is in a folder the probe made and removed: not a project
  const withoutProbes = (list: AgentConversation[]): AgentConversation[] => list.filter((c) => !isProbeFolder(c.folder, tmpdirs, o.platform))
  const agySource = (accountDir: string | null): AgentHistorySource => {
    const home = agyHome(o.homedir, accountDir)
    return {
      id: accountDir === null ? AGENT_SOURCE_IDS.antigravity : `${AGENT_SOURCE_IDS.antigravity}@${accountDir}`,
      kind: 'antigravity',
      ...(accountDir !== null ? { home: accountDir } : {}),
      list: async () => withoutProbes(await listAgyConversations(home, { platform: o.platform, log: o.log })),
      preview: (id) => readAgyTranscript(home, id, PREVIEW_MESSAGES, { log: o.log }),
      watch: () => [{ dir: home, names: /^conversation_summaries\.db(-wal)?$/ }]
    }
  }
  const homeSource = (kind: HomePreset, accountDir: string | null): AgentHistorySource => {
    const home = homeOf(kind, o.env, o.homedir, accountDir, o.platform)
    return {
      id: accountDir === null ? AGENT_SOURCE_IDS[kind] : `${AGENT_SOURCE_IDS[kind]}@${accountDir}`,
      kind,
      ...(accountDir !== null ? { home: accountDir } : {}),
      list: async () => withoutProbes(await HOME_STORES[kind].list(home, { platform: o.platform, log: o.log })),
      preview: (id) => readHomeTranscript(kind, home, id, PREVIEW_MESSAGES, { log: o.log }),
      watch: () => HOME_STORES[kind].watch(home)
    }
  }
  return [
    agySource(null),
    ...(o.accountDirs?.antigravity ?? []).map(agySource),
    ...HOME_PRESETS.flatMap((kind) => [null, ...(o.accountDirs?.[kind] ?? [])].map((dir) => homeSource(kind, dir))),
    {
      id: AGENT_SOURCE_IDS.opencode,
      kind: 'opencode',
      list: async () => withoutProbes(await listOpencodeSessions(dbPath, { platform: o.platform, log: o.log })),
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
    agent: { kind: c.kind, store: c.store, steps: c.steps, ...(source.home !== undefined ? { home: source.home } : {}) }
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

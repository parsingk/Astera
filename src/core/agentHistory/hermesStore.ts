// Hermes Agent conversations (measured, 1.0.7): a profile's `state.db`, SQLite, a row of `sessions` for each conversation
// and its words in `messages`. A chat (ACP) and the TUI keep theirs in the one store, each row saying which made it
// (`created_source`); a sub-agent's names the conversation it was made in as its parent. The TUI makes its row when it
// opens, so one nothing was asked in is left out, as DeepSeek's are. What is read of a conversation is what Hermes shows
// of it (its DISPLAY view, persistence/sqlite/conversation): the rows still live and those a compaction archived, without
// what the model alone reads, the summary a compaction wrote, or a later copy of an archived row.
import * as path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { TranscriptMessage } from '../types'
import { withDbSnapshot } from './snapshot'
import { folderOf, isConversationId, oneLine, type HomeStore } from './storeFiles'
import type { AgentConversation } from './types'

const DB = 'state.db'

/** A message row Hermes shows. */
const SHOWN = `(m.active = 1 OR m.compacted = 1) AND m._compressed_summary = 0
  AND COALESCE(CASE WHEN json_valid(m.display_metadata) THEN json_extract(m.display_metadata, '$.model_only') END, 0) = 0`

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString()

interface SessionRow {
  id: string
  created_source: string | null
  title: string | null
  display_name: string | null
  cwd: string | null
  started_at: number
  last_said: number | null
  asked: string | null
}

function listIn(db: DatabaseSync, platform: NodeJS.Platform | undefined): AgentConversation[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.created_source, s.title, s.display_name, s.cwd, s.started_at,
        (SELECT max(m.timestamp) FROM messages m WHERE m.session_id = s.id AND ${SHOWN}) AS last_said,
        (SELECT m.content FROM messages m WHERE m.session_id = s.id AND ${SHOWN} AND m.role = 'user' AND trim(coalesce(m.content, '')) <> ''
          ORDER BY m.timestamp, m.id LIMIT 1) AS asked
      FROM sessions s WHERE coalesce(s.parent_session_id, '') = ''`
    )
    .all() as unknown as SessionRow[]
  return rows.flatMap((r): AgentConversation[] => {
    if (r.asked === null || !r.cwd) return []
    const openedIn = r.created_source === 'tui' ? 'terminal' : r.created_source === 'acp' ? 'chat' : undefined
    return [
      {
        kind: 'hermes',
        store: 'hermes',
        id: r.id,
        title: oneLine(r.title ?? '') || oneLine(r.display_name ?? '') || oneLine(r.asked),
        folder: folderOf(r.cwd, platform),
        updatedAt: iso(r.last_said ?? r.started_at),
        createdAt: iso(r.started_at),
        ...(openedIn !== undefined ? { openedIn } : {})
      }
    ]
  })
}

interface MessageRow {
  role: 'user' | 'assistant'
  content: string | null
  timestamp: number
  message_uid: string | null
}

function messagesIn(db: DatabaseSync, id: string): TranscriptMessage[] {
  const rows = db
    .prepare(`SELECT m.role, m.content, m.timestamp, m.message_uid FROM messages m WHERE m.session_id = ? AND m.role IN ('user', 'assistant') AND ${SHOWN} ORDER BY m.timestamp, m.id`)
    .all(id) as unknown as MessageRow[]
  // A compaction that ran while words arrived archives them and writes them again after its summary: the same words, at
  // the same time, under the same id, shown once
  const seen = new Set<string>()
  return rows.flatMap((r): TranscriptMessage[] => {
    const text = (r.content ?? '').trim()
    if (text === '') return []
    if (r.message_uid) {
      const key = JSON.stringify([r.role, r.timestamp, r.message_uid, text])
      if (seen.has(key)) return []
      seen.add(key)
    }
    return [{ role: r.role, text, timestamp: iso(r.timestamp) }]
  })
}

export const hermesStore: HomeStore = {
  // A store that is there and cannot be read (a table or a column gone) is told, not taken for one with no conversations
  list: async (home, o = {}) => (await withDbSnapshot(path.join(home, DB), (db) => listIn(db, o.platform), { log: o.log, strict: true })) ?? [],
  async messages(home, id, o = {}) {
    if (!isConversationId(id)) return []
    return (await withDbSnapshot(path.join(home, DB), (db) => messagesIn(db, id), { log: o.log })) ?? []
  },
  watch: (home) => [{ dir: home, names: /^state\.db(-wal)?$/ }]
}

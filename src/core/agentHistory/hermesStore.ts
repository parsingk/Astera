// Hermes Agent conversations (measured, 1.0.7): a profile's `state.db`, SQLite, a row of `sessions` for each conversation
// and its words in `messages`. A chat (ACP) and the TUI keep theirs in the one store, each row saying which made it
// (`created_source`); a sub-agent's names the conversation it was made in as its parent. The TUI makes its row when it
// opens, so one nothing was asked in is left out, as DeepSeek's are. What is read of a conversation is what Hermes shows
// of it (its DISPLAY view, persistence/sqlite/conversation): the rows still live and those a compaction archived, without
// what the model alone reads, the summary a compaction wrote, or a later copy of an archived row.
import * as path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { withDbSnapshot } from './snapshot'
import { folderOf, homeStore, isObj, jsonIn, oneLine, said, toolsIn, type Entry } from './storeFiles'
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
  role: 'user' | 'assistant' | 'tool'
  content: string | null
  timestamp: number
  message_uid: string | null
  tool_calls?: string | null
  tool_call_id?: string | null
}

/** Whether a tool did what it was asked, as Hermes tells it from the result (agent/tool_guardrails.py, classify_tool_failure):
 *  an object by its own fields and not by what is in them, any other text by how it starts. */
function wentWell(result: string): boolean {
  const r = jsonIn(result)
  if (!isObj(r)) return !/^\s*error\b/i.test(result)
  if (typeof r.exit_code === 'number') return r.exit_code === 0
  return r.success !== false && !r.error && r.status !== 'error' && r.status !== 'failed'
}

function entriesIn(db: DatabaseSync, id: string): Entry[] {
  // Every column: a store from before one of them has the words all the same
  const rows = db
    .prepare(`SELECT m.* FROM messages m WHERE m.session_id = ? AND m.role IN ('user', 'assistant', 'tool') AND ${SHOWN} ORDER BY m.timestamp, m.id`)
    .all(id) as unknown as MessageRow[]
  // A compaction that ran while words arrived archives them and writes them again after its summary: the same words, at
  // the same time, under the same id, shown once
  const seen = new Set<string>()
  return rows.flatMap((r): Entry[] => {
    const text = (r.content ?? '').trim()
    if (r.role === 'tool') return r.tool_call_id ? [{ kind: 'result', id: r.tool_call_id, ok: wentWell(text) }] : []
    const tools = toolsIn(jsonIn(r.tool_calls), iso(r.timestamp), (p) => (isObj(p.function) ? { id: p.id, name: p.function.name, input: jsonIn(p.function.arguments) } : null))
    if (r.message_uid && text !== '') {
      const key = JSON.stringify([r.role, r.timestamp, r.message_uid, text])
      if (seen.has(key)) return tools
      seen.add(key)
    }
    return [...said(r.role, text, iso(r.timestamp)), ...tools]
  })
}

export const hermesStore = homeStore({
  // A store that is there and cannot be read (a table or a column gone) is told, not taken for one with no conversations
  list: async (home, o = {}) => (await withDbSnapshot(path.join(home, DB), (db) => listIn(db, o.platform), { log: o.log, strict: true })) ?? [],
  fileOf: async (home) => path.join(home, DB),
  entries: async (file, id) => (await withDbSnapshot(file, (db) => entriesIn(db, id), { strict: true })) ?? [],
  watch: (home) => [{ dir: home, names: /^state\.db(-wal)?$/ }]
})

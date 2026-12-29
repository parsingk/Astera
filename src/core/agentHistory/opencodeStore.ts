// OpenCode sessions, from a copy of its database. 2.x keeps them in session_v2 / session_message /
// session_part, 1.x in session / message / part; the two are never merged (a conversation can only be
// continued by the version that wrote it).
import * as path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { TranscriptMessage } from '../types'
import { withDbSnapshot } from './snapshot'
import { folderOf, isObj, oneLine, said, type Entry } from './storeFiles'
import type { AgentConversation, AgentHistoryStore, AgentTranscript } from './types'

export function opencodeDbPath(env: Record<string, string | undefined>, homedir: string): string {
  const dataDir = path.join(env.XDG_DATA_HOME || path.join(homedir, '.local', 'share'), 'opencode')
  const name = env.OPENCODE_DB
  if (!name) return path.join(dataDir, 'opencode.db')
  if (path.isAbsolute(name) || path.win32.isAbsolute(name)) return name
  return path.join(dataDir, name)
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined
}

/** Which OpenCode wrote the store: 2.x has `session_v2` (1.19.6 also has an empty `session_message`, so that one does not
 *  tell), 1.x `session`; null for neither. The usage reader (opencodeUsage.ts) tells them apart the same way. */
export function storeOf(db: DatabaseSync): AgentHistoryStore | null {
  if (hasTable(db, 'session_v2')) return 'opencode-v2'
  if (hasTable(db, 'session')) return 'opencode-v1'
  return null
}

/** A row's JSON `data` as an object; {} for anything else, a line that is not JSON included. */
export function jsonOf(data: unknown): Record<string, unknown> {
  if (typeof data !== 'string') return {}
  try {
    const v = JSON.parse(data) as unknown
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function textOf(data: unknown): string {
  const t = jsonOf(data).text
  return typeof t === 'string' ? t.trim() : ''
}

function isoMs(ms: unknown): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

interface SessionRow {
  id: string
  title: string | null
  directory: string | null
  time_updated: number
  /** The conversation's first user message as one line, read for an untitled conversation only. */
  first?: string
}

/** The first user message that has text, by name and with a limit, so a conversation with a long history costs little. */
function firstUserText(db: DatabaseSync, store: AgentHistoryStore, id: string): string {
  if (store === 'opencode-v2') {
    const rows = db
      .prepare(`SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 5`)
      .all(id) as unknown as { data: string }[]
    for (const r of rows) {
      const text = textOf(r.data)
      if (text) return oneLine(text)
    }
    return ''
  }
  const msgs = db
    .prepare(`SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id LIMIT 20`)
    .all(id) as unknown as { id: string; data: string }[]
  const parts = db.prepare(`SELECT data FROM part WHERE message_id = ? ORDER BY time_created, id`)
  for (const m of msgs) {
    if (jsonOf(m.data).role !== 'user') continue
    const text = (parts.all(m.id) as unknown as { data: string }[])
      .filter((p) => jsonOf(p.data).type === 'text')
      .map((p) => textOf(p.data))
      .filter(Boolean)
      .join(' ')
    if (text) return oneLine(text)
  }
  return ''
}

/** The conversations of the store, [] when there is no store; rejects when the store is there but cannot be read, or holds
 *  no tables this reader knows. */
export async function listOpencodeSessions(dbPath: string, o: { log?: (m: string) => void; platform?: NodeJS.Platform } = {}): Promise<AgentConversation[]> {
  let unknown = false
  const found = await withDbSnapshot(
    dbPath,
    (db) => {
      const store = storeOf(db)
      if (!store) {
        unknown = true
        return null
      }
      const table = store === 'opencode-v2' ? 'session_v2' : 'session'
      const rows = db
        .prepare(
          `SELECT id, title, directory, time_updated FROM ${table}
            WHERE time_archived IS NULL AND (parent_id IS NULL OR parent_id = '')
            ORDER BY time_updated DESC`
        )
        .all() as unknown as SessionRow[]
      // An untitled conversation is named by what was first asked; a store that cannot say still lists its rows by id
      for (const r of rows) {
        if (r.title?.trim()) continue
        try {
          r.first = firstUserText(db, store, r.id)
        } catch {
          r.first = ''
        }
      }
      return { store, rows }
    },
    // A store that is there and cannot be read rejects: it is not one with no conversations
    { log: o.log, strict: true }
  )
  // Nor is one whose tables this reader does not know: what it holds cannot be said
  if (unknown) throw new Error(`${path.basename(dbPath)} has no session tables this reader knows`)
  if (!found) return []
  const out: AgentConversation[] = []
  for (const r of found.rows) {
    const updatedAt = isoMs(r.time_updated)
    if (!r.directory || !updatedAt) continue
    out.push({
      kind: 'opencode',
      store: found.store,
      id: r.id,
      title: r.title?.trim() || r.first || r.id,
      folder: folderOf(r.directory, o.platform),
      updatedAt
    })
  }
  return out
}

interface MsgRow {
  id: string
  role: 'user' | 'assistant'
  text: string
  at: string | undefined
}

/** The parts of a conversation's messages that are drawn, by message. */
function partsOf(db: DatabaseSync, id: string, v2: boolean): Map<string, { id: string; data: Record<string, unknown> }[]> {
  const rows = db
    .prepare(
      v2
        ? `SELECT message_id, ordinal AS part, type, data FROM session_part WHERE session_id = ? AND type IN ('text', 'tool') ORDER BY message_id, ordinal`
        : `SELECT message_id, id AS part, json_extract(data, '$.type') AS type, data FROM part WHERE session_id = ? AND json_valid(data) AND json_extract(data, '$.type') IN ('text', 'tool') ORDER BY time_created, id`
    )
    .all(id) as unknown as { message_id: string; part: string | number; type: string; data: string }[]
  const out = new Map<string, { id: string; data: Record<string, unknown> }[]>()
  for (const r of rows) {
    const of = out.get(r.message_id)
    const part = { id: `${r.message_id}.${r.part}`, data: { ...jsonOf(r.data), type: r.type } }
    if (of) of.push(part)
    else out.set(r.message_id, [part])
  }
  return out
}

/** A part as the published types name it: 1.x a tool by `tool` and `callID`, 2.x by `name` and `id`; the state is the same. */
function entriesOfPart(p: { id: string; data: Record<string, unknown> }, role: 'user' | 'assistant', at: string | undefined): Entry[] {
  const { data } = p
  if (data.type === 'text') return said(role, typeof data.text === 'string' ? data.text.trim() : '', at)
  const name = data.tool ?? data.name
  if (typeof name !== 'string') return []
  const state = isObj(data.state) ? data.state : {}
  const done = state.status === 'completed' || state.status === 'error'
  return [{ kind: 'tool', id: p.id, name, input: state.input, timestamp: at }, ...(done ? [{ kind: 'result' as const, id: p.id, ok: state.status === 'completed' }] : [])]
}

function entriesIn(db: DatabaseSync, id: string): Entry[] {
  const v2 = storeOf(db) === 'opencode-v2'
  const parts = partsOf(db, id, v2)
  const msgs = db
    .prepare(
      v2
        ? `SELECT id, type AS role, time_created, data FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq`
        : `SELECT id, json_extract(data, '$.role') AS role, time_created, data FROM message WHERE session_id = ? AND json_valid(data) AND json_extract(data, '$.role') IN ('user', 'assistant') ORDER BY time_created, id`
    )
    .all(id) as unknown as { id: string; role: 'user' | 'assistant'; time_created: number; data: string }[]
  return msgs.flatMap((m) => {
    const at = isoMs(m.time_created)
    // 2.x keeps what the person asked with the message itself
    return v2 && m.role === 'user' ? said('user', textOf(m.data), at) : (parts.get(m.id) ?? []).flatMap((p) => entriesOfPart(p, m.role, at))
  })
}

/** What a session holds, oldest first; rejects when the store cannot be read. */
export const opencodeEntries = async (dbPath: string, id: string): Promise<Entry[]> => (await withDbSnapshot(dbPath, (db) => entriesIn(db, id), { strict: true })) ?? []

/** `keepEmpty` keeps messages with no text (a tool-only assistant turn), for the one reader that needs the last message itself. */
function readMessages(db: DatabaseSync, id: string, keepEmpty = false): MsgRow[] {
  const out: MsgRow[] = []
  const join = (parts: string[]): string => parts.filter(Boolean).join('\n')
  if (storeOf(db) === 'opencode-v2') {
    const msgs = db
      .prepare(`SELECT id, type, time_created, data FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq`)
      .all(id) as unknown as { id: string; type: 'user' | 'assistant'; time_created: number; data: string }[]
    const parts = db
      .prepare(`SELECT message_id, data FROM session_part WHERE session_id = ? AND type = 'text' ORDER BY message_id, ordinal`)
      .all(id) as unknown as { message_id: string; data: string }[]
    const byMessage = new Map<string, string[]>()
    for (const p of parts) byMessage.set(p.message_id, [...(byMessage.get(p.message_id) ?? []), textOf(p.data)])
    for (const m of msgs) {
      const text = m.type === 'user' ? textOf(m.data) : join(byMessage.get(m.id) ?? [])
      if (text || keepEmpty) out.push({ id: m.id, role: m.type, text, at: isoMs(m.time_created) })
    }
    return out
  }
  const msgs = db
    .prepare(`SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id`)
    .all(id) as unknown as { id: string; time_created: number; data: string }[]
  const parts = db
    .prepare(`SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id`)
    .all(id) as unknown as { message_id: string; data: string }[]
  const byMessage = new Map<string, string[]>()
  for (const p of parts) {
    if (jsonOf(p.data).type !== 'text') continue
    byMessage.set(p.message_id, [...(byMessage.get(p.message_id) ?? []), textOf(p.data)])
  }
  for (const m of msgs) {
    const role = jsonOf(m.data).role
    if (role !== 'user' && role !== 'assistant') continue
    const text = join(byMessage.get(m.id) ?? [])
    if (text || keepEmpty) out.push({ id: m.id, role, text, at: isoMs(m.time_created) })
  }
  return out
}

export async function readOpencodeSession(dbPath: string, id: string, maxMessages: number, o: { log?: (m: string) => void } = {}): Promise<AgentTranscript> {
  const rows = (await withDbSnapshot(dbPath, (db) => readMessages(db, id), { log: o.log })) ?? []
  const all: TranscriptMessage[] = rows.map((r) => ({ role: r.role, text: r.text, timestamp: r.at }))
  if (all.length <= maxMessages) return { messages: all, truncated: false }
  return { messages: all.slice(all.length - Math.max(0, maxMessages)), truncated: true }
}

/** The newest turn's answer, or null. A user message newer than every answer means this turn's answer is not stored
 *  (yet), and the one before it belongs to an earlier turn. */
export async function opencodeLastAnswer(dbPath: string, id: string, o: { log?: (m: string) => void } = {}): Promise<string | null> {
  const rows = (await withDbSnapshot(dbPath, (db) => readMessages(db, id, true), { log: o.log })) ?? []
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].role === 'user') return null
    if (rows[i].role === 'assistant') return rows[i].text || null
  }
  return null
}

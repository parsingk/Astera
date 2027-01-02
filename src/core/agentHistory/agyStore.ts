// Antigravity (agy) conversations: the summaries database lists them, brain/<id>/.../transcript.jsonl holds
// what was said. Everything is read from a copy or with a plain file read; nothing is written.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { TranscriptMessage } from '../types'
import { withDbSnapshot } from './snapshot'
import { isConversationId, isObj, jsonIn, readLines as readRecord, said, toolsIn, type Entry } from './storeFiles'
import type { AgentConversation, AgentTranscript } from './types'

const APP_DATA_DIR = 'antigravity-cli'
// Astera's own guide folder is added to every agent terminal with --add-dir; it is never the working folder.
const GUIDE_SUFFIX = 'agent-terminals/guide'

/** Where agy keeps its data: under ~/.gemini, or under the folder of an account of its own (agyAccount.ts). */
export function agyHome(homedir: string, accountDir?: string | null): string {
  return path.join(accountDir ?? path.join(homedir, '.gemini'), APP_DATA_DIR)
}

export function fileUriToPath(uri: string, platform: NodeJS.Platform): string | null {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return null
  }
  if (url.protocol !== 'file:') return null
  let p: string
  try {
    p = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (platform !== 'win32') return p
  // file://server/share/x is a network folder: the host is the first part of the UNC path, and localhost is this machine
  if (url.hostname && url.hostname.toLowerCase() !== 'localhost') return `\\\\${url.hostname}${p.replace(/\//g, '\\')}`
  const drive = /^\/([A-Za-z]):(.*)$/.exec(p)
  if (!drive) return p.replace(/\//g, '\\')
  return `${drive[1].toUpperCase()}:${drive[2]}`.replace(/\//g, '\\')
}

function isGuide(uri: string): boolean {
  let p: string
  try {
    p = decodeURIComponent(uri)
  } catch {
    p = uri
  }
  return p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase().endsWith(GUIDE_SUFFIX)
}

function folderOf(workspaceUris: string | null, platform: NodeJS.Platform): string | null {
  if (!workspaceUris) return null
  let list: unknown
  try {
    list = JSON.parse(workspaceUris)
  } catch {
    return null
  }
  if (!Array.isArray(list)) return null
  for (const uri of list) {
    if (typeof uri !== 'string' || isGuide(uri)) continue
    const p = fileUriToPath(uri, platform)
    if (p) return p
  }
  return null
}

/** 'YYYY-MM-DD HH:MM:SS[.fffffff]+00:00' to ISO; the fraction is cut to milliseconds so every length parses. */
function isoOf(time: string): string | null {
  const t = time.trim().replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1')
  const ms = Date.parse(t)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

interface SummaryRow {
  conversation_id: string
  title: string | null
  preview: string | null
  step_count: number
  last_modified_time: string | null
  workspace_uris: string | null
}

/** The conversations of the store, [] when there is no store; rejects when the store is there but cannot be read. */
export async function listAgyConversations(
  home: string,
  o: { platform?: NodeJS.Platform; log?: (m: string) => void } = {}
): Promise<AgentConversation[]> {
  const platform = o.platform ?? process.platform
  const rows = await withDbSnapshot(
    path.join(home, 'conversation_summaries.db'),
    (db) =>
      // Columns by name: the table also holds a protobuf blob that is never needed here.
      db
        .prepare(
          `SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris
             FROM conversation_summaries
            WHERE app_data_dir = ? AND step_count > 0
              AND (parent_conversation_id IS NULL OR parent_conversation_id = '')
              AND (nesting_depth IS NULL OR nesting_depth = 0)`
        )
        .all(APP_DATA_DIR) as unknown as SummaryRow[],
    // A store that is there and cannot be read rejects: it is not one with no conversations
    { log: o.log, strict: true }
  )
  const out: AgentConversation[] = []
  for (const r of rows ?? []) {
    const folder = folderOf(r.workspace_uris, platform)
    const updatedAt = r.last_modified_time ? isoOf(r.last_modified_time) : null
    if (!folder || !updatedAt) continue
    out.push({
      kind: 'antigravity',
      store: 'agy',
      id: r.conversation_id,
      title: r.title?.trim() || r.preview?.trim() || r.conversation_id,
      folder,
      updatedAt,
      steps: r.step_count
    })
  }
  return out
}

interface TranscriptLine {
  source?: unknown
  type?: unknown
  content?: unknown
  created_at?: unknown
}

/** Where what was said in a conversation is, null for an id that is not one. */
export const agyTranscriptPath = (home: string, id: string): string | null => (isConversationId(id) ? path.join(home, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl') : null)

async function readLines(home: string, id: string, log?: (m: string) => void): Promise<TranscriptLine[]> {
  // An id becomes a folder name; anything that is not one is not a conversation.
  const file = agyTranscriptPath(home, id)
  if (file === null) return []
  let raw: string
  try {
    raw = await fs.promises.readFile(file, 'utf8')
  } catch (err) {
    // A conversation with no transcript (yet) has nothing to show; any other failure is told
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log?.(`agent history: could not read the transcript of ${id}: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
  const lines: TranscriptLine[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line) as unknown
      if (v && typeof v === 'object') lines.push(v as TranscriptLine)
    } catch {
      // a half-written last line is not a reason to drop the rest
    }
  }
  return lines
}

function userText(content: string): string {
  const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content)
  if (request) return request[1].trim()
  return content.replace(/<([A-Z_]+)>[\s\S]*?<\/\1>/g, '').trim()
}

function messageOf(l: TranscriptLine): TranscriptMessage | null {
  if (typeof l.content !== 'string') return null
  const timestamp = typeof l.created_at === 'string' ? l.created_at : undefined
  if (l.source === 'USER_EXPLICIT' && l.type === 'USER_INPUT') {
    const text = userText(l.content)
    return text ? { role: 'user', text, timestamp } : null
  }
  if (l.source === 'MODEL' && l.type === 'PLANNER_RESPONSE') {
    const text = l.content.trim()
    return text ? { role: 'assistant', text, timestamp } : null
  }
  return null
}

/** agy writes a text argument as JSON, its quotes included. */
const argsOf = (args: unknown): unknown => (isObj(args) ? Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && /^".*"$/s.test(v) ? (jsonIn(v) ?? v) : v])) : args)

/** What a transcript holds, oldest first; rejects when it cannot be read. Nothing in it says how a tool came out (a result
 *  names neither its call nor whether it went well), so none is told. */
export async function agyEntries(file: string): Promise<Entry[]> {
  return (await readRecord(file)).flatMap((l, i): Entry[] => {
    const m = messageOf(l)
    const calls = l.source === 'MODEL' && l.type === 'PLANNER_RESPONSE' && Array.isArray(l.tool_calls) ? l.tool_calls : []
    return [...(m ? said(m.role, m.text, m.timestamp) : []), ...calls.flatMap((c, n) => toolsIn([c], typeof l.created_at === 'string' ? l.created_at : undefined, (p) => ({ id: `${i}.${n}`, name: p.name, input: argsOf(p.args) })))]
  })
}

export async function readAgyTranscript(home: string, id: string, maxMessages: number, o: { log?: (m: string) => void } = {}): Promise<AgentTranscript> {
  const all: TranscriptMessage[] = []
  for (const l of await readLines(home, id, o.log)) {
    const m = messageOf(l)
    if (m) all.push(m)
  }
  if (all.length <= maxMessages) return { messages: all, truncated: false }
  return { messages: all.slice(all.length - Math.max(0, maxMessages)), truncated: true }
}

/** The newest turn's answer, or null. The scan stops at the person's newest input: an answer before it belongs to an
 *  earlier turn, and quoting it would present it as this turn's (a turn that errored, was interrupted, ran only tools
 *  or is not stored yet has none). */
export async function agyLastAnswer(home: string, id: string, o: { log?: (m: string) => void } = {}): Promise<string | null> {
  const lines = await readLines(home, id, o.log)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const l = lines[i]
    if (l.source === 'USER_EXPLICIT' && l.type === 'USER_INPUT') return null
    if (l.source === 'MODEL' && l.type === 'PLANNER_RESPONSE' && typeof l.content === 'string' && l.content.trim()) {
      return l.content.trim()
    }
  }
  return null
}

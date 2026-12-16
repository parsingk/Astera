// Copilot CLI conversations (measured, 1.0.128): `<home>/session-state/<id>/` holds what a conversation is in workspace.yaml
// and what was said in events.jsonl, one event a line. Plain file reads; nothing is written.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { COPILOT_HOME_ENV, COPILOT_PC_DIR } from '../agents/copilotAccount'
import type { TranscriptMessage } from '../types'
import type { AgentConversation, AgentTranscript } from './types'

const SESSIONS = 'session-state'

/** Where Copilot keeps its data: an account's own folder, else the one the environment names, else the PC's. */
export function copilotHome(env: Record<string, string | undefined>, homedir: string, accountDir?: string | null): string {
  return accountDir ?? (env[COPILOT_HOME_ENV] || path.join(homedir, COPILOT_PC_DIR))
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const codeOf = (e: unknown): unknown => (e as NodeJS.ErrnoException).code
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function conversationOf(dir: string, id: string, log?: (m: string) => void): Promise<AgentConversation | null> {
  try {
    // No events yet: nothing was asked in it. Copilot updates the date in workspace.yaml for the first question only
    const { mtime } = await fs.promises.stat(path.join(dir, 'events.jsonl'))
    const w: unknown = parse(await fs.promises.readFile(path.join(dir, 'workspace.yaml'), 'utf8'))
    if (!isObj(w) || typeof w.cwd !== 'string' || w.cwd === '') return null
    const name = typeof w.name === 'string' ? w.name.trim() : ''
    return { kind: 'copilot', store: 'copilot', id, title: name || id, folder: w.cwd, updatedAt: mtime.toISOString() }
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') log?.(`agent history: could not read the Copilot conversation ${id}: ${messageOf(e)}`)
    return null
  }
}

/** The conversations of the store, [] when there is no store; rejects when the store is there but cannot be read. */
export async function listCopilotConversations(home: string, o: { log?: (m: string) => void } = {}): Promise<AgentConversation[]> {
  const root = path.join(home, SESSIONS)
  let ids: string[]
  try {
    ids = await fs.promises.readdir(root)
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return []
    throw e
  }
  const all = await Promise.all(ids.map((id) => conversationOf(path.join(root, id), id, o.log)))
  return all.filter((c) => c !== null)
}

async function readEvents(home: string, id: string, log?: (m: string) => void): Promise<Obj[]> {
  // An id becomes a folder name; anything that is not one is not a conversation
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return []
  let raw: string
  try {
    raw = await fs.promises.readFile(path.join(home, SESSIONS, id, 'events.jsonl'), 'utf8')
  } catch (e) {
    if (codeOf(e) !== 'ENOENT') log?.(`agent history: could not read the events of ${id}: ${messageOf(e)}`)
    return []
  }
  return raw.split('\n').flatMap((line) => {
    try {
      const v: unknown = JSON.parse(line)
      return isObj(v) ? [v] : []
    } catch {
      return [] // a blank line, or a last one half written
    }
  })
}

/** What an event says to the person or from them. Not a sub-agent's (`agentId`), and not what Copilot put into the
 *  conversation itself, which carries where it came from (a skill's text). */
function messageIn(e: Obj): TranscriptMessage | null {
  const role = e.type === 'user.message' ? 'user' : e.type === 'assistant.message' ? 'assistant' : null
  if (role === null || typeof e.agentId === 'string' || !isObj(e.data) || typeof e.data.content !== 'string') return null
  if (role === 'user' && typeof e.data.source === 'string' && e.data.source !== 'user') return null
  const text = e.data.content.trim()
  return text ? { role, text, timestamp: typeof e.timestamp === 'string' ? e.timestamp : undefined } : null
}

const messagesOf = async (home: string, id: string, log?: (m: string) => void): Promise<TranscriptMessage[]> =>
  (await readEvents(home, id, log)).flatMap((e) => messageIn(e) ?? [])

export async function readCopilotTranscript(home: string, id: string, maxMessages: number, o: { log?: (m: string) => void } = {}): Promise<AgentTranscript> {
  const all = await messagesOf(home, id, o.log)
  return { messages: all.slice(Math.max(0, all.length - maxMessages)), truncated: all.length > maxMessages }
}

/** The newest turn's answer, or null when it has none: an earlier turn's is never given for it (agyLastAnswer). */
export async function copilotLastAnswer(home: string, id: string, o: { log?: (m: string) => void } = {}): Promise<string | null> {
  const last = (await messagesOf(home, id, o.log)).at(-1)
  return last?.role === 'assistant' ? last.text : null
}

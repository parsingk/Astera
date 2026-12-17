// Copilot CLI conversations (measured, 1.0.128): `<home>/session-state/<id>/` holds what a conversation is in workspace.yaml
// and what was said in events.jsonl, one event a line.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import type { TranscriptMessage } from '../types'
import { isConversationId, isObj, namesIn, readLines, readOne, type HomeStore, type Obj } from './storeFiles'

const SESSIONS = 'session-state'

/** What an event says to the person or from them. Not a sub-agent's (`agentId`), and not what Copilot put into the
 *  conversation itself, which carries where it came from (a skill's text). */
function messageIn(e: Obj): TranscriptMessage | null {
  const role = e.type === 'user.message' ? 'user' : e.type === 'assistant.message' ? 'assistant' : null
  if (role === null || typeof e.agentId === 'string' || !isObj(e.data) || typeof e.data.content !== 'string') return null
  if (role === 'user' && typeof e.data.source === 'string' && e.data.source !== 'user') return null
  const text = e.data.content.trim()
  return text ? { role, text, timestamp: typeof e.timestamp === 'string' ? e.timestamp : undefined } : null
}

export const copilotStore: HomeStore = {
  async list(home, o = {}) {
    const root = path.join(home, SESSIONS)
    const all = await Promise.all(
      (await namesIn(root)).map((id) =>
        readOne(`the Copilot conversation ${id}`, o.log, async () => {
          const dir = path.join(root, id)
          // No events yet: nothing was asked in it. Copilot updates the date in workspace.yaml for the first question only
          const { mtime } = await fs.promises.stat(path.join(dir, 'events.jsonl'))
          const w: unknown = parse(await fs.promises.readFile(path.join(dir, 'workspace.yaml'), 'utf8'))
          if (!isObj(w) || typeof w.cwd !== 'string' || w.cwd === '') return null
          const name = typeof w.name === 'string' ? w.name.trim() : ''
          return { kind: 'copilot' as const, store: 'copilot' as const, id, title: name || id, folder: w.cwd, updatedAt: mtime.toISOString() }
        })
      )
    )
    return all.filter((c) => c !== null)
  },
  messages: async (home, id, o = {}) => (isConversationId(id) ? (await readLines(path.join(home, SESSIONS, id, 'events.jsonl'), o.log)).flatMap((e) => messageIn(e) ?? []) : []),
  // Its own index of the conversations, written to at every turn (measured): their folders are not watched one by one
  watch: (home) => [{ dir: home, names: /^session-store\.db(-wal)?$/ }]
}

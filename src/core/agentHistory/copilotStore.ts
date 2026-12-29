// Copilot CLI conversations (measured, 1.0.128): `<home>/session-state/<id>/` holds what a conversation is in workspace.yaml
// and what was said in events.jsonl, one event a line.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { homeStore, isObj, namesIn, readLines, readOne, said, type Entry, type Obj } from './storeFiles'

const SESSIONS = 'session-state'

/** What an event says to the person or from them, or of a tool. Not a sub-agent's (`agentId`), and not what Copilot put into
 *  the conversation itself, which carries where it came from (a skill's text). */
function entriesIn(e: Obj): Entry[] {
  if (typeof e.agentId === 'string' || !isObj(e.data)) return []
  const d = e.data
  const timestamp = typeof e.timestamp === 'string' ? e.timestamp : undefined
  if (e.type === 'tool.execution_start') return typeof d.toolCallId === 'string' && typeof d.toolName === 'string' ? [{ kind: 'tool', id: d.toolCallId, name: d.toolName, input: d.arguments, timestamp }] : []
  if (e.type === 'tool.execution_complete') return typeof d.toolCallId === 'string' ? [{ kind: 'result', id: d.toolCallId, ok: d.success === true }] : []
  const role = e.type === 'user.message' ? 'user' : e.type === 'assistant.message' ? 'assistant' : null
  if (role === null || typeof d.content !== 'string') return []
  if (role === 'user' && typeof d.source === 'string' && d.source !== 'user') return []
  return said(role, d.content.trim(), timestamp)
}

export const copilotStore = homeStore({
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
  fileOf: async (home, id) => path.join(home, SESSIONS, id, 'events.jsonl'),
  entries: async (file) => (await readLines(file)).flatMap(entriesIn),
  // Its own index of the conversations, written to at every turn (measured): their folders are not watched one by one
  watch: (home) => [{ dir: home, names: /^session-store\.db(-wal)?$/ }]
})

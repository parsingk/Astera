// Kimi Code conversations (measured, 2.10.1): `<home>/sessions/<workspace>/<id>/` holds what a conversation is in state.json
// and what happened in agents/main/wire.jsonl, one event a line (a sub-agent's is in a folder of its own).
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { TranscriptMessage } from '../types'
import { contentText, folderOf, isConversationId, isObj, oneLine, readLines, readOne, twoDown, type HomeStore, type Obj } from './storeFiles'

const WIRE = path.join('agents', 'main', 'wire.jsonl')
const timeOf = (e: Obj): string | undefined => (typeof e.time === 'number' ? new Date(e.time).toISOString() : undefined)

export const kimiStore: HomeStore = {
  async list(home, o = {}) {
    const all = await Promise.all(
      (await twoDown(path.join(home, 'sessions'))).map((dir) =>
        readOne(`the Kimi conversation ${path.basename(dir)}`, o.log, async () => {
          const s: unknown = JSON.parse(await fs.promises.readFile(path.join(dir, 'state.json'), 'utf8'))
          // Without a last prompt nothing was asked in it
          if (!isObj(s) || typeof s.cwd !== 'string' || s.cwd === '' || s.archived === true || typeof s.lastPrompt !== 'string') return null
          const { mtime } = await fs.promises.stat(path.join(dir, WIRE))
          const id = path.basename(dir)
          return { kind: 'kimi' as const, store: 'kimi' as const, id, title: (typeof s.title === 'string' && oneLine(s.title)) || id, folder: folderOf(s.cwd, o.platform), updatedAt: mtime.toISOString() }
        })
      )
    )
    return all.filter((c) => c !== null)
  },
  async messages(home, id, o = {}) {
    if (!isConversationId(id)) return []
    const dir = (await twoDown(path.join(home, 'sessions'))).find((d) => path.basename(d) === id)
    if (dir === undefined) return []
    const out: TranscriptMessage[] = []
    let step: unknown = null
    for (const e of await readLines(path.join(dir, WIRE), o.log)) {
      if (e.type === 'context.append_message' && isObj(e.message) && e.message.role === 'user') {
        step = null
        // What Kimi itself puts in says where it came from
        if (isObj(e.message.origin) && e.message.origin.kind !== 'user') continue
        const text = contentText(e.message.content)
        if (text) out.push({ role: 'user', text, timestamp: timeOf(e) })
      } else if (e.type === 'context.append_loop_event' && isObj(e.event) && e.event.type === 'content.part' && isObj(e.event.part) && e.event.part.type === 'text' && typeof e.event.part.text === 'string') {
        // The parts of one step are one answer
        const last = out.at(-1)
        if (step !== null && step === e.event.stepUuid && last !== undefined) last.text += e.event.part.text
        else out.push({ role: 'assistant', text: e.event.part.text, timestamp: timeOf(e) })
        step = e.event.stepUuid
      } else if (e.type === 'context.undo' && typeof e.count === 'number') {
        // The last `count` things asked were taken back, with what came of them
        const from = out.flatMap((m, i) => (m.role === 'user' ? [i] : [])).at(-e.count)
        if (from !== undefined) out.length = from
        step = null
      }
    }
    return out.map((m) => ({ ...m, text: m.text.trim() })).filter((m) => m.text !== '')
  },
  watch: (home) => [{ dir: path.join(home, 'sessions'), names: /(^|[\\/])(state\.json|wire\.jsonl)$/, recursive: true }]
}

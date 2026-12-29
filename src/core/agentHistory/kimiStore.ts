// Kimi Code conversations (measured, 2.10.1): `<home>/sessions/<workspace>/<id>/` holds what a conversation is in state.json
// and what happened in agents/main/wire.jsonl, one event a line (a sub-agent's is in a folder of its own).
import * as fs from 'node:fs'
import * as path from 'node:path'
import { contentText, folderOf, homeStore, isObj, oneLine, readLines, readOne, said, twoDown, type Entry, type Obj } from './storeFiles'

const WIRE = path.join('agents', 'main', 'wire.jsonl')
const timeOf = (e: Obj): string | undefined => (typeof e.time === 'number' ? new Date(e.time).toISOString() : undefined)

export const kimiStore = homeStore({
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
  async fileOf(home, id) {
    const dir = (await twoDown(path.join(home, 'sessions'))).find((d) => path.basename(d) === id)
    return dir === undefined ? null : path.join(dir, WIRE)
  },
  async entries(file) {
    const out: Entry[] = []
    /** The answer of a step, which its parts add to. */
    let open: { step: unknown; answer: Extract<Entry, { kind: 'said' }> } | null = null
    for (const e of await readLines(file)) {
      const event = e.type === 'context.append_loop_event' && isObj(e.event) ? e.event : {}
      if (e.type === 'context.append_message' && isObj(e.message) && e.message.role === 'user') {
        open = null
        // What Kimi itself puts in says where it came from
        if (isObj(e.message.origin) && e.message.origin.kind !== 'user') continue
        out.push(...said('user', contentText(e.message.content), timeOf(e)))
      } else if (event.type === 'content.part' && isObj(event.part) && event.part.type === 'text' && typeof event.part.text === 'string') {
        if (open !== null && open.step === event.stepUuid) open.answer.text += event.part.text
        else {
          open = { step: event.stepUuid, answer: { kind: 'said', role: 'assistant', text: event.part.text, timestamp: timeOf(e) } }
          out.push(open.answer)
        }
      } else if (event.type === 'tool.call' && typeof event.toolCallId === 'string' && typeof event.name === 'string') {
        out.push({ kind: 'tool', id: event.toolCallId, name: event.name, input: event.args, timestamp: timeOf(e) })
      } else if (event.type === 'tool.result' && typeof event.toolCallId === 'string') {
        out.push({ kind: 'result', id: event.toolCallId, ok: !(isObj(event.result) && event.result.isError === true) })
      } else if (e.type === 'context.undo' && typeof e.count === 'number') {
        // The last `count` things asked were taken back, with what came of them
        const from = out.flatMap((m, i) => (m.kind === 'said' && m.role === 'user' ? [i] : [])).at(-e.count)
        if (from !== undefined) out.length = from
        open = null
      }
    }
    return out.flatMap((e) => (e.kind === 'said' ? said(e.role, e.text.trim(), e.timestamp) : [e]))
  },
  watch: (home) => [{ dir: path.join(home, 'sessions'), names: /(^|[\\/])(state\.json|wire\.jsonl)$/, recursive: true }]
})

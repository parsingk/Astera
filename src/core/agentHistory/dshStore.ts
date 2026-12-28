// DeepSeek Harness conversations (measured, 0.3.0-rc.2): `<home>/sessions/<folder>/<id>/session.v4.jsonl.zstd`, one event a
// line, appended as zstd frames. The first line says what the conversation is; a folder may hold older generations beside
// the newest, which is the one read, and one of a newer DeepSeek is not read at all (its persistence README).
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import type { TranscriptMessage } from '../types'
import type { AgentConversation } from './types'
import { contentText, folderOf, isConversationId, isObj, linesOf, namesIn, oneLine, readOne, twoDown, type HomeStore, type Obj } from './storeFiles'

/** The newest generation this reads (`session.v4.jsonl.zstd`); a conversation whose newest is later is left out. */
const DSH_FORMAT = 4
const GENERATION = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** What a zstd file holds up to a frame half written: the frames before it are whole. Node 22's decoder ends with the first
 *  frame (measured, 22.23.3; Node 24 reads them all), so what it did not take is read again. */
async function unzstd(data: Buffer): Promise<string> {
  const out: Buffer[] = []
  let rest = data
  while (rest.length > 0) {
    const { taken, whole } = await unzstdInto(rest, out)
    if (!whole || taken <= 0) break
    rest = rest.subarray(taken)
  }
  return Buffer.concat(out).toString('utf8')
}

/** Decodes `data` into `out` as far as the decoder goes: how many bytes it took, and whether it ended without a broken frame. */
function unzstdInto(data: Buffer, out: Buffer[]): Promise<{ taken: number; whole: boolean }> {
  return new Promise((resolve) => {
    const z = zlib.createZstdDecompress()
    z.on('data', (c: Buffer) => out.push(c))
    z.on('end', () => resolve({ taken: z.bytesWritten, whole: true }))
    z.on('error', () => resolve({ taken: z.bytesWritten, whole: false }))
    z.end(data)
  })
}

/** The file of a conversation's newest generation, null when there is none or it is of a newer DeepSeek. */
async function newestIn(dir: string): Promise<string | null> {
  let best: { file: string; generation: number } | null = null
  for (const name of await namesIn(dir)) {
    const m = GENERATION.exec(name)
    if (m === null) continue
    const generation = m[1] === undefined ? 0 : Number(m[1])
    if (best === null || generation > best.generation) best = { file: path.join(dir, name), generation }
  }
  return best === null || best.generation > DSH_FORMAT ? null : best.file
}

async function eventsOf(file: string): Promise<Obj[]> {
  const data = await fs.promises.readFile(file)
  return linesOf(file.endsWith('.zstd') ? await unzstd(data) : data.toString('utf8'))
}

const timeOf = (e: Obj): string | undefined => (typeof e.time === 'number' ? new Date(e.time).toISOString() : undefined)

/** The person's words and the model's answers; what DeepSeek puts in itself (its runtime context, a skill catalog) says
 *  where it came from, and a step that only calls a tool has no words. */
function messageIn(e: Obj): TranscriptMessage | null {
  if (!isObj(e.data)) return null
  if (e.type === 'user/message') {
    if (!isObj(e.data.source) || e.data.source.kind !== 'user') return null
    const text = contentText(e.data.content)
    return text ? { role: 'user', text, timestamp: timeOf(e) } : null
  }
  if (e.type === 'assistant/message' && isObj(e.data.message)) {
    const text = contentText(e.data.message.content)
    return text ? { role: 'assistant', text, timestamp: timeOf(e) } : null
  }
  return null
}

/** A conversation of the person's own: a sub-agent's is DeepSeek's, made in one of theirs. */
const isOwn = (head: Obj | undefined): head is Obj =>
  head?.type === 'session' && typeof head.id === 'string' && typeof head.cwd === 'string' && head.cwd !== '' && head.origin !== 'subagent' && !(typeof head.delegationDepth === 'number' && head.delegationDepth > 0) && !(typeof head.version === 'number' && head.version > DSH_FORMAT)

/** Each file's row as it was last read: its title can be anywhere in it, so each is read whole, once for each change. */
const rows = new Map<string, { stamp: string; row: AgentConversation | null }>()

async function rowOf(dir: string, platform: NodeJS.Platform | undefined): Promise<AgentConversation | null> {
  const file = await newestIn(dir)
  if (file === null) return null
  const { size, mtimeMs, mtime } = await fs.promises.stat(file)
  const stamp = `${file}:${size}:${mtimeMs}`
  const known = rows.get(dir)
  if (known?.stamp === stamp) return known.row
  const events = await eventsOf(file)
  const head = events.at(0)
  const asked = events.map(messageIn).find((m) => m?.role === 'user')
  let row: AgentConversation | null = null
  if (isOwn(head) && asked) {
    const titled = events.filter((e) => e.type === 'session/title' && isObj(e.data) && typeof e.data.title === 'string').at(-1)
    const title = isObj(titled?.data) ? oneLine(titled.data.title as string) : ''
    row = { kind: 'deepseek-harness', store: 'dsh', id: head.id as string, title: title || oneLine(asked.text), folder: folderOf(head.cwd as string, platform), updatedAt: mtime.toISOString(), ...(typeof head.createdAt === 'number' ? { createdAt: new Date(head.createdAt).toISOString() } : {}) }
  }
  rows.set(dir, { stamp, row })
  return row
}

export const dshStore: HomeStore = {
  async list(home, o = {}) {
    const all = await Promise.all((await twoDown(path.join(home, 'sessions'))).map((dir) => readOne(`the DeepSeek conversation ${path.basename(dir)}`, o.log, () => rowOf(dir, o.platform))))
    return all.filter((c) => c !== null)
  },
  async messages(home, id, o = {}) {
    if (!isConversationId(id)) return []
    const dir = (await twoDown(path.join(home, 'sessions'))).find((d) => path.basename(d) === id)
    if (dir === undefined) return []
    const events = await readOne(`the DeepSeek conversation ${id}`, o.log, async () => {
      const file = await newestIn(dir)
      return file === null ? null : eventsOf(file)
    })
    return events !== null && isOwn(events.at(0)) ? events.flatMap((e) => messageIn(e) ?? []) : []
  },
  watch: (home) => [{ dir: path.join(home, 'sessions'), names: /(^|[\\/])session(\.v\d+)?\.jsonl(\.zstd)?$/, recursive: true }]
}

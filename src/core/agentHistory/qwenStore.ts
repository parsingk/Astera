// Qwen Code conversations (measured, 0.30.5): `<home>/projects/<folder>/chats/<id>.jsonl`, one record a line, each naming the
// one before it; the title it gives one is beside it in `<id>.title.json`.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { branchOf, contentText, homeStore, isObj, linesOf, namesIn, oneLine, readLines, readOne, said, toolsIn, type Entry, type Obj } from './storeFiles'

/** How much of a conversation the list reads first: its folder is in each record, and what was first asked near the start. */
const HEAD_BYTES = 64 * 1024

/** What a record says to the person or from them, or of a tool. Not what a sub-agent, an extension or Qwen itself put in. */
function entriesIn(r: Obj): Entry[] {
  if (typeof r.agentId === 'string' || r.isSidechain === true || !isObj(r.message)) return []
  const timestamp = typeof r.timestamp === 'string' ? r.timestamp : undefined
  if (r.type === 'assistant') {
    const tools = toolsIn(r.message.parts, timestamp, (p) => (isObj(p.functionCall) ? { id: p.functionCall.id, name: p.functionCall.name, input: p.functionCall.args } : null))
    return [...said('assistant', contentText(r.message.parts), timestamp), ...tools]
  }
  if (r.type === 'tool_result') return isObj(r.toolCallResult) && typeof r.toolCallResult.callId === 'string' ? [{ kind: 'result', id: r.toolCallResult.callId, ok: r.toolCallResult.status === 'success' }] : []
  if (r.type !== 'user' || (r.provenance !== undefined && r.provenance !== 'real_user')) return []
  // With a file put in, what the person wrote is kept apart
  const typed = isObj(r.systemPayload) && typeof r.systemPayload.displayText === 'string' ? r.systemPayload.displayText.trim() : ''
  return said('user', typed || contentText(r.message.parts), timestamp)
}

const firstAsked = (records: readonly Obj[]): string | undefined => {
  for (const r of records) for (const e of entriesIn(r)) if (e.kind === 'said' && e.role === 'user') return e.text
  return undefined
}

/** Its folder and what was first asked, from as much of its start as they take: a picture or a file put in with the first
 *  words is on their line. */
async function headOf(file: string): Promise<{ folder?: string; asked?: string; mtime: Date }> {
  const f = await fs.promises.open(file, 'r')
  try {
    const { size, mtime } = await f.stat()
    for (let n = HEAD_BYTES; ; n *= 8) {
      const { bytesRead, buffer } = await f.read(Buffer.alloc(Math.min(size, n)), 0, undefined, 0)
      const records = linesOf(buffer.toString('utf8', 0, bytesRead))
      const folder = records.find((r) => typeof r.cwd === 'string' && r.cwd !== '')?.cwd as string | undefined
      const asked = firstAsked(records)
      if ((folder !== undefined && asked !== undefined) || n >= size) return { folder, asked, mtime }
    }
  } finally {
    await f.close()
  }
}

async function chatFiles(home: string): Promise<string[]> {
  const projects = path.join(home, 'projects')
  const all = await Promise.all(
    (await namesIn(projects)).map(async (p) => {
      const chats = path.join(projects, p, 'chats')
      return (await fs.promises.readdir(chats).catch(() => [])).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(chats, n))
    })
  )
  return all.flat()
}

export const qwenStore = homeStore({
  async list(home, o = {}) {
    const all = await Promise.all(
      (await chatFiles(home)).map((file) => {
        const id = path.basename(file, '.jsonl')
        return readOne(`the Qwen conversation ${id}`, o.log, async () => {
          const { folder, asked, mtime } = await headOf(file)
          if (folder === undefined || asked === undefined) return null
          const named: unknown = await fs.promises
            .readFile(path.join(path.dirname(file), `${id}.title.json`), 'utf8')
            .then((text) => JSON.parse(text) as unknown)
            .catch(() => null)
          const title = isObj(named) && typeof named.displayName === 'string' ? oneLine(named.displayName) : ''
          return { kind: 'qwen' as const, store: 'qwen' as const, id, title: title || oneLine(asked) || id, folder, updatedAt: mtime.toISOString() }
        })
      })
    )
    return all.filter((c) => c !== null)
  },
  fileOf: async (home, id) => (await chatFiles(home)).find((f) => path.basename(f, '.jsonl') === id) ?? null,
  entries: async (file) => branchOf(await readLines(file), 'uuid', 'parentUuid').flatMap(entriesIn),
  watch: (home) => [{ dir: path.join(home, 'projects'), names: /[\\/]chats[\\/][^\\/]+\.(jsonl|title\.json)$/, recursive: true }]
})

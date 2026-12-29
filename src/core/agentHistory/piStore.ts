// Pi conversations (measured, 1.10.0): `<home>/sessions/<folder>/<time>_<id>.jsonl`. The first line says what it is; each
// entry after it names the one before it, and a name a person gave it is an entry too.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { AgentConversation } from './types'
import { branchOf, contentText, homeStore, isObj, linesOf, oneLine, readLines, readOne, said, toolsIn, twoDown, type Entry, type Obj } from './storeFiles'

function entriesIn(e: Obj): Entry[] {
  if (e.type !== 'message' || !isObj(e.message)) return []
  const { role, content, toolCallId, isError } = e.message
  if (role === 'toolResult') return typeof toolCallId === 'string' ? [{ kind: 'result', id: toolCallId, ok: isError !== true }] : []
  if (role !== 'user' && role !== 'assistant') return []
  const timestamp = typeof e.timestamp === 'string' ? e.timestamp : undefined
  return [...said(role, contentText(content), timestamp), ...toolsIn(content, timestamp, (p) => (p.type === 'toolCall' ? { id: p.id, name: p.name, input: p.arguments } : null))]
}

/** Each file's row as it was last read: a name can be anywhere in a file, so each is read whole, once for each change. */
const rows = new Map<string, { stamp: string; row: AgentConversation | null }>()

async function rowOf(file: string): Promise<AgentConversation | null> {
  const { size, mtimeMs, mtime } = await fs.promises.stat(file)
  const stamp = `${size}:${mtimeMs}`
  const known = rows.get(file)
  if (known?.stamp === stamp) return known.row
  const entries = linesOf(await fs.promises.readFile(file, 'utf8'))
  const head = entries.at(0)
  const asked = entries.flatMap(entriesIn).find((e) => e.kind === 'said' && e.role === 'user')
  let row: AgentConversation | null = null
  if (head?.type === 'session' && typeof head.id === 'string' && typeof head.cwd === 'string' && head.cwd !== '' && asked?.kind === 'said') {
    const name = entries.filter((e) => e.type === 'session_info').at(-1)?.name
    row = { kind: 'pi', store: 'pi', id: head.id, title: (typeof name === 'string' && oneLine(name)) || oneLine(asked.text), folder: head.cwd, updatedAt: mtime.toISOString() }
  }
  rows.set(file, { stamp, row })
  return row
}

const files = async (home: string): Promise<string[]> => (await twoDown(path.join(home, 'sessions'))).filter((f) => f.endsWith('.jsonl'))

export const piStore = homeStore({
  async list(home, o = {}) {
    const all = await Promise.all((await files(home)).map((file) => readOne(`the Pi conversation ${path.basename(file)}`, o.log, () => rowOf(file))))
    return all.filter((c) => c !== null)
  },
  fileOf: async (home, id) => (await files(home)).find((f) => f.endsWith(`_${id}.jsonl`)) ?? null,
  entries: async (file) => branchOf(await readLines(file), 'id', 'parentId').flatMap(entriesIn),
  watch: (home) => [{ dir: path.join(home, 'sessions'), names: /\.jsonl$/, recursive: true }]
})

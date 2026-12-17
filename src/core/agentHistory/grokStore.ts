// Grok Build conversations. 1.x (measured, 1.0.112): `<home>/sessions/<folder>/<id>/` with summary.json and updates.jsonl.
// 2.x (2.0.21) keeps its own beside it: `<home>/agent-host/sessions/<id>/` with meta.json and session.sqlite, where each
// message is a blob named by its hash and the newest root lists them. Neither opens the other's.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { TranscriptMessage } from '../types'
import type { AgentConversation } from './types'
import { withDbSnapshot } from './snapshot'
import { contentText, folderOf, isConversationId, isObj, namesIn, oneLine, readLines, readOne, twoDown, type HomeStore, type Log, type StoreOptions } from './storeFiles'

const V1 = 'sessions'
const V2 = path.join('agent-host', 'sessions')
/** The hash of nothing: the root of a 2.x conversation nothing was asked in. */
const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

async function listV1(home: string, o: StoreOptions): Promise<AgentConversation[]> {
  const all = await Promise.all(
    (await twoDown(path.join(home, V1))).map((dir) =>
      readOne(`the Grok conversation ${path.basename(dir)}`, o.log, async () => {
        const s: unknown = JSON.parse(await fs.promises.readFile(path.join(dir, 'summary.json'), 'utf8'))
        if (!isObj(s) || !isObj(s.info) || typeof s.info.cwd !== 'string' || s.info.cwd === '' || s.num_messages === 0) return null
        const id = path.basename(dir)
        const title = [s.generated_title, s.session_summary].map((t) => (typeof t === 'string' ? oneLine(t) : '')).find((t) => t !== '')
        return { kind: 'grok' as const, store: 'grok-v1' as const, id, title: title ?? id, folder: folderOf(s.info.cwd, o.platform), updatedAt: new Date(String(s.updated_at)).toISOString() }
      })
    )
  )
  return all.filter((c) => c !== null)
}

async function listV2(home: string, o: StoreOptions): Promise<AgentConversation[]> {
  const all = await Promise.all(
    (await namesIn(path.join(home, V2))).map((id) =>
      readOne(`the Grok conversation ${id}`, o.log, async () => {
        const m: unknown = JSON.parse(await fs.promises.readFile(path.join(home, V2, id, 'meta.json'), 'utf8'))
        if (!isObj(m) || m.isArchived === true || m.latestRootBlobIdHex === EMPTY_ROOT || typeof m.updatedAtMs !== 'number') return null
        const folder: unknown = Array.isArray(m.workspacePaths) ? m.workspacePaths[0] : undefined
        if (typeof folder !== 'string' || folder === '') return null
        return { kind: 'grok' as const, store: 'grok-v2' as const, id, title: (typeof m.title === 'string' && oneLine(m.title)) || id, folder: folderOf(folder, o.platform), updatedAt: new Date(m.updatedAtMs).toISOString() }
      })
    )
  )
  return all.filter((c) => c !== null)
}

async function messagesV1(dir: string, log?: Log): Promise<TranscriptMessage[]> {
  const out: TranscriptMessage[] = []
  let open: TranscriptMessage | undefined
  for (const e of await readLines(path.join(dir, 'updates.jsonl'), log)) {
    const u = isObj(e.params) && isObj(e.params.update) ? e.params.update : {}
    const role = u.sessionUpdate === 'user_message_chunk' ? 'user' : u.sessionUpdate === 'agent_message_chunk' ? 'assistant' : null
    if (role === null || !isObj(u.content) || typeof u.content.text !== 'string') {
      open = undefined
      continue
    }
    // The pieces of one message follow each other
    if (open?.role === role) open.text += u.content.text
    else {
      open = { role, text: u.content.text, timestamp: typeof e.timestamp_us === 'number' ? new Date(e.timestamp_us / 1000).toISOString() : undefined }
      out.push(open)
    }
  }
  return out.map((m) => ({ ...m, text: m.text.trim() })).filter((m) => m.text !== '')
}

/** The values of field 1 of a protobuf message, as hex: the messages of a root, in order. */
function hashesIn(root: Uint8Array): string[] {
  const out: string[] = []
  let i = 0
  const varint = (): number => {
    let n = 0
    for (let unit = 1; i < root.length; unit *= 128) {
      const b = root[i++]
      n += (b & 127) * unit
      if (b < 128) return n
    }
    return n
  }
  while (i < root.length) {
    const tag = varint()
    const wire = tag % 8
    if (wire === 0) varint()
    else if (wire === 1) i += 8
    else if (wire === 5) i += 4
    else if (wire === 2) {
      const size = varint()
      if (tag >> 3 === 1) out.push(Buffer.from(root.subarray(i, i + size)).toString('hex'))
      i += size
    } else break // not a message this reader knows
  }
  return out
}

function messagesV2(db: DatabaseSync, root: string): TranscriptMessage[] {
  const blob = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
  const read = (hash: string): Uint8Array => {
    const v = (blob.get(`agentKv:blob:${hash}`) as { value?: unknown } | undefined)?.value
    return v instanceof Uint8Array ? v : Buffer.from(typeof v === 'string' ? v : '', 'utf8')
  }
  return hashesIn(read(root)).flatMap((hash): TranscriptMessage[] => {
    let m: unknown
    try {
      m = JSON.parse(Buffer.from(read(hash)).toString('utf8'))
    } catch {
      return [] // not a message
    }
    if (!isObj(m)) return []
    const text = contentText(m.content)
    if (m.role === 'assistant') return text ? [{ role: 'assistant', text }] : []
    // What the person asked is marked; what Grok puts in for them (the machine, the folder) is not
    const asked = m.role === 'user' ? /<user_query>([\s\S]*?)<\/user_query>/.exec(text)?.[1].trim() : undefined
    return asked ? [{ role: 'user', text: asked }] : []
  })
}

export const grokStore: HomeStore = {
  list: async (home, o = {}) => [...(await listV1(home, o)), ...(await listV2(home, o))],
  async messages(home, id, o = {}) {
    if (!isConversationId(id)) return []
    const v2 = path.join(home, V2, id)
    const meta = await readOne(`the Grok conversation ${id}`, o.log, async () => JSON.parse(await fs.promises.readFile(path.join(v2, 'meta.json'), 'utf8')) as unknown)
    if (isObj(meta)) {
      const root = meta.latestRootBlobIdHex
      return typeof root === 'string' ? ((await withDbSnapshot(path.join(v2, 'session.sqlite'), (db) => messagesV2(db, root), { log: o.log })) ?? []) : []
    }
    const dir = (await twoDown(path.join(home, V1))).find((d) => path.basename(d) === id)
    return dir === undefined ? [] : messagesV1(dir, o.log)
  },
  watch: (home) => [
    { dir: path.join(home, V1), names: /(^|[\\/])(summary\.json|updates\.jsonl)$/, recursive: true },
    { dir: path.join(home, V2), names: /(^|[\\/])meta\.json$/, recursive: true }
  ]
}

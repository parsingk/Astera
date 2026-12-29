// Grok Build conversations. 1.x (measured, 1.0.112): `<home>/sessions/<folder>/<id>/` with summary.json and updates.jsonl.
// 2.x (2.0.21) keeps its own beside it: `<home>/agent-host/sessions/<id>/` with meta.json and session.sqlite, where each
// message is a blob named by its hash and the newest root lists them. Neither opens the other's.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AgentConversation } from './types'
import { withDbSnapshot } from './snapshot'
import { contentText, folderOf, homeStore, isObj, namesIn, oneLine, readLines, readOne, said, toolsIn, twoDown, type Entry, type StoreOptions } from './storeFiles'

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

async function entriesV1(file: string): Promise<Entry[]> {
  const out: Entry[] = []
  let open: Extract<Entry, { kind: 'said' }> | undefined
  for (const e of await readLines(file)) {
    const u = isObj(e.params) && isObj(e.params.update) ? e.params.update : {}
    const timestamp = typeof e.timestamp_us === 'number' ? new Date(e.timestamp_us / 1000).toISOString() : undefined
    const role = u.sessionUpdate === 'user_message_chunk' ? 'user' : u.sessionUpdate === 'agent_message_chunk' ? 'assistant' : null
    if (role === null || !isObj(u.content) || typeof u.content.text !== 'string') {
      open = undefined
      if (typeof u.toolCallId !== 'string') continue
      // Titled by its tool's name when it is called, and by what it does after
      if (u.sessionUpdate === 'tool_call' && typeof u.title === 'string') out.push({ kind: 'tool', id: u.toolCallId, name: u.title, input: u.rawInput, timestamp })
      else if (u.sessionUpdate === 'tool_call_update' && (u.status === 'completed' || u.status === 'failed')) out.push({ kind: 'result', id: u.toolCallId, ok: u.status === 'completed' })
      continue
    }
    // The pieces of one message follow each other
    if (open?.role === role) open.text += u.content.text
    else {
      open = { kind: 'said', role, text: u.content.text, timestamp }
      out.push(open)
    }
  }
  return out.flatMap((e) => (e.kind === 'said' ? said(e.role, e.text.trim(), e.timestamp) : [e]))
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

/** How a tool came out, which only the digest Grok keeps for itself says. */
function resultIn(m: Record<string, unknown>): Entry[] {
  const cursor = isObj(m.providerOptions) && isObj(m.providerOptions.cursor) ? m.providerOptions.cursor : {}
  const digest = isObj(cursor.highLevelToolCallResult) ? cursor.highLevelToolCallResult.outputDigest : undefined
  return isObj(digest) && typeof m.id === 'string' ? [{ kind: 'result', id: m.id, ok: 'success' in digest }] : []
}

function entriesV2(db: DatabaseSync, root: string): Entry[] {
  const blob = db.prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
  const read = (hash: string): Uint8Array => {
    const v = (blob.get(`agentKv:blob:${hash}`) as { value?: unknown } | undefined)?.value
    return v instanceof Uint8Array ? v : Buffer.from(typeof v === 'string' ? v : '', 'utf8')
  }
  return hashesIn(read(root)).flatMap((hash): Entry[] => {
    let m: unknown
    try {
      m = JSON.parse(Buffer.from(read(hash)).toString('utf8'))
    } catch {
      return [] // not a message
    }
    if (!isObj(m)) return []
    if (m.role === 'tool') return resultIn(m)
    const text = contentText(m.content)
    if (m.role === 'assistant') return [...said('assistant', text), ...toolsIn(m.content, undefined, (p) => (p.type === 'tool-call' ? { id: p.toolCallId, name: p.toolName, input: p.args } : null))]
    // What the person asked is marked; what Grok puts in for them (the machine, the folder) is not
    const asked = m.role === 'user' ? /<user_query>([\s\S]*?)<\/user_query>/.exec(text)?.[1].trim() : undefined
    return said('user', asked ?? '')
  })
}

export const grokStore = homeStore({
  list: async (home, o = {}) => [...(await listV1(home, o)), ...(await listV2(home, o))],
  async fileOf(home, id) {
    // It names the newest root, and the messages under one never change
    const meta = path.join(home, V2, id, 'meta.json')
    if (await fs.promises.stat(meta).catch(() => null)) return meta
    const dir = (await twoDown(path.join(home, V1))).find((d) => path.basename(d) === id)
    return dir === undefined ? null : path.join(dir, 'updates.jsonl')
  },
  async entries(file) {
    if (path.basename(file) !== 'meta.json') return entriesV1(file)
    const meta: unknown = JSON.parse(await fs.promises.readFile(file, 'utf8'))
    const root = isObj(meta) ? meta.latestRootBlobIdHex : undefined
    return typeof root === 'string' ? ((await withDbSnapshot(path.join(path.dirname(file), 'session.sqlite'), (db) => entriesV2(db, root), { strict: true })) ?? []) : []
  },
  watch: (home) => [
    { dir: path.join(home, V1), names: /(^|[\\/])(summary\.json|updates\.jsonl)$/, recursive: true },
    { dir: path.join(home, V2), names: /(^|[\\/])meta\.json$/, recursive: true }
  ]
})

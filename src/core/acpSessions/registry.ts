// The ACP session registry: <profile>/acp-sessions/registry.json as { schemaVersion: 1, sessions: [...] }, plus the
// stable local runtime id. Written by the Host alone; a record's unknown fields are carried through untouched.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { HandshakeFacts } from '../acp/handshake'
import type { AcpConfigOption } from '../acp/connection'
import { profilePaths } from '../profile/paths'
import { renameRetrying } from '../renameRetry'
import { keepDamaged, readStoreFile, StoreUnread } from '../storeFile'
import { oneAtATime, writeThroughTmp } from '../accounts/fileQueue'
import type { AcpLifecycle } from './lifecycle'

/** `command`/`args` are the registration's own, never the resolved spawn values (a Windows shim would read as changed). */
export interface AcpBinding {
  instanceId: string
  command: string
  args: string[]
  agentName: string | null
  agentVersion: string | null
  runtimeId: string
  cwd: string
  providerSessionId: string | null
}

export interface AcpSessionRecord {
  schemaVersion: 1
  id: string
  title: string | null
  cwd: string
  agent: { id: string; instanceId: string; name: string; adapter: 'acp' }
  binding: AcpBinding
  lifecycle: AcpLifecycle
  generation: number
  capabilities: HandshakeFacts | null
  configOptions: AcpConfigOption[]
  unattended?: 'hold' | 'deny-after-60s'
  startedBy?: 'agent'
  createdBy?: string
  restartOf?: string
  uncertain?: true
  journalIncomplete?: true
  exitObserved?: boolean
  createdAt: string
  updatedAt: string
}

const registryFile = (profileDir: string) => path.join(profilePaths(profileDir).acpSessions, 'registry.json')

const hasId = (s: unknown): s is AcpSessionRecord => s !== null && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string'

async function readRegistryFile(file: string): Promise<AcpSessionRecord[]> {
  const r = await readStoreFile(file)
  if (r.kind === 'missing') return []
  if (r.kind === 'unreadable') throw new StoreUnread(file, r.error)
  try {
    const sessions = (JSON.parse(r.text) as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) throw new Error('no sessions list')
    const kept = sessions.filter(hasId)
    if (kept.length !== sessions.length) await keepDamaged(file, r.text) // an entry dropped is data kept, not lost
    return kept
  } catch {
    await keepDamaged(file, r.text)
    return []
  }
}

async function writeRegistryFile(file: string, records: readonly AcpSessionRecord[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await writeThroughTmp(file, JSON.stringify({ schemaVersion: 1, sessions: records }, null, 2))
}

/** The records; a missing file is empty, a damaged one (or an entry without an id) is kept as .bak (UA-20). A file that
 *  could not be read at all throws StoreUnread: nothing read, nothing healed. */
export async function readAcpRegistry(profileDir: string): Promise<AcpSessionRecord[]> {
  return readRegistryFile(registryFile(profileDir))
}

export async function writeAcpRegistry(profileDir: string, records: readonly AcpSessionRecord[]): Promise<void> {
  const file = registryFile(profileDir)
  await oneAtATime(file, () => writeRegistryFile(file, records))
}

/** Read, change and write inside the file's one queue, so two callers' changes both land. `fn` returns the new list. */
export async function updateAcpRegistry(
  profileDir: string,
  fn: (records: AcpSessionRecord[]) => AcpSessionRecord[] | Promise<AcpSessionRecord[]>
): Promise<AcpSessionRecord[]> {
  const file = registryFile(profileDir)
  let out: AcpSessionRecord[] = []
  await oneAtATime(file, async () => {
    out = await fn(await readRegistryFile(file))
    await writeRegistryFile(file, out)
  })
  return out
}

const RUNTIME_ID = /^loc_[0-9a-f]{16}$/

/** The stable identity of this machine's local runtime: made once, never changed when a remote is set up. Made through
 *  a temp file and a link, so a reader never sees a partial id. A missing or corrupt id is replaced (the corrupt text is
 *  kept) and said once, because records bound to the old id will read as another runtime. */
export async function localRuntimeId(profileDir: string): Promise<string> {
  const dirPath = profilePaths(profileDir).acpSessions
  const file = path.join(dirPath, 'runtime-id')
  const read = async (): Promise<{ id: string | null; text: string | null }> => {
    const r = await readStoreFile(file)
    if (r.kind === 'unreadable') throw new StoreUnread(file, r.error)
    if (r.kind === 'missing') return { id: null, text: null }
    return { id: RUNTIME_ID.test(r.text.trim()) ? r.text.trim() : null, text: r.text }
  }
  const first = await read()
  if (first.id) return first.id
  await fs.mkdir(dirPath, { recursive: true })
  const id = `loc_${randomBytes(8).toString('hex')}`
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, id, 'utf8')
  try {
    if (first.text !== null) {
      await keepDamaged(file, first.text)
      await renameRetrying(tmp, file)
      console.warn(`[acp-sessions] ${file} was damaged; a new local runtime id ${id} replaces it`)
      return id
    }
    try {
      await fs.link(tmp, file)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const won = await read() // a concurrent maker's complete file
      if (won.id) return won.id
      throw e
    }
    const hadRecords = await readStoreFile(registryFile(profileDir))
    if (hadRecords.kind !== 'missing') console.warn(`[acp-sessions] the local runtime id was missing; ${id} is new, so earlier sessions read as another runtime`)
    return id
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

export function newAcpSessionId(): string {
  return `acp_${randomBytes(6).toString('hex')}`
}

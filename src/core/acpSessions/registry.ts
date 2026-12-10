// The ACP session registry: <profile>/acp-sessions/registry.json as { schemaVersion: 1, sessions: [...] }, plus the
// stable local runtime id. Written by the Host alone; a record's unknown fields are carried through untouched.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { HandshakeFacts } from '../acp/handshake'
import type { AcpConfigOption } from '../acp/connection'
import { profilePaths } from '../profile/paths'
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

/** The records; a missing file is empty, a damaged one is kept as .bak and reads as empty (UA-20). A file that could
 *  not be read at all throws StoreUnread: nothing read, nothing healed. */
export async function readAcpRegistry(profileDir: string): Promise<AcpSessionRecord[]> {
  const file = registryFile(profileDir)
  const r = await readStoreFile(file)
  if (r.kind === 'missing') return []
  if (r.kind === 'unreadable') throw new StoreUnread(file, r.error)
  try {
    const parsed: unknown = JSON.parse(r.text)
    const sessions = (parsed as { sessions?: unknown } | null)?.sessions
    if (!Array.isArray(sessions)) throw new Error('no sessions list')
    return sessions.filter((s): s is AcpSessionRecord => s !== null && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string')
  } catch {
    await keepDamaged(file, r.text)
    return []
  }
}

export async function writeAcpRegistry(profileDir: string, records: readonly AcpSessionRecord[]): Promise<void> {
  const file = registryFile(profileDir)
  await oneAtATime(file, async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await writeThroughTmp(file, JSON.stringify({ schemaVersion: 1, sessions: records }, null, 2))
  })
}

const RUNTIME_ID = /^loc_[0-9a-f]{16}$/

/** The stable identity of this machine's local runtime: made once, never changed when a remote is set up. */
export async function localRuntimeId(profileDir: string): Promise<string> {
  const file = path.join(profilePaths(profileDir).acpSessions, 'runtime-id')
  const read = async (): Promise<string | null> => {
    const r = await readStoreFile(file)
    if (r.kind === 'text' && RUNTIME_ID.test(r.text.trim())) return r.text.trim()
    return null
  }
  const have = await read()
  if (have) return have
  await fs.mkdir(path.dirname(file), { recursive: true })
  const id = `loc_${randomBytes(8).toString('hex')}`
  try {
    await fs.writeFile(file, id, { encoding: 'utf8', flag: 'wx' })
    return id
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    const won = await read()
    if (won) return won
    await fs.writeFile(file, id, 'utf8') // a damaged file: make it again
    return id
  }
}

export function newAcpSessionId(): string {
  return `acp_${randomBytes(6).toString('hex')}`
}

// The ACP session registry: <profile>/acp-sessions/registry.json as { schemaVersion: 1, sessions: [...] }, plus the
// stable local runtime id. Written by the Host alone; a record's unknown fields are carried through untouched.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { HandshakeFacts } from '../acp/handshake'
import type { AcpConfigOption } from '../acp/connection'
import { profilePaths } from '../profile/paths'
import { renameRetrying } from '../renameRetry'
import { hasKeptCopy, keepDamaged, readStoreFile, StoreUnread } from '../storeFile'
import { oneAtATime, writeThroughTmp } from '../accounts/fileQueue'
import { storedOptions } from './envelope'
import type { AcpLifecycle } from './lifecycle'
import type { NotedThread } from '../slack/threadNote'
import type { ModelBinding } from '../modelProfiles/types'
import type { ModelUsageTotal } from '../modelProfiles/usage'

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
  /** The name a person gave the session (release step 7, `agent-rename`), as agentTerminals/registry.ts agentSessionTitle
   *  leaves it; absent for none. `title` stays the one it was started with. */
  customTitle?: string
  cwd: string
  agent: { id: string; instanceId: string; name: string; adapter: 'acp' }
  binding: AcpBinding
  lifecycle: AcpLifecycle
  generation: number
  capabilities: HandshakeFacts | null
  /** As the agent offered them while it runs: they are set by these values. In the file they are redacted (`storedOptions`),
   *  since an agent may name a secret of its environment there, and a resume takes them from the agent again. */
  configOptions: AcpConfigOption[]
  unattended?: 'hold' | 'deny-after-60s'
  startedBy?: 'agent'
  createdBy?: string
  /** The session posts its progress to Slack (release step 5), and the thread it owns there, once it has one. */
  slack?: boolean
  slackThread?: NotedThread | null
  /** The session's own choice of running without permission checks (release step 5, Task 7a: the start form's box): its
   *  requests within a turn are answered allow_once at once (true) or put to a card (false). Absent, Astera's permission
   *  mode is read at each request. */
  bypass?: boolean
  /** The model profile an OpenCode chat was started on (model profiles design 3.10), as it was then; absent for one started
   *  on OpenCode's own settings. Beside `binding`, never in it: bindingMismatch compares that one. */
  modelBinding?: ModelBinding
  /** What an OpenCode chat's turns reported of their usage, by model (model profiles design 3.9): each turn's prompt result
   *  added under its binding, else under the model it ran on. Absent until a turn reported any, and for every other agent. */
  usage?: ModelUsageTotal[]
  /** When it was last started: its create, then each native resume that opened it (design 3.5: a new session on its
   *  conversation is compared against the one started last). Absent in a record from before it; `createdAt` stands for it
   *  then. */
  startedAt?: string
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
    if (kept.length !== sessions.length) await keepOnce(file, r.text) // an entry dropped is data kept, not lost
    return kept
  } catch {
    await keepOnce(file, r.text)
    return []
  }
}

/** Keeps the text as a .bak unless an identical copy is already there, so repeated reads leave one. */
async function keepOnce(file: string, text: string): Promise<void> {
  if (!(await hasKeptCopy(file, text))) await keepDamaged(file, text)
}

async function writeRegistryFile(file: string, records: readonly AcpSessionRecord[]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const sessions = records.map((r) => ({ ...r, configOptions: storedOptions(r.configOptions) }))
  await writeThroughTmp(file, JSON.stringify({ schemaVersion: 1, sessions }, null, 2))
}

/** Whether a record read from the file holds options as the agent offered them, which versions up to 1.5.11 wrote. */
export const optionsUnredacted = (r: AcpSessionRecord): boolean => JSON.stringify(storedOptions(r.configOptions)) !== JSON.stringify(r.configOptions)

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
  try {
    await fs.writeFile(tmp, id, 'utf8')
    if (first.text !== null) {
      await keepDamaged(file, first.text)
      await renameRetrying(tmp, file)
      console.warn(`[acp-sessions] ${file} was damaged; a new local runtime id ${id} replaces it`)
      return id
    }
    let made: boolean
    try {
      await fs.link(tmp, file)
      made = true
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EEXIST') {
        made = false
      } else if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'ENOSYS') {
        // no hard links here (exFAT, FAT32, some shares): create the file itself, exclusively
        try {
          await fs.writeFile(file, id, { encoding: 'utf8', flag: 'wx' })
          made = true
        } catch (e2) {
          if ((e2 as NodeJS.ErrnoException).code !== 'EEXIST') throw e2
          made = false
        }
      } else throw e
    }
    if (!made) {
      // another maker's file: its content may still be arriving, so read again a few times before judging it
      for (let i = 0; i < 5; i++) {
        const won = await read()
        if (won.id) return won.id
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`${file} exists but holds no local runtime id`)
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

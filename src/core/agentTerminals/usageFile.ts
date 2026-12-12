// <profile>/agent-terminals/usage.json: Antigravity's last quota per registration (S5c ruling R1). The Host writes it, one
// change at a time, through a temp file and a rename; main reads it on request. A missing, unreadable or damaged file
// reads as empty, and the next record replaces it.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { oneAtATime, writeThroughTmp } from '../accounts/fileQueue'
import { profilePaths } from '../profile/paths'
import { agentUsageStoreOf, type AgentUsageRecord, type AgentUsageStore } from './usage'

export const agentUsageFile = (profileDir: string): string => path.join(profilePaths(profileDir).agentTerminals, 'usage.json')

async function readFile(file: string): Promise<AgentUsageStore> {
  try {
    return agentUsageStoreOf(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch {
    return {}
  }
}

/** The records; never rejects. */
export function readAgentUsage(profileDir: string): Promise<AgentUsageStore> {
  return readFile(agentUsageFile(profileDir))
}

/** Sets one registration's record, keeping the others. */
export async function recordAgentUsage(profileDir: string, agentId: string, rec: AgentUsageRecord): Promise<void> {
  const file = agentUsageFile(profileDir)
  await oneAtATime(file, async () => {
    const store = await readFile(file)
    store[agentId] = rec
    await fs.mkdir(path.dirname(file), { recursive: true })
    await writeThroughTmp(file, JSON.stringify(store, null, 2))
  })
}

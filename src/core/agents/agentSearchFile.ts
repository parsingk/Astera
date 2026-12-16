// agent-search.json: written by main alone, through a temporary file, and read by the Host (design: paths only).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { writeThroughTmp } from '../accounts/fileQueue'
import { parseAgentSearch, type AgentSearchRecord } from './agentSearch'

/** The record in the file; null when the file is missing or damaged. */
export async function readAgentSearch(file: string): Promise<AgentSearchRecord | null> {
  try {
    return parseAgentSearch(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch {
    return null
  }
}

export async function writeAgentSearch(file: string, rec: AgentSearchRecord): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await writeThroughTmp(file, JSON.stringify({ version: 1, searchedAt: rec.searchedAt, programs: rec.programs }, null, 2) + '\n')
}

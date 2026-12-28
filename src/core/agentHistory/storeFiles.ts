// What the file stores of the agents share: folders that may not be there, and one JSON object a line. Nothing is written.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { TranscriptMessage } from '../types'
import type { WatchedFolder } from './sources'
import type { AgentConversation } from './types'

export type Log = (m: string) => void
export interface StoreOptions {
  log?: Log
  platform?: NodeJS.Platform
}

/** The store of an agent whose whole state is one folder (core/agents/homeAgents.ts). */
export interface HomeStore {
  /** Its conversations, [] when there is no store; rejects when the store is there but cannot be read. */
  list(home: string, o?: StoreOptions): Promise<AgentConversation[]>
  /** What the person and the agent said, oldest first; [] for a conversation that is not there. */
  messages(home: string, id: string, o?: StoreOptions): Promise<TranscriptMessage[]>
  /** What to watch for a new list (sources.ts). */
  watch(home: string): WatchedFolder[]
}

export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** An id becomes a file name; anything that is not one is not a conversation. */
export const isConversationId = (id: string): boolean => /^[A-Za-z0-9_-]+$/.test(id)

/** The names in a folder, [] when it is not there. */
export async function namesIn(dir: string): Promise<string[]> {
  try {
    return await fs.promises.readdir(dir)
  } catch (e) {
    if (isMissing(e)) return []
    throw e
  }
}

/** What is in the folders of `root`, [] when it is not there. */
export async function twoDown(root: string): Promise<string[]> {
  const all = await Promise.all((await namesIn(root)).map(async (a) => (await fs.promises.readdir(path.join(root, a)).catch(() => [])).map((b) => path.join(root, a, b))))
  return all.flat()
}

/** A folder as Windows writes it: some agents keep it with slashes there too. */
export const folderOf = (folder: string, platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? folder.replace(/\//g, '\\') : folder)

/** A conversation read by `read`; null, told, for one that cannot be, and untold for one that is not there. */
export async function readOne<T>(what: string, log: Log | undefined, read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read()
  } catch (e) {
    if (!isMissing(e)) log?.(`agent history: could not read ${what}: ${messageOf(e)}`)
    return null
  }
}

/** The objects of a text with one a line. */
export const linesOf = (raw: string): Obj[] =>
  raw.split('\n').flatMap((line) => {
    try {
      const v: unknown = JSON.parse(line)
      return isObj(v) ? [v] : []
    } catch {
      return [] // a blank line, or a last one half written
    }
  })

export const readLines = async (file: string, log?: Log): Promise<Obj[]> => linesOf((await readOne(path.basename(file), log, () => fs.promises.readFile(file, 'utf8'))) ?? '')

/** The text of a message's content: a string, or the `text` parts of a list. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((p): p is Obj & { text: string } => isObj(p) && (p.type === undefined || p.type === 'text') && p.thought !== true && typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim()
}

/** A conversation named by what was first asked in it: one line of at most 80 characters. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line.length <= 80) return line
  // A cut between the two halves of a surrogate pair would leave a broken glyph
  const high = line.charCodeAt(79)
  return `${line.slice(0, high >= 0xd800 && high <= 0xdbff ? 79 : 80)}…`
}

/** The records on the branch the last one is on, oldest first: an agent that lets a person go back keeps what they left. */
export function branchOf(records: readonly Obj[], id: string, parent: string): Obj[] {
  const byId = new Map(records.filter((r) => typeof r[id] === 'string').map((r) => [r[id] as string, r]))
  const out: Obj[] = []
  let at: Obj | undefined = [...byId.values()].at(-1)
  while (at !== undefined) {
    out.push(at)
    byId.delete(at[id] as string) // each once, so a loop ends
    at = typeof at[parent] === 'string' ? byId.get(at[parent] as string) : undefined
  }
  return out.reverse()
}

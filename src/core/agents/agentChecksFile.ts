// agent-checks.json (universal agents Task 3): `{ version: 1, checks: { <ext id>: AgentCheck } }`, written only by the
// Host, through a temporary file, one change at a time. A file that is missing or damaged reads as no records: they are
// a convenience, rebuilt by the next Test, so nothing is kept aside or reported.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { oneAtATime, writeThroughTmp } from '../accounts/fileQueue'
import type { AgentCheck } from './agentChecks'

export interface AgentChecksStore {
  /** The records by registration id; `{}` when the file is missing or damaged. */
  read(): Promise<Record<string, AgentCheck>>
  /** Keeps `c` for `id`; `keep` are the ids still registered, and the records of the others are dropped. */
  record(id: string, c: AgentCheck, keep: readonly string[]): Promise<void>
  clear(id: string): Promise<void>
}

/** An optional field that is absent or a string: what the details view prints is text or nothing. */
const optionalString = (v: unknown): boolean => v === undefined || typeof v === 'string'
const isCheck = (x: unknown): x is AgentCheck => {
  const c = x as Partial<AgentCheck> | null
  return (
    typeof c === 'object' && c !== null && typeof c.at === 'string' && typeof c.ok === 'boolean' && typeof c.kind === 'string' && typeof c.contentHash === 'string' &&
    optionalString(c.code) && optionalString(c.version) && optionalString(c.message)
  )
}

export function createAgentChecksStore(file: string): AgentChecksStore {
  const readNow = async (): Promise<Record<string, AgentCheck>> => {
    let parsed: unknown
    try {
      parsed = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      return {}
    }
    const checks = (parsed as { version?: unknown; checks?: unknown } | null)?.checks
    if ((parsed as { version?: unknown } | null)?.version !== 1 || typeof checks !== 'object' || checks === null || Array.isArray(checks)) return {}
    const out: Record<string, AgentCheck> = {}
    for (const [id, c] of Object.entries(checks)) if (isCheck(c)) out[id] = c
    return out
  }
  const change = (f: (now: Record<string, AgentCheck>) => Record<string, AgentCheck>): Promise<void> =>
    oneAtATime(file, async () => {
      const next = f(await readNow())
      await fs.mkdir(path.dirname(file), { recursive: true })
      await writeThroughTmp(file, JSON.stringify({ version: 1, checks: next }, null, 2) + '\n')
    })
  // A read waits its turn behind the changes asked for before it: a list read right after a secret save's clear reads the
  // file that clear wrote, not the one before it
  const read = async (): Promise<Record<string, AgentCheck>> => {
    let out: Record<string, AgentCheck> = {}
    await oneAtATime(file, async () => {
      out = await readNow()
    })
    return out
  }
  return {
    read,
    record: (id, c, keep) => change((now) => ({ ...Object.fromEntries(Object.entries(now).filter(([k]) => keep.includes(k))), [id]: c })),
    clear: (id) => change((now) => Object.fromEntries(Object.entries(now).filter(([k]) => k !== id)))
  }
}

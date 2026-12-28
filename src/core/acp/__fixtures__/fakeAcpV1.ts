// The test side of fakeAcpV1.mjs (S5 Task 2): a scenario written to a file, the command that runs the fake on it, and
// what the fake recorded. The contract fixture for UA-04..UA-23: no test spawns a real agent.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FAKE = fileURLToPath(new URL('./fakeAcpV1.mjs', import.meta.url))

export interface FakeScenario {
  protocolVersion?: number // default 1
  agentInfo?: { name: string; version: string } // default { name: 'fake-v1', version: '1.0.0' }
  loadSession?: boolean
  sessionCapabilities?: { resume?: boolean; close?: boolean }
  promptCapabilities?: { image?: boolean; embeddedContext?: boolean }
  newSession?: { sessionId?: string; configOptions?: unknown[]; error?: { code: number; message: string } }
  history?: Record<string, unknown>[] // updates replayed by session/load (Task 3)
  loadPermission?: boolean // asks one permission during session/load (Task 3)
  loadError?: { code: number; message: string } // session/load and session/resume answer this error instead (round 3, R10)
  initializeError?: { code: number; message: string } // initialize answers this error instead (round 3 fix round, H2)
  refuseMcp?: { code: number; message: string } // session/new, load and resume answer this error when params.mcpServers is non-empty
  closeError?: { code: number; message: string }
  setConfig?: 'ignored' | { code: number; message: string } // session/set_config_option answers its options unchanged, or this error
  turns: FakeStep[][] // prompt i runs turns[min(i, turns.length - 1)]
}

export type FakeStep =
  | { update: Record<string, unknown> }
  | { splitUtf8: Record<string, unknown>; gapMs?: number }
  | { oversizeChars: number }
  | { raw: string }
  | { sleepMs: number }
  | { permission: { toolCall: Record<string, unknown>; options: unknown[] }; id?: number | string; sessionId?: string; duplicate?: boolean }
  | { request: { method: string; params: unknown } }
  | { respondTwice: true }
  | { promptError: { code: number; message: string } }
  | { waitCancel: true; ignore?: boolean }
  | { exit: number }
  | { stop: string }

let made = 0

/** Writes the scenario into `dir` and answers how to run the fake on it: `process.execPath`, [fakeAcpV1.mjs, <scenario.json>,
 *  <record.jsonl>]. The record file appears with the first message the fake receives. */
export function fakeAgent(s: FakeScenario, dir: string): { command: string; args: string[]; record: string } {
  made++
  const base = path.join(dir, `fake-acp-${process.pid}-${made}`)
  const scenario = `${base}.json`
  const record = `${base}.record.jsonl`
  fs.writeFileSync(scenario, JSON.stringify(s))
  return { command: process.execPath, args: [FAKE, scenario, record], record }
}

/** What the fake recorded so far, oldest first; nothing when it recorded nothing. */
export function recorded(file: string): Array<{ dir: 'in' | 'answer'; msg: Record<string, unknown> }> {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as { dir: 'in' | 'answer'; msg: Record<string, unknown> })
}

// What a Codex terminal asks a permission for, from the line its `PermissionRequest` hook wrote (codexHooks.ts). The
// terminal says only that it asks. The hook runs for every request, and Codex keeps those it cannot show yet in a queue, so
// where one was made while another was left nobody can tell which of them is on the screen: then nothing is said, for a
// person must not read one command and allow another.
import { hookEventAt } from '../hooks/eventTime'
import type { CodexAsking } from './codexTurn'

export interface CodexAsk {
  tool: string
  command: string
  /** Why, in the agent's words. */
  about?: string
}

/** More than a person reads, and far less than a frame to a phone holds. */
export const ASKED_MAX = 20_000

const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
const cut = (s: string): string => (s.length > ASKED_MAX ? `${s.slice(0, ASKED_MAX)}…` : s)

export function codexAskOf(lines: readonly string[], { since, ended }: CodexAsking): CodexAsk | null {
  const asked = lines.flatMap((line) => {
    let p: { hook_event_name?: unknown; tool_name?: unknown; tool_input?: { command?: unknown; description?: unknown } | null } | null
    try {
      p = JSON.parse(line)
    } catch {
      return []
    }
    const at = p?.hook_event_name === 'PermissionRequest' ? hookEventAt(p) : null
    return at !== null && at >= since ? [{ at, of: p! }] : []
  })
  // An answer takes one of those left, and may be to one no hook told of
  let [left, answers] = [0, 0]
  const answeredBy = (at: number): void => {
    for (; ended[answers] <= at; answers++) left = Math.max(0, left - 1)
  }
  let alone: (typeof asked)[number]['of'] | null = null
  for (const { at, of } of asked.sort((a, b) => a.at - b.at)) {
    answeredBy(at)
    alone = left === 0 ? of : null
    left++
  }
  if (alone === null || answers < ended.length) return null
  const { tool_name: tool, tool_input: input } = alone
  if (!text(input?.command)) return null
  return { tool: text(tool) ? tool : 'Bash', command: cut(input.command), ...(text(input.description) ? { about: cut(input.description) } : {}) }
}

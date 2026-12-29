// What a phone's lists say each Job and session is at (Mobile M3a design §4): a Job's from the fold its desktop card is drawn
// from (orchestration/view.ts), a session's from the end of its conversation. A list is read at every event, so these are the
// few values a row shows and not the records they come from.
import type { JobRun } from '../orchestration/types'
import type { JobRow, JobTask } from '../types'

export interface JobGlance {
  /** What works on it now: `claude`, `codex`, or an agent's own name. */
  agent?: string
  /** The Task being worked on. */
  now?: string
  /** What it waits for a person for, the most pressing first. */
  needs?: 'permission' | 'answer' | 'input'
  /** The words of that, where the computer has them. A text, not a name. */
  ask?: string
  checks?: { passed: number; total: number }
  startedAt?: string
  endedAt?: string
}

const ASK_MAX = 500
const LINE_MAX = 120

/** The first `max` units of a text, without half of a letter written in two. */
const cut = (text: string, max: number): string => {
  if (text.length <= max) return text
  const high = text.charCodeAt(max - 1)
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max)
}

/** What works on a Task now: `provider` is there while something does, and stands for another where that has a name. */
const agentOf = (t: JobTask): string | undefined => t.provider && (t.externalReviewer?.name ?? t.externalAgent?.name ?? t.computer?.provider ?? t.provider)

const NEEDS = ['permission', 'answer', 'input'] as const
/** What a Task waits for a person for. A terminal's prompt is known by its kind alone. */
const needsOf = (t: JobTask): { kind: (typeof NEEDS)[number]; ask?: string }[] => {
  const kind = t.needsPerson?.kind
  return [
    ...(t.permissionAsk ? [{ kind: 'permission' as const, ask: t.permissionAsk.question }] : []),
    ...(t.gate ? [{ kind: 'answer' as const, ask: t.gate.question }] : []),
    ...(kind ? [{ kind: kind === 'question' ? ('answer' as const) : kind }] : [])
  ]
}

/** `run` is the Run the row shows: its newest. */
export function jobGlance(row: JobRow, run: Pick<JobRun, 'createdAt' | 'endedAt'> | undefined, o: { namesOnly: boolean }): JobGlance {
  const tasks = (row.children?.[0] ?? row).tasks
  const working = tasks.find((t) => agentOf(t) !== undefined)
  // The Task Astera adds for GitHub has a title nobody wrote
  const at = tasks.find((t) => t.lifecycle === undefined && (agentOf(t) !== undefined || t.status === 'validating'))
  const waits = tasks.flatMap(needsOf)
  const needs = NEEDS.find((k) => waits.some((w) => w.kind === k))
  const ask = o.namesOnly ? undefined : waits.find((w) => w.kind === needs && w.ask)?.ask
  const checks = tasks.flatMap((t) => t.checks ?? []).filter((c) => !c.skipped)
  return {
    ...(working ? { agent: agentOf(working) } : {}),
    ...(at ? { now: at.title } : {}),
    ...(needs ? { needs } : {}),
    ...(ask ? { ask: cut(ask, ASK_MAX) } : {}),
    ...(checks.length > 0 ? { checks: { passed: checks.filter((c) => c.status === 'passed').length, total: checks.length } } : {}),
    ...(run ? { startedAt: run.createdAt } : {}),
    ...(run?.endedAt ? { endedAt: run.endedAt } : {})
  }
}

/** What was said, as one line: its marks of Markdown taken out, and no more of it than a row shows. */
export function lastLine(text: string): string | undefined {
  // The start is all a row has room for; the marks taken out are never most of it
  const line = cut(text, LINE_MAX * 20)
    .replace(/^\s*```.*$/gm, '')
    .replace(/^(?:\s*>)*\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
  if (line === '') return undefined
  return line.length <= LINE_MAX ? line : `${cut(line, LINE_MAX - 1)}…`
}

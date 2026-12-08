// The log of agent tool calls (plugin agent tools design §5): what each agent asked of a plugin, kept by the Host so a
// plugin cannot leave a call out of it, and read by the plugin's panels for their project (the "Agent activity" list).
// One JSON line a call in `<profile>/plugins/agent-calls/<folder>.jsonl`; each append rewrites the file with the last
// AGENT_CALLS_MAX calls of the last AGENT_CALLS_DAYS days, one write at a time per file. A line that does not read is
// skipped. Unlike the plugin audit log this holds what the plugin summarized (a statement's start, a row count): the
// person's own record of what their agents read, removed with the plugin's data.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { comparablePath } from '../../core/files/tree'
import { agentCallsFile } from './pluginData'
import { moveRetrying } from './moves'
import { pluginsRoot } from './registry'
import type { AgentCallEntry, AgentCallLog } from '../../core/plugins/agentCallEntry'

export const AGENT_CALLS_MAX = 200
export const AGENT_CALLS_DAYS = 7
const DAY_MS = 86_400_000
const SUMMARY_MAX = 500

export type { AgentCallEntry } from '../../core/plugins/agentCallEntry'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** One line read back, or null when it is not an entry. */
function entryOf(line: string): AgentCallEntry | null {
  let v: unknown
  try {
    v = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(v) || typeof v.at !== 'number' || typeof v.tool !== 'string' || typeof v.summary !== 'string') return null
  if (v.effect !== 'read' && v.effect !== 'change') return null
  const outcome = v.outcome
  if (outcome !== 'done' && outcome !== 'refused' && outcome !== 'failed' && outcome !== 'not-approved') return null
  return { at: v.at, project: str(v.project), session: str(v.session), agent: str(v.agent), vendor: str(v.vendor), tool: v.tool, effect: v.effect, summary: v.summary, outcome }
}

export function createAgentCallLog(o: { profileDir: string; now(): number }): AgentCallLog {
  const queues = new Map<string, Promise<void>>()
  const fresh = (e: AgentCallEntry): boolean => o.now() - e.at < AGENT_CALLS_DAYS * DAY_MS

  const readAll = async (file: string): Promise<AgentCallEntry[]> => {
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    const out: AgentCallEntry[] = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      const e = entryOf(line)
      if (e !== null) out.push(e)
    }
    return out
  }

  return {
    append(folder, e) {
      const file = agentCallsFile(o.profileDir, folder)
      const entry: AgentCallEntry = { ...e, summary: e.summary.length > SUMMARY_MAX ? `${e.summary.slice(0, SUMMARY_MAX - 1)}…` : e.summary }
      const write = async (): Promise<void> => {
        // A call that ends after its plugin was removed leaves no log behind the removal (final review M12)
        if (!(await fs.stat(path.join(pluginsRoot(o.profileDir), 'installed', folder)).then((s) => s.isDirectory(), () => false))) return
        const kept = [...(await readAll(file)), entry].filter(fresh).slice(-AGENT_CALLS_MAX)
        await fs.mkdir(path.dirname(file), { recursive: true })
        const part = `${file}.part`
        await fs.writeFile(part, kept.map((x) => JSON.stringify(x)).join('\n') + '\n')
        await moveRetrying(part, file)
      }
      const next = (queues.get(file) ?? Promise.resolve()).then(write, write)
      queues.set(file, next.catch(() => {}))
      return next
    },

    async read(folder, project) {
      const file = agentCallsFile(o.profileDir, folder)
      await queues.get(file)
      const want = project === null ? null : comparablePath(project)
      return (await readAll(file))
        .filter(fresh)
        // A call that named no project (the person's own terminal outside one) shows in every project's list (final review M9)
        .filter((e) => want === null || e.project === null || comparablePath(e.project) === want)
        .reverse()
    }
  }
}

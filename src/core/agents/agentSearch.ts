// What main's startup search found for each agent program: paths only, never run. Pure (no node imports) so the
// renderer may import it; the file's reading and writing live in agentSearchFile.ts.

export const SEARCH_PROGRAMS = ['claude', 'codex', 'agy', 'opencode', 'gemini', 'copilot', 'dsh', 'hermes', 'grok', 'kimi', 'qwen', 'pi'] as const
export type SearchProgram = (typeof SEARCH_PROGRAMS)[number]

export interface AgentSearchRecord {
  searchedAt: string
  programs: Record<SearchProgram, string | null>
}

/** The catalog agent id each program belongs to. */
export const PROGRAM_OF_AGENT: Readonly<Record<string, SearchProgram>> = {
  claude: 'claude',
  codex: 'codex',
  'google-antigravity': 'agy',
  opencode: 'opencode',
  'gemini-cli': 'gemini',
  'github-copilot-cli': 'copilot',
  'deepseek-harness': 'dsh',
  'hermes-agent': 'hermes',
  'grok-build': 'grok',
  'kimi-code': 'kimi',
  'qwen-code': 'qwen',
  pi: 'pi'
}

// A regex rather than node:path, so this file stays renderer-safe (a rare path shape reads as not found).
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

/** The record a file holds, or null for a wrong version, a wrong shape or a relative path. */
export function parseAgentSearch(raw: unknown): AgentSearchRecord | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.version !== 1 || typeof r.searchedAt !== 'string') return null
  if (r.programs === null || typeof r.programs !== 'object') return null
  const p = r.programs as Record<string, unknown>
  const programs = {} as Record<SearchProgram, string | null>
  for (const name of SEARCH_PROGRAMS) {
    const v = p[name]
    if (v === null) programs[name] = null
    else if (typeof v === 'string' && ABSOLUTE.test(v)) programs[name] = v
    else return null
  }
  return { searchedAt: r.searchedAt, programs }
}

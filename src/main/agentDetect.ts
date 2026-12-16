// Finds the seven agent programs (the answer is left for the Host in agent-search.json); of those only opencode is
// registered, when nothing registers it yet (S5c): agy is added as an account (agyAccounts.ts). Points a registration of its
// own whose program moved at where it is now. Main's memory of the last
// search; `state` never starts one (R4) but waits for one under way, and `peek` does neither. Never runs an agent:
// `locate` asks the OS where a program is, `exists` checks a file,
// and the only thing written is Astera's own app settings.
import {
  agyDefaultPath, commandExistsOf, detectedCommandOf, withDetectedRegistrations, withRepointedRegistrations, TERMINAL_PRESET_ORDER,
  type AgentDetection, type TerminalPresetKey
} from '../core/agents/detect'
import { SEARCH_PROGRAMS, type AgentSearchRecord, type SearchProgram } from '../core/agents/agentSearch'
import { MAX_EXTERNAL_REVIEWERS, newExternalReviewerId, type ReviewerSettings } from '../core/settings/externalReviewers'

export interface AgentAccountsPort {
  state(): Promise<AgentDetection>
  /** Main's memory as it stands, without waiting for a search under way (ruling R17: the entry gate asks at once whether a
   *  registration's command is there). An absolute command answers by its file; a bare preset name reads as not found until
   *  a search found it. */
  peek(): AgentDetection
  refresh(): Promise<AgentDetection>
}

export interface AgentDetectionDeps {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  locate(program: Exclude<SearchProgram, 'claude' | 'codex'>): Promise<string | null>
  locateNative(cli: 'claude' | 'codex'): Promise<string | null>
  /** Leaves the search's answer for the Host (agent-search.json). */
  writeSearch(rec: AgentSearchRecord): Promise<void>
  exists(file: string): boolean
  /** `change`: one change of the saved list, read and written with no other between; the same list back saves nothing. */
  settings: { get(): ReviewerSettings; change(fn: (s: ReviewerSettings) => ReviewerSettings): Promise<void> }
  newId?: () => string
  now?: () => Date
  log(m: string): void
}

const PROGRAM: Record<TerminalPresetKey, 'agy' | 'opencode'> = { antigravity: 'agy', opencode: 'opencode' }

export function createAgentDetection(d: AgentDetectionDeps): AgentAccountsPort {
  const newId = d.newId ?? newExternalReviewerId
  const now = d.now ?? (() => new Date())
  let presets: AgentDetection['presets'] = { antigravity: { found: false, path: null }, opencode: { found: false, path: null } }
  let searchedAt: string | null = null
  let running: Promise<AgentDetection> | null = null

  const snapshot = (): AgentDetection => {
    const commandExists: Record<string, boolean> = {}
    try {
      for (const r of d.settings.get().reviewers) commandExists[r.id] = commandExistsOf(r, presets, d.exists, d.platform)
    } catch (e) {
      d.log(`agent search: the registrations could not be read (${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? String(e)})`)
    }
    return { presets: { antigravity: { ...presets.antigravity }, opencode: { ...presets.opencode } }, commandExists, searchedAt }
  }

  const search = async (): Promise<AgentDetection> => {
    const found: Partial<Record<TerminalPresetKey, string>> = {}
    const next: AgentDetection['presets'] = { antigravity: { found: false, path: null }, opencode: { found: false, path: null } }
    // All seven lookups start together: each one waits on a shell
    const ask = async (program: SearchProgram): Promise<string | null> => {
      try {
        return program === 'claude' || program === 'codex' ? await d.locateNative(program) : await d.locate(program)
      } catch (e) {
        d.log(`agent search: ${program} failed: ${String(e)}`)
        return null
      }
    }
    const answers = await Promise.all(SEARCH_PROGRAMS.map(ask))
    const programs = {} as Record<SearchProgram, string | null>
    SEARCH_PROGRAMS.forEach((program, i) => {
      const located = answers[i]
      if (program === 'claude' || program === 'codex') { programs[program] = located; return }
      let command = detectedCommandOf(located, d.platform, d.exists)
      if (command === null && program === 'agy') {
        const fallback = agyDefaultPath(d.platform, d.env)
        if (fallback !== null && d.exists(fallback)) command = fallback
      }
      programs[program] = command
    })
    for (const key of TERMINAL_PRESET_ORDER) {
      const command = programs[PROGRAM[key]]
      if (command !== null) { found[key] = command; next[key] = { found: true, path: command } }
    }
    presets = next
    searchedAt = now().toISOString()
    try {
      const lines: string[] = []
      await d.settings.change((before) => {
        // A registration of its own whose program moved follows it first; then a preset with none gets one
        const moved = withRepointedRegistrations(before, found, d.exists, d.platform)
        const after = withDetectedRegistrations(moved.settings, found, newId)
        for (const m of moved.repointed) lines.push(`${m.name} (${m.id}) moved: ${m.from} -> ${m.to}`)
        if (after === moved.settings && before.reviewers.length >= MAX_EXTERNAL_REVIEWERS && found.opencode !== undefined)
          lines.push(`found a program but there are already ${MAX_EXTERNAL_REVIEWERS} registrations, none added`)
        return after
      })
      for (const line of lines) d.log(`agent search: ${line}`)
    } catch (e) {
      d.log(`agent search: the registrations could not be saved (${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? String(e)})`)
    }
    try {
      await d.writeSearch({ searchedAt, programs })
    } catch (e) {
      d.log(`agent search: agent-search.json could not be written (${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? String(e)})`)
    }
    return snapshot()
  }

  const refresh = (): Promise<AgentDetection> => {
    if (running === null) {
      running = search().finally(() => { running = null })
    }
    return running
  }

  return {
    refresh,
    async state() {
      if (running !== null) await running.catch(() => undefined)
      return snapshot()
    },
    peek: snapshot
  }
}

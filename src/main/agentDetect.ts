// Finds an installed agy and opencode, points a registration of its own whose program moved at where it is now, and
// registers each preset that has no registration (S5c). Main's memory of the last
// search; `state` never starts one (R4). Never runs an agent: `locate` asks the OS where a program is, `exists` checks a file,
// and the only thing written is Astera's own app settings.
import {
  agyDefaultPath, commandExistsOf, detectedCommandOf, withDetectedRegistrations, withRepointedRegistrations, TERMINAL_PRESET_ORDER,
  type AgentDetection, type TerminalPresetKey
} from '../core/agents/detect'
import { MAX_EXTERNAL_REVIEWERS, newExternalReviewerId, type ReviewerSettings } from '../core/settings/externalReviewers'

export interface AgentAccountsPort {
  state(): Promise<AgentDetection>
  refresh(): Promise<AgentDetection>
}

export interface AgentDetectionDeps {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  locate(program: 'agy' | 'opencode'): Promise<string | null>
  exists(file: string): boolean
  settings: { get(): ReviewerSettings; set(next: ReviewerSettings): Promise<ReviewerSettings> }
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
    for (const key of TERMINAL_PRESET_ORDER) {
      let located: string | null = null
      try { located = await d.locate(PROGRAM[key]) } catch (e) { d.log(`agent search: ${PROGRAM[key]} failed: ${String(e)}`) }
      let command = detectedCommandOf(located, d.platform, d.exists)
      if (command === null && key === 'antigravity') {
        const fallback = agyDefaultPath(d.platform, d.env)
        if (fallback !== null && d.exists(fallback)) command = fallback
      }
      if (command !== null) { found[key] = command; next[key] = { found: true, path: command } }
    }
    presets = next
    searchedAt = now().toISOString()
    try {
      const before = d.settings.get()
      // A registration of its own whose program moved follows it first; then a preset with none gets one
      const moved = withRepointedRegistrations(before, found, d.exists, d.platform)
      const after = withDetectedRegistrations(moved.settings, found, newId)
      if (after !== before) {
        await d.settings.set(after)
        for (const m of moved.repointed) d.log(`agent search: ${m.name} (${m.id}) moved: ${m.from} -> ${m.to}`)
      }
      if (after === moved.settings && before.reviewers.length >= MAX_EXTERNAL_REVIEWERS && Object.keys(found).length > 0) {
        d.log(`agent search: found a program but there are already ${MAX_EXTERNAL_REVIEWERS} registrations, none added`)
      }
    } catch (e) {
      d.log(`agent search: the registrations could not be saved (${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.message ?? String(e)})`)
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
    }
  }
}

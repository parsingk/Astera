// What Settings › Accounts decides about the registered Antigravity and OpenCode (S5c Task 8): one row per registration,
// one row for a preset with none, and the edits a row makes. Node-free. Every result survives reviewerSettingsOf.
import { registrationsForPreset } from '../../../core/agentTerminals/ids'
import { DETECTED_NAME, TERMINAL_PRESET_ORDER, type AgentDetection, type TerminalPresetKey } from '../../../core/agents/detect'
import {
  MAX_EXTERNAL_REVIEWERS, REVIEWER_PRESETS, isRelativeCommandPath, newExternalReviewerId, presetOf,
  type ExternalReviewer, type ReviewerSettings
} from '../../../core/settings/externalReviewers'

export interface AgentAccountRowView {
  key: string
  preset: TerminalPresetKey
  reg: ExternalReviewer | null
  status: 'found' | 'missing'
  source: 'detected' | 'manual' | null
  path: string | null
  hidden: boolean
}

/** The program each row's preset is read by (see presetOf) */
export const AGENT_PROGRAM: Record<TerminalPresetKey, string> = { antigravity: 'agy', opencode: 'opencode' }

export function agentAccountRows(regs: readonly ExternalReviewer[], det: AgentDetection | null): AgentAccountRowView[] {
  const rows: AgentAccountRowView[] = []
  for (const preset of TERMINAL_PRESET_ORDER) {
    const own = registrationsForPreset(regs, preset)
    if (own.length === 0) {
      rows.push({ key: `preset:${preset}`, preset, reg: null, status: 'missing', source: null, path: null, hidden: false })
      continue
    }
    for (const reg of own) {
      // A bare `agy` is shown as the program the search found, with its folder
      const found = det?.presets[preset]
      const shown = reg.command.toLowerCase() === AGENT_PROGRAM[preset] && found?.found === true && found.path ? found.path : reg.command
      rows.push({
        key: reg.id, preset, reg,
        status: det?.commandExists[reg.id] === false ? 'missing' : 'found',
        source: reg.source === 'detected' ? 'detected' : 'manual',
        path: shown, hidden: reg.hidden === true
      })
    }
  }
  return rows
}

/** A typed path: one line, with a separator, and not relative. */
export function isAbsoluteProgramPath(command: string): boolean {
  const c = command.trim()
  return c !== '' && !/[\r\n]/.test(c) && /[\\/]/.test(c) && !isRelativeCommandPath(c)
}

/** A typed path is refused unless it names the row's own program (`agy`, `opencode`, with or without a launcher's
 *  extension): presetOf reads a registration by its program's name and does not take its stored preset over another one,
 *  so a path to another file would take the registration out of its row and out of Terminal, and the next search would
 *  add another. */
export function withAgentPath(s: ReviewerSettings, id: string, command: string): ReviewerSettings | { error: 'command' | 'program' } {
  const c = command.trim()
  if (!isAbsoluteProgramPath(c)) return { error: 'command' }
  const r = s.reviewers.find((x) => x.id === id)
  if (r !== undefined && presetOf({ ...r, command: c }) !== presetOf(r)) return { error: 'program' }
  return { ...s, reviewers: s.reviewers.map((r) => (r.id === id ? { ...r, command: c, source: 'manual' as const } : r)) }
}

export function withAgentAdded(
  s: ReviewerSettings, preset: TerminalPresetKey, command: string, newId: () => string = newExternalReviewerId
): ReviewerSettings | { error: 'limit' | 'command' | 'program' } {
  if (s.reviewers.length >= MAX_EXTERNAL_REVIEWERS) return { error: 'limit' }
  const c = command.trim()
  if (!isAbsoluteProgramPath(c)) return { error: 'command' }
  let id = newId()
  while (s.reviewers.some((r) => r.id === id)) id = newId()
  const args = REVIEWER_PRESETS.find((p) => p.key === preset)?.args ?? ['acp']
  const added: ExternalReviewer = { id, name: DETECTED_NAME[preset], command: c, args: [...args], preset, source: 'manual' }
  // Its program's name, as withAgentPath asks: another file would not be read as this preset
  if (presetOf(added) !== preset) return { error: 'program' }
  return { ...s, reviewers: [...s.reviewers, added] }
}

export function withAgentHidden(s: ReviewerSettings, id: string, hidden: boolean): ReviewerSettings {
  return {
    ...s,
    reviewers: s.reviewers.map((r) => {
      if (r.id !== id) return r
      if (hidden) return { ...r, hidden: true }
      const { hidden: _gone, ...rest } = r
      return rest
    })
  }
}

/** Writes the settings. Optimistic: `show` gets the new list at once and the old one back when the write fails. A path
 *  save is not: a new registration changes its row's key, which would close the editor before the write resolved, so
 *  `show` gets the saved list only once it has. Resolves whether the write succeeded. */
export async function writeAgentSettings(
  next: ReviewerSettings, prev: ReviewerSettings | null, write: (s: ReviewerSettings) => Promise<ReviewerSettings>,
  show: (s: ReviewerSettings) => void, optimistic: boolean
): Promise<boolean> {
  if (optimistic) show(next)
  try {
    show(await write(next))
    return true
  } catch {
    if (optimistic && prev !== null) show(prev)
    return false
  }
}

/** What a finished load means for the rows. `loadAgentPickData` never rejects: a failed settings read comes back as
 *  `settings: null`, which is the failure, and the settings from before stay so the rows do not turn to "not found". */
export function agentLoadOutcome(
  data: { settings: ReviewerSettings | null }, prev: ReviewerSettings | null
): { failed: boolean; settings: ReviewerSettings | null } {
  return data.settings === null ? { failed: true, settings: prev } : { failed: false, settings: data.settings }
}

/** "Search again" waits while it runs, and before the first answer; after a failed load it is the way to try again. */
export function agentSearchDisabled(settings: ReviewerSettings | null, loadFailed: boolean, searching: boolean): boolean {
  return searching || (settings === null && !loadFailed)
}

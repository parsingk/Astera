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

export function agentAccountRows(regs: readonly ExternalReviewer[], det: AgentDetection | null): AgentAccountRowView[] {
  const rows: AgentAccountRowView[] = []
  for (const preset of TERMINAL_PRESET_ORDER) {
    const own = registrationsForPreset(regs, preset)
    if (own.length === 0) {
      rows.push({ key: `preset:${preset}`, preset, reg: null, status: 'missing', source: null, path: null, hidden: false })
      continue
    }
    for (const reg of own) {
      rows.push({
        key: reg.id, preset, reg,
        status: det?.commandExists[reg.id] === false ? 'missing' : 'found',
        source: reg.source === 'detected' ? 'detected' : 'manual',
        path: reg.command, hidden: reg.hidden === true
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
export function withAgentPath(s: ReviewerSettings, id: string, command: string): ReviewerSettings | { error: 'command' } {
  const c = command.trim()
  if (!isAbsoluteProgramPath(c)) return { error: 'command' }
  const r = s.reviewers.find((x) => x.id === id)
  if (r !== undefined && presetOf({ ...r, command: c }) !== presetOf(r)) return { error: 'command' }
  return { ...s, reviewers: s.reviewers.map((r) => (r.id === id ? { ...r, command: c, source: 'manual' as const } : r)) }
}

export function withAgentAdded(
  s: ReviewerSettings, preset: TerminalPresetKey, command: string, newId: () => string = newExternalReviewerId
): ReviewerSettings | { error: 'limit' | 'command' } {
  if (s.reviewers.length >= MAX_EXTERNAL_REVIEWERS) return { error: 'limit' }
  const c = command.trim()
  if (!isAbsoluteProgramPath(c)) return { error: 'command' }
  let id = newId()
  while (s.reviewers.some((r) => r.id === id)) id = newId()
  const args = REVIEWER_PRESETS.find((p) => p.key === preset)?.args ?? ['acp']
  const added: ExternalReviewer = { id, name: DETECTED_NAME[preset], command: c, args: [...args], preset, source: 'manual' }
  // Its program's name, as withAgentPath asks: another file would not be read as this preset
  if (presetOf(added) !== preset) return { error: 'command' }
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

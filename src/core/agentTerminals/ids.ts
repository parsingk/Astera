import { presetOf, type ExternalReviewer, type PresetKey } from '../settings/externalReviewers'

/** An agent terminal's id: `agt_` and 12 hex. Node-free: the renderer imports this file. */
export const AGENT_TERMINAL_ID = /^agt_[0-9a-f]{12}$/

export function newAgentTerminalId(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  return 'agt_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const isAgentTerminalId = (id: string): boolean => AGENT_TERMINAL_ID.test(id)

/** The presets that open as a terminal session. */
export const TERMINAL_PRESETS: ReadonlySet<PresetKey> = new Set<PresetKey>(['antigravity', 'opencode'])

/** Whether a registration is one of the terminal presets, read as presetOf reads it. */
export const isTerminalPresetRegistration = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset'>): boolean => {
  const p = presetOf(r)
  return p !== null && TERMINAL_PRESETS.has(p)
}

/** The registrations of one preset, in order, hidden ones included. */
export const registrationsForPreset = (regs: readonly ExternalReviewer[], preset: PresetKey): ExternalReviewer[] =>
  regs.filter((r) => presetOf(r) === preset)

// Finding the agents Astera registers on its own (S5c): Antigravity (`agy`) and OpenCode. Node-free: platform, environment and
// the file check come in as arguments. Nothing here runs a program; main/agentDetect.ts asks the OS where one is.
import {
  MAX_EXTERNAL_REVIEWERS, REVIEWER_PRESETS, presetOf,
  type ExternalReviewer, type ReviewerSettings
} from '../settings/externalReviewers'
import { registrationsForPreset } from '../agentTerminals/ids'

export type TerminalPresetKey = 'antigravity' | 'opencode'
export const TERMINAL_PRESET_ORDER: readonly TerminalPresetKey[] = ['antigravity', 'opencode']
export const DETECTED_NAME: Record<TerminalPresetKey, string> = { antigravity: 'Antigravity', opencode: 'OpenCode' }

export interface AgentDetection {
  presets: Record<TerminalPresetKey, { found: boolean; path: string | null }>
  /** Per registration id: whether its command is there, computed at each read. */
  commandExists: Record<string, boolean>
  searchedAt: string | null
}

const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/
const SHIM_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd']
const LAUNCHER_EXTENSION = /\.(?:com|exe|bat|cmd)$/i

/** Where agy installs itself on Windows; no other default place is assumed. */
export function agyDefaultPath(platform: string, env: Record<string, string | undefined>): string | null {
  if (platform !== 'win32') return null
  const base = env.LOCALAPPDATA
  return base ? `${base.replace(/[\\/]+$/, '')}\\agy\\bin\\agy.exe` : null
}

/** A located program as a registration's command: an absolute path only. A Windows `.ps1` becomes the launcher beside it
 *  (`.com`, `.exe`, `.bat`, `.cmd`, in that order), which the Host can start; with none it reads as not found. */
export function detectedCommandOf(found: string | null, platform: string, exists: (p: string) => boolean): string | null {
  if (found === null || !ABSOLUTE.test(found)) return null
  if (platform === 'win32' && /\.ps1$/i.test(found)) {
    const stem = found.slice(0, -4)
    for (const ext of SHIM_EXTENSIONS) if (exists(stem + ext)) return stem + ext
    return null
  }
  return found
}

/** Adds a registration for each found preset that has none (hidden ones count). Returns `s` itself when nothing is added. */
export function withDetectedRegistrations(
  s: ReviewerSettings, found: Partial<Record<TerminalPresetKey, string>>, newId: () => string
): ReviewerSettings {
  const added: ExternalReviewer[] = []
  for (const key of TERMINAL_PRESET_ORDER) {
    const command = found[key]
    if (command === undefined) continue
    if (registrationsForPreset([...s.reviewers, ...added], key).length > 0) continue
    if (s.reviewers.length + added.length >= MAX_EXTERNAL_REVIEWERS) break
    const preset = REVIEWER_PRESETS.find((p) => p.key === key)
    if (preset === undefined) continue
    added.push({ id: newId(), name: DETECTED_NAME[key], command, args: [...preset.args], preset: key, source: 'detected' })
  }
  return added.length === 0 ? s : { ...s, reviewers: [...s.reviewers, ...added] }
}

/** Whether a registration's command is there: an absolute one by its file, a preset's bare program by the last search,
 *  any other bare name as present (it is not looked up; a start reports a missing program). On Windows an absolute one
 *  without a launcher's extension is there too when a launcher is beside it (`.com`, `.exe`, `.bat`, `.cmd`), which is
 *  what resolveAgentCommand starts for it. */
export function commandExistsOf(
  r: ExternalReviewer, presets: AgentDetection['presets'], exists: (p: string) => boolean, platform: string
): boolean {
  if (ABSOLUTE.test(r.command)) {
    if (exists(r.command)) return true
    return platform === 'win32' && !LAUNCHER_EXTENSION.test(r.command) && SHIM_EXTENSIONS.some((ext) => exists(r.command + ext))
  }
  const key = presetOf({ command: r.command, args: r.args, preset: r.preset })
  if (key === 'antigravity' || key === 'opencode') {
    const bare = REVIEWER_PRESETS.find((p) => p.key === key)?.command
    if (r.command === bare) return presets[key].found
  }
  return true
}

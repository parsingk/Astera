// Finding the agents that open in a terminal: those a person adds as accounts (agentAccount.ts), and OpenCode, which needs
// no account and is registered by the search itself (S5c). Node-free: platform, environment and
// the file check come in as arguments. Nothing here runs a program; main/agentDetect.ts asks the OS where one is.
import {
  MAX_EXTERNAL_REVIEWERS, REVIEWER_PRESETS, presetOf,
  type ExternalReviewer, type PresetKey, type ReviewerSettings
} from '../settings/externalReviewers'
import { registrationsForPreset } from '../agentTerminals/ids'
import type { SearchProgram } from './agentSearch'

export type TerminalPresetKey = 'antigravity' | 'copilot' | 'grok' | 'kimi' | 'qwen' | 'pi' | 'deepseek-harness' | 'hermes' | 'opencode'
export const TERMINAL_PRESET_ORDER: readonly TerminalPresetKey[] = ['antigravity', 'copilot', 'grok', 'kimi', 'qwen', 'pi', 'deepseek-harness', 'hermes', 'opencode']
export const DETECTED_NAME: Record<TerminalPresetKey, string> = {
  antigravity: 'Antigravity', copilot: 'Copilot', grok: 'Grok Build', kimi: 'Kimi Code', qwen: 'Qwen Code', pi: 'Pi', 'deepseek-harness': 'DeepSeek Harness', hermes: 'Hermes Agent', opencode: 'OpenCode'
}
export const isTerminalPreset = (key: string | null | undefined): key is TerminalPresetKey => (TERMINAL_PRESET_ORDER as readonly unknown[]).includes(key)

export interface AgentDetection {
  /** `terminal`: DeepSeek's dsh-tui beside the dsh found (dshTui.ts), absent when there is none. */
  presets: Record<TerminalPresetKey, { found: boolean; path: string | null; terminal?: string }>
  /** Per registration id: whether its command is there, computed at each read. */
  commandExists: Record<string, boolean>
  searchedAt: string | null
}

const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/
const SHIM_EXTENSIONS = ['.com', '.exe', '.bat', '.cmd']
const LAUNCHER_EXTENSION = /\.(?:com|exe|bat|cmd)$/i

/** Where a program's own installer puts it, for one PATH does not name yet (an app started before the install has the old
 *  one): agy's on Windows, and Grok Build's and Kimi Code's, which is in their own folder. No other is assumed. */
export function defaultPathOf(program: SearchProgram, platform: string, env: Record<string, string | undefined>): string | null {
  const win = platform === 'win32'
  const under = (base: string | undefined, ...rest: string[]): string | null => (base ? [base.replace(/[\\/]+$/, ''), ...rest].join(win ? '\\' : '/') : null)
  const exe = `${program}${win ? '.exe' : ''}`
  if (program === 'agy') return win ? under(env.LOCALAPPDATA, 'agy', 'bin', exe) : null
  const home = win ? env.USERPROFILE : env.HOME
  if (program === 'grok') return under(home, '.grok', 'bin', exe)
  // Hermes's installer puts it under its own folder on Windows and in ~/.local/bin elsewhere (install.ps1, install.sh 1.0.7)
  if (program === 'hermes') return win ? under(env.LOCALAPPDATA, 'hermes', 'bin', exe) : under(home, '.local', 'bin', 'hermes')
  return program === 'kimi' ? under(home, '.kimi-code', 'bin', exe) : null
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

/** What the search registers when it finds it. Any other is an account, so a person names it and signs it in. */
const SEARCH_REGISTERS: readonly TerminalPresetKey[] = ['opencode']

/** Adds a registration for each preset of SEARCH_REGISTERS found that has none (hidden ones count). Returns `s` itself when
 *  nothing is added. */
export function withDetectedRegistrations(
  s: ReviewerSettings, found: Partial<Record<TerminalPresetKey, string>>, newId: () => string
): ReviewerSettings {
  const added: ExternalReviewer[] = []
  for (const key of SEARCH_REGISTERS) {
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

export const NONE_FOUND = Object.fromEntries(TERMINAL_PRESET_ORDER.map((p) => [p, { found: false, path: null }])) as AgentDetection['presets']

/** A registration the search made (`source: 'detected'`, an absolute path) whose program is gone, pointed at the path the
 *  search just found for its agent (the person's answer, 2026-12-12: a moved program is followed when the app starts).
 *  Never one whose program is there, a bare name (it follows PATH), or one the person registered or set (`manual`, or
 *  no source). Everything else of it stays, hidden included. Returns `s` itself, and nothing repointed, when none is. */
export function withRepointedRegistrations(
  s: ReviewerSettings, found: Partial<Record<TerminalPresetKey, string>>, exists: (p: string) => boolean, platform: string
): { settings: ReviewerSettings; repointed: { id: string; name: string; from: string; to: string }[] } {
  const repointed: { id: string; name: string; from: string; to: string }[] = []
  const reviewers = s.reviewers.map((r) => {
    if (r.source !== 'detected' || !ABSOLUTE.test(r.command)) return r
    const key = presetOf(r)
    if (!isTerminalPreset(key)) return r
    const to = found[key]
    if (to === undefined || to === r.command || commandExistsOf(r, NONE_FOUND, exists, platform)) return r
    repointed.push({ id: r.id, name: r.name, from: r.command, to })
    return { ...r, command: to }
  })
  return repointed.length === 0 ? { settings: s, repointed } : { settings: { ...s, reviewers }, repointed }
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
  if (isTerminalPreset(key)) {
    const bare = REVIEWER_PRESETS.find((p) => p.key === key)?.command
    if (r.command === bare) return presets[key].found
  }
  return true
}

// External reviewers: third-party coding agents (spoken to over ACP) that can review a Task in place of
// the built-in cross-review. app-settings.json holds which are registered (`externalReviewers`) and
// which one is chosen (`reviewBy`); the app's store and the Host's read narrow them with the same function.
// Node-free (the renderer's settings pane and AppApi in types.ts use it): the Host's file read is in
// externalReviewersFile.ts.
import { MODEL_PROFILE_ID } from '../modelProfiles/types'
import { cleanEnv } from '../agents/registrationEnv'
import { DECLARED_AGENT_KEY } from '../agents/declaredKey'
import { declaredAgentOf } from '../agents/declared'

export type PresetKey = 'gemini' | 'copilot' | 'opencode' | 'antigravity' | 'deepseek-harness' | 'hermes' | 'grok' | 'kimi' | 'qwen' | 'pi'
/** One environment variable of a registration: a plain one keeps its value in the settings file; a secret keeps none here
 *  (its value is in the secret store). */
export type AgentEnvVar = { name: string; secret: false; value: string } | { name: string; secret: true }
/** `preset`: the preset the agent was added from (batch C 9), absent on a custom agent and on one saved before the key was
 *  kept; presetOf reads it. */
export interface ExternalReviewer {
  id: string; name: string; command: string; args: string[]; preset?: PresetKey
  /** `detected`: Astera found the program and registered it; `manual`: the person registered it or set its path. Absent on
   *  a registration saved before the key existed. */
  source?: 'detected' | 'manual'
  /** True: out of the account list (only the list reads it). Only true is kept; false reads as absent. */
  hidden?: boolean
  /** The colour that tells it apart wherever it is drawn, as an account's does. main gives it
   *  one (accounts/colors.ts withAgentColors); absent only until then. No part of what a person confirms (trustView.ts canonicalOf). */
  color?: string
  /** The variables this agent starts with, in the order the person set them. Absent when there are none. */
  env?: AgentEnvVar[]
  /** The program its terminal runs in place of `command`, by absolute path: DeepSeek Harness's dsh-tui, found beside its dsh
   *  (dshTui.ts). Part of what a person confirms (trustView.ts canonicalOf). Absent when there is none. */
  terminal?: string
  /** The agent a plugin declares that this registration is of: `<plugin id>:<agent id>` (core/agents/declared.ts). Its
   *  program line is the plugin's, read at each start, so `command` is '' and `args` [] (an older Astera, which refuses an
   *  empty command, drops the registration rather than run a stale line). No preset. Absent for every other. */
  plugin?: string
}
/** `reviewByModelProfile`: the model profile Settings' reviewer reviews on when it is OpenCode (model profiles design 3.7,
 *  Settings › Reviewer), its id. Kept only beside a `reviewBy` that is an OpenCode registration (final review M6), and
 *  dropped when `reviewBy` changes; absent: OpenCode's own settings. An older build ignores the key. */
export interface ReviewerSettings {
  reviewers: ExternalReviewer[]
  reviewBy: string | null
  reviewByModelProfile?: string
  /** Settings › 검토자's 다른 모델 요구 (model profiles design 3.11, controller ruling 19): every review must be by another
   *  model than the work, whoever reviews it, so it is kept whatever reviewBy is. Absent means off, as in an older file. */
  reviewRequireDifferentModel?: true
}

/** An account of an agent is a registration, so this is also how many of those there can be. */
export const MAX_EXTERNAL_REVIEWERS = 50
export const MAX_REVIEWER_NAME = 40
const MAX_ARGS = 20
/** An external agent's id as Settings, Agents makes it: `ext_` and 8 hex. What reads one from a caller checks it with this. */
export const EXTERNAL_AGENT_ID = /^ext_[0-9a-f]{8}$/
const LINE_BREAK = /[\r\n]/
const COLOR = /^#[0-9a-f]{6}$/i

export const EMPTY_REVIEWER_SETTINGS: ReviewerSettings = { reviewers: [], reviewBy: null }

/** The oldest OpenCode Astera starts (batch C 9): the version the real start check passed (Test, a failed turn, a cancel
 *  mid turn), the only one tried, measured 2026-12-07. */
export const OPENCODE_MIN_VERSION = '1.19.6'

/** The oldest Copilot CLI Astera starts: the first whose terminal reports its state (OSC 7501) and whose chat offers what
 *  holds its approvals back. A chat and a terminal turn were run on it, and on 1.0.128 (measured 2026-12-16). */
export const COPILOT_MIN_VERSION = '1.0.106'

/** The oldest of each Astera starts, 2026-12-17: the first found to say in its terminal where it stands (OSC 7501). */
export const GROK_MIN_VERSION = '1.0.112'
export const KIMI_MIN_VERSION = '2.5.0'
export const QWEN_MIN_VERSION = '0.28.0'
export const PI_MIN_VERSION = '1.6.1'
/** The oldest DeepSeek Harness measured was 0.3.0-rc.2 (2026-12-18). The version read keeps x.y.z only (parseCliVersion), so
 *  every 0.3.0 pre-release passes; rc.1 was not measured. */
export const DEEPSEEK_MIN_VERSION = '0.3.0'
/** The Hermes Agent measured, 2026-12-19: `hermes acp --version` prints the bare version. */
export const HERMES_MIN_VERSION = '1.0.7'

/** `version`: how to ask the agent's version, and the oldest Astera starts where one is known (acp/version.ts). */
export interface ReviewerPreset { key: PresetKey; name: string; command: string; args: string[]; version?: { args: string[]; min?: string } }

export const REVIEWER_PRESETS: readonly ReviewerPreset[] = [
  { key: 'gemini', name: 'Gemini CLI', command: 'gemini', args: ['--acp'] },
  { key: 'copilot', name: 'Copilot CLI', command: 'copilot', args: ['--acp'], version: { args: ['--version'], min: COPILOT_MIN_VERSION } },
  { key: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'], version: { args: ['--version'], min: OPENCODE_MIN_VERSION } },
  // No minimum version for either: not measured yet (agy --version prints the bare version, 1.5.27 measured).
  { key: 'antigravity', name: 'Google Antigravity', command: 'agy', args: ['acp'], version: { args: ['--version'] } },
  { key: 'deepseek-harness', name: 'DeepSeek Harness', command: 'dsh', args: ['--profile', 'acp'], version: { args: ['--version'], min: DEEPSEEK_MIN_VERSION } },
  { key: 'hermes', name: 'Hermes Agent', command: 'hermes', args: ['acp'], version: { args: ['acp', '--version'], min: HERMES_MIN_VERSION } },
  // The mode goes before the subcommand, and has it ask even when its settings say not to (measured, 1.0.112 and 2.0.21)
  { key: 'grok', name: 'Grok Build', command: 'grok', args: ['--permission-mode', 'default', 'agent', 'stdio'], version: { args: ['--version'], min: GROK_MIN_VERSION } },
  { key: 'kimi', name: 'Kimi Code', command: 'kimi', args: ['acp'], version: { args: ['--version'], min: KIMI_MIN_VERSION } },
  { key: 'qwen', name: 'Qwen Code', command: 'qwen', args: ['--acp'], version: { args: ['--version'], min: QWEN_MIN_VERSION } },
  // Pi speaks no ACP: `acp` is Astera's word for starting it through the adapter it carries (acp/piAdapter.ts)
  { key: 'pi', name: 'Pi', command: 'pi', args: ['acp'], version: { args: ['--version'], min: PI_MIN_VERSION } }
]

const PRESET_KEYS: ReadonlySet<string> = new Set(REVIEWER_PRESETS.map((p) => p.key))

/** A command's program name: its last path part, without a Windows launcher's extension, in lower case. */
const programOf = (command: string): string =>
  (command.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|com|ps1)$/i, '').toLowerCase()

/** The preset an agent is: the stored key while its command is still that preset's program, else the preset whose program
 *  and arguments its command line starts with (a record saved before the key was kept), else null. */
export function presetOf(r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>): PresetKey | null {
  // A declared agent is the plugin's, whatever its line would match
  if (r.plugin !== undefined) return null
  const program = programOf(r.command)
  const stored = REVIEWER_PRESETS.find((p) => p.key === r.preset)
  if (stored !== undefined && stored.command === program) return stored.key
  return REVIEWER_PRESETS.find((p) => p.command === program && p.args.every((a, i) => r.args[i] === a))?.key ?? null
}

/** A command that names a path relative to where it runs (`./agent`, `bin\agent`): the agent runs in the reviewed folder,
 *  which the reviewed work can write, so such a command would let that work choose the program (final fix wave A2). A bare
 *  name (looked up on PATH) and an absolute path (`/usr/bin/x`, `C:\x`, `\\server\share\x`) are not. */
export function isRelativeCommandPath(command: string): boolean {
  if (!/[\\/]/.test(command)) return false
  return !(command.startsWith('/') || command.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(command))
}

function reviewerOf(raw: unknown): ExternalReviewer | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (typeof o.id !== 'string' || !EXTERNAL_AGENT_ID.test(o.id)) return null
  if (typeof o.name !== 'string' || typeof o.command !== 'string') return null
  const name = o.name.trim()
  if (!name || name.length > MAX_REVIEWER_NAME || LINE_BREAK.test(name)) return null
  // A declared agent's: its key, and no line of its own (a line a hand put there is not read)
  if (o.plugin !== undefined && (typeof o.plugin !== 'string' || !DECLARED_AGENT_KEY.test(o.plugin))) return null
  const plugin = typeof o.plugin === 'string' ? o.plugin : undefined
  const command = plugin !== undefined ? '' : o.command.trim()
  if (plugin === undefined && (!command || LINE_BREAK.test(command) || isRelativeCommandPath(command))) return null
  if (!Array.isArray(o.args) || o.args.length > MAX_ARGS || !o.args.every((a) => typeof a === 'string')) return null
  const args = plugin !== undefined ? [] : [...(o.args as string[])]
  const preset = plugin === undefined && typeof o.preset === 'string' && PRESET_KEYS.has(o.preset) ? { preset: o.preset as PresetKey } : {}
  const source = o.source === 'detected' || o.source === 'manual' ? { source: o.source as 'detected' | 'manual' } : {}
  const hidden = o.hidden === true ? { hidden: true } : {}
  const color = typeof o.color === 'string' && COLOR.test(o.color) ? { color: o.color } : {}
  const env = cleanEnv(o.env)
  const terminal = typeof o.terminal === 'string' && o.terminal !== '' && !LINE_BREAK.test(o.terminal) && /[\\/]/.test(o.terminal) && !isRelativeCommandPath(o.terminal) ? { terminal: o.terminal } : {}
  return { id: o.id, name, command, args, ...preset, ...source, ...hidden, ...color, ...(env.length > 0 ? { env } : {}), ...terminal, ...(plugin !== undefined ? { plugin } : {}) }
}

/** Whether a registration may review. Hermes asks before no ordinary shell command, so a review cannot be held to reading
 *  (spec 2026-12-19, the person's decision; catalog.ts NO_REVIEWER_AGENTS says the same for the role). */
export const canReview = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>): boolean =>
  r.plugin !== undefined ? declaredTakes(r.plugin, 'reviewer') : presetOf(r) !== 'hermes'

/** Whether a registration may work a Task: a declared agent only with a chat side and the worker role its plugin claims. */
export const canWork = (r: Pick<ExternalReviewer, 'command' | 'args' | 'preset' | 'plugin'>): boolean => r.plugin === undefined || declaredTakes(r.plugin, 'worker')

/** Whether the declared agent `key` may take `role` (provider plugin SDK §7: from its chat side, as its plugin claims). One
 *  the list does not hold may: its start says why it cannot, and a list not read yet must not drop a person's choice. */
function declaredTakes(key: string, role: 'worker' | 'reviewer'): boolean {
  const a = declaredAgentOf(key)
  return a === undefined || (a.acp !== undefined && a.roles.includes(role))
}

/** Narrowing over the parsed app-settings.json object (fields `externalReviewers`, `reviewBy`). Never
 *  throws: a hand-edited file that does not fit reads as fewer reviewers, down to none (automatic).
 *  `reviewByModelProfile` is read only beside a chosen reviewer that is OpenCode (presetOf). */
export function reviewerSettingsOf(obj: Record<string, unknown> | null): ReviewerSettings {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return { reviewers: [], reviewBy: null }
  const raw = obj.externalReviewers
  const reviewers: ExternalReviewer[] = []
  if (Array.isArray(raw)) {
    const seen = new Set<string>()
    for (const item of raw) {
      if (reviewers.length >= MAX_EXTERNAL_REVIEWERS) break
      const r = reviewerOf(item)
      if (!r || seen.has(r.id)) continue
      seen.add(r.id)
      reviewers.push(r)
    }
  }
  const by = obj.reviewBy
  // A registration that may not review is no choice: one made before it was ruled out reads as none
  const chosen = typeof by === 'string' ? reviewers.find((r) => r.id === by && canReview(r)) : undefined
  const reviewBy = chosen?.id ?? null
  const model = obj.reviewByModelProfile
  // Only an OpenCode reviewer reviews on a model profile (final review M6): beside any other, Settings hides the field, so a
  // profile left from before its registration changed could never be cleared and would refuse every review UNSUPPORTED
  const onProfile = chosen !== undefined && presetOf(chosen) === 'opencode' && typeof model === 'string' && MODEL_PROFILE_ID.test(model)
  return {
    reviewers,
    reviewBy,
    ...(onProfile ? { reviewByModelProfile: model } : {}),
    ...(obj.reviewRequireDifferentModel === true ? { reviewRequireDifferentModel: true as const } : {})
  }
}

/** What a save of `v` keeps: the value as reviewerSettingsOf reads it back from the file. AppSettingsStore saves it, and the
 *  app signs a registration's confirmation from it (src/main/agentRegistrations.ts), so the two cannot differ. Never throws,
 *  whatever a caller sends. */
export function narrowedReviewerSettings(v: ReviewerSettings): ReviewerSettings {
  const o: Partial<ReviewerSettings> = v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {}
  return reviewerSettingsOf({
    externalReviewers: o.reviewers,
    reviewBy: o.reviewBy,
    reviewByModelProfile: o.reviewByModelProfile,
    reviewRequireDifferentModel: o.reviewRequireDifferentModel
  })
}

export function newExternalReviewerId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(4))
  return 'ext_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function chosenReviewer(s: ReviewerSettings): ExternalReviewer | null {
  return s.reviewBy === null ? null : (s.reviewers.find((r) => r.id === s.reviewBy && canReview(r)) ?? null)
}

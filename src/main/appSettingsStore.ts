import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ACCOUNT_PRESETS, isAccountPreset, type AccountPreset } from '../core/agents/agentAccount'
import { DECLARED_AGENT_KEY } from '../core/agents/declaredKey'
import { isLang, type Lang } from '../core/i18n'
import { sanitizeFontFamily } from '../core/terminal/font'
import type { TerminalFont } from '../core/terminal/font'
import { DEFAULT_THEME_ID } from '../core/theme/themes'
import { isStoredThemeId } from '../core/plugins/pluginThemes'
import type { AgentPermissionMode, McpAccess, ResumeStrategy, SessionKind } from '../core/types'
import { applyContinuityToggle } from '../core/continuity/settings'
import {
  readGeneratorSettings,
  writableGeneratorSettings,
  type GeneratorSettings
} from '../core/understanding/generatorSettings'
import {
  DESKTOP_NOTIFY_DEFAULTS,
  readDesktopNotify,
  writableDesktopNotify,
  type DesktopNotifySettings
} from '../core/notify/settings'
import type { SkillSettings } from '../core/orchestration/skills'
import { settingsObjectOf } from '../core/settings/settingsObject'
import { agentPermissionModeOf } from '../core/settings/agentPermissionMode'
import { mcpAccessOf } from '../core/settings/mcpAccess'
import { mcpSessionsOf } from '../core/settings/mcpSessions'
import { mcpGithubWriteOf } from '../core/settings/mcpGithubWrite'
import { EMPTY_REVIEWER_SETTINGS, narrowedReviewerSettings, reviewerSettingsOf, type ReviewerSettings } from '../core/settings/externalReviewers'
import { githubLifecycleDefaultsOf, type GitHubLifecycleDefaults } from '../core/github/lifecycleDefaults'
import { GITHUB_LIFECYCLE_DEFAULTS } from '../core/github/lifecycle'
import { MCP_HTTP_DEFAULT_PORT, mcpHttpOf, type McpHttpSettings } from '../core/settings/mcpHttp'
import { languageServersOf, type LanguageServerSettings } from '../core/settings/languageServers'
import { RepairNeeded } from '../core/settings/repairNeeded'
import {
  WORKSPACE_FEATURES_DEFAULTS,
  readWorkspaceFeatures,
  writableWorkspaceFeatures,
  type WorkspaceFeatures
} from '../core/settings/workspaceFeatures'
import { readPluginRail, writablePluginRail, type PluginRail } from '../core/settings/pluginRail'

/** The three settings that gate Astera's agent skills when the file does not say otherwise — a
 *  missing file, a corrupt one, or an absent key. */
export const SKILL_SETTINGS_DEFAULTS: SkillSettings = {
  workUnitTrackingEnabled: false,
  agentBrowserEnabled: false,
  agentAppEnabled: false,
  resumeStrategy: 'original'
}

/** The skill gates out of a parsed settings object, narrowed the way `load` narrows them. */
function skillSettingsOf(parsed: Record<string, unknown>): SkillSettings {
  return {
    // Narrowed to === true — values like 'yes' or 1 must not slip through as truthy and turn an
    // experimental feature on. It is the whole point of these toggles: default (and any untrusted
    // file content) reads as off, so the feature stays off until the user explicitly turns it on.
    workUnitTrackingEnabled: parsed.workUnitTrackingEnabled === true,
    agentBrowserEnabled: parsed.agentBrowserEnabled === true,
    agentAppEnabled: parsed.agentAppEnabled === true,
    // Narrowed to === 'smart' — the file is user-editable, so anything else ('ask', 42, null) reads as 'original'
    resumeStrategy: parsed.resumeStrategy === 'smart' ? 'smart' : 'original'
  }
}

/**
 * The skill gates from `filePath`, **read-only**, for `astera skills` in the CLI process.
 *
 * `load` cannot be that read: on a file it cannot parse it copies it to `.bak`, and the app is the
 * file's only writer. So this shares `load`'s parse and narrowing and differs only in what a bad
 * file means:
 *
 * - **Missing file: the defaults**, as `load` reads it — a profile that has never saved a setting.
 * - **Unreadable or not a JSON object: it throws** with a message that says what to do. It does not
 *   answer the defaults, because "every skill is off" would be a confident false answer about a
 *   setting that may be on — and `persist` writes in place, so a read racing it can see a torn file.
 *   Retrying, or opening Astera (which repairs it), is the answer. The same rule accountsFile.ts
 *   applies to accounts.json.
 */
export async function readSkillSettings(filePath: string): Promise<SkillSettings> {
  let text: string
  try {
    text = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...SKILL_SETTINGS_DEFAULTS }
    throw new RepairNeeded(`app-settings.json could not be read (${String(err)}); open Astera to repair it`, 'app-settings.json')
  }
  try {
    return skillSettingsOf(settingsObjectOf(text))
  } catch {
    throw new RepairNeeded('app-settings.json is not a valid settings file; open Astera to repair it', 'app-settings.json')
  }
}

/** App-wide settings persistence. Holds the language, the id of the dismissed update campaign, the
 *  work unit tracking toggle, the agent browser toggle, the Job Continuity
 *  toggle, the resume strategy, the terminal font, the theme, the default session kind, and the
 *  desktop notification flags.
 *  A null lang means the user has never picked one explicitly — the caller derives it with
 *  pickInitialLang(app.getLocale()). The derived value is not stored. */
/** The most declared agents whose PC login is remembered as taken out: as many as could ever be registered. */
const MAX_DECLARED_DISMISSED = 100
/** Where the file keeps that an agent's PC login was taken out. */
const PC_LOGIN_DISMISSED_KEY = {
  antigravity: 'agyPcLoginDismissed', copilot: 'copilotPcLoginDismissed', grok: 'grokPcLoginDismissed', kimi: 'kimiPcLoginDismissed', qwen: 'qwenPcLoginDismissed', pi: 'piPcLoginDismissed',
  'deepseek-harness': 'dshPcLoginDismissed', hermes: 'hermesPcLoginDismissed'
} as const satisfies Record<AccountPreset, string>

export class AppSettingsStore {
  private lang: Lang | null = null
  /** The update campaign the user dismissed. The basis for not showing the same campaign again. */
  private dismissedCampaignId: string | null = null
  /** The crash loop the desktop notification last told of (PE-D part 3 final review m10): its Safe Mode time. */
  private pluginsCrashLoopToldAt: number | null = null
  /** The agents whose PC login the person took out of the account list (agentAccounts.ts): it is not offered by itself again. */
  private pcLoginsDismissed = new Set<AccountPreset>()
  /** The same of declared agents (provider plugin SDK D2), by their keys. */
  private declaredPcLoginsDismissed = new Set<string>()
  private workUnitTrackingEnabled = SKILL_SETTINGS_DEFAULTS.workUnitTrackingEnabled
  private agentBrowserEnabled = SKILL_SETTINGS_DEFAULTS.agentBrowserEnabled
  private agentAppEnabled = SKILL_SETTINGS_DEFAULTS.agentAppEnabled
  /** Ruling F62 — whether the one-time pause for work the old orchestration toggle had parked has
   *  already run on this profile. Written once and never cleared; see `orchAlwaysOnMigration`. It is
   *  also what tells `persist` to stop carrying `orchestrationEnabled` (ruling F67). */
  private orchAlwaysOnMigrated = false
  /** **What the settings file said about the old orchestration toggle when it was last read** —
   *  'on' when it carried `orchestrationEnabled: true`, 'off' when the file existed and did not, and
   *  'unknown' for a profile with no settings file and for one recovered from corruption. Those last
   *  two cannot say what the toggle was, and this codebase does not act on absent evidence, so they
   *  are not 'off'.
   *
   *  Three values rather than a boolean because `persist` has to be able to write the key back
   *  (ruling F67) and only 'on' was ever written. */
  private oldOrchestrationToggle: 'on' | 'off' | 'unknown' = 'unknown'
  /** Job Continuity (spec §3). Off by default; enabling it can also set resumeStrategy — see
   *  setJobContinuityEnabled. */
  private jobContinuityEnabled = false
  /** PR-status background polling (design doc §4, the fallback lever). Default on; the narrowing
   *  is inverted from the toggles above — the file is user-editable, so only an explicit false
   *  reads as off, and anything else (absent, corrupt) reads as on. */
  private githubPolling = true
  /** Override for the kubectl binary; null means resolve it from PATH. */
  private kubectlPath: string | null = null
  /** Extra kubeconfig files to merge into the kube context list. */
  private kubeconfigFiles: string[] = []
  /** 설명을 누가·무엇으로 만드는가. 비어 있으면 생성하지 않는다 (설계 D2) */
  private generator: GeneratorSettings = {}
  private resumeStrategy: ResumeStrategy = SKILL_SETTINGS_DEFAULTS.resumeStrategy
  /** 에이전트를 권한 확인 없이 띄우는가. **기본은 'yolo'** — 그 근거는 AgentPermissionMode 에 있다.
   *  githubPolling 과 같은 방향의 좁히기다: 기본이 켜짐인 값이라 파일에 명시된 'manual' 만 끈다. */
  private agentPermissionMode: AgentPermissionMode = 'yolo'
  /** What an MCP client may do through `astera mcp serve` (MCP design M5). Default 'control'; only
   *  the two narrower values are written to the file. */
  private mcpAccess: McpAccess = 'control'
  /** Whether an MCP client may see and use sessions (MCP P1 design §5). Off by default; only true is written. */
  private mcpSessions = false
  /** Whether an MCP client may act on GitHub: push, open pull requests, rerun CI, make Jobs from
   *  issues (MCP P2-B design). Off by default; only true is written. */
  private mcpGithubWrite = false
  /** The GitHub lifecycle's policy defaults a new lifecycle Job takes (GitHub lifecycle design §5.1, G7a). Written only
   *  while a value differs from the built-in one; the Host reads the file when the Job is made. */
  private githubLifecycle: GitHubLifecycleDefaults = { ...GITHUB_LIFECYCLE_DEFAULTS }
  /** MCP over HTTP (MCP HTTP design §2). Off by default; written only while a field differs from its default. */
  private mcpHttp: McpHttpSettings = mcpHttpOf(undefined)
  private languageServers: LanguageServerSettings = languageServersOf(undefined)
  /** The registered external reviewers and the chosen one (`externalReviewers`, `reviewBy`). Empty means the built-in
   *  review; written only while it is not empty. The Host reads the file (readReviewerSettings). */
  private reviewerSettings: ReviewerSettings = { ...EMPTY_REVIEWER_SETTINGS }
  private terminalFont: TerminalFont = { latin: null, hangul: null }
  /** A built-in theme id, or a plugin theme's (`plugin:<id>:<theme>`), kept while its plugin is off. */
  private theme: string = DEFAULT_THEME_ID
  /** Which kind the new-session and resume dialogs open on — a terminal session or a 대화 one. It
   *  seeds the dialog's own selection and nothing more: changing the kind inside the dialog applies
   *  to that session alone and is not written back here.
   *
   *  It replaces `conversationDefault`, which decided what a *terminal* session's tab showed first
   *  (the terminal or the conversation view). Both were labelled with the same two words, and the
   *  one people reached for when they wanted new sessions to be 대화 was this one — so the old key is
   *  carried over on load rather than asked again, and the per-tab toggle in the tab bar is what now
   *  chooses a terminal session's view. */
  private defaultSessionKind: SessionKind = 'terminal'
  /**
   * Whether this person has already been asked, once, what a new session should open on.
   *
   * **True by default, and the file says so only when it is false** — the same one-sided narrowing
   * githubPolling and agentPermissionMode use, and here it is what tells a new install from an old
   * one. An installation that predates this question has a settings file with no such key, and
   * reading that absence as "already asked" is the whole point: someone who has been using the app
   * for months must not be interrupted by a first-run question. Only the absence of the **file**
   * means a first run.
   */
  private firstRunAsked = true
  /** Whether a session has ever been made here: the empty screen's first-session guide shows until it has. Same rule as
   *  firstRunAsked and for the same reason: no settings file means a new install, a file without the key means an
   *  existing one that must never see the guide, and the file says so only while it is false. */
  private firstSessionMade = true
  /** Desktop notifications, one flag per event. Written and read as one object, so the four move
   *  together and there is one place that knows what a missing file means. */
  private desktopNotify: DesktopNotifySettings = { ...DESKTOP_NOTIFY_DEFAULTS }
  private workspaceFeatures: WorkspaceFeatures = { ...WORKSPACE_FEATURES_DEFAULTS }
  /** How the person arranged the rail's plugins: their order and those left to its More menu (core/settings/pluginRail.ts). */
  private pluginRail: PluginRail = { order: [], hidden: [] }
  /** Whether the last load recovered from a damaged file and the person has not been told yet. */
  private recoveryNotice = false

  constructor(private filePath: string) {}

  async load(): Promise<{ recovered: boolean }> {
    try {
      const parsed = settingsObjectOf(await fs.readFile(this.filePath, 'utf8'))
      // The three skill gates are read by the same function `readSkillSettings` uses, so the CLI's
      // `astera skills` and this store cannot narrow them differently.
      const gates = skillSettingsOf(parsed)
      const v = (parsed as { lang?: unknown }).lang
      this.lang = isLang(v) ? v : null
      const dismissed = (parsed as { dismissedCampaignId?: unknown }).dismissedCampaignId
      this.dismissedCampaignId =
        typeof dismissed === 'string' && dismissed.trim() ? dismissed : null
      const toldAt = (parsed as { pluginsCrashLoopToldAt?: unknown }).pluginsCrashLoopToldAt
      this.pluginsCrashLoopToldAt = typeof toldAt === 'number' && Number.isFinite(toldAt) ? toldAt : null
      this.pcLoginsDismissed = new Set(ACCOUNT_PRESETS.filter((p) => (parsed as Record<string, unknown>)[PC_LOGIN_DISMISSED_KEY[p]] === true))
      const declared = (parsed as { declaredPcLoginDismissed?: unknown }).declaredPcLoginDismissed
      this.declaredPcLoginsDismissed = new Set(
        Array.isArray(declared) ? declared.filter((k): k is string => typeof k === 'string' && DECLARED_AGENT_KEY.test(k)).slice(0, MAX_DECLARED_DISMISSED) : []
      )
      this.workUnitTrackingEnabled = gates.workUnitTrackingEnabled
      this.agentBrowserEnabled = gates.agentBrowserEnabled
      this.agentAppEnabled = gates.agentAppEnabled
      // **The absence of the key is what says "off"**, not a stored `false`: `persist` omitted falsy
      // values, so `orchestrationEnabled` was only ever written when it was on. A profile that never
      // used the feature at all reads the same way, which costs nothing — the pause finds no parked
      // work there and writes the marker. Because that absence is the whole signal, `persist` carries
      // the key back until the migration has run (ruling F67, and the comment at that line).
      this.oldOrchestrationToggle =
        (parsed as { orchestrationEnabled?: unknown }).orchestrationEnabled === true ? 'on' : 'off'
      this.orchAlwaysOnMigrated =
        (parsed as { orchAlwaysOnMigrated?: unknown }).orchAlwaysOnMigrated === true
      this.jobContinuityEnabled =
        (parsed as { jobContinuityEnabled?: unknown }).jobContinuityEnabled === true
      this.githubPolling = (parsed as { githubPolling?: unknown }).githubPolling !== false
      // Narrowed on read, the file is user-editable: anything but a non-empty string / string list is "not set".
      const kubectlPath = (parsed as { kubectlPath?: unknown }).kubectlPath
      this.kubectlPath = typeof kubectlPath === 'string' && kubectlPath !== '' ? kubectlPath : null
      const kubeconfigFiles = (parsed as { kubeconfigFiles?: unknown }).kubeconfigFiles
      this.kubeconfigFiles = Array.isArray(kubeconfigFiles)
        ? kubeconfigFiles.filter((f): f is string => typeof f === 'string' && f !== '')
        : []
      // Narrowed on read, like generator and terminalFont and for the same reason: the file is
      // user-editable, and the narrowing is per flag's own default (see readDesktopNotify).
      this.desktopNotify = readDesktopNotify((parsed as { desktopNotify?: unknown }).desktopNotify)
      this.workspaceFeatures = readWorkspaceFeatures((parsed as { workspaceFeatures?: unknown }).workspaceFeatures)
      this.pluginRail = readPluginRail((parsed as { pluginRail?: unknown }).pluginRail)
      // Sanitised on read like terminalFont, and for the same reason: the file is user-editable and
      // these values become CLI arguments. Anything that does not survive reads as "not set", which
      // means the CLI default (or, for the account, no generation at all).
      this.generator = readGeneratorSettings((parsed as { generator?: unknown }).generator)
      this.resumeStrategy = gates.resumeStrategy
      // Narrowed the other way round, because the default is the other way round: only the explicit
      // 'manual' turns the bypass off, and anything else the user-editable file holds reads as 'yolo'.
      // The same function the Host's read uses (readAgentPermissionMode), so the two cannot differ.
      this.agentPermissionMode = agentPermissionModeOf(
        (parsed as { agentPermissionMode?: unknown }).agentPermissionMode
      )
      // The same function the Host's read uses (readMcpAccess), so the two cannot differ.
      this.mcpAccess = mcpAccessOf((parsed as { mcpAccess?: unknown }).mcpAccess)
      // The same function the Host's read uses (readMcpSessions): only an explicit true turns it on.
      this.mcpSessions = mcpSessionsOf((parsed as { mcpSessions?: unknown }).mcpSessions)
      // Likewise the Host's readMcpGithubWrite: only an explicit true turns it on.
      this.mcpGithubWrite = mcpGithubWriteOf((parsed as { mcpGithubWrite?: unknown }).mcpGithubWrite)
      // The Host's readGitHubLifecycleDefaults narrows with the same function
      this.githubLifecycle = githubLifecycleDefaultsOf((parsed as { githubLifecycle?: unknown }).githubLifecycle)
      // The same function the Host's readMcpHttp uses, so the two cannot differ.
      this.mcpHttp = mcpHttpOf((parsed as { mcpHttp?: unknown }).mcpHttp)
      // The same narrowing the Host's readLanguageServers uses (Phase 3 Part 3)
      this.languageServers = languageServersOf((parsed as { languageServers?: unknown }).languageServers)
      // The same function the Host's readReviewerSettings uses, so the two cannot differ.
      this.reviewerSettings = reviewerSettingsOf(parsed)
      // Sanitised on read as well as on write: the file is user-editable, and the value ends up in a
      // CSS font-family string. Anything that does not survive is treated as unset.
      const font = (parsed as { terminalFont?: unknown }).terminalFont
      this.terminalFont =
        font !== null && typeof font === 'object' && !Array.isArray(font)
          ? {
              latin: sanitizeFontFamily((font as { latin?: unknown }).latin),
              hangul: sanitizeFontFamily((font as { hangul?: unknown }).hangul)
            }
          : { latin: null, hangul: null }
      const theme = (parsed as { theme?: unknown }).theme
      this.theme = isStoredThemeId(theme) ? theme : DEFAULT_THEME_ID
      // Narrowed to === 'chat' — the file is user-editable, so anything else reads as the default
      // 'terminal', the same one-sided narrowing agentPermissionMode uses above. With the new key
      // absent the old one it replaced is read instead: its 'conversation' meant "open on the
      // conversation, not the terminal", which is what picking 대화 here now does.
      const kindRaw = parsed as { defaultSessionKind?: unknown; conversationDefault?: unknown }
      this.defaultSessionKind =
        kindRaw.defaultSessionKind === undefined
          ? kindRaw.conversationDefault === 'conversation'
            ? 'chat'
            : 'terminal'
          : kindRaw.defaultSessionKind === 'chat'
            ? 'chat'
            : 'terminal'
      // A file that exists is an app that has been used before — unless it says outright that the
      // question is still open, which is what a first run that wrote settings before answering leaves
      // behind. See the field's own note for why the absence means the opposite here.
      this.firstRunAsked = (parsed as { firstRunAsked?: unknown }).firstRunAsked !== false
      this.firstSessionMade = (parsed as { firstSessionMade?: unknown }).firstSessionMade !== false
      return { recovered: false }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.lang = null
        this.dismissedCampaignId = null
        this.pluginsCrashLoopToldAt = null
        this.pcLoginsDismissed = new Set()
        this.workUnitTrackingEnabled = SKILL_SETTINGS_DEFAULTS.workUnitTrackingEnabled
        this.agentBrowserEnabled = SKILL_SETTINGS_DEFAULTS.agentBrowserEnabled
        this.agentAppEnabled = SKILL_SETTINGS_DEFAULTS.agentAppEnabled
        // No file means no toggle to have been off, and no orchestration state to have parked —
        // this profile has never run anything. The F62 pause must not fire here.
        this.oldOrchestrationToggle = 'unknown'
        this.orchAlwaysOnMigrated = false
        this.jobContinuityEnabled = false
        this.githubPolling = true
        this.kubectlPath = null
        this.kubeconfigFiles = []
        this.desktopNotify = { ...DESKTOP_NOTIFY_DEFAULTS }
        this.workspaceFeatures = { ...WORKSPACE_FEATURES_DEFAULTS }
        this.pluginRail = { order: [], hidden: [] }
        this.generator = {}
        this.resumeStrategy = SKILL_SETTINGS_DEFAULTS.resumeStrategy
        this.agentPermissionMode = 'yolo'
        this.mcpAccess = 'control'
        this.mcpSessions = false
        this.mcpGithubWrite = false
        this.githubLifecycle = { ...GITHUB_LIFECYCLE_DEFAULTS }
        this.mcpHttp = mcpHttpOf(undefined)
        this.languageServers = languageServersOf(undefined)
        this.reviewerSettings = { ...EMPTY_REVIEWER_SETTINGS }
        this.terminalFont = { latin: null, hangul: null }
        this.theme = DEFAULT_THEME_ID
        this.defaultSessionKind = 'terminal'
        // No settings file at all: nobody has used this app on this machine yet. The one state the
        // first-run question is for.
        this.firstRunAsked = false
        this.firstSessionMade = false
        return { recovered: false }
      }
      await fs.copyFile(this.filePath, this.filePath + '.bak').catch(() => {})
      this.lang = null
      this.dismissedCampaignId = null
      this.pluginsCrashLoopToldAt = null
      this.pcLoginsDismissed = new Set()
      // The failure branch resets these too — otherwise, on a reload through the same instance, the previous value
      // survives the corrupt-file recovery and leaves a setting enabled that the file does not contain
      this.workUnitTrackingEnabled = SKILL_SETTINGS_DEFAULTS.workUnitTrackingEnabled
      this.agentBrowserEnabled = SKILL_SETTINGS_DEFAULTS.agentBrowserEnabled
      this.agentAppEnabled = SKILL_SETTINGS_DEFAULTS.agentAppEnabled
      // A file this could not read cannot say what the toggle was, and the F62 pause is not something
      // to do on a guess — it stops Runs the person may be watching. Both stay false, so a recovered
      // profile is left alone in either direction.
      this.oldOrchestrationToggle = 'unknown'
      this.orchAlwaysOnMigrated = false
      this.jobContinuityEnabled = false
      this.githubPolling = true
      this.kubectlPath = null
      this.kubeconfigFiles = []
      this.desktopNotify = { ...DESKTOP_NOTIFY_DEFAULTS }
      this.workspaceFeatures = { ...WORKSPACE_FEATURES_DEFAULTS }
      this.pluginRail = { order: [], hidden: [] }
      this.generator = {}
      this.resumeStrategy = SKILL_SETTINGS_DEFAULTS.resumeStrategy
      // **The narrower side, not the default** (I2). The file may have said 'manual', and the 'yolo'
      // default would turn the person's permission prompts off without their knowing: every worker
      // after this, the app's or the Host's, would start with the bypass. So a recovered profile
      // asks, and the renderer says so (takeRecoveryNotice). Every other field takes its default.
      this.agentPermissionMode = 'manual'
      // The narrower side, as agentPermissionMode: the file may have said off.
      this.mcpAccess = 'off'
      this.mcpSessions = false
      this.mcpGithubWrite = false
      // The narrower side too (G7a final review M4): the file may have said "do not rerun", and the Host reads this one
      this.githubLifecycle = { ...GITHUB_LIFECYCLE_DEFAULTS, autoRerunInfrastructureFailures: false, postRunReport: false }
      this.mcpHttp = mcpHttpOf(undefined)
      // The narrower side too: the file may have turned a language off, so both are off until the person says
      this.languageServers = { typescript: { enabled: false }, python: { enabled: false, venvProjects: [] } }
      // The narrower side too: no external reviewer, so every review stays the built-in one.
      this.reviewerSettings = { ...EMPTY_REVIEWER_SETTINGS }
      this.terminalFont = { latin: null, hangul: null }
      this.theme = DEFAULT_THEME_ID
      this.defaultSessionKind = 'terminal'
      // A file that could not be read is still a file: this person has used the app before, and a
      // corrupt settings file is not a reason to put a first-run question in front of them.
      this.firstRunAsked = true
      this.firstSessionMade = true
      this.recoveryNotice = true
      // Written back now rather than at the next setting change: the CLI and the Host refuse a
      // damaged file and tell the person to open Astera to repair it, so opening Astera has to leave a
      // valid file behind. The damaged one is already in .bak. A failed write leaves the file as it
      // was, which the next launch recovers again; it must not reject load (createCore).
      await this.persist().catch(() => {})
      return { recovered: true }
    }
  }

  /** True once after a load that recovered from a damaged file: the settings were reset and
   *  permission prompts are on. The renderer asks at mount and shows it; asking clears it, so a
   *  renderer reload does not repeat it. */
  takeRecoveryNotice(): boolean {
    const notice = this.recoveryNotice
    this.recoveryNotice = false
    return notice
  }

  getLang(): Lang | null {
    return this.lang
  }

  /** null is System: it clears the stored choice so the OS locale decides again. */
  async setLang(lang: Lang | null): Promise<void> {
    this.lang = lang
    await this.persist()
  }

  getDismissedCampaignId(): string | null {
    return this.dismissedCampaignId
  }

  async setDismissedCampaignId(id: string): Promise<void> {
    this.dismissedCampaignId = id
    await this.persist()
  }

  getPluginsCrashLoopToldAt(): number | null {
    return this.pluginsCrashLoopToldAt
  }

  async setPluginsCrashLoopToldAt(at: number): Promise<void> {
    this.pluginsCrashLoopToldAt = at
    await this.persist()
  }

  /** Whether the PC login of a built-in agent (`kind` its preset) or of a declared one (its key) was taken out. */
  getPcLoginDismissed(kind: string): boolean {
    return isAccountPreset(kind) ? this.pcLoginsDismissed.has(kind) : this.declaredPcLoginsDismissed.has(kind)
  }

  async setPcLoginDismissed(kind: string, dismissed: boolean): Promise<void> {
    if (isAccountPreset(kind)) {
      if (dismissed) this.pcLoginsDismissed.add(kind)
      else this.pcLoginsDismissed.delete(kind)
    } else if (DECLARED_AGENT_KEY.test(kind)) {
      if (!dismissed) this.declaredPcLoginsDismissed.delete(kind)
      else if (this.declaredPcLoginsDismissed.size < MAX_DECLARED_DISMISSED) this.declaredPcLoginsDismissed.add(kind)
    } else return
    await this.persist()
  }

  getWorkUnitTrackingEnabled(): boolean {
    return this.workUnitTrackingEnabled
  }

  async setWorkUnitTrackingEnabled(enabled: boolean): Promise<void> {
    this.workUnitTrackingEnabled = enabled
    await this.persist()
  }

  /** Ruling F62 — what this launch owes the one-time orchestration-always-on migration. `null` once
   *  the profile has been through it; otherwise `pause` says whether there is parked work to stop.
   *
   *  **Keyed on a marker of its own, not on erasing the old field.** The old field was only ever
   *  written when the toggle was *on* (persist omits falsy values), so its absence is what says off —
   *  there is nothing to erase, and no way to record "done" in a key that was never there.
   *  `orchAlwaysOnMigrated` is that record, and once written this answers `null` forever.
   *
   *  **Every profile is owed the record, not only the ones that get paused** (ruling F64), and that
   *  is why this answers an object rather than a boolean: the caller cannot record the one case and
   *  forget the other, because there is one branch to be inside. A boolean is what let the record be
   *  written in only the paused branch, and that left a profile whose toggle was **on** with no
   *  marker at all.
   *
   *  **And the signal it reads is preserved rather than raced** (ruling F67). `persist` keeps writing
   *  `orchestrationEnabled` for as long as this question is open, so an ordinary settings write — or
   *  a whole launch that never reaches the migration, because the Host could not be read — cannot
   *  quietly turn an "it was on" profile into an "it was off" one. The answer stays the same until
   *  the migration actually happens, whenever that is.
   *
   *  A profile that never used orchestration at all answers `{ pause: true }` once. That is
   *  deliberate rather than tolerated: it has nothing parked, so the pause touches nothing and only
   *  writes the marker. Narrowing further would mean asking the orchestration state a question here,
   *  before it has been loaded. */
  orchAlwaysOnMigration(): { pause: boolean } | null {
    if (this.orchAlwaysOnMigrated) return null
    return { pause: this.oldOrchestrationToggle === 'off' }
  }

  /** Records that the migration has run, so it never runs twice. **Called after the state write it
   *  belongs to, when there is one** — writing this first and then failing to pause would leave the
   *  next launch spending the person's accounts with nothing left to stop it. When nothing is paused
   *  there is no state write to be after, and this is all the migration does. */
  async markOrchAlwaysOnMigrated(): Promise<void> {
    this.orchAlwaysOnMigrated = true
    await this.persist()
  }

  getAgentBrowserEnabled(): boolean {
    return this.agentBrowserEnabled
  }

  /** The agent browser: sessions get a preview tab of their own to open, check and later click
   *  through this project's dev server, and the astera-browser skill is installed for every account.
   *  Off by default because it installs files into the user's skill directories and drives a browser
   *  on their behalf. */
  async setAgentBrowserEnabled(enabled: boolean): Promise<void> {
    this.agentBrowserEnabled = enabled
    await this.persist()
  }

  getAgentAppEnabled(): boolean {
    return this.agentAppEnabled
  }

  /** The agent app workspace: `astera app js` launches the project's app on a desktop the person
   *  never sees, and the astera-app skill is installed for every account. Off by default: it installs
   *  files into the user's skill directories and runs their app on their behalf. */
  async setAgentAppEnabled(enabled: boolean): Promise<void> {
    this.agentAppEnabled = enabled
    await this.persist()
  }

  getAgentPermissionMode(): AgentPermissionMode {
    return this.agentPermissionMode
  }

  /** 워커와 코디네이터를 띄우는 배선이 이 값을 읽어 bypassPermissions 로 넘긴다(src/main/ipc.ts). */
  async setAgentPermissionMode(mode: AgentPermissionMode): Promise<void> {
    this.agentPermissionMode = mode
    await this.persist()
  }

  getReviewerSettings(): ReviewerSettings {
    const { reviewers, reviewBy, reviewByModelProfile, reviewRequireDifferentModel } = this.reviewerSettings
    return {
      reviewers: reviewers.map((r) => ({ ...r, args: [...r.args] })),
      reviewBy,
      ...(reviewByModelProfile !== undefined ? { reviewByModelProfile } : {}),
      ...(reviewRequireDifferentModel === true ? { reviewRequireDifferentModel } : {})
    }
  }

  /** The Host reads the file when a Task is reviewed (readReviewerSettings), so saving it is the whole effect.
   *  Narrowed here too, and the narrowed value is returned: the file holds only what the Host would read back. The
   *  reviewer's model profile (reviewByModelProfile) goes with the reviewer it was picked for: a save that changes or
   *  unsets `reviewBy` drops it. 다른 모델 요구 (reviewRequireDifferentModel, model profiles design 3.11) is for every
   *  reviewer, so it is kept as the save says whatever `reviewBy` becomes. */
  async setReviewerSettings(v: ReviewerSettings): Promise<ReviewerSettings> {
    const sameReviewer = v?.reviewBy === this.reviewerSettings.reviewBy
    this.reviewerSettings = narrowedReviewerSettings(sameReviewer ? v : { ...v, reviewByModelProfile: undefined })
    await this.persist()
    return this.getReviewerSettings()
  }

  getMcpAccess(): McpAccess {
    return this.mcpAccess
  }

  /** The Host reads the file on every MCP call (readMcpAccess), so saving it is the whole effect. */
  async setMcpAccess(v: McpAccess): Promise<void> {
    this.mcpAccess = v
    await this.persist()
  }

  getMcpSessions(): boolean {
    return this.mcpSessions
  }

  /** The Host reads the file on every MCP call (readMcpSessions), so saving it is the whole effect. */
  async setMcpSessions(v: boolean): Promise<void> {
    this.mcpSessions = v
    await this.persist()
  }

  getMcpGithubWrite(): boolean {
    return this.mcpGithubWrite
  }

  getGithubLifecycle(): GitHubLifecycleDefaults {
    return { ...this.githubLifecycle }
  }

  /** The Host reads the file when a lifecycle Job is made (readGitHubLifecycleDefaults), so saving it is the whole
   *  effect. Narrowed here too: the file holds only what the Host would read back. */
  async setGithubLifecycle(v: GitHubLifecycleDefaults): Promise<void> {
    this.githubLifecycle = githubLifecycleDefaultsOf(v)
    await this.persist()
  }

  /** The Host reads the file on every MCP call (readMcpGithubWrite), so saving it is the whole effect. */
  async setMcpGithubWrite(v: boolean): Promise<void> {
    this.mcpGithubWrite = v
    await this.persist()
  }

  getMcpHttp(): McpHttpSettings {
    return { ...this.mcpHttp, hosts: [...this.mcpHttp.hosts] }
  }

  /** The Host reads the file on `mcp-http-reload`, which ipc.ts sends after this save. */
  async setMcpHttp(v: McpHttpSettings): Promise<void> {
    this.mcpHttp = { ...v, hosts: [...v.hosts] }
    await this.persist()
  }

  getLanguageServers(): LanguageServerSettings {
    return languageServersOf(this.languageServers)
  }

  /** The "언어 서버" settings (Phase 3 Part 3), narrowed as the Host reads them; the Host reads the file at each start. */
  async setLanguageServers(next: LanguageServerSettings): Promise<void> {
    this.languageServers = languageServersOf(next)
    await this.persist()
  }

  getGithubPolling(): boolean {
    return this.githubPolling
  }

  async setGithubPolling(enabled: boolean): Promise<void> {
    this.githubPolling = enabled
    await this.persist()
  }

  getKubectlPath(): string | null {
    return this.kubectlPath
  }

  async setKubectlPath(p: string | null): Promise<void> {
    this.kubectlPath = p
    await this.persist()
  }

  getKubeconfigFiles(): string[] {
    return [...this.kubeconfigFiles]
  }

  async setKubeconfigFiles(files: string[]): Promise<void> {
    this.kubeconfigFiles = [...files]
    await this.persist()
  }

  getDesktopNotify(): DesktopNotifySettings {
    return { ...this.desktopNotify }
  }

  /** The four are written together — the settings tab reads the record, flips one flag and sends the
   *  whole thing back, the same convention setGenerator follows. Reuses readDesktopNotify because
   *  this value arrives from the renderer: one narrowing function means the setter and the file
   *  reader can never disagree about what a malformed flag means (exactly what setGenerator does
   *  with readGeneratorSettings). */
  async setDesktopNotify(next: DesktopNotifySettings): Promise<void> {
    this.desktopNotify = readDesktopNotify(next)
    await this.persist()
  }

  getWorkspaceFeatures(): WorkspaceFeatures {
    return { ...this.workspaceFeatures }
  }

  /** The three are written together, as setDesktopNotify writes its record; the value arrives from the renderer, so it
   *  goes through the same narrowing as the file. */
  async setWorkspaceFeatures(next: WorkspaceFeatures): Promise<void> {
    this.workspaceFeatures = readWorkspaceFeatures(next)
    await this.persist()
  }

  getPluginRail(): PluginRail {
    return { order: [...this.pluginRail.order], hidden: [...this.pluginRail.hidden] }
  }

  /** The value arrives from the renderer, so it goes through the same narrowing as the file. */
  async setPluginRail(next: unknown): Promise<void> {
    this.pluginRail = readPluginRail(next)
    await this.persist()
  }

  getGenerator(): GeneratorSettings {
    return this.generator
  }

  /** 셋을 **함께** 쓴다 — 계정을 바꾸면 그 계정에 없는 모델이, 모델을 바꾸면 그 모델이 안 받는
   *  강도가 남아서는 안 된다. 하나씩 쓰는 setter 를 두면 그 불변식을 지킬 자리가 사라진다. */
  async setGenerator(g: GeneratorSettings): Promise<void> {
    this.generator = readGeneratorSettings(g)
    await this.persist()
  }

  getResumeStrategy(): ResumeStrategy {
    return this.resumeStrategy
  }

  async setResumeStrategy(strategy: ResumeStrategy): Promise<void> {
    this.resumeStrategy = strategy
    await this.persist()
  }

  getJobContinuityEnabled(): boolean {
    return this.jobContinuityEnabled
  }

  /** One persist for both fields: the rule may change resumeStrategy as well (spec §3.2), and
   *  writing them separately would leave a window where the file says on/original. */
  async setJobContinuityEnabled(enabled: boolean): Promise<{ smartResumeTurnedOn: boolean }> {
    const r = applyContinuityToggle(
      { jobContinuity: this.jobContinuityEnabled, resumeStrategy: this.resumeStrategy },
      enabled
    )
    this.jobContinuityEnabled = r.jobContinuity
    this.resumeStrategy = r.resumeStrategy
    await this.persist()
    return { smartResumeTurnedOn: r.smartResumeTurnedOn }
  }

  getTerminalFont(): TerminalFont {
    return this.terminalFont
  }

  async setTerminalFont(font: TerminalFont): Promise<void> {
    this.terminalFont = {
      latin: sanitizeFontFamily(font.latin),
      hangul: sanitizeFontFamily(font.hangul)
    }
    await this.persist()
  }

  getTheme(): string {
    return this.theme
  }

  async setTheme(id: string): Promise<void> {
    this.theme = isStoredThemeId(id) ? id : DEFAULT_THEME_ID
    await this.persist()
  }

  getDefaultSessionKind(): SessionKind {
    return this.defaultSessionKind
  }

  /** Whether the first-run question has already been put to this person. */
  getFirstRunAsked(): boolean {
    return this.firstRunAsked
  }

  /** It has been put to them — answered or dismissed, which are the same thing to this flag: it asks
   *  once. */
  async markFirstRunAsked(): Promise<void> {
    this.firstRunAsked = true
    await this.persist()
  }

  /** Whether this installation has ever had a session in the workbench. */
  getFirstSessionMade(): boolean {
    return this.firstSessionMade
  }

  /** The first session tab appeared: the guide is not shown again. */
  async markFirstSessionMade(): Promise<void> {
    this.firstSessionMade = true
    await this.persist()
  }

  async setDefaultSessionKind(kind: SessionKind): Promise<void> {
    this.defaultSessionKind = kind
    await this.persist()
  }

  /** The write in progress, so the next one waits for it (see persist). */
  private writing: Promise<void> = Promise.resolve()

  /** Writes run one at a time. Two setters called together (the first launch does this: the always-on
   *  migration's marker and the first-run answer) used to open the file at once, and the shorter write
   *  landed over the longer one's tail — a file the next load calls corrupt, backs up and replaces with
   *  every default, so a setting the person turned on is silently off. Each write reads the fields when
   *  it runs, so the last one to run carries the latest state. A failed write does not block the next. */
  private persist(): Promise<void> {
    const run = this.writing.then(() => this.write())
    this.writing = run.catch(() => {})
    return run
  }

  /** There is more than one field, so the whole object is always written — writing only one of them wipes the other
   *  (the defect from back when setLang wrote JSON.stringify({ lang })).
   *  Falsy values are omitted: leaving lang:null and workUnitTrackingEnabled:false out of the file still gives load the
   *  same result (it checks === true), and the file stays clean. */
  private async write(): Promise<void> {
    const data: {
      lang?: Lang
      dismissedCampaignId?: string
      pluginsCrashLoopToldAt?: number
      workUnitTrackingEnabled?: boolean
      agentBrowserEnabled?: boolean
      agentAppEnabled?: boolean
      orchAlwaysOnMigrated?: boolean
      orchestrationEnabled?: true
      jobContinuityEnabled?: boolean
      githubPolling?: boolean
      kubectlPath?: string
      kubeconfigFiles?: string[]
      desktopNotify?: DesktopNotifySettings
      workspaceFeatures?: WorkspaceFeatures
      pluginRail?: PluginRail
      generator?: GeneratorSettings
      resumeStrategy?: ResumeStrategy
      agentPermissionMode?: AgentPermissionMode
      mcpAccess?: McpAccess
      mcpSessions?: true
      mcpGithubWrite?: true
      githubLifecycle?: GitHubLifecycleDefaults
      mcpHttp?: McpHttpSettings
      languageServers?: LanguageServerSettings
      externalReviewers?: ReviewerSettings['reviewers']
      reviewBy?: string
      reviewByModelProfile?: string
      reviewRequireDifferentModel?: true
      terminalFont?: TerminalFont
      theme?: string
      defaultSessionKind?: SessionKind
      firstRunAsked?: false
      firstSessionMade?: false
      declaredPcLoginDismissed?: string[]
    } & { [K in (typeof PC_LOGIN_DISMISSED_KEY)[AccountPreset]]?: true } = {}
    if (this.lang) data.lang = this.lang
    if (this.dismissedCampaignId) data.dismissedCampaignId = this.dismissedCampaignId
    if (this.pluginsCrashLoopToldAt !== null) data.pluginsCrashLoopToldAt = this.pluginsCrashLoopToldAt
    for (const p of this.pcLoginsDismissed) data[PC_LOGIN_DISMISSED_KEY[p]] = true
    if (this.declaredPcLoginsDismissed.size > 0) data.declaredPcLoginDismissed = [...this.declaredPcLoginsDismissed]
    if (this.workUnitTrackingEnabled) data.workUnitTrackingEnabled = true
    if (this.agentBrowserEnabled) data.agentBrowserEnabled = true
    if (this.agentAppEnabled) data.agentAppEnabled = true
    if (this.orchAlwaysOnMigrated) data.orchAlwaysOnMigrated = true
    // **The one key here that is not a setting** (ruling F67). Orchestration stopped being a setting
    // and nothing reads this as one any more — but until the migration has run, the *absence* of this
    // key is the only thing that says the old toggle was off, and that signal is what decides whether
    // a person's live Runs get paused. Dropping it on the first ordinary write — a language, a theme,
    // the first-run answer — would let something entirely unrelated turn an "it was on" profile into
    // an "it was off" one, a launch or two later, with nothing to connect the two.
    //
    // So it is carried, unchanged, for exactly as long as the question is open, and goes the moment
    // the marker lands: the two facts move together rather than racing. Written only for 'on',
    // because only 'on' was ever written (persist has always omitted falsy values) — an 'off' or
    // 'unknown' profile accumulates nothing here, whether or not the migration has run.
    if (!this.orchAlwaysOnMigrated && this.oldOrchestrationToggle === 'on')
      data.orchestrationEnabled = true
    if (this.jobContinuityEnabled) data.jobContinuityEnabled = true
    if (this.githubPolling === false) data.githubPolling = false
    if (this.kubectlPath !== null) data.kubectlPath = this.kubectlPath
    if (this.kubeconfigFiles.length > 0) data.kubeconfigFiles = this.kubeconfigFiles
    // Written only while the question is still open, which is the same one-sided rule as the two
    // below — and here it carries the difference between a new install and an old one, so an absent
    // key has to keep meaning "asked". See the field's own note.
    if (this.firstRunAsked === false) data.firstRunAsked = false
    // Same one-sided rule: an absent key means an existing installation, so a new one has to say so.
    if (this.firstSessionMade === false) data.firstSessionMade = false
    // Written only when it is off, for the same reason githubPolling is: the default belongs in one
    // place, and that place is load's narrowing.
    if (this.agentPermissionMode === 'manual') data.agentPermissionMode = 'manual'
    // Written only when narrower than the default, like agentPermissionMode.
    if (this.mcpAccess !== 'control') data.mcpAccess = this.mcpAccess
    if (this.mcpSessions) data.mcpSessions = true
    if (this.mcpGithubWrite) data.mcpGithubWrite = true
    if (JSON.stringify(this.githubLifecycle) !== JSON.stringify(githubLifecycleDefaultsOf(undefined))) data.githubLifecycle = { ...this.githubLifecycle }
    const h = this.mcpHttp
    if (h.enabled || h.lan || h.port !== MCP_HTTP_DEFAULT_PORT || h.hosts.length > 0) data.mcpHttp = h
    // Left out while at the defaults
    if (JSON.stringify(this.languageServers) !== JSON.stringify(languageServersOf(undefined))) data.languageServers = languageServersOf(this.languageServers)
    if (this.reviewerSettings.reviewers.length > 0) data.externalReviewers = this.reviewerSettings.reviewers
    if (this.reviewerSettings.reviewBy !== null) data.reviewBy = this.reviewerSettings.reviewBy
    if (this.reviewerSettings.reviewByModelProfile !== undefined) data.reviewByModelProfile = this.reviewerSettings.reviewByModelProfile
    if (this.reviewerSettings.reviewRequireDifferentModel === true) data.reviewRequireDifferentModel = true
    // Every flag at its default leaves the key out of the file entirely; load reconstructs those
    // defaults from an absent key, so nothing is lost.
    const desktopNotify = writableDesktopNotify(this.desktopNotify)
    if (desktopNotify) data.desktopNotify = desktopNotify
    const workspaceFeatures = writableWorkspaceFeatures(this.workspaceFeatures)
    if (workspaceFeatures) data.workspaceFeatures = workspaceFeatures
    const pluginRail = writablePluginRail(this.pluginRail)
    if (pluginRail) data.pluginRail = pluginRail
    // 비어 있으면 키 자체를 남기지 않는다 — 위 falsy 규칙 그대로다
    const generator = writableGeneratorSettings(this.generator)
    if (generator) data.generator = generator
    if (this.resumeStrategy === 'smart') data.resumeStrategy = 'smart'
    if (this.terminalFont.latin || this.terminalFont.hangul) data.terminalFont = this.terminalFont
    if (this.theme !== DEFAULT_THEME_ID) data.theme = this.theme
    if (this.defaultSessionKind === 'chat') data.defaultSessionKind = 'chat'
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    // Through a temp file and a rename, like accounts.json (registry.ts): a crash mid-write leaves the
    // old file whole, and a reader outside the app (`astera skills`) never sees half a file.
    const tmp = this.filePath + '.tmp'
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
    await fs.rename(tmp, this.filePath)
  }
}
